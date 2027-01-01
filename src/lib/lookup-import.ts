import type { ImportInspection } from "./bulk-import";

/** Stable entity names and examples shared by the upload screen and API. */
export const LOOKUP_IMPORT_TEMPLATES = {
  brands: { label: "Brands", sample: ["Example Brand", "نمونہ برانڈ", "true", "10"] },
  categories: { label: "Categories", sample: ["Sanitary Ware", "سینیٹری سامان", "true", "10"] },
  colors: { label: "Colors", sample: ["White", "سفید", "true", "10"] },
  sizes: { label: "Sizes", sample: ['26"x14"', "۲۶ × ۱۴ انچ", "true", "10"] },
  designs: { label: "Designs", sample: ["Modern", "جدید", "true", "10"] },
  units: { label: "Units", sample: ["PCS", "عدد", "true", "10"] },
} as const;
export type LookupImportEntity = keyof typeof LOOKUP_IMPORT_TEMPLATES;
export const LOOKUP_IMPORT_HEADERS = ["name", "nameUrdu", "active", "sortOrder"] as const;
export function isLookupImportEntity(value: string): value is LookupImportEntity {
  return Object.hasOwn(LOOKUP_IMPORT_TEMPLATES, value);
}
export type LookupImportRecord = { name: string; nameUrdu: string | null; active: boolean; sortOrder: number };
export type LookupImportRow = { rowNo: number; name: string; record?: LookupImportRecord; error?: string };

/** Validate the file shape once, then report bad data row by row. */
export function parseLookupImport(input: ImportInspection): LookupImportRow[] {
  const allowed = new Set<string>(["exampleRow", ...LOOKUP_IMPORT_HEADERS]);
  if (!input.headers.includes("name")) throw new Error("The name column is required. Download the correct template.");
  const unknown = input.headers.filter(h => !allowed.has(h));
  if (unknown.length) throw new Error("Unexpected column(s): " + unknown.join(", ") + ". Download the correct template.");
  return input.rows.map(r => {
    const name = input.get(r, "name");
    const nameUrdu = input.get(r, "nameUrdu");
    const status = input.get(r, "active").toLowerCase();
    const order = input.get(r, "sortOrder");
    let error: string | undefined = r.error;
    if (error) return { rowNo: r.rowNo, name, error };
    if (!name || Array.from(name).length > 80) error = "name must contain 1–80 characters";
    else if (Array.from(nameUrdu).length > 200) error = "nameUrdu must contain at most 200 characters";
    else if (/[\u0000-\u001f\u007f]/.test(name + nameUrdu)) error = "Names must not contain control characters";
    else if (status && !["true", "false", "yes", "no", "1", "0"].includes(status)) error = "active must be true/false, yes/no or 1/0";
    else if (order && (!/^\d+$/.test(order) || Number(order) > 2147483647)) error = "sortOrder must be a whole number from 0 to 2147483647";
    return error ? { rowNo: r.rowNo, name, error } : {
      rowNo: r.rowNo, name, record: {
        name, nameUrdu: nameUrdu || null, active: !["false", "no", "0"].includes(status), sortOrder: order ? Number(order) : 0,
      },
    };
  });
}
