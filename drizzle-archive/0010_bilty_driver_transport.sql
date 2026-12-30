ALTER TABLE "documents" ADD COLUMN "bilty_no" varchar(60);--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "bilty_date" date;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "driver_name" varchar(120);--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "driver_phone" varchar(40);--> statement-breakpoint
ALTER TABLE "parties" ADD COLUMN "contact_person" varchar(120);