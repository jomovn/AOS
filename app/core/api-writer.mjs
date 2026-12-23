// A28: lượt viết code qua API. Model chỉ đọc tệp qua AO và gửi lại bản sửa; mọi sửa đổi nằm trong bộ nhớ,
// chỉ trả ra khi model gọi finish. Mô-đun này không ghi đĩa và chỉ dùng các lệnh Git chỉ đọc được truyền vào.
import { randomUUID } from "node:crypto";
import { classifyApiError } from "./api-budget.mjs";
import { isPlainObject } from "./api-keys.mjs";
import {
  API_ALLOWED_ROUTES, assertAllowedApiRequest, authHeaders, checkProjectRoutePermission, executeAllowedRequest, filterApiRulesBody,
  isForbiddenReviewPath, makeGitBlobReader, parseProviderResponse, parseToolCallArgs, readErrorInfo, scanOutboundText,
  toByteChunks, TOOL_CALL_ID_RE,
} from "./api-reviewer.mjs";
import { evidenceBlock } from "./evidence.mjs";
import { checkEnv } from "./guard.mjs";
import { cleanOutput, redactLog } from "./logfilter.mjs";
import { API_KEY_ALLOWED_PROVIDERS } from "./profiles.mjs";
import { checkDiff } from "./wo-policy.mjs";
import { apiCache } from "./token-usage.mjs";

const KIB = 1024;
export const API_WRITE_LIMITS = Object.freeze({
  rounds: 16, readCallBytes: 32 * KIB, readTurnBytes: 256 * KIB, files: 20, writeTurnBytes: 256 * KIB,
  fileBytes: 1024 * KIB, toolCallsPerRound: 24, outputTokens: Object.freeze([32_000, 16_000, 8_000]),
  promptBytes: 96 * KIB, payloadBytes: 2 * 1024 * KIB, timeoutMs: 300_000,
});
export const DEFAULT_WRITE_TURN_CAP_USD = 3;
export const a28Enabled = (env = process.env) => env?.ORCHESTRA_A28 !== "0";

const WRITER_MODELS = Object.freeze({
  openai: Object.freeze({
    small: Object.freeze({ model: "gpt-6.2-sol", effort: "low" }),
    normal: Object.freeze({ model: "gpt-6.2-sol", effort: "medium" }),
    hard: Object.freeze({ model: "gpt-6.3-astra", effort: "medium" }),
  }),
  anthropic: Object.freeze({
    small: Object.freeze({ model: "claude-sonnet-5-5", effort: "low" }),
    normal: Object.freeze({ model: "claude-sonnet-5-5", effort: "medium" }),
    hard: Object.freeze({ model: "claude-opus-5-5", effort: "medium" }),
  }),
});
export function apiWriterModel(provider, kind = "normal") {
  const table = WRITER_MODELS[provider];
  if (!table) return null;
  return table[kind === "design" ? "hard" : Object.hasOwn(table, kind) ? kind : "normal"];
}

const S = (description) => ({ type: "string", description });
const I = (description) => ({ type: "integer", minimum: 1, description });
const TOOLS = Object.freeze([
  ["list_files", "Liệt kê tệp của dự án có đường dẫn bắt đầu bằng prefix (chuỗi rỗng = tất cả).", { prefix: S("Tiền tố đường dẫn") }],
  ["read_file", "Đọc một đoạn dòng của tệp văn bản. Tệp dài thì đọc nhiều đoạn.",
    { path: S("Đường dẫn tương đối từ gốc dự án"), start_line: I("Dòng bắt đầu, từ 1"), end_line: I("Dòng kết thúc, tính cả") }],
  ["edit_file", "Thay đúng một đoạn trong tệp có sẵn. old_text phải khớp nguyên văn và chỉ xuất hiện một lần.",
    { path: S("Đường dẫn tương đối"), old_text: S("Đoạn cũ, nguyên văn"), new_text: S("Đoạn mới") }],
  ["write_file", "Tạo tệp mới, hoặc ghi đè tệp đã đọc trọn từ đầu tới cuối.", { path: S("Đường dẫn tương đối"), content: S("Toàn bộ nội dung") }],
  ["delete_file", "Xóa một tệp.", { path: S("Đường dẫn tương đối") }],
  ["finish", "Nộp toàn bộ thay đổi. Chỉ gọi khi đã xong; không gọi thì mọi thay đổi bị bỏ.", { summary: S("Tóm tắt ngắn việc đã làm và điều chưa kiểm") }],
].map(([name, description, properties]) => Object.freeze({
  name, description, schema: Object.freeze({ type: "object", additionalProperties: false, required: Object.keys(properties), properties }),
})));
const TOOL_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));
// Lượt chỉ đọc và trả lời (hỏi, rà kế hoạch): không có công cụ sửa tệp.
const READ_TOOLS = Object.freeze([...["list_files", "read_file"].map((n) => TOOL_BY_NAME.get(n)),
  Object.freeze({ ...TOOL_BY_NAME.get("finish"), description: "Nộp câu trả lời. Đặt toàn bộ câu trả lời vào summary." })]);
const DRAFT_METHOD = Object.freeze({ list_files: "list", read_file: "read", edit_file: "edit", write_file: "write", delete_file: "remove" });

const TOOL_ERRORS = Object.freeze({
  args: "Tham số không hợp lệ.",
  tool: "Công cụ không được hỗ trợ.",
  forbidden: "Tệp hoặc đường dẫn này không được phép đọc hay sửa.",
  blocked: "Bộ lọc bí mật chặn tệp này: không đọc và không sửa được. Hãy làm tiếp với tệp khác.",
  missing: "Không có tệp này.",
  exists_unread: "Tệp đã có; phải đọc trọn tệp trước khi ghi đè, hoặc dùng edit_file.",
  binary: "Không phải tệp văn bản UTF-8.",
  too_big: "Tệp hoặc dòng quá lớn.",
  special: "Không hỗ trợ liên kết, thư mục hoặc mô-đun con.",
  read_limit: "Đã hết dung lượng đọc của lượt này.",
  write_limit: "Đã hết dung lượng hoặc số tệp được ghi của lượt này.",
  scope: "Tệp ngoài phạm vi được sửa của công việc.",
  ignored: "Git đang bỏ qua đường dẫn này nên không ghi được.",
  no_match: "Không tìm thấy old_text trong tệp. Đọc lại tệp rồi thử lại.",
  many_match: "old_text xuất hiện nhiều lần. Thêm dòng xung quanh để chỉ khớp một chỗ.",
  same: "Nội dung mới giống nội dung cũ.",
  empty_finish: "Chưa có thay đổi nào để nộp.",
  failed_before_finish: "Có lệnh bị lỗi trong vòng này nên chưa nhận bài. Xử lý lỗi đó, rồi gọi finish.",
});
const NUDGE = "Chưa nhận được finish. Nếu đã xong thì gọi finish; chưa xong thì làm tiếp bằng công cụ.";
const WRITER_SYSTEM = "Bạn là người viết code trong một dự án có sẵn. Bạn không có quyền chạy lệnh: chỉ đọc và sửa tệp bằng các công cụ được cấp."
  + " AO sẽ tự chạy test và giao một AI hãng khác rà bản sửa. Đọc đúng những tệp cần thiết, gọi nhiều công cụ trong một vòng khi có thể,"
  + " chỉ sửa trong phạm vi công việc, viết hoặc sửa test khi công việc yêu cầu, rồi gọi finish.";

class ToolError extends Error {}
const refuse = (key) => { throw new ToolError(TOOL_ERRORS[key]); };
const bytesOf = (text) => Buffer.byteLength(text, "utf8");
const errCode = (e, fb) => (typeof e?.code === "string" ? e.code : fb);

// Bản nháp trong bộ nhớ: gộp blob ở commit gốc với phần model đã sửa.
export class ApiWriteDraft {
  #o;
  #tree = new Map();
  #dirs = new Set();
  #cache = new Map();
  #edits = new Map();
  touched = false; // Lượt này đã sửa gì chưa; bản nháp cũ nạp sẵn không tính.
  #seen = new Map();
  #read = 0;
  #written = 0;
  blocked = new Set();

  constructor({ treeRaw, readBlob, scan, redact, allow, lockfileAllowed = false, isIgnored = async () => false, limits = API_WRITE_LIMITS, deny, seed = null }) {
    this.#o = { readBlob, scan, redact, allow, lockfileAllowed, isIgnored, limits, deny };
    // Bản đang có mà chưa nằm trong Git (bản nháp kế hoạch lần trước): model đọc và sửa tiếp như tệp thường.
    for (const [p, text] of seed ?? []) this.#edits.set(p, { mode: "100644", crlf: false, text });
    for (const record of String(treeRaw ?? "").split("\0")) {
      const m = /^([0-7]{6}) \w+ [0-9a-f]{40}\t([\s\S]+)$/.exec(record);
      if (!m) continue;
      this.#tree.set(m[2], m[1]);
      for (let i = m[2].indexOf("/"); i > 0; i = m[2].indexOf("/", i + 1)) this.#dirs.add(m[2].slice(0, i));
    }
  }

  #exists(p) {
    const e = this.#edits.get(p);
    return e ? !e.deleted : this.#tree.has(p);
  }
  #assertPath(p) {
    if (typeof p !== "string" || !p || p.length > 512) refuse("args");
    if (isForbiddenReviewPath(p, this.#o.redact, { deny: this.#o.deny }).forbidden) refuse("forbidden");
  }
  async #loadBase(p) {
    const cached = this.#cache.get(p);
    if (cached) {
      if (cached.error) refuse(cached.error);
      return cached;
    }
    const mode = this.#tree.get(p);
    if (!mode) refuse(this.#dirs.has(p) ? "special" : "missing");
    const keep = (error) => { this.#cache.set(p, { error }); refuse(error); };
    if (mode !== "100644" && mode !== "100755") keep("special");
    const blob = await this.#o.readBlob({ path: p });
    if (!blob || blob.ok !== true) refuse("missing");
    const parts = [];
    let size = 0;
    for await (const chunk of toByteChunks(blob)) {
      size += chunk.length;
      if (size > this.#o.limits.fileBytes) {
        blob.stream?.destroy?.();
        keep("too_big");
      }
      parts.push(chunk);
    }
    if (Number.isSafeInteger(blob.size) && size !== blob.size) refuse("missing");
    const raw = Buffer.concat(parts);
    if (raw.includes(0)) keep("binary");
    let text;
    try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw); } catch { keep("binary"); }
    if (text && !this.#o.scan(text).ok) {
      this.blocked.add(p);
      keep("blocked");
    }
    // Tệp thuần CRLF: model thấy LF, lúc nộp trả lại CRLF. Tệp trộn hai kiểu thì giữ nguyên văn.
    const crlf = /\r\n/.test(text) && !/(?:^|[^\r])\n/.test(text);
    const item = { mode, crlf, text: crlf ? text.replaceAll("\r\n", "\n") : text };
    this.#cache.set(p, item);
    return item;
  }
  async #load(p) {
    const edited = this.#edits.get(p);
    if (!edited) return this.#loadBase(p);
    if (edited.deleted) refuse("missing");
    return edited;
  }
  #takeRead(n) {
    if (this.#read + n > this.#o.limits.readTurnBytes) refuse("read_limit");
    this.#read += n;
  }
  async #assertWritable(p, status) {
    this.#assertPath(p);
    const check = checkDiff({ changes: [{ status, path: p }], allow: this.#o.allow, lockfileAllowed: this.#o.lockfileAllowed, ...(this.#o.deny ? { deny: this.#o.deny } : {}) });
    if (!check.ok) refuse(check.violations[0].reason === "outside_allow" ? "scope" : "forbidden");
    if (status !== "A") return;
    // Thư mục cha là tệp, liên kết hay mô-đun con; hoặc đường dẫn trùng một thư mục đang có.
    for (let i = p.indexOf("/"); i > 0; i = p.indexOf("/", i + 1)) if (this.#exists(p.slice(0, i))) refuse("special");
    if ([...this.#tree.keys(), ...this.#edits.keys()].some((q) => q.startsWith(p + "/") && this.#exists(q))) refuse("special");
    if (this.#tree.has(p)) await this.#loadBase(p); // ghi lại tệp vừa xóa: tệp gốc vẫn phải qua bộ lọc
    else if (await this.#o.isIgnored(p)) refuse("ignored");
  }
  #put(p, item, cost) {
    const { limits } = this.#o;
    if (this.#written + cost > limits.writeTurnBytes || bytesOf(item.text ?? "") > limits.fileBytes
        || (!this.#edits.has(p) && this.#edits.size >= limits.files)) refuse("write_limit");
    this.#written += cost;
    this.touched = true;
    this.#edits.set(p, item);
  }

  async list({ prefix }) {
    if (prefix.length > 512) refuse("args");
    const all = [...new Set([...this.#tree.keys(), ...this.#edits.keys()])].filter((p) => p.startsWith(prefix) && this.#exists(p)
      && !/[\x00-\x1f\x7f]/.test(p) && !isForbiddenReviewPath(p, this.#o.redact, { deny: this.#o.deny }).forbidden && this.#o.scan(p).ok).sort();
    const out = [];
    let size = 0;
    for (const p of all) {
      size += bytesOf(p) + 1;
      if (size > this.#o.limits.readCallBytes) {
        out.push(`[Còn ${all.length - out.length} tệp; hãy dùng prefix hẹp hơn]`);
        break;
      }
      out.push(p);
    }
    const text = out.join("\n") || "[Không có tệp]";
    this.#takeRead(bytesOf(text));
    return text;
  }
  async read({ path: p, start_line: from, end_line: to }) {
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from) refuse("args");
    this.#assertPath(p);
    const { text } = await this.#load(p);
    const lines = text.split("\n");
    if (lines.at(-1) === "") lines.pop();
    const out = [];
    let size = 0;
    for (let n = from; n <= Math.min(to, lines.length); n++) {
      size += bytesOf(lines[n - 1]) + 1;
      if (size > this.#o.limits.readCallBytes) break;
      out.push(lines[n - 1]);
    }
    if (from <= lines.length && !out.length) refuse("too_big");
    const last = from + out.length - 1;
    const body = `${p} (dòng ${out.length ? `${from}-${last}` : "0"} trên ${lines.length})\n${out.join("\n")}`;
    this.#takeRead(bytesOf(body));
    const seen = this.#seen.get(p) ?? 0;
    // Chỉ tính dòng đọc từ nội dung gốc, kể cả khi bản nháp đã hoàn nguyên.
    if (text === this.#cache.get(p)?.text && from <= seen + 1) this.#seen.set(p, Math.max(seen, last));
    return body;
  }
  async edit({ path: p, old_text: before, new_text: after }) {
    if (!before || after.includes("\0")) refuse("args");
    if (before === after) refuse("same");
    await this.#assertWritable(p, "M");
    const cur = await this.#load(p);
    const at = cur.text.indexOf(before);
    if (at < 0) refuse("no_match");
    if (cur.text.indexOf(before, at + 1) >= 0) refuse("many_match");
    this.#put(p, { ...cur, text: cur.text.slice(0, at) + after + cur.text.slice(at + before.length) }, bytesOf(after));
    return "Đã sửa " + p;
  }
  async write({ path: p, content }) {
    if (content.includes("\0")) refuse("args");
    const exists = this.#exists(p);
    await this.#assertWritable(p, exists ? "M" : "A");
    let base = { mode: this.#tree.get(p) ?? "100644", crlf: false, created: true };
    // Xóa rồi tạo lại cũng là ghi đè: vẫn phải đọc trọn tệp gốc.
    const old = this.#tree.has(p) ? await this.#loadBase(p) : null;
    const total = old?.text ? old.text.split("\n").length - (old.text.endsWith("\n") ? 1 : 0) : 0;
    if ((this.#seen.get(p) ?? 0) < total) refuse("exists_unread");
    if (exists) {
      base = await this.#load(p);
      if (base.text === content) refuse("same");
    }
    this.#put(p, { ...base, text: content }, bytesOf(content));
    return (exists ? "Đã ghi đè " : "Đã tạo ") + p;
  }
  async remove({ path: p }) {
    await this.#assertWritable(p, "D");
    await this.#load(p);
    this.#put(p, { deleted: true }, 0);
    return "Đã xóa " + p;
  }

  // Thay đổi thật so với commit gốc; tệp tạo rồi xóa, hoặc sửa rồi trả lại như cũ, thì bỏ qua.
  changes() {
    const out = [];
    for (const [p, item] of this.#edits) {
      if (item.deleted) {
        if (this.#tree.has(p)) out.push({ op: "delete", path: p });
        continue;
      }
      const data = Buffer.from(item.crlf ? item.text.replaceAll("\n", "\r\n") : item.text, "utf8");
      const was = this.#tree.has(p) ? this.#cache.get(p) : null;
      if (was && data.equals(Buffer.from(was.crlf ? was.text.replaceAll("\n", "\r\n") : was.text, "utf8"))) continue;
      out.push({ op: "write", path: p, mode: item.mode, data });
    }
    return out.sort((a, b) => (a.path < b.path ? -1 : 1));
  }
  stats() { return { read_bytes: this.#read, written_bytes: this.#written, files: this.#edits.size }; }
}

export function buildWriterPayload({ provider, model, effort, system, messages, maxOutputTokens, tools = TOOLS }) {
  return provider === "openai"
    ? {
      model, store: false, service_tier: "default", include: ["reasoning.encrypted_content"], instructions: system, input: messages,
      reasoning: { effort }, tool_choice: "auto", parallel_tool_calls: true, max_output_tokens: maxOutputTokens,
      tools: tools.map((t) => ({ type: "function", name: t.name, description: t.description, strict: true, parameters: t.schema })),
    }
    : {
      model, max_tokens: maxOutputTokens, system, messages, cache_control: { type: "ephemeral" }, output_config: { effort },
      tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.schema })),
    };
}

// Đưa bản nháp vào thư mục làm việc bằng lệnh Git có sẵn (không ghi tệp trực tiếp, nên Git tự chặn liên kết và tệp chen ngang).
// git(args, input) phải ném lỗi khi mã thoát khác 0. Cây và index phải đang khớp HEAD.
// restore(args): như git nhưng vẫn chạy khi việc đã bị dừng. beforeApply(): false thì bỏ, chưa đụng tệp nào.
export async function applyApiDraft(git, changes, { restore = git, beforeApply = () => true } = {}) {
  const lines = [];
  for (const c of changes) {
    if (c.op === "delete") {
      lines.push(`0 ${"0".repeat(40)}\t${c.path}\0`);
      continue;
    }
    const sha = String(await git(["hash-object", "-w", "--stdin"], c.data)).trim();
    if (!/^[0-9a-f]{40}$/.test(sha)) throw Object.assign(new Error("WO_GIT"), { code: "WO_GIT" });
    lines.push(`${c.mode} ${sha}\t${c.path}\0`);
  }
  await git(["read-tree", "HEAD"]);
  let tree;
  try {
    await git(["update-index", "-z", "--index-info"], Buffer.from(lines.join(""), "utf8"));
    tree = String(await git(["write-tree"])).trim();
    if (!/^[0-9a-f]{40}$/.test(tree)) throw Object.assign(new Error("WO_GIT"), { code: "WO_GIT" });
  } finally {
    // Dựng cây xong hay hỏng thì index cũng về đúng HEAD, để thư mục không bị coi là có thay đổi lạ.
    await restore(["read-tree", "HEAD"]);
  }
  await git(["update-index", "-q", "--refresh"]);
  if (!beforeApply()) return false;
  await git(["read-tree", "-m", "-u", "HEAD", tree]);
  return true;
}

// Chuỗi do chính hãng trả về được gửi lại đúng hãng đó: không phải dữ liệu mới nên không quét lại như phần AO gửi.
function ownStrings(value, out = []) {
  if (typeof value === "string") {
    if (value.length >= 8) out.push(value);
  } else if (Array.isArray(value)) value.forEach((v) => ownStrings(v, out));
  else if (isPlainObject(value)) Object.values(value).forEach((v) => ownStrings(v, out));
  return out;
}

// Mọi chữ trong lệnh của model, kể cả tham số thừa hoặc sai tên. null khi không đọc được.
function givenStrings(call) {
  let args = call.input;
  if (typeof call.rawArguments === "string") {
    try { args = JSON.parse(call.rawArguments); } catch { return null; }
  }
  const out = [];
  const walk = (v) => {
    if (typeof v === "string") out.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (isPlainObject(v)) for (const [k, x] of Object.entries(v)) { out.push(k); walk(x); }
  };
  walk(args);
  return out;
}

function checkedArgs(provider, call, tools) {
  const spec = tools.find((t) => t.name === call.name);
  if (!spec) refuse("tool");
  const args = parseToolCallArgs(provider, call), { required, properties } = spec.schema;
  if (!isPlainObject(args) || Object.keys(args).length !== required.length
      || !required.every((k) => Object.hasOwn(args, k) && typeof args[k] === (properties[k].type === "integer" ? "number" : "string"))) refuse("args");
  return args;
}

// io: phần riêng của ApiReviewer (khóa, ví, bộ lọc, mạng). getState(): trạng thái công tắc, đọc lại trước mỗi lần gửi.
export async function runApiWriter(io, opts) {
  const {
    provider, model, effort, wo, prompt, rules = "", head, git, gitStream = null, readBlob = null, recheckTree, getState,
    turnId, turnCapUsd = DEFAULT_WRITE_TURN_CAP_USD, signal = null, onFirstRequest, evidenceId, limits = API_WRITE_LIMITS,
    // Lượt kế hoạch: answer = chỉ đọc rồi trả chữ; seed, deny, validate = viết bản nháp plan/.
    answer = false, seed = null, deny, validate = null, ignored = true, extraFiles = null,
  } = opts;
  const tools = answer ? READ_TOOLS : TOOLS;
  const acc = { in: 0, out: 0, micro: 0, cacheRead: 0, cacheWrite: 0 }, reservations = [];
  let redactor = io.redactor([]), cred = "", turnCtrl = null, draft = null, round = 0, sentAny = false;
  const safe = (text) => { try { return redactLog(String(text ?? ""), redactor); } catch { return "[DA_LOC]"; } };
  const result = (over = {}) => ({
    ok: false, provider, model, code: null, changes: [], summary: "", rounds: round,
    exhausted: false, channel_halted: false, transient: false, skipped_before_first_request: !sentAny,
    reservations: [...reservations], blocked_files: [...(draft?.blocked ?? [])], stats: draft?.stats() ?? null,
    usage: { input_tokens: acc.in, output_tokens: acc.out, actual_usd: Number((acc.micro / 1_000_000).toFixed(6)),
      ...(acc.cacheRead ? { cache_read_tokens: acc.cacheRead } : {}), ...(acc.cacheWrite ? { cache_write_tokens: acc.cacheWrite } : {}) },
    ...over, message: over.message == null ? null : safe(over.message),
  });
  const stop = (code, message, extra = {}) => result({ code, message, ...extra });

  if (!a28Enabled(io.env)) return stop("A28_DISABLED", "Tính năng viết code bằng API đang tắt.");
  if (!API_KEY_ALLOWED_PROVIDERS.includes(provider)) return stop("API_PROVIDER_INVALID", "Hãng API không hợp lệ.");
  if (typeof model !== "string" || !model || typeof effort !== "string" || !effort) return stop("API_MODEL_INVALID", "Thiếu model viết.");
  if (typeof turnId !== "string" || !turnId) return stop("API_TURN_REQUIRED", "Thiếu mã lượt viết.");
  if (!/^[0-9a-f]{40}$/.test(head ?? "")) return stop("API_INVALID_HEAD", "Sai commit bắt đầu.");
  if (!wo?.wo_id || !Array.isArray(wo.allow) || !wo.allow.length) return stop("API_WO_INVALID", "Thiếu phạm vi được sửa.");
  if (typeof recheckTree !== "function" || typeof getState !== "function" || typeof git !== "function") return stop("API_WRITER_CONFIG", "Thiếu hàm kiểm.");
  if (!Number.isFinite(turnCapUsd) || turnCapUsd <= 0) return stop("BUDGET_INVALID_CAP", "Trần tiền không hợp lệ.");

  let fp, recordHash, messages = [], relaxed = false;
  const opaque = [], evidenceIds = [...(opts.evidenceIds ?? [])], callIds = [];
  const nextEvidence = () => {
    const id = evidenceId ? evidenceId() : randomUUID().replaceAll("-", "");
    evidenceIds.push(id);
    return id;
  };
  const aborted = () => {
    if (turnCtrl?.signal?.aborted || signal?.aborted) return true;
    // Không đọc được ví thì coi như đã bấm Tắt ngay.
    try { return io.budget.status?.(provider)?.kill_switch === true; } catch { return true; }
  };
  const gate = () => {
    const no = (code, message) => ({ ok: false, code, message });
    const envBad = checkEnv(io.env ?? {});
    if (envBad.length) return no("ENV_BILLING", envBad[0].message);
    if (aborted()) return no("API_ABORTED", "Lượt viết API đã bị hủy.");
    let state = null;
    try { state = getState(); } catch { /* không đọc được thì coi là tắt */ }
    if (!isPlainObject(state) || state.enabled !== true) return no("API_ROUTE_DISABLED", "Đã tắt viết code bằng API cho dự án này.");
    const perm = checkProjectRoutePermission({ project: state.project, provider, routeEnabled: true, policyVerified: state.policyVerified });
    if (!perm.ok) return perm;
    // Đang nới mà người dùng đổi về chặt giữa lượt thì dừng: phần đã gửi theo mức nới không được gửi lại.
    if (sentAny && relaxed && state.pathFilter !== "relaxed") return no("API_ROUTE_DISABLED", "Mức bộ lọc vừa đổi.");
    if (!sentAny) relaxed = state.pathFilter === "relaxed";
    if (fp && !io.sameKey(provider, fp, recordHash)) return no("API_KEY_CHANGED", "Khóa API đã đổi.");
    return { ok: true };
  };
  const treeOk = async () => {
    try {
      const r = await recheckTree();
      return r === true || r?.ok === true;
    } catch { return false; }
  };

  try {
    const first = gate();
    if (!first.ok) return stop(first.code, first.message);
    if (!await treeOk()) return stop("API_TREE_CHANGED", "Cây Git đã đổi trước lượt viết.");
    try { ({ fp, cred, recordHash } = await io.unlockKey(provider)); } catch (e) {
      return stop(errCode(e, "API_KEY_FAILED"), e?.message ?? "Không mở được khóa API.");
    }
    const live = io.liveValues([cred]);
    redactor = io.redactor(live);
    const listed = await git(["ls-tree", "-r", "-z", head]);
    if (listed?.code !== 0) return stop("API_READER_CONFIG", "Không đọc được danh sách tệp.");
    const treePaths = new Set(String(listed.out ?? "").split("\0").map((r) => r.slice(r.indexOf("\t") + 1)).filter(Boolean));
    const scan = (text, extra = {}) => scanOutboundText(text, { redact: redactor, extraValues: live, treePaths, relaxedPaths: relaxed, ...extra });
    // Mức chặt: bỏ các dòng luật có nhắc tên tệp cấm (AO tự chặn các tệp đó), như lượt rà đang làm.
    const sentRules = relaxed ? rules : filterApiRulesBody(rules, redactor);
    const system = (opts.system ?? WRITER_SYSTEM) + (sentRules ? "\n\n" + sentRules : "");
    for (const [text, label] of [[system, "luật"], [prompt, "đề bài"]]) {
      const r = scan(text, { evidenceIds });
      if (!r.ok) return stop(r.code, `${r.message} (${label})`, { reason: r.reason });
    }
    if (bytesOf(system) + bytesOf(prompt) > limits.promptBytes) return stop("API_PROMPT_TOO_LARGE", "Đề bài quá dài.");
    const blobOf = readBlob ?? makeGitBlobReader(git, head, gitStream);
    draft = new ApiWriteDraft({
      // extraFiles: tệp chỉ đọc ngoài Git (repo mẫu của kế hoạch), vẫn qua cùng bộ lọc khi đọc.
      treeRaw: [listed.out, ...[...extraFiles?.keys() ?? []].map((p) => `100644 blob ${"0".repeat(40)}\t${p}`)].join("\0"),
      readBlob: async (q) => (extraFiles?.has(q.path) ? { ok: true, mode: "100644", type: "blob", data: extraFiles.get(q.path) } : blobOf(q)), scan, redact: redactor,
      allow: wo.allow, lockfileAllowed: wo.lockfile_allowed === true, limits, deny, seed,
      isIgnored: async (p) => ignored && (await git(["check-ignore", "-q", "--no-index", "--", p]))?.code === 0,
    });
    try { turnCtrl = io.budget.beginTurn(provider, { turnId, signal }); } catch (e) {
      return stop(errCode(e, "BUDGET_BLOCKED"), e?.message ?? "Ví đang khóa.");
    }

    const route = API_ALLOWED_ROUTES[provider], url = `https://${route.host}${route.review.path}`;
    messages = [{ role: "user", content: prompt }];
    let nudged = false;
    for (;;) {
      if (round >= limits.rounds) return stop("API_ROUND_LIMIT", `Đã chạm trần ${limits.rounds} vòng mà chưa nộp bài.`);
      const pre = gate();
      if (!pre.ok) return stop(pre.code, pre.message);
      // Hết chỗ trong trần tiền thì hạ trần đầu ra trước khi bỏ cuộc.
      let held = null, body = "", checked = null, refused = null;
      for (const maxOutputTokens of limits.outputTokens) {
        body = JSON.stringify(buildWriterPayload({ provider, model, effort, system, messages, maxOutputTokens, tools }));
        if (bytesOf(body) > limits.payloadBytes) return stop("API_PROMPT_TOO_LARGE", "Nội dung gửi vượt trần.");
        const r = scan(body, { evidenceIds, toolCallIds: callIds, opaqueValues: opaque });
        if (!r.ok) return stop(r.code, r.message, { reason: r.reason });
        try {
          checked = assertAllowedApiRequest({ provider, url, method: route.review.method, body });
          held = io.budget.reserve({
            provider, model, payload: body, maxOutputTokens, keyFingerprint: fp, turnId, woId: wo.wo_id, round: round + 1,
            signal: turnCtrl.signal, writeTurn: { cap_usd: turnCapUsd, max_rounds: limits.rounds },
          });
          break;
        } catch (e) {
          refused = e;
          if (!["BUDGET_TURN_CAP", "BUDGET_DAILY_CAP", "BUDGET_INSUFFICIENT", "BUDGET_MANDATE_CAP", "BUDGET_MAX_OUTPUT"].includes(e?.code)) break;
        }
      }
      if (!held) return stop(errCode(refused, "BUDGET_BLOCKED"), refused?.message ?? "Ví từ chối.");
      round += 1;
      const resId = held.reservation.id;
      reservations.push(resId);
      const last = gate();
      if (!last.ok) {
        io.release(resId, "permission_revoked_before_send");
        return stop(last.code, last.message);
      }
      try { io.budget.assertFreshBeforeSend?.(provider, { reservationId: resId, keyFingerprint: fp, signal: held.signal }); } catch (e) {
        io.release(resId, "stale_before_send");
        return stop(errCode(e, "BUDGET_BLOCKED"), e?.message ?? "Ví hoặc bảng giá vừa hết hạn.");
      }
      if (!sentAny) {
        sentAny = true;
        try { onFirstRequest?.(); } catch { /* chỉ để hiển thị */ }
      }
      let res;
      try {
        res = await executeAllowedRequest({
          provider, url, method: route.review.method, headers: authHeaders(provider, cred, true), body,
          timeoutMs: limits.timeoutMs, signal: held.signal, transport: io.transport, checked,
        });
      } catch (e) {
        const code = errCode(e, "API_NETWORK_ERROR");
        io.unsettle(resId, code.toLowerCase());
        return stop(code, e?.message ?? "Lỗi gọi API.", { transient: ["API_TIMEOUT", "API_NETWORK_ERROR", "API_STREAM_BROKEN"].includes(code) });
      }
      if (res.status !== 200) {
        const info = readErrorInfo(res.body, provider);
        const ctx = {
          httpStatus: res.status, errorCode: info.code, errorType: info.type, errorDetailCode: info.detailCode,
          errorMessage: info.message, headers: res.headers, hasErrorObj: info.hasErrorObj,
        };
        const cls = io.budget.classifyError?.(provider, ctx) ?? classifyApiError(provider, ctx);
        const extra = { http_status: res.status, error_code: info.code };
        if (cls.kind === "credit_exhausted") {
          try {
            io.budget.markExhausted(provider, { reservationId: resId, errorCode: info.code ?? "credit_balance_exhausted", reason: cls.reason });
          } catch {
            const reason = "mark_exhausted_failed";
            try { io.unsettle(resId, reason); } catch { /* vẫn phải dừng kênh */ }
            try { io.budget.haltChannel?.(provider, { reason }); } catch { /* WO vẫn loại kênh này */ }
            extra.channel_halted = true;
          }
          return stop("API_CREDIT_EXHAUSTED", `Hãng ${provider} báo hết credit.`, { ...extra, exhausted: true });
        }
        if (cls.kind === "channel_halted") {
          io.unsettle(resId, cls.reason);
          io.budget.haltChannel?.(provider, { reason: cls.reason });
          return stop("API_CHANNEL_HALTED", `Đã dừng kênh API ${provider} (${res.status}).`, { ...extra, channel_halted: true });
        }
        if (cls.release_reservation === true) io.release(resId, cls.reason);
        else io.unsettle(resId, cls.reason);
        return stop(cls.code, `API ${provider} trả mã HTTP ${res.status}.`, { ...extra, transient: Boolean(cls.transient) });
      }
      if (aborted() || held.signal.aborted) {
        io.unsettle(resId, "aborted");
        return stop("API_ABORTED", "Lượt viết API đã bị hủy.");
      }
      const parsed = parseProviderResponse(provider, res.body);
      if (!parsed.jsonValid) {
        io.unsettle(resId, "invalid_json");
        return stop("API_INVALID_JSON", "Phản hồi API hỏng.");
      }
      try {
        const settled = io.budget.settle(resId, { usage: parsed.usage, responseMeta: { ...(parsed.responseMeta ?? {}), headers: res.headers } });
        acc.in += settled.reservation.input_tokens ?? 0;
        acc.out += settled.reservation.output_tokens ?? 0;
        const cache = apiCache(parsed.usage);
        acc.cacheRead += cache.read;
        acc.cacheWrite += cache.write;
        acc.micro += settled.actual_micro_usd ?? 0;
      } catch (e) {
        io.unsettle(resId, "settle_failed");
        return stop(errCode(e, "BUDGET_USAGE_INVALID"), e?.message ?? "Phản hồi thiếu usage.", { channel_halted: Boolean(e?.channel_halted) });
      }
      if (!parsed.needsToolUse && !parsed.complete) {
        return stop("API_INCOMPLETE_RESPONSE", `Phản hồi API chưa hoàn chỉnh (${parsed.reason ?? "?"}).`, { reason: parsed.reason });
      }
      const said = ownStrings(parsed.assistantItems);
      if (said.some((s) => live.some((v) => s.includes(v)))) return stop("API_SECRET_BLOCKED", "Phản hồi chứa khóa đang dùng.");
      opaque.push(...said, ...parsed.reasoningMarkers);
      const echo = provider === "openai" ? parsed.assistantItems : [{ role: "assistant", content: parsed.assistantItems }];

      if (!parsed.needsToolUse) {
        if (nudged) return stop("API_WRITER_NO_FINISH", "Model dừng mà không nộp bài.");
        nudged = true;
        messages.push(...echo, { role: "user", content: NUDGE });
        continue;
      }
      if (parsed.toolCalls.length > limits.toolCallsPerRound) return stop("API_TOOL_CALL_LIMIT", "Quá nhiều lệnh trong một vòng.");
      const outs = [];
      let summary = null, failed = false;
      for (const call of parsed.toolCalls) {
        if (typeof call.id !== "string" || !TOOL_CALL_ID_RE.test(call.id)) return stop("API_INVALID_TOOL_CALL", "Mã lệnh không hợp lệ.");
        callIds.push(call.id);
        // Phần model viết ra mà giống bí mật thì bỏ cả lượt ngay, không gửi lại ở vòng sau.
        const given = givenStrings(call);
        if (!given) return stop("API_INVALID_TOOL_CALL", "Tham số lệnh không đọc được.");
        for (const value of given) {
          const r = scan(value, { relaxedPaths: true });
          if (!r.ok) return stop("API_SECRET_IN_OUTPUT", "Bản sửa chứa nội dung giống bí mật nên đã bỏ.", { reason: r.reason });
        }
        let output, ok = false;
        try {
          const args = checkedArgs(provider, call, tools);
          if (summary !== null) refuse("tool");
          if (call.name === "finish") {
            if (failed) refuse("failed_before_finish");
            if (!answer && (!draft.touched || !draft.changes().length)) refuse("empty_finish");
            const wrong = answer ? (args.summary.trim() ? null : "Câu trả lời đang trống.") : validate?.(draft.changes()) ?? null;
            if (wrong) throw new ToolError(wrong);
            summary = args.summary;
            output = "Đã nhận.";
          } else {
            output = await draft[DRAFT_METHOD[call.name]](args);
            if (call.name === "read_file" || call.name === "list_files") output = evidenceBlock("review_file", output, nextEvidence);
          }
          ok = true;
        } catch (e) {
          if (!(e instanceof ToolError)) return stop("API_READER_CONFIG", "Lỗi khi đọc tệp dự án.");
          // Chạm trần ghi thì bỏ cả lượt, không nộp một phần.
          if (e.message === TOOL_ERRORS.write_limit) return stop("API_WRITE_LIMIT", e.message);
          output = e.message;
          failed = true;
        }
        outs.push(provider === "openai"
          ? { type: "function_call_output", call_id: call.id, output }
          : { type: "tool_result", tool_use_id: call.id, content: output, ...(ok ? {} : { is_error: true }) });
      }
      if (summary !== null) {
        const changes = answer ? [] : draft.changes();
        if (!answer && !changes.length) return stop("API_WRITER_NO_CHANGES", "Không có thay đổi nào.");
        // Phần model viết phải sạch bí mật. Chỉ nhắc tên tệp cấm thì không phải bí mật.
        for (const c of changes) {
          const r = c.op === "write" ? scan(c.data.toString("utf8"), { relaxedPaths: true }) : { ok: true };
          if (!r.ok) {
            return stop("API_SECRET_IN_OUTPUT", "Bản sửa chứa nội dung giống bí mật nên đã bỏ.", { reason: r.reason });
          }
        }
        if (!await treeOk()) return stop("API_TREE_CHANGED", "Cây Git đã đổi trong lượt viết.");
        const end = gate();
        if (!end.ok) return stop(end.code, end.message);
        return result({ ok: true, changes, ...(answer ? { answer: cleanOutput(summary) } : {}), summary: safe(cleanOutput(summary)).slice(0, 4000) });
      }
      // Báo trước để model kịp nộp bài, không mất trắng lượt vì hết vòng.
      const left = limits.rounds - round;
      if (left <= 3) {
        const at = outs.at(-1), key = provider === "openai" ? "output" : "content";
        at[key] += `\n[Còn ${left} vòng trong lượt này. Hãy hoàn tất rồi gọi finish.]`;
      }
      messages.push(...echo, ...(provider === "openai" ? outs : [{ role: "user", content: outs }]));
    }
  } finally {
    turnCtrl?.finish?.();
    cred = "";
    messages.length = 0;
    opaque.length = 0;
  }
}
