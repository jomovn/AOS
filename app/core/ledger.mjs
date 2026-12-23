// WP-11: sổ cái quota, bộ đếm chuyển app, nhật ký đã lọc — lưu bằng node:sqlite (REPORT D-02). Mọi truy cập SQLite nằm trong file này.
import { DatabaseSync } from "node:sqlite";
import path from "node:path";

export const LEDGER_FILE = "ledger.sqlite";
export const QUOTA_KINDS = ["manual", "exhausted", "reset"];
const ACCOUNT_ID_RE = /^[a-z0-9][a-z0-9-]{1,31}$/;

export class Ledger {
  constructor(dataDir, { redact = (s) => s, now = () => new Date() } = {}) {
    this.redact = redact; this.now = now;
    this.db = new DatabaseSync(path.join(dataDir, LEDGER_FILE));
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
      CREATE TABLE IF NOT EXISTS quota_events (id INTEGER PRIMARY KEY, at TEXT NOT NULL, profile_id TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL, cooldown_until TEXT, source TEXT NOT NULL, note TEXT);
      CREATE TABLE IF NOT EXISTS app_switches (id INTEGER PRIMARY KEY, at TEXT NOT NULL, from_profile TEXT, to_profile TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS logs (id INTEGER PRIMARY KEY, at TEXT NOT NULL, level TEXT NOT NULL, source TEXT NOT NULL DEFAULT '', msg TEXT NOT NULL);
      INSERT OR IGNORE INTO meta VALUES ('schema_version', '1');
    `);
    const cols = this.db.prepare("PRAGMA table_info(logs)").all();
    if (!cols.some((c) => c.name === "source")) {
      this.db.exec("ALTER TABLE logs ADD COLUMN source TEXT NOT NULL DEFAULT ''");
    }
    const qCols = this.db.prepare("PRAGMA table_info(quota_events)").all();
    if (!qCols.some((c) => c.name === "account_id")) {
      this.db.exec("ALTER TABLE quota_events ADD COLUMN account_id TEXT NOT NULL DEFAULT ''");
    }
  }

  log(level, msg, source = "") {
    const lv = ["info", "warn", "error"].includes(level) ? level : "info";
    const src = typeof source === "string" ? this.redact(source).trim().slice(0, 64) : "";
    this.db.prepare("INSERT INTO logs (at, level, source, msg) VALUES (?, ?, ?, ?)")
      .run(this.now().toISOString(), lv, src, this.redact(msg).slice(0, 2000));
  }

  logs({ level, q, source, limit = 200 } = {}) {
    const where = [], args = [];
    if (level) { where.push("level = ?"); args.push(level); }
    if (source) { where.push("source = ?"); args.push(String(source)); }
    if (q) { where.push("msg LIKE ? ESCAPE '\\'"); args.push(`%${String(q).replace(/[\\%_]/g, (c) => `\\${c}`)}%`); }
    return this.db.prepare(`SELECT at, level, source, msg FROM logs ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY id DESC LIMIT ?`).all(...args, Math.min(Number(limit) || 200, 1000));
  }

  recordQuota({ profile_id, account_id = "", kind, status, cooldown_until = null, source = "manual", note = "" }) {
    const acct = account_id == null ? "" : String(account_id);
    if (acct && !ACCOUNT_ID_RE.test(acct)) throw new Error("LEDGER_ACCOUNT_ID");
    this.db.prepare("INSERT INTO quota_events (at, profile_id, account_id, kind, status, cooldown_until, source, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(this.now().toISOString(), profile_id, acct, kind, status, cooldown_until, source, this.redact(note).slice(0, 500));
  }

  quotaEvents(limit = 50, { accountId } = {}) {
    if (accountId !== undefined && (typeof accountId !== "string" || !ACCOUNT_ID_RE.test(accountId))) {
      throw new Error("LEDGER_ACCOUNT_ID");
    }
    const rows = accountId
      ? this.db.prepare("SELECT at, profile_id, account_id, kind, status, cooldown_until, source, note FROM quota_events WHERE account_id = ? ORDER BY id DESC LIMIT ?").all(accountId, limit)
      : this.db.prepare("SELECT at, profile_id, account_id, kind, status, cooldown_until, source, note FROM quota_events ORDER BY id DESC LIMIT ?").all(limit);
    return rows.map(({ account_id, ...row }) => (account_id ? { ...row, account_id } : row));
  }

  // Bộ đếm chuyển app: mỗi lần mở ghế khác ghế mở trước đó là một lần chuyển.
  recordOpen(profile_id) {
    const last = this.db.prepare("SELECT v FROM meta WHERE k = 'last_opened'").get()?.v ?? null;
    if (last !== profile_id) this.db.prepare("INSERT INTO app_switches (at, from_profile, to_profile) VALUES (?, ?, ?)").run(this.now().toISOString(), last, profile_id);
    this.db.prepare("INSERT OR REPLACE INTO meta VALUES ('last_opened', ?)").run(profile_id);
  }

  switchCounts() {
    const now = this.now().getTime();
    const since = (ms) => new Date(now - ms).toISOString();
    const q = (from) => this.db.prepare("SELECT COUNT(*) AS n FROM app_switches WHERE at >= ? AND from_profile IS NOT NULL").get(from).n;
    const startOfDay = new Date(this.now()); startOfDay.setUTCHours(0, 0, 0, 0);
    return { today: q(startOfDay.toISOString()), last_7_days: q(since(7 * 86400000)), total: q("0000") };
  }

  close() { this.db.close(); }
}
