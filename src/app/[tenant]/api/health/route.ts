import { tenantRoute } from "@/lib/tenant";
import { db } from "@/db";
import { sql } from "drizzle-orm";
import { enterTenant } from "@/lib/tenant";
import { demoDataEnabled } from "@/lib/seed";
import { getSessionUser } from "@/lib/auth";

export const dynamic = "force-dynamic";

async function handleGET(_req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const gate = enterTenant(tenant);
  if (gate) return gate;
  try {
    await db.execute(sql`select 1`);
  } catch {
    return Response.json({ ok: false }, { status: 503 });
  }
  // Public liveness is intentionally cheap. Accounting volumes and seed status
  // are private operational information visible only to a verified admin.
  const user = await getSessionUser();
  if (user?.role !== "admin") return Response.json({ok:true});
  // Diagnostic only (counts, never connection details): companies=0 (or
  // "unavailable") means this tenant's database is not migrated/seeded yet.
  let companies: number | null = null;
  try {
    const result = await db.execute(sql`select count(*)::int as n from companies`);
    const r = (Array.isArray(result) ? result : (result as unknown as { rows?: Array<{ n: number }> }).rows ?? []) as Array<{ n: number }>;
    companies = Number(r[0]?.n ?? 0);
  } catch {
    companies = null;
  }
  // Demo diagnostic: "demo: true" when the opt-in demo dataset is loaded in
  // this tenant (documents exist while SEED_DEMO_DATA is enabled).
  let docCount: number | null = null;
  try {
    const result = await db.execute(sql`select count(*)::int as n from documents`);
    const r = (Array.isArray(result) ? result : (result as unknown as { rows?: Array<{ n: number }> }).rows ?? []) as Array<{ n: number }>;
    docCount = Number(r[0]?.n ?? 0);
  } catch {
    docCount = null;
  }
  const demo = demoDataEnabled() && docCount !== null && docCount > 0;
  return Response.json({ ok: true, tenant, companies, seeded: companies !== null && companies > 0, documents: docCount, demo });
}

export const GET = tenantRoute(handleGET);
