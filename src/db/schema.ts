import { sql } from "drizzle-orm";
import {
  pgTable,
  serial,
  integer,
  varchar,
  text,
  boolean,
  timestamp,
  numeric,
  date,
  jsonb,
  index,
  uniqueIndex,
  unique,
  check,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

/* ============ Currencies ============ */
export const currencies = pgTable(
  "currencies",
  {
    id: serial("id").primaryKey(),
    code: varchar("code", { length: 10 }).notNull(),
    name: varchar("name", { length: 80 }).notNull(),
    symbol: varchar("symbol", { length: 10 }).notNull().default("Rs"),
    rateToBase: numeric("rate_to_base", { precision: 18, scale: 6 }).notNull().default("1"),
    isBase: boolean("is_base").notNull().default(false),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
    deletedAt: timestamp("deleted_at"),
  },
  (t) => [
    uniqueIndex("currencies_code_uidx").on(t.code),
    check("currencies_rate_chk", sql`${t.rateToBase} >= 0`),
  ]
);

/* ============ Companies ============ */
export const companies = pgTable(
  "companies",
  {
    id: serial("id").primaryKey(),
    name: varchar("name", { length: 160 }).notNull(),
    address: text("address"),
    phone: varchar("phone", { length: 40 }),
    email: varchar("email", { length: 120 }),
    ntn: varchar("ntn", { length: 40 }),
    strn: varchar("strn", { length: 40 }),
    baseCurrencyId: integer("base_currency_id").references(() => currencies.id, { onDelete: "set null" }),
    isDefault: boolean("is_default").notNull().default(false),
    documents: text("documents"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
    deletedAt: timestamp("deleted_at"),
  },
  (t) => [index("companies_currency_idx").on(t.baseCurrencyId)]
);

/* ============ Branches / locations ============ */
export const branches = pgTable(
  "branches",
  {
    id: serial("id").primaryKey(),
    companyId: integer("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    code: varchar("code", { length: 30 }).notNull(),
    name: varchar("name", { length: 140 }).notNull(),
    address: text("address"),
    phone: varchar("phone", { length: 40 }),
    isHeadOffice: boolean("is_head_office").notNull().default(false),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("branches_company_idx").on(t.companyId),
    unique("branches_company_code_uq").on(t.companyId, t.code),
  ]
);

/* ============ Users ============ */
export const users = pgTable(
  "users",
  {
    id: serial("id").primaryKey(),
    username: varchar("username", { length: 60 }).notNull(),
    passwordHash: text("password_hash").notNull(),
    fullName: varchar("full_name", { length: 120 }).notNull(),
    role: varchar("role", { length: 20 }).notNull().default("user"),
    companyId: integer("company_id").references(() => companies.id, { onDelete: "set null" }),
    branchId: integer("branch_id").references(() => branches.id, { onDelete: "set null" }),
    picture: text("picture"),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
    deletedAt: timestamp("deleted_at"),
  },
  (t) => [
    uniqueIndex("users_username_uidx").on(t.username),
    index("users_company_idx").on(t.companyId),
    index("users_branch_idx").on(t.branchId),
    check("users_role_chk", sql`${t.role} in ('admin','manager','cashier','user')`),
  ]
);

/** Server-side session registry. A cookie alone never authorizes access. */
export const authSessions = pgTable("auth_sessions", {
  id: varchar("id", {length: 64}).primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, {onDelete: "cascade"}),
  expiresAt: timestamp("expires_at", {withTimezone: true}).notNull(),
}, t => [index("auth_sessions_user_idx").on(t.userId), index("auth_sessions_expiry_idx").on(t.expiresAt)]);

export const authLoginAttempts = pgTable("auth_login_attempts", {
  key: varchar("key", {length: 128}).primaryKey(),
  count: integer("count").notNull().default(0),
  resetAt: timestamp("reset_at", {withTimezone:true}).notNull(),
}, t => [index("auth_login_attempts_reset_idx").on(t.resetAt)]);

export const attachments = pgTable("attachments", {
  id:varchar("id",{length:80}).primaryKey(),
  userId:integer("user_id").references(()=>users.id,{onDelete:"set null"}),
  companyId:integer("company_id").notNull().references(()=>companies.id,{onDelete:"restrict"}),
  branchId:integer("branch_id").references(()=>branches.id,{onDelete:"restrict"}),
  mime:varchar("mime",{length:120}).notNull(),
  storageKey:text("storage_key").notNull(),
  storageBackend:varchar("storage_backend",{length:12}).notNull(),
  size:integer("size").notNull(),
  createdAt:timestamp("created_at",{withTimezone:true}).notNull().defaultNow(),
},t=>[index("attachments_company_idx").on(t.companyId,t.branchId)]);
/* ============ Permissions (Odoo-like menu rights) ============ */
export const permissions = pgTable(
  "permissions",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    menuKey: varchar("menu_key", { length: 60 }).notNull(),
    canView: boolean("can_view").notNull().default(false),
    canCreate: boolean("can_create").notNull().default(false),
    canEdit: boolean("can_edit").notNull().default(false),
    canDelete: boolean("can_delete").notNull().default(false),
    canPrint: boolean("can_print").notNull().default(false),
    canExport: boolean("can_export").notNull().default(false),
    // Bulk data-transfer rights (CSV import / template download)
    canUpload: boolean("can_upload").notNull().default(false),
    canDownload: boolean("can_download").notNull().default(false),
  },
  (t) => [
    index("permissions_user_idx").on(t.userId),
    unique("permissions_user_menu_uq").on(t.userId, t.menuKey),
  ]
);

/* ============ Salesmen ============ */
export const salesmen = pgTable(
  "salesmen",
  {
    id: serial("id").primaryKey(),
    name: varchar("name", { length: 120 }).notNull(),
    phone: varchar("phone", { length: 40 }),
    area: varchar("area", { length: 120 }),
    commissionRate: numeric("commission_rate", { precision: 8, scale: 3 }).notNull().default("0"),
    joiningDate: date("joining_date"),
    leftDate: date("left_date"),
    leftReason: varchar("left_reason", { length: 200 }),
    companyId: integer("company_id").references(() => companies.id, { onDelete: "set null" }),
    branchId: integer("branch_id").references(() => branches.id, { onDelete: "set null" }),
    active: boolean("active").notNull().default(true),
    // Multiple images per salesman: face photo, CNIC front, CNIC back, resume, etc.
    pictures: text("pictures"),
    documents: text("documents"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
    deletedAt: timestamp("deleted_at"),
  },
  (t) => [
    index("salesmen_name_idx").on(t.name),
    check("salesmen_comm_chk", sql`${t.commissionRate} >= 0`),
  ]
);

/* ============ Chart of Accounts ============ */
export const accounts = pgTable(
  "accounts",
  {
    id: serial("id").primaryKey(),
    code: varchar("code", { length: 30 }).notNull(),
    name: varchar("name", { length: 160 }).notNull(),
    type: varchar("type", { length: 20 }).notNull(),
    parentId: integer("parent_id").references((): AnyPgColumn => accounts.id, { onDelete: "set null" }),
    openingDebit: numeric("opening_debit", { precision: 14, scale: 2 }).notNull().default("0"),
    openingCredit: numeric("opening_credit", { precision: 14, scale: 2 }).notNull().default("0"),
    prevYearDebit: numeric("prev_year_debit", { precision: 14, scale: 2 }).notNull().default("0"),
    prevYearCredit: numeric("prev_year_credit", { precision: 14, scale: 2 }).notNull().default("0"),
    companyId: integer("company_id").references(() => companies.id, { onDelete: "cascade" }),
    branchId: integer("branch_id").references(() => branches.id, { onDelete: "set null" }),
    isSystem: boolean("is_system").notNull().default(false),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
    deletedAt: timestamp("deleted_at"),
  },
  (t) => [
    uniqueIndex("accounts_company_code_uidx").on(t.companyId, t.code),
    index("accounts_company_idx").on(t.companyId),
    index("accounts_branch_idx").on(t.branchId),
    index("accounts_type_idx").on(t.type),
    index("accounts_parent_idx").on(t.parentId),
    check("accounts_type_chk", sql`${t.type} in ('Asset','Liability','Equity','Income','Expense')`),
    check("accounts_od_chk", sql`${t.openingDebit} >= 0`),
    check("accounts_oc_chk", sql`${t.openingCredit} >= 0`),
  ]
);

/* ============ Warehouses ============ */
export const warehouses = pgTable(
  "warehouses",
  {
    id: serial("id").primaryKey(),
    companyId: integer("company_id").references(() => companies.id, { onDelete: "set null" }),
    branchId: integer("branch_id").references(() => branches.id, { onDelete: "set null" }),
    code: varchar("code", { length: 20 }).notNull(),
    name: varchar("name", { length: 120 }).notNull(),
    address: text("address"),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
    deletedAt: timestamp("deleted_at"),
  },
  (t) => [index("warehouses_company_idx").on(t.companyId), index("warehouses_code_idx").on(t.code)]
);

/* ============ Parties (customers & vendors) ============ */
export const parties = pgTable(
  "parties",
  {
    id: serial("id").primaryKey(),
    type: varchar("type", { length: 20 }).notNull(),
    name: varchar("name", { length: 160 }).notNull(),
    nameUrdu: varchar("name_urdu", { length: 200 }),
    cnic: varchar("cnic", { length: 30 }),
    ntn: varchar("ntn", { length: 40 }),
    strn: varchar("strn", { length: 40 }),
    phone: varchar("phone", { length: 40 }),
    mobile: varchar("mobile", { length: 40 }),
    contactPerson: varchar("contact_person", { length: 120 }),
    email: varchar("email", { length: 120 }),
    area: varchar("area", { length: 120 }),
    city: varchar("city", { length: 80 }),
    province: varchar("province", { length: 40 }),
    // PK tax profile — Income Tax Ordinance 2001 (filer / late filer / non-filer)
    filerStatus: varchar("filer_status", { length: 20 }).notNull().default("filer"),
    // Sales Tax Act 1990 — registered person holds a valid STRN
    salesTaxRegistered: boolean("sales_tax_registered").notNull().default(false),
    openingBalance: numeric("opening_balance", { precision: 14, scale: 2 }).notNull().default("0"),
    creditLimit: numeric("credit_limit", { precision: 14, scale: 2 }).notNull().default("0"),
    salesmanId: integer("salesman_id").references(() => salesmen.id, { onDelete: "set null" }),
    companyId: integer("company_id").references(() => companies.id, { onDelete: "set null" }),
    branchId: integer("branch_id").references(() => branches.id, { onDelete: "set null" }),
    active: boolean("active").notNull().default(true),
    contactPic: text("contact_pic"),
    documents: text("documents"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
    deletedAt: timestamp("deleted_at"),
  },
  (t) => [
    index("parties_type_idx").on(t.type),
    index("parties_company_type_name_idx").on(t.companyId,t.type,t.name,t.id),
    index("parties_name_idx").on(t.name),
    index("parties_city_idx").on(t.city),
    index("parties_salesman_idx").on(t.salesmanId),
    index("parties_company_idx").on(t.companyId),
    index("parties_filer_idx").on(t.filerStatus),
    check("parties_type_chk", sql`${t.type} in ('customer','vendor')`),
    check("parties_credit_chk", sql`${t.creditLimit} >= 0`),
    check("parties_filer_chk", sql`${t.filerStatus} in ('filer','late_filer','non_filer')`),
  ]
);

/* ============ Party sites ============ */
export const partySites = pgTable(
  "party_sites",
  {
    id: serial("id").primaryKey(),
    partyId: integer("party_id")
      .notNull()
      .references(() => parties.id, { onDelete: "cascade" }),
    siteName: varchar("site_name", { length: 140 }).notNull(),
    address: text("address"),
    contactPerson: varchar("contact_person", { length: 120 }),
    contactNumber: varchar("contact_number", { length: 40 }),
    creditLimit: numeric("credit_limit", { precision: 14, scale: 2 }).notNull().default("0"),
    isClosed: boolean("is_closed").notNull().default(false),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
    deletedAt: timestamp("deleted_at"),
  },
  (t) => [
    index("party_sites_party_idx").on(t.partyId),
    check("party_sites_credit_chk", sql`${t.creditLimit} >= 0`),
  ]
);

/* ============ Item attribute lookups (Brands / Categories / Colors / Units / Sizes / Designs) ============ */
/* Company-wide master lists (branchId stays null) so item forms can offer
   searchable dropdowns populated from these tables instead of free text.
   Items keep a denormalized text copy alongside the FK for search/reports. */
function lookupTable(name: string) {
  return pgTable(
    name,
    {
      id: serial("id").primaryKey(),
      name: varchar("name", { length: 80 }).notNull(),
      nameUrdu: varchar("name_urdu", { length: 200 }),
      active: boolean("active").notNull().default(true),
      sortOrder: integer("sort_order").notNull().default(0),
      companyId: integer("company_id").references(() => companies.id, { onDelete: "set null" }),
      branchId: integer("branch_id").references(() => branches.id, { onDelete: "set null" }),
      createdAt: timestamp("created_at").notNull().defaultNow(),
      updatedAt: timestamp("updated_at").notNull().defaultNow(),
    },
    (t) => [
      index(`${name}_company_idx`).on(t.companyId),
      unique(`${name}_company_name_uq`).on(t.companyId, t.name),
    ],
  );
}
export const brands = lookupTable("brands");
export const categories = lookupTable("categories");
export const colors = lookupTable("colors");
export const units = lookupTable("units");
export const sizes = lookupTable("sizes");
export const designs = lookupTable("designs");

/* ============ Items (product catalog) ============ */
export const items = pgTable(
  "items",
  {
    id: serial("id").primaryKey(),
    code: varchar("code", { length: 40 }).notNull(),
    barcode: varchar("barcode", { length: 60 }),
    name: varchar("name", { length: 200 }).notNull(),
    nameUrdu: varchar("name_urdu", { length: 200 }),
    category: varchar("category", { length: 80 }).notNull().default("General"),
    brand: varchar("brand", { length: 80 }),
    model: varchar("model", { length: 80 }),
    unit: varchar("unit", { length: 20 }).notNull().default("PCS"),
    size: varchar("size", { length: 60 }),
    color: varchar("color", { length: 60 }),
    design: varchar("design", { length: 80 }),
    brandId: integer("brand_id").references(() => brands.id, { onDelete: "set null" }),
    categoryId: integer("category_id").references(() => categories.id, { onDelete: "set null" }),
    colorId: integer("color_id").references(() => colors.id, { onDelete: "set null" }),
    unitId: integer("unit_id").references(() => units.id, { onDelete: "set null" }),
    sizeId: integer("size_id").references(() => sizes.id, { onDelete: "set null" }),
    designId: integer("design_id").references(() => designs.id, { onDelete: "set null" }),
    origin: varchar("origin", { length: 20 }).notNull().default("Local"),
    featured: boolean("featured").notNull().default(false),
    costPrice: numeric("cost_price", { precision: 14, scale: 2 }).notNull().default("0"),
    salePrice: numeric("sale_price", { precision: 14, scale: 2 }).notNull().default("0"),
    reorderLevel: numeric("reorder_level", { precision: 14, scale: 2 }).notNull().default("0"),
    openingStock: numeric("opening_stock", { precision: 14, scale: 2 }).notNull().default("0"),
    // PK tax classification — Sales Tax Act 1990 schedules
    hsCode: varchar("hs_code", { length: 20 }),
    taxClass: varchar("tax_class", { length: 20 }).notNull().default("standard"),
    taxRate: numeric("tax_rate", { precision: 8, scale: 3 }).notNull().default("18"),
    warehouseId: integer("warehouse_id").references(() => warehouses.id, { onDelete: "set null" }),
    companyId: integer("company_id").references(() => companies.id, { onDelete: "cascade" }),
    branchId: integer("branch_id").references(() => branches.id, { onDelete: "set null" }),
    active: boolean("active").notNull().default(true),
    documents: text("documents"),
    // Multiple product photos (comma-separated URLs) — several angles per item for the storefront
    pictures: text("pictures"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
    deletedAt: timestamp("deleted_at"),
  },
  (t) => [
    uniqueIndex("items_code_uidx").on(t.code),
    index("items_barcode_idx").on(t.barcode),
    index("items_category_idx").on(t.category),
    index("items_brand_idx").on(t.brand),
    index("items_origin_idx").on(t.origin),
    index("items_featured_idx").on(t.featured),
    index("items_name_idx").on(t.name),
    index("items_hscode_idx").on(t.hsCode),
    check("items_origin_chk", sql`${t.origin} in ('Local','Imported')`),
    check("items_cost_chk", sql`${t.costPrice} >= 0`),
    check("items_sale_chk", sql`${t.salePrice} >= 0`),
    check("items_reorder_chk", sql`${t.reorderLevel} >= 0`),
    check("items_taxclass_chk", sql`${t.taxClass} in ('standard','reduced','zero','exempt')`),
    check("items_taxrate_chk", sql`${t.taxRate} >= 0 and ${t.taxRate} <= 100`),
  ]
);

/* ============ Sequences for monthly-resetting auto numbers ============ */
/* ============ Item rate-change history (manual / bulk / purchase-synced) ============ */
export const itemRateHistory = pgTable(
  "item_rate_history",
  {
    id: serial("id").primaryKey(),
    itemId: integer("item_id").notNull().references(() => items.id, { onDelete: "cascade" }),
    companyId: integer("company_id").references(() => companies.id, { onDelete: "set null" }),
    branchId: integer("branch_id").references(() => branches.id, { onDelete: "set null" }),
    field: varchar("field", { length: 20 }).notNull(), // sale_price | cost_price
    oldRate: numeric("old_rate", { precision: 14, scale: 2 }).notNull().default("0"),
    newRate: numeric("new_rate", { precision: 14, scale: 2 }).notNull().default("0"),
    source: varchar("source", { length: 20 }).notNull().default("manual"), // manual | bulk | purchase | item-edit
    sourceDocNo: varchar("source_doc_no", { length: 40 }),
    createdBy: integer("created_by"),
    createdByName: varchar("created_by_name", { length: 80 }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("item_rate_history_item_idx").on(t.itemId),
    index("item_rate_history_company_idx").on(t.companyId),
    check("item_rate_history_field_chk", sql`${t.field} in ('sale_price', 'cost_price')`),
    check("item_rate_history_source_chk", sql`${t.source} in ('manual', 'bulk', 'purchase', 'item-edit')`),
  ],
);

export const sequences = pgTable(
  "sequences",
  {
    id: serial("id").primaryKey(),
    prefix: varchar("prefix", { length: 20 }).notNull(),
    period: varchar("period", { length: 10 }).notNull(),
    lastNo: integer("last_no").notNull().default(0),
  },
  (t) => [unique("sequences_prefix_period_uq").on(t.prefix, t.period), index("sequences_prefix_idx").on(t.prefix)]
);

/* ============ Documents (QUOT/SO/SINV/PO/PINV/SRET/PRET/POS) ============ */
export const documents = pgTable(
  "documents",
  {
    id: serial("id").primaryKey(),
    docType: varchar("doc_type", { length: 10 }).notNull(),
    docNo: varchar("doc_no", { length: 40 }).notNull(),
    date: date("date").notNull(),
    partyId: integer("party_id").references(() => parties.id, { onDelete: "set null" }),
    warehouseId: integer("warehouse_id").references(() => warehouses.id, { onDelete: "set null" }),
    salesmanId: integer("salesman_id").references(() => salesmen.id, { onDelete: "set null" }),
    currencyId: integer("currency_id").references(() => currencies.id, { onDelete: "set null" }),
    exchangeRate: numeric("exchange_rate", { precision: 18, scale: 6 }).notNull().default("1"),
    subtotal: numeric("subtotal", { precision: 14, scale: 2 }).notNull().default("0"),
    discountPct: numeric("discount_pct", { precision: 8, scale: 3 }).notNull().default("0"),
    discountLumpsum: numeric("discount_lumpsum", { precision: 14, scale: 2 }).notNull().default("0"),
    salesTax: numeric("sales_tax", { precision: 14, scale: 2 }).notNull().default("0"),
    salesTaxRate: numeric("sales_tax_rate", { precision: 8, scale: 3 }).notNull().default("18"),
    // Further Tax u/s 3(1A), Sales Tax Act 1990 — supplies to unregistered persons
    furtherTax: numeric("further_tax", { precision: 14, scale: 2 }).notNull().default("0"),
    furtherTaxRate: numeric("further_tax_rate", { precision: 8, scale: 3 }).notNull().default("0"),
    incomeTax: numeric("income_tax", { precision: 14, scale: 2 }).notNull().default("0"),
    // Advance Income Tax (withholding) u/s 153, Income Tax Ordinance 2001 — deducted from payable
    aitRate: numeric("ait_rate", { precision: 8, scale: 3 }).notNull().default("0"),
    aitAmount: numeric("ait_amount", { precision: 14, scale: 2 }).notNull().default("0"),
    aitSection: varchar("ait_section", { length: 20 }).notNull().default("none"),
    buyerFilerStatus: varchar("buyer_filer_status", { length: 20 }),
    transportCharges: numeric("transport_charges", { precision: 14, scale: 2 }).notNull().default("0"),
    laborCharges: numeric("labor_charges", { precision: 14, scale: 2 }).notNull().default("0"),
    grandTotal: numeric("grand_total", { precision: 14, scale: 2 }).notNull().default("0"),
    paidAmount: numeric("paid_amount", { precision: 14, scale: 2 }).notNull().default("0"),
    paymentMode: varchar("payment_mode", { length: 20 }).notNull().default("credit"),
    status: varchar("status", { length: 20 }).notNull().default("Posted"),
    validUntil: date("valid_until"),
    // FBR Digital Invoicing (SRO 709(I)/2025, Rule 150Q) sync state
    fbrStatus: varchar("fbr_status", { length: 20 }).notNull().default("not_synced"),
    fbrInvoiceNo: varchar("fbr_invoice_no", { length: 60 }),
    fbrUsin: varchar("fbr_usin", { length: 60 }),
    fbrSyncedAt: timestamp("fbr_synced_at"),
    fbrQr: text("fbr_qr"),
    convertedFromId: integer("converted_from_id").references((): AnyPgColumn => documents.id, {
      onDelete: "set null",
    }),
    linkedInvoiceId: integer("linked_invoice_id").references((): AnyPgColumn => documents.id, {
      onDelete: "set null",
    }),
    notes: text("notes"),
    documents: text("documents"),
    // Transport record (bilty / lorry receipt): which vehicle document carried
    // the goods, on what date, and which driver — for dispatch/receipt history.
    biltyNo: varchar("bilty_no", { length: 60 }),
    biltyDate: date("bilty_date"),
    driverName: varchar("driver_name", { length: 120 }),
    driverPhone: varchar("driver_phone", { length: 40 }),
    // Captured at invoice level when selling to an unregistered walk-in buyer
    walkinName: varchar("walkin_name", { length: 160 }),
    walkinContact: varchar("walkin_contact", { length: 120 }),
    walkinPhone: varchar("walkin_phone", { length: 40 }),
    walkinAddress: text("walkin_address"),
    walkinCity: varchar("walkin_city", { length: 80 }),
    companyId: integer("company_id").references(() => companies.id, { onDelete: "set null" }),
    branchId: integer("branch_id").references(() => branches.id, { onDelete: "set null" }),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
    deletedAt: timestamp("deleted_at"),
  },
  (t) => [
    uniqueIndex("documents_docno_uidx").on(t.docNo),
    index("documents_doctype_idx").on(t.docType),
    index("documents_scope_type_date_idx").on(t.companyId,t.branchId,t.docType,t.date,t.id),
    index("documents_scope_party_date_idx").on(t.companyId,t.branchId,t.partyId,t.date,t.id),
    index("documents_date_idx").on(t.date),
    index("documents_party_idx").on(t.partyId),
    index("documents_status_idx").on(t.status),
    index("documents_salesman_idx").on(t.salesmanId),
    index("documents_warehouse_idx").on(t.warehouseId),
    index("documents_fbrstatus_idx").on(t.fbrStatus),
    index("documents_fbrno_idx").on(t.fbrInvoiceNo),
    check("documents_type_chk", sql`${t.docType} in ('QUOT','SO','SINV','PO','PINV','SRET','PRET','POS','ADJ')`),
    // No >= 0 check on grand_total: a stock-adjustment (ADJ) note's signed net
    // (stock-in value minus stock-out value) can legitimately be negative.
    // The API enforces grand_total >= 0 for every other document type.
    check("documents_paid_chk", sql`${t.paidAmount} >= 0`),
    check("documents_aitsec_chk", sql`${t.aitSection} in ('none','goods','services','contract')`),
    check("documents_fbr_chk", sql`${t.fbrStatus} in ('not_synced','queued','synced','failed','not_required')`),
    check("documents_filer_chk", sql`${t.buyerFilerStatus} is null or ${t.buyerFilerStatus} in ('filer','late_filer','non_filer')`),
  ]
);

/* ============ Document lines ============ */
export const documentLines = pgTable(
  "document_lines",
  {
    id: serial("id").primaryKey(),
    documentId: integer("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    itemId: integer("item_id").references(() => items.id, { onDelete: "set null" }),
    description: varchar("description", { length: 220 }),
    qty: numeric("qty", { precision: 14, scale: 2 }).notNull().default("0"),
    unit: varchar("unit", { length: 20 }).notNull().default("PCS"),
    rate: numeric("rate", { precision: 14, scale: 2 }).notNull().default("0"),
    discountPct: numeric("discount_pct", { precision: 8, scale: 3 }).notNull().default("0"),
    discountAmt: numeric("discount_amt", { precision: 14, scale: 2 }).notNull().default("0"),
    amount: numeric("amount", { precision: 14, scale: 2 }).notNull().default("0"),
    returnCondition: varchar("return_condition", { length: 20 }).notNull().default("normal"),
    // Stock-adjustment direction for ADJ lines only: 'in' adds stock, 'out' reduces it.
    // Qty/rate/amount stay positive (DB checks); direction selects qtyIn vs qtyOut on the ledger.
    adjDirection: varchar("adj_direction", { length: 10 }).notNull().default("in"),
    // Line-level tax (services vs goods can differ on the same invoice)
    itemType: varchar("item_type", { length: 20 }).notNull().default("goods"),
    salesTaxRate: numeric("sales_tax_rate", { precision: 8, scale: 3 }).notNull().default("18"),
    salesTax: numeric("sales_tax", { precision: 14, scale: 2 }).notNull().default("0"),
    furtherTaxRate: numeric("further_tax_rate", { precision: 8, scale: 3 }).notNull().default("0"),
    furtherTax: numeric("further_tax", { precision: 14, scale: 2 }).notNull().default("0"),
    taxExempt: boolean("tax_exempt").notNull().default(false),
    // Per-line Advance Income Tax withholding u/s 153
    aitSection: varchar("ait_section", { length: 20 }).notNull().default("goods"),
    aitRate: numeric("ait_rate", { precision: 8, scale: 3 }).notNull().default("0"),
    aitAmount: numeric("ait_amount", { precision: 14, scale: 2 }).notNull().default("0"),
    // Partial-delivery tracking: when an order (SO/PO) is converted, each new
    // invoice line points back to the order line it came from, so delivered
    // vs remaining quantities stay exact across many partial invoices.
    sourceLineId: integer("source_line_id").references((): AnyPgColumn => documentLines.id, { onDelete: "set null" }),
  },
  (t) => [
    index("document_lines_doc_idx").on(t.documentId),
    index("document_lines_srcline_idx").on(t.sourceLineId),
    index("document_lines_item_idx").on(t.itemId),
    check("document_lines_qty_chk", sql`${t.qty} >= 0`),
    check("document_lines_rate_chk", sql`${t.rate} >= 0`),
    check("document_lines_amt_chk", sql`${t.amount} >= 0`),
    check("document_lines_cond_chk", sql`${t.returnCondition} in ('normal','damaged','broken')`),
    check("document_lines_adjdir_chk", sql`${t.adjDirection} in ('in','out')`),
    check("document_lines_type_chk", sql`${t.itemType} in ('goods','services')`),
    check("document_lines_aitsec_chk", sql`${t.aitSection} in ('none','goods','services','contract')`),
  ]
);

/* ============ Vouchers ============ */
export const vouchers = pgTable(
  "vouchers",
  {
    id: serial("id").primaryKey(),
    voucherType: varchar("voucher_type", { length: 10 }).notNull(),
    voucherNo: varchar("voucher_no", { length: 40 }).notNull(),
    date: date("date").notNull(),
    narration: text("narration"),
    partyId: integer("party_id").references(() => parties.id, { onDelete: "set null" }),
    documentId: integer("document_id").references(() => documents.id, { onDelete: "set null" }),
    companyId: integer("company_id").references(() => companies.id, { onDelete: "set null" }),
    branchId: integer("branch_id").references(() => branches.id, { onDelete: "set null" }),
    currencyId: integer("currency_id").references(() => currencies.id, { onDelete: "set null" }),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    totalDebit: numeric("total_debit", { precision: 14, scale: 2 }).notNull().default("0"),
    totalCredit: numeric("total_credit", { precision: 14, scale: 2 }).notNull().default("0"),
    // Receipts & Payments flow: 'in' = money in from party (customer receipt / vendor refund),
    // 'out' = money out to party (vendor payment / customer refund). Drives party outstanding.
    flow: varchar("flow", { length: 10 }),
    kind: varchar("kind", { length: 30 }), // receipt | payment | refund
    paymentMode: varchar("payment_mode", { length: 20 }), // cash | bank | cheque
    earlyDiscount: numeric("early_discount", { precision: 14, scale: 2 }).notNull().default("0"),
    discount: numeric("discount", { precision: 14, scale: 2 }).notNull().default("0"),
    // Cheque instrument (received or issued). Pending cheques sit in 1110/1115 and do NOT
    // count toward party settlement until cleared by an authorized user.
    chequeNo: varchar("cheque_no", { length: 60 }),
    chequeDate: date("cheque_date"),
    chequeAmount: numeric("cheque_amount", { precision: 14, scale: 2 }),
    chequeStatus: varchar("cheque_status", { length: 20 }), // pending | cleared | bounced
    clearedBy: integer("cleared_by").references(() => users.id, { onDelete: "set null" }),
    clearedAt: timestamp("cleared_at"),
    clearedDate: date("cleared_date"),
    status: varchar("status", { length: 20 }).notNull().default("Posted"),
    documents: text("documents"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
    deletedAt: timestamp("deleted_at"),
  },
  (t) => [
    uniqueIndex("vouchers_no_uidx").on(t.voucherNo),
    index("vouchers_type_idx").on(t.voucherType),
    index("vouchers_scope_party_date_idx").on(t.companyId,t.branchId,t.partyId,t.date,t.id),
    index("vouchers_date_idx").on(t.date),
    index("vouchers_party_idx").on(t.partyId),
    index("vouchers_company_idx").on(t.companyId),
    index("vouchers_branch_idx").on(t.branchId),
    index("vouchers_doc_idx").on(t.documentId),
    check(
      "vouchers_type_chk",
      sql`${t.voucherType} in ('JV','BRV','BPV','CRV','CPV','ADJ','SINV','PINV','POS')`
    ),
    check("vouchers_status_chk", sql`${t.status} in ('Posted','Cancelled')`),
    check("vouchers_flow_chk", sql`${t.flow} is null or ${t.flow} in ('in','out')`),
    check("vouchers_chq_chk", sql`${t.chequeStatus} is null or ${t.chequeStatus} in ('pending','cleared','bounced')`),
    check("vouchers_early_chk", sql`${t.earlyDiscount} >= 0`),
    check("vouchers_disc_chk", sql`${t.discount} >= 0`),
    check("vouchers_dr_chk", sql`${t.totalDebit} >= 0`),
    check("vouchers_cr_chk", sql`${t.totalCredit} >= 0`),
  ]
);

/* ============ Voucher lines ============ */
export const voucherLines = pgTable(
  "voucher_lines",
  {
    id: serial("id").primaryKey(),
    voucherId: integer("voucher_id")
      .notNull()
      .references(() => vouchers.id, { onDelete: "cascade" }),
    accountId: integer("account_id").references(() => accounts.id, { onDelete: "restrict" }),
    debit: numeric("debit", { precision: 14, scale: 2 }).notNull().default("0"),
    credit: numeric("credit", { precision: 14, scale: 2 }).notNull().default("0"),
    narration: varchar("narration", { length: 220 }),
    partyId: integer("party_id").references(() => parties.id, { onDelete: "set null" }),
    analyticalDistribution: text("analytical_distribution"),
    chequeNo: varchar("cheque_no", { length: 40 }),
    chequeDate: date("cheque_date"),
  },
  (t) => [
    index("voucher_lines_voucher_idx").on(t.voucherId),
    index("voucher_lines_account_idx").on(t.accountId),
    index("voucher_lines_party_idx").on(t.partyId),
    check("voucher_lines_dr_chk", sql`${t.debit} >= 0`),
    check("voucher_lines_cr_chk", sql`${t.credit} >= 0`),
  ]
);

/* ============ Payment promises (customer waada / our waada to vendor) ============ */
export const paymentPromises = pgTable(
  "payment_promises",
  {
    id: serial("id").primaryKey(),
    partyId: integer("party_id").references(() => parties.id, { onDelete: "set null" }),
    voucherId: integer("voucher_id").references(() => vouchers.id, { onDelete: "set null" }),
    // 'receivable' = customer promised to pay us the balance; 'payable' = we promised the vendor
    direction: varchar("direction", { length: 20 }).notNull(),
    promisedDate: date("promised_date").notNull(),
    amount: numeric("amount", { precision: 14, scale: 2 }),
    note: text("note"),
    status: varchar("status", { length: 20 }).notNull().default("open"),
    previousPromiseId: integer("previous_promise_id").references((): AnyPgColumn => paymentPromises.id, { onDelete: "set null" }),
    rescheduleReason: text("reschedule_reason"),
    fulfilledAt: timestamp("fulfilled_at"),
    companyId: integer("company_id").references(() => companies.id, { onDelete: "set null" }),
    branchId: integer("branch_id").references(() => branches.id, { onDelete: "set null" }),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("promises_party_idx").on(t.partyId),
    index("promises_date_idx").on(t.promisedDate),
    index("promises_status_idx").on(t.status),
    check("promises_dir_chk", sql`${t.direction} in ('receivable','payable')`),
    check("promises_status_chk", sql`${t.status} in ('open','fulfilled','rescheduled','cancelled')`),
  ],
);

/* ============ Salesman recovery: weekly area/day schedule ============ */
export const recoverySchedules = pgTable(
  "recovery_schedules",
  {
    id: serial("id").primaryKey(),
    salesmanId: integer("salesman_id").references(() => salesmen.id, { onDelete: "cascade" }),
    // JS weekday convention: 0 = Sunday ... 6 = Saturday
    weekday: integer("weekday").notNull(),
    area: varchar("area", { length: 160 }),
    city: varchar("city", { length: 120 }),
    note: text("note"),
    companyId: integer("company_id").references(() => companies.id, { onDelete: "set null" }),
    branchId: integer("branch_id").references(() => branches.id, { onDelete: "set null" }),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("recsched_salesman_idx").on(t.salesmanId),
    index("recsched_weekday_idx").on(t.weekday),
    check("recsched_weekday_chk", sql`${t.weekday} >= 0 and ${t.weekday} <= 6`),
  ],
);

/* ============ Salesman recovery day sheets (one visit day = one sheet) ============ */
export const recoverySheets = pgTable(
  "recovery_sheets",
  {
    id: serial("id").primaryKey(),
    salesmanId: integer("salesman_id").references(() => salesmen.id, { onDelete: "set null" }),
    date: date("date").notNull(),
    area: varchar("area", { length: 160 }),
    city: varchar("city", { length: 120 }),
    targetAmount: numeric("target_amount", { precision: 14, scale: 2 }).notNull().default("0"),
    collectedAmount: numeric("collected_amount", { precision: 14, scale: 2 }).notNull().default("0"),
    promiseCount: integer("promise_count").notNull().default(0),
    entryCount: integer("entry_count").notNull().default(0),
    companyId: integer("company_id").references(() => companies.id, { onDelete: "set null" }),
    branchId: integer("branch_id").references(() => branches.id, { onDelete: "set null" }),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("recsheet_salesman_idx").on(t.salesmanId),
    index("recsheet_date_idx").on(t.date),
  ],
);

export const recoveryEntries = pgTable(
  "recovery_entries",
  {
    id: serial("id").primaryKey(),
    sheetId: integer("sheet_id").notNull().references(() => recoverySheets.id, { onDelete: "cascade" }),
    partyId: integer("party_id").references(() => parties.id, { onDelete: "set null" }),
    collectedAmount: numeric("collected_amount", { precision: 14, scale: 2 }).notNull().default("0"),
    promiseDate: date("promise_date"),
    promiseAmount: numeric("promise_amount", { precision: 14, scale: 2 }),
    voucherId: integer("voucher_id").references(() => vouchers.id, { onDelete: "set null" }),
    promiseId: integer("promise_id").references(() => paymentPromises.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("recentry_sheet_idx").on(t.sheetId),
    index("recentry_party_idx").on(t.partyId),
  ],
);

/* ============ Geography: cities & areas (party/recovery masters) ============ */
export const cities = pgTable(
  "cities",
  {
    id: serial("id").primaryKey(),
    name: varchar("name", { length: 120 }).notNull(),
    province: varchar("province", { length: 60 }),
    active: boolean("active").notNull().default(true),
    companyId: integer("company_id").references(() => companies.id, { onDelete: "set null" }),
    branchId: integer("branch_id").references(() => branches.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("cities_company_idx").on(t.companyId),
    unique("cities_company_name_uq").on(t.companyId, t.name),
  ],
);

export const areas = pgTable(
  "areas",
  {
    id: serial("id").primaryKey(),
    cityId: integer("city_id").notNull().references(() => cities.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 160 }).notNull(),
    active: boolean("active").notNull().default(true),
    companyId: integer("company_id").references(() => companies.id, { onDelete: "set null" }),
    branchId: integer("branch_id").references(() => branches.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("areas_city_idx").on(t.cityId),
    unique("areas_city_name_uq").on(t.cityId, t.name),
  ],
);

/* ============ Stock ledger (RESTRICT on item_id) ============ */
export const stockLedger = pgTable(
  "stock_ledger",
  {
    id: serial("id").primaryKey(),
    date: date("date").notNull(),
    itemId: integer("item_id").references(() => items.id, { onDelete: "restrict" }),
    warehouseId: integer("warehouse_id").references(() => warehouses.id, { onDelete: "set null" }),
    companyId: integer("company_id").references(() => companies.id, { onDelete: "set null" }),
    branchId: integer("branch_id").references(() => branches.id, { onDelete: "set null" }),
    qtyIn: numeric("qty_in", { precision: 14, scale: 2 }).notNull().default("0"),
    qtyOut: numeric("qty_out", { precision: 14, scale: 2 }).notNull().default("0"),
    rate: numeric("rate", { precision: 14, scale: 2 }).notNull().default("0"),
    docType: varchar("doc_type", { length: 10 }).notNull().default("ADJ"),
    documentId: integer("document_id").references(() => documents.id, { onDelete: "set null" }),
    narration: varchar("narration", { length: 220 }),
    // Return quality on that movement — condition is a LINE attribute, so it must live on the ledger row
    returnCondition: varchar("return_condition", { length: 20 }).notNull().default("normal"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("stock_ledger_item_idx").on(t.itemId),
    index("stock_scope_item_warehouse_date_idx").on(t.companyId,t.branchId,t.itemId,t.warehouseId,t.date,t.id),
    index("stock_ledger_date_idx").on(t.date),
    index("stock_ledger_doctype_idx").on(t.docType),
    index("stock_ledger_doc_idx").on(t.documentId),
    index("stock_ledger_wh_idx").on(t.warehouseId),
    index("stock_ledger_cond_idx").on(t.returnCondition),
    check("stock_ledger_in_chk", sql`${t.qtyIn} >= 0`),
    check("stock_ledger_out_chk", sql`${t.qtyOut} >= 0`),
    check("stock_ledger_cond_chk", sql`${t.returnCondition} in ('normal','damaged','broken')`),
  ]
);

/* ============ Incentives ============ */
export const incentives = pgTable(
  "incentives",
  {
    id: serial("id").primaryKey(),
    date: date("date").notNull(),
    kind: varchar("kind", { length: 20 }).notNull(),
    companyId: integer("company_id").references(() => companies.id, { onDelete: "set null" }),
    branchId: integer("branch_id").references(() => branches.id, { onDelete: "set null" }),
    partyId: integer("party_id").references(() => parties.id, { onDelete: "set null" }),
    documentId: integer("document_id").references(() => documents.id, { onDelete: "set null" }),
    amount: numeric("amount", { precision: 14, scale: 2 }).notNull().default("0"),
    narration: text("narration"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("incentives_party_idx").on(t.partyId),
    index("incentives_date_idx").on(t.date),
    check("incentives_kind_chk", sql`${t.kind} in ('given','received')`),
    check("incentives_amt_chk", sql`${t.amount} >= 0`),
  ]
);

/* ============ Letterheads ============ */
export const letterheads = pgTable(
  "letterheads",
  {
    id: serial("id").primaryKey(),
    companyId: integer("company_id").references(() => companies.id, { onDelete: "cascade" }),
    branchId: integer("branch_id").references(() => branches.id, { onDelete: "set null" }),
    name: varchar("name", { length: 120 }).notNull(),
    headerText: text("header_text"),
    footerText: text("footer_text"),
    // Branded artwork bands printed above the body and below the footer text
    headerImage: text("header_image"),
    footerImage: text("footer_image"),
    isDefault: boolean("is_default").notNull().default(false),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("letterheads_company_idx").on(t.companyId), index("letterheads_branch_idx").on(t.branchId)]
);

/* ============ PK Tax settings (single row, id=1) ============ */
export const taxSettings = pgTable(
  "tax_settings",
  {
    id: serial("id").primaryKey(),
    // Sales Tax Act 1990 — standard rate (s.3)
    salesTaxRate: numeric("sales_tax_rate", { precision: 8, scale: 3 }).notNull().default("18"),
    enableSalesTax: boolean("enable_sales_tax").notNull().default(true),
    // Further Tax u/s 3(1A) on supplies to unregistered persons
    furtherTaxRate: numeric("further_tax_rate", { precision: 8, scale: 3 }).notNull().default("4"),
    enableFurtherTax: boolean("enable_further_tax").notNull().default(true),
    // AIT withholding u/s 153, Income Tax Ordinance 2001 — filer / late filer / non-filer
    aitGoodsFiler: numeric("ait_goods_filer", { precision: 8, scale: 3 }).notNull().default("4.5"),
    aitGoodsLate: numeric("ait_goods_late", { precision: 8, scale: 3 }).notNull().default("7"),
    aitGoodsNon: numeric("ait_goods_non", { precision: 8, scale: 3 }).notNull().default("9"),
    aitServicesFiler: numeric("ait_services_filer", { precision: 8, scale: 3 }).notNull().default("9"),
    aitServicesLate: numeric("ait_services_late", { precision: 8, scale: 3 }).notNull().default("12"),
    aitServicesNon: numeric("ait_services_non", { precision: 8, scale: 3 }).notNull().default("18"),
    aitContractFiler: numeric("ait_contract_filer", { precision: 8, scale: 3 }).notNull().default("7.5"),
    aitContractLate: numeric("ait_contract_late", { precision: 8, scale: 3 }).notNull().default("10"),
    aitContractNon: numeric("ait_contract_non", { precision: 8, scale: 3 }).notNull().default("15"),
    defaultAitSection: varchar("default_ait_section", { length: 20 }).notNull().default("goods"),
    enableAit: boolean("enable_ait").notNull().default(true),
    // Strict mode blocks saving taxable invoices without valid seller STRN/NTN
    strictValidation: boolean("strict_validation").notNull().default(false),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [check("tax_default_sec_chk", sql`${t.defaultAitSection} in ('none','goods','services','contract')`)]
);

/* ============ FBR Digital Invoicing settings (single row, id=1) ============ */
export const fbrSettings = pgTable(
  "fbr_settings",
  {
    id: serial("id").primaryKey(),
    companyId: integer("company_id").references(() => companies.id, { onDelete: "set null" }),
    branchId: integer("branch_id").references(() => branches.id, { onDelete: "set null" }),
    businessName: varchar("business_name", { length: 160 }),
    ntn: varchar("ntn", { length: 40 }),
    strn: varchar("strn", { length: 40 }),
    province: varchar("province", { length: 40 }).notNull().default("Punjab"),
    address: text("address"),
    environment: varchar("environment", { length: 20 }).notNull().default("sandbox"),
    posId: varchar("pos_id", { length: 40 }).notNull().default("POS-01"),
    usinPrefix: varchar("usin_prefix", { length: 20 }).notNull().default("USIN"),
    autoSync: boolean("auto_sync").notNull().default(false),
    // PRAL/IRIS API token (stored server-side; real token goes here in production)
    apiToken: text("api_token"),
    isActive: boolean("is_active").notNull().default(true),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("fbr_settings_company_idx").on(t.companyId),
    index("fbr_settings_branch_idx").on(t.branchId),
    check("fbr_env_chk", sql`${t.environment} in ('sandbox','production')`),
  ]
);

/* ============ FBR sync log (one row per attempt) ============ */
export const fbrLogs = pgTable(
  "fbr_logs",
  {
    id: serial("id").primaryKey(),
    documentId: integer("document_id").references(() => documents.id, { onDelete: "set null" }),
    usin: varchar("usin", { length: 60 }),
    fbrInvoiceNo: varchar("fbr_invoice_no", { length: 60 }),
    status: varchar("status", { length: 20 }).notNull().default("failed"),
    requestPayload: jsonb("request_payload"),
    responsePayload: jsonb("response_payload"),
    error: text("error"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("fbr_logs_doc_idx").on(t.documentId),
    index("fbr_logs_status_idx").on(t.status),
    check("fbr_logs_status_chk", sql`${t.status} in ('synced','failed')`),
  ]
);

/* ============ Audit log ============ */
export const auditLog = pgTable(
  "audit_log",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
    companyId: integer("company_id").references(() => companies.id, { onDelete: "set null" }),
    branchId: integer("branch_id").references(() => branches.id, { onDelete: "set null" }),
    username: varchar("username", { length: 60 }),
    action: varchar("action", { length: 30 }).notNull(),
    tableName: varchar("table_name", { length: 60 }),
    recordId: varchar("record_id", { length: 60 }),
    payload: jsonb("payload"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("audit_log_user_idx").on(t.userId),
    index("audit_log_action_idx").on(t.action),
    index("audit_log_table_idx").on(t.tableName),
  ]
);

export type User = typeof users.$inferSelect;
export type Party = typeof parties.$inferSelect;
export type Item = typeof items.$inferSelect;
export type Document = typeof documents.$inferSelect;
export type TaxSettings = typeof taxSettings.$inferSelect;
export type FbrSettings = typeof fbrSettings.$inferSelect;

/** Durable, tenant-local receipt for each financial import; prevents re-posting on retries. */
export const importReferences = pgTable("import_references", {
  id: serial("id").primaryKey(),
  companyId: integer("company_id").notNull().references(() => companies.id, {onDelete:"restrict"}),
  branchId: integer("branch_id").notNull().references(() => branches.id, {onDelete:"restrict"}),
  entity: varchar("entity",{length:24}).notNull(),
  externalRef: varchar("external_ref",{length:120}).notNull(),
  fingerprint: varchar("fingerprint",{length:64}).notNull(),
  sourceNo: varchar("source_no",{length:120}),
  localNo: varchar("local_no",{length:40}),
  userId: integer("user_id").references(() => users.id,{onDelete:"set null"}),
  createdAt: timestamp("created_at",{withTimezone:true}).notNull().defaultNow(),
}, t=>[uniqueIndex("import_reference_scope_uidx").on(t.companyId,t.branchId,t.entity,t.externalRef)]);

/** A tenant must have been enrolled as demo at initial provisioning to be eligible for one-way activation. */
export const tenantLifecycle = pgTable("tenant_lifecycle", {
  id: integer("id").primaryKey().default(1),
  tenantSlug: varchar("tenant_slug",{length:63}).notNull(),
  mode: varchar("mode",{length:12}).notNull(),
  createdAt: timestamp("created_at",{withTimezone:true}).notNull().defaultNow(),
  activatedAt: timestamp("activated_at",{withTimezone:true}),
  activatedBy: integer("activated_by").references(()=>users.id,{onDelete:"set null"}),
  activationSummary: jsonb("activation_summary"),
}, t=>[check("tenant_lifecycle_singleton_chk",sql`${t.id}=1`),check("tenant_lifecycle_mode_chk",sql`${t.mode} in ('demo','live')`)]);
