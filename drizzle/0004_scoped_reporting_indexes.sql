CREATE INDEX "documents_scope_type_date_idx" ON "documents" USING btree ("company_id","branch_id","doc_type","date","id");--> statement-breakpoint
CREATE INDEX "documents_scope_party_date_idx" ON "documents" USING btree ("company_id","branch_id","party_id","date","id");--> statement-breakpoint
CREATE INDEX "parties_company_type_name_idx" ON "parties" USING btree ("company_id","type","name","id");--> statement-breakpoint
CREATE INDEX "stock_scope_item_warehouse_date_idx" ON "stock_ledger" USING btree ("company_id","branch_id","item_id","warehouse_id","date","id");--> statement-breakpoint
CREATE INDEX "vouchers_scope_party_date_idx" ON "vouchers" USING btree ("company_id","branch_id","party_id","date","id");