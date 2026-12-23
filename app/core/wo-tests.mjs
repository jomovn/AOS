import { performance } from "node:perf_hooks";
import { CGROUP_ROOT, cgroupCleanup, newTag } from "./pty.mjs";
import { tapToNodeTestReport } from "./tap-report.mjs";
import { CLI_DRIFT_LIMITS, finishWoLaunch, SEAT_USER, SET_UP_WO_TEST_USER, WO_LAUNCH, WO_TEST_USER } from "./wsl.mjs";

const TEST_PATH = "/usr/local/bin:/usr/bin:/bin";
const OUTPUT_LIMIT = 64 * 1024;
export const TEST_REPORT_LIMIT = 8 * 1024 * 1024;
// Bằng thời hạn app dành cho git worktree add.
const TREE_LIMIT_SEC = 600;
const COPY_LIMIT_SEC = 120;
const SHA = /^[0-9a-f]{40}$/;
const GIT_DIR = /^\/[^\0\r\n]+$/;
// node --test coi tham số là mẫu glob, nên tên tệp có ký tự mẫu bị từ chối.
const NODE_TEST_FILE = /^(?!\/)(?!(?:.*\/)?\.{1,2}(?:\/|$))[^\0-\x1f\x7f\\*?[\]{}()!+@|]+$/u;

const inspectManifest = `const fs = require("node:fs");
if (!fs.lstatSync("package.json").isFile()) throw new Error("package.json must be a regular file");
let json = fs.readFileSync("package.json", "utf8");
if (json.charCodeAt(0) === 0xfeff) json = json.slice(1);
const { scripts } = JSON.parse(json);
if (!scripts || !Object.hasOwn(scripts, "test")) process.exit(42);
if (typeof scripts.test !== "string") throw new Error("scripts.test must be a string");
const modules = fs.lstatSync("node_modules", { throwIfNoEntry: false });
if (modules?.isSymbolicLink()) {
  const target = fs.realpathSync("node_modules");
  const root = process.cwd();
  if (target !== root && !target.startsWith(root + "/")) {
    throw new Error("node_modules symlink points outside the worktree");
  }
}`;

// Chạy bằng tài khoản ghế. Tắt split index để Git không ghi sharedindex vào thư mục Git của dự án.
// Ép core.symlinks vì dự án chép từ Windows có thể tắt nó, khi đó symlink trong commit thành tệp thường.
const checkoutTree = `tree=$1 git_dir=$2 head=$3
shift 3
set -- "$@" -c core.splitIndex=false -c core.symlinks=true "--git-dir=$git_dir" "--work-tree=$tree"
"$@" read-tree "$head" && "$@" checkout-index -a "--prefix=$tree/" && exec "$@" ls-files -z > "$tree/../index/files"`;

const mountSandboxFor = (structuredReport) => `stage=$1
shift
# Gắn bản sao trước khi che /run hoặc /tmp đang chứa nó.
mount -t tmpfs -o mode=0755,nodev,nosuid tmpfs /work &&
  mount --bind "$stage" /work &&
  mount -o remount,bind,nodev,nosuid /work || exit 125
for dir in /home /root /mnt /run; do
  mount -t tmpfs -o mode=0755,nodev,nosuid,noexec tmpfs "$dir" || exit 125
done
if [ -e /dev/mqueue ]; then
  mount -t tmpfs -o mode=0755,nodev,nosuid,noexec tmpfs /dev/mqueue || exit 125
fi
mkdir /run/user || exit 125
mount -t tmpfs -o mode=0755,nodev,nosuid,noexec tmpfs /run/user || exit 125
for dir in /tmp /var/tmp /dev/shm; do
  mount -t tmpfs -o mode=1777,nodev,nosuid tmpfs "$dir" || exit 125
done
# Test của dự án thường mở cổng 127.0.0.1; máy thử vẫn không có đường ra mạng (-n).
/usr/bin/python3 -I -S -c "import fcntl,socket,struct; fcntl.ioctl(socket.socket(), 0x8914, struct.pack('16sh22x', b'lo', 0x41))" || exit 125
exec 8>&- 9<&-
exec /usr/bin/setpriv --reuid=${WO_TEST_USER} --regid=${WO_TEST_USER} --clear-groups --reset-env --no-new-privs -- \\
  /usr/bin/env PATH=${TEST_PATH} HOME=/work/home${structuredReport ? " AO_TEST_REPORT=/work/report/report.json" : ""} /bin/sh -c '
  # Tiến trình số 1 phải dọn con mồ côi (Git chạy nền), nếu không chúng chiếm hết trần tiến trình.
  /usr/bin/timeout -k 5 "$@" <&0 & p=$!
  exec 3>&- 4>&-
  wait "$p"' sh "$@"`;

const mountSandbox = mountSandboxFor(false);
const mountSandboxStructured = mountSandboxFor(true);

// npm chỉ chuyển báo cáo khi thoát 0; node --test chạy trực tiếp thì bước đỏ thoát 1 là đúng ý.
const emitReportFor = (nodeTest) => `    if [ "$rc" -eq 0 ]${nodeTest ? ' || [ "$rc" -eq 1 ]' : ""}; then
      rdir="$stage/report"
      rfile="$rdir/${nodeTest ? "report.tap" : "report.json"}"
      if [ ! -d "$rdir" ] || [ -L "$rdir" ] || [ ! -f "$rfile" ] || [ -L "$rfile" ]; then
        printf 'WO_REPORT_MISSING=%s\\n' "$1" >&3
      else
        rsize=$(/usr/bin/stat -c '%s' -- "$rfile" 2>/dev/null || echo -1)
        rnlink=$(/usr/bin/stat -c '%h' -- "$rfile" 2>/dev/null || echo 0)
        if [ "$rnlink" -ne 1 ] || [ "$rsize" -le 0 ]; then
          printf 'WO_REPORT_MISSING=%s\\n' "$1" >&3
        elif [ "$rsize" -gt ${TEST_REPORT_LIMIT} ]; then
          printf 'WO_REPORT_TRUNCATED=%s\\n' "$1" >&3
        else
          rb64=$(/usr/bin/base64 -w 0 -- "$rfile" 2>/dev/null || true)
          if [ -n "$rb64" ]; then
            printf 'WO_REPORT_JSON=%s:%s\\n' "$1" "$rb64" >&3
          else
            printf 'WO_REPORT_MISSING=%s\\n' "$1" >&3
          fi
        fi
      fi
    fi`;

// Bước đỏ/xanh A26: AO tự chạy đúng các tệp test đã ghim bằng node --test, không cần package.json hay bộ chạy của dự án.
// $1 ở đây là danh sách tệp, mỗi dòng một tệp, đã kiểm ở runWoTests.
const runNodeTest = `      node -e 0 3>&- || broken_tool node
      exec 3>&-
      set -f
      IFS=$(printf "\\nx")
      IFS=\${IFS%x}
      node --test --test-timeout=120000 --test-reporter=spec --test-reporter-destination=stdout \\
        --test-reporter=tap --test-reporter-destination=/work/report/report.tap $1`;

const buildTestScript = (structuredReport, nodeTest = false) => `set -e
${WO_LAUNCH}
exec 3>&2
cg=
watchdog=
stage=
build=
cleanup() {
  trap '' INT TERM
  if [ -n "$watchdog" ]; then
    kill "$watchdog" 2>/dev/null || true
    wait "$watchdog" 2>/dev/null || true
  fi
  for ((i=0; i<30; i++)); do
    [ -n "$cg" ] && [ -d "$cg" ] || break
    (echo 1 > "$cg/cgroup.kill") 2>/dev/null || true
    rmdir "$cg" 2>/dev/null && break
    sleep 0.1
  done
  local failed=0
  for dir in "$build" "$stage"; do
    [ -z "$dir" ] || /usr/bin/rm -rf --one-file-system -- "$dir" || failed=1
  done
  return "$failed"
}
finish() {
  local rc=$?
  if [ -z "$stage" ] || [ ! -s "$stage/.started" ]; then
    printf 'WO_INFRA\\n' >&3 || true
    rc=126
  fi
  cleanup || {
    [ "$rc" -ne 0 ] || printf 'WO_PASS_UNCLEAN\\n' >&3 || true
    [ "$rc" -eq 126 ] || rc=125
  }
  exit "$rc"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Bỏ qua stage còn khóa bởi lượt test đang chạy.
for parent in /run /tmp; do
  /usr/bin/find -P "$parent" -mindepth 1 -maxdepth 1 -type d -uid 0 -name 'wo-test.*' \\
    ! -newermt '2 minutes ago' -exec /usr/bin/flock -n '{}' /usr/bin/rm -rf --one-file-system -- '{}' \\;
done
group="${CGROUP_ROOT}/$1"
mkdir -p -m 0755 "${CGROUP_ROOT}" &&
  chmod 0755 -- "${CGROUP_ROOT}" &&
  echo '+memory +pids +cpu' > /sys/fs/cgroup/cgroup.subtree_control &&
  echo '+memory +pids +cpu' > "${CGROUP_ROOT}/cgroup.subtree_control" &&
  mkdir -m 0755 "$group" || exit 125
cg=$group
echo ${CLI_DRIFT_LIMITS.memory_bytes} > "$cg/memory.max" &&
  echo ${CLI_DRIFT_LIMITS.memory_swap} > "$cg/memory.swap.max" &&
  echo ${CLI_DRIFT_LIMITS.pids_max} > "$cg/pids.max" &&
  echo '${CLI_DRIFT_LIMITS.cpu_max}' > "$cg/cpu.max" || exit 125

${SET_UP_WO_TEST_USER} || exit 125
# Điểm mount cho distro đã cài trước A14-o. Chỉ chấp nhận thư mục root sở hữu.
if [ ! -e /work ] && [ ! -L /work ]; then
  mkdir -m 0755 -- /work || exit 125
fi
[ -d /work ] && [ ! -L /work ] && [ "$(stat -c '%u:%a' -- /work)" = 0:755 ] || exit 125
parent=/run
[ "$(stat -f -c %T -- /run)" = tmpfs ] || parent=/tmp
stage=$(/usr/bin/mktemp -d "$parent/wo-test.XXXXXX") || exit 125
exec 9<"$stage"
# Khóa giữ trong tiến trình root và được đóng trước khi chạy npm.
/usr/bin/flock -x 9 &&
  chmod 0711 -- "$stage" &&
  install -d -m 0700 -o ${WO_TEST_USER} -g ${WO_TEST_USER} -- "$stage/src" "$stage/home"${structuredReport ? ' "$stage/report"' : ""} || exit 125
# Cây của ghế ở /tmp trên đĩa: để cạnh stage trong /run (tmpfs) thì hai bản cùng tính vào trần bộ nhớ.
build=$(/usr/bin/mktemp -d /tmp/wo-test.XXXXXX) || exit 125
exec 7<"$build"
/usr/bin/flock -x 7 &&
  chmod 0711 -- "$build" &&
  install -d -m 0700 -o ${SEAT_USER} -g ${SEAT_USER} -- "$build/index" "$build/tree" || exit 125

# Giữ mã thoát của test và đọc hết pipe kể cả khi output vượt trần.
run_test() (
  set +e
  (
    (
      echo "$BASHPID" > "$cg/cgroup.procs" && echo 1000 > /proc/self/oom_score_adj || exit 125
      set -o pipefail
      # Dựng cây từ commit, không mạng. Filter của dự án không được giữ khóa hay dấu khởi động.
      /usr/bin/timeout -k 5 ${TREE_LIMIT_SEC} /usr/bin/unshare -n -- /usr/sbin/runuser -u ${SEAT_USER} -- \\
        /bin/sh -c "$8" sh "$build/tree" "$2" "$7" \\
        /usr/bin/env -i "GIT_INDEX_FILE=$build/index/index" "\${@:9}" 3>&- 4>&- 7<&- 8>&- 9<&- >/dev/null 2>&1 || {
        # G8-SEC-01: filter của dự án có thể in bí mật; chữ nó in không được vào kết quả test, WO hay đề bài người rà.
        echo "AO: không dựng được cây test từ commit (Git hoặc filter của dự án lỗi)"
        exit 125
      }
      (
        cd -P -- "$build/tree" && [ "$PWD" = "$build/tree" ] || exit 125
        # Chỉ chép tệp có trong commit: filter có thể sinh thêm tệp cạnh tệp nó xử lý.
        exec /usr/bin/timeout -k 5 ${COPY_LIMIT_SEC} /usr/sbin/runuser -u ${SEAT_USER} -- /usr/bin/tar \\
          --no-recursion --null --verbatim-files-from -T "$build/index/files" -cf - 7<&- 8>&-
      ) 3>&- | /usr/bin/timeout -k 5 ${COPY_LIMIT_SEC} /usr/sbin/runuser -u ${WO_TEST_USER} -- /usr/bin/tar \\
        -C "$stage/src" -xf - --no-same-owner 3>&- 7<&- 8>&- || exit 125
      /usr/bin/rm -rf --one-file-system -- "$build/index" "$build/tree" || exit 125
      exec 7<&-
      # Giữ thư mục /work và dấu khởi động thuộc root.
      chown -hR -- ${WO_TEST_USER}:${WO_TEST_USER} "$stage" &&
        chown root:root -- "$stage" "$stage/.started" &&
        chmod 0755 -- "$stage" && chmod 0600 -- "$stage/.started" || exit 125
      exec /usr/bin/unshare -m -n -p -i -u --fork --mount-proc --propagation private -- /bin/sh -c "$6" sh "$stage" "$3" /bin/sh -c '
      cd -P -- /work/src && [ "$PWD" = /work/src ] || exit 125
      # Thiếu hoặc hỏng node, npm là lỗi máy, không phải test hỏng. Cả hai bước kiểm chạy trước mọi mã của dự án;
      # npm kiểm bằng chính lệnh test, trên một package.json của AO ở thư mục riêng.
      broken_tool() {
        echo "AO: không chạy được $1 trong máy này"
        echo WO_INFRA >&3
        exit 126
      }
      printf "ready" >&4 || exit 125
      exec 4>&-
${nodeTest ? runNodeTest : `      if [ -e package.json ] || [ -L package.json ]; then
        node -e 0 3>&- || broken_tool node
        node -e "$1" 3>&-
        rc=$?
        [ "$rc" -eq 0 ] || [ "$rc" -eq 42 ] || exit "$rc"
      else
        rc=42
      fi
      if [ "$rc" -eq 42 ]; then
        echo WO_TESTS=NONE >&3
        exit 0
      fi
      run_npm() {
        npm test --ignore-scripts --workspaces=false --global=false --prefix "$PWD" \\
          --script-shell=/bin/sh --offline --no-update-notifier --logs-max=0 3>&-
      }
      (
        probe=$(mktemp -d) && cd -P -- "$probe" || exit 1
        printf "{\\"scripts\\":{\\"test\\":\\"echo ok > da-chay\\"}}" > package.json &&
          ${structuredReport ? "AO_TEST_REPORT= " : ""}run_npm >/dev/null && [ -s da-chay ]
        rc=$?
        cd / && rm -rf -- "$probe" && exit "$rc"
      ) || broken_tool npm
      exec 3>&-
${structuredReport ? `      # Dự án chỉ gọi node --test, không tự chọn kiểu in: cho in TAP để AO đếm được từng ca. Node cũ không nhận thì giữ nguyên.
      if NODE_OPTIONS=--test-reporter=tap node -e "const s=String(JSON.parse(require(\\"fs\\").readFileSync(\\"package.json\\",\\"utf8\\")).scripts.test);process.exit(/(^|[ ;&|])node( +-[^ ]+)* +--test( |$)/.test(s)&&!/--test-reporter/.test(s)?0:1)" 2>/dev/null; then
        NODE_OPTIONS=--test-reporter=tap
        export NODE_OPTIONS
      fi
` : ""}      run_npm`}
      ' sh "$4"
    ) </dev/null 3>&2 2>&1 4>"$stage/.started"
    rc=$?
    # Dọn cả tiến trình con còn giữ pipe trước khi chờ tail đọc đến EOF.
    echo 1 > "$cg/cgroup.kill" || { [ "$rc" -ne 0 ] || printf 'WO_PASS_UNCLEAN\\n' >&3; exit 125; }
${structuredReport ? emitReportFor(nodeTest) + "\n" : ""}    exit "$rc"
  ) | /usr/bin/tail -c ${OUTPUT_LIMIT}
  status=("\${PIPESTATUS[@]}")
  [ "\${status[1]}" -eq 0 ] || exit 125
  exit "\${status[0]}"
)

if [ "$5" = 1 ]; then
  # EOF từ wsl.exe báo hủy, kể cả khi app bị đóng đột ngột.
  (
    while IFS= read -r line; do :; done
    kill -TERM "$$"
  ) 0<&0 >/dev/null 2>&1 &
  watchdog=$!
fi
# wait cho phép Bash xử lý trap ngay khi lệnh test vẫn đang chạy.
run_test "$@" &
wait "$!"`;

const testScript = buildTestScript(false);
const testScriptStructured = buildTestScript(true);
const testScriptNodeTest = buildTestScript(true, true);

export async function runWoTests(run, distro, {
  head, gitDir, git, timeoutSec, signal, guarded = false, structuredReport = false, nodeTestFiles = null,
  track = () => {}, untrack = () => {},
}) {
  // git là WO_GIT của app: env -i, biến môi trường, rồi lệnh git kèm tùy chọn an toàn.
  if (typeof head !== "string" || !SHA.test(head) || typeof gitDir !== "string" || !GIT_DIR.test(gitDir)
      || !Array.isArray(git) || git[0] !== "/usr/bin/env" || git[1] !== "-i" || !git.includes("/usr/bin/git")) {
    throw Object.assign(new Error("WO_TEST_TREE"), { code: "WO_TEST_TREE" });
  }
  if (nodeTestFiles !== null && (!structuredReport || !Array.isArray(nodeTestFiles) || !nodeTestFiles.length
      || nodeTestFiles.length > 500 || new Set(nodeTestFiles).size !== nodeTestFiles.length
      || nodeTestFiles.some((file) => typeof file !== "string" || file.length > 300 || !NODE_TEST_FILE.test(file)))) {
    throw Object.assign(new Error("WO_TEST_FILES"), { code: "WO_TEST_FILES" });
  }
  signal?.throwIfAborted();
  const tag = newTag();
  const started = performance.now();
  let result, cleanup;
  track({ tag, distro, kind: guarded ? "wo-test-guarded" : "wo-test" });
  try {
    result = await run(["-d", distro, "-u", "root", "--cd", "/", "-e",
      "/usr/bin/env", "-i", "PATH=" + TEST_PATH, "/bin/bash", "-c",
      nodeTestFiles ? testScriptNodeTest : structuredReport ? testScriptStructured : testScript, "bash",
      tag, gitDir, String(timeoutSec), nodeTestFiles ? nodeTestFiles.map((file) => "./" + file).join("\n") : inspectManifest, signal ? "1" : "0",
      structuredReport ? mountSandboxStructured : mountSandbox,
      head, checkoutTree, ...git.slice(2)],
    { timeoutMs: (TREE_LIMIT_SEC + COPY_LIMIT_SEC + timeoutSec + 30) * 1000, signal, cancelOnStdinClose: Boolean(signal) });
  } catch {
    result = { code: -1, err: "Không gọi được trình chạy npm test" };
  } finally {
    const invoke = async (...args) => run(...args);
    cleanup = guarded ? await finishWoLaunch(invoke, distro, tag, untrack)
      : await cgroupCleanup(invoke, distro, tag);
  }
  if (!guarded && cleanup === "clean" && result.code !== null && !result.signal) untrack(tag);
  const errLines = typeof result.err === "string" ? result.err.split(/\r?\n/) : [];
  if (cleanup === "clean" && !signal?.aborted && !result.signal && result.code === 0
    && errLines.includes("WO_TESTS=NONE")) return "none";
  // M22-09: tách báo cáo có cấu trúc khỏi đuôi stdout 64 KiB (chỉ nhận đúng tag lượt này, trần 8 MiB).
  let report = null;
  let reportMissing = false;
  let reportTruncated = false;
  const jsonPrefix = `WO_REPORT_JSON=${tag}:`;
  const missMark = `WO_REPORT_MISSING=${tag}`;
  const truncMark = `WO_REPORT_TRUNCATED=${tag}`;
  const keptErrLines = [];
  for (const line of errLines) {
    if (structuredReport && line.startsWith(jsonPrefix)) {
      try {
        const buf = Buffer.from(line.slice(jsonPrefix.length), "base64");
        if (buf.length === 0) reportMissing = true;
        else if (buf.length > TEST_REPORT_LIMIT) reportTruncated = true;
        else report = buf.toString("utf8");
      } catch {
        reportMissing = true;
      }
      continue;
    }
    if (structuredReport && line === missMark) { reportMissing = true; continue; }
    if (structuredReport && line === truncMark) { reportTruncated = true; continue; }
    keptErrLines.push(line);
  }
  if (structuredReport && !report && !reportTruncated) reportMissing = true;
  // Mã null: app ngắt wsl.exe vì hết giờ ngoài. npm test quá giờ đã có timeout bên trong, nên đây là lỗi hạ tầng.
  const lost = result.code === null && !result.signal;
  const unavailable = result.code === -1 && !result.signal || lost;
  const code = signal?.aborted || result.signal || (!lost && !Number.isInteger(result.code)) ? -1
    : unavailable ? 126 : result.code;
  const marked = (mark) => keptErrLines.includes(mark);
  // npm test đạt mà bước dọn hỏng là lỗi máy, không phải test hỏng.
  // Bước dọn hỏng đổi mã thành 125, nên dấu WO_INFRA in trước đó vẫn phải tính.
  const infra = code === 126 && unavailable || code === 0 && cleanup !== "clean"
    || [125, 126].includes(code) && marked("WO_INFRA") || code === 125 && marked("WO_PASS_UNCLEAN");
  if (nodeTestFiles && report !== null) report = JSON.stringify(tapToNodeTestReport(report, "/work/src"));
  const cleanErr = keptErrLines.join("\n");
  return { code: code === 0 && cleanup !== "clean" ? 125 : code,
    ...(infra ? { infra } : {}),
    duration_ms: Math.round(performance.now() - started), cleanup,
    output: [result.out, cleanErr].filter(Boolean).join("\n"),
    ...(structuredReport ? { report, report_missing: reportMissing, report_truncated: reportTruncated } : {}) };
}
