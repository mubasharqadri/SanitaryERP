CREATE TABLE "payment_promises" (
	"id" serial PRIMARY KEY NOT NULL,
	"party_id" integer,
	"voucher_id" integer,
	"direction" varchar(20) NOT NULL,
	"promised_date" date NOT NULL,
	"amount" numeric(14, 2),
	"note" text,
	"status" varchar(20) DEFAULT 'open' NOT NULL,
	"previous_promise_id" integer,
	"reschedule_reason" text,
	"fulfilled_at" timestamp,
	"company_id" integer,
	"branch_id" integer,
	"created_by" integer,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "promises_dir_chk" CHECK ("payment_promises"."direction" in ('receivable','payable')),
	CONSTRAINT "promises_status_chk" CHECK ("payment_promises"."status" in ('open','fulfilled','rescheduled','cancelled'))
);
--> statement-breakpoint
ALTER TABLE "vouchers" ADD COLUMN "flow" varchar(10);--> statement-breakpoint
ALTER TABLE "vouchers" ADD COLUMN "kind" varchar(30);--> statement-breakpoint
ALTER TABLE "vouchers" ADD COLUMN "payment_mode" varchar(20);--> statement-breakpoint
ALTER TABLE "vouchers" ADD COLUMN "early_discount" numeric(14, 2) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "vouchers" ADD COLUMN "discount" numeric(14, 2) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "vouchers" ADD COLUMN "cheque_no" varchar(60);--> statement-breakpoint
ALTER TABLE "vouchers" ADD COLUMN "cheque_date" date;--> statement-breakpoint
ALTER TABLE "vouchers" ADD COLUMN "cheque_amount" numeric(14, 2);--> statement-breakpoint
ALTER TABLE "vouchers" ADD COLUMN "cheque_status" varchar(20);--> statement-breakpoint
ALTER TABLE "vouchers" ADD COLUMN "cleared_by" integer;--> statement-breakpoint
ALTER TABLE "vouchers" ADD COLUMN "cleared_at" timestamp;--> statement-breakpoint
ALTER TABLE "vouchers" ADD COLUMN "cleared_date" date;--> statement-breakpoint
ALTER TABLE "payment_promises" ADD CONSTRAINT "payment_promises_party_id_parties_id_fk" FOREIGN KEY ("party_id") REFERENCES "public"."parties"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_promises" ADD CONSTRAINT "payment_promises_voucher_id_vouchers_id_fk" FOREIGN KEY ("voucher_id") REFERENCES "public"."vouchers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_promises" ADD CONSTRAINT "payment_promises_previous_promise_id_payment_promises_id_fk" FOREIGN KEY ("previous_promise_id") REFERENCES "public"."payment_promises"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_promises" ADD CONSTRAINT "payment_promises_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_promises" ADD CONSTRAINT "payment_promises_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_promises" ADD CONSTRAINT "payment_promises_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "promises_party_idx" ON "payment_promises" USING btree ("party_id");--> statement-breakpoint
CREATE INDEX "promises_date_idx" ON "payment_promises" USING btree ("promised_date");--> statement-breakpoint
CREATE INDEX "promises_status_idx" ON "payment_promises" USING btree ("status");--> statement-breakpoint
ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_cleared_by_users_id_fk" FOREIGN KEY ("cleared_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_flow_chk" CHECK ("vouchers"."flow" is null or "vouchers"."flow" in ('in','out'));--> statement-breakpoint
ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_chq_chk" CHECK ("vouchers"."cheque_status" is null or "vouchers"."cheque_status" in ('pending','cleared','bounced'));--> statement-breakpoint
ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_early_chk" CHECK ("vouchers"."early_discount" >= 0);--> statement-breakpoint
ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_disc_chk" CHECK ("vouchers"."discount" >= 0);--> statement-breakpoint
-- Backfill direction for legacy receipt/payment vouchers so party outstanding
-- uses one consistent rule (new flows set flow explicitly).
UPDATE "vouchers" SET "flow" = 'in' WHERE "flow" IS NULL AND "voucher_type" IN ('CRV','BRV');--> statement-breakpoint
UPDATE "vouchers" SET "flow" = 'out' WHERE "flow" IS NULL AND "voucher_type" IN ('CPV','BPV');--> statement-breakpoint
-- System accounts for cheque clearing + discount received (idempotent).
INSERT INTO "accounts" ("code","name","type","is_system","company_id","branch_id")
SELECT '1110','Cheques in Hand (Pending Clearance)','Asset',true,"company_id","branch_id" FROM "accounts" WHERE "code"='4100'
ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "accounts" ("code","name","type","is_system","company_id","branch_id")
SELECT '1115','Cheques Issued - Pending Presentation','Liability',true,"company_id","branch_id" FROM "accounts" WHERE "code"='4100'
ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "accounts" ("code","name","type","is_system","company_id","branch_id")
SELECT '4300','Discount Received','Income',true,"company_id","branch_id" FROM "accounts" WHERE "code"='4100'
ON CONFLICT ("code") DO NOTHING;
