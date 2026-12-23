// V1.25.2: số token CLI/API tự báo cho từng lượt. Không ước tính: CLI không trả số thì là null ("không có số").
// input là tổng token vào, gồm cả phần đọc và ghi cache; cache_read, cache_write là phần cache trong đó.
const num = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : null);
const json = (text) => { try { return JSON.parse(text); } catch { return null; } };
const compact = (usage) => Object.fromEntries(Object.entries(usage).filter(([, value]) => value !== null));

// Sự kiện result cuối cùng có usage; `claude -p --output-format json` là cả stdout một object.
function lastUsage(stdout, pick) {
  const whole = json(stdout);
  if (whole && pick(whole)) return pick(whole);
  const lines = String(stdout ?? "").split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"usage"')) continue;
    const row = json(lines[i]);
    if (row && pick(row)) return pick(row);
  }
  return null;
}

export function readUsage(provider, { stdout = "", stderr = "" } = {}) {
  if (provider === "anthropic") {
    const usage = lastUsage(stdout, (row) => (row.type === "result" ? row.usage : null));
    const fresh = num(usage?.input_tokens), output = num(usage?.output_tokens);
    if (fresh === null || output === null) return null;
    const read = num(usage.cache_read_input_tokens), write = num(usage.cache_creation_input_tokens);
    return compact({ input: fresh + (read ?? 0) + (write ?? 0), output, cache_read: read, cache_write: write });
  }
  if (provider === "google") return agyUsage(lastUsage(stdout, (row) => (row.event === "result" ? row.result?.usage
    : row.type === "result" ? row.usage : null)));
  // Codex `exec` chỉ in một tổng ở cuối stderr, không tách vào/ra.
  const found = [...String(stderr ?? "").replace(/\x1b\[[0-9;]*m/g, "").matchAll(/^tokens used\r?\n(\d[\d,. ]*)\r?$/gm)].at(-1);
  const total = found ? num(Number(found[1].replace(/\D/g, ""))) : null;
  return total === null ? null : { total };
}

export function agyUsage(usage) {
  const input = num(usage?.input_tokens), output = num(usage?.output_tokens);
  if (input === null || output === null) return null;
  // agy để cache ngoài input_tokens (đo thật 22/12: cache_read lớn hơn input_tokens nhiều lần); total_tokens cũng không gồm cache.
  const read = num(usage.cache_read_tokens);
  return compact({ input: input + (read ?? 0), output, cache_read: read, thinking: num(usage.thinking_tokens), total: num(usage.total_tokens) });
}

// Phần cache trong usage của một phản hồi API (OpenAI đã gộp vào input_tokens, Anthropic thì tách riêng).
export function apiCache(usage) {
  return {
    read: num(usage?.cache_read_input_tokens) ?? num(usage?.input_tokens_details?.cached_tokens) ?? 0,
    write: num(usage?.cache_creation_input_tokens) ?? num(usage?.input_tokens_details?.cache_write_tokens) ?? 0,
  };
}

// usage của lượt API đã cộng nhiều vòng (xem api-writer, api-reviewer) → cùng khuôn với CLI.
export function apiTokens(provider, usage) {
  const fresh = num(usage?.input_tokens), output = num(usage?.output_tokens);
  if (fresh === null || output === null || fresh + output === 0) return null;
  const read = num(usage.cache_read_tokens), write = num(usage.cache_write_tokens);
  const input = provider === "anthropic" ? fresh + (read ?? 0) + (write ?? 0) : fresh;
  return compact({ input, output, cache_read: read, cache_write: write });
}

export function tokenText(tokens) {
  if (!tokens) return "không có số token";
  if (tokens.input === undefined) return "token tổng " + tokens.total + " (CLI không tách vào và ra)";
  return "token vào " + tokens.input + (tokens.cache_read !== undefined ? " (cache " + tokens.cache_read + ")" : "") + ", ra " + tokens.output;
}
