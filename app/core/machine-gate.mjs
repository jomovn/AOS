// A30. Cổng nhận việc giữa các máy công ty: tắt công tắc thì mỗi lúc một máy, bật thì tối đa hai máy khi còn đủ RAM.
// Suất thuộc về máy, không thuộc về việc: máy đã bận thì mọi bước tiếp theo trên máy đó đi tiếp.
// Kiểm và ghi vào sổ bận nằm trong cùng một đoạn đồng bộ, nên không việc nào chen vào giữa.
export const MAX_MACHINES = 2;
export const MIN_FREE_MB = 9 * 1024;
export const SAMPLE_MS = 10_000;
export const SAMPLE_TTL_MS = 25_000;
const READ_TIMEOUT_MS = 5_000;

// Mã của cổng và câu chờ tương ứng của giấy ủy quyền.
export const GATE_WAIT = Object.freeze({ WO_PARALLEL_BUSY: "machine_busy", WO_PARALLEL_RAM: "low_ram", WO_PARALLEL_WAIT: "measuring" });
export const isGateCode = (code) => Object.hasOwn(GATE_WAIT, String(code));

export const parseMemAvailableMb = (text) => {
  const kb = /^MemAvailable:\s+(\d{1,12}) kB$/m.exec(String(text ?? ""))?.[1];
  return kb === undefined ? null : Math.floor(Number(kb) / 1024);
};

const low = (distro) => String(distro).toLowerCase();

export class MachineGate {
  #o;
  #tickets = new Map(); // máy -> Set vé giữ chỗ của giấy ủy quyền
  #sample = null; // { mb, at }
  #gen = 0;
  #reading = null; // số thế hệ của lượt đo đang chạy
  #timer = null;
  #closed = false;

  // working(): máy đang có việc chiếm suất (sổ WO và sổ đợt). releasing(): máy đang có lượt phát hành bất kỳ.
  constructor({ enabled = false, working, releasing = () => [], readFreeMb, clock = () => performance.now(), log = () => {}, everyMs = SAMPLE_MS }) {
    this.#o = { enabled, working, releasing, readFreeMb, clock, log, everyMs };
  }

  #busy() { return new Set([...[...this.#o.working()].map(low), ...this.#tickets.keys()]); }

  // null là cho; chuỗi là mã từ chối. Hàm đồng bộ, không ghi gì xuống đĩa.
  check(distro, { deploy = false } = {}) {
    if (this.#closed) return "WO_PARALLEL_WAIT"; // app đang thoát: không nhận việc mới; vé đang giữ tự trả khi bước dừng
    const own = low(distro);
    // Cả app mỗi lúc một lần đưa lên: bước này build Docker, không có trần RAM của AO.
    if (deploy && [...this.#o.releasing()].some((d) => low(d) !== own)) return "WO_PARALLEL_BUSY";
    const busy = this.#busy();
    let code = null;
    if (!busy.has(own) && busy.size) {
      const { enabled, clock } = this.#o, s = this.#sample;
      if (!enabled || busy.size >= MAX_MACHINES) code = "WO_PARALLEL_BUSY";
      else if (!s || clock() - s.at > SAMPLE_TTL_MS) code = "WO_PARALLEL_WAIT";
      else if (s.mb < MIN_FREE_MB) code = "WO_PARALLEL_RAM";
    }
    // Máy đầu tiên sau lúc cả app rảnh: số đo cũ (kể cả lượt đo đang bay về) không còn đúng, đo lại từ đầu.
    if (!code && !busy.size) { this.#sample = null; this.#gen++; }
    // Người gọi ghi máy vào sổ ngay sau dòng này; đo lần đầu khi đoạn đồng bộ đó đã xong.
    if (!code && this.#o.enabled) queueMicrotask(() => { if (!this.#sample) this.refresh(); });
    return code;
  }

  // Giấy giữ suất cho máy của mình trong suốt một bước. Từ chối thì ném mã và chưa chạy work.
  async hold(distro, { deploy = false } = {}, work) {
    const code = this.check(distro, { deploy });
    if (code) throw Object.assign(new Error(code), { code });
    const key = low(distro), ticket = Symbol(key);
    if (!this.#tickets.has(key)) this.#tickets.set(key, new Set());
    this.#tickets.get(key).add(ticket);
    try { return await work(); } finally {
      const set = this.#tickets.get(key);
      set.delete(ticket);
      if (!set.size) this.#tickets.delete(key);
    }
  }

  start() {
    if (!this.#o.enabled || this.#timer || this.#closed) return;
    this.#timer = setInterval(() => this.refresh(), this.#o.everyMs);
    this.#timer.unref?.();
  }
  close() {
    this.#closed = true;
    clearInterval(this.#timer);
    this.#timer = null;
  }

  // Mọi máy công ty chung một máy ảo nên đo ở máy nào cũng ra một số. Chỉ đo ở máy đang có việc thật.
  refresh() {
    if (!this.#o.enabled || this.#closed) return Promise.resolve();
    const distro = [...this.#o.working()][0];
    if (distro === undefined) {
      if (!this.#tickets.size) { this.#sample = null; this.#gen++; }
      return Promise.resolve();
    }
    const gen = this.#gen;
    if (this.#reading === gen) return Promise.resolve();
    this.#reading = gen;
    return Promise.resolve().then(() => this.#o.readFreeMb(distro, READ_TIMEOUT_MS)).then((mb) => {
      // Kết quả về muộn của lượt trước (mọi máy đã nghỉ) thì bỏ.
      if (gen === this.#gen && !this.#closed && Number.isFinite(mb)) this.#sample = { mb, at: this.#o.clock() };
    }).catch((error) => this.#o.log({ level: "warn", msg: "Khong do duoc bo nho may ao: " + (error?.code ?? error?.message) }))
      .finally(() => { if (this.#reading === gen) this.#reading = null; });
  }
}
