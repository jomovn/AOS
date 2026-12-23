// A26 II-B1/B2. Chỉ lấy byte qua tiến trình root sau khi dọn phiên ghế.
import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync,
  readFileSync, realpathSync, writeFileSync,
} from "node:fs";
import path from "node:path";
import { cleanOutput, hasTypedSecret } from "./logfilter.mjs";
import { baselineSha256, buildBaselineManifest, canonicalJson, isPlanFile, sha256Hex } from "./plan-gate.mjs";
import { SECRET_PATTERNS } from "./profiles.mjs";
import { checkWindowsAcls } from "./project-store.mjs";
import { PYTHON_BIN, strictMark } from "./pty.mjs";

const PROJECT = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const MAX_FILE = 256 * 1024;
const MAX_TOTAL = 1024 * 1024;
const MAX_FILES = 32;
const MAX_MANIFEST = 256 * 1024;
// Nhận khóa đứng riêng, không coi mọi SHA dài trong tài liệu là bí mật.
// Bỏ đúng các mẫu bắt mọi chuỗi dài (SHA-256 hex), không dựa vào thứ tự trong profiles.mjs.
const KEY_PATTERNS = SECRET_PATTERNS.filter((re) => !re.global && !re.sticky && !re.test("0".repeat(64)));
const utf8 = new TextDecoder("utf-8", { fatal: true });
const fail = (code) => { throw Object.assign(new Error(code), { code }); };
const matches = (re, value) => typeof value === "string" && re.test(value);
const exact = (obj, keys) => obj !== null && typeof obj === "object" && !Array.isArray(obj)
  && Object.keys(obj).length === keys.length && keys.every((key) => Object.hasOwn(obj, key));

export function planDraftDir(project) {
  if (!matches(PROJECT, project) || project.endsWith(".plan")) fail("PLAN_DRAFT_PROJECT");
  return "/home/seat/work/" + project + ".plan";
}

// Ghim từng thư mục bằng fd, không tra lại đường dẫn qua thư mục ghế có thể đổi.
const TREE_PY = String.raw`
import os, pwd, re, stat, sys
from contextlib import contextmanager

def require(ok):
    if not ok: raise ValueError()

@contextmanager
def directory(parent, name):
    st = os.lstat(name, dir_fd=parent)
    require(stat.S_ISDIR(st.st_mode))
    fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
    try:
        require(os.path.samestat(st, os.fstat(fd)))
        yield fd
        require(os.path.samestat(st, os.lstat(name, dir_fd=parent)))
    finally:
        os.close(fd)

@contextmanager
def workspace():
    require(os.getuid() == 0 and os.getcwd() == '/' and sys.flags.isolated and sys.flags.no_site)
    project, = sys.argv[1:]
    require(re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,63}', project) and not project.endswith('.plan'))
    with directory(None, '/home') as home, directory(home, 'seat') as seat, directory(seat, 'work') as work:
        yield work, project, project + '.plan'

def seat_owner(src):
    user = pwd.getpwnam('seat')
    require(user.pw_uid > 0 and os.fstat(src).st_uid == user.pw_uid)
    return user
`;

export const PREPARE_DRAFT_PY = TREE_PY + String.raw`
def remove(parent, name):
    st = os.lstat(name, dir_fd=parent)
    require(st.st_dev == os.fstat(parent).st_dev)
    if stat.S_ISREG(st.st_mode):
        os.unlink(name, dir_fd=parent)
    else:
        require(stat.S_ISDIR(st.st_mode))
        with directory(parent, name) as fd:
            for entry in os.listdir(fd):
                remove(fd, entry)
        os.rmdir(name, dir_fd=parent)

def handover(fd, user):
    os.fchmod(fd, 0o700)
    os.fchown(fd, user.pw_uid, user.pw_gid)

try:
    with workspace() as (work, project, draft), directory(work, project) as src:
        user = seat_owner(src)
        try: os.lstat(draft, dir_fd=work)
        except FileNotFoundError: pass
        else: remove(work, draft)
        os.mkdir(draft, 0o700, dir_fd=work)
        with directory(work, draft) as root:
            require(os.fstat(root).st_uid == 0)
            os.mkdir('plan', 0o700, dir_fd=root)
            with directory(root, 'plan') as plan:
                handover(plan, user)
            handover(root, user)
    print('P=OK')
except Exception:
    print('P=ERR:PREPARE')
`;

export const SNAPSHOT_SOURCE_PY = TREE_PY + String.raw`
import hashlib, json, subprocess

def git(*args, detached=False):
    cmd = ['/usr/bin/git', '--no-replace-objects', '-c', 'safe.directory=' + source,
           '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-C', source, *args]
    env = dict(PATH='/usr/bin:/bin', LC_ALL='C', GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL='/dev/null',
               GIT_TERMINAL_PROMPT='0', GIT_OPTIONAL_LOCKS='0', GIT_ALLOW_PROTOCOL='none', GIT_NO_LAZY_FETCH='1')
    r = subprocess.run(cmd, env=env, stdin=subprocess.DEVNULL, capture_output=True, timeout=15)
    require(not r.stderr)
    if detached and r.returncode == 1 and not r.stdout: return b''
    require(r.returncode == 0)
    return r.stdout

try:
    with workspace() as (work, project, draft), directory(work, project) as src, directory(src, '.git'):
        seat_owner(src)
        source = '/home/seat/work/' + project
        require(os.path.realpath(source) == source and os.path.samestat(os.fstat(src), os.lstat(source)))
        require(not os.path.lexists(source + '/.git/commondir'))
        # Khong cho status chay bo loc tu cau hinh repo bang root.
        keys = git('config', '--local', '--no-includes', '--name-only', '--null', '--list').lower().split(b'\0')
        require(not any(k.startswith((b'filter.', b'include.', b'includeif.', b'extensions.worktreeconfig',
                                      b'core.worktree')) for k in keys))
        head = git('rev-parse', 'HEAD').decode('ascii').removesuffix('\n')
        ref = git('symbolic-ref', '-q', 'HEAD', detached=True).decode('utf-8').removesuffix('\n')
        status = git('status', '--porcelain=v1', '-z', '--untracked-files=all')
    print(json.dumps(dict(head=head, ref=ref, status_sha256=hashlib.sha256(status).hexdigest())))
except Exception:
    sys.exit(1)
`;

export const COLLECT_DRAFT_PY = TREE_PY + String.raw`
import base64, json
PLAN_FILE = re.compile(r'^plan/(?:HIEU_Y\.md|KE_HOACH_TONG\.md|GD[1-9][0-9]?\.md|plan\.json|REPO_MAU\.md)$')
MAX_FILE, MAX_TOTAL, MAX_FILES = ${MAX_FILE}, ${MAX_TOTAL}, ${MAX_FILES}

def regular(st):
    require(stat.S_ISREG(st.st_mode) and st.st_nlink == 1 and st.st_size <= MAX_FILE)
    return st.st_dev, st.st_ino, st.st_size, st.st_ctime_ns, st.st_mtime_ns

def collect(plan):
    files, total = [], 0
    with os.scandir(plan) as entries:
        for entry in entries:
            name = entry.name
            path = 'plan/' + name
            require(len(files) < MAX_FILES and PLAN_FILE.fullmatch(path))
            st = os.lstat(name, dir_fd=plan)
            before = regular(st)
            total += st.st_size
            require(total <= MAX_TOTAL)
            fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=plan)
            with os.fdopen(fd, 'rb') as f:
                require(before == regular(os.fstat(fd)))
                data = f.read(MAX_FILE + 1)
                require(len(data) == st.st_size and before == regular(os.fstat(fd)))
            require(before == regular(os.lstat(name, dir_fd=plan)))
            files.append(dict(path=path, b64=base64.b64encode(data).decode('ascii')))
    return sorted(files, key=lambda f: f['path'])

try:
    with workspace() as (work, project, draft), directory(work, draft) as root:
        require(os.listdir(root) == ['plan'])
        with directory(root, 'plan') as plan:
            stamp = os.fstat(plan).st_ctime_ns
            files = collect(plan)
            require(stamp == os.fstat(plan).st_ctime_ns)
        require(os.listdir(root) == ['plan'])
    print(json.dumps(dict(ok=True, files=files), separators=(',', ':')))
except Exception:
    print('{"ok":false,"code":"INVALID"}')
`;

// Claude CLI để lại .claude/.cc-writes rỗng ở thư mục làm việc; cây nháp phải sạch trước khi thu và trước WO kế
// (V-03 chặn mọi WO trong distro khi thấy .claude lạ). Chỉ xóa đúng dạng đó (.claude chứa đúng .cc-writes rỗng);
// dạng khác, kể cả .claude rỗng, để nguyên cho bước thu từ chối.
export const CLEAN_DRAFT_CLI_PY = TREE_PY + String.raw`
try:
    with workspace() as (work, project, draft), directory(work, draft) as root:
        names = sorted(os.listdir(root))
        if names == ['.claude', 'plan']:
            with directory(root, '.claude') as cc:
                require(os.listdir(cc) == ['.cc-writes'])
                with directory(cc, '.cc-writes') as w: require(os.listdir(w) == [])
                os.rmdir('.cc-writes', dir_fd=cc)
            os.rmdir('.claude', dir_fd=root)
            print('C=CLEANED')
        else:
            require(names == ['plan'])
            print('C=CLEAN')
except Exception:
    print('C=ERR')
`;

export async function cleanDraftCli(run, distro, project) {
  const r = await rootRun(run, distro, project, CLEAN_DRAFT_CLI_PY, "PLAN_DRAFT_CLEAN");
  const m = /^C=(CLEAN|CLEANED)(?:\r?\n)?$/.exec(r.out);
  if (!m) fail("PLAN_DRAFT_CLEAN");
  return m[1] === "CLEANED";
}

async function rootRun(run, distro, project, script, code) {
  try {
    planDraftDir(project);
    const result = await run(["-d", distro, "-u", "root", "--cd", "/", "-e", "/usr/bin/env", "-i",
      PYTHON_BIN, "-I", "-S", "-c", script, project], { timeoutMs: 30000, preserveNul: true, maxBuffer: 2 * MAX_TOTAL });
    if (result.code !== 0 || result.err || result.truncated || typeof result.out !== "string"
        || result.out.length > 2 * MAX_TOTAL || !/^[^\r\n]+(?:\r?\n)?$/.test(result.out)) fail(code);
    return result;
  } catch { fail(code); }
}

export async function prepareDraft(run, distro, project) {
  const r = await rootRun(run, distro, project, PREPARE_DRAFT_PY, "PLAN_DRAFT_PREPARE");
  if (strictMark(r, "P", { OK: true }) !== true || !/^P=OK(?:\r?\n)?$/.test(r.out)) fail("PLAN_DRAFT_PREPARE");
  return planDraftDir(project);
}

function validSource(value) {
  return exact(value, ["head", "ref", "status_sha256"])
    && matches(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/, value.head) && matches(DIGEST, value.status_sha256)
    && (value.ref === "" || (matches(/^refs\/[^\x00-\x20\x7f]+$/, value.ref) && value.ref.isWellFormed()));
}

export async function snapshotSource(run, distro, project) {
  const r = await rootRun(run, distro, project, SNAPSHOT_SOURCE_PY, "PLAN_SOURCE");
  let value;
  try { value = JSON.parse(r.out); } catch { fail("PLAN_SOURCE"); }
  if (!validSource(value)) fail("PLAN_SOURCE");
  return value;
}

export function verifySourceUnchanged(before, after) {
  if (!validSource(before) || !validSource(after) || before.head !== after.head
      || before.ref !== after.ref || before.status_sha256 !== after.status_sha256) fail("PLAN_SOURCE_CHANGED");
}

function checkContents(name, bytes) {
  let text;
  try { text = utf8.decode(bytes); } catch { fail("PLAN_DRAFT_UTF8"); }
  let leaked;
  try {
    const plain = cleanOutput(text).normalize("NFKC").replace(/\p{Cf}/gu, "");
    leaked = hasTypedSecret(text) || KEY_PATTERNS.some((re) => re.test(plain));
  } catch { fail("PLAN_DRAFT_SECRET"); }
  if (leaked) fail("PLAN_DRAFT_SECRET");
  if (name === "plan/plan.json") {
    try { JSON.parse(text); } catch { fail("PLAN_DRAFT_JSON"); }
  }
}

export async function collectDraft(run, distro, project) {
  const r = await rootRun(run, distro, project, COLLECT_DRAFT_PY, "PLAN_DRAFT_COLLECT");
  let value;
  try { value = JSON.parse(r.out); } catch { fail("PLAN_DRAFT_COLLECT"); }
  if (!exact(value, ["ok", "files"]) || value.ok !== true || !Array.isArray(value.files)
      || value.files.length > MAX_FILES) fail("PLAN_DRAFT_INVALID");
  let total = 0;
  return value.files.map((file, i) => {
    if (!exact(file, ["path", "b64"]) || !isPlanFile(file.path)
        || (i && value.files[i - 1].path >= file.path)) fail("PLAN_DRAFT_PATH");
    if (typeof file.b64 !== "string" || file.b64.length > Math.ceil(MAX_FILE / 3) * 4) fail("PLAN_DRAFT_BASE64");
    const bytes = Buffer.from(file.b64, "base64");
    if (bytes.toString("base64") !== file.b64) fail("PLAN_DRAFT_BASE64");
    total += bytes.length;
    if (bytes.length > MAX_FILE || total > MAX_TOTAL) fail("PLAN_DRAFT_SIZE");
    checkContents(file.path, bytes);
    return { path: file.path, bytes, sha256: sha256Hex(bytes) };
  });
}

const conflict = () => fail("PLAN_BASELINE_CONFLICT");
const windows = process.platform === "win32";

// Cùng luật, cùng cache 60 giây với ProjectStore (khóa cache đổi khi quyền hay định danh mục đổi).
function checkAcl(targets, parent = "") {
  if (!windows) return;
  try { checkWindowsAcls(targets, parent); } catch { conflict(); }
}

function checkPath(name, file = false, mask = 0o077) {
  const st = lstatSync(name, { bigint: true });
  if (st.isSymbolicLink() || (file ? !st.isFile() || st.nlink !== 1n : !st.isDirectory())
      || path.relative(name, realpathSync.native(name))
      || (!windows && (st.uid !== BigInt(process.getuid()) || (st.mode & BigInt(mask))))) conflict();
  return st;
}

// Chỉ đọc: hỏi quyền của cả chuỗi thư mục trong một lần. Mục bên trong chỉ được liệt kê sau khi chuỗi này đạt.
function baselineRoot(dataDir, projectId, create, acl = checkAcl, leaf = "baselines") {
  planDraftDir(projectId);
  if (projectId.endsWith(".") || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/.test(projectId)
      || !path.isAbsolute(dataDir) || dataDir.split(/[\\/]/).includes("..")
      || (windows && !/^[a-z]:[\\/]$/i.test(path.parse(dataDir).root))) conflict();
  let dir = path.resolve(dataDir);
  checkPath(dir, false, 0o022);
  const parent = path.dirname(dir);
  if (parent === dir) conflict();
  if (!windows) {
    const st = lstatSync(parent);
    // Trong namespace, uid của thư mục hệ thống có thể đã được ánh xạ.
    if (![process.getuid(), lstatSync("/").uid].includes(st.uid)
        || ((st.mode & 0o022) && !(st.mode & 0o1000))) conflict();
  }
  if (!create) {
    const targets = [parent, dir];
    for (const part of ["projects", projectId, leaf]) {
      dir = path.join(dir, part);
      checkPath(dir);
      targets.push(dir);
    }
    acl(targets, parent);
    return dir;
  }
  acl([parent, dir], parent);
  for (const part of ["projects", projectId, leaf]) {
    dir = path.join(dir, part);
    if (!lstatSync(dir, { throwIfNoEntry: false })) mkdirSync(dir, { mode: 0o700 });
    checkPath(dir);
    acl([dir]);
  }
  return dir;
}

// A26-0b: kho cách ly K4 dùng cùng chốt thư mục dữ liệu dự án (quyền, ACL, không symlink).
export function projectDataDir(dataDir, projectId, leaf, { create = false, aclCheck: acl = checkAcl } = {}) {
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(leaf)) conflict();
  return baselineRoot(dataDir, projectId, create, acl, leaf);
}
export { checkPath as checkDataPath, readBytes as readDataBytes, writeExclusive as writeDataExclusive, checkAcl as checkDataAcl };

function readBytes(name, limit) {
  const stat = checkPath(name, true);
  const fd = openSync(name, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (!opened.isFile() || opened.nlink !== 1n || opened.ino !== stat.ino || opened.dev !== stat.dev
        || opened.size > limit) conflict();
    const bytes = readFileSync(fd);
    if (BigInt(bytes.length) !== opened.size) conflict();
    return bytes;
  } finally { closeSync(fd); }
}

function writeExclusive(name, bytes) {
  const fd = openSync(name, "wx", 0o600);
  try {
    writeFileSync(fd, bytes);
    fsyncSync(fd);
  } finally { closeSync(fd); }
}

function checkEntries(dir, expected) {
  const names = readdirSync(dir);
  if (names.length !== expected.length || names.some((name) => !expected.includes(name))) conflict();
}

function planName(file) {
  if (!isPlanFile(file)) conflict();
  return file.slice("plan/".length);
}

// aclCheck chỉ để test trên Windows thay PowerShell (như readAcl của ProjectStore).
export function readBaseline(dataDir, projectId, digest, { aclCheck: acl = checkAcl } = {}) {
  try {
    if (!matches(DIGEST, digest)) conflict();
    const dir = path.join(baselineRoot(dataDir, projectId, false, acl), digest);
    const filesDir = path.join(dir, "files");
    const plan = path.join(filesDir, "plan");
    const marker = path.join(dir, "manifest.json");
    for (const d of [dir, filesDir, plan]) checkPath(d);
    checkEntries(dir, ["files", "manifest.json"]);
    checkEntries(filesDir, ["plan"]);
    acl([dir, filesDir, plan, marker]);
    const raw = readBytes(marker, MAX_MANIFEST);
    const { manifest_version, ...input } = JSON.parse(utf8.decode(raw));
    const manifest = buildBaselineManifest(input);
    if (manifest_version !== 1 || manifest.project !== projectId || manifest.files.length > MAX_FILES
        || baselineSha256(manifest) !== digest || !raw.equals(Buffer.from(canonicalJson(manifest)))) conflict();
    const names = manifest.files.map((file) => planName(file.path));
    checkEntries(plan, names);
    acl(names.map((name) => path.join(plan, name)));
    let total = 0;
    const files = manifest.files.map((file, i) => {
      const bytes = readBytes(path.join(plan, names[i]), MAX_FILE);
      total += bytes.length;
      if (total > MAX_TOTAL || sha256Hex(bytes) !== file.sha256) conflict();
      checkContents(file.path, bytes);
      return { ...file, bytes };
    });
    return { digest, manifest, files };
  } catch { conflict(); }
}

export function writeBaseline(dataDir, projectId, manifestInput, files, { aclCheck: acl = checkAcl } = {}) {
  if (!Array.isArray(files) || files.length > MAX_FILES || manifestInput?.project !== projectId) conflict();
  let total = 0;
  const contents = new Map();
  const pins = Array.from(files, (file) => {
    const { path: name, bytes, sha256 } = file ?? {};
    if (!isPlanFile(name) || !Buffer.isBuffer(bytes) || bytes.length > MAX_FILE) conflict();
    total += bytes.length;
    const hash = sha256Hex(bytes);
    if (total > MAX_TOTAL || (sha256 !== undefined && sha256 !== hash)) conflict();
    contents.set(name, bytes);
    return { path: name, sha256: hash };
  });
  const manifest = buildBaselineManifest({ ...manifestInput, files: pins });
  const digest = baselineSha256(manifest);
  if (manifestInput.files !== undefined && baselineSha256(buildBaselineManifest(manifestInput)) !== digest) conflict();
  for (const [name, bytes] of contents) checkContents(name, bytes);

  const dir = path.join(baselineRoot(dataDir, projectId, true, acl), digest);
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (err) {
    if (err.code !== "EEXIST") throw err;
    const stored = readBaseline(dataDir, projectId, digest, { aclCheck: acl });
    if (canonicalJson(stored.manifest) !== canonicalJson(manifest)
        || stored.files.some((file) => !file.bytes.equals(contents.get(file.path)))) conflict();
    return { digest, reused: true };
  }

  // Manifest ghi cuối. Không sửa hoặc dọn bản dở khi có lỗi.
  const filesDir = path.join(dir, "files");
  const plan = path.join(filesDir, "plan");
  for (const d of [filesDir, plan]) mkdirSync(d, { mode: 0o700 });
  for (const d of [dir, filesDir, plan]) checkPath(d);
  acl([dir, filesDir, plan]);
  for (const [name, bytes] of contents) writeExclusive(path.join(plan, planName(name)), bytes);
  writeExclusive(path.join(dir, "manifest.json"), Buffer.from(canonicalJson(manifest)));
  return { digest, reused: false };
}
