// Thẻ "Kế hoạch" của trang dự án (A26): K1–K8, chốt Thiết kế, test nghiệm thu, xây và phiếu điền sẵn.
// Chỉ gọi các route kế hoạch của máy chủ; mọi chữ từ tệp kế hoạch hiện bằng textContent.

const NA = "chưa có";

// Mã máy chủ → câu thường. Không câu nào được chứa mã kỹ thuật.
export const PLAN_CODE_VI = Object.freeze({
  A26_ACCEPTANCE_SCOPE: "Việc viết test đã sửa tệp ngoài phạm vi test được duyệt.",
  A26_ACCEPTANCE_VENDOR: "Chưa có người viết nào khác hãng đã viết kế hoạch để viết test nghiệm thu. Ở Cài đặt và máy, thêm người viết của dự án thuộc hãng khác (ví dụ ChatGPT/Codex), rồi chạy lại.",
  A26_AFTER_FIRST: "Việc này phụ thuộc việc khác chưa xong. Làm việc trước đó trước.",
  A26_BASELINE_CHANGED: "Kế hoạch vừa được duyệt bản mới, nên việc hoặc phiếu gắn với bản cũ đã bị thu hồi.",
  A26_BLOCKING_FINDING: "Người rà báo lỗi nặng chưa xử lý. Phiếu tự động đã dừng.",
  A26_GREEN_FAILED: "Bộ test nghiệm thu chưa đạt hết trên bản xây này.",
  A26_GREEN_INFRA: "Không chạy được bộ test nghiệm thu (lỗi máy hoặc lỗi chạy). Thử lại sau.",
  A26_LEGACY_NO_AUTO: "Dự án chạy theo luồng cũ không dùng phiếu tự động.",
  A26_MAIN_CHANGED: "Nhánh chính vừa thay đổi trong lúc kiểm. Thử lại.",
  A26_MANIFEST_INVALID: "Danh mục ca test chưa đúng mẫu hoặc chưa phủ đủ tiêu chí.",
  A26_MEASURE_UNKNOWN: "Thiếu số đo để kiểm điều kiện dừng, nên phiếu dừng để bạn xem.",
  A26_NODE_MISSING: "Máy công ty chưa có Node.js nên không chạy được test nghiệm thu. Cài Node.js trong máy công ty rồi thử lại.",
  A26_NEED_DESIGN: "Cần chốt Thiết kế trước.",
  A26_NEED_GREEN: "Cần bộ test nghiệm thu đạt trên đúng bản này trước khi merge. Chạy test ở thẻ Kế hoạch, bước 8.",
  A26_NEED_PIN: "Cần khóa bộ test trước.",
  A26_NEED_RED: "Trước khi xây, cần kiểm bộ test nhận ra tính năng còn thiếu (bước 7).",
  A26_NEED_REVIEW: "Việc viết test cần được rà đạt trước khi khóa.",
  A26_NOT_READY: "Việc này chưa sẵn sàng (chưa viết xong hoặc chưa rà xong).",
  A26_NO_BASELINE: "Chưa có kế hoạch được duyệt.",
  A26_NO_PLAN: "Dự án chưa có kho kế hoạch.",
  A26_OFF: "Tính năng Lập kế hoạch đang tắt, nên việc xây của dự án mới bị khóa.",
  A26_PINNED_TEST_TOUCHED: "Bản xây đã sửa test đã khóa. Không được sửa bộ test nghiệm thu.",
  A26_PIN_DONE: "Bộ test đã được khóa rồi.",
  A26_PIN_MISMATCH: "Bộ test không còn khớp bản đã khóa.",
  A26_PREAPPROVAL_EXCEEDED: "Giá trị phiếu vượt mức kế hoạch đã duyệt.",
  A26_RED_FAILED: "Test chưa nhận ra tính năng còn thiếu: test cũ phải đạt và từng ca mới phải hỏng đúng lý do đã khai.",
  A26_RED_INFRA: "Không chạy được bước kiểm test (lỗi máy hoặc lỗi chạy). Thử lại sau.",
  A26_REPORT_INVALID: "Báo cáo test không đọc được.",
  A26_SCOPE_CONFLICT: "Có mâu thuẫn với bản Hiểu ý hoặc thay đổi vượt phạm vi đã duyệt. Phiếu đã dừng.",
  A26_TIME_OVERRUN: "Giai đoạn đã quá 30% thời gian ước tính. Phiếu đã dừng để bạn xem.",
  A26_TURN_BUDGET: "Đã dùng tới 80% số lượt được phép của các hãng còn lại.",
  A26_USE_PLAN_ROUTE: "Dự án này tạo việc xây từ thẻ Kế hoạch, không tạo tay.",
  A26_WEB_LOCK_UNPROVEN: "Bản phần mềm AI trên máy chưa được chứng minh đã tắt tìm web, nên chưa chạy được.",
  A26_WO_INPUT_CHANGED: "Nội dung việc đã khác bản kế hoạch được duyệt nên không dùng tiếp được. Hãy chạy lại Người viết kế hoạch rồi duyệt bản mới.",
  A26_WO_NOT_IN_PLAN: "Việc này không có trong kế hoạch được duyệt.",
  A26_WO_PINNED: "Việc lấy từ kế hoạch không đổi được thứ tự hay loại.",
  K7_BLOCKING_OPEN: "Còn lỗi nặng người rà nêu chưa xử lý.",
  K7_FAIL: "Lượt rà mới nhất kết luận chưa đạt.",
  K7_NEED_REVIEWS: "Chưa đủ lượt rà đạt trên bản này.",
  K7_NO_DRAFT: "Chưa có bản kế hoạch để rà.",
  K7_WRITER_REVIEW: "Hãng viết kế hoạch không được tự rà.",
  PLAN_APPROVAL_BODY: "Thẻ duyệt không hợp lệ. Mở thẻ mới.",
  PLAN_BASELINE_CONFLICT: "Bản chụp kế hoạch không khớp dự án hiện tại.",
  PLAN_BUDGET: "Phần ngân sách trong kế hoạch chưa đúng mẫu.",
  PLAN_CONFIRM_TEXT: "Câu gõ chưa đúng nguyên văn.",
  PLAN_DESIGN_BODY: "Thẻ Thiết kế không hợp lệ. Mở thẻ mới.",
  PLAN_DESIGN_DONE: "Thiết kế giai đoạn này đã chốt rồi.",
  PLAN_DESIGN_DRAFT_PENDING: "Đang có bản kế hoạch mới chưa duyệt. Duyệt hoặc bỏ bản đó trước.",
  PLAN_DESIGN_INCOMPLETE: "Kế hoạch giai đoạn còn thiếu tiêu chí, phạm vi test hoặc danh sách việc.",
  PLAN_DESIGN_NO_ACTIVE: "Chưa có kế hoạch được duyệt.",
  PLAN_DIGEST_CHANGED: "Kế hoạch vừa đổi trong lúc bạn xem. Mở thẻ mới.",
  PLAN_DRAFT_INVALID: "Bản kế hoạch người viết soạn chưa đủ tệp hoặc sai mẫu.",
  ["PLAN_DRAFT_" + "SECRET"]: "Bản kế hoạch có chuỗi giống thông tin mật nên bị chặn.",
  PLAN_INPUT_CHANGED: "Bản kế hoạch vừa đổi trong lúc rà. Rà lại.",
  PLAN_JSON: "Tệp kế hoạch chưa đúng mẫu.",
  PLAN_K2_ANSWER: "Câu trả lời chưa đủ hoặc không khớp vòng hỏi mới nhất.",
  PLAN_K2_ROUND: "Không tạo được vòng hỏi mới.",
  PLAN_K7_DONE: "Hãng này đã rà đúng bản này rồi.",
  PLAN_K7_NO_DRAFT: "Chưa có bản kế hoạch để rà.",
  PLAN_K7_VENDOR: "Không có hãng độc lập phù hợp để rà.",
  PLAN_K8_LOCKED: "Chưa mở được thẻ duyệt: kế hoạch chưa qua rà.",
  PLAN_LEGACY: "Xác nhận chưa hợp lệ hoặc đã hết hạn. Mở thẻ mới.",
  PLAN_LEGACY_DONE: "Dự án này đã xác nhận dùng luồng cũ.",
  PLAN_LEGACY_NOT_IN_SNAPSHOT: "Dự án này không có từ trước V1.22, nên phải lập kế hoạch.",
  PLAN_NEED_K1: "Cần ghi ý muốn trước.",
  PLAN_NONCE: "Thẻ đã hết hạn, đã dùng hoặc không còn khớp. Mở thẻ mới.",
  PLAN_PL_DIR: "Thư mục riêng của Trưởng dự án trên máy công ty chưa sẵn sàng. Mở Máy công ty để kiểm.",
  PLAN_PREAPPROVAL: "Năm thông số phiếu trong kế hoạch chưa đúng mẫu.",
  PLAN_PROJECT_NOT_FOUND: "Không tìm thấy dự án.",
  PLAN_DISTRO_CHECK: "Máy công ty chưa đạt kiểm tra an toàn nên AO không mở lượt. Xử lý các mục nêu dưới đây rồi bấm lại.",
  PLAN_DISTRO_FILES: "Thư mục làm việc trong máy công ty có tệp cấu hình riêng của AI (CLAUDE.md, .claude, cấu hình MCP, .env) hoặc liên kết trỏ ra ngoài, nên AO không mở lượt. Chuyển hoặc xóa các mục nêu dưới đây rồi bấm lại.",
  PLAN_STOPPED: "Đã dừng lượt theo yêu cầu của bạn.",
  PLAN_NOT_RUNNING: "Không còn lượt kế hoạch nào đang chạy.",
  BUDGET_MANDATE_CAP: "Đã hết tổng tiền API của giấy ủy quyền nên AO không gọi thêm. Muốn chạy tiếp thì tăng số tiền khi bấm Chạy tiếp.",
  PLAN_RUN_FAILED: "Lượt chạy gặp lỗi ngoài dự kiến. Nguyên nhân đã ghi vào Nhật ký: Cài đặt và máy, mục Trạng thái.",
  PLAN_SEAT_UNAVAILABLE: "Chưa có ghế AI phù hợp đang sẵn sàng.",
  PLAN_SIZE_DOWNGRADE: "Chỉ được nâng cỡ, không được hạ.",
  PLAN_SOURCE_CHANGED: "Mã nguồn dự án vừa đổi trong lúc chạy. Thử lại.",
  PLAN_TEXT: "Nội dung trống, quá dài hoặc có chuỗi giống bí mật.",
  PLAN_QUOTA: "AI đã hết hạn mức. Chờ hạn mức làm mới, hoặc bật dùng tiền API trong Luật của dự án.",
  PLAN_TURN_CAP: "Đã dùng hết số lượt lập và rà kế hoạch. Muốn làm tiếp thì tăng mục Tổng số lượt AI để lập và rà kế hoạch trong Luật của dự án.",
  PLAN_TURN_K7_CAP: "Đã hết lượt rà kế hoạch cho cỡ dự án này.",
  PLAN_WO_CREATE: "Không tạo được việc lập kế hoạch.",
  PLAN_WO_USE_PLAN_ROUTE: "Việc lập kế hoạch chỉ chạy từ thẻ Kế hoạch.",
  PLAN_WO_MANAGED_UNSUPPORTED: "Tài khoản do app tạo chưa dùng được cho việc lập kế hoạch. Chọn ghế mặc định.",
  PLAN_K8_ACTION: "Kiểu duyệt không khớp trạng thái kế hoạch hiện tại. Mở thẻ mới.",
  PLAN_WO_TYPE: "Việc này không phải việc lập kế hoạch.",
  PLAN_DRAFT_PROJECT: "Tên dự án không dùng được cho bản nháp kế hoạch.",
  PLAN_SOURCE: "Không đọc được mã nguồn dự án để lập kế hoạch.",
  PLAN_SIZE_INPUT: "Cỡ dự án không hợp lệ.",
  A26_LICENSE_REUSE: "Kế hoạch chọn dùng lại mã của repo có giấy phép mạnh hoặc chưa rõ. Chỉ được học ý.",
  QUARANTINE_BODY: "Thông tin repo chưa đúng mẫu.",
  QUARANTINE_BUSY: "Đang tải một repo khác cho dự án này. Chờ xong rồi thử lại.",
  QUARANTINE_COMMIT: "Bản tải về không đúng mã phiên bản đã nhập, nên đã bị loại.",
  QUARANTINE_CONFIRM: "Xác nhận xóa không khớp. Thử lại.",
  QUARANTINE_DUPLICATE: "Repo có hai tệp trùng tên (khác hoa thường), nên bị loại cả repo.",
  QUARANTINE_ENTRIES: "Repo có quá 2.000 tệp và thư mục, nên không tải.",
  QUARANTINE_EXISTS: "Repo này ở đúng phiên bản này đã có trong kho.",
  QUARANTINE_FILTER: "Bộ lọc thông tin mật không chạy được hoặc chặn nội dung, nên không dùng repo này.",
  QUARANTINE_GZIP: "Tệp tải về hỏng hoặc không phải gói nén của GitHub.",
  QUARANTINE_HOST: "Chỉ được tải từ GitHub.",
  QUARANTINE_HTTP: "GitHub trả lỗi. Thử lại sau.",
  QUARANTINE_ID: "Mã repo trong kho không hợp lệ.",
  QUARANTINE_LINK: "Repo có tệp liên kết tắt, nên bị loại cả repo.",
  QUARANTINE_LOAD: "Chưa nạp được repo mẫu vào máy ảo. Thử lại sau.",
  QUARANTINE_NETWORK: "Không kết nối được GitHub. Kiểm mạng rồi thử lại.",
  QUARANTINE_NOT_FOUND: "Không tìm thấy repo hoặc mã phiên bản trên GitHub (repo phải công khai).",
  QUARANTINE_NOT_STORED: "Repo này không còn trong kho.",
  QUARANTINE_PATH: "Repo có đường dẫn tệp nguy hiểm, nên bị loại cả repo.",
  QUARANTINE_PRIVATE_ADDRESS: "Địa chỉ mạng của GitHub không hợp lệ, nên đã dừng tải.",
  QUARANTINE_RATIO: "Gói nén bung ra quá lớn so với cỡ tải về (có thể là bom nén), nên bị loại.",
  QUARANTINE_REDIRECT: "GitHub chuyển hướng sang chỗ khác repo đã nhập, nên đã dừng tải.",
  QUARANTINE_REPO_CAP: "Kho đã đủ 5 repo. Xóa bớt rồi tải tiếp.",
  QUARANTINE_SELECT: "Chỉ chọn được tối đa 2 repo.",
  QUARANTINE_SHA_INPUT: "Mã phiên bản phải đủ 40 ký tự 0–9 và a–f (mã commit), không dùng tên nhánh hay tag.",
  QUARANTINE_SPECIAL: "Repo có tệp đặc biệt của hệ thống, nên bị loại cả repo.",
  QUARANTINE_STORE: "Kho repo mẫu trên máy bị lỗi hoặc đã bị sửa. Xóa repo đó rồi tải lại.",
  QUARANTINE_TAR: "Gói tải về sai cấu trúc, nên bị loại.",
  QUARANTINE_TIMEOUT: "Tải quá 30 giây, nên đã dừng.",
  QUARANTINE_TOO_LARGE: "Repo quá lớn (trên 50 MiB nén hoặc 150 MiB bung).",
  QUARANTINE_URL: "Địa chỉ phải đúng dạng https://github.com/<chủ>/<repo>.",
  PLAN_K7_REPORT: "Người rà trả báo cáo sai mẫu nên không dùng được. Lượt này vẫn tính. Bấm Rà kế hoạch để chạy lại; nếu lặp lại, xem Nhật ký ở Cài đặt và máy, mục Trạng thái.",
  PLAN_WO_VENDOR_UNPROVEN: "Chưa có hãng nào chứng minh tắt được tìm web để viết kế hoạch. Đăng nhập Claude hoặc Codex, hoặc bật tiền API, hoặc cho tìm web ở Luật của dự án.",
});
const GENERIC = "Chưa làm được việc này. Thử lại sau, hoặc báo Trưởng dự án.";

export function planCodeOf(error) {
  const raw = String(error?.message ?? error ?? "");
  return raw.match(/^((?:A26|PLAN|K7|K8|QUARANTINE)_[A-Z0-9_]+)/)?.[1] ?? null;
}

// Câu cho Owner và mã gốc để đặt trong "Chi tiết kỹ thuật".
export function planErrorDetail(error, fallback) {
  const code = planCodeOf(error);
  const text = code ? (PLAN_CODE_VI[code] ?? GENERIC) : (fallback ? fallback(error) : GENERIC);
  const reasons = Array.isArray(error?.reasons) ? error.reasons.filter((r) => typeof r === "string").slice(0, 50) : [];
  return { text, reasons, technical: code ?? "" };
}

export const PREAPPROVAL_LABELS = Object.freeze({
  task_ids: "Việc được chạy", scope_paths: "Phạm vi tệp", max_wo: "Số việc tối đa",
  hours: "Hạn giờ", min_quota_pct: "Dừng khi hạn mức dưới",
});
export function preapprovalRows(a22) {
  if (!a22 || typeof a22 !== "object") return [];
  const show = {
    task_ids: (v) => (Array.isArray(v) && v.length ? v.join(", ") : NA),
    scope_paths: (v) => (Array.isArray(v) && v.length ? v.join(", ") : NA),
    max_wo: (v) => String(v) + " việc",
    hours: (v) => String(v) + " giờ",
    min_quota_pct: (v) => String(v) + "%",
  };
  return Object.keys(PREAPPROVAL_LABELS).map((key) => ({
    key, label: PREAPPROVAL_LABELS[key], value: a22[key] === undefined ? NA : show[key](a22[key]),
  }));
}

// Nới tạm theo lựa chọn 1A của Owner (singleVendorReview ở plan-review.mjs).
export const LARGE_NOTE = "Cỡ Lớn cần hai hãng rà khác hãng viết. Hiện chỉ Claude và Codex rà được kế hoạch, nên tạm cho một hãng rà hai lượt tới khi Gemini đủ điều kiện. Đã nâng thì không hạ lại.";
export const NOT_REVIEWED = "Kế hoạch này CHƯA RÀ. Luật của dự án đang đặt là không cần rà kế hoạch.";
const SINGLE_VENDOR_NOTE = "Bản cỡ Lớn này chỉ có một hãng rà, rà hai lượt: kỹ thuật, rồi phạm vi và rủi ro. Luật thường là hai hãng; tạm áp dụng tới khi Gemini đủ điều kiện. Bạn không cần làm gì thêm.";
const FOCUS_VI = Object.freeze({ tech: "Lượt kỹ thuật", scope: "Lượt phạm vi và rủi ro" });
const reportText = (r) => [VENDOR_VI[r.vendor] ?? "Hãng khác", FOCUS_VI[r.focus], r.verdict === "PASS" ? "Đạt" : "Chưa đạt"].filter(Boolean).join(" · ");
// Cùng luật với isBlocking ở plan-review.mjs (có test đối chiếu).
export const blocksApproval = ({ severity, category, scope_conflict }) =>
  !["Medium", "Low"].includes(severity) || category === "security" || category === "data" || scope_conflict === true;
export const SIZE_VI = Object.freeze({ small: "Nhỏ", medium: "Vừa", large: "Lớn" });
const SIZE_ORDER = ["small", "medium", "large"];
export const VENDOR_VI = Object.freeze({ anthropic: "Claude", openai: "Codex/OpenAI", google: "Gemini" });
const WO_STATUS_VI = {
  draft: "Bản nháp", needs_owner: "Cần bạn", wait: "Đang chờ", blocked: "Bị chặn", stopped: "Đã dừng",
  empty: "Không có thay đổi", ready: "Sẵn merge", ready_backlog: "Sẵn merge", ready_unreviewed: "Sẵn merge (chưa rà)", running: "Đang chạy",
  merged: "Đã merge", discarded: "Đã bỏ", reverted: "Đã hoàn tác", plan_draft_ready: "Đã có bản kế hoạch",
};
// Lý do chặn lượt viết kế hoạch (plan-run.mjs), lời cho Owner.
export const PLAN_WO_REASON_VI = {
  plan_draft_invalid: "Bản nháp người viết để lại không đạt kiểm (thiếu tệp, sai cấu trúc hoặc có tệp lạ). Chạy lại lượt viết; nếu lặp lại, xem Nhật ký ở Cài đặt và máy, mục Trạng thái.",
  plan_turn_failed: "Lượt chạy của người viết bị hỏng nên chưa có bản kế hoạch mới (chương trình lỗi, hết hạn mức hoặc quá giờ). Chạy lại; nếu lặp lại, xem Nhật ký ở Cài đặt và máy, mục Trạng thái, hoặc đổi người viết trong tài khoản dự án.",
  plan_source_changed: "Mã nguồn dự án đổi trong lúc người viết đang đọc. Chạy lại lượt viết.",
  plan_quarantine: "Không gắn hoặc gỡ được repo mẫu cho lượt viết. Chạy lại; nếu lặp lại, bỏ chọn repo mẫu.",
  plan_license_reuse: "Kế hoạch định dùng lại mã của repo mẫu có giấy phép không cho phép. Chạy lại lượt viết.",
  plan_turn_cap: "Đã dùng hết số lượt viết cho cỡ dự án hiện tại.",
};

export const woStatusText = (status) => (status ? WO_STATUS_VI[status] ?? "Đang xử lý" : "Chưa tạo");

export const STEPS = Object.freeze([
  ["k1", "1. Ghi ý muốn"], ["k2", "2. Làm rõ"], ["write", "3. Người viết lập kế hoạch"], ["k7", "4. Rà kế hoạch"],
  ["k8", "5. Duyệt kế hoạch"], ["design", "6. Chốt Thiết kế"], ["accept", "7. Test nghiệm thu"], ["build", "8. Xây"],
]);

// Bước kế tiếp từ trạng thái GET plan. planWo: WO kế hoạch mới nhất của dự án (hoặc null).
export function nextStep(view, planWo = null) {
  if (!view?.intake) return "k1";
  const rounds = view.k2?.rounds ?? [], answers = view.k2?.answers ?? [];
  if (!rounds.length || answers.length < rounds.length) return "k2";
  const review = view.review ?? {};
  const active = review.approval?.active ?? null;
  const draft = review.draft ?? null;
  // Đang viết lại thì ở bước 3. Lượt viết lại hỏng thì bản đã duyệt vẫn dùng tiếp, không đưa các bước sau về "Chưa tới".
  if (planWo?.status === "running" || (!draft && !active)) return "write";
  if (draft && draft.digest !== active?.digest) {
    return review.gate?.ok ? "k8" : "k7";
  }
  const steps = view.steps ?? {};
  if (!steps.design) return "design";
  if (steps.accept_required !== false && (!steps.acceptance?.pinned || !steps.acceptance?.red)) return "accept";
  return phaseClosed(steps) ? "done" : "build";
}

const buildMerged = (steps) => Array.isArray(steps?.build) && steps.build.length > 0 && steps.build.every((row) => row.status === "merged");
// Giai đoạn khép khi mọi việc xây và cả việc viết test đã merge.
// Dự án không đòi test nghiệm thu (accept_required: false) thì chỉ cần các việc xây.
export const phaseClosed = (steps) => buildMerged(steps) && (steps.accept_required === false || steps.acceptance?.status === "merged");

const short = (digest) => (typeof digest === "string" ? digest.slice(0, 8) : NA);
const when = (iso) => {
  const d = new Date(iso);
  return Number.isFinite(d.getTime()) ? d.toLocaleString("vi-VN", { hour12: false }) : NA;
};

export function createPlan({ $, el, api, target, openWo, openChat, wos, reloadWos, errorText, onApproved = () => {} }) {
  let active = false;
  let shown = null;
  let view = null, prefill = null, legacy = null, repos = null;
  let card = null; // { kind, data, returnFocus }
  let seq = 0;
  let busy = false;
  let status = "";
  let failure = null; // lỗi thao tác gần nhất: { text, reasons, technical }
  let revealFailure = false; // lỗi mới của thao tác: cuộn tới một lần để người bấm ở cuối thẻ vẫn thấy
  let loadFailures = 0; // số lần tải hỏng liền nhau
  let loadFailure = null; // lỗi tải dữ liệu, tách riêng để tải lại không xóa lỗi thao tác
  let epoch = 0; // tăng khi đổi dự án: kết quả của dự án trước bị bỏ
  let k2Pick = {};
  let pollTimer = null;

  const t = (tag, text, className) => {
    const node = el(tag, { textContent: text ?? "" });
    if (className) node.className = className;
    return node;
  };
  // fkey: khóa ổn định (bước, thao tác, việc) để trả tiêu điểm đúng nút sau khi vẽ lại.
  const button = (label, onclick, className, fkey) => {
    const node = el("button", { type: "button", textContent: label, onclick });
    if (className) node.className = className;
    if (fkey) node.dataset.fkey = fkey;
    if (busy) node.disabled = true;
    return node;
  };
  const tech = (text) => el("details", { className: "plan-tech" }, t("summary", "Chi tiết kỹ thuật"), t("code", text));
  const field = (label, value) => el("p", { className: "ov-field" }, t("span", label + ": ", "note"), t("span", value ?? NA));
  const root = () => $("#project-plan");
  const base = () => `/api/projects/${encodeURIComponent(shown.project)}`;
  const keyOf = (next) => next.project + "\u0000" + next.distro;
  const projectWos = () => (wos?.() ?? []).filter((wo) => wo.project === shown?.project
    && String(wo.distro ?? "").toLowerCase() === String(shown?.distro ?? "").toLowerCase());
  const latestPlanWo = () => projectWos().filter((wo) => wo.wo_type === "plan").at(-1) ?? null;
  const legacyRow = () => (legacy?.projects ?? []).find((row) => row.project === shown?.project
    && String(row.distro).toLowerCase() === String(shown?.distro ?? "").toLowerCase()) ?? null;

  // Owner đang thao tác: đang gửi, đang mở thẻ xác nhận hoặc đang gõ. Lượt tải định kỳ không được vẽ đè.
  const interacting = () => busy || Boolean(card)
    || (root()?.contains(document.activeElement) && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName));

  async function load({ auto = false } = {}) {
    if (!active || !shown) return;
    const request = ++seq;
    const key = shown.key;
    const current = () => request === seq && shown?.key === key && active;
    const [plan, leg, quarantine] = await Promise.allSettled([
      api("GET", base() + "/plan"),
      api("GET", "/api/plan-legacy"),
      api("GET", base() + "/quarantine"),
    ]);
    if (!current()) return;
    // Thông số phiếu chỉ có khi đã có bản kế hoạch đang dùng; hỏi trước thì máy chủ từ chối và ghi nhật ký vô ích.
    const pre = plan.status === "fulfilled" && plan.value?.review?.approval?.active
      ? await api("GET", base() + "/plan/ticket-prefill").then((value) => ({ status: "fulfilled", value }), () => ({ status: "rejected" }))
      : { status: "rejected" };
    if (!current()) return;
    // Owner có thể vừa bắt đầu gõ trong lúc chờ máy chủ: bỏ kết quả này, lần sau tải lại (OpenAI rà).
    if (auto && interacting()) { schedulePoll(); return; }
    // Lượt định kỳ: nguồn nào lỗi thì giữ giá trị đang hiện của nguồn đó.
    repos = quarantine.status === "fulfilled" ? quarantine.value : auto ? repos : null;
    legacy = leg.status === "fulfilled" ? leg.value : auto ? legacy : null;
    prefill = pre.status === "fulfilled" ? pre.value : auto && plan.status !== "fulfilled" ? prefill : null;
    if (plan.status === "fulfilled") { view = plan.value; loadFailure = null; loadFailures = 0; }
    else {
      // Lượt định kỳ lỗi thì giữ trạng thái đang hiện, báo lỗi và thử lại.
      if (!auto) view = null;
      loadFailure = planErrorDetail(plan.reason, errorText);
      loadFailures++;
    }
    paint();
    schedulePoll();
  }

  // Việc của kế hoạch đang chạy thì tải lại định kỳ, để trạng thái đổi mà không phải rời thẻ (dùng thử staging:
  // việc viết test đã xong mà thẻ vẫn ghi Bản nháp). Đang mở thẻ duyệt hoặc đang gõ thì để lần sau, không xóa chữ đang gõ.
  // Việc viết test và việc xây chưa kết thúc đều theo dõi: Owner bấm Chạy hay Merge ở khung Việc bên cạnh thì thẻ này không biết.
  const RUNNING = new Set(["draft", "running", "auditing", "wait"]);
  function schedulePoll() {
    clearTimeout(pollTimer);
    pollTimer = null;
    const steps = view?.steps;
    const open = [steps?.acceptance?.status, ...(steps?.build ?? []).map((row) => row.status)]
      .some((value) => value && !["merged", "discarded"].includes(value));
    if (!active) return;
    if (!loadFailure && !open && !view?.running && !RUNNING.has(latestPlanWo()?.status)) { watchRun(); return; }
    // Lỗi tải kéo dài thì giãn dần, tối đa 5 phút một lần.
    const delay = Math.min(15000 * 2 ** Math.max(loadFailures - 1, 0), 300000);
    pollTimer = setTimeout(() => {
      pollTimer = null;
      if (!active) return;
      if (interacting()) schedulePoll();
      else void load({ auto: true });
    }, delay);
  }

  // Lượt có thể bắt đầu ở tab khác khi thẻ này đang rảnh: hỏi thưa, chỉ một lệnh đọc, thấy đang chạy mới tải lại.
  function watchRun() {
    const mark = seq;
    const timer = pollTimer = setTimeout(async () => {
      const next = document.hidden ? null : await api("GET", base() + "/plan").catch(() => null);
      if (!active || mark !== seq || pollTimer !== timer) return;
      pollTimer = null;
      if (next?.running && !interacting()) void load({ auto: true });
      else watchRun();
    }, 30000);
  }

  // Mỗi máy công ty chạy một việc một lúc. Sau 3 giây, báo việc đang cản thao tác.
  const WRITING = "Đang chạy người viết";
  // Lượt viết có thể chạy từ khung Việc, không chỉ từ thẻ này.
  const isWriting = () => (busy && status.startsWith(WRITING)) || latestPlanWo()?.status === "running";
  let waitTimer = null;
  function working(label) {
    clearTimeout(waitTimer);
    status = label + "…";
    const mine = epoch, text = status;
    waitTimer = setTimeout(async () => {
      await reloadWos?.().catch(() => {});
      if (mine !== epoch || !busy || status !== text) return;
      const same = String(shown?.distro ?? "").toLowerCase();
      const other = (wos?.() ?? []).find((wo) => wo.status === "running" && String(wo.distro ?? "").toLowerCase() === same
        && !(label === WRITING && wo.wo_type === "plan" && wo.project === shown.project));
      if (!other) return;
      status = label + ": đang đợi máy công ty làm xong việc " + (other.project === shown.project ? "khác của dự án này" : "của dự án " + other.project) + "…";
      const live = root()?.querySelector("[role=status]");
      if (live) live.textContent = status;
    }, 3000);
  }

  // Một thao tác: khóa nút, gửi, báo kết quả, tải lại.
  // Kết quả chỉ được ghi khi vẫn đang ở đúng dự án đã bấm (OpenAI API rà 4b).
  async function act(label, run, { done } = {}) {
    if (busy) return;
    const mine = epoch;
    // Lúc bận các nút bị khóa nên tiêu điểm tạm dời đi; nhớ chỗ cũ để trả lại sau khi tải xong (dùng thử staging).
    const before = root() ? focusSpot(root()) : null;
    busy = true; failure = null; working(label);
    paint();
    let result, error = null;
    try { result = await run(); } catch (e) { error = e; }
    if (mine !== epoch) return;
    busy = false;
    if (error) { status = ""; failure = { ...planErrorDetail(error, errorText), step: before?.step ?? null }; revealFailure = true; }
    else { status = done ? done(result) : "Đã xong: " + label.toLowerCase() + "."; card = null; }
    // WO kế hoạch vừa tạo/chạy phải hiện ngay ở bước Người viết (dùng thử staging: nút Tạo việc còn nguyên sau khi tạo).
    await reloadWos?.().catch(() => {});
    if (mine !== epoch) return;
    await load();
    if (mine === epoch) refocus(before);
  }

  function stepBlock(key, title, state, ...kids) {
    const label = { done: "Xong", current: "Đang ở bước này", later: "Chưa tới", optional: "Không bắt buộc" }[state];
    const head = el("div", { className: "plan-step-head" }, t("h3", title), t("span", label, "chip" + (state === "done" ? " ok" : state === "current" ? " warn" : "")));
    const node = el("section", { className: "ov-block plan-step plan-" + state, ariaLabel: title }, head, ...(state === "later" ? [] : kids));
    if (state === "current") node.setAttribute("aria-current", "step");
    node.dataset.step = key;
    return node;
  }

  const AI_RUNS = [WRITING, "Đang rà kế hoạch", "Đang hỏi Trưởng dự án"];
  async function stopRun() {
    if (!confirm("Dừng lượt đang chạy? Nếu dự án có giấy ủy quyền đang hiệu lực thì giấy cũng dừng.")) return;
    const mine = epoch;
    try { await api("POST", base() + "/plan/stop", {}); }
    catch (error) {
      if (mine !== epoch) return;
      failure = planErrorDetail(error, errorText);
      paint();
      return;
    }
    // Lượt do tab này mở thì act() tự báo; lượt mở từ nơi khác thì tải lại để thấy trạng thái mới.
    if (mine !== epoch || busy) return;
    await reloadWos?.().catch(() => {});
    if (mine === epoch) await load();
  }

  // Thẻ gõ câu xác nhận: Enter = xác nhận, Esc = đóng.
  function confirmCard({ title, kids, phrase, submitLabel, onSubmit }) {
    const inputId = "plan-confirm-input";
    const input = el("input", { type: "text", id: inputId, autocomplete: "off", spellcheck: false });
    const submit = el("button", { type: "submit", textContent: submitLabel, className: "primary" });
    if (busy) { submit.disabled = true; input.disabled = true; }
    const form = el("form", { className: "plan-confirm", onsubmit: (event) => { event.preventDefault(); void onSubmit(input.value); } },
      el("p", {}, t("span", "Gõ đúng câu sau để xác nhận: ", "note"), t("strong", phrase, "plan-phrase")),
      el("label", { htmlFor: inputId, textContent: "Câu xác nhận" }), input,
      el("div", { className: "toolbar" }, submit, el("button", { type: "button", textContent: "Đóng thẻ", onclick: closeCard })));
    const box = el("section", { className: "ov-block plan-card", id: "plan-card", tabIndex: -1 }, t("h3", title), ...kids, form);
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-label", title);
    box.onkeydown = (event) => { if (event.key === "Escape") { event.preventDefault(); closeCard(); } };
    return box;
  }

  function closeCard() {
    const back = card?.returnFocus;
    card = null;
    paint();
    if (back) root()?.querySelector(`[data-opener="${back}"]`)?.focus?.();
  }

  async function openCard(kind, opener, request) {
    if (busy) return;
    const mine = epoch;
    busy = true; failure = null; working("Đang mở thẻ");
    paint();
    let data, error = null;
    try { data = await request(); } catch (e) { error = e; }
    if (mine !== epoch) return;
    busy = false; status = "";
    if (error) failure = planErrorDetail(error, errorText);
    else card = { kind, data, returnFocus: opener };
    paint();
    if (card) root()?.querySelector("#plan-confirm-input")?.focus?.();
  }

  const opener = (label, key, onclick, className) => {
    const node = button(label, onclick, className);
    node.dataset.opener = key;
    return node;
  };
  const expired = (data) => Date.parse(data?.expires_at) <= Date.now();

  // ---- Các bước ----
  function stepK1(state) {
    const id = "plan-goal";
    const area = el("textarea", { id, rows: 5, value: view?.intake?.goal_text ?? "" });
    // Giống ô Trò chuyện: Enter gửi, Shift+Enter xuống dòng.
    area.onkeydown = (event) => {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
      event.preventDefault();
      area.form?.requestSubmit();
    };
    const save = el("button", { type: "submit", textContent: view?.intake ? "Lưu lại ý muốn" : "Lưu ý muốn", className: state === "current" ? "primary" : "" });
    if (busy) save.disabled = true;
    return stepBlock("k1", STEPS[0][1], state,
      t("p", "Viết điều bạn muốn có, bằng lời của bạn. Trưởng dự án sẽ hỏi thêm cho rõ.", "note"),
      el("form", { onsubmit: (event) => { event.preventDefault();
        void act("Lưu ý muốn", () => api("POST", base() + "/k1", { goal_text: area.value })); } },
      el("label", { htmlFor: id, textContent: "Ý muốn" }), area, t("p", "Enter để lưu, Shift+Enter để xuống dòng.", "note"),
      el("div", { className: "toolbar" }, save)));
  }

  function stepK2(state) {
    const rounds = view?.k2?.rounds ?? [], answers = view?.k2?.answers ?? [];
    const latest = rounds.at(-1);
    const kids = [];
    if (latest?.understanding_draft) {
      const d = latest.understanding_draft;
      kids.push(el("details", { className: "plan-file" }, t("summary", "Trưởng dự án hiểu ý bạn như sau"),
        field("Mục tiêu", d.goal), field("Người dùng", d.users), field("Việc chính", (d.tasks ?? []).join("; ")),
        field("Thành công khi", d.success), field("Giới hạn", d.limits),
        field("Giả định", (d.assumptions ?? []).length ? d.assumptions.join("; ") : "không có")));
    }
    if (latest && answers.length < rounds.length) {
      const form = el("form", { className: "plan-k2", onsubmit: (event) => {
        event.preventDefault();
        void act("Gửi trả lời", () => api("POST", base() + "/k2/answer", { round: latest.round, answers: { ...k2Pick } }),
          { done: () => { k2Pick = {}; return "Đã gửi trả lời."; } });
      } });
      for (const q of latest.questions) {
        const set = el("fieldset", {}, t("legend", q.text));
        for (const option of q.options) {
          const id = `plan-${q.id}-${option.id}`;
          const radio = el("input", { type: "radio", name: "plan-" + q.id, id, value: option.id,
            checked: (k2Pick[q.id] ?? q.suggested) === option.id,
            onchange: () => { k2Pick[q.id] = option.id; } });
          if (!(q.id in k2Pick)) k2Pick[q.id] = q.suggested;
          set.append(el("div", { className: "plan-option" }, radio,
            el("label", { htmlFor: id, textContent: option.text + (option.id === q.suggested ? " (đề xuất)" : "") })));
        }
        form.append(set);
      }
      const send = el("button", { type: "submit", textContent: "Gửi trả lời", className: "primary" });
      if (busy) send.disabled = true;
      form.append(el("div", { className: "toolbar" }, send));
      kids.push(t("p", `Vòng hỏi ${latest.round}: chọn một ý cho mỗi câu. Đã chọn sẵn ý đề xuất.`, "note"), form);
    } else {
      kids.push(t("p", rounds.length ? `Đã trả lời ${answers.length} vòng hỏi.` : "Chưa có câu hỏi nào.", "note"),
        button(rounds.length ? "Hỏi thêm một vòng" : "Bắt đầu hỏi", () => act("Đang hỏi Trưởng dự án",
          () => api("POST", base() + "/k2/round", {}), { done: () => "Đã có câu hỏi mới." }), state === "current" ? "primary" : ""));
    }
    return stepBlock("k2", STEPS[1][1], state, ...kids);
  }

  // K4 (không bắt buộc): Owner nhập repo GitHub công khai và mã commit; app tải vào kho cách ly, chọn tối đa 2.
  const LICENSE_NOTE = { GPL: "chỉ học ý", "AGPL-3.0": "chỉ học ý", UNKNOWN: "chưa rõ, chỉ học ý" };
  function stepK4(state) {
    const kids = [t("p", "Nhập repo GitHub công khai và mã commit (40 ký tự) để người viết kế hoạch đọc tham khảo. "
      + "Repo chỉ được đọc, không chạy; tối đa 5 repo trong kho, chọn tối đa 2 cho lượt viết.", "note")];
    if (state !== "later") {
      const urlId = "plan-k4-url", shaId = "plan-k4-sha";
      const url = el("input", { type: "url", id: urlId, placeholder: "https://github.com/chu/repo", autocomplete: "off", spellcheck: false });
      const sha = el("input", { type: "text", id: shaId, placeholder: "40 ký tự 0–9, a–f", autocomplete: "off", spellcheck: false, maxLength: 40 });
      const go = el("button", { type: "submit", textContent: "Thêm repo mẫu" });
      if (busy) { go.disabled = true; url.disabled = true; sha.disabled = true; }
      kids.push(el("form", { className: "plan-k4", onsubmit: (event) => {
        event.preventDefault();
        void act("Đang tải repo mẫu", () => api("POST", base() + "/quarantine/fetch", { repo_url: url.value.trim(), commit_sha: sha.value.trim().toLowerCase() }),
          { done: (row) => `Đã tải: ${row.files} tệp văn bản, giấy phép ${row.license}.` });
      } }, el("label", { htmlFor: urlId, textContent: "Địa chỉ repo" }), url, el("label", { htmlFor: shaId, textContent: "Mã commit" }), sha,
      el("div", { className: "toolbar" }, go)));
    }
    const list = repos?.repos ?? [];
    if (!repos) kids.push(t("p", "Chưa đọc được kho repo mẫu.", "note"));
    else if (!list.length) kids.push(t("p", "Kho chưa có repo nào.", "note"));
    else {
      const chosen = new Set(repos.selected ?? []);
      const save = (next) => act("Lưu lựa chọn", () => api("POST", base() + "/quarantine/select", { ids: next }), { done: () => "Đã lưu lựa chọn repo mẫu." });
      kids.push(el("table", { className: "ov-summary plan-k4-list" }, t("caption", "Kho repo mẫu"),
        el("thead", {}, el("tr", {}, ...["Repo", "Giấy phép", "Tệp đọc được", "Dùng cho lượt viết", "Thao tác"].map((label) => el("th", { scope: "col", textContent: label })))),
        el("tbody", {}, ...list.map((row) => {
          const cell = (label, ...nodes) => { const td = el("td", {}, ...nodes); td.dataset.label = label; return td; };
          // Tên truy cập của từng ô chọn và nút Xóa có tên repo và 7 ký tự đầu mã commit, để trình đọc màn hình
          // phân biệt được (OpenAI API rà 0b). Ô chọn có data-fkey để giữ tiêu điểm sau khi lưu.
          const del = (label, who) => {
            const node = button("Xóa", () => act("Xóa " + who, () => api("POST", base() + "/quarantine/" + encodeURIComponent(row.id) + "/delete", { confirm: row.id })), "", "k4:del:" + row.id);
            node.setAttribute("aria-label", label);
            return node;
          };
          if (row.broken) {
            return el("tr", {}, el("th", { scope: "row", textContent: "Repo lỗi trong kho" }), cell("Giấy phép", t("span", NA)),
              cell("Tệp đọc được", t("span", NA)), cell("Dùng cho lượt viết", t("span", "không")),
              cell("Thao tác", del("Xóa repo lỗi trong kho", "repo lỗi")));
          }
          const name = row.repo_url.replace(/^https:\/\/github\.com\//, "");
          const who = name + " (" + row.commit_sha.slice(0, 7) + ")";
          const boxId = "plan-k4-pick-" + row.id;
          const box = el("input", { type: "checkbox", id: boxId, checked: chosen.has(row.id),
            disabled: busy || (!chosen.has(row.id) && chosen.size >= 2),
            onchange: () => void save(box.checked ? [...chosen, row.id] : [...chosen].filter((id) => id !== row.id)) });
          box.dataset.fkey = "k4:pick:" + row.id;
          box.setAttribute("aria-label", (chosen.has(row.id) ? "Đã chọn " : "Chọn ") + who + " cho lượt viết");
          return el("tr", {},
            el("th", { scope: "row" }, t("span", name), tech("Commit " + row.commit_sha)),
            cell("Giấy phép", t("span", row.license === "UNKNOWN" ? "Chưa rõ (chỉ học ý)"
              : row.license + (LICENSE_NOTE[row.license] ? " (" + LICENSE_NOTE[row.license] + ")" : ""))),
            cell("Tệp đọc được", t("span", String(row.files))),
            cell("Dùng cho lượt viết", el("span", {}, box, el("label", { htmlFor: boxId, textContent: chosen.has(row.id) ? " Đã chọn" : " Chọn" }))),
            cell("Thao tác", del("Xóa " + who + " khỏi kho", who)));
        }))));
    }
    const node = stepBlock("k4", "Repo mẫu", state === "later" ? "later" : "optional", ...kids);
    return node;
  }

  function stepWrite(state) {
    const wo = latestPlanWo();
    const kids = [t("p", "Người viết đọc mã và tài liệu, soạn kế hoạch tổng và chia việc cho giai đoạn kế.", "note")];
    if (wo) {
      // Danh sách việc chỉ tải lại khi lượt viết xong; trong lúc chờ không hiện kết quả của lượt trước.
      const writing = isWriting();
      kids.push(field("Việc lập kế hoạch", (wo.title || "Lập kế hoạch") + " · " + woStatusText(writing ? "running" : wo.status)));
      if (writing) kids.push(t("p", "Người viết đang làm, thường mất vài phút. Có thể rời thẻ này, việc vẫn chạy.", "note"));
      else if (wo.status === "blocked" && wo.reason) kids.push(field("Lý do", PLAN_WO_REASON_VI[wo.reason] ?? "Lượt viết bị chặn. Xem Nhật ký ở Cài đặt và máy, mục Trạng thái."));
      if (!writing && wo.status === "blocked" && wo.reason === "plan_turn_cap") {
        kids.push(t("p", "Muốn chạy thêm lượt viết thì tăng mục Tổng số lượt AI để lập và rà kế hoạch trong Luật của dự án, hoặc nâng cỡ dự án. Các lượt đã dùng vẫn được tính.", "note"),
          ...((sizeOf() ?? "small") === SIZE_ORDER.at(-1) ? [] : [raiseSize(sizeOf() ?? "small")]));
      }
      kids.push(
        el("div", { className: "toolbar" },
          button(view?.review?.draft ? "Viết lại kế hoạch" : "Chạy người viết kế hoạch", () => act(WRITING,
            () => api("POST", base() + "/plan/wo/" + encodeURIComponent(wo.wo_id) + "/run", {}), { done: (r) => r?.status === "blocked" ? "Lượt viết bị chặn, xem lý do ở bước 3." : "Đã chạy xong lượt viết." }),
          state === "current" ? "primary" : ""),
          button("Mở việc lập kế hoạch", () => openWo(wo), "link")));
    } else {
      kids.push(button("Tạo việc lập kế hoạch", () => act("Tạo việc lập kế hoạch",
        () => api("POST", base() + "/plan/wo", { title: "Lập kế hoạch " + shown.project })), state === "current" ? "primary" : ""));
    }
    if (view?.review?.draft && !isWriting()) kids.push(field("Bản kế hoạch mới nhất", "Đã có, do " + (VENDOR_VI[view.review.draft.writer_vendor] ?? "hãng khác") + " viết"), tech("Mã bản " + short(view.review.draft.digest)));
    return stepBlock("write", STEPS[2][1], state, ...kids);
  }

  function stepK7(state) {
    const review = view?.review ?? {};
    if (!review.draft && review.approval?.active) {
      return stepBlock("k7", STEPS[3][1], state, t("p", "Bản đang dùng đã rà và duyệt. Chưa có bản mới để rà.", "note"));
    }
    const reports = (review.reports ?? []).filter((r) => r.digest === review.draft?.digest);
    const blocking = (review.open_findings ?? []).filter(blocksApproval);
    const reasons = review.gate?.ok ? [] : (review.gate?.reasons ?? []);
    const kids = [];
    kids.push(reports.length
      ? el("ul", { className: "ov-list" }, ...reports.map((r) => t("li", `${reportText(r)} · ${when(r.at)}`)))
      : t("p", review.gate?.ok ? NOT_REVIEWED : "Chưa có lượt rà nào trên bản này.", review.gate?.ok ? "warn" : "note"));
    if (review.single_vendor) kids.push(t("p", SINGLE_VENDOR_NOTE, "note"));
    kids.push(field("Lỗi nặng còn mở", String(blocking.length)));
    if (blocking.length) kids.push(el("ul", { className: "ov-list" }, ...blocking.slice(0, 10).map((f) => t("li", f.text))));
    kids.push(...notesOf(review.open_findings, review.draft?.digest));
    if (reasons.length) kids.push(el("ul", { className: "ov-list plan-reasons" }, ...reasons.map((code) => t("li", PLAN_CODE_VI[code] ?? GENERIC))));
    // Đã đủ lượt rà đạt thì hãng đó không rà lại cùng bản.
    // Bản vừa bị người rà chê thì rà lại y nguyên không có ích: người viết sửa theo góp ý rồi mới rà tiếp.
    const wo = latestPlanWo();
    if (!review.gate?.ok && reports.at(-1)?.verdict === "FAIL" && wo) kids.push(button("Viết lại theo góp ý", () => act(WRITING,
      () => api("POST", base() + "/plan/wo/" + encodeURIComponent(wo.wo_id) + "/run", {}), { done: (r) => r?.status === "blocked" ? "Lượt viết bị chặn, xem lý do ở bước 3." : "Người viết đã làm xong." }),
    state === "current" ? "primary" : ""));
    else if (!review.gate?.ok) kids.push(button("Rà kế hoạch", () => act("Đang rà kế hoạch", () => api("POST", base() + "/plan/k7", {}),
      { done: () => "Đã rà xong một lượt." }), state === "current" ? "primary" : ""));
    return stepBlock("k7", STEPS[3][1], state, ...kids);
  }

  // Ghi chú không chặn: giữ mở trên thẻ để Owner biết trước khi duyệt (II-B4).
  // Mã ghi chú mang 8 ký tự đầu của bản được rà: nêu ở bản trước thì nói rõ, kẻo Owner tìm không thấy trong bản này.
  const notesOf = (findings, digest) => {
    const older = ({ finding_id: id }) => digest && typeof id === "string" && !id.startsWith("F-" + digest.slice(0, 8));
    const notes = (findings ?? []).filter((f) => !blocksApproval(f));
    return notes.length ? [t("h4", `Ghi chú của người rà, không chặn duyệt (${notes.length})`),
      el("ul", { className: "ov-list" }, ...notes.map((f) => t("li", `${f.severity === "Medium" ? "Vừa" : "Nhẹ"}${older(f) ? " (nêu ở bản trước, chưa đóng)" : ""}: ${f.text}`)))] : [];
  };

  function approvalCardView(data) {
    const kids = [field("Phiên bản", "v" + data.version), field("Cỡ dự án", SIZE_VI[data.size] ?? NA)];
    if (Array.isArray(data.changes)) {
      const kind = { added: "Thêm mới", removed: "Bỏ đi", changed: "Sửa" };
      kids.push(t("h4", data.changes.length ? "Phần thay đổi so với bản đang dùng" : "Không có tệp nào thay đổi"));
      for (const change of data.changes) {
        const name = String(change.path ?? "").replace(/^plan\//, "");
        kids.push(el("details", { className: "plan-file" }, t("summary", (kind[change.kind] ?? "Sửa") + ": " + name),
          ...(change.old_text != null ? [t("h5", "Bản đang dùng"), el("pre", { className: "ov-doc-text", textContent: change.old_text, tabIndex: 0 })] : []),
          ...(change.new_text != null ? [t("h5", "Bản mới"), el("pre", { className: "ov-doc-text", textContent: change.new_text, tabIndex: 0 })] : [])));
      }
    }
    // Đã có phần thay đổi thì toàn văn gộp vào một dòng mở ra, khỏi thấy hai lần cùng tên tệp.
    const texts = [];
    for (const file of data.files ?? []) {
      texts.push(el("details", { className: "plan-file" }, t("summary", file.path.replace(/^plan\//, "")),
        el("pre", { className: "ov-doc-text", textContent: file.text, tabIndex: 0 })));
    }
    if (data.changes?.length && texts.length) kids.push(el("details", { className: "plan-file" }, t("summary", `Toàn văn bản mới (${texts.length} tệp)`), ...texts));
    else kids.push(...texts);
    kids.push(t("h4", "Năm thông số phiếu tự động"),
      el("dl", { className: "plan-params" }, ...preapprovalRows(data.preapproval).flatMap((row) => [t("dt", row.label), t("dd", row.value)])));
    kids.push(t("h4", "Ngân sách"), t("p", data.stop_turn_pct === 0 ? "Phiếu không dừng theo trần lượt (bạn đã tắt trong luật của dự án)."
      : `Phiếu dừng khi một hãng đã dùng ${data.stop_turn_pct ?? 80}% trần lượt của hãng đó. Trần do AO tính theo số việc và số lượt rà của dự án.`, "note"));
    // Trần lượt của chính bản đang duyệt (không mượn số của bản đang dùng).
    if (data.turn_caps?.length) kids.push(budgetTable({ by_vendor: data.turn_caps }));
    kids.push(t("h4", "Lượt rà"), ...(data.single_vendor ? [t("p", SINGLE_VENDOR_NOTE, "note")] : []),
      data.reports?.length ? el("ul", { className: "ov-list" }, ...data.reports.map((r) => t("li", `${reportText(r)} · ${when(r.at)}`))) : t("p", NOT_REVIEWED, "warn"));
    kids.push(...notesOf(data.open_findings, data.new_digest));
    if (expired(data)) kids.push(t("p", "Thẻ đã hết hạn. Đóng và mở thẻ mới.", "error"));
    return kids;
  }

  function budgetTable(budget) {
    // Thẻ duyệt chưa có lượt nào đã dùng: bỏ cột Đã dùng.
    const used = budget.by_vendor.some((row) => row.used !== undefined);
    const cell = (label, value) => { const td = t("td", String(value)); td.dataset.label = label; return td; };
    return el("table", { className: "ov-summary plan-budget" }, t("caption", "Trần lượt theo hãng"),
      el("thead", {}, el("tr", {}, ...["Hãng", "Trần", "Dừng ở", ...(used ? ["Đã dùng"] : [])]
        .map((label) => el("th", { scope: "col", textContent: label })))),
      el("tbody", {}, ...budget.by_vendor.map((row) => el("tr", {},
        el("th", { scope: "row", textContent: VENDOR_VI[row.vendor] ?? "Hãng khác" }),
        cell("Trần", row.cap), cell("Dừng ở", row.stop_at ?? "không dừng"), ...(used ? [cell("Đã dùng", row.used ?? 0)] : [])))));
  }

  function stepK8(state) {
    const review = view?.review ?? {};
    const activeV = review.approval?.active;
    const action = activeV ? "approve-change" : "approve";
    const kids = [];
    if (activeV) kids.push(field("Bản đang dùng", `Phiên bản ${activeV.version}, duyệt lúc ${when(activeV.approved_at)}`), tech("Mã bản " + short(activeV.digest)));
    if (card?.kind === "k8") {
      const data = card.data;
      kids.push(confirmCard({ title: action === "approve" ? "Thẻ duyệt kế hoạch" : "Thẻ duyệt đổi kế hoạch",
        kids: approvalCardView(data), phrase: data.phrase, submitLabel: "Duyệt",
        onSubmit: (confirm) => act("Đang duyệt", () => api("POST", base() + "/plan/" + data.action,
          { nonce: data.nonce, confirm, new_digest: data.new_digest }), { done: () => { onApproved(); return "Đã duyệt kế hoạch."; } }) }));
    } else if (state === "current") {
      kids.push(opener(action === "approve" ? "Mở thẻ duyệt" : "Mở thẻ duyệt đổi", "k8",
        () => openCard("k8", "k8", () => api("POST", base() + "/plan/approval-card", { action })), "primary"));
    }
    const size = sizeOf();
    // Thẻ duyệt đang mở đã có dòng Cỡ dự án.
    if (size && !card) {
      const higher = SIZE_ORDER.slice(SIZE_ORDER.indexOf(size) + 1);
      kids.push(field("Cỡ dự án", SIZE_VI[size]));
      if (higher.length) kids.push(raiseSize(size));
      else if (!higher.length && !view?.one_reviewer) kids.push(t("p", LARGE_NOTE, "note"));
    }
    return stepBlock("k8", STEPS[4][1], state, ...kids);
  }

  // Nâng cỡ chỉ tăng; dùng ở bước 5 và khi lượt viết hết trần (cỡ chưa ghi tính là Nhỏ).
  const raiseSize = (size) => el("div", {},
    ...(view?.one_reviewer ? [] : [t("p", LARGE_NOTE, "note")]),
    el("div", { className: "toolbar" }, ...SIZE_ORDER.slice(SIZE_ORDER.indexOf(size) + 1)
      .map((next) => button("Nâng lên cỡ " + SIZE_VI[next], () => act("Nâng cỡ", () => api("PUT", base() + "/size", { size: next }))))));

  const sizeOf = () => {
    const rows = view?.turns?.rows ?? [];
    const last = [...rows].reverse().find((row) => SIZE_ORDER.includes(row.size));
    // Cỡ vừa nâng nằm ở sổ dự án, lượt cũ vẫn ghi cỡ cũ: lấy cỡ lớn hơn.
    return SIZE_ORDER[Math.max(SIZE_ORDER.indexOf(view?.size), SIZE_ORDER.indexOf(last?.size))] ?? null;
  };

  function stepDesign(state) {
    const steps = view?.steps ?? {};
    const kids = [];
    if (steps.design) kids.push(field("Đã chốt lúc", when(steps.design.at)));
    if (card?.kind === "design") {
      const data = card.data;
      const list = (items, show) => (items?.length ? el("ul", { className: "ov-list" }, ...items.map((x, i) => t("li", show(x, i)))) : t("p", NA, "note"));
      kids.push(confirmCard({ title: "Thẻ chốt Thiết kế giai đoạn " + data.phase,
        kids: [t("h4", "Tiêu chí nghiệm thu"), list(data.criteria, (c) => c.text),
          t("h4", "Phạm vi tệp test"), list(data.accept_globs, (g) => g),
          t("h4", "Việc của giai đoạn"), list(data.wos, (w, i) => w.title || "Việc " + (i + 1)),
          t("h4", "Lượt rà"), ...(data.single_vendor ? [t("p", SINGLE_VENDOR_NOTE, "note")] : []), list(data.reports, reportText),
          ...(expired(data) ? [t("p", "Thẻ đã hết hạn. Đóng và mở thẻ mới.", "error")] : [])],
        phrase: data.phrase, submitLabel: "Chốt Thiết kế",
        onSubmit: (confirm) => act("Đang chốt Thiết kế", () => api("POST", base() + "/plan/design/complete",
          { nonce: data.nonce, confirm, digest: data.digest }), { done: () => "Đã chốt Thiết kế." }) }));
    } else if (state === "current") {
      kids.push(t("p", "Xem lại tiêu chí và phạm vi test của giai đoạn, rồi chốt để bắt đầu viết test nghiệm thu.", "note"),
        opener("Mở thẻ chốt Thiết kế", "design", () => openCard("design", "design",
          () => api("POST", base() + "/plan/approval-card", { action: "design" })), "primary"));
    }
    return stepBlock("design", STEPS[5][1], state, ...kids);
  }

  function stepAccept(state) {
    const acc = view?.steps?.acceptance ?? null;
    if (view?.steps?.accept_required === false && !acc?.wo_id) {
      return stepBlock("accept", STEPS[6][1], state, t("p", "Luật của dự án đặt là không đòi test nghiệm thu nên bỏ qua bước này.", "note"));
    }
    const wo = acc?.wo_id ? projectWos().find((row) => row.wo_id === acc.wo_id) : null;
    const kids = [t("p", "Một hãng khác hãng viết kế hoạch viết test cho từng tiêu chí. Test phải hỏng trên bản hiện tại vì tính năng chưa có.", "note")];
    const primary = state === "current" ? "primary" : "";
    if (!acc?.wo_id) {
      kids.push(button("Tạo việc viết test", () => act("Tạo việc viết test", () => api("POST", base() + "/plan/acceptance-wo", {})), primary));
    } else {
      kids.push(field("Việc viết test", woStatusText(acc.status)), field("Bộ test", acc.pinned ? "Đã khóa nội dung" : "Chưa khóa"),
        field("Test nhận ra tính năng còn thiếu", acc.red ? "Đúng" : "Chưa kiểm"));
      const row = el("div", { className: "toolbar" });
      if (wo) row.append(button("Mở việc viết test", () => openWo(wo), "link"));
      if (!acc.pinned && acc.status === "ready") row.append(button("Khóa bộ test", () => act("Khóa bộ test", () => api("POST", base() + "/plan/acceptance/pin", {})), primary, "accept:pin"));
      else if (!acc.pinned) kids.push(t("p", "Khóa được khi việc viết test đã viết xong và được rà đạt.", "note"));
      else if (!acc.red) row.append(button("Kiểm test trên bản chưa có tính năng", () => act("Đang kiểm test", () => api("POST", base() + "/plan/acceptance/red", {}),
        { done: () => "Test nhận ra đúng tính năng còn thiếu." }), primary, "accept:red"));
      kids.push(row);
    }
    return stepBlock("accept", STEPS[6][1], state, ...kids);
  }

  // Dùng thử staging: việc xây merge hết mà việc viết test không merge được, vì cổng đòi bộ test xanh trên nhánh chính
  // nhưng không có nút nào chạy bước đó.
  function closeBlock() {
    const steps = view?.steps, acc = steps?.acceptance;
    if (steps?.accept_required === false && phaseClosed(steps)) {
      return [t("h4", "Giai đoạn đã xong"),
        t("p", "Mọi việc đã ở trên nhánh chính. Muốn làm tiếp: sửa ý muốn ở bước 1 nếu cần, rồi bấm Viết lại kế hoạch ở bước 3.", "note")];
    }
    if (!buildMerged(steps) || !acc?.wo_id) return [];
    const wo = projectWos().find((row) => row.wo_id === acc.wo_id);
    if (acc.status === "merged") {
      return [t("h4", "Giai đoạn đã xong"),
        t("p", "Mọi việc và bộ test nghiệm thu đã ở trên nhánh chính. Muốn làm tiếp: sửa ý muốn ở bước 1 nếu cần, rồi bấm Viết lại kế hoạch ở bước 3.", "note")];
    }
    const row = el("div", { className: "toolbar" },
      button("Chạy test nghiệm thu trên nhánh chính", () => act("Đang chạy test nghiệm thu trên nhánh chính",
        () => api("POST", base() + "/plan/green", { wo_id: acc.wo_id }), { done: () => "Bộ test nghiệm thu đạt trên nhánh chính." }),
      acc.main_green_at ? "" : "primary", "build:close"));
    if (acc.main_green_at && wo) row.append(button("Mở việc viết test để merge", () => openWo(wo), "primary", "build:close-open"));
    return [t("h4", "Khép giai đoạn"),
      t("p", "Mọi việc đã merge. Chạy lại bộ test nghiệm thu trên nhánh chính, đạt thì merge việc viết test để giữ bộ test trong dự án.", "note"),
      ...(acc.main_green_at ? [field("Test nghiệm thu trên nhánh chính", "Đạt lúc " + when(acc.main_green_at)),
        t("p", "Nếu nhánh chính đổi sau lúc đó, AO không cho merge; chạy lại test ở đây rồi merge.", "note")] : []), row];
  }

  function stepBuild(state) {
    const build = view?.steps?.build;
    const kids = [];
    if (!Array.isArray(build)) kids.push(t("p", "Chưa đọc được danh sách việc của giai đoạn.", "note"));
    else {
      const list = projectWos();
      const nameOf = new Map(build.map((row, i) => [row.plan_wo_id, row.title || "Việc " + (i + 1)]));
      const created = new Set(build.filter((row) => row.wo_id).map((row) => row.plan_wo_id));
      const canCreate = (row) => !row.wo_id && (row.after ?? []).every((id) => created.has(id));
      const canGreen = (row) => Boolean(row.wo_id) && ["ready", "ready_backlog", "ready_unreviewed"].includes(row.status) && row.green === false;
      const firstAction = state === "current" ? build.find((row) => canCreate(row) || canGreen(row))?.plan_wo_id : null;
      kids.push(el("table", { className: "ov-summary plan-build" }, t("caption", "Việc của giai đoạn"),
        el("thead", {}, el("tr", {}, ...["Việc", "Làm sau", "Trạng thái", "Thao tác"].map((label) => el("th", { scope: "col", textContent: label })))),
        el("tbody", {}, ...build.map((row) => {
          const wo = row.wo_id ? list.find((item) => item.wo_id === row.wo_id) : null;
          const ops = el("td", {});
          const main = row.plan_wo_id === firstAction ? "primary" : "";
          if (canCreate(row)) ops.append(button("Tạo việc", () => act("Tạo việc “" + nameOf.get(row.plan_wo_id) + "”",
            () => api("POST", base() + "/plan/build-wo", { wo_id: row.plan_wo_id })), main, "build:create:" + row.plan_wo_id));
          else if (!row.wo_id) ops.append(t("span", "Chờ việc làm trước được tạo", "note"));
          else {
            if (wo) ops.append(button("Mở việc xây", () => openWo(wo), "link", "build:open:" + row.plan_wo_id));
            if (canGreen(row)) {
              ops.append(button("Chạy test nghiệm thu", () => act("Đang chạy test nghiệm thu cho “" + nameOf.get(row.plan_wo_id) + "”",
                () => api("POST", base() + "/plan/green", { wo_id: row.wo_id }), { done: () => "Bộ test nghiệm thu đạt trên việc này." }),
              main, "build:green:" + row.plan_wo_id));
            }
          }
          const cell = (label, ...nodes) => { const td = el("td", {}, ...nodes); td.dataset.label = label; return td; };
          return el("tr", {},
            el("th", { scope: "row", textContent: nameOf.get(row.plan_wo_id) }),
            cell("Làm sau", t("span", row.after?.length ? row.after.map((id) => nameOf.get(id) ?? "việc khác").join(", ") : "không")),
            cell("Trạng thái", t("span", woStatusText(row.status) + (row.green ? " · test nghiệm thu đạt" : row.green === null ? " · chưa đọc được kết quả test nghiệm thu" : ""))),
            (ops.dataset.label = "Thao tác", ops));
        }))));
    }
    kids.push(...closeBlock());
    if (prefill && !buildMerged(view?.steps)) {
      kids.push(t("h4", "Phiếu tự động (điền sẵn từ kế hoạch)"),
        el("dl", { className: "plan-params" }, ...preapprovalRows({ ...prefill, task_ids: prefill.wo_ids, max_wo: prefill.max_wo })
          .flatMap((row) => [t("dt", row.label), t("dd", row.value)])));
      if (prefill.budget?.by_vendor?.length) kids.push(budgetTable(prefill.budget));
      kids.push(t("p", "Bạn tự mở phiếu bằng nút “Chạy cả loạt” ở thẻ Trò chuyện; các giá trị không được vượt mức trên.", "note"),
        button("Sang thẻ Trò chuyện", () => openChat?.()));
    }
    return stepBlock("build", STEPS[7][1], state, ...kids);
  }

  // ---- Dự án cũ ----
  function legacyBlock() {
    const row = legacyRow();
    if (!legacy || !row) return null;
    if (row.confirmed || row.need_plan === false) return null;
    // Đã có kế hoạch được duyệt thì việc xây không còn khóa vì lý do này.
    if (view?.review?.approval?.active) return null;
    const kids = [t("p", "Dự án có từ trước V1.22. Việc xây đang khóa tới khi bạn lập kế hoạch, hoặc xác nhận dùng luồng cũ.")];
    if (card?.kind === "legacy") {
      const data = card.data;
      kids.push(confirmCard({ title: "Dùng luồng cũ cho " + shown.project, kids: [t("p", data.warning, "note")],
        phrase: data.phrase, submitLabel: "Xác nhận",
        onSubmit: (confirm) => act("Đang xác nhận", () => api("POST", "/api/plan-legacy/confirm",
          { distro: row.distro, project: row.project, nonce: data.nonce, confirm }), { done: () => "Đã chuyển dự án sang luồng cũ." }) }));
    } else {
      kids.push(opener("Dùng luồng cũ…", "legacy", () => openCard("legacy", "legacy",
        () => api("POST", "/api/plan-legacy/card", { distro: row.distro, project: row.project }))));
    }
    return el("section", { className: "ov-block plan-legacy", ariaLabel: "Dự án cũ" }, t("h3", "Dự án có từ trước"), ...kids);
  }

  function paint() {
    const node = root();
    if (!node || !shown) return;
    const kids = [];
    const live = el("p", { className: "note plan-live", textContent: status });
    live.setAttribute("role", "status");
    live.setAttribute("aria-live", "polite");
    kids.push(live);
    // A30-2: nút Dừng phải bấm được khi mọi nút khác đang khóa vì lượt AI đang chạy.
    if (view?.running || isWriting() || (busy && AI_RUNS.some((label) => status.startsWith(label)))) {
      kids.push(el("div", { className: "toolbar" }, el("button", { type: "button", className: "danger", textContent: "Dừng lượt đang chạy", onclick: stopRun })));
    }
    const alertOf = (problem) => {
      const alert = el("div", { className: "error" }, t("p", problem.text),
        ...(problem.reasons.length ? [el("ul", {}, ...problem.reasons.map((r) => t("li", r)))] : []),
        ...(problem.technical ? [el("details", {}, t("summary", "Chi tiết kỹ thuật"), t("code", problem.technical))] : []));
      alert.setAttribute("role", "alert");
      return alert;
    };
    if (loadFailure) kids.push(alertOf(loadFailure));
    // Lỗi của nút nào hiện ngay trong bước của nút đó; không rõ bước thì hiện ở đầu thẻ (dùng thử staging: lỗi nằm ngoài màn hình).
    const inStep = view && failure?.step && failure.step !== "k4" ? failure.step : null;
    if (failure && !inStep) kids.push(alertOf(failure));
    if (legacy && legacy.flag_on === false) kids.push(t("p", "Tính năng Lập kế hoạch đang tắt: dự án mới không chạy được việc xây.", "error"));
    const row = legacyRow();
    if (row?.confirmed) {
      kids.push(t("p", "Dự án này chạy theo luồng cũ, không có kế hoạch.", "note"));
      node.replaceChildren(...kids);
      return;
    }
    const legacyNode = legacyBlock();
    if (legacyNode) kids.push(legacyNode);
    if (!view) {
      if (!loadFailure) kids.push(t("p", "Đang tải kế hoạch…", "note"));
      node.replaceChildren(...kids);
      return;
    }
    const current = isWriting() ? "write" : nextStep(view, latestPlanWo());
    const order = STEPS.map(([key]) => key);
    const stateOf = (key) => (current === "done" ? "done" : order.indexOf(key) < order.indexOf(current) ? "done" : key === current ? "current" : "later");
    const render = { k1: stepK1, k2: stepK2, write: stepWrite, k7: stepK7, k8: stepK8, design: stepDesign, accept: stepAccept, build: stepBuild };
    // Repo mẫu nằm giữa Làm rõ và Người viết; mở khi đã tới bước viết, chỉ còn xem sau khi có kế hoạch được duyệt.
    const k4State = current !== "done" && order.indexOf(current) < order.indexOf("write") ? "later" : "optional";
    const draw = (key) => {
      const block = render[key](stateOf(key));
      if (key === inStep) block.append(alertOf(failure));
      return block;
    };
    const list = el("div", { className: "plan-steps" }, ...order.flatMap((key) => key === "write" ? [stepK4(k4State), draw(key)] : [draw(key)]));
    kids.push(list);
    const spot = focusSpot(node);
    node.replaceChildren(...kids);
    restoreFocus(node, spot);
    if (revealFailure && failure) {
      revealFailure = false;
      node.querySelector(".error[role=alert]")?.scrollIntoView({ block: "nearest" });
    }
  }

  // Vẽ lại làm mất phần tử đang có tiêu điểm: nhớ theo id, hoặc theo bước + thứ tự trong bước.
  const FOCUSABLE = "button, input, textarea, select, summary, pre[tabindex]";
  function focusSpot(node) {
    const active = document.activeElement;
    if (!active || !node.contains(active)) return null;
    const step = active.closest("[data-step]");
    const pool = step ? [...step.querySelectorAll(FOCUSABLE)] : [];
    return { id: active.id, fkey: active.dataset?.fkey ?? "", step: step?.dataset.step ?? null, index: pool.indexOf(active), label: active.textContent };
  }
  function restoreFocus(node, spot) {
    if (!spot) return;
    let target = spot.id ? node.querySelector("#" + CSS.escape(spot.id)) : null;
    if (!target && spot.fkey) target = node.querySelector(`[data-fkey="${CSS.escape(spot.fkey)}"]`);
    const step = spot.step ? node.querySelector(`[data-step="${spot.step}"]`) : null;
    if (!target && step && !spot.fkey) {
      const pool = [...step.querySelectorAll(FOCUSABLE)];
      target = pool.find((item, i) => i === spot.index && item.textContent === spot.label) ?? null;
    }
    // Nút cũ biến mất (bước đã xong): chuyển tới việc kế tiếp, không để tiêu điểm rơi về đầu trang.
    if (!target || target.disabled) target = node.querySelector('[aria-current="step"] .primary:not([disabled])')
      ?? node.querySelector('[aria-current="step"]');
    if (target && !target.hasAttribute("tabindex") && target.tagName === "SECTION") target.tabIndex = -1;
    target?.focus?.({ preventScroll: true });
  }

  // Chỉ trả tiêu điểm về đúng phần tử cũ (theo id hoặc data-fkey) nếu nó còn và dùng được; không thì giữ nguyên.
  function refocus(spot) {
    const node = root();
    if (!node || !spot || (!spot.id && !spot.fkey)) return;
    const target = (spot.id && node.querySelector("#" + CSS.escape(spot.id)))
      || (spot.fkey && node.querySelector(`[data-fkey="${CSS.escape(spot.fkey)}"]`)) || null;
    if (target && !target.disabled) target.focus({ preventScroll: true });
  }

  return {
    // Gọi khi đổi tab hoặc đổi dự án.
    show(on) {
      active = on;
      const next = target?.();
      if (!on || !next?.project) { seq++; clearTimeout(pollTimer); pollTimer = null; return; }
      if (shown?.key !== keyOf(next)) {
        shown = { ...next, key: keyOf(next) };
        epoch++; busy = false;
        view = null; prefill = null; card = null; failure = null; loadFailure = null; status = ""; k2Pick = {};
        root()?.replaceChildren(t("p", "Đang tải kế hoạch…", "note"));
      }
      void load();
    },
    reload: () => load(),
  };
}
