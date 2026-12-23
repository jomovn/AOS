// WP-09: Guard — kiểm tra trước khi mở ghế (ADR §3; V-03, V-04, V-05; REPORT D-03, D-04, D-07, D-08).
// Trả về { ok, reasons: [{code, message}], warnings: [...] }. Chỉ ghi TÊN biến môi trường, không bao giờ ghi giá trị.
import { billingDays } from "./policy-rules.mjs";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import {
  API_KEY_ALLOWED_DATA_CLASSES,
  API_KEY_ALLOWED_PROVIDERS,
  DISABLED_CONNECTION_TYPES,
  isNarrowApiAuditorProfile,
} from "./profiles.mjs";

// V-05 (4 biến của ADR) + mở rộng theo F-09c: biến bật billing/endpoint trả phí của ba CLI.
export const BILLING_ENV_VARS = [
  "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY",
  "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY",
  "AWS_BEARER_TOKEN_BEDROCK", "CODEX_API_KEY", "OPENAI_BASE_URL", "AZURE_OPENAI_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_GENAI_USE_VERTEXAI", "GOOGLE_CLOUD_PROJECT",
];

// V-03: tên file cấu hình/hook/MCP mà các CLI tự đọc từ thư mục làm việc.
// G1-04: không phân biệt hoa/thường (NTFS), so ở mọi cấp thư mục con.
export const SEAT_CONFIG_PATTERNS = [
  /^\.claude(\/|$)/i, /^\.claude\.json$/i, /^\.mcp\.json$/i, /^\.gemini(\/|$)/i, /^\.codex(\/|$)/i, /^\.agents?(\/|$)/i, /^\.vscode(\/|$)/i, /^\.cursor(\/|$)/i,
  /^\.antigravity(\/|$)/i, /^CLAUDE(\.local)?\.md$/i, /^AGENTS(\.override)?\.md$/i, /^GEMINI\.md$/i, /^\.env/i,
];
// G1-04: tên duy nhất app được sinh trong thư mục ghế (khớp seats.mjs seatFiles). Manifest liệt kê tên khác thì không tin.
export const MANAGED_SEAT_FILES = ["CLAUDE.md", "AGENTS.md", "GEMINI.md", ".mcp.json"];
// G1-04: manifest nằm NGOÀI thư mục ghế (ghế không tự ghi được), trong seatsRoot/.manifests/<id>.json.
export const SEAT_MANIFEST = ".orchestra-seat.json";
export const manifestPath = (seatsRoot, id) => path.join(seatsRoot, ".manifests", `${id}.json`);
const isConfigPath = (rel) => { const parts = rel.split("/"); return parts.some((_, i) => SEAT_CONFIG_PATTERNS.some((re) => re.test(parts.slice(i).join("/")))); };
export const RECHECK_DAYS = 30;
export const WARN_DAYS = 7;

const DAY = 86400000;
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

export function isLoopbackUrl(u) {
  try {
    const url = new URL(u);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    const h = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    return h === "localhost" || h === "::1" || /^127(\.\d{1,3}){3}$/.test(h);
  } catch { return false; }
}

export function loadPins(file) { return JSON.parse(readFileSync(file, "utf8")); }

export function checkEnv(env) {
  const keys = new Map(Object.keys(env).map((k) => [k.toUpperCase(), k]));
  // R2-06: có mặt là chặn, kể cả giá trị rỗng (một số CLI đổi hành vi chỉ vì biến tồn tại).
  return BILLING_ENV_VARS.filter((v) => keys.has(v))
    .map((v) => ({ code: "ENV_BILLING", message: `Moi truong co bien ${v}: co the chuyen sang billing API tra phi. Xoa bien nay roi mo lai.` }));
}

// V-04 (G1-02, G1-03): mỗi provider có một hoặc nhiều nhóm cờ phải pin. Chỉ xét cờ đứng trước '--';
// mỗi nhóm đúng một lần; tham số cấm so không phân biệt hoa/thường, ở mọi đoạn quanh '='.
const flagName = (a) => (a.startsWith("--") ? a.split("=")[0].toLowerCase() : a);
export function pinGroups(pin) { return pin.flags ?? [{ names: [pin.flag], allowed: pin.allowed }]; }

// WO-SEC-1 F1: tham số bật lại kết nối tài khoản của Codex. Dùng chung cho checkModePin, buildArgv và external_app (chỉ hãng openai).
// Cờ ngắn của Codex phân biệt hoa thường: -c là --config, -C là thư mục làm việc.
const CODEX_DENIED_CONFIG = new Set(["features", "profile", "profiles", "mcp_servers"]);
function codexConfigRoot(value) {
  const key = value.split("=")[0];
  if (key.includes("\\")) return "\\"; // khóa có mã thoát TOML: không đoán nghĩa, coi như bị cấm
  return key.split(".")[0].replace(/["']/g, "").trim().toLowerCase();
}
// Trả danh sách tham số bị cấm để hiện cho Owner; với -c/--config chỉ nêu khóa gốc, không nêu giá trị.
export function codexDeniedArgs(args) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const a = String(args[i]), low = a.toLowerCase();
    // G4: sau '--' là chữ của lời nhắc, không còn cờ. '--' đứng ngay sau -c/--config có thể là giá trị của cờ đó nên chưa dừng.
    if (a === "--" && !/^(?:-c|--config)$/i.test(String(args[i - 1] ?? ""))) break;
    const separate = a === "-c" || low === "--config";
    let value = null;
    if (separate) value = String(args[i + 1] ?? "");
    else if (low.startsWith("--config=")) value = a.slice("--config=".length);
    else if (a.startsWith("-c")) value = a.slice(2).replace(/^\s*=/, "");
    const root = value === null ? null : codexConfigRoot(value);
    if (root === "\\" || CODEX_DENIED_CONFIG.has(root)) {
      out.push(`${low.startsWith("--") ? "--config" : "-c"} ${root}`);
      if (separate) i++;
    } else if (/^--(enable|profile)(=|$)/.test(low) || low.startsWith("--remote") || a.startsWith("-p") || low.includes("features.")) out.push(a);
  }
  return out;
}

// WO-SEC-1 G3: Codex chạy thẳng trên Windows đọc cấu hình và dịch vụ ngoài vùng app kiểm được (tầng hệ thống, requirements.toml,
// prompt-input chỉ có trong máy công ty), nên không mở. Dùng ở runGuard và SeatManager; hãng khác không đổi.
export function checkCodexExternal(profile) {
  if (profile.provider !== "openai" || profile.connection_type !== "external_app") return [];
  return [{ code: "CODEX_EXTERNAL_APP", message: "Ghế Codex chạy thẳng trên Windows (external_app) nằm ngoài cấu hình an toàn của app nên không mở được. Hãy dùng ghế Codex trong máy công ty." }];
}

export function checkModePin(profile, pins) {
  const out = [];
  const args = (profile.args ?? []).map(String);
  const deny = pins.deny_args.map((d) => d.toLowerCase());
  if (profile.provider === "openai") {
    for (const a of codexDeniedArgs(args)) out.push({ code: "MODE_DENIED_ARG", message: `Tham số '${a}' bật hoặc sửa tính năng, hồ sơ cấu hình hay MCP của Codex, không được dùng.` });
  }
  for (const a of args) {
    const low = a.toLowerCase(), segs = low.split("=");
    const hit = deny.find((d) => low === d || segs.includes(d) || low.startsWith(`${d}=`));
    if (hit) out.push({ code: "MODE_DENIED_ARG", message: `Tham so '${a}' mo rong quyen cua CLI, khong duoc dung.` });
  }
  if (pins.no_cli_types.includes(profile.connection_type)) return out;
  if (!profile.command) out.push({ code: "NO_COMMAND", message: "Chua co duong dan chuong trinh (command) tren may nay." });
  const pin = pins.pins[profile.provider];
  if (!pin) { out.push({ code: "MODE_NO_RULE", message: `Chua co quy tac mode pin cho provider '${profile.provider}'.` }); return out; }
  if (pin.verified !== true) out.push({ code: "MODE_RULE_UNVERIFIED", message: `Quy tac mode pin cua '${profile.provider}' chua doi chieu tai lieu chinh thuc.` });
  const end = args.indexOf("--");
  const head = end === -1 ? args : args.slice(0, end);
  for (const g of pinGroups(pin)) {
    const names = g.names.map((n) => (n.startsWith("--") ? n.toLowerCase() : n));
    const values = [];
    for (let i = 0; i < head.length; i++) {
      const a = head[i];
      if (!names.includes(flagName(a))) continue;
      values.push(a.startsWith("--") && a.includes("=") ? a.slice(a.indexOf("=") + 1) : head[i + 1]);
    }
    const label = `${g.names.join("|")} <${g.allowed.join("|")}>`;
    if (values.length === 0) out.push({ code: "MODE_NOT_PINNED", message: `Thieu mode pin: args phai co '${label}' (truoc '--').` });
    else if (values.length > 1) out.push({ code: "MODE_PIN_REPEATED", message: `Co mode pin '${g.names[0]}' xuat hien ${values.length} lan; chi duoc mot lan.` });
    else if (!g.allowed.includes(values[0])) out.push({ code: "MODE_NOT_ALLOWED", message: `Mode '${values[0]}' khong nam trong danh sach cho phep (${g.allowed.join(", ")}).` });
  }
  return out;
}

function walk(dir, base = dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    const rel = path.relative(base, full).split(path.sep).join("/");
    const st = lstatSync(full);
    if (st.isSymbolicLink()) { out.push({ rel, link: true }); continue; }
    if (st.isDirectory()) { out.push({ rel, dir: true }); walk(full, base, out); } else out.push({ rel, file: full });
  }
  return out;
}

// G1-04(3): file cấu hình CLI ở thư mục cha (CLI dò ngược lên cây thư mục). Ở thư mục home chỉ xét file,
// vì ~/.claude, ~/.codex, ~/.gemini là cấu hình cấp người dùng (Owner tự kiểm, backlog G1-11).
function checkAncestors(seatsRoot, ancestorLimit) {
  const out = [];
  const home = path.resolve(os.homedir()).toLowerCase();
  const stop = ancestorLimit ? path.resolve(ancestorLimit).toLowerCase() : null;
  let dir = path.resolve(seatsRoot);
  for (;;) {
    const isHome = dir.toLowerCase() === home;
    let entries = [];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { /* không đọc được thì bỏ qua cấp này */ }
    for (const e of entries) {
      if (isHome && (e.isDirectory() || /^\.claude\.json$/i.test(e.name))) continue;
      if (dir === path.resolve(seatsRoot) && e.name === ".manifests") continue;
      if (dir === path.resolve(seatsRoot) && e.isDirectory() && !e.name.startsWith(".")) continue; // các thư mục ghế, kiểm riêng
      if (SEAT_CONFIG_PATTERNS.some((re) => re.test(e.isDirectory() ? `${e.name}/` : e.name)))
        out.push({ code: "SEAT_PARENT_CONFIG", message: `Thu muc cha cua vung ghe co file cau hinh CLI: ${path.join(dir, e.name)}. Chuyen thu muc du lieu ra ngoai.` });
    }
    if (stop && dir.toLowerCase() === stop) break;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return out;
}

// V-03: thư mục ghế phải nằm trong seatsRoot, không phải liên kết, và mọi file cấu hình phải đúng như app đã sinh
// (manifest ngoài thư mục ghế + đúng tên trong MANAGED_SEAT_FILES + hash). Thư mục cha không được có cấu hình CLI.
export function checkSeatDir(seatDir, seatsRoot, { ancestorLimit } = {}) {
  const out = [];
  if (!existsSync(seatDir)) return [{ code: "SEAT_DIR_MISSING", message: "Thu muc ghe chua duoc app cap." }];
  const root = realpathSync(seatsRoot);
  if (lstatSync(seatDir).isSymbolicLink() || !realpathSync(seatDir).startsWith(root + path.sep)) return [{ code: "SEAT_DIR_OUTSIDE", message: "Thu muc ghe nam ngoai vung app cap hoac la lien ket." }];
  let manifest = { files: {} };
  const mf = manifestPath(seatsRoot, path.basename(seatDir));
  // R3-01: thư mục .manifests và file manifest không được là liên kết; manifest không được có hard link khác.
  try { if (lstatSync(path.dirname(mf)).isSymbolicLink()) out.push({ code: "SEAT_LINK", message: "Thu muc .manifests la lien ket." }); } catch { /* chưa có */ }
  try { const st = lstatSync(mf); if (st.isSymbolicLink() || st.nlink > 1) out.push({ code: "SEAT_LINK", message: "File manifest la lien ket hoac co hard link." }); } catch { /* chưa có */ }
  if (existsSync(mf)) { try { manifest = JSON.parse(readFileSync(mf, "utf8")); } catch { out.push({ code: "SEAT_MANIFEST_BAD", message: "Manifest thu muc ghe hong." }); } }
  for (const name of Object.keys(manifest.files ?? {})) {
    if (!MANAGED_SEAT_FILES.includes(name)) out.push({ code: "SEAT_MANIFEST_NAME", message: `Manifest liet ke file khong do app sinh: ${name}` });
  }
  for (const e of walk(seatDir)) {
    if (e.link) { out.push({ code: "SEAT_LINK", message: `Co lien ket trong thu muc ghe: ${e.rel}` }); continue; }
    if (e.dir || !isConfigPath(e.rel)) continue;
    const expected = MANAGED_SEAT_FILES.includes(e.rel) ? manifest.files?.[e.rel] : undefined;
    if (!expected) out.push({ code: "SEAT_FOREIGN_CONFIG", message: `File cau hinh la trong thu muc ghe: ${e.rel}` });
    else if (sha256(readFileSync(e.file)) !== expected) out.push({ code: "SEAT_CONFIG_CHANGED", message: `File cau hinh bi sua sau khi app sinh: ${e.rel}` });
  }
  out.push(...checkAncestors(seatsRoot, ancestorLimit));
  return out;
}

// D-04, sửa bởi A12 (Owner "duyệt A12", 2026-12-13): quá hạn tái kiểm điều khoản / công tắc overage CHỈ CẢNH BÁO, không chặn;
// còn <= WARN_DAYS thì cảnh báo. Thiếu ngày, ngày hỏng, ngày quá xa, ngày kiểm overage ở tương lai vẫn chặn. Chỉ model cục bộ thật (tier local + local_openai_compatible)
// mới được miễn (G1-05). Ngày hỏng hoặc ngày kiểm overage ở tương lai thì chặn.
export const isLocalTier = (p) => p.contract_tier === "local" && p.connection_type === "local_openai_compatible" && p.provider === "local";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const parseIsoDate = (s) => {
  if (typeof s !== "string" || !DATE_RE.test(s)) return NaN;
  const t = Date.parse(`${s}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === s ? t : NaN;
};
const day = (s) => parseIsoDate(String(s));
export function checkRecheck(profile, now = new Date()) {
  const reasons = [], warnings = [];
  if (isLocalTier(profile)) return { reasons, warnings };
  for (const f of ["terms_recheck_at", "overage_guard_checked_at"]) {
    if (profile[f] && Number.isNaN(day(profile[f]))) reasons.push({ code: "DATE_INVALID", message: `Ngay ${f} khong hop le (${profile[f]}).` });
  }
  if (reasons.length) return { reasons, warnings };
  if (profile.overage_guard_checked_at && day(profile.overage_guard_checked_at) > now.getTime()) reasons.push({ code: "OVERAGE_FUTURE", message: `Ngay kiem cong tac overage o tuong lai (${profile.overage_guard_checked_at}).` });
  if (!profile.terms_recheck_at) reasons.push({ code: "TERMS_NO_DATE", message: "Chua co ngay tai kiem dieu khoan (terms_recheck_at)." });
  else if (day(profile.terms_recheck_at) + DAY <= now.getTime()) warnings.push({ code: "TERMS_EXPIRED", message: `Da qua han tai kiem dieu khoan (${profile.terms_recheck_at}).` });
  else if (day(profile.terms_recheck_at) - now.getTime() > (RECHECK_DAYS + 1) * DAY) reasons.push({ code: "TERMS_TOO_FAR", message: `Ngay tai kiem dieu khoan qua xa (${profile.terms_recheck_at}); toi da ${RECHECK_DAYS} ngay ke tu hom nay.` });
  else if (day(profile.terms_recheck_at) - now.getTime() <= WARN_DAYS * DAY) warnings.push({ code: "TERMS_SOON", message: `Sap toi han tai kiem dieu khoan (${profile.terms_recheck_at}).` });
  if (!profile.overage_guard_checked_at) reasons.push({ code: "OVERAGE_NO_DATE", message: "Chua co ngay kiem cong tac overage." });
  else {
    const days = billingDays("sub_days") || RECHECK_DAYS;
    const due = day(profile.overage_guard_checked_at) + days * DAY;
    if (due + DAY <= now.getTime()) warnings.push({ code: "OVERAGE_EXPIRED", message: `Bang chung cong tac overage qua ${days} ngay (kiem ngay ${profile.overage_guard_checked_at}). Kiem lai roi cap nhat ngay.` });
    else if (due - now.getTime() <= WARN_DAYS * DAY) warnings.push({ code: "OVERAGE_SOON", message: "Sap toi han kiem lai cong tac overage." });
  }
  return { reasons, warnings };
}

export function checkPolicy(profile) {
  const out = [];
  if (profile.kill_switch) out.push({ code: "KILL_SWITCH", message: "Kill switch dang bat." });
  if (profile.contract_tier === "local" && !isLocalTier(profile)) out.push({ code: "TIER_LOCAL_MISMATCH", message: "contract_tier 'local' chi dung cho model cuc bo (provider local, local_openai_compatible)." });
  if (!profile.enabled) out.push({ code: "DISABLED", message: "Ho so dang tat." });
  if (profile.connection_type === "api_key") {
    if (!isNarrowApiAuditorProfile(profile)) {
      out.push({
        code: "TYPE_DISABLED",
        message: "Kieu ket noi 'api_key' chi mo hep cho ghe ra (auditor) cua openai/anthropic voi os_keyring_ref va contract_tier 'api'.",
      });
      if (!API_KEY_ALLOWED_PROVIDERS.includes(profile.provider)) {
        out.push({ code: "API_KEY_PROVIDER", message: "Ghe api_key chi ho tro hai hang openai va anthropic." });
      }
      if (!Array.isArray(profile.roles) || profile.roles.length !== 1 || profile.roles[0] !== "auditor") {
        out.push({ code: "API_KEY_ROLE_ONLY_AUDITOR", message: "Ghe api_key chi duoc nhan vai duy nhat 'auditor' (cam coder, pl, ghe chat)." });
      }
      if (profile.auth_mode !== "os_keyring_ref") {
        out.push({ code: "API_KEY_AUTH_MODE", message: "Ghe api_key bat buoc dung auth_mode 'os_keyring_ref' (DPAPI CurrentUser)." });
      }
      if (profile.contract_tier !== "api") {
        out.push({ code: "API_KEY_CONTRACT_TIER", message: "Ghe api_key bat buoc dung contract_tier 'api'." });
      }
      const allowedCls = profile.allowed_data_classes ?? [];
      if (!Array.isArray(allowedCls) || allowedCls.length === 0 || !allowedCls.every((c) => API_KEY_ALLOWED_DATA_CLASSES.includes(c))) {
        out.push({ code: "API_KEY_DATA_CLASS", message: "Ghe api_key chi nhan du lieu INTERNAL_SANITIZED (khong nhan lop cao hon)." });
      }
    }
    if (profile.command) {
      out.push({ code: "API_KEY_NO_COMMAND", message: "Ghe api_key khong chay chuong trinh CLI (command phai trong)." });
    }
    if (Array.isArray(profile.args) && profile.args.length > 0) {
      out.push({ code: "API_KEY_NO_ARGS", message: "Ghe api_key khong nhan tham so dong lenh (args)." });
    }
    if (profile.endpoint_url) {
      out.push({ code: "API_KEY_NO_ENDPOINT", message: "Ghe api_key dung duong mang co dinh, khong nhan endpoint_url tuy chon." });
    }
  } else if (DISABLED_CONNECTION_TYPES.includes(profile.connection_type)) {
    out.push({ code: "TYPE_DISABLED", message: `Kieu ket noi '${profile.connection_type}' tat trong V1.1.` });
  }
  const classes = profile.allowed_data_classes ?? [];
  if (classes.includes("PROHIBITED")) out.push({ code: "CLASS_PROHIBITED", message: "Khong ghe nao duoc nhan du lieu PROHIBITED." });
  if (classes.includes("RESTRICTED") && profile.connection_type !== "local_openai_compatible") out.push({ code: "CLASS_RESTRICTED", message: "Du lieu RESTRICTED chi di qua model cuc bo (local_openai_compatible)." });
  if (profile.contract_tier === "consumer" && classes.includes("BUSINESS_CONFIDENTIAL")) out.push({ code: "CLASS_CONSUMER_CONFIDENTIAL", message: "Goi tieu dung (consumer) khong nhan du lieu BUSINESS_CONFIDENTIAL." });
  if (profile.contract_tier === "api" && profile.connection_type === "external_app") out.push({ code: "TIER_API_EXTERNAL", message: "contract_tier 'api' khong dung cho app goc (external_app); V1.1 khong dung API tra phi." });
  if (profile.connection_type === "local_openai_compatible" && !isLoopbackUrl(profile.endpoint_url)) out.push({ code: "ENDPOINT_NOT_LOOPBACK", message: "endpoint_url cua model cuc bo phai la 127.0.0.1, localhost hoac ::1." });
  if (profile.builtin_tools === "default") out.push({ code: "TOOLS_DEFAULT", message: "builtin_tools 'default' chua duoc phep o V1.1; chon disabled hoac readonly." });
  return out;
}

// Hồ sơ thuê bao WSL có model cụ thể được ưu tiên. Thiếu hồ sơ hoặc có nhiều hồ sơ cùng mức thì không cấp dữ liệu.
export function projectDataRecipient(profiles, { provider, model, env = process.env }) {
  if (typeof model !== "string" || !model || (provider === "openai" && env.ORCHESTRA_LOCK_CODEX_SEAT === "1")) return null;
  const candidates = profiles.filter((profile) => profile.provider === provider && profile.connection_type === "pty_cli"
    && profile.auth_mode === "native_login" && profile.contract_tier === "consumer");
  const exact = candidates.filter((profile) => profile.model_id === model);
  const matching = exact.length ? exact : candidates.filter((profile) => !profile.model_id);
  const profile = matching[0];
  if (matching.length !== 1 || checkPolicy(profile).length || profile.kill_switch !== false
      || !Array.isArray(profile.allowed_data_classes)) return null;
  return { transport: "wsl_subscription", provider, model, profile_id: profile.profile_id,
    allowed_data_classes: [...profile.allowed_data_classes].sort() };
}

// R2-02: chương trình phải (1) có đường dẫn thực tên đúng danh sách chính thức của provider, (2) được Owner xác nhận
// trên máy này (đường dẫn thực + SHA-256), (3) không đổi từ lúc xác nhận. Hash có bộ nhớ đệm theo (đường dẫn, cỡ, mtime).
export function loadExeRules(file) { return JSON.parse(readFileSync(file, "utf8")); }
const exeCache = new Map();
// R3-03: fresh = bỏ bộ đệm, đọc và hash lại cả file (dùng ngay trước khi chạy và khi Owner xác nhận).
function identify(file, { fresh = false } = {}) {
  const real = realpathSync(file);
  const st = statSync(real);
  const key = `${real}|${st.size}|${st.mtimeMs}`;
  if (fresh || !exeCache.has(key)) exeCache.set(key, sha256(readFileSync(real)));
  return { realpath: real, sha256: exeCache.get(key), size: st.size };
}
// R3-07: xác nhận chỉ có giá trị trên đúng máy và người dùng Windows đã xác nhận.
export function checkExecutable(profile, { exeRules, confirmed, identity, fresh = false }) {
  if (!profile.command) return [];
  const rule = exeRules.providers?.[profile.provider];
  if (!rule) return [{ code: "EXE_NO_RULE", message: `Chua co danh sach chuong trinh chinh thuc cho provider '${profile.provider}'.` }];
  let id;
  try { id = identify(profile.command, { fresh }); } catch { return [{ code: "EXE_MISSING", message: "Khong doc duoc file chuong trinh." }]; }
  const name = path.basename(id.realpath).toLowerCase();
  if (!rule.names.includes(name)) return [{ code: "EXE_NAME", message: `Chuong trinh '${name}' khong phai ban chinh thuc cua ${profile.provider} (${rule.names.join(", ")}).` }];
  const sameHost = !identity || (confirmed?.machine === identity.machine && confirmed?.user === identity.user);
  if (!confirmed || !sameHost || confirmed.provider !== profile.provider || confirmed.realpath.toLowerCase() !== id.realpath.toLowerCase()) return [{ code: "EXE_NOT_CONFIRMED", message: "Owner chua xac nhan chuong trinh nay tren may nay (man hinh Ket noi, nut 'Xac nhan chuong trinh')." }];
  if (confirmed.sha256 !== id.sha256) return [{ code: "EXE_CHANGED", message: "File chuong trinh da thay doi tu luc Owner xac nhan. Xac nhan lai." }];
  return [];
}
checkExecutable.identify = identify;

// R2-03, R3-04: ngày kiểm điều khoản/overage phải do Owner bấm xác nhận trên chính máy và tài khoản này (không tự tạo khi Lưu,
// không mang theo qua import). Xác nhận gắn provider, bậc hợp đồng, kiểu kết nối và account_alias: đổi bất kỳ thứ gì phải xác nhận lại.
export const ATTEST_FIELDS = ["provider", "contract_tier", "connection_type", "terms_recheck_at", "overage_guard_checked_at", "account_alias"];
export function checkAttest(profile, { attest, identity }) {
  if (isLocalTier(profile) || (!profile.terms_recheck_at && !profile.overage_guard_checked_at)) return [];
  const ok = attest && attest.machine === identity.machine && attest.user === identity.user
    && ATTEST_FIELDS.every((f) => (attest[f] ?? null) === (profile[f] ?? null));
  return ok ? [] : [{ code: "ATTEST_NOT_LOCAL", message: "Ngay kiem dieu khoan/overage chua duoc Owner xac nhan tren may va tai khoan nay (hoac ho so da doi). Kiem lai roi bam 'Xac nhan ngay kiem'." }];
}

// A20-a & C1201-01: chốt $0 và định danh gắn phiên (auth_epoch) cho cả tài khoản gốc lẫn tài khoản bổ sung (fail-closed).
const ACCOUNT_ID_RE = /^[a-z0-9][a-z0-9-]{1,31}$/;
const DISTRO_IDENTITY_RE = /^[0-9a-f]{64}$/;
const ACCOUNT_PROVIDERS = new Set(["anthropic", "openai", "google"]);
const ISO_DATETIME_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/;

export const PROVIDER_NAME_VI = Object.freeze({ anthropic: "Claude", openai: "Codex", google: "Gemini" });
export const ATTEST_REASON_CODES = Object.freeze(new Set([
  "OWNER_ATTEST_MISSING", "OWNER_ATTEST_FUTURE", "OVERAGE_NO_DATE", "OVERAGE_FUTURE",
  "TERMS_NO_DATE", "TERMS_TOO_FAR", "TERMS_EXPIRED", "OVERAGE_EXPIRED",
  "DATE_INVALID", "ACCOUNT_ATTEST_MISSING",
  "ACCOUNT_ATTEST_HOST_MISMATCH", "ACCOUNT_ATTEST_MISMATCH", "ACCOUNT_AUTH_EPOCH_MISMATCH",
  "ATTEST_IDENTITY_MISSING", "LEGACY_REAUTH_REQUIRED",
]));
export const INTEGRITY_REASON_CODES = Object.freeze(new Set([
  "ACCOUNT_INVALID", "ACCOUNT_PROVIDER_INVALID", "ACCOUNT_IDENTITY_MISMATCH", "ACCOUNT_UID_MISMATCH",
]));
export const LEGACY_LOGIN_REVOKE_REASONS = Object.freeze(new Set(["logged_out", "reauth_pending", "paid_api"]));

export function unattestedAccountReason(provider, distro) {
  const name = PROVIDER_NAME_VI[provider] ?? String(provider ?? "");
  return distro
    ? `Tài khoản ${name} trên máy ${distro} chưa được xác nhận $0`
    : `Tài khoản ${name} chưa được xác nhận $0`;
}

export function isAttestationBlocked(guardResult) {
  if (!guardResult || guardResult.ok) return false;
  const reasons = Array.isArray(guardResult.reasons) ? guardResult.reasons : [];
  if (reasons.some((r) => r?.code === "AUTH_NOT_LOGGED_IN" || INTEGRITY_REASON_CODES.has(r?.code))) {
    return false;
  }
  return reasons.some((r) => ATTEST_REASON_CODES.has(r?.code));
}

export function parseIsoDateTime(s) {
  if (typeof s !== "string") return NaN;
  const m = ISO_DATETIME_RE.exec(s);
  if (!m) return NaN;
  const [, datePart, hh, mm, ss, , tz] = m;
  if (Number.isNaN(parseIsoDate(datePart)) || Number(hh) > 23 || Number(mm) > 59 || Number(ss) > 59) return NaN;
  if (tz !== "Z" && (Number(tz.slice(1, 3)) > 23 || Number(tz.slice(4, 6)) > 59)) return NaN;
  return Date.parse(s);
}

export function checkAccountGuard(account, {
  env = process.env, local = null, attest = undefined, identity = null, legacyRevoked = false, strictExpiry = false,
  expectedDistroIdentity = undefined, expectedUid = undefined, expectedProvider = undefined, now = new Date(),
} = {}) {
  const reasons = [];
  const warnings = [];
  const push = (code, message) => reasons.push({ code, message });
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    return { ok: false, reasons: [{ code: "NOW_INVALID", message: "Thoi diem kiem tra khong hop le." }], warnings };
  }
  if (!account || typeof account !== "object" || Array.isArray(account)) {
    return { ok: false, reasons: [{ code: "ACCOUNT_INVALID", message: "Ban ghi tai khoan khong hop le." }], warnings };
  }
  const nowMs = now.getTime();
  const checkDt = (val, field, futureCode, missingCode) => {
    if (val === undefined || val === null || val === "") {
      if (missingCode) push(missingCode, `Thieu ${field} cho phien hien tai.`);
      return;
    }
    const ms = parseIsoDateTime(val);
    if (Number.isNaN(ms)) push("DATE_INVALID", `Thoi diem ${field} khong hop le (${val}).`);
    else if (ms > nowMs) push(futureCode, `Thoi diem ${field} o tuong lai (${val}).`);
  };
  if (typeof account.account_id !== "string" || !ACCOUNT_ID_RE.test(account.account_id)) push("ACCOUNT_INVALID", "Ma tai khoan (account_id) khong hop le.");
  if (typeof account.provider !== "string" || !ACCOUNT_PROVIDERS.has(account.provider)) push("ACCOUNT_PROVIDER_INVALID", "Hang (provider) cua tai khoan khong hop le.");
  if (typeof account.distro_identity !== "string" || !DISTRO_IDENTITY_RE.test(account.distro_identity)) push("ACCOUNT_IDENTITY_MISMATCH", "Thieu hoac sai dinh danh may cong ty (distro_identity).");
  if (!Number.isInteger(account.uid) || account.uid <= 0 || (account.origin === "ao_managed" && account.uid < 1001)) push("ACCOUNT_UID_MISMATCH", "UID cua tai khoan khong hop le.");
  if (!Number.isInteger(account.auth_epoch) || account.auth_epoch < 1) push("ACCOUNT_AUTH_EPOCH_MISMATCH", "Phien xac thuc (auth_epoch) khong hop le.");
  if (account.kill_switch !== false) push("KILL_SWITCH", "Kill switch cua tai khoan dang bat.");
  if (account.enabled !== true) push("DISABLED", "Tai khoan dang tat.");
  if (account.origin === "legacy_seat" && legacyRevoked === true) {
    push("LEGACY_REAUTH_REQUIRED", "Tài khoản gốc vừa đổi phiên đăng nhập hoặc đăng xuất nên cần xác nhận lại $0 cho phiên mới.");
  }
  if (!env || typeof env !== "object" || Array.isArray(env)) push("ENV_INVALID", "Moi truong kiem tra V-05 khong hop le.");
  else reasons.push(...checkEnv(env));
  if (account.auth_state !== "logged_in") push("AUTH_NOT_LOGGED_IN", "Tai khoan chua o trang thai da dang nhap (logged_in) cho phien hien tai.");
  checkDt(account.auth_checked_at, "auth_checked_at", "AUTH_CHECKED_FUTURE", null);
  if (expectedDistroIdentity !== undefined
      && (typeof expectedDistroIdentity !== "string" || !DISTRO_IDENTITY_RE.test(expectedDistroIdentity) || account.distro_identity !== expectedDistroIdentity)) {
    push("ACCOUNT_IDENTITY_MISMATCH", "Dinh danh may cong ty cua tai khoan khong khop may dang kiem.");
  }
  if (expectedUid !== undefined && (!Number.isInteger(expectedUid) || expectedUid <= 0 || account.uid !== expectedUid)) {
    push("ACCOUNT_UID_MISMATCH", "UID tai khoan khong khop UID thuc trong may cong ty.");
  }
  if (expectedProvider !== undefined && account.provider !== expectedProvider) push("ACCOUNT_PROVIDER_MISMATCH", "Hang tai khoan khong khop hang yeu cau.");
  checkDt(account.owner_attested_at, "owner_attested_at", "OWNER_ATTEST_FUTURE", "OWNER_ATTEST_MISSING");
  const rc = checkRecheck({
    contract_tier: "consumer", connection_type: "pty_cli", provider: account.provider,
    terms_recheck_at: account.terms_recheck_at, overage_guard_checked_at: account.overage_guard_checked_at,
  }, now);
  reasons.push(...rc.reasons);
  if (strictExpiry) {
    for (const w of rc.warnings) {
      // A29 B11: đặt 0 ngày thì quá hạn chỉ là lời nhắc.
      if ((w.code === "TERMS_EXPIRED" || w.code === "OVERAGE_EXPIRED") && billingDays("sub_days")) reasons.push(w);
      else warnings.push(w);
    }
  } else {
    warnings.push(...rc.warnings);
  }

  const rec = attest !== undefined ? attest : (typeof local?.accountAttest === "function" ? local.accountAttest(account.account_id) : null);
  const idOk = Boolean(identity && typeof identity === "object"
    && typeof identity.machine === "string" && identity.machine.trim()
    && typeof identity.user === "string" && identity.user.trim());
  if (!idOk) push("ATTEST_IDENTITY_MISSING", "Thieu thong tin may va tai khoan Windows de doi chieu xac nhan cuc bo.");
  if (!rec || typeof rec !== "object" || Array.isArray(rec)) {
    push("ACCOUNT_ATTEST_MISSING", "Tai khoan chua duoc Owner xac nhan $0 va chu so huu tren may nay cho phien hien tai.");
  } else {
    if (idOk && (rec.machine !== identity.machine || rec.user !== identity.user)) {
      push("ACCOUNT_ATTEST_HOST_MISMATCH", "Xac nhan cuc bo khong thuoc may hoac tai khoan Windows hien tai.");
    }
    const checks = [
      ["account_id", "ACCOUNT_ATTEST_MISMATCH", "Ma tai khoan trong xac nhan cuc bo khong khop."],
      ["distro_identity", "ACCOUNT_IDENTITY_MISMATCH", "Dinh danh may cong ty trong xac nhan cuc bo khong khop."],
      ["uid", "ACCOUNT_UID_MISMATCH", "UID trong xac nhan cuc bo khong khop."],
      ["provider", "ACCOUNT_PROVIDER_MISMATCH", "Hang trong xac nhan cuc bo khong khop."],
      ["auth_epoch", "ACCOUNT_AUTH_EPOCH_MISMATCH", "Xac nhan $0 da het hieu luc vi phien dang nhap (auth_epoch) da thay doi. Can kiem dang nhap va xac nhan lai."],
    ];
    for (const [f, code, msg] of checks) {
      if (rec[f] !== account[f]) push(code, msg);
    }
    if (rec.owner_attested_at !== account.owner_attested_at
        || rec.overage_guard_checked_at !== account.overage_guard_checked_at
        || rec.terms_recheck_at !== account.terms_recheck_at) {
      push("ACCOUNT_ATTEST_MISMATCH", "Ngay kiem hoac dau xac nhan trong local-confirm.json lech so tai khoan.");
    }
  }
  return { ok: reasons.length === 0, reasons, warnings };
}

// C1201-01: một hàm kiểm xác nhận $0 dùng chung cho cả tài khoản gốc (kể cả chưa ánh xạ legacy_seat) lẫn tài khoản bổ sung.
export function checkSeatAttestation(account, {
  distro = null, provider = null, env = process.env, local = null, attest = undefined, identity = null,
  legacyRevoked = false, legacyRevokedReason = null, legacyObservedOut = false, legacyObservedIn = false, strictExpiry = false,
  expectedDistroIdentity = undefined, expectedUid = undefined, expectedProvider = undefined, now = new Date(),
} = {}) {
  if (account) {
    return checkAccountGuard(account, {
      env, local, attest, identity, legacyRevoked, strictExpiry,
      expectedDistroIdentity, expectedUid, expectedProvider, now,
    });
  }
  const reasons = [];
  const warnings = [];
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    return { ok: false, reasons: [{ code: "NOW_INVALID", message: "Thoi diem kiem tra khong hop le." }], warnings };
  }
  if (!env || typeof env !== "object" || Array.isArray(env)) {
    reasons.push({ code: "ENV_INVALID", message: "Moi truong kiem tra V-05 khong hop le." });
  } else {
    reasons.push(...checkEnv(env));
  }
  const revokedNeedsLogin = legacyRevoked === true && LEGACY_LOGIN_REVOKE_REASONS.has(legacyRevokedReason) && legacyObservedIn !== true;
  if (legacyObservedOut === true && !revokedNeedsLogin) {
    reasons.push({ code: "AUTH_NOT_LOGGED_IN", message: "Tai khoan goc chua dang nhap hoac dang cho dang nhap lai." });
  }
  if (legacyRevoked === true) {
    if (revokedNeedsLogin) {
      reasons.push({ code: "AUTH_NOT_LOGGED_IN", message: "Tai khoan goc chua dang nhap hoac dang cho dang nhap lai." });
    }
    reasons.push({ code: "LEGACY_REAUTH_REQUIRED", message: "Tài khoản gốc vừa đổi phiên đăng nhập hoặc đăng xuất nên cần xác nhận lại $0 cho phiên mới." });
  }
  const missingMsg = provider && distro
    ? unattestedAccountReason(provider, distro)
    : "Tài khoản gốc chưa được xác nhận $0";
  reasons.push(
    { code: "OWNER_ATTEST_MISSING", message: missingMsg },
    { code: "TERMS_NO_DATE", message: "Chua co ngay tai kiem dieu khoan (terms_recheck_at)." },
    { code: "OVERAGE_NO_DATE", message: "Chua co ngay kiem cong tac overage." },
    { code: "ACCOUNT_ATTEST_MISSING", message: "Tai khoan chua duoc Owner xac nhan $0 va chu so huu tren may nay cho phien hien tai." },
  );
  return { ok: false, reasons, warnings };
}

// exeRules/local/identity do app truyền vào (app luôn truyền); test đơn vị cũ không truyền thì bỏ qua hai kiểm tra đó.
// seatPending: thư mục ghế chưa được cấp (chưa mở lần nào) thì không quét, chỉ cảnh báo; GET không tạo thư mục (R2-01).
export function runGuard(profile, { env = process.env, pins, seatDir, seatsRoot, ancestorLimit, now = new Date(), exeRules, local, identity, seatPending = false, fresh = false }) {
  const rc = checkRecheck(profile, now);
  const embedded = profile.connection_type !== "local_openai_compatible" && profile.connection_type !== "api_key";
  const reasons = [
    ...checkPolicy(profile),
    ...checkCodexExternal(profile),
    ...checkEnv(env),
    ...checkModePin(profile, pins),
    ...rc.reasons,
    ...(exeRules && embedded && !pins.no_cli_types.includes(profile.connection_type) ? checkExecutable(profile, { exeRules, confirmed: local?.exe(profile.profile_id), identity, fresh }) : []),
    ...(local && identity ? checkAttest(profile, { attest: local.attest(profile.profile_id), identity }) : []),
    ...(embedded && !seatPending ? checkSeatDir(seatDir, seatsRoot, { ancestorLimit }) : []),
  ];
  const warnings = [...rc.warnings];
  if (embedded && seatPending) warnings.push({ code: "SEAT_PENDING", message: "Thu muc ghe se duoc app cap va quet khi bam Mo." });
  if (profile.quota_status === "COOLDOWN_UNTIL" && profile.cooldown_until && Date.parse(profile.cooldown_until) > now.getTime()) warnings.push({ code: "COOLDOWN", message: `Ghe dang nghi toi ${profile.cooldown_until}.` });
  return { ok: reasons.length === 0, reasons, warnings };
}
