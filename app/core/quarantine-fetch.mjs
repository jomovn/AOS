// A26-0b (K4): tải archive repo GitHub công khai ghim commit, bung và lọc trong bộ nhớ, cất vào kho cách ly
// ngoài workspace. Không chạy mã, không gọi git/CLI, không gửi dữ liệu dự án. Mô-đun thuộc Cấm cứng A22 §3.
import { createHash, randomBytes } from "node:crypto";
import dns from "node:dns";
import { closeSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import https from "node:https";
import net from "node:net";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { isForbiddenReviewPath } from "./api-reviewer.mjs";
import { hasTypedSecret, makeRedactor } from "./logfilter.mjs";
import { checkDataPath, projectDataDir, readDataBytes } from "./plan-wo.mjs";
import { SECRET_PATTERNS } from "./profiles.mjs";

// Cùng bộ nhận khóa dạng có tiền tố như cổng bản nháp kế hoạch (plan-wo).
const KEY_PATTERNS = SECRET_PATTERNS.filter((re) => !re.global && !re.sticky && !re.test("0".repeat(64)));
const leaks = (text) => hasTypedSecret(text) || KEY_PATTERNS.some((re) => re.test(text.normalize("NFC")));

export const QUARANTINE_LIMITS = Object.freeze({
  repos: 5, compressed: 50 * 1024 * 1024, unpacked: 150 * 1024 * 1024, entries: 2000, ratio: 20,
  timeoutMs: 30_000, redirects: 3, textFile: 1024 * 1024, selected: 2,
});
export const QUARANTINE_HOSTS = Object.freeze(["github.com", "codeload.github.com"]);

export class QuarantineError extends Error {
  constructor(code, status = 409) { super(code); this.code = code; this.status = status; }
}
const fail = (code, status) => { throw new QuarantineError(code, status); };

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;
const SHA = /^[0-9a-f]{40}$/;
const REPO_ID = /^[a-z0-9][a-z0-9._-]{0,120}-[0-9a-f]{40}$/;

// Đầu vào Owner: đúng https://github.com/<owner>/<repo>, không userinfo, cổng, tham số, nhánh hay tag.
export function parseRepoInput(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) fail("QUARANTINE_BODY", 400);
  const { repo_url: url, commit_sha: sha } = body;
  if (Object.keys(body).some((key) => !["repo_url", "commit_sha"].includes(key))) fail("QUARANTINE_BODY", 400);
  if (typeof sha !== "string" || !SHA.test(sha)) fail("QUARANTINE_SHA_INPUT", 400);
  if (typeof url !== "string" || url.length > 200) fail("QUARANTINE_URL", 400);
  const m = url.match(/^https:\/\/github\.com\/([^/?#@:\s]+)\/([^/?#@:\s]+?)(?:\.git)?\/?$/);
  if (!m || !OWNER.test(m[1]) || !REPO.test(m[2]) || [".", ".."].includes(m[2]) || m[2].endsWith(".git")) fail("QUARANTINE_URL", 400);
  const owner = m[1], repo = m[2];
  const slug = (owner + "-" + repo).toLowerCase().replace(/[^a-z0-9._-]/g, "-").replace(/^[^a-z0-9]+/, "x");
  return { owner, repo, sha, id: slug + "-" + sha, repo_url: `https://github.com/${owner}/${repo}` };
}

// ---- Tải ----
const BLOCKED = new net.BlockList();
for (const [addr, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4]]) BLOCKED.addSubnet(addr, bits, "ipv4");
// IPv6: chỉ nhận dải unicast toàn cầu 2000::/3 (danh sách cho phép), rồi loại các dải đặc biệt bên trong nó
// (Teredo/ORCHID/benchmark 2001::/23, tài liệu 2001:db8::/32 và 3fff::/20, 6to4 2002::/16). Ngoài 2000::/3
// (gồm ::, ::1, NAT64 64:ff9b::/96 và 64:ff9b:1::/48, ULA, link-local, multicast) đều bị chặn (OpenAI API rà 0b).
const GLOBAL6 = new net.BlockList();
GLOBAL6.addSubnet("2000::", 3, "ipv6");
for (const [addr, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]]) BLOCKED.addSubnet(addr, bits, "ipv6");

export function isPublicAddress(address, family) {
  const text = String(address ?? "");
  // IPv4 ánh xạ trong IPv6 (::ffff:a.b.c.d) kiểm như IPv4.
  const mapped = text.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i);
  if (mapped) return isPublicAddress(mapped[1], 4);
  const kind = net.isIP(text) === 6 ? "ipv6" : net.isIP(text) === 4 ? "ipv4" : null;
  if (!kind || (family !== undefined && String(family).replace("IPv", "") !== kind.slice(3))) return false;
  if (kind === "ipv6" && (/^::ffff:/i.test(text) || !GLOBAL6.check(text, "ipv6"))) return false;
  return !BLOCKED.check(text, kind);
}

// lookup ghim: chỉ hai host, mọi địa chỉ phân giải phải công khai.
export function pinnedLookup(resolve = dns.lookup) {
  return (hostname, options, callback) => {
    if (!QUARANTINE_HOSTS.includes(String(hostname).toLowerCase())) return callback(new QuarantineError("QUARANTINE_HOST"));
    resolve(hostname, { all: true, verbatim: true }, (error, list) => {
      if (error) return callback(new QuarantineError("QUARANTINE_NETWORK"));
      if (!Array.isArray(list) || !list.length || list.some((row) => !isPublicAddress(row.address, row.family))) {
        return callback(new QuarantineError("QUARANTINE_PRIVATE_ADDRESS"));
      }
      if (options?.all) return callback(null, list);
      return callback(null, list[0].address, list[0].family);
    });
  };
}

export function archiveStartUrl({ owner, repo, sha }) {
  return `https://codeload.github.com/${owner}/${repo}/tar.gz/${sha}`;
}

// Chặng hợp lệ: HTTPS, cổng 443, đúng một trong hai host, đúng repo và commit.
export function checkHop(raw, { owner, repo, sha }) {
  let url;
  try { url = new URL(raw); } catch { fail("QUARANTINE_REDIRECT"); }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:" || (url.port && url.port !== "443") || url.username || url.password
      || url.search || url.hash || !QUARANTINE_HOSTS.includes(host)) fail("QUARANTINE_REDIRECT");
  const want = host === "codeload.github.com" ? `/${owner}/${repo}/tar.gz/${sha}` : `/${owner}/${repo}/archive/${sha}.tar.gz`;
  if (url.pathname.toLowerCase() !== want.toLowerCase()) fail("QUARANTINE_REDIRECT");
  return url;
}

function defaultRequest(url, { lookup, signal }) {
  return new Promise((resolve, reject) => {
    // Agent riêng không proxy, không giữ kết nối; không cookie, không Authorization.
    const agent = new https.Agent({ keepAlive: false, maxSockets: 1 });
    const req = https.request(url, {
      method: "GET", agent, lookup, signal, servername: url.hostname, rejectUnauthorized: true,
      headers: { "User-Agent": "ao-quarantine", Accept: "application/x-gzip, application/octet-stream" },
    }, (res) => {
      const remote = res.socket?.remoteAddress;
      if (remote && !isPublicAddress(remote.replace(/^::ffff:/, ""), net.isIPv6(remote.replace(/^::ffff:/, "")) ? 6 : 4)) {
        res.destroy();
        reject(new QuarantineError("QUARANTINE_PRIVATE_ADDRESS"));
        return;
      }
      resolve({ status: res.statusCode, headers: res.headers, body: res });
    });
    req.on("error", (error) => reject(error instanceof QuarantineError ? error : new QuarantineError(signal?.aborted ? "QUARANTINE_TIMEOUT" : "QUARANTINE_NETWORK")));
    req.end();
  });
}

async function readCapped(body, cap, signal) {
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of body) {
      if (signal?.aborted) fail("QUARANTINE_TIMEOUT");
      size += chunk.length;
      if (size > cap) { body.destroy?.(); fail("QUARANTINE_TOO_LARGE"); }
      chunks.push(chunk);
    }
  } catch (error) {
    if (error instanceof QuarantineError) throw error;
    fail(signal?.aborted ? "QUARANTINE_TIMEOUT" : "QUARANTINE_NETWORK");
  }
  return Buffer.concat(chunks, size);
}

export async function fetchArchive(target, { request = defaultRequest, resolve = dns.lookup, timeoutMs = QUARANTINE_LIMITS.timeoutMs } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let url = checkHop(archiveStartUrl(target), target);
    const lookup = pinnedLookup(resolve);
    for (let hop = 0; ; hop++) {
      const res = await request(url, { lookup, signal: controller.signal });
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        res.body?.destroy?.();
        if (hop >= QUARANTINE_LIMITS.redirects) fail("QUARANTINE_REDIRECT");
        const next = res.headers?.location;
        if (typeof next !== "string") fail("QUARANTINE_REDIRECT");
        url = checkHop(new URL(next, url).href, target);
        continue;
      }
      if (res.status === 404) { res.body?.destroy?.(); fail("QUARANTINE_NOT_FOUND"); }
      if (res.status !== 200) { res.body?.destroy?.(); fail("QUARANTINE_HTTP"); }
      const declared = Number(res.headers?.["content-length"]);
      if (Number.isFinite(declared) && declared > QUARANTINE_LIMITS.compressed) { res.body?.destroy?.(); fail("QUARANTINE_TOO_LARGE"); }
      return await readCapped(res.body, QUARANTINE_LIMITS.compressed, controller.signal);
    }
  } finally { clearTimeout(timer); controller.abort(); }
}

// ---- Bung tar trong bộ nhớ ----
const BLOCK = 512;
const octal = (buf, from, len) => {
  const raw = buf.subarray(from, from + len);
  if (raw[0] & 0x80) fail("QUARANTINE_TAR");
  const text = raw.toString("latin1").replace(/\0.*$/s, "").trim();
  if (!text) return 0;
  if (!/^[0-7]+$/.test(text)) fail("QUARANTINE_TAR");
  return parseInt(text, 8);
};
const cstr = (buf, from, len) => {
  const raw = buf.subarray(from, from + len);
  const end = raw.indexOf(0);
  return raw.subarray(0, end < 0 ? raw.length : end).toString("utf8");
};
function checksumOk(header) {
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 32 : header[i];
  return sum === octal(header, 148, 8);
}
function parsePax(bytes) {
  const out = {};
  let at = 0;
  while (at < bytes.length) {
    const space = bytes.indexOf(0x20, at);
    if (space < 0) fail("QUARANTINE_TAR");
    const len = Number(bytes.subarray(at, space).toString("latin1"));
    if (!Number.isInteger(len) || len <= space - at || at + len > bytes.length || bytes[at + len - 1] !== 0x0a) fail("QUARANTINE_TAR");
    const record = bytes.subarray(space + 1, at + len - 1).toString("utf8");
    const eq = record.indexOf("=");
    if (eq <= 0) fail("QUARANTINE_TAR");
    out[record.slice(0, eq)] = record.slice(eq + 1);
    at += len;
  }
  return out;
}

const RESERVED_SEG = /^(?:\.|\.\.)$/;
// Đường dẫn trong archive: tương đối, không .., không NUL, không \, không ổ Windows, không ký tự điều khiển.
export function cleanEntryPath(raw) {
  if (typeof raw !== "string" || !raw || raw.length > 1024 || /[\0-\x1f\x7f\\:]/.test(raw) || raw.startsWith("/")) fail("QUARANTINE_PATH");
  const trimmed = raw.endsWith("/") ? raw.slice(0, -1) : raw;
  const parts = trimmed.split("/");
  if (parts.some((part) => !part || RESERVED_SEG.test(part) || part.length > 255)) fail("QUARANTINE_PATH");
  return parts;
}

const BINARY_EXT = /\.(?:png|jpe?g|gif|bmp|ico|icns|webp|avif|tiff?|psd|svgz|ttf|otf|woff2?|eot|pdf|zip|gz|tgz|bz2|xz|7z|rar|zst|tar|jar|war|class|exe|dll|so|dylib|o|a|lib|obj|bin|wasm|pyc|pyo|node|mp3|mp4|m4a|wav|ogg|flac|avi|mov|mkv|webm|sqlite|db|keystore|jks|dmg|iso|apk|ipa|deb|rpm|msi)$/i;
const isText = (name, bytes) => {
  if (BINARY_EXT.test(name)) return false;
  if (bytes.includes(0)) return false;
  try { new TextDecoder("utf-8", { fatal: true }).decode(bytes); return true; } catch { return false; }
};

// gz → tệp văn bản đã lọc. Mọi lỗi cấu trúc hoặc vượt trần loại cả archive.
export function unpackArchive(gz, { sha, redact = makeRedactor({}) } = {}) {
  if (!Buffer.isBuffer(gz) || gz.length > QUARANTINE_LIMITS.compressed) fail("QUARANTINE_TOO_LARGE");
  // Trần bung = min(150 MiB, 20 × cỡ nén + phần đầu tar của tối đa 2000 mục): không bao giờ giữ trong bộ nhớ
  // nhiều hơn mức tỷ lệ cho phép (OpenAI API rà 0b).
  const headerSlack = (QUARANTINE_LIMITS.entries + 2) * 4 * BLOCK;
  const ratioCap = QUARANTINE_LIMITS.ratio * gz.length + headerSlack;
  const outCap = Math.min(QUARANTINE_LIMITS.unpacked, ratioCap);
  let tar;
  try { tar = gunzipSync(gz, { maxOutputLength: outCap }); }
  catch (error) {
    const tooBig = error?.code === "ERR_BUFFER_TOO_LARGE" || error instanceof RangeError;
    fail(!tooBig ? "QUARANTINE_GZIP" : outCap < QUARANTINE_LIMITS.unpacked ? "QUARANTINE_RATIO" : "QUARANTINE_TOO_LARGE");
  }
  let content = 0;
  const files = [], seen = new Map();
  const skipped = { binary: 0, forbidden: 0, d213: 0, large: 0 };
  let omittedLicense = null;
  const noteOmittedLicense = (filePath, bytes) => {
    omittedLicense = strongerLicense(omittedLicense, classifyLicenseFile(filePath, bytes, true));
  };
  let entries = 0, top = null, topSeen = false, commit = null, pax = {}, longName = null, ended = false;
  for (let at = 0; at + BLOCK <= tar.length;) {
    const header = tar.subarray(at, at + BLOCK);
    if (header.every((byte) => byte === 0)) {
      const next = tar.subarray(at + BLOCK, at + 2 * BLOCK);
      if (next.length !== BLOCK || !next.every((byte) => byte === 0)) fail("QUARANTINE_TAR");
      ended = true;
      break;
    }
    if (!checksumOk(header)) fail("QUARANTINE_TAR");
    // Mọi header (kể cả pax g/x và GNU L) tính vào trần 2000 mục.
    if (++entries > QUARANTINE_LIMITS.entries) fail("QUARANTINE_ENTRIES");
    const type = String.fromCharCode(header[156] || 0x30);
    let size = octal(header, 124, 12);
    if (pax.size !== undefined) {
      if (!/^\d{1,12}$/.test(pax.size)) fail("QUARANTINE_TAR");
      size = Number(pax.size);
    }
    const dataStart = at + BLOCK, dataEnd = dataStart + size;
    if (dataEnd > tar.length) fail("QUARANTINE_TAR");
    const data = tar.subarray(dataStart, dataEnd);
    // Tỷ lệ bung tính trên byte nội dung của mọi mục (cả mục bị bỏ), không miễn cho archive nhỏ.
    content += size;
    if (content > QUARANTINE_LIMITS.ratio * gz.length) fail("QUARANTINE_RATIO");
    at = dataStart + Math.ceil(size / BLOCK) * BLOCK;
    if (type === "g") {
      const global = parsePax(data);
      if (global.comment !== undefined) commit = global.comment.trim();
      continue;
    }
    if (type === "x") { pax = parsePax(data); continue; }
    if (type === "L") { longName = data.toString("utf8").replace(/\0+$/, ""); continue; }
    const prefix = cstr(header, 345, 155);
    const name = pax.path ?? longName ?? (prefix ? prefix + "/" + cstr(header, 0, 100) : cstr(header, 0, 100));
    pax = {}; longName = null;
    if (type === "1" || type === "2") fail("QUARANTINE_LINK");
    if (["3", "4", "6", "7"].includes(type)) fail("QUARANTINE_SPECIAL");
    if (type !== "0" && type !== "5") fail("QUARANTINE_TAR");
    const parts = cleanEntryPath(name);
    if (top === null) top = parts[0];
    if (parts[0] !== top) fail("QUARANTINE_PATH");
    const rel = parts.slice(1);
    if (!rel.length) {
      if (type !== "5") fail("QUARANTINE_PATH");
      if (topSeen) fail("QUARANTINE_DUPLICATE");
      topSeen = true;
      continue;
    }
    const relPath = rel.join("/");
    // Trùng sau chuẩn hóa (NFC, không phân biệt hoa thường), kể cả tệp trùng tên thư mục.
    // Thư mục ngầm (tạo từ đường dẫn tệp) ghi "d", thư mục khai báo ghi "5", tệp ghi "0".
    const key = relPath.normalize("NFC").toLowerCase();
    const prior = seen.get(key);
    if (prior !== undefined && !(type === "5" && prior === "d")) fail("QUARANTINE_DUPLICATE");
    seen.set(key, type);
    for (let i = 1; i < rel.length; i++) {
      const dirKey = rel.slice(0, i).join("/").normalize("NFC").toLowerCase();
      const kind = seen.get(dirKey);
      if (kind === "0") fail("QUARANTINE_DUPLICATE");
      if (kind === undefined) seen.set(dirKey, "d");
    }
    if (type === "5") {
      if (size) fail("QUARANTINE_TAR");
      continue;
    }
    const base = rel.at(-1);
    if (!isText(base, data)) { skipped.binary++; noteOmittedLicense(relPath, data); continue; }
    if (data.length > QUARANTINE_LIMITS.textFile) { skipped.large++; noteOmittedLicense(relPath, data); continue; }
    let verdict;
    try {
      verdict = isForbiddenReviewPath(relPath, redact);
      if (!verdict.forbidden && leaks(data.toString("utf8"))) verdict = { forbidden: true, d213: true };
    } catch { fail("QUARANTINE_FILTER"); }
    if (verdict.reason === "filter_error") fail("QUARANTINE_FILTER");
    if (verdict.forbidden) {
      skipped[verdict.d213 ? "d213" : "forbidden"]++;
      noteOmittedLicense(relPath, data);
      continue;
    }
    files.push({ path: relPath.normalize("NFC"), bytes: Buffer.from(data) });
  }
  if (!ended) fail("QUARANTINE_TAR");
  // git archive của GitHub ghi mã commit vào pax global header: phải khớp đúng SHA đã ghim.
  if (commit !== sha) fail("QUARANTINE_COMMIT");
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { files, skipped, entries, tar_bytes: tar.length, gz_bytes: gz.length, omittedLicense };
}

// ---- Giấy phép ----
// Chỉ tệp giấy phép ở gốc được tính UNKNOWN, MIT hoặc ISC.
const LICENSE_FILE = /^(?:licen[cs]e|copying|unlicense|notice)(?=$|[_.\p{Pd}\p{Zs}])/iu;
const ROOT_LICENSE_FILE = /^(?:licen[cs]e|copying)(?:\.(?:txt|md|markdown))?$/i;
const LICENSE_TEXT_EXT = /\.(?:txt|md|markdown)$/i;
const LICENSE_CODE_EXT = /\.(?:js|mjs|cjs|ts|tsx|jsx|py|go|rs|java|c|h|cpp|cs|rb|php|sh|json|yml|yaml|toml)$/i;
const NESTED_LICENSE_SUFFIX = /^(?:(?:\p{Pd}[a-zA-Z0-9]+|\.[A-Z][A-Z0-9]*)(?:[.\p{Pd}][a-zA-Z0-9]+)*)?$/u;
const licensePath = (name) => name.normalize("NFKC").replace(/\p{Default_Ignorable_Code_Point}/gu, "");
export const STRONG_COPYLEFT = Object.freeze(["AGPL-3.0", "GPL", "UNKNOWN"]);
const AGPL_MARK = /AFFERO|AGPL/i;
const GPL_MARK = /GNU\s+GENERAL\s+PUBLIC\s+LICEN[CS]E|(?<![A-Za-z])GPL(?:v?[0-9]|(?![A-Za-z0-9]))/i;
const MIT_BODY = "Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the \"Software\"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions: The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software. THE SOFTWARE IS PROVIDED \"AS IS\", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.";
const ISC_BODY = "Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies. THE SOFTWARE IS PROVIDED \"AS IS\" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.";
const TEMPLATES = [["MIT", MIT_BODY, /^(?:the )?mit license(?: \(mit\))?$/i], ["ISC", ISC_BODY, /^(?:the )?isc license(?: \(iscl?\))?$/i]];
const norm = (text) => text.replace(/[ \t\n]+/g, " ").replace(/^ | $/g, "");
const COPYRIGHT_LINE = /^(?:copyright[ \t]+(?:\(c\)[ \t]*|©[ \t]*)?|\(c\)[ \t]*|©[ \t]*)\d{4}(?:[ \t]*[-–,][ \t]*\d{4})*(?:[ \t]*[-–][ \t]*present)?(?:,?[ \t]+(.{1,100}?))?\.?$/i;
const COPYRIGHT_NAME = /^(?:[a-z]\.[ \t]+)*[a-z0-9]+(?:[ \t&'-]+[a-z0-9]+)*(?:\.?,[ \t]+(?:inc|ltd|llc|llp|plc|corp|gmbh|co))?$/i;
const WORDY = /licen[cs]|permi|grant|prohibit|restrict|except|condition|commercial|forbid|personal|private|internal|evaluat|distribut|resal|requir|approv|authori[sz]|consent|nonprofit|research|educational|attribut|reserv|limit|without|confidential|transferable|gpl|\b(?:use|only|may|must|shall|not|no|fees?|sale|rights?|usage|subject|exports?|controls?|terms?|cam|chi|khong|phai|v\d+)\b/i;
function headOk(lines, title) {
  let first = true;
  for (const raw of lines) {
    const line = raw.replace(/^[ \t]+|[ \t]+$/g, "");
    if (!line) continue;
    if (first && title.test(line)) { first = false; continue; }
    first = false;
    const m = line.replace(/[ \t]+all rights reserved\.?$/i, "").match(COPYRIGHT_LINE);
    if (!m) return false;
    if (m[1]) {
      // Bỏ dấu Latin khi dò từ mang nghĩa điều khoản.
      const holder = m[1].normalize("NFD").replace(/([a-z])[\u0300-\u030c\u031b\u0323\u0327\u0328]+/gi, "$1")
        .replace(/[Đđ]/g, "d");
      if (!COPYRIGHT_NAME.test(holder) || WORDY.test(holder) || WORDY.test(holder.replace(/['-]/g, ""))) return false;
    }
  }
  return true;
}
function exactTemplate(text) {
  const lines = text.replace(/^\ufeff/, "").replace(/\r\n/g, "\n").split("\n");
  const start = lines.findIndex((line) => /^[ \t]*Permission(?:[ \t]|$)/.test(line));
  if (start < 0) return null;
  const flat = norm(lines.slice(start).join("\n"));
  for (const [name, body, title] of TEMPLATES) {
    if (flat === body && headOk(lines.slice(0, start), title)) return name;
  }
  return null;
}
function strongLicense(name, bytes, text = bytes.toString("utf8")) {
  // UTF-16 chỉ dùng để dò GPL và AGPL.
  if (bytes[0] === 0xff && bytes[1] === 0xfe) text = new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) text = new TextDecoder("utf-16be").decode(bytes);
  if (AGPL_MARK.test(name) || AGPL_MARK.test(text)) return "AGPL-3.0";
  if (GPL_MARK.test(name) || GPL_MARK.test(text)) return "GPL";
  return null;
}
const strongerLicense = (license, other) => STRONG_COPYLEFT.find((name) => name === license || name === other) ?? license;

function classifyLicenseFile(filePath, bytes, omitted = false) {
  const slash = filePath.lastIndexOf("/");
  const atRoot = slash === -1;
  const name = licensePath(filePath.slice(slash + 1));
  if (LICENSE_CODE_EXT.test(name)) return null;
  const namedGpl = /^licenses\//i.test(filePath) && /GPL/i.test(name);
  if (!namedGpl) {
    const stem = name.match(LICENSE_FILE);
    if (!stem) return null;
    const suffix = name.slice(stem[0].length).replace(LICENSE_TEXT_EXT, "");
    if (!atRoot && !NESTED_LICENSE_SUFFIX.test(suffix)) return null;
  }
  const text = bytes.toString("utf8");
  const strong = strongLicense(name, bytes, text) ?? (namedGpl ? "GPL" : null);
  if (strong || !atRoot) return strong;
  return (!omitted && ROOT_LICENSE_FILE.test(filePath) ? exactTemplate(text) : null) ?? "UNKNOWN";
}

export function detectLicense(files) {
  const found = new Set();
  for (const file of files) {
    const license = classifyLicenseFile(file.path, file.bytes);
    if (license) found.add(license);
  }
  if (!found.size) return "UNKNOWN";
  for (const strong of STRONG_COPYLEFT) if (found.has(strong)) return strong;
  return [...found].sort()[0];
}

// ---- Kho cách ly trên Windows: <dataDir>/projects/<id>/quarantine/<repo-id>/{manifest.json, blob.bin} ----
// Một tệp blob thay cho cây tệp: tránh tên thiết bị Windows, đường dài và quyền NTFS theo từng tệp.
const MANIFEST = "manifest.json", BLOB = "blob.bin";
const storeError = (error) => {
  if (error instanceof QuarantineError) throw error;
  fail("QUARANTINE_STORE");
};
// Mã dự án được kiểm (projectDataDir) TRƯỚC mọi truy cập đĩa; từng thư mục cha được kiểm không symlink/junction
// (realpath khớp), quyền và ACL. Chưa có kho (dự án chưa dùng K4) thì đọc trả null.
const root = (dataDir, projectId, create, opts) => {
  try { return projectDataDir(dataDir, String(projectId), "quarantine", { create, ...opts }); }
  catch (error) { if (!create && error?.code === "ENOENT") return null; return storeError(error); }
};

// Khóa kho theo dự án (tệp .lock tạo độc quyền): đếm, ghi, đổi tên, xóa và chọn đều nằm trong khóa, nên hai
// tiến trình không cùng vượt trần 5 repo. Mọi thao tác trong khóa chạy đồng bộ, xong trong vài giây; khóa hoặc
// thư mục tạm cũ hơn STALE_MS mới bị coi là mồ côi (app tắt đột ngột) và được dọn, nên không bao giờ xóa khóa
// của tiến trình đang chạy (OpenAI API rà 0b vòng 2).
const LOCK = ".lock";
export const STALE_MS = 10 * 60 * 1000;
const isStale = (full, now) => {
  const st = lstatSync(full, { throwIfNoEntry: false });
  return Boolean(st) && now - st.mtimeMs > STALE_MS;
};
function withLock(dir, run, { now = Date.now() } = {}) {
  const lock = path.join(dir, LOCK);
  let fd;
  for (let attempt = 0; fd === undefined; attempt++) {
    try { fd = openSync(lock, "wx", 0o600); }
    catch (error) {
      if (error?.code !== "EEXIST") storeError(error);
      // Khóa mồ côi quá hạn: bỏ một lần rồi thử lại; còn mới thì báo bận.
      if (attempt > 0 || !isStale(lock, now)) throw new QuarantineError("QUARANTINE_BUSY", 409);
      try { checkDataPath(lock, true); } catch (inner) { storeError(inner); }
      rmSync(lock, { force: true });
    }
  }
  let mine;
  try { mine = fstatSync(fd, { bigint: true }); closeSync(fd); return run(); }
  finally {
    // Chỉ xóa đúng tệp khóa mình tạo.
    const st = lstatSync(lock, { bigint: true, throwIfNoEntry: false });
    if (st && mine && st.ino === mine.ino && st.dev === mine.dev) rmSync(lock, { force: true });
  }
}

export function saveRepo(dataDir, projectId, target, unpacked, { now = () => new Date(), aclCheck } = {}) {
  // Đích đổi tên chỉ từ mã đã kiểm lại từ URL và SHA, không tin target.id truyền vào.
  const checked = parseRepoInput({ repo_url: target?.repo_url, commit_sha: target?.sha });
  if (checked.id !== target.id || !REPO_ID.test(checked.id)) fail("QUARANTINE_ID", 400);
  const dir = root(dataDir, projectId, true, aclCheck ? { aclCheck } : {});
  return withLock(dir, () => saveLocked(dir, checked, unpacked, now));
}

function saveLocked(dir, target, unpacked, now) {
  const existing = listRepoIds(dir);
  if (existing.includes(target.id)) fail("QUARANTINE_EXISTS");
  if (existing.length >= QUARANTINE_LIMITS.repos) fail("QUARANTINE_REPO_CAP");
  let offset = 0;
  const entries = unpacked.files.map((file) => {
    const row = { path: file.path, size: file.bytes.length, offset, sha256: createHash("sha256").update(file.bytes).digest("hex") };
    offset += file.bytes.length;
    return row;
  });
  const chunks = unpacked.files.map((file) => file.bytes);
  // Byte NUL tách mã giấy phép đã lọc khỏi nội dung tệp.
  const omittedCode = STRONG_COPYLEFT.indexOf(unpacked.omittedLicense) + 1;
  if (omittedCode) chunks.push(Buffer.from([0, omittedCode]));
  const blob = Buffer.concat(chunks);
  const manifest = {
    schema: 1, id: target.id, repo_url: target.repo_url, commit_sha: target.sha, fetched_at: now().toISOString(),
    license: strongerLicense(detectLicense(unpacked.files), unpacked.omittedLicense),
    files: entries, skipped: unpacked.skipped, entries: unpacked.entries,
    gz_bytes: unpacked.gz_bytes, tar_bytes: unpacked.tar_bytes, blob_sha256: createHash("sha256").update(blob).digest("hex"),
  };
  const tmp = path.join(dir, ".tmp-" + randomBytes(8).toString("hex"));
  try {
    mkdirSync(tmp, { mode: 0o700 });
    for (const [name, bytes] of [[BLOB, blob], [MANIFEST, Buffer.from(JSON.stringify(manifest))]]) {
      const fd = openSync(path.join(tmp, name), "wx", 0o600);
      try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
    }
    // Chỉ công bố thư mục hoàn tất.
    renameSync(tmp, path.join(dir, target.id));
  } catch (error) {
    rmSync(tmp, { recursive: true, force: true });
    storeError(error);
  }
  return summary(manifest);
}

function listRepoIds(dir) {
  return readdirSync(dir).filter((name) => REPO_ID.test(name)).sort();
}

const summary = (m) => ({
  id: m.id, repo_url: m.repo_url, commit_sha: m.commit_sha, fetched_at: m.fetched_at, license: m.license,
  files: m.files.length, skipped: m.skipped, bytes: m.files.reduce((sum, row) => sum + row.size, 0),
});

function readManifest(dir, id) {
  if (!REPO_ID.test(id)) fail("QUARANTINE_ID", 400);
  const repoDir = path.join(dir, id);
  try {
    checkDataPath(repoDir);
    const names = readdirSync(repoDir).sort();
    if (names.join("\n") !== [BLOB, MANIFEST].join("\n")) fail("QUARANTINE_STORE");
    const manifest = JSON.parse(readDataBytes(path.join(repoDir, MANIFEST), 4 * 1024 * 1024).toString("utf8"));
    if (manifest?.schema !== 1 || manifest.id !== id || !Array.isArray(manifest.files)) fail("QUARANTINE_STORE");
    // Manifest không được tin: id phải dựng lại đúng từ URL và SHA; các trường an toàn được tính lại khi đọc (readRepo).
    if (parseRepoInput({ repo_url: manifest.repo_url, commit_sha: manifest.commit_sha }).id !== id) fail("QUARANTINE_STORE");
    return { manifest, repoDir };
  } catch (error) { return storeError(error); }
}

export function listRepos(dataDir, projectId, opts = {}) {
  const dir = root(dataDir, projectId, false, opts.aclCheck ? { aclCheck: opts.aclCheck } : {});
  if (!dir) return [];
  return listRepoIds(dir).map((id) => {
    try { return summary(readManifest(dir, id).manifest); } catch { return { id, broken: true }; }
  });
}

// Đọc lại và kiểm từng hash trước khi nạp sang WSL.
// Manifest chỉ để hiển thị; mọi thứ quyết định an toàn được tính lại từ byte: hash, đường dẫn, bộ lọc tệp cấm và bí mật,
// và giấy phép (detectLicense trên chính các tệp). Sửa manifest không nâng được giấy phép hay lọt tệp bị lọc.
export function readRepo(dataDir, projectId, id, opts = {}) {
  const redact = opts.redact ?? makeRedactor({});
  const dir = root(dataDir, projectId, false, opts.aclCheck ? { aclCheck: opts.aclCheck } : {});
  if (!dir) fail("QUARANTINE_NOT_STORED", 404);
  const { manifest, repoDir } = readManifest(dir, id);
  let blob;
  try { blob = readDataBytes(path.join(repoDir, BLOB), QUARANTINE_LIMITS.unpacked); } catch (error) { storeError(error); }
  if (createHash("sha256").update(blob).digest("hex") !== manifest.blob_sha256) fail("QUARANTINE_STORE");
  let offset = 0;
  const files = manifest.files.map((row) => {
    if (row.offset !== offset || !Number.isSafeInteger(row.size) || row.size < 0) fail("QUARANTINE_STORE");
    const bytes = blob.subarray(offset, offset + row.size);
    offset += row.size;
    if (createHash("sha256").update(bytes).digest("hex") !== row.sha256) fail("QUARANTINE_STORE");
    if (typeof row.path !== "string" || row.path !== row.path.normalize("NFC")) fail("QUARANTINE_STORE");
    try { cleanEntryPath(row.path); } catch { fail("QUARANTINE_STORE"); }
    let verdict;
    try { verdict = isForbiddenReviewPath(row.path, redact); } catch { fail("QUARANTINE_FILTER"); }
    if (verdict.reason === "filter_error") fail("QUARANTINE_FILTER");
    if (verdict.forbidden || bytes.includes(0) || leaks(bytes.toString("utf8"))) fail("QUARANTINE_STORE");
    return { path: row.path, sha256: row.sha256, bytes };
  });
  const omittedLicense = STRONG_COPYLEFT[blob[offset + 1] - 1];
  if (offset !== blob.length && (offset + 2 !== blob.length || blob[offset] !== 0 || !omittedLicense)) {
    fail("QUARANTINE_STORE");
  }
  if (new Set(files.map((file) => file.path.toLowerCase())).size !== files.length) fail("QUARANTINE_STORE");
  return { ...summary(manifest), license: strongerLicense(detectLicense(files), omittedLicense),
    files: manifest.files.length, items: files };
}

export function removeRepo(dataDir, projectId, id, opts = {}) {
  const dir = root(dataDir, projectId, false, opts.aclCheck ? { aclCheck: opts.aclCheck } : {});
  if (!REPO_ID.test(id)) fail("QUARANTINE_ID", 400);
  if (!dir) fail("QUARANTINE_NOT_STORED", 404);
  return withLock(dir, () => {
    const target = path.join(dir, id);
    if (!lstatSync(target, { throwIfNoEntry: false })) fail("QUARANTINE_NOT_STORED", 404);
    try { checkDataPath(target); } catch (error) { storeError(error); }
    // Bỏ khỏi lựa chọn trước, rồi mới xóa: xóa dở thì repo vẫn không còn được chọn.
    const selected = readSelection(dir);
    if (selected.includes(id)) writeSelection(dir, selected.filter((rid) => rid !== id), new Date());
    rmSync(target, { recursive: true, force: true });
    return { id, removed: true };
  });
}

// Dọn phần dở dang của mọi dự án lúc khởi động: thư mục .tmp-*, tệp lựa chọn tạm, khóa mồ côi.
// Kho của từng dự án đi qua đúng chốt projectDataDir (không đi xuyên junction/symlink); mục cần xóa cũng được kiểm
// không phải reparse point trước khi xóa (OpenAI API rà 0b).
const SELECTION_TMP = /^selection\.json\.[0-9a-f]{12}\.tmp$/;
export function cleanupPartial(dataDir, { aclCheck, now = Date.now() } = {}) {
  const projects = path.join(dataDir, "projects");
  let removed = 0;
  for (const name of lstatSync(projects, { throwIfNoEntry: false })?.isDirectory() ? readdirSync(projects) : []) {
    let dir;
    try { dir = root(dataDir, name, false, aclCheck ? { aclCheck } : {}); } catch { continue; }
    if (!dir) continue;
    for (const entry of readdirSync(dir)) {
      const full = path.join(dir, entry);
      const isDir = /^\.tmp-[0-9a-f]{16}$/.test(entry);
      if (!isDir && !SELECTION_TMP.test(entry) && entry !== LOCK) continue;
      if (!isStale(full, now)) continue;
      try { checkDataPath(full, !isDir); } catch { continue; }
      rmSync(full, { recursive: isDir, force: true });
      removed++;
    }
  }
  return removed;
}

// Tải + bung + lọc + cất. fetch là tham số cho test.
export async function quarantineFetch(dataDir, projectId, body, { fetch = fetchArchive, now, aclCheck, redact } = {}) {
  const target = parseRepoInput(body);
  const dir = root(dataDir, projectId, true, aclCheck ? { aclCheck } : {});
  const ids = listRepoIds(dir);
  if (ids.includes(target.id)) fail("QUARANTINE_EXISTS");
  if (ids.length >= QUARANTINE_LIMITS.repos) fail("QUARANTINE_REPO_CAP");
  const gz = await fetch(target);
  const unpacked = unpackArchive(gz, { sha: target.sha, ...(redact ? { redact } : {}) });
  return saveRepo(dataDir, projectId, target, unpacked, { now, aclCheck });
}

// ---- Chọn tối đa 2 repo cho lượt lập kế hoạch ----
const SELECTION = "selection.json";
export function selectRepos(dataDir, projectId, ids, { now = () => new Date(), aclCheck } = {}) {
  if (!Array.isArray(ids) || ids.length > QUARANTINE_LIMITS.selected || new Set(ids).size !== ids.length
      || ids.some((id) => typeof id !== "string" || !REPO_ID.test(id))) fail("QUARANTINE_SELECT", 400);
  const dir = root(dataDir, projectId, true, aclCheck ? { aclCheck } : {});
  return withLock(dir, () => {
    const stored = listRepoIds(dir);
    for (const id of ids) {
      if (!stored.includes(id)) fail("QUARANTINE_NOT_STORED", 404);
      readManifest(dir, id);
    }
    writeSelection(dir, ids, now());
    return { ids };
  });
}

function writeSelection(dir, ids, at) {
  const file = path.join(dir, SELECTION);
  const tmp = file + "." + randomBytes(6).toString("hex") + ".tmp";
  try {
    writeFileSync(tmp, JSON.stringify({ ids, at: at.toISOString() }), { mode: 0o600, flag: "wx" });
    renameSync(tmp, file);
  } catch (error) { rmSync(tmp, { force: true }); storeError(error); }
}

function readSelection(dir) {
  const file = path.join(dir, SELECTION);
  if (!lstatSync(file, { throwIfNoEntry: false })) return [];
  let ids;
  try { ids = JSON.parse(readDataBytes(file, 4096).toString("utf8")).ids; } catch (error) { storeError(error); }
  if (!Array.isArray(ids) || ids.length > QUARANTINE_LIMITS.selected) fail("QUARANTINE_STORE");
  return ids.filter((id) => typeof id === "string" && REPO_ID.test(id));
}

export function selectedRepos(dataDir, projectId, opts = {}) {
  const dir = root(dataDir, projectId, false, opts.aclCheck ? { aclCheck: opts.aclCheck } : {});
  if (!dir) return [];
  // Repo đã xóa khỏi kho thì không còn được chọn.
  const stored = listRepoIds(dir);
  return readSelection(dir).filter((id) => stored.includes(id));
}

// ---- Nạp một chiều sang WSL qua stdin, root:root, ngoài /home/seat/work ----
export const QV_ROOT = "/var/lib/ao-quarantine", QV_VIEW = "/var/lib/ao-qview";
const LOAD_PY = String.raw`
import hashlib, json, os, re, shutil, stat, sys
BASE = '/var/lib/ao-quarantine'; VIEW = '/var/lib/ao-qview'
MAX = int(sys.argv[3]); SEG = re.compile(r'[^\x00-\x1f\x7f/\\:]{1,255}')
def fail(): print('{"ok":false}'); sys.exit(0)
def rootdir(p, mode):
    try: os.mkdir(p, mode)
    except FileExistsError: pass
    s = os.lstat(p)
    if not stat.S_ISDIR(s.st_mode) or s.st_uid != 0 or os.path.realpath(p) != p: raise ValueError()
    os.chmod(p, mode)
# Kho đang gắn trong phiên nào đó (mount namespace riêng) thì /proc/<pid>/mountinfo của phiên đó có điểm gắn VIEW:
# khi ấy không xóa, không nạp (OpenAI API rà 0b). Bình thường không xảy ra vì mỗi distro chỉ chạy một WO một lúc.
def view_in_use():
    want = VIEW.encode()
    for pid in os.listdir('/proc'):
        if not pid.isdigit(): continue
        try:
            with open('/proc/' + pid + '/mountinfo', 'rb') as fh:
                for line in fh:
                    f = line.split(b' ')
                    if len(f) > 4 and f[4] == want: return True
        except (FileNotFoundError, ProcessLookupError): continue
        except Exception: return True
    return False
def wipe(p):
    s = os.lstat(p)
    if stat.S_ISDIR(s.st_mode): shutil.rmtree(p)
    else: os.unlink(p)
tmp = None
try:
    mode, project, qtag = sys.argv[1], sys.argv[2], sys.argv[4]
    if (not re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,63}', project) or project.endswith('.plan')
            or not re.fullmatch(r'[0-9a-f]{16}|-', qtag) or mode not in ('load', 'unload')): raise ValueError()
    os.umask(0o022)
    rootdir(BASE, 0o700); rootdir(VIEW, 0o755)
    if os.listdir(VIEW) or view_in_use(): raise ValueError()
    proj = BASE + '/' + project
    rootdir(proj, 0o700)
    if mode == 'unload':
        for name in os.listdir(proj):
            if qtag == '-' or name in (qtag, '.' + qtag + '.tmp'): wipe(proj + '/' + name)
        print('{"ok":true}'); sys.exit(0)
    if qtag == '-': raise ValueError()
    # Phiên cũ hoặc phần dở của dự án là mồ côi: dọn trước khi nạp.
    for name in os.listdir(proj): wipe(proj + '/' + name)
    data = sys.stdin.buffer.read(MAX + 1)
    if len(data) > MAX: raise ValueError()
    nl = data.index(b'\n')
    head = json.loads(data[:nl].decode('utf-8')); body = memoryview(data)[nl + 1:]
    repos = head['repos']
    if not isinstance(repos, list) or not 1 <= len(repos) <= 2: raise ValueError()
    tmp = proj + '/.' + qtag + '.tmp'
    os.mkdir(tmp, 0o755)
    off = 0
    for i, repo in enumerate(repos, 1):
        rd = tmp + '/' + str(i)
        os.mkdir(rd, 0o755)
        for f in repo['files']:
            p, size, digest = f['path'], f['size'], f['sha256']
            parts = p.split('/')
            if (not isinstance(p, str) or len(p) > 1024 or not all(SEG.fullmatch(x) and x not in ('.', '..') for x in parts)
                    or not isinstance(size, int) or size < 0 or not re.fullmatch(r'[0-9a-f]{64}', digest)): raise ValueError()
            chunk = bytes(body[off:off + size]); off += size
            if len(chunk) != size or hashlib.sha256(chunk).hexdigest() != digest: raise ValueError()
            cur = rd
            for x in parts[:-1]:
                cur = cur + '/' + x
                try: os.mkdir(cur, 0o755)
                except FileExistsError: pass
                if not stat.S_ISDIR(os.lstat(cur).st_mode): raise ValueError()
            fd = os.open(cur + '/' + parts[-1], os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644)
            try:
                view = memoryview(chunk)
                while view: view = view[os.write(fd, view):]
                os.fchmod(fd, 0o644)
            finally: os.close(fd)
    if off != len(body): raise ValueError()
    os.rename(tmp, proj + '/' + qtag); tmp = None
    print('{"ok":true}')
except SystemExit: raise
except Exception:
    try:
        if tmp: shutil.rmtree(tmp)
    except Exception: pass
    fail()
`;
const LOAD_MAX = QUARANTINE_LIMITS.unpacked + 8 * 1024 * 1024;

async function rootPy(run, distro, args, input) {
  let r;
  try {
    r = await run(["-d", distro, "-u", "root", "--cd", "/", "-e", "/usr/bin/env", "-i", "/usr/bin/python3", "-I", "-S", "-c",
      LOAD_PY, ...args], { input, timeoutMs: 120000 });
  } catch { fail("QUARANTINE_LOAD"); }
  if (r?.code !== 0 || r.err || !/^\{"ok":true\}\r?\n?$/.test(String(r.out ?? ""))) fail("QUARANTINE_LOAD");
}

// repos: kết quả readRepo (đã kiểm hash). Lọc D-213 lại ngay trước khi truyền; lỗi lọc thì 0 byte sang WSL.
export async function loadQuarantine(run, distro, project, repos, { qtag = randomBytes(8).toString("hex"), redact = makeRedactor({}) } = {}) {
  if (!Array.isArray(repos) || !repos.length || repos.length > QUARANTINE_LIMITS.selected) fail("QUARANTINE_SELECT");
  const bodies = [];
  const head = { repos: repos.map((repo) => ({ files: repo.items.map((item) => {
    let bad;
    try { bad = isForbiddenReviewPath(item.path, redact).forbidden || leaks(item.bytes.toString("utf8")); }
    catch { fail("QUARANTINE_FILTER"); }
    if (bad) fail("QUARANTINE_FILTER");
    bodies.push(item.bytes);
    return { path: item.path, size: item.bytes.length, sha256: item.sha256 };
  }) })) };
  const input = Buffer.concat([Buffer.from(JSON.stringify(head) + "\n"), ...bodies]);
  if (input.length > LOAD_MAX) fail("QUARANTINE_TOO_LARGE");
  await rootPy(run, distro, ["load", project, String(LOAD_MAX), qtag], input);
  return qtag;
}

export async function unloadQuarantine(run, distro, project, qtag = "-") {
  await rootPy(run, distro, ["unload", project, String(LOAD_MAX), qtag], Buffer.alloc(0));
}

export const QUARANTINE_LOAD_PY = LOAD_PY;

// REPO_MAU.md: mỗi repo một dòng bảng "| repo_url | commit | giấy phép | dùng lại/học ý/bỏ | lý do |".
// Dự án đóng: repo GPL, AGPL hoặc chưa rõ giấy phép không được chọn dùng lại.
const REUSE = /dùng\s*lại|dung\s*lai|\breuse\b/i;
export function repoReuseViolations(text, repos) {
  const lines = String(text ?? "").split(/\r?\n/);
  return repos.filter((repo) => STRONG_COPYLEFT.includes(repo.license)).filter((repo) => lines.some((line) => {
    const cells = line.split("|").map((cell) => cell.trim());
    const at = cells.findIndex((cell) => cell.toLowerCase() === repo.repo_url.toLowerCase());
    return at >= 0 && cells.slice(at + 1).some((cell) => REUSE.test(cell) && !/không|khong|\bnot?\b/i.test(cell));
  })).map((repo) => repo.id);
}
