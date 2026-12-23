// A29 C19, E2(6): lượt lập kế hoạch qua API. Cùng hình dạng với WoRunner.runOnce để plan-run.mjs dùng chung một luồng:
// lượt hỏi và lượt rà trả chữ ở stdout, lượt viết trả các tệp plan/ ở files. Không chạy lệnh nào trong ghế.
import { randomUUID } from "node:crypto";
import { API_WRITE_LIMITS, apiWriterModel } from "./api-writer.mjs";
import { apiTokens } from "./token-usage.mjs";
import { CODER_DENY, PLAN_DENY } from "./wo-policy.mjs";

export const PLAN_API_DENY = Object.freeze(CODER_DENY.filter((glob) => !PLAN_DENY.includes(glob)));
const READ = "Bạn không chạy lệnh được: chỉ liệt kê và đọc tệp của dự án bằng công cụ được cấp, đường dẫn tương đối từ gốc dự án.";
const ANSWER_SYSTEM = `Bạn làm việc trong khâu lập kế hoạch của một dự án phần mềm. ${READ} Khi xong thì gọi finish, đặt toàn bộ câu trả lời đúng định dạng đề bài yêu cầu vào summary.`;
const WRITE_SYSTEM = `Bạn viết kế hoạch cho một dự án phần mềm. ${READ} Chỉ tạo và sửa tệp trong plan/, viết đủ mọi tệp đề bài yêu cầu rồi gọi finish.`;

// api: { provider, needs, state() } do WoManager.planApi cấp. git(args, opts) chạy trong kho chính của dự án.
export function planApiRunner({ reviewer, api, git, gitStream = null, log = () => {}, onTokens = null }) {
  const { provider } = api, { model, effort } = apiWriterModel(provider, "hard");
  return { model, effort, async runOnce({ woId, role, prompt, signal = null, open, evidenceIds = [], seed = null, extraFiles = null, validate = null }) {
    const write = role === "coder";
    const headOf = async () => {
      const r = await git(["rev-parse", "--verify", "HEAD"]);
      return r?.code === 0 ? r.out.trim() : "";
    };
    const head = await headOf();
    open();
    const started = Date.now();
    const res = await reviewer.writeCode({
      provider, model, effort, prompt, evidenceIds, head, git, ...(gitStream ? { gitStream } : {}), signal,
      wo: { wo_id: woId, allow: ["plan/**"] }, deny: PLAN_API_DENY, system: write ? WRITE_SYSTEM : ANSWER_SYSTEM,
      // Bản nháp nằm ngoài kho Git, nên dự án có bỏ qua plan/ trong .gitignore cũng không sao.
      answer: !write, seed, extraFiles, validate, ignored: false, limits: { ...API_WRITE_LIMITS, files: 60, promptBytes: 512 * 1024 },
      turnId: `api-plan-${randomUUID()}`, turnCapUsd: api.turnCapUsd, recheckTree: async () => (await headOf()) === head, getState: api.state,
    });
    if (!res.ok) log({ level: "warn", msg: `Luot ke hoach API ${provider} dung: ${res.code} ${String(res.message ?? "").slice(0, 200)}` });
    // V1.25.3: lượt kế hoạch qua API (nhất là lượt rà) cũng ghi vào tệp số token.
    try { onTokens?.({ wo_id: woId, role, provider, model, channel: "api", code_map: false, exit_code: res.ok ? 0 : 1,
      duration_ms: Date.now() - started, tokens: apiTokens(provider, res.usage) }); } catch { /* mất số đo, không làm hỏng lượt */ }
    return {
      exit_code: res.ok ? 0 : 1, cleanup: "clean", closed: true, code: res.code, usage: res.usage,
      // Hết trần của giấy ủy quyền không phải hết hạn mức của hãng: đổi hãng cũng không được tiêu thêm.
      quota_hit: res.code !== "BUDGET_MANDATE_CAP"
        && Boolean(res.exhausted || res.channel_halted || /^BUDGET_|^API_RATE_LIMIT$/.test(res.code ?? "")),
      stdout: write ? "" : res.answer ?? "", files: write ? res.changes : null,
    };
  } };
}
