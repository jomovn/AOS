// A29-1. Lưu cài đặt luật trong <dataDir>/policy.json và đưa vào hiệu lực qua policy-rules.mjs.
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { atomicWrite, normalizeBaseRules } from "./dash.mjs";
import {
  activatePolicy, AO_PROJECT_POLICY, DEFAULT_BILLING, DEFAULT_PROJECT_POLICY, normalizeBilling, LEGACY_PRIVATE_DRIVES, LEGACY_PRIVATE_NAMES,
  normalizePrivateDrives, normalizePrivateNames, normalizeProjectValue, policyConflicts, POLICY_VENDORS, PROJECT_POLICY_KEYS, projectPolicy, riskyChange, stricterValue,
} from "./policy-rules.mjs";

export const POLICY_FILE = "policy.json";
export const POLICY_VERSION = 1;
const MAX_BYTES = 256 * 1024;
const HISTORY_MAX = 200;
const BUSINESS = "BUSINESS_CONFIDENTIAL";
const KEY_RE = /^[^/\0]{1,64}\/[a-z0-9][a-z0-9._-]{0,63}$/;

const plain = (v) => v !== null && typeof v === "object" && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const fail = (code) => Object.assign(new Error(code), { code });
const projectKey = (distro, name) => `${distro.toLowerCase()}/${name}`;
const nameOf = (key) => key.slice(key.indexOf("/") + 1);

// Một mục lịch sử lạ thì coi cả tệp là hỏng, để lần lưu sau không ghi đè mất nó.
function checkEntry(entry) {
  if (!plain(entry) || typeof entry.at !== "string" || typeof entry.scope !== "string" || !Array.isArray(entry.changes)
      || entry.changes.some((c) => !plain(c) || typeof c.key !== "string")) throw fail("POLICY_FILE");
  return entry;
}

function parse(raw) {
  if (!plain(raw) || raw.v !== POLICY_VERSION || !plain(raw.app) || !plain(raw.projects) || !Array.isArray(raw.history)) throw fail("POLICY_FILE");
  const projects = {};
  for (const [key, values] of Object.entries(raw.projects)) {
    if (!KEY_RE.test(key) || !plain(values) || Object.keys(values).some((k) => !PROJECT_POLICY_KEYS.includes(k))) throw fail("POLICY_FILE");
    projects[key] = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, normalizeProjectValue(k, v)]));
  }
  return {
    v: POLICY_VERSION,
    app: {
      private_names: normalizePrivateNames(raw.app.private_names),
      private_drives: normalizePrivateDrives(raw.app.private_drives),
      base_rules: normalizeBaseRules(raw.app.base_rules ?? null),
      billing: normalizeBilling(raw.app.billing ?? DEFAULT_BILLING),
    },
    projects,
    history: raw.history.map(checkEntry).slice(-HISTORY_MAX),
  };
}

export class PolicyStore {
  #file;
  #dir;
  #doc;
  #now;
  #registry = () => [];
  status;

  // `existing`: danh sách dự án đã có lúc mở app, để nâng cấp máy cũ giữ y cách chạy cũ; null khi không đọc được sổ dự án.
  // `upgraded`: thư mục dữ liệu đã dùng trước A29 (máy mới thì không mang theo thói quen của Owner).
  constructor({ dataDir, existing = [], upgraded = Boolean(existing?.length), now = () => new Date(), log = null }) {
    this.#dir = dataDir;
    this.#file = path.join(dataDir, POLICY_FILE);
    this.#now = now;
    const legacyApp = { private_names: [...LEGACY_PRIVATE_NAMES], private_drives: [...LEGACY_PRIVATE_DRIVES], base_rules: null, billing: DEFAULT_BILLING };
    const legacyProjects = Object.fromEntries((existing ?? []).filter((p) => p.name === "orchestra")
      .map((p) => [projectKey(p.distro, p.name), structuredClone(AO_PROJECT_POLICY)]));
    if (!existing) {
      // Không đọc được sổ dự án thì chưa biết dự án nào là AO: giữ luật cũ, không ghi tệp để lần mở sau nạp đúng.
      this.#doc = { v: POLICY_VERSION, history: [], app: legacyApp, projects: {} };
      this.status = "invalid";
      activatePolicy(null);
      return;
    }
    const stat = lstatSync(this.#file, { throwIfNoEntry: false });
    if (!stat) {
      this.#doc = {
        v: POLICY_VERSION, history: [],
        app: upgraded ? legacyApp : { private_names: [], private_drives: [], base_rules: null, billing: DEFAULT_BILLING },
        projects: upgraded ? legacyProjects : {},
      };
      this.status = "new";
      try { this.#write(this.#doc); } catch { this.status = "unsaved"; log?.({ level: "warn", source: "policy", msg: "Chua ghi duoc policy.json" }); }
    } else {
      try {
        if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_BYTES) throw fail("POLICY_FILE");
        this.#doc = parse(JSON.parse(readFileSync(this.#file, "utf8")));
        this.status = "ok";
      } catch {
        // Tệp hỏng: về mức chặt nhất đã biết và không ghi đè tệp hỏng.
        this.#doc = { v: POLICY_VERSION, history: [], app: legacyApp, projects: legacyProjects };
        this.status = "invalid";
        log?.({ level: "warn", source: "policy", msg: "Tep policy.json hong; dung muc an toan, khong luu duoc cai dat luat" });
      }
    }
    this.activate();
  }

  #write(doc) {
    mkdirSync(this.#dir, { recursive: true });
    atomicWrite(this.#file, doc);
  }

  activate() {
    // Tệp hỏng: tra thẳng luật cũ theo tên, để dự án mở sau đó cũng nhận đúng.
    const bizBlocked = (name, route) => this.#bizBlocked(name, route);
    if (this.status === "invalid") return activatePolicy({ bizBlocked });
    // Lõi hỏi theo tên dự án. Hai máy có dự án trùng tên thì lấy mức chặt hơn.
    const byName = new Map();
    for (const [key, values] of Object.entries(this.#doc.projects)) {
      const full = { ...DEFAULT_PROJECT_POLICY, ...values }, name = nameOf(key), prev = byName.get(name);
      byName.set(name, Object.freeze(prev ? Object.fromEntries(PROJECT_POLICY_KEYS.map((k) => [k, stricterValue(k, prev[k], full[k])])) : full));
    }
    activatePolicy({
      bizBlocked,
      projects: (name) => byName.get(name) ?? DEFAULT_PROJECT_POLICY,
      reviewRelaxed: [...byName.values()].some((v) => v.reviewer_rule !== "other_vendor"),
      privateNames: Object.freeze([...this.#doc.app.private_names]),
      privateDrives: Object.freeze([...this.#doc.app.private_drives]),
      billing: Object.freeze({ ...this.#doc.app.billing }),
      baseRules: this.#doc.app.base_rules && Object.freeze([...this.#doc.app.base_rules]),
    });
  }

  // C9: ghế thuê bao chạy trong máy công ty và đọc được mọi dự án ở đó, nên xét mọi dự án dữ liệu kinh doanh cùng máy; API chỉ nhận đúng dự án của nó.
  // Không đọc được sổ dự án thì chặn hết.
  setRegistry(list) { this.#registry = list; this.activate(); }
  distroBlocked(distro) {
    let rows;
    try { rows = this.#registry(); } catch { return [...POLICY_VENDORS]; }
    const same = rows.filter((p) => p.data_class === BUSINESS && p.distro?.toLowerCase() === distro.toLowerCase());
    return POLICY_VENDORS.filter((v) => same.some((p) => !projectPolicy(p.name).biz_sub.includes(v)));
  }
  businessIn(distro) { return this.#registry().filter((p) => p.data_class === BUSINESS && p.distro?.toLowerCase() === distro.toLowerCase()).map((p) => p.name); }
  #bizBlocked(name, route) {
    let rows;
    try { rows = this.#registry(); } catch { return [...POLICY_VENDORS]; }
    const mine = rows.filter((p) => p.name === name);
    if (route === "api") return mine.some((p) => p.data_class === BUSINESS) ? POLICY_VENDORS.filter((v) => !projectPolicy(name).biz_api.includes(v)) : [];
    return [...new Set(mine.flatMap((p) => this.distroBlocked(p.distro)))];
  }
  // Máy chủ MCP mà các dự án trên một máy công ty cho phép (tệp do root giữ dùng chung cả máy).
  mcpLines(distro) {
    return [...new Set(this.#registry().filter((p) => p.distro?.toLowerCase() === distro.toLowerCase()).flatMap((p) => projectPolicy(p.name).mcp_servers))];
  }

  project(distro, name) {
    return { ...structuredClone(DEFAULT_PROJECT_POLICY), ...structuredClone(this.#doc.projects[projectKey(distro, name)] ?? {}) };
  }

  app() { return structuredClone(this.#doc.app); }

  // Dự án trùng tên trên máy công ty khác: lõi tra theo tên nên hai bên dùng chung mức chặt hơn.
  sharedWith(distro, name) {
    const mine = projectKey(distro, name);
    const value = JSON.stringify(this.project(distro, name));
    return Object.entries(this.#doc.projects).filter(([key, values]) => key !== mine && nameOf(key) === name
      && JSON.stringify({ ...DEFAULT_PROJECT_POLICY, ...values }) !== value).map(([key]) => key.slice(0, key.indexOf("/")));
  }

  // Dấu bản đang lưu. Màn hình gửi kèm khi lưu để tab cũ không ghi đè thay đổi của tab khác.
  revOf(value) { return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16); }
  #fresh(rev, current) { if (rev !== undefined && rev !== this.revOf(current)) throw fail("POLICY_STALE"); }
  history() { return structuredClone(this.#doc.history).reverse(); }

  #save(next, entry) {
    if (this.status === "invalid") throw fail("POLICY_FILE");
    next.history = [...this.#doc.history, { at: this.#now().toISOString(), ...entry }].slice(-HISTORY_MAX);
    // Tệp quá trần đọc thì lần mở sau sẽ bị coi là hỏng: bỏ bớt lịch sử cũ cho vừa.
    const size = () => Buffer.byteLength(JSON.stringify(next, null, 2));
    while (next.history.length > 1 && size() > MAX_BYTES - 1024) next.history.splice(0, Math.ceil(next.history.length / 10));
    if (size() > MAX_BYTES - 1024) throw fail("POLICY_BODY");
    this.#write(next);
    this.#doc = next;
    this.status = "ok";
    this.activate();
  }

  // confirm: tên dự án người dùng gõ lại khi chuyển sang mức rủi ro cao.
  setProject(distro, name, patch, { rev, confirm } = {}) {
    if (!plain(patch) || !Object.keys(patch).length) throw fail("POLICY_BODY");
    const clean = Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, normalizeProjectValue(k, v)]));
    const key = projectKey(distro, name);
    if (!KEY_RE.test(key)) throw fail("POLICY_BODY");
    const before = this.project(distro, name), values = { ...before, ...clean };
    this.#fresh(rev, before);
    const changes = Object.keys(clean).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(values[k]))
      .map((k) => ({ key: k, from: before[k], to: values[k] }));
    if (confirm !== name && changes.some((c) => riskyChange(c.key, c.from, c.to))) throw fail("POLICY_CONFIRM");
    if (changes.length) this.#save({ ...structuredClone(this.#doc), projects: { ...structuredClone(this.#doc.projects), [key]: values } }, { scope: key, changes });
    return { values: this.project(distro, name), conflicts: policyConflicts(values), changed: changes.length > 0 };
  }

  setApp(patch, { rev } = {}) {
    if (!plain(patch) || !Object.keys(patch).length || Object.keys(patch).some((k) => !["private_names", "private_drives", "base_rules", "billing"].includes(k))) throw fail("POLICY_BODY");
    const before = this.app(), app = { ...before };
    this.#fresh(rev, before);
    if (Object.hasOwn(patch, "private_names")) app.private_names = normalizePrivateNames(patch.private_names);
    if (Object.hasOwn(patch, "private_drives")) app.private_drives = normalizePrivateDrives(patch.private_drives);
    if (Object.hasOwn(patch, "billing")) app.billing = normalizeBilling(patch.billing);
    // Luật chung phải sạch theo danh sách che MỚI, vì nó được gửi cho AI.
    activatePolicy({ privateNames: app.private_names, privateDrives: app.private_drives });
    try { app.base_rules = normalizeBaseRules(Object.hasOwn(patch, "base_rules") ? patch.base_rules : app.base_rules); } finally { this.activate(); }
    const changes = Object.keys(app).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(app[k])).map((k) => ({ key: k, from: before[k], to: app[k] }));
    if (changes.length) this.#save({ ...structuredClone(this.#doc), app }, { scope: "app", changes });
    return this.app();
  }
}
