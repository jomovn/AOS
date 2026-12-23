// A29 E1. Thẻ "Tự chạy hết": ký giấy ủy quyền một lần, xem AO đang ở bước nào, Dừng để thu hồi.
export const DELEGATION_VI = Object.freeze({
  auto_design: "chốt Thiết kế từng giai đoạn", auto_accept: "khóa bộ test nghiệm thu, chạy kiểm trượt và kiểm đạt",
  auto_next: "mở giai đoạn kế tiếp", auto_plan_change: "đổi kế hoạch trong phạm vi đã ký",
  auto_merge_main: "ghép vào bản chính", auto_resume: "tự chạy tiếp khi mở lại AO",
  deploy_staging: "đưa lên bản thử", deploy_production: "đưa lên bản chính: sao lưu trước, bản mới hỏng thì quay lui nếu an toàn, chưa rõ thì dừng và báo bạn",
});
export const STEP_VI = Object.freeze({
  signed: "Bạn đã ký giấy ủy quyền", resumed: "Bạn cho chạy tiếp", stopped: "Đã dừng", done: "Đã xong toàn bộ", app_restarted: "AO vừa mở lại, chờ bạn",
  wait: "Chờ bạn", step_failed: "Một bước chưa làm được", design: "AO đã chốt Thiết kế", accept_create: "Đã tạo việc viết test nghiệm thu",
  accept_pin: "Đã khóa bộ test nghiệm thu", accept_red: "Bộ test trượt đúng như mong đợi khi chưa có tính năng", accept_green: "Bộ test nghiệm thu đạt trên bản chính",
  accept_merge: "Đã ghép bộ test vào bản chính", build_create: "Đã tạo việc xây", run_wo: "Đã cho chạy một việc", start_ticket: "Đã mở một đợt chạy cả loạt",
  resume_ticket: "Đợt chạy đã chạy tiếp", merge_ticket: "Đã ghép cả đợt vào bản chính", close_ticket: "Đã đóng đợt không có gì để ghép",
  plan_write: "Đã viết phần kế hoạch của giai đoạn kế tiếp", plan_review: "Đã rà kế hoạch", plan_approve: "AO đã duyệt kế hoạch của giai đoạn kế tiếp",
  deploy: "Đã đưa bản mới lên, xem ở thẻ Phát hành",
});
// Câu cho người dùng: đang chờ gì và làm gì để đi tiếp.
export const WAIT_VI = Object.freeze({
  quota: "Hết hạn mức AI, AO tự chạy tiếp khi hạn mức làm mới.", no_seat: "Chưa có AI nào sẵn sàng (hết hạn mức, chưa đăng nhập, hoặc dự án chưa cho hãng API nào rà), AO tự thử lại sau 15 phút.",
  auto_design: "Chờ bạn chốt Thiết kế ở thẻ Kế hoạch.", auto_accept: "Chờ bạn xử lý bước Test nghiệm thu ở thẻ Kế hoạch.",
  auto_merge_main: "Đã làm xong phần này, chờ bạn ghép vào bản chính.", auto_next: "Giai đoạn đã xong, chờ bạn mở giai đoạn kế tiếp ở thẻ Kế hoạch.",
  auto_plan_change: "Kế hoạch mới khác bản đã ký, chờ bạn duyệt ở thẻ Kế hoạch.", scope: "Kế hoạch mới đụng tới tệp ngoài phạm vi đã ký, chờ bạn duyệt ở thẻ Kế hoạch.",
  plan_draft: "Có bản kế hoạch mới chưa duyệt, chờ bạn xem ở thẻ Kế hoạch.", approve_plan: "Chưa có kế hoạch được duyệt.", plan_unreadable: "Chưa đọc được trạng thái kế hoạch.",
  plan_order: "Kế hoạch bắt một việc của giai đoạn này chờ một việc không có trong giai đoạn. Mở thẻ Kế hoạch, bấm Viết lại kế hoạch.",
  other_ticket: "Đang có một đợt chạy khác do bạn mở, gồm việc ngoài giấy này. Ghép hoặc đóng đợt đó thì AO đi tiếp.",
  machine_busy: "Máy công ty khác đang chạy việc, AO tự chạy tiếp khi máy đó xong.", low_ram: "Máy tính còn ít bộ nhớ, AO tự chạy tiếp khi đủ.", measuring: "Đang đo bộ nhớ, AO tự chạy tiếp sau vài giây.",
  no_money: "Đã dùng hết số tiền API bạn cho. Thêm tiền thì AO đi tiếp.",
  wo_needs_you: "Có việc cần bạn xem trong danh sách việc.", waiting_owner: "Có việc đang chờ bạn quyết trong danh sách việc.",
  stuck: "Còn việc AO đã thử hai lần mà chưa xong. Mở danh sách việc để sửa đề bài hoặc bỏ việc đó.", deadline: "Đã hết thời hạn bạn cho. Thêm giờ rồi bấm Chạy tiếp.",
  failed: "Một bước hỏng ba lần nên AO dừng để hỏi bạn.", no_progress: "AO làm lại một bước nhiều lần mà không tiến thêm nên dừng để hỏi bạn.",
  stopped: "Bạn đã dừng. Giấy ủy quyền không còn hiệu lực cho tới khi bạn bấm Chạy tiếp.", app_restarted: "AO vừa được mở lại. Bấm Chạy tiếp để đi tiếp.",
});
const ERROR_VI = Object.freeze({
  MANDATE_CONFIRM: "Bạn chưa gõ đúng tên dự án.", MANDATE_NEED_PLAN: "Dự án này chưa có kế hoạch được duyệt.", MANDATE_ACTIVE: "Dự án đang tự chạy rồi.",
  MANDATE_BODY: "Có ô chưa đúng. Kiểm lại mục tiêu, số tiền và số giờ.", MANDATE_WOS: "Danh sách việc vừa thay đổi. Mở lại hộp này rồi chọn lại.",
  MANDATE_DEADLINE: "Đã hết thời hạn. Nhập thêm số giờ rồi chạy tiếp.", MANDATE_FILE: "Không đọc được tệp giấy ủy quyền nên AO không tự chạy.",
  MANDATE_CHANGED: "Cài đặt của dự án vừa đổi. Đóng hộp này rồi mở lại để xem đúng những gì AO được tự làm.",
  MANDATE_NONE: "Dự án này chưa có giấy ủy quyền.",
});
const STATUS_VI = { active: "Đang tự chạy", stopped: "Đã dừng", done: "Đã xong" };
export const mandateError = (error, fallback) => ERROR_VI[/MANDATE_[A-Z_]+/.exec(error?.message ?? "")?.[0]] ?? fallback(error);
export const statusLine = (m) => !m ? "Chưa bật." : m.waiting?.step === "deploy" && m.waiting.on === "user" ? "Chưa đưa được bản mới lên. Xem lý do và cách xử lý ở thẻ Phát hành, rồi bấm Thử lại." : m.status === "active" && m.waiting ? (m.waiting.code === "stuck" && m.waiting.cause ? "Còn việc AO chưa làm xong." : WAIT_VI[m.waiting.code] ?? "Đang chờ.") + (m.waiting.cause ? " Lý do gần nhất: " + m.waiting.cause : "")
  : m.status === "stopped" ? WAIT_VI[m.waiting?.code] ?? "Đã dừng." : STATUS_VI[m.status] + ".";
const usd = (n) => n.toLocaleString("vi-VN", { maximumFractionDigits: 2 }) + " US$";
export const budgetLine = (m) => m.budget_usd === 0 ? "không dùng" : `${m.spent_usd === null ? "chưa rõ" : usd(m.spent_usd)} / ${m.budget_usd === null ? "không giới hạn tổng" : usd(m.budget_usd)}`;
const when = (value) => new Date(value).toLocaleString("vi-VN");

export function createMandate({ $, el, api, run, target, accountChecks, overageAcks, openLaws = () => {}, openSettings = () => {}, toasts = null, errorText = (e) => e.message, now = () => Date.now() }) {
  let shown = null, view = null, seq = 0, timer = null, busy = false, stopping = false, stopped = false, open = false;
  const t = (tag, textContent, className = "") => el(tag, { textContent, className });
  const root = () => $("#mandate-bar");
  const query = (x) => "?" + new URLSearchParams({ distro: x.distro, project: x.project });

  async function load() {
    clearTimeout(timer);
    if (stopped) return;
    const at = shown, mine = ++seq;
    if (!at) { view = null; paint(); return; }
    let next = null;
    try { next = await api("GET", "/api/mandate" + query(at)); } catch (error) {
      // Dự án vừa gỡ thì ẩn thẻ; lỗi khác giữ trạng thái và nút Dừng đang có, lần sau tải lại.
      if (error?.status !== 404 && error?.status !== 400) next = view;
    }
    if (mine !== seq || stopped) return;
    if (JSON.stringify(next) !== JSON.stringify(view)) { view = next; paint(); }
    timer = setTimeout(() => { void load(); }, view?.mandate?.status === "active" ? 10_000 : 60_000);
    timer.unref?.();
  }

  // Dừng không chờ yêu cầu nào khác; trả lời của yêu cầu gửi trước đó không được ghi đè trạng thái đã dừng.
  let stops = 0;
  const stop = () => run(async () => {
    if (stopping || !shown) return;
    const at = shown;
    stopping = true; stops++; paint();
    try {
      const next = await api("POST", "/api/mandate/stop", { distro: at.distro, project: at.project });
      if (at === shown) view = next;
      toasts?.ok?.("Đã dừng tự chạy.");
    } catch (error) { toasts?.error?.(mandateError(error, errorText)); throw new Error(mandateError(error, errorText)); }
    finally { stopping = false; paint(); void load(); }
  });
  const post = (route, body, done) => run(async () => {
    if (busy || !shown) return;
    const at = shown, n = stops;
    busy = true; paint();
    try {
      const next = await api("POST", route, { distro: at.distro, project: at.project, ...body });
      if (at === shown && n === stops) view = next;
      toasts?.ok?.(done);
    } catch (error) { toasts?.error?.(mandateError(error, errorText)); throw new Error(mandateError(error, errorText)); }
    finally { busy = false; paint(); void load(); }
  });
  const button = (label, onclick, className = "") => el("button", { type: "button", textContent: label, onclick, className, disabled: busy });

  function paint() {
    const box = root();
    if (!box) return;
    const m = view?.mandate ?? null;
    if (view?.off) {
      box.hidden = false;
      box.replaceChildren(el("div", { className: "toolbar" }, t("strong", "Tự chạy hết"),
        t("span", "Đang tắt. Tích Cho phép chạy cả loạt ở Cài đặt chung, rồi thoát AO và mở lại.", "note"), button("Mở Cài đặt chung", openSettings)));
      return;
    }
    box.hidden = !view || (!m && view.mode === "none" && !view.broken);
    if (box.hidden) { box.replaceChildren(); return; }
    const kids = [el("div", { className: "toolbar" }, t("strong", "Tự chạy hết"), t("span", statusLine(m), m?.waiting?.on === "user" ? "warn" : "note"),
      ...(m?.status === "active" ? [el("button", { type: "button", textContent: "Dừng", disabled: stopping, onclick: stop })] : []),
      ...(m?.status === "stopped" ? [button("Chạy tiếp", () => openDialog("resume"), "primary")] : []),
      ...(m?.status === "active" && m.waiting?.on === "user" ? [button("Thử lại", () => post("/api/mandate/resume", {}, "AO chạy tiếp."), "primary"),
        button("Thêm giờ hoặc tiền", () => openDialog("resume"))] : []),
      ...(m?.status !== "active" && view.mode !== "none" ? [button(m ? "Ký giấy tự chạy mới" : "Bật tự chạy hết", () => openDialog("sign"), m ? "" : "primary")] : []))];
    if (view.broken) kids.push(t("p", ERROR_VI.MANDATE_FILE, "warn"));
    if (m) {
      const more = el("details", { open }, t("summary", "Chi tiết"),
        t("p", "Mục tiêu: " + m.goal), t("p", `Tiền API: ${budgetLine(m)} · Hạn: ${when(m.deadline)}`),
        t("p", "Phạm vi: " + m.paths.join(", "), "note"),
        t("p", "AO được tự: " + (m.delegated.map((k) => DELEGATION_VI[k]).join("; ") || "chỉ chạy việc, mọi chốt vẫn hỏi bạn") + ".", "note"),
        el("ul", { className: "mandate-log" }, ...[...m.log].reverse().slice(0, 30).map((e) => el("li", {},
          `${when(e.at)}: ${STEP_VI[e.code] ?? "Đã làm một bước"}`, ...(e.why ? [". " + (WAIT_VI[e.why] ?? "")] : []), ...(e.cause ? [". " + e.cause] : []),
          ...(e.error ? [el("details", { className: "plan-tech" }, t("summary", "Chi tiết kỹ thuật"), t("code", `${e.step}: ${e.error}`))] : [])))));
      more.ontoggle = () => { open = more.open; };
      kids.push(more);
    }
    box.replaceChildren(...kids);
  }

  // Hộp ký và hộp chạy tiếp dùng chung ô tiền, giờ và xác nhận tài khoản.
  async function openDialog(kind) {
    const at = shown, opened = view, m = opened?.mandate ?? null, sign = kind === "sign";
    if (!at || !opened || busy) return;
    const box = el("dialog", { className: "mandate-dialog" });
    const body = el("div", {}, t("p", "Đang đọc danh sách việc và tài khoản…", "note")), error = t("p", "", "error");
    error.setAttribute("role", "alert"); error.hidden = true;
    const go = el("button", { type: "submit", className: "primary", textContent: sign ? "Ký và cho AO tự chạy" : "Chạy tiếp", disabled: true });
    const form = el("form", {}, t("h2", (sign ? "Tự chạy hết · " : "Chạy tiếp · ") + at.project), body, error,
      el("div", { className: "toolbar" }, go, el("button", { type: "button", textContent: "Đóng", onclick: () => box.close() })));
    box.append(form);
    box.onclose = () => box.remove();
    document.body.append(box);
    box.showModal();
    const say = (text) => { error.textContent = text; error.hidden = !text; };
    let preview;
    try { preview = await api("GET", "/api/auto/preview" + query(at)); } catch (e) { say(errorText(e)); return; }
    const goal = el("textarea", { rows: 3, maxLength: 2000, value: m?.goal ?? "" });
    const hours = el("input", { type: "number", min: "0.25", max: String(opened.max_hours), step: "0.25", value: sign ? "72" : "" });
    const cap = el("input", { type: "number", min: "0", max: "100000", step: "0.5", value: String(sign ? (opened.api === "off" ? 0 : 5) : m.budget_usd ?? 0) });
    const free = el("input", { type: "checkbox", checked: !sign && m.budget_usd === null });
    const typed = el("input", { type: "text", autocomplete: "off" });
    const sync = () => { cap.disabled = free.checked; };
    free.onchange = sync; sync();
    const field = (label, node, note) => el("div", {}, el("label", { className: "policy-field" }, label, node), ...(note ? [t("p", note, "note")] : []));
    const picks = sign && opened.mode === "list" ? preview.wos.map((w) => ({ w, box: el("input", { type: "checkbox", value: w.wo_id, checked: w.eligible, disabled: !w.eligible }) })) : null;
    const checked = new Map();
    const delegated = opened.delegations.filter((d) => d.by === "ao").map((d) => d.key);
    const yours = opened.delegations.filter((d) => d.by === "you" && d.key !== "auto_resume").map((d) => DELEGATION_VI[d.key]);
    body.replaceChildren(
      ...(sign ? [t("p", opened.mode === "plan" ? "AO đi hết kế hoạch đã duyệt, từng giai đoạn, trong đúng phạm vi tệp của kế hoạch." : "AO làm hết các việc bạn chọn dưới đây, không cần kế hoạch."),
        t("p", yours.length ? `Theo cài đặt của dự án, AO vẫn dừng chờ bạn: ${yours.join("; ")}. Muốn AO làm luôn thì đổi trong Luật của dự án trước khi ký.` : "AO tự làm mọi chốt, bạn chỉ nhận kết quả cuối.", yours.length ? "warn" : "note"),
        ...(yours.length ? [el("div", { className: "toolbar" }, button("Mở Luật của dự án", () => { box.close(); openLaws(); }))] : []), field("Mục tiêu", goal)] : [t("p", yours.length ? `Theo cài đặt hiện tại, AO vẫn dừng chờ bạn: ${yours.join("; ")}.` : "AO tự làm mọi chốt.", "note")]),
      ...(picks ? [el("fieldset", {}, t("legend", "Việc cần làm"), ...(picks.length ? picks.map(({ w, box: b }) => el("label", { className: "auto-check" }, b,
        el("span", { textContent: (w.title || w.wo_id) + (w.eligible ? "" : ` (${w.reason || "chưa chạy tự động được"})`) }))) : [t("p", "Chưa có việc nào chờ chạy.", "note")]))] : []),
      field("Tổng tiền API được dùng (US$)", cap, "0 là không dùng tiền API. Tính cộng dồn cho cả kế hoạch từ lúc ký, gồm cả lượt làm rõ, viết và rà kế hoạch. Tiền đã dùng trước khi ký không tính vào đây. Ngoài trần mỗi lượt và mỗi ngày."),
      el("label", { className: "auto-check" }, free, el("span", { textContent: "Không giới hạn tổng (vẫn theo trần mỗi lượt và mỗi ngày)" })),
      field(sign ? "Cho chạy tối đa (giờ)" : "Cho chạy thêm (giờ, để trống nếu giữ hạn cũ)", hours),
      accountChecks(preview.accounts ?? [], checked, { distro: at.distro }),
      field(`Gõ lại tên dự án "${at.project}" để xác nhận`, typed));
    go.disabled = false;
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (typed.value.trim() !== at.project) { say(ERROR_VI.MANDATE_CONFIRM); return; }
      const budget_usd = free.checked ? null : cap.valueAsNumber;
      if (budget_usd !== null && !(budget_usd >= 0)) { say("Nhập số tiền, 0 nếu không dùng."); return; }
      const wo_ids = picks?.filter((x) => x.box.checked).map((x) => x.w.wo_id);
      if (wo_ids && !wo_ids.length) { say("Chọn ít nhất một việc."); return; }
      if (sign && !goal.value.trim()) { say("Nhập mục tiêu."); return; }
      go.disabled = true; say("");
      try {
        const next = await api("POST", sign ? "/api/mandate" : "/api/mandate/resume", { distro: at.distro, project: at.project, confirm: at.project, budget_usd,
          delegated,
          overage_acks: overageAcks(preview.accounts ?? [], checked), ...(hours.value.trim() ? { hours: hours.valueAsNumber } : {}),
          ...(sign ? { goal: goal.value.trim(), ...(wo_ids ? { wo_ids } : {}) } : {}) });
        if (at === shown) view = next;
        toasts?.ok?.("AO đang tự chạy.");
        box.close(); paint(); void load();
      } catch (e) { say(mandateError(e, errorText)); go.disabled = false; }
    };
  }

  // Theo dự án đang mở; đổi dự án thì tải lại ngay.
  function syncTarget() {
    const raw = target();
    const next = raw?.project && raw?.distro ? { distro: raw.distro, project: raw.project } : null;
    if (next?.project === shown?.project && next?.distro === shown?.distro) return;
    shown = next; view = null; open = false;
    paint();
    void load();
  }
  return { syncTarget, load, stop() { stopped = true; clearTimeout(timer); } };
}
