// A20-a: lõi sổ tài khoản riêng máy (accounts.json), vòng đời user Linux ao-a-*,
// cấm xóa seat/uid hệ thống, ràng buộc bất biến (distro_identity, uid, home_dir)
// và vô hiệu xác nhận $0 theo auth_epoch. Không chứa bí mật; mọi thao tác fail-closed.
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { checkRecheck, parseIsoDate, parseIsoDateTime, RECHECK_DAYS } from "./guard.mjs";
import { hasTypedSecret, makeRedactor, redactLog } from "./logfilter.mjs";
import { looksLikeSecret } from "./profiles.mjs";
import { DISTRO_ID_RE } from "./pty.mjs";
import { HttpError } from "./server.mjs";
import { VENDORS } from "./wo-rotation.mjs";
import { MANAGED_USER_RE, NAME_RE, SEAT_USER, WO_TEST_USER } from "./wsl.mjs";

export const ACCOUNTS_FILE = "accounts.json";
export const ACCOUNT_MARKER_DIR = "/var/lib/ao-accounts";
const ACCOUNT_ID_RE = /^[a-z0-9][a-z0-9-]{1,31}$/;
const ORIGINS = ["legacy_seat", "ao_managed"];
const AUTH_STATES = ["unverified", "logged_in", "logged_out", "reauth_pending"];
const MIN_MANAGED_UID = 1001;
const RETRYABLE_RENAME = new Set(["EPERM", "EBUSY", "EACCES"]);
const SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));
const DEFAULT_REDACTOR = makeRedactor();
const RESERVED_USERS = new Set(["root", SEAT_USER, WO_TEST_USER]);
const PROVIDER_LABELS = { anthropic: "Claude (seat mặc định)", openai: "ChatGPT (seat mặc định)", google: "Antigravity (seat mặc định)" };
const FIELD_SET = new Set([
  "account_id", "provider", "label", "distro", "distro_identity", "origin", "linux_user",
  "uid", "home_dir", "auth_epoch", "auth_state", "auth_checked_at", "owner_attested_at",
  "overage_guard_checked_at", "terms_recheck_at", "enabled", "kill_switch",
]);
const IMMUTABLE_FIELDS = ["account_id", "provider", "distro", "distro_identity", "origin", "linux_user", "uid", "home_dir"];
// Bản ghi bị từ chối khi nạp từ đĩa; chỉ dùng nội bộ để chặn trùng ID và chặn xóa giả mạo.
const rejectedRawByStore = new WeakMap();

const isPlainObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const okText = (s) => typeof s === "string" && s.trim().length > 0 && !s.includes("\0");
const sameDistro = (a, b) => typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();
const POS_DEC_RE = /^[1-9][0-9]{0,24}$/;
function parsePosBigInt(v) {
  if (typeof v === "string" && POS_DEC_RE.test(v)) return BigInt(v);
  if (typeof v === "number" && Number.isSafeInteger(v) && v > 0) return BigInt(v);
  return null;
}
const CREATE_NONCE_RE = /^[0-9a-f]{16}$/;
const LEGACY_REVOKE_REASONS = new Set(["reauth_pending", "logged_out", "paid_api", "unlinked"]);

function accountError(status, code, message = code) {
  const text = typeof message === "string" && message.startsWith(code) ? message : `${code}: ${message}`;
  return Object.assign(new HttpError(status, text), { code });
}

function newAccountRecord(fields) {
  return {
    ...fields,
    auth_epoch: 1, auth_state: "unverified", auth_checked_at: null,
    owner_attested_at: null, overage_guard_checked_at: null, terms_recheck_at: null,
    enabled: true, kill_switch: false,
  };
}

function labelProblem(label) {
  if (typeof label !== "string" || /[\x00-\x1f\x7f]/.test(label)) return { code: "ACCOUNT_LABEL_INVALID", message: "Nhãn không hợp lệ." };
  const trimmed = label.trim();
  if (trimmed.length < 1 || trimmed.length > 60) return { code: "ACCOUNT_LABEL_INVALID", message: "Nhãn phải dài từ 1 đến 60 ký tự." };
  try {
    const nfc = label.normalize("NFC");
    if ([label, ...(nfc === label ? [] : [nfc])].some((s) => looksLikeSecret(s) || hasTypedSecret(s) || redactLog(s, DEFAULT_REDACTOR) !== s)) {
      return { code: "ACCOUNT_LABEL_SECRET", message: "Nhãn tài khoản giống khóa hoặc bí mật nên bị từ chối." };
    }
  } catch {
    return { code: "ACCOUNT_LABEL_SECRET", message: "Không kiểm tra được bộ lọc bí mật cho nhãn tài khoản." };
  }
  return null;
}

function isSeatHomePath(homePath) {
  if (typeof homePath !== "string" || !homePath || homePath.includes("\0")) return true;
  const norm = path.posix.normalize(homePath).replace(/\/+$/, "") || "/";
  return norm === "/home/seat" || norm.startsWith("/home/seat/")
    || norm === "/" || norm === "/home" || norm === "/root" || norm.startsWith("/root/");
}

function validateAccountRecord(rec) {
  if (!isPlainObject(rec)) return [{ field: "", message: "Bản ghi tài khoản phải là object." }];
  const errors = [];
  const check = (ok, field, message) => { if (!ok) errors.push({ field, message }); };
  for (const k of Object.keys(rec)) check(FIELD_SET.has(k), k, "Trường lạ không thuộc lược đồ accounts.json.");
  check(typeof rec.account_id === "string" && ACCOUNT_ID_RE.test(rec.account_id), "account_id", "account_id không đúng khuôn.");
  check(typeof rec.provider === "string" && VENDORS.includes(rec.provider), "provider", "provider không hợp lệ.");
  const lp = labelProblem(rec.label);
  check(!lp, "label", lp?.message);
  check(typeof rec.distro === "string" && NAME_RE.test(rec.distro), "distro", "Tên distro không hợp lệ.");
  check(typeof rec.distro_identity === "string" && DISTRO_ID_RE.test(rec.distro_identity), "distro_identity", "distro_identity phải là SHA-256 64 hex.");
  check(typeof rec.origin === "string" && ORIGINS.includes(rec.origin), "origin", "origin không hợp lệ.");
  if (rec.origin === "legacy_seat") {
    check(rec.linux_user === SEAT_USER, "linux_user", "legacy_seat bắt buộc dùng seat.");
    check(Number.isInteger(rec.uid) && rec.uid > 0, "uid", "uid legacy_seat phải > 0.");
    check(rec.home_dir === "/home/seat", "home_dir", "home_dir legacy_seat phải là /home/seat.");
  } else if (rec.origin === "ao_managed") {
    check(typeof rec.linux_user === "string" && MANAGED_USER_RE.test(rec.linux_user), "linux_user", "linux_user phải khớp ^ao-a-[a-z0-9]{2,12}$.");
    check(Number.isInteger(rec.uid) && rec.uid >= MIN_MANAGED_UID, "uid", `uid ao_managed phải >= ${MIN_MANAGED_UID}.`);
    check(rec.home_dir === `/home/${rec.linux_user}` && !isSeatHomePath(rec.home_dir), "home_dir", "home_dir phải là /home/<linux_user>.");
  }
  check(Number.isInteger(rec.auth_epoch) && rec.auth_epoch >= 1, "auth_epoch", "auth_epoch phải >= 1.");
  check(typeof rec.auth_state === "string" && AUTH_STATES.includes(rec.auth_state), "auth_state", "auth_state không hợp lệ.");
  for (const f of ["auth_checked_at", "owner_attested_at"]) check(rec[f] === null || !Number.isNaN(parseIsoDateTime(rec[f])), f, `${f} sai ISO 8601.`);
  for (const f of ["overage_guard_checked_at", "terms_recheck_at"]) check(rec[f] === null || !Number.isNaN(parseIsoDate(rec[f])), f, `${f} sai YYYY-MM-DD.`);
  for (const f of ["enabled", "kill_switch"]) check(typeof rec[f] === "boolean", f, `${f} phải là boolean.`);
  return errors;
}

function legacyAccountId(distro, provider) {
  const slug = distro.slice("orch-".length);
  const direct = `seat-${provider}-${slug}`;
  if (direct.length <= 32 && ACCOUNT_ID_RE.test(direct)) return direct;
  const hash8 = createHash("sha256").update(`${distro}:${provider}`).digest("hex").slice(0, 8);
  return `seat-${provider.slice(0, 3)}-${slug.slice(0, 14).replace(/-+$/, "") || "d"}-${hash8}`;
}

// Chốt lớp 1 cấm xóa seat / UID hệ thống / /home/seat trước khi chạm DistroLock hay WSL.
function assertSafeDeleteRecord(record) {
  const forbid = (detail) => {
    throw accountError(409, "ACCOUNT_DELETE_FORBIDDEN", `Cấm xóa tài khoản hệ thống hoặc bản ghi không hợp lệ (${detail}); 0 lần gọi userdel.`);
  };
  if (!isPlainObject(record)) forbid("bản ghi rỗng");
  if (record.origin !== "ao_managed") forbid(`origin=${String(record.origin)}`);
  if (typeof record.linux_user !== "string" || RESERVED_USERS.has(record.linux_user) || !MANAGED_USER_RE.test(record.linux_user)) {
    forbid(`linux_user=${String(record.linux_user)}`);
  }
  if (!Number.isInteger(record.uid) || record.uid === 0 || record.uid < MIN_MANAGED_UID) forbid(`uid=${String(record.uid)}`);
  if (typeof record.home_dir !== "string" || record.home_dir.includes("..") || record.home_dir.includes("\0")
      || isSeatHomePath(record.home_dir) || record.home_dir !== `/home/${record.linux_user}`) {
    forbid(`home_dir=${String(record.home_dir)}`);
  }
}

const isNat = (v) => Number.isInteger(v) && v >= 0;

// Script Python thống nhất (inspect / create / delete / cleanup_partial) chạy qua /usr/bin/env -i /usr/bin/python3 -I -S (luôn shell=False).
// A1-08 + A2-05 + A2-08: ghi/kiểm dấu tạo tại /var/lib/ao-accounts/<user> (root:root 0600) kèm inode + thời điểm tạo home (statx),
// và nhật ký ý định <user>.creating trước useradd để đối soát user dở dang.
export const USER_OP_PY = String.raw`import ctypes, errno, json, os, re, stat, struct, subprocess, sys, time
op, user = (sys.argv[1:3] + ['', ''])[:2]
MARKER_DIR = '/var/lib/ao-accounts'
AID_RE = re.compile(r'^[a-z0-9][a-z0-9-]{1,31}$')
NONCE_RE = re.compile(r'^[0-9a-f]{16}$')
def run_cmd(argv): return subprocess.run(argv, capture_output=True, text=True, shell=False)
def valid_managed(u, n): return bool(re.fullmatch(r'ao-a-[a-z0-9]{2,12}', u) and re.fullmatch(r'[0-9]+', n) and int(n) >= 1001)
def emit_user(obj): print('AO_USER_JSON=' + json.dumps(obj, separators=(',', ':'))); print('AO_USER_END=1')
def read_passwd():
    rows = [(p[0], int(p[2]), p[5]) for raw in open('/etc/passwd', encoding='utf-8', errors='replace')
            for p in [raw.strip().split(':')] if len(p) >= 7 and not p[0].startswith('#') and p[2].isdigit()]
    one = lambda name: next((u for u in [[r[1] for r in rows if r[0] == name]] if len(u) == 1), [None])[0]
    return rows, one('seat'), one('wotest')
def getent_one(u):
    ent = run_cmd(['/usr/bin/getent', 'passwd', u])
    if ent.returncode == 2: return None
    lines = [l for l in ent.stdout.splitlines() if l.strip()] if ent.returncode == 0 else []
    cols = lines[0].split(':') if len(lines) == 1 else []
    if len(cols) < 7 or cols[0] != u or not cols[2].isdigit(): sys.exit(5)
    return int(cols[2]), cols[5]
def lstat_home(p):
    try: st = os.lstat(p)
    except FileNotFoundError: return False, False, False, None, None, None
    lnk = stat.S_ISLNK(st.st_mode)
    return True, stat.S_ISDIR(st.st_mode) and not lnk, lnk, os.path.realpath(p), st.st_uid, format(stat.S_IMODE(st.st_mode), '03o')
def norm_pos_dec(v):
    if type(v) is int and v > 0: return str(v)
    if isinstance(v, str) and re.fullmatch(r'[1-9][0-9]{0,24}', v): return v
    return None
def stat_home_birth(p):
    try:
        st = os.lstat(p)
        if stat.S_ISLNK(st.st_mode) or not stat.S_ISDIR(st.st_mode): return None
        nr = {'x86_64': 332, 'aarch64': 291}.get(os.uname().machine)
        if nr is None: return None
        libc = ctypes.CDLL(None, use_errno=True)
        buf = ctypes.create_string_buffer(256)
        rc = libc.syscall(ctypes.c_long(nr), ctypes.c_int(-100), ctypes.c_char_p(p.encode('utf-8')),
                          ctypes.c_int(0x100), ctypes.c_uint(0x900), buf)
        if rc != 0: return None
        mask = struct.unpack_from('<I', buf.raw, 0)[0]
        ino = struct.unpack_from('<Q', buf.raw, 32)[0]
        bsec, bnsec = struct.unpack_from('<qI', buf.raw, 80)
        if (mask & 0x900) != 0x900 or ino <= 0 or ino != st.st_ino or bsec <= 0 or bnsec >= 1000000000:
            return None
        return str(ino), str(bsec * 1000000000 + bnsec)
    except OSError:
        return None
def is_bad_home(p):
    _, d, l, r, _, _ = lstat_home(p)
    return l or not d or r != p or r == '/home/seat' or r.startswith('/home/seat/')
def count_procs(uid_val):
    n = 0
    for nm in os.listdir('/proc'):
        if nm.isdigit():
            try: n += int(os.stat('/proc/' + nm).st_uid == uid_val)
            except OSError: pass
    return n
def check_root_dir(p, mode=None):
    st = os.lstat(p)
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISDIR(st.st_mode) or os.path.realpath(p) != p: return False
    if st.st_uid != 0 or st.st_gid != 0: return False
    return mode is None or stat.S_IMODE(st.st_mode) == mode
def ensure_marker_dir(create=False):
    if not check_root_dir('/var') or not check_root_dir('/var/lib'): return 'invalid'
    if not os.path.lexists(MARKER_DIR):
        if not create: return 'missing'
        os.mkdir(MARKER_DIR, 0o700); os.chown(MARKER_DIR, 0, 0); os.chmod(MARKER_DIR, 0o700)
    return 'ok' if check_root_dir(MARKER_DIR, 0o700) else 'invalid'
def read_root_json(fp):
    dst = ensure_marker_dir(False)
    if dst != 'ok': return dst, None
    try: fd = os.open(fp, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
    except FileNotFoundError: return 'missing', None
    except OSError: return 'invalid', None
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_uid != 0 or st.st_gid != 0 or stat.S_IMODE(st.st_mode) != 0o600 or st.st_size > 4096:
            return 'invalid', None
        raw = os.read(fd, 4097)
    finally: os.close(fd)
    try: doc = json.loads(raw.decode('utf-8'))
    except Exception: return 'invalid', None
    return ('ok', doc) if isinstance(doc, dict) else ('invalid', None)
def write_root_json(fp, doc):
    if ensure_marker_dir(True) != 'ok': sys.exit(10)
    if os.path.lexists(fp): sys.exit(10)
    tmp = os.path.join(MARKER_DIR, '.' + os.path.basename(fp) + '.tmp-' + os.urandom(4).hex())
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
    try:
        os.fchown(fd, 0, 0); os.fchmod(fd, 0o600)
        os.write(fd, (json.dumps(doc, separators=(',', ':')) + '\n').encode('utf-8'))
        os.fsync(fd)
    except BaseException:
        os.close(fd)
        try: os.unlink(tmp)
        except OSError: pass
        raise
    os.close(fd)
    os.replace(tmp, fp)
def read_marker(u):
    st, doc = read_root_json(os.path.join(MARKER_DIR, u))
    if st != 'ok': return st, None, None, None, None
    aid, muid = doc.get('account_id'), doc.get('uid')
    if not isinstance(aid, str) or not AID_RE.fullmatch(aid) or type(muid) is not int or muid < 1001:
        return 'invalid', None, None, None, None
    has_ino, has_bt = ('home_ino' in doc), ('home_btime_ns' in doc)
    if not has_ino and not has_bt:
        return 'legacy', aid, muid, None, None
    if not (has_ino and has_bt):
        return 'invalid', None, None, None, None
    hino, hbt = norm_pos_dec(doc.get('home_ino')), norm_pos_dec(doc.get('home_btime_ns'))
    if hino is None or hbt is None:
        return 'invalid', None, None, None, None
    return 'ok', aid, muid, hino, hbt
def write_marker(u, aid, uid_val, hino, hbt):
    hino, hbt = str(hino), str(hbt)
    write_root_json(os.path.join(MARKER_DIR, u), {'account_id': aid, 'uid': uid_val, 'home_ino': hino, 'home_btime_ns': hbt})
    if read_marker(u) != ('ok', aid, uid_val, hino, hbt): sys.exit(10)
def creating_path(u): return os.path.join(MARKER_DIR, u + '.creating')
def read_creating(u):
    st, doc = read_root_json(creating_path(u))
    if st != 'ok': return st, None, None, None
    aid, cu, nc, bns = doc.get('account_id'), doc.get('user'), doc.get('nonce'), norm_pos_dec(doc.get('before_ns'))
    if (cu != u or not isinstance(aid, str) or not AID_RE.fullmatch(aid)
            or not isinstance(nc, str) or not NONCE_RE.fullmatch(nc) or bns is None):
        return 'invalid', None, None, None
    return 'ok', aid, nc, bns
def write_creating(u, aid, nc):
    bns = str(time.time_ns())
    write_root_json(creating_path(u), {'account_id': aid, 'user': u, 'nonce': nc, 'before_ns': bns})
    if read_creating(u) != ('ok', aid, nc, bns): sys.exit(10)
def sudo_check(u):
    idg = run_cmd(['/usr/bin/id', '-nG', u])
    if idg.returncode != 0: sys.exit(6)
    sre = re.compile(r'^[^#]*\b' + re.escape(u) + r'\b')
    spaths = ['/etc/sudoers'] + ([os.path.join('/etc/sudoers.d', nm) for nm in sorted(os.listdir('/etc/sudoers.d'))]
        if os.path.isdir('/etc/sudoers.d') and not os.path.islink('/etc/sudoers.d') else [])
    sh = sum(1 for fp in spaths if os.path.isfile(fp) and not os.path.islink(fp)
        and any(sre.search(ln) for ln in open(fp, encoding='utf-8', errors='replace')))
    sg = sum(1 for g in idg.stdout.split() if g in {'sudo', 'admin', 'wheel', 'root'})
    return sg, sh
def clean_tmp_owned(uid_val):
    def rm_owned(tp, owner):
        lst = os.lstat(tp)
        if lst.st_uid != owner: return
        if stat.S_ISDIR(lst.st_mode) and not stat.S_ISLNK(lst.st_mode):
            for ch in os.listdir(tp): rm_owned(os.path.join(tp, ch), owner)
            os.rmdir(tp)
        else: os.unlink(tp)
    if os.path.isdir('/tmp') and not os.path.islink('/tmp'):
        for nm in os.listdir('/tmp'):
            try: rm_owned(os.path.join('/tmp', nm), uid_val)
            except OSError: pass
if op == 'inspect':
    if user != 'seat' and not re.fullmatch(r'ao-a-[a-z0-9]{2,12}', user): sys.exit(2)
    rows, seat_uid, wotest_uid = read_passwd()
    hit = getent_one(user)
    extra = {}
    if user != 'seat':
        ms, maid, muid, mino, mbt = read_marker(user)
        cs, caid, cnc, cbns = read_creating(user)
        extra = {
            'marker_state': ms, 'marker_account_id': maid, 'marker_uid': muid,
            'marker_home_ino': mino, 'marker_home_btime_ns': mbt,
            'creating_state': cs, 'creating_account_id': caid, 'creating_nonce': cnc, 'creating_before_ns': cbns,
        }
    if hit is None:
        emit_user({'found': False, 'user': user, 'seat_uid': seat_uid, 'wotest_uid': wotest_uid, **extra})
        sys.exit(0)
    uid_val, home_val = hit
    sg, sh = sudo_check(user)
    hx, hdir, hlnk, hreal, huid, hmode = lstat_home(home_val)
    hb = stat_home_birth(home_val) if (hx and hdir and not hlnk) else None
    emit_user({'found': True, 'user': user, 'uid': uid_val, 'home_dir': home_val,
        'uid_count': sum(1 for _, u, _ in rows if u == uid_val), 'seat_uid': seat_uid, 'wotest_uid': wotest_uid,
        'sudo_groups': sg, 'sudoers_hits': sh, 'home_exists': hx, 'home_is_dir': hdir, 'home_is_symlink': hlnk,
        'home_realpath': hreal, 'home_uid': huid, 'home_mode': hmode,
        'home_ino': hb[0] if hb else None, 'home_btime_ns': hb[1] if hb else None,
        'proc_count': count_procs(uid_val), **extra})
elif op == 'create':
    min_uid_raw, aid, nonce = (sys.argv[3:6] + ['', '', ''])[:3]
    home_val = '/home/' + user
    if (not valid_managed(user, min_uid_raw) or not AID_RE.fullmatch(aid) or not NONCE_RE.fullmatch(nonce)
            or os.path.islink('/home') or not os.path.isdir('/home') or os.path.lexists(home_val)):
        sys.exit(2)
    if (ensure_marker_dir(False) == 'invalid' or os.path.lexists(os.path.join(MARKER_DIR, user))
            or os.path.lexists(creating_path(user))):
        sys.exit(10)
    if run_cmd(['/usr/bin/getent', 'passwd', user]).returncode != 2: sys.exit(5)
    write_creating(user, aid, nonce)
    if run_cmd(['/usr/sbin/useradd', '-m', '-d', home_val, '-s', '/bin/bash', '-U', '-K', 'UID_MIN=' + min_uid_raw, '-K', 'UMASK=077', user]).returncode != 0:
        sys.exit(6)
    if is_bad_home(home_val): sys.exit(7)
    os.chmod(home_val, 0o700)
    created = getent_one(user)
    rows, seat_uid, wotest_uid = read_passwd()
    if not created or created[1] != home_val or created[0] < 1001 or created[0] in (0, seat_uid) or (wotest_uid is not None and created[0] == wotest_uid):
        sys.exit(7)
    hb = stat_home_birth(home_val)
    if hb is None: sys.exit(7)
    write_marker(user, aid, created[0], hb[0], hb[1])
    try: os.unlink(creating_path(user))
    except FileNotFoundError: pass
    print('AO_USER_CREATED=1')
elif op == 'delete':
    uid_raw, home_val, aid = (sys.argv[3:6] + ['', '', ''])[:3]
    if (not valid_managed(user, uid_raw) or not AID_RE.fullmatch(aid) or home_val != '/home/' + user
            or home_val == '/home/seat' or home_val.startswith('/home/seat/')):
        sys.exit(2)
    uid_val = int(uid_raw)
    ms, maid, muid, mino, mbt = read_marker(user)
    if ms == 'missing': print('AO_USER_DELETE_ERR=MARKER_MISSING'); sys.exit(11)
    if ms == 'legacy': print('AO_USER_DELETE_ERR=MARKER_LEGACY'); sys.exit(14)
    if ms != 'ok': print('AO_USER_DELETE_ERR=MARKER_INVALID'); sys.exit(12)
    if maid != aid or muid != uid_val: print('AO_USER_DELETE_ERR=MARKER_MISMATCH'); sys.exit(13)
    rows, seat_uid, wotest_uid = read_passwd()
    if seat_uid is None or uid_val in (0, seat_uid) or (wotest_uid is not None and uid_val == wotest_uid) or sum(1 for _, u, _ in rows if u == uid_val) != 1:
        sys.exit(3)
    if getent_one(user) != (uid_val, home_val) or is_bad_home(home_val): sys.exit(5)
    hb = stat_home_birth(home_val)
    if hb is None or hb[0] != mino or hb[1] != mbt:
        print('AO_USER_DELETE_ERR=MARKER_HOME_MISMATCH'); sys.exit(15)
    if count_procs(uid_val) != 0 or run_cmd(['/usr/sbin/userdel', '-r', user]).returncode != 0: sys.exit(8)
    clean_tmp_owned(uid_val)
    mp = os.path.join(MARKER_DIR, user)
    for fp in (mp, creating_path(user)):
        try: os.unlink(fp)
        except FileNotFoundError: pass
    if run_cmd(['/usr/bin/getent', 'passwd', user]).returncode == 0 or os.path.lexists(home_val) or os.path.lexists(mp): sys.exit(9)
    print('AO_USER_DELETED=1')
elif op == 'cleanup_partial':
    aid, nonce = (sys.argv[3:5] + ['', ''])[:2]
    home_val = '/home/' + user
    if not re.fullmatch(r'ao-a-[a-z0-9]{2,12}', user) or not AID_RE.fullmatch(aid) or not NONCE_RE.fullmatch(nonce):
        sys.exit(2)
    if read_marker(user)[0] != 'missing':
        print('AO_USER_PARTIAL_ERR=HAS_MARKER'); sys.exit(11)
    cs, caid, cnc, cbns = read_creating(user)
    if cs != 'ok' or caid != aid or cnc != nonce:
        print('AO_USER_PARTIAL_ERR=PROOF_MISMATCH'); sys.exit(13)
    rows, seat_uid, wotest_uid = read_passwd()
    hit = getent_one(user)
    if hit is None:
        if os.path.lexists(home_val): sys.exit(5)
        try: os.unlink(creating_path(user))
        except FileNotFoundError: pass
        print('AO_USER_PARTIAL_CLEANED=1'); sys.exit(0)
    uid_val, got_home = hit
    if (seat_uid is None or uid_val < 1001 or uid_val in (0, seat_uid) or (wotest_uid is not None and uid_val == wotest_uid)
            or sum(1 for _, u, _ in rows if u == uid_val) != 1 or got_home != home_val or is_bad_home(home_val)):
        sys.exit(5)
    sg, sh = sudo_check(user)
    if sg != 0 or sh != 0 or count_procs(uid_val) != 0: sys.exit(5)
    hb = stat_home_birth(home_val)
    if hb is None or int(hb[1]) < int(cbns) - 5000000000:
        print('AO_USER_PARTIAL_ERR=PROOF_MISMATCH'); sys.exit(13)
    if run_cmd(['/usr/sbin/userdel', '-r', user]).returncode != 0: sys.exit(8)
    clean_tmp_owned(uid_val)
    try: os.unlink(creating_path(user))
    except FileNotFoundError: pass
    if run_cmd(['/usr/bin/getent', 'passwd', user]).returncode == 0 or os.path.lexists(home_val) or os.path.lexists(creating_path(user)):
        sys.exit(9)
    print('AO_USER_PARTIAL_CLEANED=1')
else: sys.exit(2)`;

const runUserOp = (run, distro, op, opArgs, timeoutMs = 15000) => run(
  ["-d", distro, "-u", "root", "--cd", "/", "-e", "/usr/bin/env", "-i", "/usr/bin/python3", "-I", "-S", "-c", USER_OP_PY, op, ...opArgs],
  { timeoutMs },
);

async function inspectDistroUser(run, distro, linuxUser) {
  if (typeof run !== "function") throw accountError(409, "ACCOUNT_IDENTITY_MISMATCH", "Thiếu hàm chạy lệnh trong distro.");
  const res = await runUserOp(run, distro, "inspect", [linuxUser]).catch(() => null);
  const lines = res?.code === 0 ? String(res.out ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : [];
  const jsonLines = lines.filter((l) => l.startsWith("AO_USER_JSON="));
  let p = null;
  if (jsonLines.length === 1 && lines.filter((l) => l === "AO_USER_END=1").length === 1) {
    try { p = JSON.parse(jsonLines[0].slice("AO_USER_JSON=".length)); } catch { p = null; }
  }
  const optPosInt = (v) => v === undefined || v === null || parsePosBigInt(v) !== null;
  const markerOk = isPlainObject(p) && (p.marker_state === undefined
    || (["ok", "legacy", "missing", "invalid"].includes(p.marker_state)
      && (p.marker_account_id === undefined || p.marker_account_id === null || typeof p.marker_account_id === "string")
      && (p.marker_uid === undefined || p.marker_uid === null || isNat(p.marker_uid))
      && optPosInt(p.marker_home_ino) && optPosInt(p.marker_home_btime_ns)));
  const creatingOk = isPlainObject(p) && (p.creating_state === undefined
    || (["ok", "missing", "invalid"].includes(p.creating_state)
      && (p.creating_account_id === undefined || p.creating_account_id === null || typeof p.creating_account_id === "string")
      && (p.creating_nonce === undefined || p.creating_nonce === null || typeof p.creating_nonce === "string")
      && optPosInt(p.creating_before_ns)));
  const ok = markerOk && creatingOk && typeof p.found === "boolean" && p.user === linuxUser
    && ["seat_uid", "wotest_uid"].every((k) => p[k] === null || (isNat(p[k]) && p[k] > 0))
    && (!p.found || (typeof p.home_dir === "string" && p.home_dir
      && ["uid", "uid_count", "sudo_groups", "sudoers_hits", "proc_count"].every((k) => isNat(p[k]))
      && ["home_exists", "home_is_dir", "home_is_symlink"].every((k) => typeof p[k] === "boolean")
      && optPosInt(p.home_ino) && optPosInt(p.home_btime_ns)));
  if (!ok) throw accountError(409, "ACCOUNT_IDENTITY_MISMATCH", "Kết quả kiểm tra user Linux không hợp lệ.");
  return p;
}

async function checkDistroIdentity(wsl, distro, expectedId = null, msg = "Định danh máy công ty không khớp sổ tài khoản.") {
  if (typeof wsl?.checkIdentity !== "function") throw accountError(409, "ACCOUNT_IDENTITY_MISMATCH", "Thiếu WslSeatManager.");
  const idCheck = await wsl.checkIdentity(distro).catch(() => null);
  if (!idCheck?.ok || !DISTRO_ID_RE.test(idCheck.identity ?? "") || (expectedId && idCheck.identity !== expectedId)) {
    throw accountError(409, "ACCOUNT_IDENTITY_MISMATCH", msg);
  }
  return idCheck.identity;
}

function getAccount(store, accountId) {
  if (!(store instanceof AccountStore)) throw accountError(400, "ACCOUNT_INVALID", "Thiếu AccountStore.");
  const cur = store.get(accountId);
  if (!cur) throw accountError(404, "ACCOUNT_NOT_FOUND", `Không tìm thấy tài khoản ${accountId}.`);
  return cur;
}

function requireDistroCtx({ store, wsl, run, lock, distro, provider, label, optionalLabel = false, notOwnedStatus = 404 }) {
  if (store !== undefined && !(store instanceof AccountStore)) throw accountError(400, "ACCOUNT_INVALID", "Thiếu AccountStore.");
  if (typeof lock?.run !== "function") throw accountError(409, "ACCOUNT_LOCK_REQUIRED", "Bắt buộc chạy trong DistroLock.");
  if (typeof wsl?.checkIdentity !== "function" || typeof wsl?.owns !== "function" || typeof run !== "function") {
    throw accountError(409, "ACCOUNT_IDENTITY_MISMATCH", "Thiếu WslSeatManager hoặc hàm chạy WSL.");
  }
  if (typeof distro !== "string" || !NAME_RE.test(distro) || !wsl.owns(distro)) {
    throw accountError(notOwnedStatus, notOwnedStatus === 404 ? "NOT_OWNED" : "ACCOUNT_IDENTITY_MISMATCH", "App không quản lý máy công ty này.");
  }
  if (provider !== undefined && (typeof provider !== "string" || !VENDORS.includes(provider))) {
    throw accountError(400, "ACCOUNT_INVALID", "Hãng tài khoản không hợp lệ.");
  }
  if (!optionalLabel || label !== undefined) {
    const lp = labelProblem(label);
    if (lp) throw accountError(400, lp.code, lp.message);
  }
}

const isRealHome = (info, dir) => info.home_exists && info.home_is_dir && !info.home_is_symlink
  && info.home_dir === dir && info.home_realpath === dir;

function isManagedInfoSafe(info, linuxUser, checkCreate = false) {
  const expectedHome = `/home/${linuxUser}`;
  if (!info.found || !Number.isInteger(info.uid) || info.uid < MIN_MANAGED_UID) return false;
  if (!Number.isInteger(info.seat_uid) || info.uid === info.seat_uid || (info.wotest_uid !== null && info.uid === info.wotest_uid)) return false;
  if (isSeatHomePath(info.home_dir) || isSeatHomePath(info.home_realpath) || !isRealHome(info, expectedHome)) return false;
  return !checkCreate || (info.uid_count === 1 && info.sudo_groups === 0 && info.sudoers_hits === 0
    && info.home_uid === info.uid && info.home_mode === "700");
}

async function verifyLiveAccount(account, wsl, run, managedForbidCode = "ACCOUNT_IDENTITY_MISMATCH") {
  const identity = await checkDistroIdentity(wsl, account.distro, account.distro_identity);
  const info = await inspectDistroUser(run, account.distro, account.linux_user);
  if (!info.found) throw accountError(409, "ACCOUNT_IDENTITY_MISMATCH", `Không tìm thấy user ${account.linux_user}.`);
  if (account.origin === "ao_managed" && !isManagedInfoSafe(info, account.linux_user)) {
    throw accountError(409, managedForbidCode, "UID hoặc home_dir trong distro trỏ tới user hệ thống/seat hoặc symlink.");
  }
  if (info.uid !== account.uid || info.uid_count !== 1 || info.uid === 0 || !isRealHome(info, account.home_dir)) {
    throw accountError(409, "ACCOUNT_IDENTITY_MISMATCH", "UID hoặc home_dir trong máy công ty không khớp sổ tài khoản.");
  }
  return { ok: true, distro_identity: identity, user: info };
}

export async function verifyAccountIdentity({ account, wsl, run = wsl?.run }) {
  const errs = validateAccountRecord(account);
  if (errs.length) throw accountError(409, "ACCOUNT_IDENTITY_MISMATCH", `Bản ghi tài khoản không hợp lệ: ${errs[0].message}`);
  return verifyLiveAccount(account, wsl, run);
}

// A1-07: xác minh distro_identity, UID và /home/seat trước khi gọi CLI trên các route cũ của tài khoản gốc.
export async function verifyLegacySeat({ distro, account = null, legacyAccounts = null, wsl, run = wsl?.run }) {
  if (account) return verifyAccountIdentity({ account, wsl, run });
  const identity = await checkDistroIdentity(wsl, distro);
  const info = await inspectDistroUser(run, distro, SEAT_USER);
  if (!info.found || !Number.isInteger(info.uid) || info.uid <= 0 || info.uid_count !== 1 || !isRealHome(info, "/home/seat")) {
    throw accountError(409, "ACCOUNT_IDENTITY_MISMATCH", "Không xác minh được user seat hợp lệ trong máy công ty.");
  }
  if (Array.isArray(legacyAccounts)) {
    for (const rec of legacyAccounts) {
      if (rec.distro_identity !== identity || rec.uid !== info.uid || rec.home_dir !== "/home/seat") {
        throw accountError(409, "ACCOUNT_IDENTITY_MISMATCH", "Định danh máy hoặc UID/home seat không khớp sổ tài khoản.");
      }
    }
  }
  return { ok: true, distro_identity: identity, user: info };
}

function validatePendingOp(op) {
  if (!isPlainObject(op)) return false;
  if (op.op !== "create" && op.op !== "delete") return false;
  if (typeof op.account_id !== "string" || !ACCOUNT_ID_RE.test(op.account_id)) return false;
  if (typeof op.provider !== "string" || !VENDORS.includes(op.provider)) return false;
  if (typeof op.distro !== "string" || !NAME_RE.test(op.distro)) return false;
  if (typeof op.distro_identity !== "string" || !DISTRO_ID_RE.test(op.distro_identity)) return false;
  if (typeof op.linux_user !== "string" || !MANAGED_USER_RE.test(op.linux_user)) return false;
  if (op.home_dir !== `/home/${op.linux_user}` || isSeatHomePath(op.home_dir)) return false;
  if (typeof op.started_at !== "string" || Number.isNaN(parseIsoDateTime(op.started_at))) return false;
  if (op.op === "create" && labelProblem(op.label)) return false;
  if (op.create_nonce !== undefined && (typeof op.create_nonce !== "string" || !CREATE_NONCE_RE.test(op.create_nonce))) return false;
  if (op.op === "delete" && (!Number.isInteger(op.uid) || op.uid < MIN_MANAGED_UID)) return false;
  return true;
}

function validateLegacyRevoked(item) {
  if (!isPlainObject(item)) return false;
  if (typeof item.distro !== "string" || !NAME_RE.test(item.distro)) return false;
  if (typeof item.provider !== "string" || !VENDORS.includes(item.provider)) return false;
  if (typeof item.revoked_at !== "string" || Number.isNaN(parseIsoDateTime(item.revoked_at))) return false;
  if (item.distro_identity !== undefined && item.distro_identity !== null
      && (typeof item.distro_identity !== "string" || !DISTRO_ID_RE.test(item.distro_identity))) return false;
  if (item.reason !== undefined && !LEGACY_REVOKE_REASONS.has(item.reason)) return false;
  return true;
}

function isLostDistroIdentity(idCheck, expectedIdentity) {
  if (idCheck?.ok === true) {
    return typeof idCheck.identity === "string" && DISTRO_ID_RE.test(idCheck.identity) && idCheck.identity !== expectedIdentity;
  }
  return Boolean(idCheck && idCheck.ok === false && ["missing", "replaced", "not_owned"].includes(idCheck.reason));
}

function checkHomeMarkerMatch(info, target) {
  if (info.marker_state === "missing") return { state: "missing" };
  if (info.marker_state === "legacy") return { state: "legacy" };
  if (info.marker_state === "invalid") return { state: "mismatch" };
  if (info.marker_state === "ok") {
    if (info.marker_account_id !== target.account_id || info.marker_uid !== target.uid) return { state: "mismatch" };
    const hasHomeFields = info.marker_home_ino !== undefined || info.marker_home_btime_ns !== undefined
      || info.home_ino !== undefined || info.home_btime_ns !== undefined;
    if (hasHomeFields) {
      const mIno = parsePosBigInt(info.marker_home_ino);
      const mBt = parsePosBigInt(info.marker_home_btime_ns);
      if (mIno === null || mBt === null) return { state: "legacy" };
      const hIno = parsePosBigInt(info.home_ino);
      const hBt = parsePosBigInt(info.home_btime_ns);
      if (hIno !== mIno || hBt !== mBt) return { state: "home_mismatch" };
    }
  }
  return { state: "ok" };
}

export class AccountStore {
  #records = [];
  #rejectedRaw = new Map();
  #pendingOps = [];
  #legacyRevoked = [];

  constructor(dataDir) {
    if (typeof dataDir !== "string" || !dataDir) throw accountError(400, "ACCOUNT_STORE_DIR", "Thiếu dataDir.");
    this.dataDir = dataDir;
    this.file = path.join(dataDir, ACCOUNTS_FILE);
    this.rejected = [];
    rejectedRawByStore.set(this, this.#rejectedRaw);
    this.#load();
  }

  #conflict(rec) {
    if (this.#records.some((r) => r.account_id === rec.account_id) || this.#rejectedRaw.has(rec.account_id)) {
      return { code: "ACCOUNT_EXISTS", field: "account_id", message: `Tài khoản ${rec.account_id} đã tồn tại.` };
    }
    const same = (fn) => this.#records.some((r) => sameDistro(r.distro, rec.distro) && fn(r));
    if (rec.origin === "ao_managed") {
      if (same((r) => r.linux_user === rec.linux_user)) return { code: "ACCOUNT_USER_EXISTS", field: "linux_user", message: `Trùng user ${rec.linux_user}.` };
      if (same((r) => r.uid === rec.uid)) return { code: "ACCOUNT_UID_EXISTS", field: "uid", message: `Trùng UID ${rec.uid}.` };
    } else if (rec.origin === "legacy_seat" && same((r) => r.origin === "legacy_seat" && r.provider === rec.provider)) {
      return { code: "ACCOUNT_EXISTS", field: "provider", message: `Trùng legacy_seat (${rec.distro}, ${rec.provider}).` };
    }
    return null;
  }

  #load() {
    const st = lstatSync(this.file, { throwIfNoEntry: false });
    if (!st) return;
    if (!st.isFile()) throw accountError(500, "ACCOUNTS_FILE_INVALID", "accounts.json phải là tệp thường.");
    let doc;
    try {
      doc = JSON.parse(readFileSync(this.file, "utf8"));
    } catch {
      throw accountError(500, "ACCOUNTS_FILE_CORRUPT", "accounts.json không phải JSON hợp lệ.");
    }
    if (!isPlainObject(doc) || doc.kind !== "orchestra-accounts" || doc.schema_version !== 1 || !Array.isArray(doc.accounts)) {
      throw accountError(500, "ACCOUNTS_FILE_SCHEMA", "accounts.json sai loại tệp hoặc phiên bản lược đồ.");
    }
    if (doc.pending_ops !== undefined) {
      if (!Array.isArray(doc.pending_ops)) throw accountError(500, "ACCOUNTS_FILE_SCHEMA", "pending_ops trong accounts.json phải là mảng.");
      for (const rawOp of doc.pending_ops) {
        if (validatePendingOp(rawOp)) this.#pendingOps.push({ ...rawOp, ...(rawOp.label ? { label: rawOp.label.trim() } : {}) });
      }
    }
    if (doc.legacy_revoked !== undefined) {
      if (!Array.isArray(doc.legacy_revoked)) throw accountError(500, "ACCOUNTS_FILE_SCHEMA", "legacy_revoked trong accounts.json phải là mảng.");
      for (const rawRev of doc.legacy_revoked) {
        if (!validateLegacyRevoked(rawRev)) continue;
        this.#legacyRevoked = this.#legacyRevoked
          .filter((r) => !(sameDistro(r.distro, rawRev.distro) && r.provider === rawRev.provider))
          .concat([{ ...rawRev }]);
      }
    }
    for (const raw of doc.accounts) {
      const errs = validateAccountRecord(raw);
      const dup = !errs.length ? this.#conflict(raw) : null;
      if (dup) errs.push({ field: dup.field, message: dup.message });
      if (errs.length) {
        this.rejected.push({ account_id: typeof raw?.account_id === "string" ? raw.account_id : "?", errors: errs });
        if (typeof raw?.account_id === "string" && !this.#rejectedRaw.has(raw.account_id)) this.#rejectedRaw.set(raw.account_id, raw);
      } else {
        this.#records.push({ ...raw, label: raw.label.trim() });
      }
    }
  }

  #save() {
    mkdirSync(this.dataDir, { recursive: true });
    const st = lstatSync(this.file, { throwIfNoEntry: false });
    if (st && !st.isFile()) throw accountError(500, "ACCOUNTS_FILE_INVALID", "Đích accounts.json không phải tệp thường.");
    const doc = {
      kind: "orchestra-accounts", schema_version: 1, accounts: this.#records,
      ...(this.#pendingOps.length ? { pending_ops: this.#pendingOps } : {}),
      ...(this.#legacyRevoked.length ? { legacy_revoked: this.#legacyRevoked } : {}),
    };
    const payload = JSON.stringify(doc, null, 2) + "\n";
    const tmp = `${this.file}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
    try {
      writeFileSync(tmp, payload, { encoding: "utf8", mode: 0o600 });
      if (process.platform !== "win32") chmodSync(tmp, 0o600);
      for (let attempt = 0; ; attempt++) {
        try {
          renameSync(tmp, this.file);
          break;
        } catch (err) {
          if (!RETRYABLE_RENAME.has(err?.code) || attempt >= 3) throw err;
          Atomics.wait(SLEEP_BUF, 0, 0, 50);
        }
      }
    } catch (error) {
      try { unlinkSync(tmp); } catch { /* bỏ qua lỗi dọn tệp tạm */ }
      throw error;
    }
  }

  list({ distro, provider, origin } = {}) {
    return this.#records
      .filter((r) => (!distro || sameDistro(r.distro, distro)) && (!provider || r.provider === provider) && (!origin || r.origin === origin))
      .map((r) => ({ ...r }));
  }

  get(accountId) {
    const hit = typeof accountId === "string" ? this.#records.find((r) => r.account_id === accountId) : null;
    return hit ? { ...hit } : null;
  }

  findLegacy(distro, provider) {
    return typeof distro === "string" && typeof provider === "string" ? (this.list({ distro, provider, origin: "legacy_seat" })[0] ?? null) : null;
  }

  add(record, { clearIntentId = null } = {}) {
    const errs = validateAccountRecord(record);
    if (errs.length) throw Object.assign(accountError(400, "ACCOUNT_INVALID", errs[0].message), { errors: errs });
    const clean = { ...record, label: record.label.trim() };
    const dup = this.#conflict(clean);
    if (dup) throw accountError(409, dup.code, dup.message);
    this.#records.push(clean);
    if (clearIntentId) {
      this.#pendingOps = this.#pendingOps.filter((p) => !(p.op === "create" && p.account_id === clearIntentId));
    }
    this.#save();
    return { ...clean };
  }

  // Tự ánh xạ mục legacy_seat cho (distro, provider) cũ; lặp lại là idempotent, lệch định danh/UID thì chặn 409.
  mapLegacySeat({ distro, provider, distro_identity, uid, label } = {}) {
    if (typeof distro_identity !== "string" || !DISTRO_ID_RE.test(distro_identity) || !Number.isInteger(uid) || uid <= 0) {
      throw accountError(409, "ACCOUNT_IDENTITY_MISMATCH", "Định danh distro hoặc UID seat không hợp lệ.");
    }
    const existing = this.findLegacy(distro, provider);
    if (existing) {
      if (existing.distro_identity !== distro_identity || existing.uid !== uid || existing.home_dir !== "/home/seat") {
        throw accountError(409, "ACCOUNT_IDENTITY_MISMATCH", "Mục legacy_seat hiện có lệch định danh máy hoặc UID seat.");
      }
      return existing;
    }
    const id = typeof distro === "string" && NAME_RE.test(distro) && VENDORS.includes(provider) ? legacyAccountId(distro, provider) : "";
    return this.add(newAccountRecord({
      account_id: id, provider, label: label ?? PROVIDER_LABELS[provider],
      distro, distro_identity, origin: "legacy_seat", linux_user: SEAT_USER, uid, home_dir: "/home/seat",
    }));
  }

  update(accountId, patch) {
    if (!isPlainObject(patch)) throw accountError(400, "ACCOUNT_INVALID", "Dữ liệu cập nhật phải là object.");
    const idx = this.#records.findIndex((r) => r.account_id === accountId);
    if (idx < 0) throw accountError(404, "ACCOUNT_NOT_FOUND", `Không tìm thấy tài khoản ${accountId}.`);
    const cur = this.#records[idx];
    for (const f of IMMUTABLE_FIELDS) {
      if (Object.hasOwn(patch, f) && patch[f] !== cur[f]) throw accountError(409, "ACCOUNT_IDENTITY_IMMUTABLE", `Không được sửa ${f}.`);
    }
    if (Object.hasOwn(patch, "auth_epoch") && (!Number.isInteger(patch.auth_epoch) || patch.auth_epoch < cur.auth_epoch)) {
      throw accountError(409, "ACCOUNT_AUTH_EPOCH_REGRESS", "auth_epoch chỉ được tăng đơn điệu.");
    }
    if ((patch.auth_state === "logged_out" || patch.auth_state === "reauth_pending")
        && !(Number.isInteger(patch.auth_epoch) && patch.auth_epoch > cur.auth_epoch
          && patch.owner_attested_at === null && patch.overage_guard_checked_at === null)) {
      throw accountError(409, "ACCOUNT_INVALIDATE_REQUIRED", "Chuyển logged_out/reauth_pending bắt buộc đi qua invalidateAuth.");
    }
    const next = { ...cur, ...patch };
    const errs = validateAccountRecord(next);
    if (errs.length) throw Object.assign(accountError(400, "ACCOUNT_INVALID", errs[0].message), { errors: errs });
    next.label = next.label.trim();
    this.#records[idx] = next;
    this.#save();
    return { ...next };
  }

  delete(accountId, { clearIntentId = null } = {}) {
    const idx = this.#records.findIndex((r) => r.account_id === accountId);
    if (idx < 0) return false;
    this.#records.splice(idx, 1);
    if (clearIntentId) {
      this.#pendingOps = this.#pendingOps.filter((p) => !(p.op === "delete" && p.account_id === clearIntentId));
    }
    this.#save();
    return true;
  }

  pendingOps({ distro } = {}) {
    return this.#pendingOps
      .filter((p) => !distro || sameDistro(p.distro, distro))
      .map((p) => ({ ...p }));
  }

  recordIntent(intent) {
    if (!validatePendingOp(intent)) throw accountError(400, "ACCOUNT_INTENT_INVALID", "Ý định thao tác tài khoản không hợp lệ.");
    const clean = { ...intent, ...(intent.label ? { label: intent.label.trim() } : {}) };
    this.#pendingOps = this.#pendingOps
      .filter((p) => !(p.op === clean.op && p.account_id === clean.account_id))
      .concat([clean]);
    this.#save();
    return { ...clean };
  }

  clearIntent(accountId, op = null) {
    const before = this.#pendingOps.length;
    this.#pendingOps = this.#pendingOps.filter((p) => !(p.account_id === accountId && (!op || p.op === op)));
    if (this.#pendingOps.length === before) return false;
    this.#save();
    return true;
  }

  // A2-04 + B2-01: chốt bền "đã đổi phiên, chưa xác nhận $0" theo (máy, hãng) của tài khoản gốc, sống qua unlink và khởi động lại.
  isLegacyRevoked(distro, provider) {
    if (typeof distro !== "string" || typeof provider !== "string") return false;
    return this.#legacyRevoked.some((r) => sameDistro(r.distro, distro) && r.provider === provider);
  }

  listLegacyRevoked({ distro } = {}) {
    return this.#legacyRevoked
      .filter((r) => !distro || sameDistro(r.distro, distro))
      .map((r) => ({ ...r }));
  }

  markLegacyRevoked(distro, provider, { distroIdentity = null, reason = "reauth_pending", now = () => new Date() } = {}) {
    if (typeof distro !== "string" || !NAME_RE.test(distro) || !VENDORS.includes(provider)) {
      throw accountError(400, "ACCOUNT_INVALID", "Thiếu tên máy hoặc hãng hợp lệ để đặt chốt tài khoản gốc.");
    }
    const entry = {
      distro, provider, revoked_at: now().toISOString(),
      ...(typeof distroIdentity === "string" && DISTRO_ID_RE.test(distroIdentity) ? { distro_identity: distroIdentity } : {}),
      reason: LEGACY_REVOKE_REASONS.has(reason) ? reason : "reauth_pending",
    };
    this.#legacyRevoked = this.#legacyRevoked
      .filter((r) => !(sameDistro(r.distro, distro) && r.provider === provider))
      .concat([entry]);
    this.#save();
    return { ...entry };
  }

  clearLegacyRevoked(distro, provider) {
    if (typeof distro !== "string" || typeof provider !== "string") return false;
    const before = this.#legacyRevoked.length;
    this.#legacyRevoked = this.#legacyRevoked.filter((r) => !(sameDistro(r.distro, distro) && r.provider === provider));
    if (this.#legacyRevoked.length === before) return false;
    this.#save();
    return true;
  }

  // A1-13: dọn đúng bản ghi và ý định thuộc định danh distro đã được WSL xác nhận gỡ.
  purgeDistro(distro, distroIdentity) {
    if (typeof distro !== "string" || !NAME_RE.test(distro) || typeof distroIdentity !== "string" || !DISTRO_ID_RE.test(distroIdentity)) {
      throw accountError(400, "ACCOUNT_PURGE_INVALID", "Thiếu tên máy hoặc định danh distro hợp lệ để dọn tài khoản.");
    }
    const match = (item) => sameDistro(item.distro, distro) && item.distro_identity === distroIdentity;
    const matchRev = (item) => sameDistro(item.distro, distro) && (!item.distro_identity || item.distro_identity === distroIdentity);
    const removed = this.#records.filter(match).map((r) => ({ ...r }));
    const nextRecords = this.#records.filter((r) => !match(r));
    const nextOps = this.#pendingOps.filter((p) => !match(p));
    const nextRev = this.#legacyRevoked.filter((r) => !matchRev(r));
    if (removed.length || nextOps.length !== this.#pendingOps.length || nextRev.length !== this.#legacyRevoked.length) {
      this.#records = nextRecords;
      this.#pendingOps = nextOps;
      this.#legacyRevoked = nextRev;
      this.#save();
    }
    return removed;
  }

  setAuthState(accountId, state, { local = null, expectedEpoch, onInvalidateCache = null, now = () => new Date() } = {}) {
    const cur = getAccount(this, accountId);
    if (expectedEpoch !== undefined && cur.auth_epoch !== expectedEpoch) {
      throw accountError(409, "ACCOUNT_AUTH_EPOCH_MISMATCH", "auth_epoch đã đổi trước khi cập nhật trạng thái đăng nhập.");
    }
    if (state === "logged_out" || state === "reauth_pending") {
      return invalidateAuth({ store: this, local, accountId, nextState: state, onInvalidateCache, now });
    }
    return this.update(accountId, { auth_state: state, auth_checked_at: state === "logged_in" ? now().toISOString() : null });
  }
}

export async function ensureLegacySeatAccount({ store, wsl, run = wsl?.run, lock, distro, provider, label }) {
  requireDistroCtx({ store, wsl, run, lock, distro, provider, label, optionalLabel: true });
  return lock.run(distro, async () => {
    const identity = await checkDistroIdentity(wsl, distro, null, "Không xác minh được định danh máy công ty.");
    const info = await inspectDistroUser(run, distro, SEAT_USER);
    if (!info.found || !Number.isInteger(info.uid) || info.uid <= 0 || info.uid_count !== 1 || !isRealHome(info, "/home/seat")) {
      throw accountError(409, "ACCOUNT_IDENTITY_MISMATCH", "Không xác minh được user seat hợp lệ trong máy công ty.");
    }
    return store.mapLegacySeat({ distro, provider, distro_identity: identity, uid: info.uid, label });
  });
}

export async function createManagedAccount({
  store, wsl, run = wsl?.run, lock, distro, provider, label, accountId = null, linuxUser = null, now = () => new Date(),
}) {
  requireDistroCtx({ store, wsl, run, lock, distro, provider, label });
  const finalId = accountId ?? `acc-${provider.slice(0, 3)}-${randomBytes(4).toString("hex")}`;
  if (typeof finalId !== "string" || !ACCOUNT_ID_RE.test(finalId)) throw accountError(400, "ACCOUNT_INVALID", "account_id không đúng khuôn.");
  const finalUser = linuxUser ?? `ao-a-${randomBytes(4).toString("hex")}`;
  if (typeof finalUser !== "string" || RESERVED_USERS.has(finalUser) || !MANAGED_USER_RE.test(finalUser)) {
    throw accountError(400, "ACCOUNT_USER_INVALID", "linux_user bổ sung phải có dạng ao-a-<2..12 chữ số/thường>.");
  }
  return lock.run(distro, async () => {
    if (store.get(finalId) || rejectedRawByStore.get(store)?.has(finalId)) throw accountError(409, "ACCOUNT_EXISTS", `Tài khoản ${finalId} đã tồn tại.`);
    if (store.list({ distro }).some((r) => r.linux_user === finalUser)) throw accountError(409, "ACCOUNT_USER_EXISTS", `User ${finalUser} đã tồn tại.`);
    const id1 = await checkDistroIdentity(wsl, distro, null, "Định danh máy công ty không hợp lệ trước khi tạo tài khoản.");
    // A1-10: thiếu hoặc lệch bản CLI dùng chung (/opt/ao-cli) thì không tạo user, báo cần cập nhật cấu hình máy.
    if (typeof wsl?.checkSharedClis === "function") {
      const shared = await wsl.checkSharedClis(distro, { provider }).catch(() => ({ ok: false, clis: [] }));
      if (!shared?.ok) {
        const why = shared?.clis?.find((c) => !c.ok)?.reason ?? "missing_shared";
        const code = why === "version_mismatch" ? "SHARED_CLI_MISMATCH" : "SHARED_CLI_MISSING";
        throw accountError(409, code,
          `Chưa có CLI dùng chung (/opt/ao-cli) khớp phiên bản cho ${provider}. Bấm "Cập nhật cấu hình máy" rồi thử lại.`);
      }
    }
    // A1-13 + A2-08: ghi ý định kèm create_nonce trước useradd để đối soát và dọn user dở dang nếu dừng giữa chừng.
    const createNonce = randomBytes(8).toString("hex");
    store.recordIntent({
      op: "create", account_id: finalId, provider, label: label.trim(), distro,
      distro_identity: id1, linux_user: finalUser, home_dir: `/home/${finalUser}`,
      create_nonce: createNonce, started_at: now().toISOString(),
    });
    const res = await runUserOp(run, distro, "create", [finalUser, String(MIN_MANAGED_UID), finalId, createNonce], 30000).catch(() => null);
    if (!res || res.code !== 0 || !/^AO_USER_CREATED=1$/m.test(String(res.out ?? ""))) {
      const checkAfter = await inspectDistroUser(run, distro, finalUser).catch(() => null);
      if (checkAfter && !checkAfter.found) {
        await runUserOp(run, distro, "cleanup_partial", [finalUser, finalId, createNonce], 15000).catch(() => null);
        store.clearIntent(finalId, "create");
      }
      throw accountError(409, "ACCOUNT_CREATE_FAILED", `Không tạo được user ${finalUser} trong máy công ty.`);
    }
    const info = await inspectDistroUser(run, distro, finalUser);
    if (!isManagedInfoSafe(info, finalUser, true)) {
      throw accountError(409, "ACCOUNT_VERIFY_FAILED", `User ${finalUser} mới tạo không đạt kiểm tra UID/sudo/home 0700; chưa lưu sổ.`);
    }
    await checkDistroIdentity(wsl, distro, id1, "Định danh máy công ty đổi trong lúc tạo tài khoản; chưa lưu sổ.");
    return store.add(newAccountRecord({
      account_id: finalId, provider, label: label.trim(), distro, distro_identity: id1,
      origin: "ao_managed", linux_user: finalUser, uid: info.uid, home_dir: `/home/${finalUser}`,
    }), { clearIntentId: finalId });
  });
}

// Vô hiệu tức thì xác nhận $0, chủ sở hữu và cache hạn mức; ghi đĩa trước khi gọi callback/CLI.
export function invalidateAuth({ store, local = null, accountId, nextState = "reauth_pending", onInvalidateCache = null, now = () => new Date() }) {
  if (nextState !== "reauth_pending" && nextState !== "logged_out") throw accountError(400, "ACCOUNT_INVALID", "nextState không hợp lệ.");
  const cur = getAccount(store, accountId);
  if (cur.origin === "legacy_seat") {
    store.markLegacyRevoked(cur.distro, cur.provider, { distroIdentity: cur.distro_identity, reason: nextState, now });
  }
  const updated = store.update(accountId, {
    auth_epoch: cur.auth_epoch + 1,
    auth_state: nextState,
    auth_checked_at: nextState === "logged_out" ? now().toISOString() : null,
    owner_attested_at: null,
    overage_guard_checked_at: null,
  });
  local?.removeAccountAttest?.(accountId);
  onInvalidateCache?.({ account_id: updated.account_id, distro: updated.distro, provider: updated.provider, auth_epoch: updated.auth_epoch });
  return updated;
}

export function attestAccount({
  store, local, accountId, identity, overageGuardCheckedAt, termsRecheckAt, expectedEpoch, now = () => new Date(),
}) {
  if (typeof local?.setAccountAttest !== "function") throw accountError(409, "ACCOUNT_ATTEST_UNAVAILABLE", "Thiếu LocalConfirm.");
  if (!isPlainObject(identity) || !okText(identity.machine) || !okText(identity.user)) {
    throw accountError(409, "ATTEST_IDENTITY_MISSING", "Thiếu thông tin máy và tài khoản Windows.");
  }
  const cur = getAccount(store, accountId);
  if (expectedEpoch !== undefined && cur.auth_epoch !== expectedEpoch) throw accountError(409, "ACCOUNT_AUTH_EPOCH_MISMATCH", "auth_epoch đã thay đổi.");
  if (cur.auth_state !== "logged_in") throw accountError(409, "AUTH_NOT_LOGGED_IN", "Chỉ xác nhận $0 sau khi đạt logged_in.");
  const nowDate = now();
  if (!(nowDate instanceof Date) || Number.isNaN(nowDate.getTime())) throw accountError(400, "NOW_INVALID", "Thời điểm xác nhận không hợp lệ.");
  const today = nowDate.toISOString().slice(0, 10);
  const overageDate = overageGuardCheckedAt ?? today;
  const termsDate = termsRecheckAt ?? new Date(parseIsoDate(today) + RECHECK_DAYS * 86400000).toISOString().slice(0, 10);
  const rc = checkRecheck({
    contract_tier: "consumer", connection_type: "pty_cli", provider: cur.provider,
    overage_guard_checked_at: overageDate, terms_recheck_at: termsDate,
  }, nowDate);
  if (rc.reasons.length) throw accountError(400, rc.reasons[0].code, rc.reasons[0].message);
  const attestedAt = nowDate.toISOString();
  const patch = { owner_attested_at: attestedAt, overage_guard_checked_at: overageDate, terms_recheck_at: termsDate };
  const updated = store.update(accountId, patch);
  const attestRecord = local.setAccountAttest(accountId, {
    account_id: updated.account_id, distro_identity: updated.distro_identity, uid: updated.uid,
    provider: updated.provider, auth_epoch: updated.auth_epoch, ...patch,
    machine: identity.machine, user: identity.user, confirmed_at: attestedAt,
  });
  if (updated.origin === "legacy_seat") store.clearLegacyRevoked(updated.distro, updated.provider);
  return { account: updated, attest: attestRecord };
}

function finalizeRemoval(store, local, target, callback, clearIntentId = null) {
  store.delete(target.account_id, clearIntentId ? { clearIntentId } : undefined);
  local?.removeAccountAttest?.(target.account_id);
  callback?.({ account_id: target.account_id, distro: target.distro, provider: target.provider, origin: target.origin });
}

export function unlinkLegacyAccount({ store, local = null, accountId, onUnlinked = null }) {
  const target = getAccount(store, accountId);
  if (target.origin !== "legacy_seat") throw accountError(409, "ACCOUNT_NOT_LEGACY", "Chỉ bỏ liên kết được mục legacy_seat.");
  if (target.auth_epoch > 1 && target.owner_attested_at === null) {
    store.markLegacyRevoked(target.distro, target.provider, { distroIdentity: target.distro_identity, reason: "reauth_pending" });
  }
  finalizeRemoval(store, local, target, onUnlinked);
  return { unlinked: accountId, origin: "legacy_seat" };
}

// A2-05 + A2-08: bỏ liên kết bản ghi tài khoản phụ (không gọi userdel, không đụng user/home Linux) khi dấu cũ thiếu thông tin home,
// dấu thiếu/lệch, user không còn, hoặc máy công ty gốc đã mất định danh.
export async function unlinkManagedAccount({
  store, local = null, wsl, run = wsl?.run, lock, accountId, activeSessions, onUnlinked = null,
}) {
  const target = getAccount(store, accountId);
  if (target.origin !== "ao_managed") throw accountError(409, "ACCOUNT_NOT_MANAGED", "Chỉ dùng cho tài khoản phụ do app quản lý.");
  if (typeof lock?.run !== "function") throw accountError(409, "ACCOUNT_LOCK_REQUIRED", "Bắt buộc chạy trong DistroLock.");
  return lock.run(target.distro, async () => {
    const cur = getAccount(store, accountId);
    if (await hasBusySessions(activeSessions, cur)) {
      throw accountError(409, "ACCOUNT_BUSY", `Tài khoản ${accountId} đang có phiên hoạt động; dừng hết phiên trước khi bỏ liên kết.`);
    }
    const ownership = typeof wsl?.ownership === "function"
      ? wsl.ownership(cur.distro)
      : (wsl?.owns?.(cur.distro) ? "owned" : "not_owned");
    if (ownership === "unknown") {
      throw accountError(409, "DISTRO_IDENTITY_UNVERIFIED", "Không đọc được danh sách máy công ty; chưa thể bỏ liên kết.");
    }
    if (ownership === "not_owned") {
      finalizeRemoval(store, local, cur, onUnlinked);
      return { unlinked: accountId, origin: "ao_managed", reason: "distro_not_owned" };
    }
    const idCheck = typeof wsl?.checkIdentity === "function"
      ? await wsl.checkIdentity(cur.distro).catch(() => null)
      : null;
    if (isLostDistroIdentity(idCheck, cur.distro_identity)) {
      finalizeRemoval(store, local, cur, onUnlinked);
      return { unlinked: accountId, origin: "ao_managed", reason: "distro_identity_lost" };
    }
    if (!idCheck?.ok || idCheck.identity !== cur.distro_identity) {
      throw accountError(409, "DISTRO_IDENTITY_UNVERIFIED", "Chưa xác minh được định danh máy công ty; chưa thể bỏ liên kết.");
    }
    const info = await inspectDistroUser(run, cur.distro, cur.linux_user);
    if (!info.found) {
      finalizeRemoval(store, local, cur, onUnlinked);
      return { unlinked: accountId, origin: "ao_managed", reason: "user_missing" };
    }
    const mk = checkHomeMarkerMatch(info, cur);
    if (mk.state !== "ok" || info.uid !== cur.uid || !isRealHome(info, cur.home_dir)) {
      finalizeRemoval(store, local, cur, onUnlinked);
      return { unlinked: accountId, origin: "ao_managed", reason: mk.state !== "ok" ? `marker_${mk.state}` : "user_mismatch" };
    }
    throw accountError(409, "ACCOUNT_NOT_LEGACY",
      "Tài khoản phụ này vẫn hợp lệ trên máy công ty; hãy dùng thao tác Xóa tài khoản thay vì chỉ bỏ liên kết.");
  });
}

async function hasBusySessions(activeSessions, target) {
  if (typeof activeSessions !== "function") {
    throw accountError(409, "ACCOUNT_SESSIONS_UNCHECKED", "Thiếu kiểm tra phiên đang chạy trước khi xóa tài khoản.");
  }
  let res;
  try { res = await activeSessions({ ...target }); } catch {
    throw accountError(409, "ACCOUNT_BUSY", "Không kiểm tra được phiên đang chạy; từ chối xóa tài khoản.");
  }
  if (!Array.isArray(res)) return true;
  return res.some((item) => {
    if (!isPlainObject(item) || !("account_id" in item || "uid" in item || "linux_user" in item)) return true;
    return item.account_id === target.account_id
      || ((!item.distro || sameDistro(item.distro, target.distro)) && (item.uid === target.uid || item.linux_user === target.linux_user));
  });
}

// Xóa tài khoản ao_managed (ao-a-*); chặn cứng 409 ACCOUNT_DELETE_FORBIDDEN cho seat/legacy_seat/UID hệ thống/home thuộc /home/seat.
export async function removeAccount({
  store, local = null, wsl, run = wsl?.run, lock, accountId, activeSessions, onRemoved = null, now = () => new Date(),
}) {
  if (!(store instanceof AccountStore)) throw accountError(400, "ACCOUNT_INVALID", "Thiếu AccountStore.");
  const initial = store.get(accountId);
  if (!initial) {
    const rawRejected = rejectedRawByStore.get(store)?.get(accountId);
    if (rawRejected) assertSafeDeleteRecord(rawRejected);
    throw accountError(404, "ACCOUNT_NOT_FOUND", `Không tìm thấy tài khoản ${accountId}.`);
  }
  assertSafeDeleteRecord(initial);
  requireDistroCtx({ wsl, run, lock, distro: initial.distro, optionalLabel: true, notOwnedStatus: 409 });

  return lock.run(initial.distro, async () => {
    const target = getAccount(store, accountId);
    if (await hasBusySessions(activeSessions, target)) {
      throw accountError(409, "ACCOUNT_BUSY", `Tài khoản ${accountId} đang có phiên hoạt động; dừng hết phiên trước khi xóa.`);
    }
    const { user: info } = await verifyLiveAccount(target, wsl, run, "ACCOUNT_DELETE_FORBIDDEN");
    // A1-08 + A2-05: kiểm dấu tạo của root kèm inode và thời điểm tạo thư mục home; thiếu/cũ/lệch thì từ chối, 0 lần gọi userdel.
    const mk = checkHomeMarkerMatch(info, target);
    if (mk.state === "missing") {
      throw accountError(409, "ACCOUNT_MARKER_MISSING",
        `Bản ghi cũ không có dấu tạo tại ${ACCOUNT_MARKER_DIR}/${target.linux_user}; không tự xóa user Linux (0 lần gọi userdel).`);
    }
    if (mk.state === "legacy") {
      throw accountError(409, "ACCOUNT_MARKER_LEGACY",
        `Dấu tạo cũ tại ${ACCOUNT_MARKER_DIR}/${target.linux_user} thiếu thông tin thư mục home nên không xóa home (0 lần gọi userdel); `
        + "bạn chỉ có thể bỏ liên kết bản ghi khỏi app.");
    }
    if (mk.state !== "ok") {
      throw accountError(409, "ACCOUNT_MARKER_MISMATCH",
        `Dấu tạo tại ${ACCOUNT_MARKER_DIR}/${target.linux_user} không khớp (tài khoản, UID hoặc thư mục home đã đổi); 0 lần gọi userdel.`);
    }
    if (info.proc_count !== 0) {
      throw accountError(409, "ACCOUNT_PROCESSES_RUNNING", `Còn ${info.proc_count} tiến trình đang chạy dưới UID ${info.uid}; 0 lần gọi userdel.`);
    }
    await checkDistroIdentity(wsl, target.distro, target.distro_identity, "Định danh máy công ty thay đổi; 0 lần gọi userdel.");
    // A1-13: ghi ý định xóa trước userdel để đối soát khi mở lại app nếu dừng giữa chừng.
    store.recordIntent({
      op: "delete", account_id: target.account_id, provider: target.provider, distro: target.distro,
      distro_identity: target.distro_identity, linux_user: target.linux_user, uid: target.uid,
      home_dir: target.home_dir, started_at: now().toISOString(),
    });
    const delRes = await runUserOp(
      run, target.distro, "delete", [target.linux_user, String(target.uid), target.home_dir, target.account_id], 30000,
    ).catch(() => null);
    const delOut = String(delRes?.out ?? "");
    if (delRes?.code === 11 || /^AO_USER_DELETE_ERR=MARKER_MISSING$/m.test(delOut)) {
      store.clearIntent(target.account_id, "delete");
      throw accountError(409, "ACCOUNT_MARKER_MISSING",
        `Bản ghi cũ không có dấu tạo tại ${ACCOUNT_MARKER_DIR}/${target.linux_user}; không tự xóa user Linux (0 lần gọi userdel).`);
    }
    if (delRes?.code === 14 || /^AO_USER_DELETE_ERR=MARKER_LEGACY$/m.test(delOut)) {
      store.clearIntent(target.account_id, "delete");
      throw accountError(409, "ACCOUNT_MARKER_LEGACY",
        `Dấu tạo cũ tại ${ACCOUNT_MARKER_DIR}/${target.linux_user} thiếu thông tin thư mục home nên không xóa home (0 lần gọi userdel); `
        + "bạn chỉ có thể bỏ liên kết bản ghi khỏi app.");
    }
    if (delRes?.code === 12 || delRes?.code === 13 || delRes?.code === 15
        || /^AO_USER_DELETE_ERR=MARKER_(?:INVALID|MISMATCH|HOME_MISMATCH)$/m.test(delOut)) {
      store.clearIntent(target.account_id, "delete");
      throw accountError(409, "ACCOUNT_MARKER_MISMATCH",
        `Dấu tạo tại ${ACCOUNT_MARKER_DIR}/${target.linux_user} không khớp (tài khoản, UID hoặc thư mục home đã đổi); 0 lần gọi userdel.`);
    }
    if (!delRes || delRes.code !== 0 || !/^AO_USER_DELETED=1$/m.test(delOut)) {
      throw accountError(500, "ACCOUNT_DELETE_FAILED", `Xóa user ${target.linux_user} thất bại; giữ lại bản ghi để Owner kiểm tra.`);
    }
    finalizeRemoval(store, local, target, onRemoved, target.account_id);
    return { removed: target.account_id, linux_user: target.linux_user, origin: "ao_managed" };
  });
}

// A1-13: đối soát các ý định useradd/userdel đang dở khi mở lại app.
export async function reconcileAccountIntents({
  store, local = null, wsl, run = wsl?.run, lock, onRemoved = null, log = () => {},
}) {
  if (!(store instanceof AccountStore) || typeof lock?.run !== "function") return [];
  const actions = [];
  for (const intent of store.pendingOps()) {
    const ownership = typeof wsl?.ownership === "function"
      ? wsl.ownership(intent.distro)
      : (wsl?.owns?.(intent.distro) ? "owned" : "not_owned");
    if (ownership === "unknown") {
      actions.push({ op: intent.op, account_id: intent.account_id, action: "skipped_unknown" });
      continue;
    }
    if (ownership === "not_owned") {
      if (intent.op === "delete") {
        const cur = store.get(intent.account_id);
        if (cur && cur.distro_identity === intent.distro_identity) {
          finalizeRemoval(store, local, cur, onRemoved, intent.account_id);
        } else {
          store.clearIntent(intent.account_id, "delete");
        }
      } else {
        store.clearIntent(intent.account_id, "create");
      }
      actions.push({ op: intent.op, account_id: intent.account_id, action: "cleared_unowned" });
      continue;
    }
    await lock.run(intent.distro, async () => {
      const idCheck = await wsl.checkIdentity(intent.distro).catch(() => null);
      if (!idCheck?.ok || idCheck.identity !== intent.distro_identity) {
        // A2-08: xác minh máy mang định danh cũ đã bị gỡ/thay thế -> dọn metadata cũ mà không đụng user trên máy thay thế.
        if (isLostDistroIdentity(idCheck, intent.distro_identity)) {
          if (intent.op === "delete") {
            const cur = store.get(intent.account_id);
            if (cur && cur.distro_identity === intent.distro_identity) finalizeRemoval(store, local, cur, onRemoved, intent.account_id);
            else store.clearIntent(intent.account_id, "delete");
          } else {
            store.clearIntent(intent.account_id, "create");
          }
          log({ level: "warn", msg: `Khoi dong: may ${intent.distro} da doi dinh danh; don y dinh cu ${intent.account_id}, khong dung user tren may moi` });
          actions.push({ op: intent.op, account_id: intent.account_id, action: "cleared_lost_identity" });
          return;
        }
        log({ level: "warn", msg: `Khoi dong: bo qua doi soat tai khoan ${intent.account_id} do lech dinh danh may ${intent.distro}` });
        actions.push({ op: intent.op, account_id: intent.account_id, action: "skipped_identity" });
        return;
      }
      const info = await inspectDistroUser(run, intent.distro, intent.linux_user).catch(() => null);
      if (!info) {
        actions.push({ op: intent.op, account_id: intent.account_id, action: "skipped_inspect" });
        return;
      }
      if (intent.op === "create") {
        if (store.get(intent.account_id)) {
          store.clearIntent(intent.account_id, "create");
          actions.push({ op: "create", account_id: intent.account_id, action: "cleared_existing" });
          return;
        }
        if (!info.found) {
          if (intent.create_nonce && info.creating_state === "ok"
              && info.creating_account_id === intent.account_id && info.creating_nonce === intent.create_nonce) {
            await runUserOp(run, intent.distro, "cleanup_partial", [intent.linux_user, intent.account_id, intent.create_nonce], 15000).catch(() => null);
          }
          store.clearIntent(intent.account_id, "create");
          actions.push({ op: "create", account_id: intent.account_id, action: "cleared_not_created" });
          return;
        }
        const hIno = parsePosBigInt(info.home_ino);
        const hBt = parsePosBigInt(info.home_btime_ns);
        const homeMatch = info.marker_home_ino === undefined || info.home_ino === undefined
          || (hIno !== null && hIno === parsePosBigInt(info.marker_home_ino)
            && hBt !== null && hBt === parsePosBigInt(info.marker_home_btime_ns));
        const markerMatches = info.marker_state === "ok"
          && info.marker_account_id === intent.account_id && info.marker_uid === info.uid && homeMatch;
        if (isManagedInfoSafe(info, intent.linux_user, true) && markerMatches) {
          store.add(newAccountRecord({
            account_id: intent.account_id, provider: intent.provider, label: intent.label, distro: intent.distro,
            distro_identity: intent.distro_identity, origin: "ao_managed", linux_user: intent.linux_user,
            uid: info.uid, home_dir: intent.home_dir,
          }), { clearIntentId: intent.account_id });
          log({ level: "warn", msg: `Khoi dong: da dong bo tai khoan ${intent.account_id} (${intent.linux_user}) tao do vao so` });
          actions.push({ op: "create", account_id: intent.account_id, action: "adopted" });
          return;
        }
        // A2-08: chỉ xóa user dở dang khi chứng minh được thuộc đúng lần tạo này (nhật ký .creating trùng nonce + thời điểm tạo home khớp).
        const cBt = parsePosBigInt(info.creating_before_ns);
        const birthOk = hBt !== null && cBt !== null && hBt >= cBt - 5_000_000_000n;
        const provenPartial = Boolean(intent.create_nonce) && info.marker_state === "missing"
          && info.creating_state === "ok" && info.creating_account_id === intent.account_id
          && info.creating_nonce === intent.create_nonce && birthOk
          && isManagedInfoSafe(info, intent.linux_user, false)
          && info.uid_count === 1 && info.sudo_groups === 0 && info.sudoers_hits === 0 && info.proc_count === 0;
        if (provenPartial) {
          const cleanRes = await runUserOp(
            run, intent.distro, "cleanup_partial", [intent.linux_user, intent.account_id, intent.create_nonce], 30000,
          ).catch(() => null);
          if (cleanRes?.code === 0 && /^AO_USER_PARTIAL_CLEANED=1$/m.test(String(cleanRes.out ?? ""))) {
            store.clearIntent(intent.account_id, "create");
            log({ level: "warn", msg: `Khoi dong: da don user tao do ${intent.linux_user} cua lan tao ${intent.account_id}` });
            actions.push({ op: "create", account_id: intent.account_id, action: "cleaned_partial" });
            return;
          }
        }
        log({ level: "warn", msg: `Khoi dong: user ${intent.linux_user} tao do khong du dau/an toan; khong tu xoa, giu y dinh de kiem tra` });
        actions.push({ op: "create", account_id: intent.account_id, action: "needs_review" });
        return;
      }
      const cur = store.get(intent.account_id);
      if (!cur) {
        store.clearIntent(intent.account_id, "delete");
        actions.push({ op: "delete", account_id: intent.account_id, action: "cleared_already_gone" });
        return;
      }
      if (!info.found) {
        finalizeRemoval(store, local, cur, onRemoved, intent.account_id);
        log({ level: "warn", msg: `Khoi dong: user ${intent.linux_user} da bi xoa truoc do; da don metadata ${intent.account_id}` });
        actions.push({ op: "delete", account_id: intent.account_id, action: "finalized_delete" });
        return;
      }
      store.clearIntent(intent.account_id, "delete");
      log({ level: "warn", msg: `Khoi dong: user ${intent.linux_user} van con; giu ban ghi ${intent.account_id} de Owner xoa lai` });
      actions.push({ op: "delete", account_id: intent.account_id, action: "retained_user" });
    });
  }
  return actions;
}

// A1-13: sau khi WSL xác nhận gỡ distro, dọn metadata tài khoản của đúng định danh distro đó.
export function purgeDistroAccounts({ store, local = null, distro, distroIdentity, onPurged = null }) {
  if (!(store instanceof AccountStore)) throw accountError(400, "ACCOUNT_INVALID", "Thiếu AccountStore.");
  const removed = store.purgeDistro(distro, distroIdentity);
  for (const target of removed) {
    local?.removeAccountAttest?.(target.account_id);
    onPurged?.({
      account_id: target.account_id, distro: target.distro, provider: target.provider,
      origin: target.origin, distro_identity: target.distro_identity,
    });
  }
  return { purged: removed.map((r) => r.account_id), distro, distro_identity: distroIdentity };
}

// A2-08: dọn metadata tài khoản thuộc định danh máy đã mất (máy đã gỡ ngoài app hoặc thay bằng máy khác cùng tên),
// tuyệt đối không gọi lệnh chạm tới user trên máy thay thế.
export async function purgeLostDistroAccounts({
  store, local = null, wsl, lock, distro, distroIdentity, activeSessions, onPurged = null,
}) {
  if (!(store instanceof AccountStore)) throw accountError(400, "ACCOUNT_INVALID", "Thiếu AccountStore.");
  if (typeof lock?.run !== "function") throw accountError(409, "ACCOUNT_LOCK_REQUIRED", "Bắt buộc chạy trong DistroLock.");
  if (typeof distro !== "string" || !NAME_RE.test(distro) || typeof distroIdentity !== "string" || !DISTRO_ID_RE.test(distroIdentity)) {
    throw accountError(400, "ACCOUNT_PURGE_INVALID", "Thiếu tên máy hoặc định danh máy hợp lệ để dọn bản ghi.");
  }
  return lock.run(distro, async () => {
    const ownership = typeof wsl?.ownership === "function"
      ? wsl.ownership(distro)
      : (wsl?.owns?.(distro) ? "owned" : "not_owned");
    if (ownership === "unknown") {
      throw accountError(409, "DISTRO_IDENTITY_UNVERIFIED", "Không đọc được sổ máy công ty; không dọn bản ghi.");
    }
    if (ownership === "owned") {
      const idCheck = typeof wsl?.checkIdentity === "function"
        ? await wsl.checkIdentity(distro).catch(() => null)
        : null;
      if (idCheck?.ok && idCheck.identity === distroIdentity) {
        throw accountError(409, "DISTRO_IDENTITY_ACTIVE", "Máy công ty mang định danh này vẫn đang hoạt động; không thể dọn theo đường mất định danh.");
      }
      if (!isLostDistroIdentity(idCheck, distroIdentity)) {
        throw accountError(409, "DISTRO_IDENTITY_UNVERIFIED", "Chưa xác minh được máy mang định danh cũ đã bị gỡ hoặc thay thế; không dọn gì.");
      }
    }
    const matching = store.list({ distro }).filter((r) => r.distro_identity === distroIdentity);
    for (const target of matching) {
      if (await hasBusySessions(activeSessions, target)) {
        throw accountError(409, "ACCOUNT_BUSY", `Tài khoản ${target.account_id} đang có phiên hoạt động; dừng hết phiên trước khi dọn.`);
      }
    }
    return purgeDistroAccounts({ store, local, distro, distroIdentity, onPurged });
  });
}
