// WP-10: Seat Manager cho external_app (mở app gốc) và local_openai_compatible (chỉ kiểm tra kết nối, F-11).
// - Không đăng nhập thay Owner, không tự động hóa giao diện nhà cung cấp; chỉ khởi chạy chương trình chính thức Owner đã khai.
// - Luôn chạy Guard ngay trước khi mở; Guard chặn thì không làm gì.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { BILLING_ENV_VARS, MANAGED_SEAT_FILES, SEAT_MANIFEST, checkCodexExternal, isLoopbackUrl, manifestPath } from "./guard.mjs";

// File chỉ dẫn theo provider (D-12). P1 không cấp tool MCP: file MCP rỗng cho Claude Code.
export const INSTRUCTION_FILES = { anthropic: "CLAUDE.md", openai: "AGENTS.md", google: "GEMINI.md" };
export const HEALTH_TIMEOUT_MS = 3000;

const sha256 = (s) => createHash("sha256").update(s).digest("hex");

export function renderInstructions(template, profile) {
  return template.replace(/\{\{([a-z_]+)\}\}/g, (_, k) => { const v = profile[k]; return Array.isArray(v) ? v.join(", ") : String(v ?? ""); });
}

export function seatFiles(profile, template) {
  const files = {};
  const name = INSTRUCTION_FILES[profile.provider];
  if (name) files[name] = renderInstructions(template, profile);
  if (profile.provider === "anthropic") files[".mcp.json"] = JSON.stringify({ mcpServers: {} }, null, 2) + "\n";
  return files;
}

// R2-01: lstat không theo liên kết; true nếu là symlink/junction.
const isLink = (p) => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } };
const within = (child, parent) => { const rel = path.relative(parent.toLowerCase(), child.toLowerCase()); return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel); };

// R3-01: mọi ghi/xóa trong vùng ghế đi qua đây. Kiểm từng cấp thư mục từ seatsRoot tới thư mục cha của đích: không cấp nào
// là liên kết/junction, và đường dẫn thực của thư mục cha nằm trong vùng ghế. Ném lỗi có mã SEAT_* nếu vi phạm.
export function assertContained(seatsRoot, target) {
  if (isLink(seatsRoot)) throw new Error("SEAT_DIR_OUTSIDE: vung ghe la lien ket");
  const root = path.resolve(seatsRoot), abs = path.resolve(target);
  if (!within(abs, root)) throw new Error(`SEAT_DIR_OUTSIDE: ${abs} nam ngoai vung ghe`);
  let dir = path.dirname(abs);
  const chain = [];
  while (dir.toLowerCase() !== root.toLowerCase()) { chain.unshift(dir); dir = path.dirname(dir); }
  for (const d of chain) if (isLink(d)) throw new Error(`SEAT_LINK: ${path.relative(root, d)} la lien ket`);
  const realRoot = realpathSync(root);
  const parent = path.dirname(abs);
  if (existsSync(parent) && parent.toLowerCase() !== root.toLowerCase() && !within(realpathSync(parent), realRoot)) throw new Error("SEAT_DIR_OUTSIDE: thu muc cha nam ngoai vung ghe");
}
// Ghi độc quyền: gỡ tên cũ (không đi theo symlink/hard link), rồi tạo mới bằng cờ 'wx'.
function writeContained(seatsRoot, target, text) {
  assertContained(seatsRoot, target);
  let st = null;
  try { st = lstatSync(target); } catch { /* chưa có */ }
  if (st && st.isDirectory() && !st.isSymbolicLink()) throw new Error(`SEAT_FOREIGN_CONFIG: ${path.basename(target)} la thu muc`);
  if (st) unlinkSync(target);
  writeFileSync(target, text, { flag: "wx" });
}
function mkdirContained(seatsRoot, dir) {
  assertContained(seatsRoot, path.join(dir, "x"));
  if (isLink(dir)) throw new Error(`SEAT_LINK: ${path.basename(dir)} la lien ket`);
  mkdirSync(dir, { recursive: true });
  assertContained(seatsRoot, path.join(dir, "x"));
}
// Xóa một mục trong vùng ghế: liên kết thì chỉ gỡ liên kết; không đi theo.
function removeContained(seatsRoot, target, { recursive = false } = {}) {
  try { assertContained(seatsRoot, target); } catch (e) { if (/^SEAT_LINK/.test(e.message) || /^SEAT_DIR_OUTSIDE/.test(e.message)) return false; throw e; }
  let st; try { st = lstatSync(target); } catch { return true; }
  if (st.isSymbolicLink()) { try { unlinkSync(target); } catch { rmSync(target, { force: true }); } return true; }
  rmSync(target, { recursive, force: true });
  return true;
}

// Sinh thư mục ghế sạch + manifest SHA-256 (Guard V-03 đối chiếu manifest này).
// R2-01, R3-01: không bao giờ ghi xuyên qua liên kết, kể cả manifest và thư mục .manifests.
export function prepareSeatDir(seatsRoot, profile, template) {
  const dir = path.join(seatsRoot, profile.profile_id);
  mkdirContained(seatsRoot, dir);
  const files = seatFiles(profile, template);
  const manifest = { generated_by: "ai-orchestra", profile_id: profile.profile_id, files: {} };
  for (const [rel, text] of Object.entries(files)) {
    if (!MANAGED_SEAT_FILES.includes(rel) || rel.includes("/") || rel.includes("\\")) throw new Error(`seatFiles sinh ten ngoai danh sach: ${rel}`);
    writeContained(seatsRoot, path.join(dir, rel), text);
    manifest.files[rel] = sha256(text);
  }
  // G1-04: manifest ở ngoài thư mục ghế; xóa manifest kiểu cũ trong thư mục ghế nếu còn.
  removeContained(seatsRoot, path.join(dir, SEAT_MANIFEST));
  const mf = manifestPath(seatsRoot, profile.profile_id);
  mkdirContained(seatsRoot, path.dirname(mf));
  writeContained(seatsRoot, mf, JSON.stringify(manifest, null, 2) + "\n");
  return dir;
}

// G1-10, R3-01: dọn thư mục ghế và manifest khi xóa hồ sơ. Liên kết thì chỉ gỡ liên kết; cấp cha là liên kết thì không xóa gì bên trong.
export function removeSeatDir(seatsRoot, id) {
  removeContained(seatsRoot, path.join(seatsRoot, id), { recursive: true });
  removeContained(seatsRoot, manifestPath(seatsRoot, id));
}

// Môi trường cho ghế: bỏ biến billing (phòng hờ; Guard đã chặn nếu có) và biến nội bộ của app.
export function seatEnv(env) {
  const drop = new Set(BILLING_ENV_VARS);
  return Object.fromEntries(Object.entries(env).filter(([k]) => !drop.has(k.toUpperCase()) && !k.toUpperCase().startsWith("ORCHESTRA_")));
}

// D-13: chỉ chạy file .exe theo đường dẫn tuyệt đối, không qua shell.
export function checkCommand(command) {
  if (!command || !path.isAbsolute(command)) return "command phai la duong dan tuyet doi";
  if (path.extname(command).toLowerCase() !== ".exe") return "chi chay file .exe (khong .cmd/.bat/.ps1: can shell, de bi chen lenh)";
  if (!existsSync(command) || !statSync(command).isFile()) return "khong tim thay file chuong trinh";
  return null;
}

export async function healthCheck(endpoint, { timeoutMs = HEALTH_TIMEOUT_MS, fetchImpl = fetch } = {}) {
  if (!isLoopbackUrl(endpoint)) return { ok: false, message: "endpoint khong phai loopback" };
  const url = new URL(endpoint.replace(/\/+$/, "") + "/models");
  try {
    const res = await fetchImpl(url, { redirect: "manual", signal: AbortSignal.timeout(timeoutMs), headers: { accept: "application/json" } });
    if (res.status !== 200) return { ok: false, message: `endpoint tra ma ${res.status}` };
    const body = await res.json();
    const models = Array.isArray(body?.data) ? body.data.map((m) => String(m.id)).slice(0, 50) : [];
    return { ok: true, message: `Ket noi duoc, ${models.length} model`, models };
  } catch (e) {
    return { ok: false, message: e.name === "TimeoutError" ? `qua ${timeoutMs} ms khong tra loi` : "khong ket noi duoc endpoint" };
  }
}

export class SeatManager {
  constructor({ seatsRoot, seatdefsDir, guard, env = process.env, onEvent = () => {}, spawnImpl = spawn }) {
    Object.assign(this, { seatsRoot, guard, env, onEvent, spawnImpl });
    this.template = readFileSync(path.join(seatdefsDir, "seats", "a00.md"), "utf8");
  }

  prepare(profile) { return prepareSeatDir(this.seatsRoot, profile, this.template); }

  async open(profile) {
    if (profile.connection_type === "local_openai_compatible") {
      const g = this.guard(profile);
      if (!g.ok) return { ok: false, message: "Guard chan", reasons: g.reasons };
      const h = await healthCheck(profile.endpoint_url);
      if (h.ok && profile.model_id && !h.models.includes(profile.model_id)) h.warning = `Khong thay model ${profile.model_id} tren endpoint`;
      this.onEvent({ type: "health_check", profile_id: profile.profile_id, ok: h.ok });
      return { ...h, message: h.warning ? `${h.message}. ${h.warning}` : h.message };
    }
    if (profile.connection_type !== "external_app") return { ok: false, message: `Kieu ${profile.connection_type} chua mo duoc o P1` };
    // R2-01, G1-08: Guard chạy TRƯỚC khi ghi gì (kill switch, chính sách, chương trình, và nội dung thư mục ghế hiện có
    // nếu đã có: sửa trộm hay liên kết bị chặn chứ không bị che bởi bản sinh lại). Rồi app cấp lại thư mục ghế, Guard quét lần nữa.
    const pre = this.guard(profile);
    if (!pre.ok) return { ok: false, message: "Guard chan", reasons: pre.reasons };
    // WO-SEC-1 G3: chốt thứ hai, không phụ thuộc Guard được truyền vào.
    const external = checkCodexExternal(profile);
    if (external.length) return { ok: false, message: "Guard chan", reasons: external };
    let seatDir;
    try { seatDir = this.prepare(profile); } catch (e) {
      const code = /^SEAT_[A-Z_]+/.exec(e.message)?.[0] ?? "SEAT_PREPARE_FAILED";
      return { ok: false, message: "Guard chan", reasons: [{ code, message: e.message }] };
    }
    const g = this.guard(profile, { fresh: true }); // R3-03: hash lại chương trình ngay trước khi chạy, không dùng bộ đệm
    if (!g.ok) return { ok: false, message: "Guard chan", reasons: g.reasons };
    const bad = checkCommand(profile.command);
    if (bad) return { ok: false, message: bad };
    // Giữ windowsHide: false vì ghế external_app là cửa sổ app gốc Owner cần thấy; windowsHide: true sẽ ẩn cả cửa sổ app.
    const child = this.spawnImpl(profile.command, profile.args ?? [], { cwd: seatDir, env: seatEnv(this.env), detached: true, stdio: "ignore", shell: false, windowsHide: false });
    const pid = await new Promise((resolve) => { child.once("spawn", () => resolve(child.pid)); child.once("error", () => resolve(null)); });
    if (!pid) return { ok: false, message: "Khong khoi chay duoc chuong trinh" };
    child.unref();
    this.onEvent({ type: "seat_opened", profile_id: profile.profile_id, provider: profile.provider });
    return { ok: true, message: `Da mo ${profile.display_name}`, pid };
  }
}
