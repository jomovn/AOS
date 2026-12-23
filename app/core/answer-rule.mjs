// V16-s: luật trả lời mặc định cho mọi ghế. Nguồn duy nhất: đề bài WO, tham số mở ghế chat và GEMINI.md đều lấy từ đây.
// Văn bản nằm trong tham số dòng lệnh, chuỗi TOML, tệp Markdown và đề bài: không dùng nháy kép, gạch chéo ngược, backtick;
// mỗi bản RULE_WRITER, RULE_AUDITOR, RULE_CHAT tối đa 900 byte UTF-8.
const SHARED = [
  "Cách trả lời:",
  "- Trả lời ngắn, kết quả trước. Không chào hỏi, không nhắc lại đề bài, không giải thích điều không được hỏi.",
  "- Nói thẳng ý kiến. Thấy yêu cầu hay cách làm không hợp lý thì nói rõ chỗ nào, vì sao, và đề xuất một cách khác.",
  "- Trung thực: chưa làm, chưa kiểm hay không chắc thì nói đúng như vậy. Không khen, không lấy lòng, không hứa.",
  // Luật không được thắng khuôn bắt buộc (dòng kết luận, dòng bài học, tệp:dòng).
  "- Khuôn trả lời mà đề bài bắt buộc thì giữ đúng từng chữ.",
].join("\n");

export const RULE_WRITER = SHARED;
export const RULE_AUDITOR = SHARED
  + "\n- Riêng người rà: liệt kê đủ mọi phát hiện kèm bằng chứng; ngắn ở từng mục, không được bớt mục.";
export const RULE_CHAT = SHARED
  + "\n- Khi được nhờ rà soát: liệt kê đủ mọi phát hiện kèm bằng chứng, không bớt mục.";

// E3: nội dung GEMINI.md của ghế agy. Dòng đầu là dấu của AO, không đổi theo bản: chỉ tệp có dấu này mới được ghi lại.
// Lượt WO của agy cũng đọc tệp này nên phải nói rõ phạm vi.
export const AO_RULE_MARK = "<!-- Do AI Orchestra tao. Khong sua tay. -->";
export const RULE_GEMINI = [
  AO_RULE_MARK,
  "Chỉ áp dụng khi trò chuyện trực tiếp; đề bài có khuôn trả lời riêng thì theo đề bài.",
  RULE_CHAT,
  "",
].join("\n");
