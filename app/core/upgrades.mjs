import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import { atomicWrite } from "./dash.mjs";

export const RELEASES = [
  { label: "V1.21", date: "2026-12-20", features: ["Trang dự án hiển thị sức khỏe, công việc và chi phí API."] },
  { label: "V1.22", date: "2026-12-21", features: ["Lập kế hoạch theo 8 bước.", "Dùng repo mẫu để tham khảo khi lập kế hoạch."] },
  { label: "V1.22.1", date: "2026-12-21", features: ["Mở thẻ Kế hoạch nhanh hơn nhờ gộp và ghi nhớ lượt kiểm quyền thư mục."] },
  { label: "V1.23", date: "2026-12-21", features: [
    "Cho phép API viết code theo cài đặt từng dự án.",
    "Nút bật tắt cho API đọc các tệp có nhắc tên tệp nhạy cảm.",
    "Tự sao lưu trước mỗi lần cài và xem lịch sử nâng cấp trong Cài đặt chung.",
  ] },
  { label: "V1.24", date: "2026-12-21", features: [
    "Các luật của AO thành cài đặt theo từng dự án, có ba chế độ chọn nhanh.",
    "Tự chạy hết kế hoạch theo giấy ủy quyền; hết hạn mức gói thuê bao thì dùng tiền API nếu bạn cho phép.",
    "Tự đưa lên bản thử và bản chính, luôn sao lưu và thử khôi phục trước, quay lui được từ trang Phát hành.",
    "Tự chọn hãng AI được nhận dữ liệu kinh doanh, trang web và máy chủ MCP mà AI được dùng.",
  ] },
  { label: "V1.24.1", date: "2026-12-22", features: [
    "Chạy cả loạt: hết lượt rà mà chỉ còn lỗi vừa và nhẹ thì có thể ghi lỗi vào việc để sau rồi ghép và chạy tiếp (mục mới trong Luật của dự án, chế độ Tự động hết bật sẵn).",
    "Đọc đúng kết quả test có mã màu và nhiều lượt chạy; kế hoạch có rất nhiều góp ý vẫn gửi được cho AI.",
  ] },
  { label: "V1.25", date: "2026-12-22", features: [
    "Bản đồ code bật sẵn: người viết nhận danh sách hàm liên quan và quan hệ gọi nhau; chỗ chưa chắc có dấu ?. Ai đã tự tay tắt từ bản này thì giữ nguyên.",
    "Lệnh hỏi bản đồ cho mọi người dùng: tìm hàm, ai gọi, gọi tới đâu, sửa chỗ này ảnh hưởng gì (scripts/codemap.mjs).",
  ] },
  { label: "V1.25.1", date: "2026-12-22", features: [
    "Người rà cũng nhận bản đồ code quanh chỗ vừa sửa (nơi gọi và nơi được gọi); bước Lập kế hoạch nhận bản đồ của dự án. Cùng công tắc Bản đồ code.",
  ] },
  { label: "V1.25.2", date: "2026-12-22", features: [
    "Ghi số token vào, ra và cache của từng lượt AI, kèm việc, vai và có bản đồ code hay không. CLI không báo số thì ghi là không có số.",
  ] },
  { label: "V1.25.3", date: "2026-12-22", features: [
    "Tự động hết không còn kẹt vì trần lượt quá thấp; lượt hỏng do hết hạn mức hoặc lỗi máy không bị tính.",
    "Khi kẹt hoặc bị tệp lạ chặn, màn hình nêu đúng nguyên nhân. Lượt kế hoạch qua API cũng ghi số token.",
  ] },
  { label: "V1.26", date: "2026-12-22", features: [
    "Việc đang chạy có biểu tượng xoay và một dòng cho biết đang làm gì; người viết và người rà luôn kèm tên model và mức suy nghĩ.",
    "Việc Trưởng dự án đã giao hiện gọn ngay dưới tin nhắn, cập nhật trực tiếp, bấm Mở WO để xem.",
    "Model và chế độ có bảng model theo loại việc cho Gemini, Claude và Codex, sửa được; model bạn tự chọn thì giữ nguyên.",
  ] },
  { label: "V1.27", date: "2026-12-22", features: [
    "Tiền API của lượt làm rõ và rà kế hoạch được tính vào trần tiền của giấy ủy quyền, kể từ lúc ký. Hết trần thì AO không gọi thêm.",
    "Có nút Dừng cho việc bạn chạy tay và cho lượt lập kế hoạch; dự án đang có giấy ủy quyền thì giấy dừng theo.",
  ] },
  { label: "V1.28", date: "2026-12-22", features: [
    "Hai máy công ty chạy việc cùng lúc được, khi máy còn đủ bộ nhớ. Mặc định tắt: mỗi lúc chỉ một máy chạy. Bật ở Cài đặt chung, rồi mở lại AO.",
    "Máy phải chờ thì màn hình nêu lý do; giấy ủy quyền tự chạy tiếp khi tới lượt.",
    "Rà bằng API: lệnh kiểm tệp lỗi thoáng qua thì AO đọc lại một lần, không bỏ ngay lượt đã trả tiền.",
  ] },
  { label: "V1.28.1", date: "2026-12-22", features: [
    "App bị tắt ngang lúc Claude đang viết thì lần mở sau AO tự dọn thư mục rỗng Claude để lại, máy nhận việc mới được ngay.",
    "Chạy việc bị từ chối thì bấm lại ngay được, không còn báo đang bận.",
  ] },
];
const releaseFeatures = new Map(RELEASES.map(({ label, features }) => [label, features]));
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isText = (value) => typeof value === "string" && value.trim() !== "";
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
const isPath = (value) => isText(value) && !value.includes("\0");
const isUtc = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(value)
  && Number.isFinite(Date.parse(value));

function validItem(item) {
  if (!isObject(item)) return false;
  const { at, label, from_sha, to_sha, backup, source } = item;
  return isUtc(at)
    && (label === undefined || isText(label))
    && (from_sha === undefined || from_sha === null || isText(from_sha))
    && (to_sha === undefined || isText(to_sha))
    && (source === undefined || isText(source))
    && (backup === null || (isObject(backup) && isPath(backup.exe) && isPath(backup.data)
      && isCount(backup.files) && isCount(backup.bytes)));
}

function readHistory(file) {
  let stat;
  try { stat = lstatSync(file); }
  catch (error) {
    if (error.code === "ENOENT") return { v: 1, items: [] };
    throw error;
  }
  if (!stat.isFile()) throw new Error("UPGRADES_FILE");
  const doc = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(file)));
  if (!isObject(doc) || doc.v !== 1 || !Array.isArray(doc.items)) throw new Error("UPGRADES_FORMAT");
  return doc;
}

export function recordStart({ dataDir, label, now = () => new Date(), log = ({ msg }) => console.warn(msg) }) {
  try {
    const file = path.join(dataDir, "upgrades.json");
    const doc = readHistory(file);
    const latest = doc.items.at(-1);
    if (doc.items.length && !validItem(latest)) throw new Error("UPGRADES_ITEM");
    if (latest?.label === label) return;
    if (latest && latest.label === undefined) latest.label = label;
    else doc.items.push({ at: (typeof now === "function" ? now() : now).toISOString(), label, backup: null, source: "app" });
    atomicWrite(file, doc);
  } catch {
    const msg = "Không ghi được lịch sử nâng cấp (upgrades.json).";
    try { log({ level: "warn", source: "upgrades", msg }); }
    catch { console.warn(msg); }
  }
}

function existsAs(file, type) {
  if (!path.isAbsolute(file)) return false;
  try { return lstatSync(file)[type](); }
  catch { return false; }
}

export function listUpgrades({ dataDir }) {
  let doc;
  try { doc = readHistory(path.join(dataDir, "upgrades.json")); }
  catch { return []; }
  return doc.items.filter(validItem).reverse().sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .map(({ at, label, from_sha, to_sha, backup, source }) => ({
      at,
      ...(label !== undefined && { label }),
      ...(from_sha !== undefined && { from_sha }),
      ...(to_sha !== undefined && { to_sha }),
      ...(source !== undefined && { source }),
      features: [...(releaseFeatures.get(label) ?? [])],
      backup: backup === null ? null : {
        exe: backup.exe, data: backup.data, files: backup.files, bytes: backup.bytes,
        exists: existsAs(backup.exe, "isFile") && existsAs(backup.data, "isDirectory"),
      },
    }));
}
