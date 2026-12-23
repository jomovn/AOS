// QUOTA-2 phần B: nhớ hãng nào đang hết hạn mức trên từng máy công ty, để WO sau không gọi lại ngay hãng đó.
import path from "node:path";
import { a24Enabled, atomicWrite, readJson } from "./dash.mjs";
import { groupOf } from "./vendor.mjs";
import { VENDORS } from "./wo-rotation.mjs";

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
const DEFAULT_MS = 30 * MINUTE;
const MAX_MS = 360 * MINUTE;
const USAGE_MS = 5 * MINUTE;
const LOW = 0.1;
const NOTICE_LIMIT = 4096;
const AGY_GROUP_BUCKETS = Object.freeze({
  gemini: Object.freeze(["gemini-5h", "gemini-weekly"]),
  claude: Object.freeze(["3p-5h", "3p-weekly"]),
});
const VALID_GROUPS = Object.freeze(["gemini", "claude", "anthropic", "openai"]);
const VALID_GROUP_SET = new Set(VALID_GROUPS);
const ACCOUNT_ID_RE = /^[a-z0-9][a-z0-9-]{1,31}$/;
const ISO_RESET_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|([+-])(\d{2}):(\d{2}))$/;
export const QUOTA_ACCOUNTS_FILE = "quota-accounts.json";
export const QUOTA_GROUPS_FILE = "quota-groups.json";
const UNIT_MS = { d: 1440 * MINUTE, h: 60 * MINUTE, m: MINUTE, s: 1000 };
const isPlainObj = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const near = (at, now) => Number.isFinite(at) && Number.isFinite(now) && at > now - DAY && at < now + 8 * DAY;

function parseIsoReset(raw) {
  if (typeof raw !== "string") return NaN;
  const m = raw.match(ISO_RESET_RE);
  if (!m) return NaN;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const h = Number(m[4]), mi = Number(m[5]), s = m[6] === undefined ? 0 : Number(m[6]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return NaN;
  if (m[7]) {
    const oh = Number(m[8]), om = Number(m[9]);
    if (oh > 23 || om > 59) return NaN;
  }
  const probe = new Date(Date.UTC(y, mo - 1, d));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== d) return NaN;
  return Date.parse(raw);
}

// B2: ba khuôn giờ làm mới. Mốc ISO và khoảng chỉ tính khi ngay trước có chữ nói về việc làm mới.
const CONTEXT = /reset|retry|try again|available|until|renew|refresh/i;
const ISO = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})(?!\d)/g;
const PART = String.raw`\d{1,6}(?:\.\d{1,3})?\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)(?![a-z])`;
const SPAN = new RegExp(String.raw`\bin\s+(${PART}(?:,?\s*(?:and\s+)?${PART}){0,3})`, "gi");
const CLOCK = /\bresets?\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*([ap])m\s*\(([A-Za-z][\w+/-]{0,63})\)/gi;

function spanMs(text) {
  let total = 0;
  for (const [, value, unit] of text.matchAll(/(\d+(?:\.\d+)?)\s*([dhms])/gi)) {
    total += Number(value) * UNIT_MS[unit.toLowerCase()];
  }
  return Math.round(total);
}

// Lần tới của giờ đó ở múi giờ ghi kèm: NaN khi giờ hoặc múi giờ sai, Infinity khi xa hơn 6 giờ.
function nextClock([, hour, minute = "00", half, timeZone], now) {
  if (hour < 1 || hour > 12 || minute > 59) return NaN;
  const wanted = String(hour % 12 + (half.toLowerCase() === "p" ? 12 : 0)).padStart(2, "0") + ":" + minute;
  let clock;
  try {
    clock = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", hour: "2-digit", minute: "2-digit" });
  } catch {
    return NaN;
  }
  for (let at = (Math.floor(now / MINUTE) + 1) * MINUTE; at <= now + MAX_MS; at += MINUTE) {
    if (clock.format(at) === wanted) return at;
  }
  return Infinity;
}

// Mốc hết ghi nhớ, đọc từ thông báo hết hạn mức của CLI. Không có đúng một mốc ở tương lai thì 30 phút.
export function quotaUntil(notice, now) {
  const text = typeof notice === "string" ? notice.slice(0, NOTICE_LIMIT) : "";
  const inContext = ({ index }) => CONTEXT.test(text.slice(Math.max(0, index - 40), index));
  const marks = new Set([
    ...[...text.matchAll(ISO)].filter(inContext).map(([iso]) => Date.parse(iso)),
    ...[...text.matchAll(SPAN)].filter(inContext).map(([, span]) => now + spanMs(span)),
    ...[...text.matchAll(CLOCK)].map((match) => nextClock(match, now)),
  ]);
  const [until] = marks;
  return marks.size === 1 && until > now ? Math.min(until, now + MAX_MS) : now + DEFAULT_MS;
}

function agyGroupUsage(stdout, now) {
  const empty = { gemini: null, claude: null };
  if (typeof stdout !== "string") return empty;
  let parsed;
  try { parsed = JSON.parse(stdout); } catch { return empty; }
  const cmd = isPlainObj(parsed) && Object.hasOwn(parsed, "command") ? parsed.command : null;
  const data = isPlainObj(cmd) && Object.hasOwn(cmd, "data") ? cmd.data : null;
  const groups = isPlainObj(data) && Object.hasOwn(data, "groups") ? data.groups : null;
  if (!Array.isArray(groups)) return empty;
  const buckets = [];
  for (const group of groups) {
    if (!isPlainObj(group) || !Object.hasOwn(group, "buckets") || !Array.isArray(group.buckets)) return empty;
    for (const bucket of group.buckets) {
      if (!isPlainObj(bucket)) return empty;
      buckets.push(bucket);
    }
  }
  const readGroup = (ids) => {
    const parts = [];
    const zeroResets = [];
    for (const id of ids) {
      const found = buckets.filter((bucket) => Object.hasOwn(bucket, "id") && bucket.id === id);
      if (found.length !== 1) return null;
      const bucket = found[0];
      const value = Object.hasOwn(bucket, "remaining_fraction") ? bucket.remaining_fraction : null;
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) return null;
      const hasReset = Object.hasOwn(bucket, "reset_time") && bucket.reset_time !== undefined && bucket.reset_time !== null;
      let at = null;
      if (hasReset) {
        at = parseIsoReset(bucket.reset_time);
        if (!Number.isFinite(at) || (now !== undefined && !near(at, now))) return null;
      }
      const norm = value === 0 ? 0 : value;
      parts.push(norm);
      if (norm === 0 && at !== null) zeroResets.push(at);
    }
    return { left: Math.min(...parts), resetAt: zeroResets.length ? Math.max(...zeroResets) : null };
  };
  return {
    gemini: readGroup(AGY_GROUP_BUCKETS.gemini),
    claude: readGroup(AGY_GROUP_BUCKETS.claude),
  };
}

// Phần còn lại thấp nhất theo từng nhóm agy (gemini, claude); nhóm thiếu hoặc dữ liệu lạ thì null (chưa rõ).
export function agyLeftGroups(stdout, now) {
  const parsed = agyGroupUsage(stdout, now);
  return {
    gemini: parsed.gemini ? parsed.gemini.left : null,
    claude: parsed.claude ? parsed.claude.left : null,
  };
}

// Phần còn lại thấp nhất trong hai cửa sổ Gemini của agy; khuôn lạ thì null (không biết).
export function agyLeft(stdout) {
  return agyLeftGroups(stdout).gemini;
}

export class QuotaMemory {
  #file;
  #accountFile;
  #groupFile;
  #useGroups;
  #until = new Map();
  #usage = new Map();
  #accountUntil = new Map();
  #accountUsage = new Map();
  #groupUntil = new Map();
  #accountGroupUntil = new Map();

  constructor({ dataDir, now = Date.now, log = () => {}, a24, env }) {
    Object.assign(this, { now, log });
    this.#useGroups = a24 !== undefined ? Boolean(a24) : a24Enabled(env ?? process.env);
    this.#file = path.join(dataDir, "quota.json");
    this.#accountFile = path.join(dataDir, QUOTA_ACCOUNTS_FILE);
    this.#groupFile = path.join(dataDir, QUOTA_GROUPS_FILE);
    try {
      for (const [key, saved] of Object.entries(readJson(this.#file) ?? {})) {
        this.#until.set(key, Object.fromEntries(VENDORS.map((vendor) => [vendor, saved?.[vendor]])));
      }
    } catch (error) {
      this.#until.clear();
      this.log({ level: "warn", msg: "Không đọc được quota.json (" + (error.code ?? "lỗi") + "); coi như chưa nhớ hãng nào hết hạn mức" });
    }
    try {
      const saved = readJson(this.#accountFile);
      if (saved && typeof saved === "object" && !Array.isArray(saved)) {
        for (const [distro, map] of Object.entries(saved)) {
          if (!map || typeof map !== "object" || Array.isArray(map)) continue;
          const clean = Object.fromEntries(Object.entries(map).filter(([id]) => ACCOUNT_ID_RE.test(id)));
          if (Object.keys(clean).length) this.#accountUntil.set(distro.toLowerCase(), clean);
        }
      }
    } catch (error) {
      this.#accountUntil.clear();
      this.log({ level: "warn", msg: "Không đọc được quota-accounts.json (" + (error.code ?? "lỗi") + "); coi như chưa nhớ tài khoản nào hết hạn mức" });
    }
    if (this.#useGroups) try {
      const saved = readJson(this.#groupFile);
      if (isPlainObj(saved) && saved.v === 1) {
        if (isPlainObj(saved.machines)) {
          for (const [distro, map] of Object.entries(saved.machines)) {
            if (!distro) continue;
            const clean = this.#cleanGroupMap(map);
            if (!clean) continue;
            const m = distro.toLowerCase();
            this.#groupUntil.set(m, this.#mergeGroupMaps(this.#groupUntil.get(m), clean));
          }
        }
        if (isPlainObj(saved.accounts)) {
          for (const [distro, acctMap] of Object.entries(saved.accounts)) {
            if (!distro || !isPlainObj(acctMap)) continue;
            const m = distro.toLowerCase();
            const perAcct = this.#accountGroupUntil.get(m) ?? Object.create(null);
            let any = Object.keys(perAcct).length > 0;
            for (const [id, map] of Object.entries(acctMap)) {
              if (!ACCOUNT_ID_RE.test(id)) continue;
              const clean = this.#cleanGroupMap(map);
              if (!clean) continue;
              perAcct[id] = this.#mergeGroupMaps(perAcct[id], clean);
              any = true;
            }
            if (any) this.#accountGroupUntil.set(m, perAcct);
          }
        }
      }
    } catch (error) {
      this.#groupUntil.clear();
      this.#accountGroupUntil.clear();
      this.log({ level: "warn", msg: "Không đọc được quota-groups.json (" + (error.code ?? "lỗi") + "); coi như chưa nhớ nhóm nào hết hạn mức" });
    }
  }

  #cleanGroupMap(map) {
    if (!isPlainObj(map)) return null;
    const out = Object.create(null);
    let count = 0;
    for (const [group, until] of Object.entries(map)) {
      if (!VALID_GROUP_SET.has(group)) continue;
      out[group] = until;
      count++;
    }
    return count ? out : null;
  }

  #mergeGroupMaps(prev, next) {
    if (!prev) return next;
    const merged = Object.assign(Object.create(null), prev);
    for (const g of VALID_GROUPS) {
      if (!Object.hasOwn(next, g)) continue;
      const a = this.#liveUntil(merged[g]), b = this.#liveUntil(next[g]);
      merged[g] = Math.max(a, b) || next[g];
    }
    return merged;
  }

  #id(accountId) {
    if (typeof accountId !== "string" || !ACCOUNT_ID_RE.test(accountId)) throw new Error("QUOTA_ACCOUNT_ID");
    return accountId;
  }

  #liveUntil(until) {
    const now = this.now();
    return Number.isSafeInteger(until) && until > now && until <= now + MAX_MS ? until : 0;
  }

  #remembered(key, vendor, accountId) {
    const until = accountId != null ? this.#accountUntil.get(String(key).toLowerCase())?.[this.#id(accountId)] : this.#until.get(key)?.[vendor];
    return this.#liveUntil(until);
  }

  #legacyUntil(key, provider, accountId) {
    if (accountId != null) return this.#remembered(key, provider, accountId);
    let max = this.#remembered(key, provider);
    const m = String(key).toLowerCase();
    for (const storedKey of this.#until.keys()) {
      if (String(storedKey).toLowerCase() === m) {
        const u = this.#remembered(storedKey, provider);
        if (u > max) max = u;
      }
    }
    return max;
  }

  #rememberedGroup(key, provider, group, accountId) {
    const m = String(key).toLowerCase();
    const raw = accountId != null
      ? this.#accountGroupUntil.get(m)?.[this.#id(accountId)]?.[group]
      : this.#groupUntil.get(m)?.[group];
    const legacy = provider === "google" && group !== "gemini" ? 0 : this.#legacyUntil(key, provider, accountId);
    return Math.max(this.#liveUntil(raw), legacy);
  }

  #persist(file, map, keysOf, forAcct) {
    const saved = {};
    for (const m of map.keys()) {
      const live = keysOf(m).map((n) => [n, forAcct ? this.#remembered(m, null, n) : this.#remembered(m, n)]).filter(([, u]) => u);
      if (live.length) saved[m] = Object.fromEntries(live);
    }
    try { atomicWrite(file, saved); } catch (e) { this.log({ level: "warn", msg: `Không ghi được ${path.basename(file)} (${e.code ?? "lỗi"})` }); }
  }

  #persistGroups() {
    if (!this.#useGroups) return;
    const machines = Object.create(null);
    for (const [m, map] of this.#groupUntil.entries()) {
      const live = Object.create(null);
      let count = 0;
      for (const g of VALID_GROUPS) {
        const u = this.#liveUntil(map?.[g]);
        if (u) { live[g] = u; count++; }
      }
      if (count) machines[m] = live;
    }
    const accounts = Object.create(null);
    for (const [m, acctMap] of this.#accountGroupUntil.entries()) {
      const perAcct = Object.create(null);
      let acctCount = 0;
      for (const [id, map] of Object.entries(acctMap)) {
        const live = Object.create(null);
        let count = 0;
        for (const g of VALID_GROUPS) {
          const u = this.#liveUntil(map?.[g]);
          if (u) { live[g] = u; count++; }
        }
        if (count) { perAcct[id] = live; acctCount++; }
      }
      if (acctCount) accounts[m] = perAcct;
    }
    try {
      atomicWrite(this.#groupFile, { v: 1, machines, accounts });
    } catch (e) {
      this.log({ level: "warn", msg: `Không ghi được ${QUOTA_GROUPS_FILE} (${e.code ?? "lỗi"})` });
    }
  }

  #set(key, vendor, until, accountId) {
    if (accountId == null) {
      this.#until.set(key, { ...this.#until.get(key), [vendor]: until });
      return this.#persist(this.#file, this.#until, () => VENDORS, false);
    }
    const m = String(key).toLowerCase(), id = this.#id(accountId), next = { ...this.#accountUntil.get(m) };
    if (until === undefined) delete next[id]; else next[id] = until;
    if (Object.keys(next).length) this.#accountUntil.set(m, next); else this.#accountUntil.delete(m);
    this.#persist(this.#accountFile, this.#accountUntil, (d) => Object.keys(this.#accountUntil.get(d)), true);
  }

  #setGroups(key, patch, accountId) {
    const m = String(key).toLowerCase();
    if (accountId == null) {
      const next = Object.assign(Object.create(null), this.#groupUntil.get(m));
      for (const [g, val] of Object.entries(patch)) {
        if (val === undefined) delete next[g]; else next[g] = val;
      }
      if (Object.keys(next).length) this.#groupUntil.set(m, next); else this.#groupUntil.delete(m);
      return this.#persistGroups();
    }
    const id = this.#id(accountId);
    const perAcct = Object.assign(Object.create(null), this.#accountGroupUntil.get(m));
    const next = Object.assign(Object.create(null), perAcct[id]);
    for (const [g, val] of Object.entries(patch)) {
      if (val === undefined) delete next[g]; else next[g] = val;
    }
    if (Object.keys(next).length) perAcct[id] = next; else delete perAcct[id];
    if (Object.keys(perAcct).length) this.#accountGroupUntil.set(m, perAcct); else this.#accountGroupUntil.delete(m);
    this.#persistGroups();
  }

  remember(key, vendor, notice, accountId) {
    this.#set(key, vendor, quotaUntil(notice, this.now()), accountId);
  }

  rememberGroup(key, provider, model, notice, accountId) {
    if (!this.#useGroups) return this.remember(key, provider, notice, accountId);
    const groups = groupOf(provider, model);
    if (accountId != null) this.#id(accountId);
    const until = quotaUntil(notice, this.now());
    const patch = Object.create(null);
    for (const g of groups) patch[g] = until;
    this.#setGroups(key, patch, accountId);
  }

  // Lượt thật vừa chạy xong thì kết quả agy usage báo sắp hết có thể không còn đúng: bỏ đi để WO sau đọc lại.
  forget(key, vendor, accountId) {
    const [uMap, uKey] = accountId != null ? [this.#accountUsage, `${String(key).toLowerCase()}:${this.#id(accountId)}`] : [this.#usage, String(key).toLowerCase()];
    if (vendor === "google" && this.reason(key, vendor, accountId)) uMap.delete(uKey);
    if (this.#remembered(key, vendor, accountId)) this.#set(key, vendor, undefined, accountId);
  }

  forgetGroup(key, provider, model, accountId) {
    if (!this.#useGroups) return this.forget(key, provider, accountId);
    const groups = groupOf(provider, model);
    if (accountId != null) this.#id(accountId);
    const m = String(key).toLowerCase();
    if (provider === "google") {
      const usage = this.#freshUsage(key, accountId);
      if (usage?.groups) {
        for (const g of groups) {
          const left = Object.hasOwn(usage.groups, g) ? usage.groups[g] : null;
          const hadIssue = this.#rememberedGroup(key, provider, g, accountId) > 0
            || left === null || typeof left !== "number" || left < LOW;
          if (hadIssue) {
            delete usage.groups[g];
            if (usage.groupResets) delete usage.groupResets[g];
          }
        }
      }
    }
    const existing = accountId != null
      ? this.#accountGroupUntil.get(m)?.[accountId]
      : this.#groupUntil.get(m);
    const patch = Object.create(null);
    let dirtyGroups = false;
    for (const g of groups) {
      if (existing && Object.hasOwn(existing, g)) {
        patch[g] = undefined;
        dirtyGroups = true;
      }
    }
    if (provider !== "google" || groups.includes("gemini")) {
      const legacyUntil = this.#legacyUntil(key, provider, accountId);
      if (legacyUntil > 0) {
        if (accountId != null) {
          this.#set(m, provider, undefined, accountId);
        } else {
          for (const storedKey of [...this.#until.keys()]) {
            if (String(storedKey).toLowerCase() === m && this.#remembered(storedKey, provider)) {
              this.#set(storedKey, provider, undefined);
            }
          }
        }
      }
    }
    if (dirtyGroups) this.#setGroups(key, patch, accountId);
  }

  // A20-03: xóa trắng cache hạn mức và usage của (distro, account_id) khi đổi phiên hoặc xóa tài khoản.
  invalidate(key, accountId) {
    const id = this.#id(accountId), machine = String(key).toLowerCase();
    this.#accountUsage.delete(`${machine}:${id}`);
    if (Object.hasOwn(this.#accountUntil.get(machine) ?? {}, id)) this.#set(machine, null, undefined, id);
    if (!this.#useGroups) return;
    const acctGroups = this.#accountGroupUntil.get(machine);
    if (acctGroups && Object.hasOwn(acctGroups, id)) {
      delete acctGroups[id];
      if (!Object.keys(acctGroups).length) this.#accountGroupUntil.delete(machine);
      this.#persistGroups();
    }
  }

  // Kết quả agy usage, kể cả "không biết", chỉ giữ trong bộ nhớ 5 phút.
  #freshUsage(key, accountId) {
    const m = String(key).toLowerCase();
    const usage = accountId != null ? this.#accountUsage.get(`${m}:${this.#id(accountId)}`) : this.#usage.get(m);
    return usage && Math.abs(this.now() - usage.at) < USAGE_MS ? usage : null;
  }

  needsUsage(key, accountId) { return !this.#remembered(key, "google", accountId) && !this.#freshUsage(key, accountId); }

  needsUsageGroup(key, provider, model, accountId) {
    if (!this.#useGroups) return provider === "google" ? this.needsUsage(key, accountId) : false;
    const groups = groupOf(provider, model);
    if (accountId != null) this.#id(accountId);
    if (provider !== "google") return false;
    for (const g of groups) {
      if (this.#rememberedGroup(key, provider, g, accountId)) return false;
    }
    const usage = this.#freshUsage(key, accountId);
    if (!usage || !usage.groups) return true;
    const now = this.now();
    return groups.some((g) => !Object.hasOwn(usage.groups, g)
      || (usage.groups[g] === 0 && Number.isFinite(usage.groupResets?.[g]) && now >= usage.groupResets[g]));
  }

  setUsage(key, stdout, accountId) {
    const now = this.now();
    const parsed = agyGroupUsage(stdout, now);
    const groups = {
      gemini: parsed.gemini ? parsed.gemini.left : null,
      claude: parsed.claude ? parsed.claude.left : null,
    };
    const groupResets = {
      gemini: parsed.gemini ? parsed.gemini.resetAt : null,
      claude: parsed.claude ? parsed.claude.resetAt : null,
    };
    const rec = { at: now, left: agyLeft(stdout), groups, groupResets };
    const m = String(key).toLowerCase();
    if (accountId != null) this.#accountUsage.set(`${m}:${this.#id(accountId)}`, rec);
    else this.#usage.set(m, rec);
  }

  // B1-16: tách rạch ròi 429 còn hiệu lực (exhausted) khỏi mức gần hết <10% (low).
  state(key, vendor, accountId) {
    const until = this.#remembered(key, vendor, accountId);
    if (until) return { kind: "exhausted", reason: "đang hết hạn mức (đến " + new Date(until).toTimeString().slice(0, 5) + ")" };
    const left = vendor === "google" ? this.#freshUsage(key, accountId)?.left ?? 1 : 1;
    if (left < LOW) return { kind: "low", reason: "còn " + Math.floor(left * 100) + "%" };
    return { kind: "ok", reason: "" };
  }

  // A24-5: hỏi trạng thái theo nhóm model (fail-closed: nhóm chưa rõ trả "chưa rõ", không bao giờ suy thành còn lượt).
  stateGroup(key, provider, model, accountId) {
    if (!this.#useGroups) return this.state(key, provider, accountId);
    const groups = groupOf(provider, model);
    if (accountId != null) this.#id(accountId);
    let maxUntil = 0;
    for (const g of groups) {
      const u = this.#rememberedGroup(key, provider, g, accountId);
      if (u > maxUntil) maxUntil = u;
    }
    if (maxUntil) {
      return {
        kind: "exhausted",
        reason: "đang hết hạn mức (đến " + new Date(maxUntil).toTimeString().slice(0, 5) + ")",
        groups,
      };
    }
    if (provider !== "google") return { kind: "ok", reason: "", groups };
    if (groups.length !== 1) return { kind: "unknown", reason: "chưa rõ", groups };
    const [group] = groups;
    const usage = this.#freshUsage(key, accountId);
    if (!usage || !usage.groups || !Object.hasOwn(usage.groups, group)) {
      return { kind: "unknown", reason: "chưa rõ", groups };
    }
    const left = usage.groups[group];
    if (typeof left !== "number" || !Number.isFinite(left) || left < 0 || left > 1) {
      return { kind: "unknown", reason: "chưa rõ", groups };
    }
    if (left === 0) {
      const resetAt = usage.groupResets?.[group];
      const validReset = Number.isFinite(resetAt) && resetAt > this.now();
      const reason = validReset
        ? "đang hết hạn mức (đến " + new Date(resetAt).toTimeString().slice(0, 5) + ")"
        : "đang hết hạn mức (còn 0%)";
      return {
        kind: "exhausted", reason, groups,
        ...(validReset ? { resets_at: new Date(resetAt).toISOString() } : {}),
      };
    }
    if (left < LOW) return { kind: "low", reason: "còn " + Math.floor(left * 100) + "%", groups };
    return { kind: "ok", reason: "", groups };
  }

  // Câu tiếng Việt vì sao hãng hoặc tài khoản bị xếp sau; chuỗi rỗng là còn dùng bình thường.
  reason(key, vendor, accountId) {
    return this.state(key, vendor, accountId).reason;
  }

  reasonGroup(key, provider, model, accountId) {
    return this.stateGroup(key, provider, model, accountId).reason;
  }
}
