// WO-SEC-1 (vòng 2, R10): nhật ký đủ của lượt tự động (mọi hãng).
// - Lưu stdout và stderr đã qua redact vào <dataDir>/turn-logs/, mỗi lượt một tệp.
// - Trần 2 MiB mỗi luồng; quá trần giữ đầu và cuối, ghi rõ đã cắt.
// - Chạy redact trên toàn luồng; khi cắt, lọc dư một đoạn (ít nhất REDACT_MARGIN byte và không ngắn hơn giá trị nhạy cảm dài nhất
//   mà redact biết; trần nhỏ của test thì nửa trần) rồi bỏ đúng phần sát mép để bí mật không lọt ở ranh giới.
// - Giữ 30 ngày và tối đa 200 MiB, xóa tệp cũ nhất trước.
// - Ghi hỏng chỉ cảnh báo qua log, không làm hỏng WO.
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { makeRedactor, redactLog } from "./logfilter.mjs";

export const TURN_LOG_STREAM_LIMIT = 2 * 1024 * 1024;
export const TURN_LOG_MAX_DAYS = 30;
export const TURN_LOG_MAX_BYTES = 200 * 1024 * 1024;
const REDACT_MARGIN = 64 * 1024;

function decodePrefixUtf8(buf) {
  return new StringDecoder("utf8").write(buf);
}

function decodeSuffixUtf8(buf) {
  let start = 0;
  while (start < buf.length && (buf[start] & 0xc0) === 0x80) start++;
  return buf.subarray(start).toString("utf8");
}

function clipUtf8Prefix(text, maxBytes) {
  if (maxBytes <= 0) return "";
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return text;
  return new StringDecoder("utf8").write(buf.subarray(0, maxBytes));
}

function clipUtf8Suffix(text, maxBytes) {
  if (maxBytes <= 0) return "";
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return text;
  let start = buf.length - maxBytes;
  while (start < buf.length && (buf[start] & 0xc0) === 0x80) start++;
  return buf.subarray(start).toString("utf8");
}

export class HeadTailCapture {
  #limit;
  #half;
  #tailCap;
  #headChunks = [];
  #headLen = 0;
  #tailBuf = null;
  #tailLen = 0;
  #total = 0;
  #truncated = false;

  constructor(limit = TURN_LOG_STREAM_LIMIT) {
    if (!Number.isInteger(limit) || limit < 128) throw new Error("TURN_LOG_LIMIT");
    this.#limit = limit;
    this.#half = Math.floor(limit / 2);
    // Phần bỏ sát mép chỉ biết lúc format (theo redact) và không quá nửa trần, nên đuôi giữ sẵn đủ cho mức đó.
    this.#tailCap = this.#half * 2;
  }

  get totalBytes() { return this.#total; }
  get truncated() { return this.#truncated; }
  get limit() { return this.#limit; }

  #appendTail(chunk) {
    const cap = this.#tailCap;
    const incoming = chunk.length > cap ? chunk.subarray(chunk.length - cap) : chunk;
    const start = Math.max(0, this.#tailLen + incoming.length - cap);
    if (start > 0) {
      this.#tailBuf.copyWithin(0, start, this.#tailLen);
      this.#tailLen -= start;
    }
    this.#tailLen += incoming.copy(this.#tailBuf, this.#tailLen);
  }

  write(data) {
    const chunk = Buffer.isBuffer(data) ? data : Buffer.from(String(data ?? ""), "utf8");
    if (!chunk.length) return;
    this.#total += chunk.length;
    if (!this.#truncated) {
      if (this.#headLen + chunk.length <= this.#limit) {
        this.#headChunks.push(Buffer.from(chunk));
        this.#headLen += chunk.length;
        return;
      }
      this.#truncated = true;
      const room = this.#limit - this.#headLen;
      if (room > 0) {
        this.#headChunks.push(Buffer.from(chunk.subarray(0, room)));
        this.#headLen += room;
      }
      const headAll = Buffer.concat(this.#headChunks, this.#headLen);
      this.#headChunks = [headAll];
      this.#tailBuf = Buffer.allocUnsafe(this.#tailCap);
      const fromHead = headAll.subarray(Math.max(0, headAll.length - this.#tailCap));
      this.#tailLen = fromHead.copy(this.#tailBuf, 0);
      const overflow = chunk.subarray(room);
      if (overflow.length) this.#appendTail(overflow);
      return;
    }
    this.#appendTail(chunk);
  }

  format(redact = (s) => String(s ?? "")) {
    const headAll = this.#headChunks.length === 1
      ? this.#headChunks[0]
      : Buffer.concat(this.#headChunks, this.#headLen);
    if (!this.#truncated) {
      return {
        text: redactLog(headAll.toString("utf8"), redact),
        truncated: false,
        total_bytes: this.#total,
      };
    }
    const notice = `\n[Đã cắt luồng: tổng ${this.#total} byte, vượt trần ${this.#limit} byte; giữ đầu và cuối]\n`;
    const noticeBytes = Buffer.byteLength(notice, "utf8");
    const avail = Math.max(0, this.#limit - noticeBytes);
    const headBudget = Math.floor(avail / 2);
    const tailBudget = avail - headBudget;

    const margin = Math.min(this.#half, Math.max(REDACT_MARGIN, redact.maxSecretBytes ?? 0));
    const headSlice = headAll.subarray(0, Math.min(headAll.length, headBudget + margin));
    const headRedacted = redactLog(decodePrefixUtf8(headSlice), redact);
    // Bí mật bị mép cắt chia đôi không khớp mẫu lọc. Bỏ phần sát mép SAU khi lọc, vì redact có thể rút ngắn
    // phần đứng trước và kéo đoạn dở đó vào trong ngân sách.
    const headText = clipUtf8Prefix(headRedacted,
      Math.min(headBudget, Buffer.byteLength(headRedacted, "utf8") - margin));

    const tailData = this.#tailBuf.subarray(0, this.#tailLen);
    const tailSlice = tailData.subarray(Math.max(0, tailData.length - (tailBudget + margin)));
    const tailRedacted = redactLog(decodeSuffixUtf8(tailSlice), redact);
    const tailText = clipUtf8Suffix(tailRedacted,
      Math.min(tailBudget, Buffer.byteLength(tailRedacted, "utf8") - margin));

    return {
      text: headText + notice + tailText,
      truncated: true,
      total_bytes: this.#total,
    };
  }
}

export class TurnLogStore {
  constructor({
    dataDir,
    redact = makeRedactor(),
    log = () => {},
    now = () => new Date(),
    streamLimit = TURN_LOG_STREAM_LIMIT,
    maxDays = TURN_LOG_MAX_DAYS,
    maxBytes = TURN_LOG_MAX_BYTES,
    // A29 C22: mã việc -> số ngày giữ theo dự án của nó; không rõ thì dùng maxDays.
    daysOf = () => undefined,
    fsImpl = {},
  }) {
    this.dir = path.join(dataDir, "turn-logs");
    this.redact = redact;
    this.log = log;
    this.now = now;
    this.streamLimit = streamLimit;
    this.maxDays = maxDays;
    this.maxBytes = maxBytes;
    this.daysOf = daysOf;
    this.fs = { writeFileSync, rmSync, ...fsImpl };
    // WO-SEC-1 F8 (L7): dọn cả lúc khởi động. Chưa có thư mục hoặc thư mục lạ thì bỏ qua; lượt ghi sau sẽ cảnh báo.
    try {
      this.#checkDir();
      this.prune();
    } catch {
      // Không để việc dọn nhật ký chặn app khởi động.
    }
  }

  #ensureDir() {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.#checkDir();
  }

  #checkDir() {
    const st = lstatSync(this.dir);
    if (!st.isDirectory() || st.isSymbolicLink()) {
      throw new Error("TURN_LOG_DIR");
    }
  }

  #formatStream(stream) {
    if (stream instanceof HeadTailCapture) return stream.format(this.redact);
    const cap = new HeadTailCapture(this.streamLimit);
    if (stream !== undefined && stream !== null) cap.write(stream);
    return cap.format(this.redact);
  }

  write({
    woId, role, provider, tag = "", startedAt, endedAt,
    exitCode = null, timedOut = false, connectorCall = false,
    stdout = "", stderr = "",
  }) {
    try {
      this.#ensureDir();
      const startedIso = startedAt instanceof Date
        ? startedAt.toISOString()
        : String(startedAt ?? this.now().toISOString());
      const endedIso = endedAt instanceof Date
        ? endedAt.toISOString()
        : String(endedAt ?? this.now().toISOString());
      const outRes = this.#formatStream(stdout);
      const errRes = this.#formatStream(stderr);
      const safe = (v) => String(v ?? "unknown").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 48) || "unknown";
      const stamp = startedIso.replace(/[-:]/g, "").replace(/\./g, "").replace(/[^0-9TZ]/g, "");
      const uniq = safe(tag || randomUUID().slice(0, 8));
      const name = `${stamp}_${safe(woId)}_${safe(role)}_${safe(provider)}_${uniq}.log`;
      const target = path.join(this.dir, name);
      const content = [
        `wo_id: ${safe(woId)}`,
        `role: ${safe(role)}`,
        `provider: ${safe(provider)}`,
        `started_at: ${startedIso}`,
        `ended_at: ${endedIso}`,
        `exit_code: ${exitCode === null || exitCode === undefined ? "null" : exitCode}`,
        `timed_out: ${Boolean(timedOut)}`,
        `connector_call: ${Boolean(connectorCall)}`,
        `stdout_bytes: ${outRes.total_bytes} (truncated: ${outRes.truncated})`,
        `stderr_bytes: ${errRes.total_bytes} (truncated: ${errRes.truncated})`,
        "",
        "=== STDOUT ===",
        outRes.text,
        "",
        "=== STDERR ===",
        errRes.text,
        "",
      ].join("\n");
      const temp = target + "." + randomUUID() + ".tmp";
      try {
        this.fs.writeFileSync(temp, content, { flag: "wx", mode: 0o600 });
        renameSync(temp, target);
      } catch (err) {
        // L6: ghi dở (đĩa đầy) cũng để lại tệp tạm, nên luôn xóa.
        this.#remove(temp);
        throw err;
      }
      try {
        this.prune(target);
      } catch {
        // L8: đã ghi xong; dọn hỏng thì lượt sau dọn lại.
      }
      return target;
    } catch (err) {
      try {
        this.log({
          level: "warn",
          source: "turn-log",
          msg: `Khong ghi duoc nhat ky luot ${String(woId ?? "")}: ${err?.code ?? err?.message ?? "loi"}`,
        });
      } catch {
        // Không để lỗi cảnh báo làm hỏng WO.
      }
      return null;
    }
  }

  // L8: một tệp không xóa được (đang bị khóa) không làm dừng việc dọn các tệp khác.
  #remove(file) {
    try {
      this.fs.rmSync(file, { force: true });
      return true;
    } catch {
      return false;
    }
  }

  prune(keepPath = null) {
    const nowMs = this.now().getTime();
    const days = new Map();
    const cutoffOf = (name) => {
      const id = name.split("_")[1] ?? "";
      if (!days.has(id)) {
        let n;
        try { n = this.daysOf(id); } catch { n = undefined; }
        days.set(id, Number.isSafeInteger(n) && n > 0 ? n : this.maxDays);
      }
      return nowMs - days.get(id) * 86400000;
    };
    const entries = [];
    for (const file of readdirSync(this.dir)) {
      const temp = file.endsWith(".tmp");
      if (!temp && !file.endsWith(".log")) continue;
      const full = path.join(this.dir, file);
      let st;
      try { st = lstatSync(full); } catch { continue; }
      if (!st.isFile() || st.isSymbolicLink()) continue;
      if (temp) {
        if (st.mtimeMs < nowMs - 86400000) this.#remove(full);
        continue;
      }
      if (st.mtimeMs < cutoffOf(file) && full !== keepPath && this.#remove(full)) continue;
      entries.push({ full, name: file, mtimeMs: st.mtimeMs, size: st.size });
    }
    entries.sort((a, b) => a.mtimeMs - b.mtimeMs || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    let total = entries.reduce((sum, item) => sum + item.size, 0);
    for (const item of entries) {
      if (total <= this.maxBytes) break;
      if (item.full === keepPath) continue;
      if (this.#remove(item.full)) total -= item.size;
    }
  }
}
