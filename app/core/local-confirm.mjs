// R2-02, R2-03: xác nhận của Owner chỉ có giá trị trên máy này (file riêng máy, không bao giờ export/import).
//   exe[id]            = { provider, realpath, sha256, size, version, confirmed_at }
//   attest[id]         = { terms_recheck_at, overage_guard_checked_at, account_alias, machine, user, confirmed_at }
//   account_attest[id]    = { account_id, distro_identity, uid, provider, auth_epoch,
//                             owner_attested_at, overage_guard_checked_at, terms_recheck_at, machine, user, confirmed_at }
//   api_billing[provider] = { provider, machine, user, key_fingerprint, org_or_workspace_id, period_id, guard, confirmed_at }
//   api_org_verify[prov]  = { provider, machine, user, key_fingerprint, org_or_workspace_id, observed_org, observed_workspace, verified_at }
//   plan_legacy_snapshot  = { created_at, projects: [{ distro, name }] }
//   plan_legacy[distro/name] = { confirmed_at, machine, user }
import { randomBytes } from "node:crypto";
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const LOCAL_CONFIRM_FILE = "local-confirm.json";
const KIND = "orchestra-local-confirm";
const ACCOUNT_ID_RE = /^[a-z0-9][a-z0-9-]{1,31}$/;
const DISTRO_ID_RE = /^[0-9a-f]{64}$/;
const ACCOUNT_PROVIDERS = new Set(["anthropic", "openai", "google"]);
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const RETRYABLE_RENAME = new Set(["EPERM", "EBUSY", "EACCES"]);
const SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));

export const ACCOUNT_ATTEST_KEYS = Object.freeze([
  "account_id",
  "distro_identity",
  "uid",
  "provider",
  "auth_epoch",
  "owner_attested_at",
  "overage_guard_checked_at",
  "terms_recheck_at",
  "machine",
  "user",
]);

export const currentIdentity = () => ({ machine: os.hostname(), user: os.userInfo().username });

function isPlainObject(v) {
  return Boolean(v && typeof v === "object" && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype);
}

function validKey(k) {
  return typeof k === "string" && k.length > 0 && k.length <= 128 && !FORBIDDEN_KEYS.has(k) && !k.includes("\0");
}

const nonempty = (s) => typeof s === "string" && s.trim() !== "";
// Cùng mẫu với wsl và dash, tránh vòng phụ thuộc khi nạp sổ.
const legacyKey = (distro, name) => typeof distro === "string" && /^orch-[a-z0-9][a-z0-9-]{0,30}$/.test(distro.toLowerCase())
  && typeof name === "string" && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(name)
  ? distro.toLowerCase() + "/" + name : null;
const validConfirmation = (v) => isPlainObject(v) && Object.keys(v).length === 3
  && nonempty(v.confirmed_at) && nonempty(v.machine) && nonempty(v.user);

function validSnapshot(v) {
  if (!isPlainObject(v) || Object.keys(v).length !== 2 || !nonempty(v.created_at)
      || !Array.isArray(v.projects) || v.projects.length > 500) return false;
  const seen = new Set();
  for (const row of v.projects) {
    if (!isPlainObject(row) || Object.keys(row).length !== 2) return false;
    const key = legacyKey(row.distro, row.name);
    if (!key || row.distro !== row.distro.toLowerCase() || seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

function validLegacyMap(v) {
  return isPlainObject(v) && Object.entries(v).every(([key, row]) =>
    key === legacyKey(...key.split("/", 2)) && validConfirmation(row));
}

function writeAllSync(fd, buf) {
  let offset = 0;
  while (offset < buf.length) {
    offset += writeSync(fd, buf, offset, buf.length - offset);
  }
}

function cleanAccountAttest(accountId, v) {
  if (typeof accountId !== "string" || !ACCOUNT_ID_RE.test(accountId)) {
    throw new Error("LOCAL_CONFIRM_ACCOUNT_ID: ma tai khoan khong hop le");
  }
  if (!isPlainObject(v)) {
    throw new Error("LOCAL_CONFIRM_ACCOUNT_ATTEST: du lieu xac nhan khong hop le");
  }
  if (v.account_id !== accountId) {
    throw new Error("LOCAL_CONFIRM_ACCOUNT_ATTEST: account_id khong khop");
  }
  if (typeof v.distro_identity !== "string" || !DISTRO_ID_RE.test(v.distro_identity)) {
    throw new Error("LOCAL_CONFIRM_ACCOUNT_ATTEST: distro_identity khong hop le");
  }
  if (!Number.isInteger(v.uid) || v.uid <= 0) {
    throw new Error("LOCAL_CONFIRM_ACCOUNT_ATTEST: uid khong hop le");
  }
  if (typeof v.provider !== "string" || !ACCOUNT_PROVIDERS.has(v.provider)) {
    throw new Error("LOCAL_CONFIRM_ACCOUNT_ATTEST: provider khong hop le");
  }
  if (!Number.isInteger(v.auth_epoch) || v.auth_epoch < 1) {
    throw new Error("LOCAL_CONFIRM_ACCOUNT_ATTEST: auth_epoch khong hop le");
  }
  for (const f of ["owner_attested_at", "overage_guard_checked_at", "terms_recheck_at", "machine", "user"]) {
    if (typeof v[f] !== "string" || !v[f].trim()) {
      throw new Error(`LOCAL_CONFIRM_ACCOUNT_ATTEST: thieu ${f}`);
    }
  }
  const picked = {};
  for (const k of ACCOUNT_ATTEST_KEYS) picked[k] = v[k];
  if (typeof v.confirmed_at === "string" && v.confirmed_at.trim()) {
    picked.confirmed_at = v.confirmed_at;
  } else {
    picked.confirmed_at = new Date().toISOString();
  }
  return picked;
}

export class LocalConfirm {
  constructor(dataDir) {
    this.file = path.join(dataDir, LOCAL_CONFIRM_FILE);
    this.doc = { kind: KIND, schema_version: 1, exe: {}, attest: {}, account_attest: {} };
    this.reload();
  }
  reload() {
    const base = { kind: KIND, schema_version: 1, exe: {}, attest: {}, account_attest: {} };
    const st = lstatSync(this.file, { throwIfNoEntry: false });
    if (!st) {
      this.doc = base;
      return;
    }
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new Error(`${LOCAL_CONFIRM_FILE}: khong phai tep thuong`);
    }
    const d = JSON.parse(readFileSync(this.file, "utf8"));
    if (!isPlainObject(d) || d.kind !== KIND) throw new Error(`${LOCAL_CONFIRM_FILE}: sai loai file`);
    if (d.exe !== undefined && !isPlainObject(d.exe)) throw new Error(`${LOCAL_CONFIRM_FILE}: exe khong hop le`);
    if (d.attest !== undefined && !isPlainObject(d.attest)) throw new Error(`${LOCAL_CONFIRM_FILE}: attest khong hop le`);
    if (d.account_attest !== undefined && !isPlainObject(d.account_attest)) {
      throw new Error(`${LOCAL_CONFIRM_FILE}: account_attest khong hop le`);
    }
    if (d.api_billing !== undefined && !isPlainObject(d.api_billing)) {
      throw new Error(`${LOCAL_CONFIRM_FILE}: api_billing khong hop le`);
    }
    if (d.api_org_verify !== undefined && !isPlainObject(d.api_org_verify)) {
      throw new Error(`${LOCAL_CONFIRM_FILE}: api_org_verify khong hop le`);
    }
    if (d.plan_legacy_snapshot !== undefined && !validSnapshot(d.plan_legacy_snapshot)) {
      throw new Error(`${LOCAL_CONFIRM_FILE}: plan_legacy_snapshot khong hop le`);
    }
    if (d.plan_legacy !== undefined && !validLegacyMap(d.plan_legacy)) {
      throw new Error(`${LOCAL_CONFIRM_FILE}: plan_legacy khong hop le`);
    }
    this.doc = {
      ...base,
      ...d,
      exe: d.exe ?? {},
      attest: d.attest ?? {},
      account_attest: d.account_attest ?? {},
    };
  }
  #save() {
    const dir = path.dirname(this.file);
    mkdirSync(dir, { recursive: true });
    const existing = lstatSync(this.file, { throwIfNoEntry: false });
    if (existing && (existing.isSymbolicLink() || !existing.isFile())) {
      throw new Error(`${LOCAL_CONFIRM_FILE}: khong phai tep thuong`);
    }
    const tmp = `${this.file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    const buf = Buffer.from(JSON.stringify(this.doc, null, 2) + "\n", "utf8");
    let fd = null;
    let created = false;
    let renamed = false;
    try {
      fd = openSync(tmp, "wx", 0o600);
      created = true;
      writeAllSync(fd, buf);
      fsyncSync(fd);
      const openFd = fd;
      fd = null;
      closeSync(openFd);
      for (let attempt = 0; ; attempt++) {
        try {
          renameSync(tmp, this.file);
          renamed = true;
          break;
        } catch (err) {
          if (!RETRYABLE_RENAME.has(err?.code) || attempt >= 3) throw err;
          Atomics.wait(SLEEP_BUF, 0, 0, 50);
        }
      }
    } finally {
      if (fd !== null) {
        try { closeSync(fd); } catch { /* bo qua */ }
      }
      if (created && !renamed) {
        try { rmSync(tmp, { force: true }); } catch { /* bo qua */ }
      }
    }
  }
  planLegacySnapshot() {
    return structuredClone(this.doc.plan_legacy_snapshot ?? null);
  }
  setPlanLegacySnapshot(v) {
    this.reload();
    if (this.doc.plan_legacy_snapshot) throw new Error("PLAN_LEGACY_SNAPSHOT_EXISTS");
    if (!validSnapshot(v)) throw new Error("PLAN_LEGACY_SNAPSHOT");
    this.doc.plan_legacy_snapshot = structuredClone(v);
    try { this.#save(); }
    catch (error) { delete this.doc.plan_legacy_snapshot; throw error; }
  }
  #snapshotKey(distro, name) {
    const key = legacyKey(distro, name);
    return key && this.doc.plan_legacy_snapshot?.projects.some((p) => legacyKey(p.distro, p.name) === key) ? key : null;
  }
  planLegacy(distro, name) {
    const key = this.#snapshotKey(distro, name);
    const row = key && this.doc.plan_legacy?.[key];
    return row ? { ...row } : null;
  }
  setPlanLegacy(distro, name, v) {
    this.reload();
    const key = this.#snapshotKey(distro, name);
    if (!key || this.doc.plan_legacy?.[key] || !validConfirmation(v)) throw new Error("PLAN_LEGACY");
    this.doc.plan_legacy ??= {};
    this.doc.plan_legacy[key] = { ...v };
    try { this.#save(); }
    catch (error) { delete this.doc.plan_legacy[key]; throw error; }
  }
  exe(id) { return validKey(id) && Object.hasOwn(this.doc.exe, id) ? this.doc.exe[id] : null; }
  attest(id) { return validKey(id) && Object.hasOwn(this.doc.attest, id) ? this.doc.attest[id] : null; }
  accountAttest(accountId) {
    if (!validKey(accountId) || !Object.hasOwn(this.doc.account_attest, accountId)) return null;
    const entry = this.doc.account_attest[accountId];
    return isPlainObject(entry) ? { ...entry } : null;
  }
  setExe(id, v) {
    if (!validKey(id)) throw new Error(`${LOCAL_CONFIRM_FILE}: ma exe khong hop le`);
    this.reload();
    this.doc.exe[id] = v;
    this.#save();
  }
  setAttest(id, v) {
    if (!validKey(id)) throw new Error(`${LOCAL_CONFIRM_FILE}: ma attest khong hop le`);
    this.reload();
    this.doc.attest[id] = v;
    this.#save();
  }
  setAccountAttest(accountId, v) {
    const clean = cleanAccountAttest(accountId, v);
    this.reload();
    this.doc.account_attest[accountId] = clean;
    this.#save();
    return { ...clean };
  }
  remove(id) {
    if (!validKey(id)) return;
    this.reload();
    delete this.doc.exe[id];
    delete this.doc.attest[id];
    this.#save();
  }
  removeAccountAttest(accountId) {
    if (!validKey(accountId)) return false;
    this.reload();
    if (!Object.hasOwn(this.doc.account_attest, accountId)) return false;
    delete this.doc.account_attest[accountId];
    this.#save();
    return true;
  }
  // A21-b: chốt xác nhận phía hãng (chặn chi ngoài credit) gắn riêng máy và tài khoản Windows.
  apiBilling(provider) {
    if (!validKey(provider)) return null;
    const map = this.doc.api_billing;
    if (!isPlainObject(map) || !Object.hasOwn(map, provider)) return null;
    return map[provider] ?? null;
  }
  setApiBilling(provider, v) {
    if (!validKey(provider)) throw new Error(`${LOCAL_CONFIRM_FILE}: hang api_billing khong hop le`);
    if (!isPlainObject(v)) throw new Error(`${LOCAL_CONFIRM_FILE}: ban ghi api_billing khong hop le`);
    this.reload();
    const cur = isPlainObject(this.doc.api_billing) ? this.doc.api_billing : {};
    this.doc.api_billing = { ...cur, [provider]: { ...v } };
    this.#save();
  }
  removeApiBilling(provider) {
    if (!validKey(provider)) return false;
    this.reload();
    const map = this.doc.api_billing;
    if (!isPlainObject(map) || !Object.hasOwn(map, provider)) return false;
    const next = { ...map };
    delete next[provider];
    if (Object.keys(next).length) this.doc.api_billing = next;
    else delete this.doc.api_billing;
    this.#save();
    return true;
  }
  // A21-R2-01: xác minh định danh tổ chức/workspace từ phản hồi hãng, gắn riêng máy và tài khoản Windows.
  apiOrgVerify(provider) {
    if (!validKey(provider)) return null;
    const map = this.doc.api_org_verify;
    if (!isPlainObject(map) || !Object.hasOwn(map, provider)) return null;
    return map[provider] ?? null;
  }
  setApiOrgVerify(provider, v) {
    if (!validKey(provider)) throw new Error(`${LOCAL_CONFIRM_FILE}: hang api_org_verify khong hop le`);
    if (!isPlainObject(v)) throw new Error(`${LOCAL_CONFIRM_FILE}: ban ghi api_org_verify khong hop le`);
    this.reload();
    const cur = isPlainObject(this.doc.api_org_verify) ? this.doc.api_org_verify : {};
    this.doc.api_org_verify = { ...cur, [provider]: { ...v } };
    this.#save();
  }
  removeApiOrgVerify(provider) {
    if (!validKey(provider)) return false;
    this.reload();
    const map = this.doc.api_org_verify;
    if (!isPlainObject(map) || !Object.hasOwn(map, provider)) return false;
    const next = { ...map };
    delete next[provider];
    if (Object.keys(next).length) this.doc.api_org_verify = next;
    else delete this.doc.api_org_verify;
    this.#save();
    return true;
  }
}
