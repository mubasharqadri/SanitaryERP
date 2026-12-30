import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { isCatalogSlug, normalizeSlug } from "@/lib/tenant-catalog";

/*
 * Tenant segment guard: /{tenant}/... only resolves for slugs present
 * in the tenant catalog. Every page/API under this layout additionally
 * verifies authentication + tenant binding on its own (see
 * src/lib/tenant.ts) — this layout check is defense in depth, not the
 * enforcement point.
 */
export default async function TenantLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ tenant: string }>;
}) {
  const { tenant } = await params;
  if (!isCatalogSlug(normalizeSlug(tenant))) notFound();
  return <>{children}</>;
}
