// A26-2a (II-B4). Gói rà K7, sổ finding và điều kiện mở K8.
import { projectPolicy, reviewerBanned } from "./policy-rules.mjs";
import { EVIDENCE_NOTICE, evidenceBlock } from "./evidence.mjs";
import { canonicalJson, PLAN_VENDORS, sha256Hex } from "./plan-gate.mjs";
import { PLAN_SIZES, turnBudget } from "./plan-size.mjs";

export function reviewerCandidates({ writerVendor, provenVendors, projectId }) {
  const proven = new Set(provenVendors);
  return ["openai", "google", "anthropic"].filter((vendor) => proven.has(vendor) && vendor !== writerVendor
    && !reviewerBanned(projectId, vendor));
}

export function requiredReviewers({ size, projectId }) {
  if (!PLAN_SIZES.includes(size)) throw new Error("PLAN_SIZE_INPUT");
  return turnBudget(size, { reviewers: projectPolicy(projectId).plan_reviewers }).reviewers;
}

// Owner chọn 1A (2026-12-21), NỚI TẠM: cỡ Lớn cần hai hãng, nhưng khi chỉ còn đúng một hãng khác hãng viết có khóa web
// đã chứng minh thì hãng đó rà hai lượt, mỗi lượt một trọng tâm. Thêm một hãng vào WEB_LOCK_PROVEN là tự về hai hãng.
export const REVIEW_FOCUS = Object.freeze(["tech", "scope"]);
export function singleVendorReview({ size, projectId, writerVendor, provenVendors }) {
  return requiredReviewers({ size, projectId }) > 1
    && reviewerCandidates({ writerVendor, provenVendors, projectId }).length === 1;
}

const FOCUS_PROMPT = Object.freeze({
  tech: "Đây là lượt rà 1/2 của bản cỡ Lớn, trọng tâm KỸ THUẬT: cách làm, thứ tự việc, kiểm thử, dữ liệu, bảo mật, quay lui. Vẫn ghi mọi vấn đề chặn khác nếu thấy.",
  scope: "Đây là lượt rà 2/2 của bản cỡ Lớn, trọng tâm PHẠM VI và RỦI RO: đúng ý Owner trong Hiểu ý, việc thừa hoặc thiếu, giả định chưa hỏi, rủi ro, ngân sách. Tự đọc lại từ đầu, không dựa vào lượt trước. Vẫn ghi mọi vấn đề chặn khác nếu thấy.",
});

const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;

function packetFindings(openFindings) {
  return openFindings.map(({ finding_id, severity, category, scope_conflict, text }) =>
    ({ finding_id, severity, category, scope_conflict, text })).sort((a, b) => compare(a.finding_id, b.finding_id));
}

export function packetSha256({ digest, manifest, openFindings }) {
  return sha256Hex(Buffer.from(canonicalJson({
    baseline_sha256: digest, files: manifest.files, open_findings: packetFindings(openFindings),
  })));
}

// short: bản gửi API rút gọn mã băm, vì bộ lọc trước khi gửi coi chuỗi hex dài là bí mật.
export function reviewPrompt({ projectId, digest, manifest, files, openFindings, focus, newId, short = false, accept = true, source = null }) {
  const baseline = (value) => evidenceBlock("plan_baseline", value, newId, { untrusted: true });
  const cut = (value) => (short && typeof value === "string" && /^[0-9a-f]{40,64}$/.test(value) ? value.slice(0, 12) : value);
  return [
    "Bạn là người rà độc lập K7, chỉ đọc. Không chạy mã, không dùng mạng, không sửa tệp.",
    "Chỉ rà bản chụp SHA-256 " + cut(digest) + " của dự án " + projectId + ".",
    ...(focus ? [FOCUS_PROMPT[focus]] : []),
    "Đối chiếu phạm vi với bản Hiểu ý. Kiểm tra rủi ro, kỹ thuật, kiểm thử, bảo mật, dữ liệu và giấy phép trong REPO_MAU.md nếu có.",
    ...(accept ? ["Ghi High nếu test_globs trùng allow của WO (WO xây sửa test nghiệm thu sẽ bị chặn) hoặc tiêu chí không phải hành vi kiểm được bằng node --test trong hộp cát không mạng, không có thư mục Git."] : ["Dự án này không đòi test nghiệm thu: đừng ghi lỗi vì thiếu hoặc yếu phần test nghiệm thu."]),
    ...(source ? ["Mã nguồn hiện tại nằm ở " + source + " (chỉ đọc). Phải mở các tệp liên quan ở đó trước khi kết luận."] : []),
    "Giai đoạn đang trình là " + manifest.phase + ". Đối chiếu từng tiêu chí của giai đoạn đó với mã nguồn hiện tại." + (accept ? " Ghi High nếu tiêu chí đã đạt sẵn (ví dụ giữ nguyên hàm cũ), vì mỗi ca nghiệm thu phải hỏng trước khi xây." : ""),
    "Với mỗi finding đang mở, nếu đã khắc phục hoặc phần bị nêu không còn trong bản này thì ghi đúng finding_id vào resolved kèm lý do và bằng chứng. Nếu chưa thì để nguyên.",
    "Chỉ ghi finding mới vào findings. Đặt scope_conflict là true nếu có mâu thuẫn với Hiểu ý, nêu điều khoản và bằng chứng.",
    "Trả về DUY NHẤT một đối tượng JSON theo mẫu, không thêm khóa. Mỗi mảng tối đa 50 mục, dùng [] khi trống.",
    '{"verdict":"FAIL","findings":[{"severity":"High","category":"tech","scope_conflict":false,"text":"…","evidence":"…"}],'
      + '"resolved":[{"finding_id":"F-12345678-1","reason":"…","evidence":"…"}]}',
    "Trích tên tệp tương đối và số dòng làm bằng chứng; không chép mã băm, đường dẫn máy hay chuỗi giống khóa.",
    "Câu text viết cho người không rành kỹ thuật: gọi bằng lời thường, không dùng tên trường trong plan.json.",
    "severity thuộc Critical|High|Medium|Low, category thuộc security|data|scope|tech|test|other.",
    "verdict là PASS hoặc FAIL. Phải FAIL nếu còn Critical, High, vấn đề bảo mật, dữ liệu hoặc mâu thuẫn phạm vi.",
    "text và evidence mỗi mục tối đa 500 ký tự, reason tối đa 250 ký tự; phần dài hơn bị cắt. evidence bắt buộc có nội dung trong resolved.",
    EVIDENCE_NOTICE,
    baseline(short ? JSON.stringify(manifest, (_key, value) => cut(value)) : canonicalJson(manifest)),
    ...files.toSorted((a, b) => compare(a.path, b.path)).map(({ path, bytes }) => baseline(path + "\n" + bytes.toString("utf8"))),
    evidenceBlock("audit_conclusion", canonicalJson(packetFindings(openFindings)), newId, { untrusted: true }),
  ].join("\n");
}

const LEVELS = ["Critical", "High", "Medium", "Low"];
const CATEGORIES = ["security", "data", "scope", "tech", "test", "other"];
const FINDING_KEYS = ["severity", "category", "scope_conflict", "text", "evidence"];
const RESOLVED_KEYS = ["finding_id", "reason", "evidence"];
const findingId = (id) => typeof id === "string" && /^F-[a-f0-9]{8}-[1-9][0-9]{0,2}$/.test(id);
const keys = (item, names) => item !== null && typeof item === "object" && Object.getPrototypeOf(item) === Object.prototype
  && Object.keys(item).length === names.length && names.every((name) => Object.hasOwn(item, name));
const wellFormedText = (value, empty = false) => typeof value === "string" && (empty || value.length > 0) && value.isWellFormed();
const validText = (value, max, empty = false) => wellFormedText(value, empty)
  && !/[\x00-\x08\x0b-\x1f\x7f-\x9f]/u.test(value) && Buffer.byteLength(value) <= max;

export function isBlocking({ severity, category, scope_conflict }) {
  return !["Medium", "Low"].includes(severity) || category === "security" || category === "data" || scope_conflict === true;
}

// Chỉ sổ đã ghi mới có ID do máy chủ gán.
export function validReviewReport({ verdict, findings, resolved }, { stored = false } = {}) {
  const names = stored ? [...FINDING_KEYS, "finding_id"] : FINDING_KEYS;
  return ["PASS", "FAIL"].includes(verdict)
    && Array.isArray(findings) && findings.length <= 50
    && Array.from(findings).every((f) => keys(f, names) && (!stored || findingId(f.finding_id))
      && LEVELS.includes(f.severity) && CATEGORIES.includes(f.category) && typeof f.scope_conflict === "boolean"
      && validText(f.text, 1000) && validText(f.evidence, 1000, true) && !(verdict === "PASS" && isBlocking(f)))
    && Array.isArray(resolved) && resolved.length <= 50
    && Array.from(resolved).every((r) => keys(r, RESOLVED_KEYS) && findingId(r.finding_id)
      && validText(r.reason, 500) && validText(r.evidence, 1000));
}

// JSON.parse giữ khóa trùng cuối cùng; báo cáo có khóa trùng là tự mâu thuẫn nên bị từ chối.
function hasDuplicateKeys(source) {
  const stack = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < source.length && source[j] !== '"') j += source[j] === "\\" ? 2 : 1;
      const raw = source.slice(i, j + 1);
      let k = j + 1;
      while (/\s/.test(source[k] ?? "")) k++;
      const top = stack.at(-1);
      if (source[k] === ":" && top instanceof Set) {
        const key = JSON.parse(raw);
        if (top.has(key)) return true;
        top.add(key);
      }
      i = j + 1;
      continue;
    }
    if (ch === "{") stack.push(new Set());
    else if (ch === "[") stack.push(null);
    else if (ch === "}" || ch === "]") stack.pop();
    i++;
  }
  return false;
}

// Người rà không đếm được byte (tiếng Việt 2–3 byte một chữ): câu dài thì cắt, không bỏ cả lượt rà. Không đụng verdict, mức hay loại.
function clip(value, max) {
  if (typeof value !== "string" || Buffer.byteLength(value) <= max) return value;
  let out = "", size = 3;
  for (const ch of value) {
    size += Buffer.byteLength(ch);
    if (size > max) break;
    out += ch;
  }
  return out + "…";
}
// Dòng thay cho câu bị bộ lọc của kho dự án chặn (scrubProjectText).
export const SCRUBBED = "[AO đã lọc một câu giống thông tin mật hoặc đường dẫn cấm]";
const resolutionText = (value, max, scrub) => clip(scrub(value).replaceAll(SCRUBBED, "").trim(), max);
const hasContent = /[\p{L}\p{N}]/u;
// Lọc câu gốc trước, cắt sau: cắt trước có thể làm đứt chuỗi cấm khiến bộ lọc không nhận ra.
const tidyRows = (rows, fields, scrub) => {
  if (!Array.isArray(rows)) return;
  for (const row of rows) for (const [key, max] of fields) {
    if (row && Object.hasOwn(row, key) && typeof row[key] === "string") row[key] = clip(scrub(row[key]), max);
  }
};

// part: báo cáo hỏng ở khâu nào, chỉ để ghi nhật ký.
export function parseReviewReport(text, { scrub = (value) => value } = {}) {
  const reject = (part) => { throw Object.assign(new Error("PLAN_K7_REPORT"), { part }); };
  if (typeof text !== "string") reject("khong co chu");
  let source = text.trim();
  if (/^```json\s/.test(source) && source.endsWith("```")) source = source.slice(7, -3);
  let report;
  try { report = JSON.parse(source); }
  catch { reject("khong phai mot JSON"); }
  if (hasDuplicateKeys(source)) reject("trung khoa");
  // FAIL phải nêu ít nhất một finding.
  if (report?.verdict === "FAIL" && Array.isArray(report.findings) && report.findings.length === 0) reject("FAIL khong neu loi");
  if (keys(report, ["verdict", "findings"])) report.resolved = [];
  if (!keys(report, ["verdict", "findings", "resolved"])) reject("sai khoa");
  if (!Array.isArray(report.resolved) || report.resolved.length > 50) reject("sai muc trong danh sach");
  const resolved = [];
  for (const row of report.resolved) {
    if (!keys(row, RESOLVED_KEYS) || !findingId(row.finding_id) || !wellFormedText(row.reason) || !wellFormedText(row.evidence)) {
      reject("sai muc trong danh sach");
    }
    const reason = resolutionText(row.reason, 500, scrub);
    const evidence = resolutionText(row.evidence, 1000, scrub);
    // Chỉ đóng finding khi cả hai chuỗi sẽ lưu còn chữ hoặc số.
    if (hasContent.test(reason) && hasContent.test(evidence)) resolved.push({ ...row, reason, evidence });
  }
  report.resolved = resolved;
  tidyRows(report.findings, [["text", 1000], ["evidence", 1000]], scrub);
  if (report.verdict === "PASS" && Array.isArray(report.findings) && report.findings.some((f) => f && isBlocking(f))) reject("PASS nhung con loi chan");
  if (!validReviewReport(report)) reject("sai muc trong danh sach");
  return report;
}

export function findingLedger(reports, { writerOf }) {
  const open = new Map();
  const closed = [];
  for (const { digest, vendor, resolved, findings } of reports) {
    const writer = writerOf(digest);
    if (writer && writer !== vendor) {
      for (const { finding_id, reason, evidence } of resolved) {
        const entry = open.get(finding_id);
        if (!entry || entry.digest === digest || !reason?.trim() || !evidence?.trim()) continue;
        open.delete(finding_id);
        closed.push(entry.finding);
      }
    }
    // ID đã có thì giữ bản đầu, không để dòng sau ghi đè hay hạ mức.
    for (const finding of findings) if (!open.has(finding.finding_id)) open.set(finding.finding_id, { digest, finding });
  }
  return { open: Array.from(open.values(), ({ finding }) => finding), closed };
}

// Gói mà một báo cáo phải khớp: bản chụp cùng finding còn mở NGAY TRƯỚC báo cáo đó. Tính cả finding do chính nó nêu
// thì PASS kèm một ghi chú Low không bao giờ được tính, trái II-B4 (Medium/Low chỉ theo dõi; cỡ Nhỏ rà một lượt).
export function packetsAsReviewed({ reports, digest, manifest, writerOf }) {
  return new Map(reports.map((report, index) => [report, report.digest === digest
    ? packetSha256({ digest, manifest, openFindings: findingLedger(reports.slice(0, index), { writerOf }).open }) : null]));
}

export function k8Gate({ digest, size, projectId, writerVendor, reports, openFindings, packets, provenVendors = PLAN_VENDORS }) {
  const required = requiredReviewers({ size, projectId });
  const candidates = reviewerCandidates({ writerVendor, projectId, provenVendors });
  const single = singleVendorReview({ size, projectId, writerVendor, provenVendors });
  const current = reports.filter((report) => report.digest === digest);
  const passed = new Set();
  for (const report of current) {
    const { vendor, verdict, packet_sha256, focus } = report, expected = packets.get(report);
    if (verdict === "PASS" && expected && packet_sha256 === expected && candidates.includes(vendor)) {
      // Một hãng: đếm trọng tâm, hai lượt cùng trọng tâm chỉ tính một.
      if (!single) passed.add(vendor);
      else if (REVIEW_FOCUS.includes(focus)) passed.add(focus);
    }
  }
  const reasons = [];
  if (!digest || !PLAN_VENDORS.includes(writerVendor) || passed.size < required) reasons.push("K7_NEED_REVIEWS");
  if (current.some((report) => report.verdict === "FAIL")) reasons.push("K7_FAIL");
  if (openFindings.some(isBlocking)) reasons.push("K7_BLOCKING_OPEN");
  if (current.some((report) => report.vendor === writerVendor)) reasons.push("K7_WRITER_REVIEW");
  return { ok: reasons.length === 0, reasons };
}
