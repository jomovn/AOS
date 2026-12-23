// WP-18 (A10): Seat Manager kiểu pty_cli. CLI chạy tương tác trong distro công ty, dưới user ghế, với PTY Linux
// (python3 pty.spawn, không ConPTY, không gói npm mới), sandbox gốc của CLI bật bằng tham số cố định trong seatdefs.
// - Không qua shell: argv đi thẳng tới `wsl.exe -d <distro> -u seat --cd <workdir> -e python3 -c <wrapper> <bin> <args...>`.
// - Một phiên sống cho mỗi hồ sơ. Dừng: kết thúc wrapper trong distro theo PID (PTY đóng thì CLI nhận SIGHUP), rồi kill wsl.exe.
// - Đầu ra chỉ giữ trong bộ nhớ (vòng 64 KB) để màn hình nối lại; không ghi vào log/ledger (có thể chứa dữ liệu công ty).
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import { RULE_CHAT } from "./answer-rule.mjs";
import { codexDeniedArgs } from "./guard.mjs";
import { HttpError } from "./server.mjs";

export const OUTPUT_KEEP = 64 * 1024;
export const AGY_PRINT_STDIN_PREFIX = "--orch-print-stdin=";
export const SHARED_CLI_BIN = "/opt/ao-cli/bin";
export const WS_MOUNT_ROOT = "/run/ao-ws";
export const WS_STAGE_ROOT = "/var/lib/orchestra/ao-ws";
export const WS_STAGE_RE = /^\/var\/lib\/orchestra\/ao-ws\/[a-z0-9][a-z0-9._-]{0,63}$/;
export const MANAGED_USER_RE = /^ao-a-[a-z0-9]{2,12}$/;
export const DISTRO_ID_RE = /^[0-9a-f]{64}$/;
const WORKDIR_RE = /^\/home\/seat\/work(\/[a-z0-9][a-z0-9._-]{0,63})?$/;
const WS_MODES = new Set(["rw", "ro", "empty"]);

// A20-b: chuẩn hóa và kiểm tra tài khoản một lần ở cửa vào; sai khuôn hoặc lệch distro/hãng -> 409 fail-closed.
export function normalizeAccount(account, distroName = null, provider = null) {
  if (account == null) return null;
  const mismatch = (msg) => Object.assign(new HttpError(409, `ACCOUNT_IDENTITY_MISMATCH: ${msg}`), { code: "ACCOUNT_IDENTITY_MISMATCH" });
  if (typeof account !== "object" || Array.isArray(account)) throw mismatch("ban ghi tai khoan khong hop le");
  if (distroName && account.distro !== undefined && account.distro !== distroName) throw mismatch("tai khoan khong thuoc may cong ty nay");
  if (provider && account.provider !== undefined && account.provider !== provider) throw mismatch("hang tai khoan khong khop");
  const { origin, linux_user: user, uid, distro_identity: distroIdentity } = account;
  if (origin !== undefined && origin !== "legacy_seat" && origin !== "ao_managed") throw mismatch("nguon goc tai khoan khong hop le");
  const isManagedName = typeof user === "string" && MANAGED_USER_RE.test(user);
  const managed = origin === "ao_managed" || (origin === undefined && isManagedName);
  if (managed ? !isManagedName : user !== "seat") throw mismatch("linux_user khong hop le");
  if (!Number.isInteger(uid) || uid <= 0 || (managed && uid < 1001)) throw mismatch("uid khong hop le");
  const homeDir = account.home_dir ?? `/home/${user}`;
  if (homeDir !== `/home/${user}`) throw mismatch("home_dir khong khop /home/<linux_user>");
  if (distroIdentity !== undefined && (typeof distroIdentity !== "string" || !DISTRO_ID_RE.test(distroIdentity))) {
    throw mismatch("distro_identity khong hop le");
  }
  return {
    ...(account.account_id !== undefined ? { account_id: account.account_id } : {}),
    ...(account.provider !== undefined ? { provider: account.provider } : {}),
    linux_user: user, uid, home_dir: homeDir, origin: managed ? "ao_managed" : "legacy_seat", distro_identity: distroIdentity, isManaged: managed,
  };
}

export function assertWsMount(wsMode, wsSrc) {
  if (!WS_MODES.has(wsMode)) throw new Error("PTY_WS_MODE");
  if (wsMode === "empty") { if (wsSrc != null && wsSrc !== "-") throw new Error("PTY_WS_SRC"); return "-"; }
  if (typeof wsSrc !== "string" || !WS_STAGE_RE.test(wsSrc) || wsSrc.includes("..")) throw new Error("PTY_WS_SRC");
  return wsSrc;
}
export function managedMount(tag, workdir, wsMode = "empty", wsSrc) {
  const dir = `${WS_MOUNT_ROOT}/${tag}`;
  if (workdir !== undefined && workdir !== dir) throw new Error("PTY_WORKDIR");
  return { dir, mode: wsMode, src: assertWsMount(wsMode, wsSrc) };
}
// Wrapper Python trong distro (khớp từng byte với tests/fixtures/pty-wrapper.py):
// - in PID của chính nó ra stderr trước, để app dừng đúng tiến trình;
// - đặt cỡ terminal (cột, dòng) trước khi chạy CLI; đặt TERM=xterm-256color để CLI vẽ giao diện đúng;
// - nhận lệnh đổi cỡ trong luồng nhập dạng ESC ] orch;<cột>;<dòng> BEL (không chuyển cho CLI);
// - QUOTA-2 R13: ở chế độ ống (cols=0), thay đối số đánh dấu --orch-print-stdin=<byte> bằng --print=<đề bài> đọc từ stdin.
const PTY_WRAPPER_SRC = String.raw`
import os, pty, sys, select, fcntl, termios, struct, re, signal, pwd, socket, time
# Chay voi root trong distro cong ty; CLI chay duoi user ghe "seat" sau khi:
# 1) vao cgroup rieng cua phien (tran RAM, so tien trinh, CPU; V-12) - dung xong thi cgroup.kill don ca cay;
# 2) ha quyen ve seat (initgroups, setgid, setuid), moi truong toi thieu;
# 3) bat Landlock (chi TCP ra cac cong cho phep, chan socket truu tuong va tin hieu ra ngoai mien).
# V1.2-B (B-G3R2-01): CLI chay trong network namespace rieng (chi co lo): khong UDP, khong TCP truc tiep ra ngoai.
# Ra ngoai chi qua proxy CONNECT cua phien (tien trinh rieng, user ghe, ngoai namespace): chi cong 443, chi ten mien
# trong danh sach cho phep cua provider. Ten mien bi chan ghi ORCH_NET_DENY=<ten> ra stderr (moi ten mot lan).
# Khoi dong (G3 P0-1): app goi '/usr/bin/env -i /usr/bin/python3 -I -S -c <ma>' voi thu muc hien hanh '/' (root so huu):
# moi truong rong, khong doc PYTHON*, khong them thu muc hien hanh/thu muc user vao sys.path, khong nap site.
# Thu muc lam viec cua ghe chi duoc vao SAU khi ha quyen, va phai dung duong dan that (khong qua symlink).
cols, rows = int(sys.argv[1]), int(sys.argv[2])
def _die(m): sys.stderr.write('[Orchestra] ' + m + '; khong chay CLI.\n'); sys.exit(124)
allow = [h for h in sys.argv[3].split(',') if h and h != '-']  # '-' = danh sach rong (tham so rong co the bi bo khi qua wsl.exe)
PROXY_PORT = 3128
mem_mb, pids_max, cpu_pct = (int(x) for x in sys.argv[4].split(','))
tag = sys.argv[5]
workdir = sys.argv[6]
# A26: nguon chi doc la tham so tuy chon "ro_src=<S>" ngay sau workdir; khong co thi argv y nhu cu.
argv = sys.argv[7:]
_has_ro = bool(argv) and argv[0].startswith('ro_src=')
ro_src = argv[0][7:] if _has_ro else '-'
if _has_ro:
    argv = argv[1:]
    if ro_src == '-': _die('Nguon chi doc khong hop le')
# A26-0b (K4): kho repo mau la tham so tuy chon "qv=<16 hex>" ngay sau ro_src; chi di cung ro_src.
_has_qv = _has_ro and bool(argv) and argv[0].startswith('qv=')
qv = argv[0][3:] if _has_qv else '-'
if _has_qv:
    argv = argv[1:]
    if not re.fullmatch(r'[0-9a-f]{16}', qv): _die('Kho repo mau khong hop le')
if sys.flags.isolated != 1 or sys.flags.no_site != 1 or os.getcwd() != '/' or os.getuid() != 0:
    sys.stderr.write('[Orchestra] Wrapper khong chay o che do khoi dong an toan; khong chay CLI.\n'); sys.exit(124)
# G3R2-F04: cgroup mang ma phien do app cap (16 chu so hex), khong theo PID (PID co the bi dung lai).
if ro_src != '-':
    if (not re.fullmatch(r'/home/seat/work/[a-z0-9][a-z0-9._-]{0,63}', ro_src)
            or ro_src.endswith('.plan') or workdir != ro_src + '.plan'):
        _die('Nguon chi doc khong hop le')
if not re.fullmatch(r'[0-9a-f]{16}', tag) or (ro_src == '-' and not re.fullmatch(r'/home/seat/work(/[a-z0-9][a-z0-9._-]{0,63})?|/var/lib/ao-pl|/var/lib/ao-limits', workdir)):
    sys.stderr.write('[Orchestra] Thu muc lam viec khong hop le; khong chay CLI.\n'); sys.exit(124)
HOST_RE = r'[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z][a-z0-9-]{0,62}'
if any(not re.fullmatch(r'\.?' + HOST_RE, h) for h in allow):
    sys.stderr.write('[Orchestra] Danh sach ten mien khong hop le; khong chay CLI.\n'); sys.exit(124)
def host_ok(h):
    # Chi ten mien (duoi la chu, nen dia chi IP khong bao gio khop); '.a.b' khop a.b va moi ten con cua a.b.
    if len(h) > 253 or not re.fullmatch(HOST_RE, h): return False
    return any(h == a or (a[0] == '.' and (h == a[1:] or h.endswith(a))) for a in allow)
sys.stderr.write('ORCH_PID=%d\n' % os.getpid()); sys.stderr.flush()
CG = '/sys/fs/cgroup/orch/' + tag
def wr(p, v):
    with open(p, 'w') as f: f.write(v)
def cgroup_setup():
    for d in ('/sys/fs/cgroup', '/sys/fs/cgroup/orch'):
        os.makedirs(d, exist_ok=True)
        wr(d + '/cgroup.subtree_control', '+memory +pids +cpu')
    os.mkdir(CG)  # da ton tai thi loi: khong dung chung cgroup voi phien khac
    wr(CG + '/memory.max', str(mem_mb * 1024 * 1024)); wr(CG + '/memory.swap.max', '0')
    wr(CG + '/pids.max', str(pids_max)); wr(CG + '/cpu.max', '%d 100000' % (cpu_pct * 1000))
def cgroup_cleanup():
    try: wr(CG + '/cgroup.kill', '1')
    except OSError: pass
    for _ in range(50):
        try: os.rmdir(CG); return
        except OSError: select.select([], [], [], 0.1)
def landlock(ports):
    import ctypes
    libc = ctypes.CDLL(None, use_errno=True)
    sc = libc.syscall; sc.restype = ctypes.c_long
    if sc(444, None, 0, 1) < 6: raise OSError('landlock ABI < 6')
    attr = struct.pack('QQQ', 0, 2, 1 | 2)  # handled_access_net = CONNECT_TCP; scoped = ABSTRACT_UNIX_SOCKET | SIGNAL
    fd = sc(444, ctypes.c_char_p(attr), ctypes.c_size_t(len(attr)), 0)
    if fd < 0: raise OSError(ctypes.get_errno(), 'landlock_create_ruleset')
    for p in ports:
        rule = struct.pack('QQ', 2, p)
        if sc(445, fd, 2, ctypes.c_char_p(rule), 0) < 0: raise OSError(ctypes.get_errno(), 'landlock_add_rule')
    if libc.prctl(38, 1, 0, 0, 0) != 0: raise OSError(ctypes.get_errno(), 'no_new_privs')
    if sc(446, fd, 0) < 0: raise OSError(ctypes.get_errno(), 'landlock_restrict_self')
    os.close(fd)
CLONE_NEWNS = getattr(os, 'CLONE_NEWNS', 0x00020000)
CLONE_NEWPID = getattr(os, 'CLONE_NEWPID', 0x20000000)
MS_RDONLY, MS_NOSUID, MS_NODEV, MS_NOEXEC, MS_REMOUNT, MS_BIND, MS_MOVE, MS_REC, MS_PRIVATE = 1, 2, 4, 8, 32, 4096, 8192, 16384, 262144
def _mount_libc():
    import ctypes
    lib = ctypes.CDLL(None, use_errno=True); lib.mount.restype = ctypes.c_int
    lib.mount.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_char_p, ctypes.c_ulong, ctypes.c_char_p]; return lib
def do_mount(lib, src, dst, fstype, flags, data=None):
    import ctypes
    enc = lambda x: None if x is None else (x if isinstance(x, bytes) else x.encode('utf-8'))
    if lib.mount(enc(src), enc(dst), enc(fstype), flags, enc(data)) != 0:
        err = ctypes.get_errno(); raise OSError(err, 'mount(%s -> %s): %s' % (src, dst, os.strerror(err)))
def mount_proc(lib):
    if os.getpid() != 1: raise OSError('khong phai PID 1 trong PID namespace')
    do_mount(lib, None, '/proc', None, MS_REC | MS_PRIVATE)
    do_mount(lib, 'proc', '/proc', 'proc', MS_NOSUID | MS_NODEV | MS_NOEXEC)
def mount_ns_proc():
    os.unshare(CLONE_NEWNS); lib = _mount_libc(); do_mount(lib, None, '/', None, MS_REC | MS_PRIVATE)
    mount_proc(lib)
def drop():
    u = pwd.getpwnam('seat')
    os.initgroups('seat', u.pw_gid); os.setgid(u.pw_gid); os.setuid(u.pw_uid)
    if os.getuid() == 0 or os.geteuid() == 0: raise OSError('van la root')
    return u
def lo_up():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try: fcntl.ioctl(s.fileno(), 0x8914, struct.pack('16sh22x', b'lo', 0x1 | 0x40))  # SIOCSIFFLAGS: IFF_UP | IFF_RUNNING
    finally: s.close()
def pump(a, b):
    socks = [a, b]; peer = {a: b, b: a}
    while socks:
        r, _, _ = select.select(socks, [], [], 300)
        if not r: return  # G5-05: duong ham nhan roi qua 5 phut thi dong
        for x in r:
            try: d = x.recv(65536)
            except OSError: d = b''
            if d:
                peer[x].sendall(d)
            else:
                socks.remove(x)
                try: peer[x].shutdown(socket.SHUT_WR)
                except OSError: pass
denied = set()
def handle(c, slots):
    u = None
    try:
        # G5-05: dau CONNECT toi da dung 8192 byte, han 30 giay cho ca phan dau (khong phai tung lan doc).
        end = time.monotonic() + 30; data = b''
        while b'\r\n\r\n' not in data:
            left = end - time.monotonic()
            if left <= 0 or len(data) >= 8192: return
            c.settimeout(left)
            d = c.recv(8192 - len(data))
            if not d: return
            data += d
        head, rest = data.split(b'\r\n\r\n', 1)
        m = re.fullmatch(rb'CONNECT ([A-Za-z0-9.-]{1,253}):(\d{1,5}) HTTP/1\.[01]', head.split(b'\r\n', 1)[0])
        host = m[1].decode().lower().rstrip('.') if m else ''
        if not m or m[2] != b'443' or not host_ok(host):
            if m and host not in denied and len(denied) < 200:
                denied.add(host); os.write(2, ('ORCH_NET_DENY=%s:%s\n' % (host, m[2].decode())).encode())
            c.sendall(b'HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'); return
        # G5-04: proxy tu phan giai ten; chi noi toi dia chi cong khai (khong noi bo, loopback, link-local...), de ten cho phep
        # khong bi tro ve mang noi bo. Allowlist van chi xet o lop CONNECT (ten), khong xet danh tinh TLS.
        import ipaddress
        addrs = [i[4] for i in socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM) if ipaddress.ip_address(i[4][0].split('%')[0]).is_global]
        if not addrs:
            if ('ip:' + host) not in denied and len(denied) < 200:
                denied.add('ip:' + host); os.write(2, ('ORCH_NET_DENY=%s:443\n' % host).encode())
            c.sendall(b'HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'); return
        for a in addrs[:4]:
            try:
                u = socket.socket(socket.AF_INET6 if ':' in a[0] else socket.AF_INET, socket.SOCK_STREAM); u.settimeout(20); u.connect(a); break
            except OSError:
                if u: u.close()
                u = None
        if u is None: return
        c.sendall(b'HTTP/1.1 200 Connection established\r\n\r\n')
        if rest: u.sendall(rest)
        # G5-05 (lan 2): ca chieu ghi cung co han (sendall treo qua 300 giay thi loi -> dong duong ham, tra slot).
        c.settimeout(300); u.settimeout(300)
        pump(c, u)
    except Exception:
        pass
    finally:
        for x in (c, u):
            try: x and x.close()
            except OSError: pass
        slots.release()
def proxy_main(chan):
    import threading
    _, fds, _, _ = socket.recv_fds(chan, 16, 1)
    chan.close()
    if len(fds) != 1: os._exit(0)
    srv = socket.socket(fileno=fds[0])
    slots = threading.BoundedSemaphore(32)  # G5-05: toi da 32 ket noi cung luc; qua thi dong ngay
    while True:
        try: c, _ = srv.accept()
        except OSError:
            time.sleep(0.2); continue  # vd het fd: thu lai, khong dung proxy cua phien
        if not slots.acquire(blocking=False):
            c.close(); continue
        try: threading.Thread(target=handle, args=(c, slots), daemon=True).start()
        except Exception:
            # G5-15: khong tao duoc thread: dong ket noi nay, tra slot, proxy van chay cho ket noi sau.
            try: c.close()
            except OSError: pass
            slots.release()  # G5-17: khong ghi gi vao kenh ORCH_NET_DENY (do la nhat ky ten mien bi chan, khong phai loi van hanh)
def ws(fd, c, r): fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', r, c, 0, 0))
PROMPT_MARK = '--orch-print-stdin='
PROMPT_LIMIT = 65536
PROMPT_WAIT = 30
AGY_BIN = '/home/seat/.local/bin/agy'
def resolve_stdin_prompt(args, pipe_mode):
    if not args: raise ValueError('thieu lenh CLI')
    marks = [i for i, a in enumerate(args) if a.startswith(PROMPT_MARK)]
    if not marks: return args
    if not pipe_mode: raise ValueError('chi doc de bai qua stdin o che do ong')
    if len(marks) != 1 or marks[0] == 0: raise ValueError('doi so danh dau de bai khong hop le')
    idx = marks[0]
    # QUOTA-2: dau nay thanh --print=<de bai>, nen chi nhan khi lenh la agy va dau la tham so cuoi, khong dung sau '--'.
    if args[0] != AGY_BIN or idx != len(args) - 1 or '--' in args: raise ValueError('dau de bai chi dung cho agy --print')
    raw_len = args[idx][len(PROMPT_MARK):]
    if not re.fullmatch(r'[1-9]\d{0,4}', raw_len): raise ValueError('do dai de bai khong hop le')
    expected = int(raw_len)
    if expected < 1 or expected > PROMPT_LIMIT: raise ValueError('do dai de bai vuot gioi han')
    chunks = []
    total = 0
    end = time.monotonic() + PROMPT_WAIT  # han chung cho ca de bai, khong phai tung lan doc
    while True:
        left = end - time.monotonic()
        if left <= 0 or not select.select([0], [], [], left)[0]: raise ValueError('qua han %d giay cho de bai qua stdin' % PROMPT_WAIT)
        try: d = os.read(0, min(65536, expected + 1 - total))
        except InterruptedError: continue
        if not d: break
        chunks.append(d)
        total += len(d)
        if total > expected: raise ValueError('de bai qua stdin thua byte (khai bao %d)' % expected)
    if total < expected: raise ValueError('de bai qua stdin thieu byte (doc %d/%d)' % (total, expected))
    raw_prompt = b''.join(chunks)
    if b'\x00' in raw_prompt: raise ValueError('de bai chua byte NUL')
    try: text = raw_prompt.decode('utf-8')
    except UnicodeDecodeError: raise ValueError('de bai khong phai UTF-8 hop le')
    if text.lstrip().startswith('/'): raise ValueError('de bai khong duoc bat dau bang /')
    dn = os.open('/dev/null', os.O_RDONLY)
    os.dup2(dn, 0)
    if dn != 0: os.close(dn)
    out = list(args)
    out[idx] = '--print=' + text
    return out
try: cgroup_setup()
except Exception as e:
    sys.stderr.write('[Orchestra] Khong tao duoc cgroup (%s); khong chay CLI.\n' % e); sys.exit(125)
# cols = 0: che do ong (ACP qua stdio), khong PTY; CLI dung thang stdin/stdout cua wrapper.
PIPE = cols == 0
# Proxy cua phien: vao cgroup phien, dong stdin/stdout, ha quyen ve seat, Landlock chi TCP 443; nhan socket nghe tu CLI.
chan_p, chan_c = socket.socketpair(socket.AF_UNIX, socket.SOCK_STREAM)
proxy_pid = os.fork()
if proxy_pid == 0:
    try:
        chan_c.close()
        wr(CG + '/cgroup.procs', str(os.getpid())); wr('/proc/self/oom_score_adj', '1000')
        n = os.open('/dev/null', os.O_RDWR); os.dup2(n, 0); os.dup2(n, 1); os.close(n)
        drop(); os.chdir('/')
        landlock([443])
        proxy_main(chan_p)
    except BaseException:
        pass
    os._exit(0)
chan_p.close()
try: os.unshare(CLONE_NEWPID)
except Exception as e:
    cgroup_cleanup(); sys.stderr.write('[Orchestra] Khong tao duoc PID namespace (%s); khong chay CLI.\n' % e); sys.exit(126)
pid, fd = (os.fork(), -1) if PIPE else pty.fork()
if pid != 0: chan_c.close()
if pid == 0:
    try:
        wr(CG + '/cgroup.procs', '0'); wr('/proc/self/oom_score_adj', '1000')
        os.unshare(os.CLONE_NEWNET); lo_up()
        ls = socket.socket(socket.AF_INET, socket.SOCK_STREAM); ls.bind(('127.0.0.1', PROXY_PORT)); ls.listen(64)
        socket.send_fds(chan_c, [b'L'], [ls.fileno()]); ls.close(); chan_c.close()
        try:
            mount_ns_proc()
            if ro_src != '-':
                import stat
                src_stat = os.lstat(ro_src)
                if not stat.S_ISDIR(src_stat.st_mode) or os.path.realpath(ro_src) != ro_src:
                    raise OSError()
                lib = _mount_libc()
                do_mount(lib, ro_src, ro_src, None, MS_BIND)
                do_mount(lib, None, ro_src, None, MS_REMOUNT | MS_BIND | MS_RDONLY | MS_NOSUID | MS_NODEV | MS_NOEXEC)
                with open('/proc/self/mountinfo', 'rb') as f:
                    opts = [m[5].split(b',') for m in map(bytes.split, f) if m[4] == ro_src.encode()]
                if len(opts) != 1 or b'ro' not in opts[0] or not os.path.samestat(src_stat, os.lstat(ro_src)):
                    raise OSError()
            if qv != '-':
                # Cay root:root cua phien (thu muc cha 0700, ghe khong thay ngoai phien) gan chi doc vao /var/lib/ao-qview.
                import stat
                q_src = '/var/lib/ao-quarantine/' + os.path.basename(ro_src) + '/' + qv
                q_dst = '/var/lib/ao-qview'
                q_stat = os.lstat(q_src); d_stat = os.lstat(q_dst)
                for p, s, m in ((q_src, q_stat, 0o755), (q_dst, d_stat, 0o755)):
                    if not stat.S_ISDIR(s.st_mode) or s.st_uid != 0 or stat.S_IMODE(s.st_mode) != m or os.path.realpath(p) != p:
                        raise OSError()
                if os.listdir(q_dst): raise OSError()
                lib = _mount_libc()
                do_mount(lib, q_src, q_dst, None, MS_BIND)
                do_mount(lib, None, q_dst, None, MS_REMOUNT | MS_BIND | MS_RDONLY | MS_NOSUID | MS_NODEV | MS_NOEXEC)
                with open('/proc/self/mountinfo', 'rb') as f:
                    opts = [m[5].split(b',') for m in map(bytes.split, f) if m[4] == q_dst.encode()]
                if (len(opts) != 1 or not {b'ro', b'nosuid', b'nodev', b'noexec'} <= set(opts[0])
                        or not os.path.samestat(q_stat, os.lstat(q_dst))):
                    raise OSError()
        except Exception:
            if ro_src != '-': _die('Khong gan duoc nguon chi doc')
            raise
        u = drop()
        os.chdir(workdir)
        if os.getcwd() != workdir or os.path.islink(workdir): raise OSError('thu muc lam viec la symlink')
        if workdir == '/var/lib/ao-limits':
            import stat as _st
            _s = os.lstat(workdir)
            if not _st.S_ISDIR(_s.st_mode) or _s.st_uid != 0 or _st.S_IMODE(_s.st_mode) != 0o555 or os.listdir('.'):
                raise OSError('thu muc han muc khong hop le')
        os.environ.clear()
        os.environ.update(HOME=u.pw_dir, USER='seat', LOGNAME='seat', SHELL=u.pw_shell or '/bin/bash', LANG='C.UTF-8',
                          PATH=u.pw_dir + '/.local/bin:/usr/local/bin:/usr/bin:/bin', TERM='xterm-256color', COLORTERM='truecolor')
        px = 'http://127.0.0.1:%d' % PROXY_PORT
        os.environ.update(HTTPS_PROXY=px, https_proxy=px, HTTP_PROXY=px, http_proxy=px, NO_PROXY='localhost,127.0.0.1,::1', no_proxy='localhost,127.0.0.1,::1')
        if not PIPE: ws(0, cols, rows)
        landlock([PROXY_PORT])
        cli_pid = os.fork()
    except Exception as e:
        os.write(2, ('[Orchestra] Khong ap duoc gioi han ghe (%s); khong chay CLI.\r\n' % e).encode()); os._exit(126)
    if cli_pid == 0:
        try:
            argv = resolve_stdin_prompt(argv, PIPE)
        except Exception as e:
            os.write(2, ('[Orchestra] Loi de bai qua stdin (%s); khong chay CLI.\n' % e).encode()); os._exit(126)
        os.execv(argv[0], argv)
    dn = os.open('/dev/null', os.O_RDWR)
    for f in (0, 1, 2):
        try: os.dup2(dn, f)
        except OSError: pass
    if dn > 2: os.close(dn)
    def _fwd(sig, _frm):
        try: os.kill(cli_pid, sig)
        except OSError: pass
    signal.signal(signal.SIGHUP, _fwd)
    signal.signal(signal.SIGTERM, _fwd)
    st_cli = None
    while True:
        try: p_done, st = os.waitpid(-1, 0)
        except InterruptedError: continue
        except ChildProcessError: break
        if p_done == cli_pid:
            st_cli = st; break
    os._exit(os.waitstatus_to_exitcode(st_cli) & 255 if st_cli is not None else 126)
def bye(*a):
    try: os.kill(pid, signal.SIGHUP)
    except OSError: pass
    cgroup_cleanup(); sys.exit(143)
signal.signal(signal.SIGTERM, bye)
if PIPE:
    os.close(0); os.close(1)
    while True:
        try: _, st = os.waitpid(pid, 0); break
        except InterruptedError: continue
    cgroup_cleanup(); sys.exit(os.waitstatus_to_exitcode(st) & 255)
CTL = re.compile(rb'\x1b\]orch;(\d{1,3});(\d{1,3})\x07')
buf = b''
while True:
    try: r, _, _ = select.select([fd, 0], [], [])
    except InterruptedError: continue
    if fd in r:
        try: d = os.read(fd, 65536)
        except OSError: break
        if not d: break
        os.write(1, d)
    if 0 in r:
        d = os.read(0, 65536)
        if not d: break
        buf += d
        while True:
            m = CTL.search(buf)
            if not m: break
            if m.start(): os.write(fd, buf[:m.start()])
            ws(fd, int(m[1]), int(m[2])); buf = buf[m.end():]
        k = buf.rfind(b'\x1b]')
        hold = buf[k:] if k >= 0 and re.fullmatch(rb'\x1b\](o(r(c(h(;[\d;]*)?)?)?)?)?', buf[k:]) else b''
        if len(buf) > len(hold): os.write(fd, buf[:len(buf) - len(hold)])
        buf = hold
try: os.kill(pid, signal.SIGHUP)
except OSError: pass
# G5-05: cho CLI thoat toi da 5 giay, roi don cgroup (cgroup.kill giet ca cay) - khong cho vo han.
st = None
for _ in range(50):
    p, s = os.waitpid(pid, os.WNOHANG)
    if p: st = s; break
    select.select([], [], [], 0.1)
cgroup_cleanup()
# G5-05 (lan 2): sau khi don cgroup cung chi cho them toi da 5 giay; don khong duoc thi thoat (app thay cgroup con -> "chua don xong").
for _ in range(50):
    if st is not None: break
    p, s = os.waitpid(pid, os.WNOHANG)
    if p: st = s; break
    select.select([], [], [], 0.1)
sys.exit(os.waitstatus_to_exitcode(st) & 255 if st is not None else 125)
`.slice(1);
export const PTY_WRAPPER_B64 = Buffer.from(PTY_WRAPPER_SRC, "utf8").toString("base64");
export const PTY_WRAPPER = `import base64;exec(base64.b64decode('${PTY_WRAPPER_B64}'))`;

// A20-b: ghép CLONE_NEWNS, che /home, mount /run/ao-ws/<tag> và /tmp riêng (spike pty-wrapper-a20.py, s2/s5) vào wrapper gốc.
function replaceSpan(src, startAnchor, endAnchor, replacement) {
  const s = src.indexOf(startAnchor), e = s >= 0 ? src.indexOf(endAnchor, s) : -1;
  if (s < 0 || e < 0 || src.indexOf(startAnchor, s + 1) >= 0) throw new Error("PTY_A20_WRAPPER_BUILD");
  return src.slice(0, s) + replacement + src.slice(e + endAnchor.length);
}
const A20_MOUNT_PY = String.raw`def verify_real_dir(p, uid=None, mode=None):
    if os.path.islink(p) or os.path.realpath(p) != p: raise OSError('symlink: ' + p)
    st = os.lstat(p)
    if not stat.S_ISDIR(st.st_mode) or (uid is not None and st.st_uid != uid) or (mode is not None and stat.S_IMODE(st.st_mode) != mode):
        raise OSError('thu muc khong hop le: ' + p)
def mount_ns_proxy_hide_home():
    os.unshare(CLONE_NEWNS); lib = _mount_libc(); do_mount(lib, None, '/', None, MS_REC | MS_PRIVATE)
    do_mount(lib, 'tmpfs', '/home', 'tmpfs', MS_NODEV | MS_NOSUID | MS_NOEXEC, 'mode=0755,size=1m')
def mount_ns_setup(u):
    verify_real_dir(home_dir, uid=u.pw_uid, mode=0o700)
    try: os.mkdir('/run/ao-ws', 0o755); os.chmod('/run/ao-ws', 0o755)
    except FileExistsError: pass
    verify_real_dir('/run/ao-ws', uid=0, mode=0o755)
    if ws_mode in ('rw', 'ro'):
        verify_real_dir('/var/lib/orchestra', uid=0); verify_real_dir('/var/lib/orchestra/ao-ws', uid=0, mode=0o700)
        verify_real_dir(ws_src, uid=u.pw_uid, mode=0o700)
        if os.path.lexists(os.path.join(ws_src, '.git')): raise OSError('cay staging con .git')
    os.unshare(CLONE_NEWNS); lib = _mount_libc(); do_mount(lib, None, '/', None, MS_REC | MS_PRIVATE)
    do_mount(lib, 'tmpfs', '/run/ao-ws', 'tmpfs', MS_NODEV | MS_NOSUID, 'mode=0755,size=16m'); do_mount(lib, None, '/run/ao-ws', None, MS_PRIVATE)
    hold = '/run/ao-ws/.h'; os.mkdir(hold, 0o700); do_mount(lib, home_dir, hold, None, MS_BIND)
    do_mount(lib, 'tmpfs', '/home', 'tmpfs', MS_NODEV | MS_NOSUID | MS_NOEXEC, 'mode=0755,size=1m')
    os.mkdir(home_dir, 0o700); os.chmod(home_dir, 0o700); os.chown(home_dir, u.pw_uid, u.pw_gid)
    do_mount(lib, hold, home_dir, None, MS_MOVE); do_mount(lib, None, home_dir, None, MS_REMOUNT | MS_BIND | MS_NODEV | MS_NOSUID); os.rmdir(hold)
    if ws_mode == 'empty': os.mkdir(workdir, 0o700); os.chmod(workdir, 0o700); os.chown(workdir, u.pw_uid, u.pw_gid)
    else:
        os.mkdir(workdir, 0o755); do_mount(lib, ws_src, workdir, None, MS_BIND)
        do_mount(lib, None, workdir, None, MS_REMOUNT | MS_BIND | MS_NODEV | MS_NOSUID | (MS_RDONLY if ws_mode == 'ro' else 0))
    do_mount(lib, 'tmpfs', '/tmp', 'tmpfs', MS_NODEV | MS_NOSUID, 'mode=1777,size=256m')
    mount_proc(lib)
def lookup_user():
    u = pwd.getpwnam(linux_user)
    if u.pw_uid != expected_uid or u.pw_dir != home_dir or u.pw_uid < 1001: raise OSError('account identity mismatch')
    return u
def drop():
    u = lookup_user(); os.initgroups(linux_user, u.pw_gid); os.setgid(u.pw_gid); os.setuid(u.pw_uid)
    if os.getuid() == 0 or os.geteuid() == 0 or os.getuid() != expected_uid: raise OSError('van la root hoac sai uid')
    return u`;
export const PTY_A20_WRAPPER_SRC = [
  ["import os, pty, sys, select, fcntl, termios, struct, re, signal, pwd, socket, time", "time",
    "import os, pty, sys, select, fcntl, termios, struct, re, signal, pwd, socket, time, stat, ctypes"],
  ["cols, rows = int(sys.argv[1]), int(sys.argv[2])", "Thu muc lam viec khong hop le; khong chay CLI.\\n'); sys.exit(124)",
    String.raw`def _die(m): sys.stderr.write('[Orchestra] ' + m + '; khong chay CLI.\n'); sys.exit(124)
if len(sys.argv) < 13: _die('Thieu tham so wrapper')
cols, rows = int(sys.argv[1]), int(sys.argv[2]); allow = [h for h in sys.argv[3].split(',') if h and h != '-']
PROXY_PORT = 3128; mem_mb, pids_max, cpu_pct = (int(x) for x in sys.argv[4].split(','))
tag, workdir, linux_user, home_dir, ws_mode, ws_src = sys.argv[5], sys.argv[6], sys.argv[7], sys.argv[9], sys.argv[10], sys.argv[11]
expected_uid = int(sys.argv[8]) if re.fullmatch(r'[0-9]+', sys.argv[8]) else 0; argv = sys.argv[12:]
if sys.flags.isolated != 1 or sys.flags.no_site != 1 or os.getcwd() != '/' or os.getuid() != 0: _die('Wrapper khong chay o che do khoi dong an toan')
if not re.fullmatch(r'[0-9a-f]{16}', tag) or workdir != '/run/ao-ws/' + tag: _die('Thu muc lam viec khong hop le')
if not re.fullmatch(r'ao-a-[a-z0-9]{2,12}', linux_user) or expected_uid < 1001 or home_dir != '/home/' + linux_user: _die('Tai khoan khong hop le')
_ws_ok = ws_mode == 'empty' and ws_src == '-' or ws_mode in ('rw', 'ro') and re.fullmatch(r'/var/lib/orchestra/ao-ws/[a-z0-9][a-z0-9._-]{0,63}', ws_src)
if not _ws_ok: _die('Che do mount khong hop le')`],
  ["        try: os.rmdir(CG); return", "0.1)", String.raw`        try:
            for rt, ds, _ in os.walk(CG, topdown=False):
                for d in ds:
                    try: os.rmdir(os.path.join(rt, d))
                    except OSError: pass
            os.rmdir(CG); return
        except OSError: select.select([], [], [], 0.1)`],
  ["def drop():", "    return u", A20_MOUNT_PY],
  ["AGY_BIN = '/home/seat/.local/bin/agy'", "agy'", "AGY_BIN = '/opt/ao-cli/bin/agy'"],
  ["        drop(); os.chdir('/')", "os.chdir('/')", "        mount_ns_proxy_hide_home(); drop(); os.chdir('/')"],
  [
    "        try:\n            mount_ns_proc()",
    "COLORTERM='truecolor')",
    String.raw`        u_pre = lookup_user(); mount_ns_setup(u_pre); u = drop(); os.chdir(workdir)
        if os.getcwd() != workdir or os.path.islink(workdir): raise OSError('thu muc lam viec la symlink')
        os.environ.clear(); os.environ.update(
            HOME=u.pw_dir, USER=linux_user, LOGNAME=linux_user, SHELL=u.pw_shell or '/bin/bash', LANG='C.UTF-8',
            PATH='/opt/ao-cli/bin:' + u.pw_dir + '/.local/bin:/usr/local/bin:/usr/bin:/bin', TERM='xterm-256color', COLORTERM='truecolor',
        )`],
].reduce((src, [a, b, r]) => replaceSpan(src, a, b, r), PTY_WRAPPER_SRC);
export const PTY_A20_WRAPPER = `import base64;exec(base64.b64decode('${Buffer.from(PTY_A20_WRAPPER_SRC, "utf8").toString("base64")}'))`;
// V1.2-B (B-G3R2-01): CLI chạy trong network namespace riêng; ra ngoài chỉ qua proxy CONNECT của phiên, cổng 443, tên miền
// trong danh sách cho phép của provider (seatdefs/wsl.json clis.<provider>.net_allow). Danh sách rỗng = chặn hết.
export const NET_HOST_RE = /^\.?[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z][a-z0-9-]{0,62}$/;
export const NET_DENY_RE = /ORCH_NET_DENY=([a-z0-9.:-]{1,260})\r?\n/g;
// Tách các dòng ORCH_NET_DENY khỏi stderr (không đưa vào khung terminal); trả phần còn lại và danh sách tên bị chặn.
export function takeNetDeny(text) {
  const hosts = []; const rest = String(text).replace(NET_DENY_RE, (_, h) => { hosts.push(h); return ""; });
  return { rest, hosts };
}
// V-12: trần mỗi phiên ghế (cgroup v2 trong distro): RAM 4 GB, không swap, 512 tiến trình, 2 nhân CPU.
export const SEAT_LIMITS = { memory_mb: 4096, pids: 512, cpu_percent: 200 };
export const SHIFT_TAB = "\x1b[Z";
export const resizeSeq = (cols, rows) => `\x1b]orch;${cols};${rows}\x07`;
const okSize = (c, r) => Number.isInteger(c) && Number.isInteger(r) && c >= 20 && c <= 400 && r >= 5 && r <= 200;

export const CODEX_DISABLE_FEATURES = Object.freeze(["apps", "plugins", "remote_plugin"]);
export const CODEX_DISABLE_ARGS = Object.freeze(
  CODEX_DISABLE_FEATURES.flatMap((name) => ["--disable", name]),
);

// V16-s E1: luật trả lời đi bằng tham số lúc mở ghế chat; lượt WO không qua buildArgv nên không có luật này.
const RULE_ARGS = Object.freeze({
  anthropic: Object.freeze(["--append-system-prompt", RULE_CHAT]),
  openai: Object.freeze(["-c", `developer_instructions=${JSON.stringify(RULE_CHAT)}`]),
});
// Số lần hồ sơ tự đặt luật. Một lần thì app không thêm bản thứ hai; từ hai lần thì buildArgv từ chối (F1).
// Việc chặn tham số khác của hồ sơ vẫn do Guard và codexDeniedArgs.
function profileRuleCount(provider, args) {
  // '--' đứng ngay sau cờ cần giá trị có thể là giá trị của cờ đó nên chưa phải chỗ hết cờ (như codexDeniedArgs).
  const end = args.findIndex((a, i) => a === "--" && !/^(?:--append-system-prompt(?:-file)?|-c|--config)$/.test(args[i - 1] ?? ""));
  const opts = end < 0 ? args : args.slice(0, end);
  if (provider === "anthropic") return opts.filter((a) => /^--append-system-prompt(-file)?(=|$)/.test(a)).length;
  return opts.filter((a, i) => {
    const value = a === "-c" || a === "--config" ? opts[i + 1] : /^(?:--config=|-c=?)([\s\S]*)$/.exec(a)?.[1];
    return /^\s*["']?developer_instructions["']?\s*=/.test(value ?? "");
  }).length;
}

export function buildArgv({ defs, provider, args = [], account = null }) {
  const acct = normalizeAccount(account);
  const cli = defs.clis?.[provider];
  if (!cli) throw new Error("PTY_PROVIDER: provider khong co CLI trong distro");
  for (const a of args) {
    if (typeof a !== "string" || a.includes("\0")) throw new Error("PTY_ARGS");
  }
  const denied = provider === "openai" ? codexDeniedArgs(args) : [];
  if (denied.length) throw new Error(`PTY_ARGS: tham số '${denied[0]}' không được dùng trên ghế Codex.`);
  const extra = provider === "openai" ? CODEX_DISABLE_ARGS : [];
  const own = RULE_ARGS[provider] ? profileRuleCount(provider, args) : 0;
  if (own > 1) {
    const flag = provider === "openai" ? "-c developer_instructions" : "--append-system-prompt (hoặc --append-system-prompt-file)";
    throw new Error(`PTY_ARGS: hồ sơ đặt ${flag} ${own} lần; chỉ được đặt một lần.`);
  }
  const rule = own ? [] : RULE_ARGS[provider] ?? [];
  const binDir = acct?.isManaged ? SHARED_CLI_BIN : "/home/seat/.local/bin";
  return [`${binDir}/${cli.bin}`, ...extra, ...rule, ...args, ...(cli.sandbox_args ?? [])];
}

// G3 P0-1: wrapper chạy bằng root nên khởi động an toàn: thư mục hiện hành "/" (root sở hữu), interpreter đường dẫn tuyệt đối,
// môi trường rỗng (env -i) trước khi Python nạp module, chế độ cô lập -I (bỏ PYTHON*, không thêm thư mục hiện hành và thư mục
// user vào sys.path) và -S (không nạp site/sitecustomize). Thư mục làm việc của ghế đi bằng tham số; wrapper chỉ vào đó sau khi hạ quyền.
export const PYTHON_BIN = "/usr/bin/python3";
export const TAG_RE = /^[0-9a-f]{16}$/;
export const newTag = () => randomUUID().replace(/-/g, "").slice(0, 16);
export function wrapperArgs({ distro, argv, tag, workdir, cols = 100, rows = 30, net = [], limits = SEAT_LIMITS, account = null, wsMode, wsSrc, roSrc, qv }) {
  if (!TAG_RE.test(tag ?? "")) throw new Error("SEAT_TAG");
  if (!Array.isArray(net) || net.some((h) => typeof h !== "string" || !NET_HOST_RE.test(h))) throw new Error("SEAT_NET: danh sach ten mien khong hop le");
  if (cols !== 0 && Array.isArray(argv) && argv.some((a) => typeof a === "string" && a.startsWith(AGY_PRINT_STDIN_PREFIX))) {
    throw new Error("PTY_ARGS");
  }
  const acct = normalizeAccount(account, distro);
  if (roSrc !== undefined && (acct?.isManaged || typeof roSrc !== "string"
      || !/^\/home\/seat\/work\/[a-z0-9][a-z0-9._-]{0,63}$/.test(roSrc)
      || roSrc.endsWith(".plan") || workdir !== roSrc + ".plan")) {
    throw Object.assign(new Error("PTY_RO_SRC"), { code: "PTY_RO_SRC" });
  }
  if (qv !== undefined && (roSrc === undefined || !TAG_RE.test(qv ?? ""))) throw Object.assign(new Error("PTY_QV"), { code: "PTY_QV" });
  const head = ["-d", distro, "-u", "root", "--cd", "/", "-e", "/usr/bin/env", "-i", PYTHON_BIN, "-I", "-S", "-c"];
  const common = [String(cols), String(rows), net.length ? net.join(",") : "-", `${limits.memory_mb},${limits.pids},${limits.cpu_percent}`, tag];
  if (!acct?.isManaged) {
    if (wsMode !== undefined || wsSrc !== undefined) throw new Error("PTY_WS_MODE");
    // Lệnh CLI không được giống tham số ro_src tùy chọn của wrapper.
    if (typeof argv?.[0] === "string" && (argv[0].startsWith("ro_src=") || argv[0].startsWith("qv="))) throw new Error("PTY_RO_SRC");
    return [...head, PTY_WRAPPER, ...common, workdir ?? "/home/seat/work", ...(roSrc === undefined ? [] : ["ro_src=" + roSrc]),
      ...(qv === undefined ? [] : ["qv=" + qv]), ...argv];
  }
  const { dir, mode, src } = managedMount(tag, workdir, wsMode, wsSrc);
  return [...head, PTY_A20_WRAPPER, ...common, dir, acct.linux_user, String(acct.uid), acct.home_dir, mode, src, ...argv];
}
// G3R2-F03..F07: cgroup phiên là /sys/fs/cgroup/orch/<mã phiên> (16 hex do app cấp, biết TRƯỚC khi chạy wrapper).
// - Dừng: chỉ gửi SIGTERM cho PID wrapper khi /proc/<PID>/cmdline có đúng mã phiên (PID có thể đã bị dùng lại) — kiểm sở hữu.
// - Dọn: cgroup.kill đúng cgroup của mã phiên (dọn cả daemon đã setsid), xóa, kiểm lại; chỉ báo "clean" khi xác nhận không còn.
// - Không còn pkill toàn bộ user ghế.
export const CGROUP_ROOT = "/sys/fs/cgroup/orch";
const rootSh = (distro, script) => ["-d", distro, "-u", "root", "--cd", "/", "-e", "sh", "-c", script];
export const STOP_PY = [
  "import os, signal, sys",
  "pid, tag, py = int(sys.argv[1]), sys.argv[2], sys.argv[3]",
  "try:",
  "    fd = os.pidfd_open(pid)",
  "except OSError:",
  "    print('W=NOT_OWNED'); sys.exit(0)",
  "try:",
  "    st = os.stat('/proc/%d' % pid)",
  "    with open('/proc/%d/cmdline' % pid, 'rb') as f: argv = f.read().split(b'\\0')",
  "except OSError:",
  "    print('W=NOT_OWNED'); sys.exit(0)",
  "if st.st_uid != 0 or len(argv) < 10 or argv[0] != py.encode() or argv[9] != tag.encode():",
  "    print('W=NOT_OWNED'); sys.exit(0)",
  "try:",
  "    signal.pidfd_send_signal(fd, signal.SIGTERM)",
  "except ProcessLookupError:",
  "    print('W=NOT_OWNED'); sys.exit(0)",
  "print('W=SENT')",
].join("\n");
export async function stopWrapper(run, distro, pid, tag) {
  if (!run || !Number.isInteger(pid) || pid <= 0 || !TAG_RE.test(tag ?? "")) return "unknown";
  // G3E-03: PID phải đúng là wrapper của phiên này: tiến trình của root, argv[0] là ${PYTHON_BIN}, mã phiên đúng ở vị trí tham số
  // của wrapper (tham số thứ 10 của cmdline, xem wrapperArgs).
  // V1.3: đóng khe giữa lúc kiểm và lúc gửi bằng pidfd: mở pidfd TRƯỚC, kiểm /proc SAU, gửi tín hiệu qua pidfd. PID bị dùng lại sau
  // khi mở pidfd thì pidfd vẫn trỏ tiến trình cũ (đã chết): gửi thất bại, không trúng tiến trình mới.
  const r = await run(["-d", distro, "-u", "root", "--cd", "/", "-e", "/usr/bin/env", "-i", PYTHON_BIN, "-I", "-S", "-c", STOP_PY, String(pid), tag, PYTHON_BIN], { timeoutMs: 15000 }).catch(() => ({ code: -1, out: "" }));
  return strictMark(r, "W", { SENT: "sent", NOT_OWNED: "not_owned" });
}
// G3E-02: chỉ tin kết quả khi lệnh thoát mã 0 và in đúng một dòng dấu hợp lệ; mọi trường hợp khác là "unknown" (UI giữ "Dọn lại").
export function strictMark(r, key, map) {
  if (!r || r.code !== 0) return "unknown";
  const marks = String(r.out ?? "").split(/\r?\n/).filter((l) => l.startsWith(`${key}=`));
  if (marks.length !== 1) return "unknown";
  // SEC-04: chỉ nhận giá trị khai báo trực tiếp trong map (không lấy thuộc tính kế thừa như "constructor").
  const v = marks[0].slice(key.length + 1).trim();
  return Object.hasOwn(map, v) ? map[v] : "unknown";
}
// Sau cgroup.kill, dọn từ lá lên nếu phiên có cgroup con (probe CLI drift).
const removeCgroups = (cg) => `/usr/bin/find "${cg}" -depth -type d -exec rmdir -- {} +`;

export async function cgroupCleanup(run, distro, tag) {
  if (!run || !TAG_RE.test(tag ?? "")) return "unknown";
  const cg = `${CGROUP_ROOT}/${tag}`;
  const r = await run(rootSh(distro,
    `if [ -d ${cg} ]; then echo 1 > ${cg}/cgroup.kill 2>/dev/null; i=0; while [ -d ${cg} ] && [ $i -lt 30 ]; do ${removeCgroups(cg)} 2>/dev/null || sleep 0.1; i=$((i+1)); done; fi; [ -d ${cg} ] && echo CG=LEFT || echo CG=CLEAN`), { timeoutMs: 20000 }).catch(() => ({ code: -1, out: "" }));
  return strictMark(r, "CG", { CLEAN: "clean", LEFT: "left" });
}
// Dọn cgroup phiên không thuộc phiên nào app đang giữ (keep = mã phiên đang sống, kể cả đang khởi động). Gọi trong khóa distro.
// Chỉ tên đúng 16 hex dưới /orch được xét; mọi thứ khác không đụng tới.
export async function sweepOrphans(run, distro, keep = []) {
  if (!run) return [];
  const k = keep.filter((t) => TAG_RE.test(t));
  const r = await run(rootSh(distro,
    `for d in ${CGROUP_ROOT}/*; do [ -d "$d" ] || continue; t=\${d##*/}; case "$t" in ${"[0-9a-f]".repeat(16)}) ;; *) continue;; esac; case " ${k.join(" ")} " in *" $t "*) continue;; esac; echo 1 > "$d/cgroup.kill" 2>/dev/null; i=0; while [ -d "$d" ] && [ $i -lt 30 ]; do ${removeCgroups("$d")} 2>/dev/null || sleep 0.1; i=$((i+1)); done; [ -d "$d" ] && echo "LEFT=$t" || echo "SWEPT=$t"; done; true`), { timeoutMs: 30000 }).catch(() => ({ out: "" }));
  return { swept: [...(r.out ?? "").matchAll(/SWEPT=([0-9a-f]{16})/g)].map((m) => m[1]), left: [...(r.out ?? "").matchAll(/LEFT=([0-9a-f]{16})/g)].map((m) => m[1]) };
}
// Tuần tự hóa mở/dừng/dọn theo distro (không chạy song song hai thao tác có quyền root trên cùng distro).
export class DistroLock {
  constructor() { this.tails = new Map(); this.queued = new Map(); }
  #key(distro) { return typeof distro === "string" ? distro.toLowerCase() : distro; }
  // Số việc đang chờ khóa của distro (đã gọi run nhưng fn chưa bắt đầu); dùng để test xác nhận một yêu cầu đã tới khóa.
  waiting(distro) { return this.queued.get(this.#key(distro)) ?? 0; }
  run(distro, fn, { signal } = {}) {
    if (signal?.aborted) return Promise.reject(signal.reason ?? new Error("ABORTED"));
    const key = this.#key(distro);
    const prev = this.tails.get(key) ?? Promise.resolve();
    this.queued.set(key, this.waiting(key) + 1);
    let started = false;
    let cancelled = false;
    const go = () => {
      if (cancelled) return;
      started = true;
      this.queued.set(key, Math.max(0, this.waiting(key) - 1));
      if (signal?.aborted) return Promise.reject(signal.reason ?? new Error("ABORTED"));
      return fn();
    };
    const p = prev.then(go, go);
    this.tails.set(key, p.catch(() => {}));
    if (!signal) return p;
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        if (started || cancelled) return;
        cancelled = true;
        this.queued.set(key, Math.max(0, this.waiting(key) - 1));
        reject(signal.reason ?? new Error("ABORTED"));
      };
      signal.addEventListener("abort", onAbort, { once: true });
      p.then(
        (v) => { signal.removeEventListener("abort", onAbort); if (!cancelled) resolve(v); },
        (e) => { signal.removeEventListener("abort", onAbort); if (!cancelled) reject(e); },
      );
    });
  }
}

export function wslPtySpawner(distro, net = [], { account = null } = {}) {
  // Wrapper chạy bằng root để tạo cgroup của phiên, rồi tự hạ quyền về user ghế trước khi chạy CLI.
  return (o) => spawn("wsl.exe", wrapperArgs({ distro, net, ...(account ? { account } : {}), ...o }), {
    windowsHide: true, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, WSL_UTF8: "1" },
  });
}

export class PtyManager {
  // track/untrack: app ghi lại phiên đang sống (mã phiên, distro) để lần khởi động sau dọn được ghế mồ côi (G3R2-F07).
  constructor({ run, onOutput = () => {}, onExit = () => {}, track = () => {}, untrack = () => {}, onNetDeny = () => {} } = {}) { this.onNetDeny = onNetDeny; this.sessions = new Map(); this.run = run; this.onOutput = onOutput; this.onExit = onExit; this.track = track; this.untrack = untrack; }

  start({ profileId, distro, argv, workdir, spawner, cols = 100, rows = 30, account = null, wsMode, wsSrc }) {
    const acct = normalizeAccount(account, distro);
    if (!okSize(cols, rows)) throw new Error("PTY_SIZE");
    const tag = newTag();
    let dir = workdir ?? "/home/seat/work", spawnExtra = {};
    if (acct?.isManaged) {
      const m = managedMount(tag, workdir, wsMode, wsSrc);
      dir = m.dir; spawnExtra = { account: acct, wsMode: m.mode, ...(m.src !== "-" ? { wsSrc: m.src } : {}) };
    } else if (!WORKDIR_RE.test(dir)) throw new Error("PTY_WORKDIR: chi duoc trong /home/seat/work");
    else if (wsMode !== undefined || wsSrc !== undefined) throw new Error("PTY_WS_MODE");
    const acctKey = acct?.account_id ?? null;
    for (const s of this.sessions.values()) {
      if (s.profileId === profileId && (s.accountId ?? null) === acctKey && s.status === "running") throw new Error("PTY_RUNNING: ghe dang chay");
    }
    const s = {
      id: randomUUID(), tag, profileId, distro, status: "running", out: "", total: 0, pid: null, child: null, exit_code: null, cleanup: null,
      started_at: new Date().toISOString(), ...(acct ? { accountId: acct.account_id ?? null, uid: acct.uid, linuxUser: acct.linux_user } : {}),
    };
    this.track({ tag: s.tag, distro, kind: "pty", profile_id: profileId });
    const child = spawner({ argv, workdir: dir, cols, rows, tag: s.tag, ...spawnExtra });
    s.child = child;
    this.sessions.set(s.id, s);
    let errBuf = ""; let errTail = "";
    const dec = new StringDecoder("utf8"); // không cắt đôi ký tự UTF-8 giữa hai lần đọc
    child.stdout.on("data", (d) => this.#push(s, dec.write(d)));
    child.stderr.on("data", (d) => {
      let t = d.toString("utf8");
      if (s.pid == null) { errBuf += t; const m = errBuf.match(/ORCH_PID=(\d+)\r?\n/); if (m) { s.pid = Number(m[1]); t = errBuf.replace(m[0], ""); errBuf = ""; } else return; }
      // G5-06: stderr của ghế PTY chỉ đến từ wrapper/proxy (CLI ghi vào PTY); đọc theo dòng đủ, để dấu ORCH_NET_DENY bị chia đôi
      // giữa hai lần đọc không lọt vào khung terminal. Phần cuối chưa có xuống dòng giữ lại (tối đa 512 ký tự).
      t = errTail + t; const cut = t.lastIndexOf("\n") + 1; errTail = t.slice(cut); t = t.slice(0, cut);
      if (errTail.length > 512) { t += errTail; errTail = ""; }
      const nd = takeNetDeny(t); t = nd.rest;
      for (const h of nd.hosts) this.onNetDeny(s, h);
      if (t) this.#push(s, t);
    });
    child.stderr.on("end", () => { if (errTail) { const nd = takeNetDeny(errTail + "\n"); if (nd.hosts.length) for (const h of nd.hosts) this.onNetDeny(s, h); else this.#push(s, errTail); errTail = ""; } });
    child.on("error", (e) => { this.#push(s, `\n[Orchestra] Khong chay duoc: ${e.message}\n`); });
    child.on("close", async (code) => {
      s.exit_code = code;
      if (s.status !== "running") return; // dừng chủ động: stop() kiểm dọn
      // CLI tự thoát: wrapper tự dọn; app kiểm lại cgroup của đúng mã phiên. Chỉ "exited" khi đã xác nhận sạch.
      s.status = "cleaning";
      await this.#settle(s, "exited");
      this.onExit(this.view(s.id));
    });
    return this.view(s.id);
  }

  #push(s, text) { if (!text) return; s.out = (s.out + text).slice(-OUTPUT_KEEP); s.total += text.length; this.onOutput(s.id, text); }

  input(id, text) {
    const s = this.sessions.get(id);
    if (!s || s.status !== "running") throw new Error("PTY_NOT_RUNNING");
    if (typeof text !== "string" || text.length > 16384 || text.includes("\x1b]orch")) throw new Error("PTY_INPUT");
    // Mode pin trong ghế: bỏ phím Shift+Tab (ESC [ Z), phím CLI dùng để đổi chế độ (plan, sửa file, auto...).
    text = text.split(SHIFT_TAB).join("");
    if (!text) return { ok: true, dropped: "shift_tab" };
    s.child.stdin.write(text);
    return { ok: true };
  }

  resize(id, cols, rows) {
    const s = this.sessions.get(id);
    if (!s || s.status !== "running") throw new Error("PTY_NOT_RUNNING");
    if (!okSize(cols, rows)) throw new Error("PTY_SIZE");
    s.child.stdin.write(resizeSeq(cols, rows));
    return { ok: true };
  }

  async stop(id) {
    const s = this.sessions.get(id);
    if (!s) throw new Error("PTY_NOT_FOUND");
    // V1.3 (B-G3R2-04, G3E-05): CLI vừa tự thoát và app đang kiểm dọn: chờ kết quả dọn rồi trả trạng thái cuối, không trả "cleaning".
    if (s.status === "cleaning" && s.settling) await s.settling.catch(() => {});
    if (s.status === "cleanup_pending") { await this.#settle(s, "stopped"); return this.view(id); }
    if (s.status !== "running") return this.view(id);
    s.status = "stopping";
    s.term = await stopWrapper(this.run, s.distro, s.pid, s.tag);
    // Chờ tiến trình đóng; quá 3 giây thì kill wsl.exe và chờ thêm tối đa 2 giây.
    const closed = () => s.child.exitCode !== null || s.child.signalCode !== null;
    const waitClose = (ms) => new Promise((r) => { if (closed()) return r(true); const to = setTimeout(() => r(false), ms); s.child.once("close", () => { clearTimeout(to); r(true); }); });
    if (!(await waitClose(3000))) { try { s.child.kill(); } catch { /* */ } await waitClose(2000); }
    // Daemon tự tách (vd. Codex app-server) vẫn nằm trong cgroup của phiên: cgroup.kill dọn được, không cần pkill cả user ghế.
    await this.#settle(s, "stopped");
    return this.view(id);
  }

  // Kiểm dọn cgroup của đúng mã phiên. Chưa xác nhận sạch thì giữ "cleanup_pending": phiên còn trong danh sách, Owner bấm Dừng để thử lại.
  #settle(s, done) { s.settling = this.#settleNow(s, done); return s.settling; }
  async #settleNow(s, done) {
    s.cleanup = await cgroupCleanup(this.run, s.distro, s.tag);
    s.status = s.cleanup === "clean" ? done : "cleanup_pending";
    if (s.cleanup === "clean") this.untrack(s.tag);
  }
  // V16-GOP G19: distro đã được dừng thành công thì các phiên đang chờ dọn coi là đã dọn sạch.
  markCleaned(ids) {
    const idSet = new Set(ids);
    for (const s of this.sessions.values()) {
      if (!idSet.has(s.id) || s.status !== "cleanup_pending") continue;
      s.cleanup = "clean";
      s.status = "stopped";
      this.untrack(s.tag);
      this.onExit(this.view(s.id));
    }
  }

  view(id) {
    const s = this.sessions.get(id);
    if (!s) throw new Error("PTY_NOT_FOUND");
    return {
      kind: "pty", id: s.id, profile_id: s.profileId, distro: s.distro, status: s.status, exit_code: s.exit_code,
      cleanup: s.cleanup ?? null, started_at: s.started_at,
      ...(s.linuxUser ? { account_id: s.accountId, uid: s.uid, linux_user: s.linuxUser } : {}),
    };
  }
  active() { return [...this.sessions.values()].filter((s) => ["running", "stopping", "cleaning", "cleanup_pending"].includes(s.status));
  }
  // since: vị trí (số ký tự) màn hình đã có. Trả phần mới từ đó; nếu phần đó đã rơi khỏi vòng 64 KB thì trả cả vòng, reset=true.
  output(id, since) {
    const s = this.sessions.get(id); if (!s) throw new Error("PTY_NOT_FOUND");
    const n = Number.isInteger(since) && since >= 0 && since <= s.total ? s.total - since : null;
    const inc = n !== null && n <= s.out.length;
    return { ...this.view(id), output: inc ? s.out.slice(s.out.length - n) : s.out, offset: s.total, reset: !inc };
  }
  async stopAll() { await Promise.all([...this.sessions.values()].filter((s) => s.status === "running").map((s) => this.stop(s.id))); }
}
