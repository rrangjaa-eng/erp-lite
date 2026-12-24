import { sql, type AnyColumn } from "drizzle-orm";
import {
  bigint,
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

export type Role = (typeof ROLES)[number];
export type ExpenseStatus = (typeof EXPENSE_STATUSES)[number];

export const roleEnum = pgEnum("role", ROLES);
export const statusEnum = pgEnum("expense_status", EXPENSE_STATUSES);
export const eventEnum = pgEnum("approval_event_kind", EVENT_KINDS);
export const taxRuleEnum = pgEnum("tax_rule", TAX_RULES);

const id = () => integer().primaryKey().generatedAlwaysAsIdentity();
const money = (name: string) => bigint(name, { mode: "number" });
const at = (name: string) => timestamp(name, { withTimezone: true });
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

export const teams = pgTable("teams", { id: id(), name: text().notNull() });

export const users = pgTable(
  "users",
  {
    id: id(),
    name: text().notNull(),
    teamId: integer("team_id")
      .notNull()
      .references(() => teams.id),
    role: roleEnum().notNull(),
  },
  (t) => [
    uniqueIndex("users_one_lead_per_team")
      .on(t.teamId)
      .where(sql`${t.role} = 'lead'`),
  ],
);

/** 키마다 valid_from 이 기준일 이하인 가장 늦은 줄이 값이다. JSON null 은 SQL NULL 로 저장된다. */
export const settings = pgTable(
  "settings",
  {
    key: text().notNull(),
    value: jsonb(),
    validFrom: date("valid_from").notNull(),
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
