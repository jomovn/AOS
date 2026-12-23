// Ghép các phần của app thành bảng route cho server.
import { PolicyStore } from "./policy.mjs";
import { reachHosts } from "./reach.mjs";
import { billingDays, POLICY_VENDORS, policyConflicts, POLICY_PRESETS, PROJECT_POLICY, projectPolicy, reviewerBanned, reviewerConflict, reviewerRule, RISKY_VALUES } from "./policy-rules.mjs";
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { setTimeout as wait } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  AccountStore, attestAccount, createManagedAccount, ensureLegacySeatAccount, invalidateAuth,
  purgeDistroAccounts, purgeLostDistroAccounts, reconcileAccountIntents, removeAccount,
  unlinkLegacyAccount, unlinkManagedAccount, verifyAccountIdentity, verifyLegacySeat,
} from "./accounts.mjs";
import {
  AutoRunner, AutoStore, autoError, checkConfirmedSeatPair,
  isCleanAutoText, isHardDenyGlob, isWideGlob, policyStandard,
  prepareBatchReviewPrompt, seatVendorsForAuto, validOverageAck, verifyProvenance,
} from "./auto.mjs";
import { MachineGate, parseMemAvailableMb } from "./machine-gate.mjs";
import { MandateStore } from "./mandate.mjs";
import { planApiRunner } from "./plan-api.mjs";
import { createPilot, pilotSession } from "./pilot.mjs";
import { createReleases } from "./release-app.mjs";
import { autoTierOk, autoWideBlocked, BATCH_PROMPT_LIMIT, canonicalPath, ID_RE, inScope, resolveReviewerVendors, scopePrefix, SHA_RE } from "./auto-policy.mjs";
import { ConfigStore, PORTABLE_FILE } from "./config-store.mjs";
import { FeatureStore, resolveFeature, validateFeaturesPatch } from "./features.mjs";
import { API_KEY_ALLOWED_PROVIDERS, FIELDS, SCHEMA_VERSION } from "./profiles.mjs";
import {
  runGuard, loadPins, loadExeRules, checkExecutable, checkPolicy, checkEnv, checkModePin,
  checkRecheck, checkAttest, checkAccountGuard, checkSeatAttestation, isLocalTier,
  ATTEST_FIELDS, ATTEST_REASON_CODES, INTEGRITY_REASON_CODES, isAttestationBlocked,
  LEGACY_LOGIN_REVOKE_REASONS, projectDataRecipient, RECHECK_DAYS, unattestedAccountReason,
} from "./guard.mjs";
import { SeatManager, removeSeatDir, seatEnv } from "./seats.mjs";
import { LocalConfirm, currentIdentity } from "./local-confirm.mjs";
import { Ledger, QUOTA_KINDS } from "./ledger.mjs";
import { cleanOutput, forwardRedactor, hasTypedSecret, makeRedactor, mentionsSecret, redactLog } from "./logfilter.mjs";
import { QUOTA_STATUSES } from "./profiles.mjs";
import { HttpError, TOKEN_HEADER } from "./server.mjs";
import { RELEASE_LABEL, VERSION } from "./version.mjs";
import { listUpgrades, recordStart } from "./upgrades.mjs";
import {
  API_BUDGET_FILE, ApiBudgetStore, DEFAULT_PRICING_PATH, isValidOrgOrWorkspaceId, isValidPeriodId,
  loadPricingFile, pricingTableBase, validatePricingTable, validateProviderPricing,
} from "./api-budget.mjs";
import { ApiKeyStore } from "./api-keys.mjs";
import { ApiReviewer } from "./api-reviewer.mjs";
import { AcpManager } from "./acp.mjs";
import { cliPathForAccount, assertWebLockProven, PL_DIR, READ_DIR, WEB_LOCK_PROVEN, WoRunner } from "./runner.mjs";
import { createClaudePlStream, PlChat } from "./pl-chat.mjs";
import {
  acceptanceManifestPath, acceptanceTask, accWoId, aoWoId, canonicalJson, checkGreen, checkRed, designPhrase, planningPhase,
  parseCaseManifest, parseCaseReport, planWoGate, planTurnCaps, sha256Hex, turnStopAt,
} from "./plan-gate.mjs";
import { isBlocking, reviewerCandidates } from "./plan-review.mjs";
import { checkPlanSeat, currentDraft, planGateState, PLAN_TASK, runK2Round, runK7Review, runPlanWo, savePlanWo, unprovenOk } from "./plan-run.mjs";
import { PLAN_SIZES } from "./plan-size.mjs";
import { readBaseline } from "./plan-wo.mjs";
import { cleanupPartial as cleanupQuarantine, listRepos, QuarantineError, quarantineFetch, readRepo, removeRepo,
  selectedRepos, selectRepos, unloadQuarantine } from "./quarantine-fetch.mjs";
import { isCleanProjectText } from "./project-store.mjs";
import { ProjectNotes } from "./notes.mjs";
import { CodexActivity } from "./live-log.mjs";
import { LimitReader } from "./quota-read.mjs";
import { OverviewDistroLock, ProjectOverview, projectBlocks, projectHandoffBlock, projectHandoffDocument, topAction,
  waitingItems, projectHealth } from "./project-overview.mjs";
import { VENDORS } from "./wo-rotation.mjs";
import {
  AGY_NO_SHELL, canConfirmWoMerge, canRecoverWoStage, canRestartAudit, canRunWo, MERGE_REAUDIT_MSG, reasonText, returnRefusal,
  auditorText, unreviewedAllowed, woMergeHead, WoManager, woTypeOf,
} from "./wo.mjs";
import { runWoTests } from "./wo-tests.mjs";
import { runCodeMap } from "./codemap.mjs";
import { GIT_NO_REPLACE, PROJECT_DATA_CLASSES, ProjectRegistry, REGISTER_PROJECT_SCRIPT,
  gitTrustChanges, projectGitSnapshot } from "./projects.mjs";
import { a24Enabled, allowedModel, DashStore, formatRules, history, overview, PL_VENDORS,
  BASE_RULES, PROJECT_API_WRITE_DEFAULTS, restingVendors, ROLE_VENDORS, supportedRoleAccounts, validProject } from "./dash.mjs";
import { apiWriterModel } from "./api-writer.mjs";
import { CLAUDE_VIA_AGY_MODELS, expandLegacyCoders, groupOf, vendorsOf, vendorsOfRun, writerSeats } from "./vendor.mjs";
import { confoundWoLessons, draftLesson, listLessons, makeLessonsProvider, setLessonStatus } from "./kaizen.mjs";
import { sweepOrphans, cgroupCleanup, newTag, WS_STAGE_ROOT } from "./pty.mjs";
import { QuotaMemory } from "./quota-memory.mjs";
import { SeatTracker } from "./seat-track.mjs";
import {
  checkText, checkUserBillingConfig, cleanupWoStage, stageWoTree, WslSeatManager, realRunner,
  NAME_RE, SHARED_CLI_BINS, WO_LAUNCH, finishWoLaunch, sealWoLaunch, codexV06Reason,
} from "./wsl.mjs";
import { checkInboxFile, MAX_FILE_BYTES, TEXT_EXT, BINARY_EXT, INBOX_DIR } from "./inbox.mjs";
import {
  ACCOUNT_TIMEOUT_MS, allowedAuthUrl, checkAccountLoginStatus, EDGE_MISSING_MSG, EDGE_OPEN_FAILED_MSG,
  isPaidApiStatus, LOGIN_COMMANDS, LoginManager, loginTargetKey, logoutAccount, openPrivateBrowser,
  PAID_API_LABEL, parseLoginStatus, runTrackedAuthCmd, startAccountLogin, stopLoginInWsl, wslSpawner,
} from "./login.mjs";
import { PtyManager, buildArgv, wrapperArgs, wslPtySpawner } from "./pty.mjs";

export const MODE = "LOCAL_ONLY";
// Cửa sổ hỏi hạn mức 10 giây một lần; tab chạy nền bị trình duyệt giãn tới khoảng một phút.
const LIMIT_WATCH_MS = 150_000;
const LIMIT_RETRY_MS = 5 * 60_000;
const LIMIT_STOP_MS = 3000;
const PL_CHECK_MS = 30 * 60_000;
// Thư mục đứng của Trưởng dự án: thư mục thật, của root, trống. Ghế không ghi được vào đó nên CLI không để lại hay đọc phải cấu hình nào.
const PL_EMPTY_DIR_SCRIPT = `set -eu
[ "$(/usr/bin/realpath /var/lib)" = /var/lib ]
[ "$(/usr/bin/stat -c '%u %a' /var/lib)" = "0 755" ]
[ -e "$1" ] || [ -L "$1" ] || /usr/bin/mkdir -m 755 -- "$1"
[ "$(/usr/bin/stat -c '%u %a %F' -- "$1")" = "0 755 directory" ]
[ -z "$(/usr/bin/ls -A -- "$1")" ] || exit 11`;
const PL_DIR_SCRIPT = `${PL_EMPTY_DIR_SCRIPT}
[ -d "$2/.git" ] && [ ! -L "$2" ] || exit 12
echo PL_READY=1`;
// A20-f: worktree của WO có tệp .git (gitfile), không phải thư mục .git như kho chính.
const PL_WO_DIR_SCRIPT = `set -eu
[ "$(/usr/bin/realpath /var/lib)" = /var/lib ]
[ "$(/usr/bin/stat -c '%u %a' /var/lib)" = "0 755" ]
[ -e "$1" ] || [ -L "$1" ] || /usr/bin/mkdir -m 755 -- "$1"
[ "$(/usr/bin/stat -c '%u %a %F' -- "$1")" = "0 755 directory" ]
[ -z "$(/usr/bin/ls -A -- "$1")" ] || exit 11
[ -d "$2" ] && [ ! -L "$2" ] && [ -f "$2/.git" ] && [ ! -L "$2/.git" ] || exit 12
echo PL_READY=1`;
// A3-02: thư mục đọc hạn mức cho tài khoản gốc (root:0555, trống, mọi cha do root giữ và không chứa cấu hình dự án).
export const LIMIT_DIR_PY = [
  "import os, stat, sys",
  "CFG_NAMES = ('.claude', '.codex', '.mcp.json', 'CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', 'AGENTS.override.md')",
  "def check_limit_dir(target, expected_uid=0, ancestors=('/', '/var', '/var/lib')):",
  "    for anc in ancestors:",
  "        st = os.lstat(anc)",
  "        if not stat.S_ISDIR(st.st_mode) or st.st_uid != expected_uid or (st.st_mode & 0o022) != 0:",
  "            raise SystemExit(11)",
  "        for name in CFG_NAMES:",
  "            if os.path.lexists(os.path.join(anc, name)):",
  "                raise SystemExit(12)",
  "    if not os.path.lexists(target):",
  "        old_mask = os.umask(0)",
  "        try:",
  "            os.mkdir(target, 0o555)",
  "        except FileExistsError:",
  "            pass",
  "        finally:",
  "            os.umask(old_mask)",
  "    st = os.lstat(target)",
  "    if not stat.S_ISDIR(st.st_mode) or st.st_uid != expected_uid or stat.S_IMODE(st.st_mode) != 0o555:",
  "        raise SystemExit(13)",
  "    fd = os.open(target, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)",
  "    try:",
  "        fst = os.fstat(fd)",
  "        if fst.st_ino != st.st_ino or fst.st_dev != st.st_dev or fst.st_uid != expected_uid or stat.S_IMODE(fst.st_mode) != 0o555:",
  "            raise SystemExit(14)",
  "        if os.path.realpath(target) != target:",
  "            raise SystemExit(15)",
  "        if os.listdir(fd):",
  "            raise SystemExit(16)",
  "    finally:",
  "        os.close(fd)",
  "    print('AO_LIMIT_DIR_OK=1')",
  "if len(sys.argv) != 2 or sys.argv[1] != '/var/lib/ao-limits':",
  "    raise SystemExit(10)",
  "check_limit_dir(sys.argv[1])",
].join("\n");
const SESSION_DROP = "Dashboard ghi nhận phiên ghế rớt";
export const SEATDEFS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "seatdefs");

// R2-02: chạy "<chương trình> --version" CHỈ khi Owner bấm; không shell, có timeout, môi trường đã bỏ biến billing.
export const defaultRunVersion = (command, env) => new Promise((resolve) => {
  execFile(command, ["--version"], { shell: false, timeout: 5000, windowsHide: true, env: seatEnv(env), maxBuffer: 64 * 1024 }, (err, stdout) => resolve(err ? `loi: ${err.code ?? err.message}` : String(stdout).trim().slice(0, 200)));
});

// WP-19: lớp dữ liệu duy nhất ghế nhúng nhận trước G3; ghế mặc định do Owner chọn (2026-12-12T08:39Z: "ghế mặc định Claude").
export const EMBEDDED_CLASS = "INTERNAL_SANITIZED";
export const DEFAULT_SEAT_PROVIDER = "anthropic";
// A20-f (Owner duyệt 2026-12-17): trần 3 lượt rà và chốt của Trưởng dự án, bật mặc định; ORCHESTRA_A20_F=0 để quay lui.
export const a20fEnabled = (env) => env?.ORCHESTRA_A20_F !== "0";
// A22 (nháp, chờ Owner duyệt): mặc định TẮT; bật khi ORCHESTRA_A22=1 hoặc features.json bật, ORCHESTRA_A22=0 luôn tắt.
export const a22Enabled = (env, features = null) => resolveFeature("auto_tickets", { env, saved: features });
export { a24Enabled };
export const TURN_TOKENS_FILE = "turn-tokens.jsonl";
// V1.20.2: nhận diện bản STAGING qua biến môi trường ORCHESTRA_INSTANCE (chỉ đúng "staging", không phân biệt hoa thường; mọi giá trị khác = production).
export const resolveInstance = (env = process.env) => (
  typeof env?.ORCHESTRA_INSTANCE === "string" && env.ORCHESTRA_INSTANCE.toLowerCase() === "staging"
    ? "staging"
    : "production"
);
const WO_GIT = Object.freeze([
  "/usr/bin/env", "-i", "HOME=/home/seat", "PATH=/usr/bin:/bin", "LC_ALL=C",
  "GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL=/dev/null", "GIT_TERMINAL_PROMPT=0",
  "GIT_NO_LAZY_FETCH=1", "GIT_ALLOW_PROTOCOL=none",
  "/usr/bin/git", GIT_NO_REPLACE, "-c", "user.name=AI-Orchestra", "-c", "user.email=orchestra@localhost",
  "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false",
  "-c", "gc.auto=0", "-c", "maintenance.auto=false",
]);

// realRunner bỏ NUL trong đầu ra; Git -z cần giữ nguyên byte phân cách tên tệp; đọc blob API cần Buffer thô.
function appWslRun(args, options) {
  if (!options?.preserveNul && !options?.asBuffer) return realRunner(args, options);
  return new Promise((resolve) => {
    const wslEnv = (process.env.WSLENV ?? "").split(":")
      .filter((entry) => entry && entry.split("/")[0].toUpperCase() !== "GIT_TERMINAL_PROMPT");
    wslEnv.push("GIT_TERMINAL_PROMPT/u");
    const child = execFile("wsl.exe", args, {
      shell: false, windowsHide: true, timeout: options?.timeoutMs ?? 30000,
      maxBuffer: options?.maxBuffer ?? 16 * 1024 * 1024, signal: options?.signal,
      ...(options?.asBuffer ? { encoding: "buffer" } : {}),
      env: { ...process.env, WSL_UTF8: "1", GIT_TERMINAL_PROMPT: "0", WSLENV: wslEnv.join(":") },
    }, (error, out, err) => {
      const code = error ? (Number.isInteger(error.code) ? error.code : -1) : 0;
      if (!options?.asBuffer) return resolve({ code, out, err });
      const buf = Buffer.isBuffer(out) ? out : Buffer.from(String(out ?? ""), "utf8");
      resolve({ code, buf, out: buf, err: Buffer.isBuffer(err) ? err.toString("utf8") : String(err ?? "") });
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(options?.input);
  });
}

// C21-20: bọc stdout tiến trình con thành luồng async iterable có giới hạn giờ, hủy sạch và kiểm mã thoát.
export function createChildStdoutStream(child, { timeoutMs = 30000, signal = null } = {}) {
  let killed = false;
  let spawnErr = null;
  let closeCode = null;
  let closed = false;
  let timer = null;
  const stopChild = () => {
    if (killed) return;
    killed = true;
    if (timer) { clearTimeout(timer); timer = null; }
    try { child.stdout?.destroy(); } catch { /* */ }
    try { child.stderr?.destroy(); } catch { /* */ }
    try { child.kill(); } catch { /* */ }
  };
  const onAbort = () => stopChild();
  if (signal?.aborted) stopChild();
  else signal?.addEventListener?.("abort", onAbort, { once: true });
  if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
    timer = setTimeout(stopChild, timeoutMs);
    timer.unref?.();
  }
  child.stderr?.resume?.();
  child.stderr?.on?.("error", () => {});
  child.stdin?.on?.("error", () => {});
  try { child.stdin?.end?.(); } catch { /* */ }
  const exited = new Promise((resolve) => {
    child.once?.("error", (err) => { spawnErr = err; closed = true; resolve(); });
    child.once?.("close", (code) => { closeCode = code; closed = true; resolve(); });
  });
  const cleanup = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    signal?.removeEventListener?.("abort", onAbort);
  };
  return {
    destroy() { stopChild(); cleanup(); },
    async *[Symbol.asyncIterator]() {
      try {
        if (signal?.aborted) throw Object.assign(new Error("GIT_STREAM_ABORTED"), { code: "GIT_STREAM_ABORTED" });
        if (child.stdout) {
          for await (const chunk of child.stdout) {
            if (killed) break;
            yield Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          }
        }
        await exited;
        if (spawnErr) throw spawnErr;
        if (!killed && closeCode !== 0) {
          throw Object.assign(new Error(`GIT_STREAM_EXIT_${closeCode}`), { code: "GIT_STREAM_EXIT" });
        }
      } finally {
        if (!closed) stopChild();
        cleanup();
      }
    },
  };
}

function appWslStream(args, options = {}) {
  const wslEnv = (process.env.WSLENV ?? "").split(":")
    .filter((entry) => entry && entry.split("/")[0].toUpperCase() !== "GIT_TERMINAL_PROMPT");
  wslEnv.push("GIT_TERMINAL_PROMPT/u");
  const child = spawn("wsl.exe", args, {
    shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, WSL_UTF8: "1", GIT_TERMINAL_PROMPT: "0", WSLENV: wslEnv.join(":") },
  });
  return createChildStdoutStream(child, { timeoutMs: options?.timeoutMs ?? 30000, signal: options?.signal });
}

// Mở thư mục ghi chú bằng Explorer. Đường dẫn do AO dựng, không lấy từ yêu cầu.
function openInExplorer(dir) {
  if (process.platform !== "win32" || process.env.ORCHESTRA_NO_BROWSER === "1") return;
  const child = spawn(path.join(process.env.SystemRoot ?? "C:\\Windows", "explorer.exe"), [dir], { detached: true, stdio: "ignore" });
  child.on("error", () => {});
  child.unref();
}

export function woNotifyKey(wo) {
  if (!wo || typeof wo !== "object") return null;
  const wk = wo.status === "pl_question" || wo.pl_question ? "pl_question"
    : wo.status === "ready" ? "ready"
    : wo.status === "ready_backlog" ? "ready_backlog"
    : wo.status === "ready_unreviewed" ? "ready_unreviewed"
    : wo.status === "needs_owner" ? (wo.reason === "pl_continue_recommended" ? "needs_owner:pl" : "needs_owner")
    : wo.status === "blocked" ? (wo.needs_stage_recover || canRecoverWoStage(wo) ? "blocked:recover" : "blocked")
    : ["wait", "reverted", "stopped", "empty"].includes(wo.status) ? wo.status : null;
  if (!wk) return null;
  const seq = Number.isSafeInteger(wo.owner_wait_seq) && wo.owner_wait_seq > 0 ? wo.owner_wait_seq : 0;
  const parts = [wo.wo_id, wk, (wo.runs ?? []).length,
    wo.audited_head || wo.reviewed_head || "", wo.reason || "", wo.pl_question?.id || ""];
  if (seq) parts.push(seq);
  return parts.join("|");
}

export function buildApp({
  dataDir, seatdefsDir = SEATDEFS, env = process.env, instance = resolveInstance(env), imageDirs, now = () => new Date(), spawnImpl,
  seatAncestorLimit, identity = currentIdentity(), runVersion = defaultRunVersion,
  openFolder = openInExplorer, openPrivate, plLateMs = 30_000, wslRun = appWslRun,
  wslStream = wslRun === appWslRun ? appWslStream : null, wslLxss, loginSpawnerFor = wslSpawner,
  loginTimeoutMs, loginCloseWaitMs, accountTimeoutMs = ACCOUNT_TIMEOUT_MS, limitStopMs = LIMIT_STOP_MS,
  ptySpawnerFor = wslPtySpawner, apiKeyPlatform, apiKeyRunner, apiKeyTimeoutMs, apiPricing, apiTransport,
  autoC06Evidence, autoProvenFreeVersions, autoCliVersions, autoRunFileTurn, autoBatchReview, autoPolicy, releaseParts, gateParts,
  // Chỉ test: thay kiểm ACL Windows của kho dự án và bản chụp kế hoạch (thư mục tạm không riêng Owner).
  projectReadAcl, planBaselineAcl, planGate = true, quarantineFetcher,
  recordUpgradeStart = !process.env.NODE_TEST_CONTEXT && !process.execArgv.includes("--test"),
}) {
  // Chỉ trình chạy test của Node được bỏ kiểm ACL hoặc cổng A26.
  if ((projectReadAcl !== undefined || planBaselineAcl !== undefined || planGate === false || quarantineFetcher !== undefined || releaseParts !== undefined || gateParts !== undefined)
      && !process.env.NODE_TEST_CONTEXT) {
    throw new Error("APP_TEST_ONLY_OPTION");
  }
  const firstRun = !existsSync(path.join(dataDir, PORTABLE_FILE));
  const appInstance = instance === "staging" ? "staging" : "production";
  const store = new ConfigStore(dataDir);
  if (firstRun) store.importPortable(readFileSync(path.join(seatdefsDir, "starter-profiles.json"), "utf8"));
  const pins = loadPins(path.join(seatdefsDir, "mode-pins.json"));
  const exeRules = loadExeRules(path.join(seatdefsDir, "executables.json"));
  const local = new LocalConfirm(dataDir);
  // Tên chương trình đúng danh sách chính thức của provider (chỉ đọc, không chạy).
  const exeNameOk = (p) => {
    const bad = checkExecutable(p, { exeRules, confirmed: null }).filter((r) => r.code !== "EXE_NOT_CONFIRMED");
    if (!p.command) bad.push({ code: "NO_COMMAND", message: "Chua co duong dan chuong trinh." });
    if (bad.length) { const h = new HttpError(409, bad[0].message); h.errors = bad.map((x) => ({ field: x.code, message: x.message })); throw h; }
  };
  const seatsRoot = path.join(dataDir, "seats");
  mkdirSync(seatsRoot, { recursive: true });
  let server = null;
  let closing = false;
  // A21: kho khóa API DPAPI + ví/client rà chỉ đọc; chỉ mở SQLite ví khi đã tồn tại hoặc khi cần dùng.
  const API_WALLET_CACHE_TTL_MS = 60_000;
  let apiBudget = null;
  let apiReviewer = null;
  let apiWalletCache = null; // { wallets, updatedAtMs } — bộ nhớ đệm trong tiến trình cho /api/cockpit (C117-13, C118-04)
  const invalidateApiWalletCache = () => { apiWalletCache = null; };
  const apiKeys = new ApiKeyStore({
    dataDir, env, identity, now,
    ...(apiKeyPlatform !== undefined ? { platform: apiKeyPlatform } : {}),
    ...(apiKeyRunner ? { runner: apiKeyRunner } : {}),
    ...(apiKeyTimeoutMs !== undefined ? { timeoutMs: apiKeyTimeoutMs } : {}),
    onChange: () => { redact = mkRedact(); },
    // C118-14: xóa đệm ngay khi khóa bị xóa, trước onKeyChanged để lỗi SQLite không giữ ví cũ đến hết TTL.
    onRemove: (provider) => { invalidateApiWalletCache(); apiBudget?.onKeyChanged(provider, "key_removed"); refreshApiWalletCache(); },
    log: (e) => { if (!closing) log(e); },
  });
  const rawSave = apiKeys.save.bind(apiKeys);
  apiKeys.save = async (...args) => {
    const saved = await rawSave(...args);
    invalidateApiWalletCache();
    return saved;
  };
  const ensureApiReview = () => {
    if (!apiBudget) {
      apiBudget = new ApiBudgetStore({
        dataDir, localConfirm: local, identity, now,
        redact: forwardRedactor(() => redact),
        liveKeys: () => apiKeys.redactionValues(),
        keyFingerprints: () => API_KEY_ALLOWED_PROVIDERS.map((p) => apiKeys.fingerprint(p)).filter(Boolean),
        mandateOf: (woId) => {
          // A30-1: lượt làm rõ và rà kế hoạch qua API không mang mã WO, tra theo sổ lượt đang chạy.
          const at = planSpend.get(woId) ?? wos.get(woId) ?? autoStore?.get(woId);
          return at ? mandates.budgetFor(at.distro, at.project) : null;
        },
        ...(apiPricing !== undefined ? { pricing: apiPricing } : {}),
        log: (e) => { if (!closing) log(e); },
      });
      const rawReviewer = new ApiReviewer({
        keyStore: apiKeys, budgetStore: apiBudget, env,
        redact: forwardRedactor(() => redact),
        ...(apiTransport ? { transport: apiTransport } : {}),
        log: (e) => { if (!closing) log(e); },
      });
      const origReview = rawReviewer.review.bind(rawReviewer);
      // C118-04: chỉ làm mới bộ nhớ đệm ví khi lượt rà API kết thúc (không làm mới ở bước giữ chỗ/chốt giữa lượt).
      rawReviewer.review = async (...args) => {
        try { return await origReview(...args); }
        finally { if (!closing) refreshApiWalletCache(); }
      };
      apiReviewer = rawReviewer;
    }
    return { keys: apiKeys, budget: apiBudget, reviewer: apiReviewer };
  };
  // Bộ lọc log gồm token phiên và khóa API đang nạp trong RAM (không hiển thị, không ghi giá trị này).
  let releases = null;
  const mkRedact = () => makeRedactor({
    tokens: [...(server ? [server.token] : []), ...apiKeys.redactionValues(), ...(releases?.redactionValues() ?? [])],
    env,
  });
  let redact = mkRedact();
  const ledger = new Ledger(dataDir, { redact: (s) => redact(s), now });
  const log = (e) => ledger.log(e.level, e.msg, e.source);
  // Đặt trước ghế API để mọi phần đọc cùng một giá trị A24.
  const features = new FeatureStore({ dataDir, env, log });
  const planFlagOn = features.running("plan_gate");
  if (features.running("agy_claude")) env = { ...env, ORCHESTRA_A24: "1" };
  if (existsSync(path.join(dataDir, API_BUDGET_FILE)) || apiPricing !== undefined || apiTransport !== undefined) ensureApiReview();
  const a24On = a24Enabled(env);
  const dash = new DashStore({ dataDir, env });
  const isCorruptLocalRecord = (v) => v !== null && v !== undefined
    && (typeof v !== "object" || Array.isArray(v) || Object.getPrototypeOf(v) !== Object.prototype);
  // C21-16 + C21-01 + V1.18: dùng chung giữa GET /api/api-review/status và api_wallets của /api/cockpit.
  const unopenedApiReviewStatus = (onlyProvider = undefined) => {
    let doc = null, loadErr = null;
    try { doc = typeof apiPricing === "function" ? apiPricing() : (apiPricing ?? loadPricingFile(DEFAULT_PRICING_PATH)); } catch (e) { loadErr = e; }
    const nowDate = now();
    const table = loadErr
      ? { ...pricingTableBase(null), code: "PRICING_LOAD_ERROR", message: "Khong doc duoc bang gia API.", chua_kiem: false }
      : validatePricingTable(doc, nowDate);
    const policyMap = dash.apiPolicy();
    const modelMap = dash.apiModels();
    const list = onlyProvider === undefined ? API_KEY_ALLOWED_PROVIDERS : [onlyProvider];
    const providers = Object.fromEntries(list.map((p) => {
      const pv = loadErr
        ? { ok: false, code: "PRICING_LOAD_ERROR", message: "Khong doc duoc bang gia API.", chua_kiem: false, models: [] }
        : validateProviderPricing(doc, p, table);
      const policyOk = policyMap[p] === true;
      const selectedModel = modelMap[p] || pv.models[0] || "";
      return [p, {
        provider: p, configured: false, enabled: false, kill_switch: false, exhausted: false,
        org_or_workspace_id: null, period_id: null, expires_at: null,
        credit_usd: 0, spent_usd: 0, reserved_usd: 0, unsettled_usd: 0, available_usd: 0,
        daily_used_usd: 0, daily_cap_usd: 10, turn_cap_usd: 1, in_flight_count: 0, unsettled_count: 0,
        period: { ok: false, code: "BUDGET_NOT_CONFIGURED", message: "Chua nhap ky credit.", expiring_soon: false, remaining_days: 0 },
        pricing: { ...table, ok: pv.ok, code: pv.code, message: pv.message, provider_chua_kiem: pv.chua_kiem, models: pv.models },
        org_verify: { ok: false, code: "BUDGET_ORG_UNVERIFIED", message: `Chua xac minh dinh danh vi cho ${p}.` },
        billing_confirm: { ok: false, code: "BUDGET_BILLING_UNCONFIRMED", message: `Chua co xac nhan chot phia hang cho ${p}.`, remaining_days: 0 },
        policy_verified: policyOk,
        selected_model: selectedModel,
        can_call: false,
        block_reasons: [
          { code: "BUDGET_DISABLED", message: "Vi API dang tat." },
          { code: "BUDGET_NOT_CONFIGURED", message: "Chua nhap ky credit." },
          { code: "BUDGET_ORG_UNVERIFIED", message: `Chua xac minh dinh danh vi cho ${p}.` },
          { code: "BUDGET_BILLING_UNCONFIRMED", message: `Chua co xac nhan chot phia hang cho ${p}.` },
          ...(!policyOk ? [{ code: "API_POLICY_UNVERIFIED", message: `Chua xac nhan chinh sach luu du lieu API cua ${p}.` }] : []),
          ...(!pv.ok ? [{ code: pv.code ?? "PRICING_UNVERIFIED", message: pv.message ?? "Bang gia API dang chua_kiem." }] : []),
        ],
        warnings: [], last_turn: null, key: apiKeys.status(p), unsettled: [],
      }];
    }));
    return onlyProvider === undefined ? { supported: apiKeys.supported, pricing: table, providers } : providers[onlyProvider];
  };
  const readApiReviewStatus = (provider = undefined, { keyStatus = null, includeUnsettled = true } = {}) => {
    if (!apiBudget) return unopenedApiReviewStatus(provider);
    const policyMap = dash.apiPolicy();
    const modelMap = dash.apiModels();
    const formatProvider = (p, item, key) => {
      const policyOk = policyMap[p] === true;
      const block_reasons = policyOk
        ? item.block_reasons
        : [...item.block_reasons, { code: "API_POLICY_UNVERIFIED", message: `Chua xac nhan chinh sach luu du lieu API cua ${p}.` }];
      const selectedModel = modelMap[p] || item.pricing?.models?.[0] || "";
      return {
        ...item,
        policy_verified: policyOk,
        selected_model: selectedModel,
        can_call: item.can_call && policyOk,
        block_reasons,
        key,
        ...(includeUnsettled ? { unsettled: apiBudget.listUnsettled(p) } : {}),
      };
    };
    if (provider !== undefined) {
      const key = keyStatus ?? apiKeys.status(provider);
      const item = apiBudget.status(provider, { keyFingerprint: key?.configured ? key.key_fingerprint : null });
      return formatProvider(provider, item, key);
    }
    const fps = Object.fromEntries(API_KEY_ALLOWED_PROVIDERS.map((p) => [p, apiKeys.fingerprint(p)]));
    const st = apiBudget.status(undefined, { keyFingerprints: fps });
    const providers = Object.fromEntries(API_KEY_ALLOWED_PROVIDERS.map((p) => [
      p, formatProvider(p, st.providers[p], apiKeys.status(p)),
    ]));
    return { supported: apiKeys.supported, pricing: st.pricing, providers };
  };
  const readProviderWalletSummary = (provider, ensureLocalConfirmReadable) => {
    let keyStatus;
    try { keyStatus = apiKeys.status(provider); } catch { return { provider, status: "unreadable" }; }
    if (keyStatus?.corrupt) return { provider, status: "unreadable" };
    if (!keyStatus?.configured) return null;
    if (!ensureLocalConfirmReadable()) return { provider, status: "unreadable" };
    try {
      if (isCorruptLocalRecord(local.apiBilling(provider)) || isCorruptLocalRecord(local.apiOrgVerify(provider))) {
        return { provider, status: "unreadable" };
      }
    } catch {
      return { provider, status: "unreadable" };
    }
    let item;
    try {
      item = readApiReviewStatus(provider, { keyStatus, includeUnsettled: false });
    } catch {
      return { provider, status: "unreadable" };
    }
    if (!item) return { provider, status: "unreadable" };
    return {
      provider,
      credit_usd: typeof item.credit_usd === "number" && Number.isFinite(item.credit_usd) ? item.credit_usd : 0,
      spent_usd: typeof item.spent_usd === "number" && Number.isFinite(item.spent_usd) ? item.spent_usd : 0,
      available_usd: typeof item.available_usd === "number" && Number.isFinite(item.available_usd) ? item.available_usd : 0,
      unsettled_count: Number.isInteger(item.unsettled_count) && item.unsettled_count >= 0 ? item.unsettled_count : 0,
    };
  };
  const refreshApiWalletCache = () => {
    let localReloaded = false;
    let localConfirmOk = true;
    const ensureLocalConfirmReadable = () => {
      if (!localReloaded) {
        localReloaded = true;
        try { local.reload(); } catch { localConfirmOk = false; }
      }
      return localConfirmOk;
    };
    const wallets = [];
    for (const provider of API_KEY_ALLOWED_PROVIDERS) {
      const entry = readProviderWalletSummary(provider, ensureLocalConfirmReadable);
      if (entry) wallets.push(entry);
    }
    apiWalletCache = { wallets, updatedAtMs: now().getTime() };
    return wallets;
  };
  const getCockpitApiWallets = () => {
    const nowMs = now().getTime();
    if (apiWalletCache && nowMs >= apiWalletCache.updatedAtMs && (nowMs - apiWalletCache.updatedAtMs) < API_WALLET_CACHE_TTL_MS) {
      return apiWalletCache.wallets.map((w) => ({ ...w }));
    }
    return refreshApiWalletCache().map((w) => ({ ...w }));
  };
  const accounts = new AccountStore(dataDir);
  const projects = new ProjectRegistry(dataDir, { readAcl: projectReadAcl });
  // Dấu vết của bản trước A29 (kể cả khi sổ dự án rỗng) thì là máy nâng cấp: giữ danh sách che và luật cũ.
  const upgraded = ["projects.json", "roles.json", "accounts.json", "wo"].some((name) => existsSync(path.join(dataDir, name)));
  const policies = new PolicyStore({ dataDir, now, log, upgraded, existing: (() => {
    try { return projects.list().filter((p) => !p.git_trust_only); } catch { return null; }
  })() });
  const notes = new ProjectNotes({ dataDir, rules: () => redact, clean: (text) => !hasTypedSecret(text) && redactLog(text, redact) === text });
  const emit = (event) => server?.broadcast(event);

  const must = (id) => { const p = store.get(id); if (!p) throw new HttpError(404, `Khong co ho so ${id}`); return p; };
  const exists = (f) => { try { lstatSync(f); return true; } catch { return false; } };
  const guard = (p, { fresh = false } = {}) => { const seatDir = path.join(seatsRoot, p.profile_id); return runGuard(p, { env, pins, exeRules, local, identity, seatsRoot, ancestorLimit: seatAncestorLimit, seatDir, seatPending: !exists(seatDir), now: now(), fresh }); };
  const wslDefs = JSON.parse(readFileSync(path.join(seatdefsDir, "wsl.json"), "utf8"));
  const wsl = new WslSeatManager({ dataDir, run: wslRun, defs: wslDefs, redact: (text, options) => redact(text, options),
    log: (event) => { if (!closing) log(event); }, ...(wslLxss ? { lxss: wslLxss } : {}) });
  policies.setRegistry(() => projects.list().filter((p) => !p.git_trust_only));
  wsl.mcpLines = (distro) => policies.mcpLines(distro);
  // D-104: tạo máy công ty từ giao diện. File Ubuntu .wsl do Owner tự tải từ trang chính thức; app chỉ tìm ĐÚNG tên file ghim
  // ở thư mục dữ liệu (images) và thư mục Downloads của tài khoản này, rồi kiểm SHA-256 ghim trước khi tạo. Không tự tải.
  const IMAGE_DIRS = imageDirs ?? [path.join(dataDir, "images"), ...(env.USERPROFILE ? [path.join(env.USERPROFILE, "Downloads")] : [])];
  const findImage = () => { for (const d of IMAGE_DIRS) { const f = path.join(d, wslDefs.image.file); if (existsSync(f)) return f; } return null; };
  const createJobs = new Map(); let createBusy = false; let jobSeq = 0;
  // WP-18: đầu ra PTY chỉ đẩy qua websocket cục bộ cho UI; không ghi log/ledger.
  // G3 P0-3 / G3R2-F01..F07: PTY và ACP dùng chung danh sách phiên sống (theo view: profile_id), khóa theo distro cho mở/dừng/dọn,
  // cgroup theo mã phiên (không quét tiến trình của user ghế), ghi mã phiên đang sống để khởi động lần sau dọn ghế mồ côi.
  const tracker = new SeatTracker(dataDir, { now });
  const overviewTags = new Map();
  if (tracker.corrupt) {
    log({ level: "warn", msg: tracker.lockAll
      ? "So phien bi hong va chua phuc hoi duoc; khoa moi may den khi khac phuc va khoi dong lai"
      : "So phien bi hong; da luu ban sao va khoa cac may den khi cap nhat cau hinh may" });
  }
  const track = (t) => tracker.add(t), untrack = (tag) => tracker.remove(tag);
  const lock = new OverviewDistroLock();
  const autoSpawnLock = (distro, signal) => (launch) => lock.run(distro, launch, { signal });
  // V1.2-B: proxy của phiên chặn tên miền ngoài danh sách; ghi nhật ký (chỉ tên miền và cổng, mỗi tên một lần mỗi phiên).
  const netDeny = (kind) => (s, host) => log({ level: "warn", msg: `Proxy ghe ${kind} ${s.profileId} chan ${host}` });
  const vendorNet = (provider) => wslDefs.clis?.[provider]?.net_allow ?? [];
  // C9: mọi lượt AI trong máy công ty đi qua đây; hãng chưa được nhận dữ liệu kinh doanh của một dự án trên máy đó thì không mở.
  const bizReason = (distro) => "Hãng này chưa được nhận dữ liệu kinh doanh của dự án " + policies.businessIn(distro).join(", ")
    + ". Đổi ở Cài đặt, Luật của dự án, mục Dữ liệu và mạng.";
  const netAllow = (distro, provider, reach = null) => {
    if (policies.distroBlocked(distro).includes(provider)) throw Object.assign(new HttpError(409, "BIZ_VENDOR: " + bizReason(distro)), { code: "BIZ_VENDOR" });
    return [...vendorNet(provider), ...reachHosts(reach)];
  };
  const onSeatExit = (kind) => (view) => {
    emit({ type: kind + "_exit", ...view });
    if (closing) return;
    const { status, profile_id, exit_code, account_id } = view;
    const provider = store.get(profile_id)?.provider;
    if (account_id && provider) limits.markStale(view.distro, [{ account_id, provider }]);
    else if (provider) limits.markStale(view.distro, [provider]);
    log({ level: status === "cleanup_pending" ? "warn" : "info",
      msg: "Ghe " + kind.toUpperCase() + " " + profile_id + " ket thuc (" + status + ")" });
    if (status === "exited" && exit_code !== 0) log({ level: "warn", msg: SESSION_DROP });
  };
  const ptys = new PtyManager({ run: wslRun, track, untrack, onNetDeny: netDeny("PTY"),
    onOutput: (id, data) => emit({ type: "pty", id, data }), onExit: onSeatExit("pty") });
  // WP-17: ghế acp; nội dung hội thoại chỉ đẩy qua websocket cục bộ, không ghi log/ledger.
  const acps = new AcpManager({ run: wslRun, track, untrack, onNetDeny: netDeny("ACP"),
    onEvent: (id, e) => {
      emit({ type: "acp", id, event: e });
      if (e.kind !== "done") return;
      const { profile_id, distro, account_id } = acps.view(id);
      const provider = store.get(profile_id)?.provider;
      if (account_id && provider) limits.markStale(distro, [{ account_id, provider }]);
      else if (provider) limits.markStale(distro, [provider]);
    }, onExit: onSeatExit("acp") });
  const logWo = (event) => { if (!closing) log(event); };
  const activeTurns = new Map();
  const activeApiTurns = new Map();
  const activeTests = new Map();
  const liveWoTags = new Set();
  const activeRunnerTags = new Map();
  const isWoTag = ({ kind }) => [
    "runner", "runner-guarded", "wo-test", "wo-test-guarded",
    "code-map-guarded", "checkout-guarded", "lost",
  ].includes(kind);
  const sameDistro = (a, b) => typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();
  const overviewActive = (distro) => [...overviewTags.values()].some((name) => sameDistro(name, distro));
  const pendingWoTags = (distro) => tracker.list().filter((t) => sameDistro(t.distro, distro) && isWoTag(t) && !liveWoTags.has(t.tag));
  const hasPendingWoCleanup = (distro) => tracker.lockAll || pendingWoTags(distro).length > 0;
  const woCleanupMessage = (distro) =>
    `Phiên trước trên máy ${distro} chưa dọn xong. Bấm "Cập nhật cấu hình máy" để khởi động lại máy này, rồi thử lại.`;
  const workConfigRun = (distro, args) => wslRun(["-d", distro, "-u", "seat", "--cd", "/", "-e",
    ...args], { preserveNul: true });
  const readGitTrust = (distro, project) => projectGitSnapshot(workConfigRun, distro, project);
  const approvedGitTrust = (distro, project) => projects.list()
    .find((entry) => entry.distro === distro && entry.name === project)?.git_trust;
  const requireGitTrust = async (distro, project) => {
    const approved = approvedGitTrust(distro, project);
    if (!validProject(project) || !approved?.hash || approved.hash !== (await readGitTrust(distro, project)).hash) {
      throw Object.assign(new Error("WO_GIT_TRUST"), { code: "WO_GIT_TRUST" });
    }
  };
  const requireDistroIdentity = async (distro) => {
    const checked = await wsl.checkIdentity(distro);
    if (!checked.ok) throw new HttpError(409, checked.code);
    return checked.identity;
  };
  const requireWoIdentity = async (wo) => {
    const current = await requireDistroIdentity(wo.distro);
    if (Object.hasOwn(wo, "distro_identity") && wo.distro_identity !== current) {
      throw new HttpError(409, "DISTRO_IDENTITY");
    }
    return current;
  };
  const projectData = (entry, distroIdentity = wsl.recordedIdentity(entry.distro)) => {
    const { name, distro, data_class } = entry;
    if (!wsl.owns(distro) || !distroIdentity || wsl.recordedIdentity(distro) !== distroIdentity) return null;
    const projectStore = projects.overviewStore(distro, name, distroIdentity, { redact });
    return projectStore ? { distro, store: projectStore, identity: { project_id: name, distro_identity: distroIdentity, data_class } } : null;
  };
  const projectRecipient = (provider, model) => allowedModel(provider, model, { a24: a24On })
    ? projectDataRecipient(store.list(), { provider, model, env }) : null;
  const loadProjectHandoff = ({ distro, project, distroIdentity, provider, model }) => {
    try {
      const entry = projects.get(distro, project);
      if (!entry || closing) return "";
      const data = projectData(entry, distroIdentity);
      return data ? projectHandoffBlock({ ...data, recipient: projectRecipient(provider, model), redact }) : "";
    } catch { return ""; }
  };
  const guardedWoSpawner = (distro, net) => (options) => {
    const args = wrapperArgs({ distro, net, ...options });
    args[13] = "import os; os.set_inheritable(8, False); " + args[13];
    return spawn("wsl.exe", [...args.slice(0, 9), "/bin/sh", "-c", WO_LAUNCH + 'shift; exec "$@"',
      "sh", options.tag, ...args.slice(9)], {
      windowsHide: true, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, WSL_UTF8: "1" },
    });
  };
  // V1.25.2: số token mọi lượt CLI (viết, rà, lập kế hoạch, Trưởng dự án). Lượt API đã có trong sổ ví.
  const onTokens = (row) => appendFileSync(path.join(dataDir, TURN_TOKENS_FILE), JSON.stringify({ at: now().toISOString(), ...row }) + "\n");
  const woRunner = new WoRunner({ run: wslRun, env, onTokens,
    track: (entry) => {
      liveWoTags.add(entry.tag);
      if (entry.wo_id) activeRunnerTags.set(entry.wo_id, entry.tag);
      track({ ...entry, kind: "runner-guarded" });
    },
  });
  // V1.7 R10-R12: đọc hạn mức từng hãng bằng runner riêng. Mã phiên ghi loại "pty" (không phải phiên WO, mở lại app thì tự dọn);
  // thêm loại mới vào sổ thì bản V1.6 đọc phải sẽ coi sổ là hỏng và khóa mọi máy.
  const limitRunner = new WoRunner({ run: wslRun, track: ({ tag, distro }) => track({ tag, distro, kind: "pty" }), untrack });
  const limitKey = (distro, provider, account) => (account?.account_id ? `${distro.toLowerCase()}:acct:${account.account_id}` : `${distro.toLowerCase()}:${provider}`);
  const limitTargets = (distro, provider, account = null) => {
    if (account?.account_id) {
      const origin = account.origin ?? accounts.get(account.account_id)?.origin;
      if (origin === "ao_managed") return [{ key: limitKey(distro, provider, account), item: account }];
    }
    const leg = account?.account_id ? account : accounts.findLegacy(distro, provider);
    const out = [{ key: limitKey(distro, provider, null), item: provider }];
    if (leg?.account_id) out.push({ key: limitKey(distro, provider, leg), item: leg });
    return out;
  };
  const limitActive = new Map();
  const limitUnsettled = new Map();
  const limitUnclosed = new Set();
  const accountSafe = new Map();
  // A20-e: cache email đã che và cờ API tính tiền trong RAM theo (account_id, auth_epoch); không ghi đĩa, không ghi log.
  const accountEmails = new Map();
  const accountPaidApi = new Map();
  const legacyEmails = new Map();
  // C1202-05: chia sẻ trạng thái đăng nhập đã quan sát của tài khoản gốc theo (máy, hãng) sang dữ liệu hạn mức & tổng quan.
  const legacyAuthObserved = new Map();
  const legacyAuthGenerations = new Map();
  const legacyKey = (distro, provider) => `${distro.toLowerCase()}:${provider}`;
  const legacyAuthGeneration = (distro, provider) => {
    const key = legacyKey(distro, provider);
    if (!legacyAuthGenerations.has(key)) legacyAuthGenerations.set(key, Symbol());
    return legacyAuthGenerations.get(key);
  };
  const resetLegacyAuth = (distro, provider) => {
    const key = legacyKey(distro, provider);
    legacyAuthGenerations.delete(key);
    legacyAuthObserved.delete(key);
    legacyEmails.delete(key);
  };
  const noteLegacyAuth = (distro, provider, state) => {
    if (typeof distro !== "string" || !distro || typeof provider !== "string" || !provider) return;
    const key = legacyKey(distro, provider);
    if (state === "in" || state === "out" || state === "paid_api") legacyAuthObserved.set(key, state);
    else legacyAuthObserved.delete(key);
  };
  const clearLegacyAuthForDistro = (distro) => {
    if (typeof distro !== "string" || !distro) return;
    for (const provider of VENDORS) resetLegacyAuth(distro, provider);
  };
  const legacyObservedOut = (distro, provider) => {
    if (typeof distro !== "string" || !distro || typeof provider !== "string" || !provider) return false;
    const st = legacyAuthObserved.get(legacyKey(distro, provider));
    return st === "out" || st === "paid_api";
  };
  const legacyObservedIn = (distro, provider) => {
    if (typeof distro !== "string" || !distro || typeof provider !== "string" || !provider) return false;
    if (logins.isTargetBusy({ distro, provider })) return false;
    return legacyAuthObserved.get(legacyKey(distro, provider)) === "in";
  };
  let autoRunner = null;
  const hasActiveAuto = (distro) => Boolean(autoRunner?.hasActiveDistro(distro));
  const LEGACY_REAUTH_MSG = "Tài khoản gốc vừa đổi phiên đăng nhập hoặc đăng xuất nên cần xác nhận lại $0 cho phiên mới trước khi mở ghế.";
  const AUTH_UNKNOWN_MSG = "Chưa kiểm tra được trạng thái đăng nhập của tài khoản này sau 2 lần thử nên chưa mở lượt. Hãy thử lại sau.";
  const legacyRevokedEntry = (distro, provider) => (
    typeof distro === "string" && typeof provider === "string"
      ? accounts.listLegacyRevoked({ distro }).find((r) => r.provider === provider) ?? null
      : null
  );
  // C1201-01: một hàm kiểm xác nhận $0 dùng chung cho cả tài khoản gốc (kể cả chưa có bản ghi legacy_seat) lẫn tài khoản bổ sung.
  const checkAccount = (acct, { distro = null, provider = null, strictExpiry = false } = {}) => {
    const d = acct?.distro ?? distro;
    const p = acct?.provider ?? provider;
    const rev = (!acct || acct.origin === "legacy_seat") && d && p ? legacyRevokedEntry(d, p) : null;
    return checkSeatAttestation(acct ?? null, {
      distro: d, provider: p, env, local, identity, now: now(), strictExpiry,
      legacyRevoked: Boolean(rev),
      legacyRevokedReason: rev?.reason ?? null,
      legacyObservedOut: Boolean(!acct && d && p && legacyObservedOut(d, p)),
      legacyObservedIn: Boolean(!acct && d && p && legacyObservedIn(d, p)),
    });
  };
  const checkProviderSeat = (distro, provider, opts = {}) =>
    checkAccount(accounts.findLegacy(distro, provider) ?? null, { distro, provider, ...opts });
  const accountNeedsLogin = (acct) => Boolean(
    acct && (acct.auth_state !== "logged_in" || accountPaidApi.get(acct.account_id) === acct.auth_epoch),
  );
  const providerNeedsLogin = (distro, provider) => {
    const leg = accounts.findLegacy(distro, provider);
    if (leg) return accountNeedsLogin(leg);
    // C1202-206: sau khi đăng nhập lại tài khoản gốc chưa ánh xạ và CLI đã xác minh "in",
    // hiển thị "Cần xác nhận $0" thay vì "Cần đăng nhập", đồng thời vẫn giữ legacy_revoked làm chốt chạy.
    if (legacyObservedIn(distro, provider)) return false;
    const rev = legacyRevokedEntry(distro, provider);
    if (rev && LEGACY_LOGIN_REVOKE_REASONS.has(rev.reason)) return true;
    return legacyObservedOut(distro, provider);
  };
  const accountNeedsAttest = (acct) => {
    if (!acct || acct.enabled !== true || acct.kill_switch !== false) return false;
    if (accountNeedsLogin(acct)) return false;
    return isAttestationBlocked(checkAccount(acct));
  };
  const providerNeedsAttest = (distro, provider) => {
    const leg = accounts.findLegacy(distro, provider);
    if (leg) return accountNeedsAttest(leg);
    if (providerNeedsLogin(distro, provider)) return false;
    return isAttestationBlocked(checkProviderSeat(distro, provider));
  };
  const assertLegacyNotRevoked = (distro, provider) => {
    if (accounts.isLegacyRevoked(distro, provider)) {
      throw guardFail("ACCOUNT_GUARD", [{ code: "LEGACY_REAUTH_REQUIRED", message: LEGACY_REAUTH_MSG }]);
    }
  };
  const verifyAccountOk = async (distro, acct, signal) => {
    const v = await wsl.verify(distro, { account: acct, ...(signal ? { signal } : {}) });
    return { v, ok: acct.provider === "openai" ? (v.non_codex_ok ?? v.ok) && (v.codex_ok ?? v.ok) : (v.non_codex_ok ?? v.ok) };
  };
  const assertNotLoggingIn = ({ distro, provider, account = null, accountId = null }) => {
    const target = { distro, provider, account, accountId };
    if (logins.isTargetLive(target)) {
      throw new HttpError(409, "LOGIN_IN_PROGRESS: dang co luot dang nhap tai khoan nay; huy hoac cho xong truoc");
    }
    if (logins.isTargetBusy(target)) {
      throw new HttpError(409, "LOGIN_STOP_PENDING: lenh dang nhap truoc chua dung han trong may cong ty");
    }
  };
  const invalidateIfEpochMatch = ({ account, expectedEpoch, nextState, paidApi = false }) => {
    if (!account?.account_id) return null;
    const cur = accounts.get(account.account_id);
    if (!cur) return null;
    if (expectedEpoch !== undefined && expectedEpoch !== null && cur.auth_epoch !== expectedEpoch) return null;
    if (logins.isTargetBusy({ distro: cur.distro, provider: cur.provider, account: cur, accountId: cur.account_id })) return null;
    const hasAttest = cur.owner_attested_at !== null || cur.overage_guard_checked_at !== null
      || local.accountAttest(cur.account_id) !== null;
    let updated = cur;
    if (cur.auth_state !== nextState || hasAttest) {
      updated = invalidateAuth({
        store: accounts, local, accountId: cur.account_id, nextState, onInvalidateCache: invalidateAccountCache, now,
      });
    }
    if (paidApi) accountPaidApi.set(updated.account_id, updated.auth_epoch);
    return updated;
  };
  const requireAccountReady = (accountId, { distro, provider, role } = {}) => {
    const a = accounts.get(accountId);
    if (!a) throw new HttpError(404, `ACCOUNT_NOT_FOUND: ${accountId}`);
    if ((distro && !sameDistro(a.distro, distro)) || (provider && a.provider !== provider)) throw new HttpError(409, "ACCOUNT_IDENTITY_MISMATCH");
    if (role === "pl" && !PL_VENDORS.includes(a.provider)) throw new HttpError(409, "DASH_PL_PROVIDER");
    assertNotLoggingIn({ distro: a.distro, provider: a.provider, account: a, accountId: a.account_id });
    const g = checkAccount(a);
    if (!g.ok) {
      const reasons = isAttestationBlocked(g) && !g.reasons.some((r) => r.code === "LEGACY_REAUTH_REQUIRED")
        ? [{ code: g.reasons[0]?.code ?? "OWNER_ATTEST_MISSING", message: unattestedAccountReason(a.provider, a.distro) }, ...g.reasons.slice(1)]
        : g.reasons;
      throw guardFail("ACCOUNT_GUARD", reasons);
    }
    return a;
  };
  const requireLegacyReady = (distro, provider, { role } = {}) => {
    if (role === "pl" && !PL_VENDORS.includes(provider)) throw new HttpError(409, "DASH_PL_PROVIDER");
    const leg = accounts.findLegacy(distro, provider);
    if (leg) return requireAccountReady(leg.account_id, { distro, provider, role });
    assertNotLoggingIn({ distro, provider });
    const g = checkProviderSeat(distro, provider);
    if (!g.ok) throw guardFail("ACCOUNT_GUARD", g.reasons);
    return null;
  };
  // C1202-201: đọc lại hồ sơ ghế, tài khoản, auth_epoch và xác nhận $0 ngay trước khi mở PTY/ACP, sau mọi bước bất đồng bộ.
  const recheckSeatAccountBeforeSpawn = (pCur, expectedAcct, { distro }) => {
    const pFinal = must(pCur.profile_id);
    if (pFinal.provider !== pCur.provider || pFinal.connection_type !== pCur.connection_type) {
      throw new HttpError(409, "PROFILE_CHANGED: ho so ghe vua thay doi");
    }
    const badFinal = wslSeatGuard(pFinal);
    if (badFinal.length) throw guardFail("Guard chan", badFinal);
    if (!expectedAcct) {
      const curLeg = requireLegacyReady(distro, pFinal.provider);
      if (curLeg) {
        throw guardFail("ACCOUNT_GUARD", [{
          code: "ACCOUNT_AUTH_EPOCH_MISMATCH", message: unattestedAccountReason(pFinal.provider, distro),
        }]);
      }
      assertNotLoggingIn({ distro, provider: pFinal.provider });
      return null;
    }
    const cur = accounts.get(expectedAcct.account_id);
    if (!cur) {
      if (expectedAcct.origin === "legacy_seat" && accounts.isLegacyRevoked(distro, pFinal.provider)) {
        throw guardFail("ACCOUNT_GUARD", [{ code: "LEGACY_REAUTH_REQUIRED", message: LEGACY_REAUTH_MSG }]);
      }
      throw guardFail("ACCOUNT_GUARD", [{
        code: "OWNER_ATTEST_MISSING", message: unattestedAccountReason(pFinal.provider, distro),
      }]);
    }
    if (!sameDistro(cur.distro, distro) || cur.provider !== pFinal.provider) {
      throw new HttpError(409, "ACCOUNT_IDENTITY_MISMATCH");
    }
    if (cur.auth_epoch !== expectedAcct.auth_epoch) {
      throw guardFail("ACCOUNT_GUARD", [{
        code: "ACCOUNT_AUTH_EPOCH_MISMATCH", message: unattestedAccountReason(pFinal.provider, distro),
      }]);
    }
    requireAccountReady(cur.account_id, { distro, provider: pFinal.provider });
    assertNotLoggingIn({ distro, provider: pFinal.provider, account: cur, accountId: cur.account_id });
    return cur;
  };
  const noteLimitUnsettled = (key, tag, closed) => {
    if (!tag) return;
    let tags = limitUnsettled.get(key);
    if (!tags) { tags = new Set(); limitUnsettled.set(key, tags); }
    tags.add(tag);
    if (!closed) limitUnclosed.add(tag);
  };
  const clearLimitTags = (distro) => {
    const prefix = distro.toLowerCase() + ":";
    for (const [key, tags] of limitUnsettled) {
      if (!key.startsWith(prefix)) continue;
      for (const tag of tags) { limitUnclosed.delete(tag); untrack(tag); }
      limitUnsettled.delete(key);
    }
  };
  const settleLimitTags = async (distro, provider, account = null) => {
    for (const { key } of limitTargets(distro, provider, account)) {
      const tags = limitUnsettled.get(key);
      if (!tags?.size) continue;
      for (const tag of [...tags]) {
        if (limitUnclosed.has(tag)) continue;
        if (await cgroupCleanup(wslRun, distro, tag) === "clean") {
          untrack(tag);
          tags.delete(tag);
        }
      }
      if (!tags.size && limitUnsettled.get(key) === tags) limitUnsettled.delete(key);
    }
  };
  const prepareLimitDir = async (distro, signal) => {
    const res = await wslRun([
      "-d", distro, "-u", "root", "--cd", "/", "-e", "/usr/bin/env", "-i",
      "/usr/bin/python3", "-I", "-S", "-c", LIMIT_DIR_PY, READ_DIR,
    ], { timeoutMs: 15_000, ...(signal ? { signal } : {}) }).catch(() => null);
    if (res?.code !== 0 || !/^AO_LIMIT_DIR_OK=1\r?$/m.test(String(res.out ?? ""))) {
      throw Object.assign(
        new HttpError(409, `LIMIT_DIR_UNSAFE: khong chuan bi duoc thu muc doc han muc ${READ_DIR}`),
        { code: "LIMIT_DIR_UNSAFE", preLaunch: true },
      );
    }
  };
  const limits = new LimitReader({
    dataDir,
    now: () => now().getTime(),
    log: (event) => { if (!closing) log(event); },
    authEpochOf: (distro, item) => (typeof item === "string"
      ? accounts.findLegacy(distro, item)?.auth_epoch
      : accounts.get(item?.account_id)?.auth_epoch),
    distroIdentityOf: (distro) => wsl.recordedIdentity(distro),
    legacyOf: (distro, provider) => accounts.findLegacy(distro, provider),
    checkAttest: (distro, item) => {
      if (typeof item === "string") {
        const leg = accounts.findLegacy(distro, item);
        const ok = checkAccount(leg, { distro, provider: item }).ok;
        if (ok) return { ok: true };
        const loggedOut = providerNeedsLogin(distro, item);
        return { ok: false, logged_out: loggedOut, blocked_reason: !loggedOut && providerNeedsAttest(distro, item) ? "needs_attest" : null };
      }
      const cur = item?.account_id ? accounts.get(item.account_id) : null;
      const ok = Boolean(cur && cur.auth_epoch === item.auth_epoch && checkAccount(cur, { distro, provider: item.provider }).ok);
      if (ok) return { ok: true };
      const loggedOut = accountNeedsLogin(cur);
      return { ok: false, logged_out: loggedOut, blocked_reason: !loggedOut && accountNeedsAttest(cur) ? "needs_attest" : null };
    },
    validateCached: ({ distro, distro_identity, kind, key, auth_epoch }) => {
      if (!wsl.owns(distro)) return false;
      const curDistroId = wsl.recordedIdentity(distro);
      if (distro_identity !== undefined && distro_identity !== null) {
        if (!curDistroId || distro_identity !== curDistroId) return false;
      }
      if (kind === "account") {
        const acct = accounts.get(key);
        if (!acct || acct.distro.toLowerCase() !== distro.toLowerCase()) return false;
        if (curDistroId && acct.distro_identity !== curDistroId) return false;
        if (!checkAccount(acct, { distro, provider: acct.provider }).ok) return false;
        return Number.isInteger(auth_epoch) && auth_epoch >= 1 && acct.auth_epoch === auth_epoch;
      }
      const leg = accounts.findLegacy(distro, key);
      if (!leg) return false;
      if (curDistroId && leg.distro_identity !== curDistroId) return false;
      if (!checkAccount(leg, { distro, provider: key }).ok) return false;
      return Number.isInteger(auth_epoch) && auth_epoch >= 1 && leg.auth_epoch === auth_epoch;
    },
    onLoggedOut: ({ distro, provider, account, expectedEpoch, isAuto, signal }) => {
      const invalidate = () => {
        const target = account?.account_id ? accounts.get(account.account_id) : accounts.findLegacy(distro, provider);
        invalidateIfEpochMatch({ account: target, expectedEpoch, nextState: "logged_out" });
      };
      return isAuto ? lock.run(distro, invalidate, { signal }) : invalidate();
    },
    runOnce: async (input) => {
      if (!input.isAuto && hasActiveAuto(input.distro)) {
        throw Object.assign(new Error("LIMIT_STOPPED"), { code: "LIMIT_STOPPED" });
      }
      const assertLimitAccountReady = (expectedId = null, expectedEpoch = null) => {
        const live = expectedId
          ? accounts.get(expectedId)
          : (input.account ? accounts.get(input.account.account_id) : accounts.findLegacy(input.distro, input.provider));
        if (!live && !input.account && accounts.isLegacyRevoked(input.distro, input.provider)) {
          throw Object.assign(new HttpError(409, `ACCOUNT_GUARD: ${LEGACY_REAUTH_MSG}`), { code: "LEGACY_REAUTH_REQUIRED", preLaunch: true });
        }
        const needEpoch = expectedEpoch ?? input.account?.auth_epoch ?? null;
        if (!live || !sameDistro(live.distro, input.distro) || live.provider !== input.provider
            || (needEpoch !== null && live.auth_epoch !== needEpoch)
            || !checkAccount(live, { distro: input.distro, provider: input.provider, strictExpiry: Boolean(input.isAuto) }).ok
            || logins.isTargetBusy({ distro: input.distro, provider: input.provider, account: live, accountId: live.account_id })) {
          throw Object.assign(new HttpError(409, `ACCOUNT_GUARD: ${unattestedAccountReason(input.provider, input.distro)}`), {
            code: "NEEDS_ATTEST", preLaunch: true,
          });
        }
        return live;
      };
      const cur = assertLimitAccountReady();
      const acct = input.account ?? cur;
      const expectedId = cur.account_id;
      const expectedEpoch = cur.auth_epoch;
      // Các lượt đọc thường đã chạy trong khóa máy. Auto chỉ lấy khóa ở điểm mở CLI.
      const withSpawnLock = input.isAuto ? autoSpawnLock(input.distro, input.signal) : undefined;
      await verifyAccountIdentity({ account: cur, wsl, run: wslRun });
      // A2-03: kiểm lại cấu hình tính tiền và kiểu đăng nhập ngay trước lệnh đọc hạn mức có thể gọi model (claude -p), không dùng kết quả lưu.
      if (input.role === "usage" && (input.provider === "anthropic" || input.provider === "openai")) {
        if (checkEnv(env).length) {
          throw Object.assign(new HttpError(409, "LIMIT_BILLING: moi truong co bien tinh tien API"), { code: "ENV_BILLING", preLaunch: true });
        }
        if (input.provider === "anthropic") {
          const bill = await checkTurnBilling({ distro: input.distro, provider: input.provider, account: acct, signal: input.signal, withSpawnLock });
          if (!bill.ok) {
            throw Object.assign(
              new HttpError(409, `${bill.code}: ${bill.message ?? bill.reasons.join(", ")}`),
              { code: bill.code, preLaunch: true, loggedOut: bill.code === "AUTH_NOT_LOGGED_IN" },
            );
          }
        } else {
          const cfg = await checkBillingCfg(input.distro, input.provider, acct, input.signal);
          if (!cfg.ok) {
            throw Object.assign(new HttpError(409, `BILLING_CONFIG: ${cfg.reasons.join(", ")}`), { code: "BILLING_CONFIG", preLaunch: true });
          }
        }
      }
      if (acct?.origin !== "ao_managed") {
        await prepareLimitDir(input.distro, input.signal);
      }
      if (!input.isAuto && hasActiveAuto(input.distro)) {
        throw Object.assign(new Error("LIMIT_STOPPED"), { code: "LIMIT_STOPPED" });
      }
      // C1202-201: đối chiếu lại tài khoản, auth_epoch và xác nhận $0 sau mọi bước bất đồng bộ, ngay trước lúc mở tiến trình.
      assertLimitAccountReady(expectedId, expectedEpoch);
      const key = limitKey(input.distro, input.provider, acct);
      limitActive.set(key, (limitActive.get(key) ?? 0) + 1);
      const spawnLimit = ptySpawnerFor(input.distro, vendorNet(input.provider));
      let tag = null;
      let child = null;
      let childClosed = false;
      let waitingLateClose = false;
      const onLateClose = () => {
        childClosed = true;
        if (!waitingLateClose || !tag) return;
        waitingLateClose = false;
        limitUnclosed.delete(tag);
        if (!closing && wsl.owns(input.distro) && limitUnsettled.get(key)?.has(tag)) {
          void lock.run(input.distro, () => settleLimitTags(input.distro, input.provider, acct)).catch(() => {});
        }
      };
      const isChildClosed = () => Boolean(childClosed || (child && (child.exitCode != null || child.signalCode != null)));
      try {
        const result = await limitRunner.runOnce({ ...input, woId: "limits", defs: wslDefs, withSpawnLock,
          ...(acct?.origin === "ao_managed" ? { wsMode: "empty" } : { workdir: READ_DIR }),
          beforeSpawn: () => {
            if (!input.isAuto && hasActiveAuto(input.distro)) {
              throw Object.assign(new Error("LIMIT_STOPPED"), { code: "LIMIT_STOPPED" });
            }
            assertLimitAccountReady(expectedId, expectedEpoch);
          },
          spawner: (options) => {
            tag = options.tag;
            child = spawnLimit(options);
            if (child && child.exitCode == null && child.signalCode == null) {
              child.once?.("close", onLateClose);
            } else if (child) {
              childClosed = true;
            }
            return child;
          } });
        const closedNow = Boolean(result.closed || isChildClosed());
        if (result.cleanup !== "clean" || !closedNow) {
          noteLimitUnsettled(key, result.tag, closedNow);
          if (!closedNow && child) {
            waitingLateClose = true;
          } else if (closedNow && !result.closed && result.tag && !closing && wsl.owns(input.distro)) {
            void lock.run(input.distro, () => settleLimitTags(input.distro, input.provider, acct)).catch(() => {});
          }
        }
        return result;
      } catch (error) {
        const closedNow = Boolean(!child || isChildClosed());
        noteLimitUnsettled(key, tag, closedNow);
        if (!closedNow && tag && child) {
          waitingLateClose = true;
        } else if (closedNow && tag && !closing && wsl.owns(input.distro)) {
          void lock.run(input.distro, () => settleLimitTags(input.distro, input.provider, acct)).catch(() => {});
        }
        throw error;
      } finally {
        if (!waitingLateClose) child?.off?.("close", onLateClose);
        const remaining = (limitActive.get(key) ?? 1) - 1;
        if (remaining > 0) limitActive.set(key, remaining);
        else limitActive.delete(key);
      }
    } });
  const hasRunningLimitRead = (distro, provider, account = null) => {
    for (const { key, item } of limitTargets(distro, provider, account)) {
      if (limits.isReading(distro, item) || (limitActive.get(key) ?? 0) > 0) return true;
      for (const tag of limitUnsettled.get(key) ?? []) if (limitUnclosed.has(tag)) return true;
    }
    return false;
  };
  const hasActiveLimitRead = (distro, provider, account = null) => {
    if (hasRunningLimitRead(distro, provider, account)) return true;
    return limitTargets(distro, provider, account).some(({ key }) => (limitUnsettled.get(key)?.size ?? 0) > 0);
  };
  // Cửa sổ app hỏi /api/limits đều đặn; lâu không hỏi nghĩa là không còn cửa sổ nào mở trên máy đó.
  const limitWatch = new Map();
  const limitJobs = new Map();
  const limitFailed = new Map();
  // Hãng nào đọc được trên máy này, theo lần kiểm máy gần nhất.
  const limitSafe = new Map();
  const limitChecked = new Map();
  // Lượt đọc đang chạy, để thoát app hoặc khi bật A22 thì hủy cả lượt chứ không chỉ lệnh đang mở.
  const limitReads = new Map();
  const limitAbortsByDistro = new Map();
  const trackLimitAbort = (distro, abort) => {
    const k = distro.toLowerCase();
    let set = limitAbortsByDistro.get(k);
    if (!set) { set = new Set(); limitAbortsByDistro.set(k, set); }
    set.add(abort);
    return () => {
      set.delete(abort);
      if (!set.size && limitAbortsByDistro.get(k) === set) limitAbortsByDistro.delete(k);
    };
  };
  const cancelLegacyLimits = (distro) => {
    if (typeof distro !== "string" || !distro) return;
    const set = limitAbortsByDistro.get(distro.toLowerCase());
    if (set) for (const abort of [...set]) abort.abort();
  };
  const noteVerified = (distro, v) => {
    // Codex cần cả phần chung lẫn phần riêng đạt, như khi chạy WO.
    const others = v.non_codex_ok ?? v.ok, codex = others && (v.codex_ok ?? v.ok);
    limitSafe.set(distro, VENDORS.filter((provider) => provider === "openai" ? codex : others));
    limitChecked.set(distro, now().getTime());
  };
  // Hãng đang giữ vai Trưởng dự án không phải hãng nghỉ.
  const restingNow = () => restingVendors(dash.roles().roles).filter((provider) => provider !== dash.pl().provider);
  const stripLimitNumbers = (entry, { status = null } = {}) => {
    const { five_hour: _fh, weekly: _wk, models: _m, groups: _g, stale: _st, ...rest } = entry;
    const nextStatus = status ?? (rest.status === "ok" ? "unread" : rest.status);
    return {
      ...rest,
      status: nextStatus,
      read_at: nextStatus === "ok" ? rest.read_at : null,
    };
  };
  const blockedReasonForProvider = (distro, provider, { resting = false, status = "unread" } = {}) => {
    if (resting) return "resting";
    if (status === "logged_out" || providerNeedsLogin(distro, provider)) return null;
    if (providerNeedsAttest(distro, provider)) return "needs_attest";
    return null;
  };
  const blockedReasonForAccount = (acct, { resting = false, status = "unread" } = {}) => {
    if (!acct) return resting ? "resting" : null;
    if (acct.origin === "legacy_seat" && resting) return "resting";
    if (status === "logged_out" || accountNeedsLogin(acct)) return null;
    if (accountNeedsAttest(acct)) return "needs_attest";
    return null;
  };
  // C1201-01: bỏ đường V1.8 chưa xác nhận $0; mọi tài khoản gốc lẫn bổ sung đều qua limitAccounts + checkAccount.
  const limitProviders = () => [];
  const watched = (distro) => now().getTime() - (limitWatch.get(distro) ?? -Infinity) < LIMIT_WATCH_MS;
  const allowAccountLimitRead = (distro) => (a) => {
    const cur = accounts.get(a.account_id);
    const resting = restingNow();
    return !closing && watched(distro) && !hasActiveAuto(distro) && Boolean(cur)
      && cur.auth_epoch === a.auth_epoch
      && !(cur.origin === "legacy_seat" && resting.includes(cur.provider))
      && checkAccount(cur).ok
      && !logins.isTargetBusy({ distro, provider: cur.provider, account: cur, accountId: cur.account_id });
  };
  const stopLimits = async () => {
    for (const set of limitAbortsByDistro.values()) for (const abort of set) abort.abort();
    for (const abort of limitReads.keys()) abort.abort();
    await Promise.allSettled([...limitReads.values(), limitRunner.stopAll()]);
  };
  // Trong lượt WO (đang giữ khóa của máy): chỉ đọc tài khoản gốc ĐÃ xác nhận $0 của các hãng KHÔNG chạy lượt này.
  const readLimitsDuringTurn = (distro, busy) => {
    if (closing || !watched(distro) || !limitSafe.has(distro) || hasActiveAuto(distro)) return null;
    const resting = restingNow();
    const safeProvs = limitSafe.get(distro) ?? [];
    const candidates = accounts.list({ distro, origin: "legacy_seat" }).filter((a) =>
      a.provider !== busy && !resting.includes(a.provider) && safeProvs.includes(a.provider) && checkAccount(a).ok,
    );
    const due = limits.due(distro, candidates, "turn");
    if (!due.length) return null;
    const abort = new AbortController();
    const untrackAbort = trackLimitAbort(distro, abort);
    const done = limits.read(distro, due, { signal: abort.signal, allowed: allowAccountLimitRead(distro) })
      .finally(() => { limitReads.delete(abort); untrackAbort(); })
      .catch(() => {});
    limitReads.set(abort, done);
    // WO không chờ lệnh đọc dọn xong quá lâu: mã phiên vẫn nằm trong sổ tới khi dọn xong.
    return { stop: () => {
      abort.abort();
      return Promise.race([done, new Promise((resolve) => { setTimeout(resolve, limitStopMs).unref?.(); })]);
    } };
  };
  // Ngoài WO: đọc trong khóa của máy, nhường ngay khi có việc khác chờ khóa.
  const limitAccounts = (distro) => {
    const resting = restingNow();
    const safeLegacy = limitSafe.get(distro) ?? VENDORS;
    return accounts.list({ distro }).filter((a) =>
      !(a.origin === "legacy_seat" && (resting.includes(a.provider) || !safeLegacy.includes(a.provider)))
      && checkAccount(a).ok,
    );
  };
  const readLimits = (distro, mode) => {
    if (closing || limitJobs.has(distro) || woStarts.has(distro) || hasActiveAuto(distro)
        || overviewActive(distro) || hasPendingWoCleanup(distro)) return;
    // Máy đang có lỗi thì không thử lại mỗi lần cửa sổ hỏi.
    const rested = (since) => mode === "force" || now().getTime() - (since.get(distro) ?? -Infinity) >= LIMIT_RETRY_MS;
    if (!rested(limitFailed)) return;
    // Lần kiểm máy trước không đạt thì kiểm lại khi Owner bấm làm mới, hoặc mở lại cửa sổ sau một lúc.
    if (mode !== "turn" && rested(limitChecked) && (limitSafe.get(distro)?.length ?? VENDORS.length) < VENDORS.length) limitSafe.delete(distro);
    if (!limits.due(distro, limitProviders(distro), mode).length && !limits.due(distro, limitAccounts(distro), mode).length) return;
    const job = recovery.then(() => lock.run(distro, async () => {
      const yields = () => closing || lock.waiting(distro) > 0 || !watched(distro) || hasActiveAuto(distro);
      const abort = new AbortController();
      const untrackAbort = trackLimitAbort(distro, abort);
      const timer = setInterval(() => { if (yields()) abort.abort(); }, 100);
      try {
        if (yields() || checkEnv(env).length) return;
        // Còn phiên WO chưa dọn thì để thao tác của Owner dọn: lượt đọc hạn mức không giữ khóa vì việc đó.
        if (hasPendingWoCleanup(distro)) return;
        // D2-02: lệnh đọc định danh treo thì cũng nhường khóa; lệnh đó chỉ đọc nên cứ để nó tự hết giờ.
        const gave = new Promise((resolve) => { abort.signal.addEventListener("abort", () => resolve(true), { once: true }); });
        if (await Promise.race([requireDistroIdentity(distro).then(() => false), gave])) return;
        // A20-c & C1201-01: đọc hạn mức riêng từng tài khoản bật đạt chốt $0 theo (distro, account_id, auth_epoch).
        const dueAccts = limits.due(distro, limitAccounts(distro), mode);
        if (dueAccts.length && !yields()) {
          const hasLegacyDue = dueAccts.some((a) => a.origin === "legacy_seat");
          if (hasLegacyDue && !limitSafe.has(distro)) {
            noteVerified(distro, await wsl.verify(distro, { signal: abort.signal }));
            if (yields()) return;
          }
          const safeLegacy = limitSafe.get(distro) ?? [];
          const verified = [];
          for (const acct of dueAccts) {
            if (yields()) break;
            if (acct.origin === "legacy_seat") {
              if (safeLegacy.includes(acct.provider)) verified.push(acct);
              continue;
            }
            const ak = `${distro.toLowerCase()}:${acct.account_id}`;
            if (!accountSafe.has(ak) && (await verifyAccountOk(distro, acct, abort.signal).catch(() => null))?.ok) accountSafe.set(ak, true);
            if (accountSafe.get(ak)) verified.push(acct);
          }
          if (verified.length && !yields()) {
            const done = limits.read(distro, verified, { signal: abort.signal, allowed: allowAccountLimitRead(distro) })
              .finally(() => limitReads.delete(abort));
            limitReads.set(abort, done); await done;
          }
        }
      } finally { clearInterval(timer); untrackAbort(); }
      limitFailed.delete(distro);
    })).catch((error) => { if (error.message === "VERIFY_STOPPED") return; limitFailed.set(distro, now().getTime()); if (!closing) log({ level: "warn", msg: `Chua doc duoc han muc tren ${distro}: ${String(error.message ?? error).slice(0, 200)}` }); })
      .finally(() => limitJobs.delete(distro));
    limitJobs.set(distro, job);
  };
  const limitsView = (distro) => {
    const { roles } = dash.roles();
    const resting = restingNow(), pl = dash.pl().provider;
    const distroAccounts = accounts.list({ distro });
    const stripGroups = (item) => {
      if (a24On || !item || !Object.hasOwn(item, "groups")) return item;
      const { groups: _groups, ...rest } = item;
      return rest;
    };
    const rawAcctViews = distroAccounts.length ? limits.viewAccounts(distro, distroAccounts).map(stripGroups) : [];
    const acctById = new Map(distroAccounts.map((a) => [a.account_id, a]));
    const acctViews = rawAcctViews.map((item) => {
      const acct = acctById.get(item.account_id);
      // C1201-301: chưa đăng nhập / đang chờ đăng nhập lại luôn xếp trước xác nhận $0.
      const loggedOut = accountNeedsLogin(acct) || item.status === "logged_out";
      const effectiveStatus = loggedOut ? "logged_out" : item.status;
      const blockedReason = blockedReasonForAccount(acct, {
        resting: resting.includes(item.provider), status: effectiveStatus,
      });
      // C1201-06 & C1201-07: không trả số lưu cho tài khoản không còn đạt chốt hoặc đã đăng xuất.
      const guardFailed = Boolean(acct && !checkAccount(acct).ok);
      const { blocked_reason: _rawBlocked, ...cleanItem } = item;
      const baseItem = loggedOut
        ? stripLimitNumbers(cleanItem, { status: "logged_out" })
        : (guardFailed || blockedReason === "needs_attest")
          ? stripLimitNumbers(cleanItem)
          : cleanItem;
      return blockedReason ? { ...baseItem, blocked_reason: blockedReason } : baseItem;
    });
    const legacyByProv = new Map(acctViews.filter((a) => a.origin === "legacy_seat").map((a) => [a.provider, a]));
    const projAccts = {};
    try {
      for (const p of projects.list()) {
        if (p.git_trust_only || !sameDistro(p.distro, distro)) continue;
        const bound = dash.projectAccounts(distro, p.name);
        if (bound && (bound.coder?.length || bound.auditor?.length)) {
          projAccts[p.name] = { coder: bound.coder ?? [], auditor: bound.auditor ?? [] };
        }
      }
    } catch { /* bỏ qua nếu sổ dự án đang lỗi */ }
    return { distro, reading: limitJobs.has(distro), wo_running: woStarts.has(distro),
      providers: limits.view(distro).map((rawEntry) => {
        const { blocked_reason: _rawBlocked, ...entry } = stripGroups(rawEntry);
        const leg = legacyByProv.get(entry.provider);
        const provLoggedOut = !leg && providerNeedsLogin(distro, entry.provider);
        const provRevoked = !leg && accounts.isLegacyRevoked(distro, entry.provider);
        let base = leg ? {
          provider: entry.provider, status: leg.status, read_at: leg.read_at,
          ...(leg.stale ? { stale: true } : {}),
          ...(leg.five_hour ? { five_hour: leg.five_hour, weekly: leg.weekly, models: leg.models } : {}),
          ...(a24On && leg.groups ? { groups: leg.groups } : {}),
        } : entry;
        if (provLoggedOut) {
          base = stripLimitNumbers(base, { status: "logged_out" });
        } else if (provRevoked || !leg) {
          base = stripLimitNumbers(base);
        }
        const isResting = resting.includes(entry.provider);
        const blockedReason = blockedReasonForProvider(distro, entry.provider, { resting: isResting, status: base.status });
        if (blockedReason === "needs_attest") {
          base = stripLimitNumbers(base);
        }
        return {
          ...base,
          resting: isResting,
          ...(blockedReason ? { blocked_reason: blockedReason } : {}),
          roles: [...Object.keys(roles).filter((role) => roles[role][0] === entry.provider), ...(entry.provider === pl ? ["pl"] : [])],
        };
      }),
      ...(acctViews.length ? { accounts: acctViews } : {}),
      ...(Object.keys(projAccts).length ? { project_accounts: projAccts } : {}) };
  };
  const limitDistro = (distro) => {
    if (typeof distro !== "string" || !NAME_RE.test(distro) || !wsl.owns(distro)) throw new HttpError(404, "NOT_OWNED: app khong quan ly may nay");
    return distro;
  };

  const quota = new QuotaMemory({ dataDir, now: () => now().getTime(), log: logWo, a24: a24On });
  const invalidateAccountCache = ({ account_id, distro, provider } = {}) => {
    if (!distro || !account_id) return;
    accountEmails.delete(account_id);
    accountPaidApi.delete(account_id);
    quota.invalidate(distro, account_id);
    limits.forget(distro, { account_id });
    accountSafe.delete(`${distro.toLowerCase()}:${account_id}`);
    if (provider && accounts.get(account_id)?.origin === "legacy_seat") {
      legacyEmails.delete(`${distro.toLowerCase()}:${provider}`);
      quota.forget(distro, provider);
      if (a24On) quota.forgetGroup(distro, provider, "");
      limits.forget(distro, provider);
    }
  };
  const accountView = (a) => {
    const em = accountEmails.get(a.account_id);
    const legEm = a.origin === "legacy_seat" && a.auth_state !== "logged_out" ? legacyEmails.get(`${a.distro.toLowerCase()}:${a.provider}`) : null;
    const okEm = em && em.epoch === a.auth_epoch ? em : null;
    const paidApi = accountPaidApi.get(a.account_id) === a.auth_epoch;
    return {
      ...a, masked_email: okEm?.email ?? legEm?.email ?? null, plan: paidApi ? PAID_API_LABEL : (okEm?.plan ?? legEm?.plan ?? null),
      ...(paidApi ? { paid_api: true } : {}), guard: checkAccount(a),
    };
  };
  const accountErr = (e) => {
    if (e instanceof HttpError) return e;
    const status = Number.isInteger(e?.httpStatus) ? e.httpStatus : Number.isInteger(e?.status) ? e.status : 409;
    const code = typeof e?.code === "string" ? e.code : "";
    const msg = String(e?.message ?? "ACCOUNT_ERROR");
    return new HttpError(status, code && !msg.startsWith(code) ? `${code}: ${msg}` : msg);
  };
  const checkAccountBusy = (acct, { preLock = false } = {}) => {
    const d = acct.distro;
    if (closing) throw new HttpError(409, "DISTRO_BUSY: app dang dong");
    if (hasRunningWo(d)) throw new HttpError(409, "DISTRO_BUSY: may dang chay WO; cho xong truoc");
    if (activeSessions(d).some((s) => (acct.origin === "ao_managed" ? s.account_id === acct.account_id : !s.account_id || s.account_id === acct.account_id))) {
      throw new HttpError(409, "ACCOUNT_BUSY: tai khoan dang co ghe chay; dung ghe truoc");
    }
    if (plChat.active(d)) throw new HttpError(409, "DISTRO_BUSY: Truong du an dang tra loi tren may nay; cho xong truoc");
    if (logins.hasLive(acct.provider, d, acct.account_id)) throw new HttpError(409, "LOGIN_IN_PROGRESS: dang co luot dang nhap tai khoan nay");
    if (!preLock && logins.isActive(acct.provider, d, acct.account_id)) throw new HttpError(409, "LOGIN_STOP_PENDING: lenh dang nhap truoc chua dung han");
    const limitBusy = preLock ? !limitJobs.has(d) && hasRunningLimitRead(d, acct.provider, acct) : hasActiveLimitRead(d, acct.provider, acct);
    if (limitBusy) throw new HttpError(409, "DISTRO_BUSY: dang doc han muc tai khoan nay; cho xong truoc");
  };
  // V1.25.1: một lối chạy bản đồ cho người viết, người rà và bước Lập kế hoạch (cùng công tắc code-map).
  const mapFor = async (distro, project, commit, task, signal) => {
    if (!dash.plugins().some(({ id, on }) => id === "code-map" && on)) return null;
    let tag;
    try {
      return await runCodeMap(wslRun, { distro, project, commit, task, git: WO_GIT, signal,
        track: (entry) => { track(entry); tag = entry.tag; liveWoTags.add(tag); },
        untrack, redact });
    } finally { if (tag) liveWoTags.delete(tag); }
  };
  const wos = new WoManager({
    projectHandoff: loadProjectHandoff,
    dataDir, dash, defs: wslDefs, quota, accounts, checkAccount, wsl, wslRun,
    projects, apiReview: ensureApiReview, now,
    onApiTurn: ({ woId, role, provider, phase } = {}) => {
      if (!woId) return;
      if (phase === "start") {
        const entry = { role, provider, channel: "api", since: now().toISOString(), live: null };
        activeApiTurns.set(woId, entry);
        activeTurns.set(woId, entry);
      } else if (phase === "end") {
        const entry = activeApiTurns.get(woId);
        if (entry && entry.role === role && entry.provider === provider) {
          activeApiTurns.delete(woId);
          if (activeTurns.get(woId) === entry) activeTurns.delete(woId);
        }
      }
    },
    ...(typeof wslStream === "function"
      ? {
        gitStream: (distro, args, { cwd, timeoutMs, signal } = {}) =>
          wslStream(["-d", distro, "-u", "seat", "--cd", cwd, "-e", ...WO_GIT, ...args], { timeoutMs, signal }),
      }
      : {}),
    redact: forwardRedactor(() => redact),
    runTests: (distro, options) => {
      let tag;
      // Mỗi máy chỉ chạy một WO một lúc (khóa theo máy), nên theo máy là đủ biết WO nào đang test.
      activeTests.set(distro, now().toISOString());
      return runWoTests(wslRun, distro, {
        ...options, git: WO_GIT, guarded: true,
        track: (entry) => { track(entry); tag = entry.tag; liveWoTags.add(tag); },
        untrack,
      }).finally(() => { activeTests.delete(distro); if (tag) liveWoTags.delete(tag); });
    },
    runner: {
      async runOnce(turnInput) {
        const { beforeSpawn, beforeAutoSpawn, ...input } = turnInput;
        const { woId, role, provider } = input;
        // Đọc hạn mức agy không phải một vai, nên màn WO không hiện là đang chạy vai nào.
        const turn = role !== "usage";
        const assertTurnAccountReady = (expectedId = null, expectedEpoch = null) => {
          if (turn && input.isAuto) {
            const aid = expectedId ?? input.account?.account_id;
            const live = aid ? accounts.get(aid) : null;
            const needEpoch = expectedEpoch ?? input.account?.auth_epoch;
            if (!live || !sameDistro(live.distro, input.distro) || live.provider !== provider
                || live.auth_epoch !== needEpoch
                || (input.account?.workspace && accountWorkspace(live) !== input.account.workspace)
                || !checkAutoAccount(live).ok) {
              throw autoError("AUTO_SEAT_IDENTITY");
            }
          }
          const live = expectedId
            ? accounts.get(expectedId)
            : (input.account ? accounts.get(input.account.account_id) : accounts.findLegacy(input.distro, provider));
          if (!live && !input.account && accounts.isLegacyRevoked(input.distro, provider)) {
            throw Object.assign(new Error(`ACCOUNT_GUARD: ${LEGACY_REAUTH_MSG}`), { code: "LEGACY_REAUTH_REQUIRED", status: 409 });
          }
          // C1201-01 & C1202-201: tài khoản gốc lẫn bổ sung đều qua đúng một hàm kiểm xác nhận $0 và auth_epoch.
          const needEpoch = expectedEpoch ?? input.account?.auth_epoch ?? null;
          if (!live || !sameDistro(live.distro, input.distro) || live.provider !== provider
              || (needEpoch !== null && live.auth_epoch !== needEpoch)
              || !checkAccount(live, { distro: input.distro, provider }).ok) {
            throw Object.assign(
              new Error(`ACCOUNT_GUARD: ${unattestedAccountReason(provider, input.distro)}`),
              { code: "ACCOUNT_GUARD", status: 409 },
            );
          }
          if (turn) assertNotLoggingIn({ distro: input.distro, provider, account: live, accountId: live.account_id });
          return live;
        };
        const turnRec = assertTurnAccountReady();
        const turnAcct = input.account ?? turnRec;
        const expectedTurnId = turnRec.account_id;
        const expectedTurnEpoch = turnRec.auth_epoch;
        if (turn) {
          const bill = await checkTurnBilling({
            distro: input.distro, provider, account: turnAcct, signal: input.signal, withSpawnLock: input.withSpawnLock,
          });
          if (!bill.ok) {
            if (bill.code === "AUTH_STATUS_UNKNOWN") {
              throw Object.assign(new Error(`AUTH_STATUS_UNKNOWN: ${bill.message}`), { code: "AUTH_STATUS_UNKNOWN" });
            }
            throw Object.assign(new Error(`WO_BILLING: ${bill.reasons.join(", ")}`), { code: "WO_BILLING" });
          }
        }
        // B2-02 & C1202-201: đối chiếu lại bản gán, auth_epoch và xác nhận $0 ngay trước khi tạo tiến trình, sau mọi bước bất đồng bộ.
        beforeSpawn?.();
        assertTurnAccountReady(expectedTurnId, expectedTurnEpoch);
        if (turn) {
          // Codex mới in từng bước trong lúc chạy; lượt rà có thể chứa bài học nháp thì không hiện (như OUTPUT_WITHHELD).
          const hidden = role === "auditor" && dash.plugins().some(({ id, on }) => id === "lessons-draft" && on);
          const live = provider === "openai" && !hidden ? new CodexActivity(forwardRedactor(() => redact)) : null;
          // V1.26: ghi model và mức suy nghĩ lúc mở lượt, để đổi cài đặt giữa chừng không đổi nhãn.
          activeTurns.set(woId, { role, provider, model: input.model ?? "", effort: input.effort ?? "", ...(input.account?.account_id ? { account_id: input.account.account_id } : {}), since: now().toISOString(), live });
          if (live) input.onErrorLine = (line) => live.line(line);
        }
        const reading = turn && !input.isAuto ? readLimitsDuringTurn(input.distro, provider) : null;
        try {
          if (beforeAutoSpawn) input.beforeAutoSpawn = (tag) => {
            try { beforeAutoSpawn(); }
            catch (error) { untrack(tag); throw error; }
          };
          input.beforeSpawn = () => {
            beforeSpawn?.();
            assertTurnAccountReady(expectedTurnId, expectedTurnEpoch);
          };
          const result = await woRunner.runOnce(input);
          result.cleanup = await finishWoLaunch(wslRun, input.distro, result.tag, untrack);
          return result;
        } finally {
          activeTurns.delete(woId);
          if (turn) limits.markStale(input.distro, [turnRec]);
          await reading?.stop();
          const tag = activeRunnerTags.get(woId);
          if (tag) {
            liveWoTags.delete(tag);
            activeRunnerTags.delete(woId);
          }
        }
      },
      stopAll: () => woRunner.stopAll(),
    },
    lessons: async (query, distro, signal) => {
      if (signal?.aborted || !dash.plugins().some(({ id, on }) => id === "lessons-top3" && on)) return [];
      return makeLessonsProvider({ run: wslRun, distroOf: () => woDistro(distro), log: logWo })(query);
    },
    draftLesson: (entry, distro) => draftLesson({ run: wslRun, distro: woDistro(distro), ...entry }),
    confoundLessons: (entry, distro) => confoundWoLessons({ run: wslRun, distro: woDistro(distro), ...entry }),
    codeMap: async (wo, signal, opts) => {
      if (!wo.distro_identity) return null;
      return mapFor(wo.distro, wo.project, opts?.commit ?? wo.base, opts?.task ?? wo.task, signal);
    },
    git: async (distro, args, { cwd, launchTag, asBuffer, signal, input } = {}) => {
      const timeoutMs = args[0] === "worktree" && args[1] === "add" ? 10 * 60 * 1000 : undefined;
      if (!launchTag) {
        return wslRun(["-d", distro, "-u", "seat", "--cd", cwd, "-e", ...WO_GIT, ...args],
          { preserveNul: true, ...(asBuffer ? { asBuffer: true } : {}), ...(input !== undefined ? { input } : {}), timeoutMs, ...(signal ? { signal } : {}) });
      }
      track({ tag: launchTag, distro, kind: "checkout-guarded" });
      liveWoTags.add(launchTag);
      try {
        return await wslRun(["-d", distro, "-u", "root", "--cd", "/", "-e", "/usr/bin/env", "-i", "/bin/sh", "-c",
          WO_LAUNCH + 'shift; exec /usr/bin/setpriv --reuid=seat --regid=seat --init-groups -- "$@"',
          "sh", launchTag, ...WO_GIT, "-C", cwd, ...args],
          { preserveNul: true, timeoutMs, ...(signal ? { signal } : {}) });
      } finally {
        const sealed = await sealWoLaunch(wslRun, distro, launchTag).catch(() => false);
        if (sealed) untrack(launchTag);
        liveWoTags.delete(launchTag);
      }
    },
    workConfigRun, inspectCheckout: true,
    sealCheckout: async (distro, tag) => {
      const sealed = await sealWoLaunch(wslRun, distro, tag);
      if (sealed) untrack(tag);
      return sealed;
    },
    hasPendingCleanup: (distro) => hasPendingWoCleanup(distro),
    checkGitTrust: (ctx) => requireGitTrust(ctx.distro, path.posix.basename(ctx.project)),
    nestedGit: async (distro, { cwd, remove }) => {
      const action = remove ? ["-exec", "/usr/bin/rm", "-rf", "--", "{}", "+"] : ["-print0"];
      const result = await wslRun(["-d", distro, "-u", "seat", "--cd", cwd, "-e",
        "/usr/bin/find", "-P", ".", "-path", "./.git", "-prune", "-o",
        "-name", ".git", "-prune", ...action], { preserveNul: true });
      return { ...result, out: result.out.split("\0").map((name) => name.replace(/^\.\//, "")).join("\0") };
    },
    distroOf: (wo) => woDistro(wo.distro),
    spawnerFor: (distro, provider, reach) =>
      (ptySpawnerFor === wslPtySpawner ? guardedWoSpawner : ptySpawnerFor)(distro, netAllow(distro, provider, reach)),
    plTriage: a20fEnabled(env), env,
    preparePlDir: async (distro, projectDir) => {
      const ready = await wslRun(["-d", distro, "-u", "root", "--cd", "/", "-e", "/usr/bin/env", "-i", "/bin/sh", "-c", PL_WO_DIR_SCRIPT,
        "sh", PL_DIR, projectDir], { timeoutMs: 30_000 }).catch(() => null);
      if (ready?.code !== 0 || !/^PL_READY=1\r?$/m.test(ready.out)) {
        throw Object.assign(new Error("PL_PREPARE"), { code: "PL_PREPARE" });
      }
    },
    log: logWo, emit,
  });
  const woStarts = new Set();
  const lightStarts = new Set(); // A30: máy bận vì thu hồi, quay lui hay khôi phục: không chiếm suất chạy cùng lúc
  // A30-2: lượt chạy tay và lượt lập kế hoạch đang mở, theo máy công ty, để nút Dừng cắt được.
  const woStops = new Map();
  // A30-1: mã lượt kế hoạch qua API → dự án, để tiền tính vào trần giấy ủy quyền của dự án đó.
  const planSpend = new Map();
  // Thẻ Kế hoạch ở tab nào cũng phải biết đang có lượt chạy để hiện nút Dừng.
  const planRunning = (project) => [...woStops.values()].some((run) => run.plan && run.project === project && !run.abort.signal.aborted);
  const stopPlanRuns = (distro, project) => {
    for (const [name, run] of woStops) if (sameDistro(name, distro) && run.project === project) run.abort.abort();
  };
  const woStartIds = new Map();
  const woReturnHeads = new Map();
  const notifyClaimed = new Set();
  const normReturnNote = (note) => (typeof note === "string" ? note.trim() : "");
  // Người viết có thể không đổi mã nên bản cũ sẵn sàng lại ở đúng commit đó: khi ấy góp ý mới vẫn là góp ý mới.
  const returnEntryForHead = (wo, head) => (head && woMergeHead(wo) !== head
    ? (wo.returns ?? []).findLast((entry) => entry.head === head) ?? null : null);
  const returnHandled = (wo, head, note) => {
    const trimmed = normReturnNote(note);
    const entry = returnEntryForHead(wo, head);
    return Boolean(trimmed && entry && normReturnNote(entry.note) === trimmed);
  };
  // Góp ý bị từ chối thì phải báo lỗi (không báo "Đã xử lý"), để trang còn giữ lời góp ý của Owner.
  const refuseLateReturn = (wo, expected = {}, head = "", note = "") => {
    if (["merged", "discarded"].includes(wo.status)) {
      throw new HttpError(409, "WO_RUN_REFUSED", {
        already_handled: true,
        message: wo.status === "merged" ? "Đã xử lý: WO này đã được merge." : "Đã xử lý: WO này đã bị bỏ.",
        wo: woView(wo),
      });
    }
    const prev = returnEntryForHead(wo, head);
    if (prev && normReturnNote(prev.note) !== normReturnNote(note)) {
      throw new HttpError(409, "WO_RUN_REFUSED", {
        already_handled: true,
        message: "Bản này đã được trả lại với góp ý khác nên góp ý này chưa được gửi. Xem lại WO rồi gửi lại nếu còn cần.",
        wo: woView(wo),
      });
    }
    if (expected.runs !== undefined && (wo.runs ?? []).length !== expected.runs) {
      throw new HttpError(409, "WO_RUN_REFUSED", {
        already_handled: true,
        message: "WO này đã chạy thêm lượt từ lúc bạn mở trang nên góp ý chưa được gửi. Xem lại bản mới rồi gửi lại nếu còn cần.",
        wo: woView(wo),
      });
    }
  };
  // Mục 2: nạp sẵn các WO chờ cũ lúc mở app để không dội lại thông báo việc cũ.
  for (const existing of wos.list()) {
    const key = woNotifyKey(existing);
    if (key) notifyClaimed.add(key);
  }
  const WO_STATUS_LABEL = {
    draft: "bản nháp", running: "đang chạy", ready: "sẵn sàng để merge",
    ready_backlog: "sẵn sàng để merge (còn lỗi để sau)", ready_unreviewed: "sẵn sàng để merge (chưa rà)", merged: "đã merge",
    discarded: "đã bỏ", needs_owner: "đang chờ bạn quyết định", wait: "đang tạm dừng",
    blocked: "đang bị chặn", reverted: "đã hoàn tác", stopped: "đã dừng", empty: "không có thay đổi",
  };
  const readExpected = (body, req) => {
    const rawStatus = body?.expected_status ?? req?.headers?.["x-orchestra-expected-status"];
    const rawRuns = body?.expected_runs ?? req?.headers?.["x-orchestra-expected-runs"];
    const status = typeof rawStatus === "string" && rawStatus.trim() ? rawStatus.trim() : undefined;
    const num = rawRuns === undefined || rawRuns === "" ? undefined : Number(rawRuns);
    const runs = Number.isSafeInteger(num) && num >= 0 ? num : undefined;
    return { status, runs };
  };
  const handledWoReply = (wo, detail = "") => ({
    ok: true, already_handled: true, status: wo.status,
    message: detail || `Đã xử lý: trạng thái hiện tại là ${WO_STATUS_LABEL[wo.status] ?? wo.status}.`,
    wo: woView(wo),
  });
  const confirmTargetsWo = (wo, confirm) => typeof confirm === "string"
    && (confirm === wo.wo_id || confirm.startsWith(wo.wo_id + "@"));
  const woDistro = (distro) => {
    if (typeof distro !== "string" || !wsl.owns(distro)) throw new HttpError(409, "WO_DISTRO");
    return distro;
  };
  const woError = (error) => {
    if (error instanceof HttpError) return error;
    if (!error) return new HttpError(500, "WO_ERROR");
    if (error.code === "WO_NOT_FOUND") return new HttpError(404, error.message);
    if (/^A26_[A-Z_]+$/.test(error.code)) return new HttpError(409, error.code);
    if (error.code === "DASH_SAME_VENDOR" || /^WO_/.test(error.code ?? error.message)) return new HttpError(409, error.message);
    return error;
  };
  const a22On = features.running("auto_tickets");
  const requireA22 = () => {
    if (!a22On) throw new HttpError(404, "A22_DISABLED: tinh nang tu dong A22 dang tat");
  };
  const autoHttpError = (error) => {
    if (error instanceof HttpError) return error;
    const code = typeof error?.code === "string" ? error.code : "";
    if (code === "AUTO_NOT_FOUND") return new HttpError(404, error.message);
    if (["AUTO_BODY", "AUTO_TICKET", "AUTO_SPLIT_INVALID"].includes(code)) return new HttpError(400, error.message);
    if (code === "DASH_SAME_VENDOR" || /^(?:AUTO|WO|A26)_[A-Z_]+$/.test(code)) return new HttpError(409, error.message);
    return error;
  };
  const accountWorkspace = (acct) => (typeof acct?.workspace === "string" && acct.workspace.trim()
    ? acct.workspace.trim() : `${acct?.distro ?? ""}/${acct?.linux_user ?? "seat"}`);
  const readAutoMetaJson = (name, fallback) => {
    try {
      const file = path.join(dataDir, "auto", name);
      const st = lstatSync(file);
      if (!st.isFile() || st.isSymbolicLink() || st.size > 2 * 1024 * 1024) return fallback;
      return JSON.parse(readFileSync(file, "utf8"));
    } catch { return fallback; }
  };
  const readAutoPolicy = async (ticket) => {
    if (typeof autoPolicy === "function") return await autoPolicy(ticket);
    if (checkEnv(env).length) return { mode: "blocked", a19a: true, data_class: null, pinnedTests: [] };
    const entry = projects.list().find((p) => !p.git_trust_only && sameDistro(p.distro, ticket.distro) && p.name === ticket.project);
    if (!entry || !wsl.owns(ticket.distro)) return { mode: "unknown", a19a: true, data_class: null, pinnedTests: [] };
    return {
      mode: entry.mode ?? (entry.a19a ? "a19a" : "standard"),
      a19a: Boolean(entry.a19a), data_class: entry.data_class,
      pinnedTests: Array.isArray(entry.pinnedTests) ? entry.pinnedTests : [],
    };
  };
  const readAutoCliVersionForAccount = async (distro, acct, { signal, cache = null } = {}) => {
    if (!acct || !VENDORS.includes(acct.provider)) return null;
    const provider = acct.provider;
    const managed = acct.origin === "ao_managed";
    const exePath = cliPathForAccount(provider, acct);
    const cacheKey = `${managed ? "shared" : "seat"}:${provider}`;
    if (cache?.has(cacheKey)) return cache.get(cacheKey);
    const save = (ver) => {
      const clean = typeof ver === "string" && ver.trim() ? ver.trim() : null;
      cache?.set(cacheKey, clean);
      return clean;
    };
    const pickFromMap = (map) => {
      if (typeof map === "string") return save(map);
      if (!map || typeof map !== "object") return save(null);
      if (typeof map[exePath] === "string") return save(map[exePath]);
      if (map.shared || map.seat) {
        const sub = managed ? map.shared : map.seat;
        return save(sub?.[provider] ?? null);
      }
      return save(map[provider] ?? null);
    };
    if (typeof autoCliVersions === "function") {
      return pickFromMap(await autoCliVersions(distro, acct, exePath));
    }
    if (autoCliVersions && typeof autoCliVersions === "object") {
      return pickFromMap(autoCliVersions);
    }
    try {
      if (managed) {
        // M22-03: tài khoản quản lý chạy /opt/ao-cli/bin/<bin>, bắt buộc lấy phiên bản của đúng bản dùng chung.
        const st = await wsl.checkSharedClis(distro, { provider, signal });
        const bin = SHARED_CLI_BINS[provider];
        const item = st?.parsed ? (st.clis ?? []).find((c) => c.bin === bin) : null;
        if (!item || (!item.ok && item.reason !== "version_mismatch")) return save(null);
        return save(item.shared_ver);
      }
      let seatMap = cache?.get("__seat_all__");
      if (!seatMap) {
        const st = await wsl.cliStatus(distro, { signal });
        seatMap = {};
        for (const item of st?.clis ?? []) {
          if (item?.provider && typeof item.installed === "string" && item.installed.trim()) {
            seatMap[item.provider] = item.installed.trim();
          }
        }
        cache?.set("__seat_all__", seatMap);
      }
      return save(seatMap[provider] ?? null);
    } catch { return save(null); }
  };
  const checkAutoAccount = (acct, opts = {}) => checkAccount(acct, { ...opts, strictExpiry: true });
  const autoProjectAccountIds = (distro, project) => {
    const b = dash.projectAccounts(distro, project);
    const out = [];
    const seenId = new Set();
    const seenProv = new Set();
    const push = (acct) => {
      if (!acct || seenId.has(acct.account_id)) return;
      seenId.add(acct.account_id);
      seenProv.add(acct.provider);
      out.push(acct);
    };
    if (b) {
      for (const id of [...(b.coder ?? []), ...(b.auditor ?? []), ...(b.backup ?? []), ...(b.pl ? [b.pl] : [])]) {
        const a = accounts.get(id);
        if (a && sameDistro(a.distro, distro)) push(a);
      }
    }
    for (const v of VENDORS) {
      if (seenProv.has(v)) continue;
      const leg = accounts.findLegacy(distro, v);
      if (leg && leg.enabled) push(leg);
      for (const a of accounts.list({ distro, provider: v }).filter((x) => x.enabled)) push(a);
    }
    return out;
  };
  const findAutoAccount = (ticket, vendor, role, { allowedAccountIds = null } = {}) => {
    const allowedSet = Array.isArray(allowedAccountIds) ? new Set(allowedAccountIds) : null;
    const isAllowed = (a) => Boolean(a && (!allowedSet || allowedSet.has(a.account_id)));
    const b = dash.projectAccounts(ticket.distro, ticket.project);
    const roleIds = b ? (role === "pl" ? (b.pl ? [b.pl] : []) : (b[role] ?? [])) : [];
    const ids = b
      ? (roleIds.length ? [...roleIds, ...(b.backup ?? [])] : [...(b.backup ?? []), ...(b.coder ?? []), ...(b.auditor ?? [])])
      : [];
    let raw = null;
    for (const id of ids) {
      const a = accounts.get(id);
      if (a && sameDistro(a.distro, ticket.distro) && a.provider === vendor && isAllowed(a)) { raw = a; break; }
    }
    if (!raw && !roleIds.length) {
      const enabled = accounts.list({ distro: ticket.distro, provider: vendor }).filter((x) => x.enabled && isAllowed(x));
      const acked = ticket?.overage_acks ? enabled.filter((x) => Object.hasOwn(ticket.overage_acks, x.account_id)) : [];
      if (acked.length === 1) raw = acked[0];
      else {
        const leg = accounts.findLegacy(ticket.distro, vendor);
        if (leg && leg.enabled && isAllowed(leg) && (!acked.length || acked.some((x) => x.account_id === leg.account_id))) raw = leg;
        else if (enabled.length === 1) raw = enabled[0];
      }
    }
    return raw ? { ...raw, workspace: accountWorkspace(raw) } : null;
  };
  const resolveAutoAccount = async (ticket, vendor, role, { signal = null, cache = null, allowedAccountIds = null } = {}) => {
    const raw = findAutoAccount(ticket, vendor, role, { allowedAccountIds });
    if (!raw) return null;
    const cliVersion = await readAutoCliVersionForAccount(ticket.distro, raw, { signal, cache });
    return {
      ...raw, cli_version: cliVersion, cli_path: cliPathForAccount(vendor, raw), mode: "auto_cli",
    };
  };
  // A29 B13: số đo hạn mức đọc được gần nhất của từng tài khoản, chỉ dùng khi dự án cho dùng số cũ. Quá sáu giờ thì bỏ.
  const lastQuota = new Map();
  const readAutoQuota = async (ticket, signal, { role = "coder", resolvedAccounts = null, models = null } = {}) => {
    const cache = new Map();
    const provenFree = typeof autoProvenFreeVersions === "function"
      ? await autoProvenFreeVersions(ticket, signal)
      : (autoProvenFreeVersions ?? readAutoMetaJson("_proven-free.json", {}));
    const roleModels = models ?? (a24On ? dash.effectiveModels({ role }) : null);
    const result = {};
    for (const vendor of VENDORS) {
      if (signal?.aborted) break;
      const acct = resolvedAccounts ? resolvedAccounts[vendor] : await resolveAutoAccount(ticket, vendor, role, { signal, cache });
      if (!acct || !checkAutoAccount(acct).ok) continue;
      const rawModel = roleModels && Object.hasOwn(roleModels, vendor)
        ? (typeof roleModels[vendor] === "string" ? roleModels[vendor] : roleModels[vendor]?.model ?? "")
        : undefined;
      result[vendor] = await limits.readAuto(ticket.distro, acct, {
        signal, cliVersion: acct.cli_version ?? null, provenFreeVersions: provenFree,
        authEpoch: acct.auth_epoch, allowed: () => !closing && !signal?.aborted,
        ...(a24On || (typeof rawModel === "string" && rawModel) ? { model: rawModel ?? "" } : {}),
      });
      const cacheKey = [ticket.distro, acct.account_id, acct.auth_epoch, rawModel ?? ""].join("|");
      if (result[vendor]?.status === "ok") lastQuota.set(cacheKey, result[vendor]);
      else if (projectPolicy(ticket.project).quota_stale === "use" && !["blocked", "refused_unproven_free", "logged_out"].includes(result[vendor]?.status)) {
        const old = lastQuota.get(cacheKey);
        if (old && now().getTime() - Date.parse(old.read_at) < 6 * 3600_000) result[vendor] = { ...old, stale: true };
      }
    }
    return result;
  };
  const readAutoC06 = async (ticket, signal) => {
    if (typeof autoC06Evidence === "function") return await autoC06Evidence(ticket, signal);
    if (Array.isArray(autoC06Evidence)) return autoC06Evidence;
    const list = readAutoMetaJson("_c06.json", []);
    return Array.isArray(list) ? list : [];
  };
  const runInjectedAutoTurn = async (run, input, withSpawnLock) => {
    let invoking = false;
    const launchInjected = async (launch) => {
      const checkedLaunch = () => {
        input.beforeAutoSpawn?.();
        return launch();
      };
      // Nếu hàm tiêm đã await khi chuẩn bị thì phải lấy khóa lại ngay tại điểm mở.
      return invoking ? checkedLaunch() : withSpawnLock(checkedLaunch);
    };
    const { result } = await withSpawnLock(() => {
      input.beforeAutoSpawn?.();
      invoking = true;
      try {
        return { result: run({ ...input, withSpawnLock: launchInjected }) };
      } finally {
        invoking = false;
      }
    });
    return result;
  };
  const runAutoFileTurn = (input) => {
    const withSpawnLock = input.withSpawnLock ?? autoSpawnLock(input.distro, input.signal);
    return autoRunFileTurn
      ? runInjectedAutoTurn(autoRunFileTurn, input, withSpawnLock)
      : wos.runner.runOnce({ ...input, withSpawnLock });
  };
  // C1202-07: giữ loại lỗi V-03 cùng chi tiết kỹ thuật đã lọc bí mật/đường dẫn cấm qua Chạy cả loạt và chat PL.
  const V03_CHECK_RE = /\bV-03\b|Thu muc lam viec khong co file cau hinh\/hook\/MCP|\bWORKCFG\b/i;
  // Câu kiểm an toàn đưa lên màn hình: bỏ ký tự điều khiển, che bí mật, giới hạn dài (đường dẫn giữ lại để người dùng biết dọn gì).
  const shownCheck = (text) => redactLog(cleanOutput(text), Object.defineProperty(
    (value, options) => redact(value, { ...options, keepPaths: true }),
    "maxSecretBytes", { get: () => redact.maxSecretBytes },
  )).slice(0, 600);
  const v03CheckInfo = (checks) => {
    const bad = (Array.isArray(checks) ? checks : []).filter((c) => c && !c.ok);
    const isV03 = (c) => V03_CHECK_RE.test(`${c.name ?? ""} ${c.detail ?? ""}`);
    if (!bad.some(isV03)) return null;
    const ordered = [...bad.filter(isV03), ...bad.filter((c) => !isV03(c))];
    const rawDetail = ordered.map((c) => checkText(c)).filter(Boolean).join("; ");
    const safeDetail = shownCheck(rawDetail);
    return { v03: true, technical: safeDetail, hasOther: bad.some((c) => !isV03(c)) };
  };
  const prepareAutoRun = async (ticket, _wo, signal) => {
    if (closing || signal?.aborted) throw autoError("AUTO_STOPPED");
    checkPlanTicket(ticket);
    if (a24On) dash.roles({ forRun: true, project: ticket.project });
    if (checkEnv(env).length) throw autoError("AUTO_BILLING");
    if (hasPendingWoCleanup(ticket.distro)) throw autoError("WO_CLEANUP_PENDING");
    const verified = await wsl.verify(ticket.distro, { signal });
    const nonCodexOk = verified.non_codex_ok ?? verified.ok;
    const codexOk = verified.codex_ok ?? verified.ok;
    noteVerified(ticket.distro, verified);
    if (!nonCodexOk) {
      const v03 = v03CheckInfo(verified.checks);
      if (v03) {
        const err = autoError("AUTO_DISTRO_CONFIG", v03.technical);
        err.v03 = true;
        err.technical = v03.technical;
        err.hasOtherChecks = v03.hasOther;
        throw err;
      }
      throw autoError("AUTO_DISTRO_CONFIG");
    }
    const codexWhy = codexOk ? null : codexV06Reason(verified);
    const unavailable = codexWhy ? ["openai"] : [];
    const unavailableReasons = codexWhy ? { openai: codexWhy } : {};
    const unavailableCodes = codexWhy ? { openai: ["CODEX_V06"] } : {};
    for (const v of policies.distroBlocked(ticket.distro)) {
      if (!unavailable.includes(v)) unavailable.push(v);
      unavailableReasons[v] = bizReason(ticket.distro);
      unavailableCodes[v] = ["BIZ_VENDOR"];
    }
    const distroIdentity = await requireDistroIdentity(ticket.distro);
    await requireGitTrust(ticket.distro, ticket.project);
    const verifiedBinding = dash.projectAccounts(ticket.distro, ticket.project);
    const verifiedEpochs = {};
    for (const acct of autoProjectAccountIds(ticket.distro, ticket.project)) {
      if (checkAutoAccount(acct).ok) verifiedEpochs[acct.account_id] = acct.auth_epoch;
    }
    return {
      distroIdentity, unavailable, unavailableReasons, unavailableCodes, verifiedBinding, verifiedEpochs,
      runFileTurn: runAutoFileTurn,
    };
  };
  const makeAutoBatchReviewer = (ticket) => {
    if (typeof autoBatchReview === "function") return (input) =>
      runInjectedAutoTurn(autoBatchReview, input, autoSpawnLock(ticket.distro, input.signal));
    return async ({ reviewer, seat, beforeAutoSpawn, base, head, diff, part, tests, signal }) => {
      signal?.throwIfAborted();
      if (a24On) dash.roles({ forRun: true, project: ticket.project });
      if (checkEnv(env).length) throw autoError("AUTO_BILLING");
      if (hasPendingWoCleanup(ticket.distro)) throw autoError("WO_CLEANUP_PENDING");
      const liveTicket = autoStore?.get(ticket.id) ?? ticket;
      // N22-02, Q22-02, C1202-04 & C1202-204: tính ngân sách trên đề bài hoàn chỉnh (gồm câu cấm shell cho Claude qua agy) và từ chối nếu vượt trần.
      let batchProjectRules = { rules: [], source: "ao_default" };
      try { batchProjectRules = dash.projectRulesWithSource(liveTicket.project); } catch { batchProjectRules = { rules: [], source: "ao_default" }; }
      const selected = dash.effectiveModels({ role: "auditor" })?.[reviewer];
      const batchModel = typeof seat?.model === "string" ? seat.model : (selected?.model ?? "");
      const needAgyNoShell = reviewer === "google" && CLAUDE_VIA_AGY_MODELS.includes(batchModel);
      const prepared = prepareBatchReviewPrompt({
        ticket: liveTicket, base, head, diff: part?.text ?? diff, tests, projectRules: batchProjectRules, redact,
        prefix: [needAgyNoShell ? AGY_NO_SHELL : "", part?.note ?? ""].filter(Boolean).join("\n\n"),
      });
      if (!prepared.ok) throw autoError(prepared.code ?? "AUTO_DIFF_TOO_LARGE", prepared.reason);
      const storedAcct = accounts.get(seat.account_id);
      if (!storedAcct || !checkAutoAccount(storedAcct).ok) throw autoError("AUTO_REVIEWER_BLOCKED");
      const acct = { ...storedAcct, auth_epoch: seat.auth_epoch, workspace: seat.workspace };
      await verifyAccountIdentity({ account: storedAcct, wsl, run: wslRun, ...(signal ? { signal } : {}) });
      signal?.throwIfAborted();
      const managed = acct.origin === "ao_managed";
      let stageDir = null;
      if (managed) {
        stageDir = `${WS_STAGE_ROOT}/wo-${newTag()}`;
        await stageWoTree(wslRun, liveTicket.distro, {
          repoDir: "/home/seat/work/" + liveTicket.project, ref: head, stageDir, account: acct,
          ...(signal ? { signal } : {}),
        });
      }
      try {
        const batchPrompt = prepared.prompt;
        if (Buffer.byteLength(batchPrompt, "utf8") > BATCH_PROMPT_LIMIT) {
          throw autoError("AUTO_DIFF_TOO_LARGE", "Đề bài kèm diff tổng vượt trần gửi rà (64 KiB); hãy tách lô để rà từng phần");
        }
        const result = await runAutoFileTurn({
          woId: liveTicket.id, role: "auditor", provider: reviewer, prompt: batchPrompt,
          model: batchModel, effort: selected?.effort ?? "", a24: a24On,
          distro: liveTicket.distro, defs: wslDefs,
          // Ghế gốc đứng ở thư mục dự án như mọi lượt rà khác; ghế cách ly nhận bản chụp đúng commit qua wsSrc.
          ...(managed ? { wsMode: "ro", wsSrc: stageDir } : { workdir: "/home/seat/work/" + liveTicket.project }),
          account: acct, isAuto: true,
          beforeAutoSpawn: () => {
            if (a24On) dash.roles({ forRun: true, project: ticket.project });
            const liveRev = accounts.get(seat.account_id);
            if (!liveRev || !sameDistro(liveRev.distro, liveTicket.distro) || liveRev.provider !== reviewer
                || liveRev.auth_epoch !== seat.auth_epoch
                || (seat.workspace && accountWorkspace(liveRev) !== seat.workspace)
                || !checkAutoAccount(liveRev).ok
                || logins.isTargetBusy({ distro: liveTicket.distro, provider: reviewer, account: liveRev, accountId: liveRev.account_id })) {
              throw autoError("AUTO_REVIEWER_BLOCKED");
            }
            beforeAutoSpawn();
          },
          ...(signal ? { signal } : {}),
          timeoutMs: 900 * 1000,
          spawner: (ptySpawnerFor === wslPtySpawner ? guardedWoSpawner : ptySpawnerFor)(liveTicket.distro, netAllow(liveTicket.distro, reviewer)),
        });
        if (result.cleanup !== "clean" || result.error || result.exit_code !== 0 || result.timed_out || result.quota_hit || result.truncated
            || result.stream_error || result.no_answer) {
          throw autoError("AUTO_BATCH_REVIEW_FAILED");
        }
        const isStream = a24On && reviewer === "google";
        const revVendors = isStream
          ? (result.output_format === "stream-json" && result.init_model && batchModel && result.init_model === batchModel
            ? vendorsOf("google", batchModel) : vendorsOf("google", ""))
          : seatVendorsForAuto(reviewer, batchModel, { a24: a24On });
        return {
          // Claude trả lời bọc trong JSON; bộ đọc kết luận cần đúng chữ trả lời.
          output: auditorText(String(result.stdout ?? ""), reviewer), sent_diff_sha256: prepared.sent_diff_sha256,
          reviewer_model: batchModel,
          reviewer_vendor: revVendors.length === 1 ? revVendors[0] : null,
          reviewer_vendors: [...revVendors],
        };
      } finally {
        if (stageDir) await cleanupWoStage(wslRun, liveTicket.distro, stageDir).catch(() => {});
      }
    };
  };
  const mandates = new MandateStore({ dataDir, now });
  const autoStore = a22On ? new AutoStore(dataDir, { redact: forwardRedactor(() => redact) }) : null;
  autoRunner = a22On ? new AutoRunner({
    checkBaseline: (ticket) => checkTicketBaseline(ticket), planMeasures: (ticket) => planMeasures(ticket),
    store: autoStore, wos, lock, prepareRun: prepareAutoRun, readQuota: readAutoQuota,
    projectPolicy: readAutoPolicy, resolveAccount: resolveAutoAccount, findAccount: findAutoAccount, checkAccount: checkAutoAccount,
    c06Evidence: readAutoC06, onActiveDistro: cancelLegacyLimits, ledger, now: () => now().getTime(),
    modelsFor: (_ticket, role) => dash.effectiveModels({ role }), a24: a24On,
  }) : null;
  const machineGate = new MachineGate({ enabled: features.running("parallel_machines"), log, ...(gateParts ?? {}),
    working: () => [...[...woStarts].filter((d) => !lightStarts.has(d)), ...(autoRunner?.workingDistros() ?? [])],
    releasing: () => releases?.releaser.distros() ?? [],
    ...(gateParts?.readFreeMb ? {} : { readFreeMb: async (distro, timeoutMs) => {
      const r = await wslRun(["-d", distro, "-u", "seat", "--cd", "/", "-e", "/usr/bin/cat", "/proc/meminfo"], { timeoutMs });
      return r.code === 0 ? parseMemAvailableMb(r.out) : null;
    } }) });
  machineGate.start();
  if (autoRunner) autoRunner.admitMachine = (distro) => machineGate.check(distro);
  const autoRunPromises = new Map();
  const deriveAutoPaths = (selectedWos) => {
    const out = [];
    for (const wo of selectedWos) {
      for (const glob of Array.isArray(wo.allow) ? wo.allow : []) {
        if (typeof glob !== "string" || autoWideBlocked(wo.project, glob)) throw autoError("AUTO_TICKET");
        if (isWideGlob(glob)) return ["**"];
        if (canonicalPath(glob)) { out.push(glob); continue; }
        const fixed = glob.split(/[?*]/u, 1)[0].replace(/\/+$/u, "");
        if (!fixed || !canonicalPath(fixed)) throw autoError("AUTO_TICKET");
        out.push(fixed + "/**");
      }
    }
    return [...new Set(out)];
  };
  const normalizeOverageAcksInput = (rawAcks, { ticketId, distro, project }) => {
    const byPolicy = projectPolicy(project).overage_ack === "none";
    if (rawAcks === undefined) return {};
    if (!rawAcks || typeof rawAcks !== "object" || Array.isArray(rawAcks)) throw new HttpError(400, "AUTO_BODY");
    const allowedKeys = ["ticket_id", "account_id", "provider", "auth_epoch", "workspace", "checks", "confirmed_at"];
    const out = {};
    for (const [aid, entry] of Object.entries(rawAcks)) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)
          || Object.keys(entry).some((k) => !allowedKeys.includes(k))) throw new HttpError(400, "AUTO_BODY");
      const acct = accounts.get(aid);
      if (!acct || !sameDistro(acct.distro, distro)) throw autoError("AUTO_OVERAGE_ACK");
      if (entry.account_id !== undefined && entry.account_id !== acct.account_id) throw autoError("AUTO_OVERAGE_ACK");
      if (entry.provider !== undefined && entry.provider !== acct.provider) throw autoError("AUTO_OVERAGE_ACK");
      if (entry.auth_epoch !== undefined && entry.auth_epoch !== acct.auth_epoch) throw autoError("AUTO_OVERAGE_ACK");
      const ws = accountWorkspace(acct);
      if (entry.workspace !== undefined && entry.workspace !== ws) throw autoError("AUTO_OVERAGE_ACK");
      const ack = {
        ticket_id: ticketId, account_id: acct.account_id, provider: acct.provider,
        auth_epoch: acct.auth_epoch, workspace: ws, checks: byPolicy ? null : entry.checks,
        confirmed_at: now().toISOString(), ...(byPolicy ? { by_policy: true } : {}),
      };
      if (!validOverageAck(ack, ticketId)) throw autoError("AUTO_OVERAGE_ACK");
      out[acct.account_id] = ack;
    }
    return out;
  };
  const AUTO_PROVIDER_SHORT_VI = { openai: "Codex", google: "Gemini", anthropic: "Claude" };
  const autoMissingAccountMessage = (provider, state, distro) => {
    const name = AUTO_PROVIDER_SHORT_VI[provider] ?? provider;
    if (state === "out") return `${name} chưa đăng nhập trên máy ${distro}`;
    if (state === "api_billing") return `${name} trên máy ${distro} đang đăng nhập kiểu tính tiền API`;
    if (state === "busy") return `${name} đang có lượt đăng nhập trên máy ${distro}`;
    return `Chưa kiểm tra được trạng thái đăng nhập của ${name} trên máy ${distro}`;
  };
  // A29 C18: dự án đặt "Hỏi một lần" thì lời xác nhận cũ còn dùng khi đúng tài khoản, phiên đăng nhập, workspace và chưa quá hạn nhắc.
  const overageView = (distro, project, a) => {
    const mode = projectPolicy(project).overage_ack, days = billingDays("sub_days");
    const past = mode === "project" && autoStore?.listTickets().some(({ ticket }) => {
      const ack = ticket.project === project && sameDistro(ticket.distro, distro) ? ticket.overage_acks?.[a.account_id] : null;
      return ack && !ack.by_policy && ack.auth_epoch === a.auth_epoch && ack.workspace === accountWorkspace(a)
        && (!days || now().getTime() - Date.parse(ack.confirmed_at) < days * 86_400_000);
    });
    return { overage_mode: mode, ...(past ? { overage_remembered: true } : {}) };
  };
  const buildAutoPreviewAccounts = (distro, project) => autoProjectAccountIds(distro, project).map((a) => {
    const g = checkAutoAccount(a);
    const vendors = Object.fromEntries(["coder", "auditor"].map((role) => [role,
      seatVendorsForAuto(a.provider, dash.effectiveModels({ role })?.[a.provider]?.model ?? "", { a24: a24On })]));
    return {
      account_id: a.account_id, provider: a.provider, vendors, label: a.label, origin: a.origin, ...overageView(distro, project, a),
      auth_state: a.auth_state, auth_epoch: a.auth_epoch, workspace: accountWorkspace(a),
      guard_ok: g.ok, guard_reasons: g.reasons.map((r) => r.code),
      required_checks: a.provider === "google" ? ["ai_credit_overages_never"]
        : a.provider === "anthropic" ? ["extra_usage_off"]
          : ["no_workspace_credits_purchase", "no_workspace_credits_autorenew"],
    };
  });
  // A29 E2: hãng API đang viết, rà được trong đợt; tính theo việc loại khó nhất được phép (Red không dùng API).
  const autoApiFor = (distro, project, list) => wos.autoApiSeats(
    { project, tier: list.some((w) => w.tier === "yellow") ? "yellow" : "green" }, distro,
  );
  // Giờ của một đợt: người dùng gõ khi mở đợt, trong mức cao nhất đã đặt ở luật của dự án (ít nhất 24 giờ như trước).
  const autoDurationMs = (body, project) => {
    const hours = projectPolicy(project).auto_hours, maxHours = Math.max(24, hours);
    const ms = body.duration_ms ?? (body.duration_hours === undefined ? hours * 3600_000
      : typeof body.duration_hours === "number" && body.duration_hours >= 0.25 ? Math.round(body.duration_hours * 3600_000) : NaN);
    if (!Number.isSafeInteger(ms) || ms < 60_000 || ms > maxHours * 3600_000) throw new HttpError(400, "AUTO_TICKET");
    return ms;
  };
  const newAutoTicketId = (project) => {
    const base = "lo-" + String(project || "auto").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 20);
    const taken = new Set(autoStore ? autoStore.listTickets().map(({ ticket }) => ticket.id) : []);
    let n = 1;
    while (taken.has(`${base}-${n}`)) n++;
    return `${base}-${n}`;
  };
  const autoStepLabel = (woId, distro, seat) => {
    const active = activeTurns.get(woId);
    if (active) return active.role === "auditor" ? "Đang rà soát" : active.role === "pl" ? "Đang chốt" : "Đang viết";
    if (activeTests.has(distro)) return "Đang chạy kiểm tra";
    if (seat?.role === "auditor") return "Đang rà soát";
    if (seat?.role === "coder") return "Đang viết";
    return "Đang xử lý";
  };
  const autoSensitiveFiles = (reasons) => (Array.isArray(reasons) ? reasons : [])
    .map((r) => {
      const idx = String(r).indexOf(":");
      return idx >= 0 ? String(r).slice(idx + 1) : String(r);
    }).filter(Boolean);
  const autoSummary = (ticket, state) => {
    const live = autoRunner.view(ticket.distro, ticket.project);
    const running = Boolean(live && live.id === ticket.id);
    const waitingCount = Object.values(state.wos ?? {}).filter((w) => w.status === "waiting_owner").length;
    const activeWoId = running ? live.wo : null;
    const activeWo = activeWoId ? ticket.wos.find((w) => w.wo_id === activeWoId) : null;
    const turn = activeWoId ? activeTurns.get(activeWoId) : null;
    const seat = running ? live.seat : null;
    const activeProv = turn?.provider ?? seat?.provider ?? null;
    const activeAcctId = turn?.account_id ?? seat?.account_id ?? null;
    const activeAcct = activeAcctId ? accounts.get(activeAcctId) : null;
    return {
      id: ticket.id, project: ticket.project, distro: ticket.distro, goal: redact(ticket.goal),
      status: state.status, deadline: ticket.deadline,
      remaining_ms: Math.max(0, ticket.deadline - now().getTime()),
      max_wos: ticket.max_wos, total_wos: ticket.wos.length,
      started_count: state.started_wos?.length ?? 0,
      commits_count: state.commits?.length ?? 0,
      waiting_owner_count: waitingCount, running,
      downgrade_warning: !["closed", "merged"].includes(state.status),
      ...(running ? {
        live: {
          wo_id: activeWoId, wo_title: activeWo ? redact(activeWo.title) : activeWoId,
          provider: activeProv, account_id: activeAcctId,
          account_label: activeAcct?.label ?? null,
          step: autoStepLabel(activeWoId, ticket.distro, seat),
        },
      } : {}),
    };
  };
  const autoDetail = async (id, { withDiff = false } = {}) => {
    const ticket = autoStore.get(id);
    const state = ticket ? autoStore.getState(id) : null;
    if (!ticket || !state) throw new HttpError(404, "AUTO_NOT_FOUND");
    const base = autoSummary(ticket, state);
    const clipDiff = (raw) => {
      if (typeof raw !== "string") return null;
      const bytes = Buffer.from(redact(stripVTControlCharacters(raw.replaceAll("\0", ""))));
      const limit = 48 * 1024;
      return bytes.length <= limit ? bytes.toString("utf8")
        : new StringDecoder("utf8").write(bytes.subarray(0, limit)) + "\n[Diff đã cắt]";
    };
    const waitingOwner = [];
    for (const woSpec of ticket.wos) {
      const entry = state.wos?.[woSpec.wo_id];
      if (!entry || entry.status !== "waiting_owner") continue;
      let diff = null;
      if (withDiff && !base.running && !woStarts.has(ticket.distro) && wsl.owns(ticket.distro)) {
        try {
          diff = clipDiff(await wos.autoDiffText(ticket, entry.last_base, entry.last_head, { lock }));
        } catch { diff = null; }
      }
      waitingOwner.push({
        wo_id: woSpec.wo_id, title: redact(woSpec.title),
        head: entry.last_head, base: entry.last_base, diff_hash: entry.last_diff_hash,
        stale: Boolean(state.group_head && entry.last_base !== state.group_head),
        reasons: entry.hold_reasons ?? [],
        sensitive_files: autoSensitiveFiles(entry.hold_reasons),
        diff,
      });
    }
    let currentMain = null;
    if (!base.running && !woStarts.has(ticket.distro) && wsl.owns(ticket.distro) && state.base_main) {
      try { currentMain = await wos.readAutoMain(ticket, { lock }); } catch { currentMain = null; }
    }
    const candidateSha = state.candidate?.commit ?? state.group_head ?? null;
    const windowsReport = projectPolicy(ticket.project).windows_report;
    const winStatus = windowsReport && candidateSha
      ? autoStore.windowsStatus(id, candidateSha) : (windowsReport
        ? { passed: false, needs_baseline_confirm: !autoStore.windowsBaseline(ticket.project), head: null, counts: null, log_sha256: null }
        : null);
    return {
      ...base,
      paths: [...ticket.paths],
      ...(ticket.plan ? { plan: ticket.plan } : {}),
      min_quota_pct: { ...ticket.min_quota_pct },
      base_main: state.base_main, group_head: state.group_head, current_main: currentMain,
      commits: (state.commits ?? []).map((c) => ({
        wo_id: c.wo_id, commit: c.commit, writers: [...(c.writers ?? [])],
        reviewer: c.reviewer ?? null, ...(c.unreviewed ? { unreviewed: true } : {}), admitted: Boolean(c.admitted),
        ...(c.reviewer_vendor ? { reviewer_vendor: c.reviewer_vendor } : {}),
        ...(c.reviewer_model ? { reviewer_model: c.reviewer_model } : {}),
      })),
      candidate: state.candidate ?? null,
      splits: state.splits ?? [],
      batch_review_auth: autoRunner.activeBatchReviewAuth(id),
      tx_intent: state.tx_intent ?? null,
      waiting_owner: waitingOwner,
      wos: ticket.wos.map((w) => {
        const entry = state.wos?.[w.wo_id] ?? {};
        return {
          wo_id: w.wo_id, title: redact(w.title), tier: w.tier, allow: w.allow,
          status: entry.status ?? "pending", reviews_used: entry.reviews_used ?? 0,
          writers: [...(entry.writers ?? [])], reviewer: entry.audit?.reviewer ?? null, ...(entry.audit?.unreviewed ? { unreviewed: true } : {}),
          ...(entry.audit?.reviewer_vendor ? { reviewer_vendor: entry.audit.reviewer_vendor } : {}),
          ...(entry.audit?.reviewer_model ? { reviewer_model: entry.audit.reviewer_model } : {}),
          open_findings: (entry.findings ?? []).filter((f) => f.status === "open").length,
          hold_reasons: entry.hold_reasons ?? [],
        };
      }),
      accounts: autoProjectAccountIds(ticket.distro, ticket.project).map((a) => {
        const g = checkAutoAccount(a);
        return {
          account_id: a.account_id, provider: a.provider, label: a.label, ...overageView(ticket.distro, ticket.project, a),
          auth_epoch: a.auth_epoch, workspace: accountWorkspace(a),
          guard_ok: g.ok, guard_reasons: g.reasons.map((r) => r.code),
          required_checks: a.provider === "google" ? ["ai_credit_overages_never"]
            : a.provider === "anthropic" ? ["extra_usage_off"]
              : ["no_workspace_credits_purchase", "no_workspace_credits_autorenew"],
          overage_acked: Boolean(ticket.overage_acks?.[a.account_id]
            && ticket.overage_acks[a.account_id].auth_epoch === a.auth_epoch
            && ticket.overage_acks[a.account_id].workspace === accountWorkspace(a)),
        };
      }),
      api_seats: autoApiFor(ticket.distro, ticket.project, ticket.wos), review_rounds: projectPolicy(ticket.project).review_rounds,
      needs_windows_report: windowsReport,
      ...(winStatus ? { windows_status: winStatus } : {}),
      history: autoStore.history(id),
    };
  };
  const EXCLUDED_CODE_RE = /^[A-Z0-9_]{2,64}$/;
  const inferLegacyExcludedCodes = (raw) => {
    if (typeof raw !== "string" || !raw.trim()) return [];
    const codes = [];
    if (/logged_in/i.test(raw)) codes.push("AUTH_NOT_LOGGED_IN");
    if (/vừa đổi phiên đăng nhập|auth_epoch/i.test(raw)) codes.push("LEGACY_REAUTH_REQUIRED");
    if (/owner_attested_at|xac nhan \$0|xác nhận \$0/i.test(raw)) codes.push("OWNER_ATTEST_MISSING");
    if (/terms_recheck_at|tai kiem dieu khoan/i.test(raw)) codes.push("TERMS_NO_DATE");
    if (/cong tac overage/i.test(raw)) codes.push("OVERAGE_NO_DATE");
    if (/đang đăng nhập hoặc đang dọn|LOGIN_IN_PROGRESS/i.test(raw)) codes.push("LOGIN_IN_PROGRESS");
    if (/LOGIN_STOP_PENDING/i.test(raw)) codes.push("LOGIN_STOP_PENDING");
    if (/tự kiểm V-06/i.test(raw)) codes.push("CODEX_V06");
    if (/Kill switch/i.test(raw)) codes.push("KILL_SWITCH");
    if (/Tai khoan dang tat|Ho so dang tat/i.test(raw)) codes.push("DISABLED");
    if (/billing API tra phi/i.test(raw)) codes.push("ENV_BILLING");
    return [...new Set(codes)];
  };
  const woView = (wo) => {
    const filter = (value) => redact(stripVTControlCharacters(String(value ?? "").replaceAll("\0", "")));
    const filterKeepPaths = (value) => redact(stripVTControlCharacters(String(value ?? "").replaceAll("\0", "")), { keepPaths: true });
    const view = { ...wo, task: filter(wo.task), title: filter(wo.title), merge_typed: projectPolicy(wo.project).merge_typed === "typed" };
    if (Array.isArray(wo.notices)) view.notices = wo.notices.map(filter);
    if (wo.excluded_providers && typeof wo.excluded_providers === "object") {
      const stored = wo.excluded_provider_codes && typeof wo.excluded_provider_codes === "object"
        ? wo.excluded_provider_codes : null;
      const codesMap = {};
      for (const [provider, raw] of Object.entries(wo.excluded_providers)) {
        const saved = Array.isArray(stored?.[provider])
          ? [...new Set(stored[provider].filter((c) => typeof c === "string" && EXCLUDED_CODE_RE.test(c)))]
          : [];
        const resolved = saved.length ? saved : inferLegacyExcludedCodes(raw);
        if (resolved.length) codesMap[provider] = resolved;
      }
      if (Object.keys(codesMap).length) view.excluded_provider_codes = codesMap;
      else delete view.excluded_provider_codes;
    }
    const reason = reasonText(wo);
    if (reason) view.reason_text = filter(reason);
    if (wo.status === "wait" && (wo.reason === "needs_attest" || wo.stop_cause === "needs_attest")) {
      view.blocked_reason = "needs_attest";
    }
    if (Array.isArray(wo.returns)) view.returns = wo.returns.map((entry) => ({ ...entry, note: filter(entry.note) }));
    if (Array.isArray(wo.backlog_items)) {
      view.backlog_items = wo.backlog_items.map((item) => ({
        ...item,
        location: filterKeepPaths(item.location),
        summary: filterKeepPaths(item.summary),
        reason: filterKeepPaths(item.reason),
      }));
    }
    if (wo.pl_triage && typeof wo.pl_triage === "object") {
      view.pl_triage = {
        ...wo.pl_triage,
        ...(wo.pl_triage.summary !== undefined ? { summary: filterKeepPaths(wo.pl_triage.summary) } : {}),
        ...(Array.isArray(wo.pl_triage.items) ? {
          items: wo.pl_triage.items.map((item) => ({ ...item, reason: filterKeepPaths(item.reason) })),
        } : {}),
      };
    }
    if (wo.after?.length) {
      const { waiting, lost } = wos.afterOf(wo);
      Object.assign(view, { after_waiting: waiting, after_lost: lost });
    }
    delete view.distro_identity;
    // V1.26: model và mức suy nghĩ AO sẽ dùng, chỉ cho việc chưa xong; việc đã xong đọc từ lượt đã chạy.
    if (wo.status !== "merged" && wo.status !== "discarded") {
      try {
        const seats = {};
        for (const role of ["coder", "auditor"]) {
          const provider = wo.roles?.[role];
          if (!provider) continue;
          const channel = wo.roles[role + "_channel"];
          if (channel === "api") {
            const api = role === "coder" ? apiWriterModel(provider, wo.kind) : null;
            const apiModel = wo.roles[role + "_model"] || api?.model;
            if (apiModel) seats[role] = { provider, channel, model: apiModel,
              effort: api?.effort ?? "mặc định" }; // người rà API không gửi mức suy nghĩ
            continue;
          }
          const planned = dash.effectiveModels({ kind: wo.kind, role, plain: wo.plain_model })[provider];
          if (!planned) continue;
          const model = wo.roles[role + "_model"] ?? planned.model;
          const suffix = provider === "google" ? /-(low|medium|high|xhigh)$/.exec(model)?.[1] : "";
          seats[role] = { provider, model, effort: suffix || planned.effort };
        }
        view.seats = seats;
      } catch { /* tệp cài đặt hỏng: các màn vẫn mở được, chỉ thiếu tên model */ }
    }
    const active = activeTurns.get(wo.wo_id);
    const autoSeat = a22On ? wos.autoSeat(wo.wo_id) : null;
    if (active) {
      const activeAccountId = a22On ? (active.account_id ?? autoSeat?.account_id ?? null) : null;
      Object.assign(view, {
        active_role: active.role, active_provider: active.provider, active_since: active.since,
        ...(active.channel ? { active_channel: active.channel } : {}),
        ...(active.model !== undefined ? { active_model: active.model,
          active_effort: (active.provider === "google" && /-(low|medium|high|xhigh)$/.exec(active.model)?.[1]) || active.effort } : {}),
        ...(activeAccountId ? { active_account_id: activeAccountId } : {}),
      });
      if (active.live) view.activity = active.live.events();
    } else if (wo.status === "running" && activeTests.has(wo.distro)) {
      Object.assign(view, { active_step: "test", active_since: activeTests.get(wo.distro) });
    } else if (autoSeat) {
      Object.assign(view, {
        active_role: autoSeat.role, active_provider: autoSeat.provider,
        ...(autoSeat.account_id ? { active_account_id: autoSeat.account_id } : {}),
      });
    }
    if (wo.distro && hasPendingWoCleanup(wo.distro)) view.distro_cleanup_pending = true;
    if (canRecoverWoStage(wo)) {
      view.needs_stage_recover = true;
      view.stage_recover_text = "Cần thu hồi lại";
    }
    if ((a24On || wo.status === "ready_unreviewed") && wos.needsMergeReaudit(wo)) {
      view.needs_reaudit = true;
      view.reaudit_message = MERGE_REAUDIT_MSG;
    }
    return view;
  };
  const mustWo = (id) => {
    const wo = wos.get(id);
    if (!wo) throw new HttpError(404, "WO_NOT_FOUND");
    return wo;
  };
  // Chế độ ghim cho ghế acp: giá trị đầu tiên được phép của cờ chế độ trong bảng mode pin (Gemini: plan). Không có thì chặn.
  const acpMode = (p) => pins.pins[p.provider]?.flags?.find((g) => g.names.includes("--mode") || g.names.includes("--permission-mode"))?.allowed?.[0] ?? null;
  // Mọi phiên ghế còn sống hoặc còn chờ dọn (cả PTY và ACP), dạng view.
  const activeSessions = (d) => [...ptys.active().map((x) => ptys.view(x.id)), ...acps.active().map((x) => acps.view(x.id))].filter((x) => d == null || sameDistro(x.distro, d));
  const liveSessions = (d) => activeSessions(d).filter((x) => x.status !== "cleanup_pending");
  const authTags = new Map();
  const trackAuth = (entry) => { authTags.set(entry.tag, entry.distro); track(entry); };
  const untrackAuth = (tag) => { authTags.delete(tag); untrack(tag); };
  const liveTags = (d) => [...[...ptys.active(), ...acps.active()].filter((x) => sameDistro(x.distro, d)).map((x) => x.tag),
    ...[...plTags].filter(([, distro]) => sameDistro(distro, d)).map(([tag]) => tag),
    ...[...overviewTags].filter(([, distro]) => sameDistro(distro, d)).map(([tag]) => tag),
    ...[...authTags].filter(([, distro]) => sameDistro(distro, d)).map(([tag]) => tag),
    ...(releases?.liveTags(d) ?? []), ...logins.activeTags(d)];
  // Trước khi mở ghế (trong khóa distro): dọn cgroup phiên không thuộc phiên nào app đang giữ.
  // V1.7 R13-R21: Trưởng dự án. Mã phiên ghi loại "pty" như lượt đọc hạn mức (mở lại app thì tự dọn, V1.6 đọc được sổ);
  // profile_id riêng để sau khi mở lại app vẫn biết phiên nào là lượt chat còn sót.
  const PL_SESSION = "truong-du-an";
  const plTags = new Map();
  const plRunner = new WoRunner({ run: wslRun, untrack, onTokens,
    track: ({ tag, distro }) => { track({ tag, distro, kind: "pty", profile_id: PL_SESSION }); plTags.set(tag, distro); } });
  const plChecked = new Map(); // máy -> lần kiểm gần nhất
  const woHolds = new Set(); // máy mà WO đang thật sự giữ khóa
  const plUnclosed = new Set(); // mã phiên mà tiến trình mở máy chưa báo đóng: có thể khởi động muộn, dọn thấy trống vẫn chưa chắc
  const plHold = new Map(); // máy đang cập nhật, dọn hoặc gỡ: không mở lượt chat
  const plFail = (text) => Object.assign(new Error(text), { owner_text: text });
  const plFailV03 = (v03) => Object.assign(
    new Error("WO_DISTRO_CONFIG: " + v03.technical),
    {
      owner_text: 'Thư mục làm việc đang có tệp cấu hình riêng của AI (như CLAUDE.md, .claude, cấu hình MCP). Hãy dời hoặc xóa các tệp đó rồi bấm "Gửi".'
        + (v03.hasOther ? "\nNgoài ra máy công ty còn mục kiểm tra an toàn khác chưa đạt." : ""),
      error_kind: "v03",
      technical: v03.technical,
      has_other_checks: v03.hasOther,
    },
  );
  const plContext = async (distro, project, text) => {
    const ready = await wslRun(["-d", distro, "-u", "root", "--cd", "/", "-e", "/usr/bin/env", "-i", "/bin/sh", "-c", PL_DIR_SCRIPT,
      "sh", PL_DIR, "/home/seat/work/" + project], { timeoutMs: 30_000 }).catch(() => null);
    if (ready?.code === 12) throw plFail(`Không thấy mã của dự án ${project} trên máy ${distro}.`);
    if (ready?.code !== 0 || !/^PL_READY=1\r?$/m.test(ready.out)) {
      throw plFail(`Không chuẩn bị được thư mục riêng của Trưởng dự án (${PL_DIR}) trên máy ${distro}.`);
    }
    const mine = wos.list().filter((wo) => sameDistro(wo.distro, distro) && wo.project === project);
    const { rules: projRules, source: rulesSource } = dash.projectRulesWithSource(project);
    return {
      projectDir: "/home/seat/work/" + project,
      rules: formatRules(projRules),
      rulesSource,
      woIds: mine.map(({ wo_id }) => wo_id),
      wos: mine.sort((a, b) => ["merged", "discarded"].includes(a.status) - ["merged", "discarded"].includes(b.status))
        .map((wo) => { const { wo_id, status, title, reason_text } = woView(wo); return [wo_id, status, title, reason_text].filter(Boolean).join(" | "); }).join("\n"),
      notes: notes.forPrompt(distro, project, text),
      lessons: dash.plugins().some(({ id, on }) => id === "lessons-top3" && on)
        ? await makeLessonsProvider({ run: wslRun, distroOf: () => woDistro(distro), log: logWo })({ project, task: text }) : [],
    };
  };
  const stagePlProject = async (distro, projectDir, account, broken) => {
    const head = await wslRun(["-d", distro, "-u", "seat", "--cd", projectDir, "-e", ...WO_GIT,
      "rev-parse", "--verify", "HEAD"], { timeoutMs: 15000 }).catch(() => null);
    const ref = head?.code === 0 ? head.out.trim() : "";
    if (!/^[0-9a-f]{40}$/.test(ref)) throw broken();
    const stageDir = WS_STAGE_ROOT + "/pl-" + newTag();
    await stageWoTree(wslRun, distro, { repoDir: projectDir, ref, stageDir, account });
    return stageDir;
  };
  const plOpen = async ({ distro, project, provider, account = null, text, signal, start }) => {
    const key = distro.toLowerCase();
    await recovery;
    // Trả false khi WO vừa xong giữa chừng: phải lấy khóa, vì việc khác giữ khóa có thể quét phiên lạ.
    const attempt = async (locked) => {
      if (signal.aborted || closing) return true;
      if (checkEnv(env).length) throw plFail("Máy này đang có biến môi trường dùng API tính tiền nên không gọi AI.");
      if (locked) await requireWoCleanup(distro).catch(() => {});
      if (signal.aborted || closing) return true;
      if (hasPendingWoCleanup(distro)) throw plFail(woCleanupMessage(distro));
      const broken = () => plFail(`Máy ${distro} chưa đạt lần kiểm gần nhất nên chưa gọi AI. Mở mục Máy công ty, xử lý rồi gửi lại.`);
      let expectedPlId = account?.account_id ?? null;
      let expectedPlEpoch = account?.auth_epoch ?? null;
      const checkPlAccount = () => {
        if (checkEnv(env).length) throw plFail("Máy này đang có biến môi trường dùng API tính tiền nên không gọi AI.");
        const livePlId = dash.projectAccounts(distro, project)?.pl ?? null;
        if (!account) {
          if (livePlId) throw plFail("Tài khoản Trưởng dự án vừa đổi; không gọi AI.");
          const leg = expectedPlId ? accounts.get(expectedPlId) : accounts.findLegacy(distro, provider);
          const g = checkAccount(leg, { distro, provider });
          if (!leg || !sameDistro(leg.distro, distro) || leg.provider !== provider
              || (expectedPlEpoch !== null && leg.auth_epoch !== expectedPlEpoch) || !g.ok) {
            if (!leg && accounts.isLegacyRevoked(distro, provider)) throw plFail(LEGACY_REAUTH_MSG);
            throw plFail(unattestedAccountReason(provider, distro) + ".");
          }
          if (expectedPlId === null) {
            expectedPlId = leg.account_id;
            expectedPlEpoch = leg.auth_epoch;
          }
          return leg;
        }
        if (livePlId && livePlId !== account.account_id) {
          throw plFail("Tài khoản Trưởng dự án vừa đổi; không gọi AI.");
        }
        const cur = accounts.get(account.account_id);
        if (!cur || !sameDistro(cur.distro, distro) || cur.provider !== provider
            || cur.auth_epoch !== account.auth_epoch || !checkAccount(cur, { distro, provider }).ok) {
          throw plFail(unattestedAccountReason(provider, distro) + ".");
        }
        return cur;
      };
      await requireDistroIdentity(distro).catch(() => { throw broken(); });
      checkPlAccount();
      if (account) await verifyAccountIdentity({ account, wsl, run: wslRun }).catch(() => { throw broken(); });
      // G9-04: bấm Dừng giữa các bước chuẩn bị thì không mở bước kế, trả máy lại ngay.
      if (signal.aborted || closing) return true;
      const managed = account?.origin === "ao_managed";
      if (managed) {
        const chk = await verifyAccountOk(distro, account, signal).catch(() => { if (!signal.aborted) throw broken(); });
        if (!chk || signal.aborted || closing) return true;
        if (!chk.ok) {
          const v03 = v03CheckInfo(chk.v?.checks);
          if (v03) throw plFailV03(v03);
          throw broken();
        }
      } else if (now().getTime() - (plChecked.get(key) ?? -Infinity) > PL_CHECK_MS || !limitSafe.get(distro)?.includes(provider)) {
        plChecked.delete(key);
        const verified = await wsl.verify(distro, { signal }).catch(() => { if (!signal.aborted) throw broken(); });
        if (!verified || signal.aborted || closing) return true;
        noteVerified(distro, verified);
        if (!limitSafe.get(distro).includes(provider)) {
          if (provider === "openai" && (verified.non_codex_ok ?? verified.ok)) throw plFail(codexV06Reason(verified));
          const v03 = v03CheckInfo(verified.checks);
          if (v03) throw plFailV03(v03);
          throw broken();
        }
        plChecked.set(key, now().getTime());
      }
      if (signal.aborted || closing) return true;
      const data = await plContext(distro, project, text);
      let staged = null;
      if (managed) {
        staged = await stagePlProject(distro, data.projectDir, account, broken);
        Object.assign(data, { projectDir: ".", wsSrc: staged });
      }
      const dropStage = () => (staged ? cleanupWoStage(wslRun, distro, staged).catch(() => {}) : Promise.resolve());
      if (signal.aborted || closing) { await dropStage(); return true; }
      if (plHold.has(key)) { await dropStage(); throw plFail(`Máy ${distro} đang được cập nhật. Chờ xong rồi gửi lại.`); }
      if (!locked && !woHolds.has(distro)) { await dropStage(); return false; }
      try { checkPlAccount(); } catch (e) { await dropStage(); throw e; }
      const plTarget = account ?? accounts.findLegacy(distro, provider);
      if (logins.isTargetBusy({ distro, provider, account: plTarget, accountId: plTarget?.account_id })) {
        await dropStage();
        throw plFail("Tài khoản Trưởng dự án đang trong lượt đăng nhập hoặc đang dọn; chờ xong rồi gửi lại.");
      }
      const bill = await checkTurnBilling({ distro, provider, account: plTarget, signal });
      if (signal.aborted || closing) { await dropStage(); return true; }
      if (!bill.ok) {
        await dropStage();
        if (bill.code === "AUTH_STATUS_UNKNOWN") {
          throw Object.assign(plFail(bill.message), { code: "AUTH_STATUS_UNKNOWN" });
        }
        throw plFail("Cấu hình hoặc phiên đăng nhập của tài khoản này có thể tính tiền API (hoặc đã đăng xuất); không gọi AI.");
      }
      // C1202-201: sau checkTurnBilling bất đồng bộ, kiểm lại giữ máy, khóa, tài khoản, auth_epoch và xác nhận $0 ngay trước start().
      if (plHold.has(key)) { await dropStage(); throw plFail(`Máy ${distro} đang được cập nhật. Chờ xong rồi gửi lại.`); }
      if (!locked && !woHolds.has(distro)) { await dropStage(); return false; }
      let finalPlTarget;
      try { finalPlTarget = checkPlAccount(); } catch (e) { await dropStage(); throw e; }
      if (logins.isTargetBusy({ distro, provider, account: finalPlTarget, accountId: finalPlTarget?.account_id })) {
        await dropStage();
        throw plFail("Tài khoản Trưởng dự án đang trong lượt đăng nhập hoặc đang dọn; chờ xong rồi gửi lại.");
      }
      try { if (start(data) === false) await dropStage(); } catch (e) { await dropStage(); throw e; }
      return true;
    };
    // WO giữ khóa của máy suốt lượt chạy: lúc đó mở ngoài khóa, vì không ai khác quét hay dọn máy được.
    // WO mới xếp hàng thì khóa còn ở việc khác (mở ghế có quét phiên lạ): chờ tới khi chính WO giữ khóa.
    while (woStarts.has(distro)) {
      if (signal.aborted || closing) return;
      if (!woHolds.has(distro)) await wait(100, undefined, { signal });
      else if (await attempt(false)) return;
    }
    await lock.run(distro, () => attempt(true), { signal });
  };
  const plChat = new PlChat({ now, log: (event) => { if (!closing) log(event); }, redact: forwardRedactor(() => redact), open: plOpen,
    projectHandoff: loadProjectHandoff,
    runOnce: ({ distro, provider, wsSrc, ...input }) => {
      let tag;
      return plRunner.runOnce({ ...input, distro, provider, ...(wsSrc ? { wsSrc } : {}), woId: "truong-du-an", role: "pl", defs: wslDefs, workdir: PL_DIR,
        beforeSpawn: () => {
          if (checkEnv(env).length) throw plFail("Máy này đang có biến môi trường dùng API tính tiền nên không gọi AI.");
          const cur = input.account ? accounts.get(input.account.account_id) : accounts.findLegacy(distro, provider);
          if (!cur || !sameDistro(cur.distro, distro) || cur.provider !== provider
              || (input.account && cur.auth_epoch !== input.account.auth_epoch)
              || !checkAccount(cur, { distro, provider }).ok
              || logins.isTargetBusy({ distro, provider, account: cur, accountId: cur.account_id })) {
            if (!cur && !input.account && accounts.isLegacyRevoked(distro, provider)) throw plFail(LEGACY_REAUTH_MSG);
            throw plFail(unattestedAccountReason(provider, distro) + ".");
          }
        },
        spawner: (options) => { tag = options.tag; return ptySpawnerFor(distro, netAllow(distro, provider))(options); } })
        .then((result) => { if (result.cleanup !== "clean" && !result.closed) plUnclosed.add(tag); return result; },
          (error) => { if (tag) plUnclosed.add(tag); throw error; })
        .finally(() => { plTags.delete(tag); if (wsSrc) void cleanupWoStage(wslRun, distro, wsSrc).catch(() => {}); });
    },
    onTurnEnd: ({ distro, provider, accountId }) => limits.markStale(distro, [accountId ? { account_id: accountId, provider } : provider]) });
  // Cập nhật, dọn, nhận quản lý hay gỡ máy: dừng lượt chat trước và không cho mở lượt mới tới khi xong.
  // D3-13: phiên chat của app trước là chưa chắc đã đóng ngay từ lúc mở app, không đợi tới lượt dọn khởi động.
  for (const item of tracker.list()) if (item.profile_id === PL_SESSION) plUnclosed.add(item.tag);
  const leftChats = (distro) => tracker.list().filter((item) => item.profile_id === PL_SESSION && sameDistro(item.distro, distro)).map(({ tag }) => tag);
  const chatCleaned = (tag) => { plUnclosed.delete(tag); untrack(tag); };

  let overviewRecovered = false;
  const overviewRunner = new WoRunner({ run: wslRun, untrack, onTokens,
    track: (entry) => track({ ...entry, kind: "runner-guarded" }) });
  const registeredOverview = (id) => {
    if (!validProject(id)) return null;
    const matches = projects.list().filter((entry) => entry.name === id && !entry.git_trust_only);
    return matches.length === 1 && wsl.owns(matches[0].distro) ? matches[0] : null;
  };
  const requirePlanStore = (id) => {
    const entry = registeredOverview(id);
    if (!entry) throw new HttpError(404, "Không tìm thấy dự án.");
    const data = projectData(entry);
    if (!data) throw new HttpError(409, "PROJECT_UNAVAILABLE");
    return data.store;
  };
  // A25-3: dữ liệu chiếu cho Tổng quan và Tất cả dự án. Chỉ đọc sổ app, không mở lượt model.
  const OVERVIEW_SEAT_NAMES = { anthropic: "Claude", openai: "Codex", google: "Gemini" };
  const OVERVIEW_API_NAMES = { anthropic: "Claude API", openai: "OpenAI API" };
  const overviewSeatName = (provider, channel) => (channel === "api" ? OVERVIEW_API_NAMES : OVERVIEW_SEAT_NAMES)[provider] ?? null;
  const overviewSource = (entry) => {
    const identity = wsl.recordedIdentity(entry.distro);
    const projectWos = wos.list().filter((wo) => wo.project === entry.name && sameDistro(wo.distro, entry.distro)
      && (!wo.distro_identity || wo.distro_identity === identity)).map(woView);
    const assigned = dash.projectAccounts(entry.distro, entry.name);
    const assignedIds = assigned ? [...new Set([assigned.pl, ...Object.values(assigned).filter(Array.isArray).flat()]
      .filter((id) => typeof id === "string" && id))] : [];
    const assignedAccounts = assignedIds.map((id) => accounts.get(id)).filter(Boolean);
    const urgent = [];
    if (hasPendingWoCleanup(entry.distro)) {
      urgent.push({ id: "cleanup:" + entry.distro, kind: "cleanup", title: "Dọn việc chạy dở trên máy",
        reason: "Còn tiến trình của việc trước chưa dọn xong; mở trang Việc để xử lý.", created_at: null, since: null });
    }
    for (const account of assignedAccounts) {
      if (!accountNeedsLogin(account)) continue;
      urgent.push({ id: "login:" + account.account_id, kind: "login",
        title: `Đăng nhập lại ${overviewSeatName(account.provider) ?? "tài khoản AI"}`,
        reason: "Tài khoản gán cho dự án đang chưa đăng nhập.", created_at: null, since: null });
    }
    let spend = null;
    try { if (apiBudget) spend = apiBudget.spendForWos(projectWos.map(({ wo_id }) => wo_id)); }
    catch { spend = null; }
    return { projectWos, urgent, spend,
      seatsBlocked: assignedAccounts.length > 0 && assignedAccounts.every((account) => accountNeedsLogin(account)) };
  };
  const overviewReturned = new Map();
  const overviewState = (entry) => {
    try {
      const data = projectData(entry);
      if (!data) return { state: null, decisions: null, handoffReady: false };
      const handoffReady = Boolean(projectHandoffDocument({ ...data, redact }));
      return { state: data.store.state(), decisions: data.store.decisions(), handoffReady };
    } catch { return { state: null, decisions: null, handoffReady: false }; }
  };
  const projectOverview = new ProjectOverview({
    redact: forwardRedactor(() => redact),
    wallTime: () => now().getTime(),
    lookup: (id) => {
      const entry = registeredOverview(id);
      const data = entry && projectData(entry);
      if (!data || closing) return data;
      const accountId = dash.projectAccounts(data.distro, id)?.pl;
      const account = accountId && accounts.get(accountId);
      if (!account || account.account_id !== accountId || !PL_VENDORS.includes(account.provider)) return data;
      const { provider } = account;
      const { model, effort } = dash.effectiveModels({ role: "pl" })[provider] ?? {};
      const assignedModel = dash.roles().models[provider]?.model;
      if (!assignedModel || model !== assignedModel) return data;
      const groups = groupOf(provider, model);
      const recipient = projectRecipient(provider, model);
      if (groups.length === 1 && vendorsOf(provider, model).length === 1 && recipient) {
        data.seat = { account, model, effort, group: groups[0], recipient };
      }
      return data;
    },
    limitsReady: ({ distro, seat }) => limits.hasProjectSummaryLimits(distro, seat.account, seat),
    guard: ({ distro, seat: { account } }) => !closing && !plHold.has(distro.toLowerCase())
      && !accountNeedsLogin(account) && !logins.isTargetBusy({ distro, provider: account.provider, account })
      && checkAccount(account, { distro, provider: account.provider }).ok,
    tryLock: (distro, fn) => lock.tryRun(distro, fn),
    verify: async ({ distro, seat: { account } }, signal) => {
      const { provider } = account;
      if (!overviewRecovered || hasPendingWoCleanup(distro) || plChat.active(distro) || hasRunningWo(distro)
          || liveSessions(distro).length || overviewActive(distro)) return false;
      await verifyAccountIdentity({ account, wsl, run: wslRun });
      if (signal.aborted) return false;
      const verified = await wsl.verify(distro, { account, signal });
      if (!(provider === "openai" ? verified.ok : (verified.non_codex_ok ?? verified.ok)) || signal.aborted) return false;
      if (!(await checkTurnBilling({ distro, provider, account, signal })).ok || signal.aborted) return false;
      if (account.origin === "ao_managed") return true;
      const dir = await wslRun(["-d", distro, "-u", "root", "--cd", "/", "-e", "/usr/bin/env", "-i",
        "/bin/sh", "-c", PL_EMPTY_DIR_SCRIPT + "\necho PL_READY=1", "sh", PL_DIR], { timeoutMs: 15_000, signal });
      return dir?.code === 0 && /^PL_READY=1\r?$/m.test(dir.out);
    },
    run: async ({ distro, seat: { account, model, effort } }, { abort, ...input }) => {
      const { provider } = account;
      const stream = provider === "anthropic" ? createClaudePlStream(abort, []) : null;
      let tag, cleaned = false;
      try {
        const result = await overviewRunner.runOnce({ ...input, woId: "tong-quan", role: "pl", overviewSummary: true,
          distro, provider, account, model, effort, defs: wslDefs, workdir: PL_DIR,
          ...(stream ? { onOutputLine: stream.push } : {}),
          spawner: (options) => {
            tag = options.tag;
            overviewTags.set(tag, distro);
            return (ptySpawnerFor === wslPtySpawner ? guardedWoSpawner : ptySpawnerFor)(distro, netAllow(distro, provider))(options);
          },
        });
        const cleanup = await finishWoLaunch(wslRun, distro, result.tag, untrack);
        cleaned = cleanup === "clean";
        const output = stream ? stream.finish() : { ok: true, text: result.stdout };
        return { ok: output.ok && result.exit_code === 0 && result.closed && !result.error && !result.quota_hit
          && !result.timed_out && !result.truncated && !result.connector_call && cleanup === "clean",
        text: output.text, durationMs: result.duration_ms };
      } finally {
        // runOnce ném lỗi sau khi đã mở tiến trình: thử dọn cây tiến trình và cgroup ngay. Còn sót thì tag vẫn được
        // track() giữ, và lần mở ghế kế tiếp dọn như phiên lạ vì tag không còn trong overviewTags.
        if (tag && !cleaned) {
          try { stream?.finish(); } catch { /* chỉ đóng luồng đọc */ }
          await finishWoLaunch(wslRun, distro, tag, untrack).catch(() => null);
        }
        if (tag) overviewTags.delete(tag);
      }
    },
    onOpened: ({ distro, seat }) => limits.markStale(distro, [seat.account]),
    measuring: (id) => env.ORCHESTRA_MEASURE_A25_PROJECT === id,
  });
  // restarts: thao tác tự dừng cả máy nên phiên chat còn sót không cản; nơi khác thì phải dọn sạch trước.
  const withoutChat = async (distro, operation, { restarts = false } = {}) => {
    const key = distro.toLowerCase();
    plHold.set(key, (plHold.get(key) ?? 0) + 1);
    try {
      await Promise.all([plChat.stop(distro), projectOverview.stop(distro)]);
      for (const tag of restarts ? [] : leftChats(distro)) {
        if (plUnclosed.has(tag) || await cgroupCleanup(wslRun, distro, tag) !== "clean") {
          throw new Error("DISTRO_BUSY: luot chat truoc chua don xong; bam \"Cap nhat cau hinh may\" de khoi dong lai may nay");
        }
        chatCleaned(tag);
      }
      return await operation();
    } finally {
      if (plHold.get(key) > 1) plHold.set(key, plHold.get(key) - 1);
      else plHold.delete(key);
      plChecked.delete(key);
    }
  };
  const notesCall = (operation) => {
    try { return operation(); } catch (error) {
      if (/^NOTES_/.test(error.message)) throw new HttpError(error.message === "NOTES_MISSING" ? 404 : 409, error.message);
      throw error;
    }
  };
  const plProject = ({ distro, project } = {}) => {
    if (typeof distro !== "string" || !NAME_RE.test(distro) || !wsl.owns(distro) || !validProject(project)
        || !projects.list().some((entry) => !entry.git_trust_only && entry.distro === distro && entry.name === project)) {
      throw new HttpError(404, "PL_PROJECT");
    }
    return { distro, project };
  };
  // Mã WO do AO đặt từ tiêu đề; luôn có số ở cuối và không trùng WO hay dự án nào (cùng nằm trong một thư mục).
  const newWoId = (title) => {
    const slug = title.toLowerCase().replaceAll("đ", "d").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").replace(/^(.{1,32})(?:-.*)?$/, "$1").slice(0, 32) || "wo";
    const taken = new Set([...wos.list().map(({ wo_id }) => wo_id), ...projects.list().map(({ name }) => name)]);
    let n = 1;
    while (taken.has(`${slug}-${n}`)) n++;
    return `${slug}-${n}`;
  };
  const sweepBeforeStart = async (d) => {
    const retained = new Set(tracker.list().filter((t) => sameDistro(t.distro, d) && isWoTag(t)).map((t) => t.tag));
    const r = await sweepOrphans(wslRun, d, liveTags(d));
    for (const t of r.swept) if (!retained.has(t)) chatCleaned(t);
    if (r.swept.length) log({ level: "warn", msg: `Don ${r.swept.length} cgroup ghe mo coi trong ${d}` });
    if (r.left.length) log({ level: "warn", msg: `Con ${r.left.length} cgroup ghe mo coi chua don duoc trong ${d}` });
  };
  const cleanupWoTag = async (t) => {
    if (t.kind === "lost") return "unknown";
    if (!await wsl.verifyIdentity(t.distro)) return "unknown";
    if (t.kind === "checkout-guarded") {
      const sealed = await sealWoLaunch(wslRun, t.distro, t.tag);
      if (!sealed) return "unknown";
      untrack(t.tag);
      return "clean";
    }
    if (t.kind.endsWith("-guarded")) return finishWoLaunch(wslRun, t.distro, t.tag, untrack);
    await cgroupCleanup(wslRun, t.distro, t.tag);
    return "unknown";
  };
  // V16-GOP G10, G21: trước run, merge, discard và mở ghế, trong khóa của distro: thử dọn lại các mã phiên WO không thuộc phiên đang chạy.
  // Thư mục rỗng Claude để lại khi app bị tắt ngang. Chưa dọn được thì không chặn ở đây: V-03 vẫn chặn, lần sau thử lại.
  const sweepCliLitter = async (distro) => {
    for (const wo of wos.list()) {
      if (closing || !wo.cli_litter || !sameDistro(wo.distro, distro) || !wsl.owns(wo.distro)) continue;
      try {
        await requireWoIdentity(wo);
        await wos.sweepCliLitter(wo.wo_id);
      } catch (error) {
        log({ level: "warn", msg: `Chua don duoc thu muc rong sau tat ngang cua WO ${wo.wo_id}: ${error?.code ?? "loi"}` });
      }
    }
  };
  const requireWoCleanup = async (distro) => {
    if (tracker.lockAll) {
      throw new HttpError(409, "WO_CLEANUP_PENDING: " + woCleanupMessage(distro));
    }
    const pending = pendingWoTags(distro);
    if (!pending.length) return sweepCliLitter(distro);
    let cleaned = 0;
    for (const t of pending) {
      const result = await cleanupWoTag(t).catch(() => "unknown");
      if (result === "clean") cleaned++;
    }
    const remaining = pendingWoTags(distro);
    if (cleaned > 0 && remaining.length === 0) {
      wos.confirmConnectorCleanup(distro);
    }
    if (remaining.length) {
      throw new HttpError(409, "WO_CLEANUP_PENDING: " + woCleanupMessage(distro));
    }
    await sweepCliLitter(distro);
  };
  // Chụp một lần trước khi nhận yêu cầu, kể cả dự án chỉ còn trong sổ WO.
  if (planGate !== false && !local.planLegacySnapshot()) {
    try {
      const pairs = new Map();
      const add = (distro, name) => {
        if (typeof distro !== "string" || !validProject(name)) return;
        const machine = distro.toLowerCase();
        if (NAME_RE.test(machine)) pairs.set(machine + "/" + name, { distro: machine, name });
      };
      for (const row of projects.list()) add(row.distro, row.name);
      for (const wo of wos.list()) if (wo.wo_type !== "plan") add(wo.distro, wo.project);
      local.setPlanLegacySnapshot({ created_at: now().toISOString(), projects: [...pairs.values()] });
    } catch {
      log({ level: "warn", msg: "Không ghi được ảnh chụp dự án cũ. Khóa luồng cũ trên mọi dự án." });
    }
  }
  if (recordUpgradeStart) recordStart({ dataDir, label: RELEASE_LABEL, now, log });
  // Khởi động: dọn đúng các mã phiên lần trước còn ghi (app tắt đột ngột). Một lần, không chạy nền; distro không còn do app quản lý thì bỏ qua.
  // A26-0b: dọn thư mục tạm dở của kho cách ly K4 (Windows) và cây WSL của lượt kế hoạch bị ngắt giữa chừng.
  try { cleanupQuarantine(dataDir, planBaselineAcl ? { aclCheck: planBaselineAcl } : {}); } catch { /* Không chặn khởi động; lần nạp sau vẫn dọn phần mồ côi. */ }
  const recovery = Promise.resolve().then(async () => {
    // Mọi dự án từng có lượt kế hoạch (mọi trạng thái), không chỉ lượt còn "running": lúc khởi động không lượt nào đang
    // chạy, nên dỡ hết cây WSL còn sót (kể cả lần dỡ cuối lượt bị lỗi). Dỡ là thao tác lặp lại được (OpenAI API rà 0b).
    for (const key of new Set(wos.list().filter((wo) => wo.wo_type === "plan")
      .map((wo) => wo.distro + "\u0000" + wo.project))) {
      const [distro, project] = key.split("\u0000");
      if (wsl.ownership(distro) === "not_owned") continue;
      await unloadQuarantine(wslRun, distro, project).catch(() => log({ level: "warn", msg: "Khoi dong: chua don duoc kho repo mau cua " + project }));
    }
    if (tracker.lockAll) {
      // V16-GOP G21, G24: sổ phiên hỏng chưa phục hồi được -> giữ sổ gốc, khóa mọi máy, không ghi kho bài học.
      log({ level: "warn", msg: "Khoi dong: so phien hong chua phuc hoi duoc; bo qua don tu dong va giu khoa moi may" });
      return;
    }
    // V16-GOP G22: trước khi dọn, đưa mọi checkout_intent.launchTag chưa đối soát vào sổ loại checkout-guarded.
    // LOCK-1 L2: chỉ bỏ qua khi biết chắc máy không do app quản lý; không đọc được danh sách máy thì vẫn ghi để giữ khóa.
    const trackedTags = new Set(tracker.list().map((t) => t.tag));
    for (const wo of wos.list()) {
      const tag = wo.checkout_intent?.launchTag;
      if (!tag || wo.worktree_created || wo.branch_created || wsl.ownership(wo.distro) === "not_owned") continue;
      if (trackedTags.has(tag)) continue;
      try {
        track({ tag, distro: wo.distro, kind: "checkout-guarded" });
        trackedTags.add(tag);
      } catch {
        log({ level: "warn", msg: "Khoi dong: khong ghi duoc ma checkout-guarded cho WO " + wo.wo_id });
      }
    }
    const items = tracker.list();
    // G6 (B-G3R2-02): danh sách rỗng chỉ khi WSL xác nhận chưa có distro (registered() đã phân biệt); lỗi thì giữ nguyên mã phiên.
    const reg = items.some((t) => t.kind !== "lost") ? await wsl.registered().catch(() => null) : null;
    const checkoutRecoveryTags = new Set(
      wos.list()
        .filter((wo) => wo.checkout_intent?.launchTag && !wo.worktree_created && !wo.branch_created && wsl.owns(wo.distro))
        .map((wo) => `${wo.distro.toLowerCase()}:${wo.checkout_intent.launchTag}`),
    );
    const cleanedWoDistros = new Set();
    for (const t of items) {
      if (t.kind === "lost") {
        log({ level: "warn", msg: `Khoi dong: so phien hong, giu khoa may ${t.distro} den khi cap nhat cau hinh may` });
        continue;
      }
      // LOCK-1 L2: chưa xác minh được quyền quản lý thì giữ mã checkout, không dọn và không chạy lệnh nào trên máy đó.
      if (t.kind === "checkout-guarded" && wsl.ownership(t.distro) === "unknown") {
        log({ level: "warn", msg: `Khoi dong: khong doc duoc danh sach may; giu khoa checkout tren may ${t.distro}` });
        continue;
      }
      // V1.3 (B-G3R2-02): distro đã bị gỡ khỏi Windows thì cgroup của nó không còn; bỏ mã phiên để danh sách không tồn mãi.
      if (reg && !reg.some((n) => sameDistro(n, t.distro))) { untrack(t.tag); log({ level: "info", msg: `Khoi dong: bo ma phien ghe ${t.profile_id ?? "?"} cua ${t.distro} (distro khong con)` }); continue; }
      if (!wsl.owns(t.distro)) continue;
      if (t.kind === "checkout-guarded" && checkoutRecoveryTags.has(`${t.distro.toLowerCase()}:${t.tag}`)) continue;
      const c = await lock.run(t.distro, async () => {
        if (!isWoTag(t)) return cgroupCleanup(wslRun, t.distro, t.tag);
        return cleanupWoTag(t);
      });
      if (t.profile_id === PL_SESSION) {
        // D3-13: tiến trình mở lượt chat của app trước có thể vào máy muộn. Giữ mã phiên (chặn cập nhật máy) rồi dọn lại lần nữa,
        // kể cả khi lần dọn này chưa có kết quả. Lần sau vẫn chưa sạch thì mã ở lại trong sổ, nơi cần máy yên sẽ tự dọn.
        plUnclosed.add(t.tag);
        setTimeout(() => void lock.run(t.distro, async () => {
          if (closing || !plUnclosed.has(t.tag)) return;
          if (await cgroupCleanup(wslRun, t.distro, t.tag) === "clean") chatCleaned(t.tag);
          else plUnclosed.delete(t.tag);
        }).catch(() => {}), plLateMs).unref();
      } else if (c === "clean") {
        if (!isWoTag(t)) untrack(t.tag);
        else cleanedWoDistros.add(t.distro);
      }
      log({ level: "warn", msg: `Khoi dong: ghe ${t.profile_id ?? "?"} (${t.kind ?? "?"}) lan truoc con ghi trong ${t.distro}: ${c === "clean" ? "da don" : "chua don duoc"}` });
    }
    for (const wo of wos.list()) {
      if (!wo.checkout_intent || wo.worktree_created || wo.branch_created || !wsl.owns(wo.distro)) continue;
      const tag = wo.checkout_intent.launchTag;
      const hadTag = Boolean(tag && tracker.list().some((t) => t.tag === tag));
      await lock.run(wo.distro, async () => {
        await requireWoIdentity(wo);
        await wos.recoverCheckout(wo.wo_id);
        if (hadTag && !tracker.list().some((t) => t.tag === tag)) cleanedWoDistros.add(wo.distro);
      }).catch(() => log({ level: "warn", msg: "Khoi dong: chua doi soat checkout WO " + wo.wo_id }));
    }
    for (const wo of wos.list()) {
      if (closing || !wo.merge_intent || !["ready", "ready_backlog", "ready_unreviewed"].includes(wo.status) || !wsl.owns(wo.distro)) continue;
      await lock.run(wo.distro, async () => {
        await requireWoIdentity(wo);
        await requireGitTrust(wo.distro, wo.project);
        await wos.recoverMerge(wo.wo_id);
      }).catch(() => log({ level: "warn", msg: "Khoi dong: chua doi soat merge WO " + wo.wo_id }));
    }
    for (const distro of cleanedWoDistros) {
      await lock.run(distro, () => {
        if (!hasPendingWoCleanup(distro)) wos.confirmConnectorCleanup(distro);
      }).catch(() => {});
    }
    for (const distro of new Set(wos.list().filter((wo) => wo.cli_litter).map((wo) => wo.distro))) {
      if (!closing && wsl.owns(distro)) await lock.run(distro, () => sweepCliLitter(distro)).catch(() => {});
    }
    // V16-GOP G9, G24: thử lại đánh dấu confounded cho mọi WO còn cờ sau recovery; không ghi kho bài học của máy còn khóa.
    for (const wo of wos.list()) {
      if (closing || !wo.lesson_confound_pending || !wo.lesson_attempted || wo.lesson_confounded || !wsl.owns(wo.distro)) continue;
      await lock.run(wo.distro, async () => {
        if (closing) return;
        if (hasPendingWoCleanup(wo.distro)) {
          log({ level: "warn", msg: "Khoi dong: may " + wo.distro + " con khoa, hoan danh dau confounded WO " + wo.wo_id });
          return;
        }
        if (Object.hasOwn(wo, "distro_identity")) await requireWoIdentity(wo);
        await wos.retryPendingConfound(wo.distro, { woId: wo.wo_id });
      }).catch(() => log({ level: "warn", msg: "Khoi dong: chua danh dau confounded WO " + wo.wo_id }));
    }
    // A1-13: đối soát các thao tác useradd/userdel bị ngắt giữa chừng trước khi mở khóa route tài khoản.
    if (!closing && accounts.pendingOps().length) {
      await reconcileAccountIntents({
        store: accounts, local, wsl, run: wslRun, lock,
        onRemoved: (info) => { invalidateAccountCache(info); dash.removeAccountFromProjects(info.account_id); },
        log,
      }).catch(() => log({ level: "warn", msg: "Khoi dong: chua doi soat duoc thao tac tai khoan dang cho" }));
    }
    // A22: chỉ đối soát tx_intent và đuôi nhật ký khi A22 bật; không tự nối lượt chạy (quyền chỉ trong RAM).
    if (!closing && a22On && autoRunner && autoStore) {
      for (const { ticket, state } of autoStore.listOpenTickets()) {
        if (closing || !wsl.owns(ticket.distro)) continue;
        try {
          autoStore.repairJournalTail(ticket.id);
          if (state.tx_intent && !hasPendingWoCleanup(ticket.distro)) {
            await autoRunner.reconcile(ticket.id);
          }
        } catch (error) {
          log({ level: "warn", msg: `Khoi dong: chua doi soat duoc phieu A22 ${ticket.id}: ${error?.code ?? "loi"}` });
        }
      }
    }
    overviewRecovered = true;
  }).catch(() => {});
  // Guard cho ghế trong distro (A10): chính sách, biến billing, mode pin, tái kiểm, xác nhận ngày kiểm, kill switch.
  // Không kiểm chương trình Windows và thư mục ghế Windows; thay bằng kiểm distro tươi ngay trước khi chạy.
  const wslSeatGuard = (p) => {
    // Ghế acp: chế độ ghim đặt qua ACP (session/set_mode), không qua tham số; vẫn chặn tham số cấm.
    const pinBad = checkModePin(p, pins).filter((x) => x.code !== "NO_COMMAND" && !(p.connection_type === "acp" && x.code === "MODE_NOT_PINNED"));
    if (p.connection_type === "acp" && !acpMode(p)) pinBad.push({ code: "MODE_NO_RULE", message: "Chua co che do ghim ACP cho provider nay." });
    const bad = [...checkPolicy(p), ...checkEnv(env), ...pinBad, ...checkRecheck(p, now()).reasons, ...checkAttest(p, { attest: local.attest(p.profile_id), identity })];
    if (p.kill_switch) bad.unshift({ code: "KILL_SWITCH", message: "Kill switch dang bat." });
    // WP-19 + rà G3R2 mục 4: ghế nhúng chưa qua G3 chỉ nhận INTERNAL_SANITIZED; lớp cao hơn thì chặn (fail closed).
    const extra = (p.allowed_data_classes ?? []).filter((c) => c !== EMBEDDED_CLASS);
    // D-101/D-102 (AO-01): khóa ghế Codex trong máy công ty bằng cờ ORCHESTRA_LOCK_CODEX_SEAT=1 (giữ hồ sơ và đăng nhập).
    // D-102: AO-01 đã sửa và V-02 chạy lại đạt cho Codex, nên mặc định KHÔNG khóa; cờ giữ lại để khóa nhanh khi cần.
    if (p.provider === "openai" && env.ORCHESTRA_LOCK_CODEX_SEAT === "1") bad.push({ code: "CODEX_SANDBOX_AO01", message: "Tam khoa ghe Codex (ORCHESTRA_LOCK_CODEX_SEAT=1)." });
    if (extra.length) bad.push({ code: "EMBEDDED_CLASS", message: `Ghe nhung (chua qua G3) chi nhan ${EMBEDDED_CLASS}; ho so cho phep ${extra.join(", ")}.` });
    return bad;
  };
  // V16-s E3, E4 & B1-19: mở ghế agy mà GEMINI.md chưa đúng thì tạo trên đúng home của tài khoản đã xác minh rồi kiểm lại.
  const agyWarnings = async (p, distro, v, account = null) => (p.provider === "google" && v.warnings?.length ? wsl.ensureAgyRule(distro, account) : []);
  const guardFail = (prefix, bad) => { const h = new HttpError(409, `${prefix}: ${bad.map((x) => x.title ?? x.message).join(" ")}`); h.errors = bad.map((x) => ({ field: x.code, message: x.message })); return h; };
  // Tên tệp lạ chỉ nằm trong errors, không vào câu lỗi chính: giao diện dịch câu chính theo mã tìm thấy trong đó.
  const badChecks = (checks) => checks.filter((c) => !c.ok).map((c) => ({ code: "DISTRO_CONFIG", title: c.name, message: checkText(c) }));
  const stopAuth = (distro, tag, account) => {
    authTags.delete(tag);
    return wsl.owns(distro) ? stopLoginInWsl(wslRun, distro, tag, { account }) : "unknown";
  };
  const logins = new LoginManager({
    accountStore: accounts, local, onInvalidateCache: invalidateAccountCache, track, untrack,
    stopLogin: (distro, tag, account) => (wsl.owns(distro) ? stopLoginInWsl(wslRun, distro, tag, { account }) : "unknown"),
    ...(loginTimeoutMs ? { timeoutMs: loginTimeoutMs } : {}),
    ...(loginCloseWaitMs != null ? { closeWaitMs: loginCloseWaitMs } : {}),
  });
  const runOpenPrivate = openPrivate ?? ((url) => openPrivateBrowser(url, { env }));
  const runAccountCmd = async (distro, argv, timeoutMs = accountTimeoutMs, account = null, signal = undefined) => {
    const res = await runTrackedAuthCmd({
      run: wslRun, distro, argv, account, timeoutMs, signal,
      track: trackAuth, untrack: untrackAuth, stopLogin: stopAuth,
    });
    authTags.delete(res.tag);
    return res;
  };
  const readAccountStatus = async (distro, provider, account = null, { signal } = {}) =>
    parseLoginStatus(provider, await runAccountCmd(distro, LOGIN_COMMANDS[provider].status, accountTimeoutMs, account, signal));
  const checkBillingCfg = (distro, provider, account = null, signal = undefined) => (
    provider === "anthropic" || provider === "openai" || provider === "all"
      ? checkUserBillingConfig(wslRun, distro, { account, provider, signal })
      : Promise.resolve({ ok: true, reasons: [] })
  );
  const checkTurnBilling = async ({ distro, provider, account = null, signal, withSpawnLock }) => {
    if (provider !== "anthropic" && provider !== "openai") return { ok: true, reasons: [] };
    const cfg = await checkBillingCfg(distro, provider, account, signal);
    if (!cfg.ok) return { ok: false, code: "BILLING_CONFIG", reasons: cfg.reasons };
    const target = account ?? accounts.findLegacy(distro, provider);
    const epochBefore = target?.auth_epoch ?? null;
    const generation = legacyAuthGeneration(distro, provider);
    const noteStatus = (state) => {
      if ((!account || account.origin === "legacy_seat") && generation === legacyAuthGeneration(distro, provider)
          && (!target || accounts.get(target.account_id)?.auth_epoch === epochBefore)) {
        noteLegacyAuth(distro, provider, state);
      }
    };
    let status = await readAccountStatus(distro, provider, account, { signal })
      .catch(() => ({ state: "unknown", account: null, plan: null }));
    // B2-07: trạng thái "unknown" thì thử kiểm lại đúng một lần; vẫn unknown thì không mở lượt, không đánh dấu đăng xuất.
    if (status.state === "unknown" && !signal?.aborted) {
      status = await readAccountStatus(distro, provider, account, { signal })
        .catch(() => ({ state: "unknown", account: null, plan: null }));
    }
    const paidApi = isPaidApiStatus(status);
    if (paidApi || status.state === "out") {
      const invalidate = () => {
        noteStatus(paidApi ? "paid_api" : "out");
        if (target) invalidateIfEpochMatch({
          account: target, expectedEpoch: epochBefore, nextState: paidApi ? "reauth_pending" : "logged_out", paidApi,
        });
      };
      if (withSpawnLock) await withSpawnLock(invalidate);
      else invalidate();
    }
    if (paidApi) {
      return { ok: false, code: "PAID_API", reasons: ["PAID_API_LOGIN"] };
    }
    if (status.state === "out") {
      return target ? { ok: false, code: "AUTH_NOT_LOGGED_IN", reasons: ["AUTH_NOT_LOGGED_IN"] } : { ok: true, reasons: [] };
    }
    if (status.state === "in") noteStatus("in");
    if (status.state === "unknown") {
      return { ok: false, code: "AUTH_STATUS_UNKNOWN", reasons: ["AUTH_STATUS_UNKNOWN"], message: AUTH_UNKNOWN_MSG };
    }
    return { ok: true, reasons: [] };
  };
  // L3-01: chốt ở máy chủ trong khóa máy; đọc trạng thái theo đúng tài khoản khi chưa có confirm_replace === true.
  const ensureReplaceConfirmed = async ({ distro, provider, account = null, confirmReplace = false }) => {
    if (confirmReplace === true) return;
    const status = await readAccountStatus(distro, provider, account).catch(() => ({ state: "unknown", account: null, plan: null }));
    if (status.state !== "out") {
      const who = account?.origin === "ao_managed" ? `tai khoan ${account.label || account.account_id}` : "may";
      throw new HttpError(409, `LOGIN_WOULD_REPLACE: ${who} co the dang dang nhap tai khoan khac; can xac nhan thay the truoc khi mo lenh dang nhap`);
    }
  };
  const hasRunningWo = (distro) => woStarts.has(distro)
    || Boolean(autoRunner?.hasActiveDistro(distro))
    || wos.list().some((wo) => sameDistro(wo.distro, distro) && wo.status === "running");
  // A30: ném mã trước khi ghi bất cứ gì. Gọi ngay trước woStarts.add, không có await ở giữa.
  const admitMachine = (distro) => {
    const code = machineGate.check(distro);
    if (code) throw new HttpError(409, code);
  };
  const hasAnyRunningWork = () => woStarts.size > 0
    || Boolean(releases?.busy())
    || activeTurns.size > 0
    || activeTests.size > 0
    || Boolean(autoRunner?.hasActive())
    || autoRunPromises.size > 0
    || wos.list().some((wo) => wo.status === "running");
  const events = [];
  const seats = new SeatManager({ seatsRoot, seatdefsDir, guard, env, spawnImpl, onEvent: (e) => { events.push({ at: now().toISOString(), ...e }); if (e.type === "seat_opened") ledger.recordOpen(e.profile_id); emit({ type: "seat", ...e }); } });
  // R2-01: GET không tạo thư mục ghế; thư mục chỉ được cấp khi Owner bấm Mở.
  const withGuard = (p) => ({ ...p, guard: { ...guard(p), exe_confirmed: local.exe(p.profile_id) }, ...(["pty_cli", "acp"].includes(p.connection_type) ? { wsl_guard: wslSeatGuard(p), wsl_warnings: checkRecheck(p, now()).warnings } : {}) });
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const invalid = (e) => { if (e.errors) { const h = new HttpError(400, e.message); h.errors = e.errors; throw h; } throw new HttpError(400, e.message); };

  const dashCall = async (operation) => {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof HttpError) throw error;
      const code = error.code ?? error.message;
      if (code === "DASH_BODY") throw new HttpError(400, code);
      if (["DASH_PLUGIN", "DASH_BACKLOG_MISSING", "DASH_ACCOUNT_NOT_FOUND"].includes(code)) throw new HttpError(404, code);
      if (/^(DASH|KAIZEN)_[A-Z_]+$/.test(code)) throw new HttpError(409, code);
      throw error;
    }
  };
  const policyAppView = () => ({
    ...policies.app(), rev: policies.revOf(policies.app()), status: policies.status, default_base_rules: BASE_RULES.flatMap(({ items }) => items.map(({ t }) => t)),
  });
  const policyProjectView = (distro, project) => {
    const values = policies.project(distro, project), scope = distro.toLowerCase() + "/" + project;
    const shared = policies.sharedWith(distro, project);
    const conflicts = [...policyConflicts(values), ...(shared.length ? [{ keys: [], message:
      `Máy công ty ${shared.join(", ")} có dự án cùng tên với luật khác. AO áp mức chặt hơn cho cả hai.` }] : [])];
    return { distro, project, values, rev: policies.revOf(values), status: policies.status, vendors: POLICY_VENDORS, conflicts, presets: POLICY_PRESETS,
      settings: Object.entries(PROJECT_POLICY).map(([key, { type, group, label, note, options, min, max, unit, hint, only }]) => ({
        key, type, group, label, note, ...(hint ? { hint } : {}), ...(only ? { only } : {}), ...(options ? { options } : {}), ...(type === "number" ? { min, max, unit } : {}),
        ...(Object.hasOwn(RISKY_VALUES, key) ? { risky: RISKY_VALUES[key] } : {}) })),
      history: policies.history().filter((h) => h.scope === scope).slice(0, 20) };
  };
  const policyWrite = (operation) => {
    if (closing) throw new HttpError(409, "Ứng dụng đang đóng, không thể đổi cài đặt lúc này.");
    // Kể cả lúc đang ghép: mức người rà vừa kiểm ở cổng ghép không được đổi giữa chừng.
    if (hasAnyRunningWork() || wos.hasBusy()) throw new HttpError(409, "Đang có việc chạy. Hãy chờ chạy xong hoặc bấm Dừng rồi đổi luật.");
    try { return operation(); } catch (error) {
      const [, status, text] = [
        ["POLICY_BODY", 400, "Giá trị cài đặt không hợp lệ. Tên thư mục chỉ gồm chữ, số, dấu chấm, gạch ngang; ổ đĩa là một chữ cái; trang web ghi dạng registry.npmjs.org; máy chủ MCP ghi đủ tên, địa chỉ https và vai."],
        ["POLICY_BASE_RULES_LONG", 400, "Luật chung quá dài. Hãy rút gọn bớt."],
        ["DASH_SECRET", 400, "Nội dung có chuỗi giống mật khẩu, khóa hoặc đường dẫn riêng tư. Hãy bỏ chuỗi đó."],
        ["POLICY_CONFIRM", 409, "Mức này rủi ro cao. Hãy gõ lại đúng tên dự án để xác nhận."],
        ["POLICY_STALE", 409, "Cài đặt vừa được đổi ở cửa sổ khác. Bấm Lấy bản mới, xem lại rồi lưu."],
        ["POLICY_FILE", 409, "Tệp cài đặt luật đang hỏng nên chưa lưu được."],
      ].find(([code]) => code === error.code) ?? [null, 409, "Không ghi được tệp cài đặt luật."];
      throw new HttpError(status, text);
    }
  };
  const bodyKeys = (body, keys, code) => {
    if (!body || typeof body !== "object" || Array.isArray(body)
        || Object.keys(body).some((key) => !keys.includes(key))) throw new HttpError(400, code);
  };
  // Chữ Owner gõ sắp đi tới AI hoặc được lưu: nhắc tới mật khẩu thì Owner phải xác nhận đúng lần gửi đó. Bộ lọc chặn cứng vẫn chạy riêng.
  const askAgain = (body, texts, project) => {
    if (body.confirmed !== true && projectPolicy(project).secret_ask === "ask" && mentionsSecret(texts)) throw new HttpError(409, "SECRET_ASK");
  };
  const lessonDistro = (distro) => {
    if (typeof distro !== "string" || !NAME_RE.test(distro)) throw new HttpError(400, "KAIZEN_DISTRO");
    if (!wsl.owns(distro)) throw new HttpError(404, "KAIZEN_DISTRO");
    return distro;
  };

  // Chuẩn bị mọi chốt trước khi mở lượt WO (dùng chung cho startWo và startRecoverWo).
  const prepareWoRun = async (distro, current, {
    skipIdentity = false, distroIdentity: presetIdentity, reaudit = false, planRole, planReviewVendors,
  } = {}) => {
    const billing = checkEnv(env);
    if (billing.length) throw guardFail("WO_BILLING", billing);
    const verified = await wsl.verify(distro);
    const nonCodexOk = verified.non_codex_ok ?? verified.ok;
    const codexOk = verified.codex_ok ?? verified.ok;
    noteVerified(distro, verified);
    if (!nonCodexOk) throw guardFail("WO_DISTRO_CONFIG", badChecks(verified.checks));
    const codexWhy = codexOk ? null : codexV06Reason(verified);
    const unavailable = codexWhy ? ["openai"] : [];
    const unavailableReasons = codexWhy ? { openai: codexWhy } : {};
    const unavailableCodes = codexWhy ? { openai: ["CODEX_V06"] } : {};
    for (const v of policies.distroBlocked(distro)) {
      if (!unavailable.includes(v)) unavailable.push(v);
      unavailableReasons[v] = bizReason(distro);
      unavailableCodes[v] = ["BIZ_VENDOR"];
    }
    if (closing) throw new HttpError(409, "WO_STOPPED");
    const distroIdentity = skipIdentity ? presetIdentity : await requireWoIdentity(current);
    if (!skipIdentity) await requireGitTrust(distro, current.project);
    // A20-03 & B1-01/B1-04/B1-15/A3-07: loại tài khoản gốc bị chốt hoặc chưa xác nhận $0 vào unavailable để bộ chọn xét hãng đủ điều kiện; chỉ lỗi khi hết cặp.
    const projAccts = dash.projectAccounts(distro, current.project);
    const globalRoles = dash.roles({ forRun: true, project: current.project }).roles;
    const resting = restingVendors(globalRoles);
    if (planRole === "pl") {
      const account = projAccts?.pl ? requireAccountReady(projAccts.pl, { distro, role: "pl" })
        : requireLegacyReady(distro, dash.pl().provider, { role: "pl" });
      if (!account || restingNow().includes(account.provider) || unavailable.includes(account.provider)) {
        throw new HttpError(409, "PLAN_SEAT_UNAVAILABLE");
      }
      return { distroIdentity, projAccts, account, globalRoles };
    }
    const boundManagedProvs = new Set(
      [...(projAccts?.coder ?? []), ...(projAccts?.auditor ?? []), ...(projAccts?.backup ?? [])]
        .filter(Boolean).map((id) => accounts.get(id)).filter((a) => a?.origin === "ao_managed").map((a) => a.provider),
    );
    const guardErrors = [];
    const onlyAttestationBlocked = (guard) =>
      isAttestationBlocked(guard) && guard.reasons.every((reason) => ATTEST_REASON_CODES.has(reason.code));
    const noteUnavailable = (v, reason, codes = []) => {
      if (!unavailable.includes(v)) {
        unavailable.push(v);
        unavailableReasons[v] = reason;
        const cleanCodes = [...new Set((Array.isArray(codes) ? codes : []).filter((c) => typeof c === "string" && EXCLUDED_CODE_RE.test(c)))];
        if (cleanCodes.length) unavailableCodes[v] = cleanCodes;
      }
    };
    const legacyBlockError = (v) => {
      const leg = accounts.findLegacy(distro, v);
      const target = { distro, provider: v, account: leg ?? null, ...(leg ? { accountId: leg.account_id } : {}) };
      if (logins.isTargetBusy(target)) {
        const live = logins.isTargetLive(target);
        return {
          err: new HttpError(409, live
            ? "LOGIN_IN_PROGRESS: dang co luot dang nhap tai khoan nay; huy hoac cho xong truoc"
            : "LOGIN_STOP_PENDING: lenh dang nhap truoc chua dung han trong may cong ty"),
          why: "Tài khoản gốc đang đăng nhập hoặc đang dọn.",
          codes: [live ? "LOGIN_IN_PROGRESS" : "LOGIN_STOP_PENDING"],
        };
      }
      const g = checkAccount(leg, { distro, provider: v });
      if (!g.ok) {
        const rev = !leg ? legacyRevokedEntry(distro, v) : null;
        const attestBlocked = onlyAttestationBlocked(g)
          && !providerNeedsLogin(distro, v)
          && (!leg || (leg.enabled === true && leg.kill_switch === false && !accountNeedsLogin(leg)));
        const why = g.reasons.some((r) => r.code === "LEGACY_REAUTH_REQUIRED")
          ? (rev?.reason === "unlinked" ? unattestedAccountReason(v, distro) : LEGACY_REAUTH_MSG)
          : attestBlocked
            ? unattestedAccountReason(v, distro)
            : g.reasons.map((x) => x.title ?? x.message).join(" ") || unattestedAccountReason(v, distro);
        const codes = [...new Set(g.reasons.map((x) => x.code).filter(Boolean))];
        const errReasons = attestBlocked && !g.reasons.some((r) => r.code === "LEGACY_REAUTH_REQUIRED")
          ? [{ code: g.reasons[0]?.code ?? "OWNER_ATTEST_MISSING", message: why }, ...g.reasons.slice(1)]
          : g.reasons;
        return { err: guardFail("ACCOUNT_GUARD", errReasons), why, codes, attestBlocked, account: leg ?? null };
      }
      return null;
    };
    const legacyBlocks = new Map();
    for (const v of VENDORS) {
      const blk = legacyBlockError(v);
      if (blk) {
        legacyBlocks.set(v, blk);
        if (!boundManagedProvs.has(v)) noteUnavailable(v, blk.why, blk.codes);
      }
    }
    const evalExplicit = (id) => {
      try {
        const acct = requireAccountReady(id, { distro });
        if (resting.includes(acct.provider) || unavailable.includes(acct.provider)) return { ok: false, provider: acct.provider };
        return { ok: true, provider: acct.provider, account: acct };
      } catch (err) {
        const acct = accounts.get(id) ?? null;
        const needsAttest = Boolean(
          acct && sameDistro(acct.distro, distro) && !resting.includes(acct.provider)
          && !(codexWhy && acct.provider === "openai")
          && (!unavailable.includes(acct.provider) || legacyBlocks.get(acct.provider)?.account?.account_id === id)
          && !accountNeedsLogin(acct)
          && !logins.isTargetBusy({ distro: acct.distro, provider: acct.provider, account: acct, accountId: acct.account_id })
          && onlyAttestationBlocked(checkAccount(acct)),
        );
        return { ok: false, provider: acct?.provider ?? null, account: acct, err, needsAttest };
      }
    };
    const evalDefault = (v) => {
      if (!v || resting.includes(v)) return { ok: false, provider: v ?? null };
      if (legacyBlocks.has(v)) {
        const blk = legacyBlocks.get(v);
        return {
          ok: false, provider: v, account: blk.account ?? null, err: blk.err,
          needsAttest: Boolean(blk.attestBlocked && !(codexWhy && v === "openai")),
        };
      }
      if (unavailable.includes(v)) return { ok: false, provider: v };
      return { ok: true, provider: v, account: accounts.findLegacy(distro, v) ?? null };
    };
    const collectRoleCandidates = (role) => {
      const bound = projAccts?.[role] ?? [];
      const backup = projAccts?.backup ?? [];
      const raw = bound.length
        ? [...bound, ...backup].map((id) => ({ kind: "explicit", id }))
        : [
          ...(globalRoles[role] ?? []).map((v) => ({ kind: "default", v })),
          ...backup.map((id) => ({ kind: "explicit", id })),
          ...[...(globalRoles.backup ?? []), ...VENDORS].map((v) => ({ kind: "default", v })),
        ];
      const seen = new Set();
      const eligible = [];
      const blocked = [];
      for (const item of raw) {
        const res = item.kind === "explicit" ? evalExplicit(item.id) : evalDefault(item.v);
        if (res.provider) {
          if (seen.has(res.provider)) continue;
          seen.add(res.provider);
        }
        if (res.ok) eligible.push(res);
        else if (res.err) {
          guardErrors.push(res.err);
          blocked.push(res);
        }
      }
      return { eligible, blocked };
    };
    if (planRole === "k7") {
      const { eligible } = collectRoleCandidates("auditor");
      const account = eligible.find(({ account, provider, channel }) => channel !== "api" && account
        && account.origin !== "ao_managed" && !account.isManaged && !account.linux_user?.startsWith("ao-a-")
        && planReviewVendors.includes(provider) && !restingNow().includes(provider))?.account;
      if (!account) throw new HttpError(409, "PLAN_SEAT_UNAVAILABLE");
      return { distroIdentity, projAccts, account, globalRoles };
    }
    const seatV = (p, m) => (p === "google" && !a24On && !m ? ["google"] : vendorsOf(p, m));
    const effCoderModels = dash.effectiveModels({ kind: current.kind, role: "coder" });
    // A28: hãng API được bật viết cũng là ứng viên người viết.
    let apiCoderCands = planRole ? [] : wos.apiWriterVendors(current, distro)
      .map((provider) => ({ ok: true, provider, account: null, channel: "api" }));
    const { eligible: availableCoders, blocked: coderBlocked } = collectRoleCandidates("coder");
    let coderCands = availableCoders;
    if (current.wo_type === "acceptance_test") {
      const writer = wos.acceptanceWriter(current, distroIdentity);
      coderCands = availableCoders.filter(({ provider }) => provider !== writer
        && !seatV(provider, effCoderModels?.[provider]?.model).includes(writer));
      apiCoderCands = apiCoderCands.filter(({ provider }) => provider !== writer);
      if (!coderCands.length && !apiCoderCands.length) throw new HttpError(409, "A26_ACCEPTANCE_VENDOR");
    }
    if (planRole === "coder") {
      // Hãng đứng đầu chưa chứng minh khóa được tìm web hoặc là tài khoản AO quản lý thì dùng người viết kế tiếp, không bắt người dùng đổi vai.
      const seats = coderCands.filter((c) => c.account);
      if (!seats.length) throw new HttpError(409, "PLAN_SEAT_UNAVAILABLE");
      const plain = seats.filter((c) => c.account.origin !== "ao_managed");
      if (!plain.length) throw new HttpError(409, "PLAN_WO_MANAGED_UNSUPPORTED");
      let account = unprovenOk(current.project) ? plain[0].account : null;
      for (const c of account ? [] : plain) {
        try { assertWebLockProven(c.provider, await planCliVersion(distro, c.account)); account = c.account; break; } catch { /* bản CLI này chưa có hồ sơ: xét người viết kế tiếp */ }
      }
      if (!account) throw new HttpError(409, "PLAN_WO_VENDOR_UNPROVEN");
      return { distroIdentity, projAccts, account, globalRoles };
    }
    const { eligible: auditorCands, blocked: auditorBlocked } = collectRoleCandidates("auditor");
    const liveApiAuditors = () => {
      const projApiCfg = dash.projectApi(distro, current.project);
      if (!projApiCfg || !API_KEY_ALLOWED_PROVIDERS.some((p) => !resting.includes(p) && projApiCfg.routes?.[p] === true)) return [];
      const projMeta = projects.get(distro, current.project);
      if (projMeta?.no_api === true || projMeta?.api_forbidden === true) return [];
      if (projMeta !== null && !PROJECT_DATA_CLASSES.includes(projMeta.data_class)) return [];
      const savedPolicy = dash.apiPolicy();
      const { keys, budget } = ensureApiReview();
      return API_KEY_ALLOWED_PROVIDERS.filter((p) => {
        if (resting.includes(p) || projApiCfg.routes?.[p] !== true) return false;
        if (savedPolicy[p] !== true || projApiCfg.policy_verified?.[p] === false) return false;
        const fp = keys.fingerprint(p);
        if (!fp || !keys.has(p)) return false;
        let st = null;
        try { st = budget.status(p, { keyFingerprint: fp }); } catch { return false; }
        return Boolean(
          st?.enabled && !st.kill_switch && !st.exhausted
          && st.period?.ok && st.billing_confirm?.ok && st.org_verify?.ok && st.pricing?.ok
          && st.available_usd > 0 && st.daily_used_usd < st.daily_cap_usd,
        );
      }).map((provider) => ({ ok: true, provider, account: null, channel: "api" }));
    };
    const apiAuditorCands = liveApiAuditors();
    const allAuditorCands = [...auditorCands, ...apiAuditorCands];
    const effAuditorModels = dash.effectiveModels({ kind: current.kind, role: "auditor" });
    const audVOf = (a) => (a.channel === "api" ? vendorsOf(a.provider, "") : seatV(a.provider, effAuditorModels?.[a.provider]?.model ?? ""));
    const resumeAuthorRun = (reaudit || (current?.status === "wait" && current?.resume) || canRestartAudit(current))
      ? current.runs?.findLast?.((r) => r.role === "coder") ?? null
      : null;
    const resumeAuthor = resumeAuthorRun?.provider ?? null;
    const resumeAuthorVendors = resumeAuthorRun
      ? (!a24On && resumeAuthorRun.provider === "google" && !(resumeAuthorRun.model ?? "")
        ? (Array.isArray(resumeAuthorRun.vendors) && resumeAuthorRun.vendors.length ? resumeAuthorRun.vendors : ["google"])
        : vendorsOfRun(resumeAuthorRun))
      : [];
    const rawResumeDiff = Array.isArray(current?.diff_coders) ? current.diff_coders.filter((v) => VENDORS.includes(v)) : [];
    const resumeDiffCoders = new Set([
      ...(a24On ? expandLegacyCoders(rawResumeDiff, { vendorRule: current?.vendor_rule }) : rawResumeDiff),
      ...resumeAuthorVendors,
    ]);
    // A29 C2: cùng một câu hỏi với bộ chọn người rà; mức "không rà" thì chỉ cần người viết.
    const reviewRule = reviewerRule(current.project);
    const apiModelsNow = { ...dash.apiModels(), ...(dash.projectApi(distro, current.project)?.models ?? {}) };
    const audModelOf = (a) => (a.channel === "api" ? apiModelsNow[a.provider] : effAuditorModels?.[a.provider]?.model) ?? "";
    const canAudit = (a) => {
      const v = audVOf(a);
      return v.length === 1 && !reviewerConflict(reviewRule, { vendor: v[0], model: audModelOf(a), writers: [...resumeDiffCoders], seats: writerSeats(current) });
    };
    const canPair = (c, a) => {
      if (!c?.provider || !a?.provider) return false;
      const cv = c.channel === "api" ? vendorsOf(c.provider, "") : seatV(c.provider, effCoderModels?.[c.provider]?.model ?? "");
      const av = audVOf(a);
      const model = c.channel === "api" ? apiWriterModel(c.provider, current.kind)?.model : effCoderModels?.[c.provider]?.model;
      return av.length === 1 && !reviewerConflict(reviewRule, { vendor: av[0], model: audModelOf(a), writers: cv, seats: [{ vendors: cv, model }] });
    };
    const validPair = reviewRule === "none" && (resumeAuthor || coderCands.length || apiCoderCands.length)
      ? { coder: resumeAuthor ? null : coderCands[0] ?? apiCoderCands[0], auditor: null }
      : resumeAuthor
      ? (() => {
        const aud = auditorCands.find(canAudit) ?? apiAuditorCands.find(canAudit);
        return aud ? { coder: null, auditor: aud } : null;
      })()
      : (() => {
        for (const c of [...coderCands, ...apiCoderCands]) {
          const aud = allAuditorCands.find((a) => canPair(c, a));
          if (aud) return { coder: c, auditor: aud };
        }
        return null;
      })();
    if (!validPair && guardErrors.length) {
      const verifiedAttestCandidates = new Map();
      const attestCandidates = async (blocked) => {
        const eligible = [];
        for (const candidate of blocked) {
          if (!candidate.needsAttest) continue;
          const acct = candidate.account;
          const id = acct?.account_id ?? null;
          if (!verifiedAttestCandidates.has(id)) {
            const verified = acct
              ? verifyAccountIdentity({ account: acct, wsl, run: wslRun })
                .then(async () => acct.origin !== "ao_managed" || (await verifyAccountOk(distro, acct)).ok)
              : verifyLegacySeat({ distro, wsl, run: wslRun }).then(() => true);
            verifiedAttestCandidates.set(id, await verified.catch(() => false));
          }
          if (verifiedAttestCandidates.get(id)) eligible.push(candidate);
        }
        return eligible;
      };
      const attestAuditors = await attestCandidates(auditorBlocked);
      const attestCoders = resumeAuthor ? [] : await attestCandidates(coderBlocked);
      // C1202-02 & C1202-202: dùng cùng phép kiểm cặp canPair để xét ứng viên thiếu xác nhận $0 ở cả hai vai
      // (kể cả khi đã có người viết nhưng trùng hãng với người rà duy nhất, và một người viết khác thiếu xác nhận sẽ lập được cặp).
      const findAttestBlocker = () => {
        if (resumeAuthor) {
          return attestAuditors.find(canAudit) ?? null;
        }
        if (reviewRule === "none") return attestCoders[0] ?? null;
        for (const c of coderCands) {
          const aud = attestAuditors.find((a) => canPair(c, a));
          if (aud) return aud;
        }
        for (const a of allAuditorCands) {
          const cod = attestCoders.find((c) => canPair(c, a));
          if (cod) return cod;
        }
        return attestCoders.find((c) => attestAuditors.some((a) => canPair(c, a))) ?? null;
      };
      const attestBlocker = findAttestBlocker();
      if (attestBlocker) {
        const stopAccount = {
          ...(attestBlocker.account?.account_id ? { account_id: attestBlocker.account.account_id } : {}),
          provider: attestBlocker.provider,
          distro,
        };
        const why = unattestedAccountReason(attestBlocker.provider, distro);
        const err = new HttpError(409, `ACCOUNT_GUARD: ${why}`, {
          blocked_reason: "needs_attest",
          status: "wait",
          reason: "needs_attest",
          reason_text: why,
          stop_account: stopAccount,
        });
        err.blocked_reason = "needs_attest";
        err.errors = attestBlocker.err?.errors ?? [{ field: "OWNER_ATTEST_MISSING", message: why }];
        err.attestWait = { stopAccount, unavailable, unavailableReasons, unavailableCodes };
        throw err;
      }
      throw guardErrors[0];
    }
    const verifiedEpochs = {};
    const verifiedIds = new Set();
    for (const acct of [validPair?.coder?.account, validPair?.auditor?.account].filter(Boolean)) {
      if (verifiedIds.has(acct.account_id)) continue;
      verifiedIds.add(acct.account_id);
      await verifyAccountIdentity({ account: acct, wsl, run: wslRun });
      if (acct.origin === "ao_managed") {
        const { v, ok } = await verifyAccountOk(distro, acct);
        if (!ok) throw guardFail("WO_DISTRO_CONFIG", badChecks(v.checks));
      }
      verifiedEpochs[acct.account_id] = acct.auth_epoch;
    }
    const secondaryIds = [
      ...new Set([
        ...(projAccts?.coder ?? []), ...(projAccts?.auditor ?? []), ...(projAccts?.backup ?? []),
        ...coderCands.map((c) => c.account?.account_id), ...auditorCands.map((a) => a.account?.account_id),
      ].filter(Boolean)),
    ].filter((id) => !verifiedIds.has(id));
    for (const id of secondaryIds) {
      const acct = accounts.get(id);
      if (acct && checkAccount(acct).ok) {
        if (acct.origin === "ao_managed") {
          await verifyAccountIdentity({ account: acct, wsl, run: wslRun });
          if (!(await verifyAccountOk(distro, acct)).ok) {
            unavailable.push(acct.provider);
            if (!unavailableCodes[acct.provider]) unavailableCodes[acct.provider] = ["DISTRO_CONFIG"];
          }
        }
        verifiedEpochs[acct.account_id] = acct.auth_epoch;
      }
    }
    for (const id of [projAccts?.pl, ...accounts.list({ distro, origin: "legacy_seat" }).map((a) => a.account_id)].filter(Boolean)) {
      if (verifiedEpochs[id] !== undefined) continue;
      const acct = accounts.get(id);
      if (acct && checkAccount(acct).ok) verifiedEpochs[acct.account_id] = acct.auth_epoch;
    }
    // B2-02: đối chiếu lại bản gán, epoch và trạng thái bật sau các bước kiểm bất đồng bộ ở trên.
    if (JSON.stringify(projAccts ?? null) !== JSON.stringify(dash.projectAccounts(distro, current.project) ?? null)) {
      throw new HttpError(409, "WO_ACCOUNT_REVOKED: ban gan du an vua doi");
    }
    for (const [aid, ep] of Object.entries(verifiedEpochs)) {
      const cur = accounts.get(aid);
      if (!cur || cur.auth_epoch !== ep || !checkAccount(cur).ok) {
        throw new HttpError(409, cur?.enabled === false
          ? `WO_ACCOUNT_DISABLED: tai khoan ${aid} da bi tat`
          : `WO_ACCOUNT_REVOKED: tai khoan ${aid} vua doi phien hoac trang thai`);
      }
    }
    return { distroIdentity, codexWhy, unavailable, unavailableReasons, unavailableCodes, projAccts, verifiedEpochs };
  };

  const planProject = (id, { requireIntake = true } = {}) => {
    try {
      const entry = registeredOverview(id);
      if (!entry) throw new HttpError(404, "PLAN_PROJECT_NOT_FOUND");
      const data = projectData(entry);
      if (!data) throw new HttpError(409, "PROJECT_UNAVAILABLE");
      if (requireIntake && !data.store.intake()) throw new HttpError(409, "PLAN_NEED_K1");
      return { entry, ...data };
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(409, "PROJECT_UNAVAILABLE");
    }
  };
  const planCliVersion = async (distro, account) => {
    if (account.origin === "ao_managed") return readAutoCliVersionForAccount(distro, account);
    const status = await wsl.cliStatus(distro).catch(() => null);
    const bin = wslDefs.clis[account.provider]?.bin;
    const cli = status?.clis?.find((item) => item.bin === bin && item.ok !== false);
    return cli?.installed ?? null;
  };
  const reviewOptions = ({ entry, identity, store, distro }) => ({
    wos, store, dataDir, distro, project: entry.name, project_id: entry.name, distro_identity: identity.distro_identity,
    repo: entry.git_trust?.hash, baselineAcl: planBaselineAcl,
  });
  const planError = (error) => {
    if (error instanceof HttpError) return error;
    const code = error.code ?? error.message;
    return new HttpError(409, /^(?:PLAN_|A26_)[A-Z0-9_]+$/.test(code) ? code : "PLAN_RUN_FAILED");
  };
  const quarantineAcl = planBaselineAcl ? { aclCheck: planBaselineAcl } : {};
  const planQuota = new Map(); // tài khoản vừa báo hết hạn mức khi lập kế hoạch -> giờ được thử lại
  const quarantineBusy = new Set();
  const quarantineCall = async (id, operation) => {
    if (planGate !== false && !planFlagOn) throw new HttpError(409, "A26_OFF");
    planProject(id, { requireIntake: false });
    try { return await operation(); } catch (error) {
      if (error instanceof HttpError) throw error;
      if (error instanceof QuarantineError) throw new HttpError(error.status, error.code);
      throw new HttpError(409, "QUARANTINE_STORE");
    }
  };
  const withPlanLock = async (id, operation) => {
    const { distro } = planProject(id);
    await recovery;
    return lock.run(distro, async () => {
      try {
        const data = planProject(id);
        if (data.distro !== distro || closing) throw new HttpError(409, "PROJECT_UNAVAILABLE");
        return await operation(reviewOptions(data));
      } catch (error) { throw planError(error); }
    });
  };
  // Biên nhận Thiết kế ra giao diện chỉ gồm các trường đã chọn; bản chụp hỏng thì chỉ phần này trống.
  const designView = (row) => !row ? null : { digest: row.digest, version: row.version, phase: row.phase,
    packet_sha256s: row.packet_sha256s, at: row.at };
  const activeDesign = (options, active) => {
    if (!active) return null;
    try {
      return designView(options.store.designReceipt(active.digest, approvalSnapshot(options, active.digest).manifest.phase));
    } catch { return null; }
  };
  // Chỉ trả các trường đã chọn của trạng thái K7/K8 ra giao diện.
  const reviewView = ({ draft, reports, open_findings, gate, single_vendor, approval }, options) => ({
    draft, gate, single_vendor,
    design: activeDesign(options, approval.active),
    reports: reports.map(({ digest, packet_sha256, vendor, verdict, findings, resolved, at, focus }) =>
      ({ digest, packet_sha256, vendor, verdict, findings, resolved, at, ...(focus ? { focus } : {}) })),
    open_findings: open_findings.map(({ finding_id, severity, category, scope_conflict, text }) =>
      ({ finding_id, severity, category, scope_conflict, text })),
    approval: { active: approval.active && { digest: approval.active.digest, version: approval.active.version,
      approved_at: approval.active.approved_at }, version_next: approval.version_next },
  });
  const approvalPhrase = (action, id, version) =>
    (action === "approve" ? "duyệt kế hoạch " : "duyệt đổi kế hoạch ") + id + " v" + version;
  const approvalSession = (req) => {
    const sessionHeader = req?.headers?.[TOKEN_HEADER];
    if (typeof sessionHeader !== "string" || !sessionHeader) throw new HttpError(401, "Thieu hoac sai token phien");
    return sha256Hex(sessionHeader);
  };
  // Biên nhận ghi đúng ai chốt: người dùng, hay AO theo giấy ủy quyền nào.
  const pilotOwners = new Map();
  const pilotLabel = (id) => "AO theo giấy ủy quyền " + id.slice(0, 10);
  const approvalOwner = (session) => pilotOwners.get(session) ?? identity.user + "@" + identity.machine;
  const legacyCards = new Map();
  const legacyPhrase = (project) => "dùng luồng cũ cho " + project;
  const legacyProjects = () => local.planLegacySnapshot()?.projects ?? [];
  const legacyCard = ({ body, req }) => {
    bodyKeys(body, ["distro", "project"], "PLAN_LEGACY_BODY");
    const { distro, project } = body;
    if (typeof distro !== "string" || typeof project !== "string") throw new HttpError(400, "PLAN_LEGACY_BODY");
    if (!legacyProjects().some((p) => sameDistro(p.distro, distro) && p.name === project)) {
      throw new HttpError(409, "PLAN_LEGACY_NOT_IN_SNAPSHOT");
    }
    if (local.planLegacy(distro, project)) throw new HttpError(409, "PLAN_LEGACY_DONE");
    const session_sha256 = approvalSession(req);
    const time = now().getTime(), expires = time + 600_000;
    for (const [key, card] of legacyCards) if (card.expires <= time) legacyCards.delete(key);
    if (legacyCards.size >= 20) legacyCards.delete(legacyCards.keys().next().value);
    const nonce = randomBytes(32).toString("base64url");
    legacyCards.set(nonce, { distro, project, session_sha256, owner: approvalOwner(), expires });
    return { phrase: legacyPhrase(project), nonce, expires_at: new Date(expires).toISOString(),
      warning: "Dự án sẽ chạy tay theo luật cũ, không có phiếu tự động và không thể quay lại." };
  };
  const confirmLegacy = ({ body, req }) => {
    try {
      const card = legacyCards.get(body?.nonce);
      legacyCards.delete(body?.nonce);
      bodyKeys(body, ["distro", "project", "nonce", "confirm"], "PLAN_LEGACY_BODY");
      const { distro, project, confirm } = body;
      const at = now();
      if (!card || card.expires <= at.getTime() || card.session_sha256 !== approvalSession(req)
          || card.owner !== approvalOwner() || card.distro !== distro || card.project !== project
          || typeof confirm !== "string" || confirm.normalize("NFC") !== legacyPhrase(project)) throw new Error("PLAN_LEGACY");
      const confirmed_at = at.toISOString();
      local.setPlanLegacy(distro, project, { confirmed_at, machine: identity.machine, user: identity.user });
      return { legacy: { distro, project, confirmed_at } };
    } catch { throw new HttpError(409, "PLAN_LEGACY"); }
  };
  const ownerBindings = ({ repo, distro_identity }, session_sha256) => ({
    repo, distro_identity, session_sha256, owner: approvalOwner(session_sha256), now: now(),
  });
  const approvalBindings = (options, state, action, session) => ({
    action, old_digest: state.approval.active?.digest ?? null, new_digest: state.draft.digest,
    version: state.approval.version_next, ...ownerBindings(options, session),
  });
  const requireK8 = ({ gate }) => {
    if (!gate.ok) throw new HttpError(409, "PLAN_K8_LOCKED", { reasons: gate.reasons });
  };
  const validApprovalAction = (action, { approval: { active }, draft }) =>
    action === "approve" ? active === null : active !== null && active.digest !== draft?.digest;
  const approvalSnapshot = ({ project_id, repo, distro_identity }, digest) => {
    const snapshot = readBaseline(dataDir, project_id, digest, { aclCheck: planBaselineAcl });
    if (snapshot.manifest.repo !== repo || snapshot.manifest.distro_identity !== distro_identity) {
      throw new HttpError(409, "PLAN_BASELINE_CONFLICT");
    }
    return snapshot;
  };
  const planGateFor = (wo, action, mainHead) => {
    if (planGate === false) return { ok: true };
    // A29 C3: dự án không cần kế hoạch thì việc giao thẳng đi luôn; việc đã thuộc kế hoạch vẫn qua đủ chốt của kế hoạch đó.
    if (wo.wo_type !== "plan" && !wo.plan && projectPolicy(wo.project).need_plan === "off") return { ok: true };
    const legacy = local.planLegacy(wo.distro, wo.project) ? "confirmed" : "none";
    let project = null, active = null, manifest = null, design = null, red = null, green = null;
    const candidateHead = woMergeHead(wo);
    if (wo.wo_type !== "plan" && legacy === "none" && planFlagOn) {
      let entry;
      try {
        entry = registeredOverview(wo.project);
        if (entry && sameDistro(entry.distro, wo.distro)) project = projectData(entry);
      } catch { project = null; }
      if (project && action !== "create") {
        try {
          active = project.store.planApproval().active;
          if (active) {
            manifest = approvalSnapshot(reviewOptions({ ...project, entry }), active.digest).manifest;
            const phase = wo.plan?.phase;
            const { store } = project;
            design = store.designReceipt(active.digest, phase);
            const pin = store.acceptancePin(active.digest, phase);
            if (pin) {
              red = store.redReceipt(active.digest, phase, pin.tests_sha256);
              if (red?.manifest_sha256 !== pin.manifest_sha256) red = null;
              const acceptance = wo.wo_type === "acceptance_test";
              if (action === "merge" && (!acceptance || candidateHead === pin.head)) {
                green = store.greenReceipt(active.digest, phase, wo.wo_id, acceptance ? mainHead : candidateHead, pin.tests_sha256);
              }
            }
          }
        } catch { throw new HttpError(409, "PLAN_BASELINE_CONFLICT"); }
      }
    }
    const result = planWoGate({ wo, action, flagOn: planFlagOn, legacy, project, active, manifest, design,
      red, green, candidateHead, mainHead, needAccept: projectPolicy(wo.project).plan_accept === "required" });
    if (!result.ok) throw new HttpError(409, result.code);
    return action === "auto" ? { digest: active.digest, manifest } : { ...result, green };
  };
  const recheckPlanWo = (wo, action, current, mainHead) => {
    if (planGate === false) return;
    current ??= mustWo(wo.wo_id);
    const { green } = planGateFor(current, action, mainHead);
    if (current.wo_type === "plan" || current.wo_id !== wo.wo_id || current.project !== wo.project
        || !sameDistro(current.distro, wo.distro)) throw new HttpError(409, "A26_WO_NOT_IN_PLAN");
    return green;
  };
  const withWoEditLock = (wo, action, edit) => {
    const update = () => {
      try { return woView(edit()); } catch (error) { throw woError(error); }
    };
    if (planGate === false) return update();
    return lock.run(wo.distro, () => {
      recheckPlanWo(wo, action);
      if (autoRunner?.isWoLocked(wo.wo_id)) throw new HttpError(409, "WO_AUTO_LOCKED");
      if (closing || woStarts.has(wo.distro)) throw new HttpError(409, "WO_BUSY");
      return update();
    });
  };
  const checkTicketBaseline = (ticket) => {
    if (planGate === false || !ticket.plan) return;
    let options, active;
    try {
      options = reviewOptions(planProject(ticket.project, { requireIntake: false }));
      active = options.store.planApproval().active;
    } catch { throw new HttpError(409, "PLAN_BASELINE_CONFLICT"); }
    if (ticket.plan.digest !== active?.digest || !sameDistro(options.distro, ticket.distro)) {
      autoRunner.revokePlan(ticket);
      throw new HttpError(409, "A26_BASELINE_CHANGED");
    }
    return options;
  };
  const exceeded = (field) => { throw new HttpError(409, "A26_PREAPPROVAL_EXCEEDED", { field }); };
  const checkPlanTicket = (ticket) => {
    if (planGate === false) return;
    checkTicketBaseline(ticket);
    let baseline;
    const tasks = [];
    for (const { wo_id } of ticket.wos) {
      const wo = wos.get(wo_id);
      if (!wo || wo.project !== ticket.project || !sameDistro(wo.distro, ticket.distro)) {
        throw new HttpError(409, "AUTO_TICKET");
      }
      const gate = planGateFor(wo, "auto");
      if (gate.manifest) baseline = gate;
      if (wo.wo_id !== wo_id) throw new HttpError(409, "A26_WO_NOT_IN_PLAN");
      if (woTypeOf(wo) === "plan") throw new HttpError(409, "PLAN_WO_USE_PLAN_ROUTE");
      tasks.push(wo);
    }
    if (!baseline) return;
    // Một đợt chỉ thuộc một kế hoạch, hoặc không thuộc kế hoạch nào.
    if (tasks.some((wo) => !wo.plan)) throw new HttpError(409, "A26_WO_NOT_IN_PLAN");
    const { digest, manifest: { phase, preapproval: { a22 } } } = baseline;
    if (tasks.some((wo) => wo.wo_type !== "build" || wo.plan.phase !== phase
        || !a22.task_ids.includes(wo.plan.wo_id))) exceeded("task_ids");
    if (ticket.plan && ticket.plan.phase !== phase) throw new HttpError(409, "PLAN_BASELINE_CONFLICT");
    return { plan: { digest, phase }, a22 };
  };
  const checkTicketLimits = (spec, durationMs, a22) => {
    const scopes = a22.scope_paths.filter(scopePrefix);
    if (!Array.isArray(spec.paths) || spec.paths.some((p) => !scopePrefix(p) || !inScope(p, scopes))) exceeded("scope_paths");
    if ((spec.max_wos ?? projectPolicy(spec.project).auto_max_wos) > a22.max_wo) exceeded("max_wo");
    if (durationMs > a22.hours * 3600_000) exceeded("hours");
    const raw = spec.min_quota_pct;
    const floors = typeof raw === "number" ? Object.fromEntries(VENDORS.map((v) => [v, raw])) : raw;
    if (floors !== undefined && (!floors || typeof floors !== "object" || Array.isArray(floors)
        || Object.keys(floors).some((v) => !VENDORS.includes(v))
        || Object.values(floors).some((pct) => !Number.isInteger(pct) || pct < 0 || pct > 100))) throw autoError("AUTO_TICKET");
    if (Object.values(floors ?? {}).some((pct) => pct < a22.min_quota_pct)) exceeded("min_quota_pct");
    // Hãng không nêu ngưỡng lấy mức của dự án, nhưng không thấp hơn mức đã duyệt trong kế hoạch.
    const floor = Math.max(a22.min_quota_pct, projectPolicy(spec.project).quota_floor);
    return { ...Object.fromEntries(VENDORS.map((v) => [v, floor])), ...floors };
  };
  const planTurnsUsed = (digest, project) => {
    // V1.25.3: mỗi hãng được miễn tối đa bằng số lượt rà của dự án, để ghế hỏng liên tục không mở lượt mãi.
    const free = Object.fromEntries(VENDORS.map((vendor) => [vendor, projectPolicy(project).review_rounds]));
    const used = Object.fromEntries(VENDORS.map((vendor) => [vendor, 0]));
    try {
      for (const wo of wos.list()) {
        if (wo.plan?.digest !== digest) continue;
        for (const run of wo.runs) {
          if (run.role !== "coder" && run.role !== "auditor") continue;
          if (run.channel === "api") continue; // Ngưỡng lượt chỉ áp cho gói thuê bao; API theo trần tiền.
          // V1.25.3: lượt hỏng (hết hạn mức, lỗi máy) không làm ra gì nên không tính vào trần lượt. Quá giờ vẫn tính.
          const failed = !run.timed_out && (run.quota_hit || (Number.isInteger(run.exit_code) && run.exit_code !== 0));
          for (const vendor of vendorsOfRun(run)) if (failed && free[vendor] > 0) free[vendor]--; else used[vendor]++;
        }
      }
    } catch { throw autoError("A26_MEASURE_UNKNOWN"); }
    return used;
  };
  const planCaps = (manifest, project) => {
    const { review_rounds: rounds, plan_turn_pct: stopPct } = projectPolicy(project);
    return planTurnCaps(manifest.budget.turn_caps_by_vendor, { wos: manifest.preapproval.a22.task_ids.length, rounds, stopPct });
  };
  const ticketPrefill = ({ params }) => {
    const project = planProject(params.id, { requireIntake: false });
    // Cùng điều kiện với cổng: dự án cũ đã xác nhận không có phiếu; cờ tắt thì không mở phiếu.
    if (local.planLegacy(project.entry.distro, params.id)) throw new HttpError(409, "A26_LEGACY_NO_AUTO");
    if (!planFlagOn) throw new HttpError(409, "A26_OFF");
    const options = reviewOptions(project);
    try {
      const { active } = options.store.planApproval();
      if (!active) throw new HttpError(409, "A26_NO_BASELINE");
      const { digest } = active;
      const { manifest } = approvalSnapshot(options, digest);
      const { task_ids, ...limits } = manifest.preapproval.a22;
      const turn_caps_by_vendor = planCaps(manifest, params.id), { plan_turn_pct: stop_turn_pct } = projectPolicy(params.id);
      const used = planTurnsUsed(digest, params.id);
      const by_vendor = Object.entries(turn_caps_by_vendor).map(([vendor, cap]) =>
        ({ vendor, cap, stop_at: stop_turn_pct ? turnStopAt(cap, stop_turn_pct) : null, used: used[vendor] }));
      return { digest, phase: manifest.phase, wo_ids: task_ids.map((id) => aoWoId(id, digest)), ...limits,
        budget: { by_vendor, stop_turn_pct } };
    } catch (error) { throw planError(error); }
  };
  const snapshotPhase = ({ files, manifest }) => {
    const json = files.find((file) => file.path === "plan/plan.json");
    const plan = JSON.parse(json.bytes.toString("utf8"));
    if (!Array.isArray(plan?.phases)) return null;
    return plan.phases.find((phase) => phase?.id === manifest.phase);
  };
  // Tóm tắt các bước sau K8 cho giao diện. Phần nào đọc lỗi thì phần đó null, không làm hỏng GET plan.
  const planSteps = (options) => {
    const part = (read) => { try { return read(); } catch { return null; } };
    const { store } = options;
    const active = part(() => store.planApproval().active);
    if (!active) return { active: null, design: null, acceptance: null, build: null };
    const { digest, version } = active;
    const snapshot = part(() => approvalSnapshot(options, digest));
    const phase = snapshot?.manifest?.phase ?? null;
    const design = phase && part(() => store.designReceipt(digest, phase));
    let pinFailed = false;
    const pin = phase ? part(() => { try { return store.acceptancePin(digest, phase); } catch (error) { pinFailed = true; throw error; } }) : null;
    const acceptance = phase && !pinFailed ? part(() => {
      const wo_id = accWoId(phase, digest);
      const wo = wos.get(wo_id);
      const red = pin ? store.redReceipt(digest, phase, pin.tests_sha256) : null;
      return { wo_id: wo ? wo_id : null, status: wo?.status ?? null, pinned: Boolean(pin),
        red: Boolean(red && red.manifest_sha256 === pin.manifest_sha256),
        main_green_at: pin ? store.lastGreenAt(digest, phase, wo_id, pin.tests_sha256) : null };
    }) : null;
    const build = snapshot ? part(() => {
      const tasks = phaseWos(snapshot);
      if (!tasks) return null;
      return tasks.map((task) => {
        const wo_id = aoWoId(task.id, digest);
        const wo = wos.get(wo_id);
        const head = wo ? woMergeHead(wo) : null;
        // Sổ nghiệm thu không đọc được: không biết đã xanh chưa, trả null thay vì false (OpenAI API rà 4b).
        const green = pinFailed ? null : Boolean(pin && head && store.greenReceipt(digest, phase, wo_id, head, pin.tests_sha256));
        return { plan_wo_id: task.id, title: task.title, after: snapshot.manifest.wos.find((item) => item.wo_id === task.id)?.after ?? [],
          wo_id: wo ? wo_id : null, status: wo?.status ?? null, green };
      });
    }) : null;
    return { ...(projectPolicy(options.project).plan_accept === "off" ? { accept_required: false } : {}), active: { digest, version, phase }, design: design ? { at: design.at } : null, acceptance, build };
  };
  const currentPlanPhase = (options) => {
    const { active } = options.store.planApproval();
    if (!active) return planningPhase(null);
    const snapshot = approvalSnapshot(options, active.digest);
    const { phase } = snapshot.manifest;
    // Cùng điều kiện với phaseClosed ở giao diện. Dự án không đòi test nghiệm thu thì chỉ cần các việc xây đã ghép.
    const status = (id) => wos.get(id)?.status;
    return planningPhase(phase, { acceptance: projectPolicy(options.project).plan_accept === "required" ? status(accWoId(phase, active.digest)) : "merged",
      build: (phaseWos(snapshot) ?? []).map(({ id }) => status(aoWoId(id, active.digest))) });
  };
  const planMeasures = (ticket) => {
    const options = checkTicketBaseline(ticket);
    const { digest, phase } = ticket.plan;
    let snapshot, designAt, estMaxDays;
    try { snapshot = approvalSnapshot(options, digest); }
    catch { throw autoError("PLAN_BASELINE_CONFLICT"); }
    try {
      designAt = options.store.designReceipt(digest, phase)?.at;
      estMaxDays = snapshotPhase(snapshot)?.est_days?.max;
    } catch { throw autoError("A26_MEASURE_UNKNOWN"); }
    const caps = planCaps(snapshot.manifest, ticket.project);
    const { plan_turn_pct: stopPct, plan_time_pct: timePct } = projectPolicy(ticket.project);
    return { designAt, estMaxDays, turnsUsed: planTurnsUsed(digest, ticket.project), caps, stopPct, timePct };
  };
  // Giai đoạn sẽ lập và các việc của những giai đoạn đã khép: bản nháp không được nhét thêm việc chưa làm vào giai đoạn đã khép.
  const planBase = (options) => {
    const phase = currentPlanPhase(options);
    const { active } = options.store.planApproval();
    if (!active) return { phase };
    const plan = JSON.parse(approvalSnapshot(options, active.digest).files.find((file) => file.path === "plan/plan.json").bytes.toString("utf8"));
    return { phase, closed_wos: plan.phases.slice(0, Number(phase.slice(2)) - 1).map((item) => item.wos.map(({ id }) => id).toSorted()) };
  };
  const phaseWos = (snapshot) => {
    const tasks = snapshotPhase(snapshot)?.wos;
    return Array.isArray(tasks) ? tasks : null;
  };
  const designInputs = (options, session) => {
    const state = planGateState(options);
    const { active } = state.approval;
    if (!active) throw new HttpError(409, "PLAN_DESIGN_NO_ACTIVE");
    const { digest, version } = active;
    if (state.draft?.digest !== digest) throw new HttpError(409, "PLAN_DESIGN_DRAFT_PENDING");
    requireK8(state);
    const snapshot = approvalSnapshot(options, digest);
    const { phase, criteria, accept_globs, wos: pins } = snapshot.manifest;
    const tasks = phaseWos(snapshot);
    if (!criteria.length || !accept_globs.length || !tasks
        || !snapshot.files.some((file) => file.path === "plan/" + phase + ".md")) {
      throw new HttpError(409, "PLAN_DESIGN_INCOMPLETE");
    }
    const phaseTasks = tasks.map(({ id, title }) => {
      const pin = pins.find((item) => item.wo_id === id);
      if (!pin) throw new HttpError(409, "PLAN_DESIGN_INCOMPLETE");
      return { wo_id: id, title, allow: pin.allow, after: pin.after, kind: pin.kind };
    });
    if (options.store.designReceipt(digest, phase)) throw new HttpError(409, "PLAN_DESIGN_DONE");
    return {
      bindings: { digest, version, ...ownerBindings(options, session) },
      phase, criteria, accept_globs, wos: phaseTasks, reports: state.reports.filter((r) => r.digest === digest),
      single_vendor: state.single_vendor,
    };
  };
  const reportLine = ({ vendor, verdict, at, focus }) => ({ vendor, verdict, at, ...(focus ? { focus } : {}) });
  const designCard = (options, session) => {
    const { bindings, phase, criteria, accept_globs, wos, reports, single_vendor } = designInputs(options, session);
    const { digest, version } = bindings;
    const { nonce, expires_at } = options.store.issueDesignNonce(bindings);
    return { action: "design", version, digest, phase, phrase: designPhrase(options.project, version), expires_at, nonce,
      criteria, accept_globs, wos, single_vendor, reports: reports.map(reportLine) };
  };
  const completeDesign = ({ params, body, req }) => withPlanLock(params.id, (options) => {
    const { store } = options;
    let input;
    try {
      const session = approvalSession(req);
      bodyKeys(body, ["nonce", "confirm", "digest"], "PLAN_DESIGN_BODY");
      if (Object.keys(body).length !== 3) throw new HttpError(400, "PLAN_DESIGN_BODY");
      const { bindings, phase, reports, criteria, accept_globs } = designInputs(options, session);
      if (body.digest !== bindings.digest) throw new HttpError(409, "PLAN_DIGEST_CHANGED");
      if (typeof body.confirm !== "string" || body.confirm.normalize("NFC") !== designPhrase(options.project, bindings.version)) {
        throw new HttpError(409, "PLAN_CONFIRM_TEXT");
      }
      const packets = reports.filter((r) => r.verdict === "PASS").map((r) => r.packet_sha256);
      input = { ...bindings, nonce: body.nonce, receipt: {
        phase, packet_sha256s: [...new Set(packets)].sort(),
        criteria_sha256: sha256Hex(canonicalJson(criteria)), globs_sha256: sha256Hex(canonicalJson(accept_globs)),
      } };
    } catch (error) {
      store.invalidateApprovalNonce(body?.nonce);
      if (error.status === 401) throw new HttpError(409, "PLAN_NONCE");
      throw error;
    }
    return { design: designView(store.consumeDesignNonce(input)) };
  });
  const buildPlanWo = ({ params, body }) => withPlanLock(params.id, (options) => {
    if (planGate !== false && !planFlagOn) throw new HttpError(409, "A26_OFF");
    bodyKeys(body, ["wo_id"], "PLAN_WO_BODY");
    const { wo_id } = body;
    if (typeof wo_id !== "string" || !/^WO-[0-9]{2,3}$/.test(wo_id)) throw new HttpError(400, "PLAN_WO_BODY");
    const { store, project, distro } = options;
    const { active } = store.planApproval();
    if (!active) throw new HttpError(409, "A26_NEED_DESIGN");
    const { digest } = active;
    const snapshot = approvalSnapshot(options, digest);
    const { phase, wos: pins } = snapshot.manifest;
    if (!store.designReceipt(digest, phase)) throw new HttpError(409, "A26_NEED_DESIGN");
    const item = phaseWos(snapshot)?.find((wo) => wo.id === wo_id);
    const pin = pins.find((wo) => wo.wo_id === wo_id);
    if (!item || !pin) throw new HttpError(409, "A26_WO_NOT_IN_PLAN");
    const { title, task } = item;
    if (typeof task !== "string" || sha256Hex(task) !== pin.task_sha256) {
      throw new HttpError(409, "PLAN_BASELINE_CONFLICT");
    }
    const id = aoWoId(wo_id, digest);
    const after = pin.after.map((dep) => {
      const depId = aoWoId(dep, digest);
      const link = wos.get(depId)?.plan;
      if (link?.digest !== digest || link.wo_id !== dep) throw new HttpError(409, "A26_AFTER_FIRST");
      return depId;
    });
    const plan = { digest, wo_id, phase };
    const existing = wos.get(id);
    if (existing) {
      if (!existing.plan || canonicalJson(existing.plan) !== canonicalJson(plan)) throw new HttpError(409, "WO_EXISTS");
      return { ...woView(existing), already_handled: true };
    }
    try {
      const spec = { wo_id: id, project, distro, title, task, tier: pin.tier, allow: pin.allow,
        lockfile_allowed: pin.lockfile_allowed, timeout_sec: pin.timeout_sec, after, kind: pin.kind, plan,
        provenance: { origin: "owner", verified: true } };
      return woView(wos.create(spec, { source: "plan_build_route" }));
    } catch (error) { throw woError(error); }
  });
  const acceptanceState = (options) => {
    if (planGate !== false && !planFlagOn) throw new HttpError(409, "A26_OFF");
    const { store } = options;
    const active = store.planApproval().active;
    if (!active) throw new HttpError(409, "A26_NO_BASELINE");
    const { digest } = active;
    const { manifest } = approvalSnapshot(options, digest);
    const { phase } = manifest;
    if (!store.designReceipt(digest, phase)) throw new HttpError(409, "A26_NEED_DESIGN");
    return { digest, phase, manifest, id: accWoId(phase, digest), pin: store.acceptancePin(digest, phase) };
  };
  const acceptanceWo = ({ project, distro }, id) => {
    const wo = wos.get(id);
    if (!wo || wo.wo_id !== id || wo.project !== project || !sameDistro(wo.distro, distro)
        || wo.wo_type !== "acceptance_test") throw new HttpError(409, "A26_WO_NOT_IN_PLAN");
    planGateFor(wo, "run");
    return wo;
  };
  const createAcceptanceWo = ({ params, body }) => withPlanLock(params.id, (options) => {
    bodyKeys(body, [], "PLAN_WO_BODY");
    const { project, distro } = options;
    const { digest, phase, manifest, id } = acceptanceState(options);
    if (wos.get(id)) return { ...woView(acceptanceWo(options, id)), already_handled: true };
    const entry = projects.get(distro, project);
    const tier = entry.tier ?? (entry.data_class === "PUBLIC" ? "green" : "yellow");
    try {
      return woView(wos.create({ wo_id: id, project, distro, title: "Viết test nghiệm thu " + phase,
        task: acceptanceTask(manifest), tier, allow: [...manifest.accept_globs, acceptanceManifestPath(phase)],
        kind: "normal", plan: { digest, wo_id: "ACC", phase } }, { source: "acceptance_route" }));
    } catch (error) { throw woError(error); }
  });
  const acceptanceMain = async ({ distro, project }) => {
    const result = await wos.git(distro, ["rev-parse", "--verify", "refs/heads/main"], { cwd: "/home/seat/work/" + project });
    const head = result.out?.trim();
    if (result.code !== 0 || !/^[a-f0-9]{40}$/.test(head)) throw new HttpError(409, "A26_MAIN_CHANGED");
    return head;
  };
  const acceptanceRepo = async (wo) => {
    await requireWoCleanup(wo.distro);
    await requireWoIdentity(wo);
    await requireGitTrust(wo.distro, wo.project);
  };
  const acceptanceCases = async (manifest, pin) => {
    const path = acceptanceManifestPath(manifest.phase);
    const bytes = await wos.acceptanceBlob(pin.wo_id, pin.head, path);
    if (sha256Hex(bytes) !== pin.manifest_sha256) throw new HttpError(409, "A26_PIN_MISMATCH");
    const parsed = parseCaseManifest(bytes.toString("utf8"), { criteria: manifest.criteria, acceptGlobs: manifest.accept_globs });
    const files = new Set(pin.files.map((f) => f.path));
    if (parsed.cases.some((c) => !files.has(c.file) || c.file === path)) throw new HttpError(409, "A26_MANIFEST_INVALID");
    return parsed;
  };
  const pinAcceptance = ({ params, body }) => withPlanLock(params.id, async (options) => {
    bodyKeys(body, [], "PLAN_WO_BODY");
    const { digest, phase, manifest, id, pin } = acceptanceState(options);
    if (pin) throw new HttpError(409, "A26_PIN_DONE");
    const wo = acceptanceWo(options, id);
    const head = woMergeHead(wo);
    const audit = wo.runs?.findLast((run) => run.role === "auditor" && run.head === head);
    // A29 E3: dự án đặt không rà thì bộ test chưa rà cũng chốt được; hàm chung ở wo.mjs quyết.
    if (!unreviewedAllowed(wo, head) && (wo.status !== "ready" || !head || audit?.verdict !== "PASS" || audit.truncated || wo.audit_conclusion_truncated
        || audit.timed_out || audit.no_answer || audit.quota_hit || (audit.exit_code !== undefined && audit.exit_code !== 0)
        || wos.needsMergeReaudit(wo))) {
      throw new HttpError(409, "A26_NEED_REVIEW");
    }
    wos.acceptanceWriter(wo, options.distro_identity);
    await acceptanceRepo(wo);
    const files = await wos.acceptanceFiles(id, head, wo.allow);
    const entry = files.find((f) => f.path === acceptanceManifestPath(phase));
    if (!entry) throw new HttpError(409, "A26_MANIFEST_INVALID");
    const row = { digest, phase, wo_id: id, head, files, manifest_sha256: entry.sha256,
      tests_sha256: sha256Hex(canonicalJson(files)), at: now().toISOString() };
    await acceptanceCases(manifest, row);
    return options.store.setAcceptancePin(row);
  });
  const runAcceptance = (red) => ({ params, body }) => withPlanLock(params.id, async (options) => {
    bodyKeys(body, red ? [] : ["wo_id"], "PLAN_WO_BODY");
    if (!red && typeof body.wo_id !== "string") throw new HttpError(400, "PLAN_WO_BODY");
    const { digest, phase, manifest, id, pin } = acceptanceState(options);
    if (!pin || pin.wo_id !== id) throw new HttpError(409, "A26_NEED_PIN");
    const testWo = acceptanceWo(options, id);
    const onMain = red || body.wo_id === id;
    const candidate = onMain ? testWo : wos.get(body.wo_id);
    if (!onMain && (!candidate || candidate.wo_id !== body.wo_id || candidate.wo_type !== "build"
        || candidate.project !== options.project || !sameDistro(candidate.distro, options.distro))) {
      throw new HttpError(409, "A26_WO_NOT_IN_PLAN");
    }
    if (!onMain) planGateFor(candidate, "run");
    if (!red && ((candidate.status !== "ready" && !unreviewedAllowed(candidate)) || !woMergeHead(candidate))) throw new HttpError(409, "A26_NOT_READY");
    if (!red && onMain && woMergeHead(candidate) !== pin.head) throw new HttpError(409, "A26_PIN_MISMATCH");
    await acceptanceRepo(testWo);
    const head = onMain ? await acceptanceMain(testWo) : woMergeHead(candidate);
    const files = pin.files.map((f) => f.path);
    if (!onMain) {
      const changed = await wos.changedPaths(candidate.wo_id, head);
      if (files.some((path) => changed.has(path))) throw new HttpError(409, "A26_PINNED_TEST_TOUCHED");
    }
    const cases = await acceptanceCases(manifest, pin);
    const snapshot_sha = await wos.acceptanceSnapshot(id, { base: head, testHead: pin.head, files, pinnedFiles: pin.files });
    const infra = red ? "A26_RED_INFRA" : "A26_GREEN_INFRA";
    let run;
    try { run = await wos.acceptanceRun(id, snapshot_sha, [...new Set(cases.cases.map((row) => row.file))]); }
    catch (error) {
      log({ level: "warn", msg: `${infra} ${id}: ${typeof error?.code === "string" ? error.code : "loi chay"}` });
      throw new HttpError(409, infra);
    }
    if (onMain && head !== await acceptanceMain(testWo)) throw new HttpError(409, "A26_MAIN_CHANGED");
    if (run?.cleanup !== "clean" || run.infra || run.report == null || run.report_truncated
        || ![0, 1].includes(run.code)) {
      // Nêu dấu hiệu máy, không chép output của dự án vào nhật ký.
      log({ level: "warn", msg: `${infra} ${id}: ma thoat ${run?.code ?? "?"}, bao cao ${run?.report == null ? "khong co" : "co"}, don dep ${run?.cleanup ?? "?"}` });
      throw new HttpError(409, run?.node_missing ? "A26_NODE_MISSING" : infra);
    }
    let report;
    try { report = parseCaseReport(run.report); } catch { throw new HttpError(409, infra); }
    const { reasons } = (red ? checkRed : checkGreen)({ manifest: cases, report });
    if (!red && run.code !== 0) reasons.push("Lệnh test thoát mã khác 0");
    if (reasons.length) throw new HttpError(409, red ? "A26_RED_FAILED" : "A26_GREEN_FAILED", { reasons });
    const row = { digest, phase, snapshot_sha, tests_sha256: pin.tests_sha256, at: now().toISOString() };
    return red ? options.store.addRedReceipt({ ...row, main_sha: head, manifest_sha256: pin.manifest_sha256,
      cases: report.cases.map(({ case_id, status }) => ({ case_id, status })) })
      : options.store.addGreenReceipt({ ...row, wo_id: candidate.wo_id, head });
  });
  const planChanges = (before, after) => {
    const oldFiles = new Map(before.map((file) => [file.path, file]));
    const newFiles = new Map(after.map((file) => [file.path, file]));
    const changes = [];
    for (const path of [...new Set([...oldFiles.keys(), ...newFiles.keys()])].sort()) {
      const oldFile = oldFiles.get(path), newFile = newFiles.get(path);
      if (oldFile?.sha256 === newFile?.sha256) continue;
      changes.push({ path, kind: !oldFile ? "added" : !newFile ? "removed" : "changed",
        old_text: oldFile?.bytes.toString("utf8") ?? null, new_text: newFile?.bytes.toString("utf8") ?? null });
    }
    return changes;
  };
  const approvalCard = (options, action, session) => {
    const state = planGateState(options);
    requireK8(state);
    const { active } = state.approval;
    if (!validApprovalAction(action, state)) throw new HttpError(409, "PLAN_K8_ACTION");
    const { manifest, files } = approvalSnapshot(options, state.draft.digest);
    const previous = active && approvalSnapshot(options, active.digest);
    const bindings = approvalBindings(options, state, action, session);
    const { version, old_digest, new_digest } = bindings;
    const { nonce, expires_at } = options.store.issueApprovalNonce(bindings);
    return {
      action, version, phrase: approvalPhrase(action, options.project, version), old_digest, new_digest, expires_at, nonce,
      files: files.map(({ path, sha256, bytes }) => ({ path, sha256, text: bytes.toString("utf8") })),
      ...(previous ? { changes: planChanges(previous.files, files) } : {}),
      preapproval: manifest.preapproval.a22, stop_turn_pct: projectPolicy(options.project).plan_turn_pct, size: manifest.size,
      // Trần lượt của chính bản đang duyệt (không mượn số của bản đang dùng).
      turn_caps: Object.entries(planCaps(manifest, options.project)).map(([vendor, cap]) =>
        ({ vendor, cap, stop_at: projectPolicy(options.project).plan_turn_pct ? turnStopAt(cap, projectPolicy(options.project).plan_turn_pct) : null })),
      reports: state.reports.filter((r) => r.digest === new_digest).map(reportLine), single_vendor: state.single_vendor,
      open_findings: state.open_findings.filter((finding) => !isBlocking(finding))
        .map(({ finding_id, severity, category, text }) => ({ finding_id, severity, category, text })),
    };
  };
  const approvePlan = (action) => ({ params, body, req }) => {
    return withPlanLock(params.id, (options) => {
      const { store } = options;
      let bindings;
      try {
        // Thiếu token phiên cũng hủy nonce.
        const session = approvalSession(req);
        bodyKeys(body, ["nonce", "confirm", "new_digest"], "PLAN_APPROVAL_BODY");
        if (Object.keys(body).length !== 3) throw new HttpError(400, "PLAN_APPROVAL_BODY");
        const state = planGateState(options);
        const { active, version_next } = state.approval;
        if (!validApprovalAction(action, state)) throw new HttpError(409, "PLAN_NONCE");
        if (typeof body.confirm !== "string" || body.confirm.normalize("NFC") !== approvalPhrase(action, options.project, version_next)) {
          throw new HttpError(409, "PLAN_CONFIRM_TEXT");
        }
        if (!state.draft || state.draft.digest !== body.new_digest) throw new HttpError(409, "PLAN_DIGEST_CHANGED");
        requireK8(state);
        approvalSnapshot(options, body.new_digest);
        if (active) approvalSnapshot(options, active.digest);
        bindings = approvalBindings(options, state, action, session);
      } catch (error) {
        store.invalidateApprovalNonce(body?.nonce);
        throw error;
      }
      const decision = store.consumeApprovalNonce({ ...bindings, nonce: body.nonce });
      if (planGate !== false && action === "approve-change") autoRunner?.baselineActivated(options, decision.new_digest);
      return { active: { digest: decision.new_digest, version: decision.version }, decision };
    });
  };
  const runProjectPlan = async (id, woId, { k7 = false, pilotId = null } = {}) => {
    const { distro } = planProject(id);
    const role = k7 ? "auditor" : woId === undefined ? "pl" : "coder";
    if (closing || hasRunningWo(distro)) throw new HttpError(409, "WO_BUSY");
    admitMachine(distro);
    woStarts.add(distro);
    const abort = new AbortController();
    woStops.set(distro, { abort, project: id, plan: true, woId: woId ?? null });
    const checkStop = () => { if (abort.signal.aborted) throw new HttpError(409, "PLAN_STOPPED"); };
    try {
      await recovery;
      return await lock.run(distro, async () => {
        checkStop();
        const data = planProject(id);
        const { entry, identity, store: planStore } = data;
        if (entry.distro !== distro || closing || plChat.active(distro) || liveSessions(distro).length) {
          throw new HttpError(409, "WO_BUSY");
        }
        const wo = role === "coder" ? mustWo(woId) : null;
        if (wo) {
          if (woTypeOf(wo) !== "plan") throw new HttpError(409, "PLAN_WO_TYPE");
          if (wo.project !== id || wo.distro !== distro || wo.distro_identity !== identity.distro_identity) {
            throw new HttpError(409, "PLAN_WO_PROJECT");
          }
          if (!["draft", "blocked", "stopped", "plan_draft_ready"].includes(wo.status) || autoRunner?.isWoLocked(woId)) {
            throw new HttpError(409, "WO_RUN_REFUSED");
          }
          if (projects.list().some((p) => sameDistro(p.distro, distro) && p.name === id + ".plan")) {
            throw new HttpError(409, "PLAN_DRAFT_PROJECT");
          }
        }
        let planReviewVendors;
        if (k7) {
          const draft = currentDraft(wos, reviewOptions(data));
          if (!draft) throw new HttpError(409, "PLAN_K7_NO_DRAFT");
          planReviewVendors = reviewerCandidates({ writerVendor: draft.writerVendor, projectId: id,
            provenVendors: Object.keys(WEB_LOCK_PROVEN) });
        }
        await requireWoCleanup(distro);
        const target = wo ?? { distro, project: id, distro_identity: identity.distro_identity };
        const roles0 = JSON.stringify(dash.roles({ forRun: true }).roles);
        // A29 C19: gói thuê bao không có ghế hoặc hết hạn mức thì dùng tiền API, nếu dự án cho phép.
        const tried = new Set();
        const apiSeat = () => {
          const need = role === "coder" ? "write" : "read";
          const api = wos.planApi(id, distro, need).find((x) => (!k7 || planReviewVendors.includes(x.provider)) && !tried.has(x.provider));
          if (!api) return null;
          const cwd = "/home/seat/work/" + id;
          const plain = planApiRunner({ reviewer: api.reviewer, api, log, onTokens, git: (args, opts) => wos.git(distro, args, { cwd, ...(opts?.asBuffer ? { asBuffer: true } : {}) }),
            gitStream: typeof wos.gitStream === "function" ? (args, opts) => wos.gitStream(distro, args, { cwd, ...(opts ?? {}) }) : null });
          const runner = { ...plain, runOnce: async (input) => {
            planSpend.set(input.woId, { distro, project: id });
            try { return await plain.runOnce(input); } finally { planSpend.delete(input.woId); }
          } };
          tried.add(api.provider);
          return { provider: api.provider, channel: "api", model: runner.model, effort: runner.effort, runner, guard: () => {
            if (closing || checkEnv(env).length || api.state().enabled !== true || wsl.recordedIdentity(distro) !== identity.distro_identity
                || roles0 !== JSON.stringify(dash.roles({ forRun: true }).roles)) throw new HttpError(409, "PLAN_SEAT_UNAVAILABLE");
          } };
        };
        const planOptions = (seat, cliVersion) => ({ run: wslRun, runner: wos.runner, store: planStore, wos, distro, project: id, seat, cliVersion, signal: abort.signal,
          codeMap: ({ commit, task }) => mapFor(distro, id, commit, task) });
        const reviewWith = async (options) => {
          const { digest, report: { distro_identity, ...report }, gate } = await runK7Review({ ...options, ...reviewOptions(data), log });
          return { digest, report, gate };
        };
        const writeWith = async (options, current) => {
          const qAcl = planBaselineAcl ? { aclCheck: planBaselineAcl } : {};
          return woView(await runPlanWo({ ...options, wo: current, dataDir, project_id: id, baselineAcl: planBaselineAcl, log,
            quarantineRepos: () => selectedRepos(dataDir, id, qAcl).map((rid) => readRepo(dataDir, id, rid, qAcl)),
            manifestBase: { repo: entry.git_trust.hash, distro_identity: identity.distro_identity, ...planBase(reviewOptions(data)) } }));
        };
        const runApi = async (seat) => {
          checkStop();
          await requireWoIdentity(target);
          await requireGitTrust(distro, id);
          log({ level: "info", msg: `Luot ke hoach ${k7 ? "ra" : role} cua ${id} dung API ${seat.provider}` });
          const options = planOptions(seat, null);
          return attempt(seat, () => (k7 ? reviewWith(options) : wo ? writeWith(options, mustWo(woId)) : runK2Round(options)));
        };
        // Kênh này hết hạn mức hoặc hết credit giữa lượt thì chuyển sang hãng API kế tiếp; không còn hãng nào thì báo PLAN_QUOTA.
        const attempt = async (seat, operation) => {
          let out, failed;
          checkStop();
          try { out = await operation(); } catch (error) { failed = error; }
          checkStop();
          if (!seat.quota_hit) {
            if (failed) throw failed;
            return out;
          }
          if (seat.account) planQuota.set(quotaKey(seat.account), now().getTime() + 30 * 60_000);
          const next = apiSeat();
          if (!next) throw new HttpError(409, "PLAN_QUOTA");
          return runApi(next);
        };
        const quotaKey = (account) => account.account_id + "/" + account.auth_epoch;
        let seat, cliVersion, projAccts, account;
        try {
          const prepared = await prepareWoRun(distro, target, { planRole: k7 ? "k7" : role, planReviewVendors });
          ({ account, projAccts } = prepared);
          const { distroIdentity } = prepared;
          // Ghế vừa báo hết hạn mức thì trong nửa giờ không thử lại, tránh mất thêm lượt.
          if (planQuota.get(quotaKey(account)) > now().getTime()) throw new HttpError(409, "PLAN_QUOTA");
          await verifyAccountIdentity({ account, wsl, run: wslRun });
          const { provider } = account;
          // Lượt lập kế hoạch chưa có bước lùi model, nên bảng theo loại việc (V1.26) chỉ giữ phần Codex như trước.
          const models = () => dash.effectiveModels({ role, kind: wo?.kind, plain: provider !== "openai" })[provider];
          const { model, effort } = models();
          const guard = () => {
            const live = requireAccountReady(account.account_id, { distro, provider, role });
            if (closing || checkEnv(env).length || live.auth_epoch !== account.auth_epoch || live.origin !== account.origin
                || live.distro_identity !== distroIdentity || roles0 !== JSON.stringify(dash.roles({ forRun: true }).roles)
                || wsl.recordedIdentity(distro) !== distroIdentity || models().model !== model || models().effort !== effort
                || JSON.stringify(dash.projectAccounts(distro, id)) !== JSON.stringify(projAccts)
                || (role === "pl" && !projAccts?.pl && dash.pl().provider !== provider)
                || restingNow().includes(provider)) throw new HttpError(409, "PLAN_SEAT_UNAVAILABLE");
          };
          cliVersion = await planCliVersion(distro, account);
          guard();
          seat = { provider, account, model, effort, guard };
          checkPlanSeat(seat, cliVersion, id, role === "coder" ? undefined : "A26_WEB_LOCK_UNPROVEN", { managedOk: role === "pl" && !k7 });
        } catch (error) {
          checkStop();
          const next = /^(?:PLAN_SEAT_UNAVAILABLE|PLAN_QUOTA|PLAN_WO_MANAGED_UNSUPPORTED|PLAN_WO_VENDOR_UNPROVEN|A26_WEB_LOCK_UNPROVEN|ACCOUNT_)/.test(error?.code ?? error?.message ?? "") ? apiSeat() : null;
          if (!next) throw error;
          return await runApi(next);
        }
        const options = planOptions(seat, cliVersion);
        if (k7) {
          const ready = await wslRun(["-d", distro, "-u", "root", "--cd", "/", "-e", "/usr/bin/env", "-i",
            "/bin/sh", "-c", PL_EMPTY_DIR_SCRIPT + "\necho PL_READY=1", "sh", PL_DIR], { timeoutMs: 15_000 });
          if (ready?.code !== 0 || !/^PL_READY=1\r?$/m.test(ready.out)) throw new HttpError(409, "PLAN_SEAT_UNAVAILABLE");
          return await attempt(seat, () => reviewWith(options));
        }
        if (wo) return await attempt(seat, () => writeWith(options, wo));
        const projectDir = "/home/seat/work/" + id;
        // K2 đọc kho chính (thư mục .git), không phải worktree WO (tệp .git): dùng đúng kiểm của Trưởng dự án.
        const ready = await wslRun(["-d", distro, "-u", "root", "--cd", "/", "-e", "/usr/bin/env", "-i", "/bin/sh", "-c", PL_DIR_SCRIPT,
          "sh", PL_DIR, projectDir], { timeoutMs: 30_000 }).catch(() => null);
        if (ready?.code === 12) throw new HttpError(409, "PLAN_SOURCE");
        if (ready?.code !== 0 || !/^PL_READY=1\r?$/m.test(ready.out)) throw new HttpError(409, "PLAN_PL_DIR");
        if (account.origin === "ao_managed") {
          const checked = await verifyAccountOk(distro, account);
          if (!checked.ok) throw guardFail("WO_DISTRO_CONFIG", badChecks(checked.v.checks));
          seat.wsSrc = await stagePlProject(distro, projectDir, account, () => new HttpError(409, "PLAN_SOURCE"));
        }
        try { return await attempt(seat, () => runK2Round(options)); }
        finally { if (seat.wsSrc) await cleanupWoStage(wslRun, distro, seat.wsSrc); }
      });
    } catch (error) {
      const code = error.code ?? error.message;
      // V1.25.3: tệp lạ trong máy công ty chặn lập kế hoạch thì nêu rõ tệp nào, không báo "lỗi ngoài dự kiến".
      const unsafe = (error.errors ?? []).filter((e) => e.field === "DISTRO_CONFIG").map((e) => String(e.message));
      if (error.error_kind === "v03" && error.technical) unsafe.push(error.technical);
      if (unsafe.length) {
        const files = unsafe.some((text) => V03_CHECK_RE.test(text) || text.includes("symlink"));
        throw new HttpError(409, files ? "PLAN_DISTRO_FILES" : "PLAN_DISTRO_CHECK", { reasons: unsafe.slice(0, 10).map(shownCheck) });
      }
      if (/^(?:(?:PLAN_|A26_|WO_|ACCOUNT_|DISTRO_|PROJECT_)[A-Z0-9_]+|BUDGET_MANDATE_CAP)$/.test(code)) throw new HttpError(error.status ?? 409, code);
      // Lỗi không mã: ghi tên và đầu thông điệp (ledger tự lọc bí mật) để còn tìm được nguyên nhân.
      log({ level: "warn", msg: `Luot ke hoach ${role} loi khong ma: ${error?.name ?? "Error"}: ${String(error?.message ?? error).slice(0, 300)}` });
      throw new HttpError(409, "PLAN_RUN_FAILED");
    } finally {
      woStops.delete(distro);
      woStarts.delete(distro);
      lightStarts.delete(distro);
    }
  };

  // C1202-202: dùng chung bước lưu trạng thái wait khi thiếu xác nhận $0 cho cả startWo và startRecoverWo.
  const prepareWoRunOrWait = async (distro, current, { saveWait = true, ...opts } = {}) => {
    try {
      return await prepareWoRun(distro, current, opts);
    } catch (err) {
      if (err?.attestWait && saveWait) {
        const saved = wos.waitForAttestation(current.wo_id, err.attestWait);
        const view = woView(saved);
        err.extra = {
          ...(err.extra ?? {}),
          blocked_reason: "needs_attest",
          status: view.status,
          reason: view.reason ?? "needs_attest",
          reason_text: view.reason_text ?? err.extra?.reason_text,
          wo: view,
        };
      }
      throw err;
    }
  };

  const stoppable = (distro, wo) => {
    const abort = new AbortController();
    woStops.set(distro, { abort, project: wo.project, plan: false, woId: wo.wo_id });
    return { signal: abort.signal, checkStop: () => { if (abort.signal.aborted) throw new HttpError(409, "WO_STOPPED"); } };
  };

  // Chạy WO hoặc trả lại WO kèm góp ý: cùng các chốt, trả lời khi lượt đã thật sự bắt đầu hoặc bị từ chối.
  const startWo = (wo, { resume = false, reaudit = false, returnNote, returnHead = "", drop = "", expected = {} } = {}) => {
    const distro = woDistro(wo.distro);
    const action = returnHead ? "return" : "run";
    if (closing || woStarts.has(distro) || autoRunner?.hasActiveDistro(distro)) throw new HttpError(409, "WO_BUSY");
    admitMachine(distro);
    woStarts.add(distro);
    woStartIds.set(distro, wo.wo_id);
    const { signal, checkStop } = stoppable(distro, wo);
    const accepted = Promise.withResolvers();
    if (returnHead) woReturnHeads.set(wo.wo_id, { head: returnHead, note: normReturnNote(returnNote), accepted: accepted.promise });
    const dropReturn = () => { if (woReturnHeads.get(wo.wo_id)?.accepted === accepted.promise) woReturnHeads.delete(wo.wo_id); };
    let reply = null, failure = null; // trả sau khi đã dọn sổ, để bấm lại ngay không gặp WO_BUSY
    void recovery.then(() => lock.run(distro, async () => {
      woHolds.add(distro);
      if (closing) throw new HttpError(409, "WO_STOPPED");
      await requireWoCleanup(distro);
      const current = mustWo(wo.wo_id);
      recheckPlanWo(wo, action, current);
      if (returnHead) {
        if (!["merged", "discarded"].includes(current.status) && returnHandled(current, returnHead, returnNote)) {
          reply = handledWoReply(current, "Đã xử lý: bản này đã được trả lại trước đó.");
          return;
        }
        refuseLateReturn(current, expected, returnHead, returnNote);
        if (woMergeHead(current) !== returnHead) throw new HttpError(409, "WO_RUN_REFUSED");
      }
      if ((expected.status !== undefined && current.status !== expected.status)
          || (expected.runs !== undefined && (current.runs ?? []).length !== expected.runs)) {
        reply = handledWoReply(current);
        return;
      }
      checkStop();
      const prep = await prepareWoRunOrWait(distro, current, { reaudit, saveWait: !returnHead });
      checkStop();
      recheckPlanWo(wo, action);
      await wos.run(wo.wo_id, {
        signal,
        distroIdentity: prep.distroIdentity, unavailable: prep.unavailable,
        unavailableReasons: prep.unavailableReasons, unavailableCodes: prep.unavailableCodes,
        resume, reaudit, returnNote, drop, verifiedBinding: prep.projAccts, verifiedEpochs: prep.verifiedEpochs,
        onStarted: () => {
          dropReturn();
          accepted.resolve({
            ok: true, status: "running",
            ...(prep.codexWhy ? {
              warning: prep.codexWhy,
              excluded_providers: prep.unavailableReasons,
              excluded_provider_codes: prep.unavailableCodes,
            } : {}),
          });
        },
      });
    }).finally(() => woHolds.delete(distro))).catch((error) => {
      failure = signal.aborted ? new HttpError(409, "WO_STOPPED") : woError(error);
    }).finally(() => {
      if (woStartIds.get(distro) === wo.wo_id) woStartIds.delete(distro);
      dropReturn();
      woStops.delete(distro);
      woStarts.delete(distro);
      lightStarts.delete(distro);
      if (reply && !failure) accepted.resolve(reply);
      else accepted.reject(failure ?? new HttpError(409, "WO_RUN_REFUSED")); // đã trả lời rồi thì lệnh này không còn tác dụng
    });
    return accepted.promise;
  };

  // A2-07 & B2-04: thu hồi lại staging chờ trong khóa distro; thành công thì cho WO đi tiếp từ đúng bước.
  const startRecoverWo = (wo, { recoverOnly = false } = {}) => {
    const distro = woDistro(wo.distro);
    if (closing || woStarts.has(distro) || autoRunner?.hasActiveDistro(distro)) throw new HttpError(409, "WO_BUSY");
    // Thu hồi bản sửa tạm không gọi AI: không qua cổng, không chiếm suất. Phần chạy tiếp mới hỏi cổng, ở dưới.
    lightStarts.add(distro);
    woStarts.add(distro);
    woStartIds.set(distro, wo.wo_id);
    const { signal, checkStop } = stoppable(distro, wo);
    const accepted = Promise.withResolvers();
    let reply = null, failure = null; // giữ lại, chỉ trả sau khi đã dọn sổ để lượt kế bấm được ngay; lỗi thắng kết quả
    void recovery.then(() => lock.run(distro, async () => {
      woHolds.add(distro);
      if (closing) throw new HttpError(409, "WO_STOPPED");
      await requireWoCleanup(distro);
      const current = mustWo(wo.wo_id);
      recheckPlanWo(wo, "recover", current);
      if (!canRecoverWoStage(current)) throw new HttpError(409, "WO_STAGE_RECOVER");
      const distroIdentity = await requireWoIdentity(current);
      await requireGitTrust(distro, current.project);
      recheckPlanWo(wo, "recover");
      const rec = await wos.retryStageRecover(current.wo_id, { recoverOnly });
      if (recoverOnly) {
        autoRunner?.syncRecoveredWo(rec.wo, rec);
        emit({ type: "auto" });
      }
      if (recoverOnly || !rec.resumable) {
        reply = { ok: true, recovered: true, status: rec.wo.status, wo: woView(rec.wo) };
        return;
      }
      const nextWo = mustWo(wo.wo_id);
      recheckPlanWo(wo, "recover", nextWo);
      checkStop();
      // Máy khác đang giữ suất: mã đã thu hồi xong và an toàn, việc nằm chờ người dùng bấm chạy tiếp.
      if (machineGate.check(distro)) {
        reply = { ok: true, recovered: true, status: nextWo.status, wo: woView(nextWo) };
        return;
      }
      lightStarts.delete(distro); // từ đây chiếm suất; không có await giữa kiểm và ghi
      const prep = await prepareWoRunOrWait(distro, nextWo, { skipIdentity: true, distroIdentity, saveWait: true });
      checkStop();
      recheckPlanWo(wo, "recover");
      await wos.run(wo.wo_id, {
        signal,
        distroIdentity: prep.distroIdentity, unavailable: prep.unavailable,
        unavailableReasons: prep.unavailableReasons, unavailableCodes: prep.unavailableCodes,
        resume: true, verifiedBinding: prep.projAccts, verifiedEpochs: prep.verifiedEpochs,
        onStarted: () => {
          accepted.resolve({
            ok: true, recovered: true, status: "running",
            ...(prep.codexWhy ? {
              warning: prep.codexWhy,
              excluded_providers: prep.unavailableReasons,
              excluded_provider_codes: prep.unavailableCodes,
            } : {}),
          });
        },
      });
    }).finally(() => woHolds.delete(distro))).catch((error) => {
      failure = signal.aborted ? new HttpError(409, "WO_STOPPED") : woError(error);
    }).finally(() => {
      if (woStartIds.get(distro) === wo.wo_id) woStartIds.delete(distro);
      woStops.delete(distro);
      woStarts.delete(distro);
      lightStarts.delete(distro);
      // Đã báo "running" ở onStarted thì các lệnh dưới không còn tác dụng; chưa báo gì thì không để yêu cầu treo.
      if (reply && !failure) accepted.resolve(reply);
      else accepted.reject(failure ?? new HttpError(500, "WO_STAGE_RECOVER"));
    });
    return accepted.promise;
  };
  const routes = [
    { method: "GET", path: "/api/health", handler: () => ({ ok: true, version: VERSION, mode: MODE }) },
    { method: "GET", path: "/api/upgrades", handler: () => ({ current: RELEASE_LABEL, items: listUpgrades({ dataDir }) }) },
    ...(planGate === false ? [] : [
      { method: "GET", path: "/api/projects/:id/plan/ticket-prefill", handler: ticketPrefill },
      { method: "GET", path: "/api/plan-legacy", handler: () => ({
        flag_on: planFlagOn, projects: legacyProjects().map(({ distro, name }) =>
          ({ distro, project: name, confirmed: Boolean(local.planLegacy(distro, name)),
            ...(projectPolicy(name).need_plan === "off" ? { need_plan: false } : {}) })),
      }) },
      { method: "POST", path: "/api/plan-legacy/card", handler: legacyCard },
      { method: "POST", path: "/api/plan-legacy/confirm", handler: confirmLegacy },
    ]),
    { method: "GET", path: "/api/dash/overview", handler: () => dashCall(() => {
      const resting = restingNow();
      let ownedDistros = [];
      try { ownedDistros = wsl.list().map((d) => d.name); } catch { /* bỏ qua nếu sổ máy chưa đọc được */ }
      const base = overview({
        wos: wos.list().map(woView), now: now(), roles: dash.roles().roles, activeTurns, accounts: accounts.list(),
        resting,
        blockedReasonOf: ({ provider, acct }) => {
          if (acct) {
            return blockedReasonForAccount(acct, {
              resting: resting.includes(provider),
              status: accountNeedsLogin(acct) ? "logged_out" : "unread",
            });
          }
          if (resting.includes(provider)) return "resting";
          if (ownedDistros.length && ownedDistros.every((d) => providerNeedsLogin(d, provider))) return null;
          if (ownedDistros.length && ownedDistros.every((d) => providerNeedsAttest(d, provider))) return "needs_attest";
          return null;
        },
        loggedOutOf: ({ provider, acct }) => {
          if (acct) return accountNeedsLogin(acct);
          return ownedDistros.length > 0 && ownedDistros.every((d) => providerNeedsLogin(d, provider));
        },
        ...(a24On ? { models: { coder: dash.effectiveModels({ role: "coder" }), auditor: dash.effectiveModels({ role: "auditor" }) } } : {}),
        sessions: activeSessions().map((session) => ({
          ...session, provider: store.get(session.profile_id)?.provider,
        })),
        ledger: {
          quotaEvents: ledger.quotaEvents(-1),
          sessionDrops: ledger.logs({ q: SESSION_DROP, limit: -1 }).filter(({ msg }) => msg === SESSION_DROP),
        },
      });
      if (!a22On) return base;
      const openAuto = autoStore.listOpenTickets().map(({ ticket, state }) => autoSummary(ticket, state));
      return { ...base, auto: openAuto };
    }) },
    // V1.7 R12. mode=open: cửa sổ vừa mở. Các lần hỏi sau chỉ đọc lại hãng vừa có lượt chạy.
    { method: "GET", path: "/api/limits", handler: ({ query }) => {
      const distro = limitDistro(query.distro);
      limitWatch.set(distro, now().getTime());
      readLimits(distro, query.mode === "open" ? "open" : "turn");
      return limitsView(distro);
    } },
    { method: "POST", path: "/api/limits/read", handler: ({ body }) => {
      bodyKeys(body, ["distro"], "LIMITS_BODY");
      const distro = limitDistro(body.distro);
      limitWatch.set(distro, now().getTime());
      // Đang chạy WO hoặc A22 thì không chen vào khóa: đánh dấu để lượt kế tiếp hoặc lúc xong đọc lại.
      if (woStarts.has(distro) || hasActiveAuto(distro)) limits.markStale(distro, [...VENDORS, ...limitAccounts(distro)]);
      else readLimits(distro, "force");
      return limitsView(distro);
    } },
    // V1.7 R13-R21. Không route nào ở đây nhận lệnh từ câu trả lời của model: tạo WO cần mã đề xuất và nội dung Owner gửi khi bấm nút.
    { method: "GET", path: "/api/pl", handler: ({ query }) => {
      const { distro, project } = plProject(query);
      const after = Number(query.after ?? 0);
      const plId = dash.projectAccounts(distro, project)?.pl ?? null;
      const plAcct = plId ? accounts.get(plId) : accounts.findLegacy(distro, dash.pl().provider);
      const provider = plAcct && PL_VENDORS.includes(plAcct.provider) ? plAcct.provider : dash.pl().provider;
      return { ...plChat.view(distro, project, { chatId: query.chat_id, after: Number.isSafeInteger(after) && after >= 0 ? after : 0 }),
        provider, account_id: plId ?? plAcct?.account_id ?? null,
        ...(plAcct ? { account_label: plAcct.label } : {}),
        ...(plId ? { pl_bound: true } : {}),
        providers: PL_VENDORS };
    } },
    { method: "POST", path: "/api/pl/send", handler: ({ body }) => {
      bodyKeys(body, ["distro", "project", "text", "provider", "account_id", "confirmed"], "PL_BODY");
      const { distro, project } = plProject(body);
      if (closing) throw new HttpError(409, "PL_STOPPED");
      const plId = dash.projectAccounts(distro, project)?.pl ?? null;
      const rawPl = plId ? accounts.get(plId) : accounts.findLegacy(distro, dash.pl().provider);
      const currentProvider = rawPl && PL_VENDORS.includes(rawPl.provider) ? rawPl.provider : dash.pl().provider;
      const currentAccountId = plId ?? rawPl?.account_id ?? null;
      // B1-05: đối chiếu cả hãng lẫn account_id đang hiện trên màn; đổi liên kết thì trả 409.
      if (body.provider !== currentProvider) throw new HttpError(409, "PL_PROVIDER");
      if (Object.hasOwn(body, "account_id")) {
        if (body.account_id !== null && typeof body.account_id !== "string") throw new HttpError(400, "PL_BODY");
        if (body.account_id !== currentAccountId) throw new HttpError(409, "PL_ACCOUNT");
      }
      // C1201-01: tài khoản gốc (kể cả chưa ánh xạ legacy_seat) lẫn tài khoản bổ sung đều phải qua chốt $0.
      const plAcct = plId
        ? requireAccountReady(plId, { distro, role: "pl" })
        : requireLegacyReady(distro, currentProvider, { role: "pl" });
      const provider = plAcct ? plAcct.provider : dash.pl().provider;
      const plTarget = plAcct ?? accounts.findLegacy(distro, provider);
      assertNotLoggingIn({ distro, provider, account: plTarget, accountId: plTarget?.account_id });
      // Câu hỏi chỉ đi tới đúng hãng Owner đang thấy trên màn.
      if (body.provider !== provider) throw new HttpError(409, "PL_PROVIDER");
      try {
        // Tin bị chặn cứng thì báo chặn luôn, không hỏi rồi mới chặn.
        if (typeof body.text === "string") plChat.assertClean(body.text);
        askAgain(body, [body.text], project);
        plChat.send({ distro, project, text: body.text, provider, ...(plAcct ? { account: plAcct } : {}), ...dash.effectiveModels({ role: "pl" })[provider] });
      } catch (error) { throw /^PL_/.test(error.message) ? new HttpError(error.message === "PL_TEXT" ? 400 : 409, error.message) : error; }
      return { ok: true };
    } },
    { method: "POST", path: "/api/pl/stop", handler: async ({ body }) => {
      bodyKeys(body, ["distro", "project"], "PL_BODY");
      const { distro, project } = plProject(body);
      await plChat.stop(distro, project);
      return { ok: true };
    } },
    { method: "POST", path: "/api/pl/reset", handler: async ({ body }) => {
      bodyKeys(body, ["distro", "project"], "PL_BODY");
      const { distro, project } = plProject(body);
      await plChat.reset(distro, project);
      return { ok: true };
    } },
    { method: "PUT", path: "/api/pl/provider", handler: ({ body }) => dashCall(() => dash.setPl(body)) },
    { method: "POST", path: "/api/pl/draft", handler: ({ body }) => {
      if (body != null && Object.hasOwn(body, "plan")) throw new HttpError(409, "WO_PLAN_SERVER_ONLY");
      planGateFor({ project: body?.project, distro: body?.distro, wo_type: "build" }, "create");
      bodyKeys(body, ["distro", "project", "id", "title", "task", "tier", "allow", "kind", "queue", "confirmed"], "PL_BODY");
      const { distro, project } = plProject(body);
      const found = plChat.draft(distro, project, body.id);
      if (!found) throw new HttpError(404, "PL_DRAFT");
      if (found.draft.wo_id) {
        const existing = wos.get(found.draft.wo_id);
        throw new HttpError(409, "PL_DRAFT_USED", {
          already_handled: true,
          message: `Đã xử lý: đề xuất này đã tạo WO ${found.draft.wo_id}.`,
          wo: existing ? woView(existing) : { wo_id: found.draft.wo_id },
        });
      }
      const { title, task, tier, allow, kind } = body;
      if (typeof title !== "string") throw new HttpError(409, "WO_SPEC");
      try { plChat.assertClean([title, task, ...(Array.isArray(allow) ? allow : [])].join("\n")); }
      catch (error) { throw new HttpError(409, error.message); }
      // Đề xuất giữ nguyên là chữ của Trưởng dự án, đã qua bộ lọc; chỉ hỏi phần Owner sửa.
      const was = found.draft, globs = Array.isArray(allow) ? allow : [];
      askAgain(body, [title === was.title ? "" : title, task === was.task ? "" : task, ...globs.filter((glob) => !was.allow?.includes(glob))], body.project ?? found.draft.project);
      // queue: Owner bấm Xếp hàng. "#2" chỉ đề xuất thứ hai của cùng câu trả lời, nên đề xuất đó phải được giao trước.
      const after = body.queue !== true ? [] : found.draft.after.map((item) => {
        const id = item.startsWith("#") ? found.message.drafts[Number(item.slice(1)) - 1]?.wo_id : item;
        if (!id) throw new HttpError(409, "PL_DRAFT_AFTER");
        return id;
      });
      try {
        const wo = wos.create({
          wo_id: newWoId(title), project, distro, title, task, tier, allow, kind, after,
          ...(a22On ? { provenance: { origin: "pl_draft", verified: true, draft_id: body.id } } : {}),
        });
        plChat.linkDraft(distro, project, body.id, wo);
        return woView(wo);
      } catch (error) { throw woError(error); }
    } },
    // V1.7 R27, R28: thẻ Ngữ cảnh và ghi chú dự án.
    { method: "GET", path: "/api/wo/:id/context", handler: ({ params }) => dashCall(() => {
      const wo = mustWo(params.id), on = (plugin) => dash.plugins().some(({ id, on }) => id === plugin && on);
      const run = wo.runs?.findLast(({ role }) => role === "coder"), audit = wo.runs?.findLast(({ role }) => role === "auditor");
      const settings = dash.roles();
      return { wo_id: wo.wo_id, project: wo.project, title: woView(wo).title, kind: wo.kind ?? "", mode: settings.mode,
        // Lượt sắp tới sẽ dùng gì; lượt đã chạy thì theo run.
        next: Object.fromEntries(["coder", "auditor"].filter((role) => wo.roles?.[role]).map((role) =>
          [role, { provider: wo.roles[role], ...dash.effectiveModels({ kind: wo.kind, role, plain: wo.status === "running" && wo.plain_model })[wo.roles[role]] }])),
        run: run ? { provider: run.provider, started_at: run.started_at, model: run.model ?? "", effort: run.effort ?? "",
          lessons: run.lessons ?? null, code_map: Boolean(run.code_map) } : null,
        audit: audit ? { provider: audit.provider, model: audit.model ?? "", effort: audit.effort ?? "" } : null,
        lessons_on: on("lessons-top3"), code_map_on: on("code-map"), answer_rule: settings.auditor_answer_rule,
        rules: dash.effectiveRules(wo.project) };
    }) },
    { method: "GET", path: "/api/notes", handler: ({ query }) => {
      const { distro, project } = plProject(query);
      return notesCall(() => query.file !== undefined ? notes.read(distro, project, query.file)
        : query.q !== undefined ? { found: notes.search(distro, project, query.q) } : notes.list(distro, project));
    } },
    { method: "POST", path: "/api/notes", handler: ({ body }) => {
      bodyKeys(body, ["distro", "project", "title", "text", "confirmed"], "NOTES_BODY");
      const { distro, project } = plProject(body);
      return notesCall(() => notes.add(distro, project, body, () => askAgain(body, [body.title, body.text], project)));
    } },
    { method: "POST", path: "/api/notes/open", handler: ({ body }) => {
      bodyKeys(body, ["distro", "project"], "NOTES_BODY");
      const { distro, project } = plProject(body);
      return notesCall(() => { const dir = notes.ensure(distro, project); openFolder(dir); return { dir }; });
    } },
    // A29-1: người dùng đổi luật ở đây. Chỉ phiên giao diện gọi được; AI trong máy công ty không có mã phiên.
    { method: "GET", path: "/api/policy/app", handler: () => policyAppView() },
    { method: "PUT", path: "/api/policy/app", handler: ({ body }) => {
      bodyKeys(body, ["private_names", "private_drives", "base_rules", "billing", "rev"], "POLICY_BODY");
      const { rev, ...patch } = body;
      policyWrite(() => policies.setApp(patch, { rev }));
      return policyAppView();
    } },
    { method: "GET", path: "/api/policy/project", handler: ({ query }) => {
      const { distro, project } = plProject(query);
      return policyProjectView(distro, project);
    } },
    { method: "PUT", path: "/api/policy/project", handler: async ({ body }) => {
      bodyKeys(body, ["distro", "project", "values", "rev", "confirm"], "POLICY_BODY");
      const { distro, project } = plProject(body);
      const before = JSON.stringify(policies.mcpLines(distro));
      policyWrite(() => policies.setProject(distro, project, body.values, { rev: body.rev, confirm: body.confirm }));
      // Danh sách máy chủ MCP nằm trong tệp do root giữ của máy công ty: ghi lại ngay. Ghi hỏng thì lượt AI sau bị chặn ở bước kiểm máy.
      if (wsl.owns(distro) && JSON.stringify(policies.mcpLines(distro)) !== before) {
        const wrote = await lock.run(distro, () => wsl.applyManaged(distro)).catch(() => null);
        if (wrote?.code !== 0) throw new HttpError(502, "Đã lưu luật nhưng chưa ghi được vào máy công ty. Bấm Cập nhật cấu hình máy rồi thử lại.");
      }
      return policyProjectView(distro, project);
    } },
    { method: "GET", path: "/api/dash/history", handler: ({ query }) => {
      if (query.limit !== undefined && !/^[0-9]+$/.test(query.limit)) throw new HttpError(400, "DASH_BODY");
      const limit = query.limit === undefined ? undefined : Math.min(500, Number(query.limit));
      return { turns: history({ wos: wos.list(), limit, a24: a24On }) };
    } },
    { method: "GET", path: "/api/dash/roles", handler: ({ query }) => dashCall(() => {
      const settings = dash.roles();
      const extra = a24On
        ? { effective_models: { coder: dash.effectiveModels({ role: "coder" }), auditor: dash.effectiveModels({ role: "auditor" }) } }
        : {};
      return query.options === "1"
        ? { ...settings, ...extra, options: dash.roleOptions(settings.models) } : { ...settings, ...extra };
    }) },
    { method: "PUT", path: "/api/dash/roles", handler: ({ body }) => dashCall(() => dash.setRoles(body)) },
    { method: "GET", path: "/api/features", handler: () => features.view() },
    { method: "POST", path: "/api/features", handler: ({ body }) => {
      let patch;
      try { patch = validateFeaturesPatch(body); } catch {
        throw new HttpError(400, "Dữ liệu cài đặt tính năng không hợp lệ.");
      }
      if (closing) throw new HttpError(409, "Ứng dụng đang đóng, không thể đổi cài đặt lúc này.");
      if (hasAnyRunningWork()) {
        throw new HttpError(409, "Đang có đợt chạy cả loạt hoặc WO đang chạy. Hãy chờ chạy xong hoặc dừng trước khi thay đổi.");
      }
      // F111-02: tắt khi còn đợt mở thì đợt biến khỏi màn hình và WO của nó hiện như WO thường.
      const openAutoCount = patch.auto_tickets === false && autoStore ? autoStore.listOpenTickets().length : 0;
      if (openAutoCount) {
        throw new HttpError(409, `Còn ${openAutoCount} đợt chạy cả loạt chưa đóng. Hãy ghép, hoặc bấm “Đóng phiếu” cho từng đợt, rồi mới tắt.`);
      }
      let view;
      try { view = features.set(patch); } catch {
        throw new HttpError(409, "Không thể lưu tệp cài đặt tính năng.");
      }
      const summary = Object.entries(patch).map(([k, v]) => `${k}=${v ? "bat" : "tat"}`).join(", ");
      log({ level: "info", source: "features", msg: `Luu cai dat tinh nang: ${summary}` });
      return { ok: true, ...view };
    } },
    // A20-d: gán tài khoản theo (distro, project) và lọc hãng hỗ trợ cho từng vai.
    { method: "GET", path: "/api/dash/project-accounts", handler: ({ query }) => dashCall(() => {
      const { distro, project } = plProject(query);
      const list = accounts.list({ distro });
      return { distro, project, accounts: dash.projectAccounts(distro, project),
        supported: Object.fromEntries(Object.keys(ROLE_VENDORS).map((r) => [r, supportedRoleAccounts(r, list).map((a) => a.account_id)])) };
    }) },
    { method: "PUT", path: "/api/dash/project-accounts", handler: ({ body }) => dashCall(() => {
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "DASH_BODY");
      const { distro, project, ...rest } = body;
      plProject({ distro, project });
      return { distro, project, accounts: dash.setProjectAccounts(distro, project, rest, accounts) };
    }) },
    // A21-e: công tắc tuyến (dự án, hãng API) mặc định tắt và "Dùng credit API trước".
    { method: "GET", path: "/api/dash/project-api", handler: ({ query }) => dashCall(() => {
      const { distro, project } = plProject(query);
      const meta = projects.get(distro, project);
      return {
        distro, project, api: dash.projectApi(distro, project),
        no_api: Boolean(meta?.no_api || meta?.api_forbidden), data_class: meta?.data_class ?? null,
      };
    }) },
    { method: "PUT", path: "/api/dash/project-api", handler: ({ body }) => dashCall(() => {
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "DASH_BODY");
      const { distro, project, ...rest } = body;
      plProject({ distro, project });
      const meta = projects.get(distro, project);
      return { distro, project, api: dash.setProjectApi(distro, project, rest, { projectMeta: meta }) };
    }) },
    { method: "GET", path: "/api/dash/project-api-write", handler: ({ query }) => dashCall(() => {
      const { distro, project } = plProject(query);
      const meta = projects.get(distro, project);
      return {
        distro, project, api: dash.projectApiWrite(distro, project),
        no_api: Boolean(meta?.no_api || meta?.api_forbidden), data_class: meta?.data_class ?? null,
        a28: env.ORCHESTRA_A28 !== "0", defaults: PROJECT_API_WRITE_DEFAULTS,
      };
    }) },
    { method: "PUT", path: "/api/dash/project-api-write", handler: ({ body }) => dashCall(() => {
      if (env.ORCHESTRA_A28 === "0") throw new HttpError(409, "A28_DISABLED");
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "DASH_BODY");
      const { distro, project, ...rest } = body;
      plProject({ distro, project });
      const meta = projects.get(distro, project);
      return { distro, project, api: dash.setProjectApiWrite(distro, project, rest, { projectMeta: meta }) };
    }) },
    // A21-e: route cục bộ quản lý ghế rà bằng API (không lộ khóa, không tạo api-budget.sqlite khi chỉ đọc trạng thái lúc chưa bật).
    ...(() => {
      const apiProv = (p) => {
        if (!API_KEY_ALLOWED_PROVIDERS.includes(p)) throw new HttpError(400, "BUDGET_PROVIDER: hang API khong hop le");
        return p;
      };
      const apiErr = (e) => {
        if (e instanceof HttpError) return e;
        const status = Number.isInteger(e?.httpStatus) ? e.httpStatus
          : Number.isInteger(e?.status) ? e.status
            : e?.code === "BUDGET_INVALID_INPUT" ? 400 : 409;
        const code = typeof e?.code === "string" ? e.code : "";
        const msg = redactLog(String(e?.message ?? "API_REVIEW_ERROR"), redact);
        return new HttpError(status, code && !msg.startsWith(code) ? `${code}: ${msg}` : msg);
      };
      const apiSecCtx = () => ({
        liveKeys: apiKeys.redactionValues(),
        keyFingerprints: API_KEY_ALLOWED_PROVIDERS.map((q) => apiKeys.fingerprint(q)).filter(Boolean),
      });
      const fullStatus = () => readApiReviewStatus();
      return [
        { method: "GET", path: "/api/api-review/status", handler: () => fullStatus() },
        { method: "POST", path: "/api/api-review/:provider/key", handler: async ({ params, body }) => {
          const p = apiProv(params.provider);
          bodyKeys(body, ["key"], "API_KEY_BODY");
          try {
            const saved = await apiKeys.save(p, body.key);
            invalidateApiWalletCache();
            apiBudget?.onKeyChanged(p, "key_changed");
            refreshApiWalletCache();
            return { ok: true, provider: p, key_fingerprint: saved.key_fingerprint, key: apiKeys.status(p) };
          } catch (e) { throw apiErr(e); }
        } },
        { method: "DELETE", path: "/api/api-review/:provider/key", handler: ({ params }) => {
          const p = apiProv(params.provider);
          try {
            const res = apiKeys.remove(p);
            return { ok: true, provider: p, removed: res.removed, key: apiKeys.status(p) };
          } catch (e) { throw apiErr(e); }
        } },
        { method: "POST", path: "/api/api-review/:provider/verify", handler: async ({ params, body }) => {
          const p = apiProv(params.provider);
          bodyKeys(body ?? {}, ["expected_org_or_workspace_id"], "API_VERIFY_BODY");
          const rawExp = body?.expected_org_or_workspace_id;
          if (rawExp !== undefined && rawExp !== null && typeof rawExp !== "string") {
            throw new HttpError(400, "BUDGET_INVALID_INPUT: dinh danh to chuc/workspace khong hop le");
          }
          const exp = typeof rawExp === "string" && rawExp.trim() ? rawExp.trim() : null;
          if (exp !== null && !isValidOrgOrWorkspaceId(p, exp, apiSecCtx())) {
            throw new HttpError(400, "BUDGET_INVALID_INPUT: dinh danh to chuc/workspace sai dinh dang hoac giong khoa API");
          }
          try {
            return await ensureApiReview().reviewer.verifyKey({ provider: p, expectedOrgOrWorkspaceId: exp });
          } catch (e) { throw apiErr(e); }
        } },
        { method: "POST", path: "/api/api-review/:provider/budget", handler: ({ params, body }) => {
          const p = apiProv(params.provider);
          bodyKeys(
            body,
            ["org_or_workspace_id", "period_id", "credit_usd", "expires_at", "turn_cap_usd", "daily_cap_usd", "start_new_period"],
            "API_BUDGET_BODY",
          );
          const secCtx = apiSecCtx();
          const rawOrg = typeof body.org_or_workspace_id === "string" ? body.org_or_workspace_id.trim() : "";
          const rawPeriod = typeof body.period_id === "string" ? body.period_id.trim() : "";
          if (!isValidOrgOrWorkspaceId(p, rawOrg, secCtx)) {
            throw new HttpError(400, "BUDGET_INVALID_INPUT: org_or_workspace_id sai dinh dang hoac giong khoa API");
          }
          if (!isValidPeriodId(rawPeriod, secCtx)) {
            throw new HttpError(400, "BUDGET_INVALID_INPUT: period_id sai dinh dang hoac giong khoa API");
          }
          try {
            const r = ensureApiReview().budget.configurePeriod(p, {
              ...body, org_or_workspace_id: rawOrg, period_id: rawPeriod,
            });
            refreshApiWalletCache();
            return { ok: true, ...r, status: fullStatus().providers[p] };
          } catch (e) { throw apiErr(e); }
        } },
        // D21-08: tach thao tac mo ky credit moi khoi viec sua thong tin ky hien hanh.
        { method: "POST", path: "/api/api-review/:provider/new-period", handler: ({ params, body }) => {
          const p = apiProv(params.provider);
          bodyKeys(
            body,
            ["org_or_workspace_id", "period_id", "credit_usd", "expires_at", "turn_cap_usd", "daily_cap_usd"],
            "API_BUDGET_BODY",
          );
          const secCtx = apiSecCtx();
          const rawOrg = typeof body.org_or_workspace_id === "string" ? body.org_or_workspace_id.trim() : "";
          const rawPeriod = typeof body.period_id === "string" ? body.period_id.trim() : "";
          if (!isValidOrgOrWorkspaceId(p, rawOrg, secCtx)) {
            throw new HttpError(400, "BUDGET_INVALID_INPUT: org_or_workspace_id sai dinh dang hoac giong khoa API");
          }
          if (!isValidPeriodId(rawPeriod, secCtx)) {
            throw new HttpError(400, "BUDGET_INVALID_INPUT: period_id sai dinh dang hoac giong khoa API");
          }
          try {
            const r = ensureApiReview().budget.openNewPeriod(p, {
              ...body, org_or_workspace_id: rawOrg, period_id: rawPeriod,
            });
            refreshApiWalletCache();
            return { ok: true, ...r, status: fullStatus().providers[p] };
          } catch (e) { throw apiErr(e); }
        } },
        // C21-01: lưu xác nhận chính sách lưu dữ liệu theo từng hãng; bỏ chọn sẽ tắt tuyến ngay.
        { method: "POST", path: "/api/api-review/:provider/policy", handler: ({ params, body }) => {
          const p = apiProv(params.provider);
          bodyKeys(body, ["verified"], "API_POLICY_BODY");
          if (typeof body.verified !== "boolean") throw new HttpError(400, "API_POLICY_BODY");
          try {
            const saved = dash.setApiPolicy(p, body.verified);
            if (!body.verified) apiBudget?.setEnabled(p, false);
            return { ok: true, ...saved, status: fullStatus().providers[p] };
          } catch (e) { throw apiErr(e); }
        } },
        { method: "POST", path: "/api/api-review/:provider/model", handler: ({ params, body }) => {
          const p = apiProv(params.provider);
          bodyKeys(body, ["model"], "API_MODEL_BODY");
          if (typeof body.model !== "string") throw new HttpError(400, "API_MODEL_BODY");
          const trimmed = body.model.trim();
          const allowedModels = fullStatus().providers[p]?.pricing?.models ?? [];
          if (trimmed && allowedModels.length && !allowedModels.includes(trimmed)) {
            throw new HttpError(409, `API_MODEL_INVALID: model '${trimmed}' khong co trong bang gia ${p}`);
          }
          try {
            const saved = dash.setApiModel(p, trimmed);
            return { ok: true, ...saved, status: fullStatus().providers[p] };
          } catch (e) { throw apiErr(e); }
        } },
        { method: "POST", path: "/api/api-review/:provider/confirm-billing", handler: ({ params, body }) => {
          const p = apiProv(params.provider);
          bodyKeys(body, ["guard"], "API_BILLING_BODY");
          const fp = apiKeys.fingerprint(p);
          if (!fp) throw new HttpError(409, "API_KEY_MISSING: chua luu khoa API cho hang nay");
          try {
            const r = ensureApiReview().budget.confirmBillingGuard(p, { keyFingerprint: fp, guard: body.guard });
            return { ok: true, ...r, status: fullStatus().providers[p] };
          } catch (e) { throw apiErr(e); }
        } },
        { method: "POST", path: "/api/api-review/:provider/enable", handler: ({ params, body }) => {
          const p = apiProv(params.provider);
          bodyKeys(body, ["enabled", "clear_kill_switch"], "API_ENABLE_BODY");
          if (typeof body.enabled !== "boolean") throw new HttpError(400, "API_ENABLE_BODY");
          try {
            const { budget } = ensureApiReview();
            const fp = apiKeys.fingerprint(p);
            if (body.enabled && dash.apiPolicy()[p] !== true) {
              const st = budget.status(p, { keyFingerprint: fp });
              if (!st.pricing.ok) throw new HttpError(409, `${st.pricing.code}: ${st.pricing.message}`);
              if (!st.period.ok) throw new HttpError(409, `${st.period.code}: ${st.period.message}`);
              if (!st.org_verify.ok) throw new HttpError(409, `${st.org_verify.code}: ${st.org_verify.message}`);
              if (!st.billing_confirm.ok) throw new HttpError(409, `${st.billing_confirm.code}: ${st.billing_confirm.message}`);
              if (st.kill_switch && body.clear_kill_switch !== true) {
                throw new HttpError(409, "BUDGET_KILL_SWITCH: Kenh dang khoa (Tat ngay).");
              }
              throw new HttpError(409, `API_POLICY_UNVERIFIED: chua xac nhan chinh sach luu du lieu API cua ${p}`);
            }
            const r = budget.setEnabled(p, body.enabled, { keyFingerprint: fp, clearKillSwitch: body.clear_kill_switch === true });
            return { ok: true, ...r, status: fullStatus().providers[p] };
          } catch (e) { throw apiErr(e); }
        } },
        { method: "POST", path: "/api/api-review/:provider/kill-switch", handler: ({ params, body }) => {
          const p = apiProv(params.provider);
          bodyKeys(body ?? {}, ["reason"], "API_KILL_BODY");
          const reason = typeof body?.reason === "string" && body.reason.trim() ? body.reason.trim() : "owner_kill_switch";
          try {
            const r = ensureApiReview().budget.killSwitch(p, reason);
            return { ok: true, ...r, status: fullStatus().providers[p] };
          } catch (e) { throw apiErr(e); }
        } },
        { method: "POST", path: "/api/api-review/reconcile/:id", handler: ({ params, body }) => {
          bodyKeys(body, ["actual_usd", "note", "apply_to_current_period"], "API_RECONCILE_BODY");
          if (!apiBudget) throw new HttpError(404, "BUDGET_NOT_FOUND");
          try {
            const r = apiBudget.reconcileUnsettled(params.id, body);
            refreshApiWalletCache();
            return r;
          } catch (e) { throw apiErr(e); }
        } },
      ];
    })(),
    { method: "PUT", path: "/api/dash/trial", handler: ({ body }) => dashCall(() => dash.setTrial(body)) },
    { method: "GET", path: "/api/dash/plugins", handler: () => dashCall(() => ({ plugins: dash.plugins() })) },
    { method: "PUT", path: "/api/dash/plugins/:id",
      handler: ({ params, body }) => {
        bodyKeys(body, ["on"], "DASH_BODY");
        if (typeof body.on !== "boolean") throw new HttpError(400, "DASH_BODY");
        return dashCall(() => dash.setPlugin(params.id, body.on));
      } },
    { method: "GET", path: "/api/dash/rules/:project",
      handler: ({ params }) => dashCall(() => {
        const rules = dash.effectiveRules(params.project);
        const backlog = dash.backlog(params.project, { status: "open" });
        return backlog.length ? { rules, backlog } : { rules };
      }) },
    { method: "PUT", path: "/api/dash/rules/:project",
      handler: ({ params, body }) => {
        bodyKeys(body, ["rules"], "DASH_BODY");
        return dashCall(() => ({ rules: dash.setRules(params.project, body.rules) }));
      } },
    { method: "GET", path: "/api/dash/backlog/:project",
      handler: ({ params, query }) => dashCall(() => {
        if (query.distro !== undefined && (typeof query.distro !== "string" || !NAME_RE.test(query.distro))) {
          throw new HttpError(400, "DASH_DISTRO");
        }
        const backlog = dash.backlog(params.project, {
          ...(query.distro ? { distro: query.distro } : {}),
          ...(query.status ? { status: query.status } : {}),
        });
        return { project: params.project, backlog };
      }) },
    { method: "POST", path: "/api/dash/backlog/:project/:id/status",
      handler: ({ params, body }) => {
        bodyKeys(body, ["status"], "DASH_BODY");
        return dashCall(() => {
          const current = dash.backlog(params.project).find((entry) => entry.id === params.id);
          if (current && current.status === body.status) {
            return { item: current, already_handled: true, message: "Đã xử lý: mục này đã ở trạng thái hiện tại." };
          }
          const item = dash.setBacklogItemStatus(params.project, params.id, body.status);
          emit({ type: "backlog", project: params.project, id: params.id });
          return { item };
        });
      } },
    { method: "GET", path: "/api/dash/cli-drift", handler: async ({ query }) => {
      const { distro } = query;
      if (typeof distro !== "string" || !NAME_RE.test(distro)) throw new HttpError(400, "DASH_DISTRO");
      if (!wsl.owns(distro)) throw new HttpError(404, "DASH_DISTRO");
      try {
        return { distro, clis: await lock.run(distro, () => wsl.cliDrift(distro)) };
      } catch (error) {
        if (error instanceof HttpError) throw error;
        if (/^NOT_OWNED\b/.test(error.message ?? "")) throw new HttpError(404, "DASH_DISTRO");
        if (/^DISTRO_IDENTITY\b/.test(error.message ?? "")) throw new HttpError(409, error.message);
        if (/^CLI_DRIFT_FAILED\b/.test(error.message ?? "")) throw new HttpError(502, error.message);
        throw error;
      }
    } },
    { method: "GET", path: "/api/lessons", handler: async ({ query }) => {
      const { project, status } = query;
      if (!validProject(project) || (status !== undefined && !["draft", "approved", "rejected"].includes(status))) {
        throw new HttpError(400, "KAIZEN_QUERY");
      }
      const distro = lessonDistro(query.distro);
      return { lessons: await dashCall(() => listLessons({ run: wslRun, distro, project, status })) };
    } },
    // server.mjs yêu cầu token phiên Owner và Origin của giao diện cho POST.
    { method: "POST", path: "/api/lessons/:id/status", handler: ({ params, body }) => {
      const { id } = params;
      bodyKeys(body, ["distro", "status"], "KAIZEN_STATUS");
      const { status } = body;
      if (!id.trim() || id.length > 128 || id.includes("\0") || !["approved", "rejected"].includes(status)) {
        throw new HttpError(400, "KAIZEN_STATUS");
      }
      const distro = lessonDistro(body.distro);
      return dashCall(() => setLessonStatus({ run: wslRun, distro, id, status }));
    } },
    { method: "GET", path: "/api/projects", handler: () => ({ projects: projects.list()
      .filter((entry) => !entry.git_trust_only).map(({ git_trust, ...entry }) => entry) }) },
    // A25-3: summary đứng trước :id để không bị hiểu là tên dự án.
    { method: "GET", path: "/api/projects/summary", handler: () => {
      const names = [...new Set(projects.list().filter((entry) => !entry.git_trust_only).map(({ name }) => name))];
      const rows = names.map(registeredOverview).filter(Boolean).map((entry) => {
        const { projectWos, urgent, seatsBlocked } = overviewSource(entry);
        const { state } = overviewState(entry);
        const items = waitingItems(projectWos, urgent);
        const stage = { started_at: state?.stage_started_at ?? null, est_days: state?.est_days ?? null };
        return { name: entry.name, distro: entry.distro, stage: state?.stage ?? null,
          health: projectHealth({ items, wos: projectWos, seatsBlocked, stage, now: now() }),
          waiting: items.length, top_action: topAction(items) };
      });
      rows.sort((a, b) => Number(b.waiting > 0) - Number(a.waiting > 0) || a.name.localeCompare(b.name));
      return { projects: rows };
    } },
    { method: "GET", path: "/api/projects/:id/overview", handler: ({ params, query }) => {
      const entry = registeredOverview(params.id);
      if (!entry) throw new HttpError(404, "Không tìm thấy dự án.");
      const activity = projectOverview.view(params.id, { refresh: query.refresh === "1" });
      const { projectWos, urgent, spend, seatsBlocked } = overviewSource(entry);
      const { state, decisions, handoffReady } = overviewState(entry);
      const through = activity.events.reduce((max, { id }) => Math.max(max, id), 0);
      const blocks = projectBlocks({ entry, wos: projectWos, urgent, active: activeTurns, activity, state, decisions, spend,
        seatsBlocked, handoffReady, seatName: overviewSeatName, now: now(),
        accountName: (id) => { const label = accounts.get(id)?.label; return typeof label === "string" && label.trim() ? redact(label) : null; } });
      // Ghi các mốc đã trả chỉ khi đã dựng xong phản hồi (OpenAI API rà A25-3).
      if (through) {
        const returned = overviewReturned.get(params.id) ?? new Set();
        for (const { id } of activity.events) returned.add(id);
        while (returned.size > 1000) returned.delete(returned.values().next().value);
        overviewReturned.set(params.id, returned);
      }
      return { ...blocks, seen_through: through || null };
    } },
    // Chỉ tiến con trỏ tới mốc app đã trả cho dự án này trong phiên app đang chạy.
    { method: "POST", path: "/api/projects/:id/overview/seen", handler: ({ params, body }) => {
      bodyKeys(body, ["through"], "PROJECT_SEEN_BODY");
      const entry = registeredOverview(params.id);
      if (!entry) throw new HttpError(404, "Không tìm thấy dự án.");
      // Chỉ nhận đúng một ID sự kiện app đã trả cho dự án này trong phiên app đang chạy.
      const returned = overviewReturned.get(params.id);
      if (!Number.isSafeInteger(body.through) || body.through < 1 || !returned?.has(body.through)) {
        throw new HttpError(409, "PROJECT_SEEN_RANGE");
      }
      const data = projectData(entry);
      if (!data) throw new HttpError(409, "PROJECT_UNAVAILABLE");
      return { ok: data.store.markSeen(body.through, body.through) };
    } },
    { method: "GET", path: "/api/projects/:id/plan", handler: ({ params }) => {
      const options = reviewOptions(planProject(params.id, { requireIntake: false }));
      const withoutIdentity = ({ distro_identity, ...row }) => row;
      try {
        const intake = options.store.intake();
        const { rounds, answers } = options.store.k2();
        const turns = options.store.turns();
        return { intake: intake && withoutIdentity(intake),
          k2: { rounds: rounds.map(withoutIdentity), answers: answers.map(withoutIdentity) },
          turns: turns && { ...turns, rows: turns.rows.map(withoutIdentity) }, size: options.store.state().size ?? null, one_reviewer: projectPolicy(params.id).plan_reviewers !== "auto", review: reviewView(planGateState(options), options),
          steps: planSteps(options), running: planRunning(params.id) };
      } catch (error) { throw planError(error); }
    } },
    { method: "POST", path: "/api/projects/:id/k1", handler: ({ params, body }) => {
      bodyKeys(body, ["goal_text"], "PLAN_TEXT");
      const row = requirePlanStore(params.id).writeIntake(body);
      if (!row) throw new HttpError(400, "PLAN_TEXT");
      return row;
    } },
    { method: "POST", path: "/api/projects/:id/k2/answer", handler: ({ params, body }) => {
      bodyKeys(body, ["round", "answers"], "PLAN_K2_ANSWER");
      const row = requirePlanStore(params.id).appendK2Answer(body);
      if (!row) throw new HttpError(409, "PLAN_K2_ANSWER");
      return row;
    } },
    { method: "POST", path: "/api/projects/:id/plan/wo", handler: ({ params, body }) => {
      bodyKeys(body, ["title"], "PLAN_WO_BODY");
      if (!Object.hasOwn(body, "title") || !isCleanProjectText(body.title, redact)) throw new HttpError(400, "PLAN_WO_BODY");
      const { entry, identity } = planProject(params.id);
      const tier = entry.tier ?? (entry.data_class === "PUBLIC" ? "green" : "yellow");
      try {
        const wo = wos.create({ wo_id: newWoId(body.title), project: entry.name, distro: entry.distro,
          title: body.title, tier, task: PLAN_TASK, allow: ["plan/**"] }, { source: "plan_route" });
        return woView(savePlanWo(wos, wo, { distro_identity: identity.distro_identity }));
      } catch { throw new HttpError(409, "PLAN_WO_CREATE"); }
    } },
    // A26-0b (K4): Owner nhập URL repo GitHub công khai và commit; chỉ app tải, bung, lọc và cất ngoài workspace.
    { method: "GET", path: "/api/projects/:id/quarantine", handler: ({ params }) => quarantineCall(params.id, () => ({
      repos: listRepos(dataDir, params.id, quarantineAcl), selected: selectedRepos(dataDir, params.id, quarantineAcl),
      limits: { repos: 5, selected: 2 },
    })) },
    { method: "POST", path: "/api/projects/:id/quarantine/fetch", handler: ({ params, body }) => quarantineCall(params.id, async () => {
      if (quarantineBusy.has(params.id)) throw new HttpError(409, "QUARANTINE_BUSY");
      quarantineBusy.add(params.id);
      try { return await quarantineFetch(dataDir, params.id, body, { ...quarantineAcl, ...(quarantineFetcher ? { fetch: quarantineFetcher } : {}) }); }
      finally { quarantineBusy.delete(params.id); }
    }) },
    { method: "POST", path: "/api/projects/:id/quarantine/select", handler: ({ params, body }) => quarantineCall(params.id, () => {
      bodyKeys(body, ["ids"], "QUARANTINE_SELECT");
      return selectRepos(dataDir, params.id, body.ids, quarantineAcl);
    }) },
    { method: "POST", path: "/api/projects/:id/quarantine/:rid/delete", handler: ({ params, body }) => quarantineCall(params.id, () => {
      bodyKeys(body, ["confirm"], "QUARANTINE_BODY");
      if (body.confirm !== params.rid) throw new HttpError(400, "QUARANTINE_CONFIRM");
      // removeRepo bỏ luôn id khỏi lựa chọn, dưới cùng khóa kho (OpenAI API rà 0b).
      const removed = removeRepo(dataDir, params.id, params.rid, quarantineAcl);
      return removed;
    }) },
    { method: "POST", path: "/api/projects/:id/plan/wo/:wo_id/run", handler: ({ params, body, req }) => {
      bodyKeys(body, [], "PLAN_WO_BODY");
      return runProjectPlan(params.id, params.wo_id, { pilotId: req?.pilot });
    } },
    { method: "POST", path: "/api/projects/:id/k2/round", handler: ({ params, body }) => {
      bodyKeys(body, [], "PLAN_K2_BODY");
      return runProjectPlan(params.id);
    } },
    { method: "POST", path: "/api/projects/:id/plan/stop", handler: async ({ params, body }) => {
      bodyKeys(body, [], "PLAN_STOP_BODY");
      const { distro } = planProject(params.id);
      const run = woStops.get(distro);
      // Chỉ lượt kế hoạch: WO chạy tay cùng dự án có nút riêng.
      if (!run?.plan || run.project !== params.id) throw new HttpError(409, "PLAN_NOT_RUNNING");
      run.abort.abort();
      return { ok: true, mandate_stopped: await stopMandate(distro, params.id) };
    } },
    { method: "POST", path: "/api/projects/:id/plan/k7", handler: ({ params, body, req }) => {
      bodyKeys(body, [], "PLAN_K7_BODY");
      return runProjectPlan(params.id, undefined, { k7: true, pilotId: req?.pilot });
    } },
    { method: "POST", path: "/api/projects/:id/plan/approval-card", handler: ({ params, body, req }) => {
      bodyKeys(body, ["action"], "PLAN_APPROVAL_BODY");
      if (!["approve", "approve-change", "design"].includes(body.action)) throw new HttpError(400, "PLAN_APPROVAL_BODY");
      const session = approvalSession(req);
      return withPlanLock(params.id, (options) => body.action === "design"
        ? designCard(options, session) : approvalCard(options, body.action, session));
    } },
    { method: "POST", path: "/api/projects/:id/plan/design/complete", handler: completeDesign },
    { method: "POST", path: "/api/projects/:id/plan/build-wo", handler: buildPlanWo },
    { method: "POST", path: "/api/projects/:id/plan/acceptance-wo", handler: createAcceptanceWo },
    { method: "POST", path: "/api/projects/:id/plan/acceptance/pin", handler: pinAcceptance },
    { method: "POST", path: "/api/projects/:id/plan/acceptance/red", handler: runAcceptance(true) },
    { method: "POST", path: "/api/projects/:id/plan/green", handler: runAcceptance(false) },
    { method: "POST", path: "/api/projects/:id/plan/approve", handler: approvePlan("approve") },
    { method: "POST", path: "/api/projects/:id/plan/approve-change", handler: approvePlan("approve-change") },
    { method: "PUT", path: "/api/projects/:id/size", handler: ({ params, body }) => {
      bodyKeys(body, ["size"], "PLAN_SIZE_INPUT");
      if (!PLAN_SIZES.includes(body.size)) throw new HttpError(400, "PLAN_SIZE_INPUT");
      return withPlanLock(params.id, ({ store }) => store.setPlanSize(body.size));
    } },
    { method: "GET", path: "/api/projects/:id/documents/:doc_id", handler: ({ params }) => {
      const entry = registeredOverview(params.id);
      if (!entry) throw new HttpError(404, "Không tìm thấy dự án.");
      let text = "";
      if (params.doc_id === "handoff") {
        try {
          const context = projectData(entry);
          if (context) text = projectHandoffDocument({ ...context, redact });
        } catch { /* Tài liệu chưa đủ điều kiện để hiện. */ }
      }
      // plan và spec chưa có nguồn đăng ký trước A26: trả trạng thái cố định, 0 byte nội dung.
      return { text, message: text ? null : params.doc_id === "plan" || params.doc_id === "spec"
        ? "Dự án chưa đăng ký tài liệu này." : "Tài liệu chưa có hoặc chưa thể mở an toàn." };
    } },
    { method: "POST", path: "/api/projects", handler: async ({ body }) => {
      bodyKeys(body, ["distro", "name", "data_class"], "PROJECT_BODY");
      const { distro, name, data_class } = body;
      if (!validProject(name)) throw new HttpError(400, "PROJECT_NAME");
      if (!PROJECT_DATA_CLASSES.includes(data_class)) throw new HttpError(400, "PROJECT_DATA_CLASS");
      if (typeof distro !== "string" || !wsl.owns(distro)) throw new HttpError(404, "PROJECT_DISTRO");
      const project = { distro, name, data_class };
      const added = await lock.run(distro, () => projects.register(project, async () => {
        await requireDistroIdentity(distro);
        if (approvedGitTrust(distro, name)?.hash) await requireGitTrust(distro, name);
        const result = await wslRun(["-d", distro, "-u", "seat", "--cd", "/", "-e",
          "/bin/sh", "-c", REGISTER_PROJECT_SCRIPT, "sh", name], { timeoutMs: 30000 })
          .catch(() => null);
        if (result?.code === 11) throw new HttpError(409, "PROJECT_SYMLINK");
        if (result?.code === 12) throw new HttpError(409, "PROJECT_REPO");
        if (result?.code === 13) throw new HttpError(409, "PROJECT_CLI_CONFIG");
        if (result?.code !== 0 || !/^PROJECT_READY=1\r?$/m.test(result.out)) {
          throw new HttpError(502, "PROJECT_GIT");
        }
        return readGitTrust(distro, name);
      })).catch((error) => { throw woError(error); });
      if (!added) throw new HttpError(409, "PROJECT_DUPLICATE");
      return project;
    } },
    ...["GET", "POST"].map((method) => ({
      method, path: "/api/projects/:distro/:name/git-trust",
      handler: async ({ params: { distro, name }, body }) => {
        if (!validProject(name)) throw new HttpError(400, "PROJECT_NAME");
        if (!wsl.owns(distro)) throw new HttpError(404, "PROJECT_DISTRO");
        if (method === "POST") {
          bodyKeys(body, ["confirm", "hash"], "WO_GIT_TRUST");
          if (body.confirm !== name || typeof body.hash !== "string" || !/^[a-f0-9]{64}$/.test(body.hash)) {
            throw new HttpError(409, "WO_GIT_TRUST");
          }
        }
        if (closing || woStarts.has(distro)) throw new HttpError(409, "WO_BUSY");
        try {
          return await lock.run(distro, async () => {
            await requireDistroIdentity(distro);
            const current = await readGitTrust(distro, name);
            const approved = approvedGitTrust(distro, name);
            const changed = gitTrustChanges(approved, current);
            if (method === "GET") return { hash: current.hash, changed, first: !approved?.hash };
            if (body.hash !== current.hash) throw new HttpError(409, "WO_GIT_TRUST");
            projects.approve(distro, name, current);
            return { hash: current.hash, changed: [] };
          });
        } catch (error) { throw woError(error); }
      },
    })),
    { method: "GET", path: "/api/wo", handler: () => ({ wos: wos.list().map(woView) }) },
    { method: "GET", path: "/api/wo/:id", handler: async ({ params, query }) => {
      const wo = mustWo(params.id);
      if (query.diff !== "1") return woView(wo);
      if (wo.status === "running") return { ...woView(wo), diff: null };
      if (closing || woStarts.has(wo.distro)) throw new HttpError(409, "WO_BUSY");
      if (!wsl.owns(wo.distro)) return { ...woView(wo), diff: null };
      await recovery;
      if (closing || woStarts.has(wo.distro)) throw new HttpError(409, "WO_BUSY");
      return lock.run(wo.distro, async () => {
        const stored = mustWo(params.id);
        const view = woView(stored);
        const sha = /^[0-9a-f]{40}$/;
        if (stored.status === "running" || !validProject(stored.project) || hasPendingWoCleanup(stored.distro)) {
          return { ...view, diff: null };
        }
        await requireWoIdentity(stored);
        try { await requireGitTrust(stored.distro, stored.project); }
        catch (error) { throw woError(error); }
        if (!stored.branch_created || typeof stored.base !== "string" || stored.base.length !== 40
            || !sha.test(stored.base) || stored.violations?.some(({ reason }) => reason === "git_config_write")) {
          return { ...view, diff: null };
        }
        const cwd = "/home/seat/work/" + stored.project;
        const ref = "refs/heads/feat/" + params.id;
        const git = (args) => wos.git(stored.distro, ["--git-dir=" + cwd + "/.git", "--work-tree=" + cwd, ...args], { cwd });
        try {
          const tip = woMergeHead(stored) ?? stored.audited_head ?? stored.reviewed_head ?? (await git(["rev-parse", "--verify", ref])).out.trim();
          if (typeof tip !== "string" || tip.length !== 40 || !sha.test(tip)) return { ...view, diff: null };
          const { code, out } = await git(["diff", "--no-ext-diff", "--no-textconv", "--text",
            "--no-color", "--ignore-submodules=all", stored.base, tip, "--"]);
          if (code !== 0) return { ...view, diff: null };
          const bytes = Buffer.from(redact(stripVTControlCharacters(out.replaceAll("\0", ""))));
          const limit = 48 * 1024;
          const diff = bytes.length <= limit ? bytes.toString("utf8")
            : new StringDecoder("utf8").write(bytes.subarray(0, limit)) + "\n[Diff đã cắt]";
          return { ...view, diff };
        } catch {
          return { ...view, diff: null };
        }
      });
    } },
    { method: "POST", path: "/api/wo", handler: ({ body }) => {
      if (body != null && Object.hasOwn(body, "plan")) throw new HttpError(409, "WO_PLAN_SERVER_ONLY");
      if (body != null && Object.hasOwn(body, "wo_type")) throw new HttpError(409, "WO_TYPE_SERVER_ONLY");
      planGateFor({ project: body?.project, distro: body?.distro, wo_type: "build" }, "create");
      woDistro(body?.distro);
      const { confirmed, ...spec } = body ?? {};
      if (a22On && Object.hasOwn(spec, "provenance")) throw new HttpError(409, "AUTO_PROVENANCE");
      askAgain({ confirmed }, Object.values(spec).flat(), spec.project);
      try {
        return woView(wos.create(a22On ? { ...spec, provenance: { origin: "owner", verified: true } } : spec));
      } catch (error) { throw woError(error); }
    } },
    { method: "GET", path: "/api/notifications", handler: () => dashCall(() => dash.notifications()) },
    { method: "PUT", path: "/api/notifications", handler: ({ body }) => {
      bodyKeys(body, ["enabled"], "NOTIFY_BODY");
      return dashCall(() => dash.setNotifications(body));
    } },
    { method: "POST", path: "/api/notifications/claim", handler: ({ body }) => {
      bodyKeys(body, ["key"], "NOTIFY_BODY");
      const key = typeof body.key === "string" ? body.key.trim() : "";
      if (!key || key.length > 240 || key.includes("\0")) throw new HttpError(400, "NOTIFY_BODY");
      if (notifyClaimed.has(key)) return { claimed: false };
      if (notifyClaimed.size >= 2000) notifyClaimed.delete(notifyClaimed.values().next().value);
      notifyClaimed.add(key);
      return { claimed: true };
    } },
    { method: "POST", path: "/api/wo/:id/run", handler: ({ req, params, body }) => {
      const wo = mustWo(params.id);
      planGateFor(wo, "run");
      if (woTypeOf(wo) === "plan") throw new HttpError(409, "PLAN_WO_USE_PLAN_ROUTE");
      if (autoRunner?.isWoLocked(wo.wo_id)) throw new HttpError(409, "WO_AUTO_LOCKED");
      const distro = woDistro(wo.distro);
      if (closing) throw new HttpError(409, "WO_BUSY");
      const expected = readExpected(body, req);
      const hasExpected = expected.status !== undefined || expected.runs !== undefined;
      if (hasExpected && (woStartIds.get(distro) === wo.wo_id || wo.status === "running"
          || (expected.status !== undefined && wo.status !== expected.status)
          || (expected.runs !== undefined && (wo.runs ?? []).length !== expected.runs))) {
        return handledWoReply(wo, wo.status === "running" || woStartIds.get(distro) === wo.wo_id
          ? "Đã xử lý: WO này đang chạy." : "");
      }
      const reaudit = body?.reaudit === true;
      const canReauditReady = reaudit && ((a24On && wo.status === "ready") || wo.status === "ready_unreviewed") && wos.needsMergeReaudit(wo);
      if (!canReauditReady && ["ready", "ready_backlog", "ready_unreviewed", "merged", "discarded"].includes(wo.status)) return handledWoReply(wo);
      const resume = body?.resume === true;
      if (woStarts.has(distro) || autoRunner?.hasActiveDistro(distro)) throw new HttpError(409, "WO_BUSY");
      if (!canReauditReady && !canRunWo(wo, { resume })) throw new HttpError(409, "WO_RUN_REFUSED");
      if (reaudit && !canReauditReady && !canRestartAudit(wo)
          && !(wo.status === "wait" && wo.stop_cause === "audit_evidence_missing" && wo.resume)) throw new HttpError(409, "WO_RUN_REFUSED");
      const { waiting, lost } = wos.afterOf(wo);
      if (waiting.length || lost.length) throw new HttpError(409, "WO_AFTER_WAIT: " + [...waiting, ...lost].join(", "));
      return startWo(wo, {
        resume: canReauditReady ? false : resume, reaudit,
        drop: typeof body?.drop === "string" ? body.drop : "", expected,
      });
    } },
    // A2-07 & B2-04: thử thu hồi lại staging đang chờ của WO và chạy tiếp từ đúng bước.
    // A30-2: dừng một WO chạy tay. Việc của phiếu tự chạy dừng bằng nút của phiếu.
    { method: "POST", path: "/api/wo/:id/stop", handler: async ({ params, body }) => {
      bodyKeys(body, [], "WO_BODY");
      const wo = mustWo(params.id);
      if (autoRunner?.isWoLocked(wo.wo_id)) throw new HttpError(409, "WO_AUTO_LOCKED");
      const distro = woDistro(wo.distro);
      const run = woStops.get(distro);
      const mine = run?.woId === wo.wo_id;
      if (!mine && wo.status !== "running") throw new HttpError(409, "WO_NOT_RUNNING");
      // Cắt đúng lượt đang thấy trước mọi chỗ chờ: giấy lỗi hay chậm cũng không được để lượt chạy tiếp.
      if (mine) run.abort.abort();
      // Chờ cả hai cùng lúc: bên nào lỗi cũng được bắt, và lỗi thu hồi giấy không bỏ rơi lệnh dừng.
      const [halted, revoked] = await Promise.allSettled([wos.stop(wo.wo_id), stopMandate(distro, wo.project)]);
      for (const done of [halted, revoked]) if (done.status === "rejected") throw done.reason;
      return { ok: true, mandate_stopped: revoked.value };
    } },
    { method: "POST", path: "/api/wo/:id/recover", handler: ({ req, params, body }) => {
      bodyKeys(body, [], "WO_RECOVER_BODY");
      const wo = mustWo(params.id);
      planGateFor(wo, "recover");
      if (woTypeOf(wo) === "plan") throw new HttpError(409, "PLAN_WO_USE_PLAN_ROUTE");
      const recoverOnly = Boolean(autoRunner?.isWoLocked(wo.wo_id));
      if (recoverOnly && !canRecoverWoStage(wo)) throw new HttpError(409, "WO_AUTO_LOCKED");
      const distro = woDistro(wo.distro);
      if (closing) throw new HttpError(409, "WO_BUSY");
      const expected = readExpected(body, req);
      if (woStartIds.get(distro) === wo.wo_id || wo.status === "running" || wo.stop_cause === "stage_recovered"
          || (expected.status === "blocked" && !canRecoverWoStage(wo))) {
        return handledWoReply(wo, wo.status === "running" || woStartIds.get(distro) === wo.wo_id
          ? "Đã xử lý: WO này đang thu hồi hoặc đang chạy." : "");
      }
      if (!canRecoverWoStage(wo)) throw new HttpError(409, "WO_STAGE_RECOVER");
      if (woStarts.has(distro) || autoRunner?.hasActiveDistro(distro)) throw new HttpError(409, "WO_BUSY");
      return startRecoverWo(wo, { recoverOnly });
    } },
    // V1.7 R22 & V110-04: góp ý gắn với đúng bản (head); chỉ báo "Đã xử lý" (200) khi giống hệt nội dung sau trim.
    { method: "POST", path: "/api/wo/:id/return", handler: async ({ req, params, body }) => {
      bodyKeys(body, ["note", "head", "confirmed"], "WO_RETURN_BODY");
      let wo = mustWo(params.id);
      planGateFor(wo, "return");
      if (woTypeOf(wo) === "plan") throw new HttpError(409, "PLAN_WO_USE_PLAN_ROUTE");
      if (autoRunner?.isWoLocked(wo.wo_id)) throw new HttpError(409, "WO_AUTO_LOCKED");
      if (closing) throw new HttpError(409, "WO_BUSY");
      const head = typeof body.head === "string" ? body.head : "";
      const note = normReturnNote(body.note);
      const expected = { runs: readExpected(null, req).runs };
      // Lần bấm trước còn đang chuẩn bị: cùng góp ý thì chờ chung; khác góp ý thì nếu lượt trước nhận sẽ trả 409 giữ nháp.
      const pending = woReturnHeads.get(wo.wo_id);
      if (head && pending?.head === head) {
        if (note && pending.note === note) {
          await pending.accepted;
          return handledWoReply(mustWo(wo.wo_id), "Đã xử lý: bản này đã được trả lại trước đó.");
        }
        const ok = await pending.accepted.then(() => true, () => false);
        wo = mustWo(wo.wo_id);
        if (ok) {
          refuseLateReturn(wo, expected, head, note);
          throw new HttpError(409, "WO_RUN_REFUSED", {
            already_handled: true,
            message: "Bản này đã được trả lại với góp ý khác nên góp ý này chưa được gửi. Xem lại WO rồi gửi lại nếu còn cần.",
            wo: woView(wo),
          });
        }
        if (closing) throw new HttpError(409, "WO_BUSY");
      }
      const closed = ["merged", "discarded"].includes(wo.status);
      if (head && !closed && returnHandled(wo, head, note)) {
        return handledWoReply(wo, "Đã xử lý: bản này đã được trả lại trước đó.");
      }
      if (!closed || /^[0-9a-f]{40}$/.test(head)) refuseLateReturn(wo, expected, head, note);
      const refusal = returnRefusal(wo, body.note) || (body.head === woMergeHead(wo) ? "" : "WO_RUN_REFUSED");
      if (refusal) throw new HttpError(409, refusal);
      try { plChat.assertClean(body.note); } catch { throw new HttpError(409, "WO_RETURN_SECRET"); }
      askAgain(body, [body.note], wo.project);
      return startWo(wo, { returnNote: body.note, returnHead: head, expected });
    } },
    // V1.7 R24: Owner chỉ bớt được WO phải chờ.
    { method: "POST", path: "/api/wo/:id/after", handler: ({ params, body }) => {
      bodyKeys(body, ["after"], "WO_AFTER");
      const wo = mustWo(params.id);
      planGateFor(wo, "after");
      if (woTypeOf(wo) === "plan") throw new HttpError(409, "PLAN_WO_USE_PLAN_ROUTE");
      if (autoRunner?.isWoLocked(wo.wo_id)) throw new HttpError(409, "WO_AUTO_LOCKED");
      if (closing || woStarts.has(woDistro(wo.distro))) throw new HttpError(409, "WO_BUSY");
      return withWoEditLock(wo, "after", () => wos.setAfter(wo.wo_id, body.after));
    } },
    { method: "POST", path: "/api/wo/:id/kind", handler: ({ params, body }) => {
      bodyKeys(body, ["kind"], "WO_SPEC");
      const wo = mustWo(params.id);
      planGateFor(wo, "kind");
      if (woTypeOf(wo) === "plan") throw new HttpError(409, "PLAN_WO_USE_PLAN_ROUTE");
      if (autoRunner?.isWoLocked(wo.wo_id)) throw new HttpError(409, "WO_AUTO_LOCKED");
      if (closing || woStarts.has(woDistro(wo.distro))) throw new HttpError(409, "WO_BUSY");
      return withWoEditLock(wo, "kind", () => wos.setKind(wo.wo_id, body.kind));
    } },
    { method: "POST", path: "/api/wo/:id/merge", handler: async ({ params, body, req }) => {
      const wo = mustWo(params.id);
      const initialCheck = wo.wo_type === "acceptance_test" ? "run" : "merge";
      planGateFor(wo, initialCheck);
      if (woTypeOf(wo) === "plan") throw new HttpError(409, "PLAN_WO_USE_PLAN_ROUTE");
      if (autoRunner?.isWoLocked(wo.wo_id)) throw new HttpError(409, "WO_AUTO_LOCKED");
      if (closing) throw new HttpError(409, "WO_BUSY");
      if (wo.status === "merged" && confirmTargetsWo(wo, body?.confirm)) {
        return { ...woView(wo), already_handled: true, message: "Đã xử lý: WO này đã được merge." };
      }
      if (wo.status === "discarded" && confirmTargetsWo(wo, body?.confirm)) {
        throw new HttpError(409, "WO_MERGE_REFUSED", {
          already_handled: true, message: "Đã xử lý: WO này đã bị bỏ.", wo: woView(wo),
        });
      }
      if (!canConfirmWoMerge(wo, body?.confirm)) throw new HttpError(409, "WO_MERGE_REFUSED");
      const distro = woDistro(wo.distro);
      if (woStarts.has(distro) || autoRunner?.hasActiveDistro(distro)) throw new HttpError(409, "WO_BUSY");
      try {
        await recovery;
        return await lock.run(distro, async () => {
          const current = mustWo(wo.wo_id);
          recheckPlanWo(wo, initialCheck, current);
          if (current.status === "merged" && confirmTargetsWo(current, body?.confirm)) {
            return { ...woView(current), already_handled: true, message: "Đã xử lý: WO này đã được merge." };
          }
          if (current.status === "discarded" && confirmTargetsWo(current, body?.confirm)) {
            throw new HttpError(409, "WO_MERGE_REFUSED", {
              already_handled: true, message: "Đã xử lý: WO này đã bị bỏ.", wo: woView(current),
            });
          }
          await requireWoCleanup(distro);
          await requireWoIdentity(current);
          await requireGitTrust(distro, current.project);
          const mainHead = current.wo_type === "acceptance_test" ? await acceptanceMain(current) : undefined;
          const green = recheckPlanWo(wo, "merge", undefined, mainHead);
          const done = woView(await wos.merge(wo.wo_id, { confirm: body.confirm, head: body.head ?? "", ...(req?.pilot ? { by: pilotLabel(req.pilot), guard: () => { if (!pilot.active(req.pilot)) throw new HttpError(409, "MANDATE_STOPPED"); } } : {}),
            ...(mainHead && green ? { tested: { main: mainHead, snapshot: green.snapshot_sha } } : {}) }));
          releases.afterMerge(distro, current.project);
          return done;
        });
      } catch (error) { throw woError(error); }
    } },
    { method: "POST", path: "/api/wo/:id/discard", handler: async ({ params }) => {
      const wo = mustWo(params.id);
      if (autoRunner?.isWoLocked(wo.wo_id)) throw new HttpError(409, "WO_AUTO_LOCKED");
      const distro = woDistro(wo.distro);
      if (closing || woStarts.has(distro) || autoRunner?.hasActiveDistro(distro)) throw new HttpError(409, "WO_BUSY");
      if (wo.status === "discarded") {
        return { ...woView(wo), already_handled: true, message: "Đã xử lý: WO này đã được bỏ." };
      }
      if (wo.status === "merged") {
        throw new HttpError(409, "WO_DISCARD_REFUSED", {
          already_handled: true, message: "Đã xử lý: WO này đã được merge nên không bỏ được.", wo: woView(wo),
        });
      }
      try {
        await recovery;
        return await lock.run(distro, async () => {
          const current = mustWo(wo.wo_id);
          if (current.status === "discarded") {
            return { ...woView(current), already_handled: true, message: "Đã xử lý: WO này đã được bỏ." };
          }
          if (current.status === "merged") {
            throw new HttpError(409, "WO_DISCARD_REFUSED", {
              already_handled: true, message: "Đã xử lý: WO này đã được merge nên không bỏ được.", wo: woView(current),
            });
          }
          await requireWoCleanup(distro);
          await requireWoIdentity(current);
          return woView(await wos.discard(wo.wo_id));
        });
      } catch (error) { throw woError(error); }
    } },
    // A22: tự Chạy / tự Merge theo phiếu duyệt (tắt mặc định khi ORCHESTRA_A22 !== "1").
    { method: "GET", path: "/api/auto", handler: ({ query }) => {
      requireA22();
      const distro = query?.distro, project = query?.project;
      if (distro !== undefined && (typeof distro !== "string" || !NAME_RE.test(distro))) throw new HttpError(400, "AUTO_BODY");
      if (project !== undefined && !validProject(project)) throw new HttpError(400, "AUTO_BODY");
      const all = autoStore.listTickets().filter(({ ticket }) =>
        (!distro || sameDistro(ticket.distro, distro)) && (!project || ticket.project === project));
      all.sort((a, b) => Number(["closed", "merged"].includes(a.state.status)) - Number(["closed", "merged"].includes(b.state.status)));
      const tickets = all.map(({ ticket, state }) => autoSummary(ticket, state));
      return { enabled: true, open_count: tickets.filter((t) => t.downgrade_warning).length, tickets };
    } },
    { method: "GET", path: "/api/auto/preview", handler: async ({ query }) => {
      requireA22();
      const { distro, project } = plProject(query);
      const policy = await readAutoPolicy({ distro, project });
      const projectOk = policyStandard(policy);
      const projectReason = projectOk ? ""
        : checkEnv(env).length ? "Máy đang có biến môi trường tính tiền API nên chưa chạy tự động được."
        : policy.a19a || policy.mode === "a19a" ? "Dự án thuộc diện cấm chạy tự động (A19a)."
        : "Dự án không đạt mức dữ liệu an toàn cho chế độ chạy tự động.";
      const pinnedTests = policy.pinnedTests ?? [];
      const redactFn = forwardRedactor(() => redact);
      const list = wos.list()
        .filter((w) => sameDistro(w.distro, distro) && w.project === project && !["merged", "discarded"].includes(w.status))
        .map((w) => {
          let reason = "";
          if (autoRunner.isWoLocked(w.wo_id)) reason = "Việc này đang thuộc một phiếu chạy tự động khác.";
          else if (w.status === "ready_backlog") reason = "Việc còn lỗi để sau nên luôn cần bạn tự duyệt.";
          else if (!["draft", "needs_owner", "wait", "stopped", "blocked"].includes(w.status)) {
            reason = w.status === "running" ? "Việc này đang chạy." : "Việc này đã sẵn sàng để bạn xem và ghép tay.";
          } else if (!autoTierOk(project, w.tier)) reason = "Việc mức rủi ro cao (tầng Red) luôn cần bạn tự chạy và duyệt.";
          else if (!verifyProvenance(w.provenance)) reason = "Việc chưa có nguồn xác minh hợp lệ hoặc thuộc diện cấm tự động.";
          else if (!Array.isArray(w.allow) || !w.allow.length || w.allow.some((g) => autoWideBlocked(project, g))) {
            reason = "Phạm vi tệp sửa quá rộng nên không cho chạy tự động.";
          } else if (w.allow.some((g) => isHardDenyGlob(g, { project, pinnedTests }))) {
            reason = "Việc chạm tệp cấm cứng (rào chắn, cấu hình, tài liệu kiến trúc hoặc môi trường thật).";
          } else if (!isCleanAutoText(w.title, redactFn) || !isCleanAutoText(w.task, redactFn)) {
            reason = "Nội dung việc có chuỗi giống mật khẩu hoặc mã bí mật.";
          }
          return {
            wo_id: w.wo_id, title: redact(w.title), tier: w.tier, kind: w.kind ?? "normal",
            status: w.status, allow: w.allow, after: w.after ?? [], eligible: !reason, reason,
          };
        });
      const acctList = buildAutoPreviewAccounts(distro, project);
      const apiSeats = autoApiFor(distro, project, list);
      return {
        distro, project, suggested_id: newAutoTicketId(project), policy: projectPolicy(project),
        project_ok: projectOk, project_reason: projectReason,
        defaults: { max_wos: projectPolicy(project).auto_max_wos, duration_hours: projectPolicy(project).auto_hours, min_quota_pct: projectPolicy(project).quota_floor },
        wos: list, accounts: acctList, api_seats: apiSeats, seat_binding: dash.projectAccounts(distro, project),
      };
    } },
    { method: "POST", path: "/api/auto/prepare-accounts", handler: async ({ body }) => {
      requireA22();
      bodyKeys(body, ["distro", "project"], "AUTO_BODY");
      const { distro, project } = plProject(body);
      if (closing) throw new HttpError(409, "AUTO_BUSY");
      await recovery;
      const missingProviders = VENDORS.filter((v) => !accounts.list({ distro, provider: v }).length);
      const created = [];
      const missingAccounts = [];
      if (missingProviders.length) {
        const loggedIn = [];
        try {
          await lock.run(distro, async () => {
            await verifyLegacySeat({
              distro, legacyAccounts: accounts.list({ distro, origin: "legacy_seat" }), wsl, run: wslRun,
            });
            const checked = await Promise.all(missingProviders.map(async (provider) => {
              if (logins.isTargetBusy({ distro, provider })) return { provider, state: "busy", ok: false };
              const status = await readAccountStatus(distro, provider)
                .catch(() => ({ state: "unknown", account: null, plan: null }));
              let paidApi = isPaidApiStatus(status);
              if (!paidApi && status.state === "in") {
                const bill = await checkBillingCfg(distro, provider).catch(() => ({ ok: false }));
                if (!bill?.ok) paidApi = true;
              }
              if (status.state === "out") noteLegacyAuth(distro, provider, "out");
              else if (paidApi) noteLegacyAuth(distro, provider, "paid_api");
              else if (status.state === "in") noteLegacyAuth(distro, provider, "in");
              if (status.state === "in" && !paidApi) return { provider, state: "in", ok: true };
              return { provider, state: paidApi ? "api_billing" : status.state, ok: false };
            }));
            for (const item of checked) {
              if (item.ok) loggedIn.push(item.provider);
              else {
                missingAccounts.push({
                  provider: item.provider, state: item.state,
                  message: autoMissingAccountMessage(item.provider, item.state, distro),
                });
              }
            }
          });
          for (const provider of loggedIn) {
            if (accounts.list({ distro, provider }).length) continue;
            let rec = await ensureLegacySeatAccount({ store: accounts, wsl, run: wslRun, lock, distro, provider });
            if (rec.auth_state === "unverified"
                && !logins.isTargetBusy({ distro: rec.distro, provider: rec.provider, account: rec, accountId: rec.account_id })) {
              await lock.run(distro, async () => {
                const r = await checkAccountLoginStatus({
                  store: accounts, local, wsl, run: wslRun, accountId: rec.account_id,
                  timeoutMs: accountTimeoutMs, onInvalidateCache: invalidateAccountCache, now, logins,
                  checkBillingConfig: (a) => checkBillingCfg(a.distro, a.provider, a),
                  track: trackAuth, untrack: untrackAuth, stopLogin: stopAuth,
                });
                if (r.state === "in" && !r.paid_api) {
                  accountPaidApi.delete(rec.account_id);
                  accountEmails.set(rec.account_id, { epoch: r.account.auth_epoch, email: r.masked_email, plan: r.plan ?? null });
                } else if (r.paid_api) {
                  accountPaidApi.set(rec.account_id, r.account.auth_epoch);
                  accountEmails.delete(rec.account_id);
                } else if (r.state === "out") {
                  accountPaidApi.delete(rec.account_id);
                  accountEmails.delete(rec.account_id);
                }
                rec = r.account;
              }).catch(() => {});
            }
            created.push(rec.account_id);
            log({ level: "info", msg: `Dong bo tai khoan goc ${rec.account_id} (${rec.provider}) trong ${distro}` });
          }
        } catch (e) { throw accountErr(e); }
      }
      return {
        ok: true, distro, project, created,
        missing_accounts: missingAccounts,
        accounts: buildAutoPreviewAccounts(distro, project),
      };
    } },
    { method: "POST", path: "/api/auto/start", handler: async ({ body }) => {
      let binding;
      if (planGate !== false && Object.hasOwn(body ?? {}, "plan")) throw new HttpError(409, "AUTO_PLAN_SERVER_ONLY");
      if (planGate !== false && Array.isArray(body?.wo_ids)) {
        binding = checkPlanTicket({ project: body.project, distro: body.distro, wos: body.wo_ids.map((wo_id) => ({ wo_id })) });
      }
      requireA22();
      // F111-02: đã lưu tắt thì lần mở app sau không còn màn quản đợt, nên không mở đợt mới trong phiên này.
      if (!a22Enabled(env, features.saved())) {
        throw new HttpError(409, "Chạy cả loạt đã được tắt trong Cài đặt chung. Hãy bật lại trước khi mở đợt mới.");
      }
      bodyKeys(body, [
        "id", "distro", "project", "goal", "paths", "wo_ids", "non_a19a_confirmed",
        "max_wos", "duration_hours", "duration_ms", "min_quota_pct", "overage_acks", "confirm",
      ], "AUTO_BODY");
      const { distro, project } = plProject(body);
      if (closing || woStarts.has(distro) || autoRunner.hasActiveDistro(distro)) throw new HttpError(409, "AUTO_BUSY");
      if (hasPendingWoCleanup(distro)) throw new HttpError(409, "WO_CLEANUP_PENDING");
      if (typeof body.id !== "string" || !ID_RE.test(body.id)) throw new HttpError(400, "AUTO_TICKET");
      if (body.confirm !== body.id) throw new HttpError(409, "AUTO_OWNER");
      if (!Array.isArray(body.wo_ids) || !body.wo_ids.length) throw new HttpError(400, "AUTO_TICKET");
      const selectedWos = [];
      for (const woId of body.wo_ids) {
        if (typeof woId !== "string") throw new HttpError(400, "AUTO_TICKET");
        const wo = wos.get(woId);
        if (!wo || !sameDistro(wo.distro, distro) || wo.project !== project) throw new HttpError(409, "AUTO_TICKET");
        if (autoRunner.isWoLocked(woId)) throw new HttpError(409, "WO_AUTO_LOCKED");
        selectedWos.push(wo);
      }
      const durationMs = autoDurationMs(body, project);
      try {
        const paths = body.paths !== undefined ? body.paths : deriveAutoPaths(selectedWos);
        const floors = binding ? checkTicketLimits({ ...body, paths }, durationMs, binding.a22) : body.min_quota_pct;
        const overageAcks = normalizeOverageAcksInput(body.overage_acks, { ticketId: body.id, distro, project });
        const confirmedAccounts = Object.keys(overageAcks).map((aid) => {
          const acct = accounts.get(aid);
          return acct ? { account_id: acct.account_id, provider: acct.provider, guard_ok: checkAutoAccount(acct).ok } : null;
        }).filter(Boolean);
        const autoModels = { coder: dash.effectiveModels({ role: "coder" }), auditor: dash.effectiveModels({ role: "auditor" }) };
        if (!checkConfirmedSeatPair(confirmedAccounts, {
          project, binding: dash.projectAccounts(distro, project), models: autoModels, a24: a24On,
          apiSeats: autoApiFor(distro, project, selectedWos),
        }).ok) {
          throw autoError("AUTO_NO_SEATS");
        }
        const spec = {
          id: body.id, project, distro, goal: body.goal, paths, wos: selectedWos,
          non_a19a_confirm: { confirmed: true, project, distro },
          ...(body.max_wos !== undefined ? { max_wos: body.max_wos } : {}),
          deadline: now().getTime() + durationMs,
          ...(floors !== undefined ? { min_quota_pct: floors } : {}),
          ...(binding ? { plan: binding.plan } : {}),
          overage_acks: overageAcks,
        };
        // N22-03: đăng ký thao tác hủy được TRƯỚC mọi await (readAutoPolicy, recovery); Dừng lúc chờ thì không cấp quyền nữa.
        const started = Promise.withResolvers();
        let accepted = false;
        const done = autoRunner.start(spec, {
          confirm: body.confirm,
          beforeStart: async (signal) => {
            const policy = await readAutoPolicy({ distro, project });
            signal.throwIfAborted();
            if (!policyStandard(policy)) throw autoError("AUTO_PROJECT_POLICY");
            await recovery;
            const current = checkPlanTicket(spec);
            if (current) checkTicketLimits(spec, durationMs, current.a22);
            signal.throwIfAborted();
            if (closing) throw autoError("AUTO_STOPPED");
            if (woStarts.has(distro)) throw autoError("AUTO_BUSY");
            if (hasPendingWoCleanup(distro)) throw autoError("WO_CLEANUP_PENDING");
          },
          onStarted: (info) => { accepted = true; started.resolve(info); },
        });
        autoRunPromises.set(body.id, done);
        done.then(() => {
          if (!accepted) started.resolve({ id: body.id });
        }, (err) => {
          if (!accepted) started.reject(err);
          else if (!closing) log({ level: "warn", msg: `Phieu tu dong ${body.id} dung: ${err?.code ?? err?.message ?? "loi"}` });
        }).finally(() => {
          if (autoRunPromises.get(body.id) === done) autoRunPromises.delete(body.id);
          emit({ type: "auto", id: body.id });
        });
        await started.promise;
        emit({ type: "auto", id: body.id });
        return { ok: true, id: body.id, ticket: await autoDetail(body.id) };
      } catch (error) { throw autoHttpError(error); }
    } },
    { method: "GET", path: "/api/auto/:id", handler: async ({ params, query }) => {
      requireA22();
      if (!ID_RE.test(params.id)) throw new HttpError(404, "AUTO_NOT_FOUND");
      return await autoDetail(params.id, { withDiff: query?.diff === "1" });
    } },
    { method: "GET", path: "/api/auto/:id/review", handler: async ({ params, query }) => {
      requireA22();
      if (!ID_RE.test(params.id) || !autoStore.get(params.id)) throw new HttpError(404, "AUTO_NOT_FOUND");
      const splitId = query?.split_id ?? null;
      if (splitId !== null && (typeof splitId !== "string" || !/^[a-z0-9-]{1,32}$/.test(splitId))) {
        throw new HttpError(400, "AUTO_BODY");
      }
      await recovery;
      try {
        const res = await autoRunner.review(params.id, { splitId });
        const raw = typeof res.diff === "string" ? res.diff : "";
        const bytes = Buffer.from(redact(stripVTControlCharacters(raw.replaceAll("\0", ""))));
        const limit = 48 * 1024;
        const diff = bytes.length <= limit ? bytes.toString("utf8")
          : new StringDecoder("utf8").write(bytes.subarray(0, limit)) + "\n[Diff đã cắt]";
        return { ...res, diff };
      } catch (error) { throw autoHttpError(error); }
    } },
    { method: "POST", path: "/api/auto/:id/stop", handler: async ({ params, body, req }) => {
      requireA22();
      bodyKeys(body ?? {}, [], "AUTO_BODY");
      const ticket = ID_RE.test(params.id) ? autoStore.get(params.id) : null;
      const pendingOp = !ticket && ID_RE.test(params.id) ? autoRunner.findOpById(params.id) : null;
      const target = ticket ?? pendingOp;
      if (!target) throw new HttpError(404, "AUTO_NOT_FOUND");
      try {
        // Người dùng dừng đợt là dừng luôn giấy ủy quyền, nếu không AO lại tự chạy tiếp.
        if (!req?.pilot && mandates.get(target.distro, target.project)?.status === "active") {
          await pilot.stop(target.distro, target.project, "ticket").catch((error) => log({ level: "error", msg: "Khong ghi duoc lenh dung vao giay uy quyen: " + (error?.code ?? error?.message) }));
        }
        await autoRunner.stop(target.distro, target.project);
        emit({ type: "auto", id: params.id });
        return { ok: true, id: params.id, status: autoStore.getState(params.id)?.status ?? "stopped" };
      } catch (error) { throw autoHttpError(error); }
    } },
    { method: "POST", path: "/api/auto/:id/resume", handler: async ({ params, body }) => {
      requireA22();
      bodyKeys(body, ["confirm", "non_a19a_confirmed", "overage_acks"], "AUTO_BODY");
      const ticket = ID_RE.test(params.id) ? autoStore.get(params.id) : null;
      if (!ticket) throw new HttpError(404, "AUTO_NOT_FOUND");
      checkPlanTicket(ticket);
      if (closing || woStarts.has(ticket.distro) || autoRunner.hasActiveDistro(ticket.distro)) throw new HttpError(409, "AUTO_BUSY");
      try {
        // N22-03: đăng ký thao tác hủy được TRƯỚC mọi await (gồm recovery); Dừng trong lúc chờ sẽ không cấp quyền nữa.
        const overageAcks = body.overage_acks !== undefined
          ? normalizeOverageAcksInput(body.overage_acks, { ticketId: params.id, distro: ticket.distro, project: ticket.project }) : null;
        const started = Promise.withResolvers();
        let accepted = false;
        const done = autoRunner.resume(params.id, {
          confirm: body.confirm, overageAcks,
          nonA19aConfirm: { confirmed: true, project: ticket.project, distro: ticket.distro },
          waitReady: async () => {
            await recovery;
            checkPlanTicket(ticket);
            if (closing) throw autoError("AUTO_STOPPED");
            if (woStarts.has(ticket.distro)) throw autoError("AUTO_BUSY");
          },
          onStarted: (info) => { accepted = true; started.resolve(info); },
        });
        done.then(() => {
          if (!accepted) started.resolve({ id: params.id });
        }, (err) => {
          if (!accepted) started.reject(err);
          else if (!closing) log({ level: "warn", msg: `Phieu tu dong ${params.id} dung: ${err?.code ?? err?.message ?? "loi"}` });
        }).finally(() => {
          if (autoRunPromises.get(params.id) === done) autoRunPromises.delete(params.id);
          emit({ type: "auto", id: params.id });
        });
        autoRunPromises.set(params.id, done);
        const info = await started.promise;
        emit({ type: "auto", id: params.id });
        return { ok: true, id: params.id, ...(info?.grant_gen ? { grant_gen: info.grant_gen } : {}), ticket: await autoDetail(params.id) };
      } catch (error) { throw autoHttpError(error); }
    } },
    { method: "POST", path: "/api/auto/:id/batch-auth", handler: async ({ params, body }) => {
      requireA22();
      bodyKeys(body, ["confirm", "non_a19a_confirmed", "overage_acks", "duration_hours", "duration_ms"], "AUTO_BODY");
      const ticket = ID_RE.test(params.id) ? autoStore.get(params.id) : null;
      if (!ticket) throw new HttpError(404, "AUTO_NOT_FOUND");
      if (body.confirm !== params.id) throw new HttpError(409, "AUTO_OWNER");
      if (closing || woStarts.has(ticket.distro) || autoRunner.hasActiveDistro(ticket.distro)) throw new HttpError(409, "AUTO_BUSY");
      if (hasPendingWoCleanup(ticket.distro)) throw new HttpError(409, "WO_CLEANUP_PENDING");
      if (checkEnv(env).length) throw new HttpError(409, "AUTO_BILLING");
      const durationMs = autoDurationMs(body, ticket.project);
      try {
        const overageAcks = normalizeOverageAcksInput(body.overage_acks, { ticketId: params.id, distro: ticket.distro, project: ticket.project });
        const audModels = dash.effectiveModels({ role: "auditor" });
        const confirmedAuditors = Object.keys(overageAcks).map((aid) => accounts.get(aid))
          .filter((a) => {
            if (!a || !checkAutoAccount(a).ok) return false;
            const vs = seatVendorsForAuto(a.provider, audModels?.[a.provider]?.model ?? "", { a24: a24On });
            return vs.length === 1 && !reviewerBanned(ticket.project, vs[0]);
          });
        if (!confirmedAuditors.length && !autoApiFor(ticket.distro, ticket.project, ticket.wos).reviewers.length) throw autoError("AUTO_NO_SEATS");
        const auth = await autoRunner.authorizeBatchReview(params.id, {
          confirm: body.confirm,
          nonA19aConfirm: { confirmed: true, project: ticket.project, distro: ticket.distro },
          overageAcks, durationMs,
          waitReady: async () => {
            await recovery;
            if (closing) throw autoError("AUTO_STOPPED");
            if (woStarts.has(ticket.distro)) throw autoError("AUTO_BUSY");
          },
        });
        emit({ type: "auto", id: params.id });
        return { ok: true, ...auth, ticket: await autoDetail(params.id) };
      } catch (error) { throw autoHttpError(error); }
    } },
    { method: "POST", path: "/api/auto/:id/overage", handler: ({ params, body }) => {
      requireA22();
      bodyKeys(body, ["account_id", "workspace", "auth_epoch", "checks"], "AUTO_BODY");
      const ticket = ID_RE.test(params.id) ? autoStore.get(params.id) : null;
      if (!ticket) throw new HttpError(404, "AUTO_NOT_FOUND");
      if (typeof body.account_id !== "string") throw new HttpError(400, "AUTO_BODY");
      try {
        const acks = normalizeOverageAcksInput({ [body.account_id]: body }, { ticketId: params.id, distro: ticket.distro, project: ticket.project });
        const ack = acks[body.account_id];
        autoRunner.confirmOverage(params.id, ack);
        emit({ type: "auto", id: params.id });
        return { ok: true, id: params.id, account_id: ack.account_id, auth_epoch: ack.auth_epoch };
      } catch (error) { throw autoHttpError(error); }
    } },
    { method: "POST", path: "/api/auto/:id/admit", handler: async ({ params, body }) => {
      requireA22();
      bodyKeys(body, ["wo_id", "head", "base", "diff_hash", "confirm"], "AUTO_BODY");
      const ticket = ID_RE.test(params.id) ? autoStore.get(params.id) : null;
      if (!ticket) throw new HttpError(404, "AUTO_NOT_FOUND");
      checkPlanTicket(ticket);
      if (closing || woStarts.has(ticket.distro) || autoRunner.hasActiveDistro(ticket.distro)) throw new HttpError(409, "AUTO_BUSY");
      if (typeof body.wo_id !== "string") throw new HttpError(400, "AUTO_BODY");
      try {
        // Q22-05: đăng ký thao tác hủy được TRƯỚC mọi await (gồm recovery); Dừng khi chờ thì không ghi duyệt, không tiến ref.
        const res = await autoRunner.admit(params.id, body.wo_id, {
          head: body.head, base: body.base, diffHash: body.diff_hash, confirm: body.confirm,
          waitReady: async () => {
            await recovery;
            checkPlanTicket(ticket);
            if (closing) throw autoError("AUTO_STOPPED");
            if (woStarts.has(ticket.distro)) throw autoError("AUTO_BUSY");
          },
        });
        emit({ type: "auto", id: params.id });
        return res;
      } catch (error) { throw autoHttpError(error); }
    } },
    { method: "POST", path: "/api/auto/:id/candidate", handler: async ({ params, body }) => {
      requireA22();
      bodyKeys(body ?? {}, [], "AUTO_BODY");
      const ticket = ID_RE.test(params.id) ? autoStore.get(params.id) : null;
      if (!ticket) throw new HttpError(404, "AUTO_NOT_FOUND");
      if (closing || woStarts.has(ticket.distro) || autoRunner.hasActiveDistro(ticket.distro)) throw new HttpError(409, "AUTO_BUSY");
      if (hasPendingWoCleanup(ticket.distro)) throw new HttpError(409, "WO_CLEANUP_PENDING");
      if (checkEnv(env).length) throw new HttpError(409, "AUTO_BILLING");
      try {
        const cand = await autoRunner.prepareCandidate(params.id, {
          runBatchReview: makeAutoBatchReviewer(ticket),
          waitReady: async () => {
            await recovery;
            if (closing) throw autoError("AUTO_STOPPED");
            if (woStarts.has(ticket.distro)) throw autoError("AUTO_BUSY");
          },
        });
        emit({ type: "auto", id: params.id });
        return { ok: true, candidate: cand };
      } catch (error) { throw autoHttpError(error); }
    } },
    { method: "POST", path: "/api/auto/:id/split", handler: async ({ params, body }) => {
      requireA22();
      bodyKeys(body, ["groups", "confirm"], "AUTO_BODY");
      const ticket = ID_RE.test(params.id) ? autoStore.get(params.id) : null;
      if (!ticket) throw new HttpError(404, "AUTO_NOT_FOUND");
      if (closing || woStarts.has(ticket.distro) || autoRunner.hasActiveDistro(ticket.distro)) throw new HttpError(409, "AUTO_BUSY");
      if (hasPendingWoCleanup(ticket.distro)) throw new HttpError(409, "WO_CLEANUP_PENDING");
      if (checkEnv(env).length) throw new HttpError(409, "AUTO_BILLING");
      try {
        const splits = await autoRunner.splitBatch(params.id, body.groups, {
          confirm: body.confirm, runBatchReview: makeAutoBatchReviewer(ticket),
          waitReady: async () => {
            await recovery;
            if (closing) throw autoError("AUTO_STOPPED");
            if (woStarts.has(ticket.distro)) throw autoError("AUTO_BUSY");
          },
        });
        emit({ type: "auto", id: params.id });
        return { ok: true, splits };
      } catch (error) { throw autoHttpError(error); }
    } },
    { method: "POST", path: "/api/auto/:id/windows-test", maxBody: 4 * 1024 * 1024 + 65536, handler: ({ params, body }) => {
      requireA22();
      bodyKeys(body, ["report_content", "expected_head", "confirm", "confirm_first_baseline", "split_id"], "AUTO_BODY");
      const ticket = ID_RE.test(params.id) ? autoStore.get(params.id) : null;
      if (!ticket) throw new HttpError(404, "AUTO_NOT_FOUND");
      if (typeof body.report_content !== "string" || !SHA_RE.test(body.expected_head ?? "")) {
        throw new HttpError(400, "AUTO_BODY");
      }
      try {
        const res = autoStore.recordWindows(params.id, {
          reportContent: body.report_content, expectedHead: body.expected_head,
          confirm: body.confirm, confirmFirstBaseline: body.confirm_first_baseline === true,
          splitId: body.split_id ?? null,
        });
        autoStore.append(params.id, { at: now().getTime(), event: "windows_test", commit: res.head, tests: { windows: "đạt" } });
        log({ level: "info", msg: `Nap bao cao test Windows cho phieu ${params.id} (${res.head.slice(0, 8)}, sha256 ${res.log_sha256.slice(0, 12)})` });
        emit({ type: "auto", id: params.id });
        return { ok: true, ...res };
      } catch (error) { throw autoHttpError(error); }
    } },
    { method: "POST", path: "/api/auto/:id/merge-main", handler: async ({ params, body, req }) => {
      requireA22();
      bodyKeys(body, ["confirm", "main", "group", "candidate", "head", "split_id"], "AUTO_BODY");
      const ticket = ID_RE.test(params.id) ? autoStore.get(params.id) : null;
      if (!ticket) throw new HttpError(404, "AUTO_NOT_FOUND");
      checkPlanTicket(ticket);
      if (closing || woStarts.has(ticket.distro) || autoRunner.hasActiveDistro(ticket.distro)) throw new HttpError(409, "AUTO_BUSY");
      try {
        // Q22-05: đăng ký thao tác hủy được TRƯỚC mọi await (gồm recovery); Dừng khi chờ thì không tiến main.
        const res = await autoRunner.mergeMain(params.id, {
          confirm: body.confirm, main: body.main, group: body.group,
          candidate: body.candidate, head: body.head, splitId: body.split_id ?? null, ...(req?.pilot ? { by: pilotLabel(req.pilot), allowed: () => pilot.active(req.pilot) } : {}),
          waitReady: async () => {
            await recovery;
            checkPlanTicket(ticket);
            if (closing) throw autoError("AUTO_STOPPED");
            if (woStarts.has(ticket.distro)) throw autoError("AUTO_BUSY");
          },
        });
        emit({ type: "auto", id: params.id });
        emit({ type: "wo" });
        releases.afterMerge(ticket.distro, ticket.project);
        return { ok: true, ...res };
      } catch (error) { throw autoHttpError(error); }
    } },
    { method: "POST", path: "/api/auto/:id/close", handler: async ({ params, body }) => {
      requireA22();
      bodyKeys(body, ["confirm"], "AUTO_BODY");
      const ticket = ID_RE.test(params.id) ? autoStore.get(params.id) : null;
      if (!ticket) throw new HttpError(404, "AUTO_NOT_FOUND");
      if (closing) throw new HttpError(409, "AUTO_STOPPED");
      await recovery;
      if (closing) throw new HttpError(409, "AUTO_STOPPED");
      try {
        const res = await autoRunner.close(params.id, { confirm: body.confirm });
        emit({ type: "auto", id: params.id });
        emit({ type: "wo" });
        return { ok: true, ...res };
      } catch (error) { throw autoHttpError(error); }
    } },
    { method: "GET", path: "/api/schema", handler: () => ({ schema_version: SCHEMA_VERSION, fields: FIELDS }) },
    { method: "GET", path: "/api/profiles", handler: () => ({ profiles: store.list().map(withGuard) }) },
    { method: "GET", path: "/api/profiles/:id", handler: ({ params }) => withGuard(must(params.id)) },
    { method: "PUT", path: "/api/profiles/:id", handler: ({ params, body }) => {
      if (body.profile_id !== params.id) throw new HttpError(400, "profile_id khong khop duong dan");
      try { const p = store.upsert(body); log({ level: "info", msg: `Luu ho so ${p.profile_id}` }); emit({ type: "profiles" }); return withGuard(p); } catch (e) { invalid(e); }
    } },
    // A10-UI: ba hồ sơ chat mẫu cho ghế trong máy công ty; chỉ tạo hồ sơ chưa có, không đụng hồ sơ đang có. Ngày kiểm để trống.
    { method: "POST", path: "/api/wsl/chat-profiles", handler: () => {
      const tpl = JSON.parse(readFileSync(path.join(seatdefsDir, "wsl-chat-profiles.json"), "utf8"));
      const created = [];
      for (const p of tpl.profiles) if (!store.get(p.profile_id)) { try { store.upsert(p); created.push(p.profile_id); } catch (e) { invalid(e); } }
      if (created.length) { log({ level: "info", msg: `Tao ho so chat trong may cong ty: ${created.join(", ")}` }); emit({ type: "profiles" }); }
      return { ok: true, created };
    } },
    // Owner tự điền hai ngày kiểm (đã tự kiểm trên trang quản lý). Chỉ đổi đúng hai ô này; việc xác nhận vẫn là /attest.
    { method: "POST", path: "/api/profiles/:id/dates", handler: ({ params, body }) => {
      const p = must(params.id);
      const t = body?.terms_recheck_at, o = body?.overage_guard_checked_at;
      if (!DATE_RE.test(t ?? "") || !DATE_RE.test(o ?? "")) throw new HttpError(400, "Can du hai ngay dang YYYY-MM-DD");
      const { guard: _g, wsl_guard: _w, wsl_warnings: _ww, ...plain } = withGuard(p);
      try { const q = store.upsert({ ...plain, terms_recheck_at: t, overage_guard_checked_at: o }); log({ level: "info", msg: `Owner dien ngay kiem cho ${q.profile_id}` }); emit({ type: "profiles" }); return withGuard(q); } catch (e) { invalid(e); }
    } },
    { method: "DELETE", path: "/api/profiles/:id", handler: ({ params }) => { must(params.id); store.remove(params.id); removeSeatDir(seatsRoot, params.id); local.remove(params.id); log({ level: "info", msg: `Xoa ho so ${params.id}` }); emit({ type: "profiles" }); return { ok: true }; } },
    { method: "POST", path: "/api/profiles/:id/kill", handler: ({ params, body }) => {
      must(params.id);
      const p = store.setKillSwitch(params.id, body.on === true);
      log({ level: "warn", msg: `Kill switch ${params.id}: ${p.kill_switch ? "BAT" : "tat"}` }); emit({ type: "profiles" });
      return withGuard(p);
    } },
    { method: "POST", path: "/api/kill-all", handler: () => {
      for (const p of store.list()) store.setKillSwitch(p.profile_id, true);
      const { budget } = ensureApiReview();
      const api = Object.fromEntries(API_KEY_ALLOWED_PROVIDERS.map((p) => [p, budget.killSwitch(p, "kill_all")]));
      log({ level: "warn", msg: "Kill switch: BAT tat ca" }); emit({ type: "profiles" });
      return { ok: true, api };
    } },
    { method: "POST", path: "/api/seats/:id/open", handler: async ({ params }) => {
      const p = must(params.id);
      const r = await seats.open(p);
      log({ level: r.ok ? "info" : "warn", msg: `Mo ghe ${p.profile_id}: ${r.ok ? "OK" : r.message}` });
      if (!r.ok && r.reasons) { const h = new HttpError(409, `Guard chan: ${r.reasons.map((x) => x.message).join(" ")}`); h.errors = r.reasons.map((x) => ({ field: x.code, message: x.message })); throw h; }
      if (!r.ok) throw new HttpError(409, r.message);
      return r;
    } },
    // R3-04: Owner bấm "Xác nhận ngày kiểm" sau khi tự kiểm trang quản lý; ghi kèm provider, bậc hợp đồng, kiểu kết nối, máy, người dùng.
    // A12: một nút "Tôi đã kiểm, gia hạn 30 ngày": ghi ngày kiểm overage = hôm nay, ngày tái kiểm điều khoản = hôm nay + 30,
    // xác nhận trên máy này; nhật ký ghi ai bấm (máy, tài khoản Windows). Không đụng chốt biến tính tiền (vẫn chặn cứng).
    { method: "POST", path: "/api/profiles/:id/extend", handler: ({ params }) => {
      const p = must(params.id);
      if (isLocalTier(p)) throw new HttpError(400, "Model cuc bo khong can ngay kiem");
      const today = now().toISOString().slice(0, 10);
      const until = new Date(Date.parse(`${today}T00:00:00Z`) + RECHECK_DAYS * 86400000).toISOString().slice(0, 10);
      const { guard: _g, wsl_guard: _w, wsl_warnings: _ww, ...plain } = withGuard(p);
      let q; try { q = store.upsert({ ...plain, terms_recheck_at: until, overage_guard_checked_at: today }); } catch (e) { invalid(e); }
      local.setAttest(q.profile_id, { ...Object.fromEntries(ATTEST_FIELDS.map((f) => [f, q[f] ?? null])), ...identity, confirmed_at: now().toISOString() });
      log({ level: "warn", msg: `Owner bam "Toi da kiem, gia han 30 ngay" cho ${q.profile_id}: kiem overage ${today}, tai kiem dieu khoan ${until} (may va tai khoan Windows hien tai)` });
      emit({ type: "profiles" });
      return withGuard(store.get(q.profile_id));
    } },
    { method: "POST", path: "/api/profiles/:id/attest", handler: ({ params }) => {
      const p = must(params.id);
      if (!p.terms_recheck_at && !p.overage_guard_checked_at) throw new HttpError(400, "Ho so chua co ngay kiem de xac nhan");
      local.setAttest(p.profile_id, { ...Object.fromEntries(ATTEST_FIELDS.map((f) => [f, p[f] ?? null])), ...identity, confirmed_at: now().toISOString() });
      log({ level: "warn", msg: `Owner xac nhan ngay kiem ${p.profile_id}` }); emit({ type: "profiles" });
      return withGuard(store.get(p.profile_id));
    } },
    // R2-02, R3-02: nhận diện CHỈ ĐỌC (không chạy gì) tách khỏi thực thi.
    { method: "POST", path: "/api/seats/:id/exe-identify", handler: ({ params }) => {
      const p = must(params.id);
      exeNameOk(p);
      const id = checkExecutable.identify(p.command, { fresh: true });
      return { ok: true, realpath: id.realpath, sha256: id.sha256, size: id.size };
    } },
    // R4-01: xác nhận phải kèm đúng realpath + SHA-256 Owner đã xem ở "Xem chương trình"; file đổi sau khi xem thì 409.
    { method: "POST", path: "/api/seats/:id/confirm-exe", handler: ({ params, body }) => {
      const p = must(params.id);
      const expSha = body?.expected_sha256, expReal = body?.expected_realpath;
      if (typeof expSha !== "string" || !/^[0-9a-f]{64}$/.test(expSha) || typeof expReal !== "string" || !expReal) throw new HttpError(400, "Thieu expected_sha256/expected_realpath: bam 'Xem chuong trinh' truoc");
      exeNameOk(p);
      const id = checkExecutable.identify(p.command, { fresh: true });
      if (id.sha256 !== expSha || id.realpath.toLowerCase() !== expReal.toLowerCase()) throw new HttpError(409, "Chuong trinh da doi so voi luc ban xem. Bam 'Xem chuong trinh' lai.");
      const entry = { provider: p.provider, realpath: id.realpath, sha256: id.sha256, size: id.size, version: null, ...identity, confirmed_at: now().toISOString() };
      local.setExe(p.profile_id, entry);
      log({ level: "warn", msg: `Owner xac nhan chuong trinh ${p.profile_id} (sha256 ${id.sha256.slice(0, 12)})` }); emit({ type: "profiles" });
      return { ok: true, exe: entry };
    } },
    // R3-02: chỉ chạy "--version" khi chương trình ĐÃ được xác nhận (đúng hash, đúng máy/người dùng, hash lại ngay lúc này),
    // kill switch tắt, hồ sơ bật và qua chính sách, môi trường không có biến billing.
    { method: "POST", path: "/api/seats/:id/exe-version", handler: async ({ params }) => {
      const p = must(params.id);
      const bad = [...checkPolicy(p), ...checkEnv(env), ...checkExecutable(p, { exeRules, confirmed: local.exe(p.profile_id), identity, fresh: true })];
      if (bad.length) { const h = new HttpError(409, `Khong chay kiem phien ban: ${bad.map((x) => x.message).join(" ")}`); h.errors = bad.map((x) => ({ field: x.code, message: x.message })); throw h; }
      const id = checkExecutable.identify(p.command, { fresh: true });
      const snap = local.exe(p.profile_id);
      const version = await runVersion(id.realpath, env);
      // R4-02: chỉ ghi phiên bản nếu hồ sơ và xác nhận vẫn đúng như lúc bắt đầu (provider, realpath, hash, lần xác nhận).
      const cur = local.exe(p.profile_id), pNow = store.get(p.profile_id);
      const same = cur && snap && pNow && pNow.provider === p.provider && pNow.command === p.command && cur.provider === snap.provider
        && cur.realpath === snap.realpath && cur.sha256 === snap.sha256 && cur.confirmed_at === snap.confirmed_at && cur.sha256 === id.sha256;
      if (!same) throw new HttpError(409, "Ho so hoac xac nhan chuong trinh da doi trong luc kiem phien ban; khong ghi ket qua.");
      local.setExe(p.profile_id, { ...cur, version });
      log({ level: "info", msg: `Kiem phien ban chuong trinh ${p.profile_id}: ${version}` }); emit({ type: "profiles" });
      return { ok: true, version, realpath: id.realpath, sha256: id.sha256 };
    } },
    { method: "GET", path: "/api/status", handler: () => {
      const t = now().getTime();
      const profiles = store.list().map((p) => {
        const embedded = ["pty_cli", "acp"].includes(p.connection_type);
        const g = embedded ? (() => { const bad = wslSeatGuard(p); return { ok: bad.length === 0, reasons: bad, warnings: [] }; })() : guard(p);
        const cooling = p.quota_status === "COOLDOWN_UNTIL" && p.cooldown_until && Date.parse(p.cooldown_until) > t;
        return { profile_id: p.profile_id, display_name: p.display_name, provider: p.provider, connection_type: p.connection_type, embedded, enabled: p.enabled, kill_switch: p.kill_switch,
          quota_status: p.quota_status, effective_status: cooling ? "COOLDOWN_UNTIL" : p.quota_status === "COOLDOWN_UNTIL" ? "UNKNOWN" : p.quota_status,
          quota_observed_at: p.quota_observed_at ?? null, quota_source: p.quota_source ?? null, cooldown_until: p.cooldown_until ?? null,
          guard_ok: g.ok, guard_reasons: g.reasons.length, warnings: g.warnings };
      });
      // G1-09: bốn chốt $0 (ADR §6): ba công tắc overage (ngày Owner kiểm) + biến billing.
      // R3-06: trạng thái theo hiệu lực: VALID (có hồ sơ của provider với ngày kiểm overage hợp lệ, trong 30 ngày, không ở tương lai,
      // đã được Owner xác nhận trên máy này), EXPIRED (quá 30 ngày), INVALID (chỉ có ngày ở tương lai), UNVERIFIED (không có).
      const DAYMS = 86400000, today = now().getTime();
      const attested = (p) => { const a = local.attest(p.profile_id); return a && a.machine === identity.machine && a.user === identity.user && ATTEST_FIELDS.every((f) => (a[f] ?? null) === (p[f] ?? null)); };
      const switchStatus = (prov) => {
        const ds = store.list().filter((p) => p.provider === prov && p.overage_guard_checked_at && attested(p)).map((p) => p.overage_guard_checked_at);
        const valid = ds.filter((d) => { const t = Date.parse(`${d}T00:00:00Z`); return t <= today && today < t + (RECHECK_DAYS + 1) * DAYMS; }).sort();
        if (valid.length) return { status: "VALID", checked_at: valid.pop() };
        // R4-03: ngày ở tương lai là INVALID (không phải quá hạn); chỉ ngày đã qua hơn 30 ngày mới là EXPIRED.
        const past = ds.filter((d) => Date.parse(`${d}T00:00:00Z`) <= today).sort();
        if (past.length) return { status: "EXPIRED", checked_at: past.pop() };
        return ds.length ? { status: "INVALID", checked_at: ds.sort().pop() } : { status: "UNVERIFIED", checked_at: null };
      };
      const envOk = checkEnv(env).length === 0;
      const zero_cost_guards = [
        { name: "Claude Extra usage", provider: "anthropic", ...switchStatus("anthropic") },
        { name: "ChatGPT workspace credits", provider: "openai", ...switchStatus("openai") },
        { name: "Antigravity AI Credit Overages", provider: "google", ...switchStatus("google") },
        { name: "Khong co bien billing trong moi truong (V-05)", provider: null, status: envOk ? "VALID" : "EXPIRED", checked_at: now().toISOString().slice(0, 10) },
      ];
      const allAccounts = accounts.list();
      const account_guards = allAccounts.filter((a) => a.enabled).map((a) => {
        const g = checkAccount(a);
        const status = g.ok ? (g.warnings.some((w) => w.code === "OVERAGE_EXPIRED" || w.code === "TERMS_EXPIRED") ? "EXPIRED" : "VALID")
          : (g.reasons.some((r) => ["OVERAGE_FUTURE", "DATE_INVALID", "OWNER_ATTEST_FUTURE", "TERMS_TOO_FAR", "ENV_BILLING"].includes(r.code)) ? "INVALID" : "UNVERIFIED");
        return { account_id: a.account_id, provider: a.provider, label: a.label, distro: a.distro, origin: a.origin, auth_epoch: a.auth_epoch, auth_state: a.auth_state, kill_switch: a.kill_switch, status, checked_at: a.overage_guard_checked_at, terms_recheck_at: a.terms_recheck_at, guard_ok: g.ok, reasons: g.reasons, warnings: g.warnings };
      });
      return {
        mode: MODE, version: VERSION,
        ...(appInstance === "staging" ? { instance: "staging" } : {}),
        ui: { ...(a22On ? { a22: true } : {}) },
        zero_cost_guards, ...(allAccounts.length ? { account_guards } : {}),
        profiles, switches: ledger.switchCounts(), quota_events: ledger.quotaEvents(20),
      };
    } },
    { method: "POST", path: "/api/quota/:id", handler: ({ params, body }) => {
      must(params.id);
      const kind = body.kind;
      if (!QUOTA_KINDS.includes(kind)) throw new HttpError(400, `kind phai la ${QUOTA_KINDS.join(", ")}`);
      const status = kind === "exhausted" ? "COOLDOWN_UNTIL" : kind === "reset" ? "AVAILABLE" : body.status;
      if (!QUOTA_STATUSES.includes(status)) throw new HttpError(400, `status phai la ${QUOTA_STATUSES.join(", ")}`);
      const cooldown = status === "COOLDOWN_UNTIL" ? body.cooldown_until : undefined;
      if (status === "COOLDOWN_UNTIL" && !(typeof cooldown === "string" && /^\d{4}-\d{2}-\d{2}T/.test(cooldown) && !Number.isNaN(Date.parse(cooldown)))) throw new HttpError(400, "Can thoi diem het nghi (cooldown_until, ISO 8601)");
      const patch = { quota_status: status, quota_observed_at: now().toISOString(), quota_source: "manual" };
      if (cooldown) patch.cooldown_until = new Date(cooldown).toISOString(); else patch.cooldown_until = undefined; // G1-09: hết nghỉ thì xóa mốc
      try { store.patchMachine(params.id, patch); } catch (e) { invalid(e); }
      ledger.recordQuota({ profile_id: params.id, kind, status, cooldown_until: patch.cooldown_until ?? null, source: "manual", note: String(body.note ?? "") });
      log({ level: kind === "exhausted" ? "warn" : "info", msg: `Quota ${params.id}: ${kind} -> ${status}` });
      emit({ type: "status" });
      return { ok: true, profile: store.get(params.id) };
    } },
    // WP-13/WP-14: cockpit. Khung ghế chỉ báo trạng thái từng ghế (Guard, kill switch, quota); app không gọi LLM, không trả lời thay ghế.
    { method: "GET", path: "/api/cockpit", handler: () => {
      const t = now().getTime();
      const seatsView = store.list().filter((p) => !["pty_cli", "acp"].includes(p.connection_type)).map((p) => {
        const g = guard(p);
        const cooling = p.quota_status === "COOLDOWN_UNTIL" && p.cooldown_until && Date.parse(p.cooldown_until) > t;
        const why = [...g.reasons.map((r) => r.code), ...(cooling ? ["QUOTA_COOLDOWN"] : [])];
        return { profile_id: p.profile_id, display_name: p.display_name, provider: p.provider, connection_type: p.connection_type, usable: why.length === 0, reasons: why, quota_status: p.quota_status, cooldown_until: p.cooldown_until ?? null };
      });
      const embedded = store.list().filter((p) => ["pty_cli", "acp"].includes(p.connection_type)).map((p) => {
        const bad = wslSeatGuard(p);
        return { profile_id: p.profile_id, display_name: p.display_name, provider: p.provider, connection_type: p.connection_type, data_classes: p.allowed_data_classes ?? [], tools: [],
          default: p.provider === DEFAULT_SEAT_PROVIDER && p.connection_type === "pty_cli", usable: bad.length === 0, reasons: bad.map((r) => r.message), reason_items: bad, warnings: checkRecheck(p, now()).warnings };
      }).sort((a, b) => Number(b.default) - Number(a.default));
      const usable = seatsView.filter((x) => x.usable).length + embedded.filter((x) => x.usable).length;
      const cockpitAccounts = accounts.list().map(accountView);
      const apiWallets = getCockpitApiWallets();
      return {
        mode: MODE,
        ...(appInstance === "staging" ? { instance: "staging" } : {}),
        ui: { ...(a22On ? { a22: true } : {}) },
        seats: seatsView, seats_usable: usable, seat_panel: usable ? "SEATS_AVAILABLE" : "NO_SEAT_AVAILABLE", llm_calls: 0,
        // WP-19: ghế chat nhúng (trong distro công ty) để đổi ghế một thao tác; nhãn lớp dữ liệu; tập tool theo lớp.
        embedded,
        distros: wsl.list().filter((d) => d.configured !== false).map((d) => ({
          name: d.name, company: d.company ?? null,
          ...(hasPendingWoCleanup(d.name) ? { wo_cleanup_pending: true } : {}),
        })),
        ...(cockpitAccounts.length ? { accounts: cockpitAccounts } : {}),
        api_wallets: apiWallets,
        sessions: activeSessions() };
    } },
    // WP-16 (A10): distro công ty. Kiểm chỉ đọc; xóa cần gõ đúng tên.
    { method: "GET", path: "/api/wsl/distros", handler: () => ({
      distros: wsl.list().map((d) => (hasPendingWoCleanup(d.name) ? { ...d, wo_cleanup_pending: true } : d)),
    }) },
    { method: "GET", path: "/api/wsl/setup", handler: async () => {
      const img = findImage();
      const wsl_state = await wsl.wslState();
      if (wsl_state === "error") throw new HttpError(503, "WSL_UNAVAILABLE: WSL da bat nhung khong liet ke duoc may; thu lai sau");
      return { wsl_installed: wsl_state !== "not_enabled", wsl_state, image: { file: wslDefs.image.file, url: wslDefs.image.url, sha256: wslDefs.image.sha256, found: !!img, where: img ? path.dirname(img) : null }, busy: createBusy };
    } },
    { method: "POST", path: "/api/wsl/distros", handler: async ({ body }) => {
      const company = typeof body?.company === "string" ? body.company.trim() : "";
      const name = typeof body?.name === "string" ? body.name.trim() : "";
      if (!company || company.length > 60) throw new HttpError(400, "COMPANY_REQUIRED: nhap ten cong ty (toi da 60 ky tu)");
      if (!NAME_RE.test(name)) throw new HttpError(400, "DISTRO_NAME: ma may phai dang orch-<chu thuong, so, ->");
      if (createBusy) throw new HttpError(409, "CREATE_BUSY: dang tao mot may cong ty khac");
      if (!(await wsl.available())) throw new HttpError(409, "WSL_NOT_INSTALLED: may chua cai WSL");
      const imagePath = findImage();
      if (!imagePath) throw new HttpError(409, `IMAGE_MISSING: chua thay file ${wslDefs.image.file} trong Downloads`);
      if ((await wsl.registered()).includes(name)) throw new HttpError(409, "DISTRO_EXISTS: ten may da co trong WSL");
      const id = `job${++jobSeq}`; const job = { id, name, company, status: "running", steps: [], started_at: now().toISOString() };
      createJobs.set(id, job); createBusy = true;
      const installDir = path.join(path.dirname(dataDir), "wsl", name);
      log({ level: "info", msg: `Tao distro ${name} (${company})` });
      wsl.create({ name, company, imagePath, installDir, withClis: true, onStep: (s) => job.steps.push({ at: now().toISOString(), step: s }) })
        .then((v) => { job.status = v.ok ? "done" : "failed_check"; job.result = v; log({ level: v.ok ? "info" : "warn", msg: `Tao distro ${name}: ${v.ok ? "DAT" : "KHONG DAT"}` }); })
        .catch((e) => { job.status = "error"; job.error = String(e.message ?? e).slice(0, 400); log({ level: "warn", msg: `Tao distro ${name} loi: ${job.error}` }); })
        .finally(() => { createBusy = false; job.ended_at = now().toISOString(); });
      return { job: id };
    } },
    // V1.2-A (AO-02): đưa file vào ghế. Owner chọn file trên Windows (trình duyệt đọc), app kiểm rồi chép vào inbox của ghế.
    // Ghi nhật ký tên file và cỡ, không ghi nội dung.
    { method: "GET", path: "/api/wsl/distros/:name/inbox", handler: async ({ params }) => {
      if (!wsl.owns(params.name)) throw new HttpError(404, "NOT_OWNED: app khong quan ly may nay");
      return { dir: INBOX_DIR, max_bytes: MAX_FILE_BYTES, types: [...TEXT_EXT, ...BINARY_EXT], files: await wsl.listInbox(params.name) };
    } },
    { method: "POST", path: "/api/wsl/distros/:name/inbox", maxBody: 8 * 1024 * 1024, handler: async ({ params, body }) => {
      if (!wsl.owns(params.name)) throw new HttpError(404, "NOT_OWNED: app khong quan ly may nay");
      if (typeof body?.data_base64 !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(body.data_base64)) throw new HttpError(400, "FILE_DATA: noi dung phai la base64");
      const data = Buffer.from(body.data_base64, "base64");
      const c = checkInboxFile({ name: body?.name, data, attest_class: body?.attest_class });
      if (!c.ok) { log({ level: "warn", msg: `Tu choi dua file vao ${params.name}: ${c.code}` }); throw new HttpError(c.code === "FILE_SIZE" ? 413 : 400, `${c.code}: ${c.message}`); }
      try {
        // G5-01: các lượt ghi inbox của cùng máy xếp hàng (đếm, kiểm trùng, công bố trong một vùng khóa).
        await recovery;
        const r = await lock.run(params.name, async () => {
          await requireWoCleanup(params.name);
          return wsl.putInboxFile(params.name, body.name, data);
        });
        log({ level: "info", msg: `Dua file vao ${params.name}: ${body.name} (${data.length} byte, ${c.kind})` });
        return r;
      } catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(/FILE_EXISTS|INBOX_FULL|INBOX_LINK|INBOX_MOVED/.test(e.message) ? 409 : 400, e.message); }
    } },
    // V1.2-D: phiên bản CLI. Xem: bản đang cài, bản đã nhận, bản đã thử, dấu "đổi ngầm". Cập nhật: chỉ khi Owner bấm, gõ đúng tên máy,
    // không còn ghế chạy; chạy nền như tạo máy (dùng chung khóa bận), xong thì kiểm lại máy và ghi lịch sử.
    { method: "GET", path: "/api/wsl/distros/:name/clis", handler: async ({ params }) => {
      if (!wsl.owns(params.name)) throw new HttpError(404, "NOT_OWNED: app khong quan ly may nay");
      return lock.run(params.name, () => wsl.cliStatus(params.name));
    } },
    { method: "POST", path: "/api/wsl/distros/:name/clis/update", handler: async ({ params, body }) => {
      const name = params.name;
      if (!wsl.owns(name)) throw new HttpError(404, "NOT_OWNED: app khong quan ly may nay");
      if (body?.confirm !== name) throw new HttpError(400, "CONFIRM_REQUIRED: go dung ten may de cap nhat");
      // G8-SRV-02: máy còn phiên chưa dọn thì không chạy bộ cài có mạng, không đăng nhập, không chép thêm tệp vào.
      // Chỉ chờ khóa khi có phiên còn sót; không có thì giữ nguyên thứ tự kiểm bận đồng bộ bên dưới.
      if (hasPendingWoCleanup(name) && !woStarts.has(name)) {
        await recovery;
        await lock.run(name, () => requireWoCleanup(name));
      }
      if (activeSessions(name).length) throw new HttpError(409, "DISTRO_BUSY: con ghe dang chay trong may nay; dung ghe truoc");
      // G8-FIX3-02: WO giữ khóa của máy suốt lượt chạy; báo bận ngay thay vì treo yêu cầu.
      if (woStarts.has(name) || autoRunner?.hasActiveDistro(name)) throw new HttpError(409, "DISTRO_BUSY: may dang chay WO; cho xong truoc");
      if (createBusy) throw new HttpError(409, "CREATE_BUSY: dang tao hoac cap nhat mot may khac");
      const id = `job${++jobSeq}`; const job = { id, name, kind: "cli_update", status: "running", steps: [], started_at: now().toISOString() };
      createJobs.set(id, job); createBusy = true;
      log({ level: "info", msg: `Owner bam cap nhat CLI trong ${name}` });
      // G5-13: kiểm lại "không còn ghế" bên trong khóa của máy (mở ghế dùng cùng khóa này).
      lock.run(name, async () => { await requireWoCleanup(name); if (activeSessions(name).length) throw new Error("DISTRO_BUSY: co ghe vua mo trong may nay; dung ghe roi bam lai"); return withoutChat(name, () => wsl.updateClis(name, { onStep: (s) => job.steps.push({ at: now().toISOString(), step: s }) })); })
        .finally(() => { for (const provider of VENDORS) limits.forget(name, provider); for (const a of accounts.list({ distro: name })) limits.forget(name, a); })
        .then((v) => { job.status = v.ok ? "done" : "failed_check"; job.result = v; log({ level: v.ok ? "info" : "warn", msg: `Cap nhat CLI ${name}: ${v.clis.map((c) => `${c.bin} ${c.installed}`).join(", ")}; kiem may ${v.ok ? "DAT" : "KHONG DAT"}` }); })
        .catch((e) => { job.status = "error"; job.error = String(e.message ?? e).slice(0, 400); log({ level: "warn", msg: `Cap nhat CLI ${name} loi: ${job.error}` }); })
        .finally(() => { createBusy = false; job.ended_at = now().toISOString(); });
      return { job: id };
    } },
    { method: "GET", path: "/api/wsl/jobs/:id", handler: ({ params }) => { const j = createJobs.get(params.id); if (!j) throw new HttpError(404, "JOB_NOT_FOUND"); return j; } },
    { method: "POST", path: "/api/wsl/distros/:name/verify", handler: async ({ params }) => {
      if (!wsl.owns(params.name)) throw new HttpError(404, "App khong quan ly distro nay");
      const v = await wsl.verify(params.name);
      log({ level: v.ok ? "info" : "warn", msg: `Kiem distro ${params.name}: ${v.ok ? "DAT" : "KHONG DAT"}` });
      return v;
    } },
    // D-101: ghi lại cấu hình chuẩn của bản app hiện tại vào distro (sau khi nâng cấp app). Từ chối khi distro còn ghế chạy.
    // V16-GOP G19: chỉ bị chặn bởi ghế đang chạy thật; ghế đã thoát và chỉ còn chờ dọn (cleanup_pending) không chặn và được coi là đã dọn sau khi dừng distro.
    { method: "POST", path: "/api/wsl/distros/:name/reconfigure", handler: async ({ params }) => {
      if (!wsl.owns(params.name)) throw new HttpError(404, "App khong quan ly distro nay");
      if (liveSessions(params.name).length) throw new HttpError(409, "DISTRO_BUSY: con ghe dang chay trong may nay; dung ghe truoc");
      if (woStarts.has(params.name) || autoRunner?.hasActiveDistro(params.name)) throw new HttpError(409, "DISTRO_BUSY: may dang chay WO; cho xong truoc");
      await recovery;
      return lock.run(params.name, async () => {
        if (liveSessions(params.name).length) throw new HttpError(409, "DISTRO_BUSY: con ghe dang chay trong may nay; dung ghe truoc");
        if (woStarts.has(params.name) || autoRunner?.hasActiveDistro(params.name)) throw new HttpError(409, "DISTRO_BUSY: may dang chay WO; cho xong truoc");
        const priorWoTags = pendingWoTags(params.name).map((t) => t.tag);
        const priorPendingPty = ptys.active()
          .filter((s) => sameDistro(s.distro, params.name) && s.status === "cleanup_pending")
          .map((s) => s.id);
        const priorPendingAcp = acps.active()
          .filter((s) => sameDistro(s.distro, params.name) && s.status === "cleanup_pending")
          .map((s) => s.id);
        let v;
        try {
          v = await withoutChat(params.name, () => wsl.reconfigure(params.name, {
            onTerminated: () => {
              for (const tag of priorWoTags) untrack(tag);
              for (const tag of leftChats(params.name)) chatCleaned(tag);
              clearLimitTags(params.name);
              logins.releaseDistro(params.name);
              for (const [tag, d] of [...authTags]) if (sameDistro(d, params.name)) untrackAuth(tag);
              if (priorPendingPty.length) ptys.markCleaned(priorPendingPty);
              if (priorPendingAcp.length) acps.markCleaned(priorPendingAcp);
              if (priorWoTags.length && !hasPendingWoCleanup(params.name)) {
                wos.confirmConnectorCleanup(params.name);
              }
            },
          }), { restarts: true });
        } catch (e) { throw new HttpError(409, e.message); }
        const cliNote = v.shared_cli_ok === false ? `; CLI dung chung loi (${v.shared_cli_error})` : "";
        const lvl = v.ok && v.shared_cli_ok !== false ? "info" : "warn";
        log({ level: lvl, msg: `Cap nhat cau hinh distro ${params.name}: ${v.ok ? "DAT" : "KHONG DAT"}${cliNote}` });
        return v;
      });
    } },
    // V1.2 (sau G5R4): nhận quản lý máy tạo trước V1.2 (Owner gõ đúng tên). Trong khóa theo máy; không chạy khi còn ghế.
    { method: "POST", path: "/api/wsl/distros/:name/adopt", handler: async ({ params, body }) => {
      if (!wsl.owns(params.name)) throw new HttpError(404, "App khong quan ly distro nay");
      return lock.run(params.name, async () => {
        if (activeSessions().some((x) => x.distro === params.name)) throw new HttpError(409, "DISTRO_BUSY: con ghe dang chay trong may nay; dung ghe truoc");
        try { const r = await withoutChat(params.name, () => wsl.adopt(params.name, { confirm: body?.confirm })); log({ level: "warn", msg: `Nhan quan ly may ${params.name} (ghi GUID)` }); return r; }
        catch (e) {
          const failure = new HttpError(/CONFIRM_MISMATCH/.test(e.message) ? 400 : 409, e.message);
          if (e.checks) failure.errors = badChecks(e.checks).map(({ code, message }) => ({ field: code, message }));
          throw failure;
        }
      });
    } },
    // D-104: server không đọc thân DELETE; tên xác nhận đi qua ?confirm= (tên máy, không bí mật).
    { method: "DELETE", path: "/api/wsl/distros/:name", handler: async ({ params, body, query }) => {
      if (activeSessions().some((x) => x.distro === params.name)) throw new HttpError(409, "DISTRO_BUSY: con ghe dang chay trong may nay; dung ghe truoc");
      return lock.run(params.name, async () => {
        if (activeSessions().some((x) => x.distro === params.name)) throw new HttpError(409, "DISTRO_BUSY: con ghe dang chay trong may nay; dung ghe truoc");
        let released = false;
        const release = (info = null) => {
          if (released) return;
          released = true;
          logins.releaseDistro(params.name);
          // A1-13: dọn metadata tài khoản thuộc đúng định danh distro vừa được WSL xác nhận gỡ.
          if (info?.distro_identity) {
            try {
              const purged = purgeDistroAccounts({
                store: accounts, local, distro: params.name, distroIdentity: info.distro_identity,
                onPurged: (acctInfo) => {
                  invalidateAccountCache(acctInfo);
                  dash.removeAccountFromProjects(acctInfo.account_id);
                },
              });
              if (purged.purged.length) {
                log({ level: "info", msg: `Da don ${purged.purged.length} tai khoan cua may ${params.name}` });
              }
            } catch {
              log({ level: "warn", msg: `Chua don duoc metadata tai khoan cua may ${params.name}` });
            }
          }
        };
        try {
          // L4-02: giải phóng chốt đăng nhập ngay khi WSL xác nhận gỡ, trước các bước dọn có thể báo lỗi.
          const r = await withoutChat(params.name, () => wsl.remove(params.name, {
            confirm: query?.confirm ?? body?.confirm,
            onUnregistered: release,
          }));
          release();
          clearLegacyAuthForDistro(params.name);
          await plChat.forget(params.name);
          for (const tag of leftChats(params.name)) chatCleaned(tag);
          clearLimitTags(params.name);
          log({ level: "warn", msg: `Xoa distro ${params.name}` });
          for (const t of tracker.list()) if (t.distro === params.name) untrack(t.tag);
          return r;
        } catch (e) { throw new HttpError(e.message.startsWith("NOT_OWNED") ? 404 : 400, e.message); }
      });
    } },
    // LOGIN-1: đọc trạng thái tài khoản cả ba hãng trong máy công ty; hạn giờ 20 giây mỗi lệnh, một hãng lỗi không hỏng hãng khác.
    { method: "GET", path: "/api/wsl/distros/:name/accounts", handler: async ({ params }) => {
      const name = params.name;
      if (!wsl.owns(name)) throw new HttpError(404, "NOT_OWNED: app khong quan ly may nay");
      try {
        await verifyLegacySeat({
          distro: name, legacyAccounts: accounts.list({ distro: name, origin: "legacy_seat" }), wsl, run: wslRun,
        });
      } catch (e) { throw accountErr(e); }
      const list = await Promise.all(VENDORS.map(async (provider) => {
        const legBefore = accounts.findLegacy(name, provider);
        const epochBefore = legBefore?.auth_epoch ?? null;
        const generation = legacyAuthGeneration(name, provider);
        const busyBefore = logins.isTargetBusy({ distro: name, provider, account: legBefore, accountId: legBefore?.account_id });
        const status = await readAccountStatus(name, provider).catch(() => ({ state: "unknown", account: null, plan: null }));
        const paidApi = isPaidApiStatus(status);
        const record = () => {
          const legNow = accounts.findLegacy(name, provider);
          const stale = generation !== legacyAuthGeneration(name, provider)
            || legNow?.account_id !== legBefore?.account_id || (legNow?.auth_epoch ?? null) !== epochBefore
            || busyBefore || logins.isTargetBusy({ distro: name, provider, account: legNow, accountId: legNow?.account_id });
          if (stale) return { state: "unknown", account: null, plan: null };
          if (status.state === "out") {
            legacyEmails.delete(legacyKey(name, provider));
            noteLegacyAuth(name, provider, "out");
            if (legNow) invalidateIfEpochMatch({ account: legNow, expectedEpoch: epochBefore, nextState: "logged_out" });
          } else if (paidApi) {
            legacyEmails.delete(legacyKey(name, provider));
            noteLegacyAuth(name, provider, "paid_api");
            if (legNow) invalidateIfEpochMatch({ account: legNow, expectedEpoch: epochBefore, nextState: "reauth_pending", paidApi: true });
          } else if (status.state === "in") {
            legacyEmails.set(legacyKey(name, provider), { email: status.account ?? null, plan: status.plan ?? null });
            noteLegacyAuth(name, provider, "in");
            if (legNow) {
              accountPaidApi.delete(legNow.account_id);
              accountEmails.set(legNow.account_id, { epoch: legNow.auth_epoch, email: status.account ?? null, plan: status.plan ?? null });
            }
          }
          return status;
        };
        const observed = legBefore && (status.state === "out" || paidApi) ? await lock.run(name, record) : record();
        return { provider, ...observed, ...(accounts.isLegacyRevoked(name, provider) ? { legacy_revoked: true } : {}) };
      }));
      return { distro: name, accounts: list };
    } },
    // A20-e: vòng đời tài khoản (tạo/liệt kê/đăng nhập/trạng thái/xác nhận $0/đăng xuất/bỏ liên kết/xóa).
    { method: "GET", path: "/api/accounts", handler: ({ query }) => {
      const distro = query?.distro;
      if (distro !== undefined && (typeof distro !== "string" || !NAME_RE.test(distro) || !wsl.owns(distro))) {
        throw new HttpError(distro && NAME_RE.test(distro) ? 404 : 400, "NOT_OWNED: chon distro cong ty do app quan ly");
      }
      const revoked = accounts.listLegacyRevoked(distro ? { distro } : undefined).map((r) => ({
        distro: r.distro, provider: r.provider, reason: r.reason, revoked_at: r.revoked_at,
      }));
      return {
        accounts: accounts.list(distro ? { distro } : undefined).map(accountView),
        ...(revoked.length ? { legacy_revoked: revoked } : {}),
      };
    } },
    { method: "POST", path: "/api/accounts", handler: async ({ body }) => {
      bodyKeys(body, ["distro", "provider", "label", "origin"], "ACCOUNT_BODY");
      const { distro, provider, label, origin } = body;
      if (typeof distro !== "string" || !NAME_RE.test(distro) || !wsl.owns(distro)) throw new HttpError(400, "ACCOUNT_DISTRO: chon distro cong ty do app quan ly");
      if (!VENDORS.includes(provider)) throw new HttpError(400, "ACCOUNT_PROVIDER: hang khong hop le");
      if (origin !== undefined && origin !== "legacy_seat" && origin !== "ao_managed") {
        throw new HttpError(400, "ACCOUNT_ORIGIN: origin phai la legacy_seat hoac ao_managed");
      }
      await recovery;
      try {
        let rec = origin === "legacy_seat"
          ? await ensureLegacySeatAccount({ store: accounts, wsl, run: wslRun, lock, distro, provider, label })
          : await createManagedAccount({ store: accounts, wsl, run: wslRun, lock, distro, provider, label });
        // A1-12: sau khi ánh xạ tài khoản gốc từ V1.8, kiểm phiên hiện có để Owner chỉ cần bấm xác nhận $0.
        if (origin === "legacy_seat" && rec.auth_state === "unverified"
            && !logins.isTargetBusy({ distro: rec.distro, provider: rec.provider, account: rec, accountId: rec.account_id })) {
          await lock.run(distro, async () => {
            const r = await checkAccountLoginStatus({
              store: accounts, local, wsl, run: wslRun, accountId: rec.account_id,
              timeoutMs: accountTimeoutMs, onInvalidateCache: invalidateAccountCache, now, logins,
              checkBillingConfig: (a) => checkBillingCfg(a.distro, a.provider, a),
              track: trackAuth, untrack: untrackAuth, stopLogin: stopAuth,
            });
            if (r.state === "in" && !r.paid_api) {
              accountPaidApi.delete(rec.account_id);
              accountEmails.set(rec.account_id, { epoch: r.account.auth_epoch, email: r.masked_email, plan: r.plan ?? null });
            } else if (r.paid_api) {
              accountPaidApi.set(rec.account_id, r.account.auth_epoch);
              accountEmails.delete(rec.account_id);
            } else if (r.state === "out") {
              accountPaidApi.delete(rec.account_id);
              accountEmails.delete(rec.account_id);
            }
            rec = r.account;
          }).catch(() => {});
        }
        log({ level: "info", msg: `Tao tai khoan ${rec.account_id} (${rec.origin}, ${rec.provider}) trong ${distro}` });
        return { ok: true, account: accountView(rec) };
      } catch (e) { throw accountErr(e); }
    } },
    { method: "POST", path: "/api/accounts/:id/login", handler: async ({ params, body }) => {
      bodyKeys(body ?? {}, ["mode", "confirm_replace"], "ACCOUNT_BODY");
      const acct = accounts.get(params.id);
      if (!acct) throw new HttpError(404, `ACCOUNT_NOT_FOUND: ${params.id}`);
      if (!wsl.owns(acct.distro)) throw new HttpError(400, "Chon distro cong ty do app quan ly");
      const envBad = checkEnv(env);
      if (envBad.length) throw guardFail("Khong dang nhap", envBad);
      if (acct.kill_switch || !acct.enabled) throw new HttpError(409, acct.kill_switch ? "KILL_SWITCH" : "DISABLED");
      const mode = body?.mode === "browser" ? "browser" : "device";
      await recovery;
      return lock.run(acct.distro, async () => {
        if (!wsl.owns(acct.distro)) throw new HttpError(400, "Chon distro cong ty do app quan ly");
        const liveAcct = accounts.get(params.id);
        if (!liveAcct) throw new HttpError(404, `ACCOUNT_NOT_FOUND: ${params.id}`);
        if (liveAcct.kill_switch || !liveAcct.enabled) throw new HttpError(409, liveAcct.kill_switch ? "KILL_SWITCH" : "DISABLED");
        await requireWoCleanup(liveAcct.distro);
        const targetKey = loginTargetKey({ distro: liveAcct.distro, provider: liveAcct.provider, account: liveAcct });
        const { v, ok } = await verifyAccountOk(liveAcct.distro, liveAcct);
        if (!ok) throw guardFail("Distro/tai khoan khong dat chuan, khong dang nhap", badChecks(v.checks));
        await logins.settle({ targetKey, browser: mode === "browser" });
        try {
          logins.checkStart({
            profileId: liveAcct.account_id, accountId: liveAcct.account_id, account: liveAcct,
            provider: liveAcct.provider, distro: liveAcct.distro, mode,
          });
          if (body?.confirm_replace !== true) {
            await verifyAccountIdentity({ account: liveAcct, wsl, run: wslRun });
            await ensureReplaceConfirmed({ distro: liveAcct.distro, provider: liveAcct.provider, account: liveAcct, confirmReplace: false });
          }
          const res = await startAccountLogin({
            logins, store: accounts, local, wsl, run: wslRun, accountId: liveAcct.account_id, mode,
            spawner: loginSpawnerFor(liveAcct.distro, { account: liveAcct }),
            onDone: () => {
              limits.forget(liveAcct.distro, liveAcct);
              if (liveAcct.origin === "legacy_seat") limits.forget(liveAcct.distro, liveAcct.provider);
            },
            onInvalidateCache: invalidateAccountCache,
          });
          log({ level: "info", msg: `Bat dau dang nhap tai khoan ${liveAcct.account_id} trong ${liveAcct.distro}` });
          return res;
        } catch (e) { throw accountErr(e); }
      });
    } },
    { method: "POST", path: "/api/accounts/:id/status", handler: async ({ params }) => {
      const acct = accounts.get(params.id);
      if (!acct) throw new HttpError(404, `ACCOUNT_NOT_FOUND: ${params.id}`);
      await recovery;
      return lock.run(acct.distro, async () => {
        const liveAcct = accounts.get(params.id);
        if (!liveAcct) throw new HttpError(404, `ACCOUNT_NOT_FOUND: ${params.id}`);
        await logins.settle({ distro: liveAcct.distro, provider: liveAcct.provider, account: liveAcct, accountId: liveAcct.account_id });
        try {
          const r = await checkAccountLoginStatus({
            store: accounts, local, wsl, run: wslRun, accountId: liveAcct.account_id,
            timeoutMs: accountTimeoutMs, onInvalidateCache: invalidateAccountCache, now, logins,
            checkBillingConfig: (a) => checkBillingCfg(a.distro, a.provider, a),
            track: trackAuth, untrack: untrackAuth, stopLogin: stopAuth,
          });
          if (r.state === "in" && !r.paid_api) {
            accountPaidApi.delete(liveAcct.account_id);
            accountEmails.set(liveAcct.account_id, { epoch: r.account.auth_epoch, email: r.masked_email, plan: r.plan ?? null });
            if (liveAcct.origin === "legacy_seat") noteLegacyAuth(liveAcct.distro, liveAcct.provider, "in");
          } else if (r.paid_api) {
            accountPaidApi.set(liveAcct.account_id, r.account.auth_epoch);
            accountEmails.delete(liveAcct.account_id);
            if (liveAcct.origin === "legacy_seat") noteLegacyAuth(liveAcct.distro, liveAcct.provider, "paid_api");
          } else if (r.state === "out") {
            accountPaidApi.delete(liveAcct.account_id);
            accountEmails.delete(liveAcct.account_id);
            if (liveAcct.origin === "legacy_seat") noteLegacyAuth(liveAcct.distro, liveAcct.provider, "out");
          }
          return { state: r.state, masked_email: r.masked_email, plan: r.plan ?? null, paid_api: r.paid_api === true, account: accountView(r.account) };
        } catch (e) { throw accountErr(e); }
      });
    } },
    { method: "POST", path: "/api/accounts/:id/attest", handler: ({ params, body }) => {
      bodyKeys(body ?? {}, ["overage_guard_checked_at", "terms_recheck_at", "expected_epoch"], "ACCOUNT_BODY");
      const acct = accounts.get(params.id);
      if (acct) assertNotLoggingIn({ distro: acct.distro, provider: acct.provider, account: acct, accountId: acct.account_id });
      try {
        const r = attestAccount({
          store: accounts, local, accountId: params.id, identity,
          overageGuardCheckedAt: body?.overage_guard_checked_at, termsRecheckAt: body?.terms_recheck_at,
          expectedEpoch: body?.expected_epoch, now,
        });
        log({ level: "info", msg: `Owner xac nhan $0 tai khoan ${params.id} (epoch ${r.account.auth_epoch})` });
        return { ok: true, account: accountView(r.account), attest: r.attest };
      } catch (e) { throw accountErr(e); }
    } },
    { method: "POST", path: "/api/accounts/:id/logout", handler: async ({ params, body }) => {
      bodyKeys(body, ["confirm"], "CONFIRM_REQUIRED");
      if (body.confirm !== true) throw new HttpError(400, "CONFIRM_REQUIRED: can xac nhan dang xuat");
      const acct = accounts.get(params.id);
      if (!acct) throw new HttpError(404, `ACCOUNT_NOT_FOUND: ${params.id}`);
      checkAccountBusy(acct, { preLock: true });
      await recovery;
      checkAccountBusy(acct, { preLock: true });
      return lock.run(acct.distro, async () => {
        await logins.settle({ distro: acct.distro, provider: acct.provider, account: acct, accountId: acct.account_id });
        await settleLimitTags(acct.distro, acct.provider, acct);
        checkAccountBusy(acct);
        await requireWoCleanup(acct.distro);
        try {
          return await withoutChat(acct.distro, async () => {
            if (acct.origin === "legacy_seat") resetLegacyAuth(acct.distro, acct.provider);
            const r = await logoutAccount({
              store: accounts, local, wsl, run: wslRun, accountId: acct.account_id,
              timeoutMs: accountTimeoutMs, onInvalidateCache: invalidateAccountCache, now,
              track: trackAuth, untrack: untrackAuth, stopLogin: stopAuth,
            });
            accountEmails.delete(acct.account_id);
            if (acct.origin === "legacy_seat") noteLegacyAuth(acct.distro, acct.provider, "out");
            if (!r.ok) throw new HttpError(502, "LOGOUT_FAILED: tai khoan chua dang xuat duoc");
            log({ level: "info", msg: `Dang xuat tai khoan ${acct.account_id} trong ${acct.distro}: thanh cong` });
            return { ok: true, account_id: acct.account_id, auth_epoch: r.auth_epoch, state: r.state, account: accountView(r.account) };
          });
        } catch (e) {
          if (e instanceof HttpError) throw e;
          if (/^DISTRO_BUSY\b/.test(e?.message ?? "")) throw new HttpError(409, e.message);
          throw accountErr(e);
        }
      });
    } },
    { method: "POST", path: "/api/accounts/:id/unlink", handler: async ({ params, body }) => {
      bodyKeys(body, ["confirm"], "CONFIRM_REQUIRED");
      if (body.confirm !== true) throw new HttpError(400, "CONFIRM_REQUIRED: can xac nhan bo lien ket");
      const target = accounts.get(params.id);
      if (!target) throw new HttpError(404, `ACCOUNT_NOT_FOUND: ${params.id}`);
      const onUnlinked = (info) => { invalidateAccountCache(info); dash.removeAccountFromProjects(info.account_id); };
      try {
        if (target.origin === "legacy_seat") {
          await recovery;
          const r = await lock.run(target.distro, async () => {
            const cur = accounts.get(params.id);
            if (!cur) throw new HttpError(404, `ACCOUNT_NOT_FOUND: ${params.id}`);
            if (cur.origin !== "legacy_seat") throw new HttpError(409, "ACCOUNT_NOT_LEGACY");
            await logins.settle({ distro: cur.distro, provider: cur.provider, account: cur, accountId: cur.account_id });
            await settleLimitTags(cur.distro, cur.provider, cur);
            checkAccountBusy(cur);
            return unlinkLegacyAccount({ store: accounts, local, accountId: cur.account_id, onUnlinked });
          });
          log({ level: "info", msg: `Bo lien ket tai khoan goc ${params.id}` });
          return { ok: true, ...r };
        }
        await recovery;
        const r = await unlinkManagedAccount({
          store: accounts, local, wsl, run: wslRun, lock, accountId: params.id,
          activeSessions: (t) => [
            ...activeSessions(t.distro),
            ...(hasRunningWo(t.distro) ? [{ distro: t.distro, account_id: t.account_id }] : []),
            ...(plChat.active(t.distro) ? [{ distro: t.distro, account_id: t.account_id }] : []),
            ...(logins.isActive(t.provider, t.distro, t.account_id) ? [{ distro: t.distro, account_id: t.account_id }] : []),
            ...(hasActiveLimitRead(t.distro, t.provider, t) ? [{ distro: t.distro, account_id: t.account_id }] : []),
          ],
          onUnlinked,
        });
        log({ level: "info", msg: `Bo lien ket tai khoan phu ${params.id} (${r.reason})` });
        return { ok: true, ...r };
      } catch (e) { throw accountErr(e); }
    } },
    // A2-08: dọn bản ghi tài khoản thuộc định danh máy đã mất (không đụng user trên máy thay thế).
    { method: "POST", path: "/api/accounts/purge-lost", handler: async ({ body }) => {
      bodyKeys(body, ["distro", "distro_identity", "confirm"], "ACCOUNT_BODY");
      if (body.confirm !== true) throw new HttpError(400, "CONFIRM_REQUIRED: can xac nhan don ban ghi cu");
      await recovery;
      try {
        const r = await purgeLostDistroAccounts({
          store: accounts, local, wsl, lock, distro: body.distro, distroIdentity: body.distro_identity,
          activeSessions: (t) => [
            ...activeSessions(t.distro),
            ...(hasRunningWo(t.distro) ? [{ distro: t.distro, account_id: t.account_id }] : []),
            ...(plChat.active(t.distro) ? [{ distro: t.distro, account_id: t.account_id }] : []),
            ...(logins.isActive(t.provider, t.distro, t.account_id) ? [{ distro: t.distro, account_id: t.account_id }] : []),
            ...(hasActiveLimitRead(t.distro, t.provider, t) ? [{ distro: t.distro, account_id: t.account_id }] : []),
          ],
          onPurged: (info) => { invalidateAccountCache(info); dash.removeAccountFromProjects(info.account_id); },
        });
        log({ level: "warn", msg: `Don ${r.purged.length} ban ghi tai khoan cua dinh danh may da mat (${body.distro})` });
        return { ok: true, ...r };
      } catch (e) { throw accountErr(e); }
    } },
    { method: "DELETE", path: "/api/accounts/:id", handler: async ({ params }) => {
      if (params.id === "seat") throw new HttpError(409, "ACCOUNT_DELETE_FORBIDDEN: cam xoa tai khoan goc seat");
      await recovery;
      // B3-03: chặn xóa tài khoản phụ khi còn WO có phần mã chờ thu hồi gắn với tài khoản đó.
      const pendingRecoverWos = (target) => (!target || target.origin !== "ao_managed" ? [] : wos.list().filter((wo) => {
        const p = wo.pending_stage_recover;
        if (!p?.stage_dir) return false;
        const d = p.distro || wo.distro;
        if (d && !sameDistro(d, target.distro)) return false;
        return p.account_id === target.account_id
          || (p.linux_user && p.linux_user === target.linux_user)
          || (Number.isInteger(p.uid) && p.uid === target.uid);
      }));
      const formatPendingRecoverErr = (list) => {
        const labelOf = (wo) => {
          const title = typeof wo.title === "string"
            ? redact(stripVTControlCharacters(wo.title.replaceAll("\0", ""))).trim().slice(0, 60)
            : "";
          return title ? `${wo.wo_id} (${title})` : wo.wo_id;
        };
        const names = list.slice(0, 5).map(labelOf).join(", ")
          + (list.length > 5 ? ` và ${list.length - 5} WO khác` : "");
        return new HttpError(409, `ACCOUNT_STAGE_RECOVER_PENDING: Chưa xóa được tài khoản phụ này vì còn WO đang chờ thu hồi phần mã đã viết (${names}). `
          + "Hãy thử thu hồi lại hoặc hủy WO này trước khi xóa tài khoản.");
      };
      const prePending = pendingRecoverWos(accounts.get(params.id));
      if (prePending.length) throw formatPendingRecoverErr(prePending);
      let lockedPending = [];
      try {
        const r = await removeAccount({
          store: accounts, local, wsl, run: wslRun, lock, accountId: params.id,
          activeSessions: (target) => {
            lockedPending = pendingRecoverWos(target);
            return [
              ...activeSessions(target.distro),
              ...(lockedPending.length ? [{ distro: target.distro, account_id: target.account_id }] : []),
              ...(hasRunningWo(target.distro) ? [{ distro: target.distro, account_id: target.account_id }] : []),
              ...(plChat.active(target.distro) ? [{ distro: target.distro, account_id: target.account_id }] : []),
              ...(logins.isActive(target.provider, target.distro, target.account_id) ? [{ distro: target.distro, account_id: target.account_id }] : []),
              ...(hasActiveLimitRead(target.distro, target.provider, target) ? [{ distro: target.distro, account_id: target.account_id }] : []),
            ];
          },
          onRemoved: (info) => { invalidateAccountCache(info); dash.removeAccountFromProjects(info.account_id); },
        });
        log({ level: "warn", msg: `Xoa tai khoan bo sung ${r.removed} (${r.linux_user})` });
        return { ok: true, ...r };
      } catch (e) {
        if (lockedPending.length && e?.code === "ACCOUNT_BUSY") throw formatPendingRecoverErr(lockedPending);
        throw accountErr(e);
      }
    } },
    // LOGIN-1: đăng xuất chính thức một hãng trong máy công ty; dùng lại khóa máy và các chốt chặn sẵn có.
    { method: "POST", path: "/api/wsl/distros/:name/accounts/:provider/logout", handler: async ({ params, body }) => {
      const { name, provider } = params;
      if (!Object.hasOwn(LOGIN_COMMANDS, provider)) throw new HttpError(400, "LOGIN_UNSUPPORTED: hang khong hop le");
      if (!wsl.owns(name)) throw new HttpError(404, "NOT_OWNED: app khong quan ly may nay");
      bodyKeys(body, ["confirm"], "CONFIRM_REQUIRED");
      if (body.confirm !== true) throw new HttpError(400, "CONFIRM_REQUIRED: can xac nhan dang xuat");
      const checkBusy = ({ preLock = false } = {}) => {
        if (closing) throw new HttpError(409, "DISTRO_BUSY: app dang dong");
        if (hasRunningWo(name)) throw new HttpError(409, "DISTRO_BUSY: may dang chay WO; cho xong truoc");
        if (activeSessions(name).length) throw new HttpError(409, "DISTRO_BUSY: con ghe dang chay trong may nay; dung ghe truoc");
        if (plChat.active(name)) throw new HttpError(409, "DISTRO_BUSY: Truong du an dang tra loi tren may nay; dung hoac cho xong truoc");
        if (logins.hasLive(provider, name)) throw new HttpError(409, "LOGIN_IN_PROGRESS: dang co luot dang nhap cung hang; huy hoac cho xong truoc");
        if (!preLock && logins.isActive(provider, name)) {
          throw new HttpError(409, "LOGIN_STOP_PENDING: chua xac nhan lenh dang nhap truoc da dung han trong may cong ty; bam thu lai de don lai, neu van con thi bam \"Cap nhat cau hinh may\"");
        }
        const limitBusy = preLock ? !limitJobs.has(name) && hasRunningLimitRead(name, provider) : hasActiveLimitRead(name, provider);
        if (limitBusy) {
          throw new HttpError(409, "DISTRO_BUSY: dang doc han muc cung hang tren may nay; cho xong truoc");
        }
      };
      checkBusy({ preLock: true });
      await recovery;
      checkBusy({ preLock: true });
      return lock.run(name, async () => {
        if (!wsl.owns(name)) throw new HttpError(404, "NOT_OWNED: app khong quan ly may nay");
        await logins.settle({ distro: name, provider });
        await settleLimitTags(name, provider);
        checkBusy();
        await requireWoCleanup(name);
        await logins.settle({ distro: name, provider });
        await settleLimitTags(name, provider);
        checkBusy();
        try {
          return await withoutChat(name, async () => {
            const leg = accounts.findLegacy(name, provider);
            const verified = await verifyLegacySeat({ distro: name, account: leg, wsl, run: wslRun });
            resetLegacyAuth(name, provider);
            if (leg) {
              invalidateAuth({ store: accounts, local, accountId: leg.account_id, nextState: "logged_out", onInvalidateCache: invalidateAccountCache, now });
            } else {
              // B2-01 + A2-04: đặt chốt bền theo (máy, hãng) trước khi gọi CLI đăng xuất dù chưa có bản ghi legacy_seat.
              accounts.markLegacyRevoked(name, provider, { distroIdentity: verified.distro_identity, reason: "logged_out", now });
              quota.forget(name, provider);
              if (a24On) quota.forgetGroup(name, provider, "");
              limits.forget(name, provider);
            }
            const outRes = await runAccountCmd(name, LOGIN_COMMANDS[provider].logout);
            if (outRes.code !== 0) {
              log({ level: "warn", msg: `Dang xuat ${provider} trong ${name}: that bai` });
              throw new HttpError(502, "LOGOUT_FAILED: lenh dang xuat khong thanh cong");
            }
            const status = await readAccountStatus(name, provider);
            if (status.state !== "out") {
              log({ level: "warn", msg: `Dang xuat ${provider} trong ${name}: that bai` });
              throw new HttpError(502, "LOGOUT_FAILED: tai khoan chua dang xuat duoc");
            }
            limits.forget(name, provider);
            legacyEmails.delete(legacyKey(name, provider));
            noteLegacyAuth(name, provider, "out");
            log({ level: "info", msg: `Dang xuat ${provider} trong ${name}: thanh cong` });
            return { ok: true, distro: name, provider, account: status };
          });
        } catch (e) {
          if (e instanceof HttpError) throw e;
          if (/^DISTRO_BUSY\b/.test(e?.message ?? "")) throw new HttpError(409, e.message);
          throw accountErr(e);
        }
      });
    } },
    // WP-16c (A10-UI, ADR §5 điểm 8): đăng nhập thuê bao trong distro. Link/mã chỉ trả cho UI khi đang chờ; không ghi log.
    { method: "POST", path: "/api/profiles/:id/login", handler: async ({ params, body }) => {
      const p = must(params.id);
      const distro = body?.distro;
      if (typeof distro !== "string" || !NAME_RE.test(distro) || !wsl.owns(distro)) throw new HttpError(400, "Chon distro cong ty do app quan ly");
      const bad = [...checkPolicy(p), ...checkEnv(env)];
      if (p.kill_switch) bad.unshift({ code: "KILL_SWITCH", message: "Kill switch dang bat." });
      if (bad.length) { const h = new HttpError(409, `Khong dang nhap: ${bad.map((x) => x.message).join(" ")}`); h.errors = bad.map((x) => ({ field: x.code, message: x.message })); throw h; }
      // G3 P0-2, WO-SEC-1 R11: kiểm distro trước khi đăng nhập; lỗi riêng của Codex không chặn Claude và agy.
      await recovery;
      return lock.run(distro, async () => {
        if (!wsl.owns(distro)) throw new HttpError(400, "Chon distro cong ty do app quan ly");
        await requireWoCleanup(distro);
        const mode = body?.mode === "browser" ? "browser" : "device";
        const leg = accounts.findLegacy(distro, p.provider);
        let verifiedLegacy;
        try { verifiedLegacy = await verifyLegacySeat({ distro, account: leg, wsl, run: wslRun }); } catch (e) { throw accountErr(e); }
        const targetKey = loginTargetKey({ distro, provider: p.provider, account: leg });
        const vd = await wsl.verify(distro);
        const vdOk = p.provider === "openai" ? vd.ok : (vd.non_codex_ok ?? vd.ok);
        if (!vdOk) throw guardFail("Distro khong dat chuan muc 1, khong dang nhap", badChecks(vd.checks));
        await logins.settle({ targetKey, browser: mode === "browser" });
        try {
          logins.checkStart({
            profileId: p.profile_id, accountId: leg?.account_id ?? null, account: leg,
            provider: p.provider, distro, mode,
          });
        } catch (e) { throw new HttpError(409, e.message); }
        await ensureReplaceConfirmed({ distro, provider: p.provider, confirmReplace: body?.confirm_replace === true });
        try {
          resetLegacyAuth(distro, p.provider);
          if (!leg) {
            // B2-01 + A2-04: đặt chốt bền theo (máy, hãng) TRƯỚC khi mở lệnh đăng nhập lại tài khoản gốc chưa ánh xạ.
            accounts.markLegacyRevoked(distro, p.provider, { distroIdentity: verifiedLegacy.distro_identity, reason: "reauth_pending", now });
            quota.forget(distro, p.provider);
            if (a24On) quota.forgetGroup(distro, p.provider, "");
            limits.forget(distro, p.provider);
          }
          // Đăng nhập xong thì số "chưa đăng nhập" cũ không còn đúng.
          const v = logins.start({
            onDone: () => {
              limits.forget(distro, p.provider);
              resetLegacyAuth(distro, p.provider);
              if (leg) limits.forget(distro, leg);
            }, profileId: p.profile_id,
            ...(leg ? { accountId: leg.account_id, account: leg, store: accounts, local, onInvalidateCache: invalidateAccountCache } : {}),
            provider: p.provider, distro, mode, spawner: loginSpawnerFor(distro),
          });
          log({ level: "info", msg: `Bat dau dang nhap ${p.profile_id} trong ${distro}` });
          return v;
        } catch (e) { throw new HttpError(409, e.message); }
      });
    } },
    // WP-18 (A10): ghế pty_cli trong distro công ty.
    { method: "POST", path: "/api/seats/:id/pty/start", handler: async ({ params, body }) => {
      const p = must(params.id);
      if (p.connection_type !== "pty_cli") throw new HttpError(400, "Ho so khong phai kieu pty_cli");
      const distro = body?.distro;
      if (typeof distro !== "string" || !NAME_RE.test(distro) || !wsl.owns(distro)) throw new HttpError(400, "Chon distro cong ty do app quan ly");
      if (body?.account_id !== undefined && body?.account_id !== null && typeof body?.account_id !== "string") {
        throw new HttpError(400, "ACCOUNT_INVALID");
      }
      const bad = wslSeatGuard(p);
      if (bad.length) throw guardFail("Guard chan", bad);
      const resolveSeatAccount = (pCur) => (
        body?.account_id
          ? requireAccountReady(body.account_id, { distro, provider: pCur.provider })
          : requireLegacyReady(distro, pCur.provider)
      );
      const preAcct = resolveSeatAccount(p);
      assertNotLoggingIn({ distro, provider: p.provider, account: preAcct, accountId: preAcct?.account_id });
      await recovery;
      return lock.run(distro, async () => {
        await requireWoCleanup(distro);
        const pNow = must(params.id);
        const badNow = wslSeatGuard(pNow);
        if (badNow.length) throw guardFail("Guard chan", badNow);
        const liveAcct = resolveSeatAccount(pNow);
        await logins.settle({ distro, provider: pNow.provider, account: liveAcct, accountId: liveAcct?.account_id });
        assertNotLoggingIn({ distro, provider: pNow.provider, account: liveAcct, accountId: liveAcct?.account_id });
        if (liveAcct) await verifyAccountIdentity({ account: liveAcct, wsl, run: wslRun });
        const v = await wsl.verify(distro, liveAcct ? { account: liveAcct } : undefined);
        if (!(pNow.provider === "openai" ? v.ok : (v.non_codex_ok ?? v.ok))) throw guardFail("Distro khong dat chuan muc 1", badChecks(v.checks));
        const bill = await checkTurnBilling({ distro, provider: pNow.provider, account: liveAcct });
        if (!bill.ok) {
          if (bill.code === "AUTH_STATUS_UNKNOWN") {
            throw guardFail("AUTH_STATUS_UNKNOWN", [{ code: "AUTH_STATUS_UNKNOWN", message: bill.message }]);
          }
          throw guardFail("Guard chan", bill.reasons.map((code) => ({
            code, message: "Cau hinh hoac phien dang nhap co the tinh tien API (hoac da dang xuat).",
          })));
        }
        let argv;
        try {
          argv = buildArgv({ defs: wslDefs, provider: pNow.provider, args: pNow.args ?? [], ...(liveAcct ? { account: liveAcct } : {}) });
        } catch (e) { throw new HttpError(400, e.message); }
        const sameSeat = (x) => x.profile_id === pNow.profile_id && (x.account_id ?? null) === (liveAcct?.account_id ?? null);
        if (activeSessions().some(sameSeat)) throw new HttpError(409, "PTY_RUNNING: ghe dang chay");
        await sweepBeforeStart(distro);
        const warnings = await agyWarnings(pNow, distro, v, liveAcct);
        const finalAcct = recheckSeatAccountBeforeSpawn(pNow, liveAcct, { distro });
        try {
          const s = ptys.start({
            profileId: pNow.profile_id, distro, argv, ...(finalAcct ? { account: finalAcct } : {}),
            workdir: typeof body?.workdir === "string" ? body.workdir : undefined,
            spawner: ptySpawnerFor(distro, netAllow(distro, pNow.provider)),
            ...(body?.cols != null ? { cols: body.cols } : {}), ...(body?.rows != null ? { rows: body.rows } : {}),
          });
          ledger.recordOpen(pNow.profile_id);
          log({ level: "info", msg: `Mo ghe PTY ${pNow.profile_id} trong ${distro}` });
          return { ...s, warnings };
        } catch (e) { throw new HttpError(409, e.message); }
      });
    } },
    // WP-17 (A10): ghế acp trong distro công ty (chỉ chat; quyền của agent luôn bị từ chối).
    { method: "POST", path: "/api/seats/:id/acp/start", handler: async ({ params, body }) => {
      const p = must(params.id);
      if (p.connection_type !== "acp") throw new HttpError(400, "Ho so khong phai kieu acp");
      const distro = body?.distro;
      if (typeof distro !== "string" || !NAME_RE.test(distro) || !wsl.owns(distro)) throw new HttpError(400, "Chon distro cong ty do app quan ly");
      if (body?.account_id !== undefined && body?.account_id !== null && typeof body?.account_id !== "string") {
        throw new HttpError(400, "ACCOUNT_INVALID");
      }
      const bad = wslSeatGuard(p);
      if (bad.length) throw guardFail("Guard chan", bad);
      const resolveSeatAccount = (pCur) => (
        body?.account_id
          ? requireAccountReady(body.account_id, { distro, provider: pCur.provider })
          : requireLegacyReady(distro, pCur.provider)
      );
      const preAcct = resolveSeatAccount(p);
      assertNotLoggingIn({ distro, provider: p.provider, account: preAcct, accountId: preAcct?.account_id });
      await recovery;
      return lock.run(distro, async () => {
        await requireWoCleanup(distro);
        const pNow = must(params.id);
        const badNow = wslSeatGuard(pNow);
        if (badNow.length) throw guardFail("Guard chan", badNow);
        const liveAcct = resolveSeatAccount(pNow);
        await logins.settle({ distro, provider: pNow.provider, account: liveAcct, accountId: liveAcct?.account_id });
        assertNotLoggingIn({ distro, provider: pNow.provider, account: liveAcct, accountId: liveAcct?.account_id });
        if (liveAcct) await verifyAccountIdentity({ account: liveAcct, wsl, run: wslRun });
        const v = await wsl.verify(distro, liveAcct ? { account: liveAcct } : undefined);
        const vOk = pNow.provider === "openai" ? v.ok : (v.non_codex_ok ?? v.ok);
        if (!vOk) throw guardFail("Distro khong dat chuan muc 1", badChecks(v.checks));
        const bill = await checkTurnBilling({ distro, provider: pNow.provider, account: liveAcct });
        if (!bill.ok) {
          if (bill.code === "AUTH_STATUS_UNKNOWN") {
            throw guardFail("AUTH_STATUS_UNKNOWN", [{ code: "AUTH_STATUS_UNKNOWN", message: bill.message }]);
          }
          throw guardFail("Guard chan", bill.reasons.map((code) => ({
            code, message: "Cau hinh hoac phien dang nhap co the tinh tien API (hoac da dang xuat).",
          })));
        }
        let argv;
        try {
          argv = buildArgv({ defs: wslDefs, provider: pNow.provider, args: pNow.args ?? [], ...(liveAcct ? { account: liveAcct } : {}) });
        } catch (e) { throw new HttpError(400, e.message); }
        const sameSeat = (x) => x.profile_id === pNow.profile_id && (x.account_id ?? null) === (liveAcct?.account_id ?? null);
        if (activeSessions().some(sameSeat)) throw new HttpError(409, "ACP_RUNNING: ghe dang chay");
        await sweepBeforeStart(distro);
        const warnings = await agyWarnings(pNow, distro, v, liveAcct);
        const finalAcct = recheckSeatAccountBeforeSpawn(pNow, liveAcct, { distro });
        try {
          const s = await acps.start({
            profileId: pNow.profile_id, distro, argv, ...(finalAcct ? { account: finalAcct } : {}),
            spawner: ptySpawnerFor(distro, netAllow(distro, pNow.provider)), mode: acpMode(pNow),
          });
          ledger.recordOpen(pNow.profile_id);
          log({ level: "info", msg: `Mo ghe ACP ${pNow.profile_id} trong ${distro} (che do ${s.mode})` });
          return { ...s, warnings };
        } catch (e) { throw new HttpError(409, e.message); }
      });
    } },
    // G3 P0-3: danh sách ghế đang chạy (PTY và ACP) để UI mở lại hoặc dừng; đóng khung không làm mất quyền điều khiển ghế.
    { method: "GET", path: "/api/sessions", handler: () => ({ sessions: activeSessions() }) },
    { method: "GET", path: "/api/acp/:sid", handler: ({ params, query }) => { try { return acps.events(params.sid, Number(query?.since) || 0); } catch (e) { throw new HttpError(404, e.message); } } },
    { method: "POST", path: "/api/acp/:sid/prompt", handler: ({ params, body }) => { askAgain(body ?? {}, [body?.text]); try { return acps.prompt(params.sid, body?.text); } catch (e) { throw new HttpError(409, e.message); } } },
    { method: "POST", path: "/api/acp/:sid/cancel", handler: ({ params }) => { try { return acps.cancel(params.sid); } catch (e) { throw new HttpError(409, e.message); } } },
    { method: "POST", path: "/api/acp/:sid/stop", handler: async ({ params }) => { const s = acps.sessions.get(params.sid); if (!s) throw new HttpError(404, "ACP_NOT_FOUND"); return lock.run(s.distro, () => acps.stop(params.sid)); } },
    { method: "GET", path: "/api/pty/:sid", handler: ({ params, query }) => { try { const q = query?.since; return ptys.output(params.sid, q == null ? undefined : Number(q)); } catch (e) { throw new HttpError(404, e.message); } } },
    { method: "POST", path: "/api/pty/:sid/resize", handler: ({ params, body }) => { try { return ptys.resize(params.sid, body?.cols, body?.rows); } catch (e) { throw new HttpError(409, e.message); } } },
    { method: "POST", path: "/api/pty/:sid/input", handler: ({ params, body }) => { try { return ptys.input(params.sid, body?.text); } catch (e) { throw new HttpError(409, e.message); } } },
    { method: "POST", path: "/api/pty/:sid/stop", handler: async ({ params }) => { const s = ptys.sessions.get(params.sid); if (!s) throw new HttpError(404, "PTY_NOT_FOUND"); return lock.run(s.distro, () => ptys.stop(params.sid)); } },
    // LOGIN-1 (L1-02, L2-07): bắt buộc có distro do app quản lý; chỉ trả id, profile_id, provider, mode, status (link và mã lấy khi bấm Tiếp tục).
    { method: "GET", path: "/api/logins", handler: ({ query }) => {
      const distro = query.distro;
      if (typeof distro !== "string" || !NAME_RE.test(distro)) {
        throw new HttpError(400, "Chon distro cong ty do app quan ly");
      }
      if (!wsl.owns(distro)) {
        throw new HttpError(404, "NOT_OWNED: app khong quan ly may nay");
      }
      return { logins: logins.pending(distro) };
    } },
    { method: "GET", path: "/api/login/:sid", handler: ({ params }) => { try { return logins.view(params.sid); } catch (e) { throw new HttpError(404, e.message); } } },
    // LOGIN-1: mở link của lượt đang chờ trong Edge InPrivate; không nhận link từ thân yêu cầu.
    { method: "POST", path: "/api/login/:sid/open-private", handler: async ({ params }) => {
      const s = logins.sessions.get(params.sid);
      if (!s) throw new HttpError(404, "LOGIN_NOT_FOUND");
      if (s.foreign_url && !s.url) throw new HttpError(409, "LOGIN_FOREIGN_URL: link khong thuoc ten mien nha cung cap");
      if (s.status !== "waiting_user" || !s.url) throw new HttpError(409, "LOGIN_NOT_WAITING");
      if (!allowedAuthUrl(s.provider, s.url)) throw new HttpError(409, "LOGIN_FOREIGN_URL: link khong thuoc ten mien nha cung cap");
      const where = s.distro ? ` trong ${s.distro}` : "";
      try {
        await runOpenPrivate(s.url);
      } catch (e) {
        if (e instanceof HttpError) throw e;
        if (e?.code === "EDGE_NOT_FOUND") {
          log({ level: "warn", msg: `Mo cua so rieng tu ${s.provider}${where}: khong co Edge` });
          throw new HttpError(409, `EDGE_NOT_FOUND: ${EDGE_MISSING_MSG}`);
        }
        log({ level: "warn", msg: `Mo cua so rieng tu ${s.provider}${where}: that bai` });
        throw new HttpError(409, `EDGE_OPEN_FAILED: ${EDGE_OPEN_FAILED_MSG}`);
      }
      log({ level: "info", msg: `Mo cua so rieng tu ${s.provider}${where}: thanh cong` });
      return { ok: true };
    } },
    { method: "POST", path: "/api/login/:sid/code", handler: ({ params, body }) => { try { return logins.submitCode(params.sid, body?.code); } catch (e) { throw new HttpError(409, e.message); } } },
    { method: "POST", path: "/api/login/:sid/cancel", handler: async ({ params }) => {
      let before;
      try { before = logins.view(params.sid); } catch (e) { throw new HttpError(404, e.message); }
      if (!["starting", "waiting_user"].includes(before.status)) {
        return { ...before, already_handled: true, message: "Đã xử lý: phiên đăng nhập này đã kết thúc." };
      }
      const v = logins.cancel(params.sid);
      await logins.settleSession(params.sid);
      log({ level: "info", msg: `Huy dang nhap ${v.profile_id}` });
      return logins.view(params.sid);
    } },
    { method: "GET", path: "/api/logs", handler: ({ query }) => ({ logs: ledger.logs({ level: query.level, q: query.q, source: query.source, limit: query.limit }) }) },
    { method: "GET", path: "/api/export", handler: () => ({ text: store.exportPortable() }) },
    // D-97: nút "Thoát app" trên giao diện. Trả lời trước, rồi main.mjs dừng ghế (có dọn) và thoát tiến trình.
    { method: "POST", path: "/api/app/quit", handler: () => {
      if (!quitHook) throw new HttpError(409, "QUIT_UNAVAILABLE");
      log({ level: "info", msg: "Owner bam Thoat app" });
      setImmediate(() => quitHook("ui"));
      return { ok: true, quitting: true };
    } },
    { method: "POST", path: "/api/import", handler: ({ body }) => {
      try { const ids = store.importPortable(String(body.text ?? "")); if (store.rejected?.length) log({ level: "warn", msg: `Bo qua ${store.rejected.length} ho so hong` }); log({ level: "info", msg: `Import ${ids.length} ho so` }); emit({ type: "profiles" }); return { ok: true, imported: ids }; } catch (e) { invalid(e); }
    } },
  ];

  // A29 E1: vòng tự chạy đi qua đúng các route ở trên với phiên riêng, nên mọi cổng vẫn áp như khi người dùng bấm.
  const planInfo = (project, draftDigest) => {
    const options = reviewOptions(planProject(project, { requireIntake: false }));
    const { active } = options.store.planApproval();
    if (!active) return { snapshot_phases: [], phase: null, plan: null, draft_plan: null, draft_paths: null, paths: [] };
    const open = (digest) => {
      const { files, manifest } = approvalSnapshot(options, digest);
      return { manifest, plan: JSON.parse(files.find((f) => f.path === "plan/plan.json").bytes.toString("utf8")) };
    };
    // Phạm vi của cả kế hoạch: mọi việc và mọi tệp test của mọi giai đoạn.
    const pathsOf = (plan) => deriveAutoPaths([{ project, allow: [...plan.phases.flatMap((p) => [...p.wos.flatMap((w) => w.allow), ...(p.test_globs ?? [])]), "acceptance/**"] }]);
    const now0 = open(active.digest), draft = draftDigest && draftDigest !== active.digest ? open(draftDigest) : null;
    return { snapshot_phases: now0.plan.phases.map((p) => p.id), phase: now0.manifest.phase, plan: now0.plan, paths: pathsOf(now0.plan),
      draft_plan: draft?.plan ?? null, draft_paths: draft ? pathsOf(draft.plan) : null };
  };
  const mandateSpend = (id) => { try { return ensureApiReview().budget.spendForMandate(id).usd; } catch { return null; } };
  releases = createReleases({ dataDir, now, emit, log, run: wslRun, spawnImpl: spawnImpl ?? spawn, git: (...args) => wos.git(...args), wos, projects: plProject, mandates, bodyKeys,
    track, untrack, redact: (text) => redact(text), onKeyOpen: () => { redact = mkRedact(); }, spendOf: mandateSpend,
    downloads: env.USERPROFILE ? path.join(env.USERPROFILE, "Downloads") : dataDir,
    ...(releaseParts ?? {}),
    vendorOf: (wo) => {
      const last = (wo.runs ?? []).findLast((r) => r.role === "auditor" && r.verdict === "PASS");
      return last ? resolveReviewerVendors({ reviewer: last.provider, reviewerModel: last.model ?? "", a24: a24On })[0] ?? last.provider : null;
    },
    // Đang đưa lên thì máy công ty đó không mở việc AI nào, và ngược lại.
    // Quay lui và khôi phục là đường cứu bản hỏng: không chờ máy khác, không chiếm suất.
    idle: (distro, kind) => {
      if (!["deploy", "rollback", "restore"].includes(kind)) throw new Error("RELEASE_KIND");
      if (closing || hasRunningWo(distro) || wos.hasBusy(distro) || hasPendingWoCleanup(distro)) return "WO_BUSY";
      return kind === "deploy" ? machineGate.check(distro, { deploy: true }) : null;
    },
    hold: async (distro, work, kind) => {
      if (kind !== "deploy") lightStarts.add(distro);
      woStarts.add(distro);
      try { return await work(); } finally { woStarts.delete(distro); lightStarts.delete(distro); }
    },
    revoke: async (row) => { await pilot?.stop(row.distro, row.project, "release"); } });
  routes.push(...releases.routes);
  void recovery.then(() => releases.releaser.boot()).catch((error) => log({ level: "warn", msg: "Khoi dong: chua doi soat duoc so phat hanh: " + (error?.code ?? error?.message) }));
  const pilotParts = a22On ? createPilot({ redact: (text) => redact(text), releases, hold: (distro, step, work) => machineGate.hold(distro, { deploy: step === "deploy" }, work), dataDir, now, emit, log, mandates, plProject, bodyKeys, wos, autoStore, planInfo,
    busy: (distro) => closing || hasRunningWo(distro), accountsFor: buildAutoPreviewAccounts, normalizeAcks: normalizeOverageAcksInput, derivePaths: deriveAutoPaths,
    cleanText: (value) => isCleanAutoText(value, forwardRedactor(() => redact)),
    // Có kế hoạch đang dùng thì chạy theo kế hoạch; dự án tắt kế hoạch bắt buộc thì chạy theo danh sách việc.
    planMode: (distro, project) => {
      const legacy = Boolean(local.planLegacy(distro, project));
      if (planGate !== false && planFlagOn && !legacy) {
        try { if (planInfo(project, null).phase) return "plan"; } catch { /* chưa đọc được kế hoạch: xét tiếp theo cài đặt */ }
      }
      return planGate === false || projectPolicy(project).need_plan === "off" ? "list" : "none";
    },
    spendOf: mandateSpend,
    stopWork: async (m) => {
      stopPlanRuns(m.distro, m.project);
      await autoRunner.stop(m.distro, m.project).catch((error) => { if (error?.code !== "AUTO_NOT_FOUND") throw error; });
      for (const wo of wos.list()) if (wo.project === m.project && sameDistro(wo.distro, m.distro) && wo.status === "running") await wos.stop(wo.wo_id);
    },
    call: async (method, routePath, m, { params = {}, query = {}, body = {} } = {}) => {
      if (closing) throw new HttpError(409, "AUTO_BUSY");
      const mark = pilotSession(m.id);
      pilotOwners.set(sha256Hex(mark), pilotLabel(m.id));
      return routes.find((r) => r.method === method && r.path === routePath).handler({ params, query, body, req: { headers: { [TOKEN_HEADER]: mark }, pilot: m.id } });
    } }) : null;
  const pilot = pilotParts?.pilot ?? null;
  // Giấy đang hiệu lực sẽ tự chạy lại việc vừa dừng, nên Dừng tay cũng phải thu hồi giấy.
  const stopMandate = async (distro, project) => {
    if (!pilot || !mandates.budgetFor(distro, project)) return false;
    await pilot.stop(distro, project, "user");
    return true;
  };
  // Công tắc Chạy cả loạt đang tắt: vẫn trả lời để thẻ dự án chỉ được chỗ bật, thay vì ẩn hẳn tính năng.
  if (!a22On) routes.push({ method: "GET", path: "/api/mandate", handler: () => ({ off: true }) });
  if (pilotParts) {
    routes.push(...pilotParts.routes);
    void recovery.then(() => { if (!closing) { pilot.boot(); pilot.start(); } }).catch(() => log({ level: "warn", msg: "Khoi dong: chua mo duoc vong tu chay" }));
  }

  let quitHook = null;
  return {
    instance: appInstance,
    store, routes, log, ledger, pins, seatsRoot, guard, emit, seats, events, apiKeys,
    get apiBudget() { return apiBudget; }, get apiReviewer() { return apiReviewer; },
    wsl, logins, limits, ptys, acps, wos, dash, features, plChat, tracker, recovery, lock, machineGate, accounts, quota, projects, invalidateAccountCache,
    ...(a22On ? { autoStore, autoRunner, mandates, pilot } : {}), releases,
    attach(s) { server = s; redact = mkRedact(); },
    onQuit(fn) { quitHook = fn; },
    // Thoát êm: dừng đăng nhập và mọi ghế qua stop() (kiểm dọn cgroup), không chờ quá timeoutMs.
    async shutdown(timeoutMs = 20000) {
      closing = true;
      machineGate.close();
      void pilot?.close();
      apiBudget?.shutdown("app_shutdown");
      apiKeys.clearMemory();
      logins.stopAll();
      const all = Promise.allSettled([
        ...(autoRunner ? [autoRunner.shutdown()] : []),
        logins.settle(), ptys.stopAll(), acps.stopAll(), wos.stopAll(), stopLimits(), plChat.stopAll(), projectOverview.stop(), releases.releaser.close(),
      ]);
      const done = await Promise.race([all.then(() => true), new Promise((r) => setTimeout(r, timeoutMs).unref?.())]);
      if (!done) log({ level: "warn", msg: `Het gio cho khi thoat: ${tracker.list().length} ma phien chua xac nhan don xong, lan mo app sau se don tiep` });
    },
    redact: (t) => redact(t),
    close() {
      closing = true;
      machineGate.close();
      void pilot?.close();
      void releases.releaser.close();
      apiBudget?.close();
      apiKeys.close();
      if (autoRunner) void autoRunner.shutdown().catch(() => {});
      void wos.stopAll().catch(() => {});
      void plChat.stopAll().catch(() => {});
      void projectOverview.stop().catch(() => {});
      void stopLimits().catch(() => {});
      logins.stopAll();
      for (const s of [...ptys.sessions.values(), ...acps.sessions.values()]) {
        if (["running", "starting", "idle", "busy"].includes(s.status)) {
          try { s.child.kill(); } catch { /* */ }
        }
      }
      ledger.close();
    },
  };
}
