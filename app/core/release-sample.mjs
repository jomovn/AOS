// A29-4: gói mẫu "Thư mục trong máy này". Mỗi bản nằm ở releases/<commit>, liên kết current trỏ bản đang chạy, dữ liệu ở data/.
// Dùng ngay được khi dự án chưa có máy chủ; không chạy mã nào của dự án.
import { KIT_MANIFEST, STEPS } from "./release-store.mjs";

export const SAMPLE_ROOT = "/srv/ao-apps";
const PY = String.raw`import ctypes, datetime, hashlib, json, os, shutil, stat, sys, time
step, target, project = os.environ["AO_STEP"], os.environ["AO_TARGET"], os.environ["AO_PROJECT"]
base = os.path.join("${SAMPLE_ROOT}", project, target)
rel, cur, data, ice = (os.path.join(base, x) for x in ("releases", "current", "data", "frozen.json"))
bak, work = os.environ.get("AO_BACKUP_DIR"), os.environ["AO_WORK_DIR"]

def say(**k): print(json.dumps(k)); sys.exit(0)
def stopped():
    if os.path.exists(os.environ["AO_STOP_FILE"]): sys.exit("Đã dừng trước khi ghi")
def version(): return os.path.basename(os.readlink(cur)) if os.path.islink(cur) else ""
def walk(d):
    for b, ds, fs in os.walk(d):
        ds.sort()
        for n in sorted(ds + fs): yield os.path.join(b, n)
def digest(d):
    out = []
    for p in walk(d):
        r, s = os.path.relpath(p, d), os.lstat(p)
        if r == ".ao-files.json": continue
        if stat.S_ISLNK(s.st_mode): out.append([r, "link", os.readlink(p)])
        elif stat.S_ISDIR(s.st_mode): out.append([r, "dir", ""])
        elif stat.S_ISREG(s.st_mode):
            h = hashlib.sha256()
            with open(p, "rb") as f:
                for part in iter(lambda: f.read(1 << 20), b""): h.update(part)
            out.append([r, "file", h.hexdigest()])
        else: sys.exit("Có tệp đặc biệt không sao lưu được: " + r)
    return hashlib.sha256(json.dumps(sorted(out)).encode()).hexdigest()
def modes(d): return {os.path.relpath(p, d): stat.S_IMODE(os.lstat(p).st_mode) for p in [d, *walk(d)] if not os.path.islink(p)}
def setmodes(d, m, keep=0o7777):
    for r, v in m.items():
        p = os.path.normpath(os.path.join(d, r))
        if os.path.lexists(p) and not os.path.islink(p): os.chmod(p, v & keep)
def copy(a, b):
    shutil.copytree(a, b, symlinks=True)
    for p in [a, *walk(a)]:
        s = os.lstat(p); os.lchown(os.path.normpath(os.path.join(b, os.path.relpath(p, a))), s.st_uid, s.st_gid)
def load(p):
    with open(p, encoding="utf-8") as f: return json.load(f)
def dump(p, v):
    # Mã của dự án có thể chứa sẵn liên kết trùng tên này: gỡ đi rồi tạo mới, không bao giờ ghi xuyên qua.
    if os.path.lexists(p + ".tmp"): os.remove(p + ".tmp")
    with open(p + ".tmp", "x", encoding="utf-8") as f: json.dump(v, f); f.flush(); os.fsync(f.fileno())
    os.replace(p + ".tmp", p)
def point(sha, b=None):
    b = b or base; t = os.path.join(b, "current.new")
    if os.path.lexists(t): os.remove(t)
    os.symlink("releases/" + sha, t); os.replace(t, os.path.join(b, "current"))
# Đổi chỗ hai thư mục trong một lệnh của nhân Linux: mất điện lúc nào thì đường dẫn cũng luôn có đủ một bản.
def install(new, d):
    os.sync()
    if not os.path.isdir(d): os.replace(new, d); return os.sync()
    c = ctypes.CDLL(None, use_errno=True)
    if c.renameat2(-100, os.fsencode(new), -100, os.fsencode(d), 2): sys.exit("Không đổi chỗ được thư mục: " + os.strerror(ctypes.get_errno()))
    os.sync(); shutil.rmtree(new)
# Bộ quyền ghi theo số inode của từng cây: bị ngắt trước hay sau lúc đổi chỗ thì mở ghi vẫn áp đúng bộ của cây đang ở đó.
def ino(d): return str(os.stat(d).st_ino)
def icemodes(): return load(ice).get(ino(data), {})
def renew(to):
    d = os.path.join(rel, to); t = d + ".tmp"
    shutil.rmtree(t, ignore_errors=True); copy(os.path.join(bak, "app"), t); stopped(); install(t, d)
def good(d):
    try: return load(os.path.join(d, ".ao-files.json"))["digest"] == digest(d)
    except (OSError, ValueError, KeyError): return False
def writers():
    out = []
    for pid in filter(str.isdigit, os.listdir("/proc")):
        try:
            for fd in os.listdir("/proc/" + pid + "/fd"):
                try:
                    if not os.readlink("/proc/" + pid + "/fd/" + fd).startswith(data + "/"): continue
                    with open("/proc/" + pid + "/fdinfo/" + fd) as f: flags = [x for x in f if x.startswith("flags:")]
                    if int(flags[0].split()[1], 8) & 3: out.append(pid)
                except OSError: pass
            with open("/proc/" + pid + "/maps") as f:
                for x in f:
                    q = x.split(None, 5)
                    if len(q) > 5 and q[1][1] == "w" and q[1][3] == "s" and q[5].startswith(data + "/"): out.append(pid)
        except OSError: pass
    return out

if step == "version": say(version=version(), frozen=os.path.exists(ice))
if step == "backup":
    at = datetime.datetime.now(datetime.timezone.utc).isoformat()
    m = icemodes() if os.path.exists(ice) else modes(data) if os.path.isdir(data) else {}
    if os.path.isdir(data): copy(data, os.path.join(bak, "data"))
    else: os.mkdir(os.path.join(bak, "data"))
    v = version()
    if v: copy(os.path.join(rel, v), os.path.join(bak, "app"))
    dump(os.path.join(bak, "meta.json"), dict(version=v, data_time=at, modes=m, digest=digest(os.path.join(bak, "data"))))
    say(data_time=at)
if step == "restore-test":
    m = load(os.path.join(bak, "meta.json"))
    copy(os.path.join(bak, "data"), os.path.join(work, "data"))
    same = digest(os.path.join(work, "data")) == m["digest"]
    to = os.environ.get("AO_ROLLBACK_TO", m["version"])
    app = False
    if to:
        # Bản nằm trong bản sao thì thử đúng bản đó, vì thư mục releases có thể mất.
        src = os.path.join(bak, "app") if to == m["version"] else os.path.join(rel, to) if os.path.isdir(os.path.join(rel, to)) else None
        if src:
            os.mkdir(os.path.join(work, "releases")); copy(src, os.path.join(work, "releases", to)); point(to, work)
            app = good(os.path.realpath(os.path.join(work, "current")))
    # Gói này chỉ đổi liên kết mã, không chuyển đổi dữ liệu.
    say(ok=same, data_changed=False, code_rollback=app if to else None, data_rollback=same and (app if to else True))
if step == "deploy":
    sha = os.environ["AO_COMMIT"]; d = os.path.join(rel, sha)
    os.makedirs(rel, exist_ok=True); os.makedirs(data, exist_ok=True)
    for p in (os.path.dirname(os.path.dirname(base)), os.path.dirname(base), base, rel): os.chmod(p, 0o755)
    if not good(d):
        shutil.rmtree(d + ".tmp", ignore_errors=True); shutil.copytree(os.environ["AO_SRC"], d + ".tmp", symlinks=True)
        for p in [d + ".tmp", *walk(d + ".tmp")]:
            if not os.path.islink(p): os.chmod(p, 0o755 if os.path.isdir(p) or os.stat(p).st_mode & 0o100 else 0o644)
        dump(os.path.join(d + ".tmp", ".ao-files.json"), dict(digest=digest(d + ".tmp")))
        stopped()
        install(d + ".tmp", d)
    stopped()
    dump(os.path.join(base, "deployed.json"), dict(at=time.time()))
    point(sha)
    keep = {sha, os.environ.get("AO_PREV_VERSION")}
    for old in sorted((x for x in os.listdir(rel) if x not in keep), key=lambda x: os.stat(os.path.join(rel, x)).st_mtime, reverse=True)[10:]:
        shutil.rmtree(os.path.join(rel, old), ignore_errors=True)
    say(version=version())
if step == "health":
    v = version()
    try: at = load(os.path.join(base, "deployed.json"))["at"]
    except OSError: at = None
    wrote = None if at is None else any(max(os.lstat(p).st_mtime, os.lstat(p).st_ctime) > at for p in ([data, *walk(data)] if os.path.isdir(data) else []))
    say(ok=bool(v) and good(os.path.join(rel, v)), version=v, took_writes=wrote)
if step == "rollback":
    to = os.environ["AO_ROLLBACK_TO"]; d = os.path.join(rel, to)
    if not good(d):
        if load(os.path.join(bak, "meta.json"))["version"] != to: sys.exit("Không còn bản " + to)
        renew(to)
    stopped(); point(to); say(version=version())
if step == "freeze":
    os.makedirs(data, exist_ok=True)
    if not os.path.exists(ice): dump(ice, {ino(data): modes(data)})
    setmodes(data, icemodes(), 0o7555)
    busy = writers()
    if busy: sys.exit("Còn tiến trình đang mở tệp dữ liệu để ghi: " + ", ".join(sorted(set(busy))))
    say(ok=True)
if step == "unfreeze":
    if os.path.exists(ice): setmodes(data, icemodes()); os.remove(ice)
    say(ok=True)
if step == "restore-data":
    m = load(os.path.join(bak, "meta.json")); to = os.environ["AO_ROLLBACK_TO"]; new = data + ".new"
    if not os.path.exists(ice): sys.exit("Đích chưa chặn ghi")
    if to and not good(os.path.join(rel, to)): renew(to)
    shutil.rmtree(new, ignore_errors=True); copy(os.path.join(bak, "data"), new)
    if digest(new) != m["digest"]: sys.exit("Bản chép không khớp bản sao lưu")
    stopped()
    dump(ice, {**load(ice), ino(new): m["modes"]}); setmodes(new, m["modes"], 0o7555)
    # Dữ liệu bị thay đã nằm trong bản sao lưu vừa chụp sau khi chặn ghi.
    install(new, data)
    if to: point(to)
    elif os.path.islink(cur): os.remove(cur)
    say(version=version(), data_time=m["data_time"])
sys.exit("Bước lạ: " + step)
`;

export function sampleKitFiles() {
  const info = { v: 1, data_change: true, note: "Đưa mã vào " + SAMPLE_ROOT + "/<dự án>/<đích>/current, dữ liệu ở data/. Trong lúc đưa lên, thư mục data/ tạm thời chỉ đọc; ứng dụng chạy bằng root thì không bị chặn." };
  return [
    { path: KIT_MANIFEST, data: Buffer.from(JSON.stringify(info, null, 2) + "\n") },
    { path: "thu-muc.py", data: Buffer.from(PY) },
    ...Object.keys(STEPS).map((s) => ({ path: s + ".sh", data: Buffer.from('exec /usr/bin/python3 -I "$(dirname "$0")/thu-muc.py"\n') })),
  ];
}
