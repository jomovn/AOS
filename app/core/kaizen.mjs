import { createHash, randomUUID } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import { evidenceBlock } from "./evidence.mjs";
import { PYTHON_BIN } from "./pty.mjs";
import { NAME_RE } from "./wsl.mjs";

export const SCHEMA_VERSION = 2;
export const CONFIDENCES = Object.freeze(["low", "medium", "high"]);
export const VERDICTS = Object.freeze(["helped", "hurt", "no_effect", "confounded"]);
export const SCOPES = Object.freeze(["fact", "procedure"]);
export const FACT_NOTICE = "đúng ở thời điểm ghi, phải kiểm lại trước khi dùng";
export const LESSON_LIMITS = Object.freeze({ cue: 200, title: 200, body: 1000, component: 120, evidence: 200 });
const LESSON_KEYS = Object.freeze(["cue", "title", "body", "component", "evidence", "confidence", "verdict", "scope"]);
const INJECTABLE_VERDICTS = new Set(["helped", "no_effect"]);
const INJECTABLE_CONFIDENCES = new Set(["medium", "high"]);

const SCRIPT = String.raw`
import json
import os
import sqlite3
import stat
import sys

DB = globals().get("KAIZEN_DB", "/home/seat/work/.aos/kaizen.db")
SCHEMA = (
    """
    CREATE TABLE IF NOT EXISTS lessons(
        id TEXT PRIMARY KEY, project TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
        data_class TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('draft','approved','rejected')),
        source_wo TEXT, created_at TEXT NOT NULL, approved_at TEXT,
        cue TEXT NOT NULL DEFAULT '', component TEXT NOT NULL DEFAULT '', evidence TEXT NOT NULL DEFAULT '',
        confidence TEXT NOT NULL DEFAULT 'medium' CHECK(confidence IN ('low','medium','high')),
        verdict TEXT NOT NULL DEFAULT 'no_effect' CHECK(verdict IN ('helped','hurt','no_effect','confounded')),
        scope TEXT NOT NULL DEFAULT 'fact' CHECK(scope IN ('fact','procedure'))
    )
    """,
    """
    CREATE VIRTUAL TABLE IF NOT EXISTS lessons_fts
        USING fts5(cue, title, body, content='lessons', content_rowid='rowid')
    """,
    """
    CREATE TRIGGER IF NOT EXISTS lessons_ai AFTER INSERT ON lessons BEGIN
        INSERT INTO lessons_fts(rowid, cue, title, body) VALUES (new.rowid, new.cue, new.title, new.body);
    END
    """,
    """
    CREATE TRIGGER IF NOT EXISTS lessons_ad AFTER DELETE ON lessons BEGIN
        INSERT INTO lessons_fts(lessons_fts, rowid, cue, title, body)
            VALUES ('delete', old.rowid, old.cue, old.title, old.body);
    END
    """,
    """
    CREATE TRIGGER IF NOT EXISTS lessons_au AFTER UPDATE ON lessons BEGIN
        INSERT INTO lessons_fts(lessons_fts, rowid, cue, title, body)
            VALUES ('delete', old.rowid, old.cue, old.title, old.body);
        INSERT INTO lessons_fts(rowid, cue, title, body) VALUES (new.rowid, new.cue, new.title, new.body);
    END
    """,
)
UPGRADE_1_TO_2 = (
    "ALTER TABLE lessons ADD COLUMN cue TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE lessons ADD COLUMN component TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE lessons ADD COLUMN evidence TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE lessons ADD COLUMN confidence TEXT NOT NULL DEFAULT 'medium' CHECK(confidence IN ('low','medium','high'))",
    "ALTER TABLE lessons ADD COLUMN verdict TEXT NOT NULL DEFAULT 'no_effect' CHECK(verdict IN ('helped','hurt','no_effect','confounded'))",
    "ALTER TABLE lessons ADD COLUMN scope TEXT NOT NULL DEFAULT 'fact' CHECK(scope IN ('fact','procedure'))",
    "DROP TRIGGER IF EXISTS lessons_ai",
    "DROP TRIGGER IF EXISTS lessons_ad",
    "DROP TRIGGER IF EXISTS lessons_au",
    "DROP TABLE IF EXISTS lessons_fts",
) + SCHEMA[1:] + (
    "INSERT INTO lessons_fts(lessons_fts) VALUES('rebuild')",
    "PRAGMA user_version = ${SCHEMA_VERSION}",
)

def lessons_snapshot(conn):
    cols = [row[1] for row in conn.execute("PRAGMA table_info(lessons)").fetchall()]
    if not cols:
        return None
    rows = [tuple(row) for row in conn.execute("SELECT * FROM lessons ORDER BY id, rowid").fetchall()]
    return (cols, rows)

def backup_matches_v1(db, directory, bak_name, dir_fd):
    st = os.lstat(bak_name, dir_fd=dir_fd)
    if not stat.S_ISREG(st.st_mode):
        raise ValueError("backup")
    if st.st_size == 0:
        return False
    bak_path = os.path.join(directory, bak_name)
    bak = None
    try:
        # immutable: a read-only open of a WAL-flagged file would leave -wal and -shm behind.
        bak = sqlite3.connect("file:" + bak_path + "?mode=ro&immutable=1", uri=True, timeout=5)
        if [row[0] for row in bak.execute("PRAGMA quick_check").fetchall()] != ["ok"]:
            return False
        if bak.execute("PRAGMA user_version").fetchone()[0] != 1:
            return False
        bak_snap = lessons_snapshot(bak)
        if bak_snap is None:
            return False
        return bak_snap == lessons_snapshot(db)
    except sqlite3.Error:
        return False
    finally:
        if bak is not None:
            bak.close()

def backup_v1(db, directory, db_name):
    bak_name = db_name + ".v1.bak"
    dir_fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        try:
            st = os.lstat(bak_name, dir_fd=dir_fd)
        except FileNotFoundError:
            st = None
        target_name = bak_name
        if st is not None:
            if not stat.S_ISREG(st.st_mode):
                raise ValueError("backup")
            if backup_matches_v1(db, directory, bak_name, dir_fd):
                return
            target_name = db_name + ".v1-" + os.urandom(8).hex() + ".bak"
        tmp_name = db_name + ".v1." + os.urandom(8).hex() + ".tmp"
        fd = os.open(tmp_name, os.O_CREAT | os.O_EXCL | os.O_RDWR | os.O_NOFOLLOW, 0o600, dir_fd=dir_fd)
        try:
            os.fchmod(fd, 0o600)
        finally:
            os.close(fd)
        tmp_path = os.path.join(directory, tmp_name)
        src = None
        dst = None
        try:
            src = sqlite3.connect("file:" + DB + "?mode=ro", uri=True, timeout=5)
            dst = sqlite3.connect("file:" + tmp_path + "?mode=rw", uri=True, timeout=5)
            src.backup(dst)
            # The copy inherits the WAL flag of its source; keep the backup a standalone file.
            if dst.execute("PRAGMA journal_mode = DELETE").fetchall() != [("delete",)]:
                raise ValueError("backup")
            dst.close()
            dst = None
            src.close()
            src = None
            if not stat.S_ISREG(os.lstat(tmp_name, dir_fd=dir_fd).st_mode):
                raise ValueError("backup")
            try:
                os.link(tmp_name, target_name, src_dir_fd=dir_fd, dst_dir_fd=dir_fd)
            except FileExistsError:
                if target_name == bak_name:
                    if not stat.S_ISREG(os.lstat(bak_name, dir_fd=dir_fd).st_mode):
                        raise ValueError("backup")
                    if not backup_matches_v1(db, directory, bak_name, dir_fd):
                        alt_name = db_name + ".v1-" + os.urandom(8).hex() + ".bak"
                        os.link(tmp_name, alt_name, src_dir_fd=dir_fd, dst_dir_fd=dir_fd)
                else:
                    raise
        finally:
            if dst is not None:
                dst.close()
            if src is not None:
                src.close()
            try:
                os.unlink(tmp_name, dir_fd=dir_fd)
            except FileNotFoundError:
                pass
    finally:
        os.close(dir_fd)

def excluded_wos(value):
    if value is None:
        return []
    if isinstance(value, str):
        return [value] if value else []
    if isinstance(value, list) and all(isinstance(item, str) for item in value):
        seen = []
        for item in value:
            if item and item not in seen:
                seen.append(item)
        return seen
    raise ValueError("excludeWo")

def operate(op, args):
    os.umask(0o077)
    if op not in ("draft", "status", "confound", "search", "list", "exportable"):
        raise ValueError("op")
    if op == "status" and args.get("status") not in ("approved", "rejected"):
        raise ValueError("status")
    if op == "confound":
        if (not isinstance(args.get("project"), str) or not args["project"]
            or not isinstance(args.get("woId"), str) or not args["woId"]):
            raise ValueError("confound")
    if op == "draft":
        cue = args.get("cue", "")
        component = args.get("component", "")
        evidence = args.get("evidence", "")
        confidence = args.get("confidence", "medium")
        verdict = args.get("verdict", "no_effect")
        scope = args.get("scope", "fact")
        if (not all(isinstance(v, str) for v in (args.get("id"), args.get("project"), args.get("title"), args.get("body"), cue, component, evidence))
            or (args.get("woId") is not None and not isinstance(args.get("woId"), str))
            or confidence not in ("low", "medium", "high")
            or verdict not in ("helped", "hurt", "no_effect", "confounded")
            or scope not in ("fact", "procedure")):
            raise ValueError("draft")

    directory = os.path.dirname(DB)
    db_name = os.path.basename(DB)
    if op == "draft":
        try:
            os.mkdir(directory, 0o700)
        except FileExistsError:
            pass
    try:
        if not stat.S_ISDIR(os.lstat(directory).st_mode):
            raise ValueError("directory")
        if not stat.S_ISREG(os.lstat(DB).st_mode):
            raise ValueError("database")
    except FileNotFoundError:
        if op != "draft":
            if op == "confound":
                return {"ok": True, "updated": 0}
            return {"ok": False} if op == "status" else []

    if op == "draft":
        dir_fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            os.fchmod(dir_fd, 0o700)
            flags = os.O_CREAT | os.O_WRONLY | os.O_NOFOLLOW | os.O_NONBLOCK
            fd = os.open(db_name, flags, 0o600, dir_fd=dir_fd)
            try:
                if not stat.S_ISREG(os.fstat(fd).st_mode):
                    raise ValueError("database")
                os.fchmod(fd, 0o600)
            finally:
                os.close(fd)
        finally:
            os.close(dir_fd)

    writable = op in ("draft", "status", "confound")
    mode = "?mode=rw" if writable else "?mode=ro"
    db = sqlite3.connect("file:" + DB + mode, uri=True, timeout=5, isolation_level=None)
    db.row_factory = sqlite3.Row
    try:
        if writable:
            db.execute("BEGIN IMMEDIATE")
            try:
                version = db.execute("PRAGMA user_version").fetchone()[0]
                if version > ${SCHEMA_VERSION}:
                    raise ValueError("schema version")
                if version == 1:
                    backup_v1(db, directory, db_name)
                    for statement in UPGRADE_1_TO_2:
                        db.execute(statement)
                if op == "draft":
                    if version == 0:
                        for statement in SCHEMA:
                            db.execute(statement)
                        db.execute("PRAGMA user_version = ${SCHEMA_VERSION}")
                    if args["woId"] is not None:
                        existing = db.execute(
                            "SELECT id FROM lessons WHERE project = ? AND source_wo = ? LIMIT 1",
                            (args["project"], args["woId"]),
                        ).fetchone()
                        if existing is not None:
                            db.execute("COMMIT")
                            return {"ok": False, "reason": "duplicate"}
                    db.execute("""
                        INSERT INTO lessons(
                            id, project, title, body, data_class, status, source_wo, created_at,
                            cue, component, evidence, confidence, verdict, scope
                        )
                        VALUES (?, ?, ?, ?, 'INTERNAL_SANITIZED', 'draft', ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'),
                            ?, ?, ?, ?, ?, ?)
                    """, (args["id"], args["project"], args["title"], args["body"], args["woId"],
                        cue, component, evidence, confidence, verdict, scope))
                    db.execute("COMMIT")
                    return {"ok": True, "id": args["id"]}
                if op == "confound":
                    if version == 0:
                        db.execute("COMMIT")
                        return {"ok": True, "updated": 0}
                    cursor = db.execute("""
                        UPDATE lessons SET verdict = 'confounded'
                        WHERE project = ? AND source_wo = ? AND verdict != 'confounded'
                    """, (args["project"], args["woId"]))
                    db.execute("COMMIT")
                    return {"ok": True, "updated": cursor.rowcount}
                if version == 0:
                    db.execute("COMMIT")
                    return {"ok": False}
                cursor = db.execute("""
                    UPDATE lessons SET status = ?, approved_at = CASE WHEN ? = 'approved'
                        THEN coalesce(approved_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')) ELSE NULL END
                    WHERE id = ?
                """, (args["status"], args["status"], args["id"]))
                db.execute("COMMIT")
                return {"ok": cursor.rowcount == 1}
            except BaseException:
                if db.in_transaction:
                    db.execute("ROLLBACK")
                raise

        db.execute("BEGIN")
        try:
            version = db.execute("PRAGMA user_version").fetchone()[0]
            if version > ${SCHEMA_VERSION}:
                raise ValueError("schema version")
            if version == 0:
                return []
            exclude_sql = ""
            exclude_params = ()
            if op == "search":
                excludes = excluded_wos(args.get("excludeWo"))
                if excludes:
                    placeholders = ", ".join("?" for _ in excludes)
                    exclude_sql = " AND (l.source_wo IS NULL OR l.source_wo NOT IN (" + placeholders + "))"
                    exclude_params = tuple(excludes)
            if version == 1:
                if op == "exportable":
                    return []
                if op == "search":
                    rows = db.execute("""
                        SELECT l.id, l.title, l.body, l.data_class,
                            '' AS cue, '' AS component, '' AS evidence,
                            'medium' AS confidence, 'no_effect' AS verdict, 'fact' AS scope
                        FROM lessons_fts JOIN lessons AS l ON l.rowid = lessons_fts.rowid
                        WHERE lessons_fts MATCH ? AND l.status = 'approved' AND l.project = ?
                    """ + exclude_sql + """
                        ORDER BY bm25(lessons_fts), l.id LIMIT ?
                    """, (args["match"], args["project"]) + exclude_params + (args["limit"],))
                else:
                    rows = db.execute("""
                        SELECT id, project, title, body, data_class, status, source_wo, created_at, approved_at,
                            '' AS cue, '' AS component, '' AS evidence,
                            'medium' AS confidence, 'no_effect' AS verdict, 'fact' AS scope
                        FROM lessons WHERE project = ? AND (? IS NULL OR status = ?)
                        ORDER BY created_at DESC, id LIMIT 200
                    """, (args["project"], args["status"], args["status"]))
                return [dict(row) for row in rows]
            if op == "search":
                rows = db.execute("""
                    SELECT l.id, l.title, l.body, l.data_class,
                        l.cue, l.component, l.evidence, l.confidence, l.verdict, l.scope
                    FROM lessons_fts JOIN lessons AS l ON l.rowid = lessons_fts.rowid
                    WHERE lessons_fts MATCH ? AND l.status = 'approved' AND l.project = ?
                        AND l.verdict NOT IN ('confounded', 'hurt')
                        AND l.confidence != 'low'
                """ + exclude_sql + """
                    ORDER BY bm25(lessons_fts, 10.0, 2.0, 1.0), l.id LIMIT ?
                """, (args["match"], args["project"]) + exclude_params + (args["limit"],))
            elif op == "exportable":
                rows = db.execute("""
                    SELECT id, project, title, body, data_class, status, source_wo, created_at, approved_at,
                        cue, component, evidence, confidence, verdict, scope
                    FROM lessons WHERE project = ? AND status = 'approved' AND scope = 'procedure'
                    ORDER BY created_at DESC, id LIMIT 200
                """, (args["project"],))
            else:
                rows = db.execute("""
                    SELECT id, project, title, body, data_class, status, source_wo, created_at, approved_at,
                        cue, component, evidence, confidence, verdict, scope
                    FROM lessons WHERE project = ? AND (? IS NULL OR status = ?)
                    ORDER BY created_at DESC, id LIMIT 200
                """, (args["project"], args["status"], args["status"]))
            return [dict(row) for row in rows]
        finally:
            if db.in_transaction:
                db.execute("ROLLBACK")
    finally:
        db.close()

try:
    print(json.dumps(operate(sys.argv[1], json.loads(sys.argv[2]))))
except (OSError, sqlite3.Error, ValueError):
    print(json.dumps({"error": "KAIZEN_DB"}))
`;

async function execute(run, distro, op, args) {
  if (typeof distro !== "string" || !NAME_RE.test(distro)) {
    throw new Error("KAIZEN_DISTRO");
  }
  const result = await run(["-d", distro, "-u", "seat", "--cd", "/", "-e",
    PYTHON_BIN, "-I", "-S", "-c", SCRIPT, op, JSON.stringify(args)], { timeoutMs: 10_000 });
  if (result.code !== 0) throw new Error("KAIZEN_RUN");
  let value;
  try {
    value = JSON.parse(result.out);
  } catch {
    throw new Error("KAIZEN_RUN");
  }
  if (value?.error) throw new Error("KAIZEN_DB");
  return value;
}

const SECRET = /-----BEGIN [A-Z ]*PRIVATE KEY-----|(?<![0-9A-Za-z])(?:sk-|ghp_|github_pat_|xox[baprs]-)[0-9A-Za-z_-]+|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|eyJ[0-9A-Za-z_-]*\.[0-9A-Za-z_-]+\.[0-9A-Za-z_-]+/;
const ASSIGNMENT = /(?<![0-9A-Za-z])(?:password|passwd|secret|api[_-]?key|token)["']?\s*[:=]\s*\S/i;
const CAMEL_ASSIGNMENT = /(?<=[0-9A-Za-z])(?:Password|Passwd|Secret|ApiKey|APIKey|Token)["']?\s*[:=]\s*\S/;

function containsSecret(text) {
  if (SECRET.test(text) || ASSIGNMENT.test(text) || CAMEL_ASSIGNMENT.test(text)) return true;
  // Hex is a subset of this character set.
  for (const [word] of text.matchAll(/[A-Za-z0-9+/_-]{38,}={0,2}/g)) {
    if (word.length < 40) continue;
    const counts = new Map();
    for (const char of word) counts.set(char, (counts.get(char) ?? 0) + 1);
    let entropy = 0;
    for (const count of counts.values()) {
      const probability = count / word.length;
      entropy -= probability * Math.log2(probability);
    }
    if (entropy >= 4 - Number.EPSILON * 4) return true;
  }
  return false;
}

export function filterLessons(rows) {
  const kept = rows.filter(({ id, title, body, cue, component, evidence, data_class }) =>
    (data_class === "PUBLIC" || data_class === "INTERNAL_SANITIZED")
    && ![id ?? "", title, body, cue ?? "", component ?? "", evidence ?? ""].some(containsSecret));
  return { kept, dropped: rows.length - kept.length };
}

export function isInjectableLesson(row) {
  const verdict = row?.verdict ?? "no_effect";
  const confidence = row?.confidence ?? "medium";
  return INJECTABLE_VERDICTS.has(verdict) && INJECTABLE_CONFIDENCES.has(confidence);
}

// Khuôn chặt, chỉ dùng để nhận bài được lưu.
function isLessonMarkerLine(line) {
  const text = line.trim();
  return text === "NO_ENTRY" || text.startsWith("LESSON:");
}

const CODE_SPAN = /(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/g;
const LINE_LEAD = /^(?:[\s*_`#>+-]|\d+[.)])*/;
const LESSON_LEAD = /^(?:LESSON|NO_ENTRY)[\s*_`]*(?:[:{]|$)/i;

// Khuôn rộng, dùng để bỏ bài. Chỉ nhận dấu bài ở đầu dòng: mất phát hiện của người rà tệ hơn lọt bài nháp.
function isLessonHead(line) {
  // Dấu bài trong cặp ` là trích dẫn mã, không phải đầu khối.
  return LESSON_LEAD.test(line.replace(CODE_SPAN, (span) => ".".repeat(span.length)).replace(LINE_LEAD, ""));
}

// Vị trí đầu của dòng mở khối bài học đầu tiên, hoặc -1.
export function auditorLessonStart(text) {
  // Dấu . không khớp mọi ký tự xuống dòng của JS, nên mỗi kết quả là một dòng.
  for (const { 0: line, index } of text.matchAll(/.+/g)) {
    if (isLessonHead(line)) return index;
  }
  return -1;
}

// Bỏ từ dòng mở khối bài học đến hết câu trả lời, giữ nguyên các dòng đứng trước.
export function stripAuditorLesson(text) {
  const start = auditorLessonStart(text);
  if (start < 0) return text;
  const kept = text.slice(0, start);
  return text.slice(start).trim() === "NO_ENTRY"
    ? kept.replace(/(?:\r\n|[\r\n\u2028\u2029])$/, "")
    : kept + "[\u0110\u00e3 b\u1ecf ph\u1ea7n b\u00e0i h\u1ecdc nh\u00e1p]";
}

function parseLessonPayload(rawJson) {
  let parsed;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, reason: "json" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, reason: "json" };
  }
  const keys = Object.keys(parsed);
  if (keys.some((key) => !LESSON_KEYS.includes(key))) return { ok: false, reason: "unknown_field" };
  if (LESSON_KEYS.some((key) => !Object.hasOwn(parsed, key))) return { ok: false, reason: "missing_field" };
  const lesson = {};
  for (const key of LESSON_KEYS) {
    const value = parsed[key];
    if (typeof value !== "string" || value.includes("\0")) return { ok: false, reason: "type" };
    const trimmed = value.trim();
    if (!trimmed) return { ok: false, reason: "empty" };
    if (Object.hasOwn(LESSON_LIMITS, key) && Array.from(trimmed).length > LESSON_LIMITS[key]) {
      return { ok: false, reason: "too_long" };
    }
    lesson[key] = trimmed;
  }
  if (!CONFIDENCES.includes(lesson.confidence)
      || !VERDICTS.includes(lesson.verdict)
      || !SCOPES.includes(lesson.scope)) {
    return { ok: false, reason: "invalid_value" };
  }
  return { ok: true, lesson };
}

// B2-05: dấu kết thúc bài học chỉ được công nhận khi hợp lệ và đứng ở dòng cuối cùng.
export function isTrailingLessonLine(line) {
  const text = String(line ?? "").trim();
  if (text === "NO_ENTRY") return true;
  if (!text.startsWith("LESSON:")) return false;
  return parseLessonPayload(text.slice("LESSON:".length).trim()).ok;
}

export function parseAuditorLesson(conclusion, verdictLine) {
  const lines = String(conclusion ?? "").split(/\r\n|[\r\n\u2028\u2029]/);
  // Khối bài học chỉ được nằm sau dòng VERDICT, ở cuối câu trả lời.
  if (auditorLessonStart(lines.slice(0, Math.max(0, verdictLine)).join("\n")) >= 0) {
    return { kind: "invalid", reason: "before_verdict" };
  }
  const after = lines.slice(verdictLine + 1);
  const nonEmpty = [];
  for (let i = 0; i < after.length; i++) {
    const text = after[i].trim();
    if (text) nonEmpty.push({ index: i, text });
  }
  const markers = nonEmpty.filter(({ text }) => isLessonMarkerLine(text));
  if (markers.length === 0) return { kind: "invalid", reason: "missing" };
  if (markers.length > 1) return { kind: "invalid", reason: "multiple" };
  if (markers[0] !== nonEmpty.at(-1)) return { kind: "invalid", reason: "position" };
  if (markers[0].text === "NO_ENTRY") return { kind: "none" };
  const payload = parseLessonPayload(markers[0].text.slice("LESSON:".length).trim());
  return payload.ok ? { kind: "lesson", lesson: payload.lesson } : { kind: "invalid", reason: payload.reason };
}

function normalizeExcludeWo(excludeWo) {
  if (excludeWo === undefined || excludeWo === null) return [];
  if (typeof excludeWo === "string") return excludeWo ? [excludeWo] : [];
  if (Array.isArray(excludeWo)) {
    const list = [];
    for (const item of excludeWo) {
      if (typeof item !== "string") throw new Error("KAIZEN_FIELD");
      if (item && !list.includes(item)) list.push(item);
    }
    return list;
  }
  throw new Error("KAIZEN_FIELD");
}

async function search({ run, distro, project, query, limit = 3, excludeWo }) {
  const excludeList = normalizeExcludeWo(excludeWo);
  const words = query.normalize("NFC").matchAll(/[\p{L}\p{N}]{3,}/gu);
  const terms = [];
  for (const [word] of words) {
    if (Array.from(word).length > 64) continue;
    terms.push('"' + word + '"');
    if (terms.length === 12) break;
  }
  const max = Number.isFinite(limit) ? Math.min(3, Math.trunc(limit)) : 0;
  if (!terms.length || max < 1) return { lessons: [], fetched: 0, dropped: 0 };

  const excludeArg = !excludeList.length ? undefined
    : Array.isArray(excludeWo) ? excludeList : excludeList[0];
  const rows = await execute(run, distro, "search", { project, match: terms.join(" OR "), limit: max,
    ...(excludeArg === undefined ? {} : { excludeWo: excludeArg }) });
  const excludeSet = new Set(excludeList);
  const eligible = excludeSet.size
    ? rows.filter((row) => typeof row?.source_wo !== "string" || !excludeSet.has(row.source_wo))
    : rows;
  const { kept: clean } = filterLessons(eligible);
  const kept = clean.filter(isInjectableLesson);
  const dropped = rows.length - kept.length;
  let remaining = 3000;
  const lessons = [];
  for (const row of kept.slice(0, max)) {
    if (remaining === 0) break;
    const title = Array.from(row.title).slice(0, remaining);
    const body = Array.from(row.body).slice(0, Math.min(1000, remaining - title.length));
    remaining -= title.length + body.length;
    lessons.push({
      id: row.id, title: title.join(""), body: body.join(""),
      ...(row.cue === undefined ? {} : { cue: row.cue }),
      ...(row.component === undefined ? {} : { component: row.component }),
      ...(row.evidence === undefined ? {} : { evidence: row.evidence }),
      ...(row.confidence === undefined ? {} : { confidence: row.confidence }),
      ...(row.verdict === undefined ? {} : { verdict: row.verdict }),
      ...(row.scope === undefined ? {} : { scope: row.scope }),
    });
  }
  return { lessons, fetched: rows.length, dropped };
}

export async function searchLessons(options) {
  return (await search(options)).lessons;
}

function lessonText({ id, title, body, scope }) {
  const notice = scope === "fact" ? " [" + FACT_NOTICE + "]" : "";
  const text = ("[" + id + "]" + notice + " " + title + "\n" + body).replaceAll("\0", "");
  return new StringDecoder("utf8").write(Buffer.from(text).subarray(0, 1024));
}

export function lessonsBlock(lessons, newId) {
  return lessons.length ? evidenceBlock("kaizen", lessons.map(lessonText).join("\n\n"), newId) : "";
}

export function makeLessonsProvider({ run, distroOf, log = () => {} }) {
  return async ({ project, task, excludeWo }) => {
    try {
      const distro = await distroOf({ project, task });
      const { lessons, fetched, dropped } = await search({ run, distro, project, query: task, excludeWo });
      // Cùng trần UTF-8 với WoManager để băm đúng chuỗi đưa vào prompt.
      const items = lessons.map(lessonText);
      const injected = items.map((item, index) => ({
        id: Array.from(String(lessons[index].id)).slice(0, 128).join(""),
        sha256: createHash("sha256").update(item).digest("hex"),
      }));
      log({ level: "info", msg: "Kaizen " + JSON.stringify({ fetched, dropped, injected }) });
      return items;
    } catch {
      log({ level: "warn", msg: "Kaizen không đọc được kho bài học" });
      return [];
    }
  };
}

export async function draftLesson({ run, distro, project, woId, title, body,
  cue, component, evidence, confidence, verdict, scope }) {
  if ((confidence !== undefined && !CONFIDENCES.includes(confidence))
      || (verdict !== undefined && !VERDICTS.includes(verdict))
      || (scope !== undefined && !SCOPES.includes(scope))) {
    throw new Error("KAIZEN_FIELD");
  }
  const { dropped } = filterLessons([{ title, body, cue, component, evidence, data_class: "INTERNAL_SANITIZED" }]);
  if (dropped) return { ok: false, reason: "secret" };
  const args = { id: randomUUID(), project, woId: woId ?? null, title, body };
  if (cue !== undefined) args.cue = cue;
  if (component !== undefined) args.component = component;
  if (evidence !== undefined) args.evidence = evidence;
  if (confidence !== undefined) args.confidence = confidence;
  if (verdict !== undefined) args.verdict = verdict;
  if (scope !== undefined) args.scope = scope;
  return execute(run, distro, "draft", args);
}

export async function setLessonStatus({ run, distro, id, status }) {
  if (status !== "approved" && status !== "rejected") throw new Error("KAIZEN_STATUS");
  return execute(run, distro, "status", { id, status });
}

export async function confoundWoLessons({ run, distro, project, woId }) {
  if (typeof project !== "string" || !project || typeof woId !== "string" || !woId) {
    throw new Error("KAIZEN_FIELD");
  }
  return execute(run, distro, "confound", { project, woId });
}

export async function listLessons({ run, distro, project, status = null }) {
  return execute(run, distro, "list", { project, status });
}

// Điều kiện thêm cho A16: chỉ trả bài đã duyệt và thuộc phạm vi quy trình (không trả fact).
export async function exportableLessons({ run, distro, project }) {
  const rows = await execute(run, distro, "exportable", { project });
  const { kept } = filterLessons(rows);
  return kept.filter((row) => row.status === "approved" && row.scope === "procedure");
}
