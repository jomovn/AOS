// A29-5 C9, C10, C21. Dữ liệu, mạng và máy chủ MCP mà người dùng mở thêm cho từng dự án. Chưa mở gì thì mọi hàm trả rỗng.
import { createHash } from "node:crypto";
import { projectPolicy } from "./policy-rules.mjs";

// Cổng proxy trong vỏ ghế (PROXY_PORT ở pty.mjs).
export const SEAT_PROXY_PORT = 3128;
// Khóa gồm tên và dấu của địa chỉ: hai dự án đặt trùng tên cho hai máy chủ khác nhau vẫn không lẫn.
export function parseMcp(line) {
  const [name, url, roles] = line.split(" ");
  return { name, url, roles: roles.split("+"), key: `${name}_${createHash("sha256").update(url).digest("hex").slice(0, 8)}` };
}

// Phần mở thêm cho một lượt. Tên miền chỉ áp cho người viết; máy chủ MCP theo vai đã chọn, tên miền của nó đi kèm.
// Gemini CLI không có cách chỉ định máy chủ MCP theo từng lượt nên không được cấp.
export function reachFor(project, provider, role) {
  const policy = projectPolicy(project);
  // Claude chỉ chạy lệnh khi người dùng bật; không có lệnh thì tên miền thêm cũng vô nghĩa nên không mở.
  const shell = provider === "anthropic" && role === "coder" && policy.claude_shell === "on";
  const hosts = role === "coder" && (provider !== "anthropic" || shell) ? [...policy.net_hosts] : [];
  const mcp = provider === "google" ? [] : policy.mcp_servers.map(parseMcp).filter((s) => s.roles.includes(role)).map(({ key, url }) => ({ key, url }));
  return hosts.length || mcp.length || shell ? { hosts, mcp, shell } : null;
}
export const reachHosts = (reach) => (reach ? [...new Set([...reach.hosts, ...reach.mcp.map((s) => new URL(s.url).hostname)])] : []);

export function claudeSettings(plain, reach) {
  if (!reach?.shell) return plain;
  const doc = JSON.parse(plain);
  // Hộp cát không mở được thì dừng, không bao giờ chạy lệnh ngoài hộp cát. Hộp cát của Claude không nối tiếp qua proxy ghế
  // (đo thật 21/12 với 2.1.345), nên khi có tên miền thì trỏ thẳng vào proxy ghế; proxy đó giữ danh sách. Không có thì hộp cát chặn hết mạng.
  Object.assign(doc.sandbox, { autoAllowBashIfSandboxed: true, failIfUnavailable: true, allowUnsandboxedCommands: false,
    network: reach.hosts.length ? { httpProxyPort: SEAT_PROXY_PORT } : { allowedDomains: [], strictAllowlist: true } });
  return JSON.stringify(doc);
}
export function reachArgs(provider, reach, coder) {
  // Claude luôn chỉ nhận máy chủ khai ở lượt này, kể cả khi không có cái nào: cấu hình sẵn trong ghế không được nạp.
  if (provider === "anthropic") {
    return reach?.mcp.length ? ["--strict-mcp-config", "--mcp-config",
      JSON.stringify({ mcpServers: Object.fromEntries(reach.mcp.map((s) => [s.key, { type: "http", url: s.url }])) }),
      "--allowedTools", reach.mcp.map((s) => "mcp__" + s.key).join(",")] : ["--strict-mcp-config"];
  }
  if (!reach || provider !== "openai") return [];
  return [...(coder && reach.hosts.length ? ["-c", "sandbox_workspace_write.network_access=true"] : []),
    ...reach.mcp.flatMap((s) => ["-c", `mcp_servers.${s.key}.url=${JSON.stringify(s.url)}`, "-c", `mcp_servers.${s.key}.default_tools_approval_mode="approve"`])];
}
// Lời gọi tới máy chủ đã cho phép thì không coi là kết nối lạ. Claude: mcp__<khóa>__<công cụ>; Codex: <khóa>.<công cụ> hoặc <khóa>/<công cụ>.
export const mcpAllowed = (reach, tool) => Boolean(reach?.mcp.some((s) =>
  tool.startsWith(`mcp__${s.key}__`) || tool.startsWith(s.key + ".") || tool.startsWith(s.key + "/")));

// Tệp do root giữ của cả máy công ty: hợp mọi máy chủ mà dự án trên máy đó cho phép; mỗi lượt chỉ nhận máy chủ của dự án mình.
export function managedMcp(lines) {
  const byKey = new Map(lines.map(parseMcp).map((s) => [s.key, s.url]));
  return [...byKey].sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, url]) => ({ key, url }));
}
export function claudeManaged(plain, servers) {
  if (!servers.length) return plain;
  const doc = JSON.parse(plain);
  doc.allowedMcpServers = servers.map((s) => ({ serverUrl: s.url }));
  return JSON.stringify(doc, null, 2) + "\n";
}
export const codexRequirements = (plain, servers) => plain
  + servers.map((s) => `[mcp_servers.${s.key}]\nidentity = { url = ${JSON.stringify(s.url)} }\n`).join("");
