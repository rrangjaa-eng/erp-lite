/** 「결재가 막힌 곳」의 줄과 문구. 판정은 서버가 했고 여기서는 말로 옮기기만 한다. */
import type { AdminPreview } from "../../../src/flow/admin";
import type { AdminChange } from "../../../src/flow/admin-apply";
import type { BlockedScreen } from "../../../src/flow/blocked-screen";
import { kstDateOf } from "../../../src/time";
import {
  blockers,
  cannotSubmit,
  expensesToReassign,
  nameMap,
  plain,
  warn,
  type Line,
  type NameMap,
} from "../text";

/** 「가람님, 나래님 외 1명」 */
export function names(ids: readonly number[], people: NameMap) {
  const shown = ids.slice(0, 2).map((id) => `${people.get(id)}님`);
  const rest = ids.length - shown.length;
  return shown.join(", ") + (rest > 0 ? ` 외 ${rest}명` : "");
}

/** 한국 날짜 「12월 25일」. */
export function dayText(iso: string) {
  const [, month, day] = kstDateOf(iso).split("-");
  return `${Number(month)}월 ${Number(day)}일`;
}

export function switchRecord(record: BlockedScreen["f"]["switch"], people: NameMap) {
  if (record.by === null || record.at === null) return null;
  const verb = record.enabled ? "켰어요" : "껐어요";
  return `${people.get(record.by)}님이 ${dayText(record.at)}에 ${verb}`;
}

export function switchLines(enabled: boolean, preview: AdminPreview, people: NameMap): Line[] {
  const person = (id: number) => `${people.get(id)}님`;
  const held = expensesToReassign(preview);
  const going = preview.selfHandled.map(({ userId, approve, pay }) => {
    const kinds = [approve && "승인", pay && "지급"].filter(Boolean).join("·");
    return `${person(userId)}(${kinds})`;
  });
  const own = enabled
    ? [
        plain(
          going.length > 0
            ? `켜면 본인 처리로 가는 사람: ${going.join(", ")}`
            : "켜도 지금은 본인 처리로 가는 사람이 없어요",
        ),
      ]
    : held > 0
      ? [warn(`본인 처리 중인 ${held}건은 다른 사람에게 넘겨야 해요`)]
      : [];
  return [...blockers(preview), ...own, ...cannotSubmit(preview, person)];
}

type Lookups = Pick<BlockedScreen, "people" | "teams" | "roles">;

/** 승인할 사람이 읽는, 요청이 바꾸려는 것. */
export function changeText(change: AdminChange, screen: Lookups): string {
  const people = nameMap(screen.people);
  const teams = nameMap(screen.teams);
  const roles = nameMap(screen.roles);
  const roleText = (ids: number[]) => ids.map((id) => roles.get(id)).join(", ") || "없음";
  const leadText = (id: number | null) => (id === null ? "없음" : `${people.get(id)}님`);
  const parts = (list: (string | false | undefined)[]) => list.filter(Boolean).join(", ");

  switch (change.kind) {
    case "grant":
      return `${people.get(change.userId)}님 역할 → ${roleText(change.roleIds)}`;
    case "user": {
      if (change.op === "create") {
        const where = parts([teams.get(change.teamId), roleText(change.roleIds)]);
        return `새 사람 ${change.name} (${where})`;
      }
      const what = parts([
        change.name !== undefined && `이름 → ${change.name}`,
        change.teamId !== undefined && `팀 → ${teams.get(change.teamId)}`,
        change.active !== undefined && (change.active ? "다시 재직" : "비활성"),
        change.roleIds !== undefined && `역할 → ${roleText(change.roleIds)}`,
      ]);
      return `${people.get(change.id)}님: ${what}`;
    }
    case "team": {
      if (change.op === "create") {
        return `새 팀 ${change.name} (팀장 ${leadText(change.leadUserId)})`;
      }
      const team = teams.get(change.id);
      if (change.op === "delete") return `${team} 팀 지우기`;
      return parts([
        change.name !== undefined && `${team} 팀 이름 → ${change.name}`,
        change.leadUserId !== undefined && `${team} 팀장 → ${leadText(change.leadUserId)}`,
      ]);
    }
    case "company":
      return change.key === "self_handling"
        ? `본인 처리 ${change.value.enabled ? "켜기" : "끄기"}`
        : `회사 이름 → ${change.value}`;
  }
}

export type Fix = { href: string; label: string };

type Source =
  | { kind: "cannot"; hint: string | null }
  | { kind: "stuck"; step: BlockedScreen["b"][number] }
  | { kind: "request"; request: BlockedScreen["e"][number] }
  | { kind: "info" };

export type Row = Source & {
  key: string;
  tag: string;
  who: string;
  text: string;
  /** 누군가 손을 써야 하는 줄 */
  blocking: boolean;
  fix: Fix | null;
};

type Reason = BlockedScreen["a"][number]["reason"];

const HINTS: Partial<Record<Reason, string>> = {
  NO_BACKUP: "다른 사람을 더하거나 위의 본인 처리를 켜 주세요.",
  NO_PAYER: "다른 사람에게 '지급' 능력이 든 역할을 주세요.",
};

/** 조사까지. */
const ALONE_KINDS: Record<string, string> = {
  user: "사람을",
  grant: "역할을",
  team: "팀을",
  company: "회사 규칙을",
};

export function blockedRows(screen: BlockedScreen): Row[] {
  const people = nameMap(screen.people);
  const teams = nameMap(screen.teams);
  const routes = nameMap(screen.routes);
  const person = (id: number) => `${people.get(id)}님`;
  const peopleFix = (id?: number): Fix | null =>
    screen.open.people
      ? {
          href: id === undefined ? "/settings/people" : `/settings/people?id=${id}`,
          label: "사람 화면에서 고치기",
        }
      : null;
  const teamFix = (teamId: number): Fix | null =>
    screen.open.teams ? { href: `/settings/teams?id=${teamId}`, label: "팀장 정하기" } : null;

  // ⓐ 같은 순서·같은 단계·같은 이유(팀장이면 같은 팀)는 한 줄.
  const grouped = new Map<string, { first: BlockedScreen["a"][number]; ids: number[] }>();
  for (const blocked of screen.a) {
    const teamId =
      blocked.reason === "TEAM_LEAD_MISSING"
        ? screen.people.find((p) => p.id === blocked.userId)!.teamId
        : 0;
    const key = `a:${blocked.routeId}:${blocked.reason}:${blocked.seq}:${teamId}`;
    const group = grouped.get(key) ?? { first: blocked, ids: [] };
    group.ids.push(blocked.userId);
    grouped.set(key, group);
  }
  const cannot: Row[] = [...grouped].map(([key, { first, ids }]) => {
    const route = `'${routes.get(first.routeId)}'`;
    const step = `${route} ${first.seq}단계`;
    const teamId = screen.people.find((p) => p.id === first.userId)!.teamId;
    const text = {
      TEAM_LEAD_MISSING: `${step}: ${teams.get(teamId)} 팀에 팀장이 없어요`,
      ROLE_EMPTY: `${step}를 맡을 사람이 없어요`,
      PERSON_INACTIVE: `${step}에 정한 사람이 비활성이에요`,
      NO_BACKUP: `${route}: 대신 승인할 사람이 없어요`,
      NO_PAYER: `${route}: 지급할 사람이 없어요`,
    }[first.reason];
    return {
      kind: "cannot",
      key,
      tag: "낼 수 없음",
      who: names(ids, people),
      text,
      hint: HINTS[first.reason] ?? null,
      blocking: true,
      fix: first.reason === "TEAM_LEAD_MISSING" ? teamFix(teamId) : peopleFix(),
    };
  });

  const stuck: Row[] = screen.b.map((step) => {
    const doc = step.title === null ? step.docNo : `${step.docNo} ${step.title} ·`;
    const why = step.reason === "INACTIVE" ? "비활성이에요" : "자격을 잃었어요";
    return {
      kind: "stuck",
      step,
      key: `b:${step.expenseId}:${step.seq}`,
      tag: "넘겨야 함",
      who: person(step.actorId),
      text: `${doc} ${step.seq}단계 담당이 ${why}`,
      blocking: true,
      fix: peopleFix(step.actorId),
    };
  });

  const requests: Row[] = screen.e.map((request) => ({
    kind: "request",
    request,
    key: `e:${request.requestId}`,
    tag: "승인 요청",
    who: person(request.requestedBy),
    text: changeText(request.change, screen),
    blocking: true,
    fix: null,
  }));

  const info = (key: string, tag: string, who: string, text: string, fix: Fix | null = null) =>
    ({ kind: "info", key, tag, who, text, blocking: false, fix }) satisfies Row;

  const sole = screen.c.map(({ cap, onlyHolder, wouldBlock }) => {
    const work = cap === "pay" ? "지급할" : "대신 승인할";
    const text = `${work} 사람이 한 명이에요. 빠지면 ${names(wouldBlock, people)}이 낼 수 없어요`;
    return info(`c:${cap}`, "한 명뿐", person(onlyHolder), text, peopleFix());
  });
  const unused = screen.d.map(({ routeId }) =>
    info(
      `d:${routeId}`,
      "안 쓰는 순서",
      `'${routes.get(routeId)}'`,
      "이 결재 순서는 한 번도 골라지지 않아요",
    ),
  );
  const selfUsers = [...new Set(screen.f.selfRoutes.map((s) => s.userId))].map((userId) => {
    const mine = screen.f.selfRoutes.filter((s) => s.userId === userId);
    const kinds = [
      mine.some((s) => s.approve) && "승인",
      mine.some((s) => s.pay) && "지급",
    ].filter(Boolean);
    const text = `맡을 다른 사람이 없어 본인이 ${kinds.join("·")}해요`;
    return info(`f:self:${userId}`, "본인 처리", person(userId), text);
  });
  const recent = screen.f.recentSelf.map(({ expenseId, docNo, authorId, at }) =>
    info(
      `f:done:${expenseId}`,
      "본인 처리",
      person(authorId),
      `${docNo}을 ${dayText(at)}에 본인이 처리했어요`,
    ),
  );
  const alone = screen.f.alone.map(({ eventId, at, kind, actorId }) => {
    const text = `${dayText(at)}에 ${ALONE_KINDS[kind] ?? "설정을"} 혼자 바꿨어요`;
    return info(`f:alone:${eventId}`, "혼자 바꿈", person(actorId), text);
  });

  return [...cannot, ...stuck, ...requests, ...sole, ...unused, ...selfUsers, ...recent, ...alone];
}
