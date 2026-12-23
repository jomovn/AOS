// V1.7 R8: hoạt động gần nhất của lượt Codex đang chạy. Chỉ nằm trong bộ nhớ, không ghi đĩa, tối đa 4 KiB mỗi lượt.
// Codex in lời dẫn, lệnh và CẢ ĐẦU RA của lệnh lẫn nhau ra stderr dạng chữ thường: tệp vừa đọc có thể chứa dòng giống hệt dòng tiêu đề.
// Vì vậy không hiện chữ nào lấy từ đó, chỉ hiện tên chương trình có trong danh sách dưới đây.
import { cleanOutput, redactLog } from "./logfilter.mjs";

const TOTAL_LIMIT = 4096;
const BLOCK_LIMIT = 16 * 1024;
const SAY_LINES = 3;
const SAY_CHARS = 400;
// Bí mật nhiều dòng: bộ lọc chung chỉ che dòng mở đầu, nên cả khối bị bỏ.
const PEM_BLOCK = /-{5}BEGIN [A-Z0-9 ]+-{5}/;
const SHELL = /^(?:\/(?:usr\/)?bin\/)?(?:ba|z|da)?sh -l?c (["']?)/;
const PROGRAM = /^(?:\/[A-Za-z0-9._-]+)*?\/?([A-Za-z][A-Za-z0-9._-]{0,30})(?=[\s"';|&]|$)/;
const PROGRAMS = new Set(["awk", "cat", "cp", "diff", "find", "git", "grep", "head", "jq", "ls", "mkdir", "mv", "node", "npm", "npx", "python", "python3",
  "rg", "rm", "sed", "sort", "tail", "test", "touch", "wc"]);

const clip = (text, max) => text.length > max ? text.slice(0, max - 1).trimEnd() + "…" : text;

// "/bin/bash -lc \"rg -n ...\" in /home/..." thành "rg". Chương trình lạ thì "lệnh".
function programOf(line) {
  const name = line.replace(SHELL, "").match(PROGRAM)?.[1];
  return PROGRAMS.has(name) ? name : "khác";
}

class Activity {
  #redact;
  #events = [];

  constructor(redact) { this.#redact = redact; }

  filter(text) { return cleanOutput(redactLog(text, this.#redact)); }

  add(event) {
    const last = this.#events.at(-1);
    if (last?.kind === event.kind && last.text === event.text) return;
    this.#events.push(event);
    while (Buffer.byteLength(JSON.stringify(this.#events)) > TOTAL_LIMIT) this.#events.shift();
  }

  // Lời dẫn chỉ hiện khi đã có trọn cả khối và đã lọc trọn cả khối.
  say(block) {
    if (!block || block.length > BLOCK_LIMIT || PEM_BLOCK.test(cleanOutput(block))) return;
    // Khối mã (và khối đề xuất WO) không phải lời dẫn.
    const text = this.filter(block).split(/^```/m, 1)[0].split("\n").map((part) => part.trim()).filter(Boolean).slice(0, SAY_LINES).join("\n");
    if (text) this.add({ kind: "say", text: clip(text, SAY_CHARS) });
  }

  events() { return this.#events.map((event) => ({ ...event })); }
}

export class CodexActivity extends Activity {
  #command = false;

  // line: một dòng đã trọn (không gồm \n); null là dòng dài quá mức, đã bị bỏ.
  line(line) {
    const text = line?.replace(/\r$/, "") ?? null;
    if (this.#command) this.add({ kind: "run", text: programOf(text ?? "") });
    this.#command = text === "exec";
  }
}

// Claude chat (stream-json): chỉ lấy lời dẫn và tên tệp đang đọc, không lấy nội dung tệp.
export class ClaudeActivity extends Activity {
  #dir;

  constructor(redact, projectDir) {
    super(redact);
    this.#dir = projectDir + "/";
  }

  event(event) {
    if (event?.type !== "assistant" || !Array.isArray(event.message?.content)) return;
    for (const part of event.message.content) {
      if (part?.type === "text" && typeof part.text === "string") this.say(part.text);
      else if (part?.type === "tool_use") {
        const file = part.input?.file_path;
        this.add({ kind: "look", text: part.name === "Read" && typeof file === "string"
          ? "Đọc " + clip(this.filter(file.startsWith(this.#dir) ? file.slice(this.#dir.length) : "một tệp"), 200) : "Tìm trong mã" });
      }
    }
  }
}
