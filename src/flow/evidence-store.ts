import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AppError } from "./errors";

/** 증빙 파일 내용의 저장소. 클라우드 저장소를 붙일 때는 구현 하나를 더한다. */
export type EvidenceStore = {
  put(key: string, bytes: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array>;
  delete(key: string): Promise<void>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function localStore(dir: string): EvidenceStore {
  // 키는 우리가 만든 난수 UUID 뿐이다. 그 밖의 글자는 경로가 될 수 없다.
  const path = (key: string) => {
    if (!UUID.test(key)) throw new AppError("NOT_FOUND");
    return join(/* turbopackIgnore: true */ dir, key);
  };
  return {
    async put(key, bytes) {
      const target = path(key);
      await mkdir(dir, { recursive: true });
      await writeFile(target, bytes, { flag: "wx" });
    },
    async get(key) {
      try {
        return await readFile(path(key));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new AppError("NOT_FOUND");
        throw error;
      }
    },
    async delete(key) {
      await rm(path(key), { force: true });
    },
  };
}

export function createEvidenceStore(env: Record<string, string | undefined>): EvidenceStore {
  if (env.EVIDENCE_STORE !== "local") throw new AppError("SETTING_INVALID", "EVIDENCE_STORE");
  return localStore(env.EVIDENCE_DIR || ".data/evidence");
}
