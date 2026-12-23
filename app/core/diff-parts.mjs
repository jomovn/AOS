// A29 B6: chia thay đổi lớn thành nhiều phần cho người rà. Mỗi phần là một đoạn nguyên văn; ghép lại phải đúng bằng bản gốc.
const MIN_PART = 4 * 1024;
const bytes = (s) => Buffer.byteLength(s, "utf8");
const FILE = /^diff --git [^\r\n]*/gm;
const SAFE_PATH = /^[\w][\w./@+-]{0,199}$/;

const pathOf = (header) => {
  const path = / b\/([^"]+)$/.exec(header)?.[1] ?? "";
  return SAFE_PATH.test(path) ? path : "";
};

// Cắt theo tệp, rồi theo khối @@, rồi theo dòng; chỉ xuống mức sau khi mức trước vẫn quá cỡ.
function pieces(text, max, cuts = [/^(?=diff --git )/m, /^(?=@@ )/m, /(?<=\n)/]) {
  if (bytes(text) <= max) return [text];
  if (!cuts.length) return null;
  const out = [];
  for (const chunk of text.split(cuts[0])) {
    const got = pieces(chunk, max, cuts.slice(1));
    if (!got) return null;
    for (const piece of got) out.push(piece);
  }
  return out;
}

// Trả null khi không chia được: một dòng quá dài, quá số phần, hoặc lọc bí mật từng phần khác với lọc cả bản
// (chỗ cắt nằm giữa một khóa nhiều dòng). Khi đó người gọi giữ cách cũ là dừng vì quá cỡ.
export function splitDiff(text, { maxBytes, maxParts, redact = null }) {
  if (bytes(text) <= maxBytes) return [{ text, path: "" }];
  if (maxParts < 2 || maxBytes < MIN_PART || bytes(text) > maxBytes * maxParts) return null;
  const list = pieces(text, maxBytes);
  if (!list) return null;
  const parts = [];
  let size = 0;
  for (const piece of list) {
    const n = bytes(piece);
    if (!parts.length || size + n > maxBytes) { parts.push([]); size = 0; }
    parts.at(-1).push(piece);
    size += n;
  }
  if (parts.length > maxParts) return null;
  const texts = parts.map((p) => p.join(""));
  if (texts.join("") !== text) return null;
  if (redact && texts.map((t) => redact(t)).join("") !== redact(text)) return null;
  let last = "";
  return texts.map((t) => {
    const path = t.startsWith("diff --git ") ? "" : pathOf(last);
    last = (t.match(FILE) ?? [last]).at(-1);
    return { text: t, path };
  });
}

// Lời dặn cho người rà. Tên tệp lấy từ bài của người viết nên chỉ nhận tên có ký tự thường gặp.
export function partNote(parts, index) {
  const files = [...new Set(parts.flatMap((p) => p.text.match(FILE) ?? []).map(pathOf).filter(Boolean))];
  const shown = files.slice(0, 60), n = parts.length;
  return `Thay đổi này lớn nên AO chia làm ${n} phần để rà lần lượt trên cùng một commit; đây là phần ${index + 1}/${n}.`
    + (parts[index].path ? ` Phần này bắt đầu giữa tệp ${parts[index].path}.` : "")
    + (shown.length ? `\nCác tệp của cả thay đổi: ${shown.join(", ")}${files.length > shown.length ? ` và ${files.length - shown.length} tệp khác` : ""}.` : "")
    + (index + 1 < n
      ? "\nChỉ kết luận về nội dung của phần này. Không FAIL chỉ vì chưa thấy tệp hoặc test nằm ở phần khác."
      : "\nĐây là phần cuối: kết luận cả việc thiếu tệp hoặc thiếu test bắt buộc, dựa vào danh sách tệp ở trên.");
}
