import type { ASSIGNEE_KINDS, SOURCE_KINDS } from "../../db/schema";

export type AssigneeKind = (typeof ASSIGNEE_KINDS)[number];

export type StepDef = {
  seq: number;
  isPay: boolean;
  kind: AssigneeKind;
  roleId: number | null;
  userId: number | null;
};

/** 결재 순서 하나. 회차에 박는 routeSnapshot 도 이 모양이다. */
export type RouteDef = {
  id: number;
  version: number;
  name: string;
  /** null 이면 기본 순서 */
  priority: number | null;
  archived: boolean;
  /** 조건. 빈 목록·null 은 「무엇이든」 */
  teamIds: number[];
  minSupply: number | null;
  maxSupply: number | null;
  taxKindIds: number[];
  categoryIds: number[];
  steps: StepDef[];
};

export type SourceKind = (typeof SOURCE_KINDS)[number];

export type RouteQuery = {
  teamId: number;
  supply: number;
  taxKindId: number;
  categoryId: number;
};

export type RouteIssue = {
  routeId: number | null;
  code:
    | "NO_DEFAULT"
    | "PRIORITY_DUP"
    | "NO_APPROVAL_STEP"
    | "PAY_STEP"
    | "PAY_CAP_MISSING"
    | "SUPPLY_RANGE"
    | "REF_DEAD"
    | "SHADOWED";
  message: string;
};
