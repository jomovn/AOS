// A21-a: kho khóa API Windows DPAPI CurrentUser qua PowerShell (fail-closed, chống symlink/hardlink).
import { execFile, execFileSync } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  closeSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import path from "node:path";
import { currentIdentity } from "./local-confirm.mjs";
import { API_KEY_ALLOWED_PROVIDERS } from "./profiles.mjs";

export const API_KEYS_DIR = "api-keys";
export const DPAPI_TIMEOUT_MS = 10_000;

const MAX_RECORD_BYTES = 64 * 1024;
const RECORD_FIELDS = [
  "kind", "schema_version", "provider", "ciphertext_b64", "salt_b64", "key_fingerprint", "saved_at", "machine", "user",
];
const PS_OPTIONAL_ENV = ["windir", "TEMP", "TMP", "USERPROFILE", "APPDATA", "LOCALAPPDATA"];
const USER_DIR_ENV_VARS = ["USERPROFILE", "TEMP", "TMP", "APPDATA", "LOCALAPPDATA", "PUBLIC", "HOME", "HOMEPATH"];
const DISALLOWED_SYSROOT_DIRS = new Set([
  "users", "temp", "tmp", "programdata", "public", "perflogs", "downloads", "documents",
  "desktop", "appdata", "home", "work", "var", "opt", "$recycle.bin", "recycle.bin", "recovery",
]);
const SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));

const psScript = (method) => [
  "$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.Security",
  "$d = [Console]::In.ReadLine(); $e = [Console]::In.ReadLine()",
  "if ([string]::IsNullOrEmpty($d) -or [string]::IsNullOrEmpty($e)) { exit 2 }",
  "$inB = $enB = $outB = $null",
  "try { $inB = [Convert]::FromBase64String($d.Trim()); $enB = [Convert]::FromBase64String($e.Trim());"
    + ` $outB = [System.Security.Cryptography.ProtectedData]::${method}`
    + "($inB, $enB, [System.Security.Cryptography.DataProtectionScope]::CurrentUser);"
    + " [Console]::Out.WriteLine([Convert]::ToBase64String($outB)) } catch { exit 3 }"
    + " finally { foreach ($b in $inB, $enB, $outB) { if ($b) { [Array]::Clear($b, 0, $b.Length) } } }",
].join("; ");

export const fail = (code, msg, extra = {}) => Object.assign(new Error(msg ? `${code}: ${msg}` : code), { code, ...extra });
export const isPlainObject = (v) => Boolean(v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype);
export const okText = (s) => typeof s === "string" && s.trim().length > 0 && !s.includes("\0");
export function ciGet(map, name) {
  if (!map || typeof map !== "object") return undefined;
  if (typeof map.get === "function") return map.get(name.toLowerCase()) ?? map.get(name);
  if (Object.hasOwn(map, name)) return map[name];
  const low = name.toLowerCase();
  return Object.entries(map).find(([k]) => k.toLowerCase() === low)?.[1];
}
export function assertApiProvider(p, code = "API_KEY_PROVIDER", msg = "Hang API khong hop le.", extra = {}) {
  if (!API_KEY_ALLOWED_PROVIDERS.includes(p)) throw fail(code, msg, extra);
}
export function assertIdentity(id, code = "API_KEY_IDENTITY", extra = {}) {
  if (!id || typeof id !== "object" || !okText(id.machine) || !okText(id.user)) {
    throw fail(code, "Thieu may/tai khoan Windows.", extra);
  }
  return { machine: id.machine, user: id.user };
}
export async function raceTimeout(fn, { timeoutMs, signal, onTimeout, onCancel }) {
  const ac = new AbortController();
  const onAbort = () => ac.abort(onCancel());
  signal?.addEventListener("abort", onAbort, { once: true });
  let timer;
  try {
    const guard = new Promise((_, reject) => {
      ac.signal.addEventListener("abort", () => reject(ac.signal.reason), { once: true });
      timer = setTimeout(() => ac.abort(onTimeout()), timeoutMs);
      timer.unref?.();
    });
    const work = Promise.resolve().then(() => fn(ac.signal));
    work.catch(() => {});
    return await Promise.race([work, guard]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

const sha256Hex = (v) => createHash("sha256").update(v).digest("hex");
const zero = (...bufs) => bufs.forEach((b) => Buffer.isBuffer(b) && b.fill(0));
const isApiErr = (err) => typeof err?.code === "string" && err.code.startsWith("API_KEY_");
const buildEntropy = ({ machine, user, provider, saltBuf }) => createHash("sha256")
  .update(`ai-orchestra:a21:dpapi:v1\0${machine}\0${user}\0${provider}\0`).update(saltBuf).digest();

function assertTimeoutMs(ms) {
  if (!Number.isInteger(ms) || ms < 10 || ms > 60_000) throw fail("API_KEY_TIMEOUT_CONFIG", "Tran DPAPI phai tu 10 den 60000 ms.");
  return ms;
}
function decodeStrictBase64(raw, code = "API_KEY_DPAPI_FAILED", min = 1, max = Infinity) {
  const s = typeof raw === "string" ? raw.trim() : "";
  if (!s || s.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(s)) throw fail(code, "Base64 khong hop le.");
  const buf = Buffer.from(s, "base64");
  if (buf.length < min || buf.length > max || buf.toString("base64") !== s) {
    zero(buf);
    throw fail(code, "Giai ma base64 khong khop hoac sai kich thuoc.");
  }
  return buf;
}
function validateKeyValue(value) {
  if (typeof value !== "string" || value.length > 1024) throw fail("API_KEY_INVALID", "Khoa API khong hop le.");
  const norm = value.trim();
  if (norm.length < 16 || norm.length > 512 || !/^[\x21-\x7e]+$/.test(norm)) throw fail("API_KEY_INVALID", "Khoa API sai khuon ASCII 16..512.");
  return norm;
}

const stripWinExtendedPrefix = (p) => (typeof p === "string" && p.startsWith("\\\\?\\") ? p.slice(4) : p);

// C21-06: chi cho phep thu muc cap 1 ngay duoi o dia he thong, khong trung thu muc nguoi dung/tam va khop windir.
function resolveSystemRoot(env = process.env) {
  const raw = ciGet(env, "SystemRoot");
  const winDir = ciGet(env, "windir");
  if (raw !== undefined && typeof raw !== "string") return null;
  const trimmed = (raw === undefined ? "C:\\Windows" : raw).replace(/\\+$/, "");
  const m = /^[A-Za-z]:\\([A-Za-z0-9._-]+)$/.exec(trimmed);
  if (!m || m[1] === "." || m[1] === ".." || DISALLOWED_SYSROOT_DIRS.has(m[1].toLowerCase())) return null;
  if (winDir !== undefined) {
    if (typeof winDir !== "string" || winDir.replace(/\\+$/, "").toLowerCase() !== trimmed.toLowerCase()) return null;
  }
  const low = trimmed.toLowerCase();
  for (const name of USER_DIR_ENV_VARS) {
    const val = ciGet(env, name);
    if (typeof val !== "string" || !val.trim()) continue;
    const norm = val.replaceAll("/", "\\").replace(/\\+$/, "").toLowerCase();
    if (/^[a-z]:\\/.test(norm) && (low === norm || low.startsWith(norm + "\\") || norm.startsWith(low + "\\"))) return null;
  }
  return trimmed;
}
export function resolvePowerShellExe(env = process.env) {
  const root = resolveSystemRoot(env);
  return root ? path.win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe") : null;
}

function verifySystemBinarySegments(exePath, root, relParts, { pathMod = path.win32, caseInsensitive = true } = {}) {
  if (typeof exePath !== "string" || typeof root !== "string" || !exePath || !root) return { ok: false, reason: "invalid_path" };
  const expected = pathMod.join(root, ...relParts);
  const same = (a, b) => (caseInsensitive ? a.toLowerCase() === b.toLowerCase() : a === b);
  if (!same(exePath, expected)) return { ok: false, reason: "path_mismatch" };
  let cur = root;
  const checkPoints = [{ p: cur, isFile: false }];
  for (let i = 0; i < relParts.length; i++) {
    cur = pathMod.join(cur, relParts[i]);
    checkPoints.push({ p: cur, isFile: i === relParts.length - 1 });
  }
  for (const pt of checkPoints) {
    let st;
    try { st = lstatSync(pt.p); } catch { return { ok: false, reason: "missing" }; }
    if (st.isSymbolicLink()) return { ok: false, reason: "symlink" };
    if (pt.isFile ? !st.isFile() : !st.isDirectory()) return { ok: false, reason: "wrong_type" };
  }
  let real;
  try { real = stripWinExtendedPrefix((realpathSync.native ?? realpathSync)(exePath)); } catch { return { ok: false, reason: "realpath_failed" }; }
  if (!same(real, expected)) return { ok: false, reason: "realpath_mismatch" };
  // Kiem tra chuong trinh khong ghi duoc boi nguoi dung hien tai (chong thay exe gia trong thu muc ghi duoc).
  let rwFd = null;
  try {
    rwFd = openSync(exePath, "r+");
    return { ok: false, reason: "writable_exe" };
  } catch (e) {
    if (!["EACCES", "EPERM", "EROFS", "EBUSY"].includes(e?.code)) return { ok: false, reason: "access_error" };
  } finally { if (rwFd !== null) try { closeSync(rwFd); } catch { /* bo qua */ } }
  let rFd = null;
  try {
    rFd = openSync(exePath, "r");
    const hdr = Buffer.alloc(2);
    if (readSync(rFd, hdr, 0, 2, 0) !== 2 || hdr[0] !== 0x4d || hdr[1] !== 0x5a) return { ok: false, reason: "not_pe" };
  } catch { return { ok: false, reason: "read_error" }; }
  finally { if (rFd !== null) try { closeSync(rFd); } catch { /* bo qua */ } }
  return { ok: true, path: real };
}

export function verifyPowerShellExe(exePath, root, opts = {}) {
  return verifySystemBinarySegments(exePath, root, ["System32", "WindowsPowerShell", "v1.0", "powershell.exe"], opts);
}

// C21-06: lay SystemRoot tu nhan Windows (GLOBALROOT\SystemRoot) hoac registry HKLM, khong tin bien moi truong.
function defaultTrustedSystemRoot() {
  if (process.platform !== "win32") return null;
  try {
    const raw = stripWinExtendedPrefix((realpathSync.native ?? realpathSync)("\\\\?\\GLOBALROOT\\SystemRoot"));
    const norm = resolveSystemRoot({ SystemRoot: raw });
    if (norm) return norm;
  } catch { /* thu nguon du phong HKLM */ }
  const regExe = "C:\\Windows\\System32\\reg.exe";
  if (!verifySystemBinarySegments(regExe, "C:\\Windows", ["System32", "reg.exe"]).ok) return null;
  try {
    const out = execFileSync(
      regExe, ["query", "HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion", "/v", "SystemRoot"],
      { shell: false, windowsHide: true, timeout: 3000, encoding: "utf8", env: { SystemRoot: "C:\\Windows", PATH: "C:\\Windows\\System32" } },
    );
    const m = /^\s*SystemRoot\s+REG_(?:SZ|EXPAND_SZ)\s+(.+)$/im.exec(String(out ?? ""));
    return m ? resolveSystemRoot({ SystemRoot: m[1].trim() }) : null;
  } catch { return null; }
}

function buildPsEnv(env, root) {
  const out = { SystemRoot: root };
  for (const name of PS_OPTIONAL_ENV) {
    const val = ciGet(env, name);
    if (typeof val === "string" && val.length > 0 && !val.includes("\0")) out[name] = val;
  }
  out.PATH = `${root}\\System32;${root};${root}\\System32\\Wbem;${root}\\System32\\WindowsPowerShell\\v1.0`;
  return out;
}

function defaultDpapiRunner({ command, args, options, input, signal }) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (ok, timedOut = false, stdout = "") => { if (!settled) { settled = true; resolve({ ok, timedOut, stdout }); } };
    let child;
    try {
      child = execFile(command, args, { ...options, windowsHide: true, encoding: "utf8", signal }, (err, stdout) => {
        if (!err) return done(true, false, String(stdout ?? ""));
        const to = err.code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
          && Boolean(err.killed || err.code === "ETIMEDOUT" || err.code === "ABORT_ERR" || err.name === "AbortError" || signal?.aborted);
        done(false, to);
      });
    } catch { return done(false, Boolean(signal?.aborted)); }
    if (!child?.stdin) { try { child?.kill?.(); } catch { /* bo qua */ } return done(false); }
    child.stdin.on("error", () => {});
    child.stdin.end(input, "utf8");
  });
}

async function runDpapi(action, payloadBuf, entropyBuf, {
  platform = process.platform, env = process.env, timeoutMs = DPAPI_TIMEOUT_MS, runner = defaultDpapiRunner,
  signal, systemRootResolver = null, exeVerifier = null,
} = {}) {
  const isProtect = action === "protect";
  if (!Buffer.isBuffer(payloadBuf) || payloadBuf.length < 1 || payloadBuf.length > (isProtect ? 4096 : 32 * 1024)) {
    throw fail(isProtect ? "API_KEY_INVALID" : "API_KEY_STORE_CORRUPT", "Du lieu DPAPI khong hop le.");
  }
  if (!Buffer.isBuffer(entropyBuf) || entropyBuf.length < 16 || entropyBuf.length > 128) throw fail("API_KEY_DPAPI_FAILED", "Entropy khong hop le.");
  if (platform !== "win32") throw fail("API_KEY_UNSUPPORTED_PLATFORM", "Kho khoa DPAPI chi ho tro Windows.");
  if (typeof runner !== "function") throw fail("API_KEY_DPAPI_FAILED", "Thieu ham chay DPAPI.");
  if (signal?.aborted) throw fail("API_KEY_CANCELLED", "Thao tac kho khoa da bi huy.");

  const timeout = assertTimeoutMs(timeoutMs);
  const envRoot = resolveSystemRoot(env);
  if (!envRoot) throw fail("API_KEY_SYSTEM_ROOT", "SystemRoot khong hop le.");
  const rootFn = typeof systemRootResolver === "function"
    ? systemRootResolver : (runner === defaultDpapiRunner ? defaultTrustedSystemRoot : null);
  let root = envRoot;
  if (rootFn) {
    let trusted = null;
    try { trusted = await rootFn({ env, timeoutMs: timeout, signal }); } catch { trusted = null; }
    const trustedNorm = typeof trusted === "string" ? resolveSystemRoot({ SystemRoot: trusted }) : null;
    if (!trustedNorm) throw fail("API_KEY_SYSTEM_ROOT", "Khong xac minh duoc SystemRoot tu nguon Windows dang tin cay.");
    if (ciGet(env, "SystemRoot") !== undefined && trustedNorm.toLowerCase() !== envRoot.toLowerCase()) {
      throw fail("API_KEY_SYSTEM_ROOT", "SystemRoot trong moi truong lech voi thu muc he thong Windows.");
    }
    root = trustedNorm;
  }
  const command = resolvePowerShellExe({ SystemRoot: root });
  if (!command) throw fail("API_KEY_SYSTEM_ROOT", "Khong xac dinh duoc duong dan PowerShell.");
  const verifyFn = typeof exeVerifier === "function"
    ? exeVerifier : (runner === defaultDpapiRunner ? verifyPowerShellExe : null);
  if (verifyFn) {
    let ver = null;
    try { ver = await verifyFn(command, root, { timeoutMs: timeout, signal }); } catch { ver = null; }
    if (ver !== true && ver?.ok !== true) {
      throw fail("API_KEY_UNTRUSTED_EXE", "Khong xac minh duoc powershell.exe dang tin cay truoc khi truyen khoa.");
    }
  }
  const args = ["-NoProfile", "-NonInteractive", "-Command", psScript(isProtect ? "Protect" : "Unprotect")];
  const options = { shell: false, windowsHide: true, timeout, maxBuffer: MAX_RECORD_BYTES, env: buildPsEnv(env, root) };
  const input = `${payloadBuf.toString("base64")}\n${entropyBuf.toString("base64")}\n`;

  try {
    const res = await raceTimeout((sig) => runner({ command, args, options, input, signal: sig }), {
      timeoutMs: timeout, signal,
      onCancel: () => fail("API_KEY_CANCELLED", "Thao tac kho khoa da bi huy."),
      onTimeout: () => fail("API_KEY_DPAPI_TIMEOUT", `Lenh DPAPI qua han ${timeout} ms.`),
    });
    if (signal?.aborted) throw fail("API_KEY_CANCELLED", "Thao tac kho khoa da bi huy.");
    if (res?.ok !== true) throw fail(res?.timedOut ? "API_KEY_DPAPI_TIMEOUT" : "API_KEY_DPAPI_FAILED", "Lenh DPAPI that bai.");
    return decodeStrictBase64(res.stdout, "API_KEY_DPAPI_FAILED", 1, isProtect ? 32 * 1024 : 4096);
  } catch (err) { throw isApiErr(err) ? err : fail("API_KEY_DPAPI_FAILED", "Lenh DPAPI that bai."); }
}

export async function dpapiProtect(plainBuf, entropyBuf, opts = {}) {
  const cipherBuf = await runDpapi("protect", plainBuf, entropyBuf, opts);
  if (cipherBuf.equals(plainBuf) || (plainBuf.length >= 8 && cipherBuf.includes(plainBuf))) {
    zero(cipherBuf);
    throw fail("API_KEY_DPAPI_UNPROTECTED", "Dau ra DPAPI khong duoc phep trung ban ro.");
  }
  return cipherBuf;
}
export const dpapiUnprotect = (cipherBuf, entropyBuf, opts = {}) => runDpapi("unprotect", cipherBuf, entropyBuf, opts);

export function safeStat(target, {
  dir = false, create = false, bigint = false, allowHardlink = false, code = "API_KEY_STORAGE", extra = {},
} = {}) {
  let st;
  try {
    st = lstatSync(target, { bigint, throwIfNoEntry: false });
    if (!st && dir && create) { mkdirSync(target, { recursive: true, mode: 0o700 }); st = lstatSync(target, { bigint, throwIfNoEntry: false }); }
  } catch { throw fail(code, "Khong kiem duoc duong dan luu tru.", extra); }
  if (!st) return null;
  const bad = st.isSymbolicLink() || (dir ? !st.isDirectory() : (!st.isFile() || (!allowHardlink && st.nlink > (bigint ? 1n : 1))));
  if (bad) throw fail(code, "Tu choi symlink, hardlink hoac sai loai tep.", extra);
  return st;
}
const safeDirs = (dataDir, dir, create = false) => Boolean(safeStat(dataDir, { dir: true, create }) && safeStat(dir, { dir: true, create }));

export function readSafeJsonFile(file, {
  maxBytes, allowHardlink = false, missingNull = false,
  storageCode = "API_KEY_STORAGE", corruptCode = "API_KEY_STORE_CORRUPT", storageExtra = {}, corruptExtra = {},
}) {
  const before = safeStat(file, { bigint: true, allowHardlink, code: storageCode, extra: storageExtra });
  if (!before) {
    if (missingNull) return null;
    throw fail(storageCode, "Khong tim thay tep.", storageExtra);
  }
  let rawBuf, fd = null;
  try {
    fd = openSync(file, "r");
    const st = fstatSync(fd, { bigint: true });
    if (!st.isFile() || st.ino !== before.ino || st.dev !== before.dev || (!allowHardlink && st.nlink > 1n)) {
      throw fail(storageCode, "Tep thay doi khi doc.", storageExtra);
    }
    if (st.size > BigInt(maxBytes)) throw fail(corruptCode, "Tep vuot tran dung luong.", corruptExtra);
    const tmp = Buffer.allocUnsafe(maxBytes + 1);
    let size = 0;
    for (let n; size <= maxBytes && (n = readSync(fd, tmp, size, maxBytes + 1 - size, null)) > 0;) size += n;
    if (size > maxBytes) throw fail(corruptCode, "Tep vuot tran dung luong.", corruptExtra);
    rawBuf = Buffer.from(tmp.subarray(0, size));
  } catch (err) {
    if (err?.code === storageCode || err?.code === corruptCode) throw err;
    throw fail(storageCode, "Khong doc duoc tep.", storageExtra);
  } finally { if (fd !== null) try { closeSync(fd); } catch { /* bo qua */ } }
  try { return { doc: JSON.parse(rawBuf.toString("utf8")), rawBuf }; }
  catch { throw fail(corruptCode, "Tep khong phai JSON hop le.", corruptExtra); }
}

function readKeyRecord(file, expectedProvider, keepBufs = false) {
  const read = readSafeJsonFile(file, { maxBytes: MAX_RECORD_BYTES, missingNull: true });
  if (!read) return null;
  const { doc, rawBuf } = read;
  if (!isPlainObject(doc) || Object.keys(doc).length !== RECORD_FIELDS.length || !RECORD_FIELDS.every((f) => Object.hasOwn(doc, f))
    || doc.kind !== "orchestra-api-key" || doc.schema_version !== 1 || doc.provider !== expectedProvider
    || typeof doc.key_fingerprint !== "string" || !/^[0-9a-f]{64}$/.test(doc.key_fingerprint)
    || typeof doc.saved_at !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(doc.saved_at) || Number.isNaN(Date.parse(doc.saved_at))
    || !okText(doc.machine) || !okText(doc.user)) throw fail("API_KEY_STORE_CORRUPT", "Cau truc tep khoa khong hop le.");
  const cipherBuf = decodeStrictBase64(doc.ciphertext_b64, "API_KEY_STORE_CORRUPT", 1, 32 * 1024);
  let saltBuf;
  try { saltBuf = decodeStrictBase64(doc.salt_b64, "API_KEY_STORE_CORRUPT", 16, 64); }
  catch (err) { zero(cipherBuf); throw err; }
  const recordHash = sha256Hex(rawBuf);
  if (!keepBufs) zero(cipherBuf, saltBuf);
  return keepBufs ? { record: doc, recordHash, cipherBuf, saltBuf } : { record: doc, recordHash };
}

function writeFileAtomic(dataDir, dir, dest, text) {
  safeDirs(dataDir, dir, true);
  const tmp = path.join(dir, `.${path.basename(dest)}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`);
  let fd = null, tmpPath = null;
  try {
    fd = openSync(tmp, "wx", 0o600);
    tmpPath = tmp;
    writeFileSync(fd, text, "utf8");
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    for (let i = 0; ; i++) {
      safeDirs(dataDir, dir);
      safeStat(dest);
      try { renameSync(tmp, dest); tmpPath = null; return; }
      catch (err) {
        if (!["EPERM", "EBUSY", "EACCES"].includes(err?.code) || i >= 3) throw err;
        Atomics.wait(SLEEP_BUF, 0, 0, 50);
      }
    }
  } catch (err) { throw isApiErr(err) ? err : fail("API_KEY_STORAGE", "Khong ghi duoc tep khoa."); }
  finally {
    if (fd !== null) try { closeSync(fd); } catch { /* bo qua */ }
    if (tmpPath) try { rmSync(tmpPath, { force: true }); } catch { /* bo qua */ }
  }
}

export class ApiKeyStore {
  #o;
  #mem = new Map();
  #inflight = new Map();
  #closed = false;

  constructor({
    dataDir, platform = process.platform, env = process.env, identity = currentIdentity(),
    now = () => new Date(), timeoutMs = DPAPI_TIMEOUT_MS, runner = defaultDpapiRunner,
    systemRootResolver = null, exeVerifier = null,
    log = () => {}, onChange = () => {}, onRemove = () => {},
  } = {}) {
    if (typeof dataDir !== "string" || !dataDir.trim()) throw fail("API_KEY_STORAGE", "Thieu dataDir.");
    const abs = path.resolve(dataDir);
    this.#o = {
      dataDir: abs, dir: path.join(abs, API_KEYS_DIR), platform, env, identity, now,
      timeoutMs: assertTimeoutMs(timeoutMs), runner, systemRootResolver, exeVerifier, log, onChange, onRemove,
    };
  }

  get supported() { return this.#o.platform === "win32"; }
  has(provider) { return this.status(provider).configured; }
  redactionValues() { return [...this.#mem.values()].filter((e) => e?.buf?.length).map((e) => e.buf.toString("utf8")); }
  toJSON() { return this.status(); }
  [Symbol.for("nodejs.util.inspect.custom")]() { return this.status(); }
  async unlock(provider) { return (await this.#decrypt(provider, true)).value; }
  // C21-07: tra khoa va dau van tay/the he tep tu cung mot lan giai ma de tranh lech TOCTOU.
  async unlockWithMeta(provider) { return this.#decrypt(provider, true); }
  generation(provider) {
    assertApiProvider(provider);
    const { state, record, recordHash } = this.#inspectDisk(provider, false);
    return {
      configured: state === "ok",
      key_fingerprint: state === "ok" ? record.key_fingerprint : null,
      record_hash: state === "ok" ? recordHash : null,
      saved_at: state === "ok" ? record.saved_at : null,
    };
  }
  keyFile(provider) { assertApiProvider(provider); return path.join(this.#o.dir, `${provider}.dpapi.json`); }
  fingerprint(provider) { const st = this.status(provider); return st.configured ? st.key_fingerprint : null; }
  #fire(fn, ...args) { try { fn?.(...args); } catch { /* bo qua */ } }
  #ready(provider) {
    assertApiProvider(provider);
    if (this.#closed) throw fail("API_KEY_CLOSED", "Kho khoa da dong.");
    if (!this.supported) throw fail("API_KEY_UNSUPPORTED_PLATFORM", "Kho khoa DPAPI chi ho tro Windows.");
    return assertIdentity(this.#o.identity);
  }
  #abortInflight(provider) {
    const active = this.#inflight.get(provider);
    if (!active) return;
    for (const ac of active) ac.abort();
    active.clear();
  }
  async #runTracked(provider, fn) {
    const ac = new AbortController();
    const set = this.#inflight.get(provider) ?? this.#inflight.set(provider, new Set()).get(provider);
    set.add(ac);
    try {
      const { platform, env, timeoutMs, runner, systemRootResolver, exeVerifier } = this.#o;
      const res = await fn({ platform, env, timeoutMs, runner, systemRootResolver, exeVerifier, signal: ac.signal });
      if (this.#closed || ac.signal.aborted) throw fail("API_KEY_CANCELLED", "Thao tac kho khoa da bi huy.");
      return res;
    } catch (err) {
      if (this.#closed || ac.signal.aborted) throw fail("API_KEY_CANCELLED", "Thao tac kho khoa da bi huy.");
      throw err;
    } finally { set.delete(ac); if (!set.size) this.#inflight.delete(provider); }
  }
  #dropMem(provider, notify = true) {
    const cur = this.#mem.get(provider);
    if (!cur) return false;
    zero(cur.buf);
    this.#mem.delete(provider);
    if (notify) this.#fire(this.#o.onChange);
    return true;
  }
  #setMem(provider, entry) { this.#dropMem(provider, false); this.#mem.set(provider, entry); this.#fire(this.#o.onChange); }
  #inspectDisk(provider, keepBufs = false) {
    const file = this.keyFile(provider);
    try {
      const parsed = safeDirs(this.#o.dataDir, this.#o.dir) ? readKeyRecord(file, provider, keepBufs) : null;
      if (!parsed) return { state: "missing", err: fail("API_KEY_NOT_FOUND", `Chua luu khoa API cho ${provider}.`) };
      const id = assertIdentity(this.#o.identity);
      if (parsed.record.machine !== id.machine || parsed.record.user !== id.user) {
        zero(parsed.cipherBuf, parsed.saltBuf);
        return {
          state: "identity_mismatch", record: parsed.record, recordHash: parsed.recordHash,
          err: fail("API_KEY_IDENTITY_MISMATCH", `Khoa ${provider} thuoc may/tai khoan khac.`),
        };
      }
      return { state: "ok", ...parsed };
    } catch (err) {
      return {
        state: err?.code === "API_KEY_STORAGE" ? "storage_error" : "corrupt",
        err: isApiErr(err) ? err : fail("API_KEY_STORE_CORRUPT", `Tep khoa ${provider} bi hong.`),
      };
    }
  }
  status(provider) {
    if (provider === undefined) {
      return { supported: this.supported, providers: Object.fromEntries(API_KEY_ALLOWED_PROVIDERS.map((p) => [p, this.status(p)])) };
    }
    const { state, record, recordHash } = this.#inspectDisk(provider);
    const mem = this.#mem.get(provider);
    const hasMeta = state === "ok" || state === "identity_mismatch";
    return {
      provider, supported: this.supported, configured: state === "ok",
      loaded: Boolean(mem && state === "ok" && mem.recordHash === recordHash),
      corrupt: state === "corrupt" || state === "storage_error", identity_mismatch: state === "identity_mismatch",
      key_fingerprint: hasMeta ? record.key_fingerprint : null, saved_at: hasMeta ? record.saved_at : null,
    };
  }
  async save(provider, rawValue) {
    const id = this.#ready(provider);
    const normalized = validateKeyValue(rawValue);
    const file = this.keyFile(provider);
    if (safeDirs(this.#o.dataDir, this.#o.dir)) safeStat(file);
    this.#abortInflight(provider);
    const saltBuf = randomBytes(16);
    const entropyBuf = buildEntropy({ ...id, provider, saltBuf });
    let plainBuf = Buffer.from(normalized, "utf8");
    const fp = sha256Hex(plainBuf);
    let cipherBuf = null;
    try {
      cipherBuf = await this.#runTracked(provider, (opts) => dpapiProtect(plainBuf, entropyBuf, opts));
      const savedAt = this.#o.now().toISOString();
      const json = JSON.stringify({
        kind: "orchestra-api-key", schema_version: 1, provider,
        ciphertext_b64: cipherBuf.toString("base64"), salt_b64: saltBuf.toString("base64"),
        key_fingerprint: fp, saved_at: savedAt, ...id,
      }, null, 2) + "\n";
      if (json.includes(normalized)) throw fail("API_KEY_DPAPI_UNPROTECTED", "Tep luu khoa khong duoc chua ban ro.");
      writeFileAtomic(this.#o.dataDir, this.#o.dir, file, json);
      this.#setMem(provider, { buf: plainBuf, fingerprint: fp, recordHash: sha256Hex(Buffer.from(json, "utf8")) });
      plainBuf = null;
      this.#fire(this.#o.log, { level: "info", source: "api-keys", msg: `Da luu khoa API ${provider} (${fp.slice(0, 12)})` });
      return { provider, key_fingerprint: fp, saved_at: savedAt };
    } finally { zero(saltBuf, entropyBuf, cipherBuf, plainBuf); }
  }
  async #decrypt(provider, useCache) {
    const id = this.#ready(provider);
    const disk = this.#inspectDisk(provider, true);
    if (disk.state !== "ok") { this.#dropMem(provider); throw disk.err; }
    const cached = this.#mem.get(provider);
    if (useCache && cached && cached.recordHash === disk.recordHash && cached.fingerprint === disk.record.key_fingerprint) {
      zero(disk.cipherBuf, disk.saltBuf);
      return {
        value: cached.buf.toString("utf8"), key_fingerprint: disk.record.key_fingerprint,
        saved_at: disk.record.saved_at, record_hash: disk.recordHash,
      };
    }
    const entropyBuf = buildEntropy({ ...id, provider, saltBuf: disk.saltBuf });
    let plainBuf = null;
    try {
      plainBuf = await this.#runTracked(provider, (opts) => dpapiUnprotect(disk.cipherBuf, entropyBuf, opts));
      const decoded = plainBuf.toString("utf8");
      if (validateKeyValue(decoded) !== decoded) throw fail("API_KEY_STORE_CORRUPT", "Gia tri giai ma sai khuon.");
      const actualFp = sha256Hex(plainBuf);
      if (!timingSafeEqual(Buffer.from(actualFp, "hex"), Buffer.from(disk.record.key_fingerprint, "hex"))) {
        throw fail("API_KEY_FINGERPRINT_MISMATCH", "Dau van tay khong khop.");
      }
      // C21-07: kiem lai tep khoa tren dia sau khi DPAPI giai ma xong de chan doi khoa giua luc giai ma.
      const after = this.#inspectDisk(provider, false);
      if (after.state !== "ok" || after.recordHash !== disk.recordHash || after.record.key_fingerprint !== actualFp) {
        throw fail("API_KEY_CHANGED", "Khoa API bi thay doi trong luc giai ma.");
      }
      this.#setMem(provider, { buf: plainBuf, fingerprint: actualFp, recordHash: disk.recordHash });
      plainBuf = null;
      return { value: decoded, key_fingerprint: actualFp, saved_at: disk.record.saved_at, record_hash: disk.recordHash };
    } catch (err) {
      if (err?.code !== "API_KEY_CANCELLED") this.#dropMem(provider);
      throw err;
    } finally { zero(disk.cipherBuf, disk.saltBuf, entropyBuf, plainBuf); }
  }
  async verify(provider) {
    try {
      const res = await this.#decrypt(provider, false);
      return { ok: true, provider, key_fingerprint: res.key_fingerprint, saved_at: res.saved_at };
    } catch (err) {
      if (err?.code === "API_KEY_PROVIDER") throw err;
      return { ok: false, provider, code: typeof err?.code === "string" ? err.code : "API_KEY_DPAPI_FAILED", message: err?.message ?? "Kiem khoa that bai." };
    }
  }
  remove(provider) {
    const file = this.keyFile(provider);
    this.#abortInflight(provider);
    const hadMem = this.#dropMem(provider);
    let removed = false;
    try {
      if (safeDirs(this.#o.dataDir, this.#o.dir) && safeStat(file, { allowHardlink: true })) { rmSync(file, { force: true }); removed = true; }
    } catch (e) { throw isApiErr(e) ? e : fail("API_KEY_STORAGE", "Khong xoa duoc tep khoa."); }
    finally { this.#fire(this.#o.onRemove, provider); }
    if (removed || hadMem) this.#fire(this.#o.log, { level: "warn", source: "api-keys", msg: `Da go khoa API ${provider}` });
    return { ok: true, provider, removed };
  }
  clearMemory() {
    let changed = false;
    for (const p of API_KEY_ALLOWED_PROVIDERS) { this.#abortInflight(p); if (this.#dropMem(p, false)) changed = true; }
    if (changed) this.#fire(this.#o.onChange);
  }
  close() { this.#closed = true; this.clearMemory(); }
}
