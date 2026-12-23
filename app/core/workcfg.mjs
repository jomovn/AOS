// Tên cấu hình CLI trong workspace, khớp SEAT_CONFIG_PATTERNS (guard.mjs).
export const WORKCFG_NAMES = Object.freeze([".claude", ".claude.json", ".mcp.json", ".gemini", ".codex", ".agent", ".agents", ".vscode", ".cursor", ".antigravity", "CLAUDE.md", "CLAUDE.local.md", "AGENTS.md", "AGENTS.override.md", "GEMINI.md", ".env*"]);

// Các mẫu tên chỉ dùng ký tự đại diện * trong một thành phần đường dẫn.
export const WORKCFG_PATTERN = WORKCFG_NAMES.map((name) => name.toLowerCase().split("*")
  .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*")).join("|");
