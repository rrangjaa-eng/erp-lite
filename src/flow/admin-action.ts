/** 설정 화면의 서버 행동. 화면은 사람 한 칸 전체를 보내고, 무엇이 바뀌었는지는 여기서 가린다. */
import { eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../../db/client";
import { userRoles, users } from "../../db/schema";
import { getDb } from "../../db/client";
import { request } from "./action";
import { previewAdminChange, adminWrite, revertAdminEvent } from "./admin";
import type { AdminChange } from "./admin-apply";
import { adminNav, peopleScreen } from "./admin-queries";
import { canViewAdmin } from "./capabilities";
import { AppError, result } from "./errors";
import * as input from "./input";
import type { Actor } from "./permissions";
import { currentActor } from "./session";

export type { AdminPreview, AdminResult } from "./admin";

/** 저장돼 있는 것과 다른 칸만 담은 변경. 같으면 null. */
async function personChange(
  db: Db,
  form: z.output<typeof input.personInput>,
): Promise<AdminChange | null> {
  const { userId, version, name, teamId, active, roleIds } = form;
  if (userId === undefined) return { kind: "user", op: "create", name, teamId, roleIds };
  if (version === undefined) throw new AppError("INVALID_INPUT", "version");
  const [row] = await db.select().from(users).where(eq(users.id, userId));
  if (!row) throw new AppError("INVALID_INPUT", "userId");
  // 화면이 보던 것과 다르면, 낡은 값으로 차이를 셈하지 않는다.
  if (row.version !== version) throw new AppError("CONFLICT");
  const held = await db.select().from(userRoles).where(eq(userRoles.userId, userId));
  const before = held.map((h) => h.roleId);
  const rolesChanged =
    before.length !== new Set(roleIds).size || !before.every((id) => roleIds.includes(id));
  const profileChanged = name.trim() !== row.name || teamId !== row.teamId || active !== row.active;
  if (profileChanged) {
    const change = { kind: "user", op: "update", id: userId, version, name, teamId, active } as const;
    return rolesChanged ? { ...change, roleIds } : change;
  }
  return rolesChanged ? { kind: "grant", userId, version, roleIds } : null;
}

/** 「사람」 화면을 보는 사람. */
const seesPeople = (actor: Actor) => adminNav(actor).people;

export const savePersonAction = request(
  input.personInput,
  async (db, actor, clock, data) => {
    const change = await personChange(db, data);
    return change ? adminWrite(db, actor, change, clock) : { status: "unchanged" as const };
  },
  seesPeople,
);

export const previewPersonAction = request(
  input.personInput,
  async (db, actor, _clock, data) => {
    const change = await personChange(db, data);
    return change ? previewAdminChange(db, actor, change) : null;
  },
  seesPeople,
);

/** 되돌리기는 「바꾼 기록」을 보는 사람만 기록을 찾아본다. */
export const undoAdminAction = request(
  input.undoInput,
  (db, actor, clock, data) => revertAdminEvent(db, actor, data.eventId, clock),
  (actor) => canViewAdmin(actor.caps),
);

/** 설정 틀의 메뉴. */
export const settingsMenu = () =>
  result(async () => adminNav(await currentActor(getDb())));

export const peoplePageData = () =>
  result(async () => {
    const db = getDb();
    const actor = await currentActor(db);
    return db.transaction((tx) => peopleScreen(tx, actor));
  });
