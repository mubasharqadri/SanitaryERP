import writeXlsxFile, { type Row } from "write-excel-file/node";
import { LOOKUP_IMPORT_HEADERS, LOOKUP_IMPORT_TEMPLATES, type LookupImportEntity } from "./lookup-import";

export function lookupTemplateRows(entity: LookupImportEntity) {
  return [["exampleRow", ...LOOKUP_IMPORT_HEADERS], ["EXAMPLE", ...LOOKUP_IMPORT_TEMPLATES[entity].sample]];
}

export async function lookupTemplateXlsx(entity: LookupImportEntity): Promise<ArrayBuffer> {
  const [headers, sample] = lookupTemplateRows(entity);
  const header = (values: string[]): Row => values.map(value => ({
    value, fontWeight: "bold", backgroundColor: "#243B53", textColor: "#FFFFFF", height: 24,
  }));
  const instructions: Row[] = [
    header(["Column", "Format / instructions"]),
    ["exampleRow", "Leave the sample marked EXAMPLE; leave blank on actual data rows."],
    ["name", "Required text, 1–80 characters. One unique name per row. Keep sizes such as 26×14 as text."],
    ["nameUrdu", "Optional Urdu or other text, max 200 characters."],
    ["active", "Optional: true/false, yes/no or 1/0. Blank means true."],
    ["sortOrder", "Optional nonnegative whole number, e.g. 10; blank means 0."],
    ["Duplicates", "Existing names (including inactive) are skipped, never overwritten. Use the master screen to edit."],
    ["Upload", "Select the Data sheet, save as CSV UTF-8 (comma delimited), then upload the CSV."],
  ];
  return writeXlsxFile([
    { sheet: "Data", data: [header(headers), sample.map(value => ({ value, type: String, textColor: "#64748B" }))], columns: [{width:16},{width:34},{width:34},{width:16},{width:16}] },
    { sheet: "Instructions", data: instructions, columns: [{width:22},{width:100}] },
  ]).toArrayBuffer();
}
