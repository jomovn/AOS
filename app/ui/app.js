// Giao diện AI Orchestra (WP-08, WP-11). Không framework; chỉ dùng textContent để hiển thị dữ liệu (không innerHTML).
import { createDashboard, createSystemLogNode } from "./dash.js";
import { createChat } from "./chat.js";
import { createOverview } from "./overview.js";
import { createPlan, PLAN_CODE_VI } from "./plan.js";
import { closeWorkDrawer, createContext, openWorkPane } from "./context.js";
import { createAutoUi } from "./auto.js";
import { createMandate } from "./mandate.js";
import { createRelease } from "./release.js";
import { createKeysController } from "./keys.js";
import { alertsFrom, createOwnerNotifier, createShell, createToasts, disableSidebarsOnQuit, formatDistroChecks, formatV03Error, isPlainLinkClick, isV03Error, kindFirst, renderRichError, resolveViewFocusTarget, v03UserMessage, viewOf, withSecretAsk } from "./shell.js";
import { createThemeController, THEME_LABELS } from "./theme.js";

const theme = createThemeController();
theme.start();

// V1.20.2: nhãn, dải mép trên 4px, tiêu đề tab và cảnh báo dán khóa cho bản STAGING (chỉ dùng textContent).
export const STAGING_TITLE_PREFIX = "[STAGING] ";
export const STAGING_BADGE_TEXT = "STAGING";
export const STAGING_KEY_WARNING = "Đây là bản STAGING. Chỉ dán khóa dành riêng cho staging.";
export const UNKNOWN_INSTANCE_KEY_WARNING = "Chưa xác định được bản đang chạy, hãy tải lại trang";

let confirmedInstance = null;
let stagingVisualApplied = false;
export const getInstance = () => confirmedInstance;

function findElementById(doc, id) {
  const node = typeof doc.getElementById === "function" ? doc.getElementById(id) : doc.querySelector?.(`#${id}`);
  return node && node.id === id ? node : null;
}

function readHtmlInstanceMarker(doc = document) {
  const meta = doc?.querySelector?.('meta[name="orch-instance"]');
  if (!meta) return "absent";
  if (typeof meta.tagName === "string" && meta.tagName.toUpperCase() !== "META") return "absent";
  const val = meta.getAttribute?.("content") ?? meta.content;
  return val === "staging" ? "staging" : "invalid";
}

function applyStagingVisual(isStaging, doc = document) {
  if (stagingVisualApplied && !isStaging) return;
  if (isStaging) stagingVisualApplied = true;
  const active = stagingVisualApplied || isStaging;
  if (!doc) return;

  const curTitle = typeof doc.title === "string" ? doc.title : "";
  if (active) {
    const base = curTitle || "AI Orchestra";
    if (!base.startsWith(STAGING_TITLE_PREFIX)) doc.title = STAGING_TITLE_PREFIX + base;
  } else if (curTitle.startsWith(STAGING_TITLE_PREFIX)) {
    doc.title = curTitle.slice(STAGING_TITLE_PREFIX.length);
  }

  const body = doc.body ?? null;
  if (body?.classList?.toggle) body.classList.toggle("is-staging", active);
  else if (body?.classList) {
    if (active) body.classList.add?.("is-staging");
    else body.classList.remove?.("is-staging");
  }

  const existingBar = findElementById(doc, "staging-bar");
  if (active) {
    if (!existingBar && body) {
      const bar = doc.createElement("div");
      bar.id = "staging-bar";
      bar.className = "staging-bar";
      bar.setAttribute?.("aria-hidden", "true");
      if (typeof body.prepend === "function") body.prepend(bar);
      else if (typeof body.insertBefore === "function") body.insertBefore(bar, body.firstChild ?? null);
      else body.append?.(bar);
    }
  } else if (existingBar) {
    existingBar.remove?.();
  }

  const existingBadge = findElementById(doc, "staging-badge");
  if (active) {
    if (!existingBadge) {
      const brand = doc.querySelector?.(".brand");
      if (brand) {
        const badge = doc.createElement("span");
        badge.id = "staging-badge";
        badge.className = "staging-badge";
        badge.textContent = STAGING_BADGE_TEXT;
        const strong = brand.querySelector?.("strong");
        if (strong && typeof strong.after === "function") strong.after(badge);
        else if (strong && typeof brand.insertBefore === "function") brand.insertBefore(badge, strong.nextSibling ?? null);
        else brand.append?.(badge);
      }
    }
  } else if (existingBadge) {
    existingBadge.remove?.();
  }

  const existingHeaderBrand = findElementById(doc, "staging-header-brand");
  if (active) {
    if (!existingHeaderBrand) {
      const heading = doc.querySelector?.(".page-heading");
      if (heading) {
        const headerBrand = doc.createElement("span");
        headerBrand.id = "staging-header-brand";
        headerBrand.className = "staging-header-brand";
        const headerName = doc.createElement("strong");
        headerName.className = "staging-header-name";
        headerName.textContent = "AI Orchestra";
        const headerBadge = doc.createElement("span");
        headerBadge.id = "staging-header-badge";
        headerBadge.className = "staging-badge";
        headerBadge.textContent = STAGING_BADGE_TEXT;
        headerBrand.append?.(headerName, headerBadge);
        const railToggle = findElementById(doc, "rail-toggle") ?? heading.querySelector?.("#rail-toggle");
        if (railToggle && railToggle.parentNode === heading && typeof railToggle.after === "function") railToggle.after(headerBrand);
        else if (railToggle && railToggle.parentNode === heading && typeof heading.insertBefore === "function") heading.insertBefore(headerBrand, railToggle.nextSibling ?? null);
        else if (typeof heading.prepend === "function") heading.prepend(headerBrand);
        else heading.append?.(headerBrand);
      }
    }
  } else if (existingHeaderBrand) {
    existingHeaderBrand.remove?.();
  }
}

const htmlInstanceMarker = readHtmlInstanceMarker(document);
// C1202c-11: áp nhãn, dải và tiêu đề "[STAGING] " ngay khi đọc dấu hiệu trong HTML, trước khi chờ /local/launch.
// Ô dán khóa vẫn chỉ mở sau khi dữ liệu đã xác thực từ máy chủ xác nhận instance.
if (htmlInstanceMarker === "staging") applyStagingVisual(true, document);

const TOKEN_KEY = "orchestra-token";
const hashParams = new URLSearchParams(location.hash.slice(1));
const fromHash = hashParams.get("token");
const startView = hashParams.get("view"); // tùy chọn: mở thẳng một màn (connections, status, cockpit)
if (fromHash) { sessionStorage.setItem(TOKEN_KEY, fromHash); history.replaceState(null, "", location.pathname); }
// G3E-04: app tự mở trình duyệt với mã dùng một lần; đổi mã lấy token phiên rồi xóa khỏi thanh địa chỉ.
const fromLaunch = hashParams.get("launch");
if (fromLaunch) {
  history.replaceState(null, "", location.pathname);
  try {
    const r = await fetch("/local/launch", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: fromLaunch }) });
    if (r.ok) sessionStorage.setItem(TOKEN_KEY, (await r.json()).token);
  } catch { /* không đổi được thì báo thiếu mã phiên như cũ */ }
}
const token = sessionStorage.getItem(TOKEN_KEY);

const $ = (s, el = document) => el.querySelector(s);
const el = (tag, props = {}, ...kids) => { const e = document.createElement(tag); Object.assign(e, props); for (const k of kids) e.append(k); return e; };

function confirmInstanceFromApi(payload) {
  if (!payload || typeof payload !== "object" || typeof payload.mode !== "string") return confirmedInstance;
  const hasInstanceField = Object.hasOwn(payload, "instance") && payload.instance !== undefined;
  let next = null;
  if (hasInstanceField) {
    if (payload.instance === "staging") next = "staging";
    else return confirmedInstance;
  } else if (htmlInstanceMarker === "absent" && !stagingVisualApplied) {
    next = "production";
  } else {
    return confirmedInstance;
  }
  if (confirmedInstance === "staging" && next !== "staging") return confirmedInstance;
  const prev = confirmedInstance;
  confirmedInstance = next;
  if (confirmedInstance === "staging") applyStagingVisual(true, document);
  if (prev !== confirmedInstance && !$("#api-review-panel")?.hidden) void renderApiReview();
  return confirmedInstance;
}

// Sau khi thoát app, trang không hỏi máy chủ nữa và mọi lượt đang chờ dừng tại chỗ.
let quitting = false;
const never = () => new Promise(() => {});
async function send(method, path, body, opts) {
  if (quitting) return never();
  const extraHeaders = opts?.headers && typeof opts.headers === "object" ? opts.headers : {};
  const res = await fetch(path, {
    method,
    headers: { "x-orchestra-token": token ?? "", ...(body ? { "content-type": "application/json" } : {}), ...extraHeaders },
    body: body ? JSON.stringify(body) : undefined,
    ...(opts?.signal ? { signal: opts.signal } : {}),
  }).catch((error) => { if (quitting) return never(); throw error; });
  const data = await res.json().catch(() => null);
  if (quitting) return never();
  if (!res.ok) {
    const e = new Error(data?.error ?? `Lỗi ${res.status}`);
    e.status = res.status;
    e.errors = data?.errors;
    if (data?.already_handled) e.already_handled = true;
    if (data?.message) e.detailMessage = data.message;
    if (data?.wo) e.wo = data.wo;
    if (Array.isArray(data?.reasons)) e.reasons = data.reasons;
    throw e;
  }
  // Phản hồi đứt giữa chừng là lỗi, không phải "không có dữ liệu".
  if (data === null) throw new Error("App trả lời chưa trọn, thử lại");
  return data;
}
export const api = withSecretAsk(kindFirst(send), (text) => confirm(text));

function showError(msg) {
  const p = $("#error");
  if (!p) return;
  const hasMsg = typeof msg === "string" ? Boolean(msg) : Boolean(msg?.text);
  renderRichError(el, p, msg ?? "");
  p.hidden = !hasMsg;
  if (hasMsg) p.scrollIntoView({ block: "nearest" });
}

// Thông báo cho người dùng: máy chủ trả mã lý do (code) kèm câu kỹ thuật không dấu; giao diện đổi sang câu tiếng Việt dễ hiểu.
const dmy = (s) => { const m = String(s ?? "").match(/(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[3]}/${m[2]}/${m[1]}` : ""; };
const inMsg = (r) => dmy(r.message);
const REASON_VI = {
  TERMS_NO_DATE: () => "Chưa điền ngày kiểm lại điều khoản.",
  TERMS_EXPIRED: (r) => `Đã quá hạn kiểm lại điều khoản (${inMsg(r)}). Bạn kiểm lại trên trang quản lý gói rồi bấm "Tôi đã kiểm, gia hạn 30 ngày".`,
  TERMS_SOON: (r) => `Sắp tới hạn kiểm lại điều khoản (${inMsg(r)}).`,
  TERMS_TOO_FAR: () => "Ngày kiểm lại điều khoản quá xa: tối đa 30 ngày kể từ hôm nay.",
  OVERAGE_NO_DATE: () => "Chưa điền ngày kiểm công tắc trả thêm tiền (overage).",
  OVERAGE_EXPIRED: (r) => `Lần kiểm công tắc trả thêm tiền đã quá 30 ngày (${inMsg(r)}).`,
  OVERAGE_SOON: () => "Sắp tới hạn kiểm lại công tắc trả thêm tiền.",
  OVERAGE_FUTURE: () => "Ngày kiểm công tắc trả thêm tiền đang ở tương lai; bạn sửa lại cho đúng ngày đã kiểm.",
  ATTEST_NOT_LOCAL: () => "Ngày kiểm chưa được bạn xác nhận trên máy này (hoặc hồ sơ vừa đổi).",
  DATE_INVALID: () => "Có ngày kiểm không hợp lệ.",
  KILL_SWITCH: () => "Đang bật công tắc dừng khẩn (kill switch).",
  DISABLED: () => "Hồ sơ đang tắt.",
  ENV_BILLING: (r) => `Máy đang có biến môi trường có thể chuyển sang trả tiền theo API (${(r.message.match(/bien (\S+):/) ?? [])[1] ?? ""}). Cần xóa biến đó rồi mở lại app.`,
  CODEX_SANDBOX_AO01: () => "Ghế Codex đang tạm khóa theo cài đặt của máy này (ORCHESTRA_LOCK_CODEX_SEAT=1). Dùng Claude hoặc Gemini.",
  EMBEDDED_CLASS: () => "Ghế chat trong máy công ty chỉ được nhận dữ liệu nội bộ đã làm sạch; hồ sơ này đang cho phép lớp dữ liệu cao hơn.",
  CLASS_CONSUMER_CONFIDENTIAL: () => "Gói cá nhân không được nhận dữ liệu kinh doanh mật.",
  CLASS_PROHIBITED: () => "Không ghế nào được nhận dữ liệu cấm.",
  CLASS_RESTRICTED: () => "Dữ liệu hạn chế chỉ được đưa cho model chạy trên máy này.",
  COOLDOWN: (r) => `Ghế đang nghỉ vì hết lượt dùng${dmy(r.message) ? " tới " + dmy(r.message) : ""}.`,
  NO_COMMAND: () => "Chưa chỉ đường dẫn chương trình trên máy này.",
  MODE_NOT_PINNED: () => "Thiếu tham số khóa chế độ an toàn của chương trình.",
  MODE_NO_RULE: () => "Chưa có quy tắc khóa chế độ an toàn cho nhà cung cấp này.",
  MODE_DENIED_ARG: (r) => /--enable|features\./i.test(r?.message ?? "")
    ? "Hồ sơ có tham số bật hoặc sửa tính năng (--enable, features.); không được dùng."
    : "Có tham số mở rộng quyền của chương trình; không được dùng.",
  MODE_NOT_ALLOWED: () => "Chế độ chọn trong tham số không nằm trong danh sách cho phép.",
  MODE_PIN_REPEATED: () => "Tham số khóa chế độ bị lặp lại.",
  EXE_NOT_CONFIRMED: () => "Bạn chưa xác nhận chương trình này trên máy này.",
  EXE_CHANGED: () => "File chương trình đã thay đổi từ lúc bạn xác nhận; cần xác nhận lại.",
  EXE_MISSING: () => "Không đọc được file chương trình.",
  ENDPOINT_NOT_LOOPBACK: () => "Địa chỉ model trên máy phải là 127.0.0.1 hoặc localhost.",
  SEAT_PENDING: () => "Thư mục làm việc sẽ được app tạo khi bấm Mở.",
  TYPE_DISABLED: () => "Kiểu kết nối này đã tắt trong bản V1.1.",
  DISTRO_CONFIG: (r) => (isV03Error(r)
    ? v03UserMessage("")
    : 'Máy công ty chưa đạt kiểm tra an toàn. Hãy vào "Máy và đăng nhập", bấm "Cập nhật cấu hình máy" rồi thử lại.'),
  SEAT_FOREIGN_CONFIG: () => v03UserMessage(""),
  SEAT_CONFIG_CHANGED: () => v03UserMessage(""),
  SEAT_PARENT_CONFIG: () => v03UserMessage(""),
  AUTH_NOT_LOGGED_IN: () => "Tài khoản chưa ở trạng thái đã đăng nhập (thuê bao) cho phiên hiện tại.",
  OWNER_ATTEST_MISSING: () => "Chưa có lần xác nhận $0 nào cho phiên đăng nhập hiện tại.",
  ACCOUNT_ATTEST_MISSING: () => "Tài khoản chưa được bạn xác nhận $0 cho phiên đăng nhập hiện tại.",
  ACCOUNT_AUTH_EPOCH_MISMATCH: () => "Phiên đăng nhập vừa thay đổi; cần kiểm trạng thái và xác nhận lại $0.",
  CLAUDE_API_KEY_HELPER: () => "Cấu hình Claude có apiKeyHelper (có thể tính tiền API); không dùng.",
  CLAUDE_PRIMARY_KEY: () => "Cấu hình Claude có khóa API; không dùng.",
  CLAUDE_BILLING_CFG: () => "Cấu hình Claude ép đăng nhập kiểu trả phí API; không dùng.",
  CLAUDE_ENV_BILLING: () => "Cấu hình Claude có biến môi trường tính tiền API; không dùng.",
  CLAUDE_CFG_INVALID: () => "Cấu hình Claude không đọc được hoặc là liên kết lạ; không dùng.",
  CODEX_API_KEY_AUTH: () => "Codex đang dùng khóa API tính tiền; không dùng.",
  CODEX_BILLING_CFG: () => "Cấu hình Codex có mục chuyển sang API tính tiền; không dùng.",
  CODEX_CFG_INVALID: () => "Cấu hình Codex không đọc được hoặc là liên kết lạ; không dùng.",
  PAID_API_LOGIN: () => "Đăng nhập tính tiền API, không dùng.",
  BILLING_CFG_CHECK_FAILED: () => "Không kiểm tra được cấu hình chống tính tiền API của tài khoản.",
};
function reasonText(r) { const f = REASON_VI[r?.code ?? r?.field]; try { return f ? f(r) : r?.message ?? ""; } catch { return r?.message ?? ""; } }
export const MISSING_SESSION_GUIDE = "Mở AO từ biểu tượng khay hoặc lối tắt để vào trang này";

// Câu lỗi chung từ máy chủ (không dấu) đổi sang câu dễ hiểu.
const ERROR_VI = [
  [/Thieu hoac sai token phien|Ma mo trang het han hoac da dung/i, MISSING_SESSION_GUIDE],
  [/^Guard chan/i, "Chưa mở được vì:"],
  [/^Distro khong dat chuan muc 1, khong dang nhap/i, "Chưa đăng nhập được: máy công ty chưa đạt kiểm tra an toàn."],
  [/^Distro khong dat chuan muc 1/i, "Chưa mở được: máy công ty chưa đạt kiểm tra an toàn. Nếu vừa cài bản app mới: vào \"Máy công ty\", bấm \"Cập nhật cấu hình máy\"."],
  [/WSL_NOT_INSTALLED/i, "Máy chưa cài WSL. Làm theo hướng dẫn trong khung \"Tạo máy công ty\"."],
  [/IMAGE_MISSING/i, "Chưa thấy file Ubuntu trong thư mục Downloads. Tải file theo link trong khung \"Tạo máy công ty\"."],
  [/IMAGE_HASH/i, "File Ubuntu không đúng bản chính thức (SHA-256 khác). Xóa file đó và tải lại từ link chính thức."],
  [/CREATE_BUSY/i, "Đang tạo một máy công ty khác. Chờ xong rồi tạo tiếp."],
  [/DISTRO_EXISTS/i, "Mã máy này đã có. Đổi mã máy khác."],
  [/CONFIRM_REQUIRED/i, "Tên gõ vào không khớp tên máy. Chưa gỡ gì."],
  [/DISTRO_IDENTITY: dau dinh danh ben trong may khac/i, "Không gỡ: dấu định danh bên trong máy khác với sổ app (máy có thể đã bị thay). Chưa gỡ gì. Báo Claude kiểm."],
  [/DISTRO_IDENTITY: dinh danh may chua hoan tat/i, "Định danh máy chưa hoàn tất (lần tạo hoặc nhận quản lý trước bị gián đoạn). Bấm \"Nhận quản lý máy này\" để hoàn tất. Chưa gỡ gì."],
  [/DISTRO_IDENTITY: khong nhan quan ly/i, "App không nhận quản lý được máy này vì không đủ dấu hiệu máy do app tạo. Không ghi gì. Báo Claude kiểm; nếu cần gỡ thì gỡ tay theo hướng dẫn."],
  [/DISTRO_IDENTITY: chua co ma/i, "App chưa có mã (GUID) của máy này: bấm \"Nhận quản lý máy này\" trước, rồi mới gỡ được."],
  [/DISTRO_IDENTITY/i, "Không gỡ: máy mang tên này trong WSL không phải máy app đã tạo (thư mục hoặc mã khác), hoặc không đọc được sổ WSL. Chưa gỡ gì."],
  [/DATA_CLASS/i, "Chưa đưa file: bạn cần đánh dấu xác nhận dữ liệu nội bộ đã làm sạch."],
  [/FILE_FORBIDDEN/i, "Không đưa file này: tên giống file mật khẩu/khóa (.env, .key, credential…)."],
  [/FILE_SECRET/i, "Không đưa file này: trong file có chuỗi giống khóa API hoặc khóa riêng. Xóa chuỗi đó rồi thử lại."],
  [/FILE_TYPE/i, "Loại file này chưa được phép. Cho phép: văn bản, CSV, JSON, PDF, ảnh."],
  [/FILE_SIZE|Noi dung qua lon/i, "File quá lớn (tối đa 5 MB mỗi file)."],
  [/FILE_MAGIC|FILE_BINARY/i, "Nội dung file không khớp đuôi file (ví dụ file chạy được đổi tên). Không đưa vào."],
  [/FILE_NAME/i, "Tên file chỉ được gồm chữ không dấu, số, dấu chấm, gạch, cách (tối đa 100 ký tự). Đổi tên rồi thử lại."],
  [/FILE_EXISTS/i, "Trong inbox đã có file cùng tên. Đổi tên file rồi thử lại."],
  [/INBOX_FULL/i, "Inbox đã đầy (200 file). Nhờ AI dọn bớt rồi thử lại."],
  [/FILE_ENCODING/i, "File văn bản phải lưu dạng UTF-8. Mở file, lưu lại dạng UTF-8 rồi thử lại."],
  [/INBOX_LINK/i, "Thư mục inbox trong máy công ty đã bị đổi thành liên kết; app không ghi. Báo Claude kiểm."],
  [/INBOX_NAME_CHANGED/i, "Tên file trong inbox bị đổi hoặc thay ngay sau khi app ghi (AI trong ghế đã đổi). App không xóa gì. Báo Claude kiểm."],
  [/INBOX_MOVED/i, "Thư mục inbox bị dời chỗ đúng lúc app ghi (AI trong ghế đã dời nó). File đã ghi nằm ở thư mục bị dời trong máy công ty; app không xóa gì. Báo Claude kiểm."],
  [/ALREADY_ADOPTED/i, "Máy này đã có mã máy, không cần nhận quản lý."],
  [/CONFIRM_MISMATCH/i, "Tên gõ không khớp tên máy. Không làm gì."],
  [/Truong du an dang tra loi/i, "Trưởng dự án đang trả lời trên máy này. Dừng hoặc chờ xong rồi thử lại."],
  [/DISTRO_BUSY/i, "Máy công ty này còn ghế hoặc việc đang chạy. Chờ xong hoặc dừng trước rồi bấm lại."],
  [/^Khong dang nhap/i, "Chưa đăng nhập được:"],
  [/Chon distro cong ty do app quan ly/i, "Bạn chọn máy công ty trước."],
  [/(PTY|ACP)_RUNNING/i, "Ghế này đang chạy. Xem mục \"Ghế đang chạy\" để mở lại hoặc dừng."],
  [/EDGE_NOT_FOUND/i, "Không tìm thấy Microsoft Edge trên máy. Bấm \"Chép link\", mở cửa sổ ẩn danh (Ctrl+Shift+N) rồi dán vào thanh địa chỉ."],
  [/EDGE_OPEN_FAILED/i, "Không mở được Microsoft Edge. Bấm \"Chép link\", mở cửa sổ ẩn danh (Ctrl+Shift+N) rồi dán vào thanh địa chỉ."],
  [/LOGIN_FOREIGN_URL/i, "Link xác thực không thuộc tên miền nhà cung cấp nên app không mở."],
  [/LOGIN_NOT_WAITING/i, "Lượt đăng nhập này không còn chờ mở link."],
  [/LOGOUT_FAILED/i, "Chưa đăng xuất được (tài khoản vẫn đang đăng nhập hoặc lệnh đăng xuất báo lỗi). Bấm \"Đọc lại\" để kiểm tra."],
  [/LOGIN_STOP_PENDING/i, "Chưa xác nhận lệnh đăng nhập trước đã dừng hẳn trong máy công ty. Bấm thử lại để dọn lại; nếu vẫn báo, bấm \"Cập nhật cấu hình máy\" để khởi động lại máy này."],
  [/LOGIN_WOULD_REPLACE:\s*tai khoan\b/i, "Tài khoản này có thể đang đăng nhập phiên khác nên cần bạn xác nhận trước khi bắt đầu."],
  [/LOGIN_WOULD_REPLACE/i, "Máy có thể đang đăng nhập tài khoản khác nên cần bạn xác nhận trước khi bắt đầu."],
  [/LOGIN_IN_PROGRESS|LOGIN_BROWSER_BUSY/i, "Đang có một lượt đăng nhập khác. Bạn hoàn tất hoặc bấm Hủy lượt đó trước."],
  [/ACCOUNT_DELETE_FORBIDDEN/i, "Không được xóa tài khoản gốc (seat) để bảo vệ dữ liệu dự án."],
  [/ACCOUNT_MARKER_MISSING/i, "Bản ghi cũ không có dấu tạo của root (/var/lib/ao-accounts); app không tự xóa user Linux để tránh xóa nhầm."],
  [/ACCOUNT_MARKER_MISMATCH/i, "Dấu tạo tài khoản trong máy không khớp (account_id/uid hoặc quyền sai); app không xóa user Linux."],
  [/SHARED_CLI_MISSING|SHARED_CLI_MISMATCH/i, "Máy chưa có CLI dùng chung (/opt/ao-cli) khớp với bản đang cài. Bấm \"Cập nhật cấu hình máy\" rồi thử lại."],
  [/ACCOUNT_BUSY|ACCOUNT_PROCESSES_RUNNING/i, "Tài khoản này đang có phiên hoặc tiến trình chạy; dừng hết trước rồi thử lại."],
  [/ACCOUNT_LABEL/i, "Tên gợi nhớ không hợp lệ hoặc giống khóa bí mật; đổi tên ngắn gọn hơn."],
  [/ACCOUNT_GUARD/i, "Tài khoản chưa đủ điều kiện mở ghế (cần đăng nhập thuê bao và xác nhận $0 cho phiên hiện tại). Vào \"Máy công ty\", bấm \"Xác nhận $0\" ở tài khoản này rồi thử lại:"],
  [/ACCOUNT_AUTH_EPOCH_MISMATCH/i, "Phiên đăng nhập vừa thay đổi; bấm \"Đọc lại\" để kiểm trạng thái rồi xác nhận lại."],
  [/AUTH_NOT_LOGGED_IN/i, "Cần đăng nhập tài khoản trước khi xác nhận $0."],
  [/PRICING_UNVERIFIED|PRICING_PROVIDER_UNVERIFIED|PRICING_MODEL_UNVERIFIED/i, "Chưa bật được ghế rà bằng API vì bảng giá đang chưa kiểm giá."],
  [/PRICING_EXPIRED/i, "Bảng giá API đã quá hạn; cần cập nhật bảng giá trước khi dùng tiếp."],
  [/BUDGET_BILLING_UNCONFIRMED|BUDGET_BILLING_GUARD/i, "Chưa xác nhận đủ điều kiện không gắn thẻ hoặc đã tắt tự nạp tiền phía hãng."],
  [/BUDGET_ORG_UNVERIFIED/i, "Chưa kiểm tra khớp mã tổ chức hoặc không gian làm việc với ví đã lưu."],
  [/BUDGET_USAGE_EXCEEDS_BOUND/i, "Hãng API báo lượng dùng vượt trần dự trù của lượt rà; AO đã khóa ngay và không tự tiêu tiếp, bạn cần đối soát lại."],
  [/BUDGET_TIER_MISMATCH/i, "Lượt rà API rơi vào mức tính giá ngoài bảng giá chuẩn (có thể bị phụ phí); AO đã khóa ngay và không tự tiêu tiếp."],
  [/PLAN_STOPPED|WO_STOPPED/i, "Đã dừng lượt đang chạy."],
  [/BUDGET_MANDATE_CAP/i, "Đã hết tổng tiền API của giấy ủy quyền nên AO không gọi thêm."],
  [/BUDGET_USAGE_INVALID/i, "Số liệu đối soát lượt dùng từ hãng API không hợp lệ; AO đã dừng và không tự tiêu tiếp."],
  [/API_POLICY_UNVERIFIED/i, "Bạn chưa đánh dấu xác nhận chính sách lưu dữ liệu API của hãng này."],
  [/API_DIFF_OUT_OF_SCOPE/i, "Thay đổi có tệp ngoài danh sách tệp được phép gửi tới hãng API này; chưa gửi gì ra ngoài."],
  [/API_KEY_UNSUPPORTED/i, "Chỉ hỗ trợ lưu khóa bảo mật trên Windows."],
  [/API_KEY_MISSING/i, "Chưa lưu khóa API cho hãng này."],
  [/API_KEY_FORMAT/i, "Khóa API không đúng định dạng."],
  [/API_MODEL_INVALID/i, "Model vừa chọn không nằm trong bảng giá đã duyệt của hãng này."],
  [/API_AUTH_ERROR.*HTTP 401/i, "Hãng không nhận khóa này: khóa sai, đã bị xóa hoặc dán thiếu. Tạo khóa mới rồi dán lại ở bước 3."],
  [/API_AUTH_ERROR/i, "Khóa thiếu quyền. Mở lại trang khóa của hãng, cho khóa quyền xem danh sách model và gọi model như bước 2, rồi Kiểm khóa lại."],
  [/API_(NETWORK|HTTP|TIMEOUT)\w*/i, "Chưa hỏi được hãng: mạng lỗi hoặc máy chủ của hãng đang bận. Thử Kiểm khóa lại sau ít phút."],
  [/API_ORG_UNVERIFIED.*Hang API khong tra/i, "Hãng không cho biết khóa này thuộc tổ chức nào, nên app không bật ghế để tránh trừ nhầm ví. Báo cho Trưởng dự án."],
  [/API_ORG_UNVERIFIED/i, "Hãy nhập và lưu mã tổ chức hoặc không gian làm việc trong cấu hình ví trước khi bấm Kiểm khóa."],
  [/API_ORG_MISMATCH/i, "Mã tổ chức hoặc không gian làm việc hãng trả về không khớp với mã bạn đã lưu trong ví."],
  [/WO_AUTO_LOCKED/i, "Việc này đang thuộc một phiếu chạy cả loạt. Hãy dừng hoặc đóng phiếu trước khi sửa tay."],
  [/A22_DISABLED/i, "Chế độ chạy cả loạt đang tắt."],
  [/AUTO_A19A_FORBIDDEN|AUTO_PROJECT_POLICY/i, "Dự án này chưa đạt điều kiện hoặc thuộc diện cấm chạy cả loạt."],
  [/AUTO_OVERAGE_ACK/i, "Cần xác nhận đã tắt chi thêm cho từng tài khoản dùng trong lô."],
  [/AUTO_NO_SEATS/i, "Chưa đủ 2 hãng tài khoản khác nhau (1 hãng viết và 1 hãng rà) đã sẵn sàng và xác nhận tắt chi thêm."],
  [/AUTO_HARD_DENY/i, "Có việc chạm vùng cấm cứng nên không được chạy cả loạt."],
  [/AUTO_NO_INDEPENDENT_REVIEWER/i, "Chưa có hãng độc lập rà bản ghép. Hãy tách lô trước khi đưa vào bản chính."],
  [/AUTO_BATCH_REVIEW_FAILED/i, "Lượt rà lô gặp lỗi hoặc chưa dọn phiên xong. Kết luận rà chưa được ghi nhận."],
  [/AUTO_WINDOWS/i, "Báo cáo kiểm tra trên Windows chưa hợp lệ hoặc chưa khớp bản ghép hiện tại."],
  [/AUTO_MAIN_STALE|AUTO_MAIN_MISMATCH/i, "Bản chính đã thay đổi. Hãy kiểm tra lại bản ghép hoặc tách lô."],
  [/AUTO_DIFF_TOO_LARGE/i, "Diff tổng vượt trần gửi rà (48 KiB). Hãy tách lô để rà từng phần."],
  [/AUTO_DIFF_MISMATCH/i, "Hash diff bản ghép không khớp bản đã rà. Hãy kiểm tra lại bản ghép trước khi chốt."],
  [/AUTO_WORKTREE_DIRTY/i, "Thư mục làm việc còn tệp chưa lưu hoặc HEAD đã thay đổi. Hãy kiểm tra trước khi chạy tiếp."],
  [/AUTO_FINDINGS_OPEN/i, "Còn lỗi chưa được rà đóng nên chưa thể đưa vào bản chính."],
  [/AUTO_BUSY/i, "Máy đang chạy việc khác. Chờ xong hoặc bấm Dừng ngay rồi thử lại."],
  [/DASH_SAME_VENDOR/i, "Người viết và người rà đang trùng hãng. Hãy đổi model của Antigravity sang hãng khác hoặc đổi vai trò ghế ở mục Agent và vai trò."],
  [/DASH_VENDOR_UNKNOWN/i, "Chưa rõ hãng của người rà vì Antigravity đang để mặc định. Hãy chọn rõ một model Gemini hoặc Claude rồi thử lại."],
  [/DASH_E2_NO_CLAUDE/i, "Luật của dự án đang cấm hãng này ở vai rà. Hãy chọn hãng khác, hoặc đổi ở Cài đặt, Luật của dự án."],
  [/API_SAME_VENDOR_AS_CODER/i, "Hãng API này trùng với hãng đã viết mã nên không được rà lại. Hãy dùng hãng khác để rà."],
  [/Failed to fetch|NetworkError/i, "Không kết nối được app. Có thể AI Orchestra đã tắt: bạn mở lại app từ Start."],
];
// V1.15.1 (c1151b): tra đúng mã WO_* ở đầu thông báo thay vì regex trong ERROR_VI.
export const WO_VI = new Map([
  ["WO_DISTRO_CONFIG", v03UserMessage("")],
  ["WO_DISTRO", "Không mở được máy công ty hoặc máy không đúng như đã đăng ký. Bấm Cập nhật cấu hình máy rồi thử lại."],
  ["WO_DISTRO_IDENTITY", "Không mở được máy công ty hoặc máy không đúng như đã đăng ký. Bấm Cập nhật cấu hình máy rồi thử lại."],
  ["WO_BUSY", "Máy công ty đang chạy một WO khác. Chờ xong rồi thử lại."],
  ["WO_PARALLEL_BUSY", "Máy công ty khác đang chạy việc hoặc đang phát hành. Chờ máy đó xong rồi bấm lại."],
  ["WO_PARALLEL_RAM", "Máy tính còn ít bộ nhớ nên chưa chạy thêm máy thứ hai. Thử lại sau."],
  ["WO_PARALLEL_WAIT", "Đang đo bộ nhớ trước khi chạy máy thứ hai. Thử lại sau vài giây."],
  ["WO_EXISTS", "Mã WO này đã có. Đặt mã khác."],
  ["WO_GLOB", "Danh sách tệp được sửa (Allow globs) không hợp lệ."],
  ["WO_SPEC", "Thông tin WO hoặc dự án chưa đủ hay chưa đúng. Kiểm lại các ô rồi thử lại."],
  ["WO_PROJECT", "Thông tin WO hoặc dự án chưa đủ hay chưa đúng. Kiểm lại các ô rồi thử lại."],
  ["WO_PROJECT_CONFIG", "Thông tin WO hoặc dự án chưa đủ hay chưa đúng. Kiểm lại các ô rồi thử lại."],
  ["WO_GIT", "Kho mã của dự án đang ở trạng thái không chạy được (Git). Báo Trưởng dự án."],
  ["WO_GIT_TRUST", "Kho mã của dự án đang ở trạng thái không chạy được (Git). Báo Trưởng dự án."],
  ["WO_BRANCH", "Kho mã của dự án đang ở trạng thái không chạy được (Git). Báo Trưởng dự án."],
  ["WO_CHECKOUT", "Kho mã của dự án đang ở trạng thái không chạy được (Git). Báo Trưởng dự án."],
  ["WO_BASE", "Kho mã của dự án đang ở trạng thái không chạy được (Git). Báo Trưởng dự án."],
  ["WO_MERGE_REFUSED", "Chưa merge được: nhánh chính đã đổi hoặc WO chưa đạt điều kiện merge. Mở WO để xem lý do."],
  ["WO_MERGE_STALE", "Chưa merge được: nhánh chính đã đổi hoặc WO chưa đạt điều kiện merge. Mở WO để xem lý do."],
  ["WO_RUN_REFUSED", "WO chưa được phép chạy ở trạng thái hiện tại."],
  ["WO_ACCOUNT_REVOKED", "Tài khoản AI dùng cho WO này đã bị tắt hoặc thu hồi. Chọn tài khoản khác ở Agent và vai trò."],
  ["WO_ACCOUNT_DISABLED", "Tài khoản AI dùng cho WO này đã bị tắt hoặc thu hồi. Chọn tài khoản khác ở Agent và vai trò."],
  ["WO_BILLING", "WO dừng vì điều kiện tính phí chưa đạt (xác nhận $0 hoặc ví API). Mở Máy công ty để kiểm."],
]);
const woCleanupMessage = (distro) =>
  `Phiên trước trên máy ${distro || "này"} chưa dọn xong. Bấm "Cập nhật cấu hình máy" để khởi động lại máy này, rồi thử lại.`;
export function friendlyErrorDetail(e) {
  const v03 = formatV03Error(e, {
    actionLabel: typeof e?.v03ActionLabel === "string" ? e.v03ActionLabel : "",
  });
  if (v03) return v03;
  const msg = String(e?.message ?? e ?? "");
  if (/^WO_CLEANUP_PENDING:/i.test(msg)) return { text: msg.replace(/^WO_CLEANUP_PENDING:\s*/i, ""), technical: "" };
  // Câu của máy chủ nêu rõ tên dự án kinh doanh nên hiện nguyên câu.
  if (/^BIZ_VENDOR: /.test(msg)) return { text: msg.slice(12), technical: "" };
  const woCode = msg.match(/^(WO_[A-Z_]+)(?=:|\s*$)/)?.[1];
  if (woCode === "WO_DISTRO_CONFIG") {
    const rawItems = (e?.errors ?? []).map((x) => String(x?.message ?? "").trim()).filter(Boolean);
    const technical = rawItems.length ? rawItems.join("; ") : (msg !== woCode ? msg : "");
    return {
      text: 'Máy công ty chưa đạt kiểm tra an toàn. Hãy vào "Máy và đăng nhập", bấm "Cập nhật cấu hình máy" rồi thử lại.',
      technical,
    };
  }
  // Mã của luồng kế hoạch (A26_/PLAN_) hiện câu thường, kể cả khi lỗi bật ra ở khung WO.
  const planCode = msg.match(/^((?:A26|PLAN)_[A-Z0-9_]+)(?=:|\s*$)/)?.[1];
  if (planCode && Object.hasOwn(PLAN_CODE_VI, planCode)) return { text: PLAN_CODE_VI[planCode], technical: msg };
  let head;
  if (woCode && WO_VI.has(woCode)) {
    head = WO_VI.get(woCode);
  } else {
    const rule = ERROR_VI.find(([re]) => (woCode ? re.exec(woCode)?.[0] === woCode : re.test(msg)));
    head = rule ? rule[1] : msg;
  }
  const items = (e?.errors ?? []).map((x) => `• ${reasonText({ code: x.field, message: x.message })}`).filter((x) => x !== "• ");
  if (items.length && (e?.errors ?? []).every((x) => (x?.code ?? x?.field) === "ENV_BILLING")) {
    return { text: items.map((x) => x.replace(/^•\s*/, "")).join("\n"), technical: "" };
  }
  const text = [head.endsWith(":") && !items.length ? msg : head, ...items].join("\n");
  return { text, technical: "" };
}
export function friendlyError(e) {
  return friendlyErrorDetail(e).text;
}
const CLASS_VI = { INTERNAL_SANITIZED: "nội bộ đã làm sạch", BUSINESS_CONFIDENTIAL: "kinh doanh mật", RESTRICTED: "hạn chế", PROHIBITED: "cấm" };
const KIND_VI = { pty_cli: "terminal", acp: "khung chữ" };
const TYPE_VI = { pty_cli: "Chat trong máy công ty (terminal)", acp: "Chat trong máy công ty (khung chữ)", external_app: "Ứng dụng gốc trên Windows", local_openai_compatible: "Model trên máy này" };
const daysLeft = (iso) => { if (!iso) return null; const d = new Date(`${iso}T00:00:00`); const t = new Date(); t.setHours(0, 0, 0, 0); return Math.round((d - t) / 86400000); };


let schema = null;
const LABELS = { profile_id: "Mã hồ sơ", display_name: "Tên hiển thị", provider: "Nhà cung cấp", enabled: "Đang bật", connection_type: "Kiểu kết nối", command: "Đường dẫn chương trình", args: "Tham số chạy (mỗi dòng một tham số)", endpoint_url: "Địa chỉ máy chủ", workdir_policy: "Chính sách thư mục", run_as: "Chạy dưới tài khoản", model_id: "Model", effort: "Mức suy nghĩ", auth_mode: "Cách đăng nhập", account_alias: "Tên gợi nhớ tài khoản", auth_status: "Trạng thái đăng nhập", contract_tier: "Bậc hợp đồng", allowed_data_classes: "Mức dữ liệu được phép", roles: "Vai trò", qualification_ref: "Mã đánh giá", terms_ref: "Mã điều khoản", terms_recheck_at: "Ngày kiểm lại điều khoản", overage_guard_checked_at: "Ngày kiểm công tắc trả thêm", quota_status: "Trạng thái hạn mức", quota_observed_at: "Thời điểm xem hạn mức", quota_source: "Nguồn hạn mức", cooldown_until: "Nghỉ tới", builtin_tools: "Công cụ tích hợp", kill_switch: "Khóa dừng khẩn" };

function fieldInput(f, value) {
  const name = f.name;
  if (f.type === "boolean") return el("input", { type: "checkbox", name, checked: Boolean(value) });
  if (f.type === "enum") {
    const s = el("select", { name }, el("option", { value: "", textContent: "Chưa chọn" }));
    for (const v of f.values) s.append(el("option", { value: v, textContent: v, selected: v === value }));
    return s;
  }
  if (f.type === "enum[]") {
    const box = el("span", { className: "checks" });
    for (const v of f.values) box.append(el("label", {}, el("input", { type: "checkbox", name, value: v, checked: (value ?? []).includes(v) }), ` ${v}`));
    return box;
  }
  if (f.type === "string[]") return el("textarea", { name, rows: 2, value: (value ?? []).join("\n") });
  return el("input", { type: f.type === "date" ? "date" : "text", name, value: value ?? "", placeholder: f.type === "datetime" ? "2026-12-11T08:00:00Z" : "" });
}

function openEditor(profile) {
  const form = $("#editor"); form.hidden = false; $("#form-errors").replaceChildren();
  $("#editor-title").textContent = profile ? `Sửa hồ sơ: ${nameVi(profile)}` : "Thêm hồ sơ";
  form.dataset.id = profile?.profile_id ?? "";
  $("#delete").hidden = !profile;
  const box = $("#fields"); box.replaceChildren();
  const groups = new Map();
  for (const f of schema.fields) {
    if (!groups.has(f.group)) { const fs = el("fieldset", {}, el("legend", { textContent: f.group })); groups.set(f.group, fs); box.append(fs); }
    const input = fieldInput(f, profile?.[f.name]);
    if (f.name === "profile_id" && profile) input.readOnly = true;
    groups.get(f.group).append(el("div", { className: "row" }, el("label", { textContent: `${LABELS[f.name] ?? f.name}${f.required ? " *" : ""}` }, el("br"), el("small", { textContent: `${f.name} · ${f.scope === "machine" ? "riêng máy" : "di động"}` })), input));
  }
  form.scrollIntoView({ behavior: "smooth" });
}

function readForm() {
  const form = $("#editor"); const out = {};
  for (const f of schema.fields) {
    if (f.type === "enum[]") { out[f.name] = [...form.querySelectorAll(`input[name="${f.name}"]:checked`)].map((i) => i.value); continue; }
    const input = form.elements[f.name];
    if (f.type === "boolean") out[f.name] = input.checked;
    else if (f.type === "string[]") { const v = input.value.split("\n").map((s) => s.trim()).filter(Boolean); if (v.length) out[f.name] = v; }
    else if (input.value.trim() !== "") out[f.name] = input.value.trim();
  }
  return out;
}

function guardCell(g, p) {
  const td = el("td");
  // R3-04: Owner tự kiểm trang quản lý rồi bấm xác nhận ngày kiểm (lưu hồ sơ không tự xác nhận).
  if (p && g.reasons.some((r) => r.code === "ATTEST_NOT_LOCAL")) {
    const b = el("button", { type: "button", textContent: "Xác nhận ngày kiểm" });
    b.onclick = () => run(async () => { if (!confirm(`Bạn đã tự kiểm điều khoản và công tắc trả thêm của ${p.provider} trên trang quản lý, đúng ngày ghi trong hồ sơ?`)) return; await api("POST", `/api/profiles/${encodeURIComponent(p.profile_id)}/attest`, {}); await renderConnections(); });
    td.append(b, el("br"));
  }
  td.append(el("span", { className: `chip ${g.ok ? "ok" : "bad"}`, textContent: g.ok ? "Mở được" : "Bị chặn" }));
  if (g.reasons.length) { const ul = el("ul", { className: "reasons" }); for (const r of g.reasons) ul.append(el("li", { textContent: reasonText(r) })); td.append(ul); }
  for (const w of g.warnings) td.append(el("div", { className: "warn", textContent: reasonText(w) }));
  return td;
}

// WP-16c (A10-UI), LOGIN-1: khung đăng nhập. Link và mã chỉ hiện khi đang chờ; không lưu vào đâu (không sessionStorage, không log).
const LOGIN_TEXT = { starting: "Đang chạy lệnh đăng nhập…", waiting_user: "Chờ bạn đăng nhập trên trang nhà cung cấp", done: "Đăng nhập xong", failed: "Không thành công", cancelled: "Đã hủy", timeout: "Hết giờ (10 phút)" };
let loginTimer = null;
let loginPollSeq = 0;
let refreshAccountsNow = null;
let refreshPendingLoginsNow = null;
let showLoginNoticeNow = null;
let selectedWslDistro = "";
// A2-09 / B2-09: giữ lựa chọn tài khoản mở ghế theo (máy, hãng) qua lần tải lại và lưu tạm theo phiên trình duyệt.
const SEAT_ACCOUNTS_KEY = "orchestra-seat-accounts";
const MISSING_ACCOUNT_VALUE = "__missing_account__";
const SEAT_ACCOUNT_ID_RE = /^[a-zA-Z0-9._-]{1,64}$/;
const selectedSeatAccounts = new Map();
const knownAccounts = new Map();
const seatAccountKey = (scope, distro, prov) => `${scope}:${distro}:${prov}`;
function loadSavedSeatAccounts() {
  try {
    const raw = sessionStorage?.getItem?.(SEAT_ACCOUNTS_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof k === "string" && k.split(":").length === 3 && (v === "" || (typeof v === "string" && SEAT_ACCOUNT_ID_RE.test(v)))) {
        selectedSeatAccounts.set(k, v);
      }
    }
  } catch { /* bỏ qua nếu trình duyệt không hỗ trợ lưu phiên */ }
}
loadSavedSeatAccounts();
function saveSelectedSeatAccount(scope, distro, prov, value) {
  if (!scope || !distro || !prov || value === MISSING_ACCOUNT_VALUE) return;
  if (value !== "" && (typeof value !== "string" || !SEAT_ACCOUNT_ID_RE.test(value))) return;
  selectedSeatAccounts.set(seatAccountKey(scope, distro, prov), value);
  try { sessionStorage?.setItem?.(SEAT_ACCOUNTS_KEY, JSON.stringify(Object.fromEntries(selectedSeatAccounts))); } catch { /* */ }
}
function rememberAccounts(list) {
  for (const a of list ?? []) {
    if (a && typeof a.account_id === "string") knownAccounts.set(a.account_id, a);
  }
}
function seatAccountPhrase(info) {
  const id = info?.accountId ?? info?.account_id ?? null;
  if (id) {
    const rec = knownAccounts.get(id);
    const base = rec?.label || info?.accountLabel || info?.account_label || id;
    const text = rec?.masked_email ? `${base} (${rec.masked_email})` : base;
    return /^tài khoản\b/i.test(text) ? text : `tài khoản ${text}`;
  }
  const lu = info?.linuxUser ?? info?.linux_user ?? "";
  if (lu && lu !== "seat") return `tài khoản ${lu}`;
  return "Tài khoản gốc";
}
const expiredGuardWarnings = (g) => (g?.warnings ?? []).filter((w) => /_EXPIRED$/.test(String(w?.code ?? "")));
function resolveSeatAccount(scope, distro, prov, managedList, legacyRec) {
  const rootVal = legacyRec?.account_id ?? "";
  const rootLabel = [legacyRec?.label || "Tài khoản gốc", legacyRec?.masked_email].filter(Boolean).join(" · ");
  const allOpts = [
    { value: rootVal, text: rootLabel },
    ...managedList.map((a) => ({ value: a.account_id, text: [a.label, a.masked_email].filter(Boolean).join(" · ") })),
  ];
  const key = seatAccountKey(scope, distro, prov);
  const hasSaved = selectedSeatAccounts.has(key);
  const saved = hasSaved ? selectedSeatAccounts.get(key) : undefined;
  if (hasSaved && saved !== "") {
    const found = allOpts.find((o) => o.value === saved);
    if (!found) {
      return {
        status: "missing",
        accountId: null,
        showPicker: true,
        selectedValue: MISSING_ACCOUNT_VALUE,
        options: [{ value: MISSING_ACCOUNT_VALUE, text: "— Chọn lại tài khoản —" }, ...allOpts],
      };
    }
    return {
      status: "ready",
      accountId: found.value || null,
      showPicker: managedList.length > 0,
      selectedValue: found.value,
      options: allOpts,
    };
  }
  return {
    status: "ready",
    accountId: rootVal || null,
    showPicker: managedList.length > 0,
    selectedValue: rootVal,
    options: allOpts,
  };
}
function stopLoginPoll() {
  clearInterval(loginTimer);
  loginTimer = null;
  loginPollSeq++;
}
function openLoginSid() {
  const box = $("#login-panel");
  return box && box.isConnected && ["starting", "waiting_user"].includes(box.dataset.status) ? box.dataset.sid : "";
}
function loginTarget(v) {
  const base = v.account_id ? (PROVIDER_VI[v.provider] ?? v.account_id) : seatName(v.profile_id);
  return v.account_label ? `${base} · ${v.account_label}` : base;
}
function loginPanel(v) {
  let box = $("#login-panel");
  // Chỉ vẽ lại khi trạng thái đổi: vẽ lại mỗi lần hỏi sẽ xóa mã bạn đang dán dở.
  const key = JSON.stringify([v.id, v.status, v.mode, v.account_label, v.url, v.user_code, v.reason, v.foreign_url, v.needs_code_paste]);
  if (box && box.isConnected && box.dataset.key === key) return;
  const wasDone = box?.isConnected && box.dataset.sid === v.id && box.dataset.status === "done";
  const wasLive = box?.isConnected && box.dataset.sid === v.id && ["starting", "waiting_user"].includes(box.dataset.status);
  if (!box) { box = el("div", { id: "login-panel", className: "panel login" }); $("#view-connections").prepend(box); }
  else if (!box.isConnected) { $("#view-connections").prepend(box); }
  box.dataset.key = key;
  box.dataset.sid = v.id;
  box.dataset.status = v.status;
  box.replaceChildren(el("h3", { textContent: `Đăng nhập ${loginTarget(v)} · ${v.mode === "browser" ? "qua trình duyệt" : "bằng mã thiết bị"}` }), el("p", { textContent: LOGIN_TEXT[v.status] ?? v.status }));
  if (v.reason) box.append(el("p", { className: "note", textContent: v.reason }));
  if (v.url) {
    const hint = el("small", { className: "note", textContent: "" });
    const priv = el("button", { type: "button", className: "primary", textContent: "Mở cửa sổ riêng tư" });
    priv.onclick = () => run(async () => {
      await api("POST", `/api/login/${encodeURIComponent(v.id)}/open-private`, {});
      hint.textContent = "Đã mở cửa sổ riêng tư. Đăng nhập xong quay lại đây.";
    });
    const go = el("button", { type: "button", textContent: "Mở link" });
    go.onclick = () => window.open(v.url, "_blank", "noopener,noreferrer");
    const copy = el("button", { type: "button", textContent: "Chép link" });
    copy.onclick = () => run(async () => { await navigator.clipboard.writeText(v.url); hint.textContent = "Đã chép. Mở cửa sổ ẩn danh (Ctrl+Shift+N), dán vào ô địa chỉ, Enter."; });
    let host = "";
    try { host = new URL(v.url).host; } catch { host = ""; }
    box.append(
      el("div", { className: "login-actions" }, priv, go, copy, host ? el("small", { className: "note", textContent: host }) : ""),
      el("p", { className: "note", textContent: "Mở cửa sổ riêng tư để tài khoản khác không lẫn vào." }),
      hint,
    );
  }
  if (v.foreign_url && !v.url) box.append(el("p", { className: "danger", textContent: "Chương trình báo đường dẫn lạ (không thuộc tên miền nhà cung cấp): app không mở." }));
  if (v.user_code) box.append(el("p", {}, "Mã: ", el("b", { className: "code", textContent: v.user_code })));
  if (v.needs_code_paste && v.status === "waiting_user") {
    const inp = el("input", { type: "password", placeholder: "Dán mã trang nhà cung cấp trả về", autocomplete: "off" });
    const send = el("button", { type: "button", textContent: "Gửi mã" });
    send.onclick = () => run(async () => {
      const code = inp.value;
      inp.value = "";
      const next = await api("POST", `/api/login/${encodeURIComponent(v.id)}/code`, { code });
      const current = $("#login-panel");
      if (current?.isConnected && current.dataset.sid === v.id) loginPanel(next);
    });
    box.append(el("p", {}, inp, " ", send));
  }
  const live = ["starting", "waiting_user"].includes(v.status);
  const btn = el("button", { type: "button", textContent: live ? "Hủy" : "Đóng" });
  let cancelBusy = false;
  btn.onclick = () => run(async () => {
    if (cancelBusy) return;
    cancelBusy = true;
    btn.disabled = true;
    try {
      if (live) await api("POST", `/api/login/${encodeURIComponent(v.id)}/cancel`, {});
      const current = $("#login-panel");
      if (current?.isConnected && current.dataset.sid === v.id) {
        stopLoginPoll();
        current.remove();
      }
      void refreshPendingLoginsNow?.({ reload: true });
    } finally {
      cancelBusy = false;
      btn.disabled = false;
    }
  });
  box.append(btn);
  if (!live) {
    stopLoginPoll();
    if (wasLive) void refreshPendingLoginsNow?.({ reload: true });
  }
  if (v.status === "done" && !wasDone) {
    const sync = v.account_id ? api("POST", `/api/accounts/${encodeURIComponent(v.account_id)}/status`, {}).catch(() => null) : Promise.resolve();
    void sync.finally(() => {
      void refreshAccountsNow?.();
      if (shell) void refreshLimits({ open: true });
    });
  }
}
function attachLogin(v) {
  stopLoginPoll();
  loginPanel(v);
  $("#login-panel")?.scrollIntoView({ block: "nearest" });
  const live = ["starting", "waiting_user"].includes(v.status);
  if (live) {
    const seq = loginPollSeq;
    loginTimer = setInterval(() => run(async () => {
      const next = await api("GET", `/api/login/${encodeURIComponent(v.id)}`);
      if (seq !== loginPollSeq) return;
      const current = $("#login-panel");
      if (!current?.isConnected || current.dataset.sid !== v.id) return;
      loginPanel(next);
    }), 1500);
  }
  void refreshPendingLoginsNow?.({ reload: !live });
}
// Kiểm thật 2026-12-16: "codex login" xóa đăng nhập cũ ngay lúc bắt đầu, hủy giữa chừng cũng mất. Chưa chắc đã đăng xuất thì hỏi trước.
const confirmReplaceLogin = (targetLabel, distro) =>
  confirm(`Bắt đầu đăng nhập ${targetLabel} trên máy ${distro} sẽ bỏ tài khoản đang dùng, kể cả khi bạn hủy giữa chừng. Tiếp tục?`);
async function runLoginFlow({ targetLabel, distro, signedOut = false, openIfSelected = false, send, normalize = (v) => v }) {
  let confirmReplace = false;
  if (!signedOut) {
    if (!confirmReplaceLogin(targetLabel, distro)) return;
    confirmReplace = true;
  }
  let v;
  try {
    v = await send(confirmReplace);
  } catch (e) {
    // L3-01: máy chủ trả 409 LOGIN_WOULD_REPLACE khi trạng thái khác "out" -> hỏi câu đang có rồi gửi lại đúng một lần.
    if (!confirmReplace && e?.status === 409 && /\bLOGIN_WOULD_REPLACE\b/.test(String(e?.message ?? ""))) {
      if (!confirmReplaceLogin(targetLabel, distro)) return;
      try {
        v = await send(true);
      } catch (retryErr) {
        if (/LOGIN_IN_PROGRESS|LOGIN_BROWSER_BUSY/i.test(String(retryErr?.message ?? ""))) {
          void refreshPendingLoginsNow?.({ reload: true });
        }
        throw retryErr;
      }
    } else {
      if (/LOGIN_IN_PROGRESS|LOGIN_BROWSER_BUSY/i.test(String(e?.message ?? ""))) {
        void refreshPendingLoginsNow?.({ reload: true });
      }
      throw e;
    }
  }
  // L3-02: chỉ bật khung đăng nhập nếu máy đích còn đang được chọn; không thì để trong lượt đang chờ của máy đó và hiện một dòng báo.
  if (openIfSelected && selectedWslDistro !== distro) {
    showLoginNoticeNow?.(
      `Đã mở lượt đăng nhập ${targetLabel} trên máy ${distro}. Chọn lại máy ${distro} để tiếp tục trong mục "Lượt đăng nhập đang chờ".`,
    );
    return;
  }
  showLoginNoticeNow?.("");
  attachLogin(normalize(v));
}
async function startLogin(p, distro, mode = "browser", { signedOut = false, openIfSelected = false } = {}) {
  const loginMode = mode === "device" ? "device" : "browser";
  const targetLabel = PROVIDER_VI[p.provider] ?? seatName(p.profile_id);
  return runLoginFlow({
    targetLabel, distro, signedOut, openIfSelected,
    send: (replace) => api("POST", `/api/profiles/${encodeURIComponent(p.profile_id)}/login`, {
      distro, mode: loginMode, ...(replace ? { confirm_replace: true } : {}),
    }),
  });
}
async function startAccountLoginUi(acct, mode = "browser", {
  distro = acct?.distro ?? selectedWslDistro,
  signedOut = acct?.auth_state === "logged_out",
  openIfSelected = false,
} = {}) {
  const loginMode = mode === "device" ? "device" : "browser";
  const targetLabel = loginTarget({ account_id: acct.account_id, provider: acct.provider, account_label: acct.label });
  return runLoginFlow({
    targetLabel, distro, signedOut, openIfSelected,
    send: (replace) => api("POST", `/api/accounts/${encodeURIComponent(acct.account_id)}/login`, {
      mode: loginMode, ...(replace ? { confirm_replace: true } : {}),
    }),
    normalize: (v) => (!v.account_label && acct?.label ? { ...v, account_label: acct.label } : v),
  });
}

// WP-18: khung ghế pty_cli (chữ thuần, không giả lập terminal đầy đủ). Đầu ra chỉ ở bộ nhớ app, đọc lại mỗi giây.
// WP-18: ghế pty_cli hiện bằng terminal web xterm.js (Owner duyệt @xterm/xterm 6.0.0, @xterm/addon-fit 0.11.0; chép sẵn
// trong ui/vendor, không tải gì từ mạng). Các CLI vẽ giao diện toàn màn hình nên cần terminal thật, không dùng khung chữ thuần.
// - Phím gõ đi theo hàng đợi, đúng thứ tự; cỡ terminal theo khung, đổi cỡ thì báo distro.
// - Chỉ lấy phần chữ mới (since=offset) mỗi 150 ms khi ghế chạy. Chữ chỉ nằm trên màn hình, không lưu.
let pty = null;
// CSP giữ chặt (không 'unsafe-inline'). xterm tạo thẻ <style> và đặt thuộc tính style bằng setAttribute:
// - thẻ <style> do script tạo được gắn nonce của trang (server cấp mỗi lần tải);
// - setAttribute("style", …) đổi sang CSSOM (element.style.cssText), cách CSP cho phép, kết quả hiển thị như nhau.
let cspShim = false;
function installCspShim() {
  if (cspShim) return; cspShim = true;
  const nonce = document.querySelector('meta[name="orch-style-nonce"]')?.content;
  const create = Document.prototype.createElement;
  Document.prototype.createElement = function (tag, opts) { const e = create.call(this, tag, opts); if (nonce && String(tag).toLowerCase() === "style") e.nonce = nonce; return e; };
  const setAttr = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (name, value) { if (String(name).toLowerCase() === "style" && this.style) { this.style.cssText = String(value); return; } return setAttr.call(this, name, value); };
}
// G3 P0-3: khung đang gắn với ghế còn chạy thì không đóng âm thầm: hỏi Owner dừng ghế đó trước (Hủy = giữ nguyên khung).
async function releasePanels() {
  for (const [st, kind] of [[pty, "pty"], [acp, "acp"]]) {
    if (!st?.live) continue;
    const msg = `Ghế ${seatName(st.profileId)} (${seatAccountPhrase(st)}) đang chạy trong khung hiện tại. `
      + "Dừng ghế đó để mở khung mới?\n(Bấm Hủy để giữ ghế đang chạy; danh sách \"Ghế đang chạy\" luôn cho mở lại hoặc dừng.)";
    if (!confirm(msg)) return false;
    await api("POST", `/api/${kind}/${st.id}/stop`, {}); st.live = false; // dừng lỗi thì giữ khung; chưa dọn xong thì ghế vẫn ở danh sách "Ghế đang chạy"
  }
  closePty(); closeAcp();
  return true;
}
// WP-19: khung ghế mở ở màn đang xem (Cockpit có chỗ riêng, còn lại ở màn Kết nối).
function seatMount() { const c = $("#cockpit-seat"); return c && !$("#view-cockpit").hidden ? c : $("#view-connections"); }
function closePty() { if (!pty) return; /* */ pty.closed = true; clearTimeout(pty.timer); pty.ro?.disconnect(); pty.term.dispose(); pty.box.remove(); pty = null; }
async function startPty(p, distro, attachId = null, accountId = null) {
  installCspShim();
  const shown = [pty, acp].find((x) => x && attachId && x.id === attachId);
  if (shown) { const m = seatMount(); if (!m.contains(shown.box)) m.prepend(shown.box); shown.fit?.fit?.(); shown.box.scrollIntoView({ block: "start" }); return; }
  if (!(await releasePanels())) return;
  const [{ Terminal }, { FitAddon }] = await Promise.all([import("./vendor/xterm.mjs"), import("./vendor/addon-fit.mjs")]);
  const box = el("div", { id: "pty-panel", className: "panel pty" });
  seatMount().prepend(box);
  box.scrollIntoView({ block: "start" });
  const head = el("h3");
  const screen = el("div", { className: "pty-screen" });
  const stop = el("button", { type: "button", className: "danger", textContent: "Dừng ghế" });
  box.replaceChildren(head, screen, el("p", {}, stop, " ", el("small", { className: "note", textContent: "Bấm vào khung đen rồi gõ lệnh. Chữ trong ghế chỉ hiện ở đây, app không lưu." })));
  const term = new Terminal({ cursorBlink: true, fontFamily: "Consolas, 'Cascadia Mono', ui-monospace, monospace", fontSize: 14, scrollback: 5000, allowProposedApi: false });
  const fit = new FitAddon(); term.loadAddon(fit); term.open(screen);
  const size = () => { try { fit.fit(); } catch { /* khung ẩn */ } return { cols: Math.min(400, Math.max(20, term.cols)), rows: Math.min(200, Math.max(5, term.rows)) }; };
  const st = {
    box, term, fit, id: null, profileId: p.profile_id, distro, status: "starting",
    accountId: accountId ?? null, accountLabel: null, linuxUser: null, attachPending: Boolean(attachId && !accountId),
    offset: 0, live: false, closed: false, timer: null, ro: null, q: "", sending: false, updateHead: null,
  };
  const updateHead = (r = null) => {
    if (r) {
      if (r.profile_id) st.profileId = r.profile_id;
      if (r.distro) st.distro = r.distro;
      if (r.status) st.status = r.status;
      if (Object.hasOwn(r, "account_id") && r.account_id) st.accountId = r.account_id;
      if (r.account_label) st.accountLabel = r.account_label;
      if (r.linux_user) st.linuxUser = r.linux_user;
    }
    const statusText = st.status === "starting" ? "đang mở…" : (SEAT_STATUS_VI[st.status] ?? st.status);
    const acctText = st.attachPending && !st.accountId && !st.linuxUser ? "" : ` · ${seatAccountPhrase(st)}`;
    head.textContent = `${seatName(st.profileId)}${acctText} · máy ${st.distro} · ${statusText}`;
  };
  st.updateHead = updateHead;
  updateHead();
  pty = st;
  let v;
  const body = { distro, ...size(), ...(accountId ? { account_id: accountId } : {}) };
  try { v = attachId ? { id: attachId } : await api("POST", `/api/seats/${encodeURIComponent(p.profile_id)}/pty/start`, body); }
  catch (e) { closePty(); throw e; }
  if (attachId) { const { cols, rows } = size(); api("POST", `/api/pty/${attachId}/resize`, { cols, rows }).catch(() => {}); }
  st.id = v.id; st.live = true;
  if (!attachId) updateHead(v);
  head.after(...warningLines(v));
  renderConnections().catch(() => {}); // cập nhật danh sách "Ghế đang chạy"
  const send = async () => {
    if (st.sending || !st.q || !st.live) return;
    st.sending = true;
    try { while (st.q && st.live) { const text = st.q.slice(0, 4000); st.q = st.q.slice(text.length); await api("POST", `/api/pty/${st.id}/input`, { text }); } }
    catch (e) { showError(friendlyError(e)); } finally { st.sending = false; }
  };
  term.onData((d) => { st.q += d; send(); });
  term.onResize(({ cols, rows }) => { if (st.live) api("POST", `/api/pty/${st.id}/resize`, { cols: Math.min(400, Math.max(20, cols)), rows: Math.min(200, Math.max(5, rows)) }).catch(() => {}); });
  st.ro = new ResizeObserver(() => size()); st.ro.observe(screen);
  // G3R2-F05: dừng lỗi hoặc chưa dọn xong thì giữ khung (và quyền điều khiển); chỉ đóng khi app đã xác nhận dọn.
  stop.onclick = () => run(async () => { if (st.live || st.pending) { const r = await api("POST", `/api/pty/${st.id}/stop`, {}); if (r.status === "cleanup_pending") { st.live = false; pendingSeat(st, stop, r); return; } st.live = false; } closePty(); });
  const poll = async () => {
    if (st.closed) return;
    try {
      const r = await api("GET", `/api/pty/${st.id}?since=${st.offset}`);
      if (st.closed) return;
      if (r.reset) term.reset();
      if (r.output) term.write(r.output);
      st.offset = r.offset;
      st.attachPending = false;
      updateHead(r);
      if (r.status === "stopping" || r.status === "cleaning") { st.timer = setTimeout(poll, 300); return; }
      if (r.status !== "running") { st.live = false; if (r.status === "cleanup_pending") pendingSeat(st, stop, r); else { st.pending = false; stop.textContent = "Đóng"; } renderConnections().catch(() => {}); return; }
    } catch (e) { showError(friendlyError(e)); }
    st.timer = setTimeout(poll, 150);
  };
  poll();
  term.focus();
}

// WP-17: ghế acp — khung chat chữ (không terminal). Agent luôn bị từ chối quyền chạy lệnh/sửa file; app không lưu nội dung.
let acp = null;
function closeAcp() { if (!acp) return; acp.closed = true; clearTimeout(acp.timer); acp.box.remove(); acp = null; }
async function startAcp(p, distro, attachId = null, accountId = null) {
  const shown = [pty, acp].find((x) => x && attachId && x.id === attachId);
  if (shown) { const m = seatMount(); if (!m.contains(shown.box)) m.prepend(shown.box); shown.fit?.fit?.(); shown.box.scrollIntoView({ block: "start" }); return; }
  if (!(await releasePanels())) return;
  const box = el("div", { id: "acp-panel", className: "panel acp" });
  seatMount().prepend(box);
  box.scrollIntoView({ block: "start" });
  const head = el("h3");
  const log = el("div", { className: "acp-log" });
  const input = el("textarea", { rows: 3, placeholder: "Gõ câu hỏi rồi bấm Gửi (Ctrl+Enter)", disabled: true });
  const sendB = el("button", { type: "button", className: "primary", textContent: "Gửi", disabled: true });
  const cancelB = el("button", { type: "button", textContent: "Hủy lượt", disabled: true });
  const stopB = el("button", { type: "button", textContent: "Dừng ghế" });
  box.replaceChildren(head, log, input, el("p", {}, sendB, " ", cancelB, " ", stopB, " ", el("small", { className: "note", textContent: "App từ chối mọi yêu cầu xin quyền chạy lệnh hay sửa file của ghế. Chương trình vẫn tự ghi trạng thái riêng của nó (vd. lịch sử, kế hoạch) trong máy công ty. Nội dung chỉ hiện ở đây, app không lưu." })));
  const st = {
    box, id: null, profileId: p.profile_id, provider: p.provider, distro, status: "starting",
    accountId: accountId ?? null, accountLabel: null, linuxUser: null, attachPending: Boolean(attachId && !accountId),
    since: 0, closed: false, timer: null, cur: null, live: false, updateHead: null,
  };
  const updateHead = (r = null) => {
    if (r) {
      if (r.profile_id) st.profileId = r.profile_id;
      if (r.distro) st.distro = r.distro;
      if (r.status) st.status = r.status;
      if (Object.hasOwn(r, "account_id") && r.account_id) st.accountId = r.account_id;
      if (r.account_label) st.accountLabel = r.account_label;
      if (r.linux_user) st.linuxUser = r.linux_user;
    }
    const busy = st.status === "busy";
    const statusText = st.status === "starting" ? "đang mở…" : busy ? "đang trả lời…" : (SEAT_STATUS_VI[st.status] ?? st.status);
    const acctText = st.attachPending && !st.accountId && !st.linuxUser ? "" : ` · ${seatAccountPhrase(st)}`;
    head.textContent = `Chat ${PROVIDER_VI[st.provider] ?? st.provider} (khung chữ)${acctText} · máy ${st.distro} · ${statusText}`;
  };
  st.updateHead = updateHead;
  updateHead();
  acp = st;
  let v;
  const body = { distro, ...(accountId ? { account_id: accountId } : {}) };
  try { v = attachId ? { id: attachId } : await api("POST", `/api/seats/${encodeURIComponent(p.profile_id)}/acp/start`, body); }
  catch (e) { closeAcp(); throw e; }
  st.id = v.id; st.live = true;
  if (!attachId) updateHead(v);
  head.after(...warningLines(v));
  renderConnections().catch(() => {}); // cập nhật danh sách "Ghế đang chạy"
  const line = (cls, text) => { const d = el("div", { className: `acp-${cls}`, textContent: text }); log.append(d); log.scrollTop = log.scrollHeight; return d; };
  // Một lần gửi mỗi lúc: bấm đúp thì không hỏi hai hộp, không gửi hai lần.
  const send = () => run(async () => {
    const typed = input.value, text = typed.trim();
    if (!text || st.sending) return;
    st.sending = true;
    try { await api("POST", `/api/acp/${st.id}/prompt`, { text }); if (input.value === typed) input.value = ""; } finally { st.sending = false; }
  });
  sendB.onclick = send;
  input.onkeydown = (e) => { if (e.key === "Enter" && e.ctrlKey) { e.preventDefault(); send(); } };
  cancelB.onclick = () => run(() => api("POST", `/api/acp/${st.id}/cancel`, {}));
  stopB.onclick = () => run(async () => { if (st.live || st.pending) { const r = await api("POST", `/api/acp/${st.id}/stop`, {}); if (r.status === "cleanup_pending") { st.live = false; pendingSeat(st, stopB, r); return; } st.live = false; } closeAcp(); });
  const poll = async () => {
    if (st.closed) return;
    try {
      const r = await api("GET", `/api/acp/${st.id}?since=${st.since}`);
      if (st.closed) return;
      for (const e of r.events) {
        if (e.kind === "agent") { if (!st.cur) st.cur = line("agent", ""); st.cur.textContent += e.text; log.scrollTop = log.scrollHeight; continue; }
        if (e.kind === "thought") continue;
        st.cur = null;
        if (e.kind === "user") line("user", `Bạn: ${e.text}`);
        else if (e.kind === "denied") line("note", `⛔ ${e.text}`);
        else if (e.kind === "tool") line("note", `· ${e.text}`);
        else if (e.kind === "done") line("note", e.text === "cancelled" ? "— đã hủy lượt —" : "");
        else if (e.kind === "error") line("bad", e.text);
        else if (e.kind === "status") line("note", e.text);
      }
      st.since = r.seq;
      const busy = r.status === "busy", idle = r.status === "idle";
      st.attachPending = false;
      updateHead(r);
      input.disabled = !idle; sendB.disabled = !idle; cancelB.disabled = !busy;
      if (["stopping", "cleaning"].includes(r.status)) { st.timer = setTimeout(poll, 400); return; }
      if (!busy && !idle && r.status !== "starting") { st.live = false; if (r.status === "cleanup_pending") pendingSeat(st, stopB, r); else { st.pending = false; stopB.textContent = "Đóng"; } renderConnections().catch(() => {}); return; }
    } catch (e) { showError(friendlyError(e)); }
    st.timer = setTimeout(poll, 400);
  };
  poll();
  input.focus();
}

// A10: khung "Máy công ty (WSL)" ở đầu màn Kết nối. Đăng nhập thuê bao trong máy công ty không phụ thuộc cột Guard của
// app gốc Windows (đường dẫn chương trình, mode pin): app chỉ chặn khi kill switch bật, hồ sơ tắt hoặc có biến billing.
const PROVIDER_VI = { anthropic: "Claude", openai: "ChatGPT (Codex)", google: "Gemini (Antigravity)" };
const MANAGE_PAGE = { anthropic: "claude.ai (Settings > Billing)", openai: "chatgpt.com (Settings > Account)", google: "one.google.com (gói Google AI)" };
const MANAGE_PAGE_URL = Object.freeze({
  anthropic: "https://claude.ai",
  openai: "https://chatgpt.com",
  google: "https://one.google.com",
});

// C1201-01: hướng dẫn ngắn từng bước bằng tiếng Việt cho hộp xác nhận $0 (chỉ dùng liên kết trang thanh toán hiện có của hãng).
export function buildAccountAttestGuide(provider, { label = "", isLegacy = true } = {}) {
  const providerName = PROVIDER_VI[provider] ?? String(provider ?? "");
  const pageLabel = MANAGE_PAGE[provider] ?? "";
  const pageUrl = MANAGE_PAGE_URL[provider] ?? "";
  const who = isLegacy
    ? `tài khoản gốc ${providerName}`
    : (label ? `tài khoản "${label}" (${providerName})` : `tài khoản ${providerName}`);
  const steps = [
    pageLabel
      ? `Mở trang thanh toán của hãng tại ${pageLabel}.`
      : `Mở trang thanh toán của hãng ${providerName}.`,
    "Kiểm tra không gắn thẻ thanh toán hoặc đã tắt tự nạp / trả thêm tiền (overage).",
    "Kiểm tra số dư mua thêm đang bằng 0.",
    "Quay lại đây, tích ô xác nhận bên dưới rồi bấm Xác nhận.",
  ];
  const checkboxLabel = `Tôi đã kiểm trang thanh toán của ${providerName}: không gắn thẻ hoặc đã tắt tự nạp, và số dư mua thêm bằng 0.`;
  const confirmText = [
    `Xác nhận $0 cho ${who}:`,
    ...steps.map((s, i) => `${i + 1}. ${s}`),
  ].join("\n");
  return { title: `Xác nhận $0 cho ${who}`, who, providerName, pageLabel, pageUrl, steps, checkboxLabel, confirmText };
}

function askAccountAttest(provider, opts = {}) {
  const guide = buildAccountAttestGuide(provider, opts);
  const dlg = $("#account-attest-dialog");
  const form = $("#account-attest-form");
  const titleEl = $("#account-attest-title");
  const stepsEl = $("#account-attest-steps");
  const checkEl = $("#account-attest-check");
  const checkLabelEl = $("#account-attest-check-label");
  const submitBtn = $("#account-attest-submit");
  const cancelBtn = $("#account-attest-cancel");
  if (!dlg || typeof dlg.showModal !== "function" || !form || !stepsEl || !checkEl || !submitBtn) {
    return Promise.resolve(confirm(guide.confirmText));
  }
  if (titleEl) titleEl.textContent = guide.title;
  const step1 = guide.pageUrl
    ? el("li", {},
      "Mở trang thanh toán của hãng: ",
      el("a", { href: guide.pageUrl, target: "_blank", rel: "noopener noreferrer", textContent: guide.pageLabel }),
      ".")
    : el("li", { textContent: guide.steps[0] });
  stepsEl.replaceChildren(
    step1,
    ...guide.steps.slice(1).map((text) => el("li", { textContent: text })),
  );
  if (checkLabelEl) checkLabelEl.textContent = guide.checkboxLabel;
  checkEl.checked = false;
  submitBtn.disabled = true;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      checkEl.onchange = null;
      form.onsubmit = null;
      if (cancelBtn) cancelBtn.onclick = null;
      dlg.oncancel = null;
      dlg.onclose = null;
      if (dlg.open && typeof dlg.close === "function") dlg.close();
      resolve(ok);
    };
    checkEl.onchange = () => { submitBtn.disabled = !checkEl.checked; };
    form.onsubmit = (event) => {
      event?.preventDefault?.();
      if (!checkEl.checked) return;
      finish(true);
    };
    if (cancelBtn) cancelBtn.onclick = () => finish(false);
    dlg.oncancel = (event) => {
      event?.preventDefault?.();
      finish(false);
    };
    dlg.onclose = () => finish(false);
    dlg.showModal();
  });
}
const DATE_CODES = /^(TERMS_|OVERAGE_|ATTEST_NOT_LOCAL)/;
const isoDay = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
// Ô "chat": tạo hồ sơ mẫu một lần; Owner tự điền hai ngày đã kiểm rồi xác nhận; sau đó chỉ còn nút Mở ghế chat.
function chatCell(prov, cp, distroSel, {
  siblings = [], acpProfile = null, getAccountId = () => null, canOpen = () => true, pickerSlot = null, registerOpenButtons = null,
} = {}) {
  const td = el("td");
  if (!cp) return td;
  const bad = cp.wsl_guard ?? [];
  const dateForm = () => {
    const today = new Date();
    const terms = el("input", { type: "date", name: "terms", value: cp.terms_recheck_at ?? "", min: isoDay(today), max: isoDay(new Date(today.getTime() + 30 * 86400000)) });
    const over = el("input", { type: "date", name: "overage", value: cp.overage_guard_checked_at ?? "", max: isoDay(today) });
    const save = el("button", { type: "button", className: "primary", textContent: "Lưu ngày và xác nhận" });
    save.onclick = () => run(async () => {
      if (!terms.value || !over.value) throw new Error("Bạn điền đủ hai ngày.");
      if (!confirm(`Bạn đã tự vào ${MANAGE_PAGE[prov]} kiểm điều khoản và công tắc trả thêm (overage) của ${PROVIDER_VI[prov]}, đúng các ngày vừa điền?`)) return;
      // Hai ngày là của tài khoản nhà cung cấp: ghi cho mọi hồ sơ chat của cùng nhà cung cấp (PTY và ACP).
      for (const q of [cp, ...siblings]) {
        await api("POST", `/api/profiles/${encodeURIComponent(q.profile_id)}/dates`, { terms_recheck_at: terms.value, overage_guard_checked_at: over.value });
        await api("POST", `/api/profiles/${encodeURIComponent(q.profile_id)}/attest`, {});
      }
      await renderConnections();
    });
    return [el("small", { className: "note", textContent: `Bạn vào ${MANAGE_PAGE[prov]}, xem điều khoản và công tắc trả thêm tiền, rồi điền:` }),
      el("div", { className: "dates" },
        el("label", {}, "Ngày sẽ kiểm lại điều khoản (trong 30 ngày tới): ", terms),
        el("label", {}, "Ngày bạn đã kiểm công tắc trả thêm tiền: ", over)), save];
  };
  // A12: một nút gia hạn 30 ngày (ghi cho mọi hồ sơ chat cùng nhà cung cấp); ô điền ngày tay để trong mục thu gọn.
  const extendBtn = (primary = true) => {
    const b = el("button", { type: "button", className: primary ? "primary" : "", textContent: "Tôi đã kiểm, gia hạn 30 ngày" });
    b.dataset.renewBtn = "1";
    b.dataset.accountAction = "renew";
    b.dataset.provider = prov;
    b.onclick = () => run(async () => {
      if (!confirm(`Bạn đã tự vào ${MANAGE_PAGE[prov]} xem điều khoản và công tắc trả thêm tiền của ${PROVIDER_VI[prov]} hôm nay?\nApp sẽ ghi: đã kiểm hôm nay, kiểm lại sau 30 ngày.`)) return;
      await extendAll([cp, ...siblings]);
    });
    return b;
  };
  const manual = () => el("details", { className: "more" }, el("summary", { textContent: "Điền ngày khác" }), ...dateForm());
  const reasonLi = (r) => {
    const li = el("li", {});
    const tech = (isV03Error(r) || r?.code === "DISTRO_CONFIG") && r?.message ? String(r.message) : "";
    renderRichError(el, li, tech ? { text: reasonText(r), technical: tech } : reasonText(r));
    return li;
  };
  if (bad.some((r) => DATE_CODES.test(r.code))) {
    const why = el("ul", { className: "reasons" }); for (const r of bad) why.append(reasonLi(r));
    td.append(el("span", { className: "chip warn", textContent: "Cần kiểm ngày" }), why,
      el("small", { className: "note", textContent: `Bạn vào ${MANAGE_PAGE[prov]} xem điều khoản và công tắc trả thêm tiền, rồi bấm:` }), el("div", {}, extendBtn()), manual());
    return td;
  }
  if (bad.length) { const ul = el("ul", { className: "reasons" }); for (const r of bad) ul.append(reasonLi(r)); td.append(el("span", { className: "chip bad", textContent: "Chưa mở được" }), ul); return td; }
  if (pickerSlot) td.append(pickerSlot);
  const open = el("button", { type: "button", className: "primary", textContent: "Mở chat" });
  open.onclick = () => run(() => {
    if (!canOpen()) return;
    return startPty(cp, distroSel.value, null, getAccountId());
  });
  td.append(open);
  let acpBtn = null;
  let acpGuardBad = false;
  let acpGuardTitle = "";
  if (acpProfile) {
    const ab = acpProfile.wsl_guard ?? [];
    acpGuardBad = ab.length > 0;
    acpGuardTitle = ab.map(reasonText).join(" ");
    acpBtn = el("button", { type: "button", textContent: "Chat dạng khung chữ", disabled: acpGuardBad, title: acpGuardTitle });
    acpBtn.onclick = () => run(() => {
      if (acpGuardBad || !canOpen()) return;
      return startAcp(acpProfile, distroSel.value, null, getAccountId());
    });
    td.append(" ", acpBtn);
  }
  registerOpenButtons?.((ready, lockTitle = "") => {
    open.disabled = !ready;
    open.title = ready ? "" : lockTitle;
    if (acpBtn) {
      acpBtn.disabled = acpGuardBad || !ready;
      acpBtn.title = acpGuardBad ? acpGuardTitle : (ready ? "" : lockTitle);
    }
  });
  const warns = cp.wsl_warnings ?? [];
  const expired = warns.filter((w) => /_EXPIRED$/.test(w.code));
  const left = daysLeft(cp.terms_recheck_at);
  if (expired.length) {
    td.append(el("div", { className: "warn-box" }, el("b", { textContent: "Đã quá hạn kiểm lại. " }), expired.map(reasonText).join(" "), " Chat vẫn mở được.", el("div", {}, extendBtn())), manual());
  } else if (left !== null) {
    const soon = left <= 7;
    td.append(el("div", { className: soon ? "warn" : "note", textContent: left <= 0 ? `Hôm nay (${dmy(cp.terms_recheck_at)}) là hạn kiểm lại điều khoản. Quá hạn app chỉ nhắc, không khóa chat.` : `Hạn kiểm lại điều khoản: ${dmy(cp.terms_recheck_at)} (còn ${left} ngày).` }));
    if (soon) td.append(el("div", {}, extendBtn(false)), manual());
  }
  return td;
}
async function extendAll(list) {
  for (const q of list) await api("POST", `/api/profiles/${encodeURIComponent(q.profile_id)}/extend`, {});
  if (!$("#view-cockpit").hidden) await renderCockpit(); else await renderConnections();
}
// V16-s C5: cảnh báo của lần kiểm máy chỉ để báo, không làm máy thành chưa đạt.
const warningText = (v) => (v?.warnings ?? []).map((w) => `\n\nLưu ý: ${w}`).join("");
// V16-s E4: cùng cảnh báo đó, hiện thành dòng dưới tiêu đề khung ghế vừa mở.
const warningLines = (v) => (v?.warnings ?? []).map((w) => el("div", { className: "warn", textContent: `Lưu ý: ${w}` }));
const API_BILLING_PLAN = "API tính tiền";
const PAID_API_TEXT = "Đăng nhập tính tiền API, không dùng";
const isPaidApiInfo = (info) => Boolean(
  info && (info.state === "api_billing" || info.paid_api === true || (info.state === "in" && info.plan === API_BILLING_PLAN)),
);
function accountStatusText(info) {
  if (!info) return "Đang đọc…";
  if (isPaidApiInfo(info)) {
    return [PAID_API_TEXT, info.account].filter(Boolean).join(" · ");
  }
  if (info.state === "in") {
    return ["Đã đăng nhập", info.account, info.plan ? `gói ${info.plan}` : null].filter(Boolean).join(" · ");
  }
  if (info.state === "out") return "Chưa đăng nhập";
  return "Không đọc được";
}
function renderWslPanel(profiles, distros, sessions = [], distrosError = null) {
  const box = $("#wsl-panel"); if (!box) return;
  box.replaceChildren(el("h2", { textContent: "Máy công ty" }));
  // L4-03: lỗi tạm thời khi tải danh sách máy thì giữ selectedWslDistro, đối chiếu lại khi có danh sách hợp lệ.
  if (!Array.isArray(distros)) {
    refreshAccountsNow = null;
    refreshPendingLoginsNow = null;
    showLoginNoticeNow = null;
    const retry = el("button", { type: "button", textContent: "Thử lại" });
    retry.onclick = () => run(() => renderConnections());
    const kept = selectedWslDistro ? ` Đang giữ máy ${selectedWslDistro}.` : "";
    const detail = distrosError ? ` (${friendlyError(distrosError)})` : "";
    box.append(el("div", { className: "warn-box" },
      el("p", { textContent: `Không tải được danh sách máy công ty${detail}.${kept}` }),
      retry));
    return;
  }
  if (!distros.length) {
    refreshAccountsNow = null;
    refreshPendingLoginsNow = null;
    showLoginNoticeNow = null;
    selectedWslDistro = "";
    box.append(el("div", { className: "empty" },
      el("p", { textContent: "Chưa có máy công ty nào do app quản lý." }),
      el("p", { className: "note", textContent: "Máy công ty là một máy Linux nhỏ (WSL) chạy trong Windows để tách riêng tài khoản AI. Tạo bằng khung dưới đây." })));
    box.append(createDistroBox(true));
    return;
  }
  const sel = el("select", {}, ...distros.map((d) => el("option", { value: d.name, textContent: `${d.company || d.name} (${d.name})` })));
  if (selectedWslDistro && distros.some((d) => d.name === selectedWslDistro)) sel.value = selectedWslDistro;
  else selectedWslDistro = sel.value;
  // D-101: sau khi nâng cấp app, ghi lại cấu hình chuẩn của bản mới vào máy công ty (khởi động lại máy đó, giữ đăng nhập).
  const recfg = el("button", { type: "button", textContent: "Cập nhật cấu hình máy" });
  recfg.onclick = () => run(async () => {
    if (!confirm(`Ghi lại cấu hình chuẩn vào máy ${sel.value} và khởi động lại máy đó?\n\nĐăng nhập và file trong máy được giữ. Ghế đang chạy phải dừng trước.`)) return;
    const v = await api("POST", `/api/wsl/distros/${encodeURIComponent(sel.value)}/reconfigure`, {});
    const badInfo = formatDistroChecks(v.checks, { heading: `Máy ${sel.value} vẫn chưa đạt`, actionLabel: "Cập nhật cấu hình máy" });
    if (badInfo) showError(badInfo);
    else if (v.terminated === false) showError(`Đã cập nhật cấu hình nhưng chưa khởi động lại được máy ${sel.value}; thử lại.`);
    else alert(`Máy ${sel.value}: đã cập nhật cấu hình, kiểm tra đạt.${warningText(v)}`);
    await renderConnections();
  });
  box.append(el("p", {}, el("label", {}, "Đang dùng máy: ", sel), " ", recfg));
  for (const d of distros.filter((x) => x.wo_cleanup_pending)) {
    box.append(el("div", { className: "warn-box wo-cleanup-warn", textContent: woCleanupMessage(d.name) }));
  }
  box.append(cliBox(sel));
  const byProv = {}, chatByProv = {}, acpByProv = {};
  for (const p of profiles) {
    if (!PROVIDER_VI[p.provider]) continue;
    if (p.connection_type === "pty_cli") { if (!chatByProv[p.provider]) chatByProv[p.provider] = p; }
    else if (p.connection_type === "acp") { if (!acpByProv[p.provider]) acpByProv[p.provider] = p; }
    else if (!byProv[p.provider]) byProv[p.provider] = p;
  }
  const missing = ["anthropic", "openai", "google"].filter((pv) => !chatByProv[pv]).length + (acpByProv.google ? 0 : 1);
  if (missing) {
    const mk = el("button", { type: "button", className: "primary", textContent: "Tạo hồ sơ chat (Claude, ChatGPT, Gemini)" });
    mk.onclick = () => run(async () => { await api("POST", "/api/wsl/chat-profiles", {}); await renderConnections(); });
    box.append(el("div", { className: "info-box" }, el("p", { textContent: "Bước đầu tiên: bấm nút dưới đây một lần để app tạo sẵn ô chat cho Claude, ChatGPT và Gemini." }), mk));
  }
  const reloadAccountsBtn = el("button", { type: "button", className: "small", textContent: "Đọc lại" });
  const tbl = el("table", { className: "wsl-table" },
    el("tr", {},
      el("th", { textContent: "Tài khoản AI" }),
      el("th", {}, el("span", { className: "th-flex" }, "1. Đăng nhập", reloadAccountsBtn)),
      el("th", { textContent: "2. Chat" })));
  const accountRows = new Map();
  const paintAccountRow = (prov, info, renderedDistro = "", managedList = [], legacyRec = null, accountsLoaded = false, legacyRevoked = false) => {
    const row = accountRows.get(prov);
    if (!row) return;
    const { p, tr, mode, statusSlot, actionsSlot, managedSlot, setChatAccounts } = row;
    if (!info || !renderedDistro) {
      if (tr?.dataset) { delete tr.dataset.distro; delete tr.dataset.accountId; }
      statusSlot.replaceChildren(el("span", { className: "note", textContent: "Đang đọc…" }));
      actionsSlot.replaceChildren();
      managedSlot.replaceChildren();
      setChatAccounts([], null, { loading: true, distro: sel.value });
      return;
    }
    if (tr?.dataset) {
      tr.dataset.distro = renderedDistro;
      if (legacyRec?.account_id) tr.dataset.accountId = legacyRec.account_id;
      else delete tr.dataset.accountId;
    }
    setChatAccounts(managedList, legacyRec, { loading: false, loaded: accountsLoaded, distro: renderedDistro });
    const paidApi = isPaidApiInfo(info) || legacyRec?.paid_api === true;
    const shownInfo = paidApi ? { ...info, state: "api_billing", plan: PAID_API_TEXT, paid_api: true } : info;
    const chipClass = paidApi ? "chip bad" : shownInfo.state === "in" ? "chip ok" : "chip warn";
    statusSlot.replaceChildren(el("span", { className: chipClass, textContent: accountStatusText(shownInfo) }));
    if (paidApi) {
      statusSlot.append(el("div", { className: "account-api-warn", textContent: "Cảnh báo: đang dùng API tính tiền (dự án cấm API trả phí). Hãy đăng xuất rồi đăng nhập lại bằng gói thuê bao." }));
    }
    const legacyExpired = !paidApi && legacyRec?.auth_state === "logged_in" && legacyRec.guard?.ok
      ? expiredGuardWarnings(legacyRec.guard)
      : [];
    if (legacyExpired.length) {
      statusSlot.append(el("div", {
        className: "warn account-recheck-warn",
        textContent: "Đã quá hạn kiểm lại 30 ngày cho phiên này. Kiểm lại gói rồi bấm \"Gia hạn 30 ngày\".",
      }));
    }
    const sameDistroSelected = () => tbl.isConnected && renderedDistro === sel.value;
    const canAttestMapped = Boolean(legacyRec && !legacyRec.guard?.ok && legacyRec.enabled !== false && !legacyRec.kill_switch);
    const canAttestUnmapped = Boolean(!legacyRec && (info.state === "in" || legacyRevoked));
    const canAttestLegacy = !paidApi && (canAttestMapped || canAttestUnmapped);
    if (!paidApi && !legacyRec && legacyRevoked) {
      const reauthText = info.state === "out"
        ? "Tài khoản gốc đã đổi phiên; hãy đăng nhập lại rồi bấm \"Xác nhận $0\"."
        : "Phiên tài khoản gốc vừa thay đổi; bấm \"Xác nhận $0\" để mở lại.";
      statusSlot.append(el("div", { className: "warn account-reauth-warn", textContent: reauthText }));
    } else if (!paidApi && info.state === "in" && canAttestLegacy) {
      statusSlot.append(" ", el("span", { className: "chip warn", textContent: "Cần xác nhận $0" }));
    }
    const makeLegacyAttestBtn = () => {
      const att = el("button", { type: "button", className: "small primary", textContent: "Xác nhận $0" });
      att.dataset.accountAction = "attest";
      att.dataset.provider = prov;
      att.dataset.distro = renderedDistro;
      att.dataset.accountOrigin = "legacy";
      if (legacyRec?.account_id) att.dataset.accountId = legacyRec.account_id;
      att.onclick = () => run(async () => {
        if (!sameDistroSelected()) return;
        if (!await askAccountAttest(prov, { isLegacy: true })) return;
        if (!sameDistroSelected()) return;
        att.disabled = true;
        try {
          let targetRec = legacyRec;
          if (!targetRec) {
            const created = await api("POST", "/api/accounts", { distro: renderedDistro, provider: prov, origin: "legacy_seat" });
            targetRec = created?.account ?? null;
            if (!targetRec?.account_id) throw new Error("Không tạo được bản ghi tài khoản gốc để xác nhận $0.");
          }
          if (targetRec.paid_api) {
            await refreshAccountsNow?.();
            throw new Error(PAID_API_TEXT);
          }
          let targetEpoch = targetRec.auth_epoch;
          if (targetRec.auth_state !== "logged_in") {
            const st = await api("POST", `/api/accounts/${encodeURIComponent(targetRec.account_id)}/status`, {});
            if (st?.account?.auth_state !== "logged_in") {
              await refreshAccountsNow?.();
              throw new Error(st?.paid_api ? PAID_API_TEXT : "Chưa xác minh được phiên đăng nhập thuê bao để xác nhận $0.");
            }
            targetEpoch = st.account.auth_epoch;
          }
          await api("POST", `/api/accounts/${encodeURIComponent(targetRec.account_id)}/attest`, { expected_epoch: targetEpoch });
          await refreshAccountsNow?.();
          if (shell) void refreshLimits({ open: true });
        } finally {
          att.disabled = false;
        }
      });
      return att;
    };
    if (info.state === "in" || paidApi) {
      const sw = el("button", { type: "button", textContent: "Đổi tài khoản", disabled: p.kill_switch });
      const out = el("button", { type: "button", className: "danger", textContent: "Đăng xuất" });
      sw.dataset.distro = renderedDistro;
      out.dataset.distro = renderedDistro;
      sw.onclick = () => run(async () => {
        if (!sameDistroSelected()) return;
        if (!confirm(`Đăng xuất ${PROVIDER_VI[prov]} trên máy ${renderedDistro} rồi đăng nhập tài khoản khác?`)) return;
        if (!sameDistroSelected()) return;
        const loginMode = mode.value;
        sw.disabled = true; out.disabled = true;
        try {
          await api("POST", `/api/wsl/distros/${encodeURIComponent(renderedDistro)}/accounts/${encodeURIComponent(prov)}/logout`, { confirm: true });
        } catch (e) {
          if (/LOGIN_IN_PROGRESS/i.test(String(e?.message ?? ""))) void refreshPendingLoginsNow?.({ reload: true });
          throw e;
        } finally {
          sw.disabled = p.kill_switch; out.disabled = false;
        }
        if (selectedWslDistro === renderedDistro) await refreshAccountsNow?.();
        if (shell) void refreshLimits({ open: true });
        // L3-02: bước đăng nhập tiếp theo vẫn chạy trên máy ban đầu dù người dùng đã đổi sang máy khác.
        await startLogin(p, renderedDistro, loginMode, { signedOut: true, openIfSelected: true });
      });
      out.onclick = () => run(async () => {
        if (!sameDistroSelected()) return;
        if (!confirm(`Đăng xuất ${PROVIDER_VI[prov]} trên máy ${renderedDistro}?`)) return;
        if (!sameDistroSelected()) return;
        sw.disabled = true; out.disabled = true;
        try {
          await api("POST", `/api/wsl/distros/${encodeURIComponent(renderedDistro)}/accounts/${encodeURIComponent(prov)}/logout`, { confirm: true });
        } catch (e) {
          if (/LOGIN_IN_PROGRESS/i.test(String(e?.message ?? ""))) void refreshPendingLoginsNow?.({ reload: true });
          throw e;
        } finally {
          sw.disabled = p.kill_switch; out.disabled = false;
        }
        await refreshAccountsNow?.();
        if (shell) void refreshLimits({ open: true });
      });
      const rootBtns = [sw, out];
      if (canAttestLegacy) {
        rootBtns.push(makeLegacyAttestBtn());
      } else if (legacyExpired.length) {
        // B2-13: sau 30 ngày guard vẫn ok kèm cảnh báo quá hạn -> hiện nút gia hạn cho đúng phiên hiện tại.
        const ext = el("button", { type: "button", className: "small primary", textContent: "Gia hạn 30 ngày" });
        ext.dataset.renewBtn = "1";
        ext.dataset.accountAction = "renew";
        ext.dataset.provider = prov;
        ext.dataset.distro = renderedDistro;
        ext.dataset.accountOrigin = "legacy";
        ext.dataset.accountId = legacyRec.account_id;
        ext.onclick = () => run(async () => {
          if (!sameDistroSelected()) return;
          const msg = `Bạn đã tự vào ${MANAGE_PAGE[prov]} xem điều khoản và công tắc trả thêm tiền của tài khoản gốc `
            + `${PROVIDER_VI[prov]} hôm nay?\nApp sẽ gia hạn 30 ngày cho phiên đăng nhập hiện tại.`;
          if (!confirm(msg)) return;
          if (!sameDistroSelected()) return;
          await api("POST", `/api/accounts/${encodeURIComponent(legacyRec.account_id)}/attest`, { expected_epoch: legacyRec.auth_epoch });
          await refreshAccountsNow?.();
          if (shell) void refreshLimits({ open: true });
        });
        rootBtns.push(ext);
      }
      actionsSlot.replaceChildren(...rootBtns);
    } else {
      const go = el("button", { type: "button", className: "primary", textContent: "Đăng nhập", disabled: p.kill_switch });
      go.dataset.distro = renderedDistro;
      go.dataset.accountAction = "login";
      go.dataset.provider = prov;
      go.dataset.accountOrigin = "legacy";
      if (legacyRec?.account_id) go.dataset.accountId = legacyRec.account_id;
      go.onclick = () => run(() => {
        if (!sameDistroSelected()) return;
        return startLogin(p, renderedDistro, mode.value, { signedOut: info.state === "out", openIfSelected: true });
      });
      const rootBtns = [go];
      if (!paidApi && !legacyRec && legacyRevoked && info.state !== "out") rootBtns.push(makeLegacyAttestBtn());
      actionsSlot.replaceChildren(...rootBtns);
    }
    // A20-e: danh sách tài khoản bổ sung (ao_managed) trong cùng nhóm hãng; tài khoản gốc ở trên không bao giờ có nút Xóa.
    managedSlot.replaceChildren(...managedList.map((a) => {
      const isPaid = a.paid_api === true;
      const isIn = !isPaid && a.auth_state === "logged_in";
      const managedExpired = isIn && a.guard?.ok ? expiredGuardWarnings(a.guard) : [];
      const stText = isPaid
        ? PAID_API_TEXT
        : isIn
          ? ["Đã đăng nhập", a.masked_email, a.plan].filter(Boolean).join(" · ")
          : a.auth_state === "reauth_pending" ? "Cần đăng nhập lại" : "Chưa đăng nhập";
      const guardChip = isIn
        ? el("span", {
          className: `chip ${a.guard?.ok && !managedExpired.length ? "ok" : "warn"}`,
          textContent: !a.guard?.ok ? "Cần xác nhận $0" : managedExpired.length ? "Quá hạn kiểm 30 ngày" : "Đủ chốt $0",
        })
        : "";
      const btns = [];
      if (isIn) {
        if (!a.guard?.ok) {
          const att = el("button", { type: "button", className: "small primary", textContent: "Xác nhận $0" });
          att.dataset.accountAction = "attest";
          att.dataset.provider = prov;
          att.dataset.distro = renderedDistro;
          att.dataset.accountOrigin = "managed";
          att.dataset.accountId = a.account_id;
          att.onclick = () => run(async () => {
            if (!sameDistroSelected()) return;
            if (!await askAccountAttest(prov, { label: a.label, isLegacy: false })) return;
            if (!sameDistroSelected()) return;
            await api("POST", `/api/accounts/${encodeURIComponent(a.account_id)}/attest`, { expected_epoch: a.auth_epoch });
            await refreshAccountsNow?.();
            if (shell) void refreshLimits({ open: true });
          });
          btns.push(att);
        } else if (managedExpired.length) {
          const ext = el("button", { type: "button", className: "small primary", textContent: "Gia hạn 30 ngày" });
          ext.dataset.renewBtn = "1";
          ext.dataset.accountAction = "renew";
          ext.dataset.provider = prov;
          ext.dataset.distro = renderedDistro;
          ext.dataset.accountOrigin = "managed";
          ext.dataset.accountId = a.account_id;
          ext.onclick = () => run(async () => {
            if (!sameDistroSelected()) return;
            const msg = `Bạn đã tự vào ${MANAGE_PAGE[prov]} xem điều khoản và công tắc trả thêm tiền của tài khoản "${a.label}" `
              + `(${PROVIDER_VI[prov]}) hôm nay?\nApp sẽ gia hạn 30 ngày cho phiên đăng nhập hiện tại.`;
            if (!confirm(msg)) return;
            if (!sameDistroSelected()) return;
            await api("POST", `/api/accounts/${encodeURIComponent(a.account_id)}/attest`, { expected_epoch: a.auth_epoch });
            await refreshAccountsNow?.();
            if (shell) void refreshLimits({ open: true });
          });
          btns.push(ext);
        }
        const sw = el("button", { type: "button", className: "small", textContent: "Đổi" });
        sw.onclick = () => run(async () => {
          if (!sameDistroSelected()) return;
          if (!confirm(`Đăng xuất "${a.label}" rồi đăng nhập tài khoản khác?`)) return;
          if (!sameDistroSelected()) return;
          const loginMode = mode.value;
          sw.disabled = true; out.disabled = true;
          try {
            await api("POST", `/api/accounts/${encodeURIComponent(a.account_id)}/logout`, { confirm: true });
          } catch (e) {
            if (/LOGIN_IN_PROGRESS/i.test(String(e?.message ?? ""))) void refreshPendingLoginsNow?.({ reload: true });
            throw e;
          } finally {
            sw.disabled = false; out.disabled = false;
          }
          if (selectedWslDistro === renderedDistro) await refreshAccountsNow?.();
          if (shell) void refreshLimits({ open: true });
          await startAccountLoginUi(a, loginMode, { distro: renderedDistro, signedOut: true, openIfSelected: true });
        });
        const out = el("button", { type: "button", className: "small danger", textContent: "Đăng xuất" });
        out.onclick = () => run(async () => {
          if (!sameDistroSelected()) return;
          if (!confirm(`Đăng xuất "${a.label}" trên máy ${renderedDistro}?`)) return;
          if (!sameDistroSelected()) return;
          sw.disabled = true; out.disabled = true;
          try {
            await api("POST", `/api/accounts/${encodeURIComponent(a.account_id)}/logout`, { confirm: true });
          } catch (e) {
            if (/LOGIN_IN_PROGRESS/i.test(String(e?.message ?? ""))) void refreshPendingLoginsNow?.({ reload: true });
            throw e;
          } finally {
            sw.disabled = false; out.disabled = false;
          }
          await refreshAccountsNow?.();
          if (shell) void refreshLimits({ open: true });
        });
        btns.push(sw, out);
      } else {
        const go = el("button", { type: "button", className: "small primary", textContent: "Đăng nhập" });
        go.dataset.accountAction = "login";
        go.dataset.provider = prov;
        go.dataset.distro = renderedDistro;
        go.dataset.accountOrigin = "managed";
        go.dataset.accountId = a.account_id;
        go.onclick = () => run(() => {
          if (!sameDistroSelected()) return;
          return startAccountLoginUi(a, mode.value, {
            distro: renderedDistro, signedOut: a.auth_state === "logged_out", openIfSelected: true,
          });
        });
        btns.push(go);
        if (a.auth_state === "reauth_pending" || isPaid) {
          const out = el("button", { type: "button", className: "small danger", textContent: "Đăng xuất" });
          out.onclick = () => run(async () => {
            if (!sameDistroSelected()) return;
            if (!confirm(`Đăng xuất "${a.label}" trên máy ${renderedDistro}?`)) return;
            await api("POST", `/api/accounts/${encodeURIComponent(a.account_id)}/logout`, { confirm: true });
            await refreshAccountsNow?.();
          });
          btns.push(out);
        }
      }
      const del = el("button", { type: "button", className: "small danger", textContent: "Xóa" });
      del.onclick = () => run(async () => {
        if (!sameDistroSelected()) return;
        if (!confirm(`Xóa tài khoản bổ sung "${a.label}" (${a.linux_user}) khỏi máy ${renderedDistro}? Repo dự án ở tài khoản gốc vẫn giữ nguyên.`)) return;
        await api("DELETE", `/api/accounts/${encodeURIComponent(a.account_id)}`);
        await refreshAccountsNow?.();
        if (shell) void refreshLimits({ open: true });
      });
      btns.push(del);
      const stChipCls = isPaid ? "bad" : isIn ? "ok" : "warn";
      const expiredNote = managedExpired.length
        ? [el("div", {
          className: "warn account-recheck-warn",
          textContent: "Đã quá hạn kiểm lại 30 ngày cho phiên này. Kiểm lại gói rồi bấm \"Gia hạn 30 ngày\".",
        })]
        : [];
      const card = el("div", { className: "managed-account", tabIndex: -1 },
        el("div", { className: "managed-head" },
          el("b", { textContent: a.label }), " ",
          el("span", { className: `chip ${stChipCls}`, textContent: stText }), " ", guardChip),
        ...expiredNote,
        el("div", { className: "managed-actions" }, ...btns));
      card.dataset.accountId = a.account_id;
      card.dataset.provider = prov;
      card.dataset.distro = renderedDistro;
      card.dataset.accountOrigin = "managed";
      return card;
    }));
  };
  for (const prov of ["anthropic", "openai", "google"]) {
    const p = byProv[prov] ?? chatByProv[prov]; if (!p) continue;
    const mode = el("select", { title: "Cách đăng nhập" }, el("option", { value: "browser", textContent: "Qua trình duyệt" }), el("option", { value: "device", textContent: "Bằng mã thiết bị" }));
    const other = el("details", { className: "more login-other" }, el("summary", { textContent: "Cách khác" }), el("label", { className: "note" }, "Cách đăng nhập: ", mode));
    const statusSlot = el("div", { className: "account-status" });
    const actionsSlot = el("div", { className: "account-actions" });
    const managedSlot = el("div", { className: "managed-accounts" });
    const pickerSlot = el("div", { className: "seat-account-picker", hidden: true });
    let chatSelect = null;
    let resolvedAccountId = null;
    let chatState = "loading";
    let chatLockTitle = "Đang tải danh sách tài khoản…";
    let lastDistro = "";
    let lastManaged = [];
    let lastLegacy = null;
    let applyOpenButtons = null;
    const syncOpenButtons = () => applyOpenButtons?.(chatState === "ready", chatLockTitle);
    const syncSelection = () => {
      if (chatState === "ready" && chatSelect && lastDistro && chatSelect.value !== MISSING_ACCOUNT_VALUE) {
        saveSelectedSeatAccount("connections", lastDistro, prov, chatSelect.value);
      }
    };
    const setChatAccounts = (managedList, legacyRec, { loading = false, loaded = false, distro = "" } = {}) => {
      if (loading) {
        chatSelect = null;
        resolvedAccountId = null;
        chatState = "loading";
        const hasSaved = distro && selectedSeatAccounts.has(seatAccountKey("connections", distro, prov));
        chatLockTitle = hasSaved ? "Đang xác minh lại tài khoản đã chọn…" : "Đang tải danh sách tài khoản…";
        pickerSlot.hidden = false;
        pickerSlot.replaceChildren(el("div", { className: "note", textContent: chatLockTitle }));
        syncOpenButtons();
        return;
      }
      if (!loaded) {
        chatSelect = null;
        resolvedAccountId = null;
        chatState = "error";
        chatLockTitle = "Chưa tải được danh sách tài khoản.";
        pickerSlot.hidden = false;
        pickerSlot.replaceChildren(el("div", {
          className: "warn seat-account-warn",
          textContent: "Chưa xác định được danh sách tài khoản. Bấm \"Đọc lại\" trước khi mở chat.",
        }));
        syncOpenButtons();
        return;
      }
      lastDistro = distro;
      lastManaged = managedList;
      lastLegacy = legacyRec;
      const res = resolveSeatAccount("connections", distro, prov, managedList, legacyRec);
      resolvedAccountId = res.accountId;
      chatState = res.status;
      if (res.status === "missing") {
        chatLockTitle = "Tài khoản đã chọn không còn, hãy chọn lại.";
        chatSelect = el("select", { className: "seat-account-select", title: "Tài khoản mở chat" },
          ...res.options.map((o) => el("option", { value: o.value, textContent: o.text })));
        chatSelect.value = MISSING_ACCOUNT_VALUE;
        chatSelect.onchange = () => {
          if (!chatSelect || chatSelect.value === MISSING_ACCOUNT_VALUE) return;
          saveSelectedSeatAccount("connections", lastDistro, prov, chatSelect.value);
          setChatAccounts(lastManaged, lastLegacy, { loading: false, loaded: true, distro: lastDistro });
        };
        pickerSlot.hidden = false;
        pickerSlot.replaceChildren(
          el("div", {
            className: "warn seat-account-warn",
            textContent: "Tài khoản đã chọn không còn. Hãy chọn lại tài khoản trước khi mở chat.",
          }),
          el("label", { className: "note" }, "Tài khoản: ", chatSelect),
        );
        syncOpenButtons();
        return;
      }
      chatLockTitle = "";
      if (!res.showPicker) {
        chatSelect = null;
        pickerSlot.hidden = true;
        pickerSlot.replaceChildren();
        syncOpenButtons();
        return;
      }
      chatSelect = el("select", { className: "seat-account-select", title: "Tài khoản mở chat" },
        ...res.options.map((o) => el("option", { value: o.value, textContent: o.text })));
      chatSelect.value = res.selectedValue;
      chatSelect.onchange = () => {
        if (!chatSelect || chatSelect.value === MISSING_ACCOUNT_VALUE) return;
        saveSelectedSeatAccount("connections", lastDistro, prov, chatSelect.value);
        resolvedAccountId = chatSelect.value || null;
      };
      pickerSlot.hidden = false;
      pickerSlot.replaceChildren(el("label", { className: "note" }, "Tài khoản: ", chatSelect));
      syncOpenButtons();
    };
    const canOpen = () => tbl.isConnected && chatState === "ready" && lastDistro === sel.value
      && (!chatSelect || chatSelect.value !== MISSING_ACCOUNT_VALUE);
    const getAccountId = () => {
      if (!canOpen()) return null;
      if (chatSelect) {
        saveSelectedSeatAccount("connections", lastDistro, prov, chatSelect.value);
        return chatSelect.value || null;
      }
      return resolvedAccountId;
    };
    const addBtn = el("button", { type: "button", className: "small add-account-btn", textContent: "Thêm tài khoản" });
    addBtn.onclick = () => run(async () => {
      const label = prompt(`Tên gợi nhớ cho tài khoản ${PROVIDER_VI[prov]} mới (ví dụ: Cá nhân 2):`);
      if (!label || !label.trim()) return;
      await api("POST", "/api/accounts", { distro: sel.value, provider: prov, label: label.trim() });
      await refreshAccountsNow?.();
      if (shell) void refreshLimits({ open: true });
    });
    const tr = el("tr", { className: `wsl-${prov}`, tabIndex: -1 },
      el("td", {}, el("b", { textContent: PROVIDER_VI[prov] }), el("div", { className: "group-add" }, addBtn)),
      el("td", {}, statusSlot, actionsSlot, managedSlot, other),
      chatCell(prov, chatByProv[prov], sel, {
        siblings: acpByProv[prov] ? [acpByProv[prov]] : [],
        acpProfile: acpByProv[prov] ?? null,
        getAccountId,
        canOpen,
        pickerSlot,
        registerOpenButtons: (fn) => { applyOpenButtons = fn; syncOpenButtons(); },
      }));
    tr.dataset.provider = prov;
    tr.dataset.accountOrigin = "legacy";
    accountRows.set(prov, { p, tr, mode, statusSlot, actionsSlot, managedSlot, setChatAccounts, syncSelection });
    tbl.append(tr);
    paintAccountRow(prov, null);
  }
  let tableSeq = 0;
  let pendingSeq = 0;
  let pendingDistro = "";
  let pendingLogins = [];
  const loginNotice = el("p", { className: "info-box login-notice", hidden: true });
  loginNotice.setAttribute("role", "status");
  const pendingBox = el("div", { className: "panel login pending-logins", hidden: true });
  const paintLoginNotice = (msg = "") => {
    if (!tbl.isConnected) return;
    loginNotice.textContent = msg;
    loginNotice.hidden = !msg;
  };
  const runningSeatRefs = [];
  const refreshRunningSeatLabels = () => {
    for (const item of runningSeatRefs) item.span.textContent = ` · ${seatAccountPhrase(item.session)}`;
    pty?.updateHead?.();
    acp?.updateHead?.();
  };
  const clearAccountRows = () => {
    for (const row of accountRows.values()) row.syncSelection();
    for (const prov of accountRows.keys()) paintAccountRow(prov, null);
  };
  const clearPendingLogins = () => {
    pendingDistro = "";
    pendingLogins = [];
    pendingBox.hidden = true;
    pendingBox.replaceChildren();
  };
  const paintPendingLogins = () => {
    if (!tbl.isConnected) return;
    const renderedDistro = pendingDistro;
    if (!renderedDistro || renderedDistro !== sel.value) {
      pendingBox.hidden = true;
      pendingBox.replaceChildren();
      return;
    }
    const activeSid = openLoginSid();
    const visible = pendingLogins.filter((v) => v.id !== activeSid);
    pendingBox.hidden = !visible.length;
    if (!visible.length) { pendingBox.replaceChildren(); return; }
    const sameDistroSelected = () => tbl.isConnected && renderedDistro === sel.value;
    pendingBox.replaceChildren(
      el("h3", { textContent: "Lượt đăng nhập đang chờ" }),
      ...visible.map((v) => {
        const cont = el("button", { type: "button", className: "primary", textContent: "Tiếp tục" });
        const cancel = el("button", { type: "button", className: "danger", textContent: "Hủy" });
        cont.dataset.distro = renderedDistro;
        cancel.dataset.distro = renderedDistro;
        cont.onclick = () => run(async () => {
          if (!sameDistroSelected()) return;
          cont.disabled = true; cancel.disabled = true;
          try {
            const fresh = await api("GET", `/api/login/${encodeURIComponent(v.id)}`);
            if (!sameDistroSelected()) return;
            attachLogin(fresh);
          } finally {
            cont.disabled = false; cancel.disabled = false;
          }
        });
        cancel.onclick = () => run(async () => {
          if (!sameDistroSelected()) return;
          cont.disabled = true; cancel.disabled = true;
          try {
            await api("POST", `/api/login/${encodeURIComponent(v.id)}/cancel`, {});
          } finally {
            cont.disabled = false; cancel.disabled = false;
          }
          const panel = $("#login-panel");
          if (panel?.isConnected && panel.dataset.sid === v.id) { stopLoginPoll(); panel.remove(); }
          await Promise.all([refreshPendingLoginsNow?.({ reload: true }), refreshAccountsNow?.()]);
        });
        const label = `${loginTarget(v)} · ${v.mode === "browser" ? "qua trình duyệt" : "bằng mã thiết bị"} · ${LOGIN_TEXT[v.status] ?? v.status}`;
        return el("div", { className: "pending-login-row" },
          el("span", { className: "grow", textContent: label }),
          el("span", { className: "account-actions" }, cont, cancel));
      }),
    );
  };
  const loadPendingLogins = async () => {
    if (!tbl.isConnected) return;
    const seq = ++pendingSeq;
    const targetDistro = sel.value;
    if (pendingDistro && pendingDistro !== targetDistro) clearPendingLogins();
    try {
      const r = await api("GET", `/api/logins?distro=${encodeURIComponent(targetDistro)}`);
      if (seq !== pendingSeq || !tbl.isConnected || targetDistro !== sel.value) return;
      pendingDistro = targetDistro;
      pendingLogins = Array.isArray(r?.logins) ? r.logins : [];
      paintPendingLogins();
    } catch {
      if (seq !== pendingSeq || !tbl.isConnected || targetDistro !== sel.value) return;
      clearPendingLogins();
    }
  };
  const loadAccounts = async ({ manual = false } = {}) => {
    if (!tbl.isConnected) return;
    const seq = ++tableSeq;
    const targetDistro = sel.value;
    reloadAccountsBtn.disabled = true;
    reloadAccountsBtn.textContent = "Đang đọc…";
    clearAccountRows();
    try {
      const [statusOut, regOut] = await Promise.allSettled([
        api("GET", `/api/wsl/distros/${encodeURIComponent(targetDistro)}/accounts`),
        api("GET", `/api/accounts?distro=${encodeURIComponent(targetDistro)}`),
      ]);
      if (seq !== tableSeq || !tbl.isConnected || targetDistro !== sel.value) return;
      const r = statusOut.status === "fulfilled" ? statusOut.value : null;
      const statusErr = statusOut.status === "rejected" ? statusOut.reason : null;
      const regOk = regOut.status === "fulfilled" && Array.isArray(regOut.value?.accounts);
      const regErr = regOut.status === "rejected" ? regOut.reason : null;
      let stored = regOk ? regOut.value.accounts : [];
      let revokedList = regOk && Array.isArray(regOut.value?.legacy_revoked) ? regOut.value.legacy_revoked : [];
      if (regOk) {
        const toCheck = manual ? stored : stored.filter((a) => a.origin === "legacy_seat" && a.auth_state === "unverified");
        if (toCheck.length) {
          await Promise.all(toCheck.map((a) => api("POST", `/api/accounts/${encodeURIComponent(a.account_id)}/status`, {}).catch(() => null)));
          if (seq !== tableSeq || !tbl.isConnected || targetDistro !== sel.value) return;
          const fresh = await api("GET", `/api/accounts?distro=${encodeURIComponent(targetDistro)}`).catch(() => null);
          if (Array.isArray(fresh?.accounts)) {
            stored = fresh.accounts;
            revokedList = Array.isArray(fresh.legacy_revoked) ? fresh.legacy_revoked : [];
          }
        }
        rememberAccounts(stored);
      }
      const revokedProvs = new Set(revokedList.map((x) => x.provider));
      const byProvider = new Map((r?.accounts ?? []).map((a) => [a.provider, a]));
      for (const prov of accountRows.keys()) {
        const managed = regOk ? stored.filter((a) => a.origin === "ao_managed" && a.provider === prov) : [];
        const leg = regOk ? (stored.find((a) => a.origin === "legacy_seat" && a.provider === prov) ?? null) : null;
        const info = byProvider.get(prov) ?? { state: "unknown", account: null, plan: null };
        const isLegacyRevoked = Boolean(info.legacy_revoked || revokedProvs.has(prov));
        paintAccountRow(prov, info, targetDistro, managed, leg, regOk, isLegacyRevoked);
      }
      refreshRunningSeatLabels();
      if (manual && (statusErr || regErr)) showError(friendlyError(statusErr ?? regErr));
    } catch (e) {
      if (seq !== tableSeq || !tbl.isConnected || targetDistro !== sel.value) return;
      for (const prov of accountRows.keys()) paintAccountRow(prov, { state: "unknown", account: null, plan: null }, targetDistro, [], null, false);
      if (manual) showError(friendlyError(e));
    } finally {
      if (seq === tableSeq && tbl.isConnected) {
        reloadAccountsBtn.disabled = false;
        reloadAccountsBtn.textContent = "Đọc lại";
      }
    }
  };
  reloadAccountsBtn.onclick = () => { showError(""); void loadAccounts({ manual: true }); void loadPendingLogins(); };
  sel.addEventListener("change", () => {
    selectedWslDistro = sel.value;
    paintLoginNotice("");
    clearAccountRows();
    clearPendingLogins();
    void loadAccounts();
    void loadPendingLogins();
  });
  refreshAccountsNow = (opts) => loadAccounts(opts);
  refreshPendingLoginsNow = ({ reload = true } = {}) => (reload ? loadPendingLogins() : paintPendingLogins());
  showLoginNoticeNow = paintLoginNotice;
  box.append(loginNotice, pendingBox, tbl, el("p", { className: "note", textContent: "Đăng nhập một lần cho mỗi tài khoản. Sau đó bấm \"Mở chat\", hoặc sang mục Ghế chat trực tiếp để đổi qua lại giữa các AI." }));
  const accountsLoaded = loadAccounts();
  void loadPendingLogins();
  if (sessions.length) {
    const ul = el("ul", { className: "running-seats" });
    for (const x of sessions) {
      const p = profiles.find((q) => q.profile_id === x.profile_id) ?? { profile_id: x.profile_id, provider: "" };
      const pend = x.status === "cleanup_pending";
      const reopen = el("button", { type: "button", textContent: "Mở lại" });
      reopen.onclick = () => run(() => (x.kind === "acp"
        ? startAcp(p, x.distro, x.id, x.account_id ?? null)
        : startPty(p, x.distro, x.id, x.account_id ?? null)));
      const stop = el("button", { type: "button", className: pend ? "primary" : "", textContent: pend ? "Dọn lại" : "Dừng" });
      if (pend) stop.dataset.cleanup = `${x.kind}:${x.id}`; // dải báo tìm đúng ghế theo mã này
      stop.onclick = () => run(async () => {
        const shown = (x.kind === "acp" ? acp : pty);
        const r = await api("POST", `/api/${x.kind}/${x.id}/stop`, {});
        if (r.status === "cleanup_pending") showError(`Ghế ${seatName(r.profile_id, profiles)} đã dừng nhưng app chưa xác nhận dọn sạch trong máy công ty. Bấm "Dọn lại".`);
        else if (shown?.id === x.id) { shown.live = false; shown.pending = false; (x.kind === "acp" ? closeAcp : closePty)(); }
        await renderConnections();
      });
      const acctSpan = el("span", { className: "running-seat-account", textContent: ` · ${seatAccountPhrase(x)}` });
      runningSeatRefs.push({ span: acctSpan, session: x });
      ul.append(el("li", {}, el("span", { className: "grow" },
        el("b", { textContent: seatName(x.profile_id, profiles) }),
        ` · ${KIND_VI[x.kind === "acp" ? "acp" : "pty_cli"]}`,
        acctSpan,
        ` · ${x.distro} `),
        el("span", { className: `chip ${pend ? "bad" : "ok"}`, textContent: SEAT_STATUS_VI[x.status] ?? x.status }), ...(pend ? [] : [reopen]), stop));
    }
    box.append(el("h4", { textContent: "Ghế đang chạy" }), ul);
  }
  box.append(createDistroBox(distros.some((d) => !d.identity_complete), distros));
  return accountsLoaded;
}

// D-104: tạo / gỡ máy công ty bằng nút, không cần terminal.
// V1.2-D: phiên bản CLI trong máy công ty. Xem bản đang cài / đã nhận / đã thử; cập nhật chỉ khi Owner bấm và gõ đúng tên máy.
const CLI_VI = { claude: "Claude", codex: "Codex", agy: "Antigravity" };
function cliBox(sel) {
  const det = el("details", { className: "more cli-versions" }, el("summary", { textContent: "Phiên bản Claude / Codex / Antigravity trong máy" }));
  const tbl = el("table", { className: "wsl-table" });
  const prog = el("ul", { className: "create-progress" });
  const check = el("button", { type: "button", textContent: "Kiểm phiên bản" });
  const upd = el("button", { type: "button", textContent: "Cập nhật lên bản mới nhất" });
  const load = () => run(async () => {
    tbl.replaceChildren(el("tr", {}, el("td", { className: "note", textContent: "Đang kiểm…" })));
    let r;
    try { r = await api("GET", `/api/wsl/distros/${encodeURIComponent(sel.value)}/clis`); }
    catch (e) { tbl.replaceChildren(el("tr", {}, el("td", { className: "warn", textContent: "Chưa kiểm được phiên bản." }))); throw e; }
    tbl.replaceChildren(el("tr", {}, ...["Chương trình", "Đang cài", "Bạn đã nhận", "Bản đã thử", "Ghi chú"].map((h) => el("th", { textContent: h }))),
      ...r.clis.map((c) => el("tr", {}, el("td", { textContent: CLI_VI[c.bin] ?? c.bin }), el("td", { textContent: c.installed ?? "không thấy" }), el("td", { textContent: c.accepted ?? "chưa ghi" }), el("td", { textContent: c.pinned }),
        el("td", { className: c.drift || !c.installed ? "warn" : "", textContent: !c.installed ? "Không chạy được --version" : c.drift ? "Đã đổi mà không qua nút Cập nhật: báo Claude kiểm" : c.pinned_match ? "Đúng bản đã thử" : c.accepted ? "Khác bản đã thử (bạn đã nhận)" : "Khác bản đã thử, chưa ghi bản bạn đã nhận (máy tạo trước V1.2)" }))));
  });
  check.onclick = load;
  upd.onclick = () => run(async () => {
    const typed = prompt(`Cập nhật Claude, Codex, Antigravity trong máy ${sel.value} lên bản mới nhất (trình cài chính thức, cần mạng, vài phút)?\n\nBản mới chưa được thử trong dự án; app ghi lại bản cũ và bản mới. Ghế đang chạy phải dừng trước.\n\nGõ đúng tên máy để xác nhận:`);
    if (typed === null) return;
    upd.disabled = true;
    let problem = "";
    try {
      const { job } = await api("POST", `/api/wsl/distros/${encodeURIComponent(sel.value)}/clis/update`, { confirm: typed.trim() });
      for (;;) {
        const j = await api("GET", `/api/wsl/jobs/${job}`);
        prog.replaceChildren(...j.steps.map((s, i) => el("li", { textContent: `${STEP_VI[s.step] ?? s.step} ${i < j.steps.length - 1 || j.status !== "running" ? "✓" : "…"}` })));
        if (j.status === "running") { await new Promise((r) => setTimeout(r, 2000)); continue; }
        if (j.status === "done") alert(`Đã cập nhật: ${j.result.clis.map((c) => `${CLI_VI[c.bin] ?? c.bin} ${c.installed}`).join(", ")}. Kiểm máy đạt.${warningText(j.result)}`);
        else if (j.status === "failed_check") {
          const chk = formatDistroChecks(j.result?.checks, { heading: "Đã cập nhật nhưng kiểm máy chưa đạt", actionLabel: "Cập nhật cấu hình máy" });
          const warn = warningText(j.result);
          problem = chk ? { text: chk.text + warn, technical: chk.technical } : `Đã cập nhật nhưng kiểm máy chưa đạt.${warn}`;
        }
        else problem = `Cập nhật lỗi: ${j.error}`;
        break;
      }
    } finally { upd.disabled = false; }
    // load() xóa ô lỗi khi bắt đầu, nên báo kết quả sau khi nó xong.
    await load();
    if (problem) showError(problem);
  });
  det.addEventListener("toggle", () => { if (det.open) load(); });
  det.append(el("p", { className: "note", textContent: "App không tự cập nhật các chương trình AI. \"Bản đã thử\" là bản dự án đã kiểm; \"Bạn đã nhận\" là bản lúc tạo máy hoặc lần bạn bấm cập nhật gần nhất." }),
    el("p", {}, check, " ", upd), tbl, prog);
  return det;
}
const STEP_VI = {
  "Cai ban moi nhat bang trinh cai chinh thuc": "Cài bản mới nhất (trình cài chính thức, vài phút)",
  "Kiem lai may sau khi cap nhat": "Kiểm lại máy",
  "Kiem SHA-256 file Ubuntu": "Kiểm file Ubuntu (SHA-256)",
  "Tao may (wsl --import)": "Tạo máy",
  "Ap cau hinh an toan (wsl.conf, user ghe, managed settings)": "Áp cấu hình an toàn",
  "Cai goi he thong (bubblewrap, socat, curl)": "Cài gói hệ thống",
  "Cai Claude, Codex, Antigravity (trinh cai chinh thuc)": "Cài Claude, Codex, Antigravity (vài phút)",
  "Cai CLI dung chung (/opt/ao-cli)": "Cài CLI dùng chung (/opt/ao-cli)",
  "Cap nhat CLI dung chung (/opt/ao-cli)": "Cập nhật CLI dùng chung (/opt/ao-cli)",
  "Khoi dong lai may va kiem an toan": "Khởi động lại máy và kiểm an toàn",
};
function slugName(company) {
  const s = company.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/gi, "d").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24);
  return `orch-${s || "cty"}`;
}
function createDistroBox(open, distros = []) {
  const det = el("details", { className: "create-distro", open });
  det.append(el("summary", { textContent: distros.length ? "Thêm hoặc gỡ máy công ty" : "Tạo máy công ty" }));
  const body = el("div", {}); det.append(body);
  det.addEventListener("toggle", () => { if (det.open && !body.childElementCount) fillCreate(body, distros).catch((e) => showError(friendlyErrorDetail(e))); });
  if (open) fillCreate(body, distros).catch((e) => showError(friendlyErrorDetail(e)));
  return det;
}
async function fillCreate(body, distros) {
  const st = await api("GET", "/api/wsl/setup");
  body.replaceChildren();
  const ol = el("ol", { className: "create-steps" });
  // Bước 1: WSL
  if (!st.wsl_installed) {
    ol.append(el("li", {}, el("b", { className: "warn wsl-not-enabled", textContent: "Máy này chưa bật WSL. " }), el("b", { textContent: "Cài WSL (một lần, cần quyền quản trị – bạn tự làm): " }),
      "bấm Start, gõ ", el("code", { textContent: "PowerShell" }), ", bấm chuột phải → ", el("b", { textContent: "Run as administrator" }),
      ", gõ ", el("code", { textContent: "wsl --install --no-distribution" }), ", Enter, chờ xong rồi khởi động lại máy. Sau đó mở lại trang này."));
    body.append(ol); manageDistros(body, distros); return;
  }
  ol.append(el("li", { textContent: st.wsl_state === "no_distros" ? "WSL: đã bật ✓ (chưa có máy công ty nào)" : "WSL: đã có ✓" }));
  // Bước 2: file Ubuntu
  if (!st.image.found) {
    const a = el("a", { href: st.image.url, target: "_blank", rel: "noopener noreferrer", textContent: st.image.file });
    const again = el("button", { type: "button", textContent: "Tôi đã tải xong, kiểm lại" });
    again.onclick = () => run(() => fillCreate(body, distros));
    ol.append(el("li", {}, el("b", { textContent: "Tải file Ubuntu chính thức: " }), "bấm ", a, " (khoảng 400 MB, trình duyệt lưu vào thư mục Downloads). Không đổi tên file. ", again));
    body.append(ol); manageDistros(body, distros); return;
  }
  ol.append(el("li", { textContent: `File Ubuntu: đã thấy trong ${st.image.where} ✓ (app kiểm SHA-256 trước khi tạo)` }));
  // Bước 3: tên công ty
  const company = el("input", { type: "text", maxLength: 60, placeholder: "Ví dụ: Công ty A" });
  const name = el("input", { type: "text", maxLength: 40, value: "orch-" });
  company.oninput = () => { name.value = slugName(company.value); };
  const go = el("button", { type: "button", className: "primary", textContent: "Tạo máy công ty" });
  const prog = el("ul", { className: "create-progress" });
  go.onclick = () => run(async () => {
    if (!company.value.trim()) throw new Error("Bạn nhập tên công ty trước.");
    if (!confirm(`Tạo máy công ty "${company.value.trim()}" (${name.value})?\n\nMất khoảng 5–15 phút, cần mạng để cài Claude, Codex, Antigravity. Không đóng trang trong lúc tạo.`)) return;
    go.disabled = true;
    const { job } = await api("POST", "/api/wsl/distros", { company: company.value.trim(), name: name.value.trim() });
    for (;;) {
      const j = await api("GET", `/api/wsl/jobs/${job}`);
      prog.replaceChildren(...j.steps.map((s, i) => el("li", { textContent: `${STEP_VI[s.step] ?? s.step} ${i < j.steps.length - 1 || j.status !== "running" ? "✓" : "…"}` })));
      if (j.status === "running") { await new Promise((r) => setTimeout(r, 2000)); continue; }
      go.disabled = false;
      if (j.status === "done") {
        const lech = (j.result?.clis ?? []).filter((c) => !c.pinned_match).map((c) => `${c.bin} ${c.installed} (bản đã thử: ${c.pinned})`);
        alert(`Đã tạo máy công ty ${j.name}: kiểm an toàn đạt.${lech.length ? `\n\nLưu ý: trình cài chính thức chỉ có bản mới nhất, khác bản đã thử: ${lech.join("; ")}.` : ""}${warningText(j.result)}`);
        await renderConnections();
      }
      else if (j.status === "failed_check") showError(formatDistroChecks(j.result?.checks, { heading: `Đã tạo ${j.name} nhưng kiểm an toàn chưa đạt`, actionLabel: "Cập nhật cấu hình máy" }) ?? `Đã tạo ${j.name} nhưng kiểm an toàn chưa đạt.`);
      else showError(`Tạo máy công ty lỗi: ${j.error}`);
      return;
    }
  });
  ol.append(el("li", {}, el("label", {}, "Tên công ty: ", company), " ", el("label", {}, "Mã máy: ", name), " ", go, prog));
  body.append(ol);
  manageDistros(body, distros);
}
// Gỡ / nhận quản lý máy công ty: luôn hiện khi đã có máy, kể cả khi bước tạo máy mới còn thiếu (chưa có WSL hay file Ubuntu).
function manageDistros(body, distros) {
  // Gỡ máy công ty (xóa vĩnh viễn máy đó: đăng nhập và file trong máy).
  if (distros.length) {
    const sel = el("select", {}, ...distros.map((d) => el("option", { value: d.name, textContent: `${d.company || d.name} (${d.name})` })));
    const rm = el("button", { type: "button", className: "danger", textContent: "Gỡ máy này" });
    rm.onclick = () => run(async () => {
      const typed = prompt(`Gỡ máy ${sel.value} sẽ XÓA VĨNH VIỄN mọi đăng nhập và file trong máy đó. Không hoàn tác được.\n\nGõ đúng tên máy để xác nhận:`);
      if (typed === null) return;
      await api("DELETE", `/api/wsl/distros/${encodeURIComponent(sel.value)}?confirm=${encodeURIComponent(typed.trim())}`);
      alert(`Đã gỡ máy ${sel.value}.`); await renderConnections();
    });
    body.append(el("p", { className: "note" }, "Gỡ máy công ty: ", sel, " ", rm));
    // Máy tạo trước V1.2 chưa có mã (GUID): Owner bấm nhận quản lý, gõ đúng tên; app kiểm dấu hiệu máy do app tạo rồi mới ghi.
    // V1.3: cả máy có định danh dở dang (tạo hoặc nhận quản lý bị gián đoạn) cũng hiện nút để hoàn tất.
    for (const d of distros.filter((x) => !x.identity_complete)) {
      const ad = el("button", { type: "button", textContent: "Nhận quản lý máy này" });
      ad.onclick = () => run(async () => {
        const typed = prompt(`${d.wsl_guid ? `Định danh máy ${d.name} chưa hoàn tất (lần tạo hoặc nhận quản lý trước bị gián đoạn)` : `App chưa có mã (GUID) của máy ${d.name}`}. App sẽ kiểm: đúng thư mục app tạo, ổ đĩa và hệ thống tệp trong máy sinh ra đúng lúc tạo, kiểm máy đạt; đạt thì ghi mã và một dấu định danh trong máy để sau này gỡ được qua app. Không xóa gì.\n\nGõ đúng tên máy để xác nhận:`);
        if (typed === null) return;
        const ad = await api("POST", `/api/wsl/distros/${encodeURIComponent(d.name)}/adopt`, { confirm: typed.trim() });
        alert(ad.configured === false ? `Đã hoàn tất định danh máy ${d.name}, nhưng máy chưa cài xong (lần tạo bị gián đoạn) nên chưa dùng được. Gỡ máy này rồi tạo lại.` : `Đã nhận quản lý máy ${d.name}.`); await renderConnections();
      });
      body.append(el("p", { className: "note legacy-distro" }, `Máy ${d.company || d.name} (${d.name}): ${d.wsl_guid ? "định danh máy chưa hoàn tất" : "app chưa có mã máy (GUID)"} nên chưa gỡ được qua app. `, ad));
    }
  }
}

const NAME_VI = { "claude-code": "Claude Code (ứng dụng gốc)", codex: "Codex (ứng dụng gốc)", gemini: "Gemini / Antigravity (ứng dụng gốc)", "local-model": "Model trên máy (Ollama hoặc tương thích OpenAI)", "claude-wsl": "Claude (chat trong máy công ty)", "codex-wsl": "ChatGPT Codex (chat trong máy công ty)", "gemini-wsl": "Gemini (chat trong máy công ty)", "gemini-acp": "Gemini khung chữ (chat trong máy công ty)" };
// Dữ liệu tạo trước bản này có tên không dấu: hiện tên có dấu nếu tên vẫn là tên mẫu (Owner đổi tên thì giữ tên Owner).
const nameVi = (p) => (/\((app goc|chat trong may cong ty)\)$|^Model cuc bo/.test(p.display_name ?? "") && NAME_VI[p.profile_id]) || p.display_name || p.profile_id;
const seatName = (id, profiles = lastProfiles) => { const p = profiles.find((q) => q.profile_id === id); return p ? `${PROVIDER_VI[p.provider] ?? p.display_name}` : id; };
let lastProfiles = [];

// Ghế đã dừng nhưng app chưa xác nhận dọn sạch trong máy công ty: giữ khung, nút thành "Dọn lại".
function pendingSeat(st, btn, r) {
  st.pending = true; btn.textContent = "Dọn lại";
  showError(`Ghế ${seatName(r.profile_id)} đã dừng nhưng app chưa xác nhận dọn sạch trong máy công ty. Bấm "Dọn lại".`);
  renderConnections().catch(() => {});
}
const SEAT_STATUS_VI = { running: "đang chạy", starting: "đang mở", idle: "sẵn sàng", busy: "đang trả lời", stopping: "đang dừng", cleaning: "đang dọn", cleanup_pending: "chưa dọn xong", stopped: "đã dừng", exited: "đã thoát", failed: "lỗi" };

// A21-e: thẻ "Ghế rà bằng API" từng hãng với 7 bước đánh số; khóa chỉ nhập kiểu password, xóa trắng ngay sau gửi, không hiện lại.
export const API_CARD_META = {
  openai: {
    name: "OpenAI API", url: "https://platform.openai.com/api-keys",
    perms: "Tạo một Project riêng cho AO, rồi tạo khóa kiểu Restricted: List models chọn Read, Responses (trong Model capabilities) chọn Write, mọi mục khác để None.",
    orgLabel: "Mã tổ chức OpenAI (Organization ID, dạng org-... hoặc tên ngắn hãng trả về)", orgPlaceholder: "org-... hoặc tên ngắn",
  },
  anthropic: {
    name: "Claude API", url: "https://console.anthropic.com/settings/keys",
    perms: "Tạo không gian làm việc riêng cho AO, tạo khóa chỉ dùng để gọi AI đọc và trả lời; không dùng khóa quản trị.",
    orgLabel: "Mã không gian làm việc (Workspace ID)", orgPlaceholder: "wrkspc_...",
  },
};
const OBSERVED_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const validObservedId = (v) => (typeof v === "string" && OBSERVED_ID_RE.test(v) ? v : null);
// OpenAI tính tiền theo tổ chức (chỉ dùng observed_org); Anthropic: nếu observed_workspace khác rỗng thì chỉ dùng nó, chỉ rơi về observed_org khi vắng/null/rỗng.
export function pickObservedId(provider, result) {
  if (!result || typeof result !== "object") return null;
  if (provider === "openai") return validObservedId(result.observed_org);
  if (provider === "anthropic") {
    const ws = result.observed_workspace;
    if (ws != null && ws !== "") return validObservedId(ws);
    return validObservedId(result.observed_org);
  }
  return null;
}
const fmtUsd = (n) => `${Number(n || 0).toFixed(2)} US$`;
const apiVerifyNote = new Map();
const apiObservedOrg = new Map();
// Mức cao nhất sổ chi nhận; credit của kỳ vẫn là trần cuối.
const API_NO_CAP = Object.freeze({ turn_cap_usd: 10_000, daily_cap_usd: 100_000 });

let apiReviewSeq = 0;

export async function renderApiReview() {
  const box = $("#api-review-panel");
  if (!box) return;
  const seq = ++apiReviewSeq;
  const st = await api("GET", "/api/api-review/status").catch(() => null);
  if (seq !== apiReviewSeq) return;
  dashboard?.setApiReviewStatus?.(st);
  if (!st || !st.providers) { box.hidden = true; box.replaceChildren(); return; }
  box.hidden = false;
  const grid = el("div", { className: "api-cards" });
  const topNodes = [
    el("h2", { textContent: "Ghế rà bằng API" }),
    el("p", {
      className: "note",
      textContent: "Chỉ dùng hạn mức kèm gói để rà soát (chỉ đọc, tắt mặc định). Bật cho từng dự án ở màn Agent và vai trò.",
    }),
  ];
  if (!st.supported) {
    topNodes.push(el("div", {
      className: "warn-box",
      textContent: "Chưa lưu được khóa trên hệ điều hành này: AO chỉ bảo vệ khóa bằng cơ chế khóa sẵn của Windows.",
    }));
  }
  // Chỉ nêu đúng hãng còn khóa: một hãng chưa kiểm giá không chặn hãng kia.
  const API_PROVS = ["openai", "anthropic"];
  const lockedProvs = API_PROVS.filter((prov) => st.pricing?.chua_kiem
    || st.providers[prov]?.pricing?.chua_kiem || st.providers[prov]?.pricing?.provider_chua_kiem);
  if (lockedProvs.length) {
    topNodes.push(el("div", {
      className: "warn-box",
      textContent: `Chưa bật được ${lockedProvs.length === API_PROVS.length ? "ghế rà bằng API" : lockedProvs.map((prov) => API_CARD_META[prov].name).join(", ")}`
        + " vì bảng giá đang chưa kiểm giá, nên AO chưa tính được trần chi phí để giữ trong hạn mức của bạn.",
    }));
  }
  if (st.pricing && !st.pricing.ok && !st.pricing.chua_kiem) {
    topNodes.push(el("div", {
      className: "warn-box",
      textContent: `Chưa bật được ghế rà bằng API vì bảng giá ${st.pricing.expired ? "đã quá hạn " + dmy(st.pricing.valid_until) : "không hợp lệ"}.`,
    }));
  }
  const monthDefault = new Date().toISOString().slice(0, 7);
  for (const prov of ["openai", "anthropic"]) {
    const p = st.providers[prov];
    const meta = API_CARD_META[prov];
    if (!p || !meta) continue;
    const chuaKiem = Boolean(p.pricing?.chua_kiem || p.pricing?.provider_chua_kiem);
    const chipCls = p.kill_switch || p.exhausted ? "chip bad" : p.enabled && p.can_call ? "chip ok" : "chip warn";
    const chipTxt = p.kill_switch ? "Đã khóa (Tắt ngay)" : p.exhausted ? "Hết hạn mức" : p.enabled ? "Đang bật" : "Đang tắt";
    const policyOk = p.policy_verified === true;
    const stats = el("div", { className: "api-stats" },
      el("span", { textContent: `Đã chi: ${fmtUsd(p.spent_usd)}` }),
      el("span", { textContent: `Còn lại: ${fmtUsd(p.available_usd)}` }),
      el("span", { textContent: `Hết hạn: ${p.expires_at ? dmy(p.expires_at) : "chưa đặt"}` }),
      ...(p.reserved_usd > 0 ? [el("span", { className: "warn", textContent: `Đang giữ chỗ: ${fmtUsd(p.reserved_usd)}` })] : []),
      ...(p.unsettled_usd > 0 ? [el("span", { className: "warn", textContent: `Chờ đối soát: ${fmtUsd(p.unsettled_usd)}` })] : []),
      el("span", {
        className: chuaKiem || !p.pricing?.ok ? "warn" : "note",
        textContent: chuaKiem ? "Bảng giá: chưa kiểm giá" : st.pricing?.expired ? `Bảng giá: đã quá hạn ${dmy(st.pricing.valid_until)}` : p.pricing?.valid_until ? `Bảng giá tới: ${dmy(p.pricing.valid_until)}` : "Bảng giá: lỗi",
      }),
      el("span", {
        className: p.org_verify?.ok ? "note" : "warn",
        textContent: p.org_verify?.ok ? "Mã ví: đã khớp" : "Mã ví: chưa kiểm tra",
      }),
      el("span", {
        className: policyOk ? "note" : "warn",
        textContent: policyOk ? "Chính sách dữ liệu: đã xác nhận" : "Chính sách dữ liệu: chưa xác nhận",
      }),
      el("span", {
        className: p.billing_confirm?.ok ? "note" : "warn",
        textContent: p.billing_confirm?.ok ? `Chốt không trừ thẻ: đạt (còn ${p.billing_confirm.remaining_days} ngày)` : "Chốt không trừ thẻ: chưa xác nhận",
      }),
      el("span", {
        className: "note",
        textContent: p.key?.configured ? `Khóa: đã lưu (${p.key.key_fingerprint.slice(0, 12)}…)` : "Khóa: chưa lưu",
      }),
    );
    const killBtn = el("button", { type: "button", className: "small danger", textContent: "Tắt ngay" });
    killBtn.onclick = () => run(async () => {
      await api("POST", `/api/api-review/${prov}/kill-switch`, { reason: "owner_kill_switch" });
      await renderApiReview();
    });
    const rmKeyBtn = el("button", { type: "button", className: "small danger", textContent: "Xóa khóa", disabled: !p.key?.configured });
    rmKeyBtn.onclick = () => run(async () => {
      if (!confirm(`Xóa khóa ${meta.name} khỏi máy và tắt ghế API này?`)) return;
      apiVerifyNote.delete(prov);
      apiObservedOrg.delete(prov);
      await api("DELETE", `/api/api-review/${prov}/key`);
      await renderApiReview();
    });
    const instanceUnknown = confirmedInstance !== "staging" && confirmedInstance !== "production";
    // Bước 3: ô dán khóa kiểu password, xóa trắng ngay khi bấm gửi, không bao giờ hiện lại khóa.
    const keyInp = el("input", {
      type: "password", autocomplete: "off",
      disabled: instanceUnknown,
      placeholder: p.key?.configured ? "Dán khóa mới để thay (không hiện lại)" : "Dán khóa API vào đây",
    });
    const saveKeyBtn = el("button", { type: "button", className: "small", textContent: "Lưu khóa", disabled: !st.supported || instanceUnknown });
    const keyMsg = el("span", { className: "note", textContent: "" });
    saveKeyBtn.onclick = () => run(async () => {
      if (confirmedInstance !== "staging" && confirmedInstance !== "production") {
        keyInp.value = "";
        throw new Error(UNKNOWN_INSTANCE_KEY_WARNING);
      }
      const raw = keyInp.value.trim();
      keyInp.value = "";
      if (!raw) throw new Error("Hãy dán khóa trước khi bấm Lưu khóa.");
      apiVerifyNote.delete(prov);
      apiObservedOrg.delete(prov);
      await api("POST", `/api/api-review/${prov}/key`, { key: raw });
      keyMsg.textContent = "Đã lưu khóa (không hiện lại).";
      await renderApiReview();
    });
    // Bước 4 (C21-08): cấu hình ví (mã tổ chức/không gian làm việc, trần tháng, trần mỗi lượt, trần ngày) và chọn model TRƯỚC bước Kiểm khóa.
    const orgInp = el("input", { type: "text", value: p.org_or_workspace_id ?? "", placeholder: meta.orgPlaceholder });
    const periodInp = el("input", { type: "text", value: p.period_id ?? monthDefault, placeholder: monthDefault });
    const creditInp = el("input", {
      type: "number", step: "0.01", min: "0.01",
      value: p.credit_usd > 0 ? String(p.credit_usd) : "", placeholder: "100",
    });
    const expInp = el("input", { type: "date", value: p.expires_at ?? "" });
    const turnInp = el("input", { type: "number", step: "0.1", min: "0.01", value: String(p.turn_cap_usd || 1) });
    const dayInp = el("input", { type: "number", step: "0.5", min: "0.01", value: String(p.daily_cap_usd || 10) });
    // A29 B14: bỏ trần ngày và trần lượt; vẫn dừng khi hết credit của kỳ và sổ chi vẫn ghi đủ.
    const noCap = el("input", { type: "checkbox", checked: p.daily_cap_usd >= API_NO_CAP.daily_cap_usd });
    const paintCap = () => { turnInp.disabled = dayInp.disabled = noCap.checked; };
    noCap.onchange = () => {
      const phrase = "KHONG GIOI HAN";
      if (noCap.checked && prompt(`Bỏ trần thì một vòng lặp lỗi có thể tiêu hết ${p.credit_usd || "số"} US$ credit của ${meta.name} trong một đêm.\nGõ ${phrase} để xác nhận:`)?.trim().toUpperCase() !== phrase) {
        noCap.checked = false;
      }
      if (!noCap.checked && Number(dayInp.value) >= API_NO_CAP.daily_cap_usd) { turnInp.value = "1"; dayInp.value = "10"; }
      paintCap();
    };
    paintCap();
    const modelList = Array.isArray(p.pricing?.models) ? p.pricing.models : [];
    const curModel = p.selected_model || modelList[0] || "";
    const modelOpts = [...new Set([...modelList, ...(curModel ? [curModel] : [])])];
    const modelSel = el("select", { "aria-label": `Chọn model ${meta.name}` },
      ...(modelOpts.length
        ? modelOpts.map((m) => el("option", { value: m, textContent: m, selected: m === curModel }))
        : [el("option", { value: "", textContent: "Mặc định bảng giá" })]));
    modelSel.value = curModel;
    modelSel.onchange = () => run(async () => {
      await api("POST", `/api/api-review/${prov}/model`, { model: modelSel.value });
      await renderApiReview();
    });
    const readBudgetBody = () => ({
      org_or_workspace_id: orgInp.value.trim(), period_id: periodInp.value.trim(),
      credit_usd: Number(creditInp.value), expires_at: expInp.value,
      ...(noCap.checked ? API_NO_CAP : { turn_cap_usd: Number(turnInp.value) || 1, daily_cap_usd: Number(dayInp.value) || 10 }),
    });
    const saveBudBtn = el("button", { type: "button", className: "small", textContent: "Lưu ví" });
    saveBudBtn.onclick = () => run(async () => {
      await api("POST", `/api/api-review/${prov}/budget`, readBudgetBody());
      apiVerifyNote.delete(prov);
      apiObservedOrg.delete(prov);
      if (modelSel.value) await api("POST", `/api/api-review/${prov}/model`, { model: modelSel.value }).catch(() => {});
      await renderApiReview();
    });
    // D21-08: tách riêng nút Mở kỳ mới có xác nhận để sửa thông tin kỳ hiện hành không làm mất chi đã chốt.
    const newPeriodBtn = el("button", { type: "button", className: "small", textContent: "Mở kỳ mới" });
    newPeriodBtn.onclick = () => run(async () => {
      const b = readBudgetBody();
      const msg = `Mở kỳ credit mới "${b.period_id}" (hết hạn ${b.expires_at}) cho ${meta.name}?\n`
        + "Số đã chi sẽ tính lại từ 0 cho kỳ mới và cần xác nhận lại.";
      if (!confirm(msg)) return;
      await api("POST", `/api/api-review/${prov}/new-period`, b);
      apiVerifyNote.delete(prov);
      apiObservedOrg.delete(prov);
      if (modelSel.value) await api("POST", `/api/api-review/${prov}/model`, { model: modelSel.value }).catch(() => {});
      await renderApiReview();
    });
    // Bước 5 (C21-08): kiểm khóa đối chiếu mã tổ chức/không gian làm việc đã lưu ở bước 4 (0 dữ liệu dự án).
    const verifyMsg = el("span", { className: "note", textContent: apiVerifyNote.get(prov) ?? "" });
    const hasWalletOrg = Boolean(p.org_or_workspace_id);
    const verifyBtn = el("button", {
      type: "button", className: "small", textContent: "Kiểm khóa",
      disabled: !p.key?.configured || !hasWalletOrg,
    });
    verifyBtn.onclick = () => run(async () => {
      // Mã đang gõ chưa lưu thì chưa kiểm: kiểm lúc này sẽ lệch với ví và làm app tự tắt ghế.
      if (orgInp.value.trim() && orgInp.value.trim() !== (p.org_or_workspace_id ?? "")) {
        verifyMsg.textContent = "Bạn vừa sửa mã ở bước 4 nhưng chưa bấm Lưu ví. Hãy bấm Lưu ví rồi Kiểm khóa lại.";
        return;
      }
      verifyBtn.disabled = true; verifyMsg.textContent = "Đang kiểm…";
      try {
        const expected = orgInp.value.trim() || p.org_or_workspace_id || null;
        const r = await api("POST", `/api/api-review/${prov}/verify`, { expected_org_or_workspace_id: expected });
        // OpenAI tính tiền theo tổ chức: không bao giờ khuyên chép mã dự án (openai-project).
        const obs = pickObservedId(prov, r) ?? "";
        if (!r.ok && r.code === "API_ORG_MISMATCH" && obs) apiObservedOrg.set(prov, obs);
        else apiObservedOrg.delete(prov);
        const msg = r.ok
          ? `Khóa hợp lệ${obs ? " · " + obs : ""}.`
          : r.code === "API_ORG_MISMATCH" && obs
            ? `Hãng trả về mã “${obs}”, khác mã bạn đã lưu. Nếu đó đúng là tài khoản có credit của bạn: `
              + `chép mã này vào ô “${meta.orgLabel}” ở bước 4, bấm Lưu ví rồi Kiểm khóa lại. Nếu không phải: khóa này thuộc tài khoản khác, đừng dùng.`
          : friendlyError(new Error(r.code ? `${r.code}: ${r.message}` : r.message));
        apiVerifyNote.set(prov, msg);
        verifyMsg.textContent = msg;
        // Kiểm hỏng thì app đã tự tắt ghế: luôn vẽ lại để trạng thái trên thẻ đúng với thực tế.
        await renderApiReview();
      } finally { verifyBtn.disabled = !p.key?.configured || !hasWalletOrg; }
    });
    // Bước 6 (C21-01 + chốt không trừ thẻ): xác nhận chính sách lưu dữ liệu theo hãng và chốt không tự nạp tiền.
    const polChk = el("input", { type: "checkbox", name: "api-data-policy", checked: policyOk });
    polChk.onchange = () => run(async () => {
      await api("POST", `/api/api-review/${prov}/policy`, { verified: polChk.checked });
      await renderApiReview();
    });
    const policyWrap = el("label", { className: "api-chk" },
      polChk, " Tôi đã đọc và xác nhận chính sách lưu dữ liệu API của hãng này");
    const gWrap = el("div", { className: "api-guard-box" }, policyWrap);
    let readGuard;
    if (prov === "openai") {
      const c = el("input", { type: "checkbox", checked: Boolean(p.billing_confirm?.guard?.no_payment_method) });
      gWrap.append(el("label", { className: "api-chk" }, c, " Tổ chức này chưa gắn thẻ / phương thức thanh toán nào"));
      readGuard = () => ({ no_payment_method: c.checked });
    } else {
      const c1 = el("input", { type: "checkbox", checked: Boolean(p.billing_confirm?.guard?.no_card_attached) });
      const c2 = el("input", { type: "checkbox", checked: Boolean(p.billing_confirm?.guard?.auto_reload_off) });
      const c3 = el("input", { type: "checkbox", checked: Boolean(p.billing_confirm?.guard?.purchased_credit_zero) });
      gWrap.append(
        el("label", { className: "api-chk" }, c1, " Tài khoản không gắn thẻ"),
        el("div", { className: "note", textContent: "Hoặc đánh dấu cả hai mục dưới:" }),
        el("label", { className: "api-chk" }, c2, " Đã tắt tự nạp tiền"),
        el("label", { className: "api-chk" }, c3, " Số dư mua thêm = 0 US$"),
      );
      readGuard = () => ({ no_card_attached: c1.checked, auto_reload_off: c2.checked, purchased_credit_zero: c3.checked });
    }
    const confBtn = el("button", { type: "button", className: "small", textContent: "Xác nhận", disabled: !p.key?.configured || !p.configured });
    confBtn.onclick = () => run(async () => {
      await api("POST", `/api/api-review/${prov}/confirm-billing`, { guard: readGuard() });
      await renderApiReview();
    });
    // Bước 7: bật / tắt.
    const orgReady = p.org_verify ? Boolean(p.org_verify.ok) : true;
    const canToggleOn = !chuaKiem && st.supported && p.key?.configured && p.configured
      && orgReady && policyOk && p.billing_confirm?.ok && p.pricing?.ok;
    const toggleBtn = el("button", {
      type: "button", className: p.enabled ? "small" : "small primary",
      textContent: p.enabled ? "Tắt" : "Bật", disabled: !p.enabled && !canToggleOn,
    });
    toggleBtn.onclick = () => run(async () => {
      await api("POST", `/api/api-review/${prov}/enable`, { enabled: !p.enabled, clear_kill_switch: !p.enabled && p.kill_switch });
      await renderApiReview();
    });
    const suggestedOrg = validObservedId(apiObservedOrg.get(prov));
    let orgSuggest = null;
    if (suggestedOrg) {
      const useBtn = el("button", { type: "button", className: "small", textContent: "Dùng mã này" });
      useBtn.onclick = () => {
        orgInp.value = suggestedOrg;
        orgInp.focus?.();
      };
      orgSuggest = el("div", { className: "note" },
        el("span", { textContent: `Hãng báo mã: ${suggestedOrg}` }),
        " ",
        useBtn);
    }
    const instanceKeyWarnText = confirmedInstance === "staging"
      ? STAGING_KEY_WARNING
      : instanceUnknown ? UNKNOWN_INSTANCE_KEY_WARNING : "";
    const stagingKeyWarn = instanceKeyWarnText
      ? [el("p", { className: "staging-key-warn", role: "alert", textContent: instanceKeyWarnText })]
      : [];
    const steps = el("ol", { className: "api-steps" },
      el("li", {}, "Mở trang tạo khóa: ",
        el("a", { href: meta.url, target: "_blank", rel: "noopener noreferrer", textContent: meta.url.replace("https://", "") })),
      el("li", { textContent: meta.perms }),
      el("li", {}, "Dán khóa: ", ...stagingKeyWarn, el("div", { className: "toolbar" }, keyInp, saveKeyBtn), keyMsg),
      el("li", {}, "Nhập cấu hình ví, trần chi và chọn model rồi bấm Lưu ví:",
        el("div", { className: "api-form-grid" },
          el("div", {}, el("label", {}, meta.orgLabel, orgInp), ...(orgSuggest ? [orgSuggest] : [])),
          el("label", {}, "Model rà soát", modelSel),
          el("label", {}, "Mã kỳ (tháng)", periodInp),
          el("label", {}, "Trần tháng / hạn mức kỳ (US$)", creditInp),
          el("label", {}, "Ngày hết hạn kỳ", expInp),
          el("label", {}, "Trần mỗi lượt (US$)", turnInp),
          el("label", {}, "Trần mỗi ngày (US$)", dayInp),
          el("label", {}, noCap, " Không đặt trần (tiêu tới hết credit của kỳ)"),
        ),
        el("div", { className: "toolbar" }, saveBudBtn, ...(p.configured ? [newPeriodBtn] : []))),
      el("li", {}, "Kiểm tra khóa: ", verifyBtn, " ", verifyMsg,
        el("div", {
          className: "note",
          textContent: "Lưu cấu hình ví (có mã tổ chức / không gian làm việc) ở bước 4 trước khi bấm Kiểm khóa.",
        })),
      el("li", {}, "Xác nhận chính sách dữ liệu và không phát sinh tiền thẻ (mỗi kỳ và chậm nhất mỗi 7 ngày):", gWrap, confBtn),
      el("li", {}, toggleBtn),
    );
    const stepsNode = chuaKiem
      ? el("details", { className: "more" }, el("summary", { textContent: "Các bước thiết lập (7 bước)" }), steps)
      : steps;
    const card = el("article", { className: "card api-card" },
      el("div", { className: "agent-heading" }, el("strong", { textContent: meta.name }), el("span", { className: chipCls, textContent: chipTxt })),
      stats,
      ...(p.last_turn ? [el("p", {
        className: "note",
        textContent: `Lượt gần nhất: ${fmtUsd(p.last_turn.cost_usd)} · ${p.last_turn.input_tokens ?? 0}`
          + `/${p.last_turn.output_tokens ?? 0} token · ${p.last_turn.wo_id ? "WO " + p.last_turn.wo_id : "không gắn WO"}`,
      })] : []),
      el("div", { className: "toolbar" }, killBtn, rmKeyBtn),
      stepsNode,
    );
    card.dataset.apiProvider = prov;
    if (p.unsettled?.length) {
      const uBox = el("div", { className: "warn-box" }, el("strong", { textContent: `Khoản chờ đối soát (${p.unsettled.length})` }));
      for (const u of p.unsettled) {
        const actInp = el("input", { type: "number", step: "0.0001", min: "0", value: String(u.upper_usd) });
        const recBtn = el("button", { type: "button", className: "small", textContent: "Chốt đối soát" });
        recBtn.onclick = () => run(async () => {
          await api("POST", `/api/api-review/reconcile/${encodeURIComponent(u.id)}`, {
            actual_usd: Number(actInp.value), note: "Owner doi soat", apply_to_current_period: false,
          });
          await renderApiReview();
        });
        uBox.append(el("div", { className: "toolbar" },
          el("span", { className: "note", textContent: `${u.wo_id || u.id.slice(0, 8)} · tối đa ${fmtUsd(u.upper_usd)}` }), actInp, recBtn));
      }
      card.append(uBox);
    }
    grid.append(card);
  }
  box.replaceChildren(...topNodes, grid);
}

export async function renderConnections({ waitAccounts = false } = {}) {
  const { profiles } = await api("GET", "/api/profiles");
  lastProfiles = profiles;
  let distros = null;
  let distrosError = null;
  try {
    const res = await api("GET", "/api/wsl/distros");
    if (Array.isArray(res?.distros)) distros = res.distros;
    else distrosError = new Error("Danh sách máy công ty không hợp lệ.");
  } catch (e) {
    distrosError = e;
  }
  const { sessions } = await api("GET", "/api/sessions").catch(() => ({ sessions: [] }));
  const accountsLoaded = renderWslPanel(profiles, distros, sessions, distrosError);
  void renderApiReview();
  const distroList = distros ?? [];
  const tbody = $("#profiles tbody"); tbody.replaceChildren();
  for (const p of profiles) {
    const embedded = ["pty_cli", "acp"].includes(p.connection_type);
    const kill = el("button", { type: "button", className: p.kill_switch ? "danger" : "", textContent: p.kill_switch ? "BẬT (bấm để tắt)" : "Tắt (bấm để bật)" });
    kill.onclick = () => run(async () => { await api("POST", `/api/profiles/${encodeURIComponent(p.profile_id)}/kill`, { on: !p.kill_switch }); await renderConnections(); });
    const edit = el("button", { type: "button", textContent: "Sửa" });
    edit.onclick = () => openEditor(p);
    const open = el("button", { type: "button", textContent: p.connection_type === "local_openai_compatible" ? "Kiểm tra kết nối" : "Mở ghế", disabled: !p.guard.ok });
    open.onclick = () => run(async () => { const r = await api("POST", `/api/seats/${encodeURIComponent(p.profile_id)}/open`, {}); showError(""); alert(r.message); await renderConnections(); });
    // R2-02: Owner tự kiểm phiên bản (chạy --version) và xác nhận chương trình (đường dẫn thực + SHA-256) trên máy này.
    const exeCell = el("td");
    if (p.connection_type === "external_app" && p.command) {
      const conf = p.guard.exe_confirmed;
      exeCell.append(el("small", { textContent: conf ? `Đã xác nhận ${new Date(conf.confirmed_at).toLocaleDateString("vi-VN")} · ${conf.sha256.slice(0, 12)}…${conf.version ? " · " + conf.version : ""}` : "Chưa xác nhận" }), el("br"));
      // R3-02: xem (chỉ đọc) → xác nhận → kiểm phiên bản (chỉ chạy khi đã xác nhận, kill switch tắt).
      const look = el("button", { type: "button", textContent: "Xem chương trình" });
      look.onclick = () => run(async () => { const r = await api("POST", `/api/seats/${encodeURIComponent(p.profile_id)}/exe-identify`, {}); alert(`Đường dẫn thực: ${r.realpath}\nSHA-256: ${r.sha256}\nCỡ: ${r.size} byte`); });
      const ok = el("button", { type: "button", textContent: "Xác nhận chương trình" });
      // R4-01: xem hash ngay trước khi xác nhận và gửi kèm; file đổi giữa chừng thì máy chủ từ chối.
      ok.onclick = () => run(async () => {
        const r = await api("POST", `/api/seats/${encodeURIComponent(p.profile_id)}/exe-identify`, {});
        if (!confirm(`Xác nhận đây là chương trình chính thức của ${p.provider}?\nĐường dẫn thực: ${r.realpath}\nSHA-256: ${r.sha256}`)) return;
        await api("POST", `/api/seats/${encodeURIComponent(p.profile_id)}/confirm-exe`, { expected_sha256: r.sha256, expected_realpath: r.realpath });
        await renderConnections();
      });
      const ver = el("button", { type: "button", textContent: "Kiểm phiên bản", disabled: !conf });
      ver.onclick = () => run(async () => { const r = await api("POST", `/api/seats/${encodeURIComponent(p.profile_id)}/exe-version`, {}); alert(`Phiên bản: ${r.version}`); await renderConnections(); });
      exeCell.append(look, " ", ok, " ", ver);
    }
    // WP-16c: nút Đăng nhập cho hồ sơ CLI khi đã có distro công ty do app quản lý.
    const loginCell = el("span");
    if (["anthropic", "openai", "google"].includes(p.provider) && distroList.length && p.connection_type !== "local_openai_compatible") {
      const sel = el("select", {}, ...distroList.map((d) => el("option", { value: d.name, textContent: `${d.name} (${d.company})` })));
      const go = el("button", { type: "button", textContent: "Đăng nhập", disabled: p.kill_switch });
      // Workspace tắt mã thiết bị thì trang web báo lỗi mà CLI có thể không in gì: Owner chọn "Qua trình duyệt".
      const mode = el("select", {}, el("option", { value: "device", textContent: "Mã thiết bị" }), el("option", { value: "browser", textContent: "Qua trình duyệt" }));
      go.onclick = () => run(() => startLogin(p, sel.value, mode.value));
      loginCell.append(el("br"), sel, " ", mode, " ", go);
      if (p.connection_type === "pty_cli") {
        const openPty = el("button", { type: "button", textContent: "Mở ghế trong máy công ty", disabled: p.kill_switch });
        openPty.onclick = () => run(() => startPty(p, sel.value));
        loginCell.append(" ", openPty);
      }
    }
    tbody.append(el("tr", {},
      el("td", {}, el("b", { textContent: nameVi(p) }), el("br"), el("small", { textContent: `${p.profile_id} · ${p.provider}${p.enabled ? "" : " · đang tắt"}` })),
      el("td", { textContent: TYPE_VI[p.connection_type] ?? p.connection_type }), el("td", { textContent: (p.allowed_data_classes ?? []).map((c) => CLASS_VI[c] ?? c).join(", ") }),
      guardCell(embedded ? { ok: !(p.wsl_guard ?? []).length, reasons: p.wsl_guard ?? [], warnings: [] } : p.guard, embedded ? null : p), exeCell, el("td", {}, kill), el("td", {}, edit, ...(embedded ? [] : [" ", open]), loginCell)));
  }
  if (waitAccounts && accountsLoaded) await accountsLoaded;
}

const STATUS_VI = { AVAILABLE: "Còn dùng được", COOLDOWN_UNTIL: "Đang nghỉ", UNKNOWN: "Chưa ghi nhận" };
const fmt = (iso, empty = "chưa ghi") => (iso ? new Date(iso).toLocaleString("vi-VN") : empty);
const GUARD_NAME_VI = { "Khong co bien billing trong moi truong (V-05)": "Máy không có biến môi trường trả tiền theo API" };

async function renderStatus() {
  const st = await api("GET", "/api/status");
  confirmInstanceFromApi(st);
  const view = $("#view-status"); view.replaceChildren();
  // Bốn chốt không phát sinh chi phí: ba công tắc trả thêm tiền (ngày bạn kiểm) và biến môi trường.
  const guards = el("ul");
  const GVI = { VALID: "còn hiệu lực", EXPIRED: "quá hạn, cần kiểm lại", UNVERIFIED: "chưa xác nhận", INVALID: "ngày kiểm sai (ở tương lai)" };
  const allOk = st.zero_cost_guards.every((g) => g.status === "VALID");
  for (const g of st.zero_cost_guards) guards.append(el("li", {}, el("span", { className: `chip ${g.status === "VALID" ? "ok" : "warn"}`, textContent: GVI[g.status] ?? g.status }), ` ${GUARD_NAME_VI[g.name] ?? g.name}${g.checked_at ? " · kiểm " + dmy(g.checked_at) : ""}`));
  for (const a of st.account_guards ?? []) {
    const canRenew = a.guard_ok && a.auth_state === "logged_in" && (a.status === "EXPIRED" || expiredGuardWarnings(a).length > 0);
    const renew = canRenew ? (() => {
      const b = el("button", { type: "button", className: "small primary", textContent: "Gia hạn 30 ngày" });
      b.dataset.renewBtn = "1";
      b.dataset.accountAction = "renew";
      b.dataset.accountId = a.account_id;
      b.dataset.provider = a.provider;
      b.dataset.distro = a.distro;
      b.dataset.accountOrigin = a.origin === "legacy_seat" ? "legacy" : "managed";
      b.onclick = () => run(async () => {
        const msg = `Bạn đã tự kiểm điều khoản và công tắc trả thêm tiền của "${a.label}" (${PROVIDER_VI[a.provider] ?? a.provider}) hôm nay?\n`
          + "App sẽ gia hạn 30 ngày cho phiên đăng nhập hiện tại.";
        if (!confirm(msg)) return;
        await api("POST", `/api/accounts/${encodeURIComponent(a.account_id)}/attest`, { expected_epoch: a.auth_epoch });
        await renderStatus();
      });
      return [" ", b];
    })() : [];
    guards.append(el("li", {},
      el("span", { className: `chip ${a.guard_ok && a.status === "VALID" ? "ok" : "warn"}`, textContent: GVI[a.status] ?? a.status }),
      ` ${a.label} (${PROVIDER_VI[a.provider] ?? a.provider} · ${a.distro})${a.checked_at ? " · kiểm " + dmy(a.checked_at) : ""}`,
      ...renew));
  }
  view.append(el("div", { className: `panel ${allOk ? "" : "warn-box"}` }, el("h2", { textContent: allOk ? "Không phát sinh chi phí: đủ 4 chốt" : "Chốt không phát sinh chi phí: cần bạn xem" }), guards,
    allOk ? "" : el("p", { className: "note", textContent: "Chốt nào chưa đạt: vào mục Máy công ty, điền và xác nhận ngày kiểm cho tài khoản đó." })));
  // Quota: ghế chat trong máy công ty trước; hồ sơ kỹ thuật (ứng dụng gốc Windows, model trên máy) thu gọn.
  const mkTable = (rows) => {
    const table = el("table", {}, el("thead", {}, el("tr", {}, ...["Ghế", "Lượt dùng", "Nghỉ tới", "Ghi nhận lúc", "Báo cho app"].map((h) => el("th", { textContent: h })))));
    const tb = el("tbody"); table.append(tb);
    for (const p of rows) {
      const until = el("input", { type: "datetime-local" });
      const t = new Date(Date.now() + 5 * 3600000); until.value = new Date(t.getTime() - t.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
      const note = el("input", { type: "text", placeholder: "Ghi chú (không ghi mật khẩu)" });
      const btn = (label, kind) => { const b = el("button", { type: "button", textContent: label }); b.onclick = () => run(async () => {
        const body = { kind, note: note.value };
        if (kind === "exhausted") body.cooldown_until = new Date(until.value).toISOString();
        await api("POST", `/api/quota/${encodeURIComponent(p.profile_id)}`, body); await renderStatus(); }); return b; };
      const flags = [p.kill_switch ? "đang dừng khẩn" : "", p.guard_ok ? "" : "chưa mở được"].filter(Boolean).join(" · ");
      tb.append(el("tr", {},
        el("td", {}, el("b", { textContent: nameVi(p) }), flags ? el("div", { className: "note", textContent: flags }) : ""),
        el("td", {}, el("span", { className: `chip ${p.effective_status === "AVAILABLE" ? "ok" : p.effective_status === "COOLDOWN_UNTIL" ? "bad" : "warn"}`, textContent: STATUS_VI[p.effective_status] ?? p.effective_status })),
        el("td", { textContent: fmt(p.cooldown_until, "Không nghỉ") }), el("td", { textContent: fmt(p.quota_observed_at, "Chưa ghi nhận") }),
        el("td", {}, btn("Báo hết lượt", "exhausted"), " nghỉ tới ", until, " ", btn("Dùng lại được", "reset"), el("br"), note)));
    }
    return el("div", { className: "table-wrap" }, table);
  };
  const chat = st.profiles.filter((p) => p.embedded), other = st.profiles.filter((p) => !p.embedded);
  const quota = el("div", { className: "panel" }, el("h2", { textContent: "Lượt dùng của từng ghế" }),
    el("p", { className: "note", textContent: "App không tự đọc trang nhà cung cấp. Khi AI báo hết lượt, bạn bấm \"Báo hết lượt\" để app nhắc nghỉ tới giờ đó." }));
  if (chat.length) quota.append(mkTable(chat));
  else quota.append(el("p", { className: "empty", textContent: "Chưa có ghế chat. Vào mục Máy công ty, bấm \"Tạo hồ sơ chat\"." }));
  if (other.length) quota.append(el("details", { className: "more" }, el("summary", { textContent: `Hồ sơ khác (${other.length}): ứng dụng gốc trên Windows, model trên máy` }), mkTable(other)));
  view.append(quota);
  const c = el("div", { className: "counters" });
  for (const [label, n] of [["Lần đổi ghế hôm nay", st.switches.today], ["Lần đổi ghế 7 ngày", st.switches.last_7_days], ["Lần đổi ghế từ trước tới nay", st.switches.total]]) c.append(el("div", { className: "card" }, el("b", { textContent: String(n) }), label));
  const ev = el("ul"); for (const e of st.quota_events) ev.append(el("li", { textContent: `${fmt(e.at)} · ${e.profile_id} · ${STATUS_VI[e.status] ?? e.status}${e.cooldown_until ? " tới " + fmt(e.cooldown_until) : ""}${e.note ? " · " + e.note : ""}` }));
  const level = el("select", {}, ...[["", "mọi mức"], ["info", "thông tin"], ["warn", "cảnh báo"], ["error", "lỗi"]].map(([v, t]) => el("option", { value: v, textContent: t })));
  const q = el("input", { type: "text", placeholder: "Tìm trong nhật ký" });
  const list = el("ul", { className: "log-list" });
  const load = () => run(async () => {
    const r = await api("GET", `/api/logs?${new URLSearchParams({ level: level.value, q: q.value })}`);
    list.replaceChildren(...r.logs.map((l) => el("li", {
      className: l.level === "info" ? "" : l.level === "warn" ? "warn" : "bad",
    }, createSystemLogNode(el, l, { prefix: `${fmt(l.at)} · ` }))));
  });
  level.onchange = load; q.oninput = load;
  view.append(el("details", { className: "panel advanced" }, el("summary", { textContent: "Chi tiết kỹ thuật: bộ đếm, sự kiện, nhật ký" }),
    el("p", { className: "note", textContent: `Chạy trên máy này (${st.mode}) · phiên bản ${st.version}. Nhật ký đã lọc mật khẩu, mã phiên và đường dẫn bị cấm.` }),
    el("h4", { textContent: "Bộ đếm đổi ghế" }), c, el("h4", { textContent: "Sự kiện lượt dùng gần đây" }), st.quota_events.length ? ev : el("p", { className: "note", textContent: "Chưa có." }),
    el("h4", { textContent: "Nhật ký" }), el("div", { className: "toolbar" }, level, q), list));
  await load();
}
window.renderStatus = renderStatus;

// WP-13, WP-14: cockpit. Khung ghế chỉ báo trạng thái (app không gọi LLM);
// V1.2-A (AO-02): đưa file từ Windows vào ghế. App kiểm (lớp dữ liệu, loại, cỡ, tên cấm, mẫu khóa) rồi chép vào inbox của máy công ty.
const b64 = (buf) => { const u = new Uint8Array(buf); let s = ""; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
function inboxBox(sel) {
  const det = el("details", { className: "more inbox" }, el("summary", { textContent: "Đưa file cho AI (vào máy công ty)" }));
  const pick = el("input", { type: "file", multiple: true });
  const ok = el("input", { type: "checkbox" });
  const go = el("button", { type: "button", className: "primary", textContent: "Đưa vào máy công ty" });
  const list = el("ul", { className: "inbox-files" });
  const refresh = () => run(async () => {
    const r = await api("GET", `/api/wsl/distros/${encodeURIComponent(sel.value)}/inbox`);
    list.replaceChildren(...(r.files.length ? r.files.map((f) => el("li", { textContent: `inbox/${f.name} · ${Math.ceil(f.bytes / 1024)} KB` })) : [el("li", { className: "note", textContent: "Chưa có file nào." })]));
  });
  go.onclick = () => run(async () => {
    if (!pick.files.length) throw new Error("Bạn chọn file trước.");
    if (!ok.checked) throw new Error("Bạn đánh dấu xác nhận dữ liệu nội bộ đã làm sạch trước.");
    // G5-02: chốt máy đích và danh sách file lúc bấm; đổi máy giữa chừng không làm lô file chia sang máy khác.
    const target = sel.value; const files = [...pick.files];
    const done = [];
    try {
      for (const f of files) {
        await api("POST", `/api/wsl/distros/${encodeURIComponent(target)}/inbox`, { name: f.name, data_base64: b64(await f.arrayBuffer()), attest_class: "INTERNAL_SANITIZED" });
        done.push(f.name);
      }
    } catch (e) { if (done.length) e.message = `Đã đưa ${done.length} file vào máy ${target} (${done.join(", ")}), rồi dừng: ${e.message}`; throw e; }
    pick.value = ""; ok.checked = false;
    alert(`Đã đưa ${done.length} file vào máy ${target}: ${done.join(", ")}.\n\nTrong khung chat, nhắn AI: "đọc file inbox/<tên file>".`);
    refresh();
  });
  det.addEventListener("toggle", () => { if (det.open) refresh(); });
  sel.addEventListener("change", () => { if (det.open) refresh(); });
  det.append(
    el("p", { className: "note", textContent: "Chọn file trên máy (văn bản, CSV, JSON, PDF, ảnh; tối đa 5 MB mỗi file). App chặn file giống mật khẩu/khóa (.env, .key…) và file có chuỗi giống khóa API. File vào thư mục inbox trong máy công ty. Lưu ý: AI đọc file nào thì nội dung đó có thể được gửi tới nhà cung cấp AI (Anthropic, OpenAI, Google) để xử lý; app không kiểm được AI gửi gì. Ảnh và PDF app không đọc được bên trong." }),
    el("p", {}, pick), el("p", {}, el("label", {}, ok, " Tôi xác nhận đây là dữ liệu nội bộ đã làm sạch (không có dữ liệu khách hàng, giá vốn, hợp đồng, lương, mật khẩu).")),
    el("p", {}, go), el("h4", { textContent: "File đang có trong inbox" }), list);
  return det;
}

export async function renderCockpit() {
  const ck = await api("GET", "/api/cockpit");
  confirmInstanceFromApi(ck);
  if (Array.isArray(ck?.api_wallets)) dashboard?.setApiWallets?.(ck.api_wallets);
  const view = $("#view-cockpit"); view.replaceChildren();
  // WP-19: đổi ghế chat nhúng bằng một thao tác; nhãn lớp dữ liệu và tập tool theo lớp. Ghế mặc định: Claude (Owner chọn).
  const chatBox = el("div", { className: "panel cockpit-chat" }, el("h2", { textContent: "Trò chuyện với AI" }));
  const goConn = el("button", { type: "button", className: "primary", textContent: "Mở Máy công ty" });
  goConn.onclick = () => openView("connections");
  if (!ck.distros.length) chatBox.append(el("div", { className: "empty" }, el("p", { textContent: "Chưa có máy công ty để chạy AI." }), el("p", { className: "note", textContent: "Làm theo docs/INSTALL.md mục \"Máy công ty\", rồi mở lại app." })));
  else if (!ck.embedded.length) chatBox.append(el("div", { className: "empty" }, el("p", { textContent: "Chưa có ghế chat nào." }), el("p", { className: "note", textContent: "Sang mục Máy công ty, bấm \"Tạo hồ sơ chat\", đăng nhập từng tài khoản rồi quay lại đây." }), goConn));
  else {
    const sel = el("select", { name: "cockpit-distro" }); for (const d of ck.distros) sel.append(el("option", { value: d.name, textContent: `${d.company || d.name} (${d.name})` }));
    if (selectedWslDistro && ck.distros.some((d) => d.name === selectedWslDistro)) sel.value = selectedWslDistro;
    const cockpitAccounts = Array.isArray(ck.accounts) ? ck.accounts : [];
    rememberAccounts(cockpitAccounts);
    const pickersBar = el("div", { className: "toolbar cockpit-accounts", hidden: true });
    const cockpitStates = new Map();
    const seatButtons = [];
    let lastCockpitDistro = sel.value;
    const accountsOf = (distro, prov) => {
      const list = cockpitAccounts.filter((a) => a.distro === distro && a.provider === prov);
      return {
        leg: list.find((a) => a.origin === "legacy_seat") ?? null,
        extra: list.filter((a) => a.origin === "ao_managed"),
      };
    };
    const syncCockpitSelections = (distro) => {
      for (const [prov, st] of cockpitStates) {
        if (st.status === "ready" && st.select && st.select.value !== MISSING_ACCOUNT_VALUE) {
          saveSelectedSeatAccount("cockpit", distro, prov, st.select.value);
        }
      }
    };
    const paintCockpitPickers = () => {
      const distro = sel.value;
      cockpitStates.clear();
      const items = [];
      for (const prov of [...new Set(ck.embedded.map((s) => s.provider))]) {
        const { leg, extra } = accountsOf(distro, prov);
        const res = resolveSeatAccount("cockpit", distro, prov, extra, leg);
        let aSel = null;
        if (res.showPicker) {
          aSel = el("select", { name: `cockpit-account-${prov}` },
            ...res.options.map((o) => el("option", { value: o.value, textContent: o.text })));
          aSel.value = res.selectedValue;
          aSel.onchange = () => {
            if (aSel.value === MISSING_ACCOUNT_VALUE) { paintCockpitPickers(); return; }
            saveSelectedSeatAccount("cockpit", distro, prov, aSel.value);
            paintCockpitPickers();
          };
          const box = el("div", { className: "cockpit-account-item" },
            el("label", {}, `Tài khoản ${PROVIDER_VI[prov] ?? prov}: `, aSel));
          if (res.status === "missing") {
            box.append(el("div", { className: "warn seat-account-warn", textContent: "Tài khoản đã chọn không còn. Chọn lại tài khoản trước khi mở." }));
          }
          items.push(box);
        }
        cockpitStates.set(prov, { status: res.status, accountId: res.accountId, select: aSel, distro });
      }
      pickersBar.hidden = !items.length;
      pickersBar.replaceChildren(...items);
      for (const item of seatButtons) {
        const st = cockpitStates.get(item.s.provider);
        const acctReady = !st || st.status === "ready";
        item.button.disabled = !item.s.usable || !acctReady;
        item.button.title = !acctReady ? "Tài khoản đã chọn không còn, hãy chọn lại." : item.baseTitle;
      }
    };
    sel.addEventListener("change", () => {
      syncCockpitSelections(lastCockpitDistro);
      lastCockpitDistro = sel.value;
      selectedWslDistro = sel.value;
      paintCockpitPickers();
    });
    const chosenAccountId = (prov) => {
      const st = cockpitStates.get(prov);
      if (st?.select) {
        if (st.select.value === MISSING_ACCOUNT_VALUE) return null;
        saveSelectedSeatAccount("cockpit", sel.value, prov, st.select.value);
        return st.select.value || null;
      }
      return st?.accountId ?? accountsOf(sel.value, prov).leg?.account_id ?? null;
    };
    const bar = el("div", { className: "toolbar seat-switch" });
    const live = new Map(ck.sessions.map((x) => [x.profile_id, x]));
    const current = [pty, acp].find((x) => x?.live)?.profileId;
    for (const s of ck.embedded) {
      const name = `${PROVIDER_VI[s.provider] ?? s.provider}${s.connection_type === "acp" ? " · khung chữ" : ""}${s.default ? " (mặc định)" : ""}`;
      const why = (s.reason_items ?? []).map(reasonText).join(" ") || s.reasons.join(" ");
      // V1.2-C (G3E-05): ghế chưa dọn xong mang dấu ⚠ (không phải ● "đang chạy"); bấm vào thì dọn lại trước, sạch rồi mới mở.
      const lv = live.get(s.profile_id); const pend = lv?.status === "cleanup_pending";
      const baseTitle = pend ? "Ghế đã dừng nhưng chưa dọn xong. Bấm để dọn lại rồi mở." : s.usable ? "" : why;
      const b = el("button", {
        type: "button",
        className: `${s.usable && s.default ? "primary" : ""}${s.profile_id === current ? " current" : ""}`,
        textContent: `${pend ? "⚠ " : lv ? "● " : ""}${name}`,
        disabled: !s.usable,
        title: baseTitle,
      });
      seatButtons.push({ s, button: b, baseTitle });
      b.onclick = () => run(async () => {
        const st = cockpitStates.get(s.provider);
        if (st && (st.status !== "ready" || st.select?.value === MISSING_ACCOUNT_VALUE)) return;
        const acctId = chosenAccountId(s.provider);
        let cur = ck.sessions.find((x) => x.profile_id === s.profile_id && (x.account_id ?? null) === (acctId ?? null)) ?? null;
        const p = { profile_id: s.profile_id, provider: s.provider };
        if (cur?.status === "cleanup_pending") {
          const r = await api("POST", `/api/${s.connection_type === "acp" ? "acp" : "pty"}/${cur.id}/stop`, {});
          if (r.status === "cleanup_pending") { showError(`Ghế ${nameVi(s)} vẫn chưa dọn xong trong máy công ty. Chưa mở lại; thử lại sau ít phút.`); renderCockpit().catch(() => {}); return; }
          // G5-10: mở lại đúng máy của phiên vừa dọn, không theo máy đang chọn.
          cur = { distro: cur.distro, id: null };
        }
        if (s.connection_type === "acp") await startAcp(p, cur?.distro ?? sel.value, cur?.id ?? null, acctId);
        else await startPty(p, cur?.distro ?? sel.value, cur?.id ?? null, acctId);
      });
      bar.append(b);
    }
    paintCockpitPickers();
    // A12: quá hạn kiểm lại chỉ nhắc, không khóa; một nút gia hạn cho mọi ghế quá hạn.
    const due = ck.embedded.filter((s) => (s.warnings ?? []).some((w) => /_EXPIRED$/.test(w.code)));
    if (due.length) {
      const provs = [...new Set(due.map((s) => PROVIDER_VI[s.provider] ?? s.provider))];
      const b = el("button", { type: "button", className: "primary", textContent: "Tôi đã kiểm, gia hạn 30 ngày" });
      b.dataset.renewBtn = "1";
      b.onclick = () => run(async () => {
        if (!confirm(`Bạn đã tự xem điều khoản và công tắc trả thêm tiền của ${provs.join(", ")} hôm nay?\nApp sẽ ghi: đã kiểm hôm nay, kiểm lại sau 30 ngày.`)) return;
        await extendAll(due);
      });
      chatBox.append(el("div", { className: "warn-box" }, el("b", { textContent: `Đã quá hạn kiểm lại điều khoản / công tắc trả thêm tiền: ${provs.join(", ")}. ` }), "Chat vẫn dùng được. ", b));
    }
    const blocked = ck.embedded.filter((s) => !s.usable);
    chatBox.append(el("p", {}, el("label", {}, "Máy công ty: ", sel)), pickersBar, bar,
      ...ck.distros.filter((x) => x.wo_cleanup_pending).map((d) =>
        el("div", { className: "warn-box wo-cleanup-warn", textContent: woCleanupMessage(d.name) })),
      el("p", { className: "note", textContent: "Bấm tên một AI để mở hoặc đổi sang AI đó. Ghế đang mở sẽ được hỏi dừng trước. Dấu ● là ghế đang chạy, ⚠ là ghế đã dừng nhưng chưa dọn xong (bấm để dọn lại)." }),
      el("div", { className: "warn-box" }, "Chỉ dùng cho dữ liệu nội bộ đã làm sạch. Không đưa vào đây dữ liệu khách hàng, giá vốn, hợp đồng, lương hay mật khẩu."));
    if (blocked.length) {
      const ul = el("ul", { className: "seat-labels" });
      for (const s of blocked) {
        const li = el("li", {});
        const tech = (s.reason_items ?? []).filter((r) => (isV03Error(r) || r?.code === "DISTRO_CONFIG") && r?.message).map((r) => r.message).join("; ");
        const text = `${nameVi(s)}: ${(s.reason_items ?? []).map(reasonText).join(" ") || s.reasons.join(" ")}`;
        renderRichError(el, li, tech ? { text, technical: tech } : text);
        ul.append(li);
      }
      chatBox.append(el("details", { className: "more", open: !ck.embedded.some((s) => s.usable) }, el("summary", { textContent: `Vì sao ${blocked.length} ghế chưa mở được` }), ul, goConn));
    }
    const labels = el("ul", { className: "seat-labels" });
    for (const s of ck.embedded) labels.append(el("li", { textContent: `${nameVi(s)}: mức dữ liệu ${s.data_classes.map((c) => CLASS_VI[c] ?? c).join(", ") || "không có"} · công cụ thêm: ${s.tools.length ? s.tools.join(", ") : "không có"}` }));
    chatBox.append(inboxBox(sel));
    chatBox.append(el("details", { className: "more" }, el("summary", { textContent: "Chi tiết kỹ thuật của từng ghế" }), labels), el("div", { id: "cockpit-seat" }));
  }
  view.append(chatBox);
  const seatsBox = el("details", { className: "panel advanced" }, el("summary", { textContent: "Ứng dụng gốc trên Windows (nâng cao)" }));
  const ul = el("ul");
  for (const s of ck.seats) ul.append(el("li", { className: s.usable ? "ok" : "warn", textContent: `${nameVi(s)}: ${s.usable ? "dùng được" : "chưa dùng được (" + s.reasons.join(", ") + ")"}` }));
  seatsBox.append(el("p", { className: "note", textContent: "App chỉ mở ứng dụng gốc của nhà cung cấp; không trả lời thay. Dùng hằng ngày không cần phần này." }), ck.seats.length ? ul : el("p", { className: "note", textContent: "Không có." }));
  view.append(seatsBox);
  for (const st of [pty, acp]) if (st && $("#cockpit-seat") && !st.box.isConnected) $("#cockpit-seat").prepend(st.box);
}

async function run(fn) { try { showError(""); await fn(); } catch (e) { showError(friendlyErrorDetail(e)); } }

const PROFILE_ERR_TECH_RE = /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b|\b[A-Z]{2,}(?:_[A-Z0-9]+)+\b/;
const PROFILE_ERR_VI_RE = /[\u00C0-\u024F\u1E00-\u1EFF]/;
// C1201-209: dịch các lỗi xác thực đã biết từ profiles.mjs sang tiếng Việt cụ thể; lỗi lạ giữ phần kỹ thuật.
const PROFILE_VALIDATION_VI = [
  [/^ho so phai la object$/i, "Dữ liệu hồ sơ không đúng định dạng."],
  [/^bat buoc$/i, "Trường này bắt buộc nhập."],
  [/^phai la chu thuong, so, '-' hoac '_' \(2-64 ky tu\)$/i, "Phải gồm chữ thường, số, '-' hoặc '_' (2–64 ký tự)."],
  [/^phai la chuoi <= 500 ky tu$/i, "Phải là chuỗi tối đa 500 ký tự."],
  [/^phai la true\/false$/i, "Phải chọn bật hoặc tắt."],
  [/^phai la mot trong:/i, "Giá trị không nằm trong danh sách lựa chọn cho phép."],
  [/^phai la danh sach khong trung, gom:/i, "Danh sách có mục trùng lặp hoặc không thuộc lựa chọn cho phép."],
  [/^phai la danh sach chuoi$/i, "Phải là danh sách chuỗi (mỗi dòng tối đa 500 ký tự)."],
  [/^chi http\/https$/i, "Địa chỉ chỉ hỗ trợ giao thức http hoặc https."],
  [/^URL khong hop le$/i, "Địa chỉ URL không hợp lệ."],
  [/^phai la ngay YYYY-MM-DD$/i, "Ngày phải đúng định dạng năm-tháng-ngày (ví dụ 2026-12-31)."],
  [/^phai la thoi diem ISO 8601$/i, "Thời điểm phải đúng định dạng ngày giờ chuẩn (ví dụ 2026-12-31T08:00:00Z)."],
  [/^kieu khong ho tro$/i, "Kiểu dữ liệu không được hỗ trợ."],
  [/^gia tri giong mat khau\/token\/khoa: khong duoc luu$/i, "Giá trị giống mật khẩu, mã phiên hoặc khóa bí mật nên không được lưu."],
  [/^truong rieng may khong thuoc phan nay$/i, "Trường riêng máy không thuộc phần dữ liệu di động."],
  [/^truong di dong khong thuoc phan nay$/i, "Trường di động không thuộc phần cấu hình riêng máy."],
  [/^truong la \(khong co trong luoc do 28 truong\)$/i, "Trường không thuộc lược đồ hồ sơ hợp lệ."],
  [/^os_keyring_ref chi dung cho kieu api_key$/i, "Cách đăng nhập kho khóa hệ thống chỉ dùng cho kiểu khóa API."],
  [/^kieu api_key chi ho tro openai hoac anthropic$/i, "Kiểu khóa API chỉ hỗ trợ OpenAI hoặc Anthropic."],
  [/^kieu api_key bat buoc dung auth_mode 'os_keyring_ref'$/i, "Kiểu khóa API bắt buộc dùng cách đăng nhập kho khóa hệ thống."],
  [/^kieu api_key bat buoc dung contract_tier 'api'$/i, "Kiểu khóa API bắt buộc dùng bậc hợp đồng API."],
  [/^kieu api_key chi duoc nhan vai duy nhat 'auditor'$/i, "Kiểu khóa API chỉ được đảm nhận duy nhất vai rà soát."],
  [/^kieu api_key chi duoc nhan du lieu INTERNAL_SANITIZED$/i, "Kiểu khóa API chỉ được nhận dữ liệu nội bộ đã làm sạch."],
  [/^kieu api_key khong duoc dung builtin_tools 'default'$/i, "Kiểu khóa API không được dùng chế độ công cụ tích hợp mặc định."],
  [/^kieu api_key khong dung command$/i, "Kiểu khóa API không dùng đường dẫn chương trình."],
  [/^kieu api_key khong dung args$/i, "Kiểu khóa API không dùng tham số chạy."],
  [/^kieu api_key dung duong mang co dinh, khong nhan endpoint_url$/i, "Kiểu khóa API dùng tuyến mạng cố định, không nhận địa chỉ máy chủ tùy chỉnh."],
];
export function formatProfileFormError(item) {
  const fieldKey = typeof item?.field === "string" ? item.field.trim() : "";
  const fieldLabel = fieldKey ? (LABELS[fieldKey] ?? "Thông tin hồ sơ") : "";
  const rawMsg = String(item?.message ?? "").trim();
  const fromCode = item?.code && Object.hasOwn(REASON_VI, item.code)
    ? reasonText({ code: item.code, message: rawMsg })
    : "";
  const fromValidation = !fromCode
    ? (PROFILE_VALIDATION_VI.find(([re]) => re.test(rawMsg))?.[1] ?? "")
    : "";
  const fromFieldReason = !fromCode && !fromValidation && fieldKey && Object.hasOwn(REASON_VI, fieldKey)
    ? reasonText({ code: fieldKey, message: rawMsg })
    : "";
  const fromFriendly = !fromCode && !fromValidation && !fromFieldReason
    ? friendlyError({ message: rawMsg })
    : "";
  const translated = fromCode || fromValidation || fromFieldReason || fromFriendly;
  const looksClean = Boolean(translated) && PROFILE_ERR_VI_RE.test(translated) && !PROFILE_ERR_TECH_RE.test(translated);
  const message = looksClean ? translated : "Giá trị không hợp lệ; hãy kiểm tra lại thông tin đã nhập.";
  const text = fieldLabel ? `${fieldLabel}: ${message}` : message;
  const technical = !looksClean || (fieldKey && !LABELS[fieldKey])
    ? [fieldKey, rawMsg].filter(Boolean).join(": ")
    : "";
  return { text, technical };
}

async function save(ev) {
  ev.preventDefault();
  const data = readForm();
  const errs = $("#form-errors"); errs.replaceChildren();
  try {
    await api("PUT", `/api/profiles/${encodeURIComponent(data.profile_id ?? "")}`, data);
    toasts.ok("Đã lưu hồ sơ.");
    $("#editor").hidden = true; await renderConnections();
  } catch (e) {
    for (const x of e.errors ?? [{ field: "", message: e.message }]) {
      const info = formatProfileFormError(x);
      errs.append(el("li", {},
        el("span", { textContent: info.text }),
        ...(info.technical ? [el("details", { className: "log-raw" },
          el("summary", { textContent: "Chi tiết kỹ thuật" }),
          el("code", { className: "raw", textContent: info.technical }))] : [])));
    }
  }
}

function download(name, text) {
  const a = el("a", { href: URL.createObjectURL(new Blob([text], { type: "application/json" })), download: name });
  document.body.append(a); a.click(); a.remove();
}

const openWoPage = (wo) => { dashboard.selectWo(wo); context?.pick(wo); return openView("wo"); };
const openWoPane = (wo, opener = null) => openWorkPane({ wo, opener, shell, context, dashboard, run });
const toasts = createToasts({ $, el, doc: document, storage: globalThis.sessionStorage });
const notifier = createOwnerNotifier({
  Notification: globalThis.Notification,
  storage: globalThis.sessionStorage,
  win: globalThis,
  openWo: openWoPane,
  loadEnabled: () => api("GET", "/api/notifications"),
  saveEnabled: (enabled) => api("PUT", "/api/notifications", { enabled }),
  claim: (key) => api("POST", "/api/notifications/claim", { key }),
});
const dashboard = createDashboard({
  errorText: friendlyError,
  api, $, el, run, notifier, theme, toasts, openView, openWork: () => openView("wo"), openWo: openWoPane, openWoPage,
  onBeforeOpenDialog: () => shell?.closeDrawer?.(),
  onPick: (view) => { autoUi?.syncTarget(); mandateUi?.syncTarget(); return openView(view); },
  onMachine: () => { if (shell) switchLimits(); context?.sync(); autoUi?.syncTarget(); mandateUi?.syncTarget(); },
  onProjects: () => overview?.sync(),
  // Vừa đổi luật thì thẻ Tự chạy hết phải theo ngay, không chờ lượt tải sau.
  onLaws: () => { void mandateUi?.load(); },
  onWork: (work) => { shell?.setWork(work); chat?.setWork(work); context?.setWork(work); keys?.setWork(work); void notifier.onWork(work.wos); toasts.onWork(work.wos); autoUi?.syncTarget(); mandateUi?.syncTarget(); },
});

async function renderUpgrades(live) {
  const box = $("#upgrade-history");
  if (!box) return;
  box.replaceChildren(el("p", { className: "note", textContent: "Đang tải lịch sử nâng cấp…" }));
  try {
    const { items } = await api("GET", "/api/upgrades");
    if (!live()) return;
    if (!items.length) {
      box.replaceChildren(el("p", { className: "note", textContent: "Chưa có mục nâng cấp nào được ghi nhận." }));
      return;
    }
    const date = new Intl.DateTimeFormat("vi-VN", { dateStyle: "medium", timeStyle: "short" });
    const list = el("ol", { className: "upgrade-list" });
    for (const { at, label, features, backup } of items) {
      const row = el("li", {},
        el("h3", { textContent: label ?? "Chưa xác định phiên bản" }),
        el("time", { className: "note", dateTime: at, textContent: date.format(new Date(at)) }));
      if (features.length) row.append(el("ul", {}, ...features.map((feature) => el("li", { textContent: feature }))));
      else row.append(el("p", { className: "note", textContent: "Chưa có thông tin chức năng." }));
      const status = backup === null ? "Không có bản sao lưu ghi nhận"
        : backup.exists ? "Đã sao lưu trước khi nâng cấp" : "Bản sao lưu không còn trên máy";
      const detail = el("p", { className: "upgrade-backup note", textContent: status });
      if (backup?.exists) {
        const exeDir = backup.exe.replace(/[\\/][^\\/]+$/, "");
        detail.append(el("br"), el("span", { textContent: `Chương trình: ${exeDir}` }),
          el("br"), el("span", { textContent: `Dữ liệu: ${backup.data}` }));
      }
      row.append(detail);
      list.append(row);
    }
    box.replaceChildren(list);
  } catch {
    if (live()) box.replaceChildren(el("p", { className: "note", textContent: "Không tải được lịch sử nâng cấp." }));
  }
}

// V1.7 đợt 1: khung ba cột. shell chỉ có khi trang đã mở đủ (init).
let shell = null, chat = null, overview = null, context = null, autoUi = null, mandateUi = null, keys = null;
const LEGACY_VIEWS = { status: renderStatus, cockpit: renderCockpit, connections: renderConnections };
let viewSeq = 0;
async function openView(name, { focus = true, target, distro, provider, accountId, action } = {}) {
  if (quitting) return;
  const view = viewOf(name);
  const seq = ++viewSeq;
  // Đã sang màn khác thì kết quả hay lỗi của lượt này không được đụng vào màn mới.
  const live = () => seq === viewSeq && !quitting;
  if (view === "connections" && typeof distro === "string" && distro) selectedWslDistro = distro;
  showError("");
  shell.setView(view, { focus });
  void chat.show(view === "home");
  overview?.show(view === "home");
  if (view === "settings") void renderUpgrades(live);
  try {
    await dashboard.show(view);
    if (live()) {
      const waitAccounts = view === "connections"
        && Boolean(provider || accountId || action || /wsl-|account-|renew-btn/.test(String(target ?? "")));
      await (view === "connections" ? renderConnections({ waitAccounts }) : LEGACY_VIEWS[view]?.());
    }
    if (live() && (target || provider || accountId || action)) {
      const node = resolveViewFocusTarget(document, view, { target, provider, accountId, distro, action });
      if (node) {
        node.scrollIntoView?.({ block: "center" });
        node.focus?.();
      }
    }
  } catch (error) {
    if (live()) showError(friendlyErrorDetail(error));
  }
  if (live()) void refreshAlerts();
}
let alertsSeq = 0, alertsTimer = null;
// Chạy riêng: chậm hay lỗi thì chỉ dải báo ghi nhận, không chặn và không đè màn đang xem.
async function refreshAlerts() {
  const seq = ++alertsSeq;
  const [wslRes, cockpitRes] = await Promise.allSettled([api("GET", "/api/wsl/distros"), api("GET", "/api/cockpit")]);
  if (seq !== alertsSeq) return;
  if (cockpitRes.status === "fulfilled") confirmInstanceFromApi(cockpitRes.value);
  if (wslRes.status !== "fulfilled" || cockpitRes.status !== "fulfilled") { shell.setAlerts(null); return; }
  const { distros } = wslRes.value;
  const { embedded, sessions, ui, api_wallets } = cockpitRes.value;
  const data = { distros, embedded, sessions, ui, api_wallets };
  dashboard.setCompanies(data.distros);
  if (Array.isArray(data.api_wallets)) dashboard.setApiWallets(data.api_wallets);
  autoUi?.setEnabled(data.ui?.a22 === true);
  alertData = data;
  paintAlerts();
}
let alertData = null, limitsNow;
function paintAlerts() {
  if (!alertData) return;
  shell.setAlerts(alertsFrom({ ...alertData, limits: limitsNow }, { reasonText,
    seatName: (s) => (PROVIDER_VI[s.provider] ?? s.provider) + (s.connection_type === "acp" ? " khung chữ" : ""), cleanupText: woCleanupMessage }));
}

// V1.7 R12: hỏi hạn mức của máy đang xem. Vừa mở cửa sổ hoặc đổi máy thì hỏi kiểu "open"; các lần sau máy chủ tự biết lúc nào cần đọc lại.
let limitsSeq = 0, limitsTimer = null, limitsDistro = "", limitsAsked = "";
// Đổi sang máy khác: bỏ ngay số của máy cũ và lượt hỏi đang chờ, rồi hỏi máy mới.
function switchLimits() {
  if (quitting || dashboard.distro() === limitsAsked) return;
  limitsNow = null;
  shell.setLimits(undefined);
  dashboard.setLimits(null);
  paintAlerts();
  void refreshLimits({ open: true });
}
async function refreshLimits({ open = false, force = false } = {}) {
  clearTimeout(limitsTimer);
  const seq = ++limitsSeq;
  const distro = limitsAsked = dashboard.distro() || alertData?.distros[0]?.name || "";
  let view;
  if (distro) {
    const mode = open || distro !== limitsDistro ? "open" : "turn";
    try {
      view = force ? await api("POST", "/api/limits/read", { distro })
        : await api("GET", `/api/limits?distro=${encodeURIComponent(distro)}&mode=${mode}`);
      if (seq === limitsSeq) limitsDistro = distro;
    } catch { view = null; }
  }
  if (seq !== limitsSeq || quitting) return;
  limitsNow = view;
  shell.setLimits(view);
  dashboard.setLimits(view);
  if (view) paintAlerts();
  // Chưa biết máy nào thì hỏi lại sớm: danh sách dự án còn đang tải.
  limitsTimer = setTimeout(refreshLimits, !distro || view?.reading ? 2000 : 10000);
}

// D-97: tắt hẳn app (server chạy ngầm), không chỉ đóng tab trình duyệt.
async function quitApp() {
  if (!confirm("Thoát AI Orchestra?\n\nMọi ghế chat đang chạy sẽ được dừng và dọn. Muốn dùng lại: mở AI Orchestra từ menu Start.")) return;
  await api("POST", "/api/app/quit", {});
  quitting = true;
  dashboard.stop();
  chat.stop();
  overview?.stop();
  context.stop();
  autoUi?.stop();
  mandateUi?.stop();
  keys?.stop();
  toasts.stop();
  theme.stop();
  stopLoginPoll();
  clearInterval(alertsTimer);
  clearTimeout(limitsTimer);
  shell.closeDrawer();
  const m = document.querySelector("main"); m.replaceChildren(el("div", { className: "panel quit-screen" },
    el("h2", {}, "Đã thoát AI Orchestra"),
    el("p", {}, "App đã dừng các ghế và tắt hẳn. Bạn có thể đóng tab này."),
    el("p", { className: "muted" }, "Mở lại: menu Start → AI Orchestra.")));
  disableSidebarsOnQuit(document);
}

async function init() {
  if (!token) { showError(MISSING_SESSION_GUIDE); return; }
  schema = await api("GET", "/api/schema");
  $("#editor").onsubmit = save;
  $("#cancel").onclick = () => { $("#editor").hidden = true; };
  $("#delete").onclick = () => run(async () => { const id = $("#editor").dataset.id; if (!confirm(`Xóa hồ sơ ${id}?`)) return; await api("DELETE", `/api/profiles/${encodeURIComponent(id)}`); $("#editor").hidden = true; await renderConnections(); });
  $("#new-profile").onclick = () => openEditor(null);
  $("#export").onclick = () => run(async () => download("orchestra-profiles.json", (await api("GET", "/api/export")).text));
  $("#import").onchange = (ev) => run(async () => { const f = ev.target.files[0]; if (!f) return; const r = await api("POST", "/api/import", { text: await f.text() }); ev.target.value = ""; alert(`Đã nhập ${r.imported.length} hồ sơ: ${r.imported.join(", ")}`); await renderConnections(); });
  $("#quit-app").onclick = () => run(quitApp);
  $("#kill-all").onclick = () => run(async () => { if (!confirm("Dừng khẩn mọi hồ sơ (bật kill switch cho tất cả)?")) return; await api("POST", "/api/kill-all", {}); await renderConnections(); });
  const requestReadLimits = () => {
    if (limitsNow?.reading) return;
    void refreshLimits({ force: true });
  };
  const openNewWo = () => {
    shell?.closeDrawer?.();
    return dashboard.openNewWo();
  };
  shell = createShell({
    $, el, openView, openWo: openWoPane,
    openProject: (p) => dashboard.pickProject(p.name, p.distro),
    readLimits: requestReadLimits,
    onFlowVisible: (on) => dashboard.setPaneVisible(on),
    canMergeWo: dashboard.canMergeWo,
    blockedWo: dashboard.blockedWo,
    mergeWo: (wo) => dashboard.decideWo(wo, "merge"),
    errorText: friendlyError,
  });
  chat = createChat({
    $, el, api, openView, errorText: friendlyError,
    target: dashboard.chatTarget, projects: dashboard.projects, projectsReady: dashboard.projectsReady,
    pickProject: dashboard.pickProject, runWo: dashboard.runWo,
    canMergeWo: dashboard.canMergeWo, blockedWo: dashboard.blockedWo, decideWo: dashboard.decideWo,
    openWo: openWoPane, openWoPage,
    suppressEnterSend: () => Boolean(keys?.isEnterSuppressed?.()),
  });
  const plan = createPlan({
    $, el, api, target: dashboard.chatTarget, openWo: openWoPane, wos: dashboard.wos, reloadWos: dashboard.reloadWos,
    errorText: friendlyError, openChat: () => overview?.openChat(), onApproved: () => { void mandateUi?.load(); },
  });
  const release = createRelease({ $, el, api, target: dashboard.chatTarget, toasts, errorText: friendlyError, openLaws: () => openView("laws") });
  overview = createOverview({
    $, el, api, target: dashboard.chatTarget, projects: dashboard.projects, pickProject: dashboard.pickProject,
    openWo: openWoPane, openView, wos: dashboard.wos, errorText: friendlyError, plan, release,
  });
  context = createContext({
    $, el, api, errorText: friendlyError, target: dashboard.chatTarget,
    onWorkTab: (on) => dashboard.setPaneActive(on),
    onCloseWork: (info) => closeWorkDrawer({ $, shell, ...info }),
  });
  autoUi = createAutoUi({
    $, el, api, run, target: dashboard.chatTarget, errorText: friendlyError,
    openMachines: () => openView("connections"),
    onChanged: () => { void openView("wo", { focus: false }); },
  });
  mandateUi = createMandate({
    $, el, api, run, target: dashboard.chatTarget, errorText: friendlyError, toasts,
    accountChecks: autoUi.renderAccountChecks, overageAcks: autoUi.buildOverageAcks, openLaws: () => openView("laws"), openSettings: () => openView("settings"),
  });
  shell.start();
  chat.start();
  overview.start();
  context.start();
  autoUi.start();
  keys = createKeysController({
    $, el, doc: document, shell, theme,
    openView,
    showAll: () => dashboard.showAll(),
    openSettings: () => shell.openLastSettings(),
    openWo: openWoPane,
    openProject: (p) => dashboard.pickProject(p.name, p.distro),
    openAllProjects: () => dashboard.pickProject(""),
    openNewWo,
    readLimits: () => shell.readLimits(),
    setTheme: (mode) => {
      theme.setMode(mode);
      toasts.ok(`Đã đổi giao diện: ${THEME_LABELS[mode] ?? mode}.`);
    },
    quitApp: () => run(quitApp),
    getWork: () => ({ wos: dashboard.wos(), projects: dashboard.projects() }),
    onOverlayClose: (info) => chat?.onOverlayClose?.(info),
  });
  keys.start();
  for (const b of document.querySelectorAll("[data-view]")) {
    b.onclick = (event) => {
      if (b.getAttribute?.("aria-disabled") === "true") return;
      if (b.tagName === "A") {
        if (!isPlainLinkClick(event)) return;
        event?.preventDefault?.();
      }
      if (event?.target && event.target !== b && event.target.closest?.("button, a")) return;
      // "Tất cả WO" ở khung trái bỏ lọc dự án.
      if (b.dataset.view === "wo") dashboard.showAll();
      return openView(b.dataset.view);
    };
  }
  // Nút và bộ hỏi sẵn sàng ngay, không chờ màn đầu tải xong.
  alertsTimer = setInterval(refreshAlerts, 30000);
  await notifier.sync().catch(() => {});
  void refreshLimits({ open: true });
  document.addEventListener("visibilitychange", () => { if (!document.hidden && !quitting) void refreshLimits({ open: true }); });
  void openView(startView, { focus: false });
  await dashboard.start();
}

run(init);
