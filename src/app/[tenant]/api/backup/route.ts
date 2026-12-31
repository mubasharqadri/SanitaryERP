import { tenantRoute } from "@/lib/tenant";
import { NextResponse } from "next/server";
import { db } from "@/db";
import * as s from "@/db/schema";
import { requireTenantUser } from "@/lib/tenant";

export const dynamic = "force-dynamic";

async function handleGET(_req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  if (user.role !== "admin") return NextResponse.json({ error: "Admin only" }, { status: 403 });
  const data = await db.transaction(async tx => {
  const data: Record<string,unknown>={ kind:"business-data-export-not-disaster-recovery",schemaVersion:3, exportedAt: new Date().toISOString(), exportedBy: user.username };
  data.companies = await tx.select().from(s.companies);
  data.currencies = await tx.select().from(s.currencies);
  data.users = await tx.select({ id: s.users.id, username: s.users.username, fullName: s.users.fullName, role: s.users.role, active: s.users.active }).from(s.users);
  data.permissions = await tx.select().from(s.permissions);
  data.salesmen = await tx.select().from(s.salesmen);
  data.accounts = await tx.select().from(s.accounts);
  data.warehouses = await tx.select().from(s.warehouses);
  data.parties = await tx.select().from(s.parties);
  data.partySites = await tx.select().from(s.partySites);
  data.items = await tx.select().from(s.items);
  data.sequences = await tx.select().from(s.sequences);
  data.documents = await tx.select().from(s.documents);
  data.documentLines = await tx.select().from(s.documentLines);
  data.vouchers = await tx.select().from(s.vouchers);
  data.voucherLines = await tx.select().from(s.voucherLines);
  data.stockLedger = await tx.select().from(s.stockLedger);
  data.incentives = await tx.select().from(s.incentives);
  data.letterheads = await tx.select().from(s.letterheads);
  data.taxSettings = await tx.select().from(s.taxSettings);
  const fbrRows = await tx.select().from(s.fbrSettings);
  data.fbrSettings = fbrRows.map((row) => {
    const safeRow: Record<string, unknown> = { ...row };
    delete safeRow.apiToken;
    return safeRow;
  });
  data.fbrLogs = await tx.select().from(s.fbrLogs);
  data.auditLog = await tx.select().from(s.auditLog);
  data.branches=await tx.select().from(s.branches);
  data.brands=await tx.select().from(s.brands);
  data.categories=await tx.select().from(s.categories);
  data.colors=await tx.select().from(s.colors);
  data.sizes=await tx.select().from(s.sizes);
  data.units=await tx.select().from(s.units);
  data.designs=await tx.select().from(s.designs);
  data.cities=await tx.select().from(s.cities);
  data.areas=await tx.select().from(s.areas);
  data.itemRateHistory=await tx.select().from(s.itemRateHistory);
  data.paymentPromises=await tx.select().from(s.paymentPromises);
  data.recoverySchedules=await tx.select().from(s.recoverySchedules);
  data.recoverySheets=await tx.select().from(s.recoverySheets);
  data.recoveryEntries=await tx.select().from(s.recoveryEntries);
  data.importReferences=await tx.select().from(s.importReferences);
  data.tenantLifecycle=await tx.select({tenantSlug:s.tenantLifecycle.tenantSlug,mode:s.tenantLifecycle.mode,createdAt:s.tenantLifecycle.createdAt,activatedAt:s.tenantLifecycle.activatedAt}).from(s.tenantLifecycle);
  data.attachments=await tx.select({id:s.attachments.id,companyId:s.attachments.companyId,branchId:s.attachments.branchId,mime:s.attachments.mime,size:s.attachments.size}).from(s.attachments);
  return data;
  }, {isolationLevel:"repeatable read",accessMode:"read only"});
  return new NextResponse(JSON.stringify(data, null, 2), {
    headers: {
      "Content-Type": "application/json",
      "Content-Disposition": `attachment; filename="sanitary-erp-${tenant}-backup-${new Date().toISOString().slice(0, 10)}.json"`,
      "Cache-Control": "private, no-store",
    },
  });
}

export const GET = tenantRoute(handleGET);
