CREATE TABLE "recovery_entries" (
	"id" serial PRIMARY KEY NOT NULL,
	"sheet_id" integer NOT NULL,
	"party_id" integer,
	"collected_amount" numeric(14, 2) DEFAULT '0' NOT NULL,
	"promise_date" date,
	"promise_amount" numeric(14, 2),
	"voucher_id" integer,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "recovery_schedules" (
	"id" serial PRIMARY KEY NOT NULL,
	"salesman_id" integer,
	"weekday" integer NOT NULL,
	"area" varchar(160),
	"city" varchar(120),
	"note" text,
	"company_id" integer,
	"branch_id" integer,
	"created_by" integer,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "recsched_weekday_chk" CHECK ("recovery_schedules"."weekday" >= 0 and "recovery_schedules"."weekday" <= 6)
);
--> statement-breakpoint
CREATE TABLE "recovery_sheets" (
	"id" serial PRIMARY KEY NOT NULL,
	"salesman_id" integer,
	"date" date NOT NULL,
	"area" varchar(160),
	"city" varchar(120),
	"target_amount" numeric(14, 2) DEFAULT '0' NOT NULL,
	"collected_amount" numeric(14, 2) DEFAULT '0' NOT NULL,
	"promise_count" integer DEFAULT 0 NOT NULL,
	"entry_count" integer DEFAULT 0 NOT NULL,
	"company_id" integer,
	"branch_id" integer,
	"created_by" integer,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "document_lines" ADD COLUMN "source_line_id" integer;--> statement-breakpoint
ALTER TABLE "recovery_entries" ADD CONSTRAINT "recovery_entries_sheet_id_recovery_sheets_id_fk" FOREIGN KEY ("sheet_id") REFERENCES "public"."recovery_sheets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recovery_entries" ADD CONSTRAINT "recovery_entries_party_id_parties_id_fk" FOREIGN KEY ("party_id") REFERENCES "public"."parties"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recovery_entries" ADD CONSTRAINT "recovery_entries_voucher_id_vouchers_id_fk" FOREIGN KEY ("voucher_id") REFERENCES "public"."vouchers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recovery_schedules" ADD CONSTRAINT "recovery_schedules_salesman_id_salesmen_id_fk" FOREIGN KEY ("salesman_id") REFERENCES "public"."salesmen"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recovery_schedules" ADD CONSTRAINT "recovery_schedules_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recovery_schedules" ADD CONSTRAINT "recovery_schedules_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recovery_schedules" ADD CONSTRAINT "recovery_schedules_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recovery_sheets" ADD CONSTRAINT "recovery_sheets_salesman_id_salesmen_id_fk" FOREIGN KEY ("salesman_id") REFERENCES "public"."salesmen"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recovery_sheets" ADD CONSTRAINT "recovery_sheets_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recovery_sheets" ADD CONSTRAINT "recovery_sheets_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recovery_sheets" ADD CONSTRAINT "recovery_sheets_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "recentry_sheet_idx" ON "recovery_entries" USING btree ("sheet_id");--> statement-breakpoint
CREATE INDEX "recentry_party_idx" ON "recovery_entries" USING btree ("party_id");--> statement-breakpoint
CREATE INDEX "recsched_salesman_idx" ON "recovery_schedules" USING btree ("salesman_id");--> statement-breakpoint
CREATE INDEX "recsched_weekday_idx" ON "recovery_schedules" USING btree ("weekday");--> statement-breakpoint
CREATE INDEX "recsheet_salesman_idx" ON "recovery_sheets" USING btree ("salesman_id");--> statement-breakpoint
CREATE INDEX "recsheet_date_idx" ON "recovery_sheets" USING btree ("date");--> statement-breakpoint
ALTER TABLE "document_lines" ADD CONSTRAINT "document_lines_source_line_id_document_lines_id_fk" FOREIGN KEY ("source_line_id") REFERENCES "public"."document_lines"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "document_lines_srcline_idx" ON "document_lines" USING btree ("source_line_id");