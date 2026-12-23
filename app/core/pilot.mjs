// A29 E1, C12-C14. Nối giấy ủy quyền với các route sẵn có của app: đọc trạng thái, làm từng bước, và bốn route cho màn hình.
import { randomUUID } from "node:crypto";
import { inScope } from "./auto-policy.mjs";
import { DELEGATIONS, MandateStore, nextStep, Pilot, samePlanShape, ticketCause, validBudget } from "./mandate.mjs";
import { projectPolicy } from "./policy-rules.mjs";
import { HttpError, TOKEN_HEADER } from "./server.mjs";
import { woMergeHead } from "./wo.mjs";

const HOUR = 3600_000;
export const MAX_HOURS = 24 * 90;
const asks = (code) => Object.assign(new Error(code), { code, ask: true });
const LIST_DONE = ["merged", "discarded"];

export const pilotSession = (id) => "giay-uy-quyen:" + id;

export function createPilot({ redact, dataDir, now, emit, log, mandates, call, busy, wos, autoStore, planInfo, accountsFor, normalizeAcks, derivePaths,
  cleanText, planMode, stopWork, spendOf, plProject, bodyKeys, everyMs, releases = null, hold }) {
  // Lời xác nhận "không trả thêm" người dùng đã tích lúc ký, chỉ dùng khi vẫn đúng phiên đăng nhập và workspace đó.
  const acksFor = (m) => Object.fromEntries(accountsFor(m.distro, m.project).flatMap((a) => {
    if (a.guard_ok === false) return [];
    const base = { account_id: a.account_id, provider: a.provider, auth_epoch: a.auth_epoch, workspace: a.workspace };
    if (a.overage_mode === "none") return [[a.account_id, base]];
    const old = m.acks[a.account_id];
    return old && old.auth_epoch === a.auth_epoch && old.workspace === a.workspace && old.checks ? [[a.account_id, { ...base, checks: old.checks }]] : [];
  }));
  const openTicket = (m) => {
    const row = autoStore.listOpenTickets().find(({ ticket }) => ticket.project === m.project && ticket.distro.toLowerCase() === m.distro.toLowerCase());
    if (!row) return null;
    const { ticket, state } = row;
    let stop = null, cause = null;
    // Lần dừng chỉ có nghĩa khi sau nó chưa có lần chạy nào khác.
    for (const e of autoStore.history(ticket.id)) {
      if (e.event === "stop") stop = e;
      else if (["start", "resume"].includes(e.event)) stop = cause = null;
      cause = ticketCause(e) ?? cause;
    }
    return { id: ticket.id, wo_ids: ticket.wos.map((w) => w.wo_id), running: busy(m.distro), status: state.status, commits_count: state.commits?.length ?? 0,
      waiting_owner_count: Object.values(state.wos ?? {}).filter((w) => w.status === "waiting_owner").length,
      remaining_ms: ticket.deadline - now().getTime(),
      stop_code: stop?.conditions?.find((c) => c.id === "stop")?.reason ?? null, stopped_at: stop ? Date.parse(stop.at) : null, cause };
  };
  const listOf = async (m, ids) => {
    const live = wos.list().filter((w) => ids.includes(w.wo_id) && w.project === m.project && !LIST_DONE.includes(w.status));
    if (!live.length) return [];
    const preview = await call("GET", "/api/auto/preview", m, { query: { distro: m.distro, project: m.project } });
    if (!preview.project_ok) throw asks("AUTO_PROJECT_POLICY");
    const by = new Map(preview.wos.map((w) => [w.wo_id, w]));
    return live.sort((a, b) => ids.indexOf(a.wo_id) - ids.indexOf(b.wo_id))
      .map(({ wo_id }) => ({ wo_id, eligible: by.get(wo_id)?.eligible === true }));
  };
  const read = async (m) => {
    const due = async () => releases ? releases.due(m, (key) => m.delegated.includes(key) && projectPolicy(m.project)[key] === DELEGATIONS[key]) : null;
    if (busy(m.distro)) return { busy: true };
    const ticket = openTicket(m);
    // Đợt do người dùng tự mở với việc ngoài giấy thì AO không chạy tiếp, không ghép, không đóng.
    const mine = (ids) => !ticket || { ticket: { ...ticket, foreign: !ticket.wo_ids.every((id) => ids.includes(id)) } };
    if (m.wo_ids && ticket) return mine(m.wo_ids);
    if (m.wo_ids) {
      const left = await listOf(m, m.wo_ids);
      return { plan: null, wos: left, due: left.length ? null : await due() };
    }
    const view = await call("GET", "/api/projects/:id/plan", m, { params: { id: m.project } });
    const ids = (view.steps?.build ?? []).map((row) => row.wo_id).filter(Boolean);
    if (ticket) return mine(ids);
    const { snapshot_phases: phases, phase, draft_plan, plan, draft_paths } = planInfo(m.project, view.review.draft?.digest ?? null);
    const index = phases.indexOf(phase);
    return {
      plan: { steps: view.steps, review: view.review, accept: projectPolicy(m.project).plan_accept === "required", last_phase: index === phases.length - 1,
        in_scope: Boolean(draft_paths) && draft_paths.every((p) => inScope(p, m.paths)), same_shape: samePlanShape(plan, draft_plan, phases[index + 1]) },
      wos: ids.length ? await listOf(m, ids) : [],
      due: view.steps?.build?.length && view.steps.build.every((row) => row.status === "merged") ? await due() : null,
    };
  };

  const plan = (m, suffix, body = {}) => call("POST", "/api/projects/:id/plan/" + suffix, m, { params: { id: m.project }, body });
  const auto = (m, id, name, body = {}) => call("POST", "/api/auto/:id/" + name, m, { params: { id }, body });
  const review = (m, id) => call("GET", "/api/auto/:id/review", m, { params: { id }, query: {} });
  const grant = (m, id) => ({ confirm: id, non_a19a_confirmed: true, overage_acks: acksFor(m) });
  const steps = {
    design: async (m, _args, alive) => {
      const card = await plan(m, "approval-card", { action: "design" });
      alive();
      await plan(m, "design/complete", { nonce: card.nonce, confirm: card.phrase, digest: card.digest });
    },
    accept_create: (m) => plan(m, "acceptance-wo"),
    accept_pin: (m) => plan(m, "acceptance/pin"),
    accept_red: (m) => plan(m, "acceptance/red"),
    accept_green: (m, { wo_id }) => plan(m, "green", { wo_id }),
    accept_merge: (m, { wo_id }) => call("POST", "/api/wo/:id/merge", m, { params: { id: wo_id }, body: { confirm: wo_id, head: woMergeHead(wos.get(wo_id)) } }),
    build_create: (m, { wo_id }) => plan(m, "build-wo", { wo_id }),
    run_wo: (m, { wo_id }) => {
      const wo = wos.get(wo_id);
      return call("POST", "/api/wo/:id/run", m, { params: { id: wo_id }, body: wo?.status === "wait" && wo.resume ? { resume: true } : {} });
    },
    start_ticket: async (m, { wo_ids }, alive) => {
      const list = wo_ids.map((id) => wos.get(id));
      if (!derivePaths(list).every((p) => inScope(p, m.paths))) throw asks("MANDATE_SCOPE");
      const policy = projectPolicy(m.project);
      let limits = {};
      if (!m.wo_ids) {
        const pre = await call("GET", "/api/projects/:id/plan/ticket-prefill", m, { params: { id: m.project } });
        limits = { max_wos: Math.min(pre.max_wo, policy.auto_max_wos), hours: pre.hours };
      }
      const preview = await call("GET", "/api/auto/preview", m, { query: { distro: m.distro, project: m.project } });
      alive();
      if (m.deadline - now().getTime() < 60_000) throw asks("MANDATE_DEADLINE");
      const ms = Math.min((limits.hours ?? policy.auto_hours) * HOUR, policy.auto_hours * HOUR, m.deadline - now().getTime());
      await call("POST", "/api/auto/start", m, { body: { id: preview.suggested_id, confirm: preview.suggested_id, distro: m.distro, project: m.project,
        goal: m.goal.slice(0, 240), wo_ids, max_wos: limits.max_wos ?? policy.auto_max_wos, duration_ms: Math.max(60_000, Math.floor(ms)), overage_acks: acksFor(m) } });
    },
    resume_ticket: (m, { id }) => auto(m, id, "resume", grant(m, id)),
    merge_ticket: async (m, { id }, alive) => {
      let view = await review(m, id);
      if (view.candidate_status === "main_moved") {
        alive();
        if (m.deadline - now().getTime() < 60_000) throw asks("MANDATE_DEADLINE");
        await auto(m, id, "batch-auth", { ...grant(m, id), duration_ms: Math.max(60_000, Math.min(HOUR * 2, m.deadline - now().getTime())) });
        alive();
        await auto(m, id, "candidate");
        view = await review(m, id);
      }
      if (projectPolicy(m.project).windows_report && !view.windows_report?.passed) throw asks("AUTO_WINDOWS");
      if (!view.confirm) throw asks("MANDATE_BATCH_BLOCKED");
      alive();
      await auto(m, id, "merge-main", { confirm: view.confirm, main: view.main, group: view.group, candidate: view.candidate, head: view.candidate });
    },
    close_ticket: (m, { id }) => auto(m, id, "close", { confirm: id }),
    plan_write: async (m, _args, alive) => {
      const usable = ["draft", "blocked", "stopped", "plan_draft_ready"];
      let wo = wos.list().findLast((w) => w.wo_type === "plan" && w.project === m.project && usable.includes(w.status));
      wo ??= await plan(m, "wo", { title: "Lập kế hoạch " + m.project });
      alive();
      const done = await call("POST", "/api/projects/:id/plan/wo/:wo_id/run", m, { params: { id: m.project, wo_id: wo.wo_id }, body: {} });
      if (done?.status === "blocked") throw Object.assign(new Error("PLAN_DRAFT_BLOCKED"), { code: done.reason === "plan_turn_cap" ? "PLAN_TURN_CAP" : "PLAN_DRAFT_BLOCKED" });
    },
    deploy: (m, { target, commit }) => releases.autoDeploy(m, target, commit),
    plan_review: (m) => plan(m, "k7"),
    plan_approve: async (m, { digest }, alive) => {
      const card = await plan(m, "approval-card", { action: "approve-change" });
      if (card.new_digest !== digest) throw Object.assign(new Error("PLAN_DIGEST_CHANGED"), { code: "PLAN_DIGEST_CHANGED" });
      alive();
      await plan(m, "approve-change", { nonce: card.nonce, confirm: card.phrase, new_digest: digest });
    },
  };

  const pilot = new Pilot({ store: mandates, read, steps, policyOf: (m) => projectPolicy(m.project), now, emit, log, stopWork, ...(hold ? { hold } : {}), ...(redact ? { redact } : {}), ...(everyMs ? { everyMs } : {}) });

  const fail = (error) => {
    if (error instanceof HttpError) return error;
    const code = String(error?.code ?? "");
    return /^(?:MANDATE|AUTO|WO|PLAN|A26|RELEASE|KIT)_/.test(code) ? new HttpError(409, code) : error;
  };
  const view = (distro, project) => {
    const m = mandates.get(distro, project), policy = projectPolicy(project);
    const delegated = Object.entries(DELEGATIONS).map(([key, value]) => ({ key, by: policy[key] === value ? "ao" : "you" }));
    return { broken: mandates.broken, delegations: delegated, mode: planMode(distro, project), api: policy.auto_api, max_hours: MAX_HOURS,
      mandate: m && { id: m.id, goal: m.goal, status: m.status, waiting: m.waiting, budget_usd: m.budget_usd, spent_usd: spendOf(m.id), deadline: m.deadline,
        created_at: m.created_at, paths: m.paths, list: Boolean(m.wo_ids), delegated: m.delegated.filter((k) => policy[k] === DELEGATIONS[k]), log: m.log.slice(-60) } };
  };
  // Người dùng ký đúng danh sách chốt đang hiện trên hộp; cài đặt vừa đổi thì phải mở lại hộp.
  const signed = (policy, raw) => {
    const now = Object.keys(DELEGATIONS).filter((k) => policy[k] === DELEGATIONS[k]);
    if (!Array.isArray(raw) || [...raw].sort().join() !== [...now].sort().join()) throw new HttpError(409, "MANDATE_CHANGED");
    return now;
  };
  const hoursOf = (value) => {
    if (typeof value !== "number" || !(value >= 0.25 && value <= MAX_HOURS)) throw new HttpError(400, "MANDATE_BODY");
    return now().getTime() + Math.round(value * HOUR);
  };
  const acksOf = ({ distro, project }, raw) => Object.fromEntries(Object.entries(normalizeAcks(raw ?? {}, { ticketId: "giay-uy-quyen", distro, project }))
    .map(([id, a]) => [id, { auth_epoch: a.auth_epoch, workspace: a.workspace, checks: a.checks }]));

  const routes = [
    { method: "GET", path: "/api/mandate", handler: ({ query }) => { const { distro, project } = plProject(query); return view(distro, project); } },
    { method: "POST", path: "/api/mandate", handler: ({ body }) => {
      bodyKeys(body, ["distro", "project", "goal", "budget_usd", "hours", "wo_ids", "overage_acks", "confirm", "delegated"], "MANDATE_BODY");
      const { distro, project } = plProject(body);
      if (body.confirm !== project) throw new HttpError(409, "MANDATE_CONFIRM");
      if (typeof body.goal !== "string" || !body.goal.trim() || body.goal.length > 2000 || !cleanText(body.goal) || !validBudget(body.budget_usd)) throw new HttpError(400, "MANDATE_BODY");
      const deadline = hoursOf(body.hours), policy = projectPolicy(project), mode = planMode(distro, project);
      if (mode === "none") throw new HttpError(409, "MANDATE_NEED_PLAN");
      const delegated = signed(policy, body.delegated);
      let wo_ids = null, paths;
      try {
        if (mode === "list") {
          if (!Array.isArray(body.wo_ids) || !body.wo_ids.length || body.wo_ids.length > 500 || new Set(body.wo_ids).size !== body.wo_ids.length) throw new HttpError(400, "MANDATE_BODY");
          const list = body.wo_ids.map((id) => (typeof id === "string" ? wos.get(id) : null));
          if (list.some((w) => !w || w.project !== project || w.distro.toLowerCase() !== distro.toLowerCase() || LIST_DONE.includes(w.status))) throw new HttpError(409, "MANDATE_WOS");
          wo_ids = body.wo_ids;
          paths = derivePaths(list);
        } else {
          if (body.wo_ids !== undefined) throw new HttpError(400, "MANDATE_BODY");
          paths = planInfo(project, null).paths;
        }
        mandates.create({ id: "m-" + randomUUID(), distro, project, goal: body.goal.trim(), paths, budget_usd: body.budget_usd, deadline, wo_ids,
          delegated, acks: acksOf({ distro, project }, body.overage_acks) });
      } catch (error) { throw fail(error); }
      log({ level: "info", msg: `Owner ky giay uy quyen Tu chay het cho du an ${project}` });
      emit({ type: "mandate", project });
      void pilot.tick();
      return view(distro, project);
    } },
    { method: "POST", path: "/api/mandate/stop", handler: async ({ body }) => {
      bodyKeys(body, ["distro", "project"], "MANDATE_BODY");
      const { distro, project } = plProject(body);
      try { await pilot.stop(distro, project); } catch (error) { throw fail(error); }
      return view(distro, project);
    } },
    { method: "POST", path: "/api/mandate/resume", handler: ({ body }) => {
      bodyKeys(body, ["distro", "project", "hours", "budget_usd", "overage_acks", "confirm", "delegated"], "MANDATE_BODY");
      const { distro, project } = plProject(body);
      const m = mandates.get(distro, project);
      if (!m) throw new HttpError(404, "MANDATE_NONE");
      const patch = {};
      if (body.hours !== undefined) patch.deadline = hoursOf(body.hours);
      if ((patch.deadline ?? m.deadline) <= now().getTime()) throw new HttpError(409, "MANDATE_DEADLINE");
      if (body.budget_usd !== undefined) {
        if (!validBudget(body.budget_usd)) throw new HttpError(400, "MANDATE_BODY");
        if (body.budget_usd === null && m.budget_usd !== null && body.confirm !== project) throw new HttpError(409, "MANDATE_CONFIRM");
        patch.budget_usd = body.budget_usd;
      }
      // Không gửi danh sách chốt thì giữ đúng những chốt đã ký. Ký lại danh sách khác thì gõ tên dự án.
      if (body.delegated !== undefined) {
        if (body.confirm !== project) throw new HttpError(409, "MANDATE_CONFIRM");
        patch.delegated = signed(projectPolicy(project), body.delegated);
      }
      try {
        if (body.overage_acks !== undefined) patch.acks = { ...m.acks, ...acksOf({ distro, project }, body.overage_acks) };
        pilot.resume(distro, project, patch);
      } catch (error) { throw fail(error); }
      return view(distro, project);
    } },
  ];
  return { pilot, routes };
}
export { MandateStore, nextStep, TOKEN_HEADER };
