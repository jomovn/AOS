import { createHash } from "node:crypto";
import { evidenceBlock, EVIDENCE_NOTICE } from "./evidence.mjs";
import { activityText, decisionText, HANDOFF_LIMIT } from "./handoff.mjs";
import { isCleanProjectText, SUMMARY_INTERVAL_MS } from "./project-store.mjs";
import { DistroLock } from "./pty.mjs";

export const SUMMARY_TIMEOUT_MS = 45_000;
const INPUT_LIMIT = 16 * 1024;
const POLICY_VERSION = 1;
const CLASSES = new Set(["PUBLIC", "INTERNAL_SANITIZED"]);
const EVENT_SOURCES = new Map([
  ["wo", "wo"], ["review", "wo"], ["decision", "owner_confirmation"], ["stage", "project_registry"],
  ["quota", "limits"], ["budget", "budget"], ["question", "project_registry"], ["error", "app"],
]);
const digest = (text) => createHash("sha256").update(text).digest("hex");
const hex = (value) => typeof value === "string" && value.length === 64 && /^[a-f0-9]+$/u.test(value);
const plainObject = (value) => value && Object.getPrototypeOf(value) === Object.prototype;
const matchesIdentity = (data, identity) => data?.project_id === identity.project_id
  && data.distro_identity === identity.distro_identity && data.data_class === identity.data_class;

export class OverviewDistroLock extends DistroLock {
  #busy = new Map();

  run(distro, fn, options) {
    const key = typeof distro === "string" ? distro.toLowerCase() : distro;
    this.#busy.set(key, (this.#busy.get(key) ?? 0) + 1);
    const release = () => {
      const remaining = this.#busy.get(key) - 1;
      if (remaining) this.#busy.set(key, remaining);
      else this.#busy.delete(key);
    };
    let running;
    try { running = super.run(distro, fn, options); }
    catch (error) { release(); throw error; }
    return running.finally(release);
  }

  tryRun(distro, fn) {
    if (typeof distro !== "string" || !distro) return null;
    return this.#busy.has(distro.toLowerCase()) ? null : this.run(distro, fn);
  }
}

// Hồ sơ ghế không có lớp PUBLIC (profiles.mjs DATA_CLASSES); PUBLIC thấp hơn INTERNAL_SANITIZED nên ghế nhận
// INTERNAL_SANITIZED thì cũng nhận PUBLIC. Lớp khác phải khớp đúng (PL, DECISIONS V1.21).
export function recipientAllows(allowed, dataClass) {
  return allowed.includes(dataClass) || (dataClass === "PUBLIC" && allowed.includes("INTERNAL_SANITIZED"));
}

// Dữ liệu vào đi từ sổ app ở ngay điểm dùng. Mọi lỗi đều bỏ cả đoạn, kể cả khi bộ lọc ném lỗi.
function admit({ source, identity, recipient, read, redact, maxBytes, ownerDocument = false }) {
  try {
    if (!identity || typeof identity.project_id !== "string" || !hex(identity.distro_identity)
        || !CLASSES.has(identity.data_class)) return null;
    const payload = read();
    if (!plainObject(payload) || Object.keys(payload).length !== 7 || !matchesIdentity(payload, identity) || !hex(payload.revision)
        || payload.source_id !== source || digest(payload.text) !== payload.digest
        || Buffer.byteLength(payload.text) > maxBytes) return null;
    if (!ownerDocument && (recipient?.transport !== "wsl_subscription"
        || !recipient.provider || !recipient.model || !recipient.profile_id
        || !Array.isArray(recipient.allowed_data_classes)
        || !recipientAllows(recipient.allowed_data_classes, identity.data_class))) return null;
    if (!isCleanProjectText(payload.text, redact, maxBytes)) return null;
    return payload;
  } catch {
    return null;
  }
}

export function projectHandoffBlock({ store, identity, recipient, redact, evidenceId }) {
  const payload = admit({ source: "project_store", identity, recipient, redact,
    maxBytes: HANDOFF_LIMIT, read: () => store.readHandoff() });
  if (!payload) return "";
  try { return evidenceBlock("handoff", payload.text, evidenceId, { untrusted: true }); }
  catch { return ""; }
}

export function projectHandoffDocument({ store, identity, redact }) {
  return admit({ source: "project_store", identity, redact, ownerDocument: true,
    maxBytes: HANDOFF_LIMIT, read: () => store.readHandoff() })?.text ?? "";
}

// Lượt diễn đạt chỉ được trả chữ đơn giản. App lấy liên kết từ sự kiện đã xác minh.
const NON_DISPLAY = /[<>\u0000-\u001f\u007f]|\b(?:WO_[A-Z0-9_]+|[a-z][a-z0-9+.-]*:\/\/|www\.|[a-z0-9-]+\.[a-z]{2,}\b)|(?:^|\s)(?:[A-Za-z]:[\\/]|\.{0,2}[\\/])|\[[^\]]*\]\s*[([]/iu;
function displayText(text, redact, maxBytes) {
  return isCleanProjectText(text, redact, maxBytes) && !NON_DISPLAY.test(text.normalize("NFKC").replace(/\p{Cf}/gu, ""));
}

function eventContent({ project_id: _project, distro_identity: _distro, data_class: _class, ...content }) {
  return content;
}

function validEvent(event, identity, redact) {
  return plainObject(event) && matchesIdentity(event, identity)
    && Number.isSafeInteger(event.id) && event.id > 0
    && EVENT_SOURCES.get(event.kind) === event.source_id && EVENT_SOURCES.has(event.kind)
    && typeof event.at === "string" && Number.isFinite(Date.parse(event.at))
    && typeof event.ref === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/u.test(event.ref) && !/\s/u.test(event.ref)
    && isCleanProjectText(JSON.stringify(eventContent(event)), redact, INPUT_LIMIT);
}

function prepare(context, redact) {
  const { identity, seat, store } = context;
  const activity = store.overviewActivity();
  const original = [];
  if (!activity || !matchesIdentity(activity.identity, identity)) return { original };
  const selected = activity.events.filter(({ id }) => id > (activity.seen ?? 0));
  const vetted = selected.filter((event) => validEvent(event, identity, redact));
  for (const event of vetted) {
    const { id, at, source_id, ref } = event;
    const text = displayText(event.summary, redact, 4096) ? event.summary : activityText(event);
    original.push({ id, at, source_id, ref, text });
  }
  if (!seat || !activity.verified || selected.length !== vetted.length || original.length < 3 || original.length > 30) {
    return { original };
  }
  const { account, model, effort, group, recipient } = seat;
  if (!account || typeof model !== "string" || !model || !group
      || account.distro_identity !== identity.distro_identity || account.distro?.toLowerCase() !== context.distro.toLowerCase()
      || typeof account.account_id !== "string" || !Number.isSafeInteger(account.auth_epoch) || account.auth_epoch < 1
      || recipient?.provider !== account.provider || recipient.model !== model) return { original };
  const revision = digest(JSON.stringify([identity.distro_identity, activity.seen, selected,
    account.account_id, account.provider, model, effort, group, account.auth_epoch, recipient, POLICY_VERSION]));
  const key = { ...identity, revision };
  const raw = JSON.stringify(selected.map(eventContent));
  const text = JSON.stringify(original.map(({ id, text }) => ({ event_id: id, text })));
  const payload = admit({ identity, recipient, source: "project_events", redact, maxBytes: INPUT_LIMIT,
    read: () => Buffer.byteLength(raw) <= INPUT_LIMIT && isCleanProjectText(raw, redact, INPUT_LIMIT)
      ? { ...key, source_id: "project_events", text, digest: digest(text) } : null });
  if (!payload) return { original };
  const prompt = [
    "Diễn đạt các sự kiện bên dưới bằng tiếng Việt dễ hiểu, tối đa mười dòng. Chỉ trả về một mảng JSON, mỗi mục gồm text và event_id đã cho.",
    "Chỉ viết chữ đơn giản. Không chèn đường dẫn, liên kết, mã kỹ thuật hoặc thẻ đánh dấu.",
    EVIDENCE_NOTICE + ".",
    evidenceBlock("project_events", payload.text, undefined, { untrusted: true }),
  ].join("\n\n");
  if (Buffer.byteLength(prompt) > INPUT_LIMIT) return { original };
  return { original, key, prompt, cacheKey: JSON.stringify([key.project_id, key.data_class, revision]) };
}

function checkedLines(lines, original, redact) {
  if (!Array.isArray(lines) || !lines.length || lines.length > 10) return null;
  const known = new Set(original.map(({ id }) => id));
  if (!lines.every((line) => plainObject(line) && Object.keys(line).length === 2
      && known.has(line.event_id) && displayText(line.text, redact, 1024))) return null;
  return isCleanProjectText(JSON.stringify(lines), redact, INPUT_LIMIT) ? lines : null;
}

function parseLines(output, original, redact) {
  if (typeof output !== "string" || Buffer.byteLength(output) > INPUT_LIMIT
      || !isCleanProjectText(output, redact, INPUT_LIMIT)) return null;
  try { return checkedLines(JSON.parse(output), original, redact); }
  catch { return null; }
}

export class ProjectOverview {
  #jobs = new Map();
  #opened = new Map();
  #stopping = false;

  constructor({ lookup, redact, limitsReady, guard, tryLock, verify, run, onOpened, measuring,
    now = () => performance.now(), wallTime = Date.now, recheckMs = 500 }) {
    Object.assign(this, { lookup, redact, limitsReady, guard, tryLock, verify, run, onOpened, measuring, now, wallTime, recheckMs });
  }

  #snapshot(projectId) {
    try {
      const context = this.lookup(projectId);
      if (context?.identity?.project_id === projectId) return { context, ...prepare(context, this.redact) };
    } catch { /* Danh sách trả về chỉ lấy dữ liệu đã kiểm được. */ }
    return { original: [] };
  }

  view(projectId, { refresh = false } = {}) {
    const snapshot = this.#snapshot(projectId);
    const { context, original, key, cacheKey } = snapshot;
    let summary = null;
    if (key) {
      try {
        if (this.guard(context)) summary = checkedLines(context.store.readSummaryCache(key)?.lines, original, this.redact);
      }
      catch { /* Giữ danh sách gốc nếu không đọc được bản diễn đạt. */ }
    }
    if (key && (!summary || refresh) && !this.#stopping) this.#schedule(projectId, snapshot);
    return { events: original, summary };
  }

  #schedule(projectId, snapshot) {
    const { cacheKey, context } = snapshot;
    const now = this.now();
    for (const [key, at] of this.#opened) if (now - at >= SUMMARY_INTERVAL_MS) this.#opened.delete(key);
    if (this.#jobs.has(cacheKey) || this.#opened.has(cacheKey)) return;
    const controller = new AbortController();
    const job = { controller, distro: context.distro, done: null };
    this.#jobs.set(cacheKey, job);
    // Lượt bắt đầu sau khi đã trả bản đọc. Một giữ chỗ đồng bộ dùng cho mọi GET đồng khóa.
    job.done = new Promise((resolve) => setImmediate(resolve))
      .then(() => this.#work(projectId, snapshot, controller))
      .catch(() => {})
      .finally(() => this.#jobs.delete(cacheKey));
  }

  async #work(projectId, snapshot, controller) {
    const { signal } = controller;
    const { context: { distro }, cacheKey } = snapshot;
    const current = () => {
      if (signal.aborted || this.#stopping) return null;
      const live = this.#snapshot(projectId);
      return live.cacheKey === cacheKey && this.guard(live.context) ? live : null;
    };
    const ready = () => {
      const live = current();
      return live && this.limitsReady(live.context) ? live : null;
    };
    if (signal.aborted) return;
    let opened = false;
    const monitor = setInterval(() => {
      try { if (!current()) controller.abort(); }
      catch { controller.abort(); }
    }, this.recheckMs);
    try {
      const started = await this.tryLock(distro, async () => {
        const before = ready();
        if (!before || !before.context.store.canOpenSummary(before.key, this.wallTime())
            || !await this.verify(before.context, signal)) return null;
        const live = ready();
        if (!live) return null;
        const timeoutMs = live.context.store.summaryTimeout() ?? SUMMARY_TIMEOUT_MS;
        // Giữ khóa distro tới khi tiến trình đã mở (hoặc lượt kết thúc không mở), để WO không chen giữa kiểm và spawn.
        let spawning;
        const spawnGate = new Promise((resolve) => { spawning = resolve; });
        const result = this.run(live.context, {
          prompt: live.prompt, timeoutMs, signal, abort: () => controller.abort(),
          beforeSpawn: () => {
            const latest = ready();
            if (!latest || !latest.context.store.reserveSummary(latest.key, this.wallTime())) {
              throw new Error("Tổng quan vừa thay đổi hoặc mới có lượt xử lý.");
            }
            this.#opened.set(cacheKey, this.now());
            opened = true;
            spawning();
          },
        });
        result.then(spawning, spawning);
        await spawnGate;
        return { result };
      });
      const result = await started?.result;
      if (!opened || !result?.ok) return;
      const live = current();
      if (!live) return;
      const lines = parseLines(result.text, live.original, this.redact);
      if (!lines || !live.context.store.writeSummaryCache(live.key, lines)) return;
      if (this.measuring?.(projectId)) live.context.store.recordSummaryTiming(result.durationMs);
    } finally {
      clearInterval(monitor);
      if (opened) this.onOpened?.(snapshot.context);
    }
  }

  async stop(distro = null) {
    if (!distro) this.#stopping = true;
    const active = [...this.#jobs.values()].filter((job) => !distro || job.distro.toLowerCase() === distro.toLowerCase());
    for (const job of active) job.controller.abort();
    await Promise.all(active.map(({ done }) => done));
  }
}

// ---- A25-3 (I-A2, I-B3): khối Tổng quan, việc ưu tiên, sức khỏe và số đo. Chỉ chiếu dữ liệu, không ghi gì. ----
export const STAGE_NAMES = Object.freeze(["Khởi tạo", "Khảo sát/Lập kế hoạch", "Thiết kế", "Test nghiệm thu trước",
  "Xây", "Staging", "Production", "Hậu kiểm"]);
// Chữ giai đoạn trong sổ (handoff.mjs) đổi về đúng mốc.
const STAGE_INDEX = new Map([["Khởi tạo", 0], ["Khảo sát/Lập kế hoạch", 1], ["Thiết kế", 2], ["Test nghiệm thu trước", 3],
  ["Xây", 4], ["Môi trường thử nghiệm", 5], ["Môi trường chính thức", 6], ["Hậu kiểm", 7]]);
const DAY_MS = 86_400_000;
const DONE = new Set(["merged", "empty"]);
const APPROVAL = new Set(["ready", "ready_backlog", "ready_unreviewed"]);
const WAITING = new Set(["needs_owner", "ready", "ready_backlog", "ready_unreviewed", "wait", "blocked"]);
const FAILED = new Set(["stopped", "blocked"]);
// Chờ bạn và chờ hạn mức không tính là hỏng.
const NOT_OUTCOME = new Set(["needs_owner", "wait", "running", "draft"]);
const time = (value) => (typeof value === "string" && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null);
const runEnd = (run) => {
  const start = time(run?.started_at);
  return start === null ? null : start + (Number.isFinite(run.duration_ms) && run.duration_ms > 0 ? run.duration_ms : 0);
};
const lastActivity = (wo) => {
  const ends = (Array.isArray(wo.runs) ? wo.runs : []).map(runEnd).filter((value) => value !== null);
  return ends.length ? Math.max(...ends) : time(wo.created_at);
};
const iso = (ms) => (ms === null ? null : new Date(ms).toISOString());
const woName = (wo) => (typeof wo.title === "string" && wo.title.trim() ? wo.title : wo.wo_id);

const WAIT_REASON = {
  needs_owner: "Việc dừng lại và cần bạn xử lý.",
  ready: "Đã rà đạt, chờ bạn duyệt.",
  ready_unreviewed: "Đã qua test, chưa rà, chờ bạn duyệt.",
  ready_backlog: "Đã rà, còn mục để sau, chờ bạn duyệt.",
  wait: "Đang chờ hạn mức hoặc lượt chạy.",
  blocked: "Đang bị chặn.",
};

// Nhóm 1: lỗi khẩn hoặc cổng chặn cần bạn; 2: thẻ duyệt; 3: câu hỏi chặn; 4: việc chờ lâu nhất.
export function waitingItems(wos, urgent = []) {
  const items = urgent.map((item) => ({ ...item, group: 1 }));
  for (const wo of wos) {
    if (!WAITING.has(wo.status)) continue;
    const attest = wo.status === "blocked" && wo.blocked_reason === "needs_attest";
    const group = wo.status === "needs_owner" || attest ? 1 : APPROVAL.has(wo.status) ? 2 : 4;
    items.push({ id: "wo:" + wo.wo_id, group, kind: "wo", wo_id: wo.wo_id, title: woName(wo),
      reason: attest ? "Cần bạn xác nhận lại tài khoản trước khi chạy."
        // Mã lý do thô (vd coder_failed) không hiện cho Owner.
        : typeof wo.reason_text === "string" && /\p{L}\s\p{L}/u.test(wo.reason_text) ? wo.reason_text.slice(0, 300) : WAIT_REASON[wo.status],
      created_at: iso(time(wo.created_at)), since: iso(lastActivity(wo)) });
  }
  return items.sort(compareItems);
}

function compareItems(a, b) {
  // Lỗi khẩn của app không có giờ tạo: đứng đầu nhóm.
  return a.group - b.group || String(a.created_at ?? "").localeCompare(String(b.created_at ?? ""))
    || String(a.id).localeCompare(String(b.id));
}

// Cùng một hàm cho Tổng quan và Tất cả dự án (I-B3).
export function topAction(items) {
  return items.length ? [...items].sort(compareItems)[0] : null;
}

export function projectHealth({ items, wos, seatsBlocked = false, stage = null, now }) {
  const nowMs = now.getTime();
  const late = items.filter((item) => item.group <= 3 && time(item.since) !== null && nowMs - time(item.since) > DAY_MS);
  if (late.length) {
    return { level: "stuck", label: "Kẹt", reason: `“${late[0].title}” chờ bạn quá 24 giờ.` };
  }
  // Cổng chặn chờ Owner xác nhận tài khoản là Chờ bạn, không phải hỏng (OpenAI API rà A25-3).
  const outcomes = wos.filter((wo) => !NOT_OUTCOME.has(wo.status) && lastActivity(wo) !== null
      && !(wo.status === "blocked" && wo.blocked_reason === "needs_attest"))
    .sort((a, b) => lastActivity(b) - lastActivity(a)).slice(0, 2);
  if (outcomes.length === 2 && outcomes.every((wo) => FAILED.has(wo.status))) {
    return { level: "stuck", label: "Kẹt", reason: "Hai việc kết thúc gần nhất đều hỏng." };
  }
  if (seatsBlocked) {
    return { level: "stuck", label: "Kẹt", reason: "Mọi tài khoản AI gán cho dự án đều chưa đăng nhập." };
  }
  const start = time(stage?.started_at);
  const max = stage?.est_days?.max;
  if (start === null || !(Number.isFinite(max) && max > 0)) {
    return { level: null, label: "chưa có", reason: "Chưa có mốc bắt đầu và ước thời gian để đánh giá tiến độ." };
  }
  const elapsed = Math.max(0, (nowMs - start) / DAY_MS);
  // Chậm chỉ xét từ ngày thứ hai; trước đó đủ dữ liệu thì là Đúng tiến độ.
  if (elapsed >= 1 && elapsed > max) {
    return { level: "slow", label: "Chậm", reason: `Đã chạy ${Math.floor(elapsed)} ngày, quá trần ước ${max} ngày.` };
  }
  const total = wos.filter((wo) => wo.status !== "discarded").length;
  if (!total) return { level: null, label: "chưa có", reason: "Chưa có việc nào để tính tỷ lệ xong." };
  const rate = (100 * wos.filter((wo) => DONE.has(wo.status)).length) / total;
  const floor = (100 * elapsed) / max - 20;
  if (elapsed >= 1 && rate < floor) {
    return { level: "slow", label: "Chậm", reason: `Xong ${Math.round(rate)}% việc, dưới mức cần ${Math.round(floor)}%.` };
  }
  return { level: "on_track", label: "Đúng tiến độ", reason: `Xong ${Math.round(rate)}% việc sau ${Math.floor(elapsed)} ngày.` };
}

export function projectMetrics(wos, spend = null) {
  const auditsOf = (wo) => (Array.isArray(wo.runs) ? wo.runs : []).filter((run) => run?.role === "auditor"
    && typeof run.verdict === "string" && run.verdict);
  const reviewed = wos.filter((wo) => auditsOf(wo).length);
  const reviewRuns = reviewed.reduce((sum, wo) => sum + auditsOf(wo).length, 0);
  const durations = wos.flatMap((wo) => (Array.isArray(wo.runs) ? wo.runs : []))
    .map((run) => run?.duration_ms).filter((ms) => Number.isFinite(ms) && ms > 0);
  return {
    total: wos.length,
    running: wos.filter((wo) => wo.status === "running").length,
    waiting: wos.filter((wo) => WAITING.has(wo.status)).length,
    done: wos.filter((wo) => DONE.has(wo.status)).length,
    reviewed: reviewed.length,
    first_pass_rate: reviewed.length
      ? Math.round((100 * reviewed.filter((wo) => auditsOf(wo)[0].verdict === "PASS").length) / reviewed.length) : null,
    review_runs: reviewed.length ? reviewRuns : null,
    review_avg: reviewed.length ? Math.round((10 * reviewRuns) / reviewed.length) / 10 : null,
    run_ms: durations.length ? durations.reduce((sum, ms) => sum + ms, 0) : null,
    api: spend,
  };
}

const NEXT_STEP = { coder: ["Đang viết", "Rà"], auditor: ["Đang rà", "Chờ bạn duyệt"], third: ["Đang phân tích", "Rà"] };

export function projectBlocks({ entry, wos, urgent = [], active = new Map(), activity = null, state = null,
  decisions = null, spend = null, seatsBlocked = false, handoffReady = false, seatName = (p) => p, accountName = () => null, now }) {
  const items = waitingItems(wos, urgent);
  const stageIndex = state?.stage ? STAGE_INDEX.get(state.stage) ?? null : null;
  const stage = { index: stageIndex, started_at: state?.stage_started_at ?? null, est_days: state?.est_days ?? null };
  const health = projectHealth({ items, wos, seatsBlocked, stage, now });
  const metrics = projectMetrics(wos, spend);
  const known = new Set(wos.map(({ wo_id }) => wo_id));
  const running = wos.filter((wo) => wo.status === "running").map((wo) => {
    const turn = active.get(wo.wo_id) ?? null;
    // Đã nhận chạy nhưng chưa mở ghế: đang kiểm máy và tài khoản.
    const [step, next] = turn ? NEXT_STEP[turn.role] ?? [null, null] : ["Đang chuẩn bị máy", null];
    const since = time(turn?.since);
    return { wo_id: wo.wo_id, title: woName(wo), seat: turn?.provider ? seatName(turn.provider, turn.channel) : null,
      // Tên tài khoản Owner đặt, không hiện mã tài khoản (OpenAI API rà A25-3).
      account: turn?.account_id ? accountName(turn.account_id) : null, step, next,
      elapsed_ms: since === null ? null : Math.max(0, now.getTime() - since) };
  });
  const next = wos.filter((wo) => wo.status === "draft")
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || a.wo_id.localeCompare(b.wo_id))
    .slice(0, 3).map((wo) => ({ wo_id: wo.wo_id, title: woName(wo),
      owner: wo.roles?.coder ? seatName(wo.roles.coder) : null }));
  return {
    project: { name: entry.name, distro: entry.distro, goal: null },
    top_action: topAction(items),
    health,
    progress: { stages: STAGE_NAMES, current: stageIndex, started_at: stage.started_at,
      est_days: stage.est_days, done: metrics.done, total: metrics.total },
    waiting: items,
    running,
    activity,
    next,
    decisions: Array.isArray(decisions) ? decisions.slice(-20).reverse().map((row) => ({
      id: row.id, at: row.at, typed: row.typed, action: decisionText(row.action),
      wo_id: known.has(row.ref) ? row.ref : null })) : null,
    metrics,
    risks: Array.isArray(state?.risks) ? state.risks.slice(0, 5) : null,
    questions: null,
    documents: [
      { doc_id: "plan", title: "Kế hoạch", available: false },
      { doc_id: "spec", title: "Đặc tả", available: false },
      { doc_id: "handoff", title: "Bản bàn giao kỹ thuật", available: Boolean(handoffReady) },
    ],
  };
}
