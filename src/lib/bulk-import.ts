/** Shared CSV parser/serializer for browser batching and server validation. */
export const MAX_IMPORT_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_IMPORT_ROWS = 2500;
export const MAX_IMPORT_GROUPS = 25;
export const FINANCIAL_IMPORT_ENTITIES = ["voucher","receipt","payment","sinv","sret","pinv","pret","so","po","quot","adj"] as const;
export const isFinancialImport = (entity:string) => (FINANCIAL_IMPORT_ENTITIES as readonly string[]).includes(entity);
export type ImportDelimiter = "," | "\t" | ";";
export type ImportDataRow = { cells: string[]; rowNo: number; endRow: number; error?: string };
export type ImportInspection = {
  headers: string[];
  rows: ImportDataRow[];
  examples: ImportDataRow[];
  delimiter: ImportDelimiter;
  get: (row: { cells: string[] }, column: string) => string;
};
export const importDelimiterLabel = (delimiter: ImportDelimiter) => delimiter === "\t" ? "Tab (TSV)" : delimiter === ";" ? "Semicolon" : "Comma (CSV)";

/** Excel's "Unicode Text" export is UTF-16; CSV is normally UTF-8. Reject
 * undecodable text rather than silently replacing or losing Urdu characters. */
export async function decodeImportFile(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const encoding = bytes[0] === 255 && bytes[1] === 254 ? "utf-16le"
    : bytes[0] === 254 && bytes[1] === 255 ? "utf-16be" : "utf-8";
  let text: string;
  try { text = new TextDecoder(encoding, { fatal: true }).decode(bytes); }
  catch { throw new Error("File encoding is not valid UTF-8 or UTF-16. In Excel, save as CSV UTF-8 or Unicode Text (tab-separated)."); }
  if (text.includes("\u0000")) throw new Error("This file is not readable CSV/TSV text. Save the Excel Data sheet as CSV UTF-8 or Unicode Text.");
  return text;
}

function identifyDelimiter(input: string): { text: string; delimiter: ImportDelimiter; firstLine: number } {
  let text = input.replace(/^\uFEFF/, "");
  // Excel sometimes emits a single sep= directive before the actual headings.
  const directive = text.match(/^sep=([,;\t])(?:\r\n|\n|\r)/i);
  if (directive) return { text: text.slice(directive[0].length), delimiter: directive[1] as ImportDelimiter, firstLine: 2 };
  const header = text.split(/\r\n|\n|\r/).find(line => line.trim()) ?? "";
  const counts: Record<ImportDelimiter, number> = { ",": 0, "\t": 0, ";": 0 };
  let quoted = false;
  for (let i = 0; i < header.length; i++) {
    const c = header[i];
    if (c === '"' && quoted && header[i + 1] === '"') { i++; continue; }
    if (c === '"') { quoted = !quoted; continue; }
    if (!quoted && (c === "," || c === "\t" || c === ";")) counts[c]++;
  }
  const ranked = ([",", "\t", ";"] as ImportDelimiter[]).sort((a, b) => counts[b] - counts[a]);
  if (counts[ranked[0]] && counts[ranked[0]] === counts[ranked[1]]) {
    throw new Error("Ambiguous delimiter in the header. Use a comma, tab or semicolon consistently throughout the file.");
  }
  return { text, delimiter: ranked[0], firstLine: 1 };
}

/** Preserve the physical spreadsheet line numbers, escaped quotes, delimiters
 * within quotes, and multiline fields. Isolate recoverable malformed records.
 * An unclosed quoted field at EOF spans its remaining physical lines, so the
 * parser never guesses where subsequent source records begin. */
function parseDelimited(input: string) {
  const { text, delimiter, firstLine } = identifyDelimiter(input);
  const rows: ImportDataRow[] = [];
  let cells: string[] = [], field = "", quoted = false, closed = false;
  let line = firstLine, start = firstLine, error: string | undefined;
  const fail = (message: string) => { error ??= `Line ${line}, column ${cells.length + 1}: ${message}`; };
  const fieldDone = () => { cells.push(field); field = ""; closed = false; };
  const rowDone = () => {
    fieldDone();
    if (cells.some(v => v.trim()) || error) rows.push({ cells, rowNo: start, endRow: line, ...(error ? { error } : {}) });
    cells = []; error = undefined; quoted = false;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\r" || c === "\n") {
      const newline = c === "\r" && text[i + 1] === "\n" ? (i++, "\r\n") : c;
      if (quoted) field += newline;
      else rowDone();
      line++;
      if (!quoted) start = line;
      continue;
    }
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') { quoted = false; closed = true; }
      else field += c;
      continue;
    }
    if (c === delimiter) { fieldDone(); continue; }
    if (closed) {
      fail("Unexpected character after quoted field. Separate fields with " + importDelimiterLabel(delimiter) + ".");
      closed = false; field += c; continue;
    }
    if (c === '"') {
      if (field) { fail('Quote must begin a field. For a literal inch mark, enclose the entire value in quotes and double its internal quotes (e.g. "26""x14""").'); field += c; }
      else quoted = true;
      continue;
    }
    field += c;
  }
  if (quoted) fail("Unclosed quoted field; check the closing double quote. The remaining source lines are ambiguous.");
  if (field || closed || cells.length || error) rowDone();
  return { rows, delimiter };
}

export function parseImportCsv(input: string): string[][] {
  const parsed = parseDelimited(input);
  const bad = parsed.rows.find(row => row.error);
  if (bad) throw new Error(bad.error);
  return parsed.rows.map(r => r.cells);
}
export const csvCell = (value: unknown) => {
  const s = String(value ?? "");
  return /[",\n\r\t;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
export const csvRows = (rows: readonly (readonly unknown[])[]) => rows.map(r => r.map(csvCell).join(",")).join("\n");

/** Diagnostic view for the UI and API, retaining every actual source row. */
export function inspectImportRows(text: string): ImportInspection {
  const parsed = parseDelimited(text);
  const header = parsed.rows[0];
  if (!header || parsed.rows.length < 2) throw new Error("File has no data rows. Fill the downloaded template and try again.");
  if (header.error) throw new Error("Invalid header: " + header.error);
  const headers = header.cells.map(h => h.trim());
  if (headers.some(h => !h) || new Set(headers.map(h => h.toLowerCase())).size !== headers.length)
    throw new Error("CSV headers must be non-empty and unique. Download the correct template.");
  const index = new Map(headers.map((h, i) => [h, i]));
  const get = (r: {cells: string[]}, column: string) => (r.cells[index.get(column) ?? -1] ?? "").trim();
  const rows: ImportDataRow[] = [], examples: ImportDataRow[] = [];
  for (const r of parsed.rows.slice(1)) {
    if (!r.error && r.cells.length === headers.length && get(r, "exampleRow").toUpperCase() === "EXAMPLE") { examples.push(r); continue; }
    if (r.cells.length !== headers.length && !r.error) r.error = `Row ${r.rowNo}: has ${r.cells.length} columns; expected ${headers.length}. Check the separators or missing fields.`;
    rows.push(r);
  }
  if (!rows.length) throw new Error("No actual data rows. Leave EXAMPLE sample rows marked.");
  return { headers, rows, examples, get, delimiter: parsed.delimiter };
}

/** Compatibility strict accessor for callers which require an entirely valid file. */
export function importRows(text: string) {
  const input = inspectImportRows(text);
  const failed = input.rows.find(r => r.error);
  if (failed) throw new Error(failed.error);
  return input;
}

export function financialGroups(input: ImportInspection, entity: string) {
  if (!input.headers.includes("externalRef")) throw new Error("externalRef is mandatory for financial imports. Use one stable unique reference per source transaction.");
  const groups = new Map<string, typeof input.rows>();
  for (const r of input.rows) {
    if (r.error) throw new Error(r.error);
    const key = input.get(r, "externalRef").toUpperCase();
    if (!key || key.length > 120) throw new Error("Row " + r.rowNo + ": externalRef is required (maximum 120 characters)");
    const list = groups.get(key) ?? []; list.push(r); groups.set(key, list);
  }
  if ((entity === "receipt" || entity === "payment") && [...groups.values()].some(g => g.length !== 1)) throw new Error("Receipts/payments require exactly one row per unique externalRef");
  return groups;
}

/** A malformed or unidentified financial row could belong to ANY group.
 * Reject it and block the rest of the file rather than post partial invoices.
 * A known reference with two receipt/payment rows is safely isolated as one
 * rejected group. Masters can reject individual rows without ambiguity. */
export function assessImportRows(input: ImportInspection, entity: string, additionalErrors: ReadonlyMap<number, string> = new Map()) {
  const failures = new Map<number, string>(additionalErrors);
  for (const r of input.rows) if (r.error) failures.set(r.rowNo, r.error);
  const isFinancial = isFinancialImport(entity);
  let unsafeFinancial = input.rows.some(r => !!r.error);
  const grouped = new Map<string, ImportDataRow[]>();
  if (isFinancial) {
    for (const r of input.rows) {
      const ref = input.get(r, "externalRef").toUpperCase();
      if (!ref || ref.length > 120) { unsafeFinancial = true; failures.set(r.rowNo, r.error || "externalRef is required and must contain 1–120 characters."); }
      else { const list = grouped.get(ref) ?? []; list.push(r); grouped.set(ref, list); }
    }
    if (unsafeFinancial) {
      const blocked = input.rows.filter(r => !failures.has(r.rowNo)).map(r => r.rowNo);
      return { groups: [] as ImportDataRow[][], failures, blocked, financialBlocked: true };
    }
    for (const rows of grouped.values()) {
      const invalid = rows.find(r => failures.has(r.rowNo));
      if (invalid) for (const r of rows) if (!failures.has(r.rowNo)) failures.set(r.rowNo, "Transaction contains an invalid source row " + invalid.rowNo + "; the entire reference was rejected.");
      if ((entity === "receipt" || entity === "payment") && rows.length !== 1)
        for (const r of rows) failures.set(r.rowNo, "Receipts/payments require exactly one row per unique externalRef. All rows of this reference were rejected.");
    }
  }
  const groups = isFinancial ? [...grouped.values()].filter(rows => !rows.some(r => failures.has(r.rowNo))) : input.rows.filter(r => !failures.has(r.rowNo)).map(r => [r]);
  return { groups, failures, blocked: [] as number[], financialBlocked: false };
}

export type ImportBatch = { csv: string; sourceByRow: Record<number, number>; originalRows: number[] };
export type ImportPlan = ReturnType<typeof assessImportRows> & { batches: ImportBatch[] };
/** Build bounded canonical CSV chunks, preserving the original physical source
 * rows across blank/EXAMPLE lines, multi-line values and transaction grouping. */
export function buildImportPlan(input: ImportInspection, entity: string, additionalErrors: ReadonlyMap<number, string> = new Map()): ImportPlan {
  const assessment = assessImportRows(input, entity, additionalErrors);
  const batches: ImportBatch[] = [];
  const encoder = new TextEncoder();
  const header = csvRows([input.headers]);
  const headerBytes = encoder.encode(header).length;
  if (headerBytes > MAX_IMPORT_FILE_BYTES) throw new Error("Header exceeds the maximum chunk size.");
  let records: string[] = [], sourceRows: ImportDataRow[] = [], bytes = headerBytes, groupCount = 0;
  const flush = () => {
    if (sourceRows.length) {
      const csv = [header, ...records].join("\n");
      const canonical = inspectImportRows(csv).rows;
      if (canonical.length !== sourceRows.length || canonical.some(row => row.error)) throw new Error("Could not safely reconstruct the validated CSV batch.");
      const sourceByRow: Record<number, number> = {};
      canonical.forEach((r, i) => { sourceByRow[r.rowNo] = sourceRows[i].rowNo; });
      batches.push({ csv, sourceByRow, originalRows: sourceRows.map(r => r.rowNo) });
    }
    records = []; sourceRows = []; bytes = headerBytes; groupCount = 0;
  };
  const maxGroups = isFinancialImport(entity) ? MAX_IMPORT_GROUPS : 100;
  for (const group of assessment.groups) {
    const lines = group.map(r => csvRows([r.cells]));
    const groupBytes = lines.reduce((n, l) => n + 1 + encoder.encode(l).length, 0);
    if (group.length > MAX_IMPORT_ROWS || headerBytes + groupBytes > MAX_IMPORT_FILE_BYTES) {
      for (const r of group) assessment.failures.set(r.rowNo, "Record or transaction exceeds the 2 MiB / 2,500-row limit. Split the source record safely or reduce oversized fields.");
      continue;
    }
    if (groupCount >= maxGroups || sourceRows.length + group.length > MAX_IMPORT_ROWS || bytes + groupBytes > MAX_IMPORT_FILE_BYTES) flush();
    records.push(...lines); sourceRows.push(...group); bytes += groupBytes; groupCount++;
  }
  flush();
  return { ...assessment, batches };
}
export function validateImportDate(value:string,label="Date"):string {
  if(!/^\d{4}-\d{2}-\d{2}$/.test(value)||!Number.isFinite(Date.parse(value+"T00:00:00Z"))||new Date(value+"T00:00:00Z").toISOString().slice(0,10)!==value)throw new Error(label+" must be a valid YYYY-MM-DD date");
  return value;
}
export function importDecimal(value:string,label:string,options:{optional?:boolean;positive?:boolean;max?:number;scale?:number;allowNegative?:boolean}={}):number {
  if(!value&&options.optional)return 0;
  const scale=options.scale??2;
  const signed=options.allowNegative===true&&!options.positive;
  if(!new RegExp("^"+(signed?"-?":"")+"\\d+(?:\\.\\d{1,"+scale+"})?$").test(value))throw new Error(label+" must be a "+(signed?"signed":"nonnegative")+" decimal (max "+scale+" decimal places)");
  const n=Number(value);
  if(!Number.isFinite(n)||Math.abs(n)>(options.max??999999999999.99)||(options.positive&&n<=0))throw new Error(label+" is out of range");
  return n===0?0:n;
}

/** Only item opening inventory is a signed quantity. Prices, tax, payments,
 * voucher debit/credit and document quantities keep their own existing rules. */
export function importOpeningStock(value:string):number {
  return importDecimal(value,"openingStock",{optional:true,allowNegative:true});
}
/** Never split the rows constituting a voucher or invoice across requests. */
export function splitImportBatches(text: string, entity: string): string[] {
  const input = importRows(text);
  if (isFinancialImport(entity)) financialGroups(input, entity);
  const plan = buildImportPlan(input, entity);
  if (plan.failures.size) throw new Error(plan.failures.values().next().value);
  return plan.batches.map(b => b.csv);
}
