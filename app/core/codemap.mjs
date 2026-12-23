import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { evidenceOverhead } from "./evidence.mjs";
import { SECRET_PATTERNS } from "./profiles.mjs";
import { CGROUP_ROOT, newTag } from "./pty.mjs";
import { finishWoLaunch, SEAT_USER, SET_UP_WO_TEST_USER, WO_LAUNCH, WO_TEST_USER } from "./wsl.mjs";

export const CODEMAP_ASSETS = Object.freeze([
  "app/core/codemap-index.mjs",
  ...[
    "tree-sitter-javascript.LICENSE.txt", "tree-sitter-javascript.wasm",
    "tree-sitter-python.LICENSE.txt", "tree-sitter-python.wasm",
    "tree-sitter-tsx.wasm",
    "tree-sitter-typescript.LICENSE.txt", "tree-sitter-typescript.wasm",
    "web-tree-sitter.LICENSE.txt", "web-tree-sitter.mjs", "web-tree-sitter.wasm",
  ].map((name) => "app/vendor/ts/" + name),
]);

const STDOUT_LIMIT = 256 * 1024;
export const CODE_MAP_LIMIT = 3 * 1024;
const INNER_TIMEOUT_SEC = 20;
const TIMEOUT_MS = 25_000;
const MAX_PATH_LEN = 120;
const MAX_NAME_LEN = 200;
const STRUCTURED_PATTERNS = SECRET_PATTERNS.slice(0, -1);
const ENTROPY_RE = new RegExp(SECRET_PATTERNS.at(-1).source, "g");
const PURE_ALPHA = /^[A-Za-z]+$/;
const REDACT_MARKERS = /\[(?:DA_LOC|DUONG_DAN_BI_CAM)\]/;
const FAILURE_CODES = Object.freeze([
  "ASSETS", "LAUNCH", "USER", "CGROUP", "REQUEST", "NODE", "INSTALL", "DB",
  "LS_TREE", "CAT_FILE", "READER", "TIMEOUT", "CLEANUP", "OUTPUT",
]);

export function codeMapFailureCode(code, fallback = "UNKNOWN") {
  return FAILURE_CODES.includes(code) ? code : fallback;
}

function codeMapError(code) {
  return Object.assign(new Error("CODEMAP_" + code), { code });
}

const launch = `set -eu
umask 022
exec 3>&2 2>/dev/null
phase=LAUNCH
trap 'printf "%s\\n" "$phase" >&3' EXIT
${WO_LAUNCH}
phase=USER
${SET_UP_WO_TEST_USER}
phase=CGROUP
mkdir -p -m 0755 -- '${CGROUP_ROOT}'
echo '+memory +pids' > /sys/fs/cgroup/cgroup.subtree_control
echo '+memory +pids' > '${CGROUP_ROOT}/cgroup.subtree_control'
cg='${CGROUP_ROOT}/'"$1"
mkdir -m 0755 -- "$cg"
echo 536870912 > "$cg/memory.max"
echo 0 > "$cg/memory.swap.max"
echo 32 > "$cg/pids.max"
shift
trap - EXIT
rc=0
(
  echo "$BASHPID" > "$cg/cgroup.procs" && echo 1000 > /proc/self/oom_score_adj || { echo CGROUP >&3; exit 125; }
  exec 8<&- 2>&3 3>&-
  exec /usr/bin/timeout -s KILL ${INNER_TIMEOUT_SEC}s /usr/bin/unshare -n -i -- /usr/bin/python3 -I -S -c "$@"
) <&0 || rc=$?
if [ "$rc" -eq 124 ]; then printf 'TIMEOUT\n' >&3; fi
exit "$rc"`;

// Gắn DB và tài nguyên đã kiểm trước khi hạ quyền. AO giữ thư mục cha riêng cho root.
const isolateReader = `set -eu
for dir in /home /root /mnt /run /tmp /var/tmp /dev/shm /dev/mqueue; do
  [ -d "$dir" ] || continue
  /usr/bin/mount -t tmpfs -o mode=0755,nodev,nosuid,noexec tmpfs "$dir"
done
mkdir -m 0755 /run/codemap /run/codemap-assets
/usr/bin/mount --bind "$1" /run/codemap
/usr/bin/mount -o remount,bind,nodev,nosuid,noexec /run/codemap
/usr/bin/mount --bind "$2" /run/codemap-assets
/usr/bin/mount -o remount,bind,ro,nodev,nosuid,noexec /run/codemap-assets
exec /usr/bin/setpriv --reuid=${WO_TEST_USER} --regid=${WO_TEST_USER} --clear-groups --no-new-privs -- \\
  /usr/bin/env -i PATH=/usr/bin:/bin HOME=/run/codemap SQLITE_TMPDIR=/run/codemap LC_ALL=C.UTF-8 /usr/local/bin/node \\
  /run/codemap-assets/codemap-index.mjs /run/codemap-assets/vendor /run/codemap/index.db`;

const supervisor = String.raw`
import base64, fcntl, hashlib, json, os, re, shutil, stat, subprocess as sp, sys
from contextlib import contextmanager
from pathlib import Path

root = Path('/var/lib/orchestra/codemap')
node = Path('/usr/local/bin/node')
devnull = sp.DEVNULL
sha = lambda b: hashlib.sha256(b).hexdigest()

def require(ok):
    if not ok:
        raise ValueError()

@contextmanager
def step(code):
    try:
        yield
    except Exception:
        sys.exit(code)

def secure(path, kind, mode=None, uid=0):
    s = path.lstat()
    m = stat.S_IMODE(s.st_mode)
    require(kind(s.st_mode) and s.st_uid == uid and not m & 0o022)
    require(mode is None or m == mode)
    return m

def secure_parents(path):
    for parent in reversed(path.parents):
        secure(parent, stat.S_ISDIR)

def check_node():
    secure_parents(node)
    target = node
    if node.is_symlink():
        require(node.lstat().st_uid == 0)
        target = Path(os.path.abspath(node.parent / os.readlink(node)))
        secure_parents(target)
    require(secure(target, stat.S_ISREG) & 0o111)

def install(assets):
    secure_parents(root)
    root.mkdir(mode=0o755, exist_ok=True)
    secure(root, stat.S_ISDIR, 0o755)
    manifest = ''.join(name + ' ' + digest + '\n' for name, digest, _ in assets)
    target = root / sha(manifest.encode())

    def check(directory):
        secure(directory, stat.S_ISDIR, 0o755)
        secure(directory / 'vendor', stat.S_ISDIR, 0o755)
        require(set(os.listdir(directory)) == {'codemap-index.mjs', 'vendor'})
        require(set(os.listdir(directory / 'vendor')) == {name[7:] for name, _, _ in assets if name.startswith('vendor/')})
        for name, digest, _ in assets:
            entry = directory / name
            secure(entry, stat.S_ISREG, 0o644)
            require(sha(entry.read_bytes()) == digest)

    fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if not os.path.lexists(target):
            stage = root / '.stage'
            if stage.exists():
                shutil.rmtree(stage)
            stage.mkdir(mode=0o755)
            (stage / 'vendor').mkdir(mode=0o755)
            for name, _, content in assets:
                (stage / name).write_bytes(base64.b64decode(content, validate=True))
            check(stage)
            stage.rename(target)
        check(target)
    finally:
        os.close(fd)
    return target

def private_db(project):
    import pwd
    user = pwd.getpwnam('${WO_TEST_USER}')
    parent = root / 'db'
    parent.mkdir(mode=0o700, exist_ok=True)
    secure(parent, stat.S_ISDIR, 0o700)
    db = parent / project
    # install -d có thể sửa quyền của thư mục đã tồn tại; chỉ dùng khi tạo.
    if not os.path.lexists(db):
        sp.run(['/usr/bin/install', '-d', '-m', '0700', '-o', '${WO_TEST_USER}',
                '-g', '${WO_TEST_USER}', '--', db], check=True, stdin=devnull, stdout=devnull)
    secure(db, stat.S_ISDIR, 0o700, user.pw_uid)
    return db

def capture(argv, limit, stdin=devnull):
    with sp.Popen(argv, stdin=stdin, stdout=sp.PIPE, stderr=devnull) as child:
        data = child.stdout.read(limit + 1)
        if len(data) > limit:
            child.kill()
            raise ValueError()
        require(child.wait() == 0)
    return data

EXTERNAL_DIRS = {'vendor', 'node_modules', 'third_party', 'dist', 'build', 'out'}

def select(tree):
    require(not tree or tree.endswith(b'\0'))
    files = []
    remaining = 64 * 1024 * 1024
    for entry in tree.split(b'\0')[:-1]:
        meta, name = entry.split(b'\t', 1)
        mode, kind, oid, size = meta.split()
        if mode not in (b'100644', b'100755') or kind != b'blob':
            continue
        if not name.endswith((b'.js', b'.mjs', b'.cjs', b'.jsx', b'.ts', b'.mts', b'.cts', b'.tsx', b'.py')):
            continue
        try:
            path = name.decode('utf-8')
        except UnicodeDecodeError:
            continue
        if len(path) > 120 or not path.isprintable() or re.search(r'\s{2,}', path):
            continue
        if any(part.lower() in EXTERNAL_DIRS for part in re.split(r'[\\/]', path)[:-1]):
            continue
        require(re.fullmatch(rb'[0-9a-f]{40}', oid) and size.isdigit())
        count = int(size)
        if count > min(512 * 1024, remaining):
            continue
        files.append(dict(path=path, oid=oid.decode(), size=count))
        remaining -= count
        if len(files) == 5000:
            break
    return files

def main():
    isolate, *git = sys.argv[1:]
    with step('REQUEST'):
        payload = sys.stdin.buffer.read(12 * 1024 * 1024 + 1)
        require(len(payload) <= 12 * 1024 * 1024)
        request = json.loads(payload)
        del payload
        project, commit = request['project'], request['commit']
        require(re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,63}', project))
        require(re.fullmatch(r'[0-9a-f]{40}', commit))
    with step('NODE'):
        check_node()
    with step('INSTALL'):
        assets = install(request['assets'])
    with step('DB'):
        db = private_db(project)
    git = ['/usr/bin/setpriv', '--reuid=${SEAT_USER}', '--regid=${SEAT_USER}', '--init-groups',
           '--no-new-privs', '--', *git, '--git-dir=/home/seat/work/' + project + '/.git']
    with step('LS_TREE'):
        files = select(capture(git + ['ls-tree', '-r', '-z', '-l', commit], 16 * 1024 * 1024))
    with step('CAT_FILE'), os.fdopen(os.memfd_create('codemap-oids'), 'w+b') as oids, \
         os.fdopen(os.memfd_create('codemap-input'), 'w+b') as data:
        for f in files:
            oids.write(f['oid'].encode() + b'\n')
        oids.seek(0)
        limit = sum(40 + len(' blob \n\n') + len(str(f['size'])) + f['size'] for f in files)
        header = dict(v=1, project=project, commit=commit, task=request['task'], files=files)
        data.write(json.dumps(header).encode() + b'\n')
        batch = capture(git + ['cat-file', '--batch'], limit, oids)
        require(len(batch) == limit)
        data.write(batch)
        del batch
        data.seek(0)
        with step('READER'):
            reader = ['/usr/bin/unshare', '-m', '-p', '--fork', '--kill-child', '--mount-proc',
                      '--propagation', 'private', '--', '/bin/sh', '-c', isolate, 'sh', db, assets]
            sys.stdout.buffer.write(capture(reader, ${STDOUT_LIMIT}, data))

try:
    main()
except Exception:
    sys.exit('LAUNCH')
`;

function clean(value, maxLen = MAX_NAME_LEN) {
  return typeof value === "string" && Array.from(value).length <= maxLen
    ? value.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, "") : "";
}

function isSafePiece(value, redact) {
  if (!value || REDACT_MARKERS.test(value)) return false;
  if (STRUCTURED_PATTERNS.some((re) => re.test(value))) return false;
  const filtered = redact(value);
  if (filtered === value) return true;
  let matched = false;
  let allPureAlpha = true;
  const expected = value.replace(ENTROPY_RE, (match) => {
    matched = true;
    if (!PURE_ALPHA.test(match)) allPureAlpha = false;
    return "[DA_LOC]";
  });
  return matched && allPureAlpha && filtered === expected;
}

function isSafeWholePath(filePath, redact) {
  if (REDACT_MARKERS.test(filePath)) return false;
  if (STRUCTURED_PATTERNS.some((re) => re.test(filePath))) return false;
  for (const probe of [filePath, "/" + filePath]) {
    const filtered = redact(probe, { pathField: true });
    if (filtered === probe) continue;
    const expected = probe.replace(ENTROPY_RE, "[DA_LOC]");
    if (expected === probe || filtered !== expected) return false;
  }
  return true;
}

function isSafePath(filePath, redact) {
  if (/\s{2,}/u.test(filePath)) return false;
  const parts = filePath.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) return false;
  if (!isSafeWholePath(filePath, redact)) return false;
  return parts.every((part) => isSafePiece(part, redact));
}

export function renderCodeMap(out, redact = (s) => s) {
  if (typeof out !== "string" || Buffer.byteLength(out) > STDOUT_LIMIT || !/^[^\r\n]+\r?\n(?![\s\S])/.test(out)) {
    throw new Error("CODEMAP_OUTPUT");
  }
  const { v, items, stats } = JSON.parse(out) ?? {};
  const count = (n) => Number.isSafeInteger(n) && n >= 0;
  if (v !== 1 || !Array.isArray(items) || !stats
      || !["files", "parsed", "cached", "skipped"].every((key) => count(stats[key]))
      || !Number.isFinite(stats.ms) || stats.ms < 0) throw new Error("CODEMAP_OUTPUT");

  // +1 cho dấu ? báo cạnh chưa chắc sau tên dài tối đa MAX_NAME_LEN.
  const names = (list) => Array.isArray(list) && list.length <= 5 ? list.map((item) => clean(item, MAX_NAME_LEN + 1)) : null;
  const isSafeName = (value) => !/\s/u.test(value) && isSafePiece(value, redact);
  // WoManager bọc lại mỗi lượt, kể cả khi dùng chung bản đồ.
  let bytes = evidenceOverhead("code_map");
  const rows = [];
  for (const item of items.slice(0, 20)) {
    const { path, line, kind, name, calls, called_by } = item ?? {};
    const file = clean(path, MAX_PATH_LEN);
    const type = clean(kind);
    const symbol = clean(name);
    const outgoing = names(calls), incoming = names(called_by);
    if (!count(line) || line < 1 || !outgoing || !incoming
        || ![file, type, symbol, ...outgoing, ...incoming].every(Boolean)
        || !isSafePath(file, redact) || !isSafeName(type) || !isSafeName(symbol)) continue;
    const safeOutgoing = outgoing.filter(isSafeName);
    const safeIncoming = incoming.filter(isSafeName);
    const row = `${file}:${line} ${type} ${symbol} → gọi: ${safeOutgoing.join(", ") || "—"}; được gọi bởi: ${safeIncoming.join(", ") || "—"}\n`;
    const rowBytes = Buffer.byteLength(row);
    if (bytes + rowBytes > CODE_MAP_LIMIT) break;
    bytes += rowBytes;
    rows.push(row);
  }
  return { block: rows.join(""), stats: { items: rows.length, bytes: rows.length ? bytes : 0, ms: stats.ms } };
}

export async function runCodeMap(run, { distro, project, commit, task, git, signal, track, untrack,
  redact, readAsset = (name) => readFileSync(new URL("../../" + name, import.meta.url)) }) {
  signal?.throwIfAborted();
  let assets;
  try {
    assets = CODEMAP_ASSETS.map((name) => {
      const data = readAsset(name);
      const leaf = name.split("/").at(-1);
      return [name.startsWith("app/vendor/") ? "vendor/" + leaf : leaf,
        createHash("sha256").update(data).digest("hex"), data.toString("base64")];
    });
  } catch {
    throw codeMapError("ASSETS");
  }
  const input = JSON.stringify({ project, commit, task, assets });
  const tag = newTag();
  track({ tag, distro, kind: "code-map-guarded" });
  const started = Date.now();
  let result, cleanup, runError;
  try {
    result = await run(["-d", distro, "-u", "root", "--cd", "/", "-e",
      "/usr/bin/env", "-i", "PATH=/usr/bin:/bin", "/bin/bash", "-c", launch, "bash",
      tag, supervisor, isolateReader, ...git],
    { input, signal, timeoutMs: TIMEOUT_MS, preserveNul: true, maxBuffer: STDOUT_LIMIT });
  } catch (error) {
    runError = codeMapError(error?.code === "ETIMEDOUT" ? "TIMEOUT" : "LAUNCH");
  } finally {
    cleanup = await finishWoLaunch((args, options) => run(args, { ...options, timeoutMs: 2000 }),
      distro, tag, untrack).catch(() => "unknown");
  }
  if (runError) {
    runError.cleanup = cleanup;
    throw runError;
  }
  if (result?.code !== 0) {
    const code = typeof result?.err === "string" ? result.err.trim() : null;
    const timedOut = result?.code === 124 || Boolean(result?.timed_out)
      || (result?.code === null && !signal?.aborted && Date.now() - started >= TIMEOUT_MS - 500);
    const error = codeMapError(codeMapFailureCode(code, timedOut ? "TIMEOUT" : "LAUNCH"));
    error.cleanup = cleanup;
    throw error;
  }
  if (cleanup !== "clean") throw Object.assign(codeMapError("CLEANUP"), { cleanup });
  signal?.throwIfAborted();
  try {
    return renderCodeMap(result.out, redact);
  } catch {
    throw codeMapError("OUTPUT");
  }
}

// V1.25.1: đề bài cho bản đồ của người rà. Lấy đường dẫn tệp đổi và tên hàm/lớp đổi trong diff,
// để bản đồ chỉ ra nơi gọi và nơi được gọi của chỗ vừa sửa. Chỉ là gợi ý; sai thì bản đồ nhạt đi, không hỏng.
const AUDIT_TASK_PATHS = 40;
const AUDIT_TASK_NAMES = 30;
const AUDIT_TASK_LIMIT = 4000;
const AUDIT_DECL = /^[+-]\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?|class|def)\s+([\p{L}_$][\p{L}\p{N}_$]*)/u;
const AUDIT_METHOD = /^[+-]\s*(?:static\s+)?(?:async\s+)?(#?[\p{L}_$][\p{L}\p{N}_$]*)\s*\([^)]*\)\s*\{\s*$/u;
const AUDIT_HUNK = /^@@[^@]*@@\s*(.*)$/;
const AUDIT_SKIP = new Set(["if", "for", "while", "switch", "catch", "function", "return", "else"]);

export function auditMapTask(diff) {
  if (typeof diff !== "string" || !diff) return "";
  const paths = [];
  const names = [];
  const seenP = new Set();
  const seenN = new Set();
  const addName = (name) => {
    if (!name || name.length < 2 || name.length > 80 || AUDIT_SKIP.has(name) || seenN.has(name)
      || names.length >= AUDIT_TASK_NAMES) return;
    seenN.add(name);
    names.push(name);
  };
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) {
      const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line.replace(/\r$/, ""));
      const p = m?.[2];
      if (p && !/\s/.test(p) && !p.startsWith('"') && !seenP.has(p) && paths.length < AUDIT_TASK_PATHS) { seenP.add(p); paths.push(p); }
      continue;
    }
    const hunk = AUDIT_HUNK.exec(line);
    if (hunk) {
      const ctx = AUDIT_DECL.exec("+" + hunk[1]) ?? AUDIT_METHOD.exec("+" + hunk[1]);
      if (ctx) addName(ctx[1]);
      continue;
    }
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    const m = AUDIT_DECL.exec(line) ?? AUDIT_METHOD.exec(line);
    if (m) addName(m[1]);
  }
  const task = [...paths, ...names.map((n) => "`" + n + "`")].join(" ");
  return task.length > AUDIT_TASK_LIMIT ? task.slice(0, AUDIT_TASK_LIMIT) : task;
}
