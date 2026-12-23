// V1.7 đợt 3: màn Trò chuyện với Trưởng dự án. Chữ của model chỉ hiện bằng textContent; mọi nút là do màn này dựng từ dữ liệu AO đã kiểm.
import { formatV03Error, KINDS, flowState, renderRichError, seatOf, spinner, woDoing, woSeatLabel } from "./shell.js";

const ERRORS = new Map([
  ["PL_TEXT", "Tin phải có chữ và dài tối đa 4.000 ký tự."],
  ["PL_SECRET", "Chưa gửi: tin có thứ giống mật khẩu, khóa hoặc đường dẫn bị cấm. Bỏ phần đó rồi gửi lại. Địa chỉ web đứng trước email thì thêm dấu / sau địa chỉ."],
  ["PL_PROVIDER", "Trưởng dự án vừa đổi sang hãng khác nên chưa gửi. Xem lại ô Trưởng dự án rồi gửi lại."],
  ["PL_ACCOUNT", "Tài khoản Trưởng dự án vừa đổi nên chưa gửi. Xem lại ô Trưởng dự án rồi gửi lại."],
  ["PL_BUSY", "Trưởng dự án đang trả lời, chờ xong hoặc bấm Dừng."],
  ["PL_STOPPED", "App đang thoát."],
  ["PL_PROJECT", "Dự án này không còn trong app."],
  ["PL_DRAFT", "Đề xuất này không còn. Nhờ Trưởng dự án soạn lại."],
  ["PL_DRAFT_USED", "Đề xuất này đã được giao rồi."],
  ["PL_DRAFT_AFTER", "Giao đề xuất đứng trước đã rồi mới xếp hàng được đề xuất này."],
  ["WO_SPEC", "WO chưa hợp lệ: cần tiêu đề, nội dung và ít nhất một mẫu tệp được sửa đúng dạng (ví dụ src/**)."],
]);
const TIERS = new Map([["green", "Green"], ["yellow", "Yellow"]]);
export const chatError = (error, fallback = (e) => e.message) => ERRORS.get(String(error?.message ?? "").trim()) ?? fallback(error);

// Dòng hoạt động: lời dẫn giữ nguyên, việc khác nói rõ là gì.
const activityText = ({ kind, text }) => (kind === "run" ? "Chạy lệnh " + text : text);
export const seconds = (since, now) => {
  const all = Math.max(0, Math.floor((now - Date.parse(since)) / 1000));
  return all < 60 ? all + " giây" : Math.floor(all / 60) + " phút " + (all % 60) + " giây";
};

const ACTIVE_ROLE_LABEL = new Map([
  ["coder", "Viết code"],
  ["auditor", "Rà soát"],
  ["pl", "Trưởng dự án"],
]);

// V1.18: chip trạng thái chữ + màu dùng chung cho các .draft-card trong trò chuyện.
export function woCardChip(wo, { rejected = false } = {}) {
  if (rejected) return { label: "Lỗi", tone: "error", className: "chip wo-chip-error" };
  if (!wo || wo.status === "draft") return { label: "Nháp", tone: "draft", className: "chip wo-chip-draft" };
  if (wo.status === "running") return { label: "Đang chạy", tone: "running", className: "chip wo-chip-running" };
  if (wo.status === "merged") return { label: "Đã merge", tone: "merged", className: "chip wo-chip-merged" };
  const waitingAudit = Boolean(
    wo.needs_reaudit
    || (wo.status === "wait" && (wo.resume || wo.stop_cause === "audit_evidence_missing" || wo.reason === "audit_evidence_missing"))
    || (wo.status === "needs_owner" && (wo.reason === "auditor_open_limit" || wo.audit_limit_kept === true) && wo.resume),
  );
  if (waitingAudit) return { label: "Chờ rà", tone: "review", className: "chip wo-chip-review" };
  if (wo.status === "ready_unreviewed") return { label: "Chưa rà, chờ merge", tone: "ready", className: "chip wo-chip-ready" };
  if (wo.status === "ready" || wo.status === "ready_backlog") return { label: "Chờ merge", tone: "ready", className: "chip wo-chip-ready" };
  if (wo.status === "stopped" || wo.status === "discarded" || wo.status === "wait") {
    return { label: "Dừng", tone: "stopped", className: "chip wo-chip-stopped" };
  }
  return { label: "Lỗi", tone: "error", className: "chip wo-chip-error" };
}

export function woRunningMeta(wo) {
  if (!wo || wo.status !== "running") return "";
  const roleText = wo.active_role
    ? (ACTIVE_ROLE_LABEL.get(wo.active_role) ?? String(wo.active_role))
    : wo.active_step === "test" ? "Chạy test" : "";
  if (!roleText) return "";
  const doneTurns = Array.isArray(wo.runs) ? wo.runs.length : Array.isArray(wo.turns) ? wo.turns.length : 0;
  return `lượt ${doneTurns + 1} · ${roleText}`;
}

// target(): { project, distro } đang chọn hoặc null. projects(): danh sách dự án. runWo(wo): chạy WO như nút ở màn WO.
export function createChat({
  $, el, api, target, projects, projectsReady = null, pickProject, openWo, openWoPane, openWoPage, openView, runWo, canMergeWo,
  blockedWo = () => "", decideWo, errorText, doc = document, ask = (text) => confirm(text),
  suppressEnterSend = () => false,
}) {
  const openInPane = openWoPane ?? openWo;
  const openFullPage = openWoPage ?? openWo;
  const pageLink = (getWo) => {
    const link = el("a", {
      href: "#view=wo",
      className: "wo-page-link",
      textContent: "Mở trang WO",
      onclick: (event) => {
        event?.preventDefault?.();
        openFullPage?.(getWo());
      },
    });
    link.dataset.act = "open-page";
    return link;
  };
  const node = (tag, textContent, className = "") => el(tag, { textContent, className });
  const button = (label, onclick, className = "") => el("button", { type: "button", textContent: label, className, onclick });
  let active = false, stopped = false, timer = null, seq = 0;
  let enterDown = false, enterHeldSinceOverlayClose = false, docListenersAttached = false, attachedWin = null;
  const handledOverlayClose = new WeakMap();
  let shown = null; // { key, project, distro, chatId, rev } của cuộc trò chuyện đang vẽ
  let view = null, works = [], sending = false, switching = false;
  let painted = null, stalePick = false; // B2-03: đúng lựa chọn đang vẽ trên #chat-provider và cờ lệch bản gán khi ô chọn đang focus
  const typed = new Map(); // chữ đang gõ dở, theo dự án
  const cards = new Map(); // đề xuất -> phần tử, dữ liệu, đang sửa, đang gửi
  const parked = new Map(); // D15-01: thẻ đang sửa, đang gửi hoặc báo lỗi của dự án khác; quay lại thì dùng đúng thẻ đó
  const keyOf = ({ project, distro }) => distro + "/" + project;
  const query = () => `distro=${encodeURIComponent(shown.distro)}&project=${encodeURIComponent(shown.project)}`;
  const place = () => ({ distro: shown.distro, project: shown.project });
  const isEnterKey = (event) => event?.key === "Enter" || event?.code === "Enter" || event?.code === "NumpadEnter";
  const isOverlayDialog = (node) => Boolean(node && (node.id === "cmd-dialog" || node.id === "keys-dialog"));
  const clearEnterHold = () => {
    enterDown = false;
    enterHeldSinceOverlayClose = false;
  };
  const handleDocKeydown = (event) => {
    if (isEnterKey(event)) enterDown = true;
  };
  const handleDocKeyup = (event) => {
    if (!isEnterKey(event)) return;
    clearEnterHold();
  };
  const handleWindowBlur = (event) => {
    if (event?.target && event.target !== attachedWin) return;
    clearEnterHold();
  };
  const handleVisibilityChange = () => {
    if (doc?.hidden || doc?.visibilityState === "hidden") clearEnterHold();
  };
  const onOverlayClose = ({ enterDown: held = false, target = null } = {}) => {
    if (stopped) return;
    if (target && typeof target === "object") {
      handledOverlayClose.set(target, (handledOverlayClose.get(target) ?? 0) + 1);
    }
    if (enterDown || held) enterHeldSinceOverlayClose = true;
  };
  const handleDocClose = (event) => {
    const target = event?.target;
    if (stopped || !isOverlayDialog(target)) return;
    const handled = handledOverlayClose.get(target) ?? 0;
    if (handled > 0) {
      if (handled === 1) handledOverlayClose.delete(target);
      else handledOverlayClose.set(target, handled - 1);
      return;
    }
    if (target.open) return;
    onOverlayClose();
  };
  const isSendSuppressed = (event) => Boolean(event?.repeat || enterHeldSinceOverlayClose || suppressEnterSend?.());

  function say(text) {
    const box = $("#chat-error");
    const hasMsg = typeof text === "string" ? Boolean(text) : Boolean(text?.text);
    renderRichError(el, box, text ?? "");
    box.hidden = !hasMsg;
  }

  async function act(operation) {
    const key = shown?.key;
    say("");
    try { return await operation(); } catch (error) { if (shown?.key === key) say(formatV03Error(error, { actionLabel: "Gửi" }) ?? chatError(error, errorText)); return undefined; }
  }

  // --- Thẻ đề xuất ---
  function field(label, control) { return el("label", {}, node("span", label), control); }

  function editForm(card) {
    const { draft } = card, { title, task, tier, allow, kind } = card.edit;
    const fields = {
      title: el("input", { type: "text", value: title, maxLength: 200 }),
      task: el("textarea", { value: task, rows: 8 }),
      tier: el("select", {}, ...[...TIERS].map(([value, text]) => el("option", { value, textContent: text }))),
      kind: el("select", {}, ...[...KINDS].map(([value, text]) => el("option", { value, textContent: text }))),
      allow: el("textarea", { value: allow, rows: 3 }),
    };
    fields.tier.value = tier;
    fields.kind.value = kind;
    for (const [name, control] of Object.entries(fields)) control.oninput = () => { card.edit[name] = control.value; };
    fields.tier.onchange = fields.tier.oninput;
    fields.kind.onchange = fields.kind.oninput;
    // Đang lưu thì khóa ô: chữ gõ thêm lúc này sẽ không có trong WO.
    for (const control of Object.values(fields)) control.disabled = Boolean(card.busy);
    card.first = fields.title;
    return el("div", { className: "draft-edit", id: "draft-edit-" + draft.id },
      field("Tiêu đề", fields.title), field("Nội dung", fields.task), field("Lớp", fields.tier), field("Loại việc", fields.kind),
      field("Tệp được sửa (mỗi dòng một mẫu)", fields.allow));
  }

  const valuesOf = (card) => card.edit
    ? { ...card.edit, allow: card.edit.allow.split(/\r?\n/).map((line) => line.trim()).filter(Boolean) }
    : { title: card.draft.title, task: card.draft.task, tier: card.draft.tier, kind: card.draft.kind, allow: card.draft.allow };

  // Tạo WO rồi, nếu Owner bấm Chạy, chạy luôn. Tạo được mà chạy lỗi thì thẻ vẫn chuyển sang WO đã tạo.
  // queue: WO mới chỉ chạy được sau khi các WO nêu trong đề xuất đã merge.
  async function give(card, andRun, queue = false) {
    if (card.busy) return;
    card.busy = true;
    card.error = "";
    paintCard(card);
    const at = place(), values = valuesOf(card);
    try {
      let wo = works.find(({ wo_id }) => wo_id === card.draft.wo_id) ?? (card.draft.wo_id ? { wo_id: card.draft.wo_id, ...at } : null);
      if (!wo) {
        wo = await api("POST", "/api/pl/draft", { ...at, id: card.draft.id, ...values, ...(queue ? { queue } : {}) });
        card.draft = { ...card.draft, ...values, wo_id: wo.wo_id };
        card.edit = null;
        works = [...works, wo];
      }
      if (andRun) {
        const res = await runWo(wo);
        if (res?.already_handled && res?.message) card.error = res.message;
      }
    } catch (error) {
      if (error?.already_handled && error?.wo?.wo_id) {
        card.draft = { ...card.draft, wo_id: error.wo.wo_id };
        card.edit = null;
        if (!works.some(({ wo_id }) => wo_id === error.wo.wo_id)) works = [...works, error.wo];
      }
      const draftActionLabel = andRun ? "Chạy" : (queue ? "Xếp hàng" : "Lưu nháp");
      card.error = error?.already_handled && error?.detailMessage
        ? error.detailMessage
        : (formatV03Error(error, { actionLabel: draftActionLabel }) ?? chatError(error, errorText));
    } finally {
      card.busy = false;
      paintCard(card);
    }
  }

  const afterText = (card) => card.draft.after.map((item) => {
    if (!item.startsWith("#")) return item;
    const other = card.siblings[Number(item.slice(1)) - 1];
    return other ? `đề xuất ${item.slice(1)}${other.title ? " (" + other.title + ")" : ""}` : item;
  }).join(", ");

  function paintCard(card) {
    const { box, draft, edit, busy, index } = card;
    const focused = box.contains(doc.activeElement) ? doc.activeElement.dataset?.act : null;
    const head = node("p", `Đề xuất ${index + 1} · do AO dựng, chưa có gì chạy`, "note");
    if (draft.rejected) {
      const chip = woCardChip(null, { rejected: true });
      const headRow = el("div", { className: "draft-card-head" }, head, node("span", chip.label, chip.className));
      box.replaceChildren(headRow, node("p", "AO không nhận đề xuất này: " + draft.rejected + ". Nhờ Trưởng dự án soạn lại."));
      return;
    }
    const wo = draft.wo_id ? works.find(({ wo_id }) => wo_id === draft.wo_id) : null;
    const chip = woCardChip(wo);
    const runningMeta = woRunningMeta(wo);
    const blockers = draft.wo_id ? [] : draft.after.filter((item) => works.find(({ wo_id }) => wo_id === (item.startsWith("#") ? card.siblings[Number(item.slice(1)) - 1]?.wo_id : item))?.status !== "merged");
    const actions = [];
    const toolbarItems = [];
    const add = (name, label, onclick, className) => {
      const item = el("button", { type: "button", textContent: label, className: className ?? "" });
      item.onclick = () => onclick(item);
      item.dataset.act = name;
      item.disabled = busy;
      actions.push(item);
      toolbarItems.push(item);
      return item;
    };
    if (draft.wo_id) {
      head.textContent = draft.wo_id;
      if (wo?.status === "draft" && !wo.after_waiting?.length && !wo.after_lost?.length) add("run", "Chạy", () => give(card, true), "primary");
      const openBtn = add("open", "Mở WO", (btnEl) => openInPane?.({ ...place(), ...wo, wo_id: draft.wo_id }, btnEl));
      openBtn.dataset.woOpen = draft.wo_id;
      toolbarItems.push(pageLink(() => ({ ...place(), ...wo, wo_id: draft.wo_id })));
    } else {
      if (blockers.length) {
        add("save", "Xếp hàng", () => give(card, false, true), "primary");
        add("run", "Chạy ngay, không chờ", () => give(card, true));
      } else {
        add("run", "Chạy", () => give(card, true), "primary");
        add("save", "Lưu nháp", () => give(card, false));
      }
      if (edit) add("edit", "Bỏ sửa", () => { card.edit = null; card.error = ""; paintCard(card); });
      else {
        add("edit", "Sửa", () => {
          card.edit = { title: draft.title, task: draft.task, tier: draft.tier, kind: draft.kind, allow: draft.allow.join("\n") };
          paintCard(card);
          card.first.focus();
        });
      }
    }
    if (box.dataset) box.dataset.delegated = draft.wo_id ? "yes" : "";
    const running = wo?.status === "running";
    const chipNode = node("span", chip.label, chip.className);
    if (running) chipNode.prepend?.(spinner(el));
    const headRow = el("div", { className: "draft-card-head" },
      head,
      el("span", { className: "draft-card-meta" },
        chipNode,
        ...(runningMeta ? [node("span", runningMeta, "note wo-running-meta")] : [])));
    // Chưa giao thì luôn cho thấy trọn nội dung sẽ gửi; giao rồi mới thu gọn.
    const label = "Nội dung giao cho người viết";
    // V1.26: việc đã giao hiện gọn: tên, đang làm gì, ai làm bằng model nào.
    const doing = "Trạng thái: " + (wo ? woDoing(wo) || flowState(wo).text : "đã giao");
    const body = edit ? [editForm(card)] : draft.wo_id ? [
      node("h3", draft.title),
      node("p", doing, "flow-state"),
      ...(wo?.roles?.coder ? [node("p", `${woSeatLabel(wo, "coder")} viết · ${woSeatLabel(wo, "auditor")} rà`, "note")] : []),
      el("details", { open: Boolean(card.open), ontoggle: (event) => { card.open = event.target.open; } }, node("summary", label), node("p", draft.task, "chat-text")),
    ] : [
      node("h3", draft.title),
      node("p", `Lớp ${TIERS.get(draft.tier)} · ${KINDS.get(draft.kind) ?? (draft.kind ? `Loại việc lạ (${draft.kind})` : "Chưa gắn loại việc")} · được sửa ${draft.allow.length} mẫu tệp:`, "note"),
      el("ul", { className: "draft-allow" }, ...draft.allow.map((glob) => el("li", {}, node("code", glob)))),
      ...(blockers.length ? [node("p", "Nên merge trước: " + afterText(card) + ". Bấm Xếp hàng thì AO giữ WO này tới lúc đó; tới lượt bạn bấm Chạy.", "note")] : []),
      ...draft.warnings.map((text) => node("p", text, "warn")),
      node("p", label + ":", "note"), node("p", draft.task, "chat-text"),
    ];
    if (card.lost) {
      const kept = el("textarea", { readOnly: true, rows: 6, value: [card.lost.title, card.lost.task, card.lost.allow].join("\n\n") });
      body.push(field("Phần bạn đang sửa ở đây chưa được dùng, vì đề xuất đã được giao ở cửa sổ khác. Chép lại nếu cần:", kept));
    }
    const error = el("div", { className: "error" });
    error.setAttribute("role", "alert");
    const hasCardErr = typeof card.error === "string" ? Boolean(card.error) : Boolean(card.error?.text);
    renderRichError(el, error, card.error ?? "");
    error.hidden = !hasCardErr;
    box.replaceChildren(headRow, ...body, error, el("div", { className: "toolbar" }, ...toolbarItems));
    if (focused) (toolbarItems.find((item) => item.dataset?.act === focused) ?? actions[0])?.focus({ preventScroll: true });
    card.painted = paintKey(card);
  }
  // Thẻ chưa giao cũng đổi theo WO nó phải chờ.
  function paintKey({ draft, siblings }) {
    const statusOf = (id) => works.find(({ wo_id }) => wo_id === id)?.status;
    const wo = works.find(({ wo_id }) => wo_id === draft.wo_id);
    return JSON.stringify(wo
      ? [flowState(wo), woCardChip(wo), woRunningMeta(wo), woDoing(wo), woSeatLabel(wo, "coder"), woSeatLabel(wo, "auditor")]
      : (draft.after ?? []).map((item) => statusOf(item.startsWith("#") ? siblings[Number(item.slice(1)) - 1]?.wo_id : item)));
  }

  // --- WO chờ duyệt của dự án đang mở (R25) ---
  const ready = new Map(); // wo_id -> { box, wo, busy, error }
  function paintReady() {
    const isReady = (wo) => ["ready", "ready_backlog", "ready_unreviewed"].includes(wo.status);
    const list = shown ? works.filter((wo) => isReady(wo) && wo.project === shown.project && wo.distro === shown.distro) : [];
    for (const id of ready.keys()) if (!list.some(({ wo_id }) => wo_id === id)) ready.delete(id);
    const focused = $("#chat-ready").contains(doc.activeElement) ? doc.activeElement : null;
    $("#chat-ready").hidden = !list.length;
    for (const wo of list) {
      const entry = ready.get(wo.wo_id) ?? { box: el("section", { className: "draft-card" }) };
      ready.set(wo.wo_id, entry);
      entry.wo = wo;
      const chip = woCardChip(wo);
      const key = JSON.stringify([wo.status, wo.title, wo.tier, wo.audited_head, wo.reviewed_head, wo.backlog_count, Boolean(wo.needs_reaudit), chip.label, entry.busy, entry.error, blockedWo(wo)]);
      if (entry.painted === key) continue;
      entry.painted = key;
      const decide = (path) => async () => {
        if (entry.busy) return;
        entry.busy = true;
        entry.error = "";
        paintReady();
        try {
          const res = await decideWo(entry.wo, path);
          if (res?.already_handled && res?.message) entry.error = res.message;
        } catch (error) {
          entry.error = error?.already_handled && error?.detailMessage
            ? error.detailMessage
            : (formatV03Error(error, { actionLabel: path === "merge" ? "Merge" : "Trả lại" }) ?? errorText(error));
        }
        entry.busy = false;
        paintReady();
        // Nút vừa bấm bị khóa trong lúc chờ nên mất focus: trả lại khi Owner chưa chọn chỗ khác.
        if (ready.has(wo.wo_id) && [null, doc.body].includes(doc.activeElement ?? null)) {
          entry.buttons.find((item) => item.dataset.act === path)?.focus({ preventScroll: true });
        }
      };
      const act = focused && entry.box.contains(focused) ? focused.dataset?.act : null;
      const blocked = blockedWo(wo);
      const buttons = [["open", "Mở chi tiết WO", (btnEl) => openInPane?.(entry.wo, btnEl)],
        ...(canMergeWo(wo) ? [["merge", "Merge", decide("merge"), "primary"]] : []), ["return", "Trả lại", decide("return")]]
        .map(([name, label, onclick, className]) => {
          const item = el("button", { type: "button", textContent: label, className: className ?? "" });
          item.onclick = () => onclick(item);
          item.dataset.act = name;
          if (name === "open") item.dataset.woOpen = wo.wo_id;
          item.disabled = Boolean(entry.busy) || (name !== "open" && Boolean(blocked));
          return item;
        });
      entry.buttons = buttons;
      const openPageEl = pageLink(() => entry.wo);
      const error = el("div", { className: "error" });
      error.setAttribute("role", "alert");
      const hasEntryErr = typeof entry.error === "string" ? Boolean(entry.error) : Boolean(entry.error?.text);
      renderRichError(el, error, entry.error ?? "");
      error.hidden = !hasEntryErr;
      entry.box.setAttribute("aria-label", "Chờ duyệt: " + wo.wo_id);
      const count = Number.isInteger(wo.backlog_count) ? wo.backlog_count : (wo.backlog_items?.length ?? 0);
      const subtitle = wo.status === "ready_backlog"
        ? `${wo.wo_id} · còn ${count} lỗi đã chốt để sau, xem diff trước khi merge`
        : wo.status === "ready_unreviewed" ? `${wo.wo_id} · chưa có AI nào rà, chỉ qua test; xem diff trước khi merge`
        : `${wo.wo_id} · AI khác đã rà đạt, xem diff trước khi merge`;
      const headRow = el("div", { className: "draft-card-head" },
        node("strong", wo.title),
        node("span", chip.label, chip.className));
      entry.box.replaceChildren(
        headRow, node("p", subtitle, "note"),
        ...(blocked ? [node("p", blocked, "warn")] : []), error,
        el("div", { className: "toolbar" }, ...buttons, openPageEl),
      );
      if (act) [...buttons, openPageEl].find((item) => item.dataset?.act === act)?.focus({ preventScroll: true });
    }
    const order = list.map(({ wo_id }) => ready.get(wo_id).box), box = $("#chat-ready-list");
    if (order.length !== box.children.length || order.some((item, i) => box.children[i] !== item)) box.replaceChildren(...order);
  }

  // --- Tin nhắn ---
  function messageNode(message) {
    const who = message.from === "owner" ? "Bạn" : message.from === "pl" ? `Trưởng dự án · ${seatOf(message.provider)}` : "AI Orchestra";
    const box = el("article", { className: "chat-message from-" + message.from });
    box.dataset.id = message.id;
    box.append(node("p", who, "note"));
    if (message.text) {
      if (message.from === "system" && (message.error_kind === "v03" || message.technical)) {
        const p = el("div", { className: "chat-text" });
        const rich = message.error_kind === "v03"
          ? formatV03Error({
            error_kind: "v03",
            technical: message.technical || message.text,
            has_other_checks: Boolean(message.has_other_checks),
          }, { actionLabel: "Gửi" })
          : { text: message.text, technical: message.technical };
        renderRichError(el, p, rich ?? { text: message.text, technical: message.technical ?? "" });
        box.append(p);
      } else {
        box.append(node("p", message.text, "chat-text"));
      }
    }
    (message.drafts ?? []).forEach((draft, index) => {
      const card = parked.get(draft.id) ?? { box: el("section", { className: "draft-card" }) };
      parked.delete(draft.id);
      Object.assign(card, { draft, index, siblings: message.drafts });
      if (draft.wo_id && card.edit && !card.busy) { card.lost = card.edit; card.edit = null; }
      card.box.setAttribute("aria-label", "Đề xuất WO " + (index + 1));
      cards.set(draft.id, card);
      paintCard(card);
      box.append(card.box);
    });
    const other = message.quota && view.providers.find((provider) => provider !== message.quota);
    if (other) {
      let busy = false;
      const sw = button(`Chuyển sang ${seatOf(other)}`, () => act(async () => {
        if (busy || switching) return;
        busy = true;
        sw.disabled = true;
        try {
          await switchTo(other);
          // Đưa lại câu hỏi vào ô nhập để Owner chỉ phải bấm Gửi.
          const input = $("#chat-input");
          if (!input.value.trim()) input.value = lastAsked;
          input.focus();
        } finally {
          busy = false;
          sw.disabled = false;
        }
      }));
      box.append(sw);
    }
    return box;
  }

  // Tin đã vẽ chỉ đổi ở các thẻ của nó: cập nhật đúng thẻ, giữ nguyên phần tử để không mất ô đang gõ hay nút đang chọn.
  function updateCards(message) {
    for (const draft of message.drafts ?? []) {
      const card = cards.get(draft.id), changed = JSON.stringify(card.draft) !== JSON.stringify(draft);
      Object.assign(card, { draft, siblings: message.drafts });
      // D4-07: đề xuất được giao ở cửa sổ khác thì phần đang gõ ở đây vẫn còn để sao chép.
      if (draft.wo_id && card.edit && !card.busy) { card.lost = card.edit; card.edit = null; }
      if (changed && !card.busy) paintCard(card);
    }
  }

  let lastAsked = "";
  function paintMessages(messages) {
    const log = $("#chat-log");
    const nearEnd = doc.documentElement.scrollHeight - (doc.defaultView.scrollY + doc.defaultView.innerHeight) < 160;
    let last = null;
    for (const message of messages) {
      if (message.from === "owner") lastAsked = message.text;
      const old = [...log.children].find((item) => item.dataset.id === message.id);
      if (old) { updateCards(message); continue; }
      last = messageNode(message);
      log.append(last);
    }
    $("#chat-empty").hidden = Boolean(log.children.length);
    // Câu trả lời dài thì cho thấy từ đầu câu; đang đọc tin cũ thì không kéo xuống.
    if (last && nearEnd) last.scrollIntoView({ block: last.offsetHeight > doc.defaultView.innerHeight / 2 ? "start" : "end" });
  }

  const viewBinding = (data) => ({
    provider: data.provider,
    hasAccountId: Object.hasOwn(data, "account_id"),
    accountId: Object.hasOwn(data, "account_id") ? (data.account_id ?? null) : null,
    accountLabel: data.account_label ?? "",
    plBound: Boolean(data.pl_bound),
  });
  const sameBinding = (a, b) => Boolean(a && b
    && a.provider === b.provider
    && a.hasAccountId === b.hasAccountId
    && a.accountId === b.accountId
    && a.accountLabel === b.accountLabel
    && a.plBound === b.plBound);

  function paintProvider(pick, data) {
    const b = viewBinding(data);
    // B1-05, B2-03: hiển thị rõ tài khoản Trưởng dự án đang gắn và chốt đúng lựa chọn đã vẽ trên ô chọn.
    pick.replaceChildren(...data.providers.map((id) => {
      const text = id === b.provider && b.accountId ? `${seatOf(id)} · ${b.accountLabel || b.accountId}` : seatOf(id);
      const option = el("option", { value: id, textContent: text });
      if (id === b.provider && b.hasAccountId) option.dataset.accountId = b.accountId ?? "";
      return option;
    }));
    pick.value = b.provider;
    pick.disabled = b.plBound;
    pick.dataset.paintedProvider = b.provider;
    pick.dataset.paintedAccountId = b.hasAccountId ? (b.accountId ?? "") : "";
    painted = b;
    stalePick = false;
  }

  function syncStalePicker(message) {
    if (!view) return;
    const pick = $("#chat-provider");
    if (doc.activeElement === pick) pick.blur();
    paintProvider(pick, view);
    turnKey = null;
    paintTurn();
    say(message);
  }

  // Đang đổi hãng thì khóa nút Gửi: câu hỏi chỉ đi tới hãng đang hiện trên màn.
  async function switchTo(provider, beforeRefresh = null) {
    switching = true;
    paintTurn();
    try {
      await api("PUT", "/api/pl/provider", { provider });
      if (view) {
        view.provider = provider;
        if (Object.hasOwn(view, "account_id") && !view.pl_bound) view.account_id = null;
      }
    } finally {
      beforeRefresh?.();
      await refresh();
      switching = false;
      if (view) {
        turnKey = null;
        paintTurn();
      }
    }
  }

  let turnKey = null;
  function paintTurn() {
    const { turn, busy_project: busy, provider, account_id: accountId = null, account_label: accountLabel = "", pl_bound: plBound = false } = view;
    const pick = $("#chat-provider");
    const focused = doc.activeElement === pick;
    const next = viewBinding(view);
    const mismatch = !painted || !sameBinding(painted, next);
    const wasStale = stalePick;
    if (!focused || !painted) {
      if (mismatch) {
        paintProvider(pick, view);
        if (wasStale && !switching) say("Tài khoản Trưởng dự án vừa đổi nên ô chọn đã cập nhật; xem lại rồi gửi lại.");
      }
    } else if (mismatch && !switching) {
      // B2-03: bản gán đổi từ tab khác khi ô chọn đang có focus -> khóa Gửi cho tới khi ô chọn vẽ lại.
      stalePick = true;
      say("Tài khoản Trưởng dự án vừa đổi ở cửa sổ khác; rời ô chọn để cập nhật rồi gửi lại.");
    } else if (!mismatch && stalePick) {
      stalePick = false;
    }
    const now = Date.now();
    const key = JSON.stringify([
      turn?.stage, turn?.provider, turn?.account_id ?? null, turn?.activity,
      busy, provider, accountId, accountLabel, plBound, sending, switching, focused, stalePick,
      painted?.provider ?? null, painted?.accountId ?? null,
    ]);
    if (turn) $("#chat-time").textContent = seconds(turn.since, now);
    if (key === turnKey) return;
    turnKey = key;
    $("#chat-turn").hidden = !turn;
    if (turn) {
      const who = seatOf(turn.provider) + (turn.account_id ? ` (${turn.account_id})` : "");
      $("#chat-stage").textContent = turn.stage === "prepare" ? "Đang chuẩn bị máy…" : who + " đang trả lời…";
      $("#chat-stage").prepend?.(spinner(el));
      $("#chat-activity").replaceChildren(...turn.activity.map((item) => node("li", activityText(item))));
    }
    $("#chat-send").hidden = Boolean(turn);
    $("#chat-send").disabled = Boolean(busy) || sending || switching || stalePick || !painted;
    $("#chat-stop").hidden = !turn;
    $("#chat-busy").hidden = !busy;
    $("#chat-busy").textContent = busy ? `Trưởng dự án đang trả lời ở dự án ${busy} trên cùng máy. Xong rồi mới gửi được ở đây.` : "";
  }

  // Chưa chọn dự án thì không có chỗ để trò chuyện: mời chọn.
  function paintChoice() {
    const list = projects();
    $("#chat-choose").hidden = false;
    $("#chat").hidden = true;
    // Lần mở đầu máy công ty khởi động mất khoảng 15 giây: nói đang tải, không báo nhầm là chưa có dự án.
    const loading = !list.length && projectsReady?.() === false;
    const key = JSON.stringify([list, loading]);
    if ($("#chat-projects").dataset.rendered === key) return;
    $("#chat-projects").dataset.rendered = key;
    $("#chat-choose-text").textContent = loading ? "Đang tải danh sách dự án…"
      : list.length ? "Chọn dự án để xem tổng quan và trò chuyện với Trưởng dự án." : "Chưa có dự án nào. Bấm \"Thêm dự án\" ở khung trái trước.";
    $("#chat-projects").replaceChildren(...list.map(({ name, distro }) => button(name, () => pickProject(name, distro))));
  }

  function park() {
    for (const [id, card] of cards) if (card.edit || card.lost || card.busy || card.error) parked.set(id, Object.assign(card, { key: shown.key, chatId: shown.chatId }));
    cards.clear();
  }

  // Rời dự án: giữ chữ đang gõ ở ô nhập và ở các thẻ đề xuất.
  function leave() {
    if (shown) typed.set(shown.key, $("#chat-input").value);
    park();
    shown = null;
    painted = null;
    stalePick = false;
  }

  // G9-02: cuộc trò chuyện bị bắt đầu lại ở cửa sổ khác, hoặc app vừa mở lại: chữ đang sửa ở thẻ vẫn còn để chép.
  const kept = new Map(); // theo dự án
  function keepEdits() {
    // Vẽ xong mà thẻ không có trong cuộc trò chuyện nữa thì chỉ còn giữ được chữ.
    for (const [id, { key, edit, lost }] of parked) {
      if (key !== shown.key) continue;
      parked.delete(id);
      for (const text of [edit, lost]) if (text) kept.set(key, [kept.get(key), [text.title, text.task, text.allow].join("\n\n")].filter(Boolean).join("\n\n---\n\n"));
    }
    paintKept();
  }
  function paintKept() {
    const value = shown ? kept.get(shown.key) ?? "" : "";
    $("#chat-kept").hidden = !value;
    $("#chat-kept-text").value = value;
  }

  function enter(next) {
    const input = $("#chat-input");
    leave();
    shown = { ...next, key: keyOf(next), chatId: "", rev: 0 };
    view = null;
    painted = null;
    stalePick = false;
    turnKey = null;
    lastAsked = "";
    say("");
    $("#chat-send").disabled = true;
    input.value = typed.get(shown.key) ?? "";
    $("#chat-log").replaceChildren();
    paintReady();
    paintKept();
    $("#chat-title").textContent = "Dự án " + next.project;
    $("#chat-empty").hidden = true;
    $("#chat-turn").hidden = true;
  }

  async function refresh() {
    clearTimeout(timer);
    if (!active || stopped) return;
    const request = ++seq;
    const next = target();
    if (!next) { leave(); paintChoice(); timer = setTimeout(refresh, 1000); return; }
    $("#chat-choose").hidden = true;
    $("#chat").hidden = false;
    if (shown?.key !== keyOf(next)) enter(next);
    try {
      const data = await api("GET", `/api/pl?${query()}&chat_id=${encodeURIComponent(shown.chatId)}&after=${shown.rev}`);
      if (request !== seq || stopped) return;
      // Cuộc trò chuyện mới (bấm Bắt đầu lại hoặc app vừa mở lại): vẽ từ đầu.
      if (data.chat_id !== shown.chatId) {
        park();
        $("#chat-log").replaceChildren();
        lastAsked = "";
      }
      Object.assign(shown, { chatId: data.chat_id, rev: data.rev });
      view = data;
      paintMessages(data.messages);
      keepEdits();
      paintTurn();
      $("#chat-offline").hidden = true;
    } catch (error) {
      if (request !== seq || stopped) return;
      $("#chat-offline").hidden = false;
      $("#chat-offline").textContent = "Chưa tải được cuộc trò chuyện: " + chatError(error, errorText);
    }
    if (active && !stopped) timer = setTimeout(refresh, view?.turn ? 1000 : 3000);
  }

  async function send(event) {
    // C120-01 / C120-11: một chốt chống gửi duy nhất mọi đường gửi đều đi qua
    // (chặn phím lặp, Enter còn đang giữ từ lúc đóng bảng lệnh/hộp phím tắt tới keyup Enter đầu tiên, hoặc trong 300ms sau khi đóng).
    if (isSendSuppressed(event)) return;
    const input = $("#chat-input"), text = input.value;
    if (!view || view.turn || view.busy_project || sending || switching || !text.trim()) return;
    const pick = $("#chat-provider");
    const next = viewBinding(view);
    // B2-03: chỉ gửi đúng account_id/hãng đang hiện trên ô chọn; nếu bản gán đổi mà ô chọn chưa vẽ lại thì khóa Gửi, vẽ lại rồi báo.
    if (!painted || stalePick || !sameBinding(painted, next) || pick.value !== painted.provider) {
      $("#chat-send").disabled = true;
      syncStalePicker("Tài khoản Trưởng dự án vừa đổi nên chưa gửi. Xem lại ô Trưởng dự án rồi gửi lại.");
      return;
    }
    const key = shown.key;
    const shownPick = painted;
    const payload = {
      ...place(), text, provider: shownPick.provider,
      ...(shownPick.hasAccountId ? { account_id: shownPick.accountId } : {}),
    };
    sending = true;
    paintTurn();
    const done = await act(async () => { await api("POST", "/api/pl/send", payload); return true; });
    sending = false;
    if (done) {
      if (typed.get(key) === text) typed.delete(key);
      // Gõ thêm trong lúc gửi thì giữ lại.
      if (shown?.key === key && input.value === text) input.value = "";
    }
    if (view) paintTurn();
    await refresh();
  }

  return {
    start() {
      if (!docListenersAttached) {
        docListenersAttached = true;
        attachedWin = doc?.defaultView ?? (typeof window === "object" && doc === globalThis.document ? window : null);
        doc?.addEventListener?.("keydown", handleDocKeydown, true);
        doc?.addEventListener?.("keyup", handleDocKeyup, true);
        doc?.addEventListener?.("close", handleDocClose, true);
        doc?.addEventListener?.("visibilitychange", handleVisibilityChange);
        attachedWin?.addEventListener?.("blur", handleWindowBlur);
        attachedWin?.addEventListener?.("pagehide", clearEnterHold);
      }
      const submit = (event) => {
        event?.preventDefault?.();
        void send(event);
      };
      $("#chat-form").onsubmit = submit;
      // Enter hoặc Ctrl+Enter gửi, Shift+Enter xuống dòng; đang ghép dấu tiếng Việt thì Enter chỉ chốt chữ.
      $("#chat-input").onkeydown = (event) => {
        if (!isEnterKey(event) || event.shiftKey || event.isComposing || event.keyCode === 229) return;
        submit(event);
      };
      // C120-11: áp dụng cùng chốt cho nút Gửi (gồm cả Ctrl+Enter) trước khi trình duyệt kích hoạt submit form.
      $("#chat-send").onkeydown = (event) => {
        if (!isEnterKey(event) || event.isComposing || event.keyCode === 229) return;
        if (event.altKey || event.metaKey) {
          if (isSendSuppressed(event)) event.preventDefault?.();
          return;
        }
        submit(event);
      };
      $("#chat-stop").onclick = () => act(async () => { await api("POST", "/api/pl/stop", place()); await refresh(); $("#chat-input").focus(); });
      $("#chat-reset").onclick = () => act(async () => {
        if ($("#chat-log").children.length && !ask("Bắt đầu lại? Cuộc trò chuyện này sẽ mất. WO đã giao vẫn còn.")) return;
        const { key, chatId } = shown;
        await api("POST", "/api/pl/reset", place());
        // Tự bấm ở đây và đã đồng ý bỏ thẻ của đúng dự án này; trong lúc chờ có thể đã sang dự án khác hoặc cuộc mới (G10-01).
        if (shown?.key === key && shown.chatId === chatId) cards.clear();
        for (const [id, card] of parked) if (card.key === key && card.chatId === chatId) parked.delete(id);
        await refresh();
        $("#chat-input").focus();
      });
      $("#chat-input").onfocus = () => {
        if (!view || switching) return;
        if (stalePick || !painted || !sameBinding(painted, viewBinding(view))) {
          syncStalePicker("Tài khoản Trưởng dự án vừa đổi nên ô chọn đã cập nhật; xem lại rồi gửi lại.");
        }
      };
      $("#chat-provider").onblur = () => {
        if (!view || switching) return;
        if (stalePick || !painted || !sameBinding(painted, viewBinding(view))) {
          syncStalePicker("Tài khoản Trưởng dự án vừa đổi nên ô chọn đã cập nhật; xem lại rồi gửi lại.");
        }
      };
      $("#chat-provider").onchange = (event) => act(async () => {
        const pick = event.target;
        if (view && view.pl_bound) {
          syncStalePicker("Dự án vừa được gán tài khoản Trưởng dự án ở cửa sổ khác; đã cập nhật ô chọn.");
          return;
        }
        await switchTo(pick.value, () => { pick.blur(); turnKey = null; });
      });
      $("#chat-kept-close").onclick = () => { kept.delete(shown?.key); paintKept(); $("#chat-input").focus(); };
    },
    // on: màn Trò chuyện đang mở. Gọi lại khi đổi dự án.
    async show(on) {
      active = on;
      clearTimeout(timer);
      if (on) await refresh();
      else seq++;
    },
    setWork({ wos }) {
      works = wos;
      for (const card of cards.values()) {
        if (!card.busy && !card.draft.rejected && card.painted !== paintKey(card)) paintCard(card);
      }
      paintReady();
    },
    onOverlayClose,
    stop() {
      stopped = true;
      clearTimeout(timer);
      clearEnterHold();
      if (docListenersAttached) {
        docListenersAttached = false;
        doc?.removeEventListener?.("keydown", handleDocKeydown, true);
        doc?.removeEventListener?.("keyup", handleDocKeyup, true);
        doc?.removeEventListener?.("close", handleDocClose, true);
        doc?.removeEventListener?.("visibilitychange", handleVisibilityChange);
        attachedWin?.removeEventListener?.("blur", handleWindowBlur);
        attachedWin?.removeEventListener?.("pagehide", clearEnterHold);
        attachedWin = null;
      }
    },
  };
}
