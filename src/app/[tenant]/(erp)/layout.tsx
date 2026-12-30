import { notFound, redirect } from "next/navigation";
import type { ReactNode } from "react";
import { enterTenant } from "@/lib/tenant";
import { getSessionUser } from "@/lib/auth";
import ErpShell from "./erp-shell";

/*
 * Server-side guard for every ERP page: the tenant must exist in the
 * catalog and the signed session must be bound to that tenant (and to
 * an active user of that tenant's own database). Unauthenticated
 * visitors are sent to this tenant's login page. API routes still
 * enforce the same checks independently on every request.
 */
export default async function ErpLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ tenant: string }>;
}) {
  const { tenant } = await params;
  if (enterTenant(tenant)) notFound();
  const user = await getSessionUser();
  if (!user) redirect(`/${tenant}/login`);
  return <ErpShell>{children}</ErpShell>;
}
