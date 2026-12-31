import { tenantRoute } from "@/lib/tenant";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { items, stockLedger, documents, companies } from "@/db/schema";
import { and, eq, sql } from "drizzle-orm";
import { ensureSeed } from "@/lib/seed";
import { isoDate, num, todayISO } from "@/lib/utils";
import { stockMap } from "@/app/[tenant]/api/items/route";
import { enterTenant } from "@/lib/tenant";
import { toPublicCatalogItem } from "@/lib/catalog";
import type { ScopedUser } from "@/lib/scope";

const EMPTY_STATS = { products: 0, totalStock: 0, soldToday: 0, sold30: 0, invoices: 0 };

export const dynamic = "force-dynamic";

async function handleGET(_req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const gate = enterTenant(tenant);
  if (gate) return gate;
  await ensureSeed();
  const today = todayISO();
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - 30);
  const cutoffISO = isoDate(cutoff);

  const companyRows = await db.select({ id: companies.id }).from(companies)
    .where(eq(companies.isDefault, true)).limit(1);
  const companyId = companyRows[0]?.id;
  if (!companyId) {
    return NextResponse.json({ stats: EMPTY_STATS, categories: [], featured: [], catalog: [] });
  }

  const scopeUser: ScopedUser = {
    id: 0,
    username: "storefront",
    fullName: "Storefront",
    role: "admin",
    companyId,
    branchId: null,
    allBranches: true,
  };
  const all = await db.select().from(items)
    .where(and(eq(items.companyId, companyId), eq(items.active, true)))
    .orderBy(items.name);
  const sm = await stockMap(scopeUser);
  const catalog = all.map((r) => {
    const s = sm[r.id] ?? { stock: num(r.openingStock), sold30: 0, soldTotal: 0 };
    return toPublicCatalogItem(r, {
      stock: Math.round(s.stock * 100) / 100,
      sold30: s.sold30,
      soldTotal: s.soldTotal,
    });
  });

  const soldToday = await db.select({ q: sql<string>`coalesce(sum(${stockLedger.qtyOut}),0)` }).from(stockLedger)
    .where(and(
      eq(stockLedger.companyId, companyId),
      sql`${stockLedger.date} = ${today} and (${stockLedger.docType} = 'SINV' or ${stockLedger.docType} = 'POS')`,
    ));
  const sold30 = await db.select({ q: sql<string>`coalesce(sum(${stockLedger.qtyOut}),0)` }).from(stockLedger)
    .where(and(
      eq(stockLedger.companyId, companyId),
      sql`${stockLedger.date} >= ${cutoffISO} and (${stockLedger.docType} = 'SINV' or ${stockLedger.docType} = 'POS')`,
    ));
  const invCount = await db.select({ c: sql<number>`count(*)` }).from(documents)
    .where(and(
      eq(documents.companyId, companyId),
      sql`${documents.docType} in ('SINV','POS')`,
    ));

  const totalStock = catalog.reduce((a, c) => a + Math.max(0, c.stock), 0);
  const categories = [...new Set(catalog.map((c) => c.category))].map((c) => ({
    name: c,
    count: catalog.filter((x) => x.category === c).length,
  }));
  const featured = catalog.filter((c) => c.featured);

  return NextResponse.json({
    stats: {
      products: catalog.length,
      totalStock: Math.round(totalStock),
      soldToday: num(soldToday[0]?.q),
      sold30: num(sold30[0]?.q),
      invoices: Number(invCount[0]?.c ?? 0),
    },
    categories,
    featured,
    catalog,
  });
}

export const GET = tenantRoute(handleGET);
