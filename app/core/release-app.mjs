// A29-4 (E4–E7, C15, C16). Nối phần đưa lên với app: cổng, đường API cho trang Phát hành, bước của giấy ủy quyền, đẩy mã.
import { isGateCode } from "./machine-gate.mjs";
import { randomBytes } from "node:crypto";
import { createWriteStream, existsSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { dpapiProtect, dpapiUnprotect } from "./api-keys.mjs";
import { projectPolicy } from "./policy-rules.mjs";
import { Releaser } from "./releaser.mjs";
import { sampleKitFiles } from "./release-sample.mjs";
import { BACKUP_ROOT, ReleaseShell } from "./release-shell.mjs";
import { buildKit, okTarget, PUSH_NAME, releaseKey, ReleaseStore, STEPS, TARGETS } from "./release-store.mjs";
import { HttpError } from "./server.mjs";

const SHA_RE = /^[0-9a-f]{40}$/;
const REASON_RE = /^(?:RELEASE|KIT|BACKUP|RESTORE|ROLLBACK|HEALTH|TARGET|MANDATE|WO)_[A-Z_]+$/;
const failed = (code) => Object.assign(new Error(code), { code });
const MAX_WALK = 5000;

// Đi ngược nhánh chính từ commit hiện tại tới bản đang chạy: mỗi lần ghép qua AO được nhảy qua trọn đoạn của nó, phần còn lại là
// mã vào nhánh chính ngoài AO. log: danh sách [commit, cha đầu tiên].
export function changesSince({ main, since, log, wos }) {
  const parent = new Map(log), found = [], outside = [];
  let cur = main;
  for (let i = 0; cur && cur !== since && i < MAX_WALK; i++) {
    const here = wos.filter((w) => w.status === "merged" && w.merged_head === cur);
    if (here.length) { found.push(...here); cur = here[0].merge_base_head; continue; }
    // Chưa có bản trước thì lịch sử cũ của dự án không phải là "ngoài AO".
    if (since) outside.push(cur);
    cur = parent.get(cur);
  }
  return { found, outside: outside.length };
}

export function createReleases({ dataDir, now, emit, log, run, spawnImpl, git, wos, projects, mandates, revoke, idle, hold, track, untrack, redact, onKeyOpen,
  bodyKeys, vendorOf, spendOf = () => null, downloads, protect = dpapiProtect, unprotect = dpapiUnprotect, shell: fakeShell }) {
  const store = new ReleaseStore({ dataDir, now, protect, unprotect, onOpen: () => onKeyOpen?.() });
  const tags = new Map();
  const shell = fakeShell ?? new ReleaseShell({ run, redact,
    track: (t) => { tags.set(t.tag, t.distro); track(t); }, untrack: (tag) => { tags.delete(tag); untrack(tag); } });
  const mandateOf = (row) => mandates?.list().find((m) => m.id === row.mandate) ?? null;
  const dir = (p) => "/home/seat/work/" + p.project;

  const mainOf = async (p) => {
    const r = await git(p.distro, ["rev-parse", "--verify", "refs/heads/main^{commit}"], { cwd: dir(p) });
    const sha = String(r.out ?? "").trim();
    if (r.code !== 0 || !SHA_RE.test(sha)) throw failed("RELEASE_COMMIT");
    return sha;
  };
  const merged = (p) => wos.list().filter((w) => w.project === p.project && w.distro.toLowerCase() === p.distro.toLowerCase() && w.status === "merged");
  const gate = async (p, { since }) => {
    const main = await mainOf(p);
    const known = since && (await git(p.distro, ["merge-base", "--is-ancestor", since, main], { cwd: dir(p) })).code === 0 ? since : null;
    const r = await git(p.distro, ["log", "--first-parent", "--format=%H %P", "-n", String(MAX_WALK), main, ...(known ? ["^" + known] : [])], { cwd: dir(p) });
    if (r.code !== 0) throw failed("RELEASE_COMMIT");
    const rows = String(r.out).trim().split("\n").filter(Boolean).map((l) => l.split(" ").slice(0, 2));
    const { found, outside } = changesSince({ main, since: known, log: rows, wos: merged(p) });
    // Bản đang chạy không còn nằm trong lịch sử của main: không chứng minh được phần khác nhau đã qua rà, coi như có mã ngoài AO.
    return { main, outside: since && !known ? Math.max(1, outside) : outside, first: !known, features: found.slice(0, 100).map((w) => String(w.title ?? w.wo_id).slice(0, 200)),
      review: [...new Set(found.map((w) => vendorOf(w) ?? "none"))], tests: { wos: found.length, reviewed: found.filter((w) => vendorOf(w)).length } };
  };
  const allowed = (row) => {
    const mode = projectPolicy(row.project)["deploy_" + row.target];
    if (row.kind !== "deploy") return null; // Quay lui và khôi phục luôn là người dùng bấm.
    if (mode === "off") return "RELEASE_OFF";
    if (!row.mandate) return null;
    const m = mandateOf(row);
    if (!m || m.status !== "active") return "MANDATE_STOPPED";
    if (now().getTime() >= m.deadline) return "MANDATE_DEADLINE";
    return mode === "auto" && m.delegated.includes("deploy_" + row.target) ? null : "RELEASE_NOT_DELEGATED";
  };
  const releaser = new Releaser({ store, shell, gate, allowed, now, emit, log, lock: hold, idle, spend: (row) => (row.mandate ? spendOf(row.mandate) : null),
    revoke: async (row) => { await revoke(row); } });

  const needStaging = (p) => Boolean(store.kit(p, "staging"));
  const safeKit = (p, target) => { try { return store.kit(p, target); } catch (error) { return { broken: error.code }; } };

  // --- Giấy ủy quyền: đích nào còn chưa có bản mới nhất ---
  const due = async (m, can) => {
    const list = TARGETS.filter((t) => can("deploy_" + t) && safeKit(m, t));
    if (!list.length) return null;
    const main = await mainOf(m);
    const target = list.find((t) => { const l = store.live(m, t); return !(l?.version === main && l.status === "live"); });
    return target ? { target, commit: main } : null;
  };
  const autoDeploy = async (m, target, commit = null) => {
    const p = { distro: m.distro, project: m.project };
    const last = store.live(p, target), g = await gate(p, { since: SHA_RE.test(last?.version ?? "") ? last.version : null });
    if (commit && g.main !== commit) return; // main vừa đổi: nhịp sau đọc lại rồi quyết theo mã mới.
    if (g.outside && projectPolicy(p.project).reviewer_rule !== "none") throw Object.assign(failed("RELEASE_OUTSIDE"), { ask: true });
    let row;
    try {
      row = await releaser.deploy(p, { target, by: "ao", mandate: m.id, rollbackUnproven: projectPolicy(p.project).rollback_unproven, needStaging: needStaging(p), expect: g.main });
    } catch (error) { throw error.code === "WO_BUSY" || isGateCode(error.code) ? error : Object.assign(error, { ask: true }); }
    await releaser.wait(p, target);
    const done = store.get(p, row.id);
    if (done?.status !== "live") throw Object.assign(failed(done?.reason && REASON_RE.test(done.reason) ? done.reason : "RELEASE_FAILED"), { ask: true });
  };

  // --- Đẩy mã (C16) ---
  const pushing = new Map(), again = new Set();
  const pushNote = (p, note) => { const c = store.config(p); if (c.push) store.setPush(p, { ...c.push, last: { at: now().toISOString(), ...note } }); emit({ type: "release", project: p.project }); };
  const pushOnce = async (p) => {
    const push = store.config(p).push;
    if (!push) throw failed("RELEASE_PUSH_CONFIG");
    const commit = await mainOf(p);
    try {
      if (push.ci === null || push.outside !== false && push.outside !== true) throw failed("RELEASE_PUSH_ASK");
      if (push.outside || push.ci.includes(push.branch)) throw failed("RELEASE_PUSH_DEPLOYS");
      const ci = await shell.readCi({ ...p, commit });
      if (ci.files.length && ci.digest !== push.ci_seen) throw Object.assign(failed("RELEASE_PUSH_CI"), { files: ci.files, digest: ci.digest });
      const { [PUSH_NAME]: given } = await store.secretsFor(p, "push", "push");
      if (!given) throw failed("RELEASE_PUSH_KEY");
      await shell.push({ ...p, commit, url: push.url, branch: push.branch, user: push.user, key: given });
      pushNote(p, { ok: true, commit });
      return { commit };
    } catch (error) {
      const code = error.code ?? "RELEASE_PUSH_FAILED";
      pushNote(p, { ok: false, commit, error: code, ...(error.files ? { files: error.files, digest: error.digest } : {}), ...(error.detail ? { detail: error.detail } : {}) });
      throw error;
    }
  };
  const push = (p) => {
    const key = releaseKey(p.distro, p.project);
    if (pushing.has(key)) { again.add(key); return pushing.get(key); }
    const job = pushOnce(p).finally(() => { pushing.delete(key); if (again.delete(key)) void push(p).catch(() => {}); });
    pushing.set(key, job);
    return job;
  };
  // Gọi sau khi nhánh chính vừa nhận mã. Không bao giờ làm hỏng lần ghép.
  const afterMerge = (distro, project) => {
    if (projectPolicy(project).push !== "after_merge") return;
    void push({ distro, project }).catch((error) => log({ level: "warn", msg: `Day ma ${project}: ${error.code ?? "loi"}` }));
  };

  // --- Xem ---
  const slim = (r) => ({ ...r, steps: r.steps.map(({ tail, facts, ...s }) => ({ ...s, has_log: Boolean(tail) })), waiting: releaser.waiting(r.id) });
  const view = (p) => {
    const policy = projectPolicy(p.project), { items, broken } = store.list(p), config = store.config(p);
    return { ...p, broken: broken.length, keep_backups: config.keep_backups, secrets: store.secretList(p),
      push: { mode: policy.push, busy: pushing.has(releaseKey(p.distro, p.project)), ...(config.push ?? { url: "", branch: "", user: "", ci: null, outside: null, last: null }) },
      steps: Object.keys(STEPS), sample: true,
      targets: TARGETS.map((target) => {
        const kit = safeKit(p, target), held = store.holding(p, target), live = store.live(p, target);
        return { target, mode: policy["deploy_" + target], active: releaser.active(p, target), live: live?.id ?? null, held: held?.row?.id ?? null,
          kit: kit && (kit.broken ? { broken: kit.broken } : { digest: kit.digest, commit: kit.commit, source: kit.source ?? "repo", data_change: kit.data_change, note: kit.note, steps: kit.steps, pinned_at: kit.pinned_at, files: kit.files.map((f) => f.path) }) };
      }),
      items: items.slice(0, 100).map(slim), more: Math.max(0, items.length - 100) };
  };

  // --- Đường API ---
  const http = (error) => {
    if (error instanceof HttpError) return error;
    const code = String(error?.code ?? "");
    if (!REASON_RE.test(code)) return error;
    const status = /_BODY$|^KIT_(?!CHANGED)|_SECRET$|_TARGET$|_CONFIG$/.test(code) ? 400 : 409;
    return Object.assign(new HttpError(status, code), error.missing ? { missing: error.missing } : {}, error.detail ? { detail: error.detail } : {});
  };
  const post = (name, keys, work) => ({ method: "POST", path: "/api/releases/" + name, handler: async ({ body }) => {
    bodyKeys(body, ["distro", "project", ...keys], "RELEASE_BODY");
    const p = projects(body);
    try { return (await work(p, body)) ?? view(p); } catch (error) { throw http(error); }
  } });
  const typed = (p, body) => { if (body.confirm !== p.project) throw failed("RELEASE_CONFIRM"); };
  const typedFor = (p, body) => { if (body.target === "production") typed(p, body); };
  const loadKit = async (p, { target, source }) => {
    okTarget(target);
    if (!["repo", "sample"].includes(source)) throw failed("RELEASE_BODY");
    const commit = await mainOf(p), files = source === "sample" ? sampleKitFiles() : await shell.readKit({ ...p, commit, target });
    return { files, kit: { ...buildKit({ target, commit, files }), source } };
  };
  const PUSH_KEYS = ["url", "branch", "user", "ci", "outside"];
  const pushBody = (b) => {
    let url;
    try { url = new URL(b.url); } catch { throw failed("RELEASE_PUSH_CONFIG"); }
    const ref = (s) => typeof s === "string" && /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(s) && !/\.\.|\/\/|\/$|\.lock$|\.$/.test(s);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || String(b.url).length > 300 || !ref(b.branch)
        || typeof b.user !== "string" || !/^[A-Za-z0-9._@-]{1,100}$/.test(b.user) || !Array.isArray(b.ci) || b.ci.length > 50 || !b.ci.every(ref) || typeof b.outside !== "boolean") throw failed("RELEASE_PUSH_CONFIG");
    return { url: url.href, branch: b.branch, user: b.user, ci: [...new Set(b.ci)], outside: b.outside };
  };

  const routes = [
    { method: "GET", path: "/api/releases", handler: ({ query }) => { const p = projects(query); try { return view(p); } catch (error) { throw http(error); } } },
    { method: "GET", path: "/api/releases/log", handler: ({ query }) => {
      const row = store.get(projects(query), query.id);
      if (!row) throw new HttpError(404, "RELEASE_NOT_FOUND");
      return { id: row.id, steps: row.steps.map(({ name, state, error, tail, facts }) => ({ name, state, error: error ?? null, facts: facts ?? null, tail: redact(tail ?? "") })) };
    } },
    post("kit/preview", ["target", "source"], async (p, b) => {
      const { files, kit } = await loadKit(p, b);
      return { target: kit.target, source: b.source, commit: kit.commit, digest: kit.digest, data_change: kit.data_change, note: kit.note, steps: kit.steps,
        files: files.map((f) => ({ path: f.path, text: f.data.includes(0) ? null : f.data.toString("utf8") })) };
    }),
    post("kit", ["target", "source", "digest", "confirm"], async (p, b) => {
      typed(p, b);
      if (releaser.active(p, okTarget(b.target))) throw failed("RELEASE_BUSY");
      const { kit } = await loadKit(p, b);
      if (releaser.active(p, b.target)) throw failed("RELEASE_BUSY");
      store.pinKit(p, kit, { digest: b.digest, by: "user" });
      log({ level: "info", msg: `Ghim goi trien khai ${b.target} cua ${p.project}: ${kit.digest.slice(0, 12)}` });
    }),
    post("kit/remove", ["target", "confirm"], (p, b) => {
      typed(p, b);
      if (releaser.active(p, okTarget(b.target))) throw failed("RELEASE_BUSY");
      store.removeKit(p, b.target);
    }),
    post("deploy", ["target", "confirm"], async (p, b) => {
      typedFor(p, b);
      if (projectPolicy(p.project)["deploy_" + okTarget(b.target)] === "off") throw failed("RELEASE_OFF");
      await releaser.deploy(p, { target: b.target, by: "user", rollbackUnproven: projectPolicy(p.project).rollback_unproven, needStaging: needStaging(p) });
    }),
    post("rollback", ["target", "id", "confirm"], async (p, b) => { typedFor(p, b); await releaser.rollback(p, { target: b.target, id: b.id, by: "user" }); }),
    post("restore", ["target", "id"], async (p, b) => { await releaser.restore(p, { target: b.target, id: b.id, by: "user" }); }),
    post("answer", ["id", "yes", "confirm"], (p, b) => {
      if (!store.get(p, b.id)) throw failed("RELEASE_NO_QUESTION");
      if (b.yes === true) typed(p, b);
      releaser.answer(b.id, b.yes === true);
    }),
    post("stop", ["target"], async (p, b) => { await releaser.stop(p, okTarget(b.target)); }),
    post("reconcile", ["target"], async (p, b) => { await releaser.reconcile(p, b.target); }),
    post("thaw", ["target"], async (p, b) => { await releaser.thaw(p, b.target); }),
    post("accept", ["target", "confirm"], (p, b) => { typed(p, b); releaser.accept(p, b.target, { by: "user" }); }),
    post("keep", ["keep_backups"], (p, b) => { store.setKeep(p, b.keep_backups); }),
    post("secret", ["target", "name", "steps", "value"], async (p, b) => { await store.setSecret(p, b); }),
    post("secret/remove", ["target", "name"], (p, b) => { store.removeSecret(p, b); }),
    post("push/config", PUSH_KEYS, (p, b) => {
      if (pushing.has(releaseKey(p.distro, p.project))) throw failed("RELEASE_PUSH_BUSY");
      const old = store.config(p).push, next = pushBody(b);
      // Đổi địa chỉ thì phải xem lại CI của kho đó.
      store.setPush(p, { ...next, ci_seen: old?.url === next.url && old?.branch === next.branch ? old.ci_seen ?? null : null, last: old?.last ?? null });
    }),
    // Người dùng xác nhận đã xem các tệp CI và chúng không đưa lên production.
    post("push/ci", ["digest"], (p, b) => {
      if (pushing.has(releaseKey(p.distro, p.project))) throw failed("RELEASE_PUSH_BUSY");
      const old = store.config(p).push;
      if (!old || typeof b.digest !== "string" || b.digest !== old.last?.digest) throw failed("RELEASE_PUSH_CI");
      store.setPush(p, { ...old, ci_seen: b.digest });
    }),
    post("push", [], async (p) => { if (projectPolicy(p.project).push === "off") throw failed("RELEASE_PUSH_OFF"); await push(p); }),
    post("export", ["id"], async (p, b) => {
      const row = store.get(p, b.id);
      if (!row?.backup || row.backup.dropped_at) throw failed("RELEASE_NO_BACKUP");
      const file = path.join(downloads, `sao-luu-${p.project}-${row.backup.id}.tar`), tmp = `${file}.${randomBytes(4).toString("hex")}.dang-chep`;
      if (existsSync(file)) return { file };
      const child = spawnImpl("wsl.exe", ["-d", p.distro, "-u", "root", "--cd", "/", "-e", "/usr/bin/env", "-i", "/usr/bin/tar", "-C", BACKUP_ROOT + "/" + row.key, "-cf", "-", "--", row.backup.id],
        { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
      try {
        const code = await new Promise((resolve, reject) => {
          const out = createWriteStream(tmp, { flags: "w" });
          let status = null;
          out.on("error", reject); child.on("error", reject);
          child.on("close", (c) => { status = c; if (out.writableFinished) resolve(c); });
          out.on("finish", () => { if (status !== null) resolve(status); });
          child.stdout.pipe(out);
        });
        if (code !== 0) throw failed("RELEASE_EXPORT");
        renameSync(tmp, file);
      } catch (error) { child.kill?.(); rmSync(tmp, { force: true }); throw failed("RELEASE_EXPORT"); }
      return { file };
    }),
  ];
  return { store, shell, releaser, routes, due, autoDeploy, afterMerge, push, view,
    busy: (distro) => releaser.busy(distro), liveTags: (distro) => [...tags].filter(([, d]) => d.toLowerCase() === distro.toLowerCase()).map(([t]) => t),
    redactionValues: () => store.redactionValues() };
}
