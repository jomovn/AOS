// Công tắc trong <dataDir>/features.json, tính một lần lúc mở app.
import { lstatSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { atomicWrite } from "./dash.mjs";

export const FEATURES_FILE = "features.json";
export const FEATURES_VERSION = 1;
export const FEATURES_MAX_BYTES = 64 * 1024;

// Bang ten cong tac: them cong tac moi chi can them mot dong tai day.
export const FEATURE_TABLE = Object.freeze({
  auto_tickets: Object.freeze({ env: "ORCHESTRA_A22", defaultValue: false }),
  // A24: nhieu ham doc thang bien moi truong, nen gia tri da luu phai dua vao env truoc khi dung app (applyFeatureEnv).
  agy_claude: Object.freeze({ env: "ORCHESTRA_A24", defaultValue: false, exportEnv: true }),
  plan_gate: Object.freeze({ env: "ORCHESTRA_A26", defaultValue: true }),
  // A30: bản AO cũ gặp khóa lạ thì bỏ cả tệp, nên khi tắt thì không ghi khóa này.
  parallel_machines: Object.freeze({ env: "ORCHESTRA_A30", defaultValue: false, omitFalse: true }),
});
export const FEATURE_NAMES = Object.freeze(Object.keys(FEATURE_TABLE));

const isPlainObject = (value) => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

const fail = (code, message) => Object.assign(new Error(message ?? code), { code });

export function defaultFeatures(table = FEATURE_TABLE) {
  return Object.fromEntries(Object.entries(table).map(([name, spec]) => [name, Boolean(spec.defaultValue)]));
}

export function resolveFeature(name, { env = {}, saved = null, table = FEATURE_TABLE } = {}) {
  if (!Object.hasOwn(table, name)) return false;
  const spec = table[name];
  const envVal = spec.env ? env?.[spec.env] : undefined;
  if (envVal === "0") return false;
  if (envVal === "1") return true;
  if (saved && Object.hasOwn(saved, name) && typeof saved[name] === "boolean") return saved[name];
  return Boolean(spec.defaultValue);
}

export function resolveFeatures({ env = {}, saved = null, table = FEATURE_TABLE } = {}) {
  return Object.fromEntries(Object.keys(table).map((name) => [name, resolveFeature(name, { env, saved, table })]));
}

// Goi mot lan luc mo app, sau khi giu khoa mot ban chay: dua cong tac exportEnv dang BAT vao env.
// Cong tac khac khong dua: auto_tickets ma thanh bien "1" thi chot "da luu tat" (F111-02) mat tac dung. Bien "0"/"1" co san van thang.
export function applyFeatureEnv(dataDir, env, { table = FEATURE_TABLE } = {}) {
  const values = resolveFeatures({ env, saved: readFeaturesFile(dataDir, { table }).values, table });
  for (const [name, spec] of Object.entries(table)) {
    if (spec.exportEnv && spec.env && values[name]) env[spec.env] = "1";
  }
  return values;
}

export function validateFeaturesPatch(body, table = FEATURE_TABLE) {
  if (!isPlainObject(body)) throw fail("FEATURES_BODY");
  const keys = Object.keys(body);
  if (!keys.length) throw fail("FEATURES_BODY");
  const clean = {};
  for (const key of keys) {
    if (!Object.hasOwn(table, key) || typeof body[key] !== "boolean") throw fail("FEATURES_BODY");
    clean[key] = body[key];
  }
  return clean;
}

export function readFeaturesFile(dataDir, { log = null, table = FEATURE_TABLE } = {}) {
  const defaults = defaultFeatures(table);
  const file = path.join(dataDir, FEATURES_FILE);
  const note = (level, msg) => {
    try { log?.({ level, source: "features", msg }); } catch { /* khong lam hong khoi dong */ }
  };
  let stat;
  try {
    stat = lstatSync(file, { throwIfNoEntry: false });
  } catch {
    note("warn", "Khong doc duoc tep features.json; coi la tat");
    return { values: defaults, status: "invalid" };
  }
  if (!stat) {
    note("info", "Chua co tep features.json; dung trang thai mac dinh tat");
    return { values: defaults, status: "missing" };
  }
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size > FEATURES_MAX_BYTES) {
    note("warn", "Tep features.json khong hop le (khong phai tep thuong hoac qua lon); coi la tat");
    return { values: defaults, status: "invalid" };
  }
  let raw;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    note("warn", "Tep features.json hong JSON; coi la tat");
    return { values: defaults, status: "invalid" };
  }
  const names = Object.keys(table);
  if (!isPlainObject(raw) || raw.v !== FEATURES_VERSION) {
    note("warn", "Tep features.json sai khuon hoac phien ban; coi la tat");
    return { values: defaults, status: "invalid" };
  }
  const rawKeys = Object.keys(raw);
  if (rawKeys.some((key) => key !== "v" && !Object.hasOwn(table, key))) {
    note("warn", "Tep features.json co truong la; coi la tat");
    return { values: defaults, status: "invalid" };
  }
  const values = {};
  for (const name of names) {
    // Tep cu chua co cong tac moi them: giu cac truong da luu, cong tac moi theo mac dinh.
    if (!Object.hasOwn(raw, name)) { values[name] = defaults[name]; continue; }
    if (typeof raw[name] !== "boolean") {
      note("warn", `Tep features.json sai kieu truong ${name}; coi la tat`);
      return { values: defaults, status: "invalid" };
    }
    values[name] = raw[name];
  }
  return { values, status: "ok" };
}

export class FeatureStore {
  #dir;
  #file;
  #table;
  #saved;
  #running;

  constructor({ dataDir, env = {}, log = null, table = FEATURE_TABLE }) {
    this.#dir = dataDir;
    this.#file = path.join(dataDir, FEATURES_FILE);
    this.#table = table;
    const loaded = readFeaturesFile(dataDir, { log, table });
    this.#saved = { ...loaded.values };
    this.#running = Object.freeze(resolveFeatures({ env, saved: this.#saved, table }));
  }

  running(name) {
    return name === undefined ? { ...this.#running } : Boolean(this.#running[name]);
  }

  saved(name) {
    return name === undefined ? { ...this.#saved } : Boolean(this.#saved[name]);
  }

  restartRequired() {
    return Object.keys(this.#table).some((name) => this.#running[name] !== this.#saved[name]);
  }

  view() {
    return {
      running: this.running(),
      saved: this.saved(),
      restart_required: this.restartRequired(),
    };
  }

  set(patch) {
    const clean = validateFeaturesPatch(patch, this.#table);
    const next = { ...this.#saved, ...clean };
    mkdirSync(this.#dir, { recursive: true });
    const existing = lstatSync(this.#file, { throwIfNoEntry: false });
    if (existing && (existing.isSymbolicLink() || !existing.isFile())) {
      throw fail("FEATURES_FILE", "Tep features.json khong phai tep thuong");
    }
    const kept = Object.entries(next).filter(([name, value]) => value || !this.#table[name].omitFalse);
    atomicWrite(this.#file, { v: FEATURES_VERSION, ...Object.fromEntries(kept) });
    this.#saved = next;
    return this.view();
  }
}
