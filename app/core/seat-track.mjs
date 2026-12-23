// G3R2-F07: ghi lại phiên ghế đang sống (mã phiên, distro) vào thư mục dữ liệu của app. App bị tắt đột ngột thì lần khởi động
// sau dọn đúng cgroup của các mã phiên này (một lần, lúc khởi động; không có dịch vụ nền). Không chứa nội dung hội thoại.
import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync, renameSync, unlinkSync } from "node:fs";
import path from "node:path";
import { newTag, TAG_RE } from "./pty.mjs";

export const TRACK_FILE = "seat-sessions.json";
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const VALID_KINDS = Object.freeze([
  "pty", "acp",
  "runner", "runner-guarded",
  "wo-test", "wo-test-guarded",
  "code-map-guarded",
  "checkout-guarded",
  "deploy",
  "lost",
]);

function isValidRecord(x) {
  if (!x || typeof x !== "object" || Array.isArray(x)) return false;
  if (typeof x.tag !== "string" || !TAG_RE.test(x.tag)) return false;
  if (typeof x.distro !== "string" || !NAME_RE.test(x.distro)) return false;
  if (typeof x.kind !== "string" || !VALID_KINDS.includes(x.kind)) return false;
  if (x.profile_id !== undefined && x.profile_id !== null && typeof x.profile_id !== "string") return false;
  if (x.started_at !== undefined && typeof x.started_at !== "string") return false;
  return true;
}

function normalizeDistroNames(list) {
  const seen = new Set();
  const out = [];
  for (const name of list) {
    if (typeof name !== "string" || !NAME_RE.test(name)) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

function readManagedDistros(dataDir, distros) {
  if (distros !== undefined) {
    if (!Array.isArray(distros)) return { ok: false, distros: [] };
    return { ok: true, distros: normalizeDistroNames(distros) };
  }
  const regFile = path.join(dataDir, "distros.json");
  try {
    const st = lstatSync(regFile, { throwIfNoEntry: false });
    if (!st || !st.isFile()) return { ok: false, distros: [] };
    const reg = JSON.parse(readFileSync(regFile, "utf8"));
    if (!reg || typeof reg !== "object" || Array.isArray(reg)
        || !reg.distros || typeof reg.distros !== "object" || Array.isArray(reg.distros)) {
      return { ok: false, distros: [] };
    }
    const keys = Object.keys(reg.distros);
    if (keys.some((name) => !NAME_RE.test(name))) return { ok: false, distros: [] };
    return { ok: true, distros: normalizeDistroNames(keys) };
  } catch {
    return { ok: false, distros: [] };
  }
}

// LOCK-1 L1: lỗi liệt kê hoặc đọc tệp sao lưu được ném ra để #load giữ sổ gốc và khóa mọi máy.
function findSameBackup(file, raw) {
  const dir = path.dirname(file);
  const prefix = `${path.basename(file)}.hong-`;
  for (const name of readdirSync(dir)) {
    if (!name.startsWith(prefix)) continue;
    const full = path.join(dir, name);
    const st = lstatSync(full, { throwIfNoEntry: false });
    if (!st?.isFile() || st.size !== raw.length) continue;
    if (readFileSync(full).equals(raw)) return full;
  }
  return null;
}

export class SeatTracker {
  #now;
  constructor(dataDir, { distros, now = () => new Date() } = {}) {
    this.#now = now;
    this.dataDir = dataDir;
    this.file = path.join(dataDir, TRACK_FILE);
    this.corrupt = false;
    this.corruptBackup = null;
    this.lockAll = false;
    this.items = this.#load(distros);
  }
  #load(distros) {
    let stat;
    try {
      stat = lstatSync(this.file, { throwIfNoEntry: false });
    } catch {
      // LOCK-1 L1: không biết sổ còn gì: không đụng tệp, khóa mọi máy trong phiên này.
      this.corrupt = true;
      this.lockAll = true;
      return [];
    }
    if (!stat) return [];
    let corrupt = !stat.isFile();
    let raw = null;
    const valid = [];
    const seenTags = new Set();
    if (!corrupt) {
      try {
        raw = readFileSync(this.file);
        const j = JSON.parse(raw.toString("utf8"));
        if (!Array.isArray(j)) {
          corrupt = true;
        } else {
          for (const x of j) {
            if (isValidRecord(x) && !seenTags.has(x.tag)) {
              seenTags.add(x.tag);
              valid.push(x);
            } else {
              corrupt = true;
            }
          }
        }
      } catch {
        corrupt = true;
      }
    }
    if (!corrupt) return valid;
    this.corrupt = true;

    let copied = false;
    if (raw !== null) {
      const tmpBackup = `${this.file}.${newTag()}.hong.tmp`;
      try {
        let backup = findSameBackup(this.file, raw);
        if (!backup) {
          const stamp = this.#now().toISOString().replace(/[:.]/g, "-");
          backup = `${this.file}.hong-${stamp}`;
          let suffix = 1;
          while (lstatSync(backup, { throwIfNoEntry: false })) {
            backup = `${this.file}.hong-${stamp}-${suffix++}`;
          }
          writeFileSync(tmpBackup, raw);
          renameSync(tmpBackup, backup);
        }
        this.corruptBackup = backup;
        copied = true;
      } catch {
        try { unlinkSync(tmpBackup); } catch { /* */ }
      }
    }

    const managed = readManagedDistros(this.dataDir, distros);
    if (!copied || !managed.ok) {
      // Chép bản sao lỗi hoặc không đọc được danh sách máy quản lý: giữ nguyên sổ gốc hỏng, khóa mọi máy trong phiên này.
      this.lockAll = true;
      return valid;
    }

    const nowIso = this.#now().toISOString();
    const next = [...valid];
    for (const distro of managed.distros) {
      if (next.some((x) => x.kind === "lost" && x.distro.toLowerCase() === distro.toLowerCase())) continue;
      let tag = newTag();
      while (seenTags.has(tag)) tag = newTag();
      seenTags.add(tag);
      next.push({ tag, distro, kind: "lost", started_at: nowIso });
    }
    this.items = next;
    try {
      this.#save();
    } catch {
      // Ghi sổ mới lỗi: sổ gốc vẫn là tệp hỏng để lần mở sau làm lại; trong phiên này khóa mọi máy.
      this.lockAll = true;
    }
    return next;
  }
  #save() {
    mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${newTag()}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify(this.items, null, 1));
      renameSync(tmp, this.file);
    } catch (error) {
      try { unlinkSync(tmp); } catch { /* */ }
      throw error;
    }
  }
  isLocked(distro) {
    if (this.lockAll) return true;
    if (typeof distro !== "string") return false;
    return this.items.some((x) => x.kind === "lost" && x.distro.toLowerCase() === distro.toLowerCase());
  }
  list() { return this.items.map((x) => ({ ...x })); }
  add({ tag, distro, kind, profile_id }) {
    if (this.lockAll) throw new Error("SEAT_TRACK_LOCKED");
    if (!TAG_RE.test(tag ?? "") || !NAME_RE.test(distro ?? "") || typeof kind !== "string" || !VALID_KINDS.includes(kind)) {
      throw new Error("SEAT_TRACK");
    }
    this.items = this.items.filter((x) => x.tag !== tag).concat([{ tag, distro, kind, profile_id, started_at: this.#now().toISOString() }]);
    this.#save();
  }
  remove(tag) {
    if (this.lockAll) return;
    const n = this.items.length;
    this.items = this.items.filter((x) => x.tag !== tag);
    if (this.items.length !== n) this.#save();
  }
}
