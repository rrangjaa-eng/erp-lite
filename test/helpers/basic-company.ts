/** 지출 흐름 시험용 회사: 팀원 → 팀장 → 경영관리 → 지급(경영관리). */
import type { Db } from "../../db/client";
import { buildFrom } from "./build-company";
import type { Company } from "./companies";
import { CAPABILITY_KEYS } from "../../src/flow/capabilities";
import { loadActor } from "../../src/flow/access";
import { STARTER } from "../../src/flow/starter";

const staff = ["직원"];
const company: Company = {
  teams: [
    { name: "사업팀", lead: "팀장" },
    { name: "경영관리팀", lead: "관리자" },
  ],
  people: [
    { name: "팀원", team: "사업팀", roles: staff },
    { name: "팀장", team: "사업팀", roles: staff },
    { name: "경영관리", team: "경영관리팀", roles: ["직원", "경영관리"] },
    { name: "관리자", team: "경영관리팀", roles: ["직원", "관리자"] },
    { name: "다른 팀원", team: "경영관리팀", roles: staff },
  ],
  roles: [
    { name: "관리자", caps: CAPABILITY_KEYS },
    ...STARTER.roles.filter((r) => r.name !== "관리자"),
  ],
  routes: [
    {
      name: "기본",
      priority: null,
      steps: [
        { kind: "team_lead" },
        { kind: "role", role: "경영관리" },
        { kind: "role", role: "경영관리", isPay: true },
      ],
    },
  ],
  taxKinds: STARTER.taxKinds,
  categories: [STARTER.category],
  selfHandling: false,
};

export async function buildBasicCompany(db: Db) {
  const ids = await buildFrom(db, company);
  const actor = (name: string) => loadActor(db, ids.user(name));
  return {
    member: await actor("팀원"),
    lead: await actor("팀장"),
    officer: await actor("경영관리"),
    admin: await actor("관리자"),
    other: await actor("다른 팀원"),
    ids,
  };
}
