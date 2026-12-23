// WP-07: lõi app cục bộ (ADR QĐ-09, V-01).
// - Chỉ bind 127.0.0.1.
// - Token phiên sinh mới mỗi lần chạy; UI nhận token qua fragment URL (#token=…), không bao giờ gửi qua HTML.
// - Mọi yêu cầu: kiểm Host (chống DNS rebinding). Yêu cầu /api và WebSocket: kiểm token và Origin.
// - Không có CORS: không bao giờ trả Access-Control-Allow-*; OPTIONS bị từ chối.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { VERSION } from "./version.mjs";

export const TOKEN_HEADER = "x-orchestra-token";
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_BODY = 1024 * 1024;
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml" };
const csp = (styleNonce) => `default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self'${styleNonce ? ` 'nonce-${styleNonce}'` : ""}; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`;
const SECURITY_HEADERS = {
  "content-security-policy": csp(),
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
  "cross-origin-resource-policy": "same-origin",
  "cross-origin-opener-policy": "same-origin",
};

export class HttpError extends Error {
  constructor(status, message, extra = null) { super(message); this.status = status; if (extra) this.extra = extra; }
}

const safeEqual = (a, b) => {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

function send(res, status, body, headers = {}) {
  const isJson = typeof body !== "string" && !Buffer.isBuffer(body);
  const payload = isJson ? JSON.stringify(body) : body;
  res.writeHead(status, { ...SECURITY_HEADERS, "content-type": isJson ? "application/json; charset=utf-8" : "text/plain; charset=utf-8", ...headers });
  res.end(payload);
}

async function readJson(req, max = MAX_BODY) {
  const type = (req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  if (type !== "application/json") throw new HttpError(415, "Chi nhan application/json");
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > max) throw new HttpError(413, "Noi dung qua lon"); chunks.push(c); }
  if (!size) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw new HttpError(400, "JSON khong hop le"); }
}

// Khung WebSocket văn bản server -> client (không mask), đủ cho kênh sự kiện của app.
export function wsTextFrame(text) {
  const data = Buffer.from(text, "utf8"); const n = data.length;
  const head = n < 126 ? Buffer.from([0x81, n]) : n < 65536 ? Buffer.from([0x81, 126, n >> 8, n & 255]) : (() => { const h = Buffer.alloc(10); h[0] = 0x81; h[1] = 127; h.writeBigUInt64BE(BigInt(n), 2); return h; })();
  return Buffer.concat([head, data]);
}

/**
 * Tạo server. routes: mảng { method, path, handler(ctx) } với path tĩnh hoặc có ":param".
 * handler nhận { req, body, params, query } và trả về object JSON (hoặc ném HttpError).
 */
export function createAppServer({ uiDir, routes = [], onLog = () => {}, quitKey = null, trayKey = null, onQuit = null, onFocus = null, isQuitting = () => false, instance = "production" } = {}) {
  const safeInstance = instance === "staging" ? "staging" : "production";
  const token = randomBytes(32).toString("base64url");
  const sockets = new Set();
  let origin = null, hosts = null;
  let quitAccepted = false;
  // G3E-04: mã mở trang dùng một lần, hết hạn sau 120 giây. Trình duyệt được mở với #launch=<mã> thay vì #token=<token>,
  // nên dòng lệnh rundll32 (tiến trình khác thấy được) không chứa token phiên.
  const launches = new Map();
  const LAUNCH_TTL_MS = 120000;
  function issueLaunchCode(ttlMs = LAUNCH_TTL_MS) {
    const nowMs = Date.now();
    for (const [k, exp] of launches) if (exp < nowMs) launches.delete(k);
    const c = randomBytes(24).toString("base64url");
    launches.set(c, nowMs + Math.min(ttlMs, 600000));
    return c;
  }

  const compiled = routes.map((r) => ({ ...r, re: new RegExp(`^${r.path.replace(/:[a-z_]+/g, "([^/]+)")}$`), keys: [...r.path.matchAll(/:([a-z_]+)/g)].map((m) => m[1]) }));

  function checkHost(req) {
    if (!hosts.has((req.headers.host ?? "").toLowerCase())) throw new HttpError(421, "Host khong hop le");
  }
  function checkOrigin(req, required) {
    const o = req.headers.origin;
    if (o === undefined) { if (required) throw new HttpError(403, "Thieu Origin"); }
    else if (o !== origin) throw new HttpError(403, "Origin khong hop le");
    const site = req.headers["sec-fetch-site"];
    if (site !== undefined && site !== "same-origin" && site !== "none") throw new HttpError(403, "Yeu cau cheo trang");
  }
  function checkToken(value) {
    if (!safeEqual(value, token)) throw new HttpError(401, "Thieu hoac sai token phien");
  }

  async function handle(req, res) {
    let url = { pathname: "?" };
    try {
      // R2-07: URL hỏng trả 400, không làm sập tiến trình.
      try { url = new URL(req.url, "http://127.0.0.1"); } catch { throw new HttpError(400, "URL khong hop le"); }
      checkHost(req);
      if (req.method === "OPTIONS") throw new HttpError(403, "Khong ho tro CORS");
      if (url.pathname === "/local/launch") {
        if (req.method !== "POST") throw new HttpError(404, "Khong co API nay");
        checkOrigin(req, true);
        const body = await readJson(req);
        const code = typeof body?.code === "string" ? body.code : "";
        const exp = launches.get(code);
        launches.delete(code);
        if (!exp || exp < Date.now()) throw new HttpError(401, "Ma mo trang het han hoac da dung");
        return send(res, 200, { token });
      }
      // Thoát từ bản mới, bộ cài (quitKey trong instance.json) hoặc khay hệ thống (trayKey qua stdin): chỉ POST, không Origin.
      if (url.pathname === "/local/quit") {
        if (req.method !== "POST" || (!quitKey && !trayKey) || !onQuit) throw new HttpError(404, "Khong co API nay");
        if (req.headers.origin !== undefined) throw new HttpError(403, "Khong nhan tu trinh duyet");
        const hdr = req.headers["x-orchestra-quit"];
        const matchQuit = quitKey ? safeEqual(hdr, quitKey) : false;
        const matchTray = trayKey ? safeEqual(hdr, trayKey) : false;
        if (!(matchQuit || matchTray)) throw new HttpError(401, "Sai khoa thoat");
        quitAccepted = true;
        send(res, 200, { ok: true, quitting: true });
        setImmediate(() => onQuit("local"));
        return;
      }
      // V1.14 + V1.15.1: bản mở thứ hai gọi /local/focus để bản đang chạy tự mở lại trang mà không thoát.
      // Chỉ POST, không từ trình duyệt, đúng quitKey trong instance.json; TUYỆT ĐỐI không trả link hay mã mở trang.
      if (url.pathname === "/local/focus") {
        if (req.method !== "POST" || !quitKey || !onFocus) throw new HttpError(404, "Khong co API nay");
        if (req.headers.origin !== undefined || req.headers["sec-fetch-site"] !== undefined) throw new HttpError(403, "Khong nhan tu trinh duyet");
        if (!safeEqual(req.headers["x-orchestra-quit"], quitKey)) throw new HttpError(401, "Sai khoa thoat");
        if (quitAccepted || (typeof isQuitting === "function" && isQuitting())) throw new HttpError(409, "Ung dung dang thoat");
        const launchUrl = `${origin}/#launch=${issueLaunchCode(600000)}`;
        let opened = false;
        try {
          const out = onFocus(launchUrl);
          if (out && typeof out.then === "function") {
            out.catch((err) => onLog({ level: "warn", msg: `Loi mo lai trang (/local/focus): ${err?.message ?? err}` }));
          }
          opened = out === true;
        } catch (err) {
          onLog({ level: "warn", msg: `Loi mo lai trang (/local/focus): ${err?.message ?? err}` });
          opened = false;
        }
        return send(res, 200, { ok: true, focused: true, opened });
      }
      // A14-g/A14-h: khay hệ thống xin link mở trang dùng một lần; chỉ POST, không từ trình duyệt.
      // Chỉ chấp nhận trayKey (nhận qua stdin, không ghi ra instance.json); không có trayKey thì 404.
      if (url.pathname === "/api/app/open-link") {
        if (req.method !== "POST" || !trayKey) throw new HttpError(404, "Khong co API nay");
        if (req.headers.origin !== undefined || req.headers["sec-fetch-site"] !== undefined) throw new HttpError(403, "Khong nhan tu trinh duyet");
        if (!safeEqual(req.headers["x-orchestra-quit"], trayKey)) throw new HttpError(401, "Sai khoa thoat");
        return send(res, 200, { url: `${origin}/#launch=${issueLaunchCode(600000)}` });
      }
      if (url.pathname.startsWith("/api/")) {
        // Ghi trạng thái phải có Origin; GET chấp nhận thiếu Origin (ví dụ công cụ cục bộ) nhưng vẫn cần token.
        checkOrigin(req, req.method !== "GET");
        checkToken(req.headers[TOKEN_HEADER]);
        const route = compiled.find((r) => r.method === req.method && r.re.test(url.pathname));
        if (!route) throw new HttpError(404, "Khong co API nay");
        const m = url.pathname.match(route.re);
        const params = Object.fromEntries(route.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
        // V1.2-A: route có thể nới trần thân (maxBody), ví dụ route đưa file vào ghế; mặc định 1 MiB.
        const body = req.method === "GET" || req.method === "DELETE" ? {} : await readJson(req, route.maxBody ?? MAX_BODY);
        const out = await route.handler({ req, body, params, query: Object.fromEntries(url.searchParams) });
        return send(res, 200, out ?? { ok: true });
      }
      if (req.method !== "GET") throw new HttpError(405, "Chi GET cho tep tinh");
      checkOrigin(req, false);
      return await serveStatic(res, url.pathname);
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) onLog({ level: "error", msg: `Loi xu ly ${req.method} ${url.pathname}: ${e.message}` });
      else onLog({ level: "warn", msg: `Tu choi ${req.method} ${url.pathname}: ${status} ${e.message}` });
      return send(res, status, {
        ok: false, error: status === 500 ? "Loi noi bo" : e.message,
        ...(e.errors ? { errors: e.errors } : {}),
        ...(e.extra ?? {}),
      });
    }
  }

  async function serveStatic(res, pathname) {
    if (!uiDir) throw new HttpError(404, "Khong co giao dien");
    const rel = pathname === "/" ? "index.html" : decodeURIComponent(pathname.slice(1));
    const file = path.resolve(uiDir, rel);
    if (!file.startsWith(path.resolve(uiDir) + path.sep)) throw new HttpError(403, "Duong dan khong hop le");
    let data;
    try { data = await readFile(file); } catch { throw new HttpError(404, "Khong tim thay"); }
    // WP-18: terminal xterm.js tạo thẻ <style> bằng script. Trang index.html nhận một nonce mới mỗi lần tải, chỉ cho
    // thẻ <style> mang đúng nonce (app.js gắn vào thẻ do script tạo). style-src không mở 'unsafe-inline'.
    if (path.basename(file) === "index.html") {
      const nonce = randomBytes(16).toString("base64url");
      const stagingMeta = safeInstance === "staging" ? `\n<meta name="orch-instance" content="staging">` : "";
      const html = data.toString("utf8").replace(
        "<head>",
        `<head>\n<meta name="orch-style-nonce" content="${nonce}">${stagingMeta}`,
      );
      return send(res, 200, html, { "content-type": MIME[".html"], "content-security-policy": csp(nonce) });
    }
    send(res, 200, data, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream" });
  }

  const server = createServer({ shouldUpgradeCallback: () => true }, handle);

  // WebSocket: token đi trong Sec-WebSocket-Protocol "orchestra.<token>" (trình duyệt không cho đặt header tùy ý).
  server.on("upgrade", (req, socket) => {
    const reject = (status, msg) => { onLog({ level: "warn", msg: `Tu choi WebSocket: ${status} ${msg}` }); socket.end(`HTTP/1.1 ${status} ${msg}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); };
    try {
      checkHost(req);
      const url = new URL(req.url, "http://127.0.0.1");
      if (url.pathname !== "/ws") throw new HttpError(404, "Not Found");
      if ((req.headers.upgrade ?? "").toLowerCase() !== "websocket") throw new HttpError(400, "Bad Request");
      checkOrigin(req, true);
      const protos = (req.headers["sec-websocket-protocol"] ?? "").split(",").map((s) => s.trim());
      const proto = protos.find((p) => p.startsWith("orchestra."));
      checkToken(proto?.slice("orchestra.".length));
      const key = req.headers["sec-websocket-key"];
      if (!key) throw new HttpError(400, "Bad Request");
      const accept = createHash("sha1").update(key + WS_GUID).digest("base64");
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: ${proto}\r\n\r\n`);
      sockets.add(socket);
      socket.on("data", (buf) => { if ((buf[0] & 0x0f) === 0x8) { socket.end(Buffer.from([0x88, 0])); } });
      socket.on("close", () => sockets.delete(socket));
      socket.on("error", () => sockets.delete(socket));
      socket.write(wsTextFrame(JSON.stringify({ type: "hello", version: VERSION })));
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      reject(status, status === 401 ? "Unauthorized" : status === 403 ? "Forbidden" : status === 421 ? "Misdirected Request" : e.message);
    }
  });

  return {
    token,
    get origin() { return origin; },
    newLaunchCode: issueLaunchCode,
    broadcast(event) { const f = wsTextFrame(JSON.stringify(event)); for (const s of sockets) s.write(f); },
    listen(port = 0) {
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", () => {
          const p = server.address().port;
          origin = `http://127.0.0.1:${p}`;
          hosts = new Set([`127.0.0.1:${p}`]);
          resolve({ port: p, address: server.address().address, url: `${origin}/#token=${token}` });
        });
      });
    },
    close() { for (const s of sockets) s.destroy(); return new Promise((r) => server.close(() => r())); },
    server,
  };
}
