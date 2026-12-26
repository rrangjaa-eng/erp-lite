/** 설정 화면의 서버 행동. 화면은 사람 한 칸 전체를 보내고, 무엇이 바뀌었는지는 여기서 가린다. */
import { eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../../db/client";
import { teams, userRoles, users } from "../../db/schema";
import { getDb } from "../../db/client";
import { read, request } from "./action";
import { previewAdminChange, adminWrite, revertAdminEvent, setPassword } from "./admin";
import { expireOldRequests } from "./admin-expiry";
import type { AdminChange } from "./admin-apply";
import { adminNav, peopleScreen, teamsScreen } from "./admin-queries";
import { decideRequest } from "./admin-requests";
import { blockedScreen } from "./blocked-screen";
import { canViewAdmin } from "./capabilities";
import { AppError, result } from "./errors";
import * as input from "./input";
import type { Actor } from "./permissions";
import { currentActor } from "./session";

export type { AdminPreview, AdminResult } from "./admin";

/** 화면이 보던 줄. 그 사이 바뀌었으면, 낡은 값으로 차이를 셈하지 않는다. */
function seenRow<R extends { version: number }>(
  [row]: R[],
  version: number | undefined,
  field: string,
): R {
  if (version === undefined) throw new AppError("INVALID_INPUT", "version");
  if (!row) throw new AppError("INVALID_INPUT", field);
  if (row.version !== version) throw new AppError("CONFLICT");
  return row;
}

/** 저장돼 있는 것과 다른 칸만 담은 변경. 같으면 null. */
async function personChange(
  db: Db,
  form: z.output<typeof input.personInput>,
): Promise<AdminChange | null> {
  const { userId, version, name, teamId, active, roleIds } = form;
  // 저장되는 모양(소문자, 비우면 null)으로 맞춰야 바뀌었는지 안다.
  const loginId = form.loginId === undefined ? undefined : form.loginId.trim().toLowerCase() || null;
  if (userId === undefined) {
    return { kind: "user", op: "create", name, teamId, roleIds, ...(loginId && { loginId }) };
  }
  const found = await db.select().from(users).where(eq(users.id, userId));
  const row = seenRow(found, version, "userId");
  const held = await db.select().from(userRoles).where(eq(userRoles.userId, userId));
  const before = held.map((h) => h.roleId);
  const rolesChanged =
    before.length !== new Set(roleIds).size || !before.every((id) => roleIds.includes(id));
  const renamed = loginId !== undefined && loginId !== row.loginId;
  const profileChanged =
    name.trim() !== row.name || teamId !== row.teamId || active !== row.active || renamed;
  if (profileChanged) {
    const seen = row.version;
    const change = {
      kind: "user",
      op: "update",
      id: userId,
      version: seen,
      name,
      teamId,
      active,
      ...(renamed && { loginId }),
    } as const;
    return rolesChanged ? { ...change, roleIds } : change;
  }
  return rolesChanged ? { kind: "grant", userId, version: row.version, roleIds } : null;
}

/** 「팀」 칸에서 바뀐 것만 담은 변경. 같으면 null. */
async function teamChange(
  db: Db,
  form: z.output<typeof input.teamInput>,
): Promise<AdminChange | null> {
  const { teamId, version, name, leadUserId } = form;
  if (teamId === undefined) return { kind: "team", op: "create", name, leadUserId };
  const found = await db.select().from(teams).where(eq(teams.id, teamId));
  const row = seenRow(found, version, "teamId");
  const renamed = name.trim() !== row.name;
  const led = leadUserId !== row.leadUserId;
  if (!renamed && !led) return null;
  const target = { kind: "team", op: "update", id: teamId, version: row.version } as const;
  return { ...target, ...(renamed && { name }), ...(led && { leadUserId }) };
}

/** 화면 한 칸의 저장과 미리보기. allowed 는 대상을 읽기 전에 거른다. */
function formActions<S extends z.ZodType>(
  schema: S,
  toChange: (db: Db, form: z.output<S>) => Promise<AdminChange | null>,
  allowed: (actor: Actor) => boolean,
) {
  return {
    save: request(
      schema,
      async (db, actor, clock, data) => {
        const change = await toChange(db, data);
        return change ? adminWrite(db, actor, change, clock) : { status: "unchanged" as const };
      },
      allowed,
    ),
    preview: request(
      schema,
      async (db, actor, _clock, data) => {
        const change = await toChange(db, data);
        return change ? previewAdminChange(db, actor, change) : null;
      },
      allowed,
    ),
  };
}

export const setPasswordAction = request(
  input.passwordSetInput,
  async (db, actor, clock, data) => {
    await setPassword(db, actor, data, clock);
    return null;
  },
  (actor) => actor.caps.has("settings.people"),
);

const seesTeams = (actor: Actor) => adminNav(actor).teams;
/** 회사 규칙을 바꾸고 권한 증가 요청을 결정하는 사람. */
const setsRules = (actor: Actor) => actor.caps.has("settings.roles");

export const { save: savePersonAction, preview: previewPersonAction } = formActions(
  input.personInput,
  personChange,
  (actor) => adminNav(actor).people,
);

export const { save: saveTeamAction, preview: previewTeamAction } = formActions(
  input.teamInput,
  teamChange,
  seesTeams,
);

export const deleteTeamAction = request(
  input.teamRefInput,
  (db, actor, clock, { teamId, version }) =>
    adminWrite(db, actor, { kind: "team", op: "delete", id: teamId, version }, clock),
  seesTeams,
);

export const { save: setSelfHandlingAction, preview: previewSelfHandlingAction } = formActions(
  input.selfHandlingInput,
  async (_db, { enabled, version }) => ({
    kind: "company",
    key: "self_handling",
    version,
    value: { enabled },
  }),
  setsRules,
);

export const decideRequestAction = request(
  input.decisionInput,
  (db, actor, clock, { requestId, decision }) =>
    decideRequest(db, actor, requestId, decision, clock),
  setsRules,
);

/** 「바꾼 기록」·「막힌 곳」을 보는 사람. */
const viewsAdmin = (actor: Actor) => canViewAdmin(actor.caps);

/** 되돌리기는 「바꾼 기록」을 보는 사람만 기록을 찾아본다. */
export const undoAdminAction = request(
  input.undoInput,
  (db, actor, clock, data) => revertAdminEvent(db, actor, data.eventId, clock),
  viewsAdmin,
);

/** 설정 틀의 메뉴. */
export const settingsMenu = () =>
  result(async () => adminNav(await currentActor(getDb())));

export const peoplePageData = read(peopleScreen);
export const teamsPageData = read(teamsScreen);
export const blockedPageData = read(blockedScreen, {
  allowed: viewsAdmin,
  write: expireOldRequests,
});
