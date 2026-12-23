import { readFileSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { a24Enabled, allowedModel, EFFORT_ALLOW, PL_VENDORS } from "./dash.mjs";
import {
  AGY_PRINT_STDIN_PREFIX, assertWsMount, cgroupCleanup, CODEX_DISABLE_ARGS, CODEX_DISABLE_FEATURES,
  newTag, normalizeAccount, SHARED_CLI_BIN, stopWrapper, WS_MOUNT_ROOT,
} from "./pty.mjs";
import { HeadTailCapture, TURN_LOG_STREAM_LIMIT } from "./turn-log.mjs";
import { readUsage } from "./token-usage.mjs";
import { EVIDENCE_NOTICE } from "./evidence.mjs";
import { vendorsOf } from "./vendor.mjs";
import { claudeSettings, mcpAllowed, reachArgs } from "./reach.mjs";

export { AGY_PRINT_STDIN_PREFIX, CODEX_DISABLE_ARGS, CODEX_DISABLE_FEATURES };

const STDOUT_LIMIT = 1024 * 1024;
const STDERR_LIMIT = 64 * 1024;
const PROMPT_LIMIT = 64 * 1024;
const WORKDIR_RE = /^\/home\/seat\/work\/[a-z0-9][a-z0-9._-]{0,63}$/;
const MANAGED_WORKDIR_RE = /^\/run\/ao-ws\/[0-9a-f]{16}$/;
const MODE_FLAGS = new Set(["--permission-mode", "--mode"]);
// A26-0a: cặp tham số khóa công cụ web; vị trí do assertSafeArgv ép.
const WEB_LOCK_CLAUDE = Object.freeze(["--disallowedTools", "WebFetch,WebSearch"]);
const WEB_LOCK_CODEX = Object.freeze(["-c", 'web_search="disabled"']);
// A29 C10: người dùng mở tìm web cho lượt kế hoạch. Tải trang trực tiếp (WebFetch) vẫn tắt.
const WEB_OPEN_CLAUDE = Object.freeze(["--disallowedTools", "WebFetch", "--allowedTools", "WebSearch"]);
const WEB_OPEN_CODEX = Object.freeze(["-c", 'web_search="live"']);
// Bản CLI đã chứng minh tắt được web, theo hãng (PL đo 2026-12-20 trên orch-acme: claude 2.1.345 với cờ khóa,
// sự kiện init không còn WebSearch/WebFetch; không cờ thì có WebSearch). Codex chưa đo được (hết credit) nên rỗng.
// Bảng chỉ đổi bằng sửa mã; runnerArgv/plArgv không nhận bảng từ bên gọi (OpenAI API rà A26-0a).
export const WEB_LOCK_PROVEN = Object.freeze({ anthropic: Object.freeze(["2.1.345"]), openai: Object.freeze(["0.177.4", "0.179.0"]) });
// A29 cli_proof: người dùng chấp nhận bản CLI chưa có hồ sơ (unproven) thì chỉ bỏ phép so phiên bản; cờ tắt web vẫn luôn gửi.
export function assertWebLockProven(provider, cliVersion, proven = WEB_LOCK_PROVEN) {
  const list = typeof provider === "string" && proven !== null && typeof proven === "object" && Object.hasOwn(proven, provider)
    ? proven[provider] : null;
  if (!Array.isArray(list) || typeof cliVersion !== "string" || !list.includes(cliVersion)) {
    throw new Error("A26_WEB_LOCK_UNPROVEN");
  }
}
export const FORBIDDEN = Object.freeze([
  "--dangerously-skip-permissions",
  "bypassPermissions",
  "danger-full-access",
  "--dangerously-bypass-approvals-and-sandbox",
  "--yolo",
  "apiKeyHelper",
]);

export const CLI_PATHS = Object.freeze({
  anthropic: "/home/seat/.local/bin/claude",
  openai: "/home/seat/.local/bin/codex",
  google: "/home/seat/.local/bin/agy",
});
export const SHARED_CLI_PATHS = Object.freeze({
  anthropic: `${SHARED_CLI_BIN}/claude`,
  openai: `${SHARED_CLI_BIN}/codex`,
  google: `${SHARED_CLI_BIN}/agy`,
});
const cliPath = (provider, managed) => (managed ? SHARED_CLI_PATHS : CLI_PATHS)[provider];
export const cliPathForAccount = (provider, account) => cliPath(provider, account?.origin === "ao_managed" || account?.isManaged === true);
const CLI_BINS = Object.freeze({
  anthropic: "claude",
  openai: "codex",
  google: "agy",
});
const CLAUDE_SETTINGS = '{"sandbox":{"enabled":true},"env":{"DISABLE_AUTOUPDATER":"1"}}';
const CLAUDE_SETTINGS_LEN = CLAUDE_SETTINGS.length;

// QUOTA-2 R13: Claude và Codex đọc thẳng stdin; agy nhận đề bài qua stdin tới wrapper để dựng --print= trong WSL.
export const PROMPT_VIA = Object.freeze({ anthropic: "stdin", openai: "stdin", google: "wrapper-stdin" });

const ALLOWED_CONFIG_VALUES = new Set(
  EFFORT_ALLOW.filter(Boolean).map((effort) => "model_reasoning_effort=" + effort),
);
const DEFAULT_WSL_DEFS = JSON.parse(
  readFileSync(new URL("../../seatdefs/wsl.json", import.meta.url), "utf8"),
);
export const CLI_REQUIRED_FLAGS = Object.freeze({
  anthropic: Object.freeze(["-p", "--output-format", "--permission-mode", "--model", "--effort"]),
  openai: Object.freeze(["exec", "--disable", "--ephemeral", "-s", "-C", "-m", "-c"]),
  google: Object.freeze(["--mode", "--sandbox", "--print-timeout", "--print", "--model", "--effort", "--output-format"]),
});

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isValidWorkdir(workdir, managed = false) {
  if (typeof workdir !== "string" || workdir.includes("..")) return false;
  return managed ? MANAGED_WORKDIR_RE.test(workdir) : WORKDIR_RE.test(workdir);
}

// Cây nháp kế hoạch (<nguồn>.plan) không phải repo Git nên Codex đòi --skip-git-repo-check; mọi WO khác vẫn cấm cờ này.
const isPlanDraft = (workdir, { webLock, coder, managed }) => webLock === true && coder && !managed
  && typeof workdir === "string" && workdir.endsWith(".plan");

function isValidTimeoutArg(arg) {
  if (typeof arg !== "string" || !/^[1-9]\d*s$/.test(arg)) return false;
  const sec = Number(arg.slice(0, -1));
  return Number.isInteger(sec) && sec >= 10 && sec <= 14_400;
}

function isValidPrompt(prompt) {
  return typeof prompt === "string" && prompt.length > 0 && !prompt.includes("\0") &&
    Buffer.byteLength(prompt) <= PROMPT_LIMIT;
}

function isValidAgyPrintStdinArg(arg) {
  if (typeof arg !== "string" || !arg.startsWith(AGY_PRINT_STDIN_PREFIX)) return false;
  const raw = arg.slice(AGY_PRINT_STDIN_PREFIX.length);
  if (!/^[1-9]\d{0,4}$/.test(raw)) return false;
  const bytes = Number(raw);
  return Number.isInteger(bytes) && bytes >= 1 && bytes <= PROMPT_LIMIT;
}

export function agyPrintStdinArg(prompt) {
  if (!isValidPrompt(prompt) || prompt.trimStart().startsWith("/")) {
    throw new Error("RUNNER_ARGS: agy prompt");
  }
  return AGY_PRINT_STDIN_PREFIX + Buffer.byteLength(prompt, "utf8");
}

function isValidClaudeSettingsJson(raw) {
  if (typeof raw !== "string" || !raw.length || raw.includes("\0")) return false;
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return false; }
  if (!isPlainObject(parsed)) return false;
  const keys = Object.keys(parsed);
  if (keys.length !== 2 || !Object.hasOwn(parsed, "sandbox") || !Object.hasOwn(parsed, "env")) return false;
  const { sandbox, env } = parsed;
  if (!isPlainObject(sandbox) || !isPlainObject(env)) return false;
  const sandboxKeys = Object.keys(sandbox);
  const envKeys = Object.keys(env);
  if (sandboxKeys.length !== 1 || sandboxKeys[0] !== "enabled" || sandbox.enabled !== true) return false;
  if (envKeys.length !== 1 || envKeys[0] !== "DISABLE_AUTOUPDATER" || env.DISABLE_AUTOUPDATER !== "1") return false;
  // Chặn khóa trùng (JSON.parse ghi đè khóa trùng) và chuỗi thoát bất thường.
  return raw.replace(/\s+/g, "").length === CLAUDE_SETTINGS_LEN;
}

// Cây repo mẫu gắn chỉ đọc trong phiên (pty.mjs, quarantine-fetch QV_VIEW).
const PLAN_QV_VIEW = "/var/lib/ao-qview";
// Chỉ: [nguồn dự án] hoặc [nguồn dự án, PLAN_QV_VIEW]; nguồn là thư mục dự án hợp lệ, không phải cây .plan.
function validReadDirs(dirs) {
  return Array.isArray(dirs) && dirs.length <= 2 && dirs.every((d) => typeof d === "string")
    && (dirs.length === 0 || (isValidWorkdir(dirs[0]) && !dirs[0].endsWith(".plan")
      && (dirs.length === 1 || dirs[1] === PLAN_QV_VIEW)));
}

function isValidClaudeSandboxArgs(sandbox) {
  return Array.isArray(sandbox) && sandbox.length === 2 &&
    sandbox[0] === "--settings" && isValidClaudeSettingsJson(sandbox[1]);
}

export function assertNoForbiddenArgs(argv, end = argv?.length) {
  if (!Array.isArray(argv) || !Number.isInteger(end) || end < 0 || end > argv.length) {
    throw new Error("RUNNER_FORBIDDEN");
  }
  for (let index = 0; index < end; index++) {
    const arg = argv[index];
    if (typeof arg !== "string") throw new Error("RUNNER_FORBIDDEN");
    const low = arg.toLowerCase();
    // A26-0a: --search của Codex bật web, luôn chặn.
    if (FORBIDDEN.some((flag) => arg.includes(flag)) || low === "--enable" || low.startsWith("--enable=")
        || low === "--search" || low.startsWith("--search=")) {
      throw new Error("RUNNER_FORBIDDEN");
    }
  }
}

// V1.7: khuôn lượt chat của Trưởng dự án, tách khỏi khuôn của WO. Lệch một phần tử là từ chối.
function assertPlArgv(argv, provider, projectDir, managed = false, overviewSummary = false, webLock = false, webOpen = false) {
  const sandbox = argv[argv.indexOf("--settings") + 1];
  const head = provider === "anthropic"
    ? ["-p", "--output-format", "stream-json", "--verbose", "--no-session-persistence", "--restricted", "--strict-mcp-config",
      "--permission-mode", "plan", ...(overviewSummary ? ["--tools", ""] : plTools(projectDir, webLock && webOpen)), "--settings", sandbox]
    : [...CODEX_DISABLE_ARGS, ...(overviewSummary ? ["--ask-for-approval", "never"] : []),
      "exec", "--ephemeral", "--skip-git-repo-check", "-s", "read-only", "-C", managed ? projectDir : PL_DIR, ...(webLock ? (webOpen ? WEB_OPEN_CODEX : WEB_LOCK_CODEX) : [])];
  const rest = argv.slice(1 + head.length);
  const tail = provider === "anthropic" ? [] : ["-"];
  const [modelFlag, effortFlag, effortPrefix] = provider === "anthropic" ? ["--model", "--effort", ""] : ["-m", "-c", "model_reasoning_effort="];
  const validDir = overviewSummary && !managed ? projectDir === PL_DIR : isValidWorkdir(projectDir, managed);
  const ok = PL_VENDORS.includes(provider) && validDir && argv[0] === cliPath(provider, managed)
    && head.every((arg, index) => argv[index + 1] === arg) && (provider !== "anthropic" || isValidClaudeSettingsJson(sandbox));
  if (rest[0] === modelFlag && rest[1] && allowedModel(provider, rest[1])) rest.splice(0, 2);
  if (rest[0] === effortFlag && rest[1]?.startsWith(effortPrefix) && rest[1] !== effortPrefix
      && EFFORT_ALLOW.includes(rest[1].slice(effortPrefix.length))) rest.splice(0, 2);
  if (!ok || rest.length !== tail.length || rest.some((arg, index) => arg !== tail[index])) throw new Error("RUNNER_FORBIDDEN");
  assertNoForbiddenArgs(argv);
}

// D-148 (Owner 2026-12-14 23:08Z "duyệt agy auto"): chỉ agy ở vai người viết được dùng
// `--mode auto`, và bắt buộc đi liền `--sandbox`. Mọi CLI và vai khác vẫn bị chặn `auto`.
export function assertSafeArgv(argv, providerOrOpts, roleArg) {
  const provider = typeof providerOrOpts === "object" && providerOrOpts !== null
    ? (Object.hasOwn(providerOrOpts, "provider") ? providerOrOpts.provider : undefined)
    : providerOrOpts;
  const role = typeof providerOrOpts === "object" && providerOrOpts !== null
    ? (Object.hasOwn(providerOrOpts, "role") ? providerOrOpts.role : undefined)
    : roleArg;
  const promptOpt = typeof providerOrOpts === "object" && providerOrOpts !== null && Object.hasOwn(providerOrOpts, "prompt")
    ? providerOrOpts.prompt
    : undefined;
  const managed = Boolean(typeof providerOrOpts === "object" && providerOrOpts !== null && providerOrOpts.managed);
  const a24 = typeof providerOrOpts === "object" && providerOrOpts !== null && Object.hasOwn(providerOrOpts, "a24")
    ? Boolean(providerOrOpts.a24)
    : a24Enabled();
  // A26-0a: chỉ đúng `true` mới bật khóa web.
  const webLock = typeof providerOrOpts === "object" && providerOrOpts !== null && providerOrOpts.webLock === true;
  if (webLock && provider === "google") throw new Error("RUNNER_FORBIDDEN");
  // A29-5: phần mở thêm của dự án (tên miền, MCP) và tìm web khi lập kế hoạch; không bao giờ đi cùng nhau.
  const opts = typeof providerOrOpts === "object" && providerOrOpts !== null ? providerOrOpts : {};
  const reach = opts.reach ?? null, webOpen = opts.webOpen === true;
  if ((reach && (webLock || role === "pl")) || (webOpen && !webLock)) throw new Error("RUNNER_FORBIDDEN");
  const extraArgs = reachArgs(provider, reach, role === "coder");
  // A26: thư mục đọc thêm của lượt viết kế hoạch Claude (nguồn chỉ đọc, kho repo mẫu); chỉ coder có khóa web.
  const readDirs = typeof providerOrOpts === "object" && providerOrOpts !== null && providerOrOpts.readDirs !== undefined
    ? providerOrOpts.readDirs : [];
  if (!validReadDirs(readDirs) || (readDirs.length && (!webLock || role !== "coder"
    || provider !== "anthropic" || managed))) throw new Error("RUNNER_FORBIDDEN");
  if (!Array.isArray(argv) || argv.some((arg) => typeof arg !== "string") ||
      typeof provider !== "string" || !Object.hasOwn(CLI_PATHS, provider) ||
      (role !== "coder" && role !== "auditor" && role !== "pl")) {
    throw new Error("RUNNER_FORBIDDEN");
  }
  if (role === "pl") return assertPlArgv(argv, provider, providerOrOpts?.projectDir, managed, providerOrOpts?.overviewSummary === true, webLock, providerOrOpts?.webOpen === true);
  const coder = role === "coder";
  let i = 0;
  let webLockAt = -1, extraAt = -1;
  const expect = (value) => {
    if (argv[i] !== value) throw new Error("RUNNER_FORBIDDEN");
    i++;
  };
  expect(cliPath(provider, managed));
  let checkEnd = argv.length;
  switch (provider) {
    case "anthropic": {
      expect("-p");
      expect("--output-format");
      expect("json");
      expect("--no-session-persistence");
      expect("--permission-mode");
      expect(coder ? "acceptEdits" : "plan");
      expect("--settings");
      if (reach?.shell ? argv[i] !== claudeSettings(CLAUDE_SETTINGS, reach) : !isValidClaudeSettingsJson(argv[i])) throw new Error("RUNNER_FORBIDDEN");
      i++;
      for (const arg of extraArgs) expect(arg);
      if (webLock) for (const arg of webOpen ? WEB_OPEN_CLAUDE : WEB_LOCK_CLAUDE) expect(arg);
      for (const dir of readDirs) { expect("--add-dir"); expect(dir); }
      if (argv[i] === "--model") {
        const model = argv[i + 1];
        if (!model || !allowedModel("anthropic", model)) throw new Error("RUNNER_FORBIDDEN");
        i += 2;
      }
      if (argv[i] === "--effort") {
        const effort = argv[i + 1];
        if (!effort || !EFFORT_ALLOW.includes(effort)) throw new Error("RUNNER_FORBIDDEN");
        i += 2;
      }
      if (i !== argv.length) throw new Error("RUNNER_FORBIDDEN");
      break;
    }
    case "openai": {
      for (const arg of CODEX_DISABLE_ARGS) expect(arg);
      expect("exec");
      expect("--ephemeral");
      if (managed || isPlanDraft(argv[argv.indexOf("-C") + 1], { webLock, coder, managed })) expect("--skip-git-repo-check");
      expect("-s");
      expect(coder ? "workspace-write" : "read-only");
      expect("-C");
      if (!isValidWorkdir(argv[i], managed)) throw new Error("RUNNER_FORBIDDEN");
      i++;
      if (webLock) {
        webLockAt = i;
        for (const arg of webOpen ? WEB_OPEN_CODEX : WEB_LOCK_CODEX) expect(arg);
      }
      extraAt = i;
      for (const arg of extraArgs) expect(arg);
      if (argv[i] === "-m") {
        const model = argv[i + 1];
        if (!model || !allowedModel("openai", model)) throw new Error("RUNNER_FORBIDDEN");
        i += 2;
      }
      if (argv[i] === "-c") {
        const cfg = argv[i + 1];
        if (typeof cfg !== "string" || !ALLOWED_CONFIG_VALUES.has(cfg)) throw new Error("RUNNER_FORBIDDEN");
        i += 2;
      }
      expect("-");
      if (i !== argv.length) throw new Error("RUNNER_FORBIDDEN");
      break;
    }
    case "google": {
      expect("--mode");
      expect(coder ? "auto" : "plan");
      expect("--sandbox");
      expect("--print-timeout");
      if (!isValidTimeoutArg(argv[i])) throw new Error("RUNNER_FORBIDDEN");
      i++;
      if (argv[i] === "--model") {
        const model = argv[i + 1];
        if (!model || !allowedModel("google", model, { a24 })) throw new Error("RUNNER_FORBIDDEN");
        i += 2;
      }
      if (a24 || argv[i] === "--output-format") {
        expect("--output-format");
        expect("stream-json");
      }
      if (argv[i] === "--effort") {
        const effort = argv[i + 1];
        if (!effort || !EFFORT_ALLOW.includes(effort)) throw new Error("RUNNER_FORBIDDEN");
        i += 2;
      }
      const printArg = argv[i];
      if (typeof printArg !== "string") throw new Error("RUNNER_FORBIDDEN");
      if (printArg.startsWith("--print=")) {
        const prompt = printArg.slice("--print=".length);
        if (!isValidPrompt(prompt) || prompt.trimStart().startsWith("/")) throw new Error("RUNNER_FORBIDDEN");
        // Phần tử cuối là --print=<prompt>; dữ liệu prompt có thể nhắc tới tên cờ cấm.
        checkEnd = argv.length - 1;
      } else if (isValidAgyPrintStdinArg(printArg)) {
        if (promptOpt !== undefined) {
          const expectedBytes = Number(printArg.slice(AGY_PRINT_STDIN_PREFIX.length));
          if (!isValidPrompt(promptOpt) || promptOpt.trimStart().startsWith("/")
              || Buffer.byteLength(promptOpt, "utf8") !== expectedBytes) {
            throw new Error("RUNNER_FORBIDDEN");
          }
        }
        checkEnd = argv.length;
      } else {
        throw new Error("RUNNER_FORBIDDEN");
      }
      i++;
      if (i !== argv.length) throw new Error("RUNNER_FORBIDDEN");
      break;
    }
  }

  // Lớp thứ hai: giữ danh sách FORBIDDEN và bất biến cờ chế độ/-c trên mọi đối số không phải prompt.
  assertNoForbiddenArgs(argv, checkEnd);
  const agyAuto = provider === "google" && coder &&
    argv[0] === cliPath("google", managed) && argv[1] === "--mode" && argv[2] === "auto" && argv[3] === "--sandbox";
  let seenMode = false;
  let seenConfig = false;
  for (let index = 0; index < checkEnd; index++) {
    const arg = argv[index];
    const low = arg.toLowerCase();
    if (low === "--enable" || low.startsWith("--enable=") || low.includes("features.")) {
      throw new Error("RUNNER_FORBIDDEN");
    }
    const mode = MODE_FLAGS.has(arg.split("=", 1)[0]);
    if (mode && (seenMode || arg.includes("=") || (argv[index + 1] === "auto" && !(agyAuto && index === 1)))) {
      throw new Error("RUNNER_FORBIDDEN");
    }
    if (extraAt >= 0 && index >= extraAt && index < extraAt + extraArgs.length) continue; // đã được expect đúng từng giá trị
    if (index === webLockAt) {
      // Cặp khóa web đã được expect đúng vị trí và giá trị; bỏ qua cả giá trị.
      index++;
      continue;
    }
    if (arg === "-c") {
      const value = argv[index + 1];
      if (seenConfig || typeof value !== "string" || !ALLOWED_CONFIG_VALUES.has(value)) {
        throw new Error("RUNNER_FORBIDDEN");
      }
      seenConfig = true;
    } else if (arg.startsWith("-c") || arg === "--config" || arg.startsWith("--config=")) {
      throw new Error("RUNNER_FORBIDDEN");
    }
    seenMode ||= mode;
  }
}

export function runnerArgv({ defs, provider, role, workdir, timeoutSec, prompt, model = "", effort = "", account = null, a24, webLock = false, cliVersion, unproven = false, readDirs = [], reach = null, webOpen = false }) {
  if (reach && webLock) throw new Error("RUNNER_FORBIDDEN");
  // Nguồn đọc thêm phải đúng là nguồn của cây nháp đang chạy (workdir = nguồn + ".plan").
  if (!validReadDirs(readDirs) || (readDirs.length && workdir !== readDirs[0] + ".plan")) throw new Error("RUNNER_FORBIDDEN");
  // A26-0a: fail-closed trước khi dựng argv; google không có cờ tắt web đã chứng minh.
  if (webLock === true) {
    if (provider === "google") throw new Error("A26_WEB_LOCK_UNPROVEN");
    if (unproven !== true) assertWebLockProven(provider, cliVersion);
  }
  const acct = normalizeAccount(account);
  const managed = Boolean(acct?.isManaged);
  const a24On = a24 !== undefined ? Boolean(a24) : a24Enabled();
  if (typeof provider !== "string" || !Object.hasOwn(PROMPT_VIA, provider) ||
      (role !== "coder" && role !== "auditor")) throw new Error("RUNNER_ARGS: provider or role");
  if (!isValidWorkdir(workdir, managed)) {
    throw new Error("RUNNER_ARGS: workdir");
  }
  if (!Number.isInteger(timeoutSec) || timeoutSec < 10 || timeoutSec > 14_400) {
    throw new Error("RUNNER_ARGS: timeout");
  }
  if (!isValidPrompt(prompt)) throw new Error("RUNNER_ARGS: prompt");
  // Prompt bắt đầu bằng `/` (kể cả sau khoảng trắng đầu) có thể kích hoạt slash command trên agy; AO luôn đặt tiêu đề cố định.
  if (provider === "google" && prompt.trimStart().startsWith("/")) throw new Error("RUNNER_ARGS: agy prompt");
  if (!allowedModel(provider, model, { a24: a24On })) throw new Error("RUNNER_ARGS: model");
  if (typeof effort !== "string" || !EFFORT_ALLOW.includes(effort)) {
    throw new Error("RUNNER_ARGS: effort");
  }

  const cli = defs?.clis?.[provider];
  if (typeof cli?.bin !== "string" || cli.bin !== CLI_BINS[provider]) {
    throw new Error("RUNNER_ARGS: CLI");
  }
  const argv = [cliPath(provider, managed)];
  const coder = role === "coder";
  switch (provider) {
    case "anthropic": {
      if (!isValidClaudeSandboxArgs(cli.sandbox_args)) {
        throw new Error("RUNNER_ARGS: sandbox_args");
      }
      argv.push("-p", "--output-format", "json", "--no-session-persistence",
        "--permission-mode", coder ? "acceptEdits" : "plan",
        ...(reach?.shell ? ["--settings", claudeSettings(CLAUDE_SETTINGS, reach)] : cli.sandbox_args), ...reachArgs(provider, reach, coder),
        ...(webLock === true ? (webOpen ? WEB_OPEN_CLAUDE : WEB_LOCK_CLAUDE) : []), ...readDirs.flatMap((dir) => ["--add-dir", dir]));
      if (model) argv.push("--model", model);
      if (effort) argv.push("--effort", effort);
      break;
    }
    case "openai":
      argv.push(...CODEX_DISABLE_ARGS, "exec", "--ephemeral", ...(managed || isPlanDraft(workdir, { webLock, coder, managed }) ? ["--skip-git-repo-check"] : []),
        "-s", coder ? "workspace-write" : "read-only", "-C", workdir, ...(webLock === true ? (webOpen ? WEB_OPEN_CODEX : WEB_LOCK_CODEX) : []),
        ...reachArgs(provider, reach, coder));
      if (model) argv.push("-m", model);
      if (effort) argv.push("-c", "model_reasoning_effort=" + effort);
      argv.push("-");
      break;
    case "google":
      // Không thêm --disable-slash-commands: agy 1.5.31 báo cờ này làm --mode plan mất tác dụng (vai rà mất chỉ đọc).
      argv.push("--mode", coder ? "auto" : "plan", "--sandbox",
        "--print-timeout", timeoutSec + "s");
      if (model) argv.push("--model", model);
      // V1.25.2: chữ thường của agy không in số token; stream-json có.
      argv.push("--output-format", "stream-json");
      // agy từ chối khi đuôi model (…-high) khác --effort; model Owner chọn thắng mức của loại việc.
      if (effort) argv.push("--effort", /-(low|medium|high|xhigh)$/.exec(model)?.[1] ?? effort);
      // QUOTA-2 R13/A7: kiểm đối số đầy đủ với --print=<đề bài>, rồi trả đối số đánh dấu để wrapper đọc từ stdin.
      assertSafeArgv([...argv, "--print=" + prompt], { provider, role, managed, a24: a24On, webLock: webLock === true });
      argv.push(agyPrintStdinArg(prompt));
      break;
  }
  assertSafeArgv(argv, { provider, role, managed, a24: a24On, webLock: webLock === true, webOpen, reach, ...(provider === "google" ? { prompt } : {}),
    ...(readDirs.length ? { readDirs } : {}) });
  return argv;
}

// QUOTA-2 B6, V1.7 R10, A3-02: lệnh đọc hạn mức và trạng thái đăng nhập chạy trong thư mục trống do root giữ (0555), ngoài /home/seat/work.
export const READ_DIR = "/var/lib/ao-limits";
const READ_ARGS = Object.freeze({
  usage: Object.freeze({
    anthropic: (defs) => ["-p", "--output-format", "json", "--no-session-persistence", "--permission-mode", "plan",
      ...defs.clis.anthropic.sandbox_args],
    openai: () => [...CODEX_DISABLE_ARGS, "app-server"],
    google: () => ["usage", "--json"],
  }),
  login: Object.freeze({
    anthropic: () => ["auth", "status"],
    openai: () => ["login", "status"],
    google: () => ["login", "--status"],
  }),
});
// Codex chỉ được gọi hai phương thức này: không mở thread, không có lượt model.
const READ_INPUT = Object.freeze({
  anthropic: "/usage",
  openai: [
    { id: 1, method: "initialize", params: { clientInfo: { name: "ai-orchestra", title: "AI Orchestra", version: "1.7" } } },
    { method: "initialized" },
    { id: 2, method: "account/rateLimits/read", params: { excludeResetCreditDetails: true } },
  ].map((message) => JSON.stringify(message) + "\n").join(""),
});
const isReadRole = (role) => Object.hasOwn(READ_ARGS, role ?? "");
function readArgv({ defs, provider, workdir, role, managed = false }) {
  if (!Object.hasOwn(CLI_PATHS, provider) || (managed ? !isValidWorkdir(workdir, true) : (workdir !== READ_DIR && !isValidWorkdir(workdir)))
      || defs?.clis?.[provider]?.bin !== CLI_BINS[provider]
      || (provider === "anthropic" && !isValidClaudeSandboxArgs(defs.clis.anthropic.sandbox_args))) {
    throw new Error("RUNNER_ARGS: " + role);
  }
  const argv = [cliPath(provider, managed), ...READ_ARGS[role][provider](defs)];
  assertNoForbiddenArgs(argv);
  return argv;
}

// V1.7 R13, R15: Trưởng dự án. Khuôn riêng, không nới khuôn của WO: chỉ đọc, đứng ở thư mục trống do root giữ, đọc dự án qua --add-dir.
// Claude: --restricted giữ công cụ đọc tệp trong hai thư mục đó và bỏ qua cấu hình của người dùng, của dự án.
// Thư mục cha /var/lib do root giữ, nên ghế không đổi được tên này thành thứ khác; cũng không trùng tên dự án nào.
export const PL_DIR = "/var/lib/ao-pl";
export const PL_TOOLS = Object.freeze(["Read", "Grep", "Glob"]);
// A29 C10: lượt hỏi và rà kế hoạch khi người dùng cho tìm web. Chỉ thêm tìm kiếm, không thêm tải trang.
export const PL_WEB_TOOLS = Object.freeze([...PL_TOOLS, "WebSearch"]);
const plTools = (projectDir, webOpen) => ["--add-dir", projectDir, "--tools", (webOpen ? PL_WEB_TOOLS : PL_TOOLS).join(","), ...(webOpen ? ["--allowedTools", "WebSearch"] : [])];
export function plArgv({ defs, provider, workdir, projectDir, prompt, model = "", effort = "", account = null, overviewSummary = false, webLock = false, webOpen = false, cliVersion, unproven = false }) {
  // A26-0a: fail-closed trước khi dựng argv.
  if (webLock === true) {
    if (provider === "google") throw new Error("A26_WEB_LOCK_UNPROVEN");
    if (unproven !== true) assertWebLockProven(provider, cliVersion);
  }
  const acct = normalizeAccount(account);
  const managed = Boolean(acct?.isManaged);
  const pDir = overviewSummary || managed ? (projectDir ?? workdir) : projectDir;
  if (!PL_VENDORS.includes(provider) || defs?.clis?.[provider]?.bin !== CLI_BINS[provider]) throw new Error("RUNNER_ARGS: pl provider");
  if (managed ? (!isValidWorkdir(workdir, true) || pDir !== workdir)
    : (workdir !== PL_DIR || (overviewSummary ? pDir !== PL_DIR : !isValidWorkdir(projectDir)))) throw new Error("RUNNER_ARGS: pl workdir");
  if (!isValidPrompt(prompt) || prompt.trimStart().startsWith("/")) throw new Error("RUNNER_ARGS: prompt");
  if (!allowedModel(provider, model)) throw new Error("RUNNER_ARGS: model");
  if (!EFFORT_ALLOW.includes(effort)) throw new Error("RUNNER_ARGS: effort");
  const argv = [cliPath(provider, managed)];
  if (provider === "anthropic") {
    const { sandbox_args: sandbox } = defs.clis.anthropic;
    if (!isValidClaudeSandboxArgs(sandbox)) throw new Error("RUNNER_ARGS: sandbox_args");
    argv.push("-p", "--output-format", "stream-json", "--verbose", "--no-session-persistence", "--restricted", "--strict-mcp-config",
      "--permission-mode", "plan", ...(overviewSummary ? ["--tools", ""] : plTools(pDir, webLock === true && webOpen)), ...sandbox);
    if (model) argv.push("--model", model);
    if (effort) argv.push("--effort", effort);
  } else {
    argv.push(...CODEX_DISABLE_ARGS, ...(overviewSummary ? ["--ask-for-approval", "never"] : []),
      "exec", "--ephemeral", "--skip-git-repo-check", "-s", "read-only", "-C", workdir, ...(webLock === true ? (webOpen ? WEB_OPEN_CODEX : WEB_LOCK_CODEX) : []));
    if (model) argv.push("-m", model);
    if (effort) argv.push("-c", "model_reasoning_effort=" + effort);
    argv.push("-");
  }
  assertSafeArgv(argv, { provider, role: "pl", projectDir: pDir, managed, overviewSummary, webLock: webLock === true, webOpen: webOpen === true });
  return argv;
}

const isCodexLimitReply = (line) => parseOutputJson(line ?? "")?.id === 2;

function stripAnsi(text) {
  return String(text ?? "").replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");
}

const SECTION_HEADING_RE = /^[A-Z][A-Za-z0-9 _-]*:\s*$/;
const OPTION_HEADING_RE = /^(?:Options|Flags|Arguments):\s*$/i;
const COMMAND_HEADING_RE = /^(?:Commands|Subcommands|Available subcommands):\s*$/i;
const FLAG_TOKEN = "--?[A-Za-z0-9][A-Za-z0-9_-]*(?:(?:=|\\[=)[^\\s,]+)?";
const FLAG_LIST_RE = new RegExp("^(" + FLAG_TOKEN + "(?:,\\s+" + FLAG_TOKEN + ")*)");
const FLAG_DECL_RE = new RegExp(
  "^" + FLAG_TOKEN + "(?:,\\s+" + FLAG_TOKEN + ")*(?:\\s+(?:<[^>]+>|\\[[^\\]]+\\]|[A-Z][A-Z0-9_|-]*)\\.{0,3})*$",
);

function hasCliFlag(helpText, flag) {
  const lines = String(helpText ?? "").split(/\r?\n/);
  if (!flag.startsWith("-")) {
    const hasHeading = lines.some((line) => COMMAND_HEADING_RE.test(line));
    let inSection = !hasHeading;
    for (const line of lines) {
      if (SECTION_HEADING_RE.test(line)) {
        if (hasHeading) inSection = COMMAND_HEADING_RE.test(line);
        continue;
      }
      if (!inSection) continue;
      const indent = line.match(/^ */)[0].length;
      if (indent > 6) continue;
      const rest = line.slice(indent);
      if (!rest || rest.startsWith("-")) continue;
      const head = rest.split(/\s{2,}/, 1)[0].trim();
      if (head === flag || (head.startsWith(flag + " ") && /^(?:<[^>]+>|\[[^\]]+\])/.test(head.slice(flag.length + 1)))) {
        return true;
      }
    }
    return false;
  }

  const hasHeading = lines.some((line) => OPTION_HEADING_RE.test(line));
  let inSection = !hasHeading;
  let inDescIndent = null;
  for (const line of lines) {
    if (SECTION_HEADING_RE.test(line)) {
      if (hasHeading) inSection = OPTION_HEADING_RE.test(line);
      inDescIndent = null;
      continue;
    }
    if (!inSection) continue;
    const indent = line.match(/^ */)[0].length;
    const rest = line.slice(indent);
    if (!rest) {
      inDescIndent = null;
      continue;
    }
    if (inDescIndent !== null && indent >= inDescIndent) continue;
    inDescIndent = null;
    if (indent <= 6 && rest.startsWith("-")) {
      const head = rest.split(/\s{2,}/, 1)[0].trim();
      if (FLAG_DECL_RE.test(head)) {
        const declPart = head.match(FLAG_LIST_RE)?.[1] ?? "";
        const flags = declPart.split(/,\s+/).map((tok) => tok.split(/[=[]/, 1)[0]);
        if (flags.includes(flag)) return true;
        continue;
      }
    }
    if (indent > 0) inDescIndent = indent;
  }
  return false;
}

function probeStatus(res) {
  if (!res) return { status: "error", text: null };
  if (typeof res === "string") return { status: "ok", text: stripAnsi(res) };
  const out = String(res.out ?? "");
  const err = String(res.err ?? "");
  const code = res.code;
  if (code === 0 || (code === 141 && Buffer.byteLength(out) >= 65536)) {
    return { status: "ok", text: stripAnsi(err ? out + "\n" + err : out) };
  }
  if (code === 124 || code === 137) return { status: "timeout", text: null };
  return { status: "error", text: null };
}

export function parseCliDrift(outputs = {}, defs = DEFAULT_WSL_DEFS) {
  const results = [];
  for (const provider of Object.keys(CLI_REQUIRED_FLAGS)) {
    const cli = defs?.clis?.[provider];
    const pinned = typeof cli?.pinned === "string" ? cli.pinned : null;
    const raw = outputs?.[provider];
    if (raw?.has === false) {
      results.push({ provider, pinned, found: null, status: "absent", missing_flags: [] });
      continue;
    }
    const ver = probeStatus(raw?.version);
    const help = probeStatus(raw?.help);
    const execHelp = provider === "openai" ? probeStatus(raw?.execHelp) : null;
    const checks = execHelp ? [ver, help, execHelp] : [ver, help];
    const found = ver.text ? (ver.text.match(/\d+\.\d+\.\d+/)?.[0] ?? null) : null;
    if (checks.some((c) => c.status === "timeout")) {
      results.push({ provider, pinned, found, status: "timeout", missing_flags: [] });
      continue;
    }
    if (checks.some((c) => c.status !== "ok")) {
      results.push({ provider, pinned, found, status: "error", missing_flags: [] });
      continue;
    }
    const helpText = help.text ?? "";
    const execHelpText = execHelp?.text ?? "";
    const required = CLI_REQUIRED_FLAGS[provider];
    const missing = required.filter((flag) => {
      if (provider === "openai") {
        return flag === "exec" || flag === "--disable" ? !hasCliFlag(helpText, flag) : !hasCliFlag(execHelpText, flag);
      }
      return !hasCliFlag(helpText, flag);
    });
    results.push({ provider, pinned, found, status: "ok", missing_flags: missing });
  }
  return results;
}

// F8 (L3): CLI nhận --disable nhưng không biết tên tính năng ("Unknown feature flag: remote_plugin").
const CODEX_UNKNOWN_FEATURE_RE = new RegExp(String.raw`\b(?:(?:unknown|unrecognized|invalid|unsupported) feature(?: (?:flag|name|key))?[:\s]+|invalid value )['"\x60]?(?:${CODEX_DISABLE_FEATURES.join("|")})\b`, "i");
const NET_DENY_LINE =/^ORCH_NET_DENY=[a-z0-9.:-]{1,260}\r?$/;
// WO-SEC-1 (vòng 2, R9): nhận diện lời gọi kết nối MCP ngay trong luồng stderr Codex (từ đầu dòng)
// và trong JSON kết quả của Claude (tên công cụ bắt đầu bằng mcp__, kể cả trong permission_denials).
// Claude bị từ chối công cụ thường (Bash, Edit) không phải là gọi kết nối.
const CODEX_MCP_CALL_RE = /^mcp:\s+([A-Za-z0-9_][^\s()]*?(?:\/|\.)[^\s()]*[A-Za-z0-9_-])(?:\s+started(?=$|[\s.,;:])|\s*\(.*\))/;

export function matchCodexConnectorLine(line) {
  if (typeof line !== "string") return null;
  const text = stripAnsi(line).replace(/\r$/, "");
  const m = text.match(CODEX_MCP_CALL_RE);
  return m ? m[1] : null;
}

export function findClaudeConnectorTool(obj) {
  if (!obj || typeof obj !== "object") return null;
  if (Array.isArray(obj.permission_denials)) {
    const mcp = obj.permission_denials
      .map((item) => (typeof item === "string" ? item : item?.tool_name ?? item?.name ?? item?.tool))
      .find((name) => typeof name === "string" && name.startsWith("mcp__"));
    if (mcp) return mcp;
  }
  const stack = [obj];
  const seen = new Set();
  while (stack.length) {
    const cur = stack.pop();
    if (!cur || typeof cur !== "object" || seen.has(cur)) continue;
    seen.add(cur);
    if (Array.isArray(cur)) {
      for (const item of cur) stack.push(item);
      continue;
    }
    for (const key of ["tool_name", "name", "tool"]) {
      if (typeof cur[key] === "string" && cur[key].startsWith("mcp__")) {
        return cur[key];
      }
    }
    for (const [k, v] of Object.entries(cur)) {
      if (k === "result" && typeof v === "string") continue;
      if (v && typeof v === "object") stack.push(v);
    }
  }
  return null;
}
// F8 (L5): khi kết quả Claude vượt trần và không đọc được như JSON, dò tên công cụ ngay trên chữ thô, theo từng mẩu.
// Chữ trong lời đáp nằm trong chuỗi JSON nên dấu nháy đã bị thoát (\"), không khớp mẫu này.
// G7: chỉ nhận ba trường tên công cụ và permission_denials dạng mảng chuỗi. Mảng chuỗi khác (danh sách công cụ có sẵn) không phải lời gọi.
// Giới hạn đã biết: không thấy tên khi khoảng trắng quanh nó dài quá CLAUDE_RAW_OVERLAP (512 ký tự) và bị chia giữa hai mẩu,
// khi tên viết bằng mã thoát Unicode (\u006dcp__...), hay khi permission_denials có phần đứng trước tên dài hơn mức đó và bị chia mẩu.
const CLAUDE_RAW_TOOL_RE = /"(?:tool_name|name|tool)"\s*:\s*"(mcp__[^"\\]{0,300})"|"permission_denials"\s*:\s*\[\s*(?:"(?!mcp__)[^"\\]{0,300}"\s*,\s*)*"(mcp__[^"\\]{0,300})"/;
const CLAUDE_RAW_OVERLAP = 512;
const QUOTA_CODE =/(?:^429\b|\(429\)|\b(?:http(?: status)?|status(?: code)?|code)\s*(?:[:=]\s*)?429\b|\b(?:RESOURCE_EXHAUSTED|insufficient_quota|rate_limit_exceeded|rate_limit_error)\b)/i;
// "Disk quota exceeded" và "out of memory usage" là lỗi của máy, không phải hết hạn mức tài khoản.
const QUOTA_MESSAGE = /(?<!\bdisk )\b(?:too many requests|(?:hit|reached) your(?: \w+(?:[.'’-]\w+)*){0,3} limit|out of(?: credits|(?! (?:\w+ ){0,2}(?:memory|disk)\b)(?: \w+){0,3} usage)|hit your spend cap set (?:in|by the owner of) your workspace|credit balance is too low|(?:quota|rate[ -]limit|usage limit) (?:reached|exceeded|exhausted)|(?:exceeded|exhausted) (?:your (?:current )?)?quota)\b|\bhas reached its spend limit\.\s*$/i;

function isQuotaMessage(text, allowCode = true) {
  return typeof text === "string" && ((allowCode && QUOTA_CODE.test(text)) || QUOTA_MESSAGE.test(text));
}

function parseOutputJson(text) {
  if (!text.trimStart().startsWith("{")) return undefined;
  try { return JSON.parse(text); } catch { return undefined; }
}

// Trả chuỗi thông báo khi đúng là lỗi hạn mức (QUOTA-2 B2 đọc giờ làm mới từ đó).
function resultQuota(provider, text) {
  const result = parseOutputJson(text);
  if (provider === "google" && result?.status === "ERROR" &&
    typeof result.conversation_id === "string" && result.finished_reason === "error" &&
    isQuotaMessage(result.error)) {
    return result.error;
  }
  if (provider === "anthropic" && result?.is_error === true) {
    const { api_error_status: httpStatus, result: message } = result;
    if (httpStatus === 429 || httpStatus === "429") return typeof message === "string" && message || "429";
    if (typeof message === "string" && isQuotaMessage(message.trimStart().replace(/^API Error:\s*/i, ""), httpStatus == null)) {
      return message;
    }
    if (httpStatus != null) return false;
  }
  // undefined cho phép xét stderr khi JSON chưa xác định được lỗi quota.
  return undefined;
}

class OutputCapture {
  constructor(limit, keepTail = false, onLine) {
    this.buffer = Buffer.allocUnsafe(limit);
    this.length = 0;
    this.keepTail = keepTail;
    this.truncated = false;
    this.onLine = onLine;
    this.decoder = onLine && new StringDecoder("utf8");
    this.line = "";
  }

  write(data) {
    const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const limit = this.buffer.length;
    this.truncated ||= this.length + chunk.length > limit;
    if (this.keepTail) {
      const incoming = chunk.subarray(-limit);
      const start = Math.max(0, this.length + incoming.length - limit);
      this.buffer.copyWithin(0, start, this.length);
      this.length -= start;
      this.length += incoming.copy(this.buffer, this.length);
    } else {
      this.length += chunk.copy(this.buffer, this.length);
    }

    if (this.onLine) this.#readLines(this.decoder.write(chunk));
  }

  #readLines(text) {
    // Đọc từng dòng trước khi phần đầu hoặc đuôi bị cắt.
    for (let start = 0, end; start < text.length; start = end + 1) {
      end = text.indexOf("\n", start);
      const stop = end < 0 ? text.length : end;
      if (this.line !== null) {
        this.line = this.line.length + stop - start <= STDOUT_LIMIT ? this.line + text.slice(start, stop) : null;
      }
      if (end < 0) break;
      this.onLine(this.line);
      this.line = "";
    }
  }

  finishLines() {
    if (!this.onLine) return;
    this.#readLines(this.decoder.end());
    this.onLine(this.line);
  }

  text() {
    const output = this.buffer.subarray(0, this.length);
    if (!this.truncated) return output.toString("utf8");
    if (!this.keepTail) return new StringDecoder("utf8").write(output);
    // The stderr tail can start in the middle of a UTF-8 character.
    let start = 0;
    while (start < output.length && (output[start] & 0xc0) === 0x80) start++;
    return output.subarray(start).toString("utf8");
  }
}

async function waitFor(event, ms) {
  let timer;
  try {
    return await Promise.race([
      event.then(() => true),
      new Promise((resolve) => { timer = setTimeout(() => resolve(false), ms); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// A24: đọc luồng stream-json của agy khi chạy model Claude để lấy model thật từ sự kiện init và chữ trả lời từ result.
export function createAgyStreamTracker() {
  let initSeen = false;
  let initModel = null;
  let initConflict = false;
  let resultSeen = false;
  let resultText = "";
  let resultError = false;
  let quotaError;
  let droppedLine = false;
  const pickErrMsg = (ev) => {
    if (typeof ev.error === "string") return ev.error;
    if (typeof ev.error?.message === "string") return ev.error.message;
    if (typeof ev.message === "string") return ev.message;
    if (typeof ev.result === "string") return ev.result;
    if (typeof ev.response === "string") return ev.response;
    return "";
  };
  const push = (line) => {
    if (line === null) { droppedLine = true; return; }
    if (!line.trim()) return;
    const raw = parseOutputJson(line);
    if (!isPlainObject(raw)) return;
    // agy thật bọc nội dung theo tên sự kiện: {"event":"init","init":{…}}, {"event":"result","result":{…}} (đo 17/12/2026).
    const wrapped = typeof raw.event === "string" && isPlainObject(raw[raw.event]);
    const ev = wrapped ? { ...raw[raw.event], type: raw.event } : raw;
    if (ev.type === "init" || (ev.type === "system" && ev.subtype === "init")) {
      const m = typeof ev.model === "string" && ev.model.length > 0 ? ev.model : null;
      if (!initSeen) { initSeen = true; initModel = m; }
      else if (initModel !== m) { initConflict = true; initModel = null; }
      return;
    }
    if (ev.type === "error") {
      resultError = true;
      const msg = pickErrMsg(ev);
      if (isQuotaMessage(msg)) quotaError = msg;
      return;
    }
    if (ev.type === "result") {
      resultSeen = true;
      const isErr = (wrapped && ev.status !== "SUCCESS") || ev.is_error === true || ev.finished_reason === "error"
        || ev.status === "ERROR" || ev.status === "error"
        || (typeof ev.subtype === "string" && ev.subtype.startsWith("error"));
      if (isErr) {
        resultError = true;
        resultText = "";
        const msg = pickErrMsg(ev);
        if (isQuotaMessage(msg)) quotaError = msg;
        return;
      }
      const txt = typeof ev.result === "string" ? ev.result
        : (typeof ev.response === "string" ? ev.response : null);
      resultText = txt === null ? "" : txt;
    }
  };
  const finish = (pinnedModel = "") => {
    const actualModel = initSeen && !initConflict ? initModel : null;
    const matched = Boolean(actualModel && pinnedModel && actualModel === pinnedModel);
    const vendors = matched ? vendorsOf("google", pinnedModel) : vendorsOf("google", "");
    const okResult = resultSeen && !resultError;
    const text = okResult ? resultText : "";
    const empty = !okResult || !text.trim();
    return {
      init_model: actualModel, has_result: okResult, text, is_error: resultError,
      empty, dropped_line: droppedLine, quota_notice: quotaError, vendors,
      seen: initSeen || resultSeen || resultError,
    };
  };
  return { push, finish };
}

export function parseAgyStreamJson(stdout, pinnedModel = "") {
  const tracker = createAgyStreamTracker();
  for (const line of String(stdout ?? "").split(/\r?\n/)) tracker.push(line);
  return tracker.finish(pinnedModel);
}

function utf8Tail(text, limit) {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= limit) return text;
  const out = buf.subarray(buf.length - limit);
  let start = 0;
  while (start < out.length && (out[start] & 0xc0) === 0x80) start++;
  return out.subarray(start).toString("utf8");
}

function ignoreLateError() {}

export class WoRunner {
  #active = new Map();

  constructor({ run, track = () => {}, untrack = () => {}, turnLog = null, env, onTokens = null } = {}) {
    this.onTokens = onTokens;
    this.run = run && (async (...args) => run(...args));
    this.track = track;
    this.untrack = untrack;
    this.turnLog = turnLog;
    this.env = env;
  }

  async runOnce({ woId, role, provider, distro, defs, prompt, workdir, timeoutMs, spawner,
    model = "", effort = "", projectDir, turnLog, onConnector, onOutputLine, onErrorLine, signal, _testTimeoutMs,
    account = null, wsMode, wsSrc, beforeSpawn, beforeAutoSpawn, withSpawnLock, a24, projectHandoff,
    overviewSummary = false, planRoSrc, planQv, webLock = false, cliVersion, unproven = false, reach = null, webOpen = false, codeMapUsed = false }) {
    if (typeof woId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(woId)) {
      throw new Error("RUNNER_ARGS: woId");
    }
    if (planRoSrc !== undefined && (role !== "coder" || webLock !== true
        || !isValidWorkdir(planRoSrc) || planRoSrc.endsWith(".plan") || workdir !== planRoSrc + ".plan"
        || account?.origin === "ao_managed" || account?.isManaged === true)) {
      throw new Error("RUNNER_FORBIDDEN");
    }
    if (planQv !== undefined && (planRoSrc === undefined || !/^[0-9a-f]{16}$/.test(planQv ?? ""))) throw new Error("RUNNER_FORBIDDEN");
    const acct = normalizeAccount(account, distro, provider);
    const managed = Boolean(acct?.isManaged);
    const a24On = a24 !== undefined ? Boolean(a24) : a24Enabled(this.env ?? process.env);
    const timeoutSec = typeof timeoutMs === "number" ? timeoutMs / 1000 : NaN;
    const reads = isReadRole(role);
    const chats = role === "pl";
    if (overviewSummary && (!chats || !acct?.account_id || !model || projectHandoff || workdir !== PL_DIR
        || projectDir !== undefined || wsSrc !== undefined || Buffer.byteLength(prompt ?? "") > 16 * 1024)) {
      throw new Error("RUNNER_FORBIDDEN");
    }
    const tag = newTag();
    let effectiveWorkdir = workdir, effectiveProjectDir = projectDir, spawnExtra = {};
    if (planRoSrc !== undefined) {
      if (managed || wsMode !== undefined || wsSrc !== undefined) throw new Error("RUNNER_FORBIDDEN");
      spawnExtra = { roSrc: planRoSrc, ...(planQv !== undefined ? { qv: planQv } : {}) };
    } else if (managed) {
      const wantMode = reads || overviewSummary ? "empty" : role === "coder" ? "rw" : "ro";
      if (wsMode !== undefined && wsMode !== wantMode) throw new Error("RUNNER_FORBIDDEN");
      const src = assertWsMount(wantMode, wsSrc);
      effectiveWorkdir = `${WS_MOUNT_ROOT}/${tag}`;
      effectiveProjectDir = chats ? effectiveWorkdir : undefined;
      spawnExtra = { account: acct, wsMode: wantMode, ...(src !== "-" ? { wsSrc: src } : {}) };
    } else if (wsMode !== undefined || wsSrc !== undefined) throw new Error("RUNNER_FORBIDDEN");
    const makeArgv = (input) => reads ? readArgv({ defs, provider, workdir: effectiveWorkdir, role, managed })
      : chats ? plArgv({ defs, provider, workdir: effectiveWorkdir, projectDir: effectiveProjectDir, prompt: input,
        model, effort, account: acct, overviewSummary, webLock, webOpen, cliVersion, unproven })
      : runnerArgv({ defs, provider, role, workdir: effectiveWorkdir, timeoutSec, prompt: input, model, effort, account: acct,
        a24: a24On, webLock, cliVersion, unproven, reach, webOpen, ...(planRoSrc !== undefined && provider === "anthropic"
          ? { readDirs: [planRoSrc, ...(planQv !== undefined ? [PLAN_QV_VIEW] : [])] } : {}) });
    let argv = makeArgv(prompt);
    const deadline = _testTimeoutMs ?? timeoutMs;
    if (!Number.isInteger(deadline) || deadline < 0 || deadline > timeoutMs) {
      throw new Error("RUNNER_ARGS: timer");
    }
    const started = new Date();
    let pid = null;
    let agyQuota = false, lastErrorQuota = false, lastResultQuota;
    let quotaBeforeTokenCount = false, codexTokenFooter = false;
    let connectorTool = null;
    // H3: báo đồng bộ ngay khi thấy lời gọi kết nối, trước mọi bước chờ dọn phiên. Hàm gọi lại lỗi thì vẫn dừng như thường.
    const connectorSeen = (tool) => {
      if (mcpAllowed(reach, tool)) return; // máy chủ người dùng đã cho phép
      connectorTool = tool;
      try {
        onConnector?.(tool);
      } catch {
        // Kết quả lượt vẫn có connector_call, nên WO còn ghi lại một lần nữa sau khi dọn.
      }
      stop(false, { killCgroupNow: true });
    };
    const agyStreamJson = !reads && !chats && provider === "google";
    const agyStream = agyStreamJson ? createAgyStreamTracker() : null;
    const hasJsonResult = provider !== "openai";
    // app-server chạy tới khi đóng stdin: có trả lời rồi mới đóng.
    const holdsStdin = role === "usage" && provider === "openai";
    const stdout = new OutputCapture(STDOUT_LIMIT, false, holdsStdin ? (line) => {
      if (isCodexLimitReply(line)) child.stdin.end();
    } : agyStream ? (line) => {
      agyStream.push(line);
      keepUsage(line);
      // Bản ghi lỗi kiểu cũ của agy (không có "event") vẫn phải nhận ra hết hạn mức.
      if (line !== null && line.trim()) lastResultQuota = resultQuota(provider, line) ?? lastResultQuota;
      if (line === null || line.trim()) onOutputLine?.(line);
    } : hasJsonResult ? (line) => {
      if (line === null || line.trim()) {
        keepUsage(line);
        lastResultQuota = line === null ? undefined : resultQuota(provider, line);
        if (provider === "anthropic" && line !== null && !connectorTool) {
          const hit = findClaudeConnectorTool(parseOutputJson(line));
          if (hit) connectorSeen(hit);
        }
        onOutputLine?.(line);
      }
    } : undefined);
    // Giữ phần đầu cho parser và phần cuối cho chẩn đoán WO; luồng đủ (tối đa 2 MiB) đi vào turn-log.
    const stdoutTail = new OutputCapture(STDERR_LIMIT, true);
    const stdoutLog = new HeadTailCapture(TURN_LOG_STREAM_LIMIT);
    const stderrLog = new HeadTailCapture(TURN_LOG_STREAM_LIMIT);
    const stderr = new OutputCapture(STDERR_LIMIT, true, (line) => {
      const marker = line?.match(/^ORCH_PID=(\d{1,10})\r?$/);
      if (marker) {
        // Dấu chỉ đọc được lúc đã đóng thì không dùng để dừng nữa, và không được đổi số lần dọn lại.
        if (!finished && pid === null && Number(marker[1]) > 0) pid = Number(marker[1]);
        return;
      }
      if (line !== null && NET_DENY_LINE.test(line)) return;
      if (provider === "openai" && !connectorTool && line !== null) {
        const hit = matchCodexConnectorLine(line);
        if (hit) {
          connectorSeen(hit);
          return;
        }
      }
      onErrorLine?.(line);
      const endsTokenFooter = /^\d[\d,.]*\r?$/.test(line) && quotaBeforeTokenCount;
      quotaBeforeTokenCount = false;
      const text = stripAnsi(line);
      if (provider === "google") {
        if (text.startsWith("AGY_ERROR:")) {
          const error = parseOutputJson(text.slice("AGY_ERROR:".length));
          agyQuota = (error?.error_code === 429 || error?.status === "RESOURCE_EXHAUSTED") && String(error.short_error || "429");
        }
      } else if (line === null || text.trim()) {
        quotaBeforeTokenCount = provider === "openai" && /^tokens used\r?$/.test(line) && lastErrorQuota;
        codexTokenFooter = endsTokenFooter;
        const error = text.match(/^(?:API )?error:\s*(.*)/i);
        lastErrorQuota = isQuotaMessage(error?.[1]) && error[1];
      }
    });
    let child, timer, stopping, error;
    let usageLine = null;
    const keepUsage = (line) => { if (line !== null && line.includes('"usage"') && readUsage(provider, { stdout: line })) usageLine = line; };
    let finished = false;
    let childClosed = false;
    let spawnFailed = false;
    let retryCleanup = false;
    let timedOut = false;
    let resolveClose, resolvePid;
    const closed = new Promise((resolve) => { resolveClose = resolve; });
    const pidReady = new Promise((resolve) => { resolvePid = resolve; });
    const rawDecoder = new StringDecoder("utf8");
    let rawTail = "", rawTool = null;
    const readStdout = (data) => {
      stdout.write(data);
      stdoutTail.write(data);
      stdoutLog.write(data);
      if (provider !== "anthropic" || connectorTool) return;
      if (!rawTool) {
        const text = rawTail + rawDecoder.write(data);
        const hit = text.match(CLAUDE_RAW_TOOL_RE);
        rawTool = hit?.[1] ?? hit?.[2] ?? null;
        rawTail = text.slice(-CLAUDE_RAW_OVERLAP);
      }
      if (rawTool && stdout.truncated) connectorSeen(rawTool);
    };
    const readStderr = (data) => {
      stderr.write(data);
      stderrLog.write(data);
      if (pid !== null) resolvePid();
    };
    const finish = (code = null, signal = null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      child?.stdout?.off("data", readStdout);
      child?.stderr?.off("data", readStderr);
      resolvePid();
      resolveClose({ exit_code: code, signal });
    };
    const onClose = (code, signal) => {
      childClosed = true;
      finish(code, signal);
    };
    const onStdinError = (e) => {
      // A CLI that exits before reading its prompt can close the pipe first.
      if (e.code !== "EPIPE") error ??= e.message;
    };
    const kill = (signal) => {
      try { child.kill(signal); } catch (e) { error ??= e.message; }
    };
    const stop = (byTimeout, { killCgroupNow = false } = {}) => {
      if (finished) {
        // V16-GOP G13: dòng báo kết nối cuối không có xuống dòng (finishLines) phải gọi dọn cgroup ngay cả khi finished đã bật, và chờ cả hai kết quả.
        if (killCgroupNow) {
          const killNow = cgroupCleanup(this.run, distro, tag);
          stopping = stopping ? Promise.all([stopping, killNow]) : killNow;
        }
        return;
      }
      if (stopping) {
        // F8 (L4): đang dừng theo đường thường (ví dụ quá giờ) mà thấy lời gọi kết nối thì vẫn tắt cgroup ngay.
        if (killCgroupNow) stopping = Promise.all([stopping, cgroupCleanup(this.run, distro, tag)]);
        return;
      }
      timedOut = byTimeout;
      stopping = (async () => {
        if (killCgroupNow) {
          await cgroupCleanup(this.run, distro, tag);
          if (finished) return;
          if (pid !== null) {
            await stopWrapper(this.run, distro, pid, tag);
            if (await waitFor(closed, 500)) return;
          }
          kill();
          if (await waitFor(closed, 500)) return;
          kill("SIGKILL");
          child.stdin?.destroy();
          child.stdout?.destroy();
          child.stderr?.destroy();
          child.unref?.();
          finish();
          return;
        }
        if (pid === null) await waitFor(pidReady, 5000);
        retryCleanup = pid === null;
        if (finished) return;
        if (!retryCleanup) {
          await stopWrapper(this.run, distro, pid, tag);
          if (await waitFor(closed, 3000)) return;
        }
        kill();
        if (await waitFor(closed, 2000)) return;
        kill("SIGKILL");
        child.stdin?.destroy();
        child.stdout?.destroy();
        child.stderr?.destroy();
        child.unref?.();
        finish();
      })();
    };
    const onChildError = (e) => {
      error ??= e.message;
      if (!stopping && child.pid == null && pid === null) {
        spawnFailed = true;
        finish();
      } else {
        stop(false);
      }
    };

    const onAbort = () => stop(false, { killCgroupNow: overviewSummary });
    const launch = () => {
      if (signal?.aborted) throw signal.reason;
      this.track({ tag, distro, kind: "runner", wo_id: woId });
      try {
        beforeAutoSpawn?.(tag);
        beforeSpawn?.(tag);
        if (projectHandoff && !reads) {
          const handoff = projectHandoff();
          if (handoff) {
            const withHandoff = [prompt, EVIDENCE_NOTICE + ".", handoff].join("\n\n");
            if (isValidPrompt(withHandoff)) {
              argv = makeArgv(withHandoff);
              prompt = withHandoff;
            }
          }
        }
      } catch (err) {
        this.untrack(tag);
        throw err;
      }
      try {
        child = spawner({ argv, workdir: effectiveWorkdir, cols: 0, rows: 0, tag, ...spawnExtra });
        child.on("error", onChildError);
        child.once("close", onClose);
        child.stdout.on("data", readStdout);
        child.stderr.on("data", readStderr);
        child.stdin.on("error", onStdinError);
        timer = setTimeout(() => stop(true, { killCgroupNow: overviewSummary }), deadline);
        signal?.addEventListener("abort", onAbort, { once: true });
        if (signal?.aborted) onAbort();
        if (reads) {
          const input = role === "usage" ? READ_INPUT[provider] : undefined;
          if (holdsStdin) child.stdin.write(input);
          else child.stdin.end(input);
        } else if (PROMPT_VIA[provider] === "stdin" || PROMPT_VIA[provider] === "wrapper-stdin") {
          child.stdin.end(prompt, "utf8");
        } else {
          child.stdin.end();
        }
      } catch (e) {
        error ??= e.message;
        if (child) stop(false);
        else finish();
      }
    };
    // Chỉ giữ khóa khi kiểm chốt cuối và mở tiến trình, rồi chờ kết quả ở ngoài khóa.
    if (withSpawnLock) await withSpawnLock(launch);
    else launch();

    const done = closed.then(async (exit) => {
      // H3: luồng đã đóng. Xét nốt dòng cuối không có xuống dòng và JSON nhiều dòng TRƯỚC khi chờ dọn, để báo được ngay.
      stdout.finishLines();
      stderr.finishLines();
      const output = stdout.text();
      if (provider === "anthropic" && !connectorTool && !stdout.truncated) {
        const hit = findClaudeConnectorTool(parseOutputJson(output));
        if (hit) connectorSeen(hit);
      }
      await stopping;
      // A cold WSL start can create the cgroup after an early probe reports clean.
      const attempts = retryCleanup ? 3 : 1;
      let cleanup;
      for (let attempt = 0; attempt < attempts; attempt++) {
        if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 1000));
        const canUntrack = childClosed || spawnFailed || !child;
        cleanup = await cgroupCleanup(this.run, distro, tag);
        if (cleanup === "clean" && !canUntrack) cleanup = "unknown";
      }
      // Tổng quan giữ biên nhận đến khi app khóa đường mở muộn của wrapper và xác nhận dọn lần cuối.
      if (cleanup === "clean" && !overviewSummary) this.untrack(tag);
      const stderrText = stderr.text();
      const failed = Number.isInteger(exit.exit_code) && exit.exit_code !== 0;
      if (provider === "openai" && failed && error === undefined
          && /(?:unexpected argument|unknown (?:option|flag|argument)|unrecognized (?:option|flag|argument))[:\s]+['"`]?--disable\b/i.test(stripAnsi(stderrText))) {
        error = "CODEX_DISABLE_UNSUPPORTED: Codex CLI không nhận cờ --disable; không chạy thiếu cờ.";
      } else if (provider === "openai" && failed && error === undefined
          && CODEX_UNKNOWN_FEATURE_RE.test(stripAnsi(stderrText))) {
        error = "CODEX_DISABLE_UNSUPPORTED: Codex CLI không biết tên tính năng cần tắt; không chạy thiếu cờ.";
      }
      const agyParsed = agyStream ? agyStream.finish(model) : null;
      // Không có sự kiện JSON nào (agy in lỗi bằng chữ thường) thì giữ đầu ra thô như trước V1.25.2; A24 vẫn đòi stream.
      const parsedStream = agyParsed && (a24On || agyParsed.seen) ? agyParsed : null;
      // Dòng mang usage được giữ ngay lúc đọc, không phụ thuộc trần đầu ra.
      const tokens = reads ? null : readUsage(provider, { stdout: usageLine ?? output, stderr: stderrText });
      const ended = new Date();
      if (!reads && child && !spawnFailed) {
        try {
          this.onTokens?.({ wo_id: woId, role, provider, ...(model ? { model } : {}), code_map: Boolean(codeMapUsed),
            exit_code: exit.exit_code ?? null, duration_ms: ended - started, tokens });
        } catch { /* Ghi số token hỏng không được làm hỏng lượt. */ }
      }
      const quotaHit = parsedStream?.quota_notice
        ?? lastResultQuota
        ?? (hasJsonResult && !parsedStream && !stdout.truncated ? resultQuota(provider, output) : undefined)
        ?? (failed && (agyQuota || lastErrorQuota || codexTokenFooter));
      // B6: không ghi đầu ra thô của lệnh đọc hạn mức; app cũng không lưu nội dung trò chuyện với Trưởng dự án.
      const activeTurnLog = reads || chats ? null : turnLog ?? this.turnLog;
      if (activeTurnLog) {
        activeTurnLog.write({
          woId, role, provider, tag,
          startedAt: started, endedAt: ended,
          exitCode: exit.exit_code,
          timedOut,
          connectorCall: Boolean(connectorTool),
          stdout: stdoutLog,
          stderr: stderrLog,
        });
      }
      const finalStdout = parsedStream ? parsedStream.text : output;
      const finalStdoutTail = parsedStream ? utf8Tail(parsedStream.text, STDERR_LIMIT) : stdoutTail.text();
      return {
        wo_id: woId, role, provider, tag, ...exit,
        // Stream-json dài hơn chữ trả lời nhiều: đã đọc được theo dòng thì chỉ tính là cắt khi mất dòng hoặc chữ quá trần.
        timed_out: timedOut, truncated: parsedStream ? parsedStream.dropped_line || Buffer.byteLength(parsedStream.text) > STDOUT_LIMIT : stdout.truncated,
        ...(reads ? {} : { tokens }),
        stdout: finalStdout, stdout_tail: finalStdoutTail, stderr_tail: stderrText,
        stderr_truncated: stderr.truncated, cleanup, closed: childClosed || spawnFailed || !child,
        started_at: started.toISOString(), ended_at: ended.toISOString(),
        duration_ms: ended - started,
        ...(parsedStream ? {
          // Hãng và model thật chỉ dùng khi bật A24; tắt thì giữ cách tính hãng như trước V1.25.2.
          ...(a24On ? { output_format: "stream-json", init_model: parsedStream.init_model, vendors: parsedStream.vendors } : {}),
          ...(parsedStream.is_error ? { stream_error: true } : {}),
          ...(exit.exit_code === 0 && !timedOut && !error && !quotaHit && parsedStream.empty
              && (a24On || (!parsedStream.is_error && !parsedStream.dropped_line)) ? { no_answer: true } : {}),
        } : {}),
        ...(acct?.account_id ? { account_id: acct.account_id } : {}),
        ...(connectorTool ? { connector_call: true, connector_tool: connectorTool } : {}),
        ...(!connectorTool && quotaHit ? { quota_hit: true, quota_notice: quotaHit } : {}),
        ...(error !== undefined ? { error } : {}),
      };
    });
    this.#active.set(tag, { stop, done });
    try {
      return await done;
    } finally {
      signal?.removeEventListener("abort", onAbort);
      this.#active.delete(tag);
      if (child) {
        child.off("close", onClose);
        child.off("error", onChildError);
        child.stdin?.off("error", onStdinError);
        if (!childClosed) {
          child.on("error", ignoreLateError);
          child.stdin?.on("error", ignoreLateError);
        }
      }
    }
  }

  async stopAll() {
    await Promise.all([...this.#active.values()].map(({ stop, done }) => {
      stop(false);
      return done;
    }));
  }
}
