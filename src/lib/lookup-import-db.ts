import type { DbExecutor } from "@/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { LOOKUPS } from "@/lib/lookups";
import type { LookupImportEntity, LookupImportRow } from "./lookup-import";

export type LookupResult = { externalRef: string; sourceNo: string; localNo?: string; status: "imported" | "duplicate" | "failed"; message?: string };

/** Run inside a transaction. One lock per company and lookup type serializes overlapping bulk uploads.
 * Existing records (including inactive ones) are never overwritten. The database's unique constraint
 * is the final guard for an exact name also created by normal item/master entry.
 */
export async function insertLookupImport(tx: DbExecutor, key: LookupImportEntity, companyId: number, rows: LookupImportRow[]) {
  const def = LOOKUPS[key];
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"erp-lookup-import:" + companyId + ":" + key}))`);
  const normalized = (s: string) => s.trim().toLowerCase();
  const names = [...new Set(rows.flatMap(r => r.record ? [normalized(r.record.name)] : []))];
  const existing = names.length ? await tx.select({ id: def.table.id, name: def.table.name }).from(def.table)
    .where(and(eq(def.table.companyId, companyId), inArray(sql<string>`lower(btrim(${def.table.name}))`, names))) : [];
  const known = new Map(existing.map(r => [normalized(r.name), r.id]));
  const results: LookupResult[] = [];
  const errors: string[] = [];
  const pending = new Map<string, { row: LookupImportRow; record: NonNullable<LookupImportRow["record"]> }>();
  const repeated: Array<{ norm: string; result: LookupResult }> = [];
  for (const row of rows) {
    if (!row.record) {
      errors.push("Row " + row.rowNo + ": " + row.error);
      results.push({ externalRef: row.name, sourceNo: String(row.rowNo), status: "failed", message: row.error });
    } else {
      const norm = normalized(row.record.name);
      const id = known.get(norm);
      if (id !== undefined) {
        results.push({ externalRef: row.name, sourceNo: String(row.rowNo), localNo: String(id), status: "duplicate", message: "Existing master preserved" });
      } else if (pending.has(norm)) {
        const result: LookupResult = { externalRef: row.name, sourceNo: String(row.rowNo), status: "duplicate", message: "Repeated name in this batch; first valid record preserved" };
        repeated.push({ norm, result });
        results.push(result);
      } else {
        pending.set(norm, { row, record: row.record });
      }
    }
  }
  const batch = [...pending.values()];
  const inserted = batch.length ? await tx.insert(def.table)
    .values(batch.map(({ record }) => ({ ...record, companyId, branchId: null })))
    .onConflictDoNothing({ target: [def.table.companyId, def.table.name] })
    .returning({ id: def.table.id, name: def.table.name }) : [];
  const insertedByName = new Map(inserted.map(r => [normalized(r.name), r.id]));
  for (const { row, record } of batch) {
    const id = insertedByName.get(normalized(record.name));
    results.push({ externalRef: row.name, sourceNo: String(row.rowNo), localNo: id === undefined ? undefined : String(id),
      status: id === undefined ? "duplicate" : "imported", message: id === undefined ? "Existing master preserved" : undefined });
  }
  for (const duplicate of repeated) {
    const id = insertedByName.get(duplicate.norm) ?? known.get(duplicate.norm);
    if (id !== undefined) duplicate.result.localNo = String(id);
  }
  results.sort((a, b) => Number(a.sourceNo) - Number(b.sourceNo));
  return { imported: results.filter(r => r.status === "imported").length, duplicate: results.filter(r => r.status === "duplicate").length, failed: errors.length, errors, results };
}
