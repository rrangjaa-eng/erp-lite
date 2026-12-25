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
    // 설정에서 지금 열 수 있는 화면은 「사람」뿐이다. 화면이 늘면 여기서 함께 센다.
    menus: { settings: adminNav(actor).people },
  };
}

/** 로그인하지 않았으면 ok 가 거짓이고, 틀 없이 화면만 그린다. */
export const currentFrame = read(frameData);
