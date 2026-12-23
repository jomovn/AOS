// V1.19: áp giao diện tối/sáng lên <html data-theme> trước khi vẽ lần đầu, tránh nháy màu.
(() => {
  try {
    const saved = localStorage.getItem("ao-theme-v1");
    const mode = saved === "light" || saved === "dark" || saved === "system" ? saved : "dark";
    const light = mode === "light"
      || (mode === "system" && typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: light)").matches);
    const theme = light ? "light" : "dark";
    if (document.documentElement) {
      document.documentElement.dataset.theme = theme;
      document.documentElement.setAttribute("data-theme", theme);
    }
  } catch {
    // Giữ giao diện tối mặc định nếu không đọc được bộ nhớ cục bộ.
  }
})();
