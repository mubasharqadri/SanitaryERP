import { db, getCurrentTenantSlug, type DbExecutor } from "@/db";
import {
  companies, branches, currencies, users, permissions, salesmen, accounts,
  warehouses, parties, partySites, items, letterheads, documents, documentLines, vouchers, voucherLines,
  stockLedger, incentives, taxSettings, fbrSettings, cities, areas,
  brands, categories, colors, units, sizes, designs, paymentPromises, tenantLifecycle,
} from "@/db/schema";
import { PAK_CITIES, PAK_AREAS } from "@/lib/pakistan-geo";
import { hashPassword } from "@/lib/auth";
import { tenantEnvironmentValue } from "@/lib/tenant-catalog";
import { num } from "@/lib/utils";

import {
  nextDocNo, nextVoucherNo, computeTotals, postStock, postFinancialVoucher,
  syncPurchaseRates, recordRateChange, accountIdByCode, audit, round2,
} from "@/lib/posting";
import { eq, sql, and, isNull, or } from "drizzle-orm";

// Seeding is cached PER TENANT: each tenant has its own database, so a
// promise shared across tenants would wrongly skip seeding the others.
const seededByTenant = new Map<string, Promise<void>>();

export function ensureSeed(): Promise<void> {
  const tenant = getCurrentTenantSlug();
  let seeded = seededByTenant.get(tenant);
  if (!seeded) {
    seeded = (async () => {
      // Existing tenants are never repaired or re-seeded on request.
      const existing=(await db.select({id:users.id}).from(users).limit(1))[0];
      if (!existing) {
        // Preserve browser-only setup for explicitly opted-in test tenants.
        // Real tenants must use the explicit provisioning command.
        if (!demoDataEnabled()) return;
        await provisionTenant(true);
      }

    })().catch((e) => {
      seededByTenant.delete(tenant);
      throw e;
    });
    seededByTenant.set(tenant, seeded);
  }
  return seeded;
}

/** Ensure every company has a head-office branch and backfill legacy rows. */
export async function ensureBranchSeed(): Promise<void> {
  const comps = await db.select().from(companies);
  const defaultCompanyId = comps.find((c) => c.isDefault)?.id ?? comps[0]?.id ?? null;
  for (const c of comps) {
    let b = (await db.select().from(branches).where(and(eq(branches.companyId, c.id), eq(branches.code, "HO"))).limit(1))[0];
    if (!b) {
      b = (await db.insert(branches).values({
        companyId: c.id, code: "HO", name: "Head Office", address: c.address ?? null,
        phone: c.phone ?? null, isHeadOffice: true, active: true,
      }).returning())[0];
    }
    const defaultCompany = c.id === defaultCompanyId;
    // Legacy staff: non-admins are assigned to the company's HO; admins remain all-branch capable.
    await db.update(users).set({ branchId: b.id }).where(and(eq(users.companyId, c.id), isNull(users.branchId), sql`${users.role} <> 'admin'`));
    // Assign company + HO to legacy operational records missing scope. Master records retain the company/branch association.
    const nullCompany = defaultCompany ? isNull(warehouses.companyId) : sql`false`;
    await db.update(warehouses).set({ companyId: c.id, branchId: b.id }).where(and(or(eq(warehouses.companyId, c.id), nullCompany), isNull(warehouses.branchId)));
    const nullAccCompany = defaultCompany ? isNull(accounts.companyId) : sql`false`;
    await db.update(accounts).set({ companyId: c.id, branchId: b.id }).where(and(or(eq(accounts.companyId, c.id), nullAccCompany), isNull(accounts.branchId)));
    const nullSalesCompany = defaultCompany ? isNull(salesmen.companyId) : sql`false`;
    await db.update(salesmen).set({ companyId: c.id, branchId: b.id }).where(and(or(eq(salesmen.companyId, c.id), nullSalesCompany), isNull(salesmen.branchId)));
    const nullPartyCompany = defaultCompany ? isNull(parties.companyId) : sql`false`;
    await db.update(parties).set({ companyId: c.id, branchId: b.id }).where(and(or(eq(parties.companyId, c.id), nullPartyCompany), isNull(parties.branchId)));
    const nullItemCompany = defaultCompany ? isNull(items.companyId) : sql`false`;
    await db.update(items).set({ companyId: c.id, branchId: b.id }).where(and(or(eq(items.companyId, c.id), nullItemCompany), isNull(items.branchId)));
    const nullDocCompany = defaultCompany ? isNull(documents.companyId) : sql`false`;
    await db.update(documents).set({ companyId: c.id, branchId: b.id }).where(and(or(eq(documents.companyId, c.id), nullDocCompany), isNull(documents.branchId)));
    const nullVoucherCompany = defaultCompany ? isNull(vouchers.companyId) : sql`false`;
    await db.update(vouchers).set({ companyId: c.id, branchId: b.id }).where(and(or(eq(vouchers.companyId, c.id), nullVoucherCompany), isNull(vouchers.branchId)));
    const nullStockCompany = defaultCompany ? isNull(stockLedger.companyId) : sql`false`;
    await db.update(stockLedger).set({ companyId: c.id, branchId: b.id }).where(and(or(eq(stockLedger.companyId, c.id), nullStockCompany), isNull(stockLedger.branchId)));
    const nullLetterCompany = defaultCompany ? isNull(letterheads.companyId) : sql`false`;
    await db.update(letterheads).set({ companyId: c.id, branchId: b.id }).where(and(or(eq(letterheads.companyId, c.id), nullLetterCompany), isNull(letterheads.branchId)));
    const nullFbrCompany = defaultCompany ? isNull(fbrSettings.companyId) : sql`false`;
    await db.update(fbrSettings).set({ companyId: c.id, branchId: b.id }).where(and(or(eq(fbrSettings.companyId, c.id), nullFbrCompany), isNull(fbrSettings.branchId)));
    const nullIncentiveCompany = defaultCompany ? isNull(incentives.companyId) : sql`false`;
    await db.update(incentives).set({ companyId: c.id, branchId: b.id }).where(and(or(eq(incentives.companyId, c.id), nullIncentiveCompany), isNull(incentives.branchId)));
  }
}

/** PK tax + FBR defaults — idempotent, also repairs old placeholder STRN. */
export async function ensureTaxSeed(): Promise<void> {
  // Rebrand legacy seed company (safe: only touches the original seed name)
  await db.update(companies).set({ name: "Awami ERP" })
    .where(sql`${companies.name} in ('Al-Noor Sanitary & Tiles', 'Al Noor Sanitary & Tiles')`);
  await db.update(letterheads).set({ headerText: sql`replace(${letterheads.headerText}, 'AL-NOOR SANITARY & TILES', 'AWAMI ERP')` })
    .where(sql`${letterheads.headerText} like '%AL-NOOR SANITARY & TILES%'`);
  await db.update(fbrSettings).set({ businessName: "Awami ERP" })
    .where(sql`${fbrSettings.businessName} in ('Al-Noor Sanitary & Tiles', 'Al Noor Sanitary & Tiles')`);

  const t = await db.select().from(taxSettings).limit(1);
  if (!t[0]) await db.insert(taxSettings).values({});
  const f = await db.select().from(fbrSettings).limit(1);
  const comps = await db.select().from(companies).limit(1);
  const c = comps[0];
  if (c && (c.strn === "STRN-001122" || !c.strn)) {
    await db.update(companies).set({ strn: "3277876123456" }).where(eq(companies.id, c.id));
  }
  if (!f[0]) {
    await db.insert(fbrSettings).values({
      companyId: c?.id ?? null, businessName: c?.name ?? "Business",
      ntn: c?.ntn ?? "1234567-8", strn: c?.strn && c.strn !== "STRN-001122" ? c.strn : "3277876123456",
      address: c?.address ?? null, province: "Punjab", environment: "sandbox",
      posId: "POS-01", usinPrefix: "USIN", autoSync: false, isActive: true,
    });
  } else if (f[0].strn === "STRN-001122" || !f[0].strn) {
    await db.update(fbrSettings).set({ strn: "3277876123456" }).where(eq(fbrSettings.id, f[0].id));
  }
  for (const a of [
    { code: "1310", name: "AIT Deducted at Source (Receivable)", type: "Asset" },
    { code: "2110", name: "Further Tax Payable", type: "Liability" },
  ]) {
    const rows = await db.select().from(accounts).where(eq(accounts.code, a.code)).limit(1);
    if (!rows[0]) await db.insert(accounts).values({ code: a.code, name: a.name, type: a.type, isSystem: true });
  }
}

const coa: Array<{ code: string; name: string; type: string; openingDebit?: string; openingCredit?: string; isSystem?: boolean }> = [
    { code: "1001", name: "Cash in Hand", type: "Asset", openingDebit: "500000", isSystem: true },
    { code: "1002", name: "Bank - Meezan A/C", type: "Asset", openingDebit: "1500000", isSystem: true },
    { code: "1100", name: "Accounts Receivable", type: "Asset", isSystem: true },
    { code: "1200", name: "Inventory", type: "Asset", openingDebit: "2500000", isSystem: true },
    { code: "1300", name: "Advances & Prepayments", type: "Asset" },
    { code: "1310", name: "AIT Deducted at Source (Receivable)", type: "Asset", isSystem: true },
    { code: "1110", name: "Cheques in Hand (Pending Clearance)", type: "Asset", isSystem: true },
    { code: "2001", name: "Accounts Payable", type: "Liability", isSystem: true },
    { code: "2100", name: "Sales Tax Payable", type: "Liability", isSystem: true },
    { code: "2110", name: "Further Tax Payable", type: "Liability", isSystem: true },
    { code: "2200", name: "Withholding / Income Tax Payable", type: "Liability" },
    { code: "1115", name: "Cheques Issued - Pending Presentation", type: "Liability", isSystem: true },
    { code: "3001", name: "Owner Capital", type: "Equity", openingCredit: "4500000", isSystem: true },
    { code: "3002", name: "Retained Earnings", type: "Equity" },
    { code: "4000", name: "Sales Revenue", type: "Income", isSystem: true },
    { code: "4100", name: "Sales Discount Allowed", type: "Expense" },
    { code: "4200", name: "Incentive Income", type: "Income" },
    { code: "4300", name: "Discount Received", type: "Income", isSystem: true },
    { code: "5000", name: "Purchases", type: "Expense", isSystem: true },
    { code: "5100", name: "Purchase Returns", type: "Income" },
    { code: "5200", name: "Transport Expense", type: "Expense" },
    { code: "5300", name: "Labor Expense", type: "Expense" },
    { code: "5400", name: "Salaries Expense", type: "Expense" },
    { code: "5500", name: "Commission Expense", type: "Expense" },
    { code: "5600", name: "General Expense", type: "Expense" },
  ];

export async function provisionCompanyChart(tx:DbExecutor,companyId:number,branchId:number) {
  for(const a of coa) await tx.insert(accounts).values({...a,openingDebit:"0",openingCredit:"0",companyId,branchId}).onConflictDoNothing();
}

async function runSeed(tx: DbExecutor, demo: boolean) {
  const existing = await tx.select({ id: users.id }).from(users).where(eq(users.username, "admin")).limit(1);
  if (existing.length > 0) return;

  const slug=getCurrentTenantSlug();
  const adminPassword=tenantEnvironmentValue(slug,"SEED_ADMIN_PASSWORD") ?? (demo && slug==="default" ? process.env.SEED_ADMIN_PASSWORD : undefined);
  const cashierPassword=tenantEnvironmentValue(slug,"SEED_CASHIER_PASSWORD") ?? (demo && slug==="default" ? process.env.SEED_CASHIER_PASSWORD : undefined);
  if (!adminPassword || !cashierPassword || adminPassword.length<12 || cashierPassword.length<12 || adminPassword===cashierPassword) {
    throw new Error("Set distinct tenant-specific seed passwords of at least 12 characters.");
  }
  const initialAdminPassword = adminPassword;
  const initialCashierPassword = cashierPassword;

  const curRows = await tx.insert(currencies).values([
    { code: "PKR", name: "Pakistani Rupee", symbol: "Rs", rateToBase: "1", isBase: true },
    { code: "USD", name: "US Dollar", symbol: "$", rateToBase: "278.5", isBase: false },
    { code: "CNY", name: "Chinese Yuan", symbol: "¥", rateToBase: "38.4", isBase: false },
  ]).returning();
  const pkr = curRows.find((c) => c.code === "PKR")!;

  const comp = (await tx.insert(companies).values({
    name: tenantEnvironmentValue(getCurrentTenantSlug(),"NAME") || (demo ? "Awami ERP" : "New Company"), address: demo ? "Main G.T. Road, Gujranwala, Pakistan" : null,
    phone: demo ? "055-1234567" : null, email: demo ? "info@alnoorsanitry.pk" : null, ntn: demo ? "1234567-8" : null,
    strn: demo ? "3277876123456" : null, baseCurrencyId: pkr.id, isDefault: true,
  }).returning())[0];
  const ho = (await tx.insert(branches).values({
    companyId: comp.id, code: "HO", name: "Head Office", address: comp.address,
    phone: comp.phone, isHeadOffice: true, active: true,
  }).returning())[0];

  for (const a of coa) await tx.insert(accounts).values({ ...a, openingDebit:demo ? (a.openingDebit ?? "0") : "0", openingCredit:demo ? (a.openingCredit ?? "0") : "0", companyId: comp.id, branchId: ho.id });

  if (demo) {
  const whRows = await tx.insert(warehouses).values([
    { companyId: comp.id, branchId: ho.id, code: "WH-01", name: "Main Godown - Gujranwala", address: "G.T. Road Godown #4" },
    { companyId: comp.id, branchId: ho.id, code: "WH-02", name: "Showroom Stock", address: "Main Showroom Basement" },
  ]).returning();
  const mainWh = whRows[0];
  const smRows = await tx.insert(salesmen).values([
    { companyId: comp.id, branchId: ho.id, name: "Rashid Mehmood", phone: "0301-1112233", area: "Gujranwala City", commissionRate: "2.5" },
    { companyId: comp.id, branchId: ho.id, name: "Imran Khan", phone: "0302-4455667", area: "Sialkot / Daska", commissionRate: "3" },
    { companyId: comp.id, branchId: ho.id, name: "Bilal Ahmed", phone: "0303-7788990", area: "Lahore", commissionRate: "2" },
  ]).returning();

  const custData = [
    { name: "Haji Traders", city: "Gujranwala", area: "Model Town", phone: "055-1111111", mobile: "0300-1111111", openingBalance: "125000", creditLimit: "500000", salesmanId: smRows[0].id, ntn: "2345678-1", strn: "3277876111001", cnic: "34101-1234567-8", filerStatus: "filer", salesTaxRegistered: true, province: "Punjab" },
    { name: "City Sanitary Store", city: "Sialkot", area: "Commissioner Road", phone: "052-2222222", mobile: "0300-2222222", openingBalance: "85000", creditLimit: "300000", salesmanId: smRows[1].id, ntn: "3456789-2", strn: "", cnic: "34202-7654321-9", filerStatus: "late_filer", salesTaxRegistered: false, province: "Punjab" },
    { name: "Modern Bath Gallery", city: "Lahore", area: "DHA Phase 2", phone: "042-3333333", mobile: "0300-3333333", openingBalance: "0", creditLimit: "1000000", salesmanId: smRows[2].id, ntn: "4567890-3", strn: "3277876111002", cnic: "35202-1111111-5", filerStatus: "filer", salesTaxRegistered: true, province: "Punjab" },
    { name: "Royal Builders", city: "Gujranwala", area: "Citi Housing", phone: "055-4444444", mobile: "0300-4444444", openingBalance: "250000", creditLimit: "2000000", salesmanId: smRows[0].id, ntn: "", strn: "", cnic: "34101-9999999-1", filerStatus: "non_filer", salesTaxRegistered: false, province: "Punjab" },
    { name: "Walk-in Customer", city: "Gujranwala", area: "Counter", phone: "-", mobile: "-", openingBalance: "0", creditLimit: "0", salesmanId: null, ntn: "", strn: "", cnic: "", filerStatus: "non_filer", salesTaxRegistered: false, province: "Punjab" },
    { name: "Online-Customer", city: "Web Orders", area: "Online Store", phone: "042-111-444-888", mobile: "0300-1112223", email: "orders@awamierp.pk", openingBalance: "0", creditLimit: "0", salesmanId: null, ntn: "", strn: "", cnic: "", filerStatus: "non_filer", salesTaxRegistered: false, province: "Punjab" },
  ];
  const custRows = [];
  for (const c of custData) {
    const r = await tx.insert(parties).values({
      type: "customer", name: c.name, city: c.city, area: c.area, phone: c.phone, mobile: c.mobile,
      openingBalance: c.openingBalance, creditLimit: c.creditLimit, salesmanId: c.salesmanId,
      companyId: comp.id, branchId:ho.id, cnic: c.cnic || null, ntn: c.ntn || null, strn: c.strn || null,
      filerStatus: c.filerStatus, salesTaxRegistered: c.salesTaxRegistered, province: c.province,
    }).returning();
    custRows.push(r[0]);
  }
  await tx.insert(partySites).values([
    { partyId: custRows[3].id, siteName: "Citi Housing Site A", address: "Plot 44, Block C", contactPerson: "Ch. Aslam", contactNumber: "0300-9990001", creditLimit: "800000" },
    { partyId: custRows[3].id, siteName: "DHA Site B", address: "Plot 12, DHA", contactPerson: "Engr. Tariq", contactNumber: "0300-9990002", creditLimit: "600000" },
    { partyId: custRows[0].id, siteName: "Shop Godown", address: "Model Town Godown", contactPerson: "Haji Sahab", contactNumber: "0300-1111111", creditLimit: "200000" },
  ]);

  const vendData = [
    { name: "Pak Ceramics (Pvt) Ltd", city: "Karachi", area: "SITE", phone: "021-5555555", openingBalance: "320000", creditLimit: "1500000", ntn: "5678901-4", filerStatus: "filer", salesTaxRegistered: true },
    { name: "China Import - Guangzhou Li", city: "Guangzhou", area: "Import", phone: "+86-200000000", openingBalance: "0", creditLimit: "5000000", ntn: "", filerStatus: "non_filer", salesTaxRegistered: false },
    { name: "Lahore Brass Works", city: "Lahore", area: "Badami Bagh", phone: "042-6666666", openingBalance: "95000", creditLimit: "800000", ntn: "6789012-5", filerStatus: "filer", salesTaxRegistered: true },
    { name: "Steelline Accessories", city: "Karachi", area: "Korangi", phone: "021-7777777", openingBalance: "45000", creditLimit: "400000", ntn: "7890123-6", filerStatus: "late_filer", salesTaxRegistered: false },
  ];
  for (const v of vendData) await tx.insert(parties).values({ type: "vendor", name: v.name, city: v.city, area: v.area, phone: v.phone, openingBalance: v.openingBalance, creditLimit: v.creditLimit, companyId: comp.id, branchId:ho.id, ntn: v.ntn || null, filerStatus: v.filerStatus, salesTaxRegistered: v.salesTaxRegistered });

  const catalog = [
    { code: "SAN-001", barcode: "100001", name: "Commode - One Piece Deluxe", category: "Sanitary Ware", brand: "PakCeram", model: "OP-200", unit: "PCS", size: '26"x14"', color: "White", design: "Modern", origin: "Local", featured: true, costPrice: "14500", salePrice: "18500", reorderLevel: "4", openingStock: "25", hsCode: "6910.1000" },
    { code: "SAN-002", barcode: "100002", name: "Wall Hung Basin with Pedestal", category: "Sanitary Ware", brand: "PakCeram", model: "WB-110", unit: "PCS", size: '22"x18"', color: "Ivory", design: "Classic", origin: "Local", featured: true, costPrice: "6800", salePrice: "9200", reorderLevel: "6", openingStock: "40", hsCode: "6910.1000" },
    { code: "SAN-003", barcode: "100003", name: "Imported Vanity Unit Double Drawer", category: "Sanitary Ware", brand: "EuroBath", model: "VN-900", unit: "SET", size: "36 inch", color: "Grey Oak", design: "Premium", origin: "Imported", featured: true, costPrice: "42000", salePrice: "58500", reorderLevel: "2", openingStock: "8", hsCode: "9403.6000" },
    { code: "TIL-001", barcode: "200001", name: "Floor Tile Glossy - Marble Look", category: "Tiles", brand: "Stile", model: "FT-24", unit: "MTR", size: '24"x24"', color: "Bianco White", design: "Marble", origin: "Local", featured: true, costPrice: "2150", salePrice: "2890", reorderLevel: "100", openingStock: "1200", hsCode: "6907.2100" },
    { code: "TIL-002", barcode: "200002", name: "Bathroom Wall Tile Matte", category: "Tiles", brand: "KaramCeram", model: "WT-12", unit: "MTR", size: '12"x24"', color: "Sage Green", design: "Stone", origin: "Local", featured: false, costPrice: "1780", salePrice: "2450", reorderLevel: "80", openingStock: "900", hsCode: "6907.2100" },
    { code: "TIL-003", barcode: "200003", name: "Imported Porcelain Slab - Calacatta", category: "Tiles", brand: "Rovese", model: "PS-120", unit: "MTR", size: '120x60cm', color: "Calacatta Gold", design: "Luxury", origin: "Imported", featured: true, costPrice: "6900", salePrice: "9400", reorderLevel: "30", openingStock: "150", hsCode: "6907.2100" },
    { code: "BRS-001", barcode: "300001", name: "Bib Cock Heavy Brass - Lever", category: "Brass Fittings", brand: "LahoreBrass", model: "BC-500", unit: "PCS", size: '1/2"', color: "Chrome", design: "Lever", origin: "Local", featured: false, costPrice: "1150", salePrice: "1650", reorderLevel: "20", openingStock: "300", hsCode: "8481.8000" },
    { code: "BRS-002", barcode: "300002", name: "Wall Mixer - Hot & Cold", category: "Brass Fittings", brand: "LahoreBrass", model: "WM-800", unit: "PCS", size: '3/4"', color: "Chrome", design: "Square", origin: "Local", featured: true, costPrice: "4800", salePrice: "6900", reorderLevel: "10", openingStock: "85", hsCode: "8481.8000" },
    { code: "BRS-003", barcode: "300003", name: "Imported Rain Shower Set - SS304", category: "Brass Fittings", brand: "EuroBath", model: "RS-10", unit: "SET", size: '10"', color: "Brushed Steel", design: "Rainfall", origin: "Imported", featured: true, costPrice: "16500", salePrice: "22800", reorderLevel: "3", openingStock: "12", hsCode: "8481.8000" },
    { code: "ACC-001", barcode: "400001", name: "PTMT Connection Pipe Pair", category: "Accessories", brand: "Steelline", model: "CP-24", unit: "PAIR", size: '24"', color: "Silver", design: "Braided", origin: "Local", featured: false, costPrice: "320", salePrice: "480", reorderLevel: "50", openingStock: "500", hsCode: "3917.3100" },
    { code: "ACC-002", barcode: "400002", name: "Waste Coupling + Bottle Trap Set", category: "Accessories", brand: "Steelline", model: "WT-01", unit: "SET", size: '1-1/4"', color: "Chrome", design: "Standard", origin: "Local", featured: false, costPrice: "890", salePrice: "1350", reorderLevel: "25", openingStock: "180", hsCode: "7324.9000" },
    { code: "ACC-003", barcode: "400003", name: "Imported Towel Rail + Shelf - Black", category: "Accessories", brand: "EuroBath", model: "TR-BLK", unit: "SET", size: '24"', color: "Matte Black", design: "Minimal", origin: "Imported", featured: false, costPrice: "3400", salePrice: "4950", reorderLevel: "5", openingStock: "3", hsCode: "7324.9000" },
  ];
  for (const it of catalog) await tx.insert(items).values({ ...it, companyId: comp.id, branchId:ho.id, warehouseId: mainWh.id } as never);

  } else {
    await tx.insert(warehouses).values({companyId:comp.id,branchId:ho.id,code:"WH-01",name:"Main Warehouse"});
    await tx.insert(parties).values({type:"customer",name:"Walk-in Customer",companyId:comp.id,branchId:ho.id});
  }
  const admin = (await tx.insert(users).values({ username: "admin", passwordHash: hashPassword(initialAdminPassword), fullName: "Administrator", role: "admin", companyId: comp.id }).returning())[0];
  const cashier = (await tx.insert(users).values({ username: "cashier", passwordHash: hashPassword(initialCashierPassword), fullName: "Counter Cashier", role: "cashier", companyId: comp.id, branchId: ho.id }).returning())[0];
  const menuDefaults: Record<string, { v: boolean; c: boolean; e: boolean }> = {
    dashboard: { v: true, c: false, e: false }, customers: { v: true, c: true, e: true },
    items: { v: true, c: false, e: false }, sales: { v: true, c: true, e: false },
    pos: { v: true, c: true, e: true }, stock: { v: true, c: false, e: false },
  };
  for (const [menuKey, p] of Object.entries(menuDefaults)) await tx.insert(permissions).values({ userId: cashier.id, menuKey, canView: p.v, canCreate: p.c, canEdit: p.e, canDelete: false, canPrint: true, canExport: false });

  // Preloaded Pakistan geography (cities + major areas) for party/recovery masters
  const cityRows = await tx.insert(cities).values(PAK_CITIES.map((c) => ({ name: c.name, province: c.province, companyId: comp.id, branchId: null }))).returning();
  const cityIdByName: Record<string, number> = {};
  for (const r of cityRows) cityIdByName[r.name] = r.id;
  const areaVals: Array<{ cityId: number; name: string; companyId: number; branchId: null }> = [];
  for (const [city, names] of Object.entries(PAK_AREAS)) {
    const cid = cityIdByName[city];
    if (!cid) continue;
    for (const n of names) areaVals.push({ cityId: cid, name: n, companyId: comp.id, branchId: null });
  }
  if (areaVals.length) await tx.insert(areas).values(areaVals);

  await tx.insert(letterheads).values({
    companyId: comp.id, branchId: ho.id, name: "Standard",
    headerText: demo ? "AWAMI ERP\nWholesale & Retail: Sanitary Ware, Tiles, Brass Fittings & Accessories" : comp.name,
    footerText: "Thank you for your business! | Goods once sold will not be returned without receipt within 7 days.", isDefault: true,
  });
}

/* =====================================================================
 * Demo dataset (OPT-IN) — SEED_DEMO_DATA=true
 * ---------------------------------------------------------------------
 * Loads a complete, ready-to-explore demo dataset into a FRESH tenant
 * database: item lookups (brands/categories/colors/units/sizes/designs
 * linked to the catalog items), purchase invoices with bilty/transport,
 * sales invoices, POS cash/card sales, a quotation and a sales order,
 * sales & purchase returns, a stock adjustment, customer/vendor
 * receipts & payments, a pending-cheque receipt, expense/salary
 * vouchers, payment promises and a manual rate revision.
 *
 * Safety properties:
 *  - OFF by default (env-gated) so production tenants are never polluted.
 *  - Refuses to run when the tenant already has any document.
 *  - Idempotent: the document guard makes repeat calls no-ops.
 *  - Every document is posted through the SAME engine as the API
 *    (computeTotals → postStock → syncPurchaseRates →
 *    postFinancialVoucher), so stock ledger, double-entry vouchers,
 *    document sequences, AIT/tax legs and item rate history always
 *    stay consistent with real transactions created from the UI.
 *  - The whole dataset loads in ONE transaction (all or nothing);
 *    ensureSeed catches and logs any failure without blocking login.
 * ===================================================================== */

const DEMO_STOCK_DIR: Record<string, "in" | "out" | "none"> = {
  QUOT: "none", SO: "none", SINV: "out", POS: "out", PO: "none", PINV: "in", SRET: "in", PRET: "out", ADJ: "in",
};
const DEMO_SALES_SIDE = ["QUOT", "SO", "SINV", "POS", "SRET"];
const DEMO_FBR_TYPES = ["SINV", "POS", "SRET"];

export function demoDataEnabled(): boolean {
  const enabled=["1", "true", "yes"].includes(String(process.env.SEED_DEMO_DATA ?? "").trim().toLowerCase());
  const approved=(process.env.SEED_DEMO_TENANTS ?? "").split(",").map(x=>x.trim().toLowerCase());
  return enabled && approved.includes(getCurrentTenantSlug());
}

/** Date n days before today (negative n = future), as YYYY-MM-DD. */
function demoDate(daysAgo: number): string {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

type DemoLineSpec = {
  code: string; qty: number; rate: number;
  discountPct?: number; returnCondition?: string; adjDirection?: "in" | "out";
};

type DemoDocSpec = {
  docType: string; daysAgo: number; party?: string; salesman?: string;
  lines: DemoLineSpec[];
  paymentMode?: string; paidFull?: boolean; paidAmount?: number;
  transport?: number; labor?: number; discountPct?: number; discountLumpsum?: number;
  notes?: string; linkedInvoiceId?: number | null; validUntil?: string;
  biltyNo?: string; biltyDate?: string; driverName?: string; driverPhone?: string;
  status?: string;
};

type DemoVoucherLineSpec = {
  accountCode: string; debit?: number; credit?: number;
  narration: string; partyId?: number | null; chequeNo?: string; chequeDate?: string;
};

type DemoVoucherSpec = {
  voucherType: string; daysAgo: number; party?: string; documentId?: number | null;
  narration: string; lines: DemoVoucherLineSpec[];
  cheque?: { no: string; date: string; amount: number };
};

async function runDemoSeed(tx: DbExecutor): Promise<void> {
  const comps = await tx.select().from(companies);
  const comp = comps.find((c) => c.isDefault) ?? comps[0];
  if (!comp) throw new Error("Demo enrollment missing company");

  // Safety + idempotency: never inject demo transactions into a tenant
  // that already has real documents (and never re-load twice).
  const existingDocs = await tx
    .select({ id: documents.id })
    .from(documents)
    .where(eq(documents.companyId, comp.id))
    .limit(1);
  if (existingDocs.length) throw new Error("Demo enrollment requires an empty document ledger");

  const ho = (await tx.select().from(branches)
    .where(and(eq(branches.companyId, comp.id), eq(branches.code, "HO"))).limit(1))[0];
  const admin = (await tx.select().from(users).where(eq(users.username, "admin")).limit(1))[0];
  const mainWh = (await tx.select().from(warehouses)
    .where(and(eq(warehouses.companyId, comp.id), eq(warehouses.code, "WH-01"))).limit(1))[0];
  if (!ho || !admin || !mainWh) throw new Error("Demo enrollment is missing its required setup");

  // Tax configuration is read once (outside the transaction) exactly like
  // the documents API does, so demo totals match live posting rules.
  const tax = (await tx.select().from(taxSettings).limit(1))[0];
  if (!tax) throw new Error("Missing tax defaults during demo provisioning");

  {
    const pkr = (await tx.select().from(currencies).where(eq(currencies.code, "PKR")).limit(1))[0]
      ?? (await tx.select().from(currencies).limit(1))[0];
    const currencyId = pkr?.id ?? null;

    const itemRows = await tx.select().from(items).where(eq(items.companyId, comp.id));
    const itemByCode = new Map(itemRows.map((i) => [i.code, i]));
    const partyRows = await tx.select().from(parties).where(eq(parties.companyId, comp.id));
    const partyByName = new Map(partyRows.map((p) => [p.name, p]));
    const salesmanRows = await tx.select().from(salesmen).where(eq(salesmen.companyId, comp.id));
    const salesmanByName = new Map(salesmanRows.map((s) => [s.name, s]));

    /* ---- 1. Item lookup masters (brands, categories, colors, units,
     *        sizes, designs) derived from the seeded catalog text, then
     *        linked onto the items via their FK columns. ---- */
    const lookupTables = [
      { table: brands, field: "brand" as const, fk: "brandId" as const },
      { table: categories, field: "category" as const, fk: "categoryId" as const },
      { table: colors, field: "color" as const, fk: "colorId" as const },
      { table: units, field: "unit" as const, fk: "unitId" as const },
      { table: sizes, field: "size" as const, fk: "sizeId" as const },
      { table: designs, field: "design" as const, fk: "designId" as const },
    ];
    const lookupIds = new Map<string, Map<string, number>>();
    for (const lt of lookupTables) {
      const names = [...new Set(itemRows.map((i) => (i[lt.field] ?? "").trim()).filter(Boolean))].sort();
      if (names.length) {
        await tx.insert(lt.table)
          .values(names.map((name, idx) => ({ name, companyId: comp.id, branchId: null, sortOrder: idx })))
          .onConflictDoNothing();
      }
      const rows = await tx.select().from(lt.table).where(eq(lt.table.companyId, comp.id));
      lookupIds.set(lt.field, new Map(rows.map((r) => [r.name, r.id])));
    }
    for (const it of itemRows) {
      const patch: Partial<Record<string, number | null>> = {};
      for (const lt of lookupTables) {
        const text = (it[lt.field] ?? "").trim();
        const id = text ? lookupIds.get(lt.field)?.get(text) : undefined;
        if (id) patch[lt.fk] = id;
      }
      if (Object.keys(patch).length) {
        await tx.update(items).set(patch).where(eq(items.id, it.id));
      }
    }

    /* ---- 2. Document factory — mirrors the documents API create flow
     *        (tax computation, stock posting, purchase-rate sync,
     *        financial voucher, audit) inside the demo transaction. ---- */
    async function createDemoDoc(spec: DemoDocSpec) {
      const docType = spec.docType;
      const isAdj = docType === "ADJ";
      const date = demoDate(spec.daysAgo);
      const party = spec.party ? partyByName.get(spec.party) ?? null : null;

      const rawLines = spec.lines.map((l) => {
        const item = itemByCode.get(l.code);
        return {
          itemId: item?.id ?? null,
          description: item?.name ?? l.code,
          qty: l.qty,
          unit: item?.unit ?? "PCS",
          rate: l.rate,
          discountPct: isAdj ? 0 : (l.discountPct ?? 0),
          returnCondition: l.returnCondition ?? "normal",
          adjDirection: l.adjDirection === "out" ? "out" : "in",
          itemType: "goods" as const,
          taxExempt: isAdj,
          aitSection: isAdj ? "none" : undefined,
        };
      });

      const totals = computeTotals(rawLines, {
        discountPct: isAdj ? 0 : spec.discountPct,
        discountLumpsum: isAdj ? 0 : spec.discountLumpsum,
        defaultSalesTaxRate: num(tax.salesTaxRate),
        buyerRegistered: !!party?.salesTaxRegistered,
        chargeFurtherTax: tax.enableFurtherTax && DEMO_SALES_SIDE.includes(docType),
        furtherTaxRate: num(tax.furtherTaxRate),
        enableAit: tax.enableAit,
        defaultAitSection: tax.defaultAitSection ?? "goods",
        buyerFiler: party?.filerStatus ?? "non_filer",
        aitGoodsFiler: tax.aitGoodsFiler, aitGoodsLate: tax.aitGoodsLate, aitGoodsNon: tax.aitGoodsNon,
        aitServicesFiler: tax.aitServicesFiler, aitServicesLate: tax.aitServicesLate, aitServicesNon: tax.aitServicesNon,
        aitContractFiler: tax.aitContractFiler, aitContractLate: tax.aitContractLate, aitContractNon: tax.aitContractNon,
        transport: isAdj ? 0 : spec.transport,
        labor: isAdj ? 0 : spec.labor,
        allowNegativeGrand: isAdj,
      });
      const lines = totals.lines;
      const paidAmount = isAdj ? 0 : spec.paidFull ? totals.grandTotal : (spec.paidAmount ?? 0);
      const aitSection = (lines.some((l) => l.aitSection !== "none")
        ? lines.find((l) => l.aitSection !== "none")!.aitSection : "none") as string;
      const aitRate = totals.subtotal ? round2((totals.aitAmount / totals.subtotal) * 100) : 0;

      const docNo = await nextDocNo(docType, date, tx);
      const dRows = await tx.insert(documents).values({
        docType, docNo, date,
        partyId: party?.id ?? null,
        warehouseId: mainWh.id,
        salesmanId: isAdj ? null : (spec.salesman ? salesmanByName.get(spec.salesman)?.id ?? null : null),
        currencyId, exchangeRate: "1",
        subtotal: String(totals.subtotal),
        discountPct: String(isAdj ? 0 : (spec.discountPct ?? 0)),
        discountLumpsum: String(isAdj ? 0 : (spec.discountLumpsum ?? 0)),
        salesTax: String(totals.salesTax),
        salesTaxRate: String(isAdj ? 0 : num(tax.salesTaxRate)),
        furtherTax: String(totals.furtherTax),
        furtherTaxRate: String(totals.furtherTax > 0 ? num(tax.furtherTaxRate) : 0),
        incomeTax: String(totals.aitAmount),
        aitRate: String(aitRate), aitAmount: String(totals.aitAmount),
        aitSection, buyerFilerStatus: party?.filerStatus ?? "non_filer",
        transportCharges: String(isAdj ? 0 : (spec.transport ?? 0)),
        laborCharges: String(isAdj ? 0 : (spec.labor ?? 0)),
        grandTotal: String(totals.grandTotal),
        paidAmount: String(paidAmount),
        paymentMode: spec.paymentMode || "credit",
        status: spec.status || (docType === "SO" || docType === "PO" ? "Open" : "Posted"),
        fbrStatus: DEMO_FBR_TYPES.includes(docType) ? "not_synced" : "not_required",
        validUntil: spec.validUntil || null,
        notes: spec.notes || null,
        biltyNo: spec.biltyNo || null,
        biltyDate: spec.biltyDate || null,
        driverName: spec.driverName || null,
        driverPhone: spec.driverPhone || null,
        linkedInvoiceId: spec.linkedInvoiceId ?? null,
        companyId: comp.id, branchId: ho.id, createdBy: admin.id,
      }).returning();
      const doc = dRows[0];

      for (const l of lines) {
        await tx.insert(documentLines).values({
          documentId: doc.id,
          itemId: l.itemId ? Number(l.itemId) : null,
          description: l.description || null,
          qty: String(l.qty),
          unit: l.unit || "PCS",
          rate: String(l.rate),
          discountPct: String(l.discountPct ?? 0),
          discountAmt: String(l.discountAmt),
          amount: String(l.amount),
          adjDirection: l.adjDirection === "out" ? "out" : "in",
          returnCondition: l.returnCondition || "normal",
          itemType: l.itemType,
          salesTaxRate: String(l.salesTaxRate),
          salesTax: String(l.salesTax),
          furtherTaxRate: String(l.furtherTaxRate),
          furtherTax: String(l.furtherTax),
          taxExempt: l.taxExempt,
          aitSection: l.aitSection,
          aitRate: String(l.aitRate),
          aitAmount: String(l.aitAmount),
        });
      }

      await postStock(
        doc.id, docType, date, mainWh.id,
        lines.map((l) => ({
          itemId: l.itemId ? Number(l.itemId) : null,
          qty: num(l.qty), rate: num(l.rate),
          returnCondition: l.returnCondition || "normal",
          adjDirection: l.adjDirection === "out" ? "out" : "in",
        })),
        DEMO_STOCK_DIR[docType] ?? "none",
        `${docType} ${docNo}`, comp.id, ho.id, tx,
      );
      if (docType === "PINV") {
        await syncPurchaseRates(tx, comp.id, ho.id, lines.map((l) => (l.itemId ? Number(l.itemId) : 0)), { id: admin.id, username: admin.username });
      }
      await postFinancialVoucher({
        docId: doc.id, docType, docNo, date, partyId: doc.partyId,
        grandTotal: totals.grandTotal, paidAmount, paymentMode: doc.paymentMode || "credit",
        salesTax: totals.salesTax, furtherTax: totals.furtherTax, aitAmount: totals.aitAmount,
        createdBy: admin.id, companyId: comp.id, branchId: ho.id, currencyId,
      }, tx);
      await audit(admin.id, admin.username, "create", "documents", String(doc.id),
        { docType, docNo, grandTotal: totals.grandTotal, demo: true }, tx);
      return doc;
    }

    /* ---- 3. Standalone voucher factory (receipts, payments, expenses,
     *        pending-cheque receipt) — balanced double-entry. ---- */
    async function createDemoVoucher(spec: DemoVoucherSpec) {
      const date = demoDate(spec.daysAgo);
      const partyId = spec.party ? partyByName.get(spec.party)?.id ?? null : null;
      const totalDebit = round2(spec.lines.reduce((s, l) => s + (l.debit ?? 0), 0));
      const totalCredit = round2(spec.lines.reduce((s, l) => s + (l.credit ?? 0), 0));
      if (Math.abs(totalDebit - totalCredit) > 0.01 || totalDebit <= 0) {
        throw new Error(`Demo voucher ${spec.voucherType} is not balanced (Dr ${totalDebit} / Cr ${totalCredit})`);
      }
      const voucherNo = await nextVoucherNo(spec.voucherType, date, tx);
      const vRows = await tx.insert(vouchers).values({
        voucherType: spec.voucherType, voucherNo, date, narration: spec.narration,
        partyId, documentId: spec.documentId ?? null,
        companyId: comp.id, branchId: ho.id, currencyId, createdBy: admin.id,
        totalDebit: String(totalDebit), totalCredit: String(totalCredit),
        chequeNo: spec.cheque?.no ?? null,
        chequeDate: spec.cheque?.date ?? null,
        chequeAmount: spec.cheque ? String(spec.cheque.amount) : null,
        chequeStatus: spec.cheque ? "pending" : null,
      }).returning();
      const voucher = vRows[0];
      for (const l of spec.lines) {
        const accountId = await accountIdByCode(l.accountCode, tx, comp.id);
        if (!accountId) throw new Error(`Demo voucher ${voucherNo}: missing system account ${l.accountCode}`);
        await tx.insert(voucherLines).values({
          voucherId: voucher.id, accountId,
          debit: String(l.debit ?? 0), credit: String(l.credit ?? 0),
          narration: l.narration, partyId: l.partyId ?? partyId,
          chequeNo: l.chequeNo || null, chequeDate: l.chequeDate || null,
        });
      }
      await audit(admin.id, admin.username, "create", "vouchers", String(voucher.id),
        { voucherType: spec.voucherType, voucherNo, total: totalDebit, demo: true }, tx);
      return voucher;
    }

    /* ---- 4. The demo story (relative dates, so it always looks current):
     *        stock up from three vendors, then sell, return, settle. ---- */
    const pinvPak50 = await createDemoDoc({
      docType: "PINV", daysAgo: 50, party: "Pak Ceramics (Pvt) Ltd", transport: 5000,
      biltyNo: "BLT-8841", biltyDate: demoDate(50), driverName: "Muhammad Akram", driverPhone: "0300-7654321",
      notes: "Demo purchase — floor tiles & basins with transport bilty",
      lines: [
        { code: "TIL-001", qty: 300, rate: 2120 },
        { code: "SAN-002", qty: 15, rate: 6750 },
      ],
    });
    await createDemoDoc({
      docType: "PINV", daysAgo: 42, party: "Lahore Brass Works",
      notes: "Demo purchase — brass fittings restock",
      lines: [
        { code: "BRS-001", qty: 200, rate: 1150 },
        { code: "BRS-002", qty: 40, rate: 4800 },
      ],
    });
    await createDemoDoc({
      docType: "PINV", daysAgo: 35, party: "China Import - Guangzhou Li",
      notes: "Demo import purchase — accessories & vanity units",
      lines: [
        { code: "ACC-001", qty: 300, rate: 320 },
        { code: "ACC-003", qty: 10, rate: 3400 },
        { code: "SAN-003", qty: 4, rate: 42000 },
      ],
    });
    await createDemoDoc({
      docType: "PINV", daysAgo: 20, party: "Pak Ceramics (Pvt) Ltd",
      notes: "Demo purchase — commodes & wall tiles",
      lines: [
        { code: "SAN-001", qty: 12, rate: 14500 },
        { code: "TIL-002", qty: 250, rate: 1780 },
      ],
    });

    await createDemoDoc({
      docType: "QUOT", daysAgo: 28, party: "Royal Builders", salesman: "Rashid Mehmood",
      validUntil: demoDate(-14),
      notes: "Demo quotation — Citi Housing Site A material",
      lines: [
        { code: "SAN-001", qty: 10, rate: 18500 },
        { code: "TIL-001", qty: 250, rate: 2890 },
      ],
    });
    await createDemoDoc({
      docType: "SO", daysAgo: 21, party: "Royal Builders", salesman: "Rashid Mehmood",
      notes: "Demo sales order — delivery in two lots against Site A challan",
      lines: [
        { code: "SAN-002", qty: 20, rate: 9200 },
        { code: "BRS-002", qty: 15, rate: 6900 },
      ],
    });

    const sinvHaji = await createDemoDoc({
      docType: "SINV", daysAgo: 18, party: "Haji Traders", salesman: "Rashid Mehmood",
      notes: "Demo credit sale to Haji Traders",
      lines: [
        { code: "SAN-002", qty: 6, rate: 9200 },
        { code: "BRS-001", qty: 25, rate: 1650, discountPct: 2 },
        { code: "TIL-001", qty: 120, rate: 2890 },
      ],
    });
    await createDemoDoc({
      docType: "POS", daysAgo: 15, party: "Walk-in Customer",
      paymentMode: "cash", paidFull: true,
      notes: "Demo counter cash sale",
      lines: [
        { code: "SAN-001", qty: 1, rate: 18500 },
        { code: "BRS-001", qty: 2, rate: 1650 },
      ],
    });
    await createDemoDoc({
      docType: "SINV", daysAgo: 9, party: "City Sanitary Store", salesman: "Imran Khan",
      notes: "Demo credit sale (further tax applies — unregistered buyer)",
      lines: [
        { code: "TIL-002", qty: 180, rate: 2450 },
        { code: "ACC-002", qty: 30, rate: 1350 },
      ],
    });
    await createDemoDoc({
      docType: "SRET", daysAgo: 7, party: "Haji Traders", salesman: "Rashid Mehmood",
      linkedInvoiceId: sinvHaji.id,
      notes: "Demo sales return — basin received damaged",
      lines: [
        { code: "SAN-002", qty: 1, rate: 9200, returnCondition: "damaged" },
      ],
    });
    await createDemoDoc({
      docType: "PRET", daysAgo: 5, party: "Pak Ceramics (Pvt) Ltd",
      linkedInvoiceId: pinvPak50.id,
      notes: "Demo purchase return — tiles short-delivered / broken lot",
      lines: [
        { code: "TIL-001", qty: 20, rate: 2120 },
      ],
    });
    await createDemoDoc({
      docType: "POS", daysAgo: 3, party: "Online-Customer",
      paymentMode: "card", paidFull: true, salesman: "Bilal Ahmed",
      notes: "Demo online-store card sale",
      lines: [
        { code: "BRS-003", qty: 1, rate: 22800 },
      ],
    });
    await createDemoDoc({
      docType: "ADJ", daysAgo: 2,
      notes: "Demo stock adjustment — showroom breakage out, godown recount in",
      lines: [
        { code: "BRS-002", qty: 2, rate: 4800, adjDirection: "out" },
        { code: "ACC-001", qty: 10, rate: 320, adjDirection: "in" },
      ],
    });

    /* ---- 5. Settlements, cheque, expenses, salaries, advance. ---- */
    const hajiId = partyByName.get("Haji Traders")?.id ?? null;
    const cityId = partyByName.get("City Sanitary Store")?.id ?? null;
    const pakId = partyByName.get("Pak Ceramics (Pvt) Ltd")?.id ?? null;
    const royalId = partyByName.get("Royal Builders")?.id ?? null;

    const crvHaji = await createDemoVoucher({
      voucherType: "CRV", daysAgo: 12, party: "Haji Traders", documentId: sinvHaji.id,
      narration: `Demo cash receipt against ${sinvHaji.docNo}`,
      lines: [
        { accountCode: "1001", debit: 150000, narration: "Cash received from Haji Traders", partyId: hajiId },
        { accountCode: "1100", credit: 150000, narration: "Receivable settled", partyId: hajiId },
      ],
    });
    await createDemoVoucher({
      voucherType: "CRV", daysAgo: 6, party: "City Sanitary Store",
      narration: "Demo cheque received from City Sanitary Store (pending clearance)",
      cheque: { no: "CHQ-55210", date: demoDate(6), amount: 75000 },
      lines: [
        { accountCode: "1110", debit: 75000, narration: "Cheque CHQ-55210 received — pending clearance", partyId: cityId, chequeNo: "CHQ-55210", chequeDate: demoDate(6) },
        { accountCode: "1100", credit: 75000, narration: "Receivable settled on cheque receipt", partyId: cityId },
      ],
    });
    await createDemoVoucher({
      voucherType: "BRV", daysAgo: 4, party: "Royal Builders",
      narration: "Demo bank advance received from Royal Builders",
      lines: [
        { accountCode: "1002", debit: 300000, narration: "Bank received — advance from Royal Builders", partyId: royalId },
        { accountCode: "1100", credit: 300000, narration: "Advance adjusted against receivable", partyId: royalId },
      ],
    });
    await createDemoVoucher({
      voucherType: "CPV", daysAgo: 30, party: "Pak Ceramics (Pvt) Ltd", documentId: pinvPak50.id,
      narration: `Demo bank payment against ${pinvPak50.docNo}`,
      lines: [
        { accountCode: "2001", debit: 200000, narration: "Payable settled — Pak Ceramics", partyId: pakId },
        { accountCode: "1002", credit: 200000, narration: "Paid from Meezan bank account", partyId: pakId },
      ],
    });
    await createDemoVoucher({
      voucherType: "JV", daysAgo: 10,
      narration: "Demo godown loading labor paid in cash",
      lines: [
        { accountCode: "5300", debit: 25000, narration: "Godown loading labor" },
        { accountCode: "1001", credit: 25000, narration: "Cash paid to labor contractor" },
      ],
    });
    await createDemoVoucher({
      voucherType: "BPV", daysAgo: 1,
      narration: "Demo monthly staff salaries paid from bank",
      lines: [
        { accountCode: "5400", debit: 180000, narration: "Staff salaries" },
        { accountCode: "1002", credit: 180000, narration: "Salaries paid via bank" },
      ],
    });

    /* ---- 6. Payment promises (waadas) + a manual sale-rate revision. ---- */
    await tx.insert(paymentPromises).values([
      {
        partyId: hajiId, voucherId: crvHaji.id, direction: "receivable",
        promisedDate: demoDate(-5), amount: "100000",
        note: "Demo waada — Haji Traders balance payment for recent invoices",
        status: "open", companyId: comp.id, branchId: ho.id, createdBy: admin.id,
      },
      {
        partyId: royalId, direction: "receivable",
        promisedDate: demoDate(-10), amount: "250000",
        note: "Demo waada — Royal Builders advance commitment for Site A material",
        status: "open", companyId: comp.id, branchId: ho.id, createdBy: admin.id,
      },
      {
        partyId: pakId, direction: "payable",
        promisedDate: demoDate(-3), amount: "180000",
        note: "Demo waada — payment commitment to Pak Ceramics",
        status: "open", companyId: comp.id, branchId: ho.id, createdBy: admin.id,
      },
    ]);

    const slab = itemByCode.get("TIL-003");
    if (slab) {
      const oldRate = num(slab.salePrice);
      const newRate = 9900;
      await tx.update(items).set({ salePrice: String(newRate) }).where(eq(items.id, slab.id));
      await recordRateChange(tx, {
        itemId: slab.id, companyId: comp.id, branchId: ho.id,
        field: "sale_price", oldRate, newRate,
        source: "manual", createdBy: admin.id, createdByName: admin.username,
      });
    }

    /* ---- 7. Integrity guard: every demo voucher must balance. ---- */
    const unbalanced = await tx.select({ id: vouchers.id }).from(vouchers)
      .where(sql`abs(${vouchers.totalDebit} - ${vouchers.totalCredit}) > 0.01`).limit(1);
    if (unbalanced.length) {
      throw new Error("Demo seed produced an unbalanced voucher — rolling back demo data.");
    }
  }

  console.info("[seed] demo data loaded");
}

/** Explicit enrollment. A populated tenant will never be seeded again. */
export async function provisionTenant(demo=false, executor:DbExecutor=db) {
  if (demo && !demoDataEnabled()) throw new Error("Demo must be explicitly enabled for this tenant");
  const created=await executor.transaction(async tx=>{
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('erp-tenant-provision'))`);
    const lifecycle=(await tx.select().from(tenantLifecycle).limit(1))[0];
    if(lifecycle)return false;
    const present=(await tx.select({id:users.id}).from(users).limit(1))[0];
    if (present) return false;
    const existingData=await tx.execute(sql`SELECT EXISTS(SELECT 1 FROM companies) OR EXISTS(SELECT 1 FROM documents) OR EXISTS(SELECT 1 FROM vouchers) OR EXISTS(SELECT 1 FROM items) OR EXISTS(SELECT 1 FROM parties) OR EXISTS(SELECT 1 FROM accounts) OR EXISTS(SELECT 1 FROM stock_ledger) AS populated`);
    if((existingData.rows[0] as {populated:boolean})?.populated)throw new Error("Partially initialized database. Restore/test a clean copy; do not overwrite existing records.");
    await runSeed(tx,demo);
    await tx.insert(taxSettings).values({});
    const c=(await tx.select().from(companies).where(eq(companies.isDefault,true)).limit(1))[0];
    if (c) await tx.insert(fbrSettings).values({companyId:c.id,businessName:c.name,ntn:c.ntn,strn:c.strn,address:c.address,environment:"sandbox",autoSync:false,isActive:demo});
    if(demo)await runDemoSeed(tx);
    await tx.insert(tenantLifecycle).values({id:1,tenantSlug:getCurrentTenantSlug(),mode:demo?"demo":"live"});
    return true;
  });
  return created;
}
