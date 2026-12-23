// A29-4 (E4, E5). Khai báo triển khai, gói đã ghim, khóa triển khai và sổ phát hành. Tệp này không chạy lệnh nào.
import { createHash, randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync } from "node:fs";
import path from "node:path";
import { atomicWrite, readJson } from "./dash.mjs";

export const TARGETS = Object.freeze(["staging", "production"]);
// writes: bước có ghi lên đích thật. need: bắt buộc có trong gói.
export const STEPS = Object.freeze({
  version: { need: true, writes: false, minutes: 5 },
  backup: { need: true, writes: false, minutes: 240 },
  "restore-test": { need: true, writes: false, minutes: 240 },
  deploy: { need: true, writes: true, minutes: 120 },
  health: { need: true, writes: false, minutes: 30 },
  rollback: { need: true, writes: true, minutes: 120 },
  freeze: { need: false, writes: true, minutes: 10 },
  unfreeze: { need: false, writes: true, minutes: 10 },
  "restore-data": { need: false, writes: true, minutes: 240 },
});
export const STATUSES = Object.freeze(["running", "live", "replaced", "rolled_back", "restored", "failed_safe", "stopped", "stopped_unknown", "accepted"]);
// Lượt ở các trạng thái này còn giữ đích, lượt khác không được mở.
export const HOLDING = Object.freeze(["running", "stopped", "stopped_unknown"]);
export const PUSH_NAME = "PUSH_TOKEN"; // Khóa đẩy mã, gắn đích giả "push".
export const KIT_MANIFEST = "ao-kit.json";
export const KIT_MAX_FILES = 200, KIT_MAX_BYTES = 2 * 1024 * 1024;
export const SECRET_NAME_RE = /^[A-Z][A-Z0-9_]{1,40}$/;
const RESERVED_RE = /^(?:AO_|LD_|GIT_|BASH|PATH$|HOME$|SHELL|IFS$|ENV$|PS[0-9]$)/;
const ID_RE = /^r-[0-9]{14}-[0-9a-f]{6}$/;
const SHA_RE = /^[0-9a-f]{40}$/;
const PATH_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_][A-Za-z0-9._-]*)*$/;

const sha = (v) => createHash("sha256").update(v).digest("hex");
const plain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const fail = (code, extra = {}) => { throw Object.assign(new Error(code), { code, ...extra }); };
export const releaseKey = (distro, project) => sha(`${distro.toLowerCase()}/${project}`).slice(0, 32);
export const okTarget = (t) => TARGETS.includes(t) ? t : fail("RELEASE_TARGET");
export const newReleaseId = (now) => "r-" + now.toISOString().replace(/\D/g, "").slice(0, 14) + "-" + randomBytes(3).toString("hex");

// files: [{ path, data: Buffer }] đọc từ kho tại một commit. Trả gói đã kiểm, chưa ghim.
export function buildKit({ target, commit, files }) {
  okTarget(target);
  if (!SHA_RE.test(commit ?? "") || !files.length) fail("KIT_EMPTY");
  if (files.length > KIT_MAX_FILES || files.reduce((n, f) => n + f.data.length, 0) > KIT_MAX_BYTES) fail("KIT_TOO_LARGE");
  if (files.some((f) => !PATH_RE.test(f.path) || f.path.length > 200)) fail("KIT_PATH");
  const rows = files.map((f) => ({ path: f.path, sha256: sha(f.data), b64: f.data.toString("base64") })).sort((a, b) => (a.path < b.path ? -1 : 1));
  let info;
  try { info = JSON.parse(files.find((f) => f.path === KIT_MANIFEST)?.data.toString("utf8") ?? ""); } catch { fail("KIT_MANIFEST"); }
  if (!plain(info) || info.v !== 1 || typeof info.data_change !== "boolean" || (info.note !== undefined && (typeof info.note !== "string" || info.note.length > 2000))) fail("KIT_MANIFEST");
  const steps = Object.keys(STEPS).filter((s) => rows.some((r) => r.path === s + ".sh"));
  const missing = Object.keys(STEPS).filter((s) => STEPS[s].need && !steps.includes(s));
  if (missing.length) fail("KIT_STEP_MISSING", { missing });
  // Đổi dữ liệu mà không chặn ghi được thì không có cách nào sao lưu đúng: không ghim.
  if (info.data_change && !(steps.includes("freeze") && steps.includes("unfreeze"))) fail("KIT_FREEZE_MISSING");
  if (steps.includes("freeze") !== steps.includes("unfreeze")) fail("KIT_FREEZE_MISSING");
  return { v: 1, target, commit, data_change: info.data_change, note: info.note ?? "", steps, digest: kitDigest(target, rows), files: rows };
}
const kitDigest = (target, rows) => sha(JSON.stringify([target, rows.map((r) => [r.path, r.sha256])]));

function checkKit(kit, target) {
  if (!plain(kit) || kit.v !== 1 || kit.target !== target || !Array.isArray(kit.files)) fail("KIT_CHANGED");
  const files = kit.files.map((r) => ({ path: r.path, data: Buffer.from(String(r.b64), "base64") }));
  let again;
  try { again = buildKit({ target, commit: kit.commit, files }); } catch { fail("KIT_CHANGED"); }
  if (again.digest !== kit.digest || again.data_change !== kit.data_change || again.steps.join() !== kit.steps.join()) fail("KIT_CHANGED");
  return { ...again, pinned_at: kit.pinned_at, pinned_by: kit.pinned_by, source: kit.source === "sample" ? "sample" : "repo" };
}

function checkRelease(r, key) {
  if (!plain(r) || r.v !== 1 || !ID_RE.test(r.id) || r.key !== key || !TARGETS.includes(r.target) || !["deploy", "rollback", "restore"].includes(r.kind)
      || !STATUSES.includes(r.status) || !Array.isArray(r.steps) || typeof r.started_at !== "string" || !SHA_RE.test(r.commit ?? "")) fail("RELEASE_FILE");
  return r;
}

export class ReleaseStore {
  #dir; #ledger; #now; #protect; #unprotect; #onOpen;
  #plain = new Map(); // Giá trị khóa đã mở trong phiên, chỉ để bộ lọc nhật ký che.

  // protect/unprotect(Buffer, entropy) là DPAPI; test truyền bản giả.
  constructor({ dataDir, now = () => new Date(), protect, unprotect, onOpen = () => {} }) {
    this.#dir = path.join(dataDir, "deploy");
    this.#ledger = path.join(dataDir, "releases");
    this.#now = now; this.#protect = protect; this.#unprotect = unprotect; this.#onOpen = onOpen;
  }
  #base(p) { return path.join(this.#dir, releaseKey(p.distro, p.project)); }
  #make(dir) { mkdirSync(dir, { recursive: true, mode: 0o700 }); return dir; }

  // --- Khai báo ---
  config(p) {
    const doc = readJson(path.join(this.#base(p), "config.json"));
    if (doc === undefined) return { v: 1, distro: p.distro, project: p.project, keep_backups: 10, push: null, secrets: {} };
    if (!plain(doc) || doc.v !== 1 || !plain(doc.secrets) || releaseKey(String(doc.distro), String(doc.project)) !== releaseKey(p.distro, p.project)
        || !Number.isInteger(doc.keep_backups) || doc.keep_backups < 2 || doc.keep_backups > 100) fail("RELEASE_CONFIG");
    return doc;
  }
  #saveConfig(p, doc) { atomicWrite(path.join(this.#make(this.#base(p)), "config.json"), doc); return doc; }
  setKeep(p, n) {
    if (!Number.isInteger(n) || n < 2 || n > 100) fail("RELEASE_BODY");
    return this.#saveConfig(p, { ...this.config(p), keep_backups: n });
  }
  setPush(p, push) { return this.#saveConfig(p, { ...this.config(p), push }); }

  kit(p, target) {
    const doc = readJson(path.join(this.#base(p), okTarget(target) + ".kit.json"));
    return doc === undefined ? null : checkKit(doc, target);
  }
  // Người dùng ghim đúng mã băm vừa xem trên màn hình; kho đổi giữa chừng thì mã băm khác và bị từ chối.
  pinKit(p, kit, { digest, by }) {
    if (kit.digest !== digest) fail("KIT_CHANGED");
    atomicWrite(path.join(this.#make(this.#base(p)), kit.target + ".kit.json"), { ...kit, pinned_at: this.#now().toISOString(), pinned_by: by });
    return this.kit(p, kit.target);
  }
  removeKit(p, target) {
    const file = path.join(this.#base(p), okTarget(target) + ".kit.json");
    if (lstatSync(file, { throwIfNoEntry: false })) renameSync(file, file + ".bo-" + this.#now().toISOString().replace(/\D/g, "").slice(0, 14));
  }

  // --- Khóa triển khai: gắn một đích và danh sách bước ---
  async setSecret(p, { target, name, steps, value }) {
    if (target !== "push") okTarget(target);
    const okSteps = target === "push" ? ["push"] : Object.keys(STEPS);
    if ((target === "push" && name !== PUSH_NAME) || !SECRET_NAME_RE.test(name ?? "") || RESERVED_RE.test(name) || !Array.isArray(steps) || !steps.length || steps.some((s) => !okSteps.includes(s))
        || typeof value !== "string" || value.length < 4 || Buffer.byteLength(value) > 2048 || value.includes("\0")) fail("RELEASE_SECRET");
    const salt = randomBytes(16), id = target + ":" + name;
    const cipher = await this.#protect(Buffer.from(value, "utf8"), this.#entropy(p, id, salt));
    const doc = this.config(p);
    doc.secrets[id] = { target, name, steps: [...new Set(steps)], salt: salt.toString("base64"), cipher: cipher.toString("base64"), set_at: this.#now().toISOString() };
    this.#saveConfig(p, doc);
    this.#remember(p, id, value);
    return this.secretList(p);
  }
  removeSecret(p, { target, name }) {
    const doc = this.config(p);
    delete doc.secrets[target + ":" + name];
    this.#saveConfig(p, doc);
    return this.secretList(p);
  }
  secretList(p) { return Object.values(this.config(p).secrets).map(({ target, name, steps, set_at }) => ({ target, name, steps, set_at })); }
  #remember(p, id, value) {
    const key = releaseKey(p.distro, p.project) + id;
    if (this.#plain.get(key) === value) return;
    this.#plain.set(key, value);
    this.#onOpen();
  }
  #entropy(p, id, salt) { return createHash("sha256").update(`ai-orchestra:a29:deploy:v1\0${releaseKey(p.distro, p.project)}\0${id}\0`).update(salt).digest(); }
  // Chỉ mở đúng khóa của đích và bước này.
  async secretsFor(p, target, step) {
    const out = {};
    for (const [id, row] of Object.entries(this.config(p).secrets)) {
      if (row.target !== target || !row.steps.includes(step) || !SECRET_NAME_RE.test(row.name) || RESERVED_RE.test(row.name)) continue;
      const value = (await this.#unprotect(Buffer.from(row.cipher, "base64"), this.#entropy(p, id, Buffer.from(row.salt, "base64")))).toString("utf8");
      this.#remember(p, id, value);
      out[row.name] = value;
    }
    return out;
  }
  redactionValues() { return [...new Set(this.#plain.values())].filter((v) => v.length >= 4); }

  // --- Sổ phát hành ---
  #ledgerDir(p) { return path.join(this.#ledger, releaseKey(p.distro, p.project)); }
  // { items (mới trước), broken: [tên tệp hỏng] }
  list(p) {
    const dir = this.#ledgerDir(p), key = releaseKey(p.distro, p.project), items = [], broken = [];
    let names = [];
    try { names = readdirSync(dir); } catch (error) { if (error.code !== "ENOENT") fail("RELEASE_FILE"); }
    for (const name of names.filter((n) => n.endsWith(".json"))) {
      try {
        const row = checkRelease(JSON.parse(readFileSync(path.join(dir, name), "utf8")), key);
        if (row.id + ".json" !== name) fail("RELEASE_FILE");
        items.push(row);
      } catch { broken.push(name); }
    }
    return { items: items.sort((a, b) => (a.started_at === b.started_at ? (a.id < b.id ? 1 : -1) : a.started_at < b.started_at ? 1 : -1)), broken };
  }
  get(p, id) { return ID_RE.test(id ?? "") ? this.list(p).items.find((r) => r.id === id) ?? null : null; }
  save(p, row) {
    checkRelease(row, releaseKey(p.distro, p.project));
    atomicWrite(path.join(this.#make(this.#ledgerDir(p)), row.id + ".json"), row);
    return row;
  }
  // Bản đang chạy ở đích theo sổ.
  live(p, target) { return this.list(p).items.find((r) => r.target === target && ["live", "restored", "accepted"].includes(r.status)) ?? null; }
  holding(p, target) {
    const { items, broken } = this.list(p);
    if (broken.length) return { broken };
    const row = items.find((r) => r.target === target && HOLDING.includes(r.status));
    return row ? { row } : null;
  }
  // Tệp hỏng được đổi tên giữ lại, không xóa.
  setAsideBroken(p) {
    const dir = this.#ledgerDir(p), stamp = this.#now().toISOString().replace(/\D/g, "").slice(0, 14);
    for (const name of this.list(p).broken) renameSync(path.join(dir, name), path.join(dir, name + ".hong-" + stamp));
  }
  // Mọi dự án đã có sổ, để đối soát lúc mở app.
  running() {
    const out = [];
    let dirs = [];
    try { dirs = readdirSync(this.#ledger); } catch { return out; }
    for (const key of dirs) {
      let names = [];
      try { names = readdirSync(path.join(this.#ledger, key)); } catch { continue; }
      for (const name of names.filter((n) => n.endsWith(".json"))) {
        try { const row = checkRelease(JSON.parse(readFileSync(path.join(this.#ledger, key, name), "utf8")), key); if (row.status === "running") out.push(row); } catch { /* tệp hỏng: khóa đích ở holding() */ }
      }
    }
    return out;
  }
}
