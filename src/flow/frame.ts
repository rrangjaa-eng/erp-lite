/** 모든 화면을 감싸는 틀이 읽는 것: 누구로 들어왔는지와 열 수 있는 최상위 메뉴. */
import { eq } from "drizzle-orm";
import type { Tx } from "../../db/client";
import { approvalSteps } from "../../db/schema";
import { userWithTeam } from "./access";
import { read } from "./action";
import { adminNav } from "./admin-queries";
import type { Actor } from "./permissions";

export async function frameData(tx: Tx, actor: Actor) {
  const { userName, teamName } = await userWithTeam(tx, actor.id);
  // 결재하는 능력은 따로 없다(팀장·지정한 사람도 결재한다). 결재 줄에 올라 본 사람에게 결재함을 연다.
  const steps = await tx.$count(approvalSteps, eq(approvalSteps.actorId, actor.id));
  return {
    userName,
    teamName,
    menus: {
      expenses: actor.caps.has("expense.create"),
      inbox: steps > 0,
      pay: actor.caps.has("pay"),
      settings: Object.values(adminNav(actor)).some(Boolean),
    },
  };
}

/** 로그인하지 않았으면 ok 가 거짓이고, 틀 없이 화면만 그린다. */
export const currentFrame = read(frameData);
