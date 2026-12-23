// A29 E1. Giấy ủy quyền: người dùng ký một lần, AO tự đi hết kế hoạch trong đúng phạm vi, tiền và hạn đã ghi.
// Tệp này gồm ba phần: sổ giấy (MandateStore), hàm chọn bước kế tiếp (nextStep, thuần) và vòng chạy (Pilot).
// Mọi bước đều gọi lại đúng route người dùng vẫn bấm, nên không có cổng nào bị bỏ qua.
import { GATE_WAIT, isGateCode } from "./machine-gate.mjs";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { atomicWrite } from "./dash.mjs";

export const MANDATE_DIR = "mandates";
// Các chốt có thể giao cho AO. Chốt nào không ghi trong giấy thì vẫn là của người dùng.
export const DELEGATIONS = Object.freeze({
  auto_design: "ao", auto_accept: "ao", auto_next: "ao", auto_plan_change: "ao", auto_merge_main: "ao", auto_resume: "auto",
  deploy_staging: "auto", deploy_production: "auto",
});
const KEYS = Object.keys(DELEGATIONS);
const STATUSES = ["active", "stopped", "done"];
const LOG_MAX = 500, LOG_KEEP = 400, MAX_BYTES = 1024 * 1024;
export const MAX_TRIES = 2;
const MAX_FAILS = 3;
// Một bước làm xong nhiều lần mà việc vẫn đứng nguyên thì dừng hỏi, không lặp mãi cho tốn lượt.
const REPEAT_MAX = Object.freeze({ resume_ticket: Infinity, run_wo: 30 });
const QUOTA_WAIT_MS = 15 * 60_000, RETRY_MS = 60_000;

const plain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const fail = (code) => Object.assign(new Error(code), { code });
const isMs = (v) => Number.isSafeInteger(v) && v > 0;
const text = (v, max) => typeof v === "string" && v.trim() !== "" && v.length <= max;
const strings = (v, max) => Array.isArray(v) && v.length <= max && v.every((s) => text(s, 512));
export const validBudget = (v) => v === null || (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100_000);
const keyOf = (distro, project) => `${distro.toLowerCase()}/${project}`;
const fileOf = (key) => createHash("sha256").update(key).digest("hex").slice(0, 32) + ".json";

const count = (v) => Number.isSafeInteger(v) && v >= 0;
function check(m) {
  if (!plain(m) || m.v !== 1 || !/^m-[0-9a-f-]{8,40}$/.test(m.id) || !text(m.distro, 64) || !text(m.project, 64) || !text(m.goal, 2000)
      || !strings(m.paths, 500) || !validBudget(m.budget_usd) || !isMs(m.deadline) || !isMs(m.created_at)
      || !STATUSES.includes(m.status) || !strings(m.delegated, KEYS.length) || m.delegated.some((k) => !KEYS.includes(k))
      || !(m.wo_ids === null || strings(m.wo_ids, 500)) || !plain(m.acks) || !plain(m.tries) || !plain(m.fails)
      || Object.values(m.tries).some((n) => !count(n)) || Object.values(m.fails).some((f) => !plain(f) || !count(f.n) || !text(f.error, 120))
      || !(m.waiting === null || (plain(m.waiting) && text(m.waiting.code, 120) && ["user", "time"].includes(m.waiting.on)))
      || !Array.isArray(m.log) || m.log.some((e) => !plain(e) || typeof e.at !== "string" || typeof e.code !== "string")) throw fail("MANDATE_FILE");
  return m;
}

export class MandateStore {
  #dir;
  #now;
  #rows = new Map();
  #broken = false;

  constructor({ dataDir, now = () => new Date() }) {
    this.#dir = path.join(dataDir, MANDATE_DIR);
    this.#now = now;
    let names = [];
    try { names = readdirSync(this.#dir); } catch (error) { if (error.code !== "ENOENT") this.#broken = true; }
    for (const name of names.filter((n) => n.endsWith(".json"))) {
      try {
        const file = path.join(this.#dir, name), stat = lstatSync(file);
        if (!stat.isFile() || stat.size > MAX_BYTES) throw fail("MANDATE_FILE");
        const m = check(JSON.parse(readFileSync(file, "utf8")));
        const key = keyOf(m.distro, m.project);
        if (fileOf(key) !== name) throw fail("MANDATE_FILE");
        this.#rows.set(key, m);
      } catch { this.#broken = true; }
    }
  }

  // Có tệp hỏng thì không giấy nào được chạy: không rõ giấy hỏng thuộc dự án nào và đã tiêu bao nhiêu.
  get broken() { return this.#broken; }
  list() { return [...this.#rows.values()].map((m) => structuredClone(m)); }
  get(distro, project) { const m = this.#rows.get(keyOf(distro, project)); return m ? structuredClone(m) : null; }
  // Tiền API của một dự án tính vào giấy đang hiệu lực của dự án đó.
  budgetFor(distro, project) {
    const m = this.#rows.get(keyOf(distro, project));
    return m?.status === "active" ? { id: m.id, cap_usd: m.budget_usd } : null;
  }

  #save(m) {
    if (this.#broken) throw fail("MANDATE_FILE");
    check(m);
    mkdirSync(this.#dir, { recursive: true, mode: 0o700 });
    const key = keyOf(m.distro, m.project);
    atomicWrite(path.join(this.#dir, fileOf(key)), m);
    this.#rows.set(key, m);
    return structuredClone(m);
  }
  #entry(code, extra) { return { at: this.#now().toISOString(), code, ...extra }; }

  create(spec) {
    if (this.get(spec.distro, spec.project)?.status === "active") throw fail("MANDATE_ACTIVE");
    return this.#save({ v: 1, id: spec.id, distro: spec.distro, project: spec.project, goal: spec.goal, paths: spec.paths,
      budget_usd: spec.budget_usd, deadline: spec.deadline, wo_ids: spec.wo_ids ?? null, delegated: spec.delegated, acks: spec.acks ?? {},
      created_at: this.#now().getTime(), status: "active", waiting: null, tries: {}, fails: {}, log: [this.#entry("signed")] });
  }
  // Chỉ sửa khi vẫn đúng giấy đó; người dùng vừa Dừng hoặc ký giấy khác thì lượt cũ không ghi đè được.
  update(id, edit, { active = true } = {}) {
    const m = [...this.#rows.values()].find((row) => row.id === id);
    if (!m || (active && m.status !== "active")) throw fail("MANDATE_STOPPED");
    const next = structuredClone(m);
    edit(next, (code, extra = {}) => next.log.push(this.#entry(code, extra)));
    if (next.log.length > LOG_MAX) next.log = next.log.slice(-LOG_KEEP);
    return this.#save(next);
  }
}

const ask = (code, extra) => ({ wait: { on: "user", code, ...extra } });
const later = (code, ms = 0) => ({ wait: { on: "time", code, ms } });
const act = (name, args = {}) => ({ act: name, args });
// Vì sao một đợt không ghép được, bằng câu người dùng đọc được. Trả null khi sự kiện không nói thêm gì.
const EVENT_CAUSE = Object.freeze({ review_cap: "Đã hết lượt rà mà người rà vẫn chưa cho đạt." });
const KIND_CAUSE = Object.freeze({
  v03: "Máy công ty có tệp cấu hình lạ trong thư mục làm việc. Mở Máy công ty để xem.",
  verdict: "Người rà chưa cho đạt.", findings: "Người rà còn ghi lỗi chưa sửa.",
});
// V1.25.3: lý do phiếu dừng, để màn hình không bảo người dùng "sửa đề bài" khi lỗi không nằm ở đề bài.
const STOP_CAUSE = Object.freeze({
  A26_TURN_BUDGET: "Đã hết trần lượt AI của kế hoạch. Đổi mục “Dừng đợt khi một hãng dùng hết phần này của trần lượt” trong Luật của dự án, hoặc lập lại kế hoạch.",
  A26_TIME_OVERRUN: "Giai đoạn đã vượt ngưỡng thời gian đặt trong Luật của dự án.",
  A26_MEASURE_UNKNOWN: "Thiếu số đo lượt đã dùng hoặc thời gian của giai đoạn.",
  A26_BLOCKING_FINDING: "Người rà báo lỗi nặng chưa xử lý.",
  AUTO_TWO_FAILED: "Nhiều việc liên tiếp gặp lỗi.",
});
export function ticketCause({ event, conditions = [] }) {
  if (EVENT_CAUSE[event]) return EVENT_CAUSE[event];
  const stopped = event === "stop" && STOP_CAUSE[conditions.find((c) => c.id === "stop")?.reason];
  if (stopped) return stopped;
  const bad = conditions.filter((c) => c.ok === false);
  const main = bad.find((c) => c.id === "post_merge_tests") ?? bad.find((c) => KIND_CAUSE[c.id]) ?? (["merge_refused", "post_test_failed"].includes(event) ? bad[0] : null);
  return main ? (KIND_CAUSE[main.id] ?? String(main.reason)).slice(0, 300) : null;
}
const WO_READY = ["ready", "ready_unreviewed"];
const WO_RUNNABLE = ["draft", "wait", "stopped", "blocked", "empty"];

// Hai bản kế hoạch chỉ khác phần chi tiết của giai đoạn mới thì là "mở giai đoạn kế tiếp"; khác mục tiêu,
// danh sách giai đoạn hoặc việc của giai đoạn khác là đổi kế hoạch.
export function samePlanShape(before, after, nextPhase) {
  const shape = (plan) => JSON.stringify([plan?.goal ?? null, (plan?.phases ?? []).map((p) => [p.id, p.title,
    p.id === nextPhase ? null : (p.wos ?? []).map((w) => [w.id, w.title, w.task, w.allow])])]);
  return shape(before) === shape(after);
}

// Chọn đúng một bước kế tiếp từ trạng thái thật. Không gọi gì, không nhớ gì.
export function nextStep({ m, policy, now, busy, ticket, plan, wos, due = null }) {
  const can = (key) => m.delegated.includes(key) && policy[key] === DELEGATIONS[key];
  if (busy) return later("busy");
  if (now >= m.deadline) return ask("deadline");
  if (ticket) {
    if (ticket.foreign) return ask("other_ticket", { ticket: ticket.id });
    if (ticket.running) return later("busy");
    if (["open", "paused", "waiting"].includes(ticket.status) && ticket.stop_code !== "AUTO_DEADLINE" && ticket.remaining_ms > 0) {
      if (["AUTO_QUOTA_WAIT", "AUTO_STOPPED", "AUTO_BUSY", null].includes(ticket.stop_code)) {
        const at = (ticket.stopped_at ?? 0) + (ticket.stop_code === "AUTO_QUOTA_WAIT" ? QUOTA_WAIT_MS : 0);
        return now < at ? later("quota", at - now) : act("resume_ticket", { id: ticket.id });
      }
    }
    if (ticket.commits_count > 0) return can("auto_merge_main") ? act("merge_ticket", { id: ticket.id }) : ask("auto_merge_main", { ticket: ticket.id });
    if (ticket.waiting_owner_count > 0) return ask("waiting_owner", { ticket: ticket.id });
    return act("close_ticket", { id: ticket.id, ...(ticket.cause ? { cause: ticket.cause } : {}) });
  }
  const start = () => {
    const ready = wos.filter((w) => w.eligible && (m.tries[w.wo_id] ?? 0) < MAX_TRIES);
    if (ready.length) return act("start_ticket", { wo_ids: ready.map((w) => w.wo_id) });
    const cause = m.log?.findLast((e) => e.code === "close_ticket")?.cause;
    return ask("stuck", { wo_ids: wos.slice(0, 20).map((w) => w.wo_id), ...(cause ? { cause } : {}) });
  };
  // Mã đã vào nhánh chính thì đưa lên các đích đã giao trước khi đi tiếp.
  const ship = due && can("deploy_" + due.target) ? act("deploy", due) : null;
  if (!plan) return wos.length ? start() : ship ?? { done: true };

  const { steps, review, accept } = plan;
  const active = steps?.active;
  if (!active) return ask("approve_plan");
  if (!steps.build || (accept && !steps.acceptance)) return ask("plan_unreadable");
  const pending = review.draft && review.draft.digest !== active.digest;
  const built = steps.build.length > 0 && steps.build.every((row) => row.status === "merged");
  const closed = built && (!accept || steps.acceptance.status === "merged");
  if (!closed) {
    if (pending) return ask("plan_draft");
    if (!steps.design) return can("auto_design") ? act("design") : ask("auto_design");
    if (accept) {
      const a = steps.acceptance;
      if (!a.wo_id) return act("accept_create");
      if (!a.pinned) {
        if (WO_READY.includes(a.status)) return can("auto_accept") ? act("accept_pin") : ask("auto_accept");
        if (WO_RUNNABLE.includes(a.status)) return act("run_wo", { wo_id: a.wo_id });
        return ask("wo_needs_you", { wo_ids: [a.wo_id] });
      }
      if (!a.red) return can("auto_accept") ? act("accept_red") : ask("auto_accept");
    }
    const made = new Set(steps.build.filter((row) => row.wo_id).map((row) => row.plan_wo_id));
    const missing = steps.build.find((row) => !row.wo_id && row.after.every((id) => made.has(id)));
    if (missing) return act("build_create", { wo_id: missing.plan_wo_id });
    if (!built && steps.build.some((row) => !row.wo_id)) return ask("plan_order");
    if (!built) return start();
    if (!steps.acceptance.main_green_at) return can("auto_accept") ? act("accept_green", { wo_id: steps.acceptance.wo_id }) : ask("auto_accept");
    return can("auto_merge_main") ? act("accept_merge", { wo_id: steps.acceptance.wo_id }) : ask("auto_merge_main");
  }
  if (ship) return ship;
  if (plan.last_phase) return { done: true };
  if (!can("auto_next")) return ask("auto_next");
  if (!pending) return act("plan_write", { digest: active.digest });
  if (!review.gate.ok) {
    const last = review.reports.findLast((r) => r.digest === review.draft.digest);
    return last && last.verdict !== "PASS" ? act("plan_write", { digest: review.draft.digest }) : act("plan_review", { digest: review.draft.digest, n: review.reports.length });
  }
  if (!plan.in_scope) return ask("scope");
  if (!plan.same_shape && !can("auto_plan_change")) return ask("auto_plan_change");
  return act("plan_approve", { digest: review.draft.digest });
}

// Đang bận thì chờ, không tính là lỗi. Hết hạn mức hoặc thiếu ghế thì chờ lâu hơn.
const BUSY = /^(?:AUTO_BUSY|WO_BUSY|WO_CLEANUP_PENDING|PROJECT_UNAVAILABLE)$/;
const NO_SEAT = /^(?:PLAN_SEAT_UNAVAILABLE|PLAN_NO_SEAT|PLAN_QUOTA|AUTO_NO_SEATS|AUTO_QUOTA_WAIT|AUTO_QUOTA|WO_NO_ACCOUNT|WO_NO_SEAT|ACCOUNT_[A-Z_]+)$/;
// A30: bước gọi AI, chạy test hoặc đưa lên phải giữ suất cho máy của mình trước khi ghi bất cứ gì vào giấy.
const HELD_STEPS = new Set(["start_ticket", "resume_ticket", "run_wo", "plan_write", "plan_review", "merge_ticket", "deploy"]);
const GATE_RETRY_MS = 9_000; // ngắn hơn một nhịp 10 giây để nhịp kế tiếp hỏi lại ngay
const NO_MONEY = "BUDGET_MANDATE_CAP";
const READ_STEP = "read";
const CODE_CAUSE = Object.freeze({
  PLAN_TURN_CAP: "Đã dùng hết số lượt lập và rà kế hoạch. Tăng mục Tổng số lượt AI để lập và rà kế hoạch trong Luật của dự án rồi bấm Thử lại.",
  PLAN_DRAFT_BLOCKED: "Lượt viết kế hoạch bị chặn. Xem lý do ở bước 3 của thẻ Kế hoạch.",
});
const codeOf = (error) => String(error?.code && typeof error.code === "string" ? error.code : error?.message ?? "MANDATE_FAILED").match(/^[A-Z][A-Z0-9_]{2,80}/)?.[0] ?? "MANDATE_FAILED";

export class Pilot {
  #o;
  #busy = new Map();
  #retryAt = new Map();
  #halted = new Set();
  #timer = null;
  #closed = false;

  // read(m) trả trạng thái thật; steps là các bước đã nối với route của app.
  constructor({ store, read, steps, policyOf, now = () => new Date(), emit = () => {}, log = () => {}, stopWork = async () => {}, everyMs = 10_000, redact = (text) => text, hold = (_distro, _step, work) => work() }) {
    this.#o = { store, read, steps, policyOf, now, emit, log, stopWork, everyMs, redact, hold };
  }

  // C12: mở lại app. Dự án không giao mục này thì giấy dừng, chờ người dùng bấm Chạy tiếp.
  boot() {
    const { store, policyOf } = this.#o;
    if (store.broken) return;
    for (const m of store.list().filter((row) => row.status === "active")) {
      if (m.delegated.includes("auto_resume") && policyOf(m).auto_resume === "auto") continue;
      store.update(m.id, (row, note) => { row.status = "stopped"; row.waiting = { on: "user", code: "app_restarted" }; note("app_restarted"); });
    }
  }
  start() {
    if (this.#timer || this.#closed) return;
    this.#timer = setInterval(() => { void this.tick(); }, this.#o.everyMs);
    this.#timer.unref?.();
  }
  async close() {
    this.#closed = true;
    clearInterval(this.#timer);
    this.#timer = null;
  }
  tick() {
    if (this.#closed || this.#o.store.broken) return Promise.resolve();
    return Promise.all(this.#o.store.list().filter((m) => m.status === "active").map((m) => this.#one(m.id)));
  }
  #one(id) {
    if (this.#busy.has(id)) return this.#busy.get(id);
    const run = this.#step(id).catch((error) => {
      if (error?.code !== "MANDATE_STOPPED") this.#o.log({ level: "warn", msg: `Tu chay: ${codeOf(error)}` });
    }).finally(() => this.#busy.delete(id));
    this.#busy.set(id, run);
    return run;
  }
  // Các route chạy thay người dùng hỏi lại ngay trước khi đưa nhánh chính đi tiếp.
  active(id) {
    try { return this.#alive(id).deadline > this.#o.now().getTime(); } catch { return false; }
  }
  #alive(id) {
    const m = this.#o.store.list().find((row) => row.id === id);
    if (this.#closed || this.#halted.has(id) || m?.status !== "active") throw fail("MANDATE_STOPPED");
    return m;
  }
  #wait(id, waiting) {
    const m = this.#alive(id);
    if (JSON.stringify(m.waiting) === JSON.stringify(waiting)) return;
    this.#o.store.update(id, (row, note) => { row.waiting = waiting; if (waiting?.on === "user") note("wait", { why: waiting.code }); });
    this.#o.emit({ type: "mandate", project: m.project });
  }

  // Lỗi cần người dùng quyết ngay thì không thử lại cho tốn lượt.
  #fail(id, key, step, error) {
    const code = codeOf(error);
    // Lỗi không có mã là lỗi của chính AO: ghi loại lỗi vào nhật ký, không để giấy kẹt mà không ai biết vì sao.
    if (code === "MANDATE_FAILED") this.#o.log({ level: "error", msg: `Tu chay: buoc ${step} loi ${String(error?.name)}: ${String(error?.message).slice(0, 200)}` });
    const m = this.#alive(id), n = error?.ask === true ? MAX_FAILS : Math.min(MAX_FAILS, (m.fails[key]?.n ?? 0) + 1);
    this.#retryAt.set(id, this.#o.now().getTime() + RETRY_MS);
    // Bước có lý do cụ thể (test nào chưa đúng) thì ghi kèm, để người dùng biết phải sửa gì.
    const why = CODE_CAUSE[code] ? { cause: CODE_CAUSE[code] } : Array.isArray(error?.extra?.reasons) ? { cause: String(this.#o.redact(error.extra.reasons.slice(0, 3).map(String).join("; "))).slice(0, 300) } : {};
    if (m.fails[key]?.n !== n) this.#o.store.update(id, (row, note) => { row.fails[key] = { n, error: code, ...why }; note("step_failed", { step, error: code, ...why }); });
    if (step === READ_STEP && n >= MAX_FAILS) this.#wait(id, { on: "user", code: "failed", step, error: code });
  }

  async #step(id) {
    const { store, read, policyOf, now, emit } = this.#o;
    let m = this.#alive(id);
    if ((this.#retryAt.get(id) ?? 0) > now().getTime()) return;
    let state;
    try { state = await read(m); } catch (error) { this.#fail(id, READ_STEP, READ_STEP, error); return; }
    m = this.#alive(id);
    // Đọc được là việc đã xong thật, không phụ thuộc suất máy: xóa ngay để lỗi đọc cách quãng không cộng dồn khi giấy chờ.
    if (m.fails[READ_STEP]) m = store.update(id, (row) => { delete row.fails[READ_STEP]; });
    const next = nextStep({ ...state, m, policy: policyOf(m), now: now().getTime() });
    if (next.done) {
      store.update(id, (row, note) => { row.status = "done"; row.waiting = null; note("done"); });
      emit({ type: "mandate", project: m.project });
      return;
    }
    if (next.wait) {
      const { ms, ...waiting } = next.wait;
      if (waiting.code === "busy") return;
      // Chờ người dùng thì mỗi phút mới đọc lại trạng thái một lần.
      this.#retryAt.set(id, now().getTime() + Math.min(ms || RETRY_MS, RETRY_MS));
      this.#wait(id, waiting);
      return;
    }
    const key = next.act + ":" + JSON.stringify(next.args);
    if ((m.fails[key]?.n ?? 0) >= MAX_FAILS) { this.#retryAt.set(id, now().getTime() + RETRY_MS); this.#wait(id, { on: "user", code: "failed", step: next.act, error: m.fails[key].error, ...(m.fails[key].cause ? { cause: m.fails[key].cause } : {}) }); return; }
    if ((m.tries["#" + key] ?? 0) >= (REPEAT_MAX[next.act] ?? 5)) { this.#wait(id, { on: "user", code: "no_progress", step: next.act }); return; }
    if (!HELD_STEPS.has(next.act)) return this.#act(id, m, next, key);
    try {
      await this.#o.hold(m.distro, next.act, () => this.#act(id, m, next, key));
    } catch (error) {
      if (!isGateCode(codeOf(error))) throw error;
      this.#gateWait(id, codeOf(error));
    }
  }

  // Máy khác đang giữ suất hoặc thiếu bộ nhớ: chờ, không tính lượt thử, không tính lỗi.
  #gateWait(id, code) {
    this.#retryAt.set(id, this.#o.now().getTime() + GATE_RETRY_MS);
    this.#wait(id, { on: "time", code: GATE_WAIT[code] });
  }

  async #act(id, m, next, key) {
    const { store, steps, now, emit } = this.#o;
    this.#wait(id, null);
    if (next.act === "start_ticket") {
      // Ghi số lần thử trước khi mở đợt: mất điện giữa chừng cũng không thử mãi một việc.
      store.update(id, (row) => { for (const wo of next.args.wo_ids) row.tries[wo] = (row.tries[wo] ?? 0) + 1; });
    }
    try {
      await steps[next.act](m, next.args, () => this.#alive(id));
      // Việc vừa chờ hạn mức xong lại chờ tiếp thì giãn nhịp, không hỏi dồn.
      if (next.act === "run_wo" && m.tries["#" + key]) this.#retryAt.set(id, now().getTime() + QUOTA_WAIT_MS);
      else this.#retryAt.delete(id);
      store.update(id, (row, note) => { delete row.fails[key]; row.tries["#" + key] = (row.tries["#" + key] ?? 0) + 1; note(next.act, next.args); });
    } catch (error) {
      this.#alive(id);
      const code = codeOf(error);
      if (next.act === "start_ticket") store.update(id, (row) => { for (const wo of next.args.wo_ids) row.tries[wo] = Math.max(0, (row.tries[wo] ?? 1) - 1); });
      if (BUSY.test(code)) return;
      if (isGateCode(code)) { this.#gateWait(id, code); return; }
      if (code === NO_MONEY) { this.#retryAt.set(id, now().getTime() + RETRY_MS); this.#wait(id, { on: "user", code: "no_money", step: next.act }); return; }
      const seat = NO_SEAT.test(code);
      this.#retryAt.set(id, now().getTime() + (seat ? QUOTA_WAIT_MS : RETRY_MS));
      if (seat) { this.#wait(id, { on: "time", code: "no_seat", step: next.act, error: code }); return; }
      this.#fail(id, key, next.act, error);
    } finally {
      emit({ type: "mandate", project: m.project });
    }
  }

  // Dừng là thu hồi: giấy hết hiệu lực ngay, việc đang chạy bị dừng theo.
  async stop(distro, project, why = "user") {
    const m = this.#o.store.get(distro, project);
    if (m?.status !== "active") return m;
    // Chặn ngay trong bộ nhớ: không ghi được tệp giấy thì AO vẫn không mở thêm bước nào và việc đang chạy vẫn bị dừng.
    this.#halted.add(m.id);
    try {
      const out = this.#o.store.update(m.id, (row, note) => { row.status = "stopped"; row.waiting = { on: "user", code: "stopped" }; note("stopped", { why }); });
      this.#o.emit({ type: "mandate", project });
      return out;
    } finally { await this.#o.stopWork(m); }
  }
  resume(distro, project, patch = {}) {
    const m = this.#o.store.get(distro, project);
    if (!m || m.status === "done") throw fail("MANDATE_NONE");
    const out = this.#o.store.update(m.id, (row, note) => {
      Object.assign(row, patch, { status: "active", waiting: null, fails: {}, tries: {} });
      note("resumed");
    }, { active: false });
    this.#retryAt.delete(m.id);
    this.#halted.delete(m.id);
    this.#o.emit({ type: "mandate", project });
    void this.tick();
    return out;
  }
}
