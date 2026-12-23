// A29-1. Hai khung cài đặt luật: chung cho AO (màn Cài đặt chung) và riêng từng dự án (màn Luật của dự án).
const VENDOR_VI = Object.freeze({ anthropic: "Claude", openai: "ChatGPT (Codex)", google: "Gemini" });
// Vai của máy chủ MCP: máy chủ lưu mã vai, màn hình hiện chữ thường.
const lineVi = (line) => line.replace(/ (coder|auditor|coder\+auditor)$/, (_, r) => " " + r.replace("coder", "viết").replace("auditor", "rà"));
const lines = (text) => String(text ?? "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);

export function createPolicyPanels({ el, api, run, toasts = null, errorText = (e) => e.message, ask = (text) => globalThis.prompt(text), onSaved = () => {} }) {
  const p = (text, className = "note") => el("p", { textContent: text, className });
  const status = () => { const node = p(""); node.setAttribute("role", "status"); node.hidden = true; return node; };
  const say = (node, text, bad = false) => { node.textContent = text; node.className = bad ? "warn" : "note"; node.hidden = !text; };

  // Lưu một khung: khóa nút khi đang gửi, giữ nguyên chữ người dùng gõ nếu lỗi.
  // Tab khác vừa đổi cài đặt: không ghi đè, chỉ lấy bản mới khi người dùng bấm.
  const staleButton = (load, done) => {
    const button = el("button", { type: "button", textContent: "Lấy bản mới", hidden: true });
    button.onclick = () => run(async () => { done(await load()); button.hidden = true; });
    return button;
  };

  const saver = (label, controls, message, send, done, stale) => {
    const button = el("button", { type: "button", textContent: label });
    button.onclick = () => run(async () => {
      if (button.disabled) return;
      for (const c of [button, ...controls]) c.disabled = true;
      say(message, "");
      try {
        done(await send());
        onSaved();
        toasts?.ok?.("Đã lưu cài đặt luật.");
        stale.hidden = true;
      } catch (error) {
        stale.hidden = !/Lấy bản mới/.test(error?.message ?? "");
        say(message, "Chưa lưu được: " + errorText(error), true);
        toasts?.error?.(message.textContent);
      } finally {
        for (const c of [button, ...controls]) c.disabled = false;
      }
    });
    return button;
  };

  function appPanel(view) {
    const names = el("textarea", { rows: 4, value: view.private_names.join("\n") });
    const drives = el("input", { type: "text", value: view.private_drives.join(", ") });
    const rules = el("textarea", { rows: 8, value: (view.base_rules ?? view.default_base_rules).join("\n") });
    const privMsg = status(), ruleMsg = status(), billMsg = status();
    const dayBox = (value) => el("input", { type: "number", min: 0, max: 365, step: 1, value: String(value) });
    const subDays = dayBox(view.billing?.sub_days ?? 30), apiDays = dayBox(view.billing?.api_days ?? 7);
    let rev = view.rev;
    const paint = (next) => {
      names.value = next.private_names.join("\n");
      drives.value = next.private_drives.join(", ");
    };
    const paintBilling = ({ billing }) => { subDays.value = String(billing.sub_days); apiDays.value = String(billing.api_days); };
    const paintRules = (next) => { rules.value = (next.base_rules ?? next.default_base_rules).join("\n"); };
    const stale = staleButton(() => api("GET", "/api/policy/app"), (next) => {
      rev = next.rev; paint(next); paintRules(next); paintBilling(next); say(privMsg, "Đã lấy bản mới."); say(ruleMsg, "");
    });
    const savePriv = saver("Lưu thư mục riêng tư", [names, drives], privMsg, () => api("PUT", "/api/policy/app", {
      private_names: lines(names.value),
      private_drives: drives.value.split(/[\s,:]+/).filter(Boolean).map((d) => d.toUpperCase()),
      rev,
    }), (next) => { rev = next.rev; paint(next); say(privMsg, "Đã lưu."); }, stale);
    const days = (box) => (box.value.trim() === "" ? null : Number(box.value));
    const saveBilling = saver("Lưu số ngày", [subDays, apiDays], billMsg,
      () => api("PUT", "/api/policy/app", { billing: { sub_days: days(subDays), api_days: days(apiDays) }, rev }),
      (next) => { rev = next.rev; paintBilling(next); say(billMsg, "Đã lưu."); }, stale);
    const saveRules = saver("Lưu luật chung", [rules], ruleMsg,
      () => api("PUT", "/api/policy/app", { base_rules: lines(rules.value), rev }),
      (next) => { rev = next.rev; paintRules(next); say(ruleMsg, "Đã lưu. Áp dụng từ lượt chạy sau."); }, stale);
    const resetRules = saver("Về mặc định", [rules], ruleMsg, () => api("PUT", "/api/policy/app", { base_rules: null, rev }),
      (next) => { rev = next.rev; paintRules(next); say(ruleMsg, "Đã về mặc định."); }, stale);
    return el("section", { className: "notify-settings policy-app" },
      el("h3", { textContent: "Thư mục riêng tư" }),
      ...(view.status === "invalid" ? [p("Không đọc được tệp cài đặt luật. AO đang dùng mức an toàn cũ và chưa lưu được thay đổi.", "warn")] : []),
      p("AO che mọi đường dẫn có tên thư mục hoặc nằm trên ổ đĩa này trước khi gửi cho AI. Khóa API, mật khẩu và tệp .env luôn được che, không cần khai."),
      el("label", { className: "policy-field" }, "Tên thư mục (mỗi dòng một tên)", names),
      el("label", { className: "policy-field" }, "Ổ đĩa (ví dụ: H, E)", drives),
      el("div", { className: "toolbar" }, savePriv), privMsg,
      el("h3", { textContent: "Nhắc xác nhận không trả thêm" }),
      p("Sau số ngày này AO bắt xác nhận lại là tài khoản không tự trừ thêm tiền. Đặt 0 thì AO chỉ nhắc, không chặn; tài khoản có gắn thẻ có thể mất tiền thật."),
      el("label", { className: "policy-field" }, "Gói thuê bao (ngày)", subDays),
      el("label", { className: "policy-field" }, "Khóa API (ngày)", apiDays),
      el("div", { className: "toolbar" }, saveBilling), billMsg,
      el("h3", { textContent: "Luật chung cho mọi dự án" }),
      p("Gửi kèm mọi đề bài cho AI, mỗi dòng một luật. Để trống nếu không muốn dùng."),
      el("label", { className: "policy-field" }, "Luật chung", rules),
      el("div", { className: "toolbar" }, saveRules, resetRules), ruleMsg, stale);
  }

  function projectPanel(view, { distro, project }) {
    const message = status(), conflicts = el("div", {}), past = el("div", {});
    let rev = view.rev, saved = view.values, apiMissed = false;
    const inputs = new Map();
    const paintConflicts = (list) => conflicts.replaceChildren(...list.map((c) => p(c.message, "warn")));
    const paintPast = (list = []) => past.replaceChildren(...(list.length ? [el("details", {}, el("summary", { textContent: "Lịch sử thay đổi" }),
      el("ul", {}, ...list.map((h) => el("li", { textContent: historyLine(h, view.settings) }))))] : []));
    const row = (s, ...kids) => [s.group ?? "Luật khác", el("div", { className: "policy-row" }, ...kids)];
    const rows = view.settings.map((s) => {
      if (s.type === "choice") {
        const pick = el("select", { name: s.key }, ...s.options.map(([value, textContent]) => el("option", { value, textContent })));
        pick.value = view.values[s.key];
        inputs.set(s.key, { nodes: [pick], get: () => pick.value, set: (v) => { pick.value = v; } });
        return row(s, el("label", { className: "policy-field" }, s.label, pick), p(s.note));
      }
      if (s.type === "bool") {
        const box = el("input", { type: "checkbox", name: s.key, checked: view.values[s.key] });
        inputs.set(s.key, { nodes: [box], get: () => box.checked, set: (v) => { box.checked = v; } });
        return row(s, el("label", {}, box, " " + s.label), p(s.note));
      }
      if (s.type === "number") {
        const box = el("input", { type: "number", name: s.key, min: s.min, max: s.max, step: 1, value: String(view.values[s.key]) });
        inputs.set(s.key, { nodes: [box], get: () => (box.value.trim() === "" ? null : Number(box.value)), set: (v) => { box.value = String(v); } });
        return row(s, el("label", { className: "policy-field" }, `${s.label} (${s.unit}, ${s.min}–${s.max})`, box), ...(s.note ? [p(s.note)] : []));
      }
      if (s.type === "lines") {
        const box = el("textarea", { name: s.key, rows: 3, placeholder: s.hint ?? "", value: view.values[s.key].map(lineVi).join("\n") });
        inputs.set(s.key, { nodes: [box], get: () => lines(box.value), set: (v) => { box.value = v.map(lineVi).join("\n"); } });
        return row(s, el("label", { className: "policy-field" }, s.label, box), p(s.note));
      }
      const boxes = view.vendors.filter((v) => !s.only || s.only.includes(v)).map((v) => [v, el("input", { type: "checkbox", name: s.key, value: v, checked: view.values[s.key].includes(v) })]);
      inputs.set(s.key, {
        nodes: boxes.map(([, b]) => b),
        get: () => boxes.filter(([, b]) => b.checked).map(([v]) => v),
        set: (value) => { for (const [v, b] of boxes) b.checked = value.includes(v); },
      });
      const group = el("div", { className: "checks" }, ...boxes.map(([v, b]) => el("label", {}, b, " " + VENDOR_VI[v])));
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", s.label);
      return row(s, el("strong", { textContent: s.label }), group, p(s.note));
    });
    const sections = [...new Set(rows.map(([group]) => group))].map((name, i) => {
      const box = el("details", { className: "policy-group" }, el("summary", { textContent: name }), ...rows.filter(([group]) => group === name).map(([, node]) => node));
      box.open = i === 0;
      return box;
    });
    const paint = (next) => {
      rev = next.rev;
      saved = next.values;
      for (const [k, i] of inputs) i.set(next.values[k]);
      paintConflicts(next.conflicts);
      paintPast(next.history);
      paintMode();
    };
    paintConflicts(view.conflicts);
    paintPast(view.history);
    // Chế độ có sẵn chỉ điền vào các ô bên dưới; chưa bấm Lưu thì chưa đổi gì.
    const presets = view.presets ?? [], modeNote = p("");
    const mode = el("select", { name: "preset" }, ...[...presets.map((x) => [x.id, x.label]), ["", "Tùy chỉnh"]].map(([value, textContent]) => el("option", { value, textContent })));
    const current = () => presets.find((x) => Object.entries(x.values).every(([k, v]) => inputs.get(k)?.get() === v));
    const paintMode = () => { const now = current(); mode.value = now?.id ?? ""; modeNote.textContent = now?.note ?? "Bạn đang chọn riêng từng mục."; };
    mode.onchange = () => {
      for (const [k, v] of Object.entries(presets.find((x) => x.id === mode.value)?.values ?? {})) inputs.get(k)?.set(v);
      paintMode();
    };
    for (const i of inputs.values()) for (const node of i.nodes) node.addEventListener?.("change", paintMode);
    paintMode();
    const stale = staleButton(() => api("GET", "/api/policy/project?" + new URLSearchParams({ distro, project })),
      (next) => { paint(next); say(message, "Đã lấy bản mới."); });
    // Dự án chưa chọn hãng API nào thì mở cả hai hãng: thiếu quyền rà là hết hạn mức gói thì đứng luôn. Đã chọn rồi thì giữ nguyên.
    const apiPlan = async (level) => {
      const q = "?" + new URLSearchParams({ distro, project }), both = { openai: true, anthropic: true };
      const read = await api("GET", "/api/dash/project-api" + q);
      if (read.no_api) return { puts: [], lines: ["Dự án này đang cấm API nên AO vẫn không gọi API. Đổi ở mục API của dự án."] };
      const on = (map) => Object.values(map ?? {}).some(Boolean), puts = [];
      const names = (map) => ["openai", "anthropic"].filter((v) => map?.[v]).map((v) => ({ openai: "OpenAI", anthropic: "Claude" })[v]).join(" và ");
      const lines = [`Được rà bằng API: ${names(on(read.api?.routes) ? read.api.routes : both)}.`], early = [];
      // Chỉ dùng tiền khi gói hết hạn mức, nên khi tự mở thì không ưu tiên API.
      if (!on(read.api?.routes)) { puts.push(["/api/dash/project-api", { routes: both, prefer_api: false }]); }
      else if (read.api.prefer_api !== false) early.push("rà");
      if (level === "write") {
        const now = await api("GET", "/api/dash/project-api-write" + q), write = now.api ?? now.defaults;
        if (now.a28 && !on(write.writers)) { puts.push(["/api/dash/project-api-write", { writers: both, first: false }]); }
        else if (now.a28 && write.first) early.unshift("viết");
        if (now.a28) lines.unshift(`Được viết bằng API: ${names(on(write.writers) ? write.writers : both)}.`);
      }
      return { puts, lines: [
        "AI được tiêu tiền trong khóa API, trong trần mỗi lượt và mỗi ngày. Hãng API đọc được mã của dự án, trừ tệp cấm.",
        ...lines, "Áp cả cho việc bạn chạy lẻ trong dự án này.",
        early.length ? `Dự án đang đặt dùng API trước gói thuê bao khi ${early.join(" và ")}, nên tiền bị tiêu cả khi gói còn hạn mức.` : "Chỉ dùng tiền khi gói thuê bao hết hạn mức.",
      ] };
    };
    const openApiFor = async (level, agreed) => {
      try {
        // Đọc lại ngay trước khi ghi: tab khác vừa chọn hãng thì giữ lựa chọn đó.
        const still = (await apiPlan(level)).puts.map(([url]) => url);
        for (const [url, body] of agreed) if (still.includes(url)) await api("PUT", url, { distro, project, ...body });
        apiMissed = false;
      } catch (error) {
        apiMissed = true; toasts?.error?.("Đã lưu luật, nhưng chưa bật được hãng API cho dự án: " + errorText(error)); }
    };
    const save = saver("Lưu luật của dự án", [mode, ...[...inputs.values()].flatMap((i) => i.nodes)], message,
      async () => {
        const values = Object.fromEntries([...inputs].map(([k, i]) => [k, i.get()]));
        // Mức rủi ro cao: gõ lại tên dự án một lần, máy chủ kiểm lại.
        const riskText = (s) => {
          const now = values[s.key], was = saved[s.key];
          if (!Array.isArray(now)) return was !== now && s.risky?.[now];
          const old = s.type === "lines" ? was.map(lineVi) : was;
          return now.some((v) => !old.includes(v)) && s.risky?.["*"];
        };
        const risks = view.settings.map(riskText).filter(Boolean);
        // Bật dùng tiền API: mở luôn quyền viết và rà của dự án, nói rõ trong cùng hộp xác nhận.
        const level = { off: 0, review: 1, write: 2 }, openApi = level[values.auto_api] > level[saved.auto_api] || (apiMissed && level[values.auto_api] > 0);
        const plan = openApi ? await apiPlan(values.auto_api) : null;
        if (plan) risks.push(...plan.lines);
        let confirm;
        if (risks.length) {
          confirm = ask(`${risks.join("\n")}\n\nGõ lại tên dự án "${project}" để xác nhận:`)?.trim();
          if (confirm !== project) throw new Error("bạn chưa gõ đúng tên dự án nên cài đặt giữ nguyên.");
        }
        const next = await api("PUT", "/api/policy/project", { distro, project, rev, values, ...(confirm ? { confirm } : {}) });
        if (plan) await openApiFor(values.auto_api, plan.puts);
        return next;
      },
      (next) => { paint(next); say(message, "Đã lưu."); }, stale);
    return el("section", { className: "notify-settings policy-project" },
      p("Bạn quyết định dự án này có luật nào. Đang có việc chạy thì phải chờ xong hoặc bấm Dừng mới đổi được."),
      ...(presets.length ? [el("label", { className: "policy-field" }, "Chế độ", mode), modeNote] : []),
      ...sections, conflicts, el("div", { className: "toolbar" }, save, stale), message, past);
  }

  return { appPanel, projectPanel };
}

const valueText = (value, setting) => (typeof value === "string" ? setting?.options?.find(([v]) => v === value)?.[1] ?? value : Array.isArray(value) ? value.map((v) => VENDOR_VI[v] ?? lineVi(v)).join(", ") || "không có" : typeof value === "number" ? `${value} ${setting?.unit ?? ""}`.trim() : value ? "bật" : "tắt");
export const historyLine = (entry, settings) => new Date(entry.at).toLocaleString("vi-VN") + ": "
  + entry.changes.map((c) => {
    const s = settings.find((x) => x.key === c.key);
    return `${s?.label ?? c.key}: ${valueText(c.from, s)} → ${valueText(c.to, s)}`;
  }).join("; ");
