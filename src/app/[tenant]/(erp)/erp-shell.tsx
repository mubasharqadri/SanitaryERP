"use client";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { api, LogoutButton, useTenantPath, useTenantSlug } from "@/components/erp";
import { stripTenantPrefix } from "@/lib/tenant-path";

type NavLink = { href: string; icon: string; label: string };

const SIDEBAR_STORAGE_KEY = "erp_sidebar_collapsed";
const SIDEBAR_PREFERENCE_EVENT = "erp:sidebar-preference";

function subscribeToSidebarPreference(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(SIDEBAR_PREFERENCE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(SIDEBAR_PREFERENCE_EVENT, onChange);
  };
}

function getSidebarPreference() {
  try {
    return window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function getServerSidebarPreference() {
  return false;
}

const NAV: Array<{ section: string; links: NavLink[] }> = [
  { section: "Main", links: [{ href: "/dashboard", icon: "📊", label: "Dashboard" }, { href: "/pos", icon: "🛒", label: "POS Counter" }] },
  { section: "Parties", links: [{ href: "/customers", icon: "👥", label: "Customers" }, { href: "/vendors", icon: "🏭", label: "Vendors" }] },
  {
    section: "Inventory & Sales", links: [
      { href: "/inventory/items", icon: "📦", label: "Items" },
      { href: "/inventory/rates", icon: "💹", label: "Rate Revision" },
      { href: "/inventory/warehouses", icon: "🏬", label: "Warehouses" },
      { href: "/inventory/brands", icon: "🔖", label: "Brands" },
      { href: "/inventory/categories", icon: "🗂️", label: "Categories" },
      { href: "/inventory/colors", icon: "🎨", label: "Colors" },
      { href: "/inventory/units", icon: "🔢", label: "Units" },
      { href: "/inventory/sizes", icon: "📏", label: "Sizes" },
      { href: "/inventory/designs", icon: "🧩", label: "Designs" },
      { href: "/inventory/stock", icon: "📋", label: "Stock Ledger" },
      { href: "/inventory/stock-status", icon: "📊", label: "Stock Status" },
      { href: "/inventory/item-ledger", icon: "📦", label: "Item Ledger" },
      { href: "/inventory/stock-adjustments", icon: "🔧", label: "Stock Adjustments" },
      { href: "/inventory/quotations", icon: "📝", label: "Quotations" },
      { href: "/inventory/sales-orders", icon: "🧾", label: "Sales Orders" },
      { href: "/inventory/sales", icon: "🧮", label: "Sales Invoices" },
      { href: "/inventory/purchase-orders", icon: "📑", label: "Purchase Orders" },
      { href: "/inventory/purchases", icon: "📥", label: "Purchase Invoices" },
      { href: "/inventory/returns", icon: "↩️", label: "Returns" },
    ],
  },
  {
    section: "Accounts", links: [
      { href: "/accounts/chart", icon: "🗂️", label: "Chart of Accounts" },
      { href: "/accounts/customer-receipts", icon: "🧾", label: "Customer Receipts" },
      { href: "/accounts/vendor-payments", icon: "💸", label: "Vendor Payments" },
      { href: "/accounts/recovery", icon: "💼", label: "Salesman Recovery" },
      { href: "/accounts/vouchers", icon: "📒", label: "Vouchers" },
      { href: "/accounts/customer-ledger", icon: "👥", label: "Customer Ledger" },
      { href: "/accounts/vendor-ledger", icon: "🏭", label: "Vendor Ledger" },
      { href: "/accounts/trial", icon: "⚖️", label: "Trial Balance" },
      { href: "/accounts/general-ledger", icon: "📒", label: "General Ledger" },
      { href: "/accounts/profit-loss", icon: "📈", label: "Profit & Loss" },
      { href: "/accounts/balance-sheet", icon: "🏦", label: "Balance Sheet" },
      { href: "/accounts/cash-flow", icon: "🌊", label: "Cash Flow Statement" },
      { href: "/accounts/changes-in-position", icon: "🔁", label: "Changes in Financial Position" },
      { href: "/accounts/notes", icon: "📓", label: "Notes to the Accounts" },
    ],
  },
  {
    section: "Reports", links: [
      { href: "/reports/sales", icon: "💰", label: "Sales Report" },
      { href: "/reports/purchases", icon: "🧾", label: "Purchase Report" },
      { href: "/reports/stock", icon: "📦", label: "Stock Report" },
      { href: "/reports/order-fulfilment", icon: "🚚", label: "Order Fulfilment" },
      { href: "/reports/aging", icon: "⏳", label: "Customer Aging" },
      { href: "/reports/daily", icon: "🗓️", label: "Daily Sales" },
      { href: "/reports/commission", icon: "🤝", label: "Commission" },
      { href: "/reports/online", icon: "🛒", label: "Online Orders" },
      { href: "/reports/tax", icon: "🇵🇰", label: "Sales Tax & AIT" },
      { href: "/reports/cheques", icon: "🔖", label: "Cheque Register" },
      { href: "/reports/promises", icon: "🤝", label: "Payment Promises" },
      { href: "/reports/recovery", icon: "🎯", label: "Recovery Report" },
    ],
  },
  {
    section: "Compliance (PK)", links: [
      { href: "/settings/tax", icon: "🧮", label: "Tax Settings (PK)" },
      { href: "/settings/fbr", icon: "📡", label: "FBR Sync" },
      { href: "/settings/integrity", icon: "🩺", label: "Integrity Check" },
    ],
  },
  {
    section: "Settings", links: [
      { href: "/settings/users", icon: "👤", label: "Users" },
      { href: "/settings/permissions", icon: "🔑", label: "Permissions" },
      { href: "/settings/salesmen", icon: "🧑‍💼", label: "Salesmen" },
      { href: "/settings/cities", icon: "🏙️", label: "Cities" },
      { href: "/settings/areas", icon: "📍", label: "Areas" },
      { href: "/settings/letterheads", icon: "🧾", label: "Letterheads" },
      { href: "/settings/companies", icon: "🏢", label: "Companies" },
      { href: "/settings/branches", icon: "🏬", label: "Branches" },
      { href: "/settings/currencies", icon: "💱", label: "Currencies" },
      { href: "/settings/data-upload", icon: "📤", label: "Data Upload" },
      { href: "/settings/backup", icon: "💾", label: "Backup" },
      { href: "/audit-log", icon: "🛡️", label: "Audit Log" },
    ],
  },
];

export default function ErpLayout({ children }: { children: React.ReactNode }) {
  const tenant = useTenantSlug();
  const tp = useTenantPath();
  const path = usePathname();
  const [demoMode,setDemoMode]=useState(false);
  const [user, setUser] = useState<{ fullName: string; role: string; companyName?: string | null; branchName?: string | null; allBranches?: boolean } | null>(null);
  const [mobileOpen, setMobileOpen] = useState(false);
  const collapsed = useSyncExternalStore(subscribeToSidebarPreference, getSidebarPreference, getServerSidebarPreference);
  const [canUp, setCanUp] = useState(false);
  const [canDown, setCanDown] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    api<{ user: { fullName: string; role: string; companyName?: string | null; branchName?: string | null; allBranches?: boolean } | null; demoMode?:boolean }>("/api/auth").then((d) => {
      if (active) {setUser(d.user ?? null);setDemoMode(!!d.demoMode);}
    }).catch(() => {});
    return () => { active = false; };
  }, []);

  function toggleCollapsed() {
    const next = !collapsed;
    try {
      window.localStorage.setItem(SIDEBAR_STORAGE_KEY, next ? "1" : "0");
      window.dispatchEvent(new Event(SIDEBAR_PREFERENCE_EVENT));
    } catch { /* storage can be unavailable in private browsing */ }
  }

  const updateArrows = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    setCanUp(el.scrollTop > 8);
    setCanDown(el.scrollTop + el.clientHeight < el.scrollHeight - 8);
  }, []);

  useEffect(() => {
    const frame = requestAnimationFrame(updateArrows);
    window.addEventListener("resize", updateArrows);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", updateArrows);
    };
  }, [collapsed, updateArrows]);

  function nudge(dir: -1 | 1) {
    scrollRef.current?.scrollBy({ top: dir * 220, behavior: "smooth" });
  }

  const widthCls = collapsed ? "lg:w-[72px]" : "lg:w-60";

  return (
    <div className="min-h-screen bg-slate-100">
      <header className="no-print sticky top-0 z-40 flex items-center justify-between bg-slate-900 px-4 py-2.5 text-white">
        <div className="flex items-center gap-3">
          <button onClick={() => setMobileOpen(!mobileOpen)} title="Menu" className="rounded-lg px-2 py-1 text-xl hover:bg-slate-800 lg:hidden">☰</button>
          <button onClick={toggleCollapsed} title={collapsed ? "Maximize sidebar" : "Minimize sidebar"} className="erp-sidebar-toggle hidden rounded-lg px-2 py-1 text-lg hover:bg-slate-800 lg:block">
            {collapsed ? "➡️" : "⬅️"}
          </button>
          <Link href={tp("/dashboard")} className="flex items-center gap-2">
            <span className="grid h-8 w-8 place-items-center rounded-lg bg-indigo-600 text-lg">🏛️</span>
            <span className="font-bold">Awami ERP</span>
          </Link>
        </div>
        <div className="flex items-center gap-3">
          <Link href={tp("/")} className="hidden rounded-lg px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800 sm:block">🌐 Storefront</Link>
          <span className="hidden text-right text-[11px] leading-tight text-slate-300 md:block">
            {user ? <><b className="text-white">{user.companyName ?? "Company"}</b><br />{user.allBranches ? "All branches · Head Office" : user.branchName ?? "Branch"} · {user.fullName} ({user.role})</> : "…"}
          </span>
          <LogoutButton />
        </div>
      </header>
      <div className="flex">
        {/* Backdrop for mobile drawer */}
        {mobileOpen && <div className="no-print fixed inset-0 z-30 bg-black/50 lg:hidden" onClick={() => setMobileOpen(false)} />}

        <aside
          className={`erp-sidebar no-print fixed inset-y-0 left-0 z-30 flex w-60 shrink-0 flex-col bg-slate-900 pb-3 pt-16 text-slate-200 lg:sticky lg:top-[48px] lg:z-auto lg:h-[calc(100vh-48px)] lg:pt-0 ${widthCls} ${mobileOpen ? "translate-x-0" : "-translate-x-full lg:translate-x-0"}`}
        >
          {/* Floating arrow toggle (desktop) */}
          <button
            onClick={toggleCollapsed}
            title={collapsed ? "Maximize sidebar (expand menu)" : "Minimize sidebar (icons only)"}
            className="erp-sidebar-toggle absolute -right-3.5 top-16 z-10 hidden h-7 w-7 place-items-center rounded-full border border-slate-600 bg-slate-800 text-xs text-white shadow-lg hover:bg-indigo-600 lg:grid"
            style={{ transform: collapsed ? "rotate(180deg)" : "rotate(0deg)" }}
          >
            ◀
          </button>

          {/* Scrollable nav */}
          <div ref={scrollRef} onScroll={updateArrows} className={`erp-sidebar-scroll max-h-full flex-1 overflow-y-auto px-3 py-3 lg:max-h-none ${collapsed ? "lg:px-2" : ""}`}>
            {NAV.map((g) => (
              <div key={g.section} className="py-1.5">
                <div className={`erp-sidebar-label px-2 pb-1 text-[11px] font-bold uppercase tracking-widest text-slate-500 ${collapsed ? "lg:hidden" : ""}`}>
                  {g.section}
                </div>
                {collapsed && <div className="mx-2 mb-1 hidden border-t border-slate-800 lg:block" />}
                {g.links.map((l) => {
                  const active = stripTenantPrefix(path ?? "", tenant || null) === l.href;
                  return (
                    <Link
                      key={l.href}
                      href={tp(l.href)}
                      title={l.label}
                      onClick={() => setMobileOpen(false)}
                      className={`erp-nav-link group relative mb-0.5 flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm ${collapsed ? "lg:justify-center lg:px-0" : ""} ${active ? "bg-indigo-600 text-white" : "hover:bg-slate-800"}`}
                    >
                      <span className="shrink-0 text-base leading-none">{l.icon}</span>
                      <span className={`erp-sidebar-label ${collapsed ? "lg:hidden" : ""}`}>{l.label}</span>
                      {/* Hover tooltip in minimized mode */}
                      <span className="pointer-events-none absolute left-full top-1/2 z-50 hidden -translate-y-1/2 whitespace-nowrap rounded-lg bg-slate-950 px-2.5 py-1.5 text-xs font-medium text-white opacity-0 shadow-xl group-hover:opacity-100 lg:group-hover:block ml-3" style={{ display: collapsed ? undefined : "none" }}>
                        {l.icon} {l.label}
                      </span>
                    </Link>
                  );
                })}
              </div>
            ))}
          </div>

          {/* Up / Down slide controls + collapse */}
          <div className={`border-t border-slate-800 px-3 pt-2 ${collapsed ? "lg:px-2" : ""}`}>
            <div className={`flex items-center gap-1.5 ${collapsed ? "lg:flex-col" : ""}`}>
              <button onClick={() => nudge(-1)} disabled={!canUp} title="Scroll menu up"
                className="grid h-8 flex-1 place-items-center rounded-lg bg-slate-800 text-sm text-slate-200 hover:bg-slate-700 disabled:opacity-30 lg:flex-none lg:px-3">
                ▲
              </button>
              <button onClick={() => nudge(1)} disabled={!canDown} title="Scroll menu down"
                className="grid h-8 flex-1 place-items-center rounded-lg bg-slate-800 text-sm text-slate-200 hover:bg-slate-700 disabled:opacity-30 lg:flex-none lg:px-3">
                ▼
              </button>
              <button onClick={toggleCollapsed} title={collapsed ? "Maximize sidebar" : "Minimize sidebar"}
                className="erp-sidebar-toggle hidden h-8 flex-1 place-items-center rounded-lg bg-indigo-600 text-sm text-white hover:bg-indigo-500 lg:grid">
                {collapsed ? "▶ Maximize" : "◀ Minimize"}
              </button>
            </div>
            <div className={`erp-sidebar-label pt-1.5 text-center text-[10px] text-slate-500 ${collapsed ? "lg:hidden" : ""}`}>
              v1.1 · FBR Digital Invoicing ready
            </div>
          </div>
        </aside>

        <main className="min-w-0 flex-1 p-4 md:p-6">{demoMode&&<div className="no-print mb-3 flex flex-wrap items-center justify-between gap-2 rounded border border-amber-300 bg-amber-100 p-3 text-sm text-amber-950"><b>DEMO MODE — trial data only. Do not enter real business records.</b>{user?.role==="admin"&&<Link className="font-semibold underline" href={tp("/settings/backup")}>Clear Demo & Activate Live</Link>}</div>}{children}</main>
      </div>
    </div>
  );
}
