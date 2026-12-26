import type { Tx } from "../../db/client";

class Discard<T> extends Error {
  constructor(readonly value: T) {
    super("savepoint discard");
  }
}

/** run 을 savepoint 안에서 돌리고, keep 이 아니면 쓴 것을 모두 되돌린 뒤 결과만 준다. */
export async function inSavepoint<T>(
  tx: Tx,
  run: (sp: Tx) => Promise<T>,
  keep: (value: T) => boolean = () => false,
): Promise<T> {
  try {
    return await tx.transaction(async (sp) => {
      const value = await run(sp);
      if (!keep(value)) throw new Discard(value);
      return value;
    });
  } catch (error) {
    if (error instanceof Discard) return error.value as T;
    throw error;
  }
}
