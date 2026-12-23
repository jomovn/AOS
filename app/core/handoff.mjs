import { createHash } from "node:crypto";

export const HANDOFF_LIMIT = 128 * 1024;
const digest = (value) => createHash("sha256").update(value).digest("hex");
const DATA_CLASS_TEXT = new Map([
  ["PUBLIC", "Công khai"],
  ["INTERNAL_SANITIZED", "Nội bộ đã lọc"],
]);
export const WO_STATUS_TEXT = Object.freeze({
  draft: "Việc đã được ghi nhận.", running: "Việc đang chạy.", wait: "Việc đang chờ.",
  needs_owner: "Việc đang chờ bạn xử lý.", blocked: "Việc đang bị chặn.",
  stopped: "Việc đã dừng.", ready: "Việc đã rà đạt, chờ bạn duyệt.",
  ready_unreviewed: "Việc đã qua test, chưa rà (dự án đặt không rà), chờ bạn duyệt.",
  ready_backlog: "Việc đã rà, còn mục để sau và đang chờ bạn duyệt.",
  merged: "Việc đã hoàn tất.", discarded: "Việc đã được bỏ.",
  reverted: "Việc đã hoàn tác.", empty: "Việc đã kết thúc mà không có thay đổi.",
});
const STAGE_TEXT = new Map([
  ["init", "Khởi tạo"], ["planning", "Khảo sát/Lập kế hoạch"], ["design", "Thiết kế"],
  ["acceptance_tests", "Test nghiệm thu trước"], ["build", "Xây"], ["staging", "Môi trường thử nghiệm"],
  ["production", "Môi trường chính thức"], ["post_review", "Hậu kiểm"],
  ["Staging", "Môi trường thử nghiệm"], ["Production", "Môi trường chính thức"],
]);
for (const text of STAGE_TEXT.values()) STAGE_TEXT.set(text, text);
const DECISION_TEXT = new Map([
  ["approve-brief", "Duyệt đề bài"], ["duyệt brief", "Duyệt đề bài"], ["Duyệt đề bài", "Duyệt đề bài"],
  ["approve-spec", "Duyệt đặc tả"], ["duyệt spec", "Duyệt đặc tả"], ["Duyệt đặc tả", "Duyệt đặc tả"],
  ["approve-change", "Duyệt thay đổi"], ["Duyệt thay đổi", "Duyệt thay đổi"],
]);

export const stageText = (stage) => STAGE_TEXT.get(stage) ?? null;
export const decisionText = (action) => DECISION_TEXT.get(action) ?? "Đã ghi nhận xác nhận của chủ dự án.";

const ACTIVITY_TEXT = Object.freeze({
  wo: "Đã ghi nhận thay đổi công việc.", review: "Đã ghi nhận lượt rà soát.",
  quota: "Đã ghi nhận thay đổi hạn mức.", budget: "Đã ghi nhận thay đổi ngân sách.",
  question: "Đã ghi nhận câu hỏi.", error: "Đã ghi nhận lỗi.",
});

export function activityText(event) {
  if (!event.summary?.trim()) return "chưa có";
  if (event.kind === "decision") return decisionText(event.summary);
  if (event.kind === "stage") return "Chuyển sang giai đoạn " + (stageText(event.stage) ?? "chưa có") + ".";
  if (event.kind === "wo" && Object.hasOwn(WO_STATUS_TEXT, event.status)) return WO_STATUS_TEXT[event.status];
  return Object.hasOwn(ACTIVITY_TEXT, event.kind) ? ACTIVITY_TEXT[event.kind] : "chưa có";
}

export function buildHandoff(identity, { project = null, workOrders = null, events, decisions = null, stage }, isClean) {
  const dataClass = DATA_CLASS_TEXT.get(identity.data_class);
  if (!dataClass) return null;
  const recent = events?.slice(-30);
  const orders = workOrders?.slice(-30).map(({ title, status }) =>
    "- " + (title?.trim() ? title : "chưa có") + " · " + (Object.hasOwn(WO_STATUS_TEXT, status) ? WO_STATUS_TEXT[status] : "chưa có trạng thái"));
  const approved = decisions?.slice(-10).map(({ action }) => "- " + decisionText(action));
  const lines = [
    "# Bản bàn giao dự án",
    "",
    "Dự án " + (project?.name ?? identity.project_id),
    "Lớp dữ liệu " + dataClass,
    "Giai đoạn " + (stageText(stage) ?? "chưa có"),
    "Kế hoạch chưa có",
    "",
    "## Công việc",
    ...(orders?.length ? orders : [orders ? "Không có công việc đã xác minh." : "Dữ liệu công việc chưa có."]),
    "",
    "## Hoạt động gần đây",
    ...(recent?.length ? recent.map((event) => "- " + activityText(event))
      : [recent ? "Chưa có hoạt động đã ghi." : "Dữ liệu hoạt động chưa có."]),
    "",
    "## Quyết định gần đây",
    ...(approved?.length ? approved : [approved ? "Không có quyết định đã ghi." : "Dữ liệu quyết định chưa có."]),
    "",
  ];
  const text = lines.join("\n");
  const bytes = Buffer.from(text);
  if (bytes.length > HANDOFF_LIMIT || !isClean(text, HANDOFF_LIMIT)) return null;
  const metadata = {
    source_id: "project_store",
    ...identity,
    revision: digest(JSON.stringify([identity, project, workOrders, stage, null, events, decisions])),
    digest: digest(bytes),
  };
  return { bytes, metadata };
}

export function verifyHandoff(bytes, metadata, current) {
  if (!Buffer.isBuffer(bytes) || !metadata || !Buffer.isBuffer(current?.bytes)
      || !current.metadata || bytes.length > HANDOFF_LIMIT) return null;
  if (Object.keys(metadata).length !== Object.keys(current.metadata).length
      || Object.entries(current.metadata).some(([key, value]) => metadata[key] !== value)
      || digest(bytes) !== current.metadata.digest || !bytes.equals(current.bytes)) return null;
  return { text: current.bytes.toString("utf8"), ...current.metadata };
}
