// A29-1. Bảng cài đặt luật và bản đang hiệu lực trong tiến trình. Tệp này không import gì để mọi mô-đun lõi đọc được.
// Mã khác hỏi luật qua các hàm ở đây; không tự so tên dự án, không tự đọc policy.json (policy.mjs lo việc lưu).
export const POLICY_VENDORS = Object.freeze(["anthropic", "openai", "google"]);
const freeze = (o) => Object.freeze({ ...o });
// Số: strict nói phía nào chặt hơn; zeroOff nghĩa là 0 tắt hẳn giới hạn.
const num = (group, label, { min, max, def, unit, strict = "min", zeroOff = false }, note) =>
  freeze({ type: "number", group, label, note, min, max, def, ao: def, unit, strict, zeroOff });
const choice = (group, label, def, options, note, ao = def) =>
  freeze({ type: "choice", group, label, note, def, ao, options: Object.freeze(options.map((o) => Object.freeze(o))) });

const PILOT_NOTE = "Chỉ có tác dụng khi bạn đã ký giấy ủy quyền Tự chạy hết cho dự án.";
// Mỗi dòng là một luật của dự án. `def` là giá trị cho dự án mới; `ao` là bộ giá trị nạp sẵn cho dự án xây chính AO của Owner.
export const PROJECT_POLICY = Object.freeze({
  ban_write: freeze({ type: "vendors", group: "Hãng AI", def: Object.freeze([]), ao: Object.freeze(["anthropic"]),
    label: "Hãng không được viết khi chạy cả loạt", note: "Bỏ trống thì hãng nào cũng viết được." }),
  ban_review: freeze({ type: "vendors", group: "Hãng AI", def: Object.freeze([]), ao: Object.freeze(["anthropic"]),
    label: "Hãng không được rà", note: "Áp cho rà kế hoạch và rà mã khi chạy cả loạt." }),
  need_vendors: freeze({ type: "vendors", group: "Hãng AI", def: Object.freeze([]), ao: Object.freeze(["openai", "google"]),
    label: "Hãng bắt buộc còn hạn mức mới chạy cả loạt", note: "Không chọn hãng nào thì chỉ cần hai hãng AI bất kỳ còn hạn mức." }),
  windows_report: freeze({ type: "bool", group: "Chạy cả loạt", def: false, ao: true,
    label: "Đòi báo cáo test Windows trước khi ghép cả loạt", note: "Dành cho dự án có test chạy trên Windows bằng công cụ của AO." }),
  protect_ao: freeze({ type: "bool", group: "Chạy cả loạt", def: false, ao: true,
    label: "Bảo vệ tệp lõi của AO khi chạy cả loạt", note: "Chỉ có tác dụng với kho mã của chính AO." }),
  auto_api: choice("Chạy cả loạt", "Dùng tiền API khi gói thuê bao hết hạn mức", "off", [["off", "Không dùng"], ["review", "API được rà"], ["write", "API được viết và rà"]],
    "Tiêu tiền trong khóa API, luôn nằm trong trần mỗi lượt và mỗi ngày. Hãng nào được viết, được rà thì theo mục API của dự án; mục đó áp cả cho việc bạn chạy lẻ."),
  reviewer_rule: choice("Rà mã", "Ai được rà bài của người viết", "other_vendor",
    [["other_vendor", "AI của hãng khác"], ["other_model", "Cùng hãng cũng được, phải khác model"], ["none", "Không rà"]],
    "Cùng hãng hay sót cùng một kiểu lỗi. Không rà thì mã chỉ qua test, AO ghi rõ \"chưa rà\" ở mọi nơi."),
  review_rounds: num("Rà mã", "Số lượt rà mỗi việc", { min: 1, max: 10, def: 3, unit: "lượt" },
    "Hết số lượt mà vẫn còn lỗi thì theo mục bên dưới. Số lần được trả lại việc cũng bằng số này."),
  review_parts: num("Rà mã", "Thay đổi lớn hơn 48 KB thì chia tối đa mấy phần để rà", { min: 1, max: 12, def: 4, unit: "phần" },
    "Mỗi phần tốn một lượt rà; chỉ tính là đã rà khi mọi phần đều đạt trên cùng một bản. 1 là không chia, việc sẽ dừng chờ bạn."),
  over_rounds: choice("Rà mã", "Hết lượt rà mà chỉ còn lỗi vừa và nhẹ", "pl", [["stop", "Dừng, chờ tôi"], ["pl", "Ghi lỗi để sau"]],
    "Chạy từng việc: Trưởng dự án xem rồi ghi để sau, bạn tự ghép. Chạy cả loạt: theo mục \"Việc hết lượt rà còn lỗi vừa và nhẹ\". Còn lỗi nặng thì luôn dừng."),
  turn_minutes: num("Rà mã", "Hạn giờ một lượt AI", { min: 0, max: 240, def: 0, unit: "phút", strict: "min" }, "0 là theo từng việc (thường 15 phút)."),
  auto_max_wos: num("Chạy cả loạt", "Số việc mỗi đợt", { min: 1, max: 200, def: 10, unit: "việc" }, "Số điền sẵn khi mở đợt, cũng là mức cao nhất được chọn."),
  auto_hours: num("Chạy cả loạt", "Số giờ mỗi đợt", { min: 1, max: 720, def: 8, unit: "giờ" }, "720 giờ (30 ngày) coi như chạy tới khi xong."),
  auto_fail_stop: num("Chạy cả loạt", "Dừng đợt sau số việc hỏng liên tiếp", { min: 0, max: 10, def: 2, unit: "việc", zeroOff: true }, "0 là không dừng."),
  auto_max_lines: num("Chạy cả loạt", "Số dòng đổi tối đa mỗi việc", { min: 10, max: 20_000, def: 600, unit: "dòng" }, "Việc đổi nhiều hơn thì không tự gom vào lô."),
  auto_max_files: num("Chạy cả loạt", "Số tệp đổi tối đa mỗi việc", { min: 2, max: 200, def: 20, unit: "tệp" }, ""),
  auto_tests: choice("Chạy cả loạt", "Test phải đạt trước khi vào lô", "all",
    [["all", "Bản cũ và bản mới, chạy đủ hai lần"], ["new", "Chỉ cần bản mới đạt"], ["none", "Không đòi, chỉ ghi vào báo cáo"]],
    "Không đòi test thì không có gì chứng minh việc đã xong. Dự án chưa có test phải chọn Không đòi mới chạy cả loạt được."),
  auto_test_keep: choice("Chạy cả loạt", "Việc làm giảm số test hoặc bỏ qua thêm test", "stop", [["stop", "Không cho vào lô"], ["warn", "Cho vào, ghi vào báo cáo"]],
    "AI có thể xóa test để cho đạt. AO đếm được từng ca của node --test; bộ test khác (jest, pytest…) AO không đếm được thì chọn Cho vào, ghi vào báo cáo để vẫn tự ghép."),
  auto_medium: choice("Chạy cả loạt", "Người rà cho đạt nhưng còn ghi lỗi vừa", "stop", [["stop", "Không cho vào lô"], ["allow", "Cho vào, ghi vào báo cáo"]], ""),
  auto_backlog: choice("Chạy cả loạt", "Việc hết lượt rà còn lỗi vừa và nhẹ", "wait", [["wait", "Dừng đợt, chờ tôi"], ["auto", "Ghi lỗi vào việc để sau, cho vào lô và chạy tiếp"]],
    "Chỉ có tác dụng khi mục \"Hết lượt rà mà chỉ còn lỗi vừa và nhẹ\" là Ghi lỗi để sau. Lỗi ghi lại nằm ở danh sách việc để sau của dự án."),
  auto_red: choice("Chạy cả loạt", "Việc đánh dấu rủi ro cao", "wait", [["wait", "Tôi tự chạy từng việc"], ["auto", "Cho chạy cả loạt"]], ""),
  auto_wide: choice("Chạy cả loạt", "Việc được sửa cả kho mã", "wait", [["wait", "Tôi tự chạy từng việc"], ["auto", "Cho chạy cả loạt"]], "Phạm vi rộng thì AI dễ sửa lan sang chỗ không liên quan."),
  hold_deps: choice("Tệp nhạy cảm", "Đổi gói phụ thuộc", "wait", [["wait", "Chờ tôi"], ["auto", "Tự làm, ghi vào báo cáo"]], "Gói lạ có thể chứa mã độc."),
  hold_tests: choice("Tệp nhạy cảm", "Sửa test có sẵn hoặc cấu hình test", "wait", [["wait", "Chờ tôi"], ["auto", "Tự làm, ghi vào báo cáo"]], "AI có thể sửa test cho đạt."),
  hold_auth: choice("Tệp nhạy cảm", "Mã đăng nhập, quyền, thanh toán", "wait", [["wait", "Chờ tôi"], ["auto", "Tự làm, ghi vào báo cáo"]], ""),
  ci_files: choice("Tệp nhạy cảm", "Tệp tự động kiểm tra và phát hành (CI), cấu hình bản chính", "deny", [["deny", "Cấm sửa"], ["wait", "Sửa được, chờ tôi trước khi vào lô"], ["auto", "Tự làm, ghi vào báo cáo"]],
    "Hỏng các tệp này thì không đưa bản mới lên được."),
  doc_files: choice("Tệp nhạy cảm", "Tài liệu thiết kế và kế hoạch của dự án", "deny", [["deny", "Cấm sửa"], ["wait", "Sửa được, chờ tôi trước khi vào lô"], ["auto", "Tự làm, ghi vào báo cáo"]],
    "AI đổi tài liệu này là đổi luật chơi của các lượt sau. Kế hoạch đã duyệt vẫn giữ nguyên bản đã chốt."),
  quota_floor: num("Hạn mức", "Ngừng dùng một hãng khi hạn mức còn dưới", { min: 0, max: 90, def: 20, unit: "%", strict: "max" }, "0 là dùng tới hết. Đợt theo kế hoạch lấy số đã duyệt trong kế hoạch."),
  quota_stale: choice("Hạn mức", "Số đo hạn mức đã cũ", "drop", [["drop", "Không dùng hãng đó cho tới khi đo lại được"], ["use", "Vẫn dùng số cũ"]],
    "Dùng số cũ thì có thể mở lượt khi đã hết hạn mức; AO sẽ đổi hãng sau khi lượt đó hỏng."),
  cli_proof: choice("Chạy cả loạt", "Phiên bản công cụ AI chưa có hồ sơ kiểm chứng", "block", [["block", "Không dùng cho tới khi có hồ sơ"], ["warn", "Vẫn dùng, chỉ cảnh báo"]],
    "Bản mới của công cụ có thể đổi cách chạy, cách tính tiền hoặc bỏ qua lệnh cấm vào mạng khi lập và rà kế hoạch."),
  overage_ack: choice("Chạy cả loạt", "Xác nhận tài khoản không tự chi thêm", "ticket", [["ticket", "Hỏi mỗi đợt"], ["project", "Hỏi một lần cho dự án"], ["none", "Không hỏi"]],
    "Tài khoản có gắn thẻ mà chưa tắt chi thêm ở trang của hãng thì có thể mất tiền thật."),
  merge_typed: choice("Ghép mã", "Khi bạn bấm ghép vào bản chính", "typed", [["typed", "Gõ lại mã hiện trên màn hình ghép"], ["button", "Chỉ hỏi lại một lần"]], "Ghép nhầm vẫn hoàn tác được."),
  secret_ask: choice("Soạn việc", "Tin nhắn có nhắc tới mật khẩu hoặc mã một lần", "ask", [["ask", "Hỏi lại trước khi gửi"], ["none", "Gửi luôn"]],
    "Khóa và mật khẩu thật vẫn luôn bị chặn, không tắt được."),
  need_plan: choice("Kế hoạch", "Việc phải nằm trong kế hoạch đã duyệt", "required", [["required", "Bắt buộc"], ["off", "Không cần, giao việc thẳng"]],
    "Không có kế hoạch thì AI dễ làm sai ý ngay từ đầu. Việc đã thuộc một kế hoạch vẫn theo kế hoạch đó."),
  plan_accept: choice("Kế hoạch", "Test nghiệm thu của kế hoạch", "required", [["required", "Phải trượt khi chưa có tính năng, phải đạt trước khi ghép"], ["off", "Không đòi"]],
    "Không đòi thì không có gì chứng minh việc làm đúng kế hoạch."),
  plan_reviewers: choice("Kế hoạch", "Số hãng rà kế hoạch", "auto", [["2", "Hai hãng"], ["auto", "Theo cỡ (kế hoạch Lớn cần hai hãng)"], ["1", "Một hãng"], ["0", "Không cần rà"]],
    "Không rà thì kế hoạch sai có thể lọt tới bước xây.", "1"),
  plan_turns: num("Kế hoạch", "Tổng số lượt AI để lập và rà kế hoạch", { min: 0, max: 60, def: 0, unit: "lượt" }, "0 là theo cỡ: Nhỏ 3, Vừa 6, Lớn 10."),
  plan_turn_pct: num("Kế hoạch", "Dừng đợt khi một hãng dùng hết phần này của trần lượt", { min: 0, max: 100, def: 80, unit: "%", zeroOff: true }, "0 là không dừng; báo cáo vẫn ghi số đã dùng."),
  plan_time_pct: num("Kế hoạch", "Dừng đợt khi quá thời gian ước tính", { min: 0, max: 1000, def: 130, unit: "%", zeroOff: true }, "0 là không dừng."),
  auto_design: choice("Tự chạy trọn kế hoạch", "Chốt Thiết kế từng giai đoạn", "you", [["you", "Bạn"], ["ao", "AO"]], PILOT_NOTE),
  auto_accept: choice("Tự chạy trọn kế hoạch", "Khóa bộ test nghiệm thu và chạy kiểm trượt, kiểm đạt", "you", [["you", "Bạn"], ["ao", "AO"]], PILOT_NOTE),
  auto_next: choice("Tự chạy trọn kế hoạch", "Mở giai đoạn kế tiếp", "you", [["you", "Bạn"], ["ao", "AO"]], PILOT_NOTE),
  auto_plan_change: choice("Tự chạy trọn kế hoạch", "Đổi kế hoạch trong phạm vi và ngân sách đã ký", "you", [["you", "Bạn"], ["ao", "AO"]],
    "Giao cho AO thì AO có thể hiểu sai ý bạn. Thêm phạm vi hoặc thêm tiền vẫn luôn hỏi bạn."),
  auto_merge_main: choice("Tự chạy trọn kế hoạch", "Ghép vào bản chính", "you", [["you", "Bạn"], ["ao", "AO, khi đủ các kiểm tra bạn đã chọn"]],
    "Lỗi có thể vào bản chính lúc không ai xem. Vẫn quay lại được."),
  auto_resume: choice("Tự chạy trọn kế hoạch", "Mở lại AO sau khi tắt", "manual", [["manual", "Bạn bấm Chạy tiếp"], ["auto", "Tự chạy tiếp"]], PILOT_NOTE),
  deploy_staging: choice("Đưa lên và đẩy mã", "Đưa lên bản thử", "ask", [["off", "Tắt"], ["ask", "Bạn bấm"], ["auto", "AO tự đưa lên"]],
    "Chưa ghim gói triển khai ở trang Phát hành thì không có gì chạy. AO tự đưa lên chỉ khi bạn đã ký giấy ủy quyền."),
  deploy_production: choice("Đưa lên và đẩy mã", "Đưa lên bản chính", "ask", [["off", "Tắt"], ["ask", "Bạn bấm"], ["auto", "AO tự đưa lên, có sao lưu và tự quay lui"]],
    "Lần nào cũng sao lưu và thử khôi phục trước. Có bản thử thì phải đạt ở bản thử trước."),
  rollback_unproven: choice("Đưa lên và đẩy mã", "Chưa chứng minh được bản cũ chạy lại được", "wait", [["wait", "Không đưa lên"], ["allow", "Vẫn đưa lên nếu đã thử được đường khôi phục cả dữ liệu"]],
    "Bản mới lên mà hỏng thì AO không tự quay lui được; bạn phải bấm khôi phục và có thể mất dữ liệu mới."),
  push: choice("Đưa lên và đẩy mã", "Đẩy mã lên kho ngoài máy (GitHub, GitLab)", "off", [["off", "Tắt"], ["after_merge", "Sau mỗi lần ghép"]],
    "Khai địa chỉ kho và khóa ở trang Phát hành."),
  biz_sub: freeze({ type: "vendors", group: "Dữ liệu và mạng", def: Object.freeze([]), ao: Object.freeze([]), open: true,
    label: "Gói thuê bao được nhận dữ liệu kinh doanh", note: "Chỉ áp cho dự án xếp loại Dữ liệu kinh doanh. AO không biết gói của bạn là cá nhân hay công ty: hãy tự xem điều khoản của hãng về việc dùng dữ liệu để huấn luyện." }),
  biz_api: freeze({ type: "vendors", group: "Dữ liệu và mạng", def: Object.freeze([]), ao: Object.freeze([]), open: true,
    only: Object.freeze(["anthropic", "openai"]), label: "Khóa API được nhận dữ liệu kinh doanh", note: "Chỉ áp cho dự án xếp loại Dữ liệu kinh doanh. Gemini chưa có đường API trong AO." }),
  net_hosts: freeze({ type: "lines", group: "Dữ liệu và mạng", def: Object.freeze([]), ao: Object.freeze([]), open: true, hint: "registry.npmjs.org",
    label: "Trang web AI được vào khi viết code", note: "Mỗi dòng một tên miền, ví dụ registry.npmjs.org. Thêm dấu chấm ở đầu để gồm cả tên miền con. Chỉ cổng 443. Người rà và ghế chat không được dùng." }),
  claude_shell: choice("Dữ liệu và mạng", "Claude chạy lệnh khi viết code", "off", [["off", "Chỉ lệnh đọc"], ["on", "Chạy trong hộp cát"]],
    "Bật thì Claude tự chạy được test và lệnh dựng của dự án, chỉ ghi trong thư mục việc. Codex đã chạy kiểu này sẵn. Tắt thì các trang web thêm ở trên không có tác dụng với Claude."),
  plan_web: choice("Dữ liệu và mạng", "Tìm web khi lập và rà kế hoạch", "off", [["off", "Khóa"], ["on", "Cho tìm"]],
    "Tìm qua dịch vụ tìm kiếm của chính hãng AI."),
  mcp_servers: freeze({ type: "lines", group: "Dữ liệu và mạng", def: Object.freeze([]), ao: Object.freeze([]), open: true, hint: "tailieu https://vidu.com/mcp viết",
    label: "Máy chủ MCP được dùng", note: "Mỗi dòng: tên, địa chỉ https, vai (viết, rà hoặc viết+rà). Chỉ máy chủ không cần đăng nhập; Claude và Codex dùng được, Gemini thì chưa." }),
  license_reuse: choice("Dữ liệu và mạng", "Kế hoạch dùng lại mã GPL, AGPL hoặc chưa rõ giấy phép", "block", [["block", "Chặn"], ["warn", "Chỉ cảnh báo"]],
    "Dùng lại mã GPL hoặc AGPL có thể buộc bạn công khai mã của mình. AO chỉ đọc lời khai trong kế hoạch, không dò mã chép."),
  turn_log: choice("Nhật ký", "Ghi nhật ký chi tiết từng lượt AI", "on", [["on", "Có"], ["off", "Không"]],
    "Tắt thì khó tìm lỗi. Biên nhận tối thiểu (ai làm, bản nào, tiền, đã kiểm gì) vẫn luôn ghi."),
  turn_log_days: num("Nhật ký", "Giữ nhật ký chi tiết", { min: 1, max: 365, def: 30, unit: "ngày", strict: "max" }, "Quá 200 MB thì nhật ký cũ nhất vẫn bị xóa trước."),
});
export const PROJECT_POLICY_KEYS = Object.freeze(Object.keys(PROJECT_POLICY));

// Mức rủi ro cao: đổi sang mức này phải gõ lại tên dự án (A29 H3).
export const RISKY_VALUES = Object.freeze({
  reviewer_rule: Object.freeze({ none: "Không rà: mã AI viết chỉ qua test rồi được ghép, không có AI nào khác kiểm lỗi." }),
  auto_tests: Object.freeze({ none: "Không đòi test: mã AI viết vào lô kể cả khi test trượt hoặc không có test." }),
  auto_red: Object.freeze({ auto: "Việc rủi ro cao sẽ chạy lúc không có ai xem." }),
  auto_backlog: Object.freeze({ auto: "Mã còn lỗi vừa và nhẹ được ghép lúc không có ai xem; lỗi nằm ở danh sách việc để sau." }),
  auto_wide: Object.freeze({ auto: "Việc được sửa cả kho mã sẽ chạy lúc không có ai xem." }),
  hold_deps: Object.freeze({ auto: "AI tự thêm hoặc đổi gói phụ thuộc, kể cả gói lạ." }),
  hold_tests: Object.freeze({ auto: "AI tự sửa test có sẵn, có thể sửa để cho đạt." }),
  hold_auth: Object.freeze({ auto: "AI tự sửa mã đăng nhập, quyền và thanh toán mà không hỏi." }),
  auto_merge_main: Object.freeze({ ao: "AO tự ghép mã vào bản chính lúc không có ai xem." }),
  deploy_production: Object.freeze({ auto: "AO tự đưa mã lên bản chính lúc không có ai xem. Trước đó luôn sao lưu và thử khôi phục." }),
  rollback_unproven: Object.freeze({ allow: "Được đưa lên cả khi AO không tự quay lui được. Bản mới lên mà hỏng thì bạn phải tự bấm khôi phục, có thể mất dữ liệu mới." }),
  push: Object.freeze({ after_merge: "Mã của dự án được gửi ra kho ngoài máy sau mỗi lần ghép." }),
  biz_sub: Object.freeze({ "*": "Dữ liệu kinh doanh của dự án được gửi tới hãng AI qua gói thuê bao. Đã gửi thì không lấy lại được." }),
  biz_api: Object.freeze({ "*": "Dữ liệu kinh doanh của dự án được gửi tới hãng AI qua khóa API. Đã gửi thì không lấy lại được." }),
  net_hosts: Object.freeze({ "*": "AI viết code vào được các trang bạn thêm. Trang lạ có thể cài lệnh vào AI hoặc nhận mã của dự án." }),
  plan_web: Object.freeze({ on: "AI tìm web khi lập kế hoạch. Trang lạ có thể cài lệnh vào AI, từ khóa tìm có thể lộ ý tưởng của bạn." }),
  mcp_servers: Object.freeze({ "*": "Máy chủ MCP bạn thêm đọc được những gì AI gửi tới và trả lời thẳng vào AI." }),
  license_reuse: Object.freeze({ warn: "Kế hoạch được dùng lại mã GPL, AGPL hoặc chưa rõ giấy phép. Rủi ro pháp lý do bạn chịu." }),
  ci_files: Object.freeze({ wait: "AI được sửa tệp CI và triển khai.", auto: "AI tự sửa tệp CI và triển khai mà không hỏi." }),
  doc_files: Object.freeze({ wait: "AI được sửa tài liệu kiến trúc và kế hoạch.", auto: "AI tự sửa tài liệu kiến trúc và kế hoạch mà không hỏi." }),
});
// Mục dạng danh sách mở thêm quyền: chỉ thêm dòng mới là rủi ro, bớt đi thì không.
export const riskyChange = (key, from, to) => Object.hasOwn(RISKY_VALUES, key)
  && (Array.isArray(to) ? to.some((v) => !from.includes(v)) : from !== to && Object.hasOwn(RISKY_VALUES[key], to));

// Ba chế độ có sẵn (C20): chỉ đặt các mục dưới đây, mục khác giữ nguyên. Người dùng vẫn đổi riêng từng mục được.
const PRESET_BASE = Object.freeze({
  auto_design: "you", auto_accept: "you", auto_next: "you", auto_plan_change: "you", auto_merge_main: "you", auto_resume: "manual",
  auto_red: "wait", auto_wide: "wait", auto_medium: "stop", auto_backlog: "wait", over_rounds: "pl", auto_test_keep: "stop", hold_deps: "wait", hold_tests: "wait", hold_auth: "wait",
  deploy_staging: "ask", deploy_production: "ask", auto_api: "off", overage_ack: "ticket", reviewer_rule: "other_vendor",
  plan_turns: 0,
});
const SELF_RUN = Object.freeze({ ...PRESET_BASE, auto_design: "ao", auto_accept: "ao", auto_next: "ao", auto_merge_main: "ao", auto_resume: "auto", deploy_staging: "auto",
  // Tự chạy mà chỉ có 3 lượt thì người rà chê một lần là đứng (dùng thử staging).
  auto_api: "write", overage_ack: "project", plan_turns: 12 });
export const POLICY_PRESETS = Object.freeze([
  freeze({ id: "step", label: "Từng bước", note: "Mọi chốt đều chờ bạn. Hết hạn mức thì dừng.", values: PRESET_BASE }),
  freeze({ id: "self", label: "Tự chạy, tôi chốt", note: "AO tự đi qua các chốt giữa chừng và tự ghép. Việc rủi ro cao, tệp nhạy cảm và đổi kế hoạch vẫn chờ bạn. Hết hạn mức thì dùng tiền API trong trần.",
    values: SELF_RUN }),
  freeze({ id: "auto", label: "Tự động hết", note: "Bạn ký một lần rồi nhận kết quả cuối. AO tự đưa lên bản chính (có sao lưu, hỏng thì tự quay lui) khi đã ghim gói triển khai; tự làm cả việc rủi ro cao, gói phụ thuộc, test và mã đăng nhập, ghi lại trong báo cáo. Tệp CI và tài liệu kiến trúc vẫn theo cài đặt riêng.",
    values: Object.freeze({ ...SELF_RUN, auto_plan_change: "ao", auto_red: "auto", auto_wide: "auto", auto_medium: "allow", auto_backlog: "auto", auto_test_keep: "warn", deploy_production: "auto",
      hold_deps: "auto", hold_tests: "auto", hold_auth: "auto" }) }),
]);

const preset = (field) => Object.freeze(Object.fromEntries(Object.entries(PROJECT_POLICY).map(([k, s]) => [k, s[field]])));
export const DEFAULT_PROJECT_POLICY = preset("def");
export const AO_PROJECT_POLICY = preset("ao");

export const LEGACY_PRIVATE_NAMES = Object.freeze(["PRIVATE-A", "PRIVATE-B"]);
export const LEGACY_PRIVATE_DRIVES = Object.freeze(["H"]);

const PRIVATE_NAME_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,62}[A-Za-z0-9])?$/;
const DRIVE_RE = /^[A-Z]$/;
const bad = () => { throw Object.assign(new Error("POLICY_BODY"), { code: "POLICY_BODY" }); };
const uniq = (list) => [...new Set(list)];

// Tên miền thật, đuôi là chữ nên không bao giờ là địa chỉ IP; cả một đuôi như ".com" thì từ chối.
const HOST_LINE_RE = /^\.?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/;
const hostLine = (value) => {
  const host = value.trim().toLowerCase();
  return HOST_LINE_RE.test(host) && host.length <= 253 && !/\.(?:local|localhost|internal|home|lan)$/.test(host) ? host : bad();
};
const MCP_ROLES = Object.freeze({ "viết": "coder", "viet": "coder", coder: "coder", "rà": "auditor", ra: "auditor", auditor: "auditor" });
const mcpLine = (value) => {
  const [name, address, roles = "coder", ...rest] = value.trim().split(/\s+/);
  let url;
  try { url = new URL(address); } catch { bad(); }
  const picked = uniq(roles.toLowerCase().split(/[+,]/).map((r) => MCP_ROLES[r.normalize("NFC")] ?? bad())).sort().reverse();
  if (rest.length || !/^[a-z0-9]{1,24}$/.test(name) || url.protocol !== "https:" || url.port || url.username || url.password || url.search || url.hash) bad();
  hostLine(url.hostname);
  if (!/^[A-Za-z0-9._~\/-]*$/.test(url.pathname)) bad();
  return `${name} ${url.href} ${picked.join("+")}`;
};

export function normalizeProjectValue(key, value) {
  if (!Object.hasOwn(PROJECT_POLICY, key)) bad();
  if (PROJECT_POLICY[key].type === "bool") return typeof value === "boolean" ? value : bad();
  if (PROJECT_POLICY[key].type === "number") {
    const { min, max } = PROJECT_POLICY[key];
    return Number.isSafeInteger(value) && value >= min && value <= max ? value : bad();
  }
  if (PROJECT_POLICY[key].type === "choice") return PROJECT_POLICY[key].options.some(([v]) => v === value) ? value : bad();
  if (PROJECT_POLICY[key].type === "lines") {
    if (!Array.isArray(value) || value.length > 20 || value.some((v) => typeof v !== "string" || v.length > 300)) bad();
    return uniq(value.map(key === "mcp_servers" ? mcpLine : hostLine)).sort();
  }
  if (!Array.isArray(value) || value.some((v) => !POLICY_VENDORS.includes(v))) bad();
  return POLICY_VENDORS.filter((v) => value.includes(v));
}

// Số ngày một lời xác nhận "không trả thêm" còn hiệu lực: gói thuê bao và API. 0 là chỉ nhắc, không chặn (A29 B11).
export const DEFAULT_BILLING = Object.freeze({ sub_days: 30, api_days: 7 });
export function normalizeBilling(value) {
  if (value === null || typeof value !== "object" || Object.keys(value).sort().join() !== "api_days,sub_days"
      || Object.values(value).some((n) => !Number.isSafeInteger(n) || n < 0 || n > 365)) bad();
  return { sub_days: value.sub_days, api_days: value.api_days };
}

export function normalizePrivateNames(value) {
  if (!Array.isArray(value) || value.length > 50 || value.some((v) => typeof v !== "string" || !PRIVATE_NAME_RE.test(v))) bad();
  return uniq(value);
}

export function normalizePrivateDrives(value) {
  if (!Array.isArray(value) || value.some((v) => typeof v !== "string" || !DRIVE_RE.test(v))) bad();
  return uniq(value).sort();
}

// Hai dự án trùng tên ở hai máy: lấy mức chặt hơn. Lựa chọn xếp từ chặt tới nới.
export function stricterValue(key, a, b) {
  const { type, options, strict, zeroOff, open } = PROJECT_POLICY[key];
  if (open) return a.filter((v) => b.includes(v));
  if (type === "number") {
    if (zeroOff && (a === 0 || b === 0)) return a || b;
    return strict === "max" ? Math.max(a, b) : Math.min(a, b);
  }
  if (type === "vendors") return uniq([...a, ...b]);
  if (type === "choice") return options.find(([v]) => v === a || v === b)[0];
  return a || b;
}

// Hai mục đá nhau thì vẫn lưu được, nhưng phải nói trước việc sẽ dừng ở đâu (A29 H7).
export function policyConflicts(values) {
  const out = [];
  const writers = POLICY_VENDORS.filter((v) => !values.ban_write.includes(v));
  const reviewers = POLICY_VENDORS.filter((v) => !values.ban_review.includes(v));
  if (!writers.length) out.push({ keys: ["ban_write"], message: "Cấm cả ba hãng viết thì không chạy cả loạt được." });
  const reviewed = values.reviewer_rule !== "none";
  if (!reviewers.length && reviewed) out.push({ keys: ["ban_review"], message: "Cấm cả ba hãng rà thì không rà được kế hoạch và mã." });
  if (values.reviewer_rule === "other_vendor" && writers.length && reviewers.length && !writers.some((w) => reviewers.some((r) => r !== w))) {
    out.push({ keys: ["ban_write", "ban_review"], message: "Chỉ còn một hãng vừa viết vừa rà. Người rà phải khác hãng người viết nên chạy cả loạt sẽ dừng." });
  }
  if (values.auto_tests === "none" && values.reviewer_rule === "none") {
    out.push({ keys: ["auto_tests", "reviewer_rule"], message: "Không đòi test và cũng không rà thì không có gì kiểm mã AI viết trước khi vào lô." });
  }
  if (values.auto_tests !== "all" && values.auto_test_keep === "stop") {
    out.push({ keys: ["auto_tests", "auto_test_keep"], message: "Không đòi test bản cũ thì AO không đếm được số test đã giảm hay chưa, nên mục giữ số test không có tác dụng." });
  }
  // Hãng bắt buộc phải làm được ít nhất một vai, nếu không thì không bao giờ đủ điều kiện.
  const dead = values.need_vendors.filter((v) => values.ban_write.includes(v) && values.ban_review.includes(v));
  if (dead.length) out.push({ keys: ["need_vendors", "ban_write", "ban_review"], message: "Có hãng vừa bắt buộc phải có, vừa bị cấm cả viết lẫn rà." });
  return out;
}

// --- Bản đang hiệu lực ---
// Chưa nạp gì (mô-đun gọi lẻ, chưa qua createApp) thì giữ đúng cách chạy V1.23: chỉ dự án tên "orchestra" có luật AO.
const LEGACY = Object.freeze({
  projects: (name) => (name === "orchestra" ? AO_PROJECT_POLICY : DEFAULT_PROJECT_POLICY),
  privateNames: LEGACY_PRIVATE_NAMES,
  privateDrives: LEGACY_PRIVATE_DRIVES,
  baseRules: null,
  billing: DEFAULT_BILLING,
  reviewRelaxed: false,
  bizBlocked: () => [],
});
let active = LEGACY;
const listeners = new Set();

export function activatePolicy(next = null) {
  active = next ? Object.freeze({ ...LEGACY, ...next }) : LEGACY;
  for (const fn of listeners) fn();
}
export const onPolicyChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

export const projectPolicy = (project) => active.projects(typeof project === "string" ? project : "");
export const privateNames = () => active.privateNames;
export const privateDrives = () => active.privateDrives;
export const baseRulesOverride = () => active.baseRules;

// Kênh API trong đợt chạy cả loạt: need là "review" hoặc "write".
export const autoApiAllows = (project, need) => {
  const mode = projectPolicy(project).auto_api;
  return mode === "write" || (mode === "review" && need === "review");
};

export const writerBanned = (project, vendors) => {
  const ban = projectPolicy(project).ban_write;
  return ban.length > 0 && [vendors].flat().some((v) => ban.includes(v));
};
export const reviewerBanned = (project, vendors) => {
  const ban = projectPolicy(project).ban_review;
  return ban.length > 0 && [vendors].flat().some((v) => ban.includes(v));
};
// Có ít nhất một dự án nới mức người rà: màn Vai trò được lưu hai vai cùng hãng, dự án chưa nới vẫn bị chặn lúc chạy.
export const reviewRelaxed = () => active.reviewRelaxed;
export const reviewerRule = (project) => projectPolicy(project).reviewer_rule;

// Tên model bỏ mức suy nghĩ và hậu tố; không rõ tên, hoặc tên này chỉ là cách gọi ngắn của tên kia ("opus") thì coi là cùng model.
const modelKey = (m) => (typeof m === "string" ? m.trim().toLowerCase().replace(/\[[^\]]*\]$/, "").replace(/(?:-(?:low|medium|high|xhigh|max|thinking|latest))+$/, "") : "");
export function sameModel(a, b) {
  const x = modelKey(a), y = modelKey(b);
  if (!x || !y) return true;
  const [short, long] = [x.split("-"), y.split("-")].sort((p, q) => p.length - q.length);
  return short.every((part) => long.includes(part));
}
// Một câu trả lời chung cho mọi cổng: người rà này có trùng với người đã viết không. seats: [{ vendors, model }] của các lượt viết.
export function reviewerConflict(rule, { vendor, model, writers, seats = [] }) {
  if (rule === "none" || !writers.includes(vendor)) return false;
  if (rule !== "other_model") return true;
  const mine = seats.filter((s) => s.vendors.includes(vendor));
  return !mine.length || mine.some((s) => sameModel(s.model, model));
}
// Có ghép được ít nhất một người viết với một người rà theo mức của dự án không. Mỗi ghế: { vendors, model }.
export const reviewPairOk = (project, writers, reviewers) => {
  const rule = reviewerRule(project);
  if (rule === "none") return writers.length > 0;
  return writers.some((w) => reviewers.some((r) => !reviewerConflict(rule, { vendor: r.vendors[0], model: r.model, writers: w.vendors, seats: [w] })));
};
export const planTurnRule = (project) => {
  const { plan_reviewers: reviewers, plan_turns: turns } = projectPolicy(project);
  return { reviewers, turns };
};
// C9: hãng không được nhận dữ liệu của dự án này theo đường "sub" (gói thuê bao) hoặc "api".
export const bizBlocked = (project, route) => active.bizBlocked(project, route);
export const billingDays = (kind) => active.billing[kind];
