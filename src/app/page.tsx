import Link from "next/link";
import { redirect } from "next/navigation";
import { listTenants } from "@/lib/tenant-catalog";

/*
 * Root entry point. With multiple tenants configured this page is a
 * picker (tenant names/slugs only — never connection details). With a
 * single tenant it redirects straight to that tenant's storefront.
 */
export const dynamic = "force-dynamic";

export default function TenantPickerPage() {
  const tenants = listTenants();
  if (tenants.length === 1) redirect(`/${tenants[0].slug}`);

  return (
    <div className="grid min-h-screen place-items-center bg-gradient-to-br from-indigo-900 via-blue-900 to-slate-900 px-4 py-10">
      <div className="w-full max-w-2xl">
        <div className="mb-8 text-center text-white">
          <div className="mx-auto mb-3 grid h-14 w-14 place-items-center rounded-2xl bg-gradient-to-br from-indigo-600 to-blue-800 text-3xl shadow-lg">🏛️</div>
          <h1 className="text-2xl font-extrabold">Awami ERP</h1>
          <p className="mt-1 text-sm text-slate-300">Select your company to continue</p>
        </div>

        {tenants.length === 0 ? (
          <div className="rounded-2xl bg-white p-6 text-center text-sm text-slate-600 shadow-2xl">
            No company workspaces are configured on this server yet. Please ask your administrator to set up your company workspace.
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {tenants.map((t) => (
              <div key={t.slug} className="rounded-2xl bg-white p-5 shadow-2xl">
                <div className="text-base font-extrabold text-slate-900">{t.name}</div>
                <div className="mt-0.5 font-mono text-[11px] text-slate-400">/{t.slug}</div>
                <div className="mt-4 flex gap-2">
                  <Link href={`/${t.slug}/login`} className="rounded-lg bg-indigo-600 px-3 py-2 text-xs font-bold text-white hover:bg-indigo-700">
                    🔐 Staff Login
                  </Link>
                  <Link href={`/${t.slug}`} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50">
                    🌐 Storefront
                  </Link>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
