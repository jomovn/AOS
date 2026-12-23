import { projectPolicy } from "./policy-rules.mjs";
import { WORKCFG_NAMES } from "./workcfg.mjs";

export const A25_HARD_DENY_FILES = Object.freeze([
  "app/core/project-store.mjs", "app/core/handoff.mjs", "app/core/project-overview.mjs",
]);
export const A26_HARD_DENY_FILES = Object.freeze([
  "app/core/reach.mjs", "app/core/release-app.mjs", "app/core/release-sample.mjs", "app/core/release-shell.mjs", "app/core/release-store.mjs", "app/core/releaser.mjs",
  "app/core/plan-api.mjs", "app/core/plan-gate.mjs", "app/core/plan-review.mjs", "app/core/plan-run.mjs", "app/core/plan-size.mjs",
  "app/core/plan-wo.mjs", "app/core/quarantine-fetch.mjs", "app/core/tap-report.mjs",
]);

export const CODER_DENY = Object.freeze([
  ...WORKCFG_NAMES.flatMap((name) => ["**/" + name, "**/" + name + "/**"]),
  "**/TRUTH_CONTRACT.json",
  "**/WORKBENCH_MANIFEST.json",
  ".github",
  ".github/**",
  // A26 II-B2: WO không phải plan không được ghi họ tệp kế hoạch (kiểm cả path và from).
  "plan",
  "plan/**",
]);

// A29 C6, C20: nhóm tệp người dùng được mở khóa theo dự án. Cấu hình công cụ AI (.claude, .mcp.json, CLAUDE.md...) và .env luôn cấm,
// vì chúng chạy lệnh hoặc đổi quyền của lượt sau.
export const CI_DENY = Object.freeze([".github", ".github/**"]);
export const PLAN_DENY = Object.freeze(["plan", "plan/**"]);
export function coderDeny(project) {
  const policy = projectPolicy(project);
  const open = [...(policy.ci_files !== "deny" ? CI_DENY : []), ...(policy.doc_files !== "deny" ? PLAN_DENY : [])];
  return open.length ? CODER_DENY.filter((glob) => !open.includes(glob)) : CODER_DENY;
}

// Dự án cho AI tự đổi gói phụ thuộc thì tệp khóa cũng được đổi, không cần mở riêng ở từng việc.
export const lockfileOk = (wo) => Boolean(wo.lockfile_allowed) || projectPolicy(wo.project).hold_deps === "auto";

export const LOCKFILES = Object.freeze([
  "**/package-lock.json",
  "**/npm-shrinkwrap.json",
  "**/pnpm-lock.yaml",
  "**/yarn.lock",
  "**/bun.lockb",
  "**/Cargo.lock",
  "**/poetry.lock",
  "**/uv.lock",
  "**/go.sum",
  "**/Gemfile.lock",
]);

function compileGlob(glob, flags) {
  if (typeof glob !== "string" || !glob || glob.includes("\0") || glob.length > 256) {
    throw new Error("WO_GLOB");
  }

  const blocks = [[]];
  let previousGlobstar = false;
  for (const layer of glob.split("/")) {
    if (layer === "**") {
      if (!previousGlobstar) blocks.push([]);
    } else {
      if (layer.includes("**")) throw new Error("WO_GLOB");
      blocks.at(-1).push(layer);
    }
    previousGlobstar = layer === "**";
  }

  let group = 0;
  // A lookahead commits the first match without backtracking into that choice.
  // Choosing the earliest fixed-width match leaves maximum room for the next wildcard.
  const commit = (build) => {
    const index = ++group;
    return "(?=(" + build() + "))\\" + index;
  };
  const compileBlock = (layers) => layers.map((layer) => {
    const parts = layer.split("*").map((part) => part.replace(
      /[?\\^$.[\]{}()+|]/g, (token) => token === "?" ? "[^/]" : "\\" + token,
    ));
    return parts[0] + parts.slice(1).map((part, index) => index === parts.length - 2
      ? "[^/]*" + part
      : commit(() => "[^/]*?" + part)).join("");
  }).join("/");

  const [prefix, ...suffixes] = blocks;
  let pattern = compileBlock(prefix);
  if (prefix.length && suffixes.length) pattern += "/";
  for (const [index, block] of suffixes.entries()) {
    if (index < suffixes.length - 1) {
      pattern += commit(() => "(?:[^/]*/)*?" + compileBlock(block) + "/");
    } else {
      pattern += block.length ? "(?:[^/]*/)*" + compileBlock(block) : "[\\s\\S]*";
    }
  }
  return new RegExp("^" + pattern + "$", flags);
}

export function globToRegExp(glob) {
  return compileGlob(glob, "u");
}

const DIFF_STATUS = /^(?:[ADMTUXB]|[CRM](?:[0-9]{1,2}|0[0-9]{2}|100))$/;

export function parseNameStatusZ(text) {
  if (text === "") return [];
  if (typeof text !== "string" || !text.endsWith("\0")) throw new Error("WO_DIFF");
  const fields = text.slice(0, -1).split("\0");
  const changes = [];
  for (let i = 0; i < fields.length;) {
    const status = fields[i++];
    if (!DIFF_STATUS.test(status)) throw new Error("WO_DIFF");
    const hasSource = status.startsWith("R") || status.startsWith("C");
    const from = hasSource ? fields[i++] : undefined;
    const path = fields[i++];
    if (!path || (hasSource && !from)) throw new Error("WO_DIFF");
    changes.push(hasSource ? { status, path, from } : { status, path });
  }
  return changes;
}

function unsafePath(path) {
  return typeof path !== "string" || path === "" || /^(?:\/|[A-Za-z]:)/.test(path) ||
    path.endsWith("/") || path.includes("//") || /[\\\x00-\x1f\x7f]/.test(path) ||
    /(?:^|\/)\.{1,2}(?:\/|$)/.test(path);
}

export function checkDiff({ changes, allow, deny = CODER_DENY, lockfileAllowed = false }) {
  const allowed = allow.map(globToRegExp);
  const denied = deny.map((glob) => compileGlob(glob, "iu"));
  const locked = lockfileAllowed ? [] : LOCKFILES.map((glob) => compileGlob(glob, "iu"));
  const violations = new Map();
  for (const change of changes) {
    const { path, from } = change;
    for (const candidate of "from" in change ? [path, from] : [path]) {
      if (violations.has(candidate)) continue;
      let reason;
      if (unsafePath(candidate)) reason = "unsafe_path";
      else if (candidate.split("/").at(-1).toLowerCase() === ".gitattributes") reason = "gitattributes";
      else if (denied.some((glob) => glob.test(candidate))) reason = "denied";
      else if (locked.some((glob) => glob.test(candidate))) reason = "lockfile";
      else if (!allowed.some((glob) => glob.test(candidate))) reason = "outside_allow";
      if (reason) violations.set(candidate, { path: candidate, reason });
    }
  }
  return { ok: violations.size === 0, violations: [...violations.values()] };
}

export function revertCommands(base, { includeIgnored = false } = {}) {
  if (typeof base !== "string" || !/^[0-9a-f]{40}$/.test(base)) throw new Error("WO_BASE");
  return [["reset", "--hard", base], ["clean", includeIgnored ? "-fdx" : "-fd"]];
}
