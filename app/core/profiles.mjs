// WP-06: lược đồ hồ sơ kết nối 28 trường (ADR mục 4), bộ kiểm tra, tách di động / riêng máy, export và import.
// Không trường nào được chứa mật khẩu, token hay API key: có bộ quét "chuỗi giống khóa" ở mọi giá trị.

export const SCHEMA_VERSION = 1;

export const PROVIDERS = ["google", "anthropic", "openai", "local", "other"];
export const CONNECTION_TYPES = ["external_app", "acp", "pty_cli", "local_openai_compatible", "headless_cli", "api_key"];
// Kiểu có trong lược đồ nhưng tắt mặc định trong V1.1 (ADR mục 4, QĐ-10).
// A21 mở hẹp riêng api_key chỉ cho 2 ghế rà (openai, anthropic), roles=["auditor"], auth_mode="os_keyring_ref", contract_tier="api".
export const DISABLED_CONNECTION_TYPES = ["headless_cli", "api_key"];
export const API_KEY_ALLOWED_PROVIDERS = Object.freeze(["openai", "anthropic"]);
export const API_KEY_ALLOWED_ROLES = Object.freeze(["auditor"]);
export const API_KEY_ALLOWED_DATA_CLASSES = Object.freeze(["INTERNAL_SANITIZED"]);
export const AUTH_MODES = ["native_login", "os_keyring_ref", "none"];
export const AUTH_STATUSES = ["authorized", "expired", "unknown"];
export const CONTRACT_TIERS = ["consumer", "business", "local", "api"];
export const DATA_CLASSES = ["PROHIBITED", "RESTRICTED", "BUSINESS_CONFIDENTIAL", "INTERNAL_SANITIZED"];
export const ROLES = ["a00_seat", "lead_writer", "auditor", "executor_headless"];
export const QUOTA_STATUSES = ["AVAILABLE", "COOLDOWN_UNTIL", "UNKNOWN"];
export const BUILTIN_TOOLS = ["disabled", "readonly", "default"];
export const WORKDIR_POLICIES = ["app_seat_dir"];

// scope: "portable" = di động (export được), "machine" = riêng máy (không bao giờ export).
// ADR mục 4: "contract_tier, allowed_data_classes, roles" di động.
export const FIELDS = [
  { name: "profile_id", group: "Nhận diện", scope: "portable", type: "id", required: true },
  { name: "display_name", group: "Nhận diện", scope: "portable", type: "string", required: true },
  { name: "provider", group: "Nhận diện", scope: "portable", type: "enum", values: PROVIDERS, required: true },
  { name: "enabled", group: "Nhận diện", scope: "portable", type: "boolean", required: true },
  { name: "connection_type", group: "Kết nối", scope: "portable", type: "enum", values: CONNECTION_TYPES, required: true },
  { name: "command", group: "Kết nối", scope: "machine", type: "string" },
  { name: "args", group: "Kết nối", scope: "machine", type: "string[]" },
  { name: "endpoint_url", group: "Kết nối", scope: "machine", type: "url" },
  { name: "workdir_policy", group: "Kết nối", scope: "machine", type: "enum", values: WORKDIR_POLICIES },
  { name: "run_as", group: "Kết nối", scope: "machine", type: "string" },
  { name: "model_id", group: "Model", scope: "portable", type: "string" },
  { name: "effort", group: "Model", scope: "portable", type: "string" },
  { name: "auth_mode", group: "Xác thực", scope: "portable", type: "enum", values: AUTH_MODES, required: true },
  { name: "account_alias", group: "Xác thực", scope: "machine", type: "string" },
  { name: "auth_status", group: "Xác thực", scope: "machine", type: "enum", values: AUTH_STATUSES },
  { name: "contract_tier", group: "Chính sách", scope: "portable", type: "enum", values: CONTRACT_TIERS, required: true },
  { name: "allowed_data_classes", group: "Chính sách", scope: "portable", type: "enum[]", values: DATA_CLASSES, required: true },
  { name: "roles", group: "Chính sách", scope: "portable", type: "enum[]", values: ROLES, required: true },
  { name: "qualification_ref", group: "Điều kiện", scope: "portable", type: "string" },
  { name: "terms_ref", group: "Điều kiện", scope: "portable", type: "string" },
  { name: "terms_recheck_at", group: "Điều kiện", scope: "portable", type: "date" },
  { name: "overage_guard_checked_at", group: "Điều kiện", scope: "portable", type: "date" },
  { name: "quota_status", group: "Quota", scope: "machine", type: "enum", values: QUOTA_STATUSES },
  { name: "quota_observed_at", group: "Quota", scope: "machine", type: "datetime" },
  { name: "quota_source", group: "Quota", scope: "machine", type: "string" },
  { name: "cooldown_until", group: "Quota", scope: "machine", type: "datetime" },
  { name: "builtin_tools", group: "An toàn", scope: "portable", type: "enum", values: BUILTIN_TOOLS, required: true },
  { name: "kill_switch", group: "An toàn", scope: "portable", type: "boolean", required: true },
];

export const PORTABLE_FIELDS = FIELDS.filter((f) => f.scope === "portable").map((f) => f.name);
export const MACHINE_FIELDS = FIELDS.filter((f) => f.scope === "machine").map((f) => f.name);
const BY_NAME = new Map(FIELDS.map((f) => [f.name, f]));

// Mẫu chuỗi giống khóa/bí mật (V-07). Thà chặn nhầm còn hơn lọt.
// WO-SEC-1 F7: mẫu JWT chỉ thử ở "eyJ" đầu tiên của mỗi đoạn (các "eyJ" sau trong đoạn chỉ khớp khi cái đầu đã khớp) để tuyến tính.
export const SECRET_PATTERNS = [
  /sk-[A-Za-z0-9_-]{16,}/, /sk-ant-[A-Za-z0-9_-]{8,}/, /AIza[0-9A-Za-z_-]{20,}/, /gh[pousr]_[A-Za-z0-9]{20,}/,
  /xox[abpr]-[A-Za-z0-9-]{10,}/, /AKIA[0-9A-Z]{16}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /(?=eyJ)(?<!eyJ[A-Za-z0-9_-]*?)eyJ[A-Za-z0-9_-]{10}[A-Za-z0-9_-]*\.[A-Za-z0-9_-]{10}[A-Za-z0-9_-]*\./,
  // Tên và mật khẩu trong URL: phần máy chủ hết ở / ? # \, dấu @ cuối của phần đó mới ngăn mật khẩu với tên máy.
  // Chỉ bắt đầu sau "://" mà lớp ký tự không chứa "/" nên tuyến tính.
  /(?<=:\/\/)[^\s\/?#\\"<>:]*:[^\s\/?#\\"<>]+@/,
  /(?:password|passwd|pwd|secret|token|api[_-]?key)\s*[:=]\s*\S+/i,
  /\b[A-Za-z0-9+/_-]{40}[A-Za-z0-9+/_-]*={0,2}\b/,
];
export const looksLikeSecret = (s) => typeof s === "string" && SECRET_PATTERNS.some((re) => re.test(s));

const ID_RE = /^[a-z0-9][a-z0-9_-]{1,63}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (s) => DATE_RE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);
const isDateTime = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}T/.test(s) && !Number.isNaN(Date.parse(s));

function checkValue(f, v) {
  switch (f.type) {
    case "id": return typeof v === "string" && ID_RE.test(v) ? null : "phai la chu thuong, so, '-' hoac '_' (2-64 ky tu)";
    case "string": return typeof v === "string" && v.length <= 500 ? null : "phai la chuoi <= 500 ky tu";
    case "boolean": return typeof v === "boolean" ? null : "phai la true/false";
    case "enum": return f.values.includes(v) ? null : `phai la mot trong: ${f.values.join(", ")}`;
    case "enum[]": return Array.isArray(v) && v.every((x) => f.values.includes(x)) && new Set(v).size === v.length ? null : `phai la danh sach khong trung, gom: ${f.values.join(", ")}`;
    case "string[]": return Array.isArray(v) && v.every((x) => typeof x === "string" && x.length <= 500) ? null : "phai la danh sach chuoi";
    case "url": { try { const u = new URL(v); return ["http:", "https:"].includes(u.protocol) ? null : "chi http/https"; } catch { return "URL khong hop le"; } }
    case "date": return typeof v === "string" && isDate(v) ? null : "phai la ngay YYYY-MM-DD";
    case "datetime": return isDateTime(v) ? null : "phai la thoi diem ISO 8601";
    default: return "kieu khong ho tro";
  }
}

function scanSecrets(name, v, errors) {
  const vals = Array.isArray(v) ? v : [v];
  for (const x of vals) if (looksLikeSecret(x)) errors.push({ field: name, message: "gia tri giong mat khau/token/khoa: khong duoc luu" });
}

// A21-c: kiểm tra điều kiện mở hẹp duy nhất cho kiểu api_key (chỉ 2 ghế rà openai/anthropic, vai duy nhất auditor, DPAPI os_keyring_ref).
export function isNarrowApiAuditorProfile(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj) || obj.connection_type !== "api_key") return false;
  if (!API_KEY_ALLOWED_PROVIDERS.includes(obj.provider)) return false;
  if (obj.auth_mode !== "os_keyring_ref") return false;
  if (obj.contract_tier !== "api") return false;
  if (!Array.isArray(obj.roles) || obj.roles.length !== 1 || obj.roles[0] !== "auditor") return false;
  if (!Array.isArray(obj.allowed_data_classes) || obj.allowed_data_classes.length === 0
      || !obj.allowed_data_classes.every((c) => API_KEY_ALLOWED_DATA_CLASSES.includes(c))) return false;
  if (obj.builtin_tools !== "disabled" && obj.builtin_tools !== "readonly") return false;
  return true;
}

// Kiểm một phần hồ sơ theo scope ("portable" | "machine" | "all"). Trả về danh sách lỗi (rỗng = hợp lệ).
export function validate(obj, scope = "all") {
  const errors = [];
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return [{ field: "", message: "ho so phai la object" }];
  const allowed = scope === "all" ? FIELDS : FIELDS.filter((f) => f.scope === scope);
  const allowedNames = new Set(allowed.map((f) => f.name));
  for (const k of Object.keys(obj)) {
    if (!allowedNames.has(k)) errors.push({ field: k, message: BY_NAME.has(k) ? `truong ${BY_NAME.get(k).scope === "machine" ? "rieng may" : "di dong"} khong thuoc phan nay` : "truong la (khong co trong luoc do 28 truong)" });
  }
  for (const f of allowed) {
    const v = obj[f.name];
    if (v === undefined || v === null || v === "") { if (f.required && scope !== "machine") errors.push({ field: f.name, message: "bat buoc" }); continue; }
    const e = checkValue(f, v);
    if (e) errors.push({ field: f.name, message: e });
    else scanSecrets(f.name, v, errors);
  }
  if (scope !== "machine" && obj.auth_mode === "os_keyring_ref" && obj.connection_type !== "api_key") {
    errors.push({ field: "auth_mode", message: "os_keyring_ref chi dung cho kieu api_key" });
  }
  if (scope !== "machine" && obj.connection_type === "api_key") {
    if (!API_KEY_ALLOWED_PROVIDERS.includes(obj.provider)) {
      errors.push({ field: "provider", message: "kieu api_key chi ho tro openai hoac anthropic" });
    }
    if (obj.auth_mode !== "os_keyring_ref") {
      errors.push({ field: "auth_mode", message: "kieu api_key bat buoc dung auth_mode 'os_keyring_ref'" });
    }
    if (obj.contract_tier !== "api") {
      errors.push({ field: "contract_tier", message: "kieu api_key bat buoc dung contract_tier 'api'" });
    }
    if (!Array.isArray(obj.roles) || obj.roles.length !== 1 || obj.roles[0] !== "auditor") {
      errors.push({ field: "roles", message: "kieu api_key chi duoc nhan vai duy nhat 'auditor'" });
    }
    if (!Array.isArray(obj.allowed_data_classes) || obj.allowed_data_classes.length === 0
        || !obj.allowed_data_classes.every((c) => API_KEY_ALLOWED_DATA_CLASSES.includes(c))) {
      errors.push({ field: "allowed_data_classes", message: "kieu api_key chi duoc nhan du lieu INTERNAL_SANITIZED" });
    }
    if (obj.builtin_tools === "default") {
      errors.push({ field: "builtin_tools", message: "kieu api_key khong duoc dung builtin_tools 'default'" });
    }
  }
  if (scope === "all" && obj.connection_type === "api_key") {
    if (obj.command) errors.push({ field: "command", message: "kieu api_key khong dung command" });
    if (Array.isArray(obj.args) && obj.args.length > 0) errors.push({ field: "args", message: "kieu api_key khong dung args" });
    if (obj.endpoint_url) errors.push({ field: "endpoint_url", message: "kieu api_key dung duong mang co dinh, khong nhan endpoint_url" });
  }
  return errors;
}

export function splitProfile(full) {
  const portable = {}, machine = {};
  for (const [k, v] of Object.entries(full)) {
    if (!BY_NAME.has(k)) continue;
    (BY_NAME.get(k).scope === "portable" ? portable : machine)[k] = v;
  }
  return { portable, machine };
}

export function defaultMachine() {
  return { workdir_policy: "app_seat_dir", auth_status: "unknown", quota_status: "UNKNOWN" };
}

// Export: chỉ phần di động, kiểm lại toàn bộ chuỗi kết quả không có trường riêng máy hay chuỗi giống khóa.
export function exportPortable(profiles) {
  const out = [];
  for (const p of profiles) {
    const { portable } = splitProfile(p);
    const errs = validate(portable, "portable");
    if (errs.length) throw new Error(`Ho so ${p.profile_id ?? "?"} khong export duoc: ${errs.map((e) => `${e.field}: ${e.message}`).join("; ")}`);
    out.push(Object.fromEntries(PORTABLE_FIELDS.filter((n) => portable[n] !== undefined).map((n) => [n, portable[n]])));
  }
  const text = JSON.stringify({ schema_version: SCHEMA_VERSION, kind: "orchestra-profiles-portable", profiles: out }, null, 2) + "\n";
  for (const name of MACHINE_FIELDS) if (text.includes(`"${name}"`)) throw new Error(`Export co truong rieng may: ${name}`);
  if (looksLikeSecret(text.replace(/"[a-z_]+":/g, ""))) throw new Error("Export co chuoi giong khoa");
  return text;
}

// Import: chỉ nhận file di động hợp lệ; từ chối mọi trường riêng máy hay trường lạ. Trả về danh sách hồ sơ đầy đủ (phần máy = mặc định).
export function importPortable(text) {
  let doc;
  try { doc = JSON.parse(text); } catch { throw new Error("File import khong phai JSON hop le"); }
  if (doc?.kind !== "orchestra-profiles-portable") throw new Error("File import khong phai file ho so Orchestra");
  if (doc.schema_version !== SCHEMA_VERSION) throw new Error(`Phien ban luoc do ${doc.schema_version} khong ho tro (can ${SCHEMA_VERSION})`);
  if (!Array.isArray(doc.profiles)) throw new Error("Thieu danh sach profiles");
  const ids = new Set();
  return doc.profiles.map((p, i) => {
    const errs = validate(p, "portable");
    if (errs.length) throw new Error(`Ho so thu ${i + 1}: ${errs.map((e) => `${e.field}: ${e.message}`).join("; ")}`);
    if (ids.has(p.profile_id)) throw new Error(`Trung profile_id: ${p.profile_id}`);
    ids.add(p.profile_id);
    return { ...p, ...defaultMachine() };
  });
}
