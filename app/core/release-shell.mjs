// A29-4 (E4, E5). Phần chạy trong máy WSL dưới quyền root: lấy mã đúng commit, chạy từng bước của gói đã ghim, sao lưu.
// Ghế AI chạy bằng user khác nên không đọc được thư mục, biến môi trường hay khóa ở đây.
import { CGROUP_ROOT, cgroupCleanup, newTag } from "./pty.mjs";
import { SEAT_USER } from "./wsl.mjs";

export const DEPLOY_ROOT = "/var/lib/orchestra/ao-deploy";
export const BACKUP_ROOT = "/var/lib/orchestra/ao-backups";
const PROJECT_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const fail = (code, extra = {}) => { throw Object.assign(new Error(code), { code, ...extra }); };

const COMMON = String.raw`
import base64, hashlib, json, os, shutil, stat, subprocess, sys
os.umask(0o077)
D, B = "${DEPLOY_ROOT}", "${BACKUP_ROOT}"
ENV = {"PATH": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", "LANG": "C.UTF-8", "HOME": "/root"}
def root(p):
    os.makedirs(p, mode=0o700, exist_ok=True)
    s = os.lstat(p)
    if not stat.S_ISDIR(s.st_mode) or s.st_uid != 0: raise SystemExit("AO_ROOT_DIR")
    os.chmod(p, 0o700)
root("/var/lib/orchestra/ao-deploy"); root("/var/lib/orchestra/ao-backups")
q = json.loads(sys.stdin.buffer.read())
def done(**k):
    sys.stdout.write("AO_RESULT=" + json.dumps(k) + "\n"); sys.stdout.flush()
`;
// Kho dự án do ghế AI sở hữu nên cấu hình Git trong đó không đáng tin. Ghế chỉ đóng gói đối tượng; root nạp vào kho riêng và
// đọc theo mã băm, nên nội dung luôn đúng commit đã chọn.
const OBJECTS = String.raw`
def objects(work, project, commit):
    g = os.path.join(work, "git")
    env = dict(ENV, GIT_CONFIG_GLOBAL="/dev/null", GIT_CONFIG_SYSTEM="/dev/null", GIT_TERMINAL_PROMPT="0")
    subprocess.run(["git", "init", "-q", "--bare", g], check=True, env=env, stdout=subprocess.DEVNULL)
    src = subprocess.Popen(["/usr/sbin/runuser", "-u", "${SEAT_USER}", "--", "/usr/bin/env", "-i", "PATH=" + ENV["PATH"], "HOME=/nonexistent",
        "git", "--no-replace-objects", "--git-dir=/home/seat/work/" + project + "/.git", "pack-objects", "--revs", "--stdout", "-q"],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, cwd="/")
    src.stdin.write((commit + "\n").encode()); src.stdin.close()
    subprocess.run(["git", "--git-dir=" + g, "index-pack", "--stdin"], check=True, env=env, stdin=src.stdout, stdout=subprocess.DEVNULL)
    src.stdout.close()
    if src.wait() != 0: raise SystemExit("AO_GIT_PACK")
    def git(*a, **k): return subprocess.run(["git", "--no-replace-objects", "--git-dir=" + g, *a], check=True, env=env, stdout=subprocess.PIPE, **k).stdout
    if git("cat-file", "-t", commit).strip() != b"commit": raise SystemExit("AO_GIT_COMMIT")
    return git
`;
export const KIT_PY = COMMON + OBJECTS + String.raw`
import tempfile
work = tempfile.mkdtemp(prefix="kit-", dir=D)
try:
    git = objects(work, q["project"], q["commit"])
    pre = "deploy/" + q["target"] + "/"
    rows, total, out = [r for r in git("ls-tree", "-r", "-l", "-z", q["commit"], pre).split(b"\0") if r], 0, []
    if len(rows) > 200: done(error="KIT_TOO_LARGE"); raise SystemExit(0)
    for r in rows:
        meta, name = r.split(b"\t", 1)
        mode, kind, oid, size = meta.split()
        if mode not in (b"100644", b"100755") or kind != b"blob": done(error="KIT_PATH"); raise SystemExit(0)
        total += int(size)
        if total > 2 * 1024 * 1024: done(error="KIT_TOO_LARGE"); raise SystemExit(0)
        out.append({"path": name.decode("utf-8", "strict")[len(pre):], "b64": base64.b64encode(git("cat-file", "blob", oid.decode())).decode()})
    done(files=out)
finally:
    shutil.rmtree(work, ignore_errors=True)
`;
export const PREPARE_PY = COMMON + OBJECTS + String.raw`
d = os.path.join(D, q["id"])
shutil.rmtree(d, ignore_errors=True)
os.mkdir(d, 0o700); os.mkdir(d + "/kit", 0o700); os.mkdir(d + "/src", 0o700)
for f in q["kit"]:
    p = os.path.join(d, "kit", f["path"]); data = base64.b64decode(f["b64"])
    if hashlib.sha256(data).hexdigest() != f["sha256"] or os.path.relpath(p, d + "/kit").startswith(".."): raise SystemExit("AO_KIT")
    os.makedirs(os.path.dirname(p), mode=0o700, exist_ok=True)
    fd = os.open(p, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o500)
    with os.fdopen(fd, "wb") as h: h.write(data)
git = objects(d, q["project"], q["commit"])
if git("ls-tree", q["commit"]): git("--work-tree=" + d + "/src", "checkout", "-f", "-q", q["commit"], "--", ".", cwd=d + "/src")
shutil.rmtree(d + "/git")
done(ok=True)
`;
export const STEP_PY = COMMON + String.raw`
d, step = os.path.join(D, q["id"]), q["step"]
cg = "${CGROUP_ROOT}/" + q["tag"]
os.makedirs("${CGROUP_ROOT}", mode=0o755, exist_ok=True); os.mkdir(cg, 0o755)
with open(cg + "/cgroup.procs", "w") as h: h.write(str(os.getpid()))
work = os.path.join(d, "work")
shutil.rmtree(work, ignore_errors=True); os.mkdir(work, 0o700)
env = dict(ENV); env.update(q["secrets"]); env.update(q["env"])
env.update(AO_STEP=step, AO_SRC=d + "/src", AO_WORK_DIR=work, AO_STOP_FILE=d + "/stop")
if q.get("backup"):
    root(os.path.join(B, q["key"]))
    b = os.path.join(B, q["key"], q["backup"])
    if step == "backup": os.mkdir(b, 0o700)
    env["AO_BACKUP_DIR"] = b
os.chdir(work)
null = os.open("/dev/null", os.O_RDONLY); os.dup2(null, 0)
os.execve("/bin/bash", ["bash", "--noprofile", "--norc", os.path.join(d, "kit", step + ".sh")], env)
`;
export const MANIFEST_PY = COMMON + String.raw`
b = os.path.join(B, q["key"], q["backup"])
rows, size, solid = [], 0, 0
os.sync()
for base, dirs, files in os.walk(b, onerror=lambda e: (_ for _ in ()).throw(e)):
    dirs.sort()
    for n in sorted(files + [x for x in dirs if os.path.islink(os.path.join(base, x))]):
        p = os.path.join(base, n); s = os.lstat(p); rel = os.path.relpath(p, b)
        if stat.S_ISLNK(s.st_mode): rows.append([rel, "link", os.readlink(p)]); continue
        if not stat.S_ISREG(s.st_mode): done(error="BACKUP_FILE"); raise SystemExit(0)
        h = hashlib.sha256()
        with open(p, "rb") as f:
            for part in iter(lambda: f.read(1 << 20), b""): h.update(part)
        rows.append([rel, s.st_size, h.hexdigest()]); size += s.st_size; solid += 1 if s.st_size else 0
done(files=len(rows), solid=solid, bytes=size, digest=hashlib.sha256(json.dumps(sorted(rows, key=lambda r: r[0])).encode()).hexdigest())
`;
const SMALL_PY = COMMON + String.raw`
if q["op"] == "stop":
    d = os.path.join(D, q["id"])
    if os.path.isdir(d): open(d + "/stop", "w").close()
elif q["op"] == "clean": shutil.rmtree(os.path.join(D, q["id"]), ignore_errors=True)
elif q["op"] == "drop":
    p = os.path.join(B, q["key"], q["backup"])
    if os.path.lexists(p): shutil.rmtree(p)
elif q["op"] == "have":
    p = os.path.join(B, q["key"])
    done(ids=sorted(os.listdir(p)) if os.path.isdir(p) else []); raise SystemExit(0)
done(ok=True)
`;

// Đẩy đúng một commit lên kho đã khai. Dùng kho riêng của root nên cấu hình, hook và trình giữ mật khẩu trong kho dự án không có tác dụng.
export const PUSH_PY = COMMON + OBJECTS + String.raw`
import tempfile
work = tempfile.mkdtemp(prefix="push-", dir=D)
try:
    git = objects(work, q["project"], q["commit"])
    ask = os.path.join(work, "ask")
    with open(ask, "w") as h: h.write('#!/bin/sh\ncase "$1" in Username*) printf %s "$AO_PUSH_USER";; *) printf %s "$AO_PUSH_KEY";; esac\n')
    os.chmod(ask, 0o700)
    env = dict(ENV, GIT_CONFIG_GLOBAL="/dev/null", GIT_CONFIG_SYSTEM="/dev/null", GIT_TERMINAL_PROMPT="0", GIT_ASKPASS=ask, AO_PUSH_USER=q["user"], AO_PUSH_KEY=q["key"], GIT_ALLOW_PROTOCOL="https")
    r = subprocess.run(["git", "-c", "credential.helper=", "-c", "http.followRedirects=false", "-c", "core.hooksPath=/dev/null", "--git-dir=" + os.path.join(work, "git"),
        "push", "--porcelain", q["url"], q["commit"] + ":refs/heads/" + q["branch"]], env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=540)
    text = r.stdout.decode("utf-8", "replace").replace(q["key"], "***")
    if r.returncode == 0: done(ok=True)
    else: done(error="RELEASE_PUSH_REJECTED" if "[rejected]" in text else "RELEASE_PUSH_FAILED", detail=text[-600:])
finally:
    shutil.rmtree(work, ignore_errors=True)
`;
// Tệp quy trình CI ở commit: chỉ báo tên tệp và mã băm, người dùng tự xem nội dung trong kho của mình.
export const CI_PY = COMMON + OBJECTS + String.raw`
import tempfile
work = tempfile.mkdtemp(prefix="ci-", dir=D)
try:
    git = objects(work, q["project"], q["commit"])
    names = [".github/workflows/", ".gitlab-ci.yml", ".circleci/", "azure-pipelines.yml", "bitbucket-pipelines.yml", "Jenkinsfile", ".drone.yml", ".woodpecker/", ".woodpecker.yml", ".buildkite/",
        "vercel.json", "netlify.toml", "fly.toml", "render.yaml", "wrangler.toml", "app.yaml"]
    raw = git("ls-tree", "-r", "-z", q["commit"], *names)
    done(files=[r.split(b"\t", 1)[1].decode("utf-8", "replace") for r in raw.split(b"\0") if r][:100], digest=hashlib.sha256(raw).hexdigest())
finally:
    shutil.rmtree(work, ignore_errors=True)
`;

const RESULT_RE = /^AO_RESULT=(\{.*\})\r?$/m;
const last = (out) => {
  const line = String(out ?? "").trimEnd().split(/\r?\n/).at(-1) ?? "";
  try { const v = JSON.parse(line); return v && typeof v === "object" && !Array.isArray(v) ? v : null; } catch { return null; }
};
const rootPy = (distro, script) => ["-d", distro, "-u", "root", "--cd", "/", "-e", "/usr/bin/env", "-i", "/usr/bin/python3", "-I", "-c", script];

// Các trường một bước được trả; trường khác bị bỏ, vì tên trường cũng có thể chứa khóa.
const FACTS = new Set(["version", "frozen", "data_time", "ok", "data_changed", "code_rollback", "data_rollback", "took_writes"]);
// Khóa có thể hiện ra ở dạng nguyên văn hoặc đã mã hóa trong JSON (Python đổi cả chữ ngoài ASCII).
const spellings = (v) => {
  const json = JSON.stringify(v).slice(1, -1);
  return [...new Set([v, json, json.replace(/[^\x20-\x7e]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"))])].sort((a, b) => b.length - a.length);
};

export class ReleaseShell {
  #run; #track; #untrack; #redact;
  constructor({ run, track = () => {}, untrack = () => {}, redact = (s) => s }) { this.#run = run; this.#track = track; this.#untrack = untrack; this.#redact = redact; }

  async #call(distro, script, body, timeoutMs = 600_000) {
    const r = await this.#run(rootPy(distro, script), { input: JSON.stringify(body), timeoutMs });
    let value = null;
    try { value = JSON.parse(RESULT_RE.exec(r.out ?? "")?.[1] ?? "null"); } catch { /* xử như hỏng */ }
    if (r.code !== 0 || !value) fail("RELEASE_SHELL", { detail: this.#redact(String(r.err ?? "").trim().split(/\r?\n/).at(-1) ?? "").slice(0, 300) });
    if (value.error) fail(value.error, value.detail ? { detail: this.#redact(String(value.detail)) } : {});
    return value;
  }
  async readKit({ distro, project, commit, target }) {
    if (!PROJECT_RE.test(project)) fail("RELEASE_PROJECT");
    const { files } = await this.#call(distro, KIT_PY, { project, commit, target });
    return files.map((f) => ({ path: f.path, data: Buffer.from(f.b64, "base64") }));
  }
  readCi({ distro, project, commit }) {
    if (!PROJECT_RE.test(project)) fail("RELEASE_PROJECT");
    return this.#call(distro, CI_PY, { project, commit });
  }
  push({ distro, project, commit, url, branch, user, key }) {
    if (!PROJECT_RE.test(project)) fail("RELEASE_PROJECT");
    return this.#call(distro, PUSH_PY, { project, commit, url, branch, user, key });
  }
  prepare({ distro, project, commit, id, kit }) {
    if (!PROJECT_RE.test(project)) fail("RELEASE_PROJECT");
    return this.#call(distro, PREPARE_PY, { id, project, commit, kit: kit.files });
  }
  manifest({ distro, key, backup }) { return this.#call(distro, MANIFEST_PY, { key, backup }, 4 * 3600_000); }
  backups({ distro, key }) { return this.#call(distro, SMALL_PY, { op: "have", key }, 60_000).then((r) => r.ids); }
  drop({ distro, key, backup }) { return this.#call(distro, SMALL_PY, { op: "drop", key, backup }); }
  clean({ distro, id }) { return this.#call(distro, SMALL_PY, { op: "clean", id }); }
  // Báo cho script đang ghi biết người dùng đã Dừng: script không mở thao tác ghi mới.
  askStop({ distro, id }) { return this.#call(distro, SMALL_PY, { op: "stop", id }, 60_000); }

  // Trả { ok, unknown, facts, code, tail }. unknown: không biết bước đã chạy tới đâu.
  async step({ distro, id, key, step, env, secrets, backup, timeoutMs, signal }) {
    const tag = newTag();
    this.#track({ tag, distro, kind: "deploy", profile_id: null });
    let r, cleaned = "unknown";
    try {
      r = await this.#run(rootPy(distro, STEP_PY), { input: JSON.stringify({ id, key, step, tag, env, secrets, backup }), timeoutMs, signal })
        .catch((error) => ({ code: -1, out: "", err: String(error?.message ?? error) }));
    } finally {
      cleaned = await cgroupCleanup(this.#run, distro, tag);
      if (cleaned === "clean") this.#untrack(tag);
    }
    const hide = (text) => Object.values(secrets ?? {}).flatMap(spellings).reduce((t, v) => t.replaceAll(v, "***"), text);
    // Đọc kết quả trước rồi mới che, để khóa trùng tên một trường không làm hỏng kết quả.
    const hideIn = (facts) => facts && Object.fromEntries(Object.entries(facts).filter(([k, v]) => FACTS.has(k) && (v === null || typeof v !== "object")).map(([k, v]) => [k, typeof v === "string" ? hide(v) : v]));
    const tail = this.#redact(hide(String(r.out ?? "") + "\n" + String(r.err ?? "")).trim()).slice(-8000);
    const known = Number.isInteger(r.code) && r.code >= 0 && cleaned === "clean";
    return { ok: known && r.code === 0, unknown: !known, facts: hideIn(last(r.out)), code: r.code, tail };
  }
}
