import { items } from "@/db/schema";

export type CatalogItemRow = typeof items.$inferSelect;
export type CatalogStock = { stock: number; sold30: number; soldTotal: number };

/** Explicit public DTO: internal costs, attachments, and tenant IDs are never serialized. */
export function toPublicCatalogItem(item: CatalogItemRow, stock: CatalogStock) {
  return {
    id: item.id,
    code: item.code,
    name: item.name,
    category: item.category,
    brand: item.brand,
    model: item.model,
    unit: item.unit,
    size: item.size,
    color: item.color,
    design: item.design,
    origin: item.origin,
    featured: item.featured,
    salePrice: item.salePrice,
    active: item.active,
    hsCode: item.hsCode,
    taxClass: item.taxClass,
    taxRate: item.taxRate,
    stock: stock.stock,
    sold30: stock.sold30,
    soldTotal: stock.soldTotal,
  };
}
