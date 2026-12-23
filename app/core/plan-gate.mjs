// A26 (V1.22) II-B1, II-B2: phần thuần của cổng kế hoạch (A26-1b). Không đọc đĩa, không gọi model.
// K7/K8, nonce và chốt Thiết kế thêm ở A26-2/A26-3.
import { createHash } from "node:crypto";
import { PLAN_FLAGS, PLAN_SIZES } from "./plan-size.mjs";
import { tapScalar } from "./tap-report.mjs";
import { globToRegExp } from "./wo-policy.mjs";

const HEX64 = /^[a-f0-9]{64}$/;
const PLAN_FILE = /^plan\/(?:HIEU_Y\.md|KE_HOACH_TONG\.md|GD[1-9][0-9]?\.md|plan\.json|REPO_MAU\.md)$/;
export const PLAN_VENDORS = Object.freeze(["anthropic", "openai", "google"]);
export const PREAPPROVAL_KEYS = Object.freeze(["task_ids", "scope_paths", "max_wo", "hours", "min_quota_pct"]);
export const STOP_TURN_PCT = 80;
// Dừng khi đã dùng từ pct% trần: used >= cap*pct/100, tức used >= ceil(...). Làm tròn xuống thì trần 1 không chạy được lượt nào.
export const turnStopAt = (cap, pct) => Math.ceil(cap * pct / 100);

// V1.25.3: số người lập ghi trong kế hoạch chỉ là mức xin thêm. AO nâng lên đủ để mỗi việc xây và việc viết test nghiệm thu
// chạy hết số lượt rà của dự án, tính theo ngưỡng chuẩn 80% nên người dùng hạ ngưỡng vẫn siết được. Hãng ghi 0 là cố ý loại;
// hãng không ghi nhận mức tính được. Số sai kiểu giữ nguyên để cổng dừng vì không đo được. 0% là không dừng: giữ nguyên.
export function planTurnCaps(caps, { wos, rounds, stopPct }) {
  if (!plain(caps) || !pctOk(stopPct, 100) || !stopPct || !Number.isSafeInteger(wos) || !Number.isSafeInteger(rounds) || wos < 1 || rounds < 1) return caps;
  const floor = Math.min(1000, Math.ceil((wos + 1) * rounds * 100 / STOP_TURN_PCT));
  const lift = (v) => (!Object.hasOwn(caps, v) ? floor : Number.isSafeInteger(caps[v]) && caps[v] > 0 ? Math.max(caps[v], floor) : caps[v]);
  return Object.fromEntries([...new Set([...Object.keys(caps), ...PLAN_VENDORS])].map((v) => [v, lift(v)]));
}

const pctOk = (n, max) => Number.isSafeInteger(n) && n >= 0 && n <= max;
// turnsUsed chứa các hãng đang xét. Khi chọn ghế, xét riêng từng hãng để còn xoay ghế.
export function planTicketStop({ ticket, now, designAt, estMaxDays, turnsUsed, caps, stopPct, timePct = 130 }) {
  if (!ticket?.plan) return null;
  const start = typeof designAt === "string" ? Date.parse(designAt) : designAt;
  const limit = (timePct || 130) / 100 * estMaxDays * 86_400_000;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(now) || now < start
      || !Number.isFinite(estMaxDays) || estMaxDays <= 0 || !Number.isFinite(limit)
      || !pctOk(stopPct, 100) || !pctOk(timePct, 1000) || !plain(caps) || !plain(turnsUsed) || !Object.keys(turnsUsed).length
      || Object.entries(caps).some(([v, n]) => !PLAN_VENDORS.includes(v) || !Number.isSafeInteger(n) || n < 0 || n > 1000)
      || Object.entries(turnsUsed).some(([v, n]) => !PLAN_VENDORS.includes(v) || !Number.isSafeInteger(n) || n < 0)
      // Hãng có trần mà thiếu số đo thì không biết đã dùng bao nhiêu: dừng.
      || Object.keys(caps).some((v) => !Object.hasOwn(turnsUsed, v))) {
    return "A26_MEASURE_UNKNOWN";
  }
  // Hai ngưỡng do người dùng đặt trong luật của dự án; 0 là tắt (A29 B12).
  // Kế hoạch ngắn được chờ tối thiểu một ngày; người dùng đặt ngưỡng dưới 100% thì sàn này giảm theo.
  if (timePct && now - start >= 86_400_000 * Math.min(1, timePct / 100) && now - start > limit) return "A26_TIME_OVERRUN";
  return stopPct && Object.entries(turnsUsed).every(([v, n]) => !Object.hasOwn(caps, v) || n >= turnStopAt(caps[v], stopPct))
    ? "A26_TURN_BUDGET" : null;
}

const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value)
  && Object.getPrototypeOf(value) === Object.prototype;
const fail = (code = "PLAN_JSON") => { throw new Error(code); };

// RFC 8785 (JCS): khóa sắp theo đơn vị UTF-16 (phép so chuỗi mặc định của JS), số và chuỗi theo JSON.stringify của ES.
// Chuỗi có surrogate lẻ không phải Unicode hợp lệ: từ chối (RFC 8785 §3.2.2.2, OpenAI API rà A26-1b).
const wellFormed = (s) => { if (!s.isWellFormed()) fail("CANONICAL_JSON"); return s; };
export function canonicalJson(value) {
  if (typeof value === "string") return JSON.stringify(wellFormed(value));
  if (value === null || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) fail("CANONICAL_JSON");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  if (plain(value)) {
    const keys = Object.keys(value).sort();
    return "{" + keys.map((key) => {
      if (value[key] === undefined) fail("CANONICAL_JSON");
      return JSON.stringify(wellFormed(key)) + ":" + canonicalJson(value[key]);
    }).join(",") + "}";
  }
  return fail("CANONICAL_JSON");
}

export const sha256Hex = (bytes) => createHash("sha256").update(bytes).digest("hex");

// Họ tệp kế hoạch WO plan được ghi (II-B1). Đường dẫn tương đối, dấu "/", không chuẩn hóa hộ.
export const isPlanFile = (path) => typeof path === "string" && PLAN_FILE.test(path);

// Regex.test tự ép kiểu (["AA"] → "AA"): luôn kiểm là chuỗi trước (OpenAI API rà A26-1b).
const id = (value, re) => typeof value === "string" && re.test(value);
const text = (value, max) => typeof value === "string" && value.trim() !== "" && value.length <= max && !value.includes("\0");
const list = (value, max, check) => Array.isArray(value) && value.length <= max && value.every(check);
const onlyKeys = (object, allowed, required = allowed) => plain(object)
  && Object.keys(object).every((key) => allowed.includes(key)) && required.every((key) => Object.hasOwn(object, key));
const validGlob = (glob) => {
  try { globToRegExp(glob); return !glob.startsWith("/") && !glob.split("/").includes(".."); } catch { return false; }
};

const CRITERION_ID = /^[A-Z][A-Z0-9-]{1,31}$/;
const PHASE_KEYS = ["id", "title", "est_days", "wos", "criteria", "test_globs"];
const WO_KEYS = ["id", "title", "task", "allow", "after"];
const WO_ID = /^WO-[0-9]{2,3}$/;
const TOP_KEYS = ["version", "goal", "size", "risk_flags", "phases", "risks", "questions", "preapproval", "budget"];

function buildGlob(glob) {
  if (!text(glob, 256) || !validGlob(glob)) return false;
  // Chặn cả mẫu hẹp như plan/x.md và mẫu có ký tự đại diện ở thư mục đầu.
  // So không phân biệt hoa thường vì cây làm việc có thể nằm trên hệ tệp không phân biệt.
  const first = glob.split("/")[0];
  return first !== "**" && first.toLowerCase() !== "plan" && !globToRegExp(first.toLowerCase()).test("plan");
}

function validPlanWo(wo) {
  return onlyKeys(wo, [...WO_KEYS, "kind"], WO_KEYS) && id(wo.id, WO_ID) && text(wo.title, 200)
    && typeof wo.task === "string" && text(wo.task.trim(), 8000)
    && list(wo.allow, 50, buildGlob) && wo.allow.length > 0
    && list(wo.after, 10, (dep) => id(dep, WO_ID)) && new Set(wo.after).size === wo.after.length
    && (!Object.hasOwn(wo, "kind") || ["small", "normal", "hard", "design"].includes(wo.kind));
}

function checkDependencies(dependencies) {
  const visiting = new Set(), done = new Set();
  function visit(woId) {
    if (done.has(woId)) return;
    if (!dependencies.has(woId) || visiting.has(woId)) fail();
    visiting.add(woId);
    for (const dep of dependencies.get(woId)) visit(dep);
    visiting.delete(woId);
    done.add(woId);
  }
  for (const woId of dependencies.keys()) visit(woId);
}

// Schema plan/plan.json (II-B1). Thừa hoặc thiếu khóa đều từ chối; preapproval.a22 đúng năm khóa; stop_turn_pct = 80.
export function validatePlanJson(plan) {
  if (!onlyKeys(plan, TOP_KEYS)) fail();
  if (!Number.isSafeInteger(plan.version) || plan.version < 1) fail();
  if (!text(plan.goal, 2000) || !PLAN_SIZES.includes(plan.size)) fail();
  if (!plain(plan.risk_flags) || !Object.entries(plan.risk_flags).every(([k, v]) => PLAN_FLAGS.includes(k) && typeof v === "boolean")) fail();
  if (!Array.isArray(plan.phases) || plan.phases.length < 1 || plan.phases.length > 20) fail();
  const dependencies = new Map();
  const criterionIds = new Set();
  plan.phases.forEach((phase, index) => {
    if (!onlyKeys(phase, PHASE_KEYS) || phase.id !== "GD" + (index + 1) || !text(phase.title, 200)) fail();
    const est = phase.est_days;
    if (!onlyKeys(est, ["min", "max"]) || ![est.min, est.max].every((d) => typeof d === "number" && Number.isFinite(d) && d >= 0)
        || est.min > est.max || est.max <= 0) fail();
    if (!list(phase.wos, 200, validPlanWo)) fail();
    for (const wo of phase.wos) {
      if (dependencies.has(wo.id)) fail("PLAN_DUP_WO");
      dependencies.set(wo.id, wo.after);
    }
    if (!list(phase.criteria, 200, (c) => onlyKeys(c, ["criterion_id", "text"]) && id(c.criterion_id, CRITERION_ID)
        && text(c.text, 1000))) fail();
    for (const c of phase.criteria) { if (criterionIds.has(c.criterion_id)) fail("PLAN_DUP_CRITERION"); criterionIds.add(c.criterion_id); }
    if (!list(phase.test_globs, 50, (g) => text(g, 256) && validGlob(g))) fail();
  });
  if (!list(plan.risks, 5, (r) => text(r, 500)) || !list(plan.questions, 20, (q) => text(q, 500))) fail();
  if (!onlyKeys(plan.preapproval, ["a22"])) fail();
  checkDependencies(dependencies);
  checkPreapproval(plan.preapproval.a22, dependencies);
  checkBudget(plan.budget);
  return plan;
}

// Giai đoạn sau chỉ mở khi mọi việc của giai đoạn trước đã ghép, nên `after` trỏ về giai đoạn trước là đã xong và không ghim:
// việc cũ mang mã băm của bản kế hoạch cũ, ghim theo bản mới thì không bao giờ tìm thấy và giai đoạn sau đứng im.
export function planWoPins(plan, { tier }) {
  const phaseOf = new Map(plan.phases.flatMap((phase, index) => phase.wos.map((wo) => [wo.id, index])));
  return plan.phases.flatMap((phase, index) => phase.wos.map(({ id, task, allow, after, kind }) => ({
    wo_id: id, task_sha256: sha256Hex(task), returns_sha256: null, returns_through: null,
    wo_type: "build", kind: kind ?? "normal", timeout_sec: 900, lockfile_allowed: false,
    allow: [...allow], tier, accept: [], after: after.filter((dep) => phaseOf.get(dep) >= index),
  })));
}

export const aoWoId = (planWoId, digest) => planWoId.toLowerCase() + "-" + digest.slice(0, 8);
export const accWoId = (phase, digest) => "acc-" + phase.toLowerCase() + "-" + digest.slice(0, 8);
// Giai đoạn đang lập kế hoạch: giai đoạn đang dùng, hoặc giai đoạn kế khi việc viết test và MỌI việc xây đã merge.
export function planningPhase(activePhase, { acceptance, build = [] } = {}) {
  if (!activePhase) return "GD1";
  return acceptance === "merged" && build.length > 0 && build.every((status) => status === "merged") ? "GD" + (Number(activePhase.slice(2)) + 1) : activePhase;
}
export const acceptanceManifestPath = (phase) => "acceptance/" + phase + ".cases.json";
// Cổng so nguyên văn đề bài này với WO đã tạo: đổi chữ là việc viết test đang dở bị từ chối. Muốn đổi phải có phiên bản.
export const acceptanceTask = ({ phase, criteria, accept_globs }) => [
  "Viết test nghiệm thu " + phase + " bằng node:test. Mỗi tiêu chí cần ít nhất một ca.",
  ...criteria.map(({ criterion_id, text }) => criterion_id + ": " + text),
  "Chỉ viết test trong các glob sau", ...accept_globs,
  "Đặt tiền tố [CASE-ID] cho tên từng ca, có một dấu cách sau dấu ]. Mỗi mã chỉ dùng một lần.",
  "Ghi " + acceptanceManifestPath(phase) + " theo mẫu JSON sau",
  '{"version":1,"runner_id":"node-test","cases":[{"case_id":"CASE-ID","criterion_id":"AC-1","file":"tests/a.test.mjs","expected":{"kind":"assertion","point":"tests/a.test.mjs:3:1","type":"strictEqual","value":null}}]}',
  "Trên main, giữ ca cũ đạt và để ca mới hỏng đúng assertion hoặc missing_behavior đã khai báo.",
  "Đối chiếu vị trí khai báo ca, operator hoặc tên lỗi và giá trị thực trong TAP. Không sửa mã ứng dụng.",
  "expected.value là null (không đối chiếu giá trị) hoặc chuỗi đúng như dòng actual trong TAP, kể cả số.",
  "AO chạy thẳng các tệp này bằng node --test trong hộp cát: không mạng, không có thư mục .git, chỉ có tệp của commit, không cần package.json.",
  "Không gọi git, không gọi lại node --test, không kiểm phạm vi diff. Chỉ kiểm hành vi của sản phẩm.",
].join("\n");

const CASE_ID = /^[A-Z][A-Z0-9-]{1,39}$/;
const CASE_COUNTS = { PASS: "pass", FAIL: "fail", SKIP: "skipped", TODO: "todo", CANCELLED: "cancelled" };
const FAILURE_KINDS = ["assertion", "missing_behavior", "load", "crash", "timeout", "infra"];
const validValue = (value) => value === null || (typeof value === "string" && value.length <= 200);
// Danh mục do AI viết có thể ghi số hoặc true/false; TAP luôn cho chuỗi nên so theo chuỗi (dùng thử staging: value 1).
const validExpectedValue = (value) => validValue(value) || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value));
const invalidReport = () => fail("A26_REPORT_INVALID");
const invalidManifest = () => fail("A26_MANIFEST_INVALID");

function parseLimited(raw, limit, invalid) {
  if (typeof raw !== "string" || Buffer.byteLength(raw) > limit) invalid();
  try { return JSON.parse(raw); } catch { invalid(); }
}

export function parseCaseReport(raw) {
  const doc = parseLimited(raw, 8 * 1024 * 1024, invalidReport);
  if (!plain(doc) || doc.version !== 2 || doc.runner_id !== "node-test" || doc.completed !== true
      || !Array.isArray(doc.cases) || !doc.cases.length || doc.cases.length > 20000) invalidReport();
  const ids = new Set();
  const counts = { tests: doc.cases.length, pass: 0, fail: 0, skipped: 0, todo: 0, cancelled: 0 };
  for (const row of doc.cases) {
    if (!onlyKeys(row, ["name", "status", "case_id", "failure_kind", "assertion_detail"])) invalidReport();
    const { name, status, case_id, failure_kind: kind, assertion_detail: detail } = row;
    if (!text(name, 500) || typeof status !== "string" || !Object.hasOwn(CASE_COUNTS, status)) invalidReport();
    if (case_id !== null) {
      if (!id(case_id, CASE_ID) || ids.has(case_id)) invalidReport();
      ids.add(case_id);
    }
    if (status === "FAIL" || status === "CANCELLED") {
      if (!FAILURE_KINDS.includes(kind) || (status === "CANCELLED" && !["crash", "timeout"].includes(kind))
          || (kind === "load" && case_id !== null)
          || !onlyKeys(detail, ["point", "type", "value"]) || typeof detail.point !== "string"
          || typeof detail.type !== "string" || !validValue(detail.value)) invalidReport();
    } else if (kind !== "" || detail !== null) invalidReport();
    counts[CASE_COUNTS[status]]++;
  }
  if (!onlyKeys(doc.counts, [...Object.keys(counts), "suites"])
      || !Number.isSafeInteger(doc.counts.suites) || doc.counts.suites < 0 || doc.counts.suites > 1000000
      || Object.keys(counts).some((key) => counts[key] !== doc.counts[key])) invalidReport();
  return doc;
}

export function parseCaseManifest(raw, { criteria, acceptGlobs } = {}) {
  const doc = parseLimited(raw, 256 * 1024, invalidManifest);
  if (!onlyKeys(doc, ["version", "runner_id", "cases"]) || doc.version !== 1 || doc.runner_id !== "node-test"
      || !Array.isArray(doc.cases) || !doc.cases.length || doc.cases.length > 500) invalidManifest();
  const ids = new Set(), covered = new Set();
  if (!Array.isArray(criteria) || !criteria.every((c) => id(c?.criterion_id, CRITERION_ID))) invalidManifest();
  const required = new Set(criteria.map((c) => c.criterion_id));
  let globs;
  try { globs = acceptGlobs.map(globToRegExp); } catch { invalidManifest(); }
  for (const row of doc.cases) {
    if (!onlyKeys(row, ["case_id", "criterion_id", "file", "expected"])) invalidManifest();
    const { case_id, criterion_id, file, expected } = row;
    if (!id(case_id, CASE_ID) || ids.has(case_id) || !required.has(criterion_id)
        || typeof file !== "string" || /[\\\0\r\n]/u.test(file) || file.split("/").some((p) => !p || p === "." || p === "..")
        || !globs.some((glob) => glob.test(file))
        || !onlyKeys(expected, ["kind", "point", "type", "value"]) || !["assertion", "missing_behavior"].includes(expected.kind)
        || !text(expected.point, 300) || !text(expected.type, 300) || !validExpectedValue(expected.value)) invalidManifest();
    ids.add(case_id);
    covered.add(criterion_id);
  }
  if (covered.size !== required.size) invalidManifest();
  return doc;
}

// Dòng actual trong TAP có ngoặc ('undefined'); AO bỏ ngoặc khi đọc còn AI hay chép nguyên, nên lời khai được bỏ ngoặc (dùng thử staging).
const bareValue = (value) => tapScalar(String(value)).slice(0, 200);

function checkCases({ manifest, report }, red) {
  const reasons = [];
  const expected = new Map(manifest.cases.map((row) => [row.case_id, row.expected]));
  const seen = new Set();
  for (const { case_id, name, status, failure_kind: kind, assertion_detail: detail } of report.cases) {
    const label = case_id ?? name;
    if (case_id !== null) {
      if (seen.has(case_id)) reasons.push(label + " xuất hiện nhiều lần");
      seen.add(case_id);
    }
    const want = expected.get(case_id);
    if (!red || !want) {
      if (!red && case_id !== null && !want) reasons.push(label + " nằm ngoài danh mục");
      if (status !== "PASS" || kind) reasons.push(label + " phải đạt, nhận " + (kind || status));
    } else if (status !== "FAIL" || !["assertion", "missing_behavior"].includes(kind) || kind !== want.kind) {
      reasons.push(label + " phải hỏng do " + want.kind + ", nhận " + (kind || status));
    } else {
      const wrong = [detail?.point !== want.point && "vị trí", detail?.type !== want.type && "loại lỗi",
        want.value !== null && ![String(want.value), bareValue(want.value)].includes(String(detail?.value)) && "giá trị thực"].filter(Boolean);
      if (wrong.length) reasons.push(label + " hỏng khác lời khai ở " + wrong.join(", "));
    }
  }
  for (const key of expected.keys()) if (!seen.has(key)) reasons.push("Thiếu ca " + key);
  return { ok: !reasons.length, reasons };
}

export const checkRed = (input) => checkCases(input, true);
export const checkGreen = (input) => checkCases(input, false);

export const designPhrase = (project, version) => "chốt thiết kế " + project + " v" + version;

function matchesWoPin(wo, pin, digest) {
  const sameList = (value, expected) => Array.isArray(value) && value.every((item) => typeof item === "string" && item.isWellFormed())
    && canonicalJson(value) === canonicalJson(expected);
  return typeof wo.task === "string" && sha256Hex(wo.task) === pin.task_sha256
    && sameList(wo.allow, pin.allow) && sameList(wo.after, pin.after.map((dep) => aoWoId(dep, digest)))
    && sameList(wo.accept ?? [], pin.accept ?? []) && (wo.kind ?? "normal") === pin.kind
    && wo.timeout_sec === pin.timeout_sec && wo.lockfile_allowed === pin.lockfile_allowed
    && wo.tier === pin.tier && wo.wo_type === pin.wo_type;
}

// R22 chỉ nối góp ý, nên luôn so task gốc với ghim.
export function planWoGate({ wo, action, flagOn, legacy, project, active, manifest, design, red, green, mainHead, candidateHead, needAccept = true }) {
  const deny = (code) => ({ ok: false, code });
  // WO kế hoạch chỉ đi route kế hoạch (có kiểm riêng); mọi route WO thường đều từ chối.
  if (wo.wo_type === "plan") return deny("PLAN_WO_USE_PLAN_ROUTE");
  if (legacy === "confirmed") return action === "auto" ? deny("A26_LEGACY_NO_AUTO") : { ok: true };
  if (!flagOn) return deny("A26_OFF");
  if (!project) return deny("A26_NO_PLAN");
  if (action === "create") return deny("A26_USE_PLAN_ROUTE");
  if (!active) return deny("A26_NO_BASELINE");
  if (!wo.plan) return deny(wo.wo_type === "acceptance_test" ? "A26_WO_INPUT_CHANGED" : "A26_WO_NOT_IN_PLAN");
  const { digest } = active;
  if (wo.plan.digest !== digest) return deny("A26_BASELINE_CHANGED");
  if (wo.wo_type === "acceptance_test") {
    if (action === "after" || action === "kind") return deny("A26_WO_PINNED");
    const phase = manifest?.phase;
    if (!phase || !Array.isArray(manifest.accept_globs) || !Array.isArray(manifest.criteria)
        || !onlyKeys(wo.plan, ["digest", "wo_id", "phase"]) || wo.plan.wo_id !== "ACC" || wo.plan.phase !== phase
        || wo.wo_id !== accWoId(phase, digest) || !Array.isArray(wo.allow)
        || JSON.stringify(wo.allow) !== JSON.stringify([...manifest.accept_globs, acceptanceManifestPath(phase)])
        || typeof wo.task !== "string" || sha256Hex(wo.task) !== sha256Hex(acceptanceTask(manifest))) {
      return deny("A26_WO_INPUT_CHANGED");
    }
    if (design?.digest !== digest || design.phase !== phase) return deny("A26_NEED_DESIGN");
    if (action === "merge" && (!mainHead || green?.digest !== digest || green.head !== mainHead)) return deny("A26_NEED_GREEN");
    return { ok: true };
  }
  const pin = manifest?.wos?.find((item) => item.wo_id === wo.plan.wo_id);
  if (!pin || wo.wo_id !== aoWoId(pin.wo_id, digest)) return deny("A26_WO_NOT_IN_PLAN");
  if (action === "after" || action === "kind") return deny("A26_WO_PINNED");
  if (!matchesWoPin(wo, pin, digest)) return deny("A26_WO_INPUT_CHANGED");
  if (design?.digest !== digest || design.phase !== wo.plan.phase) return deny("A26_NEED_DESIGN");
  // A29 C4: dự án không đòi test nghiệm thu thì bỏ hai chốt trượt trước, đạt sau của việc xây.
  if (wo.wo_type === "build" && needAccept) {
    if (red?.digest !== digest) return deny("A26_NEED_RED");
    if (action === "merge" && (!candidateHead || green?.digest !== digest || green.head !== candidateHead)) return deny("A26_NEED_GREEN");
  }
  return { ok: true };
}

function checkPreapproval(a22, woIds) {
  if (!onlyKeys(a22, PREAPPROVAL_KEYS)) fail("PLAN_PREAPPROVAL");
  if (!list(a22.task_ids, 200, (task) => typeof task === "string" && woIds.has(task)) || new Set(a22.task_ids).size !== a22.task_ids.length
      || !list(a22.scope_paths, 50, (g) => text(g, 256) && validGlob(g))
      || !Number.isSafeInteger(a22.max_wo) || a22.max_wo < 1 || a22.max_wo > 200
      || typeof a22.hours !== "number" || !Number.isFinite(a22.hours) || a22.hours <= 0 || a22.hours > 168
      || !Number.isSafeInteger(a22.min_quota_pct) || a22.min_quota_pct < 0 || a22.min_quota_pct > 100) fail("PLAN_PREAPPROVAL");
}

function checkBudget(budget) {
  if (!onlyKeys(budget, ["turn_caps_by_vendor", "stop_turn_pct"])) fail("PLAN_BUDGET");
  const caps = budget.turn_caps_by_vendor;
  if (!plain(caps) || Object.keys(caps).length === 0
      || !Object.entries(caps).every(([vendor, cap]) => PLAN_VENDORS.includes(vendor) && Number.isSafeInteger(cap) && cap >= 0 && cap <= 1000)
      || budget.stop_turn_pct !== STOP_TURN_PCT) fail("PLAN_BUDGET");
}

// Ghim từng WO lúc duyệt (II-B1): hash task gốc, tiền tố góp ý đã có hiệu lực và mọi đầu vào/quyền.
const WO_PIN_KEYS = ["wo_id", "task_sha256", "returns_sha256", "returns_through", "wo_type", "kind", "timeout_sec",
  "lockfile_allowed", "allow", "tier", "accept", "after"];
const WO_TYPES = ["plan", "build", "acceptance_test"];
const strings = (value, max) => list(value, max, (item) => text(item, 256));
function checkWoPin(pin) {
  return onlyKeys(pin, WO_PIN_KEYS) && id(pin.wo_id, WO_ID) && id(pin.task_sha256, HEX64)
    && (pin.returns_sha256 === null || id(pin.returns_sha256, HEX64))
    && (pin.returns_through === null || (Number.isSafeInteger(pin.returns_through) && pin.returns_through >= 0))
    && WO_TYPES.includes(pin.wo_type) && text(pin.kind, 32) && Number.isSafeInteger(pin.timeout_sec) && pin.timeout_sec > 0
    && typeof pin.lockfile_allowed === "boolean" && strings(pin.allow, 50) && pin.allow.every(validGlob)
    && text(pin.tier, 32) && strings(pin.accept, 50) && list(pin.after, 50, (dep) => id(dep, WO_ID));
}

const MANIFEST_KEYS = ["project", "distro_identity", "repo", "version", "phase", "source_revision", "files", "size",
  "risk_flags", "accept_globs", "criteria", "budget", "preapproval", "understanding_confirmation", "wos"];

// baseline_manifest (II-B1), phiên bản 1. Danh sách tệp sắp theo đường dẫn; các mảng khác giữ thứ tự bên gọi đưa.
export function buildBaselineManifest(input) {
  if (!onlyKeys(input, MANIFEST_KEYS)) fail("PLAN_MANIFEST");
  const { project, distro_identity: distro, repo, version, phase, source_revision: revision, files } = input;
  if (!text(project, 64) || !text(distro, 256) || !text(repo, 512) || !Number.isSafeInteger(version) || version < 1
      || !id(phase, /^GD[1-9][0-9]?$/) || !id(revision, /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/)) fail("PLAN_MANIFEST");
  if (!list(files, 128, (f) => onlyKeys(f, ["path", "sha256"]) && isPlanFile(f.path) && id(f.sha256, HEX64))) fail("PLAN_MANIFEST");
  const paths = files.map((f) => f.path);
  if (new Set(paths).size !== paths.length || !paths.includes("plan/plan.json") || !paths.includes("plan/HIEU_Y.md")) fail("PLAN_MANIFEST");
  if (!PLAN_SIZES.includes(input.size) || !list(input.accept_globs, 50, (g) => text(g, 256) && validGlob(g))) fail("PLAN_MANIFEST");
  if (!list(input.criteria, 400, (c) => onlyKeys(c, ["criterion_id", "text"]) && id(c.criterion_id, CRITERION_ID) && text(c.text, 1000))
      || new Set(input.criteria.map((c) => c.criterion_id)).size !== input.criteria.length) fail("PLAN_MANIFEST");
  if (!plain(input.risk_flags) || !Object.entries(input.risk_flags).every(([k, v]) => PLAN_FLAGS.includes(k) && typeof v === "boolean")) fail("PLAN_MANIFEST");
  // Ngân sách, năm tham số và ghim WO kiểm đủ schema trước khi băm (OpenAI API rà A26-1b).
  if (!list(input.wos, 200, checkWoPin) || new Set(input.wos.map((w) => w.wo_id)).size !== input.wos.length) fail("PLAN_MANIFEST");
  if (!onlyKeys(input.preapproval, ["a22"])) fail("PLAN_MANIFEST");
  checkPreapproval(input.preapproval.a22, new Set(input.wos.map((w) => w.wo_id)));
  checkBudget(input.budget);
  const confirm = input.understanding_confirmation;
  if (!(confirm === null || (onlyKeys(confirm, ["at", "sha256"]) && text(confirm.at, 40) && id(confirm.sha256, HEX64)))) fail("PLAN_MANIFEST");
  return {
    manifest_version: 1,
    ...input,
    files: [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).map(({ path, sha256 }) => ({ path, sha256 })),
  };
}

// Băm SHA-256 chính byte canonical của manifest (UTF-8).
export const baselineSha256 = (manifest) => sha256Hex(Buffer.from(canonicalJson(manifest), "utf8"));

// II-B2: chỉ máy chủ gán loại WO. Thiếu nguồn chứng minh loại đặc biệt thì là build; nhãn từ bên gọi không có tác dụng.
const TYPE_BY_SOURCE = Object.freeze({ plan_route: "plan", acceptance_route: "acceptance_test" });
export function assignWoType(serverSource) {
  return typeof serverSource === "string" && Object.hasOwn(TYPE_BY_SOURCE, serverSource) ? TYPE_BY_SOURCE[serverSource] : "build";
}
