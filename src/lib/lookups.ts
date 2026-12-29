import { db } from "@/db";
import { brands, categories, colors, units, sizes, designs, items } from "@/db/schema";
import { and, eq, sql, type Column } from "drizzle-orm";

/* Company-wide master lists for item attributes (brand/category/color/unit/
   size/design). Items store the FK plus a denormalized text copy; the
   lookups API owns the FK side, the items API keeps both in sync. */

export const LOOKUP_TYPES = ["brands", "categories", "colors", "units", "sizes", "designs"] as const;
export type LookupKey = (typeof LOOKUP_TYPES)[number];

type LookupDef = {
  table: typeof brands;
  fkCol: Column;
  fkKey: "brandId" | "categoryId" | "colorId" | "unitId" | "sizeId" | "designId";
  textKey: "brand" | "category" | "color" | "unit" | "size" | "design";
};

export const LOOKUPS: Record<LookupKey, LookupDef> = {
  brands: { table: brands, fkCol: items.brandId, fkKey: "brandId", textKey: "brand" },
  categories: { table: categories, fkCol: items.categoryId, fkKey: "categoryId", textKey: "category" },
  colors: { table: colors, fkCol: items.colorId, fkKey: "colorId", textKey: "color" },
  units: { table: units, fkCol: items.unitId, fkKey: "unitId", textKey: "unit" },
  sizes: { table: sizes, fkCol: items.sizeId, fkKey: "sizeId", textKey: "size" },
  designs: { table: designs, fkCol: items.designId, fkKey: "designId", textKey: "design" },
};

export function isLookupKey(v: string): v is LookupKey {
  return (LOOKUP_TYPES as readonly string[]).includes(v);
}

/** Find (or optionally create) a lookup row by exact name within one company. */
export async function findOrCreateLookup(key: LookupKey, name: string, companyId: number | null, create = false) {
  const def = LOOKUPS[key];
  const rows = await db.select().from(def.table)
    .where(and(eq(def.table.name, name), companyId == null ? sql`${def.table.companyId} is null` : eq(def.table.companyId, companyId)))
    .limit(1);
  if (rows[0]) return rows[0];
  if (!create) return null;
  const inserted = await db.insert(def.table).values({ name, companyId, branchId: null }).returning();
  return inserted[0];
}

export async function lookupNameById(key: LookupKey, id: number) {
  const def = LOOKUPS[key];
  const rows = await db.select({ name: def.table.name }).from(def.table).where(eq(def.table.id, id)).limit(1);
  return rows[0]?.name ?? null;
}
