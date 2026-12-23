// Một bản chạy (sau rà G3-final, REPORT D-97). Owner đóng trình duyệt nhưng tiến trình app vẫn chạy ngầm, nên bộ cài bị kẹt.
// - Bản đang chạy ghi data/instance.json gồm pid, cổng và khóa thoát. Khóa thoát sinh mới mỗi lần chạy và chỉ dùng được
//   cho đúng một việc: thoát app. Không ghi token phiên vào file.
// - Bản mới mở (hoặc bộ cài) gọi POST http://127.0.0.1:<cổng>/local/quit kèm khóa. Bản cũ dừng ghế có dọn rồi tự thoát.
import { createHash, randomBytes } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeSync } from "node:fs";
import net from "node:net";
import path from "node:path";

const RETRYABLE_RENAME_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));
const sleepSync = (ms) => { if (ms > 0) Atomics.wait(SLEEP_BUF, 0, 0, ms); };
function writeAllSync(fd, buf) {
  let offset = 0;
  while (offset < buf.length) {
    offset += writeSync(fd, buf, offset, buf.length - offset);
  }
}

export const QUIT_HEADER = "x-orchestra-quit";
export const instanceFile = (dataDir) => path.join(dataDir, "instance.json");
export const newQuitKey = () => randomBytes(32).toString("base64url");

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };

function assertNotSymlink(targetPath, label) {
  let st;
  try {
    st = lstatSync(targetPath);
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
  if (st.isSymbolicLink()) {
    const err = new Error(`Tu choi symlink/junction (${label}): ${targetPath}`);
    err.code = "ELOOP";
    throw err;
  }
  return st;
}

export function readInstance(dataDir) {
  try {
    const dir = path.resolve(dataDir);
    const dirStat = assertNotSymlink(dir, "dataDir");
    if (!dirStat || !dirStat.isDirectory()) return null;
    const dest = instanceFile(dir);
    const destStat = assertNotSymlink(dest, "instance.json");
    if (!destStat || !destStat.isFile()) return null;
    const j = JSON.parse(readFileSync(dest, "utf8"));
    if (Number.isInteger(j.pid) && Number.isInteger(j.port) && typeof j.quit_key === "string") return j;
  } catch { /* không có, là liên kết hoặc hỏng */ }
  return null;
}

// A14-g fix1: khay hệ thống nhận khóa riêng qua stdin, KHÔNG đọc instance.json nữa.
// instance.json vẫn giữ quit_key chỉ vì bản mới (requestQuit) và bộ cài/bộ gỡ (install.ps1, uninstall.ps1)
// cần khóa này để gọi POST /local/quit yêu cầu bản cũ thoát êm; khóa này không mở được /api/app/open-link.
export function writeInstance(
  dataDir,
  { pid, port, quitKey },
  {
    renameImpl = renameSync,
    openImpl = openSync,
    writeImpl = writeAllSync,
    closeImpl = closeSync,
    sleepImpl = sleepSync,
    retryCount = 5,
    retryDelayMs = 100,
  } = {},
) {
  const dir = path.resolve(dataDir);
  let dirStat = assertNotSymlink(dir, "dataDir");
  if (dirStat && !dirStat.isDirectory()) {
    const err = new Error(`dataDir khong phai thu muc: ${dir}`);
    err.code = "ENOTDIR";
    throw err;
  }
  if (!dirStat) {
    mkdirSync(dir, { recursive: true });
    dirStat = assertNotSymlink(dir, "dataDir");
    if (!dirStat || !dirStat.isDirectory()) {
      const err = new Error(`dataDir khong hop le: ${dir}`);
      err.code = "ENOTDIR";
      throw err;
    }
  }
  const dest = instanceFile(dir);
  const destStat = assertNotSymlink(dest, "instance.json");
  if (destStat && !destStat.isFile()) {
    const err = new Error(`instance.json khong phai tep thuong: ${dest}`);
    err.code = "EISDIR";
    throw err;
  }
  const tmp = path.join(dir, `.instance.${process.pid}.${randomBytes(8).toString("hex")}.tmp`);
  const payload = Buffer.from(JSON.stringify({ pid, port, quit_key: quitKey }) + "\n", "utf8");
  let fd = null;
  let createdTmp = false;
  let renamed = false;
  try {
    fd = openImpl(tmp, "wx", 0o600);
    createdTmp = true;
    writeImpl(fd, payload);
    const openFd = fd;
    fd = null;
    closeImpl(openFd);
    for (let attempt = 0; ; attempt++) {
      assertNotSymlink(dir, "dataDir");
      const curDest = assertNotSymlink(dest, "instance.json");
      if (curDest && !curDest.isFile()) {
        const err = new Error(`instance.json khong phai tep thuong: ${dest}`);
        err.code = "EISDIR";
        throw err;
      }
      try {
        renameImpl(tmp, dest);
        renamed = true;
        break;
      } catch (err) {
        if (!RETRYABLE_RENAME_CODES.has(err?.code)) throw err;
        if (attempt >= retryCount) {
          const wrapped = new Error(
            `Khong the thay the instance.json tai ${dest} sau ${retryCount} lan thu lai (${err.code}): tep dich co the dang bi tien trinh khac giu. ${err.message}`,
            { cause: err },
          );
          wrapped.code = err.code;
          throw wrapped;
        }
        sleepImpl(retryDelayMs);
      }
    }
  } finally {
    if (fd !== null) {
      try { closeImpl(fd); } catch { /* bỏ qua lỗi đóng fd */ }
    }
    if (createdTmp && !renamed) {
      try { rmSync(tmp, { force: true }); } catch { /* bỏ qua lỗi dọn tệp tạm */ }
    }
  }
}

// Chỉ xóa nếu file còn là của đúng tiến trình này (bản mới có thể đã ghi đè).
export function clearInstance(dataDir, pid) {
  if (readInstance(dataDir)?.pid === pid) rmSync(instanceFile(dataDir), { force: true });
}

// V1.3 (G3E-01), sửa sau rà G6 (G3E-01 PID dùng lại, G6-01 tranh file khóa): khóa "một bản chạy" là named pipe theo thư mục dữ liệu
// (\\.\pipe\ai-orchestra-<hash>). Mở pipe server cùng tên lần hai thất bại (EADDRINUSE); hệ điều hành tự nhả khi tiến trình kết thúc,
// kể cả bị tắt ngang. Không dựa vào PID, không có file khóa để tranh. Pipe chỉ cục bộ, mọi kết nối vào bị đóng ngay, không đọc gì.
// G6-03: tên khóa theo đường dẫn ĐÃ PHÂN GIẢI (junction, symlink, chữ hoa/thường, đường dẫn 8.3 đều về một tên).
const canonDir = (d) => { let p = path.resolve(d); try { p = realpathSync.native(p); } catch { /* chưa có: dùng đường dẫn tuyệt đối */ } return p.toLowerCase(); };
export const lockPipe = (dataDir) => process.platform === "win32"
  ? `\\\\.\\pipe\\ai-orchestra-${createHash("sha256").update(canonDir(dataDir)).digest("hex").slice(0, 24)}`
  : path.join(dataDir, ".instance.sock");
function sameInstance(a, b) {
  return Boolean(a && b)
    && Number.isInteger(a.pid) && Number.isInteger(a.port) && typeof a.quit_key === "string"
    && Number.isInteger(b.pid) && Number.isInteger(b.port) && typeof b.quit_key === "string"
    && a.pid === b.pid && a.port === b.port && a.quit_key === b.quit_key;
}

// Trả { ok: true, close } hoặc { ok: false } (bản khác đang giữ).
// D-97: bản cũ xóa instance.json rồi mới thoát hẳn, và hệ điều hành có thể nhả khóa chậm hơn PID; waitMs cho thử lại trong lúc đó.
// Thấy bản giữ khóa đã chạy xong (instance.json có PID còn sống) thì thôi chờ: đó là bấm mở hai lần, và chờ tiếp có thể chen vào lúc bộ cài yêu cầu bản kia thoát.
// L114-01: khi biết chắc bản hiện tại đang thoát (409), ignoreInstance cho phép tiếp tục chờ khóa của bản đó dù PID còn sống và instance.json chưa xóa.
export async function acquireLock(dataDir, { waitMs = 0, stepMs = 200, isAlive = alive, ignoreInstance = null } = {}) {
  const end = performance.now() + waitMs;
  for (;;) {
    const lock = await tryLock(dataDir);
    const left = end - performance.now();
    if (lock.ok || left <= 0) return lock;
    const inst = readInstance(dataDir);
    const ignored = ignoreInstance === true || (ignoreInstance && sameInstance(inst, ignoreInstance));
    if (inst && !ignored && isAlive(inst.pid)) return lock;
    await new Promise((r) => setTimeout(r, Math.min(stepMs, left)));
  }
}
function tryLock(dataDir) {
  mkdirSync(dataDir, { recursive: true });
  const name = lockPipe(dataDir);
  const once = () => new Promise((resolve, reject) => {
    const srv = net.createServer((c) => c.destroy());
    srv.once("error", (e) => (e.code === "EADDRINUSE" ? resolve(null) : reject(e)));
    srv.listen(name, () => { srv.unref(); resolve(srv); });
  });
  return once().then(async (srv) => {
    // Ngoài Windows: socket còn sót sau khi tắt ngang thì không ai nghe; dọn rồi thử lại một lần.
    if (!srv && process.platform !== "win32") {
      const live = await new Promise((r) => { const c = net.connect(name, () => { c.destroy(); r(true); }); c.on("error", () => r(false)); });
      if (!live) { rmSync(name, { force: true }); srv = await once(); }
    }
    return srv ? { ok: true, close: () => new Promise((r) => srv.close(() => r())) } : { ok: false };
  });
}

// Trả "none" (không có bản nào), "quit" (bản cũ đã thoát), "timeout" (bản cũ không thoát kịp), "refused", "stale" hoặc "changed" (instance.json khác expect).
export async function requestQuit(dataDir, { fetchImpl = fetch, timeoutMs = 30000, isAlive = alive, self = process.pid, expect = null } = {}) {
  const inst = readInstance(dataDir);
  if (expect !== null && expect !== undefined && !sameInstance(inst, expect)) return "changed";
  if (!inst || inst.pid === self || !isAlive(inst.pid)) return "none";
  let ok = false;
  try {
    // SEC-02: không theo chuyển hướng khi gửi khóa thoát.
    const r = await fetchImpl(`http://127.0.0.1:${inst.port}/local/quit`, { method: "POST", redirect: "manual", headers: { [QUIT_HEADER]: inst.quit_key, host: `127.0.0.1:${inst.port}` }, signal: AbortSignal.timeout(5000) });
    ok = r.status === 200;
  } catch {
    // SEC-03: không có gì nghe ở cổng cũ: instance.json cũ (app đã chết, PID bị dùng lại). Không chặn bản mới.
    return "stale";
  }
  if (!ok) return "refused";
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) { if (!isAlive(inst.pid)) return "quit"; await new Promise((r) => setTimeout(r, 200)); }
  return "timeout";
}

const FOCUS_MAX_BODY = 4096;

async function readFocusBody(r, maxBytes = FOCUS_MAX_BODY) {
  if (!r) return null;
  if (!r.body || typeof r.body.getReader !== "function") {
    try { await r.body?.cancel?.(); } catch { /* bỏ qua lỗi đóng luồng phản hồi */ }
    return null;
  }
  let reader;
  try {
    reader = r.body.getReader();
  } catch {
    try { await r.body.cancel?.(); } catch { /* bỏ qua lỗi đóng luồng phản hồi */ }
    return null;
  }
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const buf = value instanceof Uint8Array ? value : Buffer.from(value);
      size += buf.byteLength;
      if (size > maxBytes) {
        try { await reader.cancel(); } catch { /* bỏ qua lỗi đóng luồng phản hồi */ }
        return null;
      }
      chunks.push(buf);
    }
  } catch {
    try { await reader.cancel(); } catch { /* bỏ qua lỗi đóng luồng phản hồi */ }
    return null;
  } finally {
    try { reader.releaseLock?.(); } catch { /* bỏ qua */ }
  }
  try {
    return JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
  } catch {
    return null;
  }
}

// V1.14 + V1.15.1: bản mở thứ hai gọi POST /local/focus để bản đang chạy tự mở lại trang mà không thoát.
// Trả { status, instance }:
// - status: "none" | "stale" | "focused" | "focused_no_browser" | "quitting" (409) | "unsupported" (404/405 bản cũ) | "error"
// - instance: { pid, port, quit_key } đã dùng để gọi, hoặc null khi "none".
export async function requestFocus(dataDir, { fetchImpl = fetch, timeoutMs = 5000, isAlive = alive, self = process.pid } = {}) {
  const inst = readInstance(dataDir);
  if (!inst || inst.pid === self || !isAlive(inst.pid)) return { status: "none", instance: null };
  const instance = { pid: inst.pid, port: inst.port, quit_key: inst.quit_key };
  let r;
  try {
    // SEC-02: không theo chuyển hướng khi gửi khóa cục bộ.
    r = await fetchImpl(`http://127.0.0.1:${instance.port}/local/focus`, {
      method: "POST",
      redirect: "manual",
      headers: { [QUIT_HEADER]: instance.quit_key, host: `127.0.0.1:${instance.port}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err?.name === "TimeoutError" || err?.name === "AbortError") return { status: "error", instance };
    // SEC-03: không có gì nghe ở cổng cũ: instance.json cũ (app đã chết, PID bị dùng lại). Không chặn bản mới.
    return { status: "stale", instance };
  }
  if (r?.status === 200) {
    const body = await readFocusBody(r);
    const status = body && typeof body === "object" && body.opened === false ? "focused_no_browser" : "focused";
    return { status, instance };
  }
  try { await r?.body?.cancel?.(); } catch { /* bỏ qua lỗi đóng luồng phản hồi */ }
  if (r?.status === 409) return { status: "quitting", instance };
  if (r?.status === 404 || r?.status === 405) return { status: "unsupported", instance };
  return { status: "error", instance };
}
