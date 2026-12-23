// V1.7 R10-R12: đọc % còn lại của khung 5 giờ và khung tuần bằng lệnh chính thức của từng hãng, không tốn lượt model.
// Chỉ lấy các con số; email, mã tài khoản, tên thư mục trong đầu ra bị bỏ ngay ở đây. Khuôn lạ thì null ("chưa rõ"), không đoán.
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { groupOf } from "./vendor.mjs";
import { VENDORS } from "./wo-rotation.mjs";

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
export const OPEN_MS = 5 * MINUTE; // mở lại cửa sổ: số đọc trong 5 phút vẫn dùng
export const TURN_MS = MINUTE; // sau mỗi lượt: không đọc dày hơn một phút một lần
export const FORCE_MS = 5000; // bấm làm mới liên tục
export const QUOTA_CACHE_FILE = "quota-cache.json";
export const CACHE_MAX_AGE_MS = 7 * DAY;
const CACHE_MAX_BYTES = 1024 * 1024;
const READ_TIMEOUT_MS = 20_000;
const UNSURE_MAX = 3;
const ACCOUNT_ID_RE = /^[a-z0-9][a-z0-9-]{1,31}$/;
const DISTRO_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const DISTRO_IDENTITY_RE = /^[0-9a-f]{64}$/;
const CACHE_ENTRY_KEYS = new Set(["distro", "distro_identity", "kind", "key", "auth_epoch", "at", "status", "numbers", "groups"]);
const RETRYABLE_RENAME = new Set(["EPERM", "EBUSY", "EACCES"]);
const RENAME_WAIT = new Int32Array(new SharedArrayBuffer(4));

const percent = (value) => typeof value === "number" && value >= 0 && value <= 100;
const left = (used) => Math.floor(100 - used);
// Giờ đặt lại phải nằm gần hiện tại: khung dài nhất là 7 ngày.
const near = (at, now) => Number.isFinite(at) && Number.isFinite(now) && at > now - DAY && at < now + 8 * DAY;
const iso = (at) => new Date(at).toISOString();
const isPlainObj = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const ISO_RESET_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|([+-])(\d{2}):(\d{2}))$/;
const AGY_GROUPS = Object.freeze({
  gemini: Object.freeze({ five_hour: "gemini-5h", weekly: "gemini-weekly" }),
  claude: Object.freeze({ five_hour: "3p-5h", weekly: "3p-weekly" }),
});
const unknownAgyGroups = () => ({ gemini: { status: "unknown" }, claude: { status: "unknown" } });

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

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const CLAUDE_RESET = /^([A-Z][a-z]{2}) (\d{1,2}), (\d{1,2})(?::(\d{2}))?([ap])m \(([A-Za-z][\w+/-]{0,63})\)$/;
// "Dec 16, 5:20pm (Asia/Bangkok)" không có năm: thử năm nay và hai năm kề, lấy mốc gần hiện tại.
function claudeReset(text, now) {
  const match = text.match(CLAUDE_RESET);
  if (!match) return NaN;
  const [, name, day, hour, minute = "0", half, timeZone] = match;
  const month = MONTHS.indexOf(name);
  if (month < 0 || hour < 1 || hour > 12 || minute > 59) return NaN;
  let clock;
  try {
    clock = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric",
      day: "numeric", hour: "numeric", minute: "numeric" });
  } catch {
    return NaN;
  }
  const wall = (at) => {
    const part = Object.fromEntries(clock.formatToParts(at).map(({ type, value }) => [type, Number(value)]));
    return Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute);
  };
  const year = new Date(now).getUTCFullYear();
  for (const y of [year, year + 1, year - 1]) {
    const wanted = Date.UTC(y, month, Number(day), hour % 12 + (half === "p" ? 12 : 0), Number(minute));
    // Hai lần trừ độ lệch múi giờ là đủ, kể cả quanh lúc đổi giờ mùa.
    let at = wanted;
    for (let i = 0; i < 2; i++) at -= wall(at) - wanted;
    if (wall(at) === wanted && near(at, now)) return at;
  }
  return NaN;
}

const MODEL_NAME = /^(?:Fable|Opus|Sonnet|Haiku)(?: \d{1,2}(?:\.\d{1,2})?)?(?: only)?$/;
const CLAUDE_LINE = /^Current (session|week \(([^()]{1,40})\)): (\d{1,3})% used(?: · ((?:(?:[0-4]h ?)?(?:[0-5]?\dm )?|5h (?:0?0m )?)of 5h|day [1-7] of 7))?(?: · resets (.+))?$/;
export function readClaude(stdout, now) {
  let reply;
  try { reply = JSON.parse(stdout); } catch { return null; }
  if (reply?.type !== "result" || reply.is_error !== false || reply.num_turns !== 0 || typeof reply.result !== "string") return null;
  const found = { session: [], week: [], models: [] };
  for (const line of reply.result.split("\n")) {
    if (!/^Current (?:session|week)\b/.test(line)) continue;
    const match = line.trim().match(CLAUDE_LINE);
    if (!match) return null;
    const [, kind, name, used, span, reset] = match;
    if (span && span.startsWith("day") === (kind === "session")) return null;
    const at = reset === undefined ? null : claudeReset(reset, now);
    if (!percent(Number(used)) || Number.isNaN(at)) return null;
    const value = { left_pct: left(Number(used)), resets_at: at === null ? null : iso(at) };
    if (kind === "session") found.session.push(value);
    else if (name === "all models") found.week.push(value);
    // Chỉ trả tên model đã biết; tên khác không đưa ra màn hình.
    else found.models.push({ name: MODEL_NAME.test(name) ? name : "model khác", ...value });
  }
  if (found.session.length !== 1 || found.week.length !== 1) return null;
  return { five_hour: found.session[0], weekly: found.week[0], models: found.models };
}

export function readCodex(stdout, now) {
  for (const line of String(stdout ?? "").split("\n")) {
    let reply;
    try { reply = JSON.parse(line); } catch { continue; }
    if (reply?.id !== 2) continue;
    const limits = reply.result?.rateLimits;
    const read = (window, minutes) => {
      const at = typeof window?.resetsAt === "number" ? window.resetsAt * 1000 : NaN;
      return window?.windowDurationMins === minutes && percent(window.usedPercent) && near(at, now)
        ? { left_pct: left(window.usedPercent), resets_at: iso(at) } : null;
    };
    const five_hour = read(limits?.primary, 300), weekly = read(limits?.secondary, 10080);
    return five_hour && weekly ? { five_hour, weekly, models: [] } : null;
  }
  return null;
}

export function readAgyGroups(stdout, now) {
  if (typeof stdout !== "string") return unknownAgyGroups();
  let parsed;
  try { parsed = JSON.parse(stdout); } catch { return unknownAgyGroups(); }
  const cmd = isPlainObj(parsed) && Object.hasOwn(parsed, "command") ? parsed.command : null;
  const data = isPlainObj(cmd) && Object.hasOwn(cmd, "data") ? cmd.data : null;
  const rawGroups = isPlainObj(data) && Object.hasOwn(data, "groups") ? data.groups : null;
  if (!Array.isArray(rawGroups)) return unknownAgyGroups();
  const buckets = [];
  for (const group of rawGroups) {
    if (!isPlainObj(group) || !Object.hasOwn(group, "buckets") || !Array.isArray(group.buckets)) {
      return unknownAgyGroups();
    }
    for (const bucket of group.buckets) {
      if (!isPlainObj(bucket)) return unknownAgyGroups();
      buckets.push(bucket);
    }
  }
  const readBucket = (id) => {
    const found = buckets.filter((item) => Object.hasOwn(item, "id") && item.id === id);
    if (found.length !== 1) return null;
    const bucket = found[0];
    const part = Object.hasOwn(bucket, "remaining_fraction") ? bucket.remaining_fraction : null;
    if (typeof part !== "number" || !Number.isFinite(part) || part < 0 || part > 1) return null;
    const hasReset = Object.hasOwn(bucket, "reset_time") && bucket.reset_time !== undefined && bucket.reset_time !== null;
    const at = hasReset ? parseIsoReset(bucket.reset_time) : null;
    if (hasReset && !near(at, now)) return null;
    const norm = part === 0 ? 0 : part;
    return { left_pct: Math.floor(norm * 100), resets_at: at === null ? null : iso(at) };
  };
  const readGroup = ({ five_hour: fiveId, weekly: weekId }) => {
    const five_hour = readBucket(fiveId), weekly = readBucket(weekId);
    return five_hour && weekly ? { status: "ok", five_hour, weekly } : { status: "unknown" };
  };
  return {
    gemini: readGroup(AGY_GROUPS.gemini),
    claude: readGroup(AGY_GROUPS.claude),
  };
}

export function readAgy(stdout, now) {
  const { gemini } = readAgyGroups(stdout, now);
  return gemini.status === "ok" ? { five_hour: gemini.five_hour, weekly: gemini.weekly, models: [] } : null;
}

const READERS = { anthropic: readClaude, openai: readCodex, google: readAgy };

// Chỉ đúng câu "chưa đăng nhập" của CLI mới tính; lỗi khác là "chưa rõ".
export function loggedOut(provider, { exit_code, stdout = "", stderr_tail = "", timed_out = false, error = null } = {}) {
  if (timed_out || error) return false;
  if (provider === "anthropic") {
    if (exit_code !== 1 && exit_code !== 0) return false;
    try { return JSON.parse(stdout).loggedIn === false; } catch { return false; }
  }
  if (exit_code !== 1) return false;
  return (provider === "openai" ? /^Not logged in\s*$/m : /^Error: not signed in\b/m).test(stdout + "\n" + stderr_tail);
}

const clean = (result) => result.exit_code === 0 && !result.timed_out && !result.error && !result.truncated;

function sanitizeWindow(win) {
  if (!isPlainObj(win)) return null;
  if (!Number.isInteger(win.left_pct) || win.left_pct < 0 || win.left_pct > 100) return null;
  if (win.resets_at !== null && win.resets_at !== undefined) {
    if (typeof win.resets_at !== "string" || !Number.isFinite(parseIsoReset(win.resets_at))) return null;
  }
  return { left_pct: win.left_pct, resets_at: win.resets_at ?? null };
}

function sanitizeNumbers(raw) {
  if (raw === null || raw === undefined) return null;
  if (!isPlainObj(raw)) return null;
  const five_hour = sanitizeWindow(raw.five_hour);
  const weekly = sanitizeWindow(raw.weekly);
  if (!five_hour || !weekly) return null;
  const rawModels = raw.models === undefined ? [] : raw.models;
  if (!Array.isArray(rawModels) || rawModels.length > 32) return null;
  const models = [];
  for (const m of rawModels) {
    if (!isPlainObj(m) || typeof m.name !== "string") return null;
    if (m.name !== "model khác" && !MODEL_NAME.test(m.name)) return null;
    const win = sanitizeWindow(m);
    if (!win) return null;
    models.push({ name: m.name, ...win });
  }
  return { five_hour, weekly, models };
}

function sanitizeGroups(raw) {
  if (raw === null || raw === undefined) return undefined;
  if (!isPlainObj(raw)) return null;
  const keys = Object.keys(raw);
  if (keys.length !== 2 || !Object.hasOwn(raw, "gemini") || !Object.hasOwn(raw, "claude")) return null;
  const out = {};
  for (const name of ["gemini", "claude"]) {
    const grp = raw[name];
    if (!isPlainObj(grp)) return null;
    if (grp.status === "unknown") {
      out[name] = { status: "unknown" };
    } else if (grp.status === "ok") {
      const five_hour = sanitizeWindow(grp.five_hour);
      const weekly = sanitizeWindow(grp.weekly);
      if (!five_hour || !weekly) return null;
      out[name] = { status: "ok", five_hour, weekly };
    } else {
      return null;
    }
  }
  return out;
}

function sanitizeCacheEntry(raw) {
  if (!isPlainObj(raw)) return null;
  for (const k of Object.keys(raw)) if (!CACHE_ENTRY_KEYS.has(k)) return null;
  if (typeof raw.distro !== "string" || !DISTRO_NAME_RE.test(raw.distro)) return null;
  let distro_identity = null;
  if (raw.distro_identity !== undefined && raw.distro_identity !== null) {
    if (typeof raw.distro_identity !== "string" || !DISTRO_IDENTITY_RE.test(raw.distro_identity)) return null;
    distro_identity = raw.distro_identity;
  }
  if (raw.kind !== "provider" && raw.kind !== "account") return null;
  if (typeof raw.key !== "string") return null;
  if (raw.kind === "provider" && !VENDORS.includes(raw.key)) return null;
  if (raw.kind === "account" && !ACCOUNT_ID_RE.test(raw.key)) return null;
  const auth_epoch = raw.auth_epoch === undefined ? null : raw.auth_epoch;
  if (auth_epoch !== null && (!Number.isInteger(auth_epoch) || auth_epoch < 1)) return null;
  if (typeof raw.at !== "number" || !Number.isFinite(raw.at) || raw.at <= 0) return null;
  if (raw.status !== "ok" && raw.status !== "unknown" && raw.status !== "logged_out") return null;
  let numbers = null;
  if (raw.status === "ok") {
    numbers = sanitizeNumbers(raw.numbers);
    if (!numbers) return null;
  } else if (raw.numbers !== null && raw.numbers !== undefined) {
    return null;
  }
  let groups;
  if (raw.groups !== undefined && raw.groups !== null) {
    groups = sanitizeGroups(raw.groups);
    if (groups === null) return null;
  }
  return {
    distro: raw.distro.toLowerCase(),
    ...(distro_identity ? { distro_identity } : {}),
    kind: raw.kind,
    key: raw.key,
    auth_epoch,
    at: raw.at,
    status: raw.status,
    numbers,
    ...(groups ? { groups } : {}),
  };
}

function writeCacheAtomic(file, doc) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  let existing = null;
  try { existing = lstatSync(file); } catch (e) { if (e?.code !== "ENOENT") throw e; }
  if (existing && (existing.isSymbolicLink() || !existing.isFile())) {
    throw new Error("QUOTA_CACHE_UNSAFE_PATH");
  }
  const temp = `${file}.${randomUUID()}.tmp`;
  let written = false;
  try {
    writeFileSync(temp, JSON.stringify(doc, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    written = true;
    for (let attempt = 0; ; attempt++) {
      try { renameSync(temp, file); break; } catch (err) {
        if (process.platform !== "win32" || !RETRYABLE_RENAME.has(err?.code) || attempt >= 3) throw err;
        Atomics.wait(RENAME_WAIT, 0, 0, 50);
      }
    }
  } catch (err) {
    if (written || err?.code !== "EEXIST") {
      try { rmSync(temp, { force: true }); } catch { /* bo qua */ }
    }
    throw err;
  }
}

// Số đọc được lưu trong bộ nhớ và ghi cache số liệu (quota-cache.json) để hiện nhanh khi mở lại app.
export class LimitReader {
  #entries = new Map();
  #blocked = new Set();
  #epochs = new Map();
  // Chưa rõ lệnh đọc của Claude có tốn lượt model không thì thôi tự đọc, chỉ đọc khi Owner bấm: trả lời lạ thì thôi ngay,
  // app tự ngắt để nhường máy thì tối đa ba lần. Bản CLI đang cài đã một lần trả lời rõ là không tốn lượt (#free) thì hết nghi;
  // CLI ở ghế bị ghim và tắt tự cập nhật, chỉ đổi khi Owner bấm cập nhật.
  #unsure = new Map();
  #free = new Set();
  #reading = new Map();

  // runOnce({ role, provider, distro, timeoutMs, signal }): chạy lệnh trong wrapper và proxy của ghế, trả kết quả như WoRunner.
  constructor({
    runOnce, now = Date.now, log = () => {}, onLoggedOut = null, authEpochOf = null,
    distroIdentityOf = null, dataDir = null, validateCached = null, checkAttest = null,
    legacyOf = null,
  }) {
    Object.assign(this, { runOnce, now, log, onLoggedOut, authEpochOf, distroIdentityOf, dataDir, validateCached, checkAttest, legacyOf });
    if (dataDir) this.loadCache();
  }

  #attestState(distro, item) {
    if (typeof this.checkAttest !== "function") return { ok: true, blocked_reason: null, logged_out: false };
    try {
      const res = this.checkAttest(distro, item);
      if (typeof res === "boolean") {
        return { ok: res, blocked_reason: res ? null : "needs_attest", logged_out: false };
      }
      const ok = Boolean(res?.ok);
      const loggedOut = Boolean(res?.logged_out);
      const blockedReason = ok ? null : (typeof res?.blocked_reason === "string" ? res.blocked_reason : (loggedOut ? null : "needs_attest"));
      return { ok, blocked_reason: blockedReason, logged_out: loggedOut };
    } catch {
      return { ok: false, blocked_reason: "needs_attest", logged_out: false };
    }
  }

  #cachePath() {
    return this.dataDir ? path.join(this.dataDir, QUOTA_CACHE_FILE) : null;
  }

  loadCache() {
    const file = this.#cachePath();
    if (!file) return { loaded: 0, skipped: 0, corrupt: false };
    let raw;
    try {
      const st = lstatSync(file);
      if (st.isSymbolicLink() || !st.isFile() || st.size > CACHE_MAX_BYTES) {
        this.log({ level: "warn", msg: "Tep quota-cache.json khong hop le; bo qua cache han muc." });
        return { loaded: 0, skipped: 0, corrupt: true };
      }
      raw = readFileSync(file, "utf8");
    } catch (err) {
      if (err?.code === "ENOENT") return { loaded: 0, skipped: 0, corrupt: false };
      this.log({ level: "warn", msg: "Khong doc duoc tep quota-cache.json; bo qua cache han muc." });
      return { loaded: 0, skipped: 0, corrupt: true };
    }
    let doc;
    try {
      doc = JSON.parse(raw);
    } catch {
      this.log({ level: "warn", msg: "Tep quota-cache.json bi hong JSON; bo qua cache han muc." });
      return { loaded: 0, skipped: 0, corrupt: true };
    }
    if (!isPlainObj(doc) || doc.v !== 1 || !Array.isArray(doc.entries)) {
      this.log({ level: "warn", msg: "Tep quota-cache.json sai cau truc; bo qua cache han muc." });
      return { loaded: 0, skipped: 0, corrupt: true };
    }
    const parsed = [];
    for (const item of doc.entries) {
      const cleanItem = sanitizeCacheEntry(item);
      if (!cleanItem) {
        this.log({ level: "warn", msg: "Tep quota-cache.json co muc hong; bo qua toan bo tep." });
        return { loaded: 0, skipped: 0, corrupt: true };
      }
      parsed.push(cleanItem);
    }
    const nowMs = this.now();
    let loaded = 0;
    let skipped = 0;
    for (const item of parsed) {
      if (item.status === "logged_out") { skipped++; continue; }
      if (nowMs - item.at > CACHE_MAX_AGE_MS || item.at > nowMs + DAY) { skipped++; continue; }
      if (typeof this.validateCached === "function") {
        let ok = false;
        try { ok = Boolean(this.validateCached(item)); } catch { ok = false; }
        if (!ok) { skipped++; continue; }
      }
      if (item.distro_identity && typeof this.distroIdentityOf === "function") {
        const curId = this.distroIdentityOf(item.distro);
        if (typeof curId !== "string" || curId !== item.distro_identity) { skipped++; continue; }
      }
      if (typeof this.authEpochOf === "function") {
        const curEpoch = item.kind === "account"
          ? this.authEpochOf(item.distro, { account_id: item.key })
          : this.authEpochOf(item.distro, item.key);
        if (item.kind === "account") {
          if (!Number.isInteger(curEpoch) || curEpoch !== item.auth_epoch) { skipped++; continue; }
        } else if ((curEpoch ?? null) !== (item.auth_epoch ?? null)) {
          skipped++; continue;
        }
      }
      const mapKey = item.kind === "account"
        ? `${item.distro}:acct:${item.key}`
        : `${item.distro}:${item.key}`;
      this.#entries.set(mapKey, {
        at: item.at,
        status: item.status,
        numbers: item.numbers,
        ...(item.groups ? { groups: item.groups } : {}),
        stale: true,
        fromCache: true,
        distro: item.distro,
        distroIdentity: item.distro_identity ?? null,
        kind: item.kind,
        targetKey: item.key,
        authEpoch: item.auth_epoch,
      });
      loaded++;
    }
    return { loaded, skipped, corrupt: false };
  }

  #saveCache() {
    const file = this.#cachePath();
    if (!file) return;
    const entries = [];
    for (const entry of this.#entries.values()) {
      if (!entry || entry.status === "logged_out") continue;
      if (typeof entry.distro !== "string" || !DISTRO_NAME_RE.test(entry.distro)) continue;
      if (entry.kind !== "provider" && entry.kind !== "account") continue;
      if (typeof entry.targetKey !== "string") continue;
      if (!Number.isFinite(entry.at) || entry.at <= 0) continue;
      const cleanNumbers = entry.status === "ok" ? sanitizeNumbers(entry.numbers) : null;
      if (entry.status === "ok" && !cleanNumbers) continue;
      const cleanGroups = entry.groups !== undefined ? sanitizeGroups(entry.groups) : undefined;
      if (cleanGroups === null) continue;
      entries.push({
        distro: entry.distro.toLowerCase(),
        ...(typeof entry.distroIdentity === "string" && DISTRO_IDENTITY_RE.test(entry.distroIdentity)
          ? { distro_identity: entry.distroIdentity }
          : {}),
        kind: entry.kind,
        key: entry.targetKey,
        auth_epoch: Number.isInteger(entry.authEpoch) && entry.authEpoch >= 1 ? entry.authEpoch : null,
        at: entry.at,
        status: entry.status,
        numbers: cleanNumbers,
        ...(cleanGroups ? { groups: cleanGroups } : {}),
      });
    }
    try {
      writeCacheAtomic(file, { v: 1, entries });
    } catch {
      this.log({ level: "warn", msg: "Khong luu duoc tep quota-cache.json." });
    }
  }

  // Khóa theo (distro, provider) cho đường cũ hoặc (distro, account_id) cho A20.
  #key(distro, provider) {
    const d = distro.toLowerCase();
    if (typeof provider === "string") return d + ":" + provider;
    if (provider && typeof provider === "object" && typeof provider.account_id === "string" && ACCOUNT_ID_RE.test(provider.account_id)) {
      return d + ":acct:" + provider.account_id;
    }
    throw new Error("LIMIT_TARGET");
  }

  #target(distro, item) {
    if (typeof item === "string") return { key: this.#key(distro, item), provider: item, account: null };
    if (item && typeof item === "object" && VENDORS.includes(item.provider)) return { key: this.#key(distro, item), provider: item.provider, account: item };
    throw new Error("LIMIT_TARGET");
  }

  #keysFor(distro, item) {
    const keys = [this.#key(distro, item)];
    if (typeof item === "string" && typeof this.legacyOf === "function") {
      const leg = this.legacyOf(distro, item);
      if (leg && typeof leg.account_id === "string" && ACCOUNT_ID_RE.test(leg.account_id)) {
        const legKey = this.#key(distro, leg);
        if (!keys.includes(legKey)) keys.push(legKey);
      }
    }
    return keys;
  }

  // Vừa có lượt chạy: số cũ không còn đúng.
  markStale(distro, providers = VENDORS) {
    for (const provider of providers) {
      for (const key of this.#keysFor(distro, provider)) {
        const entry = this.#entries.get(key);
        if (entry) entry.stale = true;
      }
    }
  }

  // Vừa đăng nhập hoặc cập nhật CLI xong: bỏ số cũ và bỏ luôn kết quả của lệnh đọc đã mở từ trước đó.
  forget(distro, provider) {
    let existed = false;
    for (const key of this.#keysFor(distro, provider)) {
      if (this.#entries.delete(key)) existed = true;
      this.#unsure.delete(key);
      this.#free.delete(key);
      this.#epochs.set(key, (this.#epochs.get(key) ?? 0) + 1);
    }
    if (existed) this.#saveCache();
  }

  // mode: "open" (vừa mở cửa sổ), "turn" (sau một lượt), "force" (Owner bấm làm mới).
  due(distro, providers, mode) {
    return providers.filter((provider) => {
      if (!this.#attestState(distro, provider).ok) return false;
      if (this.#blocked.has(this.#key(distro, provider))) return false;
      if (mode !== "force" && this.#unsure.get(this.#key(distro, provider)) >= UNSURE_MAX) return false;
      const entry = this.#entries.get(this.#key(distro, provider));
      if (!entry || entry.fromCache) return true;
      const age = Math.abs(this.now() - entry.at);
      if (mode === "force") return age >= FORCE_MS;
      return (entry.stale && age >= TURN_MS) || (mode === "open" && age >= OPEN_MS);
    });
  }

  isReading(distro, provider) {
    return this.#keysFor(distro, provider).some((key) => (this.#reading.get(key) ?? 0) > 0);
  }

  // allowed(provider): hỏi lại ngay trước từng lệnh, vì cửa sổ có thể vừa đóng hay hãng vừa chuyển sang Nghỉ.
  async read(distro, providers, { signal, allowed = () => true } = {}) {
    for (const item of providers) {
      if (signal?.aborted) return;
      if (!allowed(item) || !this.#attestState(distro, item).ok) continue;
      const { key, provider, account } = this.#target(distro, item), epoch = this.#epochs.get(key);
      const authEpoch = typeof this.authEpochOf === "function" ? this.authEpochOf(distro, item) : (account?.auth_epoch ?? undefined);
      const rawDistroId = typeof this.distroIdentityOf === "function" ? this.distroIdentityOf(distro) : null;
      const distroIdentity = typeof rawDistroId === "string" && DISTRO_IDENTITY_RE.test(rawDistroId) ? rawDistroId : null;
      this.#reading.set(key, (this.#reading.get(key) ?? 0) + 1);
      try {
        const run = async (role) => {
          if (signal?.aborted || !allowed(item) || !this.#attestState(distro, item).ok) throw new Error("LIMIT_STOPPED");
          return this.runOnce({ role, provider, distro, timeoutMs: READ_TIMEOUT_MS, signal, ...(account ? { account } : {}) });
        };
        const entry = { at: this.now(), status: "unknown", numbers: null, stale: false };
        try {
          const doubt = this.#unsure.get(key) ?? 0;
          const watch = provider === "anthropic" && !this.#free.has(key);
          if (watch) this.#unsure.set(key, doubt + 1);
          const result = await run("usage").catch((error) => {
            // Chưa mở lệnh nào thì chắc chắn chưa tốn lượt.
            if ((error?.message === "LIMIT_STOPPED" || error?.preLaunch) && watch) this.#unsure.set(key, doubt);
            throw error;
          });
          if (watch && !signal?.aborted && this.#epochs.get(key) === epoch) this.#unsure.set(key, UNSURE_MAX);
          if (provider === "anthropic") this.#guardTurns(distro, result.stdout, key);
          if (signal?.aborted) return;
          if (provider === "google") {
            const groups = clean(result) ? readAgyGroups(result.stdout, this.now()) : unknownAgyGroups();
            const anyOk = groups.gemini.status === "ok" || groups.claude.status === "ok";
            if (groups.gemini.status === "ok") {
              entry.numbers = { five_hour: groups.gemini.five_hour, weekly: groups.gemini.weekly, models: [] };
              entry.status = "ok";
            }
            if (anyOk) entry.groups = groups;
            else if (loggedOut(provider, await run("login"))) entry.status = "logged_out";
            else entry.groups = groups;
          } else {
            entry.numbers = clean(result) ? READERS[provider](result.stdout, this.now()) : null;
            if (entry.numbers) entry.status = "ok";
            else if (loggedOut(provider, await run("login"))) entry.status = "logged_out";
          }
        } catch (error) {
          if (error?.loggedOut) entry.status = "logged_out";
          else if (provider === "google") entry.groups = unknownAgyGroups();
          // Không mở được lệnh thì cũng là "chưa rõ".
        }
        if (signal?.aborted) return;
        if (this.#epochs.get(key) !== epoch || !allowed(item) || !this.#attestState(distro, item).ok) continue;
        entry.at = this.now();
        entry.distro = distro.toLowerCase();
        entry.distroIdentity = distroIdentity;
        entry.kind = account ? "account" : "provider";
        entry.targetKey = account ? account.account_id : provider;
        entry.provider = provider;
        entry.authEpoch = Number.isInteger(authEpoch) && authEpoch >= 1 ? authEpoch : null;
        this.#entries.set(key, entry);
        this.#saveCache();
        if (entry.status === "logged_out") {
          this.onLoggedOut?.({ distro, provider, account, expectedEpoch: authEpoch });
        }
      } finally {
        const remaining = (this.#reading.get(key) ?? 1) - 1;
        if (remaining > 0) this.#reading.set(key, remaining);
        else this.#reading.delete(key);
      }
    }
  }

  // A22-R3-15: đường đo riêng cho A22 — từ chối ngay trong readAuto nếu chưa chứng minh miễn lượt cho đúng bản CLI đang chạy,
  // luôn tôn trọng #blocked và trả kết quả tách biệt gắn lần đo, account_id và auth_epoch.
  async readAuto(distro, target, opts = {}) {
    const { signal, cliVersion, provenFreeVersions, authEpoch, allowed = () => true } = opts ?? {};
    const hasModel = Boolean(opts && typeof opts === "object" && Object.hasOwn(opts, "model"));
    const model = hasModel ? opts.model : undefined;
    const readId = randomUUID();
    const nowAt = iso(this.now());
    const reject = (status, reason, extra = {}) => ({
      read_id: readId, status, reason, stale: true, proven_free: false, read_at: nowAt,
      account_id: target?.account_id ?? null, auth_epoch: target?.auth_epoch ?? null,
      provider: target?.provider ?? null, cli_version: typeof cliVersion === "string" ? cliVersion : null, ...extra,
    });
    if (!target || typeof target !== "object" || !VENDORS.includes(target.provider)
        || typeof target.account_id !== "string" || !ACCOUNT_ID_RE.test(target.account_id)
        || !Number.isInteger(target.auth_epoch) || target.auth_epoch < 1
        || (authEpoch !== undefined && target.auth_epoch !== authEpoch)
        || typeof cliVersion !== "string" || !cliVersion.trim()) {
      return reject("invalid_target", "missing_account_or_cli_version");
    }
    const { key, provider, account } = this.#target(distro, target);
    const attest = this.#attestState(distro, target);
    if (!attest.ok) {
      return reject("blocked", attest.blocked_reason ?? (attest.logged_out ? "logged_out" : "needs_attest"),
        attest.blocked_reason ? { blocked_reason: attest.blocked_reason } : {});
    }
    if (this.#blocked.has(key)) return reject("blocked", "usage_consumes_turn");
    if (!isProvenFreeVersion(provider, cliVersion, provenFreeVersions)) {
      return reject("refused_unproven_free", "unproven_free_for_cli_version");
    }
    if (signal?.aborted || !allowed(target)) return reject("aborted", "aborted_before_read");
    const epoch = this.#epochs.get(key);
    this.#reading.set(key, (this.#reading.get(key) ?? 0) + 1);
    try {
      const run = async (role) => {
        if (signal?.aborted || !allowed(target) || !this.#attestState(distro, target).ok) throw new Error("LIMIT_STOPPED");
        return this.runOnce({ role, provider, distro, timeoutMs: READ_TIMEOUT_MS, signal, account, isAuto: true });
      };
      const result = await run("usage");
      if (provider === "anthropic") this.#guardTurns(distro, result.stdout, key);
      if (this.#blocked.has(key)) return reject("blocked", "usage_consumes_turn");
      if (signal?.aborted || this.#epochs.get(key) !== epoch || !allowed(target)) {
        return reject("aborted", "aborted_during_read");
      }
      const doneAt = this.now();
      if (provider === "google") {
        const groups = clean(result) ? readAgyGroups(result.stdout, doneAt) : unknownAgyGroups();
        const anyOk = groups.gemini.status === "ok" || groups.claude.status === "ok";
        const base = {
          read_id: readId, stale: false, proven_free: true, read_at: iso(doneAt),
          account_id: target.account_id, auth_epoch: target.auth_epoch, provider, cli_version: cliVersion,
        };
        const selectedGroups = hasModel ? groupOf(provider, model) : ["gemini"];
        const targetGroup = selectedGroups.length === 1 ? selectedGroups[0] : null;
        if (targetGroup && groups[targetGroup]?.status === "ok") {
          return {
            ...base, status: "ok",
            ...(hasModel ? { group: targetGroup } : {}),
            five_hour: groups[targetGroup].five_hour, weekly: groups[targetGroup].weekly,
            groups,
          };
        }
        if (anyOk) {
          return {
            ...base, status: "unknown",
            ...(hasModel ? { reason: "group_unknown", group: targetGroup } : {}),
            groups,
          };
        }
        const out = loggedOut(provider, await run("login").catch(() => ({ exit_code: -1 })));
        if (signal?.aborted || this.#epochs.get(key) !== epoch || !allowed(target)) {
          return reject("aborted", "aborted_during_read");
        }
        if (out) {
          await this.onLoggedOut?.({ distro, provider, account, expectedEpoch: target.auth_epoch, isAuto: true, signal });
        }
        return {
          ...base, status: out ? "logged_out" : "unknown",
          ...(hasModel ? { group: targetGroup, ...(out ? {} : { reason: "group_unknown" }) } : {}),
          ...(out ? {} : { groups }),
        };
      }
      const numbers = clean(result) ? READERS[provider](result.stdout, doneAt) : null;
      if (numbers) {
        return {
          read_id: readId, status: "ok", stale: false, proven_free: true, read_at: iso(doneAt),
          account_id: target.account_id, auth_epoch: target.auth_epoch, provider, cli_version: cliVersion,
          five_hour: numbers.five_hour, weekly: numbers.weekly,
        };
      }
      const out = loggedOut(provider, await run("login").catch(() => ({ exit_code: -1 })));
      if (signal?.aborted || this.#epochs.get(key) !== epoch || !allowed(target)) {
        return reject("aborted", "aborted_during_read");
      }
      if (out) {
        await this.onLoggedOut?.({ distro, provider, account, expectedEpoch: target.auth_epoch, isAuto: true, signal });
      }
      return {
        read_id: readId, status: out ? "logged_out" : "unknown", stale: false, proven_free: true, read_at: iso(doneAt),
        account_id: target.account_id, auth_epoch: target.auth_epoch, provider, cli_version: cliVersion,
      };
    } catch {
      return reject(signal?.aborted ? "aborted" : "unknown", signal?.aborted ? "aborted" : "read_failed");
    } finally {
      const remaining = (this.#reading.get(key) ?? 1) - 1;
      if (remaining > 0) this.#reading.set(key, remaining);
      else this.#reading.delete(key);
    }
  }

  // Bản CLI sau có thể coi "/usage" là câu hỏi cho model: thấy tốn lượt thì thôi không đọc nữa cho tới khi mở lại app.
  #guardTurns(distro, stdout, key = this.#key(distro, "anthropic")) {
    let turns = 0;
    try { turns = JSON.parse(stdout).num_turns; } catch { return; }
    if (turns === 0) { this.#unsure.delete(key); this.#free.add(key); }
    if (!(turns > 0)) return;
    this.#blocked.add(key);
    this.log({ level: "warn", msg: "Lenh /usage cua Claude da ton luot model; ngung doc han muc Claude tren " + distro });
  }

  // Chỉ đọc số đang có trong bộ nhớ. Đường Tổng quan không yêu cầu phép đo mới.
  hasProjectSummaryLimits(distro, account, { model, group }) {
    if (!account || typeof model !== "string" || !model) return false;
    const { key, provider } = this.#target(distro, account);
    const groups = groupOf(provider, model);
    const entry = this.#entries.get(key);
    const now = this.now();
    if (groups.length !== 1 || groups[0] !== group || !entry || entry.stale || entry.fromCache
        || entry.kind !== "account" || entry.targetKey !== account.account_id || entry.provider !== provider
        || entry.distro !== distro.toLowerCase()
        || !entry.distroIdentity || entry.distroIdentity !== account.distro_identity
        || entry.authEpoch !== account.auth_epoch || this.#blocked.has(key) || this.isReading(distro, account)
        || !this.#attestState(distro, account).ok || now < entry.at || now - entry.at >= OPEN_MS) return false;
    const windows = provider === "google" ? entry.groups?.[group]
      : entry.status === "ok" ? entry.numbers : null;
    if (provider === "google" && windows?.status !== "ok") return false;
    return [windows?.five_hour, windows?.weekly].every((window) => percent(window?.left_pct)
      && window.left_pct >= 50 && parseIsoReset(window.resets_at) > now);
  }

  view(distro) {
    return VENDORS.map((provider) => {
      const entry = this.#entries.get(this.#key(distro, provider));
      const attest = this.#attestState(distro, provider);
      if (!attest.ok) {
        return {
          provider,
          status: attest.logged_out && entry?.status === "logged_out" ? "logged_out" : "unread",
          read_at: null,
          ...(attest.blocked_reason ? { blocked_reason: attest.blocked_reason } : {}),
        };
      }
      return {
        provider, status: entry?.status ?? "unread", read_at: entry ? iso(entry.at) : null,
        ...(entry?.stale ? { stale: true } : {}), ...entry?.numbers,
        ...(entry?.groups ? { groups: entry.groups } : {}),
      };
    });
  }

  viewAccounts(distro, accounts) {
    return accounts.map((account) => {
      const entry = this.#entries.get(this.#key(distro, account));
      const attest = this.#attestState(distro, account);
      if (!attest.ok) {
        return {
          account_id: account.account_id, provider: account.provider, label: account.label, origin: account.origin,
          enabled: account.enabled,
          status: attest.logged_out && entry?.status === "logged_out" ? "logged_out" : "unread",
          read_at: null,
          ...(attest.blocked_reason ? { blocked_reason: attest.blocked_reason } : {}),
        };
      }
      return {
        account_id: account.account_id, provider: account.provider, label: account.label, origin: account.origin,
        enabled: account.enabled, status: entry?.status ?? "unread", read_at: entry ? iso(entry.at) : null,
        ...(entry?.stale ? { stale: true } : {}), ...entry?.numbers,
        ...(entry?.groups ? { groups: entry.groups } : {}),
      };
    });
  }
}

export function isProvenFreeVersion(provider, cliVersion, provenFreeVersions) {
  if (!VENDORS.includes(provider) || typeof cliVersion !== "string" || !cliVersion.trim() || !provenFreeVersions) {
    return false;
  }
  if (Array.isArray(provenFreeVersions)) {
    return provenFreeVersions.some((item) => item && item.provider === provider
      && item.cli_version === cliVersion && item.proven_free === true && item.revoked !== true);
  }
  if (typeof provenFreeVersions === "object" && Object.hasOwn(provenFreeVersions, provider)) {
    const allowed = provenFreeVersions[provider];
    if (allowed instanceof Set) return allowed.has(cliVersion);
    if (Array.isArray(allowed)) return allowed.includes(cliVersion);
  }
  return false;
}
