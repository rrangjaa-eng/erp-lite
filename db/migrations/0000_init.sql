CREATE TYPE "public"."admin_event_kind" AS ENUM('user', 'team', 'role', 'grant', 'route', 'category', 'tax', 'company', 'setup', 'recover', 'request', 'request_decision');--> statement-breakpoint
CREATE TYPE "public"."assignee_kind" AS ENUM('team_lead', 'role', 'person');--> statement-breakpoint
CREATE TYPE "public"."capability" AS ENUM('expense.create', 'expense.view_all', 'expense.view_account', 'expense.manage', 'expense.backup_approve', 'pay', 'settings.people', 'settings.roles', 'settings.routes', 'settings.tax');--> statement-breakpoint
CREATE TYPE "public"."document_type" AS ENUM('expense');--> statement-breakpoint
CREATE TYPE "public"."approval_event_kind" AS ENUM('approved', 'rejected', 'cancelled', 'sent_back', 'reassign');--> statement-breakpoint
CREATE TYPE "public"."admin_request_status" AS ENUM('pending', 'approved', 'rejected', 'expired');--> statement-breakpoint
CREATE TYPE "public"."source_kind" AS ENUM('team_lead', 'role', 'person', 'backup', 'pay_fallback', 'self');--> statement-breakpoint
CREATE TYPE "public"."expense_status" AS ENUM('draft', 'submitted', 'approved', 'rejected', 'paid');--> statement-breakpoint
CREATE TYPE "public"."tax_rule" AS ENUM('none', 'vat_added', 'withholding', 'company_borne');--> statement-breakpoint
CREATE TYPE "public"."vat_deductibility" AS ENUM('deductible', 'non_deductible', 'undetermined');--> statement-breakpoint
CREATE TABLE "admin_change_requests" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "admin_change_requests_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"requested_by" integer NOT NULL,
	"change" jsonb NOT NULL,
	"base_versions" jsonb NOT NULL,
	"status" "admin_request_status" NOT NULL,
	"decided_by" integer,
	"decided_at" timestamp with time zone,
	"reason" text,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "admin_events" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "admin_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"at" timestamp with time zone NOT NULL,
	"actor_id" integer,
	"kind" "admin_event_kind" NOT NULL,
	"target" text NOT NULL,
	"before" jsonb,
	"after" jsonb,
	"impact" jsonb,
	"alone" boolean DEFAULT false NOT NULL,
	"reason" text
);
--> statement-breakpoint
CREATE TABLE "approval_events" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "approval_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"step_id" integer NOT NULL,
	"kind" "approval_event_kind" NOT NULL,
	"actor_id" integer NOT NULL,
	"from_actor_id" integer,
	"to_actor_id" integer,
	"comment" text,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "approval_events_reassign_pair" CHECK (num_nonnulls("approval_events"."from_actor_id", "approval_events"."to_actor_id") = case when "approval_events"."kind" = 'reassign' then 2 else 0 end),
	CONSTRAINT "approval_events_reason" CHECK ("approval_events"."kind" not in ('rejected', 'sent_back') or coalesce("approval_events"."comment" ~ '[^[:space:]]', false))
);
--> statement-breakpoint
CREATE TABLE "approval_routes" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "approval_routes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"document_type" "document_type" NOT NULL,
	"name" text NOT NULL,
	"priority" integer,
	"min_supply_krw" bigint,
	"max_supply_krw" bigint,
	"version" integer DEFAULT 1 NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "approval_routes_default_unconditional" CHECK ("approval_routes"."priority" is not null or num_nonnulls("approval_routes"."min_supply_krw", "approval_routes"."max_supply_krw") = 0),
	CONSTRAINT "approval_routes_supply_range" CHECK (coalesce("approval_routes"."min_supply_krw", 0) >= 0
        and coalesce("approval_routes"."max_supply_krw", 1000000000000000) <= 1000000000000000
        and coalesce("approval_routes"."min_supply_krw", 0) < coalesce("approval_routes"."max_supply_krw", 1000000000000000))
);
--> statement-breakpoint
CREATE TABLE "approval_steps" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "approval_steps_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"expense_id" integer NOT NULL,
	"round" integer NOT NULL,
	"seq" integer NOT NULL,
	"is_pay" boolean NOT NULL,
	"source_kind" "source_kind" NOT NULL,
	"source_team_id" integer,
	"source_role_id" integer,
	"source_user_id" integer,
	"actor_id" integer NOT NULL,
	"approved_by" integer,
	"has_approved" boolean DEFAULT false NOT NULL,
	CONSTRAINT "approval_steps_order" UNIQUE("expense_id","round","seq")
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
	"in_next_round" boolean DEFAULT true NOT NULL,
	"is_account_doc" boolean DEFAULT false NOT NULL,
	CONSTRAINT "evidence_files_storage_key_unique" UNIQUE("storage_key"),
	CONSTRAINT "evidence_files_size_range" CHECK ("evidence_files"."size_bytes" between 1 and 10485760)
);
--> statement-breakpoint
CREATE TABLE "expense_categories" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "expense_categories_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "expense_categories_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "expense_round_files" (
	"expense_id" integer NOT NULL,
	"round" integer NOT NULL,
	"file_id" integer NOT NULL,
	CONSTRAINT "expense_round_files_expense_id_round_file_id_pk" PRIMARY KEY("expense_id","round","file_id")
);
--> statement-breakpoint
CREATE TABLE "expense_rounds" (
	"expense_id" integer NOT NULL,
	"round" integer NOT NULL,
	"submitted_at" timestamp with time zone NOT NULL,
	"title" text NOT NULL,
	"payee_name" text NOT NULL,
	"payee_bank" text NOT NULL,
	"payee_account_no" text NOT NULL,
	"payee_account_holder" text NOT NULL,
	"supply_krw" bigint NOT NULL,
	"tax_kind_id" integer NOT NULL,
	"category_id" integer NOT NULL,
	"recipient_count" integer NOT NULL,
	"evidence_date" date NOT NULL,
	"vat_deductibility" "vat_deductibility" DEFAULT 'undetermined' NOT NULL,
	"category_name" text NOT NULL,
	"team_id" integer NOT NULL,
	"team_name" text NOT NULL,
	"self_handling" boolean NOT NULL,
	"vat" bigint NOT NULL,
	"withholding" bigint NOT NULL,
	"company_borne" bigint NOT NULL,
	"payable" bigint NOT NULL,
	"tax_inputs" jsonb NOT NULL,
	"formula" text NOT NULL,
	"route_snapshot" jsonb NOT NULL,
	CONSTRAINT "expense_rounds_expense_id_round_pk" PRIMARY KEY("expense_id","round"),
	CONSTRAINT "expense_rounds_supply_krw_range" CHECK ("expense_rounds"."supply_krw" between 0 and 1000000000000000),
	CONSTRAINT "expense_rounds_vat_range" CHECK ("expense_rounds"."vat" between 0 and 1000000000000000),
	CONSTRAINT "expense_rounds_withholding_range" CHECK ("expense_rounds"."withholding" between 0 and 1000000000000000),
	CONSTRAINT "expense_rounds_company_borne_range" CHECK ("expense_rounds"."company_borne" between 0 and 1000000000000000),
	CONSTRAINT "expense_rounds_payable_range" CHECK ("expense_rounds"."payable" between 0 and 1000000000000000),
	CONSTRAINT "expense_rounds_payee_account_no_digits" CHECK ("expense_rounds"."payee_account_no" ~ '^[0-9]{6,20}$')
);
--> statement-breakpoint
CREATE TABLE "expenses" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "expenses_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"doc_no" text,
	"author_id" integer NOT NULL,
	"title" text NOT NULL,
	"payee_name" text NOT NULL,
	"payee_bank" text NOT NULL,
	"payee_account_no" text NOT NULL,
	"payee_account_holder" text NOT NULL,
	"supply_krw" bigint NOT NULL,
	"tax_kind_id" integer NOT NULL,
	"category_id" integer NOT NULL,
	"recipient_count" integer NOT NULL,
	"evidence_date" date NOT NULL,
	"vat_deductibility" "vat_deductibility" DEFAULT 'undetermined' NOT NULL,
	"status" "expense_status" NOT NULL,
	"current_seq" integer,
	"version" integer DEFAULT 1 NOT NULL,
	"round" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "expenses_doc_no_unique" UNIQUE("doc_no"),
	CONSTRAINT "expenses_supply_krw_range" CHECK ("expenses"."supply_krw" between 0 and 1000000000000000),
	CONSTRAINT "expenses_payee_account_no_digits" CHECK ("expenses"."payee_account_no" ~ '^[0-9]{6,20}$'),
	CONSTRAINT "expenses_doc_no_with_round" CHECK (("expenses"."round" > 0) = ("expenses"."doc_no" is not null)),
	CONSTRAINT "expenses_round_kept" CHECK ("expenses"."status" = 'draft' or "expenses"."round" > 0),
	CONSTRAINT "expenses_recipient_count_positive" CHECK ("expenses"."recipient_count" >= 1),
	CONSTRAINT "expenses_seq_in_flight" CHECK (("expenses"."status" in ('submitted', 'approved')) = ("expenses"."current_seq" is not null))
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "payments_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"expense_id" integer NOT NULL,
	"round" integer NOT NULL,
	"vat" bigint NOT NULL,
	"withholding" bigint NOT NULL,
	"company_borne" bigint NOT NULL,
	"payable" bigint NOT NULL,
	"tax_inputs" jsonb NOT NULL,
	"formula" text NOT NULL,
	"pay_date" date NOT NULL,
	"paid_at" timestamp with time zone NOT NULL,
	"paid_by" integer NOT NULL,
	"cancelled_at" timestamp with time zone,
	"cancelled_by" integer,
	"cancel_reason" text,
	CONSTRAINT "payments_vat_range" CHECK ("payments"."vat" between 0 and 1000000000000000),
	CONSTRAINT "payments_withholding_range" CHECK ("payments"."withholding" between 0 and 1000000000000000),
	CONSTRAINT "payments_company_borne_range" CHECK ("payments"."company_borne" between 0 and 1000000000000000),
	CONSTRAINT "payments_payable_range" CHECK ("payments"."payable" between 0 and 1000000000000000),
	CONSTRAINT "payments_cancel_all_or_none" CHECK (num_nulls("payments"."cancelled_at", "payments"."cancelled_by", "payments"."cancel_reason") in (0, 3)),
	CONSTRAINT "payments_cancel_reason" CHECK ("payments"."cancelled_at" is null or coalesce("payments"."cancel_reason" ~ '[^[:space:]]', false))
);
--> statement-breakpoint
CREATE TABLE "role_capabilities" (
	"role_id" integer NOT NULL,
	"capability" "capability" NOT NULL,
	CONSTRAINT "role_capabilities_role_id_capability_pk" PRIMARY KEY("role_id","capability")
);
--> statement-breakpoint
CREATE TABLE "roles" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "roles_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "roles_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "route_categories" (
	"route_id" integer NOT NULL,
	"category_id" integer NOT NULL,
	CONSTRAINT "route_categories_route_id_category_id_pk" PRIMARY KEY("route_id","category_id")
);
--> statement-breakpoint
CREATE TABLE "route_steps" (
	"route_id" integer NOT NULL,
	"seq" integer NOT NULL,
	"is_pay" boolean NOT NULL,
	"assignee_kind" "assignee_kind" NOT NULL,
	"role_id" integer,
	"user_id" integer,
	CONSTRAINT "route_steps_route_id_seq_pk" PRIMARY KEY("route_id","seq"),
	CONSTRAINT "route_steps_assignee_pair" CHECK (("route_steps"."assignee_kind" = 'role') = ("route_steps"."role_id" is not null)
        and ("route_steps"."assignee_kind" = 'person') = ("route_steps"."user_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "route_tax_kinds" (
	"route_id" integer NOT NULL,
	"tax_kind_id" integer NOT NULL,
	CONSTRAINT "route_tax_kinds_route_id_tax_kind_id_pk" PRIMARY KEY("route_id","tax_kind_id")
);
--> statement-breakpoint
CREATE TABLE "route_teams" (
	"route_id" integer NOT NULL,
	"team_id" integer NOT NULL,
	CONSTRAINT "route_teams_route_id_team_id_pk" PRIMARY KEY("route_id","team_id")
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tax_kind_versions" (
	"kind_id" integer NOT NULL,
	"valid_from" date NOT NULL,
	"params" jsonb NOT NULL,
	CONSTRAINT "tax_kind_versions_kind_id_valid_from_pk" PRIMARY KEY("kind_id","valid_from")
);
--> statement-breakpoint
CREATE TABLE "tax_kinds" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "tax_kinds_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"method" "tax_rule" NOT NULL,
	"archived_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "tax_kinds_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "teams" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "teams_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"lead_user_id" integer,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "teams_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "user_roles" (
	"user_id" integer NOT NULL,
	"role_id" integer NOT NULL,
	CONSTRAINT "user_roles_user_id_role_id_pk" PRIMARY KEY("user_id","role_id")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "users_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"team_id" integer NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "admin_change_requests" ADD CONSTRAINT "admin_change_requests_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_change_requests" ADD CONSTRAINT "admin_change_requests_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_events" ADD CONSTRAINT "admin_events_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_events" ADD CONSTRAINT "approval_events_step_id_approval_steps_id_fk" FOREIGN KEY ("step_id") REFERENCES "public"."approval_steps"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_events" ADD CONSTRAINT "approval_events_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_events" ADD CONSTRAINT "approval_events_from_actor_id_users_id_fk" FOREIGN KEY ("from_actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_events" ADD CONSTRAINT "approval_events_to_actor_id_users_id_fk" FOREIGN KEY ("to_actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_steps" ADD CONSTRAINT "approval_steps_source_team_id_teams_id_fk" FOREIGN KEY ("source_team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_steps" ADD CONSTRAINT "approval_steps_source_role_id_roles_id_fk" FOREIGN KEY ("source_role_id") REFERENCES "public"."roles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_steps" ADD CONSTRAINT "approval_steps_source_user_id_users_id_fk" FOREIGN KEY ("source_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_steps" ADD CONSTRAINT "approval_steps_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_steps" ADD CONSTRAINT "approval_steps_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_steps" ADD CONSTRAINT "approval_steps_round" FOREIGN KEY ("expense_id","round") REFERENCES "public"."expense_rounds"("expense_id","round") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence_files" ADD CONSTRAINT "evidence_files_expense_id_expenses_id_fk" FOREIGN KEY ("expense_id") REFERENCES "public"."expenses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence_files" ADD CONSTRAINT "evidence_files_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_round_files" ADD CONSTRAINT "expense_round_files_file_id_evidence_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."evidence_files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_round_files" ADD CONSTRAINT "expense_round_files_round" FOREIGN KEY ("expense_id","round") REFERENCES "public"."expense_rounds"("expense_id","round") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_rounds" ADD CONSTRAINT "expense_rounds_expense_id_expenses_id_fk" FOREIGN KEY ("expense_id") REFERENCES "public"."expenses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_rounds" ADD CONSTRAINT "expense_rounds_tax_kind_id_tax_kinds_id_fk" FOREIGN KEY ("tax_kind_id") REFERENCES "public"."tax_kinds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_rounds" ADD CONSTRAINT "expense_rounds_category_id_expense_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."expense_categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_rounds" ADD CONSTRAINT "expense_rounds_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_tax_kind_id_tax_kinds_id_fk" FOREIGN KEY ("tax_kind_id") REFERENCES "public"."tax_kinds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_category_id_expense_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."expense_categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_paid_by_users_id_fk" FOREIGN KEY ("paid_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_cancelled_by_users_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_round" FOREIGN KEY ("expense_id","round") REFERENCES "public"."expense_rounds"("expense_id","round") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_capabilities" ADD CONSTRAINT "role_capabilities_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "route_categories" ADD CONSTRAINT "route_categories_route_id_approval_routes_id_fk" FOREIGN KEY ("route_id") REFERENCES "public"."approval_routes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "route_categories" ADD CONSTRAINT "route_categories_category_id_expense_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."expense_categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "route_steps" ADD CONSTRAINT "route_steps_route_id_approval_routes_id_fk" FOREIGN KEY ("route_id") REFERENCES "public"."approval_routes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "route_steps" ADD CONSTRAINT "route_steps_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "route_steps" ADD CONSTRAINT "route_steps_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "route_tax_kinds" ADD CONSTRAINT "route_tax_kinds_route_id_approval_routes_id_fk" FOREIGN KEY ("route_id") REFERENCES "public"."approval_routes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "route_tax_kinds" ADD CONSTRAINT "route_tax_kinds_tax_kind_id_tax_kinds_id_fk" FOREIGN KEY ("tax_kind_id") REFERENCES "public"."tax_kinds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "route_teams" ADD CONSTRAINT "route_teams_route_id_approval_routes_id_fk" FOREIGN KEY ("route_id") REFERENCES "public"."approval_routes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "route_teams" ADD CONSTRAINT "route_teams_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_kind_versions" ADD CONSTRAINT "tax_kind_versions_kind_id_tax_kinds_id_fk" FOREIGN KEY ("kind_id") REFERENCES "public"."tax_kinds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teams" ADD CONSTRAINT "teams_lead_user_id_users_id_fk" FOREIGN KEY ("lead_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "approval_routes_priority" ON "approval_routes" USING btree ("document_type","priority") WHERE "approval_routes"."archived_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "approval_routes_one_default" ON "approval_routes" USING btree ("document_type") WHERE "approval_routes"."priority" is null and "approval_routes"."archived_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "approval_steps_one_pay" ON "approval_steps" USING btree ("expense_id","round") WHERE "approval_steps"."is_pay";--> statement-breakpoint
CREATE INDEX "evidence_files_expense" ON "evidence_files" USING btree ("expense_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payments_one_active" ON "payments" USING btree ("expense_id") WHERE "payments"."cancelled_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "route_steps_one_pay" ON "route_steps" USING btree ("route_id") WHERE "route_steps"."is_pay";