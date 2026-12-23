// A26 (V1.22) II-A4, II-B4: phân cỡ kế hoạch và trần lượt model K2–K7. Hàm thuần, không đọc đĩa.

export const PLAN_SIZES = Object.freeze(["small", "medium", "large"]);
export const PLAN_FLAGS = Object.freeze(["staging", "production", "real_data", "money", "pii"]);
const RANK = Object.freeze({ small: 0, medium: 1, large: 2 });
// Cờ làm dự án lên Lớn ngay; staging chỉ lên Vừa (II-A4).
const LARGE_FLAGS = Object.freeze(["production", "real_data", "money", "pii"]);

const count = (value) => Number.isSafeInteger(value) && value >= 0;
const days = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0;

function checkFlags(flags) {
  if (flags === undefined || flags === null) return {};
  if (typeof flags !== "object" || Array.isArray(flags)) throw new Error("PLAN_SIZE_FLAGS");
  for (const [key, value] of Object.entries(flags)) {
    if (!PLAN_FLAGS.includes(key) || typeof value !== "boolean") throw new Error("PLAN_SIZE_FLAGS");
  }
  return flags;
}

// Xét Lớn trước rồi Vừa, còn lại Nhỏ. Thiếu số WO hoặc ước tối đa mà chưa chắc là Lớn thì trả null (chờ bổ sung).
// Cờ chỉ để tăng mức rà: cờ thiếu coi là chưa bật, cờ đã xác nhận thì không hạ được.
export function computePlanSize({ wo_count: woCount, est_max_days: maxDays, flags } = {}) {
  const set = checkFlags(flags);
  const hasCount = count(woCount);
  const hasDays = days(maxDays);
  if ((woCount !== undefined && woCount !== null && !hasCount) || (maxDays !== undefined && maxDays !== null && !hasDays)) {
    throw new Error("PLAN_SIZE_INPUT");
  }
  if (LARGE_FLAGS.some((flag) => set[flag] === true) || (hasCount && woCount > 20) || (hasDays && maxDays > 14)) return "large";
  if (!hasCount || !hasDays) return null;
  if (set.staging === true || woCount >= 6 || maxDays > 3) return "medium";
  return "small";
}

// Tính lại khi đổi phạm vi: chỉ được giữ hoặc tăng. Owner nâng cỡ cũng đi qua đây.
export function raiseOnly(current, next) {
  if (next === null || next === undefined) {
    if (current === null || current === undefined) return null;
    throw new Error("PLAN_SIZE_DOWNGRADE");
  }
  if (!Object.hasOwn(RANK, next)) throw new Error("PLAN_SIZE_INPUT");
  if (current === null || current === undefined) return next;
  if (!Object.hasOwn(RANK, current)) throw new Error("PLAN_SIZE_INPUT");
  if (RANK[next] < RANK[current]) throw new Error("PLAN_SIZE_DOWNGRADE");
  return next;
}

// Trần lượt K2–K7 theo cỡ. total gồm cả chỗ giữ cho K7; k7_cap là số lượt rà K7 tối đa; reviewers là số hãng độc lập cần.
// Lớn: II-A4 cho hai hãng, mỗi hãng tối đa 2 lượt, nên tổng là 4 (trần 2 cũ khóa chết khi một lượt FAIL).
// Chưa đủ dữ liệu (size null) thì giữ mức chi của cỡ Nhỏ cho lượt hỏi/thu thập.
// Cài đặt "Một hãng": một hãng, trần K7 đơn điệu Nhỏ 1, Vừa 3, Lớn 3 (LEAD_FINAL, ưu tiên hơn câu "1/3/2" còn sót ở II-B7).
const BUDGETS = Object.freeze({
  small: Object.freeze({ total: 3, k7_reserved: 1, k7_cap: 1, reviewers: 1 }),
  medium: Object.freeze({ total: 6, k7_reserved: 1, k7_cap: 3, reviewers: 1 }),
  large: Object.freeze({ total: 10, k7_reserved: 2, k7_cap: 4, reviewers: 2 }),
});
const ONE_REVIEWER_K7_CAP = Object.freeze({ small: 1, medium: 3, large: 3 });

// `reviewers`: "auto" theo cỡ, hoặc 0–2 hãng do người dùng chọn; `turns`: tổng lượt người dùng đặt, 0 là theo cỡ (A29 B9, B10).
export function turnBudget(size, { reviewers = "auto", turns = 0 } = {}) {
  const oneReviewer = String(reviewers) === "1";
  if (size !== null && !Object.hasOwn(BUDGETS, size)) throw new Error("PLAN_SIZE_INPUT");
  const key = size ?? "small";
  const base = BUDGETS[key];
  const budget = oneReviewer
    // Giữ nguyên chỗ giữ K7 theo cỡ (Lớn 2) để K2–K6 không lấn (OpenAI API rà A26-1a).
    ? { total: base.total, k7_reserved: base.k7_reserved, k7_cap: ONE_REVIEWER_K7_CAP[key], reviewers: 1 }
    : { ...base };
  if (["0", "2"].includes(String(reviewers))) budget.reviewers = Number(reviewers);
  if (budget.reviewers === 2) {
    // Hai hãng, mỗi hãng hai lượt.
    budget.k7_cap = 4;
    budget.k7_reserved = 2;
    budget.total = Math.max(budget.total, 6);
  }
  if (turns) {
    budget.total = turns;
    budget.k7_reserved = Math.min(budget.k7_reserved, turns - 1);
    budget.k7_cap = Math.max(budget.k7_cap, Math.floor(turns / 2));
  }
  if (budget.reviewers === 0) budget.k7_reserved = 0;
  // Lượt K2–K6 không được dùng chỗ giữ cho K7.
  budget.k2_k6_max = budget.total - budget.k7_reserved;
  budget.provisional = size === null;
  return Object.freeze(budget);
}
