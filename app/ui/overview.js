// A25-3 (I-A1, I-A2): thẻ Tổng quan cạnh Trò chuyện và bảng Tất cả dự án. Chỉ đọc; mọi chữ dùng textContent.

const NA = "chưa có";
const POLL_MS = 15_000;
const SEEN_AFTER_MS = 3_000;
const WAITING_SHOWN = 5;
const HEALTH_TONE = { stuck: "bad", slow: "warn", on_track: "ok" };

export function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return NA;
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return "dưới 1 phút";
  if (minutes < 60) return `${minutes} phút`;
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  if (hours < 48) return rest ? `${hours} giờ ${rest} phút` : `${hours} giờ`;
  return `${Math.floor(hours / 24)} ngày`;
}

export function formatTime(value) {
  const ms = typeof value === "string" ? Date.parse(value) : NaN;
  if (!Number.isFinite(ms)) return NA;
  return new Date(ms).toLocaleString("vi-VN", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" });
}

export function spendText(api) {
  if (!api || !Number.isFinite(api.usd)) return NA;
  if (api.calls === 0 && api.pending === 0) return "0 (không dùng API)";
  const usd = api.usd.toLocaleString("vi-VN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${usd} US$ (${api.calls} lượt)` + (api.pending ? `, còn ${api.pending} lượt chưa chốt số tiền` : "");
}

const TABS = ["overview", "plan", "release", "chat"];
const TAB_IDS = { overview: ["#tab-overview", "#project-overview"], plan: ["#tab-plan", "#project-plan"], release: ["#tab-release", "#project-release"], chat: ["#tab-chat", "#chat-panel"] };

export function createOverview({ $, el, api, target, projects, pickProject, openWo, openView, wos, errorText, plan = null, release = null }) {
  let active = false;
  let stopped = false;
  let shown = null; // { key, project, distro }
  let tab = "overview";
  let timer = null;
  let seq = 0;
  let data = null;
  let viewedAt = 0; // lúc Tổng quan bắt đầu hiện cho dự án đang mở
  let doc = null; // { doc_id, text, message }
  let summarySeq = 0;
  let docSeq = 0;

  const t = (tag, text, className) => {
    const node = el(tag, { textContent: text ?? "" });
    if (className) node.className = className;
    return node;
  };
  const button = (label, onclick, className) => {
    const node = el("button", { type: "button", textContent: label, onclick });
    if (className) node.className = className;
    return node;
  };
  const block = (title, ...kids) => el("section", { className: "ov-block", ariaLabel: title }, t("h3", title), ...kids);
  const field = (label, value) => el("p", { className: "ov-field" }, t("span", label + ": ", "note"), t("span", value ?? NA));
  const keyOf = (next) => next.project + "\u0000" + next.distro;
  const base = () => `/api/projects/${encodeURIComponent(shown.project)}`;

  function openItem(item) {
    if (item?.kind === "wo" || item?.wo_id) {
      const wo = (wos?.() ?? []).find((entry) => entry.wo_id === item.wo_id);
      return wo ? openWo(wo) : openView("wo");
    }
    if (item?.kind === "login") return openView("connections");
    return openView("wo");
  }

  function selectTab(next, { focus = false } = {}) {
    if (tab === "overview" && next !== "overview") void markSeen(false);
    tab = next;
    const overviewOn = tab === "overview";
    showPanels();
    if (focus) $(TAB_IDS[tab][0]).focus();
    plan?.show(tab === "plan");
    release?.show(tab === "release");
    if (overviewOn) { viewedAt = Date.now(); void load(); }
  }

  function showPanels() {
    for (const name of TABS) {
      const [tabId, panelId] = TAB_IDS[name];
      const on = name === tab;
      $(tabId).setAttribute("aria-selected", String(on));
      $(tabId).tabIndex = on ? 0 : -1;
      $(panelId).hidden = !on;
    }
  }

  async function markSeen(force) {
    const through = data?.seen_through;
    if (!shown || !through || (!force && (!viewedAt || Date.now() - viewedAt < SEEN_AFTER_MS))) return false;
    const project = shown.project;
    viewedAt = 0;
    try {
      await api("POST", `/api/projects/${encodeURIComponent(project)}/overview/seen`, { through });
      return true;
    } catch { return false; }
  }

  async function load({ refresh = false } = {}) {
    clearTimeout(timer);
    if (!active || stopped || !shown || tab !== "overview") return;
    const request = ++seq;
    const key = shown.key;
    try {
      const next = await api("GET", base() + "/overview" + (refresh ? "?refresh=1" : ""));
      if (request !== seq || stopped || shown?.key !== key) return;
      data = next;
      paint();
    } catch (error) {
      if (request !== seq || stopped || shown?.key !== key) return;
      paintError("Chưa tải được tổng quan: " + (errorText ? errorText(error) : String(error?.message ?? error)));
    }
    if (active && !stopped && tab === "overview") timer = setTimeout(load, POLL_MS);
  }

  function paintError(message) {
    const root = $("#project-overview");
    root.replaceChildren(t("p", message, "error"));
  }

  function header() {
    const { project, health, top_action: top } = data;
    const chip = t("span", health?.label ?? NA, "chip" + (HEALTH_TONE[health?.level] ? " " + HEALTH_TONE[health.level] : ""));
    const kids = [
      field("Mục tiêu", project.goal ?? NA),
      el("p", { className: "ov-field" }, t("span", "Sức khỏe: ", "note"), chip, t("span", " " + (health?.reason ?? ""))),
    ];
    if (top) {
      kids.push(el("div", { className: "ov-top" },
        t("p", "Việc quan trọng nhất cần bạn hôm nay", "ov-top-label"),
        t("p", top.title, "ov-top-title"), t("p", top.reason, "note"),
        button("Mở việc này", () => openItem(top), "primary")));
    } else {
      kids.push(t("p", "Không có việc cần bạn hôm nay.", "ov-top-none"));
    }
    return el("section", { className: "ov-block ov-head", ariaLabel: "Đầu trang" }, ...kids);
  }

  function progress() {
    const p = data.progress;
    const list = el("ol", { className: "ov-stages" });
    p.stages.forEach((name, index) => {
      const item = t("li", name, index === p.current ? "current" : index < (p.current ?? -1) ? "done" : "");
      if (index === p.current) item.setAttribute("aria-current", "step");
      list.append(item);
    });
    const est = p.est_days && Number.isFinite(p.est_days.min) && Number.isFinite(p.est_days.max)
      ? `${p.est_days.min}–${p.est_days.max} ngày` : NA;
    return block("Tiến độ",
      field("Mốc hiện tại", p.current === null ? NA : p.stages[p.current]), list,
      field("Việc đã xong", p.total ? `${p.done}/${p.total}` : "chưa có việc nào"),
      field("Bắt đầu mốc", p.started_at ? formatTime(p.started_at) : NA), field("Dự kiến", est));
  }

  function waiting() {
    if (!data.waiting.length) return block("Chờ bạn", t("p", "Không có việc nào đang chờ bạn.", "note"));
    const shownItems = data.waiting.slice(0, WAITING_SHOWN);
    const more = data.waiting.length - shownItems.length;
    return block("Chờ bạn (" + data.waiting.length + ")", el("ul", { className: "ov-list" }, ...shownItems.map((item) => el("li", {},
      t("p", item.title, "ov-item-title"), t("p", item.reason, "note"),
      ...(item.since ? [t("p", "Chờ từ " + formatTime(item.since), "note")] : []),
      button("Mở", () => openItem(item))))),
      ...(more > 0 ? [button(`Xem cả ${data.waiting.length} việc ở trang Việc`, () => openView("wo"), "link")] : []));
  }

  function running() {
    if (!data.running.length) return block("Đang chạy", t("p", "Không có việc nào đang chạy.", "note"));
    return block("Đang chạy", el("ul", { className: "ov-list" }, ...data.running.map((row) => el("li", {},
      t("p", row.title, "ov-item-title"),
      field("Ghế", row.seat ? row.seat + (row.account ? ` (${row.account})` : "") : NA),
      field("Bước", row.step ? row.step + (row.elapsed_ms === null ? "" : `, đã chạy ${formatDuration(row.elapsed_ms)}`) : NA),
      field("Bước kế", row.next ?? NA),
      button("Mở", () => openItem(row))))));
  }

  function since() {
    const activity = data.activity ?? { events: [], summary: null };
    const known = new Map(activity.events.map((event) => [event.id, event]));
    const lines = activity.summary?.length
      ? activity.summary.map((line) => ({ text: line.text, event: known.get(line.event_id) }))
      : activity.events.map((event) => ({ text: event.text, event }));
    const kids = [];
    if (!lines.length) kids.push(t("p", "Không có gì mới từ lần trước bạn mở.", "note"));
    else {
      kids.push(t("p", activity.summary?.length ? "Trưởng dự án tóm tắt từ danh sách sự kiện." : "Danh sách sự kiện mới.", "note"));
      const titles = new Map((wos?.() ?? []).map((wo) => [wo.wo_id, wo.title || wo.wo_id]));
      kids.push(el("ul", { className: "ov-list" }, ...lines.map(({ text, event }) => {
        const title = event?.ref ? titles.get(event.ref) : null;
        return el("li", {},
          t("p", (event ? formatTime(event.at) + " · " : "") + (title && !activity.summary?.length ? title + ": " : "") + text),
          ...(title ? [button("Xem việc", () => openItem({ wo_id: event.ref }), "link")] : []));
      })));
    }
    const actions = el("div", { className: "toolbar" });
    if (data.seen_through) {
      actions.append(button("Đã xem", async () => { if (await markSeen(true)) await load(); }));
    }
    actions.append(button("Làm mới", () => load({ refresh: true })));
    kids.push(actions);
    return block("Từ lần trước bạn mở", ...kids);
  }

  function next() {
    if (!data.next.length) return block("Tiếp theo", t("p", "Không có việc trong hàng đợi.", "note"));
    return block("Tiếp theo", el("ul", { className: "ov-list" }, ...data.next.map((row) => el("li", {},
      t("p", row.title, "ov-item-title"), field("Người làm", row.owner ?? NA)))));
  }

  function decisions() {
    if (data.decisions === null) return block("Quyết định đã ký", t("p", NA, "note"));
    if (!data.decisions.length) return block("Quyết định đã ký", t("p", "Chưa có quyết định nào.", "note"));
    return block("Quyết định đã ký", el("ul", { className: "ov-list" }, ...data.decisions.map((row) => el("li", {},
      t("p", formatTime(row.at) + " · " + row.action), t("p", "Bạn gõ: “" + row.typed + "”", "note"),
      ...(row.wo_id ? [button("Xem hồ sơ " + row.wo_id, () => openItem({ wo_id: row.wo_id }), "link")] : [])))));
  }

  function metrics() {
    const m = data.metrics;
    return block("Số đo và chi phí",
      field("Tổng số việc", String(m.total)), field("Đang làm", String(m.running)),
      field("Đang chờ", String(m.waiting)), field("Đã xong", String(m.done)),
      field("Đạt ở lượt rà đầu", m.first_pass_rate === null ? NA : `${m.first_pass_rate}% của ${m.reviewed} việc đã rà`),
      field("Lượt rà", m.review_runs === null ? NA : `${m.review_runs} lượt, bình quân ${m.review_avg.toLocaleString("vi-VN")} lượt mỗi việc`),
      field("Thời gian chạy (cộng các lượt)", m.run_ms === null ? NA : formatDuration(m.run_ms)),
      field("Tiền API", spendText(m.api)),
      el("p", { className: "note" }, "Hạn mức thuê bao tính theo tài khoản, xem ở ",
        button("trang Hạn mức", () => openView("overview"), "link"), "."));
  }

  function risks() {
    const list = (items) => (items === null ? t("p", NA, "note") : !items.length ? t("p", "Không có.", "note")
      : el("ul", { className: "ov-list" }, ...items.map((item) => t("li", String(item)))));
    return block("Rủi ro và câu hỏi mở", t("h4", "Rủi ro"), list(data.risks), t("h4", "Câu hỏi chưa trả lời"), list(data.questions));
  }

  function documents() {
    const kids = [el("div", { className: "toolbar" }, ...data.documents.map((entry) => (entry.available
      ? button(entry.title, () => readDoc(entry))
      : t("span", entry.title + ": " + NA, "note"))))];
    if (doc) {
      kids.push(el("div", { className: "ov-doc" },
        el("div", { className: "toolbar" }, t("strong", doc.title), button("Đóng", () => { doc = null; paint(); })),
        doc.text ? el("pre", { className: "ov-doc-text", textContent: doc.text, tabIndex: 0 }) : t("p", doc.message ?? NA, "note")));
    }
    return block("Tài liệu", ...kids);
  }

  // Chỉ lần mở tài liệu mới nhất của đúng dự án được hiện (OpenAI API rà A25-3).
  async function readDoc(entry) {
    const key = shown?.key;
    const request = ++docSeq;
    const current = () => request === docSeq && shown?.key === key && !stopped;
    try {
      const result = await api("GET", base() + "/documents/" + encodeURIComponent(entry.doc_id));
      if (!current()) return;
      doc = { title: entry.title, text: typeof result.text === "string" ? result.text : "", message: result.message };
    } catch (error) {
      if (!current()) return;
      doc = { title: entry.title, text: "", message: "Chưa mở được tài liệu: " + (errorText ? errorText(error) : "") };
    }
    paint();
    $("#project-overview .ov-doc-text")?.focus?.();
  }

  function paint() {
    if (!data) return;
    const root = $("#project-overview");
    // Giữ tiêu điểm theo nhãn và thứ tự trong các nút cùng nhãn.
    const buttons = (label) => [...root.querySelectorAll("button")].filter((node) => node.textContent === label);
    const focusedLabel = root.contains(document.activeElement) ? document.activeElement.textContent : null;
    const focusedIndex = focusedLabel === null ? -1 : buttons(focusedLabel).indexOf(document.activeElement);
    root.replaceChildren(header(), el("div", { className: "ov-grid" },
      waiting(), running(), since(), next(), progress(), decisions(), metrics(), risks(), documents()));
    $("#page-title").textContent = "Dự án " + data.project.name;
    if (focusedLabel) {
      const same = buttons(focusedLabel);
      (same[focusedIndex] ?? same.at(-1))?.focus?.({ preventScroll: true });
    }
  }

  async function paintSummary() {
    const list = projects?.() ?? [];
    const table = $("#projects-summary");
    const request = ++summarySeq;
    if (list.length < 2) { table.hidden = true; $("#chat-projects").hidden = false; return; }
    let rows;
    try { rows = (await api("GET", "/api/projects/summary")).projects; }
    catch { if (request === summarySeq) { table.hidden = true; $("#chat-projects").hidden = false; } return; }
    if (request !== summarySeq || !active || shown) return;
    $("#chat-projects").hidden = true;
    table.hidden = false;
    // Màn hẹp ẩn đầu cột: mỗi ô tự mang nhãn của cột (CSS ::before).
    const cell = (label, ...kids) => { const td = el("td", {}, ...kids); td.dataset.label = label; return td; };
    const body = el("tbody", {}, ...rows.map((row) => el("tr", {},
      el("th", { scope: "row" }, button(row.name, () => pickProject(row.name, row.distro), "link")),
      cell("Giai đoạn", row.stage ?? NA),
      cell("Sức khỏe", t("span", row.health?.label ?? NA, "chip" + (HEALTH_TONE[row.health?.level] ? " " + HEALTH_TONE[row.health.level] : "")),
        t("p", row.health?.reason ?? "", "note")),
      cell("Việc đang chờ", String(row.waiting)),
      cell("Việc cần bạn nhất", row.top_action ? row.top_action.title : "Không có việc cần bạn"))));
    table.replaceChildren(el("table", { className: "ov-summary" },
      t("caption", "Tất cả dự án"),
      el("thead", {}, el("tr", {}, ...["Dự án", "Giai đoạn", "Sức khỏe", "Việc đang chờ", "Việc cần bạn nhất"]
        .map((label) => el("th", { scope: "col", textContent: label })))), body));
  }

  // Trả true khi đã mở lượt tải cho dự án vừa chọn.
  function refresh() {
    if (!active || stopped) return false;
    const next = target();
    if (!next) {
      if (shown) void markSeen(false);
      shown = null; data = null; doc = null;
      clearTimeout(timer);
      $("#home-tabs").hidden = true;
      $("#project-overview").hidden = true;
      $("#project-plan").hidden = true;
      $("#project-release").hidden = true;
      $("#chat-panel").hidden = true;
      plan?.show(false);
      release?.show(false);
      $("#page-title").textContent = "Tất cả dự án";
      void paintSummary();
      timer = setTimeout(refresh, POLL_MS);
      return false;
    }
    $("#projects-summary").hidden = true;
    $("#home-tabs").hidden = false;
    // Đổi màn đặt lại tiêu đề chung "Trò chuyện"; đang ở thẻ nào của dự án cũng phải ghi tên dự án.
    $("#page-title").textContent = "Dự án " + next.project;
    if (shown?.key !== keyOf(next)) {
      if (shown) void markSeen(false);
      shown = { ...next, key: keyOf(next) };
      data = null; doc = null;
      $("#project-overview").replaceChildren(t("p", "Đang tải tổng quan…", "note"));
      selectTab("overview");
      return true;
    }
    showPanels();
    if (tab === "plan") plan?.show(true);
    if (tab === "release") release?.show(true);
    return false;
  }

  // Danh sách dự án vừa về: vẽ ngay nếu dự án đang nhắm tới đổi, không chờ nhịp 15 giây (máy có một dự án từng trống màn).
  function sync() {
    if (!active || stopped) return;
    const next = target();
    if ((next ? keyOf(next) : null) !== (shown?.key ?? null) || !next) refresh();
  }

  return {
    start() {
      $("#tab-overview").onclick = () => selectTab("overview");
      $("#tab-plan").onclick = () => selectTab("plan");
      $("#tab-release").onclick = () => selectTab("release");
      $("#tab-chat").onclick = () => selectTab("chat");
      $("#home-tabs").onkeydown = (event) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const at = TABS.indexOf(tab);
        const nextTab = event.key === "Home" ? TABS[0] : event.key === "End" ? TABS.at(-1)
          : TABS[(at + (event.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length];
        selectTab(nextTab, { focus: true });
      };
    },
    // Gọi mỗi lần đổi màn hoặc đổi dự án.
    show(on) {
      if (!on && active) { void markSeen(false); clearTimeout(timer); seq++; }
      active = on;
      if (!on) { plan?.show(false); release?.show(false); }
      if (on && !refresh() && shown && tab === "overview") { viewedAt = Date.now(); void load(); }
    },
    refresh, sync,
    openChat() { if (shown) selectTab("chat", { focus: true }); },
    stop() { stopped = true; clearTimeout(timer); },
  };
}
