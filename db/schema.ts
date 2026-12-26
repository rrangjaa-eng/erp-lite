import { sql, type AnyColumn } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { CAPABILITY_KEYS } from "../src/flow/capabilities";
import type { RouteDef } from "../src/flow/route-types";
import { ACCOUNT_NO_PATTERN, EVIDENCE_MAX_BYTES, MAX_WON } from "../src/limits";
import type { TaxRule } from "../src/money/tax";

// 값 목록의 정본. DB enum 과 TS 타입이 여기서 나온다.
export const EXPENSE_STATUSES = [
  "draft",
  "submitted",
  "approved",
  "rejected",
  "paid",
] as const;
export const EVENT_KINDS = [
  "approved",
  "rejected",
  "cancelled",
  "sent_back",
  "reassign",
] as const;
export const TAX_RULES = [
  "none",
  "vat_added",
  "withholding",
  "company_borne",
] as const satisfies readonly TaxRule[];

export const VAT_DEDUCTIBILITY = [
  "deductible",
  "non_deductible",
  "undetermined",
] as const;
export const DOCUMENT_TYPES = ["expense"] as const;
export const ASSIGNEE_KINDS = ["team_lead", "role", "person"] as const;
/** 결재 단계에 박는 원래 출처. */
export const SOURCE_KINDS = [
  ...ASSIGNEE_KINDS,
  "backup",
  "pay_fallback",
  "self",
] as const;
export const ADMIN_EVENT_KINDS = [
  "user",
  "team",
  "role",
  "grant",
  "route",
  "category",
  "tax",
  "company",
  "setup",
  "recover",
  "request",
  "request_decision",
  /** 비밀번호를 정함. 값은 어디에도 남기지 않는다. */
  "password",
] as const;
export const REQUEST_STATUSES = [
  "pending",
  "approved",
  "rejected",
  "expired",
] as const;

export type ExpenseStatus = (typeof EXPENSE_STATUSES)[number];

export const statusEnum = pgEnum("expense_status", EXPENSE_STATUSES);
export const eventEnum = pgEnum("approval_event_kind", EVENT_KINDS);
export const taxRuleEnum = pgEnum("tax_rule", TAX_RULES);
export const capabilityEnum = pgEnum("capability", CAPABILITY_KEYS);
export const documentTypeEnum = pgEnum("document_type", DOCUMENT_TYPES);
export const assigneeKindEnum = pgEnum("assignee_kind", ASSIGNEE_KINDS);
export const sourceKindEnum = pgEnum("source_kind", SOURCE_KINDS);
export const adminEventEnum = pgEnum("admin_event_kind", ADMIN_EVENT_KINDS);
export const requestStatusEnum = pgEnum(
  "admin_request_status",
  REQUEST_STATUSES,
);
export const vatDeductibilityEnum = pgEnum(
  "vat_deductibility",
  VAT_DEDUCTIBILITY,
);

const id = () => integer().primaryKey().generatedAlwaysAsIdentity();
const money = (name: string) => bigint(name, { mode: "number" });
const at = (name: string) => timestamp(name, { withTimezone: true });
/** 동시 저장을 알아채는 번호. */
const version = () => integer().notNull().default(1);
/** 빈칸·줄바꿈뿐이 아닌 글. NULL 은 거짓. */
const ref = (name: string, target: () => AnyPgColumn) =>
  integer(name).references(target);
const inRange = (name: string, column: AnyColumn) =>
  check(name, sql`${column} between 0 and ${sql.raw(String(MAX_WON))}`);

/** 받는 계좌 3칸. */
const payee = () => ({
  payeeBank: text("payee_bank").notNull(),
  payeeAccountNo: text("payee_account_no").notNull(),
  payeeAccountHolder: text("payee_account_holder").notNull(),
});
const accountDigits = (name: string, column: AnyColumn) =>
  check(name, sql`${column} ~ ${sql.raw(`'${ACCOUNT_NO_PATTERN}'`)}`);

/** 지출결의의 내용 칸. 낼 때 그대로 회차(expense_rounds)에 복사한다. */
const content = () => ({
  title: text().notNull(),
  payeeName: text("payee_name").notNull(),
  ...payee(),
  supplyKrw: money("supply_krw").notNull(),
  taxKindId: ref("tax_kind_id", () => taxKinds.id).notNull(),
  categoryId: ref("category_id", () => expenseCategories.id).notNull(),
  recipientCount: integer("recipient_count").notNull(),
  evidenceDate: date("evidence_date").notNull(),
  /** 부가세 공제 여부. 지금은 늘 「미정」(정하는 행동은 다음 계획). */
  vatDeductibility: vatDeductibilityEnum("vat_deductibility")
    .notNull()
    .default("undetermined"),
});
/** 셈한 금액과 그 식. 회차(낼 때)와 지급(지급일)이 같은 모양으로 저장한다. */
const taxAmounts = () => ({
  vat: money("vat").notNull(),
  withholding: money("withholding").notNull(),
  companyBorne: money("company_borne").notNull(),
  payable: money("payable").notNull(),
  taxInputs: jsonb("tax_inputs").notNull(),
  formula: text().notNull(),
});
type AmountColumns = Record<
  "vat" | "withholding" | "companyBorne" | "payable",
  AnyColumn
>;
const amountRanges = (table: string, t: AmountColumns) => [
  inRange(`${table}_vat_range`, t.vat),
  inRange(`${table}_withholding_range`, t.withholding),
  inRange(`${table}_company_borne_range`, t.companyBorne),
  inRange(`${table}_payable_range`, t.payable),
];

export const teams = pgTable("teams", {
  id: id(),
  name: text().notNull().unique(),
  /** 팀장은 역할이 아니라 직책이다. 비어 있으면 팀장 없음. */
  leadUserId: ref("lead_user_id", (): AnyPgColumn => users.id),
  version: version(),
});

export const users = pgTable(
  "users",
  {
    id: id(),
    name: text().notNull(),
    teamId: integer("team_id")
      .notNull()
      .references(() => teams.id),
    /** 사람은 지우지 않고 비활성으로만 돌린다. */
    active: boolean().notNull().default(true),
    version: version(),
    /** 비었거나 비밀번호가 없으면 로그인하지 못한다. */
    loginId: text("login_id").unique(),
    passwordHash: text("password_hash"),
    /** 잇따라 틀린 횟수와 잠긴 끝 시각. 로그가 아니라 이 칸이 정본이다. */
    failedLogins: integer("failed_logins").notNull().default(0),
    lockedUntil: at("locked_until"),
  },
  (t) => [
    check("users_login_id_lower", sql`${t.loginId} = lower(${t.loginId})`),
    check("users_failed_logins_range", sql`${t.failedLogins} >= 0`),
  ],
);

/** 로그인한 세션. 쿠키 값은 두지 않고 그 SHA-256 만 둔다. */
export const sessions = pgTable(
  "sessions",
  {
    tokenHash: text("token_hash").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    createdAt: at("created_at").notNull(),
    expiresAt: at("expires_at").notNull(),
  },
  (t) => [index("sessions_user_id_idx").on(t.userId)],
);

export const roles = pgTable("roles", {
  id: id(),
  name: text().notNull().unique(),
  version: version(),
  archivedAt: at("archived_at"),
});

export const roleCapabilities = pgTable(
  "role_capabilities",
  {
    roleId: ref("role_id", () => roles.id).notNull(),
    capability: capabilityEnum().notNull(),
  },
  (t) => [primaryKey({ columns: [t.roleId, t.capability] })],
);

/** 한 사람이 여러 역할을 가질 수 있다. */
export const userRoles = pgTable(
  "user_roles",
  {
    userId: ref("user_id", () => users.id).notNull(),
    roleId: ref("role_id", () => roles.id).notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.roleId] })],
);

export const expenseCategories = pgTable("expense_categories", {
  id: id(),
  name: text().notNull().unique(),
  active: boolean().notNull().default(true),
  version: version(),
});

/** 세금 종류. 방식(method)은 만든 뒤 바꿀 수 없다(0001_guards 트리거). */
export const taxKinds = pgTable("tax_kinds", {
  id: id(),
  name: text().notNull().unique(),
  method: taxRuleEnum().notNull(),
  archivedAt: at("archived_at"),
  version: version(),
});

export const taxKindVersions = pgTable(
  "tax_kind_versions",
  {
    kindId: ref("kind_id", () => taxKinds.id).notNull(),
    validFrom: date("valid_from").notNull(),
    params: jsonb().notNull(),
  },
  (t) => [primaryKey({ columns: [t.kindId, t.validFrom] })],
);

export const approvalRoutes = pgTable(
  "approval_routes",
  {
    id: id(),
    documentType: documentTypeEnum("document_type").notNull(),
    name: text().notNull(),
    /** 작은 것부터 본다. 비어 있으면 기본 순서. */
    priority: integer(),
    /** 공급가 이상·미만. 비어 있으면 끝이 없다. */
    minSupplyKrw: money("min_supply_krw"),
    maxSupplyKrw: money("max_supply_krw"),
    version: version(),
    archivedAt: at("archived_at"),
  },
  (t) => [
    // 보관한 순서의 우선순위는 다시 쓸 수 있다.
    uniqueIndex("approval_routes_priority")
      .on(t.documentType, t.priority)
      .where(sql`${t.archivedAt} is null`),
    uniqueIndex("approval_routes_one_default")
      .on(t.documentType)
      .where(sql`${t.priority} is null and ${t.archivedAt} is null`),
    check(
      "approval_routes_default_unconditional",
      sql`${t.priority} is not null or num_nonnulls(${t.minSupplyKrw}, ${t.maxSupplyKrw}) = 0`,
    ),
    // 0 ≤ 이상 < 미만 ≤ MAX_WON. 비어 있는 쪽은 끝값으로 본다.
    check(
      "approval_routes_supply_range",
      sql`coalesce(${t.minSupplyKrw}, 0) >= 0
        and coalesce(${t.maxSupplyKrw}, ${sql.raw(String(MAX_WON))}) <= ${sql.raw(String(MAX_WON))}
        and coalesce(${t.minSupplyKrw}, 0) < coalesce(${t.maxSupplyKrw}, ${sql.raw(String(MAX_WON))})`,
    ),
  ],
);

/** 결재 순서의 조건 하나를 담는 표: (route_id, 대상 id). */
const routeCondition = <N extends string>(
  table: string,
  column: N,
  target: () => AnyPgColumn,
) =>
  pgTable(
    table,
    {
      routeId: ref("route_id", () => approvalRoutes.id).notNull(),
      targetId: ref(column, target).notNull(),
    },
    (t) => [primaryKey({ columns: [t.routeId, t.targetId] })],
  );

export const routeTeams = routeCondition(
  "route_teams",
  "team_id",
  () => teams.id,
);
export const routeTaxKinds = routeCondition(
  "route_tax_kinds",
  "tax_kind_id",
  () => taxKinds.id,
);
export const routeCategories = routeCondition(
  "route_categories",
  "category_id",
  () => expenseCategories.id,
);

export const routeSteps = pgTable(
  "route_steps",
  {
    routeId: ref("route_id", () => approvalRoutes.id).notNull(),
    seq: integer().notNull(),
    isPay: boolean("is_pay").notNull(),
    assigneeKind: assigneeKindEnum("assignee_kind").notNull(),
    roleId: ref("role_id", () => roles.id),
    userId: ref("user_id", () => users.id),
  },
  (t) => [
    primaryKey({ columns: [t.routeId, t.seq] }),
    check(
      "route_steps_assignee_pair",
      sql`(${t.assigneeKind} = 'role') = (${t.roleId} is not null)
        and (${t.assigneeKind} = 'person') = (${t.userId} is not null)`,
    ),
    uniqueIndex("route_steps_one_pay")
      .on(t.routeId)
      .where(sql`${t.isPay}`),
  ],
);

/** 덧붙이기만 한다(0001_guards 트리거). */
export const adminEvents = pgTable("admin_events", {
  id: id(),
  at: at("at").notNull(),
  /** 설치·복구는 비어 있다. */
  actorId: ref("actor_id", () => users.id),
  kind: adminEventEnum().notNull(),
  target: text().notNull(),
  before: jsonb(),
  after: jsonb(),
  impact: jsonb(),
  /** 승인해 줄 다른 사람이 없어 혼자 바꿈. */
  alone: boolean().notNull().default(false),
  reason: text(),
});

export const adminChangeRequests = pgTable("admin_change_requests", {
  id: id(),
  requestedBy: ref("requested_by", () => users.id).notNull(),
  change: jsonb().notNull(),
  baseVersions: jsonb("base_versions").notNull(),
  status: requestStatusEnum().notNull(),
  decidedBy: ref("decided_by", () => users.id),
  decidedAt: at("decided_at"),
  reason: text(),
  createdAt: at("created_at").notNull(),
});

export const settings = pgTable("settings", {
  key: text().primaryKey(),
  value: jsonb().notNull(),
  version: version(),
});

export const expenses = pgTable(
  "expenses",
  {
    id: id(),
    /** `EX-YY-NNNN`. 처음 낼 때 붙고 안 바뀐다. */
    docNo: text("doc_no").unique(),
    authorId: integer("author_id")
      .notNull()
      .references(() => users.id),
    ...content(),
    status: statusEnum().notNull(),
    currentSeq: integer("current_seq"),
    version: integer().notNull().default(1),
    /** 지금까지 낸 횟수. 0 이면 낸 적 없음. */
    round: integer().notNull().default(0),
    createdAt: at("created_at").notNull(),
    updatedAt: at("updated_at").notNull(),
  },
  (t) => [
    inRange("expenses_supply_krw_range", t.supplyKrw),
    accountDigits("expenses_payee_account_no_digits", t.payeeAccountNo),
    check(
      "expenses_doc_no_with_round",
      sql`(${t.round} > 0) = (${t.docNo} is not null)`,
    ),
    check("expenses_round_kept", sql`${t.status} = 'draft' or ${t.round} > 0`),
    check("expenses_recipient_count_positive", sql`${t.recipientCount} >= 1`),
    // 결재 중이면 지금 결재 단계, 승인됐으면 지급 단계가 차례다.
    check(
      "expenses_seq_in_flight",
      sql`(${t.status} in ('submitted', 'approved')) = (${t.currentSeq} is not null)`,
    ),
  ],
);

/** (expense_id, round) 로 회차를 가리키는 외래 키. */
const roundKey = (name: string, expenseId: AnyPgColumn, round: AnyPgColumn) =>
  foreignKey({
    name,
    columns: [expenseId, round],
    foreignColumns: [expenseRounds.expenseId, expenseRounds.round],
  });

/** 낼 때의 사본. 덧붙이기만 한다(0001_guards). 승인·지급은 expenses 가 아니라 이것을 읽는다. */
export const expenseRounds = pgTable(
  "expense_rounds",
  {
    expenseId: ref("expense_id", () => expenses.id).notNull(),
    round: integer().notNull(),
    submittedAt: at("submitted_at").notNull(),
    ...content(),
    categoryName: text("category_name").notNull(),
    teamId: ref("team_id", () => teams.id).notNull(),
    teamName: text("team_name").notNull(),
    /** 낼 때의 본인 처리 스위치. */
    selfHandling: boolean("self_handling").notNull(),
    ...taxAmounts(),
    routeSnapshot: jsonb("route_snapshot").$type<RouteDef>().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.expenseId, t.round] }),
    inRange("expense_rounds_supply_krw_range", t.supplyKrw),
    ...amountRanges("expense_rounds", t),
    accountDigits("expense_rounds_payee_account_no_digits", t.payeeAccountNo),
  ],
);

/** 그 회차에 붙어 있던 증빙. 덧붙이기만 한다. */
export const expenseRoundFiles = pgTable(
  "expense_round_files",
  {
    expenseId: integer("expense_id").notNull(),
    round: integer().notNull(),
    fileId: ref("file_id", () => evidenceFiles.id).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.expenseId, t.round, t.fileId] }),
    roundKey("expense_round_files_round", t.expenseId, t.round),
  ],
);

export const approvalSteps = pgTable(
  "approval_steps",
  {
    id: id(),
    expenseId: integer("expense_id").notNull(),
    round: integer().notNull(),
    seq: integer().notNull(),
    isPay: boolean("is_pay").notNull(),
    /** 원래 출처. 바뀌지 않는다. */
    sourceKind: sourceKindEnum("source_kind").notNull(),
    sourceTeamId: ref("source_team_id", () => teams.id),
    sourceRoleId: ref("source_role_id", () => roles.id),
    sourceUserId: ref("source_user_id", () => users.id),
    /** 담당자. 바꾸는 길은 넘기기 기록을 넣는 트리거뿐이다(D-043). */
    actorId: ref("actor_id", () => users.id).notNull(),
    /** 승인한 사람. 비어 있으면 끝나지 않은 단계. 승인·승인 취소 기록을 넣는 트리거만 고친다(D-043). */
    approvedBy: ref("approved_by", () => users.id),
    /** 이 회차에 승인한 적이 있다. 취소해도 남아, 앞 단계의 승인 취소를 막는다(지출 §4-1). 승인 기록 트리거만 고친다. */
    hasApproved: boolean("has_approved").notNull().default(false),
  },
  (t) => [
    unique("approval_steps_order").on(t.expenseId, t.round, t.seq),
    uniqueIndex("approval_steps_one_pay")
      .on(t.expenseId, t.round)
      .where(sql`${t.isPay}`),
    roundKey("approval_steps_round", t.expenseId, t.round),
  ],
);

/** 덧붙이기만 한다. 고치거나 지우는 코드는 없다. */
export const approvalEvents = pgTable(
  "approval_events",
  {
    id: id(),
    stepId: integer("step_id")
      .notNull()
      .references(() => approvalSteps.id),
    kind: eventEnum().notNull(),
    actorId: integer("actor_id")
      .notNull()
      .references(() => users.id),
    /** 담당 바꾸기(reassign) 기록의 바꾸기 전·후. 그 밖에는 비어 있다. */
    fromActorId: ref("from_actor_id", () => users.id),
    toActorId: ref("to_actor_id", () => users.id),
    comment: text(),
    at: at("at").notNull(),
  },
  (t) => [
    check(
      "approval_events_reassign_pair",
      sql`num_nonnulls(${t.fromActorId}, ${t.toActorId}) = case when ${t.kind} = 'reassign' then 2 else 0 end`,
    ),
    // 반려·돌려보내기·지급 취소의 사유 필수 CHECK 는 has_text 를 써서 0001_guards.sql 에 있다.
  ],
);

export const payments = pgTable(
  "payments",
  {
    id: id(),
    expenseId: integer("expense_id").notNull(),
    /** 지급한 회차. 받는 계좌는 그 회차의 것이다. */
    round: integer().notNull(),
    ...taxAmounts(),
    /** 사람이 정한 지급일. 원천징수·회사 대납 세율의 기준일. */
    payDate: date("pay_date").notNull(),
    paidAt: at("paid_at").notNull(),
    paidBy: integer("paid_by")
      .notNull()
      .references(() => users.id),
    cancelledAt: at("cancelled_at"),
    cancelledBy: integer("cancelled_by").references(() => users.id),
    cancelReason: text("cancel_reason"),
  },
  (t) => [
    ...amountRanges("payments", t),
    roundKey("payments_round", t.expenseId, t.round),
    check(
      "payments_cancel_all_or_none",
      sql`num_nulls(${t.cancelledAt}, ${t.cancelledBy}, ${t.cancelReason}) in (0, 3)`,
    ),
    uniqueIndex("payments_one_active")
      .on(t.expenseId)
      .where(sql`${t.cancelledAt} is null`),
  ],
);

/** 증빙 파일의 기록. 내용은 EvidenceStore 에 storage_key 로 있다. */
export const evidenceFiles = pgTable(
  "evidence_files",
  {
    id: id(),
    expenseId: integer("expense_id")
      .notNull()
      .references(() => expenses.id),
    fileName: text("file_name").notNull(),
    mime: text().notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    sha256: text().notNull(),
    storageKey: text("storage_key").notNull().unique(),
    uploadedBy: integer("uploaded_by")
      .notNull()
      .references(() => users.id),
    uploadedAt: at("uploaded_at").notNull(),
    /** 다음에 낼 때 넣을 것인가. 낸 적 있는 파일은 지우지 않고 이것만 끈다. */
    inNextRound: boolean("in_next_round").notNull().default(true),
    /** 계좌 증빙(통장 사본 칸으로 올린 파일). 뒤에 바꾸지 않는다. */
    isAccountDoc: boolean("is_account_doc").notNull().default(false),
  },
  (t) => [
    check(
      "evidence_files_size_range",
      sql`${t.sizeBytes} between 1 and ${sql.raw(String(EVIDENCE_MAX_BYTES))}`,
    ),
    index("evidence_files_expense").on(t.expenseId),
  ],
);
