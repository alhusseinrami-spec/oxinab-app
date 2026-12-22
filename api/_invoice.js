// Invoices (the stamped Oxinab invoice), made in the command center's Invoice tab.
// Each issued invoice: invoice/<year>-<number>-<time>.json, encrypted like orders and proformas.
// Numbers look like 202600125: the year, then a 5-digit count within that year.
import { put } from "@vercel/blob";
import { listAll } from "./_lib.js";
import { seal, open } from "./_orders.js";

const ts = () => String(Date.now()).padStart(15, "0");
const str = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const num = (v, lo, hi, d = 0) => { const n = Number(v); return isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n * 100) / 100)) : d; };
const DATE = /^\d{4}-\d{2}-\d{2}$/;

// Paper invoices before the app went up to 202600124, so the app's first 2026 invoice is 202600125.
const FIRST = { 2026: 125 };
const PATH = /^invoice\/(\d{4})-(\d{5,})-/;

export function cleanInvoice(d = {}) {
  const lines = (Array.isArray(d.lines) ? d.lines : []).slice(0, 200).map((l) => ({
    id: str(l.id, 24), n: str(l.n, 160), q: Math.round(num(l.q, 0, 99999, 1)), p: num(l.p, 0, 1e7), dc: num(l.dc, 0, 100),
    // np: the net unit price actually charged (from a sales offer), so the line total matches the offer to the cent.
    ...(l.np != null && isFinite(l.np) ? { np: num(l.np, 0, 1e7) } : {}),
  })).filter((l) => l.q > 0 && (l.n || l.id));
  if (!lines.length) throw new Error("no_lines");
  const today = new Date().toISOString().slice(0, 10);
  return {
    date: DATE.test(d.date) ? d.date : today, due: DATE.test(d.due) ? d.due : (DATE.test(d.date) ? d.date : today),
    cid: str(d.cid, 20), cl: str(d.cl, 20), order: /^[A-Z0-9]{6}$/.test(d.order || "") ? d.order : "",
    client: { name: str(d.client?.name, 80), co: str(d.client?.co, 80), phone: str(d.client?.phone, 30), addr: str(d.client?.addr, 200) },
    lines, disc: num(d.disc, 0, 1e7), tva: num(d.tva, 0, 50), ship: num(d.ship, 0, 1e7),
    notes: str(d.notes, 800),
  };
}
async function numbers(year) {
  return (await listAll(`invoice/${year}-`)).map((f) => f.pathname.match(PATH)).filter(Boolean).map((m) => +m[2]);
}
// The number the next invoice will get (shown in the tab before issuing).
export async function nextInvoiceNo(year = new Date().getUTCFullYear()) {
  const used = await numbers(year);
  const n = used.length ? Math.max(...used) + 1 : (FIRST[year] || 1);
  return year * 100000 + n;
}
export async function loadInvoices(limit = 60) {
  const files = (await listAll("invoice/")).sort((a, b) => b.pathname.localeCompare(a.pathname)).slice(0, limit);
  const read = async (b) => { const r = await fetch(b.url, { cache: "no-store" }); if (!r.ok) throw new Error("fetch"); return open(await r.text()); };
  const out = [];
  for (let i = 0; i < files.length; i += 20) out.push(...await Promise.all(files.slice(i, i + 20).map((f) => read(f).catch(() => null))));
  return out.filter(Boolean);
}
// Give a cleaned invoice its number and keep it. want: a number typed in the tab; used only if it is free.
export async function issueInvoice(doc, want) {
  const year = new Date().getUTCFullYear();
  const used = new Set(await numbers(year));
  let n = used.size ? Math.max(...used) + 1 : (FIRST[year] || 1);
  const w = Number(want);
  if (Number.isInteger(w) && Math.floor(w / 100000) === year && w % 100000 > 0 && !used.has(w % 100000)) n = w % 100000;
  const no = String(year * 100000 + n);
  const out = { ...doc, no, at: new Date().toISOString() };
  await put(`invoice/${year}-${String(n).padStart(5, "0")}-${ts()}.json`, seal(out), { access: "public", addRandomSuffix: true, contentType: "application/json", cacheControlMaxAge: 31536000 });
  return out;
}

// An invoice from a sales rep's offer: list price and discount per line, free goods at 100% off.
export function invoiceFromOffer(o, c, cid) {
  const lines = o.lines.flatMap((l) => {
    const lp = l.lp > 0 && l.lp >= l.p ? l.lp : l.p, fq = (l.fq || 0) + (l.fr || 0);
    let dc = lp > 0 && l.p < lp ? Math.round((1 - l.p / lp) * 1000) / 10 : 0;
    if (Math.abs(dc - Math.round(dc)) <= 0.1) dc = Math.round(dc); // 24.96% off from cent rounding reads as 25%
    return [{ id: l.id, n: l.n, q: l.q, p: lp, dc, np: l.p }, ...(fq ? [{ id: l.id, n: l.n, q: fq, p: lp, dc: 100, np: 0 }] : [])];
  });
  return cleanInvoice({
    order: o.ord || "", cid: cid ? String(cid) : "",
    client: { name: c.co || c.n || "", addr: [c.addr, c.area].filter(Boolean).join(", "), phone: c.tel || "" },
    lines, disc: o.disc, ship: o.ship, tva: o.vat || 0,
    notes: "Goods sold are non-returnable and non-exchangeable after 7 days from the date of receipt.\nInvoice payment in Lebanese Lira or US Dollars based on the official exchange rate.\nPrice includes delivery.",
  });
}
