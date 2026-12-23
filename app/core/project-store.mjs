import { planTurnRule } from "./policy-rules.mjs";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, opendirSync, readFileSync,
  readSync, realpathSync, renameSync, unlinkSync, writeSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolvePowerShellExe } from "./api-keys.mjs";
import { buildHandoff, decisionText, HANDOFF_LIMIT, stageText, verifyHandoff, WO_STATUS_TEXT } from "./handoff.mjs";
import { hasForbiddenProjectName, hasTypedSecret, makeRedactor, redactForbiddenPaths, redactLog } from "./logfilter.mjs";
import { acceptanceManifestPath, canonicalJson, sha256Hex } from "./plan-gate.mjs";
import { REVIEW_FOCUS, validReviewReport, SCRUBBED } from "./plan-review.mjs";
import { PLAN_SIZES, raiseOnly, turnBudget } from "./plan-size.mjs";

export { WO_STATUS_TEXT };

const APP_ROOT = fileURLToPath(new URL("../../", import.meta.url));
// Windows có thể bỏ dấu cách cuối tên thư mục. Mã dự án không nhận dấu cách.
const PROJECT_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const NO_FOLLOW = constants.O_NOFOLLOW ?? 0;
const NONBLOCK = constants.O_NONBLOCK ?? 0;
const DEFAULT_REDACT = makeRedactor();
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const RECORD_LIMIT = 16 * 1024;
const WO_FILE_LIMIT = 2 * 1024 * 1024;
const WO_ENTRY_LIMIT = 2000;
const TIMING_FILE = "summary-timing.json";
const SUMMARY_CONFIG = "summary-config.json";
const ATTEMPTS_FILE = "summary-attempts.json";
const PLAN_INTAKE_FILE = "plan-intake.json";
const PLAN_K2_FILE = "plan-k2.jsonl";
const PLAN_K7_FILE = "plan-k7.jsonl";
const ACCEPTANCE_FILE = "plan-acceptance.json";
const PLAN_APPROVAL_FILE = "plan-approval.json";
const PLAN_TURNS_FILE = "plan-turns.jsonl";
// Chừa chỗ cho ký tự thoát JSON ở lượt K2 và K7 đủ độ dài.
const PLAN_K2_RECORD_LIMIT = 32 * 1024;
const PLAN_K7_RECORD_LIMIT = 384 * 1024;
const K7_KEYS = ["digest", "packet_sha256", "vendor", "turn_id", "verdict", "findings", "resolved"];
const APPROVAL_FIELDS = ["action", "old_digest", "new_digest", "version", "owner"];
const NONCE_BINDINGS = [...APPROVAL_FIELDS, "repo", "distro_identity", "session_sha256"];
const NONCE_TTL_MS = 10 * 60 * 1000;
const NONCE_LIMIT = 20;
const DECISION_LIMIT = 200;
const DESIGN_LIMIT = 50;
const RECEIPT_FIELDS = ["phase", "packet_sha256s", "criteria_sha256", "globs_sha256"];
const TURN_VENDORS = ["anthropic", "openai", "google"];
const TURN_PHASES = ["K2", "K36", "K7"];
const FILES = new Set(["events.jsonl", "decisions.jsonl", "state.json", "HANDOFF.md", "summary-cache.json",
  TIMING_FILE, SUMMARY_CONFIG, ATTEMPTS_FILE, PLAN_INTAKE_FILE, PLAN_K2_FILE, PLAN_K7_FILE, PLAN_APPROVAL_FILE, ACCEPTANCE_FILE, PLAN_TURNS_FILE]);
export const SUMMARY_INTERVAL_MS = 60_000;
const WINDOWS = process.platform === "win32";
const STAT = { bigint: true, throwIfNoEntry: false };
const ACL_TIMEOUT_MS = 2000;
const ACL_BATCH_TIMEOUT_MS = 5000;
const ACL_TTL_MS = 60_000;
const ACL_CACHE_LIMIT = 256;
const ACL_CACHE = new WeakMap();
const ADMINISTRATORS = "S-1-5-32-544";
const SYSTEM = "S-1-5-18";
const SID = /^S-1(?:-[0-9]+){2,17}$/u;
// Quyền chỉ thực thi/đi qua thư mục và đồng bộ không cấp quyền đọc hay ghi.
const ACL_EXECUTE_AND_SYNCHRONIZE = 0x100020;
// ADD_FILE, ADD_SUBDIRECTORY, DELETE_CHILD, DELETE, WRITE_DAC, WRITE_OWNER, GENERIC_ALL, GENERIC_WRITE.
const ACL_PARENT_MUTATION = 0x500d_0046;
// Trả một mảng, mỗi đường dẫn một phần tử, đúng thứ tự đã gửi.
const ACL_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$sidType = [Security.Principal.SecurityIdentifier]
$user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$targets = ConvertFrom-Json -InputObject $env:ORCHESTRA_ACL_TARGETS
$result = @(
  foreach ($target in $targets) {
    $acl = Microsoft.PowerShell.Security\Get-Acl -LiteralPath $target
    $raw = [Security.AccessControl.RawSecurityDescriptor]::new($acl.GetSecurityDescriptorBinaryForm(), 0)
    if ($null -eq $raw.DiscretionaryAcl) { throw 'Missing DACL' }
    $rules = @(
      foreach ($ace in $raw.DiscretionaryAcl) {
        $kind = $ace.AceType.ToString()
        if ($kind -notin @('AccessAllowed', 'AccessDenied')) { throw 'Unsupported ACE' }
        @{
          sid = $ace.SecurityIdentifier.Value
          type = if ($kind -eq 'AccessAllowed') { 'Allow' } else { 'Deny' }
          rights = [BitConverter]::ToUInt32([BitConverter]::GetBytes([int]$ace.AccessMask), 0)
        }
      }
    )
    @{ user = $user; owner = $acl.GetOwner($sidType).Value; rules = $rules }
  }
)
ConvertTo-Json -Compress -Depth 5 -InputObject $result
`;
const ACL_COMMAND = Buffer.from(ACL_SCRIPT, "utf16le").toString("base64");

function readWindowsAcls(dirs, timeout) {
  const exe = resolvePowerShellExe();
  if (!exe) throw unsafe();
  const result = spawnSync(exe, ["-NoProfile", "-NonInteractive", "-EncodedCommand", ACL_COMMAND], {
    env: { SystemRoot: process.env.SystemRoot ?? "C:\\Windows", PSModulePath: path.join(path.dirname(exe), "Modules"),
      ORCHESTRA_ACL_TARGETS: JSON.stringify(dirs) }, encoding: "utf8",
    windowsHide: true, timeout, maxBuffer: 1024 * 1024, stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.error || result.status !== 0) throw unsafe();
  const rows = JSON.parse(result.stdout);
  if (!Array.isArray(rows) || rows.length !== dirs.length) throw unsafe();
  return rows.map((row) => ({ status: 0, stdout: JSON.stringify(row) }));
}

const readWindowsAcl = (dir, timeout) => readWindowsAcls([dir], timeout)[0];

const aclKey = (dir, isParent, stat) => JSON.stringify([WINDOWS ? dir.toLowerCase() : dir, isParent,
  String(stat.dev), String(stat.ino), String(stat.birthtimeNs), String(stat.ctimeNs)]);

// Mỗi lần mở PowerShell mất khoảng nửa giây và chặn cả app, nên hỏi quyền của mọi mục chưa có trong cache trong một
// lần. Mỗi mục vẫn qua checkWindowsAcl (cùng luật, cùng khóa cache, kiểm lại định danh sau khi đọc). Hỏi gộp hỏng thì
// bỏ kết quả gộp: từng mục tự đọc lại và tự từ chối.
function warmWindowsAcls(readAcl, items, readMany) {
  const entries = ACL_CACHE.get(readAcl);
  const missing = items.filter(({ dir, stat, isParent }) =>
    !(entries?.get(aclKey(dir, isParent, stat))?.expiresAt > performance.now()));
  if (missing.length < 2) return;
  let rows;
  try { rows = readMany(missing.map(({ dir }) => dir), ACL_BATCH_TIMEOUT_MS); }
  catch { return; }
  missing.forEach(({ dir, stat, isParent }, index) => {
    // Mục bị từ chối đã nằm trong cache; lần kiểm thật ngay sau đó sẽ ném lỗi.
    try { checkWindowsAcl(() => rows[index], dir, stat, isParent, readAcl); } catch { /* xem trên */ }
  });
}

// Kiểm quyền nhiều đường dẫn đã có, dùng chung luật và cache với ProjectStore. parent: thư mục cha của thư mục dữ liệu,
// chỉ cấm quyền sửa.
export function checkWindowsAcls(targets, parent = "", { readAcl = readWindowsAcl, readMany = readWindowsAcls } = {}) {
  const items = targets.map((dir) => {
    const stat = lstatSync(dir, STAT);
    if (!stat || stat.isSymbolicLink()) throw unsafe();
    return { dir, stat, isParent: dir === parent };
  });
  warmWindowsAcls(readAcl, items, readMany);
  // Hỏi gộp mất nửa giây: mục đã có sẵn trong cache cũng có thể bị thay trong lúc đó, nên lấy lại định danh của mọi mục
  // rồi mới dùng kết quả (OpenAI API rà V1.22.1).
  const checked = items.map(({ dir, stat, isParent }) => {
    const current = lstatSync(dir, STAT);
    if (!current || !sameFile(stat, current) || stat.ctimeNs !== current.ctimeNs) throw unsafe();
    checkWindowsAcl(readAcl, dir, current, isParent);
    return { dir, stat: current };
  });
  // Mục đọc riêng lẻ ở vòng trên cũng tốn thời gian: đối chiếu cả lượt lần cuối.
  for (const { dir, stat } of checked) {
    const current = lstatSync(dir, STAT);
    if (!current || !sameFile(stat, current) || stat.ctimeNs !== current.ctimeNs) throw unsafe();
  }
}

function checkWindowsAcl(readAcl, dir, stat, isParent = false, cacheFor = readAcl) {
  if (stat.ino === 0n) throw unsafe();
  let entries = ACL_CACHE.get(cacheFor);
  if (!entries) ACL_CACHE.set(cacheFor, entries = new Map());
  const key = aclKey(dir, isParent, stat);
  const cached = entries.get(key);
  if (cached && cached.expiresAt > performance.now()) {
    if (!cached.allowed) throw unsafe();
    return;
  }

  let acl;
  try {
    const result = readAcl(dir, ACL_TIMEOUT_MS);
    if (result?.error || result?.status !== 0 || typeof result.stdout !== "string") throw unsafe();
    acl = JSON.parse(result.stdout);
  } catch {
    throw unsafe();
  }
  if (!object(acl) || !matches(SID, acl.user) || !matches(SID, acl.owner) || !Array.isArray(acl.rules)
      || !acl.rules.every((rule) => object(rule) && matches(SID, rule.sid)
        && (rule.type === "Allow" || rule.type === "Deny")
        && Number.isInteger(rule.rights) && rule.rights >= 0 && rule.rights <= 0xFFFFFFFF)) throw unsafe();

  const current = lstatSync(dir, STAT);
  if (!current || !sameFile(stat, current) || stat.ctimeNs !== current.ctimeNs) throw unsafe();
  const trusted = new Set([acl.user, SYSTEM, ADMINISTRATORS]);
  const deniedRights = isParent ? ACL_PARENT_MUTATION : ~ACL_EXECUTE_AND_SYNCHRONIZE;
  // Tính cả ACE inherit-only vì quyền này có thể áp cho mục mới.
  const allowed = trusted.has(acl.owner) && acl.rules.every(({ sid, type, rights }) =>
    type === "Deny" || (rights & deniedRights) === 0 || trusted.has(sid));
  entries.delete(key);
  if (entries.size >= ACL_CACHE_LIMIT) entries.delete(entries.keys().next().value);
  entries.set(key, { allowed, expiresAt: performance.now() + ACL_TTL_MS });
  if (!allowed) throw unsafe();
}
const SOURCES = Object.freeze({
  wo: "wo", review: "wo", decision: "owner_confirmation", stage: "project_registry",
  quota: "limits", budget: "budget", question: "project_registry", error: "app",
});
const COMPLETE = new Set(["ready", "ready_backlog", "ready_unreviewed", "merged"]);
const EMPTY_STATE = Object.freeze({
  seen_event_id: null, stage: null, stage_started_at: null, size: null,
  plan_revision: null, est_days: null, risks: null,
});
export class ProjectStoreUnavailable extends Error {
  constructor() {
    super("Không thể mở kho dữ liệu dự án an toàn.");
  }
}
const unsafe = () => new ProjectStoreUnavailable();
const matches = (re, value) => typeof value === "string" && re.test(value) && !/[\r\n\u2028\u2029]$/.test(value);
const positiveInt = (value) => Number.isSafeInteger(value) && value > 0;
const sameFile = (a, b) => a.ino !== 0n && a.dev === b.dev && a.ino === b.ino;
const isTimestamp = (value) => typeof value === "string" && Number.isFinite(Date.parse(value))
  && new Date(value).toISOString() === value;
const object = (value) => value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
function hasKeys(value, keys) {
  if (!object(value)) return false;
  const actual = Object.keys(value);
  return actual.length === keys.length && actual.every((key) => keys.includes(key));
}
const k2RoundNumber = (round) => positiveInt(round) && round <= 3;
function recordLimit(name) {
  if (name === PLAN_K2_FILE) return PLAN_K2_RECORD_LIMIT;
  if (name === PLAN_K7_FILE) return PLAN_K7_RECORD_LIMIT;
  return RECORD_LIMIT;
}
const parse = (bytes) => {
  try { return JSON.parse(UTF8.decode(bytes)); } catch { return null; }
};

function validList(value, min, max, validate) {
  return Array.isArray(value) && value.length >= min && value.length <= max && Array.from(value).every(validate);
}

const validCommit = (sha) => matches(/^[a-f0-9]{40}$/, sha);
const acceptanceFields = ["digest", "phase", "tests_sha256", "at"];
function validAcceptanceRow(row, fields) {
  return hasKeys(row, [...acceptanceFields, ...fields]) && matches(DIGEST, row.digest)
    && matches(/^GD[1-9][0-9]?$/, row.phase) && matches(DIGEST, row.tests_sha256) && isTimestamp(row.at);
}

function validPin(row) {
  return validAcceptanceRow(row, ["wo_id", "head", "files", "manifest_sha256"])
    && matches(ID, row.wo_id) && validCommit(row.head) && matches(DIGEST, row.manifest_sha256)
    && validList(row.files, 1, 500, (file, i) => hasKeys(file, ["path", "sha256"])
      && typeof file.path === "string" && file.path.isWellFormed() && !/[\\\x00-\x1f\x7f]/u.test(file.path)
      && !file.path.split("/").some((p) => !p || p === "." || p === "..")
      && (!i || row.files[i - 1].path < file.path) && matches(DIGEST, file.sha256))
    && row.files.find((f) => f.path === acceptanceManifestPath(row.phase))?.sha256 === row.manifest_sha256
    && sha256Hex(canonicalJson(row.files)) === row.tests_sha256;
}

function validRed(row) {
  const ids = new Set();
  return validAcceptanceRow(row, ["main_sha", "snapshot_sha", "manifest_sha256", "cases"])
    && validCommit(row.main_sha) && validCommit(row.snapshot_sha) && matches(DIGEST, row.manifest_sha256)
    && validList(row.cases, 1, 20000, (item) => {
      if (!hasKeys(item, ["case_id", "status"])) return false;
      if (item.case_id === null) return item.status === "PASS";
      if (!matches(/^[A-Z][A-Z0-9-]{1,39}$/, item.case_id) || ids.has(item.case_id)) return false;
      ids.add(item.case_id);
      return item.status === "PASS" || item.status === "FAIL";
    }) && row.cases.some((item) => item.status === "FAIL");
}

function validGreen(row) {
  return validAcceptanceRow(row, ["wo_id", "head", "snapshot_sha"])
    && matches(ID, row.wo_id) && validCommit(row.head) && validCommit(row.snapshot_sha);
}

function validPlanChange({ action, old_digest, new_digest, version }) {
  if (!matches(DIGEST, new_digest) || !positiveInt(version)) return false;
  if (action === "approve") return version === 1 && old_digest === null;
  return action === "approve-change" && version > 1 && matches(DIGEST, old_digest) && old_digest !== new_digest;
}

function matchesActive({ action, old_digest, version }, active) {
  if (action === "design") return old_digest === active?.digest && version === active?.version;
  return old_digest === (active?.digest ?? null) && version === (active?.version ?? 0) + 1;
}

function approvalTime(now = Date.now()) {
  if (now instanceof Date) return now.getTime();
  if (isTimestamp(now)) return Date.parse(now);
  return Number.isSafeInteger(now) ? new Date(now).getTime() : NaN;
}

function canMarkTurn(previous, next) {
  return (previous === "reserved" && (next === "opened" || next === "failed"))
    || (previous === "opened" && (next === "failed" || next === "done"));
}

function countTurns(cycle, latest) {
  const rows = [...latest.values()].filter((row) => row.cycle === cycle);
  // Lượt API không tính vào trần lượt: nó theo trần tiền (A29 E2).
  const seats = rows.filter((row) => row.channel !== "api");
  const by_phase = { K2: 0, K36: 0, K7: 0 };
  const by_vendor = { anthropic: 0, openai: 0, google: 0 };
  for (const { phase, vendor } of seats) {
    by_phase[phase]++;
    by_vendor[vendor]++;
  }
  return { cycle, rows, total: seats.length, by_phase, by_vendor };
}

function checkOwner(stat, mask) {
  if (!WINDOWS && (stat.uid !== BigInt(process.getuid()) || (stat.mode & mask))) throw unsafe();
}

function checkDir(dir, stat, canonical = true) {
  if (!stat?.isDirectory() || stat.isSymbolicLink()
      || (canonical && path.relative(dir, realpathSync.native(dir)))) throw unsafe();
}

function isInside(dir, parent) {
  const rel = path.relative(parent, dir);
  return rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
}

function checkRoot(dir, canonical = true) {
  const root = lstatSync(dir, STAT);
  checkDir(dir, root, canonical);
  if (canonical && (isInside(dir, APP_ROOT) || (!WINDOWS && isInside(dir, "/home/seat/work")))) throw unsafe();
  for (let parent = dir; ; parent = path.dirname(parent)) {
    const stat = parent === dir ? root : lstatSync(parent, STAT);
    checkDir(parent, stat, false);
    // Chỉ kiểm quyền thay mục ở thư mục cha trực tiếp. Các cấp trên thuộc đường dẫn hệ thống đã thiết lập của Owner.
    if (!WINDOWS && parent === path.dirname(dir)
        && ((stat.uid !== root.uid && stat.uid !== 0n) || ((stat.mode & 0o022n) && !(stat.mode & 0o1000n)))) {
      throw unsafe();
    }
    const git = path.join(parent, ".git");
    const marker = lstatSync(git, STAT);
    if (marker && (!marker.isDirectory() || lstatSync(path.join(git, "HEAD"), STAT))) {
      throw unsafe();
    }
    if (parent === path.dirname(parent)) break;
  }
  checkOwner(root, 0o022n);
  return root;
}

function checkFile(file, stat) {
  if (!stat?.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n
      || path.relative(file, realpathSync.native(file))) throw unsafe();
  checkOwner(stat, 0o077n);
}

function writeAll(fd, bytes) {
  for (let offset = 0; offset < bytes.length;) {
    const count = writeSync(fd, bytes, offset, bytes.length - offset);
    if (count <= 0) throw unsafe();
    offset += count;
  }
}

// Hai cổng hiện hành cùng phải giữ nguyên chữ. Khi bộ lọc lỗi, bỏ cả bản ghi.
export function isCleanProjectText(value, redact = DEFAULT_REDACT, maxBytes = 4096) {
  try {
    if (typeof value !== "string" || !value.trim() || !value.isWellFormed()
        || Buffer.byteLength(value) > maxBytes || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(value)) return false;
    const plain = value.normalize("NFKC").replace(/\p{Cf}/gu, "");
    const barePath = /(?:^|[^\p{L}\p{N}_.-])(?:\.env(?:\.[a-z0-9_-]+)?|\.(?:ssh|aws|azure)|secrets|credentials|vault|protect)(?=[\\/]|$|[\s"'\x60),:;\]}])/iu;
    return [value, plain].every((text) => !hasTypedSecret(text) && redactLog(text, DEFAULT_REDACT) === text
      && redactLog(text, redact) === text && redactForbiddenPaths(text, { pathField: true }) === text
      && !barePath.test(text) && !hasForbiddenProjectName(text));
  } catch {
    return false;
  }
}

// Che từng câu bị bộ lọc chặn, giữ các câu sạch. Kết quả luôn qua đúng bộ lọc của kho, không thì che cả đoạn.
export function scrubProjectText(value, redact = DEFAULT_REDACT, maxBytes = 4096) {
  if (typeof value !== "string" || !value.trim() || isCleanProjectText(value, redact, maxBytes)) return value;
  const out = value.split(/(?<=[.!?;])\s+|\n+/u).filter((part) => part.trim())
    .map((part) => (isCleanProjectText(part, redact, maxBytes) ? part : SCRUBBED))
    .filter((part, i, all) => part !== SCRUBBED || all[i - 1] !== SCRUBBED).join(" ");
  return isCleanProjectText(out, redact, maxBytes) ? out : SCRUBBED;
}

export class ProjectStore {
  #root;
  #identity;
  #redact;
  #readAcl;
  #loadProject;

  // Chỉ gọi từ lõi app với định danh/lớp đã đối chiếu từ sổ nguồn.
  constructor(dataDir, { project_id, distro_identity, data_class, redact = DEFAULT_REDACT,
    readAcl = WINDOWS ? readWindowsAcl : null, loadProject = null }) {
    if (!matches(PROJECT_ID, project_id) || RESERVED.test(project_id) || project_id.endsWith(".")
        || !matches(DIGEST, distro_identity) || !["PUBLIC", "INTERNAL_SANITIZED", "BUSINESS_CONFIDENTIAL"].includes(data_class)
        || typeof dataDir !== "string" || !path.isAbsolute(dataDir) || dataDir.split(/[\\/]/).includes("..")
        || (WINDOWS && !/^[a-z]:[\\/]$/i.test(path.parse(dataDir).root))
        || !isCleanProjectText(project_id, redact)) throw unsafe();
    try {
      const requested = path.resolve(dataDir);
      const before = checkRoot(requested, false);
      this.#root = realpathSync.native(requested);
      if (!sameFile(before, lstatSync(this.#root, { bigint: true }))) throw unsafe();
    } catch {
      throw unsafe();
    }
    this.#identity = { project_id, distro_identity, data_class };
    this.#redact = redact;
    this.#readAcl = readAcl ?? (WINDOWS ? readWindowsAcl : null);
    this.#loadProject = loadProject;
  }

  #clean = (value, maxBytes) => isCleanProjectText(value, this.#redact, maxBytes);

  #rootChain() {
    const root = checkRoot(this.#root);
    const chain = [[this.#root, root, 0o022n]];
    if (this.#readAcl) {
      const parent = path.dirname(this.#root);
      if (parent !== this.#root) {
        const stat = lstatSync(parent, STAT);
        checkDir(parent, stat);
        checkWindowsAcl(this.#readAcl, parent, stat, true);
        chain.unshift([parent, stat, null]);
      }
      checkWindowsAcl(this.#readAcl, this.#root, root);
      this.#verifyChain(chain);
    }
    return chain;
  }

  // Nạp trước cache quyền cho cả chuỗi thư mục bằng một lần hỏi; việc kiểm thật vẫn ở #rootChain và #directory.
  #warmAcl() {
    if (this.#readAcl !== readWindowsAcl) return;
    const projects = path.join(this.#root, "projects");
    const items = [];
    for (const dir of [path.dirname(this.#root), this.#root, projects, path.join(projects, this.#identity.project_id)]) {
      const stat = lstatSync(dir, STAT);
      if (!stat?.isDirectory()) break;
      items.push({ dir, stat, isParent: items.length === 0 });
    }
    warmWindowsAcls(this.#readAcl, items, readWindowsAcls);
  }

  #directory(create = false) {
    this.#warmAcl();
    const chain = this.#rootChain();
    let dir = this.#root;
    for (const name of ["projects", this.#identity.project_id]) {
      dir = path.join(dir, name);
      let stat = lstatSync(dir, STAT);
      if (!stat && !create) return null;
      if (!stat) {
        this.#verifyChain(chain);
        mkdirSync(dir, { mode: 0o700 });
        stat = lstatSync(dir, STAT);
      }
      checkDir(dir, stat);
      checkOwner(stat, 0o077n);
      chain.push([dir, stat, 0o077n]);
      if (this.#readAcl) {
        checkWindowsAcl(this.#readAcl, dir, stat);
        this.#verifyChain(chain);
      }
    }
    return { dir, chain };
  }

  #file(name, create = false) {
    if (!FILES.has(name)) throw unsafe();
    const directory = this.#directory(create);
    if (!directory) return null;
    const file = path.join(directory.dir, name);
    const stat = lstatSync(file, STAT);
    if (stat) checkFile(file, stat);
    return { ...directory, file, stat };
  }

  #verifyChain(chain) {
    for (const [dir, before, mask] of chain) {
      const current = lstatSync(dir, STAT);
      checkDir(dir, current);
      if (mask !== null) checkOwner(current, mask);
      if (!sameFile(before, current)) throw unsafe();
    }
  }

  #verifyFile({ chain, file }, expected) {
    this.#verifyChain(chain);
    const current = lstatSync(file, STAT);
    if (!expected && !current) return;
    checkFile(file, current);
    if (!expected || !sameFile(expected, current)) throw unsafe();
  }

  #verifyOpen(target, opened) {
    if (!opened.isFile() || opened.nlink !== 1n || (target.stat && !sameFile(opened, target.stat))) throw unsafe();
    checkOwner(opened, 0o077n);
    this.#verifyFile(target, opened);
  }

  #readFile(target, limit = Infinity) {
    if (!target?.stat || target.stat.size > limit) return null;
    let fd;
    try {
      fd = openSync(target.file, constants.O_RDONLY | NO_FOLLOW | NONBLOCK);
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
    try {
      const stat = fstatSync(fd, { bigint: true });
      this.#verifyOpen(target, stat);
      if (stat.size > limit) return null;
      if (limit === Infinity) return readFileSync(fd);
      let bytes = Buffer.allocUnsafe(Number(stat.size) + 1);
      let length = 0;
      while (length <= limit) {
        const count = readSync(fd, bytes, length, bytes.length - length);
        if (count === 0) return bytes.subarray(0, length);
        length += count;
        if (length === bytes.length && length <= limit) {
          const larger = Buffer.allocUnsafe(Math.min(limit + 1, length * 2));
          bytes.copy(larger);
          bytes = larger;
        }
      }
      return null;
    } finally {
      closeSync(fd);
    }
  }

  #read(name, limit) {
    return this.#readFile(this.#file(name), limit);
  }

  #atomic(name, contents) {
    const target = this.#file(name, true);
    const temp = { ...target, file: target.file + "." + randomUUID() + ".tmp", stat: null };
    const fd = openSync(temp.file, "wx", 0o600);
    let opened;
    try {
      try {
        opened = fstatSync(fd, { bigint: true });
        this.#verifyOpen(temp, opened);
        writeAll(fd, Buffer.isBuffer(contents) ? contents : Buffer.from(JSON.stringify(contents) + "\n"));
        fsyncSync(fd);
      } catch (error) {
        if (!opened) {
          try { opened = fstatSync(fd, { bigint: true }); }
          catch { /* Không có định danh từ fd thì giữ tệp, tránh xóa nhầm mục thế chỗ. */ }
        }
        throw error;
      } finally {
        closeSync(fd);
      }
      this.#verifyFile(target, target.stat);
      this.#verifyFile(temp, opened);
      renameSync(temp.file, target.file);
      this.#verifyFile(target, opened);
      if (!WINDOWS) {
        const dirFd = openSync(target.dir, constants.O_RDONLY | constants.O_DIRECTORY | NO_FOLLOW);
        try {
          this.#verifyChain(target.chain);
          if (!sameFile(fstatSync(dirFd, { bigint: true }), target.chain.at(-1)[1])) throw unsafe();
          fsyncSync(dirFd);
        } finally {
          closeSync(dirFd);
        }
      }
    } finally {
      try {
        if (opened && lstatSync(temp.file, STAT)) {
          this.#verifyFile(temp, opened);
          unlinkSync(temp.file);
        }
      } catch { /* Giữ lỗi ghi gốc nếu không dọn được tệp tạm. */ }
    }
  }

  #bound(value) {
    return object(value) && Object.entries(this.#identity).every(([key, field]) => value[key] === field);
  }

  #event(input) {
    if (!object(input) || typeof input.kind !== "string" || !Object.hasOwn(SOURCES, input.kind)
        || input.source_id !== SOURCES[input.kind]
        || Object.entries(this.#identity).some(([key, value]) => Object.hasOwn(input, key) && input[key] !== value)
        || !isTimestamp(input.at) || !this.#clean(input.actor, 128) || !this.#clean(input.summary)) return null;
    const { kind, source_id, at, actor, summary, ref, stage, status, run_index, decision_id } = input;
    if (!matches(ID, ref) || !this.#clean(ref, 128)) return null;
    if (kind === "stage" && !stageText(stage)) return null;
    if (kind === "wo" && (typeof status !== "string" || !Object.hasOwn(WO_STATUS_TEXT, status))) return null;
    const unindexedReview = kind === "review" && !positiveInt(run_index);
    if (unindexedReview && status !== undefined && !this.#clean(status, 128)) return null;
    return { kind, source_id, at, actor, summary, ref,
      ...(kind === "stage" ? { stage } : {}), ...(kind === "wo" ? { status } : {}),
      ...(kind === "review" && positiveInt(run_index) ? { run_index } : {}),
      ...(unindexedReview && status !== undefined ? { status } : {}),
      ...(kind === "decision" && positiveInt(decision_id) ? { decision_id } : {}) };
  }

  #decision(input) {
    if (!object(input) || input.source_id !== SOURCES.decision || !isTimestamp(input.at)
        || !matches(DIGEST, input.digest) || !matches(ID, input.ref) || !this.#clean(input.ref, 128)
        || ![input.windows_user, input.action, input.nonce, input.scope, input.typed].every((s) => this.#clean(s))) return null;
    const { source_id, at, windows_user, action, nonce, scope, ref, digest, typed } = input;
    return { source_id, at, windows_user, action, nonce, scope, ref, digest, typed };
  }

  #ledger(name, validate, { boundOnly = false } = {}) {
    const bytes = this.#read(name);
    const rows = [];
    let lastId = 0;
    let lastRowId = 0;
    let start = 0;
    let rejected = false;
    if (bytes) {
      for (let end; (end = bytes.indexOf(10, start)) !== -1; start = end + 1) {
        if (end > start && bytes[end - 1] === 0) continue; // Dấu app dùng để kết thúc dòng đã ghi dở.
        const row = parse(bytes.subarray(start, end));
        if (!object(row) || !positiveInt(row.id)) { rejected = true; continue; }
        if (boundOnly && !this.#bound(row)) { rejected = true; continue; }
        lastId = Math.max(lastId, row.id);
        if (end - start > recordLimit(name) || row.project_id !== this.#identity.project_id || !matches(DIGEST, row.distro_identity)
            || !["PUBLIC", "INTERNAL_SANITIZED", "BUSINESS_CONFIDENTIAL"].includes(row.data_class)
            || row.id <= lastRowId) { rejected = true; continue; }
        lastRowId = row.id;
        const data = this.#bound(row) ? validate(row) : null;
        const verified = data && { id: row.id, ...this.#identity, ...data };
        if (verified && Object.keys(row).length === Object.keys(verified).length
            && Object.entries(verified).every(([key, value]) => row[key] === value)) rows.push(verified);
        else rejected = true;
      }
      if (start < bytes.length) {
        const tail = parse(bytes.subarray(start));
        if (object(tail) && positiveInt(tail.id) && (!boundOnly || this.#bound(tail))) lastId = Math.max(lastId, tail.id);
      }
    }
    const incomplete = bytes !== null && start !== bytes.length;
    return { rows, lastId, exists: bytes !== null, incomplete, rejected: rejected || incomplete };
  }

  #append(name, ledger, data) {
    // App khóa một tiến trình theo dataDir. Đọc ID và ghi trong cùng lượt đồng bộ.
    const id = ledger.lastId + 1;
    const row = { id, ...this.#identity, ...data };
    const json = JSON.stringify(row);
    if (!positiveInt(id) || Buffer.byteLength(json) > recordLimit(name)) return null;
    const target = this.#file(name, true);
    const flags = constants.O_WRONLY | constants.O_APPEND | NO_FOLLOW | NONBLOCK;
    const fd = openSync(target.file, target.stat ? flags : flags | constants.O_CREAT | constants.O_EXCL, 0o600);
    try {
      this.#verifyOpen(target, fstatSync(fd, { bigint: true }));
      // Cô lập đuôi dở bằng một dòng JSON chắc chắn sai. Không sửa byte cũ.
      writeAll(fd, Buffer.from((ledger.incomplete ? "\x00\n" : "") + json + "\n"));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    return row;
  }

  intake() {
    const row = parse(this.#read(PLAN_INTAKE_FILE, RECORD_LIMIT));
    return this.#bound(row) && hasKeys(row, [...Object.keys(this.#identity), "revision", "goal_text", "at"])
      && positiveInt(row.revision) && this.#clean(row.goal_text, 4096) && isTimestamp(row.at) ? row : null;
  }

  writeIntake(input) {
    if (!hasKeys(input, ["goal_text"]) || !this.#clean(input.goal_text, 4096)) return null;
    const revision = (this.intake()?.revision ?? 0) + 1;
    if (!positiveInt(revision)) return null;
    const row = { ...this.#identity, revision, goal_text: input.goal_text, at: new Date().toISOString() };
    this.#atomic(PLAN_INTAKE_FILE, row);
    return row;
  }

  #validK2Question(question) {
    if (!hasKeys(question, ["id", "text", "options", "suggested"])) return false;
    const { id, text, options, suggested } = question;
    if (!matches(/^q[1-5]$/, id) || !this.#clean(id, 2) || !this.#clean(text, 500)
        || !validList(options, 2, 4, (option) => hasKeys(option, ["id", "text"])
          && matches(/^[a-d]$/, option.id) && this.#clean(option.id, 1) && this.#clean(option.text, 200))) return false;
    const ids = new Set(options.map((option) => option.id));
    return ids.size === options.length && ids.has(suggested) && this.#clean(suggested, 1);
  }

  #k2Round({ round, questions, understanding_draft: draft, at }) {
    if (!k2RoundNumber(round) || !isTimestamp(at)
        || !validList(questions, 1, 5, (question) => this.#validK2Question(question))
        || new Set(questions.map(({ id }) => id)).size !== questions.length
        || !hasKeys(draft, ["goal", "users", "tasks", "success", "limits", "assumptions"])
        || !this.#clean(draft.goal, 1000) || !this.#clean(draft.users, 500)
        || !this.#clean(draft.success, 1000) || !this.#clean(draft.limits, 1000)
        || !validList(draft.tasks, 3, 7, (task) => this.#clean(task, 300))
        || !validList(draft.assumptions, 0, 10, (assumption) => this.#clean(assumption, 300))) return null;
    return { type: "round", round, questions, understanding_draft: draft, at };
  }

  #k2Answer({ round, answers, at }) {
    if (!k2RoundNumber(round) || !isTimestamp(at) || !object(answers)) return null;
    const entries = Object.entries(answers);
    if (entries.length < 1 || entries.length > 5 || !entries.every(([id, option]) =>
      matches(/^q[1-5]$/, id) && this.#clean(id, 2) && matches(/^[a-d]$/, option) && this.#clean(option, 1))) return null;
    return { type: "answer", round, answers, at };
  }

  #answersLatest(row, rounds, answers) {
    const latest = rounds.at(-1);
    return latest?.round === row.round && answers.length < rounds.length
      && hasKeys(row.answers, latest.questions.map(({ id }) => id))
      && latest.questions.every(({ id, options }) => options.some((option) => option.id === row.answers[id]));
  }

  #k2Ledger() {
    const ledger = this.#ledger(PLAN_K2_FILE, (row) => {
      if (row.type === "round") return this.#k2Round(row);
      if (row.type === "answer") return this.#k2Answer(row);
      return null;
    }, { boundOnly: true });
    const rounds = [];
    const answers = [];
    for (const row of ledger.rows) {
      if (row.type === "round" && row.round === rounds.length + 1 && rounds.length === answers.length) rounds.push(row);
      if (row.type === "answer" && this.#answersLatest(row, rounds, answers)) answers.push(row);
    }
    return { ledger, rounds, answers };
  }

  k2() {
    const { rounds, answers } = this.#k2Ledger();
    return { rounds, answers };
  }

  appendK2Round(input) {
    if (!hasKeys(input, ["round", "questions", "understanding_draft"])) return null;
    const row = this.#k2Round({ ...input, at: new Date().toISOString() });
    if (!row) return null;
    const { ledger, rounds, answers } = this.#k2Ledger();
    if (row.round !== rounds.length + 1 || rounds.length !== answers.length) return null;
    return this.#append(PLAN_K2_FILE, ledger, row);
  }

  appendK2Answer(input) {
    if (!hasKeys(input, ["round", "answers"])) return null;
    const row = this.#k2Answer({ ...input, at: new Date().toISOString() });
    if (!row) return null;
    const { ledger, rounds, answers } = this.#k2Ledger();
    return this.#answersLatest(row, rounds, answers) ? this.#append(PLAN_K2_FILE, ledger, row) : null;
  }

  // plan_version: phiên bản đã duyệt lúc giữ lượt; không có nghĩa là chưa duyệt bản nào.
  #turn({ cycle, vendor, phase, turn_id, state, at, size, plan_version, channel }) {
    if ((channel !== undefined && channel !== "api") || !(plan_version === undefined || positiveInt(plan_version)) || !(size === null || (PLAN_SIZES.includes(size) && this.#clean(size, 6))) || !positiveInt(cycle) || !TURN_VENDORS.includes(vendor) || !this.#clean(vendor, 9)
        || !TURN_PHASES.includes(phase) || !this.#clean(phase, 3)
        || !matches(ID, turn_id) || !this.#clean(turn_id, 64)
        || !["reserved", "opened", "failed", "done"].includes(state) || !this.#clean(state, 8)
        || !isTimestamp(at)) return null;
    return { type: "turn", cycle, vendor, phase, turn_id, state, at, size, ...(plan_version === undefined ? {} : { plan_version }), ...(channel ? { channel } : {}) };
  }

  #turnLedger() {
    const ledger = this.#ledger(PLAN_TURNS_FILE, (row) => this.#turn(row), { boundOnly: true });
    const latest = new Map();
    let latestCycle = null;
    for (const row of ledger.rows) {
      const previous = latest.get(row.turn_id);
      if (previous && (previous.cycle !== row.cycle || previous.vendor !== row.vendor || previous.phase !== row.phase || previous.plan_version !== row.plan_version || previous.channel !== row.channel
          || !canMarkTurn(previous.state, row.state))) continue;
      if (!previous && row.state !== "reserved") continue;
      latest.set(row.turn_id, row);
      latestCycle = Math.max(latestCycle ?? 0, row.cycle);
    }
    return { ledger, latest, latestCycle };
  }

  turns(cycle) {
    const { latest, latestCycle } = this.#turnLedger();
    const selected = cycle === undefined ? latestCycle : cycle;
    return selected === null ? null : countTurns(selected, latest);
  }

  reserveTurn(input) {
    if (!object(input)) return { ok: false, reason: "PLAN_TURN_INPUT" };
    const { cycle, vendor, phase, turn_id, size, channel } = input;
    const data = this.#turn({ cycle, vendor, phase, turn_id, state: "reserved", at: new Date().toISOString(), size, channel,
      plan_version: this.planApproval().active?.version });
    if (!data) return { ok: false, reason: "PLAN_TURN_INPUT" };
    const { ledger, latest, latestCycle } = this.#turnLedger();
    if (latest.has(turn_id)) return { ok: false, reason: "PLAN_TURN_DUPLICATE" };
    // Chu kỳ chỉ là chu kỳ mới nhất hoặc ngay sau nó; không mở lại chu kỳ cũ để lấy trần mới (Claude API rà A26-1d).
    if (cycle < (latestCycle ?? 1) || cycle > (latestCycle ?? 0) + 1) return { ok: false, reason: "PLAN_TURN_CYCLE" };
    // Cỡ của chu kỳ chỉ tăng (II-A4): lấy cỡ đã ghi, cỡ nhỏ hơn bị từ chối.
    let cycleSize = null;
    try {
      for (const row of latest.values()) if (row.cycle === cycle) cycleSize = raiseOnly(cycleSize, row.size ?? cycleSize);
      raiseOnly(cycleSize, size);
    } catch { return { ok: false, reason: "PLAN_TURN_SIZE_DOWN" }; }
    const budget = turnBudget(size, planTurnRule(this.#identity.project_id));
    const { total, by_phase } = countTurns(cycle, latest);
    if (channel !== "api" && total >= budget.total) return { ok: false, reason: "PLAN_TURN_TOTAL" };
    if (channel !== "api" && phase === "K7" && by_phase.K7 >= budget.k7_cap) return { ok: false, reason: "PLAN_TURN_K7_CAP" };
    if (channel !== "api" && phase !== "K7" && by_phase.K2 + by_phase.K36 >= budget.k2_k6_max) {
      return { ok: false, reason: "PLAN_TURN_K2_K6_MAX" };
    }
    const row = this.#append(PLAN_TURNS_FILE, ledger, data);
    return row ? { ok: true, row } : { ok: false, reason: "PLAN_TURN_RECORD" };
  }

  markTurn(turn_id, state) {
    if (!matches(ID, turn_id) || !["opened", "failed", "done"].includes(state)) return null;
    const { ledger, latest } = this.#turnLedger();
    const previous = latest.get(turn_id);
    if (!canMarkTurn(previous?.state, state)) return null;
    const data = this.#turn({ ...previous, state, at: new Date().toISOString() });
    return data ? this.#append(PLAN_TURNS_FILE, ledger, data) : null;
  }

  #validK7(report, latest, stored) {
    const turn = latest.get(report.turn_id);
    // Ghi báo cáo khi lượt đã mở, rồi mới chốt done. Dòng của lượt chưa done vẫn giữ mã lượt và số finding
    // (không ghi trùng), nhưng k7Reports chỉ trả báo cáo của lượt đã done. Lượt hỏng sau khi ghi không làm hỏng cả sổ.
    return turn?.phase === "K7" && (stored ? ["opened", "done", "failed"] : ["opened", "done"]).includes(turn.state) && turn.vendor === report.vendor
      && matches(DIGEST, report.digest) && matches(DIGEST, report.packet_sha256)
      && (report.focus === undefined || REVIEW_FOCUS.includes(report.focus))
      && validReviewReport(report, { stored })
      && report.findings.every(({ text, evidence }) => this.#clean(text, 1000)
        && (evidence === "" || this.#clean(evidence, 1000)))
      && report.resolved.every(({ reason, evidence }) => this.#clean(reason, 500) && this.#clean(evidence, 1000));
  }

  #k7Ledger() {
    const { latest } = this.#turnLedger();
    const ledger = this.#ledger(PLAN_K7_FILE, (row) => {
      if (!isTimestamp(row.at) || !this.#validK7(row, latest, true)) return null;
      const { digest, packet_sha256, vendor, turn_id, verdict, findings, resolved, at, focus } = row;
      return { digest, packet_sha256, vendor, turn_id, verdict, findings, resolved, at, ...(focus === undefined ? {} : { focus }) };
    }, { boundOnly: true });
    const used = new Set();
    const counters = new Map();
    ledger.rows = ledger.rows.filter(({ digest, turn_id, findings }) => {
      if (used.has(turn_id)) return false;
      const prefix = "F-" + digest.slice(0, 8) + "-";
      let last = counters.get(prefix) ?? 0;
      for (const { finding_id } of findings) {
        const n = Number(finding_id.slice(prefix.length));
        if (!finding_id.startsWith(prefix) || n <= last) return false;
        last = n;
      }
      counters.set(prefix, last);
      used.add(turn_id);
      return true;
    });
    return { ledger, latest, used, counters };
  }

  k7Reports() {
    const { ledger, latest } = this.#k7Ledger();
    return ledger.rows.filter(({ turn_id }) => latest.get(turn_id)?.state === "done");
  }

  // Người rà trích mã băm hay đường dẫn thì chỉ câu đó bị che. appendK7Report vẫn kiểm lại bằng đúng bộ lọc.
  scrubText(value) { return scrubProjectText(value, this.#redact, 256 * 1024); }

  appendK7Report(input) {
    if (!hasKeys(input, input?.focus === undefined ? K7_KEYS : [...K7_KEYS, "focus"])) return null;
    const { ledger, latest, used, counters } = this.#k7Ledger();
    if (used.has(input.turn_id) || !this.#validK7(input, latest, false)) return null;
    const prefix = "F-" + input.digest.slice(0, 8) + "-";
    const last = counters.get(prefix) ?? 0;
    // ID phải còn tham chiếu được trong resolved.
    if (last + input.findings.length > 999) return null;
    const findings = input.findings.map((finding, i) => ({ ...finding, finding_id: prefix + (last + i + 1) }));
    return this.#append(PLAN_K7_FILE, ledger, { ...input, findings, at: new Date().toISOString() });
  }

  #validNonce(row) {
    return hasKeys(row, [...NONCE_BINDINGS, "project", "nonce_sha256", "expires_at", "used_at"])
      && (validPlanChange(row) || (row.action === "design" && matches(DIGEST, row.new_digest)
        && row.old_digest === row.new_digest && positiveInt(row.version)))
      && row.project === this.#identity.project_id && row.distro_identity === this.#identity.distro_identity
      && matches(DIGEST, row.nonce_sha256) && matches(DIGEST, row.session_sha256)
      // Hash Git do app tính là SHA-256, bộ lọc chữ tự do chặn chuỗi dài này.
      && (matches(DIGEST, row.repo) || this.#clean(row.repo)) && this.#clean(row.owner)
      && isTimestamp(row.expires_at) && (row.used_at === null || isTimestamp(row.used_at));
  }

  #validDesign(row) {
    return hasKeys(row, ["digest", "version", ...RECEIPT_FIELDS, "owner", "at"])
      && matches(DIGEST, row.digest) && positiveInt(row.version) && matches(/^GD[0-9]{1,2}$/, row.phase)
      && validList(row.packet_sha256s, 1, 3, (hash) => matches(DIGEST, hash))
      && new Set(row.packet_sha256s).size === row.packet_sha256s.length
      && matches(DIGEST, row.criteria_sha256) && matches(DIGEST, row.globs_sha256)
      && this.#clean(row.owner) && isTimestamp(row.at);
  }

  planApproval() {
    const bytes = this.#read(PLAN_APPROVAL_FILE);
    if (bytes === null) return { active: null, nonces: [], decisions: [], designs: [] };
    const state = parse(bytes);
    const fields = ["active", "nonces", "decisions"];
    if (hasKeys(state, fields)) state.designs = [];
    else if (!hasKeys(state, [...fields, "designs"])) throw unsafe();
    const { active, nonces, decisions, designs } = state;
    if (!validList(designs, 0, DESIGN_LIMIT, (row) => this.#validDesign(row))
        || new Set(designs.map((row) => row.digest + row.phase)).size !== designs.length
        || !validList(nonces, 0, NONCE_LIMIT, (row) => this.#validNonce(row))
        || new Set(nonces.map((row) => row.nonce_sha256)).size !== nonces.length
        || !validList(decisions, 0, DECISION_LIMIT, (row, i) => hasKeys(row, [...APPROVAL_FIELDS, "at"])
          && validPlanChange(row) && isTimestamp(row.at) && this.#clean(row.owner)
          && (i === 0 || (decisions[i - 1].new_digest === row.old_digest && decisions[i - 1].version + 1 === row.version)))) {
      throw unsafe();
    }
    // Bản đang hiệu lực và quyết định cuối luôn được ghi cùng nhau.
    const last = decisions.at(-1);
    if (active === null) {
      if (last) throw unsafe();
    } else if (!hasKeys(active, ["digest", "version", "approved_at", "owner"]) || !last
        || active.digest !== last.new_digest || active.version !== last.version || active.approved_at !== last.at
        || active.owner !== last.owner || decisions.length !== Math.min(active.version, DECISION_LIMIT)) throw unsafe();
    return state;
  }

  designReceipt(digest, phase) {
    return this.planApproval().designs.find((row) => row.digest === digest && row.phase === phase) ?? null;
  }

  #acceptance() {
    const bytes = this.#read(ACCEPTANCE_FILE);
    if (bytes === null) return { pins: [], red: [], green: [] };
    const state = parse(bytes);
    if (!hasKeys(state, ["pins", "red", "green"]) || !validList(state.pins, 0, 50, validPin)
        || new Set(state.pins.map((row) => row.digest + row.phase)).size !== state.pins.length
        || !validList(state.red, 0, 50, validRed) || !validList(state.green, 0, 50, validGreen)) throw unsafe();
    return state;
  }

  #appendAcceptance(key, input, validate) {
    const state = this.#acceptance();
    if (!validate(input)) throw unsafe();
    if (key === "pins" && state.pins.some((row) => row.digest === input.digest && row.phase === input.phase)) {
      throw new Error("A26_PIN_DONE");
    }
    state[key] = [...state[key], input].slice(-50);
    this.#atomic(ACCEPTANCE_FILE, state);
    return input;
  }

  setAcceptancePin(row) { return this.#appendAcceptance("pins", row, validPin); }
  addRedReceipt(row) { return this.#appendAcceptance("red", row, validRed); }
  addGreenReceipt(row) { return this.#appendAcceptance("green", row, validGreen); }

  acceptancePin(digest, phase) {
    return this.#acceptance().pins.find((r) => r.digest === digest && r.phase === phase) ?? null;
  }

  redReceipt(digest, phase, tests_sha256) {
    return this.#acceptance().red.findLast((r) => r.digest === digest && r.phase === phase
      && r.tests_sha256 === tests_sha256) ?? null;
  }

  greenReceipt(digest, phase, wo_id, head, tests_sha256) {
    return this.#acceptance().green.findLast((r) => r.digest === digest && r.phase === phase
      && r.wo_id === wo_id && r.head === head && r.tests_sha256 === tests_sha256) ?? null;
  }

  // Lần xanh gần nhất của một WO trên bộ test đang ghim, bất kể head: chỉ để hiển thị, cổng merge vẫn kiểm đúng head.
  lastGreenAt(digest, phase, wo_id, tests_sha256) {
    return this.#acceptance().green.findLast((r) => r.digest === digest && r.phase === phase
      && r.wo_id === wo_id && r.tests_sha256 === tests_sha256)?.at ?? null;
  }

  issueApprovalNonce(input) {
    if (input.action === "design") throw new Error("PLAN_NONCE");
    return this.#issueNonce(input);
  }

  issueDesignNonce({ digest, ...bindings }) {
    return this.#issueNonce({ ...bindings, action: "design", old_digest: digest, new_digest: digest });
  }

  #issueNonce({ action, old_digest, new_digest, version, repo, distro_identity, session_sha256, owner, now }) {
    const state = this.planApproval();
    const expires = new Date(approvalTime(now) + NONCE_TTL_MS);
    if (!Number.isFinite(expires.getTime())) throw new Error("PLAN_NONCE");
    const nonce = randomBytes(32).toString("base64url");
    const row = { nonce_sha256: sha256Hex(nonce), action, old_digest, new_digest, version, project: this.#identity.project_id,
      repo, distro_identity, session_sha256, owner, expires_at: expires.toISOString(), used_at: null };
    if (!this.#validNonce(row) || !matchesActive(row, state.active)) throw new Error("PLAN_NONCE");
    state.nonces = [...state.nonces, row].slice(-NONCE_LIMIT);
    this.#atomic(PLAN_APPROVAL_FILE, state);
    return { nonce, expires_at: row.expires_at };
  }

  invalidateApprovalNonce(nonce) {
    if (!matches(/^[A-Za-z0-9_-]{43}$/, nonce)) return;
    const state = this.planApproval();
    const hash = sha256Hex(nonce);
    const row = state.nonces.find((entry) => entry.nonce_sha256 === hash);
    if (!row || row.used_at !== null) return;
    row.used_at = new Date().toISOString();
    this.#atomic(PLAN_APPROVAL_FILE, state);
  }

  #takeNonce({ nonce, now, ...bindings }, design) {
    const state = this.planApproval();
    if (!matches(/^[A-Za-z0-9_-]{43}$/, nonce)) throw new Error("PLAN_NONCE");
    const hash = sha256Hex(nonce);
    const row = state.nonces.find((entry) => entry.nonce_sha256 === hash);
    if (!row || row.used_at !== null) throw new Error("PLAN_NONCE");
    const time = approvalTime(now);
    const at = new Date(Number.isFinite(time) ? time : Date.now()).toISOString();
    row.used_at = at;
    if ((row.action === "design") !== design || !Number.isFinite(time) || time >= Date.parse(row.expires_at)
        || !matchesActive(row, state.active)
        || !NONCE_BINDINGS.every((key) => bindings[key] === row[key])) {
      this.#atomic(PLAN_APPROVAL_FILE, state);
      throw new Error("PLAN_NONCE");
    }
    return { state, row, at };
  }

  consumeApprovalNonce(input) {
    const { state, row, at } = this.#takeNonce(input, false);
    const { action, old_digest, new_digest, version, owner } = row;
    const decision = { action, old_digest, new_digest, version, owner, at };
    state.active = { digest: new_digest, version, approved_at: at, owner };
    state.decisions = [...state.decisions, decision].slice(-DECISION_LIMIT);
    this.#atomic(PLAN_APPROVAL_FILE, state);
    return decision;
  }

  consumeDesignNonce({ digest, receipt, ...bindings }) {
    const { state, row, at } = this.#takeNonce({ ...bindings, action: "design", old_digest: digest, new_digest: digest }, true);
    const design = { ...receipt, digest, version: row.version, owner: row.owner, at };
    if (!hasKeys(receipt, RECEIPT_FIELDS) || !this.#validDesign(design)) {
      this.#atomic(PLAN_APPROVAL_FILE, state);
      throw new Error("PLAN_NONCE");
    }
    if (state.designs.some((entry) => entry.digest === digest && entry.phase === design.phase)) {
      this.#atomic(PLAN_APPROVAL_FILE, state);
      throw new Error("PLAN_DESIGN_DONE");
    }
    state.designs = [...state.designs, design].slice(-DESIGN_LIMIT);
    this.#atomic(PLAN_APPROVAL_FILE, state);
    return design;
  }

  events() {
    return this.#ledger("events.jsonl", (event) => this.#event(event)).rows;
  }

  overviewActivity() {
    if (this.#loadProject && !this.#loadProject()) return null;
    const ledger = this.#ledger("events.jsonl", (event) => this.#event(event));
    const seen = this.#storedState()?.seen_event_id;
    return { identity: { ...this.#identity }, events: ledger.rows, seen: ledger.rows.some(({ id }) => id === seen)
      ? seen : null, verified: !ledger.rejected };
  }

  decisions() {
    const ledger = this.#ledger("decisions.jsonl", (decision) => this.#decision(decision));
    return ledger.exists ? ledger.rows : null;
  }

  appendEvent(input) {
    const data = this.#event(input);
    if (!data || data.kind === "decision") return null;
    const ledger = this.#ledger("events.jsonl", (event) => this.#event(event));
    const previous = ledger.rows.findLast((event) => {
      if (event.kind !== data.kind || event.ref !== data.ref) return false;
      if (data.kind === "wo") return true;
      if (data.kind === "review") {
        return data.run_index ? event.run_index === data.run_index
          : !event.run_index && event.status === data.status && event.summary === data.summary;
      }
      return event.at === data.at && event.stage === data.stage && event.actor === data.actor && event.summary === data.summary;
    });
    const repeated = previous && previous.status === data.status;
    const row = repeated ? previous : this.#append("events.jsonl", ledger, data);
    if (row && (data.kind === "stage" || (data.kind === "wo" && COMPLETE.has(data.status)))) this.#refreshHandoff();
    return row;
  }

  // resolveConfirmation là đường đọc hồ sơ Owner có thẩm quyền của app. Chỉ nhận kết quả đã xác minh từ đó.
  appendDecision(ref, resolveConfirmation) {
    if (!matches(ID, ref) || typeof resolveConfirmation !== "function") return null;
    const receipt = resolveConfirmation(ref, { ...this.#identity });
    if (!this.#bound(receipt) || receipt.ref !== ref) return null;
    const data = this.#decision(receipt);
    if (!data) return null;
    const ledger = this.#ledger("decisions.jsonl", (decision) => this.#decision(decision));
    const previous = ledger.rows.find(({ nonce }) => nonce === data.nonce);
    if (previous && JSON.stringify(this.#decision(previous)) !== JSON.stringify(data)) return null;
    const row = previous ?? this.#append("decisions.jsonl", ledger, data);
    if (!row) return null;
    const eventLedger = this.#ledger("events.jsonl", (event) => this.#event(event));
    const firstForRef = ledger.rows.find((entry) => entry.ref === ref)?.id ?? row.id;
    if (!eventLedger.rows.some((event) => event.kind === "decision"
        && (event.decision_id === row.id || (!event.decision_id && event.ref === ref && row.id === firstForRef)))) {
      const event = this.#event({ kind: "decision", source_id: SOURCES.decision, at: data.at,
        actor: "Chủ dự án", summary: decisionText(data.action), ref, decision_id: row.id });
      if (!event || !this.#append("events.jsonl", eventLedger, event)) return null;
    }
    this.#refreshHandoff();
    return row;
  }

  #storedState() {
    const stored = parse(this.#read("state.json", RECORD_LIMIT));
    if (!this.#bound(stored)) return null;
    const { seen_event_id, handoff } = stored;
    const validHandoff = this.#bound(handoff) && handoff.source_id === "project_store"
      && matches(DIGEST, handoff.revision) && matches(DIGEST, handoff.digest) && Object.keys(handoff).length === 6;
    return { seen_event_id, handoff: validHandoff ? handoff : null, size: PLAN_SIZES.includes(stored.size) ? stored.size : null };
  }

  state() {
    const events = this.events();
    const stage = events.findLast((event) => event.kind === "stage");
    const stored = this.#storedState();
    const seen = positiveInt(stored?.seen_event_id)
      && events.some(({ id }) => id === stored.seen_event_id) ? stored.seen_event_id : null;
    return { ...EMPTY_STATE, seen_event_id: seen, stage: stageText(stage?.stage), stage_started_at: stage?.at ?? null,
      size: stored?.size ?? null };
  }

  #writeState(state, handoff) {
    this.#atomic("state.json", { ...this.#identity, ...state, handoff: handoff ?? null });
  }

  setPlanSize(size) {
    const state = this.state();
    state.size = raiseOnly(state.size, size);
    if (!PLAN_SIZES.includes(state.size)) throw new Error("PLAN_SIZE_INPUT");
    this.#writeState(state, this.#storedState()?.handoff);
    return state;
  }

  // Mốc trả về phải do app ghi nhận trong phiên đọc; kho kiểm thêm sự kiện có thật và không lùi con trỏ.
  markSeen(id, returnedThrough) {
    if (!positiveInt(id) || !positiveInt(returnedThrough) || id > returnedThrough
        || !this.events().some((event) => event.id === id)) return false;
    const current = this.state();
    if (id <= (current.seen_event_id ?? 0)) return false;
    this.#writeState({ ...current, seen_event_id: id }, this.#storedState()?.handoff);
    return true;
  }

  #cache(key, lines) {
    if (!this.#bound(key) || !matches(DIGEST, key.revision) || !Array.isArray(lines)
        || !lines.length || lines.length > 10) return null;
    const ids = new Set(this.events().map(({ id }) => id));
    if (!lines.every((line) => object(line) && ids.has(line.event_id) && this.#clean(line.text, 1024))) return null;
    const safe = lines.map(({ text, event_id }) => ({ text, event_id }));
    if (!this.#clean(JSON.stringify(safe), RECORD_LIMIT)) return null;
    const value = { ...this.#identity, revision: key.revision, lines: safe };
    return Buffer.byteLength(JSON.stringify(value)) + 1 <= RECORD_LIMIT ? value : null;
  }

  writeSummaryCache(key, lines) {
    const value = this.#cache(key, lines);
    if (!value) return false;
    const digest = createHash("sha256").update(JSON.stringify(value)).digest("hex");
    if (Buffer.byteLength(JSON.stringify({ ...value, digest })) + 1 > RECORD_LIMIT) return false;
    this.#atomic("summary-cache.json", { ...value, digest });
    return true;
  }

  readSummaryCache(key) {
    if (!this.#bound(key) || !matches(DIGEST, key.revision)) return null;
    const value = parse(this.#read("summary-cache.json", RECORD_LIMIT));
    if (!this.#bound(value) || value.revision !== key.revision) return null;
    const safe = this.#cache(key, value.lines);
    if (!safe) return null;
    const digest = createHash("sha256").update(JSON.stringify(safe)).digest("hex");
    return value.digest === digest ? safe : null;
  }

  #summaryAttempts(now) {
    const target = this.#file(ATTEMPTS_FILE);
    if (!target?.stat) return [];
    const value = parse(this.#readFile(target, RECORD_LIMIT));
    if (!object(value) || value.project_id !== this.#identity.project_id || !Array.isArray(value.attempts)
        || !value.attempts.every((entry) => object(entry) && matches(DIGEST, entry.revision)
          && ["PUBLIC", "INTERNAL_SANITIZED", "BUSINESS_CONFIDENTIAL"].includes(entry.data_class) && positiveInt(entry.at))) throw unsafe();
    return value.attempts.filter(({ at }) => now - at < SUMMARY_INTERVAL_MS);
  }

  canOpenSummary(key, now) {
    return this.#bound(key) && matches(DIGEST, key.revision) && positiveInt(now)
      && !this.#summaryAttempts(now).some(({ revision, data_class }) => revision === key.revision && data_class === key.data_class);
  }

  reserveSummary(key, now) {
    if (!this.canOpenSummary(key, now)) return false;
    const { project_id, data_class, revision } = key;
    const attempts = [...this.#summaryAttempts(now), { revision, data_class, at: now }];
    const value = { project_id, attempts };
    if (Buffer.byteLength(JSON.stringify(value)) + 1 > RECORD_LIMIT) return false;
    this.#atomic(ATTEMPTS_FILE, value);
    return true;
  }

  #summaryTimings() {
    const value = parse(this.#read(TIMING_FILE, RECORD_LIMIT));
    return this.#bound(value) && Array.isArray(value.duration_ms) && value.duration_ms.length <= 20
      && value.duration_ms.every(positiveInt) ? value.duration_ms : [];
  }

  recordSummaryTiming(durationMs) {
    if (!positiveInt(durationMs)) return;
    const samples = this.#summaryTimings();
    if (samples.length < 20) this.#atomic(TIMING_FILE, { ...this.#identity, duration_ms: [...samples, durationMs] });
    const timeoutMs = summaryTimeoutFromSamples(samples.length === 20 ? samples : [...samples, durationMs]);
    if (timeoutMs) this.#atomic(SUMMARY_CONFIG, { ...this.#identity, timeout_ms: timeoutMs, evidence: TIMING_FILE });
  }

  summaryTimeout() {
    const config = parse(this.#read(SUMMARY_CONFIG, RECORD_LIMIT));
    if (!this.#bound(config) || config.evidence !== TIMING_FILE) return null;
    const expected = summaryTimeoutFromSamples(this.#summaryTimings());
    return config.timeout_ms === expected ? expected : null;
  }

  #currentHandoff() {
    const project = this.#loadProject ? this.#loadProject() : null;
    if (this.#loadProject && !project) return null;
    const activity = this.overviewActivity();
    const decisions = this.#ledger("decisions.jsonl", (decision) => this.#decision(decision));
    if (!activity?.verified || decisions.rejected) return null;
    const { events } = activity;
    return buildHandoff(this.#identity, {
      project, workOrders: project ? this.#workOrders(project.distro) : null,
      events, decisions: decisions.exists ? decisions.rows : null,
      stage: events.findLast(({ kind }) => kind === "stage")?.stage ?? null,
    }, this.#clean);
  }

  #workOrders(distro) {
    const dir = path.join(this.#root, "wo");
    const stat = lstatSync(dir, STAT);
    if (!stat) return null;
    checkDir(dir, stat);
    const chain = this.#rootChain();
    chain.push([dir, stat, 0o022n]);
    this.#verifyChain(chain);
    const names = [];
    const directory = opendirSync(dir);
    try {
      for (let entry; names.length < WO_ENTRY_LIMIT && (entry = directory.readSync());) names.push(entry.name);
      this.#verifyChain(chain);
      if (names.length === WO_ENTRY_LIMIT) return null;
    } finally {
      directory.closeSync();
    }
    const orders = [];
    for (const name of names.sort()) {
      if (!name.endsWith(".json")) continue;
      const ref = name.slice(0, -5);
      if (!matches(ID, ref)) continue;
      const file = path.join(dir, name);
      const entry = lstatSync(file, STAT);
      if (!entry?.isFile() || entry.nlink !== 1n) continue;
      const wo = parse(this.#readFile({ file, chain, stat: entry }, WO_FILE_LIMIT));
      if (wo?.wo_id !== ref || wo.project !== this.#identity.project_id || wo.distro !== distro
          || wo.distro_identity !== this.#identity.distro_identity
          || !Object.hasOwn(WO_STATUS_TEXT, wo.status)) continue;
      // Tiêu đề không qua bộ lọc thì bỏ tiêu đề của WO đó, không làm hỏng cả bản bàn giao (PL, rà A25-2).
      const title = wo.title != null && wo.title !== "" && this.#clean(wo.title, 512) ? wo.title : null;
      orders.push({ ref, title, status: wo.status });
    }
    return orders;
  }

  #refreshHandoff() {
    try {
      const next = this.#currentHandoff();
      if (next) this.#atomic("HANDOFF.md", next.bytes);
      this.#writeState(this.state(), next?.metadata ?? null);
    } catch {
      try { this.#writeState(this.state(), null); }
      catch { /* Sổ đã ghi. readHandoff vẫn kiểm lại bản bàn giao với nguồn hiện hành. */ }
    }
  }

  readHandoff() {
    try {
      return verifyHandoff(this.#read("HANDOFF.md", HANDOFF_LIMIT),
        this.#storedState()?.handoff, this.#currentHandoff());
    } catch {
      return null;
    }
  }
}

export function summaryTimeoutFromSamples(samples) {
  if (samples.length !== 20 || !samples.every((sample) => positiveInt(sample) && sample <= 0x3fff_ffff)) return null;
  return 2 * samples.toSorted((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1];
}
