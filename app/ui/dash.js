import { accountActionTarget, accountRowTarget, buildLimitBars, entryNeedsLogin, formatLimitReadAt, formatStaleReadAt, formatV03Error, isClaudeViaAgy, isPlainLinkClick, isV03Text, KINDS, limitBlockedDisplay, limitStatusDisplay, limitWarning, modelOptionLabel, renderRichError, roleLimitWarnings, seatDetail, seatLabelByChannel, seatWithModel, v03UserMessage, woSeatLabel } from "./shell.js";
import { createPolicyPanels } from "./policy.js";
import { THEME_LABELS, THEME_MODES } from "./theme.js";

export const PANE_DETAIL_TIMEOUT_MS = 15_000;

const ROLE = new Map([
  ["coder", "Viết code"], ["auditor", "Rà soát"], ["backup", "Dự phòng"],
  ["idle", "Nghỉ"], ["analyst", "Phân tích"], ["pl", "Điều phối"],
]);
const STATUS = new Map([
  ["draft", "Bản nháp"], ["needs_owner", "Cần bạn"], ["wait", "Đang chờ"],
  ["blocked", "Bị chặn"], ["reverted", "Đã hoàn tác"], ["stopped", "Đã dừng"],
  ["empty", "Không có thay đổi"], ["ready", "Sẵn merge"], ["ready_backlog", "Sẵn merge (có việc để sau)"],
  ["ready_unreviewed", "Sẵn merge (chưa rà)"],
  ["running", "Đang chạy"], ["merged", "Đã merge"], ["discarded", "Đã bỏ"],
  ["plan_draft_ready", "Đã có bản kế hoạch"],
]);
const DECISION_LABEL = new Map([
  ["BACKLOG", "Chốt để sau (BACKLOG)"],
  ["CONTINUE", "Đề nghị sửa tiếp (CONTINUE)"],
  ["REJECTED", "Từ chối chốt (REJECTED)"],
  ["NONE", "Không chốt"],
]);
const isReadyStatus = (status) => ["ready", "ready_backlog", "ready_unreviewed"].includes(status);
const mergeHeadOf = (wo) => (wo?.status === "ready_unreviewed" ? wo.unreviewed_head : wo?.status === "ready_backlog"
  ? (wo.audited_head === undefined ? wo.reviewed_head : null) : wo?.audited_head);
const backlogCount = (wo) => (Number.isInteger(wo?.backlog_count) ? wo.backlog_count
  : Array.isArray(wo?.backlog_items) ? wo.backlog_items.length : 0);
const backlogTag = (wo) => `còn ${backlogCount(wo)} lỗi đã chốt để sau`;
const MODE = new Map([
  ["tiet_kiem", "Tiết kiệm"], ["can_bang", "Cân bằng"], ["chat_luong", "Chất lượng cao"],
]);
const EFFORT = new Map([["", "mặc định"], ["low", "thấp"], ["medium", "trung bình"], ["high", "cao"], ["xhigh", "rất cao"]]);
const VENDOR = new Map([["openai", "OpenAI"], ["google", "Google"], ["anthropic", "Anthropic"]]);
const SEAT = new Map([["openai", "Codex"], ["google", "Gemini"], ["anthropic", "Claude"], ["human", "Owner"]]);
const LESSON_STATUS = new Map([
  ["draft", "Bản nháp"], ["approved", "Đã duyệt"], ["rejected", "Đã từ chối"],
]);
const LESSON_CONFIDENCE = new Map([
  ["high", "Cao"], ["medium", "Trung bình"], ["low", "Thấp"],
]);
const LESSON_VERDICT = new Map([
  ["helped", "Có ích"], ["hurt", "Gây hại"], ["no_effect", "Không đổi"], ["confounded", "Nhiễu (đổi người viết)"],
]);
const LESSON_SCOPE = new Map([
  ["fact", "Dữ kiện thời điểm"], ["procedure", "Quy trình"],
]);
const isLessonNotInjected = (lesson) => lesson.verdict === "confounded"
  || lesson.verdict === "hurt" || lesson.confidence === "low";
const COLUMNS = ["Cần bạn", "Đang rà", "Sẵn merge", "Đang chạy"];
const CHECKOUT_RECOVERY = new Map([
  ["checkout_absent", "Chưa tạo nhánh làm việc"],
  ["checkout_mismatch", "Nhánh hoặc thư mục làm việc không khớp, cần bạn xem"],
  ["checkout_git_unconfirmed", "Lệnh Git cũ chưa kết thúc, thử lại sau"],
  ["checkout_incomplete", "Nhánh làm việc tạo dở"],
  ["checkout_locked_unconfirmed", "Nhánh làm việc tạo dở"],
]);
const NOT_ADOPTED_TEXT = "Máy công ty này chưa được nhận quản lý. Vào mục Máy công ty, bấm Nhận quản lý máy này.";
const GIT_TRUST_UNREADABLE_TEXT = "Không đọc được cấu hình Git của dự án, cần kiểm tra trong máy.";
const BUSY_DIALOG_TEXT = "Yêu cầu trước chưa xong, chờ một chút.";
const GIT_TRUST_FIRST_NOTE = "Lần đầu xác nhận. Chỉ xác nhận nếu bạn biết nguồn của repo này.";
const GIT_TRUST_REPEAT_NOTE = "AO chỉ chạy Git khi cấu hình này đúng bản bạn đã xem. Nếu bạn không tự sửa các tệp dưới đây, đừng xác nhận.";
const STANDARD_GIT_HOOK_SAMPLES = new Set([
  "hooks/applypatch-msg.sample",
  "hooks/commit-msg.sample",
  "hooks/fsmonitor-watchman.sample",
  "hooks/post-update.sample",
  "hooks/pre-applypatch.sample",
  "hooks/pre-commit.sample",
  "hooks/pre-merge-commit.sample",
  "hooks/pre-push.sample",
  "hooks/pre-rebase.sample",
  "hooks/pre-receive.sample",
  "hooks/prepare-commit-msg.sample",
  "hooks/push-to-checkout.sample",
  "hooks/sendemail-validate.sample",
  "hooks/update.sample",
]);
const DIFF_ERROR_TEXT = new Map([
  ["WO_BUSY", "Máy đang chạy WO khác. Diff sẽ hiện khi chạy xong."],
  ["WO_GIT_TRUST", "Cấu hình Git của dự án chưa được xác nhận."],
  ["DISTRO_IDENTITY", "Máy công ty này không phải máy đã chạy WO."],
  ["DISTRO_NOT_ADOPTED", NOT_ADOPTED_TEXT],
]);
const NO_POLL_DIFF_ERRORS = new Set(["WO_GIT_TRUST", "DISTRO_IDENTITY", "DISTRO_NOT_ADOPTED"]);
const WO_ERROR = new Map([
  ["WO_BUSY", "Máy đang chạy WO khác, chờ chạy xong rồi thử lại."],
  ["WO_PARALLEL_BUSY", "Máy công ty khác đang chạy việc hoặc đang phát hành. Chờ máy đó xong rồi bấm lại."],
  ["WO_PARALLEL_RAM", "Máy tính còn ít bộ nhớ nên chưa chạy thêm máy thứ hai. Thử lại sau."],
  ["WO_PARALLEL_WAIT", "Đang đo bộ nhớ trước khi chạy máy thứ hai. Thử lại sau vài giây."],
  ["BIZ_VENDOR", "Hãng AI này chưa được nhận dữ liệu kinh doanh của dự án trên máy này. Đổi ở Cài đặt, Luật của dự án, mục Dữ liệu và mạng."],
  ["WO_GIT_TRUST", "Cấu hình Git của dự án chưa được xác nhận."],
  ["DISTRO_IDENTITY", "Máy công ty này không phải máy đã chạy WO."],
  ["DISTRO_NOT_ADOPTED", NOT_ADOPTED_TEXT],
  ["WO_MERGE_STALE", "WO đã có bản mới hơn bản bạn đang xem. Xem lại diff rồi bấm Merge."],
  ["WO_MERGE_DONE", "WO này đã merge từ trước, lúc app bị tắt giữa chừng. AO vừa ghi lại."],
  ["WO_MERGE_PENDING", "Lần merge trước bị ngắt và AO chưa kiểm được main đã nhận hay chưa. Thử lại sau, hoặc bấm Merge để AO kiểm lại."],
  ["WO_MERGE_REFUSED", "Không thể merge bản này lúc này. Kiểm tra lại trạng thái WO rồi thử lại."],
  ["WO_CHECKOUT", "Nhánh hoặc thư mục làm việc của WO đang có vấn đề, cần bạn xem."],
  ["WO_DISCARD_REFUSED", "WO đã merge rồi, không bỏ được."],
  ["WO_RETURN_NOTE", "Góp ý phải có chữ và dài tối đa 4.000 ký tự."],
  ["WO_RETURN_LIMIT", "WO này đã trả lại đủ 3 lần. Merge, hoặc bỏ rồi giao WO mới."],
  ["WO_RETURN_DIFF", "Thay đổi của WO này đã gần mức tối đa AI rà đọc được, sửa thêm dễ làm nó không merge được nữa. Merge bản này rồi giao phần cần sửa thành WO mới, hoặc bỏ WO."],
  ["WO_RETURN_SIZE", "Đề bài cộng góp ý đã quá dài. Viết góp ý ngắn hơn, hoặc giao WO mới."],
  ["WO_RETURN_SECRET", "Chưa gửi: góp ý có thứ giống mật khẩu, khóa hoặc đường dẫn bị cấm. Bỏ phần đó rồi gửi lại. Nếu chỉ là địa chỉ web (như http://localhost:3000) đứng trước email thì thêm dấu / sau địa chỉ."],
  ["WO_AFTER", "Danh sách WO phải chờ không hợp lệ."],
  ["WO_RUN_REFUSED", "WO ở trạng thái hiện tại chưa chạy được."],
  ["WO_STAGE_RECOVER", "Chưa lấy lại được phần mã đã làm về thư mục làm việc. Kiểm tra dung lượng đĩa rồi bấm Thử thu hồi lại."],
  ["WO_RECOVER_BODY", "Yêu cầu thu hồi lại không hợp lệ."],
  ["WO_ACCOUNT_REVOKED", "Tài khoản gán cho dự án hoặc phiên đăng nhập vừa đổi nên WO đã dừng."],
  ["WO_ACCOUNT_DISABLED", "Tài khoản gán cho dự án đã bị tắt nên WO đã dừng."],
  ["BUDGET_USAGE_EXCEEDS_BOUND", "Hãng API báo lượng token vượt trần dự trù; AO đã khóa ngay và không tự tiêu tiếp."],
  ["BUDGET_TIER_MISMATCH", "Lượt rà API rơi vào bậc giá hoặc vùng xử lý ngoài bảng giá chuẩn; AO đã khóa ngay và không tự tiêu tiếp."],
  ["API_POLICY_UNVERIFIED", "Chưa xác nhận chính sách lưu dữ liệu API của hãng này nên AO chưa gửi yêu cầu."],
  ["API_DIFF_OUT_OF_SCOPE", "Thay đổi có tệp ngoài danh sách tệp được phép gửi tới hãng API này."],
  ["WO_NOT_RUNNING", "WO này không còn chạy."],
  ["WO_AUTO_LOCKED", "Việc này đang thuộc một phiếu chạy cả loạt. Hãy dừng hoặc đóng phiếu trước khi thao tác tay."],
]);
const PROJECT_ERROR = new Map([
  ["PROJECT_DUPLICATE", "Tên dự án đã được đăng ký."],
  ["PROJECT_SYMLINK", "Đường dẫn dự án phải là thư mục thật."],
  ["PROJECT_REPO", "Thư mục chọn phải là thư mục gốc của kho mã Git."],
  ["PROJECT_CLI_CONFIG", "Thư mục dự án có tệp cấu hình riêng của công cụ AI."],
  ["DISTRO_IDENTITY", "Không xác minh được máy công ty này."],
]);
const segment = encodeURIComponent;
const woPath = (id) => "/api/wo/" + segment(id);
const gitTrustPath = (distro, name) => "/api/projects/" + segment(distro) + "/" + segment(name) + "/git-trust";
const turns = (wo) => wo.runs ?? wo.turns ?? [];
const seat = (provider) => (provider === "ao" ? "AO tự ghi" : SEAT.get(provider) ?? provider ?? "chưa ghi");
const woCardSeat = (wo, role) => (wo?.roles?.[role] ? woSeatLabel(wo, role) : "chưa gán");
const SAME_VENDOR_FIX_MSG = "Người viết và người rà đang trùng hãng (cùng một hãng AI không được vừa viết vừa rà). "
  + "Hãy đổi model của Antigravity sang hãng khác hoặc đổi vai trò ghế ở mục Agent và vai trò.";
const VENDOR_UNKNOWN_FIX_MSG = "Chưa rõ hãng của người rà vì Antigravity đang để mặc định. "
  + "Hãy chọn rõ một model Gemini hoặc Claude cho Antigravity rồi lưu lại.";
const MODELS_ERROR_VI = new Map([
  ["DASH_SAME_VENDOR", SAME_VENDOR_FIX_MSG],
  ["DASH_VENDOR_UNKNOWN", VENDOR_UNKNOWN_FIX_MSG],
  ["DASH_MODEL", "Model vừa chọn không nằm trong danh sách được phép."],
  ["DASH_EFFORT", "Mức suy nghĩ không hợp lệ."],
  ["DASH_ROLES", "Cần chọn ít nhất một người viết và một người rà."],
]);
const uiSeatVendors = (provider, model, { defaultGemini = false } = {}) => {
  if (provider === "anthropic") return ["anthropic"];
  if (provider === "openai") return ["openai"];
  if (provider === "google") {
    if (!model && defaultGemini) return ["google"];
    if (isClaudeViaAgy(model)) return ["anthropic"];
    if (typeof model === "string" && /^gemini-/i.test(model) && !model.toLowerCase().includes("claude")) return ["google"];
    return ["google", "anthropic"];
  }
  return [];
};
const stateLabel = (agent) => agent.state === "busy"
  ? (agent.role === "auditor" ? "Đang rà" : "Đang làm")
  : (agent.blocked_reason === "resting" || agent.role === "idle" ? "Đang nghỉ" : "Rảnh");
// QUOTA-2 R15: WO ở wait chỉ chạy lại khi bạn bấm. WO cũ không có stop_cause đều dừng vì hết hạn mức.
const WO_WAIT_TEXT = "Các hãng còn lại đang hết hạn mức; chạy lại khi có hạn mức mới";
const WO_WAIT_OTHER_TEXT = "Chạy lại khi có thêm hãng dùng được";
const WO_WAIT_OWN_TEXT = new Map([
  ["test_infra", "Sửa lỗi máy rồi chạy tiếp; phần mã đã viết còn nguyên"],
  ["cleanup_pending", "Dọn máy xong thì chạy tiếp; phần mã đã viết còn nguyên"],
  ["app_stopped", "Bấm chạy tiếp để làm nốt; phần mã đã viết còn nguyên"],
  ["stage_recovered", "Đã thu hồi lại phần mã đã làm; bấm chạy tiếp để kiểm tra và rà"],
  ["audit_evidence_missing", "Bản mã này chưa đủ bằng chứng người rà độc lập khác hãng đã viết; bấm Rà lại để kiểm tra lại bản hiện tại"],
]);
const woWaitText = (wo) => WO_WAIT_OWN_TEXT.has(wo.stop_cause) ? WO_WAIT_OWN_TEXT.get(wo.stop_cause)
  : !wo.stop_mixed && [undefined, "coder_quota", "auditor_quota"].includes(wo.stop_cause)
  ? WO_WAIT_TEXT : WO_WAIT_OTHER_TEXT;
// Khớp canRunWo ở máy chủ; draft, needs_owner và empty có nút "Chạy WO" riêng.
const canRetryWo = (wo) => !wo.rerun_blocked && !wo.needs_stage_recover && !wo.pending_stage_recover && (wo.status === "wait"
  || (["blocked", "stopped"].includes(wo.status) && Boolean(wo.return_from || wo.returns?.length))
  || (["blocked", "stopped"].includes(wo.status) && Boolean(wo.checkout_intent || wo.checkout_recovered || wo.unsaved_tip)));
const parseError = (error) => {
  const message = String(error?.message ?? "");
  const colon = message.indexOf(":");
  if (colon === -1) return { code: message.trim(), detail: "" };
  return { code: message.slice(0, colon).trim(), detail: message.slice(colon + 1).trim() };
};
const woCleanupMessage = (distro) =>
  `Phiên trước trên máy ${distro || "này"} chưa dọn xong. Bấm "Cập nhật cấu hình máy" để khởi động lại máy này, rồi thử lại.`;
const woErrorText = (error) => {
  const { code, detail } = parseError(error);
  if (code === "DASH_SAME_VENDOR") return SAME_VENDOR_FIX_MSG;
  if (code === "WO_CHECKOUT" && CHECKOUT_RECOVERY.has(detail)) {
    return CHECKOUT_RECOVERY.get(detail) + ".";
  }
  if (code === "WO_CLEANUP_PENDING") {
    return detail || woCleanupMessage("");
  }
  if (code === "WO_AFTER_WAIT") return "Chưa tới lượt: còn chờ " + detail + ".";
  if (code === "WO_MERGE_REFUSED" && detail) return detail;
  if (code === "WO_RETURN_LOST") return "Không làm tiếp được từ bản này: " + detail + ". WO vẫn giữ nguyên, góp ý chưa gửi.";
  return WO_ERROR.get(code) ?? null;
};
// Vì sao AO không nhận bản làm, theo từng đường dẫn.
const VIOLATIONS = new Map([
  ["git_config_write", "cấu hình Git của dự án bị đổi trong lúc AI chạy"],
  ["project_root_write", "có thêm hoặc đổi tệp cấu hình AI"],
  ["nested_git", "có kho Git lồng bên trong"],
  ["denied", "là loại tệp AO không cho AI sửa"],
  ["gitattributes", "là loại tệp AO không cho AI sửa"],
  ["lockfile", "là tệp khóa phiên bản thư viện, WO này không cho sửa"],
  ["ignored", "nằm trong danh sách Git bỏ qua"],
  ["symlink", "là lối tắt (symlink)"],
  ["gitlink", "là kho Git con"],
]);
const translateWoError = (error) => {
  const text = woErrorText(error);
  if (!text) return error;
  const next = new Error(text);
  if (error?.errors) next.errors = error.errors;
  if (error?.status !== undefined) next.status = error.status;
  return next;
};
const gitTrustReadErrorText = (error) => {
  if (parseError(error).code === "WO_GIT_TRUST") return GIT_TRUST_UNREADABLE_TEXT;
  return woErrorText(error);
};
const projectErrorText = (error) => PROJECT_ERROR.get(parseError(error).code)
  ?? woErrorText(error) ?? error.message;
const translateGitTrustReadError = (error) => {
  const text = gitTrustReadErrorText(error);
  if (!text) return error;
  const next = new Error(text);
  if (error?.errors) next.errors = error.errors;
  return next;
};

const API_WALLET_META = Object.freeze([
  ["openai", "OpenAI API (ví)"],
  ["anthropic", "Claude API (ví)"],
]);

function walletAmounts(p) {
  if (p?.status === "unreadable") return { budget: null, spent: null, available: null };
  const budget = typeof p?.credit_usd === "number" && Number.isFinite(p.credit_usd) && p.credit_usd > 0 ? p.credit_usd : null;
  if (budget === null) return { budget: null, spent: 0, available: null };
  const spent = typeof p.spent_usd === "number" && Number.isFinite(p.spent_usd) && p.spent_usd >= 0 ? p.spent_usd : 0;
  const available = typeof p.available_usd === "number" && Number.isFinite(p.available_usd) && p.available_usd >= 0
    ? p.available_usd : Math.max(0, budget - spent);
  return { budget, spent, available };
}

function walletEntries(source) {
  if (Array.isArray(source)) {
    const byProvider = new Map();
    for (const item of source) {
      if (item && typeof item === "object" && typeof item.provider === "string") {
        byProvider.set(item.provider, item);
      }
    }
    return API_WALLET_META
      .filter(([provider]) => byProvider.has(provider))
      .map(([provider, label]) => [provider, label, byProvider.get(provider)]);
  }
  if (!source || typeof source !== "object" || !source.providers || typeof source.providers !== "object") return [];
  const entries = [];
  for (const [provider, label] of API_WALLET_META) {
    const p = Object.hasOwn(source.providers, provider) ? source.providers[provider] : null;
    if (p?.status === "unreadable") {
      entries.push([provider, label, p]);
      continue;
    }
    if (p?.wallet_owner?.ok === false) continue;
    const hasKey = Boolean(p?.key && (p.key.configured === true || p.key.present === true));
    if (hasKey) entries.push([provider, label, p]);
  }
  return entries;
}

function summarizeApiWallets(status) {
  return walletEntries(status).map(([provider, , p]) => {
    if (p?.status === "unreadable") return { provider, status: "unreadable" };
    const credit = typeof p?.credit_usd === "number" && Number.isFinite(p.credit_usd) && p.credit_usd > 0 ? p.credit_usd : 0;
    const spent = typeof p?.spent_usd === "number" && Number.isFinite(p.spent_usd) && p.spent_usd >= 0 ? p.spent_usd : 0;
    const available = typeof p?.available_usd === "number" && Number.isFinite(p.available_usd) && p.available_usd >= 0
      ? p.available_usd : Math.max(0, credit - spent);
    const unsettledArr = Array.isArray(p?.unsettled) ? p.unsettled.length : 0;
    const unsettledNum = Number.isInteger(p?.unsettled_count) && p.unsettled_count > 0 ? p.unsettled_count : 0;
    return {
      provider,
      credit_usd: credit,
      spent_usd: spent,
      available_usd: available,
      unsettled_count: Math.max(unsettledArr, unsettledNum),
    };
  });
}

// V1.16/V1.17/V1.18: dựng dòng ví API từ GET /api/api-review/status hoặc api_wallets của /api/cockpit; tuyệt đối không lộ khóa, vân tay hay mã tổ chức.
export function apiWalletRows(status) {
  const entries = walletEntries(status);
  if (!entries.length) return [];
  const rows = [];
  for (const [provider, label, p] of entries) {
    if (p?.status === "unreadable") {
      rows.push({
        provider, label, pct: null, barClass: "", warn: false, unsettled: 0,
        unreadable: true,
        text: "Chưa đọc được số dư ví API; mở Máy và đăng nhập để kiểm tra lại ví",
      });
      continue;
    }
    const unsettledArr = Array.isArray(p.unsettled) ? p.unsettled.length : 0;
    const unsettledNum = Number.isInteger(p.unsettled_count) && p.unsettled_count > 0 ? p.unsettled_count : 0;
    const unsettled = Math.max(unsettledArr, unsettledNum);
    const unsettledSuffix = unsettled > 0 ? ` · ${unsettled} lượt chưa chốt` : "";
    const { budget, spent, available } = walletAmounts(p);
    if (budget === null) {
      rows.push({
        provider, label, pct: null, barClass: "", warn: false, unsettled,
        text: "chưa đặt ngân sách" + unsettledSuffix,
      });
      continue;
    }
    const rawPct = (spent / budget) * 100;
    const pct = Math.min(100, Math.max(0, Math.round(rawPct)));
    const barClass = rawPct >= 90 ? "quota-high" : rawPct >= 80 ? "quota-warn" : "";
    rows.push({
      provider, label, pct, barClass, warn: barClass !== "", unsettled,
      text: `đã dùng ${spent.toFixed(2)} / ${budget.toFixed(2)} US$ · còn ${available.toFixed(2)} US$${unsettledSuffix}`,
    });
  }
  return rows;
}

// V1.18: tóm tắt unified diff (số tệp, + / −, danh sách tệp); chỉ trả chuỗi thuần để dựng bằng textContent.
export function summarizeDiff(diff) {
  if (typeof diff !== "string" || !diff) return { files: [], added: 0, removed: 0 };
  const files = [];
  const seen = new Set();
  let added = 0;
  let removed = 0;
  let pendingMinus = null;
  const cleanPath = (raw, prefix) => {
    let p = String(raw ?? "").trim();
    if (p.startsWith('"') && p.endsWith('"') && p.length >= 2) p = p.slice(1, -1);
    if (prefix && p.startsWith(prefix)) p = p.slice(prefix.length);
    return p;
  };
  const addFile = (name) => {
    if (!name || name === "/dev/null" || seen.has(name)) return;
    seen.add(name);
    files.push(name);
  };
  let inHunk = false;
  let oldRem = 0;
  let newRem = 0;
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith("diff --git ")) {
      inHunk = false;
      oldRem = 0;
      newRem = 0;
      pendingMinus = null;
      const m = /^diff --git (?:"?a\/(.+?)"?) (?:"?b\/(.+?)"?)$/.exec(line);
      if (m) addFile(m[2]);
      continue;
    }
    if (inHunk) {
      if (line.startsWith("+")) {
        added++;
        if (newRem > 0) newRem--;
        if (oldRem === 0 && newRem === 0) inHunk = false;
        continue;
      }
      if (line.startsWith("-")) {
        removed++;
        if (oldRem > 0) oldRem--;
        if (oldRem === 0 && newRem === 0) inHunk = false;
        continue;
      }
      if (line.startsWith(" ")) {
        if (oldRem > 0) oldRem--;
        if (newRem > 0) newRem--;
        if (oldRem === 0 && newRem === 0) inHunk = false;
        continue;
      }
      if (line.startsWith("\\")) continue;
      if (line === "") {
        if (oldRem > 0) oldRem--;
        if (newRem > 0) newRem--;
        if (oldRem === 0 && newRem === 0) inHunk = false;
        continue;
      }
      inHunk = false;
      oldRem = 0;
      newRem = 0;
    }
    if (line.startsWith("@@ ")) {
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      oldRem = m ? (m[2] === undefined ? 1 : Number(m[2])) : Infinity;
      newRem = m ? (m[4] === undefined ? 1 : Number(m[4])) : Infinity;
      inHunk = oldRem > 0 || newRem > 0;
      pendingMinus = null;
      continue;
    }
    if (line.startsWith("--- ")) {
      const p = cleanPath(line.slice(4), "a/");
      pendingMinus = p && p !== "/dev/null" ? p : null;
      continue;
    }
    if (line.startsWith("+++ ")) {
      const p = cleanPath(line.slice(4), "b/");
      if (p && p !== "/dev/null") addFile(p);
      else if (pendingMinus) addFile(pendingMinus);
      pendingMinus = null;
      continue;
    }
    if (line.startsWith("+")) added++;
    else if (line.startsWith("-")) removed++;
  }
  return { files, added, removed };
}

const sameDistro = (a, b) => !a || !b || String(a).toLowerCase() === String(b).toLowerCase();

// V1.17: bộ lọc dự án + distro dùng chung cho cột trái và bảng WO.
export function matchesProjectFilter(wo, projectName = "", distro = "") {
  if (!wo) return false;
  if (projectName && wo.project !== projectName) return false;
  if (distro && wo.distro && !sameDistro(wo.distro, distro)) return false;
  return true;
}

// V1.17: trạng thái ngắn và thứ tự WO dưới từng dự án ở cột trái.
export function railWoStatus(wo) {
  const status = wo?.status;
  if (status === "running") return { label: "Đang chạy", tone: "running", priority: 0 };
  if (isReadyStatus(status)) return { label: status === "ready_unreviewed" ? "Chờ merge, chưa rà" : "Chờ merge", tone: "ready", priority: 1 };
  if (status === "draft") return { label: "Nháp", tone: "draft", priority: 2 };
  if (status === "merged" || status === "discarded") return { label: "Xong", tone: "done", priority: 2 };
  return { label: "Lỗi", tone: "error", priority: 2 };
}

function parseIso(iso) {
  if (typeof iso !== "string" || !iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function woRecency(wo) {
  let best = parseIso(wo?.created_at) ?? parseIso(wo?.updated_at) ?? 0;
  const consider = (iso) => {
    const ms = parseIso(iso);
    if (ms !== null && ms > best) best = ms;
  };
  consider(wo?.active_since);
  consider(wo?.merged_at);
  consider(wo?.discarded_at);
  for (const run of wo?.runs ?? wo?.turns ?? []) {
    consider(run?.ended_at);
    consider(run?.started_at);
    const ms = parseIso(run?.started_at);
    if (ms !== null && Number.isFinite(run?.duration_ms) && ms + run.duration_ms > best) {
      best = ms + run.duration_ms;
    }
  }
  return best;
}

export function projectRailWos(wos, projectName, distro = "", limit = 5) {
  const list = Array.isArray(wos) ? wos : [];
  const matched = list
    .map((wo, idx) => ({ wo, idx }))
    .filter(({ wo }) => matchesProjectFilter(wo, projectName, distro));
  matched.sort((a, b) => {
    const pa = railWoStatus(a.wo).priority;
    const pb = railWoStatus(b.wo).priority;
    if (pa !== pb) return pa - pb;
    const ta = woRecency(a.wo);
    const tb = woRecency(b.wo);
    if (ta !== tb) return tb - ta;
    return a.idx - b.idx;
  });
  const cap = Number.isInteger(limit) && limit > 0 ? limit : 5;
  const items = matched.slice(0, cap).map(({ wo }) => wo);
  return { items, total: matched.length, more: Math.max(0, matched.length - items.length) };
}

// V1.17: hàm thuần duy nhất tính hạn mức theo máy đang chọn cho cả #dash-quotas và #rail-quotas.
export function quotaEntryForAgent(limits, agent, distro = "") {
  if (!limits || !agent) return null;
  if (!sameDistro(limits.distro, distro)) return null;
  const targetDistro = limits.distro || distro;
  if (!sameDistro(agent.distro, targetDistro)) return null;
  return agent.account_id
    ? limits.accounts?.find((item) => item.account_id === agent.account_id && sameDistro(item.distro, targetDistro)) ?? null
    : limits.providers?.find((item) => item.provider === agent.provider) ?? null;
}

const LIMIT_ROLE_TEXT = { coder: "viết", auditor: "rà", backup: "dự phòng", pl: "Trưởng dự án" };

export function quotaEntrySummary(label, entry, now = Date.now(), {
  shortLabel = label, distro = "", reading = false, woRunning = false, limitsMissing = false, noDistro = false,
  key = "", role = "",
} = {}) {
  // C1201-06, C1201-07, C1201-301 & PL-5: chưa có máy công ty, trạng thái cần đăng nhập và trạng thái chặn (needs_attest, resting) luôn thắng số lưu.
  const isBlockedOrOut = noDistro
    || entryNeedsLogin(entry)
    || Boolean(limitBlockedDisplay(entry))
    || Boolean(entry?.resting);
  const hasNumbers = !isBlockedOrOut
    && entry?.status === "ok"
    && typeof entry.five_hour?.left_pct === "number" && Number.isFinite(entry.five_hour.left_pct)
    && typeof entry.weekly?.left_pct === "number" && Number.isFinite(entry.weekly.left_pct);
  const leftPct = hasNumbers
    ? Math.min(100, Math.max(0, Math.min(entry.five_hour.left_pct, entry.weekly.left_pct)))
    : null;
  const usedPct = leftPct === null ? null : 100 - leftPct;
  const warning = hasNumbers ? limitWarning(entry, now) : null;
  const stale = hasNumbers && Boolean(entry?.stale);
  const staleText = stale
    ? (entry?.read_at ? formatStaleReadAt(entry.read_at, now) : "dữ liệu cũ, đang cập nhật")
    : "";
  const barClass = warning ? (100 - warning.primary.left_pct >= 90 ? "quota-high" : "quota-warn") : "";
  const statusInfo = !hasNumbers
    ? limitStatusDisplay(
      !isBlockedOrOut && entry?.status === "ok" ? { ...entry, status: "unknown" } : entry,
      { reading, woRunning, limitsMissing, noDistro },
    )
    : null;
  const blockedReason = statusInfo && ["needs_attest", "resting"].includes(statusInfo.reason) ? statusInfo.reason : "";
  const overviewBase = usedPct === null ? statusInfo.text : "đã dùng " + usedPct + "%";
  const compactBase = leftPct === null ? statusInfo.compactText : "còn " + leftPct + "%";
  const action = statusInfo?.actionLabel
    ? {
      label: statusInfo.actionLabel,
      view: statusInfo.actionView,
      target: statusInfo.target,
      ...(statusInfo.actionKind ? { actionKind: statusInfo.actionKind } : {}),
      ...(statusInfo.provider || entry?.provider ? { provider: statusInfo.provider || entry.provider } : {}),
      ...(statusInfo.accountId || entry?.account_id ? { accountId: statusInfo.accountId || entry.account_id } : {}),
    }
    : null;
  const bars = hasNumbers ? buildLimitBars(entry, now, warning) : [];
  const read = hasNumbers ? formatLimitReadAt(entry, now) : "";
  const rowKey = key || `agent:${distro}:${entry?.account_id || entry?.provider || label}`;
  return {
    key: rowKey,
    kind: "agent",
    label,
    shortLabel,
    ...(role ? { role } : {}),
    ...(entry?.provider ? { provider: entry.provider } : {}),
    ...(entry?.account_id ? { account_id: entry.account_id } : {}),
    leftPct,
    usedPct,
    warning,
    warn: Boolean(warning || statusInfo?.warn),
    stale,
    barClass,
    bars,
    read,
    ...(distro ? { distro } : {}),
    ...(statusInfo ? { statusReason: statusInfo.reason } : {}),
    ...(blockedReason ? { blockedReason } : {}),
    ...(action ? { action } : {}),
    overviewText: !statusInfo && staleText ? `${overviewBase} · ${staleText}` : overviewBase,
    compactText: leftPct === null ? compactBase : (stale ? `${compactBase} · cũ` : compactBase),
  };
}

function expandProviderQuota(label, provider, entry, now, {
  shortLabel = label, groupSuffix = "", distro = "", reading = false, woRunning = false, limitsMissing = false, noDistro = false,
  accountId = "", role = "",
} = {}) {
  const withMeta = entry
    ? {
      ...entry,
      ...(!entry.provider && provider ? { provider } : {}),
      ...(!entry.account_id && accountId ? { account_id: accountId } : {}),
    }
    : (provider || accountId ? { ...(provider ? { provider } : {}), ...(accountId ? { account_id: accountId } : {}) } : null);
  const isBlockedOrOut = noDistro
    || entryNeedsLogin(withMeta)
    || Boolean(limitBlockedDisplay(withMeta))
    || Boolean(withMeta?.resting);
  const baseKey = `agent:${distro}:${withMeta?.account_id || provider || label}`;
  if (!isBlockedOrOut && provider === "google" && withMeta?.groups && typeof withMeta.groups === "object"
      && withMeta.status !== "unread") {
    // C1201-10 & C1201-302: gộp hai nhóm (Gemini / Claude qua Antigravity) của cùng một tài khoản vào phần mở rộng của một dòng;
    // khi một nhóm hợp lệ và một nhóm chưa đọc, giữ thanh của nhóm hợp lệ và ghi rõ nhóm kia chưa đọc kèm lý do.
    const groupRows = [
      ["gemini", "Gemini", "Gemini qua Antigravity" + groupSuffix, withMeta.groups.gemini],
      ["claude", "Claude", "Claude qua Antigravity" + groupSuffix, withMeta.groups.claude],
    ].map(([grpId, groupShortName, full, grp]) => ({
      ...quotaEntrySummary(
        full,
        grp?.status === "ok"
          ? {
            provider,
            ...(withMeta.account_id ? { account_id: withMeta.account_id } : {}),
            status: "ok",
            stale: withMeta.stale,
            read_at: withMeta.read_at,
            five_hour: grp.five_hour,
            weekly: grp.weekly,
          }
          : {
            provider,
            ...(withMeta.account_id ? { account_id: withMeta.account_id } : {}),
            status: grp?.status ?? "unknown",
            ...(withMeta.blocked_reason ? { blocked_reason: withMeta.blocked_reason } : {}),
            ...(withMeta.resting ? { resting: true } : {}),
          },
        now,
        { shortLabel: full, distro, reading, woRunning, limitsMissing: false, key: `${baseKey}:${grpId}`, role },
      ),
      groupId: grpId,
      groupShortName,
    }));
    const numericGroups = groupRows.filter((g) => g.leftPct !== null);
    const missingGroups = groupRows.filter((g) => g.leftPct === null);
    const worstGroup = numericGroups.length
      ? numericGroups.reduce((a, b) => (b.leftPct < a.leftPct ? b : a))
      : null;
    const warnGroups = groupRows.filter((g) => g.warning);
    const primaryWarning = warnGroups.length
      ? warnGroups.reduce((a, b) => (b.warning.primary.left_pct < a.warning.primary.left_pct ? b : a)).warning
      : null;
    const leftPct = worstGroup ? worstGroup.leftPct : null;
    const usedPct = leftPct === null ? null : 100 - leftPct;
    const stale = Boolean(numericGroups.length && withMeta.stale);
    const staleText = stale
      ? (withMeta.read_at ? formatStaleReadAt(withMeta.read_at, now) : "dữ liệu cũ, đang cập nhật")
      : "";
    const barClass = groupRows.some((g) => g.barClass === "quota-high") ? "quota-high"
      : groupRows.some((g) => g.barClass === "quota-warn") ? "quota-warn" : "";
    const partialMissing = numericGroups.length > 0 && missingGroups.length > 0;
    const formatMissingGroup = (g) => {
      const raw = String(g.overviewText ?? "").trim();
      if (!raw) return `${g.groupShortName} chưa đọc (không đọc được từ hãng, bấm Đọc lại)`;
      if (/^chưa đọc/i.test(raw)) return `${g.groupShortName}: ${raw}`;
      return `${g.groupShortName} chưa đọc (${raw[0].toLowerCase()}${raw.slice(1)})`;
    };
    const overviewBase = usedPct === null
      ? (groupRows[0]?.overviewText ?? "Không đọc được từ hãng, bấm Đọc lại")
      : partialMissing
        ? `${worstGroup.groupShortName}: đã dùng ${usedPct}% · ${missingGroups.map(formatMissingGroup).join(" · ")}`
        : `đã dùng ${usedPct}%`;
    const compactBase = leftPct === null
      ? (groupRows[0]?.compactText ?? "Không đọc được")
      : partialMissing
        ? `${worstGroup.groupShortName} còn ${leftPct}% · ${missingGroups.map((g) => `${g.groupShortName} chưa đọc`).join(" · ")}`
        : `còn ${leftPct}%`;
    const read = numericGroups.length ? formatLimitReadAt(withMeta, now) : "";
    return [{
      key: baseKey,
      kind: "agent",
      label,
      shortLabel,
      ...(role ? { role } : {}),
      provider,
      ...(withMeta.account_id ? { account_id: withMeta.account_id } : {}),
      leftPct,
      usedPct,
      warning: primaryWarning,
      warn: Boolean(primaryWarning || groupRows.some((g) => g.warn)),
      stale,
      barClass,
      bars: [],
      groups: groupRows,
      ...(partialMissing ? { partialGroups: true, partialValidLabel: worstGroup.label } : {}),
      read,
      ...(distro ? { distro } : {}),
      ...(usedPct === null && groupRows[0]?.statusReason ? { statusReason: groupRows[0].statusReason } : {}),
      overviewText: usedPct !== null && staleText ? `${overviewBase} · ${staleText}` : overviewBase,
      compactText: leftPct === null ? compactBase : (stale ? `${compactBase} · cũ` : compactBase),
    }];
  }
  return [quotaEntrySummary(label, withMeta, now, { shortLabel, distro, reading, woRunning, limitsMissing, noDistro, key: baseKey, role })];
}

export function quotaRows({ limits = null, agents = null, distro = "", apiReviewStatus = null, apiWallets = null, noDistro = false, now = Date.now() } = {}) {
  const scopedLimits = limits && typeof limits === "object" && sameDistro(limits.distro, distro) ? limits : null;
  const targetDistro = scopedLimits?.distro || distro;
  const agentList = Array.isArray(agents) ? agents.filter((agent) => agent && typeof agent === "object") : [];
  const agentById = new Map();
  const legacySeatByProvider = new Map();
  const legacyAgentByProvider = new Map();
  for (const agent of agentList) {
    if (agent.account_id) {
      agentById.set(agent.account_id, agent);
      if (agent.origin === "legacy_seat" && agent.provider && sameDistro(agent.distro, targetDistro)
          && !legacySeatByProvider.has(agent.provider)) {
        legacySeatByProvider.set(agent.provider, agent);
      }
    } else if (agent.provider && sameDistro(agent.distro, targetDistro) && !legacyAgentByProvider.has(agent.provider)) {
      legacyAgentByProvider.set(agent.provider, agent);
    }
  }
  const providers = Array.isArray(scopedLimits?.providers) ? scopedLimits.providers : [];
  const rawAccounts = Array.isArray(scopedLimits?.accounts) ? scopedLimits.accounts : [];
  const scopedAccounts = rawAccounts.filter((entry) => {
    if (!entry || typeof entry !== "object") return false;
    const matched = entry.account_id ? agentById.get(entry.account_id) : null;
    return sameDistro(entry.distro, targetDistro) && sameDistro(matched?.distro, targetDistro);
  });
  const originOf = (entry) => entry.origin ?? (entry.account_id ? agentById.get(entry.account_id)?.origin : null) ?? "";
  const reading = Boolean(scopedLimits?.reading);
  const woRunning = Boolean(scopedLimits?.wo_running);
  const limitsMissing = !scopedLimits;
  let agentRows = [];
  if (scopedLimits && (providers.length || scopedAccounts.length)) {
    const legacyAcctByProvider = new Map();
    for (const entry of scopedAccounts) {
      if (originOf(entry) === "legacy_seat" && entry.provider && !legacyAcctByProvider.has(entry.provider)) {
        legacyAcctByProvider.set(entry.provider, entry);
      }
    }
    const rootRows = providers.flatMap((entry) => {
      const base = seat(entry.provider);
      const legAcct = legacyAcctByProvider.get(entry.provider);
      const matched = (legAcct?.account_id ? agentById.get(legAcct.account_id) : null)
        ?? legacySeatByProvider.get(entry.provider)
        ?? legacyAgentByProvider.get(entry.provider)
        ?? null;
      const name = matched?.name || base;
      const groupSuffix = name !== base ? ` (${name})` : "";
      const roleText = entry.resting ? "đang nghỉ"
        : (entry.roles ?? []).map((r) => LIMIT_ROLE_TEXT[r] ?? r).join(", ") || "dự phòng";
      return expandProviderQuota(name, entry.provider, entry, now, {
        shortLabel: name, groupSuffix, distro: targetDistro, reading, woRunning, limitsMissing: false, noDistro,
        accountId: legAcct?.account_id ?? matched?.account_id ?? "", role: roleText,
      });
    });
    const rootProviders = new Set(providers.map((entry) => entry.provider));
    const rest = scopedAccounts.filter((entry) => originOf(entry) === "ao_managed" || !rootProviders.has(entry.provider));
    const ordered = [
      ...rest.filter((entry) => originOf(entry) !== "ao_managed"),
      ...rest.filter((entry) => originOf(entry) === "ao_managed"),
    ];
    const extraRows = ordered.flatMap((entry) => {
      const matched = entry.account_id ? agentById.get(entry.account_id) : null;
      const base = seat(entry.provider);
      const roleText = originOf(entry) === "ao_managed" ? "tài khoản thêm" : "tài khoản gốc";
      if (matched?.name) {
        const groupSuffix = matched.name !== base ? ` (${matched.name})` : "";
        return expandProviderQuota(matched.name, entry.provider, entry, now, {
          shortLabel: matched.name, groupSuffix, distro: targetDistro, reading, woRunning, limitsMissing: false, noDistro,
          accountId: entry.account_id ?? "", role: roleText,
        });
      }
      const suffix = entry.label ? ` · ${entry.label}` : "";
      const full = base + suffix;
      return expandProviderQuota(full, entry.provider, entry, now, {
        shortLabel: full, groupSuffix: suffix, distro: targetDistro, reading, woRunning, limitsMissing: false, noDistro,
        accountId: entry.account_id ?? "", role: roleText,
      });
    });
    agentRows = [...rootRows, ...extraRows];
  } else if (agentList.length) {
    agentRows = agentList
      .filter((agent) => sameDistro(agent.distro, targetDistro))
      .flatMap((agent) => {
        const entry = quotaEntryForAgent(scopedLimits, agent, targetDistro)
          ?? (agent.blocked_reason || agent.logged_out ? {
            provider: agent.provider,
            ...(agent.account_id ? { account_id: agent.account_id } : {}),
            ...(agent.logged_out ? { status: "logged_out" } : {}),
            ...(agent.blocked_reason ? { blocked_reason: agent.blocked_reason } : {}),
          } : null);
        const suffix = agent.account_id && agent.name && agent.name !== "Gemini" ? ` (${agent.name})` : "";
        const rowDistro = targetDistro || agent.distro || "";
        return expandProviderQuota(agent.name, agent.provider, entry, now, {
          shortLabel: agent.name, groupSuffix: suffix, distro: rowDistro, reading, woRunning, limitsMissing, noDistro,
          accountId: agent.account_id ?? "",
        });
      });
  }
  const walletSource = Array.isArray(apiWallets) ? apiWallets : apiReviewStatus;
  const walletByProvider = new Map(walletEntries(walletSource).map(([provider, , item]) => [provider, item]));
  const walletRows = apiWalletRows(walletSource).map((row) => {
    const p = walletByProvider.get(row.provider) ?? null;
    if (row.unreadable) {
      return {
        key: "wallet:" + row.provider,
        kind: "wallet",
        provider: row.provider,
        label: row.label,
        shortLabel: row.label,
        leftPct: null,
        usedPct: null,
        warning: null,
        warn: false,
        stale: false,
        unreadable: true,
        barClass: "",
        bars: [],
        read: "",
        action: { label: "Kiểm tra ví", view: "connections", target: "#api-review-panel" },
        overviewText: "Chưa đọc được số dư ví API; mở Máy và đăng nhập để kiểm tra lại ví",
        compactText: "Chưa đọc được ví · mở Máy và đăng nhập",
      };
    }
    const { budget, available } = walletAmounts(p);
    const rawLeftPct = row.pct === null || budget === null || available === null ? null : (available / budget) * 100;
    const leftPct = rawLeftPct === null ? null : Math.min(100, Math.max(0, Math.round(rawLeftPct)));
    const leftBarClass = rawLeftPct === null ? "" : (rawLeftPct <= 10 ? "quota-high" : rawLeftPct <= 20 ? "quota-warn" : "");
    const barClass = row.barClass === "quota-high" || leftBarClass === "quota-high" ? "quota-high"
      : row.barClass === "quota-warn" || leftBarClass === "quota-warn" ? "quota-warn" : "";
    return {
      key: "wallet:" + row.provider,
      kind: "wallet",
      provider: row.provider,
      label: row.label,
      shortLabel: row.label,
      leftPct,
      usedPct: row.pct,
      warning: null,
      warn: barClass !== "",
      stale: false,
      barClass,
      bars: [],
      read: "",
      overviewText: row.text,
      compactText: budget === null || available === null ? "chưa đặt ngân sách" : `còn ${available.toFixed(2)} US$`,
    };
  });
  return [...agentRows, ...walletRows];
}

const compactQuotaPriority = (row) => {
  if (row?.kind === "wallet") return row.leftPct !== null ? 1 : 2;
  if (row?.leftPct !== null) return 0;
  return row?.blockedReason === "needs_attest" || row?.statusReason === "logged_out" ? 3 : 4;
};

export function compactQuotaRows(rows, limit = 6) {
  const list = Array.isArray(rows) ? rows : [];
  const cap = Number.isInteger(limit) && limit > 0 ? limit : 6;
  const ordered = list
    .map((row, idx) => ({ row, idx, prio: compactQuotaPriority(row) }))
    .sort((a, b) => a.prio - b.prio || a.idx - b.idx)
    .map(({ row }) => row);
  const items = ordered.slice(0, cap);
  const more = Math.max(0, ordered.length - items.length);
  return { items, more, moreText: more > 0 ? `…và ${more} dòng nữa` : "" };
}

export const UNKNOWN_EXCLUDED_PROVIDER_TEXT = "Hãng này đang bị chặn vì một kiểm tra an toàn chưa đạt";
export const UNKNOWN_SYSTEM_LOG_TEXT = "Sự kiện kỹ thuật của hệ thống";
const TECH_TOKEN_RE = /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b|\b[A-Z]{2,}(?:_[A-Z0-9]+)+\b/;
const SYSTEM_LOG_LEVEL = new Map([["info", "Thông tin"], ["warn", "Cảnh báo"], ["error", "Lỗi"]]);

const ATTEST_MISSING_CODES = new Set([
  "OWNER_ATTEST_MISSING", "ACCOUNT_ATTEST_MISSING", "TERMS_NO_DATE",
  "OVERAGE_NO_DATE", "ATTEST_NOT_LOCAL", "ATTEST_IDENTITY_MISSING",
]);
const ATTEST_ACTION_CODES = new Set([
  ...ATTEST_MISSING_CODES,
  "LEGACY_REAUTH_REQUIRED", "ACCOUNT_AUTH_EPOCH_MISMATCH",
  "ACCOUNT_ATTEST_HOST_MISMATCH", "ACCOUNT_ATTEST_MISMATCH",
  "TERMS_EXPIRED", "OVERAGE_EXPIRED", "TERMS_TOO_FAR",
  "OVERAGE_FUTURE", "OWNER_ATTEST_FUTURE", "DATE_INVALID",
]);

const needAttestSentence = (name) => `${name} chưa được bạn xác nhận $0 cho lần đăng nhập này`;
const reauthSentence = (name) => `${name} vừa đổi phiên đăng nhập nên cần bạn xác nhận lại $0`;
const expiredAttestSentence = (name) => `Xác nhận $0 của ${name} đã quá hạn 30 ngày, cần kiểm tra và xác nhận lại`;
const badAttestDateSentence = (name) => `Ngày xác nhận $0 của ${name} không hợp lệ, cần xác nhận lại`;
const paidLoginSentence = (name) => `${name} đang có cấu hình đăng nhập kiểu tính phí nên không được dùng`;
const paidCfgCheckSentence = (name) => `Không kiểm tra được cấu hình chống tính phí của ${name}`;
const modeCfgSentence = (name) => `Cấu hình chạy an toàn của ${name} chưa đạt yêu cầu`;
const seatDirSentence = (name) => `Thư mục làm việc của ${name} chưa đạt kiểm tra an toàn`;
const exeCheckSentence = (name) => `Chương trình của ${name} chưa được xác minh trên máy này`;
const policyBlockSentence = (name) => `Chính sách an toàn hiện không cho phép dùng ${name} ở cấu hình này`;

const EXCLUDED_REASON_VI = {
  OWNER_ATTEST_MISSING: needAttestSentence,
  ACCOUNT_ATTEST_MISSING: needAttestSentence,
  TERMS_NO_DATE: needAttestSentence,
  OVERAGE_NO_DATE: needAttestSentence,
  ATTEST_NOT_LOCAL: needAttestSentence,
  ATTEST_IDENTITY_MISSING: needAttestSentence,
  LEGACY_REAUTH_REQUIRED: reauthSentence,
  ACCOUNT_AUTH_EPOCH_MISMATCH: reauthSentence,
  ACCOUNT_ATTEST_HOST_MISMATCH: (name) => `Xác nhận $0 của ${name} thuộc máy hoặc tài khoản Windows khác, cần xác nhận lại trên máy này`,
  ACCOUNT_ATTEST_MISMATCH: (name) => `Thông tin xác nhận $0 của ${name} chưa khớp với phiên hiện tại, cần xác nhận lại`,
  TERMS_EXPIRED: expiredAttestSentence,
  OVERAGE_EXPIRED: expiredAttestSentence,
  TERMS_TOO_FAR: badAttestDateSentence,
  OVERAGE_FUTURE: badAttestDateSentence,
  OWNER_ATTEST_FUTURE: badAttestDateSentence,
  DATE_INVALID: badAttestDateSentence,
  AUTH_NOT_LOGGED_IN: (name) => `${name} chưa đăng nhập tài khoản thuê bao cho phiên hiện tại`,
  LOGIN_IN_PROGRESS: (name) => `${name} đang có một lượt đăng nhập chưa xong`,
  LOGIN_STOP_PENDING: (name) => `Lệnh đăng nhập trước của ${name} chưa dừng hẳn trong máy công ty`,
  KILL_SWITCH: (name) => `Công tắc dừng khẩn của ${name} đang bật`,
  DISABLED: (name) => `Tài khoản ${name} đang bị tắt`,
  ENV_BILLING: () => "Máy đang có biến môi trường có thể chuyển sang tính phí theo lượt gọi",
  ENV_INVALID: () => "Không đọc được môi trường kiểm tra an toàn của máy",
  PAID_API_LOGIN: paidLoginSentence,
  CLAUDE_API_KEY_HELPER: paidLoginSentence,
  CLAUDE_PRIMARY_KEY: paidLoginSentence,
  CLAUDE_BILLING_CFG: paidLoginSentence,
  CLAUDE_ENV_BILLING: paidLoginSentence,
  CODEX_API_KEY_AUTH: paidLoginSentence,
  CODEX_BILLING_CFG: paidLoginSentence,
  CLAUDE_CFG_INVALID: paidCfgCheckSentence,
  CODEX_CFG_INVALID: paidCfgCheckSentence,
  BILLING_CFG_CHECK_FAILED: paidCfgCheckSentence,
  CODEX_V06: (name) => `${name} chưa đạt kiểm tra an toàn trong máy công ty; hãy cập nhật cấu hình máy rồi thử lại`,
  DISTRO_CONFIG: (name) => `Máy công ty chưa đạt kiểm tra an toàn cho ${name}`,
  ACCOUNT_IDENTITY_MISMATCH: (name) => `Tài khoản ${name} không khớp với máy công ty hiện tại`,
  ACCOUNT_UID_MISMATCH: (name) => `Định danh người dùng trong máy công ty của ${name} không khớp`,
  ACCOUNT_PROVIDER_MISMATCH: (name) => `Hãng của tài khoản ${name} không khớp với cấu hình`,
  ACCOUNT_PROVIDER_INVALID: (name) => `Hãng của tài khoản ${name} không khớp với cấu hình`,
  ACCOUNT_INVALID: (name) => `Thông tin tài khoản ${name} không hợp lệ`,
  AUTH_CHECKED_FUTURE: (name) => `Thời điểm kiểm tra trạng thái của ${name} không hợp lệ`,
  NOW_INVALID: (name) => `Thời điểm kiểm tra trạng thái của ${name} không hợp lệ`,
  CODEX_EXTERNAL_APP: (name) => `${name} chạy ngoài máy công ty nằm ngoài vùng kiểm tra an toàn nên không được dùng`,
  CODEX_SANDBOX_AO01: (name) => `${name} đang bị khóa theo cài đặt của máy này`,
  MODE_DENIED_ARG: modeCfgSentence,
  MODE_NOT_PINNED: modeCfgSentence,
  MODE_NO_RULE: modeCfgSentence,
  MODE_RULE_UNVERIFIED: modeCfgSentence,
  MODE_PIN_REPEATED: modeCfgSentence,
  MODE_NOT_ALLOWED: modeCfgSentence,
  NO_COMMAND: modeCfgSentence,
  SEAT_DIR_MISSING: seatDirSentence,
  SEAT_DIR_OUTSIDE: seatDirSentence,
  SEAT_LINK: seatDirSentence,
  SEAT_MANIFEST_BAD: seatDirSentence,
  SEAT_MANIFEST_NAME: seatDirSentence,
  SEAT_FOREIGN_CONFIG: () => v03UserMessage(""),
  SEAT_CONFIG_CHANGED: () => v03UserMessage(""),
  SEAT_PARENT_CONFIG: () => v03UserMessage(""),
  EXE_NO_RULE: exeCheckSentence,
  EXE_MISSING: exeCheckSentence,
  EXE_NAME: exeCheckSentence,
  EXE_NOT_CONFIRMED: exeCheckSentence,
  EXE_CHANGED: exeCheckSentence,
  TYPE_DISABLED: policyBlockSentence,
  TIER_LOCAL_MISMATCH: policyBlockSentence,
  TIER_API_EXTERNAL: policyBlockSentence,
  CLASS_PROHIBITED: policyBlockSentence,
  CLASS_RESTRICTED: policyBlockSentence,
  CLASS_CONSUMER_CONFIDENTIAL: policyBlockSentence,
  ENDPOINT_NOT_LOOPBACK: policyBlockSentence,
  TOOLS_DEFAULT: policyBlockSentence,
  API_KEY_PROVIDER: policyBlockSentence,
  API_KEY_ROLE_ONLY_AUDITOR: policyBlockSentence,
  API_KEY_AUTH_MODE: policyBlockSentence,
  API_KEY_CONTRACT_TIER: policyBlockSentence,
  API_KEY_DATA_CLASS: policyBlockSentence,
  API_KEY_NO_COMMAND: policyBlockSentence,
  API_KEY_NO_ARGS: policyBlockSentence,
  API_KEY_NO_ENDPOINT: policyBlockSentence,
};

export function excludedProviderDisplay(provider, { codes = null, raw = "", accountId = "", actionLabel = "Thử chạy lại" } = {}) {
  const v03Msg = v03UserMessage(actionLabel);
  const label = seat(provider);
  const rawText = typeof raw === "string" ? raw.trim() : "";
  const list = Array.isArray(codes)
    ? [...new Set(codes.filter((c) => typeof c === "string" && c.trim()).map((c) => c.trim()))]
    : [];
  const hasNotLoggedIn = list.includes("AUTH_NOT_LOGGED_IN");
  const effective = hasNotLoggedIn ? list.filter((c) => !ATTEST_MISSING_CODES.has(c)) : list;
  const rawIsV03 = isV03Text(rawText);
  const hasV03Code = effective.some((c) => ["SEAT_FOREIGN_CONFIG", "SEAT_CONFIG_CHANGED", "SEAT_PARENT_CONFIG"].includes(c));
  const knownParts = [];
  const unknownCodes = [];
  for (const code of effective) {
    if ((code === "DISTRO_CONFIG" && rawIsV03)
        || ["SEAT_FOREIGN_CONFIG", "SEAT_CONFIG_CHANGED", "SEAT_PARENT_CONFIG"].includes(code)) {
      if (!knownParts.includes(v03Msg)) knownParts.push(v03Msg);
      continue;
    }
    const fn = EXCLUDED_REASON_VI[code];
    if (fn) {
      const sentence = fn(label);
      if (!knownParts.includes(sentence)) knownParts.push(sentence);
    } else {
      unknownCodes.push(code);
    }
  }
  const unknown = effective.length === 0 && !rawIsV03 || unknownCodes.length > 0;
  const parts = [
    ...knownParts,
    ...(effective.length === 0 && rawIsV03 ? [v03Msg] : []),
    ...(unknown ? [UNKNOWN_EXCLUDED_PROVIDER_TEXT] : []),
  ];
  const text = parts.join(". ");
  const line = label && text.includes(label) ? `Không dùng: ${text}` : `Không dùng ${label}: ${text}`;
  const needsAttest = !hasNotLoggedIn && effective.some((c) => ATTEST_ACTION_CODES.has(c));
  const actionKind = needsAttest ? "attest" : hasNotLoggedIn ? "login" : "";
  const target = actionKind ? accountActionTarget({ provider, accountId, action: actionKind }) : accountRowTarget(provider);
  const action = target && actionKind
    ? {
      label: needsAttest ? "Xác nhận" : "Đăng nhập",
      view: "connections",
      target,
      provider,
      ...(accountId ? { accountId } : {}),
      actionKind,
    }
    : null;
  const missingCodes = unknownCodes.filter((c) => !rawText.includes(c));
  const technical = [missingCodes.join(", "), rawText].filter(Boolean).join(": ");
  const showTechnical = Boolean(technical && (unknown || rawIsV03 || hasV03Code));
  return { provider, label, text, line, action, unknown, showTechnical, technical };
}

const VI_DIACRITIC_RE = /[\u00C0-\u024F\u1E00-\u1EFF]/;

const WO_REASON_VI = new Map([
  ["diff_truncated", "Phần sửa quá dài nên bị cắt khi rà; cần tách nhỏ việc hoặc xem lại thủ công"],
  ["tree_changed", "Thư mục làm việc bị thay đổi ngoài dự kiến trong lúc chạy"],
  ["return_unfinished", "Lần chạy theo góp ý trước còn phần sửa dở chưa lưu"],
  ["auditor_open_limit", "Đã chạm trần số lần mở người rà; bấm Rà lại để kiểm tra tiếp"],
  ["reaudit_base_moved", "Nhánh chính đã thay đổi; bấm Chạy lại để kiểm tra lại"],
  ["pl_continue_recommended", "Trưởng dự án đề nghị bạn xem xét và sửa tiếp"],
  ["audit_evidence_missing", "Chưa đủ bằng chứng người rà độc lập khác hãng đã viết; bấm Rà lại"],
  ["no_independent_auditor", "Không còn hãng AI độc lập khác hãng đã viết để rà"],
  ["coder_quota", "AI viết đang hết hạn mức"],
  ["auditor_quota", "AI rà đang hết hạn mức"],
  ["coder_resting", "AI viết đang được đặt Nghỉ"],
  ["resting_limit", "Các hãng khả dụng đều đang đặt Nghỉ"],
  ["auth_status_unknown", "Chưa xác minh được trạng thái đăng nhập của tài khoản; kiểm tra ở Máy và đăng nhập"],
  ["needs_attest", "Tài khoản chưa được xác nhận $0"],
  ["test_infra", "Không chạy được lệnh kiểm tra do lỗi máy"],
]);

export const UNKNOWN_DIFF_ERROR_TEXT = "Chưa tải được phần sửa do lỗi hệ thống; thử mở lại sau.";
export const UNKNOWN_WO_REASON_TEXT = "Việc đang dừng vì một kiểm tra hệ thống chưa đạt";
export const UNKNOWN_CHECKOUT_RECOVERY_TEXT = "Trạng thái phục hồi chưa xác định, cần bạn xem lại thư mục làm việc";

export function formatTurnResult(turn) {
  if (!turn || typeof turn !== "object") return "Chưa ghi kết quả";
  if (turn.connector_call) return "Gọi kết nối bị cấm";
  if (turn.quota_hit) return "Hạn mức, tần suất hoặc thanh toán";
  if (turn.timed_out) return "Hết giờ";
  if (turn.no_answer) return "Không trả lời";
  if (turn.decision) return DECISION_LABEL.get(turn.decision) ?? "Kết quả chốt không xác định";
  if (turn.verdict !== undefined && turn.verdict !== null) {
    if (turn.verdict === "PASS") return "Rà đạt";
    if (turn.verdict === "FAIL") return "Chưa đạt";
    if (turn.part && turn.verdict === "NONE" && !turn.parts) return "Phần " + turn.part + " rà đạt";
    if (turn.verdict === "NONE") return "Không có kết luận";
    return "Kết luận không xác định";
  }
  return turn.exit_code === 0 ? "Đạt"
    : turn.exit_code != null ? "Lỗi (mã thoát " + turn.exit_code + ")" : "Dừng không có mã thoát";
}

const SYSTEM_LOG_RULES = [
  [/\bPL_PROJECT\b/, "Dự án chưa được chọn hoặc không còn trong app"],
  [/\b(?:NOT_OWNED|DASH_DISTRO)\b|app khong quan ly may nay|chon distro cong ty do app quan ly/i,
    "Máy công ty không do app quản lý hoặc chưa được chọn"],
  [/\b(?:DISTRO_IDENTITY|WO_DISTRO_IDENTITY|DISTRO_NOT_ADOPTED)\b/,
    "Máy công ty chưa được xác minh hoặc chưa được nhận quản lý"],
  [/(?:^|:\s*)(?:401|403)\b|Thieu hoac sai token phien|Ma mo trang het han|Sai khoa thoat|Thieu Origin|Origin khong hop le|Host khong hop le|Khong ho tro CORS|Khong nhan tu trinh duyet/i,
    "Từ chối truy cập do phiên không hợp lệ hoặc ngoài nguồn cho phép"],
  [/^Tu choi WebSocket\b/i, "Từ chối kết nối trực tiếp vì phiên không hợp lệ"],
  [/\bWO_NOT_FOUND\b/, "Không tìm thấy việc (WO) được yêu cầu"],
  [/\b(?:WO_BUSY|DISTRO_BUSY|AUTO_BUSY)\b/, "Máy công ty đang bận chạy việc khác"],
  [/\bWO_GIT_TRUST\b/, "Cấu hình Git của dự án chưa được bạn xác nhận"],
  [/\b(?:WO_CLEANUP|WO_CLEANUP_PENDING)\b/, "Phiên trước trên máy công ty chưa dọn xong"],
  [/\b(?:WO_BILLING|AUTO_BILLING|ENV_BILLING)\b/, "Chặn thao tác vì chưa đạt điều kiện chống phát sinh chi phí"],
  [/\bV-03\b|Thu muc lam viec khong co file cau hinh\/hook\/MCP|\bWORKCFG\b/i, v03UserMessage("")],
  [/\b(?:WO_DISTRO_CONFIG|AUTO_DISTRO_CONFIG)\b/, "Máy công ty chưa đạt kiểm tra an toàn"],
  [/\b(?:WO_ACCOUNT_REVOKED|WO_ACCOUNT_DISABLED)\b/, "Tài khoản gán cho dự án vừa thay đổi hoặc đã bị tắt"],
  [/\b(?:WO_RUN_REFUSED|WO_MERGE_REFUSED|WO_MERGE_STALE|WO_DISCARD_REFUSED)\b/,
    "Trạng thái hiện tại của việc chưa cho phép thao tác này"],
  [/\b(?:ACCOUNT_GUARD|LEGACY_REAUTH_REQUIRED|OWNER_ATTEST_MISSING|ACCOUNT_ATTEST_MISSING|ACCOUNT_AUTH_EPOCH_MISMATCH)\b/,
    "Tài khoản chưa được bạn xác nhận $0 cho phiên đăng nhập hiện tại"],
  [/\bAUTH_NOT_LOGGED_IN\b/, "Tài khoản chưa đăng nhập cho phiên hiện tại"],
  [/\b(?:LOGIN_IN_PROGRESS|LOGIN_STOP_PENDING|LOGIN_BROWSER_BUSY)\b/, "Đang có lượt đăng nhập khác chưa hoàn tất"],
  [/\b(?:ACCOUNT_NOT_FOUND|DASH_ACCOUNT_NOT_FOUND)\b/, "Không tìm thấy tài khoản được yêu cầu"],
  [/\b(?:PROJECT_DUPLICATE|PROJECT_REPO|PROJECT_SYMLINK|PROJECT_CLI_CONFIG|DASH_PROJECT|WO_PROJECT)\b/,
    "Thông tin hoặc thư mục dự án chưa hợp lệ"],
  [/\b(?:SECRET_ASK|DASH_SECRET|FILE_SECRET|WO_RETURN_SECRET)\b/,
    "Chặn nội dung vì phát hiện chuỗi giống thông tin bí mật"],
  [/\b(?:DASH_BODY|WO_SPEC|WO_BODY|ACCOUNT_BODY|AUTO_BODY)\b|URL khong hop le/i, "Dữ liệu gửi lên chưa hợp lệ"],
  [/Khong co API nay|Khong tim thay|(?:^|:\s*)404\b/i, "Không tìm thấy mục hoặc địa chỉ được yêu cầu"],
  [/^Tu choi\b/i, "Từ chối yêu cầu vì chưa đủ điều kiện hoặc không hợp lệ"],
  [/^Loi xu ly\b|^Loi mo lai trang\b/i, "Xảy ra lỗi khi xử lý yêu cầu trong ứng dụng"],
  [/^Khoi dong, du lieu tai\b/i, "Ứng dụng đã khởi động"],
  [/^Khoi dong:/i, "Kiểm tra và đồng bộ dữ liệu lúc khởi động"],
  [/^Chua doc duoc han muc\b/i, "Chưa đọc được hạn mức trên máy công ty"],
  [/^Proxy ghe\b.*\bchan\b/i, "Chặn kết nối mạng ngoài danh sách cho phép từ ghế làm việc"],
  [/^Bat dau dang nhap\b/i, "Bắt đầu đăng nhập tài khoản"],
  [/^Huy dang nhap\b/i, "Hủy lượt đăng nhập"],
  [/^Dang xuat\b/i, "Đăng xuất tài khoản"],
  [/^Owner (?:dien|xac nhan|bam)\b/i, "Bạn đã cập nhật xác nhận an toàn cho tài khoản"],
  [/^Owner merge WO\b/i, "Bạn đã duyệt ghép mã (Merge) cho việc"],
  [/^Luu cai dat tinh nang\b/i, "Đã lưu cài đặt tính năng"],
  [/^Dong bo tai khoan goc\b/i, "Đã đồng bộ tài khoản gốc trong máy công ty"],
  [/^Kill switch\b/i, "Cập nhật công tắc dừng khẩn"],
  [/^Tao ho so chat trong may cong ty\b/i, "Tạo hồ sơ trò chuyện trong máy công ty"],
  [/^Luu ho so\b/i, "Đã lưu hồ sơ kết nối"],
  [/^Xoa ho so\b/i, "Đã xóa hồ sơ kết nối"],
  [/^Mo cua so rieng tu\b/i, "Mở cửa sổ riêng tư để đăng nhập"],
  [/^Mo ghe\b/i, "Mở ghế làm việc"],
  [/^(?:Don|Con)\s+\d+\s+cgroup|cgroupCleanup|PROBE_CG/i, "Dọn tiến trình nền của ghế trong máy công ty"],
  [/^Phieu tu dong\b/i, "Cập nhật trạng thái phiếu chạy cả loạt"],
  [/^Nap bao cao test Windows\b/i, "Nạp báo cáo kiểm thử trên Windows"],
  [/^Thoat app\b/i, "Đóng ứng dụng"],
  [/^Cap nhat cau hinh may\b/i, "Cập nhật cấu hình máy công ty"],
  [/^(?:Tao|Go|Nhan quan ly)\s+may\b/i, "Cập nhật máy công ty"],
  [/^(?:Dong|Dung)\s+ghe\b/i, "Dừng ghế làm việc"],
];

export function systemLogDisplay(entry) {
  const raw = typeof entry === "string" ? entry : String(entry?.msg ?? "");
  const trimmed = raw.trim();
  if (!trimmed) return { text: "(trống)", raw: "", known: true, showRaw: false };
  const woExcl = /^WO\s+([^\s:]+):\s+không dùng\s+(anthropic|openai|google)\b/i.exec(trimmed);
  if (woExcl) {
    return {
      text: `Tạm không dùng ${seat(woExcl[2].toLowerCase())} khi chạy việc vì chưa đạt kiểm tra an toàn`,
      raw: trimmed,
      known: true,
      showRaw: true,
    };
  }
  const v03 = formatV03Error(trimmed, { actionLabel: "" });
  if (v03) return { text: v03.text, raw: trimmed, known: true, showRaw: trimmed !== v03.text };
  for (const [re, text] of SYSTEM_LOG_RULES) {
    if (re.test(trimmed)) return { text, raw: trimmed, known: true, showRaw: trimmed !== text };
  }
  if (TECH_TOKEN_RE.test(trimmed) || !VI_DIACRITIC_RE.test(trimmed)) {
    return { text: UNKNOWN_SYSTEM_LOG_TEXT, raw: trimmed, known: false, showRaw: true };
  }
  return { text: trimmed, raw: trimmed, known: false, showRaw: false };
}

// Bộ dựng nhật ký dùng chung cho cả Lịch sử chạy và Trạng thái.
export function createSystemLogNode(el, entry, { prefix = "" } = {}) {
  const info = systemLogDisplay(entry);
  const shownText = prefix ? `${prefix}${info.text}` : info.text;
  if (!info.showRaw) return el("span", { textContent: shownText });
  return el("div", { className: "log-msg-cell" },
    el("span", { textContent: shownText }),
    el("details", { className: "log-raw" },
      el("summary", { textContent: "Chi tiết gốc" }),
      el("code", { className: "raw", textContent: info.raw })));
}

// onWork: nhận { wos, projects } mỗi lần tải (khung Luồng, tìm kiếm). onPick(view): vừa chọn dự án, mở màn view.
export function createDashboard({
  api, $, el, run, openView = null, openWork, openWo, openWoPage, onWork, onPick, onMachine, onProjects, onLaws,
  onBeforeOpenDialog = null,
  errorText = (error) => error.message, now: clock = Date.now, notifier = null, theme = null, toasts = null,
  paneDetailTimeoutMs = PANE_DETAIL_TIMEOUT_MS,
  wait = globalThis.setTimeout, cancelWait = globalThis.clearTimeout,
}) {
  let activeView = "";
  let project = "";
  let machine = "";
  let outputsOpen = ""; // WO đang mở phần Output các lượt
  let projectsList = [];
  let wosList = [];
  let companies = new Map();
  let companiesLoaded = false;
  let selected = null;
  // Ba khóa này mô tả nội dung đang nằm trong khung chi tiết, không phải lựa chọn: đổi lựa chọn không được xóa chúng.
  let detailKey = "";
  let renderedDetailKey = "";
  let lastDiffError = null;
  let loadedDiff = null; // { id, head } của diff đã tải cho khung chi tiết đang hiện
  let detailStale = false; // vừa đổi hoặc bấm lại lựa chọn: lượt tải tới phải lấy lại chi tiết
  let detailRequest = 0;
  let boardRequest = 0;
  let projectsRequest = 0;
  let projectsShown = 0;
  let overviewRequest = 0;
  let overviewNow = null;
  let apiReviewRequest = 0;
  let apiReviewStatus = null;
  let railApiWallets = null;
  let workSeq = 0;
  let workShown = 0;
  let viewSeq = 0;
  let rulesRequest = 0;
  let projectsLoaded = false;
  let projectsAsked = 0;
  let projectsError = "";
  // Lựa chọn (dự án, máy, WO) mà từng màn đang thật sự hiện.
  const shown = { wo: null, rules: null };
  let reveal = null; // WO vừa mở từ Luồng hoặc tìm kiếm: hiện xong thì cuộn tới, kể cả khi lượt hỏi 3 giây hiện nó
  let refreshTimer;
  let refreshing = 0, flowing = 0;
  let stopped = false;
  let woActionLock = null;
  let actionBar = null; // hàng nút của WO đang xem trên trang WO
  let detailWo = null;
  let detailQuotaBox = null;
  // V1.18: trạng thái chi tiết WO mở trong khung phải (#work-pane).
  let paneWoId = null;
  let panePreparing = null; // C118-16: đang đổi sang WO mới trước khi mở ngăn kéo phải, chặn GET WO cũ
  let paneActive = false;
  let paneVisible = true;
  let paneDetailKey = "";
  let paneRenderedDetailKey = "";
  let paneLastDiffError = null;
  let paneLoadedDiff = null; // { id, head }
  let paneDetailStale = false;
  let paneDetailRequest = 0;
  let paneDetailPending = null; // { id, promise, controller } — C118-12 & C118-15: dùng lại GET đang chờ, có thời hạn 15 giây
  let paneActionBar = null;
  let paneDetailWo = null;
  let paneDetailQuotaBox = null;
  let paneDetailErrorBox = null;
  let settingsSlots = null;
  let settingsRolesSaveVer = 0;
  let settingsRolesSaving = 0;
  let settingsNotifySaveVer = 0;
  let settingsNotifySaving = 0;
  const settingsFeatureSaveVer = new Map();
  const settingsFeatureSaving = new Map();
  const settingsFeatureRenderSeq = new Map();
  let unsubTheme = null;
  const paneDetailRefreshNeeded = new Set();
  const paneOpenTurns = new Set(); // `${wo_id}:${idx}` đang mở trong #work-pane
  const woLocks = new Map(); // wo_id -> { lockId, posted, boardSeq, workSeq }
  const detailRefreshNeeded = new Set();
  const paneShown = () => Boolean(paneActive && paneVisible);
  const hasLoadedDiff = (wo, mode = "page") => {
    const ld = mode === "pane" ? paneLoadedDiff : loadedDiff;
    return Boolean(ld && wo && ld.id === wo.wo_id && ld.head === (mergeHeadOf(wo) ?? ""));
  };
  const mergeDiffMissing = (wo, mode = "page") => Boolean(wo && isReadyStatus(wo.status) && !hasLoadedDiff(wo, mode));
  const chatWoActionBusy = (id, path = "") => woLocks.has(id)
    || (path === "merge" && activeView === "wo" && detailWo?.wo_id === id
      && (detailRefreshNeeded.has(id) || mergeDiffMissing(detailWo, "page")))
    || (path === "merge" && paneShown() && paneWoId === id && paneDetailWo?.wo_id === id
      && (paneDetailRefreshNeeded.has(id) || mergeDiffMissing(paneDetailWo, "pane")));
  // Nút Dừng phải bấm được khi vai đang chạy và khi lệnh Chạy còn đang chuẩn bị, nên có khóa riêng.
  const woRunPending = new Set(), woStopPending = new Set();
  const woActionBusy = (wo, path = "", mode = "page") => path === "stop" ? woStopPending.has(wo?.wo_id) : Boolean(wo?.distro_cleanup_pending || wo?.active_role)
    || Boolean(woActionLock) || woLocks.has(wo?.wo_id)
    || (path === "merge" && ((mode === "pane" ? paneDetailRefreshNeeded : detailRefreshNeeded).has(wo?.wo_id)
      || mergeDiffMissing(wo, mode)));
  // Nút Dừng chỉ có mặt khi có gì để dừng: WO đang chạy, hoặc lệnh Chạy còn đang chuẩn bị.
  const syncStop = (bar) => {
    if (!bar?.stopFor) return;
    const { wo, make } = bar.stopFor;
    const need = wo.status === "running" || woRunPending.has(wo.wo_id);
    let button = [...bar.children].find((item) => item.dataset.woAction === "stop");
    if (need && !button) bar.append(button = make());
    else if (!need && button) bar.replaceChildren(...[...bar.children].filter((item) => item !== button));
    if (need) button.disabled = woStopPending.has(wo.wo_id);
  };
  const syncActionBar = () => {
    syncStop(actionBar);
    syncStop(paneActionBar);
    if (actionBar && detailWo) {
      for (const item of actionBar.children) item.disabled = woActionBusy(detailWo, item.dataset.woAction ?? "", "page");
    }
    if (paneActionBar && paneDetailWo) {
      for (const item of paneActionBar.children) item.disabled = woActionBusy(paneDetailWo, item.dataset.woAction ?? "", "pane");
    }
  };
  const startWoLock = (id, screen = false) => {
    const lockId = Symbol(id);
    woLocks.set(id, { lockId, posted: false, boardSeq: 0, workSeq: 0 });
    if (screen) woActionLock = lockId;
    syncActionBar();
    return lockId;
  };
  const markWoPosted = (id, lockId) => {
    const lock = woLocks.get(id);
    if (!lock || lock.lockId !== lockId) return;
    lock.posted = true;
    lock.boardSeq = boardRequest;
    lock.workSeq = workSeq;
  };
  const releaseWoLock = (id, lockId) => {
    if (woLocks.get(id)?.lockId === lockId) woLocks.delete(id);
    if (woActionLock === lockId) woActionLock = null;
    syncActionBar();
  };
  const releasePostedLocksAfterRefresh = ({ id = null, boardSeq = 0, workSeq: doneWorkSeq = 0, paneId = null } = {}) => {
    let changed = false;
    for (const [woId, lock] of woLocks) {
      if (!lock.posted) continue;
      if (paneId !== null) {
        if (woId !== paneId) continue;
        if (activeView === "wo" && (selected === woId || detailWo?.wo_id === woId) && detailRefreshNeeded.has(woId)) continue;
      } else if (id !== null) {
        if (woId !== id || boardSeq <= lock.boardSeq) continue;
        if (paneWoId === woId && paneDetailRefreshNeeded.has(woId)) continue;
      } else {
        if (doneWorkSeq <= lock.workSeq) continue;
        if (activeView === "wo" && (selected === woId || detailWo?.wo_id === woId)) continue;
        if (paneWoId === woId && paneDetailRefreshNeeded.has(woId)) continue;
      }
      woLocks.delete(woId);
      if (woActionLock === lock.lockId) woActionLock = null;
      changed = true;
    }
    if (changed) syncActionBar();
  };
  let gitTrustOpenSeq = 0;
  let gitTrustLoading = false;
  let gitTrustSubmitting = false;
  let projectDialogSeq = 0;
  let projectDialogLoading = false;
  let projectDialogSubmitting = false;
  let newWoDialogSeq = 0;
  let newWoDialogLoading = false;
  let newWoDialogSubmitting = false;
  let noticeKind = "";

  function showNotice(text, kind = "action") {
    const message = $("#dash-overview-message");
    if (!message || stopped) return;
    const hasText = typeof text === "string" ? Boolean(text) : Boolean(text?.text);
    renderRichError(el, message, text ?? "");
    message.hidden = !hasText;
    noticeKind = hasText ? kind : "";
  }

  function reportResult(text, { dialogOpen = false, target = null } = {}) {
    const hasText = typeof text === "string" ? Boolean(text) : Boolean(text?.text);
    if (stopped || !hasText) return;
    if (dialogOpen && target) renderRichError(el, target, text);
    else showNotice(text);
  }

  // Phần đã dùng của khung chật hơn (5 giờ hoặc tuần), theo số của khung Luồng.
  // B1-18: tài khoản có account_id chỉ đọc hạn mức của đúng máy và đúng tài khoản đó; không đoán từ tài khoản gốc cùng hãng.
  let limits = null;
  const currentDistro = () => machine || (projectsList.find((entry) => entry.name === project) ?? projectsList[0])?.distro || "";
  const quotaEntry = (agent) => quotaEntryForAgent(limits, agent, currentDistro());
  const quota = (agent) => quotaEntrySummary("", quotaEntry(agent), clock(), {
    reading: Boolean(limits?.reading),
    woRunning: Boolean(limits?.wo_running),
    limitsMissing: !limits,
  }).usedPct;
  const quotaLabel = (agent) => quotaEntrySummary("", quotaEntry(agent), clock(), {
    reading: Boolean(limits?.reading),
    woRunning: Boolean(limits?.wo_running),
    limitsMissing: !limits,
  }).overviewText;
  const currentQuotaRows = ({ forRail = false } = {}) => quotaRows({
    limits,
    agents: overviewNow?.agents ?? null,
    distro: currentDistro(),
    apiReviewStatus: forRail ? (railApiWallets === null ? apiReviewStatus : null) : apiReviewStatus,
    apiWallets: forRail ? railApiWallets : null,
    noDistro: companiesLoaded && companies.size === 0,
    now: clock(),
  });
  const paintRoleWarnBox = (box, items) => {
    if (!box) return;
    box.hidden = !items.length;
    box.replaceChildren(...items.map(({ text }) => txt("p", text)));
  };
  const paintNewWoQuotaWarn = () => {
    const dialog = $("#dash-new-dialog"), form = $("#dash-new-form"), box = $("#dash-new-quota-warn");
    if (!dialog?.open || !form?.elements || !box) return;
    paintRoleWarnBox(box, roleLimitWarnings({
      limits, distro: form.elements.distro?.value || currentDistro(), project: form.elements.project?.value || "", now: clock(),
    }));
  };
  const paintWoQuotaWarn = () => {
    const boardBox = $("#dash-wo-quota-warn");
    if (detailWo && detailQuotaBox) {
      paintRoleWarnBox(detailQuotaBox, roleLimitWarnings({
        limits, distro: detailWo.distro, project: detailWo.project, wo: detailWo, now: clock(),
      }));
      if (boardBox) { boardBox.hidden = true; boardBox.replaceChildren(); }
    } else if (boardBox) {
      paintRoleWarnBox(boardBox, roleLimitWarnings({
        limits, distro: currentDistro(), project, now: clock(),
      }));
    }
    if (paneDetailWo && paneDetailQuotaBox) {
      paintRoleWarnBox(paneDetailQuotaBox, roleLimitWarnings({
        limits, distro: paneDetailWo.distro, project: paneDetailWo.project, wo: paneDetailWo, now: clock(),
      }));
    }
  };

  const txt = (tag, value, className = "") => el(tag, { textContent: value ?? "—", className });
  const btn = (label, action, className = "") => el("button", {
    type: "button", textContent: label, className, onclick: action,
  });
  const option = (value, label = value) => el("option", { value, textContent: label });
  const select = (items, value, label) => {
    const field = el("select", {}, ...items.map(([id, name]) => option(id, name)));
    field.setAttribute("aria-label", label);
    field.value = value;
    return field;
  };
  const policyPanels = createPolicyPanels({ el, api, run, toasts, errorText, onSaved: () => onLaws?.() });
  const setPressed = (button, on) => button.setAttribute("aria-pressed", String(on));
  const pill = (agent) => txt("span", stateLabel(agent),
    "agent-state " + (agent.state === "busy" ? (agent.role === "auditor" ? "review" : "working") : ""));
  const table = (headings, rows) => el("div", { className: "table-wrap" },
    el("table", {}, el("thead", {}, el("tr", {},
      ...headings.map((title) => el("th", { scope: "col", textContent: title })))),
    el("tbody", {}, ...rows.map((cells) => el("tr", {}, ...cells.map((cell) => el("td", {}, cell)))))));

  function openRailWo(wo, fallbackProject, fallbackDistro, opener = null) {
    if (openWo) return openWo(wo, opener);
    setProject(wo.project ?? fallbackProject, wo.distro ?? fallbackDistro, wo.wo_id);
    reveal = wo.wo_id;
    if (openWork) return openWork();
    return run(() => show("wo"));
  }

  function openProjectWos(name, distro = "") {
    setProject(name, distro, null);
    if (onPick) return onPick("wo");
    if (openWork) return openWork();
    return run(() => show("wo"));
  }

  // C118-09 & C118-13: chỉ ưu tiên WO trong khung Việc khi khung thực sự hiển thị; rời hoặc ẩn Việc quay về trang WO nếu đang ở màn WO.
  const currentRailWoId = () => (paneShown() && paneWoId ? paneWoId : (activeView === "wo" ? selected : null));

  function syncAllProjectsButton() {
    const allBtn = $("#dash-all-projects");
    if (!allBtn) return;
    setPressed(allBtn, !project);
    if (!allBtn.onclick) allBtn.onclick = () => pickProject("");
  }

  function updateProjects(projects) {
    projectsList = [...projects];
    syncAllProjectsButton();
    const list = $("#dash-projects");
    if (!list) return;
    const company = (distro) => companies.get(distro) || distro || "Chưa có máy";
    const entries = [...projects].sort((a, b) => company(a.distro).localeCompare(company(b.distro))
      || String(a.distro).localeCompare(String(b.distro)) || a.name.localeCompare(b.name));
    const railWosByEntry = entries.map(({ name, distro }) => projectRailWos(wosList, name, distro, 5));
    const currentWoId = currentRailWoId();
    const key = JSON.stringify([
      project, machine, currentWoId, entries, [...companies],
      railWosByEntry.map(({ total, items }) => [total, items.map((wo) => [wo.wo_id, wo.status, wo.title])]),
    ]);
    if (list.dataset.rendered === key) return;
    list.dataset.rendered = key;
    const active = typeof document !== "undefined" ? document.activeElement : null;
    const focused = active && typeof list.contains === "function" && list.contains(active) ? active : null;
    const focusedWo = focused?.dataset?.woId
      ? { id: focused.dataset.woId, project: focused.dataset.woProject ?? "", distro: focused.dataset.woDistro ?? "" } : null;
    const focusedMore = focused?.dataset?.moreProject
      ? { project: focused.dataset.moreProject, distro: focused.dataset.moreDistro ?? "" } : null;
    const focusedProj = !focusedWo && !focusedMore && focused?.dataset?.railProject !== undefined
      ? { project: focused.dataset.railProject, distro: focused.dataset.railDistro ?? "" } : null;
    const focusedOwnerProject = focusedWo?.project ?? focusedMore?.project ?? focusedProj?.project ?? "";
    const focusedOwnerDistro = focusedWo?.distro ?? focusedMore?.distro ?? focusedProj?.distro ?? "";
    const browse = $("#rail-browse");
    let preventScroll = true;
    if (focused && typeof focused.getBoundingClientRect === "function"
        && typeof browse?.getBoundingClientRect === "function") {
      const a = focused.getBoundingClientRect(), b = browse.getBoundingClientRect();
      preventScroll = !(a.bottom > b.top && a.top < b.bottom);
    }
    list.replaceChildren();
    let restoreTarget = null;
    let fallbackTarget = null;
    let group;
    entries.forEach(({ name, distro }, idx) => {
      if (distro !== group) {
        group = distro;
        list.append(txt("div", company(distro) === distro || !distro ? company(distro) : company(distro) + " · " + distro, "company"));
      }
      const button = btn(name, () => pickProject(name, distro), "project-button");
      const distroKey = distro ?? "";
      if (button.dataset) {
        button.dataset.railProject = name;
        button.dataset.railDistro = distroKey;
      }
      setPressed(button, project === name && (!machine || sameDistro(machine, distroKey)));
      if (focusedProj && focusedProj.project === name && focusedProj.distro === distroKey) restoreTarget = button;
      if (focusedOwnerProject === name && focusedOwnerDistro === distroKey && !fallbackTarget) fallbackTarget = button;
      list.append(button);
      const { items, total, more } = railWosByEntry[idx];
      if (items.length) {
        const woRows = items.map((wo) => {
          const st = railWoStatus(wo);
          const displayName = wo.title || wo.wo_id;
          const fullTitle = `${st.label}: ${displayName}` + (wo.title && wo.wo_id ? ` (${wo.wo_id})` : "");
          const dot = el("span", { className: `rail-wo-dot rail-wo-dot-${st.tone}` + (st.tone === "running" ? " spin" : "") });
          dot.setAttribute?.("aria-hidden", "true");
          const rowBtn = el("button", {
            type: "button",
            className: "rail-wo",
            title: fullTitle,
          },
            dot,
            txt("span", st.label, `rail-wo-state rail-wo-state-${st.tone}`),
            txt("span", displayName, "rail-wo-name"),
          );
          rowBtn.onclick = () => openRailWo(wo, name, distro, rowBtn);
          if (rowBtn.dataset) {
            rowBtn.dataset.woId = wo.wo_id;
            rowBtn.dataset.woProject = name;
            rowBtn.dataset.woDistro = distroKey;
          }
          rowBtn.setAttribute?.("title", fullTitle);
          if (currentWoId && currentWoId === wo.wo_id) rowBtn.setAttribute?.("aria-current", "true");
          if (focusedWo && wo.wo_id === focusedWo.id && name === focusedWo.project && distroKey === focusedWo.distro) {
            restoreTarget = rowBtn;
          }
          return rowBtn;
        });
        if (more > 0) {
          const moreBtn = el("button", {
            type: "button",
            className: "rail-wo rail-wo-more",
            textContent: `Xem mọi WO của dự án (${total})`,
            title: `Xem mọi WO của dự án ${name} (${total})`,
            onclick: () => openProjectWos(name, distro),
          });
          if (moreBtn.dataset) {
            moreBtn.dataset.project = name;
            moreBtn.dataset.distro = distroKey;
            moreBtn.dataset.moreProject = name;
            moreBtn.dataset.moreDistro = distroKey;
          }
          if (focusedMore && focusedMore.project === name && focusedMore.distro === distroKey) restoreTarget = moreBtn;
          if (focusedWo && focusedOwnerProject === name && focusedOwnerDistro === distroKey) fallbackTarget = moreBtn;
          woRows.push(moreBtn);
        }
        list.append(el("div", { className: "rail-wo-list" }, ...woRows));
      }
    });
    if (!entries.length) list.append(txt("div", "Chưa có dự án", "note"));
    if (focused) (restoreTarget ?? fallbackTarget ?? $("#dash-all-projects"))?.focus?.({ preventScroll });
  }

  async function refreshProjects() {
    const request = ++projectsRequest;
    const { projects } = await api("GET", "/api/projects");
    if (!Array.isArray(projects)) throw new Error("Danh sách dự án trả về không đúng dạng");
    // Lượt mới hơn mà lỗi thì kết quả của lượt này vẫn dùng được.
    if (request < projectsShown || stopped) return;
    updateProjects(projects);
    if (overviewNow && ["overview", "agents"].includes(activeView)) paintOverview();
    paintRailQuotas();
    projectsShown = request;
    projectsLoaded = true;
    projectsError = "";
    onProjects?.();
  }

  // Danh sách dự án chưa có thì tự nạp, tách khỏi nhịp hỏi Luồng: lỗi thì nhịp sau thử lại, treo quá 30 giây thì hỏi lượt mới.
  async function needProjects() {
    if (projectsLoaded || stopped || Date.now() - projectsAsked < 30000) return;
    projectsAsked = Date.now();
    try {
      await refreshProjects();
    } catch (error) {
      projectsAsked = 0;
      projectsError = projectsLoaded ? "" : error.message;
      if (projectsError) showNotice("Chưa làm mới được dữ liệu: " + projectsError, "refresh");
    }
  }

  function setProject(name, distro = "", wo = null) {
    project = name;
    machine = distro;
    selected = wo;
    detailStale = true;
    detailRequest++;
    reveal = null;
    syncAllProjectsButton();
    if (projectsLoaded || projectsList.length) updateProjects(projectsList);
    paintContext();
    if (overviewNow && ["overview", "agents"].includes(activeView)) paintOverview();
    paintRailQuotas();
    paintWoQuotaWarn();
    onMachine?.();
  }

  // Dòng dự án ở đầu màn nói đúng thứ đang hiện; chỉ hiện khi đang lọc một dự án cụ thể hoặc đang chuyển lựa chọn (tránh lặp "Tất cả dự án" với cột trái).
  function paintContext() {
    const ctx = $("#dash-project-context");
    if (!ctx) return;
    const label = (name) => name ? "Dự án " + name : "Tất cả dự án";
    const last = shown[activeView];
    const moving = moved(activeView);
    ctx.textContent = !moving ? label(project)
      : label(last.project) + " · đang mở " + (activeView === "wo" && selected ? "WO " + selected : project ? "dự án " + project : "tất cả dự án") + "…";
    ctx.hidden = !(["wo", "rules"].includes(activeView) && (Boolean(project) || moving));
  }

  function pickProject(name, distro = "") {
    setProject(name, distro);
    const view = ["wo", "rules"].includes(activeView) ? activeView : "home";
    if (onPick) onPick(view);
    else run(() => show(view));
  }

  async function fetchWork({ syncPane = true } = {}) {
    const seq = ++workSeq;
    const { wos } = await api("GET", "/api/wo");
    // Hai lượt hỏi chồng nhau: lượt cũ về sau không được đè lượt mới.
    if (seq > workShown && !stopped) {
      workShown = seq;
      wosList = Array.isArray(wos) ? wos : [];
      if (projectsLoaded || projectsList.length) updateProjects(projectsList);
      onWork?.({ wos, projects: projectsList });
      releasePostedLocksAfterRefresh({ workSeq: seq });
      // C118-06: luôn cho nhịp làm mới thử lại WO còn cờ paneDetailRefreshNeeded và gỡ cờ khi tải thành công.
      if (syncPane && paneWoId && paneShown()) {
        void loadPaneDetail(paneWoId, { wos: wosList }).catch(() => {});
      }
    }
    return wos;
  }

  const openActionView = (view, opts) => (
    openView ? openView(view, opts) : onPick ? onPick(view, opts) : run(() => show(view))
  );
  const openQuotaAction = (action, distro = "") => openActionView(action.view, {
    target: action.target,
    ...(action.provider ? { provider: action.provider } : {}),
    ...(action.accountId ? { accountId: action.accountId } : {}),
    ...(action.actionKind ? { action: action.actionKind } : {}),
    ...(distro ? { distro } : {}),
  });

  // C1201-12: cập nhật danh sách phần tử tại chỗ theo khóa ổn định để không làm mất tiêu điểm khi làm mới định kỳ.
  const syncChildrenInPlace = (container, nextNodes, fallbackFocus = null) => {
    const cur = [...(container.children ?? [])];
    if (cur.length === nextNodes.length && cur.every((n, i) => n === nextNodes[i])) return;
    const active = typeof document !== "undefined" ? document.activeElement : null;
    const hadFocus = Boolean(active && typeof container.contains === "function" && container.contains(active));
    const keepFocus = hadFocus && nextNodes.some((n) => n === active || (typeof n.contains === "function" && n.contains(active)))
      ? active : null;
    container.replaceChildren(...nextNodes);
    if (keepFocus && document.activeElement !== keepFocus) {
      keepFocus.focus?.({ preventScroll: true });
    } else if (hadFocus && !keepFocus) {
      fallbackFocus?.()?.focus?.({ preventScroll: true });
    }
  };

  const railQuotaNodes = new Map();
  let railQuotaEmptyNode = null;
  let railQuotaActiveNode = null;
  let railQuotaMoreNode = null;
  const overviewQuotaNodes = new Map();
  const expandedQuotaKeys = new Set();
  let overviewBannerNode = null;
  let overviewEmptyNode = null;

  function paintRailQuotas() {
    const outerBox = $("#rail-quotas");
    const box = $("#rail-quotas-list") ?? outerBox;
    if (!box || !box.dataset || typeof box.replaceChildren !== "function") return;
    // C1201-10: khi đang ở trang Hạn mức, cột trái thu gọn về một dòng để không lặp số và nút xử lý.
    if (activeView === "overview") {
      const activeKey = JSON.stringify(["overview-active"]);
      if (box.dataset.rendered === activeKey) return;
      box.dataset.rendered = activeKey;
      if (outerBox && outerBox !== box && outerBox.dataset) outerBox.dataset.rendered = activeKey;
      railQuotaNodes.clear();
      if (!railQuotaActiveNode) {
        railQuotaActiveNode = txt("p", "Đang xem ở trang này", "rail-quota-active-note note");
      } else {
        railQuotaActiveNode.textContent = "Đang xem ở trang này";
      }
      syncChildrenInPlace(box, [railQuotaActiveNode], () => $("#rail-quotas-open"));
      return;
    }
    const rows = currentQuotaRows({ forRail: true });
    const { items, moreText } = compactQuotaRows(rows, 6);
    const emptyText = limits?.reading ? "Đang đọc…"
      : limits?.wo_running ? "Chờ chạy xong"
        : companiesLoaded && companies.size === 0 ? "Chưa có máy công ty"
          : "Chưa đọc · bấm xem";
    const key = JSON.stringify([
      items.map((r) => [r.key, r.shortLabel, r.compactText, r.leftPct, r.barClass, r.warn, Boolean(r.partialGroups), r.action?.label ?? "", r.action?.target ?? "", r.distro ?? ""]),
      moreText,
      items.length ? "" : emptyText,
    ]);
    if (box.dataset.rendered === key) return;
    box.dataset.rendered = key;
    if (outerBox && outerBox !== box && outerBox.dataset) outerBox.dataset.rendered = key;
    if (!items.length) {
      railQuotaNodes.clear();
      if (!railQuotaEmptyNode) {
        const valEl = txt("span", emptyText, "rail-quota-val");
        const rowEl = el("span", { className: "rail-quota-row" },
          el("span", { className: "rail-quota-head" },
            txt("span", "Hạn mức", "rail-quota-name"),
            valEl));
        railQuotaEmptyNode = { rowEl, valEl };
      } else {
        railQuotaEmptyNode.valEl.textContent = emptyText;
      }
      syncChildrenInPlace(box, [railQuotaEmptyNode.rowEl], () => $("#rail-quotas-open"));
      return;
    }
    const usedKeys = new Set();
    const nextNodes = [];
    for (const row of items) {
      const rKey = row.key || `rail:${row.shortLabel}`;
      usedKeys.add(rKey);
      let rec = railQuotaNodes.get(rKey);
      if (!rec) {
        const nameEl = txt("span", row.shortLabel, "rail-quota-name");
        const valEl = txt("span", row.compactText, "rail-quota-val" + (row.warn ? " warn" : ""));
        const headEl = el("span", { className: "rail-quota-head" }, nameEl, valEl);
        const rowEl = el("span", { className: "rail-quota-row" }, headEl);
        if (rowEl.dataset) rowEl.dataset.quotaKey = rKey;
        rec = {
          rowEl, headEl, nameEl, valEl,
          actionWrap: null, actionBtn: null, barEl: null,
          currentAction: null, currentDistro: "",
        };
        railQuotaNodes.set(rKey, rec);
      }
      rec.nameEl.textContent = row.shortLabel;
      rec.valEl.textContent = row.compactText;
      rec.valEl.className = "rail-quota-val" + (row.warn ? " warn" : "");
      if (rec.rowEl.dataset) {
        if (row.partialGroups) rec.rowEl.dataset.partialGroups = "1";
        else delete rec.rowEl.dataset.partialGroups;
      }
      rec.currentAction = row.action ?? null;
      rec.currentDistro = row.distro ?? "";
      if (row.action) {
        if (!rec.actionBtn) {
          rec.actionBtn = el("button", {
            type: "button",
            className: "small quota-attest-btn rail-quota-attest",
            textContent: row.action.label,
            onclick: (event) => {
              event?.stopPropagation?.();
              event?.preventDefault?.();
              if (!rec.currentAction) return;
              return openQuotaAction(rec.currentAction, rec.currentDistro);
            },
          });
          rec.actionWrap = el("span", { className: "rail-quota-actions" }, rec.actionBtn);
        } else {
          rec.actionBtn.textContent = row.action.label;
        }
      } else {
        rec.actionWrap = null;
        rec.actionBtn = null;
      }
      if (row.leftPct !== null) {
        if (!rec.barEl) {
          rec.barEl = el("progress", { max: 100, value: row.leftPct, className: row.barClass });
          rec.barEl.setAttribute?.("aria-hidden", "true");
        } else {
          rec.barEl.value = row.leftPct;
          rec.barEl.className = row.barClass;
        }
      } else {
        rec.barEl = null;
      }
      const rowKids = [rec.headEl, ...(rec.actionWrap ? [rec.actionWrap] : []), ...(rec.barEl ? [rec.barEl] : [])];
      syncChildrenInPlace(rec.rowEl, rowKids, () => $("#rail-quotas-open"));
      nextNodes.push(rec.rowEl);
    }
    for (const oldKey of [...railQuotaNodes.keys()]) {
      if (!usedKeys.has(oldKey)) railQuotaNodes.delete(oldKey);
    }
    if (moreText) {
      if (!railQuotaMoreNode) railQuotaMoreNode = txt("span", moreText, "rail-quota-more");
      else railQuotaMoreNode.textContent = moreText;
      nextNodes.push(railQuotaMoreNode);
    }
    syncChildrenInPlace(box, nextNodes, () => $("#rail-quotas-open"));
  }

  async function refreshOverview() {
    const request = ++overviewRequest;
    const walletReq = ++apiReviewRequest;
    const callWallet = () => {
      try { return Promise.resolve(api("GET", "/api/api-review/status")); }
      catch (err) { return Promise.reject(err); }
    };
    void callWallet().then(
      (res) => {
        if (walletReq !== apiReviewRequest || stopped) return;
        apiReviewStatus = res && typeof res === "object" && res.providers ? res : null;
        if (overviewNow) paintOverview();
        paintRailQuotas();
      },
      () => {
        if (walletReq !== apiReviewRequest || stopped) return;
        apiReviewStatus = null;
        if (overviewNow) paintOverview();
        paintRailQuotas();
      },
    );
    const reply = await api("GET", "/api/dash/overview");
    if (request !== overviewRequest || stopped) return;
    overviewNow = reply;
    paintOverview();
    paintRailQuotas();
  }

  function paintOverview() {
    const { kpis, agents } = overviewNow;
    const metrics = [
      ["WO đang chạy", kpis.wo_running],
      ["Chờ bạn Merge", kpis.wo_ready],
      ["Lượt chạy hôm nay", kpis.runs_today],
      ["Bị chặn vì hạn mức, tần suất hoặc thanh toán (hôm nay)", `${kpis.quota_429} lần`],
      ["Rớt phiên hôm nay", `${kpis.session_drops} lần`],
    ];
    $("#dash-kpis").replaceChildren(...metrics.map(([label, value]) =>
      el("div", { className: "card kpi" }, txt("div", label, "note"), txt("b", value))));
    const noDistro = companiesLoaded && companies.size === 0;
    const rows = currentQuotaRows();
    const quotasBox = $("#dash-quotas");
    const bannerText = noDistro ? ""
      : limits === null ? "Chưa tải được hạn mức."
        : limits?.wo_running ? "Máy đang chạy việc: số tự đọc lại ở lượt kế tiếp." : "";
    const nextOverviewNodes = [];
    if (bannerText) {
      if (!overviewBannerNode) overviewBannerNode = txt("p", bannerText, "note");
      else overviewBannerNode.textContent = bannerText;
      nextOverviewNodes.push(overviewBannerNode);
    }
    const usedOverviewKeys = new Set();
    for (const row of rows) {
      const rKey = row.key || `ov:${row.label}`;
      usedOverviewKeys.add(rKey);
      let rec = overviewQuotaNodes.get(rKey);
      if (!rec) {
        const labelEl = txt("span", row.label);
        const roleEl = txt("span", "", "note");
        const warnChipEl = txt("span", "", "chip warn limit-warn-badge");
        const nameCell = el("span", { className: "limit-title" }, labelEl);
        const barSlot = el("span");
        const statusTextEl = txt("span", row.overviewText);
        const statusCell = el("span", { className: "quota-status-action " + (row.warn ? "warn" : "note") }, statusTextEl);
        const summaryRow = el("div", { className: "quota-row" }, nameCell, barSlot, statusCell);
        const windowsId = "quota-win-" + rKey.replace(/[^a-zA-Z0-9_-]+/g, "-");
        const windowsPanel = el("div", { id: windowsId, className: "quota-windows", hidden: true });
        const wrap = el("div", { className: "quota-row-wrap" }, summaryRow);
        if (wrap.dataset) wrap.dataset.quotaKey = rKey;
        rec = {
          wrap, summaryRow, nameCell, labelEl, roleEl, warnChipEl, barSlot, progressEl: null,
          statusCell, statusTextEl, actionBtn: null, expandBtn: null,
          windowsId, windowsPanel, windowsSig: "",
          currentAction: null, currentDistro: "",
        };
        overviewQuotaNodes.set(rKey, rec);
      }
      rec.labelEl.textContent = row.label;
      const nameKids = [rec.labelEl];
      if (row.role) {
        rec.roleEl.textContent = "· " + row.role;
        nameKids.push(rec.roleEl);
      }
      if (row.warning) {
        rec.warnChipEl.textContent = row.warning.badge;
        nameKids.push(rec.warnChipEl);
      }
      syncChildrenInPlace(rec.nameCell, nameKids, () => $("#limits-read"));

      if (rec.summaryRow.dataset) {
        if (row.partialGroups) rec.summaryRow.dataset.partialGroups = "1";
        else delete rec.summaryRow.dataset.partialGroups;
      }
      if (row.usedPct !== null) {
        if (!rec.progressEl) {
          rec.progressEl = el("progress", { max: 100, value: row.usedPct, className: row.barClass });
        } else {
          rec.progressEl.value = row.usedPct;
          rec.progressEl.className = row.barClass;
        }
        rec.progressEl.setAttribute("aria-label", "Hạn mức " + (row.partialValidLabel || row.label));
        syncChildrenInPlace(rec.barSlot, [rec.progressEl]);
      } else {
        rec.progressEl = null;
        syncChildrenInPlace(rec.barSlot, []);
      }

      rec.statusTextEl.textContent = row.overviewText;
      rec.statusCell.className = "quota-status-action " + (row.warn ? "warn" : "note");
      rec.currentAction = row.action ?? null;
      rec.currentDistro = row.distro ?? "";
      const statusKids = [rec.statusTextEl];
      if (row.action) {
        if (!rec.actionBtn) {
          rec.actionBtn = el("button", {
            type: "button",
            className: "small quota-attest-btn",
            textContent: row.action.label,
            onclick: () => {
              if (!rec.currentAction) return;
              return openQuotaAction(rec.currentAction, rec.currentDistro);
            },
          });
        } else {
          rec.actionBtn.textContent = row.action.label;
        }
        statusKids.push(rec.actionBtn);
      } else {
        rec.actionBtn = null;
      }

      const hasGroups = Array.isArray(row.groups) && row.groups.length > 0;
      const hasWindows = hasGroups || (Array.isArray(row.bars) && row.bars.length > 0);
      rec.currentLabel = row.label;
      if (hasWindows) {
        const isOpen = expandedQuotaKeys.has(rKey);
        const expandText = (open) => (open ? "Ẩn khung giờ" : "Chi tiết khung giờ");
        const expandAria = (open, lbl) => (open ? `Ẩn khung giờ của ${lbl}` : `Chi tiết khung giờ của ${lbl}`);
        if (!rec.expandBtn) {
          rec.expandBtn = el("button", {
            type: "button",
            className: "small quota-expand-btn",
            textContent: expandText(isOpen),
            onclick: () => {
              const nowOpen = !expandedQuotaKeys.has(rKey);
              if (nowOpen) expandedQuotaKeys.add(rKey);
              else expandedQuotaKeys.delete(rKey);
              rec.expandBtn.textContent = expandText(nowOpen);
              rec.expandBtn.setAttribute("aria-label", expandAria(nowOpen, rec.currentLabel));
              rec.expandBtn.setAttribute("aria-expanded", String(nowOpen));
              rec.windowsPanel.hidden = !nowOpen;
            },
          });
          rec.expandBtn.setAttribute("aria-controls", rec.windowsId);
        } else {
          rec.expandBtn.textContent = expandText(isOpen);
        }
        rec.expandBtn.setAttribute("aria-label", expandAria(isOpen, rec.currentLabel));
        rec.expandBtn.setAttribute("aria-expanded", String(isOpen));
        rec.windowsPanel.hidden = !isOpen;
        const winSig = JSON.stringify([row.label, row.bars, row.groups ?? null, row.read]);
        if (rec.windowsSig !== winSig) {
          rec.windowsSig = winSig;
          const renderBars = (ownerLabel, bars) => bars.map(({ label, left, low, warn, text }) => {
            const bar = el("progress", { max: 100, value: left, className: low ? "quota-high" : warn ? "quota-warn" : "" });
            bar.setAttribute("aria-label", `${ownerLabel}, ${label}`);
            return el("div", { className: "limit-bar" }, txt("span", label), txt("span", text, low || warn ? "warn" : "note"), bar);
          });
          if (hasGroups) {
            rec.windowsPanel.replaceChildren(
              ...(row.read ? [txt("p", row.read, "note")] : []),
              ...row.groups.map((grp) => el("div", { className: "quota-group" },
                el("div", { className: "quota-group-head" },
                  el("span", { className: "limit-title" },
                    txt("strong", grp.label),
                    ...(grp.warning ? [txt("span", grp.warning.badge, "chip warn limit-warn-badge")] : [])),
                  txt("span", grp.overviewText, grp.warn ? "warn" : "note")),
                ...(Array.isArray(grp.bars) && grp.bars.length ? renderBars(grp.label, grp.bars) : []))),
            );
          } else {
            rec.windowsPanel.replaceChildren(
              ...(row.read ? [txt("p", row.read, "note")] : []),
              ...renderBars(row.label, row.bars),
            );
          }
        }
        statusKids.push(rec.expandBtn);
      } else {
        expandedQuotaKeys.delete(rKey);
        rec.expandBtn = null;
        rec.windowsPanel.hidden = true;
      }
      syncChildrenInPlace(rec.statusCell, statusKids, () => $("#limits-read"));
      const wrapKids = [rec.summaryRow, ...(hasWindows ? [rec.windowsPanel] : [])];
      syncChildrenInPlace(rec.wrap, wrapKids, () => $("#limits-read"));
      nextOverviewNodes.push(rec.wrap);
    }
    for (const oldKey of [...overviewQuotaNodes.keys()]) {
      if (!usedOverviewKeys.has(oldKey)) {
        overviewQuotaNodes.delete(oldKey);
        expandedQuotaKeys.delete(oldKey);
      }
    }
    if (!nextOverviewNodes.length) {
      const emptyMsg = noDistro ? "Chưa có máy công ty." : "Chưa có dữ liệu hạn mức.";
      if (!overviewEmptyNode) overviewEmptyNode = txt("p", emptyMsg, "note");
      else overviewEmptyNode.textContent = emptyMsg;
      nextOverviewNodes.push(overviewEmptyNode);
    }
    syncChildrenInPlace(quotasBox, nextOverviewNodes, () => $("#limits-read"));
    $("#dash-agents-map").replaceChildren(...agents.map((agent) => {
      const hasRoleModels = Boolean(agent.role_models && typeof agent.role_models === "object");
      const hasModel = Object.hasOwn(agent, "model");
      const modelNote = hasRoleModels && agent.provider === "google" && agent.role_models.coder !== agent.role_models.auditor
        ? "Viết: " + seatWithModel("google", agent.role_models.coder) + " · Rà: " + seatWithModel("google", agent.role_models.auditor)
        : hasModel
          ? seatWithModel(agent.provider, agent.model, { explicitEmpty: agent.provider === "google" && agent.model === "" }) : "";
      return el("article", { className: "agent-card" },
        el("div", { className: "agent-heading" }, txt("strong", agent.name), pill(agent)),
        txt("div", (ROLE.get(agent.role) ?? agent.role) + " · " + (agent.task || (agent.state === "busy" ? "Đang chạy phiên" : "Không có việc đang chạy")), "note"),
        ...(modelNote ? [txt("div", "Model: " + modelNote, "note")] : []),
        ...(agent.subagents ?? []).map((sub) =>
          txt("div", sub.name + " · " + (ROLE.get(sub.role) ?? sub.role), "subagent")));
    }));
    for (const node of document.querySelectorAll("[data-agent-provider]")) {
      const matched = agents.filter(({ provider }) => provider === node.dataset.agentProvider);
      const agent = matched.find(({ state }) => state === "busy") ?? matched[0];
      if (agent) node.replaceChildren(pill(agent));
    }
  }

  function column(wo) {
    if (wo.status === "running") return ["auditor", "pl"].includes(wo.active_role) ? 1 : 3;
    if (wo.needs_reaudit) return 0;
    if (isReadyStatus(wo.status)) return 2;
    return ["needs_owner", "wait", "blocked", "reverted", "draft", "stopped", "empty"].includes(wo.status) ? 0 : -1;
  }

  const snapshot = () => ({ project, machine, selected });
  // Tải lựa chọn mới mà lỗi thì quay về đúng lựa chọn màn này đang hiện. Chưa hiện gì thì giữ nguyên để lượt sau thử lại.
  const moved = (view) => Boolean(shown[view])
    && ["project", "machine", "selected"].some((key) => shown[view][key] !== snapshot()[key]);
  function rollback(view) {
    if (!moved(view)) return;
    const last = shown[view];
    setProject(last.project, last.machine, last.selected);
    updateProjects(projectsList);
  }

  function paintBoard(visible) {
    const board = $("#dash-board");
    const key = JSON.stringify([selected, visible.map((wo) =>
      [wo.seats ?? null, wo.wo_id, wo.title, wo.status, wo.active_role, wo.roles, wo.backlog_count, Boolean(wo.needs_stage_recover), turns(wo).length])]);
    if (board.dataset.rendered !== key) {
      board.dataset.rendered = key;
      const card = (wo) => {
        const button = btn("", () => run(async () => {
          // Theo bộ lọc của bảng đang hiện, kể cả khi một lựa chọn khác đang chờ tải.
          setProject(shown.wo.project, shown.wo.machine, wo.wo_id);
          await refreshWork();
        }), "wo-card");
        setPressed(button, selected === wo.wo_id);
        button.append(txt("span", wo.wo_id + " · " + (STATUS.get(wo.status) ?? wo.status), "note"),
          txt("strong", wo.title),
          ...(wo.status === "ready_backlog" ? [txt("span", backlogTag(wo), "warn")] : []),
          ...(wo.needs_stage_recover ? [txt("span", "Cần thu hồi lại", "warn")] : []),
          txt("span", woCardSeat(wo, "coder") + " / " + woCardSeat(wo, "auditor") + " · " + turns(wo).length + " lượt", "note"));
        return button;
      };
      board.replaceChildren(...COLUMNS.map((heading, index) => {
        const cards = visible.filter((wo) => column(wo) === index).map(card);
        return el("section", { className: "wo-column" }, txt("h2", heading),
          ...(cards.length ? cards : [txt("p", "Chưa có WO", "note")]));
      }));
      const closed = visible.filter((wo) => ["merged", "discarded"].includes(wo.status));
      $("#dash-closed-list").replaceChildren(...closed.map(card));
      $("#dash-closed").hidden = !closed.length;
    }
    shown.wo = snapshot();
  }

  async function refreshWork() {
    const request = ++boardRequest;
    const live = () => request === boardRequest && !stopped && activeView === "wo";
    const board = $("#dash-board");
    const setBoardBusy = (busy) => {
      board.setAttribute("aria-busy", String(busy));
      const loading = $("#dash-wo-loading");
      if (loading) loading.hidden = !busy;
    };
    setBoardBusy(moved("wo"));
    paintContext();
    try {
      await loadWork(live, request);
    } catch (error) {
      // Lượt đã bị lượt sau thay thế thì lỗi của nó không còn nghĩa gì.
      if (!live()) return;
      rollback("wo");
      throw error;
    } finally {
      if (live()) {
        setBoardBusy(false);
        paintContext();
      }
    }
  }

  const detailKeyFor = (wo) => JSON.stringify([wo.wo_id, wo.seats ?? null, wo.status, wo.active_role,
    wo.distro_cleanup_pending, wo.roles, wo.reason, wo.reason_text, wo.stop_cause, wo.stop_mixed, wo.notices,
    wo.excluded_providers, wo.excluded_provider_codes,
    wo.audited_head, wo.reviewed_head, wo.audit_conclusion, wo.backlog_count, wo.backlog_items, wo.pl_triage,
    Boolean(wo.resume), Boolean(wo.audit_limit_kept), Boolean(wo.return_from),
    wo.after_waiting, wo.after_lost, wo.returns?.length, wo.kind, wo.unfinished, wo.violations,
    wo.checkout_intent, wo.checkout_recovered, wo.checkout_recovery, Boolean(wo.needs_stage_recover), turns(wo)]);
  const renderedKeyFor = (nextKey, wo, diffError, mode) => JSON.stringify([nextKey, diffError, mergeDiffMissing(wo, mode), wo.seats ?? null, wo.status, wo.active_role,
    wo.distro_cleanup_pending, wo.reason, wo.reason_text, wo.stop_cause, wo.stop_mixed, wo.notices, Boolean(wo.resume), Boolean(wo.audit_limit_kept),
    wo.tier, wo.audited_head, wo.reviewed_head, wo.backlog_count, wo.backlog_items, wo.pl_triage,
    wo.after, wo.after_waiting, wo.after_lost, wo.rerun_blocked, wo.unfinished,
    wo.checkout_intent, wo.checkout_recovered, wo.checkout_recovery, Boolean(wo.needs_stage_recover), wo.violations, wo.diff ?? null]);

  const clearPanePageLink = () => {
    const pageLink = $("#work-pane-page");
    if (pageLink) {
      pageLink.hidden = true;
      pageLink.onclick = null;
    }
  };

  const abortPanePending = () => {
    const prev = paneDetailPending;
    paneDetailPending = null;
    try { prev?.controller?.abort?.(); } catch { /* bỏ qua */ }
  };

  // C118-15: GET chi tiết trong khung Việc có thời hạn (mặc định 15 giây) bằng AbortController; quá hạn thì hủy để nhịp sau thử lại.
  function fetchPaneGet(path, pending) {
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const signal = controller?.signal;
    if (pending) pending.controller = controller;
    let timer = null;
    let timedOut = false;
    let fail = null;
    const makeTimeoutError = () => {
      const err = new Error("Tải chi tiết WO quá hạn (15 giây); sẽ tự thử lại ở nhịp sau.");
      err.name = "AbortError";
      err.code = "PANE_DETAIL_TIMEOUT";
      err.timedOut = true;
      return err;
    };
    let reqPromise;
    try {
      reqPromise = Promise.resolve(api("GET", path, undefined, signal ? { signal } : undefined));
    } catch (err) {
      return Promise.reject(err);
    }
    const timeoutMs = Number.isFinite(paneDetailTimeoutMs) && paneDetailTimeoutMs > 0
      ? paneDetailTimeoutMs : PANE_DETAIL_TIMEOUT_MS;
    const abortPromise = new Promise((_, reject) => {
      fail = () => {
        if (timedOut) { reject(makeTimeoutError()); return; }
        const err = new Error("Đã hủy tải chi tiết WO.");
        err.name = "AbortError";
        err.code = "PANE_DETAIL_ABORTED";
        err.timedOut = false;
        reject(err);
      };
      if (signal?.aborted) { fail(); return; }
      signal?.addEventListener?.("abort", fail, { once: true });
      timer = wait(() => {
        timedOut = true;
        if (controller) controller.abort();
        else fail();
      }, timeoutMs);
    });
    // Tránh unhandled rejection nếu reqPromise trả lỗi sau khi đã hủy/quá hạn.
    reqPromise.catch(() => {});
    return Promise.race([reqPromise, abortPromise]).catch((err) => {
      if (timedOut) throw makeTimeoutError();
      throw err;
    }).finally(() => {
      cancelWait(timer);
      if (fail) signal?.removeEventListener?.("abort", fail);
    });
  }

  async function loadPaneDetail(id, { force = false, wos = wosList } = {}) {
    if (!id || stopped || paneWoId !== id) return;
    const target = $("#work-pane-body");
    if (!target) return;
    // C118-12: dùng lại yêu cầu chi tiết đang chờ cho cùng WO giữa các nhịp làm mới (tránh nhịp 3 giây vô hiệu hóa GET chậm).
    if (!force && paneDetailPending?.id === id) return paneDetailPending.promise;
    const list = Array.isArray(wos) ? wos : wosList;
    const current = list.find((wo) => wo.wo_id === id);
    if (!current && !force) return;
    const nextKey = current ? detailKeyFor(current) : "";
    const distroBusy = Boolean(current?.distro)
      && list.some((wo) => wo.distro === current.distro && wo.status === "running");
    const retryBusyDiff = paneLastDiffError === "WO_BUSY" && !distroBusy;
    const retryMissingDiff = Boolean(current) && isReadyStatus(current.status) && !current.distro_cleanup_pending
      && mergeDiffMissing(current, "pane") && paneLastDiffError !== "WO_BUSY" && !NO_POLL_DIFF_ERRORS.has(paneLastDiffError);
    const hasPostedLock = Boolean(woLocks.get(id)?.posted);
    if (!force && nextKey && nextKey === paneDetailKey && !retryBusyDiff && !retryMissingDiff
        && !paneDetailStale && !paneDetailRefreshNeeded.has(id) && !hasPostedLock) return;
    abortPanePending();
    const detail = ++paneDetailRequest;
    const live = () => detail === paneDetailRequest && !stopped && paneWoId === id;
    const pending = { id, promise: null, controller: null };
    pending.promise = (async () => {
      let wo;
      let diffError = null;
      const showFailure = (err) => {
        if (!live()) return;
        const msg = err?.timedOut
          ? err.message
          : "Chưa tải được chi tiết WO: " + errorText(translateWoError(err));
        if (paneDetailWo?.wo_id === id) {
          paneDetailRefreshNeeded.add(id);
          syncActionBar();
          if (paneDetailErrorBox) {
            paneDetailErrorBox.textContent = msg;
            paneDetailErrorBox.hidden = false;
          }
        } else {
          paneDetailStale = true;
          clearPanePageLink();
          paneDetailErrorBox = null;
          target.replaceChildren(txt("p", msg, "error"));
        }
      };
      try {
        wo = await fetchPaneGet(woPath(id) + "?diff=1", pending);
      } catch (error) {
        if (error?.timedOut || pending.controller?.signal?.aborted) {
          if (!live()) return;
          showFailure(error);
          return;
        }
        const { code } = parseError(error);
        diffError = DIFF_ERROR_TEXT.has(code) ? code : (errorText(translateWoError(error)) || "Không tải được phần sửa.");
        if (!live()) return;
        try {
          wo = await fetchPaneGet(woPath(id), pending);
        } catch (fallbackError) {
          if (!live()) return;
          showFailure(fallbackError);
          if (fallbackError?.timedOut || pending.controller?.signal?.aborted) return;
          throw fallbackError;
        }
      }
      if (!live()) return;
      paneDetailRefreshNeeded.delete(id);
      paneLastDiffError = diffError;
      paneLoadedDiff = !diffError && wo.diff !== null ? { id: wo.wo_id, head: mergeHeadOf(wo) ?? "" } : null;
      paneDetailWo = wo;
      releasePostedLocksAfterRefresh({ paneId: id });
      const effKey = nextKey || detailKeyFor(wo);
      paneDetailKey = effKey;
      paneDetailStale = false;
      const nextRendered = renderedKeyFor(effKey, wo, diffError, "pane");
      const same = nextRendered === paneRenderedDetailKey;
      paneRenderedDetailKey = nextRendered;
      const pageLink = $("#work-pane-page");
      if (pageLink && wo?.wo_id === id) {
        pageLink.hidden = false;
        pageLink.onclick = (event) => {
          if (!isPlainLinkClick(event)) return;
          event?.preventDefault?.();
          if (openWoPage) return openWoPage(wo);
          setProject(wo.project, wo.distro ?? "", wo.wo_id);
          reveal = wo.wo_id;
          if (openWork) return openWork();
          return run(() => show("wo"));
        };
      }
      if (!same) buildWoDetail(wo, target, { diffError, mode: "pane" });
      else {
        if (paneDetailErrorBox) {
          paneDetailErrorBox.textContent = "";
          paneDetailErrorBox.hidden = true;
        }
        syncActionBar();
      }
    })().finally(() => {
      if (paneDetailPending === pending) paneDetailPending = null;
    });
    paneDetailPending = pending;
    return pending.promise;
  }

  // C118-16: cập nhật WO đích và hủy GET WO cũ trước khi mở ngăn kéo phải.
  function preparePaneWo(wo) {
    if (!wo?.wo_id) return false;
    const changed = paneWoId !== wo.wo_id;
    paneWoId = wo.wo_id;
    panePreparing = wo.wo_id;
    abortPanePending();
    paneDetailRequest++;
    paneDetailKey = "";
    paneRenderedDetailKey = "";
    paneLastDiffError = null;
    paneLoadedDiff = null;
    paneDetailStale = true;
    paneDetailRefreshNeeded.delete(wo.wo_id);
    if (changed) {
      paneDetailWo = null;
      paneActionBar = null;
      paneDetailQuotaBox = null;
      paneDetailErrorBox = null;
      // C118-11: ẩn liên kết Mở trang WO và gỡ handler cũ ngay khi đổi WO; chỉ hiện lại sau khi tải đúng WO.
      clearPanePageLink();
      const target = $("#work-pane-body");
      if (target) target.replaceChildren(txt("p", "Đang tải chi tiết WO…", "note"));
    }
    if (projectsLoaded || projectsList.length) updateProjects(projectsList);
    return true;
  }

  function cancelPanePrepare() {
    panePreparing = null;
  }

  function openPaneWo(wo) {
    if (!wo?.wo_id) return Promise.resolve();
    if (panePreparing !== wo.wo_id || paneWoId !== wo.wo_id) preparePaneWo(wo);
    panePreparing = null;
    paneActive = true;
    if (projectsLoaded || projectsList.length) updateProjects(projectsList);
    return loadPaneDetail(wo.wo_id, { force: true });
  }

  function setPaneActive(on) {
    const wasShown = paneShown();
    paneActive = Boolean(on);
    if (stopped) return;
    const nowShown = paneShown();
    if (wasShown !== nowShown && (projectsLoaded || projectsList.length)) updateProjects(projectsList);
    if (nowShown && paneWoId && panePreparing !== paneWoId) void loadPaneDetail(paneWoId).catch(() => {});
  }

  function setPaneVisible(on) {
    const wasShown = paneShown();
    paneVisible = Boolean(on);
    if (stopped) return;
    const nowShown = paneShown();
    if (wasShown !== nowShown && (projectsLoaded || projectsList.length)) updateProjects(projectsList);
    if (wasShown !== nowShown && nowShown && paneWoId && panePreparing !== paneWoId) {
      void loadPaneDetail(paneWoId).catch(() => {});
    }
  }

  function closePaneWo() {
    const prev = paneWoId;
    paneWoId = null;
    panePreparing = null;
    paneActive = false;
    paneDetailRequest++;
    abortPanePending();
    paneDetailKey = "";
    paneRenderedDetailKey = "";
    paneLastDiffError = null;
    paneLoadedDiff = null;
    paneDetailStale = false;
    paneDetailWo = null;
    paneActionBar = null;
    paneDetailQuotaBox = null;
    paneDetailErrorBox = null;
    if (prev) paneDetailRefreshNeeded.delete(prev);
    clearPanePageLink();
    const target = $("#work-pane-body");
    if (target) target.replaceChildren(txt("p", "Chọn một WO từ cuộc trò chuyện hoặc cột trái để xem chi tiết.", "note"));
    if (projectsLoaded || projectsList.length) updateProjects(projectsList);
  }

  async function refreshAfterAction(woId, mode) {
    if (mode === "pane") {
      if (activeView === "wo") {
        await refreshWork();
      } else {
        await fetchWork({ syncPane: paneWoId !== woId });
      }
      if (paneWoId === woId) await loadPaneDetail(woId, { force: true });
      return;
    }
    await refreshWork();
    if (paneWoId === woId) await loadPaneDetail(woId, { force: true }).catch(() => {});
  }

  async function loadWork(live, request) {
    const [wos] = await Promise.all([fetchWork(), refreshProjects()]);
    if (!live()) return;
    const visible = wos.filter((wo) => matchesProjectFilter(wo, project, machine));
    // Đang đổi sang lựa chọn khác: bảng chờ chi tiết tải xong rồi đổi cùng lúc.
    if (!moved("wo")) paintBoard(visible);
    const current = visible.find((wo) => wo.wo_id === selected);
    if (!current) {
      detailRequest++;
      detailRefreshNeeded.delete(selected);
      detailKey = "";
      renderedDetailKey = "";
      lastDiffError = null;
      loadedDiff = null;
      detailWo = null;
      actionBar = null;
      detailQuotaBox = null;
      releasePostedLocksAfterRefresh({ id: selected, boardSeq: request });
      releasePostedLocksAfterRefresh({ workSeq: workShown });
      paintBoard(visible);
      $("#dash-wo-detail").hidden = true;
      paintWoQuotaWarn();
      return;
    }
    const nextKey = detailKeyFor(current);
    const distroBusy = Boolean(current.distro)
      && wos.some((wo) => wo.distro === current.distro && wo.status === "running");
    const retryBusyDiff = lastDiffError === "WO_BUSY" && !distroBusy;
    const retryMissingDiff = isReadyStatus(current.status) && !current.distro_cleanup_pending
      && mergeDiffMissing(current, "page") && lastDiffError !== "WO_BUSY" && !NO_POLL_DIFF_ERRORS.has(lastDiffError);
    const hasPostedLock = Boolean(woLocks.get(selected)?.posted);
    if (nextKey === detailKey && !retryBusyDiff && !retryMissingDiff && !detailStale
        && !detailRefreshNeeded.has(selected) && !hasPostedLock) return;
    const id = selected;
    const detail = ++detailRequest;
    let wo;
    let diffError = null;
    try {
      wo = await api("GET", woPath(id) + "?diff=1");
    } catch (error) {
      const { code } = parseError(error);
      if (!DIFF_ERROR_TEXT.has(code) && moved("wo") && !detailRefreshNeeded.has(id)
          && /Failed to fetch|NetworkError/i.test(String(error?.message ?? ""))) throw error;
      diffError = DIFF_ERROR_TEXT.has(code) ? code : (errorText(translateWoError(error)) || "Không tải được diff.");
      if (detail !== detailRequest || !live()) return;
      try {
        wo = await api("GET", woPath(id));
      } catch (fallbackError) {
        if (detail === detailRequest && live() && detailWo?.wo_id === id) {
          detailRefreshNeeded.add(id);
          syncActionBar();
        }
        throw fallbackError;
      }
    }
    if (detail !== detailRequest || !live()) return;
    detailRefreshNeeded.delete(id);
    lastDiffError = diffError;
    loadedDiff = !diffError && wo.diff !== null ? { id: wo.wo_id, head: mergeHeadOf(wo) ?? "" } : null;
    detailWo = wo;
    releasePostedLocksAfterRefresh({ id, boardSeq: request });
    releasePostedLocksAfterRefresh({ workSeq: workShown });
    detailKey = nextKey;
    detailStale = false;
    const nextRendered = renderedKeyFor(nextKey, wo, diffError, "page");
    const same = nextRendered === renderedDetailKey;
    renderedDetailKey = nextRendered;
    paintBoard(visible);
    if (!same) renderDetail(wo, diffError);
    else syncActionBar();
    if (reveal === id) {
      reveal = null;
      $("#dash-wo-detail").scrollIntoView({ block: "start" });
    }
  }

  async function openGitTrust(distro, projectName) {
    const dialog = $("#dash-git-trust-dialog");
    if (!dialog || dialog.open) return;
    if (gitTrustLoading || gitTrustSubmitting) {
      reportResult(BUSY_DIALOG_TEXT);
      return;
    }
    const openSeq = ++gitTrustOpenSeq;
    gitTrustLoading = true;
    let snapshot;
    try {
      snapshot = await api("GET", gitTrustPath(distro, projectName));
    } catch (error) {
      if (openSeq !== gitTrustOpenSeq || stopped) return;
      throw translateGitTrustReadError(error);
    } finally {
      gitTrustLoading = false;
    }
    if (openSeq !== gitTrustOpenSeq || stopped || dialog.open || gitTrustSubmitting) return;
    const form = $("#dash-git-trust-form");
    const noteEl = $("#dash-git-trust-note");
    const projectEl = $("#dash-git-trust-project");
    const distroEl = $("#dash-git-trust-distro");
    const filesLabel = $("#dash-git-trust-files-label");
    const filesList = $("#dash-git-trust-files");
    const confirmInput = $("#dash-git-trust-confirm");
    const error = $("#dash-git-trust-error");
    const submit = $("#dash-git-trust-submit");
    const cancel = $("#dash-git-trust-cancel");
    let currentHash = "";
    const renderFiles = (changed, first) => {
      const list = Array.isArray(changed) ? changed.map((file) => String(file)) : [];
      if (!list.length) {
        filesList.replaceChildren(el("li", { className: "note", textContent: "Không có tệp nào thay đổi." }));
        return;
      }
      if (!first) {
        filesList.replaceChildren(...list.map((file) => el("li", { textContent: file })));
        return;
      }
      const regular = [];
      const samples = [];
      for (const file of list) {
        if (STANDARD_GIT_HOOK_SAMPLES.has(file)) samples.push(file);
        else regular.push(file);
      }
      const nodes = regular.map((file) => el("li", { textContent: file }));
      if (samples.length) {
        nodes.push(el("li", { className: "git-trust-samples" },
          el("details", {},
            txt("summary", samples.length + " tệp mẫu chuẩn trong hooks"),
            el("ul", {}, ...samples.map((file) => el("li", { textContent: file }))),
          )));
      }
      filesList.replaceChildren(...nodes);
    };
    const renderSnapshot = (snap) => {
      const first = snap?.first === true;
      currentHash = typeof snap?.hash === "string" ? snap.hash : "";
      if (noteEl) noteEl.textContent = first ? GIT_TRUST_FIRST_NOTE : GIT_TRUST_REPEAT_NOTE;
      if (filesLabel) filesLabel.textContent = first ? "Tệp sẽ được ghi nhận" : "Tệp đã đổi";
      renderFiles(snap?.changed, first);
    };
    const syncSubmit = () => {
      if (openSeq !== gitTrustOpenSeq) return;
      submit.disabled = gitTrustSubmitting || !currentHash || confirmInput.value !== projectName;
    };
    projectEl.textContent = projectName || "chưa xác định";
    distroEl.textContent = distro || "chưa xác định";
    renderSnapshot(snapshot);
    confirmInput.value = "";
    confirmInput.disabled = false;
    error.textContent = "";
    cancel.disabled = false;
    syncSubmit();
    confirmInput.oninput = syncSubmit;
    cancel.onclick = () => {
      if (openSeq !== gitTrustOpenSeq || gitTrustSubmitting) return;
      gitTrustOpenSeq++;
      dialog.close();
    };
    dialog.oncancel = (event) => { if (gitTrustSubmitting) event.preventDefault(); };
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (openSeq !== gitTrustOpenSeq || gitTrustSubmitting || !currentHash || confirmInput.value !== projectName) return;
      gitTrustSubmitting = true;
      confirmInput.disabled = cancel.disabled = submit.disabled = true;
      error.textContent = "";
      const hash = currentHash;
      const confirmValue = confirmInput.value;
      let approved = false;
      const dialogOpen = () => openSeq === gitTrustOpenSeq && !stopped && dialog.open;
      try {
        await api("POST", gitTrustPath(distro, projectName), { hash, confirm: confirmValue });
        approved = true;
        if (dialogOpen()) {
          gitTrustOpenSeq++;
          dialog.close();
        } else {
          if (openSeq === gitTrustOpenSeq) gitTrustOpenSeq++;
          reportResult("Đã xác nhận cấu hình Git của dự án " + projectName + ".");
        }
      } catch (err) {
        if (parseError(err).code === "WO_GIT_TRUST") {
          if (!dialogOpen()) {
            if (openSeq === gitTrustOpenSeq) gitTrustOpenSeq++;
            reportResult("Cấu hình vừa đổi tiếp, xem lại danh sách.");
          } else {
            currentHash = "";
            confirmInput.value = "";
            reportResult("Cấu hình vừa đổi tiếp, xem lại danh sách", { dialogOpen: true, target: error });
            try {
              const latest = await api("GET", gitTrustPath(distro, projectName));
              if (dialogOpen()) {
                renderSnapshot(latest);
              } else {
                if (openSeq === gitTrustOpenSeq) gitTrustOpenSeq++;
                reportResult("Cấu hình vừa đổi tiếp, xem lại danh sách.");
              }
            } catch (reloadErr) {
              const open = dialogOpen();
              if (!open && openSeq === gitTrustOpenSeq) gitTrustOpenSeq++;
              reportResult(gitTrustReadErrorText(reloadErr) ?? reloadErr.message, {
                dialogOpen: open, target: error,
              });
            }
          }
        } else {
          const open = dialogOpen();
          if (!open && openSeq === gitTrustOpenSeq) gitTrustOpenSeq++;
          reportResult(woErrorText(err) ?? err.message, { dialogOpen: open, target: error });
        }
      } finally {
        gitTrustSubmitting = false;
        if (dialogOpen()) {
          confirmInput.disabled = false;
          cancel.disabled = false;
          syncSubmit();
        }
      }
      if (approved && !stopped) {
        detailKey = "";
        renderedDetailKey = "";
        lastDiffError = null;
        loadedDiff = null;
        paneDetailRequest++;
        abortPanePending();
        paneDetailKey = "";
        paneRenderedDetailKey = "";
        paneLastDiffError = null;
        paneLoadedDiff = null;
        if (activeView === "wo" && selected) await refreshWork().catch(() => {});
        if (paneWoId) await loadPaneDetail(paneWoId, { force: true }).catch(() => {});
      }
    };
    dialog.showModal();
  }

  // Lý do mọi nút của WO đang bị khóa, dùng chung cho màn WO và thẻ trong chat.
  // D5-08: loại việc đổi được tới trước lúc bấm Chạy, không phải tạo lại WO.
  const kindPicker = (wo, disabled, mode = "page") => {
    if (wo.rerun_blocked || wo.needs_stage_recover || wo.pending_stage_recover || !(["draft", "needs_owner", "empty"].includes(wo.status) || canRetryWo(wo))) return wo.kind ? [txt("p", "Loại việc: " + (KINDS.get(wo.kind) ?? wo.kind), "note")] : [];
    const field = select([...(wo.kind ? [] : [["", "Chưa gắn"]]), ...KINDS], wo.kind ?? "", "Loại việc");
    field.disabled = disabled;
    field.onchange = () => run(async () => {
      if (woActionLock) { field.value = wo.kind ?? ""; return; }
      // Đang lưu thì chưa cho Chạy: WO phải chạy đúng loại việc vừa chọn (D6-05).
      const lockId = Symbol("kind");
      woActionLock = lockId;
      field.disabled = true;
      syncActionBar();
      try {
        await postWo(wo, "kind", { kind: field.value });
        if (mode === "pane") toasts?.ok?.(`Đã đổi loại việc ${wo.wo_id}.`);
      }
      catch (error) {
        field.value = wo.kind ?? "";
        if (mode === "pane" && !error?.asked) toasts?.error?.(`Đổi loại việc thất bại (${wo.wo_id}): ${errorText(error)}`);
        throw error;
      }
      finally {
        if (woActionLock === lockId) woActionLock = null;
        field.disabled = disabled;
        syncActionBar();
        detailKey = "";
        paneDetailRequest++;
        abortPanePending();
        paneDetailKey = "";
      }
      await refreshAfterAction(wo.wo_id, mode);
    });
    return [el("label", { className: "wo-kind" }, txt("span", "Loại việc"), field)];
  };
  const blockedWo = (wo) => wo.distro_cleanup_pending ? woCleanupMessage(wo.distro) : "";
  // R25: một bước xác nhận merge duy nhất, dùng cho cả màn WO lẫn thẻ trong chat. null khi chưa merge được hoặc Owner không xác nhận.
  const canMergeWo = (wo) => {
    if (wo.needs_reaudit) return false;
    if (wo.status === "ready") return wo.tier !== "red" || /^[0-9a-f]{40}$/.test(wo.audited_head ?? "");
    if (wo.status === "ready_unreviewed") return /^[0-9a-f]{40}$/.test(mergeHeadOf(wo) ?? "");
    if (wo.status === "ready_backlog") return backlogCount(wo) > 0 && /^[0-9a-f]{40}$/.test(mergeHeadOf(wo) ?? "");
    return false;
  };
  function mergeBody(wo) {
    if (!canMergeWo(wo)) return null;
    const sha = mergeHeadOf(wo);
    const note = wo.status === "ready_backlog" ? `Lưu ý: WO này ${backlogTag(wo)} (chưa rà đạt).\n`
      : wo.status === "ready_unreviewed" ? "Lưu ý: bản này chưa có AI nào rà, chỉ qua test.\n" : "";
    if (wo.merge_typed === false) {
      return confirm(`${note}Ghép ${wo.wo_id} (bản ${sha.slice(0, 8)}) vào bản chính?`)
        ? { confirm: wo.tier === "red" ? wo.wo_id + "@" + sha : wo.wo_id, head: sha } : null;
    }
    if (wo.tier === "red") {
      const typed = prompt(note + "Gõ lại 8 ký tự đầu của SHA để xác nhận merge:\n" + sha);
      return typed === sha.slice(0, 8) ? { confirm: wo.wo_id + "@" + sha, head: sha } : null;
    }
    const typed = prompt(note + "Gõ lại mã WO để xác nhận merge: " + wo.wo_id);
    return typed === wo.wo_id ? { confirm: wo.wo_id, head: sha } : null;
  }

  // Hỏi góp ý; null khi Owner đóng. Chữ đã gõ được giữ theo WO và bản đã xem tới khi trả lại thành công.
  const returnNotes = new Map(); // wo_id -> { text, head }
  function askReturn(wo) {
    const dialog = $("#dash-return-dialog"), text = $("#dash-return-text");
    if (dialog.open) return null;
    $("#dash-return-title").textContent = "Trả lại " + wo.wo_id;
    const typed = returnNotes.get(wo.wo_id);
    const sha = mergeHeadOf(wo);
    // D4-04: góp ý gõ cho bản trước thì giữ chữ, nhưng Owner phải tự quyết gửi cho bản mới.
    const stale = Boolean(typed?.text.trim()) && typed.head !== sha;
    text.value = typed?.text ?? "";
    $("#dash-return-stale").hidden = !stale;
    $("#dash-return-submit").textContent = stale ? "Vẫn gửi cho bản mới và chạy" : "Trả lại và chạy";
    return new Promise((resolve) => {
      let body = null;
      $("#dash-return-form").onsubmit = (event) => {
        event.preventDefault();
        if (!text.value.trim()) return;
        body = { note: text.value, head: sha };
        dialog.close();
      };
      $("#dash-return-cancel").onclick = () => dialog.close();
      dialog.onclose = () => { returnNotes.set(wo.wo_id, { text: text.value, head: stale && !body ? typed.head : sha }); resolve(body); };
      dialog.showModal();
      text.focus();
    });
  }

  const actionMeta = (wo, path) => (["run", "recover", "merge", "return", "discard"].includes(path)
    ? { headers: {
      ...(wo?.status ? { "x-orchestra-expected-status": String(wo.status) } : {}),
      "x-orchestra-expected-runs": String(turns(wo ?? {}).length),
    } }
    : undefined);

  async function postWo(wo, path, body) {
    const meta = actionMeta(wo, path);
    try {
      const reply = meta ? await api("POST", woPath(wo.wo_id) + "/" + path, body, meta)
        : await api("POST", woPath(wo.wo_id) + "/" + path, body);
      if (path === "return") returnNotes.delete(wo.wo_id);
      return reply;
    } catch (error) {
      if (error?.already_handled && error?.detailMessage) {
        throw Object.assign(new Error(error.detailMessage), {
          already_handled: true, detailMessage: error.detailMessage, wo: error.wo,
        });
      }
      if (parseError(error).code === "WO_GIT_TRUST" && ["run", "merge", "return", "recover"].includes(path) && $("#dash-git-trust-dialog")) {
        await openGitTrust(wo.distro, wo.project);
        throw Object.assign(new Error("Xác nhận cấu hình Git trong hộp vừa mở, rồi bấm lại."), { asked: true });
      }
      throw translateWoError(error);
    }
  }

  function renderDiffPre(diffText) {
    const diff = el("pre", { className: "wo-diff", tabIndex: 0 });
    if (diffText) {
      for (const [index, line] of diffText.split("\n").entries()) {
        if (index) diff.append("\n");
        diff.append(txt("span", line, line.startsWith("+") ? "diff-add" : line.startsWith("-") ? "diff-remove" : ""));
      }
    } else diff.textContent = diffText === "" ? "Không có thay đổi." : "Chưa có phần sửa để hiển thị.";
    return diff;
  }

  function appendTurnOutput(container, { stdout_tail, stderr_tail, tests }) {
    if (stdout_tail != null) container.append(txt("h5", "Đầu ra"), txt("pre", stdout_tail || "(không có đầu ra)", "raw"));
    if (stderr_tail != null) container.append(txt("h5", "Lỗi đầu ra"), txt("pre", stderr_tail || "(không có lỗi đầu ra)", "raw"));
    if (tests === "none") container.append(txt("h5", "Không tìm thấy scripts.test"));
    else if (tests?.missing_script) container.append(txt("h5", "WO xóa scripts.test có ở base"));
    else if (tests) container.append(
      txt("h5", tests.infra ? "Không chạy được npm test (lỗi máy, không phải kết quả của mã)" : "npm test · Mã thoát " + tests.code + " · " + tests.duration_ms + " ms"),
      txt("pre", tests.tail || "(không có nhật ký test)", "raw"));
  }

  function buildWoDetail(wo, target, { diffError = null, mode = "page" } = {}) {
    if (!target) return null;
    const isPane = mode === "pane";
    const rawVerdict = turns(wo).filter((turn) => turn.role === "auditor" && turn.verdict).at(-1)?.verdict;
    const verdict = wo.status === "ready_backlog" && rawVerdict === "PASS" ? "FAIL" : rawVerdict;
    const isRunning = wo.status === "running";
    const go = ["ready", "ready_unreviewed", "merged"].includes(wo.status);
    const activeRoleLabel = wo.active_role ? (ROLE.get(wo.active_role) ?? wo.active_role) : "";
    // V1.20.2 PL-2: khi WO đang chạy, đầu chi tiết chỉ ghi trạng thái hiện tại, không ghi GO/NOGO;
    // kết luận lượt rà trước (nếu có) tách riêng sang phần "Kết luận người rà".
    const statusLine = isRunning
      ? (STATUS.get(wo.status) ?? "Đang chạy") + (activeRoleLabel ? ` · ${activeRoleLabel}` : "")
      : wo.status === "ready_backlog"
        ? `GO CÓ VIỆC ĐỂ SAU · ${STATUS.get(wo.status)} · ${backlogTag(wo)} · Verdict ${verdict && verdict !== "PASS" ? verdict : "FAIL"}`
        : (go ? "GO" : "NOGO") + " · " + (STATUS.get(wo.status) ?? wo.status) + " · Verdict " + (wo.status === "ready_unreviewed" || wo.unreviewed_head ? "chưa rà" : verdict ?? "chưa rà");
    // C1202-10: chỉ PASS là "đạt", FAIL là "chưa đạt"; NONE (hoặc giá trị khác) hiện "chưa có kết luận".
    const prevAuditNote = isRunning && rawVerdict
      ? (rawVerdict === "PASS" ? "Lượt rà trước: đạt"
        : rawVerdict === "FAIL" ? "Lượt rà trước: chưa đạt"
          : "Lượt rà trước: chưa có kết luận")
      : "";
    const hasPinnedModels = Boolean(wo.roles && (Object.hasOwn(wo.roles, "coder_model") || Object.hasOwn(wo.roles, "auditor_model")));
    const hasRoleDetails = hasPinnedModels || wo.roles?.coder_channel === "api" || wo.roles?.auditor_channel === "api";
    const allTurns = turns(wo);
    const turnHeading = ({ role, provider, model, effort, channel, started_at, decision }) => {
      const who = provider
        ? effort ? seatDetail(provider, channel, model, effort) : seatLabelByChannel(provider, channel, { model, showModel: Boolean(model && (hasPinnedModels || isClaudeViaAgy(model) || isPane)) })
        : seat(provider);
      return role + " · " + who + (decision ? " · " + decision : "") + (started_at ? " · " + started_at : "");
    };
    let turnsNodes = [];
    let testSummaryNodes = [];
    if (isPane) {
      if (allTurns.length) {
        const turnEls = allTurns.map((turn, idx) => {
          const turnKey = `${wo.wo_id}:${idx}`;
          const openNow = paneOpenTurns.has(turnKey);
          const hasOutput = turn.stdout_tail != null || turn.stderr_tail != null || Boolean(turn.tests);
          const body = el("div", { className: "wo-turn-body", hidden: !openNow });
          const fillBody = () => {
            if (body.children.length) return;
            if (hasOutput) appendTurnOutput(body, turn);
            else body.append(txt("p", "Không có nhật ký cho lượt này.", "note"));
          };
          if (openNow) fillBody();
          const det = el("details", { className: "wo-turn-details", open: openNow },
            txt("summary", turnHeading(turn)), body);
          det.ontoggle = (event) => {
            const nextOpen = Boolean(event?.target?.open ?? det.open);
            if (nextOpen) {
              paneOpenTurns.add(turnKey);
              fillBody();
            } else {
              paneOpenTurns.delete(turnKey);
            }
            body.hidden = !nextOpen;
          };
          return det;
        });
        turnsNodes = [txt("h3", "Các lượt (" + allTurns.length + ")"), el("div", { className: "wo-turns-list" }, ...turnEls)];
      }
      const lastTested = allTurns.filter((turn) => turn.tests).at(-1)?.tests;
      if (lastTested) {
        const label = lastTested === "none"
          ? "Không tìm thấy scripts.test"
          : lastTested.missing_script ? "WO xóa scripts.test có ở base"
          : lastTested.infra ? "Không chạy được npm test (lỗi máy, không phải kết quả của mã)"
          : `npm test · ${lastTested.code === 0 ? "Đạt" : "Chưa đạt"} (mã thoát ${lastTested.code} · ${lastTested.duration_ms} ms)`;
        const toneClass = lastTested === "none" ? "note" : (!lastTested.missing_script && !lastTested.infra && lastTested.code === 0 ? "ok" : "bad");
        testSummaryNodes = [
          txt("h3", "Kết quả test"),
          el("div", { className: "wo-test-summary" },
            txt("p", label, toneClass),
            ...(typeof lastTested === "object" && lastTested.tail
              ? [el("details", { className: "wo-diff-full" }, txt("summary", "Xem nhật ký kiểm tra"), txt("pre", lastTested.tail, "raw"))]
              : [])),
        ];
      }
    } else {
      const outputs = allTurns.filter((turn) => turn.stdout_tail != null || turn.stderr_tail != null || turn.tests)
        .map((turn) => {
          const section = el("section", {}, txt("h4", turnHeading(turn)));
          appendTurnOutput(section, turn);
          return section;
        });
      if (outputs.length) {
        // D-201: nhật ký thô dài hàng nghìn dòng đẩy diff và các nút xuống tận cuối, nên thu gọn sẵn.
        turnsNodes = [el("details", {
          className: "more", open: outputsOpen === wo.wo_id,
          ontoggle: (event) => { outputsOpen = event.target.open ? wo.wo_id : ""; },
        }, txt("summary", "Output các lượt (" + outputs.length + ")"), ...outputs)];
      }
    }
    let diffSection;
    if (diffError) {
      const knownDiffErr = DIFF_ERROR_TEXT.get(diffError);
      diffSection = el("div", { className: "warn-box wo-diff-notice" },
        txt("p", knownDiffErr ?? UNKNOWN_DIFF_ERROR_TEXT),
        ...(!knownDiffErr
          ? [el("details", { className: "wo-excluded-detail" },
            el("summary", { textContent: "Chi tiết kỹ thuật" }),
            txt("code", String(diffError), "raw"))]
          : []),
        ...(diffError === "WO_GIT_TRUST"
          ? [btn("Xem và xác nhận", () => run(() => openGitTrust(wo.distro, wo.project)))] : []));
    } else if (isPane) {
      if (wo.diff) {
        const sum = summarizeDiff(wo.diff);
        diffSection = el("div", { className: "wo-diff-summary" },
          txt("p", `${sum.files.length} tệp · +${sum.added} / −${sum.removed}`, "note"),
          ...(sum.files.length
            ? [el("ul", { className: "wo-diff-files" }, ...sum.files.map((file) => el("li", {}, txt("code", file))))]
            : []),
          el("details", { className: "wo-diff-full" },
            txt("summary", "Xem toàn bộ phần sửa"),
            renderDiffPre(wo.diff)));
      } else {
        diffSection = txt("p", wo.diff === "" ? "Không có thay đổi." : "Chưa có phần sửa để hiển thị.", "note");
      }
    } else {
      diffSection = renderDiffPre(wo.diff);
    }
    const cleanupPending = Boolean(wo.distro_cleanup_pending);
    const actionDisabled = cleanupPending || Boolean(wo.active_role);
    const actions = el("div", { className: "toolbar" });
    if (isPane) {
      paneDetailWo = wo;
      paneActionBar = actions;
    } else {
      detailWo = wo;
      actionBar = actions;
    }
    const invalidateFor = (id) => {
      if (isPane || paneWoId === id || paneDetailWo?.wo_id === id) {
        paneDetailRefreshNeeded.add(id);
        paneDetailRequest++;
        abortPanePending();
        paneDetailKey = "";
        paneRenderedDetailKey = "";
        paneLastDiffError = null;
        paneLoadedDiff = null;
      }
      if (!isPane || selected === id || detailWo?.wo_id === id) {
        detailRefreshNeeded.add(id);
        detailKey = "";
        renderedDetailKey = "";
        lastDiffError = null;
        loadedDiff = null;
      }
    };
    const paneActionOkText = (name, path, item) => {
      if (path === "merge") return `Đã merge ${item.wo_id}.`;
      if (path === "return") return `Đã trả lại ${item.wo_id}.`;
      if (path === "discard") return `Đã bỏ ${item.wo_id}.`;
      if (path === "recover") return `Đã gửi thu hồi ${item.wo_id}.`;
      if (path === "after") return `Đã cập nhật xếp hàng ${item.wo_id}.`;
      if (path === "run") return `Đã gửi lệnh ${name.toLowerCase()} cho ${item.wo_id}.`;
      return `${name} thành công (${item.wo_id}).`;
    };
    let primaryRetryLabel = "";
    const act = (name, path, ask, className) => {
      if (!primaryRetryLabel && (path === "run" || path === "recover")) primaryRetryLabel = name;
      const button = btn(name, () => run(async () => {
        const activeId = isPane ? paneWoId : selected;
        if (woActionBusy(wo, path, mode) || activeId !== wo.wo_id) return;
        const starts = path === "run" || path === "recover";
        const lockId = startWoLock(wo.wo_id, true);
        let actionDone = false;
        try {
          const body = await ask();
          if (!body) return;
          if (starts) { woRunPending.add(wo.wo_id); syncActionBar(); }
          const reply = await postWo(wo, path, body);
          actionDone = true;
          // C120-10: phát toast kết quả ngay khi POST trả về, rồi chặn toast trạng thái trùng ở nhịp tải lại.
          if (isPane) {
            if (reply?.already_handled && reply?.message) {
              toasts?.info?.(reply.message);
            } else {
              toasts?.ok?.(paneActionOkText(name, path, wo));
              if (path === "merge") toasts?.suppressWoStatus?.(wo.wo_id, "merged");
            }
          }
          markWoPosted(wo.wo_id, lockId);
          invalidateFor(wo.wo_id);
          try {
            await refreshAfterAction(wo.wo_id, mode);
          } catch (err) {
            if (woLocks.get(wo.wo_id)?.lockId === lockId) {
              showNotice("Chưa tải lại được chi tiết WO: " + errorText(translateWoError(err)), "refresh");
            }
            throw err;
          }
          if (reply?.already_handled && reply?.message) showNotice(reply.message);
        } catch (error) {
          if (error && typeof error === "object" && !error.v03ActionLabel) error.v03ActionLabel = name;
          if (!actionDone && (error?.already_handled || error?.blocked_reason === "needs_attest" || path === "merge")) {
            markWoPosted(wo.wo_id, lockId);
            invalidateFor(wo.wo_id);
            await refreshAfterAction(wo.wo_id, mode).catch((err) => {
              if (woLocks.get(wo.wo_id)?.lockId === lockId) {
                showNotice("Chưa tải lại được chi tiết WO: " + errorText(translateWoError(err)), "refresh");
              }
            });
          }
          if (isPane && !error?.asked) {
            const toastErr = actionDone
              ? `Chưa tải lại được chi tiết ${wo.wo_id}: ${errorText(translateWoError(error))}`
              : `${name} thất bại (${wo.wo_id}): ${formatV03Error(error, { actionLabel: name })?.text ?? errorText(error)}`;
            toasts?.error?.(toastErr);
          }
          if (!error.asked) throw error;
        } finally {
          woRunPending.delete(wo.wo_id);
          releaseWoLock(wo.wo_id, lockId);
        }
      }), className);
      button.dataset.woAction = path;
      button.disabled = woActionBusy(wo, path, mode);
      actions.append(button);
    };
    if (canMergeWo(wo)) act(wo.tier === "red" ? "Merge " + mergeHeadOf(wo) : "Merge", "merge", () => mergeBody(wo), "primary");
    if (wo.needs_reaudit) act("Rà lại", "run", () => ({ reaudit: true }), "primary");
    if (isReadyStatus(wo.status)) act("Trả lại", "return", () => askReturn(wo));
    // R24: chưa tới lượt thì không có nút chạy, chỉ có nút bớt chờ.
    const lost = wo.after_lost ?? [], waiting = wo.after_waiting ?? [];
    if (wo.needs_stage_recover) act("Thử thu hồi lại", "recover", () => ({}), "primary");
    else if (lost.length) act("Không chờ WO đã bỏ", "after", () => ({ after: wo.after.filter((id) => !lost.includes(id)) }), "primary");
    else if (waiting.length) act("Bỏ xếp hàng", "after", () => confirm("Không chờ " + waiting.join(", ") + " nữa? Sau đó bạn bấm Chạy WO lúc nào cũng được.") ? { after: [] } : null);
    else if (wo.status === "needs_owner" && wo.reason === "return_unfinished") {
      act("Kiểm lại rồi chạy", "run", () => ({}), "primary");
      if (wo.unfinished) act("Bỏ phần dở và chạy", "run",
        () => confirm("Xóa hẳn phần chưa commit trong thư mục làm việc của " + wo.wo_id + " rồi chạy? Không lấy lại được.") ? { drop: wo.unfinished } : null, "danger");
    }
    else if (["draft", "needs_owner", "empty"].includes(wo.status) && !wo.rerun_blocked && !wo.pending_stage_recover) {
      if (wo.status === "needs_owner" && (wo.reason === "auditor_open_limit" || wo.audit_limit_kept === true) && wo.resume) {
        act("Rà lại", "run", () => ({ reaudit: true }), "primary");
      } else act(wo.reason === "reaudit_base_moved" ? "Chạy lại" : "Chạy WO", "run", () => ({}), "primary");
    }
    // V16-d D8, D-186: gửi đúng ý định; máy chủ kiểm lại, hết điểm chạy tiếp thì từ chối chứ không dựng lại từ đầu.
    else if (canRetryWo(wo)) {
      const resume = wo.status === "wait" && Boolean(wo.resume);
      const reauditWait = wo.stop_cause === "audit_evidence_missing" || wo.reason === "audit_evidence_missing";
      act(reauditWait ? "Rà lại" : (resume ? "Chạy tiếp từ bước rà" : "Chạy lại WO"), "run", () => resume ? { resume } : {}, "primary");
    }
    const makeStop = () => {
      const stop = btn("Dừng", () => run(async () => {
        if (woStopPending.has(wo.wo_id) || !confirm("Dừng " + wo.wo_id + "? Nếu dự án có giấy ủy quyền đang hiệu lực thì giấy cũng dừng.")) return;
        woStopPending.add(wo.wo_id);
        syncActionBar();
        try {
          await postWo(wo, "stop", {});
          toasts?.ok?.(`Đã dừng ${wo.wo_id}.`);
          invalidateFor(wo.wo_id);
          await refreshAfterAction(wo.wo_id, mode);
        } catch (error) {
          if (isPane && !error?.asked) toasts?.error?.(`Dừng thất bại (${wo.wo_id}): ${errorText(error)}`);
          if (!error.asked) throw error;
        } finally {
          woStopPending.delete(wo.wo_id);
          syncActionBar();
        }
      }), "danger");
      stop.dataset.woAction = "stop";
      return stop;
    };
    if (!["merged", "discarded"].includes(wo.status)) {
      actions.stopFor = { wo, make: makeStop };
      syncStop(actions);
    }
    if (!["running", "discarded", "merged"].includes(wo.status)) act("Bỏ WO", "discard",
      () => confirm("Bỏ WO " + wo.wo_id + "?") ? {} : null, "danger");
    const backlogBox = (wo.status === "ready_backlog" || wo.backlog_items?.length)
      ? [el("div", { className: "warn-box wo-backlog-box" },
        txt("p", `WO ${backlogTag(wo)} (Trưởng dự án chốt để sau, chưa rà đạt; chỉ bạn bấm Merge).`),
        ...(wo.pl_triage?.summary ? [txt("p", "Tóm tắt Trưởng dự án: " + wo.pl_triage.summary, "note")] : []),
        ...(Array.isArray(wo.backlog_items) && wo.backlog_items.length
          ? [el("ul", {}, ...wo.backlog_items.map((item) => txt("li",
            `[${item.severity}] (${(item.criteria ?? []).join(",")}) ${item.location ? item.location + " — " : ""}${item.summary}`
            + (item.reason ? ` · Lý do: ${item.reason}` : ""))))]
          : []))]
      : [];
    const mergeDiffNote = canMergeWo(wo) && mergeDiffMissing(wo, mode)
      ? [txt("p", NO_POLL_DIFF_ERRORS.has(diffError) || wo.distro_cleanup_pending
        ? "Chưa tải được diff của bản này nên tạm khóa Merge."
        : "Chưa tải được diff của bản này nên tạm khóa Merge; tự thử tải lại.", "note")]
      : [];
    const quotaBox = el("div", { className: "warn-box quota-role-warn" });
    quotaBox.setAttribute("role", "status");
    const paneErrorBox = isPane ? el("div", { className: "error", hidden: true }) : null;
    if (paneErrorBox) paneErrorBox.setAttribute?.("role", "alert");
    if (isPane) {
      paneDetailQuotaBox = quotaBox;
      paneDetailErrorBox = paneErrorBox;
    } else detailQuotaBox = quotaBox;
    target.replaceChildren(...(paneErrorBox ? [paneErrorBox] : []), txt("h2", wo.wo_id + " · " + wo.title),
      txt("p", statusLine),
      txt("p", wo.project + " · " + (wo.distro ?? "Chưa có máy"), "note"),
      ...(hasRoleDetails || wo.roles?.coder || wo.roles?.auditor ? [txt("p", "Người viết: " + woCardSeat(wo, "coder") + " · Người rà: " + woCardSeat(wo, "auditor"), "note")] : []),
      quotaBox,
      ...backlogBox,
      ...(wo.needs_reaudit ? [el("div", { className: "warn-box wo-reaudit-box" },
        txt("p", wo.reaudit_message
          || "Chưa đủ bằng chứng người rà độc lập khác hãng đã viết bản mã này nên chưa merge được. Hãy bấm Rà lại để kiểm tra lại bản hiện tại."))] : []),
      ...(wo.needs_stage_recover ? [el("div", { className: "warn-box wo-recover-box" },
        txt("p", "Cần thu hồi lại: lượt viết đã xong nhưng chưa chép xong phần mã về thư mục làm việc. "
          + "Bấm Thử thu hồi lại để tiếp tục mà không mất phần đã làm."))] : []),
      ...(cleanupPending ? [el("div", { className: "warn-box wo-cleanup-warn" }, txt("p", woCleanupMessage(wo.distro)))] : []),
      ...(wo.status === "wait" && canRetryWo(wo) && !cleanupPending ? [txt("p", woWaitText(wo), "note")] : []),
      ...(lost.length ? [txt("p", "WO phải chờ đã bị bỏ: " + lost.join(", ") + ".", "note")] : []),
      ...(waiting.length ? [txt("p", "Chờ merge trước: " + waiting.join(", ") + ".", "note")] : []),
      ...(() => {
        if (!wo.reason_text && !wo.reason) return [];
        const rawReason = String(wo.reason_text || wo.reason);
        if (isV03Text(rawReason)) {
          const box = el("div", { className: "wo-excluded note" });
          renderRichError(el, box, {
            text: "Lý do: " + v03UserMessage(primaryRetryLabel),
            technical: rawReason,
          });
          return [box];
        }
        if (wo.reason_text && !TECH_TOKEN_RE.test(wo.reason_text) && VI_DIACRITIC_RE.test(wo.reason_text)) {
          return [txt("p", "Lý do " + wo.reason_text, "note")];
        }
        const mapped = WO_REASON_VI.get(wo.reason) ?? WO_REASON_VI.get(rawReason);
        if (mapped) return [txt("p", "Lý do: " + mapped, "note")];
        return [el("div", { className: "wo-excluded note" },
          txt("p", "Lý do: " + UNKNOWN_WO_REASON_TEXT, "note"),
          el("details", { className: "wo-excluded-detail" },
            el("summary", { textContent: "Chi tiết kỹ thuật" }),
            txt("code", rawReason, "raw")))];
      })(),
      ...(["needs_owner", "blocked"].includes(wo.status) && wo.violations?.length ? [el("div", { className: "warn-box wo-violations" },
        txt("p", "AO không nhận bản này vì có thay đổi ngoài phần được phép:"),
        el("ul", {}, ...wo.violations.slice(0, 20).map(({ path, reason }) => txt("li", path + ": " + (VIOLATIONS.get(reason) ?? "ngoài phạm vi được sửa")))),
        ...(wo.violations.length > 20 ? [txt("p", "và " + (wo.violations.length - 20) + " chỗ khác.")] : []))] : []),
      ...(Array.isArray(wo.notices) ? wo.notices.map((line) => txt("p", line, "note")) : []),
      ...(() => {
        const providers = [...new Set([
          ...Object.keys(wo.excluded_providers ?? {}),
          ...Object.keys(wo.excluded_provider_codes ?? {}),
        ])];
        return providers.map((provider) => {
          const acctId = wo.stop_account?.provider === provider ? (wo.stop_account.account_id ?? "") : "";
          const info = excludedProviderDisplay(provider, {
            codes: wo.excluded_provider_codes?.[provider],
            raw: wo.excluded_providers?.[provider],
            accountId: acctId,
            actionLabel: primaryRetryLabel,
          });
          const head = el("div", { className: "wo-excluded-head" },
            txt("span", info.line, "wo-excluded-text"),
            ...(info.action ? [el("button", {
              type: "button",
              className: "small quota-attest-btn",
              textContent: info.action.label,
              onclick: () => openQuotaAction(info.action, wo.distro ?? ""),
            })] : []));
          const detailNode = info.showTechnical && info.technical
            ? [el("details", { className: "wo-excluded-detail" },
              el("summary", { textContent: "Chi tiết kỹ thuật" }),
              txt("p", info.technical, "raw"))]
            : [];
          return el("div", { className: "wo-excluded note" }, head, ...detailNode);
        });
      })(),
      ...(() => {
        if (!wo.checkout_recovery) return [];
        const knownRec = CHECKOUT_RECOVERY.get(wo.checkout_recovery);
        if (knownRec) return [txt("p", "Phục hồi: " + knownRec, "note")];
        return [el("div", { className: "wo-excluded note" },
          txt("p", "Phục hồi: " + UNKNOWN_CHECKOUT_RECOVERY_TEXT, "note"),
          el("details", { className: "wo-excluded-detail" },
            el("summary", { textContent: "Chi tiết kỹ thuật" }),
            txt("code", String(wo.checkout_recovery), "raw")))];
      })(),
      ...kindPicker(wo, actionDisabled, mode),
      txt("p", wo.task, "wo-task"),
      ...(wo.returns?.length ? [txt("h3", "Góp ý của bạn"), el("ol", {}, ...wo.returns.map(({ note }) => txt("li", note, "wo-task")))] : []),
      txt("h3", "Kết luận người rà"),
      ...(prevAuditNote ? [txt("p", prevAuditNote, "note wo-prev-audit")] : []),
      txt("pre", wo.audit_conclusion || (allTurns.some((turn) => turn.role === "auditor") ? "Lượt rà không ghi kết luận." : "Chưa có lượt rà soát."), "raw"),
      ...turnsNodes,
      ...testSummaryNodes,
      txt("h3", "Phần sửa"), diffSection, ...mergeDiffNote, actions);
    if (!isPane) target.hidden = false;
    paintWoQuotaWarn();
    return { actions, quotaBox };
  }

  function renderDetail(wo, diffError = null) {
    return buildWoDetail(wo, $("#dash-wo-detail"), { diffError, mode: "page" });
  }

  function fillMachines(field, distros) {
    field.replaceChildren(option("", "Chọn máy"), ...distros.map((d) =>
      option(d.name, d.company ? d.company + " · " + d.name : d.name)));
    field.value = distros.some((d) => d.name === machine) ? machine : (distros.length === 1 ? distros[0].name : "");
  }

  async function newProject() {
    const dialog = $("#dash-project-dialog");
    if (!dialog || dialog.open) return;
    if (projectDialogLoading || projectDialogSubmitting) {
      reportResult(BUSY_DIALOG_TEXT);
      return;
    }
    const openSeq = ++projectDialogSeq;
    projectDialogLoading = true;
    let distros;
    try {
      ({ distros } = await api("GET", "/api/wsl/distros"));
    } finally {
      projectDialogLoading = false;
    }
    if (openSeq !== projectDialogSeq || stopped || dialog.open || projectDialogSubmitting) return;
    const form = $("#dash-project-form");
    const error = $("#dash-project-error");
    const submit = $("#dash-project-submit");
    const cancel = $("#dash-project-cancel");
    form.reset();
    fillMachines(form.elements.distro, distros);
    error.textContent = distros.length ? "" : "Thêm máy ở mục Máy công ty trước.";
    submit.disabled = !distros.length;
    cancel.disabled = false;
    cancel.onclick = () => {
      if (openSeq !== projectDialogSeq || projectDialogSubmitting) return;
      projectDialogSeq++;
      dialog.close();
    };
    dialog.oncancel = (event) => { if (projectDialogSubmitting) event.preventDefault(); };
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (openSeq !== projectDialogSeq || projectDialogSubmitting || submit.disabled) return;
      projectDialogSubmitting = true;
      submit.disabled = cancel.disabled = true;
      error.textContent = "";
      const dialogOpen = () => openSeq === projectDialogSeq && !stopped && dialog.open;
      let created = null;
      let closedBeforeDone = false;
      try {
        created = await api("POST", "/api/projects", Object.fromEntries(new FormData(form)));
        if (dialogOpen()) {
          projectDialogSeq++;
          dialog.close();
        } else {
          closedBeforeDone = true;
          if (openSeq === projectDialogSeq) projectDialogSeq++;
        }
      } catch (err) {
        const open = dialogOpen();
        if (!open && openSeq === projectDialogSeq) projectDialogSeq++;
        reportResult(projectErrorText(err), { dialogOpen: open, target: error });
      } finally {
        projectDialogSubmitting = false;
        if (dialogOpen()) {
          submit.disabled = cancel.disabled = false;
        }
      }
      if (created && !stopped) {
        if (closedBeforeDone) {
          reportResult("Đã thêm dự án " + created.name + ".");
          await refreshProjects().catch(() => {});
        } else {
          pickProject(created.name, created.distro);
        }
      }
    };
    dialog.showModal();
  }

  // V1.20.2 PL-1: xác định dự án đang mở (dự án đang lọc, dự án duy nhất tự mở trong chat, hoặc dự án của WO đang mở).
  function resolveNewWoDefault(projects) {
    const list = Array.isArray(projects) ? projects : projectsList;
    if (project) {
      const matched = list.find((entry) => entry.name === project && (!machine || entry.distro === machine))
        ?? list.find((entry) => entry.name === project);
      return { project, distro: machine || matched?.distro || "" };
    }
    const scoped = list.filter((entry) => !machine || entry.distro === machine);
    if (scoped.length === 1) {
      return { project: scoped[0].name, distro: scoped[0].distro || machine || "" };
    }
    const openWo = (paneShown() && paneDetailWo)
      || (activeView === "wo" && detailWo)
      || (selected ? wosList.find((item) => item.wo_id === selected) : null)
      || (paneWoId ? wosList.find((item) => item.wo_id === paneWoId) : null);
    if (openWo?.project) {
      const matched = list.find((entry) => entry.name === openWo.project && (!openWo.distro || entry.distro === openWo.distro))
        ?? list.find((entry) => entry.name === openWo.project);
      return { project: openWo.project, distro: openWo.distro || matched?.distro || machine || "" };
    }
    return { project: "", distro: machine || "" };
  }

  async function newWork() {
    const dialog = $("#dash-new-dialog");
    if (!dialog || dialog.open) return;
    if (newWoDialogLoading || newWoDialogSubmitting) {
      reportResult(BUSY_DIALOG_TEXT);
      return;
    }
    const openSeq = ++newWoDialogSeq;
    newWoDialogLoading = true;
    let projects, distros;
    try {
      [{ projects }, { distros }] = await Promise.all([api("GET", "/api/projects"), api("GET", "/api/wsl/distros")]);
    } finally {
      newWoDialogLoading = false;
    }
    if (openSeq !== newWoDialogSeq || stopped || dialog.open || newWoDialogSubmitting) return;
    const form = $("#dash-new-form");
    const { elements } = form;
    const def = resolveNewWoDefault(projects);
    elements.project.value = def.project;
    $("#dash-project-options").replaceChildren(...projects.map(({ name }) => name).sort().map((name) => option(name)));
    fillMachines(elements.distro, distros);
    if (def.distro && distros.some(({ name }) => name === def.distro)) elements.distro.value = def.distro;
    elements.project.onchange = () => {
      if (openSeq !== newWoDialogSeq) return;
      const entry = projects.find(({ name }) => name === elements.project.value);
      if (entry && distros.some(({ name }) => name === entry.distro)) elements.distro.value = entry.distro;
      paintNewWoQuotaWarn();
    };
    elements.project.oninput = () => { if (openSeq === newWoDialogSeq) paintNewWoQuotaWarn(); };
    elements.distro.onchange = () => { if (openSeq === newWoDialogSeq) paintNewWoQuotaWarn(); };
    renderRichError(el, $("#dash-create-error"), distros.length ? "" : "Thêm máy ở mục Máy công ty trước khi giao WO.");
    let created = null;
    const submit = $("#dash-create-submit");
    const cancel = $("#dash-create-cancel");
    const fields = $("#dash-new-fields");
    fields.disabled = false;
    submit.disabled = !distros.length;
    cancel.disabled = false;
    submit.textContent = "Giao và chạy";
    cancel.onclick = () => {
      if (openSeq !== newWoDialogSeq || newWoDialogSubmitting) return;
      if (created) form.reset();
      newWoDialogSeq++;
      dialog.close();
    };
    dialog.oncancel = (event) => { if (newWoDialogSubmitting) event.preventDefault(); };
    dialog.onclose = () => {
      if (openSeq === newWoDialogSeq && created && !newWoDialogSubmitting) form.reset();
    };
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (openSeq !== newWoDialogSeq || newWoDialogSubmitting || submit.disabled) return;
      newWoDialogSubmitting = true;
      submit.disabled = cancel.disabled = true;
      const errorBox = $("#dash-create-error");
      renderRichError(el, errorBox, "");
      const dialogOpen = () => openSeq === newWoDialogSeq && !stopped && dialog.open;
      let ran = false;
      let needWorkRefresh = false;
      try {
        if (!created) {
          const spec = Object.fromEntries(new FormData(form));
          spec.allow = spec.allow.split(/\r?\n/).map((glob) => glob.trim()).filter(Boolean);
          created = await api("POST", "/api/wo", spec);
          if (dialogOpen()) {
            fields.disabled = true;
          } else {
            if (!stopped) form.reset();
            if (openSeq === newWoDialogSeq) newWoDialogSeq++;
            reportResult("Đã tạo " + created.wo_id + ", chưa chạy.");
            needWorkRefresh = true;
          }
        }
        if (!needWorkRefresh) {
          await api("POST", woPath(created.wo_id) + "/run", {});
          if (dialogOpen()) {
            ran = true;
            setProject(created.project, created.distro, created.wo_id);
            newWoDialogSeq++;
            dialog.close();
            form.reset();
          } else {
            if (!stopped) form.reset();
            if (openSeq === newWoDialogSeq) newWoDialogSeq++;
            reportResult("Đã tạo " + created.wo_id + " và đang chạy.");
            needWorkRefresh = true;
          }
        }
      } catch (error) {
        const prefix = created ? "Đã tạo " + created.wo_id + ". " : "";
        const actionLabel = dialogOpen()
          ? (created ? "Thử chạy lại" : (submit?.textContent || "Giao và chạy"))
          : "";
        const msg = formatV03Error(error, { prefix, actionLabel }) ?? (prefix + errorText(translateWoError(error)));
        if (!dialogOpen()) {
          if (created) {
            if (!stopped) form.reset();
            needWorkRefresh = true;
          }
          if (openSeq === newWoDialogSeq) newWoDialogSeq++;
          reportResult(msg);
        } else {
          reportResult(msg, { dialogOpen: true, target: errorBox });
          if (created) submit.textContent = "Thử chạy lại";
          if (created && parseError(error).code === "WO_GIT_TRUST" && $("#dash-git-trust-dialog")) {
            let trustFailed = false;
            await openGitTrust(created.distro, created.project).catch((err) => {
              trustFailed = true;
              reportResult("Đã tạo " + created.wo_id + ". " + (woErrorText(err) ?? err.message), {
                dialogOpen: dialogOpen(), target: errorBox,
              });
            });
            if (!dialogOpen()) {
              if (!stopped) form.reset();
              if (openSeq === newWoDialogSeq) newWoDialogSeq++;
              if (!trustFailed) reportResult(msg);
              needWorkRefresh = true;
            }
          }
        }
      } finally {
        newWoDialogSubmitting = false;
        if (dialogOpen()) {
          submit.disabled = cancel.disabled = false;
        }
      }
      if (ran && !stopped) openWork();
      else if (needWorkRefresh && !stopped && activeView === "wo") await refreshWork().catch(() => {});
    };
    dialog.showModal();
    paintNewWoQuotaWarn();
  }

  // Luật của từng dự án có màn riêng: đây là nơi người dùng quyết định AO được tự làm tới đâu.
  async function renderLaws() {
    const seq = viewSeq, box = $("#dash-laws");
    if (!box) return;
    if (!projectsList.length) projectsList = (await api("GET", "/api/projects")).projects ?? [];
    if (stopped || seq !== viewSeq) return;
    if (!projectsList.length) { box.replaceChildren(txt("p", "Chưa có dự án nào. Thêm dự án ở khung trái rồi quay lại đây.", "note")); return; }
    const picked = projectsList.find((p) => p.name === project && (!machine || p.distro === machine)) ?? projectsList[0];
    const pick = select(projectsList.map((p) => [`${p.distro}/${p.name}`, `${p.name} (${p.distro})`]), `${picked.distro}/${picked.name}`, "Chọn dự án");
    const content = el("div");
    box.replaceChildren(el("div", { className: "toolbar" }, el("label", {}, "Dự án: ", pick)), content);
    const load = async () => {
      const target = projectsList.find((p) => `${p.distro}/${p.name}` === pick.value), key = pick.value;
      content.replaceChildren(txt("p", "Đang tải luật của dự án…", "note"));
      const view = await api("GET", "/api/policy/project?" + new URLSearchParams({ distro: target.distro, project: target.name })).catch(() => null);
      if (stopped || seq !== viewSeq || pick.value !== key) return;
      content.replaceChildren(view?.settings ? policyPanels.projectPanel(view, { distro: target.distro, project: target.name })
        : txt("p", "Không đọc được luật của dự án này. Kiểm máy của dự án, hoặc chọn dự án khác.", "warn"));
    };
    pick.onchange = () => void load();
    await load();
  }

  async function renderRoles() {
    const seq = viewSeq;
    const [{ roles, models = {}, effective_models: effModels = null }, { agents }] = await Promise.all([
      api("GET", "/api/dash/roles"), api("GET", "/api/dash/overview"),
    ]);
    if (stopped || seq !== viewSeq) return;
    const body = $("#dash-roles");
    const hasRoleModels = Boolean(effModels?.coder && effModels?.auditor) || agents.some((a) => Boolean(a.role_models));
    const roleModel = (provider, role) => {
      const fromEff = effModels?.[role]?.[provider]?.model;
      if (typeof fromEff === "string") return fromEff;
      const fromAgent = agents.find((a) => a.provider === provider && a.role_models)?.role_models?.[role];
      if (typeof fromAgent === "string") return fromAgent;
      if (provider === "google" && role === "auditor") return models?.google?.auditor_model ?? "";
      return models?.[provider]?.model ?? "";
    };
    const agyCoderModel = hasRoleModels ? roleModel("google", "coder") : "";
    const agyAuditorModel = hasRoleModels ? roleModel("google", "auditor") : "";
    const agyCoderV = hasRoleModels ? uiSeatVendors("google", agyCoderModel, { defaultGemini: true }) : [];
    const agyAuditorV = hasRoleModels ? uiSeatVendors("google", agyAuditorModel, { defaultGemini: true }) : [];
    const canDualAgy = hasRoleModels && agyCoderV.length === 1 && agyAuditorV.length === 1 && agyCoderV[0] !== agyAuditorV[0];
    // B1-18: bảng vai trò toàn cục luôn giữ đủ các hãng (không mất hãng chưa có bản ghi tài khoản và không nhân đôi theo tài khoản).
    const globalNames = { anthropic: "Claude", openai: "Codex", google: "Gemini" };
    const vendorOrder = [...new Set([...agents.map((a) => a.provider), "anthropic", "openai", "google"])]
      .filter((p) => Object.hasOwn(globalNames, p));
    const roleAgents = vendorOrder.map((provider) => {
      const group = agents.filter((a) => a.provider === provider);
      const root = group.find((a) => !a.account_id) ?? null;
      const busy = group.find((a) => a.state === "busy") ?? null;
      return {
        provider,
        name: hasRoleModels && provider === "google" ? "Antigravity (agy)" : (root?.name ?? globalNames[provider]),
        state: busy ? "busy" : "idle",
        role: busy?.role ?? root?.role ?? "idle",
      };
    });
    const fields = roleAgents.map((agent) => {
      const { provider } = agent;
      const bothActive = hasRoleModels && provider === "google" && roles.coder[0] === provider && roles.auditor[0] === provider;
      const original = bothActive ? "coder_auditor"
        : (["coder", "auditor", "backup"].find((role) => roles[role][0] === provider)
          ?? ["coder", "auditor", "backup"].find((role) => roles[role].includes(provider)) ?? "idle");
      const baseOpts = [...ROLE].slice(0, 4);
      const roleOpts = provider === "google" && (canDualAgy || bothActive)
        ? [baseOpts[0], baseOpts[1], ["coder_auditor", "Viết code và Rà soát"], baseOpts[2], baseOpts[3]]
        : baseOpts;
      const role = select(roleOpts, original, "Vai trò " + agent.name);
      const status = el("span", {}, pill(agent));
      status.dataset.agentProvider = provider;
      return { agent, original, role, status };
    });
    const save = btn("Lưu", () => run(async () => {
      save.disabled = true;
      for (const { role } of fields) role.disabled = true;
      message.textContent = "";
      const nextRoles = structuredClone(roles);
      const changes = fields.filter(({ original, role }) => role.value !== original);
      for (const { agent: { provider } } of changes) {
        for (const key of Object.keys(nextRoles)) nextRoles[key] = nextRoles[key].filter((id) => id !== provider);
      }
      for (const { agent: { provider }, role } of changes) {
        if (role.value === "coder_auditor") {
          nextRoles.coder.unshift(provider);
          nextRoles.auditor.unshift(provider);
        } else if (role.value !== "idle") {
          nextRoles[role.value].unshift(provider);
        }
      }
      try {
        await api("PUT", "/api/dash/roles", { roles: nextRoles });
        if (activeView === "agents" && save.isConnected) message.textContent = "Đã lưu.";
        toasts?.ok?.("Đã lưu vai trò agent.");
        Object.assign(roles, nextRoles);
        for (const field of fields) field.original = field.role.value;
      } catch (error) {
        const code = parseError(error).code;
        message.textContent = code === "DASH_SAME_VENDOR"
          ? (hasRoleModels || isClaudeViaAgy(models?.google?.model) || isClaudeViaAgy(models?.google?.auditor_model)
            ? SAME_VENDOR_FIX_MSG : "Người rà phải khác hãng người viết")
          : code === "DASH_VENDOR_UNKNOWN" ? VENDOR_UNKNOWN_FIX_MSG
            : code === "DASH_ROLES" ? "Chọn ít nhất một người viết và một người rà." : error.message;
        toasts?.error?.(message.textContent);
      } finally {
        for (const { role } of fields) role.disabled = false;
        save.disabled = false;
      }
    }), "primary");
    const message = el("span", { className: "note" });
    message.setAttribute("role", "status");
    const modelCell = (provider) => {
      if (provider === "google") {
        return el("div", { className: "role-models-cell" },
          txt("div", "Khi viết: " + seatWithModel("google", agyCoderModel), "note"),
          txt("div", "Khi rà: " + seatWithModel("google", agyAuditorModel), "note"));
      }
      const cm = roleModel(provider, "coder");
      const am = roleModel(provider, "auditor");
      return cm && am && cm !== am
        ? el("div", { className: "role-models-cell" },
          txt("div", "Khi viết: " + seatWithModel(provider, cm), "note"),
          txt("div", "Khi rà: " + seatWithModel(provider, am), "note"))
        : txt("span", cm || am ? seatWithModel(provider, cm || am) : "Theo chế độ", "note");
    };
    const headings = hasRoleModels
      ? ["Agent", "Vai trò", "Model theo vai", "Hãng · hạn mức", "Trạng thái"]
      : ["Agent", "Vai trò", "Hãng · hạn mức", "Trạng thái"];
    const rows = fields.map(({ agent, role, status }) => (hasRoleModels
      ? [agent.name, role, modelCell(agent.provider), (VENDOR.get(agent.provider) ?? agent.provider) + " · " + quotaLabel(agent), status]
      : [agent.name, role, (VENDOR.get(agent.provider) ?? agent.provider) + " · " + quotaLabel(agent), status]));
    body.replaceChildren(table(headings, rows), el("div", { className: "toolbar" }, save, message));
    void renderProjectAccounts(seq);
  }

  // A20-e: chọn tài khoản cho từng vai theo dự án (ghi rõ hãng và email đã che; chặn Google ở vai Trưởng dự án).
  const PROJ_ROLE_ERR = {
    DASH_PL_PROVIDER: "Trưởng dự án chỉ hỗ trợ Claude hoặc ChatGPT (không chọn Gemini).",
    DASH_SAME_VENDOR: "Người viết và người rà đang trùng hãng. Hãy chọn hai ghế thuộc hai hãng khác nhau hoặc đổi model của Antigravity ở mục Model và chế độ.",
    DASH_VENDOR_UNKNOWN: VENDOR_UNKNOWN_FIX_MSG,
    DASH_E2_NO_CLAUDE: "Luật của dự án đang cấm hãng này ở vai rà. Hãy chọn hãng khác, hoặc đổi ở Cài đặt, Luật của dự án.",
    DASH_SAME_VENDOR_CHAIN: "Không gán hai tài khoản cùng hãng trong cùng dự án.",
    DASH_ACCOUNT_NOT_FOUND: "Tài khoản không còn tồn tại; tải lại trang.",
    DASH_ACCOUNT_DISTRO: "Tài khoản phải thuộc đúng máy công ty của dự án.",
    DASH_API_FORBIDDEN: "Dự án này bị khóa không dùng ghế rà bằng API.",
    DASH_API_DATA_CLASS: "Mức dữ liệu của dự án không cho phép bật ghế rà bằng API.",
  };
  async function renderProjectAccounts(seq) {
    const box = $("#dash-project-accounts");
    if (!box) return;
    if (!projectsList.length) {
      const res = await api("GET", "/api/projects").catch(() => null);
      if (Array.isArray(res?.projects) && res.projects.length) projectsList = res.projects;
    }
    if (stopped || seq !== viewSeq) return;
    if (!projectsList.length) { box.hidden = true; box.replaceChildren(); return; }
    let picked = projectsList.find((p) => p.name === project && (!machine || p.distro === machine)) ?? projectsList[0];
    const projSel = select(projectsList.map((p) => [`${p.distro}/${p.name}`, `${p.name} (${p.distro})`]), `${picked.distro}/${picked.name}`, "Chọn dự án");
    const content = el("div");
    box.hidden = false;
    box.replaceChildren(txt("h2", "Vai trò của dự án"), el("div", { className: "toolbar" }, el("label", {}, "Dự án: ", projSel)), content);
    const load = async (target) => {
      content.replaceChildren(txt("p", "Đang tải tài khoản của dự án…", "note"));
      const q = `distro=${encodeURIComponent(target.distro)}&project=${encodeURIComponent(target.name)}`;
      const [pa, accRes, legRes, apiRes, apiWriteRes] = await Promise.all([
        api("GET", "/api/dash/project-accounts?" + q).catch(() => null),
        api("GET", `/api/accounts?distro=${encodeURIComponent(target.distro)}`).catch(() => ({ accounts: [] })),
        api("GET", `/api/wsl/distros/${encodeURIComponent(target.distro)}/accounts`).catch(() => ({ accounts: [] })),
        api("GET", "/api/dash/project-api?" + q).catch(() => null),
        api("GET", "/api/dash/project-api-write?" + q).catch(() => null),
      ]);
      if (stopped || seq !== viewSeq || !content.isConnected || `${target.distro}/${target.name}` !== projSel.value) return;
      if (!pa) {
        // Vẫn giữ ô chọn dự án, để một dự án không đọc được không che mất cài đặt của các dự án khác.
        content.replaceChildren(txt("p", "Không đọc được cài đặt của dự án này. Kiểm máy của dự án, hoặc chọn dự án khác.", "warn"));
        return;
      }
      const legProbe = new Map((legRes?.accounts ?? []).map((x) => [x.provider, x]));
      const accountEmailText = (acct, probe = null) => {
        if (acct?.masked_email) return acct.masked_email;
        if (probe?.account) return probe.account;
        if (acct?.auth_state === "logged_out" || probe?.state === "out") return "chưa đăng nhập";
        if (acct?.auth_state === "reauth_pending") return "cần đăng nhập lại";
        if (acct?.auth_state === "logged_in" || probe?.state === "in") return "hãng không báo email";
        return "chưa kiểm trạng thái đăng nhập";
      };
      const stored = Array.isArray(accRes?.accounts) ? accRes.accounts : [];
      const cur = pa.accounts ?? { pl: null, coder: [], auditor: [], backup: [] };
      const items = [];
      for (const prov of ["anthropic", "openai", "google"]) {
        const leg = stored.find((a) => a.origin === "legacy_seat" && a.provider === prov);
        const email = accountEmailText(leg, legProbe.get(prov) ?? null);
        items.push({ id: leg ? leg.account_id : `legacy:${prov}`, provider: prov, label: `${leg?.label || "Tài khoản gốc"} · ${VENDOR.get(prov) ?? prov} · ${email}` });
      }
      for (const a of stored.filter((x) => x.origin !== "legacy_seat")) {
        items.push({ id: a.account_id, provider: a.provider, label: `${a.label} · ${VENDOR.get(a.provider) ?? a.provider} · ${accountEmailText(a)}` });
      }
      const roleSelect = (roleKey, title, value) => {
        const allowed = roleKey === "pl" ? ["anthropic", "openai"] : ["anthropic", "openai", "google"];
        const opts = [["", "Theo mặc định hãng"], ...items.filter((x) => allowed.includes(x.provider)).map((x) => [x.id, x.label])];
        return { roleKey, title, field: select(opts, value || "", title) };
      };
      const roleRows = [
        roleSelect("pl", "Trưởng dự án", cur.pl ?? ""),
        roleSelect("coder", "Người viết", cur.coder?.[0] ?? ""),
        roleSelect("auditor", "Người rà", cur.auditor?.[0] ?? ""),
        roleSelect("backup", "Dự phòng", cur.backup?.[0] ?? ""),
      ];
      const msg = txt("span", "", "note");
      msg.setAttribute("role", "status");
      const saveBtn = btn("Lưu vai trò dự án", () => run(async () => {
        saveBtn.disabled = true; msg.textContent = "";
        try {
          const resolveId = async (val) => {
            if (!val) return null;
            if (!val.startsWith("legacy:")) return val;
            const created = await api("POST", "/api/accounts", { distro: target.distro, provider: val.slice(7), origin: "legacy_seat" });
            if (created.account?.auth_state === "unverified") {
              await api("POST", `/api/accounts/${encodeURIComponent(created.account.account_id)}/status`, {}).catch(() => null);
            }
            return created.account.account_id;
          };
          const pl = await resolveId(roleRows[0].field.value);
          const coder = await resolveId(roleRows[1].field.value);
          const auditor = await resolveId(roleRows[2].field.value);
          const backup = await resolveId(roleRows[3].field.value);
          await api("PUT", "/api/dash/project-accounts", {
            distro: target.distro, project: target.name, pl,
            coder: coder ? [coder] : [], auditor: auditor ? [auditor] : [], backup: backup ? [backup] : [],
          });
          msg.textContent = "Đã lưu.";
          toasts?.ok?.("Đã lưu vai trò dự án.");
        } catch (err) {
          msg.textContent = PROJ_ROLE_ERR[parseError(err).code] ?? err.message;
          toasts?.error?.(msg.textContent);
        } finally { saveBtn.disabled = false; }
      }), "primary");
      const nodes = [
        el("div", { className: "proj-roles-grid" }, ...roleRows.map(({ title, field }) => el("label", {}, title, field))),
        el("div", { className: "toolbar" }, saveBtn, msg),
      ];
      const mkChk = (label, checked, disabled = false) => {
        const c = el("input", { type: "checkbox", checked, disabled });
        return { c, wrap: el("label", { className: "api-chk" }, c, " " + label) };
      };
      if (apiRes) {
        let savedApi = apiRes.api ?? { routes: { openai: false, anthropic: false }, prefer_api: true, allow_hard_design: false };
        const locked = Boolean(apiRes.no_api || (apiRes.data_class && !["PUBLIC", "INTERNAL_SANITIZED", "BUSINESS_CONFIDENTIAL"].includes(apiRes.data_class)));
        const oai = mkChk("Bật rà bằng OpenAI API", Boolean(savedApi.routes?.openai), locked);
        const ant = mkChk("Bật rà bằng Claude API", Boolean(savedApi.routes?.anthropic), locked);
        const pref = mkChk("Dùng hạn mức API trước", savedApi.prefer_api !== false, locked);
        const hard = mkChk("Cả việc khó / kiến trúc", Boolean(savedApi.allow_hard_design), locked);
        const apiMsg = txt("span", "", "note");
        apiMsg.setAttribute("role", "status");
        const saveApi = btn("Lưu tuyến API", () => run(async () => {
          saveApi.disabled = true; apiMsg.textContent = "";
          try {
            // D21-02: chỉ gửi đúng các trường UI đổi để không ghi đè danh sách tệp/model/chính sách theo hãng.
            const patch = { distro: target.distro, project: target.name };
            const prevRoutes = { openai: Boolean(savedApi?.routes?.openai), anthropic: Boolean(savedApi?.routes?.anthropic) };
            const nextRoutes = {};
            if (oai.c.checked !== prevRoutes.openai) nextRoutes.openai = oai.c.checked;
            if (ant.c.checked !== prevRoutes.anthropic) nextRoutes.anthropic = ant.c.checked;
            if (Object.keys(nextRoutes).length) patch.routes = nextRoutes;
            if (pref.c.checked !== (savedApi?.prefer_api !== false)) patch.prefer_api = pref.c.checked;
            if (hard.c.checked !== Boolean(savedApi?.allow_hard_design)) patch.allow_hard_design = hard.c.checked;
            const res = await api("PUT", "/api/dash/project-api", patch);
            savedApi = res?.api ?? { routes: { openai: false, anthropic: false }, prefer_api: true, allow_hard_design: false };
            apiMsg.textContent = "Đã lưu.";
            toasts?.ok?.("Đã lưu tuyến API.");
          } catch (err) {
            apiMsg.textContent = PROJ_ROLE_ERR[parseError(err).code] ?? err.message;
            toasts?.error?.(apiMsg.textContent);
          } finally { saveApi.disabled = false; }
        }), "");
        saveApi.disabled = locked;
        nodes.push(
          txt("h3", "Tuyến rà bằng API cho dự án này"),
          ...(locked ? [txt("p", "Dự án này chỉ dùng ghế trong máy công ty (không cho phép gửi dữ liệu ra API).", "warn")] : []),
          el("div", { className: "checks" }, oai.wrap, ant.wrap, pref.wrap, hard.wrap),
          el("div", { className: "toolbar" }, saveApi, apiMsg),
        );
      }
      if (apiWriteRes?.a28 === true) {
        let saved = apiWriteRes.api ?? apiWriteRes.defaults;
        const lockReason = apiWriteRes.no_api
          ? "Dự án này không cho phép gửi dữ liệu ra API."
          : !["PUBLIC", "INTERNAL_SANITIZED", "BUSINESS_CONFIDENTIAL"].includes(apiWriteRes.data_class)
            ? "Chưa xác nhận mức dữ liệu của dự án cho phép gửi mã qua API."
            : "";
        const locked = Boolean(lockReason);
        const openai = mkChk("Cho OpenAI API viết code", saved.writers.openai, locked);
        const anthropic = mkChk("Cho Claude API viết code", saved.writers.anthropic, locked);
        const first = mkChk("Viết bằng credit API trước", saved.first, locked);
        const relaxed = mkChk("Cho gửi tệp có nhắc tên tệp nhạy cảm", saved.path_filter === "relaxed", locked);
        first.c.setAttribute("aria-describedby", "api-write-first-note");
        relaxed.c.setAttribute("aria-describedby", "api-write-path-note");
        const cap = el("input", { type: "number", min: "0.1", max: "20", step: "0.01", required: true,
          value: String(saved.turn_cap_usd), disabled: locked });
        const capError = "Nhập từ 0,10 đến 20 US$ và dùng tối đa hai chữ số thập phân.";
        const writeMsg = txt("span", "", "note");
        writeMsg.setAttribute("role", "status");
        const saveWrite = btn("Lưu cài đặt viết code bằng API", () => run(async () => {
          if (!cap.validity.valid) {
            writeMsg.textContent = capError;
            cap.focus();
            return;
          }
          const controls = [saveWrite, openai.c, anthropic.c, first.c, relaxed.c, cap];
          for (const c of controls) c.disabled = true;
          writeMsg.textContent = "";
          try {
            const patch = { distro: target.distro, project: target.name };
            const writers = {};
            if (openai.c.checked !== saved.writers.openai) writers.openai = openai.c.checked;
            if (anthropic.c.checked !== saved.writers.anthropic) writers.anthropic = anthropic.c.checked;
            if (Object.keys(writers).length) patch.writers = writers;
            if (first.c.checked !== saved.first) patch.first = first.c.checked;
            if (cap.valueAsNumber !== saved.turn_cap_usd) patch.turn_cap_usd = cap.valueAsNumber;
            const pathFilter = relaxed.c.checked ? "relaxed" : "strict";
            if (pathFilter !== saved.path_filter) patch.path_filter = pathFilter;
            const res = await api("PUT", "/api/dash/project-api-write", patch);
            saved = res.api ?? apiWriteRes.defaults;
            openai.c.checked = saved.writers.openai;
            anthropic.c.checked = saved.writers.anthropic;
            first.c.checked = saved.first;
            relaxed.c.checked = saved.path_filter === "relaxed";
            cap.value = String(saved.turn_cap_usd);
            writeMsg.textContent = "Đã lưu.";
            toasts?.ok?.("Đã lưu cài đặt viết code bằng API.");
          } catch (err) {
            const messages = {
              A28_DISABLED: "Tính năng viết code bằng API đang tắt.",
              DASH_API_FORBIDDEN: "Dự án này không cho phép gửi dữ liệu ra API.",
              DASH_API_DATA_CLASS: "Mức dữ liệu của dự án không cho phép gửi mã qua API.",
              DASH_BODY: capError,
            };
            writeMsg.textContent = messages[parseError(err).code] ?? "Chưa lưu được cài đặt viết code bằng API.";
            toasts?.error?.(writeMsg.textContent);
          } finally {
            for (const c of controls) c.disabled = false;
          }
        }), "");
        saveWrite.disabled = locked;
        nodes.push(
          txt("h3", "Viết code bằng API"),
          ...(locked ? [txt("p", lockReason, "warn")] : []),
          txt("p", "Khi bật, hãng đọc được mã của cả dự án, trừ tệp cấm.", "note"),
          el("div", { className: "checks" }, openai.wrap, anthropic.wrap, first.wrap,
            el("p", { id: "api-write-first-note", className: "note" }, "Tắt: chỉ dùng API khi ghế thuê bao hết lượt."),
            el("label", {}, "Tối đa mỗi lượt viết (US$) ", cap),
            relaxed.wrap,
            el("p", { id: "api-write-path-note", className: "note" },
              "Tắt: tệp nào có nhắc tên như .env thì API không đọc và không sửa được. "
              + "Bật: API đọc và sửa được các tệp đó, đổi lại hãng biết tên và vị trí tệp nhạy cảm. "
              + "Bản thân tệp .env, khóa, mật khẩu và token vẫn luôn bị chặn. Áp dụng cho cả viết và rà.")),
          el("div", { className: "toolbar" }, saveWrite, writeMsg),
        );
      }
      content.replaceChildren(...nodes);
    };
    projSel.onchange = () => {
      const next = projectsList.find((p) => `${p.distro}/${p.name}` === projSel.value);
      if (next) void load(next);
    };
    await load(picked);
  }

  // Nút Lưu chung của hai màn cài đặt: khóa ô nhập lúc gửi, báo kết quả bằng chữ.
  function settingsForm(body, view, controls, collect, content, { onStart = null, onSuccess = null, onEnd = null } = {}) {
    const message = el("span", { className: "note" });
    message.setAttribute("role", "status");
    const save = btn("Lưu", () => run(async () => {
      const next = collect();
      for (const control of [save, ...controls]) control.disabled = true;
      message.textContent = "";
      onStart?.();
      try {
        await api("PUT", "/api/dash/roles", next);
        onSuccess?.();
        if (activeView === view && save.isConnected) message.textContent = "Đã lưu.";
        toasts?.ok?.(view === "models" ? "Đã lưu cài đặt model và chế độ." : "Đã lưu cài đặt chung.");
      } catch (error) {
        const mapped = MODELS_ERROR_VI.get(parseError(error).code);
        message.textContent = mapped ?? ("Chưa lưu được: " + error.message);
        toasts?.error?.(message.textContent);
      } finally {
        onEnd?.();
        for (const control of [save, ...controls]) control.disabled = false;
      }
    }), "primary");
    body.replaceChildren(...content, el("div", { className: "toolbar" }, save, message));
  }

  async function renderModels() {
    const seq = viewSeq;
    const { roles = null, mode, models, options } = await api("GET", "/api/dash/roles?options=1");
    if (stopped || seq !== viewSeq) return;
    const hasAgyClaude = Array.isArray(options?.models?.google) && options.models.google.some((id) => isClaudeViaAgy(id));
    const seatLabelForModels = (provider) => (hasAgyClaude && provider === "google" ? "Antigravity (agy)" : seat(provider));
    const ariaSeatForModels = (provider) => (hasAgyClaude && provider === "google" ? "Antigravity" : seat(provider));
    const modes = Object.entries(options.modes).map(([id, preset]) => {
      const input = el("input", { type: "radio", name: "dash-mode", value: id, checked: id === mode });
      const detail = Object.entries(preset).map(([provider, { model, effort }]) =>
        seat(provider) + ": " + (model ? model + ", " : "") + "suy nghĩ " + (EFFORT.get(effort) ?? effort)).join(" · ");
      return { id, input, row: el("label", {}, input, txt("strong", MODE.get(id) ?? id), txt("span", detail, "note")) };
    });
    const fields = Object.keys(options.models).map((provider) => {
      const opts = options.models[provider].map((id) => [id, modelOptionLabel(provider, id, { agySwitch: hasAgyClaude })]);
      const isDualAgy = hasAgyClaude && provider === "google";
      return {
        provider,
        model: select(
          opts,
          models[provider]?.model ?? "",
          isDualAgy ? "Model Antigravity khi viết" : ("Model " + ariaSeatForModels(provider)),
        ),
        auditorModel: isDualAgy
          ? select(opts, models[provider]?.auditor_model ?? "", "Model Antigravity khi rà")
          : null,
        effort: select(
          options.efforts.map((id) => [id, id ? EFFORT.get(id) ?? id : "Theo chế độ"]),
          models[provider]?.effort ?? "",
          "Mức suy nghĩ " + ariaSeatForModels(provider),
        ),
      };
    });
    const conflictWarn = el("p", { className: "warn", hidden: true });
    conflictWarn.setAttribute("role", "alert");
    const syncConflictWarn = () => {
      if (!hasAgyClaude || !roles?.coder?.[0] || !roles?.auditor?.[0]) {
        conflictWarn.hidden = true;
        conflictWarn.textContent = "";
        return;
      }
      const selectedModel = (prov, roleKey) => {
        const f = fields.find((item) => item.provider === prov);
        if (!f) return "";
        return roleKey === "auditor" && f.auditorModel ? f.auditorModel.value : f.model.value;
      };
      const coderV = uiSeatVendors(roles.coder[0], selectedModel(roles.coder[0], "coder"), { defaultGemini: true });
      const auditorV = uiSeatVendors(roles.auditor[0], selectedModel(roles.auditor[0], "auditor"), { defaultGemini: true });
      const overlap = coderV.some((v) => auditorV.includes(v));
      const msg = overlap ? SAME_VENDOR_FIX_MSG : auditorV.length !== 1 ? VENDOR_UNKNOWN_FIX_MSG : "";
      conflictWarn.textContent = msg;
      conflictWarn.hidden = !msg;
    };
    if (hasAgyClaude) {
      for (const { model, auditorModel } of fields) {
        model.onchange = syncConflictWarn;
        if (auditorModel) auditorModel.onchange = syncConflictWarn;
      }
      syncConflictWarn();
    }
    const kindTable = options.kind_models ?? {}, kindChoices = options.kind_choices ?? {};
    const kindFields = (options.kinds ?? []).map((kind) => ({ ...kind, picks: Object.keys(kindChoices).map((provider) => ({
      provider,
      input: select([["", "Theo chế độ"], ...kindChoices[provider].map((id) => [id, id])],
        kindTable[kind.id]?.[provider] ?? "", `Model ${seat(provider)} cho việc ${kind.name}`),
    })) }));
    const collect = () => {
      const picked = {};
      for (const { provider, model, auditorModel, effort } of fields) {
        const override = {
          ...(model.value ? { model: model.value } : {}),
          ...(auditorModel?.value ? { auditor_model: auditorModel.value } : {}),
          ...(effort.value ? { effort: effort.value } : {}),
        };
        if (Object.keys(override).length) picked[provider] = override;
      }
      const kind_models = Object.fromEntries(kindFields.map(({ id, picks }) =>
        [id, Object.fromEntries(picks.map(({ provider, input }) => [provider, input.value]))]));
      return { mode: modes.find(({ input }) => input.checked)?.id ?? mode, models: picked,
        ...(kindFields.length && Object.keys(kindChoices).length ? { kind_models } : {}) };
    };
    const modelControl = ({ model, auditorModel }) => (auditorModel
      ? el("div", { className: "agy-role-models" },
        el("label", { className: "model-role-field" }, txt("span", "Khi viết", "note"), model),
        el("label", { className: "model-role-field" }, txt("span", "Khi rà", "note"), auditorModel))
      : model);
    const controls = [
      ...modes.map(({ input }) => input),
      ...fields.flatMap(({ model, auditorModel, effort }) => [model, ...(auditorModel ? [auditorModel] : []), effort]),
      ...kindFields.flatMap(({ picks }) => picks.map(({ input }) => input)),
    ];
    settingsForm($("#dash-models"), "models", controls, collect, [
      el("fieldset", { className: "mode-list" }, txt("legend", "Chế độ"), ...modes.map(({ row }) => row)),
      txt("h3", "Model theo loại việc"),
      txt("p", "Chỉ áp ở chế độ Cân bằng. Trưởng dự án gắn loại việc khi soạn việc, bạn sửa được trước khi chạy. Người rà chỉ đổi model ở việc khó và việc kiến trúc; mức suy nghĩ của người rà theo chế độ (việc kiến trúc: theo cột mức). Gemini tự thêm đuôi mức suy nghĩ.", "note"),
      // Mỗi loại việc một khối: bảng nhiều cột bị bóp thành chữ dọc ở cột giữa hẹp.
      ...kindFields.map(({ name, effort, picks }) => el("fieldset", { className: "kind-models" },
        txt("legend", `${name} · người viết suy nghĩ ${EFFORT.get(effort) ?? effort}`),
        ...picks.map(({ provider, input }) => el("label", {}, txt("span", seat(provider), "note"), input)))),
      txt("h3", "Chọn tay"), txt("p", "Ô nào chọn tay thì được ưu tiên hơn chế độ và loại việc ở trên.", "note"),
      ...(hasAgyClaude ? [conflictWarn] : []),
      table(["Agent", "Model", "Mức suy nghĩ"], fields.map((f) => [seatLabelForModels(f.provider), modelControl(f), f.effort])),
    ]);
  }

  function buildThemeSection() {
    if (!theme) return null;
    const radios = THEME_MODES.map((id) => {
      const input = el("input", {
        type: "radio",
        name: "ao-theme",
        value: id,
        checked: false,
      });
      input.onchange = () => {
        if (input.checked) {
          theme.setMode(id);
          toasts?.ok?.(`Đã đổi giao diện: ${THEME_LABELS[id]}.`);
        }
      };
      return { id, input, label: el("label", { className: "theme-option" }, input, " " + THEME_LABELS[id]) };
    });
    const sync = () => {
      const currentMode = theme.getMode();
      for (const { id, input } of radios) input.checked = id === currentMode;
    };
    sync();
    const group = el("div", { className: "theme-choices" }, ...radios.map((r) => r.label));
    group.setAttribute("role", "radiogroup");
    group.setAttribute("aria-label", "Giao diện");
    const section = el("section", { className: "notify-settings theme-settings", id: "theme-settings" },
      txt("h3", "Giao diện"),
      group,
      txt("p", "Chọn nền tối, nền sáng hoặc tự đổi theo chế độ sáng/tối của máy.", "note"));
    return { section, sync };
  }

  const SETTINGS_FEATURES = [
    ["auto_tickets", "Chạy cả loạt", "Cho phép chạy cả loạt",
      "AO tự chạy các WO bạn chọn và ghép vào nhánh gom riêng. "
      + "AO có tự mở đợt kế và tự ghép vào bản chính hay không là do Luật của dự án. Nút Chạy cả loạt hiện khi bạn chọn một dự án."],
    ["agy_claude", "Claude trong Antigravity", "Cho phép chọn model Claude cho ghế Antigravity",
      "Dùng hạn mức của gói Google, không dùng hạn mức Claude Code. Hãng được tính theo model thật, "
      + "nên Claude không rà mã do Claude viết. Bật xong thì chọn model ở màn Model và chế độ."],
    ["parallel_machines", "Chạy hai máy cùng lúc", "Cho phép hai máy công ty chạy việc cùng lúc",
      "Tắt thì mỗi lúc chỉ một máy công ty chạy việc AI, máy khác chờ. Bật thì tối đa hai máy, khi máy tính còn đủ bộ nhớ. "
      + "Hai máy dùng chung một tài khoản thì chung hạn mức."],
  ];

  async function renderSettings() {
    const seq = viewSeq;
    const box = $("#dash-settings");
    const children = [...(box.children ?? [])];
    const hasSlots = Boolean(settingsSlots && settingsSlots.box === box
      && children.includes(settingsSlots.serverArea)
      && children.includes(settingsSlots.extraArea)
      && (!settingsSlots.themeSection || children.includes(settingsSlots.themeSection)));
    if (!hasSlots) {
      unsubTheme?.();
      unsubTheme = null;
      const serverArea = el("div", { className: "settings-server" });
      const themeBuilt = buildThemeSection();
      if (themeBuilt && typeof theme?.subscribe === "function") {
        unsubTheme = theme.subscribe(() => themeBuilt.sync());
      }
      const notifyArea = el("div", { className: "settings-notify-slot" });
      const featureAreas = new Map(SETTINGS_FEATURES.map(([key]) => [key, el("div", { className: "settings-feature-slot" })]));
      const policyArea = el("div", { className: "settings-policy-slot" });
      const extraArea = el("div", { className: "settings-extra" }, notifyArea, ...featureAreas.values(), policyArea);
      settingsSlots = {
        box,
        serverArea,
        themeSection: themeBuilt?.section ?? null,
        syncTheme: themeBuilt?.sync ?? null,
        extraArea,
        notifyArea,
        featureAreas,
        policyArea,
      };
      // C119-04 & C119-12: dựng khung một lần; bộ chọn giao diện sẵn sàng ngay và mở lại không xóa DOM đã tải.
      box.replaceChildren(serverArea, ...(themeBuilt ? [themeBuilt.section] : []), extraArea);
    } else {
      settingsSlots.syncTheme?.();
    }
    const slots = settingsSlots;
    // C119-14: chụp phiên bản lượt lưu trước khi tải lại; bỏ kết quả tải cũ hơn lượt lưu mới nhất.
    const loadRolesVer = settingsRolesSaveVer;
    const loadNotifyVer = settingsNotifySaveVer;
    const loadFeatureVer = new Map(SETTINGS_FEATURES.map(([key]) => [key, settingsFeatureSaveVer.get(key) ?? 0]));
    const [{ auditor_answer_rule }, featuresRes, policyRes] = await Promise.all([
      api("GET", "/api/dash/roles"),
      api("GET", "/api/features").catch(() => null),
      // Khung đã dựng thì giữ nguyên, để không xóa chữ người dùng đang gõ.
      slots.policyArea.children.length ? null : api("GET", "/api/policy/app").catch(() => null),
      notifier?.sync?.().catch(() => {}),
    ]);
    if (stopped || seq !== viewSeq) return;
    if (policyRes?.private_names && !slots.policyArea.children.length) slots.policyArea.replaceChildren(policyPanels.appPanel(policyRes));
    const canUpdateRoles = !(slots.serverArea.children.length > 0
      && (settingsRolesSaveVer > loadRolesVer || settingsRolesSaving > 0));
    if (canUpdateRoles) {
      const rule = el("input", { type: "checkbox", checked: auditor_answer_rule !== false });
      settingsForm(slots.serverArea, "settings", [rule], () => ({ auditor_answer_rule: rule.checked }), [
        el("label", {}, rule, " Người rà trả lời ngắn gọn"),
        txt("p", "Bật thì đề bài rà kèm luật trả lời ngắn, đỡ tốn hạn mức. Áp dụng từ lượt rà sau.", "note"),
      ], {
        onStart: () => { settingsRolesSaving++; },
        onSuccess: () => { settingsRolesSaveVer++; },
        onEnd: () => { settingsRolesSaving = Math.max(0, settingsRolesSaving - 1); },
      });
    }
    if (notifier) {
      const canUpdateNotify = !(slots.notifyArea.children.length > 0
        && (settingsNotifySaveVer > loadNotifyVer || settingsNotifySaving > 0));
      if (canUpdateNotify) {
        const toggle = el("input", { type: "checkbox", checked: notifier.isEnabled() });
        const status = txt("p", "", "note");
        status.setAttribute("role", "status");
        const syncNotifyUi = (msg = "") => {
          const perm = notifier.permission();
          toggle.checked = notifier.isEnabled();
          toggle.disabled = !notifier.supported();
          const text = msg || (!notifier.supported() ? "Trình duyệt này không hỗ trợ thông báo."
            : perm === "denied" ? notifier.blockedGuide : "");
          status.textContent = text;
          status.className = perm === "denied" ? "warn" : "note";
          status.hidden = !text;
        };
        syncNotifyUi();
        let busy = false;
        toggle.onchange = () => run(async () => {
          if (busy) { toggle.checked = notifier.isEnabled(); return; }
          const want = toggle.checked;
          busy = true;
          settingsNotifySaving++;
          toggle.disabled = true;
          try {
            const res = await notifier.setEnabled(want);
            settingsNotifySaveVer++;
            syncNotifyUi(res.message);
            if (res.enabled === want) {
              toasts?.ok?.(want ? "Đã bật thông báo trên máy." : "Đã tắt thông báo trên máy.");
            } else {
              toasts?.error?.(res.message || "Chưa bật được thông báo trên máy.");
            }
          } finally {
            settingsNotifySaving = Math.max(0, settingsNotifySaving - 1);
            busy = false;
            toggle.disabled = !notifier.supported();
          }
        });
        slots.notifyArea.replaceChildren(el("section", { className: "notify-settings" },
          txt("h3", "Thông báo trên máy"),
          el("label", {}, toggle, " Báo khi có việc chờ tôi"),
          txt("p", notifier.openTabNote, "note"),
          status));
      }
    } else {
      slots.notifyArea.replaceChildren();
    }
    const featuresOk = Boolean(featuresRes && typeof featuresRes === "object");
    for (const [key, title, label, note] of SETTINGS_FEATURES) {
      const slot = slots.featureAreas.get(key);
      const curSaveVer = settingsFeatureSaveVer.get(key) ?? 0;
      const curSaving = settingsFeatureSaving.get(key) ?? 0;
      if (slot.children.length > 0 && (curSaveVer > (loadFeatureVer.get(key) ?? 0) || curSaving > 0)) {
        continue;
      }
      const myRenderId = (settingsFeatureRenderSeq.get(key) ?? 0) + 1;
      settingsFeatureRenderSeq.set(key, myRenderId);
      let saved = Boolean(featuresRes?.saved?.[key]);
      let running = Boolean(featuresRes?.running?.[key]);
      const toggle = el("input", { type: "checkbox", name: key, checked: saved, disabled: !featuresOk });
      const restartNote = txt("p", "", "warn");
      restartNote.setAttribute("role", "status");
      const status = txt("p", "", "warn");
      status.setAttribute("role", "status");
      const sync = (errMsg = "") => {
        toggle.checked = saved;
        toggle.disabled = !featuresOk;
        const needRestart = saved !== running;
        restartNote.textContent = needRestart ? "Thoát app rồi mở lại để có hiệu lực." : "";
        restartNote.hidden = !needRestart;
        const msg = errMsg || (!featuresOk ? "Chưa đọc được trạng thái cài đặt." : "");
        status.textContent = msg;
        status.hidden = !msg;
      };
      sync();
      let busy = false;
      toggle.onchange = () => run(async () => {
        if (busy || !featuresOk) { toggle.checked = saved; return; }
        const next = toggle.checked;
        busy = true;
        settingsFeatureSaving.set(key, (settingsFeatureSaving.get(key) ?? 0) + 1);
        toggle.disabled = true;
        status.textContent = "";
        status.hidden = true;
        try {
          const res = await api("POST", "/api/features", { [key]: next });
          settingsFeatureSaveVer.set(key, (settingsFeatureSaveVer.get(key) ?? 0) + 1);
          if (stopped || myRenderId !== settingsFeatureRenderSeq.get(key)) return;
          saved = res?.saved?.[key] !== undefined ? Boolean(res.saved[key]) : next;
          if (res?.running?.[key] !== undefined) running = Boolean(res.running[key]);
          sync();
          toasts?.ok?.(saved !== running
            ? `Đã lưu cài đặt ${title} (thoát app rồi mở lại để có hiệu lực).`
            : `Đã lưu cài đặt ${title}.`);
        } catch (error) {
          if (stopped || myRenderId !== settingsFeatureRenderSeq.get(key)) return;
          const msg = errorText(error);
          sync(msg);
          toasts?.error?.(`Chưa lưu được ${title}: ${msg}`);
        } finally {
          settingsFeatureSaving.set(key, Math.max(0, (settingsFeatureSaving.get(key) ?? 1) - 1));
          busy = false;
          if (!stopped && myRenderId === settingsFeatureRenderSeq.get(key)) toggle.disabled = !featuresOk;
        }
      });
      slot.replaceChildren(el("section", { className: "notify-settings feature-settings" },
        txt("h3", title), el("label", {}, toggle, " " + label), txt("p", note, "note"), restartNote, status));
    }
  }

  async function renderPlugins() {
    const seq = viewSeq;
    const { plugins } = await api("GET", "/api/dash/plugins");
    if (stopped || seq !== viewSeq) return;
    $("#dash-plugins").replaceChildren(...plugins.map((plugin) => {
      const locked = plugin.locked || plugin.id === "aos-memory";
      let on = !locked && plugin.on;
      const toggle = btn("", () => run(async () => {
        if (locked || toggle.disabled) return;
        toggle.disabled = true;
        try {
          const saved = await api("PUT", "/api/dash/plugins/" + segment(plugin.id), { on: !on });
          on = saved.on;
          update();
          toasts?.ok?.(`Đã ${on ? "bật" : "tắt"} plugin ${plugin.name}.`);
        } catch (error) {
          toasts?.error?.(`Chưa lưu được plugin ${plugin.name}: ${errorText(error)}`);
          throw error;
        } finally {
          toggle.disabled = false;
        }
      }), "plugin-switch");
      const update = () => {
        toggle.textContent = locked ? "tắt, khóa (A14 Zero-MCP)" : on ? "Bật" : "Tắt";
        toggle.setAttribute("aria-checked", String(on));
      };
      toggle.disabled = locked;
      toggle.setAttribute("role", "switch");
      toggle.setAttribute("aria-label", plugin.name + (locked ? " · tắt, khóa (A14 Zero-MCP)" : ""));
      update();
      return el("div", { className: "plugin-row" },
        el("div", {}, txt("div", plugin.name),
          txt("div", plugin.roles.map((role) => ROLE.get(role) ?? role).join(", "), "note")), toggle);
    }));
  }

  async function renderHistory() {
    const seq = viewSeq;
    const [{ turns }, { logs = [] }] = await Promise.all([
      api("GET", "/api/dash/history"),
      api("GET", "/api/logs?limit=50").catch(() => ({ logs: [] })),
    ]);
    if (stopped || seq !== viewSeq) return;
    const runs = turns.length
      ? table(["Giờ", "WO", "Ghế · vai", "Thời gian", "Kết quả"], turns.map((turn) => [
        turn.started_at ? new Date(turn.started_at).toLocaleString("vi-VN") : "chưa ghi giờ", turn.wo_id,
        seatLabelByChannel(turn.provider, turn.channel, {
          model: turn.model,
          showModel: true,
          explicitEmpty: turn.provider === "google" && Object.hasOwn(turn, "model") && turn.model === "",
        }) + " · " + (ROLE.get(turn.role) ?? turn.role),
        Number.isFinite(turn.duration_ms) ? turn.duration_ms.toLocaleString("vi-VN") + " ms" : "chưa ghi",
        formatTurnResult(turn),
      ])) : txt("p", "Chưa có lượt chạy.", "note");
    const events = logs.length
      ? table(["Giờ", "Mức", "Nguồn", "Nội dung"], logs.map((entry) => [
        entry.at ? new Date(entry.at).toLocaleString("vi-VN") : "chưa ghi giờ",
        SYSTEM_LOG_LEVEL.get(entry.level) ?? entry.level ?? "Thông tin",
        entry.source || "app",
        createSystemLogNode(el, entry),
      ])) : txt("p", "Chưa có nhật ký.", "note");
    const techLogs = el("details", { className: "panel advanced history-tech-logs" },
      el("summary", { textContent: "Nhật ký kỹ thuật" }),
      events);
    $("#dash-history").replaceChildren(runs, techLogs);
  }

  function lessonCard(lesson, distro) {
    const actions = el("div", { className: "toolbar" });
    let busy = false;
    const updateStatus = (next) => btn(next === "approved" ? "Duyệt" : "Từ chối", () => run(async () => {
      if (busy) return;
      busy = true;
      for (const button of actions.children) button.disabled = true;
      try {
        await api("POST", "/api/lessons/" + segment(lesson.id) + "/status", { distro, status: next });
        await renderRules();
      } finally {
        busy = false;
        for (const button of actions.children) button.disabled = false;
      }
    }), next === "approved" ? "primary" : "danger");
    if (lesson.status !== "approved") actions.append(updateStatus("approved"));
    if (lesson.status !== "rejected") actions.append(updateStatus("rejected"));
    const statusLabel = LESSON_STATUS.get(lesson.status) ?? lesson.status ?? "chưa ghi";
    const meta = [
      "Tình huống: " + (lesson.cue || "chưa ghi"),
      ...(lesson.component ? ["Thành phần: " + lesson.component] : []),
      "Bằng chứng: " + (lesson.evidence || "chưa ghi"),
      "Độ tin: " + (LESSON_CONFIDENCE.get(lesson.confidence) ?? lesson.confidence ?? "chưa ghi"),
      "Kết quả: " + (LESSON_VERDICT.get(lesson.verdict) ?? lesson.verdict ?? "chưa đánh giá"),
      "Phạm vi: " + (LESSON_SCOPE.get(lesson.scope) ?? lesson.scope ?? "chưa ghi"),
    ];
    return el("li", {},
      el("div", { className: "agent-heading" },
        txt("strong", lesson.title || "(không có tiêu đề)"),
        txt("span", statusLabel + (lesson.source_wo ? " · " + lesson.source_wo : ""), "note")),
      txt("p", lesson.body || "(không có nội dung)"),
      ...meta.map((line) => txt("div", line, "note")),
      ...(isLessonNotInjected(lesson)
        ? [txt("p", "Bài này vẫn duyệt được nhưng sẽ không được đưa vào đề bài.", "warn")] : []),
      ...(actions.children.length ? [actions] : []));
  }

  function backlogCard(item, projectName) {
    const actions = el("div", { className: "toolbar" });
    if (item.status === "open") {
      let busy = false;
      const resolve = btn("Đã xử lý", () => run(async () => {
        if (busy) return;
        busy = true;
        resolve.disabled = true;
        try {
          const reply = await api("POST", "/api/dash/backlog/" + segment(projectName) + "/" + segment(item.id) + "/status", { status: "resolved" });
          await renderRules();
          if (reply?.already_handled && reply?.message) showNotice(reply.message);
        } finally {
          busy = false;
          resolve.disabled = false;
        }
      }), "primary");
      actions.append(resolve);
    }
    const criteria = Array.isArray(item.criteria) && item.criteria.length ? "(" + item.criteria.join(",") + ")" : "";
    return el("li", {},
      el("div", { className: "agent-heading" },
        txt("strong", `[${item.severity}] ${criteria} ${item.location || item.finding_id}`.trim()),
        txt("span", `${item.wo_id} · ${seat(item.decided_by)}`, "note")),
      txt("p", item.summary || "(không có mô tả)"),
      ...(item.reason ? [txt("div", "Lý do để sau: " + item.reason, "note")] : []),
      ...(actions.children.length ? [actions] : []));
  }

  async function renderRules() {
    const requested = project;
    const request = ++rulesRequest;
    const live = () => request === rulesRequest && !stopped && activeView === "rules" && project === requested;
    const rulesProject = requested || "default";
    const [{ rules, backlog = [] }] = await Promise.all([
      api("GET", "/api/dash/rules/" + segment(rulesProject)), refreshProjects(),
    ]);
    if (!live()) return;
    const distro = machine || projectsList.find((entry) => entry.name === requested)?.distro || "";
    let lessonsContent;
    if (!requested || !distro) {
      lessonsContent = [txt("p", "Chọn một dự án ở khung trái để xem và duyệt bài học.", "note")];
    } else {
      try {
        const { lessons = [] } = await api("GET",
          "/api/lessons?project=" + segment(requested) + "&distro=" + segment(distro));
        if (!live()) return;
        lessonsContent = lessons.length
          ? [el("ul", {}, ...lessons.map((lesson) => lessonCard(lesson, distro)))]
          : [txt("p", "Chưa có bài học nào cho dự án này.", "note")];
      } catch {
        if (!live()) return;
        lessonsContent = [txt("p", "Chưa tải được danh sách bài học.", "note")];
      }
    }
    const BASE_RULE_ID = "ao-base-rules";
    const BASE_RULE_TITLE = "Luật chung của AO (mọi dự án)";
    const BASE_RULE_NOTE = "Áp cho mọi dự án và ưu tiên cao hơn luật riêng của dự án. Sửa ở Cài đặt chung.";
    const list = Array.isArray(rules) ? rules : [];
    const isReadonlyRule = (group) => Boolean(group && (group.id === BASE_RULE_ID || group.readonly === true || group.title === BASE_RULE_TITLE));
    const orderedRules = [...list.filter(isReadonlyRule), ...list.filter((group) => !isReadonlyRule(group))];
    const rulesPanels = orderedRules.map((group) => {
      const itemsList = el("ul", {}, ...(Array.isArray(group.items) ? group.items : []).map((item) => txt("li", item.t)));
      if (!isReadonlyRule(group)) {
        return el("article", { className: "panel" }, txt("h2", group.title), itemsList);
      }
      const panel = el("article", { className: "panel wo-wide dash-base-rules" },
        txt("h2", group.title),
        txt("p", BASE_RULE_NOTE, "note"),
        itemsList);
      if (panel.dataset) panel.dataset.readonly = "true";
      return panel;
    });
    const lessonsPanel = el("article", { className: "panel wo-wide" },
      txt("h2", "Duyệt bài học"), ...lessonsContent);
    const openBacklog = Array.isArray(backlog) ? backlog : [];
    const backlogPanels = openBacklog.length
      ? [el("article", { className: "panel wo-wide" },
        txt("h2", `Việc để sau (${openBacklog.length})`),
        el("ul", {}, ...openBacklog.map((item) => backlogCard(item, rulesProject))))]
      : [];
    $("#dash-rules").replaceChildren(...rulesPanels, lessonsPanel, ...backlogPanels);
    shown.rules = snapshot();
    paintContext();
  }

  async function show(view) {
    activeView = view;
    viewSeq++;
    paintRailQuotas();
    if (projectsLoaded || projectsList.length) updateProjects(projectsList);
    paintContext();
    showNotice("");
    if (view !== "wo") reveal = null;
    if (view === "wo") {
      if (lastDiffError && lastDiffError !== "WO_BUSY") detailKey = "";
      await refreshWork();
    }
    if (view === "rules") {
      const seq = viewSeq;
      try {
        await renderRules();
      } catch (error) {
        if (seq === viewSeq && !stopped) rollback("rules");
        throw error;
      }
    }
    if (view === "home") await refreshProjects();
    if (view === "overview") await refreshOverview();
    if (view === "agents") {
      const seq = viewSeq;
      await refreshOverview();
      if (seq === viewSeq) await renderRoles();
    }
    if (view === "laws") await renderLaws();
    if (view === "models") await renderModels();
    if (view === "settings") await renderSettings();
    if (view === "plugins") await renderPlugins();
    if (view === "history") await renderHistory();
  }

  async function refresh() {
    if (stopped) return;
    // Màn đang xem còn chờ máy chủ thì Luồng vẫn được hỏi riêng, hạn riêng 10 giây; chờ quá 30 giây thì màn đó hỏi lượt mới.
    if (Date.now() - refreshing < 30000) {
      if (Date.now() - flowing < 10000 || !onWork) return;
      const asked = flowing = Date.now();
      await fetchWork().catch(() => {}).finally(() => { if (flowing === asked) flowing = 0; });
      return;
    }
    const started = refreshing = Date.now();
    const work = async () => {
      if (["overview", "agents"].includes(activeView)) await refreshOverview();
      if (activeView === "wo") await refreshWork();
      else if (onWork) await fetchWork();
    };
    try {
      void needProjects();
      await work();
      if (refreshing === started && noticeKind !== "action" && !projectsError) showNotice("");
    } catch (error) {
      // Lượt cũ báo lỗi sau khi đã có lượt mới thì không nói gì.
      if (refreshing === started) showNotice("Chưa làm mới được dữ liệu: " + error.message, "refresh");
    } finally {
      if (refreshing === started) refreshing = 0;
    }
  }

  async function finishChatWoAction(id, lockId, posted) {
    if (!posted) {
      releaseWoLock(id, lockId);
      return;
    }
    markWoPosted(id, lockId);
    if (detailWo?.wo_id === id || selected === id) {
      detailRefreshNeeded.add(id);
      if (detailWo?.wo_id === id) loadedDiff = null;
    }
    const refreshPane = paneWoId === id || paneDetailWo?.wo_id === id;
    if (refreshPane) {
      paneDetailRefreshNeeded.add(id);
      paneDetailRequest++;
      abortPanePending();
      paneDetailKey = "";
      paneRenderedDetailKey = "";
      paneLoadedDiff = null;
    }
    try {
      await (activeView === "wo" ? refreshWork() : fetchWork({ syncPane: !(refreshPane && paneWoId === id) }));
      if (refreshPane && paneWoId === id) await loadPaneDetail(id, { force: true });
    } catch (error) {
      if (woLocks.get(id)?.lockId === lockId) {
        showNotice("Chưa tải lại được chi tiết WO: " + errorText(translateWoError(error)), "refresh");
      }
    } finally {
      releaseWoLock(id, lockId);
    }
  }

  const openNewWo = () => {
    onBeforeOpenDialog?.();
    return run(newWork);
  };

  return {
    show, refresh,
    buildWoDetail, preparePaneWo, cancelPanePrepare, openPaneWo, closePaneWo, setPaneActive, setPaneVisible,
    paneWoId: () => paneWoId,
    // Đổi dự án hoặc WO đang xem mà chưa vẽ; người gọi mở màn WO ngay sau đó.
    showAll: () => setProject(""),
    selectWo(wo) {
      const other = Boolean(project) && !matchesProjectFilter(wo, project, machine);
      setProject(other ? wo.project : project, other ? wo.distro ?? "" : machine, wo.wo_id);
      reveal = wo.wo_id;
    },
    pickProject,
    projects: () => projectsList,
    projectsReady: () => projectsLoaded,
    wos: () => wosList,
    // Thẻ Kế hoạch tạo/chạy WO qua route riêng: hỏi lại danh sách WO ngay, không chờ nhịp làm mới.
    reloadWos: () => fetchWork({ syncPane: false }),
    openNewWo,
    // Dự án đang trò chuyện: dự án đang chọn; chỉ có một dự án thì là dự án đó. Trùng tên ở hai máy mà chưa rõ máy nào thì chưa chọn.
    chatTarget() {
      const found = projectsList.filter((entry) => (!project || entry.name === project) && (!machine || entry.distro === machine));
      return found.length === 1 ? { project: found[0].name, distro: found[0].distro } : null;
    },
    // Chạy WO từ ngoài màn WO: cùng route và cùng bước xác nhận cấu hình Git như nút Chạy WO.
    async runWo(wo) {
      if (chatWoActionBusy(wo.wo_id, "run")) return { ok: true, already_handled: true, message: "Yêu cầu trước đang xử lý." };
      const lockId = startWoLock(wo.wo_id);
      let posted = true;
      try { return await postWo(wo, "run", {}); }
      catch (error) {
        if (error?.asked || error?.status === 400) posted = false;
        throw error;
      } finally { await finishChatWoAction(wo.wo_id, lockId, posted); }
    },
    canMergeWo, blockedWo,
    // Merge hoặc trả lại từ thẻ trong chat: cùng bước xác nhận như màn WO. false khi Owner không xác nhận.
    async decideWo(wo, path) {
      if (chatWoActionBusy(wo.wo_id, path)) return { ok: true, already_handled: true, message: "Yêu cầu trước đang xử lý." };
      const lockId = startWoLock(wo.wo_id);
      let posted = false;
      try {
        const body = path === "merge" ? mergeBody(wo) : await askReturn(wo);
        if (!body) return false;
        posted = true;
        const reply = await postWo(wo, path, body);
        return reply?.already_handled ? reply : true;
      } catch (error) {
        if (error?.asked || error?.status === 400) posted = false;
        throw error;
      } finally { await finishChatWoAction(wo.wo_id, lockId, posted); }
    },
    // Máy đang xem: máy của dự án đang chọn, không có thì máy của dự án đầu tiên.
    distro: currentDistro,
    setLimits(next) {
      limits = next ?? null;
      if (overviewNow && ["overview", "agents"].includes(activeView)) paintOverview();
      paintRailQuotas();
      paintWoQuotaWarn();
      paintNewWoQuotaWarn();
    },
    setApiWallets(next) {
      railApiWallets = Array.isArray(next) ? next : null;
      paintRailQuotas();
    },
    setApiReviewStatus(next) {
      apiReviewStatus = next && typeof next === "object" && next.providers ? next : null;
      if (apiReviewStatus) railApiWallets = summarizeApiWallets(apiReviewStatus);
      if (overviewNow && ["overview", "agents"].includes(activeView)) paintOverview();
      paintRailQuotas();
    },
    setCompanies(distros) {
      companiesLoaded = true;
      companies = new Map(distros.map((d) => [d.name, d.company]));
      updateProjects(projectsList);
      if (overviewNow && ["overview", "agents"].includes(activeView)) paintOverview();
      paintRailQuotas();
    },
    async start() {
      $("#dash-new-wo").onclick = openNewWo;
      $("#dash-add-project").onclick = () => run(newProject);
      syncAllProjectsButton();
      const railQuotasOpen = $("#rail-quotas-open");
      if (railQuotasOpen && !railQuotasOpen.onclick) {
        railQuotasOpen.onclick = (event) => {
          if (railQuotasOpen.getAttribute?.("aria-disabled") === "true" || railQuotasOpen.disabled) return;
          if (railQuotasOpen.tagName === "A") {
            if (!isPlainLinkClick(event)) return;
            event?.preventDefault?.();
          }
          return onPick ? onPick("overview") : run(() => show("overview"));
        };
      }
      paintRailQuotas();
      refreshTimer = setInterval(refresh, 3000);
      // Như lượt hỏi 3 giây: lỗi thì ghi ở dòng báo làm mới, không đụng màn đang xem, lượt sau thử lại.
      await refresh();
    },
    stop() { stopped = true; panePreparing = null; abortPanePending(); clearInterval(refreshTimer); unsubTheme?.(); unsubTheme = null; },
  };
}
