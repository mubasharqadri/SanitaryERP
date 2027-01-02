import { importOpeningStock, assessImportRows, buildImportPlan, inspectImportRows, isFinancialImport, type ImportBatch, type ImportDataRow } from "./bulk-import";
import { financialImportRowError, masterImportRowError, validateImportHeaders } from "./import-templates";
import { isLookupImportEntity, parseLookupImport } from "./lookup-import";
import { validateVoucherLines } from "./financial-validation";

export type ImportStatus = "ready" | "imported" | "duplicate" | "failed" | "blocked" | "example" | "unknown";
export type RowOutcome = { status: ImportStatus; message: string; sourceNo?: string; localNo?: string };
export type ServerResult = {
  externalRef?: string; sourceNo?: string; localNo?: string; rowNos?: number[];
  status: string; message?: string;
};

export function prepareImport(text: string, entity: string) {
  const input = validateImportHeaders(inspectImportRows(text), entity);
  if (input.rows.length > 100_000) throw new Error("More than 100,000 data rows. Split this file into manageable import files.");
  const errors = new Map<number, string>();
  if (isLookupImportEntity(entity)) {
    for (const row of parseLookupImport(input)) if (row.error) errors.set(row.rowNo, row.error);
  } else {
    for (const row of input.rows) {
      const error = isFinancialImport(entity) ? financialImportRowError(input, row, entity) : masterImportRowError(input, row, entity);
      if (error) errors.set(row.rowNo, error);
    }
  }
  // Validate totals before any requests; real accounts are resolved server-side.
  if (entity === "voucher") {
    for (const group of assessImportRows(input, entity, errors).groups) {
      try {
        validateVoucherLines(group.map(row => ({ accountId: 1, debit: input.get(row, "debit"), credit: input.get(row, "credit") })));
      } catch (e) {
        const message = e instanceof Error ? e.message : "Invalid voucher";
        for (const row of group) errors.set(row.rowNo, message);
      }
    }
  }
  const plan = buildImportPlan(input, entity, errors);
  const outcomes: Record<number, RowOutcome> = {};
  const blocked = new Set(plan.blocked);
  const seenNames = new Map<string, number>();
  for (const row of input.rows) {
    const error = plan.failures.get(row.rowNo);
    if (error) outcomes[row.rowNo] = { status: "failed", message: error };
    else if (blocked.has(row.rowNo)) outcomes[row.rowNo] = { status: "blocked", message: "Not posted: another unidentifiable or malformed financial row may be part of this transaction." };
    else {
      const norm = isLookupImportEntity(entity) ? input.get(row, "name").toLowerCase() : "";
      const first = norm ? seenNames.get(norm) : undefined;
      outcomes[row.rowNo] = { status: "ready", message: first !== undefined
        ? "Repeated name: matches source row " + first + ". Existing or repeated names will be skipped without changes."
        : entity === "item" && importOpeningStock(input.get(row,"openingStock")) < 0
          ? "Negative opening stock is allowed. Warehouse and existing-item checks will run on import."
          : "File format and local validation passed. Database checks will run on import." };
      if (norm && first === undefined) seenNames.set(norm, row.rowNo);
    }
  }
  for (const row of input.examples) outcomes[row.rowNo] = { status: "example", message: "Template EXAMPLE row ignored." };
  return { input, plan, outcomes };
}
export type PreparedImport = ReturnType<typeof prepareImport>;

export function sourceRowLabel(row: ImportDataRow) {
  return row.endRow === row.rowNo ? String(row.rowNo) : row.rowNo + "–" + row.endRow;
}
export function sourceRowReference(input: PreparedImport["input"], row: ImportDataRow) {
  return input.get(row, "externalRef") || input.get(row, "code") || input.get(row, "name") || "—";
}

/** Map the server's canonical batch line numbers to the original source lines;
 * never claim success for missing/ambiguous results. Financial group results
 * are expanded to every source row without duplicating transaction counts. */
export function mergeBatchOutcomes(current: Record<number, RowOutcome>, batch: ImportBatch, results: ServerResult[]) {
  const next = { ...current };
  const matched = new Set<number>();
  for (const result of results) {
    const status = result.status;
    if (status !== "imported" && status !== "duplicate" && status !== "failed" && status !== "blocked") continue;
    for (const canonicalRow of result.rowNos ?? []) {
      const original = batch.sourceByRow[canonicalRow];
      if (original === undefined) continue;
      if (matched.has(original)) {
        next[original] = { status: "unknown", message: "Server returned conflicting results. Check the register before retrying." };
        continue;
      }
      matched.add(original);
      next[original] = {
        status,
        message: result.message || (status === "imported" ? "Successfully imported." : status === "duplicate" ? "Existing record preserved; not imported twice." : "Rejected by server validation."),
        sourceNo: result.sourceNo,
        localNo: result.localNo,
      };
    }
  }
  for (const row of batch.originalRows) if (!matched.has(row)) {
    next[row] = { status: "unknown", message: "No per-row result returned. Check existing records before retrying." };
  }
  return next;
}

export function reportSafeCell(value: unknown) {
  const s = String(value ?? "");
  // Prevent spreadsheet formulas after leading whitespace/control characters.
  return /^[\s\uFEFF]*[=+@-]/.test(s) || /^[\t\r\n]/.test(s) ? "'" + s : s;
}
