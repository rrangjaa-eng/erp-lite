/** 문서 번호 `EX-YY-NNNN`(KST 연도별 일련번호). 처음 낼 때 한 번 붙는다. */
import { like, sql } from "drizzle-orm";
import type { Tx } from "../../db/client";
import { expenses } from "../../db/schema";
import { todayKst, type Clock } from "../time";
import { lockDocNo } from "./lock";

const prefix = (year: number) => `EX-${String(year % 100).padStart(2, "0")}-`;

/** 9999 를 넘으면 자리를 늘린다. */
export function docNoText(yearKst: number, seq: number): string {
  if (!Number.isSafeInteger(seq) || seq < 1) throw new RangeError(`bad doc seq: ${seq}`);
  return `${prefix(yearKst)}${String(seq).padStart(4, "0")}`;
}

/** 그 해의 다음 번호. 커밋까지 잠가, 동시에 내는 건과 겹치지 않는다. */
export async function nextDocNo(tx: Tx, clock: Clock): Promise<string> {
  const year = Number(todayKst(clock).slice(0, 4));
  const head = prefix(year);
  await lockDocNo(tx);
  const [row] = await tx
    .select({
      last: sql<number>`coalesce(max(substring(${expenses.docNo} from ${sql.raw(String(head.length + 1))})::bigint), 0)`.mapWith(
        Number,
      ),
    })
    .from(expenses)
    .where(like(expenses.docNo, `${head}%`));
  return docNoText(year, row!.last + 1);
}
