// Đọc TAP của node --test (Node 26) thành báo cáo từng ca. Dùng chung cho scripts/run-tests.mjs và bước đỏ/xanh A26.
import path from "node:path";
import { getSystemErrorMap } from "node:util";

// Mã lỗi hệ điều hành của Node (gồm EAI_AGAIN, ENOSPC…), trừ ENOENT.
const SYSTEM_ERRORS = new Set([...getSystemErrorMap().values()].map(([name]) => name).filter((name) => name !== "ENOENT"));
const METRICS = ["tests", "suites", "pass", "fail", "cancelled", "skipped", "todo"];

export function tapScalar(raw) {
  if (raw.startsWith("'") && raw.endsWith("'")) return raw.slice(1, -1).replaceAll("''", "'");
  if (raw.startsWith('"')) {
    try { return JSON.parse(raw); } catch { /* Giữ nguyên chuỗi TAP. */ }
  }
  return raw;
}

function tapPoint(location, cwd) {
  const parts = /^(.*)(:\d+:\d+)$/u.exec(location);
  if (!parts) return "";
  const paths = /^[A-Za-z]:[\\/]/u.test(parts[1]) ? path.win32 : parts[1].startsWith("/") ? path.posix : path;
  const file = paths.isAbsolute(parts[1]) ? paths.relative(cwd, parts[1]) : parts[1];
  return file.replaceAll("\\", "/") + parts[2];
}

// Chỉ đọc trường cùng cấp, tránh nhầm chữ trong thông báo lỗi hoặc stack.
function tapDiagnostic(lines, index, indent) {
  const diag = Object.create(null);
  const prefix = indent + "  ";
  if (lines[index] !== prefix + "---") return diag;
  let inError = false;
  for (let i = index + 1; i < lines.length; i++) {
    if (!lines[i].startsWith(prefix)) break;
    const line = lines[i].slice(prefix.length);
    if (line === "...") break;
    if (inError && line.startsWith("  name: ")) diag.name = tapScalar(line.slice(8));
    const field = /^(\w+):(?: (.*))?$/u.exec(line);
    if (!field) continue;
    const [, key, raw = ""] = field;
    inError = key === "error" && !raw;
    if (key === "actual" && (raw === "|-" || raw === "|")) {
      const parts = [];
      while (lines[i + 1]?.startsWith(prefix + "  ")) parts.push(lines[++i].slice(prefix.length + 2));
      diag.actual = parts.join("\n");
    } else diag[key] = tapScalar(raw);
  }
  return diag;
}

export function parseTapReport(tapText, cwd = process.cwd()) {
  const lines = String(tapText ?? "").split(/\r?\n/u);
  const start = lines.indexOf("TAP version 13");
  if (start === -1) return { hasSummary: false, counts: null, cases: [] };
  const counts = {};
  const cases = [];
  const stack = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    const metric = /^# (\w+) (\d+)$/u.exec(line);
    if (metric && METRICS.includes(metric[1])) {
      counts[metric[1]] = Number(metric[2]);
      continue;
    }
    const group = /^( *)# Subtest: (.+)$/u.exec(line);
    if (group) {
      const depth = group[1].length / 4;
      if (Number.isInteger(depth)) {
        stack.length = depth;
        stack.push(group[2]);
      }
      continue;
    }
    const row = /^( *)(ok|not ok) \d+ - (.+?)(?: # (SKIP|TODO)(?: .*)?)?$/u.exec(line);
    if (!row) continue;
    const indent = row[1];
    const depth = indent.length / 4;
    if (!Number.isInteger(depth) || depth > stack.length) continue;
    const diag = tapDiagnostic(lines, i + 1, indent);
    if (diag.type === "suite") continue;
    const point = tapPoint(diag.location ?? "", cwd);
    const failed = row[2] === "not ok" && !row[4];
    const load = failed && depth === 0 && (diag.exitCode !== undefined
      || (point && point.replace(/:\d+:\d+$/u, "") === row[3].replaceAll("\\", "/")));
    const cancelled = ["cancelledByParent", "cancelled", "testTimeoutFailure"].includes(diag.failureType);
    const status = row[4] ?? (failed ? (cancelled && !load ? "CANCELLED" : "FAIL") : "PASS");
    const rawName = depth > 0 ? [...stack.slice(0, depth), row[3]].join(" > ") : row[3];
    const case_id = load ? null : /^\[([A-Z][A-Z0-9-]{1,39})\] /u.exec(row[3])?.[1] ?? null;
    let failure_kind = "", assertion_detail = null;
    if (failed) {
      if (load) failure_kind = "load";
      else if (diag.failureType === "testTimeoutFailure") failure_kind = "timeout";
      else if (diag.failureType === "testCodeFailure") {
        // Lỗi hệ điều hành (ENOSPC, EACCES, EMFILE…) là lỗi máy, không phải thiếu hành vi. ENOENT giữ lại: thiếu tệp sản phẩm là hỏng thật.
        failure_kind = diag.code === "ERR_ASSERTION" ? "assertion"
          : SYSTEM_ERRORS.has(diag.code) ? "infra" : "missing_behavior";
      } else failure_kind = "crash";
      const type = failure_kind === "assertion" ? diag.operator : diag.name;
      assertion_detail = { point, type: type ?? "", value: diag.actual?.slice(0, 200) ?? null };
    }
    cases.push({ name: rawName.slice(0, 500), status, case_id, failure_kind, assertion_detail });
  }
  const hasSummary = METRICS.every((m) => Number.isInteger(counts[m]) && counts[m] >= 0);
  return { hasSummary, counts: hasSummary ? counts : null, cases };
}

// Báo cáo v2 dựng trong app từ TAP do hộp cát trả về (dự án không cần bộ chạy riêng).
export function tapToNodeTestReport(tapText, cwd) {
  const { hasSummary, counts, cases } = parseTapReport(tapText, cwd);
  return { version: 2, runner_id: "node-test", completed: hasSummary && counts.tests > 0 && cases.length === counts.tests,
    counts: counts ?? { tests: cases.length, suites: 0, pass: 0, fail: 0, cancelled: 0, skipped: 0, todo: 0 }, cases };
}
