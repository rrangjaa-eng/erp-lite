import type { Db } from "../../db/client";
import type { Clock } from "../time";
import { result, type ErrorCode } from "./errors";
import type { Actor } from "./permissions";
import { transition } from "./transition";

export type PayResult =
  | { expenseId: number; ok: true; paymentId: number }
  | { expenseId: number; ok: false; code: ErrorCode };

/** 여러 건 지급: 한 건 지급과 같은 길을 건마다 따로 트랜잭션으로. 되는 것만 처리한다. */
export async function payMany(
  db: Db,
  actor: Actor,
  clock: Clock,
  { items, payDate }: { items: { expenseId: number; version: number }[]; payDate: string },
) {
  const results: PayResult[] = [];
  for (const { expenseId, version } of items) {
    const done = await result(() =>
      db.transaction((tx) =>
        transition(tx, expenseId, "pay", actor, clock, { version, payDate }),
      ),
    );
    results.push(
      done.ok
        ? { expenseId, ok: true, paymentId: done.data.paymentId! }
        : { expenseId, ok: false, code: done.code },
    );
  }
  return results;
}
