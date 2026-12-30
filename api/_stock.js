/* Stock: every change to a product's stock goes through changeStock(), which updates the catalogue's stock numbers,
   the batches with their expiry dates, the average purchase cost, and writes one line per product to the movement log.
   The command center's Stock tab reads it at /api/admin/proforma?do=stock (the free plan allows 12 routes).

   Movement log  state "smv-YYYY-MM" (one record per month) and "smv-idx" (the months that exist):
                 [{ id, k, date, it (product), n (name), q (+ in / − out), bal (stock after; null if not tracked),
                    cost (average cost per unit at the time), amt (sale or return amount), cl (client), batch, ref, note, by, at }]
                 k: "in" purchase · "pcx" purchase cancelled · "adj" adjustment · "sale" invoice · "so" sales-app order
                    · "cx" order cancelled (back in) · "ret" sales return · "rcx" return cancelled · "set" stock typed in the Products tab
   Costs         state "cost":  { <product>: { avg, last, at } }  kept private (the catalogue file is public).
   Batches       state "batch": { <product>: [{ b, exp, q }] }  units are taken from the batch that expires first.
   Purchases     one encrypted file each, purchase/<year>-<number>.json, numbered PU-2026-0001…
                 { no, sup, sinv (supplier invoice no.), date, lines [{ id, n, q, cost, batch, exp }], note, void, by, at } */
import { randomBytes } from "node:crypto";
import { put } from "@vercel/blob";
import { json, listAll, loadCatalog, saveCatalog } from "./_lib.js";
import { getState, setState, seal, open } from "./_orders.js";
import PATCH from "./_catpatch.js";

const str = (v, max) => (typeof v === "string" ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim().slice(0, max) : "");
const num = (v, lo, hi, d = 0) => { const n = Number(typeof v === "string" ? v.trim().replace(",", ".") : v); return isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n * 1e4) / 1e4)) : d; };
const r2 = (v) => Math.round(v * 100) / 100;
const nid = () => randomBytes(6).toString("base64url").replace(/[-_]/g, "x");
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const today = () => new Date().toISOString().slice(0, 10);
const day = (v) => (DATE.test(v || "") ? v : today());
export const REASONS = { damaged: "Damaged", expired: "Expired", lost: "Lost or stolen", sample: "Free sample", count: "Stock count", use: "Own use", other: "Other" };

/* Costs: the saved costs, with the private cost per unit from _catpatch.js for a product that has none saved yet.
   A cost typed in the Stock tab or set by a purchase always wins; the next save keeps the filled-in ones. */
async function loadCosts() {
  const costs = (await getState("cost")) || {};
  for (const x of PATCH.items) if (x.cost > 0 && !costs[x.id]) costs[x.id] = { avg: r2(x.cost), last: r2(x.cost), at: "" };
  return costs;
}

/* ---------- The movement log ---------- */
const monthKey = (date) => "smv-" + date.slice(0, 7);
async function logMoves(moves) {
  if (!moves.length) return;
  const by = {};
  for (const m of moves) (by[m.date.slice(0, 7)] = by[m.date.slice(0, 7)] || []).push(m);
  const idx = (await getState("smv-idx")) || [];
  for (const [mo, list] of Object.entries(by)) {
    const cur = (await getState("smv-" + mo)) || [];
    await setState("smv-" + mo, cur.concat(list));
    if (!idx.includes(mo)) idx.push(mo);
  }
  await setState("smv-idx", idx.sort());
}
export async function loadMoves(from, to) {
  const idx = (await getState("smv-idx")) || [];
  const months = idx.filter((m) => (!from || m >= from.slice(0, 7)) && (!to || m <= to.slice(0, 7)));
  const out = [];
  for (const m of months) out.push(...((await getState("smv-" + m)) || []));
  return out.filter((x) => (!from || x.date >= from) && (!to || x.date <= to));
}

/* ---------- Changing stock ----------
   lines: [{ id, q (signed), cost?, batch?, exp?, amt? }]. meta: { k, date, ref, note, by, cl }.
   An increase on a product without stock tracking starts tracking it. A decrease never goes below 0.
   Returns what really moved: [[id, q signed]]. */
export async function changeStock(lines, meta) {
  lines = lines.filter((l) => l.id && l.q);
  if (!lines.length) return [];
  const c = await loadCatalog();
  if (c.version === "seed") return []; // never publish the built-in list over a real one
  const [costs, batches] = await Promise.all([loadCosts(), getState("batch").then((x) => x || {})]);
  const byId = new Map(c.data.items.map((i) => [i.id, i])), moved = [], moves = [], at = new Date().toISOString(), date = day(meta.date);
  let catChanged = false;
  for (const l of lines) {
    const it = byId.get(l.id); if (!it) continue;
    const tracked = it.s !== null && it.s !== undefined;
    let q = Math.round(l.q);
    if (q < 0 && tracked) q = -Math.min(it.s, -q);
    if (q < 0 && !tracked && meta.k !== "sale") continue; // nothing to take from
    const before = tracked ? it.s : 0;
    if (tracked || q > 0) { it.s = before + q; catChanged = true; }
    // Average cost: a purchase mixes its cost into what is in stock.
    const cst = costs[l.id] || { avg: 0, last: 0 };
    if (q > 0 && meta.k === "in" && l.cost > 0) {
      const have = Math.max(0, before);
      cst.avg = have + q > 0 ? r2((have * (cst.avg || l.cost) + q * l.cost) / (have + q)) : l.cost;
      cst.last = l.cost; cst.at = at; costs[l.id] = cst;
    }
    // Batches: an increase with a batch adds to it; a decrease takes from the named batch, then the soonest to expire.
    let bl = batches[l.id] || [];
    if (q > 0 && (l.batch || l.exp)) {
      const b = bl.find((x) => x.b === (l.batch || "") && x.exp === (l.exp || ""));
      if (b) b.q += q; else bl.push({ b: l.batch || "", exp: l.exp || "", q });
    } else if (q < 0) {
      let left = -q;
      const order = [...bl].sort((a, b) => (a.b === l.batch ? -1 : b.b === l.batch ? 1 : (a.exp || "9999") < (b.exp || "9999") ? -1 : 1));
      for (const b of order) { const t = Math.min(b.q, left); b.q -= t; left -= t; if (!left) break; }
      bl = bl.filter((b) => b.q > 0);
    }
    if (bl.length) batches[l.id] = bl; else delete batches[l.id];
    if (q) moved.push([l.id, q]);
    moves.push({
      id: nid(), k: meta.k, date, it: l.id, n: it.n, q, bal: tracked || q > 0 ? it.s : null, cost: (costs[l.id] && costs[l.id].avg) || 0,
      ...(l.amt !== undefined ? { amt: r2(l.amt) } : {}), ...(meta.cl ? { cl: meta.cl } : {}), ...(l.batch ? { batch: l.batch } : {}),
      ref: meta.ref || "", note: meta.note || "", by: meta.by || "", at,
    });
  }
  if (catChanged) await saveCatalog(c.data);
  await Promise.all([setState("cost", costs), setState("batch", batches), logMoves(moves)]);
  return moved;
}
// The Products tab published new stock numbers: write the differences in the log (no stock change, it already happened).
export async function logStockEdits(oldItems, newItems, by) {
  const old = new Map(oldItems.map((i) => [i.id, i])), at = new Date().toISOString(), date = today(), moves = [];
  const costs = await loadCosts();
  for (const i of newItems) {
    const o = old.get(i.id), a = o && o.s != null ? o.s : null, b = i.s != null ? i.s : null;
    if (a === b || (b === null)) continue;
    moves.push({ id: nid(), k: "set", date, it: i.id, n: i.n, q: b - (a || 0), bal: b, cost: (costs[i.id] && costs[i.id].avg) || 0, ref: "", note: a === null ? "Stock tracking started" : "Typed in the Products tab", by, at });
  }
  await logMoves(moves);
}

/* ---------- Purchases from suppliers ---------- */
const PPATH = /^purchase\/(\d{4})-(\d{4,})\.json$/;
async function readDoc(b) { const r = await fetch(b.url + "?v=" + Date.now(), { cache: "no-store" }); if (!r.ok) throw new Error("fetch"); return open(await r.text()); }
async function loadPurchases() {
  const files = (await listAll("purchase/")).filter((b) => PPATH.test(b.pathname)).sort((a, b) => b.pathname.localeCompare(a.pathname));
  const out = [];
  for (let i = 0; i < files.length; i += 20) out.push(...await Promise.all(files.slice(i, i + 20).map((f) => readDoc(f).catch(() => null))));
  return out.filter(Boolean);
}
const writePurchase = (d) => { const [, y, n] = d.no.match(/^PU-(\d{4})-(\d+)$/); return put(`purchase/${y}-${n}.json`, seal(d), { access: "public", addRandomSuffix: false, allowOverwrite: true, contentType: "application/json", cacheControlMaxAge: 60 }); };
function cleanPurchase(d) {
  const lines = (Array.isArray(d.lines) ? d.lines : []).slice(0, 300).map((l) => ({
    id: str(l.id, 24), n: str(l.n, 160), q: Math.round(num(l.q, 0, 999999)), cost: num(l.cost, 0, 1e7),
    batch: str(l.batch, 40), exp: DATE.test(l.exp || "") ? l.exp : "",
  })).filter((l) => l.id && l.q > 0);
  if (!lines.length) throw new Error("no_lines");
  return { sup: str(d.sup, 80), sinv: str(d.sinv, 40), date: day(d.date), lines, note: str(d.note, 400) };
}

/* ---------- Route ---------- */
// GET ?do=stock&from=YYYY-MM-DD&to=YYYY-MM-DD: the movement log for that period (default: the last 12 months), costs, batches, purchases.
export async function stockGET(req) {
  const u = new URL(req.url).searchParams;
  const to = DATE.test(u.get("to") || "") ? u.get("to") : today();
  const from = DATE.test(u.get("from") || "") ? u.get("from") : new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10);
  const [moves, costs, batches, purchases] = await Promise.all([loadMoves(from, to), loadCosts(), getState("batch"), loadPurchases()]);
  const y = new Date().getUTCFullYear();
  const last = purchases.map((p) => p.no.match(/^PU-(\d{4})-(\d+)$/)).filter((m) => m && +m[1] === y).reduce((a, m) => Math.max(a, +m[2]), 0);
  return json({ from, to, moves, costs: costs || {}, batches: batches || {}, purchases, nextPurchase: `PU-${y}-${String(last + 1).padStart(4, "0")}`, reasons: REASONS });
}
/* POST { op, ... }:
   purchase { doc }        stock in from a supplier, with cost, batch and expiry per line
   voidpurchase { no }     cancel it: the units go out again
   adjust { reason, date, note, lines: [{ id, q, batch }] }  q is + or −; for a stock count, q is the counted number
   cost { id, avg }        set a product's cost by hand (for stock that was there before purchases were recorded) */
export async function stockPOST(b, who) {
  const by = who.role === "owner" ? "Owner" : who.n || "Accountant";
  const bad = (e, s = 400) => json({ error: e }, s);
  switch (b.op) {
    case "purchase": {
      let d; try { d = cleanPurchase(b.doc || {}); } catch (e) { return bad(e.message); }
      const y = new Date().getUTCFullYear();
      let n = 0;
      for (const f of await listAll(`purchase/${y}-`)) { const m = f.pathname.match(PPATH); if (m) n = Math.max(n, +m[2]); }
      const out = { ...d, no: `PU-${y}-${String(n + 1).padStart(4, "0")}`, by, at: new Date().toISOString() };
      await writePurchase(out);
      out.moved = await changeStock(d.lines.map((l) => ({ id: l.id, q: l.q, cost: l.cost, batch: l.batch, exp: l.exp, amt: l.q * l.cost })), { k: "in", date: d.date, ref: out.no, note: d.sup, by });
      await writePurchase(out);
      console.log("stock.purchase", out.no, by);
      return json({ ok: true, doc: out });
    }
    case "voidpurchase": {
      const f = (await listAll("purchase/")).find((x) => x.pathname === `purchase/${String(b.no || "").replace(/^PU-/, "")}.json`);
      if (!f) return bad("not_found", 404);
      const d = await readDoc(f);
      if (d.void) return json({ ok: true, doc: d });
      d.void = { at: new Date().toISOString(), by };
      await writePurchase(d);
      await changeStock(d.lines.map((l) => ({ id: l.id, q: -l.q, batch: l.batch })), { k: "pcx", ref: d.no, note: "Purchase cancelled", by });
      return json({ ok: true, doc: d });
    }
    case "adjust": {
      const reason = REASONS[b.reason] ? b.reason : "other";
      let lines = (Array.isArray(b.lines) ? b.lines : []).slice(0, 300).map((l) => ({ id: str(l.id, 24), q: Math.round(num(l.q, -999999, 999999)), batch: str(l.batch, 40) })).filter((l) => l.id);
      if (reason === "count") {
        // A stock count: the difference between what was counted and what the app has.
        const c = await loadCatalog(), byId = new Map(c.data.items.map((i) => [i.id, i]));
        lines = lines.filter((l) => l.q >= 0).map((l) => { const it = byId.get(l.id); return { ...l, q: l.q - (it && it.s != null ? it.s : 0) }; });
      }
      lines = lines.filter((l) => l.q);
      if (!lines.length) return bad("no_change");
      const ref = "ADJ-" + Date.now().toString(36).toUpperCase().slice(-6);
      const moved = await changeStock(lines, { k: "adj", date: b.date, ref, note: [REASONS[reason], str(b.note, 300)].filter(Boolean).join(": "), by });
      return json({ ok: true, moved, ref });
    }
    case "cost": {
      const costs = await loadCosts(), id = str(b.id, 24), avg = num(b.avg, 0, 1e7);
      if (!id) return bad("bad_request");
      costs[id] = { ...(costs[id] || {}), avg: r2(avg), last: (costs[id] && costs[id].last) || r2(avg), at: new Date().toISOString() };
      await setState("cost", costs);
      return json({ ok: true, costs });
    }
  }
  return bad("bad_request");
}
// An invoice was issued: take its units out of stock (free units too). An invoice for a sales-app order whose stock
// was already taken out when the order was placed is skipped.
export async function stockForInvoice(inv, by) {
  if (inv.order) { const st = await getState("stk"); if (st && st[inv.order] && st[inv.order].out) return []; }
  const lines = inv.lines.filter((l) => l.id).map((l) => ({ id: l.id, q: -l.q, amt: r2(l.q * l.p * (1 - (l.dc || 0) / 100)) }));
  return changeStock(lines, { k: "sale", date: inv.date, ref: inv.no, cl: inv.cl || "", note: inv.client && inv.client.name || "", by });
}
