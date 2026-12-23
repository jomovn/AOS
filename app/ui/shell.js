// V1.7 đợt 1: khung ba cột, menu "Cài đặt và máy", tìm kiếm, khung Luồng, dải báo khẩn. Chỉ hiện dữ liệu bằng textContent.

// Mỗi màn: tiêu đề trang (V1.19: các màn cấu hình gộp thành mục trong #settings-shell hai cột).
export const VIEWS = Object.freeze({
  home: { title: "Trò chuyện" },
  wo: { title: "Việc (WO)" },
  settings: { title: "Cài đặt chung" },
  connections: { title: "Máy công ty" },
  cockpit: { title: "Ghế chat trực tiếp" },
  agents: { title: "Agent và vai trò" },
  laws: { title: "Luật của dự án" },
  models: { title: "Model và chế độ" },
  plugins: { title: "Plugin" },
  rules: { title: "Rule cho AI" },
  overview: { title: "Hạn mức và số liệu" },
  history: { title: "Lịch sử chạy" },
  help: { title: "Hướng dẫn" },
  status: { title: "Trạng thái" },
});
export const SETTINGS_LAST_KEY = "ao-settings-last-view";
export const SETTINGS_GROUPS = Object.freeze([
  Object.freeze({
    label: "Máy",
    items: Object.freeze([
      Object.freeze({ view: "connections", label: "Máy và đăng nhập" }),
      Object.freeze({ view: "cockpit", label: "Ghế chat trực tiếp" }),
    ]),
  }),
  Object.freeze({
    label: "Mức sử dụng",
    items: Object.freeze([
      Object.freeze({ view: "history", label: "Lịch sử chạy" }),
    ]),
  }),
  Object.freeze({
    label: "Cấu hình",
    items: Object.freeze([
      Object.freeze({ view: "settings", label: "Cài đặt chung" }),
      Object.freeze({ view: "laws", label: "Luật của dự án" }),
      Object.freeze({ view: "agents", label: "Agent và vai trò" }),
      Object.freeze({ view: "models", label: "Model và chế độ" }),
      Object.freeze({ view: "plugins", label: "Plugin" }),
      Object.freeze({ view: "rules", label: "Rule cho AI" }),
    ]),
  }),
  Object.freeze({
    label: "Trợ giúp",
    items: Object.freeze([
      Object.freeze({ view: "help", label: "Hướng dẫn" }),
      Object.freeze({ view: "status", label: "Trạng thái" }),
    ]),
  }),
]);
export const SETTINGS_VIEWS = Object.freeze(SETTINGS_GROUPS.flatMap((g) => g.items.map((i) => i.view)));
const SETTINGS_VIEW_SET = new Set(SETTINGS_VIEWS);
export const isSettingsView = (name) => SETTINGS_VIEW_SET.has(name);
export function readLastSettingsView(storage = globalThis.sessionStorage) {
  try {
    const saved = storage?.getItem?.(SETTINGS_LAST_KEY);
    return isSettingsView(saved) ? saved : "settings";
  } catch {
    return "settings";
  }
}
export const viewOf = (name) => (Object.hasOwn(VIEWS, name ?? "") ? name : "home");

const WAITING = new Map([
  ["ready", "Xem diff rồi merge"], ["ready_backlog", "Còn lỗi đã chốt để sau, xem diff rồi merge"],
  ["ready_unreviewed", "Chưa có AI nào rà, xem diff rồi merge"],
  ["draft", "Bản nháp, chờ bấm Chạy WO"], ["wait", "Chờ bấm Chạy lại WO"],
  ["needs_owner", "Cần xem lại"], ["blocked", "Bị chặn, cần xem"], ["reverted", "Đã hoàn tác, cần xem"],
  ["stopped", "Đã dừng, cần xem"], ["empty", "Không có thay đổi, cần xem"],
]);
// R6: mọi giá trị ngoài đang chạy và đã đóng đều là việc chờ Owner; giá trị lạ không được ẩn.
export function flowState(wo) {
  if (wo.status === "running") {
    return { group: "doing", text: wo.active_role === "auditor" ? "Đang rà" : wo.active_role === "pl" ? "Trưởng dự án đang chốt" : wo.active_role ? "Đang viết"
      : wo.active_step === "test" ? "Đang test" : "Đang chạy" };
  }
  if (wo.status === "merged") return { group: "done", text: "Đã merge" };
  if (wo.status === "discarded") return { group: "done", text: "Đã bỏ" };
  // Lượt viết kế hoạch đã xong; rà và duyệt làm ở thẻ Kế hoạch của dự án.
  if (wo.status === "plan_draft_ready") return { group: "done", text: "Đã có bản kế hoạch, xem ở thẻ Kế hoạch" };
  const ready = ["ready", "ready_backlog", "ready_unreviewed"].includes(wo.status);
  // R24: còn WO phải merge trước thì chưa tới lượt, Owner chưa phải làm gì; WO phải chờ bị bỏ thì Owner quyết.
  if (!ready && !wo.after_lost?.length && wo.after_waiting?.length) {
    return { group: "queued", text: "Chờ merge trước: " + wo.after_waiting.join(", ") };
  }
  if (!ready && wo.after_lost?.length) {
    return { group: "waiting", text: `WO phải chờ đã bị bỏ (${wo.after_lost.join(", ")}), cần bạn quyết` };
  }
  const backlogCount = Number.isInteger(wo.backlog_count) ? wo.backlog_count : (wo.backlog_items?.length ?? 0);
  // Chữ khớp nút ở màn WO: có điểm dừng thì "Chạy tiếp từ bước rà", bị khóa thì không có nút chạy.
  const step = wo.distro_cleanup_pending ? "Máy chưa dọn xong, cần cập nhật cấu hình máy trước"
    : wo.status === "ready_backlog" ? `Còn ${backlogCount} lỗi đã chốt để sau, xem diff rồi merge`
    : wo.status === "draft" && wo.after?.length ? "Đã tới lượt, chờ bấm Chạy WO"
    : wo.status === "wait" && wo.rerun_blocked ? "Không chạy lại được, cần xem"
    : wo.status === "wait" && wo.resume ? "Chờ bấm Chạy tiếp từ bước rà"
    : WAITING.get(wo.status) ?? "Trạng thái lạ (" + String(wo.status ?? "không có") + "), cần xem";
  return { group: "waiting", text: wo.reason_text ? step + ": " + wo.reason_text : step };
}

const SEAT = { anthropic: "Claude", openai: "Codex", google: "Gemini", human: "Bạn" };
const API_SEAT = { openai: "OpenAI API", anthropic: "Claude API" };
export const CLAUDE_VIA_AGY_MODELS = Object.freeze([
  "claude-opus-5-5-low",
  "claude-opus-5-5-medium",
  "claude-opus-5-5-high",
  "claude-sonnet-5-5-low",
  "claude-sonnet-5-5-medium",
  "claude-sonnet-5-5-high",
]);
const CLAUDE_VIA_AGY_SET = new Set(CLAUDE_VIA_AGY_MODELS);
export const isClaudeViaAgy = (model) => typeof model === "string" && CLAUDE_VIA_AGY_SET.has(model);
export const seatOf = (provider, channel = null) => (
  channel === "api" && API_SEAT[provider] ? API_SEAT[provider] : (SEAT[provider] ?? provider ?? "chưa chọn")
);
export function modelOptionLabel(provider, model, { agySwitch = false } = {}) {
  if (provider === "google" && agySwitch) {
    if (!model) return "Theo chế độ";
    if (CLAUDE_VIA_AGY_SET.has(model)) return `Claude qua Antigravity (${model})`;
    if (/^gemini-/i.test(model)) return `Gemini qua Antigravity (${model})`;
    return `Antigravity (${model})`;
  }
  return model || "Theo chế độ";
}
export function seatWithModel(provider, model, { explicitEmpty = false, channel = null } = {}) {
  if (!provider) return seatOf(provider, channel);
  const name = typeof model === "string" ? model : "";
  if (channel === "api" && API_SEAT[provider]) {
    return name ? `${API_SEAT[provider]} (${name})` : API_SEAT[provider];
  }
  if (provider === "google") {
    if (CLAUDE_VIA_AGY_SET.has(name)) return `Claude qua Antigravity (${name})`;
    if (/^gemini-/i.test(name)) return `Gemini qua Antigravity (${name})`;
    if (name) return `Antigravity (${name})`;
    if (explicitEmpty) return "Antigravity mặc định (chọn model Gemini hoặc Claude ở mục Model và chế độ)";
    return seatOf(provider);
  }
  return name ? `${seatOf(provider)} (${name})` : seatOf(provider);
}
export function seatLabelByChannel(provider, channel = null, { model = "", showModel = false, explicitEmpty = false } = {}) {
  if (!provider) return seatOf(provider);
  if (showModel) return seatWithModel(provider, model, { explicitEmpty, channel });
  return seatOf(provider, channel);
}
const EFFORT_VI = { low: "Thấp", medium: "Vừa", high: "Cao", xhigh: "Rất cao", max: "Tối đa" };
// V1.26: "Codex (gpt-6.2-sol, suy nghĩ Cao)". Model trống nghĩa là CLI tự chọn.
export function seatDetail(provider, channel, model, effort) {
  const parts = [model || "model mặc định", ...(effort ? ["suy nghĩ " + (EFFORT_VI[effort] ?? effort)] : [])];
  const name = provider === "google" && isClaudeViaAgy(model) ? "Claude qua Antigravity"
    : channel === "api" && API_SEAT[provider] ? API_SEAT[provider] : seatOf(provider);
  return `${name} (${parts.join(", ")})`;
}

// Lượt đang chạy: model và mức suy nghĩ AO ghi lúc mở lượt.
const launchedSeat = (wo) => wo?.status === "running" && wo.active_model !== undefined
  ? { provider: wo.active_provider, model: wo.active_model, effort: wo.active_effort } : null;

// Việc đang chạy lấy số máy chủ sẽ dùng; việc đã dừng lấy số AO ghi ở lượt cuối cùng kênh của vai đó.
export function woSeatLabel(wo, role) {
  const provider = wo?.roles?.[role];
  const api = wo?.roles?.[role + "_channel"] === "api";
  const done = (wo?.runs ?? []).findLast?.((run) => run.role === role && run.provider === provider && (run.channel === "api") === api);
  const planned = provider && wo?.seats?.[role]?.provider === provider ? wo.seats[role] : undefined;
  const launched = launchedSeat(wo);
  if (launched && wo.active_role === role && launched.provider === provider) {
    return seatDetail(provider, wo.roles[role + "_channel"], launched.model, launched.effort);
  }
  const seen = wo?.status === "running" ? planned ?? done : done ?? planned;
  // Lượt cũ không ghi gì thì giữ nhãn cũ, không đoán.
  if (provider && seen && (seen.model || seen.effort)) return seatDetail(provider, wo.roles[role + "_channel"], seen.model, seen.effort);
  if (!provider) return seatOf(provider);
  const channel = wo?.roles?.[role + "_channel"];
  const modelKey = role + "_model";
  const hasModel = Boolean(wo?.roles && Object.hasOwn(wo.roles, modelKey));
  if (channel === "api") {
    return seatLabelByChannel(provider, channel, { model: hasModel ? wo.roles[modelKey] : "", showModel: hasModel });
  }
  if (hasModel) {
    const pinned = wo.roles[modelKey];
    return seatLabelByChannel(provider, channel, { model: pinned, showModel: true, explicitEmpty: provider === "google" && pinned === "" });
  }
  const runs = wo?.runs ?? wo?.turns ?? [];
  const last = Array.isArray(runs) ? runs.findLast?.((r) => r.role === role) : null;
  if (last && isClaudeViaAgy(last.model)) return seatLabelByChannel(provider, channel, { model: last.model, showModel: true });
  return seatLabelByChannel(provider, channel);
}
// "bao lâu" đọc được: dưới 1 phút, 12 phút, 1 giờ 5 phút.
export function duration(ms) {
  const minutes = Math.floor(ms / 60000);
  if (!(minutes >= 1)) return "dưới 1 phút";
  return minutes < 60 ? minutes + " phút" : Math.floor(minutes / 60) + " giờ" + (minutes % 60 ? " " + minutes % 60 + " phút" : "");
}
const since = (at, now) => duration(now - Date.parse(at));

// R7: các bước lấy từ lượt chạy, bước đang chạy và kết quả test do AO ghi, không từ chữ của model.
export function woSteps(wo, now = Date.now()) {
  const steps = [];
  const hasPinnedModel = Boolean(wo?.roles && (Object.hasOwn(wo.roles, "coder_model") || Object.hasOwn(wo.roles, "auditor_model")));
  const runSeat = (run) => run.model || run.effort ? seatDetail(run.provider, run.channel, run.model, run.effort) : seatLabelByChannel(run.provider, run.channel, {
    model: run.model,
    showModel: Boolean(run.model && (hasPinnedModel || isClaudeViaAgy(run.model))),
  });
  for (const run of wo.runs ?? []) {
    if (run.role === "pl") {
      const fault = run.connector_call ? "gọi kết nối bị cấm" : run.quota_hit ? "hết hạn mức" : run.timed_out ? "hết giờ"
        : run.exit_code !== 0 ? "lỗi" : "";
      const decisionText = run.decision === "BACKLOG" ? "chốt để sau (BACKLOG)"
        : run.decision === "CONTINUE" ? "đề nghị sửa tiếp (CONTINUE)"
        : run.decision === "REJECTED" ? "bị từ chối" : "không chốt";
      const ok = !fault && (run.decision === "BACKLOG" || run.decision === "CONTINUE");
      steps.push({ state: ok ? "ok" : "bad",
        text: `Chốt · ${runSeat(run)}: ${fault || decisionText}`, time: duration(run.duration_ms) });
      continue;
    }
    // Thay đổi lớn: phần đã đạt mang nhãn part nhưng chưa phải kết luận của cả thay đổi.
    const partOk = run.role === "auditor" && Boolean(run.part) && run.verdict === "NONE" && !run.parts;
    const [name, good] = run.role === "auditor" ? ["Rà" + (run.part ? " phần " + run.part : ""), run.verdict === "PASS" || partOk] : ["Viết", run.exit_code === 0];
    const fault = run.connector_call ? "gọi kết nối bị cấm" : run.quota_hit ? "hết hạn mức" : run.timed_out ? "hết giờ"
      : run.no_answer ? "không trả lời" : run.exit_code !== 0 ? "lỗi"
      : run.role !== "auditor" || run.verdict === "PASS" || partOk ? "" : run.verdict === "FAIL" ? "chưa đạt" : "không có kết luận";
    steps.push({ state: good && !fault ? "ok" : "bad",
      text: `${name} · ${runSeat(run)}: ${fault || (run.role === "auditor" ? "đạt" : "xong")}`, time: duration(run.duration_ms) });
    if (run.tests === "none") steps.push({ state: "ok", text: "Test: dự án không có test", time: "" });
    else if (run.tests) {
      const { code, infra, missing_script: missing } = run.tests;
      steps.push({ state: code === 0 && !infra ? "ok" : "bad", time: missing ? "" : duration(run.tests.duration_ms),
        text: "Test: " + (infra ? "không chạy được (lỗi máy)" : missing ? "WO đã xóa lệnh test" : code === 0 ? "đạt" : "chưa đạt") });
    }
  }
  if (wo.status === "running") {
    const name = wo.active_role === "auditor" ? "Đang rà"
      : wo.active_role === "pl" ? "Trưởng dự án đang chốt"
      : wo.active_role ? "Đang viết" : wo.active_step === "test" ? "Đang test" : "Đang chuẩn bị";
    const activeChannel = wo.active_channel
      ?? ((wo.active_role === "coder" || wo.active_role === "auditor")
        && (!wo.roles?.[wo.active_role] || wo.roles[wo.active_role] === wo.active_provider)
        ? wo.roles?.[wo.active_role + "_channel"] : null);
    const planned = launchedSeat(wo) ?? wo.seats?.[wo.active_role];
    steps.push({ state: "now", text: name + (wo.active_role ? " · " + (planned && planned.provider === wo.active_provider
      ? seatDetail(wo.active_provider, activeChannel, planned.model, planned.effort)
      : seatLabelByChannel(wo.active_provider, activeChannel)) : ""),
      time: wo.active_since ? since(wo.active_since, now) : "" });
  }
  return steps;
}

// V1.26: một dòng "đang làm gì", chỉ từ dữ liệu AO ghi (vai đang chạy, lượt đã chạy, kết quả test), không từ chữ của model.
export function woDoing(wo) {
  if (wo?.status !== "running") return "";
  const runs = wo.runs ?? [];
  const written = runs.filter((run) => run.role === "coder").length;
  if (wo.active_role === "coder") {
    if (!written) return "Đang viết theo đề bài";
    const last = runs.at(-1);
    const why = last?.tests && typeof last.tests === "object" && (last.tests.code !== 0 || last.tests.infra) ? "vì test chưa đạt"
      : last?.role === "auditor" && last.verdict === "FAIL" ? "theo góp ý rà" : "tiếp";
    return `Đang sửa ${why} (lượt viết ${written + 1})`;
  }
  if (wo.active_role === "auditor") return written ? `Đang rà bản viết lượt ${written}` : "Đang rà thay đổi";
  if (wo.active_role === "pl") return "Trưởng dự án đang chốt các lỗi còn lại";
  if (wo.active_role) return "Đang chạy lượt " + (runs.length + 1);
  return wo.active_step === "test" ? "Đang chạy test của dự án" : "Đang chuẩn bị máy";
}

// Vòng xoay cho việc đang chạy; chữ bên cạnh đã nói trạng thái nên trình đọc màn hình bỏ qua.
export function spinner(el) {
  const ring = el("span", { className: "spin" });
  ring.setAttribute?.("aria-hidden", "true");
  return ring;
}

// Việc AO sẽ làm sau bước này; việc chờ Owner đã ghi ở dòng trạng thái.
export function nextStep(wo) {
  const coder = seatLabelByChannel(wo.roles?.coder, wo.roles?.coder_channel);
  const auditor = seatLabelByChannel(wo.roles?.auditor, wo.roles?.auditor_channel);
  if (wo.after_lost?.length) return "Mở WO để bỏ chờ, hoặc bỏ WO này.";
  if (wo.after_waiting?.length) return "Các WO trên merge xong thì tới lượt; bạn vẫn là người bấm chạy.";
  if (wo.status === "draft") return `Bạn bấm Chạy WO thì ${coder} viết, AO chạy test, ${auditor} rà.`;
  if (wo.status === "ready") return "Bạn merge thì WO này xong; chưa ưng thì Trả lại kèm góp ý.";
  if (wo.status === "ready_unreviewed") return "Bản này chỉ qua test, chưa có AI nào rà. Bạn xem diff rồi Merge hoặc Trả lại kèm góp ý.";
  if (wo.status === "ready_backlog") return "Xem các lỗi đã chốt để sau và diff; bạn tự quyết định Merge hoặc Trả lại kèm góp ý.";
  if (wo.status !== "running") return "";
  if (wo.active_role === "auditor") return `Đạt thì chờ bạn xem diff và merge; chưa đạt thì ${coder} sửa lại.`;
  if (wo.active_role === "pl") return "Trưởng dự án đọc bảng lỗi để chốt để sau hoặc thêm 1 lượt sửa cuối.";
  if (wo.active_role) return `AO chạy test rồi giao ${auditor} rà.`;
  return wo.active_step === "test" ? `Đạt thì giao ${auditor} rà; chưa đạt thì ${coder} sửa lại.` : "";
}

// R29: khớp WORK_KINDS ở máy chủ (có test).
export const KINDS = new Map([["small", "Sửa nhỏ: chữ, CSS"], ["normal", "Tính năng, giao diện, test"], ["hard", "Refactor, gỡ lỗi khó"], ["design", "Kiến trúc, rà trước khi dùng thật"]]);
const LIMIT_ROLE = { coder: "viết", auditor: "rà", backup: "dự phòng", pl: "Trưởng dự án" };
export const LIMIT_FRESH_MS = 5 * 60_000;
const clockText = (at, now) => {
  const date = new Date(at), time = date.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });
  return date.toDateString() === new Date(now).toDateString() ? time
    : time + " ngày " + date.getDate() + "/" + (date.getMonth() + 1);
};
export function formatStaleReadAt(at, now = Date.now()) {
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  const hhmm = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const ref = new Date(now);
  const sameDay = date.getFullYear() === ref.getFullYear()
    && date.getMonth() === ref.getMonth()
    && date.getDate() === ref.getDate();
  return sameDay
    ? `đọc lúc ${hhmm}, đang cập nhật`
    : `đọc lúc ${pad(date.getDate())}/${pad(date.getMonth() + 1)} ${hhmm}, đang cập nhật`;
}
// Mục 1b: chỉ cảnh báo khi dùng quá 80% (còn dưới 20%) ở khung 5 giờ hoặc tuần trên số vừa đọc (chưa cũ, chưa quá giờ mở lại).
export function limitWarning(entry, now = Date.now()) {
  if (!entry || entry.status !== "ok" || entry.stale || typeof entry.read_at !== "string") return null;
  const readMs = Date.parse(entry.read_at);
  if (!Number.isFinite(readMs) || now - readMs > LIMIT_FRESH_MS || readMs - now > 60_000) return null;
  const windows = [];
  for (const [key, label, win] of [["five_hour", "5 giờ", entry.five_hour], ["weekly", "tuần", entry.weekly]]) {
    if (!win || typeof win.left_pct !== "number" || !Number.isFinite(win.left_pct)) continue;
    if (win.resets_at) {
      const resetMs = Date.parse(win.resets_at);
      if (Number.isFinite(resetMs) && resetMs <= now) continue;
    }
    if (win.left_pct >= 0 && win.left_pct < 20) {
      windows.push({
        key, label, left_pct: win.left_pct, used_pct: 100 - win.left_pct,
        resets_at: win.resets_at ?? null,
        reset_text: win.resets_at ? clockText(win.resets_at, now) : "",
      });
    }
  }
  if (!windows.length) return null;
  const primary = windows.reduce((best, item) => (item.left_pct < best.left_pct ? item : best), windows[0]);
  return { badge: "Sắp hết hạn mức", primary, windows };
}
// Câu cảnh báo ngắn cho màn Giao việc / WO khi vai viết hoặc vai rà trỏ vào tài khoản sắp hết hạn mức. Không tự đổi tài khoản.
export function roleLimitWarnings({ limits, distro = "", project = "", wo = null, now = Date.now() } = {}) {
  if (!limits || ["merged", "discarded"].includes(wo?.status)) return [];
  const targetDistro = distro || wo?.distro || "";
  if (targetDistro && limits.distro && targetDistro.toLowerCase() !== limits.distro.toLowerCase()) return [];
  const targetProject = project || wo?.project || "";
  const accounts = Array.isArray(limits.accounts) ? limits.accounts : [];
  const providers = Array.isArray(limits.providers) ? limits.providers : [];
  const out = [];
  for (const [role, roleLabel] of [["coder", "Vai viết"], ["auditor", "Vai rà"]]) {
    const rawBound = targetProject ? limits.project_accounts?.[targetProject]?.[role] : null;
    const boundIds = Array.isArray(rawBound) ? rawBound.filter(Boolean) : rawBound ? [rawBound] : [];
    let entry = null;
    if (boundIds.length) {
      const matched = boundIds.map((id) => accounts.find((a) => a.account_id === id)).filter(Boolean);
      entry = (wo?.roles?.[role] ? matched.find((a) => a.provider === wo.roles[role]) : null) ?? matched[0] ?? null;
    } else {
      const provider = wo?.roles?.[role] ?? providers.find((p) => (p.roles ?? []).includes(role))?.provider ?? null;
      if (provider) {
        entry = accounts.find((a) => a.origin === "legacy_seat" && a.provider === provider)
          ?? providers.find((p) => p.provider === provider) ?? null;
      }
    }
    let warnEntry = entry;
    if (entry?.provider === "google" && entry.groups && typeof entry.groups === "object") {
      const grpKey = isClaudeViaAgy(wo?.roles?.[role + "_model"]) ? "claude" : "gemini";
      const grp = entry.groups[grpKey];
      warnEntry = grp?.status === "ok"
        ? { ...entry, status: "ok", five_hour: grp.five_hour, weekly: grp.weekly } : null;
    }
    const warning = limitWarning(warnEntry, now);
    if (!warning) continue;
    const acct = entry.label ? `${seatOf(entry.provider)} · ${entry.label}` : seatOf(entry.provider);
    const detail = warning.windows.map((w) => `khung ${w.label} còn ${w.left_pct}%`
      + (w.reset_text ? ` (mở lại lúc ${w.reset_text})` : " (hãng không báo giờ mở lại)")).join(", ");
    out.push({
      role, provider: entry.provider, account_id: entry.account_id ?? null, warning,
      text: `${roleLabel} (${acct}) đã dùng quá 80% hạn mức: ${detail}. AO không tự đổi tài khoản.`,
    });
  }
  return out;
}
const ACCOUNT_PROVIDERS = new Set(["anthropic", "openai", "google"]);
const escAttrVal = (value) => String(value ?? "").replace(/\\/g, "\\\\").replace(/"/g, '\\"');

export function accountRowTarget(provider) {
  return ACCOUNT_PROVIDERS.has(provider) ? `.wsl-${provider}` : "";
}

// C1201-13: bộ chọn đích tới đúng điều khiển (Xác nhận $0 / Đăng nhập / Gia hạn) của đúng tài khoản và hãng.
export function accountActionTarget({ provider = "", accountId = "", action = "" } = {}) {
  if (!ACCOUNT_PROVIDERS.has(provider)) return "";
  const act = typeof action === "string" && action.trim() ? action.trim() : "";
  const aid = typeof accountId === "string" && accountId.trim() ? accountId.trim() : "";
  if (act && aid) return `[data-account-action="${escAttrVal(act)}"][data-account-id="${escAttrVal(aid)}"]`;
  if (act) return `.wsl-${provider} [data-account-action="${escAttrVal(act)}"]`;
  if (aid) return `[data-account-id="${escAttrVal(aid)}"]`;
  return `.wsl-${provider}`;
}

const isHiddenInRoot = (node, root) => {
  let cur = node;
  while (cur && cur !== root) {
    if (cur.hidden === true) return true;
    cur = cur.parentElement ?? cur.parent ?? null;
  }
  return cur?.hidden === true;
};

const distroOfNode = (node, root) => {
  let cur = node;
  while (cur && cur !== root) {
    if (cur?.dataset?.distro) return String(cur.dataset.distro);
    cur = cur.parentElement ?? cur.parent ?? null;
  }
  return cur?.dataset?.distro ? String(cur.dataset.distro) : "";
};

const isButtonNode = (node) => String(node?.tagName ?? node?.tag ?? "").toLowerCase() === "button";

// C1201-13 & C1201-205: tìm điều khiển trong màn đích, kiểm máy và tài khoản; không lấy nhầm nút tài khoản/hãng khác hoặc nút trong màn ẩn.
export function findAccountControl(root, { target = "", provider = "", accountId = "", distro = "", action = "" } = {}) {
  if (!root || root.hidden === true) return null;
  const all = (typeof root.querySelectorAll === "function"
    ? [...root.querySelectorAll("button, [data-account-action], [data-account-id], [data-provider], [data-distro], [data-renew-btn], tr")]
    : []).filter((n) => !isHiddenInRoot(n, root));
  const sameStr = (a, b) => String(a ?? "").toLowerCase() === String(b ?? "").toLowerCase();
  const hasAction = (n) => Boolean(action && n?.dataset?.accountAction === action);
  const distroOk = (n) => !distro || sameStr(distroOfNode(n, root), distro);
  const distroNotConflict = (n) => {
    const d = distroOfNode(n, root);
    return !distro || !d || sameStr(d, distro);
  };
  const provOk = (n) => !provider || !n?.dataset?.provider || n.dataset.provider === provider;
  const isLegacyScope = (n) => n?.dataset?.accountOrigin !== "managed"
    && (n?.dataset?.accountOrigin === "legacy" || !n?.dataset?.accountId);

  if (accountId) {
    if (action) {
      const exactBtn = all.find((n) => hasAction(n) && n.dataset?.accountId === accountId && distroOk(n) && provOk(n));
      if (exactBtn) return exactBtn;
    }
    const acctCard = all.find((n) => n.dataset?.accountId === accountId && !n.dataset?.accountAction && !isButtonNode(n)
      && distroOk(n) && provOk(n));
    if (acctCard) return acctCard;
    return null;
  }

  if (provider) {
    if (action) {
      // C1201-205: khi chỉ truyền hãng (tài khoản gốc) mà nút của tài khoản gốc vắng mặt,
      // tuyệt đối không rơi xuống nút của tài khoản bổ sung (managed) cùng hãng.
      const legacyMatch = all.find((n) => hasAction(n) && n.dataset?.provider === provider && distroOk(n)
        && isLegacyScope(n));
      if (legacyMatch) return legacyMatch;
    }
    const provCard = all.find((n) => n.dataset?.provider === provider && !n.dataset?.accountAction
      && !isButtonNode(n) && distroOk(n) && isLegacyScope(n));
    if (provCard) return provCard;
    if (ACCOUNT_PROVIDERS.has(provider) && typeof root.querySelector === "function") {
      const row = root.querySelector(`.wsl-${provider}`);
      if (row && !isHiddenInRoot(row, root) && distroOk(row)) return row;
    }
    if (distro) {
      const machineCard = all.find((n) => !n.dataset?.accountAction && !n.dataset?.accountId
        && !n.dataset?.provider && n.dataset?.accountOrigin !== "managed"
        && !isButtonNode(n) && sameStr(n.dataset?.distro, distro));
      if (machineCard) return machineCard;
    }
    return null;
  }

  if (action) {
    const actMatch = all.find((n) => hasAction(n) && distroOk(n));
    if (actMatch) return actMatch;
    return null;
  }

  if (target && typeof root.querySelector === "function") {
    try {
      const direct = root.querySelector(target);
      if (direct && !isHiddenInRoot(direct, root) && distroNotConflict(direct)) return direct;
    } catch { /* bỏ qua bộ chọn không được fake DOM hỗ trợ */ }
  }
  return null;
}

// C1201-205: chỉ tìm điều khiển trong màn đích (#view-<view>); thiếu nút thì đưa tiêu điểm về thẻ đúng hoặc tiêu đề màn (#page-title).
export function resolveViewFocusTarget(doc, view, { target = "", provider = "", accountId = "", distro = "", action = "" } = {}) {
  if (!doc || typeof doc.querySelector !== "function") return null;
  const viewRoot = view ? doc.querySelector("#view-" + view) : null;
  const hasAccountQuery = Boolean(provider || accountId || action);
  if (viewRoot && !viewRoot.hidden) {
    const found = findAccountControl(viewRoot, { target, provider, accountId, distro, action });
    if (found) return found;
    if (!hasAccountQuery && target) {
      try {
        const direct = viewRoot.querySelector(target);
        if (direct && !isHiddenInRoot(direct, viewRoot)) return direct;
      } catch { /* bỏ qua */ }
    }
  }
  return doc.querySelector("#page-title") ?? null;
}

// C1201-301: kiểm tra trạng thái chưa đăng nhập / đang chờ đăng nhập lại; luôn đứng trước xác nhận $0.
export function entryNeedsLogin(entry) {
  if (!entry || typeof entry !== "object") return false;
  if (entry.status === "logged_out" || entry.status === "needs_login") return true;
  if (entry.blocked_reason === "needs_login" || entry.blocked_reason === "logged_out") return true;
  if (entry.logged_out === true) return true;
  if (typeof entry.auth_state === "string" && entry.auth_state !== "" && entry.auth_state !== "logged_in") {
    return true;
  }
  return false;
}

// V1.20.1 & C1201-301: hàm thuần dùng chung cho các khu hạn mức.
export function limitBlockedDisplay(entry) {
  const reason = entry?.blocked_reason;
  if (reason === "resting") {
    return {
      reason,
      text: "Đang nghỉ",
      actionLabel: "",
      actionView: "",
      actionKind: "",
      target: "",
      warn: false,
    };
  }
  if (entryNeedsLogin(entry)) return null;
  if (reason === "needs_attest") {
    const provider = entry?.provider ?? "";
    const accountId = entry?.account_id ?? "";
    const target = accountActionTarget({ provider, accountId, action: "attest" });
    return {
      reason,
      text: "Cần xác nhận $0",
      actionLabel: target ? "Xác nhận" : "",
      actionView: target ? "connections" : "",
      actionKind: target ? "attest" : "",
      provider,
      ...(accountId ? { accountId } : {}),
      target,
      warn: true,
    };
  }
  return null;
}

// V1.20.2 PL-3 & C1202-07: thông báo V-03 bằng tiếng Việt có dấu kèm hướng dẫn dời/xóa tệp và bấm đúng nhãn nút trên màn hình hiện tại;
// đường dẫn và mã V-03 chỉ nằm trong phần thu gọn "Chi tiết kỹ thuật".
export const V03_CORE_MESSAGE = "Thư mục làm việc đang có tệp cấu hình riêng của AI (như CLAUDE.md, .claude, cấu hình MCP).";
export function v03UserMessage(actionLabel = "Thử chạy lại") {
  const label = typeof actionLabel === "string" ? actionLabel.trim() : "";
  return label
    ? `${V03_CORE_MESSAGE} Hãy dời hoặc xóa các tệp đó rồi bấm "${label}".`
    : `${V03_CORE_MESSAGE} Hãy dời hoặc xóa các tệp đó rồi thử lại.`;
}
export const V03_USER_MESSAGE = v03UserMessage("Thử chạy lại");
const V03_TEXT_RE = /\bV-03\b|Thu muc lam viec khong co file cau hinh\/hook\/MCP|\bWORKCFG\b|File cau hinh la trong thu muc ghe|File cau hinh bi sua sau khi app sinh|Thu muc cha cua vung ghe co file cau hinh CLI/i;
const V03_CODES = new Set(["SEAT_FOREIGN_CONFIG", "SEAT_CONFIG_CHANGED", "SEAT_PARENT_CONFIG"]);
const V03_CODE_RE = /\b(?:SEAT_FOREIGN_CONFIG|SEAT_CONFIG_CHANGED|SEAT_PARENT_CONFIG)\b/;
const V03_PATH_HINT_RE = /(?:^|[\s/“"'])(\.claude(?:\.json)?|\.mcp\.json|\.gemini|\.codex|\.agent|\.agents|\.vscode|\.cursor|\.antigravity|CLAUDE(?:\.local)?\.md|AGENTS(?:\.override)?\.md|GEMINI\.md|\/home\/seat\/work\/)/i;

export function isV03Text(text) {
  return typeof text === "string" && V03_TEXT_RE.test(text);
}

export function isV03Check(check) {
  if (!check || typeof check !== "object") return false;
  return isV03Text(check.name) || isV03Text(check.detail) || V03_PATH_HINT_RE.test(String(check.detail ?? ""));
}

export function isV03Error(error) {
  if (!error) return false;
  if (typeof error === "string") {
    return isV03Text(error)
      || V03_CODE_RE.test(error)
      || (/\b(?:WO|AUTO)_DISTRO_CONFIG\b/.test(error) && V03_PATH_HINT_RE.test(error));
  }
  if (error.v03 === true || error.error_kind === "v03") return true;
  const msg = String(error.message ?? "");
  const code = String(error.code ?? error.field ?? "");
  if (V03_CODES.has(code) || isV03Text(msg)) return true;
  const isDistroCfg = /^(?:WO|AUTO)_DISTRO_CONFIG\b/.test(msg) || code === "DISTRO_CONFIG" || code === "AUTO_DISTRO_CONFIG";
  if (isDistroCfg && V03_PATH_HINT_RE.test(msg)) return true;
  const list = Array.isArray(error.errors) ? error.errors : [];
  return list.some((x) => {
    const f = String(x?.field ?? x?.code ?? "");
    const m = String(x?.message ?? "");
    if (V03_CODES.has(f) || isV03Text(m)) return true;
    return (isDistroCfg || f === "DISTRO_CONFIG") && V03_PATH_HINT_RE.test(m);
  });
}

export function formatV03Error(error, { prefix = "", actionLabel = "Thử chạy lại" } = {}) {
  if (!isV03Error(error)) return null;
  const msg = typeof error === "string" ? error : String(error?.technical ?? error?.message ?? "").trim();
  const list = Array.isArray(error?.errors) ? error.errors : [];
  const v03Details = [];
  const otherDetails = [];
  let hasOtherDistroCheck = Boolean(error?.has_other_checks || error?.hasOtherChecks);
  for (const x of list) {
    const f = String(x?.field ?? x?.code ?? "").trim();
    const m = String(x?.message ?? "").trim();
    if (!m) continue;
    const itemIsV03 = V03_CODES.has(f) || isV03Text(m) || V03_PATH_HINT_RE.test(m);
    if (itemIsV03) v03Details.push(m);
    else {
      otherDetails.push(m);
      hasOtherDistroCheck = true;
    }
  }
  const rawDetails = [...v03Details, ...otherDetails];
  const technicalParts = [];
  if (rawDetails.length) {
    if (msg && /\bV-03\b/i.test(msg) && !rawDetails.some((d) => /\bV-03\b/i.test(d))) {
      technicalParts.push(msg);
    }
    technicalParts.push(...rawDetails);
  } else if (msg) {
    technicalParts.push(msg);
  }
  const technical = [...new Set(technicalParts)].join(" — ");
  const extra = hasOtherDistroCheck ? "\nNgoài ra máy công ty còn mục kiểm tra an toàn khác chưa đạt." : "";
  return {
    text: `${prefix}${v03UserMessage(actionLabel)}${extra}`,
    technical,
  };
}

export function formatDistroChecks(checks, { heading = "", actionLabel = "Thử chạy lại" } = {}) {
  const bad = (Array.isArray(checks) ? checks : []).filter((c) => c && !c.ok);
  if (!bad.length) return null;
  const hasV03 = bad.some(isV03Check);
  const others = bad.filter((c) => !isV03Check(c));
  const rawOf = (c) => (c.detail ? `${c.name}: ${c.detail}` : String(c.name ?? ""));
  if (!hasV03) {
    const plain = others.map(rawOf).filter(Boolean).join("; ");
    return { text: heading ? `${heading}: ${plain}` : plain, technical: "" };
  }
  const v03Checks = bad.filter(isV03Check);
  const technical = [...v03Checks, ...others].map(rawOf).filter(Boolean).join("; ");
  const userMsg = v03UserMessage(actionLabel);
  const body = others.length
    ? `${userMsg} Ngoài ra máy công ty còn mục kiểm tra an toàn khác chưa đạt.`
    : userMsg;
  const text = heading ? `${heading}: ${body}` : body;
  return { text, technical };
}

export function renderRichError(el, container, info) {
  if (!container) return;
  const text = typeof info === "string" ? info : String(info?.text ?? "");
  const technical = typeof info === "object" && info ? String(info.technical ?? "").trim() : "";
  if (!text) {
    if (typeof container.replaceChildren === "function") container.replaceChildren();
    else container.textContent = "";
    return;
  }
  if (!technical || typeof container.replaceChildren !== "function" || typeof el !== "function") {
    container.textContent = text;
    return;
  }
  container.replaceChildren(
    el("span", { textContent: text }),
    el("details", { className: "log-raw" },
      el("summary", { textContent: "Chi tiết kỹ thuật" }),
      el("code", { className: "raw", textContent: technical })),
  );
}

// V1.20.1 & C1201-301: hàm thuần dùng chung cho khu Hạn mức, khối theo máy và cột trái.
// Thứ tự: Chưa có máy công ty -> Đang nghỉ -> Cần đăng nhập (kèm nút Đăng nhập) -> Cần xác nhận $0 (kèm nút Xác nhận) -> các trạng thái chưa có số.
export function limitStatusDisplay(entry, { reading = false, woRunning = false, resting = false, limitsMissing = false, noDistro = false } = {}) {
  if (noDistro) {
    return {
      reason: "no_distro",
      text: "Chưa có máy công ty",
      compactText: "Chưa có máy công ty",
      actionLabel: "",
      actionView: "",
      actionKind: "",
      target: "",
      warn: false,
    };
  }
  const isResting = Boolean(resting || entry?.resting || entry?.blocked_reason === "resting");
  if (isResting) {
    return {
      reason: "resting",
      text: "Đang nghỉ",
      compactText: "Đang nghỉ",
      actionLabel: "",
      actionView: "",
      actionKind: "",
      target: "",
      warn: false,
    };
  }
  if (entryNeedsLogin(entry)) {
    const provider = entry?.provider ?? "";
    const accountId = entry?.account_id ?? "";
    const target = accountActionTarget({ provider, accountId, action: "login" });
    return {
      reason: "logged_out",
      text: "Cần đăng nhập",
      compactText: "Cần đăng nhập",
      actionLabel: target ? "Đăng nhập" : "",
      actionView: target ? "connections" : "",
      actionKind: target ? "login" : "",
      provider,
      ...(accountId ? { accountId } : {}),
      target,
      warn: true,
    };
  }
  const blocked = limitBlockedDisplay(entry);
  if (blocked) {
    return { ...blocked, compactText: blocked.text };
  }
  if (reading) {
    return {
      reason: "reading",
      text: "Đang đọc…",
      compactText: "Đang đọc…",
      actionLabel: "",
      actionView: "",
      actionKind: "",
      target: "",
      warn: false,
    };
  }
  if (woRunning && (!entry || entry.status === "unread")) {
    return {
      reason: "wo_running",
      text: "Đang chạy việc, chờ lượt sau",
      compactText: "Chờ chạy xong",
      actionLabel: "",
      actionView: "",
      actionKind: "",
      target: "",
      warn: false,
    };
  }
  if (entry?.status === "unknown") {
    return {
      reason: "unknown",
      text: "Không đọc được từ hãng, bấm Đọc lại",
      compactText: "Không đọc được",
      actionLabel: "",
      actionView: "",
      actionKind: "",
      target: "",
      warn: false,
    };
  }
  if (limitsMissing) {
    return {
      reason: "loading",
      text: "Đang chờ đọc hạn mức",
      compactText: "Đang chờ đọc",
      actionLabel: "",
      actionView: "",
      actionKind: "",
      target: "",
      warn: false,
    };
  }
  return {
    reason: "unread",
    text: "Chưa đọc, bấm Đọc lại",
    compactText: "Chưa đọc · bấm xem",
    actionLabel: "",
    actionView: "",
    actionKind: "",
    target: "",
    warn: false,
  };
}

// Dựng các thanh khung giờ (5 giờ, Tuần, theo model) dùng chung cho trang Hạn mức và limitRows.
export function buildLimitBars(entry, now = Date.now(), warning = null) {
  if (!entry || !entry.five_hour || !entry.weekly) return [];
  const hasWarn = (key) => Boolean(warning?.windows.some((w) => w.key === key));
  const bar = (label, value, warn = false) => ({
    label,
    left: value.left_pct,
    low: value.left_pct < 10,
    warn,
    text: `còn ${value.left_pct}%` + (!value.resets_at ? "" : Date.parse(value.resets_at) <= now
      ? " · đã tới giờ đặt lại, cần đọc lại" : " · đặt lại " + clockText(value.resets_at, now)),
  });
  return [
    bar("5 giờ", entry.five_hour, hasWarn("five_hour")),
    bar("Tuần", entry.weekly, hasWarn("weekly")),
    ...(entry.models ?? []).filter((m) => m.left_pct < entry.weekly.left_pct).map((m) => bar("Tuần, riêng " + m.name, m, false)),
  ];
}

export function formatLimitReadAt(entry, now = Date.now()) {
  if (!entry) return "";
  return entry.read_at
    ? (entry.stale ? formatStaleReadAt(entry.read_at, now) : "đọc lúc " + clockText(entry.read_at, now))
    : (entry.stale ? "dữ liệu cũ, đang cập nhật" : "");
}

// A4 + C1201-06 + C1201-07: trạng thái chặn (needs_attest, resting) và logged_out thắng số lưu.
export function limitRows(view, now = Date.now()) {
  const legacyIdByProv = new Map(
    (Array.isArray(view.accounts) ? view.accounts : [])
      .filter((a) => a?.origin === "legacy_seat" && a.account_id && a.provider)
      .map((a) => [a.provider, a.account_id]),
  );
  const toAction = (statusInfo, fallbackEntry) => (statusInfo?.actionLabel ? {
    label: statusInfo.actionLabel,
    view: statusInfo.actionView,
    target: statusInfo.target,
    ...(statusInfo.actionKind ? { actionKind: statusInfo.actionKind } : {}),
    ...(statusInfo.provider || fallbackEntry?.provider ? { provider: statusInfo.provider || fallbackEntry.provider } : {}),
    ...(statusInfo.accountId || fallbackEntry?.account_id ? { accountId: statusInfo.accountId || fallbackEntry.account_id } : {}),
  } : null);
  const format = (rawEntry, name, role, resting) => {
    const accountId = rawEntry.account_id ?? (rawEntry.origin ? "" : legacyIdByProv.get(rawEntry.provider) ?? "");
    const entry = accountId && !rawEntry.account_id ? { ...rawEntry, account_id: accountId } : rawEntry;
    const isBlockedOrOut = entryNeedsLogin(entry)
      || Boolean(limitBlockedDisplay(entry))
      || Boolean(resting || entry.resting);
    const read = isBlockedOrOut ? "" : formatLimitReadAt(entry, now);
    if (!isBlockedOrOut && entry.provider === "google" && entry.groups && typeof entry.groups === "object"
        && entry.status !== "unread") {
      const suffix = entry.label ? ` · ${entry.label}` : "";
      return [
        ["gemini", `Gemini qua Antigravity${suffix}`, entry.groups.gemini],
        ["claude", `Claude qua Antigravity${suffix}`, entry.groups.claude],
      ].map(([group, groupName, grp]) => {
        const ok = grp?.status === "ok" && grp.five_hour && grp.weekly;
        const synthetic = ok ? { status: "ok", stale: entry.stale, read_at: entry.read_at, five_hour: grp.five_hour, weekly: grp.weekly } : null;
        const warning = synthetic ? limitWarning(synthetic, now) : null;
        const grpStatus = !ok
          ? limitStatusDisplay({
            provider: entry.provider,
            ...(entry.account_id ? { account_id: entry.account_id } : {}),
            status: grp?.status ?? "unknown",
            ...(entry.blocked_reason ? { blocked_reason: entry.blocked_reason } : {}),
            ...(entry.resting ? { resting: true } : {}),
          }, { reading: Boolean(view.reading), woRunning: Boolean(view.wo_running), resting })
          : null;
        const grpBlockedReason = grpStatus && ["needs_attest", "resting"].includes(grpStatus.reason) ? grpStatus.reason : "";
        const grpAction = toAction(grpStatus, entry);
        return {
          provider: entry.provider, group, ...(entry.account_id ? { account_id: entry.account_id } : {}),
          name: groupName, role, warning,
          bars: ok ? buildLimitBars({ five_hour: grp.five_hour, weekly: grp.weekly }, now, warning) : [],
          note: ok ? "" : grpStatus.text,
          ...(grpStatus?.warn ? { noteWarn: true } : {}),
          ...(grpBlockedReason ? { blockedReason: grpBlockedReason } : {}),
          ...(grpAction ? { action: grpAction } : {}),
          read,
        };
      });
    }
    const ok = !isBlockedOrOut && entry.status === "ok" && Boolean(entry.five_hour && entry.weekly);
    const warning = ok ? limitWarning(entry, now) : null;
    const statusInfo = !ok
      ? limitStatusDisplay(
        !isBlockedOrOut && entry.status === "ok" ? { ...entry, status: "unknown" } : entry,
        { reading: Boolean(view.reading), woRunning: Boolean(view.wo_running), resting },
      )
      : null;
    const blockedReason = statusInfo && ["needs_attest", "resting"].includes(statusInfo.reason) ? statusInfo.reason : "";
    const action = toAction(statusInfo, entry);
    return [{
      provider: entry.provider, ...(entry.account_id ? { account_id: entry.account_id } : {}), name, role, warning,
      bars: ok ? buildLimitBars(entry, now, warning) : [],
      note: ok ? "" : statusInfo.text,
      ...(statusInfo?.warn ? { noteWarn: true } : {}),
      ...(blockedReason ? { blockedReason } : {}),
      ...(action ? { action } : {}),
      read,
    }];
  };
  const providers = Array.isArray(view.providers) ? view.providers : [];
  const rootRows = providers.flatMap((entry) => format(
    entry,
    seatOf(entry.provider),
    entry.resting ? "đang nghỉ" : (entry.roles ?? []).map((role) => LIMIT_ROLE[role] ?? role).join(", ") || "dự phòng",
    entry.resting,
  ));
  if (!Array.isArray(view.accounts) || !view.accounts.length) return rootRows;
  const rootProviders = new Set(providers.map((entry) => entry.provider));
  const rest = view.accounts.filter((entry) => entry.origin === "ao_managed" || !rootProviders.has(entry.provider));
  const ordered = [
    ...rest.filter((entry) => entry.origin !== "ao_managed"),
    ...rest.filter((entry) => entry.origin === "ao_managed"),
  ];
  return [
    ...rootRows,
    ...ordered.flatMap((entry) => format(
      entry,
      entry.label ? `${seatOf(entry.provider)} · ${entry.label}` : seatOf(entry.provider),
      entry.origin === "ao_managed" ? "tài khoản thêm" : "tài khoản gốc",
      false,
    )),
  ];
}

const fold = (text) => String(text ?? "").normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/gi, "d").toLowerCase();
// R3: chỉ lọc trong dữ liệu đã tải. Gõ không dấu vẫn ra.
export function searchItems(query, { wos = [], projects = [] }, limit = 20) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const hit = (...texts) => { const all = fold(texts.join(" ")); return words.every((word) => all.includes(word)); };
  return [
    ...projects.filter((p) => hit(p.name, p.distro)).map((project) => ({ kind: "project", project })),
    ...wos.filter((wo) => hit(wo.wo_id, wo.title, wo.project)).map((wo) => ({ kind: "wo", wo })),
  ].slice(0, limit);
}

// Owner tự tắt hoặc chỉ là hết lượt thì không phải việc khẩn.
const QUIET_REASONS = new Set(["DISABLED", "COOLDOWN"]);
// R4: chỉ dựng từ dữ liệu máy chủ. seatName, reasonText là hàm đổi mã sang chữ của giao diện.
export function alertsFrom({ distros = [], embedded = [], sessions = [], limits = null }, { seatName, reasonText, cleanupText }) {
  const alerts = [];
  // target: nút cần đưa người dùng tới sau khi màn đã tải.
  const add = (text, label, view, target, extra = {}) => alerts.push({ text, label, view, ...(target ? { target } : {}), ...extra });
  if (!distros.length) add("Chưa có máy công ty để chạy việc.", "Tạo máy", "connections");
  for (const d of distros) {
    if (d.identity_complete === false) add(`Máy ${d.name} chưa được nhận quản lý.`, "Mở Máy công ty", "connections");
    if (d.wo_cleanup_pending) add(cleanupText(d.name), "Mở Máy công ty", "connections");
  }
  for (const x of sessions.filter(({ status }) => status === "cleanup_pending")) {
    const s = embedded.find(({ profile_id }) => profile_id === x.profile_id);
    add(`Ghế ${s ? seatName(s) : x.profile_id} trên máy ${x.distro} đã dừng nhưng chưa dọn xong. Bấm "Dọn lại" ở mục Ghế đang chạy.`, "Tới nút Dọn lại", "connections", `[data-cleanup=${JSON.stringify(x.kind + ":" + x.id)}]`);
  }
  // Chỉ khi chính CLI hoặc hồ sơ báo chưa đăng nhập; ghế đang nghỉ thì không cần.
  const out = (limits?.providers ?? []).filter((entry) => entry.status === "logged_out" && !entry.resting);
  if (out.length) {
    add(
      `${out.map(({ provider }) => seatOf(provider)).join(", ")} chưa đăng nhập trên máy ${limits.distro} nên không chạy được việc.`,
      "Mở để đăng nhập",
      "connections",
      accountActionTarget({ provider: out[0].provider, action: "login" }),
      { provider: out[0].provider, action: "login", ...(limits?.distro ? { distro: limits.distro } : {}) },
    );
  }
  // Nhiều ghế cùng một lý do thì gộp một dòng.
  const blocked = new Map(), expired = [], expiredProviders = [];
  for (const s of embedded) {
    const reasons = (s.reason_items ?? []).filter((r) => !QUIET_REASONS.has(r.code ?? r.field));
    if (s.usable === false && reasons.length) {
      const why = [...new Set(reasons.map(reasonText))].join(" ");
      blocked.set(why, [...(blocked.get(why) ?? []), seatName(s)]);
    }
    if ((s.warnings ?? []).some((w) => /_EXPIRED$/.test(w.code))) {
      expired.push(seatName(s));
      if (ACCOUNT_PROVIDERS.has(s.provider)) expiredProviders.push(s.provider);
    }
  }
  if (distros.length) {
    for (const [why, seats] of blocked) add(`${seats.join(", ")} chưa mở được. ${why}`, "Mở Máy công ty", "connections");
  }
  if (expired.length) {
    add(
      `Đã quá hạn kiểm lại điều khoản hoặc công tắc trả thêm tiền: ${expired.join(", ")}.`,
      "Mở để gia hạn",
      "connections",
      "[data-renew-btn]",
      {
        action: "renew",
        ...(expiredProviders[0] ? { provider: expiredProviders[0] } : {}),
        ...(limits?.distro ? { distro: limits.distro } : {}),
      },
    );
  }
  return alerts;
}

export const RAIL_DRAWER_QUERY = "(max-width: 899px)";
export const FLOW_DRAWER_QUERY = "(max-width: 1199px)";
// C119-08: chỉ chặn hành vi mặc định của <a> khi là lần bấm thường không có phím bổ trợ.
export function isPlainLinkClick(event) {
  if (!event) return true;
  if (event.defaultPrevented) return false;
  if (event.button !== undefined && event.button !== 0) return false;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
  return true;
}
// C119-09: khi thoát app, khóa mọi nút/ô nhập và ẩn liên kết ở hai cột bên để không bấm gọi setView().
export function disableSidebarsOnQuit(doc = document) {
  for (const b of doc.querySelectorAll(".sidebar button, .sidebar input, .flow button, .flow input, .flow select, .flow textarea")) {
    b.disabled = true;
  }
  for (const a of doc.querySelectorAll(".sidebar a, .flow a")) {
    a.hidden = true;
    a.onclick = null;
  }
  const rq = doc.querySelector("#rail-quotas");
  if (rq) {
    rq.setAttribute?.("aria-disabled", "true");
    rq.onclick = null;
    rq.onkeydown = null;
  }
  const rqOpen = doc.querySelector("#rail-quotas-open");
  if (rqOpen) {
    rqOpen.hidden = true;
    rqOpen.disabled = true;
    rqOpen.setAttribute?.("aria-disabled", "true");
    rqOpen.tabIndex = -1;
    rqOpen.onclick = null;
    rqOpen.onkeydown = null;
  }
}
const EDITABLE_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);
function isEditableNode(node) {
  if (!node) return false;
  if (EDITABLE_TAGS.has(String(node.tagName ?? node.tag ?? "").toUpperCase())) return true;
  if (node.isContentEditable === true) return true;
  const ce = node.getAttribute?.("contenteditable");
  return ce === "" || ce === "true" || ce === "plaintext-only";
}

export function createShell({
  $, el, doc = document, media = (query) => matchMedia(query),
  openView, openWo, openProject, readLimits = () => {}, onFlowVisible = () => {}, now: clock = Date.now,
  storage = globalThis.sessionStorage,
  canMergeWo = null, blockedWo = () => "", mergeWo = null, errorText = (error) => String(error?.message ?? error ?? ""),
}) {
  let work = { wos: [], projects: [] };
  let flowKey = null, alertKey = null, alerts = [], alertsStale = false, current = "home";
  const flowMerging = new Set();
  const flowMergeErrors = new Map();
  const node = (tag, textContent, className = "") => el(tag, { textContent, className });
  const settingsShell = () => $("#settings-shell");
  const settingsNav = () => $("#settings-nav");
  const settingsSelect = () => $("#settings-select");
  const settingsNavItems = () => {
    const nav = settingsNav();
    if (!nav || typeof nav.querySelectorAll !== "function") return [];
    const links = [...nav.querySelectorAll("a")].filter((item) => Boolean(item.dataset?.view));
    if (links.length) return links;
    return [...nav.querySelectorAll("button")].filter((item) => Boolean(item.dataset?.view));
  };
  const lastSettingsView = () => readLastSettingsView(storage);
  const saveLastSettingsView = (view) => {
    if (!isSettingsView(view)) return;
    try { storage?.setItem?.(SETTINGS_LAST_KEY, view); } catch { /* trình duyệt khóa bộ nhớ phiên */ }
  };

  // Menu "Cài đặt và máy" (R2).
  const menu = $("#settings-menu"), menuButton = $("#menu-button");
  const allMenuItems = () => [...(menu?.querySelectorAll?.('[role="menuitem"]') ?? [])];
  const items = () => allMenuItems().filter((item) => !item.hidden);
  const isMenuHeading = (target) => Boolean(
    target?.getAttribute?.("role") === "presentation"
    || target?.closest?.('[role="presentation"]'),
  );
  // C1201-10: khi đang ở màn Cài đặt, ẩn các đích đã có ở danh mục bên cạnh (#settings-nav) khỏi menu để mỗi đích chỉ có một lối vào trên một màn.
  function syncSettingsMenu() {
    if (!menu) return;
    const inSettings = isSettingsView(current);
    const navViews = new Set(settingsNavItems().map((n) => n.dataset?.view).filter(Boolean));
    const inSideNav = (v) => Boolean(v && (navViews.size ? navViews.has(v) : isSettingsView(v)));
    for (const item of allMenuItems()) {
      item.hidden = inSettings && inSideNav(item.dataset?.view);
    }
    const kids = [...(menu.children ?? [])];
    let curGroup = null;
    let groupHasVisible = false;
    const flushGroup = () => { if (curGroup) curGroup.hidden = !groupHasVisible; };
    for (const child of kids) {
      if (isMenuHeading(child)) {
        flushGroup();
        curGroup = child;
        groupHasVisible = false;
      } else if (!child.hidden) {
        groupHasVisible = true;
      }
    }
    flushGroup();
  }
  let lastMenuItem = null;
  function closeMenu({ focus = false } = {}) {
    if (menu.hidden) return;
    menu.hidden = true;
    menuButton.setAttribute("aria-expanded", "false");
    if (focus) menuButton.focus();
  }
  function openMenu(last = false) {
    syncSettingsMenu();
    menu.hidden = false;
    menuButton.setAttribute("aria-expanded", "true");
    const target = items().at(last ? -1 : 0) ?? null;
    lastMenuItem = target;
    target?.focus();
  }

  // Cửa sổ hẹp: khung trái (dưới 900) và khung phải (dưới 1200) thành ngăn kéo.
  const drawers = {
    rail: { pane: $("#rail"), toggle: $("#rail-toggle"), query: RAIL_DRAWER_QUERY },
    flow: { pane: $("#flow"), toggle: $("#flow-toggle"), query: FLOW_DRAWER_QUERY },
  };
  let opened = null;
  let flowNarrow = false;
  let lastFlowVisible = null;
  const syncFlowVisible = () => {
    const visible = !flowNarrow || opened === "flow";
    if (visible === lastFlowVisible) return;
    lastFlowVisible = visible;
    onFlowVisible(visible);
  };
  function closeDrawer({ focus = false } = {}) {
    if (!opened) return;
    const { toggle } = drawers[opened];
    doc.body.classList.remove(opened + "-open");
    for (const other of [$("#main"), drawers.rail.pane, drawers.flow.pane]) other.inert = false;
    toggle.setAttribute("aria-expanded", "false");
    $("#scrim").hidden = true;
    opened = null;
    syncFlowVisible();
    closeMenu();
    if (focus) toggle.focus();
  }
  function openDrawer(name, { focus = true } = {}) {
    closeDrawer();
    const { pane, toggle } = drawers[name];
    opened = name;
    doc.body.classList.add(name + "-open");
    // Phần bị che không nhận phím Tab.
    for (const other of [$("#main"), drawers.rail.pane, drawers.flow.pane]) other.inert = other !== pane;
    toggle.setAttribute("aria-expanded", "true");
    $("#scrim").hidden = false;
    syncFlowVisible();
    if (focus) pane.querySelector("button, input")?.focus();
  }

  function renderSearch() {
    const query = $("#search").value.trim();
    const box = $("#search-results");
    box.hidden = !query;
    $("#rail-browse").hidden = Boolean(query);
    if (!query) { box.replaceChildren(); return; }
    const found = searchItems(query, work);
    const pick = (action) => () => { clearSearch(); closeDrawer(); action(); };
    box.replaceChildren(
      node("p", found.length ? `${found.length} kết quả` : "Không thấy WO hay dự án nào khớp.", "note"),
      ...found.map((item) => {
        const button = el("button", { type: "button", className: "project-button" });
        if (item.kind === "project") {
          button.append(node("span", item.project.name), node("span", "Dự án", "note"));
          button.onclick = pick(() => openProject(item.project));
        } else {
          button.dataset.woSource = "rail";
          button.append(node("span", item.wo.title || item.wo.wo_id), node("span", `${item.wo.wo_id} · ${item.wo.project}`, "note"));
          button.onclick = pick(() => openWo(item.wo, button));
        }
        return button;
      }));
  }
  function clearSearch() { $("#search").value = ""; renderSearch(); }

  // Việc đang chạy tự mở các bước; Owner bấm thì theo ý Owner.
  const toggled = new Map();
  const isOpen = (wo) => toggled.get(wo.wo_id) ?? wo.status === "running";
  const STEPS_SHOWN = 6;

  const isFlowMergeable = (wo) => Boolean(
    mergeWo && (typeof canMergeWo === "function"
      ? canMergeWo(wo)
      : ["ready", "ready_backlog", "ready_unreviewed"].includes(wo.status) && !wo.needs_reaudit),
  );

  function flowDetail(wo, now) {
    const steps = woSteps(wo, now), next = nextStep(wo), earlier = steps.length - STEPS_SHOWN;
    const canMerge = isFlowMergeable(wo);
    const blocked = canMerge ? String(blockedWo?.(wo) ?? "") : "";
    const merging = flowMerging.has(wo.wo_id);
    const mergeErr = flowMergeErrors.get(wo.wo_id) ?? null;
    const open = el("button", { type: "button", textContent: canMerge ? "Xem diff" : "Mở WO" });
    open.onclick = () => { closeDrawer(); openWo(wo, open); };
    open.dataset.key = wo.wo_id + ":open";
    open.dataset.woOpen = wo.wo_id;
    let actionRow = open;
    if (canMerge) {
      const mergeLabel = wo.tier === "red" && wo.audited_head ? `Merge ${wo.audited_head}` : "Merge";
      const mergeBtn = el("button", { type: "button", className: "primary", textContent: mergeLabel });
      mergeBtn.dataset.key = wo.wo_id + ":merge";
      mergeBtn.dataset.woAction = "merge";
      mergeBtn.disabled = merging || Boolean(blocked);
      mergeBtn.onclick = async () => {
        if (flowMerging.has(wo.wo_id) || blockedWo?.(wo)) return;
        flowMerging.add(wo.wo_id);
        flowMergeErrors.delete(wo.wo_id);
        renderFlow();
        try {
          const res = await mergeWo(wo);
          if (res?.already_handled && res?.message) flowMergeErrors.set(wo.wo_id, res.message);
        } catch (error) {
          if (!error?.asked) {
            const msg = error?.already_handled && error?.detailMessage
              ? error.detailMessage
              : (formatV03Error(error, { actionLabel: mergeLabel }) ?? errorText(error));
            flowMergeErrors.set(wo.wo_id, msg);
          }
        } finally {
          flowMerging.delete(wo.wo_id);
          renderFlow();
        }
      };
      actionRow = el("div", { className: "toolbar" }, open, mergeBtn);
    }
    const errNodes = [];
    if (mergeErr) {
      const errBox = el("div", { className: "error" });
      errBox.setAttribute?.("role", "alert");
      renderRichError(el, errBox, mergeErr);
      errNodes.push(errBox);
    }
    const activity = (wo.activity ?? []).slice(-4);
    return el("div", { className: "flow-detail", id: "flow-detail-" + wo.wo_id },
      ...(earlier > 0 ? [node("p", `${earlier} bước trước đó xem ở màn WO.`, "note")] : []),
      ...(steps.length ? [el("ol", { className: "flow-steps" }, ...steps.slice(-STEPS_SHOWN).map(({ state, text, time }) =>
        el("li", { className: "step-" + state }, node("span", text), node("span", time, "note"))))] : []),
      ...(activity.length ? [node("p", "Hoạt động gần nhất", "note"), el("ul", { className: "flow-activity" },
        ...activity.map(({ kind, text }) => node("li", kind === "run" ? "Chạy lệnh " + text : text)))] : []),
      ...(next ? [el("p", {}, node("strong", "Tiếp theo: "), node("span", next))] : []),
      ...(blocked ? [node("p", blocked, "warn")] : []),
      ...errNodes,
      actionRow);
  }

  function renderFlow() {
    const now = Date.now();
    const groups = { doing: [], waiting: [], queued: [], done: [] };
    for (const wo of work.wos) { const state = flowState(wo); groups[state.group].push({ wo, text: state.text }); }
    const facts = ({ wo, text }) => {
      const spent = (wo.runs ?? []).reduce((sum, run) => sum + (run.duration_ms || 0) + (run.tests?.duration_ms || 0), 0)
        + (wo.active_since ? Math.max(0, now - Date.parse(wo.active_since)) : 0);
      const people = `${woSeatLabel(wo, "coder")} viết · ${woSeatLabel(wo, "auditor")} rà`
        + (spent ? " · " + duration(spent) : "");
      return { title: wo.title || wo.wo_id, text, people, place: `${wo.wo_id} · ${wo.project}`, doing: woDoing(wo) };
    };
    const key = JSON.stringify(Object.values(groups).map((list) => list.map((item) =>
      [facts(item), isOpen(item.wo) && [
        woSteps(item.wo, now), nextStep(item.wo), item.wo.activity,
        isFlowMergeable(item.wo), item.wo.tier, item.wo.audited_head ?? "",
        String(blockedWo?.(item.wo) ?? ""), flowMerging.has(item.wo.wo_id), flowMergeErrors.get(item.wo.wo_id) ?? null,
      ]])));
    if (key === flowKey) return;
    flowKey = key;
    const waiting = groups.waiting.length;
    $("#flow-toggle").textContent = waiting ? `Luồng (${waiting})` : "Luồng";
    $("#flow-toggle").setAttribute("aria-label", waiting ? `Luồng, ${waiting} việc đang chờ bạn` : "Luồng");
    const row = (item) => {
      const { wo } = item, { title, text, people, place, doing } = facts(item), open = isOpen(wo);
      const button = el("button", { type: "button", className: "flow-row" });
      button.dataset.wo = wo.wo_id;
      button.dataset.key = wo.wo_id;
      button.setAttribute("aria-expanded", String(open));
      const head = node("strong", title);
      if (wo.status === "running") head.prepend?.(spinner(el));
      button.append(head, node("span", doing || text, "flow-state"), node("span", people, "note"), node("span", place, "note"));
      button.onclick = () => { toggled.set(wo.wo_id, !open); renderFlow(); };
      if (open) button.setAttribute("aria-controls", "flow-detail-" + wo.wo_id);
      return el("div", { className: "flow-item" }, button, ...(open ? [flowDetail(wo, now)] : []));
    };
    // Vẽ lại khi có WO đổi: giữ mục Đã xong đang mở và nút đang chọn bằng phím.
    const box = $("#flow-list");
    const doneOpen = box.querySelector("details")?.open ?? false;
    const focused = box.contains(doc.activeElement) ? doc.activeElement : null;
    const inView = (item) => {
      const a = item.getBoundingClientRect(), b = $("#flow").getBoundingClientRect();
      return a.bottom > b.top && a.top < b.bottom;
    };
    const seen = focused && inView(focused);
    const section = (title, list, className) => el("section", { className },
      node("h3", `${title} (${list.length})`), ...list.map(row));
    box.replaceChildren(
      // V1.26: việc đang chạy lên đầu, không bị hàng chục việc chờ đẩy khuất.
      ...(groups.doing.length ? [section("Đang làm", groups.doing, "flow-doing")] : []),
      ...(groups.waiting.length ? [section("Chờ bạn", groups.waiting, "flow-waiting")] : []),
      ...(groups.queued.length ? [section("Xếp hàng", groups.queued, "flow-queued")] : []),
      ...(!groups.waiting.length && !groups.doing.length && !groups.queued.length ? [node("p", "Không có việc nào đang mở.", "note")] : []),
      ...(groups.done.length ? [el("details", { className: "flow-done", open: doneOpen },
        node("summary", `Đã xong (${groups.done.length})`), ...groups.done.map(row))] : []));
    if (focused) {
      const buttons = [...box.querySelectorAll("button")], wanted = focused.dataset.key ?? "";
      const same = buttons.find((button) => button.dataset.key === wanted)
        // Nút "Mở WO" / "Merge" mất khi dòng tự đóng (WO vừa xong): về dòng của chính WO đó.
        ?? buttons.find((button) => button.dataset.key === wanted.replace(/:(?:open|merge)$/, ""));
      // WO vừa xong nằm trong mục đang đóng thì chọn chính mục đó.
      const hidden = same && !doneOpen && box.querySelector("details")?.contains(same);
      // Đang thấy dòng đó thì vẽ xong vẫn phải thấy; đã cuộn đi chỗ khác thì không kéo về.
      if (same && !hidden) same.focus({ preventScroll: !seen });
      else (box.querySelector("summary") ?? box.querySelector("button"))?.focus({ preventScroll: !seen });
    }
  }

  let limits, limitKey = null;
  function triggerReadLimits() {
    if (limits?.reading) return false;
    readLimits();
    return true;
  }
  function renderLimits() {
    const now = clock();
    const rows = limits ? limitRows(limits, now) : [];
    const key = JSON.stringify([limits === undefined, limits?.distro, limits?.reading, limits?.wo_running, rows]);
    if (key === limitKey) return;
    limitKey = key;
    const button = $("#limits-read");
    const title = $("#limits-title");
    const list = $("#limits-list");
    if (!button && !title && !list) return;
    if (button) {
      // Một lần hỏi lỗi thì nút vẫn còn để bấm lại.
      button.hidden = limits === undefined;
      // Giữ focus trên nút trong lúc đọc: không dùng disabled.
      button.setAttribute("aria-disabled", String(Boolean(limits?.reading)));
      button.textContent = limits?.reading ? "Đang đọc…" : "Đọc lại";
    }
    if (title) title.textContent = "Hạn mức sử dụng" + (limits?.distro ? " · " + limits.distro : "");
    if (!list) return;
    list.replaceChildren(
      ...(limits === null ? [node("p", "Chưa tải được hạn mức.", "note")] : []),
      ...(limits?.wo_running ? [node("p", "Máy đang chạy việc: số tự đọc lại ở lượt kế tiếp.", "note")] : []),
      ...rows.map(({ name, role, bars, note, noteWarn, read, warning, blockedReason, action }) => el("div", { className: "limit" },
        el("div", { className: "limit-head" },
          el("span", { className: "limit-title" }, node("strong", `${name} · ${role}`),
            ...(warning ? [node("span", warning.badge, "chip warn limit-warn-badge")] : [])),
          node("span", read, "note")),
        ...(note ? [action
          ? el("p", { className: (noteWarn || blockedReason === "needs_attest" ? "warn" : "note") + " limit-note" },
            node("span", note),
            el("button", {
              type: "button",
              className: "small quota-attest-btn",
              textContent: action.label,
              onclick: () => openView(action.view, {
                target: action.target,
                ...(action.provider ? { provider: action.provider } : {}),
                ...(action.accountId ? { accountId: action.accountId } : {}),
                ...(action.actionKind ? { action: action.actionKind } : {}),
                ...(limits?.distro ? { distro: limits.distro } : {}),
              }),
            }))
          : node("p", note, noteWarn || blockedReason === "needs_attest" ? "warn" : "note")] : []),
        ...bars.map(({ label, left, low, warn, text }) => {
          const bar = el("progress", { max: 100, value: left, className: low ? "quota-high" : warn ? "quota-warn" : "" });
          bar.setAttribute("aria-label", `${name}, ${label}`);
          return el("div", { className: "limit-bar" }, node("span", label), node("span", text, low || warn ? "warn" : "note"), bar);
        }))));
  }

  function renderAlerts() {
    const key = JSON.stringify([alerts, alertsStale, current]);
    if (key === alertKey) return;
    alertKey = key;
    $("#alerts").hidden = !alerts.length && !alertsStale;
    $("#alerts").replaceChildren(...(alertsStale ? [el("div", { className: "alert-row" },
      node("span", "Chưa kiểm được tình trạng máy và ghế; các dòng báo dưới đây có thể đã cũ."))] : []), ...alerts.map(({ text, label, view, target, distro, provider, action }) => el("div", { className: "alert-row" }, node("span", text),
      // Đang ở đúng màn sửa thì nút tải lại màn đó (danh sách có thể đã cũ).
      el("button", {
        type: "button",
        textContent: view === current && !target ? "Tải lại" : label,
        onclick: () => openView(view, {
          target,
          ...(distro ? { distro } : {}),
          ...(provider ? { provider } : {}),
          ...(action ? { action } : {}),
        }),
      }))));
  }

  return {
    start() {
      menuButton.onclick = () => (menu.hidden ? openMenu() : closeMenu({ focus: true }));
      menuButton.onkeydown = (event) => {
        if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
        event.preventDefault();
        openMenu(event.key === "ArrowUp");
      };
      menu.onkeydown = (event) => {
        const list = items();
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeMenu({ focus: true }); return; }
        if (event.key === "Tab") { closeMenu(); return; }
        if (!list.length) return;
        const at = list.indexOf(doc.activeElement);
        const to = { ArrowDown: (at + 1) % list.length, ArrowUp: (at - 1 + list.length) % list.length, Home: 0, End: list.length - 1 }[event.key];
        if (to !== undefined) { event.preventDefault(); lastMenuItem = list[to]; list[to].focus(); }
      };
      menu.addEventListener("mousedown", (event) => {
        const list = items();
        if (list.includes(doc.activeElement)) lastMenuItem = doc.activeElement;
        if (isMenuHeading(event?.target) || event?.target === menu) event.preventDefault?.();
      });
      menu.addEventListener("click", (event) => {
        if (isMenuHeading(event?.target) || event?.target === menu) {
          const list = items();
          if (!list.includes(doc.activeElement)) {
            (list.includes(lastMenuItem) ? lastMenuItem : list[0])?.focus();
          }
          return;
        }
        closeMenu();
      });
      doc.addEventListener("click", (event) => { if (!menu.contains(event.target) && !menuButton.contains(event.target)) closeMenu(); });
      doc.addEventListener("keydown", (event) => {
        if (event.key !== "Escape" || doc.querySelector("dialog[open]")) return;
        if (!menu.hidden) { event.preventDefault?.(); closeMenu({ focus: true }); return; }
        // C118-08: khi Việc đang mở trong ngăn kéo phải và focus ở ô nhập bên trong, để ô nhập tự xử lý Escape.
        const workTab = $("#tab-work");
        const workSelected = workTab
          ? workTab.getAttribute?.("aria-selected") === "true"
          : Boolean($("#work-pane") && !$("#work-pane").hidden);
        if (opened === "flow" && workSelected) {
          const flow = drawers.flow.pane;
          const activeEl = doc.activeElement ?? null;
          const targetEl = event.target ?? null;
          const insideFlow = Boolean(flow && (
            (activeEl && flow.contains?.(activeEl))
            || (targetEl && flow.contains?.(targetEl))
          ));
          if (insideFlow && (isEditableNode(targetEl) || isEditableNode(activeEl))) return;
        }
        if (opened) closeDrawer({ focus: true });
      });
      for (const [name, { toggle, pane, query }] of Object.entries(drawers)) {
        toggle.onclick = () => openDrawer(name);
        pane.querySelector(".drawer-close").onclick = () => closeDrawer({ focus: true });
        const mql = media(query);
        if (name === "flow") flowNarrow = Boolean(mql?.matches);
        // Kéo cửa sổ rộng ra thì ngăn kéo trở lại thành khung, không để màn giữa bị khóa.
        mql.addEventListener("change", (event) => {
          if (name === "flow") flowNarrow = Boolean(event?.matches);
          if (!event.matches && opened === name) closeDrawer();
          if (name === "flow") syncFlowVisible();
        });
      }
      syncFlowVisible();
      // Hai nút này mở hộp thoại, không chuyển màn.
      for (const id of ["#dash-new-wo", "#dash-add-project"]) $(id)?.addEventListener?.("click", () => closeDrawer());
      // V1.19: trang Cài đặt hợp nhất — điều hướng phím lên/xuống trong nav, Escape không làm gì lạ, select cho < 900px.
      const nav = settingsNav();
      if (nav) {
        nav.onkeydown = (event) => {
          if (event.key === "Escape") return;
          const list = settingsNavItems();
          if (!list.length) return;
          const at = list.indexOf(doc.activeElement);
          const to = {
            ArrowDown: at < 0 ? 0 : (at + 1) % list.length,
            ArrowUp: at < 0 ? list.length - 1 : (at - 1 + list.length) % list.length,
            Home: 0,
            End: list.length - 1,
          }[event.key];
          if (to !== undefined) {
            event.preventDefault?.();
            list[to].focus?.();
          }
        };
        for (const item of settingsNavItems()) {
          item.onclick = (event) => {
            if (item.tagName === "A") {
              if (!isPlainLinkClick(event)) return;
              event?.preventDefault?.();
            }
            return openView(item.dataset.view);
          };
        }
      }
      const sel = settingsSelect();
      if (sel) {
        sel.onchange = () => {
          if (isSettingsView(sel.value)) openView(sel.value);
        };
      }
      const readBtn = $("#limits-read");
      if (readBtn) readBtn.onclick = triggerReadLimits;
      syncSettingsMenu();
      renderLimits();
      $("#scrim").onclick = () => closeDrawer({ focus: true });
      $("#search").oninput = renderSearch;
      $("#search").onkeydown = (event) => {
        if (event.key === "Escape" && $("#search").value) { event.stopPropagation(); clearSearch(); }
      };
    },
    // Đánh dấu màn đang mở. focus: người dùng vừa chuyển màn bằng phím hoặc chuột.
    setView(view, { focus = false } = {}) {
      const { title } = VIEWS[view];
      const inSettings = isSettingsView(view);
      closeMenu();
      closeDrawer();
      const shellBox = settingsShell();
      if (shellBox) shellBox.hidden = !inSettings;
      if (inSettings) saveLastSettingsView(view);
      for (const name of Object.keys(VIEWS)) {
        const section = $("#view-" + name);
        if (section) section.hidden = name !== view;
      }
      for (const button of doc.querySelectorAll("[data-view]")) {
        if (button.dataset.view === view) button.setAttribute("aria-current", "page");
        else button.removeAttribute("aria-current");
      }
      for (const button of settingsNavItems()) {
        if (button.dataset.view === view) button.setAttribute("aria-current", "page");
        else button.removeAttribute("aria-current");
      }
      const sel = settingsSelect();
      if (sel && inSettings) sel.value = view;
      const titleEl = $("#page-title");
      if (titleEl) titleEl.textContent = title;
      const backHome = $("#back-home");
      if (backHome) backHome.hidden = view === "home";
      current = view;
      syncSettingsMenu();
      renderAlerts();
      if (focus) titleEl?.focus();
    },
    lastSettingsView,
    openLastSettings: () => openView(lastSettingsView()),
    setWork(next) {
      work = next;
      renderFlow();
      if ($("#search").value.trim() && !$("#search-results").contains(doc.activeElement)) renderSearch();
    },
    // next = null: lần hỏi này lỗi, giữ các dòng cũ và ghi rõ là có thể đã cũ.
    setAlerts(next) {
      alertsStale = next === null;
      if (next) alerts = next;
      renderAlerts();
    },
    // next = null: hỏi lỗi. undefined: chưa có máy công ty nào để hỏi.
    setLimits(next) { limits = next; renderLimits(); },
    readLimits: triggerReadLimits,
    openDrawer,
    closeDrawer,
  };
}

// D6-05: đang lưu loại việc của một WO thì mọi nút Chạy của WO đó, ở bất kỳ màn nào, đợi lưu xong; lưu hỏng thì không chạy.
export function kindFirst(api) {
  const saving = new Map();
  return async (method, path, body, opts) => {
    const [, wo, act] = /^(\/api\/wo\/[^/]+)\/(kind|run)$/.exec(method === "POST" ? path : "") ?? [];
    if (act === "run") await saving.get(wo);
    const sent = opts !== undefined ? api(method, path, body, opts) : api(method, path, body);
    if (act !== "kind") return sent;
    saving.set(wo, sent);
    try { return await sent; } finally { if (saving.get(wo) === sent) saving.delete(wo); }
  };
}

// V1.7.1: máy chủ thấy chữ "mật khẩu", "PIN", "OTP" trong thứ Owner sắp gửi hay lưu thì hỏi lại. Đồng ý thì gửi lại đúng nội dung đó.
const SECRET_ASK = `Nội dung này có nhắc tới mật khẩu, PIN hoặc OTP.

Nếu trong đó có mật khẩu hay mã thật: bấm Hủy rồi xóa đi. AI và lịch sử trò chuyện không được giữ mật khẩu.
Nếu chỉ nói về chức năng, không có mã thật: bấm OK để tiếp tục.`;
export const withSecretAsk = (api, ask) => async (method, url, body, opts) => {
  try { return await (opts !== undefined ? api(method, url, body, opts) : api(method, url, body)); } catch (error) {
    if (String(error?.message ?? "").trim() !== "SECRET_ASK") throw error;
  }
  if (!ask(SECRET_ASK)) throw new Error("Bạn chọn xem lại nên AO chưa nhận. Chữ bạn gõ vẫn còn nguyên.");
  const confirmed = { ...body, confirmed: true };
  return opts !== undefined ? api(method, url, confirmed, opts) : api(method, url, confirmed);
};

// Mục 2: thông báo trình duyệt trên 127.0.0.1 khi WO chuyển sang trạng thái chờ Owner.
export const NOTIFY_STORAGE_KEY = "ao-owner-notify-v1";
export const NOTIFY_BLOCKED_GUIDE = "Trình duyệt đang chặn thông báo cho trang này. Bấm biểu tượng ổ khóa (hoặc thông tin trang) "
  + "ở thanh địa chỉ → Quyền → Thông báo → chọn Cho phép, rồi bật lại công tắc này.";
export const NOTIFY_OPEN_TAB_NOTE = "Lưu ý: phải để tab AO mở trong trình duyệt thì thông báo mới hiện; đóng tab thì trình duyệt không gửi thông báo.";
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
export function sanitizeNotifyTitle(title) {
  const clean = String(title ?? "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(EMAIL_RE, "[đã che]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  return clean || "Việc cần bạn xem";
}
export function ownerWaitInfo(wo) {
  if (!wo || typeof wo !== "object") return null;
  if (wo.status === "pl_question" || wo.pl_question) {
    return { key: "pl_question", statusText: "Trưởng dự án có câu hỏi chờ bạn" };
  }
  if (wo.status === "ready") return { key: "ready", statusText: "Sẵn sàng để Merge" };
  if (wo.status === "ready_unreviewed") return { key: "ready_unreviewed", statusText: "Sẵn sàng để Merge (chưa rà)" };
  if (wo.status === "ready_backlog") return { key: "ready_backlog", statusText: "Sẵn sàng để Merge (còn lỗi để sau)" };
  if (wo.status === "needs_owner") {
    return wo.reason === "pl_continue_recommended"
      ? { key: "needs_owner:pl", statusText: "Trưởng dự án cần bạn quyết định" }
      : { key: "needs_owner", statusText: "Chờ bạn quyết định" };
  }
  if (wo.status === "blocked") {
    return { key: wo.needs_stage_recover ? "blocked:recover" : "blocked", statusText: "Bị chặn, cần bạn xem" };
  }
  if (wo.status === "wait") return { key: "wait", statusText: "Đã tạm dừng, chờ bạn quyết định" };
  if (wo.status === "reverted") return { key: "reverted", statusText: "Đã hoàn tác, cần bạn xem" };
  if (wo.status === "stopped") return { key: "stopped", statusText: "Đã dừng, cần bạn xem" };
  if (wo.status === "empty") return { key: "empty", statusText: "Không có thay đổi, cần bạn xem" };
  return null;
}
export function notifyTransitionKey(wo, info = ownerWaitInfo(wo)) {
  if (!wo || typeof wo !== "object" || !info) return null;
  const seq = Number.isSafeInteger(wo.owner_wait_seq) && wo.owner_wait_seq > 0 ? wo.owner_wait_seq : 0;
  const parts = [
    wo.wo_id, info.key, (wo.runs ?? []).length,
    wo.audited_head || wo.reviewed_head || "", wo.reason || "", wo.pl_question?.id || "",
  ];
  if (seq) parts.push(seq);
  return parts.join("|");
}

export function createOwnerNotifier({
  Notification: Notif = globalThis.Notification,
  storage = null,
  loadEnabled = null,
  saveEnabled = null,
  claim = null,
  openWo = () => {},
  win = globalThis,
} = {}) {
  const MAX_SEEN = 500;
  let pageSeeded = false;
  let lastWos = [];
  let memEnabled = false;
  const memNotified = new Set();
  const pageStates = new Map();
  const inFlight = new Set();
  const supported = () => typeof Notif === "function";
  const permission = () => (supported() ? Notif.permission : "unsupported");
  const loadState = () => {
    try {
      const raw = storage?.getItem?.(NOTIFY_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && typeof parsed === "object") {
        const list = Array.isArray(parsed.notified) ? parsed.notified.filter((x) => typeof x === "string") : [];
        return { enabled: parsed.enabled === true, notified: [...new Set([...memNotified, ...list])] };
      }
    } catch { /* dùng bộ nhớ trong phiên */ }
    return { enabled: memEnabled, notified: [...memNotified] };
  };
  const saveState = (state) => {
    memEnabled = Boolean(state.enabled);
    const trimmed = [...new Set(state.notified)].slice(-MAX_SEEN);
    memNotified.clear();
    for (const k of trimmed) memNotified.add(k);
    try {
      storage?.setItem?.(NOTIFY_STORAGE_KEY, JSON.stringify({ enabled: memEnabled, notified: trimmed }));
    } catch { /* bỏ qua nếu trình duyệt khóa bộ nhớ phiên */ }
  };
  const markAllSeen = (wos, state = loadState()) => {
    const seen = new Set(state.notified);
    let changed = false;
    for (const wo of wos) {
      const info = ownerWaitInfo(wo);
      const eventKey = info ? notifyTransitionKey(wo, info) : null;
      pageStates.set(wo.wo_id, eventKey);
      if (eventKey && !seen.has(eventKey)) { seen.add(eventKey); changed = true; }
    }
    if (changed) saveState({ ...state, notified: [...seen] });
  };
  const isEnabled = () => Boolean(loadState().enabled && permission() === "granted");
  return {
    supported,
    permission,
    isEnabled,
    blockedGuide: NOTIFY_BLOCKED_GUIDE,
    openTabNote: NOTIFY_OPEN_TAB_NOTE,
    async sync() {
      if (typeof loadEnabled !== "function") return isEnabled();
      try {
        const res = await loadEnabled();
        const want = res?.enabled === true;
        saveState({ ...loadState(), enabled: want });
      } catch { /* giữ nguyên trạng thái hiện tại */ }
      return isEnabled();
    },
    async setEnabled(next) {
      const cur = loadState();
      if (!next) {
        saveState({ ...cur, enabled: false });
        if (typeof saveEnabled === "function") await saveEnabled(false).catch(() => {});
        return { enabled: false, permission: permission(), message: "" };
      }
      if (!supported()) {
        saveState({ ...cur, enabled: false });
        return { enabled: false, permission: "unsupported", message: "Trình duyệt này không hỗ trợ thông báo." };
      }
      if (Notif.permission === "denied") {
        saveState({ ...cur, enabled: false });
        return { enabled: false, permission: "denied", message: NOTIFY_BLOCKED_GUIDE };
      }
      const perm = Notif.permission === "granted" ? "granted" : await Notif.requestPermission();
      if (perm !== "granted") {
        saveState({ ...cur, enabled: false });
        return {
          enabled: false, permission: perm,
          message: perm === "denied" ? NOTIFY_BLOCKED_GUIDE : "Bạn chưa cho phép trình duyệt hiện thông báo.",
        };
      }
      const updated = { ...loadState(), enabled: true };
      const seen = new Set(updated.notified);
      for (const wo of lastWos) {
        const info = ownerWaitInfo(wo);
        const eventKey = info ? notifyTransitionKey(wo, info) : null;
        pageStates.set(wo.wo_id, eventKey);
        if (eventKey) seen.add(eventKey);
      }
      saveState({ enabled: true, notified: [...seen] });
      if (typeof saveEnabled === "function") await saveEnabled(true).catch(() => {});
      return { enabled: true, permission: "granted", message: "Đã bật thông báo trên trình duyệt này." };
    },
    async onWork(wos) {
      const list = Array.isArray(wos) ? wos : [];
      lastWos = list;
      if (!pageSeeded || !isEnabled()) {
        markAllSeen(list);
        pageSeeded = true;
        return [];
      }
      const fired = [];
      for (const wo of list) {
        const info = ownerWaitInfo(wo);
        const eventKey = info ? notifyTransitionKey(wo, info) : null;
        const prev = pageStates.get(wo.wo_id) ?? null;
        pageStates.set(wo.wo_id, eventKey);
        if (!eventKey || prev === eventKey || inFlight.has(eventKey)) continue;
        const state = loadState();
        if (!state.enabled || state.notified.includes(eventKey)) continue;
        inFlight.add(eventKey);
        saveState({ ...state, notified: [...state.notified, eventKey] });
        try {
          if (typeof claim === "function") {
            const res = await claim(eventKey).catch(() => ({ claimed: true }));
            if (res && res.claimed === false) continue;
          }
          if (!isEnabled()) continue;
          const title = sanitizeNotifyTitle(wo.title);
          const notif = new Notif(title, { body: info.statusText, tag: "ao-wait-" + eventKey });
          notif.onclick = () => {
            try { win?.focus?.(); } catch { /* bỏ qua */ }
            try { notif.close?.(); } catch { /* bỏ qua */ }
            openWo(wo);
          };
          fired.push({ wo_id: wo.wo_id, title, body: info.statusText, notification: notif });
        } finally {
          inFlight.delete(eventKey);
        }
      }
      return fired;
    },
  };
}

// V1.20: thông báo trong app (#toasts) — lớp riêng trong app, giữ nguyên createOwnerNotifier.
export const TOAST_STORAGE_KEY = "ao-toast-seen-v1";
export const TOAST_DURATION_MS = 6000;
export const MAX_TOASTS = 3;

export function woToastInfo(wo) {
  if (!wo || typeof wo !== "object") return null;
  if (wo.status === "ready") return { key: "ready", label: "Chờ merge", kind: "warn" };
  if (wo.status === "ready_unreviewed") return { key: "ready_unreviewed", label: "Chờ merge (chưa rà)", kind: "warn" };
  if (wo.status === "ready_backlog") return { key: "ready_backlog", label: "Chờ merge (có việc để sau)", kind: "warn" };
  if (wo.status === "merged") return { key: "merged", label: "Đã merge", kind: "ok" };
  if (wo.status === "stopped") return { key: "stopped", label: "Đã dừng", kind: "warn" };
  if (wo.status === "wait") return { key: "wait", label: "Đã dừng (tạm dừng)", kind: "warn" };
  if (wo.status === "blocked") {
    return { key: wo.needs_stage_recover ? "blocked:recover" : "blocked", label: "Lỗi (bị chặn)", kind: "error" };
  }
  if (wo.status === "needs_owner") {
    return wo.reason === "pl_continue_recommended"
      ? { key: "needs_owner:pl", label: "Lỗi · Trưởng dự án cần bạn quyết định", kind: "error" }
      : { key: "needs_owner", label: "Lỗi · cần bạn xem", kind: "error" };
  }
  if (wo.status === "reverted") return { key: "reverted", label: "Lỗi (đã hoàn tác)", kind: "error" };
  if (wo.status === "empty") return { key: "empty", label: "Lỗi (không có thay đổi)", kind: "error" };
  if (wo.status === "error" || wo.status === "failed") return { key: wo.status, label: "Lỗi", kind: "error" };
  return null;
}

export function createToasts({
  $,
  el,
  doc = globalThis.document ?? null,
  storage = null,
  wait = globalThis.setTimeout,
  cancelWait = globalThis.clearTimeout,
  durationMs = TOAST_DURATION_MS,
  max = MAX_TOASTS,
} = {}) {
  const MAX_SEEN = 500;
  const MAX_PENDING = 50;
  const cap = Number.isInteger(max) && max > 0 ? max : MAX_TOASTS;
  const timeoutMs = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : TOAST_DURATION_MS;
  let stopped = false;
  let nextId = 1;
  let pageSeeded = false;
  const active = []; // { id, kind, text, node, timer }
  const pending = []; // { id, kind, text, node, timer }
  const memSeen = new Set();
  const pageStates = new Map(); // wo_id -> { eventKey, baseKey }
  const suppressed = new Map(); // wo_id -> Set<statusKey>
  const toastBaseKey = (wo, info) => (info ? notifyTransitionKey({ ...wo, owner_wait_seq: 0 }, info) : null);

  const container = () => $?.("#toasts") ?? null;
  const hasOpenDialog = () => Boolean(doc?.querySelector?.("dialog[open]"));

  const loadSeen = () => {
    try {
      const raw = storage?.getItem?.(TOAST_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      if (Array.isArray(parsed)) {
        return [...new Set([...memSeen, ...parsed.filter((x) => typeof x === "string")])];
      }
    } catch { /* dùng bộ nhớ trong phiên */ }
    return [...memSeen];
  };

  const saveSeen = (list) => {
    const trimmed = [...new Set(list)].slice(-MAX_SEEN);
    memSeen.clear();
    for (const k of trimmed) memSeen.add(k);
    try {
      storage?.setItem?.(TOAST_STORAGE_KEY, JSON.stringify(trimmed));
    } catch { /* bỏ qua nếu trình duyệt khóa bộ nhớ phiên */ }
  };

  const detachNode = (entry) => {
    if (typeof entry.node?.remove === "function") {
      entry.node.remove();
      return;
    }
    const box = container();
    if (box) box.replaceChildren(...active.map((x) => x.node));
  };

  const enqueuePending = (entry) => {
    if (pending.length >= MAX_PENDING) {
      const dropIdx = pending.findIndex((x) => x.kind !== "error");
      // C120-13: hàng đợi đã đầy lỗi thì bỏ toast thường mới, không làm mất lỗi cũ nhất.
      if (dropIdx === -1 && entry.kind !== "error") return false;
      pending.splice(dropIdx >= 0 ? dropIdx : 0, 1);
    }
    pending.push(entry);
    return true;
  };

  function mountEntry(entry) {
    const box = container();
    if (!box) return false;
    entry.timer = entry.kind === "error" ? null : wait(() => dismiss(entry.id), timeoutMs);
    active.push(entry);
    box.append(entry.node);
    return true;
  }

  function drain() {
    if (stopped || hasOpenDialog() || !container()) return;
    while (active.length < cap && pending.length > 0) {
      mountEntry(pending.shift());
    }
  }

  function dismiss(id, { refill = true } = {}) {
    const idx = active.findIndex((x) => x.id === id);
    if (idx !== -1) {
      const [entry] = active.splice(idx, 1);
      if (entry.timer !== null) cancelWait(entry.timer);
      detachNode(entry);
      if (refill) drain();
      return true;
    }
    const pIdx = pending.findIndex((x) => x.id === id);
    if (pIdx !== -1) {
      pending.splice(pIdx, 1);
      return true;
    }
    return false;
  }

  function show({ text, kind = "info" } = {}) {
    if (stopped) return null;
    const msg = String(text ?? "").trim();
    if (!msg) return null;
    const box = container();
    if (!box) return null;
    const tone = ["ok", "warn", "error", "info"].includes(kind) ? kind : "info";
    const id = nextId++;
    const closeBtn = el("button", {
      type: "button",
      className: "toast-close",
      textContent: "✕",
      onclick: () => dismiss(id),
    });
    closeBtn.setAttribute?.("aria-label", "Đóng thông báo");
    const msgNode = el("span", { className: "toast-text", textContent: msg });
    const node = el("div", { className: `toast toast-${tone}` }, msgNode, closeBtn);
    if (node.dataset) {
      node.dataset.toastId = String(id);
      node.dataset.toastKind = tone;
    }
    node.setAttribute?.("role", tone === "error" ? "alert" : "status");
    const entry = { id, kind: tone, text: msg, node, timer: null };
    const handle = () => ({ id, kind: tone, text: msg, node, dismiss: () => dismiss(id) });

    // C120-07: khi đang có dialog modal mở, hoãn hiển thị và chỉ đếm 6s sau khi dialog đóng.
    if (hasOpenDialog()) {
      return enqueuePending(entry) ? handle() : null;
    }
    if (pending.length > 0) drain();
    if (pending.length > 0) {
      return enqueuePending(entry) ? handle() : null;
    }
    // C120-08: nếu cả 3 chỗ đều đang giữ lỗi thì xếp vào hàng đợi, không đuổi lỗi cũ.
    if (active.length >= cap) {
      const evictIdx = active.findIndex((x) => x.kind !== "error");
      if (evictIdx === -1) {
        return enqueuePending(entry) ? handle() : null;
      }
      dismiss(active[evictIdx].id, { refill: false });
    }
    mountEntry(entry);
    return handle();
  }

  function clear() {
    for (const entry of active) {
      if (entry.timer !== null) cancelWait(entry.timer);
    }
    active.length = 0;
    pending.length = 0;
    suppressed.clear();
    container()?.replaceChildren?.();
  }

  const onDialogClose = () => drain();
  doc?.addEventListener?.("close", onDialogClose, true);

  return {
    show,
    ok: (text) => show({ text, kind: "ok" }),
    info: (text) => show({ text, kind: "info" }),
    warn: (text) => show({ text, kind: "warn" }),
    error: (text) => show({ text, kind: "error" }),
    dismiss,
    flush: drain,
    list: () => active.map(({ id, kind, text, node }) => ({ id, kind, text, node })),
    queued: () => pending.map(({ id, kind, text, node }) => ({ id, kind, text, node })),
    suppressWoStatus(woId, statusKey) {
      if (!woId || !statusKey) return;
      const set = suppressed.get(woId) ?? new Set();
      set.add(statusKey);
      suppressed.set(woId, set);
    },
    onWork(wos) {
      if (stopped) return [];
      const list = Array.isArray(wos) ? wos : [];
      if (!pageSeeded) {
        const seen = new Set(loadSeen());
        let changed = false;
        for (const wo of list) {
          const info = woToastInfo(wo);
          const eventKey = info ? notifyTransitionKey(wo, info) : null;
          const baseKey = toastBaseKey(wo, info);
          pageStates.set(wo.wo_id, { eventKey, baseKey });
          if (eventKey && !seen.has(eventKey)) { seen.add(eventKey); changed = true; }
        }
        if (changed) saveSeen([...seen]);
        pageSeeded = true;
        return [];
      }
      const seen = new Set(loadSeen());
      let changed = false;
      const fired = [];
      for (const wo of list) {
        const info = woToastInfo(wo);
        const eventKey = info ? notifyTransitionKey(wo, info) : null;
        const baseKey = toastBaseKey(wo, info);
        const prev = pageStates.get(wo.wo_id) ?? null;
        pageStates.set(wo.wo_id, { eventKey, baseKey });
        if (!eventKey) continue;
        // C120-09 / C120-12: chỉ bỏ qua lần lặp khi khóa sự kiện giữ nguyên hoặc chỉ đổi owner_wait_seq (như thu hồi gặp lại cùng xung đột).
        if (prev && prev.baseKey === baseKey) {
          if (!seen.has(eventKey)) { seen.add(eventKey); changed = true; }
          continue;
        }
        if (prev?.eventKey === eventKey || seen.has(eventKey)) continue;
        seen.add(eventKey);
        changed = true;
        const sup = suppressed.get(wo.wo_id);
        if (sup?.has(info.key)) {
          sup.delete(info.key);
          if (!sup.size) suppressed.delete(wo.wo_id);
          continue;
        }
        const text = `${wo.title || wo.wo_id}: ${info.label}`;
        const toast = show({ text, kind: info.kind });
        fired.push({ wo_id: wo.wo_id, key: eventKey, kind: info.kind, text, toast });
      }
      if (changed) saveSeen([...seen]);
      return fired;
    },
    clear,
    stop() {
      stopped = true;
      doc?.removeEventListener?.("close", onDialogClose, true);
      clear();
    },
  };
}
