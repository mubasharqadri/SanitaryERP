"use client";
import { exportHtmlXlsx } from "@/lib/excel-export";
import { useEffect, useMemo, useRef, useState } from "react";
import { api, useApi, PageHead, Btn, Table, Badge, Modal, money, FbrStatusBadge, useToast, MultiFileUploader, SearchSelect, usePrintContext, type PrintContext, type SearchOption, withTenantFileName } from "@/components/erp";
import { amountInWords } from "@/lib/utils";
import { isAdvanceSale, requestedStock, stockShortage, shortageMessage } from "@/lib/stock-shortage";
import { defaultAitSection, hasDocumentLineIdentity, requiresStockWarehouse } from "@/lib/document-validation";

const num = (v: unknown) => (v === null || v === undefined || v === "" ? 0 : Number(v) || 0);

/* Compact one-view editor styles: fields are marked by a single bottom line
   instead of a full box, so a whole document fits on one screen. */
const lblCls = "block text-[10px] font-semibold uppercase tracking-wide text-slate-500";
const fldCls = "w-full border-0 border-b border-slate-300 bg-transparent px-1 py-1 text-[13px] leading-5 text-slate-900 outline-none hover:border-slate-400 focus:border-indigo-600";
const cellCls = "w-full border-0 border-b border-transparent bg-transparent px-1 py-1 text-[13px] leading-5 text-slate-900 outline-none hover:border-slate-300 focus:border-indigo-600";
const cellNumCls = "w-full border-0 border-b border-transparent bg-transparent px-1 py-0.5 text-right text-[13px] leading-5 text-slate-900 outline-none hover:border-slate-300 focus:border-indigo-600";

export type Doc = {
  id: number; docType: string; docNo: string; date: string; partyId: number | null;
  warehouseId: number | null; salesmanId: number | null; subtotal: string; discountPct: string;
  discountLumpsum: string; salesTax: string; salesTaxRate: string; furtherTax: string; furtherTaxRate: string;
  incomeTax: string; aitRate: string; aitAmount: string; aitSection: string; buyerFilerStatus: string | null;
  transportCharges: string; laborCharges: string; grandTotal: string; paidAmount: string; paymentMode: string;
  status: string; validUntil: string | null; notes: string | null; documents: string | null;
  linkedInvoiceId: number | null;
  biltyNo: string | null; biltyDate: string | null; driverName: string | null; driverPhone: string | null;
  walkinName: string | null; walkinContact: string | null; walkinPhone: string | null;
  walkinAddress: string | null; walkinCity: string | null;
  fbrStatus: string; fbrInvoiceNo: string | null; fbrUsin: string | null; fbrSyncedAt: string | null; fbrQr: string | null;
};
type DocLine = {
  id?: number;
  itemId?: number | null; description?: string; qty: number; unit?: string; rate: number;
  discountPct?: number; discountAmt?: number; amount?: number; returnCondition?: string;
  itemType?: string; taxExempt?: boolean; salesTaxRate?: number | string; salesTax?: number;
  furtherTaxRate?: number | string; furtherTax?: number;
  aitSection?: string; aitRate?: number | string; aitAmount?: number; adjDirection?: string;
};
type PrintLine = { itemId?: number | null; description?: string | null; qty: number; rate: number; amount: number; discountPct?: number; discountAmt?: number;
  salesTaxRate?: number | string; salesTax?: number; taxExempt?: boolean; aitAmount?: number; unit?: string; adjDirection?: string };
type Party = { id: number; name: string; nameUrdu?: string | null; filerStatus: string; salesTaxRegistered: boolean; ntn: string | null; strn: string | null; cnic: string | null; contactPerson?: string | null; contactPic?: string | null; city?: string | null; area?: string | null; phone?: string | null; mobile?: string | null; email?: string | null; province?: string | null };
type TaxSettings = {
  salesTaxRate: string; enableSalesTax: boolean; furtherTaxRate: string; enableFurtherTax: boolean;
  aitGoodsFiler: string; aitGoodsLate: string; aitGoodsNon: string;
  aitServicesFiler: string; aitServicesLate: string; aitServicesNon: string;
  aitContractFiler: string; aitContractLate: string; aitContractNon: string;
  defaultAitSection: string; enableAit: boolean;
};

const PARTY_TYPE: Record<string, string> = { QUOT: "customer", SO: "customer", SINV: "customer", POS: "customer", SRET: "customer", PO: "vendor", PINV: "vendor", PRET: "vendor" };
const CONVERT: Record<string, { target: string; label: string }> = {
  QUOT: { target: "SINV", label: "➔ Sales Invoice" },
  SO: { target: "SINV", label: "➔ Sales Invoice" },
  PO: { target: "PINV", label: "➔ Purchase Invoice" },
};
const FBR_TYPES = ["SINV", "POS", "SRET"];
const SALES_SIDE = ["QUOT", "SO", "SINV", "POS", "SRET"];

function aitRate(tax: TaxSettings | undefined, section: string, filer: string): number {
  if (!tax || section === "none") return 0;
  const f = filer === "filer" ? "Filer" : filer === "late_filer" ? "Late" : "Non";
  const key = `ait${section === "goods" ? "Goods" : section === "services" ? "Services" : "Contract"}${f}` as keyof TaxSettings;
  return Number(tax[key] ?? 0);
}

const FILER_BADGE: Record<string, string> = { filer: "Filer ✓", late_filer: "Late Filer", non_filer: "Non-Filer" };
const DOC_PRINT_TITLE: Record<string, string> = {
  SINV: "INVOICE", POS: "CASH INVOICE", SRET: "SALES RETURN", PRET: "PURCHASE RETURN",
  PINV: "PURCHASE INVOICE", QUOT: "QUOTATION", SO: "SALES ORDER", PO: "PURCHASE ORDER", ADJ: "ADJUSTMENT NOTE",
};

export function DocManager({ docType, title, icon, showConvert = true }: { docType: string; title: string; icon: string; showConvert?: boolean }) {
  const { data, loading, reload } = useApi<{ documents: Doc[] }>(`/api/documents?type=${docType}`);
  const { data: partyData } = useApi<{ parties: Party[] }>(docType === "ADJ" ? null : `/api/parties?type=${PARTY_TYPE[docType] ?? "customer"}`);
  const { data: itemData, error: itemsError, loading: itemsLoading, reload: reloadItems } = useApi<{ items: Array<{ id: number; code: string; name: string; nameUrdu?: string | null; salePrice: string; costPrice: string; unit: string; stock: number; pictures: string | null }> }>("/api/items");
  const { data: whData } = useApi<{ rows: Array<{ id: number; name: string }> }>("/api/admin?entity=warehouses");
  const { data: smData } = useApi<{ rows: Array<{ id: number; name: string }> }>("/api/admin?entity=salesmen");
  const { data: taxData } = useApi<{ settings: TaxSettings }>("/api/tax");
  const { data: coData } = useApi<{ rows: Array<{ id: number; name: string; ntn: string | null; strn: string | null; isDefault: boolean }> }>("/api/admin?entity=companies");
  
  // Dynamic lookup of parent documents for return linking
  const parentType = docType === "SRET" ? "SINV,POS" : "PINV";
  const { data: invoiceLookup } = useApi<{ documents: Doc[] }>(docType === "SRET" || docType === "PRET" ? `/api/documents?type=${parentType}` : null);

  const [show, setShow] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);
  const [view, setView] = useState<{ document: Doc; lines: DocLine[]; delivery?: { lines: Array<{ lineId: number; description: string | null; ordered: number; delivered: number; remaining: number }>; invoices: Array<{ id: number; docNo: string; docType: string; date: string; grandTotal: string }> } } | null>(null);
  const [viewQ, setViewQ] = useState("");
  const [viewKind, setViewKind] = useState<"doc" | "challan">("doc");
  const [printFmt, setPrintFmt] = useState<"A4" | "A5" | "Thermal">("A4");
  const [syncing, setSyncing] = useState<number | null>(null);
  const [h, setH] = useState({ partyId: "", warehouseId: "", salesmanId: "", date: new Date().toISOString().slice(0, 10), discountPct: 0, discountLumpsum: 0, salesTaxRate: "", taxExempt: false, chargeFurtherTax: true, aitSection: "", aitRateOverride: "", buyerFilerStatus: "", transportCharges: 0, laborCharges: 0, paidAmount: 0, paymentMode: "credit", validUntil: "", notes: "", documents: "", linkedInvoiceId: "", walkinName: "", walkinContact: "", walkinPhone: "", walkinAddress: "", walkinCity: "", biltyNo: "", biltyDate: "", driverName: "", driverPhone: "" });
  const [lines, setLines] = useState<DocLine[]>([]);
  // Original per-item quantities when editing (stock was already deducted for them)
  const [origQty, setOrigQty] = useState<Record<number, number>>({});
  const [origWarehouse, setOrigWarehouse] = useState<number | null>(null);
  const { msg, setMsg, toast } = useToast();
  const set = (k: string, v: string | number | boolean) => setH((x) => ({ ...x, [k]: v }));

  const tax = taxData?.settings;
  const isAdj = docType === "ADJ";
  const isPurchase = docType === "PO" || docType === "PINV" || docType === "PRET";
  const party = (partyData?.parties ?? []).find((p) => String(p.id) === h.partyId) ?? null;
  const filer: string = h.buyerFilerStatus || party?.filerStatus || "non_filer";
  const aitSection = defaultAitSection(h.aitSection, tax?.defaultAitSection);
  const stRate = h.taxExempt ? 0 : (h.salesTaxRate !== "" ? Number(h.salesTaxRate) : Number(tax?.salesTaxRate ?? 18));

  // Filter linked invoice candidates to only those matching current party
  const filteredInvoices = (invoiceLookup?.documents ?? []).filter((d) => !h.partyId || String(d.partyId) === h.partyId);

  // Per-line tax preview (mirrors the server exactly)
  const buyerRegistered = !!party?.salesTaxRegistered;
  const ftAllowed = !!tax?.enableFurtherTax && h.chargeFurtherTax && SALES_SIDE.includes(docType) && !buyerRegistered;
  const globalRate = h.taxExempt ? 0 : (h.salesTaxRate !== "" ? Number(h.salesTaxRate) : Number(tax?.salesTaxRate ?? 18));
  const lineCalc = lines.map((l) => {
    const g = l.qty * l.rate;
    const taxable = Math.round((g - (g * (l.discountPct ?? 0)) / 100) * 100) / 100;
    const exempt = isAdj || h.taxExempt || !!l.taxExempt;
    const r = exempt ? 0 : (l.salesTaxRate === undefined || l.salesTaxRate === "" ? globalRate : Number(l.salesTaxRate));
    const st = Math.round(((taxable * r) / 100) * 100) / 100;
    const fr = ftAllowed && !exempt && taxable > 0 ? Number(tax?.furtherTaxRate ?? 4) : 0;
    const ft = Math.round((((taxable + st) * fr) / 100) * 100) / 100;
    const sec = isAdj || !tax?.enableAit ? "none" : defaultAitSection(l.aitSection, aitSection);
    const ar = sec === "none" || (exempt && (l.aitRate === undefined || l.aitRate === "")) ? 0 : (l.aitRate !== undefined && l.aitRate !== "" ? Number(l.aitRate) : aitRate(tax, sec, filer));
    const at = Math.round(((taxable * ar) / 100) * 100) / 100;
    return { taxable, st, ft, total: taxable + st + ft, ait: at };
  });
  const subtotal = lineCalc.reduce((a, c) => a + c.taxable, 0);
  const afterPct = subtotal - (subtotal * h.discountPct) / 100 - h.discountLumpsum;
  const salesTax = lineCalc.reduce((a, c) => a + c.st, 0);
  const furtherTax = lineCalc.reduce((a, c) => a + c.ft, 0);
  const adjSignedTotal = (l: DocLine) => (l.adjDirection === "out" ? -1 : 1) * l.qty * l.rate;
  const adjInTotal = lines.reduce((a, l) => a + (l.adjDirection === "out" ? 0 : l.qty * l.rate), 0);
  const adjOutTotal = lines.reduce((a, l) => a + (l.adjDirection === "out" ? l.qty * l.rate : 0), 0);
  const grand = isAdj ? Math.round(lines.reduce((a, l) => a + adjSignedTotal(l), 0) * 100) / 100 : Math.max(0, afterPct + salesTax + furtherTax + h.transportCharges + h.laborCharges);
  const goodsTax = lines.reduce((a, l, i) => a + ((l.itemType || "goods") === "goods" ? lineCalc[i].st : 0), 0);
  const svcTax = lines.reduce((a, l, i) => a + ((l.itemType || "goods") === "services" ? lineCalc[i].st : 0), 0);
  const svcTotal = lines.reduce((a, l, i) => a + ((l.itemType || "goods") === "services" ? lineCalc[i].taxable : 0), 0);
  const aitTotal = lineCalc.reduce((a, c) => a + c.ait, 0);
  const ftRate = ftAllowed ? Number(tax?.furtherTaxRate ?? 4) : 0;
  const aitR = subtotal > 0 ? Math.round((aitTotal / subtotal) * 10000) / 100 : 0;
  const aitAmt = Math.round(aitTotal * 100) / 100;
  const netPayable = isAdj ? grand : Math.max(0, Math.round((grand - aitAmt) * 100) / 100);

  const defaultCompany = (coData?.rows ?? []).find((c) => c.isDefault) ?? (coData?.rows ?? [])[0];
  const printCtx = usePrintContext();

  const blankLine = (): DocLine => ({ itemId: null, description: "", qty: 1, unit: "PCS", rate: 0, discountPct: 0, returnCondition: "normal", itemType: "goods", taxExempt: isAdj, adjDirection: "in", aitSection: isAdj ? "none" : "" });
  const addBlankLine = () => setLines((prev) => [...prev, blankLine()]);

  function resetForm() {
    setEditId(null);
    setOrigQty({}); setOrigWarehouse(null);
    setH({ partyId: "", warehouseId: (whData?.rows[0]?.id ? String(whData.rows[0].id) : ""), salesmanId: "", date: new Date().toISOString().slice(0, 10), discountPct: 0, discountLumpsum: 0, salesTaxRate: "", taxExempt: false, chargeFurtherTax: true, aitSection: "", aitRateOverride: "", buyerFilerStatus: "", transportCharges: 0, laborCharges: 0, paidAmount: 0, paymentMode: "credit", validUntil: "", notes: "", documents: "", linkedInvoiceId: "", walkinName: "", walkinContact: "", walkinPhone: "", walkinAddress: "", walkinCity: "", biltyNo: "", biltyDate: "", driverName: "", driverPhone: "" });
    setLines([blankLine()]);
    setShow(true);
  }

  // Deep link from party ledgers: ?open=<docId> (view) or ?open=<docId>&edit=1
  const deepLinkDone = useRef(false);
  useEffect(() => {
    if (deepLinkDone.current) return;
    deepLinkDone.current = true;
    const q = new URLSearchParams(window.location.search);
    const openId = q.get("open");
    if (!openId) return;
    (async () => {
      try {
        const det = await api<{ document: Doc; lines: DocLine[] }>(`/api/documents?id=${openId}`);
        if (det.document.docType !== docType) return;
        if (q.get("edit") === "1") await triggerEdit(det.document);
        else if (q.get("convert") === "1" && CONVERT[det.document.docType]) void openConvert(det.document);
        else { setViewKind("doc"); setView(det); }
      } catch { /* ledger link stale — list still usable */ }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function triggerEdit(d: Doc) {
    if (d.fbrStatus === "synced") {
      return setMsg("!FBR-synced invoices cannot be edited.");
    }
    try {
      const res = await api<{ document: Doc; lines: Array<DocLine & { aitRate?: string | number | null; aitSection?: string | null }> }>(`/api/documents?id=${d.id}`);
      setEditId(d.id);
      setH({
        partyId: res.document.partyId ? String(res.document.partyId) : "",
        warehouseId: res.document.warehouseId ? String(res.document.warehouseId) : "",
        salesmanId: res.document.salesmanId ? String(res.document.salesmanId) : "",
        date: String(res.document.date).slice(0, 10),
        discountPct: Number(res.document.discountPct),
        discountLumpsum: Number(res.document.discountLumpsum),
        salesTaxRate: res.document.salesTaxRate ? String(res.document.salesTaxRate) : "",
        taxExempt: Number(res.document.salesTax) === 0 && Number(res.document.grandTotal) > 0 && res.document.docType !== "QUOT" && res.document.docType !== "SO",
        chargeFurtherTax: Number(res.document.furtherTaxRate) > 0,
        aitSection: res.document.aitSection || "",
        aitRateOverride: res.document.aitRate ? String(res.document.aitRate) : "",
        buyerFilerStatus: res.document.buyerFilerStatus || "",
        transportCharges: Number(res.document.transportCharges),
        laborCharges: Number(res.document.laborCharges),
        paidAmount: Number(res.document.paidAmount),
        paymentMode: res.document.paymentMode || "credit",
        validUntil: res.document.validUntil ? String(res.document.validUntil).slice(0, 10) : "",
        notes: res.document.notes || "",
        documents: res.document.documents ?? "",
        linkedInvoiceId: res.document.linkedInvoiceId ? String(res.document.linkedInvoiceId) : "",
        walkinName: res.document.walkinName ?? "",
        walkinContact: res.document.walkinContact ?? "",
        walkinPhone: res.document.walkinPhone ?? "",
        walkinAddress: res.document.walkinAddress ?? "",
        walkinCity: res.document.walkinCity ?? "",
        biltyNo: res.document.biltyNo ?? "",
        biltyDate: res.document.biltyDate ? String(res.document.biltyDate).slice(0, 10) : "",
        driverName: res.document.driverName ?? "",
        driverPhone: res.document.driverPhone ?? "",
      });
      setLines(res.lines.map((l) => ({
        ...l,
        itemType: l.itemType ?? "goods",
        taxExempt: !!l.taxExempt,
        salesTaxRate: (l as unknown as { salesTaxRate?: string | number }).salesTaxRate ?? "",
        aitSection: (l as unknown as { aitSection?: string }).aitSection ?? "",
        aitRate: (l as unknown as { aitRate?: string | number }).aitRate ?? "",
      })));
      { const oq: Record<number, number> = {}; for (const l of res.lines) if (l.itemId && l.itemType !== "services") oq[l.itemId] = (oq[l.itemId] ?? 0) + Number(l.qty || 0); setOrigQty(oq); setOrigWarehouse(res.document.warehouseId); }
      setShow(true);
    } catch (e) { setMsg("!" + (e instanceof Error ? e.message : "Load failed")); }
  }

  async function navView(dir: 1 | -1) {
    if (!view) return;
    try {
      const fresh = await api<{ documents: Doc[] }>(`/api/documents?type=${docType}`);
      const ids = fresh.documents.map((d) => d.id);
      const idx = ids.indexOf(view.document.id);
      const target = ids[idx + dir];
      if (target === undefined) return setMsg(idx < 0 ? "!موجودہ دستاویز فہرست میں نہیں ملی" : dir < 0 ? "!یہ پہلی دستاویز ہے" : "!یہ آخری دستاویز ہے");
      setViewKind("doc");
      setView(await api(`/api/documents?id=${target}`));
    } catch (e) { setMsg("!" + (e instanceof Error ? e.message : "Navigation failed")); }
  }

  async function cancelDoc(id: number) {
    if (!confirm("Are you sure you want to Cancel this document? Stock ledger updates will be deleted, and vouchers will be set to Cancelled.")) return;
    try {
      await api(`/api/documents`, { method: "PUT", body: JSON.stringify({ id, action: "cancel" }) });
      reload();
      setMsg("Document set to Cancelled ✓");
    } catch (e) { setMsg("!" + (e instanceof Error ? e.message : "Cancel failed")); }
  }

  async function save() {
    const usable = lines.filter(hasDocumentLineIdentity);
    if (lines.some(l => !hasDocumentLineIdentity(l) && (num(l.rate) !== 0 || (num(l.qty) !== 1 && num(l.qty) !== 0)))) return setMsg("!Choose an item or description for each entered line");
    if (!usable.length) return setMsg("!Add at least one line item");
    if (requiresStockWarehouse(docType, usable) && !h.warehouseId) return setMsg("!Select a warehouse before posting stock movement");
    const blankDropped = lines.length - usable.length;
    try {
      const isEdit = editId !== null;
      const endpoint = "/api/documents" + (isEdit ? `?id=${editId}` : "");
      const res = await api<{ document: Doc; netPayable?: number; stockWarnings?: string[]; fbr?: { ok: boolean; fbrInvoiceNo?: string; errors?: string[] } }>(endpoint, {
        method: isEdit ? "PUT" : "POST",
        body: JSON.stringify({
          id: editId,
          header: {
            ...h, docType,
            partyId: h.partyId || null, warehouseId: h.warehouseId || null, salesmanId: h.salesmanId || null,
            salesTaxRate: h.salesTaxRate === "" ? undefined : Number(h.salesTaxRate),
            taxExempt: h.taxExempt, chargeFurtherTax: h.chargeFurtherTax,
            buyerFilerStatus: h.buyerFilerStatus || undefined,
            linkedInvoiceId: h.linkedInvoiceId || null,
            walkinName: h.walkinName || null, walkinContact: h.walkinContact || null,
            walkinPhone: h.walkinPhone || null, walkinAddress: h.walkinAddress || null, walkinCity: h.walkinCity || null,
          },
          lines: usable.map((l) => ({
            ...l, adjDirection: l.adjDirection === "out" ? "out" : "in",
            itemType: l.itemType || "goods",
            taxExempt: !!l.taxExempt,
            salesTaxRate: l.salesTaxRate === "" || l.salesTaxRate === undefined ? undefined : Number(l.salesTaxRate),
            aitSection: l.aitSection || undefined,
            aitRate: l.aitRate === "" || l.aitRate === undefined ? undefined : Number(l.aitRate),
          })),
        }),
      });
      setShow(false); setLines([]); reload(); reloadItems(); reloadWhStock();
      // Stay right here: show the saved document's print view immediately
      // (Print / PDF / Next-Previous / + New buttons — no list round-trip).
      if (res.document?.id) {
        try { setViewKind("doc"); setView(await api(`/api/documents?id=${res.document.id}`)); } catch { /* list still shows it */ }
      }
      let m = `${isEdit ? "Updated" : "Saved"} ${res.document?.docNo ?? "Document"} ✓ Net payable Rs ${money(res.netPayable ?? netPayable)}`;
      if (blankDropped) m += ` · ${blankDropped} empty row(s) skipped`;
      if (res.fbr) m += res.fbr.ok ? ` · 📡 FBR ${res.fbr.fbrInvoiceNo} ✓` : ` · 📡 FBR failed: ${(res.fbr.errors ?? []).join("; ")}`;
      if (res.stockWarnings?.length) m += " · ⚠ " + res.stockWarnings.join("; ");
      setMsg(m);
    } catch (e) { setMsg("!" + (e instanceof Error ? e.message : "Save failed")); }
  }

  async function syncFbr(id: number) {
    setSyncing(id);
    try {
      const res = await api<{ ok: boolean; fbrInvoiceNo: string; warnings?: string[] }>(`/api/fbr`, { method: "POST", body: JSON.stringify({ action: "sync", documentId: id }) });
      reload();
      if (view && view.document.id === id) setView(await api(`/api/documents?id=${id}`));
      setMsg(`📡 Synced → ${res.fbrInvoiceNo} ✓${res.warnings?.length ? " · ⚠ " + res.warnings.join("; ") : ""}`);
    } catch (e) { setMsg("!" + (e instanceof Error ? e.message : "FBR sync failed")); reload(); }
    finally { setSyncing(null); }
  }

  type ConvRow = { itemId?: number | null; itemType?: string; lineId: number; description: string; ordered: number; delivered: number; remaining: number; qty: number; rate: number };
  const [convDoc, setConvDoc] = useState<Doc | null>(null);
  const [convRows, setConvRows] = useState<ConvRow[]>([]);
  const [convBusy, setConvBusy] = useState(false);
  async function openConvert(d: Doc) {
    if (!CONVERT[d.docType]) return;
    if (d.status === "Cancelled") return setMsg("!منسوخ شدہ آرڈر سے invoice نہیں بن سکتی");
    try {
      const det = await api<{ document: Doc; lines: DocLine[]; delivery?: { lines: Array<{ lineId: number; delivered: number }> } }>(`/api/documents?id=${d.id}`);
      const delMap: Record<number, number> = {};
      for (const l of det.delivery?.lines ?? []) delMap[l.lineId] = l.delivered;
      const rows = det.lines.map((l) => {
        const ordered = Number(l.qty); const delivered = delMap[l.id ?? -1] ?? 0;
        const remaining = Math.max(0, Math.round((ordered - delivered) * 1000) / 1000);
        return { itemId: l.itemId, itemType: l.itemType, lineId: l.id ?? 0, description: l.description ?? "", ordered, delivered, remaining, qty: remaining, rate: Number(l.rate) };
      });
      if (!rows.some((r) => r.remaining > 0)) {
        return setMsg(`!${d.docNo} پہلے ہی مکمل ${CONVERT[d.docType].target} ہو چکا ہے — کوئی qty باقی نہیں (fully invoiced).`);
      }
      setConvRows(rows);
      setConvDoc(d);
    } catch (e) { setMsg("!" + (e instanceof Error ? e.message : "Load failed")); }
  }
  async function convert(d: Doc) { return openConvert(d); }
  async function doConvert() {
    if (!convDoc) return;
    const lines = convRows.filter((r) => r.qty > 0).map((r) => ({ sourceLineId: r.lineId, qty: r.qty }));
    if (!lines.length) return setMsg("!کم از کم ایک لائن کی qty درج کریں");
    setConvBusy(true);
    try {
      const res = await api<{ document: Doc; stockWarnings?: string[] }>("/api/documents", { method: "POST", body: JSON.stringify({ action: "convert", id: convDoc.id, target: CONVERT[convDoc.docType].target, lines }) });
      setConvDoc(null); reload(); reloadItems(); reloadWhStock(); setMsg(`Created ${res.document.docNo} ✓${res.stockWarnings?.length ? " · ⚠ " + res.stockWarnings.join("; ") : ""}`);
      setViewKind("doc"); setView(await api(`/api/documents?id=${res.document.id}`));
    } catch (e) { setMsg("!" + (e instanceof Error ? e.message : "Convert failed")); }
    finally { setConvBusy(false); }
  }
  async function jumpToDoc(q: string) {
    const query = q.trim().toLowerCase();
    if (!query) return;
    try {
      const fresh = await api<{ documents: Doc[] }>(`/api/documents?type=${docType}`);
      const hit = fresh.documents.find((d) => d.docNo.toLowerCase() === query) ?? fresh.documents.find((d) => d.docNo.toLowerCase().includes(query));
      if (!hit) return setMsg(`"${q}" — اس type میں کوئی دستاویز نہیں ملی`);
      setViewKind("doc");
      setView(await api(`/api/documents?id=${hit.id}`));
      setViewQ("");
    } catch (e) { setMsg("!" + (e instanceof Error ? e.message : "Search failed")); }
  }

  const partyName = (id: number | null) => (partyData?.parties ?? []).find((p) => p.id === id)?.name ?? (id ? "#" + id : "—");
  const partyUrdu = (id: number | null) => (partyData?.parties ?? []).find((p) => p.id === id)?.nameUrdu ?? "";
  const itemUrduOf = (itemId?: number | null) => itemId ? ((itemData?.items ?? []).find((x) => x.id === itemId)?.nameUrdu ?? "") : "";

  function exportViewExcel() {
    if (!view) return;
    const d = view.document;
    const esc = (v: unknown) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;");
    const ls = view.lines;
    const totQty = ls.reduce((a, l) => a + num(l.qty), 0);
    const totNet = ls.reduce((a, l) => a + (l.adjDirection === "out" ? -num(l.amount) : num(l.amount)), 0);
    const totST = ls.reduce((a, l) => a + num(l.salesTax), 0);
    const rows = ls.map((l, i) => {
      const gross = num(l.qty) * num(l.rate);
      const discAmt = num(l.discountAmt) || Math.round(((gross * num(l.discountPct)) / 100) * 100) / 100;
      const netv = l.adjDirection === "out" ? -num(l.amount) : num(l.amount);
      return `<tr><td>${i + 1}</td><td>${esc(l.description)}</td><td>${esc(itemUrduOf(l.itemId))}</td><td>${num(l.qty)}</td><td>${esc(l.unit ?? "")}</td><td>${num(l.rate)}</td><td>${Math.round(gross * 100) / 100}</td><td>${num(l.discountPct) || ""}</td><td>${discAmt || ""}</td><td>${netv}</td><td>${num(l.salesTax) || ""}</td><td>${num(l.aitAmount) || ""}</td></tr>`;
    }).join("");
    const html = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40"><head><meta charset="utf-8"/><style>table { border-collapse: collapse; width: 100%; } th, td { border: 1px solid #cbd5e1; padding: 6px; font-family: Arial, sans-serif; } th { background: #eef2ff; }</style></head><body>
      <h2>${esc(printCtx.companyName)} — ${esc(DOC_PRINT_TITLE[d.docType] ?? d.docType)} ${esc(d.docNo)}</h2>
      <p><b>Party:</b> ${esc(partyName(d.partyId))} ${esc(partyUrdu(d.partyId))}<br/><b>Date:</b> ${esc(String(d.date).slice(0, 10))} &nbsp; <b>Payment:</b> ${esc(d.paymentMode)}${d.biltyNo ? `<br/><b>Bilty:</b> ${esc(d.biltyNo)} ${esc(d.biltyDate ? String(d.biltyDate).slice(0, 10) : "")} &nbsp; <b>Driver:</b> ${esc(d.driverName ?? "")} ${esc(d.driverPhone ?? "")}` : ""}</p>
      <table><thead><tr><th>Sr</th><th>Item (English)</th><th>Item (اردو)</th><th>Qty</th><th>Unit</th><th>Rate</th><th>Gross</th><th>Disc %</th><th>Disc Amt</th><th>Net</th><th>Sales Tax</th><th>AIT</th></tr></thead>
      <tbody>${rows}
      <tr><td colspan="3"><b>Total</b></td><td><b>${Math.round(totQty * 100) / 100}</b></td><td colspan="5"></td><td><b>${Math.round(totNet * 100) / 100}</b></td><td><b>${Math.round(totST * 100) / 100}</b></td><td></td></tr>
      <tr><td colspan="9"><b>Grand Total</b></td><td colspan="3"><b>${num(d.grandTotal)}</b></td></tr>
      ${num(d.aitAmount)>0 ? '<tr><td colspan="9">Less AIT</td><td colspan="3">'+(-num(d.aitAmount))+'</td></tr><tr><td colspan="9"><b>Net Payable</b></td><td colspan="3"><b>'+Math.max(0,r2(num(d.grandTotal)-num(d.aitAmount)))+'</b></td></tr>' : ""}
      </tbody></table></body></html>`;
    void exportHtmlXlsx(html, withTenantFileName(`${d.docNo}.xls`)).catch(e=>alert(e instanceof Error?e.message:"Excel export failed"));
  }
  const isWalkin = !!party && party.name.toLowerCase().includes("walk-in");
  const isRet = docType === "SRET" || docType === "PRET";
  const showFbr = FBR_TYPES.includes(docType);
  // Attach up to 4 product photos of the invoiced items to the printed document
  const picturesOf = (ls: DocLine[]) => {
    const out: string[] = [];
    for (const l of ls) {
      const it = (itemData?.items ?? []).find((i) => i.id === l.itemId);
      if (it?.pictures) for (const p of String(it.pictures).split(",").filter(Boolean)) if (out.length < 4) out.push(p);
    }
    return out;
  };

  // ---- Price history panel (per line): last sales/purchases of the selected item ----
  type HistRow = { date: string; docNo: string; docType: string; qty: number; rate: number; discountPct: number; discountAmt: number; unit: string | null; partyName: string };
  const [hist, setHist] = useState<{ lineIdx: number; itemId: number; mode: "party" | "purchases"; data: { purchases: HistRow[]; partyPurchases: HistRow[]; partySales: HistRow[] } | null; missingCustomer: boolean } | null>(null);
  const HIST_DOCS = ["SINV", "QUOT", "SO", "PINV", "PO"];
  async function loadHistory(lineIdx: number, itemId: number, mode: "party" | "purchases") {
    setHist({ lineIdx, itemId, mode, data: null, missingCustomer: !h.partyId });
    try {
      const d = await api<{ purchases: HistRow[]; partyPurchases: HistRow[]; partySales: HistRow[] }>(`/api/documents?itemHistory=1&itemId=${itemId}${h.partyId ? `&partyId=${h.partyId}` : ""}`);
      setHist({ lineIdx, itemId, mode, data: d, missingCustomer: !h.partyId });
    } catch { setHist({ lineIdx, itemId, mode, data: null, missingCustomer: !h.partyId }); }
  }
  function toggleHistory(lineIdx: number, itemId: number, mode: "party" | "purchases") {
    if (hist && hist.lineIdx === lineIdx && hist.itemId === itemId && hist.mode === mode) { setHist(null); return; }
    if (hist && hist.lineIdx === lineIdx && hist.itemId === itemId && hist.data) { setHist({ ...hist, mode }); return; }
    void loadHistory(lineIdx, itemId, mode);
  }

  // ---- Returns: remaining returnable qty/amount per item of the linked invoice ----
  const { data: retData } = useApi<{ remaining: Array<{ itemId: number; qty: number; amount: number; rate: number; description: string | null }> }>(isRet && h.linkedInvoiceId ? `/api/documents?returnsFor=${h.linkedInvoiceId}` : null);
  const retRem = useMemo(() => {
    if (!retData) return null;
    const m: Record<number, { qty: number; amount: number; rate: number; description: string | null }> = {};
    for (const r of retData.remaining) m[r.itemId] = r;
    return m;
  }, [retData]);

  // Searchable option lists (catalog can exceed 3000 items — native select is unusable)
  const itemOptions: SearchOption[] = (itemData?.items ?? []).map((i) => ({
    value: i.id,
    label: `${i.code} — ${i.name} (Stk: ${i.stock})`,
    keywords: `${i.code} ${i.name} ${i.nameUrdu ?? ""}`,
  }));
  // Linked returns only offer items that still have returnable quantity
  const effectiveItemOptions: SearchOption[] = isRet && retRem ? itemOptions.filter((o) => (retRem[Number(o.value)]?.qty ?? 0) > 0) : itemOptions;

  // Live guards (server enforces the same rules on save):
  //  - sale rate must not drop below the item's purchase (cost) rate
  //  - SINV/POS may sell beyond stock; show live selected-warehouse warnings.
  const isStockOutSale = isAdvanceSale(docType);
  const stockWarehouse = convDoc && CONVERT[convDoc.docType]?.target === "SINV" ? String(convDoc.warehouseId ?? "") : isStockOutSale ? h.warehouseId : "";
  const { data: whStockData, loading: whStockLoading, error: whStockError, reload: reloadWhStock } = useApi<{ items: Array<{ id: number; stock: number }> }>(stockWarehouse ? `/api/items?warehouseId=${stockWarehouse}` : null);
  const whStock = useMemo(() => {
    const m: Record<number, number> = {};
    for (const r of whStockData?.items ?? []) m[r.id] = r.stock;
    return m;
  }, [whStockData]);
  const { rateIssues, stockIssues } = useMemo(() => {
    const rate: Record<number, string> = {};
    const stock: Record<number, string> = {};
    const itemById = new Map((itemData?.items ?? []).map((i) => [i.id, i]));
    if (["QUOT", "SO", "SINV", "POS"].includes(docType)) {
      lines.forEach((l, idx) => {
        if (!l.itemId || !(Number(l.qty) > 0)) return;
        const cost = Number(itemById.get(l.itemId)?.costPrice ?? 0);
        if (cost <= 0) return;
        const eff = Number(l.rate) * (1 - (Number(l.discountPct ?? 0)) / 100);
        if (eff < cost - 0.005) rate[idx] = `خرچ سے کم! Cost Rs ${cost}`;
      });
    }
    if (isStockOutSale && h.warehouseId && whStockData && !whStockLoading && !whStockError) {
      for (const [id, need] of requestedStock(docType, lines)) {
        const base = whStock[id];
        if (base === undefined) continue;
        const avail = base + (String(origWarehouse) === h.warehouseId ? (origQty[id] ?? 0) : 0);
        const shortage = stockShortage(avail, need);
        if (shortage) lines.forEach((l, idx) => {
          if (l.itemId === id && l.itemType !== "services") stock[idx] = shortageMessage(itemById.get(id)?.code ?? id, shortage);
        });
      }
    }
    return { rateIssues: rate, stockIssues: stock };
  }, [lines, docType, itemData, whStock, whStockData, whStockLoading, whStockError, h.warehouseId, origQty, origWarehouse, isStockOutSale]);
  const conversionShortages = useMemo(() => {
    const warnings = new Map<number, string>();
    if (convDoc && CONVERT[convDoc.docType]?.target === "SINV" && whStockData && !whStockLoading && !whStockError) {
      for (const [id, need] of requestedStock("SINV", convRows)) {
        if (whStock[id] === undefined) continue;
        const shortage = stockShortage(whStock[id], need);
        if (shortage) warnings.set(id, shortageMessage(itemData?.items.find(i => i.id === id)?.code ?? id, shortage));
      }
    }
    return warnings;
  }, [convDoc, convRows, whStockData, whStockLoading, whStockError, whStock, itemData]);
  const partyOptions: SearchOption[] = (partyData?.parties ?? []).map((p) => ({
    value: p.id,
    label: `${p.name} [${FILER_BADGE[p.filerStatus] ?? p.filerStatus}${p.salesTaxRegistered ? ", ST-Reg" : ""}]`,
    keywords: `${p.name} ${p.nameUrdu ?? ""} ${p.ntn ?? ""} ${p.strn ?? ""} ${p.cnic ?? ""}`,
  }));
  const invoiceOptions: SearchOption[] = filteredInvoices.map((inv) => ({
    value: inv.id,
    label: `${inv.docNo} (${String(inv.date).slice(0, 10)}) · Rs ${money(inv.grandTotal)}`,
    keywords: `${inv.docNo} ${partyName(inv.partyId)}`,
  }));

  return (
    <div>
      <PageHead title={`${icon} ${title}`} sub={isAdj ? `${data?.documents.length ?? 0} adjustment note(s) · Stock In adds stock, Stock Out reduces it · valued at adjustment rate` : `${data?.documents.length ?? 0} document(s) · Sales Tax 18% · Further Tax · AIT u/s 153 · FBR e-invoicing`}
        actions={<Btn onClick={resetForm}>+ New</Btn>} />
      {loading ? <div className="text-slate-500">Loading…</div> : (
        <Table head={showFbr ? ["Doc No", "Date", "Party", "Linked Doc", "Total", "FBR Status", "Status", "Actions"] : ["Doc No", "Date", "Party", "Linked Doc", "Total", "Status", "Actions"]}>
          {(data?.documents ?? []).map((d) => {
            const parentNo = (invoiceLookup?.documents ?? []).find((i) => i.id === d.linkedInvoiceId)?.docNo;
            return (
              <tr key={d.id}>
                <td className="px-3 py-2 font-mono text-xs font-bold">{d.docNo}</td>
                <td className="px-3 py-2">{String(d.date).slice(0, 10)}</td>
                <td className="px-3 py-2">{partyName(d.partyId)}</td>
                <td className="px-3 py-2 text-xs font-semibold text-slate-500">{parentNo ? `⛓️ ${parentNo}` : "—"}</td>
                <td className="px-3 py-2 text-right font-bold">{money(d.grandTotal)}</td>
                {showFbr && <td className="px-3 py-2"><FbrStatusBadge status={d.fbrStatus} />{d.fbrInvoiceNo && <div className="font-mono text-[10px] text-slate-500">{d.fbrInvoiceNo}</div>}</td>}
                <td className="px-3 py-2"><Badge tone={d.status === "Cancelled" ? "red" : d.status === "Open" || d.status.startsWith("Partially") ? "amber" : "green"}>{d.status}</Badge></td>
                <td className="px-3 py-2 text-right whitespace-nowrap space-x-1.5">
                  <button className="text-xs font-semibold text-indigo-600 hover:underline" onClick={async () => { setViewKind("doc"); setView(await api(`/api/documents?id=${d.id}`)); }}>👁 View</button>
                  {d.fbrStatus !== "synced" && d.status !== "Cancelled" && (
                    <button className="rounded-md border border-slate-300 px-1.5 py-0.5 text-xs font-bold text-slate-700 hover:bg-slate-100" onClick={() => triggerEdit(d)}>✏️ Edit</button>
                  )}
                  {d.status !== "Cancelled" && (
                    <button className="text-xs font-semibold text-amber-600 hover:underline" onClick={() => cancelDoc(d.id)}>⊘ Cancel</button>
                  )}
                  {showFbr && d.fbrStatus !== "synced" && (
                    <button disabled={syncing === d.id} className="text-xs font-semibold text-emerald-600 hover:underline disabled:opacity-50" onClick={() => syncFbr(d.id)}>{syncing === d.id ? "…" : "FBR"}</button>
                  )}
                  {showConvert && CONVERT[d.docType] && d.status !== "Cancelled" && (
                    <button className="rounded-md bg-emerald-600 px-2 py-0.5 text-[11px] font-bold text-white hover:bg-emerald-700" onClick={() => convert(d)}>{CONVERT[d.docType].label}</button>
                  )}
                  <button className="text-xs font-semibold text-rose-600 hover:underline" onClick={async () => { if (confirm(`Delete ${d.docNo}? Stock & ledger postings will be reversed.`)) { try { await api(`/api/documents?id=${d.id}`, { method: "DELETE" }); reload(); } catch (e) { setMsg("!" + (e instanceof Error ? e.message : "Delete failed")); } } }}>Delete</button>
                </td>
              </tr>
            );
          })}
        </Table>
      )}

      {show && (
        <Modal title={isAdj ? (editId ? `Edit Stock Adjustment (${editId})` : "New Stock Adjustment") : (editId ? `Edit ${title} (${editId})` : `New ${title}`)} onClose={() => setShow(false)} full>
          <div className="space-y-2 text-[13px]">
            {/* ---- Header strip: party/date/warehouse + attachments at the right ---- */}
            <div className="flex flex-wrap items-end gap-x-4 gap-y-1">
              {!isAdj && (
                <div className="min-w-[220px] flex-1">
                  <span className={lblCls}>
                    {`Party${party ? ` · ${FILER_BADGE[party.filerStatus] ?? party.filerStatus} · ${party.salesTaxRegistered ? "ST-Registered" : "Unregistered"}` : ""}`}
                  </span>
                  <SearchSelect
                    variant="underline"
                    value={h.partyId}
                    onChange={(v) => set("partyId", v)}
                    options={partyOptions}
                    placeholder="🔍 Search customer / vendor…"
                    searchPlaceholder="Type name, NTN or CNIC…"
                    emptyText="No party matches your search"
                  />
                  {party && (
                    <div className="mt-0.5 truncate text-[11px] leading-4 text-slate-500" title={[party.contactPerson, (party.mobile || party.phone), [party.area, party.city].filter(Boolean).join(", ")].filter(Boolean).join("  ·  ")}>
                      {[
                        party.contactPerson ? `👤 ${party.contactPerson}` : null,
                        (party.mobile || party.phone) ? `📞 ${party.mobile || party.phone}` : null,
                        [party.area, party.city].filter(Boolean).join(", ") || null,
                      ].filter(Boolean).join("  ·  ")}
                    </div>
                  )}
                </div>
              )}
              {(docType === "SRET" || docType === "PRET") && (
                <div className="min-w-[200px] flex-1">
                  <span className={lblCls}>{`Link to ${docType === "SRET" ? "Sales" : "Purchase"} Invoice`}</span>
                  <SearchSelect
                    variant="underline"
                    value={h.linkedInvoiceId}
                    onChange={(v) => { if (String(v) !== String(h.linkedInvoiceId)) setLines([blankLine()]); set("linkedInvoiceId", v); }}
                    options={invoiceOptions}
                    placeholder="— Without Invoice —"
                    searchPlaceholder="Type invoice no…"
                    emptyText="No invoice found for this party"
                  />
                </div>
              )}
              <div className="w-36">
                <span className={lblCls}>Date</span>
                <input type="date" className={fldCls} value={h.date} onChange={(e) => set("date", e.target.value)} />
              </div>
              <div className="w-44">
                <span className={lblCls}>Warehouse</span>
                <select className={fldCls} value={h.warehouseId} onChange={(e) => set("warehouseId", e.target.value)}>
                  <option value="">—</option>{(whData?.rows ?? []).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
                </select>
              </div>
              {!isAdj && (
                <div className="w-40">
                  <span className={lblCls}>Salesman</span>
                  <select className={fldCls} value={h.salesmanId} onChange={(e) => set("salesmanId", e.target.value)}>
                    <option value="">—</option>{(smData?.rows ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </div>
              )}
              <div className="ml-auto pb-0.5">
                <MultiFileUploader compact label="📎 Files" value={h.documents} onChange={(urls) => setH({ ...h, documents: urls })} />
              </div>
            </div>

            {/* ---- Walk-in buyer capture (only for walk-in sales; registered-party details are not shown) ---- */}
            {isWalkin && (
              <div className="flex flex-wrap items-end gap-x-4 gap-y-1 rounded-lg border border-amber-200 bg-amber-50/60 px-2 py-1.5">
                <span className="pb-1 text-[11px] font-bold text-amber-800">🚶 Walk-in buyer *</span>
                <div className="min-w-[150px] flex-1"><span className={lblCls}>Name *</span><input className={fldCls} placeholder="Buyer name" value={h.walkinName} onChange={(e) => set("walkinName", e.target.value)} /></div>
                <div className="min-w-[140px] flex-1"><span className={lblCls}>Contact Person</span><input className={fldCls} placeholder="Contact person" value={h.walkinContact} onChange={(e) => set("walkinContact", e.target.value)} /></div>
                <div className="min-w-[130px] flex-1"><span className={lblCls}>Contact No.</span><input className={fldCls} placeholder="03xx-xxxxxxx" value={h.walkinPhone} onChange={(e) => set("walkinPhone", e.target.value)} /></div>
                <div className="min-w-[150px] flex-1"><span className={lblCls}>Address</span><input className={fldCls} placeholder="Street / area" value={h.walkinAddress} onChange={(e) => set("walkinAddress", e.target.value)} /></div>
                <div className="min-w-[110px] flex-1"><span className={lblCls}>City</span><input className={fldCls} placeholder="City" value={h.walkinCity} onChange={(e) => set("walkinCity", e.target.value)} /></div>
              </div>
            )}

            {/* ---- Bilty / transport record ---- */}
            {!isAdj && (
              <div className="flex flex-wrap items-end gap-x-4 gap-y-1">
                <span className="pb-1 text-[11px] font-bold text-slate-600">🚚 Bilty / Transport</span>
                <div className="w-40"><span className={lblCls}>Bilty No</span><input className={fldCls} value={h.biltyNo} onChange={(e) => set("biltyNo", e.target.value)} placeholder="e.g. BL-12345" /></div>
                <div className="w-36"><span className={lblCls}>Bilty Date</span><input type="date" className={fldCls} value={h.biltyDate} onChange={(e) => set("biltyDate", e.target.value)} /></div>
                <div className="min-w-[160px] flex-1"><span className={lblCls}>Driver Name</span><input className={fldCls} value={h.driverName} onChange={(e) => set("driverName", e.target.value)} placeholder="Driver name" /></div>
                <div className="w-44"><span className={lblCls}>Driver Phone</span><input className={fldCls} value={h.driverPhone} onChange={(e) => set("driverPhone", e.target.value)} placeholder="03xx-xxxxxxx" /></div>
              </div>
            )}

            {/* ---- Line items (scrolls inside; about 4 rows visible) ---- */}
            <div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 pb-1">
                <span className="text-xs font-bold text-slate-800">{isAdj ? "Adjustment Lines" : "Line Items"}</span>
                <span className="text-[11px] text-slate-400">{lines.length} line(s) · click a cell to edit · TAB moves across</span>
                {itemsError && (
                  <span className="text-[11px] font-semibold text-rose-600">
                    ⚠ Items could not be loaded ({itemsError}){" "}
                    <button type="button" className="underline" onClick={() => reloadItems()}>Retry</button>
                  </span>
                )}
                {!itemsLoading && !itemsError && (itemData?.items.length ?? 0) === 0 && (
                  <span className="text-[11px] font-semibold text-amber-700">No items in catalog — add items from the Items page first</span>
                )}
                {isAdj && <span className="text-[11px] text-slate-400">Stock In adds quantity, Stock Out reduces it</span>}
              </div>
              <div className="max-h-[150px] overflow-auto rounded-lg border border-slate-200 bg-white">
                <table className="w-full min-w-[1180px] text-[13px]">
                  <thead className="sticky top-0 z-10 bg-slate-50 shadow-[0_1px_0_0_rgb(226_232_240)]">
                    <tr className="text-left text-[10px] uppercase tracking-wide text-slate-500">
                      <th className="px-1.5 py-1 font-semibold" style={{ width: 34 }}>#</th>
                      <th className="px-1.5 py-1 font-semibold" style={{ minWidth: 230 }}>Item *</th>
                      {isRet && <th className="px-1.5 py-1 font-semibold" style={{ width: 112 }}>Condition</th>}
                      {isAdj && <th className="px-1.5 py-1 font-semibold" style={{ width: 128 }}>Adjustment</th>}
                      {!isAdj && <th className="px-1.5 py-1 font-semibold" style={{ width: 108 }}>Type</th>}
                      <th className="px-1.5 py-1 font-semibold text-right" style={{ width: 72 }}>Qty</th>
                      <th className="px-1.5 py-1 font-semibold text-right" style={{ width: 100 }}>Rate</th>
                      {!isAdj && <th className="px-1.5 py-1 font-semibold text-right" style={{ width: 64 }}>Disc%</th>}
                      {!isAdj && <th className="px-1.5 py-1 font-semibold text-right" style={{ width: 70 }}>ST %</th>}
                      {!isAdj && <th className="px-1.5 py-1 font-semibold text-right" style={{ width: 92 }}>ST Amt</th>}
                      {!isAdj && <th className="px-1.5 py-1 font-semibold" style={{ width: 118 }}>AIT §153</th>}
                      {!isAdj && <th className="px-1.5 py-1 font-semibold text-right" style={{ width: 72 }}>AIT %</th>}
                      {!isAdj && <th className="px-1.5 py-1 font-semibold text-right" style={{ width: 84 }}>AIT Amt</th>}
                      <th className="px-1.5 py-1 font-semibold text-right" style={{ width: 104 }}>Amount</th>
                      <th className="px-1.5 py-1" style={{ width: 30 }} />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {lines.map((l, i) => {
                      const g = l.qty * l.rate;
                      const amt = g - (g * (l.discountPct ?? 0)) / 100;
                      const patch = (p: Partial<DocLine>) => setLines(lines.map((x, xi) => (xi === i ? { ...x, ...p } : x)));
                      const num2 = (n: number) => (n ? money(n) : "—");
                      return (
                        <>
                        <tr key={i} className="hover:bg-indigo-50/30">
                          <td className="px-1.5 py-0.5 text-center text-[11px] text-slate-400">{i + 1}</td>
                          <td className="px-1 py-0.5" onKeyDown={(e) => {
                            // Item left empty + Enter inside the picker search: jump
                            // straight to the Discount % field below the grid.
                            if (e.key === "Enter" && !l.itemId && (e.target as HTMLElement).tagName === "INPUT") {
                              e.preventDefault();
                              document.getElementById(isAdj ? "doc-notes" : "doc-discount-pct")?.focus();
                            }
                          }}>
                            <SearchSelect
                              variant="underline"
                              disabled={itemsLoading}
                              value={l.itemId ?? ""}
                              onChange={(v) => {
                                const it = (itemData?.items ?? []).find((x) => String(x.id) === v);
                                const remRate = it && isRet ? retRem?.[it.id]?.rate : undefined;
                                patch({ itemId: it ? it.id : null, description: it ? `${it.code} — ${it.name}` : l.description, rate: l.rate || (remRate ?? (it ? Number(isPurchase || isAdj ? it.costPrice : it.salePrice) : 0)) });
                                if (!it && hist?.lineIdx === i) setHist(null);
                                // Completing the last row opens the next line automatically.
                                if (it && i === lines.length - 1) setLines((prev) => [...prev, blankLine()]);
                              }}
                              options={effectiveItemOptions}
                              placeholder={itemsLoading ? "Loading items…" : "🔍 Search item…"}
                              searchPlaceholder="Type code / name / brand…"
                              emptyText={itemsError ? "Items failed to load — use Retry above" : "No item matches"}
                            />
                            {HIST_DOCS.includes(docType) && l.itemId ? (
                              <span className="mt-0.5 flex gap-1">
                                <button type="button" title={isPurchase ? "اس وینڈر سے آخری خریداریاں (Price History)" : "اس کسٹمر کو آخری فروخت (Price History)"}
                                  onClick={() => toggleHistory(i, l.itemId as number, "party")}
                                  className={`rounded border px-1 py-px text-[10px] leading-tight ${hist?.lineIdx === i && hist.mode === "party" ? "border-indigo-600 bg-indigo-600 text-white" : "border-slate-300 bg-white text-slate-500 hover:text-indigo-700"}`}>🕘</button>
                                <button type="button" title="آخری خریداریاں (Last Purchases)"
                                  onClick={() => toggleHistory(i, l.itemId as number, "purchases")}
                                  className={`rounded border px-1 py-px text-[10px] leading-tight ${hist?.lineIdx === i && hist.mode === "purchases" ? "border-indigo-600 bg-indigo-600 text-white" : "border-slate-300 bg-white text-slate-500 hover:text-indigo-700"}`}>🛒</button>
                              </span>
                            ) : null}
                            {isRet && retRem && l.itemId && retRem[l.itemId] ? (
                              <div className="text-[10px] font-bold text-amber-700">بقایا واپسی: {retRem[l.itemId].qty} — Rs {money(retRem[l.itemId].amount)}</div>
                            ) : null}
                          </td>
                          {isRet && (
                            <td className="px-1 py-0.5">
                              <select className={cellCls} value={l.returnCondition || "normal"} onChange={(e) => patch({ returnCondition: e.target.value })}>
                                <option value="normal">😇 Normal</option>
                                <option value="damaged">⚠️ Damaged</option>
                                <option value="broken">💔 Broken</option>
                              </select>
                            </td>
                          )}
                          {isAdj && (
                            <td className="px-1 py-0.5">
                              <select className={cellCls} value={l.adjDirection === "out" ? "out" : "in"} onChange={(e) => patch({ adjDirection: e.target.value })}>
                                <option value="in">➕ Stock In</option>
                                <option value="out">➖ Stock Out</option>
                              </select>
                            </td>
                          )}
                          {!isAdj && (
                            <td className="px-1 py-0.5">
                              <select className={cellCls} value={l.itemType || "goods"} onChange={(e) => patch({ itemType: e.target.value })}>
                                <option value="goods">📦 Goods</option>
                                <option value="services">🛠️ Services</option>
                              </select>
                            </td>
                          )}
                          <td className="px-1 py-0.5">
                            <input type="number" min={0} max={isRet && retRem && l.itemId ? retRem[l.itemId]?.qty : undefined} className={cellNumCls} value={l.qty} onChange={(e) => { const v = Number(e.target.value); const rem = isRet && l.itemId ? retRem?.[l.itemId] : undefined; patch({ qty: rem ? Math.min(v, rem.qty) : v }); }} />
                            {stockIssues[i] && <div className="text-[10px] font-bold text-amber-800" role="status">⚠ {stockIssues[i]}</div>}
                          </td>
                          <td className="px-1 py-0.5">
                            <input type="number" min={0} step="0.01" className={cellNumCls} value={l.rate} onChange={(e) => patch({ rate: Number(e.target.value) })} />
                            {rateIssues[i] && <div className="whitespace-nowrap text-[10px] font-bold text-rose-600">{rateIssues[i]}</div>}
                          </td>
                          {!isAdj && (
                            <td className="px-1 py-0.5">
                              <input type="number" min={0} max={100} className={cellNumCls} value={l.discountPct ?? 0} onChange={(e) => patch({ discountPct: Number(e.target.value) })} />
                            </td>
                          )}
                          {!isAdj && (
                            <td className="px-1 py-0.5">
                              <input type="number" min={0} step="0.01" className={cellNumCls} placeholder={String(globalRate)} value={l.salesTaxRate ?? ""} onChange={(e) => patch({ salesTaxRate: e.target.value === "" ? undefined : Number(e.target.value) })} />
                            </td>
                          )}
                          {!isAdj && <td className="px-1.5 py-0.5 text-right text-[13px] text-amber-700">{num2(Math.round(lineCalc[i]?.st ?? 0))}</td>}
                          {!isAdj && (
                            <td className="px-1 py-0.5">
                              <select className={cellCls} value={l.aitSection ?? ""} onChange={(e) => patch({ aitSection: e.target.value })}>
                                <option value="">Auto</option>
                                <option value="goods">153(a)</option>
                                <option value="services">153(b)</option>
                                <option value="contract">153(c)</option>
                                <option value="none">None</option>
                              </select>
                            </td>
                          )}
                          {!isAdj && (
                            <td className="px-1 py-0.5">
                              <input type="number" min={0} step="0.01" className={cellNumCls} placeholder="auto" value={l.aitRate ?? ""} onChange={(e) => patch({ aitRate: e.target.value === "" ? undefined : Number(e.target.value) })} />
                            </td>
                          )}
                          {!isAdj && <td className="px-1.5 py-0.5 text-right text-[13px] font-semibold text-rose-700">{num2(Math.round(lineCalc[i]?.ait ?? 0))}</td>}
                          <td className="px-1.5 py-0.5 text-right text-[13px]">
                            {isAdj
                              ? <span className={`font-bold ${l.adjDirection === "out" ? "text-rose-600" : "text-emerald-600"}`}>{l.adjDirection === "out" ? "−" : "+"}{money(g)}</span>
                              : <b>{money(amt)}</b>}
                          </td>
                          <td className="px-1 py-0.5 text-center">
                            <button type="button" title="Remove line" className="font-bold text-rose-500 hover:text-rose-700" onClick={() => setLines(lines.filter((_, x) => x !== i))}>✕</button>
                          </td>
                        </tr>
                        {hist && hist.lineIdx === i && l.itemId === hist.itemId && (() => {
                          const hd = hist.data;
                          const sect = (title: string, rows: HistRow[], showParty: boolean) => (
                            <div className="min-w-[300px] flex-1">
                              <div className="mb-1 text-[11px] font-bold text-indigo-900">{title}</div>
                              {rows.length === 0 ? <div className="text-[11px] text-slate-400">کوئی ریکارڈ نہیں</div> : (
                                <table className="w-full text-[11px]">
                                  <thead><tr className="text-left text-slate-500"><th className="py-0.5 pr-2 font-semibold">Date</th><th className="py-0.5 pr-2 font-semibold">Doc</th>{showParty && <th className="py-0.5 pr-2 font-semibold">Party</th>}<th className="py-0.5 pr-2 text-right font-semibold">Qty</th><th className="py-0.5 pr-2 text-right font-semibold">Rate</th><th className="py-0.5 text-right font-semibold">Disc</th></tr></thead>
                                  <tbody>{rows.map((r, ri) => (
                                    <tr key={ri} className="border-t border-indigo-100">
                                      <td className="py-0.5 pr-2 whitespace-nowrap">{r.date}</td>
                                      <td className="py-0.5 pr-2 font-mono">{r.docNo}</td>
                                      {showParty && <td className="py-0.5 pr-2">{r.partyName}</td>}
                                      <td className="py-0.5 pr-2 text-right">{r.qty}{r.unit ? ` ${r.unit}` : ""}</td>
                                      <td className="py-0.5 pr-2 text-right font-bold">{money(r.rate)}</td>
                                      <td className="py-0.5 text-right text-slate-600">{r.discountPct ? `${r.discountPct}%` : r.discountAmt ? money(r.discountAmt) : "—"}</td>
                                    </tr>))}
                                  </tbody>
                                </table>
                              )}
                            </div>
                          );
                          return (
                            <tr key={`hist-${i}`}>
                              <td colSpan={12} className="bg-indigo-50/70 px-3 py-2">
                                <div className="mb-1.5 flex items-center justify-between">
                                  <span className="text-[11px] font-extrabold text-indigo-900">{hist.mode === "purchases" ? "🛒 آخری خریداریاں — Last 5 Purchases" : isPurchase ? "🕘 اس وینڈر سے آخری خریداری — Price History" : "🕘 اس کسٹمر کو آخری فروخت — Price History"}</span>
                                  <span className="flex gap-2">
                                    <button type="button" className="text-[11px] font-bold text-indigo-600 hover:underline" onClick={() => void loadHistory(i, hist.itemId, hist.mode)}>⟳</button>
                                    <button type="button" className="font-bold text-rose-500 hover:text-rose-700" onClick={() => setHist(null)}>✕</button>
                                  </span>
                                </div>
                                {!hd ? <div className="text-[11px] text-slate-500">تاریخ لوڈ ہو رہی ہے…</div> : (
                                  <>
                                    {hist.missingCustomer && hist.mode === "party" && <div className="mb-2 rounded bg-amber-100 px-2 py-1 text-[11px] font-semibold text-amber-900">⚠️ پہلے {isPurchase ? "وینڈر" : "کسٹمر"} منتخب کر کے آئٹم دوبارہ منتخب کریں — پھر اسی {isPurchase ? "وینڈر" : "کسٹمر"} کی تاریخ دکھے گی۔</div>}
                                    {hist.mode === "purchases"
                                      ? sect("کسی بھی وینڈر سے — Last 5 purchases", hd.purchases, true)
                                      : isPurchase
                                        ? sect("اس وینڈر سے — Last 5 purchases from this vendor", hd.partyPurchases, false)
                                        : sect("اس کسٹمر کو — Last 5 sales to this customer", hd.partySales, false)}
                                  </>
                                )}
                              </td>
                            </tr>
                          );
                        })()}
                        </>
                      );
                    })}
                  </tbody>
                </table>
                {lines.length === 0 && <div className="py-3 text-center text-xs text-slate-400">No lines yet — click “+ Add line” below</div>}
              </div>
              <button
                type="button"
                onClick={addBlankLine}
                className="mt-1 w-full rounded-md border border-dashed border-indigo-300 py-1 text-[11px] font-bold text-indigo-600 hover:bg-indigo-50">
                + Add line
              </button>
            </div>

            {/* ---- Pakistan tax defaults (single compact strip; per-line taxes stay in the grid) ---- */}
            {!isAdj && (
              <div className="flex flex-wrap items-end gap-x-4 gap-y-1 rounded-lg bg-emerald-50/70 px-2 py-1.5">
                <span className="pb-1 text-[11px] font-bold text-emerald-900">🇵🇰 Taxes</span>
                <div className="w-44">
                  <span className={lblCls}>{`Default ST % (std ${tax?.salesTaxRate ?? 18})`}</span>
                  <input type="number" step="0.01" className={fldCls} placeholder={`Default ${tax?.salesTaxRate ?? 18}`} value={h.salesTaxRate} onChange={(e) => set("salesTaxRate", e.target.value)} />
                </div>
                <div className="w-44">
                  <span className={lblCls}>Buyer filer status</span>
                  <select className={fldCls} value={h.buyerFilerStatus} onChange={(e) => set("buyerFilerStatus", e.target.value)}>
                    <option value="">{`Auto: ${FILER_BADGE[filer] ?? filer}`}</option>
                    <option value="filer">Filer (ATL)</option>
                    <option value="late_filer">Late Filer</option>
                    <option value="non_filer">Non-Filer</option>
                  </select>
                </div>
                <div className="min-w-[220px] flex-1">
                  <span className={lblCls}>Further Tax</span>
                  <div className="border-b border-emerald-200 py-1 text-[12px] leading-5 text-emerald-900">
                    {ftAllowed && !h.taxExempt ? `${tax?.furtherTaxRate ?? 4}% u/s 3(1A) applies — buyer unregistered` : "Not applicable — buyer registered / exempt"}
                  </div>
                </div>
              </div>
            )}

            {/* ---- Charges / payment / notes strip ---- */}
            <div className="flex flex-wrap items-end gap-x-4 gap-y-1">
              {!isAdj && (
                <>
                  <div className="w-24"><span className={lblCls}>Discount %</span><input id="doc-discount-pct" type="number" className={fldCls} value={h.discountPct} onChange={(e) => set("discountPct", Number(e.target.value))} /></div>
                  <div className="w-32"><span className={lblCls}>Discount (lump-sum)</span><input type="number" className={fldCls} value={h.discountLumpsum} onChange={(e) => set("discountLumpsum", Number(e.target.value))} /></div>
                  <div className="w-32"><span className={lblCls}>Transport Charges</span><input type="number" className={fldCls} value={h.transportCharges} onChange={(e) => set("transportCharges", Number(e.target.value))} /></div>
                  <div className="w-32"><span className={lblCls}>Labor Charges</span><input type="number" className={fldCls} value={h.laborCharges} onChange={(e) => set("laborCharges", Number(e.target.value))} /></div>
                  <div className="w-28"><span className={lblCls}>Paid Now</span><input type="number" className={fldCls} value={h.paidAmount} onChange={(e) => set("paidAmount", Number(e.target.value))} /></div>
                  <div className="w-32">
                    <span className={lblCls}>Payment Mode</span>
                    <select className={fldCls} value={h.paymentMode} onChange={(e) => set("paymentMode", e.target.value)}>
                      {["cash", "bank", "card", "online", "cheque", "credit"].map((m) => <option key={m} value={m}>{m}</option>)}
                    </select>
                  </div>
                  {docType === "QUOT" && <div className="w-36"><span className={lblCls}>Valid Until</span><input type="date" className={fldCls} value={h.validUntil} onChange={(e) => set("validUntil", e.target.value)} /></div>}
                </>
              )}
              <div className="min-w-[200px] flex-1">
                <span className={lblCls}>{isAdj ? "Adjustment reason / Notes" : "Notes"}</span>
                <input id="doc-notes" className={fldCls} value={h.notes} onChange={(e) => set("notes", e.target.value)} placeholder={isAdj ? "e.g. Physical count 26-12-2026, damaged stock write-off…" : ""} />
              </div>
            </div>

            {/* ---- Totals strip ---- */}
            <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-0.5 rounded-lg bg-indigo-50 px-3 py-1.5 text-xs">
              {isAdj ? (
                <>
                  <span>➕ Stock In <b>Rs {money(adjInTotal)}</b></span>
                  <span className="text-rose-600">➖ Stock Out <b>Rs {money(adjOutTotal)}</b></span>
                  <span className="text-[13px]">Net Adjustment <b className={grand < 0 ? "text-rose-600" : grand > 0 ? "text-emerald-700" : "text-slate-800"}>Rs {money(grand)}</b></span>
                </>
              ) : (
                <>
                  <span>Subtotal <b>Rs {money(Math.round((afterPct + h.transportCharges + h.laborCharges) * 100) / 100)}</b></span>
                  <span className="text-slate-600">📦 Goods ST <b>Rs {money(goodsTax)}</b></span>
                  <span className="text-slate-600">🛠️ Services ({money(svcTotal)}) ST <b>Rs {money(svcTax)}</b></span>
                  <span>Sales Tax <b>Rs {money(Math.round(salesTax * 100) / 100)}</b></span>
                  <span>Further Tax ({ftRate}%) <b>Rs {money(furtherTax)}</b></span>
                  <span>Grand Total <b className="text-[13px] text-indigo-700">Rs {money(Math.round(grand * 100) / 100)}</b></span>
                  <span>Less AIT {aitSection} ({aitR}%) <b className="text-rose-600">−Rs {money(aitAmt)}</b></span>
                  <span>Net Payable <b className="text-[13px] text-emerald-700">Rs {money(netPayable)}</b></span>
                </>
              )}
            </div>
          </div>
          {isStockOutSale && h.warehouseId && (whStockLoading || whStockError) && <p className="text-xs text-amber-800">Stock preview {whStockLoading ? "loading…" : "unavailable"}; actual stock is checked on save.</p>}
          <div className="flex justify-end gap-2 pt-2">
            <Btn small tone="ghost" onClick={() => setShow(false)}>Cancel</Btn>
            <Btn small tone="success" onClick={save}>{isAdj ? "💾 Post Adjustment" : "💾 Save & Post"}</Btn>
          </div>
        </Modal>
      )}

      {convDoc && (
        <Modal title={`🔄 ${CONVERT[convDoc.docType].label} — ${convDoc.docNo}`} onClose={() => setConvDoc(null)} full>
          <div className="mb-4 text-sm leading-relaxed text-slate-600">
            اس آرڈر کی ہر لائن کی <b>اس بار بھیجی/وصول ہونے والی qty</b> لکھیں۔ باقی qty اسی آرڈر میں باقی رہے گی اور اگلی invoice اس سے بن سکے گی (جزوی ترسیل)۔ Qty = 0 والی لائن شامل نہیں ہوگی۔
          </div>
          <Table head={["Item", "Ordered", "Delivered", "Remaining", "اس بار Qty", "Rate"]}>
            {convRows.map((r, i) => (
              <tr key={r.lineId} className={r.remaining <= 0 ? "opacity-50" : ""}>
                <td className="px-3 py-2.5 text-sm font-medium">{r.description || "—"}{r.itemId && r.itemType !== "services" && conversionShortages.has(r.itemId) && <div role="status" className="text-xs text-amber-800">⚠ {conversionShortages.get(r.itemId)}</div>}</td>
                <td className="px-3 py-2.5 text-right text-sm">{r.ordered}</td>
                <td className="px-3 py-2.5 text-right text-sm text-emerald-700">{r.delivered}</td>
                <td className="px-3 py-2.5 text-right text-sm font-bold text-indigo-700">{r.remaining}</td>
                <td className="px-3 py-2.5 text-right">
                  <input type="number" min={0} max={r.remaining} className="w-32 border-b-2 border-slate-300 bg-transparent px-2 py-1.5 text-right text-base font-semibold outline-none focus:border-indigo-500"
                    value={r.qty || ""} placeholder="0" disabled={r.remaining <= 0}
                    onChange={(e) => setConvRows(convRows.map((x, xi) => xi === i ? { ...x, qty: Math.min(x.remaining, Math.max(0, Number(e.target.value) || 0)) } : x))} />
                </td>
                <td className="px-3 py-2.5 text-right text-sm">{money(r.rate)}</td>
              </tr>
            ))}
          </Table>
          <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
            <Btn tone="ghost" onClick={() => setConvRows(convRows.map((r) => ({ ...r, qty: r.remaining })))}>✓ Remaining سب (Full)</Btn>
            <div className="flex gap-2">
              <Btn tone="ghost" onClick={() => setConvDoc(null)}>Cancel</Btn>
              <Btn tone="success" onClick={doConvert} disabled={convBusy}>{convBusy ? "Creating…" : `🔄 ${CONVERT[convDoc.docType].target} بنائیں`}</Btn>
            </div>
          </div>
        </Modal>
      )}

      {view && (
        <Modal title={`${view.document.docType} ${view.document.docNo}`} onClose={() => setView(null)} full>
          <div className="no-print mb-3 flex flex-wrap items-center gap-2">
            {FBR_TYPES.includes(view.document.docType) && <FbrStatusBadge status={view.document.fbrStatus} />}
            {view.document.fbrInvoiceNo && <span className="font-mono text-xs text-slate-600">IRN: {view.document.fbrInvoiceNo} · USIN: {view.document.fbrUsin}</span>}
            {FBR_TYPES.includes(view.document.docType) && view.document.fbrStatus !== "synced" && (
              <Btn small tone="success" onClick={() => syncFbr(view.document.id)}>📡 Sync to FBR</Btn>
            )}
            {view.document.docType !== "ADJ" && (
              <Btn small tone={viewKind === "challan" ? "amber" : "ghost"} onClick={() => setViewKind(viewKind === "challan" ? "doc" : "challan")}>
                {viewKind === "challan" ? "🧾 Invoice" : "🚚 Delivery Challan"}
              </Btn>
            )}
            {view.document.status !== "Cancelled" && view.document.fbrStatus !== "synced" && (
              <Btn small tone="success" onClick={() => { const d = view.document; setView(null); triggerEdit(d); }}>✏️ Edit</Btn>
            )}
            {CONVERT[view.document.docType] && view.document.status !== "Cancelled" && (
              <Btn small tone="success" onClick={() => openConvert(view.document)}>🔄 {CONVERT[view.document.docType].label}</Btn>
            )}
            <span className="mx-1 text-slate-300">|</span>
            <Btn small tone="ghost" onClick={() => navView(-1)}>◀ Prev</Btn>
            <Btn small tone="ghost" onClick={() => navView(1)}>Next ▶</Btn>
            <Btn small tone="success" onClick={() => { setView(null); resetForm(); }}>+ New {title}</Btn>
            <span className="flex items-center gap-1">
              <input value={viewQ} onChange={(e) => setViewQ(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") jumpToDoc(viewQ); }}
                placeholder="🔍 Doc No + Enter" className="w-44 rounded-lg border border-slate-300 px-2 py-1.5 text-sm outline-none focus:border-indigo-500" />
              <Btn small tone="ghost" onClick={() => jumpToDoc(viewQ)}>Search</Btn>
            </span>
          </div>
          <div className="no-print mb-2 flex flex-wrap items-center gap-1">
            <span className="text-[11px] font-bold text-slate-500">🖨 Print format:</span>
            {(["A4", "A5", "Thermal"] as const).map((f) => (
              <button key={f} type="button" onClick={() => { setPrintFmt(f); if (f === "Thermal") setViewKind("doc"); }}
                className={`rounded-lg border px-2.5 py-1 text-[11px] font-bold ${printFmt === f ? "border-indigo-600 bg-indigo-600 text-white" : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50"}`}>{f}</button>
            ))}
            <span className="text-[11px] text-slate-400">PDF = Direct Print → Save as PDF · تمام فارمیٹ اردو+English</span>
          </div>
          {viewKind === "challan" && view.document.docType !== "ADJ" ? (
            <ChallanPrint view={view} partyName={partyName(view.document.partyId)} partyUrdu={partyUrdu(view.document.partyId)} itemUrduOf={itemUrduOf} ctx={printCtx} />
          ) : printFmt === "Thermal" ? (
            <ThermalInvoicePrint
              view={view}
              docTitle={DOC_PRINT_TITLE[view.document.docType] ?? title.toUpperCase()}
              partyLabel={docType === "PO" || docType === "PINV" || docType === "PRET" ? "Vendor" : "Customer"}
              partyName={partyName(view.document.partyId)}
              partyUrdu={partyUrdu(view.document.partyId)}
              salesmanName={smData?.rows.find((x) => String(x.id) === String(view.document.salesmanId ?? ""))?.name ?? ""}
              ctx={printCtx}
              itemUrduOf={itemUrduOf}
            />
          ) : (
          <DocumentPrint
            view={view}
            docTitle={DOC_PRINT_TITLE[view.document.docType] ?? title.toUpperCase()}
            partyLabel={docType === "PO" || docType === "PINV" || docType === "PRET" ? "Vendor" : "Customer"}
            partyName={partyName(view.document.partyId)}
            partyUrdu={partyUrdu(view.document.partyId)}
            salesmanName={smData?.rows.find((x) => String(x.id) === String(view.document.salesmanId ?? ""))?.name ?? ""}
            ctx={printCtx}
            itemUrduOf={itemUrduOf}
            compact={printFmt === "A5"}
          />
          )}


          {view.delivery && view.delivery.lines.length > 0 && (
            <div className="mt-4 rounded-xl border border-indigo-200 bg-indigo-50/50 p-3">
              <h3 className="mb-2 text-xs font-bold text-indigo-900">🚚 Delivery Progress — اس آرڈر سے اب تک کی ترسیل / وصولی</h3>
              <Table head={["Item", "Ordered", "Delivered", "Remaining"]}>
                {view.delivery.lines.map((l) => (
                  <tr key={l.lineId} className={l.remaining <= 0 ? "text-slate-400" : ""}>
                    <td className="px-2 py-1 text-xs">{l.description ?? "—"}</td>
                    <td className="px-2 py-1 text-right text-xs">{l.ordered}</td>
                    <td className="px-2 py-1 text-right text-xs font-bold text-emerald-700">{l.delivered}</td>
                    <td className="px-2 py-1 text-right text-xs font-bold text-indigo-700">{l.remaining}</td>
                  </tr>
                ))}
              </Table>
              {view.delivery.invoices.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5 text-[11px]">
                  <span className="font-bold text-slate-500">Linked documents:</span>
                  {view.delivery.invoices.map((iv) => (
                    <button key={iv.id} className="rounded bg-white px-2 py-0.5 font-mono font-bold text-indigo-700 shadow-sm hover:underline"
                      onClick={async () => { setViewKind("doc"); setView(await api(`/api/documents?id=${iv.id}`)); }}>
                      {iv.docNo} · {money(iv.grandTotal)}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Render attached files for commercial documents */}
          {view.document.documents && (
            <div className="mt-4 rounded-xl border p-4 bg-slate-50">
              <h3 className="font-bold text-xs text-slate-800 mb-2">📁 Attached Supporting Documentation &amp; Gate Passes</h3>
              <div className="flex flex-wrap gap-3">
                {view.document.documents.split(",").filter(Boolean).map((url, idx) => (
                  <a key={idx} href={url} target="_blank" rel="noreferrer" className="flex items-center gap-2 bg-white rounded-lg border px-3 py-2 text-xs font-semibold text-indigo-700 hover:bg-slate-100 shadow-sm">
                    <span>📄 Supporting File {idx + 1}</span>
                  </a>
                ))}
              </div>
            </div>
          )}

          <div className="no-print mt-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex gap-2">
              <Btn tone="ghost" onClick={() => navView(-1)}>◀ Prev</Btn>
              <Btn tone="ghost" onClick={() => navView(1)}>Next ▶</Btn>
            </div>
            <div className="flex gap-2">
              <Btn tone="ghost" onClick={() => window.print()}>🖨️ Direct Print</Btn>
              <Btn tone="ghost" onClick={() => window.print()}>📄 Save as PDF</Btn>
              <Btn tone="ghost" onClick={exportViewExcel}>⬇️ Excel</Btn>
              <Btn tone="success" onClick={() => { setView(null); resetForm(); }}>+ New</Btn>
              <Btn onClick={() => setView(null)}>Close</Btn>
            </div>
          </div>
        </Modal>
      )}
      {toast}
    </div>
  );
}

/* ------------------------------------------------------------------
   Delivery Challan print: items + qty + unit only (no prices/taxes),
   so the godown can dispatch goods exactly as listed. Carries the
   bilty/driver record when present.
------------------------------------------------------------------- */
function ChallanPrint({
  view, partyName, partyUrdu = "", itemUrduOf, ctx,
}: {
  view: { document: Doc; lines: DocLine[] };
  partyName: string;
  partyUrdu?: string;
  itemUrduOf: (itemId?: number | null) => string;
  ctx: PrintContext;
}) {
  const d = view.document;
  const lines = view.lines;
  const docDate = new Date(d.date);
  const dateStr = `${String(docDate.getDate()).padStart(2, "0")}-${String(docDate.getMonth() + 1).padStart(2, "0")}-${docDate.getFullYear()}`;
  const b = "border border-slate-900";
  const cell = `${b} px-1.5 py-1 align-top`;
  const cust = isWalkinDoc(d);
  const totQty = lines.reduce((a, l) => a + Number(l.qty || 0), 0);
  const dispName = cust ? (d.walkinName || "WALK-IN CUSTOMER") : partyName;
  const dispAddr = cust
    ? [d.walkinAddress, d.walkinCity].filter(Boolean).join(", ")
    : "";

  return (
    <div className="print-area mx-auto w-full max-w-[1050px] bg-white p-5 font-sans text-slate-900">
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          {ctx.letterhead?.headerImage ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={ctx.letterhead.headerImage} alt="" className="h-16 w-16 rounded object-contain" />
          ) : (
            <div className="grid h-16 w-16 place-items-center rounded-lg border-2 border-slate-900 text-xl font-black">AE</div>
          )}
          <div>
            <h1 className="text-2xl font-extrabold italic tracking-tight">{ctx.companyName}</h1>
            {ctx.branchName && (
              <div className="mt-0.5 inline-block bg-slate-900 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">
                {ctx.branchName}{ctx.isHeadOffice ? " (Head Office)" : ""}
              </div>
            )}
            {ctx.address && <div className="mt-0.5 text-[11px] leading-snug">{ctx.address}</div>}
            <div className="text-[11px] leading-snug">
              {[ctx.phone, ctx.email].filter(Boolean).join("  ·  ")}
            </div>
            <div className="text-[11px] font-semibold leading-snug">
              {[ctx.ntn ? `NTN: ${ctx.ntn}` : null, ctx.strn ? `STRN: ${ctx.strn}` : null].filter(Boolean).join("   ")}
            </div>
          </div>
        </div>
        <div className="text-right">
          <div className="text-[10px] text-slate-500">Page 1 of 1</div>
          <div className="mt-6 border-2 border-slate-900 px-5 py-1 text-lg font-black tracking-wide">DELIVERY CHALLAN</div>
        </div>
      </div>

      <div className="mt-3 grid gap-3 md:grid-cols-[1fr_240px]">
        <div className={`${b} p-2 text-[12px]`}>
          <div className="flex gap-2"><span className="w-24 font-bold">Party</span><span>:</span><b className="uppercase">{dispName}</b></div>
          {!cust && partyUrdu && <div className="flex gap-2"><span className="w-24" /><span>:</span><span>{partyUrdu}</span></div>}
          {(cust ? dispAddr : "") && <div className="flex gap-2"><span className="w-24">Address</span><span>:</span><span>{dispAddr}</span></div>}
          {(d.biltyNo || d.biltyDate || d.driverName || d.driverPhone) && (
            <div className="flex flex-wrap gap-x-4">
              {d.biltyNo && <span><b>Bilty #</b> {d.biltyNo}</span>}
              {d.biltyDate && <span><b>Bilty Date</b> {String(d.biltyDate).slice(0, 10)}</span>}
              {d.driverName && <span><b>Driver</b> {d.driverName}</span>}
              {d.driverPhone && <span><b>Driver Phone</b> {d.driverPhone}</span>}
            </div>
          )}
          {d.notes && <div className="flex gap-2"><span className="w-24">Notes</span><span>:</span><span>{d.notes}</span></div>}
        </div>
        <div className={`${b} p-2 text-[12px]`}>
          {[["Challan #", d.docNo], ["Date", dateStr], ["Ref Invoice", d.docNo]].map(([k, v], i) => (
            <div key={k} className={`flex items-center justify-between gap-2 ${i ? "mt-1" : ""}`}>
              <span className="font-bold">{k}</span>
              <span className="min-w-[110px] border-b border-slate-900 px-1 text-center font-mono">{v || " "}</span>
            </div>
          ))}
        </div>
      </div>

      {/* ---- Challan lines: item, qty and unit only ---- */}
      <table className="mt-3 w-full border-collapse text-[12px]">
        <thead>
          <tr className="bg-slate-100 text-center">
            <th className={`${cell} w-[40px]`}>Sr</th>
            <th className={`${cell} text-left`}>Particulars</th>
            <th className={`${cell} w-[90px] text-right`}>Qty</th>
            <th className={`${cell} w-[70px]`}>Unit</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={i}>
              <td className={`${cell} text-center`}>{i + 1}</td>
              <td className={cell}><div className="font-semibold uppercase">{l.description || "—"}</div>{itemUrduOf(l.itemId) && <div className="text-[11px] text-slate-600">{itemUrduOf(l.itemId)}</div>}</td>
              <td className={`${cell} text-right font-semibold`}>{l.qty}</td>
              <td className={`${cell} text-center`}>{l.unit || "—"}</td>
            </tr>
          ))}
          <tr className="bg-slate-50 font-bold">
            <td className={cell} colSpan={2}>Total Qty :</td>
            <td className={`${cell} text-right`}>{Math.round(totQty * 100) / 100}</td>
            <td className={cell} />
          </tr>
        </tbody>
      </table>

      <div className="mt-12 flex items-end justify-between gap-6 text-[11px]">
        <div className="w-44 border-t border-slate-900 pt-1 text-center">Prepared By</div>
        <div className="w-44 border-t border-slate-900 pt-1 text-center">Driver Signature</div>
        <div className="w-44 border-t border-slate-900 pt-1 text-center">Received By (Godown)</div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------
   Thermal (80mm) invoice print — bilingual, monospace receipt style.
------------------------------------------------------------------- */
function ThermalInvoicePrint({
  view, docTitle, partyLabel, partyName, partyUrdu, salesmanName, ctx, itemUrduOf,
}: {
  view: { document: Doc; lines: DocLine[] };
  docTitle: string; partyLabel: string; partyName: string; partyUrdu: string; salesmanName: string;
  ctx: PrintContext; itemUrduOf: (itemId?: number | null) => string;
}) {
  const d = view.document;
  const lines = view.lines;
  const docDate = new Date(d.date);
  const dateStr = `${String(docDate.getDate()).padStart(2, "0")}-${String(docDate.getMonth() + 1).padStart(2, "0")}-${docDate.getFullYear()}`;
  const cust = isWalkinDoc(d);
  const net = lines.reduce((a, l) => a + (l.adjDirection === "out" ? -num(l.amount) : num(l.amount)), 0);
  const totST = lines.reduce((a, l) => a + num(l.salesTax), 0);
  const totQty = lines.reduce((a, l) => a + num(l.qty), 0);
  const charges = num(d.transportCharges) + num(d.laborCharges);
  const grand = d.grandTotal == null ? r2(net + totST + num(d.furtherTax) + charges) : num(d.grandTotal);
  const payable = d.docType === "ADJ" ? grand : Math.max(0, r2(grand - num(d.aitAmount)));
  const sep = <div className="border-t border-dashed border-slate-900 my-1.5" />;
  const dispParty = cust ? (d.walkinName || "WALK-IN CUSTOMER") : partyName;
  return (
    <div className="print-area mx-auto w-full max-w-[330px] bg-white p-3 font-mono text-[12px] leading-tight text-slate-900">
      <div className="text-center">
        <div className="text-[15px] font-extrabold">{ctx.companyName}</div>
        {ctx.branchName && <div className="text-[11px] font-bold">{ctx.branchName}{ctx.isHeadOffice ? " (Head Office)" : ""}</div>}
        {ctx.address && <div className="text-[10px]">{ctx.address}</div>}
        <div className="text-[10px]">{[ctx.phone, ctx.email].filter(Boolean).join(" · ")}</div>
        <div className="text-[10px] font-semibold">{[ctx.ntn ? `NTN: ${ctx.ntn}` : null, ctx.strn ? `STRN: ${ctx.strn}` : null].filter(Boolean).join("  ")}</div>
      </div>
      {sep}
      <div className="text-center text-[14px] font-extrabold tracking-wide">{docTitle}</div>
      <div className="flex justify-between"><span>{d.docNo}</span><span>{dateStr}</span></div>
      {sep}
      <div><span className="font-bold">{partyLabel}:</span> <b>{dispParty}</b></div>
      {!cust && partyUrdu && <div>{partyUrdu}</div>}
      {(d.walkinPhone || partyUrdu) && <div className="text-[11px]">{d.walkinPhone ?? ""}</div>}
      <div className="flex justify-between text-[11px]"><span>Items: {lines.length} · Qty: {Math.round(totQty * 100) / 100}</span>{salesmanName && <span>Salesman: {salesmanName}</span>}</div>
      {sep}
      {lines.map((l, i) => {
        const amt = l.adjDirection === "out" ? -num(l.amount) : num(l.amount);
        return (
          <div key={i} className="mb-1">
            <div className="flex justify-between gap-2"><span className="font-bold uppercase">{l.description || "—"}</span><span>{money(amt)}</span></div>
            {itemUrduOf(l.itemId) && <div className="text-[11px] text-slate-700">{itemUrduOf(l.itemId)}</div>}
            <div className="flex justify-between text-[11px] text-slate-600">
              <span>{num(l.qty)} {l.unit || ""} × {money(num(l.rate))}{num(l.discountPct) ? ` · Disc ${num(l.discountPct)}%` : ""}</span>
              {num(l.salesTax) > 0 && <span>ST {money(num(l.salesTax))}</span>}
            </div>
          </div>
        );
      })}
      {sep}
      <div className="flex justify-between"><span>Net Total</span><span>{money(net)}</span></div>
      {totST > 0 && <div className="flex justify-between"><span>Sales Tax</span><span>{money(totST)}</span></div>}
      {num(d.furtherTax) > 0 && <div className="flex justify-between"><span>Further Tax</span><span>{money(num(d.furtherTax))}</span></div>}
      {num(d.transportCharges) > 0 && <div className="flex justify-between"><span>Transport</span><span>{money(num(d.transportCharges))}</span></div>}
      {num(d.laborCharges) > 0 && <div className="flex justify-between"><span>Labor</span><span>{money(num(d.laborCharges))}</span></div>}
      {num(d.aitAmount) > 0 && <>
        <div className="flex justify-between"><span>Grand Total (before AIT)</span><span>{money(grand)}</span></div>
        <div className="flex justify-between"><span>Less AIT u/s 153</span><span>-{money(num(d.aitAmount))}</span></div>
      </>}
      <div className="mt-0.5 flex justify-between border-y border-slate-900 py-0.5 text-[14px] font-extrabold"><span>{num(d.aitAmount)>0?"NET PAYABLE":"GRAND TOTAL"}</span><span>{money(payable)}</span></div>
      <div className="text-center text-[10px] italic">{(payable < 0 ? "LESS " : "") + amountInWords(Math.abs(payable)).toUpperCase()} ONLY</div>
      {num(d.paidAmount) > 0 && <div className="flex justify-between"><span>Paid ({d.paymentMode})</span><span>{money(num(d.paidAmount))}</span></div>}
      {(d.biltyNo || d.driverName) && (
        <div className="mt-1 text-[11px]">
          {d.biltyNo && <div>Bilty #: {d.biltyNo}{d.biltyDate ? ` · ${String(d.biltyDate).slice(0, 10)}` : ""}</div>}
          {d.driverName && <div>Driver: {d.driverName}{d.driverPhone ? ` · ${d.driverPhone}` : ""}</div>}
        </div>
      )}
      {sep}
      <div className="mt-6 flex justify-between text-[10px]"><span className="border-t border-slate-900 pt-0.5">Signature</span><span>شکریہ!</span></div>
      <div className="mt-1 text-center text-[10px]">— Thank you —</div>
    </div>
  );
}

/* ------------------------------------------------------------------
   Trade-style document print (Invoice / Quotation / Order / Return).
   Company + Branch at top with address & tax registration, customer /
   vendor box, right-hand document-number box, and a line grid carrying
   Gross, Discount (%age + Amount), Net, Sales Tax and AIT — tax columns
   are printed only when they carry a value.
------------------------------------------------------------------- */
function DocumentPrint({
  view, docTitle, partyLabel, partyName, partyUrdu = "", salesmanName, ctx, itemUrduOf, compact = false,
}: {
  view: { document: Doc; lines: DocLine[] };
  docTitle: string; partyLabel: string; partyName: string; partyUrdu?: string; salesmanName: string; ctx: PrintContext;
  itemUrduOf: (itemId?: number | null) => string;
  compact?: boolean;
}) {
  const lines = view.lines as unknown as PrintLine[];
  const d = view.document;
  const docDate = new Date(d.date);
  const dateStr = `${String(docDate.getDate()).padStart(2, "0")}-${String(docDate.getMonth() + 1).padStart(2, "0")}-${docDate.getFullYear()}`;

  const row = (l: PrintLine) => {
    const gross = Number(l.qty) * Number(l.rate);
    const discPct = Number(l.discountPct ?? 0);
    const discAmt = Number(l.discountAmt ?? 0) || Math.round(((gross * discPct) / 100) * 100) / 100;
    return { gross: r2(gross), discPct, discAmt: r2(discAmt), net: l.adjDirection === "out" ? -Number(l.amount) : Number(l.amount) };
  };
  const calc = lines.map(row);
  const showST = lines.some((l) => !l.taxExempt && Number(l.salesTax ?? 0) > 0);
  const showAIT = lines.some((l) => Number(l.aitAmount ?? 0) > 0);

  const totQty = lines.reduce((a, l) => a + Number(l.qty), 0);
  const totGross = calc.reduce((a, c) => a + c.gross, 0);
  const totDisc = calc.reduce((a, c) => a + c.discAmt, 0) + Number(d.discountLumpsum ?? 0);
  const totNet = calc.reduce((a, c) => a + c.net, 0);
  const totST = lines.reduce((a, l) => a + Number(l.salesTax ?? 0), 0);
  const totFT = Number(d.furtherTax ?? 0);
  const totAIT = Number(d.aitAmount ?? 0);
  const charges = Number(d.transportCharges ?? 0) + Number(d.laborCharges ?? 0);
  const netTotal = r2(totNet + totST + totFT + charges);
  const grand = d.grandTotal == null ? netTotal : num(d.grandTotal);
  const payable = d.docType === "ADJ" ? grand : Math.max(0, r2(grand - totAIT));

  const b = "border border-slate-900";
  const cell = compact ? `${b} px-1 py-0.5 align-top` : `${b} px-1.5 py-1 align-top`;
  const cust = isWalkinDoc(d);

  return (
    <div className={compact ? "print-area mx-auto w-full max-w-[760px] bg-white p-3 font-sans text-slate-900" : "print-area mx-auto w-full max-w-[1050px] bg-white p-5 font-sans text-slate-900"}>
      {/* ---- Letterhead: brand mark + company + branch + address, title at right ---- */}
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          {ctx.letterhead?.headerImage ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={ctx.letterhead.headerImage} alt="" className="h-16 w-16 rounded object-contain" />
          ) : (
            <div className="grid h-16 w-16 place-items-center rounded-lg border-2 border-slate-900 text-xl font-black">AE</div>
          )}
          <div>
            <h1 className="text-2xl font-extrabold italic tracking-tight">{ctx.companyName}</h1>
            {ctx.branchName && (
              <div className="mt-0.5 inline-block bg-slate-900 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">
                {ctx.branchName}{ctx.isHeadOffice ? " (Head Office)" : ""}
              </div>
            )}
            {ctx.address && <div className="mt-0.5 text-[11px] leading-snug">{ctx.address}</div>}
            <div className="text-[11px] leading-snug">
              {[ctx.phone, ctx.email].filter(Boolean).join("  ·  ")}
            </div>
            <div className="text-[11px] font-semibold leading-snug">
              {[ctx.ntn ? `NTN: ${ctx.ntn}` : null, ctx.strn ? `STRN: ${ctx.strn}` : null].filter(Boolean).join("   ")}
            </div>
          </div>
        </div>
        <div className="text-right">
          <div className="text-[10px] text-slate-500">Page 1 of 1</div>
          <div className="mt-6 border-2 border-slate-900 px-5 py-1 text-lg font-black tracking-wide">{docTitle}</div>
        </div>
      </div>

      {/* ---- Party block + document numbers ---- */}
      <div className="mt-3 grid gap-3 md:grid-cols-[1fr_240px]">
        <div className={`${b} p-2 text-[12px]`}>
          <div className="flex gap-2"><span className="w-20 font-bold">{partyLabel}</span><span className="font-bold">:</span><b className="uppercase">{cust ? d.walkinName || "WALK-IN CUSTOMER" : partyName}</b></div>
          {!cust && partyUrdu && <div className="flex gap-2"><span className="w-20" /><span>:</span><span>{partyUrdu}</span></div>}
          <div className="flex gap-2"><span className="w-20">Address</span><span>:</span><span>{[d.walkinAddress, d.walkinCity].filter(Boolean).join(", ") || " "}</span></div>
          <div className="flex gap-2"><span className="w-20">Phone</span><span>:</span><span>{d.walkinPhone || " "}</span></div>
          <div className="flex gap-2"><span className="w-20">Project</span><span>:</span><span>{d.notes ? d.notes.slice(0, 40) : " "}</span></div>
          <div className="flex gap-2"><span className="w-20 font-bold">Salesman</span><span className="font-bold">:</span><b>{salesmanName || " "}</b></div>
          <div className="mt-1 border-t border-dashed border-slate-400 pt-1">
            <div className="flex gap-2"><span className="w-20 font-bold">Send Info</span>
              <span className="flex-1 grid grid-cols-2 gap-x-4">
                <span className="border-b border-dotted border-slate-500">Veh No. :</span><span className="border-b border-dotted border-slate-500">Driver : {d.driverName || ""}</span>
                <span className="col-span-2 border-b border-dotted border-slate-500">Other Info : {d.biltyNo ? `Bilty ${d.biltyNo}` : ""}</span>
                <span className="col-span-2">Mobile : {d.walkinPhone || d.driverPhone || " "}</span>
              </span>
            </div>
          </div>
          <div className="mt-1 text-[11px]">Payment : <b className="uppercase">{d.paymentMode}</b>{Number(d.paidAmount) > 0 && <> · Paid: <b>{money(d.paidAmount)}</b></>}</div>
        </div>
        <div className={`${b} p-2 text-[12px]`}>
          {[["Invoice #", d.docNo], ["Date", dateStr], ...(d.biltyNo ? [["Bilty #", d.biltyNo]] : []), ...(d.biltyDate ? [["Bilty Date", String(d.biltyDate).slice(0, 10)]] : []), ["Order #", ""], ["PO #", ""], ["BO #", ""]].map(([k, v], i) => (
            <div key={k} className={`flex items-center justify-between gap-2 ${i ? "mt-1" : ""}`}>
              <span className="font-bold">{k}</span>
              <span className="min-w-[110px] border-b border-slate-900 px-1 text-center font-mono">{v || " "}</span>
            </div>
          ))}
        </div>
      </div>

      {/* ---- Line items ---- */}
      <table className="mt-3 w-full border-collapse text-[11.5px]">
        <thead>
          <tr className="bg-slate-100 text-center">
            <th className={`${cell} w-[34px]`}>Sr</th>
            <th className={`${cell} text-left`}>Particulars</th>
            <th className={`${cell} w-[52px] text-right`}>Qty</th>
            <th className={`${cell} w-[58px]`}>Unit</th>
            <th className={`${cell} w-[80px] text-right`}>Rate</th>
            <th className={`${cell} w-[86px] text-right`}>Gross Amount</th>
            <th className={`${cell} w-[46px] text-right`}>%age</th>
            <th className={`${cell} w-[80px] text-right`}>Amount</th>
            <th className={`${cell} w-[86px] text-right`}>Net Amount</th>
            {showST && <th className={`${cell} w-[46px] text-right`}>GST %</th>}
            {showST && <th className={`${cell} w-[82px] text-right`}>Sales Tax</th>}
            {showAIT && <th className={`${cell} w-[82px] text-right`}>AIT u/s 153</th>}
          </tr>
        </thead>
        <tbody>
          {lines.map((l, i) => {
            const c = calc[i];
            return (
              <tr key={i}>
                <td className={`${cell} text-center`}>{i + 1}</td>
                <td className={cell}>
                  <div className="font-semibold uppercase">{l.description || "—"}</div>
                  {itemUrduOf(l.itemId) && <div className="text-[11px] text-slate-600">{itemUrduOf(l.itemId)}</div>}
                  {l.taxExempt && <div className="text-[10px] italic text-slate-500">Exempt supply (6th Sch.)</div>}
                </td>
                <td className={`${cell} text-right`}>{l.qty}</td>
                <td className={`${cell} text-center`}>{l.unit || "—"}</td>
                <td className={`${cell} text-right`}>{money(l.rate)}</td>
                <td className={`${cell} text-right`}>{money(c.gross)}</td>
                <td className={`${cell} text-right`}>{c.discPct || " "}</td>
                <td className={`${cell} text-right`}>{c.discAmt ? money(c.discAmt) : " "}</td>
                <td className={`${cell} text-right font-semibold`}>{money(c.net)}</td>
                {showST && <td className={`${cell} text-right`}>{l.taxExempt ? "EX" : Number(l.salesTaxRate ?? 0) || " "}</td>}
                {showST && <td className={`${cell} text-right`}>{Number(l.salesTax ?? 0) ? money(l.salesTax) : " "}</td>}
                {showAIT && <td className={`${cell} text-right`}>{Number(l.aitAmount ?? 0) ? money(l.aitAmount) : " "}</td>}
              </tr>
            );
          })}
          {/* Totals */}
          <tr className="bg-slate-50 font-bold">
            <td className={cell} colSpan={2}>Total :</td>
            <td className={`${cell} text-right`}>{Math.round(totQty * 100) / 100}</td>
            <td className={cell} colSpan={2} />
            <td className={`${cell} text-right`}>{money(totGross)}</td>
            <td className={cell} colSpan={2} />
            <td className={`${cell} text-right`}>{money(totNet)}</td>
            {showST && <td className={cell} colSpan={2} />}
            {showAIT && <td className={cell} />}
          </tr>
        </tbody>
      </table>

      {/* ---- Tax / charge summary, zero values omitted ---- */}
      <div className="mt-2 ml-auto w-[330px] text-[12px]">
        {totST > 0 && <SumRow label="Sales Tax" value={totST} />}
        {totFT > 0 && <SumRow label="Further Tax u/s 3(1A)" value={totFT} />}
        {Number(d.transportCharges ?? 0) > 0 && <SumRow label="Transport Charges" value={Number(d.transportCharges)} />}
        {Number(d.laborCharges ?? 0) > 0 && <SumRow label="Labor Charges" value={Number(d.laborCharges)} />}
        {totAIT > 0 && <>
          <SumRow label="Grand Total (before AIT)" value={grand} bold />
          <SumRow label="Less AIT u/s 153 (withholding)" value={-totAIT} />
        </>}
        <div className={`mt-1 flex items-center justify-between border-2 border-slate-900 px-2 py-1 font-extrabold`}>
          <span>{totAIT>0?"Net Payable :":"Grand Total :"}</span><span>{money(payable)}</span>
        </div>
        <div className="mt-0.5 text-right text-[10px] italic">{payable < 0 ? "LESS " : ""}{amountInWords(Math.abs(payable)).toUpperCase()} ONLY</div>
      </div>

      {/* ---- Footer: posted by + signature ---- */}
      <div className="mt-12 flex items-end justify-between text-[11px]">
        <div className="italic">Posted by {ctx.postedBy || "_______"}</div>
        <div className="text-center">
          <div className="w-40 border-t border-slate-900" />
          <div className="mt-1">Signature</div>
        </div>
      </div>
    </div>
  );
}

function SumRow({ label, value, bold }: { label: string; value: number; bold?: boolean }) {
  return (
    <div className={`flex items-center justify-between border-x border-b border-slate-900 px-2 py-1 ${bold ? "font-bold" : ""}`}>
      <span>{label} :</span><span>{money(value)}</span>
    </div>
  );
}

function r2(n: number) { return Math.round((n + Number.EPSILON) * 100) / 100; }
function isWalkinDoc(d: Doc) { return !!d.partyId && !!d.walkinName; }
