// A29-4 (E6, E7). Thẻ Phát hành của dự án: đưa lên bản thử và bản chính, xem lịch sử, quay lui, khôi phục, đẩy mã.
export const TARGET_VI = Object.freeze({ staging: "Bản thử", production: "Bản chính" });
export const RSTEP_VI = Object.freeze({
  version: "Đọc phiên bản đang chạy", backup: "Sao lưu", "restore-test": "Thử khôi phục bản sao lưu", deploy: "Đưa bản mới lên", health: "Kiểm tra sức khỏe",
  rollback: "Đổi về bản cũ", freeze: "Tạm chặn ghi dữ liệu", unfreeze: "Mở ghi dữ liệu lại", "restore-data": "Khôi phục dữ liệu",
});
export const RSTATUS_VI = Object.freeze({
  running: "Đang chạy các bước", live: "Đang dùng", replaced: "Đã thay bằng bản mới hơn", rolled_back: "Đã quay lui", restored: "Đã khôi phục cả dữ liệu, đang dùng",
  failed_safe: "Không đưa lên, bản đang chạy còn nguyên", stopped: "Đã dừng giữa chừng, cần bạn xem", stopped_unknown: "Chưa rõ đã tới đâu, cần bạn xem", accepted: "Bạn đã nhận hiện trạng này, đang dùng",
});
export const RELEASE_VI = Object.freeze({
  RELEASE_NO_KIT: "Chưa ghim gói triển khai cho đích này.", RELEASE_SAME: "Bản mới nhất đang chạy ở đích này rồi.", RELEASE_BUSY: "Đích này đang có một lượt chạy.", RELEASE_PUSH_BUSY: "Đang đẩy mã. Chờ xong rồi đổi cài đặt đẩy mã.",
  RELEASE_HELD: "Lượt trước chưa xong hẳn. Đối soát lại rồi chọn cách xử lý trước khi đưa bản khác lên.", RELEASE_OFF: "Đích này đang tắt. Bật ở Luật của dự án, mục Đưa lên và đẩy mã.",
  RELEASE_NEED_STAGING: "Bản mới nhất chưa đạt ở bản thử. Đưa lên bản thử trước.", RELEASE_CONFIRM: "Bạn chưa gõ đúng tên dự án.",
  RELEASE_COMMIT: "Không đọc được nhánh chính của dự án, hoặc nhánh chính vừa đổi. Thử lại.", RELEASE_LEDGER_BROKEN: "Có tệp lịch sử phát hành bị hỏng. Bấm Nhận hiện trạng này để cất tệp hỏng sang một bên.",
  RELEASE_STEP: "Một bước của gói triển khai báo lỗi. Mở nhật ký để xem.", RELEASE_STOPPED: "Bạn đã bấm Dừng.", RELEASE_FAILED: "Lượt đưa lên không thành.",
  RELEASE_SHELL: "Không chạy được trong máy công ty.", RELEASE_FILE: "Không đọc được lịch sử phát hành.", RELEASE_BODY: "Có ô chưa đúng.", RELEASE_TARGET: "Đích không hợp lệ.", RELEASE_PROJECT: "Tên dự án không dùng được cho việc đưa lên.",
  "RELEASE_SECRET": "Khóa chưa hợp lệ. Tên gồm chữ hoa, số, gạch dưới; giá trị từ 4 ký tự; chọn ít nhất một bước.", RELEASE_CONFIG: "Không đọc được cài đặt phát hành.",
  RELEASE_VERSION: "Đưa lên xong nhưng đích báo phiên bản khác.", RELEASE_NOT_FROZEN: "Không chắc đích đã ngừng ghi dữ liệu nên AO không làm tiếp.",
  RELEASE_DATA_CHANGE: "Bản này có đổi dữ liệu nhưng gói triển khai không khai. Sửa gói rồi ghim lại.", RELEASE_DRIFT: "Đích đang chạy phiên bản khác với lịch sử: có người đổi ngoài AO.",
  RELEASE_NO_PREVIOUS: "Đây là bản đầu tiên, chưa có bản cũ để về.", RELEASE_NOT_LIVE: "Chỉ quay lui được bản đang dùng.", RELEASE_NO_BACKUP: "Không còn bản sao lưu dùng được cho lượt này.",
  RELEASE_NOT_RUNNING: "Không có lượt nào đang chạy.", RELEASE_NO_QUESTION: "Câu hỏi này đã hết giờ hoặc đã trả lời.", RELEASE_NOT_HELD: "Đích này không bị giữ.", RELEASE_NOT_FOUND: "Không tìm thấy lượt này.",
  RELEASE_LOOK_FIRST: "Bấm Đối soát lại trước, rồi nhận hiện trạng trong 15 phút.", RELEASE_OUTSIDE: "Có mã vào nhánh chính ngoài AO, chưa ai rà. Xem rồi tự bấm Đưa lên.", RELEASE_NOT_DELEGATED: "Giấy ủy quyền không cho AO tự đưa lên đích này.",
  RELEASE_EXPORT: "Không chép được bản sao lưu ra ngoài.", RESTORE_TEST: "Bản sao lưu không khôi phục được khi chạy thử.", RESTORE_UNSUPPORTED: "Gói triển khai không có bước khôi phục dữ liệu.",
  RESTORE_CANCELLED: "Bạn không xác nhận nên dữ liệu giữ nguyên.", RESTORE_FAILED: "Khôi phục dữ liệu không thành.", ROLLBACK_UNPROVEN: "Chưa chứng minh được bản cũ chạy lại được, nên AO không làm tiếp.",
  ROLLBACK_FAILED: "Quay lui không thành.", HEALTH_FAILED: "Bản mới không qua kiểm tra sức khỏe.", TARGET_FROZEN: "Đích đang chặn ghi dữ liệu. Bấm Mở ghi lại.",
  BACKUP_EMPTY: "Bản sao lưu trống.", BACKUP_CHANGED: "Bản sao lưu bị đổi sau khi tạo.", BACKUP_FILE: "Bản sao lưu có tệp đặc biệt AO không kiểm được.",
  KIT_EMPTY: "Trong kho chưa có thư mục gói triển khai cho đích này.", KIT_PATH: "Gói có tên tệp hoặc loại tệp không dùng được.", KIT_TOO_LARGE: "Gói quá lớn (tối đa 200 tệp, 2 MB).", KIT_MANIFEST: "Tệp ao-kit.json thiếu hoặc sai.",
  KIT_STEP_MISSING: "Gói thiếu bước bắt buộc.", KIT_FREEZE_MISSING: "Gói có đổi dữ liệu thì phải có bước chặn ghi và mở ghi.", KIT_CHANGED: "Gói vừa đổi so với bản bạn xem. Mở xem lại rồi ghim.",
  RELEASE_PUSH_CONFIG: "Chưa khai kho để đẩy mã, hoặc địa chỉ, tên nhánh chưa đúng.", RELEASE_PUSH_ASK: "Bạn chưa trả lời câu hỏi về tự động đưa lên của kho.",
  RELEASE_PUSH_DEPLOYS: "Nhánh này tự đưa lên bản chính, đẩy vào là bỏ qua sao lưu. Chọn nhánh khác.", RELEASE_PUSH_CI: "Kho có tệp quy trình tự động bạn chưa xem. Xem rồi xác nhận bên dưới.",
  RELEASE_PUSH_KEY: "Chưa nhập khóa đẩy mã.", RELEASE_PUSH_REJECTED: "Kho bên kia có mã mới hơn nên từ chối. AO không bao giờ ghi đè.", RELEASE_PUSH_FAILED: "Không đẩy được mã. Kiểm địa chỉ, khóa và mạng.", RELEASE_PUSH_OFF: "Đẩy mã đang tắt. Bật ở Luật của dự án.",
  APP_RESTARTED: "AO bị tắt khi đang chạy.", MANDATE_STOPPED: "Giấy ủy quyền đã dừng.", MANDATE_DEADLINE: "Giấy ủy quyền đã hết hạn.", WO_BUSY: "Máy công ty đang chạy việc khác. Chờ xong rồi thử lại.",
  WO_PARALLEL_BUSY: "Máy công ty khác đang chạy việc hoặc đang phát hành. Chờ máy đó xong rồi bấm lại.", WO_PARALLEL_RAM: "Máy tính còn ít bộ nhớ nên chưa chạy thêm máy thứ hai. Thử lại sau.", WO_PARALLEL_WAIT: "Đang đo bộ nhớ trước khi chạy máy thứ hai. Thử lại sau vài giây.",
});
const codeOf = (text) => /\b(?:RELEASE|KIT|BACKUP|RESTORE|ROLLBACK|HEALTH|TARGET|MANDATE|WO|APP)_[A-Z_]+/.exec(String(text ?? ""))?.[0];
export const releaseError = (error, fallback) => RELEASE_VI[codeOf(error?.message ?? error)] ?? fallback(error);
const when = (v, sec = false) => (v ? new Date(v).toLocaleString("vi-VN", { hour: "2-digit", minute: "2-digit", ...(sec ? { second: "2-digit" } : {}), day: "2-digit", month: "2-digit", year: "numeric" }) : "chưa rõ");
const short = (v) => (v === "" ? "chưa có gì" : v ? (/^[0-9a-f]{40}$/.test(v) ? v.slice(0, 8) : v) : "chưa rõ");
const VENDOR = { anthropic: "Claude", openai: "ChatGPT", google: "Gemini", none: "chưa rà" };
const size = (n) => (n >= 1e9 ? (n / 1e9).toFixed(1) + " GB" : n >= 1e6 ? (n / 1e6).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1e3)) + " KB");
const LIVE = ["live", "restored", "accepted"];

// Nút phục hồi của một dòng: { nhãn, chú thích, lý do tắt }.
export function recoverOptions(row, target) {
  if (!LIVE.includes(row.status) || target.live !== row.id || !target.kit || target.kit.broken) return [];
  const steps = target.kit.steps, busy = target.active ? "Đích đang có lượt chạy" : target.held ? "Đích đang bị giữ" : null, out = [];
  if (row.prev_version) out.push({ kind: "rollback", label: "Quay lui mã, giữ dữ liệu", note: `Về phiên bản ${short(row.prev_version)}, giữ dữ liệu hiện tại.`, off: busy });
  if (row.backup) {
    const why = row.backup.dropped_at ? "Bản sao lưu đã dọn" : !row.backup.tested_at ? "Bản sao lưu chưa thử khôi phục xong"
      : !row.backup.version ? "Lúc sao lưu đích chưa có gì" : !(steps.includes("restore-data") && steps.includes("freeze")) ? "Gói không có bước khôi phục dữ liệu" : busy;
    out.push({ kind: "restore", label: "Khôi phục cả dữ liệu", note: `Về phiên bản ${short(row.backup.version)} và dữ liệu lúc ${when(row.backup.data_time)}. Dữ liệu mới hơn sẽ mất.`, off: why });
  }
  return out;
}

export function createRelease({ $, el, api, target, openLaws = () => {}, toasts = null, errorText = (e) => e.message, ask = (text) => globalThis.prompt(text), sure = (text) => globalThis.confirm(text) }) {
  let on = false, shown = null, view = null, seq = 0, timer = null, busy = false, stopped = false, error = "", notice = "", painted = "";
  const root = () => $("#project-release");
  const t = (tag, textContent, className = "") => el(tag, { textContent, className });
  const say = (e) => releaseError(e, errorText);
  const button = (label, onclick, { className = "", off = null } = {}) => el("button", { type: "button", textContent: label, onclick, className, disabled: busy || Boolean(off), title: off ?? "" });
  const q = (at, more = {}) => "?" + new URLSearchParams({ distro: at.distro, project: at.project, ...more });

  async function load() {
    clearTimeout(timer);
    if (!on || stopped || !shown) return;
    const at = shown, mine = ++seq;
    try { const next = await api("GET", "/api/releases" + q(at)); if (mine !== seq || at !== shown) return; view = next; error = ""; }
    catch (e) { if (mine !== seq || at !== shown) return; error = "Chưa tải được trang Phát hành: " + say(e); }
    paint();
    timer = setTimeout(() => { void load(); }, view?.targets.some((x) => x.active) ? 2_000 : 20_000);
    timer.unref?.();
  }
  // Gửi một lệnh. Trả lời trễ của dự án khác không được vẽ lên dự án đang mở.
  const send = async (name, body, done) => {
    if (busy || !shown) return null;
    const at = shown;
    busy = true; notice = ""; paint(true);
    try {
      const next = await api("POST", "/api/releases/" + name, { distro: at.distro, project: at.project, ...body });
      if (at === shown && next?.targets) view = next;
      if (done) toasts?.ok?.(done);
      return next;
    } catch (e) { if (at === shown) notice = say(e); toasts?.error?.(say(e)); return null; }
    finally { busy = false; paint(true); void load(); }
  };
  const typed = (text) => {
    const got = ask(`${text}\n\nGõ lại tên dự án "${shown.project}" để xác nhận:`);
    if (got === null) return null;
    if (got.trim() !== shown.project) { toasts?.error?.(RELEASE_VI.RELEASE_CONFIRM); return null; }
    return shown.project;
  };

  // --- Hộp xem và ghim gói ---
  async function openKit(where, source) {
    const at = shown;
    const box = el("dialog", { className: "mandate-dialog release-dialog" }), body = el("div", {}, t("p", "Đang đọc gói…", "note")), bad = t("p", "", "error");
    bad.setAttribute("role", "alert"); bad.hidden = true;
    const name = el("input", { type: "text", autocomplete: "off" });
    const go = el("button", { type: "submit", className: "primary", textContent: "Ghim gói này", disabled: true });
    const form = el("form", {}, t("h2", `Gói triển khai ${TARGET_VI[where].toLowerCase()} · ${at.project}`), body, bad,
      el("div", { className: "toolbar" }, go, el("button", { type: "button", textContent: "Đóng", onclick: () => box.close() })));
    const fail = (e) => { bad.textContent = say(e); bad.hidden = false; };
    box.append(form); box.onclose = () => box.remove(); document.body.append(box); box.showModal();
    let kit;
    try { kit = await api("POST", "/api/releases/kit/preview", { distro: at.distro, project: at.project, target: where, source }); } catch (e) { body.replaceChildren(t("p", `Đặt các tệp <bước>.sh và ao-kit.json vào thư mục deploy/${where}/ của dự án (nhờ AI viết như việc thường), hoặc dùng gói mẫu.`, "note")); fail(e); return; }
    body.replaceChildren(
      t("p", "Gói này chạy bằng quyền cao nhất trong máy công ty và cầm khóa triển khai. AO chỉ chạy đúng bản bạn ghim; kho đổi về sau không ảnh hưởng."),
      ...(kit.note ? [t("p", kit.note)] : []),
      t("p", `Các bước: ${kit.steps.map((s) => RSTEP_VI[s]).join(", ")}.`, "note"),
      t("p", kit.data_change ? "Có đổi dữ liệu: AO chặn ghi trong lúc đưa lên." : "Khai là không đổi dữ liệu.", "note"),
      ...kit.files.map((f) => el("details", {}, t("summary", f.path), t("pre", f.text ?? "(tệp nhị phân)", "release-code"))),
      el("label", { className: "policy-field" }, `Gõ lại tên dự án "${at.project}" để ghim`, name));
    go.disabled = false;
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (name.value.trim() !== at.project) { fail("RELEASE_CONFIRM"); return; }
      go.disabled = true;
      try {
        const next = await api("POST", "/api/releases/kit", { distro: at.distro, project: at.project, target: where, source, digest: kit.digest, confirm: at.project });
        if (at === shown) view = next;
        toasts?.ok?.("Đã ghim gói triển khai.");
        box.close(); paint(true);
      } catch (e) { fail(e); go.disabled = false; }
    };
  }
  async function openLog(row) {
    const at = shown, box = el("dialog", { className: "mandate-dialog release-dialog" }), body = el("div", {}, t("p", "Đang tải nhật ký…", "note"));
    box.append(el("form", { onsubmit: (e) => { e.preventDefault(); box.close(); } }, t("h2", "Nhật ký · " + when(row.started_at)), body, el("div", { className: "toolbar" }, el("button", { type: "submit", textContent: "Đóng" }))));
    box.onclose = () => box.remove(); document.body.append(box); box.showModal();
    try {
      const { steps } = await api("GET", "/api/releases/log" + q(at, { id: row.id }));
      body.replaceChildren(...steps.map((s) => el("details", { open: s.state !== "done" }, t("summary", `${RSTEP_VI[s.name] ?? s.name}: ${s.state === "done" ? "xong" : s.state === "running" ? "đang chạy" : "chưa đạt"}${s.error ? " (" + s.error + ")" : ""}`), t("pre", s.tail || "(không có gì)", "release-code"))));
    } catch (e) { body.replaceChildren(t("p", say(e), "error")); }
  }

  const progress = (row) => el("ol", { className: "release-steps" }, ...row.steps.map((s) => t("li", `${RSTEP_VI[s.name] ?? s.name}: ${s.state === "done" ? "xong" : s.state === "running" ? "đang chạy" : "chưa đạt"}`, s.state === "done" ? "note" : s.state === "running" ? "" : "error")));

  function targetPanel(x) {
    const name = TARGET_VI[x.target], items = view.items.filter((r) => r.target === x.target);
    const live = view.items.find((r) => r.id === x.live), held = view.items.find((r) => r.id === x.held), active = x.active ? items[0] : null;
    const kids = [t("h3", name)];
    kids.push(t("p", live ? `Đang chạy phiên bản ${short(live.version)}, ${live.kind === "deploy" ? "đưa lên" : "quay về"} lúc ${when(live.ended_at)}.` : "Chưa có bản nào đưa lên qua AO."));
    if (view.broken) kids.push(t("p", RELEASE_VI.RELEASE_LEDGER_BROKEN, "warn"), el("div", { className: "toolbar" }, button("Nhận hiện trạng này", () => { const confirm = typed("AO cất tệp lịch sử hỏng sang một bên (không xóa)."); if (confirm) void send("accept", { target: x.target, confirm }, "Đã cất tệp hỏng."); })));
    if (active) {
      kids.push(progress(active));
      if (active.waiting && active.lose) kids.push(el("div", { className: "warn-box" }, t("p", `Đích đang tạm chặn ghi. Khôi phục sẽ làm mất mọi dữ liệu ghi từ ${when(active.lose.from, true)} tới ${when(active.lose.to, true)}. Trả lời trước ${when(active.lose.expires_at)}, quá giờ AO tự hủy và mở ghi lại.`),
        el("div", { className: "toolbar" }, button("Khôi phục, xóa dữ liệu mới hơn bản sao lưu", () => { const confirm = typed("Dữ liệu trong khoảng trên sẽ mất."); if (confirm) void send("answer", { id: active.id, yes: true, confirm }); }, { className: "primary" }),
          button("Hủy, giữ dữ liệu", () => send("answer", { id: active.id, yes: false })))));
      else kids.push(el("div", { className: "toolbar" }, button("Dừng", () => send("stop", { target: x.target }, "Đã yêu cầu dừng. Bước đang ghi sẽ chạy nốt tới điểm an toàn."))));
    } else if (held) {
      const seen = held.seen;
      kids.push(el("div", { className: "warn-box" }, t("p", `${RSTATUS_VI[held.status]}. ${RELEASE_VI[held.reason] ?? ""}`),
        ...(held.froze ? [t("p", "Đích có thể đang chặn ghi dữ liệu.", "warn")] : []),
        ...(seen ? [t("p", `Đối soát lúc ${when(seen.at)}: đang chạy phiên bản ${short(seen.version)}, ${seen.healthy === true ? "khỏe" : seen.healthy === false ? "không khỏe" : "chưa rõ sức khỏe"}, ${seen.frozen === true ? "đang chặn ghi" : seen.frozen === false ? "ghi bình thường" : "chưa rõ có chặn ghi không"}.`)] : []),
        el("div", { className: "toolbar" }, button("Đối soát lại", () => send("reconcile", { target: x.target }, "Đã đối soát."), { className: "primary" }),
          ...(held.froze && x.kit?.steps?.includes("unfreeze") ? [button("Mở ghi lại", () => send("thaw", { target: x.target }, "Đích đã ghi bình thường."))] : []),
          button("Nhận hiện trạng này", () => { const confirm = typed("AO coi phiên bản vừa đối soát là bản đang dùng và mở khóa đích. Sau đó nút quay lui dùng được."); if (confirm) void send("accept", { target: x.target, confirm }, "Đã nhận hiện trạng."); }, { off: seen ? null : "Đối soát lại trước" }),
          button("Nhật ký", () => openLog(held)))));
    }
    if (!x.kit || x.kit.broken) {
      kids.push(t("p", x.kit?.broken ? "Gói đã ghim bị đổi trên đĩa nên AO không chạy. Ghim lại." : "Chưa có gói triển khai: AO chưa biết cách đưa dự án này lên.", x.kit ? "error" : "note"),
        el("div", { className: "toolbar" }, button("Xem gói trong kho dự án", () => openKit(x.target, "repo")), button("Dùng gói mẫu: thư mục trong máy này", () => openKit(x.target, "sample"))));
    } else {
      if (!active && !held && !view.broken) {
        const staging = view.targets.find((y) => y.target === "staging"), off = x.mode === "off" ? RELEASE_VI.RELEASE_OFF : null;
        kids.push(el("div", { className: "toolbar" }, button("Đưa bản mới nhất lên " + name.toLowerCase(), () => {
          const confirm = x.target === "production" ? typed("AO sao lưu, thử khôi phục, rồi mới đưa lên bản chính." + (staging?.kit ? "" : " Dự án chưa có bản thử nên bản này chưa qua bản thử.")) : undefined;
          if (confirm !== null) void send("deploy", { target: x.target, ...(confirm ? { confirm } : {}) }, "Đã bắt đầu.");
        }, { className: "primary", off })), ...(off ? [t("p", off, "note"), el("div", { className: "toolbar" }, button("Mở Luật của dự án", openLaws))] : []));
      }
      kids.push(el("details", {}, t("summary", "Gói triển khai đã ghim"), t("p", `${x.kit.source === "sample" ? "Gói mẫu của AO" : "Từ kho dự án, commit " + short(x.kit.commit)}, ghim lúc ${when(x.kit.pinned_at)}. ${x.kit.note}`, "note"),
        el("div", { className: "toolbar" }, button("Xem gói mới trong kho", () => openKit(x.target, "repo")), button("Gói mẫu", () => openKit(x.target, "sample")),
          button("Bỏ ghim", () => { const confirm = typed("AO không đưa lên đích này được nữa cho tới khi ghim gói khác."); if (confirm) void send("kit/remove", { target: x.target, confirm }, "Đã bỏ ghim."); }))));
    }
    if (x.mode === "auto") kids.push(t("p", "AO tự đưa lên đích này khi bạn đã ký giấy ủy quyền Tự chạy hết.", "note"));
    return el("section", { className: "ov-block" }, ...kids);
  }

  function historyRow(r) {
    const x = view.targets.find((y) => y.target === r.target), kind = r.kind === "deploy" ? "Đưa lên" : r.kind === "rollback" ? "Quay lui mã" : "Khôi phục cả dữ liệu";
    const review = (r.review ?? []).map((v) => VENDOR[v] ?? v);
    const kids = [t("h4", `${when(r.started_at)} · ${TARGET_VI[r.target]} · ${kind}`),
      t("p", `${r.id === x?.active?.id && x.active.waiting ? "Đang chờ bạn xác nhận khôi phục" : RSTATUS_VI[r.status] ?? r.status}${r.reason && !LIVE.includes(r.status) ? ": " + (RELEASE_VI[r.reason] ?? "xem nhật ký") : ""}`, LIVE.includes(r.status) ? "ok" : ["stopped", "stopped_unknown"].includes(r.status) ? "warn" : "note"),
      t("p", `Phiên bản ${short(r.prev_version)} → ${short(r.version)}. ${r.by === "ao" ? "AO tự đưa theo giấy ủy quyền" : "Bạn bấm"}${r.spent_usd ? `, tiền API của giấy tới lúc đó ${r.spent_usd.toFixed(2)} US$` : ""}.`)];
    if (r.kind === "deploy") {
      kids.push(r.features?.length ? el("ul", {}, ...r.features.map((f) => t("li", f))) : t("p", "Không có việc nào của AO trong bản này.", "note"));
      if (review.length) kids.push(t("p", `Rà bởi: ${review.join(", ")}${r.tests ? ` (${r.tests.reviewed}/${r.tests.wos} việc đã rà)` : ""}.`, "note"));
      if (r.outside) kids.push(t("p", `Có ${r.outside} lần sửa vào nhánh chính ngoài AO, AO không biết đã rà chưa.`, "warn"));
      if (r.target === "production" && !r.staged) kids.push(t("p", "Chưa qua bản thử.", "warn"));
    }
    if (r.backup) kids.push(t("p", `Sao lưu ${size(r.backup.bytes)}, dữ liệu lúc ${when(r.backup.data_time)}. ${r.backup.dropped_at ? "Đã dọn." : r.backup.tested_at ? "Đã thử khôi phục lúc " + when(r.backup.tested_at) + "." : "Chưa thử khôi phục xong."}`, "note"));
    const ops = recoverOptions(r, x);
    for (const o of ops) kids.push(t("p", `${o.label}: ${o.off ? o.off + "." : o.note}`, "note"));
    kids.push(el("div", { className: "toolbar" }, ...ops.map((o) => button(o.label, () => {
      const confirm = o.kind === "rollback" && r.target === "production" ? typed(o.note) : undefined;
      if (confirm === null || (confirm === undefined && !sure(o.note + (o.kind === "restore" ? " AO sẽ báo đúng khoảng dữ liệu mất và hỏi lại trước khi ghi đè." : "")))) return;
      void send(o.kind, { target: r.target, id: r.id, ...(confirm ? { confirm } : {}) }, "Đã bắt đầu.");
    }, { off: o.off })),
    ...(r.backup && !r.backup.dropped_at ? [button("Chép bản sao lưu ra máy này", async () => { const done = await send("export", { id: r.id }); if (done?.file) toasts?.ok?.("Đã chép vào " + done.file); })] : []),
    button("Nhật ký", () => openLog(r))));
    return el("li", {}, ...kids);
  }

  // Khóa, đẩy mã, số bản giữ: chỉ vẽ lại khi dữ liệu của chính phần này đổi, để không mất chữ đang gõ.
  function settings() {
    const name = el("input", { type: "text", placeholder: "VD: SSH_KEY" }), value = el("input", { type: "password", autocomplete: "new-password" });
    const where = el("select", {}, ...Object.entries(TARGET_VI).map(([v, l]) => el("option", { value: v, textContent: l })));
    const boxes = view.steps.map((s) => ({ s, box: el("input", { type: "checkbox", checked: s === "deploy" }) }));
    const row = (label, node) => el("label", { className: "policy-field" }, label, node);
    const secrets = view.secrets.filter((s) => s.target !== "push"), hasPush = view.secrets.some((s) => s.target === "push");
    const keep = el("input", { type: "number", min: "2", max: "100", value: String(view.keep_backups) });
    const p = view.push, url = el("input", { type: "url", value: p.url, placeholder: "https://github.com/ten/kho.git" }), branch = el("input", { type: "text", value: p.branch, placeholder: "main" });
    const user = el("input", { type: "text", value: p.user || "x-access-token" }), key = el("input", { type: "password", autocomplete: "new-password", placeholder: hasPush ? "đã lưu, để trống nếu giữ" : "" });
    const outside = el("select", {}, ...[["", "Chọn câu trả lời"], ["no", "Không, kho này không tự đưa lên đâu cả"], ["some", "Có, từ những nhánh ghi bên dưới"], ["yes", "Có, từ mọi nhánh hoặc tôi không chắc"]].map(([v, l]) => el("option", { value: v, textContent: l })));
    outside.value = p.outside === true ? "yes" : p.ci?.length ? "some" : p.ci ? "no" : "";
    const ci = el("input", { type: "text", value: (p.ci ?? []).join(", "), placeholder: "main, release" });
    const last = p.last;
    return [
      el("details", {}, t("summary", `Khóa triển khai (${secrets.length})`), t("p", "Khóa được mã hóa trên máy này, chỉ đưa cho đúng đích và đúng bước bạn chọn. Không AI nào đọc được, màn hình không hiện lại giá trị.", "note"),
        el("ul", {}, ...secrets.map((s) => el("li", {}, `${s.name} · ${TARGET_VI[s.target]} · ${s.steps.map((k) => RSTEP_VI[k]).join(", ")} `, button("Xóa", () => { if (sure(`Xóa khóa ${s.name}?`)) void send("secret/remove", { target: s.target, name: s.name }, "Đã xóa khóa."); })))),
        row("Tên biến", name), row("Đích", where), el("fieldset", {}, t("legend", "Dùng ở bước"), ...boxes.map(({ s, box }) => el("label", { className: "auto-check" }, box, t("span", RSTEP_VI[s])))), row("Giá trị", value),
        el("div", { className: "toolbar" }, button("Lưu khóa", () => {
          const v = value.value, n = name.value.trim(), steps = boxes.filter((b) => b.box.checked).map((b) => b.s);
          // Kiểm trước khi xóa ô, để không phải gõ lại tên và giá trị.
          if (!/^[A-Z][A-Z0-9_]{1,40}$/.test(n) || v.length < 4 || !steps.length) { toasts?.error?.(RELEASE_VI.RELEASE_SECRET); return; }
          value.value = name.value = "";
          void send("secret", { target: where.value, name: n, steps, value: v }, "Đã lưu khóa.");
        }))),
      el("details", {}, t("summary", `Đẩy mã lên kho ngoài máy (${p.mode === "off" ? "đang tắt" : "sau mỗi lần ghép"})`),
        ...(p.mode === "off" ? [t("p", "Bật ở Luật của dự án, mục Đưa lên và đẩy mã.", "note"), el("div", { className: "toolbar" }, button("Mở Luật của dự án", openLaws))] : []),
        ...(last ? [t("p", last.ok ? `Lần gần nhất: đã đẩy ${short(last.commit)} lúc ${when(last.at)}.` : `Lần gần nhất chưa đẩy được (${when(last.at)}): ${RELEASE_VI[last.error] ?? "lỗi chưa rõ."}`, last.ok ? "note" : "warn")] : []),
        ...(last?.files ? [el("ul", {}, ...last.files.map((f) => t("li", f))), button("Tôi đã xem, các tệp này không đưa lên bản chính", () => send("push/ci", { digest: last.digest }, "Đã ghi nhận."))] : []),
        row("Địa chỉ kho (https)", url), row("Nhánh nhận mã", branch), row("Tên đăng nhập", user), row("Khóa truy cập (token)", key),
        row("Kho này có tự đưa mã lên bản chính khi nhận mã không (GitHub Actions, Vercel, Netlify…)?", outside), row("Các nhánh tự đưa lên", ci),
        t("p", "AO không tự kiểm được dịch vụ ngoài kho, nên câu trả lời của bạn là căn cứ. Đẩy vào nhánh tự đưa lên là bỏ qua sao lưu, AO sẽ không đẩy.", "note"),
        el("div", { className: "toolbar" }, button("Lưu", async () => {
          if (!outside.value) { toasts?.error?.(RELEASE_VI.RELEASE_PUSH_ASK); return; }
          const list = outside.value === "some" ? ci.value.split(/[\s,]+/).filter(Boolean) : [], given = key.value;
          if (outside.value === "some" && !list.length) { toasts?.error?.("Ghi tên các nhánh tự đưa lên."); return; }
          key.value = "";
          if (!await send("push/config", { url: url.value.trim(), branch: branch.value.trim(), user: user.value.trim(), ci: list, outside: outside.value === "yes" })) return;
          if (given && !await send("secret", { target: "push", name: "PUSH_TOKEN", steps: ["push"], value: given })) { toasts?.error?.("Đã lưu địa chỉ kho, nhưng chưa lưu được khóa truy cập. Nhập lại khóa rồi bấm Lưu."); return; }
          toasts?.ok?.("Đã lưu.");
        }), button("Đẩy ngay", () => send("push", {}, "Đã đẩy mã."), { off: p.mode === "off" ? RELEASE_VI.RELEASE_PUSH_OFF : p.url ? null : RELEASE_VI.RELEASE_PUSH_CONFIG }))),
      el("details", {}, t("summary", `Số bản sao lưu giữ lại (${view.keep_backups})`), row("Giữ tối đa cho mỗi đích", keep), t("p", "Bản mà nút quay lui đang cần luôn được giữ, dù quá số này.", "note"), el("div", { className: "toolbar" }, button("Lưu", () => send("keep", { keep_backups: keep.valueAsNumber }, "Đã lưu.")))),
    ];
  }

  let body = null, conf = null, confKey = "", confFor = "";
  const first = new WeakMap(), read = (n) => (n.type === "checkbox" ? n.checked : n.value), fields = () => [...conf.querySelectorAll("input, select")];
  function paint(force = false) {
    const box = root();
    if (!box || !on) return;
    if (!view) { body = conf = null; painted = ""; box.replaceChildren(t("p", error || "Đang tải…", error ? "error" : "note")); return; }
    const key = JSON.stringify([view, error, notice, busy]);
    if (!force && key === painted) return;
    painted = key;
    if (!body?.isConnected) { body = el("div", { className: "release-body" }); conf = el("section", { className: "ov-block" }); confKey = ""; box.replaceChildren(body, conf); }
    const openNow = [...body.querySelectorAll("details")].map((d) => d.open);
    body.replaceChildren(...[error, notice].filter(Boolean).map((text) => el("p", { textContent: text, className: "error", role: "alert" })),
      el("div", { className: "release-targets" }, ...view.targets.map(targetPanel)),
      t("p", "Tin nhắn, email, tiền đã chuyển và đơn đã tạo ở hệ thống khác không quay lui được.", "note"),
      el("section", { className: "ov-block" }, t("h3", "Lịch sử phát hành"), ...(view.items.length ? [el("ol", { className: "release-list" }, ...view.items.map(historyRow))] : [t("p", "Chưa có lượt nào.", "note")]),
        ...(view.more ? [t("p", `Còn ${view.more} lượt cũ hơn.`, "note")] : [])));
    const now = [...body.querySelectorAll("details")];
    if (now.length === openNow.length) now.forEach((d, i) => { d.open = openNow[i]; });
    const k = JSON.stringify([view.secrets, view.push, view.keep_backups, shown]);
    if (k !== confKey) {
      const was = [...conf.querySelectorAll("details")].map((d) => d.open), old = fields(), same = confFor === JSON.stringify(shown);
      confKey = k; confFor = JSON.stringify(shown);
      conf.replaceChildren(t("h3", "Khóa và đẩy mã"), ...settings());
      [...conf.querySelectorAll("details")].forEach((d, i) => { d.open = was[i] ?? false; });
      // Kết quả đẩy mã về lúc đang gõ: giữ những ô người dùng đã sửa.
      const next = fields();
      next.forEach((n, i) => { first.set(n, read(n)); const o = same && next.length === old.length ? old[i] : null; if (o && first.has(o) && read(o) !== first.get(o)) n[n.type === "checkbox" ? "checked" : "value"] = read(o); });
    }
    for (const b of conf.querySelectorAll("button")) if (!b.title) b.disabled = busy;
  }

  function sync() {
    const raw = target(), next = raw?.project && raw?.distro ? { distro: raw.distro, project: raw.project } : null;
    if (next?.project === shown?.project && next?.distro === shown?.distro) return;
    shown = next; view = null; error = notice = ""; seq++; painted = "";
    paint();
    void load();
  }
  return { show(value) { on = value; clearTimeout(timer); if (on) { sync(); paint(true); void load(); } }, sync, load, stop() { stopped = true; clearTimeout(timer); } };
}
