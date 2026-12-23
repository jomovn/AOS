// A22: giao diện "Chạy cả loạt" bằng tiếng Việt thường, chỉ hiện khi công tắc tổng A22 đang bật.
// Chỉ dùng DOM textContent (không innerHTML), tương thích cửa sổ hẹp 420px.
import { formatV03Error, renderRichError, seatWithModel, v03UserMessage } from "./shell.js";

const PROVIDER_VI = {
  openai: "ChatGPT (Codex)",
  google: "Gemini (Antigravity)",
  anthropic: "Claude",
};

const PROVIDER_SHORT_VI = {
  openai: "Codex",
  google: "Gemini",
  anthropic: "Claude",
};

const CHECK_VI = {
  ai_credit_overages_never: "Đã đặt AI Credit Overages ở mức Never (không tự chi thêm)",
  extra_usage_off: "Đã tắt Extra usage (không chi thêm ngoài gói)",
  no_workspace_credits_purchase: "Không mua thêm workspace credits",
  no_workspace_credits_autorenew: "Đã tắt tự gia hạn workspace credits",
};

const TICKET_STATUS_VI = {
  open: "Đang mở",
  running: "Đang chạy tự động",
  stopping: "Đang dừng",
  waiting: "Đang chờ",
  paused: "Đang tạm dừng",
  waiting_owner: "Có việc đang chờ bạn xem",
  done: "Đã chạy xong",
  ready_review: "Đã chạy xong, chờ bạn kiểm tra",
  merged: "Đã đưa vào bản chính",
  closed: "Đã đóng phiếu",
};

const WO_ITEM_STATUS_VI = {
  pending: "Chưa chạy",
  draft: "Nháp",
  running: "Đang chạy",
  merged_group: "Đã vào lô",
  waiting_owner: "Chờ bạn duyệt",
  waiting_stage_recover: "Chờ thu hồi phần mã đã sửa",
  waiting_audit: "Chờ bạn mở đợt rà mới",
  merged_main: "Đã vào bản chính",
  merged: "Đã vào bản chính",
  failed: "Gặp lỗi",
  excluded_hard_deny: "Bị loại (chạm vùng cấm)",
  triage_manual: "Cần bạn xem lại (hết lượt rà)",
  needs_triage: "Cần bạn xem lại (hết lượt rà)",
  wait: "Đang chờ",
  stopped: "Đã dừng",
  blocked: "Đang bị chặn",
  needs_owner: "Cần bạn xem",
  ready: "Sẵn sàng",
  ready_backlog: "Sẵn sàng (còn lỗi để sau)",
  ready_unreviewed: "Sẵn sàng (chưa rà)",
  discarded: "Đã bỏ",
  reverted: "Đã hoàn tác",
  empty: "Không có thay đổi",
};

const HOLD_PREFIX_VI = {
  sensitive: "Tệp nhạy cảm",
  sensitive_orchestra: "Tệp nhạy cảm của ứng dụng",
  sensitive_diff: "Nội dung sửa nhạy cảm",
  lockfile: "Tệp gói hoặc khóa phiên bản",
  manifest_or_lock: "Tệp gói hoặc khóa phiên bản",
  test_config: "Lệnh hoặc cấu hình kiểm tra",
  existing_test_modified: "Sửa bài kiểm tra có sẵn",
  test_modified: "Sửa bài kiểm tra có sẵn",
  test_deleted: "Xóa bài kiểm tra có sẵn",
};

const STOP_REASON_VI = {
  AUTO_STOPPED: "Bạn đã bấm dừng phiếu.",
  AUTO_DEADLINE: "Phiếu đã quá giới hạn thời gian chạy.",
  AUTO_MAX_WOS: "Đã đạt giới hạn số việc tối đa của phiếu.",
  AUTO_QUEUE_DONE: "Đã xử lý xong danh sách việc trong phiếu.",
  AUTO_OVERAGE_RECONFIRM: "Cần xác nhận lại cam kết tắt chi thêm cho tài khoản trước khi chạy tiếp.",
  AUTO_C06_WAIT: "Chưa đủ hồ sơ kiểm chứng phiên bản công cụ AI để chạy tự động.",
  AUTO_REVIEW_CAP: "Có việc đã hết lượt rà nhưng vẫn chưa đạt, cần bạn xem lại thủ công.",
  AUTO_AUDIT_OPEN_LIMIT: "Đã chạm trần mở người rà. Bản mã đã được giữ. Bấm Chạy tiếp để mở đợt rà mới.",
  DASH_SAME_VENDOR: "Người viết và người rà đang trùng hãng. Hãy đổi vai hoặc đổi model Antigravity rồi chạy tiếp.",
  A26_BASELINE_CHANGED: "Kế hoạch đã đổi. Phiếu cũ đã đóng và không thể chạy tiếp.",
  A26_TURN_BUDGET: "Không còn đủ hãng trong ngân sách lượt đã duyệt để chạy tiếp.",
  A26_BLOCKING_FINDING: "Người rà phát hiện lỗi nghiêm trọng, rủi ro bảo mật hoặc lỗi chưa rõ mức độ.",
  A26_TIME_OVERRUN: "Giai đoạn đã vượt ngưỡng thời gian bạn đặt so với ước tính.",
  A26_MEASURE_UNKNOWN: "Chưa xác định được số lượt đã dùng hoặc thời gian của giai đoạn.",
  A26_SCOPE_CONFLICT: "Thay đổi vượt phạm vi đã duyệt hoặc mâu thuẫn với bản Hiểu ý.",
  AUTO_TWO_FAILED: "Phiếu dừng vì nhiều việc liên tiếp gặp lỗi.",
  AUTO_AFTER_REVERTED: "Một việc phụ thuộc đã bị hoàn tác trên bản chính nên phiếu dừng.",
  AUTO_HARD_DENY: "Có việc chạm vùng cấm cứng nên phiếu đã dừng.",
  AUTO_BILLING: "Máy đang có biến môi trường tính tiền API nên không chạy tự động.",
  AUTO_DISTRO_CONFIG: "Máy công ty chưa đạt kiểm tra an toàn nên phiếu đã dừng.",
  AUTO_PROJECT_POLICY: "Dự án không đạt điều kiện chính sách chạy tự động.",
  AUTO_CLEANUP: "Phiên trước trên máy công ty chưa dọn xong. Hãy mở Máy công ty để xử lý rồi chạy tiếp.",
  WO_CLEANUP: "Phiên trước trên máy công ty chưa dọn xong. Hãy mở Máy công ty để xử lý rồi chạy tiếp.",
  WO_CLEANUP_PENDING: "Phiên trước trên máy công ty chưa dọn xong. Hãy mở Máy công ty để xử lý rồi chạy tiếp.",
  WO_STAGE_RECOVER: "Còn phần mã chưa thu hồi được. Hãy mở WO và bấm Thử thu hồi lại.",
  AUTO_NO_SEATS: "Chưa đủ 2 hãng tài khoản khác nhau (1 hãng viết và 1 hãng rà) đã sẵn sàng.",
  AUTO_DIRTY: "Kho mã đang có thay đổi chưa lưu nên phiếu đã dừng.",
  AUTO_WORKTREE_DIRTY: "Thư mục làm việc của việc còn tệp chưa lưu hoặc HEAD đã thay đổi nên phiếu dừng chờ bạn kiểm tra.",
  AUTO_REF_MISMATCH: "Nhánh gom không khớp lịch sử kho mã nên phiếu đã dừng.",
  AUTO_SECRET_FILTER: "Phát hiện nội dung giống mã bí mật nên phiếu đã dừng.",
  AUTO_POST_TEST: "Test không đạt, hoặc AO không đếm được từng ca test, nên không ghép. Đổi ở Luật của dự án, mục Chạy cả loạt.",
  AUTO_FAILED: "Phiếu dừng do gặp lỗi trong quá trình chạy.",
};

const WO_WAIT_CAUSE_VI = {
  coder_quota: "AI viết đang hết hạn mức, phiếu tạm dừng chờ hồi hạn mức.",
  auditor_quota: "AI rà đang hết hạn mức, phiếu tạm dừng chờ hồi hạn mức.",
  coder_timeout: "AI viết quá giờ nên phiếu tạm dừng.",
  auditor_timeout: "AI rà quá giờ nên phiếu tạm dừng.",
  app_stopped: "Ứng dụng đã đóng trước đó nên phiếu tạm dừng.",
  cleanup_pending: "Phiên trước trên máy công ty chưa dọn xong nên phiếu tạm dừng.",
  no_independent_auditor: "Chưa còn hãng AI độc lập để rà nên phiếu tạm dừng.",
  account_guard_blocked: "Tài khoản chưa đạt điều kiện đăng nhập và xác nhận $0 trong Máy công ty.",
  auth_not_logged_in: "Có tài khoản chưa đăng nhập trên máy công ty nên phiếu tạm dừng.",
  overage_ack_missing: "Chưa xác nhận tắt chi thêm cho tài khoản dùng trong lô.",
};

const UNKNOWN_STATUS_VI = "Trạng thái không xác định; hãy bấm Tải lại để đồng bộ với máy chủ";
const UNKNOWN_STOP_REASON_VI = "Phiếu đã dừng. Hãy kiểm tra lại trạng thái việc và tài khoản trước khi chạy tiếp.";

const formatProvider = (p) => (typeof p === "string" && Object.hasOwn(PROVIDER_VI, p) ? PROVIDER_VI[p] : "Chưa rõ");
const formatProviderShort = (p) => (typeof p === "string" && Object.hasOwn(PROVIDER_SHORT_VI, p) ? PROVIDER_SHORT_VI[p] : "Tài khoản");

export function formatTicketStatus(status, { running = false } = {}) {
  if (running) return status === "stopping" ? TICKET_STATUS_VI.stopping : TICKET_STATUS_VI.running;
  return typeof status === "string" && Object.hasOwn(TICKET_STATUS_VI, status) ? TICKET_STATUS_VI[status] : UNKNOWN_STATUS_VI;
}

export function formatWoStatus(status) {
  return typeof status === "string" && Object.hasOwn(WO_ITEM_STATUS_VI, status) ? WO_ITEM_STATUS_VI[status] : UNKNOWN_STATUS_VI;
}

function formatResetTime(isoStr, nowMs = Date.now()) {
  const ms = Date.parse(String(isoStr ?? ""));
  if (!Number.isFinite(ms)) return "";
  const d = new Date(ms);
  const nowD = new Date(nowMs);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const sameDay = d.getFullYear() === nowD.getFullYear()
    && d.getMonth() === nowD.getMonth() && d.getDate() === nowD.getDate();
  if (sameDay) return `${hh}:${mm}`;
  const dd = String(d.getDate()).padStart(2, "0");
  const mo = String(d.getMonth() + 1).padStart(2, "0");
  return `${hh}:${mm} ngày ${dd}/${mo}`;
}

export function formatStopReasonDetail(history, { status = "", nowMs = Date.now(), actionLabel = "Chạy tiếp" } = {}) {
  const list = Array.isArray(history) ? history : [];
  let startIdx = 0;
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i]?.event === "start" || list[i]?.event === "resume") { startIdx = i; break; }
  }
  const tail = list.slice(startIdx);
  const lastStop = [...tail].reverse().find((e) => e?.event === "stop");
  const lastWait = [...tail].reverse().find((e) => e?.event === "wait");
  const stopConds = Array.isArray(lastStop?.conditions) ? lastStop.conditions : [];
  const waitConds = Array.isArray(lastWait?.conditions) ? lastWait.conditions : [];
  const allConds = [...waitConds, ...stopConds];
  const primaryCode = String(
    stopConds.find((c) => c?.id === "stop")?.reason
    ?? stopConds[0]?.reason
    ?? waitConds.find((c) => c?.id === "seats" || c?.id === "wait")?.reason
    ?? "",
  ).trim();

  if (!primaryCode) {
    if (status === "waiting") return { text: "Phiếu đang chờ đủ tài khoản và hạn mức.", technical: "" };
    if (status === "open") return { text: "Phiếu chưa chạy hoặc đã dừng do ứng dụng khởi động lại.", technical: "" };
    if (status === "paused") return { text: UNKNOWN_STOP_REASON_VI, technical: "" };
    return null;
  }
  if (primaryCode === "AUTO_DISTRO_CONFIG") {
    const v03Cond = stopConds.find((c) => c?.id === "v03" && typeof c.reason === "string" && c.reason.trim());
    if (v03Cond) {
      const hasOther = stopConds.some((c) => c?.id === "distro_other");
      const extra = hasOther ? "\nNgoài ra máy công ty còn mục kiểm tra an toàn khác chưa đạt." : "";
      return {
        text: `${v03UserMessage(actionLabel)}${extra}`,
        technical: v03Cond.reason.trim(),
      };
    }
  }
  if (primaryCode === "AUTO_WORKTREE_DIRTY") {
    const wtCond = allConds.find((c) => c?.id === "worktree" && typeof c.reason === "string" && c.reason.trim());
    return { text: wtCond ? wtCond.reason.trim() : STOP_REASON_VI.AUTO_WORKTREE_DIRTY, technical: "" };
  }
  if (primaryCode === "AUTO_AUDIT_OPEN_LIMIT") return { text: STOP_REASON_VI.AUTO_AUDIT_OPEN_LIMIT, technical: "" };
  if (primaryCode === "AUTO_QUOTA_WAIT" || (lastWait && !lastStop)) {
    const loggedOut = allConds.find((c) => c?.id === "auth_logged_out" && typeof c.reason === "string" && c.reason.trim());
    if (loggedOut) {
      const names = loggedOut.reason.split(",").map((s) => s.trim()).filter((p) => Object.hasOwn(PROVIDER_SHORT_VI, p))
        .map((p) => PROVIDER_SHORT_VI[p]);
      return {
        text: names.length
          ? `Tài khoản ${names.join(", ")} chưa đăng nhập trên máy công ty.`
          : "Có tài khoản chưa đăng nhập trên máy công ty.",
        technical: "",
      };
    }
    const resetCond = allConds.find((c) => c?.id === "quota_reset_at" && typeof c.reason === "string");
    if (resetCond) {
      const at = formatResetTime(resetCond.reason, nowMs);
      if (at) return { text: `Hết hạn mức chạy tự động, dự kiến hồi lại lúc ${at}.`, technical: "" };
    }
    if (allConds.some((c) => c?.id === "quota_unproven_free")) {
      return { text: "Chưa đo được hạn mức an toàn (phiên bản công cụ AI chưa được xác nhận không tốn lượt).", technical: "" };
    }
    if (allConds.some((c) => c?.id === "account_guard")) {
      return { text: "Tài khoản chưa đủ điều kiện đăng nhập và xác nhận $0 trong Máy công ty.", technical: "" };
    }
    const waitCause = String(waitConds.find((c) => c?.id === "wait")?.reason ?? "").trim();
    if (waitCause && Object.hasOwn(WO_WAIT_CAUSE_VI, waitCause)) return { text: WO_WAIT_CAUSE_VI[waitCause], technical: "" };
    return { text: "Chưa đủ 2 hãng đạt ngưỡng hạn mức hoặc chưa đọc được hạn mức.", technical: "" };
  }
  if (Object.hasOwn(STOP_REASON_VI, primaryCode)) return { text: STOP_REASON_VI[primaryCode], technical: "" };
  if (Object.hasOwn(WO_WAIT_CAUSE_VI, primaryCode)) return { text: WO_WAIT_CAUSE_VI[primaryCode], technical: "" };
  return { text: UNKNOWN_STOP_REASON_VI, technical: "" };
}

export function formatStopReason(history, opts = {}) {
  return formatStopReasonDetail(history, opts)?.text ?? "";
}

export function formatRemaining(ms) {
  const safe = Math.max(0, Number(ms) || 0);
  const mins = Math.ceil(safe / 60_000);
  if (mins <= 0) return "Hết giờ";
  const hours = Math.floor(mins / 60);
  const rem = mins % 60;
  if (!hours) return `Còn ${rem} phút`;
  return rem ? `Còn ${hours} giờ ${rem} phút` : `Còn ${hours} giờ`;
}

function formatHoldReason(raw) {
  const text = String(raw ?? "");
  const idx = text.indexOf(":");
  if (idx < 0) return Object.hasOwn(HOLD_PREFIX_VI, text) ? HOLD_PREFIX_VI[text] : "Cần bạn xem trước khi vào lô";
  const rawKind = text.slice(0, idx);
  const kind = Object.hasOwn(HOLD_PREFIX_VI, rawKind) ? HOLD_PREFIX_VI[rawKind] : "Cần bạn xem trước khi vào lô";
  return `${kind}: ${text.slice(idx + 1)}`;
}

function checkSeatPairUi(list, { policy = null, binding = null, api = null } = {}) {
  const usable = (Array.isArray(list) ? list : [])
    .filter((a) => a && a.guard_ok !== false && Object.hasOwn(PROVIDER_VI, a.provider));
  const roleSet = (role) => {
    if (!binding || typeof binding !== "object") return null;
    const ids = [
      ...(Array.isArray(binding[role]) ? binding[role] : []),
      ...(Array.isArray(binding.backup) ? binding.backup : []),
    ];
    return ids.length ? new Set(ids) : null;
  };
  const coderIds = roleSet("coder");
  const auditorIds = roleSet("auditor");
  // Tính theo hãng thật của model (Claude chạy qua gói Google vẫn là Claude), cộng hãng API được phép.
  const vendorsOf = (a, role) => a.vendors?.[role] ?? [a.provider];
  const coders = [...new Set([...usable.filter((a) => !coderIds || coderIds.has(a.account_id)).flatMap((a) => vendorsOf(a, "coder")), ...(api?.writers ?? [])])]
    .filter((p) => !(policy?.ban_write ?? []).includes(p));
  const auditors = [...new Set([...usable.filter((a) => !auditorIds || auditorIds.has(a.account_id)).flatMap((a) => vendorsOf(a, "auditor")), ...(api?.reviewers ?? [])])]
    .filter((p) => !(policy?.ban_review ?? []).includes(p));
  const missing = (policy?.need_vendors ?? []).filter((v) => !coders.includes(v) && !auditors.includes(v));
  // Mức "khác model" do máy chủ xét theo tên model; ở đây chỉ cần có đủ hai vai.
  const rule = policy?.reviewer_rule ?? "other_vendor";
  const pair = rule === "none" ? coders.length > 0 : rule === "other_model" ? coders.length > 0 && auditors.length > 0
    : coders.some((c) => auditors.some((a) => a !== c));
  const ok = !missing.length && pair;
  return { ok, coders, auditors, missing };
}

const maxWosAllowed = (preview) => Math.max(50, preview?.defaults?.max_wos ?? 0);
const maxHoursAllowed = (preview) => Math.max(24, preview?.defaults?.duration_hours ?? 0);
const hasApiSeats = (api) => Boolean(api && (api.writers?.length || api.reviewers?.length));
function apiSeatsText(api) {
  if (!hasApiSeats(api)) return "";
  const part = (list, verb) => (list?.length ? `${verb}: ${list.map(formatProvider).join(", ")}` : "");
  return `Khi gói thuê bao hết hạn mức, đợt này dùng tiền API (${[part(api.writers, "viết"), part(api.reviewers, "rà")].filter(Boolean).join("; ")}), trong trần tiền của bạn.`;
}

function evaluateStartSeats({ preview, checkedMap }) {
  const allAccounts = preview?.accounts ?? [];
  const policy = preview?.policy ?? null;
  const binding = preview?.seat_binding ?? null;
  const banned = (policy?.ban_review ?? []).map(formatProvider).join(", ");
  const api = preview?.api_seats ?? null;
  const available = checkSeatPairUi(allAccounts, { policy, binding, api });
  const confirmedList = allAccounts.filter((acct) => {
    if (acct.guard_ok === false) return false;
    const req = acct.required_checks ?? [];
    const st = checkedMap.get(acct.account_id);
    return acct.overage_mode === "none" || Boolean(st && req.length && req.every((k) => st.get(k) === true));
  });
  const confirmed = checkSeatPairUi(confirmedList, { policy, binding, api });
  if (confirmed.ok) return { ok: true, message: "" };
  if (confirmed.missing.length && confirmed.coders.length && confirmed.auditors.length) {
    return {
      ok: false,
      message: `Luật của dự án bắt buộc có ${confirmed.missing.map(formatProvider).join(", ")}. Hãy tích xác nhận tài khoản của hãng này, hoặc đổi ở Cài đặt, Luật của dự án.`,
    };
  }
  if (!available.ok) {
    if (banned && available.coders.length > 0 && available.auditors.length === 0) {
      return {
        ok: false,
        message: `Thiếu hãng rà: luật của dự án đang cấm ${banned} rà. Cần thêm hãng khác đã đăng nhập và xác nhận $0, hoặc đổi ở Cài đặt, Luật của dự án.`,
      };
    }
    if (available.coders.length === 1 && available.auditors.length === 1 && available.coders[0] === available.auditors[0]) {
      return {
        ok: false,
        message: `Mới có 1 hãng sẵn sàng (${formatProvider(available.coders[0])}). Cần thêm 1 hãng khác đã đăng nhập và xác nhận $0 để viết và rà chéo nhau.`,
      };
    }
    if (available.coders.length === 0 && available.auditors.length > 0) {
      return { ok: false, message: "Thiếu hãng viết sẵn sàng. Hãy kiểm tra đăng nhập và xác nhận $0 trong Máy công ty." };
    }
    if (available.auditors.length === 0 && available.coders.length > 0) {
      return { ok: false, message: "Thiếu hãng rà sẵn sàng. Hãy kiểm tra đăng nhập và xác nhận $0 trong Máy công ty." };
    }
    const banHint = banned ? ` (luật của dự án đang cấm ${banned} rà)` : "";
    return {
      ok: false,
      message: "Chưa đủ tài khoản sẵn sàng: cần ít nhất 1 hãng viết và 1 hãng rà khác nhau "
        + `đã đăng nhập và xác nhận $0 trong Máy công ty${banHint}.`,
    };
  }
  if (confirmed.coders.length === 0 && confirmed.auditors.length === 0) {
    const banHint = banned ? ` (luật của dự án đang cấm ${banned} rà)` : "";
    return {
      ok: false,
      message: `Cần tích xác nhận đã tắt chi thêm cho ít nhất 1 hãng viết và 1 hãng rà khác nhau${banHint}.`,
    };
  }
  if (banned && confirmed.auditors.length === 0) {
    return {
      ok: false,
      message: `Các hãng vừa xác nhận không được rà vì luật của dự án đang cấm ${banned} rà. Hãy tích thêm hãng khác, hoặc đổi ở Cài đặt, Luật của dự án.`,
    };
  }
  if (confirmed.coders.length === 1 && confirmed.auditors.length === 1 && confirmed.coders[0] === confirmed.auditors[0]) {
    return {
      ok: false,
      message: `Mới xác nhận 1 hãng (${formatProvider(confirmed.coders[0])}). Hãy tích xác nhận thêm 1 hãng khác để viết và rà chéo nhau.`,
    };
  }
  if (confirmed.coders.length === 0) {
    return { ok: false, message: "Thiếu hãng viết đã xác nhận tắt chi thêm. Hãy tích xác nhận thêm tài khoản thuộc vai viết." };
  }
  return { ok: false, message: "Thiếu hãng rà đã xác nhận tắt chi thêm. Hãy tích xác nhận thêm tài khoản thuộc vai rà khác hãng." };
}

function accountGuardNote(acct, distro) {
  const reasons = Array.isArray(acct?.guard_reasons) ? acct.guard_reasons : [];
  const short = formatProviderShort(acct?.provider);
  if (reasons.includes("AUTH_NOT_LOGGED_IN") || acct?.auth_state === "logged_out") {
    return distro ? `${short} chưa đăng nhập trên máy ${distro}.` : `${short} chưa đăng nhập trên máy công ty.`;
  }
  if (reasons.includes("OVERAGE_EXPIRED") || reasons.includes("TERMS_EXPIRED")) {
    return "Đã quá hạn kiểm 30 ngày. Mở Máy công ty để xác nhận lại.";
  }
  if (reasons.some((r) => ["OWNER_ATTEST_MISSING", "ACCOUNT_ATTEST_MISSING",
    "ACCOUNT_AUTH_EPOCH_MISMATCH", "ACCOUNT_ATTEST_HOST_MISMATCH"].includes(r))) {
    return "Chưa xác nhận $0 cho phiên hiện tại. Mở Máy công ty để xác nhận.";
  }
  if (reasons.includes("KILL_SWITCH")) return "Tài khoản đang bật khóa khẩn.";
  if (reasons.includes("DISABLED")) return "Tài khoản đang tắt.";
  return "Tài khoản chưa sẵn sàng. Mở Máy công ty để kiểm tra.";
}

function walkElements(root, visit) {
  if (!root || typeof root !== "object") return;
  visit(root);
  const kids = root.children ?? [];
  for (let i = 0; i < kids.length; i++) walkElements(kids[i], visit);
}

function renderDiffBox(el, diffText) {
  const pre = el("pre", { className: "wo-diff auto-diff" });
  const text = typeof diffText === "string" && diffText.trim() ? diffText : "Chưa đọc được phần sửa của việc này.";
  for (const line of text.split("\n")) {
    const cls = line.startsWith("+") && !line.startsWith("+++") ? "diff-add"
      : line.startsWith("-") && !line.startsWith("---") ? "diff-remove" : "";
    pre.append(el("span", { className: cls, textContent: line + "\n" }));
  }
  return pre;
}

export function createAutoUi({
  api, $, el, run, target, errorText = (e) => String(e?.message ?? e),
  confirmFn = (msg) => confirm(msg), onChanged = () => {}, openMachines = () => {},
  doc = typeof document !== "undefined" ? document : null,
  now = () => Date.now(),
}) {
  const CONFIRM_REFRESH_MARGIN_MS = 30_000;
  let enabled = false;
  let stopped = false;
  let busy = false;
  let pollTimer = null;
  let activeTicketId = "";
  let selectedSplitId = "";
  let lastTickets = [];
  let lastTicketsAt = null;
  let lastTicketsSeq = 0;
  let lastDetail = null;
  let lastDetailAt = null;
  let lastDetailSeq = 0;
  let lastReview = null;
  let lastReviewKey = "";
  let reviewMainUnverified = false;
  let lastPanelKey = "";
  let lastLiveKey = "";
  let lastTargetKey = "";
  let pendingPanelRender = false;
  let pendingLiveRender = false;
  let liveBarTicketId = "";
  let liveRemainingEl = null;
  let panelRemainingEl = null;
  let lastMergeBtn = null;
  let lastMergeStaticAllowed = false;
  let lastConfirmWasValid = false;
  let splitOpen = false;
  let splitGroups = new Map();
  let admitSelected = new Set();
  let winBaselineChecked = new Map();
  let winFileInputs = new Map();
  let dialogMode = "";
  let dialogPreview = null;
  let dialogTicket = null;
  let refreshSeq = 0;
  const interactions = new WeakMap();
  const cleanups = [];

  const liveBar = () => $("#auto-live-bar");
  const panel = () => $("#dash-auto-bar");
  const chatBtn = () => $("#chat-auto-open");
  const dialog = () => $("#dash-auto-dialog");
  const dialogForm = () => $("#dash-auto-form");
  const dialogTitle = () => $("#dash-auto-title");
  const dialogBody = () => $("#dash-auto-body");
  const dialogError = () => $("#dash-auto-error");
  const dialogSubmit = () => $("#dash-auto-submit");
  const dialogCancel = () => $("#dash-auto-cancel");

  const currentTarget = () => {
    const t = typeof target === "function" ? target() : null;
    return t?.distro && t?.project ? t : null;
  };
  const targetKeyOf = (t) => (t?.distro && t?.project ? `${t.distro.toLowerCase()}/${t.project}` : "");

  function isInteracting(node, { focusTarget } = {}) {
    if (!node || node.hidden) return false;
    const st = interactions.get(node);
    if (st && (st.focused || st.hovered || st.pointerDown)) return true;
    const active = focusTarget !== undefined ? focusTarget : (doc?.activeElement ?? null);
    if (active && active !== doc?.body && active !== doc?.documentElement
        && (active === node || (typeof node.contains === "function" && node.contains(active)))) {
      return true;
    }
    try {
      if (typeof node.matches === "function" && node.matches(":hover")) return true;
    } catch { /* môi trường test không hỗ trợ :hover */ }
    return false;
  }

  function attachInteraction(node, onIdle) {
    if (!node || typeof node.addEventListener !== "function") return;
    const st = { focused: false, hovered: false, pointerDown: false };
    interactions.set(node, st);
    const flush = (opts) => { if (!isInteracting(node, opts)) onIdle(); };
    const handlers = [
      ["focusin", () => { st.focused = true; }],
      ["focusout", (ev) => {
        const rel = ev?.relatedTarget ?? null;
        st.focused = Boolean(rel && (rel === node || (typeof node.contains === "function" && node.contains(rel))));
        flush({ focusTarget: rel });
      }],
      ["pointerenter", () => { st.hovered = true; }],
      ["mouseenter", () => { st.hovered = true; }],
      ["pointerleave", () => { st.hovered = false; flush(); }],
      ["mouseleave", () => { st.hovered = false; flush(); }],
      ["pointerdown", () => { st.pointerDown = true; }],
      ["pointerup", () => { st.pointerDown = false; flush(); }],
      ["pointercancel", () => { st.pointerDown = false; flush(); }],
    ];
    for (const [ev, fn] of handlers) {
      node.addEventListener(ev, fn);
      if (typeof node.removeEventListener === "function") {
        cleanups.push(() => node.removeEventListener(ev, fn));
      }
    }
  }

  function clearDrafts() {
    admitSelected.clear();
    winBaselineChecked.clear();
    winFileInputs.clear();
    splitGroups.clear();
  }

  function captureDraftInputs(container) {
    const snap = new Map();
    walkElements(container, (node) => {
      const tag = String(node.tagName ?? "").toUpperCase();
      if (!["INPUT", "TEXTAREA", "SELECT"].includes(tag)) return;
      if (node.type === "file") return;
      const name = node.name;
      if (typeof name !== "string" || !name || name.startsWith("admit:") || name === "win_first_baseline") return;
      snap.set(name, {
        isCheck: node.type === "checkbox" || node.type === "radio",
        checked: Boolean(node.checked),
        value: node.value,
      });
    });
    return snap;
  }

  function restoreDraftInputs(container, snap) {
    if (!snap || !snap.size) return;
    walkElements(container, (node) => {
      const tag = String(node.tagName ?? "").toUpperCase();
      if (!["INPUT", "TEXTAREA", "SELECT"].includes(tag) || node.type === "file") return;
      const saved = typeof node.name === "string" ? snap.get(node.name) : null;
      if (!saved) return;
      if (saved.isCheck) node.checked = saved.checked;
      else if (saved.value !== undefined) node.value = saved.value;
    });
  }

  function confirmValid(review) {
    if (!review?.confirm) return false;
    const exp = review.confirm_expires_at;
    if (exp == null) return true;
    return Number.isFinite(Number(exp)) && now() < Number(exp);
  }

  function confirmExpiringSoon(review) {
    if (!review?.confirm) return false;
    const exp = review.confirm_expires_at;
    if (exp == null) return false;
    return !Number.isFinite(Number(exp)) || now() >= Number(exp) - CONFIRM_REFRESH_MARGIN_MS;
  }

  function reviewMainStale(detail, review) {
    return Boolean(detail?.current_main && review?.main && detail.current_main !== review.main);
  }

  function effectiveRemainingMs(detail) {
    if (!detail) return null;
    if (Number.isFinite(Number(detail.remaining_ms))) {
      const elapsed = detail === lastDetail && Number.isFinite(lastDetailAt) ? Math.max(0, now() - lastDetailAt) : 0;
      return Math.max(0, Number(detail.remaining_ms) - elapsed);
    }
    if (Number.isFinite(Number(detail.deadline))) return Math.max(0, Number(detail.deadline) - now());
    return null;
  }

  function isTicketExpired(detail) {
    const rem = effectiveRemainingMs(detail);
    return rem !== null && rem <= 0;
  }

  function hasActiveBatchAuth(detail) {
    const auth = detail?.batch_review_auth;
    if (!auth?.active) return false;
    if (Number.isFinite(Number(auth.remaining_ms))) {
      const elapsed = detail === lastDetail && Number.isFinite(lastDetailAt) ? Math.max(0, now() - lastDetailAt) : 0;
      return Number(auth.remaining_ms) - elapsed > 0;
    }
    if (Number.isFinite(Number(auth.deadline))) return now() < Number(auth.deadline);
    return true;
  }

  function isWaitingItemStale(detail, item) {
    if (typeof item?.stale === "boolean") return item.stale;
    return Boolean(detail?.group_head && item?.base && item.base !== detail.group_head && item.head !== detail.group_head);
  }

  function effectiveSummaryRemainingMs(summary) {
    if (!summary) return null;
    if (Number.isFinite(Number(summary.remaining_ms))) {
      const elapsed = Number.isFinite(lastTicketsAt) ? Math.max(0, now() - lastTicketsAt) : 0;
      return Math.max(0, Number(summary.remaining_ms) - elapsed);
    }
    if (Number.isFinite(Number(summary.deadline))) return Math.max(0, Number(summary.deadline) - now());
    return null;
  }

  function latestTicketState(ticketId, fallback = null) {
    const summary = lastTickets.find((t) => t.id === ticketId) ?? null;
    if (lastDetail?.id === ticketId && lastDetailSeq >= lastTicketsSeq) return lastDetail;
    return summary ?? fallback;
  }

  function latestRemainingForTicket(ticketId) {
    const state = latestTicketState(ticketId);
    if (!state) return null;
    return state === lastDetail ? effectiveRemainingMs(state) : effectiveSummaryRemainingMs(state);
  }

  function updateCountdowns() {
    // C1202-207: gắn đồng hồ của thanh toàn cục với đúng liveBarTicketId đang hiển thị (không nhảy sang phiếu khác khi hoãn vẽ).
    if (liveRemainingEl && liveBarTicketId) {
      const rem = latestRemainingForTicket(liveBarTicketId);
      if (rem !== null) {
        const nextText = formatRemaining(rem);
        if (liveRemainingEl.textContent !== nextText) liveRemainingEl.textContent = nextText;
      }
    }
    const panelTicketId = panelLiveCtrl?.ticketId ?? lastDetail?.id ?? "";
    if (panelRemainingEl && panelTicketId) {
      const rem = latestRemainingForTicket(panelTicketId);
      if (rem !== null) {
        const nextText = formatRemaining(rem);
        if (panelRemainingEl.textContent !== nextText) panelRemainingEl.textContent = nextText;
      }
    }
    if (lastMergeBtn) {
      const validNow = !reviewMainUnverified && confirmValid(lastReview) && !reviewMainStale(lastDetail, lastReview);
      lastMergeBtn.disabled = !(lastMergeStaticAllowed && validNow);
      lastConfirmWasValid = validNow;
    }
  }

  function openMachinesView() {
    const dlg = dialog();
    if (dlg?.open) dlg.close();
    openMachines();
  }

  function makeMachinesButton() {
    const btn = el("button", { type: "button", className: "small", textContent: "Mở Máy công ty" });
    btn.onclick = () => { openMachinesView(); };
    return btn;
  }

  function hideAll() {
    const lb = liveBar(); if (lb) { lb.hidden = true; lb.replaceChildren(); }
    const pn = panel(); if (pn) { pn.hidden = true; pn.replaceChildren(); }
    const cb = chatBtn(); if (cb) cb.hidden = true;
    const dlg = dialog(); if (dlg?.open) dlg.close();
    liveRemainingEl = null;
    liveBarTicketId = "";
    panelRemainingEl = null;
    panelLiveCtrl = null;
    lastMergeBtn = null;
    lastMergeStaticAllowed = false;
    lastConfirmWasValid = false;
    reviewMainUnverified = false;
    lastPanelKey = "";
    lastLiveKey = "";
    pendingPanelRender = false;
    pendingLiveRender = false;
  }

  function clearPoll() {
    clearTimeout(pollTimer);
    pollTimer = null;
  }

  function schedulePoll(ms) {
    clearPoll();
    if (!enabled || stopped) return;
    pollTimer = setTimeout(() => { void refresh({ quiet: true }); }, ms);
  }

  function setDialogError(msg) {
    const p = dialogError();
    if (!p) return;
    const hasMsg = typeof msg === "string" ? Boolean(msg) : Boolean(msg?.text);
    renderRichError(el, p, msg ?? "");
    p.hidden = !hasMsg;
  }

  function renderAccountChecks(accounts, checkedMap, { distro = "", missingAccounts = [], onChange = null } = {}) {
    const box = el("div", { className: "auto-block" },
      el("h3", { textContent: "Xác nhận từng tài khoản đã tắt chi thêm" }),
      el("p", {
        className: "note",
        textContent: "Ứng dụng không tự đọc được công tắc tính phí ngoài gói ở phía nhà cung cấp. Bạn xác nhận cho từng tài khoản dùng trong lô:",
      }),
    );
    const list = Array.isArray(accounts) ? accounts : [];
    const missing = Array.isArray(missingAccounts) ? missingAccounts : [];
    if (!list.length && !missing.length) {
      box.append(
        el("p", { className: "warn", textContent: "Chưa thấy tài khoản nào gắn cho dự án này." }),
        el("div", { className: "toolbar auto-actions" }, makeMachinesButton()),
      );
      return box;
    }
    for (const acct of list) {
      const card = el("div", { className: "auto-acct-card" });
      const title = `${formatProvider(acct.provider)}${acct.label ? " · " + acct.label : ""}`;
      const unready = acct.guard_ok === false;
      card.append(el("div", { className: "auto-acct-head" },
        el("strong", { textContent: title }),
        unready
          ? el("span", { className: "badge warn", textContent: "Chưa sẵn sàng" })
          : el("span", { className: "note", textContent: acct.overage_mode === "none" ? "Không cần xác nhận"
            : acct.overage_remembered ? "Đã xác nhận cho dự án" : acct.overage_acked ? "Đã xác nhận gần đây" : "Cần xác nhận" }),
      ));
      if (unready) {
        card.append(
          el("p", { className: "warn", textContent: accountGuardNote(acct, distro) }),
          el("div", { className: "toolbar auto-actions" }, makeMachinesButton()),
        );
      }
      const checks = acct.overage_mode === "none" ? [] : acct.required_checks ?? [];
      if (!checkedMap.has(acct.account_id)) {
        checkedMap.set(acct.account_id, new Map(acct.overage_remembered && !unready ? checks.map((key) => [key, true]) : []));
      }
      const stateMap = checkedMap.get(acct.account_id);
      if (acct.overage_mode === "none" && !unready) card.append(el("p", { className: "note", textContent: "Luật của dự án đặt là không hỏi." }));
      for (const key of checks) {
        const cb = el("input", {
          type: "checkbox", name: `ack:${acct.account_id}:${key}`,
          checked: !unready && stateMap.get(key) === true, disabled: unready,
        });
        cb.onchange = () => {
          stateMap.set(key, cb.checked);
          onChange?.();
        };
        card.append(el("label", { className: `auto-check${unready ? " auto-wo-disabled" : ""}` }, cb, el("span", { textContent: CHECK_VI[key] ?? key })));
      }
      box.append(card);
    }
    for (const item of missing) {
      const msg = typeof item?.message === "string" && item.message.trim()
        ? item.message.trim()
        : `${formatProviderShort(item?.provider)} chưa đăng nhập trên máy ${distro || "công ty"}`;
      box.append(el("div", { className: "auto-acct-card" },
        el("div", { className: "auto-acct-head" },
          el("strong", { textContent: formatProvider(item?.provider) }),
          el("span", { className: "badge warn", textContent: "Chưa đăng nhập" }),
        ),
        el("p", { className: "warn", textContent: msg }),
        el("div", { className: "toolbar auto-actions" }, makeMachinesButton()),
      ));
    }
    return box;
  }

  function buildOverageAcks(accounts, checkedMap) {
    const acks = {};
    for (const acct of accounts) {
      if (acct.guard_ok === false) continue;
      const req = acct.required_checks ?? [];
      const stateMap = checkedMap.get(acct.account_id);
      const skip = acct.overage_mode === "none";
      if (!skip && (!stateMap || !req.length || !req.every((k) => stateMap.get(k) === true))) continue;
      acks[acct.account_id] = {
        account_id: acct.account_id,
        provider: acct.provider,
        auth_epoch: acct.auth_epoch,
        workspace: acct.workspace,
        ...(skip ? {} : { checks: Object.fromEntries(req.map((k) => [k, true])) }),
      };
    }
    return acks;
  }

  function renderStartForm(preview, missingAccounts = []) {
    const body = dialogBody();
    if (!body) return;
    body.replaceChildren();
    setDialogError("");
    const title = dialogTitle();
    if (title) title.textContent = `Chạy cả loạt · ${preview.project}`;
    const submit = dialogSubmit();
    if (submit) {
      submit.textContent = "Bắt đầu chạy cả loạt";
      submit.disabled = true;
    }

    if (!preview.project_ok) {
      body.append(el("div", { className: "warn-box", textContent: preview.project_reason || "Dự án chưa đủ điều kiện chạy tự động." }));
    }

    const goalInput = el("input", {
      type: "text", name: "goal", required: true, maxLength: 240,
      value: `Hoàn tất các việc đã chọn cho ${preview.project}`,
      placeholder: "Ghi ngắn gọn mục tiêu của lô này",
    });
    const maxWosInput = el("input", {
      type: "number", name: "max_wos", min: 1, max: maxWosAllowed(preview), step: 1,
      value: String(preview.defaults?.max_wos ?? 10),
    });
    const hoursInput = el("input", {
      type: "number", name: "duration_hours", min: 0.25, max: maxHoursAllowed(preview), step: 0.25,
      value: String(preview.defaults?.duration_hours ?? 8),
    });
    body.append(
      el("div", { className: "auto-block" },
        el("label", { className: "auto-field" },
          el("span", { textContent: "Mục tiêu của đợt chạy" }),
          goalInput,
        ),
        el("div", { className: "auto-limits" },
          el("label", { className: "auto-field" }, el("span", { textContent: "Số việc tối đa" }), maxWosInput),
          el("label", { className: "auto-field" }, el("span", { textContent: "Giới hạn số giờ" }), hoursInput),
        ),
      ),
    );

    const woBox = el("div", { className: "auto-block" },
      el("h3", { textContent: "Chọn các việc muốn chạy" }),
    );
    const woSelected = new Set();
    if (!preview.wos.length) {
      woBox.append(el("p", { className: "note", textContent: "Chưa có việc nào chờ chạy trong dự án này." }));
    } else {
      for (const wo of preview.wos) {
        const cb = el("input", {
          type: "checkbox", name: "wo_id", value: wo.wo_id,
          disabled: !wo.eligible, checked: wo.eligible,
        });
        if (wo.eligible) woSelected.add(wo.wo_id);
        cb.onchange = () => {
          if (cb.checked) woSelected.add(wo.wo_id);
          else woSelected.delete(wo.wo_id);
        };
        const row = el("label", { className: `auto-wo-pick${wo.eligible ? "" : " auto-wo-disabled"}` },
          cb,
          el("span", { className: "auto-wo-pick-text" },
            el("strong", { textContent: wo.title || wo.wo_id }),
            el("span", { className: "note", textContent: wo.eligible ? `Mã: ${wo.wo_id}` : (wo.reason || "Không được phép chạy tự động.") }),
          ),
        );
        woBox.append(row);
      }
    }
    body.append(woBox);

    const checkedMap = new Map();
    const seatNotice = el("div", { className: "warn-box auto-seat-notice", hidden: true });
    const syncStartReady = () => {
      const seatCheck = evaluateStartSeats({ preview, checkedMap });
      seatNotice.textContent = seatCheck.ok ? "" : seatCheck.message;
      seatNotice.hidden = seatCheck.ok;
      if (submit) submit.disabled = busy || !preview.project_ok || !seatCheck.ok;
      return seatCheck;
    };
    body.append(renderAccountChecks(preview.accounts ?? [], checkedMap, {
      distro: preview.distro, missingAccounts, onChange: syncStartReady,
    }));
    body.append(seatNotice);
    const apiText = apiSeatsText(preview.api_seats);
    if (apiText) body.append(el("p", { className: "note", textContent: apiText }));

    dialogPreview = { preview, goalInput, maxWosInput, hoursInput, woSelected, checkedMap, syncStartReady };
    syncStartReady();
  }

  function renderResumeForm(detail) {
    const body = dialogBody();
    if (!body) return;
    body.replaceChildren();
    setDialogError("");
    const title = dialogTitle();
    if (title) title.textContent = `Chạy tiếp phiếu · ${detail.project}`;
    const submit = dialogSubmit();
    if (submit) {
      submit.textContent = "Xác nhận chạy tiếp";
      submit.disabled = false;
    }

    body.append(
      el("div", { className: "auto-block" },
        el("p", {
          className: "note",
          textContent: `Thời gian còn lại: ${formatRemaining(detail.remaining_ms)} · Đã mở ${detail.started_count}/${detail.max_wos} việc.`,
        }),
        el("p", { className: "note", textContent: `Phạm vi tệp: ${(detail.paths ?? []).join(", ") || "theo từng việc"}` }),
      ),
    );

    const list = el("ul", { className: "auto-wo-list" });
    for (const w of detail.wos ?? []) {
      const st = formatWoStatus(w.status);
      list.append(el("li", {
        textContent: `${w.title || w.wo_id} — ${st} (đã rà ${w.reviews_used ?? 0}/${detail.review_rounds ?? 3} lượt)`,
      }));
    }
    body.append(el("div", { className: "auto-block" }, el("h3", { textContent: "Danh sách việc trong phiếu" }), list));

    const checkedMap = new Map();
    body.append(renderAccountChecks(detail.accounts ?? [], checkedMap, { distro: detail.distro }));

    dialogTicket = { detail, checkedMap };
  }

  async function openStartModal() {
    if (!enabled || stopped) return;
    const tgt = currentTarget();
    if (!tgt) return;
    const dlg = dialog();
    if (!dlg) return;
    dialogMode = "start";
    dialogPreview = null;
    setDialogError("");
    const body = dialogBody();
    if (body) body.replaceChildren(el("p", { className: "note", textContent: "Đang kiểm tra danh sách việc và tài khoản…" }));
    if (dialogSubmit()) dialogSubmit().disabled = true;
    dlg.showModal();
    try {
      const prep = await api("POST", "/api/auto/prepare-accounts", { distro: tgt.distro, project: tgt.project });
      if (stopped || !dlg.open || dialogMode !== "start") return;
      const q = `distro=${encodeURIComponent(tgt.distro)}&project=${encodeURIComponent(tgt.project)}`;
      const preview = await api("GET", `/api/auto/preview?${q}`);
      if (stopped || !dlg.open || dialogMode !== "start") return;
      renderStartForm(preview, prep?.missing_accounts ?? []);
    } catch (error) {
      setDialogError(formatV03Error(error, { actionLabel: "Chạy cả loạt" }) ?? errorText(error));
    }
  }

  function renderBatchAuthForm(detail) {
    const body = dialogBody();
    if (!body) return;
    body.replaceChildren();
    setDialogError("");
    const title = dialogTitle();
    if (title) title.textContent = `Cấp quyền kiểm tra/tách lô · ${detail.project}`;
    const submit = dialogSubmit();
    if (submit) {
      submit.textContent = "Cấp quyền kiểm tra/tách lô";
      submit.disabled = false;
    }
    const hoursInput = el("input", { type: "number", name: "duration_hours", min: "0.25", max: "24", step: "0.25", value: "8" });
    body.append(
      el("div", { className: "auto-block" },
        el("p", {
          className: "note",
          textContent: "Lượt cấp quyền này có hạn riêng (tối đa 24 giờ) chỉ để kiểm tra lại bản ghép hoặc tách lô đã gom, không chạy việc mới.",
        }),
        el("label", { className: "auto-field" }, el("span", { textContent: "Thời hạn quyền kiểm tra/tách lô (giờ)" }), hoursInput),
      ),
    );
    const checkedMap = new Map();
    body.append(renderAccountChecks(detail.accounts ?? [], checkedMap, { distro: detail.distro }));
    dialogTicket = { detail, checkedMap, hoursInput };
  }

  async function openBatchAuthModal(detail) {
    if (!enabled || stopped || !detail) return;
    const dlg = dialog();
    if (!dlg) return;
    dialogMode = "batch_auth";
    dialogTicket = null;
    setDialogError("");
    renderBatchAuthForm(detail);
    dlg.showModal();
  }

  async function openResumeModal(detail) {
    if (!enabled || stopped || !detail) return;
    const dlg = dialog();
    if (!dlg) return;
    dialogMode = "resume";
    dialogTicket = null;
    setDialogError("");
    renderResumeForm(detail);
    dlg.showModal();
  }

  async function handleDialogSubmit(ev) {
    ev.preventDefault();
    if (!enabled || stopped || busy) return;
    setDialogError("");
    if (dialogMode === "start" && dialogPreview) {
      const { preview, goalInput, maxWosInput, hoursInput, woSelected, checkedMap, syncStartReady } = dialogPreview;
      if (!preview.project_ok) { setDialogError(preview.project_reason || "Dự án chưa đủ điều kiện chạy tự động."); return; }
      const seatCheck = syncStartReady ? syncStartReady() : evaluateStartSeats({ preview, checkedMap });
      if (!seatCheck.ok) { setDialogError(seatCheck.message); return; }
      const woIds = [...woSelected];
      if (!woIds.length) { setDialogError("Hãy tích chọn ít nhất một việc để chạy."); return; }
      const acks = buildOverageAcks(preview.accounts ?? [], checkedMap);
      const goal = goalInput.value.trim();
      const maxWos = Number(maxWosInput.value);
      const durationHours = Number(hoursInput.value);
      if (!goal) { setDialogError("Hãy nhập ngắn gọn mục tiêu của đợt chạy."); return; }
      if (!Number.isInteger(maxWos) || maxWos < 1 || maxWos > maxWosAllowed(preview)) { setDialogError(`Số việc tối đa phải từ 1 đến ${maxWosAllowed(preview)}.`); return; }
      if (!Number.isFinite(durationHours) || durationHours < 0.25 || durationHours > maxHoursAllowed(preview)) {
        setDialogError(`Số giờ chạy phải từ 0.25 đến ${maxHoursAllowed(preview)} giờ.`);
        return;
      }
      busy = true;
      if (dialogSubmit()) dialogSubmit().disabled = true;
      try {
        const res = await api("POST", "/api/auto/start", {
          id: preview.suggested_id, distro: preview.distro, project: preview.project,
          goal, wo_ids: woIds,
          max_wos: maxWos, duration_hours: durationHours,
          overage_acks: acks, confirm: preview.suggested_id,
        });
        activeTicketId = res.id;
        dialog()?.close();
        await refresh();
        onChanged();
      } catch (error) {
        setDialogError(formatV03Error(error, { actionLabel: "Bắt đầu chạy cả loạt" }) ?? errorText(error));
      } finally {
        busy = false;
        if (dialogPreview?.syncStartReady) dialogPreview.syncStartReady();
        else if (dialogSubmit()) dialogSubmit().disabled = false;
      }
      return;
    }

    if (dialogMode === "batch_auth" && dialogTicket) {
      const { detail, checkedMap, hoursInput } = dialogTicket;
      const durationHours = Number(hoursInput?.value ?? 8);
      if (!Number.isFinite(durationHours) || durationHours < 0.25 || durationHours > 24) {
        setDialogError("Thời hạn quyền phải từ 0.25 đến 24 giờ.");
        return;
      }
      const acks = buildOverageAcks(detail.accounts ?? [], checkedMap);
      if (!Object.keys(acks).length && !detail.api_seats?.reviewers?.length) {
        setDialogError("Hãy tích xác nhận đã tắt chi thêm cho ít nhất một tài khoản rà hợp lệ.");
        return;
      }
      busy = true;
      if (dialogSubmit()) dialogSubmit().disabled = true;
      try {
        await api("POST", `/api/auto/${encodeURIComponent(detail.id)}/batch-auth`, {
          confirm: detail.id, duration_hours: durationHours, overage_acks: acks,
        });
        dialog()?.close();
        lastReviewKey = "";
        await refresh();
        onChanged();
      } catch (error) {
        setDialogError(formatV03Error(error, { actionLabel: dialogSubmit()?.textContent || "Cấp quyền kiểm tra/tách lô" }) ?? errorText(error));
      } finally {
        busy = false;
        if (dialogSubmit()) dialogSubmit().disabled = false;
      }
      return;
    }

    if (dialogMode === "resume" && dialogTicket) {
      const { detail, checkedMap } = dialogTicket;
      const acks = buildOverageAcks(detail.accounts ?? [], checkedMap);
      if (!Object.keys(acks).length && (detail.accounts ?? []).length && !hasApiSeats(detail.api_seats)) {
        setDialogError("Hãy tích xác nhận đã tắt chi thêm cho tài khoản dùng trong lô.");
        return;
      }
      busy = true;
      if (dialogSubmit()) dialogSubmit().disabled = true;
      try {
        await api("POST", `/api/auto/${encodeURIComponent(detail.id)}/resume`, {
          confirm: detail.id, overage_acks: acks,
        });
        dialog()?.close();
        await refresh();
        onChanged();
      } catch (error) {
        setDialogError(formatV03Error(error, { actionLabel: "Chạy tiếp" }) ?? errorText(error));
      } finally {
        busy = false;
        if (dialogSubmit()) dialogSubmit().disabled = false;
      }
    }
  }

  function liveRenderKey(running) {
    if (!enabled) return "off";
    if (!running) return "none";
    const live = running.live ?? {};
    return JSON.stringify([
      running.id, running.project, running.goal,
      live.wo_id, live.wo_title, live.provider, live.account_id, live.account_label, live.step,
    ]);
  }

  let panelLiveCtrl = null;

  // C1202-06 & C1202-207: đồng bộ ngay nhãn trạng thái, nút "Dừng ngay"/"Chạy tiếp" và đồng hồ trên thẻ phiếu
  // theo trạng thái mới nhất của đúng ticketId (kể cả khi chi tiết còn cũ running:false, API chậm hoặc thẻ/thanh hoãn vẽ).
  function syncPanelLiveControls() {
    if (!panelLiveCtrl) return;
    const {
      detail, ticketId, metaEl, titleEl, badgeEl, commitsEl, actionsEl, reloadBtn, stopBtn, resumeBtn, remainingEl,
    } = panelLiveCtrl;
    const state = latestTicketState(ticketId, detail);
    const isRunning = Boolean(state.running);
    const nextBadge = formatTicketStatus(state.status, { running: isRunning });
    if (badgeEl.textContent !== nextBadge) badgeEl.textContent = nextBadge;
    if (state.commits_count != null && state.total_wos != null) {
      const nextCommits = `${state.commits_count}/${state.total_wos} việc đã vào lô`;
      if (commitsEl.textContent !== nextCommits) commitsEl.textContent = nextCommits;
    }
    const onLiveBar = Boolean(isRunning && liveBarTicketId && liveBarTicketId === ticketId);
    const nextMode = !isRunning ? "stopped" : onLiveBar ? "running_on_bar" : "running_panel";
    if (panelLiveCtrl.mode === nextMode) return;
    panelLiveCtrl.mode = nextMode;
    if (nextMode === "running_on_bar") {
      panelRemainingEl = null;
      metaEl.replaceChildren(titleEl, badgeEl, commitsEl);
      actionsEl.replaceChildren(reloadBtn);
    } else if (nextMode === "running_panel") {
      panelRemainingEl = remainingEl;
      const rem = latestRemainingForTicket(ticketId);
      if (rem !== null) remainingEl.textContent = formatRemaining(rem);
      metaEl.replaceChildren(titleEl, badgeEl, remainingEl, commitsEl);
      actionsEl.replaceChildren(stopBtn, reloadBtn);
    } else {
      panelRemainingEl = remainingEl;
      const rem = latestRemainingForTicket(ticketId);
      if (rem !== null) remainingEl.textContent = formatRemaining(rem);
      metaEl.replaceChildren(titleEl, badgeEl, remainingEl, commitsEl);
      actionsEl.replaceChildren(resumeBtn, reloadBtn);
    }
  }

  function renderLiveBar({ force = false } = {}) {
    const bar = liveBar();
    if (!bar) return;
    const summary = lastTickets.find((t) => latestTicketState(t.id, t).running);
    const state = summary ? latestTicketState(summary.id, summary) : null;
    // Danh sách cung cấp thông tin lượt đang chạy cho thanh toàn cục. Chi tiết có thể chỉ cập nhật trạng thái phiếu.
    const running = state && summary.running ? { ...state, live: summary.live } : state;
    const nextKey = liveRenderKey(running);
    if (nextKey === lastLiveKey) {
      pendingLiveRender = false;
      syncPanelLiveControls();
      updateCountdowns();
      return;
    }
    if (!force && lastLiveKey && isInteracting(bar) && latestTicketState(liveBarTicketId)?.running) {
      pendingLiveRender = true;
      syncPanelLiveControls();
      updateCountdowns();
      return;
    }
    pendingLiveRender = false;
    lastLiveKey = nextKey;
    if (!enabled || !running) {
      liveBarTicketId = "";
      bar.hidden = true;
      bar.replaceChildren();
      liveRemainingEl = null;
      syncPanelLiveControls();
      return;
    }
    liveBarTicketId = running.id;
    bar.hidden = false;
    const live = running.live ?? {};
    const who = live.provider
      ? `${formatProvider(live.provider)}${live.account_label ? " (" + live.account_label + ")" : live.account_id ? " (" + live.account_id + ")" : ""}`
      : "Đang chọn AI";
    const stopBtn = el("button", { type: "button", className: "danger auto-stop-big", textContent: "Dừng ngay" });
    stopBtn.onclick = () => run(async () => {
      stopBtn.disabled = true;
      try {
        await api("POST", `/api/auto/${encodeURIComponent(running.id)}/stop`, {});
        await refresh();
        onChanged();
      } finally { stopBtn.disabled = false; }
    });
    liveRemainingEl = el("span", { className: "auto-remaining", textContent: formatRemaining(running.remaining_ms) });
    bar.replaceChildren(
      el("div", { className: "auto-live-info" },
        el("div", { className: "auto-live-title" },
          el("span", { className: "chip warn", textContent: "Đang chạy cả loạt" }),
          el("strong", { textContent: live.wo_title || running.goal || running.id }),
        ),
        el("div", { className: "auto-live-meta" },
          el("span", { textContent: `Dự án: ${running.project}` }),
          el("span", { textContent: `AI: ${who}` }),
          el("span", { textContent: `Bước: ${live.step || "Đang xử lý"}` }),
          liveRemainingEl,
        ),
      ),
      stopBtn,
    );
    syncPanelLiveControls();
    updateCountdowns();
  }

  function renderWaitingOwner(detail) {
    const items = detail.waiting_owner ?? [];
    if (!items.length) return null;
    const itemKey = (item) => {
      const stale = isWaitingItemStale(detail, item);
      return `${detail.id}:${item.wo_id}:${item.head ?? ""}:${item.base ?? ""}:${item.diff_hash ?? ""}:${stale ? "stale" : "fresh"}`;
    };
    const validKeys = new Set(items.filter((it) => !isWaitingItemStale(detail, it)).map(itemKey));
    for (const k of [...admitSelected]) if (!validKeys.has(k)) admitSelected.delete(k);
    const selected = new Map();
    const box = el("section", { className: "auto-subpanel", "aria-label": "Chờ bạn" },
      el("h3", { textContent: `Chờ bạn (${items.length})` }),
      el("p", {
        className: "note",
        textContent: "Các việc này chạm tệp nhạy cảm hoặc bài kiểm tra có sẵn. Xem kỹ phần sửa bên dưới, tích chọn rồi bấm \"Cho vào lô\".",
      }),
    );
    const admitBtn = el("button", { type: "button", className: "primary", textContent: "Cho vào lô", disabled: true });
    for (const item of items) {
      const stale = isWaitingItemStale(detail, item);
      const k = itemKey(item);
      const checked = !stale && admitSelected.has(k);
      if (checked) selected.set(item.wo_id, item);
      const cb = el("input", { type: "checkbox", name: `admit:${item.wo_id}`, checked, disabled: stale || detail.running });
      cb.onchange = () => {
        if (stale) { cb.checked = false; return; }
        if (cb.checked) {
          admitSelected.add(k);
          selected.set(item.wo_id, item);
        } else {
          admitSelected.delete(k);
          selected.delete(item.wo_id);
        }
        admitBtn.disabled = selected.size === 0 || detail.running;
      };
      const staleNote = stale
        ? el("p", {
          className: "warn",
          textContent: "Nhánh gom đã tiến thêm từ lúc việc này được kiểm tra. Bấm \"Chạy tiếp\" để dựng và rà lại trên mốc mới trước khi cho vào lô.",
        })
        : "";
      const files = (item.sensitive_files ?? []).length
        ? el("p", { className: "warn", textContent: `Tệp nhạy cảm: ${item.sensitive_files.join(", ")}` })
        : "";
      const reasons = (item.reasons ?? []).length
        ? el("ul", { className: "auto-reasons" }, ...item.reasons.map((r) => el("li", { textContent: formatHoldReason(r) })))
        : "";
      const card = el("div", { className: "auto-hold-card" },
        el("label", { className: "auto-check" }, cb, el("strong", { textContent: item.title || item.wo_id })),
        staleNote,
        files,
        reasons,
        renderDiffBox(el, item.diff),
      );
      box.append(card);
    }
    admitBtn.disabled = selected.size === 0 || detail.running;
    admitBtn.onclick = () => run(async () => {
      if (!selected.size || detail.running) return;
      admitBtn.disabled = true;
      try {
        for (const item of selected.values()) {
          if (isWaitingItemStale(detail, item)) continue;
          await api("POST", `/api/auto/${encodeURIComponent(detail.id)}/admit`, {
            wo_id: item.wo_id, head: item.head, base: item.base, diff_hash: item.diff_hash,
            confirm: `${detail.id}:${item.wo_id}@${item.head}`,
          });
          admitSelected.delete(itemKey(item));
        }
        lastReviewKey = "";
        await refresh();
        onChanged();
      } finally { admitBtn.disabled = selected.size === 0; }
    });
    box.append(el("div", { className: "toolbar auto-actions" }, admitBtn));
    return box;
  }

  function renderSplitSection(detail) {
    const commits = detail.commits ?? [];
    if (commits.length < 2) return null;
    const box = el("div", { className: "auto-split-box" },
      el("h4", { textContent: "Tách lô để đưa vào bản chính từng phần" }),
      el("p", { className: "note", textContent: "Chọn mỗi việc thuộc Lô 1 hay Lô 2. Mỗi lô tách sẽ chạy kiểm tra lại và cần AI hãng khác rà." }),
    );
    for (const c of commits) {
      if (!splitGroups.has(c.wo_id)) splitGroups.set(c.wo_id, "1");
      const sel = el("select", { name: `split:${c.wo_id}`, "aria-label": `Nhóm tách cho ${c.wo_id}` },
        el("option", { value: "1", textContent: "Lô 1", selected: splitGroups.get(c.wo_id) === "1" }),
        el("option", { value: "2", textContent: "Lô 2", selected: splitGroups.get(c.wo_id) === "2" }),
      );
      sel.value = splitGroups.get(c.wo_id);
      sel.onchange = () => { splitGroups.set(c.wo_id, sel.value); };
      const woObj = (detail.wos ?? []).find((w) => w.wo_id === c.wo_id);
      box.append(el("div", { className: "auto-split-row" },
        el("span", { textContent: `${woObj?.title || c.wo_id} (viết: ${(c.writers ?? []).map(formatProvider).join(", ") || "chưa ghi nhận"})` }),
        sel,
      ));
    }
    const splitSubmit = el("button", { type: "button", className: "primary", textContent: "Tạo lô tách" });
    splitSubmit.onclick = () => run(async () => {
      const curDetail = lastDetail ?? detail;
      if (isTicketExpired(curDetail) && !hasActiveBatchAuth(curDetail)) {
        renderPanel({ force: true });
        await openBatchAuthModal(curDetail);
        return;
      }
      const g1 = commits.filter((c) => (splitGroups.get(c.wo_id) ?? "1") === "1").map((c) => c.wo_id);
      const g2 = commits.filter((c) => splitGroups.get(c.wo_id) === "2").map((c) => c.wo_id);
      const groups = [g1, g2].filter((g) => g.length);
      if (groups.length < 2) throw new Error("Hãy chia việc sang cả Lô 1 và Lô 2 trước khi tách.");
      splitSubmit.disabled = true;
      try {
        await api("POST", `/api/auto/${encodeURIComponent(curDetail.id)}/split`, { groups, confirm: curDetail.id });
        splitOpen = false;
        selectedSplitId = "s1";
        lastReviewKey = "";
        await refresh();
        onChanged();
      } finally { splitSubmit.disabled = false; }
    });
    const splitCancel = el("button", { type: "button", textContent: "Đóng khung tách lô" });
    splitCancel.onclick = () => { splitOpen = false; renderPanel({ force: true }); };
    box.append(el("div", { className: "toolbar auto-actions" }, splitSubmit, splitCancel));
    return box;
  }

  function renderEndSummary(detail, review) {
    const box = el("section", { className: "auto-subpanel", "aria-label": "Tổng kết lô" },
      el("h3", { textContent: "Tổng kết lô" }),
    );
    const activeSplits = (detail.splits ?? []).filter((s) => !s.merged);
    if (activeSplits.length) {
      const tabs = el("div", { className: "toolbar auto-actions" });
      for (const sp of detail.splits) {
        const b = el("button", {
          type: "button",
          className: selectedSplitId === sp.split_id ? "primary" : "",
          textContent: `Lô ${sp.split_id.toUpperCase()} (${sp.wos.length} việc)${sp.merged ? " · Đã ghép" : ""}`,
        });
        b.onclick = () => run(async () => {
          selectedSplitId = sp.split_id;
          lastReviewKey = "";
          await refresh();
        });
        tabs.append(b);
      }
      box.append(tabs);
    }

    const activeSplit = selectedSplitId ? (detail.splits ?? []).find((s) => s.split_id === selectedSplitId) : null;
    const commits = activeSplit
      ? (detail.commits ?? []).filter((c) => activeSplit.wos.includes(c.wo_id))
      : (detail.commits ?? []);

    box.append(el("p", {
      textContent: `Đã gom ${commits.length} việc vào lô (tổng ${detail.total_wos} việc trong phiếu).`,
    }));

    if (commits.length) {
      const ul = el("ul", { className: "auto-wo-list" });
      for (const c of commits) {
        const woObj = (detail.wos ?? []).find((w) => w.wo_id === c.wo_id);
        const writers = (c.writers ?? []).map(formatProvider).join(", ") || "chưa ghi nhận";
        const revProv = activeSplit?.reviewer ?? c.reviewer ?? null;
        const revModel = activeSplit?.reviewer ? activeSplit.reviewer_model : c.reviewer_model;
        const reviewer = revProv ? (revModel ? seatWithModel(revProv, revModel) : formatProvider(revProv)) : "chưa rà";
        ul.append(el("li", {
          textContent: `${woObj?.title || c.wo_id} — Viết: ${writers} · Rà: ${reviewer}`,
        }));
      }
      box.append(el("h4", { textContent: "Ai viết, ai rà" }), ul);
    }

    const linuxTest = commits.length ? "Đạt (đã kiểm tra đủ 2 vòng trên mỗi việc)" : "Chưa có việc nào trong lô";
    const winReport = review?.windows_report ?? detail.windows_status ?? null;
    const testLines = el("div", { className: "auto-test-summary" },
      el("p", { textContent: `Kiểm tra trong máy chạy việc: ${linuxTest}.` }),
    );
    if (detail.needs_windows_report) {
      const winText = winReport?.passed
        ? `Kiểm tra trên Windows: Đạt (${winReport.counts?.pass ?? 0} ca đạt, mã tệp ${String(winReport.log_sha256 ?? "").slice(0, 12)}).`
        : "Kiểm tra trên Windows: Chưa nạp báo cáo đạt cho bản ghép hiện tại.";
      testLines.append(el("p", { className: winReport?.passed ? "ok" : "warn", textContent: winText }));
    }
    box.append(testLines);

    const liveMain = detail.current_main || review?.main || null;
    const mainStale = reviewMainStale(detail, review);
    const mainMoved = Boolean(liveMain && detail.base_main && liveMain !== detail.base_main);
    const rawStatus = review?.candidate_status ?? detail.candidate?.status ?? "";
    const candStatus = mainStale ? "main_moved" : rawStatus;
    const noIndep = candStatus === "no_independent_reviewer";
    const mainReadFailed = reviewMainUnverified;
    const hasValidConfirm = !mainReadFailed && confirmValid(review) && !mainStale;
    const confirmExpired = Boolean(review?.confirm && !confirmValid(review));
    const ticketExpired = isTicketExpired(detail);
    const hasBatchAuth = hasActiveBatchAuth(detail);
    if (mainReadFailed) {
      box.append(el("div", {
        className: "warn-box",
        textContent: "Chưa đọc được nhánh bản chính (main) hiện tại. Hãy kiểm tra kho mã đang ở nhánh main rồi làm mới trước khi đưa vào bản chính.",
      }));
    } else if (noIndep) {
      box.append(el("div", {
        className: "warn-box",
        textContent: "Bản ghép này chưa có hãng độc lập rà bản ghép. Hãy tách lô để mỗi lô có AI hãng khác rà.",
      }));
    } else if (candStatus === "review_failed") {
      box.append(el("div", {
        className: "warn-box",
        textContent: review?.message || detail.candidate?.message || "Bản ghép chưa đạt kiểm tra hoặc rà soát. Hãy tách lô để rà từng phần.",
      }));
    } else if (mainMoved && candStatus === "main_moved") {
      box.append(el("div", {
        className: "warn-box",
        textContent: "Bản chính đã có thay đổi mới từ lúc mở phiếu. Hãy bấm \"Kiểm tra lại bản ghép\" hoặc \"Tách lô\".",
      }));
    } else if (confirmExpired) {
      box.append(el("div", {
        className: "warn-box",
        textContent: "Mã xác nhận đưa vào bản chính đã hết hạn (quá 5 phút). Hãy làm mới thẻ tổng kết trước khi xác nhận lại.",
      }));
    }

    const candidateSha = review?.candidate ?? activeSplit?.commit ?? detail.candidate?.commit ?? detail.group_head ?? "";
    if (detail.needs_windows_report && commits.length > 0 && candidateSha && !winReport?.passed && !detail.running) {
      const winKey = `${detail.id}:${selectedSplitId}:${candidateSha}`;
      let fileInput = winFileInputs.get(winKey);
      if (!fileInput) {
        fileInput = el("input", {
          type: "file", accept: ".json,application/json",
          "aria-label": "Chọn tệp báo cáo kiểm tra Windows",
        });
        winFileInputs.set(winKey, fileInput);
      }
      const firstBaseCb = winReport?.needs_baseline_confirm
        ? el("input", {
          type: "checkbox", name: "win_first_baseline",
          checked: winBaselineChecked.get(winKey) === true,
        }) : null;
      if (firstBaseCb) {
        firstBaseCb.onchange = () => { winBaselineChecked.set(winKey, firstBaseCb.checked); };
      }
      const uploadBtn = el("button", { type: "button", textContent: "Nạp báo cáo kiểm tra Windows" });
      uploadBtn.onclick = () => run(async () => {
        const file = fileInput.files?.[0];
        if (!file) throw new Error("Hãy chọn tệp báo cáo JSON do lệnh kiểm tra trên Windows tạo ra.");
        const text = await file.text();
        uploadBtn.disabled = true;
        try {
          const confirmCode = selectedSplitId ? `${detail.id}:${selectedSplitId}@${candidateSha}` : `${detail.id}@${candidateSha}`;
          await api("POST", `/api/auto/${encodeURIComponent(detail.id)}/windows-test`, {
            report_content: text, expected_head: candidateSha, confirm: confirmCode,
            ...(firstBaseCb ? { confirm_first_baseline: firstBaseCb.checked } : {}),
            ...(selectedSplitId ? { split_id: selectedSplitId } : {}),
          });
          winBaselineChecked.delete(winKey);
          winFileInputs.delete(winKey);
          lastReviewKey = "";
          await refresh();
        } finally { uploadBtn.disabled = false; }
      });
      const winBox = el("div", { className: "auto-win-box" },
        el("h4", { textContent: "Nạp báo cáo kiểm tra trên Windows" }),
        el("p", { className: "note", textContent: "Chạy lệnh kiểm tra có xuất báo cáo JSON trên Windows cho bản ghép này rồi chọn tệp ở đây." }),
        fileInput,
      );
      if (firstBaseCb) {
        winBox.append(el("label", { className: "auto-check" },
          firstBaseCb,
          el("span", { textContent: "Đây là báo cáo Windows đầu tiên; tôi đã xem và chốt danh mục ca kiểm tra." }),
        ));
      }
      winBox.append(el("div", { className: "toolbar auto-actions" }, uploadBtn));
      box.append(winBox);
    }

    const actions = el("div", { className: "toolbar auto-actions" });
    lastMergeBtn = null;
    lastMergeStaticAllowed = false;
    lastConfirmWasValid = false;
    if (commits.length > 0) {
      const staticAllowed = Boolean(
        !detail.running && review?.main && review?.candidate
        && !noIndep && candStatus !== "main_moved" && candStatus !== "review_failed"
        && (!detail.needs_windows_report || winReport?.passed),
      );
      const canMerge = staticAllowed && hasValidConfirm;
      const mergeBtn = el("button", {
        type: "button", className: "primary",
        textContent: selectedSplitId ? `Đưa lô ${selectedSplitId.toUpperCase()} vào bản chính` : "Đưa cả lô vào bản chính",
        disabled: !canMerge,
      });
      lastMergeBtn = mergeBtn;
      lastMergeStaticAllowed = staticAllowed;
      lastConfirmWasValid = hasValidConfirm;
      mergeBtn.onclick = () => run(async () => {
        const curReview = lastReview ?? review;
        const curDetail = lastDetail ?? detail;
        if (reviewMainUnverified || !confirmValid(curReview) || reviewMainStale(curDetail, curReview)) {
          lastReviewKey = "";
          await refresh();
          throw new Error("Mã xác nhận hoặc bản chính đã thay đổi hoặc chưa đọc được. Đã làm mới thẻ tổng kết, hãy kiểm tra lại trước khi đưa vào bản chính.");
        }
        const label = selectedSplitId ? `lô ${selectedSplitId.toUpperCase()}` : `cả lô (${commits.length} việc)`;
        if (!confirmFn(`Đưa ${label} vào bản chính của dự án ${detail.project}?`)) return;
        mergeBtn.disabled = true;
        try {
          await api("POST", `/api/auto/${encodeURIComponent(detail.id)}/merge-main`, {
            confirm: curReview.confirm, main: curReview.main, group: curReview.group,
            candidate: curReview.candidate, head: curReview.candidate,
            ...(selectedSplitId ? { split_id: selectedSplitId } : {}),
          });
          lastReviewKey = "";
          await refresh();
          onChanged();
        } finally {
          const validAfter = !reviewMainUnverified && confirmValid(lastReview) && !reviewMainStale(lastDetail, lastReview);
          mergeBtn.disabled = !(lastMergeStaticAllowed && validAfter);
        }
      });
      actions.append(mergeBtn);
    }
    if (!detail.running && ticketExpired && commits.length > 0 && !hasBatchAuth
        && (mainMoved || noIndep || candStatus === "review_failed")) {
      const authBtn = el("button", { type: "button", textContent: "Cấp quyền kiểm tra/tách lô" });
      authBtn.onclick = () => { void openBatchAuthModal(lastDetail ?? detail); };
      actions.append(authBtn);
    }
    if (!detail.running && mainMoved) {
      const checkBtn = el("button", { type: "button", textContent: "Kiểm tra lại bản ghép" });
      checkBtn.onclick = () => run(async () => {
        // Q22-09: đọc trạng thái hết hạn và quyền rà lô mới nhất ngay lúc bấm nút.
        const curDetail = lastDetail ?? detail;
        if (isTicketExpired(curDetail) && !hasActiveBatchAuth(curDetail)) {
          renderPanel({ force: true });
          await openBatchAuthModal(curDetail);
          return;
        }
        checkBtn.disabled = true;
        try {
          await api("POST", `/api/auto/${encodeURIComponent(curDetail.id)}/candidate`, {});
          lastReviewKey = "";
          await refresh();
        } finally { checkBtn.disabled = false; }
      });
      actions.append(checkBtn);
    }
    if (!detail.running && commits.length >= 2 && (mainMoved || noIndep || candStatus === "review_failed" || (detail.splits ?? []).length > 0)) {
      const splitBtn = el("button", { type: "button", textContent: "Tách lô" });
      splitBtn.onclick = () => {
        const curDetail = lastDetail ?? detail;
        if (isTicketExpired(curDetail) && !hasActiveBatchAuth(curDetail)) {
          renderPanel({ force: true });
          void openBatchAuthModal(curDetail);
          return;
        }
        splitOpen = !splitOpen;
        renderPanel({ force: true });
      };
      actions.append(splitBtn);
    }
    const closeBtn = el("button", { type: "button", className: "danger", textContent: "Đóng phiếu", disabled: detail.running });
    closeBtn.onclick = () => run(async () => {
      if (!confirmFn("Đóng phiếu này? Các việc chưa vào bản chính sẽ chuyển về trạng thái thường để bạn tự xử lý hoặc quay lại bản cũ an toàn.")) return;
      closeBtn.disabled = true;
      try {
        await api("POST", `/api/auto/${encodeURIComponent(detail.id)}/close`, { confirm: detail.id });
        selectedSplitId = "";
        splitOpen = false;
        clearDrafts();
        lastReviewKey = "";
        await refresh();
        onChanged();
      } finally { closeBtn.disabled = false; }
    });
    actions.append(closeBtn);
    box.append(actions);

    if (splitOpen || noIndep) {
      const splitSec = renderSplitSection(detail);
      if (splitSec) box.append(splitSec);
    }
    return box;
  }

  function panelRenderKey(tgt, detail, review) {
    if (!enabled) return "off";
    const stopInfo = detail && !detail.running ? formatStopReasonDetail(detail.history, { status: detail.status }) : null;
    const shownInLiveBar = Boolean(detail?.running && liveBarTicketId && liveBarTicketId === detail.id);
    return JSON.stringify([
      targetKeyOf(tgt),
      shownInLiveBar,
      detail ? {
        id: detail.id, project: detail.project, distro: detail.distro, goal: detail.goal,
        status: detail.status, running: Boolean(detail.running),
        downgrade_warning: Boolean(detail.downgrade_warning), needs_windows_report: Boolean(detail.needs_windows_report),
        commits_count: detail.commits_count, total_wos: detail.total_wos,
        base_main: detail.base_main, group_head: detail.group_head, current_main: detail.current_main ?? null,
        commits: detail.commits, wos: detail.wos, waiting_owner: detail.waiting_owner,
        splits: detail.splits, candidate: detail.candidate, windows_status: detail.windows_status,
        ticket_expired: isTicketExpired(detail),
        batch_auth_active: hasActiveBatchAuth(detail),
        batch_review_auth: detail.batch_review_auth ? {
          active: Boolean(detail.batch_review_auth.active),
          auth_gen: detail.batch_review_auth.auth_gen ?? null,
          deadline: detail.batch_review_auth.deadline ?? null,
        } : null,
        stop_reason: stopInfo ? [stopInfo.text, stopInfo.technical] : null,
      } : null,
      review ? {
        main: review.main, group: review.group, candidate: review.candidate,
        candidate_status: review.candidate_status, message: review.message,
        has_confirm: !reviewMainUnverified && confirmValid(review) && !reviewMainStale(detail, review),
        confirm_expired: Boolean(review.confirm && !confirmValid(review)),
        windows: review.windows, windows_report: review.windows_report,
      } : null,
      reviewMainUnverified, selectedSplitId, splitOpen,
    ]);
  }

  function renderPanel({ force = false } = {}) {
    const tgt = currentTarget();
    const cb = chatBtn();
    if (cb) cb.hidden = !enabled || !tgt;

    const box = panel();
    if (!box) return;
    const scoped = tgt
      ? lastTickets.filter((t) => t.distro.toLowerCase() === tgt.distro.toLowerCase() && t.project === tgt.project)
      : lastTickets;
    const openTickets = scoped.filter((t) => !["closed", "merged"].includes(t.status));
    const detail = lastDetail && openTickets.some((t) => t.id === lastDetail.id) ? lastDetail : null;
    const nextKey = panelRenderKey(tgt, detail, lastReview);

    if (nextKey === lastPanelKey) {
      syncPanelLiveControls();
      updateCountdowns();
      return;
    }
    if (!force && lastPanelKey && isInteracting(box)) {
      pendingPanelRender = true;
      syncPanelLiveControls();
      updateCountdowns();
      return;
    }
    pendingPanelRender = false;
    const draftSnap = captureDraftInputs(box);
    lastPanelKey = nextKey;

    if (!enabled) {
      box.hidden = true;
      box.replaceChildren();
      panelRemainingEl = null;
      panelLiveCtrl = null;
      return;
    }

    if (!tgt && !openTickets.length) {
      box.hidden = true;
      box.replaceChildren();
      panelRemainingEl = null;
      panelLiveCtrl = null;
      return;
    }

    box.hidden = false;
    const head = el("div", { className: "auto-panel-head" },
      el("div", {},
        el("h2", { textContent: "Chạy cả loạt" }),
        el("p", {
          className: "note",
          textContent: tgt
            ? `Dự án ${tgt.project}: chọn một loạt việc để máy tự chạy, kiểm tra và gom sẵn trước khi đưa vào bản chính.`
            : "Chọn một dự án bên trái để mở đợt chạy cả loạt mới.",
        }),
      ),
    );
    if (tgt) {
      const openBtn = el("button", { type: "button", className: "primary", textContent: "Chạy cả loạt" });
      openBtn.onclick = () => { void openStartModal(); };
      head.append(openBtn);
    }

    const frag = [head];
    panelRemainingEl = null;
    panelLiveCtrl = null;
    if (detail) {
      if (detail.downgrade_warning) {
        frag.push(el("div", {
          className: "warn-box",
          textContent: "Phiếu này chưa đóng. Hãy đóng phiếu trước khi quay lại bản ứng dụng cũ.",
        }));
      }

      // C1201-201 & C1202-06: khi thanh toàn cục đang hiện đúng phiếu này, chỉ giữ nút "Dừng ngay" và đồng hồ ở thanh toàn cục;
      // khi hai phiếu chạy trên hai máy (phiếu thẻ khác phiếu thanh toàn cục), thẻ vẫn có nút dừng và đồng hồ riêng gửi đúng id,
      // và syncPanelLiveControls cập nhật tức thì khi thanh toàn cục đổi ID (kể cả lúc API chi tiết chậm hoặc thẻ đang hoãn vẽ).
      const statusText = formatTicketStatus(detail.status, { running: detail.running });
      const titleEl = el("strong", { textContent: detail.goal || detail.id });
      const badgeEl = el("span", { className: "badge", textContent: statusText });
      const commitsEl = el("span", { className: "note", textContent: `${detail.commits_count}/${detail.total_wos} việc đã vào lô` });
      const metaInner = el("div", { className: "auto-ticket-meta" });
      const ctl = el("div", { className: "toolbar auto-actions" });
      const reloadBtn = el("button", { type: "button", textContent: "Tải lại" });
      reloadBtn.onclick = () => run(async () => {
        reloadBtn.disabled = true;
        try {
          lastReviewKey = "";
          await refresh();
          onChanged();
        } finally { reloadBtn.disabled = false; }
      });
      const stopBtn = el("button", { type: "button", className: "danger", textContent: "Dừng ngay" });
      stopBtn.onclick = () => run(async () => {
        stopBtn.disabled = true;
        try {
          await api("POST", `/api/auto/${encodeURIComponent(detail.id)}/stop`, {});
          await refresh();
          onChanged();
        } finally { stopBtn.disabled = false; }
      });
      const resumeBtn = el("button", { type: "button", textContent: "Chạy tiếp" });
      resumeBtn.onclick = () => { void openResumeModal(lastDetail?.id === detail.id ? lastDetail : detail); };
      const remainingEl = el("span", { className: "note auto-remaining", textContent: formatRemaining(detail.remaining_ms) });
      panelLiveCtrl = {
        detail, ticketId: detail.id,
        metaEl: metaInner, titleEl, badgeEl, commitsEl,
        actionsEl: ctl, reloadBtn, stopBtn, resumeBtn, remainingEl, mode: null,
      };
      syncPanelLiveControls();
      const meta = el("div", { className: "auto-ticket-bar" }, metaInner, ctl);
      frag.push(meta);

      if (!detail.running) {
        const stopInfo = formatStopReasonDetail(detail.history, { status: detail.status });
        if (stopInfo?.text) {
          const stopBox = el("div", { className: "warn-box auto-stop-reason" });
          renderRichError(el, stopBox, { text: `Lý do dừng: ${stopInfo.text}`, technical: stopInfo.technical });
          frag.push(stopBox);
        }
      }

      if ((detail.wos ?? []).length) {
        const woList = el("ul", { className: "auto-wo-list" });
        for (const w of detail.wos) {
          woList.append(el("li", { textContent: `${w.title || w.wo_id} — ${formatWoStatus(w.status)}` }));
        }
        frag.push(el("div", { className: "auto-subpanel", "aria-label": "Trạng thái từng việc" },
          el("h4", { textContent: "Danh sách việc trong phiếu" }),
          woList,
        ));
      }

      const waiting = renderWaitingOwner(detail);
      if (waiting) frag.push(waiting);
      if (!detail.running) frag.push(renderEndSummary(detail, lastReview));
    }

    box.replaceChildren(...frag);
    restoreDraftInputs(box, draftSnap);
  }

  async function refresh({ quiet = false } = {}) {
    if (!enabled || stopped) {
      hideAll();
      return;
    }
    const seq = ++refreshSeq;
    try {
      const listRes = await api("GET", "/api/auto");
      if (seq !== refreshSeq || stopped || !enabled) return;
      lastTickets = listRes?.tickets ?? [];
      lastTicketsAt = now();
      lastTicketsSeq = seq;
      renderLiveBar();

      const tgt = currentTarget();
      lastTargetKey = targetKeyOf(tgt);
      const scoped = tgt
        ? lastTickets.filter((t) => t.distro.toLowerCase() === tgt.distro.toLowerCase() && t.project === tgt.project)
        : lastTickets;
      const openTickets = scoped.filter((t) => !["closed", "merged"].includes(t.status));
      const picked = openTickets.find((t) => t.id === activeTicketId) ?? openTickets[0] ?? null;
      if ((picked?.id ?? "") !== activeTicketId) clearDrafts();
      activeTicketId = picked?.id ?? "";

      if (picked) {
        const needDiff = !picked.running && picked.waiting_owner_count > 0;
        const detail = await api("GET", `/api/auto/${encodeURIComponent(picked.id)}${needDiff ? "?diff=1" : ""}`);
        if (seq !== refreshSeq || stopped || !enabled) return;
        lastDetail = detail;
        lastDetailAt = now();
        lastDetailSeq = seq;
        renderLiveBar();

        if (!detail.running) {
          const validSplit = selectedSplitId && (detail.splits ?? []).some((s) => s.split_id === selectedSplitId);
          if (!validSplit) selectedSplitId = "";
          const revKey = JSON.stringify([
            detail.id, selectedSplitId, detail.base_main, detail.group_head, detail.current_main ?? null,
            detail.candidate?.commit, detail.candidate?.status,
            detail.windows_status?.passed, detail.windows_status?.log_sha256, detail.commits_count,
          ]);
          const blockedStatus = ["main_moved", "no_independent_reviewer", "review_failed"].includes(lastReview?.candidate_status);
          const expectConfirm = detail.commits_count > 0 && detail.candidate?.status !== "no_independent_reviewer";
          const staleMain = reviewMainStale(detail, lastReview);
          const confirmNeedsRefresh = Boolean(lastReview?.confirm && (!confirmValid(lastReview) || confirmExpiringSoon(lastReview)));
          const missingMainProbe = detail.current_main == null && Boolean(lastReview?.main);
          const needReview = !quiet || revKey !== lastReviewKey || !lastReview || staleMain
            || confirmNeedsRefresh || missingMainProbe || (expectConfirm && !lastReview.confirm && !blockedStatus);
          if (needReview) {
            const q = selectedSplitId ? `?split_id=${encodeURIComponent(selectedSplitId)}` : "";
            const freshReview = await api("GET", `/api/auto/${encodeURIComponent(detail.id)}/review${q}`).catch(() => null);
            if (seq !== refreshSeq || stopped || !enabled) return;
            if (freshReview && freshReview.main) {
              lastReview = freshReview;
              lastReviewKey = revKey;
              reviewMainUnverified = false;
            } else {
              // N22-08: không đọc được main hiện tại thì khóa nút chốt ngay, kể cả khi mã cũ còn hạn.
              lastReview = null;
              lastReviewKey = "";
              reviewMainUnverified = true;
            }
          }
        } else {
          lastReview = null;
          lastReviewKey = "";
          reviewMainUnverified = false;
        }
      } else {
        lastDetail = null;
        lastDetailAt = null;
        lastDetailSeq = 0;
        lastReview = null;
        lastReviewKey = "";
        reviewMainUnverified = false;
      }

      renderPanel({ force: !quiet });
      schedulePoll(lastTickets.some((t) => latestTicketState(t.id, t).running) ? 3000 : 10_000);
    } catch {
      if (seq === refreshSeq && enabled && !stopped) {
        if (lastReview || lastMergeBtn) {
          lastReview = null;
          lastReviewKey = "";
          reviewMainUnverified = true;
          updateCountdowns();
        }
        schedulePoll(10_000);
      }
    }
  }

  function start() {
    const cb = chatBtn();
    if (cb) cb.onclick = () => openStartModal();
    const form = dialogForm();
    if (form) form.onsubmit = (ev) => handleDialogSubmit(ev);
    const cancel = dialogCancel();
    if (cancel) cancel.onclick = () => { dialog()?.close(); };
    attachInteraction(panel(), () => {
      if (pendingPanelRender && enabled && !stopped) renderPanel({ force: true });
    });
    attachInteraction(liveBar(), () => {
      if (pendingLiveRender && enabled && !stopped) {
        const prevId = liveBarTicketId;
        renderLiveBar({ force: true });
        if (liveBarTicketId !== prevId) renderPanel({ force: false });
      }
    });
  }

  function setEnabled(flag) {
    const next = flag === true;
    if (next === enabled) return;
    enabled = next;
    if (!enabled) {
      clearPoll();
      lastTickets = [];
      lastTicketsAt = null;
      lastTicketsSeq = 0;
      lastDetail = null;
      lastDetailAt = null;
      lastDetailSeq = 0;
      lastReview = null;
      lastReviewKey = "";
      reviewMainUnverified = false;
      lastTargetKey = "";
      clearDrafts();
      hideAll();
      return;
    }
    void refresh();
  }

  function syncTarget() {
    if (!enabled || stopped) return;
    const tgt = currentTarget();
    const cb = chatBtn();
    if (cb) cb.hidden = !tgt;
    const nextTarget = targetKeyOf(tgt);
    if (nextTarget === lastTargetKey) return;
    lastTargetKey = nextTarget;
    renderPanel({ force: false });
    void refresh({ quiet: true });
  }

  function stop() {
    stopped = true;
    clearPoll();
    while (cleanups.length) cleanups.pop()();
    clearDrafts();
    hideAll();
  }

  return { start, setEnabled, syncTarget, refresh, openStartModal, stop, renderAccountChecks, buildOverageAcks };
}
