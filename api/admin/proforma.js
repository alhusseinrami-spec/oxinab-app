import { json } from "../_lib.js";
import { staffGuard } from "../_staff.js";
import { cleanDoc, loadCfg, saveCfg, loadProformas, issueProforma } from "../_proforma.js";
import { salesGET, salesPOST } from "../_sales.js";
import { clientsGET, clientsPOST, ensureClients } from "../_accounts.js";
import { stockGET, stockPOST, stockForInvoice } from "../_stock.js";
import { cleanInvoice, loadInvoices, nextInvoiceNo, issueInvoice } from "../_invoice.js";

/* Proformas (quotes) sent to clients; the details are in _proforma.js.
   This route also serves the sales app (/api/sales is sent here with ?do=sales), since the free plan allows 12 routes.
   Invoices (the Invoice tab) use it too, with ?do=invoice.
   Accountants may make proformas and invoices; the sales team part stays owner only (see _sales.js). */
const isSales = (req) => new URL(req.url).searchParams.get("do") === "sales";
const isInvoice = (req) => new URL(req.url).searchParams.get("do") === "invoice";
// Client accounts, payments, statements and sales returns (the Clients tab), with ?do=clients. See _accounts.js.
const isClients = (req) => new URL(req.url).searchParams.get("do") === "clients";
// Stock: purchases, adjustments, movement log, costs and batches (the Stock tab), with ?do=stock. See _stock.js.
const isStock = (req) => new URL(req.url).searchParams.get("do") === "stock";

export async function GET(req) {
  if (isSales(req)) return salesGET(req);
  const { err } = await staffGuard(req); if (err) return err;
  if (isClients(req)) return clientsGET();
  if (isStock(req)) return stockGET(req);
  if (isInvoice(req)) { const [next, docs] = await Promise.all([nextInvoiceNo(), loadInvoices()]); return json({ next, docs }); }
  const [cfg, docs] = await Promise.all([loadCfg(), loadProformas()]);
  return json({ cfg, docs });
}
// Save the company details: { cfg }
export async function PUT(req) {
  const { err } = await staffGuard(req); if (err) return err;
  let b = {}; try { b = await req.json(); } catch {}
  return json({ ok: true, cfg: await saveCfg(b.cfg) });
}
// Issue a proforma: { doc } → it gets the next number and is kept for re-downloading.
export async function POST(req) {
  if (isSales(req)) return salesPOST(req);
  const { who, err } = await staffGuard(req); if (err) return err;
  let b = {}; try { b = await req.json(); } catch {}
  if (isClients(req)) return clientsPOST(b, who);
  if (isStock(req)) return stockPOST(b, who);
  if (isInvoice(req)) {
    let inv;
    try { inv = cleanInvoice(b.doc); } catch (e) { return json({ error: "invalid", detail: e.message }, 400); }
    const doc = await issueInvoice(inv, b.no);
    // The invoiced units leave the stock, unless the box "Take these units out of stock" was unticked.
    let moved = [];
    if (b.stock !== false) { try { moved = await stockForInvoice(doc, who.role === "owner" ? "Owner" : who.n); } catch (e) { console.error("invoice.stock_failed", doc.no, e && e.message); } }
    return json({ ok: true, doc, moved });
  }
  let doc;
  try { doc = cleanDoc(b.doc); } catch (e) { return json({ error: "invalid", detail: e.message }, 400); }
  const out = await issueProforma(doc);
  // The client gets an account in the Clients tab (or its missing financial number), if not there yet.
  try { await ensureClients([{ n: doc.client.name, co: doc.client.co, fin: doc.client.fin, tel: doc.client.phone, addr: doc.client.addr, note: `Added from proforma ${out.no}` }]); } catch (e) { console.error("proforma.client_failed", out.no, e && e.message); }
  return json({ ok: true, doc: out });
}
