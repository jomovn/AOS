// A29-4 (E5, E6). Trình tự đưa lên, tự quay lui, quay lui và khôi phục do người dùng bấm, đối soát sau sự cố.
// Nguyên tắc: ghi sổ trước khi mở bước; không rõ thì dừng và nói thật, không tự chạy lại, không tự quay lui.
import { HOLDING, newReleaseId, okTarget, releaseKey, STEPS } from "./release-store.mjs";

const SHA_RE = /^[0-9a-f]{40}$/;
const CONFIRM_MS = 15 * 60_000;
const fail = (code, extra = {}) => { throw Object.assign(new Error(code), { code, ...extra }); };
const isTime = (v) => typeof v === "string" && Number.isFinite(Date.parse(v));

// Kiểm dòng JSON cuối của từng bước. Trả lý do hỏng hoặc null.
export function badFacts(step, f) {
  if (!f) return "không có dòng kết quả";
  const tri = (v) => v === true || v === false || v === null;
  if (step === "version") return typeof f.version === "string" && f.version.length <= 200 && tri(f.frozen ?? null) ? null : "thiếu version";
  if (step === "backup") return isTime(f.data_time) ? null : "thiếu data_time";
  if (step === "restore-test") return typeof f.ok === "boolean" && [f.data_changed, f.code_rollback, f.data_rollback].every((v) => tri(v ?? null)) ? null : "thiếu ok";
  if (step === "health") return typeof f.ok === "boolean" && typeof f.version === "string" && tri(f.took_writes ?? null) ? null : "thiếu ok hoặc version";
  if (step === "deploy" || step === "rollback") return typeof f.version === "string" ? null : "thiếu version";
  if (step === "restore-data") return typeof f.version === "string" && isTime(f.data_time) ? null : "thiếu version hoặc data_time";
  return f.ok === true ? null : "bước không báo ok";
}

export class Releaser {
  #o;
  #live = new Map(); // key+target -> { row, abort, stopped, done }
  #asks = new Map(); // id -> { resolve } chờ người dùng xác nhận khoảng dữ liệu mất

  // shell: ReleaseShell; gate(p): { main, features, review, outside, tests }; allowed(row): null hoặc mã lỗi; lock(distro, fn, kind); idle(distro, kind).
  constructor({ store, shell, gate, allowed = () => null, lock = (_d, fn) => fn(), spend = () => null, revoke = async () => {}, idle = () => null, now = () => new Date(), emit = () => {}, log = () => {} }) {
    this.#o = { store, shell, gate, allowed, lock, spend, revoke, idle, now, emit, log };
  }
  #slot(p, target) { return releaseKey(p.distro, p.project) + "/" + target; }
  busy(distro) { return [...this.#live.values()].some(({ row }) => !distro || row.distro.toLowerCase() === distro.toLowerCase()); }
  distros() { return [...this.#live.values()].map(({ row }) => row.distro); }
  active(p, target) { return this.#live.has(this.#slot(p, target)); }
  waiting(id) { return this.#asks.has(id); }

  #open(p, target, row) {
    const slot = this.#slot(p, target), hold = this.#o.store.holding(p, target);
    if (this.#live.has(slot)) fail("RELEASE_BUSY");
    const work = this.#o.idle(p.distro, row.kind);
    if (work) fail(work);
    if (hold) fail(hold.broken ? "RELEASE_LEDGER_BROKEN" : "RELEASE_HELD");
    const run = { row, abort: new AbortController(), stopped: false, stopAsked: false };
    this.#live.set(slot, run);
    return run;
  }
  #save(run) {
    this.#o.store.save(run.row, run.row);
    this.#o.emit({ type: "release", project: run.row.project, id: run.row.id });
  }
  #end(run, status, reason = null) {
    Object.assign(run.row, { status, reason, ended_at: this.#o.now().toISOString(), spent_usd: this.#o.spend(run.row) });
    this.#save(run);
    this.#o.log({ level: ["live", "rolled_back", "restored", "replaced"].includes(status) ? "info" : "warn", msg: `Phat hanh ${run.row.id} ${run.row.target}: ${status}${reason ? " (" + reason + ")" : ""}` });
    return run.row;
  }

  // Kiểm quyền ngay trước mỗi bước, kể cả tự quay lui. free: bước không ghi dùng để đọc trạng thái sau khi đã Dừng.
  #permit(run, free) {
    if (free) return;
    if (run.stopped) fail("RELEASE_STOPPED");
    const why = this.#o.allowed(run.row);
    if (why) { run.stopped = true; fail(why); }
  }
  async #step(run, kit, name, { env = {}, backup = null, free = false } = {}) {
    const { store, shell, now } = this.#o, row = run.row, spec = STEPS[name];
    this.#permit(run, free);
    // Gói được đọc lại và kiểm mã băm trước mỗi bước; bản đang chạy là bản đã chép lúc mở lượt.
    if (store.kit(row, row.target)?.digest !== kit.digest) fail("KIT_CHANGED");
    const secrets = await store.secretsFor(row, row.target, name);
    this.#permit(run, free);
    const entry = { name, state: "running", started_at: now().toISOString(), ended_at: null, facts: null };
    row.steps.push(entry);
    this.#save(run);
    const res = await shell.step({ distro: row.distro, id: row.id, key: row.key, step: name, secrets, backup,
      env: { AO_TARGET: row.target, AO_PROJECT: row.project, AO_COMMIT: row.commit, AO_PREV_VERSION: row.prev_version ?? "", AO_RELEASE_ID: row.id,
        AO_MODE: row.kind, AO_DATA_CHANGE: kit.data_change ? "1" : "0", ...env },
      // Bước có ghi không bị cắt ngang khi Dừng; script tự xem AO_STOP_FILE để không mở thao tác ghi mới.
      timeoutMs: spec.minutes * 60_000, ...(spec.writes || free ? {} : { signal: run.abort.signal }) });
    const wrong = res.ok ? badFacts(name, res.facts) : null;
    Object.assign(entry, { ended_at: now().toISOString(), state: res.unknown ? "unknown" : res.ok && !wrong ? "done" : "failed",
      facts: res.facts && Object.fromEntries(Object.entries(res.facts).slice(0, 20).map(([k, v]) => [String(k).slice(0, 40), typeof v === "string" ? v.slice(0, 500) : typeof v === "object" ? null : v])),
      ...(entry.state !== "done" && { error: wrong ?? (res.unknown ? "không rõ bước đã chạy tới đâu" : `mã thoát ${res.code}`) }), tail: res.tail });
    this.#save(run);
    if (entry.state !== "done") fail("RELEASE_STEP", { step: name, unknown: res.unknown });
    return res.facts;
  }

  // Chỉ đọc: đích đang ở đâu. Không bao giờ ném lỗi.
  async #look(run, kit) {
    const out = { version: null, frozen: null, healthy: null };
    try { const v = await this.#step(run, kit, "version", { free: true }); out.version = v.version; out.frozen = v.frozen ?? null; } catch { /* để null: chưa rõ */ }
    try { const h = await this.#step(run, kit, "health", { free: true }); out.healthy = h.ok && (out.version === null || h.version === out.version); } catch { /* như trên */ }
    run.row.seen = { ...out, at: this.#o.now().toISOString() };
    return out;
  }
  async #freeze(run, kit) {
    run.row.froze = true; // Ghi trước: lệnh chặn ghi hỏng giữa chừng vẫn có thể đã chặn.
    await this.#step(run, kit, "freeze");
    await this.#mustFrozen(run, kit);
  }
  async #mustFrozen(run, kit) {
    if ((await this.#step(run, kit, "version")).frozen !== true) fail("RELEASE_NOT_FROZEN");
  }
  // Mở ghi lại rồi đọc lại để chắc. Trả true khi đích không còn chặn ghi.
  async #thaw(run, kit) {
    if (!run.row.froze) return true;
    try {
      await this.#step(run, kit, "unfreeze", { free: true });
      if ((await this.#step(run, kit, "version", { free: true })).frozen !== false) return false;
      run.row.froze = false;
      return true;
    } catch { return false; }
  }
  // Hỏng trước khi đụng bản đang chạy. Bước chặn ghi mà không rõ kết quả thì có thể còn đang chạy: không mở ghi chồng lên, để người dùng đối soát.
  async #bail(run, kit, error) {
    if (error?.unknown && error.step === "freeze") { await this.#look(run, kit); return this.#end(run, "stopped_unknown", error.code); }
    const open = await this.#thaw(run, kit);
    return this.#end(run, open ? "failed_safe" : "stopped", open ? error?.code ?? "RELEASE_FAILED" : "TARGET_FROZEN");
  }
  async #backup(run, kit) {
    const { shell, store } = this.#o, row = run.row, id = row.id;
    const facts = await this.#step(run, kit, "backup", { backup: id });
    const m = await shell.manifest({ distro: row.distro, key: row.key, backup: id });
    if (!m.solid) fail("BACKUP_EMPTY");
    row.backup = { id, files: m.files, bytes: m.bytes, digest: m.digest, data_time: facts.data_time, version: row.prev_version, tested_at: null };
    store.save(row, row);
    return row.backup;
  }
  async #same(run, b) {
    const m = await this.#o.shell.manifest({ distro: run.row.distro, key: run.row.key, backup: b.id });
    if (m.digest !== b.digest) fail("BACKUP_CHANGED");
  }
  // commit: mã dùng để lấy AO_SRC; version: phiên bản đích sẽ chạy khi lượt này đạt (bản cũ đưa lên ngoài AO không phải mã commit).
  #begin(p, { target, commit, version = commit, kind, by, mandate = null, of = null, kit, extra = {} }) {
    const { now } = this.#o;
    return { v: 1, id: newReleaseId(now()), key: releaseKey(p.distro, p.project), distro: p.distro, project: p.project, target, kind, of, commit, version,
      prev_version: null, by, mandate, kit_digest: kit.digest, started_at: now().toISOString(), ended_at: null, status: "running", reason: null,
      steps: [], backup: null, path: null, froze: false, seen: null, spent_usd: null, ...extra };
  }

  // Mở một lượt. Trả dòng sổ ngay khi đã ghi; phần còn lại chạy tiếp, `done` để chờ khi cần.
  #launch(p, target, row, kit, work) {
    const run = this.#open(p, target, row);
    try { this.#save(run); } catch (error) { this.#live.delete(this.#slot(p, target)); throw error; }
    run.done = this.#o.lock(p.distro, async () => {
      try {
        await this.#o.shell.prepare({ distro: p.distro, project: p.project, commit: row.commit, id: row.id, kit });
        run.ready = true;
        await work(run);
      } catch (error) {
        // Chưa mở bước ghi nào thì đích còn nguyên.
        const touched = row.steps.some((s) => STEPS[s.name].writes);
        if (row.status === "running") this.#end(run, touched ? "stopped_unknown" : "failed_safe", error?.code ?? "RELEASE_FAILED");
        else this.#o.log({ level: "error", msg: "Phat hanh: " + (error?.code ?? error?.message) });
      } finally {
        await this.#o.shell.clean({ distro: p.distro, id: row.id }).catch(() => {});
      }
    }, row.kind).catch((error) => {
      if (row.status === "running") { try { this.#end(run, "stopped_unknown", error?.code ?? "RELEASE_FAILED"); } catch { /* sổ không ghi được: mở app sẽ đối soát */ } }
    }).finally(() => { this.#asks.delete(row.id); this.#live.delete(this.#slot(p, target)); this.#o.emit({ type: "release", project: p.project, id: row.id }); });
    return row;
  }
  wait(p, target) { return this.#live.get(this.#slot(p, target))?.done ?? Promise.resolve(); }

  // --- Đưa lên (E5) ---
  async deploy(p, { target, by, mandate = null, rollbackUnproven = "wait", needStaging = false, expect = null }) {
    const { store, gate } = this.#o;
    okTarget(target);
    const kit = store.kit(p, target);
    if (!kit) fail("RELEASE_NO_KIT");
    const last = store.live(p, target);
    const g = await gate(p, { since: SHA_RE.test(last?.version ?? "") ? last.version : null });
    if (!SHA_RE.test(g?.main ?? "") || (expect && g.main !== expect)) fail("RELEASE_COMMIT");
    // Chờ cổng có thể lâu: lượt khác vừa xong thì mọi thứ tính theo bản cũ đều sai, làm lại từ đầu.
    if (store.live(p, target)?.id !== last?.id) fail("RELEASE_BUSY");
    if (last?.version === g.main && last.status === "live") fail("RELEASE_SAME");
    let staged = null;
    if (target === "production" && needStaging) {
      staged = store.list(p).items.find((r) => r.target === "staging" && r.kind === "deploy" && r.commit === g.main && ["live", "replaced"].includes(r.status)) ?? null;
      if (!staged) fail("RELEASE_NEED_STAGING");
    }
    const row = this.#begin(p, { target, commit: g.main, kind: "deploy", by, mandate, kit,
      extra: { features: g.features ?? [], review: g.review ?? [], outside: g.outside ?? 0, tests: g.tests ?? null, staged: staged?.id ?? null } });
    return this.#launch(p, target, row, kit, (run) => this.#deploy(p, run, kit, { rollbackUnproven, last }));
  }
  async #deploy(p, run, kit, { rollbackUnproven, last }) {
    const row = run.row;
    let test;
    try {
      row.prev_version = (await this.#step(run, kit, "version")).version;
      if (kit.data_change) await this.#freeze(run, kit);
      const b = await this.#backup(run, kit);
      test = await this.#step(run, kit, "restore-test", { backup: b.id });
      if (!test.ok) fail("RESTORE_TEST");
      // Bản sao vừa thử phải đúng là bản sao đang cất.
      await this.#same(run, b);
      b.tested_at = this.#o.now().toISOString();
      if (test.data_changed !== false && !kit.data_change) fail("RELEASE_DATA_CHANGE");
      row.path = test.code_rollback === true ? "code" : test.data_rollback === true && kit.steps.includes("restore-data") ? "data" : "none";
      // Lần đầu lên một đích trống thì chưa có bản trước để quay về.
      if (row.path !== "code" && row.prev_version !== "" && !(rollbackUnproven === "allow" && row.path === "data")) fail("ROLLBACK_UNPROVEN");
      if (kit.data_change) await this.#mustFrozen(run, kit);
      this.#permit(run, false);
    } catch (error) {
      return this.#bail(run, kit, error);
    }
    let health = null, why = null;
    try {
      const d = await this.#step(run, kit, "deploy", { backup: row.backup.id });
      if (d.version !== row.commit) fail("RELEASE_VERSION");
      health = await this.#step(run, kit, "health");
      if (!health.ok) fail("HEALTH_FAILED");
      if (health.version !== row.commit) fail("RELEASE_VERSION");
    } catch (error) { why = error; }
    if (!why) {
      if (!(await this.#thaw(run, kit))) return this.#end(run, "stopped", "TARGET_FROZEN");
      this.#replace(p, last);
      this.#end(run, "live");
      await this.#prune(p, row.target).catch((error) => this.#o.log({ level: "warn", msg: "Phat hanh: chua don duoc ban sao cu: " + (error?.code ?? error?.message) }));
      return;
    }
    if (why.unknown) { await this.#look(run, kit); return this.#end(run, "stopped_unknown", why.code); }
    // Chỉ tự quay lui khi mã cũ đã chạy được với dữ liệu mới và chắc chắn bản mới chưa nhận ghi thật.
    const quiet = kit.data_change ? row.froze : health?.took_writes === false;
    if (row.path !== "code" || row.prev_version === "" || !quiet || run.stopped) {
      await this.#look(run, kit);
      return this.#end(run, "stopped", why.code);
    }
    try {
      if (kit.data_change) await this.#mustFrozen(run, kit);
      await this.#back(run, kit, row.prev_version);
    } catch (error) {
      await this.#look(run, kit);
      await this.#o.revoke(row).catch(() => {});
      return this.#end(run, error?.unknown ? "stopped_unknown" : "stopped", "ROLLBACK_FAILED");
    }
    if (!(await this.#thaw(run, kit))) return this.#end(run, "stopped", "TARGET_FROZEN");
    // Bản cũ vẫn là bản đang chạy; lượt này chỉ là một lần thử không thành.
    row.back_to = last?.id ?? null;
    return this.#end(run, "rolled_back", why.code);
  }
  async #back(run, kit, version) {
    const r = await this.#step(run, kit, "rollback", { env: { AO_ROLLBACK_TO: version }, backup: run.row.backup?.id ?? null });
    if (r.version !== version) fail("RELEASE_VERSION");
    const h = await this.#step(run, kit, "health");
    if (!h.ok || h.version !== version) fail("HEALTH_FAILED");
  }
  #replace(p, last) {
    if (!last) return;
    this.#o.store.save(p, { ...last, status: "replaced" });
  }

  // --- Quay lui mã do người dùng bấm (E6) ---
  async rollback(p, { target, id, by }) {
    const { store } = this.#o, { kit, live } = this.#recover(p, target, id);
    if (!live.prev_version) fail("RELEASE_NO_PREVIOUS");
    const row = this.#begin(p, { target, commit: SHA_RE.test(live.prev_version) ? live.prev_version : live.commit, version: live.prev_version, kind: "rollback", by, of: live.id, kit, extra: { prev_version: live.version, features: [] } });
    return this.#launch(p, target, row, kit, async (run) => {
      try {
        const seen = await this.#step(run, kit, "version");
        if (seen.version !== live.version) fail("RELEASE_DRIFT"); // Có người đổi đích ngoài AO: bằng chứng cũ không còn dùng được.
        if (kit.steps.includes("freeze")) await this.#freeze(run, kit);
        const b = await this.#backup(run, kit);
        const t = await this.#step(run, kit, "restore-test", { backup: b.id, env: { AO_ROLLBACK_TO: live.prev_version } });
        if (!t.ok || t.code_rollback !== true) fail("ROLLBACK_UNPROVEN");
        await this.#same(run, b);
        b.tested_at = this.#o.now().toISOString();
        if (run.row.froze) await this.#mustFrozen(run, kit);
        this.#permit(run, false);
      } catch (error) {
        return this.#bail(run, kit, error);
      }
      try { await this.#back(run, kit, live.prev_version); } catch (error) {
        await this.#look(run, kit);
        await this.#o.revoke(row).catch(() => {});
        return this.#end(run, error?.unknown ? "stopped_unknown" : "stopped", "ROLLBACK_FAILED");
      }
      if (!(await this.#thaw(run, kit))) return this.#end(run, "stopped", "TARGET_FROZEN");
      store.save(p, { ...store.get(p, live.id), status: "rolled_back" });
      return this.#end(run, "live");
    });
  }

  // --- Khôi phục cả dữ liệu: luôn người dùng bấm, xác nhận khoảng mất theo mốc chốt (E6) ---
  async restore(p, { target, id, by }) {
    const { store } = this.#o, { kit, live } = this.#recover(p, target, id);
    const b = live.backup;
    if (!kit.steps.includes("restore-data") || !kit.steps.includes("freeze")) fail("RESTORE_UNSUPPORTED");
    if (!b?.tested_at || b.dropped_at || !b.version) fail("RELEASE_NO_BACKUP");
    const row = this.#begin(p, { target, commit: SHA_RE.test(b.version) ? b.version : live.commit, version: b.version, kind: "restore", by, of: live.id, kit, extra: { prev_version: live.version, features: [], restore: { backup: b.id, data_time: b.data_time } } });
    return this.#launch(p, target, row, kit, async (run) => {
      try {
        if ((await this.#step(run, kit, "version")).version !== live.version) fail("RELEASE_DRIFT");
        await this.#same(run, b);
        // Thử đúng đường khôi phục này, bằng gói đang ghim, trên bản sao cũ ở chỗ cách ly.
        const t = await this.#step(run, kit, "restore-test", { backup: b.id, env: { AO_ROLLBACK_TO: b.version } });
        if (!t.ok || t.data_rollback !== true) fail("ROLLBACK_UNPROVEN");
        await this.#freeze(run, kit);
        // Dữ liệu sắp bị ghi đè cũng phải có bản sao đã thử, để còn đường quay lại nếu khôi phục hỏng.
        const now = await this.#backup(run, kit);
        const n = await this.#step(run, kit, "restore-test", { backup: now.id, env: { AO_ROLLBACK_TO: live.version } });
        if (!n.ok || n.data_rollback !== true) fail("RESTORE_TEST");
        await this.#same(run, now);
        now.tested_at = this.#o.now().toISOString();
        const cut = now.data_time;
        row.lose = { from: b.data_time, to: cut, expires_at: new Date(this.#o.now().getTime() + CONFIRM_MS).toISOString() };
        this.#save(run);
        const yes = await this.#ask(run);
        if (!yes) fail("RESTORE_CANCELLED");
        // Sát lúc ghi đè: đích vẫn chặn ghi, vẫn đúng phiên bản, bản sao cũ còn nguyên.
        const v = await this.#step(run, kit, "version");
        if (v.frozen !== true || v.version !== row.prev_version) fail("RELEASE_NOT_FROZEN");
        await this.#same(run, b);
        this.#permit(run, false);
      } catch (error) {
        return this.#bail(run, kit, error);
      }
      try {
        const r = await this.#step(run, kit, "restore-data", { backup: b.id, env: { AO_ROLLBACK_TO: b.version } });
        if (r.version !== b.version || Date.parse(r.data_time) !== Date.parse(b.data_time)) fail("RELEASE_VERSION");
        const h = await this.#step(run, kit, "health");
        if (!h.ok || h.version !== b.version) fail("HEALTH_FAILED");
      } catch (error) {
        await this.#look(run, kit);
        await this.#o.revoke(row).catch(() => {});
        return this.#end(run, error?.unknown ? "stopped_unknown" : "stopped", "RESTORE_FAILED");
      }
      if (!(await this.#thaw(run, kit))) return this.#end(run, "stopped", "TARGET_FROZEN");
      store.save(p, { ...store.get(p, live.id), status: "rolled_back" });
      return this.#end(run, "restored");
    });
  }
  #ask(run) {
    const id = run.row.id;
    return new Promise((resolve) => {
      const timer = setTimeout(() => answer(false), Math.max(0, Date.parse(run.row.lose.expires_at) - this.#o.now().getTime()));
      const answer = (yes) => { clearTimeout(timer); this.#asks.delete(id); resolve(yes); };
      this.#asks.set(id, answer);
      if (run.stopped) answer(false);
      run.abort.signal.addEventListener("abort", () => answer(false), { once: true });
      this.#o.emit({ type: "release", project: run.row.project, id });
    });
  }
  answer(id, yes) {
    const f = this.#asks.get(id);
    if (!f) fail("RELEASE_NO_QUESTION");
    f(yes === true);
  }
  // Nút phục hồi chỉ dành cho bản đang chạy, hoặc bản đang kẹt sau khi đã đối soát.
  #recover(p, target, id) {
    const { store } = this.#o, kit = store.kit(p, okTarget(target)), row = store.get(p, id);
    if (!kit) fail("RELEASE_NO_KIT");
    if (!row || row.target !== target || row.id !== store.live(p, target)?.id) fail("RELEASE_NOT_LIVE");
    return { kit, live: row };
  }

  // --- Dừng: thu hồi ngay; bước không ghi bị cắt, bước có ghi chạy nốt tới điểm an toàn ---
  async stop(p, target) {
    const run = this.#live.get(this.#slot(p, target));
    if (!run) fail("RELEASE_NOT_RUNNING");
    run.stopped = true;
    run.abort.abort(new Error("RELEASE_STOPPED"));
    if (run.ready) await this.#o.shell.askStop({ distro: p.distro, id: run.row.id }).catch(() => {});
    return run.row;
  }

  // --- Mở lại app: chỉ đọc trạng thái, không ghi gì lên đích (E5) ---
  boot() {
    for (const row of this.#o.store.running()) {
      const wrote = row.steps.some((s) => STEPS[s.name]?.writes);
      for (const s of row.steps) if (s.state === "running") { s.state = "unknown"; s.ended_at = this.#o.now().toISOString(); s.error = "AO bị tắt giữa chừng"; }
      this.#o.store.save(row, { ...row, status: wrote ? "stopped_unknown" : "failed_safe", reason: "APP_RESTARTED", ended_at: this.#o.now().toISOString() });
    }
  }

  // Lối ra cho đích bị khóa: đọc trạng thái thật, rồi người dùng chọn.
  async reconcile(p, target) {
    const { store } = this.#o, kit = store.kit(p, okTarget(target)), hold = store.holding(p, target);
    if (this.active(p, target)) fail("RELEASE_BUSY");
    if (!hold) fail("RELEASE_NOT_HELD");
    if (hold.broken) return { broken: hold.broken.length };
    if (!kit) fail("RELEASE_NO_KIT");
    return this.#aside(p, target, hold.row, kit, async (run) => { await this.#look(run, kit); this.#save(run); return run.row.seen; });
  }
  async thaw(p, target) {
    const { store } = this.#o, kit = store.kit(p, okTarget(target)), hold = store.holding(p, target);
    if (this.active(p, target)) fail("RELEASE_BUSY");
    if (!hold?.row || !kit?.steps.includes("unfreeze")) fail("RELEASE_NOT_HELD");
    return this.#aside(p, target, hold.row, kit, async (run) => {
      run.row.froze = true;
      const open = await this.#thaw(run, kit);
      await this.#look(run, kit);
      this.#save(run);
      if (!open) fail("TARGET_FROZEN");
      return run.row.seen;
    });
  }
  // "Nhận hiện trạng này": người dùng nói đích đang ổn, AO mở khóa và ghi đúng phiên bản vừa đọc được.
  accept(p, target, { by }) {
    const { store, now } = this.#o, hold = store.holding(p, okTarget(target));
    if (this.active(p, target)) fail("RELEASE_BUSY");
    if (!hold) fail("RELEASE_NOT_HELD");
    if (hold.broken) { store.setAsideBroken(p); return { broken: hold.broken.length }; }
    const row = hold.row, seen = row.seen;
    if (!seen || now().getTime() - Date.parse(seen.at) > CONFIRM_MS) fail("RELEASE_LOOK_FIRST");
    const last = store.list(p).items.find((r) => r.target === target && r.id !== row.id && ["live", "restored", "accepted"].includes(r.status));
    // Không đọc được phiên bản thì vẫn có lối ra: ghi "chưa rõ" và giữ bản sao lưu của lượt này.
    if (last && seen.version !== null && last.version !== seen.version) store.save(p, { ...last, status: "replaced" });
    const same = last && last.version === seen.version;
    // Quay về đúng bản cũ thì bản cũ vẫn là bản đang chạy; lượt này chỉ còn là lịch sử.
    return store.save(p, { ...row, status: same ? "failed_safe" : "accepted", version: seen.version ?? row.version, version_known: seen.version !== null, froze: seen.frozen === true,
      accepted_by: by, accepted_at: now().toISOString() });
  }
  async #aside(p, target, row, kit, work) {
    const run = { row, abort: new AbortController(), stopped: true, ready: true }, slot = this.#slot(p, target);
    this.#live.set(slot, run);
    try {
      return await this.#o.lock(p.distro, async () => {
        await this.#o.shell.prepare({ distro: p.distro, project: p.project, commit: row.commit, id: row.id, kit });
        try { return await work(run); } finally { await this.#o.shell.clean({ distro: p.distro, id: row.id }).catch(() => {}); }
      }, "aside");
    } finally { this.#live.delete(slot); }
  }

  // Dọn bản sao cũ. Không bao giờ dọn bản đạt gần nhất, bản của lượt đang giữ đích, bản mà nút khôi phục còn cần, bản chưa thử xong.
  async #prune(p, target) {
    const { store, shell } = this.#o, key = releaseKey(p.distro, p.project), keep = store.config(p).keep_backups;
    const rows = store.list(p).items.filter((r) => r.target === target && r.backup && !r.backup.dropped_at);
    const pinned = new Set([rows.find((r) => r.backup.tested_at)?.id, store.live(p, target)?.id, ...rows.filter((r) => HOLDING.includes(r.status) || !r.backup.tested_at).map((r) => r.id)]);
    for (const r of rows.slice(keep).filter((x) => !pinned.has(x.id))) {
      await shell.drop({ distro: p.distro, key, backup: r.backup.id });
      store.save(p, { ...r, backup: { ...r.backup, dropped_at: this.#o.now().toISOString() } });
    }
  }
  async close() {
    for (const run of this.#live.values()) { run.stopped = true; run.abort.abort(new Error("RELEASE_STOPPED")); }
    await Promise.allSettled([...this.#live.values()].map((r) => r.done));
  }
}
