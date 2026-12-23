// WP-16 (A10, QĐ-09 mức 1): Seat Manager kiểu WSL. Mỗi công ty một distro WSL2 do app tạo bằng `wsl --import`.
// - Không admin; không sửa .wslconfig (cấu hình toàn cục mọi distro, gồm Docker Desktop).
// - Không tự tải ảnh: chỉ import file đã có, khớp SHA-256 ghim trong seatdefs/wsl.json.
// - Chỉ quản lý distro có tiền tố `orch-` VÀ có trong sổ distro của app (distros.json); không đụng distro khác.
// - Không đọc thư mục home của user ghế (nơi CLI giữ credential); kiểm cấu hình chỉ bằng lệnh hệ thống.
//   Ngoại lệ duy nhất (V16-s E3): ~/.gemini/GEMINI.md, chạy dưới quyền ghế, chỉ đưa ra mã băm.
import { AO_RULE_MARK, RULE_GEMINI } from "./answer-rule.mjs";
import { INBOX_DIR, MAX_INBOX_FILES } from "./inbox.mjs";
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, statSync } from "node:fs";
import path from "node:path";
import { BILLING_ENV_VARS } from "./guard.mjs";
import {
  CGROUP_ROOT, CODEX_DISABLE_FEATURES, MANAGED_USER_RE, SHARED_CLI_BIN, TAG_RE,
  WS_MOUNT_ROOT, WS_STAGE_RE, WS_STAGE_ROOT, cgroupCleanup, newTag, normalizeAccount, wrapperArgs,
} from "./pty.mjs";
import { CLI_REQUIRED_FLAGS, parseCliDrift } from "./runner.mjs";
import { claudeManaged, codexRequirements, managedMcp } from "./reach.mjs";
import { HttpError } from "./server.mjs";
import { WORKCFG_NAMES } from "./workcfg.mjs";

export { WORKCFG_NAMES, MANAGED_USER_RE };

export const NAME_RE = /^orch-[a-z0-9][a-z0-9-]{0,30}$/;
export const SEAT_USER = "seat";
export const WO_TEST_USER = "wotest";
export const SHARED_CLI_ROOT = "/opt/ao-cli";
export const SHARED_CLI_BINS = Object.freeze({ anthropic: "claude", openai: "codex", google: "agy" });
const SHARED_CLI_LIST = Object.freeze(["claude", "codex", "agy"]);
const STAGE_SHA_RE = /^[0-9a-f]{40}$/;
const STAGE_REPO_RE = /^\/home\/seat\/work\/[a-z0-9][a-z0-9._-]{0,63}$/;
const STAGE_WORKTREE_RE = /^\/home\/seat\/work\/wo-[a-z0-9][a-z0-9-]{0,40}$/;

// Khóa giữ tới khi lệnh WSL kết thúc. Recovery niêm phong tag trước khi bỏ bản ghi.
const WO_LAUNCH_GATE = String.raw`
dir=/var/lib/orchestra/wo-launch
gate="$dir/$1"
(umask 077; /usr/bin/mkdir -p -m 700 -- "$dir" && : >>"$gate") || exit 125
exec 8<"$gate" || exit 125
/usr/bin/flock -n 8 || exit 125
`;
export const WO_LAUNCH = WO_LAUNCH_GATE + '[ ! -s "$gate" ] || exit 125\n';

export async function sealWoLaunch(run, distro, tag) {
  if (!TAG_RE.test(tag ?? "")) return false;
  const script = WO_LAUNCH_GATE + 'printf "closed\\n" >>"$gate" && echo WO_LAUNCH_SEALED=1';
  try {
    const result = await run(["-d", distro, "-u", "root", "--cd", "/", "-e",
      "/usr/bin/env", "-i", "/bin/sh", "-c", script, "sh", tag], { timeoutMs: 10000 });
    return result.code === 0 && result.out.trim() === "WO_LAUNCH_SEALED=1";
  } catch {
    return false;
  }
}

export async function finishWoLaunch(run, distro, tag, untrack) {
  const sealed = await sealWoLaunch(run, distro, tag);
  const cleanup = await cgroupCleanup(async (...args) => run(...args), distro, tag);
  if (cleanup !== "clean") return cleanup;
  if (!sealed) return "unknown";
  untrack(tag);
  return "clean";
}

export const SET_UP_WO_TEST_USER = `(
  if ! /usr/bin/id -u ${WO_TEST_USER} >/dev/null 2>&1; then
    /usr/sbin/useradd --system --no-create-home --home-dir /nonexistent \\
      --shell /usr/sbin/nologin --user-group ${WO_TEST_USER} || exit 125
  fi
  uid=$(/usr/bin/id -u ${WO_TEST_USER}) && seat_uid=$(/usr/bin/id -u ${SEAT_USER}) || exit 125
  [ "$uid" -ne 0 ] && [ "$uid" -ne "$seat_uid" ] || exit 125
  [ "$(/usr/bin/id -nG ${WO_TEST_USER})" = "${WO_TEST_USER}" ] || exit 125
  case "$(/usr/bin/getent passwd ${WO_TEST_USER})" in
    ${WO_TEST_USER}:*:/nonexistent:/usr/sbin/nologin) ;;
    *) exit 125 ;;
  esac
)`;

// wsl.conf chuẩn (spike WP-16b mục 7.2, 7.5; kiểm thật WP-16 ngày 2026-12-11). Lệnh boot chạy bằng root khi distro khởi động:
// che /mnt/wsl dùng chung, gỡ thư mục driver Windows (9p, có file .exe), che WSLg (/mnt/wslg, /tmp/.X11-unix).
// [gpu] tắt theo tài liệu wsl-config (khóa theo distro). WSLg không có khóa theo distro (chỉ .wslconfig toàn cục) nên che bằng tmpfs.
const TMPFS = "mount -t tmpfs -o size=1m,mode=0755 tmpfs";
// Trước tiên đổi mọi mount của distro thành private: /mnt/wsl và thư mục driver là mount chung (shared) của cả VM WSL;
// không làm vậy thì tmpfs che /mnt/wsl và lệnh gỡ driver lan sang VM, làm hỏng việc khởi động mọi distro khác
// (kiểm thật 2026-12-11: "Detected read-only or full filesystem", E_UNEXPECTED).
// /etc/resolv.conf của distro trỏ vào /mnt/wsl/resolv.conf: chép lại riêng file này vào lớp che (chỉ root ghi) để còn DNS.
// D-101 (AO-01): WSLg mount sẵn /mnt/wslg/distro (bản chỉ đọc của distro hệ thống). Chỉ che /mnt/wslg bằng tmpfs thì mount này
// vẫn nằm ẩn trong bảng mount; bubblewrap của Codex duyệt bảng mount, gặp nó và không khởi động được sandbox
// ("Can't mkdir parents for /mnt/wslg/distro/tmp/..."). Gỡ hẳn mount ẩn đó trước khi che (che kỹ hơn, không nới lớp nào).
export const BOOT_CMD = `mount --make-rprivate /; cp /mnt/wsl/resolv.conf /run/orch-resolv.conf; ${TMPFS} /mnt/wsl; cp /run/orch-resolv.conf /mnt/wsl/resolv.conf; umount -l /usr/lib/wsl/drivers; umount -l /mnt/wslg/distro; ${TMPFS} /mnt/wslg; ${TMPFS} /tmp/.X11-unix; true`;
export const WSL_CONF = `# Do AI Orchestra tao (A10). Khong sua tay.
[automount]
enabled = false
mountFsTab = false
[interop]
enabled = false
appendWindowsPath = false
[user]
default = ${SEAT_USER}
[gpu]
enabled = false
appendLibPath = false
[boot]
systemd = false
command = ${BOOT_CMD}
`;

const WORKDIR = "/home/seat/work";
// V-06 và mode pin cho Claude trong distro: managed settings (root sở hữu, user ghế không sửa được; Claude ưu tiên cao nhất).
// - Không MCP nào (allowlist rỗng), không connector claude.ai, chỉ hook do managed cấp (không có).
// - Bỏ chế độ auto và bypass khỏi vòng Shift+Tab; tắt tự cập nhật; sandbox bật.
export const CLAUDE_MANAGED = JSON.stringify({
  permissions: { disableBypassPermissionsMode: "disable" },
  disableAutoMode: "disable",
  allowManagedMcpServersOnly: true,
  allowedMcpServers: [],
  allowManagedHooksOnly: true,
  env: { ENABLE_CLAUDEAI_MCP_SERVERS: "false", DISABLE_AUTOUPDATER: "1" },
  sandbox: { enabled: true },
}, null, 2) + "\n";
export const CLAUDE_MANAGED_PATH = "/etc/claude-code/managed-settings.json";
// V16-s E3: luật trả lời cho ghế agy ở ~/.gemini/GEMINI.md (agy không có cờ tương đương). Chạy dưới quyền ghế, nội dung qua stdin.
// .gemini là symlink hoặc GEMINI.md không mang dấu AO thì giữ nguyên.
const AGY_RULE_TEMP = ['mkdir -p -m 700 "$d"', 't=$(mktemp "$d/GEMINI.md.XXXXXX")', `trap 'rm -f "$t"' EXIT`, 'cat > "$t"', 'chmod 600 "$t"'];
// `ln` không ghi đè: tệp người dùng vừa xuất hiện giữa lúc kiểm và lúc ghi vẫn còn nguyên.
const AGY_RULE_LINK = 'ln -T "$t" "$f" 2>/dev/null || [ -e "$f" ] || [ -L "$f" ]';
// Lúc mở ghế: chỉ tạo khi chưa có gì ở đó.
export const AGY_RULE_CREATE = [
  "set -e",
  'd="$HOME/.gemini"; f="$d/GEMINI.md"',
  'if [ -L "$d" ] || [ -e "$f" ] || [ -L "$f" ]; then exit 0; fi',
  ...AGY_RULE_TEMP,
  AGY_RULE_LINK,
].join("\n");
// Lúc dựng và cập nhật cấu hình máy: tạo khi chưa có, ghi lại tệp của AO bản cũ.
export const AGY_RULE_WRITE = [
  "set -e",
  'd="$HOME/.gemini"; f="$d/GEMINI.md"; old=',
  'if [ -L "$d" ]; then exit 0; fi',
  `if [ -e "$f" ] || [ -L "$f" ]; then [ -f "$f" ] && [ ! -L "$f" ] && [ "$(head -n 1 "$f")" = '${AO_RULE_MARK}' ] || exit 0; old=1; fi`,
  ...AGY_RULE_TEMP,
  `if [ -n "$old" ]; then mv -fT "$t" "$f"; else ${AGY_RULE_LINK}; fi`,
].join("\n");
// Chỉ đọc, dưới quyền ghế: in mã băm của tệp thường; thiếu tệp hay là symlink thì để trống.
export const AGY_RULE_CHECK = [
  'd="$HOME/.gemini"; f="$d/GEMINI.md"',
  'echo "AGY_RULE=$([ ! -L "$d" ] && [ -f "$f" ] && [ ! -L "$f" ] && sha256sum "$f" 2>/dev/null | cut -c1-64)"',
].join("\n");
export const AGY_RULE_WARNING = "Antigravity: tệp GEMINI.md trong home của ghế thiếu hoặc khác bản app cấp, ghế chat này có thể không theo luật trả lời ngắn (không khóa ghế).";
// D-101, WO-SEC-1: cấu hình hệ thống của Codex (root sở hữu; tầng "System" /etc/codex/config.toml theo tài liệu codex-config loader).
// - Tắt kiểm cập nhật khi khởi động: ghế không hiện màn "Update now" (chạy curl | sh), giữ đúng bản ghim, như DISABLE_AUTOUPDATER của Claude.
// - Tắt nhận dạng "paste burst": gõ/dán xong bấm Enter một lần là gửi.
// - Tắt tính năng kết nối tài khoản (apps, plugins, remote_plugin) ở tầng hệ thống.
export const CODEX_SYS_CONFIG = [
  "# Do AI Orchestra tao (D-101, WO-SEC-1). Khong sua tay.",
  "check_for_update_on_startup = false",
  "disable_paste_burst = true",
  "",
  "[features]",
  "apps = false",
  "plugins = false",
  "remote_plugin = false",
  "",
].join("\n");
export const CODEX_SYS_CONFIG_PATH = "/etc/codex/config.toml";
// WO-SEC-1 (vòng 2, R7): requirements.toml cấp hệ thống (root sở hữu, 0644), user ghế không ghi đè được.
// Khóa [features] (apps, plugins, remote_plugin = false) và bảng [mcp_servers] rỗng để chặn mọi MCP server.
export const CODEX_REQUIREMENTS = [
  "# Do AI Orchestra tao (WO-SEC-1). Khong sua tay.",
  "",
  "[features]",
  "apps = false",
  "plugins = false",
  "remote_plugin = false",
  "",
  "[mcp_servers]",
  "",
].join("\n");
export const CODEX_REQUIREMENTS_PATH = "/etc/codex/requirements.toml";
export const CODEX_PROMPT_INPUT_TIMEOUT_MS = 60000;
export const CODEX_PROMPT_INPUT_ARGS = Object.freeze([
  "/usr/bin/timeout", "-k", "5", "60",
  `/home/${SEAT_USER}/.local/bin/codex`, "debug", "prompt-input", "x",
]);
export function buildCodexPromptInputArgs(account = null) {
  if (!account || account.linux_user === SEAT_USER) return CODEX_PROMPT_INPUT_ARGS;
  if (!MANAGED_USER_RE.test(account.linux_user ?? "")) {
    throw Object.assign(new HttpError(409, "ACCOUNT_IDENTITY_MISMATCH: ten user Linux khong hop le"), { code: "ACCOUNT_IDENTITY_MISMATCH" });
  }
  return Object.freeze([
    "/usr/bin/timeout", "-k", "5", "60",
    `${SHARED_CLI_BIN}/codex`, "debug", "prompt-input", "x",
  ]);
}
// WO-SEC-1 G9, G10 & A1-02: lệnh kiểm CLI trong PROBE không dùng `su -` hay login shell (tránh nạp .profile/.bashrc);
// chạy qua unshare -n + setpriv + env -i (HOME, PATH cố định), giữ đủ hạn ngoài (15s) và hạn trong (12s).
const CLI_PROBE_OUTER = "/usr/bin/timeout -k 2 15";
const CLI_PROBE_INNER = "/usr/bin/timeout -k 2 12";
const BILLING_PROVIDERS = new Set(["all", "anthropic", "openai", "google"]);
// A1-03: kiểm cấu hình billing hiệu lực của đúng user (apiKeyHelper, khối env billing, Codex API key/config.toml).
// Chỉ kiểm có/không, không bao giờ đọc hay in giá trị khóa; symlink/tệp hỏng thì fail-closed.
export const USER_BILLING_CFG_PY = [
  "import json, os, stat, sys, tomllib",
  "home_dir = sys.argv[1] if len(sys.argv) > 1 else ''",
  "prov = sys.argv[2] if len(sys.argv) > 2 else 'all'",
  "bvars = set(x.strip().upper() for x in (sys.argv[3] if len(sys.argv) > 3 else '').split(',') if x.strip())",
  "reasons = set()",
  "MAX_BYTES = 2 * 1024 * 1024",
  "O_FL = os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_CLOEXEC', 0)",
  "def read_nosym(base, parts):",
  "    try:",
  "        st0 = os.lstat(base)",
  "        if stat.S_ISLNK(st0.st_mode) or not stat.S_ISDIR(st0.st_mode) or os.path.realpath(base) != base:",
  "            return ('invalid', None)",
  "    except OSError:",
  "        return ('invalid', None)",
  "    fd = None",
  "    try:",
  "        fd = os.open(base, O_FL | getattr(os, 'O_DIRECTORY', 0))",
  "        for i, p in enumerate(parts):",
  "            last = (i == len(parts) - 1)",
  "            nfd = os.open(p, O_FL | (0 if last else getattr(os, 'O_DIRECTORY', 0)), dir_fd=fd)",
  "            os.close(fd); fd = nfd",
  "        st = os.fstat(fd)",
  "        if not stat.S_ISREG(st.st_mode) or st.st_size > MAX_BYTES:",
  "            return ('invalid', None)",
  "        chunks, total = [], 0",
  "        while True:",
  "            b = os.read(fd, 65536)",
  "            if not b: break",
  "            total += len(b)",
  "            if total > MAX_BYTES: return ('invalid', None)",
  "            chunks.append(b)",
  "        return ('ok', b''.join(chunks))",
  "    except FileNotFoundError:",
  "        return ('missing', None)",
  "    except OSError:",
  "        return ('invalid', None)",
  "    finally:",
  "        if fd is not None:",
  "            try: os.close(fd)",
  "            except OSError: pass",
  "def scan_claude(base, parts):",
  "    st, raw = read_nosym(base, parts)",
  "    if st == 'missing': return",
  "    if st != 'ok': reasons.add('CLAUDE_CFG_INVALID'); return",
  "    try: doc = json.loads(raw.decode('utf-8'))",
  "    except Exception: reasons.add('CLAUDE_CFG_INVALID'); return",
  "    if not isinstance(doc, dict): reasons.add('CLAUDE_CFG_INVALID'); return",
  "    for hk in ('apiKeyHelper', 'awsAuthRefresh', 'awsCredentialExport', 'gcpAuthRefresh'):",
  "        if hk in doc and doc[hk] not in (None, False): reasons.add('CLAUDE_API_KEY_HELPER')",
  "    if 'primaryApiKey' in doc and doc['primaryApiKey'] not in (None, False, ''): reasons.add('CLAUDE_PRIMARY_KEY')",
  "    if 'forceLoginMethod' in doc and doc['forceLoginMethod'] is not None:",
  "        fl = doc['forceLoginMethod'].strip().lower() if isinstance(doc['forceLoginMethod'], str) else ''",
  "        if fl != 'claudeai': reasons.add('CLAUDE_BILLING_CFG')",
  "    if 'env' in doc and doc['env'] is not None:",
  "        if not isinstance(doc['env'], dict): reasons.add('CLAUDE_CFG_INVALID')",
  "        else:",
  "            for k, v in doc['env'].items():",
  "                if isinstance(k, str) and k.upper() in bvars and v is not None: reasons.add('CLAUDE_ENV_BILLING')",
  "def scan_toml(node):",
  "    if isinstance(node, dict):",
  "        for k, v in node.items():",
  "            kl = k.lower() if isinstance(k, str) else ''",
  "            if kl in ('env_key', 'experimental_bearer_token', 'api_key', 'openai_base_url') and v not in (None, False, ''):",
  "                reasons.add('CODEX_BILLING_CFG')",
  "            if kl in ('env', 'set') and isinstance(v, dict):",
  "                for ek, ev in v.items():",
  "                    if isinstance(ek, str) and ek.upper() in bvars and ev is not None: reasons.add('CODEX_BILLING_CFG')",
  "            scan_toml(v)",
  "    elif isinstance(node, list):",
  "        for item in node: scan_toml(item)",
  "def scan_codex_toml(base, parts):",
  "    st2, raw2 = read_nosym(base, parts)",
  "    if st2 == 'missing': return",
  "    if st2 == 'invalid': reasons.add('CODEX_CFG_INVALID'); return",
  "    try: cfg = tomllib.loads(raw2.decode('utf-8'))",
  "    except Exception: cfg = None",
  "    if not isinstance(cfg, dict): reasons.add('CODEX_CFG_INVALID'); return",
  "    for fk in ('forced_login_method', 'preferred_auth_method'):",
  "        if fk in cfg and cfg[fk] is not None:",
  "            fv = cfg[fk].strip().lower() if isinstance(cfg[fk], str) else ''",
  "            if fv != 'chatgpt': reasons.add('CODEX_BILLING_CFG')",
  "    if 'model_provider' in cfg and cfg['model_provider'] is not None:",
  "        mp = cfg['model_provider'].strip().lower() if isinstance(cfg['model_provider'], str) else ''",
  "        if mp != 'openai': reasons.add('CODEX_BILLING_CFG')",
  "    if 'model_providers' in cfg and isinstance(cfg['model_providers'], dict) and len(cfg['model_providers']) > 0:",
  "        reasons.add('CODEX_BILLING_CFG')",
  "    scan_toml(cfg)",
  "def scan_codex(base):",
  "    scan_codex_toml(base, ['.codex', 'config.toml'])",
  "    if os.path.lexists('/etc/codex/config.toml'):",
  "        scan_codex_toml('/etc/codex', ['config.toml'])",
  "if prov in ('anthropic', 'all'):",
  "    for rel in (['.claude', 'settings.json'], ['.claude', 'settings.local.json'], ['.claude.json'],",
  "                ['.config', 'claude', 'settings.json'], ['.config', 'claude', 'settings.local.json']):",
  "        scan_claude(home_dir, rel)",
  "    if os.path.lexists('/etc/claude-code/managed-settings.json'):",
  "        scan_claude('/etc/claude-code', ['managed-settings.json'])",
  "if prov in ('openai', 'all'):",
  "    scan_codex(home_dir)",
  "print('AO_BILLING_CFG=' + ('OK' if not reasons else 'BLOCKED:' + ','.join(sorted(reasons))))",
].join("\n");
const USER_BILLING_CFG_B64 = Buffer.from(USER_BILLING_CFG_PY, "utf8").toString("base64");

export function parseBillingConfigResult(res) {
  if (!res || res.code !== 0) return { ok: false, reasons: ["BILLING_CFG_CHECK_FAILED"] };
  const lines = String(res.out ?? "").split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith("AO_BILLING_CFG="));
  if (lines.length !== 1) return { ok: false, reasons: ["BILLING_CFG_CHECK_FAILED"] };
  const val = lines[0].slice("AO_BILLING_CFG=".length);
  if (val === "OK") return { ok: true, reasons: [] };
  if (val.startsWith("BLOCKED:")) {
    const reasons = val.slice("BLOCKED:".length).split(",").filter((c) => /^[A-Z0-9_]+$/.test(c));
    return { ok: false, reasons: reasons.length ? reasons : ["BILLING_CFG_BLOCKED"] };
  }
  return { ok: false, reasons: ["BILLING_CFG_CHECK_FAILED"] };
}

export async function checkUserBillingConfig(run, distro, { account = null, provider = "all", timeoutMs = 15000, signal } = {}) {
  if (typeof run !== "function" || typeof distro !== "string" || !NAME_RE.test(distro) || !BILLING_PROVIDERS.has(provider)) {
    return { ok: false, reasons: ["BILLING_CFG_CHECK_FAILED"] };
  }
  const acct = normalizeAccount(account, distro, provider === "all" ? null : provider);
  const user = acct?.isManaged ? acct.linux_user : SEAT_USER;
  const home = acct?.isManaged ? acct.home_dir : `/home/${SEAT_USER}`;
  const args = [
    "-d", distro, "-u", user, "--cd", "/", "-e", "/usr/bin/env", "-i",
    "/usr/bin/python3", "-I", "-S", "-c", USER_BILLING_CFG_PY, home, provider, BILLING_ENV_VARS.join(","),
  ];
  const res = await run(args, { timeoutMs, ...(signal ? { signal } : {}) }).catch(() => ({ code: -1, out: "", err: "" }));
  return parseBillingConfigResult(res);
}
// Lệnh kiểm chỉ đọc chạy trong distro (root). Mỗi dòng `KEY=value`. Không đọc nội dung trong /home.
// G3R2-F02: lệnh đếm hỏng thì in ERR, không thành 0 hợp lệ. lc '<lệnh>' đếm dòng đầu ra khi lệnh thành công, ERR khi lệnh lỗi.
// A20-a / A20-0: seat dùng /home/seat/.local/bin; tài khoản bổ sung ao-a-* dùng CLI chung chỉ đọc /opt/ao-cli/bin.
export function buildProbe(targetUser = SEAT_USER) {
  const isSeat = targetUser === SEAT_USER;
  const home = `/home/${targetUser}`;
  const cliDir = isSeat ? `${home}/.local/bin` : SHARED_CLI_BIN;
  const probePath = isSeat
    ? `${home}/.local/bin:/usr/local/bin:/usr/bin:/bin`
    : `${SHARED_CLI_BIN}:/usr/local/bin:/usr/bin:/bin`;
  const dropExec = `/usr/bin/setpriv --reuid=${targetUser} --regid=${targetUser} --init-groups --no-new-privs --`;
  const cleanEnv = `/usr/bin/env -i HOME=${home} USER=${targetUser} LOGNAME=${targetUser} PATH=${probePath} LANG=C.UTF-8`;
  const sudoGroups = isSeat ? "sudo|admin|wheel" : "sudo|admin|wheel|root";
  const homeReal = isSeat ? "" : ` && [ "$(realpath ${home})" = '${home}' ]`;
  return [
    `lc() { o=$(eval "$1" 2>/dev/null) || { echo ERR; return; }; [ -z "$o" ] && echo 0 || printf '%s\\n' "$o" | wc -l; }`,
    // sc [-e] <bin> [args...]: chạy trực tiếp nhị phân dưới user tài khoản, không login shell, môi trường sạch; cắt mạng trừ codex.
    `sc() { f=$(mktemp) || return 125; m=0; [ "$1" = -e ] && { m=1; shift; }; `
      // Codex gói Business/Enterprise phải tải cấu hình của workspace trước khi trả lời; cắt mạng thì treo 20 giây rồi lỗi (đo thật 2026-12-17).
      + `case "$1" in */codex) n=;; *) n='/usr/bin/unshare -n --';; esac; `
      + `if [ "$m" = 1 ]; then (cd / && ${CLI_PROBE_OUTER} $n ${dropExec} ${cleanEnv} `
      + `${CLI_PROBE_INNER} "$@") </dev/null >"$f" 2>&1; `
      + `else (cd / && ${CLI_PROBE_OUTER} $n ${dropExec} ${cleanEnv} `
      + `${CLI_PROBE_INNER} "$@") </dev/null >"$f" 2>/dev/null; fi; rc=$?; cat "$f"; rm -f "$f"; return $rc; }`,
    `echo "DRVFS=$(grep -c ' drvfs \\| 9p ' /proc/mounts; [ $? -le 1 ] || echo ERR)"`,
    `echo "MNT_C=$([ -e /mnt/c ] && lc 'ls -A /mnt/c' || echo 0)"`,
    `echo "MNTWSL_FS=$(findmnt -no FSTYPE /mnt/wsl | tail -1)"`,
    `echo "MNTWSL_N=$(lc 'ls -A -I resolv.conf /mnt/wsl')"`,
    // binfmt WSLInterop là của cả VM (distro khác như docker-desktop đăng ký); dấu hiệu theo distro là biến WSL_INTEROP do init đặt.
    `echo "INTEROP=$([ -n "$WSL_INTEROP" ] && echo on || echo off)"`,
    `echo "WSLG_N=$(a=$([ -e /mnt/wslg ] && lc 'ls -A /mnt/wslg' || echo 0); b=$([ -e /tmp/.X11-unix ] && lc 'ls -A /tmp/.X11-unix' || echo 0); c=$(grep -c ' /mnt/wslg/distro ' /proc/self/mountinfo); case "$a$b" in *ERR*) echo ERR;; *) echo $((a+b+c));; esac)"`,
    `echo "WINEXE=$([ -e /usr/lib/wsl ] && lc "find /usr/lib/wsl -iname '*.exe'" || echo 0)"`,
    `echo "WINPATH=$(o=$(${dropExec} /usr/bin/env 2>/dev/null) && { `
      + `e=$([ -f /etc/environment ] && [ ! -L /etc/environment ] && cat /etc/environment 2>/dev/null || true); `
      + `p=$(printf '%s\\n%s\\n' "$o" "$e" | grep -E '^(export[[:space:]]+)?PATH=' || true); `
      + `case "$p" in */mnt/*) echo 1;; *) echo 0;; esac; } || echo ERR)"`,
    `echo "SEAT=$(id -u ${targetUser} 2>/dev/null || echo none)"`,
    `echo "SEAT_SUDO=$(o=$(id -nG ${targetUser} 2>/dev/null) && { n=0; for g in $o; do case $g in ${sudoGroups}) n=$((n+1));; esac; done; echo $n; } || echo ERR)"`,
    `echo "SUDOERS_SEAT=$(o=$(grep -rlsE '^[^#]*\\b${targetUser}\\b' /etc/sudoers $([ -d /etc/sudoers.d ] && echo /etc/sudoers.d)); rc=$?; [ $rc -le 1 ] && { [ -z "$o" ] && echo 0 || printf '%s\\n' "$o" | wc -l; } || echo ERR)"`,
    `echo "CONF_SHA=$(sha256sum /etc/wsl.conf | cut -c1-64)"`,
    // V-05 trong distro: env kế thừa, /etc/environment tĩnh và cấu hình hiệu lực của CLI; không chạy su - hay shell khởi tạo của user.
    `echo "BILLING_ENV=$(n=$(o=$(${dropExec} /usr/bin/env 2>/dev/null) && { `
      + `f=$([ -f /etc/environment ] && [ ! -L /etc/environment ] && cat /etc/environment 2>/dev/null || true); `
      + `printf '%s\\n%s\\n' "$o" "$f" | grep -cE '^(export[[:space:]]+)?(${BILLING_ENV_VARS.join("|")})='; true; } || echo ERR); `
      + `c=$(${dropExec} /usr/bin/python3 -I -S -c `
      + `'import base64;exec(base64.b64decode("${USER_BILLING_CFG_B64}"))' ${home} all ${BILLING_ENV_VARS.join(",")} 2>/dev/null); `
      + `case "$n:$c" in ERR:*|*:) echo ERR;; *:AO_BILLING_CFG=OK) echo "$n";; *:AO_BILLING_CFG=BLOCKED:*) echo $((n+1));; *) echo ERR;; esac)"`,
    `echo "BWRAP=$(command -v bwrap >/dev/null && echo yes || echo no)"`,
    // Chặn mạng giữa các distro công ty: wrapper PTY bật Landlock (cần ABI >= 6: mạng TCP + scope socket trừu tượng).
    `echo "LANDLOCK=$(python3 -c 'import ctypes;l=ctypes.CDLL(None);l.syscall.restype=ctypes.c_long;print(l.syscall(444,None,0,1))' 2>/dev/null || echo 0)"`,
    // V-12: wrapper đặt trần mỗi phiên bằng cgroup v2 trong distro; cần đủ bộ điều khiển memory, pids, cpu.
    `echo "CGROUP=$(tr ' ' '\\n' < /sys/fs/cgroup/cgroup.controllers | grep -cx 'memory\\|pids\\|cpu')"`,
    // V-06: Claude dùng managed settings đúng nội dung app cấp; Codex và agy không có MCP nào (lệnh "mcp list" của chính CLI).
    `echo "CLAUDE_MANAGED=$(sha256sum ${CLAUDE_MANAGED_PATH} 2>/dev/null | cut -c1-64)"`,
    `echo "CODEX_CONF=$(sha256sum ${CODEX_SYS_CONFIG_PATH} 2>/dev/null | cut -c1-64)"`,
    `echo "CODEX_REQ=$([ -f ${CODEX_REQUIREMENTS_PATH} ] && [ ! -L ${CODEX_REQUIREMENTS_PATH} ] && [ "$(stat -c '%U:%a' ${CODEX_REQUIREMENTS_PATH} 2>/dev/null)" = 'root:644' ] && sha256sum ${CODEX_REQUIREMENTS_PATH} 2>/dev/null | cut -c1-64)"`,
    // WO-SEC-1 F2, F3: Codex và agy tách khóa; mỗi lệnh có hạn riêng 15 giây. Quá giờ hay mã thoát khác 0 là ERR của đúng khóa đó (xét trước chữ in ra).
    `echo "CODEX_MCP=$(b=${cliDir}/codex; [ -x $b ] || { echo 0; exit; }; `
      + `o=$(sc -e ${cliDir}/codex mcp list) || { echo ERR; exit; }; `
      + `printf '%s\\n' "$o" | grep -qi 'No MCP servers configured' && echo 0 || echo 1)"`,
    `echo "AGY_MCP=$(b=${cliDir}/agy; [ -x $b ] || { echo 0; exit; }; `
      + `o=$(sc -e ${cliDir}/agy mcp list) || { echo ERR; exit; }; `
      + `printf '%s\\n' "$o" | grep -qi 'No MCP servers configured' && echo 0 || echo 1)"`,
    // V-06 (WO-SEC-1): chạy `codex features list` dưới quyền ghế, không kèm cờ, để xác nhận apps/plugins/remote_plugin đều tắt.
    `printf 'CODEX_FEATURES=%s\\n' "$(o=$(sc ${cliDir}/codex features list) `
      + `&& case "$o" in ''|*';'*) echo BAD;; *) printf '%s\\n' "$o" | tr '\\r\\n' ' ;';; esac || echo ERR)"`,
    // V-03 trong distro: thư mục làm việc không có file cấu hình/hook/MCP mà CLI tự đọc (chỉ so tên, không đọc nội dung).
    // G3 P0-2: thư mục làm việc và home của ghế là thư mục thật (không symlink), đúng chủ ghế, quyền 700; không symlink nào trỏ ra ngoài workdir.
    `echo "HOME_OK=$([ -d ${home} ] && [ ! -L ${home} ] && [ "$(stat -c '%U:%a' ${home})" = '${targetUser}:700' ]${homeReal} && echo 1 || echo 0)"`,
    `echo "WORKDIR_OK=$([ -d ${WORKDIR} ] && [ ! -L ${WORKDIR} ] && [ "$(stat -c '%U:%a' ${WORKDIR})" = '${SEAT_USER}:700' ] && [ "$(realpath ${WORKDIR})" = '${WORKDIR}' ] && echo 1 || echo 0)"`,
    `echo "LINKS_OUT=$(o=$(find ${WORKDIR} -type l 2>/dev/null) || { echo ERR; exit; }; n=0; [ -n "$o" ] && n=$(printf '%s\\n' "$o" | while IFS= read -r l; do t=$(realpath -m "$l"); case "$t" in ${WORKDIR}|${WORKDIR}/*) ;; *) echo x;; esac; done | wc -l); echo $n)"`,
    `echo "WORKCFG=$(lc "find ${WORKDIR} \\( ${WORKCFG_NAMES.map((n) => `-iname '${n}'`).join(" -o ")} \\)")"`,
    "echo PROBE_END=1",
  ].join("; ");
}
const PROBE = buildProbe(SEAT_USER);
export const PROBE_FOR_TEST = PROBE;
// WO-SMALL-1: khi V-03 không đạt, hỏi thêm vài đường dẫn để Owner biết phải dọn gì. Chỉ để hiển thị, không quyết định đạt hay không.
// base64 vì tên tệp do ghế đặt, có thể chứa xuống dòng. Chỉ nhận tên có NUL kết thúc (mẩu bị cắt thì bỏ), lọc bí mật trước khi rút ngắn,
// chỉ giữ chữ, số và vài dấu; mỗi đường dẫn nằm trong “ ” nên tên tệp không giả được mục khác.
export const WORKCFG_WHERE = `find ${WORKDIR} \\( ${WORKCFG_NAMES.map((n) => `-iname '${n}'`).join(" -o ")} \\) -prune -print0 2>/dev/null | head -z -n 4 | head -c 4096 | base64 -w0`;
const HIDDEN_PATH = `(một đường dẫn trong ${WORKDIR} bị ẩn vì có phần phải che)`;
export function workcfgPaths(out, redact = (text) => text) {
  const files = Buffer.from(String(out ?? "").trim(), "base64").toString("utf8").split("\0").slice(0, -1)
    .filter((f) => f.startsWith(WORKDIR + "/"))
    .map((f) => {
      // Có bất kỳ phần nào phải che thì ẩn cả đường dẫn: che từng phần có thể để lại đuôi của khóa hoặc của thư mục cấm.
      if (redact(f, { splitPath: true }) !== f) return HIDDEN_PATH;
      const shown = f.replace(/[^\p{L}\p{M}\p{N} ._@+/[\]-]/gu, "?");
      return `“${shown.length > 160 ? shown.slice(0, 160) + "…" : shown}”`;
    });
  return files.slice(0, 3).join(", ") + (files.length > 3 ? ", …" : "");
}
export const checkText = ({ name, detail }) => (detail ? `${name}: ${detail}` : name);
// Lệnh kiểm chạy BÊN TRONG wrapper (dưới user ghế): uid, no_new_privs, cgroup phiên, thư mục làm việc, Landlock chặn TCP 127.0.0.1:9.
export const EFFECTIVE_SCRIPT = [
  'echo "EFF_UID=$(id -u)"',
  "echo \"EFF_NNP=$(awk '/^NoNewPrivs/{print $2}' /proc/self/status)\"",
  'echo "EFF_CG=$(cut -d: -f3 /proc/self/cgroup)"',
  'echo "EFF_CWD=$(pwd)"',
  // V1.2-B: TCP 127.0.0.1:9 bi Landlock chan (13); TCP thang ra ngoai va UDP khong co duong (101, namespace mang rieng);
  // proxy cua phien tu choi ten mien ngoai danh sach (403). Ma kiem (tests/fixtures/eff-net.py) di dang base64, khong co dau nhay.
  `/usr/bin/python3 -I -S -c "import base64;exec(base64.b64decode('aW1wb3J0IHNvY2tldApkZWYgdGNwKGgsIHApOgogICAgcyA9IHNvY2tldC5zb2NrZXQoKTsgcy5zZXR0aW1lb3V0KDMpCiAgICB0cnk6IHMuY29ubmVjdCgoaCwgcCkpOyByZXR1cm4gJ08nCiAgICBleGNlcHQgT1NFcnJvciBhcyBlOiByZXR1cm4gc3RyKGUuZXJybm8pCiAgICBmaW5hbGx5OiBzLmNsb3NlKCkKZGVmIHVkcCgpOgogICAgcyA9IHNvY2tldC5zb2NrZXQoc29ja2V0LkFGX0lORVQsIHNvY2tldC5TT0NLX0RHUkFNKQogICAgdHJ5OiBzLnNlbmR0byhiJ3gnLCAoJzEwLjI1NS4yNTUuMjU0JywgNTMpKTsgcmV0dXJuICdPJwogICAgZXhjZXB0IE9TRXJyb3IgYXMgZTogcmV0dXJuIHN0cihlLmVycm5vKQogICAgZmluYWxseTogcy5jbG9zZSgpCmRlZiBwcm94eSgpOgogICAgdHJ5OgogICAgICAgIHMgPSBzb2NrZXQuY3JlYXRlX2Nvbm5lY3Rpb24oKCcxMjcuMC4wLjEnLCAzMTI4KSwgdGltZW91dD01KQogICAgICAgIHMuc2VuZGFsbChiJ0NPTk5FQ1Qgb3JjaC1wcm9iZS5leGFtcGxlLmNvbTo0NDMgSFRUUC8xLjFcclxuSG9zdDogb3JjaC1wcm9iZS5leGFtcGxlLmNvbTo0NDNcclxuXHJcbicpCiAgICAgICAgciA9IHMucmVjdig2NCkuc3BsaXQoYicgJylbMV0uZGVjb2RlKCk7IHMuY2xvc2UoKTsgcmV0dXJuIHIKICAgIGV4Y2VwdCBFeGNlcHRpb24gYXMgZTogcmV0dXJuICdFJwpwcmludCgnRUZGX05FVD0nICsgdGNwKCcxMjcuMC4wLjEnLCA5KSkKcHJpbnQoJ0VGRl9ORVROUz0nICsgdGNwKCcxMC4yNTUuMjU1LjI1NCcsIDMxMjgpKQpwcmludCgnRUZGX1VEUD0nICsgdWRwKCkpCnByaW50KCdFRkZfUFJPWFk9JyArIHByb3h5KCkpCg=='))"`,
  "echo EFF_END=1",
].join("; ");
export const EFF_KEYS = ["EFF_UID", "EFF_NNP", "EFF_CG", "EFF_CWD", "EFF_NET", "EFF_NETNS", "EFF_UDP", "EFF_PROXY", "EFF_END"];
export function evaluateEffective(kv, { account = null, expectedCwd = undefined, expectedTag = undefined } = {}) {
  let acct = null;
  if (account) try { acct = normalizeAccount(account); } catch { /* fail-closed */ }
  const cgMatch = /^\/orch\/([0-9a-f]{16})$/.exec(kv.EFF_CG ?? "");
  const uidOk = account ? Boolean(acct) && kv.EFF_UID === String(acct.uid) : kv.EFF_UID === "1000";
  const cgOk = acct?.isManaged && expectedTag ? kv.EFF_CG === `/orch/${expectedTag}` : Boolean(cgMatch);
  const wantCwd = !account ? WORKDIR
    : !acct ? null
    : acct.isManaged ? (expectedCwd ?? (expectedTag ? `${WS_MOUNT_ROOT}/${expectedTag}` : cgMatch ? `${WS_MOUNT_ROOT}/${cgMatch[1]}` : null))
    : (expectedCwd ?? WORKDIR);
  const cwdOk = typeof wantCwd === "string" && wantCwd.length > 0 && kv.EFF_CWD === wantCwd;
  const checks = [
    ["Hieu luc that: CLI chay duoi user ghe, no_new_privs bat", uidOk && kv.EFF_NNP === "1"],
    ["Hieu luc that: ket qua day du (du khoa, khong trung)", EFF_KEYS.every((k) => k in kv) && !kv.__dup],
    ["Hieu luc that: CLI nam trong cgroup rieng cua phien", cgOk],
    ["Hieu luc that: thu muc lam viec dung /home/seat/work", cwdOk],
    ["Hieu luc that: Landlock chan TCP ngoai cong proxy (127.0.0.1:9 bi tu choi)", kv.EFF_NET === "13" && kv.EFF_END === "1"],
    ["Hieu luc that: khong co mang truc tiep (TCP ra ngoai khong co duong)", kv.EFF_NETNS === "101"],
    ["Hieu luc that: UDP ra ngoai bi chan", kv.EFF_UDP === "101"],
    ["Hieu luc that: proxy cua phien chan ten mien ngoai danh sach (403)", kv.EFF_PROXY === "403"],
  ].map(([name, ok]) => ({ name, ok }));
  return { ok: checks.every((c) => c.ok), checks };
}

// Mọi khóa probe phải có đúng một lần; thiếu, trùng hoặc không có dòng kết thúc thì distro không đạt (fail closed).
export const PROBE_KEYS = ["DRVFS", "MNT_C", "MNTWSL_FS", "MNTWSL_N", "INTEROP", "WSLG_N", "WINEXE", "WINPATH", "SEAT", "SEAT_SUDO", "SUDOERS_SEAT", "CONF_SHA",
  "BILLING_ENV", "BWRAP", "LANDLOCK", "CGROUP", "CLAUDE_MANAGED", "CODEX_CONF", "CODEX_REQ", "CODEX_MCP", "AGY_MCP", "CODEX_FEATURES", "HOME_OK", "WORKDIR_OK", "LINKS_OUT", "WORKCFG", "PROBE_END"];

const sha256 = (s) => createHash("sha256").update(s).digest("hex");
export const WSL_CONF_SHA = sha256(WSL_CONF);
export const CLAUDE_MANAGED_SHA = sha256(CLAUDE_MANAGED);
export const CODEX_SYS_CONFIG_SHA = sha256(CODEX_SYS_CONFIG);
export const CODEX_REQUIREMENTS_SHA = sha256(CODEX_REQUIREMENTS);
export const AGY_RULE_SHA = sha256(RULE_GEMINI);

export function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = createHash("sha256");
    createReadStream(file).on("data", (d) => h.update(d)).on("end", () => resolve(h.digest("hex"))).on("error", reject);
  });
}

// Chạy wsl.exe. Trả { code, out, err }. wsl.exe in thông báo của chính nó bằng UTF-16LE; lệnh trong distro in UTF-8.
export function realRunner(args, { input, timeoutMs = 300000, signal, cancelOnStdinClose = false } = {}) {
  return new Promise((resolve) => {
    signal?.throwIfAborted();
    const child = spawn("wsl.exe", args, { windowsHide: true, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, WSL_UTF8: "1" } });
    const out = [], err = [];
    const to = setTimeout(() => child.kill(), timeoutMs);
    let killTimer;
    const abort = () => {
      if (cancelOnStdinClose) {
        child.stdin.end();
        killTimer = setTimeout(() => child.kill(), 1000);
      } else {
        child.kill();
      }
    };
    const finish = (result) => {
      clearTimeout(to);
      clearTimeout(killTimer);
      signal?.removeEventListener("abort", abort);
      resolve(result);
    };
    child.stdout.on("data", (d) => out.push(d)); child.stderr.on("data", (d) => err.push(d));
    child.stdin.on("error", () => {}); // Tiến trình có thể đóng pipe trước khi Node kịp đóng stdin.
    child.on("error", (e) => finish({ code: -1, out: "", err: String(e.message) }));
    child.on("close", (code) => finish({ code, out: decode(Buffer.concat(out)), err: decode(Buffer.concat(err)) }));
    signal?.addEventListener("abort", abort, { once: true });
    if (!cancelOnStdinClose) child.stdin.end(input);
    else if (input != null) child.stdin.write(input);
  });
}
// V1.2-C (G4-05): định danh distro theo sổ WSL của Windows (HKCU\...\Lxss, chỉ đọc bằng reg.exe): GUID, tên, BasePath.
export const LXSS_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss";
export function parseLxss(text) {
  const out = []; let cur = null;
  for (const line of String(text).split(/\r?\n/)) {
    const k = line.match(/\\Lxss\\(\{[0-9a-fA-F-]{36}\})\s*$/);
    if (k) { cur = { guid: k[1].toLowerCase() }; out.push(cur); continue; }
    const v = line.match(/^\s+(DistributionName|BasePath)\s+REG_(?:EXPAND_)?SZ\s+(.*)$/);
    if (v && cur) cur[v[1] === "BasePath" ? "base_path" : "name"] = v[2].trim();
  }
  return out.filter((e) => e.name);
}
export const normPath = (p) => String(p ?? "").replace(/^\\\\\?\\/, "").replace(/[\\/]+$/, "").toLowerCase();
export function realLxss() {
  return new Promise((resolve) => {
    const c = spawn("reg.exe", ["query", LXSS_KEY, "/s"], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    const out = []; c.stdout.on("data", (d) => out.push(d));
    c.on("error", () => resolve(null)); c.on("close", (code) => resolve(code === 0 ? parseLxss(Buffer.concat(out).toString("utf8")) : null));
  });
}
export const decode = (buf) => buf.toString("utf8").replace(/\0/g, "").replace(/^﻿/, "");

export function parseProbe(text) {
  const kv = {}; const dup = [];
  for (const line of text.split(/\r?\n/)) { const m = line.match(/^([A-Z_]+)=(.*)$/); if (m) { if (m[1] in kv) dup.push(m[1]); kv[m[1]] = m[2].trim(); } }
  if (dup.length) Object.defineProperty(kv, "__dup", { value: dup, enumerable: false });
  return kv;
}

// Tên thật có thể chứa dấu chấm (guardianv2.thread_context); mỗi đoạn giữa hai dấu chấm phải có chữ.
// G11: cột giai đoạn bắt buộc và chỉ nhận đúng năm giá trị thật của CLI; khác đi nghĩa là khuôn đã đổi nên không đạt.
const CODEX_FEATURE_LINE_RE = /^([a-z][a-z0-9_-]*(?:\.[a-z0-9_-]+)*)\s+(?:deprecated|experimental|removed|stable|under\s+development)\s+(true|false)$/;

// V-06 (WO-SEC-1): phân tích đầu ra `codex features list` (không kèm cờ).
// Mọi dòng khác rỗng phải đúng khuôn `<tên> <giai đoạn> <true|false>`, không trùng tên; đủ 3 mục đều là `false`.
export function parseCodexFeatures(raw) {
  if (typeof raw !== "string") return { ok: false, features: null };
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "ERR" || trimmed === "BAD") return { ok: false, features: null };
  const lines = trimmed.split(/[\r\n;]+/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return { ok: false, features: null };
  const features = Object.create(null);
  for (const line of lines) {
    const m = line.match(CODEX_FEATURE_LINE_RE);
    if (!m) return { ok: false, features: null };
    const [, name, val] = m;
    if (name in features) return { ok: false, features: null };
    features[name] = val === "true";
  }
  return { ok: CODEX_DISABLE_FEATURES.every((name) => features[name] === false), features };
}

export const CODEX_CHECK_NAMES = Object.freeze({
  conf: "Codex: cau hinh he thong dung ban app cap (tat kiem cap nhat, gui bang mot Enter)",
  req: "Codex: requirements.toml dung ban app cap (khoa features, khong MCP) (V-06)",
  features: "Codex tat ket noi tai khoan (apps, plugins, remote_plugin = false) (V-06)",
  mcp: "Codex khong co MCP nao (V-06)",
  prompt: "Codex: prompt-input khong co codex_apps va nhom cong cu MCP (V-06)",
});
const CODEX_ONLY_PROBE_KEYS = new Set(["CODEX_CONF", "CODEX_REQ", "CODEX_MCP", "CODEX_FEATURES"]);
const CODEX_CHECK_SET = new Set(Object.values(CODEX_CHECK_NAMES));
const CODEX_PROMPT_EXEMPT = "mcp__ologs__get_profile";
// F8 (L10): mọi mục bắt đầu bằng mcp__, kể cả mcp__foo hay mcp__foo__; chỉ miễn đúng ví dụ ở trên.
// G12: ví dụ đó chỉ được miễn trong chữ hướng dẫn (mục message). Ở mục khác (additional_tools) hoặc làm tên công cụ thì nó là công cụ thật.
const MCP_GROUP_BULLET_RE = /^\s*-\s+(mcp__[^\s:,;()[\]`"']*)/i;
const MCP_TOOL_NAME_RE = /^mcp__/i;

// V-06 (WO-SEC-1 vòng 2, R8): kiểm tra đầu ra JSON thật của `codex debug prompt-input x` (không kèm cờ).
// Không in hay giữ nội dung đầu ra; chỉ trả kết quả đạt/không đạt và mã lý do ngắn.
// Khuôn thật (codex-cli 0.177.4): mảng các mục { type, ... }, trong đó có mục message mang chữ ở content[].text.
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
function isCodexPromptShape(parsed) {
  return Array.isArray(parsed) && parsed.length > 0
    && parsed.every((item) => isObject(item) && typeof item.type === "string")
    && parsed.some((item) => item.type === "message" && Array.isArray(item.content)
      && item.content.some((part) => isObject(part) && typeof part.text === "string" && part.text.trim()));
}
export function evaluateCodexPromptInput(result) {
  if (!result || typeof result !== "object") return { ok: false, reason: "error" };
  if (result.timedOut || result.code === 124 || result.code === 137) {
    return { ok: false, reason: "timeout" };
  }
  if (result.code !== 0) return { ok: false, reason: "exit_code" };
  if (typeof result.out !== "string" || !result.out.trim()) {
    return { ok: false, reason: "invalid_json" };
  }
  let parsed;
  try {
    parsed = JSON.parse(result.out);
  } catch {
    return { ok: false, reason: "invalid_json" };
  }
  if (!isCodexPromptShape(parsed)) {
    return { ok: false, reason: "invalid_format" };
  }
  const hasBadString = (text, isMessage) => {
    if (text.toLowerCase().includes("codex_apps")) return "codex_apps";
    if (!isMessage && MCP_TOOL_NAME_RE.test(text)) return "mcp_tool";
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(MCP_GROUP_BULLET_RE);
      if (m && !(isMessage && m[1] === CODEX_PROMPT_EXEMPT)) return "mcp_group";
    }
    return null;
  };
  for (const item of parsed) {
    const isMessage = item.type === "message";
    const stack = [item];
    while (stack.length) {
      const cur = stack.pop();
      if (typeof cur === "string") {
        const bad = hasBadString(cur, isMessage);
        if (bad) return { ok: false, reason: bad };
        continue;
      }
      if (!cur || typeof cur !== "object") continue;
      if (Array.isArray(cur)) {
        for (const child of cur) stack.push(child);
        continue;
      }
      if (typeof cur.name === "string" && MCP_TOOL_NAME_RE.test(cur.name)) {
        return { ok: false, reason: "mcp_tool" };
      }
      for (const [k, v] of Object.entries(cur)) {
        const badKey = hasBadString(k, isMessage);
        if (badKey) return { ok: false, reason: badKey };
        stack.push(v);
      }
    }
  }
  return { ok: true, reason: null };
}

export function codexV06Reason(verified) {
  if (!verified || verified.codex_ok) return null;
  const failed = (verified.checks ?? [])
    .filter((c) => !c.ok && CODEX_CHECK_SET.has(c.name))
    .map((c) => c.name);
  return failed.length
    ? `Codex chưa đạt tự kiểm V-06: ${failed.join("; ")}`
    : "Codex chưa đạt tự kiểm V-06";
}

const WORKCFG_CHECK = "Thu muc lam viec khong co file cau hinh/hook/MCP la (V-03)";
// Đánh giá kết quả probe thành danh sách kiểm. ok=false ở bất kỳ mục nào nghĩa là distro không đạt chuẩn mức 1.
export function evaluateProbe(kv, { account = null, servers = [] } = {}) {
  const errCheckName = "Moi lenh kiem chay thanh cong (khong co ERR)";
  const codexConfOk = kv.CODEX_CONF === CODEX_SYS_CONFIG_SHA;
  const codexReqOk = kv.CODEX_REQ === (servers.length ? sha256(codexRequirements(CODEX_REQUIREMENTS, servers)) : CODEX_REQUIREMENTS_SHA);
  const codexFeaturesOk = parseCodexFeatures(kv.CODEX_FEATURES).ok;
  const codexMcpOk = kv.CODEX_MCP === "0";
  const seatUidOk = account
    ? (Number.isInteger(account.uid) && account.uid > 0
      && (account.linux_user === SEAT_USER || account.uid >= 1001)
      && kv.SEAT === String(account.uid))
    : (!!kv.SEAT && kv.SEAT !== "none" && kv.SEAT !== "0");
  const checks = [
    ["Ket qua kiem day du (du khoa, khong trung, co dong ket thuc)", PROBE_KEYS.every((k) => k in kv) && !kv.__dup && kv.PROBE_END === "1"],
    [errCheckName, !Object.values(kv).includes("ERR")],
    ["Home va thu muc lam viec cua ghe: that, dung chu seat, quyen 700", kv.HOME_OK === "1" && kv.WORKDIR_OK === "1"],
    ["Khong symlink tro ra ngoai thu muc lam viec", kv.LINKS_OUT === "0"],
    ["Khong mount o Windows (drvfs/9p)", kv.DRVFS === "0"],
    ["/mnt/c rong", kv.MNT_C === "0"],
    ["/mnt/wsl bi che bang tmpfs", kv.MNTWSL_FS === "tmpfs" && kv.MNTWSL_N === "0"],
    ["Interop tat (khong chay .exe Windows)", kv.INTEROP === "off"],
    ["WSLg bi che (/mnt/wslg, /tmp/.X11-unix rong, khong con mount an /mnt/wslg/distro)", kv.WSLG_N === "0"],
    ["Khong thay file .exe Windows (thu muc driver da go)", kv.WINEXE === "0"],
    ["PATH cua ghe khong co duong dan Windows", kv.WINPATH === "0"],
    ["Co user ghe", seatUidOk],
    ["User ghe khong co sudo", kv.SEAT_SUDO === "0" && kv.SUDOERS_SEAT === "0"],
    ["wsl.conf dung ban chuan", kv.CONF_SHA === WSL_CONF_SHA],
    ["Co bubblewrap cho sandbox CLI", kv.BWRAP === "yes"],
    ["Khong co bien billing trong moi truong user ghe (V-05)", kv.BILLING_ENV === "0"],
    ["Landlock ABI >= 6 (chan mang giua cac may cong ty)", Number(kv.LANDLOCK) >= 6],
    [WORKCFG_CHECK, kv.WORKCFG === "0"],
    ["Co cgroup v2 memory, pids, cpu (tran ghe V-12)", kv.CGROUP === "3"],
    ["Claude: managed settings dung ban app cap (khong MCP, khong auto/bypass) (V-06)", kv.CLAUDE_MANAGED === (servers.length ? sha256(claudeManaged(CLAUDE_MANAGED, servers)) : CLAUDE_MANAGED_SHA)],
    [CODEX_CHECK_NAMES.conf, codexConfOk],
    [CODEX_CHECK_NAMES.req, codexReqOk],
    [CODEX_CHECK_NAMES.mcp, codexMcpOk],
    ["agy khong co MCP nao (V-06)", kv.AGY_MCP === "0"],
    [CODEX_CHECK_NAMES.features, codexFeaturesOk],
  ];
  const nonCodexNoErr = Object.entries(kv).every(([k, v]) => CODEX_ONLY_PROBE_KEYS.has(k) || v !== "ERR");
  const nonCodexOk = nonCodexNoErr && checks.every(([name, ok]) =>
    name === errCheckName || CODEX_CHECK_SET.has(name) || ok);
  const codexOk = codexConfOk && codexReqOk && codexMcpOk && codexFeaturesOk;
  return {
    ok: checks.every((c) => c[1]),
    non_codex_ok: nonCodexOk,
    codex_ok: codexOk,
    checks: checks.map(([name, ok]) => ({ name, ok })),
  };
}

// WO-SEC-1 F4: máy dùng được khi các mục chung đạt; codex_ok lưu riêng (Codex vẫn bị chặn khi khác true).
const configuredFields = (v) => ({ configured: v.non_codex_ok ?? v.ok, codex_ok: v.codex_ok ?? v.ok });

// F8 (L9): ghi qua tệp tạm cùng thư mục, đặt quyền rồi đổi tên, nên đích không bao giờ dở dang và symlink ở đích bị thay chứ không bị ghi xuyên qua.
const writeRootFile = (dest) => [
  "set -e", `install -d -m 755 ${path.posix.dirname(dest)}`, `t=$(mktemp ${dest}.XXXXXX)`, `trap 'rm -f "$t"' EXIT`,
  `cat > "$t"`, `chown root:root "$t"`, `chmod 644 "$t"`, `mv -fT "$t" ${dest}`,
].join("; ");

export class WslSeatManager {
  constructor({ dataDir, run = realRunner, defs, lxss = realLxss, log = () => {}, redact = (text) => text }) {
    this.mcpLines = () => []; // app gán: máy chủ MCP người dùng cho phép trên từng máy
    this.lxss = lxss;
    this.redact = redact;
    this.log = log;
    this.dataDir = dataDir; this.run = run; this.defs = defs;
    this.registryFile = path.join(dataDir, "distros.json");
  }
  #registry() { try { return JSON.parse(readFileSync(this.registryFile, "utf8")); } catch { return { schema_version: 1, distros: {} }; } }
  #save(reg) { mkdirSync(this.dataDir, { recursive: true }); const t = this.registryFile + ".tmp"; writeFileSync(t, JSON.stringify(reg, null, 2) + "\n"); renameSync(t, this.registryFile); }
  // G5-23: mọi thay đổi sổ đi qua đây: đọc sổ MỚI NHẤT, sửa, ghi (tạm rồi đổi tên) trong cùng một bước đồng bộ (không có await ở giữa),
  // nên hai việc chạy đan xen (tạo máy này, nhận quản lý máy kia) không ghi đè thay đổi của nhau. fn trả false thì không ghi.
  #mutate(fn) { const reg = this.#registry(); const r = fn(reg); if (r !== false) this.#save(reg); return r; }
  #patch(name, fields) { return this.#mutate((reg) => { if (!reg.distros[name]) return false; Object.assign(reg.distros[name], fields); return true; }); }
  // G5-22: dấu định danh do app ghi bên trong máy (root, 600; user ghế không đọc/sửa được) và định danh hệ thống tệp ext4 của máy.
  async #identity(name) {
    const r = await this.run(["-d", name, "-u", "root", "-e", "sh", "-c", ID_GET], { timeoutMs: 60000 });
    const out = String(r.out ?? "");
    if (r.code !== 0 || !/^ORCH_ID_GET=1$/m.test(out)) throw new Error(`DISTRO_IDENTITY: khong doc duoc dinh danh trong may (ma ${r.code})`);
    const g = (k) => (out.match(new RegExp(`^${k}=(.*)$`, "m"))?.[1] ?? "").trim();
    return { distro_id: g("ORCH_ID") || null, fs_uuid: g("FS_UUID") || null, fs_created: Number(g("FS_CREATED")) * 1000 || NaN };
  }
  async #writeMarker(name, id) {
    const r = await this.run(["-d", name, "-u", "root", "-e", "sh", "-c", ID_SET, "sh", id], { timeoutMs: 60000 });
    if (r.code !== 0 || !/^ORCH_ID_SET=1$/m.test(String(r.out ?? ""))) throw new Error(`DISTRO_IDENTITY: khong ghi duoc dau dinh danh (ma ${r.code}); chua ghi so`);
    const back = await this.#identity(name);
    if (back.distro_id !== id) throw new Error("DISTRO_IDENTITY: dau dinh danh doc lai khong khop; chua ghi so");
    return back;
  }
  async #assertIdentity(name) {
    const idErr = (msg, reason) => Object.assign(new Error(msg), { reason });
    const rec = this.#registry().distros[name];
    if (!rec?.wsl_guid || !identityComplete(rec) || !rec.install_dir) {
      throw idErr("DISTRO_IDENTITY: dinh danh may chua hoan tat (can GUID, dau dinh danh va UUID o)", "not_adopted");
    }
    const all = await this.lxss().catch(() => null);
    if (!all) throw idErr("DISTRO_IDENTITY: khong doc duoc so WSL cua Windows", "transient");
    const hit = all.filter((e) => e.name.toLowerCase() === name.toLowerCase());
    if (hit.length === 0) {
      throw idErr("DISTRO_IDENTITY: may mang ten nay khong con trong so WSL", "missing");
    }
    if (hit.length !== 1 || normPath(hit[0].base_path) !== normPath(rec.install_dir) || rec.wsl_guid !== hit[0].guid) {
      throw idErr("DISTRO_IDENTITY: may mang ten nay khong phai may app da tao (thu muc hoac ma khac)", "replaced");
    }
    let idn;
    try {
      idn = await this.#identity(name);
    } catch (e) {
      throw idErr(e.message, "transient");
    }
    if (idn.distro_id !== rec.distro_id || idn.fs_uuid !== rec.fs_uuid) {
      throw idErr("DISTRO_IDENTITY: dau dinh danh ben trong may khac so app (may da bi thay)", "replaced");
    }
    const again = await this.lxss().catch(() => null);
    if (!again) throw idErr("DISTRO_IDENTITY: khong doc duoc so WSL cua Windows", "transient");
    const h2 = again.filter((e) => e.name.toLowerCase() === name.toLowerCase());
    if (h2.length === 0) throw idErr("DISTRO_IDENTITY: may khong con trong so WSL", "missing");
    if (h2.length !== 1 || h2[0].guid !== rec.wsl_guid || normPath(h2[0].base_path) !== normPath(rec.install_dir)) {
      throw idErr("DISTRO_IDENTITY: so WSL doi trong luc kiem", "replaced");
    }
    return rec;
  }
  async checkIdentity(name) {
    if (typeof name !== "string" || !NAME_RE.test(name)) {
      return { ok: false, code: "DISTRO_IDENTITY", identity: null, reason: "invalid_name" };
    }
    const rec = this.#registry().distros[name];
    if (!rec) return { ok: false, code: "DISTRO_IDENTITY", identity: null, reason: "not_owned" };
    if (!identityComplete(rec)) return { ok: false, code: "DISTRO_NOT_ADOPTED", identity: null, reason: "not_adopted" };
    try {
      const verified = await this.#assertIdentity(name);
      return {
        ok: true,
        code: null,
        identity: recordedDistroIdentity(verified),
      };
    } catch (err) {
      return { ok: false, code: "DISTRO_IDENTITY", identity: null, reason: err?.reason ?? "transient" };
    }
  }

  async verifyIdentity(name) {
    return Boolean(await this.verifiedIdentity(name));
  }

  async verifiedIdentity(name) {
    return (await this.checkIdentity(name)).identity;
  }
  // Dấu định danh trong máy không đưa ra UI (chỉ dùng để đối chiếu lúc gỡ).
  list() { return Object.entries(this.#registry().distros).map(([name, { distro_id, pending_id, pending_distro_id, ...d }]) => ({ name, ...d, has_marker: !!distro_id, identity_complete: identityComplete({ distro_id, pending_id, pending_distro_id, ...d }) })); }
  // LOCK-1 L2: "unknown" là không đọc được danh sách máy (thiếu tệp, lỗi đọc, sai dạng), khác với "not_owned".
  ownership(name) {
    if (typeof name !== "string" || !NAME_RE.test(name)) return "not_owned";
    let distros;
    try { distros = JSON.parse(readFileSync(this.registryFile, "utf8"))?.distros; } catch { return "unknown"; }
    if (!isObject(distros)) return "unknown";
    if (!Object.hasOwn(distros, name)) return "not_owned";
    return distros[name] ? "owned" : "unknown";
  }
  owns(name) { return this.ownership(name) === "owned"; }
  // Đọc mã định danh distro từ distros.json (không chạy lệnh WSL); trả null nếu chưa đủ trường định danh.
  recordedIdentity(name) {
    if (typeof name !== "string" || !NAME_RE.test(name)) return null;
    let distros;
    try { distros = JSON.parse(readFileSync(this.registryFile, "utf8"))?.distros; } catch { return null; }
    if (!isObject(distros) || !Object.hasOwn(distros, name)) return null;
    return recordedDistroIdentity(distros[name]);
  }

  async registered() {
    const r = await this.run(["--list", "--quiet"], { timeoutMs: 30000 });
    if (r.code !== 0) {
      // V1.3: máy đã bật WSL mà chưa có distro nào thì `--list` cũng trả lỗi; khi đó danh sách là rỗng (không phải "chưa cài WSL").
      // G6-02: CHỈ khi WSL nói rõ là chưa có distro (mã lỗi WSL không dịch theo ngôn ngữ); lỗi khác/hết giờ vẫn là lỗi.
      if (noDistros(r)) return [];
      throw new Error(`WSL_UNAVAILABLE: ${r.err || r.out}`.trim());
    }
    return r.out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  }

  // D-104: WSL đã cài chưa (máy mới có thể chưa có; cài WSL cần quyền quản trị, là việc của Owner).
  async available() { return (await this.wslState()) !== "not_enabled"; }
  // V1.3: phân biệt "máy chưa bật WSL" với "WSL có nhưng chưa có distro nào" (khi đó `wsl --list` cũng trả lỗi).
  // --version (WSL bản Store) thoát 0 khi WSL đã bật; bản WSL cũ không có --version thì dựa vào --list.
  // Trả "ready" | "no_distros" | "not_enabled" | "error" (G6-02: WSL có nhưng liệt kê lỗi/hết giờ: không coi là rỗng).
  async wslState() {
    const l = await this.run(["--list", "--quiet"], { timeoutMs: 30000 }).catch(() => ({ code: -1, out: "", err: "" }));
    if (l.code === 0) return String(l.out ?? "").trim() ? "ready" : "no_distros";
    if (noDistros(l)) return "no_distros";
    // G6-02 (lần 2): "chưa bật" chỉ khi có tín hiệu xác nhận (không có wsl.exe, hoặc WSL báo chưa cài); mọi lỗi khác là "error".
    return wslNotEnabled(l) ? "not_enabled" : "error";
  }

  // D-104: cài ba CLI bằng trình cài chính thức (seatdefs/wsl.json), dưới user ghế, không root. Script đi qua stdin.
  // Claude nhận số bản ghim; Codex và agy: trình cài chỉ có bản mới nhất, app ghi lại bản thật và cảnh báo nếu lệch bản ghim.
  // V1.2-D: claudeVersion "latest" khi Owner bấm "Cập nhật CLI"; mặc định là bản ghim (lúc tạo máy).
  cliScript({ claudeVersion } = {}) {
    const c = this.defs.clis;
    const ok = (u) => /^https:\/\/[a-z0-9.-]+\/[A-Za-z0-9._/-]+$/.test(u) ? u : (() => { throw new Error("CLI_URL"); })();
    const want = claudeVersion ?? c.anthropic.pinned;
    const ver = want === "latest" || /^[0-9.]+$/.test(want) ? want : "";
    return [
      "set -u", "export PATH=$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin", "cd ~",
      `curl -fsSL ${ok(c.anthropic.install)} -o /tmp/i-claude.sh && /usr/bin/timeout 600 bash /tmp/i-claude.sh ${ver} </dev/null >/dev/null 2>&1; echo "RC_claude=$?"`,
      `curl -fsSL ${ok(c.openai.install)} -o /tmp/i-codex.sh && CODEX_NON_INTERACTIVE=1 /usr/bin/timeout 600 sh /tmp/i-codex.sh </dev/null >/dev/null 2>&1; echo "RC_codex=$?"`,
      `curl -fsSL ${ok(c.google.install)} -o /tmp/i-agy.sh && /usr/bin/timeout 600 bash /tmp/i-agy.sh </dev/null >/dev/null 2>&1; echo "RC_agy=$?"`,
      "rm -f /tmp/i-*.sh",
      'for c in claude codex agy; do echo "VER_$c=$(/usr/bin/timeout 30 $HOME/.local/bin/$c --version </dev/null 2>/dev/null | head -1)"; done',
    ].join("\n") + "\n";
  }
  async installClis(name, opts = {}) {
    if (!NAME_RE.test(name)) throw new Error("DISTRO_NAME");
    const r = await this.run(["-d", name, "-u", SEAT_USER, "--cd", "~", "-e", "bash", "-s"], { input: this.cliScript(opts), timeoutMs: 2400000 });
    if (opts.withRc) return { clis: this.#parseVersions(r.out, false), rc: Object.fromEntries([...String(r.out ?? "").matchAll(/^RC_([a-z]+)=(\d+)\s*$/gm)].map((m) => [m[1], Number(m[2])])), code: r.code };
    return this.#parseVersions(r.out, true);
  }
  #parseVersions(out, strict) {
    const kv = {}; for (const line of String(out ?? "").split(/\r?\n/)) { const m = line.match(/^(VER_[a-z]+)=(.*)$/); if (m) kv[m[1]] = m[2].trim(); }
    const pins = { claude: this.defs.clis.anthropic.pinned, codex: this.defs.clis.openai.pinned, agy: this.defs.clis.google.pinned };
    const clis = Object.entries(pins).map(([bin, pinned]) => {
      const got = (kv[`VER_${bin}`] ?? "").match(/\d+\.\d+\.\d+/)?.[0] ?? null;
      return { bin, pinned, installed: got, ok: !!got, pinned_match: got === pinned };
    });
    if (strict && !clis.every((x) => x.ok)) throw new Error(`CLI_INSTALL_FAILED: ${clis.filter((x) => !x.ok).map((x) => x.bin).join(", ")}`);
    return clis;
  }
  // V1.2-D: chính sách phiên bản CLI.
  // - Bản "đã thử" = pinned trong seatdefs; bản "đã nhận" = bản Owner chấp nhận lần cuối (lúc tạo máy hoặc bấm Cập nhật), ghi trong sổ.
  // - Không tự cập nhật ngầm: Claude tắt auto-updater; máy chủ cập nhật của agy (run.app) và nguồn GitHub của Codex bị proxy ghế chặn.
  // - cliStatus đọc bản đang cài (chỉ --version, không mạng ra ngoài do app) và báo lệch so với bản đã nhận ("đổi ngầm").
  async cliStatus(name, { signal } = {}) {
    if (!this.owns(name)) throw new Error("NOT_OWNED");
    // G5-11: chạy --version trong namespace mạng rỗng (unshare -n, không có mạng nào) dưới user ghế, có thời hạn;
    // binary do seat sửa được nên chỉ tin con số in ra, không cho nó mạng.
    const cliVerCmd = 'cd "$HOME" || exit 1; for c in claude codex agy; do b="$HOME/.local/bin/$c"; '
      + 'if [ -e "$b" ] || [ -L "$b" ]; then v=$(/usr/bin/timeout -k 5 30 "$b" --version </dev/null 2>/dev/null); '
      + 'rc=$?; echo "HAS_$c=1"; echo "RC_$c=$rc"; echo "VER_$c=$(printf "%s\\n" "$v" | head -1)"; '
      + 'else echo "HAS_$c=0"; echo "VER_$c="; fi; done; echo VER_END=1';
    const r = await this.run([
      "-d", name, "-u", "root", "-e", "/usr/bin/unshare", "-n", "--", "/usr/bin/setpriv",
      `--reuid=${SEAT_USER}`, `--regid=${SEAT_USER}`, "--init-groups", "--reset-env", "--",
      "/bin/sh", "-c", cliVerCmd,
    ], { timeoutMs: 120000, ...(signal ? { signal } : {}) });
    // G5-12 (lần 4): lệnh đọc hỏng (unshare/setpriv/cd lỗi, hết giờ) thì báo lỗi, không coi là "chưa cài". CLI riêng lẻ thiếu vẫn hiện trống.
    if (r.code !== 0 || !/^VER_END=1$/m.test(String(r.out ?? ""))) throw new Error(`CLI_STATUS_FAILED: khong doc duoc phien ban (ma ${r.code}) ${String(r.err ?? "").slice(0, 120)}`.trim());
    // G5-12 (lần 5): mã thoát riêng của từng --version. CLI có mặt mà lệnh lỗi/hết giờ là lỗi đọc thật; CLI vắng thì hiện "chưa cài".
    const outS = String(r.out ?? "");
    // V1.3 (G5-12): symlink đứt tính là "có mặt" (lỗi chạy, không phải "chưa cài"); thoát 0 mà không in số phiên bản cũng là lỗi đọc.
    const has = (c) => new RegExp(`^HAS_${c}=1$`, "m").test(outS);
    const verOk = (c) => /\d+\.\d+\.\d+/.test(outS.match(new RegExp(`^VER_${c}=(.*)$`, "m"))?.[1] ?? "");
    const bad = ["claude", "codex", "agy"].filter((c) => has(c) && (!new RegExp(`^RC_${c}=0$`, "m").test(outS) || !verOk(c)));
    if (bad.length) throw new Error(`CLI_STATUS_FAILED: lenh --version loi, het gio hoac khong in phien ban: ${bad.map((c) => `${c} rc=${outS.match(new RegExp(`^RC_${c}=(\\d+)$`, "m"))?.[1] ?? "?"}`).join(", ")}`);
    const live = this.#parseVersions(r.out, false);
    const rec = this.#registry().distros[name] ?? {};
    const accepted = new Map((rec.clis ?? []).map((c) => [c.bin, c.installed]));
    return { accepted_at: rec.clis_accepted_at ?? rec.created_at ?? null, history: (rec.clis_history ?? []).slice(-10),
      clis: live.map((c) => ({ ...c, accepted: accepted.get(c.bin) ?? null, drift: !!c.installed && accepted.has(c.bin) && accepted.get(c.bin) !== c.installed })) };
  }
  async cliDrift(name) {
    if (!this.owns(name)) throw new Error("NOT_OWNED");
    const script = cliDriftScript(this.defs);
    const rec = await this.#assertIdentity(name);
    const tag = randomBytes(8).toString("hex");
    if (!TAG_RE.test(tag)) throw new Error("CLI_DRIFT_FAILED: invalid tag");
    let r;
    try {
      try {
        r = await this.run(
          ["-d", name, "-u", "root", "--cd", "/", "-e", "/bin/sh", "-c", script, "sh", rec.distro_id, rec.fs_uuid, tag],
          { timeoutMs: 310000 },
        );
      } catch (error) {
        throw new Error(`CLI_DRIFT_FAILED: ${error?.message ?? error}`);
      }
    } finally {
      try {
        if (await cgroupCleanup(this.run, name, tag) === "left") {
          this.log({ level: "warn", source: "cli-drift", msg: `${name} ${tag}: cgroupCleanup LEFT` });
        }
      } catch {
        // Lop don du phong; khong che loi goc cua probe.
      }
    }
    if (/^PROBE_CG=LEFT\r?$/m.test(String(r?.out ?? ""))) {
      this.log({ level: "warn", source: "cli-drift", msg: `${name} ${tag}: PROBE_CG=LEFT` });
    }
    return parseCliDrift(parseCliDriftStream(r, this.defs), this.defs);
  }
  // A1-10 + B2-12: chép CLI đã cài trong home seat (hoặc liên kết bản hệ thống do root giữ) sang /opt/ao-cli, không tải mạng.
  async checkSharedClis(name, { provider = null, requireVersionMatch = true, timeoutMs = 60000, signal } = {}) {
    if (!NAME_RE.test(name ?? "")) throw new Error("DISTRO_NAME");
    const bin = provider ? SHARED_CLI_BINS[provider] : null;
    if (provider && !bin) throw new Error("SHARED_CLI_PROVIDER");
    const wanted = bin ? [bin] : [...SHARED_CLI_LIST];
    const r = await this.run(
      ["-d", name, "-u", "root", "--cd", "/", "-e", "/usr/bin/env", "-i", "/usr/bin/python3", "-I", "-S", "-c",
        SHARED_CLI_PY, "check", ...(bin ? [bin] : [])],
      { timeoutMs, ...(signal ? { signal } : {}) },
    );
    return parseSharedCliResult(r, wanted, { requireVersionMatch });
  }
  async syncSharedClis(name, { allowMissingSeat = false, timeoutMs = 180000 } = {}) {
    if (!NAME_RE.test(name ?? "")) throw new Error("DISTRO_NAME");
    const r = await this.run(
      ["-d", name, "-u", "root", "--cd", "/", "-e", "/usr/bin/env", "-i", "/usr/bin/python3", "-I", "-S", "-c",
        SHARED_CLI_PY, "sync"],
      { timeoutMs },
    );
    const parsed = parseSharedCliResult(r, [...SHARED_CLI_LIST]);
    if (!parsed.parsed) throw new Error(`SHARED_CLI_SYNC_FAILED: khong doc duoc ket qua dong bo /opt/ao-cli (ma ${r?.code ?? "?"})`);
    const failed = parsed.clis.filter((c) => !c.ok && !(allowMissingSeat && c.reason === "missing_seat"));
    if (failed.length) {
      throw new Error(`SHARED_CLI_SYNC_FAILED: ${failed.map((c) => `${c.bin}:${c.reason || "loi"}`).join(", ")}`);
    }
    return { ...parsed, ok: allowMissingSeat ? failed.length === 0 : parsed.ok };
  }
  async updateClis(name, { onStep = () => {} } = {}) {
    if (!this.owns(name)) throw new Error("NOT_OWNED");
    let from = null, to = null;
    const note = (ok, why) => { const reg = this.#registry(); const rec = reg.distros[name]; rec.clis_history = [...(rec.clis_history ?? []), { at: new Date().toISOString(), from, to, ok, ...(why ? { why } : {}) }].slice(-20); return { reg, rec }; };
    // G5-12 (lần 2): trình cài hay lần kiểm ném lỗi cũng ghi lần thử hỏng vào lịch sử.
    const guard = async (fn, what) => { try { return await fn(); } catch (e) { const { reg } = note(false, `${what}: ${String(e.message ?? e).slice(0, 200)}`); this.#save(reg); throw e; } };
    // G5-12 (lần 3): lỗi khi đọc phiên bản trước cập nhật cũng ghi (from = null: chưa biết).
    const before = await guard(() => this.cliStatus(name), "doc phien ban truoc cap nhat loi");
    from = Object.fromEntries(before.clis.map((c) => [c.bin, c.installed]));
    onStep("Cai ban moi nhat bang trinh cai chinh thuc");
    const inst = await guard(() => this.installClis(name, { claudeVersion: "latest", withRc: true }), "trinh cai loi");
    const clis = inst.clis;
    to = Object.fromEntries(clis.map((c) => [c.bin, c.installed]));
    // G5-12: trình cài phải thoát 0 cả ba và cả ba in được phiên bản; không thì ghi lần thử hỏng, giữ nguyên bản đã nhận.
    const badRc = ["claude", "codex", "agy"].filter((b) => inst.rc[b] !== 0);
    if (inst.code !== 0 || badRc.length || !clis.every((c) => c.ok)) {
      const why = `trinh cai loi: ${[...badRc.map((b) => `${b} rc=${inst.rc[b] ?? "?"}`), ...clis.filter((c) => !c.ok).map((c) => `${c.bin} khong in phien ban`)].join(", ") || `exit ${inst.code}`}`;
      const { reg } = note(false, why); this.#save(reg);
      throw new Error(`CLI_UPDATE_FAILED: ${why}`);
    }
    onStep("Cap nhat CLI dung chung (/opt/ao-cli)");
    await guard(() => this.syncSharedClis(name), "dong bo CLI dung chung loi");
    onStep("Kiem lai may sau khi cap nhat");
    const v = await guard(() => this.verify(name), "kiem may loi");
    // Chỉ đổi mốc "đã nhận" khi cài và kiểm lại đều đạt; kiểm không đạt thì máy mang dấu chưa đạt chuẩn và bảng phiên bản báo lệch.
    const { reg, rec } = note(v.ok, v.ok ? null : "kiem may sau cap nhat khong dat");
    // WO-SEC-1 F4: lỗi riêng của Codex không chặn việc nhận bản Claude và agy mới; Codex giữ bản đã nhận cũ.
    const state = configuredFields(v);
    if (state.configured) {
      const old = (rec.clis ?? []).filter((c) => c.bin === "codex");
      rec.clis = clis.flatMap((c) => (c.bin !== "codex" || state.codex_ok ? [c] : old));
      rec.clis_accepted_at = new Date().toISOString();
    }
    Object.assign(rec, state); this.#save(reg);
    return { ok: v.ok, clis, checks: v.checks, warnings: v.warnings ?? [] };
  }

  // Tạo distro công ty. imagePath do Owner/installer cung cấp; phải khớp SHA-256 ghim.
  // D-104: onStep(tên bước) để UI hiện tiến độ; withClis cài luôn ba CLI trước khi kiểm.
  async create({ name, company, imagePath, installDir, onStep = () => {}, withClis = false }) {
    if (!NAME_RE.test(name)) throw new Error("DISTRO_NAME: ten phai dang orch-<chu thuong, so, ->");
    if (!company || typeof company !== "string") throw new Error("COMPANY_REQUIRED");
    if (!existsSync(imagePath)) throw new Error("IMAGE_MISSING");
    onStep("Kiem SHA-256 file Ubuntu");
    const got = await sha256File(imagePath);
    if (got !== this.defs.image.sha256) throw new Error(`IMAGE_HASH: ${got} khac ban ghim`);
    if ((await this.registered()).includes(name)) throw new Error("DISTRO_EXISTS");
    mkdirSync(installDir, { recursive: true });
    onStep("Tao may (wsl --import)");
    let r = await this.run(["--import", name, installDir, imagePath, "--version", "2"], { timeoutMs: 600000 });
    if (r.code !== 0) throw new Error(`IMPORT_FAILED: ${r.err || r.out}`.trim());
    this.#mutate((reg) => { reg.distros[name] = { company, install_dir: installDir, image_sha256: got, created_at: new Date().toISOString(), configured: false, id_scheme: 2 }; });
    // G4-05: ghi GUID của distro vừa import (sổ WSL), để lúc gỡ đối chiếu đúng máy.
    const lx = (await this.lxss().catch(() => null))?.find((e) => e.name.toLowerCase() === name.toLowerCase() && normPath(e.base_path) === normPath(installDir));
    if (lx) this.#patch(name, { wsl_guid: lx.guid, guid_source: "created" });
    // Cấu hình bằng root: wsl.conf chuẩn, user ghế không sudo, gói cho sandbox. Nội dung đi qua stdin, không ghép vào lệnh.
    onStep("Ap cau hinh an toan (wsl.conf, user ghe, managed settings)");
    r = await this.run(["-d", name, "-u", "root", "-e", "sh", "-c", "cat > /etc/wsl.conf"], { input: WSL_CONF });
    if (r.code !== 0) throw new Error(`CONFIG_FAILED: ${r.err}`);
    r = await this.run(["-d", name, "-u", "root", "-e", "sh", "-c", `set -e
id ${SEAT_USER} >/dev/null 2>&1 || useradd -m -s /bin/bash ${SEAT_USER}
chmod 700 /home/${SEAT_USER}
install -d -o ${SEAT_USER} -g ${SEAT_USER} -m 700 /home/${SEAT_USER}/work
${SET_UP_WO_TEST_USER}`]);
    if (r.code !== 0) throw new Error(`USER_FAILED: ${r.err}`);
    // G5-22: dấu định danh trong máy, ghi lúc tạo.
    // G5-25/27 (lần 6): ghi mã chờ vào sổ TRƯỚC khi ghi dấu (gián đoạn giữa chừng thì lần nhận quản lý sau nhận ra dấu của chính app);
    // bắt buộc đọc được UUID ổ ext4 hợp lệ.
    // V1.3 (G5-27/28): id_scheme 2 ghi ngay lúc tạo bản ghi; đọc UUID ổ TRƯỚC, lưu cùng mã chờ (pending_id) rồi mới ghi dấu.
    // G6 (G5-28): chỉ ghi mã chờ và dấu khi đã có GUID (đối chiếu đúng tên + BasePath ở sổ WSL); không có thì dừng, định danh để dở
    // (bản ghi id_scheme 2, chưa có dấu) và Owner bấm "Nhận quản lý" để hoàn tất. Không bao giờ ghi mã chờ với GUID null.
    if (!lx?.guid) throw new Error("DISTRO_IDENTITY: khong doc duoc ma GUID cua may vua tao trong so WSL; bam \"Nhan quan ly may nay\" de hoan tat");
    { const pre = await this.#identity(name);
      if (!UUID_RE.test(pre.fs_uuid ?? "")) throw new Error("DISTRO_IDENTITY: khong doc duoc UUID o ext4 hop le trong may");
      if (pre.distro_id) throw new Error("DISTRO_IDENTITY: may vua tao da co dau dinh danh la");
      const id = randomUUID(); this.#patch(name, { pending_id: { distro_id: id, fs_uuid: pre.fs_uuid, wsl_guid: lx.guid } });
      const idn = await this.#writeMarker(name, id);
      if (idn.fs_uuid !== pre.fs_uuid) throw new Error("DISTRO_IDENTITY: UUID o ext4 doi trong luc ghi dau");
      this.#mutate((reg) => { const r = reg.distros[name]; Object.assign(r, { distro_id: id, fs_uuid: pre.fs_uuid }); delete r.pending_id; }); }
    r = await this.applyManaged(name);
    if (r.code !== 0) throw new Error(`MANAGED_FAILED: ${r.err}`);
    await this.applyAgyRule(name);
    onStep("Cai goi he thong (bubblewrap, socat, curl)");
    const pkgs = this.defs.apt_packages.filter((p) => /^[a-z0-9.+-]+$/.test(p)).join(" ");
    r = await this.run(["-d", name, "-u", "root", "-e", "sh", "-c", `DEBIAN_FRONTEND=noninteractive apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ${pkgs} >/dev/null`], { timeoutMs: 900000 });
    if (r.code !== 0) throw new Error(`APT_FAILED: ${r.err.slice(-300)}`);
    let clis = null;
    if (withClis) {
      onStep("Cai Claude, Codex, Antigravity (trinh cai chinh thuc)");
      clis = await this.installClis(name);
      this.#patch(name, { clis, clis_accepted_at: new Date().toISOString() });
      onStep("Cai CLI dung chung (/opt/ao-cli)");
      await this.syncSharedClis(name);
    }
    onStep("Khoi dong lai may va kiem an toan");
    await this.run(["--terminate", name], { timeoutMs: 60000 });
    const v = await this.verify(name);
    this.#patch(name, configuredFields(v));
    return clis ? { ...v, clis } : v;
  }

  // Kiểm chỉ đọc. Khởi động distro nếu đang dừng (để lệnh boot che /mnt/wsl chạy như thật).
  // Ghi cấu hình do root giữ của Claude và Codex. Nội dung qua stdin, không ghép vào lệnh.
  async applyManaged(name) {
    const servers = managedMcp(this.mcpLines(name));
    let r = await this.run(["-d", name, "-u", "root", "-e", "sh", "-c", writeRootFile(CLAUDE_MANAGED_PATH)], { input: claudeManaged(CLAUDE_MANAGED, servers) });
    if (r.code !== 0) return r;
    r = await this.run(["-d", name, "-u", "root", "-e", "sh", "-c", writeRootFile(CODEX_SYS_CONFIG_PATH)], { input: CODEX_SYS_CONFIG });
    if (r.code !== 0) return r;
    return this.run(["-d", name, "-u", "root", "-e", "sh", "-c", writeRootFile(CODEX_REQUIREMENTS_PATH)], { input: codexRequirements(CODEX_REQUIREMENTS, servers) });
  }

  // V16-s E3: ghi GEMINI.md dưới quyền ghế, không bao giờ bằng root (symlink trong home có thể dẫn đi nơi khác).
  // Chỉ là mặc định cho ghế chat agy: ghi hỏng thì ghi nhật ký, không làm hỏng việc tạo, cập nhật máy hay mở ghế.
  #userOf(name, account) {
    const acct = normalizeAccount(account, name);
    return acct?.isManaged ? acct.linux_user : SEAT_USER;
  }
  async applyAgyRule(name, account = null) { return this.#writeAgyRule(name, AGY_RULE_WRITE, this.#userOf(name, account)); }
  // Lúc mở ghế agy: chỉ tạo tệp khi chưa có, rồi kiểm lại và trả cảnh báo (nếu còn) cho giao diện.
  async ensureAgyRule(name, account = null) {
    const user = this.#userOf(name, account);
    await this.#writeAgyRule(name, AGY_RULE_CREATE, user);
    return this.#agyRuleWarnings(name, this.run, user);
  }
  async #writeAgyRule(name, script, user = SEAT_USER) {
    let ok = false;
    try {
      const r = await this.run(["-d", name, "-u", user, "-e", "sh", "-c", script],
        { input: RULE_GEMINI, timeoutMs: 15000 });
      ok = r?.code === 0;
    } catch {
      // Coi như ghi hỏng.
    }
    if (!ok) this.log({ level: "warn", msg: `${name}: khong ghi duoc GEMINI.md (luat tra loi cua Antigravity)` });
    return ok;
  }

  // V16-s C5: kiểm chỉ đọc; thiếu, lệch hay không kiểm được chỉ thành cảnh báo, không khóa ghế.
  async #agyRuleWarnings(name, run = this.run, user = SEAT_USER) {
    try {
      const r = await run(["-d", name, "-u", user, "-e", "sh", "-c", AGY_RULE_CHECK], { timeoutMs: 15000 });
      if (r?.code === 0 && parseProbe(String(r.out ?? "")).AGY_RULE === AGY_RULE_SHA) return [];
    } catch (error) {
      if (error.message === "VERIFY_STOPPED") throw error;
      // Không kiểm được thì báo như lệch.
    }
    this.log({ level: "warn", msg: `${name}: ${AGY_RULE_WARNING}` });
    return [AGY_RULE_WARNING];
  }

  // D-101: ghi lại cấu hình chuẩn (wsl.conf, managed Claude, cấu hình hệ thống Codex) cho distro app đã tạo, khởi động lại distro
  // (wsl --terminate đúng distro này, không shutdown cả WSL), rồi kiểm. Không đụng dữ liệu, đăng nhập hay thư mục làm việc của ghế.
  // V16-GOP G18: distro đã có định danh lưu phải kiểm định danh trước khi ghi cấu hình và ngay trước khi dừng.
  async reconfigure(name, { onTerminated } = {}) {
    if (!NAME_RE.test(name)) throw new Error("DISTRO_NAME");
    if (!this.owns(name)) throw new Error("NOT_OWNED");
    const initial = this.#registry().distros[name];
    const mustVerify = hasSavedIdentity(initial);
    const verifyIdentityStep = async () => {
      const rec = this.#registry().distros[name];
      if (!rec) throw new Error("NOT_OWNED");
      if (mustVerify || hasSavedIdentity(rec)) await this.#assertIdentity(name);
    };
    await verifyIdentityStep();
    let r = await this.run(["-d", name, "-u", "root", "-e", "sh", "-c", "cat > /etc/wsl.conf"], { input: WSL_CONF });
    if (r.code !== 0) throw new Error(`CONFIG_FAILED: ${r.err}`);
    r = await this.applyManaged(name);
    if (r.code !== 0) throw new Error(`MANAGED_FAILED: ${r.err}`);
    await this.applyAgyRule(name);
    // A2-10: lỗi đồng bộ CLI dùng chung báo riêng, không che bước khởi động lại và dọn phiên kẹt của máy.
    let sharedCliError = null;
    try {
      await this.syncSharedClis(name, { allowMissingSeat: true });
    } catch (error) {
      sharedCliError = String(error?.message ?? error);
      this.log({ level: "warn", msg: `${name}: dong bo CLI dung chung (/opt/ao-cli) loi: ${sharedCliError}` });
    }
    await verifyIdentityStep();
    const term = await this.run(["--terminate", name], { timeoutMs: 60000 });
    const terminated = term?.code === 0;
    if (terminated) onTerminated?.();
    const v = await this.verify(name);
    this.#patch(name, configuredFields(v));
    const sharedWarn = sharedCliError
      ? `Chưa đồng bộ được bộ lệnh dùng chung cho tài khoản phụ (${sharedCliError}); máy vẫn đã khởi động lại và dọn phiên kẹt.`
      : null;
    const warnings = [...(v.warnings ?? []), ...(sharedWarn ? [sharedWarn] : [])];
    return {
      ...v,
      warnings,
      terminated,
      shared_cli_ok: !sharedCliError,
      ...(sharedCliError ? { shared_cli_error: sharedCliError } : {}),
    };
  }

  async #runCodexPromptInput(name, promptTimeoutMs, signal, account = null) {
    const ac = new AbortController();
    const given = Promise.withResolvers();
    const cancel = () => { ac.abort(); given.resolve({ code: -1, out: "", err: "" }); };
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();
    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => {
        ac.abort();
        resolve({ code: 124, out: "", err: "", timedOut: true });
      }, promptTimeoutMs);
      timer.unref?.();
    });
    const targetUser = account ? account.linux_user : SEAT_USER;
    const targetHome = `/home/${targetUser}`;
    const targetCwd = account && account.linux_user !== SEAT_USER ? "/" : WORKDIR;
    const promptPath = targetUser === SEAT_USER
      ? `${targetHome}/.local/bin:/usr/local/bin:/usr/bin:/bin`
      : `${SHARED_CLI_BIN}:/usr/local/bin:/usr/bin:/bin`;
    const promptArgs = buildCodexPromptInputArgs(account);
    try {
      const runPromise = Promise.resolve()
        .then(() => this.run(
          ["-d", name, "-u", targetUser, "--cd", targetCwd, "-e",
            "/usr/bin/env", "-i", `HOME=${targetHome}`, `USER=${targetUser}`,
            `LOGNAME=${targetUser}`, `PATH=${promptPath}`, "LANG=C.UTF-8", ...promptArgs],
          { timeoutMs: promptTimeoutMs, signal: ac.signal },
        ))
        .catch(() => ({ code: -1, out: "", err: "" }));
      return await Promise.race([runPromise, timeout, given.promise]);
    } finally {
      signal?.removeEventListener("abort", cancel);
      clearTimeout(timer);
    }
  }

  // signal: bỏ dở lượt kiểm để nhường máy; khi đó ném VERIFY_STOPPED chứ không trả kết quả nửa chừng.
  // account (A20-a): tùy chọn; bỏ qua thì giữ nguyên hành vi seat mặc định.
  async verify(name, { promptTimeoutMs = CODEX_PROMPT_INPUT_TIMEOUT_MS, signal, account = null } = {}) {
    if (!NAME_RE.test(name)) throw new Error("DISTRO_NAME");
    const acct = normalizeAccount(account, name);
    const stopped = () => { if (signal?.aborted) throw new Error("VERIFY_STOPPED"); };
    // Mọi lệnh kiểm đều nhường ngay khi bị hủy, kể cả khi chính lệnh đó treo.
    const given = signal && new Promise((resolve) => {
      if (signal.aborted) resolve();
      else signal.addEventListener("abort", () => resolve(), { once: true });
    });
    const probe = async (args, options) => {
      const work = this.run(args, { ...options, ...(signal ? { signal } : {}) });
      const result = await (given ? Promise.race([work, given]) : work).catch((error) => { stopped(); throw error; });
      stopped();
      return result;
    };
    if (acct && acct.distro_identity !== undefined) {
      const idCheck = await this.checkIdentity(name);
      stopped();
      if (!idCheck.ok || idCheck.identity !== acct.distro_identity) {
        throw Object.assign(
          new HttpError(409, "ACCOUNT_IDENTITY_MISMATCH: dinh danh may cong ty khong khop tai khoan"),
          { code: "ACCOUNT_IDENTITY_MISMATCH" },
        );
      }
    }
    const targetUser = acct ? acct.linux_user : SEAT_USER;
    const probeScript = acct?.isManaged ? buildProbe(acct.linux_user) : PROBE;
    const r = await probe(["-d", name, "-u", "root", "-e", "sh", "-c", probeScript], { timeoutMs: 60000 });
    if (r.code !== 0) {
      return { ok: false, non_codex_ok: false, codex_ok: false, checks: [{ name: "Chay lenh kiem trong distro", ok: false }], error: r.err };
    }
    const v = evaluateProbe(parseProbe(r.out), { ...(acct ? { account: acct } : {}), servers: managedMcp(this.mcpLines(name)) });
    const foreign = v.checks.find((c) => c.name === WORKCFG_CHECK && !c.ok);
    if (foreign) {
      try {
        const where = await probe(["-d", name, "-u", SEAT_USER, "--cd", "/", "-e", "/bin/sh", "-c", WORKCFG_WHERE], { timeoutMs: 15000 });
        const detail = where?.code === 0 ? workcfgPaths(where.out, this.redact) : "";
        if (detail) foreign.detail = detail;
      } catch { /* chỉ mất phần nêu tên */ }
    }
    // V-06 (WO-SEC-1 vòng 2, R8): đọc đầu ra thật của `codex debug prompt-input x` dưới quyền user mục tiêu, không kèm cờ, hạn 60 giây.
    const promptRes = await this.#runCodexPromptInput(name, promptTimeoutMs, signal, acct);
    stopped();
    const promptEval = evaluateCodexPromptInput(promptRes);
    const promptCheck = { name: CODEX_CHECK_NAMES.prompt, ok: promptEval.ok };
    // G3 P0-2 / A20-b: kiểm hiệu lực thật qua wrapper (seat giữ nguyên; ao-a-* chạy trong CLONE_NEWNS + /run/ao-ws/<tag>).
    const effTag = newTag();
    const effArgs = wrapperArgs({
      distro: name, tag: effTag, argv: ["/bin/sh", "-c", EFFECTIVE_SCRIPT], cols: 0, rows: 0,
      limits: { memory_mb: 256, pids: 32, cpu_percent: 50 },
      ...(acct?.isManaged ? { account: acct, wsMode: "empty" } : {}),
    });
    const e = await probe(effArgs, { timeoutMs: 60000 });
    const effOpts = acct
      ? { account: acct, ...(acct.isManaged ? { expectedCwd: `${WS_MOUNT_ROOT}/${effTag}`, expectedTag: effTag } : {}) }
      : undefined;
    const ev = evaluateEffective(e?.code === 0 ? parseProbe(e.out ?? "") : {}, effOpts);
    const warnings = await this.#agyRuleWarnings(name, probe, targetUser);
    stopped();
    let sharedCheck = null;
    if (acct?.isManaged) {
      const shared = await this.checkSharedClis(name, { provider: acct.provider ?? null }).catch(() => ({ ok: false, clis: [] }));
      stopped();
      sharedCheck = { name: "CLI dung chung (/opt/ao-cli) dung chu root, chi doc va khop phien ban", ok: Boolean(shared?.ok) };
    }
    const sharedOk = sharedCheck ? sharedCheck.ok : true;
    return {
      ok: v.ok && promptCheck.ok && ev.ok && sharedOk,
      non_codex_ok: v.non_codex_ok && ev.ok && sharedOk,
      codex_ok: v.codex_ok && promptCheck.ok && (acct?.provider === "openai" ? sharedOk : true),
      checks: [...v.checks, promptCheck, ...ev.checks, ...(sharedCheck ? [sharedCheck] : [])],
      warnings,
    };
  }

  // Xóa vĩnh viễn distro (mọi dữ liệu và đăng nhập trong đó). Chỉ distro app đã tạo; người gọi phải truyền confirm = tên.
  async remove(name, { confirm, onUnregistered } = {}) {
    if (!this.owns(name)) throw new Error("NOT_OWNED: app khong tao distro nay");
    if (confirm !== name) throw new Error("CONFIRM_REQUIRED");
    // G4-05: chỉ gỡ khi distro mang tên này trong sổ WSL đúng là distro app đã tạo: BasePath trùng thư mục cài app ghi lại
    // (và GUID trùng nếu app đã ghi). Sổ app cũ, tên bị tạo lại bằng tay ở nơi khác, hay không đọc được sổ WSL: từ chối.
    // G5-08: bắt buộc có GUID đã xác minh (ghi lúc tạo, hoặc lúc kiểm máy đạt). Sổ WSL đọc ngay trước khi gỡ; lệnh gỡ của WSL
    // chỉ nhận tên nên còn khoảng rất ngắn giữa lần đọc và lệnh gỡ (ghi trong giới hạn đã biết).
    const rec = this.#registry().distros[name];
    // G5-08: máy tạo trước V1.2 không có GUID ghi lúc tạo; app không tự xác lập khi kiểm máy. Owner bấm "Nhận quản lý" (adopt) trước.
    // G6 (G5-27): MỌI lượt gỡ đòi định danh đầy đủ (GUID, dấu trong máy, UUID ổ, không còn mã chờ). Bản ghi dở dang (kể cả bản V1.2 bị
    // ngắt ngay sau khi lưu GUID, chưa có id_scheme/dấu) và máy tạo trước V1.2: Owner bấm "Nhận quản lý" trước.
    if (!rec?.wsl_guid) throw new Error("DISTRO_IDENTITY: chua co ma (GUID) cua may nay (may tao truoc V1.2, hoac luc tao khong doc duoc so WSL); bam \"Nhan quan ly may nay\" truoc roi go; chua go gi");
    if (!identityComplete(rec)) throw new Error("DISTRO_IDENTITY: dinh danh may chua hoan tat (tao hoac nhan quan ly bi gian doan); bam \"Nhan quan ly may nay\" de hoan tat; chua go gi");
    const all = await this.lxss();
    if (!all) throw new Error("DISTRO_IDENTITY: khong doc duoc so WSL cua Windows; chua go gi");
    const hit = all.filter((e) => e.name.toLowerCase() === name.toLowerCase());
    if (hit.length !== 1 || !rec?.install_dir || normPath(hit[0].base_path) !== normPath(rec.install_dir) || rec.wsl_guid !== hit[0].guid)
      throw new Error("DISTRO_IDENTITY: may mang ten nay khong phai may app da tao (thu muc hoac ma khac); chua go gi");
    // G5-22: máy có dấu định danh app ghi bên trong (tạo hoặc nhận quản lý từ bản này) thì dấu đó và định danh ổ ext4 phải khớp.
    // G5-27 (lần 6): bản ghi theo luồng mới (có một trong hai, hoặc id_scheme 2) phải có ĐỦ dấu và UUID; thiếu một là từ chối.
    // V1.3 (G5-27): bản ghi đang chờ định danh (tạo/nhận bị gián đoạn) không gỡ được; Owner bấm "Nhận quản lý" để hoàn tất.
    { const idn = await this.#identity(name);
      if (idn.distro_id !== rec.distro_id || idn.fs_uuid !== rec.fs_uuid)
        throw new Error("DISTRO_IDENTITY: dau dinh danh ben trong may khac so app (may da bi thay); chua go gi"); }
    // G5-26 (lần 6): đọc lại sổ WSL ngay trước lệnh gỡ (sau phép kiểm trong máy); GUID hoặc thư mục đổi thì dừng.
    const again = await this.lxss().catch(() => null);
    const h2 = (again ?? []).filter((e) => e.name.toLowerCase() === name.toLowerCase());
    if (!again || h2.length !== 1 || h2[0].guid !== rec.wsl_guid || normPath(h2[0].base_path) !== normPath(rec.install_dir))
      throw new Error("DISTRO_IDENTITY: so WSL doi trong luc kiem; chua go gi");
    const distroIdentity = recordedDistroIdentity(rec);
    const r = await this.run(["--unregister", name], { timeoutMs: 120000 });
    if (r.code !== 0) throw new Error(`UNREGISTER_FAILED: ${r.err || r.out}`.trim());
    // L4-02 + A1-13: WSL đã xác nhận gỡ -> giải phóng chốt và dọn metadata đúng định danh distro ngay trước bước lưu sổ.
    if (typeof onUnregistered === "function") onUnregistered({ distro: name, distro_identity: distroIdentity });
    this.#mutate((reg) => { delete reg.distros[name]; });
    return { removed: name };
  }

  // V1.2: "Nhận quản lý" máy tạo trước V1.2 (chưa có GUID ghi lúc tạo). Chỉ khi Owner bấm và gõ đúng tên máy, và ĐỦ mọi căn cứ
  // (G5-22, lần 5: thêm căn cứ nằm BÊN TRONG máy, user ghế không sửa được, và đối chiếu lại ngay trước khi ghi):
  // - sổ WSL có đúng một máy tên đó, BasePath trùng thư mục app ghi lúc tạo;
  // - ổ ext4.vhdx trong thư mục đó sinh ra trong khoảng [-60 phút, +5 phút] quanh created_at (thời điểm Windows ghi);
  // - hệ thống tệp ext4 bên trong máy được tạo trong cùng khoảng đó (ghi trong superblock lúc import, không đổi bằng giờ của Windows);
  // - kiểm máy đạt đủ; đọc lại sổ WSL sau đó vẫn đúng GUID cũ, cùng thư mục;
  // rồi ghi dấu định danh ngẫu nhiên vào máy (root, 600), đọc lại khớp, và ghi sổ trong một bước (chỉ khi sổ vẫn chưa có GUID).
  // Từ đó lệnh gỡ đòi cả GUID, dấu trong máy và UUID ổ ext4 đều khớp.
  async adopt(name, { confirm } = {}) {
    if (!this.owns(name)) throw new Error("NOT_OWNED");
    if (confirm !== name) throw new Error("CONFIRM_MISMATCH: go dung ten may de xac nhan");
    const rec = this.#registry().distros[name];
    // V1.3 (G5-25): nhận quản lý cũng dùng để HOÀN TẤT định danh dở dang (đã có GUID nhưng thiếu dấu/UUID, hoặc còn mã chờ).
    if (identityComplete(rec)) throw new Error("ALREADY_ADOPTED: may nay da co ma (GUID) va dau dinh danh; khong can nhan quan ly");
    // G5-28: mã chờ lưu kèm UUID ổ và GUID đã đối chiếu lúc bắt đầu; tiếp tục thì bắt buộc khớp (mã chờ kiểu cũ chỉ có id).
    const pend = rec.pending_id ?? (rec.pending_distro_id ? { distro_id: rec.pending_distro_id } : null);
    const fail = (why) => { throw new Error(`DISTRO_IDENTITY: khong nhan quan ly: ${why}; chua ghi gi`); };
    const look = async () => {
      const all = await this.lxss().catch(() => null);
      if (!all) fail("khong doc duoc so WSL cua Windows");
      return all.filter((e) => e.name.toLowerCase() === name.toLowerCase());
    };
    const why = [];
    const hit = await look();
    if (hit.length !== 1) why.push(`so WSL co ${hit.length} may ten nay`);
    if (!rec.install_dir) why.push("so app khong ghi thu muc luc tao");
    else if (hit.length === 1 && normPath(hit[0].base_path) !== normPath(rec.install_dir)) why.push("thu muc trong so WSL khac thu muc app ghi luc tao");
    if (hit.length === 1 && rec.wsl_guid && hit[0].guid !== rec.wsl_guid) why.push("ma GUID trong so WSL khac so app");
    if (hit.length === 1 && pend?.wsl_guid && hit[0].guid !== pend.wsl_guid) why.push("ma GUID khac luc bat dau nhan quan ly");
    const created = Date.parse(rec.created_at ?? "");
    const inWin = (t) => t - created >= -60 * 60000 && t - created <= 5 * 60000;
    let born = NaN; try { born = statSync(path.join(rec.install_dir ?? "", "ext4.vhdx")).birthtimeMs; } catch { /* không có ổ đĩa */ }
    if (!inWin(born)) why.push("o dia may khong sinh ra dung luc app tao may (co the da go roi tao lai)");
    if (why.length) fail(why.join("; "));
    const idn = await this.#identity(name).catch((e) => fail(e.message));
    if (!inWin(idn.fs_created)) fail("he thong tep trong may khong tao dung luc app tao may");
    if (!idn.fs_uuid) fail("khong doc duoc UUID o ext4 trong may");
    // G5-25 (lần 6): dấu trong máy trùng mã app đã ghi (lúc tạo mà không đọc được sổ WSL, hoặc lượt nhận trước bị gián đoạn) thì dùng tiếp.
    if (pend?.fs_uuid && idn.fs_uuid !== pend.fs_uuid) fail("UUID o ext4 khac luc bat dau nhan quan ly");
    const own = [rec.distro_id, pend?.distro_id].filter(Boolean);
    if (idn.distro_id && !own.includes(idn.distro_id)) fail("trong may da co dau dinh danh khong co trong so app");
    if (rec.fs_uuid && idn.fs_uuid !== rec.fs_uuid) fail("UUID o ext4 khac so app");
    // G6 (G5-25): lượt tạo bị ngắt có thể dừng TRƯỚC bước cài cấu hình/gói, nên kiểm máy chưa đạt. Với bản ghi app tạo (id_scheme 2
    // hoặc còn mã chờ) vẫn cho hoàn tất định danh; máy giữ configured=false và ghế vẫn bị chặn bởi bước kiểm an toàn trước khi chạy.
    // Owner gỡ máy đó (giờ đã đủ định danh) rồi tạo lại. Máy tạo trước V1.2 (không có căn cứ app tạo) vẫn đòi kiểm máy đạt.
    // G6 lần 2 (G5-25): bản ghi V1.2 bị ngắt sau khi lưu GUID lúc tạo (guid_source "created") cũng là máy app tạo: GUID đó và BasePath
    // vừa được đối chiếu với sổ WSL ở trên.
    const resumable = rec.id_scheme === 2 || !!pend || (rec.guid_source === "created" && !!rec.wsl_guid);
    const v = await this.verify(name);
    if (!v.ok && !resumable) {
      const bad = v.checks.filter((c) => !c.ok);
      try { fail(`kiem may chua dat (${bad.map((c) => c.name).join("; ").slice(0, 200)})`); }
      catch (error) { throw Object.assign(error, { checks: bad }); }
    }
    const again = await look();
    if (again.length !== 1 || again[0].guid !== hit[0].guid || normPath(again[0].base_path) !== normPath(rec.install_dir)) fail("so WSL doi trong luc kiem");
    if (!UUID_RE.test(idn.fs_uuid)) fail("UUID o ext4 trong may khong hop le");
    let id = idn.distro_id;
    if (!id) {
      id = randomUUID();
      const p = { distro_id: id, fs_uuid: idn.fs_uuid, wsl_guid: hit[0].guid };
      if (!this.#mutate((reg) => { const r = reg.distros[name]; if (!r || identityComplete(r) || (r.wsl_guid && r.wsl_guid !== hit[0].guid)) return false; r.pending_id = p; delete r.pending_distro_id; return true; }))
        throw new Error("ALREADY_ADOPTED: so da doi trong luc nhan quan ly; khong ghi");
      const back = await this.#writeMarker(name, id);
      if (back.fs_uuid !== idn.fs_uuid) fail("UUID o ext4 doi trong luc kiem");
    }
    // G5-22 (lần 6): đối chiếu lại sổ WSL sau khi ghi/đọc lại dấu, ngay trước khi ghi sổ app.
    const last = await look();
    if (last.length !== 1 || last[0].guid !== hit[0].guid || normPath(last[0].base_path) !== normPath(rec.install_dir)) fail("so WSL doi trong luc kiem");
    const ok = this.#mutate((reg) => {
      const r = reg.distros[name];
      if (!r || identityComplete(r) || (r.wsl_guid && r.wsl_guid !== hit[0].guid)) return false;
      if (r.wsl_guid) r.identity_completed_at = new Date().toISOString();
      else Object.assign(r, { guid_source: "adopted", adopted_at: new Date().toISOString(), adopted_vhdx_born: new Date(born).toISOString(), adopted_fs_created: new Date(idn.fs_created).toISOString() });
      Object.assign(r, { wsl_guid: hit[0].guid, distro_id: id, fs_uuid: idn.fs_uuid, id_scheme: 2 });
      Object.assign(r, configuredFields(v));
      delete r.pending_id; delete r.pending_distro_id;
      return true;
    });
    if (!ok) throw new Error("ALREADY_ADOPTED: so da doi trong luc nhan quan ly; khong ghi");
    return { adopted: name, wsl_guid: hit[0].guid, configured: configuredFields(v).configured };
  }

  // V1.2-A (AO-02): chép file vào inbox của ghế, dưới user ghế; tên file đi qua argv (không ghép vào chuỗi lệnh), nội dung qua stdin.
  // Không ghi đè: trùng tên thì báo FILE_EXISTS. Giới hạn số file trong inbox.
  async putInboxFile(name, fileName, data) {
    if (!this.owns(name)) throw new Error("NOT_OWNED: app khong tao distro nay");
    // G5-01 (lần 2): ghi bằng Python dưới user ghế (tests/fixtures/inbox-put.py, nhúng base64): đi từ '/' bằng fd thư mục với
    // O_NOFOLLOW, nội dung vào file O_TMPFILE (không có tên nên không bị thay giữa chừng), kiểm cỡ trên chính fd đó, công bố bằng
    // linkat nguyên tử (lỗi nếu tên đã có). App còn xếp hàng các lượt ghi theo máy (app.mjs, lock).
    const r = await this.run(["-d", name, "-u", SEAT_USER, "--cd", "/", "-e", "/usr/bin/python3", "-I", "-S", "-c", INBOX_PUT, "put", INBOX_DIR, fileName, String(MAX_INBOX_FILES), String(data.length)], { input: data, timeoutMs: 120000 });
    const out = String(r.out ?? "").trim();
    if (r.code === 4 || out.endsWith("EXISTS")) throw new Error("FILE_EXISTS: da co file cung ten trong inbox");
    if (r.code === 3 || out.endsWith("FULL")) throw new Error(`INBOX_FULL: inbox da co ${MAX_INBOX_FILES} file`);
    if (r.code === 7 || out.endsWith("SIZE")) throw new Error("INBOX_SIZE_MISMATCH");
    // G5-20 (lần 5): 8 = thư mục inbox bị ghế dời chỗ đúng lúc công bố; helper không gỡ gì (gỡ theo tên trong thư mục của ghế có thể xóa nhầm).
    if (r.code === 10 || out.endsWith("NAME_CHANGED_KEPT")) throw new Error("INBOX_NAME_CHANGED: ten file trong inbox bi doi hoac thay ngay sau khi ghi; app khong xoa gi");
    if (r.code === 8 || out.endsWith("MOVED_KEPT")) throw new Error("INBOX_MOVED: thu muc inbox bi doi cho trong luc ghi; file da ghi nam trong thu muc da bi doi cho (trong may cong ty); app khong xoa gi");
    if (r.code === 9 || out.startsWith("IOERR")) throw new Error(`INBOX_WRITE_FAILED: loi doc/ghi (${out.slice(0, 40)})`);
    if (r.code === 5 || out.endsWith("LINK")) throw new Error("INBOX_LINK: thu muc inbox bi doi thanh lien ket; app khong ghi");
    if (r.code !== 0) throw new Error(`INBOX_WRITE_FAILED: ${(r.err || out).slice(0, 200)}`);
    if (Number(out.split(/\s+/).pop()) !== data.length) throw new Error("INBOX_SIZE_MISMATCH");
    return { path: `${INBOX_DIR}/${fileName}`, bytes: data.length };
  }
  async listInbox(name) {
    if (!this.owns(name)) throw new Error("NOT_OWNED");
    // G5-01 (lần 4): liệt kê qua fd thư mục (đi từ '/' với O_NOFOLLOW), đọc metadata không theo liên kết; chỉ file thường.
    const r = await this.run(["-d", name, "-u", SEAT_USER, "--cd", "/", "-e", "/usr/bin/python3", "-I", "-S", "-c", INBOX_PUT, "list", INBOX_DIR], { timeoutMs: 60000 });
    if (r.code !== 0) throw new Error(`INBOX_LIST_FAILED: ${String(r.out ?? "").trim().slice(0, 40)}`);
    return String(r.out ?? "").split(/\r?\n/).filter(Boolean).map((l) => { const [b, ...n] = l.split("\t"); return { name: n.join("\t"), bytes: Number(b) }; });
  }

  async checkBillingConfig(name, opts = {}) {
    return checkUserBillingConfig(this.run, name, opts);
  }
  async terminate(name) {
    if (!this.owns(name)) throw new Error("NOT_OWNED");
    return this.run(["--terminate", name], { timeoutMs: 60000 });
  }
}

// G5-22: đọc/ghi định danh trong máy (chạy bằng root). Dấu nằm ở /etc/orchestra/distro-id, quyền 600 (user ghế không đọc được).
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// V1.3: định danh đủ = có GUID, dấu trong máy, UUID ổ hợp lệ, không còn mã chờ.
// G6-02: WSL báo "chưa có distro nào" (mã lỗi không dịch theo ngôn ngữ Windows, kèm câu tiếng Anh).
export const noDistros = (r) => /WSL_E_DEFAULT_DISTRO_NOT_FOUND|has no installed distributions/i.test(`${r?.err ?? ""}\n${r?.out ?? ""}`);
// G6-02 (lần 2): tín hiệu xác nhận WSL chưa bật: không chạy được wsl.exe (ENOENT), hoặc thông báo/mã lỗi "chưa cài" của WSL.
export const wslNotEnabled = (r) => /ENOENT|is not installed|WSL_E_WSL_OPTIONAL_COMPONENT_REQUIRED|wsl(\.exe)? --install/i.test(`${r?.err ?? ""}\n${r?.out ?? ""}`);
export function identityComplete(r) { return !!(r?.wsl_guid && r.distro_id && UUID_RE.test(r.fs_uuid ?? "") && !r.pending_id && !r.pending_distro_id); }
export function recordedDistroIdentity(r) {
  if (!r?.install_dir || !identityComplete(r)) return null;
  return sha256(JSON.stringify([r.wsl_guid, normPath(r.install_dir), r.distro_id, r.fs_uuid]));
}
export function hasSavedIdentity(r) {
  return Boolean(r && (r.wsl_guid || r.distro_id || r.fs_uuid || r.pending_id || r.pending_distro_id || r.id_scheme === 2 || r.guid_source));
}
const ID_GET = 'export LC_ALL=C; id=$(cat /etc/orchestra/distro-id 2>/dev/null | head -1); d=$(findmnt -no SOURCE /); u=$(tune2fs -l "$d" 2>/dev/null | sed -n "s/^Filesystem UUID: *//p"); c=$(tune2fs -l "$d" 2>/dev/null | sed -n "s/^Filesystem created: *//p"); t=$(date -d "$c" +%s 2>/dev/null); echo "ORCH_ID=$id"; echo "FS_UUID=$u"; echo "FS_CREATED=$t"; echo ORCH_ID_GET=1';
const ID_SET = 'umask 077; install -d -m 700 -o root -g root /etc/orchestra && printf "%s\n" "$1" > /etc/orchestra/.distro-id.tmp && chmod 600 /etc/orchestra/.distro-id.tmp && mv -f /etc/orchestra/.distro-id.tmp /etc/orchestra/distro-id && echo ORCH_ID_SET=1';
// G5-01: nguồn là tests/fixtures/inbox-put.py (test kiểm trùng).
export const INBOX_PUT_B64 = "aW1wb3J0IG9zLCBzeXMsIHN0YXQsIGVycm5vCiMgR2hpL2xpZXQga2UgZmlsZSB0cm9uZyBpbmJveCBjdWEgZ2hlLCBjaGF5IGR1b2kgdXNlciBzZWF0IChHNS0wMSwgRzUtMTgsIEc1LTIwKS4gS2hvbmcgZGkgdGhlbyB0ZW4gbmFvIGRvIHNlYXQgc3VhIGR1b2Mgc2F1IGtoaSBkYSBtbzoKIyAtIGRpIHR1bmcgYnVvYyB0dSAnLycgYmFuZyBmZCB0aHUgbXVjIHZvaSBPX05PRk9MTE9XIChzeW1saW5rIG8gYmF0IGt5IGJ1b2MgbmFvOiBkdW5nKTsKIyAtIG5vaSBkdW5nIGdoaSB2YW8gZmlsZSBPX1RNUEZJTEUgKGtob25nIGNvIHRlbiwga2hvbmcgYWkgdGhheSB0aGUgZHVvYyksIGtpZW0gY28gYmFuZyBmc3RhdCBjaGluaCBmZCBkbzsKIyAtIGNvbmcgYm8gYmFuZyBsaW5rYXQgcXVhIC9wcm9jL3NlbGYvZmQvPGZkPiB2YW8gZmQgdGh1IG11YyBpbmJveDogbmd1eWVuIHR1LCBsb2kgbmV1IHRlbiBkaWNoIGRhIGNvIChrZSBjYSBzeW1saW5rKTsKIyAtIHNhdSBraGkgY29uZyBibywgZGkgbGFpIGR1b25nIGRhbiB0dSAnLycuIFRoYW5oIGNvbmcgPSB0YWkgdGhvaSBkaWVtIGtpZW0gbmF5LCBmaWxlIG5hbSBvIElOQk9YX0RJUi4gTmV1IHRodSBtdWMgZGEgYmkgZG9pIGNobwojICAgKGtoYWMgaW5vZGUpOiBiYW8gTU9WRURfS0VQVCwga2hvbmcgZ28gZ2kgKG1vaSB0aGF5IGRvaSBzYXUgZG8gbGEgdmllYyBjdWEgZ2hlIHRyZW4gZmlsZSBjdWEgY2hpbmggbm8pLgojIE1hIHRob2F0OiAwIG9rLCAyIE5BTUUsIDMgRlVMTCwgNCBFWElTVFMsIDUgTElOSywgNiBUTVBGSUxFLCA3IFNJWkUsIDggTU9WRURfS0VQVCwgOSBJT0VSUiwgMTAgTkFNRV9DSEFOR0VEX0tFUFQuCiMgVGhhbmggY29uZyA9IG8gbGFuIGtpZW0gbmdheSBzYXUgY29uZyBibywgdHJhIGN1dSBkdW9uZyBkYW4gdHV5ZXQgZG9pIElOQk9YX0RJUi88dGVuPiAobW90IGxhbiwga2VybmVsKSByYSBkdW5nIGlub2RlIGZpbGUgdnVhIGdoaS4KRCA9IG9zLk9fUkRPTkxZIHwgb3MuT19ESVJFQ1RPUlkgfCBvcy5PX05PRk9MTE9XIHwgb3MuT19DTE9FWEVDClBBVEhFUlIgPSAoZXJybm8uRUxPT1AsIGVycm5vLkVOT1RESVIsIGVycm5vLkVOT0VOVCkKZGVmIG91dChjb2RlLCBtc2cpOiBzeXMuc3Rkb3V0LndyaXRlKG1zZyArICdcbicpOyBzeXMuc3Rkb3V0LmZsdXNoKCk7IG9zLl9leGl0KGNvZGUpCm1vZGUsIGQgPSBzeXMuYXJndlsxXSwgc3lzLmFyZ3ZbMl0KaWYgbm90IGQuc3RhcnRzd2l0aCgnLycpIG9yICcuLicgaW4gZC5zcGxpdCgnLycpOiBvdXQoMiwgJ05BTUUnKQpwYXJ0cyA9IFtwIGZvciBwIGluIGQuc3BsaXQoJy8nKSBpZiBwXQpkZWYgd2FsayhjcmVhdGUpOgogICAgZiA9IG9zLm9wZW4oJy8nLCBEKQogICAgZm9yIGksIHAgaW4gZW51bWVyYXRlKHBhcnRzKToKICAgICAgICB0cnk6IG5mID0gb3Mub3BlbihwLCBELCBkaXJfZmQ9ZikKICAgICAgICBleGNlcHQgRmlsZU5vdEZvdW5kRXJyb3I6CiAgICAgICAgICAgIGlmIG5vdCBjcmVhdGUgb3IgaSAhPSBsZW4ocGFydHMpIC0gMTogcmFpc2UKICAgICAgICAgICAgb3MubWtkaXIocCwgMG83MDAsIGRpcl9mZD1mKTsgbmYgPSBvcy5vcGVuKHAsIEQsIGRpcl9mZD1mKQogICAgICAgIG9zLmNsb3NlKGYpOyBmID0gbmYKICAgIHJldHVybiBmCmRlZiB3YWxrX29yX2V4aXQoY3JlYXRlKToKICAgIHRyeTogcmV0dXJuIHdhbGsoY3JlYXRlKQogICAgZXhjZXB0IE9TRXJyb3IgYXMgZToKICAgICAgICBpZiBtb2RlID09ICdsaXN0JyBhbmQgZS5lcnJubyA9PSBlcnJuby5FTk9FTlQ6IG91dCgwLCAnJykKICAgICAgICBvdXQoNSwgJ0xJTksnKSBpZiBlLmVycm5vIGluIFBBVEhFUlIgZWxzZSBvdXQoOSwgJ0lPRVJSICVkJyAlIGUuZXJybm8pCmlmIG1vZGUgPT0gJ2xpc3QnOgogICAgIyBMaWV0IGtlIHF1YSBmZCB0aHUgbXVjLCBkb2MgbWV0YWRhdGEga2hvbmcgdGhlbyBsaWVuIGtldDsgY2hpIGZpbGUgdGh1b25nLgogICAgZmQgPSB3YWxrX29yX2V4aXQoRmFsc2UpOyByb3dzID0gW10KICAgIHdpdGggb3Muc2NhbmRpcihmZCkgYXMgaXQ6CiAgICAgICAgZm9yIGUgaW4gaXQ6CiAgICAgICAgICAgIHRyeTogcyA9IGUuc3RhdChmb2xsb3dfc3ltbGlua3M9RmFsc2UpCiAgICAgICAgICAgIGV4Y2VwdCBPU0Vycm9yOiBjb250aW51ZQogICAgICAgICAgICBpZiBzdGF0LlNfSVNSRUcocy5zdF9tb2RlKTogcm93cy5hcHBlbmQoJyVkXHQlcycgJSAocy5zdF9zaXplLCBlLm5hbWUpKQogICAgb3V0KDAsICdcbicuam9pbihyb3dzKSkKbmFtZSwgbXgsIHdhbnQgPSBzeXMuYXJndlszXSwgaW50KHN5cy5hcmd2WzRdKSwgaW50KHN5cy5hcmd2WzVdKQppZiBtb2RlICE9ICdwdXQnIG9yICcvJyBpbiBuYW1lIG9yIG5hbWUuc3RhcnRzd2l0aCgnLicpOiBvdXQoMiwgJ05BTUUnKQpmZCA9IHdhbGtfb3JfZXhpdChUcnVlKQppZiBsZW4ob3MubGlzdGRpcihmZCkpID49IG14OiBvdXQoMywgJ0ZVTEwnKQp0cnk6IHQgPSBvcy5vcGVuKCcuJywgb3MuT19XUk9OTFkgfCBvcy5PX1RNUEZJTEUgfCBvcy5PX0NMT0VYRUMsIDBvNjAwLCBkaXJfZmQ9ZmQpCmV4Y2VwdCBPU0Vycm9yIGFzIGU6IG91dCg2LCAnVE1QRklMRSAlcycgJSBlLmVycm5vKQpuID0gMAp3aGlsZSBUcnVlOgogICAgYiA9IHN5cy5zdGRpbi5idWZmZXIucmVhZCg2NTUzNikKICAgIGlmIG5vdCBiOiBicmVhawogICAgbXYgPSBtZW1vcnl2aWV3KGIpCiAgICB3aGlsZSBtdjoKICAgICAgICB3ID0gb3Mud3JpdGUodCwgbXYpOyBuICs9IHc7IG12ID0gbXZbdzpdICAjIEc1LTE4OiB4dSBseSBnaGkgbmdhbgpvcy5mc3luYyh0KQpzdCA9IG9zLmZzdGF0KHQpCmlmIG4gIT0gd2FudCBvciBzdC5zdF9zaXplICE9IHdhbnQgb3Igbm90IHN0YXQuU19JU1JFRyhzdC5zdF9tb2RlKTogb3V0KDcsICdTSVpFJykKdHJ5OiBvcy5saW5rKCcvcHJvYy9zZWxmL2ZkLyVkJyAlIHQsIG5hbWUsIGRzdF9kaXJfZmQ9ZmQsIGZvbGxvd19zeW1saW5rcz1UcnVlKQpleGNlcHQgRmlsZUV4aXN0c0Vycm9yOiBvdXQoNCwgJ0VYSVNUUycpCmV4Y2VwdCBPU0Vycm9yIGFzIGU6IG91dCg5LCAnSU9FUlIgJWQnICUgZS5lcnJubykKIyBWMS4zIChHNS0wMSk6IHBoZXAga2llbSBxdXlldCBkaW5oIGxhIE1PVCBsYW4gdHJhIGN1dSBkdW9uZyBkYW4gdHV5ZXQgZG9pIElOQk9YX0RJUi88dGVuPiBjdWEga2VybmVsOiB0YWkgdGhvaSBkaWVtIGRvIGR1b25nIGRhbgojIHRybyBkdW5nIGlub2RlIGZpbGUgdnVhIGdoaSB0aGkgdGhhbmggY29uZy4KIyBHNiAoRzUtMDEpOiB0cmEgY3V1IGJhbmcgb3BlbmF0MiB2b2kgUkVTT0xWRV9OT19TWU1MSU5LUzogc3ltbGluayBvIEJBVCBLWSB0aGFuaCBwaGFuIG5hbyAoY2EgdGh1IG11YyB0cnVuZyBnaWFuKSBkZXUgbGFtIHRyYSBjdXUKIyB0aGF0IGJhaS4gS2VybmVsIGtob25nIGNvIG9wZW5hdDIgKEVOT1NZUywgPCA1LjYpOiBraG9uZyB4YWMgbmhhbiBkdW9jLCBjb2kgbmh1IGtob25nIG8gZHVvbmcgZGFuIChiYW8gOC8xMCwga2hvbmcgYmFvIHRoYW5oIGNvbmcpLgpkZWYgbG9va3VwX25vZm9sbG93KHApOgogICAgaW1wb3J0IGN0eXBlcwogICAgbGliYyA9IGN0eXBlcy5DRExMKE5vbmUsIHVzZV9lcnJubz1UcnVlKQogICAgY2xhc3MgSG93KGN0eXBlcy5TdHJ1Y3R1cmUpOiBfZmllbGRzXyA9IFsoJ2ZsYWdzJywgY3R5cGVzLmNfdWludDY0KSwgKCdtb2RlJywgY3R5cGVzLmNfdWludDY0KSwgKCdyZXNvbHZlJywgY3R5cGVzLmNfdWludDY0KV0KICAgIGhvdyA9IEhvdyhvcy5PX1BBVEggfCBvcy5PX0NMT0VYRUMsIDAsIDB4MDQpICAjIFJFU09MVkVfTk9fU1lNTElOS1MKICAgIE5SID0geyd4ODZfNjQnOiA0MzcsICdhYXJjaDY0JzogNDM3fS5nZXQob3MudW5hbWUoKS5tYWNoaW5lKQogICAgaWYgTlIgaXMgTm9uZTogcmFpc2UgT1NFcnJvcihlcnJuby5FTk9TWVMsICdhcmNoJykKICAgIHIgPSBsaWJjLnN5c2NhbGwoY3R5cGVzLmNfbG9uZyhOUiksIGN0eXBlcy5jX2ludCgtMTAwKSwgY3R5cGVzLmNfY2hhcl9wKHAuZW5jb2RlKCkpLCBjdHlwZXMuYnlyZWYoaG93KSwgY3R5cGVzLmNfc2l6ZV90KGN0eXBlcy5zaXplb2YoaG93KSkpCiAgICBpZiByIDwgMDogZSA9IGN0eXBlcy5nZXRfZXJybm8oKTsgcmFpc2UgT1NFcnJvcihlLCBvcy5zdHJlcnJvcihlKSkKICAgIHJldHVybiByCnRyeToKICAgIHBmID0gbG9va3VwX25vZm9sbG93KCcvJyArICcvJy5qb2luKHBhcnRzICsgW25hbWVdKSkKICAgIHBzID0gb3MuZnN0YXQocGYpOyBvcy5jbG9zZShwZikKICAgIGF0X3BhdGggPSBzdGF0LlNfSVNSRUcocHMuc3RfbW9kZSkgYW5kIChwcy5zdF9kZXYsIHBzLnN0X2lubykgPT0gKHN0LnN0X2Rldiwgc3Quc3RfaW5vKQpleGNlcHQgT1NFcnJvcjogYXRfcGF0aCA9IEZhbHNlCmlmIGF0X3BhdGg6IG91dCgwLCBzdHIoc3Quc3Rfc2l6ZSkpCiMgS2hvbmcgdGhhbmggY29uZzogcGhhbiBsb2FpIChjaGkgZGUgYmFvIGxvaSBkdW5nKTogdGh1IG11YyBjb24gbyBkdW9uZyBkYW4ga2hvbmcgLT4gdGVuIGJpIGRvaSAoMTApLCBraG9uZyAtPiB0aHUgbXVjIGJpIGRvaSBjaG8gKDgpLgp0cnk6CiAgICBjaGsgPSB3YWxrKEZhbHNlKTsgYSwgYjIgPSBvcy5mc3RhdChjaGspLCBvcy5mc3RhdChmZCk7IG9zLmNsb3NlKGNoaykKICAgIHNhbWUgPSAoYS5zdF9kZXYsIGEuc3RfaW5vKSA9PSAoYjIuc3RfZGV2LCBiMi5zdF9pbm8pCmV4Y2VwdCBPU0Vycm9yOiBzYW1lID0gRmFsc2UKaWYgc2FtZTogb3V0KDEwLCAnTkFNRV9DSEFOR0VEX0tFUFQnKQojIEc1LTIwIChsYW4gNSk6IHRodSBtdWMgZGEgYmkgZG9pIGNobyAoYm9pIGNoaW5oIHVzZXIgZ2hlKSB0cm9uZyBsdWMgY29uZyBiby4gS2hvbmcgZ28gZ2kgdGhlbyB0ZW4gKHRlbiB0cm9uZyB0aHUgbXVjIGN1YSBnaGUgY28gdGhlCiMgYmkgZG9pIGdpdWEgbHVjIGtpZW0gdmEgbHVjIGdvLCBnbyB0aGVvIHRlbiBjbyB0aGUgeG9hIG5oYW0gZmlsZSBjdWEgZ2hlKS4gQmFvIGR1bmcgc3UgdGhhdDogZmlsZSBuYW0gdHJvbmcgdGh1IG11YyBtYSBnaGUgZGEgZG9pIGNoby4Kb3V0KDgsICdNT1ZFRF9LRVBUJykK";
const INBOX_PUT = Buffer.from(INBOX_PUT_B64, "base64").toString("utf8");

export const CLI_DRIFT_LIMITS = Object.freeze({
  memory_bytes: 512 * 1024 * 1024,
  memory_swap: 0,
  pids_max: 64,
  cpu_max: "100000 100000",
});
export function cliDriftScript(defs) {
  const bins = {};
  for (const provider of Object.keys(CLI_REQUIRED_FLAGS)) {
    const bin = defs?.clis?.[provider]?.bin;
    if (typeof bin !== "string" || !/^[a-z][a-z0-9_-]{0,31}$/.test(bin)) {
      throw new Error("CLI_DRIFT_DEFS");
    }
    bins[provider] = bin;
  }
  const tagPat = "[0-9a-f]".repeat(16);
  const probeLines = [];
  for (const [provider, bin] of Object.entries(bins)) {
    probeLines.push(
      `b="/home/${SEAT_USER}/.local/bin/${bin}"`,
      'if [ -e "$b" ] || [ -L "$b" ]; then',
      `  echo "HAS_${bin}=1"`,
      `  run_probe "${bin}" version "$b" --version`,
      `  run_probe "${bin}" help "$b" --help`,
      ...(provider === "openai" ? [`  run_probe "${bin}" exec_help "$b" exec --help`] : []),
      "else",
      `  echo "HAS_${bin}=0"`,
      "fi",
    );
  }
  return [
    "export LC_ALL=C",
    "expected_id=$1",
    "expected_fs_uuid=$2",
    "tag=$3",
    "id=$(cat /etc/orchestra/distro-id 2>/dev/null | head -1)",
    "d=$(findmnt -no SOURCE /)",
    'u=$(tune2fs -l "$d" 2>/dev/null | sed -n "s/^Filesystem UUID: *//p")',
    'if [ -z "$expected_id" ] || [ -z "$expected_fs_uuid" ] || [ "$id" != "$expected_id" ] || [ "$u" != "$expected_fs_uuid" ]; then',
    '  echo "PROBE_IDENTITY=MISMATCH"',
    "  exit 3",
    "fi",
    'case "$tag" in',
    `  ${tagPat}) ;;`,
    '  *) echo "PROBE_SETUP=FAIL"; exit 4 ;;',
    "esac",
    `cg="${CGROUP_ROOT}/$tag"`,
    "remove_cgroup() {",
    '  [ -d "$1" ] || return 0',
    '  { echo 1 > "$1/cgroup.kill"; } 2>/dev/null || true',
    "  i=0",
    '  while [ -d "$1" ] && [ "$i" -lt 30 ]; do',
    '    rmdir "$1" 2>/dev/null && break',
    "    sleep 0.1",
    "    i=$((i + 1))",
    "  done",
    '  [ ! -d "$1" ]',
    "}",
    "cleanup() {",
    '  for child in "$cg"/p*; do remove_cgroup "$child" || true; done',
    '  remove_cgroup "$cg" || echo "PROBE_CG=LEFT"',
    "}",
    `mkdir -p /sys/fs/cgroup "${CGROUP_ROOT}" 2>/dev/null && \\`,
    "echo '+memory +pids +cpu' > /sys/fs/cgroup/cgroup.subtree_control 2>/dev/null && \\",
    `echo '+memory +pids +cpu' > "${CGROUP_ROOT}/cgroup.subtree_control" 2>/dev/null && \\`,
    'mkdir "$cg" 2>/dev/null || { echo "PROBE_SETUP=FAIL"; exit 4; }',
    `trap 'rc=$?; trap - EXIT INT TERM; cleanup; exit "$rc"' EXIT`,
    `trap 'trap - EXIT INT TERM; cleanup; exit 130' INT`,
    `trap 'trap - EXIT INT TERM; cleanup; exit 143' TERM`,
    `echo ${CLI_DRIFT_LIMITS.memory_bytes} > "$cg/memory.max" 2>/dev/null && \\`,
    `echo ${CLI_DRIFT_LIMITS.memory_swap} > "$cg/memory.swap.max" 2>/dev/null && \\`,
    `echo ${CLI_DRIFT_LIMITS.pids_max} > "$cg/pids.max" 2>/dev/null && \\`,
    `echo '${CLI_DRIFT_LIMITS.cpu_max}' > "$cg/cpu.max" 2>/dev/null || { echo "PROBE_SETUP=FAIL"; exit 4; }`,
    "in_probe_cgroup() {",
    `  /bin/sh -c '
    echo "$$" > "$1/cgroup.procs" && echo 1000 > /proc/self/oom_score_adj || exit 125
    shift
    exec /usr/bin/unshare -n -- /usr/bin/setpriv --reuid=${SEAT_USER} --regid=${SEAT_USER} --init-groups --reset-env -- "$@"
  ' sh "$@"`,
    "}",
    'mkdir "$cg/p0" || { echo "PROBE_SETUP=FAIL"; exit 4; }',
    `in_probe_cgroup "$cg/p0" /bin/sh -c 'cd /' </dev/null >/dev/null 2>&1 || { echo "PROBE_SETUP=FAIL"; exit 4; }`,
    'remove_cgroup "$cg/p0" || { echo "PROBE_CG=LEFT"; exit 5; }',
    "n=0",
    "run_probe() {",
    "  cli=$1",
    "  kind=$2",
    "  bin=$3",
    "  shift 3",
    "  n=$((n + 1))",
    '  probe_cg="$cg/p$n"',
    '  mkdir "$probe_cg" || { echo "PROBE_SETUP=FAIL"; exit 4; }',
    '  echo "OUT_${cli}_${kind}_BEGIN"',
    "  exec 3>&1",
    // Thu tối đa 64 KiB byte gốc, vẫn đọc phần dư để CLI giữ mã thoát thật.
    // Dọn nhóm ngay khi timeout/CLI thoát, kể cả khi tiến trình con còn giữ pipe.
    `  rc=$( (
      (
        in_probe_cgroup "$probe_cg" /bin/sh -c 'cd / || exit 125; exec /usr/bin/timeout -k 5 30 "$@"' sh "$bin" "$@" </dev/null 2>&1 3>&- 4>&-
        status=$?
        if remove_cgroup "$probe_cg"; then echo "$status" >&4; else echo LEFT >&4; fi
      ) | /usr/bin/timeout -k 1 40 /bin/sh -c '/usr/bin/head -c 65536; /usr/bin/cat >/dev/null' 4>&- |
        /usr/bin/awk '{ print "|" $0 }' >&3 4>&-
    ) 4>&1 )`,
    "  exec 3>&-",
    '  echo "OUT_${cli}_${kind}_END"',
    '  if [ "$rc" = LEFT ]; then echo "PROBE_CG=LEFT"; exit 5; fi',
    '  echo "RC_${cli}_${kind}=${rc:-1}"',
    "}",
    ...probeLines,
    "echo PROBE_END=1",
  ].join("\n");
}
function parseCliDriftStream(r, defs) {
  const rawLines = String(r?.out ?? "").split("\n").map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
  if (rawLines.includes("PROBE_IDENTITY=MISMATCH")) {
    throw new Error("DISTRO_IDENTITY: dau dinh danh ben trong may khac so app (may da bi thay)");
  }
  if (rawLines.includes("PROBE_SETUP=FAIL")) {
    throw new Error(`CLI_DRIFT_FAILED: khoi tao cgroup/probe that bai (ma ${r?.code ?? "?"})`);
  }
  if (!r || r.code !== 0 || rawLines.filter((l) => l === "PROBE_END=1").length !== 1) {
    throw new Error(`CLI_DRIFT_FAILED: lenh kiem CLI that bai (ma ${r?.code ?? "?"})`);
  }
  const hasMap = new Map();
  const rcMap = new Map();
  const outMap = new Map();
  let curKey = null;
  let curLines = null;
  for (const line of rawLines) {
    if (curKey !== null) {
      if (line === `OUT_${curKey}_END`) {
        outMap.set(curKey, curLines.join("\n"));
        curKey = null;
        curLines = null;
        continue;
      }
      if (!line.startsWith("|")) throw new Error("CLI_DRIFT_FAILED: dinh dang dau ra probe khong hop le");
      curLines.push(line.slice(1));
      continue;
    }
    const begin = line.match(/^OUT_([a-z][a-z0-9_-]{0,31}_(?:version|help|exec_help))_BEGIN$/);
    if (begin) {
      if (outMap.has(begin[1])) throw new Error("CLI_DRIFT_FAILED: trung khoi dau ra probe");
      curKey = begin[1];
      curLines = [];
      continue;
    }
    const hasM = line.match(/^HAS_([a-z][a-z0-9_-]{0,31})=(0|1)$/);
    if (hasM) {
      if (hasMap.has(hasM[1])) throw new Error("CLI_DRIFT_FAILED: trung dau HAS");
      hasMap.set(hasM[1], hasM[2] === "1");
      continue;
    }
    const rcM = line.match(/^RC_([a-z][a-z0-9_-]{0,31}_(?:version|help|exec_help))=(\d+)$/);
    if (rcM) {
      if (rcMap.has(rcM[1])) throw new Error("CLI_DRIFT_FAILED: trung dau RC");
      rcMap.set(rcM[1], Number(rcM[2]));
      continue;
    }
  }
  if (curKey !== null) throw new Error("CLI_DRIFT_FAILED: thieu dau ket thuc khoi dau ra");
  const outputs = {};
  for (const provider of Object.keys(CLI_REQUIRED_FLAGS)) {
    const bin = defs?.clis?.[provider]?.bin;
    if (!hasMap.has(bin)) throw new Error(`CLI_DRIFT_FAILED: thieu HAS_${bin}`);
    if (!hasMap.get(bin)) {
      outputs[provider] = { has: false };
      continue;
    }
    const take = (kind) => {
      const key = `${bin}_${kind}`;
      if (!rcMap.has(key)) throw new Error(`CLI_DRIFT_FAILED: thieu RC_${key}`);
      return { code: rcMap.get(key), out: outMap.get(key) ?? "", err: "" };
    };
    const entry = { has: true, version: take("version"), help: take("help") };
    if (provider === "openai") entry.execHelp = take("exec_help");
    outputs[provider] = entry;
  }
  return outputs;
}

export function loadWslDefs(root) { return JSON.parse(readFileSync(path.join(root, "seatdefs", "wsl.json"), "utf8")); }

// A1-10 + A2-10 + B2-12: đồng bộ và kiểm tra CLI dùng chung (/opt/ao-cli/bin), chấp nhận symlink tới bản hệ thống do root giữ, không mạng.
export const SHARED_CLI_PY = String.raw`import json, os, pwd, re, shutil, stat, subprocess, sys
op = sys.argv[1] if len(sys.argv) > 1 else ''
only = sys.argv[2] if len(sys.argv) > 2 else ''
BINS = ('claude', 'codex', 'agy')
if op not in ('sync', 'check') or (only and only not in BINS): sys.exit(2)
TARGETS = [only] if only else list(BINS)
SEAT_HOME, SEAT_BIN = '/home/seat', '/home/seat/.local/bin'
ROOT, BIN_DIR, PKG_DIR = '/opt/ao-cli', '/opt/ao-cli/bin', '/opt/ao-cli/pkg'
SYS_PREFIXES = ('/usr/', '/opt/', '/bin/')
VER_RE = re.compile(r'\d+\.\d+\.\d+')
seat_pw = pwd.getpwnam('seat')
SEAT_UID, SEAT_GID = seat_pw.pw_uid, seat_pw.pw_gid
DROP_SEAT = ['/usr/bin/unshare', '-n', '--', '/usr/bin/setpriv',
             '--reuid=' + str(SEAT_UID), '--regid=' + str(SEAT_GID), '--clear-groups', '--no-new-privs', '--']
def check_root_dir(p, mode=None):
    try: st = os.lstat(p)
    except OSError: return False
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISDIR(st.st_mode) or os.path.realpath(p) != p: return False
    if st.st_uid != 0 or st.st_gid != 0 or (st.st_mode & 0o022) != 0: return False
    return mode is None or stat.S_IMODE(st.st_mode) == mode
def is_root_system_binary(real):
    if not isinstance(real, str) or '\0' in real or '..' in real.split('/'): return False
    if not any(real.startswith(pfx) for pfx in SYS_PREFIXES) or real == ROOT or real.startswith(ROOT + '/'):
        return False
    if os.path.realpath(real) != real: return False
    try: st = os.lstat(real)
    except OSError: return False
    if not stat.S_ISREG(st.st_mode) or st.st_uid != 0 or st.st_gid != 0 or (st.st_mode & 0o022) != 0 or (st.st_mode & 0o111) != 0o111:
        return False
    cur = os.path.dirname(real)
    while cur and cur != '/':
        if not check_root_dir(cur): return False
        nxt = os.path.dirname(cur)
        if nxt == cur: break
        cur = nxt
    return True
def run_ver(bpath, path_env):
    cmd = DROP_SEAT + ['/usr/bin/env', '-i', 'HOME=' + SEAT_HOME, 'USER=seat', 'LOGNAME=seat',
                       'PATH=' + path_env, 'LANG=C.UTF-8', '/usr/bin/timeout', '-k', '5', '30', bpath, '--version']
    try: r = subprocess.run(cmd, cwd='/', stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=35)
    except Exception: return None
    if r.returncode != 0: return None
    first = (r.stdout or '').splitlines()[0] if (r.stdout or '').splitlines() else ''
    m = VER_RE.search(first)
    return m.group(0) if m else None
SEAT_RESOLVE_PY = (
    "import json, os, stat, sys\n"
    "p = sys.argv[1]; home = '/home/seat'\n"
    "if not os.path.lexists(p): print(json.dumps({'exists': False})); sys.exit(0)\n"
    "real = os.path.realpath(p)\n"
    "if not os.path.isfile(real): print(json.dumps({'exists': True, 'valid': False})); sys.exit(0)\n"
    "if not real.startswith(home + '/'):\n"
    "    print(json.dumps({'exists': True, 'valid': False, 'kind': 'external', 'real': real})); sys.exit(0)\n"
    "st = os.lstat(real)\n"
    "ok = stat.S_ISREG(st.st_mode) and st.st_uid == os.getuid() and bool(st.st_mode & 0o111)\n"
    "parent = os.path.dirname(real); grand = os.path.dirname(parent)\n"
    "pkg = grand if ok and os.path.basename(parent) == 'bin' and grand.startswith(home + '/') and grand != home + '/.local' else None\n"
    "rel = os.path.relpath(real, pkg) if pkg else None\n"
    "print(json.dumps({'exists': True, 'valid': ok, 'kind': 'seat', 'real': real, 'pkg': pkg, 'rel': rel}))\n"
)
SEAT_PACK_PY = (
    "import json, os, stat, sys\n"
    "root = os.path.realpath(sys.argv[1]); out = sys.stdout.buffer\n"
    "def walk(cur, pfx):\n"
    "    for e in sorted(os.scandir(cur), key=lambda x: x.name):\n"
    "        n = e.name; rel = n if not pfx else pfx + '/' + n; fp = os.path.join(cur, n)\n"
    "        st = os.lstat(fp)\n"
    "        if stat.S_ISLNK(st.st_mode):\n"
    "            rp = os.path.realpath(fp)\n"
    "            if not (rp == root or rp.startswith(root + '/')): continue\n"
    "            st = os.lstat(rp); fp = rp\n"
    "        if stat.S_ISDIR(st.st_mode): walk(fp, rel); continue\n"
    "        if not stat.S_ISREG(st.st_mode) or st.st_uid != os.getuid(): continue\n"
    "        out.write(json.dumps({'path': rel, 'exec': bool(st.st_mode & 0o111), 'size': st.st_size}).encode() + b'\\n')\n"
    "        with open(fp, 'rb') as f:\n"
    "            while True:\n"
    "                b = f.read(65536)\n"
    "                if not b: break\n"
    "                out.write(b)\n"
    "walk(root, ''); out.write(json.dumps({'done': True}).encode() + b'\\n'); out.flush()\n"
)
def resolve_seat(name):
    cmd = DROP_SEAT + ['/usr/bin/env', '-i', '/usr/bin/python3', '-I', '-S', '-c', SEAT_RESOLVE_PY, os.path.join(SEAT_BIN, name)]
    r = subprocess.run(cmd, cwd='/', stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=15)
    if r.returncode != 0: return {'exists': False, 'valid': False}
    try: info = json.loads(r.stdout.strip())
    except Exception: return {'exists': False, 'valid': False}
    if info.get('exists') and info.get('kind') == 'external' and is_root_system_binary(info.get('real')):
        return {'exists': True, 'valid': True, 'kind': 'system', 'real': info['real']}
    return info
def rm_path(p):
    if not os.path.lexists(p): return
    if os.path.islink(p) or not os.path.isdir(p): os.unlink(p)
    else: shutil.rmtree(p)
def valid_seat_path(p):
    return isinstance(p, str) and p.startswith(SEAT_HOME + '/') and '\0' not in p and '..' not in p.split('/')
def valid_rel_path(rel):
    parts = rel.split('/') if isinstance(rel, str) else []
    return bool(rel) and not rel.startswith('/') and '\0' not in rel and '..' not in parts and all(parts)
def link_system(src, name):
    if not is_root_system_binary(src): raise OSError('bad_sys_src')
    link_tmp = os.path.join(BIN_DIR, '.' + name + '.lnk-' + os.urandom(4).hex())
    os.symlink(src, link_tmp)
    os.replace(link_tmp, os.path.join(BIN_DIR, name))
    rm_path(os.path.join(PKG_DIR, name))
def copy_single(src, name):
    if not valid_seat_path(src): raise OSError('bad_src')
    dst = os.path.join(BIN_DIR, name)
    tmp = os.path.join(BIN_DIR, '.' + name + '.tmp-' + os.urandom(4).hex())
    p = subprocess.Popen(DROP_SEAT + ['/bin/cat', '--', src], cwd='/', stdin=subprocess.DEVNULL, stdout=subprocess.PIPE)
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o755)
    try:
        os.fchown(fd, 0, 0); os.fchmod(fd, 0o755)
        while True:
            b = p.stdout.read(65536)
            if not b: break
            mv = memoryview(b)
            while mv: mv = mv[os.write(fd, mv):]
        p.stdout.close()
        if p.wait(timeout=60) != 0: raise OSError('seat_read_failed')
        os.fsync(fd)
    except BaseException:
        os.close(fd); rm_path(tmp)
        try: p.kill(); p.wait(timeout=5)
        except Exception: pass
        raise
    os.close(fd); os.replace(tmp, dst); rm_path(os.path.join(PKG_DIR, name))
def copy_pkg(pkg_src, rel_bin, name):
    if not valid_seat_path(pkg_src) or not valid_rel_path(rel_bin): raise OSError('bad_pkg_src')
    tmp = os.path.join(PKG_DIR, '.' + name + '.tmp-' + os.urandom(4).hex())
    os.mkdir(tmp, 0o755); os.chown(tmp, 0, 0); os.chmod(tmp, 0o755)
    p = subprocess.Popen(DROP_SEAT + ['/usr/bin/env', '-i', '/usr/bin/python3', '-I', '-S', '-c', SEAT_PACK_PY, pkg_src],
                         cwd='/', stdin=subprocess.DEVNULL, stdout=subprocess.PIPE)
    try:
        while True:
            ln = p.stdout.readline()
            if not ln: raise OSError('pkg_eof')
            hdr = json.loads(ln.decode('utf-8'))
            if hdr.get('done'): break
            rel, sz, ex = hdr['path'], int(hdr['size']), bool(hdr['exec'])
            if not valid_rel_path(rel) or sz < 0: raise OSError('pkg_path')
            parts = rel.split('/')
            cur = tmp
            for d in parts[:-1]:
                cur = os.path.join(cur, d)
                if not os.path.exists(cur): os.mkdir(cur, 0o755); os.chown(cur, 0, 0); os.chmod(cur, 0o755)
            fp = os.path.join(cur, parts[-1]); mode = 0o755 if ex else 0o644
            fd = os.open(fp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, mode)
            try:
                os.fchown(fd, 0, 0); os.fchmod(fd, mode); left = sz
                while left > 0:
                    b = p.stdout.read(min(65536, left))
                    if not b: raise OSError('pkg_short')
                    left -= len(b); mv = memoryview(b)
                    while mv: mv = mv[os.write(fd, mv):]
            finally: os.close(fd)
        p.stdout.close()
        if p.wait(timeout=60) != 0: raise OSError('pkg_pack_failed')
        if not os.path.isfile(os.path.join(tmp, rel_bin)): raise OSError('pkg_missing_bin')
    except BaseException:
        rm_path(tmp)
        try: p.kill(); p.wait(timeout=5)
        except Exception: pass
        raise
    dest_pkg = os.path.join(PKG_DIR, name); old_pkg = dest_pkg + '.old-' + os.urandom(4).hex()
    if os.path.lexists(dest_pkg): os.replace(dest_pkg, old_pkg)
    os.replace(tmp, dest_pkg); rm_path(old_pkg)
    link_tmp = os.path.join(BIN_DIR, '.' + name + '.lnk-' + os.urandom(4).hex())
    os.symlink(os.path.join('..', 'pkg', name, rel_bin), link_tmp)
    os.replace(link_tmp, os.path.join(BIN_DIR, name))
def inspect_shared(name):
    if not (check_root_dir('/opt') and check_root_dir(ROOT, 0o755) and check_root_dir(BIN_DIR, 0o755)):
        return False, None, 'missing_shared'
    dst = os.path.join(BIN_DIR, name)
    if not os.path.lexists(dst): return False, None, 'missing_shared'
    lst = os.lstat(dst)
    if stat.S_ISLNK(lst.st_mode):
        if lst.st_uid != 0 or lst.st_gid != 0: return False, None, 'bad_owner_or_mode'
        real = os.path.realpath(dst)
        if real.startswith(ROOT + '/'):
            cur = os.path.dirname(real)
            while cur != ROOT:
                if not check_root_dir(cur, 0o755): return False, None, 'bad_owner_or_mode'
                cur = os.path.dirname(cur)
            st = os.lstat(real)
            if not stat.S_ISREG(st.st_mode) or st.st_uid != 0 or st.st_gid != 0 or (st.st_mode & 0o022) != 0 or (st.st_mode & 0o111) != 0o111:
                return False, None, 'bad_owner_or_mode'
        elif not is_root_system_binary(real):
            return False, None, 'bad_owner_or_mode'
    else:
        st = lst
        if not stat.S_ISREG(st.st_mode) or st.st_uid != 0 or st.st_gid != 0 or (st.st_mode & 0o022) != 0 or (st.st_mode & 0o111) != 0o111:
            return False, None, 'bad_owner_or_mode'
    shared_ver = run_ver(dst, BIN_DIR + ':/usr/local/bin:/usr/bin:/bin')
    if not shared_ver: return False, None, 'exec_failed'
    return True, shared_ver, None
def verify_bin(name):
    shared_ok, shared_ver, shared_err = inspect_shared(name)
    seat_ver = run_ver(os.path.join(SEAT_BIN, name), SEAT_BIN + ':/usr/local/bin:/usr/bin:/bin')
    if not seat_ver:
        return {'bin': name, 'ok': False, 'shared_ok': shared_ok, 'seat_ver': None, 'shared_ver': shared_ver, 'reason': 'missing_seat'}
    if not shared_ok:
        return {'bin': name, 'ok': False, 'shared_ok': False, 'seat_ver': seat_ver, 'shared_ver': None, 'reason': shared_err}
    if shared_ver != seat_ver:
        return {'bin': name, 'ok': False, 'shared_ok': True, 'seat_ver': seat_ver, 'shared_ver': shared_ver, 'reason': 'version_mismatch'}
    return {'bin': name, 'ok': True, 'shared_ok': True, 'seat_ver': seat_ver, 'shared_ver': shared_ver, 'reason': None}
if op == 'sync':
    if not check_root_dir('/opt'): sys.exit(4)
    for d in (ROOT, BIN_DIR, PKG_DIR):
        if not os.path.lexists(d): os.mkdir(d, 0o755); os.chown(d, 0, 0); os.chmod(d, 0o755)
        if not check_root_dir(d, 0o755): sys.exit(4)
    results = []
    for nm in TARGETS:
        info = resolve_seat(nm)
        if not info.get('exists'):
            rm_path(os.path.join(BIN_DIR, nm)); rm_path(os.path.join(PKG_DIR, nm))
            results.append({'bin': nm, 'ok': False, 'shared_ok': False, 'seat_ver': None, 'shared_ver': None, 'reason': 'missing_seat'})
            continue
        if not info.get('valid'):
            results.append({'bin': nm, 'ok': False, 'shared_ok': False, 'seat_ver': None, 'shared_ver': None, 'reason': 'bad_seat_source'})
            continue
        try:
            if info.get('kind') == 'system': link_system(info['real'], nm)
            elif info.get('pkg'): copy_pkg(info['pkg'], info['rel'], nm)
            else: copy_single(info['real'], nm)
        except Exception:
            results.append({'bin': nm, 'ok': False, 'shared_ok': False, 'seat_ver': None, 'shared_ver': None, 'reason': 'copy_failed'})
            continue
        results.append(verify_bin(nm))
else:
    results = [verify_bin(nm) for nm in TARGETS]
print('AO_SHARED_CLI_JSON=' + json.dumps({'clis': results}, separators=(',', ':')))
print('AO_SHARED_CLI_END=1')`;

export function parseSharedCliResult(r, wantedBins = [...SHARED_CLI_LIST], { requireVersionMatch = true } = {}) {
  const empty = { ok: false, parsed: false, clis: [] };
  if (!r || r.code !== 0) return empty;
  const lines = String(r.out ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const jsonLines = lines.filter((l) => l.startsWith("AO_SHARED_CLI_JSON="));
  if (jsonLines.length !== 1 || lines.filter((l) => l === "AO_SHARED_CLI_END=1").length !== 1) return empty;
  let doc;
  try { doc = JSON.parse(jsonLines[0].slice("AO_SHARED_CLI_JSON=".length)); } catch { return empty; }
  if (!isObject(doc) || !Array.isArray(doc.clis)) return empty;
  const byBin = new Map();
  for (const item of doc.clis) {
    if (!isObject(item) || typeof item.bin !== "string" || typeof item.ok !== "boolean" || byBin.has(item.bin)) return empty;
    const sharedVer = typeof item.shared_ver === "string" ? item.shared_ver : null;
    const reason = typeof item.reason === "string" ? item.reason : null;
    const sharedOk = typeof item.shared_ok === "boolean"
      ? item.shared_ok
      : Boolean(item.ok || (reason === "version_mismatch" && sharedVer));
    byBin.set(item.bin, {
      bin: item.bin,
      ok: item.ok,
      shared_ok: sharedOk,
      seat_ver: typeof item.seat_ver === "string" ? item.seat_ver : null,
      shared_ver: sharedVer,
      reason,
    });
  }
  if (!wantedBins.every((b) => byBin.has(b))) return empty;
  const clis = wantedBins.map((b) => byBin.get(b));
  const ok = requireVersionMatch ? clis.every((c) => c.ok) : clis.every((c) => c.ok || c.shared_ok);
  return { ok, parsed: true, clis };
}

// A20-b + A1-09 + A1-11: dựng cây staging từ blob của commit (bỏ qua export-ignore), lưu manifest gốc do root giữ,
// thu hồi theo delta (bỏ qua tệp không đổi kể cả >16 MiB) và kiểm toàn bộ trên cây tạm trước khi áp vào worktree.
export const STAGE_EXPORT_PY = String.raw`import fnmatch, hashlib, json, os, subprocess, sys
sha = sys.argv[1]
WORKCFG = [p.lower() for p in json.loads(sys.argv[2])]
mf_arg = sys.argv[3] if len(sys.argv) > 3 else 'fd:3'
GIT = ['/usr/bin/git', '--no-replace-objects', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false']
def safe_rel(rel):
    if not rel or rel[0] == '/' or rel[-1] == '/' or '//' in rel or '\0' in rel: return False
    return all(p not in ('', '.', '..') and p.lower() != '.git' and not any(fnmatch.fnmatchcase(p.lower(), g) for g in WORKCFG) for p in rel.split('/'))
ls = subprocess.run(GIT + ['ls-tree', '-r', '-z', sha], stdout=subprocess.PIPE, check=True)
entries = []
for rec in ls.stdout.split(b'\0'):
    if not rec: continue
    meta, raw_path = rec.split(b'\t', 1)
    mode, typ, oid = meta.decode('ascii').split(' ')
    if typ != 'blob' or mode not in ('100644', '100755'): continue
    rel = raw_path.decode('utf-8', 'surrogateescape')
    try: rel.encode('utf-8')
    except UnicodeEncodeError: continue
    if not safe_rel(rel): continue
    entries.append((rel, mode == '100755', oid))
out = sys.stdout.buffer
files = {}
if entries:
    cf = subprocess.Popen(GIT + ['cat-file', '--batch'], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    try:
        for rel, ex, oid in entries:
            cf.stdin.write((oid + '\n').encode('ascii')); cf.stdin.flush()
            hdr = cf.stdout.readline().decode('ascii').rstrip('\n').split(' ')
            if len(hdr) != 3 or hdr[0] != oid or hdr[1] != 'blob': raise ValueError('cat_file_hdr')
            sz = int(hdr[2])
            if sz < 0: raise ValueError('cat_file_sz')
            out.write(json.dumps({'type': 'blob', 'path': rel, 'exec': ex, 'size': sz}).encode('utf-8') + b'\n')
            h = hashlib.sha256(); left = sz
            while left > 0:
                b = cf.stdout.read(min(65536, left))
                if not b: raise ValueError('cat_file_eof')
                h.update(b); out.write(b); left -= len(b)
            if cf.stdout.read(1) != b'\n': raise ValueError('cat_file_nl')
            files[rel] = {'sha256': h.hexdigest(), 'size': sz, 'exec': ex}
        cf.stdin.close()
        if cf.wait() != 0: raise ValueError('cat_file_rc')
    except BaseException:
        try: cf.kill(); cf.wait(timeout=5)
        except Exception: pass
        raise
payload = json.dumps({'version': 1, 'files': files}, separators=(',', ':')).encode('utf-8')
if mf_arg.startswith('fd:'):
    with os.fdopen(int(mf_arg[3:]), 'wb') as mf: mf.write(payload); mf.flush()
else:
    with open(mf_arg, 'wb') as mf: mf.write(payload); mf.flush()
out.write(json.dumps({'type': 'done'}).encode('utf-8') + b'\n'); out.flush()`;

export const STAGE_IMPORT_PY = String.raw`import json, os, sys
def valid_rel(rel):
    if not isinstance(rel, str) or not rel or rel[0] == '/' or rel[-1] == '/' or '//' in rel or '\0' in rel: return False
    return all(p not in ('', '.', '..') and p.lower() != '.git' for p in rel.split('/'))
def open_subdir(rfd, parts):
    cur = os.dup(rfd)
    try:
        for p in parts:
            try: os.mkdir(p, 0o700, dir_fd=cur)
            except FileExistsError: pass
            nxt = os.open(p, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=cur)
            os.close(cur); cur = nxt
        return cur
    except BaseException:
        os.close(cur); raise
inp = sys.stdin.buffer
rfd = os.open('.', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
got_done = False
try:
    while True:
        line = inp.readline()
        if not line: raise ValueError('EOF truoc done')
        msg = json.loads(line.decode('utf-8'))
        if msg.get('type') == 'done': got_done = True; break
        if msg.get('type') != 'blob': raise ValueError('ban ghi la')
        rel, sz, ex = msg['path'], int(msg['size']), bool(msg.get('exec'))
        if not valid_rel(rel) or sz < 0: raise ValueError('duong dan hoac co khong hop le')
        parts = rel.split('/'); pfd = open_subdir(rfd, parts[:-1])
        try:
            fd = os.open(parts[-1], os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o700 if ex else 0o600, dir_fd=pfd)
            try:
                left = sz
                while left > 0:
                    b = inp.read(min(65536, left))
                    if not b: raise ValueError('thieu byte')
                    left -= len(b); mv = memoryview(b)
                    while mv: mv = mv[os.write(fd, mv):]
            finally: os.close(fd)
        finally: os.close(pfd)
finally: os.close(rfd)
if not got_done: raise ValueError('thieu done')`;

export const STAGE_READER_PY = String.raw`import fnmatch, hashlib, json, os, stat, sys
WORKCFG = [p.lower() for p in json.loads(sys.argv[1])]
MF_ARG = sys.argv[2] if len(sys.argv) > 2 else ''
MAX_FILE = 16 * 1024 * 1024
def load_manifest(arg):
    if not arg: return None
    if arg.startswith('fd:'):
        with os.fdopen(int(arg[3:]), 'rb') as f: doc = json.loads(f.read().decode('utf-8'))
    else:
        with open(arg, 'rb') as f: doc = json.loads(f.read().decode('utf-8'))
    files = doc.get('files')
    if not isinstance(files, dict): raise ValueError('manifest_bad')
    return files
MANIFEST = load_manifest(MF_ARG)
def blocked_name(n): low = n.lower(); return low == '.git' or any(fnmatch.fnmatchcase(low, p) for p in WORKCFG)
out = sys.stdout.buffer
seen, blk, blk_paths, unchanged = set(), [], set(), [0]
def walk_dir(dfd, pfx):
    with os.scandir(dfd) as it: ents = sorted(list(it), key=lambda e: e.name)
    for e in ents:
        n = e.name; rel = n if not pfx else pfx + '/' + n
        if n in ('.', '..') or '/' in n or '\0' in n: blk.append({'path': rel, 'reason': 'unsafe_name'}); blk_paths.add(rel); continue
        if blocked_name(n): blk.append({'path': rel, 'reason': 'workcfg_or_git'}); blk_paths.add(rel); continue
        st = os.lstat(n, dir_fd=dfd)
        if stat.S_ISLNK(st.st_mode): blk.append({'path': rel, 'reason': 'symlink'}); blk_paths.add(rel); continue
        if stat.S_ISDIR(st.st_mode):
            sfd = os.open(n, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=dfd)
            try: walk_dir(sfd, rel)
            finally: os.close(sfd)
            continue
        if not stat.S_ISREG(st.st_mode): blk.append({'path': rel, 'reason': 'special_file'}); blk_paths.add(rel); continue
        fd = os.open(n, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC, dir_fd=dfd)
        try:
            fst = os.fstat(fd)
            if not stat.S_ISREG(fst.st_mode): blk.append({'path': rel, 'reason': 'special_file'}); blk_paths.add(rel); continue
            ex = bool(fst.st_mode & 0o100)
            base = MANIFEST.get(rel) if MANIFEST is not None else None
            if fst.st_size > MAX_FILE:
                if base is None or fst.st_size != int(base['size']) or ex != bool(base['exec']): raise ValueError('file_too_large')
                h, tot = hashlib.sha256(), 0
                while True:
                    b = os.read(fd, 65536)
                    if not b: break
                    tot += len(b); h.update(b)
                    if tot > int(base['size']): raise ValueError('file_too_large')
                if tot == int(base['size']) and h.hexdigest() == base['sha256']:
                    unchanged[0] += 1; seen.add(rel); continue
                raise ValueError('file_too_large')
            chunks, tot, h = [], 0, hashlib.sha256()
            while True:
                b = os.read(fd, 65536)
                if not b: break
                tot += len(b)
                if tot > MAX_FILE: raise ValueError('file_too_large')
                h.update(b); chunks.append(b)
            data = b''.join(chunks)
        finally: os.close(fd)
        seen.add(rel)
        if base is not None and tot == int(base['size']) and ex == bool(base['exec']) and h.hexdigest() == base['sha256']:
            unchanged[0] += 1; continue
        out.write(json.dumps({'type': 'file', 'path': rel, 'exec': ex, 'size': tot}).encode('utf-8') + b'\n')
        out.write(data)
rfd = os.open('.', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
try: walk_dir(rfd, '')
finally: os.close(rfd)
if MANIFEST is not None:
    def is_blocked(rel):
        parts = rel.split('/')
        return any('/'.join(parts[:i]) in blk_paths for i in range(1, len(parts) + 1))
    for rel in sorted(MANIFEST.keys()):
        if rel not in seen and not is_blocked(rel):
            out.write(json.dumps({'type': 'delete', 'path': rel}).encode('utf-8') + b'\n')
out.write(json.dumps({'type': 'done', 'blocked': blk, 'unchanged': unchanged[0]}).encode('utf-8') + b'\n'); out.flush()`;

export const STAGE_WRITER_PY = String.raw`import fnmatch, hashlib, json, os, re, stat, sys
WORKCFG = [p.lower() for p in json.loads(sys.argv[1])]
MF_ARG = sys.argv[2] if len(sys.argv) > 2 else ''
MAX_FILE = 16 * 1024 * 1024
STALE_TMP_RE = re.compile(r'^\.ao-rec-tmp-[0-9a-f]{12}$')
def load_manifest(arg):
    if not arg: return None
    if arg.startswith('fd:'):
        with os.fdopen(int(arg[3:]), 'rb') as f: doc = json.loads(f.read().decode('utf-8'))
    else:
        with open(arg, 'rb') as f: doc = json.loads(f.read().decode('utf-8'))
    files = doc.get('files')
    if not isinstance(files, dict): raise ValueError('manifest_bad')
    return files
MANIFEST = load_manifest(MF_ARG)
def valid_rel(rel):
    if not isinstance(rel, str) or not rel or rel[0] == '/' or rel[-1] == '/' or '//' in rel or '\0' in rel: return False
    return all(p not in ('', '.', '..') and p.lower() != '.git' and not any(fnmatch.fnmatchcase(p.lower(), g) for g in WORKCFG) for p in rel.split('/'))
def rmtree_fd(pfd, name):
    try: st = os.lstat(name, dir_fd=pfd)
    except FileNotFoundError: return
    if stat.S_ISDIR(st.st_mode) and not stat.S_ISLNK(st.st_mode):
        dfd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=pfd)
        try:
            with os.scandir(dfd) as it: names = [e.name for e in it]
            for n in names: rmtree_fd(dfd, n)
        finally: os.close(dfd)
        os.rmdir(name, dir_fd=pfd)
    else: os.unlink(name, dir_fd=pfd)
def clean_stale_tmps(rfd, keep_name):
    with os.scandir(rfd) as it: names = [e.name for e in it]
    for n in names:
        if n == keep_name or not STALE_TMP_RE.fullmatch(n): continue
        try:
            st = os.lstat(n, dir_fd=rfd)
            if stat.S_ISDIR(st.st_mode) and not stat.S_ISLNK(st.st_mode): rmtree_fd(rfd, n)
        except OSError: pass
def inspect_wt(rfd, rel):
    parts = rel.split('/'); cur = os.dup(rfd)
    try:
        for i, p in enumerate(parts):
            try: st = os.lstat(p, dir_fd=cur)
            except FileNotFoundError: return ('missing', None)
            sub = '/'.join(parts[:i + 1])
            if stat.S_ISLNK(st.st_mode): return ('symlink', sub)
            if i < len(parts) - 1:
                if stat.S_ISDIR(st.st_mode):
                    nxt = os.open(p, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=cur)
                    os.close(cur); cur = nxt; continue
                return ('file_ancestor' if stat.S_ISREG(st.st_mode) else 'special_ancestor', sub)
            if stat.S_ISREG(st.st_mode): return ('file', sub)
            if stat.S_ISDIR(st.st_mode): return ('dir', sub)
            return ('special', sub)
    finally: os.close(cur)
def mf_spec(rel):
    e = MANIFEST.get(rel) if MANIFEST is not None else None
    if isinstance(e, dict):
        sz, ex, sha = e.get('size'), e.get('exec'), e.get('sha256')
    elif isinstance(e, (list, tuple)) and len(e) == 3:
        sz, ex, sha = e
    else:
        return None
    if (isinstance(sz, int) and not isinstance(sz, bool) and sz >= 0
            and isinstance(ex, bool) and isinstance(sha, str) and len(sha) == 64):
        return (sz, ex, sha)
    return None
def collect_dir_conflicts(rfd, rel_dir, conflicts):
    parts = rel_dir.split('/'); cur = os.dup(rfd); found = [False]
    try:
        for p in parts:
            nxt = os.open(p, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=cur)
            os.close(cur); cur = nxt
        def walk(dfd, pfx):
            with os.scandir(dfd) as it: ents = list(it)
            for e in ents:
                n = e.name; sub = pfx + '/' + n
                if n.lower() == '.git': return False
                st = os.lstat(n, dir_fd=dfd)
                if stat.S_ISLNK(st.st_mode): return False
                if stat.S_ISDIR(st.st_mode):
                    sfd = os.open(n, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=dfd)
                    try:
                        if not walk(sfd, sub): return False
                    finally: os.close(sfd)
                elif stat.S_ISREG(st.st_mode):
                    found[0] = True; conflicts.add(sub)
                else: return False
            return True
        if not walk(cur, rel_dir): return False
        if not found[0]: conflicts.add(rel_dir)
        return True
    finally: os.close(cur)
def dir_fully_deleted(rfd, rel_dir, deletes, conflicts):
    parts = rel_dir.split('/'); cur = os.dup(rfd); has_del = any(d.startswith(rel_dir + '/') for d in deletes)
    try:
        for p in parts:
            nxt = os.open(p, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=cur)
            os.close(cur); cur = nxt
        def check(dfd, pfx):
            with os.scandir(dfd) as it: ents = list(it)
            for e in ents:
                n = e.name; sub = pfx + '/' + n
                if n.lower() == '.git': return False
                st = os.lstat(n, dir_fd=dfd)
                if stat.S_ISLNK(st.st_mode): return False
                if stat.S_ISDIR(st.st_mode):
                    sfd = os.open(n, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=dfd)
                    try:
                        if not check(sfd, sub): return False
                    finally: os.close(sfd)
                elif stat.S_ISREG(st.st_mode):
                    if sub not in deletes:
                        conflicts.add(sub)
                    else:
                        ms = mf_spec(sub)
                        if ms is None or not same_wt_file(rfd, sub, ms[0], ms[1], ms[2], True):
                            conflicts.add(sub)
                else: return False
            return True
        if not check(cur, rel_dir): return False
        if not has_del: conflicts.add(rel_dir)
        return True
    finally: os.close(cur)
def dir_matches_put_delta(rfd, rel_dir, puts, put_dirs, deletes, conflicts):
    parts = rel_dir.split('/'); cur = os.dup(rfd)
    try:
        for p in parts:
            nxt = os.open(p, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=cur)
            os.close(cur); cur = nxt
        def check(dfd, pfx):
            with os.scandir(dfd) as it: ents = list(it)
            for e in ents:
                n = e.name; sub = pfx + '/' + n
                if n.lower() == '.git': return False
                st = os.lstat(n, dir_fd=dfd)
                if stat.S_ISLNK(st.st_mode): return False
                if stat.S_ISDIR(st.st_mode):
                    if sub not in put_dirs:
                        if not collect_dir_conflicts(rfd, sub, conflicts): return False
                        continue
                    sfd = os.open(n, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=dfd)
                    try:
                        if not check(sfd, sub): return False
                    finally: os.close(sfd)
                elif stat.S_ISREG(st.st_mode):
                    if sub in puts:
                        _, pex, psz, psha = puts[sub]
                        if not same_wt_file(rfd, sub, psz, pex, psha): conflicts.add(sub)
                    elif sub in deletes:
                        ms = mf_spec(sub)
                        if ms is None or not same_wt_file(rfd, sub, ms[0], ms[1], ms[2], True): conflicts.add(sub)
                    else:
                        conflicts.add(sub)
                else: return False
            return True
        return check(cur, rel_dir)
    finally: os.close(cur)
# C3-02: eol=True khi so voi ban goc trong kho; tep checkout kieu CRLF (.gitattributes eol=crlf) van la chua ai sua.
def same_wt_file(rfd, rel, want_sz, want_ex, want_sha, eol=False):
    parts = rel.split('/'); cur = os.dup(rfd)
    try:
        for p in parts[:-1]:
            try: nxt = os.open(p, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=cur)
            except OSError: return False
            os.close(cur); cur = nxt
        try: fd = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC, dir_fd=cur)
        except OSError: return False
        try:
            st = os.fstat(fd)
            if not stat.S_ISREG(st.st_mode) or bool(st.st_mode & 0o100) != want_ex: return False
            crlf = eol and want_sz < st.st_size <= want_sz * 2
            if st.st_size != want_sz and not crlf: return False
            h = hashlib.sha256(); tot = 0; tail = b''
            while True:
                b = os.read(fd, 65536)
                if not b: break
                if crlf:
                    b = tail + b; tail = b'\r' if b.endswith(b'\r') else b''
                    if tail: b = b[:-1]
                    if b'\0' in b or b.count(b'\n') != b.count(b'\r\n'): return False
                    b = b.replace(b'\r\n', b'\n')
                tot += len(b)
                if tot > want_sz: return False
                h.update(b)
            h.update(tail); tot += len(tail)
            return tot == want_sz and h.hexdigest() == want_sha
        finally: os.close(fd)
    finally: os.close(cur)
def rmdir_empty_tree(rfd, rel_dir):
    parts = rel_dir.split('/'); cur = os.dup(rfd)
    try:
        for p in parts[:-1]:
            try: nxt = os.open(p, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=cur)
            except FileNotFoundError: return
            os.close(cur); cur = nxt
        def wipe(pfd, name):
            try: st = os.lstat(name, dir_fd=pfd)
            except FileNotFoundError: return
            if not stat.S_ISDIR(st.st_mode) or stat.S_ISLNK(st.st_mode): return
            dfd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=pfd)
            try:
                with os.scandir(dfd) as it: names = [e.name for e in it]
                for n in names: wipe(dfd, n)
            finally: os.close(dfd)
            os.rmdir(name, dir_fd=pfd)
        wipe(cur, parts[-1])
    finally: os.close(cur)
def open_subdir(rfd, parts):
    cur = os.dup(rfd)
    try:
        for p in parts:
            try: os.mkdir(p, 0o700, dir_fd=cur)
            except FileExistsError: pass
            nxt = os.open(p, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=cur)
            os.close(cur); cur = nxt
        return cur
    except BaseException:
        os.close(cur); raise
def unlink_and_prune_parents(rfd, rel):
    parts = rel.split('/'); fds = [os.dup(rfd)]
    try:
        for p in parts[:-1]:
            try: nxt = os.open(p, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=fds[-1])
            except FileNotFoundError: return
            fds.append(nxt)
        try: st = os.lstat(parts[-1], dir_fd=fds[-1])
        except FileNotFoundError: st = None
        if st is not None:
            if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode): raise ValueError('dich xoa khong hop le')
            os.unlink(parts[-1], dir_fd=fds[-1])
        for i in range(len(parts) - 2, -1, -1):
            try: os.rmdir(parts[i], dir_fd=fds[i])
            except OSError: break
    finally:
        for fd in reversed(fds): os.close(fd)
inp = sys.stdin.buffer
rfd = os.open('.', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
tmp_name = '.ao-rec-tmp-' + os.urandom(6).hex()
os.mkdir(tmp_name, 0o700, dir_fd=rfd)
tdfd = os.open(tmp_name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=rfd)
puts, deletes, blk, unchanged, seq, skipped = {}, set(), None, 0, 0, 0
try:
    while True:
        line = inp.readline()
        if not line: raise ValueError('EOF truoc done')
        msg = json.loads(line.decode('utf-8'))
        typ = msg.get('type')
        if typ == 'done': blk = msg.get('blocked', []); unchanged = int(msg.get('unchanged', 0)); break
        if typ == 'delete':
            if MANIFEST is None: raise ValueError('delete khong co manifest')
            rel = msg.get('path')
            if not valid_rel(rel) or rel not in MANIFEST or rel in puts or rel in deletes: raise ValueError('duong dan xoa khong hop le')
            deletes.add(rel); continue
        if typ != 'file': raise ValueError('ban ghi la')
        rel, sz, ex = msg.get('path'), int(msg['size']), bool(msg.get('exec'))
        if (not valid_rel(rel) or rel == tmp_name or rel.startswith(tmp_name + '/')
                or sz < 0 or sz > MAX_FILE or rel in puts or rel in deletes):
            raise ValueError('duong dan hoac co khong hop le')
        tn = 'f' + str(seq); seq += 1
        fd = os.open(tn, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o700 if ex else 0o600, dir_fd=tdfd)
        h = hashlib.sha256()
        try:
            left = sz
            while left > 0:
                b = inp.read(min(65536, left))
                if not b: raise ValueError('thieu byte')
                h.update(b); left -= len(b); mv = memoryview(b)
                while mv: mv = mv[os.write(fd, mv):]
        finally: os.close(fd)
        puts[rel] = (tn, ex, sz, h.hexdigest())
    put_dirs = set()
    for rel in puts:
        parts = rel.split('/')
        for i in range(1, len(parts)): put_dirs.add('/'.join(parts[:i]))
    if any(rel in put_dirs for rel in puts): raise ValueError('xung dot tep va thu muc')
    conflicts = set()
    skip_deletes = set()
    for rel in sorted(deletes):
        k, info = inspect_wt(rfd, rel)
        if k == 'missing': skip_deletes.add(rel); continue
        if k == 'file':
            ms = mf_spec(rel)
            if ms is None: raise ValueError('manifest_bad')
            if not same_wt_file(rfd, rel, ms[0], ms[1], ms[2], True): conflicts.add(rel)
            continue
        if k == 'dir':
            if rel in put_dirs:
                if not dir_matches_put_delta(rfd, rel, puts, put_dirs, deletes, conflicts):
                    raise ValueError('dich xoa khong hop le')
                skip_deletes.add(rel); continue
            if not collect_dir_conflicts(rfd, rel, conflicts): raise ValueError('dich xoa khong hop le')
            continue
        if k == 'file_ancestor':
            if info in puts:
                _, pex, psz, psha = puts[info]
                if not same_wt_file(rfd, info, psz, pex, psha): conflicts.add(info)
                skip_deletes.add(rel); continue
            conflicts.add(info); continue
        raise ValueError('dich xoa khong hop le')
    replace_dirs = []
    for rel in sorted(puts.keys()):
        _, ex, sz, digest = puts[rel]
        k, info = inspect_wt(rfd, rel)
        if k == 'missing':
            if MANIFEST is not None and rel in MANIFEST: conflicts.add(rel)
            continue
        if k == 'file':
            if MANIFEST is not None:
                if same_wt_file(rfd, rel, sz, ex, digest): continue
                ms = mf_spec(rel)
                if ms is not None and same_wt_file(rfd, rel, ms[0], ms[1], ms[2], True): continue
                conflicts.add(rel)
            continue
        if k == 'file_ancestor':
            if info in deletes: continue
            if MANIFEST is not None: conflicts.add(info); continue
            raise ValueError('dich khong phai tep thuong')
        if k == 'dir':
            if MANIFEST is not None:
                if not dir_fully_deleted(rfd, rel, deletes, conflicts):
                    raise ValueError('dich khong phai tep thuong')
                replace_dirs.append(rel); continue
            raise ValueError('dich khong phai tep thuong')
        raise ValueError('dich khong phai tep thuong')
    if conflicts:
        items = sorted(conflicts)
        print('AO_RECOVER_CONFLICT=' + json.dumps({'files': items[:10], 'total': len(items)}, separators=(',', ':')))
        sys.exit(2)
    clean_stale_tmps(rfd, tmp_name)
    for rel in sorted(deletes - skip_deletes, key=lambda x: (-x.count('/'), x)): unlink_and_prune_parents(rfd, rel)
    for rel in replace_dirs: rmdir_empty_tree(rfd, rel)
    for rel in sorted(puts.keys()):
        tn, ex, sz, digest = puts[rel]
        if same_wt_file(rfd, rel, sz, ex, digest):
            skipped += 1; continue
        parts = rel.split('/'); pfd = open_subdir(rfd, parts[:-1])
        try: os.replace(tn, parts[-1], src_dir_fd=tdfd, dst_dir_fd=pfd)
        finally: os.close(pfd)
    if MANIFEST is None:
        kept_set = set(puts.keys())
        def prune(dfd, pfx):
            with os.scandir(dfd) as it: ents = list(it)
            for e in ents:
                n = e.name
                if not pfx and n in ('.git', tmp_name): continue
                rel = n if not pfx else pfx + '/' + n; st = os.lstat(n, dir_fd=dfd)
                if stat.S_ISDIR(st.st_mode) and not stat.S_ISLNK(st.st_mode):
                    sfd = os.open(n, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=dfd)
                    try: prune(sfd, rel)
                    finally: os.close(sfd)
                    try: os.rmdir(n, dir_fd=dfd)
                    except OSError: pass
                elif rel not in kept_set: os.unlink(n, dir_fd=dfd)
        prune(rfd, '')
finally:
    os.close(tdfd)
    try: rmtree_fd(rfd, tmp_name)
    except OSError: pass
    os.close(rfd)
kept_total = len(puts) if MANIFEST is None else (len(puts) + unchanged)
out_doc = {'kept': kept_total, 'blocked': blk or [], 'changed': len(puts), 'deleted': len(deletes), 'unchanged': unchanged, 'skipped': skipped}
print('AO_RECOVER_JSON=' + json.dumps(out_doc, separators=(',', ':')))`;

const STAGE_UID_CHECK = `suid=$(/usr/bin/id -u ${SEAT_USER}) && sgid=$(/usr/bin/id -g ${SEAT_USER}) || exit 3
tuid=$(/usr/bin/id -u "$target_user") && tgid=$(/usr/bin/id -g "$target_user") || exit 4
[ "$suid" -gt 0 ] && [ "$tuid" = "$want_uid" ] && [ "$tuid" -ge 1001 ] && [ "$tuid" -ne "$suid" ] || exit 5`;

const STAGE_TREE_SH = [
  "set -euo pipefail",
  "repo_dir=$1; sha=$2; dest_dir=$3; target_user=$4; want_uid=$5; exporter=$6; importer=$7; workcfg=$8",
  'manifest="${dest_dir}.manifest.json"',
  STAGE_UID_CHECK,
  `/usr/bin/install -d -m 0700 -o root -g root -- /var/lib/orchestra ${WS_STAGE_ROOT}`,
  `[ ! -L /var/lib/orchestra ] && [ ! -L ${WS_STAGE_ROOT} ] || exit 6`,
  "umask 077",
  '/bin/rm -rf --one-file-system -- "$dest_dir" "$manifest"',
  `trap 'rc=$?; if [ "$rc" -ne 0 ]; then /bin/rm -rf --one-file-system -- "$dest_dir" "$manifest"; fi' EXIT`,
  '/usr/bin/install -d -m 0700 -o "$target_user" -g "$target_user" -- "$dest_dir"',
  ': > "$manifest" && /bin/chmod 0600 -- "$manifest"',
  "( /usr/bin/unshare -n -- /bin/sh -c 'cd -P -- \"$1\" && [ \"$PWD\" = \"$1\" ]"
    + ' && exec /usr/bin/setpriv --reuid="$3" --regid="$4" --clear-groups --no-new-privs --'
    + ` /usr/bin/env -i HOME=/home/${SEAT_USER} PATH=/usr/bin:/bin LC_ALL=C`
    + " GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0 GIT_NO_LAZY_FETCH=1 GIT_ALLOW_PROTOCOL=none"
    + ` /usr/bin/python3 -I -S -c "$5" "$2" "$6" "fd:3"' sh "$repo_dir" "$sha" "$suid" "$sgid" "$exporter" "$workcfg" 3>"$manifest" )`
    + ' | ( umask 077; cd -P -- "$dest_dir" && [ "$PWD" = "$dest_dir" ]'
    + ' && exec /usr/bin/setpriv --reuid="$tuid" --regid="$tgid" --clear-groups --no-new-privs --'
    + ' /usr/bin/env -i /usr/bin/python3 -I -S -c "$importer" )',
  '[ ! -e "$dest_dir/.git" ] && [ ! -L "$dest_dir/.git" ] || exit 7',
  '[ -f "$manifest" ] && [ ! -L "$manifest" ] && [ "$(/usr/bin/stat -c \'%u:%g:%a\' -- "$manifest")" = "0:0:600" ] || exit 7',
  "echo AO_STAGE_OK=1",
].join("\n");

const RECOVER_TREE_SH = [
  "set -euo pipefail",
  "stage_dir=$1; worktree=$2; target_user=$3; want_uid=$4; reader=$5; writer=$6; workcfg=$7",
  'manifest="${stage_dir}.manifest.json"',
  STAGE_UID_CHECK,
  `[ -d "$stage_dir" ] && [ ! -L "$stage_dir" ] && [ "$(/usr/bin/stat -c '%u:%a' -- "$stage_dir")" = "\${tuid}:700" ] || exit 6`,
  `[ -f "$manifest" ] && [ ! -L "$manifest" ] && [ "$(/usr/bin/stat -c '%u:%g:%a' -- "$manifest")" = "0:0:600" ] || exit 6`,
  `[ -d "$worktree" ] && [ ! -L "$worktree" ] && [ "$(/usr/bin/stat -c '%u' -- "$worktree")" = "$suid" ] || exit 6`,
  'exec 3<"$manifest" 4<"$manifest"',
  '( cd -P -- "$stage_dir" && [ "$PWD" = "$stage_dir" ] && exec 4<&-'
    + ' && exec /usr/bin/setpriv --reuid="$tuid" --regid="$tgid" --clear-groups --no-new-privs --'
    + ' /usr/bin/env -i /usr/bin/python3 -I -S -c "$reader" "$workcfg" "fd:3" )'
    + ' | ( cd -P -- "$worktree" && [ "$PWD" = "$worktree" ] && exec 3<&-'
    + ' && exec /usr/bin/setpriv --reuid="$suid" --regid="$sgid" --clear-groups --no-new-privs --'
    + ' /usr/bin/env -i /usr/bin/python3 -I -S -c "$writer" "$workcfg" "fd:4" )',
].join("\n");

async function runStageBash({ run, distro, account, stageDir, code, validExtra, script, makeArgs, signal = null }) {
  signal?.throwIfAborted();
  const acct = normalizeAccount(account, distro);
  const failOp = () => { throw Object.assign(new Error(code), { code }); };
  if (typeof run !== "function" || !NAME_RE.test(distro ?? "") || !acct?.isManaged || !WS_STAGE_RE.test(stageDir ?? "") || !validExtra) failOp();
  const r = await run(
    ["-d", distro, "-u", "root", "--cd", "/", "-e", "/usr/bin/env", "-i", "/bin/bash", "-c", script, "bash", ...makeArgs(acct)],
    { timeoutMs: 120000, ...(signal ? { signal } : {}) },
  );
  return { r, failOp };
}

export async function stageWoTree(run, distro, { repoDir, ref, stageDir, account, signal = null }) {
  const { r, failOp } = await runStageBash({
    run, distro, account, stageDir, code: "WO_STAGE", signal,
    validExtra: STAGE_REPO_RE.test(repoDir ?? "") && STAGE_SHA_RE.test(ref ?? ""),
    script: STAGE_TREE_SH,
    makeArgs: (a) => [repoDir, ref, stageDir, a.linux_user, String(a.uid), STAGE_EXPORT_PY, STAGE_IMPORT_PY, JSON.stringify(WORKCFG_NAMES)],
  });
  if (r?.code !== 0 || !/^AO_STAGE_OK=1$/m.test(String(r.out ?? ""))) failOp();
  return { stageDir };
}

export async function recoverWoTree(run, distro, { stageDir, worktree, account, signal = null }) {
  const { r, failOp } = await runStageBash({
    run, distro, account, stageDir, code: "WO_STAGE_RECOVER", signal,
    validExtra: STAGE_WORKTREE_RE.test(worktree ?? ""),
    script: RECOVER_TREE_SH,
    makeArgs: (a) => [stageDir, worktree, a.linux_user, String(a.uid), STAGE_READER_PY, STAGE_WRITER_PY, JSON.stringify(WORKCFG_NAMES)],
  });
  const outStr = String(r?.out ?? "");
  if (r?.code !== 0) {
    const cLines = outStr.split(/\r?\n/).filter((l) => l.startsWith("AO_RECOVER_CONFLICT="));
    if (cLines.length === 1) {
      let parsed;
      try { parsed = JSON.parse(cLines[0].slice("AO_RECOVER_CONFLICT=".length)); } catch { parsed = null; }
      if (parsed && Array.isArray(parsed.files) && parsed.files.length && parsed.files.every((f) => typeof f === "string" && f)) {
        const files = parsed.files.slice(0, 10);
        const total = Number.isInteger(parsed.total) && parsed.total >= files.length ? parsed.total : files.length;
        const extra = total > files.length ? ` và ${total - files.length} tệp khác` : "";
        const msg = `WO_STAGE_CONFLICT: Thư mục làm việc có tệp đã sửa tay (${files.join(", ")}${extra}); `
          + "đã dừng trước khi ghi đè và vẫn giữ phần mã chờ thu hồi. Hãy cất phần sửa tay hoặc đưa các tệp này về bản gốc rồi bấm Thử thu hồi lại.";
        throw Object.assign(new Error(msg), { code: "WO_STAGE_CONFLICT", files, total });
      }
    }
    failOp();
  }
  const lines = outStr.split(/\r?\n/).filter((l) => l.startsWith("AO_RECOVER_JSON="));
  if (lines.length !== 1) failOp();
  let parsed;
  try { parsed = JSON.parse(lines[0].slice("AO_RECOVER_JSON=".length)); } catch { parsed = null; }
  if (!parsed || !Number.isInteger(parsed.kept) || !Array.isArray(parsed.blocked)) failOp();
  return parsed;
}

export async function cleanupWoStage(run, distro, stageDir, { signal = null } = {}) {
  signal?.throwIfAborted();
  if (typeof run !== "function" || !NAME_RE.test(distro ?? "") || !WS_STAGE_RE.test(stageDir ?? "")) return false;
  const args = ["-d", distro, "-u", "root", "--cd", "/", "-e", "/bin/rm", "-rf", "--one-file-system", "--", stageDir, `${stageDir}.manifest.json`];
  return (await run(args, { timeoutMs: 30000, ...(signal ? { signal } : {}) }).catch(() => null))?.code === 0;
}
