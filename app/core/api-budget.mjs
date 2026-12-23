// A21-b: ví credit API (openai, anthropic), chốt phía hãng, bảng giá có hạn cứng, giữ chỗ SQLite và nút Tắt ngay.
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { assertApiProvider, assertIdentity, ciGet, fail, isPlainObject, readSafeJsonFile, safeStat } from "./api-keys.mjs";
import { parseIsoDate, RECHECK_DAYS, WARN_DAYS } from "./guard.mjs";
import { billingDays } from "./policy-rules.mjs";
import { LocalConfirm, currentIdentity } from "./local-confirm.mjs";
import { hasTypedSecret, makeRedactor, redactLog } from "./logfilter.mjs";
import { API_KEY_ALLOWED_PROVIDERS, SECRET_PATTERNS, looksLikeSecret } from "./profiles.mjs";

export const API_BUDGET_FILE = "api-budget.sqlite";
export const MAX_ROUNDS_PER_TURN = 5;
// A29 B11: số ngày do người dùng đặt; 0 là chỉ nhắc nên coi như mười năm.
const confirmDays = () => billingDays("api_days") || 3650;
export const DEFAULT_REGIONAL_SURCHARGE_MULTIPLIER = 1.1;
const BILLING_CONFIRM_WARN_DAYS = 2;
export const DEFAULT_PRICING_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "seatdefs", "api-pricing.json");

const MICRO_USD = 1_000_000;
const DAY_MS = 86_400_000;
const HEX_SHA256 = /^[0-9a-f]{64}$/;
const ISO_DT_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|([+-])(\d{2}):(\d{2}))$/;
const CLEAN_ID_RE = /^[\x21-\x7e]{1,128}$/;
// OpenAI co the tra dinh danh dang ten (vd. "cong-ty-x1y2z3") thay vi "org-..."; nhan ca hai, van phai khop dung tung ky tu.
// Duoi 40 ky tu vi bo loc khoa che moi chuoi tu 40 ky tu; dang ten khong nhan chuoi giong khoa cua hang khac.
const OPENAI_ORG_ID_RE = /^(?:org-[A-Za-z0-9][A-Za-z0-9_-]{0,34}|(?!(?:pk|rk|hf|gsk|xai|key|token|secret|api[-_]?key)[-_])(?![0-9a-f]{24,}$)[a-z0-9][a-z0-9_-]{2,38})$/;
const ANTHROPIC_ORG_WS_ID_RE = /^(?:(?:org|ws|wrkspc)[-_][A-Za-z0-9][A-Za-z0-9_-]{0,63}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const PERIOD_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SECRET_PREFIX_RE = /^sk[-_]/i;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const LIVE_SESSIONS = new Set();
const sha256Hex = (v) => createHash("sha256").update(v, "utf8").digest("hex");
const DEFAULT_REDACT = makeRedactor();

function defaultIsProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e?.code === "EPERM"; }
}

const remDays = (ms) => (ms <= 0 ? 0 : Math.ceil(ms / DAY_MS));
const ceilMicro = (v) => (!Number.isFinite(v) || v < 0 ? NaN : v === 0 ? 0 : Math.max(0, Math.ceil(v - Math.max(1e-12, Math.abs(v) * 1e-12))));
const microToUsd = (m) => (Number.isSafeInteger(m) ? Number((m / MICRO_USD).toFixed(6)) : 0);
const numOrNull = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const err = (httpStatus, code, msg, extra) => fail(code, msg, { httpStatus, ...extra });
const assertProvider = (p) => assertApiProvider(p, "BUDGET_PROVIDER", "Hang API khong hop le.", { httpStatus: 400 });

function assertClock(now) {
  const d = now();
  if (!(d instanceof Date) || !Number.isFinite(d.getTime())) throw err(500, "BUDGET_CLOCK", "Dong ho khong hop le.");
  return d;
}
function assertCleanId(val, label) {
  if (typeof val !== "string" || !CLEAN_ID_RE.test(val) || FORBIDDEN_KEYS.has(val)) throw err(400, "BUDGET_INVALID_INPUT", `${label} khong hop le.`);
  return val;
}
function isSecretLikeId(val, { liveKeys = [], keyFingerprints = [] } = {}) {
  if (typeof val !== "string" || !val) return false;
  if (SECRET_PREFIX_RE.test(val)) return true;
  if (SECRET_PATTERNS.slice(0, 10).some((re) => re.test(val)) || hasTypedSecret(val)) return true;
  if (liveKeys.some((k) => typeof k === "string" && k.length > 0 && (val === k || val.includes(k)))) return true;
  if (keyFingerprints.length && keyFingerprints.includes(sha256Hex(val))) return true;
  return false;
}
// D21-06: bat dung dang ma to chuc/workspace tung hang va tu choi chuoi giong khoa hoac trung khoa dang nap.
export function isValidOrgOrWorkspaceId(provider, val, secCtx = {}) {
  if (!API_KEY_ALLOWED_PROVIDERS.includes(provider) || typeof val !== "string" || FORBIDDEN_KEYS.has(val)) return false;
  const re = provider === "openai" ? OPENAI_ORG_ID_RE : ANTHROPIC_ORG_WS_ID_RE;
  return re.test(val) && !isSecretLikeId(val, secCtx);
}
function assertOrgOrWorkspaceId(provider, val, secCtx = {}) {
  if (!isValidOrgOrWorkspaceId(provider, val, secCtx)) {
    throw err(400, "BUDGET_INVALID_INPUT", "org_or_workspace_id sai dinh dang hoac giong khoa API.");
  }
  return val;
}
export function isValidPeriodId(val, secCtx = {}) {
  return typeof val === "string" && PERIOD_ID_RE.test(val) && !FORBIDDEN_KEYS.has(val) && !isSecretLikeId(val, secCtx);
}
function assertPeriodId(val, secCtx = {}) {
  if (!isValidPeriodId(val, secCtx)) {
    throw err(400, "BUDGET_INVALID_INPUT", "period_id sai dinh dang hoac giong khoa API.");
  }
  return val;
}
function isHttpsUrl(val) {
  if (typeof val !== "string" || !val.trim() || val.length > 512) return false;
  try { const u = new URL(val); return u.protocol === "https:" && Boolean(u.hostname); } catch { return false; }
}
function parseIsoDateTime(s) {
  const m = typeof s === "string" ? ISO_DT_RE.exec(s) : null;
  if (!m || Number.isNaN(parseIsoDate(m[1])) || Number(m[2]) > 23 || Number(m[3]) > 59 || Number(m[4] ?? 0) > 59) return NaN;
  if (m[5] !== "Z" && (Number(m[7]) > 14 || Number(m[8]) > 59 || (Number(m[7]) === 14 && Number(m[8]) > 0))) return NaN;
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? ms : NaN;
}
function parseDateOrDateTime(s, endOfDay = false) {
  if (typeof s !== "string") return null;
  const dMs = parseIsoDate(s);
  if (!Number.isNaN(dMs)) return { dateOnly: true, startMs: dMs, ms: endOfDay ? dMs + DAY_MS : dMs };
  const ms = parseIsoDateTime(s);
  if (Number.isNaN(ms)) return null;
  const d = new Date(ms);
  return { dateOnly: false, startMs: Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()), ms };
}
function toMicro(usd, { min = 0, max = 100_000, ceil = false, label = "so tien USD" } = {}) {
  if (typeof usd !== "number" || !Number.isFinite(usd) || usd < min || usd > max) throw err(400, "BUDGET_INVALID_INPUT", `${label} khong hop le.`);
  const raw = ceil ? Math.max(0, Math.ceil(usd * MICRO_USD - 1e-9)) : Math.floor(usd * MICRO_USD + 1e-9);
  if (!Number.isSafeInteger(raw) || (!ceil && raw < Math.floor(min * MICRO_USD))) throw err(400, "BUDGET_INVALID_INPUT", `${label} vuot pham vi.`);
  return raw;
}

function validateBillingGuardInput(provider, guard) {
  if (!isPlainObject(guard)) throw err(400, "BUDGET_BILLING_GUARD", "Thieu xac nhan chot phia hang.");
  const keys = Object.keys(guard);
  if (provider === "openai") {
    if (!keys.every((k) => k === "no_payment_method") || typeof guard.no_payment_method !== "boolean") {
      throw err(400, "BUDGET_BILLING_GUARD", "Xac nhan OpenAI chi nhan no_payment_method (boolean).");
    }
    if (!guard.no_payment_method) throw err(409, "BUDGET_BILLING_GUARD", "Chot OpenAI chua dat.");
    return { no_payment_method: true };
  }
  const allowed = ["no_card_attached", "auto_reload_off", "purchased_credit_zero"];
  if (!keys.every((k) => allowed.includes(k)) || keys.some((k) => typeof guard[k] !== "boolean")) {
    throw err(400, "BUDGET_BILLING_GUARD", "Xac nhan Claude sai truong hoac kieu.");
  }
  const norm = Object.fromEntries(allowed.map((k) => [k, guard[k] === true]));
  if (!norm.no_card_attached && !(norm.auto_reload_off && norm.purchased_credit_zero)) {
    throw err(409, "BUDGET_BILLING_GUARD", "Chot Claude chua dat: khong the, HOAC tat Auto-reload VA so du mua them = 0.");
  }
  return norm;
}

function checkBillingConfirmation(record, { provider, identity, keyFingerprint, orgOrWorkspaceId, periodId, periodExpiresAt, nowDate }) {
  const nowMs = nowDate.getTime();
  const reject = (code, message, extra = {}) => ({
    ok: false, code, message, confirmed_at: typeof record?.confirmed_at === "string" ? record.confirmed_at : null,
    expires_at: null, expiring_soon: false, remaining_days: 0, guard: isPlainObject(record?.guard) ? { ...record.guard } : null, ...extra,
  });
  if (!isPlainObject(record)) return reject("BUDGET_BILLING_UNCONFIRMED", `Chua co xac nhan chot phia hang cho ${provider}.`);
  if (record.provider !== provider) return reject("BUDGET_BILLING_GUARD", "Ban ghi xac nhan sai hang.");
  if (record.machine !== identity.machine || record.user !== identity.user) return reject("BUDGET_BILLING_IDENTITY", "Xac nhan thuoc may/tai khoan khac.");
  if (typeof keyFingerprint !== "string" || !HEX_SHA256.test(keyFingerprint)) return reject("BUDGET_KEY_FINGERPRINT", "Thieu dau van tay khoa API.");
  if (record.key_fingerprint !== keyFingerprint) return reject("BUDGET_BILLING_KEY", "Khoa API da doi; can xac nhan lai.");
  if (!orgOrWorkspaceId || record.org_or_workspace_id !== orgOrWorkspaceId) return reject("BUDGET_BILLING_ORG", "To chuc/workspace da doi.");
  if (!periodId || record.period_id !== periodId) return reject("BUDGET_BILLING_PERIOD", "Da sang ky credit moi.");
  if (periodExpiresAt) {
    if (record.period_expires_at !== periodExpiresAt) return reject("BUDGET_BILLING_PERIOD", "Han ky credit da doi.");
    const pExp = parseDateOrDateTime(periodExpiresAt, true);
    if (!pExp || pExp.ms <= nowMs) return reject("BUDGET_PERIOD_EXPIRED", "Ky credit da het han.");
  }
  let normalizedGuard;
  try { normalizedGuard = validateBillingGuardInput(provider, record.guard); } catch (err) { return reject("BUDGET_BILLING_GUARD", err.message); }
  const confirmedMs = parseIsoDateTime(record.confirmed_at);
  if (Number.isNaN(confirmedMs)) return reject("BUDGET_BILLING_GUARD", "confirmed_at khong hop le.");
  if (confirmedMs > nowMs) return reject("BUDGET_BILLING_FUTURE", "confirmed_at nam o tuong lai.");
  const expiresMs = confirmedMs + confirmDays() * DAY_MS;
  const expiresIso = new Date(expiresMs).toISOString();
  const remMs = expiresMs - nowMs;
  if (remMs <= 0) {
    return reject("BUDGET_BILLING_EXPIRED", `Xac nhan chot phia hang da qua han ${confirmDays()} ngay.`, { expires_at: expiresIso });
  }
  return {
    ok: true, code: null, message: null, confirmed_at: record.confirmed_at, expires_at: expiresIso,
    expiring_soon: remMs <= BILLING_CONFIRM_WARN_DAYS * DAY_MS, remaining_days: remDays(remMs), guard: normalizedGuard,
  };
}

function checkOrgVerification(record, { provider, identity, keyFingerprint, orgOrWorkspaceId }) {
  const reject = (code, message) => ({
    ok: false, code, message,
    org_or_workspace_id: typeof record?.org_or_workspace_id === "string" ? record.org_or_workspace_id : null,
    observed_org: typeof record?.observed_org === "string" ? record.observed_org : null,
    observed_workspace: typeof record?.observed_workspace === "string" ? record.observed_workspace : null,
    verified_at: typeof record?.verified_at === "string" ? record.verified_at : null,
  });
  if (!isPlainObject(record)) return reject("BUDGET_ORG_UNVERIFIED", `Chua xac minh dinh danh to chuc/workspace phia hang cho ${provider}.`);
  if (record.provider !== provider) return reject("BUDGET_ORG_UNVERIFIED", "Ban ghi xac minh vi sai hang.");
  if (record.machine !== identity.machine || record.user !== identity.user) {
    return reject("BUDGET_ORG_IDENTITY", "Xac minh dinh danh vi thuoc may/tai khoan khac.");
  }
  if (typeof keyFingerprint !== "string" || !HEX_SHA256.test(keyFingerprint)) {
    return reject("BUDGET_KEY_FINGERPRINT", "Thieu dau van tay khoa API.");
  }
  if (record.key_fingerprint !== keyFingerprint) return reject("BUDGET_ORG_KEY", "Khoa API da doi; can kiem khoa lai.");
  if (!orgOrWorkspaceId || record.org_or_workspace_id !== orgOrWorkspaceId) {
    return reject("BUDGET_ORG_MISMATCH", "To chuc/workspace da doi hoac lech voi ket qua kiem khoa.");
  }
  // C21-08: OpenAI chiu phi o cap to chuc (openai-organization), khong chap nhan chi co openai-project.
  const observed = (provider === "openai" ? [record.observed_org] : [record.observed_org, record.observed_workspace])
    .filter((v) => typeof v === "string" && v.trim());
  if (!observed.includes(orgOrWorkspaceId)) return reject("BUDGET_ORG_UNVERIFIED", "Phan hoi hang khong khop dinh danh vi.");
  if (Number.isNaN(parseIsoDateTime(record.verified_at))) return reject("BUDGET_ORG_UNVERIFIED", "verified_at khong hop le.");
  return {
    ok: true, code: null, message: null, org_or_workspace_id: record.org_or_workspace_id,
    observed_org: record.observed_org ?? null, observed_workspace: record.observed_workspace ?? null,
    verified_at: record.verified_at,
  };
}

export function loadPricingFile(filePath = DEFAULT_PRICING_PATH) {
  if (typeof filePath !== "string" || !filePath.trim()) throw err(500, "PRICING_LOAD_ERROR", "Thieu duong dan bang gia.");
  const opt = { httpStatus: 409 };
  return readSafeJsonFile(filePath, {
    maxBytes: 262_144, allowHardlink: true,
    storageCode: "PRICING_LOAD_ERROR", corruptCode: "PRICING_LOAD_ERROR", storageExtra: opt, corruptExtra: opt,
  }).doc;
}

export const pricingTableBase = (doc = null) => ({
  ok: false, code: null, message: null, updated_at: typeof doc?.updated_at === "string" ? doc.updated_at : null,
  valid_until: typeof doc?.valid_until === "string" ? doc.valid_until : null,
  expires_at: null, expired: false, expiring_soon: false, remaining_days: 0, chua_kiem: doc?.chua_kiem !== false,
});

export function validatePricingTable(doc, nowDate) {
  const nowMs = nowDate.getTime();
  const base = pricingTableBase(doc);
  const bad = (code, message, extra = {}) => ({ ...base, code, message, ...extra });
  if (!isPlainObject(doc) || doc.kind !== "orchestra-api-pricing" || doc.schema_version !== 1 || !isPlainObject(doc.providers)) {
    return bad("PRICING_INVALID", "Bang gia API sai loai, phien ban hoac thieu providers.");
  }
  if (doc.chua_kiem !== false) return bad("PRICING_UNVERIFIED", "Bang gia API dang chua_kiem; chan goi API.");
  const updated = parseDateOrDateTime(doc.updated_at, false);
  if (!updated) return bad("PRICING_INVALID", "Thieu hoac sai updated_at.");
  if (updated.ms > nowMs) return bad("PRICING_FUTURE", "updated_at nam o tuong lai.");
  // C21-16: moc het hieu luc thuc te cho dang ngay YYYY-MM-DD la 00:00Z ngay valid_until de khong thanh 31 ngay.
  const validUntil = parseDateOrDateTime(doc.valid_until, false);
  if (!validUntil || validUntil.ms <= updated.ms) return bad("PRICING_INVALID", "valid_until khong hop le.");
  const maxDays = doc.max_valid_days === undefined ? RECHECK_DAYS : doc.max_valid_days;
  if (!Number.isInteger(maxDays) || maxDays < 1 || maxDays > RECHECK_DAYS) return bad("PRICING_INVALID", "max_valid_days khong hop le.");
  if (validUntil.ms - updated.ms > maxDays * DAY_MS) {
    return bad("PRICING_SPAN_TOO_LONG", `valid_until vuot qua tran ${maxDays} ngay.`);
  }
  const expiresIso = new Date(validUntil.ms).toISOString();
  const remMs = validUntil.ms - nowMs;
  if (remMs <= 0) return bad("PRICING_EXPIRED", `Bang gia API da qua han valid_until (${doc.valid_until}).`, { expires_at: expiresIso, expired: true });
  const warnDays = Number.isInteger(doc.warn_days) && doc.warn_days >= 1 && doc.warn_days <= maxDays ? doc.warn_days : WARN_DAYS;
  return { ...base, ok: true, expires_at: expiresIso, expiring_soon: remMs <= warnDays * DAY_MS, remaining_days: remDays(remMs), chua_kiem: false };
}

export function validateProviderPricing(doc, provider, table) {
  const p = isPlainObject(doc?.providers) && Object.hasOwn(doc.providers, provider) ? doc.providers[provider] : null;
  const modelsMap = isPlainObject(p?.models) ? p.models : {};
  const models = Object.keys(modelsMap).filter((k) => !FORBIDDEN_KEYS.has(k));
  const bad = (code, message, extra = {}) => ({
    ok: false, code, message, chua_kiem: p?.chua_kiem !== false,
    source: typeof p?.source === "string" ? p.source : null, token_upper_bound: null, models, ...extra,
  });
  if (!isPlainObject(p)) return bad("PRICING_PROVIDER_MISSING", `Bang gia thieu hang ${provider}.`, { chua_kiem: true, source: null });
  if (!table.ok) return bad(table.code, table.message);
  if (p.chua_kiem !== false) return bad("PRICING_PROVIDER_UNVERIFIED", `Hang ${provider} trong bang gia dang chua_kiem.`);
  // D21-09: bat buoc data_policy_verified === true cho dung hang (bo sot hoac sai kieu deu chan fail-closed).
  if (p.data_policy_verified !== true) {
    return bad("PRICING_POLICY_UNVERIFIED", `Chinh sach luu tru du lieu API cua ${provider} chua duoc xac minh.`);
  }
  if (!isHttpsUrl(p.source)) return bad("PRICING_NO_SOURCE", `Hang ${provider} thieu nguon https.`, { source: null });
  // D21-07: he so phu phi vung lon nhat cua tung hang (mac dinh 1.10 neu thieu truong trong bang gia).
  const rawMult = p.regional_surcharge_multiplier;
  const regionalMult = rawMult === undefined ? DEFAULT_REGIONAL_SURCHARGE_MULTIPLIER : rawMult;
  if (typeof regionalMult !== "number" || !Number.isFinite(regionalMult) || regionalMult < 1 || regionalMult > 5) {
    return bad("PRICING_INVALID", `He so phu phi vung cua ${provider} khong hop le.`);
  }
  const tb = p.token_upper_bound;
  const tpb = numOrNull(tb?.tokens_per_utf8_byte);
  if (!isPlainObject(tb) || tb.chua_kiem !== false || tpb === null || tpb < 1 || tpb > 4
      || !Number.isInteger(tb.framing_tokens) || tb.framing_tokens < 0 || tb.framing_tokens > 100_000) {
    return bad("PRICING_BOUND_INVALID", `Can tren tokenizer cua ${provider} khong hop le.`);
  }
  return {
    ok: true, code: null, message: null, chua_kiem: false, source: p.source,
    regional_surcharge_multiplier: regionalMult,
    token_upper_bound: { tokens_per_utf8_byte: tpb, framing_tokens: tb.framing_tokens }, modelsMap, models,
  };
}

const posRate = (v) => typeof v === "number" && Number.isFinite(v) && v > 0 && v <= 10_000;
function parseTierRates(obj, model) {
  if (!posRate(obj.input_per_1m_usd) || !posRate(obj.output_per_1m_usd)) {
    throw err(409, "PRICING_PRICE_MISSING", `Model '${model}' thieu don gia input/output.`);
  }
  const opt = (v, label) => {
    if (v == null) return null;
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 10_000) throw err(409, "PRICING_INVALID", `Don gia ${label} sai.`);
    return v;
  };
  const cw = opt(obj.cache_write_per_1m_usd, "cache_write");
  const cwe = opt(obj.cache_write_extended_per_1m_usd, "cache_write_extended");
  if (cwe !== null && (cw === null || cwe < cw)) throw err(409, "PRICING_INVALID", "Don gia cache_write_extended sai.");
  return {
    input_per_1m_usd: obj.input_per_1m_usd, output_per_1m_usd: obj.output_per_1m_usd,
    cached_input_per_1m_usd: opt(obj.cached_input_per_1m_usd, "cached_input"),
    cache_write_per_1m_usd: cw, cache_write_extended_per_1m_usd: cwe,
    cache_read_per_1m_usd: opt(obj.cache_read_per_1m_usd, "cache_read"),
    reasoning_per_1m_usd: opt(obj.reasoning_per_1m_usd, "reasoning"),
  };
}

const DISALLOWED_REGION_FIELDS = Object.freeze([
  "inference_geo", "data_residency", "region", "processing_region", "prompt_cache_retention",
]);
export function hasDisallowedPricingOption(provider, obj) {
  if (!isPlainObject(obj)) return null;
  for (const field of DISALLOWED_REGION_FIELDS) {
    if (Object.hasOwn(obj, field) && obj[field] !== undefined) return field;
  }
  if (Object.hasOwn(obj, "service_tier") && obj.service_tier !== undefined) {
    const std = (provider === "openai" && obj.service_tier === "default")
      || (provider === "anthropic" && obj.service_tier === "standard_only");
    if (!std) return "service_tier";
  }
  return null;
}
// C21-12: cau hinh co dinh cua client khong duoc gui bat ky tuy chon vung du lieu hay bac dich vu nao.
export function hasAnyPricingTierOption(obj) {
  if (!isPlainObject(obj)) return null;
  for (const field of [...DISALLOWED_REGION_FIELDS, "service_tier"]) {
    if (Object.hasOwn(obj, field) && obj[field] !== undefined) return field;
  }
  return null;
}

const TIER_RESPONSE_HEADERS = Object.freeze([
  ["anthropic-service-tier", "anthropic"],
  ["openai-service-tier", "openai"],
]);
const REGION_RESPONSE_HEADERS = Object.freeze([
  ["openai-processing-region", "openai"],
  ["openai-data-residency", "openai"],
  ["x-openai-region", "openai"],
  ["anthropic-inference-geo", "anthropic"],
]);
const ALLOWED_GLOBAL_REGIONS = new Set(["global", "default", "not_available"]);
const KNOWN_SERVICE_TIERS = new Set(["default", "standard", "standard_only", "priority", "flex", "batch", "scale", "auto", "fast"]);
const KNOWN_REGIONS = new Set([
  "global", "default", "not_available", "us", "eu", "uk", "jp", "sg", "in", "au", "ca", "ch", "kr", "ae", "za",
]);

// C21-12, D21-05, C115-02 & C115-06: kiem tung tin hieu bac dich vu / vung xu ly co mat (tach header gop theo dau phay); chan header chong hang; gia tri la dung 'unknown'.
function checkResponsePricingTier(provider, { usage = null, responseMeta = null } = {}) {
  const allowedTiers = provider === "openai" ? ["default", "standard"] : ["standard", "standard_only"];
  const ciGetAll = (headers, name) => {
    if (!headers || typeof headers !== "object") return [];
    if (typeof headers.get === "function") {
      const v = ciGet(headers, name);
      return v === undefined ? [] : [v];
    }
    const low = name.toLowerCase();
    const out = [];
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === low) out.push(v);
    }
    return out;
  };
  const splitHeaderValues = (str) => str.split(",").map((part) => part.trim().toLowerCase()).filter(Boolean);
  const extractValues = (raw, { isHeader = false } = {}) => {
    if (raw === undefined || raw === null) return [];
    if (Array.isArray(raw)) {
      if (!isHeader) return [null];
      const vals = [];
      for (const item of raw) {
        if (item === undefined || item === null) continue;
        if (typeof item !== "string") { vals.push(null); continue; }
        vals.push(...splitHeaderValues(item));
      }
      return vals;
    }
    if (typeof raw !== "string") return [null];
    if (isHeader) return splitHeaderValues(raw);
    const v = raw.trim().toLowerCase();
    return v ? [v] : [null];
  };
  const headerVals = (name) => ciGetAll(responseMeta?.headers, name).flatMap((v) => extractValues(v, { isHeader: true }));

  const tierCandidates = [
    ["service_tier", extractValues(responseMeta?.service_tier), false],
    ["usage.service_tier", extractValues(usage?.service_tier), false],
    ...TIER_RESPONSE_HEADERS.map(([h, owner]) => [h, headerVals(h), owner !== provider]),
  ];
  for (const [label, vals, crossProvider] of tierCandidates) {
    for (const val of vals) {
      if (crossProvider || val === null || !allowedTiers.includes(val)) {
        const safeTier = val !== null && KNOWN_SERVICE_TIERS.has(val) ? val : "unknown";
        return { ok: false, reason: "pricing_tier_mismatch", detail: `${label}=${safeTier}` };
      }
    }
  }

  const regionCandidates = [
    ["inference_geo", extractValues(responseMeta?.inference_geo), false],
    ["usage.inference_geo", extractValues(usage?.inference_geo), false],
    ["data_residency", extractValues(responseMeta?.data_residency), false],
    ["processing_region", extractValues(responseMeta?.processing_region), false],
    ["region", extractValues(responseMeta?.region), false],
    ...REGION_RESPONSE_HEADERS.map(([h, owner]) => [h, headerVals(h), owner !== provider]),
  ];
  for (const [label, vals, crossProvider] of regionCandidates) {
    for (const val of vals) {
      if (crossProvider || val === null || !ALLOWED_GLOBAL_REGIONS.has(val)) {
        const safeReg = val !== null && KNOWN_REGIONS.has(val) ? val : "unknown";
        return { ok: false, reason: "pricing_region_mismatch", detail: `${label}=${safeReg}` };
      }
    }
  }
  return { ok: true, reason: null, detail: null };
}

function resolveModelPricing(doc, provider, model, nowDate) {
  const table = validatePricingTable(doc, nowDate);
  const prov = validateProviderPricing(doc, provider, table);
  if (!prov.ok) throw err(409, prov.code, prov.message);
  if (typeof model !== "string" || !CLEAN_ID_RE.test(model) || FORBIDDEN_KEYS.has(model)
      || !Object.hasOwn(prov.modelsMap, model) || !isPlainObject(prov.modelsMap[model])) {
    throw err(409, "PRICING_MODEL_MISSING", `Model '${String(model)}' chua co trong bang gia ${provider}.`);
  }
  const m = prov.modelsMap[model];
  if (m.chua_kiem !== false) throw err(409, "PRICING_MODEL_UNVERIFIED", `Model '${model}' dang chua_kiem.`);
  const baseRates = parseTierRates(m, model);
  if (!isHttpsUrl(m.source)) throw err(409, "PRICING_NO_SOURCE", `Model '${model}' thieu nguon https.`);
  const cap = m.max_output_tokens_cap ?? null;
  if (cap !== null && (!Number.isInteger(cap) || cap < 1 || cap > 1_000_000)) throw err(409, "PRICING_INVALID", "max_output_tokens_cap khong hop le.");
  let longContext = null;
  if (m.long_context != null) {
    const lc = m.long_context;
    if (!isPlainObject(lc) || !Number.isInteger(lc.input_tokens_gt) || lc.input_tokens_gt < 1 || lc.input_tokens_gt > 10_000_000) {
      throw err(409, "PRICING_INVALID", "long_context.input_tokens_gt khong hop le.");
    }
    if (lc.applies_to_full_request !== undefined && lc.applies_to_full_request !== true) {
      throw err(409, "PRICING_INVALID", "long_context phai ap cho ca luot.");
    }
    const lcRates = parseTierRates(lc, `${model}:long_context`);
    const rateKeys = ["input_per_1m_usd", "output_per_1m_usd", "cache_write_per_1m_usd", "cache_write_extended_per_1m_usd"];
    if (rateKeys.some((k) => baseRates[k] !== null && (lcRates[k] === null || lcRates[k] < baseRates[k]))) {
      throw err(409, "PRICING_INVALID", "Bac long_context thap hon hoac thieu don gia ghi cache.");
    }
    longContext = { input_tokens_gt: lc.input_tokens_gt, applies_to_full_request: true, ...lcRates };
  }
  const rates = {
    ...baseRates, max_output_tokens_cap: cap, long_context: longContext,
    regional_surcharge_multiplier: prov.regional_surcharge_multiplier,
  };
  const warnings = table.expiring_soon
    ? [{ code: "PRICING_EXPIRING_SOON", message: `Bang gia sap het han (${table.valid_until}, con ${table.remaining_days} ngay).` }]
    : [];
  return { bound: prov.token_upper_bound, rates, warnings };
}

function computeUpperBound({ provider, model, payload, maxOutputTokens, pricingDoc, nowDate }) {
  const { bound, rates, warnings } = resolveModelPricing(pricingDoc, provider, model, nowDate);
  let serialized, obj;
  if (typeof payload === "string") {
    try { obj = JSON.parse(payload); } catch { throw err(400, "BUDGET_PAYLOAD_INVALID", "Payload khong phai JSON."); }
    if (!isPlainObject(obj)) throw err(400, "BUDGET_PAYLOAD_INVALID", "Payload phai la doi tuong JSON.");
    serialized = payload;
  } else if (isPlainObject(payload)) {
    try { serialized = JSON.stringify(payload); } catch { throw err(400, "BUDGET_UPPER_UNCOMPUTABLE", "Khong tuan tu hoa duoc payload."); }
    obj = payload;
  } else throw err(400, "BUDGET_PAYLOAD_INVALID", "Thieu payload JSON day du.");
  const payloadBytes = Buffer.byteLength(serialized, "utf8");
  if (payloadBytes < 2 || payloadBytes > 4 * 1024 * 1024) throw err(400, "BUDGET_PAYLOAD_INVALID", "Payload vuot tran.");
  if (Object.hasOwn(obj, "model") && obj.model !== model) throw err(400, "BUDGET_MODEL_MISMATCH", "Model payload khong khop.");
  const badOpt = hasDisallowedPricingOption(provider, obj);
  if (badOpt) throw err(400, "BUDGET_PAYLOAD_INVALID", `Khong duoc gui ${badOpt} trong payload.`);

  const maxField = provider === "openai" ? "max_output_tokens" : "max_tokens";
  const pMax = Object.hasOwn(obj, maxField) ? obj[maxField] : undefined;
  const aMax = maxOutputTokens ?? undefined;
  const okTok = (v) => Number.isInteger(v) && v >= 1 && v <= 1_000_000;
  if ((pMax !== undefined && !okTok(pMax)) || (aMax !== undefined && !okTok(aMax)) || (pMax !== undefined && aMax !== undefined && pMax !== aMax)) {
    throw err(400, "BUDGET_MAX_OUTPUT", `${maxField} / maxOutputTokens khong hop le hoac khong khop.`);
  }
  const effMaxOut = pMax ?? aMax ?? null;
  if (effMaxOut === null || (rates.max_output_tokens_cap !== null && effMaxOut > rates.max_output_tokens_cap)) {
    throw err(400, "BUDGET_MAX_OUTPUT", `Thieu hoac vuot tran ${maxField}.`);
  }
  if (provider === "anthropic" && obj.thinking != null) {
    if (!isPlainObject(obj.thinking)) throw err(400, "BUDGET_PAYLOAD_INVALID", "thinking Anthropic sai.");
    const bt = obj.thinking.budget_tokens;
    if (bt !== undefined && (!Number.isInteger(bt) || bt < 1 || bt >= effMaxOut)) throw err(400, "BUDGET_MAX_OUTPUT", "thinking.budget_tokens >= max_tokens.");
  }
  const inputTokensUpper = Math.ceil(payloadBytes * bound.tokens_per_utf8_byte) + bound.framing_tokens;
  const longContext = Boolean(rates.long_context && inputTokensUpper > rates.long_context.input_tokens_gt);
  const tiers = longContext ? [rates, rates.long_context] : [rates];
  const effIn = Math.max(
    ...tiers.flatMap((t) => [
      t.input_per_1m_usd,
      (provider === "openai" ? t.cached_input_per_1m_usd : t.cache_read_per_1m_usd) ?? 0,
      t.cache_write_per_1m_usd ?? 0,
      t.cache_write_extended_per_1m_usd ?? 0,
    ]),
  );
  const effOut = Math.max(...tiers.flatMap((t) => [t.output_per_1m_usd, t.reasoning_per_1m_usd ?? 0]));
  // D21-07: giu cho luon nhan he so phu phi vung lon nhat cua hang (khong tu nhan gia Standard).
  const mult = rates.regional_surcharge_multiplier ?? DEFAULT_REGIONAL_SURCHARGE_MULTIPLIER;
  const upperMicro = ceilMicro((inputTokensUpper * effIn + effMaxOut * effOut) * mult);
  if (!Number.isSafeInteger(upperMicro) || upperMicro <= 0) throw err(409, "BUDGET_UPPER_UNCOMPUTABLE", "Khong tinh duoc can tren.");
  return {
    payload_bytes: payloadBytes, input_tokens_upper: inputTokensUpper, max_output_tokens: effMaxOut,
    long_context: longContext, regional_surcharge_multiplier: mult,
    upper_micro_usd: upperMicro, upper_usd: microToUsd(upperMicro), rates, warnings,
  };
}

function readTok(obj, key, req = false) {
  if (!Object.hasOwn(obj, key) || obj[key] == null) {
    if (req) throw err(409, "BUDGET_USAGE_INVALID", `usage thieu ${key}.`);
    return 0;
  }
  const v = obj[key];
  if (!Number.isInteger(v) || v < 0 || v > 100_000_000) throw err(409, "BUDGET_USAGE_INVALID", `usage.${key} khong hop le.`);
  return v;
}

function computeUsageCost(provider, usage, rates) {
  if (!isPlainObject(usage) || !isPlainObject(rates) || !(rates.input_per_1m_usd > 0) || !(rates.output_per_1m_usd > 0)) {
    throw err(409, "BUDGET_USAGE_INVALID", "Thieu usage hoac don gia.");
  }
  const inputTokens = readTok(usage, "input_tokens", true);
  const outputTokens = readTok(usage, "output_tokens", true);
  const readSub = (parentKey, childKey, cap) => {
    const obj = usage[parentKey];
    if (obj == null) return 0;
    if (!isPlainObject(obj)) throw err(409, "BUDGET_USAGE_INVALID", `${parentKey} khong hop le.`);
    const v = readTok(obj, childKey);
    if (v > cap) throw err(409, "BUDGET_USAGE_INVALID", `${childKey} vuot tong token.`);
    return v;
  };
  const pickTier = (totalIn) => {
    const lc = rates.long_context;
    if (!lc || totalIn <= lc.input_tokens_gt) return rates;
    if (!isPlainObject(lc) || !(lc.input_per_1m_usd > 0) || !(lc.output_per_1m_usd > 0)) throw err(409, "BUDGET_USAGE_INVALID", "Bac long_context sai.");
    return lc;
  };
  const OPENAI_USAGE_KEYS = new Set([
    "input_tokens", "output_tokens", "total_tokens", "input_tokens_details", "output_tokens_details",
    "service_tier", "inference_geo",
  ]);
  const OPENAI_IN_DETAIL_KEYS = new Set(["cached_tokens", "cache_write_tokens", "cache_write_tokens_details"]);
  const OPENAI_CW_DETAIL_KEYS = new Set(["ttl_30m_tokens", "ttl_12h_tokens"]);
  const OPENAI_OUT_DETAIL_KEYS = new Set(["reasoning_tokens"]);
  const ANTHROPIC_USAGE_KEYS = new Set([
    "input_tokens", "output_tokens", "cache_creation_input_tokens", "cache_read_input_tokens",
    "cache_creation", "output_tokens_details", "speed", "service_tier", "inference_geo",
  ]);
  const ANTHROPIC_CW_KEYS = new Set(["ephemeral_5m_input_tokens", "ephemeral_1h_input_tokens"]);
  const ANTHROPIC_OUT_DETAIL_KEYS = new Set(["thinking_tokens"]);
  const isZeroOrEmpty = (v, depth = 0) => {
    if (v == null || v === 0) return true;
    if (depth >= 16) return false;
    if (Array.isArray(v) || isPlainObject(v)) {
      return Object.values(v).every((x) => isZeroOrEmpty(x, depth + 1));
    }
    return false;
  };
  const assertNoUnverifiedFields = (obj, allowed, scope) => {
    if (!isPlainObject(obj)) return;
    for (const [k, v] of Object.entries(obj)) {
      if (allowed.has(k) || isZeroOrEmpty(v)) continue;
      const safeK = /^[a-z][a-z0-9_]{0,31}$/.test(k) && !looksLikeSecret(k) ? k : "unknown_field";
      throw err(409, "BUDGET_USAGE_INVALID", `${scope}.${safeK} chua duoc doi chieu don gia; giu doi soat.`, {
        haltChannel: true, reason: "usage_unverified_field",
      });
    }
  };
  let costFloat;
  let extra;
  if (provider === "openai") {
    assertNoUnverifiedFields(usage, OPENAI_USAGE_KEYS, "usage");
    assertNoUnverifiedFields(usage.input_tokens_details, OPENAI_IN_DETAIL_KEYS, "usage.input_tokens_details");
    const inDetails = isPlainObject(usage.input_tokens_details) ? usage.input_tokens_details : null;
    const cwDetails = inDetails && Object.hasOwn(inDetails, "cache_write_tokens_details")
      ? inDetails.cache_write_tokens_details : null;
    assertNoUnverifiedFields(cwDetails, OPENAI_CW_DETAIL_KEYS, "usage.input_tokens_details.cache_write_tokens_details");
    assertNoUnverifiedFields(usage.output_tokens_details, OPENAI_OUT_DETAIL_KEYS, "usage.output_tokens_details");
    const cached = readSub("input_tokens_details", "cached_tokens", inputTokens);
    const cacheWrite = readSub("input_tokens_details", "cache_write_tokens", inputTokens);
    if (cached + cacheWrite > inputTokens) {
      throw err(409, "BUDGET_USAGE_INVALID", "cached_tokens + cache_write_tokens vuot input_tokens.");
    }
    if (cwDetails != null && !isPlainObject(cwDetails)) {
      throw err(409, "BUDGET_USAGE_INVALID", "cache_write_tokens_details khong hop le.");
    }
    const hasTtl30 = Boolean(cwDetails && Object.hasOwn(cwDetails, "ttl_30m_tokens") && cwDetails.ttl_30m_tokens != null);
    const hasTtl12h = Boolean(cwDetails && Object.hasOwn(cwDetails, "ttl_12h_tokens") && cwDetails.ttl_12h_tokens != null);
    let ttl30 = hasTtl30 ? readTok(cwDetails, "ttl_30m_tokens") : 0;
    let ttl12h = hasTtl12h ? readTok(cwDetails, "ttl_12h_tokens") : 0;
    if (hasTtl30 && hasTtl12h) {
      if (ttl30 + ttl12h !== cacheWrite) {
        throw err(409, "BUDGET_USAGE_INVALID", "cache_write_tokens_details khong khop cache_write_tokens.");
      }
    } else if (hasTtl30) {
      if (ttl30 > cacheWrite) {
        throw err(409, "BUDGET_USAGE_INVALID", "cache_write_tokens_details vuot cache_write_tokens.");
      }
      ttl12h = cacheWrite - ttl30;
    } else if (hasTtl12h) {
      if (ttl12h > cacheWrite) {
        throw err(409, "BUDGET_USAGE_INVALID", "cache_write_tokens_details vuot cache_write_tokens.");
      }
      ttl30 = cacheWrite - ttl12h;
    }
    const reasoning = readSub("output_tokens_details", "reasoning_tokens", outputTokens);
    if (inputTokens + outputTokens <= 0) throw err(409, "BUDGET_USAGE_INVALID", "usage tong 0.");
    const tier = pickTier(inputTokens);
    const cw = numOrNull(tier.cache_write_per_1m_usd);
    const cwe = numOrNull(tier.cache_write_extended_per_1m_usd);
    let cwCost = 0;
    if (cacheWrite > 0) {
      if (hasTtl30 || hasTtl12h) {
        if ((ttl30 > 0 && !(cw > 0)) || (ttl12h > 0 && !(cwe > 0))) {
          throw err(409, "BUDGET_USAGE_INVALID", "Thieu don gia cache_write.");
        }
        cwCost = ttl30 * (cw ?? 0) + ttl12h * (cwe ?? 0);
      } else {
        if (!(cw > 0) || !(cwe > 0)) {
          throw err(409, "BUDGET_USAGE_INVALID", "Thieu don gia cache_write.");
        }
        cwCost = cacheWrite * Math.max(cw, cwe);
      }
    }
    costFloat = (inputTokens - cached - cacheWrite) * tier.input_per_1m_usd
      + cached * (tier.cached_input_per_1m_usd ?? tier.input_per_1m_usd)
      + cwCost
      + (outputTokens - reasoning) * tier.output_per_1m_usd + reasoning * (tier.reasoning_per_1m_usd ?? tier.output_per_1m_usd);
    extra = { cached_input_tokens: cached, cache_write_tokens: cacheWrite, cache_read_tokens: 0, reasoning_tokens: reasoning };
  } else {
    assertNoUnverifiedFields(usage, ANTHROPIC_USAGE_KEYS, "usage");
    assertNoUnverifiedFields(usage.cache_creation, ANTHROPIC_CW_KEYS, "usage.cache_creation");
    if (Object.hasOwn(usage, "speed") && usage.speed != null && usage.speed !== "standard") {
      throw err(409, "BUDGET_USAGE_INVALID", "usage.speed chua duoc doi chieu don gia; giu doi soat.", {
        haltChannel: true, reason: "usage_unverified_field",
      });
    }
    if (Object.hasOwn(usage, "service_tier") && usage.service_tier != null
        && (typeof usage.service_tier !== "string" || !["standard", "standard_only"].includes(usage.service_tier.trim().toLowerCase()))) {
      throw err(409, "BUDGET_USAGE_INVALID", "usage.service_tier chua duoc doi chieu don gia; giu doi soat.", {
        haltChannel: true, reason: "usage_unverified_field",
      });
    }
    // C115-03: output_tokens_details Anthropic chi nhan khoa con thinking_tokens (so nguyen 0..output_tokens); khoa con khac bi chan ke ca 0/null.
    let thinking = 0;
    if (Object.hasOwn(usage, "output_tokens_details") && usage.output_tokens_details != null) {
      const outDetails = usage.output_tokens_details;
      if (!isPlainObject(outDetails)) {
        throw err(409, "BUDGET_USAGE_INVALID", "usage.output_tokens_details khong hop le; giu doi soat.", {
          haltChannel: true, reason: "usage_unverified_field",
        });
      }
      for (const k of Object.keys(outDetails)) {
        if (!ANTHROPIC_OUT_DETAIL_KEYS.has(k)) {
          const safeK = /^[a-z][a-z0-9_]{0,31}$/.test(k) && !looksLikeSecret(k) ? k : "unknown_field";
          throw err(409, "BUDGET_USAGE_INVALID", `usage.output_tokens_details.${safeK} chua duoc doi chieu don gia; giu doi soat.`, {
            haltChannel: true, reason: "usage_unverified_field",
          });
        }
      }
      if (Object.hasOwn(outDetails, "thinking_tokens")) {
        const tv = outDetails.thinking_tokens;
        if (!Number.isInteger(tv) || tv < 0 || tv > outputTokens) {
          throw err(409, "BUDGET_USAGE_INVALID", "usage.output_tokens_details.thinking_tokens khong hop le; giu doi soat.", {
            haltChannel: true, reason: "usage_unverified_field",
          });
        }
        thinking = tv;
      }
    }
    const cacheWrite = readTok(usage, "cache_creation_input_tokens");
    const cacheRead = readTok(usage, "cache_read_input_tokens");
    if (inputTokens + outputTokens + cacheWrite + cacheRead <= 0) throw err(409, "BUDGET_USAGE_INVALID", "usage Anthropic tong 0.");
    const tier = pickTier(inputTokens + cacheWrite + cacheRead);
    const cw = numOrNull(tier.cache_write_per_1m_usd);
    const cwe = numOrNull(tier.cache_write_extended_per_1m_usd);
    const cwMax = cw !== null && cwe !== null ? Math.max(cw, cwe) : (cwe ?? cw);
    if (cacheWrite > 0 && cwMax === null) throw err(409, "BUDGET_USAGE_INVALID", "Thieu don gia cache_write.");
    const cw5 = readSub("cache_creation", "ephemeral_5m_input_tokens", cacheWrite);
    const cw1h = readSub("cache_creation", "ephemeral_1h_input_tokens", cacheWrite);
    if (cw5 + cw1h > cacheWrite || (cw5 > 0 && cw === null) || (cw1h > 0 && cwe === null)) {
      throw err(409, "BUDGET_USAGE_INVALID", "usage.cache_creation khong hop le.");
    }
    costFloat = inputTokens * tier.input_per_1m_usd + cw5 * (cw ?? 0) + cw1h * (cwe ?? 0) + (cacheWrite - cw5 - cw1h) * (cwMax ?? 0)
      + cacheRead * (tier.cache_read_per_1m_usd ?? tier.input_per_1m_usd) + outputTokens * tier.output_per_1m_usd;
    extra = { cached_input_tokens: 0, cache_write_tokens: cacheWrite, cache_read_tokens: cacheRead, reasoning_tokens: thinking };
  }
  // D21-07: chot tien luon nhan he so phu phi vung lon nhat; phan hoi khong bao vung khong duoc tu nhan gia Standard.
  const mult = typeof rates.regional_surcharge_multiplier === "number"
    && Number.isFinite(rates.regional_surcharge_multiplier) && rates.regional_surcharge_multiplier >= 1
    ? rates.regional_surcharge_multiplier : DEFAULT_REGIONAL_SURCHARGE_MULTIPLIER;
  const actualMicro = ceilMicro(costFloat * mult);
  if (!Number.isSafeInteger(actualMicro) || actualMicro < 0) throw err(409, "BUDGET_USAGE_INVALID", "Thuc chi khong hop le.");
  return {
    actual_micro_usd: actualMicro, actual_usd: microToUsd(actualMicro),
    regional_surcharge_multiplier: mult, input_tokens: inputTokens, output_tokens: outputTokens, ...extra,
  };
}

const ANTHROPIC_SPEND_LIMIT_RE = new RegExp("\\b(?:" + [
  "spend(?:ing)?[\\s_-]*(?:limit|cap)", "specified\\s+(?:(?:workspace|organization|org)\\s+)?api\\s+usage\\s+limits?",
  "(?:reached|exceeded|hit)\\s+(?:your|its|the)?\\s*(?:organization|org|workspace|monthly|api)?\\s*(?:usage|spend(?:ing)?)\\s*(?:limits?|caps?)",
].join("|") + ")\\b", "i");
// C115-05: chi khoa kenh HTTP 400 Anthropic khi thong bao bat dau bang tien to chinh thuc (khong dung regex rong).
const ANTHROPIC_SPEND_LIMIT_400_PREFIXES = Object.freeze([
  "you have reached your specified api usage limits",
  "you have reached your specified workspace api usage limits",
]);
function isAnthropicSpendLimit400Message(msg) {
  if (typeof msg !== "string") return false;
  const trimmed = msg.trim().toLowerCase();
  return ANTHROPIC_SPEND_LIMIT_400_PREFIXES.some((p) => trimmed.startsWith(p));
}

const CREDIT_EXHAUSTED_MSG_RE = /\b(?:credit\s+balance\s+is\s+too\s+low|no\s+prepaid\s+credits?\s+remaining)\b/i;
const ANTHROPIC_RL_RESET_HEADERS = Object.freeze([
  "anthropic-ratelimit-requests-reset", "anthropic-ratelimit-tokens-reset",
  "anthropic-ratelimit-input-tokens-reset", "anthropic-ratelimit-output-tokens-reset",
]);
const MALFORMED_400_CODES = new Set([
  "invalid_request_error", "invalid_request", "bad_request", "invalid_value",
  "missing_required_parameter", "unknown_parameter", "malformed_request",
]);

function hasHeaderVal(headers, name) {
  const raw = ciGet(headers, name);
  const picked = Array.isArray(raw) ? raw[0] : raw;
  return (typeof picked === "string" && picked.trim().length > 0) || (typeof picked === "number" && Number.isFinite(picked));
}
const hasRetryAfter = (headers) => hasHeaderVal(headers, "retry-after");
const hasAnthropicRateLimitReset = (headers) => ANTHROPIC_RL_RESET_HEADERS.some((h) => hasHeaderVal(headers, h));

// C21-19, D21-14, E21-06 & C115-04: chi danh dau het credit voi ma trong credit_exhausted_codes dung hang hoac thong diep het credit hep.
export function isCreditExhaustedError(provider, { httpStatus, errorCode, errorDetailCode = null, errorMessage = "", pricingDoc } = {}) {
  if (!API_KEY_ALLOWED_PROVIDERS.includes(provider)) return false;
  const normCode = typeof errorCode === "string" ? errorCode.trim().toLowerCase() : "";
  const normDetail = provider === "anthropic" && typeof errorDetailCode === "string"
    ? errorDetailCode.trim().toLowerCase() : "";
  const msg = typeof errorMessage === "string" ? errorMessage.trim() : "";
  const validStatus = provider === "anthropic" ? (httpStatus === 402 || httpStatus === 400) : httpStatus === 429;
  if (!validStatus) return false;
  const codes = pricingDoc?.providers?.[provider]?.credit_exhausted_codes;
  const matchesListed = (c) => Boolean(
    c && c !== "billing_error" && Array.isArray(codes)
    && codes.some((x) => typeof x === "string" && x.trim().toLowerCase() === c),
  );
  const listed = matchesListed(normCode) || matchesListed(normDetail);
  if (listed && (provider !== "anthropic" || httpStatus === 402)) return true;
  return Boolean(msg && CREDIT_EXHAUSTED_MSG_RE.test(msg));
}

// C21-19, D21-14, E21-06, C115-04, C115-05, C115-07 & C115-08: giu rieng errorCode, errorType va errorDetailCode; khoa 400/429 Anthropic dung quy tac.
export function classifyApiError(provider, {
  httpStatus, errorCode, errorType = null, errorDetailCode = null, errorMessage = "", headers = null, pricingDoc, hasErrorObj = false,
} = {}) {
  const mk = (kind, code, reason, { transient = false, halt_channel = false, exhausted = false, release_reservation = false } = {}) => ({
    kind, code, reason, transient, halt_channel, exhausted, release_reservation,
  });
  const normCode = typeof errorCode === "string" ? errorCode.trim().toLowerCase() : "";
  const normType = typeof errorType === "string" ? errorType.trim().toLowerCase() : "";
  const normDetail = provider === "anthropic" && typeof errorDetailCode === "string"
    ? errorDetailCode.trim().toLowerCase() : "";
  const msg = typeof errorMessage === "string" ? errorMessage : "";
  if (isCreditExhaustedError(provider, { httpStatus, errorCode, errorDetailCode, errorMessage: msg, pricingDoc })) {
    return mk("credit_exhausted", "API_CREDIT_EXHAUSTED", `credit_exhausted_${httpStatus}`, { exhausted: true });
  }
  if (provider === "anthropic") {
    if (httpStatus === 402) {
      return mk("channel_halted", "API_CHANNEL_HALTED", "billing_error_402", { halt_channel: true });
    }
    const isInvalidRequest400 = normType ? normType === "invalid_request_error" : normCode === "invalid_request_error";
    if (httpStatus === 400 && isInvalidRequest400 && isAnthropicSpendLimit400Message(msg)) {
      return mk("channel_halted", "API_CHANNEL_HALTED", "org_spend_limit_400", { halt_channel: true });
    }
    const limitCode = normDetail
      || (normCode === "enforced_spend_limit_reached" || normCode === "ramp_limit_exceeded" ? normCode : "");
    if (httpStatus === 429 && limitCode === "ramp_limit_exceeded") {
      return mk("rate_limit", "API_RATE_LIMIT", "rate_limit_429", { transient: true, release_reservation: true });
    }
    if (httpStatus === 429 && !hasRetryAfter(headers) && (
      limitCode === "enforced_spend_limit_reached"
      || (!limitCode && !hasAnthropicRateLimitReset(headers)
          && (ANTHROPIC_SPEND_LIMIT_RE.test(msg) || ANTHROPIC_SPEND_LIMIT_RE.test(normCode)))
    )) {
      return mk("channel_halted", "API_CHANNEL_HALTED", "org_spend_limit_429", { halt_channel: true });
    }
  }
  if (httpStatus === 429) return mk("rate_limit", "API_RATE_LIMIT", "rate_limit_429", { transient: true, release_reservation: true });
  if (httpStatus === 401 || httpStatus === 403) {
    return mk("http_error", "API_HTTP_ERROR", `http_${httpStatus}`, { transient: false, release_reservation: true });
  }
  if (httpStatus === 400 && (MALFORMED_400_CODES.has(normCode)
      || (hasErrorObj && !(provider === "anthropic" && isAnthropicSpendLimit400Message(msg))))) {
    return mk("http_error", "API_HTTP_ERROR", "http_400_malformed", { transient: false, release_reservation: true });
  }
  return mk("http_error", "API_HTTP_ERROR", `http_${httpStatus}`, { transient: httpStatus >= 500 });
}

function assertSafeStoragePaths(dataDir, dbFile) {
  const opt = { code: "BUDGET_STORAGE", extra: { httpStatus: 500 } };
  safeStat(dataDir, { ...opt, dir: true, create: true });
  for (const suffix of ["", "-wal", "-shm"]) safeStat(dbFile + suffix, { ...opt, bigint: true });
}

function formatReservation(row) {
  if (!row) return null;
  const { rates_json: _r, usage_json: _u, ...rest } = row;
  return { ...rest, upper_usd: microToUsd(row.upper_micro_usd), actual_usd: row.actual_micro_usd == null ? null : microToUsd(row.actual_micro_usd) };
}

export class ApiBudgetStore {
  #db;
  #o;
  #sessionId;
  #ownerPid;
  #isProcessAlive;
  #closed = false;
  #active = new Map(API_KEY_ALLOWED_PROVIDERS.map((p) => [p, new Map()]));
  #turns = new Map(API_KEY_ALLOWED_PROVIDERS.map((p) => [p, new Map()]));
  #memHalted = new Map();

  constructor({
    dataDir, localConfirm = null, pricingFile = DEFAULT_PRICING_PATH, pricing = null,
    identity = currentIdentity(), now = () => new Date(), log = () => {}, autoRecover = true,
    sessionId = null, ownerPid = process.pid, isProcessAlive = defaultIsProcessAlive, busyTimeoutMs = 5000,
    redact = null, liveKeys = null, keyFingerprints = null, mandateOf = null,
  } = {}) {
    if (typeof dataDir !== "string" || !dataDir.trim()) throw err(500, "BUDGET_STORAGE", "Thieu dataDir.");
    const absDir = path.resolve(dataDir);
    const dbFile = path.join(absDir, API_BUDGET_FILE);
    assertSafeStoragePaths(absDir, dbFile);
    this.#sessionId = typeof sessionId === "string" && sessionId.trim() ? sessionId.trim() : randomUUID();
    this.#ownerPid = Number.isInteger(ownerPid) && ownerPid > 0 ? ownerPid : process.pid;
    this.#isProcessAlive = typeof isProcessAlive === "function" ? isProcessAlive : defaultIsProcessAlive;
    const busyMs = Number.isInteger(busyTimeoutMs) && busyTimeoutMs >= 0 && busyTimeoutMs <= 30_000 ? busyTimeoutMs : 5000;
    this.#o = {
      local: localConfirm ?? new LocalConfirm(absDir), pricingFile, pricing,
      identity: assertIdentity(identity, "BUDGET_IDENTITY", { httpStatus: 409 }),
      now: typeof now === "function" ? now : () => new Date(), log: typeof log === "function" ? log : () => {},
      redact: typeof redact === "function" ? redact : null,
      liveKeys: typeof liveKeys === "function" ? liveKeys : null,
      keyFingerprints: typeof keyFingerprints === "function" ? keyFingerprints : null,
      // A29 E1: mã việc -> { id, cap_usd } của giấy ủy quyền đang hiệu lực; cap_usd null là không giới hạn.
      mandateOf: typeof mandateOf === "function" ? mandateOf : () => null,
    };
    let db = null;
    try {
      db = new DatabaseSync(dbFile);
      db.exec(`PRAGMA busy_timeout = ${busyMs};`);
      const qc = db.prepare("PRAGMA quick_check").all();
      if (!Array.isArray(qc) || qc.length !== 1 || qc[0]?.quick_check !== "ok") throw err(500, "BUDGET_STORE_CORRUPT", "CSDL vi API hong.");
      db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON;");
      this.#db = db;
      this.#initSchema();
      LIVE_SESSIONS.add(this.#sessionId);
    } catch (e) {
      LIVE_SESSIONS.delete(this.#sessionId);
      try { db?.close(); } catch { /* bo qua */ }
      this.#db = null;
      if (typeof e?.code === "string" && e.code.startsWith("BUDGET_")) throw e;
      throw err(500, "BUDGET_STORE_CORRUPT", `Khong mo duoc CSDL vi API: ${e?.message ?? "loi"}`);
    }
    this.recovered = autoRecover ? this.recoverInFlight("startup_recovery") : [];
  }

  get sessionId() { return this.#sessionId; }

  #assertOpen() { if (this.#closed || !this.#db) throw err(409, "BUDGET_CLOSED", "Kho vi API da dong."); }
  #sql(q) { return this.#db.prepare(q); }
  #openNow(provider = null) {
    if (provider !== null) assertProvider(provider);
    this.#assertOpen();
    return assertClock(this.#o.now);
  }
  #secCtx() {
    let liveKeys = [];
    let keyFingerprints = [];
    try {
      const raw = this.#o.liveKeys?.();
      if (Array.isArray(raw)) liveKeys = raw.filter((v) => typeof v === "string" && v.length > 0);
    } catch { /* bo qua */ }
    try {
      const raw = this.#o.keyFingerprints?.();
      if (Array.isArray(raw)) keyFingerprints = raw.filter((v) => typeof v === "string" && HEX_SHA256.test(v));
    } catch { /* bo qua */ }
    return { liveKeys, keyFingerprints };
  }
  #currentRedactor() {
    const { liveKeys } = this.#secCtx();
    const base = this.#o.redact ?? DEFAULT_REDACT;
    if (!liveKeys.length) return base;
    const extra = makeRedactor({ tokens: liveKeys });
    return (text, opts = {}) => extra(base(text, opts), opts);
  }
  #sanitizeText(val, max = 500) {
    try { return redactLog(String(val ?? ""), this.#currentRedactor()).slice(0, max); } catch { return "[DA_LOC]"; }
  }
  #safeLog(level, msg) { try { this.#o.log({ level, source: "api-budget", msg: this.#sanitizeText(msg, 500) }); } catch { /* bo qua */ } }
  #loadPricingDoc() {
    if (this.#o.pricing !== null) return typeof this.#o.pricing === "function" ? this.#o.pricing() : this.#o.pricing;
    return loadPricingFile(this.#o.pricingFile);
  }
  #tryPricingDoc() { try { return this.#loadPricingDoc(); } catch { return null; } }
  #readBillingRecord(provider) {
    try { this.#o.local.reload?.(); return this.#o.local.apiBilling(provider); } catch { return null; }
  }
  #readOrgVerifyRecord(provider) {
    try { this.#o.local.reload?.(); return this.#o.local.apiOrgVerify?.(provider) ?? null; } catch { return null; }
  }
  #checkBilling(wallet, record, keyFingerprint, nowDate) {
    return checkBillingConfirmation(record, {
      provider: wallet.provider, identity: this.#o.identity, keyFingerprint,
      orgOrWorkspaceId: wallet.org_or_workspace_id, periodId: wallet.period_id, periodExpiresAt: wallet.expires_at, nowDate,
    });
  }
  #checkOrgVerify(wallet, record, keyFingerprint) {
    return checkOrgVerification(record, {
      provider: wallet.provider, identity: this.#o.identity, keyFingerprint,
      orgOrWorkspaceId: wallet.org_or_workspace_id,
    });
  }
  #getWalletRow(provider) {
    const row = this.#sql("SELECT * FROM wallets WHERE provider = ?").get(provider);
    if (!row) throw err(500, "BUDGET_STORE_CORRUPT", `Thieu vi ${provider}.`);
    return row;
  }
  #resById(id) { return this.#sql("SELECT * FROM reservations WHERE id = ?").get(id); }
  #requireRes(id) {
    if (typeof id !== "string" || !id.trim()) throw err(400, "BUDGET_INVALID_INPUT", "Thieu reservationId.");
    const row = this.#resById(id);
    if (!row) throw err(404, "BUDGET_NOT_FOUND", `Khong tim thay ${id}.`);
    return row;
  }
  #tx(fn) {
    this.#assertOpen();
    this.#db.exec("BEGIN IMMEDIATE");
    try { const res = fn(); this.#db.exec("COMMIT"); return res; }
    catch (e) { try { this.#db.exec("ROLLBACK"); } catch { /* bo qua */ } throw e; }
  }
  #initSchema() {
    const nowIso = assertClock(this.#o.now).toISOString();
    this.#tx(() => {
      if (this.#sql("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'").get()) {
        const meta = Object.fromEntries(this.#sql("SELECT k, v FROM meta").all().map((r) => [r.k, r.v]));
        if (Object.keys(meta).length && (meta.kind !== "orchestra-api-budget" || meta.schema_version !== "1")) {
          throw err(500, "BUDGET_STORE_CORRUPT", "Tep SQLite vi API sai loai/phien ban.");
        }
      }
      this.#db.exec(`
        CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS sessions (
          session_id TEXT PRIMARY KEY, pid INTEGER NOT NULL, machine TEXT NOT NULL, user TEXT NOT NULL,
          started_at TEXT NOT NULL, heartbeat_at TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('active', 'closed'))
        );
        CREATE TABLE IF NOT EXISTS wallets (
          provider TEXT PRIMARY KEY CHECK (provider IN ('openai', 'anthropic')),
          enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
          kill_switch INTEGER NOT NULL DEFAULT 0 CHECK (kill_switch IN (0, 1)),
          org_or_workspace_id TEXT, period_id TEXT, period_key TEXT, credit_micro_usd INTEGER, expires_at TEXT,
          turn_cap_micro_usd INTEGER NOT NULL DEFAULT ${MICRO_USD},
          daily_cap_micro_usd INTEGER NOT NULL DEFAULT ${10 * MICRO_USD},
          exhausted INTEGER NOT NULL DEFAULT 0 CHECK (exhausted IN (0, 1)),
          exhausted_at TEXT, exhausted_code TEXT, exhausted_period_id TEXT, updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS reservations (
          id TEXT PRIMARY KEY, provider TEXT NOT NULL CHECK (provider IN ('openai', 'anthropic')),
          org_or_workspace_id TEXT NOT NULL, period_id TEXT NOT NULL, period_key TEXT,
          reconciled_period_id TEXT, reconciled_period_key TEXT, owner_session_id TEXT,
          turn_id TEXT NOT NULL, wo_id TEXT, round INTEGER NOT NULL DEFAULT 1, model TEXT NOT NULL, day_utc TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('in_flight', 'settled', 'unsettled', 'reconciled', 'released')),
          payload_bytes INTEGER NOT NULL, input_tokens_upper INTEGER NOT NULL, max_output_tokens INTEGER NOT NULL,
          upper_micro_usd INTEGER NOT NULL, rates_json TEXT NOT NULL,
          input_tokens INTEGER, output_tokens INTEGER, usage_json TEXT, actual_micro_usd INTEGER,
          unsettled_reason TEXT, reconciled_note TEXT, reconciled_by_machine TEXT, reconciled_by_user TEXT,
          reconciled_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, settled_at TEXT
        );
        CREATE TABLE IF NOT EXISTS audit_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, provider TEXT NOT NULL, kind TEXT NOT NULL,
          reservation_id TEXT, period_id TEXT, amount_micro_usd INTEGER, detail TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_audit_prov_id ON audit_events (provider, id DESC);
      `);
      // Nang cap tu dong CSDL cu neu thieu cot period_key / owner_session_id hoac CHECK thieu trang thai 'released'.
      const wCols = new Set(this.#sql("PRAGMA table_info(wallets)").all().map((r) => r.name));
      if (!wCols.has("period_key")) this.#db.exec("ALTER TABLE wallets ADD COLUMN period_key TEXT");
      this.#db.exec("UPDATE wallets SET period_key = period_id WHERE period_key IS NULL AND period_id IS NOT NULL");
      const rSqlRow = this.#sql("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'reservations'").get();
      if (rSqlRow && !String(rSqlRow.sql ?? "").includes("'released'")) {
        const oldCols = new Set(this.#sql("PRAGMA table_info(reservations)").all().map((r) => r.name));
        this.#db.exec(`
          CREATE TABLE reservations_v2 (
            id TEXT PRIMARY KEY, provider TEXT NOT NULL CHECK (provider IN ('openai', 'anthropic')),
            org_or_workspace_id TEXT NOT NULL, period_id TEXT NOT NULL, period_key TEXT,
            reconciled_period_id TEXT, reconciled_period_key TEXT, owner_session_id TEXT,
            turn_id TEXT NOT NULL, wo_id TEXT, round INTEGER NOT NULL DEFAULT 1, model TEXT NOT NULL, day_utc TEXT NOT NULL,
            status TEXT NOT NULL CHECK (status IN ('in_flight', 'settled', 'unsettled', 'reconciled', 'released')),
            payload_bytes INTEGER NOT NULL, input_tokens_upper INTEGER NOT NULL, max_output_tokens INTEGER NOT NULL,
            upper_micro_usd INTEGER NOT NULL, rates_json TEXT NOT NULL,
            input_tokens INTEGER, output_tokens INTEGER, usage_json TEXT, actual_micro_usd INTEGER,
            unsettled_reason TEXT, reconciled_note TEXT, reconciled_by_machine TEXT, reconciled_by_user TEXT,
            reconciled_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, settled_at TEXT
          );
        `);
        const pkExpr = oldCols.has("period_key") ? "COALESCE(period_key, period_id)" : "period_id";
        const rpkExpr = oldCols.has("reconciled_period_key") ? "COALESCE(reconciled_period_key, reconciled_period_id)" : "reconciled_period_id";
        const osExpr = oldCols.has("owner_session_id") ? "owner_session_id" : "NULL";
        this.#db.exec(`
          INSERT INTO reservations_v2 (
            id, provider, org_or_workspace_id, period_id, period_key, reconciled_period_id, reconciled_period_key,
            owner_session_id, turn_id, wo_id, round, model, day_utc, status, payload_bytes, input_tokens_upper,
            max_output_tokens, upper_micro_usd, rates_json, input_tokens, output_tokens, usage_json, actual_micro_usd,
            unsettled_reason, reconciled_note, reconciled_by_machine, reconciled_by_user, reconciled_at,
            created_at, updated_at, settled_at
          ) SELECT
            id, provider, org_or_workspace_id, period_id, ${pkExpr}, reconciled_period_id, ${rpkExpr},
            ${osExpr}, turn_id, wo_id, round, model, day_utc, status, payload_bytes, input_tokens_upper,
            max_output_tokens, upper_micro_usd, rates_json, input_tokens, output_tokens, usage_json, actual_micro_usd,
            unsettled_reason, reconciled_note, reconciled_by_machine, reconciled_by_user, reconciled_at,
            created_at, updated_at, settled_at
          FROM reservations;
          DROP TABLE reservations;
          ALTER TABLE reservations_v2 RENAME TO reservations;
        `);
      } else {
        const rCols = new Set(this.#sql("PRAGMA table_info(reservations)").all().map((r) => r.name));
        if (!rCols.has("period_key")) this.#db.exec("ALTER TABLE reservations ADD COLUMN period_key TEXT");
        if (!rCols.has("reconciled_period_key")) this.#db.exec("ALTER TABLE reservations ADD COLUMN reconciled_period_key TEXT");
        if (!rCols.has("owner_session_id")) this.#db.exec("ALTER TABLE reservations ADD COLUMN owner_session_id TEXT");
        this.#db.exec("UPDATE reservations SET period_key = period_id WHERE period_key IS NULL");
        this.#db.exec(
          "UPDATE reservations SET reconciled_period_key = reconciled_period_id"
          + " WHERE reconciled_period_id IS NOT NULL AND reconciled_period_key IS NULL",
        );
      }
      if (!this.#sql("PRAGMA table_info(reservations)").all().some((r) => r.name === "mandate_id")) {
        this.#db.exec("ALTER TABLE reservations ADD COLUMN mandate_id TEXT");
      }
      this.#db.exec(`
        CREATE INDEX IF NOT EXISTS idx_res_mandate ON reservations (mandate_id);
        CREATE INDEX IF NOT EXISTS idx_res_prov_status ON reservations (provider, status);
        CREATE INDEX IF NOT EXISTS idx_res_prov_period ON reservations (provider, period_id, status);
        CREATE INDEX IF NOT EXISTS idx_res_prov_pkey ON reservations (provider, period_key, status);
        CREATE INDEX IF NOT EXISTS idx_res_owner_status ON reservations (owner_session_id, status);
        CREATE INDEX IF NOT EXISTS idx_res_prov_day ON reservations (provider, day_utc, status);
        CREATE INDEX IF NOT EXISTS idx_res_prov_turn ON reservations (provider, turn_id, status);
      `);
      this.#sql("INSERT OR IGNORE INTO meta (k, v) VALUES ('kind', 'orchestra-api-budget'), ('schema_version', '1')").run();
      const ins = this.#sql("INSERT OR IGNORE INTO wallets (provider, updated_at) VALUES (?, ?)");
      for (const p of API_KEY_ALLOWED_PROVIDERS) ins.run(p, nowIso);
      this.#sql(
        "INSERT OR REPLACE INTO sessions (session_id, pid, machine, user, started_at, heartbeat_at, status)"
        + " VALUES (?, ?, ?, ?, ?, ?, 'active')",
      ).run(this.#sessionId, this.#ownerPid, this.#o.identity.machine, this.#o.identity.user, nowIso, nowIso);
    });
  }
  #audit(nowIso, provider, kind, detail, { reservationId = null, periodId = null, amountMicro = null } = {}) {
    const safePeriod = periodId == null ? null : this.#sanitizeText(periodId, 128);
    this.#sql("INSERT INTO audit_events (at, provider, kind, reservation_id, period_id, amount_micro_usd, detail) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(nowIso, provider, kind, reservationId, safePeriod, amountMicro, this.#sanitizeText(detail, 500));
  }
  isCreditExhausted(provider, httpStatus, errorCode, errorMessage = "", errorDetailCode = null) {
    return isCreditExhaustedError(provider, { httpStatus, errorCode, errorDetailCode, errorMessage, pricingDoc: this.#tryPricingDoc() });
  }
  classifyError(provider, opts = {}) { return classifyApiError(provider, { ...opts, pricingDoc: this.#tryPricingDoc() }); }
  #checkPeriod(wallet, nowMs) {
    const failP = (code, message, expired = false) => ({
      ok: false, code, message, expires_at: wallet.expires_at ?? null, expired, expiring_soon: false, remaining_days: 0,
    });
    if (!wallet.org_or_workspace_id || !wallet.period_id || !Number.isSafeInteger(wallet.credit_micro_usd)
        || wallet.credit_micro_usd <= 0 || !wallet.expires_at) {
      return failP("BUDGET_NOT_CONFIGURED", `Chua nhap ky credit cho ${wallet.provider}.`);
    }
    const parsed = parseDateOrDateTime(wallet.expires_at, true);
    if (!parsed || parsed.ms <= nowMs) return failP("BUDGET_PERIOD_EXPIRED", `Ky credit ${wallet.period_id} da het han.`, true);
    const remMs = parsed.ms - nowMs;
    return {
      ok: true, code: null, message: null, expires_at: wallet.expires_at,
      expired: false, expiring_soon: remMs <= WARN_DAYS * DAY_MS, remaining_days: remDays(remMs),
    };
  }
  // C21-15 & C21-19: tinh tong chi theo period_key noi bo on dinh; ban ghi 'released' tinh 0 cho moi tran.
  #computeTotals(provider, periodKey, dayUtc, turnId = null) {
    const amt = "CASE WHEN status = 'released' THEN 0 WHEN status IN ('settled', 'reconciled') THEN actual_micro_usd ELSE upper_micro_usd END";
    return this.#sql(`
      SELECT
        COALESCE(SUM(CASE WHEN (status = 'settled' AND COALESCE(period_key, period_id) = ?)
          OR (status = 'reconciled' AND COALESCE(reconciled_period_key, period_key, reconciled_period_id, period_id) = ?)
          THEN actual_micro_usd ELSE 0 END), 0) AS spent_micro_usd,
        COALESCE(SUM(CASE WHEN status = 'in_flight' THEN upper_micro_usd ELSE 0 END), 0) AS reserved_micro_usd,
        COALESCE(SUM(CASE WHEN status = 'in_flight' THEN 1 ELSE 0 END), 0) AS in_flight_count,
        COALESCE(SUM(CASE WHEN status = 'unsettled' THEN upper_micro_usd ELSE 0 END), 0) AS unsettled_micro_usd,
        COALESCE(SUM(CASE WHEN status = 'unsettled' THEN 1 ELSE 0 END), 0) AS unsettled_count,
        COALESCE(SUM(CASE WHEN day_utc = ? THEN ${amt} ELSE 0 END), 0) AS daily_used_micro_usd,
        COALESCE(SUM(CASE WHEN turn_id = ? THEN ${amt} ELSE 0 END), 0) AS turn_used_micro_usd
      FROM reservations WHERE provider = ?
    `).get(periodKey ?? null, periodKey ?? null, dayUtc, turnId ?? null, provider);
  }
  #isSessionDead(sRow) {
    if (!sRow || sRow.status !== "active") return true;
    if (sRow.session_id === this.#sessionId) return false;
    if (sRow.machine !== this.#o.identity.machine) return false;
    if (sRow.pid === process.pid) return !LIVE_SESSIONS.has(sRow.session_id);
    return !this.#isProcessAlive(sRow.pid);
  }
  #unsettleInTx({
    provider = null, reservationId = null, ownerSessionId = null, onlyDeadSessions = false,
    includeOwnAndDead = false, reason, auditKind = "unsettled", auditDetail = reason, nowIso,
  }) {
    const cleanReason = this.#sanitizeText(reason ?? "request_failed", 200);
    const rows = this.#sql(
      "SELECT * FROM reservations WHERE status = 'in_flight'"
      + " AND (? IS NULL OR id = ?) AND (? IS NULL OR provider = ?)"
      + " AND (? IS NULL OR owner_session_id = ?) ORDER BY rowid ASC",
    ).all(reservationId, reservationId, provider, provider, ownerSessionId, ownerSessionId);
    const getSess = this.#sql("SELECT * FROM sessions WHERE session_id = ?");
    const closeSess = this.#sql("UPDATE sessions SET status = 'closed', heartbeat_at = ? WHERE session_id = ? AND status = 'active'");
    const upd = this.#sql("UPDATE reservations SET status = 'unsettled', unsettled_reason = ?, updated_at = ? WHERE id = ?");
    const moved = [];
    for (const r of rows) {
      if (onlyDeadSessions || includeOwnAndDead) {
        const isOwn = r.owner_session_id === this.#sessionId;
        if (onlyDeadSessions && isOwn) continue;
        if (!isOwn && r.owner_session_id != null) {
          const sRow = getSess.get(r.owner_session_id);
          if (!this.#isSessionDead(sRow)) continue;
          if (sRow && sRow.status === "active") closeSess.run(nowIso, sRow.session_id);
        }
      }
      upd.run(cleanReason, nowIso, r.id);
      this.#audit(nowIso, r.provider, auditKind, auditDetail, { reservationId: r.id, periodId: r.period_id, amountMicro: r.upper_micro_usd });
      moved.push(formatReservation({ ...r, status: "unsettled", unsettled_reason: cleanReason, updated_at: nowIso }));
    }
    return moved;
  }
  #detachController(provider, id) {
    const map = this.#active.get(provider), entry = map?.get(id);
    if (!entry) return;
    map.delete(id);
    entry.detach?.();
  }
  // C21-09: dang ky bo dieu khien cho ca luot (giu xuyen qua settle() va recheckTree() cuoi).
  beginTurn(provider, { turnId = `turn-${randomUUID()}`, signal = null } = {}) {
    assertProvider(provider);
    this.#assertOpen();
    const latch = this.#memHalted.get(provider);
    if (latch) throw err(409, latch.kill ? "BUDGET_KILL_SWITCH" : "BUDGET_DISABLED", latch.msg);
    const ac = new AbortController();
    let detach = null;
    if (signal && typeof signal.addEventListener === "function") {
      if (signal.aborted) ac.abort(signal.reason ?? err(409, "BUDGET_ABORTED", "Luot ra da bi huy."));
      else {
        const onAbort = () => ac.abort(signal.reason ?? err(409, "BUDGET_ABORTED", "Luot ra da bi huy."));
        signal.addEventListener("abort", onAbort, { once: true });
        detach = () => signal.removeEventListener("abort", onAbort);
      }
    }
    const handleId = randomUUID();
    const map = this.#turns.get(provider);
    map.set(handleId, { ac, turnId, detach });
    return {
      signal: ac.signal,
      finish: () => {
        const entry = map.get(handleId);
        if (!entry) return;
        map.delete(handleId);
        entry.detach?.();
      },
    };
  }
  #drainControllers(provider) {
    const reqMap = this.#active.get(provider);
    const turnMap = this.#turns.get(provider);
    const activeTurnIds = new Set();
    const reqList = [];
    if (reqMap) {
      for (const e of reqMap.values()) {
        if (e.turnId) activeTurnIds.add(e.turnId);
        e.detach?.();
        reqList.push(e.ac);
      }
      reqMap.clear();
    }
    const turnList = [];
    let extraTurns = 0;
    if (turnMap) {
      for (const e of turnMap.values()) {
        e.detach?.();
        turnList.push(e.ac);
        if (!e.turnId || !activeTurnIds.has(e.turnId)) extraTurns += 1;
      }
      turnMap.clear();
    }
    return { controllers: [...reqList, ...turnList], abortedCount: reqList.length + extraTurns };
  }
  #checkWalletGates(wallet, { keyFingerprint, nowDate, billingRecord, orgVerifyRecord, requireEnabled = false, clearKillSwitch = false }) {
    // C21-14: neu dang chot dung trong RAM (chua ghi duoc xuong SQLite), chan ngay.
    const latch = this.#memHalted.get(wallet.provider);
    if (latch) {
      return { ok: false, code: latch.kill ? "BUDGET_KILL_SWITCH" : "BUDGET_DISABLED", message: latch.msg };
    }
    if (wallet.kill_switch === 1 && clearKillSwitch !== true) {
      return { ok: false, code: "BUDGET_KILL_SWITCH", message: `Vi ${wallet.provider} dang khoa boi nut Tat ngay.` };
    }
    if (wallet.exhausted === 1) {
      return { ok: false, code: "BUDGET_EXHAUSTED", message: `Ky credit ${wallet.period_id} da het (${wallet.exhausted_code ?? "credit"}).` };
    }
    const period = this.#checkPeriod(wallet, nowDate.getTime());
    if (!period.ok) return { ok: false, code: period.code, message: period.message, autoDisable: period.code === "BUDGET_PERIOD_EXPIRED" };
    const orgVerify = this.#checkOrgVerify(wallet, orgVerifyRecord, keyFingerprint);
    if (!orgVerify.ok) return { ok: false, code: orgVerify.code, message: orgVerify.message };
    const confirm = this.#checkBilling(wallet, billingRecord, keyFingerprint, nowDate);
    if (!confirm.ok) return { ok: false, code: confirm.code, message: confirm.message, autoDisable: confirm.code === "BUDGET_BILLING_EXPIRED" };
    if (requireEnabled && wallet.enabled !== 1) return { ok: false, code: "BUDGET_DISABLED", message: `Vi API ${wallet.provider} dang tat.` };
    return { ok: true, period, orgVerify, confirm };
  }
  #autoDisableIfExpired(provider, gate, nowIso) {
    if (!gate?.autoDisable) return;
    try {
      this.#tx(() => {
        const w = this.#getWalletRow(provider);
        if (w.enabled !== 1) return;
        this.#sql("UPDATE wallets SET enabled = 0, updated_at = ? WHERE provider = ?").run(nowIso, provider);
        this.#audit(nowIso, provider, "auto_disable", `reason=${gate.code}`, { periodId: w.period_id });
      });
    } catch { /* bo qua */ }
  }
  configurePeriod(provider, {
    org_or_workspace_id, period_id, credit_usd, expires_at, turn_cap_usd = 1, daily_cap_usd = 10, start_new_period = false,
  } = {}) {
    const nowDate = this.#openNow(provider);
    if (typeof start_new_period !== "boolean") throw err(400, "BUDGET_INVALID_INPUT", "start_new_period phai la boolean.");
    const secCtx = this.#secCtx();
    const orgId = assertOrgOrWorkspaceId(provider, org_or_workspace_id, secCtx);
    const periodId = assertPeriodId(period_id, secCtx);
    const creditMicro = toMicro(credit_usd, { min: 0.01, label: "credit_usd" });
    const turnCapMicro = toMicro(turn_cap_usd, { min: 0.01, max: 10_000, label: "turn_cap_usd" });
    const dailyCapMicro = toMicro(daily_cap_usd, { min: 0.01, label: "daily_cap_usd" });
    if (turnCapMicro > dailyCapMicro) throw err(400, "BUDGET_INVALID_CAP", "turn_cap_usd > daily_cap_usd.");
    const nowIso = nowDate.toISOString();
    const parsedExp = parseDateOrDateTime(expires_at, true);
    if (!parsedExp) throw err(400, "BUDGET_INVALID_INPUT", "expires_at khong hop le.");
    if (parsedExp.ms <= nowDate.getTime()) throw err(400, "BUDGET_PERIOD_EXPIRED", "expires_at da qua.");
    let invalidated = false;
    let orgChanged = false;
    this.#tx(() => {
      const cur = this.#getWalletRow(provider);
      orgChanged = cur.org_or_workspace_id !== orgId;
      // D21-08: tach sua ky hien hanh (giu nguyen period_key va chi da chot) khoi thao tac mo ky moi tuong minh.
      if (start_new_period && cur.period_key && !orgChanged && cur.period_id === periodId && cur.expires_at === expires_at) {
        throw err(400, "BUDGET_INVALID_INPUT", "Mo ky moi can ma ky hoac ngay het han moi.");
      }
      const isNewPeriod = !cur.period_key || orgChanged || start_new_period === true;
      invalidated = orgChanged || isNewPeriod || cur.period_id !== periodId || cur.expires_at !== expires_at;
      const nextPeriodKey = isNewPeriod ? randomUUID() : cur.period_key;
      this.#sql(
        "UPDATE wallets SET org_or_workspace_id = ?, period_id = ?, period_key = ?, credit_micro_usd = ?, expires_at = ?,"
        + " turn_cap_micro_usd = ?, daily_cap_micro_usd = ?, enabled = ?, exhausted = ?,"
        + " exhausted_at = ?, exhausted_code = ?, exhausted_period_id = ?, updated_at = ? WHERE provider = ?",
      ).run(
        orgId, periodId, nextPeriodKey, creditMicro, expires_at, turnCapMicro, dailyCapMicro, invalidated ? 0 : cur.enabled,
        isNewPeriod ? 0 : cur.exhausted, isNewPeriod ? null : cur.exhausted_at, isNewPeriod ? null : cur.exhausted_code,
        isNewPeriod ? null : cur.exhausted_period_id, nowIso, provider,
      );
      const detail = `org=${orgId} period=${periodId} new_period=${isNewPeriod} credit=${microToUsd(creditMicro)} expires=${expires_at}`;
      const auditKind = isNewPeriod && cur.period_key ? "open_new_period" : "configure_period";
      this.#audit(nowIso, provider, auditKind, detail, { periodId, amountMicro: creditMicro });
    });
    if (invalidated) try { this.#o.local.removeApiBilling(provider); } catch { /* fail-closed */ }
    if (orgChanged) try { this.#o.local.removeApiOrgVerify?.(provider); } catch { /* fail-closed */ }
    this.#safeLog("info", `Cau hinh ky credit ${provider}: ${periodId}, ${microToUsd(creditMicro)} USD`);
    return this.status(provider);
  }
  openNewPeriod(provider, opts = {}) {
    return this.configurePeriod(provider, { ...opts, start_new_period: true });
  }
  confirmBillingGuard(provider, { keyFingerprint, guard } = {}) {
    const nowDate = this.#openNow(provider);
    if (typeof keyFingerprint !== "string" || !HEX_SHA256.test(keyFingerprint)) throw err(409, "BUDGET_KEY_FINGERPRINT", "Sai key_fingerprint.");
    const normalizedGuard = validateBillingGuardInput(provider, guard);
    const nowIso = nowDate.toISOString();
    const wallet = this.#getWalletRow(provider);
    const period = this.#checkPeriod(wallet, nowDate.getTime());
    if (!period.ok) throw err(409, period.code, period.message);
    const record = {
      provider, ...this.#o.identity, key_fingerprint: keyFingerprint,
      org_or_workspace_id: wallet.org_or_workspace_id, period_id: wallet.period_id,
      period_expires_at: wallet.expires_at, guard: normalizedGuard, confirmed_at: nowIso,
    };
    this.#o.local.setApiBilling(provider, record);
    this.#tx(() => this.#audit(nowIso, provider, "confirm_billing",
      `org=${wallet.org_or_workspace_id} fp=${keyFingerprint.slice(0, 12)}`, { periodId: wallet.period_id }));
    this.#safeLog("warn", `Owner xac nhan chot phia hang ${provider} (ky ${wallet.period_id})`);
    return { ok: true, confirmation: record, status: this.#checkBilling(wallet, record, keyFingerprint, nowDate) };
  }
  recordOrgVerification(provider, { keyFingerprint, orgOrWorkspaceId, observedOrg = null, observedWorkspace = null } = {}) {
    const nowDate = this.#openNow(provider);
    if (typeof keyFingerprint !== "string" || !HEX_SHA256.test(keyFingerprint)) throw err(409, "BUDGET_KEY_FINGERPRINT", "Sai key_fingerprint.");
    const orgId = assertOrgOrWorkspaceId(provider, orgOrWorkspaceId, this.#secCtx());
    const obsOrg = typeof observedOrg === "string" && observedOrg.trim() ? observedOrg.trim() : null;
    const obsWs = typeof observedWorkspace === "string" && observedWorkspace.trim() ? observedWorkspace.trim() : null;
    // C21-08: OpenAI bat buoc khop openai-organization (khong chap nhan chi co openai-project).
    const validObserved = (provider === "openai" ? [obsOrg] : [obsOrg, obsWs]).filter(Boolean);
    if (!validObserved.includes(orgId)) {
      throw err(409, "BUDGET_ORG_MISMATCH", "Dinh danh to chuc/workspace phia hang khong khop.");
    }
    const wallet = this.#getWalletRow(provider);
    if (wallet.org_or_workspace_id && wallet.org_or_workspace_id !== orgId) {
      throw err(409, "BUDGET_ORG_MISMATCH", "Dinh danh to chuc/workspace lech voi vi hien hanh.");
    }
    const nowIso = nowDate.toISOString();
    const record = {
      provider, ...this.#o.identity, key_fingerprint: keyFingerprint, org_or_workspace_id: orgId,
      observed_org: obsOrg, observed_workspace: obsWs, verified_at: nowIso,
    };
    this.#o.local.setApiOrgVerify?.(provider, record);
    this.#tx(() => this.#audit(nowIso, provider, "verify_org",
      `org=${orgId} fp=${keyFingerprint.slice(0, 12)}`, { periodId: wallet.period_id }));
    return { ok: true, verification: record, status: this.#checkOrgVerify(wallet, record, keyFingerprint) };
  }
  onOrgVerifyFailed(provider, reason = "org_verify_failed") {
    return this.#halt(provider, {
      clearOrgVerify: true, reason, kind: "org_verify_failed",
      code: "BUDGET_ORG_UNVERIFIED", msg: `Xac minh dinh danh vi ${provider} that bai (${reason}); tuyen da tat.`,
    });
  }
  // C21-14: huy moi bo dieu khien va chot trang thai dung trong RAM NGAY truoc khi ghi SQLite.
  #halt(provider, { kill = false, clearBilling = false, clearOrgVerify = false, reason, kind, code, msg }) {
    assertProvider(provider);
    const prevLatch = this.#memHalted.get(provider);
    this.#memHalted.set(provider, {
      kill: Boolean(kill || prevLatch?.kill),
      reason, code: (kill || prevLatch?.kill) ? "BUDGET_KILL_SWITCH" : code, msg,
      clearBilling: Boolean(clearBilling || prevLatch?.clearBilling),
      clearOrgVerify: Boolean(clearOrgVerify || prevLatch?.clearOrgVerify),
    });
    const { controllers, abortedCount } = this.#drainControllers(provider);
    for (const ac of controllers) try { ac.abort(err(409, code, msg)); } catch { /* bo qua */ }
    if (clearBilling) try { this.#o.local.removeApiBilling(provider); } catch { /* bo qua */ }
    if (clearOrgVerify) try { this.#o.local.removeApiOrgVerify?.(provider); } catch { /* bo qua */ }
    const nowIso = this.#openNow(provider).toISOString();
    const effKill = Boolean(kill || prevLatch?.kill);
    const unsettled = this.#tx(() => {
      const wallet = this.#getWalletRow(provider);
      // C21-13: chi chuyen in_flight cua phien nay va cac phien da chet, khong cướp request dang chay cua phien song khac.
      const moved = this.#unsettleInTx({ provider, includeOwnAndDead: true, reason, nowIso });
      const cols = effKill ? "enabled = 0, kill_switch = 1, updated_at = ?" : "enabled = 0, updated_at = ?";
      this.#sql(`UPDATE wallets SET ${cols} WHERE provider = ?`).run(nowIso, provider);
      this.#audit(nowIso, provider, kind, `aborted=${abortedCount} unsettled=${moved.length} reason=${reason}`, { periodId: wallet.period_id });
      return moved;
    });
    this.#memHalted.delete(provider);
    this.#safeLog("warn", `${kind} ${provider}: huy ${abortedCount}, unsettled ${unsettled.length}`);
    return { ok: true, provider, aborted: abortedCount, unsettled_ids: unsettled.map((r) => r.id) };
  }
  onKeyChanged(provider, reason = "key_changed") {
    return this.#halt(provider, {
      clearBilling: true, clearOrgVerify: true, reason, kind: "invalidate_billing",
      code: "BUDGET_ABORTED", msg: "Khoa API da doi hoac bi go.",
    });
  }
  killSwitch(provider, reason = "kill_switch") {
    return this.#halt(provider, { kill: true, reason, kind: "kill_switch", code: "BUDGET_KILL_SWITCH", msg: `Da bam Tat ngay cho ${provider}.` });
  }
  haltChannel(provider, { reason = "channel_halted" } = {}) {
    return this.#halt(provider, { reason, kind: "channel_halted", code: "BUDGET_DISABLED", msg: `Dung kenh API ${provider} (${reason}).` });
  }
  setEnabled(provider, enabled, { keyFingerprint = null, clearKillSwitch = false } = {}) {
    const nowDate = this.#openNow(provider);
    if (typeof enabled !== "boolean") throw err(400, "BUDGET_INVALID_INPUT", "enabled phai la boolean.");
    const nowIso = nowDate.toISOString();
    if (!enabled) {
      this.#tx(() => {
        const w = this.#getWalletRow(provider);
        this.#sql("UPDATE wallets SET enabled = 0, updated_at = ? WHERE provider = ?").run(nowIso, provider);
        this.#audit(nowIso, provider, "disable", "owner_disabled", { periodId: w.period_id });
      });
      return this.status(provider, { keyFingerprint });
    }
    const pricingDoc = this.#loadPricingDoc();
    const provPricing = validateProviderPricing(pricingDoc, provider, validatePricingTable(pricingDoc, nowDate));
    if (!provPricing.ok) throw err(409, provPricing.code, provPricing.message);
    const billingRecord = this.#readBillingRecord(provider);
    const orgVerifyRecord = this.#readOrgVerifyRecord(provider);
    this.#tx(() => {
      const wallet = this.#getWalletRow(provider);
      const gate = this.#checkWalletGates(wallet, { keyFingerprint, nowDate, billingRecord, orgVerifyRecord, clearKillSwitch });
      if (!gate.ok) throw err(409, gate.code, gate.message);
      this.#sql("UPDATE wallets SET enabled = 1, kill_switch = 0, updated_at = ? WHERE provider = ?").run(nowIso, provider);
      this.#audit(nowIso, provider, "enable", clearKillSwitch ? "enabled_clear_kill_switch" : "enabled", { periodId: wallet.period_id });
    });
    return this.status(provider, { keyFingerprint });
  }
  // C21-13: chi phuc hoi ban ghi thuoc phien da chet; muon thu hoi phien khac phai xac nhan request da dung.
  recoverInFlight(reason = "startup_recovery", { forceSessionId = null, confirmedStopped = false } = {}) {
    const nowIso = this.#openNow().toISOString();
    const recovered = this.#tx(() => {
      if (forceSessionId !== null) {
        if (typeof forceSessionId !== "string" || !forceSessionId.trim()) throw err(400, "BUDGET_INVALID_INPUT", "sessionId khong hop le.");
        if (confirmedStopped !== true) {
          throw err(409, "BUDGET_SESSION_ACTIVE", "Can xac nhan request da dung truoc khi thu hoi phien khac.");
        }
        const moved = this.#unsettleInTx({ ownerSessionId: forceSessionId.trim(), reason, auditKind: "recover_in_flight", nowIso });
        this.#sql("UPDATE sessions SET status = 'closed', heartbeat_at = ? WHERE session_id = ?").run(nowIso, forceSessionId.trim());
        return moved;
      }
      return this.#unsettleInTx({ onlyDeadSessions: true, reason, auditKind: "recover_in_flight", nowIso });
    });
    if (recovered.length) this.#safeLog("warn", `Khoi dong: chuyen ${recovered.length} in_flight sang unsettled (${reason})`);
    return recovered;
  }
  #evaluateCall({ provider, model, payload, maxOutputTokens, keyFingerprint, turnId, round, nowDate, pricingDoc, billingRecord, orgVerifyRecord, writeTurn = null }) {
    // A28: lượt viết có trần tiền và số vòng riêng do máy chủ gán; trần ngày và số dư vẫn dùng chung ví.
    const maxRounds = writeTurn ? writeTurn.max_rounds : MAX_ROUNDS_PER_TURN;
    const wallet = this.#getWalletRow(provider);
    const gate = this.#checkWalletGates(wallet, { keyFingerprint, nowDate, billingRecord, orgVerifyRecord, requireEnabled: true });
    if (!gate.ok) return { ...gate, httpStatus: 409 };
    if (!Number.isInteger(round) || round < 1 || round > maxRounds) {
      return { ok: false, code: "BUDGET_ROUND_LIMIT", message: `So vong API phai tu 1 den ${maxRounds}.`, httpStatus: 409 };
    }
    let bound;
    try { bound = computeUpperBound({ provider, model, payload, maxOutputTokens, pricingDoc, nowDate }); } catch (e) {
      return { ok: false, code: e?.code ?? "BUDGET_UPPER_UNCOMPUTABLE", message: e?.message ?? "Khong tinh duoc can tren.", httpStatus: e?.httpStatus ?? 409 };
    }
    const dayUtc = nowDate.toISOString().slice(0, 10);
    const totals = this.#computeTotals(provider, wallet.period_key ?? wallet.period_id, dayUtc, turnId);
    const capFail = (code, message) => ({ ok: false, code, message, httpStatus: 409, upper_usd: bound.upper_usd, upper_micro_usd: bound.upper_micro_usd });
    const turnCapMicro = writeTurn ? writeTurn.cap_micro_usd : wallet.turn_cap_micro_usd;
    if (totals.turn_used_micro_usd + bound.upper_micro_usd > turnCapMicro) {
      return capFail("BUDGET_TURN_CAP", `Vuot tran luot (${microToUsd(turnCapMicro)} USD).`);
    }
    if (totals.daily_used_micro_usd + bound.upper_micro_usd > wallet.daily_cap_micro_usd) {
      return capFail("BUDGET_DAILY_CAP", `Vuot tran ngay (${microToUsd(wallet.daily_cap_micro_usd)} USD).`);
    }
    if (totals.spent_micro_usd + totals.reserved_micro_usd + totals.unsettled_micro_usd + bound.upper_micro_usd > wallet.credit_micro_usd) {
      return capFail("BUDGET_INSUFFICIENT", `Khong du so du kha dung (can ${bound.upper_usd} USD).`);
    }
    const warnings = [
      ...bound.warnings,
      gate.period.expiring_soon && { code: "PERIOD_EXPIRING_SOON", message: `Ky credit sap het han (${wallet.expires_at}).` },
      gate.confirm.expiring_soon && { code: "BILLING_CONFIRM_SOON", message: `Xac nhan chot phia hang sap het han ${confirmDays()} ngay.` },
    ].filter(Boolean);
    return { ok: true, wallet, bound, dayUtc, warnings };
  }
  checkCanCall(provider, { model, payload, maxOutputTokens, keyFingerprint, turnId = "preflight", round = 1 } = {}) {
    const nowDate = this.#openNow(provider);
    let pricingDoc;
    try { pricingDoc = this.#loadPricingDoc(); } catch (e) {
      return { ok: false, code: e?.code ?? "PRICING_LOAD_ERROR", message: e?.message ?? "Loi bang gia.", httpStatus: 409 };
    }
    const res = this.#evaluateCall({
      provider, model, payload, maxOutputTokens, keyFingerprint, turnId, round, nowDate, pricingDoc,
      billingRecord: this.#readBillingRecord(provider), orgVerifyRecord: this.#readOrgVerifyRecord(provider),
    });
    if (!res.ok) {
      this.#autoDisableIfExpired(provider, res, nowDate.toISOString());
      return res;
    }
    const { rates: _r, warnings: _w, ...bound } = res.bound;
    return {
      ok: true, code: null, message: null, httpStatus: 200,
      upper_usd: bound.upper_usd, upper_micro_usd: bound.upper_micro_usd, bound, warnings: res.warnings,
    };
  }
  // C21-16: kiem lai gio, bang gia, xac nhan va trang thai vi ngay truoc khi mo socket HTTPS.
  assertFreshBeforeSend(provider, { reservationId = null, keyFingerprint = null, signal = null } = {}) {
    const nowDate = this.#openNow(provider);
    if (signal?.aborted) throw err(409, "BUDGET_ABORTED", "Yeu cau da bi huy truoc khi mo socket.");
    const latch = this.#memHalted.get(provider);
    if (latch) throw err(409, latch.kill ? "BUDGET_KILL_SWITCH" : "BUDGET_DISABLED", latch.msg);
    const pricingDoc = this.#loadPricingDoc();
    const provPricing = validateProviderPricing(pricingDoc, provider, validatePricingTable(pricingDoc, nowDate));
    if (!provPricing.ok) throw err(409, provPricing.code, provPricing.message);
    const wallet = this.#getWalletRow(provider);
    const gate = this.#checkWalletGates(wallet, {
      keyFingerprint, nowDate, billingRecord: this.#readBillingRecord(provider),
      orgVerifyRecord: this.#readOrgVerifyRecord(provider), requireEnabled: true,
    });
    if (!gate.ok) {
      this.#autoDisableIfExpired(provider, gate, nowDate.toISOString());
      throw err(409, gate.code, gate.message);
    }
    if (reservationId) {
      const row = this.#requireRes(reservationId);
      const wKey = wallet.period_key ?? wallet.period_id;
      const rKey = row.period_key ?? row.period_id;
      if (row.status !== "in_flight" || row.provider !== provider || row.owner_session_id !== this.#sessionId) {
        throw err(409, "BUDGET_NOT_IN_FLIGHT", "Ban ghi giu cho khong con hieu luc truoc khi gui.");
      }
      if (rKey !== wKey || row.org_or_workspace_id !== wallet.org_or_workspace_id) {
        throw err(409, "BUDGET_BILLING_PERIOD", "Ky credit hoac to chuc da doi truoc khi gui.");
      }
    }
    return { ok: true, checked_at: nowDate.toISOString() };
  }
  reserve({ provider, model, payload, maxOutputTokens, keyFingerprint, turnId, woId = null, round = 1, signal = null, writeTurn = null } = {}) {
    assertProvider(provider);
    let writeLimits = null;
    if (writeTurn !== null) {
      if (turnId === undefined) throw err(400, "BUDGET_INVALID_INPUT", "Luot viet bat buoc co turnId.");
      if (!Number.isInteger(writeTurn?.max_rounds) || writeTurn.max_rounds < 1 || writeTurn.max_rounds > 64) {
        throw err(400, "BUDGET_INVALID_INPUT", "max_rounds cua luot viet khong hop le.");
      }
      writeLimits = { max_rounds: writeTurn.max_rounds, cap_micro_usd: toMicro(writeTurn.cap_usd, { min: 0.01, max: 100, label: "cap_usd" }) };
    }
    this.#assertOpen();
    if (signal?.aborted) throw err(409, "BUDGET_ABORTED", "Yeu cau da bi huy truoc khi giu cho.");
    const latch = this.#memHalted.get(provider);
    if (latch) throw err(409, latch.kill ? "BUDGET_KILL_SWITCH" : "BUDGET_DISABLED", latch.msg);
    const effTurnId = turnId === undefined ? `turn-${randomUUID()}` : assertCleanId(turnId, "turnId");
    const effWoId = woId == null ? null : assertCleanId(woId, "woId");
    let expiredGate = null;
    let expiredNowIso = null;
    let committed;
    try {
      committed = this.#tx(() => {
        // C21-16: doc lai gio va cac ban ghi xac nhan SAU khi da giu khoa BEGIN IMMEDIATE.
        const txNowDate = assertClock(this.#o.now);
        const txNowIso = txNowDate.toISOString();
        if (signal?.aborted) throw err(409, "BUDGET_ABORTED", "Yeu cau da bi huy khi cho khoa SQLite.");
        const pricingDoc = this.#loadPricingDoc();
        const billingRecord = this.#readBillingRecord(provider);
        const orgVerifyRecord = this.#readOrgVerifyRecord(provider);
        const check = this.#evaluateCall({
          provider, model, payload, maxOutputTokens, keyFingerprint, turnId: effTurnId, round,
          nowDate: txNowDate, pricingDoc, billingRecord, orgVerifyRecord, writeTurn: writeLimits,
        });
        if (!check.ok) {
          if (check.autoDisable) { expiredGate = check; expiredNowIso = txNowIso; }
          const extra = check.upper_usd !== undefined ? { upper_usd: check.upper_usd, upper_micro_usd: check.upper_micro_usd } : {};
          throw err(check.httpStatus ?? 409, check.code, check.message, extra);
        }
        // Trần của giấy ủy quyền cộng dồn mọi hãng, mọi đợt; kiểm trong cùng khóa nên hai lượt song song không tiêu chung một đồng.
        const mandate = effWoId === null ? null : this.#o.mandateOf(effWoId);
        if (mandate && mandate.cap_usd !== null
            && this.#mandateMicro(mandate.id) + check.bound.upper_micro_usd > Math.round(mandate.cap_usd * MICRO_USD)) {
          throw err(409, "BUDGET_MANDATE_CAP", `Vuot tong ngan sach cua giay uy quyen (${mandate.cap_usd} USD).`, { upper_usd: check.bound.upper_usd });
        }
        const id = randomUUID();
        const periodKey = check.wallet.period_key ?? check.wallet.period_id;
        this.#sql(
          "INSERT INTO reservations (id, provider, org_or_workspace_id, period_id, period_key, owner_session_id,"
          + " turn_id, wo_id, round, model, day_utc, status, payload_bytes, input_tokens_upper,"
          + " max_output_tokens, upper_micro_usd, rates_json, created_at, updated_at, mandate_id)"
          + " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'in_flight', ?, ?, ?, ?, ?, ?, ?, ?)",
        ).run(
          id, provider, check.wallet.org_or_workspace_id, check.wallet.period_id, periodKey, this.#sessionId,
          effTurnId, effWoId, round, model, check.dayUtc, check.bound.payload_bytes, check.bound.input_tokens_upper,
          check.bound.max_output_tokens, check.bound.upper_micro_usd, JSON.stringify(check.bound.rates), txNowIso, txNowIso, mandate?.id ?? null,
        );
        this.#sql("UPDATE sessions SET heartbeat_at = ?, status = 'active' WHERE session_id = ?").run(txNowIso, this.#sessionId);
        this.#audit(txNowIso, provider, "reserve", `model=${model} turn=${effTurnId} round=${round}`, {
          reservationId: id, periodId: check.wallet.period_id, amountMicro: check.bound.upper_micro_usd,
        });
        return { reservation: formatReservation(this.#resById(id)), bound: check.bound, warnings: check.warnings };
      });
    } catch (e) {
      if (expiredGate) this.#autoDisableIfExpired(provider, expiredGate, expiredNowIso ?? assertClock(this.#o.now).toISOString());
      throw e;
    }
    const ac = new AbortController();
    let detach = null;
    if (signal && typeof signal.addEventListener === "function") {
      const onParentAbort = () => {
        ac.abort(signal.reason ?? err(409, "BUDGET_ABORTED", "Yeu cau bi huy."));
        if (!this.#closed) try { this.markUnsettled(committed.reservation.id, "aborted"); } catch { /* da chot */ }
      };
      signal.addEventListener("abort", onParentAbort, { once: true });
      detach = () => signal.removeEventListener("abort", onParentAbort);
    }
    this.#active.get(provider).set(committed.reservation.id, { ac, detach, turnId: effTurnId });
    return {
      reservation: committed.reservation, signal: ac.signal,
      upper_usd: committed.bound.upper_usd, upper_micro_usd: committed.bound.upper_micro_usd, warnings: committed.warnings,
    };
  }
  settle(reservationId, { usage, responseMeta = null } = {}) {
    const nowIso = this.#openNow().toISOString();
    const out = this.#tx(() => {
      const row = this.#requireRes(reservationId);
      if (row.status !== "in_flight") throw err(409, "BUDGET_NOT_IN_FLIGHT", `Ban ghi khong con in_flight (${row.status}).`);
      // C21-12: neu phan hoi bao bac dich vu/vung du lieu khac muc gia da ghim -> giu unsettled va tat tuyen.
      const tierCheck = checkResponsePricingTier(row.provider, { usage, responseMeta });
      if (!tierCheck.ok) {
        const [updated] = this.#unsettleInTx({
          reservationId, reason: tierCheck.reason, auditKind: "pricing_tier_mismatch",
          auditDetail: `${tierCheck.reason}: ${tierCheck.detail}`, nowIso,
        });
        this.#sql("UPDATE wallets SET enabled = 0, updated_at = ? WHERE provider = ?").run(nowIso, row.provider);
        return {
          ok: false, provider: row.provider, code: "BUDGET_TIER_MISMATCH", channelHalted: true,
          msg: `Phan hoi bao bac gia khac gia da ghim (${tierCheck.detail}); giu doi soat va tat tuyen.`, reservation: updated,
        };
      }
      let rates = null;
      try { rates = JSON.parse(row.rates_json); } catch { /* fail-closed */ }
      let cost;
      try { cost = computeUsageCost(row.provider, usage, rates); } catch (e) {
        const reason = typeof e?.reason === "string" ? e.reason : "usage_invalid";
        const [updated] = this.#unsettleInTx({
          reservationId, reason, auditKind: e?.haltChannel ? "usage_unverified_field" : "unsettled",
          auditDetail: `${reason}: ${e?.message ?? "loi"}`, nowIso,
        });
        if (e?.haltChannel) this.#sql("UPDATE wallets SET enabled = 0, updated_at = ? WHERE provider = ?").run(nowIso, row.provider);
        return {
          ok: false, provider: row.provider, code: "BUDGET_USAGE_INVALID", channelHalted: Boolean(e?.haltChannel),
          msg: e?.message ?? "usage khong hop le.", reservation: updated,
        };
      }
      // C21-11: kiem usage voi cac can da luu (input_tokens_upper, max_output_tokens, upper_micro_usd); vuot can -> giu doi soat va tat tuyen.
      const totalIn = row.provider === "openai"
        ? cost.input_tokens : (cost.input_tokens + cost.cache_write_tokens + cost.cache_read_tokens);
      if (totalIn > row.input_tokens_upper || cost.output_tokens > row.max_output_tokens || cost.actual_micro_usd > row.upper_micro_usd) {
        const heldMicro = Math.max(row.upper_micro_usd, cost.actual_micro_usd);
        const detail = `in=${totalIn}/${row.input_tokens_upper} out=${cost.output_tokens}/${row.max_output_tokens}`
          + ` usd=${cost.actual_usd}/${microToUsd(row.upper_micro_usd)}`;
        this.#sql(
          "UPDATE reservations SET status = 'unsettled', upper_micro_usd = ?, input_tokens = ?, output_tokens = ?,"
          + " usage_json = ?, unsettled_reason = 'usage_exceeds_bound', updated_at = ? WHERE id = ?",
        ).run(heldMicro, cost.input_tokens, cost.output_tokens, JSON.stringify(cost), nowIso, reservationId);
        this.#sql("UPDATE wallets SET enabled = 0, updated_at = ? WHERE provider = ?").run(nowIso, row.provider);
        this.#audit(nowIso, row.provider, "usage_bound_exceeded", detail, {
          reservationId, periodId: row.period_id, amountMicro: heldMicro,
        });
        return {
          ok: false, provider: row.provider, code: "BUDGET_USAGE_EXCEEDS_BOUND", channelHalted: true,
          msg: `usage vuot can da giu cho (${detail}); giu doi soat va tat tuyen.`,
          reservation: formatReservation(this.#resById(reservationId)),
        };
      }
      this.#sql(
        "UPDATE reservations SET status = 'settled', input_tokens = ?, output_tokens = ?, usage_json = ?,"
        + " actual_micro_usd = ?, settled_at = ?, updated_at = ? WHERE id = ?",
      ).run(cost.input_tokens, cost.output_tokens, JSON.stringify(cost), cost.actual_micro_usd, nowIso, nowIso, reservationId);
      this.#audit(nowIso, row.provider, "settle", `actual=${cost.actual_usd} in=${cost.input_tokens} out=${cost.output_tokens}`, {
        reservationId, periodId: row.period_id, amountMicro: cost.actual_micro_usd,
      });
      const releasedMicro = Math.max(0, row.upper_micro_usd - cost.actual_micro_usd);
      return {
        ok: true, provider: row.provider, reservation: formatReservation(this.#resById(reservationId)),
        actual_micro_usd: cost.actual_micro_usd, actual_usd: cost.actual_usd,
        released_micro_usd: releasedMicro, released_usd: microToUsd(releasedMicro),
      };
    });
    const { ok, provider, code, channelHalted, msg, ...payload } = out;
    this.#detachController(provider, reservationId);
    if (!ok) {
      this.#safeLog("warn", `${code} o ${reservationId} (${provider}); giu unsettled ${payload.reservation.upper_usd} USD`);
      throw err(409, code, msg, { status: "unsettled", channel_halted: Boolean(channelHalted), reservation: payload.reservation });
    }
    return { ok: true, ...payload };
  }
  // C21-19: nha khoan giu chi khi chac chan request bi tu choi truoc xu ly (401, 403, 400 sai khuon, 429 toc do) hoac chua mo socket.
  releaseRejected(reservationId, reason = "rejected_before_processing") {
    const nowIso = this.#openNow().toISOString();
    const cleanReason = this.#sanitizeText(reason ?? "rejected_before_processing", 200);
    const res = this.#tx(() => {
      const row = this.#requireRes(reservationId);
      if (row.status === "released") return { provider: row.provider, already: true, reservation: formatReservation(row) };
      if (row.status !== "in_flight") throw err(409, "BUDGET_NOT_IN_FLIGHT", `Ban ghi khong con in_flight (${row.status}).`);
      this.#sql(
        "UPDATE reservations SET status = 'released', actual_micro_usd = 0, unsettled_reason = ?,"
        + " settled_at = ?, updated_at = ? WHERE id = ?",
      ).run(cleanReason, nowIso, nowIso, reservationId);
      this.#audit(nowIso, row.provider, "released", cleanReason, { reservationId, periodId: row.period_id, amountMicro: 0 });
      return { provider: row.provider, already: false, reservation: formatReservation(this.#resById(reservationId)) };
    });
    this.#detachController(res.provider, reservationId);
    if (!res.already) this.#safeLog("info", `Nha khoan giu ${reservationId} (${res.provider}, ${cleanReason})`);
    return { ok: true, released: true, already_released: res.already, reservation: res.reservation };
  }
  markUnsettled(reservationId, reason = "request_failed") {
    const nowIso = this.#openNow().toISOString();
    const res = this.#tx(() => {
      const row = this.#requireRes(reservationId);
      if (row.status === "unsettled") return { provider: row.provider, already: true, reservation: formatReservation(row) };
      if (row.status !== "in_flight") throw err(409, "BUDGET_NOT_IN_FLIGHT", `Ban ghi khong con in_flight (${row.status}).`);
      return { provider: row.provider, already: false, reservation: this.#unsettleInTx({ reservationId, reason, nowIso })[0] };
    });
    this.#detachController(res.provider, reservationId);
    if (!res.already) this.#safeLog("warn", `Giu unsettled ${res.reservation.upper_usd} USD cho ${res.provider} (${reason})`);
    return { ok: true, already_unsettled: res.already, reservation: res.reservation };
  }
  // C21-19: khoa dung ky cua ban ghi giu cho; 429 den muon cua ky cu khong duoc khoa ky moi.
  markExhausted(provider, { reservationId = null, errorCode = "credit_balance_exhausted", reason = "credit_exhausted_429" } = {}) {
    const nowIso = this.#openNow(provider).toISOString();
    const rawCode = String(errorCode ?? "credit_balance_exhausted").trim();
    const codeStr = /^[a-z0-9_.-]{1,64}$/i.test(rawCode) ? rawCode : "unknown_provider_error";
    const res = this.#tx(() => {
      const wallet = this.#getWalletRow(provider);
      let updatedRes = null;
      let stalePeriod = false;
      let targetPeriodId = wallet.period_id;
      if (reservationId) {
        const row = this.#requireRes(reservationId);
        if (row.provider !== provider) throw err(400, "BUDGET_PROVIDER", "Ban ghi giu cho sai hang.");
        updatedRes = this.#unsettleInTx({ reservationId, reason, nowIso })[0] ?? formatReservation(row);
        targetPeriodId = row.period_id;
        const wKey = wallet.period_key ?? wallet.period_id;
        const rKey = row.period_key ?? row.period_id;
        if (rKey !== wKey || row.org_or_workspace_id !== wallet.org_or_workspace_id) stalePeriod = true;
      }
      if (stalePeriod) {
        this.#audit(nowIso, provider, "exhausted_stale_period", `code=${codeStr} res_period=${targetPeriodId} cur_period=${wallet.period_id}`, {
          reservationId, periodId: targetPeriodId,
        });
        return { periodId: targetPeriodId, stalePeriod: true, reservation: updatedRes };
      }
      this.#sql("UPDATE wallets SET exhausted = 1, exhausted_at = ?, exhausted_code = ?, exhausted_period_id = ?, updated_at = ? WHERE provider = ?")
        .run(nowIso, codeStr, wallet.period_id, nowIso, provider);
      this.#audit(nowIso, provider, reason === "credit_exhausted_402" ? "exhausted_402" : "exhausted_429", `code=${codeStr}`, {
        reservationId, periodId: wallet.period_id,
      });
      return { periodId: wallet.period_id, stalePeriod: false, reservation: updatedRes };
    });
    if (reservationId) this.#detachController(provider, reservationId);
    if (res.stalePeriod) {
      this.#safeLog("info", `Bo qua 429 het credit ky cu (${res.periodId}) cho ${provider}; khong khoa ky moi`);
      return { ok: true, provider, period_id: res.periodId, stale_period: true, exhausted: false, reservation: res.reservation };
    }
    this.#safeLog("warn", `Vi API ${provider} het credit (${codeStr}): khoa ky ${res.periodId ?? "?"}`);
    return { ok: true, provider, period_id: res.periodId, stale_period: false, exhausted: true, reservation: res.reservation };
  }
  reconcileUnsettled(reservationId, { actual_usd, note = "", apply_to_current_period = false } = {}) {
    this.#assertOpen();
    const actualMicro = toMicro(actual_usd, { min: 0, ceil: true, label: "actual_usd" });
    if (typeof note !== "string" || note.length > 500 || note.includes("\0") || typeof apply_to_current_period !== "boolean") {
      throw err(400, "BUDGET_INVALID_INPUT", "Tham so doi soat khong hop le.");
    }
    const nowIso = assertClock(this.#o.now).toISOString();
    const updated = this.#tx(() => {
      const row = this.#requireRes(reservationId);
      if (row.status !== "unsettled") throw err(409, "BUDGET_NOT_UNSETTLED", `Ban ghi khong phai unsettled (${row.status}).`);
      const wallet = this.#getWalletRow(row.provider);
      const targetPeriod = apply_to_current_period && wallet.period_id ? wallet.period_id : row.period_id;
      const targetKey = apply_to_current_period && (wallet.period_key ?? wallet.period_id)
        ? (wallet.period_key ?? wallet.period_id) : (row.period_key ?? row.period_id);
      this.#sql(
        "UPDATE reservations SET status = 'reconciled', actual_micro_usd = ?, reconciled_period_id = ?,"
        + " reconciled_period_key = ?, reconciled_note = ?, reconciled_by_machine = ?, reconciled_by_user = ?,"
        + " reconciled_at = ?, updated_at = ? WHERE id = ?",
      ).run(actualMicro, targetPeriod, targetKey, note, this.#o.identity.machine, this.#o.identity.user, nowIso, nowIso, reservationId);
      const by = `${this.#o.identity.user}@${this.#o.identity.machine}`;
      const detail = `upper=${microToUsd(row.upper_micro_usd)} actual=${microToUsd(actualMicro)} by=${by} note=${note}`;
      this.#audit(nowIso, row.provider, "reconcile", detail, { reservationId, periodId: targetPeriod, amountMicro: actualMicro });
      return formatReservation(this.#resById(reservationId));
    });
    this.#safeLog("info", `Owner doi soat unsettled ${reservationId} (${updated.provider}): ${updated.upper_usd} -> ${updated.actual_usd} USD`);
    return { ok: true, reservation: updated };
  }
  getReservation(id) {
    this.#assertOpen();
    return typeof id === "string" && id.trim() ? formatReservation(this.#resById(id)) : null;
  }
  #listByStatus(status, provider = null) {
    this.#assertOpen();
    if (provider !== null) assertProvider(provider);
    return this.#sql("SELECT * FROM reservations WHERE status = ? AND (? IS NULL OR provider = ?) ORDER BY rowid ASC")
      .all(status, provider, provider).map(formatReservation);
  }
  listUnsettled(provider) { return this.#listByStatus("unsettled", provider); }
  listInFlight(provider) { return this.#listByStatus("in_flight", provider); }
  #mandateMicro(id) {
    return Number(this.#sql("SELECT COALESCE(SUM(CASE WHEN status = 'released' THEN 0"
      + " WHEN status IN ('settled', 'reconciled') THEN actual_micro_usd ELSE upper_micro_usd END), 0) AS n"
      + " FROM reservations WHERE mandate_id = ?").get(id).n);
  }
  // Đã dùng và đang giữ chỗ của một giấy ủy quyền.
  spendForMandate(id) { this.#assertOpen(); return { usd: microToUsd(this.#mandateMicro(id)) }; }
  // A25-3 Khối 8: chỉ đọc. Tiền thực chi theo WO; lượt chưa chốt số tiền được đếm riêng, không tính vào tổng.
  spendForWos(woIds) {
    this.#assertOpen();
    const ids = [...new Set((Array.isArray(woIds) ? woIds : []).filter((id) => typeof id === "string" && id))];
    let micro = 0, calls = 0, pending = 0;
    for (let i = 0; i < ids.length; i += 200) {
      const part = ids.slice(i, i + 200);
      const row = this.#sql("SELECT"
        + " COALESCE(SUM(CASE WHEN status IN ('settled', 'reconciled') THEN actual_micro_usd ELSE 0 END), 0) AS micro,"
        + " SUM(CASE WHEN status IN ('settled', 'reconciled') THEN 1 ELSE 0 END) AS calls,"
        + " SUM(CASE WHEN status IN ('in_flight', 'unsettled') THEN 1 ELSE 0 END) AS pending"
        + ` FROM reservations WHERE wo_id IN (${part.map(() => "?").join(", ")})`).get(...part);
      micro += Number(row?.micro ?? 0); calls += Number(row?.calls ?? 0); pending += Number(row?.pending ?? 0);
    }
    return { usd: micro / 1e6, calls, pending };
  }
  auditEvents({ provider = null, limit = 100 } = {}) {
    this.#assertOpen();
    if (provider !== null) assertProvider(provider);
    const max = Math.min(500, Math.max(1, Number.isInteger(limit) ? limit : 100));
    return this.#sql("SELECT * FROM audit_events WHERE (? IS NULL OR provider = ?) ORDER BY id DESC LIMIT ?").all(provider, provider, max);
  }
  #providerStatus(provider, { keyFingerprint = null, nowDate, pricingDoc, tableCheck }) {
    assertProvider(provider);
    const wallet = this.#getWalletRow(provider);
    const period = this.#checkPeriod(wallet, nowDate.getTime());
    const totals = this.#computeTotals(provider, wallet.period_key ?? wallet.period_id, nowDate.toISOString().slice(0, 10));
    const creditMicro = Number.isSafeInteger(wallet.credit_micro_usd) ? wallet.credit_micro_usd : 0;
    const availMicro = Math.max(0, creditMicro - totals.spent_micro_usd - totals.reserved_micro_usd - totals.unsettled_micro_usd);
    const provPricing = pricingDoc
      ? validateProviderPricing(pricingDoc, provider, tableCheck)
      : { ok: false, code: "PRICING_LOAD_ERROR", message: "Khong doc duoc bang gia API.", chua_kiem: false, models: [] };
    const billingConfirm = this.#checkBilling(wallet, this.#readBillingRecord(provider), keyFingerprint, nowDate);
    const orgVerify = this.#checkOrgVerify(wallet, this.#readOrgVerifyRecord(provider), keyFingerprint);
    const latch = this.#memHalted.get(provider);
    const effKill = wallet.kill_switch === 1 || Boolean(latch?.kill);
    const effectiveEnabled = !latch && wallet.enabled === 1 && period.ok && orgVerify.ok && billingConfirm.code !== "BUDGET_BILLING_EXPIRED";
    const blockReasons = [
      effKill && { code: "BUDGET_KILL_SWITCH", message: "Nut Tat ngay dang khoa vi." },
      !effectiveEnabled && { code: "BUDGET_DISABLED", message: "Vi API dang tat." },
      wallet.exhausted === 1 && { code: "BUDGET_EXHAUSTED", message: "Ky credit da het." },
      !period.ok && { code: period.code, message: period.message },
      !orgVerify.ok && { code: orgVerify.code, message: orgVerify.message },
      !billingConfirm.ok && { code: billingConfirm.code, message: billingConfirm.message },
      !provPricing.ok && { code: provPricing.code, message: provPricing.message },
    ].filter(Boolean);
    const warnings = [
      period.ok && period.expiring_soon
        && { code: "PERIOD_EXPIRING_SOON", message: `Ky credit sap het han (${wallet.expires_at}, con ${period.remaining_days} ngay).` },
      tableCheck.ok && tableCheck.expiring_soon
        && { code: "PRICING_EXPIRING_SOON", message: `Bang gia sap het han (${tableCheck.valid_until}, con ${tableCheck.remaining_days} ngay).` },
      billingConfirm.ok && billingConfirm.expiring_soon && {
        code: "BILLING_CONFIRM_SOON",
        message: `Xac nhan chot phia hang sap het han ${confirmDays()} ngay (con ${billingConfirm.remaining_days} ngay).`,
      },
      totals.unsettled_count > 0
        && { code: "UNSETTLED_PENDING", message: `Con ${totals.unsettled_count} khoan chua doi soat (${microToUsd(totals.unsettled_micro_usd)} USD).` },
    ].filter(Boolean);
    const last = this.#sql(
      "SELECT id, wo_id, turn_id, round, model, status, upper_micro_usd, actual_micro_usd,"
      + " input_tokens, output_tokens, created_at, settled_at, reconciled_at"
      + " FROM reservations WHERE provider = ? ORDER BY rowid DESC LIMIT 1",
    ).get(provider);
    const secCtx = this.#secCtx();
    const safeOrg = wallet.org_or_workspace_id == null ? null
      : isValidOrgOrWorkspaceId(provider, wallet.org_or_workspace_id, secCtx) ? wallet.org_or_workspace_id : "[DA_LOC]";
    const safePeriod = wallet.period_id == null ? null
      : (PERIOD_ID_RE.test(wallet.period_id) && !isSecretLikeId(wallet.period_id, secCtx)) ? wallet.period_id : "[DA_LOC]";
    const safeOrgVerify = {
      ...orgVerify,
      org_or_workspace_id: orgVerify.org_or_workspace_id == null ? null
        : isValidOrgOrWorkspaceId(provider, orgVerify.org_or_workspace_id, secCtx) ? orgVerify.org_or_workspace_id : "[DA_LOC]",
      observed_org: orgVerify.observed_org == null ? null : this.#sanitizeText(orgVerify.observed_org, 128),
      observed_workspace: orgVerify.observed_workspace == null ? null : this.#sanitizeText(orgVerify.observed_workspace, 128),
    };
    return {
      provider, configured: Boolean(wallet.org_or_workspace_id && wallet.period_id && wallet.credit_micro_usd > 0 && wallet.expires_at),
      enabled: effectiveEnabled, kill_switch: effKill, exhausted: wallet.exhausted === 1,
      exhausted_at: wallet.exhausted_at ?? null, exhausted_code: wallet.exhausted_code ?? null,
      org_or_workspace_id: safeOrg, period_id: safePeriod,
      period_key: wallet.period_key ?? wallet.period_id ?? null, expires_at: wallet.expires_at ?? null,
      credit_usd: microToUsd(creditMicro), spent_usd: microToUsd(totals.spent_micro_usd), reserved_usd: microToUsd(totals.reserved_micro_usd),
      unsettled_usd: microToUsd(totals.unsettled_micro_usd), available_usd: microToUsd(availMicro), daily_used_usd: microToUsd(totals.daily_used_micro_usd),
      daily_cap_usd: microToUsd(wallet.daily_cap_micro_usd), turn_cap_usd: microToUsd(wallet.turn_cap_micro_usd),
      in_flight_count: totals.in_flight_count, unsettled_count: totals.unsettled_count, period,
      pricing: {
        ...tableCheck, ok: provPricing.ok, code: provPricing.code, message: provPricing.message,
        provider_chua_kiem: provPricing.chua_kiem, models: provPricing.models,
      },
      org_verify: safeOrgVerify,
      billing_confirm: billingConfirm, can_call: blockReasons.length === 0, block_reasons: blockReasons, warnings,
      last_turn: last ? {
        ...last, cost_usd: microToUsd(last.actual_micro_usd ?? last.upper_micro_usd),
        upper_usd: microToUsd(last.upper_micro_usd),
        actual_usd: last.actual_micro_usd == null ? null : microToUsd(last.actual_micro_usd),
      } : null,
    };
  }
  status(provider, { keyFingerprint = null, keyFingerprints = null } = {}) {
    const nowDate = this.#openNow();
    let pricingDoc = null, tableCheck;
    try { pricingDoc = this.#loadPricingDoc(); tableCheck = validatePricingTable(pricingDoc, nowDate); }
    catch (e) { tableCheck = { ...pricingTableBase(), chua_kiem: false, code: e?.code ?? "PRICING_LOAD_ERROR", message: e?.message ?? "Loi bang gia." }; }
    if (provider !== undefined) return this.#providerStatus(provider, { keyFingerprint, nowDate, pricingDoc, tableCheck });
    return {
      pricing: tableCheck,
      providers: Object.fromEntries(API_KEY_ALLOWED_PROVIDERS.map((p) => [
        p, this.#providerStatus(p, { keyFingerprint: keyFingerprints?.[p] ?? null, nowDate, pricingDoc, tableCheck }),
      ])),
    };
  }
  // C21-13 & C21-14: huy bo dieu khien ngay truoc khi ghi SQLite va chi chuyen in_flight cua chinh phien nay.
  shutdown(reason = "app_shutdown") {
    if (this.#closed || !this.#db) return { aborted: 0, unsettled_ids: [] };
    let aborted = 0;
    const controllers = [];
    for (const p of API_KEY_ALLOWED_PROVIDERS) {
      const drained = this.#drainControllers(p);
      aborted += drained.abortedCount;
      controllers.push(...drained.controllers);
    }
    for (const ac of controllers) try { ac.abort(err(409, "BUDGET_ABORTED", "App dang dong.")); } catch { /* bo qua */ }
    LIVE_SESSIONS.delete(this.#sessionId);
    const nowIso = assertClock(this.#o.now).toISOString();
    const recovered = this.#tx(() => {
      const moved = this.#unsettleInTx({ ownerSessionId: this.#sessionId, reason, auditKind: "recover_in_flight", nowIso });
      this.#sql("UPDATE sessions SET status = 'closed', heartbeat_at = ? WHERE session_id = ?").run(nowIso, this.#sessionId);
      return moved;
    });
    return { aborted, unsettled_ids: recovered.map((r) => r.id) };
  }
  close() {
    if (this.#closed) return;
    try { this.shutdown("app_close"); } catch { LIVE_SESSIONS.delete(this.#sessionId); }
    this.#closed = true;
    try { this.#db?.close(); } catch { /* bo qua */ }
    this.#db = null;
  }
}
