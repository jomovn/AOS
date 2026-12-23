// WP-16c (A10-UI, ADR §5 điểm 8): đăng nhập thuê bao của CLI trong distro công ty, điều khiển từ app.
// - Chỉ chạy lệnh đăng nhập CHÍNH THỨC của CLI; không tự động hóa trang nhà cung cấp.
// - Chỉ nhận dạng link xác thực (đúng tên miền nhà cung cấp) và mã người dùng trong stdout; giữ trong bộ nhớ, xóa khi xong.
// - Không đọc, ghi, sao chép token hay file credential; không đưa link/mã vào log, ledger hay transcript.
// - Hai chế độ: "device" (mã thiết bị) và "browser" (callback localhost qua trình duyệt Windows). Tự chuyển khi workspace tắt device code.
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { invalidateAuth, verifyAccountIdentity } from "./accounts.mjs";
import { normalizeAccount, SHARED_CLI_BIN } from "./pty.mjs";
import { HttpError } from "./server.mjs";

export const LOGIN_TIMEOUT_MS = 10 * 60 * 1000;
export const LOGIN_CLOSE_WAIT_MS = 10_000;
export const ACCOUNT_TIMEOUT_MS = 20_000;

// Lệnh theo provider và chế độ. Claude Code: lệnh đăng nhập không tương tác chưa kiểm thật (NOT_PROVEN, AMENDMENTS_A10 8.4).
export const LOGIN_COMMANDS = {
  openai: { device: ["codex", "login", "--device-auth"], browser: ["codex", "login"], status: ["codex", "login", "status"], logout: ["codex", "logout"] },
  google: { device: ["agy", "login", "--no-browser"], browser: ["agy", "login", "--no-browser"], status: ["agy", "login", "--status"], logout: ["agy", "logout"] },
  // --claudeai: đăng nhập thuê bao Claude, không phải Console (API tính tiền).
  anthropic: { device: ["claude", "auth", "login", "--claudeai"], browser: ["claude", "auth", "login", "--claudeai"], status: ["claude", "auth", "status"], logout: ["claude", "auth", "logout"] },
};
// Tên miền xác thực được phép theo provider. Link khác tên miền: không hiện nút Mở link.
export const AUTH_HOSTS = {
  openai: ["auth.openai.com", "chatgpt.com"],
  anthropic: ["claude.ai", "claude.com", "console.anthropic.com"],
  google: ["accounts.google.com", "antigravity.google"],
};
const DEVICE_DISABLED = /(enable|bật)[^\n]{0,80}(device[ -]?code|mã thiết bị)|device[ -]?code[^\n]{0,80}(disabled|not enabled|tắt)|liên hệ quản trị viên/i;
const URL_RE = /https:\/\/[^\s"'<>`]+/g;
const CODE_RE = /\b([A-Z0-9]{4}-[A-Z0-9]{4,5})\b/;

const EMAIL_RE = /^([A-Za-z0-9._%+-]{1,128})@([A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+)$/;
const KNOWN_PLANS = new Set(["free", "pro", "max", "ultra", "team", "enterprise", "business"]);
export const PAID_API_LABEL = "Đăng nhập tính tiền API, không dùng";
export const isPaidApiStatus = (parsed) => Boolean(
  parsed && (parsed.state === "api_billing" || (parsed.state === "in" && parsed.plan === "API tính tiền")),
);
const cleanText = (v) => stripVTControlCharacters(String(v ?? "").replace(/\0/g, "")).replace(/\r\n?/g, "\n");

function maskEmail(raw) {
  if (typeof raw !== "string") return null;
  const m = raw.trim().match(EMAIL_RE);
  if (!m) return null;
  return `${m[1].slice(0, 2)}***@${m[2]}`;
}

// LOGIN-1: phân tích đầu ra lệnh trạng thái chính thức của từng hãng; che email ngay tại đây, bỏ mã tổ chức và đường dẫn cấu hình.
export function parseLoginStatus(provider, { code, stdout = "", stderr = "" } = {}) {
  const unknown = { state: "unknown", account: null, plan: null };
  if (typeof provider !== "string" || !Object.hasOwn(LOGIN_COMMANDS, provider)) return unknown;
  const out = cleanText(stdout);
  const err = cleanText(stderr);
  const combined = [out, err].filter(Boolean).join("\n");

  if (provider === "anthropic") {
    const trimmed = out.trim();
    if (!trimmed.startsWith("{")) return unknown;
    let data;
    try { data = JSON.parse(trimmed); } catch { return unknown; }
    if (!data || typeof data !== "object" || Array.isArray(data) || typeof data.loggedIn !== "boolean") return unknown;
    if (data.loggedIn === false) {
      return code === 0 || code === 1 ? { state: "out", account: null, plan: null } : unknown;
    }
    if (code !== 0) return unknown;
    const account = typeof data.email === "string" ? maskEmail(data.email) : null;
    const authMethod = typeof data.authMethod === "string" ? data.authMethod.trim().toLowerCase() : "";
    const apiProviderOk = data.apiProvider === undefined || data.apiProvider === null
      || (typeof data.apiProvider === "string" && data.apiProvider.trim().toLowerCase() === "firstparty");
    if (authMethod !== "claude.ai" || !apiProviderOk) {
      return { state: "api_billing", account, plan: PAID_API_LABEL };
    }
    const rawPlan = typeof data.subscriptionType === "string" ? data.subscriptionType.trim().toLowerCase() : "";
    const plan = KNOWN_PLANS.has(rawPlan) ? rawPlan : null;
    return { state: "in", account, plan };
  }

  if (provider === "google") {
    const signedIn = combined.match(/^\s*Signed in as\s+([^\s()]+?)(?:\s*\([^\n]*\))?\.?\s*$/im);
    const signedOut = /^\s*(?:Error:\s*)?not (?:signed|logged) in\b/im.test(combined);
    if (signedIn && signedOut) return unknown;
    if (signedIn) {
      if (code !== 0) return unknown;
      const account = maskEmail(signedIn[1]);
      return account ? { state: "in", account, plan: null } : unknown;
    }
    if (signedOut && (code === 0 || code === 1)) return { state: "out", account: null, plan: null };
    return unknown;
  }

  if (provider === "openai") {
    const chatgpt = /^\s*Logged in using ChatGPT\s*$/im.test(combined);
    const paidApi = /^\s*Logged in using (?:an )?API key(?:\b.*)?$/im.test(combined);
    const loggedOut = /^\s*Not logged in\s*$/im.test(combined);
    if (Number(chatgpt) + Number(paidApi) + Number(loggedOut) !== 1) return unknown;
    if (chatgpt) return code === 0 ? { state: "in", account: null, plan: null } : unknown;
    if (paidApi) return code === 0 ? { state: "in", account: null, plan: "API tính tiền" } : unknown;
    return code === 0 || code === 1 ? { state: "out", account: null, plan: null } : unknown;
  }

  return unknown;
}

export function allowedAuthUrl(provider, raw) {
  if (typeof raw !== "string" || /[\s\x00-\x1f\x7f]/.test(raw)) return false;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.username || u.password) return false;
    return (AUTH_HOSTS[provider] ?? []).some((h) => u.hostname === h || u.hostname.endsWith("." + h));
  } catch { return false; }
}

// A1-02 + A2-01 + A2-02: mọi lệnh đăng nhập, kiểm trạng thái và đăng xuất chạy qua wrapper root -> cgroup được theo dõi
// (/sys/fs/cgroup/orch/<tag>) -> PID namespace riêng + /proc riêng -> cắt mạng cho lệnh `claude auth status` -> setpriv + env -i.
export const SEAT_BIN = "/home/seat/.local/bin";
export const LOGIN_TAG_ENV = "AO_LOGIN_TAG";
export const LOGIN_TAG_RE = /^[0-9a-f]{16}$/;
export const LOGIN_STOP_TIMEOUT_MS = 15_000;
export const newLoginTag = () => randomBytes(8).toString("hex");
const LOGIN_BIN_RE = /^[a-z0-9_-]{1,32}$/;

// A2-02: giữ mạng cho codex (gói Business treo nếu cắt mạng), cho agy (status phải hỏi Google, cắt mạng thì luôn "chưa rõ", đo thật 17/12)
// và cho lệnh đăng nhập/đăng xuất; cắt mạng cho `claude auth status` (đọc cục bộ).
export function authCommandNeedsNet([bin, ...rest] = []) {
  if (bin === "codex" || bin === "agy") return true;
  if (bin === "claude") {
    return (rest[0] === "auth" && rest[1] === "login") || (rest.length === 2 && rest[0] === "auth" && rest[1] === "logout");
  }
  return false;
}

export const LOGIN_LAUNCH_PY = [
  "import ctypes, os, pwd, re, select, signal, sys",
  "if sys.flags.isolated != 1 or sys.flags.no_site != 1 or os.getcwd() != '/' or os.getuid() != 0:",
  "    sys.stderr.write('[Orchestra] Login wrapper khong an toan.\\n'); sys.exit(124)",
  "if len(sys.argv) < 6: sys.exit(124)",
  "tag, user, home, fpath, cli = sys.argv[1:6]",
  "rest = sys.argv[6:]",
  "if not re.fullmatch(r'[0-9a-f]{16}', tag): sys.exit(124)",
  "managed = user != 'seat'",
  "if managed and not re.fullmatch(r'ao-a-[a-z0-9]{2,12}', user): sys.exit(124)",
  "if home != '/home/' + user: sys.exit(124)",
  "prefix = '/opt/ao-cli/bin/' if managed else '/home/seat/.local/bin/'",
  "cli_name = cli[len(prefix):] if cli.startswith(prefix) else ''",
  "if not re.fullmatch(r'[a-z0-9_-]{1,32}', cli_name): sys.exit(124)",
  "u = pwd.getpwnam(user)",
  "if u.pw_dir != home or (managed and u.pw_uid < 1001): sys.exit(124)",
  "need_net = (",
  "    cli_name in ('codex', 'agy')",
  "    or (cli_name == 'claude' and (rest[:2] == ['auth', 'login'] or rest == ['auth', 'logout']))",
  ")",
  "CG = '/sys/fs/cgroup/orch/' + tag",
  "CLONE_NEWNS = getattr(os, 'CLONE_NEWNS', 0x00020000)",
  "CLONE_NEWPID = getattr(os, 'CLONE_NEWPID', 0x20000000)",
  "CLONE_NEWNET = getattr(os, 'CLONE_NEWNET', 0x40000000)",
  "MS_NOSUID, MS_NODEV, MS_NOEXEC, MS_REC, MS_PRIVATE = 2, 4, 8, 16384, 262144",
  "def wr(p, v):",
  "    with open(p, 'w') as f: f.write(v)",
  "def cg_clean():",
  "    try: wr(CG + '/cgroup.kill', '1')",
  "    except OSError: pass",
  "    for _ in range(50):",
  "        try:",
  "            for rt, ds, _ in os.walk(CG, topdown=False):",
  "                for d in ds:",
  "                    try: os.rmdir(os.path.join(rt, d))",
  "                    except OSError: pass",
  "            os.rmdir(CG); return",
  "        except OSError: select.select([], [], [], 0.1)",
  "def _mount_libc():",
  "    lib = ctypes.CDLL(None, use_errno=True); lib.mount.restype = ctypes.c_int",
  "    lib.mount.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_char_p, ctypes.c_ulong, ctypes.c_char_p]; return lib",
  "def do_mount(lib, src, dst, fstype, flags, data=None):",
  "    enc = lambda x: None if x is None else (x if isinstance(x, bytes) else x.encode('utf-8'))",
  "    if lib.mount(enc(src), enc(dst), enc(fstype), flags, enc(data)) != 0:",
  "        err = ctypes.get_errno(); raise OSError(err, 'mount(%s -> %s): %s' % (src, dst, os.strerror(err)))",
  "def mount_proc(lib):",
  "    if os.getpid() != 1: raise OSError('khong phai PID 1 trong PID namespace')",
  "    do_mount(lib, None, '/proc', None, MS_REC | MS_PRIVATE)",
  "    do_mount(lib, 'proc', '/proc', 'proc', MS_NOSUID | MS_NODEV | MS_NOEXEC)",
  "def mount_ns_proc():",
  "    os.unshare(CLONE_NEWNS); lib = _mount_libc(); do_mount(lib, None, '/', None, MS_REC | MS_PRIVATE)",
  "    mount_proc(lib)",
  "try:",
  "    for d in ('/sys/fs/cgroup', '/sys/fs/cgroup/orch'):",
  "        os.makedirs(d, exist_ok=True)",
  "        wr(d + '/cgroup.subtree_control', '+memory +pids +cpu')",
  "    os.mkdir(CG)",
  "    wr(CG + '/memory.max', str(2048 * 1024 * 1024)); wr(CG + '/memory.swap.max', '0')",
  "    wr(CG + '/pids.max', '128'); wr(CG + '/cpu.max', '200000 100000')",
  "except Exception as e:",
  "    sys.stderr.write('[Orchestra] Khong tao duoc cgroup dang nhap (%s).\\n' % e); sys.exit(125)",
  "try: os.unshare(CLONE_NEWPID)",
  "except Exception as e:",
  "    cg_clean(); sys.stderr.write('[Orchestra] Khong tao duoc PID namespace (%s).\\n' % e); sys.exit(126)",
  "pid = os.fork()",
  "if pid == 0:",
  "    try:",
  "        wr(CG + '/cgroup.procs', '0'); wr('/proc/self/oom_score_adj', '1000')",
  "        mount_ns_proc()",
  "        if not need_net: os.unshare(CLONE_NEWNET)",
  "        cli_pid = os.fork()",
  "    except Exception as e:",
  "        os.write(2, ('[Orchestra] Loi mo lenh dang nhap (%s).\\n' % e).encode()); os._exit(126)",
  "    if cli_pid == 0:",
  "        try:",
  "            os.execv('/usr/bin/setpriv', [",
  "                '/usr/bin/setpriv', '--reuid=' + user, '--regid=' + user, '--init-groups', '--no-new-privs', '--',",
  "                '/usr/bin/env', '-i', 'HOME=' + home, 'USER=' + user, 'LOGNAME=' + user, 'PATH=' + fpath,",
  "                'LANG=C.UTF-8', 'TERM=xterm-256color', 'AO_LOGIN_TAG=' + tag, cli, *rest,",
  "            ])",
  "        except Exception as e:",
  "            os.write(2, ('[Orchestra] Loi mo lenh dang nhap (%s).\\n' % e).encode()); os._exit(126)",
  "    dn = os.open('/dev/null', os.O_RDWR)",
  "    for f in (0, 1, 2):",
  "        try: os.dup2(dn, f)",
  "        except OSError: pass",
  "    if dn > 2: os.close(dn)",
  "    def _fwd(sig, _frm):",
  "        try: os.kill(cli_pid, sig)",
  "        except OSError: pass",
  "    signal.signal(signal.SIGHUP, _fwd)",
  "    signal.signal(signal.SIGTERM, _fwd)",
  "    st_cli = None",
  "    while True:",
  "        try: p_done, st = os.waitpid(-1, 0)",
  "        except InterruptedError: continue",
  "        except ChildProcessError: break",
  "        if p_done == cli_pid:",
  "            st_cli = st; break",
  "    os._exit(os.waitstatus_to_exitcode(st_cli) & 255 if st_cli is not None else 126)",
  "def bye(*a):",
  "    try: os.kill(pid, signal.SIGTERM)",
  "    except OSError: pass",
  "    cg_clean(); sys.exit(143)",
  "signal.signal(signal.SIGTERM, bye)",
  "os.close(0); os.close(1)",
  "while True:",
  "    try: _, st = os.waitpid(pid, 0); break",
  "    except InterruptedError: continue",
  "cg_clean()",
  "sys.exit(os.waitstatus_to_exitcode(st) & 255)",
].join("\n");

export function wslLoginArgs(distro, [bin, ...rest], opts) {
  if (typeof bin !== "string" || !LOGIN_BIN_RE.test(bin)) throw new Error("LOGIN_BIN");
  const rawTag = typeof opts === "string" ? opts : opts?.tag;
  const tag = rawTag === undefined || rawTag === null ? newLoginTag() : rawTag;
  if (typeof tag !== "string" || !LOGIN_TAG_RE.test(tag)) throw new Error("LOGIN_TAG");
  const acct = typeof opts === "object" && opts !== null ? normalizeAccount(opts.account, distro) : null;
  const user = acct?.isManaged ? acct.linux_user : "seat";
  const home = acct?.isManaged ? acct.home_dir : "/home/seat";
  const cli = `${acct?.isManaged ? SHARED_CLI_BIN : SEAT_BIN}/${bin}`;
  const fixedPath = acct?.isManaged
    ? `${SHARED_CLI_BIN}:/usr/local/bin:/usr/bin:/bin`
    : `${SEAT_BIN}:/usr/local/bin:/usr/bin:/bin`;
  return [
    "-d", distro, "-u", "root", "--cd", "/", "-e",
    "/usr/bin/env", "-i", "/usr/bin/python3", "-I", "-S", "-c", LOGIN_LAUNCH_PY,
    tag, user, home, fixedPath, cli, ...rest,
  ];
}
export function wslSpawner(distro, { account = null } = {}) {
  const baseAcct = normalizeAccount(account, distro);
  return (argv, { tag, account: callAcct } = {}) => {
    const acct = callAcct ?? baseAcct;
    return spawn("wsl.exe", wslLoginArgs(distro, argv, { tag, ...(acct ? { account: acct } : {}) }), {
      windowsHide: true, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, WSL_UTF8: "1" },
    });
  };
}

// L2-01 + A1-02: dọn cgroup /sys/fs/cgroup/orch/<tag> và quét tiến trình còn sót mang AO_LOGIN_TAG=<16 hex> của đúng user,
// gửi TERM, chờ ngắn, gửi KILL, rồi đếm lại và in đúng một dòng LOGIN_STOP_LEFT=<n>. Nhãn đi qua argv, không ghép chuỗi.
export const LOGIN_STOP_PY = [
  "import os, pwd, re, select, signal, sys, time",
  "tag = sys.argv[1] if len(sys.argv) > 1 else ''",
  "user = sys.argv[2] if len(sys.argv) > 2 else 'seat'",
  "if not re.fullmatch(r'[0-9a-f]{16}', tag): sys.exit(2)",
  "if user != 'seat' and not re.fullmatch(r'ao-a-[a-z0-9]{2,12}', user): sys.exit(2)",
  "cg = '/sys/fs/cgroup/orch/' + tag",
  "if os.path.isdir(cg):",
  "    try:",
  "        with open(cg + '/cgroup.kill', 'w') as f: f.write('1')",
  "    except OSError: pass",
  "    for _ in range(30):",
  "        try:",
  "            for rt, ds, _ in os.walk(cg, topdown=False):",
  "                for d in ds:",
  "                    try: os.rmdir(os.path.join(rt, d))",
  "                    except OSError: pass",
  "            os.rmdir(cg); break",
  "        except OSError: select.select([], [], [], 0.1)",
  "cg_left = 1 if os.path.isdir(cg) else 0",
  "want = ('AO_LOGIN_TAG=' + tag).encode()",
  "try: uid = pwd.getpwnam(user).pw_uid",
  "except KeyError: uid = None",
  "me = os.getpid()",
  "def scan(open_fd):",
  "    if uid is None: return []",
  "    out = []",
  "    for name in os.listdir('/proc'):",
  "        if not name.isdigit(): continue",
  "        pid = int(name)",
  "        if pid == me: continue",
  "        fd = None",
  "        try:",
  "            if open_fd: fd = os.pidfd_open(pid)",
  "            st = os.stat('/proc/%d' % pid)",
  "            if st.st_uid != uid:",
  "                if fd is not None: os.close(fd)",
  "                continue",
  "            with open('/proc/%d/environ' % pid, 'rb') as f: items = f.read().split(b'\\0')",
  "            if want in items: out.append((pid, fd)); fd = None",
  "            elif fd is not None: os.close(fd)",
  "        except OSError:",
  "            if fd is not None:",
  "                try: os.close(fd)",
  "                except OSError: pass",
  "    return out",
  "def send_all(sig):",
  "    procs = scan(True)",
  "    for _, fd in procs:",
  "        try: signal.pidfd_send_signal(fd, sig)",
  "        except OSError: pass",
  "        finally:",
  "            try: os.close(fd)",
  "            except OSError: pass",
  "    return len(procs)",
  "if send_all(signal.SIGTERM):",
  "    for _ in range(10):",
  "        time.sleep(0.1)",
  "        if not scan(False): break",
  "for _ in range(10):",
  "    if not send_all(signal.SIGKILL): break",
  "    time.sleep(0.1)",
  "print('LOGIN_STOP_LEFT=%d' % (len(scan(False)) + cg_left))",
].join("\n");

export function wslStopLoginArgs(distro, tag, { account = null } = {}) {
  if (typeof distro !== "string" || !distro || typeof tag !== "string" || !LOGIN_TAG_RE.test(tag)) {
    throw new Error("LOGIN_TAG");
  }
  const acct = normalizeAccount(account, distro);
  const user = acct?.isManaged ? acct.linux_user : "seat";
  return ["-d", distro, "-u", "root", "--cd", "/", "-e", "/usr/bin/env", "-i", "/usr/bin/python3", "-I", "-S", "-c", LOGIN_STOP_PY, tag, user];
}

export function parseLoginStopResult(result) {
  if (!result || result.code !== 0) return "unknown";
  const lines = String(result.out ?? "").split(/\r?\n/).filter((l) => l.startsWith("LOGIN_STOP_LEFT="));
  if (lines.length !== 1) return "unknown";
  const m = lines[0].trim().match(/^LOGIN_STOP_LEFT=([0-9]+)$/);
  if (!m) return "unknown";
  return m[1] === "0" ? "clean" : "left";
}

export async function stopLoginInWsl(run, distro, tag, { timeoutMs = LOGIN_STOP_TIMEOUT_MS, account = null } = {}) {
  if (typeof run !== "function") return "unknown";
  let args;
  try { args = wslStopLoginArgs(distro, tag, { account }); } catch { return "unknown"; }
  const r = await run(args, { timeoutMs }).catch(() => ({ code: -1, out: "" }));
  return parseLoginStopResult(r);
}

function envValue(env, target) {
  if (!env || typeof env !== "object") return "";
  if (typeof env[target] === "string") return env[target];
  const low = target.toLowerCase();
  for (const [k, v] of Object.entries(env)) {
    if (k.toLowerCase() === low && typeof v === "string") return v;
  }
  return "";
}

// LOGIN-1: chỉ tìm msedge.exe trong %ProgramFiles(x86)% và %ProgramFiles%, thư mục con Microsoft\Edge\Application.
export function findEdgeExe({ env = process.env, exists = existsSync } = {}) {
  const roots = [envValue(env, "ProgramFiles(x86)"), envValue(env, "ProgramFiles")];
  const seen = new Set();
  for (const raw of roots) {
    const dir = raw.trim();
    if (!dir || /[\x00-\x1f]/.test(dir)) continue;
    const isWinAbs = /^[A-Za-z]:[\\/]/.test(dir);
    const isPosixAbs = dir.startsWith("/");
    if (!isWinAbs && !isPosixAbs) continue;
    if (dir.split(/[\\/]/).includes("..")) continue;
    const join = isWinAbs ? path.win32.join : path.join;
    const exe = join(dir, "Microsoft", "Edge", "Application", "msedge.exe");
    const key = exe.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    try { if (exists(exe)) return exe; } catch { /* thử thư mục tiếp theo */ }
  }
  return null;
}

const EDGE_COPY_HINT = 'Bấm "Chép link", mở cửa sổ ẩn danh (Ctrl+Shift+N) rồi dán vào thanh địa chỉ.';
export const EDGE_MISSING_MSG = `Không tìm thấy Microsoft Edge. ${EDGE_COPY_HINT}`;
export const EDGE_OPEN_FAILED_MSG = `Không mở được Microsoft Edge. ${EDGE_COPY_HINT}`;

export async function openPrivateBrowser(url, { env = process.env, exists = existsSync, spawnImpl = spawn, timeoutMs = 10_000 } = {}) {
  const exe = findEdgeExe({ env, exists });
  if (!exe) {
    const err = new Error(`EDGE_NOT_FOUND: ${EDGE_MISSING_MSG}`);
    err.code = "EDGE_NOT_FOUND";
    throw err;
  }
  const openFailed = (cause) => {
    const err = new Error(`EDGE_OPEN_FAILED: ${EDGE_OPEN_FAILED_MSG}`);
    err.code = "EDGE_OPEN_FAILED";
    if (cause) err.cause = cause;
    return err;
  };
  let child;
  try {
    child = spawnImpl(exe, ["--inprivate", url], { shell: false, detached: true, stdio: "ignore", windowsHide: false });
  } catch (cause) {
    throw openFailed(cause);
  }
  if (!child || typeof child.on !== "function") throw openFailed();
  return await new Promise((resolve, reject) => {
    let settled = false;
    const ignoreLateError = () => {};
    const off = (ev, fn) => {
      if (typeof child.off === "function") child.off(ev, fn);
      else child.removeListener?.(ev, fn);
    };
    const cleanup = () => {
      clearTimeout(timer);
      off("spawn", onSpawn);
      off("error", onError);
    };
    const onSpawn = () => {
      if (settled) return;
      settled = true;
      child.on("error", ignoreLateError);
      cleanup();
      child.unref?.();
      resolve({ ok: true });
    };
    const onError = (cause) => {
      if (settled) return;
      settled = true;
      child.on("error", ignoreLateError);
      cleanup();
      reject(openFailed(cause));
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.on("error", ignoreLateError);
      cleanup();
      reject(openFailed(new Error("EDGE_SPAWN_TIMEOUT")));
    }, timeoutMs);
    timer.unref?.();
    child.on("spawn", onSpawn);
    child.on("error", onError);
  });
}

// L4-01: mỗi cặp (máy, tài khoản thật) một khóa; tài khoản gốc là (máy, hãng) dù có nhiều hồ sơ.
export function loginTargetKey({ distro = null, provider = null, account = null, accountId = null, profileId = null } = {}) {
  const d = typeof distro === "string" && distro ? distro.toLowerCase() : "";
  const isManaged = account ? account.origin === "ao_managed" || account.isManaged === true : false;
  const isLegacy = account ? account.origin === "legacy_seat" || account.isManaged === false : false;
  if (isManaged) {
    const id = account.account_id ?? accountId;
    return d ? `${d}:acct:${id}` : `acct:${id}`;
  }
  if (isLegacy) return d && provider ? `${d}:root:${provider}` : (provider ? `root:${provider}` : `acct:${accountId}`);
  if (accountId) return d ? `${d}:acct:${accountId}` : `acct:${accountId}`;
  if (d && provider) return `${d}:root:${provider}`;
  return profileId ? `profile:${profileId}` : "";
}

export class LoginManager {
  #closing = new WeakMap();

  constructor({
    now = () => Date.now(), timeoutMs = LOGIN_TIMEOUT_MS, closeWaitMs = LOGIN_CLOSE_WAIT_MS,
    run = null, stopLogin = null, accountStore = null, local = null, onInvalidateCache = null,
    track = () => {}, untrack = () => {},
  } = {}) {
    this.sessions = new Map();
    this.now = now;
    this.timeoutMs = timeoutMs;
    this.closeWaitMs = closeWaitMs;
    this.accountStore = accountStore;
    this.local = local;
    this.onInvalidateCache = onInvalidateCache;
    this.track = track;
    this.untrack = untrack;
    this.stopLogin = stopLogin ?? (run ? (distro, tag, account) => stopLoginInWsl(run, distro, tag, { account }) : null);
  }

  #state(s) {
    let st = this.#closing.get(s);
    if (!st) {
      st = {
        openChildren: new Set(),
        closeTimer: null,
        closeDeadline: null,
        closeTimedOut: false,
        stopRequired: false,
        stopConfirmed: false,
        stopGen: 0,
        stopping: null,
      };
      this.#closing.set(s, st);
    }
    return st;
  }

  #clearCloseWait(st) {
    clearTimeout(st.closeTimer);
    st.closeTimer = null;
    st.closeDeadline = null;
  }

  #needsWslStop(s) { return Boolean(s.distro || this.stopLogin); }

  #isLive(s) { return s.status === "starting" || s.status === "waiting_user"; }

  #untrackAll(s) {
    for (const t of s.allTags ?? [s.tag]) {
      try { this.untrack?.(t); } catch { /* */ }
    }
  }

  #execStop(s) {
    const st = this.#state(s);
    const gen = st.stopGen;
    const tags = [...(s.allTags ?? [s.tag])];
    const stopOne = (t) => (this.stopLogin && s.distro
      ? (s.account ? this.stopLogin(s.distro, t, s.account) : this.stopLogin(s.distro, t))
      : "unknown");
    const run = Promise.all(tags.map((t) => Promise.resolve().then(() => stopOne(t)).catch(() => "unknown")))
      .then((results) => {
        const res = results.every((r) => r === "clean") ? "clean" : results.includes("left") ? "left" : "unknown";
        if (res === "clean" && st.stopGen === gen) {
          st.stopConfirmed = true;
          this.#untrackAll(s);
        }
        return res;
      });
    st.stopping = run;
    run.finally(() => { if (st.stopping === run) st.stopping = null; });
    return run;
  }

  #runStop(s, { forceAfterInFlight = false } = {}) {
    const st = this.#state(s);
    if (!st.stopRequired) return Promise.resolve("clean");
    if (st.stopping) {
      if (!forceAfterInFlight) return st.stopping;
      const chained = st.stopping.then(() => {
        if (st.stopConfirmed || !st.stopRequired) return "clean";
        return this.#execStop(s);
      });
      st.stopping = chained;
      chained.finally(() => { if (st.stopping === chained) st.stopping = null; });
      return chained;
    }
    return this.#execStop(s);
  }

  #onCloseTimeout(s) {
    const st = this.#state(s);
    if (st.closeTimedOut) return;
    st.closeTimedOut = true;
    this.#clearCloseWait(st);
    for (const child of [...st.openChildren]) {
      if (child.exitCode == null && child.signalCode == null) {
        try { child.kill("SIGKILL"); } catch { /* đã thoát */ }
      }
    }
    if (this.#needsWslStop(s)) {
      st.stopRequired = true;
      st.stopConfirmed = false;
      st.stopGen++;
      void this.#runStop(s, { forceAfterInFlight: true });
    }
  }

  #isClosing(s) {
    const st = this.#closing.get(s);
    if (!st) return false;
    if (st.openChildren.size > 0 && !st.closeTimedOut && st.closeDeadline !== null && this.now() >= st.closeDeadline) {
      this.#onCloseTimeout(s);
    }
    if (st.stopRequired) {
      if (!st.stopConfirmed) return true;
      return st.openChildren.size > 0 && !st.closeTimedOut;
    }
    return st.openChildren.size > 0;
  }

  #isBusy(s) { return this.#isLive(s) || this.#isClosing(s); }

  // Một lượt chế độ browser tại một thời điểm (cổng callback cố định của CLI, ví dụ Codex 1455).
  #browserBusy() { return [...this.sessions.values()].some((s) => s.mode === "browser" && this.#isBusy(s)); }

  #resolveTarget({ distro = null, provider = null, account = null, accountId = null, profileId = null } = {}) {
    const rec = account ?? (accountId && this.accountStore ? this.accountStore.get(accountId) : null);
    return loginTargetKey({
      distro: distro ?? rec?.distro ?? null,
      provider: provider ?? rec?.provider ?? null,
      account: rec, accountId, profileId,
    });
  }

  #sessionKey(s) {
    return s.targetKey ?? loginTargetKey({
      distro: s.distro, provider: s.provider, account: s.account, accountId: s.accountId, profileId: s.profileId,
    });
  }

  checkStart({ profileId, accountId = null, account = null, provider, distro = null, mode = "device" }) {
    const cmds = LOGIN_COMMANDS[provider];
    if (!cmds) throw new Error("LOGIN_UNSUPPORTED");
    if (!["device", "browser"].includes(mode)) throw new Error("LOGIN_MODE");
    const targetKey = this.#resolveTarget({ distro, provider, account, accountId, profileId });
    for (const s of this.sessions.values()) {
      if (this.#isBusy(s) && targetKey && this.#sessionKey(s) === targetKey) {
        throw new Error("LOGIN_IN_PROGRESS");
      }
    }
    if (mode === "browser" && this.#browserBusy()) throw new Error("LOGIN_BROWSER_BUSY");
  }

  start({
    profileId, accountId = null, account = null, provider, distro = null, mode = "device", spawner,
    onDone = () => {}, store = this.accountStore, local = this.local, onInvalidateCache = this.onInvalidateCache,
  }) {
    const rawAccount = account ?? (accountId && store ? store.get(accountId) : null);
    if (accountId && store && !rawAccount) {
      throw Object.assign(new HttpError(404, `ACCOUNT_NOT_FOUND: ${accountId}`), { code: "ACCOUNT_NOT_FOUND" });
    }
    const resolvedDistro = distro ?? rawAccount?.distro ?? null;
    const acct = normalizeAccount(rawAccount, resolvedDistro, provider);
    if (accountId && acct?.account_id && acct.account_id !== accountId) {
      throw Object.assign(new HttpError(409, "ACCOUNT_IDENTITY_MISMATCH: ma tai khoan khong khop"), { code: "ACCOUNT_IDENTITY_MISMATCH" });
    }
    const resolvedAccountId = accountId ?? acct?.account_id ?? null;
    const targetAccount = acct ?? rawAccount;
    this.checkStart({ profileId, accountId: resolvedAccountId, account: targetAccount, provider, distro: resolvedDistro, mode });
    // A20-03: ghi đĩa tăng auth_epoch và vô hiệu $0/cache TRƯỚC khi mở lệnh CLI.
    const authEpoch = resolvedAccountId && store ? invalidateAuth({
      store, local, accountId: resolvedAccountId, nextState: "reauth_pending", onInvalidateCache, now: () => new Date(this.now()),
    }).auth_epoch : null;
    const accountLabel = acct?.isManaged && typeof rawAccount?.label === "string" && rawAccount.label.trim() ? rawAccount.label.trim() : null;
    const tag = newLoginTag();
    const targetKey = loginTargetKey({
      distro: resolvedDistro, provider, account: targetAccount, accountId: resolvedAccountId, profileId,
    });
    const s = {
      id: randomUUID(), tag, allTags: new Set([tag]), targetKey, profileId, accountId: resolvedAccountId, accountLabel, account: acct, authEpoch,
      provider, distro: resolvedDistro, mode, status: "starting", url: null, foreign_url: false, user_code: null,
      reason: null, started_at: this.now(), child: null, timer: null, spawner, onDone, buf: "",
      store, local, onInvalidateCache,
    };
    this.sessions.set(s.id, s);
    this.#launch(s);
    return this.view(s.id);
  }

  #hasSession(check, provider, distro, accountId) {
    if (accountId) {
      const rec = this.accountStore?.get?.(accountId) ?? null;
      if (rec?.origin === "legacy_seat") {
        const wantKey = loginTargetKey({ distro: distro ?? rec.distro, provider: provider ?? rec.provider, account: rec, accountId });
        return [...this.sessions.values()].some((s) => check(s) && this.#sessionKey(s) === wantKey);
      }
    }
    return [...this.sessions.values()].some((s) => check(s) && (accountId ? s.accountId === accountId : s.provider === provider)
      && (!distro || !s.distro || s.distro.toLowerCase() === distro.toLowerCase()));
  }
  #hasTarget(check, target) {
    const wantKey = this.#resolveTarget(target);
    if (!wantKey) return false;
    return [...this.sessions.values()].some((s) => check(s) && this.#sessionKey(s) === wantKey);
  }
  isTargetLive(target) { return this.#hasTarget((s) => this.#isLive(s), target); }
  isTargetBusy(target) { return this.#hasTarget((s) => this.#isBusy(s), target); }
  hasLive(provider, distro = null, accountId = null) { return this.#hasSession((s) => this.#isLive(s), provider, distro, accountId); }
  isActive(provider, distro = null, accountId = null) { return this.#hasSession((s) => this.#isBusy(s), provider, distro, accountId); }

  async settleSession(id) {
    const s = this.sessions.get(id);
    if (!s || this.#isLive(s)) return;
    if (!this.#isClosing(s)) return;
    const st = this.#state(s);
    if (st.openChildren.size > 0 && st.closeTimedOut) {
      for (const child of [...st.openChildren]) {
        if (child.exitCode == null && child.signalCode == null) {
          try { child.kill("SIGKILL"); } catch { /* đã thoát */ }
        }
      }
    }
    if (st.stopRequired && !st.stopConfirmed) {
      await this.#runStop(s);
    }
  }

  async settle({ distro = null, provider = null, profileId = null, accountId = null, account = null, targetKey = null, browser = false } = {}) {
    const wantKey = targetKey ?? (account || (accountId && this.accountStore?.get?.(accountId))
      ? this.#resolveTarget({ distro, provider, account, accountId, profileId }) : null);
    const tasks = [];
    for (const s of this.sessions.values()) {
      if (this.#isLive(s) || !this.#isClosing(s)) continue;
      const matchDistro = !distro || !s.distro || s.distro.toLowerCase() === distro.toLowerCase();
      const matchProvider = !provider || s.provider === provider;
      const matchProfile = !profileId || s.profileId === profileId;
      const matchAccount = !accountId || s.accountId === accountId;
      const matchBrowser = browser && s.mode === "browser";
      const matchTarget = wantKey ? this.#sessionKey(s) === wantKey
        : (matchDistro && matchProvider && matchProfile && matchAccount);
      if (matchTarget || matchBrowser) {
        tasks.push(this.settleSession(s.id));
      }
    }
    if (tasks.length) await Promise.all(tasks);
  }

  pending(distro) {
    if (typeof distro !== "string" || !distro) return [];
    const target = distro.toLowerCase();
    const out = [];
    for (const s of this.sessions.values()) {
      if (!this.#isLive(s)) continue;
      if (!s.distro || s.distro.toLowerCase() !== target) continue;
      out.push({
        id: s.id, profile_id: s.profileId, provider: s.provider, mode: s.mode, status: s.status,
        ...(s.accountId ? { account_id: s.accountId } : {}), ...(s.accountLabel ? { account_label: s.accountLabel } : {}),
      });
    }
    return out;
  }

  activeTags(distro) {
    if (typeof distro !== "string" || !distro) return [];
    const target = distro.toLowerCase();
    const tags = [];
    for (const s of this.sessions.values()) {
      if (!this.#isBusy(s) || !s.distro || s.distro.toLowerCase() !== target) continue;
      for (const t of s.allTags ?? [s.tag]) tags.push(t);
    }
    return tags;
  }

  #launch(s) {
    const st = this.#state(s);
    const launchTag = s.tag;
    s.allTags?.add(launchTag);
    if (s.distro && this.track) {
      try {
        this.track({ tag: launchTag, distro: s.distro, kind: "pty", profile_id: `login:${s.provider}` });
      } catch { /* bỏ qua khi test không nối tracker */ }
    }
    const child = s.spawner(LOGIN_COMMANDS[s.provider][s.mode], s.account ? { tag: launchTag, account: s.account } : { tag: launchTag });
    s.child = child; s.buf = "";
    if (child.exitCode == null && child.signalCode == null) st.openChildren.add(child);
    const releaseChild = () => {
      st.openChildren.delete(child);
      if (!st.openChildren.size) this.#clearCloseWait(st);
      if (launchTag !== s.tag && !st.stopRequired) {
        try { this.untrack?.(launchTag); } catch { /* */ }
      } else if (!this.#isLive(s) && !st.stopRequired && !st.openChildren.size) {
        this.#untrackAll(s);
      }
    };
    // Bỏ mã màu ANSI trước khi tìm link/mã (Codex in link và mã có màu; kiểm thật 2026-12-11).
    // L3-03: bỏ qua đầu ra của tiến trình cũ hoặc lượt đã hủy/đã xong.
    const onData = (d) => {
      if (s.child !== child || !this.#isLive(s)) return;
      this.#feed(s, d.toString("utf8").replace(/\0/g, "").replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, ""));
    };
    child.stdout.on("data", onData); child.stderr.on("data", onData);
    child.on("error", () => {
      if (child.pid == null) releaseChild();
      if (s.child !== child || !this.#isLive(s)) return;
      this.#finish(s, "failed", "Khong chay duoc lenh dang nhap");
    });
    child.on("close", (code) => {
      releaseChild();
      if (s.child !== child) return; // đã chuyển chế độ
      if (!this.#isLive(s)) return;
      this.#finish(s, code === 0 ? "done" : "failed", code === 0 ? null : "Lenh dang nhap ket thuc voi loi");
    });
    clearTimeout(s.timer);
    s.timer = setTimeout(() => {
      if (s.child !== child || !this.#isLive(s)) return;
      this.#finish(s, "timeout", "Het 10 phut cho dang nhap");
    }, this.timeoutMs);
  }

  #feed(s, text) {
    if (!this.#isLive(s)) return;
    s.buf = (s.buf + text).slice(-8192);
    if (s.mode === "device" && DEVICE_DISABLED.test(s.buf)) return this.#switchToBrowser(s);
    for (const m of s.buf.matchAll(URL_RE)) {
      const url = m[0].replace(/[).,;]+$/, "");
      if (allowedAuthUrl(s.provider, url)) { s.url = url; s.foreign_url = false; } else if (!s.url) s.foreign_url = true;
    }
    const c = s.buf.match(CODE_RE); if (c) s.user_code = c[1];
    if (/paste (the )?(authorization )?code/i.test(s.buf)) s.paste = true;
    if (s.url && s.status === "starting") s.status = "waiting_user";
  }

  #switchToBrowser(s) {
    const old = s.child;
    if (this.#browserBusy()) return this.#finish(s, "failed", "Workspace tat dang nhap bang ma thiet bi; dang co luot dang nhap qua trinh duyet khac, thu lai sau");
    s.child = null;
    s.tag = newLoginTag();
    s.mode = "browser"; s.url = null; s.user_code = null; s.foreign_url = false; s.paste = false; s.status = "starting";
    s.reason = "Workspace cua ban tat dang nhap bang ma thiet bi; chuyen sang dang nhap qua trinh duyet";
    try { old?.kill(); } catch { /* đã thoát */ }
    this.#launch(s);
  }

  // Mã dán ngược từ trang nhà cung cấp (agy --no-browser). Chỉ chuyển vào stdin, không giữ lại.
  submitCode(id, code) {
    const s = this.sessions.get(id);
    if (!s || s.status !== "waiting_user") throw new Error("LOGIN_NOT_WAITING");
    if (typeof code !== "string" || !/^[\x21-\x7e]{4,2048}$/.test(code)) throw new Error("LOGIN_CODE_FORMAT");
    s.child.stdin.write(code + "\n");
    return this.view(id);
  }

  cancel(id) {
    const s = this.sessions.get(id);
    if (!s) throw new Error("LOGIN_NOT_FOUND");
    if (this.#isLive(s)) this.#finish(s, "cancelled", "Da huy");
    return this.view(id);
  }

  #finish(s, status, reason) {
    if (!this.#isLive(s)) return;
    clearTimeout(s.timer);
    s.timer = null;
    s.status = status; if (reason) s.reason = reason;
    s.child = null;
    s.url = null; s.user_code = null; s.buf = "";
    if (status === "done") {
      if (s.accountId && s.authEpoch && s.store) {
        const cur = s.store.get(s.accountId);
        if (cur && cur.auth_epoch === s.authEpoch && (cur.auth_state === "logged_in" || cur.owner_attested_at !== null)) {
          invalidateAuth({
            store: s.store, local: s.local, accountId: s.accountId, nextState: "reauth_pending",
            onInvalidateCache: s.onInvalidateCache, now: () => new Date(this.now()),
          });
        }
      }
      s.onDone();
    }
    const st = this.#state(s);
    for (const child of [...st.openChildren]) {
      if (child.exitCode == null && child.signalCode == null) {
        try { child.kill(); } catch { /* đã thoát */ }
      }
    }
    if ((status === "cancelled" || status === "timeout") && this.#needsWslStop(s)) {
      st.stopRequired = true;
      st.stopConfirmed = false;
      st.stopGen++;
      void this.#runStop(s, { forceAfterInFlight: true });
    }
    if (!st.stopRequired && !st.openChildren.size) this.#untrackAll(s);
    if (st.openChildren.size && !st.closeTimedOut && st.closeDeadline === null) {
      st.closeDeadline = this.now() + this.closeWaitMs;
      st.closeTimer = setTimeout(() => this.#onCloseTimeout(s), this.closeWaitMs);
      st.closeTimer.unref?.();
    }
  }

  // L3-04: gỡ máy thành công thì hủy và giải phóng toàn bộ chốt bận/chờ đóng của các lượt đăng nhập thuộc máy đó.
  releaseDistro(distro) {
    if (typeof distro !== "string" || !distro) return;
    const target = distro.toLowerCase();
    for (const s of this.sessions.values()) {
      if (!s.distro || s.distro.toLowerCase() !== target) continue;
      clearTimeout(s.timer);
      s.timer = null;
      if (this.#isLive(s)) {
        s.status = "cancelled";
        s.reason = "Da go may cong ty";
      }
      s.child = null;
      s.url = null;
      s.user_code = null;
      s.buf = "";
      this.#untrackAll(s);
      const st = this.#closing.get(s);
      if (!st) continue;
      this.#clearCloseWait(st);
      const children = [...st.openChildren];
      st.openChildren.clear();
      st.closeTimedOut = false;
      st.stopRequired = false;
      st.stopConfirmed = true;
      st.stopGen++;
      st.stopping = null;
      for (const child of children) {
        if (child.exitCode == null && child.signalCode == null) {
          try { child.kill(); } catch { /* đã thoát */ }
        }
      }
    }
  }

  // Bản trả cho UI: link và mã chỉ có khi đang chờ người dùng.
  view(id) {
    const s = this.sessions.get(id);
    if (!s) throw new Error("LOGIN_NOT_FOUND");
    const live = this.#isLive(s);
    return {
      id: s.id, profile_id: s.profileId, provider: s.provider, mode: s.mode, status: s.status,
      url: live ? s.url : null, user_code: live ? s.user_code : null, foreign_url: s.foreign_url, reason: s.reason,
      needs_code_paste: s.provider === "google" || !!s.paste,
      ...(s.accountId ? { account_id: s.accountId } : {}), ...(s.accountLabel ? { account_label: s.accountLabel } : {}),
      ...(s.authEpoch ? { auth_epoch: s.authEpoch } : {}),
    };
  }

  stopAll() { for (const s of this.sessions.values()) if (this.#isLive(s)) this.#finish(s, "cancelled", "App dong"); }
}

// A20-b + B2-12: các thao tác đăng nhập, kiểm trạng thái và đăng xuất gắn theo account_id + xác minh distro_identity/uid + invalidateAuth.
async function loadVerifiedAccount({ store, wsl, run, accountId, requireSharedVersionMatch = true }) {
  const account = store?.get?.(accountId);
  if (!account) throw Object.assign(new HttpError(404, `ACCOUNT_NOT_FOUND: ${accountId}`), { code: "ACCOUNT_NOT_FOUND" });
  await verifyAccountIdentity({ account, wsl, run });
  // A1-10 + B2-12: đăng nhập/trạng thái đòi khớp phiên bản với seat; đăng xuất chỉ đòi /opt/ao-cli do root giữ và chạy được.
  if (account.origin === "ao_managed" && typeof wsl?.checkSharedClis === "function") {
    const shared = await wsl.checkSharedClis(account.distro, {
      provider: account.provider,
      ...(requireSharedVersionMatch ? {} : { requireVersionMatch: false }),
    }).catch(() => ({ ok: false, clis: [] }));
    const item = shared?.clis?.[0];
    const runnableOk = !requireSharedVersionMatch && Boolean(
      shared?.ok || item?.ok || item?.shared_ok === true
      || (item?.reason === "version_mismatch" && typeof item.shared_ver === "string" && item.shared_ver.length > 0),
    );
    if (requireSharedVersionMatch ? !shared?.ok : !runnableOk) {
      const why = shared?.clis?.find((c) => !c.ok)?.reason ?? "missing_shared";
      const code = requireSharedVersionMatch && why === "version_mismatch" ? "SHARED_CLI_MISMATCH" : "SHARED_CLI_MISSING";
      const msg = requireSharedVersionMatch
        ? `${code}: Máy chưa có CLI dùng chung (/opt/ao-cli) hợp lệ cho ${account.provider}. Bấm "Cập nhật cấu hình máy" trước.`
        : `${code}: Chưa có CLI dùng chung (/opt/ao-cli) do root giữ và chạy được để đăng xuất cho ${account.provider}. Bấm "Cập nhật cấu hình máy" trước.`;
      throw Object.assign(new HttpError(409, msg), { code });
    }
  }
  return account;
}

export async function startAccountLogin({
  logins, store, local = null, wsl, run = wsl?.run, accountId, mode = "device", spawner = null, onDone, onInvalidateCache = null,
}) {
  const account = await loadVerifiedAccount({ store, wsl, run, accountId });
  return logins.start({
    profileId: account.account_id, accountId: account.account_id, account, provider: account.provider, distro: account.distro, mode,
    spawner: spawner ?? wslSpawner(account.distro, { account }), onDone, store, local, onInvalidateCache,
  });
}

// A2-02: status và logout chạy trong cgroup được theo dõi như lượt đăng nhập; hết giờ/hủy thì dọn sạch cgroup.
export async function runTrackedAuthCmd({
  run, distro, argv, account = null, timeoutMs = ACCOUNT_TIMEOUT_MS, signal = undefined,
  track = null, untrack = null, stopLogin = null,
}) {
  const tag = newLoginTag();
  const acct = normalizeAccount(account, distro);
  const wslArgs = wslLoginArgs(distro, argv, { tag, ...(acct ? { account: acct } : {}) });
  try { track?.({ tag, distro, kind: "pty", profile_id: `auth:${argv[0]}` }); } catch { /* bỏ qua khi test không nối tracker */ }
  const ac = new AbortController();
  let timedOut = false;
  let timer;
  const onAbort = () => ac.abort();
  if (signal) {
    if (signal.aborted) ac.abort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      ac.abort();
      resolve({ code: -1, stdout: "", stderr: "", timedOut: true });
    }, timeoutMs);
    timer.unref?.();
  });
  let res;
  try {
    const work = Promise.resolve()
      .then(() => run(wslArgs, { timeoutMs, signal: ac.signal }))
      .then((r) => ({ code: r?.code ?? -1, stdout: String(r?.out ?? ""), stderr: String(r?.err ?? ""), timedOut: false }))
      .catch(() => ({ code: -1, stdout: "", stderr: "", timedOut: false }));
    res = await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
  const needsStop = timedOut || ac.signal.aborted || res.code < 0 || res.code === 124 || res.code === 137 || res.code === 143;
  let clean = !needsStop;
  if (needsStop) {
    const stopFn = stopLogin ?? ((d, t, a) => stopLoginInWsl(run, d, t, { account: a }));
    const stopRes = await Promise.resolve().then(() => stopFn(distro, tag, acct)).catch(() => "unknown");
    clean = stopRes === "clean";
  }
  if (clean) {
    try { untrack?.(tag); } catch { /* bỏ qua khi test không nối tracker */ }
  }
  return { ...res, tag, cleanup: clean ? "clean" : "left" };
}

export async function checkAccountLoginStatus({
  store, local = null, wsl, run = wsl?.run, accountId, timeoutMs = ACCOUNT_TIMEOUT_MS,
  onInvalidateCache = null, now = () => new Date(), logins = null, checkBillingConfig = null,
  track = null, untrack = null, stopLogin = null, signal = undefined,
}) {
  const assertLoginIdle = (acct) => {
    if (!logins || !acct) return;
    const target = { distro: acct.distro, provider: acct.provider, account: acct, accountId };
    if (logins.isTargetLive(target)) {
      throw Object.assign(new HttpError(409, "LOGIN_IN_PROGRESS: dang co luot dang nhap tai khoan nay"), { code: "LOGIN_IN_PROGRESS" });
    }
    if (logins.isTargetBusy(target)) {
      throw Object.assign(new HttpError(409, "LOGIN_STOP_PENDING: lenh dang nhap truoc chua dung han"), { code: "LOGIN_STOP_PENDING" });
    }
  };
  assertLoginIdle(store?.get?.(accountId));
  const account = await loadVerifiedAccount({ store, wsl, run, accountId });
  assertLoginIdle(account);
  const epochBefore = account.auth_epoch;
  const parsed = parseLoginStatus(account.provider, await runTrackedAuthCmd({
    run, distro: account.distro, argv: LOGIN_COMMANDS[account.provider].status, account,
    timeoutMs, signal, track, untrack, stopLogin,
  }));
  assertLoginIdle(account);
  const cur = store.get(accountId);
  if (!cur || cur.auth_epoch !== epochBefore) {
    throw Object.assign(
      new HttpError(409, "ACCOUNT_AUTH_EPOCH_MISMATCH: auth_epoch da doi trong luc kiem trang thai"),
      { code: "ACCOUNT_AUTH_EPOCH_MISMATCH" },
    );
  }
  const masked_email = parsed.account ?? null;
  let paidApi = isPaidApiStatus(parsed);
  if (!paidApi && parsed.state === "in" && typeof checkBillingConfig === "function") {
    const bill = await checkBillingConfig(account);
    assertLoginIdle(account);
    const curAfterBill = store.get(accountId);
    if (!curAfterBill || curAfterBill.auth_epoch !== epochBefore) {
      throw Object.assign(
        new HttpError(409, "ACCOUNT_AUTH_EPOCH_MISMATCH: auth_epoch da doi trong luc kiem trang thai"),
        { code: "ACCOUNT_AUTH_EPOCH_MISMATCH" },
      );
    }
    if (!bill?.ok) paidApi = true;
  }
  if (parsed.state === "out" || paidApi) {
    const nextState = paidApi ? "reauth_pending" : "logged_out";
    const updated = invalidateAuth({ store, local, accountId, nextState, onInvalidateCache, now });
    return {
      ...parsed,
      ...(paidApi ? { state: "api_billing", plan: PAID_API_LABEL, paid_api: true } : {}),
      masked_email: paidApi ? masked_email : null,
      account_id: accountId,
      account: updated,
    };
  }
  const next = parsed.state === "in" ? store.setAuthState(accountId, "logged_in", { expectedEpoch: epochBefore, now }) : cur;
  return { ...parsed, masked_email, account_id: accountId, account: next };
}

export async function logoutAccount({
  store, local = null, wsl, run = wsl?.run, accountId, timeoutMs = ACCOUNT_TIMEOUT_MS,
  onInvalidateCache = null, now = () => new Date(), track = null, untrack = null, stopLogin = null, signal = undefined,
}) {
  const account = await loadVerifiedAccount({ store, wsl, run, accountId, requireSharedVersionMatch: false });
  const inv = invalidateAuth({ store, local, accountId, nextState: "logged_out", onInvalidateCache, now });
  const r = await runTrackedAuthCmd({
    run, distro: account.distro, argv: LOGIN_COMMANDS[account.provider].logout, account,
    timeoutMs, signal, track, untrack, stopLogin,
  });
  const after = parseLoginStatus(account.provider, await runTrackedAuthCmd({
    run, distro: account.distro, argv: LOGIN_COMMANDS[account.provider].status, account,
    timeoutMs, signal, track, untrack, stopLogin,
  }));
  return { ok: r.code === 0 && after.state === "out", account_id: accountId, auth_epoch: inv.auth_epoch, state: after.state, account: store.get(accountId) };
}
