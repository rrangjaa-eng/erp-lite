/** 관리자 설정 표 쓰기. 설정 표를 고치는 코드는 admin*.ts 에만 있다(설정 §8). */
import { eq } from "drizzle-orm";
import type { Tx } from "../../db/client";
import { roleCapabilities } from "../../db/schema";
import type { Capability } from "./capabilities";
import { inSavepoint } from "./savepoint";

/** 그 능력이 아무에게도 없다고 치고 run 을 돌린다. 남는 것은 없다. */
export const withoutCapability = <T>(tx: Tx, cap: Capability, run: (sp: Tx) => Promise<T>) =>
  inSavepoint(tx, async (sp) => {
    await sp.delete(roleCapabilities).where(eq(roleCapabilities.capability, cap));
    return run(sp);
  });
