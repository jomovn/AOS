// R3-01 (G0 vòng 3): thư mục dữ liệu mặc định nằm NGOÀI repo; đây là điều kiện của ngoại lệ máy AOS (ADR §5 điểm 7).
import os from "node:os";
import path from "node:path";

export const isInside = (child, parent) => {
  const rel = path.relative(path.resolve(parent).toLowerCase(), path.resolve(child).toLowerCase());
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

// Trả về { dataDir, explicit }. Ném lỗi nếu thư mục mặc định (không do ORCHESTRA_DATA_DIR chỉ định) nằm trong repo.
export function resolveDataDir(env, repoRoot) {
  if (env.ORCHESTRA_DATA_DIR) return { dataDir: path.resolve(env.ORCHESTRA_DATA_DIR), explicit: true };
  const base = env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  const dataDir = path.resolve(base, "AI-Orchestra", "data");
  if (isInside(dataDir, repoRoot)) throw new Error(`DATA_DIR_IN_REPO: ${dataDir}`);
  return { dataDir, explicit: false };
}
