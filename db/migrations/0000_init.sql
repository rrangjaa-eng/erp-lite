CREATE TYPE "public"."approval_event_kind" AS ENUM('approved', 'rejected', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."role" AS ENUM('member', 'lead', 'finance', 'admin');--> statement-breakpoint
CREATE TYPE "public"."expense_status" AS ENUM('draft', 'submitted', 'approved', 'rejected', 'paid');--> statement-breakpoint
CREATE TYPE "public"."tax_rule" AS ENUM('none', 'vat_added', 'withholding', 'company_borne');--> statement-breakpoint
CREATE TABLE "approval_events" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "approval_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"step_id" integer NOT NULL,
	"kind" "approval_event_kind" NOT NULL,
	"actor_id" integer NOT NULL,
	"comment" text,
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "approval_steps" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "approval_steps_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"expense_id" integer NOT NULL,
	"round" integer NOT NULL,
	"seq" integer NOT NULL,
	"approver_role" "role" NOT NULL,
	"approver_id" integer,
	CONSTRAINT "approval_steps_order" UNIQUE("expense_id","round","seq"),
	CONSTRAINT "approval_steps_approver_pinned" CHECK (("approval_steps"."approver_role" = 'admin') = ("approval_steps"."approver_id" is null))
);
--> statement-breakpoint
CREATE TABLE "evidence_files" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "evidence_files_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"expense_id" integer NOT NULL,
	"file_name" text NOT NULL,
	"mime" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"sha256" text NOT NULL,
	"storage_key" text NOT NULL,
	"uploaded_by" integer NOT NULL,
	"uploaded_at" timestamp with time zone NOT NULL,
	CONSTRAINT "evidence_files_storage_key_unique" UNIQUE("storage_key"),
	CONSTRAINT "evidence_files_size_range" CHECK ("evidence_files"."size_bytes" between 1 and 10485760)
);
--> statement-breakpoint
CREATE TABLE "expenses" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "expenses_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"author_id" integer NOT NULL,
	"title" text NOT NULL,
	"payee_name" text NOT NULL,
	"payee_bank" text NOT NULL,
	"payee_account_no" text NOT NULL,
	"payee_account_holder" text NOT NULL,
	"supply_krw" bigint NOT NULL,
	"tax_rule" "tax_rule" NOT NULL,
	"recipient_count" integer NOT NULL,
	"evidence_date" date NOT NULL,
	"status" "expense_status" NOT NULL,
	"current_seq" integer,
	"version" integer DEFAULT 1 NOT NULL,
	"round" integer DEFAULT 0 NOT NULL,
	"payer_id" integer,
	"preview_vat" bigint,
	"preview_withholding" bigint,
	"preview_company_borne" bigint,
	"preview_payable" bigint,
	"preview_formula" text,
	"submitted_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "expenses_supply_krw_range" CHECK ("expenses"."supply_krw" between 0 and 1000000000000000),
	CONSTRAINT "expenses_preview_vat_range" CHECK ("expenses"."preview_vat" between 0 and 1000000000000000),
	CONSTRAINT "expenses_preview_withholding_range" CHECK ("expenses"."preview_withholding" between 0 and 1000000000000000),
	CONSTRAINT "expenses_preview_company_borne_range" CHECK ("expenses"."preview_company_borne" between 0 and 1000000000000000),
	CONSTRAINT "expenses_preview_payable_range" CHECK ("expenses"."preview_payable" between 0 and 1000000000000000),
	CONSTRAINT "expenses_payee_account_no_digits" CHECK ("expenses"."payee_account_no" ~ '^[0-9]{6,20}$'),
	CONSTRAINT "expenses_submitted_at_kept" CHECK ("expenses"."status" = 'draft' or "expenses"."submitted_at" is not null),
	CONSTRAINT "expenses_recipient_count_positive" CHECK ("expenses"."recipient_count" >= 1),
	CONSTRAINT "expenses_seq_only_submitted" CHECK (("expenses"."status" = 'submitted') = ("expenses"."current_seq" is not null))
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "payments_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"expense_id" integer NOT NULL,
	"vat" bigint NOT NULL,
	"withholding" bigint NOT NULL,
	"company_borne" bigint NOT NULL,
	"payable" bigint NOT NULL,
	"tax_inputs" jsonb NOT NULL,
	"formula" text NOT NULL,
	"pay_date" date NOT NULL,
	"payee_bank" text NOT NULL,
	"payee_account_no" text NOT NULL,
	"payee_account_holder" text NOT NULL,
	"paid_at" timestamp with time zone NOT NULL,
	"paid_by" integer NOT NULL,
	"cancelled_at" timestamp with time zone,
	"cancelled_by" integer,
	"cancel_reason" text,
	CONSTRAINT "payments_vat_range" CHECK ("payments"."vat" between 0 and 1000000000000000),
	CONSTRAINT "payments_withholding_range" CHECK ("payments"."withholding" between 0 and 1000000000000000),
	CONSTRAINT "payments_company_borne_range" CHECK ("payments"."company_borne" between 0 and 1000000000000000),
	CONSTRAINT "payments_payable_range" CHECK ("payments"."payable" between 0 and 1000000000000000),
	CONSTRAINT "payments_payee_account_no_digits" CHECK ("payments"."payee_account_no" ~ '^[0-9]{6,20}$'),
	CONSTRAINT "payments_cancel_all_or_none" CHECK (num_nulls("payments"."cancelled_at", "payments"."cancelled_by", "payments"."cancel_reason") in (0, 3))
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"key" text NOT NULL,
	"value" jsonb,
	"valid_from" date NOT NULL,
	CONSTRAINT "settings_key_valid_from_pk" PRIMARY KEY("key","valid_from")
);
--> statement-breakpoint
CREATE TABLE "teams" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "teams_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"name" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "users_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"team_id" integer NOT NULL,
	"role" "role" NOT NULL
);
--> statement-breakpoint
ALTER TABLE "approval_events" ADD CONSTRAINT "approval_events_step_id_approval_steps_id_fk" FOREIGN KEY ("step_id") REFERENCES "public"."approval_steps"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_events" ADD CONSTRAINT "approval_events_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_steps" ADD CONSTRAINT "approval_steps_expense_id_expenses_id_fk" FOREIGN KEY ("expense_id") REFERENCES "public"."expenses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_steps" ADD CONSTRAINT "approval_steps_approver_id_users_id_fk" FOREIGN KEY ("approver_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence_files" ADD CONSTRAINT "evidence_files_expense_id_expenses_id_fk" FOREIGN KEY ("expense_id") REFERENCES "public"."expenses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence_files" ADD CONSTRAINT "evidence_files_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_payer_id_users_id_fk" FOREIGN KEY ("payer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_expense_id_expenses_id_fk" FOREIGN KEY ("expense_id") REFERENCES "public"."expenses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_paid_by_users_id_fk" FOREIGN KEY ("paid_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_cancelled_by_users_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "evidence_files_expense" ON "evidence_files" USING btree ("expense_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payments_one_active" ON "payments" USING btree ("expense_id") WHERE "payments"."cancelled_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "users_one_lead_per_team" ON "users" USING btree ("team_id") WHERE "users"."role" = 'lead';