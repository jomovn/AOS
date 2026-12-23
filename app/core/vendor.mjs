// A24-1: nguồn duy nhất suy hãng, nhóm hạn mức và đọc bản ghi cũ theo model thật (fail-closed).
export const CLAUDE_VIA_AGY_MODELS = Object.freeze([
  "claude-opus-5-5-low",
  "claude-opus-5-5-medium",
  "claude-opus-5-5-high",
  "claude-sonnet-5-5-low",
  "claude-sonnet-5-5-medium",
  "claude-sonnet-5-5-high",
]);

const CLAUDE_VIA_AGY_SET = new Set(CLAUDE_VIA_AGY_MODELS);
// Thứ tự ổn định cho mọi mảng hãng trả về; khớp đặc tả [google, anthropic].
const VENDOR_ORDER = Object.freeze(["google", "anthropic", "openai"]);
const KNOWN_PROVIDERS = new Set(VENDOR_ORDER);
// Mẫu Gemini khớp MODEL_ALLOW.google trong dash.mjs (không import dash.mjs để tránh vòng),
// đồng thời loại chuỗi chứa "claude" (như tiền tố "gemini-claude") để không thu hẹp sai hãng.
const GEMINI_MODEL_RE = /^gemini-[0-9a-z.-]{1,40}$/;

const EMPTY_LIST = Object.freeze([]);
const V_GOOGLE = Object.freeze(["google"]);
const V_ANTHROPIC = Object.freeze(["anthropic"]);
const V_OPENAI = Object.freeze(["openai"]);
const V_GOOGLE_ANTHROPIC = Object.freeze(["google", "anthropic"]);

const G_GEMINI = Object.freeze(["gemini"]);
const G_CLAUDE = Object.freeze(["claude"]);
const G_GEMINI_CLAUDE = Object.freeze(["gemini", "claude"]);

function unknownProviderError() {
  return Object.assign(new Error("VENDOR_UNKNOWN_PROVIDER"), { code: "VENDOR_UNKNOWN_PROVIDER" });
}

function assertProvider(provider) {
  if (typeof provider !== "string" || !KNOWN_PROVIDERS.has(provider)) {
    throw unknownProviderError();
  }
}

function isValidGeminiModel(model) {
  return GEMINI_MODEL_RE.test(model) && !model.includes("claude");
}

function canonicalVendors(set) {
  if (set.size === 0) return EMPTY_LIST;
  if (set.size === 1) {
    if (set.has("google")) return V_GOOGLE;
    if (set.has("anthropic")) return V_ANTHROPIC;
    if (set.has("openai")) return V_OPENAI;
  }
  if (set.size === 2 && set.has("google") && set.has("anthropic")) return V_GOOGLE_ANTHROPIC;
  return Object.freeze(VENDOR_ORDER.filter((vendor) => set.has(vendor)));
}

function isValidVendorArray(raw) {
  if (!Array.isArray(raw) || raw.length === 0) return false;
  for (let i = 0; i < raw.length; i++) {
    if (!Object.hasOwn(raw, i)) return false;
    const item = raw[i];
    if (typeof item !== "string" || !KNOWN_PROVIDERS.has(item)) return false;
  }
  return true;
}

export function vendorsOf(provider, model) {
  assertProvider(provider);
  if (provider === "anthropic") return V_ANTHROPIC;
  if (provider === "openai") return V_OPENAI;
  const name = typeof model === "string" ? model : "";
  if (CLAUDE_VIA_AGY_SET.has(name)) return V_ANTHROPIC;
  if (isValidGeminiModel(name)) return V_GOOGLE;
  return V_GOOGLE_ANTHROPIC;
}

export function groupOf(provider, model) {
  assertProvider(provider);
  if (provider === "anthropic") return V_ANTHROPIC;
  if (provider === "openai") return V_OPENAI;
  const name = typeof model === "string" ? model : "";
  if (CLAUDE_VIA_AGY_SET.has(name)) return G_CLAUDE;
  if (isValidGeminiModel(name)) return G_GEMINI;
  return G_GEMINI_CLAUDE;
}

export function vendorsOfRun(run) {
  if (!run || typeof run !== "object" || Array.isArray(run)) {
    throw unknownProviderError();
  }
  const provider = Object.hasOwn(run, "provider") ? run.provider : undefined;
  const model = Object.hasOwn(run, "model") ? run.model : "";
  const computed = vendorsOf(provider, model);
  const saved = Object.hasOwn(run, "vendors") ? run.vendors : undefined;
  if (!isValidVendorArray(saved)) return computed;
  const merged = new Set(computed);
  for (const vendor of saved) merged.add(vendor);
  return canonicalVendors(merged);
}

// Các ghế đã viết mã trong một việc, kèm model; lượt đã hoàn tác thì không tính.
export function writerSeats(wo) {
  return (Array.isArray(wo?.runs) ? wo.runs : [])
    .filter((run) => run?.role === "coder" && !run.reverted && KNOWN_PROVIDERS.has(run.provider))
    .map((run) => ({ vendors: [...vendorsOfRun(run)], model: typeof run.model === "string" ? run.model : "" }));
}

// A29 B6: lượt rà cuối ghi kèm người rà của mọi phần trước đó. Trả mọi người rà của lượt, để cổng ghép xét từng người.
export const reviewersOfRun = (run) => [run, ...(Array.isArray(run?.parts) ? run.parts : [])]
  .map((r) => ({ vendors: [...vendorsOfRun(r)], model: typeof r?.model === "string" ? r.model : "" }));

export function expandLegacyCoders(list, options = {}) {
  const vendorRule = options && typeof options === "object" && Object.hasOwn(options, "vendorRule")
    ? options.vendorRule : undefined;
  const hasVendorRule = Number.isInteger(vendorRule) && vendorRule >= 1;
  if (list === undefined || list === null) return EMPTY_LIST;
  if (!Array.isArray(list)) throw unknownProviderError();
  if (list.length === 0) return EMPTY_LIST;
  const out = new Set();
  for (let i = 0; i < list.length; i++) {
    if (!Object.hasOwn(list, i)) throw unknownProviderError();
    const item = list[i];
    assertProvider(item);
    if (item === "google" && !hasVendorRule) {
      out.add("google");
      out.add("anthropic");
    } else {
      out.add(item);
    }
  }
  return canonicalVendors(out);
}
