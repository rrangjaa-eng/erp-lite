import { sql, type AnyColumn } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  date,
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
import { ACCOUNT_NO_PATTERN, EVIDENCE_MAX_BYTES, MAX_WON } from "../src/limits";
import type { TaxRule } from "../src/money/tax";

// 값 목록의 정본. DB enum 과 TS 타입이 여기서 나온다.
export const ROLES = ["member", "lead", "finance", "admin"] as const;
export const EXPENSE_STATUSES = ["draft", "submitted", "approved", "rejected", "paid"] as const;
export const EVENT_KINDS = ["approved", "rejected", "cancelled"] as const;
export const TAX_RULES = [
  "none",
  "vat_added",
  "withholding",
  "company_borne",
] as const satisfies readonly TaxRule[];

export const DOCUMENT_TYPES = ["expense"] as const;
export const ASSIGNEE_KINDS = ["team_lead", "role", "person"] as const;
/** 결재 단계에 박는 원래 출처. */
export const SOURCE_KINDS = [...ASSIGNEE_KINDS, "backup", "pay_fallback", "self"] as const;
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
] as const;
export const REQUEST_STATUSES = ["pending", "approved", "rejected", "expired"] as const;

export type Role = (typeof ROLES)[number];
export type ExpenseStatus = (typeof EXPENSE_STATUSES)[number];

export const roleEnum = pgEnum("role", ROLES);
export const statusEnum = pgEnum("expense_status", EXPENSE_STATUSES);
export const eventEnum = pgEnum("approval_event_kind", EVENT_KINDS);
export const taxRuleEnum = pgEnum("tax_rule", TAX_RULES);
export const capabilityEnum = pgEnum("capability", CAPABILITY_KEYS);
export const documentTypeEnum = pgEnum("document_type", DOCUMENT_TYPES);
export const assigneeKindEnum = pgEnum("assignee_kind", ASSIGNEE_KINDS);
export const sourceKindEnum = pgEnum("source_kind", SOURCE_KINDS);
export const adminEventEnum = pgEnum("admin_event_kind", ADMIN_EVENT_KINDS);
export const requestStatusEnum = pgEnum("admin_request_status", REQUEST_STATUSES);

const id = () => integer().primaryKey().generatedAlwaysAsIdentity();
const money = (name: string) => bigint(name, { mode: "number" });
const at = (name: string) => timestamp(name, { withTimezone: true });
/** 동시 저장을 알아채는 번호. */
const version = () => integer().notNull().default(1);
const ref = (name: string, target: () => AnyPgColumn) => integer(name).references(target);
const inRange = (name: string, column: AnyColumn) =>
  check(name, sql`${column} between 0 and ${sql.raw(String(MAX_WON))}`);

/** 받는 계좌 3칸. 지출결의의 값을 지급 줄에 그대로 복사해 남긴다. */
const payee = () => ({
  payeeBank: text("payee_bank").notNull(),
  payeeAccountNo: text("payee_account_no").notNull(),
  payeeAccountHolder: text("payee_account_holder").notNull(),
});
const accountDigits = (name: string, column: AnyColumn) =>
  check(name, sql`${column} ~ ${sql.raw(`'${ACCOUNT_NO_PATTERN}'`)}`);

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
    role: roleEnum().notNull(),
    /** 사람은 지우지 않고 비활성으로만 돌린다. */
    active: boolean().notNull().default(true),
    version: version(),
  },
  (t) => [
    uniqueIndex("users_one_lead_per_team")
      .on(t.teamId)
      .where(sql`${t.role} = 'lead'`),
  ],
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

export const routeTeams = routeCondition("route_teams", "team_id", () => teams.id);
export const routeTaxKinds = routeCondition("route_tax_kinds", "tax_kind_id", () => taxKinds.id);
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

/** 키마다 valid_from 이 기준일 이하인 가장 늦은 줄이 값이다. JSON null 은 SQL NULL 로 저장된다. */
export const settings = pgTable(
  "settings",
  {
    key: text().notNull(),
    value: jsonb(),
    validFrom: date("valid_from").notNull(),
    version: version(),
  },
  (t) => [primaryKey({ columns: [t.key, t.validFrom] })],
);

export const expenses = pgTable(
  "expenses",
  {
    id: id(),
    authorId: integer("author_id")
      .notNull()
      .references(() => users.id),
    title: text().notNull(),
    payeeName: text("payee_name").notNull(),
    ...payee(),
    supplyKrw: money("supply_krw").notNull(),
    taxRule: taxRuleEnum("tax_rule").notNull(),
    recipientCount: integer("recipient_count").notNull(),
    evidenceDate: date("evidence_date").notNull(),
    status: statusEnum().notNull(),
    currentSeq: integer("current_seq"),
    version: integer().notNull().default(1),
    round: integer().notNull().default(0),
    /** 제출 때 박는다. 비어 있으면 작성자가 아닌 관리자 누구나. */
    payerId: integer("payer_id").references(() => users.id),
    /** 비목·세금 종류. 과제 9 에서 필수가 된다. */
    categoryId: ref("category_id", () => expenseCategories.id),
    taxKindId: ref("tax_kind_id", () => taxKinds.id),
    /** 아래 셋은 제출 때 박는 이번 회차의 결재 근거. */
    selfHandling: boolean("self_handling"),
    submitTeamId: ref("submit_team_id", () => teams.id),
    routeSnapshot: jsonb("route_snapshot"),
    previewVat: money("preview_vat"),
    previewWithholding: money("preview_withholding"),
    previewCompanyBorne: money("preview_company_borne"),
    previewPayable: money("preview_payable"),
    previewFormula: text("preview_formula"),
    /** 마지막으로 제출한 시각. 지급일의 아래 한계. */
    submittedAt: at("submitted_at"),
    createdAt: at("created_at").notNull(),
    updatedAt: at("updated_at").notNull(),
  },
  (t) => [
    inRange("expenses_supply_krw_range", t.supplyKrw),
    inRange("expenses_preview_vat_range", t.previewVat),
    inRange("expenses_preview_withholding_range", t.previewWithholding),
    inRange("expenses_preview_company_borne_range", t.previewCompanyBorne),
    inRange("expenses_preview_payable_range", t.previewPayable),
    accountDigits("expenses_payee_account_no_digits", t.payeeAccountNo),
    check("expenses_submitted_at_kept", sql`${t.status} = 'draft' or ${t.submittedAt} is not null`),
    check("expenses_recipient_count_positive", sql`${t.recipientCount} >= 1`),
    check(
      "expenses_seq_only_submitted",
      sql`(${t.status} = 'submitted') = (${t.currentSeq} is not null)`,
    ),
  ],
);

export const approvalSteps = pgTable(
  "approval_steps",
  {
    id: id(),
    expenseId: integer("expense_id")
      .notNull()
      .references(() => expenses.id),
    round: integer().notNull(),
    seq: integer().notNull(),
    approverRole: roleEnum("approver_role").notNull(),
    approverId: integer("approver_id").references(() => users.id),
    isPay: boolean("is_pay").notNull().default(false),
    /** 원래 출처. 바뀌지 않는다. 과제 10 에서 필수가 된다. */
    sourceKind: sourceKindEnum("source_kind"),
    sourceTeamId: ref("source_team_id", () => teams.id),
    sourceRoleId: ref("source_role_id", () => roles.id),
    sourceUserId: ref("source_user_id", () => users.id),
    /** 지금 담당자. 과제 10 에서 필수가 된다. */
    actorId: ref("actor_id", () => users.id),
  },
  (t) => [
    unique("approval_steps_order").on(t.expenseId, t.round, t.seq),
    check(
      "approval_steps_approver_pinned",
      sql`(${t.approverRole} = 'admin') = (${t.approverId} is null)`,
    ),
  ],
);

/** 덧붙이기만 한다. 고치거나 지우는 코드는 없다. */
export const approvalEvents = pgTable("approval_events", {
  id: id(),
  stepId: integer("step_id")
    .notNull()
    .references(() => approvalSteps.id),
  kind: eventEnum().notNull(),
  actorId: integer("actor_id")
    .notNull()
    .references(() => users.id),
  comment: text(),
  at: at("at").notNull(),
});

export const payments = pgTable(
  "payments",
  {
    id: id(),
    expenseId: integer("expense_id")
      .notNull()
      .references(() => expenses.id),
    vat: money("vat").notNull(),
    withholding: money("withholding").notNull(),
    companyBorne: money("company_borne").notNull(),
    payable: money("payable").notNull(),
    taxInputs: jsonb("tax_inputs").notNull(),
    formula: text().notNull(),
    /** 사람이 정한 지급일. 원천징수·회사 대납 세율의 기준일. */
    payDate: date("pay_date").notNull(),
    ...payee(),
    paidAt: at("paid_at").notNull(),
    paidBy: integer("paid_by")
      .notNull()
      .references(() => users.id),
    cancelledAt: at("cancelled_at"),
    cancelledBy: integer("cancelled_by").references(() => users.id),
    cancelReason: text("cancel_reason"),
  },
  (t) => [
    inRange("payments_vat_range", t.vat),
    inRange("payments_withholding_range", t.withholding),
    inRange("payments_company_borne_range", t.companyBorne),
    inRange("payments_payable_range", t.payable),
    accountDigits("payments_payee_account_no_digits", t.payeeAccountNo),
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
  },
  (t) => [
    check(
      "evidence_files_size_range",
      sql`${t.sizeBytes} between 1 and ${sql.raw(String(EVIDENCE_MAX_BYTES))}`,
    ),
    index("evidence_files_expense").on(t.expenseId),
  ],
);
