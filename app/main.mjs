// Điểm vào app (WP-07). Chạy: tools\...\node.exe app/main.mjs
// Chỉ bind 127.0.0.1, cổng do hệ điều hành chọn (hoặc ORCHESTRA_PORT). In ra URL kèm token phiên trong fragment.
import path from "node:path";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createAppServer } from "./core/server.mjs";
import { buildApp, resolveInstance } from "./core/app.mjs";
import { resolveDataDir, isInside } from "./core/datadir.mjs";
import { applyFeatureEnv } from "./core/features.mjs";
import { acquireLock, clearInstance, newQuitKey, requestFocus, requestQuit, writeInstance } from "./core/instance.mjs";

const selfFile = fileURLToPath(import.meta.url);
const here = path.dirname(selfFile);

function resolveSystemRoot(env = process.env) {
  const raw = env.SystemRoot === undefined ? "C:\\Windows" : env.SystemRoot;
  if (typeof raw !== "string") return null;
  const trimmed = raw.replace(/\\+$/, "");
  if (!/^[A-Za-z]:\\[^\x00-\x1f\/:*?"<>|]+$/.test(trimmed)) return null;
  const parts = trimmed.slice(3).split("\\");
  if (parts.some((p) => !p || p === "." || p === "..")) return null;
  return trimmed;
}

function defaultProcessStartTime() {
  return new Date(Date.now() - Math.round(process.uptime() * 1000)).toISOString();
}

export function traySpawnSpec({
  appDir = here, port, pid, startTime = defaultProcessStartTime(), env = process.env,
} = {}) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new RangeError("TRAY_PORT");
  if (!Number.isInteger(pid) || pid < 1) throw new RangeError("TRAY_PID");
  if (typeof startTime !== "string" || !startTime.trim() || !Number.isFinite(Date.parse(startTime))) {
    throw new RangeError("TRAY_START_TIME");
  }
  const sysRoot = resolveSystemRoot(env);
  if (!sysRoot) throw new RangeError("TRAY_SYSTEM_ROOT");
  const scriptPath = path.resolve(appDir, "tray", "tray.ps1");
  const command = path.win32.join(sysRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return {
    command,
    scriptPath,
    args: [
      "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
      "-File", scriptPath, "-Port", String(port), "-Pid", String(pid), "-StartTime", startTime,
    ],
    options: { shell: false, stdio: ["pipe", "ignore", "pipe"], windowsHide: true },
  };
}

export function trayRestoreSpec({ appDir = here, env = process.env } = {}) {
  const sysRoot = resolveSystemRoot(env);
  if (!sysRoot) throw new RangeError("TRAY_SYSTEM_ROOT");
  const scriptPath = path.resolve(appDir, "tray", "tray.ps1");
  const command = path.win32.join(sysRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return {
    command,
    scriptPath,
    args: [
      "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
      "-File", scriptPath, "-RestoreOnly",
    ],
    options: { shell: false, stdio: "ignore", windowsHide: true },
  };
}

function logTrayWarnings(stderr, log) {
  const maxLines = 50;
  const maxLength = 500;
  let line = "";
  let lines = 0;
  const flush = () => {
    if (lines >= maxLines) return;
    lines++;
    const msg = line.replace(/\r$/, "").slice(0, maxLength);
    if (msg) log({ level: "warn", source: "tray", msg });
    line = "";
  };
  stderr.setEncoding("utf8");
  stderr.on("data", (chunk) => {
    let start = 0;
    while (start < chunk.length && lines < maxLines) {
      const newline = chunk.indexOf("\n", start);
      const end = newline === -1 ? chunk.length : newline;
      // Chừa một ký tự để xử lý CRLF khi dòng vừa chạm giới hạn.
      line += chunk.slice(start, Math.min(end, start + maxLength + 1 - line.length));
      if (newline === -1) break;
      flush();
      start = newline + 1;
    }
  });
  stderr.once("end", () => { if (line) flush(); });
  stderr.on("error", () => {});
  stderr.unref?.();
}

export function startTray({
  appDir = here, port, pid = process.pid, quitKey, startTime = defaultProcessStartTime(),
  platform = process.platform, env = process.env,
  spawnImpl = spawn, exists = existsSync, log = () => {}, isQuitting = () => false,
  maxRestarts = 1, restoreTimeoutMs = 10000,
} = {}) {
  if (platform !== "win32" || env.ORCHESTRA_NO_TRAY === "1") return null;
  if (typeof quitKey !== "string" || !quitKey || /[\r\n]/.test(quitKey)) {
    log({ level: "warn", msg: "Thieu hoac sai khoa khay he thong; giu cua so console." });
    return null;
  }
  let spec, restoreSpec;
  try {
    spec = traySpawnSpec({ appDir, port, pid, startTime, env });
    restoreSpec = trayRestoreSpec({ appDir, env });
  } catch (err) {
    log({ level: "warn", msg: `Khong bat duoc khay he thong (${err?.message ?? "cau hinh sai"}); giu cua so console.` });
    return null;
  }
  if (!exists(spec.scriptPath)) {
    log({ level: "warn", msg: `Khong thay file khay he thong ${spec.scriptPath}; giu cua so console.` });
    return null;
  }
  if (env.WT_SESSION) {
    log({ level: "warn", msg: "Dang chay trong Windows Terminal/ConPTY; cua so nhat ky khong an duoc." });
  }

  let restarts = 0;
  const runRestore = (afterRestore) => {
    let restoreChild = null;
    try {
      restoreChild = spawnImpl(restoreSpec.command, restoreSpec.args, restoreSpec.options);
    } catch (err) {
      log({ level: "warn", msg: `Khong khoi phuc duoc cua so console (${err?.code ?? err?.message ?? "loi"}); khong khoi dong lai khay.` });
      return;
    }
    if (!restoreChild) {
      log({ level: "warn", msg: "Khong khoi phuc duoc cua so console (khong tao duoc tien trinh); khong khoi dong lai khay." });
      return;
    }
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      try { restoreChild.kill?.(); } catch { /* bỏ qua lỗi dừng helper */ }
      log({ level: "warn", msg: `Khoi phuc cua so console qua han (${restoreTimeoutMs}ms); da dung helper va khong khoi dong lai khay.` });
    }, restoreTimeoutMs);
    timer.unref?.();
    const finish = (ok, reason) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (ok) {
        afterRestore?.();
      } else {
        log({ level: "warn", msg: `Khoi phuc cua so console that bai (${reason}); khong khoi dong lai khay.` });
      }
    };
    restoreChild.once?.("error", (err) => finish(false, err?.code ?? err?.message ?? "error"));
    restoreChild.once?.("exit", (code, signal) => {
      if (!signal && (code === 0 || code === 2)) {
        finish(true);
      } else {
        const detail = signal ? `signal ${signal}` : `exit ${code}`;
        finish(false, detail);
      }
    });
    restoreChild.unref?.();
  };

  const launch = () => {
    let child;
    try {
      child = spawnImpl(spec.command, spec.args, spec.options);
    } catch (err) {
      log({ level: "warn", msg: `Khong bat duoc khay he thong (${err?.code ?? err?.message ?? "loi"}); giu cua so console.` });
      return null;
    }
    if (child?.stdin) {
      child.stdin.on?.("error", () => {});
      child.stdin.end?.(`${quitKey}\n`);
    }
    if (child?.stderr) logTrayWarnings(child.stderr, log);
    let handled = false;
    child?.once?.("error", (err) => {
      if (handled || isQuitting()) return;
      handled = true;
      log({ level: "warn", msg: `Khong bat duoc khay he thong (${err?.code ?? err?.message ?? "error"}); giu cua so console.` });
    });
    child?.once?.("exit", (code, signal) => {
      if (handled || isQuitting()) return;
      handled = true;
      const detail = signal ? `signal ${signal}` : `exit ${code}`;
      log({ level: "warn", msg: `Khay he thong da thoat (${detail}); khoi phuc cua so console.` });
      const canRestart = restarts < maxRestarts;
      runRestore(() => {
        if (canRestart && !isQuitting()) {
          restarts++;
          launch();
        }
      });
    });
    child?.unref?.();
    return child;
  };

  return launch();
}

export function openBrowser(url, { platform = process.platform, env = process.env, spawnImpl = spawn, log = null, onError = null } = {}) {
  if (platform !== "win32" || env.ORCHESTRA_NO_BROWSER === "1") return false;
  let failed = false;
  const reportFailure = (err) => {
    if (failed) return;
    failed = true;
    if (typeof log === "function") {
      const code = typeof err?.code === "string" && err.code ? err.code : "unknown";
      try {
        log({ level: "warn", msg: `Khong mo duoc trinh duyet (${code})` });
      } catch { /* bỏ qua lỗi ghi log */ }
    }
    if (typeof onError === "function") {
      try { onError(err); } catch { /* bỏ qua lỗi callback */ }
    }
  };
  try {
    // G3E-04: dòng lệnh chỉ mang mã mở trang dùng một lần, không mang token phiên.
    const child = spawnImpl("rundll32.exe", ["url.dll,FileProtocolHandler", url], { detached: true, stdio: "ignore", windowsHide: true });
    child?.on?.("error", reportFailure);
    child?.on?.("exit", (code, signal) => {
      if (code === 0 && !signal) return;
      const detail = signal ? `signal_${signal}` : `exit_${code ?? "unknown"}`;
      reportFailure(Object.assign(new Error(`Khong mo duoc trinh duyet (${detail})`), {
        code: detail,
        exitCode: code ?? null,
        signal: signal ?? null,
      }));
    });
    child?.unref?.();
    return true;
  } catch (err) {
    reportFailure(err);
    /* không mở được thì Owner mở từ biểu tượng khay */
    return false;
  }
}

export const NO_BROWSER_STDOUT =
  "AI Orchestra dang chay nhung ban dang chay khong tu mo duoc trinh duyet (thuong la ban kiem tra chay o che do khong mo trinh duyet). Bam dup bieu tuong AI Orchestra o khay he thong (goc phai duoi man hinh) de mo trang, hoac dong ban dang chay (Task Manager > Details > AI-Orchestra.exe > End task) roi mo lai.";

const NO_BROWSER_DIALOG_VI =
  "AI Orchestra đang chạy nhưng bản đang chạy không tự mở được trình duyệt (thường là bản kiểm tra chạy ở chế độ không mở trình duyệt). Bấm đúp biểu tượng AI Orchestra ở khay hệ thống (góc phải dưới màn hình) để mở trang, hoặc đóng bản đang chạy (Task Manager > Details > AI-Orchestra.exe > End task) rồi mở lại.";

export const INITIAL_OPEN_DIALOG_VI =
  "AI Orchestra đang chạy nhưng không tự mở được trình duyệt. Bấm đúp biểu tượng AI Orchestra ở khay hệ thống (góc phải dưới) để mở trang.";

export function showMessageDialog(message, {
  title = "AI Orchestra",
  platform = process.platform,
  env = process.env,
  spawnImpl = spawn,
} = {}) {
  if (platform !== "win32" || env?.ORCHESTRA_NO_DIALOG === "1") return false;
  const sysRoot = resolveSystemRoot(env);
  if (!sysRoot) return false;
  const psQuote = (s) => `'${String(s).replace(/'/g, "''")}'`;
  const script = `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.MessageBox]::Show(${psQuote(message)}, ${psQuote(title)})`;
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  const command = path.win32.join(sysRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  try {
    const child = spawnImpl(
      command,
      ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encoded],
      { detached: true, stdio: "ignore", windowsHide: true, shell: false },
    );
    child?.on?.("error", () => {});
    child?.unref?.();
    return true;
  } catch {
    return false;
  }
}

function notifyDialog(message, {
  title = "AI Orchestra",
  platform = process.platform,
  env = process.env,
  spawnImpl = spawn,
  dialogImpl = showMessageDialog,
} = {}) {
  if (platform !== "win32" || env?.ORCHESTRA_NO_DIALOG === "1") return false;
  return dialogImpl(message, { title, platform, env, spawnImpl });
}

export function openInitialBrowser(launchUrl, {
  open = null,
  dialogImpl = showMessageDialog,
  platform = process.platform,
  env = process.env,
  spawnImpl = spawn,
  log = null,
} = {}) {
  if (env?.ORCHESTRA_NO_BROWSER === "1") return false;
  let dialogShown = false;
  const warnDialog = () => {
    if (dialogShown) return;
    dialogShown = true;
    notifyDialog(INITIAL_OPEN_DIALOG_VI, { title: "AI Orchestra", platform, env, spawnImpl, dialogImpl });
  };
  let opened = false;
  try {
    const fn = typeof open === "function"
      ? open
      : (u) => openBrowser(u, { platform, env, spawnImpl, log, onError: warnDialog });
    opened = fn(launchUrl) === true;
  } catch (err) {
    opened = false;
    if (typeof log === "function") {
      const code = typeof err?.code === "string" && err.code ? err.code : "unknown";
      try { log({ level: "warn", msg: `Khong mo duoc trinh duyet (${code})` }); } catch { /* bỏ qua lỗi ghi log */ }
    }
  }
  if (!opened) warnDialog();
  return opened;
}

const STARTUP_EXIT_VI = Object.freeze({
  quitting: {
    code: "STARTUP_QUITTING_TIMEOUT",
    msg: "Không mở được AI Orchestra: bản trước đang thoát quá thời gian chờ (30 giây). Thử mở lại sau hoặc đóng bản trước trong Task Manager > Details > AI-Orchestra.exe.",
  },
  refused: {
    code: "STARTUP_PREV_RUNNING",
    msg: "Không mở được AI Orchestra: bản trước vẫn đang chạy. Đóng bản trước (nút Thoát app hoặc Task Manager > Details > AI-Orchestra.exe) rồi mở lại.",
  },
  timeout: {
    code: "STARTUP_PREV_TIMEOUT",
    msg: "Không mở được AI Orchestra: bản trước không thoát kịp. Đóng bản trước (nút Thoát app hoặc Task Manager > Details > AI-Orchestra.exe) rồi mở lại.",
  },
  locked: {
    code: "STARTUP_LOCKED",
    msg: "Không mở được AI Orchestra: đang có một lần mở khác khởi động cùng lúc. Hãy chờ vài giây rồi thử lại.",
  },
  changed: {
    code: "STARTUP_INSTANCE_CHANGED",
    msg: "Không mở được AI Orchestra: bản đang chạy vừa thay đổi trong lúc khởi động. Hãy thử mở lại.",
  },
});

export function startupExitDialog(startup) {
  const item = STARTUP_EXIT_VI[startup?.prev] ?? {
    code: "STARTUP_FOCUS_ERROR",
    msg: "Không mở được AI Orchestra: không kết nối hoặc xác thực được với bản đang chạy. Đóng bản trước (nút Thoát app hoặc Task Manager > Details > AI-Orchestra.exe) rồi mở lại.",
  };
  return `${item.msg} (Mã lỗi: ${item.code})`;
}

function safeErrorCode(err) {
  const rawCode = typeof err?.code === "string" ? err.code.trim() : "";
  if (/^[A-Za-z][A-Za-z0-9_.-]{1,38}$/.test(rawCode)) return rawCode;
  const msg = String(err?.message ?? "");
  const prefix = /^([A-Z][A-Z0-9_]{2,38})(?::|\s|$)/.exec(msg)?.[1];
  if (prefix) return prefix;
  const name = typeof err?.name === "string" ? err.name.trim() : "";
  if (/^[A-Za-z][A-Za-z0-9_]{1,38}$/.test(name) && name !== "Error") return name;
  return "STARTUP_ERROR";
}

export function formatStartupErrorDialog(err) {
  const code = safeErrorCode(err);
  if (code === "EADDRINUSE") {
    return `Không khởi động được AI Orchestra: cổng mạng đang được chương trình khác sử dụng. Hãy đóng chương trình chiếm cổng hoặc đổi ORCHESTRA_PORT rồi mở lại. (Mã lỗi: ${code})`;
  }
  if (code === "EACCES" || code === "EPERM") {
    return `Không khởi động được AI Orchestra: không có quyền truy cập cổng mạng hoặc thư mục dữ liệu. (Mã lỗi: ${code})`;
  }
  if (err instanceof SyntaxError || code === "SyntaxError"
      || /CORRUPT|SQLITE|DASH_FILE|CONFIG|ACCOUNT_STORE|DISTRO_STORE|JSON/i.test(code)) {
    return `Không khởi động được AI Orchestra: tệp dữ liệu bị hỏng hoặc không đọc được. Kiểm tra thư mục dữ liệu rồi mở lại. (Mã lỗi: ${code})`;
  }
  return `Không khởi động được AI Orchestra. Hãy thử mở lại hoặc kiểm tra thư mục dữ liệu. (Mã lỗi: ${code})`;
}

export function reportStartupFailure(err, {
  writeErr = (s) => process.stderr.write(s),
  dialogImpl = showMessageDialog,
  platform = process.platform,
  env = process.env,
  spawnImpl = spawn,
} = {}) {
  const code = safeErrorCode(err);
  writeErr(`AI Orchestra khong khoi dong duoc (${code}): ${err?.message ?? String(err)}\n`);
  const dialogMessage = formatStartupErrorDialog(err);
  notifyDialog(dialogMessage, { title: "AI Orchestra", platform, env, spawnImpl, dialogImpl });
  return { code, dialogMessage };
}

export function focusInstance(launchUrl, {
  write = (s) => process.stdout.write(s),
  open = (u) => openBrowser(u, { log }),
  log = () => {},
  isQuitting = () => false,
} = {}) {
  if (isQuitting()) return false;
  write(`AI Orchestra dang chay: da mo lai trang (link dung mot lan, trong 10 phut).\n${launchUrl}\n`);
  const opened = open(launchUrl) === true;
  log({ level: "info", msg: "Mo lai trang theo yeu cau ban mo thu hai" });
  return opened;
}

function normalizeFocusResult(raw) {
  if (typeof raw === "string") return { status: raw, instance: null };
  if (raw && typeof raw === "object" && typeof raw.status === "string") {
    return { status: raw.status, instance: raw.instance ?? null };
  }
  return { status: "error", instance: null };
}

export function decideStartup(focusResult) {
  const { status } = normalizeFocusResult(focusResult);
  if (status === "focused") return "exit_focused";
  if (status === "focused_no_browser") return "exit_no_browser";
  if (status === "quitting") return "wait_quitting";
  if (status === "unsupported") return "fallback_quit";
  if (status === "none" || status === "stale") return "start";
  return "exit_error";
}

export async function resolveExistingInstance(dataDir, {
  lockImpl = acquireLock,
  focusImpl = requestFocus,
  quitImpl = requestQuit,
  write = (s) => process.stdout.write(s),
  platform = process.platform,
  env = process.env,
  spawnImpl = spawn,
  dialogImpl = showMessageDialog,
  lockWaitMs = 10000,
  quittingWaitMs = 30000,
} = {}) {
  for (let attempt = 0; attempt < 2; attempt++) {
    // L114-02: thử giữ khóa trước (waitMs 0). Giữ được khóa nghĩa là không có AO nào chạy: khởi động luôn, bỏ qua instance.json cũ.
    const fastLock = await lockImpl(dataDir, { waitMs: 0 });
    if (fastLock?.ok) {
      return { action: "start", prev: "none", lock: fastLock };
    }

    const focus = normalizeFocusResult(await focusImpl(dataDir));
    const decision = decideStartup(focus);
    if (decision === "exit_focused") {
      write("AI Orchestra da chay san: da mo lai trang cua ban dang chay.\n");
      return { action: "exit", code: 0, prev: "focused" };
    }
    if (decision === "exit_no_browser") {
      write(`${NO_BROWSER_STDOUT}\n`);
      notifyDialog(NO_BROWSER_DIALOG_VI, { title: "AI Orchestra", platform, env, spawnImpl, dialogImpl });
      return { action: "exit", code: 0, prev: "focused_no_browser" };
    }
    if (decision === "wait_quitting") {
      // L114-01: bản đang chạy đang thoát (409); chờ khóa tối đa 30 giây rồi khởi động bình thường.
      const waitLock = await lockImpl(dataDir, {
        waitMs: quittingWaitMs,
        ignoreInstance: focus.instance ?? true,
      });
      if (waitLock?.ok) {
        return { action: "start", prev: "quitting", lock: waitLock };
      }
      write("Khong mo ban moi vi ban AI Orchestra truoc dang thoat qua han cho (30 giay) hoac da co ban khac giu khoa. Thu mo lai sau hoac dong ban truoc (Task Manager > Details > AI-Orchestra.exe).\n");
      return { action: "exit", code: 3, prev: "quitting" };
    }
    if (decision === "exit_error") {
      write("Khong mo ban moi vi khong ket noi/xac thuc duoc voi ban AI Orchestra dang chay. Dong ban truoc (nut Thoat app, hoac Task Manager > Details > AI-Orchestra.exe) roi mo lai.\n");
      return { action: "exit", code: 3, prev: focus.status };
    }
    if (decision === "fallback_quit") {
      // L114-03: chỉ gọi requestQuit nếu instance.json hiện tại vẫn đúng pid+port+quit_key vừa dò.
      const prev = await quitImpl(dataDir, focus.instance ? { expect: focus.instance } : {});
      if (prev === "changed") {
        if (attempt === 0) continue;
        write("Ban AI Orchestra dang chay vua thay doi trong luc khoi dong. Thu mo lai.\n");
        return { action: "exit", code: 3, prev: "changed" };
      }
      if (prev !== "none" && prev !== "stale") {
        write(`Ban AI Orchestra truoc dang chay ngam: ${prev === "quit" ? "da yeu cau thoat, da thoat" : "khong thoat duoc (" + prev + ")"}.\n`);
      }
      // SEC-03: bản trước chưa thoát (từ chối hoặc quá thời gian) thì KHÔNG mở bản mới, giữ nguyên instance.json của bản trước.
      if (prev === "refused" || prev === "timeout") {
        write("Khong mo ban moi vi ban truoc van con chay. Dong ban truoc (nut Thoat app, hoac Task Manager > Details > AI-Orchestra.exe) roi mo lai.\n");
        return { action: "exit", code: 3, prev };
      }
      const waitLock = await lockImpl(dataDir, { waitMs: lockWaitMs });
      if (waitLock?.ok) return { action: "start", prev, lock: waitLock };
      write("AI Orchestra dang duoc mo o cua so khac (vua bam mo hai lan?). Dung cua so do; cua so nay tu dong.\n");
      return { action: "exit", code: 3, prev: "locked" };
    }
    // decision === "start" (khóa đang bị giữ nhưng focus trả "none" hoặc "stale": bản cũ vừa xóa instance.json đang thoát, hoặc hai bản mở cùng lúc).
    const waitLock = await lockImpl(dataDir, { waitMs: lockWaitMs });
    if (waitLock?.ok) return { action: "start", prev: focus.status, lock: waitLock };
    write("AI Orchestra dang duoc mo o cua so khac (vua bam mo hai lan?). Dung cua so do; cua so nay tu dong.\n");
    return { action: "exit", code: 3, prev: "locked" };
  }
  write("Ban AI Orchestra dang chay vua thay doi trong luc khoi dong. Thu mo lai.\n");
  return { action: "exit", code: 3, prev: "changed" };
}

export async function main({
  env = process.env,
  platform = process.platform,
  spawnImpl = spawn,
  dialogImpl = showMessageDialog,
  write = (s) => process.stdout.write(s),
  writeErr = (s) => process.stderr.write(s),
  exit = (code) => process.exit(code),
  resolveExisting = null,
  applyFeatures = applyFeatureEnv,
  buildAppImpl = buildApp,
  createServerImpl = null,
  writeInstanceImpl = writeInstance,
  clearInstanceImpl = clearInstance,
  startTrayImpl = startTray,
  openImpl = null,
  registerSignals = true,
} = {}) {
  let instanceLock = null;
  let app = null;
  let server = null;
  try {
    // G1-04(3): dữ liệu (và thư mục ghế) mặc định nằm NGOÀI repo, vì repo có CLAUDE.md/.claude mà CLI dò ngược lên sẽ nạp.
    // Guard chặn mở ghế nếu thư mục cha của vùng ghế có file cấu hình CLI (SEAT_PARENT_CONFIG).
    const { dataDir, explicit } = resolveDataDir(env, path.resolve(here, ".."));
    const port = Number(env.ORCHESTRA_PORT || 0);

    // Tên tiến trình trong Task Manager dễ nhận.
    if (registerSignals) process.title = "AI Orchestra";
    // V1.14 + L114-01..03: thử giữ khóa trước (waitMs 0); chỉ khi khóa đang bị giữ mới gọi /local/focus.
    // Khóa đã lấy giữ tới hết tiến trình (hệ điều hành tự nhả).
    const startup = resolveExisting
      ? await resolveExisting(dataDir)
      : await resolveExistingInstance(dataDir, { write, platform, env, spawnImpl, dialogImpl });
    if (startup.action === "exit") {
      if (startup.code !== 0) {
        notifyDialog(startupExitDialog(startup), { title: "AI Orchestra", platform, env, spawnImpl, dialogImpl });
      }
      return exit(startup.code);
    }
    const prev = startup.prev;
    instanceLock = startup.lock;

    applyFeatures(dataDir, env);
    const instance = resolveInstance(env);
    const quitKey = newQuitKey();
    // A14-g fix1: khóa riêng cho khay hệ thống (gửi qua stdin, không ghi vào instance.json);
    // tách khỏi quitKey trong instance.json (chỉ dùng cho /local/quit của bản mới và bộ cài/bộ gỡ).
    const trayKey = newQuitKey();
    let quitting = false;
    const quit = async (why) => {
      if (quitting) return; quitting = true;
      app.log({ level: "info", msg: `Thoat app (${why})` });
      try { await app.shutdown(); } catch { /* vẫn thoát */ }
      clearInstanceImpl(dataDir, process.pid);
      await server.close(); app.close(); exit(0);
    };
    app = buildAppImpl({ dataDir, env, instance });
    const focus = (launchUrl) => focusInstance(launchUrl, { write, log: app.log, isQuitting: () => quitting });
    server = createServerImpl
      ? createServerImpl({ uiDir: path.join(here, "ui"), routes: app.routes, onLog: app.log, quitKey, trayKey, onQuit: quit, onFocus: focus, isQuitting: () => quitting, instance })
      : createAppServer({ uiDir: path.join(here, "ui"), routes: app.routes, onLog: app.log, quitKey, trayKey, onQuit: quit, onFocus: focus, isQuitting: () => quitting, instance });
    app.attach(server);
    app.onQuit(quit);
    const { url, port: boundPort } = await server.listen(port);
    writeInstanceImpl(dataDir, { pid: process.pid, port: boundPort, quitKey });
    startTrayImpl({ port: boundPort, pid: process.pid, quitKey: trayKey, platform, env, spawnImpl, log: app.log, isQuitting: () => quitting });
    if (prev === "quit") app.log({ level: "warn", msg: `Khoi dong: ban truoc dang chay ngam, ket qua yeu cau thoat: ${prev}` });
    else if (prev === "stale") app.log({ level: "warn", msg: "Khoi dong: tep instance.json cu khong con ban nao nghe (stale), da bo qua" });
    // Chỉ in URL ra stdout (nếu chạy từ terminal / chuyển hướng); không ghi URL (có token) vào file log.
    // V1.3 (G3E-04): in link mở trang bằng mã dùng MỘT lần (hết hạn sau 10 phút), không in token phiên.
    void url;
    write(`${instance === "staging" ? "Bản STAGING\n" : ""}AI Orchestra dang chay tren may nay. Trinh duyet se tu mo; neu khong, bam dup bieu tuong AI Orchestra o khay he thong hoac mo link duoi (link dung mot lan, trong 10 phut).\nTat app: bam nut "Thoat app" tren trang hoac menu o bieu tuong khay he thong.\n${server.origin}/#launch=${server.newLaunchCode(600000)}\n`);
    // Tự mở trình duyệt mặc định đúng trang (URL chỉ mang mã dùng một lần trong fragment, không vào log hay hộp thoại).
    // Tắt bằng ORCHESTRA_NO_BROWSER=1 (test, chạy bản sao dữ liệu).
    openInitialBrowser(`${server.origin}/#launch=${server.newLaunchCode()}`, {
      open: openImpl, dialogImpl, platform, env, spawnImpl, log: app.log,
    });
    app.log({ level: "info", msg: `Khoi dong, du lieu tai ${dataDir}` });
    if (explicit && isInside(dataDir, path.resolve(here, ".."))) app.log({ level: "warn", msg: "ORCHESTRA_DATA_DIR nam trong repo (chi dung cho test)" });

    if (registerSignals) {
      process.on("SIGINT", () => quit("Ctrl+C"));
      process.on("SIGTERM", () => quit("SIGTERM"));
      process.on("SIGHUP", () => quit("dong cua so"));
      process.on("exit", () => { void instanceLock; clearInstanceImpl(dataDir, process.pid); });
    }
    return { app, server, port: boundPort };
  } catch (err) {
    try { await server?.close?.(); } catch { /* bỏ qua lỗi đóng */ }
    try { app?.close?.(); } catch { /* bỏ qua lỗi đóng */ }
    try { await instanceLock?.close?.(); } catch { /* bỏ qua lỗi nhả khóa */ }
    reportStartupFailure(err, { writeErr, dialogImpl, platform, env, spawnImpl });
    return exit(1);
  }
}

const sameFile = (a, b) => process.platform === "win32"
  ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()
  : path.resolve(a) === path.resolve(b);
const isMain = (process.argv[1] && sameFile(process.argv[1], selfFile))
  || Boolean(process.getBuiltinModule?.("node:sea")?.isSea?.());
if (isMain) await main();
