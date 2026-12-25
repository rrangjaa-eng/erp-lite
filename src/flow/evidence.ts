import { createHash, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { snapshot, type Db, type Tx } from "../../db/client";
import { evidenceFiles, expenseRoundFiles } from "../../db/schema";
import type { Clock } from "../time";
import { AppError } from "./errors";
import { createEvidenceStore } from "./evidence-store";
import { attachInput, parseInput } from "./input";
import { fileAccess, type Actor } from "./permissions";
import { loadExpense, transition } from "./transition";

const ascii = (bytes: Uint8Array, from: number, to: number) =>
  String.fromCharCode(...bytes.subarray(from, to));

const HEIC_BRANDS = ["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs"];
const HEIF_BRANDS = ["mif1", "msf1"];

/** 파일 앞부분 바이트로 형식을 정한다. 확장자와 브라우저가 알려 준 형식은 믿지 않는다. */
export function sniffEvidenceType(bytes: Uint8Array): string | null {
  const head = ascii(bytes, 0, 12);
  if (head.startsWith("%PDF-")) return "application/pdf";
  if (head.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (head.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (head.startsWith("RIFF") && head.slice(8) === "WEBP") return "image/webp";
  if (head.slice(4, 8) === "ftyp") {
    const brand = head.slice(8);
    if (HEIC_BRANDS.includes(brand)) return "image/heic";
    if (HEIF_BRANDS.includes(brand)) return "image/heif";
  }
  return null;
}

/** DB 가 더는 가리키지 않는 저장물을 지운다. 실패해도 이미 끝난 일은 되돌리지 않고 기록만 남긴다. */
async function discard(keys: readonly string[]) {
  for (const key of keys) {
    try {
      await createEvidenceStore(process.env).delete(key);
    } catch (error) {
      console.error("증빙 파일 삭제 실패", key, error);
    }
  }
}

/** 트랜잭션이 확정된 뒤에만 빠진 파일의 저장물을 지운다. 저장 키는 밖으로 내보내지 않는다. */
export async function commit<T extends object>(
  db: Db,
  run: (tx: Tx) => Promise<T & { removedKeys?: string[] }>,
) {
  const { removedKeys, ...done } = await db.transaction(run);
  if (removedKeys) await discard(removedKeys);
  return done;
}

/**
 * 저장소에 먼저 쓰고 DB 에 적는다. 롤백이 확실할 때(트랜잭션 콜백 안의 오류)만 쓴 파일을 지운다.
 * 콜백이 끝난 뒤(커밋 중) 오류는 DB 에 남았을 수 있어 지우지 않는다(지출 §5-3).
 */
export async function attachEvidence(db: Db, actor: Actor, clock: Clock, raw: unknown) {
  const { expenseId, version, file, slot } = parseInput(attachInput, raw);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mime = sniffEvidenceType(bytes);
  if (!mime) throw new AppError("INVALID_INPUT", "file");
  const meta = {
    fileName: file.name,
    mime,
    sizeBytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    storageKey: randomUUID(),
    isAccountDoc: slot === "account",
  };
  const store = createEvidenceStore(process.env);
  let written = false;
  try {
    await store.put(meta.storageKey, bytes);
    return await commit(db, async (tx) => {
      const done = await transition(tx, expenseId, "attach", actor, clock, { version, file: meta });
      written = true;
      return done;
    });
  } catch (error) {
    if (written) console.error("증빙 올리기 확정 여부를 알 수 없음", meta.storageKey, error);
    else await discard([meta.storageKey]);
    throw error;
  }
}

/** 볼 수 없으면 NOT_FOUND, 계좌 증빙인데 계좌를 못 보면 FORBIDDEN. */
export async function readEvidence(db: Db, actor: Actor, fileId: number) {
  const file = await snapshot(db, async (tx) => {
    const [row] = await tx.select().from(evidenceFiles).where(eq(evidenceFiles.id, fileId));
    if (!row) throw new AppError("NOT_FOUND");
    const loaded = await loadExpense(tx, actor, row.expenseId);
    const sent = await tx
      .select({ round: expenseRoundFiles.round })
      .from(expenseRoundFiles)
      .where(eq(expenseRoundFiles.fileId, fileId));
    const rounds = sent.map((s) => s.round);
    const access = fileAccess(loaded.actor, loaded.facts, loaded.view, row, rounds);
    if (!access.visible) throw new AppError("NOT_FOUND");
    if (!access.readable) throw new AppError("FORBIDDEN");
    return row;
  });
  const bytes = await createEvidenceStore(process.env).get(file.storageKey);
  return { fileName: file.fileName, mime: file.mime, bytes };
}
