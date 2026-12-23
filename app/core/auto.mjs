// A22: sổ phiếu (<dataDir>/auto/) và bộ điều phối tự Chạy / tự Merge theo docs/AMENDMENTS_A22.md.
import { projectPolicy, reviewerBanned, reviewerConflict, reviewerRule, reviewPairOk, writerBanned } from "./policy-rules.mjs";
import { randomBytes, randomUUID } from "node:crypto";
import { appendFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { a24Enabled, atomicWrite } from "./dash.mjs";
import { hasTypedSecret, makeRedactor, redactLog } from "./logfilter.mjs";
import { planTicketStop, turnStopAt } from "./plan-gate.mjs";
import { groupOf, reviewersOfRun, vendorsOf, vendorsOfRun, writerSeats } from "./vendor.mjs";
import { VENDORS } from "./wo-rotation.mjs";
import { canRestartAudit, checkWoSpec } from "./wo.mjs";
import {
  AUTO_DEFAULTS, autoDefaults, AUTO_DIFF_LIMITS, BATCH_DIFF_LIMIT, BATCH_DIFF_REDACTED_MSG, BATCH_PROMPT_LIMIT, ID_RE,
  NO_INDEPENDENT_REVIEWER_MSG, SHA_RE, SHA256_RE, TEST_REPORT_LIMIT, TEST_STATUSES,
  assertAutoWoHash, autoError, autoWriteAllowed, buildAuditPacket, buildBatchReviewPrompt, checkAutoMerge, checkAutoRun,
  checkBatchDiffWithinLimit, checkC06Evidence, checkConfirmedSeatPair, checkOverageAckForAccount,
  classifyDiffPaths, cloneApprovedWo, compareAutoTests, discoverBaseTestAssets, discoverBaseTestAssetsAsync,
  evaluateQuotaReading, extractLocalFileRefs, extractPackageTestScripts, gateResult, goodCounts,
  hasBlockingFindings, hasPlanBlockingFindings, hashWoSpec, integer, isBaseTestAsset, isCleanAutoText, isHardDenyDiffContent,
  isHardDenyGlob, isHardDenyPath, isTestAssetPath, isTestConfigPath, isTestHelperCandidate, isWideGlob,
  keysAre, matches, mediumAllowed, normalizeQuotaFloor, normalizeTicketSpec, object, outsideAutoScope, parseAutoAuditReport,
  parseWindowsReport, policyStandard, prepareBatchReviewPrompt, resolveReviewerVendors, resolveWriterVendors,
  seatVendorsForAuto, sha256Hex, updateFindingLedger,
  validNonA19aConfirm, validOverageAck, validTicket, validateWindowsReport, verifyProvenance, autoTestResult, aoBacklogOk,
} from "./auto-policy.mjs";

export {
  AUTO_DEFAULTS, AUTO_DIFF_LIMITS, BATCH_DIFF_LIMIT, BATCH_DIFF_REDACTED_MSG, BATCH_PROMPT_LIMIT,
  NO_INDEPENDENT_REVIEWER_MSG, SHA256_RE, TEST_REPORT_LIMIT,
  autoError, autoTestResult, autoWriteAllowed, buildAuditPacket, buildBatchReviewPrompt, checkAutoMerge,
  checkAutoRun, checkBatchDiffWithinLimit, checkC06Evidence, checkConfirmedSeatPair, checkOverageAckForAccount,
  classifyDiffPaths, cloneApprovedWo, compareAutoTests, discoverBaseTestAssets, discoverBaseTestAssetsAsync,
  evaluateQuotaReading, extractLocalFileRefs, extractPackageTestScripts, hasBlockingFindings, hashWoSpec,
  isBaseTestAsset, isCleanAutoText, isHardDenyDiffContent, isHardDenyGlob, isHardDenyPath, isTestAssetPath,
  isTestConfigPath, isTestHelperCandidate, isWideGlob, normalizeQuotaFloor, normalizeTicketSpec,
  parseAutoAuditReport, parseWindowsReport, policyStandard, prepareBatchReviewPrompt, resolveReviewerVendors,
  resolveWriterVendors, seatVendorsForAuto, sha256Hex,
  updateFindingLedger, validNonA19aConfirm, validOverageAck, validTicket, validateWindowsReport, verifyProvenance,
};

const STOP = "AUTO_STOPPED";
const BASELINE_CHANGED = "A26_BASELINE_CHANGED";
const MAX_TIMER = 2147483647;
const MAX_DURATION_MS = 720 * 60 * 60 * 1000;
const projectKey = (ticket) => ticket.distro.toLowerCase() + "/" + ticket.project;

function raceAbort(promise, signal) {
  const p = Promise.resolve(promise);
  if (!signal) return p;
  if (signal.aborted) {
    p.catch(() => {});
    return Promise.reject(signal.reason ?? autoError(STOP));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? autoError(STOP));
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (val) => { signal.removeEventListener("abort", onAbort); resolve(val); },
      (err) => { signal.removeEventListener("abort", onAbort); reject(err); },
    );
  });
}

export const autoRef = (id) => {
  if (!matches(ID_RE, id)) throw autoError("AUTO_TICKET");
  return "refs/heads/auto/" + id;
};

function testLog(tests) {
  if (!object(tests)) return null;
  const allowed = ["base", "pass1", "pass2", "head", "main", "merged", "windows"];
  return Object.fromEntries(Object.entries(tests).filter(([key]) => allowed.includes(key))
    .map(([key, value]) => [key, key === "windows" ? (value === "đạt" ? "đạt" : "chưa chạy")
      : {
        status: TEST_STATUSES.includes(value?.status) ? value.status : "không đọc được",
        total: value?.counts?.tests ?? null, skipped: value?.counts?.skipped ?? null,
        todo: value?.counts?.todo ?? null,
      }]));
}

function initialState(ticket) {
  const wos = {};
  for (const wo of ticket.wos) {
    wos[wo.wo_id] = {
      status: "pending", reviews_used: 0, writers: [], findings: [], audit: null,
      last_head: null, last_base: null, last_diff_hash: null, hold_reasons: [],
      admit: null, group_commit: null,
    };
  }
  return {
    id: ticket.id, status: "open", base_main: null, group_head: null,
    commits: [], started_wos: [], consecutive_failed: 0, tx_intent: null,
    wos, candidate: null, splits: [], run_account_ids: Object.keys(ticket.overage_acks),
  };
}

export class AutoStore {
  #dir;
  #real;
  #redact;

  constructor(dataDir, { redact = makeRedactor() } = {}) {
    this.#dir = path.join(dataDir, "auto");
    mkdirSync(this.#dir, { recursive: true, mode: 0o700 });
    this.#real = path.join(realpathSync(dataDir), "auto");
    this.#redact = redact;
  }

  get redact() {
    return this.#redact;
  }

  #checkDir() {
    if (!lstatSync(this.#dir).isDirectory() || realpathSync(this.#dir) !== this.#real) {
      throw autoError("AUTO_STORE");
    }
  }

  #file(id, suffix) {
    if (!matches(ID_RE, id)) throw autoError("AUTO_STORE");
    this.#checkDir();
    const file = path.join(this.#dir, id + suffix);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1)) throw autoError("AUTO_STORE");
    return file;
  }

  #metaFile(name) {
    this.#checkDir();
    const file = path.join(this.#dir, name);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1)) throw autoError("AUTO_STORE");
    return file;
  }

  exists(id) {
    try {
      return Boolean(lstatSync(this.#file(id, ".json"), { throwIfNoEntry: false }));
    } catch { return false; }
  }

  create(spec, { now = Date.now(), policy = null } = {}) {
    const ticket = normalizeTicketSpec(spec, { now, redact: this.#redact, policy });
    const file = this.#file(ticket.id, ".json");
    if (lstatSync(file, { throwIfNoEntry: false })) throw autoError("AUTO_EXISTS");
    atomicWrite(file, ticket);
    atomicWrite(this.#file(ticket.id, ".state.json"), initialState(ticket));
    return structuredClone(ticket);
  }

  get(id) {
    try {
      const file = this.#file(id, ".json");
      if (lstatSync(file).size > 512 * 1024) return null;
      const ticket = JSON.parse(readFileSync(file, "utf8"));
      return validTicket(ticket) && ticket.id === id ? ticket : null;
    } catch {
      return null;
    }
  }

  getState(id) {
    const ticket = this.get(id);
    if (!ticket) return null;
    try {
      const file = this.#file(id, ".state.json");
      if (lstatSync(file).size > 2 * 1024 * 1024) return null;
      const state = JSON.parse(readFileSync(file, "utf8"));
      if (!object(state) || state.id !== id || !Array.isArray(state.commits) || !object(state.wos)) return null;
      return state;
    } catch (error) {
      if (error.code === "ENOENT") {
        const fresh = initialState(ticket);
        atomicWrite(this.#file(id, ".state.json"), fresh);
        return fresh;
      }
      return null;
    }
  }

  saveState(id, state) {
    if (!object(state) || state.id !== id) throw autoError("AUTO_STORE");
    atomicWrite(this.#file(id, ".state.json"), state);
  }

  listTickets() {
    this.#checkDir();
    const out = [];
    for (const file of readdirSync(this.#dir).sort()) {
      if (!file.endsWith(".json") || file.endsWith(".state.json") || file.endsWith(".windows.json")
          || file.startsWith("_")) continue;
      const id = file.slice(0, -5);
      if (!matches(ID_RE, id)) continue;
      const ticket = this.get(id);
      const state = ticket ? this.getState(id) : null;
      if (ticket && state) out.push({ ticket, state });
    }
    return out;
  }

  listOpenTickets() {
    return this.listTickets().filter(({ state }) => !["closed", "merged"].includes(state.status));
  }

  updateOverageAck(id, ack) {
    const ticket = this.get(id);
    if (!ticket || !validOverageAck(ack, id)) throw autoError("AUTO_OVERAGE_ACK");
    ticket.overage_acks = { ...ticket.overage_acks, [ack.account_id]: ack };
    atomicWrite(this.#file(id, ".json"), ticket);
    return structuredClone(ticket);
  }

  invalidateOverageAck(id, accountId) {
    const ticket = this.get(id);
    if (!ticket || !Object.hasOwn(ticket.overage_acks, accountId)) return ticket;
    const next = { ...ticket.overage_acks };
    delete next[accountId];
    ticket.overage_acks = next;
    atomicWrite(this.#file(id, ".json"), ticket);
    return structuredClone(ticket);
  }

  append(id, { event, at, wo = null, conditions = [], commit = null, diff_hash = null,
    writers = [], reviewer = null, reviewer_vendor = null, reviewer_model = null, tests = null, tx_intent = null }) {
    // Nội dung biến động đi qua redactLog, chặn lỗi lọc và không ghi stdout của test.
    let safe;
    try {
      const encoded = JSON.stringify({ event, wo, conditions });
      const filtered = redactLog(encoded, this.#redact);
      safe = JSON.parse(filtered);
    } catch {
      throw autoError("AUTO_SECRET_FILTER");
    }
    const line = JSON.stringify({
      at: new Date(at).toISOString(), ...safe,
      commit: matches(SHA_RE, commit) ? commit : null,
      ...(matches(SHA256_RE, diff_hash) ? { diff_hash } : {}),
      writers: Array.isArray(writers) ? writers.filter((name) => VENDORS.includes(name)) : [],
      reviewer: VENDORS.includes(reviewer) ? reviewer : null,
      ...(VENDORS.includes(reviewer_vendor) ? { reviewer_vendor } : {}),
      ...(typeof reviewer_model === "string" && reviewer_model ? { reviewer_model } : {}),
      tests: testLog(tests),
      ...(object(tx_intent) ? { tx_intent } : {}),
    }) + "\n";
    appendFileSync(this.#file(id, ".jsonl"), line, { mode: 0o600 });
  }

  history(id, { tolerateTail = true } = {}) {
    let content;
    try { content = readFileSync(this.#file(id, ".jsonl"), "utf8"); }
    catch (error) { if (error.code === "ENOENT") return []; throw error; }
    if (!content) return [];
    const hasTrailingNewline = content.endsWith("\n");
    if (!hasTrailingNewline && !tolerateTail) throw autoError("AUTO_JOURNAL");
    const cut = hasTrailingNewline ? content.slice(0, -1) : content.slice(0, Math.max(0, content.lastIndexOf("\n")));
    if (!cut) return [];
    try {
      return cut.split("\n").map((line) => JSON.parse(line));
    } catch {
      throw autoError("AUTO_JOURNAL");
    }
  }

  repairJournalTail(id) {
    const file = this.#file(id, ".jsonl");
    let content;
    try { content = readFileSync(file, "utf8"); }
    catch (error) { if (error.code === "ENOENT") return false; throw error; }
    if (!content || content.endsWith("\n")) return false;
    const idx = content.lastIndexOf("\n");
    const kept = idx >= 0 ? content.slice(0, idx + 1) : "";
    if (kept) kept.slice(0, -1).split("\n").forEach((line) => JSON.parse(line));
    const temp = file + "." + randomUUID() + ".tmp";
    try {
      writeFileSync(temp, kept, { flag: "wx", mode: 0o600 });
      renameSync(temp, file);
    } catch (error) {
      rmSync(temp, { force: true });
      throw error;
    }
    return true;
  }

  windowsBaseline(project) {
    try {
      const file = this.#metaFile(`_windows-baseline-${project}.json`);
      const rec = JSON.parse(readFileSync(file, "utf8"));
      return object(rec) && rec.repo === project && goodCounts(rec.counts) && Array.isArray(rec.cases) ? rec : null;
    } catch {
      return null;
    }
  }

  recordWindows(id, { reportContent, expectedHead, confirm, confirmFirstBaseline = false, splitId = null }) {
    const ticket = this.get(id);
    if (!ticket || !projectPolicy(ticket.project).windows_report || !matches(SHA_RE, expectedHead)) throw autoError("AUTO_WINDOWS");
    const expectedConfirm = splitId ? `${id}:${splitId}@${expectedHead}` : `${id}@${expectedHead}`;
    if (confirm !== expectedConfirm) throw autoError("AUTO_WINDOWS");
    const parsed = parseWindowsReport(reportContent);
    const baseline = this.windowsBaseline(ticket.project);
    const validated = validateWindowsReport(parsed, { expectedHead, repo: ticket.project, baseline, confirmFirstBaseline });
    const suffix = splitId ? `.split-${splitId}.windows.json` : ".windows.json";
    const record = {
      repo: validated.repo, head: validated.head, tree_clean: true, completed: true,
      counts: validated.counts, cases: validated.cases, log_sha256: validated.log_sha256,
      recorded_at: new Date().toISOString(),
    };
    atomicWrite(this.#file(id, suffix), record);
    atomicWrite(this.#metaFile(`_windows-baseline-${ticket.project}.json`), {
      repo: ticket.project, head: validated.head, counts: validated.counts,
      cases: validated.cases, log_sha256: validated.log_sha256, recorded_at: record.recorded_at,
    });
    return { head: record.head, counts: record.counts, log_sha256: record.log_sha256 };
  }

  windowsStatus(id, head, { splitId = null } = {}) {
    const project = this.get(id)?.project;
    const baseline = this.windowsBaseline(project);
    const suffix = splitId ? `.split-${splitId}.windows.json` : ".windows.json";
    try {
      const record = JSON.parse(readFileSync(this.#file(id, suffix), "utf8"));
      const valid = object(record) && record.repo === project && matches(SHA_RE, head)
        && record.head === head && record.tree_clean === true && record.completed === true
        && matches(SHA256_RE, record.log_sha256) && goodCounts(record.counts) && Array.isArray(record.cases);
      if (!valid) return { passed: false, needs_baseline_confirm: !baseline, head: null, counts: null, log_sha256: null };
      if (baseline) {
        const cmp = compareAutoTests(
          { status: "đạt", counts: baseline.counts, cases: baseline.cases },
          { status: "đạt", counts: record.counts, cases: record.cases },
        );
        if (!cmp.count || !cmp.retained || !cmp.skips) {
          return { passed: false, needs_baseline_confirm: false, head: record.head, counts: record.counts, log_sha256: record.log_sha256 };
        }
      }
      return {
        passed: true, needs_baseline_confirm: false,
        head: record.head, counts: record.counts, log_sha256: record.log_sha256,
      };
    } catch {
      return { passed: false, needs_baseline_confirm: !baseline, head: null, counts: null, log_sha256: null };
    }
  }

  windowsPassed(id, head, opts = {}) {
    return this.windowsStatus(id, head, opts).passed;
  }
}

export class AutoRunner {
  #ops = new Map();
  #grants = new Map();
  #batchReviewAuths = new Map();
  #mergeConfirms = new Map();
  #nextGrantGen = 0;
  #closing = false;

  constructor({
    store, wos, lock, prepareRun, readQuota, projectPolicy,
    resolveAccount = null, findAccount = null, checkAccount = null, c06Evidence = null,
    onActiveDistro = null, modelsFor = null, a24 = undefined, env = undefined,
    checkBaseline = null, planMeasures = null,
    activeSeat = (id) => wos?.autoSeat?.(id) ?? null,
    ledger = null, now = Date.now, confirmTtlMs = 5 * 60 * 1000,
  }) {
    Object.assign(this, {
      store, wos, lock, prepareRun, readQuota, projectPolicy,
      resolveAccount, findAccount, checkAccount, c06Evidence, onActiveDistro, modelsFor, a24, env,
      activeSeat, ledger, now, confirmTtlMs, checkBaseline, planMeasures,
    });
    if (wos && typeof wos === "object") {
      wos.isAutoLocked = (woId) => this.isWoLocked(woId);
      wos.canRecoverAutoWo = (wo) => !this.hasActiveDistro(wo.distro);
    }
  }

  #a24On() {
    return this.a24 !== undefined ? Boolean(this.a24) : a24Enabled(this.env ?? process.env);
  }

  #modelsMap(ticket, role) {
    const raw = typeof this.modelsFor === "function" ? this.modelsFor(ticket, role) : this.modelsFor;
    const scoped = object(raw) && object(raw[role]) ? raw[role] : raw;
    return Object.fromEntries(VENDORS.map((provider) => {
      const item = object(scoped) && Object.hasOwn(scoped, provider) ? scoped[provider] : undefined;
      const model = typeof item === "string" ? item : (object(item) && typeof item.model === "string" ? item.model : "");
      return [provider, model];
    }));
  }

  #seatModel(ticket, provider, role) {
    return this.#modelsMap(ticket, role)[provider] ?? "";
  }

  // Chưa rõ hãng thật mà dự án có cấm hãng ở vai đó thì cũng chặn.
  #isVendorBlocked(ticket, role, seatVendors) {
    const { ban_write, ban_review } = projectPolicy(ticket?.project);
    const ban = role === "auditor" ? ban_review : ban_write;
    return ban.length > 0 && (seatVendors.length !== 1 || ban.includes(seatVendors[0]));
  }

  #writersOfCommits(commits, a24On) {
    const out = new Set();
    for (const c of Array.isArray(commits) ? commits : []) {
      const resolved = resolveWriterVendors(c?.writers ?? [], { a24: a24On, vendorRule: c?.vendor_rule }) ?? [];
      for (const v of resolved) out.add(v);
    }
    return [...out];
  }

  // Các ghế đã viết trong những việc này, kèm model. Đọc từ sổ việc: mất sổ thì không chứng minh được khác model.
  #seatsOfWos(woIds) { return woIds.flatMap((id) => writerSeats(this.wos.get?.(id))); }

  isWoLocked(woId) {
    for (const op of this.#ops.values()) {
      if (op.kind === "start" && op.ticket.wos.some((wo) => wo.wo_id === woId)) return true;
    }
    if (!this.store) return false;
    try {
      return this.store.listOpenTickets().some(({ ticket }) => ticket.wos.some((w) => w.wo_id === woId));
    } catch {
      return false;
    }
  }

  hasActive() {
    return this.#ops.size > 0;
  }

  // Máy đang có thao tác gọi AI hoặc chạy test. merge_main chỉ ghép Git nên không chiếm suất.
  workingDistros() {
    return [...this.#ops.values()].filter((op) => op.kind !== "merge_main").map((op) => op.distro);
  }

  // A30: từ chối trước khi tạo phiếu, cấp quyền hay ghi trạng thái.
  #admitMachine(distro) {
    const code = this.admitMachine?.(distro);
    if (code) throw autoError(code);
  }

  hasActiveDistro(distro) {
    if (typeof distro !== "string" || !distro) return false;
    const prefix = distro.toLowerCase() + "/";
    for (const key of this.#ops.keys()) if (key.startsWith(prefix)) return true;
    return false;
  }

  activeGrant(ticketId) {
    if (this.#closing) return null;
    const grant = this.#grants.get(ticketId);
    if (!grant || grant.revoked || this.now() >= grant.deadline) return null;
    return { ...grant, allowed_account_ids: [...grant.allowed_account_ids] };
  }

  view(distro, project) {
    const op = this.#ops.get(distro.toLowerCase() + "/" + project);
    if (!op) return null;
    const diskState = this.store.getState(op.ticket.id);
    const waitingOwner = diskState
      ? Object.entries(diskState.wos).filter(([, entry]) => entry.status === "waiting_owner").map(([id]) => id)
      : [];
    return {
      id: op.ticket.id, kind: op.kind, grant_gen: op.grant?.grant_gen ?? null,
      status: op.stop ? "stopping" : "running", wo: op.wo,
      seat: op.wo ? this.activeSeat(op.wo) : null, waiting_owner: waitingOwner,
    };
  }

  findOpById(id) {
    if (typeof id !== "string" || !id) return null;
    for (const op of this.#ops.values()) {
      if (op.id === id) return { id: op.id, distro: op.distro, project: op.project, kind: op.kind };
    }
    return null;
  }

  #activeBatchReviewAuth(ticket) {
    if (this.#closing || !ticket) return null;
    const auth = this.#batchReviewAuths.get(ticket.id);
    if (!auth || auth.revoked || this.now() >= auth.deadline) return null;
    if (!Array.isArray(auth.allowed_account_ids) || !auth.allowed_account_ids.length) return null;
    if (auth.project !== ticket.project || auth.distro !== ticket.distro || auth.non_a19a_confirmed !== true
        || JSON.stringify(auth.wo_hashes) !== JSON.stringify(ticket.wo_hashes)
        || JSON.stringify(auth.paths) !== JSON.stringify(ticket.paths)) {
      return null;
    }
    return auth;
  }

  activeBatchReviewAuth(ticketId) {
    if (this.#closing) return null;
    const ticket = this.store.get(ticketId);
    const auth = this.#activeBatchReviewAuth(ticket);
    if (!auth) return null;
    return {
      active: true, scope: "batch_review", auth_gen: auth.auth_gen,
      deadline: auth.deadline, remaining_ms: Math.max(0, auth.deadline - this.now()),
      allowed_account_ids: [...auth.allowed_account_ids],
    };
  }

  #mintGrant(ticket, {
    scope = "run", deadline = ticket.deadline, auth_gen = null, allowed_account_ids = Object.keys(ticket.overage_acks),
  } = {}) {
    const grant = {
      ticket_id: ticket.id, grant_gen: ++this.#nextGrantGen, scope, auth_gen, revoked: false,
      project: ticket.project, distro: ticket.distro, deadline, ticket_deadline: ticket.deadline,
      non_a19a_confirmed: true, wo_hashes: { ...ticket.wo_hashes },
      paths: [...ticket.paths], max_wos: ticket.max_wos, min_quota_pct: { ...ticket.min_quota_pct },
      allowed_account_ids: [...allowed_account_ids],
    };
    this.#grants.set(ticket.id, grant);
    return grant;
  }

  #armTimer(op, deadlineAt, timeoutCode) {
    if (!Number.isFinite(deadlineAt)) return;
    const tick = () => {
      if (op.stop || this.#ops.get(op.key) !== op) return;
      const left = deadlineAt - this.now();
      if (left <= 0) this.#cancelOp(op, timeoutCode);
      else {
        op.timer = setTimeout(tick, Math.min(MAX_TIMER, left));
        op.timer.unref?.();
      }
    };
    tick();
  }

  // M22-04/M22-05: mọi thao tác A22 có await đăng ký vào một sổ chung trước await đầu tiên,
  // có tín hiệu hủy, hẹn giờ theo hạn và được chờ dọn sạch khi Dừng hay thoát app.
  #beginOp(ticket, kind, {
    wo = null, enforceDeadline = true, deadlineAt = null,
    timeoutCode = "AUTO_DEADLINE", busyCode = "AUTO_BUSY", mintGrant = false, grantOpts = null,
  } = {}) {
    if (this.#closing) throw autoError(STOP);
    const key = projectKey(ticket);
    if (this.#ops.has(key)) throw autoError(busyCode);
    const limit = deadlineAt ?? (enforceDeadline ? ticket.deadline : null);
    if (Number.isFinite(limit) && this.now() >= limit) throw autoError(timeoutCode);
    if (kind !== "merge_main") this.#admitMachine(ticket.distro);
    const grant = mintGrant ? this.#mintGrant(ticket, grantOpts ?? {}) : null;
    const op = {
      id: ticket.id, kind, project: ticket.project, distro: ticket.distro, key,
      ticket, grant, abort: new AbortController(), wo, stop: null, timer: null,
      deadlineAt: limit, timeoutCode, done: null,
    };
    this.#ops.set(key, op);
    try { this.onActiveDistro?.(ticket.distro); } catch { /* không làm hỏng đăng ký thao tác */ }
    if (Number.isFinite(limit)) this.#armTimer(op, limit, timeoutCode);
    return op;
  }

  #runOp(op, fn) {
    const done = Promise.resolve().then(fn).finally(() => {
      clearTimeout(op.timer);
      op.timer = null;
      if (op.grant) op.grant.revoked = true;
      if (op.grant && this.#grants.get(op.id) === op.grant) this.#grants.delete(op.id);
      if (this.#ops.get(op.key) === op) this.#ops.delete(op.key);
    });
    op.done = done;
    return done;
  }

  #cancelOp(op, code) {
    if (op.grant) op.grant.revoked = true;
    if (op.grant && this.#grants.get(op.id) === op.grant) this.#grants.delete(op.id);
    if (op.stop) return;
    op.stop = code;
    clearTimeout(op.timer);
    op.timer = null;
    op.abort.abort(autoError(code));
    if (typeof this.wos?.stop === "function") {
      const stopIds = new Set([op.wo, op.id, "main:" + op.id].filter(Boolean));
      for (const sid of stopIds) void Promise.resolve(this.wos.stop(sid)).catch(() => {});
    }
  }

  // Thu hồi ngay cả khi thao tác còn đợi khóa. Không đợi chính op.done bên trong khóa duyệt đổi.
  revokePlan(ticket) {
    const op = this.#ops.get(projectKey(ticket));
    if (op?.id === ticket.id) this.#cancelOp(op, BASELINE_CHANGED);
    this.#batchReviewAuths.delete(ticket.id);
    const disk = this.store.getState(ticket.id);
    if (!disk || disk.status === "merged" || disk.reason === BASELINE_CHANGED) return;
    disk.status = "closed";
    disk.reason = BASELINE_CHANGED;
    this.store.saveState(ticket.id, disk);
    this.#log(ticket.id, "stop", { conditions: [gateResult("stop", false, "", BASELINE_CHANGED)] });
  }

  baselineActivated({ project, distro }, digest) {
    const key = projectKey({ project, distro });
    const op = this.#ops.get(key);
    if (op?.ticket.plan && op.ticket.plan.digest !== digest) this.revokePlan(op.ticket);
    for (const { ticket } of this.store.listOpenTickets()) {
      if (projectKey(ticket) === key && ticket.plan && ticket.plan.digest !== digest) this.revokePlan(ticket);
    }
  }

  #assertOpAlive(op) {
    if (this.#closing) throw autoError(STOP);
    if (op.stop) throw autoError(op.stop);
    op.abort.signal.throwIfAborted();
    if (this.#ops.get(op.key) !== op) throw autoError(STOP);
    if (op.ticket.plan) this.checkBaseline?.(op.ticket);
    if (Number.isFinite(op.deadlineAt) && this.now() >= op.deadlineAt) {
      this.#cancelOp(op, op.timeoutCode);
      throw autoError(op.timeoutCode);
    }
  }

  #ledger(level, msg) {
    if (!this.ledger || typeof this.ledger.log !== "function") return;
    try {
      const safe = redactLog(String(msg), this.store.redact);
      this.ledger.log(level, safe, "auto");
    } catch { /* không làm hỏng luồng chính */ }
  }

  #log(state, event, info = {}) {
    const id = typeof state === "string" ? state : state.ticket.id;
    const wo = typeof state === "string" ? (info.wo ?? null) : (info.wo ?? state.wo ?? null);
    this.store.append(id, { at: this.now(), event, wo, ...info });
  }

  #assertGrant(op) {
    this.#assertOpAlive(op);
    const live = op.grant ? this.#grants.get(op.ticket.id) : null;
    if (!live || live.revoked || live.grant_gen !== op.grant.grant_gen) throw autoError(STOP);
    if (this.now() >= op.grant.deadline) {
      this.#cancelOp(op, "AUTO_DEADLINE");
      throw autoError("AUTO_DEADLINE");
    }
    const stored = this.store.get(op.ticket.id);
    if (!stored || stored.project !== op.grant.project || stored.distro !== op.grant.distro
        || stored.plan?.digest !== op.ticket.plan?.digest || stored.plan?.phase !== op.ticket.plan?.phase
        || stored.deadline !== op.grant.ticket_deadline
        || JSON.stringify(stored.wo_hashes) !== JSON.stringify(op.grant.wo_hashes)
        || JSON.stringify(stored.paths) !== JSON.stringify(op.grant.paths)) {
      throw autoError("AUTO_TICKET");
    }
    if (op.grant.scope === "batch_review") {
      const auth = this.#activeBatchReviewAuth(stored);
      if (!auth || auth.auth_gen !== op.grant.auth_gen) throw autoError(STOP);
    }
    op.ticket = stored;
  }

  start(spec, { confirm, beforeStart = null, onStarted = null } = {}) {
    if (this.#closing || !matches(ID_RE, spec?.id) || confirm !== spec.id) throw autoError("AUTO_OWNER");
    const deadline = spec.deadline ?? (this.now() + autoDefaults(spec.project).duration_ms);
    if (!(deadline > this.now())) throw autoError("AUTO_OWNER");
    const normalized = normalizeTicketSpec({ ...spec, deadline }, { now: this.now(), redact: this.store.redact });
    const key = projectKey(normalized);
    if (this.#ops.has(key)) throw autoError("AUTO_BUSY");
    if (this.store.exists(normalized.id)) throw autoError("AUTO_EXISTS");
    if (normalized.wos.some((wo) => this.isWoLocked(wo.wo_id))) throw autoError("WO_AUTO_LOCKED");
    this.#admitMachine(normalized.distro);
    if (typeof beforeStart === "function") {
      // N22-03: đăng ký thao tác hủy được TRƯỚC mọi await để Dừng lúc chờ policy/recovery chặn cấp quyền ngay.
      const op = this.#beginOp(normalized, "start", { enforceDeadline: true, mintGrant: false });
      return this.#runOp(op, async () => {
        await raceAbort(beforeStart(op.abort.signal), op.abort.signal);
        this.#assertOpAlive(op);
        this.#verifyTicketWoHashes(normalized);
        const created = this.store.create(normalized, { now: this.now() });
        this.#assertOpAlive(op);
        op.ticket = created;
        op.kind = "run";
        op.grant = this.#mintGrant(created);
        this.#ledger("info", `Mở phiếu tự động ${created.id} (${created.project}, ${created.wos.length} WO)`);
        onStarted?.({ id: created.id, grant_gen: op.grant.grant_gen });
        return await this.#loop(op, { resumed: false });
      });
    }
    this.#verifyTicketWoHashes(normalized);
    const created = this.store.create(normalized, { now: this.now() });
    const op = this.#beginOp(created, "run", { enforceDeadline: true, mintGrant: true });
    this.#ledger("info", `Mở phiếu tự động ${created.id} (${created.project}, ${created.wos.length} WO)`);
    onStarted?.({ id: created.id, grant_gen: op.grant.grant_gen });
    return this.#runOp(op, () => this.#loop(op, { resumed: false }));
  }

  async reconcile(id, { signal } = {}) {
    signal?.throwIfAborted();
    const ticket = this.store.get(id);
    const disk = this.store.getState(id);
    if (!ticket || !disk) throw autoError("AUTO_TICKET");
    this.store.repairJournalTail(id);
    if (this.wos.hasPendingCleanup?.(ticket.distro)) throw autoError("WO_CLEANUP_PENDING");
    if (!disk.tx_intent) return { status: "clean", reconciled: false, tx_intent: null };
    const tx = disk.tx_intent;
    const outcome = await this.wos.reconcileAutoTx(ticket, tx, { lock: this.lock, ...(signal ? { signal } : {}) });
    signal?.throwIfAborted();
    if (tx.kind === "group") {
      if (outcome.state === "committed") {
        if (!disk.commits.some((c) => c.commit === tx.commit)) {
          disk.commits.push({
            wo_id: tx.wo_id, base: tx.base, head: tx.head, tree: tx.tree, commit: tx.commit,
            writers: tx.writers ?? [], reviewer: tx.reviewer ?? null,
            ...(tx.reviewer_vendor !== undefined ? { reviewer_vendor: tx.reviewer_vendor } : {}),
            ...(tx.reviewer_model !== undefined ? { reviewer_model: tx.reviewer_model } : {}),
            ...(tx.vendor_rule !== undefined ? { vendor_rule: tx.vendor_rule } : {}),
            ...(tx.unreviewed ? { unreviewed: true } : {}),
            diff_digest: tx.diff_digest ?? null, packet_sha256: tx.packet_sha256 ?? null,
            admitted: Boolean(tx.admitted),
          });
        }
        disk.group_head = tx.commit;
        if (disk.wos[tx.wo_id]) {
          disk.wos[tx.wo_id].status = "merged_group";
          disk.wos[tx.wo_id].group_commit = tx.commit;
        }
        disk.tx_intent = null;
        this.store.saveState(id, disk);
        this.#log(id, "reconcile_committed", { wo: tx.wo_id, commit: tx.commit, tx_intent: tx });
        return { status: "committed", reconciled: true, tx_intent: null };
      }
      if (outcome.state === "uncommitted") {
        disk.tx_intent = null;
        this.store.saveState(id, disk);
        this.#log(id, "reconcile_uncommitted", { wo: tx.wo_id, commit: tx.commit, tx_intent: tx });
        return { status: "uncommitted", reconciled: true, tx_intent: null };
      }
      throw autoError("AUTO_REF_MISMATCH");
    }
    if (tx.kind === "main") {
      if (outcome.state === "committed") {
        await this.wos.markAutoMerged(tx.wos ?? [], { commit: tx.commit, pre: tx.pre });
        for (const woId of tx.wos ?? []) {
          if (disk.wos[woId]) disk.wos[woId].status = "merged_main";
        }
        if (tx.split_id) {
          const split = disk.splits.find((s) => s.split_id === tx.split_id);
          if (split) split.merged = true;
          if (disk.splits.every((s) => s.merged)) disk.status = "merged";
        } else {
          disk.status = "merged";
        }
        disk.tx_intent = null;
        this.store.saveState(id, disk);
        this.#log(id, "reconcile_main_committed", { commit: tx.commit, tx_intent: tx });
        return { status: "committed", reconciled: true, tx_intent: null };
      }
      if (outcome.state === "uncommitted") {
        disk.tx_intent = null;
        this.store.saveState(id, disk);
        this.#log(id, "reconcile_main_uncommitted", { commit: tx.commit, tx_intent: tx });
        return { status: "uncommitted", reconciled: true, tx_intent: null };
      }
      throw autoError("AUTO_MAIN_MISMATCH");
    }
    throw autoError("AUTO_REF_MISMATCH");
  }

  resumePreview(id) {
    const ticket = this.store.get(id);
    const disk = this.store.getState(id);
    if (!ticket || !disk) throw autoError("AUTO_TICKET");
    return {
      id: ticket.id, project: ticket.project, distro: ticket.distro, goal: ticket.goal,
      paths: [...ticket.paths], deadline: ticket.deadline,
      remaining_ms: Math.max(0, ticket.deadline - this.now()),
      max_wos: ticket.max_wos, started_count: disk.started_wos.length,
      min_quota_pct: { ...ticket.min_quota_pct },
      status: disk.status, tx_intent: disk.tx_intent, commits: [...disk.commits],
      wos: ticket.wos.map((wo) => {
        const entry = disk.wos[wo.wo_id] ?? {};
        return {
          wo_id: wo.wo_id, title: wo.title, tier: wo.tier, allow: wo.allow,
          hash: ticket.wo_hashes[wo.wo_id], status: entry.status ?? "pending",
          reviews_used: entry.reviews_used ?? 0,
          open_findings: (entry.findings ?? []).filter((f) => f.status === "open").length,
        };
      }),
    };
  }

  #verifyTicketWoHashes(ticket) {
    for (const wo of ticket.wos) {
      assertAutoWoHash(ticket, wo);
      const current = this.wos.get?.(wo.wo_id);
      if (current) assertAutoWoHash(ticket, current);
    }
  }

  async resume(id, { confirm, overageAcks = null, nonA19aConfirm, waitReady = null, onStarted = null } = {}) {
    if (this.#closing || !matches(ID_RE, id) || confirm !== id) throw autoError("AUTO_OWNER");
    const ticket = this.store.get(id);
    const disk = this.store.getState(id);
    if (!ticket || !disk || ["closed", "merged"].includes(disk.status)) throw autoError("AUTO_TICKET");
    if (!validNonA19aConfirm(nonA19aConfirm ?? ticket.non_a19a_confirm, ticket.project, ticket.distro)) {
      throw autoError("AUTO_A19A_FORBIDDEN");
    }
    if (this.now() >= ticket.deadline) throw autoError("AUTO_DEADLINE");
    const pendingAcks = overageAcks && object(overageAcks) ? Object.values(overageAcks) : [];
    for (const ack of pendingAcks) {
      if (!validOverageAck(ack, id)) throw autoError("AUTO_OVERAGE_ACK");
    }
    // M22-04 & N22-03: đăng ký vào sổ thao tác TRƯỚC mọi await (gồm cả recovery) để Dừng/hết hạn hủy ngay và không cấp quyền.
    const op = this.#beginOp(ticket, "resume", { enforceDeadline: true, mintGrant: false });
    return this.#runOp(op, async () => {
      if (typeof waitReady === "function") {
        await raceAbort(waitReady(op.abort.signal), op.abort.signal);
        this.#assertOpAlive(op);
      }
      for (const ack of pendingAcks) op.ticket = this.store.updateOverageAck(id, ack);
      // Đối soát tx_intent / ref thực & kiểm cgroup sạch trước khi cấp lại quyền RAM.
      await this.reconcile(id, { signal: op.abort.signal });
      this.#assertOpAlive(op);
      this.#verifyTicketWoHashes(op.ticket);
      const freshDisk = this.store.getState(id);
      if (freshDisk.base_main) {
        const chainOk = await this.wos.verifyAutoChain(op.ticket, freshDisk, { lock: this.lock, signal: op.abort.signal });
        if (!chainOk.ok) throw autoError("AUTO_REF_MISMATCH", chainOk.reason);
      }
      this.#assertOpAlive(op);
      const latestTicket = this.store.get(id);
      if (!latestTicket) throw autoError("AUTO_TICKET");
      op.ticket = latestTicket;
      const allowedAccountIds = [...new Set(pendingAcks.map((ack) => ack.account_id))];
      if (allowedAccountIds.length) {
        const readyDisk = this.store.getState(id);
        readyDisk.run_account_ids = allowedAccountIds;
        this.store.saveState(id, readyDisk);
      }
      op.grant = this.#mintGrant(latestTicket, { allowed_account_ids: allowedAccountIds });
      this.#ledger("info", `Owner duyệt Chạy tiếp phiếu ${id} (thế hệ quyền ${op.grant.grant_gen})`);
      onStarted?.({ id, grant_gen: op.grant.grant_gen });
      return await this.#loop(op, { resumed: true });
    });
  }

  // N22-06: cấp lượt quyền có hạn riêng (cùng trần thời gian phiếu) chỉ để test và rà lại lô đã gom hoặc tách lô, không chạy WO mới.
  async authorizeBatchReview(id, {
    confirm, nonA19aConfirm, overageAcks = null, durationMs = AUTO_DEFAULTS.duration_ms, waitReady = null,
  } = {}) {
    if (this.#closing || !matches(ID_RE, id) || confirm !== id) throw autoError("AUTO_OWNER");
    const ticket = this.store.get(id);
    const disk = this.store.getState(id);
    if (!ticket || !disk || ["closed", "merged"].includes(disk.status) || !disk.commits.length) throw autoError("AUTO_TICKET");
    if (!validNonA19aConfirm(nonA19aConfirm, ticket.project, ticket.distro)) throw autoError("AUTO_A19A_FORBIDDEN");
    if (!integer(durationMs, 60_000, MAX_DURATION_MS)) throw autoError("AUTO_TICKET");
    const apiReview = this.#batchApiReviewers(ticket, []);
    const noReview = reviewerRule(ticket.project) === "none";
    if (!object(overageAcks) || (!Object.keys(overageAcks).length && !apiReview.length && !noReview)) throw autoError("AUTO_OVERAGE_ACK");
    const pendingAcks = Object.values(overageAcks);
    for (const ack of pendingAcks) {
      if (!validOverageAck(ack, id)) throw autoError("AUTO_OVERAGE_ACK");
    }
    const deadlineAt = this.now() + durationMs;
    const op = this.#beginOp(ticket, "batch_auth", {
      enforceDeadline: false, deadlineAt, timeoutCode: "AUTO_DEADLINE", mintGrant: false,
    });
    return this.#runOp(op, async () => {
      if (typeof waitReady === "function") {
        await raceAbort(waitReady(op.abort.signal), op.abort.signal);
        this.#assertOpAlive(op);
      }
      await this.reconcile(id, { signal: op.abort.signal });
      this.#assertOpAlive(op);
      this.#verifyTicketWoHashes(ticket);
      const policy = await this.projectPolicy(ticket, op.abort.signal);
      this.#assertOpAlive(op);
      if (!policyStandard(policy)) throw autoError("AUTO_PROJECT_POLICY");
      for (const ack of pendingAcks) op.ticket = this.store.updateOverageAck(id, ack);
      const freshDisk = this.store.getState(id);
      if (!freshDisk || ["closed", "merged"].includes(freshDisk.status) || !freshDisk.commits.length) {
        throw autoError("AUTO_TICKET");
      }
      const a24On = this.#a24On();
      const audModels = this.#modelsMap(op.ticket, "auditor");
      const possibleAuditors = VENDORS.filter((provider) => {
        const vs = seatVendorsForAuto(provider, audModels[provider], { a24: a24On });
        if (vs.length !== 1) return false;
        const realV = vs[0];
        if (reviewerBanned(op.ticket.project, realV)) return false;
        return freshDisk.commits.some((c) => {
          const cw = resolveWriterVendors(c.writers ?? [], { a24: a24On, vendorRule: c.vendor_rule }) ?? [];
          return !reviewerConflict(reviewerRule(op.ticket.project), {
            vendor: realV, model: audModels[provider], writers: cw, seats: this.#seatsOfWos([c.wo_id]),
          });
        });
      });
      const apiModels = this.#apiSeatsOf(op.ticket).models?.auditor ?? {};
      const apiAuditors = apiReview.filter((v) => freshDisk.commits.some((c) => !reviewerConflict(reviewerRule(op.ticket.project), {
        vendor: v, model: apiModels[v], seats: this.#seatsOfWos([c.wo_id]),
        writers: resolveWriterVendors(c.writers ?? [], { a24: a24On, vendorRule: c.vendor_rule }) ?? [],
      })));
      if (!noReview && !possibleAuditors.length && !apiAuditors.length) throw autoError("AUTO_NO_INDEPENDENT_REVIEWER");
      const freshAckMap = Object.fromEntries(pendingAcks.map((a) => [a.account_id, a]));
      // Q22-04: ghim đúng danh sách account_id vừa được xác nhận $0 trong chính lượt cấp quyền rà lô này.
      const allowedAccountIds = [...new Set(pendingAcks.map((a) => a.account_id))];
      const auditorSeats = await this.#evaluateSeats(op, "auditor", { allowNoGrant: true, allowedAccountIds });
      const eligibleAuditors = possibleAuditors.filter((v) => {
        if (!auditorSeats.eligible.includes(v)) return false;
        const seat = auditorSeats.seatMap?.[v];
        return Boolean(seat && allowedAccountIds.includes(seat.account_id) && checkOverageAckForAccount(freshAckMap, id, seat).ok);
      });
      if (!noReview && !eligibleAuditors.length && !apiAuditors.length) {
        if (possibleAuditors.some((v) => auditorSeats.eligible.includes(v))) throw autoError("AUTO_OVERAGE_RECONFIRM");
        throw autoError(this.#batchReviewerWaitReason(possibleAuditors, auditorSeats));
      }
      this.#assertOpAlive(op);
      const deadline = this.now() + durationMs;
      const auth = {
        ticket_id: id, auth_gen: ++this.#nextGrantGen, scope: "batch_review",
        project: op.ticket.project, distro: op.ticket.distro, deadline,
        revoked: false, non_a19a_confirmed: true,
        allowed_account_ids: allowedAccountIds,
        wo_hashes: { ...op.ticket.wo_hashes }, paths: [...op.ticket.paths],
      };
      this.#batchReviewAuths.set(id, auth);
      this.#log(id, "batch_review_authorized", {
        conditions: [gateResult("batch_auth", true, `Cấp quyền kiểm tra/tách lô tới ${new Date(deadline).toISOString()}`, "")],
      });
      this.#ledger("info", `Owner cấp quyền kiểm tra lại/tách lô cho phiếu ${id} (thế hệ ${auth.auth_gen})`);
      return {
        id, scope: "batch_review", auth_gen: auth.auth_gen,
        deadline, remaining_ms: Math.max(0, deadline - this.now()),
        allowed_account_ids: [...allowedAccountIds],
      };
    });
  }

  confirmOverage(id, ack) {
    const ticket = this.store.updateOverageAck(id, ack);
    const state = this.store.getState(id);
    if (state) {
      const base = Array.isArray(state.run_account_ids) ? state.run_account_ids : [];
      if (!base.includes(ack.account_id)) {
        state.run_account_ids = [...base, ack.account_id];
        this.store.saveState(id, state);
      }
    }
    this.#log(id, "overage_confirmed", {
      conditions: [gateResult("overage", true, `Xác nhận $0 cho ${ack.account_id} (epoch ${ack.auth_epoch})`, "")],
    });
    return ticket;
  }

  syncRecoveredWo(wo, rec, { ticketId = null } = {}) {
    if (!this.store || !wo?.wo_id) return null;
    const found = ticketId
      ? (() => {
        const ticket = this.store.get(ticketId);
        const state = ticket ? this.store.getState(ticketId) : null;
        return ticket && state ? { ticket, state } : null;
      })()
      : this.store.listOpenTickets().find(({ ticket }) => ticket.wos.some((w) => w.wo_id === wo.wo_id));
    if (!found) return null;
    const { ticket, state } = found;
    const entry = state.wos?.[wo.wo_id];
    if (!entry) return null;
    const head = matches(SHA_RE, rec?.head) ? rec.head : (matches(SHA_RE, wo.app_head) ? wo.app_head : null);
    if (head) entry.last_commit = head;
    if (rec?.resumable) {
      if (entry.status === "waiting_stage_recover") entry.status = "pending";
      if (!ticketId && state.status === "waiting") state.status = "paused";
      this.store.saveState(ticket.id, state);
      this.#log(ticket.id, "stage_recovered", {
        wo: wo.wo_id, commit: head,
        conditions: [gateResult("stage_recover", true, "Đã thu hồi staging; bấm Chạy tiếp để kiểm tra và rà.", "")],
      });
    } else {
      entry.status = "failed";
      if (!ticketId && state.status === "waiting") state.status = "paused";
      const why = wo.status === "reverted"
        ? "Đã thu hồi staging nhưng mã vi phạm phạm vi nên đã hoàn tác; bấm Chạy tiếp để dựng lại hoặc đóng phiếu và Bỏ WO."
        : wo.status === "empty"
          ? "Đã thu hồi staging nhưng không còn thay đổi; bấm Chạy tiếp để dựng lại hoặc đóng phiếu và Bỏ WO."
          : wo.reason === "binary_diff"
            ? "Đã thu hồi staging nhưng có tệp nhị phân; kiểm tra WO rồi bấm Chạy tiếp để dựng lại hoặc đóng phiếu và Bỏ WO."
            : Array.isArray(wo.violations) && wo.violations.length
              ? "Đã thu hồi staging nhưng có vi phạm ở thư mục dự án/cấu hình Git; dọn sạch theo WO rồi bấm Chạy tiếp hoặc đóng phiếu và Bỏ WO."
              : "Đã thu hồi staging nhưng không chạy tiếp từ điểm cũ được; xem WO rồi bấm Chạy tiếp để dựng lại hoặc đóng phiếu và Bỏ WO.";
      this.store.saveState(ticket.id, state);
      this.#log(ticket.id, "stage_recovered", {
        wo: wo.wo_id, commit: head,
        conditions: [gateResult("stage_recover", false, "", why)],
      });
    }
    return { id: ticket.id, status: entry.status, last_commit: entry.last_commit ?? null };
  }

  stop(distro, project) {
    const key = distro.toLowerCase() + "/" + project;
    for (const auth of this.#batchReviewAuths.values()) {
      if (projectKey(auth) === key) auth.revoked = true;
    }
    const op = this.#ops.get(key);
    if (!op) return Promise.resolve(null);
    // Thu hồi thế hệ quyền RAM ngay lập tức TRƯỚC khi chờ DistroLock và hủy việc xếp hàng.
    this.#cancelOp(op, STOP);
    return op.done.catch(() => null);
  }

  async shutdown() {
    this.#closing = true;
    for (const auth of this.#batchReviewAuths.values()) auth.revoked = true;
    this.#batchReviewAuths.clear();
    const active = [...this.#ops.values()];
    for (const op of active) this.#cancelOp(op, STOP);
    return Promise.allSettled(active.map(({ done }) => done));
  }

  #blockedVendors(ticket) {
    if (!ticket.plan) return null;
    const measures = this.planMeasures?.(ticket);
    const stop = planTicketStop({ ticket, now: this.now(), ...measures });
    if (stop) throw autoError(stop);
    const { caps, turnsUsed, stopPct } = measures;
    if (!stopPct) return null;
    return new Set(VENDORS.filter((v) => !Object.hasOwn(caps, v) || !Number.isSafeInteger(turnsUsed[v])
      || turnsUsed[v] >= turnStopAt(caps[v], stopPct)));
  }

  #filterPlanSeats(seats, blocked) {
    if (!blocked) return [];
    const excluded = seats.eligible.filter((v) => vendorsOf(v, seats.seatMap[v].model).some((name) => blocked.has(name)));
    for (const v of excluded) {
      delete seats.seatMap[v];
      delete seats.quotaMap[v];
      seats.ineligible.push(v);
    }
    seats.eligible = seats.eligible.filter((v) => !excluded.includes(v));
    return excluded;
  }

  async #evaluateSeats(op, role, { allowNoGrant = false, allowedAccountIds = null } = {}) {
    const { ticket, abort: { signal } } = op;
    const assertAlive = () => (allowNoGrant ? this.#assertOpAlive(op) : this.#assertGrant(op));
    assertAlive();
    const a24On = this.#a24On();
    const roleModels = this.#modelsMap(ticket, role);
    const hasCustomModels = Object.values(roleModels).some((m) => Boolean(m));
    const seatMeta = Object.fromEntries(VENDORS.map((provider) => {
      const model = roleModels[provider] ?? "";
      const vendors = seatVendorsForAuto(provider, model, { a24: a24On });
      const blocked = this.#isVendorBlocked(ticket, role, vendors)
        || (vendors.length !== 1 && (a24On || role === "auditor" || Boolean(model)));
      return [provider, { model, vendors, realVendor: vendors.length === 1 ? vendors[0] : null, blocked }];
    }));
    const pinnedIds = allowedAccountIds ?? op.grant?.allowed_account_ids;
    const allowedSet = Array.isArray(pinnedIds) ? new Set(pinnedIds) : null;
    const hasResolver = typeof this.resolveAccount === "function";
    const resolvedAccounts = {};
    if (hasResolver) {
      for (const vendor of VENDORS) {
        if (seatMeta[vendor].blocked) continue;
        resolvedAccounts[vendor] = await this.resolveAccount(ticket, vendor, role, {
          signal, ...(pinnedIds ? { allowedAccountIds: pinnedIds } : {}),
        });
      }
      assertAlive();
    }
    // Chọn ghế và chờ kết quả ngoài khóa máy. App lấy khóa riêng cho bước mở CLI.
    const reading = await this.readQuota(ticket, signal, {
      role, ...(hasResolver ? { resolvedAccounts } : {}),
      ...(a24On || hasCustomModels ? { models: roleModels } : {}),
    });
    assertAlive();
    if (!object(reading)) {
      return {
        eligible: [], ineligible: [...VENDORS], quotaMap: {}, seatMap: {}, reason: "AUTO_QUOTA_WAIT",
        overageWait: false, c06Wait: false, loggedOutVendors: [], quotaResetAt: {},
        unprovenFreeVendors: [], guardBlockedVendors: [], overageBlockedVendors: [], c06BlockedVendors: [],
      };
    }

    const eligible = [];
    const ineligible = [];
    const quotaMap = {};
    const seatMap = {};
    const c06List = typeof this.c06Evidence === "function" ? await this.c06Evidence(ticket, signal) : null;
    assertAlive();
    let overageWait = false;
    let c06Wait = false;
    const loggedOutVendors = [];
    const quotaResetAt = {};
    const unprovenFreeVendors = [];
    const guardBlockedVendors = [];
    const overageBlockedVendors = [];
    const c06BlockedVendors = [];

    for (const vendor of VENDORS) {
      const meta = seatMeta[vendor];
      if (meta.blocked || !meta.realVendor) {
        ineligible.push(vendor);
        continue;
      }
      const realVendor = meta.realVendor;
      const seatModel = meta.model;
      const entry = reading[vendor];
      let c06Record = null;
      let acct = hasResolver ? (resolvedAccounts[vendor] ?? null) : null;
      if (hasResolver) {
        if (!acct || !acct.account_id || !Number.isInteger(acct.auth_epoch) || acct.auth_epoch < 1
            || typeof acct.workspace !== "string" || !acct.workspace) {
          if (!acct && allowedSet && typeof this.findAccount === "function") {
            const unpinned = this.findAccount(ticket, vendor, role);
            if (unpinned?.account_id && !allowedSet.has(unpinned.account_id)
                && (!this.checkAccount || this.checkAccount(unpinned)?.ok)) {
              overageWait = true;
              overageBlockedVendors.push(vendor);
            }
          }
          ineligible.push(vendor);
          continue;
        }
        if (this.checkAccount) {
          const g = this.checkAccount(acct);
          if (!g?.ok) {
            if (g?.reasons?.some((r) => r?.code === "AUTH_NOT_LOGGED_IN")) loggedOutVendors.push(vendor);
            else guardBlockedVendors.push(vendor);
            ineligible.push(vendor);
            continue;
          }
        }
        if (allowedSet && !allowedSet.has(acct.account_id)) {
          overageWait = true;
          overageBlockedVendors.push(vendor);
          ineligible.push(vendor);
          continue;
        }
        const ackCheck = checkOverageAckForAccount(op.ticket.overage_acks, ticket.id, acct);
        if (!ackCheck.ok) {
          if (ackCheck.reason === "overage_ack_epoch_or_workspace_changed") {
            op.ticket = this.store.invalidateOverageAck(ticket.id, acct.account_id);
          }
          overageWait = true;
          overageBlockedVendors.push(vendor);
          ineligible.push(vendor);
          continue;
        }
        if (this.c06Evidence) {
          const c06 = checkC06Evidence(c06List, {
            provider: vendor, mode: acct.mode ?? "auto_cli", role,
            cliVersion: acct.cli_version, now: this.now(),
            ...(a24On ? { model: seatModel, modelVendor: realVendor } : {}),
            a24: a24On,
          });
          if (c06.ok) c06Record = { ...c06.record };
          else if (projectPolicy(ticket.project).cli_proof === "block") {
            c06Wait = true; c06BlockedVendors.push(vendor); ineligible.push(vendor); continue;
          } else c06Record = { unproven: true };
        }
      } else if (entry?.account_id && Number.isInteger(entry?.auth_epoch) && entry.auth_epoch >= 1) {
        const ack = op.ticket.overage_acks?.[entry.account_id];
        acct = {
          account_id: entry.account_id, provider: vendor, auth_epoch: entry.auth_epoch,
          workspace: entry.workspace ?? ack?.workspace ?? null,
        };
        if (allowedSet && !allowedSet.has(acct.account_id)) {
          overageWait = true;
          overageBlockedVendors.push(vendor);
          ineligible.push(vendor);
          continue;
        }
        const ackCheck = checkOverageAckForAccount(op.ticket.overage_acks, ticket.id, acct);
        if (!ackCheck.ok) {
          if (ackCheck.reason === "overage_ack_epoch_or_workspace_changed") {
            op.ticket = this.store.invalidateOverageAck(ticket.id, acct.account_id);
          }
          overageWait = true;
          overageBlockedVendors.push(vendor);
          ineligible.push(vendor);
          continue;
        }
      }
      const expectedGroups = vendor === "google" && (a24On || seatModel) ? groupOf("google", seatModel) : null;
      const groupMismatch = Boolean(vendor === "google" && object(entry) && Object.hasOwn(entry, "group")
        && (!expectedGroups || expectedGroups.length !== 1 || entry.group !== expectedGroups[0]));
      const minPct = ticket.min_quota_pct[realVendor];
      const qEval = groupMismatch
        ? { ok: false, reason: "quota_group_unknown" }
        : evaluateQuotaReading(entry, {
          minPct, now: this.now(),
          expectedAccountId: acct?.account_id, expectedAuthEpoch: acct?.auth_epoch,
          allowStale: projectPolicy(ticket.project).quota_stale === "use",
        });
      if (!qEval.ok || !acct?.account_id || !Number.isInteger(acct?.auth_epoch) || !acct?.workspace) {
        if (entry?.status === "logged_out") {
          loggedOutVendors.push(vendor);
        } else if (qEval.reason === "quota_below_floor") {
          const resets = [entry?.five_hour, entry?.weekly]
            .filter((b) => b && b.left_pct < minPct && typeof b.resets_at === "string" && Number.isFinite(Date.parse(b.resets_at)))
            .map((b) => b.resets_at)
            .sort();
          if (resets.length) quotaResetAt[vendor] = resets[resets.length - 1];
        } else if (qEval.reason === "quota_unproven_free") {
          unprovenFreeVendors.push(vendor);
        }
        ineligible.push(vendor);
        continue;
      }
      quotaMap[vendor] = entry;
      seatMap[vendor] = {
        account_id: acct.account_id, auth_epoch: acct.auth_epoch, workspace: acct.workspace, provider: vendor,
        model: seatModel, model_vendor: realVendor, vendors: [...meta.vendors],
        ...(c06Record ? { c06: c06Record, cli_version: acct.cli_version, mode: acct.mode ?? "auto_cli" } : {}),
      };
      eligible.push(vendor);
    }
    const reason = overageWait && !eligible.length ? "AUTO_OVERAGE_RECONFIRM"
      : c06Wait && !eligible.length ? "AUTO_C06_WAIT"
        : !eligible.length ? "AUTO_QUOTA_WAIT" : null;
    return {
      eligible, ineligible, quotaMap, seatMap, reason, overageWait, c06Wait,
      loggedOutVendors, quotaResetAt, unprovenFreeVendors, guardBlockedVendors,
      overageBlockedVendors, c06BlockedVendors,
    };
  }

  // Kiểm đồng bộ ngay trước khi mở CLI, dùng đúng hồ sơ C-06 đã đọc lúc chọn ghế.
  #assertSeatReady(op, vendor, seat, role, signal) {
    signal?.throwIfAborted();
    this.#assertGrant(op);
    const { ticket, grant } = op;
    const a24On = this.#a24On();
    const liveModel = this.#seatModel(ticket, vendor, role);
    if (seat?.model !== undefined && liveModel !== seat.model) throw autoError("AUTO_QUOTA_WAIT");
    const seatModel = seat?.model ?? liveModel;
    const seatVendors = seatVendorsForAuto(vendor, seatModel, { a24: a24On });
    if (this.#isVendorBlocked(ticket, role, seatVendors)) throw autoError("AUTO_E2_VIOLATION");
    if (seatVendors.length !== 1) throw autoError("AUTO_SEAT_IDENTITY");
    const realVendor = seatVendors[0];
    if (!seat?.account_id || !Number.isInteger(seat.auth_epoch) || !seat.workspace || seat.provider !== vendor) {
      throw autoError("AUTO_SEAT_IDENTITY");
    }
    const ids = grant.allowed_account_ids;
    if (!ids.includes(seat.account_id)) throw autoError("AUTO_OVERAGE_RECONFIRM");
    if (typeof this.findAccount !== "function") throw autoError("AUTO_SEAT_IDENTITY");
    const live = this.findAccount(ticket, vendor, role, { allowedAccountIds: ids });
    if (!live || live.account_id !== seat.account_id || live.provider !== vendor || live.auth_epoch !== seat.auth_epoch
        || live.workspace !== seat.workspace || (this.checkAccount && !this.checkAccount(live)?.ok)
        || !checkOverageAckForAccount(ticket.overage_acks, ticket.id, live).ok) {
      throw autoError("AUTO_OVERAGE_RECONFIRM");
    }
    if (this.c06Evidence && projectPolicy(ticket.project).cli_proof === "block" && !checkC06Evidence([seat.c06], {
      provider: vendor, mode: seat.mode, role, cliVersion: seat.cli_version, now: this.now(),
      ...(a24On ? { model: seatModel, modelVendor: realVendor } : {}),
      a24: a24On,
    }).ok) throw autoError("AUTO_C06_WAIT");
  }

  #batchReviewTurn(op, runBatchReview) {
    if (!runBatchReview) return null;
    return (input) => {
      if (input.seat?.channel === "api") {
        this.#assertGrant(op);
        return this.wos.apiBatchReview({
          ...input, ticket: op.ticket, provider: input.reviewer, writers: input.seat.writers, writerSeats: input.seat.writer_seats,
        });
      }
      if (!op.grant.allowed_account_ids.includes(input.seat?.account_id)) throw autoError("AUTO_OVERAGE_RECONFIRM");
      return runBatchReview({
        ...input, beforeAutoSpawn: () => this.#assertSeatReady(op, input.reviewer, input.seat, "auditor", input.signal),
      });
    };
  }

  #batchReviewerWaitReason(independent, auditorSeats) {
    if (independent.some((v) => auditorSeats.overageBlockedVendors?.includes(v))) return "AUTO_OVERAGE_RECONFIRM";
    if (independent.some((v) => auditorSeats.c06BlockedVendors?.includes(v))) return "AUTO_C06_WAIT";
    if (independent.some((v) => auditorSeats.guardBlockedVendors?.includes(v) || auditorSeats.loggedOutVendors?.includes(v))) {
      return "AUTO_REVIEWER_BLOCKED";
    }
    return "AUTO_QUOTA_WAIT";
  }

  #apiSeatsOf(ticket) {
    const spec = { project: ticket.project, tier: ticket.wos.some((w) => w.tier === "yellow") ? "yellow" : "green" };
    return this.wos.autoApiSeats?.(spec, ticket.distro) ?? { writers: [], reviewers: [] };
  }

  #batchApiReviewers(ticket, writers, seats = []) {
    const { reviewers, models } = this.#apiSeatsOf(ticket);
    return reviewers.filter((v) => !reviewerConflict(reviewerRule(ticket.project), { vendor: v, model: models?.auditor?.[v], writers, seats }));
  }

  // N22-07 & Q22-04 & A24-4: lọc ứng viên rà cả lô bằng hạn mức tươi, C-06, chốt $0 và khác hãng thật mọi người viết.
  async #selectBatchReviewers(op, writers, woIds) {
    const a24On = this.#a24On();
    const rule = reviewerRule(op.ticket.project), writer_seats = this.#seatsOfWos(woIds);
    if (rule === "none") return { status: "unreviewed", reviewers: null, seats: null, allowedAccountIds: null };
    const audModels = this.#modelsMap(op.ticket, "auditor");
    const independent = VENDORS.filter((provider) => {
      const vs = seatVendorsForAuto(provider, audModels[provider], { a24: a24On });
      if (vs.length !== 1) return false;
      const realV = vs[0];
      return !reviewerConflict(rule, { vendor: realV, model: audModels[provider], writers, seats: writer_seats })
        && !reviewerBanned(op.ticket.project, realV);
    });
    // A29 E2: hết ghế thuê bao thì hãng API còn tiền, khác hãng mọi người viết, rà cả lô.
    const byApi = this.#batchApiReviewers(op.ticket, writers, writer_seats);
    const apiPick = (allowedAccountIds) => ({
      status: "ok", reviewers: byApi, allowedAccountIds,
      seats: Object.fromEntries(byApi.map((v) => [v, { channel: "api", provider: v, model_vendor: v, vendors: [v], writers: [...writers], writer_seats }])),
    });
    if (!independent.length) return byApi.length ? apiPick(null) : { status: "no_independent", reviewers: [], seats: {}, allowedAccountIds: null };
    const allowedAccountIds = [...op.grant.allowed_account_ids];
    const auditorSeats = await this.#evaluateSeats(op, "auditor", { allowedAccountIds });
    const reviewers = independent.filter((v) => auditorSeats.eligible.includes(v));
    if (!reviewers.length) {
      if (byApi.length) return apiPick(allowedAccountIds);
      return {
        status: "blocked", reason: this.#batchReviewerWaitReason(independent, auditorSeats),
        reviewers: [], seats: {}, allowedAccountIds,
      };
    }
    return { status: "ok", reviewers, seats: auditorSeats.seatMap, allowedAccountIds };
  }

  async #checkPolicy(op) {
    const { ticket, abort: { signal } } = op;
    this.#assertGrant(op);
    const policy = await this.projectPolicy(ticket, signal);
    this.#assertGrant(op);
    if (!policyStandard(policy) || !validNonA19aConfirm(ticket.non_a19a_confirm, ticket.project, ticket.distro)) {
      throw autoError("AUTO_PROJECT_POLICY");
    }
    return policy;
  }

  async #loop(op, { resumed }) {
    const { ticket, abort: { signal } } = op;
    const guard = () => this.#assertGrant(op);
    let reason = "AUTO_QUEUE_DONE";
    const stopConditionsExtra = [];
    try {
      this.#log(op, resumed ? "resume" : "start", {
        tests: projectPolicy(ticket.project).windows_report ? { windows: "chưa chạy" } : null,
      });
      const policy = await this.#checkPolicy(op);
      for (const wo of ticket.wos) {
        if (wo.allow.some((glob) => isHardDenyGlob(glob, { project: ticket.project, pinnedTests: policy.pinnedTests }))) {
          throw autoError("AUTO_HARD_DENY");
        }
      }
      const disk = this.store.getState(ticket.id);
      if (!disk.base_main) {
        const baseMain = await this.wos.openAuto(ticket, { lock: this.lock, guard, signal });
        guard();
        disk.base_main = baseMain;
        disk.group_head = baseMain;
        disk.status = "open";
        this.store.saveState(ticket.id, disk);
        this.#log(op, "open_group", { commit: baseMain });
      }
      for (const approvedWo of ticket.wos) {
        guard();
        const curDisk = this.store.getState(ticket.id);
        const woState = curDisk.wos[approvedWo.wo_id];
        // M22-10: khi Chạy tiếp mà WO "Chờ bạn" đã cũ so với đỉnh nhánh gom mới thì dựng và rà lại trên mốc mới.
        const isStaleWaiting = resumed && woState?.status === "waiting_owner"
          && matches(SHA_RE, curDisk.group_head) && woState.last_base !== curDisk.group_head;
        if (!woState || ["merged_group", "merged_main", "excluded_hard_deny"].includes(woState.status)
            || (woState.status === "waiting_owner" && !isStaleWaiting)) {
          continue;
        }
        const alreadyStarted = curDisk.started_wos.includes(approvedWo.wo_id);
        if (!alreadyStarted && curDisk.started_wos.length >= ticket.max_wos) {
          reason = "AUTO_MAX_WOS";
          break;
        }
        if (ticket.plan && Object.values(curDisk.wos).some((entry) => entry.audit?.high || hasPlanBlockingFindings(entry.findings))) {
          throw autoError("A26_BLOCKING_FINDING");
        }
        this.#blockedVendors(ticket);
        // Kiểm phụ thuộc afterOf (lịch sử Git + kiểm revert trên main).
        const afterCheck = await this.wos.checkAutoAfter(ticket, approvedWo, curDisk, { lock: this.lock, signal });
        if (afterCheck.reverted.length) {
          this.#log(op, "after_reverted", {
            wo: approvedWo.wo_id,
            conditions: [gateResult("after", false, "", "Phụ thuộc bị revert: " + afterCheck.reverted.join(", "))],
          });
          reason = "AUTO_AFTER_REVERTED";
          break;
        }
        if (afterCheck.waiting.length || afterCheck.lost.length) {
          // Phụ thuộc đang ở "Chờ bạn" hoặc chưa gom -> bỏ qua WO này, tiếp tục các WO không phụ thuộc.
          this.#log(op, "wo_skipped_after", {
            wo: approvedWo.wo_id,
            conditions: [gateResult("after", false, "", "Chờ phụ thuộc: " + [...afterCheck.waiting, ...afterCheck.lost].join(", "))],
          });
          continue;
        }
        const outcome = await this.#one(op, approvedWo, guard, { rebuildStale: isStaleWaiting, resumed });
        op.wo = null;
        guard();
        if (!outcome) continue;
        if (outcome.wait) {
          const fresh = this.store.getState(ticket.id);
          fresh.status = "waiting";
          this.store.saveState(ticket.id, fresh);
          reason = outcome.wait;
          break;
        }
        if (outcome.holdForOwner) {
          // Nhóm "Chờ bạn": KHÔNG tính hỏng, tiếp tục WO không phụ thuộc!
          continue;
        }
        if (outcome.stop) { reason = outcome.stop; break; }
        const fresh = this.store.getState(ticket.id);
        fresh.consecutive_failed = outcome.ok ? 0 : fresh.consecutive_failed + 1;
        this.store.saveState(ticket.id, fresh);
        const failStop = projectPolicy(ticket.project).auto_fail_stop;
        if (failStop && fresh.consecutive_failed >= failStop) { reason = "AUTO_TWO_FAILED"; break; }
      }
      const endDisk = this.store.getState(ticket.id);
      if (reason === "AUTO_QUEUE_DONE" && endDisk.started_wos.length >= ticket.max_wos) reason = "AUTO_MAX_WOS";
      if (!["waiting", "merged", "closed"].includes(endDisk.status)) {
        endDisk.status = reason === "AUTO_QUEUE_DONE" || reason === "AUTO_MAX_WOS" ? "done" : "paused";
        this.store.saveState(ticket.id, endDisk);
      }
    } catch (error) {
      reason = (error?.code === "AUTO_CLEANUP" || error?.code === "WO_CLEANUP") ? "AUTO_CLEANUP"
        : (signal.reason?.code
          ?? (/^(?:(?:AUTO|WO|A26|PLAN)_[A-Z_]+|DASH_SAME_VENDOR)$/u.test(error?.code ?? "") ? error.code : "AUTO_FAILED"));
      if (reason === "WO_CLEANUP") reason = "AUTO_CLEANUP";
      if (reason === "AUTO_DISTRO_CONFIG" && error?.v03 && typeof error.technical === "string" && error.technical.trim()) {
        stopConditionsExtra.push(gateResult("v03", false, "", error.technical.trim()));
        if (error.hasOtherChecks) stopConditionsExtra.push(gateResult("distro_other", false, "", "1"));
      }
      const errDisk = this.store.getState(ticket.id);
      if (errDisk && !["merged", "closed"].includes(errDisk.status)) {
        errDisk.status = "paused";
        this.store.saveState(ticket.id, errDisk);
      }
    } finally {
      this.#cancelOp(op, reason);
      if (reason === BASELINE_CHANGED) this.revokePlan(ticket);
      else this.#log(op, "stop", { conditions: [gateResult("stop", false, "", reason), ...stopConditionsExtra] });
      const message = reason === "AUTO_AUDIT_OPEN_LIMIT" ? "đã chạm trần mở người rà, chờ bạn bấm Chạy tiếp"
        : reason === "DASH_SAME_VENDOR" ? "người viết và người rà đang trùng hãng" : reason;
      this.#ledger("info", `Phiếu ${ticket.id} dừng tự động (${message})`);
    }
    const finalDisk = this.store.getState(ticket.id);
    return { id: ticket.id, reason, started: finalDisk?.started_wos.length ?? 0 };
  }

  async #one(state, approvedWo, guard, { rebuildStale = false, resumed = false } = {}) {
    const { ticket, abort: { signal } } = state;
    const log = (event, info) => this.#log(state, event, info);
    state.wo = approvedWo.wo_id;
    guard();

    const waitForStage = () => {
      const cur = this.store.getState(ticket.id);
      cur.wos[approvedWo.wo_id].status = "waiting_stage_recover";
      this.store.saveState(ticket.id, cur);
      log("wait", { conditions: [gateResult("stage_recover", false, "", "Còn mã chờ thu hồi. Owner bấm Thử thu hồi lại ở WO.")] });
      return { wait: "WO_STAGE_RECOVER" };
    };
    const current = this.wos.get?.(approvedWo.wo_id);
    const restartAudit = canRestartAudit(current);
    if (restartAudit && !resumed) {
      if (current.reason === "auto_worktree_dirty") return { wait: "AUTO_WORKTREE_DIRTY" };
      if (current.reason === "DASH_SAME_VENDOR") throw autoError("DASH_SAME_VENDOR");
      if (current.error) throw autoError(current.error);
      if (/^WO_[A-Z_]+$/u.test(current.reason ?? "")) throw autoError(current.reason);
      if (current.reason && current.reason !== "auditor_open_limit") return { wait: "AUTO_QUOTA_WAIT" };
      return { wait: "AUTO_AUDIT_OPEN_LIMIT" };
    }
    if (current?.pending_stage_recover) {
      assertAutoWoHash(ticket, current);
      try {
        const recovered = await this.wos.recoverAutoStage(approvedWo.wo_id, { ticket, lock: this.lock, signal, guard });
        const syncedWo = recovered?.wo ?? this.wos.get?.(approvedWo.wo_id) ?? { wo_id: approvedWo.wo_id };
        this.syncRecoveredWo(syncedWo, recovered, { ticketId: ticket.id });
        if (!recovered.resumable) return { ok: false };
      } catch (error) {
        guard();
        if (error?.code !== "WO_STAGE_RECOVER") throw error;
        return waitForStage();
      }
      guard();
    }
    if (resumed && !rebuildStale && ["ready", "ready_backlog", "ready_unreviewed"].includes(current?.status)) {
      assertAutoWoHash(ticket, current);
      const outcome = await this.#mergeIntoGroup(state, approvedWo.wo_id, guard, log, { resumeReady: true });
      if (!outcome.rerun) return outcome;
      rebuildStale = true;
    }
    const coderSeats = await this.#evaluateSeats(state, "coder");
    const auditorSeats = await this.#evaluateSeats(state, "auditor");
    const blocked = this.#blockedVendors(ticket);
    const excludedCoders = this.#filterPlanSeats(coderSeats, blocked);
    const excludedAuditors = this.#filterPlanSeats(auditorSeats, blocked);
    // A29 E2: hãng API còn tiền tính ngang ghế thuê bao; ngưỡng lượt của kế hoạch chỉ áp cho ghế thuê bao.
    const apiSeats = () => this.wos.autoApiSeats?.(approvedWo, ticket.distro) ?? { writers: [], reviewers: [] };
    const api = apiSeats();
    const vendorOfSeat = (seats, provider) => seats.seatMap?.[provider]?.model_vendor ?? provider;
    const seatList = (seats, role, apiList) => [
      ...seats.eligible.map((p) => ({ vendors: [vendorOfSeat(seats, p)], model: seats.seatMap?.[p]?.model ?? this.#seatModel(ticket, p, role) })),
      ...apiList.map((p) => ({ vendors: [p], model: api.models?.[role]?.[p] ?? "" })),
    ];
    if (!reviewPairOk(ticket.project, seatList(coderSeats, "coder", api.writers), seatList(auditorSeats, "auditor", api.reviewers))) {
      if (excludedCoders.length || excludedAuditors.length) throw autoError("A26_TURN_BUDGET");
      const waitReason = coderSeats.overageWait || auditorSeats.overageWait ? "AUTO_OVERAGE_RECONFIRM"
        : coderSeats.c06Wait || auditorSeats.c06Wait ? "AUTO_C06_WAIT" : "AUTO_QUOTA_WAIT";
      const conds = [gateResult("seats", false, "", waitReason)];
      const loggedOut = [...new Set([...(coderSeats.loggedOutVendors ?? []), ...(auditorSeats.loggedOutVendors ?? [])])];
      if (loggedOut.length) conds.push(gateResult("auth_logged_out", false, "", loggedOut.join(",")));
      const resets = { ...(coderSeats.quotaResetAt ?? {}), ...(auditorSeats.quotaResetAt ?? {}) };
      const resetTimes = Object.values(resets).filter((t) => Number.isFinite(Date.parse(t))).sort();
      if (resetTimes.length) conds.push(gateResult("quota_reset_at", false, "", resetTimes[0]));
      const unproven = [...new Set([...(coderSeats.unprovenFreeVendors ?? []), ...(auditorSeats.unprovenFreeVendors ?? [])])];
      if (unproven.length) conds.push(gateResult("quota_unproven_free", false, "", unproven.join(",")));
      const guardBlocked = [...new Set([...(coderSeats.guardBlockedVendors ?? []), ...(auditorSeats.guardBlockedVendors ?? [])])];
      if (guardBlocked.length) conds.push(gateResult("account_guard", false, "", guardBlocked.join(",")));
      log("wait", { conditions: conds });
      return { wait: waitReason };
    }
    const a24On = this.#a24On();
    const quotaMap = a24On || api.writers.length || api.reviewers.length
      ? { coder: coderSeats.quotaMap, auditor: auditorSeats.quotaMap }
      : { ...auditorSeats.quotaMap, ...coderSeats.quotaMap };
    const policy = await this.#checkPolicy(state);
    const disk = this.store.getState(ticket.id);
    const alreadyStarted = disk.started_wos.includes(approvedWo.wo_id);
    const check = checkAutoRun({
      ticket, wo: approvedWo, active: true, now: this.now(),
      started: disk.started_wos.length, alreadyStarted, quota: quotaMap, policy, busy: false,
      source: approvedWo.provenance?.origin, goal: ticket.goal,
      grantGen: state.grant.grant_gen, expectedGrantGen: state.grant.grant_gen, redact: this.store.redact,
      models: { coder: this.#modelsMap(ticket, "coder"), auditor: this.#modelsMap(ticket, "auditor") },
      a24: a24On, apiSeats: api,
    });
    if (!check.ok) {
      log("run_refused", check);
      return null;
    }

    // Kiểm secret filter toàn bộ prompt đầu vào trước khi mở ghế (P2-15).
    if (!isCleanAutoText(approvedWo.title, this.store.redact) || !isCleanAutoText(approvedWo.task, this.store.redact)) {
      throw autoError("AUTO_SECRET_FILTER");
    }

    const prepared = await this.prepareRun(ticket, approvedWo, signal);
    guard();
    const latestWo = this.wos.get?.(approvedWo.wo_id);
    if (latestWo) assertAutoWoHash(ticket, latestWo);
    if (typeof prepared?.runFileTurn !== "function") throw autoError("AUTO_RUN_GUARD");
    const prevWoState = structuredClone(disk.wos[approvedWo.wo_id]);
    if (!alreadyStarted) {
      disk.started_wos.push(approvedWo.wo_id);
    }
    if (rebuildStale) {
      disk.wos[approvedWo.wo_id].admit = null;
      disk.wos[approvedWo.wo_id].audit = null;
    }
    disk.wos[approvedWo.wo_id].status = "running";
    this.store.saveState(ticket.id, disk);
    log(rebuildStale ? "rebuild_waiting_owner" : "run", check);

    let reviewCapHit = false;
    let hardDenyHit = false;
    let seatWaitReason = null;
    // Chỉ loại hãng không đủ điều kiện cho CẢ HAI vai; với orchestra không loại anthropic khỏi coder nếu chỉ bị loại ở auditor.
    const ineligibleAll = coderSeats.ineligible.filter((v) => auditorSeats.ineligible.includes(v));
    const runUnavailable = [...new Set([...(prepared.unavailable ?? []), ...ineligibleAll])];

    let run;
    try {
      run = await this.wos.runAuto(approvedWo, {
        ticket, state: this.store.getState(ticket.id), signal, policy,
        prepared: { ...prepared, unavailable: runUnavailable },
        guard,
        ineligibleCoders: coderSeats.ineligible,
        ineligibleAuditors: auditorSeats.ineligible,
        autoSeats: { coder: coderSeats.seatMap, auditor: auditorSeats.seatMap },
        rebuildStale, restartAudit,
        initialReviews: disk.wos[approvedWo.wo_id].reviews_used ?? 0,
        onCommit: (sha) => {
          const cur = this.store.getState(ticket.id);
          if (cur?.wos?.[approvedWo.wo_id]) {
            cur.wos[approvedWo.wo_id].last_commit = sha;
            this.store.saveState(ticket.id, cur);
          }
        },
        onReviewCount: (woId, count) => {
          const cur = this.store.getState(ticket.id);
          if (cur?.wos[woId]) {
            cur.wos[woId].reviews_used = count;
            this.store.saveState(ticket.id, cur);
          }
        },
        onReviewCap: () => { reviewCapHit = true; },
        onHardDeny: () => { hardDenyHit = true; },
        // A29 E3: dự án đặt không rà. Lưu đúng commit và mã băm thay đổi, không có người rà, không ghi là đạt.
        onUnreviewed: (report) => {
          const cur = this.store.getState(ticket.id);
          const entry = cur.wos[approvedWo.wo_id];
          entry.writers = [...new Set([...entry.writers, ...report.writers])];
          const packet = buildAuditPacket({
            ticketId: ticket.id, woId: approvedWo.wo_id, project: ticket.project, distro: ticket.distro,
            base: report.base, head: report.head, taskText: report.taskText,
            diff: report.diff, changes: report.changes, testsSummary: report.testsSummary,
          });
          entry.audit = {
            ticket: ticket.id, head: report.head, base: report.base, main: report.main, unreviewed: true, reviewer: null,
            reviewer_vendor: null, reviewer_model: "", full: report.full, digest: sha256Hex(report.diff),
            packet_sha256: packet.packet_sha256, pass: false,
            high: hasBlockingFindings(entry.findings, { mediumOk: mediumAllowed(ticket.project) }), medium: false, contradiction: false,
          };
          this.store.saveState(ticket.id, cur);
          if (ticket.plan && outsideAutoScope(approvedWo, ticket, report.changes)) throw autoError("A26_SCOPE_CONFLICT");
        },
        onAuditResult: (report) => {
          const cur = this.store.getState(ticket.id);
          const entry = cur.wos[approvedWo.wo_id];
          const revModel = typeof report.reviewer_model === "string"
            ? report.reviewer_model : (typeof report.model === "string" ? report.model : "");
          const revVendors = Array.isArray(report.reviewer_vendors) && report.reviewer_vendors.length
            ? report.reviewer_vendors
            : seatVendorsForAuto(report.reviewer, revModel, { a24: a24On });
          const revVendor = report.reviewer_vendor !== undefined
            ? report.reviewer_vendor : (revVendors.length === 1 ? revVendors[0] : null);
          const parsed = parseAutoAuditReport(report.kept, { woId: approvedWo.wo_id, plan: Boolean(ticket.plan), mediumOk: mediumAllowed(ticket.project) });
          const updated = updateFindingLedger(entry.findings, parsed, {
            head: report.head, reviewer: report.reviewer,
            reviewerModel: revModel, reviewerVendor: revVendor, reviewerVendors: revVendors,
            writers: report.writers, seats: this.#seatsOfWos([approvedWo.wo_id]), project: ticket.project,
            vendorRule: report.vendor_rule ?? (a24On ? 1 : undefined), a24: a24On,
          });
          entry.findings = updated.ledger;
          // A29 B2: lượt nào ghi (d) ở dòng kết luận thì việc này không bao giờ được AO ghi để sau, dù lỗi trên dòng mang mục khác.
          if (parsed.verdictCriteria?.includes("d")) entry.d_seen = true;
          entry.writers = [...new Set([...entry.writers, ...report.writers])];
          const packet = buildAuditPacket({
            ticketId: ticket.id, woId: approvedWo.wo_id, project: ticket.project, distro: ticket.distro,
            base: report.base, head: report.head, taskText: report.taskText,
            diff: report.diff, changes: report.changes, testsSummary: report.testsSummary,
          });
          entry.audit = {
            ticket: ticket.id, head: report.head, base: report.base, main: report.main, reviewer: report.reviewer,
            reviewer_vendor: revVendor, reviewer_model: revModel,
            ...(revVendors.length > 1 ? { reviewer_vendors: [...revVendors] } : {}),
            account_id: report.account_id ?? null, auth_epoch: report.auth_epoch ?? null,
            workspace: report.workspace ?? null,
            full: report.full, digest: sha256Hex(report.diff), packet_sha256: packet.packet_sha256,
            pass: report.pass && !parsed.contradiction,
            high: ticket.plan
              ? report.high === true || hasPlanBlockingFindings(updated.ledger)
              : parsed.has_blocking_new || hasBlockingFindings(updated.ledger, { mediumOk: mediumAllowed(ticket.project) }),
            medium: updated.ledger.some((f) => f.status === "open" && f.severity === "Medium"),
            contradiction: parsed.contradiction, ...(entry.d_seen ? { d_seen: true } : {}),
          };
          this.store.saveState(ticket.id, cur);
          if (ticket.plan) {
            if ((parsed.scope_conflict && updated.independent) || outsideAutoScope(approvedWo, ticket, report.changes)) {
              throw autoError("A26_SCOPE_CONFLICT");
            }
            if (entry.audit.high) throw autoError("A26_BLOCKING_FINDING");
          }
        },
        beforeSeat: async (vendor, seatArg, role) => {
          guard();
          const freshPolicy = await this.#checkPolicy(state);
          const seatCheck = await this.#evaluateSeats(state, role);
          const excluded = this.#filterPlanSeats(seatCheck, this.#blockedVendors(ticket));
          const live = apiSeats(), apiLeft = (role === "coder" ? live.writers : live.reviewers).length > 0;
          if (excluded.length && !seatCheck.eligible.length && !apiLeft) throw autoError("A26_TURN_BUDGET");
          if (!seatCheck.eligible.includes(vendor)) {
            if (seatCheck.overageWait && !excluded.includes(vendor) && !apiLeft) {
              seatWaitReason = "AUTO_OVERAGE_RECONFIRM";
              throw autoError("AUTO_OVERAGE_RECONFIRM");
            }
            if (seatCheck.eligible.length || apiLeft) {
              return { policy: freshPolicy, rotate: true, ineligible: seatCheck.ineligible, seats: seatCheck.seatMap };
            }
            seatWaitReason = seatCheck.c06Wait ? "AUTO_C06_WAIT" : "AUTO_QUOTA_WAIT";
            throw autoError(seatWaitReason);
          }
          const pinned = seatCheck.seatMap[vendor];
          if (!pinned?.account_id || !Number.isInteger(pinned.auth_epoch) || !pinned.workspace) {
            throw autoError("AUTO_SEAT_IDENTITY");
          }
          const argId = typeof seatArg === "string" ? seatArg : seatArg?.account_id ?? null;
          const argEpoch = typeof seatArg === "object" && seatArg ? seatArg.auth_epoch ?? null : null;
          const argWs = typeof seatArg === "object" && seatArg ? seatArg.workspace ?? null : null;
          if (typeof this.resolveAccount === "function" && !argId) throw autoError("AUTO_SEAT_IDENTITY");
          if (argId && argId !== pinned.account_id) throw autoError("AUTO_QUOTA_WAIT");
          if (argEpoch !== null && argEpoch !== pinned.auth_epoch) throw autoError("AUTO_OVERAGE_RECONFIRM");
          if (argWs !== null && argWs !== pinned.workspace) throw autoError("AUTO_OVERAGE_RECONFIRM");
          return { policy: freshPolicy, rotate: false, ineligible: seatCheck.ineligible, seat: pinned, seats: seatCheck.seatMap };
        },
        // Ngay trước mỗi lượt API: còn quyền, chính sách dự án còn đúng, kế hoạch chưa quá hạn đo.
        beforeApi: async () => {
          guard();
          await this.#checkPolicy(state);
          this.#blockedVendors(ticket);
        },
        assertSeatReady: (vendor, seat, role, turnSignal) => {
          this.#assertSeatReady(state, vendor, seat, role, turnSignal);
          const blocked = this.#blockedVendors(ticket);
          if (blocked && vendorsOf(vendor, seat.model).some((v) => blocked.has(v))) throw autoError("A26_TURN_BUDGET");
        },
        // Không ném AUTO_QUOTA cứng trong afterSeat để wo.mjs tự xoay hãng A14.4 / A14.4-S1 (P1-14).
        afterSeat: async () => {
          guard();
        },
      });
    } catch (error) {
      if (error?.code === "WO_CLEANUP") throw autoError("AUTO_CLEANUP");
      guard();
      if (error?.code === "WO_STAGE_RECOVER" || this.wos.get?.(approvedWo.wo_id)?.pending_stage_recover) return waitForStage();
      if (error?.code === "AUTO_REVIEW_CAP") {
        const cur = this.store.getState(ticket.id);
        cur.wos[approvedWo.wo_id].status = "triage_manual";
        this.store.saveState(ticket.id, cur);
        log("review_cap", { conditions: [gateResult("reviews", false, "", "Lượt rà 3 FAIL — chuyển triage tay A20")] });
        return { ok: false, stop: "AUTO_REVIEW_CAP" };
      }
      if (error?.code === "AUTO_WORKTREE_DIRTY") {
        // N22-01: giữ nguyên trạng thái WO và báo rõ thư mục chờ Owner kiểm tra.
        const cur = this.store.getState(ticket.id);
        cur.wos[approvedWo.wo_id] = prevWoState;
        this.store.saveState(ticket.id, cur);
        log("wait", {
          conditions: [
            gateResult("worktree", false, "", error.message),
            gateResult("wait", false, "", "AUTO_WORKTREE_DIRTY"),
          ],
        });
        return { wait: "AUTO_WORKTREE_DIRTY" };
      }
      if (rebuildStale && error?.code === "AUTO_MERGE_CONFLICT") {
        const cur = this.store.getState(ticket.id);
        cur.wos[approvedWo.wo_id].status = "waiting_owner";
        this.store.saveState(ticket.id, cur);
        log("rebuild_conflict", {
          conditions: [gateResult("rebuild", false, "", "Xung đột khi dựng lại trên mốc gom mới")],
        });
        throw error;
      }
      if (["AUTO_OVERAGE_RECONFIRM", "AUTO_C06_WAIT", "AUTO_QUOTA_WAIT"].includes(error?.code)) {
        return { wait: error.code };
      }
      if (error?.code === "DASH_SAME_VENDOR" || /^(?:AUTO|A26|PLAN)_/u.test(error?.code)) throw error;
      log("wo_failed", { conditions: [gateResult("run", false, "", "WO chạy lỗi")] });
      const cur = this.store.getState(ticket.id);
      cur.wos[approvedWo.wo_id].status = "failed";
      this.store.saveState(ticket.id, cur);
      return { ok: false };
    }

    if (seatWaitReason) return { wait: seatWaitReason };
    guard();
    const afterDisk = this.store.getState(ticket.id);
    const woState = afterDisk.wos[approvedWo.wo_id];
    const evidence = {
      commit: run.audited_head ?? run.unreviewed_head ?? (run.status === "ready_backlog" ? run.reviewed_head : null) ?? null, writers: run.diff_coders ?? [],
      reviewer: woState.audit?.reviewer ?? null,
      reviewer_vendor: woState.audit?.reviewer_vendor ?? null,
      reviewer_model: woState.audit?.reviewer_model ?? "",
    };

    if (ticket.plan && (run.violations?.some((v) => v.reason === "outside_allow")
        || outsideAutoScope(approvedWo, ticket, run.changes))) throw autoError("A26_SCOPE_CONFLICT");
    if (hardDenyHit) {
      woState.status = "excluded_hard_deny";
      this.store.saveState(ticket.id, afterDisk);
      log("hard_deny_excluded", { ...evidence, conditions: [gateResult("hard_deny", false, "", "Chạm vùng Cấm cứng, loại khỏi phiếu")] });
      return { ok: false };
    }
    if (run.status === "wait") {
      log("wait", { ...evidence, conditions: [gateResult("wait", false, "", run.stop_cause ?? "chờ hãng")] });
      return { wait: "AUTO_QUOTA_WAIT" };
    }
    if (canRestartAudit(run)) {
      const waitCode = run.reason === "auditor_open_limit" ? "AUTO_AUDIT_OPEN_LIMIT"
        : run.reason === "auto_worktree_dirty" ? "AUTO_WORKTREE_DIRTY"
          : "AUTO_QUOTA_WAIT";
      const waitDetail = waitCode === "AUTO_QUOTA_WAIT" ? (run.stop_cause ?? run.reason ?? waitCode) : waitCode;
      woState.status = "waiting_audit";
      this.store.saveState(ticket.id, afterDisk);
      log("wait", { ...evidence, conditions: [gateResult("wait", false, "", waitDetail)] });
      return { wait: waitCode };
    }
    if (reviewCapHit) {
      woState.status = "triage_manual";
      this.store.saveState(ticket.id, afterDisk);
      log("review_cap", { ...evidence, conditions: [gateResult("reviews", false, "", "Lượt rà 3 FAIL — chuyển triage tay A20")] });
      return { ok: false, stop: "AUTO_REVIEW_CAP" };
    }
    if (run.status === "ready_backlog") {
      log("backlog", { ...evidence, conditions: [gateResult("backlog", true, `Hết lượt rà, ${run.backlog_count ?? 0} lỗi vừa và nhẹ ghi vào việc để sau`, "")] });
    }
    if (!["ready", "ready_backlog", "ready_unreviewed"].includes(run.status)) {
      woState.status = "failed";
      this.store.saveState(ticket.id, afterDisk);
      log("merge_refused", { ...evidence, conditions: [gateResult("ready", false, "", "WO chưa sẵn để gom")] });
      return { ok: false };
    }

    return await this.#mergeIntoGroup(state, approvedWo.wo_id, guard, log);
  }

  async #mergeIntoGroup(state, woId, guard, log, { resumeReady = false } = {}) {
    const { ticket, abort: { signal } } = state;
    const disk = this.store.getState(ticket.id);
    const woState = disk.wos[woId];
    // Đọc chính sách & xác minh ghế NGOÀI khóa distro (tránh deadlock P1-11).
    const readGate = async () => {
      const policy = await this.#checkPolicy(state);
      return {
        policy, now: this.now(), nowFn: () => this.now(), grantGen: state.grant.grant_gen,
        expectedGrantGen: state.grant.grant_gen,
      };
    };
    try {
      const merged = await this.wos.mergeAuto(woId, {
        ticket, state: disk, woState, lock: this.lock, signal, guard, log, readGate, resumeReady,
        persistIntent: (tx) => {
          const cur = this.store.getState(ticket.id);
          cur.tx_intent = tx;
          this.store.saveState(ticket.id, cur);
          log("tx_intent", { commit: tx.commit, tx_intent: tx });
        },
        commitGroup: (record) => {
          const cur = this.store.getState(ticket.id);
          cur.commits.push(record);
          cur.group_head = record.commit;
          cur.tx_intent = null;
          cur.wos[woId].status = "merged_group";
          cur.wos[woId].group_commit = record.commit;
          cur.wos[woId].writers = [...new Set([...cur.wos[woId].writers, ...record.writers])];
          this.store.saveState(ticket.id, cur);
        },
        clearIntent: () => {
          const cur = this.store.getState(ticket.id);
          cur.tx_intent = null;
          this.store.saveState(ticket.id, cur);
        },
      });
      if (merged.holdForOwner) {
        const cur = this.store.getState(ticket.id);
        cur.wos[woId].status = "waiting_owner";
        cur.wos[woId].last_head = merged.head;
        cur.wos[woId].last_base = merged.base;
        cur.wos[woId].last_diff_hash = merged.diffHash;
        cur.wos[woId].hold_reasons = merged.reasons;
        this.store.saveState(ticket.id, cur);
        log("hold_for_owner", {
          commit: merged.head, diff_hash: merged.diffHash,
          conditions: [gateResult("hold_for_owner", false, "", merged.reasons.join("; "))],
        });
        return { ok: true, holdForOwner: true };
      }
      if (merged.hardDeny) {
        const cur = this.store.getState(ticket.id);
        cur.wos[woId].status = "excluded_hard_deny";
        this.store.saveState(ticket.id, cur);
      }
      return merged;
    } catch (error) {
      const reason = /^(?:AUTO|WO)_[A-Z_]+$/u.test(error?.code ?? "") ? error.code : "AUTO_FAILED";
      log("merge_refused", { conditions: [gateResult("operation", false, "", reason)] });
      throw error;
    }
  }

  // Owner bấm "Cho vào lô" cho WO nằm ở mục "Chờ bạn" (gắn đúng SHA WO, SHA base và hash diff).
  // Q22-05: đăng ký vào sổ thao tác hủy được TRƯỚC mọi await (gồm recovery); Dừng khi chờ thì không ghi duyệt, không tiến ref.
  async admit(id, woId, { head, base, diffHash, confirm, waitReady = null } = {}) {
    const ticket = this.store.get(id);
    const disk = this.store.getState(id);
    if (this.#closing || !ticket || !disk || ["closed", "merged"].includes(disk.status)) throw autoError("AUTO_OWNER");
    if (this.#ops.has(projectKey(ticket))) throw autoError("AUTO_BUSY");
    if (confirm !== `${id}:${woId}@${head}` && confirm !== `${woId}@${head}`) throw autoError("AUTO_OWNER");
    const woState = disk.wos[woId];
    if (!woState || woState.status !== "waiting_owner") throw autoError("AUTO_ADMIT_REFUSED");
    if (!matches(SHA_RE, head) || !matches(SHA_RE, base) || !matches(SHA256_RE, diffHash)
        || woState.last_head !== head || woState.last_base !== base || woState.last_diff_hash !== diffHash) {
      throw autoError("AUTO_ADMIT_STALE");
    }
    const op = this.#beginOp(ticket, "admit", { wo: woId, enforceDeadline: true, mintGrant: false });
    return this.#runOp(op, async () => {
      if (typeof waitReady === "function") {
        await raceAbort(waitReady(op.abort.signal), op.abort.signal);
        this.#assertOpAlive(op);
      }
      const latestTicket = this.store.get(id);
      if (!latestTicket) throw autoError("AUTO_TICKET");
      op.ticket = latestTicket;
      op.grant = this.#mintGrant(latestTicket, { allowed_account_ids: [] });
      const guard = () => this.#assertGrant(op);
      const log = (event, info) => this.#log(op, event, info);
      await this.reconcile(id, { signal: op.abort.signal });
      guard();
      await this.#checkPolicy(op);
      guard();
      const freshDisk = this.store.getState(id);
      const freshWo = freshDisk?.wos?.[woId];
      if (!freshDisk || ["closed", "merged"].includes(freshDisk.status)) throw autoError("AUTO_OWNER");
      if (!freshWo || freshWo.status !== "waiting_owner") throw autoError("AUTO_ADMIT_REFUSED");
      if (freshDisk.group_head !== base || freshWo.last_head !== head
          || freshWo.last_base !== base || freshWo.last_diff_hash !== diffHash) {
        throw autoError("AUTO_ADMIT_STALE");
      }
      guard();
      freshWo.admit = {
        head, base, diff_hash: diffHash, confirmed_at: new Date(this.now()).toISOString(),
      };
      this.store.saveState(id, freshDisk);
      log("admit", { wo: woId, commit: head, diff_hash: diffHash });
      try {
        return await this.#mergeIntoGroup(op, woId, guard, log);
      } catch (error) {
        const cur = this.store.getState(id);
        if (cur?.wos?.[woId]?.status === "waiting_owner") {
          cur.wos[woId].admit = null;
          this.store.saveState(id, cur);
        }
        if (error?.code === "WO_CLEANUP") throw autoError("AUTO_CLEANUP");
        if (op.stop && !/^(?:AUTO|WO)_[A-Z_]+$/u.test(error?.code ?? "")) throw autoError(op.stop);
        throw error;
      }
    });
  }

  #resolveBatchGrantOpts(ticket) {
    if (this.now() < ticket.deadline) {
      const ids = this.store.getState(ticket.id)?.run_account_ids;
      return { scope: "run", deadline: ticket.deadline, allowed_account_ids: Array.isArray(ids) ? [...ids] : [] };
    }
    const auth = this.#activeBatchReviewAuth(ticket);
    if (!auth) throw autoError("AUTO_DEADLINE");
    return {
      scope: "batch_review", deadline: auth.deadline, auth_gen: auth.auth_gen,
      allowed_account_ids: [...auth.allowed_account_ids],
    };
  }

  // Dựng ứng viên cuối & rà cả lô khi main đã thay đổi (loại toàn bộ hãng đã góp mã/test/cấu hình; giữ E2; lọc quota/C-06/$0).
  async prepareCandidate(id, { runBatchReview = null, waitReady = null } = {}) {
    const ticket = this.store.get(id);
    const disk = this.store.getState(id);
    if (this.#closing || !ticket || !disk || ["closed", "merged"].includes(disk.status) || !disk.commits.length) {
      throw autoError("AUTO_TICKET");
    }
    if (this.#ops.has(projectKey(ticket))) throw autoError("AUTO_BUSY");
    const grantOpts = this.#resolveBatchGrantOpts(ticket);
    const op = this.#beginOp(ticket, "candidate", {
      enforceDeadline: false, deadlineAt: grantOpts.deadline, mintGrant: true, grantOpts,
    });
    return this.#runOp(op, async () => {
      const guard = () => this.#assertGrant(op);
      const { signal } = op.abort;
      if (typeof waitReady === "function") {
        await raceAbort(waitReady(signal), signal);
        guard();
      }
      await this.reconcile(id, { signal });
      guard();
      this.#verifyTicketWoHashes(op.ticket);
      await this.#checkPolicy(op);
      const a24On = this.#a24On();
      const curDisk = this.store.getState(id);
      const allWriters = this.#writersOfCommits(curDisk.commits, a24On);
      const currentMain = await this.wos.readAutoMain(op.ticket, { lock: this.lock, signal });
      guard();
      const picked = await this.#selectBatchReviewers(op, allWriters, curDisk.commits.map((c) => c.wo_id));
      if (picked.status === "no_independent") {
        curDisk.candidate = {
          base_main: currentMain, group_head: curDisk.group_head, commit: null, tree: null,
          wos: curDisk.commits.map((c) => c.wo_id), writers: allWriters, reviewer: null,
          reviewer_vendor: null, reviewer_model: "",
          status: "no_independent_reviewer", message: NO_INDEPENDENT_REVIEWER_MSG,
        };
        this.store.saveState(id, curDisk);
        this.#log(id, "candidate_blocked", {
          writers: allWriters, conditions: [gateResult("reviewer", false, "", NO_INDEPENDENT_REVIEWER_MSG)],
        });
        return structuredClone(curDisk.candidate);
      }
      if (picked.status === "blocked") {
        this.#log(id, "candidate_blocked", {
          writers: allWriters, conditions: [gateResult("reviewer", false, "", picked.reason)],
        });
        throw autoError(picked.reason);
      }
      const built = await this.wos.buildAutoCandidate(op.ticket, curDisk, {
        lock: this.lock, reviewers: picked.reviewers, reviewerSeats: picked.seats,
        allowedAccountIds: picked.allowedAccountIds,
        // Q22-07: sau các lượt test, ngay trước khi mở CLI rà cả lô phải đọc lại hạn mức, C-06, $0 và chọn lại hãng.
        selectReviewers: async () => {
          const fresh = await this.#selectBatchReviewers(op, allWriters, curDisk.commits.map((c) => c.wo_id));
          if (fresh.status === "blocked") {
            this.#log(id, "candidate_blocked", {
              writers: allWriters, conditions: [gateResult("reviewer", false, "", fresh.reason)],
            });
          }
          return fresh;
        },
        runBatchReview: this.#batchReviewTurn(op, runBatchReview), signal, guard,
        onBatchReview: ({ reviewer, reviewerModel, reviewerVendor, reviewerVendors, kept, head, base, diff, sentDiffDigest, changes, testsSummary }) => {
          const parsed = parseAutoAuditReport(kept, { woId: id, mediumOk: mediumAllowed(op.ticket.project) });
          const effModel = typeof reviewerModel === "string" ? reviewerModel : this.#seatModel(op.ticket, reviewer, "auditor");
          let allIndependent = true;
          for (const entry of curDisk.commits) {
            const updated = updateFindingLedger(curDisk.wos[entry.wo_id].findings, parsed, {
              head, reviewer, reviewerModel: effModel, reviewerVendor, reviewerVendors,
              writers: allWriters, seats: this.#seatsOfWos(curDisk.commits.map((c) => c.wo_id)), project: op.ticket.project, vendorRule: 1, a24: a24On,
            });
            curDisk.wos[entry.wo_id].findings = updated.ledger;
            if (!updated.independent) allIndependent = false;
          }
          const fullDigest = sha256Hex(diff);
          const digestMatch = sentDiffDigest === undefined || sentDiffDigest === fullDigest;
          const packet = buildAuditPacket({
            ticketId: id, woId: id, project: op.ticket.project, distro: op.ticket.distro,
            base, head, taskText: op.ticket.goal, diff, changes, testsSummary,
          });
          const anyBlocking = !allIndependent || !digestMatch || parsed.contradiction || !parsed.pass
            || curDisk.commits.some((c) => hasBlockingFindings(curDisk.wos[c.wo_id].findings, { mediumOk: mediumAllowed(op.ticket.project) }));
          return { ok: !anyBlocking, packet_sha256: packet.packet_sha256, diff_digest: fullDigest };
        },
      });
      guard();
      const candModel = typeof built.reviewer_model === "string"
        ? built.reviewer_model : (built.reviewer ? this.#seatModel(op.ticket, built.reviewer, "auditor") : "");
      const candVendors = built.reviewer
        ? resolveReviewerVendors({ reviewer: built.reviewer, reviewerModel: candModel, reviewerVendor: built.reviewer_vendor, a24: a24On })
        : [];
      const candVendor = built.reviewer_vendor !== undefined
        ? built.reviewer_vendor : (candVendors.length === 1 ? candVendors[0] : null);
      curDisk.candidate = {
        base_main: currentMain, group_head: curDisk.group_head, commit: built.commit, tree: built.tree,
        wos: curDisk.commits.map((c) => c.wo_id), writers: allWriters, reviewer: built.reviewer,
        reviewer_vendor: candVendor, reviewer_model: candModel,
        status: built.no_independent ? "no_independent_reviewer" : (built.ok ? "ready" : "review_failed"),
        ...(built.unreviewed ? { unreviewed: true } : {}),
        ...(built.diff_too_large ? { diff_too_large: true } : {}),
        ...(built.diff_redacted ? { diff_redacted: true } : {}),
        message: built.unreviewed ? "Bản ghép qua đủ test, chưa rà (dự án đặt không rà)" : built.ok ? "Ứng viên cuối đạt đủ test và rà độc lập" : (built.reason ?? "Bản ghép chưa đạt"),
        diff_digest: built.ok ? (built.diff_digest ?? null) : null,
        packet_sha256: built.ok ? (built.packet_sha256 ?? null) : null,
      };
      this.store.saveState(id, curDisk);
      this.#log(id, "candidate_prepared", {
        commit: built.commit, writers: allWriters, reviewer: built.reviewer,
        reviewer_vendor: candVendor, reviewer_model: candModel,
        conditions: [gateResult("candidate", built.ok, "Đạt", curDisk.candidate.message)],
      });
      return structuredClone(curDisk.candidate);
    });
  }

  // Tách lô: giữ nguyên xuất xứ hãng và toàn bộ finding còn mở theo WO nguồn, kiểm lại afterOf (gồm revert),
  // dựng lại trên main hiện tại và chạy đủ test 2 lần + rà độc lập (lọc quota/C-06/$0) trước khi mở nút merge-main.
  async splitBatch(id, groups, { confirm, runBatchReview = null, waitReady = null } = {}) {
    const ticket = this.store.get(id);
    const disk = this.store.getState(id);
    if (this.#closing || !ticket || !disk || ["closed", "merged"].includes(disk.status) || confirm !== id) {
      throw autoError("AUTO_OWNER");
    }
    if (this.#ops.has(projectKey(ticket))) throw autoError("AUTO_BUSY");
    if (!Array.isArray(groups) || !groups.length) throw autoError("AUTO_SPLIT_INVALID");
    const grantOpts = this.#resolveBatchGrantOpts(ticket);
    const op = this.#beginOp(ticket, "split", {
      enforceDeadline: false, deadlineAt: grantOpts.deadline, mintGrant: true, grantOpts,
    });
    return this.#runOp(op, async () => {
      const guard = () => this.#assertGrant(op);
      const { signal } = op.abort;
      if (typeof waitReady === "function") {
        await raceAbort(waitReady(signal), signal);
        guard();
      }
      await this.reconcile(id, { signal });
      guard();
      this.#verifyTicketWoHashes(op.ticket);
      await this.#checkPolicy(op);
      const curDisk = this.store.getState(id);
      const commitByWo = new Map(curDisk.commits.map((c) => [c.wo_id, c]));
      const seen = new Set();
      for (const group of groups) {
        if (!Array.isArray(group) || !group.length) throw autoError("AUTO_SPLIT_INVALID");
        for (const woId of group) {
          if (!commitByWo.has(woId) || seen.has(woId)) throw autoError("AUTO_SPLIT_INVALID");
          seen.add(woId);
        }
      }
      const currentMain = await this.wos.readAutoMain(op.ticket, { lock: this.lock, signal });
      guard();
      const splits = [];
      for (let i = 0; i < groups.length; i++) {
        guard();
        const splitId = "s" + (i + 1);
        const woIds = groups[i];
        // Kiểm lại afterOf cho từng WO trong lô con (gồm kiểm commit revert trên main).
        for (let j = 0; j < woIds.length; j++) {
          const spec = op.ticket.wos.find((w) => w.wo_id === woIds[j]);
          const priorInSplit = woIds.slice(0, j);
          const subDisk = { ...curDisk, commits: priorInSplit.map((wid) => commitByWo.get(wid)) };
          const dep = await this.wos.checkAutoAfter(op.ticket, spec, subDisk, { lock: this.lock, baseRef: currentMain, signal });
          guard();
          if (dep.reverted.length) throw autoError("AUTO_AFTER_REVERTED", dep.reverted.join(","));
          if (dep.waiting.length || dep.lost.length) throw autoError("AUTO_SPLIT_DEPENDENCY", [...dep.waiting, ...dep.lost].join(","));
        }
        const a24On = this.#a24On();
        const writers = this.#writersOfCommits(woIds.map((wid) => commitByWo.get(wid)), a24On);
        const carriedFindings = Object.fromEntries(woIds.map((wid) => [wid, structuredClone(curDisk.wos[wid]?.findings ?? [])]));
        const picked = await this.#selectBatchReviewers(op, writers, woIds);
        if (picked.status === "no_independent") {
          splits.push({
            split_id: splitId, wos: woIds, writers, findings: carriedFindings,
            base_main: currentMain, commit: null, tree: null, reviewer: null,
            reviewer_vendor: null, reviewer_model: "",
            status: "no_independent_reviewer", message: NO_INDEPENDENT_REVIEWER_MSG, merged: false,
          });
          continue;
        }
        if (picked.status === "blocked") {
          this.#log(id, "split_blocked", {
            writers, conditions: [gateResult("reviewer", false, "", picked.reason)],
          });
          throw autoError(picked.reason);
        }
        const built = await this.wos.buildSplitCandidate(op.ticket, woIds.map((wid) => commitByWo.get(wid)), {
          lock: this.lock, baseMain: currentMain, reviewers: picked.reviewers, reviewerSeats: picked.seats,
          allowedAccountIds: picked.allowedAccountIds,
          selectReviewers: async () => {
            const fresh = await this.#selectBatchReviewers(op, writers, woIds);
            if (fresh.status === "blocked") {
              this.#log(id, "split_blocked", {
                writers, conditions: [gateResult("reviewer", false, "", fresh.reason)],
              });
            }
            return fresh;
          },
          runBatchReview: this.#batchReviewTurn(op, runBatchReview), signal, guard,
          onBatchReview: ({ reviewer, reviewerModel, reviewerVendor, reviewerVendors, kept, head, base, diff, sentDiffDigest, changes, testsSummary }) => {
            const parsed = parseAutoAuditReport(kept, { woId: `${id}-${splitId}`, mediumOk: mediumAllowed(op.ticket.project) });
            const effModel = typeof reviewerModel === "string" ? reviewerModel : this.#seatModel(op.ticket, reviewer, "auditor");
            const fullDigest = sha256Hex(diff);
            const digestMatch = sentDiffDigest === undefined || sentDiffDigest === fullDigest;
            let blocking = !digestMatch || parsed.contradiction || !parsed.pass;
            for (const wid of woIds) {
              const updated = updateFindingLedger(carriedFindings[wid], parsed, {
                head, reviewer, reviewerModel: effModel, reviewerVendor, reviewerVendors,
                writers, seats: this.#seatsOfWos(woIds), project: op.ticket.project, vendorRule: 1, a24: a24On,
              });
              carriedFindings[wid] = updated.ledger;
              if (!updated.independent || hasBlockingFindings(updated.ledger, { mediumOk: mediumAllowed(op.ticket.project) })) blocking = true;
            }
            const packet = buildAuditPacket({
              ticketId: id, woId: `${id}-${splitId}`, project: op.ticket.project, distro: op.ticket.distro,
              base, head, taskText: op.ticket.goal, diff, changes, testsSummary,
            });
            return { ok: !blocking, packet_sha256: packet.packet_sha256, diff_digest: fullDigest };
          },
        });
        guard();
        const splitModel = typeof built.reviewer_model === "string"
          ? built.reviewer_model : (built.reviewer ? this.#seatModel(op.ticket, built.reviewer, "auditor") : "");
        const splitVendors = built.reviewer
          ? resolveReviewerVendors({ reviewer: built.reviewer, reviewerModel: splitModel, reviewerVendor: built.reviewer_vendor, a24: a24On })
          : [];
        const splitVendor = built.reviewer_vendor !== undefined
          ? built.reviewer_vendor : (splitVendors.length === 1 ? splitVendors[0] : null);
        splits.push({
          split_id: splitId, wos: woIds, writers, findings: carriedFindings,
          base_main: currentMain, commit: built.commit, tree: built.tree, reviewer: built.reviewer,
          reviewer_vendor: splitVendor, reviewer_model: splitModel,
          ...(built.unreviewed ? { unreviewed: true } : {}),
          ...(built.diff_too_large ? { diff_too_large: true } : {}),
          ...(built.diff_redacted ? { diff_redacted: true } : {}),
          diff_digest: built.ok ? (built.diff_digest ?? null) : null,
          packet_sha256: built.ok ? (built.packet_sha256 ?? null) : null,
          status: built.no_independent ? "no_independent_reviewer" : (built.ok ? "ready" : "review_failed"),
          message: built.unreviewed ? "Lô con qua đủ test, chưa rà (dự án đặt không rà)" : built.ok ? "Lô con đạt đủ test và rà độc lập" : (built.reason ?? "Lô con chưa đạt"),
          merged: false,
        });
      }
      guard();
      curDisk.splits = splits;
      this.store.saveState(id, curDisk);
      this.#log(id, "batch_split", { conditions: [gateResult("split", true, `Tách thành ${splits.length} lô con`, "")] });
      return structuredClone(splits);
    });
  }

  #issueMergeConfirm({ ticket, main, group, candidate, splitId = null }) {
    const nowAt = this.now();
    for (const [k, v] of this.#mergeConfirms) {
      if (nowAt >= v.expiresAt) this.#mergeConfirms.delete(k);
    }
    const code = randomBytes(16).toString("hex");
    const expiresAt = nowAt + this.confirmTtlMs;
    this.#mergeConfirms.set(code, {
      ticketId: ticket.id, project: ticket.project, distro: ticket.distro,
      main, group, candidate, splitId, expiresAt,
    });
    return { confirm: code, confirm_expires_at: expiresAt };
  }

  async review(id, { splitId = null } = {}) {
    const ticket = this.store.get(id);
    if (!ticket) throw autoError("AUTO_TICKET");
    await this.reconcile(id);
    const disk = this.store.getState(id);
    const reviewed = await this.wos.reviewAuto(ticket, disk, { lock: this.lock, splitId });
    const waitingOwner = Object.entries(disk.wos)
      .filter(([, entry]) => entry.status === "waiting_owner")
      .map(([woId, entry]) => ({
        wo_id: woId, head: entry.last_head, base: entry.last_base,
        diff_hash: entry.last_diff_hash, reasons: entry.hold_reasons,
        stale: Boolean(disk.group_head && entry.last_base !== disk.group_head),
      }));
    const split = splitId ? disk.splits.find((s) => s.split_id === splitId) : null;
    const splitCurrent = Boolean(split && split.base_main === reviewed.main);
    const candCurrent = Boolean(!splitId && disk.candidate && disk.candidate.base_main === reviewed.main);
    const candidateStatus = split
      ? (splitCurrent ? split.status : "main_moved")
      : (reviewed.main === disk.base_main
        ? "contiguous"
        : (candCurrent ? disk.candidate.status : "main_moved"));
    const candidateMessage = split
      ? (splitCurrent ? split.message : "Nhánh main đã thay đổi từ lúc tách lô")
      : (candCurrent ? disk.candidate.message : null);
    const candidateSha = reviewed.candidate;
    const canIssueConfirm = Boolean(
      candidateSha && candidateSha !== reviewed.main
      && ["contiguous", "ready"].includes(candidateStatus)
      && (!split || !split.merged),
    );
    const confirmInfo = canIssueConfirm
      ? this.#issueMergeConfirm({ ticket, main: reviewed.main, group: reviewed.group, candidate: candidateSha, splitId })
      : { confirm: null, confirm_expires_at: null };
    const winInfo = projectPolicy(ticket.project).windows_report
      ? this.store.windowsStatus(id, candidateSha, { splitId })
      : null;
    return {
      ...reviewed, ...confirmInfo, waiting_owner: waitingOwner,
      unreviewed: disk.commits.filter((c) => c.unreviewed && reviewed.wos.includes(c.wo_id)).map((c) => c.wo_id),
      candidate_status: candidateStatus,
      message: candidateMessage,
      history: this.store.history(id),
      ...(winInfo ? {
        windows: winInfo.passed ? "đạt" : "chưa chạy",
        windows_report: winInfo,
      } : {}),
    };
  }

  async mergeMain(id, { confirm, main, group, candidate, head, splitId = null, waitReady = null, by = "Owner", allowed = () => true } = {}) {
    const targetCandidate = candidate ?? head;
    const ticket = this.store.get(id);
    if (this.#closing || !ticket || this.#ops.has(projectKey(ticket))) throw autoError("AUTO_OWNER");
    const issued = typeof confirm === "string" ? this.#mergeConfirms.get(confirm) : null;
    if (!issued) throw autoError("AUTO_OWNER");
    // Xác nhận 1 lần: xóa ngay khi tiêu thụ để không thể phát lại!
    this.#mergeConfirms.delete(confirm);
    if (this.now() >= issued.expiresAt
        || issued.ticketId !== ticket.id || issued.project !== ticket.project || issued.distro !== ticket.distro
        || issued.main !== main || issued.candidate !== targetCandidate || issued.splitId !== splitId
        || (group !== undefined && issued.group !== group)) {
      throw autoError("AUTO_OWNER");
    }
    const targetGroup = group ?? issued.group;
    const op = this.#beginOp(ticket, "merge_main", {
      enforceDeadline: false, deadlineAt: issued.expiresAt,
      timeoutCode: "AUTO_OWNER", busyCode: "AUTO_OWNER", mintGrant: false,
    });
    return this.#runOp(op, async () => {
      const { signal } = op.abort;
      const guard = () => {
        if (!this.store.get(id)) throw autoError("AUTO_OWNER");
        // AO ghép theo giấy ủy quyền: giấy bị dừng hoặc hết hạn giữa chừng thì không ghép nữa.
        if (!allowed()) throw autoError("AUTO_STOPPED");
        this.#assertOpAlive(op);
      };
      // Q22-05: chờ recovery sau khi đã đăng ký thao tác hủy được.
      if (typeof waitReady === "function") {
        await raceAbort(waitReady(signal), signal);
        guard();
      }
      await this.reconcile(id, { signal });
      guard();
      const disk = this.store.getState(id);
      if (["closed", "merged"].includes(disk.status)) throw autoError("AUTO_OWNER");
      const policy = await this.projectPolicy(ticket, signal);
      guard();
      if (!policyStandard(policy) || !validNonA19aConfirm(ticket.non_a19a_confirm, ticket.project, ticket.distro)) {
        throw autoError("AUTO_PROJECT_POLICY");
      }
      const split = splitId ? disk.splits.find((s) => s.split_id === splitId) : null;
      if (splitId && (!split || split.merged)) throw autoError("AUTO_MAIN_STALE");
      if ((split ? split.status : disk.candidate?.status) === "no_independent_reviewer") {
        throw autoError("AUTO_NO_INDEPENDENT_REVIEWER");
      }
      if (projectPolicy(ticket.project).windows_report && !this.store.windowsPassed(id, targetCandidate, { splitId })) {
        throw autoError("AUTO_WINDOWS");
      }
      this.#verifyTicketWoHashes(ticket);

      // Kiểm lại finding còn mở và E2 trên toàn bộ WO thuộc lô trước khi tiến main!
      const a24On = this.#a24On();
      const includedIds = split ? split.wos : disk.commits.map((c) => c.wo_id);
      if (!includedIds.length) throw autoError("AUTO_MAIN_STALE");
      const batchWriters = new Set();
      const rule = reviewerRule(ticket.project);
      for (const woId of includedIds) {
        const entry = disk.wos[woId];
        const ledger = split ? split.findings[woId] : entry?.findings;
        const commitRec = disk.commits.find((c) => c.wo_id === woId);
        if (!commitRec) throw autoError("AUTO_MAIN_STALE");
        // A29 B2: việc AO ghi để sau trong lô có lượt rà cuối là FAIL chỉ còn lỗi vừa và nhẹ.
        const woNow = this.wos.get?.(woId);
        const backlogged = aoBacklogOk(woNow, commitRec.head, ledger ?? [], { dSeen: entry?.d_seen === true });
        if (hasBlockingFindings(ledger, { mediumOk: backlogged || mediumAllowed(ticket.project) })) throw autoError("AUTO_FINDINGS_OPEN");
        const revVendors = resolveReviewerVendors({
          reviewer: commitRec.reviewer,
          reviewerModel: commitRec.reviewer_model ?? entry?.audit?.reviewer_model,
          reviewerVendor: commitRec.reviewer_vendor ?? entry?.audit?.reviewer_vendor,
          reviewerVendors: commitRec.reviewer_vendors ?? entry?.audit?.reviewer_vendors,
          a24: a24On,
        });
        const commitWriters = new Set(
          resolveWriterVendors(commitRec.writers ?? [], { a24: a24On, vendorRule: commitRec.vendor_rule }) ?? [],
        );
        if (a24On) {
          const liveWo = this.wos.get?.(woId);
          if (liveWo) {
            for (const w of resolveWriterVendors(liveWo.diff_coders ?? [], { a24: true, vendorRule: liveWo.vendor_rule }) ?? []) {
              commitWriters.add(w);
            }
            for (const run of Array.isArray(liveWo.runs) ? liveWo.runs : []) {
              if (run?.role !== "coder" || !VENDORS.includes(run.provider)) continue;
              if (run.quota_hit || run.timed_out || run.empty_turn || run.connector_call || run.reverted) continue;
              for (const w of vendorsOfRun(run)) commitWriters.add(w);
            }
          }
        }
        for (const w of commitWriters) batchWriters.add(w);
        // Bản chưa rà chỉ đi tiếp khi dự án vẫn đang đặt không rà, đúng commit đã ghi.
        if (commitRec.unreviewed) {
          if (rule !== "none" || entry?.audit?.unreviewed !== true || entry.audit.head !== commitRec.head) throw autoError("AUTO_NO_INDEPENDENT_REVIEWER");
          if (!commitWriters.size || writerBanned(ticket.project, [...commitWriters])) throw autoError("AUTO_E2_VIOLATION");
          continue;
        }
        if (this.#isVendorBlocked(ticket, "auditor", revVendors)
            || writerBanned(ticket.project, [...commitWriters])) throw autoError("AUTO_E2_VIOLATION");
        if (a24On) {
          if (revVendors.length !== 1 || !commitWriters.size || reviewerConflict(rule, {
            vendor: revVendors[0], model: commitRec.reviewer_model ?? entry?.audit?.reviewer_model,
            writers: [...commitWriters], seats: this.#seatsOfWos([woId]),
          })) {
            throw autoError("AUTO_NO_INDEPENDENT_REVIEWER");
          }
          // A29 B6: WO rà theo phần thì mọi người rà của các phần đều phải còn hợp lệ theo luật hiện hành.
          const auditRun = woNow?.runs?.findLast?.((r) => r?.role === "auditor" && r.head === commitRec.head && r.verdict === (backlogged ? "FAIL" : "PASS"));
          if (auditRun?.parts?.length && !reviewersOfRun(auditRun).every((r) => r.vendors.length === 1
              && !reviewerBanned(ticket.project, r.vendors) && !reviewerConflict(rule, {
                vendor: r.vendors[0], model: r.model, writers: [...commitWriters], seats: this.#seatsOfWos([woId]),
              }))) {
            throw autoError("AUTO_NO_INDEPENDENT_REVIEWER");
          }
          if (entry?.audit && commitRec.head && (entry.audit.head !== commitRec.head || (entry.audit.pass !== true && !backlogged))) {
            throw autoError("AUTO_NO_INDEPENDENT_REVIEWER");
          }
        }
      }
      const batchRec = split ?? (main !== disk.base_main ? disk.candidate : null);
      if (batchRec?.unreviewed && rule !== "none") throw autoError("AUTO_NO_INDEPENDENT_REVIEWER");
      if (batchRec?.reviewer) {
        const bRev = resolveReviewerVendors({
          reviewer: batchRec.reviewer, reviewerModel: batchRec.reviewer_model,
          reviewerVendor: batchRec.reviewer_vendor, a24: a24On,
        });
        if (this.#isVendorBlocked(ticket, "auditor", bRev)) {
          throw autoError("AUTO_E2_VIOLATION");
        }
        if (a24On && (bRev.length !== 1 || !batchWriters.size || reviewerConflict(rule, {
          vendor: bRev[0], model: batchRec.reviewer_model, writers: [...batchWriters], seats: this.#seatsOfWos(includedIds),
        }))) {
          throw autoError("AUTO_NO_INDEPENDENT_REVIEWER");
        }
      }
      if (split && split.status !== "ready") throw autoError("AUTO_MAIN_STALE");
      let expectedDiffDigest = null;
      if (split) {
        if (!matches(SHA256_RE, split.diff_digest ?? "")) throw autoError("AUTO_DIFF_MISMATCH");
        expectedDiffDigest = split.diff_digest;
      } else if (main !== disk.base_main) {
        if (!disk.candidate || disk.candidate.status !== "ready"
            || disk.candidate.base_main !== main || disk.candidate.commit !== targetCandidate) {
          throw autoError("AUTO_MAIN_STALE");
        }
        if (!matches(SHA256_RE, disk.candidate.diff_digest ?? "")) throw autoError("AUTO_DIFF_MISMATCH");
        expectedDiffDigest = disk.candidate.diff_digest;
      }
      guard();
      return await this.wos.mergeAutoMain(ticket, disk, {
        lock: this.lock, main, group: targetGroup, candidate: targetCandidate, split, expectedDiffDigest,
        policy, signal, guard,
        persistIntent: (tx) => {
          const cur = this.store.getState(id);
          cur.tx_intent = tx;
          this.store.saveState(id, cur);
          this.#log(id, "tx_intent_main", { commit: tx.commit, tx_intent: tx });
        },
        finishMain: ({ commit, wos }) => {
          const cur = this.store.getState(id);
          for (const woId of wos) if (cur.wos[woId]) cur.wos[woId].status = "merged_main";
          if (splitId) {
            const sp = cur.splits.find((s) => s.split_id === splitId);
            if (sp) sp.merged = true;
            if (cur.splits.every((s) => s.merged)) cur.status = "merged";
          } else {
            cur.status = "merged";
          }
          cur.tx_intent = null;
          this.store.saveState(id, cur);
          this.#log(id, "merge_main", { commit });
          this.#ledger("info", `${by} chốt đưa lô phiếu ${id} vào main (${commit.slice(0, 8)})`);
        },
        clearIntent: () => {
          const cur = this.store.getState(id);
          cur.tx_intent = null;
          this.store.saveState(id, cur);
        },
      });
    });
  }

  // Đóng phiếu (bắt buộc trước khi hạ bản app): đối soát lô đã vào main, chuyển WO chưa vào main
  // sang trạng thái bản cũ hiểu đúng (needs_owner / stopped), giữ nguyên ref nhánh gom auto/<phiếu>.
  async close(id, { confirm } = {}) {
    const ticket = this.store.get(id);
    if (!ticket || confirm !== id) throw autoError("AUTO_OWNER");
    const auth = this.#batchReviewAuths.get(id);
    if (auth) auth.revoked = true;
    this.#batchReviewAuths.delete(id);
    await this.stop(ticket.distro, ticket.project);
    await this.reconcile(id);
    const disk = this.store.getState(id);
    const unmergedIds = ticket.wos
      .map((w) => w.wo_id)
      .filter((wid) => disk.wos[wid]?.status !== "merged_main");
    await this.wos.closeAutoWos(unmergedIds);
    disk.status = "closed";
    this.store.saveState(id, disk);
    this.#log(id, "close", { conditions: [gateResult("close", true, "Đóng phiếu an toàn", "")] });
    this.#ledger("info", `Đóng phiếu ${id}, chuyển ${unmergedIds.length} WO chưa vào main về trạng thái tương thích bản cũ`);
    return { id, status: "closed", transitioned_wos: unmergedIds };
  }
}
