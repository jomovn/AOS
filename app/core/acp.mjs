// WP-17 (A10): Seat Manager kiểu acp. CLI chạy `<cli> acp` trong distro công ty qua cùng wrapper của ghế PTY ở chế độ ống
// (cột = 0: không PTY; vẫn cgroup, hạ quyền về user ghế, Landlock). App là client ACP (JSON-RPC 2.0, mỗi dòng một thông điệp).
// - Chỉ chat: client khai không có fs và terminal; mọi yêu cầu quyền của agent bị từ chối (outcome "cancelled").
// - Chế độ ghim: sau session/new app đặt chế độ trong hồ sơ (vd. "default" = hỏi trước khi sửa); người dùng không đổi được.
// - Không MCP: session/new gửi mcpServers rỗng.
// - Nội dung hội thoại chỉ giữ trong bộ nhớ (tối đa 500 sự kiện); không ghi vào log/ledger.
import { randomUUID } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import { cgroupCleanup, managedMount, newTag, normalizeAccount, stopWrapper, takeNetDeny } from "./pty.mjs";

export const ACP_PROTOCOL = 1;
const KEEP_EVENTS = 500;
const MAX_TEXT = 16384;
const RPC_TIMEOUT_MS = 60000;
const WORKDIR = "/home/seat/work";

// Nội dung hiển thị từ một session/update (chỉ chữ; bỏ qua các loại khác).
function eventOf(u) {
  const text = (c) => (c && c.type === "text" && typeof c.text === "string" ? c.text : "");
  switch (u?.sessionUpdate) {
    case "agent_message_chunk": return { kind: "agent", text: text(u.content) };
    case "agent_thought_chunk": return { kind: "thought", text: text(u.content) };
    case "tool_call": return { kind: "tool", text: `${u.title ?? u.kind ?? "tool"} (${u.status ?? "pending"})` };
    case "current_mode_update": return { kind: "status", text: `che do: ${u.currentModeId}` };
    default: return null;
  }
}

export class AcpManager {
  constructor({ run, onEvent = () => {}, onExit = () => {}, track = () => {}, untrack = () => {}, onNetDeny = () => {} } = {}) { this.onNetDeny = onNetDeny; this.sessions = new Map(); this.run = run; this.onEvent = onEvent; this.onExit = onExit; this.track = track; this.untrack = untrack; }

  // mode: chế độ ghim (id trong availableModes của agent). Agent không có chế độ đó thì dừng phiên (fail closed).
  async start({ profileId, distro, argv, spawner, mode, account = null, wsMode, wsSrc }) {
    const acct = normalizeAccount(account, distro);
    const tag = newTag();
    let cwd = WORKDIR, spawnExtra = {};
    if (acct?.isManaged) {
      if (wsMode === "rw") throw new Error("ACP_WS_MODE");
      const m = managedMount(tag, undefined, wsMode, wsSrc);
      cwd = m.dir; spawnExtra = { account: acct, wsMode: m.mode, ...(m.src !== "-" ? { wsSrc: m.src } : {}) };
    } else if (wsMode !== undefined || wsSrc !== undefined) throw new Error("ACP_WS_MODE");
    const acctKey = acct?.account_id ?? null;
    for (const s of this.sessions.values()) if (s.profileId === profileId && (s.accountId ?? null) === acctKey && this.active().includes(s)) throw new Error("ACP_RUNNING: ghe dang chay");
    const s = { id: randomUUID(), tag, cleanup: null, profileId, distro, status: "starting", events: [], seq: 0, pid: null, child: null, exit_code: null, acpSession: null, mode: null, stopReason: null,
      started_at: new Date().toISOString(), rpcId: 0, pending: new Map(), buf: "",
      ...(acct ? { accountId: acct.account_id ?? null, uid: acct.uid, linuxUser: acct.linux_user } : {}) };
    this.sessions.set(s.id, s);
    this.track({ tag: s.tag, distro, kind: "acp", profile_id: profileId });
    const child = spawner({ argv, workdir: cwd, cols: 0, rows: 0, tag: s.tag, ...spawnExtra });
    s.child = child;
    const dec = new StringDecoder("utf8");
    child.stdout.on("data", (d) => this.#read(s, dec.write(d)));
    let errBuf = "";
    let denyBuf = "";
    child.stderr.on("data", (d) => {
      const t = d.toString("utf8");
      // V1.2-B: ghi lại tên miền proxy của phiên đã chặn (stderr của wrapper), không đưa vào khung chat.
      denyBuf = (denyBuf + t).slice(-2000);
      for (const h of takeNetDeny(denyBuf).hosts) this.onNetDeny(s, h);
      denyBuf = denyBuf.slice(denyBuf.lastIndexOf("\n") + 1);
      if (s.pid != null) return; errBuf += t; const m = errBuf.match(/ORCH_PID=(\d+)\r?\n/); if (m) s.pid = Number(m[1]); errBuf = errBuf.slice(-200);
    });
    child.on("error", (e) => this.#event(s, { kind: "error", text: `Khong chay duoc: ${e.message}` }));
    child.on("close", async (code) => {
      s.exit_code = code;
      if (!["starting", "idle", "busy"].includes(s.status)) return; // dừng chủ động: stop() kiểm dọn
      s.status = "cleaning";
      this.#fail(s);
      await this.#settle(s, "exited"); // CLI tự thoát: chỉ "exited" khi đã xác nhận cgroup sạch
    });
    try {
      const init = await this.#call(s, "initialize", { protocolVersion: ACP_PROTOCOL, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
      if (init.protocolVersion !== ACP_PROTOCOL) throw new Error(`ACP_PROTOCOL: agent tra ${init.protocolVersion}`);
      const ns = await this.#call(s, "session/new", { cwd, mcpServers: [] });
      if (typeof ns.sessionId !== "string") throw new Error("ACP_SESSION: khong co sessionId");
      s.acpSession = ns.sessionId;
      if (mode) {
        if (!ns.modes?.availableModes?.some((m) => m.id === mode)) throw new Error(`ACP_MODE: agent khong co che do ${mode}`);
        if (ns.modes.currentModeId !== mode) await this.#call(s, "session/set_mode", { sessionId: s.acpSession, modeId: mode });
        s.mode = mode;
      } else s.mode = ns.modes?.currentModeId ?? null;
      s.status = "idle";
      this.#event(s, { kind: "status", text: `san sang (che do ${s.mode ?? "?"})` });
    } catch (e) {
      this.#event(s, { kind: "error", text: e.message });
      await this.stop(s.id);
      throw e;
    }
    return this.view(s.id);
  }

  #read(s, text) {
    s.buf += text;
    if (s.buf.length > 4 * 1024 * 1024) { s.buf = ""; this.#event(s, { kind: "error", text: "dong qua dai tu agent" }); return; }
    let i;
    while ((i = s.buf.indexOf("\n")) >= 0) {
      const line = s.buf.slice(0, i).trim(); s.buf = s.buf.slice(i + 1);
      if (!line) continue;
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m.method === undefined && m.id !== undefined) { const p = s.pending.get(m.id); if (p) { s.pending.delete(m.id); p(m); } continue; }
      if (m.method === "session/update") { const ev = eventOf(m.params?.update); if (ev && ev.text) this.#event(s, ev); continue; }
      if (m.id === undefined) continue;
      // Yêu cầu từ agent: chỉ chat, từ chối mọi quyền; không cấp fs, terminal.
      if (m.method === "session/request_permission") {
        this.#event(s, { kind: "denied", text: `Tu choi quyen: ${m.params?.toolCall?.title ?? "?"}` });
        this.#send(s, { jsonrpc: "2.0", id: m.id, result: { outcome: { outcome: "cancelled" } } });
      } else this.#send(s, { jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "Orchestra: khong ho tro" } });
    }
  }

  #send(s, msg) { try { s.child.stdin.write(JSON.stringify(msg) + "\n"); } catch { /* đã đóng */ } }

  #call(s, method, params, timeoutMs = RPC_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
      const id = ++s.rpcId;
      const to = timeoutMs ? setTimeout(() => { s.pending.delete(id); reject(new Error(`ACP_TIMEOUT: ${method}`)); }, timeoutMs) : null;
      s.pending.set(id, (m) => { if (to) clearTimeout(to); if (m.error) reject(new Error(`ACP_ERROR: ${method}: ${m.error.message ?? m.error.code}`)); else resolve(m.result ?? {}); });
      this.#send(s, { jsonrpc: "2.0", id, method, params });
    });
  }

  #event(s, ev) { s.seq += 1; const e = { seq: s.seq, ...ev }; s.events.push(e); if (s.events.length > KEEP_EVENTS) s.events.shift(); this.onEvent(s.id, e); }

  #fail(s) { for (const p of s.pending.values()) p({ error: { message: "agent da thoat" } }); s.pending.clear(); }
  // Kiểm dọn cgroup của đúng mã phiên. Chưa xác nhận sạch: "cleanup_pending", phiên giữ trong danh sách để Owner bấm Dừng lại.
  #settle(s, done) { s.settling = this.#settleNow(s, done); return s.settling; }
  async #settleNow(s, done) {
    s.cleanup = await cgroupCleanup(this.run, s.distro, s.tag);
    s.status = s.cleanup === "clean" ? done : "cleanup_pending";
    if (s.cleanup === "clean") this.untrack(s.tag);
    this.onExit(this.view(s.id));
  }
  // V16-GOP G19: distro đã được dừng thành công thì các phiên đang chờ dọn coi là đã dọn sạch.
  markCleaned(ids) {
    const idSet = new Set(ids);
    for (const s of this.sessions.values()) {
      if (!idSet.has(s.id) || s.status !== "cleanup_pending") continue;
      s.cleanup = "clean";
      s.status = "stopped";
      this.untrack(s.tag);
      this.onExit(this.view(s.id));
    }
  }

  // Gửi một lượt hỏi; trả ngay. Kết thúc lượt: sự kiện "done" kèm stopReason.
  prompt(id, text) {
    const s = this.sessions.get(id);
    if (!s || s.status !== "idle") throw new Error(s?.status === "busy" ? "ACP_BUSY: dang tra loi" : "ACP_NOT_READY");
    if (typeof text !== "string" || !text.trim() || text.length > MAX_TEXT) throw new Error("ACP_INPUT");
    s.status = "busy";
    this.#event(s, { kind: "user", text });
    this.#call(s, "session/prompt", { sessionId: s.acpSession, prompt: [{ type: "text", text }] }, 0)
      .then((r) => { s.stopReason = r.stopReason ?? null; this.#event(s, { kind: "done", text: s.stopReason ?? "" }); })
      .catch((e) => this.#event(s, { kind: "error", text: e.message }))
      .finally(() => { if (s.status === "busy") s.status = "idle"; });
    return { ok: true };
  }

  cancel(id) {
    const s = this.sessions.get(id);
    if (!s || s.status !== "busy") throw new Error("ACP_NOT_BUSY");
    this.#send(s, { jsonrpc: "2.0", method: "session/cancel", params: { sessionId: s.acpSession } });
    return { ok: true };
  }

  async stop(id) {
    const s = this.sessions.get(id);
    if (!s) throw new Error("ACP_NOT_FOUND");
    // V1.3 (B-G3R2-04, G3E-05): CLI vừa tự thoát và app đang kiểm dọn: chờ kết quả dọn rồi trả trạng thái cuối, không trả "cleaning".
    if (s.status === "cleaning" && s.settling) await s.settling.catch(() => {});
    if (s.status === "cleanup_pending") { await this.#settle(s, "stopped"); return this.view(id); }
    if (!["starting", "idle", "busy"].includes(s.status)) return this.view(id);
    s.status = "stopping";
    this.#fail(s);
    try { s.child.stdin.end(); } catch { /* */ }
    s.term = await stopWrapper(this.run, s.distro, s.pid, s.tag);
    const closed = () => s.child.exitCode !== null || s.child.signalCode !== null;
    const waitClose = (ms) => new Promise((r) => { if (closed()) return r(true); const to = setTimeout(() => r(false), ms); s.child.once("close", () => { clearTimeout(to); r(true); }); });
    if (!(await waitClose(3000))) { try { s.child.kill(); } catch { /* */ } await waitClose(2000); }
    s.exit_code = s.child.exitCode;
    await this.#settle(s, "stopped");
    return this.view(id);
  }

  view(id) {
    const s = this.sessions.get(id);
    if (!s) throw new Error("ACP_NOT_FOUND");
    return { kind: "acp", id: s.id, profile_id: s.profileId, distro: s.distro, status: s.status, cleanup: s.cleanup ?? null, mode: s.mode, stop_reason: s.stopReason, exit_code: s.exit_code, started_at: s.started_at,
      ...(s.linuxUser ? { account_id: s.accountId, uid: s.uid, linux_user: s.linuxUser } : {}) };
  }
  events(id, since = 0) { const s = this.sessions.get(id); if (!s) throw new Error("ACP_NOT_FOUND"); return { ...this.view(id), events: s.events.filter((e) => e.seq > since), seq: s.seq }; }
  active() { return [...this.sessions.values()].filter((s) => ["starting", "idle", "busy", "stopping", "cleaning", "cleanup_pending"].includes(s.status)); }
  async stopAll() { await Promise.all([...this.sessions.values()].filter((s) => ["starting", "idle", "busy"].includes(s.status)).map((s) => this.stop(s.id))); }
}
