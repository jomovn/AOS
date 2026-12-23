// V1.7 R28 (WO-NOTES-1): ghi chú .md riêng từng dự án, để trên Windows trong dữ liệu app.
// Chỉ mục FTS5 dựng trong bộ nhớ mỗi lần tìm nên không bao giờ lệch với tệp Owner vừa sửa ở Obsidian.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export const NOTE_LIMITS = Object.freeze({ files: 300, bytes: 64 * 1024, total: 2 * 1024 * 1024, depth: 4, title: 120, text: 16_000, entries: 5000 });
const TOP = 3;
const DEVICE = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i;

const fail = (code) => { throw new Error(code); };

// Dấu tiếng Việt: gõ không dấu vẫn ra. FTS5 không tự đổi đ thành d.
const fold = (text) => text.replaceAll("đ", "d").replaceAll("Đ", "D");

// Tách theo tiêu đề Markdown để chỉ gửi đoạn liên quan, không gửi cả tệp dài.
function sections(file, text) {
  const parts = [{ heading: "", lines: [] }];
  let fence = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s{0,3}(?:```|~~~)/.test(line)) fence = !fence;
    const heading = fence ? null : /^#{1,6}\s+(.+?)\s*#*$/.exec(line);
    if (heading) parts.push({ heading: heading[1], lines: [] });
    else parts.at(-1).lines.push(line);
  }
  return parts.flatMap(({ heading, lines }) => {
    const chunks = lines.join("\n").trim().match(/[\s\S]{1,800}/gu) ?? (heading ? [""] : []);
    return chunks.map((body) => ({ file, heading, body }));
  });
}

export class ProjectNotes {
  #root;
  #clean;
  #rules;
  #seen;
  #checked = new Map(); // băm nội dung -> sạch hay không: lọc cả kho mỗi lần tìm thì chậm

  // clean(text): false khi bộ lọc chung thấy bí mật hay đường dẫn bị cấm.
  // rules(): đổi khi bộ lọc có thêm bí mật phải nhận ra; khi đó kết quả đã nhớ không dùng lại được.
  constructor({ dataDir, clean, rules = () => null }) {
    this.#root = path.join(dataDir, "notes");
    this.#clean = clean;
    this.#rules = rules;
  }

  // Người gọi đã kiểm distro và project; ở đây chỉ thêm các tên Windows không tạo được hoặc làm hai dự án trùng thư mục.
  #parts(distro, project) {
    for (const name of [distro, project]) {
      if (typeof name !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name) || name.endsWith(".") || DEVICE.test(name)) fail("NOTES_PROJECT");
    }
    return [this.#root, path.join(this.#root, distro.toLowerCase()), path.join(this.#root, distro.toLowerCase(), project)];
  }

  // Khóa là chính nội dung vừa đọc, không phải giờ sửa: công cụ đồng bộ có thể thay tệp mà giữ nguyên giờ và cỡ (D5-02).
  #isClean(text) {
    const rules = this.#rules();
    if (rules !== this.#seen) { this.#checked.clear(); this.#seen = rules; }
    const key = createHash("sha256").update(text).digest("base64");
    if (!this.#checked.has(key)) {
      const ok = this.#clean(text);
      if (this.#checked.size >= 2000) this.#checked.clear();
      this.#checked.set(key, ok);
    }
    return this.#checked.get(key);
  }

  // D5-03: đọc qua đúng tệp đã mở, có trần; liên kết cứng (một tệp hai tên) thì có thể trỏ ra ngoài kho nên bỏ qua.
  #readFile(full, room) {
    const before = fs.lstatSync(full, { bigint: true });
    const fd = fs.openSync(full, "r");
    try {
      const stat = fs.fstatSync(fd, { bigint: true });
      if (!before.isFile() || !stat.isFile() || stat.ino !== before.ino || stat.dev !== before.dev || stat.nlink > 1n) return null;
      const at = new Date(Number(stat.mtimeMs)).toISOString(), max = Math.min(NOTE_LIMITS.bytes, room);
      const buffer = Buffer.alloc(max + 1);
      let size = 0, n;
      while (size <= max && (n = fs.readSync(fd, buffer, size, max + 1 - size, null)) > 0) size += n;
      return { at, size, text: size > max ? null : buffer.toString("utf8", 0, size).replace(/^\uFEFF/, "") };
    } finally { fs.closeSync(fd); }
  }

  // Thư mục là liên kết thì từ chối: không để ghi chú trỏ ra ngoài dữ liệu app.
  #dir(distro, project, make = false) {
    const parts = this.#parts(distro, project);
    for (const part of parts) {
      let stat = fs.lstatSync(part, { throwIfNoEntry: false });
      if (!stat) {
        if (!make) return null;
        fs.mkdirSync(part, { recursive: true, mode: 0o700 });
        stat = fs.lstatSync(part);
      }
      if (!stat.isDirectory()) fail("NOTES_DIR");
    }
    return parts.at(-1);
  }

  ensure(distro, project) { return this.#dir(distro, project, true); }

  #scan(distro, project) {
    const root = this.#dir(distro, project), files = [];
    let limited = false, total = 0, seen = 0;
    const walk = (dir, prefix, depth) => {
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { limited = true; return; }
      for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
        if (entry.name.startsWith(".")) continue;
        if (++seen > NOTE_LIMITS.entries) { limited = true; return; }
        const name = prefix + entry.name, full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (depth < NOTE_LIMITS.depth) walk(full, name + "/", depth + 1);
          else limited = true;
        } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
          if (files.length >= NOTE_LIMITS.files) { limited = true; return; }
          let read;
          try { read = this.#readFile(full, NOTE_LIMITS.total - total); } catch { read = null; } // đang được ghi hoặc vừa xóa
          if (!read) { limited = true; continue; }
          const { text, at, size } = read;
          if (text === null) limited = true;
          else total += size;
          files.push({ file: name, at, text, state: text === null ? "big" : this.#isClean(name + "\n" + text) ? "ok" : "secret" });
        }
      }
    };
    if (root) walk(root, "", 0);
    return { files, limited };
  }

  list(distro, project) {
    const { files, limited } = this.#scan(distro, project);
    return { dir: this.#parts(distro, project).at(-1), limited,
      notes: files.map(({ file, at, state }) => ({ file, at, state })) };
  }

  // Chỉ đọc tệp có trong danh sách vừa quét, nên tên lạ hay "../" không tới được đâu.
  read(distro, project, file) {
    const found = this.#scan(distro, project).files.find((entry) => entry.file === file);
    if (!found) fail("NOTES_MISSING");
    if (found.state !== "ok") fail(found.state === "big" ? "NOTES_BIG" : "NOTES_SECRET");
    return { file, text: found.text };
  }

  search(distro, project, query, limit = TOP) {
    if (typeof query !== "string") fail("NOTES_BODY");
    const words = [...new Set(fold(query.slice(0, 4000)).toLowerCase().match(/[\p{L}\p{M}\p{N}_]{2,}/gu) ?? [])].slice(0, 64);
    if (!words.length) return [];
    const rows = this.#scan(distro, project).files.filter(({ state }) => state === "ok").flatMap(({ file, text }) => sections(file, text));
    if (!rows.length) return [];
    const db = new DatabaseSync(":memory:");
    try {
      db.exec("CREATE VIRTUAL TABLE notes USING fts5(file, heading, body, tokenize = 'unicode61 remove_diacritics 2')");
      const insert = db.prepare("INSERT INTO notes(rowid, file, heading, body) VALUES (?, ?, ?, ?)");
      db.exec("BEGIN");
      rows.forEach((row, index) => insert.run(index + 1, fold(row.file), fold(row.heading), fold(row.body)));
      db.exec("COMMIT");
      return db.prepare("SELECT rowid AS id FROM notes WHERE notes MATCH ? ORDER BY bm25(notes, 2.0, 3.0, 1.0), rowid LIMIT ?")
        .all(words.map((word) => `"${word}"`).join(" OR "), limit).map(({ id }) => rows[id - 1]);
    } finally {
      db.close();
    }
  }

  // Ghi chú hỏng hay thiếu quyền đọc không được làm hỏng lượt trò chuyện.
  forPrompt(distro, project, query) {
    try {
      return this.search(distro, project, query)
        .map(({ file, heading, body }) => `[${file}${heading ? " > " + heading : ""}]\n${body}`).join("\n\n");
    } catch { return ""; }
  }

  // ask: hỏi lại Owner sau khi nội dung đã hợp lệ, trước khi ghi; ném lỗi thì không ghi gì.
  add(distro, project, { title, text }, ask = () => {}) {
    if (typeof title !== "string" || typeof text !== "string") fail("NOTES_BODY");
    const name = title.trim(), body = text.trim();
    if (!name || name.length > NOTE_LIMITS.title || /[\x00-\x1f\x7f]/.test(name) || !body || body.length > NOTE_LIMITS.text || body.includes("\0")) fail("NOTES_BODY");
    if (!this.#clean(name + "\n" + body)) fail("NOTES_SECRET");
    ask();
    const dir = this.ensure(distro, project);
    let base = name.normalize("NFC").replace(/[<>:"/\\|?*#^[\]]/g, " ").replace(/\s+/g, " ").replace(/^[. ]+/, "");
    base = Array.from(base).slice(0, 80).join("").replace(/[. ]+$/, "") || "Ghi chú";
    if (DEVICE.test(base)) base = "Ghi chú " + base;
    for (let n = 1; n <= 100; n++) {
      const file = base + (n > 1 ? " " + n : "") + ".md";
      try {
        fs.writeFileSync(path.join(dir, file), `# ${name}\n\n${body}\n`, { flag: "wx", mode: 0o600 });
        return { file };
      } catch (error) { if (error.code !== "EEXIST") throw error; }
    }
    return fail("NOTES_NAME");
  }
}
