import { projectPolicy, reviewerBanned, reviewerConflict, writerBanned } from "./policy-rules.mjs";
import { createHash } from "node:crypto";
import { selectReviewers } from "./reviewer-selector.mjs";
import { vendorsOf } from "./vendor.mjs";

export const VENDORS = Object.freeze(["anthropic", "openai", "google"]);

const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const hasVendorRule = (v) => Number.isInteger(v) && v >= 1;
const overlaps = (a, b) => Boolean(a && b && a.some((v) => b.includes(v)));
const modelOf = (models, provider) => (isObj(models) && provider && Object.hasOwn(models, provider) ? models[provider] : undefined);
const roleModelOf = (models, role, provider) => {
  if (!isObj(models) || !provider) return undefined;
  if (isObj(models[role]) && Object.hasOwn(models[role], provider)) return models[role][provider];
  return modelOf(models, provider);
};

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

function parseRoleSeat(raw, fallbackModel) {
  if (typeof raw === "string") return { provider: raw, model: fallbackModel, hasModel: fallbackModel !== undefined, savedVendors: undefined };
  if (!isObj(raw)) return { provider: undefined, model: undefined, hasModel: false, savedVendors: undefined };
  const provider = Object.hasOwn(raw, "provider") ? raw.provider : undefined;
  const hasOwnModel = Object.hasOwn(raw, "model");
  const model = hasOwnModel ? raw.model : fallbackModel;
  const savedVendors = Object.hasOwn(raw, "vendors") ? raw.vendors : undefined;
  return { provider, model, hasModel: hasOwnModel || fallbackModel !== undefined, savedVendors };
}

function parseAuthorVendors(list, strict) {
  if (!Array.isArray(list)) return null;
  const out = new Set();
  for (let i = 0; i < list.length; i++) {
    if (!Object.hasOwn(list, i)) return null;
    const item = list[i];
    if (typeof item === "string") {
      if (!VENDORS.includes(item)) return null;
      out.add(item);
    } else if (isObj(item)) {
      const seat = parseRoleSeat(item, undefined);
      if (!VENDORS.includes(seat.provider)) return null;
      for (const v of seatVendors(seat.provider, seat.model, strict, seat.savedVendors)) out.add(v);
    } else {
      return null;
    }
  }
  return out;
}

function frameLocation(frame) {
  if (!frame.startsWith("at ")) return frame;
  const location = frame.slice(3);
  if (!location.endsWith(")")) return location;
  let depth = 0;
  for (let index = location.length - 1; index > 0; index--) {
    if (location[index] === ")") depth++;
    if (location[index] === "(" && --depth === 0 && location[index - 1] === " ") {
      return location.slice(index + 1, -1);
    }
  }
  return location;
}

export function rootCauseSignature({ rgId, failingTestId, firstFrame, repoRoot } = {}) {
  if ([rgId, failingTestId, firstFrame].some((value) => typeof value !== "string" || !value.trim())) {
    throw new Error("WO_SIG");
  }
  const location = frameLocation(firstFrame.trim());
  const parts = /^(.+?):([0-9]+)(?::[0-9]+)?$/.exec(location);
  if (!parts) throw new Error("WO_SIG");

  let [, file, line] = parts;
  // Decode the distro's POSIX file URL even when the app runs on Windows.
  if (file.startsWith("file://")) {
    try {
      file = decodeURIComponent(new URL(file).pathname);
    } catch {
      throw new Error("WO_SIG");
    }
  }
  if (repoRoot && /^(?:[A-Za-z]:[\\/]|[\\/])/.test(repoRoot)) {
    const root = repoRoot.replace(/[\\/]+$/, "");
    if (file.startsWith(root + "/") || file.startsWith(root + "\\")) {
      file = file.slice(root.length + 1);
    }
  }
  return createHash("sha256").update([rgId, failingTestId, file + ":" + line].join("\n")).digest("hex");
}

export class FixTracker {
  #recent;

  // recent (V16-d D5): chữ ký còn nhớ từ trước khi WO dừng ở wait.
  constructor(recent = []) {
    this.#recent = [...recent];
  }

  get recent() {
    return [...this.#recent];
  }

  record(signature) {
    if (typeof signature !== "string" || !/^[0-9a-f]{64}$/.test(signature)) {
      throw new Error("WO_SIG");
    }
    this.#recent = [...this.#recent.slice(-1), signature];
  }

  stuck() {
    return this.#recent.length === 2 && this.#recent[0] === this.#recent[1];
  }

  reset() {
    this.#recent = [];
  }
}

// A20-d / B1-16 / A24-3: chọn người viết theo chuỗi tài khoản; cấm tự đổi tài khoản cùng CLI và cấm gọi lại 429 còn hiệu lực.
export function selectCoderAccount(opts = {}) {
  const {
    chain = [], unavailableVendors = [], unavailableAccounts = [], restingVendors = [],
    quotaAccounts = {}, quotaProviders = {}, lowQuotaAccounts = {}, lowQuotaProviders = {},
    allowLowFallback = false, allowExhaustedFallback = false, a22 = false, project = null,
  } = isObj(opts) ? opts : {};
  const strict = hasVendorRule(isObj(opts) && Object.hasOwn(opts, "vendorRule") ? opts.vendorRule : undefined);
  const banWrite = a22 === true ? projectPolicy(project).ban_write : [];
  const blockedV = new Set(unavailableVendors), blockedA = new Set(unavailableAccounts), resting = new Set(restingVendors);
  const lookup = (s, k) => (!k || !s ? "" : s instanceof Map ? s.get(k) ?? "" : s[k] ?? "");
  const allowLow = a22 ? false : Boolean(allowLowFallback || allowExhaustedFallback);
  const seen = new Set(), primary = [], degraded = [], rejected = [];
  for (const raw of Array.isArray(chain) ? chain : []) {
    const e = typeof raw === "string" ? { provider: raw, account_id: null } : raw;
    if (!isObj(e) || !Object.hasOwn(e, "provider") || !VENDORS.includes(e.provider)) {
      rejected.push({ provider: e?.provider ?? null, account_id: e?.account_id ?? null, reason: "invalid_candidate" });
      continue;
    }
    const { provider, account_id = null } = e;
    const rawModel = Object.hasOwn(e, "model") ? e.model : undefined;
    const model = typeof rawModel === "string" ? rawModel : "";
    const savedVendors = Object.hasOwn(e, "vendors") ? e.vendors : undefined;
    const candVendors = seatVendors(provider, rawModel, strict, savedVendors);
    if (banWrite.length && candVendors.length !== 1) { rejected.push({ provider, account_id, reason: "vendor_unknown" }); continue; }
    if (candVendors.some((v) => banWrite.includes(v))) { rejected.push({ provider, account_id, reason: "e2_orchestra_no_claude" }); continue; }
    if (seen.has(provider)) { rejected.push({ provider, account_id, reason: "same_vendor_no_autoswitch" }); continue; }
    seen.add(provider);
    if (a22 && (!account_id || !Number.isInteger(e.auth_epoch) || e.auth_epoch < 1)) {
      rejected.push({ provider, account_id, reason: "missing_account_or_epoch" });
      continue;
    }
    if (a22 && e.overage_ack_ok === false) { rejected.push({ provider, account_id, reason: "overage_ack_missing" }); continue; }
    if (a22 && e.c06_ok === false) { rejected.push({ provider, account_id, reason: "c06_missing_or_expired" }); continue; }
    const bad = e.resting || resting.has(provider) ? "resting" : e.kill_switch ? "kill_switch" : e.enabled === false ? "disabled"
      : (e.auth_state ?? "logged_in") !== "logged_in" ? "auth_not_logged_in" : e.guard_ok === false ? "guard_blocked"
        : e.available === false || blockedV.has(provider) || (account_id && blockedA.has(account_id)) ? "unavailable" : null;
    if (bad) { rejected.push({ provider, account_id, reason: bad }); continue; }
    const qRaw = account_id ? lookup(quotaAccounts, account_id) : lookup(quotaProviders, provider);
    const lowRaw = account_id ? lookup(lowQuotaAccounts, account_id) : lookup(lowQuotaProviders, provider);
    const hardWhy = isObj(qRaw) ? (qRaw.kind === "exhausted" ? String(qRaw.reason || "429") : "") : String(qRaw);
    const lowWhy = String((isObj(qRaw) && qRaw.kind === "low" ? qRaw.reason || "" : "") || lowRaw || "");
    if (hardWhy) { rejected.push({ provider, account_id, reason: "quota_exhausted", detail: hardWhy }); continue; }
    if (lowWhy) {
      if (!allowLow) { rejected.push({ provider, account_id, reason: "quota_low", detail: lowWhy }); continue; }
      degraded.push({ provider, account_id, ...(model ? { model } : {}), quota_degraded: true, quota_reason: lowWhy });
      continue;
    }
    primary.push({ provider, account_id, ...(model ? { model } : {}) });
  }
  const candidates = [...primary, ...degraded];
  if (!candidates.length) {
    if (rejected.some((r) => r.reason === "overage_ack_missing")) {
      return { ok: false, status: "wait", reason: "overage_ack_missing", candidates, rejected };
    }
    if (rejected.some((r) => r.reason === "c06_missing_or_expired")) {
      return { ok: false, status: "wait", reason: "c06_missing_or_expired", candidates, rejected };
    }
    const qHit = rejected.find((r) => r.reason === "quota_exhausted" || r.reason === "quota_low");
    if (qHit) {
      const stop_account = qHit.account_id ? { account_id: qHit.account_id, provider: qHit.provider } : null;
      return { ok: false, status: "wait", reason: "coder_quota", candidates, rejected, ...(stop_account ? { stop_account } : {}) };
    }
    const guardOnly = rejected.length > 0 && rejected.every((r) =>
      ["auth_not_logged_in", "guard_blocked", "kill_switch", "disabled", "missing_account_or_epoch"].includes(r.reason));
    return { ok: false, status: "blocked", reason: guardOnly ? "account_guard_blocked" : "no_coder", candidates, rejected };
  }
  return { ok: true, status: "ok", reason: null, candidates, rejected };
}

// authors (QUOTA-2 A8 + A24-3): hãng đã có mã trong diff đang rà, không được làm người rà (so theo hãng của model thật).
export function assignRoles(opts = {}) {
  const {
    tier, preference, auditorPreference = null, unavailable = [], unavailableCoders = [], unavailableAuditors = [],
    authors = [], current = null, reviewInProgress = false, humanThirdSeat = true, rotateCoder = false,
    quotaExhausted = [], auditorQuotaExhausted = null, project = null, projectFlags = null, models = null,
  } = isObj(opts) ? opts : {};
  if (!["green", "yellow", "red"].includes(tier)) {
    return { status: "blocked", reason: "invalid_tier" };
  }
  const rawVendorRule = isObj(opts) && Object.hasOwn(opts, "vendorRule") ? opts.vendorRule
    : (isObj(projectFlags) && Object.hasOwn(projectFlags, "vendorRule") ? projectFlags.vendorRule : undefined);
  const strict = hasVendorRule(rawVendorRule);
  const reviewRule = isObj(opts) && opts.reviewRule ? opts.reviewRule : "other_vendor";
  const seats = isObj(opts) && Array.isArray(opts.writerSeats) ? opts.writerSeats : [];
  // Chỉ mức "khác hãng" mới buộc hai vai khác hãng ngay từ lúc chọn người viết.
  const sharesReviewer = (vendors, audVendors) => reviewRule === "other_vendor" && overlaps(vendors, audVendors);
  const authorSet = parseAuthorVendors(authors, strict);
  if (!authorSet) return { status: "blocked", reason: "invalid_diff_coders" };

  const quotaSet = new Set(quotaExhausted);
  const audQuotaSet = new Set(Array.isArray(auditorQuotaExhausted) ? auditorQuotaExhausted : quotaExhausted);
  const audUnavailSet = new Set([...unavailable, ...unavailableAuditors]);
  const available = VENDORS.filter((vendor) => !unavailable.includes(vendor));
  const mapPref = (list, role) => (Array.isArray(list) ? list : []).map((raw) => {
    const p = typeof raw === "string" ? raw : isObj(raw) && Object.hasOwn(raw, "provider") ? raw.provider : undefined;
    const seat = parseRoleSeat(raw, roleModelOf(models, role, p));
    return {
      ...seat,
      modelStr: typeof seat.model === "string" ? seat.model : "",
      vendors: VENDORS.includes(seat.provider) ? seatVendors(seat.provider, seat.model, strict, seat.savedVendors) : null,
    };
  });
  const coderPrefEntries = mapPref(preference, "coder");
  const auditorPrefEntries = mapPref(auditorPreference ?? preference, "auditor");
  const preferred = coderPrefEntries.filter((e) => available.includes(e.provider));
  const preferredAud = auditorPrefEntries.filter((e) => available.includes(e.provider) && !audUnavailSet.has(e.provider));
  const coderBlocked = new Set([...unavailable, ...unavailableCoders, ...quotaSet]);

  const curCoderProv = typeof current?.coder === "string" ? current.coder : isObj(current?.coder) ? current.coder.provider : undefined;
  const curAudProv = typeof current?.auditor === "string" ? current.auditor : isObj(current?.auditor) ? current.auditor.provider : undefined;
  const curCoderFallback = isObj(current) && Object.hasOwn(current, "coder_model") ? current.coder_model : roleModelOf(models, "coder", curCoderProv);
  const curAudFallback = isObj(current) && Object.hasOwn(current, "auditor_model") ? current.auditor_model : roleModelOf(models, "auditor", curAudProv);
  const prevCoderSeat = parseRoleSeat(current?.coder, curCoderFallback);
  const prevAudSeat = parseRoleSeat(current?.auditor, curAudFallback);
  const previousCoder = prevCoderSeat.provider;
  const previousAuditor = prevAudSeat.provider;
  const prevCoderVendors = VENDORS.includes(previousCoder)
    ? seatVendors(previousCoder, prevCoderSeat.model, strict, prevCoderSeat.savedVendors) : null;
  const prevAudVendors = VENDORS.includes(previousAuditor)
    ? seatVendors(previousAuditor, prevAudSeat.model, strict, prevAudSeat.savedVendors) : null;

  const isA22 = projectFlags?.a22 === true;
  const effProject = project ?? projectFlags?.project ?? null;
  const banProject = isA22 ? effProject : null;
  const auditorAvailable = available.includes(previousAuditor) && !audUnavailSet.has(previousAuditor) && !audQuotaSet.has(previousAuditor)
    && Boolean(prevAudVendors && prevAudVendors.length === 1)
    && !(reviewerBanned(banProject, prevAudVendors ?? []));
  const coderAvailable = available.includes(previousCoder) && !coderBlocked.has(previousCoder)
    && !writerBanned(banProject, prevCoderVendors ?? []);
  let coder;
  let coderModel = "";
  let coderVendors;
  let auditor;
  let auditorModel = "";
  let auditorVendors;

  if (current && reviewInProgress) {
    if (reviewRule !== "none" && !VENDORS.includes(previousAuditor)) return { status: "blocked", reason: "invalid_auditor" };
    if (prevAudVendors.length !== 1) return { status: "blocked", reason: "vendor_unknown" };
    if (reviewerBanned(banProject, prevAudVendors ?? [])) {
      return { status: "blocked", reason: "e2_orchestra_no_claude" };
    }
    if (!auditorAvailable) return { status: "wait", reason: "auditor_unavailable" };
    if (prevAudVendors.some((v) => authorSet.has(v))) return { status: "wait", reason: "no_independent_auditor" };
    if (!VENDORS.includes(previousCoder) || overlaps(prevCoderVendors, prevAudVendors)) {
      return { status: "blocked", reason: "invalid_coder" };
    }
    if (writerBanned(banProject, prevCoderVendors)) {
      return { status: "blocked", reason: "e2_orchestra_no_claude" };
    }
    if (!coderAvailable) return { status: "wait", reason: quotaSet.has(previousCoder) ? "coder_quota" : "coder_unavailable" };
    coder = previousCoder;
    coderModel = typeof prevCoderSeat.model === "string" ? prevCoderSeat.model : "";
    coderVendors = prevCoderVendors;
    auditor = previousAuditor;
    auditorModel = typeof prevAudSeat.model === "string" ? prevAudSeat.model : "";
    auditorVendors = prevAudVendors;
  } else {
    const keepCoder = coderAvailable && !rotateCoder && !sharesReviewer(prevCoderVendors, prevAudVendors);
    const coderEntry = keepCoder
      ? {
        provider: previousCoder, model: prevCoderSeat.model, hasModel: prevCoderSeat.hasModel,
        modelStr: typeof prevCoderSeat.model === "string" ? prevCoderSeat.model : "",
        vendors: prevCoderVendors, savedVendors: prevCoderSeat.savedVendors,
      }
      : preferred.find((e) => !coderBlocked.has(e.provider)
        && !writerBanned(banProject, e.vendors)
        && !overlaps(e.vendors, prevCoderVendors) && !sharesReviewer(e.vendors, prevAudVendors));
    if (!coderEntry) {
      const hadQuotaCoder = preferred.some((e) =>
        quotaSet.has(e.provider) && !unavailableCoders.includes(e.provider)
        && !writerBanned(banProject, e.vendors)
        && (!overlaps(e.vendors, prevCoderVendors) || !rotateCoder) && !sharesReviewer(e.vendors, prevAudVendors));
      return hadQuotaCoder ? { status: "wait", reason: "coder_quota" } : { status: "blocked", reason: "no_coder" };
    }

    // Dùng chung bộ chọn người rà (reviewer-selector.mjs): giữ người rà cũ nếu hợp lệ, ngược lại theo preference.
    const rawOrder = [
      ...(auditorAvailable ? [{ provider: previousAuditor, model: prevAudSeat.model, hasModel: prevAudSeat.hasModel, savedVendors: prevAudSeat.savedVendors }] : []),
      ...auditorPrefEntries,
    ];
    const seenKeys = new Set();
    const order = [];
    for (const e of rawOrder) {
      const key = `${e.provider}\0${e.hasModel ? String(e.model) : ""}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      order.push(e.hasModel || e.savedVendors !== undefined
        ? { provider: e.provider, ...(e.hasModel ? { model: e.model } : {}), ...(e.savedVendors !== undefined ? { vendors: e.savedVendors } : {}) }
        : e.provider);
    }
    const coderObj = coderEntry.hasModel || coderEntry.savedVendors !== undefined
      ? {
        provider: coderEntry.provider,
        ...(coderEntry.hasModel ? { model: coderEntry.model } : {}),
        ...(coderEntry.savedVendors !== undefined ? { vendors: coderEntry.savedVendors } : {}),
      }
      : coderEntry.provider;
    const quotaProviders = Object.fromEntries([...audQuotaSet].map((vendor) => [vendor, "429"]));
    const sel = selectReviewers({
      coder: coderObj, diffCoders: authors, roleAccounts: { auditor: order }, reviewRule, writerSeats: seats,
      quota: { unavailable: [...audUnavailSet], providers: quotaProviders },
      projectFlags: {
        ...(projectFlags ?? {}), ...(project ? { project } : {}),
        ...(strict ? { vendorRule: rawVendorRule } : {}), tier, humanThirdSeat,
      },
    });
    if (!sel.ok) {
      if (sel.reason === "auditor_unavailable") {
        const quotaHit = sel.rejected.some((r) => r.reason === "quota_exhausted");
        return quotaHit ? { status: "wait", reason: "auditor_unavailable" } : { status: "blocked", reason: "no_auditor" };
      }
      return { status: sel.status, reason: sel.reason };
    }
    const picked = sel.candidates[0];
    return {
      status: "ok", coder: coderEntry.provider, auditor: picked.provider, third: sel.third,
      ...(coderEntry.modelStr ? { coder_model: coderEntry.modelStr } : {}),
      ...(picked.model ? { auditor_model: picked.model } : {}),
    };
  }

  let third = null;
  if (tier === "red") {
    const thirdEntry = preferredAud.find((e) => !audQuotaSet.has(e.provider)
      && e.vendors.length === 1
      && !reviewerBanned(banProject, e.vendors[0])
      && !coderVendors.includes(e.vendors[0]) && !auditorVendors.includes(e.vendors[0]));
    third = thirdEntry ? thirdEntry.vendors[0] : null;
    if (!third) {
      if (!humanThirdSeat) return { status: "blocked", reason: "no_third" };
      third = "human";
    }
  }
  return {
    status: "ok", coder, auditor, third,
    ...(coderModel ? { coder_model: coderModel } : {}),
    ...(auditorModel ? { auditor_model: auditorModel } : {}),
  };
}

// Đổi người rà sang hãng thứ ba khi người rà hiện tại hết hạn mức giữa lượt (QUOTA-2 R8, R9, R10; A20-d + A24-3 qua selectReviewers).
export function switchAuditor(opts = {}) {
  const {
    tier, preference = [], unavailable = [], authors = [], current, humanThirdSeat = true,
    roleAccounts = null, quota = null, projectFlags = null, project = null, models = null,
  } = isObj(opts) ? opts : {};
  if (!["green", "yellow", "red"].includes(tier)) {
    return { status: "blocked", reason: "invalid_tier" };
  }
  const rawVendorRule = isObj(opts) && Object.hasOwn(opts, "vendorRule") ? opts.vendorRule
    : (isObj(projectFlags) && Object.hasOwn(projectFlags, "vendorRule") ? projectFlags.vendorRule : undefined);
  const strict = hasVendorRule(rawVendorRule);

  const curCoderProv = typeof current?.coder === "string" ? current.coder : isObj(current?.coder) ? current.coder.provider : undefined;
  const curAudProv = typeof current?.auditor === "string" ? current.auditor : isObj(current?.auditor) ? current.auditor.provider : undefined;
  const coderSeat = parseRoleSeat(current?.coder,
    isObj(current) && Object.hasOwn(current, "coder_model") ? current.coder_model : roleModelOf(models, "coder", curCoderProv));
  const audSeat = parseRoleSeat(current?.auditor,
    isObj(current) && Object.hasOwn(current, "auditor_model") ? current.auditor_model : roleModelOf(models, "auditor", curAudProv));
  const coder = coderSeat.provider;
  const previousAuditor = audSeat.provider;
  if (!VENDORS.includes(coder) || !VENDORS.includes(previousAuditor)) {
    return { status: "blocked", reason: "invalid_roles" };
  }
  const coderVendors = seatVendors(coder, coderSeat.model, strict, coderSeat.savedVendors);
  const prevAudVendors = seatVendors(previousAuditor, audSeat.model, strict, audSeat.savedVendors);
  const reviewRule = opts.reviewRule ?? "other_vendor";
  const seats = Array.isArray(opts.writerSeats) ? opts.writerSeats : [];
  if (prevAudVendors.length !== 1 || (reviewRule === "other_vendor" && overlaps(coderVendors, prevAudVendors))) {
    return { status: "blocked", reason: "invalid_roles" };
  }

  const fromApi = current?.auditor_channel === "api";
  const nextQuota = fromApi
    ? {
      ...(quota ?? {}),
      unavailable: [...new Set([...unavailable, ...(quota?.unavailable ?? [])])],
      unavailableApi: [...new Set([previousAuditor, ...(quota?.unavailableApi ?? [])])],
    }
    : {
      ...(quota ?? {}),
      unavailable: [...new Set([...unavailable, previousAuditor, ...(quota?.unavailable ?? [])])],
      exhaustedVendors: [...new Set([previousAuditor, ...prevAudVendors, ...(quota?.exhaustedVendors ?? [])])],
    };

  const attachModels = (list) => (Array.isArray(list) ? list.map((raw) => {
    if (typeof raw === "string") {
      const m = roleModelOf(models, "auditor", raw);
      return m !== undefined ? { provider: raw, model: m } : raw;
    }
    if (isObj(raw) && !Object.hasOwn(raw, "model") && Object.hasOwn(raw, "provider")) {
      const m = roleModelOf(models, "auditor", raw.provider);
      return m !== undefined ? { ...raw, model: m } : raw;
    }
    return raw;
  }) : list);

  let effectiveRoleAccounts;
  if (roleAccounts) {
    effectiveRoleAccounts = isObj(models)
      ? { ...roleAccounts, ...(roleAccounts.auditor ? { auditor: attachModels(roleAccounts.auditor) } : {}), ...(roleAccounts.backup ? { backup: attachModels(roleAccounts.backup) } : {}) }
      : roleAccounts;
  } else {
    const seenKeys = new Set();
    const audList = [];
    for (const raw of Array.isArray(preference) ? preference : []) {
      const p = typeof raw === "string" ? raw : isObj(raw) && Object.hasOwn(raw, "provider") ? raw.provider : undefined;
      const seat = parseRoleSeat(raw, roleModelOf(models, "auditor", p));
      const key = `${seat.provider}\0${seat.hasModel ? String(seat.model) : ""}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      audList.push(seat.hasModel || seat.savedVendors !== undefined
        ? { provider: seat.provider, ...(seat.hasModel ? { model: seat.model } : {}), ...(seat.savedVendors !== undefined ? { vendors: seat.savedVendors } : {}) }
        : seat.provider);
    }
    effectiveRoleAccounts = { auditor: audList };
  }

  const coderInput = coderSeat.hasModel || coderSeat.savedVendors !== undefined
    ? {
      provider: coder,
      ...(coderSeat.hasModel ? { model: coderSeat.model } : {}),
      ...(coderSeat.savedVendors !== undefined ? { vendors: coderSeat.savedVendors } : {}),
    }
    : coder;

  const sel = selectReviewers({
    coder: coderInput, diffCoders: authors, reviewRule, writerSeats: seats,
    roleAccounts: effectiveRoleAccounts,
    quota: nextQuota,
    projectFlags: {
      ...(projectFlags ?? {}), ...(project ? { project } : {}),
      ...(strict ? { vendorRule: rawVendorRule } : {}),
      tier, humanThirdSeat,
      ...(projectFlags?.a22 === true ? { allowLowFallback: false } : {}), allowExhaustedFallback: false,
      ...(fromApi ? { preferSameVendorCli: previousAuditor } : {}),
    },
  });
  if (!sel.ok) {
    const out = sel.reason === "no_auditor" ? { status: "wait", reason: "auditor_unavailable" }
      : { status: sel.status, reason: sel.reason };
    return roleAccounts ? { ...out, selection: sel } : out;
  }
  const picked = sel.candidates[0];
  return roleAccounts
    ? {
      status: "ok", coder, auditor: picked.provider, third: sel.third, auditor_account: picked.account_id,
      auditor_channel: picked.channel, ...(picked.model ? { auditor_model: picked.model } : {}), selection: sel,
    }
    : { status: "ok", coder, auditor: picked.provider, third: sel.third, ...(picked.model ? { auditor_model: picked.model } : {}) };
}
