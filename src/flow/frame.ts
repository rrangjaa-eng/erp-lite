/** 모든 화면을 감싸는 틀이 읽는 것: 누구로 들어왔는지와 열 수 있는 최상위 메뉴. */
import type { Tx } from "../../db/client";
import { userWithTeam } from "./access";
import { read } from "./action";
import { adminNav } from "./admin-queries";
import type { Actor } from "./permissions";

export async function frameData(tx: Tx, actor: Actor) {
  const { userName, teamName } = await userWithTeam(tx, actor.id);
  return {
    userName,
    teamName,
    menus: {
      expenses: actor.caps.has("expense.create"),
      settings: Object.values(adminNav(actor)).some(Boolean),
    },
  };
}

/** 로그인하지 않았으면 ok 가 거짓이고, 틀 없이 화면만 그린다. */
export const currentFrame = read(frameData);
