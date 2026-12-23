// V1.20: toàn bộ chuỗi phím tắt, mô tả, bảng lệnh Ctrl+K (Cmd+K trên Mac) và hộp Phím tắt.
// Không dùng innerHTML; mọi chữ từ dữ liệu được chèn bằng textContent.
import { FLOW_DRAWER_QUERY, RAIL_DRAWER_QUERY, SETTINGS_GROUPS, VIEWS, flowState } from "./shell.js";
import { THEME_LABELS, THEME_MODES } from "./theme.js";

export const CHORD_TIMEOUT_MS = 1000;
export const PALETTE_ENTER_GUARD_MS = 300;
export const MAX_PALETTE_RESULTS = 30;
// Không chiếm các phím của trình duyệt / hệ điều hành.
export const RESERVED_BROWSER_MOD_KEYS = Object.freeze(["w", "t", "n", "r", "l"]);

export const SHORTCUTS = Object.freeze([
  Object.freeze({ id: "palette", keys: "Ctrl+K", macKeys: "Cmd+K", label: "Mở bảng lệnh nhanh", group: "Chung" }),
  Object.freeze({ id: "search", keys: "/", label: "Tìm WO hoặc dự án ở cột trái", group: "Điều hướng" }),
  Object.freeze({ id: "go-chat", keys: "g c", label: "Về Trò chuyện", group: "Điều hướng" }),
  Object.freeze({ id: "go-wo", keys: "g w", label: "Mở Tất cả WO", group: "Điều hướng" }),
  Object.freeze({ id: "go-settings", keys: "g s", label: "Mở Cài đặt", group: "Điều hướng" }),
  Object.freeze({ id: "shortcuts", keys: "?", label: "Mở bảng phím tắt", group: "Trợ giúp" }),
  Object.freeze({ id: "escape", keys: "Esc", label: "Đóng hộp thoại, menu hoặc khung đang mở", group: "Chung" }),
]);

export const SHORTCUTS_NOTE = "Các phím đơn bị bỏ qua khi con trỏ ở trong ô nhập (trừ Ctrl+K và Esc).";

export const PALETTE_GROUPS = Object.freeze([
  Object.freeze({ id: "command", label: "Lệnh" }),
  Object.freeze({ id: "view", label: "Điều hướng" }),
  Object.freeze({ id: "project", label: "Dự án" }),
  Object.freeze({ id: "wo", label: "WO" }),
]);

const PALETTE_GROUP_ORDER = new Map(PALETTE_GROUPS.map((g, i) => [g.id, i]));
const THEME_ORDER = Object.freeze(["light", "dark", "system"].filter((m) => THEME_MODES.includes(m)));
const EDITABLE_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);

export function isEditableTarget(node) {
  if (!node) return false;
  if (EDITABLE_TAGS.has(String(node.tagName ?? node.tag ?? "").toUpperCase())) return true;
  if (node.isContentEditable === true) return true;
  const ce = node.getAttribute?.("contenteditable");
  return ce === "" || ce === "true" || ce === "plaintext-only";
}

// Bỏ dấu tiếng Việt và đưa về chữ thường để so khớp đơn giản ("giao viec" khớp "Giao việc").
export function foldText(text) {
  return String(text ?? "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/đ/gi, "d")
    .toLowerCase();
}

const isBoundary = (str, idx) => idx === 0 || /[\s\-_/.:·()[\]]/.test(str[idx - 1]);

function subsequenceScore(needle, haystack) {
  if (!needle || !haystack || needle.length > haystack.length) return 0;
  let hi = 0;
  let first = -1;
  let prev = -2;
  let score = 0;
  for (let ni = 0; ni < needle.length; ni++) {
    const ch = needle[ni];
    let found = -1;
    for (let i = hi; i < haystack.length; i++) {
      if (haystack[i] === ch) {
        found = i;
        break;
      }
    }
    if (found === -1) return 0;
    if (first === -1) first = found;
    if (found === prev + 1) score += 12;
    if (isBoundary(haystack, found)) score += 16;
    score += 4;
    prev = found;
    hi = found + 1;
  }
  const span = prev - first + 1;
  return Math.max(1, score - Math.max(0, span - needle.length) * 1.5);
}

export function fuzzyScore(query, item) {
  const q = foldText(query).trim();
  if (!q) return 1;
  const label = foldText(item?.label ?? "");
  const all = foldText([item?.label, item?.subtitle, item?.keywords].filter(Boolean).join(" "));
  const words = q.split(/\s+/).filter(Boolean);
  if (!words.length) return 1;

  if (label === q) return 1000;
  if (label.startsWith(q)) return 850 - Math.min(80, (label.length - q.length) * 0.5);

  const wordBonus = (text) => {
    let bonus = 0;
    for (const w of words) {
      const idx = text.indexOf(w);
      if (idx === 0) bonus += 24;
      else if (idx > 0 && isBoundary(text, idx)) bonus += 14;
    }
    return bonus;
  };

  if (words.every((w) => label.includes(w))) return 650 + wordBonus(label);
  if (words.every((w) => all.includes(w))) return 500 + wordBonus(all);

  const compact = words.join("");
  if (compact.length < 2) return 0;
  const lblSub = subsequenceScore(compact, label);
  if (lblSub > 0) return 220 + lblSub;
  if (words.length === 1) {
    const allSub = subsequenceScore(compact, all);
    if (allSub > 0) return 100 + allSub;
  }
  return 0;
}

export function filterPaletteItems(items, query, limit = MAX_PALETTE_RESULTS) {
  const list = Array.isArray(items) ? items : [];
  const cap = Number.isInteger(limit) && limit > 0 ? limit : MAX_PALETTE_RESULTS;
  const q = foldText(query).trim();
  let picked;
  if (!q) {
    picked = list
      .map((item, idx) => ({ item, idx, groupOrder: PALETTE_GROUP_ORDER.get(item.group) ?? 99 }))
      .sort((a, b) => a.groupOrder - b.groupOrder || a.idx - b.idx)
      .slice(0, cap)
      .map(({ item }) => item);
  } else {
    picked = list
      .map((item, idx) => ({
        item,
        idx,
        score: fuzzyScore(q, item),
        groupOrder: PALETTE_GROUP_ORDER.get(item.group) ?? 99,
      }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || a.groupOrder - b.groupOrder || a.idx - b.idx)
      .slice(0, cap)
      .map(({ item }) => item);
  }
  const byGroup = new Map();
  for (const item of picked) {
    const listForGroup = byGroup.get(item.group) ?? [];
    listForGroup.push(item);
    byGroup.set(item.group, listForGroup);
  }
  const groups = [];
  const flat = [];
  for (const grp of PALETTE_GROUPS) {
    const grpItems = byGroup.get(grp.id);
    if (!grpItems?.length) continue;
    groups.push({ id: grp.id, label: grp.label, items: grpItems });
    flat.push(...grpItems);
  }
  return { groups, flat };
}

export function shortcutDisplay(entry, { mac = false } = {}) {
  if (!entry) return "";
  return mac && entry.macKeys ? entry.macKeys : entry.keys;
}

export function buildPaletteItems({
  views = VIEWS,
  settingsGroups = SETTINGS_GROUPS,
  work = { wos: [], projects: [] },
  themeMode = "",
  actions = {},
} = {}) {
  const items = [];
  const shortcutById = new Map(SHORTCUTS.map((s) => [s.id, s]));

  // (c) Lệnh
  items.push({
    id: "cmd:new-wo",
    group: "command",
    label: "Giao việc mới",
    subtitle: "Tạo WO mới",
    keywords: "giao viec moi tao wo them cong viec",
    run: () => actions.openNewWo?.(),
  });
  items.push({
    id: "cmd:read-limits",
    group: "command",
    label: "Đọc lại hạn mức",
    subtitle: "Làm mới hạn mức máy hiện tại",
    keywords: "doc lai han muc quota lam moi",
    run: () => actions.readLimits?.(),
  });
  for (const mode of THEME_ORDER) {
    const name = THEME_LABELS[mode] ?? mode;
    items.push({
      id: `cmd:theme:${mode}`,
      group: "command",
      label: `Đổi giao diện: ${name}`,
      subtitle: themeMode === mode ? "Đang dùng" : "Giao diện",
      keywords: `doi giao dien theme ${name} ${mode}`,
      run: () => actions.setTheme?.(mode),
    });
  }
  items.push({
    id: "cmd:shortcuts",
    group: "command",
    label: "Phím tắt",
    subtitle: "Xem danh sách phím tắt",
    shortcut: shortcutById.get("shortcuts")?.keys ?? "?",
    keywords: "phim tat shortcut ban phim tro giup ?",
    run: (opener) => actions.openShortcuts?.({ opener }),
  });
  items.push({
    id: "cmd:quit",
    group: "command",
    label: "Thoát app",
    subtitle: "Dừng mọi ghế và tắt hẳn AI Orchestra",
    keywords: "thoat app tat dung quit exit",
    run: () => actions.quitApp?.(),
  });

  // (a) Điều hướng: mọi view / mục Cài đặt hiện có (dùng đúng openView)
  items.push({
    id: "view:home",
    group: "view",
    label: views.home?.title ?? "Trò chuyện",
    subtitle: "Màn chính",
    shortcut: shortcutById.get("go-chat")?.keys ?? "g c",
    keywords: "home chat tro chuyen truong du an",
    run: () => actions.openView?.("home"),
  });
  items.push({
    id: "view:wo",
    group: "view",
    label: "Tất cả WO",
    subtitle: views.wo?.title ?? "Việc (WO)",
    shortcut: shortcutById.get("go-wo")?.keys ?? "g w",
    keywords: `tat ca wo viec danh sach bang ${views.wo?.title ?? ""}`,
    run: () => {
      actions.showAll?.();
      return actions.openView?.("wo");
    },
  });
  items.push({
    id: "view:projects",
    group: "view",
    label: "Tất cả dự án",
    subtitle: "Bỏ lọc dự án",
    keywords: "tat ca du an projects bo loc chon du an",
    run: () => (actions.openAllProjects ? actions.openAllProjects() : actions.openProject?.({ name: "", distro: "" })),
  });
  const seenViews = new Set(["home", "wo"]);
  for (const grp of settingsGroups) {
    for (const item of grp.items) {
      seenViews.add(item.view);
      const pageTitle = views[item.view]?.title ?? "";
      const subParts = [grp.label];
      if (pageTitle && pageTitle !== item.label) subParts.push(pageTitle);
      const extraKw = item.view === "overview" ? " limits han muc quota" : "";
      items.push({
        id: `view:${item.view}`,
        group: "view",
        label: item.label,
        subtitle: subParts.join(" · "),
        shortcut: item.view === "settings" ? (shortcutById.get("go-settings")?.keys ?? "g s") : "",
        keywords: `${item.view} ${grp.label} ${pageTitle} cai dat${extraKw}`,
        run: () => actions.openView?.(item.view),
      });
    }
  }
  for (const [view, meta] of Object.entries(views)) {
    if (seenViews.has(view)) continue;
    const extraKw = view === "overview" ? " limits han muc quota muc su dung" : "";
    items.push({
      id: `view:${view}`,
      group: "view",
      label: meta?.title ?? view,
      subtitle: view === "overview" ? "Mức sử dụng" : "Điều hướng",
      keywords: `${view} ${meta?.title ?? ""}${extraKw}`,
      run: () => actions.openView?.(view),
    });
  }

  // (b) Dự án và WO đã tải sẵn (không gọi mạng thêm)
  for (const proj of Array.isArray(work?.projects) ? work.projects : []) {
    if (!proj?.name) continue;
    items.push({
      id: `project:${proj.distro ?? ""}/${proj.name}`,
      group: "project",
      label: proj.name,
      subtitle: proj.distro ? `Dự án · ${proj.distro}` : "Dự án",
      keywords: `${proj.name} ${proj.distro ?? ""} du an`,
      run: () => actions.openProject?.(proj),
    });
  }
  for (const wo of Array.isArray(work?.wos) ? work.wos : []) {
    if (!wo?.wo_id) continue;
    const stateText = flowState(wo).text;
    items.push({
      id: `wo:${wo.wo_id}`,
      group: "wo",
      label: wo.title || wo.wo_id,
      subtitle: [wo.wo_id, wo.project, stateText].filter(Boolean).join(" · "),
      keywords: [wo.wo_id, wo.title, wo.project, wo.distro, wo.status, stateText].filter(Boolean).join(" "),
      run: (opener) => actions.openWo?.(wo, opener),
    });
  }

  return items;
}

function isMacPlatform(nav = globalThis.navigator) {
  const plat = String(nav?.userAgentData?.platform ?? nav?.platform ?? nav?.userAgent ?? "");
  return /mac|iphone|ipad|ipod/i.test(plat);
}

export function createKeysController({
  $,
  el,
  doc = globalThis.document,
  media = (q) => (typeof matchMedia === "function" ? matchMedia(q) : { matches: false }),
  navigator: nav = globalThis.navigator,
  now = Date.now,
  openView = () => {},
  showAll = () => {},
  openSettings = () => openView("settings"),
  openWo = () => {},
  openProject = () => {},
  openAllProjects = null,
  openNewWo = () => {},
  readLimits = null,
  theme = null,
  setTheme = null,
  quitApp = () => {},
  getWork = null,
  shell = null,
  onOverlayClose = null,
  wait = globalThis.setTimeout,
  cancelWait = globalThis.clearTimeout,
} = {}) {
  let work = { wos: [], projects: [] };
  let stopped = false;
  let started = false;
  let pendingPrefix = "";
  let chordTimer = null;
  let paletteSavedFocus = null;
  let shortcutsSavedFocus = null;
  let closingPalette = false;
  let closingShortcuts = false;
  let pendingPaletteClose = 0;
  let pendingShortcutsClose = 0;
  let dialogClosedAt = null;
  let enterDown = false;
  let enterHeldSinceOverlayClose = false;
  let attachedWin = null;
  const dialogCloseHooks = new Map();
  let visibleItems = [];
  let optionNodes = [];
  let activeIndex = -1;
  let lastRenderKey = "";
  const handledKeyEvents = new WeakSet();
  const mac = isMacPlatform(nav);
  const isEnterKey = (event) => event?.key === "Enter" || event?.code === "Enter" || event?.code === "NumpadEnter";
  const isComposingEvent = (event) => Boolean(event?.isComposing || event?.key === "Process" || event?.keyCode === 229);
  const hasAnyModifier = (event) => Boolean(event?.ctrlKey || event?.metaKey || event?.altKey || event?.shiftKey);
  const clearEnterHold = () => {
    enterDown = false;
    enterHeldSinceOverlayClose = false;
  };
  const handleDocKeydownCapture = (event) => {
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
  const markDialogClosed = (target = null) => {
    if (stopped) return;
    dialogClosedAt = now();
    if (enterDown) enterHeldSinceOverlayClose = true;
    onOverlayClose?.({ enterDown, ...(target ? { target } : {}) });
  };
  const isEnterSuppressed = () => {
    if (enterHeldSinceOverlayClose) return true;
    if (dialogClosedAt === null) return false;
    const elapsed = now() - dialogClosedAt;
    if (elapsed >= 0 && elapsed < PALETTE_ENTER_GUARD_MS) return true;
    dialogClosedAt = null;
    return false;
  };

  const cmdDialog = () => $("#cmd-dialog");
  const cmdInput = () => $("#cmd-input");
  const cmdList = () => $("#cmd-list");
  const cmdClose = () => $("#cmd-close");
  const keysDialog = () => $("#keys-dialog");
  const keysList = () => $("#keys-list");
  const keysClose = () => $("#keys-close");

  const clearChord = () => {
    pendingPrefix = "";
    if (chordTimer !== null) {
      cancelWait(chordTimer);
      chordTimer = null;
    }
  };

  // C120-11: khi đóng bảng lệnh/hộp phím tắt, không trả focus về ô nhập, nút Gửi hay bất kỳ phần tử nào trong form trò chuyện.
  const isChatFormTarget = (node) => {
    if (!node) return false;
    const chatInput = $("#chat-input");
    const chatSend = $("#chat-send");
    const chatForm = $("#chat-form");
    if (node === chatInput || node === chatSend || node === chatForm) return true;
    if (node.id === "chat-input" || node.id === "chat-send" || node.id === "chat-form") return true;
    if (chatForm && typeof chatForm.contains === "function" && chatForm.contains(node)) return true;
    if (typeof node.closest === "function" && node.closest("#chat-form")) return true;
    let cur = node.parentElement ?? node.parent ?? null;
    while (cur) {
      if (cur === chatForm || cur.id === "chat-form") return true;
      cur = cur.parentElement ?? cur.parent ?? null;
    }
    return false;
  };

  const getPageTitleTarget = () => {
    const pageTitle = $("#page-title");
    if (pageTitle && pageTitle.isConnected !== false && typeof pageTitle.focus === "function") {
      if (pageTitle.getAttribute?.("tabindex") === null) pageTitle.setAttribute?.("tabindex", "-1");
      return pageTitle;
    }
    return null;
  };

  // C120-11: đặt #page-title làm đích khôi phục focus ngay trước showModal() khi mở từ form trò chuyện,
  // để khi đóng trực tiếp dialog (kể cả khi sự kiện close chạy bất đồng bộ) focus không trả về form.
  const prepareFocusBeforeOpen = (prev) => {
    if (isChatFormTarget(prev)) {
      const safe = getPageTitleTarget();
      if (safe) safe.focus();
      else if (isChatFormTarget(doc?.activeElement)) doc.activeElement.blur?.();
      return safe;
    }
    if (isChatFormTarget(doc?.activeElement)) {
      const safe = getPageTitleTarget();
      if (safe) safe.focus();
      else doc.activeElement.blur?.();
    }
    return prev;
  };

  const restoreFocusNode = (node) => {
    const target = node ?? (isChatFormTarget(doc?.activeElement) ? doc.activeElement : null);
    if (isChatFormTarget(target)) {
      const pageTitle = getPageTitleTarget();
      if (pageTitle) {
        pageTitle.focus();
      } else if (isChatFormTarget(doc?.activeElement)) {
        doc.activeElement.blur?.();
      }
      return;
    }
    if (target && target.isConnected !== false && typeof target.focus === "function") {
      target.focus();
    }
  };

  const showModalDialog = (dlg) => {
    if (!dlg) return;
    if (typeof dlg.showModal === "function") dlg.showModal();
    else dlg.open = true;
  };

  const invokeRawDialogClose = (dlg, hook, args = []) => {
    if (!dlg) return false;
    if (hook) {
      const fn = hook.hasOwn ? hook.original : (Object.getPrototypeOf(dlg)?.close ?? hook.original);
      if (typeof fn === "function" && fn !== hook.wrapper) {
        fn.apply(dlg, args);
        return true;
      }
    }
    if (typeof dlg.close === "function") {
      dlg.close(...args);
      return true;
    }
    dlg.open = false;
    return false;
  };

  const ensureDialogCloseHook = (dlg, isClosing, closeViaController) => {
    if (!dlg || typeof dlg.close !== "function") return;
    const existing = dialogCloseHooks.get(dlg);
    if (existing && dlg.close === existing.wrapper) return;
    const hasOwn = Object.hasOwn(dlg, "close");
    const original = dlg.close;
    const hook = { hasOwn, original, wrapper: null };
    hook.wrapper = function close(...args) {
      if (stopped || isClosing() || !isOpen(dlg)) {
        invokeRawDialogClose(this, hook, args);
        return;
      }
      closeViaController({ restoreFocus: true, closeArgs: args });
    };
    dialogCloseHooks.set(dlg, hook);
    dlg.close = hook.wrapper;
  };

  const unhookDialogClose = (dlg) => {
    const hook = dialogCloseHooks.get(dlg);
    if (!hook) return;
    dialogCloseHooks.delete(dlg);
    if (dlg && dlg.close === hook.wrapper) {
      if (hook.hasOwn) dlg.close = hook.original;
      else delete dlg.close;
    }
  };

  const closeModalDialog = (dlg, args = []) => {
    if (!dlg) return false;
    const hook = dialogCloseHooks.get(dlg);
    if (hook && dlg.close === hook.wrapper) {
      return invokeRawDialogClose(dlg, hook, args);
    }
    if (typeof dlg.close === "function") {
      dlg.close(...args);
      return true;
    }
    dlg.open = false;
    return false;
  };

  const isOpen = (dlg) => Boolean(dlg?.open);

  const hasOtherOpenDialog = () => {
    const openDlg = doc?.querySelector?.("dialog[open]") ?? null;
    if (!openDlg) return false;
    return openDlg !== cmdDialog() && openDlg !== keysDialog();
  };

  const currentWork = () => {
    if (typeof getWork === "function") {
      const live = getWork();
      if (live && typeof live === "object") return live;
    }
    return work;
  };

  const applyThemeChoice = (mode) => {
    if (typeof setTheme === "function") return setTheme(mode);
    return theme?.setMode?.(mode);
  };

  function syncActiveOption({ scroll = false } = {}) {
    const input = cmdInput();
    for (let i = 0; i < optionNodes.length; i++) {
      const node = optionNodes[i];
      const selected = i === activeIndex;
      node.setAttribute?.("aria-selected", String(selected));
      node.classList?.toggle?.("is-active", selected);
    }
    const activeNode = activeIndex >= 0 ? optionNodes[activeIndex] ?? null : null;
    if (input) {
      if (activeNode?.id) input.setAttribute?.("aria-activedescendant", activeNode.id);
      else input.removeAttribute?.("aria-activedescendant");
    }
    if (scroll && activeNode) activeNode.scrollIntoView?.({ block: "nearest" });
  }

  function renderPaletteResults({ preserveActive = false } = {}) {
    const list = cmdList();
    const input = cmdInput();
    if (!list) return;
    const query = input?.value ?? "";
    const themeMode = theme?.getMode?.() ?? "";
    const allItems = buildPaletteItems({
      views: VIEWS,
      settingsGroups: SETTINGS_GROUPS,
      work: currentWork(),
      themeMode,
      actions: {
        openView,
        showAll,
        openWo,
        openProject,
        openAllProjects,
        openNewWo: () => {
          shell?.closeDrawer?.();
          return openNewWo();
        },
        readLimits: () => (typeof readLimits === "function" ? readLimits() : shell?.readLimits?.()),
        setTheme: applyThemeChoice,
        openShortcuts: ({ opener } = {}) => openShortcuts({ opener }),
        quitApp,
      },
    });
    const { groups, flat } = filterPaletteItems(allItems, query, MAX_PALETTE_RESULTS);
    const renderKey = JSON.stringify([query, themeMode, flat.map((x) => [x.id, x.label, x.subtitle, x.shortcut ?? ""])]);
    if (preserveActive && renderKey === lastRenderKey) return;
    const prevActiveId = preserveActive && activeIndex >= 0 ? visibleItems[activeIndex]?.id ?? null : null;
    const prevIndex = activeIndex;
    lastRenderKey = renderKey;
    visibleItems = flat;
    optionNodes = [];
    if (!flat.length) {
      activeIndex = -1;
      list.replaceChildren(el("p", { className: "note cmd-empty", textContent: "Không thấy lệnh, màn hình, dự án hay WO nào khớp." }));
      syncActiveOption();
      return;
    }
    if (preserveActive) {
      const foundIdx = prevActiveId ? flat.findIndex((x) => x.id === prevActiveId) : -1;
      activeIndex = foundIdx >= 0 ? foundIdx : Math.min(Math.max(0, prevIndex), flat.length - 1);
    } else {
      activeIndex = 0;
    }
    let optIdx = 0;
    const nodes = [];
    for (const grp of groups) {
      const headingId = `cmd-group-${grp.id}`;
      const grpWrap = el("div", { className: "cmd-group" });
      grpWrap.setAttribute?.("role", "group");
      grpWrap.setAttribute?.("aria-labelledby", headingId);
      const heading = el("div", { id: headingId, className: "cmd-group-label", textContent: grp.label });
      heading.setAttribute?.("role", "presentation");
      grpWrap.append(heading);
      for (const item of grp.items) {
        const idx = optIdx++;
        const optId = `cmd-opt-${idx}`;
        const opt = el("button", { type: "button", id: optId, className: "cmd-option", tabIndex: -1 });
        opt.setAttribute?.("role", "option");
        opt.setAttribute?.("aria-selected", "false");
        const main = el("span", { className: "cmd-option-main" },
          el("span", { className: "cmd-option-label", textContent: item.label }),
          ...(item.subtitle ? [el("span", { className: "cmd-option-sub note", textContent: item.subtitle })] : []),
        );
        opt.append(main);
        if (item.shortcut) {
          opt.append(el("kbd", { className: "cmd-option-key", textContent: item.shortcut }));
        }
        opt.onmouseenter = () => {
          activeIndex = idx;
          syncActiveOption();
        };
        opt.onclick = () => executeItem(item);
        optionNodes.push(opt);
        grpWrap.append(opt);
      }
      nodes.push(grpWrap);
    }
    list.replaceChildren(...nodes);
    syncActiveOption();
  }

  function closePalette({ restoreFocus = true, closeArgs = [] } = {}) {
    const dlg = cmdDialog();
    const prev = paletteSavedFocus;
    paletteSavedFocus = null;
    lastRenderKey = "";
    if (!isOpen(dlg)) return prev;
    markDialogClosed(dlg);
    closingPalette = true;
    let usedNativeClose = false;
    if (typeof dlg.close === "function") {
      pendingPaletteClose += 1;
      usedNativeClose = true;
    }
    try {
      closeModalDialog(dlg, closeArgs);
    } finally {
      closingPalette = false;
      if (usedNativeClose && isOpen(dlg) && pendingPaletteClose > 0) pendingPaletteClose -= 1;
    }
    if (restoreFocus) restoreFocusNode(prev);
    return prev;
  }

  function openPalette({ opener = null } = {}) {
    if (stopped) return false;
    if (hasOtherOpenDialog()) return false;
    clearChord();
    const dlg = cmdDialog();
    if (!dlg) return false;
    let prev = opener ?? doc?.activeElement ?? null;
    if (isOpen(keysDialog())) {
      const fromKeys = closeShortcuts({ restoreFocus: false });
      if (fromKeys) prev = fromKeys;
    }
    if (!isOpen(dlg)) {
      paletteSavedFocus = prepareFocusBeforeOpen(prev);
      ensureDialogCloseHook(dlg, () => closingPalette, closePalette);
    }
    const input = cmdInput();
    if (input) input.value = "";
    renderPaletteResults();
    if (!isOpen(dlg)) showModalDialog(dlg);
    input?.focus?.();
    return true;
  }

  function executeItem(item) {
    if (!item || stopped) return;
    const opener = closePalette({ restoreFocus: true });
    item.run?.(opener);
  }

  function renderShortcutsDialog() {
    const box = keysList();
    if (!box) return;
    const rows = SHORTCUTS.map((entry) => {
      const keysText = shortcutDisplay(entry, { mac });
      const keyParts = keysText.split(" ").filter(Boolean);
      const kbdWrap = el("span", { className: "keys-combo" });
      keyParts.forEach((part, idx) => {
        if (idx > 0) kbdWrap.append(" ");
        kbdWrap.append(el("kbd", { textContent: part }));
      });
      if (!mac && entry.macKeys) {
        kbdWrap.append(el("span", { className: "note", textContent: ` (${entry.macKeys} trên Mac)` }));
      }
      return el("div", { className: "keys-row" },
        kbdWrap,
        el("span", { className: "keys-desc", textContent: entry.label }),
      );
    });
    box.replaceChildren(
      el("div", { className: "keys-list" }, ...rows),
      el("p", { className: "note keys-note", textContent: SHORTCUTS_NOTE }),
    );
  }

  function closeShortcuts({ restoreFocus = true, closeArgs = [] } = {}) {
    const dlg = keysDialog();
    const prev = shortcutsSavedFocus;
    shortcutsSavedFocus = null;
    if (!isOpen(dlg)) return prev;
    markDialogClosed(dlg);
    closingShortcuts = true;
    let usedNativeClose = false;
    if (typeof dlg.close === "function") {
      pendingShortcutsClose += 1;
      usedNativeClose = true;
    }
    try {
      closeModalDialog(dlg, closeArgs);
    } finally {
      closingShortcuts = false;
      if (usedNativeClose && isOpen(dlg) && pendingShortcutsClose > 0) pendingShortcutsClose -= 1;
    }
    if (restoreFocus) restoreFocusNode(prev);
    return prev;
  }

  function openShortcuts({ opener = null } = {}) {
    if (stopped) return false;
    if (hasOtherOpenDialog()) return false;
    clearChord();
    const dlg = keysDialog();
    if (!dlg) return false;
    let prev = opener ?? doc?.activeElement ?? null;
    if (isOpen(cmdDialog())) {
      const fromCmd = closePalette({ restoreFocus: false });
      if (fromCmd) prev = fromCmd;
    }
    if (!isOpen(dlg)) {
      shortcutsSavedFocus = prepareFocusBeforeOpen(prev);
      ensureDialogCloseHook(dlg, () => closingShortcuts, closeShortcuts);
    }
    renderShortcutsDialog();
    if (!isOpen(dlg)) showModalDialog(dlg);
    keysClose()?.focus?.();
    return true;
  }

  function focusRailSearch() {
    const search = $("#search");
    if (!search) return;
    if (media(RAIL_DRAWER_QUERY)?.matches) {
      shell?.openDrawer?.("rail", { focus: false });
    } else if (media(FLOW_DRAWER_QUERY)?.matches) {
      shell?.closeDrawer?.({ focus: false });
    }
    search.focus?.();
    search.select?.();
  }

  function handlePaletteDialogKeydown(event) {
    if (!event || !isOpen(cmdDialog()) || isComposingEvent(event) || hasAnyModifier(event)) return;
    if (typeof event === "object") {
      if (handledKeyEvents.has(event)) return;
      handledKeyEvents.add(event);
    }
    if (event.key === "Escape") {
      event.preventDefault?.();
      event.stopPropagation?.();
      closePalette({ restoreFocus: true });
    }
  }

  function handlePaletteInputKeydown(event) {
    if (!event || !isOpen(cmdDialog()) || isComposingEvent(event) || hasAnyModifier(event)) return;
    const input = cmdInput();
    if (event.target && input && event.target !== input) return;
    if (typeof event === "object") {
      if (handledKeyEvents.has(event)) return;
      handledKeyEvents.add(event);
    }
    const key = event.key;
    if (key === "Escape") {
      event.preventDefault?.();
      event.stopPropagation?.();
      closePalette({ restoreFocus: true });
      return;
    }
    if (key === "ArrowDown") {
      event.preventDefault?.();
      event.stopPropagation?.();
      if (!visibleItems.length) return;
      activeIndex = (activeIndex + 1) % visibleItems.length;
      syncActiveOption({ scroll: true });
      return;
    }
    if (key === "ArrowUp") {
      event.preventDefault?.();
      event.stopPropagation?.();
      if (!visibleItems.length) return;
      activeIndex = (activeIndex - 1 + visibleItems.length) % visibleItems.length;
      syncActiveOption({ scroll: true });
      return;
    }
    if (key === "Home") {
      if (!visibleItems.length) return;
      event.preventDefault?.();
      event.stopPropagation?.();
      activeIndex = 0;
      syncActiveOption({ scroll: true });
      return;
    }
    if (key === "End") {
      if (!visibleItems.length) return;
      event.preventDefault?.();
      event.stopPropagation?.();
      activeIndex = visibleItems.length - 1;
      syncActiveOption({ scroll: true });
      return;
    }
    if (key === "Enter") {
      enterDown = true;
      if (event.repeat) {
        event.preventDefault?.();
        event.stopPropagation?.();
        return;
      }
      if (activeIndex < 0 || !visibleItems[activeIndex]) return;
      event.preventDefault?.();
      event.stopPropagation?.();
      executeItem(visibleItems[activeIndex]);
    }
  }

  function handleShortcutsKeydown(event) {
    if (!event || !isOpen(keysDialog()) || isComposingEvent(event) || hasAnyModifier(event)) return;
    if (event.key === "Escape") {
      event.preventDefault?.();
      event.stopPropagation?.();
      closeShortcuts({ restoreFocus: true });
    }
  }

  function handleDocKeydown(event) {
    if (stopped || !event || isComposingEvent(event)) return;
    const rawKey = String(event.key ?? "");
    const lower = rawKey.toLowerCase();
    const hasMod = Boolean(event.ctrlKey || event.metaKey);

    // Không bao giờ chiếm phím trình duyệt/OS (Ctrl/Cmd + W/T/N/R/L).
    if (hasMod && RESERVED_BROWSER_MOD_KEYS.includes(lower)) return;

    // 1) Ctrl+K / Cmd+K mở (hoặc đóng) bảng lệnh ở mọi nơi, kể cả đang gõ trong #chat-input.
    if (hasMod && !event.altKey && !event.shiftKey && lower === "k") {
      if (hasOtherOpenDialog()) return;
      event.preventDefault?.();
      event.stopPropagation?.();
      if (event.repeat) return;
      if (isOpen(cmdDialog())) closePalette({ restoreFocus: true });
      else openPalette();
      return;
    }

    // 2) Esc đóng bảng lệnh hoặc hộp Phím tắt (nếu sự kiện đi tới document).
    if (rawKey === "Escape" && !hasAnyModifier(event)) {
      clearChord();
      if (isOpen(cmdDialog())) {
        event.preventDefault?.();
        event.stopPropagation?.();
        closePalette({ restoreFocus: true });
        return;
      }
      if (isOpen(keysDialog())) {
        event.preventDefault?.();
        event.stopPropagation?.();
        closeShortcuts({ restoreFocus: true });
        return;
      }
      return;
    }

    // Đang có hộp thoại mở thì bỏ qua các phím tắt đơn.
    if (isOpen(cmdDialog()) || isOpen(keysDialog()) || hasOtherOpenDialog()) {
      clearChord();
      return;
    }

    // Bỏ qua khi focus trong ô nhập (INPUT, TEXTAREA, SELECT, contenteditable).
    if (isEditableTarget(event.target) || isEditableTarget(doc?.activeElement)) {
      clearChord();
      return;
    }

    // Không xử lý khi có Ctrl/Meta/Alt.
    if (hasMod || event.altKey) {
      clearChord();
      return;
    }

    // Xử lý chuỗi 2 phím bắt đầu bằng "g".
    if (pendingPrefix === "g") {
      clearChord();
      if (!event.shiftKey && lower === "c") {
        event.preventDefault?.();
        openView("home");
        return;
      }
      if (!event.shiftKey && lower === "w") {
        event.preventDefault?.();
        showAll?.();
        openView("wo");
        return;
      }
      if (!event.shiftKey && lower === "s") {
        event.preventDefault?.();
        openSettings();
        return;
      }
      // Phím thứ hai không khớp chuỗi g*: tiếp tục kiểm tra xem có phải phím đơn (/, ?) không.
    }

    if (!event.shiftKey && lower === "g") {
      if (event.repeat) return;
      pendingPrefix = "g";
      chordTimer = wait(() => {
        pendingPrefix = "";
        chordTimer = null;
      }, CHORD_TIMEOUT_MS);
      return;
    }

    if (rawKey === "/") {
      event.preventDefault?.();
      focusRailSearch();
      return;
    }

    if (rawKey === "?") {
      event.preventDefault?.();
      if (event.repeat) return;
      openShortcuts();
    }
  }

  return {
    start() {
      if (started || stopped) return;
      started = true;
      attachedWin = doc?.defaultView ?? (typeof window === "object" && doc === globalThis.document ? window : null);
      doc?.addEventListener?.("keydown", handleDocKeydownCapture, true);
      doc?.addEventListener?.("keyup", handleDocKeyup, true);
      doc?.addEventListener?.("keydown", handleDocKeydown);
      doc?.addEventListener?.("visibilitychange", handleVisibilityChange);
      attachedWin?.addEventListener?.("blur", handleWindowBlur);
      attachedWin?.addEventListener?.("pagehide", clearEnterHold);

      const input = cmdInput();
      if (input) {
        input.oninput = () => renderPaletteResults();
        input.onkeydown = handlePaletteInputKeydown;
      }
      const cDlg = cmdDialog();
      if (cDlg) {
        ensureDialogCloseHook(cDlg, () => closingPalette, closePalette);
        cDlg.onkeydown = handlePaletteDialogKeydown;
        cDlg.oncancel = (event) => {
          event?.preventDefault?.();
          closePalette({ restoreFocus: true });
        };
        cDlg.onclose = () => {
          if (pendingPaletteClose > 0) {
            pendingPaletteClose -= 1;
            return;
          }
          if (stopped || isOpen(cDlg)) return;
          markDialogClosed(cDlg);
          const prev = paletteSavedFocus;
          paletteSavedFocus = null;
          restoreFocusNode(prev);
        };
        cDlg.onclick = (event) => {
          if (event?.target === cDlg) closePalette({ restoreFocus: true });
        };
      }
      const cClose = cmdClose();
      if (cClose) cClose.onclick = () => closePalette({ restoreFocus: true });

      const kDlg = keysDialog();
      if (kDlg) {
        ensureDialogCloseHook(kDlg, () => closingShortcuts, closeShortcuts);
        kDlg.onkeydown = handleShortcutsKeydown;
        kDlg.oncancel = (event) => {
          event?.preventDefault?.();
          closeShortcuts({ restoreFocus: true });
        };
        kDlg.onclose = () => {
          if (pendingShortcutsClose > 0) {
            pendingShortcutsClose -= 1;
            return;
          }
          if (stopped || isOpen(kDlg)) return;
          markDialogClosed(kDlg);
          const prev = shortcutsSavedFocus;
          shortcutsSavedFocus = null;
          restoreFocusNode(prev);
        };
        kDlg.onclick = (event) => {
          if (event?.target === kDlg) closeShortcuts({ restoreFocus: true });
        };
      }
      const kClose = keysClose();
      if (kClose) kClose.onclick = () => closeShortcuts({ restoreFocus: true });

      const menuBtn = $("#menu-shortcuts");
      if (menuBtn) {
        menuBtn.onclick = () => openShortcuts({ opener: $("#menu-button") ?? menuBtn });
      }
      const helpBtn = $("#help-shortcuts");
      if (helpBtn) {
        helpBtn.onclick = () => openShortcuts({ opener: helpBtn });
      }
    },
    stop() {
      stopped = true;
      dialogClosedAt = null;
      clearEnterHold();
      clearChord();
      doc?.removeEventListener?.("keydown", handleDocKeydownCapture, true);
      doc?.removeEventListener?.("keyup", handleDocKeyup, true);
      doc?.removeEventListener?.("keydown", handleDocKeydown);
      doc?.removeEventListener?.("visibilitychange", handleVisibilityChange);
      attachedWin?.removeEventListener?.("blur", handleWindowBlur);
      attachedWin?.removeEventListener?.("pagehide", clearEnterHold);
      attachedWin = null;
      closePalette({ restoreFocus: false });
      closeShortcuts({ restoreFocus: false });
      pendingPaletteClose = 0;
      pendingShortcutsClose = 0;
      for (const dlg of [...dialogCloseHooks.keys()]) unhookDialogClose(dlg);
    },
    setWork(next) {
      work = next && typeof next === "object" ? next : { wos: [], projects: [] };
      if (isOpen(cmdDialog())) renderPaletteResults({ preserveActive: true });
    },
    openPalette,
    closePalette,
    openShortcuts,
    closeShortcuts,
    isEnterSuppressed,
    isPaletteOpen: () => isOpen(cmdDialog()),
    isShortcutsOpen: () => isOpen(keysDialog()),
  };
}
