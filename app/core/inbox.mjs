// V1.2-A (AO-02): đưa file từ Windows vào ghế máy công ty. Kiểm trước khi chép: lớp dữ liệu Owner xác nhận, tên, loại, cỡ,
// tên file cấm và mẫu khóa bí mật. Chỉ chép vào /home/seat/work/inbox/ của distro app quản lý, dưới user ghế, nội dung qua stdin.
import { SECRET_PATTERNS } from "./profiles.mjs";
// Trùng EMBEDDED_CLASS của app.mjs (không import để tránh vòng phụ thuộc); test kiểm hai giá trị bằng nhau.
export const EMBEDDED_CLASS = "INTERNAL_SANITIZED";

export const INBOX_DIR = "/home/seat/work/inbox";
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_INBOX_FILES = 200;
// Loại file cho phép: văn bản và ảnh/PDF để AI đọc. Không nhận file chạy được, nén, hay khóa.
export const TEXT_EXT = ["txt", "md", "csv", "tsv", "json", "log", "patch", "diff", "yaml", "yml", "xml", "html", "htm", "sql", "js", "mjs", "ts", "py", "ps1", "sh", "css"];
export const BINARY_EXT = ["pdf", "png", "jpg", "jpeg", "gif", "webp"];
// Tên file cấm (như bộ lọc đường dẫn): .env, khóa, chứng chỉ, kho bí mật.
const FORBIDDEN_NAME = /(^|\.)env($|\.)|\.(pem|pfx|p12|key|kdbx|ppk|crt|cer)$|^id_(rsa|ed25519|ecdsa|dsa)|credential|secret|password|token/i;
// Chỉ các mẫu khóa cụ thể (bỏ mẫu chung "chuỗi 40+ ký tự" và "token: x" vì khớp nhầm hash và tài liệu).
const KEY_PATTERNS = SECRET_PATTERNS.slice(0, 9);
// Chữ ký đầu file để chặn đổi đuôi (ví dụ exe đổi tên thành .txt).
const MAGIC = { pdf: [0x25, 0x50, 0x44, 0x46], png: [0x89, 0x50, 0x4e, 0x47], jpg: [0xff, 0xd8, 0xff], jpeg: [0xff, 0xd8, 0xff], gif: [0x47, 0x49, 0x46, 0x38], webp: [0x52, 0x49, 0x46, 0x46] };

export function checkInboxFile({ name, data, attest_class }) {
  const err = (code, message) => ({ ok: false, code, message });
  if (attest_class !== EMBEDDED_CLASS) return err("DATA_CLASS", `Can xac nhan du lieu la ${EMBEDDED_CLASS} (noi bo da lam sach)`);
  if (typeof name !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._ -]{0,99}$/.test(name) || name.includes("..")) return err("FILE_NAME", "Ten file chi gom chu, so, dau cham, gach, cach; toi da 100 ky tu");
  if (FORBIDDEN_NAME.test(name)) return err("FILE_FORBIDDEN", "Ten file giong file bi mat (.env, khoa, chung chi, mat khau)");
  const ext = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
  const isText = TEXT_EXT.includes(ext), isBin = BINARY_EXT.includes(ext);
  if (!isText && !isBin) return err("FILE_TYPE", `Loai file khong cho phep (.${ext || "?"}). Cho phep: ${[...TEXT_EXT, ...BINARY_EXT].join(", ")}`);
  if (!Buffer.isBuffer(data) || data.length === 0) return err("FILE_EMPTY", "File rong");
  if (data.length > MAX_FILE_BYTES) return err("FILE_SIZE", `File qua lon (toi da ${MAX_FILE_BYTES / 1024 / 1024} MB)`);
  if (isBin) {
    const m = MAGIC[ext];
    if (m && !m.every((b, i) => data[i] === b)) return err("FILE_MAGIC", `Noi dung khong phai file .${ext} that`);
    // G5-03: RIFF chỉ là vỏ; WebP thật có "WEBP" ở byte 8..11. Chỉ kiểm chữ ký đầu file, không kiểm cấu trúc bên trong.
    if (ext === "webp" && data.subarray(8, 12).toString("latin1") !== "WEBP") return err("FILE_MAGIC", "Noi dung khong phai file .webp that");
  } else {
    if (data.includes(0)) return err("FILE_BINARY", "File van ban chua byte nhi phan");
    // G5-03: văn bản phải là UTF-8 hợp lệ (giải mã nghiêm ngặt), để việc dò mẫu khóa đọc đúng nội dung.
    let text; try { text = new TextDecoder("utf-8", { fatal: true }).decode(data); } catch { return err("FILE_ENCODING", "File van ban phai la UTF-8"); }
    const hit = KEY_PATTERNS.find((re) => re.test(text));
    if (hit) return err("FILE_SECRET", "File co chuoi giong khoa API / khoa rieng; xoa truoc khi dua vao ghe");
  }
  return { ok: true, ext, kind: isText ? "text" : "binary", bytes: data.length };
}
