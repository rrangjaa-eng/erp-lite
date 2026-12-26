import type { Db } from "../../db/client";
import type { Won } from "../money/types";
import type { Clock } from "../time";
import type { Expected } from "./amounts";
import { result, type ErrorCode } from "./errors";
import type { Actor } from "./permissions";
import { transition } from "./transition";

export type PayResult =
  | { expenseId: number; ok: true; paymentId: number; payable: Won }
  | { expenseId: number; ok: false; code: ErrorCode };

/** 여러 건 지급: 한 건 지급과 같은 길을 건마다 따로 트랜잭션으로. 되는 것만 처리한다. */
export async function payMany(
  db: Db,
  actor: Actor,
  clock: Clock,
  {
    items,
    payDate,
  }: { items: { expenseId: number; version: number; expected: Expected }[]; payDate: string },
) {
  const results: PayResult[] = [];
  for (const { expenseId, version, expected } of items) {
    const done = await result(() =>
      db.transaction((tx) =>
        transition(tx, expenseId, "pay", actor, clock, { version, payDate, expected }),
      ),
    );
    results.push(
      done.ok
        ? { expenseId, ok: true, paymentId: done.data.paymentId!, payable: done.data.payable! }
        : { expenseId, ok: false, code: done.code },
    );
  }
  return results;
}
