// Bộ đọc mã (tree-sitter WASM + node:sqlite FTS5) cho WO-MAP-1 (MAP-1a).
// Chạy độc lập: node codemap-index.mjs <thư mục vendor> <tệp DB>
// Chỉ dùng module chuẩn của Node và thư viện vendor tại <thư mục vendor>; không mạng.
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";

export const EXTRACTOR_VERSION = 3;
export const DB_SCHEMA_VERSION = 1;
export const MAX_FILE_BYTES = 512 * 1024;
export const MINIFIED_MIN_BYTES = 5000;
export const MINIFIED_AVG_LINE_BYTES = 300;
export const MAX_FILES = 5000;
export const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
export const MAX_DB_BYTES = 50 * 1024 * 1024;
export const MAX_ITEMS = 20;
export const MAX_NEIGHBORS = 5;
export const MAX_NAME_LEN = 200;
export const MAX_PATH_LEN = 120;
export const MAX_FTS_WITH_GROUP1 = 5;
export const MAX_TEST_ITEMS = 4;
export const MAX_SAME_NAME_PER_FILE = 2;

const MAX_STDIN_BYTES = 128 * 1024 * 1024;
const HEX40_RE = /^[0-9a-f]{40}$/i;
const NON_PRINTABLE_RE = /[\p{C}\u2028\u2029]/u;
const WHITESPACE_RE = /\s/u;
const MULTI_WHITESPACE_RE = /\s{2,}/u;
const EXTERNAL_DIRS = new Set(["vendor", "node_modules", "third_party", "dist", "build", "out"]);
const TEST_DIRS = new Set(["test", "tests", "__tests__", "spec", "fixtures"]);
const TEST_FILE_RE = /(?:^.+[.](?:test|spec)[.].+$|^test_.*\.py$|^.*_test\.py$)/i;
const NON_CODE_FILE_EXTS = new Set([
  "md", "json", "txt", "yml", "yaml", "toml", "xml", "html", "htm", "css", "scss", "less",
  "sql", "sqlite", "db", "sh", "bash", "zsh", "bat", "ps1", "cmd", "exe", "wasm",
  "lock", "log", "env", "ini", "cfg", "conf", "csv", "svg", "png", "jpg", "jpeg", "gif",
  "ico", "pdf", "zip", "tar", "gz", "map",
]);
const DOTTED_SKIP_ROOTS = new Set(["this", "self", "super", "cls"]);
const EXT_TO_LANG = new Map([
  [".js", "javascript"],
  [".mjs", "javascript"],
  [".cjs", "javascript"],
  [".jsx", "javascript"],
  [".ts", "typescript"],
  [".mts", "typescript"],
  [".cts", "typescript"],
  [".tsx", "tsx"],
  [".py", "python"],
]);
const LANG_WASM = {
  javascript: "tree-sitter-javascript.wasm",
  typescript: "tree-sitter-typescript.wasm",
  tsx: "tree-sitter-tsx.wasm",
  python: "tree-sitter-python.wasm",
};
const JS_RESOLVE_EXTS = [".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs", ".jsx"];
const PY_RESOLVE_EXTS = [".py"];
const TS_EXT_SWAPS = {
  ".js": [".ts", ".tsx"],
  ".mjs": [".mts"],
  ".cjs": [".cts"],
  ".jsx": [".tsx"],
};
const JS_FN_EXPR_TYPES = new Set(["arrow_function", "function_expression", "generator_function"]);
const JS_SCOPED_DECL = {
  function_declaration: "function",
  generator_function_declaration: "function",
  method_definition: "method",
};
const JS_SIMPLE_DECL = {
  function_signature: "function",
  method_signature: "method",
  abstract_method_signature: "method",
  interface_declaration: "interface",
  type_alias_declaration: "type",
  enum_declaration: "enum",
};
const VALID_KINDS = new Set(["function", "class", "method", "interface", "type", "enum"]);
const FTS_STOP_WORDS = new Set([
  "the", "and", "or", "an", "to", "of", "in", "on", "at", "by", "is", "be", "as", "it",
  "are", "was", "were", "been", "has", "have", "had", "do", "does", "did", "will", "would",
  "should", "could", "can", "may", "must", "not", "no", "but", "if", "then", "else", "when",
  "where", "what", "which", "who", "how", "why", "this", "that", "these", "those", "with",
  "from", "into", "about", "after", "before", "between", "under", "over", "all", "any",
  "both", "each", "more", "most", "other", "some", "such", "only", "own", "same", "so",
  "than", "too", "very", "just", "for",
  "trong", "của", "cho", "với", "cần", "phải", "được", "không", "các", "một", "những",
  "này", "đó", "khi", "nếu", "thì", "và", "hoặc", "nhưng", "để", "từ", "vào", "ra",
  "theo", "trên", "dưới", "sau", "trước", "như", "về", "tới", "đến", "bị", "bằng",
  "còn", "đã", "đang", "sẽ",
  "js", "mjs", "cjs", "jsx", "ts", "mts", "cts", "tsx", "py",
]);

const SCHEMA_DDL = [
  `CREATE TABLE blob_cache (
    project TEXT NOT NULL,
    oid TEXT NOT NULL,
    lang TEXT NOT NULL,
    extractor_version INTEGER NOT NULL,
    data TEXT NOT NULL,
    last_used_at INTEGER NOT NULL,
    PRIMARY KEY (project, oid, lang, extractor_version)
  )`,
  "CREATE INDEX idx_blob_cache_used ON blob_cache(last_used_at, project, oid)",
  `CREATE TABLE projects (
    project TEXT PRIMARY KEY,
    commit_oid TEXT NOT NULL,
    files_hash TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  "CREATE INDEX idx_projects_updated ON projects(updated_at, project)",
  `CREATE TABLE symbols (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project TEXT NOT NULL,
    path TEXT NOT NULL,
    line INTEGER NOT NULL,
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    name_tokens TEXT NOT NULL,
    path_tokens TEXT NOT NULL
  )`,
  "CREATE INDEX idx_symbols_project ON symbols(project)",
  "CREATE INDEX idx_symbols_project_name ON symbols(project, name)",
  `CREATE VIRTUAL TABLE symbols_fts USING fts5(
    name_tokens,
    path_tokens,
    content='symbols',
    content_rowid='id',
    tokenize='unicode61'
  )`,
  `CREATE TRIGGER symbols_ai AFTER INSERT ON symbols BEGIN
    INSERT INTO symbols_fts(rowid, name_tokens, path_tokens)
      VALUES (new.id, new.name_tokens, new.path_tokens);
  END`,
  `CREATE TRIGGER symbols_ad AFTER DELETE ON symbols BEGIN
    INSERT INTO symbols_fts(symbols_fts, rowid, name_tokens, path_tokens)
      VALUES ('delete', old.id, old.name_tokens, old.path_tokens);
  END`,
  `CREATE TRIGGER symbols_au AFTER UPDATE ON symbols BEGIN
    INSERT INTO symbols_fts(symbols_fts, rowid, name_tokens, path_tokens)
      VALUES ('delete', old.id, old.name_tokens, old.path_tokens);
    INSERT INTO symbols_fts(rowid, name_tokens, path_tokens)
      VALUES (new.id, new.name_tokens, new.path_tokens);
  END`,
  `CREATE TABLE calls (
    project TEXT NOT NULL,
    path TEXT NOT NULL,
    caller TEXT,
    callee TEXT NOT NULL,
    line INTEGER NOT NULL
  )`,
  "CREATE INDEX idx_calls_project ON calls(project)",
  `CREATE TABLE imports (
    project TEXT NOT NULL,
    from_path TEXT NOT NULL,
    to_path TEXT NOT NULL,
    PRIMARY KEY (project, from_path, to_path)
  )`,
];

const normalizeSql = (sql) => String(sql ?? "").replace(/\s+/g, " ").trim();
const EXPECTED_TABLE_SQL = new Map(SCHEMA_DDL.flatMap((stmt) => {
  const m = /^CREATE (?:VIRTUAL )?TABLE (\w+)/.exec(stmt);
  return m ? [[m[1], normalizeSql(stmt)]] : [];
}));
const REQUIRED_TABLES = ["blob_cache", "projects", "symbols", "symbols_fts", "calls", "imports"];
const DEFAULT_VENDOR_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)), "..", "vendor", "ts",
);
const runtimeCache = new Map();

class CodemapError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function cmpStr(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function isPrintableText(value, maxLen = MAX_NAME_LEN) {
  if (typeof value !== "string" || value.length === 0 || value.length > maxLen) return false;
  if (NON_PRINTABLE_RE.test(value)) return false;
  return value.trim().length > 0;
}

export function isValidSymbolName(value) {
  return isPrintableText(value, MAX_NAME_LEN) && !WHITESPACE_RE.test(value);
}

export function isValidFilePath(value) {
  return isPrintableText(value, MAX_PATH_LEN) && !MULTI_WHITESPACE_RE.test(value);
}

export function languageForPath(filePath) {
  if (typeof filePath !== "string" || !filePath) return null;
  const ext = path.posix.extname(filePath).toLowerCase();
  return EXT_TO_LANG.get(ext) ?? null;
}

export function splitIdentifiers(text) {
  if (typeof text !== "string" || !text) return [];
  const expanded = text
    .replace(/([\p{Ll}\p{N}])([\p{Lu}])/gu, "$1 $2")
    .replace(/([\p{Lu}]+)([\p{Lu}][\p{Ll}])/gu, "$1 $2")
    .replace(/[_\-./\\:#$]+/g, " ");
  const matches = expanded.match(/[\p{L}\p{N}]+/gu) ?? [];
  const out = [];
  const seen = new Set();
  for (const part of matches) {
    const lower = part.toLowerCase();
    if (lower && !seen.has(lower)) {
      seen.add(lower);
      out.push(lower);
    }
  }
  return out;
}

function buildNameTokens(name) {
  const parts = splitIdentifiers(name);
  const whole = name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  const set = new Set(parts);
  if (whole) set.add(whole);
  return Array.from(set).join(" ");
}

function buildPathTokens(filePath) {
  const ext = path.posix.extname(filePath);
  const stripped = ext && EXT_TO_LANG.has(ext.toLowerCase())
    ? filePath.slice(0, -ext.length)
    : filePath;
  return splitIdentifiers(stripped).join(" ");
}

export function isMinified(content) {
  const buf = typeof content === "string" ? Buffer.from(content, "utf8") : content;
  if (!(buf instanceof Uint8Array)) return false;
  const bytes = buf.length;
  if (bytes <= MINIFIED_MIN_BYTES) return false;
  let newlines = 0;
  for (let i = 0; i < bytes; i++) {
    if (buf[i] === 0x0a) newlines++;
  }
  const lines = buf[bytes - 1] === 0x0a ? newlines : newlines + 1;
  return bytes > lines * MINIFIED_AVG_LINE_BYTES;
}

export function isExternalPath(filePath) {
  if (typeof filePath !== "string" || !filePath) return false;
  const parts = filePath.split(/[\\/]/);
  for (let i = 0; i < parts.length - 1; i++) {
    if (EXTERNAL_DIRS.has(parts[i].toLowerCase())) return true;
  }
  return false;
}

export function isTestPath(filePath) {
  if (typeof filePath !== "string" || !filePath) return false;
  const parts = filePath.split(/[\\/]/);
  for (let i = 0; i < parts.length - 1; i++) {
    if (TEST_DIRS.has(parts[i].toLowerCase())) return true;
  }
  return TEST_FILE_RE.test(parts[parts.length - 1]);
}

export function parseBatch(buffer, files) {
  if (!(buffer instanceof Uint8Array) || !Array.isArray(files)) {
    throw new CodemapError("CODEMAP_BATCH");
  }
  const buf = Buffer.isBuffer(buffer)
    ? buffer
    : Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const entries = [];
  let offset = 0;

  for (const file of files) {
    if (!file || typeof file !== "object" || typeof file.path !== "string"
        || typeof file.oid !== "string" || !HEX40_RE.test(file.oid)) {
      throw new CodemapError("CODEMAP_BATCH");
    }
    const expectedOid = file.oid.toLowerCase();
    const nl = buf.indexOf(0x0a, offset);
    if (nl === -1) throw new CodemapError("CODEMAP_BATCH");
    const headerLine = buf.subarray(offset, nl).toString("utf8").replace(/\r$/, "");
    offset = nl + 1;

    const miss = /^([0-9a-f]{40}) (?:missing|ambiguous)$/i.exec(headerLine);
    if (miss) {
      if (miss[1].toLowerCase() !== expectedOid) throw new CodemapError("CODEMAP_BATCH");
      entries.push({ path: file.path, oid: expectedOid, type: "missing", size: 0, content: null });
      continue;
    }

    const match = /^([0-9a-f]{40}) (blob|tree|commit|tag) (\d+)$/i.exec(headerLine);
    if (!match || match[1].toLowerCase() !== expectedOid) {
      throw new CodemapError("CODEMAP_BATCH");
    }
    const size = Number(match[3]);
    if (!Number.isSafeInteger(size) || size < 0 || offset + size >= buf.length
        || buf[offset + size] !== 0x0a) {
      throw new CodemapError("CODEMAP_BATCH");
    }
    const content = buf.subarray(offset, offset + size);
    offset += size + 1;
    entries.push({
      path: file.path,
      oid: expectedOid,
      type: match[2].toLowerCase(),
      size,
      content,
    });
  }

  if (offset !== buf.length) throw new CodemapError("CODEMAP_BATCH");
  return entries;
}

async function getRuntime(vendorDir = DEFAULT_VENDOR_DIR) {
  const dir = path.resolve(vendorDir);
  let entry = runtimeCache.get(dir);
  if (!entry) {
    entry = (async () => {
      const jsPath = path.join(dir, "web-tree-sitter.mjs");
      const wasmPath = path.join(dir, "web-tree-sitter.wasm");
      let wasmBytes;
      let mod;
      try {
        wasmBytes = new Uint8Array(readFileSync(wasmPath));
        mod = await import(pathToFileURL(jsPath).href);
      } catch {
        throw new CodemapError("CODEMAP_VENDOR");
      }
      const { Parser, Language } = mod;
      if (!Parser || !Language) throw new CodemapError("CODEMAP_VENDOR");
      try {
        await Parser.init({
          wasmBinary: wasmBytes,
          print: () => {},
          printErr: () => {},
        });
      } catch {
        throw new CodemapError("CODEMAP_VENDOR");
      }
      return { Parser, Language, parser: new Parser(), dir, languages: new Map() };
    })().catch((err) => {
      runtimeCache.delete(dir);
      throw err;
    });
    runtimeCache.set(dir, entry);
  }
  return entry;
}

async function resetParser(vendorDir = DEFAULT_VENDOR_DIR) {
  const entry = runtimeCache.get(path.resolve(vendorDir));
  if (!entry) return;
  try {
    const runtime = await entry;
    const old = runtime.parser;
    runtime.parser = null;
    try { old?.delete?.(); } catch {}
  } catch {}
}

async function getLanguage(runtime, lang) {
  const wasmFile = LANG_WASM[lang];
  if (!wasmFile) throw new CodemapError("CODEMAP_LANG");
  let loaded = runtime.languages.get(lang);
  if (!loaded) {
    loaded = (async () => {
      try {
        const bytes = new Uint8Array(readFileSync(path.join(runtime.dir, wasmFile)));
        return await runtime.Language.load(bytes);
      } catch {
        throw new CodemapError("CODEMAP_VENDOR");
      }
    })().catch((err) => {
      runtime.languages.delete(lang);
      throw err;
    });
    runtime.languages.set(lang, loaded);
  }
  return loaded;
}

function unwrapExpr(node) {
  let cur = node;
  let steps = 0;
  while (cur && steps++ < 100_000) {
    const t = cur.type;
    if (t === "parenthesized_expression" || t === "non_null_expression"
        || t === "as_expression" || t === "satisfies_expression"
        || t === "await_expression") {
      cur = cur.firstNamedChild;
    } else if (t === "type_assertion") {
      cur = cur.lastNamedChild;
    } else {
      break;
    }
  }
  return cur;
}

function unquoteString(node) {
  if (!node || node.type !== "string") return null;
  const text = node.text;
  if (text.length < 2) return null;
  const quote = text[0];
  if ((quote !== '"' && quote !== "'") || text[text.length - 1] !== quote) return null;
  return text.slice(1, -1);
}

function extractPropName(node) {
  if (!node) return null;
  const t = node.type;
  if (t === "identifier" || t === "property_identifier"
      || t === "private_property_identifier" || t === "type_identifier") {
    return node.text;
  }
  if (t === "string") return unquoteString(node);
  return null;
}

function extractJsCallee(fnNode) {
  const cur = unwrapExpr(fnNode);
  if (!cur) return null;
  if (cur.type === "identifier") return cur.text;
  if (cur.type === "member_expression") {
    const prop = cur.childForFieldName("property");
    if (prop && (prop.type === "property_identifier"
        || prop.type === "private_property_identifier" || prop.type === "identifier")) {
      return prop.text;
    }
  }
  return null;
}

function extractPyCallee(fnNode) {
  const cur = unwrapExpr(fnNode);
  if (!cur) return null;
  if (cur.type === "identifier") return cur.text;
  if (cur.type === "attribute") {
    const attr = cur.childForFieldName("attribute");
    if (attr && attr.type === "identifier") return attr.text;
  }
  return null;
}

function isRelativeSpecifier(spec) {
  return typeof spec === "string"
    && (spec === "." || spec === ".." || spec.startsWith("./") || spec.startsWith("../"));
}

function walkTreeExtract(language, tree) {
  const isPython = language === "python";
  const symbols = [];
  const calls = [];
  const imports = [];
  const seenSymbols = new Set();
  const seenCalls = new Set();
  const seenImports = new Set();

  // Dùng ngăn xếp tường minh kết hợp TreeCursor lặp để không tràn ngăn xếp JS khi cây lồng sâu.
  const containerStack = []; // { nodeId, type: "class" | "function", name }
  const fnStack = [];        // { nodeId, name }
  const scopeByNodeId = new Map();

  const addSymbol = (name, kind, line) => {
    if (!VALID_KINDS.has(kind) || !isValidSymbolName(name) || line < 1) return;
    const key = `${line}\0${kind}\0${name}`;
    if (seenSymbols.has(key)) return;
    seenSymbols.add(key);
    symbols.push({ name, kind, line });
  };

  const addCall = (callee, line) => {
    if (!isValidSymbolName(callee) || line < 1) return;
    const rawCaller = fnStack.length ? fnStack[fnStack.length - 1].name : null;
    const caller = rawCaller && isValidSymbolName(rawCaller) ? rawCaller : null;
    const key = `${caller ?? ""}\0${callee}\0${line}`;
    if (seenCalls.has(key)) return;
    seenCalls.add(key);
    calls.push({ caller, callee, line });
  };

  const addImport = (spec) => {
    if (!isRelativeSpecifier(spec) || !isPrintableText(spec, MAX_NAME_LEN)) return;
    if (seenImports.has(spec)) return;
    seenImports.add(spec);
    imports.push(spec);
  };

  const handleJsEnter = (cursor, type) => {
    const scopedKind = JS_SCOPED_DECL[type];
    if (scopedKind) {
      const node = cursor.currentNode;
      const name = extractPropName(node.childForFieldName("name"));
      if (name) {
        addSymbol(name, scopedKind, node.startPosition.row + 1);
        fnStack.push({ nodeId: node.id, name });
        containerStack.push({ nodeId: node.id, type: "function", name });
      }
      return;
    }
    const simpleKind = JS_SIMPLE_DECL[type];
    if (simpleKind) {
      const node = cursor.currentNode;
      const name = extractPropName(node.childForFieldName("name"));
      if (name) addSymbol(name, simpleKind, node.startPosition.row + 1);
      return;
    }
    if (type === "class_declaration" || type === "abstract_class_declaration") {
      const node = cursor.currentNode;
      const name = extractPropName(node.childForFieldName("name"));
      if (name) {
        addSymbol(name, "class", node.startPosition.row + 1);
        containerStack.push({ nodeId: node.id, type: "class", name });
      }
      return;
    }
    if (type === "variable_declarator") {
      const node = cursor.currentNode;
      const nameNode = node.childForFieldName("name");
      if (!nameNode || nameNode.type !== "identifier") return;
      const value = unwrapExpr(node.childForFieldName("value"));
      if (!value) return;
      const name = nameNode.text;
      if (JS_FN_EXPR_TYPES.has(value.type)) {
        addSymbol(name, "function", node.startPosition.row + 1);
        scopeByNodeId.set(value.id, name);
      } else if (value.type === "class") {
        addSymbol(name, "class", node.startPosition.row + 1);
      }
      return;
    }
    if (type === "field_definition" || type === "public_field_definition") {
      const node = cursor.currentNode;
      const propNode = node.childForFieldName("property") ?? node.childForFieldName("name");
      const name = extractPropName(propNode);
      const value = unwrapExpr(node.childForFieldName("value"));
      if (name && value && JS_FN_EXPR_TYPES.has(value.type)) {
        addSymbol(name, "method", node.startPosition.row + 1);
        scopeByNodeId.set(value.id, name);
      }
      return;
    }
    if (type === "assignment_expression") {
      const node = cursor.currentNode;
      const value = unwrapExpr(node.childForFieldName("right"));
      if (!value || !JS_FN_EXPR_TYPES.has(value.type)) return;
      const left = node.childForFieldName("left");
      if (!left) return;
      let name = null;
      if (left.type === "identifier") {
        name = left.text;
      } else if (left.type === "member_expression") {
        const obj = left.childForFieldName("object");
        const prop = left.childForFieldName("property");
        const propName = extractPropName(prop);
        if (propName && !(obj && obj.type === "identifier" && obj.text === "module" && propName === "exports")) {
          name = propName;
        }
      }
      if (name) {
        addSymbol(name, "function", node.startPosition.row + 1);
        scopeByNodeId.set(value.id, name);
      }
      return;
    }
    if (JS_FN_EXPR_TYPES.has(type)) {
      const id = cursor.nodeId;
      let name = scopeByNodeId.get(id) ?? null;
      if (name) {
        scopeByNodeId.delete(id);
      } else if (type !== "arrow_function") {
        const node = cursor.currentNode;
        name = extractPropName(node.childForFieldName("name"));
      }
      if (name) {
        fnStack.push({ nodeId: id, name });
        containerStack.push({ nodeId: id, type: "function", name });
      }
      return;
    }
    if (type === "call_expression") {
      const node = cursor.currentNode;
      const fnNode = node.childForFieldName("function");
      if (!fnNode) return;
      const unwrapped = unwrapExpr(fnNode);
      if (unwrapped && (unwrapped.type === "import"
          || (unwrapped.type === "identifier" && unwrapped.text === "require"))) {
        const args = node.childForFieldName("arguments");
        const firstArg = args ? args.firstNamedChild : null;
        const spec = unquoteString(firstArg);
        if (spec && isRelativeSpecifier(spec)) {
          addImport(spec);
          return;
        }
        if (unwrapped.type === "import") return;
      }
      const callee = extractJsCallee(fnNode);
      if (callee) addCall(callee, node.startPosition.row + 1);
      return;
    }
    if (type === "new_expression") {
      const node = cursor.currentNode;
      const ctor = node.childForFieldName("constructor");
      const callee = extractJsCallee(ctor);
      if (callee) addCall(callee, node.startPosition.row + 1);
      return;
    }
    if (type === "import_statement" || type === "export_statement") {
      const node = cursor.currentNode;
      const spec = unquoteString(node.childForFieldName("source"));
      if (spec) addImport(spec);
    }
  };

  const handlePyEnter = (cursor, type) => {
    if (type === "class_definition") {
      const node = cursor.currentNode;
      const name = extractPropName(node.childForFieldName("name"));
      if (name) {
        addSymbol(name, "class", node.startPosition.row + 1);
        containerStack.push({ nodeId: node.id, type: "class", name });
      }
      return;
    }
    if (type === "function_definition") {
      const node = cursor.currentNode;
      const name = extractPropName(node.childForFieldName("name"));
      if (name) {
        const top = containerStack.length ? containerStack[containerStack.length - 1] : null;
        const kind = top && top.type === "class" ? "method" : "function";
        addSymbol(name, kind, node.startPosition.row + 1);
        fnStack.push({ nodeId: node.id, name });
        containerStack.push({ nodeId: node.id, type: "function", name });
      }
      return;
    }
    if (type === "assignment") {
      const node = cursor.currentNode;
      const left = node.childForFieldName("left");
      const right = unwrapExpr(node.childForFieldName("right"));
      if (left && left.type === "identifier" && right && right.type === "lambda") {
        const top = containerStack.length ? containerStack[containerStack.length - 1] : null;
        const kind = top && top.type === "class" ? "method" : "function";
        const name = left.text;
        addSymbol(name, kind, node.startPosition.row + 1);
        scopeByNodeId.set(right.id, name);
      }
      return;
    }
    if (type === "lambda") {
      const id = cursor.nodeId;
      const name = scopeByNodeId.get(id);
      if (name) {
        scopeByNodeId.delete(id);
        fnStack.push({ nodeId: id, name });
        containerStack.push({ nodeId: id, type: "function", name });
      }
      return;
    }
    if (type === "call") {
      const node = cursor.currentNode;
      const callee = extractPyCallee(node.childForFieldName("function"));
      if (callee) addCall(callee, node.startPosition.row + 1);
      return;
    }
    if (type === "import_from_statement") {
      const node = cursor.currentNode;
      const modNode = node.childForFieldName("module_name");
      if (!modNode || modNode.type !== "relative_import") return;
      let dots = 0;
      let dotted = null;
      for (const ch of modNode.namedChildren) {
        if (ch.type === "import_prefix") dots = ch.text.length;
        else if (ch.type === "dotted_name") dotted = ch.text;
      }
      if (dots < 1) return;
      const prefix = dots === 1 ? "./" : "../".repeat(dots - 1);
      if (dotted) {
        addImport(prefix + dotted.replaceAll(".", "/"));
      } else {
        for (const item of node.childrenForFieldName("name")) {
          const target = item.type === "aliased_import" ? item.childForFieldName("name") : item;
          if (target && (target.type === "dotted_name" || target.type === "identifier")) {
            addImport(prefix + target.text.replaceAll(".", "/"));
          }
        }
      }
    }
  };

  const cursor = tree.walk();
  try {
    let visitedChildren = false;
    while (true) {
      if (!visitedChildren) {
        if (cursor.nodeIsNamed) {
          const type = cursor.nodeType;
          if (isPython) handlePyEnter(cursor, type);
          else handleJsEnter(cursor, type);
        }
        if (cursor.gotoFirstChild()) continue;
      }
      if (fnStack.length > 0 || containerStack.length > 0) {
        const id = cursor.nodeId;
        while (fnStack.length > 0 && fnStack[fnStack.length - 1].nodeId === id) {
          fnStack.pop();
        }
        while (containerStack.length > 0 && containerStack[containerStack.length - 1].nodeId === id) {
          containerStack.pop();
        }
      }
      if (cursor.gotoNextSibling()) {
        visitedChildren = false;
      } else if (cursor.gotoParent()) {
        visitedChildren = true;
      } else {
        break;
      }
    }
  } finally {
    cursor.delete();
  }

  return { symbols, calls, imports };
}

export async function extract(language, source, options = {}) {
  if (!LANG_WASM[language]) throw new CodemapError("CODEMAP_LANG");
  if (typeof source !== "string") throw new CodemapError("CODEMAP_INPUT");
  if (!source) return { symbols: [], calls: [], imports: [] };

  const runtime = await getRuntime(options.vendorDir ?? DEFAULT_VENDOR_DIR);
  const langObj = await getLanguage(runtime, language);
  if (!runtime.parser) runtime.parser = new runtime.Parser();
  let tree = null;
  try {
    runtime.parser.setLanguage(langObj);
    tree = runtime.parser.parse(source);
    if (!tree) return { symbols: [], calls: [], imports: [] };
    return walkTreeExtract(language, tree);
  } catch (err) {
    const old = runtime.parser;
    runtime.parser = null;
    try { old?.delete?.(); } catch {}
    throw err;
  } finally {
    try { tree?.delete?.(); } catch {}
  }
}

export function resolveImport(fromPath, specifier, fileSet, language = "javascript") {
  if (!isValidFilePath(fromPath) || !isPrintableText(specifier, MAX_NAME_LEN)) {
    return null;
  }
  if (!isRelativeSpecifier(specifier)) return null;
  const dir = path.posix.dirname(fromPath);
  const joined = path.posix.normalize(path.posix.join(dir, specifier));
  if (!joined || joined === ".." || joined.startsWith("../") || joined.startsWith("/")) {
    return null;
  }
  const base = joined === "." ? "" : joined;
  const candidates = [];
  if (base) {
    candidates.push(base);
    if (language !== "python") {
      const ext = path.posix.extname(base).toLowerCase();
      const swaps = TS_EXT_SWAPS[ext];
      if (swaps) {
        const stem = base.slice(0, -ext.length);
        for (const alt of swaps) candidates.push(stem + alt);
      }
    }
    const exts = language === "python" ? PY_RESOLVE_EXTS : JS_RESOLVE_EXTS;
    for (const ext of exts) candidates.push(base + ext);
  }
  if (language === "python") {
    candidates.push(base ? base + "/__init__.py" : "__init__.py");
  } else {
    for (const ext of JS_RESOLVE_EXTS) {
      candidates.push(base ? base + "/index" + ext : "index" + ext);
    }
  }
  for (const cand of candidates) {
    if (cand !== fromPath && fileSet.has(cand) && isValidFilePath(cand)) {
      return cand;
    }
  }
  return null;
}

function isExplicitIdentifierShape(ident) {
  if (typeof ident !== "string" || ident.length < 2 || ident.length > MAX_NAME_LEN) return false;
  if (ident.startsWith("#")) return /^#[\p{L}_$][\p{L}\p{N}_$]*$/u.test(ident);
  if (ident.includes("_")) return /\p{L}/u.test(ident);
  if (/^[\p{Ll}$][\p{Ll}\p{N}$]*[\p{Lu}][\p{L}\p{N}$]*$/u.test(ident)) return true;
  if (/^\p{Lu}/u.test(ident) && /\p{Ll}/u.test(ident)) {
    return /[\p{Lu}][\p{Ll}\p{N}]+[\p{Lu}]/u.test(ident)
      || /[\p{Lu}]{2,}[\p{Ll}]/u.test(ident);
  }
  return false;
}

function parseTaskSignals(task) {
  const exactNames = new Set();
  const lowerNames = new Set();
  const pathMentions = new Set();
  const ftsTokens = [];
  const seenFts = new Set();

  if (typeof task !== "string" || !task.trim()) {
    return { exactNames, lowerNames, pathMentions, ftsTokens };
  }

  const addFts = (tok) => {
    if (!tok || tok.length < 2 || tok.length > 64) return;
    if (FTS_STOP_WORDS.has(tok) || seenFts.has(tok)) return;
    seenFts.add(tok);
    ftsTokens.push(tok);
  };

  const addExplicit = (ident) => {
    if (typeof ident !== "string" || ident.length < 2 || ident.length > MAX_NAME_LEN) return;
    exactNames.add(ident);
    lowerNames.add(ident.toLowerCase());
  };

  // Tách các đường dẫn có đuôi tệp hoặc có '/' để khớp chính xác đường dẫn và tránh nhiễu FTS.
  const withoutPaths = task.replace(
    /(?:[A-Za-z0-9_.-]+[\\/])+[A-Za-z0-9_.-]+(?:(?::\d+)*)|[A-Za-z0-9_.-]+\.(?:mjs|cjs|jsx|mts|cts|tsx|js|ts|py)(?::\d+)*/gi,
    (raw) => {
      const cleaned = raw
        .replace(/\.+$/, "")
        .replace(/(?::\d+)+$/, "")
        .replace(/\.+$/, "")
        .replaceAll("\\", "/")
        .replace(/^\.\//, "");
      const lower = cleaned.toLowerCase();
      const base = path.posix.basename(cleaned);
      const ext = path.posix.extname(base).toLowerCase();
      if (cleaned && isPrintableText(cleaned, MAX_NAME_LEN)) {
        pathMentions.add(lower);
      }
      // Chỉ cắt khỏi văn bản khi thực sự là đường dẫn có đuôi tệp (tránh làm mất cặp từ như "read/write").
      if (ext && /\.[a-z0-9]{1,8}$/i.test(ext)) {
        const stem = EXT_TO_LANG.has(ext) ? base.slice(0, -ext.length) : base;
        for (const p of splitIdentifiers(stem)) addFts(p);
        const whole = stem.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
        if (whole) addFts(whole);
        return " ";
      }
      return raw;
    },
  );

  // Từ nằm trong dấu `...` được tính là nêu đích danh (trừ chuỗi nhiều từ có khoảng trắng hoặc tên tệp không phải mã).
  for (const [, rawInner] of withoutPaths.matchAll(/`([^`\r\n]{1,200})`/g)) {
    const inner = rawInner.trim();
    if (!inner) continue;
    const single = /^(#?[\p{L}_$][\p{L}\p{N}_$]*)(?:\s*\([^`]*\))?$/u.exec(inner);
    if (single) {
      addExplicit(single[1]);
      continue;
    }
    const dotted = /^([\p{L}_$][\p{L}\p{N}_$]*(?:\.#?[\p{L}_$][\p{L}\p{N}_$]*)+)(\s*\([^`]*\))?$/u.exec(inner);
    if (dotted) {
      const segs = dotted[1].split(".");
      const hasCall = Boolean(dotted[2]);
      const last = segs[segs.length - 1];
      if (!hasCall && segs.length === 2 && NON_CODE_FILE_EXTS.has(last.toLowerCase())) continue;
      if (!DOTTED_SKIP_ROOTS.has(last.toLowerCase())) addExplicit(last);
      for (let i = 0; i < segs.length - 1; i++) {
        if (isExplicitIdentifierShape(segs[i])) addExplicit(segs[i]);
      }
    }
  }

  // Từ ngoài dấu `...`: chỉ nêu đích danh khi theo ngay sau là '(' hoặc có dạng camelCase, PascalCase nhiều từ, snake_case, #tên.
  for (const match of withoutPaths.matchAll(/(?<![\p{L}\p{N}_$])(#?[\p{L}_$][\p{L}\p{N}_$]*)(\()?/gu)) {
    const ident = match[1];
    if (match[2] || isExplicitIdentifierShape(ident)) {
      addExplicit(ident);
    }
    const parts = splitIdentifiers(ident);
    for (const p of parts) addFts(p);
    const whole = ident.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
    if (parts.length > 1 && whole) addFts(whole);
  }

  return { exactNames, lowerNames, pathMentions, ftsTokens: ftsTokens.slice(0, 24) };
}

function computeInMemoryFts(symbols, ftsTokens) {
  const scores = new Map();
  if (!ftsTokens.length || !symbols.length) return scores;
  const tokenSet = new Set(ftsTokens);
  const docs = symbols.map((sym) => ({
    key: sym.key,
    nameToks: new Set(buildNameTokens(sym.name).split(" ").filter(Boolean)),
    pathToks: new Set(buildPathTokens(sym.path).split(" ").filter(Boolean)),
  }));
  const df = new Map();
  for (const tok of tokenSet) {
    let count = 0;
    for (const d of docs) {
      if (d.nameToks.has(tok) || d.pathToks.has(tok)) count++;
    }
    if (count > 0) df.set(tok, count);
  }
  const n = docs.length;
  for (const d of docs) {
    let score = 0;
    for (const [tok, freq] of df) {
      const idf = Math.log((n - freq + 0.5) / (freq + 0.5) + 1);
      if (d.nameToks.has(tok)) score += 2.0 * idf;
      if (d.pathToks.has(tok)) score += 1.0 * idf;
    }
    if (score > 0) scores.set(d.key, score);
  }
  return scores;
}

// Dựng đồ thị gọi hàm từ dòng thô của DB. Trả null khi không có ký hiệu nào.
export function buildGraph(index) {
  const rawSymbols = Array.isArray(index.symbols) ? index.symbols : [];
  const rawCalls = Array.isArray(index.calls) ? index.calls : [];
  const rawImports = Array.isArray(index.imports) ? index.imports : [];

  const dedup = new Map();
  for (const s of rawSymbols) {
    if (!s || !isValidFilePath(s.path) || !isValidSymbolName(s.name)) continue;
    if (isExternalPath(s.path)) continue;
    if (!VALID_KINDS.has(s.kind) || !Number.isInteger(s.line) || s.line < 1) continue;
    const key = `${s.path}\0${s.line}\0${s.kind}\0${s.name}`;
    if (dedup.has(key)) {
      dedup.get(key).dup = true; // hai khai báo trùng dòng, tên, loại: không thể coi cạnh tới đó là chắc
    } else {
      dedup.set(key, {
        id: s.id ?? null,
        key,
        path: s.path,
        line: s.line,
        kind: s.kind,
        name: s.name,
        isTest: isTestPath(s.path),
      });
    }
  }
  const symbols = Array.from(dedup.values()).sort((a, b) =>
    cmpStr(a.path, b.path) || (a.line - b.line) || cmpStr(a.kind, b.kind) || cmpStr(a.name, b.name));
  if (!symbols.length) return null;

  const byPath = new Map();
  const byName = new Map();
  const nonTestByName = new Map();
  for (let i = 0; i < symbols.length; i++) {
    const sym = symbols[i];
    sym.idx = i;
    if (!byPath.has(sym.path)) byPath.set(sym.path, []);
    byPath.get(sym.path).push(sym);
    if (!byName.has(sym.name)) byName.set(sym.name, []);
    byName.get(sym.name).push(sym);
    if (!sym.isTest) {
      if (!nonTestByName.has(sym.name)) nonTestByName.set(sym.name, []);
      nonTestByName.get(sym.name).push(sym);
    }
  }

  const importsFrom = new Map();
  for (const imp of rawImports) {
    const from = imp?.from ?? imp?.from_path;
    const to = imp?.to ?? imp?.to_path;
    if (!isValidFilePath(from) || !isValidFilePath(to)) continue;
    if (isExternalPath(from) || isExternalPath(to)) continue;
    if (!importsFrom.has(from)) importsFrom.set(from, new Set());
    importsFrom.get(from).add(to);
  }

  const outEdges = new Map();
  const inEdges = new Map();
  // Mỗi cạnh ghi độ chắc: true = chắc, false = chưa chắc. Cạnh đã chắc thì không bị hạ.
  const setEdge = (map, a, b, sure) => {
    if (!map.has(a)) map.set(a, new Map());
    const row = map.get(a);
    row.set(b, (row.get(b) ?? false) || sure);
  };
  const selfEdges = new Map(); // đệ quy trực tiếp: không vào hàng xóm của rank, nhưng lệnh hỏi cần thấy
  const addEdge = (fromIdx, toIdx, sure) => {
    if (fromIdx === toIdx) {
      selfEdges.set(fromIdx, false); // không phân biệt được obj.tên() với tên(): đệ quy luôn ghi là chưa chắc
      return;
    }
    setEdge(outEdges, fromIdx, toIdx, sure);
    setEdge(inEdges, toIdx, fromIdx, sure);
  };

  for (const call of rawCalls) {
    if (!call || !isValidFilePath(call.path) || !isValidSymbolName(call.callee)) {
      continue;
    }
    if (!call.caller || !isValidSymbolName(call.caller)) continue;
    const fileSyms = byPath.get(call.path);
    const calleeCandidates = byName.get(call.callee);
    if (!fileSyms || !calleeCandidates) continue;

    // Chọn hàm chứa khớp gần nhất ở cùng tệp.
    let callers = fileSyms.filter((s) => s.name === call.caller);
    if (!callers.length) continue;
    if (callers.length > 1 && Number.isInteger(call.line)) {
      let best = callers[0];
      for (const c of callers) {
        if (c.line <= call.line && c.line >= best.line) best = c;
      }
      callers = [best];
    }

    // Phân giải lời gọi: cùng tệp -> tệp được import -> cả dự án CHỈ khi có đúng 1 khai báo ngoài tệp test.
    // sure: cùng tệp, hoặc tệp được import mà chỉ có một khai báo. Còn lại là chưa chắc.
    let targets = calleeCandidates.filter((s) => s.path === call.path);
    let sure = targets.length > 0;
    if (!targets.length) {
      const imported = importsFrom.get(call.path);
      if (imported) {
        targets = calleeCandidates.filter((s) => imported.has(s.path));
        sure = targets.length === 1;
      }
    }
    if (!targets.length) {
      const nonTest = nonTestByName.get(call.callee);
      if (nonTest && nonTest.length === 1) targets = nonTest;
      sure = false;
    }
    if (!targets.length) continue;
    if (targets.some((t) => t.dup)) sure = false;

    for (const c of callers) {
      for (const t of targets) addEdge(c.idx, t.idx, sure && !c.dup);
    }
  }

  return { symbols, byPath, byName, importsFrom, outEdges, inEdges, selfEdges };
}

// Tệp DB có sẵn dùng được nguyên trạng (đúng schema bản đồ hoặc rỗng) thì true. Không ghi gì.
export function isUsableCodemapDb(dbPath) {
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const state = validateDb(db);
    return state === "ok" || state === "empty";
  } catch {
    return false;
  } finally {
    try { db?.close(); } catch {}
  }
}

export const QUERY_COMMANDS = Object.freeze(["find", "callers", "callees", "impact"]);
const QUERY_LIMIT = 40;
const QUERY_TARGETS = 20;
const IMPACT_DEPTH = 3;

// Lệnh hỏi đồ thị: find <chữ>, callers|callees|impact <tên | tên@đoạn-đường-dẫn | đường/dẫn/tệp>.
// Mỗi dòng kết quả có `sure`: true = chắc, false = chưa chắc (khớp theo tên, không có import).
export function queryGraph(index, cmd, arg) {
  if (!QUERY_COMMANDS.includes(cmd) || typeof arg !== "string" || !arg.trim()) {
    throw new CodemapError("CODEMAP_QUERY");
  }
  const graph = buildGraph(index ?? {})
    ?? { symbols: [], byName: new Map(), byPath: new Map(), outEdges: new Map(), inEdges: new Map(), selfEdges: new Map() };
  const { symbols, byName, byPath, outEdges, inEdges, selfEdges } = graph;
  const view = (sym, extra = {}) => ({ path: sym.path, line: sym.line, kind: sym.kind, name: sym.name, ...extra });
  const text = arg.trim();

  if (cmd === "find") {
    const lower = text.toLowerCase();
    const scored = [];
    for (const sym of symbols) {
      const name = sym.name.toLowerCase();
      const score = name === lower ? 3 : name.startsWith(lower) ? 2 : name.includes(lower) ? 1
        : sym.path.toLowerCase().includes(lower) ? 0.5 : 0;
      if (score) scored.push({ sym, score });
    }
    scored.sort((a, b) => b.score - a.score || (a.sym.isTest - b.sym.isTest)
      || cmpStr(a.sym.path, b.sym.path) || a.sym.line - b.sym.line);
    return { targets: [], rows: scored.slice(0, QUERY_LIMIT).map(({ sym }) => view(sym)),
      importers: [], tests: [], truncated: scored.length > QUERY_LIMIT };
  }

  // Tên hoặc đường dẫn nguyên vẹn thử trước; không khớp thì tách ở dấu @ cuối: <tên>@<đoạn đường dẫn>.
  const knownFiles = new Set(byPath.keys());
  for (const p of index.files ?? []) if (isValidFilePath(p) && !isExternalPath(p)) knownFiles.add(p);
  for (const imp of index.imports ?? []) {
    for (const p of [imp?.from ?? imp?.from_path, imp?.to ?? imp?.to_path]) {
      if (isValidFilePath(p) && !isExternalPath(p)) knownFiles.add(p);
    }
  }
  const matchFiles = (k) => {
    if (knownFiles.has(k)) return [k]; // khớp chính xác thì không lấy thêm tệp cùng hậu tố
    return [...knownFiles].filter((p) => p.endsWith("/" + k)).sort(cmpStr);
  };
  let key = text;
  let pathPart = "";
  let fileMatches = matchFiles(key);
  let targets = [];
  if (!fileMatches.length) targets = byName.get(key) ?? [];
  let ambiguous = false;
  if (!fileMatches.length && !targets.length) {
    for (let at = text.indexOf("@"); at !== -1; at = text.indexOf("@", at + 1)) {
      if (at === 0) continue;
      const k = text.slice(0, at);
      const partRaw = text.slice(at + 1);
      const part = partRaw.toLowerCase();
      const files = matchFiles(k);
      const byK = files.length ? [] : (byName.get(k) ?? []);
      const exactPart = part ? byK.filter((sym) => sym.path === partRaw) : []; // Linux phân biệt hoa thường
      const named = exactPart.length ? exactPart : byK.filter((sym) => !part || sym.path.toLowerCase().includes(part)); // đường dẫn đủ thì khớp chính xác trước
      if (!files.length && !named.length) continue;
      if (fileMatches.length || targets.length) { ambiguous = true; continue; } // giữ cách tách đầu tiên, báo nhập nhằng
      key = k; pathPart = part; fileMatches = files; targets = named;
    }
  }
  for (const p of fileMatches) targets.push(...(byPath.get(p) ?? []));
  if (!targets.length && !fileMatches.length) return { targets: [], rows: [], importers: [], tests: [], truncated: false };
  const targetsCut = targets.length > QUERY_TARGETS;
  const targetIdx = new Set(targets.map((sym) => sym.idx));

  const rows = [];
  const seen = new Map();
  const push = (idx, extra) => {
    const old = seen.get(idx);
    if (old) { old.sure = old.sure || extra.sure; return; } // nhiều đích: chắc nếu một đích nào chắc
    const row = view(symbols[idx], extra);
    seen.set(idx, row);
    rows.push(row);
  };
  if (cmd === "callers" || cmd === "callees") {
    const edges = cmd === "callers" ? inEdges : outEdges;
    for (const t of targets) {
      for (const [idx, sure] of edges.get(t.idx) ?? []) if (!targetIdx.has(idx)) push(idx, { sure });
      if (selfEdges.has(t.idx)) push(t.idx, { sure: selfEdges.get(t.idx), recursive: true });
    }
  } else {
    // impact: người gọi bắc cầu tới IMPACT_DEPTH tầng. Tầng lấy theo đường ngắn nhất qua mọi cạnh;
    // chắc khi có ít nhất một đường toàn cạnh chắc (tính riêng nên không phụ thuộc thứ tự duyệt).
    const walk = (sureOnly) => {
      const depthOf = new Map();
      let frontier = [...targetIdx];
      for (let depth = 1; depth <= IMPACT_DEPTH && frontier.length; depth++) {
        const next = [];
        for (const idx of frontier) {
          for (const [from, edgeSure] of inEdges.get(idx) ?? []) {
            if (targetIdx.has(from) || depthOf.has(from) || (sureOnly && !edgeSure)) continue;
            depthOf.set(from, depth);
            next.push(from);
          }
        }
        frontier = next;
      }
      return depthOf;
    };
    const all = walk(false);
    const sureSet = walk(true);
    for (const [idx, depth] of all) push(idx, { sure: sureSet.has(idx), depth: sureSet.get(idx) ?? depth });
  }
  rows.sort((a, b) => (a.depth ?? 0) - (b.depth ?? 0) || cmpStr(a.path, b.path) || a.line - b.line);
  const targetPaths = new Set([...targets.map((sym) => sym.path), ...fileMatches]);
  const importedBy = (paths) => [...new Set((index.imports ?? []).filter((imp) => paths.has(imp.to ?? imp.to_path))
    .map((imp) => imp.from ?? imp.from_path))];
  const importers = cmd === "impact" ? importedBy(targetPaths).filter((p) => !targetPaths.has(p)).sort(cmpStr) : [];
  // Test: nằm trong người gọi, import tệp đích, hoặc import tệp chứa hàm bị ảnh hưởng (lời gọi trong callback vô danh không có hàm chứa).
  // Test đi qua tệp tái xuất: lần theo chuỗi import ngược tối đa IMPACT_DEPTH tầng từ tệp đích và tệp bị ảnh hưởng.
  const importClosure = (seed) => {
    const all = new Set(seed);
    let frontier = new Set(seed);
    for (let depth = 0; depth < IMPACT_DEPTH && frontier.size; depth++) {
      const next = new Set();
      for (const p of importedBy(frontier)) if (!all.has(p)) { all.add(p); next.add(p); }
      frontier = next;
    }
    return all;
  };
  const tests = cmd === "impact"
    ? [...importClosure(new Set([...targetPaths, ...rows.map((r) => r.path)]))].filter(isTestPath).sort(cmpStr)
    : [];
  return {
    targets: targets.slice(0, QUERY_TARGETS).map((sym) => view(sym)),
    files: fileMatches.slice(0, QUERY_TARGETS),
    rows: rows.slice(0, QUERY_LIMIT),
    importers: importers.slice(0, QUERY_LIMIT),
    tests: tests.slice(0, QUERY_LIMIT),
    ...(ambiguous ? { ambiguous: true } : {}),
    truncated: targetsCut || rows.length > QUERY_LIMIT || importers.length > QUERY_LIMIT || tests.length > QUERY_LIMIT,
  };
}

export function rank(index, task) {
  if (!index || typeof index !== "object" || typeof task !== "string" || !task.trim()) {
    return [];
  }
  const graph = buildGraph(index);
  if (!graph) return [];
  const { symbols, outEdges, inEdges } = graph;

  const signals = parseTaskSignals(task);
  const ftsMap = index.ftsScores instanceof Map
    ? index.ftsScores
    : computeInMemoryFts(symbols, signals.ftsTokens);

  const getFtsScore = (sym) => {
    if (sym.id != null && ftsMap.has(sym.id)) return Number(ftsMap.get(sym.id)) || 0;
    if (ftsMap.has(sym.key)) return Number(ftsMap.get(sym.key)) || 0;
    return 0;
  };

  const getPathMatch = (symPath) => {
    if (signals.pathMentions.size === 0) return 0;
    const lower = symPath.toLowerCase();
    let best = 0;
    for (const mention of signals.pathMentions) {
      if (lower === mention) return 2;
      if (lower.endsWith("/" + mention)) best = 1;
    }
    return best;
  };

  const symPathMatch = new Uint8Array(symbols.length);
  const symDemotedTest = new Uint8Array(symbols.length);
  for (let i = 0; i < symbols.length; i++) {
    const pm = getPathMatch(symbols[i].path);
    symPathMatch[i] = pm;
    symDemotedTest[i] = symbols[i].isTest && pm === 0 ? 1 : 0;
  }

  // Nhóm ưu tiên: 5 = nhóm 1 (hàm nêu đích danh), 4 = nhóm 2 (hàng xóm nhóm 1),
  // 3 = nhóm 3 (các hàm khác trong tệp được nêu), 2 = nhóm 4 (FTS), 1 = nhóm 5 (hàng xóm nhóm 4).
  const candidates = new Map(); // idx -> { group, score }
  const setCandidate = (idx, group, score) => {
    const prev = candidates.get(idx);
    if (!prev || group > prev.group || (group === prev.group && score > prev.score)) {
      candidates.set(idx, { group, score });
    }
  };

  for (const sym of symbols) {
    const pm = symPathMatch[sym.idx];
    const ftsScore = getFtsScore(sym);
    const nameBonus = signals.exactNames.has(sym.name)
      ? 40
      : (signals.lowerNames.has(sym.name.toLowerCase()) ? 20 : 0);

    if (nameBonus > 0) {
      const pathBonus = pm === 2 ? 200 : (pm === 1 ? 150 : 0);
      setCandidate(sym.idx, 5, pathBonus + nameBonus + Math.min(10, ftsScore));
    } else if (pm > 0) {
      const pathBonus = pm === 2 ? 100 : 50;
      setCandidate(sym.idx, 3, pathBonus + Math.min(40, ftsScore * 4));
    } else if (ftsScore > 0) {
      setCandidate(sym.idx, 2, ftsScore);
    }
  }

  // Không có gì khớp thì trả rỗng, không nhét cho đủ.
  if (candidates.size === 0) return [];

  const sortEntries = (entries) => entries.sort((a, b) => {
    if (b.group !== a.group) return b.group - a.group;
    if (symDemotedTest[a.idx] !== symDemotedTest[b.idx]) {
      return symDemotedTest[a.idx] - symDemotedTest[b.idx];
    }
    const diff = Math.round((b.score - a.score) * 1e6);
    if (diff !== 0) return diff;
    const sa = symbols[a.idx];
    const sb = symbols[b.idx];
    return cmpStr(sa.path, sb.path) || (sa.line - sb.line)
      || cmpStr(sa.kind, sb.kind) || cmpStr(sa.name, sb.name);
  });

  // Nhóm 2: hàng xóm 1 bước của nhóm 1.
  const group1Seeds = sortEntries(
    Array.from(candidates, ([idx, info]) => ({ idx, group: info.group, score: info.score }))
      .filter((e) => e.group === 5),
  ).slice(0, MAX_ITEMS);
  const hasGroup1 = group1Seeds.length > 0;

  if (hasGroup1) {
    const n2Scores = new Map();
    for (const seed of group1Seeds) {
      const bonus = symPathMatch[seed.idx] > 0 ? 20 : 10;
      const neighbors = new Set([
        ...(outEdges.get(seed.idx)?.keys() ?? []),
        ...(inEdges.get(seed.idx)?.keys() ?? []),
      ]);
      for (const nIdx of neighbors) {
        if (candidates.get(nIdx)?.group === 5) continue;
        n2Scores.set(nIdx, (n2Scores.get(nIdx) ?? 0) + bonus);
      }
    }
    for (const [nIdx, baseScore] of n2Scores) {
      const pathBonus = symPathMatch[nIdx] === 2 ? 15 : (symPathMatch[nIdx] === 1 ? 10 : 0);
      setCandidate(nIdx, 4, baseScore + pathBonus + Math.min(5, getFtsScore(symbols[nIdx])));
    }
  }

  // Nhóm 5: hàng xóm 1 bước của nhóm 4.
  const group4Seeds = sortEntries(
    Array.from(candidates, ([idx, info]) => ({ idx, group: info.group, score: info.score }))
      .filter((e) => e.group === 2),
  ).slice(0, MAX_ITEMS);

  if (group4Seeds.length > 0) {
    const n5Scores = new Map();
    for (const seed of group4Seeds) {
      const neighbors = new Set([
        ...(outEdges.get(seed.idx)?.keys() ?? []),
        ...(inEdges.get(seed.idx)?.keys() ?? []),
      ]);
      for (const nIdx of neighbors) {
        if (candidates.has(nIdx)) continue;
        n5Scores.set(nIdx, (n5Scores.get(nIdx) ?? 0) + 10);
      }
    }
    for (const [nIdx, score] of n5Scores) {
      setCandidate(nIdx, 1, score);
    }
  }

  const allRanked = sortEntries(
    Array.from(candidates, ([idx, info]) => ({ idx, group: info.group, score: info.score })),
  );

  const selected = [];
  const sameFileNameCount = new Map();
  let testCount = 0;
  let ftsGroupCount = 0;

  for (const entry of allRanked) {
    if (selected.length >= MAX_ITEMS) break;
    const sym = symbols[entry.idx];

    const dupKey = `${sym.path}\0${sym.name}`;
    const dupCount = sameFileNameCount.get(dupKey) ?? 0;
    if (dupCount >= MAX_SAME_NAME_PER_FILE) continue;

    if (hasGroup1 && entry.group <= 2 && ftsGroupCount >= MAX_FTS_WITH_GROUP1) continue;

    const countAsTest = symDemotedTest[entry.idx] === 1;
    if (countAsTest && testCount >= MAX_TEST_ITEMS) continue;

    selected.push(entry);
    sameFileNameCount.set(dupKey, dupCount + 1);
    if (entry.group <= 2) ftsGroupCount++;
    if (countAsTest) testCount++;
  }

  // Cạnh chưa chắc thêm dấu "?" sau tên. Tên có cả cạnh chắc lẫn chưa chắc thì hiện cả hai.
  // Sắp xếp và cắt trần theo tên thuần để dấu ? không đổi tập tên được giữ.
  const formatNames = (edgeMap) => {
    if (!edgeMap || edgeMap.size === 0) return [];
    const names = new Map();
    for (const [idx, sure] of edgeMap) {
      const name = symbols[idx].name;
      if (!isValidSymbolName(name)) continue;
      const flags = names.get(name) ?? { sure: false, unsure: false };
      if (sure) flags.sure = true; else flags.unsure = true;
      names.set(name, flags);
    }
    const out = [];
    for (const name of Array.from(names.keys()).sort(cmpStr)) {
      const flags = names.get(name);
      for (const entry of [...(flags.sure ? [name] : []), ...(flags.unsure ? [name + "?"] : [])]) {
        if (out.length < MAX_NEIGHBORS) out.push(entry);
      }
      if (out.length >= MAX_NEIGHBORS) break;
    }
    return out;
  };

  return selected.map(({ idx }) => {
    const sym = symbols[idx];
    return {
      path: sym.path,
      line: sym.line,
      kind: sym.kind,
      name: sym.name,
      calls: formatNames(outEdges.get(idx)),
      called_by: formatNames(inEdges.get(idx)),
    };
  });
}

function removeDbFiles(dbPath) {
  if (!dbPath || dbPath === ":memory:") return;
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    rmSync(dbPath + suffix, { force: true });
  }
}

function withTx(db, fn) {
  db.exec("BEGIN IMMEDIATE");
  try {
    fn();
    db.exec("COMMIT");
  } catch (err) {
    try { db.exec("ROLLBACK"); } catch {}
    throw err;
  }
}

function initSchema(db) {
  withTx(db, () => {
    for (const stmt of SCHEMA_DDL) db.exec(stmt);
    db.exec(`PRAGMA user_version = ${DB_SCHEMA_VERSION}`);
  });
}

function validateDb(db) {
  const qc = db.prepare("PRAGMA quick_check(1)").get();
  if (!qc || Object.values(qc)[0] !== "ok") return "recreate";

  const uv = db.prepare("PRAGMA user_version").get();
  const version = uv ? Number(Object.values(uv)[0]) : -1;
  if (version === 0) {
    const cnt = db.prepare(
      "SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
    ).get();
    return cnt && Number(cnt.n) === 0 ? "empty" : "recreate";
  }
  if (version !== DB_SCHEMA_VERSION) return "recreate";

  // Mỗi bảng phải có đúng câu CREATE như bản đồ tạo (ràng buộc, khóa chính, fts5), không chỉ đúng tên và cột.
  const found = new Map(
    db.prepare("SELECT name, sql FROM sqlite_master WHERE type='table'").all().map((r) => [r.name, normalizeSql(r.sql)]),
  );
  for (const name of REQUIRED_TABLES) {
    if (!found.has(name) || found.get(name) !== EXPECTED_TABLE_SQL.get(name)) return "recreate";
  }
  db.prepare("SELECT rowid FROM symbols_fts LIMIT 1").all();
  return "ok";
}

function openDatabase(dbPath) {
  if (dbPath !== ":memory:") {
    const dir = path.dirname(path.resolve(dbPath));
    mkdirSync(dir, { recursive: true });
    try {
      if (lstatSync(dbPath).isDirectory()) throw new CodemapError("CODEMAP_DB");
    } catch (err) {
      if (err instanceof CodemapError) throw err;
    }
  }
  const configure = (db) => {
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec("PRAGMA journal_mode = DELETE");
    db.exec("PRAGMA synchronous = NORMAL");
  };

  let db = null;
  try {
    db = new DatabaseSync(dbPath);
    configure(db);
    const state = validateDb(db);
    if (state === "empty") {
      initSchema(db);
      return db;
    }
    if (state === "ok") return db;
  } catch {
    // DB hỏng hoặc không đọc được: xóa và tạo lại ở bước dưới.
  }
  if (db) {
    try { db.close(); } catch {}
    db = null;
  }
  try {
    removeDbFiles(dbPath);
    db = new DatabaseSync(dbPath);
    configure(db);
    initSchema(db);
    return db;
  } catch {
    if (db) {
      try { db.close(); } catch {}
    }
    throw new CodemapError("CODEMAP_DB");
  }
}

function getDbByteSize(db, dbPath) {
  if (dbPath && dbPath !== ":memory:") {
    try {
      return statSync(dbPath).size;
    } catch {}
  }
  const pc = db.prepare("PRAGMA page_count").get();
  const ps = db.prepare("PRAGMA page_size").get();
  return (Number(pc ? Object.values(pc)[0] : 0) || 0) * (Number(ps ? Object.values(ps)[0] : 0) || 0);
}

function enforceDbLimit(db, dbPath, currentProject, maxDbBytes) {
  if (!Number.isFinite(maxDbBytes) || maxDbBytes <= 0) return;
  if (getDbByteSize(db, dbPath) <= maxDbBytes) return;

  const delOtherCache = db.prepare(`
    DELETE FROM blob_cache WHERE rowid IN (
      SELECT rowid FROM blob_cache WHERE project != ?
      ORDER BY last_used_at ASC, project ASC, oid ASC LIMIT ?
    )
  `);
  const delOwnCache = db.prepare(`
    DELETE FROM blob_cache WHERE rowid IN (
      SELECT rowid FROM blob_cache WHERE project = ?
      ORDER BY last_used_at ASC, oid ASC LIMIT ?
    )
  `);
  const countOtherCache = db.prepare("SELECT count(*) AS n FROM blob_cache WHERE project != ?");
  const countOwnCache = db.prepare("SELECT count(*) AS n FROM blob_cache WHERE project = ?");
  const oldestOtherProject = db.prepare(
    "SELECT project FROM projects WHERE project != ? ORDER BY updated_at ASC, project ASC LIMIT 1",
  );

  for (let round = 0; round < 20; round++) {
    if (getDbByteSize(db, dbPath) <= maxDbBytes) break;
    let deleted = false;

    const otherCacheN = Number(countOtherCache.get(currentProject)?.n) || 0;
    if (otherCacheN > 0) {
      const batch = Math.min(otherCacheN, Math.max(64, Math.ceil(otherCacheN / 2)));
      withTx(db, () => delOtherCache.run(currentProject, batch));
      deleted = true;
    } else {
      const oldProj = oldestOtherProject.get(currentProject);
      if (oldProj) {
        withTx(db, () => {
          db.prepare("DELETE FROM symbols WHERE project = ?").run(oldProj.project);
          db.prepare("DELETE FROM calls WHERE project = ?").run(oldProj.project);
          db.prepare("DELETE FROM imports WHERE project = ?").run(oldProj.project);
          db.prepare("DELETE FROM blob_cache WHERE project = ?").run(oldProj.project);
          db.prepare("DELETE FROM projects WHERE project = ?").run(oldProj.project);
        });
        deleted = true;
      } else {
        const ownCacheN = Number(countOwnCache.get(currentProject)?.n) || 0;
        if (ownCacheN > 0) {
          const batch = Math.min(ownCacheN, Math.max(64, Math.ceil(ownCacheN / 2)));
          withTx(db, () => delOwnCache.run(currentProject, batch));
          deleted = true;
        }
      }
    }

    if (!deleted) break;
    db.exec("VACUUM");
  }
}

function nextMonotonicTimestamp(db) {
  const row = db.prepare(`
    SELECT max(ts) AS m FROM (
      SELECT max(updated_at) AS ts FROM projects
      UNION ALL
      SELECT max(last_used_at) AS ts FROM blob_cache
    )
  `).get();
  const prev = Number(row?.m) || 0;
  return Math.max(Date.now(), prev + 1);
}

function validateHeader(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new CodemapError("CODEMAP_INPUT");
  }
  if (raw.v !== 1) throw new CodemapError("CODEMAP_INPUT");
  if (!isPrintableText(raw.project, MAX_NAME_LEN)) throw new CodemapError("CODEMAP_INPUT");
  if (typeof raw.commit !== "string" || !HEX40_RE.test(raw.commit)) {
    throw new CodemapError("CODEMAP_INPUT");
  }
  if (typeof raw.task !== "string") throw new CodemapError("CODEMAP_INPUT");
  if (!Array.isArray(raw.files)) throw new CodemapError("CODEMAP_INPUT");
  return {
    v: 1,
    project: raw.project,
    commit: raw.commit.toLowerCase(),
    task: raw.task,
    files: raw.files,
  };
}

export async function indexFromStdinBuffer(stdinBuffer, options = {}) {
  const started = performance.now();
  const vendorDir = options.vendorDir ?? DEFAULT_VENDOR_DIR;
  const dbPath = options.dbPath;
  const maxDbBytes = options.maxDbBytes ?? MAX_DB_BYTES;
  const maxFiles = options.maxFiles ?? MAX_FILES;
  const maxTotalBytes = options.maxTotalBytes ?? MAX_TOTAL_BYTES;
  const extractFn = typeof options.extract === "function" ? options.extract : extract;

  if (typeof vendorDir !== "string" || !vendorDir || typeof dbPath !== "string" || !dbPath) {
    throw new CodemapError("CODEMAP_ARGS");
  }
  try {
    if (!statSync(vendorDir).isDirectory()) throw new CodemapError("CODEMAP_VENDOR");
  } catch (err) {
    if (err instanceof CodemapError) throw err;
    throw new CodemapError("CODEMAP_VENDOR");
  }

  if (!(stdinBuffer instanceof Uint8Array)) throw new CodemapError("CODEMAP_INPUT");
  const buf = Buffer.isBuffer(stdinBuffer)
    ? stdinBuffer
    : Buffer.from(stdinBuffer.buffer, stdinBuffer.byteOffset, stdinBuffer.byteLength);
  const nl = buf.indexOf(0x0a);
  if (nl === -1) throw new CodemapError("CODEMAP_INPUT");

  let parsedHeader;
  try {
    parsedHeader = JSON.parse(buf.subarray(0, nl).toString("utf8"));
  } catch {
    throw new CodemapError("CODEMAP_INPUT");
  }
  const header = validateHeader(parsedHeader);
  const batchEntries = parseBatch(buf.subarray(nl + 1), header.files);

  const db = openDatabase(dbPath);
  try {
    const now = nextMonotonicTimestamp(db);
    const getCacheStmt = db.prepare(
      "SELECT data FROM blob_cache WHERE project = ? AND oid = ? AND lang = ? AND extractor_version = ?",
    );
    const upsertCacheStmt = db.prepare(`
      INSERT INTO blob_cache (project, oid, lang, extractor_version, data, last_used_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(project, oid, lang, extractor_version)
      DO UPDATE SET data = excluded.data, last_used_at = excluded.last_used_at
    `);
    const touchCacheStmt = db.prepare(`
      UPDATE blob_cache SET last_used_at = ?
      WHERE project = ? AND oid = ? AND lang = ? AND extractor_version = ?
    `);

    const allValidPaths = new Set();
    for (const entry of batchEntries) {
      if (isValidFilePath(entry.path) && !isExternalPath(entry.path)) {
        allValidPaths.add(entry.path);
      }
    }

    const seenPaths = new Set();
    const runBlobCache = new Map();
    const toCacheWrite = [];
    const touchedCacheKeys = [];
    const indexedFiles = [];

    let parsedCount = 0;
    let cachedCount = 0;
    let skippedCount = 0;
    let acceptedFiles = 0;
    let acceptedBytes = 0;

    for (const entry of batchEntries) {
      if (!isValidFilePath(entry.path) || isExternalPath(entry.path)
          || seenPaths.has(entry.path)) {
        skippedCount++;
        continue;
      }
      seenPaths.add(entry.path);

      const lang = languageForPath(entry.path);
      if (!lang || entry.type !== "blob" || !entry.content) {
        skippedCount++;
        continue;
      }
      if (entry.size > MAX_FILE_BYTES || entry.content.includes(0) || isMinified(entry.content)) {
        skippedCount++;
        continue;
      }
      if (acceptedFiles >= maxFiles || acceptedBytes + entry.size > maxTotalBytes) {
        skippedCount++;
        continue;
      }

      const cacheKey = `${entry.oid}\0${lang}`;
      let extracted = runBlobCache.get(cacheKey);
      let fromCache = false;
      if (extracted !== undefined) {
        fromCache = true;
      } else {
        const row = getCacheStmt.get(header.project, entry.oid, lang, EXTRACTOR_VERSION);
        if (row) {
          try {
            const parsed = JSON.parse(row.data);
            if (parsed && Array.isArray(parsed.symbols) && Array.isArray(parsed.calls)
                && Array.isArray(parsed.imports)) {
              extracted = parsed;
              runBlobCache.set(cacheKey, extracted);
              touchedCacheKeys.push([entry.oid, lang]);
              fromCache = true;
            }
          } catch {
            // Dữ liệu cache lỗi sẽ được phân tích lại bên dưới.
          }
        }
      }

      if (fromCache) {
        acceptedFiles++;
        acceptedBytes += entry.size;
        cachedCount++;
        indexedFiles.push({ path: entry.path, oid: entry.oid, lang, extracted });
        continue;
      }

      const source = entry.content.toString("utf8");
      try {
        extracted = await extractFn(lang, source, { vendorDir });
      } catch (err) {
        if (err instanceof CodemapError && err.code === "CODEMAP_VENDOR") throw err;
        await resetParser(vendorDir);
        skippedCount++;
        continue;
      }
      runBlobCache.set(cacheKey, extracted);
      toCacheWrite.push({ oid: entry.oid, lang, data: JSON.stringify(extracted) });
      acceptedFiles++;
      acceptedBytes += entry.size;
      parsedCount++;
      indexedFiles.push({ path: entry.path, oid: entry.oid, lang, extracted });
    }

    // Băm danh sách tệp đã lập chỉ mục kèm EXTRACTOR_VERSION để không bỏ qua khi nâng phiên bản.
    const filesHasher = createHash("sha256");
    filesHasher.update(`v=${EXTRACTOR_VERSION}\n`);
    for (const f of indexedFiles) filesHasher.update(`${f.path}\0${f.oid}\0${f.lang}\n`);
    const filesHash = filesHasher.digest("hex");

    let snap;
    withTx(db, () => {
      // Tính trong giao dịch: tiến trình khác dùng chung DB có thể đã dọn project này sau khi ta bắt đầu.
      const prevProject = db.prepare(
        "SELECT commit_oid, files_hash FROM projects WHERE project = ?",
      ).get(header.project);
      const snapshotUnchanged = Boolean(
        prevProject && prevProject.commit_oid === header.commit && prevProject.files_hash === filesHash,
      );
      for (const item of toCacheWrite) {
        upsertCacheStmt.run(header.project, item.oid, item.lang, EXTRACTOR_VERSION, item.data, now);
      }
      for (const [oid, lang] of touchedCacheKeys) {
        touchCacheStmt.run(now, header.project, oid, lang, EXTRACTOR_VERSION);
      }

      if (!snapshotUnchanged) {
        db.prepare("DELETE FROM symbols WHERE project = ?").run(header.project);
        db.prepare("DELETE FROM calls WHERE project = ?").run(header.project);
        db.prepare("DELETE FROM imports WHERE project = ?").run(header.project);

        const insSym = db.prepare(`
          INSERT INTO symbols (project, path, line, kind, name, name_tokens, path_tokens)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `);
        const insCall = db.prepare(
          "INSERT INTO calls (project, path, caller, callee, line) VALUES (?, ?, ?, ?, ?)",
        );
        const insImp = db.prepare(
          "INSERT OR IGNORE INTO imports (project, from_path, to_path) VALUES (?, ?, ?)",
        );

        for (const f of indexedFiles) {
          const pathTokens = buildPathTokens(f.path);
          for (const sym of f.extracted.symbols) {
            if (!isValidSymbolName(sym.name) || !VALID_KINDS.has(sym.kind)
                || !Number.isInteger(sym.line) || sym.line < 1) {
              continue;
            }
            insSym.run(
              header.project, f.path, sym.line, sym.kind, sym.name,
              buildNameTokens(sym.name), pathTokens,
            );
          }
          for (const call of f.extracted.calls) {
            if (!isValidSymbolName(call.callee)) continue;
            const caller = call.caller && isValidSymbolName(call.caller) ? call.caller : null;
            const line = Number.isInteger(call.line) && call.line >= 1 ? call.line : 1;
            insCall.run(header.project, f.path, caller, call.callee, line);
          }
          for (const spec of f.extracted.imports) {
            const resolved = resolveImport(f.path, spec, allValidPaths, f.lang);
            if (resolved) insImp.run(header.project, f.path, resolved);
          }
        }
      }

      db.prepare(`
        INSERT INTO projects (project, commit_oid, files_hash, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(project) DO UPDATE SET
          commit_oid = excluded.commit_oid,
          files_hash = excluded.files_hash,
          updated_at = excluded.updated_at
      `).run(header.project, header.commit, filesHash, now);
      // Đọc ngay trong giao dịch ghi: tiến trình khác dùng chung DB không dọn được ảnh chụp giữa lúc ghi và lúc đọc.
      const symbols = db.prepare(`
        SELECT id, path, line, kind, name FROM symbols
        WHERE project = ?
        ORDER BY path ASC, line ASC, kind ASC, name ASC
      `).all(header.project);
      const calls = db.prepare(`
        SELECT path, caller, callee, line FROM calls
        WHERE project = ?
        ORDER BY path ASC, line ASC, callee ASC
      `).all(header.project);
      const imports = db.prepare(`
        SELECT from_path AS "from", to_path AS "to" FROM imports
        WHERE project = ?
        ORDER BY from_path ASC, to_path ASC
      `).all(header.project);
      const signals = options.query ? { ftsTokens: [] } : parseTaskSignals(header.task);
      const ftsScores = new Map();
      if (signals.ftsTokens.length > 0) {
        const matchExpr = signals.ftsTokens.map((t) => '"' + t.replaceAll('"', "") + '"').join(" OR ");
        const rows = db.prepare(`
          SELECT s.id, bm25(symbols_fts, 2.0, 1.0) AS score
          FROM symbols_fts
          JOIN symbols AS s ON s.id = symbols_fts.rowid
          WHERE symbols_fts MATCH ? AND s.project = ?
          ORDER BY score ASC, s.path ASC, s.line ASC, s.name ASC
          LIMIT 500
        `).all(matchExpr, header.project);
        for (const r of rows) {
          ftsScores.set(r.id, Math.max(1e-6, -Number(r.score) || 1e-6));
        }
      }
      snap = { symbols, calls, imports, ftsScores };
    });
    const { symbols, calls, imports, ftsScores } = snap;

    const stats = {
      files: header.files.length,
      parsed: parsedCount,
      cached: cachedCount,
      skipped: skippedCount,
      ms: Math.max(0, Math.round(performance.now() - started)),
    };
    if (options.query) {
      const result = queryGraph({ symbols, calls, imports, files: header.files.map((f) => f?.path) }, options.query.cmd, options.query.arg);
      enforceDbLimit(db, dbPath, header.project, maxDbBytes);
      return { v: 1, query: result, stats };
    }
    const items = rank({ symbols, calls, imports, ftsScores }, header.task);
    enforceDbLimit(db, dbPath, header.project, maxDbBytes);

    return {
      v: 1,
      items,
      stats: {
        files: header.files.length,
        parsed: parsedCount,
        cached: cachedCount,
        skipped: skippedCount,
        ms: Math.max(0, Math.round(performance.now() - started)),
      },
    };
  } finally {
    try { db.close(); } catch {}
  }
}

async function readStdin() {
  const chunks = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_STDIN_BYTES) throw new CodemapError("CODEMAP_INPUT");
    chunks.push(buf);
  }
  return Buffer.concat(chunks, total);
}

function isMainModule() {
  if (!process.argv[1]) return false;
  const self = fileURLToPath(import.meta.url);
  const entry = path.resolve(process.argv[1]);
  if (entry === self) return true;
  if (process.platform === "win32" && entry.toLowerCase() === self.toLowerCase()) return true;
  try {
    return realpathSync(entry) === realpathSync(self);
  } catch {
    return false;
  }
}

async function main() {
  if (process.argv.length < 4) throw new CodemapError("CODEMAP_ARGS");
  const vendorDir = process.argv[2];
  const dbPath = process.argv[3];
  const stdinBuffer = await readStdin();
  const output = await indexFromStdinBuffer(stdinBuffer, { vendorDir, dbPath });
  process.stdout.write(JSON.stringify(output) + "\n");
}

if (isMainModule()) {
  main().catch((err) => {
    const code = err instanceof CodemapError ? err.code : "CODEMAP_INTERNAL";
    process.stderr.write(code + "\n");
    process.exitCode = 1;
  });
}
