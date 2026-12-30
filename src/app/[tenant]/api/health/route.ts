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
    return Response.json({ ok: true, tenant });
  } catch {
    return Response.json({ ok: false }, { status: 500 });
  }
}
