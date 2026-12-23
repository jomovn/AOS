// V-14: lọc log và transcript trước khi lưu hoặc hiển thị. Không để lọt token, giá trị biến môi trường nhạy cảm, đường dẫn bị cấm.
import { onPolicyChange, privateDrives, privateNames } from "./policy-rules.mjs";
import { stripVTControlCharacters } from "node:util";
import { SECRET_PATTERNS } from "./profiles.mjs";
import { WORKCFG_PATTERN } from "./workcfg.mjs";

const PROJECT_SECRET_FILE = String.raw`[^\s/\\"'<>]*(?:credentials?|secret|password|token)[^\s/\\"'<>]*\.[a-z0-9_-]+`;
const PROJECT_FORBIDDEN_NAME = new RegExp(String.raw`(?:^|[^\p{L}\p{N}_.-])(?:${WORKCFG_PATTERN}|TRUTH_CONTRACT\.json|WORKBENCH_MANIFEST\.json|\.github|\.git|id_(?:rsa|ed25519|ecdsa|dsa)(?:\.pub)?|[^\s/\\"'<>]+\.(?:p12|kdbx|ppk|crt|cer)|${PROJECT_SECRET_FILE})(?=$|[\s/\\"'\x60<>),:;\]}])`, "iu");

export function hasForbiddenProjectName(value) {
  return typeof value !== "string" || PROJECT_FORBIDDEN_NAME.test(value)
    || PROJECT_FORBIDDEN_NAME.test(value.normalize("NFKC").replace(/\p{Cf}/gu, ""));
}

// Giữ mức sàn khớp chuỗi con của V1.3 và nhận thêm PASSPHRASE.
const SENSITIVE_ENV_NAME = /KEY|TOKEN|SECRET|PASSW|PWD|CREDENTIAL|AUTH|COOKIE|SESSION|PRIVATE|BASE_URL|CONNECTION_STRING|PASSPHRASE/i;
const SENSITIVE_ENV_SEGMENT = /^(?:PASS|PAT|PIN|PINCODE|PINNUMBER|OTP|TOTP|HOTP)$/;
const SENSITIVE_ENV_PAIR = /(?:^|[_-])(?:BASE[_-]URL|CONNECTION[_-]STRING)(?=$|[_-])/;
// Các cổng và thời gian chờ chung được miễn theo tên chính xác.
const CONFIG_ENV_NAMES = new Set([
  "PORT", "HTTP_PORT", "HTTPS_PORT", "TIMEOUT", "TIMEOUT_MS", "TIMEOUT_SEC",
]);
// Các tên cấu hình nhạy cảm chỉ được miễn thêm khi giá trị toàn chữ số.
const NUMERIC_CONFIG_ENV_NAMES = new Set([
  "TOKEN_LIMIT", "SESSION_TIMEOUT", "AUTH_ENABLED",
  "TOKENIZERS_PARALLELISM", "XDG_SESSION_ID", "KEYTIMEOUT",
  "MAX_THINKING_TOKENS", "CLAUDE_CODE_MAX_OUTPUT_TOKENS", "MAX_MCP_OUTPUT_TOKENS",
]);
// Đường dẫn bị cấm (CLAUDE.md, ADR): ổ H:, .env, kho bí mật, thư mục các dự án khác.
// R2-04: tên thư mục có thể chứa dấu cách; phần đuôi sau tên cấm bị lọc tới hết đường dẫn (thà lọc thừa).
// WO-SEC-1 F7: mọi bước phải tuyến tính theo độ dài (luồng 2 MiB có thể là một đoạn liền). Mẫu bắt đầu bằng [^\s"'<>|]* chỉ thử ở đầu
// đoạn; đường dẫn chứa tên dự án được dò một lượt bằng ba hàm *Start bên dưới, kết quả như mẫu cũ (test giữ mẫu cũ làm chuẩn).
// WO-SEC-1 M1: trong chuỗi JSON, \b \f \n \r \t \u0009 \u000a dạng thoát đứng ngay trước đường dẫn cũng là ranh giới; nếu không, chữ cái của
// dạng thoát bị coi là phần của từ. Chỉ cần thấy dấu \ cuối cùng nên đúng với mọi số dấu \ (JSON lồng JSON).
const JSON_ESCAPE = String.raw`\\(?:[bfnrt]|u000[9aA])`;
const AFTER_ESCAPE = `(?<=${JSON_ESCAPE})`;
const ENDS_WITH_ESCAPE = new RegExp(`${JSON_ESCAPE}$`);
// A29 A2: ổ đĩa và tên thư mục riêng tư do người dùng khai trong Cài đặt (policy-rules.mjs); danh sách trống thì không mẫu nào khớp.
let DRIVE_PRIVATE, WSL_PRIVATE_PATH, WSL_PRIVATE_FIELD, PROJECT_NAME, BEFORE_PATH;
function buildPrivatePatterns() {
  const letters = privateDrives().join("");
  const set = letters ? "[" + letters + letters.toLowerCase() + "]" : "(?!)";
  DRIVE_PRIVATE = new RegExp(String.raw`(?:\b|${AFTER_ESCAPE})${set}:[\\/][^"'<>|\r\n]*`, "g");
  WSL_PRIVATE_PATH = new RegExp(
    String.raw`(^|[^A-Za-z0-9._-]|${AFTER_ESCAPE})\/[mM][nN][tT]\/${set}(?=\/|$|[\s"'<>|),:;\]}])(?:\/[^"'<>|\r\n]*)?`, "g");
  WSL_PRIVATE_FIELD = new RegExp(String.raw`^\/mnt\/${set}(?:\/|$)`, "i");
  const names = privateNames().map((name) => name.replace(/[.\\+*?[^\]$(){}=!<>|:-]/g, "\\$&")).join("|");
  PROJECT_NAME = new RegExp(names ? `(?:${names})\\b` : "(?!)", "iy");
  // N2: \b, \f thật vẫn bị cleanOutput xóa để khóa liền lại; chỉ khi đứng ngay trước đường dẫn thì đổi thành xuống dòng để giữ ranh giới.
  BEFORE_PATH = new RegExp(String.raw`[\b\f](?=[A-Za-z]:[\\/]|\/mnt\/${set})`, "gi");
}
const FORBIDDEN_PATHS = [
  /(?<![^\s"'<>|])[^\s"'<>|]*[\\/]\.env(?:\.[A-Za-z0-9_-]+)?\b/gi,
  /(?<![^\s"'<>|])[^\s"'<>|]*[\\/](?:secrets|\.ssh|\.aws|\.azure|Credentials|Vault|Protect)[\\/][^\s"'<>|]*/gi,
  /(?<![^\s"'<>|])[^\s"'<>|]*\.(?:pem|pfx|key)\b/gi,
];
// WO-SEC-1 N5: che tới hết dòng hoặc tới nháy, như DRIVE_PRIVATE, vì tên thư mục có thể chứa dấu cách. Không dùng cờ i: \R trong D:\R/mnt/h không phải
// dạng thoát của JSON.
const QUOTED_POSIX_PATH = /(["'])(\/[^"'<>|\r\n]*)\1/g;
const LINE_RUN = /[^"'<>|\r\n]+/g;
const WORD_RUN = /[^\s"'<>|]+/g;
buildPrivatePatterns();
onPolicyChange(buildPrivatePatterns);
const projectAt = (run, index) => { PROJECT_NAME.lastIndex = index; return PROJECT_NAME.test(run); };

// Mỗi hàm nhận một đoạn và trả vị trí bắt đầu của đường dẫn bị cấm (-1 nếu không có); từ đó tới hết đoạn bị che.
// `start` là điểm bắt đầu sớm nhất còn hợp lệ; thư mục rỗng (hai dấu phân cách liền) làm đứt đường dẫn.
// Ổ đĩa: C:\...\<tên> hoặc C:/.../<tên>; thư mục có thể chứa dấu cách.
// WO-SEC-1 M5: với C:/, dạng thoát JSON đứng ngay trước cũng là ranh giới. Chỉ xét 6 ký tự (dạng dài nhất, \u0009) nên vẫn tuyến tính.
function driveStart(run) {
  let start = -1;
  for (let i = 0; i < run.length; i++) {
    const c = run[i], prev = run[i - 1];
    if (c !== "\\" && c !== "/") continue;
    if (prev === "\\" || prev === "/") start = -1;
    else if (start < 0 && prev === ":" && /[A-Za-z]/.test(run[i - 2] ?? "")
      && (c === "\\" || !/[A-Za-z0-9._-]/.test(run[i - 3] ?? "")
        || ENDS_WITH_ESCAPE.test(run.slice(Math.max(0, i - 8), i - 2)))) start = i - 2;
    if (start >= 0 && projectAt(run, i + 1)) return start;
  }
  return -1;
}
// Đường dẫn POSIX: /.../<tên>; dấu hai chấm và dấu phẩy làm đứt.
function posixStart(run) {
  let start = -1;
  for (let i = 0; i < run.length; i++) {
    const c = run[i];
    if (c === ":" || c === ",") start = -1;
    else if (c === "/") {
      if (start < 0 || run[i - 1] === "/") start = i;
      if (projectAt(run, i + 1)) return start;
    }
  }
  return -1;
}
// Đường dẫn tương đối: <thư mục>/.../<tên>, bắt đầu ở đầu văn bản hoặc sau dấu trắng, nháy, '(' hay '='.
function relativeStart(run, before) {
  let start = /[<>|]/.test(before) ? -1 : 0;
  for (let i = 0; i < run.length; i++) {
    const c = run[i];
    if (c === ":" || c === ",") start = -1;
    else if (c === "(" || c === "=") { if (start < 0) start = i + 1; }
    else if (c === "/" && start >= 0) {
      if (i === start || run[i - 1] === "/") start = -1;
      else if (projectAt(run, i + 1)) return start;
    }
  }
  return -1;
}
const hidePaths = (text, runs, find) => text.replace(runs, (run, offset, whole) => {
  const start = find(run, offset ? whole[offset - 1] : "");
  return start < 0 ? run : run.slice(0, start) + "[DUONG_DAN_BI_CAM]";
});

// WO-SEC-1 F6: bỏ NUL, mã ANSI và ký tự điều khiển còn lại (trừ tab, xuống dòng) để chúng không chen giữa bí mật. Gọi TRƯỚC redact.
export const cleanOutput = (value) => stripVTControlCharacters(String(value ?? "").replaceAll("\0", ""))
  .replace(/[\x01-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "");

// WO-SEC-1 N3: mã dời con trỏ (\r không kèm \n, ANSI CSI có chữ cuối khác m) thành xuống dòng trước khi lọc; xóa trơn thì chữ đứng trước dính
// liền đường dẫn (ScanningH:\x). Mã màu vẫn xóa trơn để khóa bị chen màu liền lại. Riêng CSI K không tham số (xóa tới cuối dòng) cũng xóa trơn:
// nó không dời con trỏ và `grep --color` chèn nó ngay sau mỗi mã màu.
const CSI_BODY = String.raw`([0-?]*)[ !#$%]*([@-[\]-~])`;
const CSI = new RegExp(String.raw`(?:\x1b\[|\x9b)${CSI_BODY}`, "g");
const staysOnLine = (params, final) => final === "m" || (final === "K" && /^0?$/.test(params));
const replaceCsi = (text) => text.replace(CSI, (match, params, final) => staysOnLine(params, final) ? "" : "\n");
const cleanTerminal = (value) => cleanOutput(replaceCsi(String(value ?? "").replaceAll("\0", ""))
  .replace(/\r(?!\n)/g, "\n")
  .replace(BEFORE_PATH, "\n"));

// WO-SEC-1 G2, K1: đầu ra lưu lại chứa JSON của CLI, trong đó ký tự điều khiển nằm ở dạng thoát (\u001b[31m, \u0000) và chen được vào
// giữa khóa. Bỏ ở mọi dòng TRƯỚC khi lọc; tab và xuống dòng (\u0009, \u000a) giữ nguyên. Lookbehind giữ mẫu tuyến tính.
// N3: mã dời con trỏ thành \n cũng ở dạng thoát, cùng số dấu \, nên không làm hỏng JSON; \u000d ngay trước xuống dòng giữ nguyên.
const ESCAPED_CSI = new RegExp(String.raw`(?<!\\)(\\+)[uU]00(?:1[bB]\[|9[bB])${CSI_BODY}`, "g");
const ESCAPED_CR = /(?<!\\)(\\+)[uU]000[dD](?!\\+(?:n|[uU]000[aA]))/g;
const ESCAPED_CONTROL = /(?<!\\)(\\+)[uU]00(0[0-8bcefBCEF]|1[0-9a-fA-F]|7[fF]|[89][0-9a-fA-F])/g;
// Số dấu \ lẻ: các cặp \\ đứng trước là dấu \ thật, giữ lại. Số chẵn là JSON lồng JSON: bỏ cả.
const keepPairs = (slashes) => slashes.length % 2 === 1 ? slashes.slice(1) : "";
const dropEscapedControls = (text) => text
  .replace(ESCAPED_CSI, (match, slashes, params, final) => staysOnLine(params, final) ? keepPairs(slashes) : slashes + "n")
  .replace(ESCAPED_CR, "$1n")
  // Về ký tự thật để cleanOutput bỏ trọn các chuỗi ANSI còn lại.
  .replace(ESCAPED_CONTROL, (match, slashes, hex) => keepPairs(slashes) + String.fromCharCode(parseInt(hex, 16)));

const PATH_LABEL = "[DUONG_DAN_BI_CAM]";
export function redactForbiddenPaths(text, { pathField = false } = {}) {
  if (pathField && WSL_PRIVATE_FIELD.test(text)) return PATH_LABEL;
  let s = text.replace(QUOTED_POSIX_PATH, (match, quote, pathname) => {
    const filtered = hidePaths(pathname, WORD_RUN, posixStart).replace(WSL_PRIVATE_PATH, "$1" + PATH_LABEL);
    return filtered === pathname ? match : quote + PATH_LABEL + quote;
  });
  s = hidePaths(s.replace(DRIVE_PRIVATE, PATH_LABEL), LINE_RUN, driveStart);
  for (const re of FORBIDDEN_PATHS) s = s.replace(re, PATH_LABEL);
  s = hidePaths(s, WORD_RUN, relativeStart);
  return hidePaths(s, WORD_RUN, posixStart).replace(WSL_PRIVATE_PATH, "$1" + PATH_LABEL);
}

// WO-SEC-1 N1: phần nào JSON.parse đọc được thì lọc trên từng chuỗi ĐÃ GIẢI MÃ, rồi chỉ thay đúng chuỗi bị đổi trong chữ gốc.
const MAX_JSON_DEPTH = 3;
const JSON_LINE = /(?<![^\n])[^\S\n]*[{[][^\n]*/g;
// Xét nhanh ký tự đầu và cuối trước: dòng log kiểu "[INFO] ..." rất nhiều, mà mỗi lần JSON.parse ném lỗi thì tốn.
const JSON_START = /^(?:"|\{\s*"|\[\s*["{[\d\-tfn])/;
const JSON_END = { "\"": "\"", "{": "}", "[": "]" };
function isJson(text) {
  const body = text.trim();
  if (!JSON_START.test(body) || !body.endsWith(JSON_END[body[0]])) return false;
  try { JSON.parse(body); return true; } catch { return false; }
}
// Vị trí ngay sau nháy đóng. Quét tay vì regex trên chuỗi 2 MiB có thể tràn ngăn xếp.
function stringEnd(text, start) {
  let i = start + 1;
  while (i < text.length && text[i] !== "\"") i += text[i] === "\\" ? 2 : 1;
  return i + 1;
}
// N4: khóa và giá trị là hai chuỗi có nháy riêng nên mẫu "tên khóa rồi giá trị" trong SECRET_PATTERNS không bắc qua được; xét tên khóa ở đây.
const SECRET_KEY = /(?:password|passwd|pwd|secret|token|api[_-]?key)\s*$/i;
// A21-c: khóa JSON cho OTP/TOTP/HOTP/PIN/pincode (cả giá trị chuỗi và số 4-8 chữ số) để redactLog che mà vẫn giữ JSON hợp lệ.
const CODE_JSON_KEY_WORD = new RegExp(
  "(?:^|[\\s_-])(?:m(?:[aã]|a\\u0303)\\s+)?(?:[th]?otp|pin(?:[\\s_-]?code|number)?)(?:[\\s_-]?(?:code|num(?:ber)?|val(?:ue)?))?\\s*$",
  "iu",
);
const CODE_JSON_KEY_CAMEL = new RegExp(
  "(?:(?<=[a-z])(?:[TH]otp|Otp|Pin(?:[Cc]ode)?|[TH]?OTP|PIN(?:CODE)?)"
    + "|^(?:[th]?otp|pin(?:code)?|[TH]?OTP|PIN(?:CODE)?))(?:Code|Num(?:ber)?|Val(?:ue)?)?\\s*$",
);
const JSON_NUM_CODE = /\s*:\s*(\d{4,8})(?=\s*[,}\]])/y;
const HAS_FULLWIDTH_ASCII = /[\uFF01-\uFF5E]/;
const FULLWIDTH_ASCII = /[\uFF01-\uFF5E]/g;
const foldFullwidth = (text) => HAS_FULLWIDTH_ASCII.test(text)
  ? text.replace(FULLWIDTH_ASCII, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
  : text;
const hasCodeHint = (text) => /otp|pin/i.test(text);
const isCodeJsonKey = (key) => {
  if (typeof key !== "string" || !key) return false;
  const norm = foldFullwidth(key.normalize("NFC")).trim();
  if (!hasCodeHint(norm)) return false;
  return CODE_JSON_KEY_WORD.test(norm) || CODE_JSON_KEY_CAMEL.test(norm);
};
const isBarePinKey = (key) => /^pin$/i.test(foldFullwidth(String(key ?? "").normalize("NFC")).trim());
const CODE_STD_ALLOW = /^(?:sha-?(?:1|256|384|512)|hmac-?sha\d+|rfc-?\d+|base(?:32|64)|utf-?8|iso-?\d+|v\d+(?:\.\d+)*|oauth\d|2fa|mfa)$/i;
const CODE_WORD_CASE_RE = new RegExp(
  "(?<![\\p{L}\\p{N}])(?:m(?:[aã]|a\\u0303)[ \\t]+)?(?:[th]?otp|pin(?:[\\s_-]?code|number)?)(?:[\\s_-]?(?:code|num(?:ber)?|val(?:ue)?))?(?![\\p{L}\\p{N}])",
  "giu",
);
const CODE_CAMEL_RE = new RegExp(
  [
    String.raw`(?<=[a-z])(?:[TH]otp|Otp|Pin(?:[Cc]ode)?|[TH]?OTP|PIN(?:CODE)?)(?:Code|Num(?:ber)?|Val(?:ue)?)?(?![a-z])`,
    String.raw`(?<![A-Za-z])(?:[th]?otp|pin(?:code)?|[TH]?OTP|PIN(?:CODE)?)(?:Code|Num(?:ber)?|Val(?:ue)?)(?![a-z])`,
  ].join("|"),
  "gu",
);
const CODE_DIRECT_SEP = /^["'*`_)\\\]}]*[ \t]*(?:(?:[:=：]|->)["'*`\\\s]*|(?:is|là|la|[-–—])[ \t]+["'*`\\\[({ \t]*)/iu;
const CODE_QUAL_SEP = /^[^\n:=：]{1,30}?(?:[:=：]["'*`\\\s]*|[ \t]+(?:is|là|la)[ \t]+["'*`\\\[({ \t]*)/iu;
const CODE_SPACE_SEP = /^[ \t]+["'`\\]*/;
const CODE_GROUPED_VAL = /^(\d{3}[ -]\d{3}|\d{4}[ -]\d{4})(?![\d\p{L}_/-])/u;
const CODE_DIGITS_VAL = /^(\d{4,8})(?![\d\p{L}_/-])/u;
const CODE_TOKEN_VAL = /^([^\s"'`\\,;.)|}\]]+)/u;

function isJsonCodeValue(val, barePin) {
  if (typeof val !== "string") return false;
  const trimmed = foldFullwidth(val.normalize("NFC")).trim();
  if (!trimmed || trimmed === "[DA_LOC]" || trimmed === "[DUONG_DAN_BI_CAM]") return false;
  if (/^\d{4,8}$/.test(trimmed) || /^\d{3}[ -]\d{3}$/.test(trimmed) || /^\d{4}[ -]\d{4}$/.test(trimmed)) return true;
  if (barePin) return false;
  if (PLACEHOLDER.test(trimmed) || FILE.test(trimmed) || CODE_STD_ALLOW.test(trimmed)) return false;
  if (/^[A-Z2-7]{16,}={0,6}$/.test(trimmed)) return true;
  return /^(?=.*[A-Za-z])(?=.*\d)[A-Za-z0-9_-]{6,32}$/.test(trimmed) && !/^\d[\d/.,]*[a-z%]{0,2}$/i.test(trimmed);
}

const PIN_UNIT_RE = /^[ \t]+(?:m?ah|k?wh|m?[vw]|m?a|cells?)(?![\p{L}\p{N}])/iu;

function barePinNextOk(rest, valEnd) {
  return !PIN_UNIT_RE.test(rest.slice(valEnd));
}

function matchCodeInRest(rest, { barePin, allowQualified }) {
  const tryNumeric = (sepLen) => {
    const tail = rest.slice(sepLen);
    const gm = CODE_GROUPED_VAL.exec(tail);
    if (gm) {
      const end = sepLen + gm[1].length;
      if (!barePin || barePinNextOk(rest, end)) return [sepLen, end];
      return null;
    }
    const dm = CODE_DIGITS_VAL.exec(tail);
    if (dm) {
      const end = sepLen + dm[1].length;
      if (!barePin || barePinNextOk(rest, end)) return [sepLen, end];
      return null;
    }
    return null;
  };
  const tryAlpha = (sepLen) => {
    if (barePin) return null;
    const tail = rest.slice(sepLen);
    const tm = CODE_TOKEN_VAL.exec(tail);
    if (!tm) return null;
    const candidate = tm[1];
    if (PLACEHOLDER.test(candidate) || FILE.test(candidate) || CODE_STD_ALLOW.test(candidate)) return null;
    if (/^\[(?:DA_LOC|DUONG_DAN_BI_CAM)\]$/.test(candidate)) return null;
    if (/^[A-Z2-7]{16,}={0,6}$/.test(candidate)) return [sepLen, sepLen + candidate.length];
    if (/^(?=.*[A-Za-z])(?=.*\d)[A-Za-z0-9_-]{6,32}$/.test(candidate) && !/^\d[\d/.,]*[a-z%]{0,2}$/i.test(candidate)) {
      return [sepLen, sepLen + candidate.length];
    }
    return null;
  };

  const dm = CODE_DIRECT_SEP.exec(rest);
  if (dm) {
    return tryNumeric(dm[0].length) ?? tryAlpha(dm[0].length);
  }
  const sm = CODE_SPACE_SEP.exec(rest);
  if (sm) {
    const hit = tryNumeric(sm[0].length);
    if (hit) return hit;
  }
  if (allowQualified) {
    const qm = CODE_QUAL_SEP.exec(rest);
    if (qm) {
      return tryNumeric(qm[0].length) ?? tryAlpha(qm[0].length);
    }
  }
  return null;
}

function collectCodeSpans(text) {
  const folded = foldFullwidth(text);
  if (!hasCodeHint(folded)) return [];
  const hits = [];
  for (const re of [CODE_WORD_CASE_RE, CODE_CAMEL_RE]) {
    re.lastIndex = 0;
    for (const m of folded.matchAll(re)) {
      hits.push({ label: m[0], start: m.index, end: m.index + m[0].length });
    }
  }
  if (!hits.length) return [];
  hits.sort((a, b) => a.start - b.start || b.end - a.end);
  const spans = [];
  let cursor = 0;
  for (const h of hits) {
    if (h.start < cursor) continue;
    const before = h.start > 0 ? folded[h.start - 1] : "";
    const barePin = /^pin$/i.test(h.label.trim()) && before !== "_" && before !== "-";
    const rest = folded.slice(h.end, h.end + 200);
    const found = matchCodeInRest(rest, { barePin, allowQualified: !barePin });
    if (!found) continue;
    const absStart = h.end + found[0];
    const absEnd = h.end + found[1];
    if (absStart < cursor) continue;
    spans.push([absStart, absEnd]);
    cursor = absEnd;
  }
  return spans;
}

const OTPAUTH_URI = /\botpauth:\/\/(?:totp|hotp)\/[^\s"'<>]+/gi;

function redactLabelledCodes(text) {
  if (typeof text !== "string" || !text) return text;
  const masked = text.replace(OTPAUTH_URI, "[DA_LOC]");
  const spans = collectCodeSpans(masked);
  if (!spans.length) return masked;
  let out = "", last = 0;
  for (const [start, end] of spans) {
    out += masked.slice(last, start) + "[DA_LOC]";
    last = end;
  }
  return out + masked.slice(last);
}

function hasLabelledCode(text) {
  return collectCodeSpans(text).length > 0;
}
// N4: bước lọc văn bản có thể nuốt chữ cái của dạng thoát (\n đứng trước một chuỗi dài) và để lại dấu \ lẻ làm hỏng JSON: bỏ dấu \ đó.
const LOOSE_ESCAPE = /(?<!\\)\\+(?=\[(?:DA_LOC|DUONG_DAN_BI_CAM)\])/g;
function repairJson(text) {
  const fixed = text.replace(LOOSE_ESCAPE, (slashes) => slashes.length % 2 ? slashes.slice(1) : slashes);
  return fixed !== text && isJson(fixed) ? fixed : text;
}

// N6: phần không đọc được như JSON (mẩu bị cắt, văn bản thường) chỉ qua bước lọc văn bản ở cuối. Giới hạn đã biết ở phần đó: \b, \f, \r dạng
// thoát trông giống hệt đường dẫn Windows (D:\build\file) nên giữ nguyên, khóa bị chen đúng ba dạng này có thể còn mảnh.
export function redactLog(value, redact) {
  const seen = new Map(); // khóa và giá trị ngắn lặp lại rất nhiều trong JSON của CLI
  const redactLeaf = (text) => {
    const known = seen.get(text);
    if (known !== undefined) return known;
    const clean = cleanOutput(dropEscapedControls(cleanTerminal(text)));
    // Cả chuỗi là một đường dẫn POSIX: lọc kèm nháy, để đường dẫn cấm có dấu cách bị che trọn như trong chữ gốc.
    const quoted = /^\/[^"'<>|\r\n]*$/.test(clean) ? redact(`"${clean}"`) : "";
    const filtered = quoted === `"${PATH_LABEL}"` ? PATH_LABEL : redactLabelledCodes(redact(clean));
    // Không có gì phải che thì giữ chữ gốc, trừ mã ANSI: bỏ ngay ở đây, vì bỏ trên chữ gốc có thể nuốt lẻ một dấu \ (liên kết OSC 8 đóng bằng ESC \).
    const kept = /[\x1b\x80-\x9f]/.test(text) ? stripVTControlCharacters(replaceCsi(text)) : text;
    const out = filtered === clean ? kept : filtered;
    if (text.length <= 64) seen.set(text, out);
    return out;
  };
  const redactLines = (text, depth) => text.replace(JSON_LINE, (line) => isJson(line) ? redactJson(line, depth) : line);
  const redactString = (text, depth) => {
    if (depth >= MAX_JSON_DEPTH) return redactLeaf(text);
    if (/^\s*[{[]/.test(text) && isJson(text)) return redactJson(text, depth + 1);
    return redactLeaf(redactLines(text, depth + 1));
  };
  const redactJson = (text, depth) => {
    let out = "", last = 0, keyEnd = -1, keyKind = 0, keyBarePin = false;
    for (let at = text.indexOf("\""), end; at >= 0; at = text.indexOf("\"", end)) {
      end = stringEnd(text, at);
      const decoded = JSON.parse(text.slice(at, end));
      const isValueAfterColon = keyEnd >= 0 && text.slice(keyEnd, at).trim() === ":";
      let filtered;
      if (isValueAfterColon && keyKind === 1 && decoded !== "") {
        filtered = "[DA_LOC]";
      } else if (isValueAfterColon && keyKind === 2 && isJsonCodeValue(decoded, keyBarePin)) {
        filtered = "[DA_LOC]";
      } else {
        filtered = redactString(decoded, depth);
      }
      if (isValueAfterColon) {
        keyEnd = -1;
        keyKind = 0;
        keyBarePin = false;
      } else if (SECRET_KEY.test(decoded)) {
        keyEnd = end;
        keyKind = 1;
        keyBarePin = false;
      } else if (isCodeJsonKey(decoded)) {
        keyEnd = end;
        keyKind = 2;
        keyBarePin = isBarePinKey(decoded);
      } else {
        keyEnd = -1;
        keyKind = 0;
        keyBarePin = false;
      }
      if (filtered !== decoded) {
        out += text.slice(last, at) + JSON.stringify(filtered);
        last = end;
      }
      if (keyKind === 2) {
        JSON_NUM_CODE.lastIndex = end;
        const numMatch = JSON_NUM_CODE.exec(text);
        if (numMatch) {
          const numStart = end + numMatch[0].length - numMatch[1].length;
          const numEnd = end + numMatch[0].length;
          out += text.slice(last, numStart) + "\"[DA_LOC]\"";
          last = numEnd;
          end = numEnd;
          keyEnd = -1;
          keyKind = 0;
          keyBarePin = false;
        }
      }
    }
    return out + text.slice(last);
  };

  const text = cleanTerminal(value);
  const whole = isJson(text);
  const decoded = whole ? redactJson(text, 0) : redactLines(text, 0);
  const out = redactLabelledCodes(redact(cleanOutput(dropEscapedControls(decoded))));
  return whole ? repairJson(out) : out.replace(JSON_LINE, (line) => repairJson(line));
}

const USER_DIR = /[A-Za-z]:[\\/]Users[\\/][^\\/\s"'<>|]+/gi;

const esc = (s) => s.replace(/[.*+?^$|[\]\\(){}]/g, "\\$&");
const REDACTION_LABELS = ["[DA_LOC]", "[DUONG_DAN_BI_CAM]"];
const LABEL_PATTERN = new RegExp("(" + REDACTION_LABELS.map(esc).join("|") + ")", "g");
const literalPattern = (values) => values.length ? new RegExp(values.map(esc).join("|"), "g") : null;

function redactLiterals(text, pattern) {
  if (!pattern) return text;
  return text.split(LABEL_PATTERN).map((part, i) =>
    i % 2 ? part : part.replace(pattern, "[DA_LOC]")).join("");
}

export function makeRedactor({ tokens = [], env = {} } = {}) {
  const literals = tokens.filter((token) => typeof token === "string" && token.length > 0);
  for (const [name, value] of Object.entries(env)) {
    const upper = name.toUpperCase();
    if (CONFIG_ENV_NAMES.has(upper) || typeof value !== "string"
        || !value || /^[0-9]{1,2}$/.test(value) || /^(?:true|false|on|off|yes|no)$/i.test(value)) continue;
    if (NUMERIC_CONFIG_ENV_NAMES.has(upper) && /^[0-9]+$/.test(value)) continue;
    if ((upper === "PWD" || upper === "OLDPWD") && value === "/") continue;
    if (SENSITIVE_ENV_NAME.test(name) || SENSITIVE_ENV_PAIR.test(upper)
        || upper.split(/[_-]/).some((part) => SENSITIVE_ENV_SEGMENT.test(part))) {
      literals.push(value);
    }
  }
  const sorted = [...new Set(literals)].sort((a, b) => b.length - a.length);
  const literalRe = literalPattern(sorted);
  // Che cả giá trị trước khi mẫu chung hoặc mẫu đường dẫn có thể cắt nó làm nhiều phần.
  const earlyValues = sorted.filter((value) =>
    value.length >= 3 && !/^(?:\/|[A-Za-z]:[\\/])\S*$/u.test(value)
      && (value.length >= 8 || /[\s\p{P}\p{S}]/u.test(value)));
  const earlyLiteralRe = earlyValues.length
    ? literalPattern([...earlyValues, ...REDACTION_LABELS].sort((a, b) => b.length - a.length)) : null;
  const globalPatterns = SECRET_PATTERNS.map((re) => new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g"));
  // splitPath: chữ đưa vào là một đường dẫn. Mẫu "chuỗi dài 40 ký tự" tính cả dấu / nên nuốt đường dẫn bình thường;
  // khi đó mẫu này xét từng thành phần. Mọi mẫu khác vẫn xét cả chuỗi.
  const pathPatterns = globalPatterns.map((re) => new RegExp(re.source.replaceAll("[A-Za-z0-9+/_-]", "[A-Za-z0-9+_-]"), re.flags));
  const longRun = globalPatterns.at(-1);
  // keepPaths: giữ chuỗi dài mà MỌI thành phần đều viết như chữ người gõ: thường, HOA, hoặc camelCase mỗi từ từ ba chữ, rồi tối đa 4 số.
  // Khóa ngẫu nhiên 32 byte lọt qua với xác suất dưới một phần tỉ (test D3-10).
  const WORD = /^(?:[a-z]{0,24}|[A-Z]{1,24}|[a-z]{0,12}(?:[A-Z][a-z]{2,12}){1,6})\d{0,4}$/;
  // Chỉ là đường dẫn: có dấu /, mỗi thành phần ngắn hơn 40 ký tự. Cụm từ nối bằng gạch ngang có thể là mật khẩu (D3-10).
  const wordy = (run) => run.includes("/") && run.split("/").every((name) => name.length < 40)
    && run.split(/[+/_-]/).every((part) => WORD.test(part));
  function redact(text, { pathField = false, splitPath = false, keepPaths = false, skipForbiddenPaths = false } = {}) {
    const raw = String(text ?? "");
    let s = earlyLiteralRe ? raw.replace(earlyLiteralRe, (value) =>
      REDACTION_LABELS.includes(value) ? value : "[DA_LOC]") : raw;
    if (!skipForbiddenPaths) {
      if (pathField && WSL_PRIVATE_FIELD.test(raw)) return PATH_LABEL;
      s = redactForbiddenPaths(s);
    }
    for (const re of splitPath ? pathPatterns : globalPatterns) {
      s = s.replace(re, keepPaths && re === longRun ? (run) => wordy(run) ? run : "[DA_LOC]" : "[DA_LOC]");
    }
    if (!pathField) s = redactLabelledCodes(s);
    s = s.replace(USER_DIR, "%USERPROFILE%");
    return redactLiterals(s, literalRe);
  }
  // WO-SEC-1 G1: chỉ đưa ra ĐỘ DÀI của giá trị dài nhất, không đưa giá trị; nhật ký lượt dùng để bỏ đủ phần sát mép cắt.
  return Object.defineProperty(redact, "maxSecretBytes", {
    value: sorted.reduce((max, value) => Math.max(max, Buffer.byteLength(value, "utf8")), 0),
  });
}

// Bộ lọc gọi qua một biến có thể đổi sau này vẫn phải mang theo độ dài đó.
export const forwardRedactor = (get) => Object.defineProperty((text, options) => get()(text, options),
  "maxSecretBytes", { get: () => get().maxSecretBytes });

// Mật khẩu trong URL, dùng cho chữ sắp lưu hay gửi cho AI (D3-01, D5-01). Trình duyệt và Node nhận cả dấu nháy, dấu cách, dấu \ trong
// phần này, nên sau "://" mọi chữ dạng "tên:mật khẩu@" trước dấu / đầu tiên đều tính, kể cả khi trông như "máy:cổng" hay "máy: chữ".
// Thà báo nhầm: câu có URL rồi có email thì thêm dấu / sau địa chỉ là qua, màn có nhắc.
// Bỏ qua hai dạng chắc chắn hết URL: chuỗi JSON đóng đúng dấu nháy đã mở, và địa chỉ web trọn vẹn rồi tới dấu cách mà chưa có dấu hai chấm.
const QUOTED_HOST = /^[\w.-]+(?::\d{1,5})?(["'])[,}\]]/;
const WEB_HOST_END = /^(?:localhost|(?:[\p{L}\p{N}_-]+\.)+[\p{L}\p{N}]+)[.,;!?)\]}"'…]*(?:\s+(?![\s:])|\\[nrt]|$)/iu;
// "://" kể cả khi bị xuống dòng ở giữa; riêng địa chỉ web thì Node còn nhận thừa, thiếu dấu / hoặc viết ngược thành \\.
// Không có dấu / nào thì phải liền nhau: "HTTPS:" ở cuối dòng là tiêu đề, không phải URL (D13-01).
const URL_START = /(?<=\b(?:http|ws)s?[\r\n\t]*)(?::[\r\n\t]*[\\/][\\/\r\n\t]*|:(?=[^\s\\/]))|:[\r\n\t]*\/[\r\n\t]*\//gi;
// Bộ phân tích URL bỏ ký tự xuống dòng rồi mới đọc, nên URL bị ngắt dòng khi chép vẫn là URL.
const joinLines = (text) => text.replace(/[\r\n\t]/g, "");
// joined: text đã bỏ xuống dòng. Khi đó câu văn đã dính nhau nên chỉ tính mật khẩu không có dấu cách.
function urlLogin(text, joined = false) {
  for (const { 0: sep, index: at } of text.matchAll(URL_START)) {
    const rest = text.slice(at + sep.length, at + sep.length + 2000), [scheme] = text.slice(Math.max(0, at - 20), at).match(/[\w+.-]*$/);
    const quote = text[at - scheme.length - 1];
    if (/["']/.test(quote ?? "") && !/[\r\n]/.test(sep) && rest.match(QUOTED_HOST)?.[1] === quote) continue;
    if (joined) {
      if (sep === ":") continue;
      if (/^[^\s/?#:]*:[^\s/?#]+@/.test(rest)) return true;
      continue;
    }
    if (/^(?:http|ws)s?$/i.test(scheme) && WEB_HOST_END.test(rest)) continue;
    if (/^[^/?#:\r\n]*:[^/?#]+@/.test(rest) || /^[^\s/?#:]*:[^/?#]+@/.test(joinLines(rest))
        // Mật khẩu có dấu / ? # chưa mã hóa: sau dấu hai chấm không phải số cổng.
        || /^[^\s/?#:]*:(?!\d{0,5}(?:[/?#\r\n]|$))\S+@/.test(rest)) return true;
  }
  return false;
}
// Xét cả chữ đã bỏ dấu thoát, vì URL hay được dán trong JSON, có khi JSON trong JSON: \" \/ \n " \\".
export function hasUrlLogin(text) {
  for (let i = 0, now = text; i < 8; i++) {
    if (urlLogin(now) || urlLogin(joinLines(now), true)) return true;
    const next = now.replace(/\\(?:u([0-9a-fA-F]{4})|([nrt])|(["'/\\]))/g,
      (_all, hex, space, char) => hex ? String.fromCharCode(parseInt(hex, 16)) : space ? { n: "\n", r: "\r", t: "\t" }[space] : char);
    if (next === now) return false;
    now = next;
  }
  return true; // thoát quá nhiều lớp: không phải chữ người gõ
}

// Mật khẩu Owner hay gõ hoặc dán kèm nhãn, dùng cho chữ sắp lưu hay gửi cho AI (G9-01). Nhật ký không dùng vì "pass: ..." ở đó là kết quả test.
const SENT_SECRETS = [
  // Header đăng nhập chép từ một yêu cầu HTTP, cookie có giá trị dài ở bất kỳ cặp nào, và curl -u tên:mật khẩu.
  /\bauthorization["'\\]*\s*[:=]\s*["'\\]*(?:(?:basic|bearer|digest|token|apikey|negotiate|ntlm)\s+[\w+/.~=-]{6,}|[\w+/.~=-]{16,})/i,
  /(?:\bcookie["'\\]*\s*:|\s--cookie[\s=]|\bcurl(?:\.exe)?\s(?:[^\n]{0,200}?\s)?-b\s)(?:[^=;\n]{1,200}(?:=[^;\n]{0,200})?;){0,50}(?!\s*(?:samesite=(?:strict|lax|none)\b|path=\/|domain=\.?[\w-]+\.|expires=\w{3},|max-age=\d))[^=;\n]{1,200}=["'\\]*[^\s;"'\\]{6,}/i,
  /\bcurl(?:\.exe)?\s(?:(?:[^\n\\]|\\\r?\n|\\){0,500}?\s)?(?:-[a-z]*u|--(?:proxy-)?user)[\s=]*["'\\]*[^\s:"'\\-][^\s:"'\\]*:[^\s"']+/i,
  /\botpauth:\/\/(?:totp|hotp)\/[^\s"'<>]+/i,
];
const LABEL = /(?<![\p{L}\p{N}])(?:(mật\s*khẩu|mat\s*khau|password|passphrase|passcode|passwd|(?<![\p{L}\p{N}_*-]\.)mk|api\s+key|khóa\s*api|mã\s*(?:pin|otp|bí\s*mật)|密码|密碼|口令)|(pin|otp)|pass|token|secret)(?![\p{L}\p{N}])/giu;
// Sau nhãn: dấu hai chấm hoặc "là"; vài chữ rồi dấu hai chấm ("mật khẩu admin: ..."); hoặc viết liền luôn.
const DIRECT = /^["'*`_)\\]*\s*(?:[:=：]|->|(is|là|la|[-–—])\s)["'*`\\\s]*([^\s"'`\\]+)([ \t]*)(.?)/iu;
const QUALIFIED = /^[^\n:=：]{1,30}?(?:[:=：]|\s(is|là|la|[-–—])\s)["'*`\\\s]*([^\s"'`\\]+)([ \t]*)(.?)/iu;
const ADJACENT = /^\s+["'`]*([^\s"'`\\]+)/u;
const ASCII = /^[!-~]+$/;
// Chỗ trống để điền hay địa chỉ web thì không phải mật khẩu. Ngoặc bọc thứ có số hoặc ký hiệu thì vẫn xét.
const PLACEHOLDER = /^(?:[[(<{]+[^\d@#$%^&*!]*|\$\{?[A-Z_]+\}?|process\.env\b.*|https?:.*|[*.x-]+)$/;
// "Đổi mật khẩu ở trang: settings.html": chỉ miễn khi giữa nhãn và giá trị còn chữ khác.
const FILE = /^[\w./-]+\.(?:m?[jt]sx?|css|html|json|md|py|sql|ya?ml|txt)$/;
// Cụm nhìn ra mật khẩu dù đứng giữa câu: từ 6 ký tự có số, chữ thường liền chữ hoa, hoặc ký hiệu kẹp giữa.
const strong = (value) => !PLACEHOLDER.test(value) && ((value.length >= 6 && /\d/.test(value))
  || (value.length >= 4 && ASCII.test(value) && /[a-z][A-Z]|[A-Za-z][@#$%^&+=~!][\w@#$%^&+=~!]/.test(value)));
// Chữ không dấu từ 8 ký tự thì không phải một tiếng Việt; từ 4 ký tự mà đứng cuối dòng thì là giá trị điền vào.
const filled = (value, raw, next) => ASCII.test(value) && !PLACEHOLDER.test(value)
  && (value.length >= 8 || (value.length >= 4 && (!next || next === "\r" || /["'`|]/.test(next) || /[,;)|]$/.test(raw))));

function labelledSecret(text) {
  for (const { 0: label, 1: sure, 2: code, index } of text.matchAll(LABEL)) {
    const rest = text.slice(index + label.length, index + label.length + 300);
    const direct = DIRECT.exec(rest);
    if (direct) {
      const [, word, raw, , next] = direct, value = raw.replace(/[,;.)|}\]]+$/, "");
      // PIN cũng là pin máy: chỉ dãy số, và "Pin: 5000 mAh" thì qua.
      if (code) {
        const tail = rest.slice(direct[0].length - direct[3].length - direct[4].length);
        if (/^\d{4,8}$/.test(value) && (/otp/i.test(label) || !PIN_UNIT_RE.test(tail))) return true;
        continue;
      }
      // "pass: 12/12" hay "pass: 1206ms" là kết quả test.
      if (strong(value) && (sure || !/^\d[\d/.,]*[a-z%]{0,2}$/i.test(value))) return true;
      if (sure && !/^(?:is|[-–—])$/i.test(word ?? "") && filled(value, raw, next)) return true;
    }
    if (!sure) continue;
    const [, joint, named, , after] = QUALIFIED.exec(rest) ?? [];
    if (named && !FILE.test(named) && (strong(named) || (!joint && filled(named.replace(/[,;.)|]+$/, ""), named, after)))) return true;
    const near = ADJACENT.exec(rest)?.[1] ?? "";
    if (near.length >= 6 && /\d/.test(near) && /[A-Za-z]/.test(near) && /[@#$%^&*!]/.test(near) && !PLACEHOLDER.test(near)) return true;
  }
  return false;
}

// V1.7.1: chữ Owner gõ có nhắc tới mật khẩu, PIN, OTP thì app hỏi lại một câu, không đoán giá trị. Nhận cả viết liền, không dấu, DB_PASSWORD, forgotPassword.
// "pass", "token", "secret" không tính: gần như tin nào về test hay AI cũng có, hỏi mãi thì Owner bấm cho qua.
// Bỏ hết dấu trước khi so: "mật khẩu", "mật khau", "mat khau" là một.
const MENTIONED = /mat[\s_-]*khau|pass[\s_-]*(?:word|phrase|code|wd)|密\s*[码碼]|口令|(?<![\p{L}\p{N}])(?:pin(?:code)?|[th]?otp|(?<![\p{L}\p{N}_*-]\.)mk)s?(?!\p{L})/iu;
// Đuôi tệp .mk (rules.mk) không phải "mk" viết tắt của mật khẩu.
// loginOtp, pinCode, OTPCode; không tính spin, Pinia, SHOPPING.
const IN_NAME = /(?:(?<![A-Za-z])(?:pin(?:code)?|[th]?otp)|Pin(?:code)?|[TH]otp|Otp)s?(?![a-z])|(?<![A-Z])(?:PIN|[TH]?OTP)(?![a-z]|[A-Z](?![a-z]))/;
export function mentionsSecret(texts) {
  return texts.some((text) => {
    if (typeof text !== "string") return false;
    const plain = text.replace(/\p{M}+/gu, "").normalize("NFKD").replace(/\p{M}+/gu, "");
    return MENTIONED.test(plain) || IN_NAME.test(plain);
  });
}

const INVISIBLE_FORMAT_RE = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g;

export function hasTypedSecret(text) {
  const raw = String(text ?? "");
  const plain = cleanOutput(raw).normalize("NFC");
  if (hasUrlLogin(raw) || SENT_SECRETS.some((re) => re.test(plain)) || labelledSecret(plain) || hasLabelledCode(plain)) return true;
  const unesc = cleanOutput(dropEscapedControls(raw)).normalize("NFC");
  if (unesc !== plain && (SENT_SECRETS.some((re) => re.test(unesc)) || labelledSecret(unesc) || hasLabelledCode(unesc))) return true;
  const vis = unesc.replace(INVISIBLE_FORMAT_RE, "");
  return vis !== unesc && (hasUrlLogin(vis) || SENT_SECRETS.some((re) => re.test(vis)) || labelledSecret(vis) || hasLabelledCode(vis));
}
