// V1.7 R27, R28 & V1.18: khung phải có ba thẻ Luồng, Ngữ cảnh và Việc. Thẻ Ngữ cảnh chỉ đọc dữ liệu AO ghi, cộng ghi chú dự án.
import { FLOW_DRAWER_QUERY, KINDS, RAIL_DRAWER_QUERY, flowState, seatOf } from "./shell.js";

const TAB_NAMES = Object.freeze(["flow", "context", "work"]);
const INPUT_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);
const isEditable = (node) => {
  if (!node) return false;
  if (INPUT_TAGS.has(String(node.tagName ?? node.tag ?? "").toUpperCase())) return true;
  if (node.isContentEditable === true) return true;
  const ce = node.getAttribute?.("contenteditable");
  return ce === "" || ce === "true" || ce === "plaintext-only";
};

// C118-07: trước khi trả focus khi rời Việc trên màn hẹp, mở lại ngăn kéo nguồn nếu nút nguồn còn; mất hàng WO thì về nút bật ngăn kéo.
export function closeWorkDrawer({
  $, shell,
  media = (q) => (typeof matchMedia === "function" ? matchMedia(q) : { matches: false }),
  restoreOpener = false, source = "main", hasTarget = false,
} = {}) {
  if (!restoreOpener) return null;
  const narrowRail = Boolean(media(RAIL_DRAWER_QUERY)?.matches);
  const narrowFlow = Boolean(media(FLOW_DRAWER_QUERY)?.matches);
  if (source === "rail" && narrowRail) {
    if (hasTarget) {
      shell?.openDrawer?.("rail", { focus: false });
      return null;
    }
    shell?.closeDrawer?.({ focus: false });
    return $?.("#rail-toggle") ?? null;
  }
  if (source === "flow" && narrowFlow) {
    if (hasTarget) {
      shell?.openDrawer?.("flow", { focus: false });
      return null;
    }
    shell?.closeDrawer?.({ focus: false });
    return $?.("#flow-toggle") ?? null;
  }
  shell?.closeDrawer?.({ focus: false });
  return narrowFlow ? ($?.("#flow-toggle") ?? null) : null;
}

// C118-16: cập nhật WO đích trước khi mở ngăn kéo phải trên màn hẹp để không gửi lại GET của WO cũ.
export function openWorkPane({
  wo, opener = null, shell, context, dashboard,
  media = (q) => (typeof matchMedia === "function" ? matchMedia(q) : { matches: false }),
  doc = typeof document !== "undefined" ? document : null,
  run = (fn) => fn(),
} = {}) {
  if (!wo?.wo_id) return Promise.resolve();
  const activeOpener = opener ?? doc?.activeElement ?? null;
  dashboard?.preparePaneWo?.(wo);
  try {
    shell?.closeDrawer?.({ focus: false });
    if (media(FLOW_DRAWER_QUERY)?.matches) {
      shell?.openDrawer?.("flow", { focus: false });
    }
    context?.openWork?.(wo, { opener: activeOpener });
  } catch (error) {
    dashboard?.cancelPanePrepare?.();
    throw error;
  }
  return run(() => dashboard.openPaneWo(wo));
}

const EFFORTS = new Map([["low", "thấp"], ["medium", "trung bình"], ["high", "cao"], ["xhigh", "rất cao"], ["max", "tối đa"]]);
const NOTE_STATE = new Map([["secret", "Có phần giống bí mật hoặc đường dẫn bị cấm: AI không được đọc tệp này. Nếu chỉ là địa chỉ web đứng trước email thì thêm dấu / sau địa chỉ."],
  ["big", "Quá dài nên AO bỏ qua. Tách thành các tệp dưới 64 KB."]]);
const NOTE_ERRORS = [["NOTES_SECRET", "Nội dung có phần giống bí mật hoặc đường dẫn bị cấm nên AO không nhận. Địa chỉ web đứng trước email thì thêm dấu / sau địa chỉ."], ["NOTES_BODY", "Cần có tên và nội dung, nội dung tối đa 16.000 ký tự."],
  ["NOTES_BIG", NOTE_STATE.get("big")], ["NOTES_MISSING", "Ghi chú này không còn trong thư mục."], ["NOTES_PROJECT", "Tên dự án này không tạo được thư mục ghi chú trên Windows."],
  ["NOTES_NAME", "Đã có quá nhiều ghi chú trùng tên này. Đặt tên khác."], ["NOTES_DIR", "Thư mục ghi chú đang bị thay bằng một liên kết hoặc tệp khác."]];
const modelText = ({ provider, model, effort }) => seatOf(provider) + [model && " · " + model, effort && " · suy nghĩ " + (EFFORTS.get(effort) ?? effort)].filter(Boolean).join("");

// Các nhóm chữ của thẻ. Chỉ nói điều AO có ghi; lượt cũ chưa ghi thì nói chưa ghi.
export function contextRows(view) {
  const { run } = view, closed = view.status === "merged" || view.status === "discarded";
  const kind = KINDS.get(view.kind);
  const groups = [{ title: "Model và mức suy nghĩ", items: [
    "Loại việc: " + (kind ?? "chưa gắn") + (kind && view.mode !== "can_bang" ? " (chế độ đang chọn không dùng bảng loại việc)" : ""),
    ...(closed ? [] : [["coder", "Người viết"], ["auditor", "Người rà"]].filter(([role]) => view.next?.[role]).map(([role, label]) => label + ": " + modelText(view.next[role]))),
    ...(run?.effort ? ["Lượt viết gần nhất: " + modelText(run)] : []),
    ...(view.audit?.effort ? ["Lượt rà gần nhất: " + modelText(view.audit)] : []),
  ] }];
  groups.push({ title: "Bài học đã đưa cho người viết", items: !run ? [view.lessons_on ? "Chưa có lượt viết nào." : "Đang tắt."]
    : !run.lessons ? ["Lượt này chạy từ bản cũ, chưa ghi lại bài học."]
      : run.lessons.length ? run.lessons.map(({ id, title }) => title || id)
        : [view.lessons_on ? "Không có bài nào khớp ở lượt gần nhất." : "Đang tắt."] });
  groups.push({ title: "Bản đồ code", items: [!view.code_map_on ? "Đang tắt." : !run ? "Đang bật, chưa có lượt viết nào."
    : run.code_map ? "Đã gửi kèm ở lượt viết gần nhất." : "Đang bật, nhưng lượt viết gần nhất không có bản đồ."] });
  groups.push({ title: "Luật đang áp", items: [...view.rules.flatMap(({ items }) => items.map(({ t }) => t)),
    ...(view.answer_rule ? ["Người rà trả lời ngắn gọn"] : [])] });
  return groups;
}

// target(): dự án đang chọn, hoặc null.
export function createContext({
  $, el, api, target, doc = document, errorText = (error) => error.message,
  wait = setTimeout, cancel = clearTimeout, now = Date.now,
  onWorkTab = () => {}, onCloseWork = () => {},
}) {
  let works = [], active = false, currentTab = "flow", picked = "", stopped = false;
  let workOpener = null; // { el, woId } nút đã mở tab Việc để Escape / Đóng việc trả focus
  const drafts = new Map(); // dự án -> ghi chú viết dở (D5-04)
  let loadedAt = 0;
  let seq = 0, noteSeq = 0, place = null, optionsKey = null, bodyKey = null, statusKey = null, searchTimer = null, typed = 0;
  const node = (tag, textContent, className = "") => el(tag, { textContent, className });
  const keyOf = (at) => (at ? at.distro + "/" + at.project : "");
  const same = (at) => keyOf(at) === keyOf(place);
  const query = (extra = {}) => new URLSearchParams({ ...place, ...extra }).toString();
  const noteText = (error) => NOTE_ERRORS.find(([code]) => error.message.includes(code))?.[1] ?? errorText(error);

  // Owner chưa chọn thì lấy việc đang chạy, rồi việc mới nhất còn mở của dự án.
  const listed = () => works.filter((wo) => !place || (wo.project === place.project && wo.distro === place.distro));
  function current(list) {
    return list.find(({ wo_id }) => wo_id === picked) ?? list.find(({ status }) => status === "running") ?? list.findLast(({ status }) => !["merged", "discarded"].includes(status)) ?? list.at(-1) ?? null;
  }

  async function paintWo() {
    const list = listed(), wo = current(list), box = $("#context-wo");
    const key = JSON.stringify([keyOf(place), list.map(({ wo_id, title }) => [wo_id, title])]);
    // Danh sách đang mở bằng phím thì không dựng lại khi không đổi.
    if (key !== optionsKey) {
      optionsKey = key;
      box.replaceChildren(...(list.length ? [...list].reverse().map(({ wo_id, title }) => el("option", { value: wo_id, textContent: title || wo_id }))
        : [el("option", { value: "", textContent: "Chưa có WO nào" })]));
    }
    box.disabled = !list.length;
    box.value = wo?.wo_id ?? "";
    const request = ++seq;
    loadedAt = now();
    if (!wo) { bodyKey = null; $("#context-body").replaceChildren(); $("#context-error").hidden = true; return; }
    let view, problem = "";
    try { view = await api("GET", "/api/wo/" + encodeURIComponent(wo.wo_id) + "/context"); } catch (error) { problem = "Chưa tải được ngữ cảnh: " + errorText(error); }
    if (request !== seq || stopped) return;
    $("#context-error").textContent = problem;
    $("#context-error").hidden = !problem;
    if (!view) { if (bodyKey?.startsWith(wo.wo_id + "\n") !== true) $("#context-body").replaceChildren(); return; }
    const state = flowState(wo).text, groups = contextRows({ ...view, status: wo.status });
    const next = wo.wo_id + "\n" + JSON.stringify([state, groups]);
    if (next === bodyKey) return;
    bodyKey = next;
    $("#context-body").replaceChildren(node("p", `${wo.wo_id} · ${state}`, "note"), ...groups.map(({ title, items }) =>
      el("section", {}, node("h4", title), el("ul", {}, ...items.map((text) => node("li", text))))));
  }

  function noteRow({ file, state }) {
    if (state !== "ok") return el("div", { className: "note-row" }, node("strong", file), node("p", NOTE_STATE.get(state) ?? "", "warn"));
    const body = node("p", "", "chat-text"), at = place;
    const details = el("details", { className: "note-row" }, node("summary", file), body);
    details.ontoggle = async () => {
      if (!details.open || body.textContent) return;
      body.textContent = "Đang mở…";
      try { const reply = await api("GET", "/api/notes?" + new URLSearchParams({ ...at, file })); body.textContent = reply.text; }
      catch (error) { body.textContent = ""; details.open = false; $("#notes-message").textContent = noteText(error); }
    };
    return details;
  }

  // Chỉ tải khi mở thẻ, đổi dự án, tìm hoặc vừa lưu: không hỏi ổ đĩa theo nhịp.
  async function paintNotes() {
    const request = ++noteSeq, text = $("#notes-search").value.trim();
    $("#notes").hidden = !place;
    if (!place) return;
    try {
      if (text) {
        const { found } = await api("GET", "/api/notes?" + query({ q: text }));
        if (request !== noteSeq || stopped) return;
        $("#notes-message").textContent = found.length ? `${found.length} đoạn khớp nhất` : "Không có đoạn nào khớp.";
        $("#notes-list").replaceChildren(...found.map(({ file, heading, body }) => el("div", { className: "note-row" },
          node("strong", file + (heading ? " › " + heading : "")), node("p", body, "chat-text"))));
        return;
      }
      const { notes, limited } = await api("GET", "/api/notes?" + query());
      if (request !== noteSeq || stopped) return;
      $("#notes-message").textContent = (notes.length ? `${notes.length} ghi chú của ${place.project}.` : `Dự án ${place.project} chưa có ghi chú.`)
        + (limited ? " Có phần AO không đọc vì quá giới hạn hoặc không mở được." : "");
      $("#notes-list").replaceChildren(...notes.map(noteRow));
    } catch (error) {
      if (request !== noteSeq || stopped) return;
      $("#notes-list").replaceChildren();
      $("#notes-message").textContent = "Chưa tải được ghi chú: " + noteText(error);
    }
  }

  function keepDraft() {
    if (place) drafts.set(keyOf(place), { name: $("#notes-name").value, text: $("#notes-text").value, query: $("#notes-search").value });
  }
  function showDraft() {
    const draft = drafts.get(keyOf(place));
    $("#notes-name").value = draft?.name ?? "";
    $("#notes-text").value = draft?.text ?? "";
    $("#notes-new").open = Boolean(draft?.name || draft?.text);
    $("#notes-search").value = draft?.query ?? "";
  }

  function sync({ force = false } = {}) {
    if (!active || stopped) return;
    const next = target();
    const moved = !same(next);
    if (moved) { keepDraft(); place = next; showDraft(); $("#notes-list").replaceChildren(); $("#notes-message").textContent = ""; }
    const key = JSON.stringify([keyOf(place), picked, listed().map(({ wo_id, status, runs, kind }) => [wo_id, status, runs?.length, kind])]);
    // Owner đổi mức suy nghĩ hay công tắc ở màn khác thì thẻ theo kịp trong vài giây (D5-09).
    if (force || key !== statusKey || now() - loadedAt >= 5000) { statusKey = key; void paintWo(); }
    if (force || moved) void paintNotes();
  }

  const tabs = () => TAB_NAMES.map((name) => $("#tab-" + name)).filter(Boolean);
  function setBodyWorkClass(on) {
    const list = doc.body?.classList;
    if (!list) return;
    if (on) list.add?.("work-pane-open");
    else list.remove?.("work-pane-open");
  }
  function findWorkFocusTarget(saved) {
    if (!saved) return { target: null, source: "main" };
    const source = saved.source || "main";
    const rail = $("#rail");
    const flow = $("#flow");
    if (saved.el && saved.el.isConnected !== false && typeof saved.el.focus === "function") {
      if (source === "rail") {
        if (!rail || rail.contains?.(saved.el)) return { target: saved.el, source };
      } else if (source === "flow") {
        if (!flow || flow.contains?.(saved.el)) return { target: saved.el, source };
      } else {
        return { target: saved.el, source };
      }
    }
    if (saved.woId) {
      const safeId = String(saved.woId).replace(/["\\]/g, "\\$&");
      if (source === "rail") {
        const railButtons = typeof rail?.querySelectorAll === "function"
          ? [...rail.querySelectorAll("button")].filter((n) => n.dataset?.woId === saved.woId)
          : [];
        const exact = railButtons.find((n) =>
          (saved.project === undefined || (n.dataset?.woProject ?? "") === saved.project)
          && (saved.distro === undefined || (n.dataset?.woDistro ?? "") === saved.distro))
          ?? railButtons[0]
          ?? (typeof doc.querySelector === "function"
            ? (() => {
              const found = doc.querySelector(`[data-wo-id="${safeId}"]`);
              return found && (!rail || rail.contains?.(found)) ? found : null;
            })()
            : null);
        return { target: exact && typeof exact.focus === "function" ? exact : null, source };
      }
      if (source === "flow") {
        const flowButtons = typeof flow?.querySelectorAll === "function"
          ? [...flow.querySelectorAll("button")]
          : [];
        const match = flowButtons.find((n) => n.dataset?.woOpen === saved.woId)
          ?? flowButtons.find((n) => n.dataset?.wo === saved.woId)
          ?? (typeof doc.querySelector === "function"
            ? (() => {
              for (const sel of [`[data-wo-open="${safeId}"]`, `[data-wo="${safeId}"]`]) {
                const found = doc.querySelector(sel);
                if (found && (!flow || flow.contains?.(found))) return found;
              }
              return null;
            })()
            : null);
        return { target: match && typeof match.focus === "function" ? match : null, source };
      }
      if (typeof doc.querySelector === "function") {
        const selectors = saved.fromChat
          ? [`[data-wo-open="${safeId}"]`, `[data-wo-id="${safeId}"]`, `[data-wo="${safeId}"]`]
          : [`[data-wo-id="${safeId}"]`, `[data-wo-open="${safeId}"]`, `[data-wo="${safeId}"]`];
        for (const sel of selectors) {
          const fallback = doc.querySelector(sel);
          if (fallback && typeof fallback.focus === "function") {
            const fbSource = rail?.contains?.(fallback) ? "rail" : flow?.contains?.(fallback) ? "flow" : "main";
            return { target: fallback, source: fbSource };
          }
        }
      }
    }
    return { target: null, source };
  }
  function choose(name, { focus = false, restoreOpener = false } = {}) {
    const targetName = TAB_NAMES.includes(name) ? name : "flow";
    const wasWork = currentTab === "work";
    currentTab = targetName;
    active = targetName === "context";
    for (const tabName of TAB_NAMES) {
      const tab = $("#tab-" + tabName);
      const pane = $("#" + tabName + "-pane");
      const on = tabName === targetName;
      if (tab) {
        tab.setAttribute?.("aria-selected", String(on));
        tab.tabIndex = on ? 0 : -1;
        if (on && focus) tab.focus?.();
      }
      if (pane) pane.hidden = !on;
    }
    setBodyWorkClass(targetName === "work");
    if (wasWork !== (targetName === "work")) onWorkTab(targetName === "work");
    if (wasWork && targetName !== "work") {
      const saved = workOpener;
      workOpener = null;
      const plan = restoreOpener ? findWorkFocusTarget(saved) : { target: null, source: saved?.source || "main" };
      const fallbackTarget = onCloseWork({
        restoreOpener,
        source: plan.source,
        hasTarget: Boolean(plan.target),
      });
      if (restoreOpener) {
        if (plan.target) plan.target.focus();
        else if (fallbackTarget && typeof fallbackTarget.focus === "function") fallbackTarget.focus();
        else $("#tab-flow")?.focus?.();
      }
    }
    sync({ force: true });
  }
  function closeWork({ restoreOpener = true } = {}) {
    if (currentTab !== "work") return;
    choose("flow", { restoreOpener });
  }
  function openWork(wo, { opener = null } = {}) {
    const elOpener = opener ?? doc.activeElement ?? null;
    const insideWorkPane = Boolean(!opener && elOpener && $("#work-pane")?.contains?.(elOpener));
    if (!insideWorkPane || !workOpener) {
      const rail = $("#rail");
      const flow = $("#flow");
      const source = elOpener?.dataset?.woSource
        || (elOpener && rail?.contains?.(elOpener) ? "rail"
          : elOpener && flow?.contains?.(elOpener) ? "flow"
            : "main");
      workOpener = {
        el: insideWorkPane ? null : elOpener,
        woId: wo?.wo_id ?? "",
        fromChat: Boolean(elOpener?.dataset?.woOpen),
        source,
        project: elOpener?.dataset?.woProject,
        distro: elOpener?.dataset?.woDistro,
      };
    } else if (wo?.wo_id) {
      workOpener = { ...workOpener, woId: wo.wo_id };
    }
    if (wo?.wo_id) picked = wo.wo_id;
    choose("work", { focus: false });
    ($("#work-pane-close") ?? $("#tab-work"))?.focus?.();
  }
  function handleEscape(event) {
    if (event?.key !== "Escape" || currentTab !== "work") return;
    if (doc.querySelector?.("dialog[open]")) return;
    const flow = $("#flow");
    const activeEl = doc.activeElement ?? null;
    const targetEl = event.target ?? null;
    const insideFlow = Boolean(flow && (
      (activeEl && flow.contains?.(activeEl))
      || (targetEl && flow.contains?.(targetEl))
    ));
    if (!insideFlow) return;
    if (isEditable(targetEl) || isEditable(activeEl)) return;
    event.preventDefault?.();
    event.stopPropagation?.();
    closeWork({ restoreOpener: true });
  }

  return {
    start() {
      $("#tab-flow").onclick = () => choose("flow");
      $("#tab-context").onclick = () => choose("context");
      if ($("#tab-work")) $("#tab-work").onclick = () => choose("work");
      if ($("#work-pane-close")) $("#work-pane-close").onclick = () => closeWork({ restoreOpener: true });
      for (const tab of tabs()) tab.onkeydown = (event) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const names = TAB_NAMES.filter((name) => Boolean($("#tab-" + name)));
        const idx = Math.max(0, names.indexOf(currentTab));
        const nextName = event.key === "Home" ? names[0]
          : event.key === "End" ? names.at(-1)
          : event.key === "ArrowRight" ? names[(idx + 1) % names.length]
          : names[(idx - 1 + names.length) % names.length];
        choose(nextName, { focus: true });
      };
      $("#flow")?.addEventListener?.("keydown", handleEscape);
      doc.addEventListener?.("keydown", handleEscape);
      $("#context-wo").onchange = () => { picked = $("#context-wo").value; sync(); };
      $("#notes-search").oninput = () => { typed++; cancel(searchTimer); searchTimer = wait(() => void paintNotes(), 250); };
      $("#notes-open").onclick = async () => {
        try { await api("POST", "/api/notes/open", { ...place }); } catch (error) { $("#notes-message").textContent = noteText(error); }
      };
      $("#notes-form").onsubmit = async (event) => {
        event.preventDefault();
        const save = $("#notes-save"), name = $("#notes-name"), text = $("#notes-text"), at = place, typedAt = typed;
        if (save.disabled || !at) return;
        // Dự án vừa đổi mà thẻ chưa theo kịp: chuyển thẻ trước, chữ ở lại với dự án cũ.
        if (!same(target())) { sync(); return; }
        save.disabled = name.disabled = text.disabled = true;
        let message;
        try {
          const { file } = await api("POST", "/api/notes", { ...at, title: name.value, text: text.value });
          // Lưu xong mà Owner đã sang dự án khác thì chỉ xóa nháp của dự án cũ.
          if (same(at)) { name.value = text.value = ""; $("#notes-new").open = false; } else drafts.set(keyOf(at), { ...drafts.get(keyOf(at)), name: "", text: "" });
          message = `Đã lưu ${file}${same(at) ? "" : " vào " + at.project}.`;
          if (same(at)) { if (typed === typedAt) $("#notes-search").value = ""; await paintNotes(); }
        } catch (error) { message = "Chưa lưu: " + noteText(error); }
        finally { save.disabled = name.disabled = text.disabled = false; }
        $("#notes-message").textContent = message;
      };
    },
    setWork({ wos }) { works = wos; sync(); },
    sync: () => sync(),
    // Owner vừa mở một WO ở nơi khác thì thẻ này theo WO đó.
    pick(wo) { picked = wo.wo_id; sync(); },
    choose,
    openWork,
    closeWork,
    tab: () => currentTab,
    stop() {
      stopped = true;
      cancel(searchTimer);
      $("#flow")?.removeEventListener?.("keydown", handleEscape);
      doc.removeEventListener?.("keydown", handleEscape);
    },
  };
}
