// A20-d + A21-d + A24-3: bộ chọn người rà chung (hàm thuần, fail-closed) cho kênh CLI thuê bao A20
// và kênh API chỉ đọc A21 (openai, anthropic; mặc định tắt), so hãng theo model thật qua vendor.mjs.
import { reviewerBanned, reviewerConflict } from "./policy-rules.mjs";
import { API_KEY_ALLOWED_PROVIDERS } from "./profiles.mjs";
import { PROJECT_DATA_CLASSES } from "./projects.mjs";
import { vendorsOf } from "./vendor.mjs";

const VENDORS = Object.freeze(["anthropic", "openai", "google"]);
export const REVIEW_CHANNELS = Object.freeze(["cli", "api"]);
const TIERS = new Set(["green", "yellow", "red"]);
const ACCOUNT_ID_RE = /^[a-z0-9][a-z0-9-]{1,31}$/;
const CLI_DEFAULT_KINDS = new Set(["hard", "design"]);

const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const toSet = (v) => (v instanceof Set ? v : new Set(Array.isArray(v) ? v : []));
const lookup = (s, k) => (!k || !s ? "" : s instanceof Map ? s.get(k) ?? "" : isObj(s) && Object.hasOwn(s, k) ? s[k] ?? "" : "");
const hasVendorRule = (v) => Number.isInteger(v) && v >= 1;

function isValidVendorArray(raw) {
  if (!Array.isArray(raw) || raw.length === 0) return false;
  for (let i = 0; i < raw.length; i++) {
    if (!Object.hasOwn(raw, i) || !VENDORS.includes(raw[i])) return false;
  }
  return true;
}

// Người gọi cũ chưa truyền model cho ghế google chỉ giữ hành vi cũ khi không có vendorRule: 1; có cờ thì model rỗng/lạ là chưa rõ hãng (vendor_unknown).
function seatVendors(provider, model, strict, savedVendors) {
  const base = provider === "google" && !strict && (model === undefined || model === null || model === "")
    ? ["google"]
    : vendorsOf(provider, model);
  if (!isValidVendorArray(savedVendors)) return base;
  const merged = new Set(base);
  for (const v of savedVendors) merged.add(v);
  return [...merged];
}

function parseSeat(raw, fallbackModel) {
  if (typeof raw === "string") return { provider: raw, model: fallbackModel, vendors: undefined };
  if (!isObj(raw)) return { provider: null, model: undefined, vendors: undefined };
  const provider = Object.hasOwn(raw, "provider") ? raw.provider : null;
  const model = Object.hasOwn(raw, "model") ? raw.model : fallbackModel;
  const vendors = Object.hasOwn(raw, "vendors") ? raw.vendors : undefined;
  return { provider, model, vendors };
}

function parseDiffCoders(list, strict) {
  if (!Array.isArray(list)) return null;
  const out = new Set();
  for (let i = 0; i < list.length; i++) {
    if (!Object.hasOwn(list, i)) return null;
    const item = list[i];
    if (typeof item === "string") {
      if (!VENDORS.includes(item)) return null;
      out.add(item);
    } else if (isObj(item)) {
      const seat = parseSeat(item, undefined);
      if (!VENDORS.includes(seat.provider)) return null;
      for (const v of seatVendors(seat.provider, seat.model, strict, seat.vendors)) out.add(v);
    } else {
      return null;
    }
  }
  return out;
}

// Chặn cứng người rà trùng hãng người viết hoặc hãng đã góp mã (2 tài khoản hay API/CLI cùng hãng = 1 hãng), và E2 trên orchestra.
export function assertIndependentReviewer(coderProvider, auditorProvider, diffCoders = [], options = {}) {
  const opts = isObj(options) ? options : {};
  const strict = hasVendorRule(Object.hasOwn(opts, "vendorRule") ? opts.vendorRule : undefined);
  const project = Object.hasOwn(opts, "project") ? opts.project : undefined;
  const coderSeat = parseSeat(coderProvider, Object.hasOwn(opts, "coderModel") ? opts.coderModel : undefined);
  const auditorSeat = parseSeat(auditorProvider, Object.hasOwn(opts, "auditorModel") ? opts.auditorModel : undefined);
  if (!VENDORS.includes(coderSeat.provider) || !VENDORS.includes(auditorSeat.provider)) {
    throw Object.assign(new Error("DASH_PROVIDER"), { code: "DASH_PROVIDER", status: 409 });
  }
  const coderVendors = seatVendors(coderSeat.provider, coderSeat.model, strict, coderSeat.vendors);
  const auditorVendors = seatVendors(auditorSeat.provider, auditorSeat.model, strict, auditorSeat.vendors);
  if (auditorVendors.length !== 1) {
    throw Object.assign(new Error("DASH_VENDOR_UNKNOWN"), { code: "DASH_VENDOR_UNKNOWN", reason: "vendor_unknown", status: 409 });
  }
  const diffSet = Array.isArray(diffCoders) ? parseDiffCoders(diffCoders, strict) : new Set();
  if (!diffSet) {
    throw Object.assign(new Error("DASH_PROVIDER"), { code: "DASH_PROVIDER", status: 409 });
  }
  const auditorVendor = auditorVendors[0];
  if (reviewerBanned(project, auditorVendor)) {
    throw Object.assign(new Error("DASH_E2_NO_CLAUDE"), { code: "DASH_E2_NO_CLAUDE", status: 409 });
  }
  const writerVendors = new Set([...coderVendors, ...diffSet]);
  // Không rà thì ghế rà để trống hay trùng hãng đều không sao; "khác model" so tên model hai ghế.
  if (opts.reviewRule === "none") return;
  if (reviewerConflict(opts.reviewRule, {
    vendor: auditorVendor, model: auditorSeat.model, writers: [...writerVendors],
    // Hãng đã góp mã từ trước mà không rõ model thì coi như trùng model.
    seats: [{ vendors: coderVendors, model: coderSeat.model }, ...[...diffSet].map((v) => ({ vendors: [v], model: "" }))],
  })) {
    throw Object.assign(new Error("DASH_SAME_VENDOR"), { code: "DASH_SAME_VENDOR", status: 409 });
  }
}

function normalizeEntry(raw, source, defCh = "cli") {
  const r = typeof raw === "string" ? { provider: raw } : isObj(raw) ? raw : null;
  if (!r) return { channel: defCh, provider: null, account_id: null, source, invalid: true };
  const channel = r.channel ?? defCh, account_id = r.account_id ?? null;
  const provider = Object.hasOwn(r, "provider") ? r.provider : null;
  const badId = channel === "api"
    ? account_id !== null
    : (account_id !== null && (typeof account_id !== "string" || !ACCOUNT_ID_RE.test(account_id)));
  const okVendor = channel === "api" ? API_KEY_ALLOWED_PROVIDERS.includes(provider) : VENDORS.includes(provider);
  const rawModel = Object.hasOwn(r, "model") ? r.model : undefined;
  return {
    channel, provider: provider ?? null, account_id, source,
    auth_epoch: r.auth_epoch ?? null, c06_ok: r.c06_ok !== false, overage_ack_ok: r.overage_ack_ok !== false,
    enabled: r.enabled !== false, kill_switch: r.kill_switch === true, auth_state: r.auth_state ?? "logged_in",
    guard_ok: r.guard_ok !== false, resting: r.resting === true, available: r.available !== false,
    route_enabled: r.route_enabled !== false, budget_ok: r.budget_ok !== false,
    exhausted: r.exhausted === true, model: typeof rawModel === "string" ? rawModel : "", rawModel,
    vendors: Object.hasOwn(r, "vendors") ? r.vendors : undefined,
    invalid: badId || !REVIEW_CHANNELS.includes(channel) || !okVendor,
  };
}

export function selectReviewers(opts = {}) {
  const fail = (reason) => ({ ok: false, status: "blocked", reason, candidates: [], rejected: [], third: null });
  if (!isObj(opts)) return fail("invalid_input");
  const { coder, diffCoders = [], roleAccounts = {}, quota = {}, projectFlags = {} } = opts;
  if (!isObj(roleAccounts) || !isObj(quota) || !isObj(projectFlags)) return fail("invalid_input");
  const rawVendorRule = Object.hasOwn(opts, "vendorRule") ? opts.vendorRule
    : (Object.hasOwn(projectFlags, "vendorRule") ? projectFlags.vendorRule : undefined);
  const strict = hasVendorRule(rawVendorRule);
  const coderSeat = parseSeat(coder, undefined);
  if (!VENDORS.includes(coderSeat.provider)) return fail("invalid_coder");
  const diffSet = parseDiffCoders(diffCoders, strict);
  if (!diffSet) return fail("invalid_diff_coders");
  const tier = projectFlags.tier ?? "green";
  if (!TIERS.has(tier)) return fail("invalid_tier");
  if (projectFlags.noApi !== undefined && typeof projectFlags.noApi !== "boolean") return fail("invalid_input");
  if (projectFlags.dataClass !== undefined && projectFlags.dataClass !== null && typeof projectFlags.dataClass !== "string") {
    return fail("invalid_input");
  }
  if (projectFlags.preferSameVendorCli != null && !VENDORS.includes(projectFlags.preferSameVendorCli)) return fail("invalid_input");

  const coderVendors = seatVendors(coderSeat.provider, coderSeat.model, strict, coderSeat.vendors);
  const coderVendorSet = new Set(coderVendors);
  // A29 C2: "none" thì không cần ai rà; "other_model" thì cùng hãng khác model cũng được.
  const reviewRule = opts.reviewRule ?? projectFlags.reviewRule ?? "other_vendor";
  if (reviewRule === "none") {
    return {
      ok: true, status: "ok", reason: null, rejected: [], third: tier === "red" ? "human" : null,
      candidates: [{ channel: "none", provider: null, account_id: null, source: "policy", vendors: [] }],
    };
  }
  const seats = [...(opts.writerSeats ?? projectFlags.writerSeats ?? []), { vendors: coderVendors, model: coderSeat.model }];
  const conflicts = (writers, vendor, model) => reviewerConflict(reviewRule, { vendor, model, writers: [...writers], seats });
  const isA22 = projectFlags.a22 === true;
  const requireSeatIdentity = isA22 && projectFlags.requireAccountIdentity !== false;
  const banProject = isA22 ? projectFlags.project : undefined;
  const apiEnabled = (!isA22 || projectFlags.autoApi === true) && projectFlags.noApi !== true && projectFlags.apiEnabled === true;
  const apiRoutes = isObj(projectFlags.apiRoutes) ? projectFlags.apiRoutes : null;
  const dataClassBad = projectFlags.dataClass !== undefined && !PROJECT_DATA_CLASSES.includes(projectFlags.dataClass);
  const humanThirdSeat = projectFlags.humanThirdSeat !== false;
  const allowLowFallback = isA22 ? false : Boolean(
    projectFlags.allowLowFallback ?? quota.allowLowFallback ?? projectFlags.allowExhaustedFallback ?? quota.allowExhaustedFallback,
  );
  const unavailable = toSet(quota.unavailable), unavailableCli = toSet(quota.unavailableCli);
  const unavailableApi = toSet(quota.unavailableApi), exhaustedApi = toSet(quota.exhaustedApi);
  const exhaustedVendors = toSet(quota.exhaustedVendors);
  const restingSet = toSet(quota.restingVendors);

  const rawList = [["auditor", "cli"], ["backup", "cli"], ["api", "api"]]
    .flatMap(([k, ch]) => (Array.isArray(roleAccounts[k]) ? roleAccounts[k].map((e) => normalizeEntry(e, k, ch)) : []));
  const rejected = [], primary = [], degraded = [], thirdPool = [];
  const seenCli = new Set(), seenApi = new Set();
  const reject = (e, reason, detail = "", vendors = null) => rejected.push({
    channel: e.channel, provider: e.provider, account_id: e.account_id, source: e.source, reason,
    ...(detail ? { detail } : {}), ...(vendors ? { vendors } : {}),
  });

  for (const e of rawList) {
    if (e.invalid) { reject(e, "invalid_candidate"); continue; }
    const { channel, provider, account_id } = e;
    if (channel === "api" && !apiEnabled) { reject(e, "api_channel_disabled"); continue; }
    const candVendors = seatVendors(provider, e.rawModel, strict, e.vendors);
    if (candVendors.length !== 1) { reject(e, "vendor_unknown", "", candVendors); continue; }
    const candVendor = candVendors[0];
    if (reviewerBanned(banProject, candVendor)) { reject(e, "e2_orchestra_no_claude", "", candVendors); continue; }
    if (conflicts(coderVendorSet, candVendor, e.model)) { reject(e, "same_vendor_coder", "", candVendors); continue; }
    if (channel === "api" && dataClassBad) { reject(e, "api_data_class_forbidden", "", candVendors); continue; }
    if (channel === "api" && (!e.route_enabled || (apiRoutes && apiRoutes[provider] !== true))) { reject(e, "api_route_disabled", "", candVendors); continue; }
    // Cấm tự đổi sang tài khoản thứ hai cùng CLI khi hết lượt hoặc bị chặn (một tài khoản mỗi CLI).
    const seen = channel === "cli" ? seenCli : seenApi;
    if (seen.has(provider) || (channel === "cli" && (exhaustedVendors.has(provider) || exhaustedVendors.has(candVendor)))) {
      reject(e, "same_vendor_no_autoswitch", "", candVendors);
      continue;
    }
    seen.add(provider);

    if (requireSeatIdentity && channel === "cli" && (!account_id || !Number.isInteger(e.auth_epoch) || e.auth_epoch < 1)) {
      reject(e, "missing_account_or_epoch", "", candVendors);
      continue;
    }
    if (isA22 && !e.overage_ack_ok) { reject(e, "overage_ack_missing", "", candVendors); continue; }
    if (isA22 && !e.c06_ok) { reject(e, "c06_missing_or_expired", "", candVendors); continue; }

    // B1-16 & B2-10: tách 429 còn hiệu lực khỏi mức gần hết; tài khoản có account_id chỉ tra hạn mức của chính nó; API bỏ qua hạn mức CLI.
    const qRaw = channel === "api" ? "" : (account_id ? lookup(quota.accounts, account_id) : lookup(quota.providers, provider));
    const lowRaw = channel === "api" ? "" : (account_id ? lookup(quota.lowAccounts, account_id) : lookup(quota.lowProviders, provider));
    const hardWhy = isObj(qRaw) ? (qRaw.kind === "exhausted" ? String(qRaw.reason || "429") : "") : String(qRaw);
    const lowWhy = String((isObj(qRaw) && qRaw.kind === "low" ? qRaw.reason || "" : "") || lowRaw || "");
    const bad = e.resting || restingSet.has(provider) ? "resting"
      : e.kill_switch ? "kill_switch" : !e.enabled ? "disabled"
        : channel === "api" && (e.exhausted || exhaustedApi.has(provider)) ? "api_credit_exhausted"
          : channel === "cli" && e.auth_state !== "logged_in" ? "auth_not_logged_in"
            : !e.guard_ok ? "guard_blocked"
              : channel === "api" && !e.budget_ok ? "api_budget_blocked"
                : !e.available || unavailable.has(provider)
                  || (channel === "cli" ? (unavailableCli.has(provider) || (account_id && unavailable.has(account_id))) : unavailableApi.has(provider))
                  ? "unavailable" : null;
    if (conflicts(diffSet, candVendor, e.model)) { if (!bad && !hardWhy && !lowWhy) thirdPool.push(candVendor); reject(e, "diff_coder_vendor", "", candVendors); continue; }
    if (bad) { reject(e, bad, "", candVendors); continue; }
    if (hardWhy) { reject(e, "quota_exhausted", hardWhy, candVendors); continue; }
    if (lowWhy) {
      if (!allowLowFallback) { reject(e, "quota_low", lowWhy, candVendors); continue; }
      degraded.push({
        channel, provider, account_id, source: e.source, ...(e.model ? { model: e.model } : {}),
        vendors: candVendors, quota_degraded: true, quota_reason: lowWhy,
      });
      continue;
    }
    primary.push({
      channel, provider, account_id, source: e.source, ...(e.model ? { model: e.model } : {}), vendors: candVendors,
    });
  }

  const preferApi = apiEnabled && projectFlags.preferApi === true
    && (!CLI_DEFAULT_KINDS.has(projectFlags.workKind ?? "normal") || projectFlags.preferApiForHard === true);
  const sameCli = projectFlags.preferSameVendorCli ?? null;
  const rank = (c) => (sameCli && c.channel === "cli" && c.provider === sameCli ? -1
    : preferApi ? (c.channel === "api" ? 0 : 1) : (c.channel === "cli" ? 0 : 1));
  // Cùng một kênh thì người rà khác hãng luôn đứng trước người rà cùng hãng.
  const sameVendor = (c) => (coderVendorSet.has(c.vendors[0]) || diffSet.has(c.vendors[0]) ? 1 : 0);
  const order = (a, b) => rank(a) - rank(b) || sameVendor(a) - sameVendor(b);
  const candidates = [...primary.sort(order), ...degraded.sort(order)];

  if (!candidates.length) {
    const exhaustedHit = (r) => r.reason === "same_vendor_no_autoswitch"
      && (exhaustedVendors.has(r.provider) || (Array.isArray(r.vendors) && r.vendors.some((v) => exhaustedVendors.has(v))));
    const others = rejected.filter((r) => r.provider && r.reason !== "same_vendor_coder" && r.reason !== "vendor_unknown");
    const qHit = others.find((r) => r.reason === "quota_exhausted" || r.reason === "quota_low" || exhaustedHit(r));
    const reason = thirdPool.length ? "no_independent_auditor"
      : others.some((r) => r.reason === "overage_ack_missing") ? "overage_ack_missing"
        : others.some((r) => r.reason === "c06_missing_or_expired") ? "c06_missing_or_expired"
          : others.some((r) => ["quota_exhausted", "quota_low", "unavailable", "resting", "api_credit_exhausted", "api_budget_blocked"]
              .includes(r.reason) || exhaustedHit(r)) ? "auditor_unavailable"
            : others.some((r) => ["auth_not_logged_in", "guard_blocked", "kill_switch", "disabled",
                "missing_account_or_epoch"].includes(r.reason))
              ? "account_guard_blocked" : "no_auditor";
    const waitReasons = ["no_independent_auditor", "auditor_unavailable", "c06_missing_or_expired", "overage_ack_missing"];
    const status = waitReasons.includes(reason) ? "wait" : "blocked";
    const stop_account = qHit?.account_id ? { account_id: qHit.account_id, provider: qHit.provider } : null;
    return { ok: false, status, reason, candidates, rejected, third: null, ...(stop_account ? { stop_account } : {}) };
  }

  let third = null;
  if (tier === "red") {
    const firstVendor = candidates[0].vendors[0];
    third = [...candidates.slice(1).map((c) => c.vendors[0]), ...thirdPool]
      .find((v) => !coderVendorSet.has(v) && v !== firstVendor) ?? null;
    if (!third && !humanThirdSeat) return { ok: false, status: "blocked", reason: "no_third", candidates: [], rejected, third: null };
    third ??= "human";
  }
  return { ok: true, status: "ok", reason: null, candidates, rejected, third };
}
