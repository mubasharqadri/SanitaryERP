CREATE TABLE "tenant_lifecycle" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"tenant_slug" varchar(63) NOT NULL,
	"mode" varchar(12) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"activated_at" timestamp with time zone,
	"activated_by" integer,
	"activation_summary" jsonb,
	CONSTRAINT "tenant_lifecycle_singleton_chk" CHECK ("tenant_lifecycle"."id"=1),
	CONSTRAINT "tenant_lifecycle_mode_chk" CHECK ("tenant_lifecycle"."mode" in ('demo','live'))
);
--> statement-breakpoint
ALTER TABLE "tenant_lifecycle" ADD CONSTRAINT "tenant_lifecycle_activated_by_users_id_fk" FOREIGN KEY ("activated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;