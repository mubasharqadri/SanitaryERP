ALTER TABLE "documents" DROP CONSTRAINT "documents_grand_chk";--> statement-breakpoint
ALTER TABLE "document_lines" ADD COLUMN "adj_direction" varchar(10) DEFAULT 'in' NOT NULL;--> statement-breakpoint
ALTER TABLE "document_lines" ADD CONSTRAINT "document_lines_adjdir_chk" CHECK ("document_lines"."adj_direction" in ('in','out'));