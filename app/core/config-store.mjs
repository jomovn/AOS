// WP-06: hai file cấu hình (ADR mục 5, "Dùng trên máy khác" điểm 2):
//   profiles.json       — phần di động, export/import được, không có bí mật;
//   machine.local.json  — phần riêng máy, không bao giờ export.
// Ghi nguyên tử: ghi file tạm rồi đổi tên.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { SCHEMA_VERSION, validate, splitProfile, defaultMachine, exportPortable, importPortable } from "./profiles.mjs";

export const PORTABLE_FILE = "profiles.json";
export const MACHINE_FILE = "machine.local.json";
const RETRYABLE_RENAME = new Set(["EPERM", "EBUSY", "EACCES"]);
const SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));

function writeAtomic(file, text) {
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
  try {
    writeFileSync(tmp, text);
    for (let attempt = 0; ; attempt++) {
      try {
        renameSync(tmp, file);
        break;
      } catch (err) {
        if (!RETRYABLE_RENAME.has(err?.code) || attempt >= 3) throw err;
        Atomics.wait(SLEEP_BUF, 0, 0, 50);
      }
    }
  } catch (error) {
    try { unlinkSync(tmp); } catch { /* bỏ qua lỗi dọn tệp tạm */ }
    throw error;
  }
}

export class ConfigStore {
  constructor(dataDir) {
    this.dir = dataDir;
    mkdirSync(dataDir, { recursive: true });
    this.portable = this.#read(PORTABLE_FILE, "orchestra-profiles-portable", { profiles: [] });
    this.machine = this.#read(MACHINE_FILE, "orchestra-machine", { profiles: {} });
    // G1-10: kiểm từng hồ sơ khi nạp, không chỉ phần vỏ. Hồ sơ hỏng không nạp, ghi vào rejected để app báo.
    this.rejected = [];
    const ok = [];
    for (const p of this.portable.profiles ?? []) {
      const m = this.machine.profiles?.[p?.profile_id] ?? {};
      const errs = [...validate(p, "portable"), ...validate(m, "machine")];
      if (errs.length) this.rejected.push({ profile_id: String(p?.profile_id ?? "?"), errors: errs }); else ok.push(p);
    }
    this.portable.profiles = ok;
  }

  #read(name, kind, empty) {
    const file = path.join(this.dir, name);
    if (!existsSync(file)) return { schema_version: SCHEMA_VERSION, kind, ...empty };
    const doc = JSON.parse(readFileSync(file, "utf8"));
    if (doc.kind !== kind || doc.schema_version !== SCHEMA_VERSION) throw new Error(`${name}: sai loai hoac phien ban luoc do`);
    return doc;
  }

  #save() {
    writeAtomic(path.join(this.dir, PORTABLE_FILE), JSON.stringify(this.portable, null, 2) + "\n");
    writeAtomic(path.join(this.dir, MACHINE_FILE), JSON.stringify(this.machine, null, 2) + "\n");
  }

  list() {
    return this.portable.profiles.map((p) => ({ ...defaultMachine(), ...(this.machine.profiles[p.profile_id] ?? {}), ...p }));
  }

  get(id) { return this.list().find((p) => p.profile_id === id) ?? null; }

  // Thêm hoặc sửa một hồ sơ đầy đủ. Ném lỗi kèm danh sách lỗi nếu không hợp lệ.
  upsert(full) {
    const { portable, machine } = splitProfile(full);
    const errors = [...validate(portable, "portable"), ...validate(machine, "machine")];
    const unknown = Object.keys(full).filter((k) => !(k in portable) && !(k in machine));
    for (const k of unknown) errors.push({ field: k, message: "truong la (khong co trong luoc do 28 truong)" });
    if (errors.length) { const e = new Error("Ho so khong hop le"); e.errors = errors; throw e; }
    const i = this.portable.profiles.findIndex((p) => p.profile_id === portable.profile_id);
    if (i >= 0) this.portable.profiles[i] = portable; else this.portable.profiles.push(portable);
    this.machine.profiles[portable.profile_id] = machine;
    this.#save();
    return this.get(portable.profile_id);
  }

  remove(id) {
    const before = this.portable.profiles.length;
    this.portable.profiles = this.portable.profiles.filter((p) => p.profile_id !== id);
    delete this.machine.profiles[id];
    this.#save();
    return this.portable.profiles.length < before;
  }

  setKillSwitch(id, on) {
    const p = this.portable.profiles.find((x) => x.profile_id === id);
    if (!p) return null;
    p.kill_switch = Boolean(on);
    this.#save();
    return this.get(id);
  }

  // Cập nhật một số trường riêng máy (ví dụ quota, auth_status) mà không đụng phần di động.
  patchMachine(id, patch) {
    if (!this.portable.profiles.some((p) => p.profile_id === id)) return null;
    const merged = { ...(this.machine.profiles[id] ?? defaultMachine()), ...patch };
    const errors = validate(merged, "machine");
    if (errors.length) { const e = new Error("Truong rieng may khong hop le"); e.errors = errors; throw e; }
    this.machine.profiles[id] = merged;
    this.#save();
    return this.get(id);
  }

  exportPortable() { return exportPortable(this.list()); }

  // Import: hồ sơ cùng profile_id thì thay phần di động, giữ phần riêng máy đang có.
  importPortable(text) {
    const incoming = importPortable(text);
    for (const p of incoming) {
      const { portable } = splitProfile(p);
      const i = this.portable.profiles.findIndex((x) => x.profile_id === portable.profile_id);
      // R2-03: import không bao giờ hạ kill switch đang bật trên máy này.
      if (i >= 0 && this.portable.profiles[i].kill_switch) portable.kill_switch = true;
      if (i >= 0) this.portable.profiles[i] = portable; else this.portable.profiles.push(portable);
      if (!this.machine.profiles[portable.profile_id]) this.machine.profiles[portable.profile_id] = defaultMachine();
    }
    this.#save();
    return incoming.map((p) => p.profile_id);
  }
}
