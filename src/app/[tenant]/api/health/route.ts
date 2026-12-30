import { db } from "@/db";
import { sql } from "drizzle-orm";
import { enterTenant } from "@/lib/tenant";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const gate = enterTenant(tenant);
  if (gate) return gate;
  try {
    await db.execute(sql`select 1`);
  } catch {
    return Response.json({ ok: false, tenant, database: "unreachable" }, { status: 500 });
  }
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
  return Response.json({ ok: true, tenant, companies, seeded: companies !== null && companies > 0 });
}
