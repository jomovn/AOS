import { createHash, randomUUID } from "node:crypto";
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { ProjectStore } from "./project-store.mjs";
import { WORKCFG_NAMES, WORKCFG_PATTERN } from "./workcfg.mjs";

const require = createRequire(import.meta.url);
export const GIT_NO_REPLACE = "--no-replace-objects";
export const PROJECT_DATA_CLASSES = Object.freeze(["PUBLIC", "INTERNAL_SANITIZED", "BUSINESS_CONFIDENTIAL"]);

// Tên đã kiểm ở API và được truyền qua argv. Giữ cwd thật để git không nhận repo cha.
export const REGISTER_PROJECT_SCRIPT = String.raw`
set -eu
work=/home/seat/work
name=$1
cd -P "$work" && [ "$(pwd -P)" = "$work" ] || exit 11
target="./$name"
[ ! -L "$target" ] || exit 11

git_local() {
  /usr/bin/env -i HOME=/home/seat PATH=/usr/bin:/bin LC_ALL=C GIT_CONFIG_NOSYSTEM=1 \
    GIT_CONFIG_GLOBAL=/dev/null GIT_NO_LAZY_FETCH=1 GIT_ALLOW_PROTOCOL=none \
    /usr/bin/git ${GIT_NO_REPLACE} -c core.hooksPath=/dev/null -c core.fsmonitor=false \
    -c gc.auto=0 -c maintenance.auto=false -c user.name=AI-Orchestra -c user.email=orchestra@localhost "$@"
}
if [ -e "$target" ]; then
  [ -d "$target" ] || exit 12
  cd -P "$target" && [ "$(pwd -P)" = "$work/$name" ] || exit 11
  # find -P cũng thấy symlink đứt có tên cấu hình, nhưng không đi theo symlink.
  hit=$(/usr/bin/find -P . -path './.git' -prune -o \
    \( ${WORKCFG_NAMES.map((name) => `-iname '${name}'`).join(" -o ")} \) \
    -printf x -quit) || exit 12
  [ -z "$hit" ] || exit 13
  [ -d .git ] && [ ! -L .git ] || { [ ! -L .git ] || exit 11; exit 12; }
  [ "$(git_local rev-parse --show-toplevel)" = "$work/$name" ] || exit 12
  head=$(git_local rev-parse --verify -q HEAD) || [ "$?" -eq 1 ] || exit 12
  # Tên Git phân cách bằng NUL. Bản ghi rỗng xác nhận cả hai lệnh đã chạy xong.
  {
    git_local ls-files -z || exit 12
    if [ -n "$head" ]; then
      git_local ls-tree -r -t -z --name-only "$head" || exit 12
    fi
    printf '\000'
  } | LC_ALL=C /usr/bin/awk -v RS='\0' '
    /^$/ { complete = 1 }
    tolower($0) ~ /(^|\/)(${WORKCFG_PATTERN.replaceAll("/", "\\/")})(\/|$)/ { blocked = 1 }
    END { if (!complete) exit 12; if (blocked) exit 13 }
  ' || exit "$?"
else
  # Chỉ công bố thư mục sau khi đã tạo commit, kể cả khi lần tạo trước bị lỗi.
  tmp=$(/usr/bin/mktemp -d ./.ao-project.XXXXXXXX) || exit 14
  trap '/usr/bin/rm -rf -- "$tmp"' EXIT
  git_local -C "$tmp" init -q -b main --template= || exit 14
  git_local -C "$tmp" commit -q --allow-empty --no-gpg-sign -m "Initial commit" || exit 14
  /usr/bin/mv -nT -- "$tmp" "$target" && [ ! -e "$tmp" ] || exit 14
  trap - EXIT
fi
echo PROJECT_READY=1
`;

// Chỉ chuyển tên và dấu vân tay từng mục ra khỏi distro.
export const PROJECT_GIT_FILES = String.raw`
import hashlib, json, os, pwd, re, stat, sys

common = sys.argv[1] + '/.git'
if (os.path.realpath(common) != common or not os.path.isdir(common)
        or os.path.lexists(common + '/commondir')):
    sys.exit(1)
entries = {}
total = 0

def record(path, entry):
    name = path.removeprefix(common + '/')
    name.encode('utf-8')
    entries[name] = entry
    if len(entries) > 10000:
        raise ValueError('too many entries')

def read(path, st):
    global total
    fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
    with os.fdopen(fd, 'rb') as f:
        before = os.fstat(f.fileno())
        if not stat.S_ISREG(before.st_mode) or not os.path.samestat(before, st):
            raise ValueError('file replaced')
        data = f.read(16 * 1024 * 1024 + 1)
        after = os.fstat(f.fileno())
    total += len(data)
    if total > 64 * 1024 * 1024 or len(data) > 16 * 1024 * 1024:
        raise ValueError('config too large')
    if (before.st_ctime_ns, before.st_mtime_ns, before.st_size) != (
            after.st_ctime_ns, after.st_mtime_ns, after.st_size):
        raise ValueError('file changed')
    return data

def directives(data):
    # Parse quoted values, comments and continued lines without asking Git.
    text = data.decode('utf-8-sig').replace('\r\n', '\n')
    if '\0' in text:
        raise ValueError('NUL in config')
    pending = ''
    section = ''
    for line in text.split('\n'):
        line = pending + line
        quoted = False
        escaped = False
        for i, char in enumerate(line):
            if escaped:
                escaped = False
            elif char == '\\':
                escaped = True
            elif char == '"':
                quoted = not quoted
            elif char in '#;' and not quoted:
                line = line[:i]
                break
        if escaped:
            pending = line[:-1]
            continue
        pending = ''
        if quoted:
            raise ValueError('unclosed quotes')
        line = line.strip(' \t\r\v\f')
        if not line:
            continue
        if line.startswith('['):
            header = re.match(r'^\[([a-zA-Z0-9.-]+)(?:[ \t]+"(?:[^"\\]|\\.)*")?\]', line)
            if not header:
                raise ValueError('invalid section')
            section = header[1].lower()
            if section == 'include' and '"' in header[0]:
                section = ''
            line = line[header.end():].lstrip(' \t')
            if not line:
                continue
        key = re.fullmatch(r'([a-zA-Z][a-zA-Z0-9-]*)(?:[ \t]*=[ \t]*(.*))?', line)
        if not key:
            raise ValueError('invalid key')
        if key[1].lower() != 'path' or not (
                section == 'include' or section == 'includeif' or section.startswith('includeif.')):
            continue
        if key[2] is None:
            raise ValueError('invalid include')
        value = []
        escapes = {'n': '\n', 't': '\t', 'b': '\b', '"': '"', '\\': '\\'}
        chars = iter(key[2])
        for char in chars:
            if char == '\\':
                value.append(escapes[next(chars)])
            elif char != '"':
                value.append(char)
        yield ''.join(value)
    if pending:
        raise ValueError('unfinished continuation')

def visit(path, kind, stack=(), logical=None):
    if len(stack) > 32:
        raise ValueError('config recursion limit')
    logical = path if logical is None else logical
    try:
        st = os.lstat(path)
    except FileNotFoundError:
        record(path, ['missing'])
        return
    mode = stat.S_IMODE(st.st_mode)
    resolved = os.path.realpath(path)
    if path in stack:
        raise ValueError('config cycle')
    if stat.S_ISLNK(st.st_mode) or path != resolved:
        record(path, ['link', mode, os.readlink(path) if stat.S_ISLNK(st.st_mode) else '', resolved])
        visit(resolved, kind, (*stack, path), logical)
    elif stat.S_ISDIR(st.st_mode) and kind == 'tree':
        record(path, ['dir', mode])
        for name in sorted(os.listdir(path)):
            visit(os.path.join(path, name), kind, (*stack, path))
    elif stat.S_ISREG(st.st_mode):
        if path == common + '/config.worktree' and st.st_size == 0:
            return
        data = read(path, st)
        record(path, ['file', mode, hashlib.sha256(data).hexdigest()])
        if kind == 'config':
            for target in directives(data):
                if target.startswith('%('):
                    raise ValueError('unsupported include path interpolation')
                if target.startswith('~'):
                    user, slash, rest = target[1:].partition('/')
                    if not slash:
                        raise ValueError('missing include path')
                    home = pwd.getpwnam(user).pw_dir if user else '/home/seat'
                    target = os.path.join(home, rest)
                if not target:
                    raise ValueError('empty include path')
                target = os.path.join(os.path.dirname(logical), target)
                visit(target, 'config', (*stack, path))
    else:
        raise ValueError('not a config file or directory')

for name in ('config', 'config.worktree', 'hooks', 'info'):
    file = os.path.join(common, name)
    # Ignore an absent config.worktree and the empty file some CLIs create.
    if name == 'config.worktree' and not os.path.lexists(file):
        continue
    visit(file, 'tree' if name in ('hooks', 'info') else 'config')
print(json.dumps(sorted(entries.items()), ensure_ascii=True))
`;

export async function projectGitSnapshot(run, distro, name) {
  try {
    const { code, out } = await run(distro, ["/usr/bin/python3", "-I", "-S", "-c",
      PROJECT_GIT_FILES, "/home/seat/work/" + name]);
    if (code !== 0) throw new Error();
    const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
    const files = JSON.parse(out).map(([file, entry]) => [file, digest(entry)]);
    return { hash: digest(files), files };
  } catch {
    throw Object.assign(new Error("WO_GIT_TRUST"), { code: "WO_GIT_TRUST" });
  }
}

export function gitTrustChanges(approved, current) {
  const before = new Map(approved?.files ?? []);
  const after = new Map(current.files);
  return [...new Set([...before.keys(), ...after.keys()])].filter((file) =>
    before.get(file) !== after.get(file)).sort();
}

export class ProjectRegistry {
  #dataDir;
  #file;
  #wsl;
  #readAcl;
  #pending = new Set();

  constructor(dataDir, { readAcl } = {}) {
    this.#dataDir = path.resolve(dataDir);
    this.#file = path.join(dataDir, "projects.json");
    this.#readAcl = readAcl;
  }

  list() {
    try {
      if (!lstatSync(this.#file).isFile()) throw new Error("PROJECT_REGISTRY");
      const projects = JSON.parse(readFileSync(this.#file, "utf8"));
      if (!Array.isArray(projects)) throw new Error("PROJECT_REGISTRY");
      return projects;
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
  }

  get(distro, name) {
    if (typeof distro !== "string" || typeof name !== "string") return null;
    const key = distro.toLowerCase();
    return this.list().find((entry) => !entry.git_trust_only && entry.distro?.toLowerCase() === key && entry.name === name) ?? null;
  }

  #recordedIdentity(distro) {
    // Đọc sau khi các mô-đun lõi đã nạp, vì WSL qua runner cũng dùng danh mục dự án.
    if (!this.#wsl) {
      const { WslSeatManager } = require("./wsl.mjs");
      this.#wsl = new WslSeatManager({ dataDir: this.#dataDir });
    }
    return this.#wsl.recordedIdentity(distro);
  }

  // Dự án cũ đối chiếu sổ định danh máy tại chỗ. Đọc sổ này không mở lượt WSL.
  overviewStore(distro, name, distro_identity, { redact } = {}) {
    if (typeof distro_identity !== "string" || distro_identity.length !== 64
        || !/^[0-9a-f]{64}$/u.test(distro_identity)) return null;
    const load = () => {
      const entry = this.get(distro, name);
      if (!entry || !PROJECT_DATA_CLASSES.includes(entry.data_class)
          || (entry.distro_identity ?? this.#recordedIdentity(entry.distro)) !== distro_identity) return null;
      return { name: entry.name, distro: entry.distro, data_class: entry.data_class };
    };
    const project = load();
    if (!project) return null;
    return new ProjectStore(this.#dataDir, { project_id: project.name, distro_identity,
      data_class: project.data_class, redact, readAcl: this.#readAcl,
      loadProject: () => {
        const current = load();
        return current?.data_class === project.data_class ? current : null;
      },
    });
  }

  async register(project, prepare) {
    const { name } = project;
    if (this.#pending.has(name) || this.list().some((entry) => !entry.git_trust_only && entry.name === name)) return false;
    this.#pending.add(name);
    try {
      const git_trust = await prepare();
      // Đọc lại sau await để giữ các dự án vừa được đăng ký trên máy khác.
      const projects = this.list();
      if (projects.some((entry) => !entry.git_trust_only && entry.name === name)) return false;
      const approved = projects.find((entry) => entry.name === name && entry.distro === project.distro)?.git_trust;
      if (approved?.hash && approved.hash !== git_trust.hash) {
        throw Object.assign(new Error("WO_GIT_TRUST"), { code: "WO_GIT_TRUST" });
      }
      this.#save([...projects.filter((entry) => entry.name !== name || entry.distro !== project.distro),
        { ...project, git_trust }]);
      return true;
    } finally {
      this.#pending.delete(name);
    }
  }

  approve(distro, name, git_trust) {
    const projects = this.list();
    const project = projects.find((entry) => entry.distro === distro && entry.name === name);
    if (project) project.git_trust = git_trust;
    else projects.push({ distro, name, git_trust, git_trust_only: true });
    this.#save(projects);
  }

  #save(projects) {
    const existing = lstatSync(this.#file, { throwIfNoEntry: false });
    if (existing && (existing.isSymbolicLink() || !existing.isFile())) throw new Error("PROJECT_REGISTRY");
    const temp = this.#file + "." + randomUUID() + ".tmp";
    try {
      writeFileSync(temp, JSON.stringify(projects, null, 2) + "\n", { flag: "wx", mode: 0o600 });
      renameSync(temp, this.#file);
    } catch (error) {
      if (error.code !== "EEXIST") rmSync(temp, { force: true });
      throw error;
    }
  }
}
