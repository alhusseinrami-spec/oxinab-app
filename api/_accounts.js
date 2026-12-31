/* Client accounts for the command center's Clients tab: who each client is, the payments they made,
   and the sales returns (goods they sent back). Invoices stay in _invoice.js; an invoice belongs to a client by
   its client id (cl), its Customer ID (cid = the client's code), or for older invoices the same phone number.
   Reached at /api/admin/proforma?do=clients (the free plan allows 12 routes). The owner and accountants may use it.

   Clients   state "acl":  [{ id, code, n, co, fin (financial number, الرقم المالي), k, tel, em, addr, area, terms (days to pay), lim (credit limit $),
                              ob (opening balance $, owed before the app), obd (its date), note, on, at, up }]
   Payments  state "apay": [{ id, cl, k: "pay" | "chg" | "disc", date, amt, m (method), ref, note, by, at }]
             pay = the client paid us (lowers the balance), chg = a charge added by hand (raises it),
             disc = a discount or amount written off (lowers it).
   Returns   one file each, return/<year>-<number>.json, encrypted like invoices. Numbers run SR-2026-0001, 0002…
             { no, cl, date, inv (the invoice it comes from, optional), lines [{ id, n, q, p, dc }], reason, restock,
               moved (units put back in stock), void, by, at } */
import { randomBytes } from "node:crypto";
import { put } from "@vercel/blob";
import { json, listAll } from "./_lib.js";
import { changeStock } from "./_stock.js";
import { getState, setState, seal, open } from "./_orders.js";
import { loadInvoices } from "./_invoice.js";
import { normPhone } from "./_drivers.js";

const str = (v, max) => (typeof v === "string" ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim().slice(0, max) : "");
const num = (v, lo, hi, d = 0) => { const n = Number(typeof v === "string" ? v.trim().replace(",", ".") : v); return isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n * 100) / 100)) : d; };
const nid = () => randomBytes(6).toString("base64url").replace(/[-_]/g, "x");
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const today = () => new Date().toISOString().slice(0, 10);
const day = (v, d = "") => (DATE.test(v || "") ? v : d);
export const KINDS = ["pharmacy", "hospital", "clinic", "doctor", "lab", "ngo", "company", "person", "other"];
export const METHODS = ["cash", "cheque", "transfer", "card", "whish", "omt", "other"];
const TX = ["pay", "chg", "disc"];

const loadClients = async () => (await getState("acl")) || [];
const saveClients = (l) => setState("acl", l.slice(-5000));
const loadPays = async () => (await getState("apay")) || [];
const savePays = (l) => setState("apay", l.slice(-8000));

function nextCode(list) {
  let n = 0;
  for (const c of list) { const m = String(c.code || "").match(/(\d+)$/); if (m) n = Math.max(n, +m[1]); }
  return "C" + String(n + 1).padStart(4, "0");
}
function cleanClient(c, old, list) {
  const n = str(c.n, 80), co = str(c.co, 80);
  if (!n && !co) throw new Error("name_needed");
  let code = str(c.code, 20).toUpperCase() || (old && old.code) || nextCode(list);
  if (list.some((x) => x.id !== (old && old.id) && String(x.code).toUpperCase() === code)) throw new Error("same_code");
  return {
    id: old ? old.id : nid(), code, n: n || co, co, fin: str(c.fin, 40), k: KINDS.includes(c.k) ? c.k : "pharmacy",
    tel: str(c.tel, 30), em: str(c.em, 80), addr: str(c.addr, 200), area: str(c.area, 60),
    terms: Math.round(num(c.terms, 0, 365, 30)), lim: num(c.lim, 0, 1e7), ob: num(c.ob, -1e7, 1e7), obd: day(c.obd, (old && old.obd) || today()),
    note: str(c.note, 600), on: c.on === undefined ? 1 : c.on ? 1 : 0,
    at: old ? old.at : new Date().toISOString(), up: new Date().toISOString(),
  };
}
function cleanPay(p, who) {
  const amt = num(p.amt, 0, 1e7);
  if (!(amt > 0)) throw new Error("amount_needed");
  return {
    id: nid(), cl: str(p.cl, 20), k: TX.includes(p.k) ? p.k : "pay", date: day(p.date, today()), amt,
    m: METHODS.includes(p.m) ? p.m : "cash", ref: str(p.ref, 60), note: str(p.note, 300), by: who, at: new Date().toISOString(),
  };
}

/* ---------- Clients from proformas, orders and the sales app ----------
   The same client is found by phone number, or by name when one of the two has no phone.
   Two different phone numbers are two different clients, even with the same name. */
const nameKey = (s) => String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
function findClient(list, x) {
  const d = normPhone(x.tel).slice(-8);
  if (d.length >= 6) { const c = list.find((c) => normPhone(c.tel).slice(-8) === d); if (c) return c; }
  const names = [x.n, x.co].map(nameKey).filter(Boolean);
  if (!names.length) return null;
  return list.find((c) => { const cd = normPhone(c.tel).slice(-8); if (d.length >= 6 && cd.length >= 6) return false; return [c.n, c.co].map(nameKey).some((k) => k && names.includes(k)); }) || null;
}
// Add one client account if it is new; a known client only gets the financial number when it had none.
function mergeClient(list, x) {
  if (!x || (!str(x.n, 80) && !str(x.co, 80))) return null;
  const old = findClient(list, x);
  if (old) {
    const fin = str(x.fin, 40);
    if (fin && !old.fin) { old.fin = fin; old.up = new Date().toISOString(); return "updated"; }
    return null;
  }
  try { list.push(cleanClient({ ...x, code: "", k: KINDS.includes(x.k) ? x.k : "other" }, null, list)); return "added"; } catch { return null; }
}
// Called when a proforma is made or the sales app orders or invoices, so the client lands in the Clients tab by itself.
export async function ensureClients(xs) {
  const list = await loadClients();
  const done = xs.map((x) => mergeClient(list, x)).filter(Boolean);
  if (done.length) await saveClients(list);
  return done;
}

/* ---------- Sales returns ---------- */
const RPATH = /^return\/(\d{4})-(\d{4,})\.json$/;
async function readReturn(b) { const r = await fetch(b.url + "?v=" + Date.now(), { cache: "no-store" }); if (!r.ok) throw new Error("fetch"); return open(await r.text()); }
async function loadReturns() {
  const files = (await listAll("return/")).filter((b) => RPATH.test(b.pathname)).sort((a, b) => b.pathname.localeCompare(a.pathname));
  const out = [];
  for (let i = 0; i < files.length; i += 20) out.push(...await Promise.all(files.slice(i, i + 20).map((f) => readReturn(f).catch(() => null))));
  return out.filter(Boolean);
}
const writeReturn = (d) => {
  const [, y, n] = d.no.match(/^SR-(\d{4})-(\d+)$/);
  return put(`return/${y}-${n}.json`, seal(d), { access: "public", addRandomSuffix: false, allowOverwrite: true, contentType: "application/json", cacheControlMaxAge: 60 });
};
function cleanReturn(d) {
  const lines = (Array.isArray(d.lines) ? d.lines : []).slice(0, 200).map((l) => ({
    id: str(l.id, 24), n: str(l.n, 160), q: Math.round(num(l.q, 0, 99999, 1)), p: num(l.p, 0, 1e7), dc: num(l.dc, 0, 100),
  })).filter((l) => l.q > 0 && (l.n || l.id)).map((l) => ({ ...l, n: l.n || l.id }));
  if (!lines.length) throw new Error("no_lines");
  if (!str(d.cl, 20)) throw new Error("client_needed");
  return { cl: str(d.cl, 20), date: day(d.date, today()), inv: str(d.inv, 12), lines, reason: str(d.reason, 400), restock: d.restock ? 1 : 0 };
}
// Put returned units back in the catalogue's stock (and the movement log); sign -1 takes them out again.
async function restock(pairs, sign, meta) {
  const moved = await changeStock(pairs.map(([id, q]) => ({ id, q: sign * q, ...(meta.amt ? { amt: meta.amt[id] } : {}) })), meta);
  return moved.map(([id, q]) => [id, Math.abs(q)]);
}

/* ---------- Route ---------- */
// GET: everything the Clients tab needs. Invoices come whole (their lines make the purchase history).
export async function clientsGET() {
  const [clients, pays, returns, invoices] = await Promise.all([loadClients(), loadPays(), loadReturns(), loadInvoices(5000)]);
  const y = new Date().getUTCFullYear();
  const last = returns.map((r) => r.no.match(/^SR-(\d{4})-(\d+)$/)).filter((m) => m && +m[1] === y).reduce((a, m) => Math.max(a, +m[2]), 0);
  return json({ clients, pays, returns, invoices, nextCode: nextCode(clients), nextReturn: `SR-${y}-${String(last + 1).padStart(4, "0")}`, kinds: KINDS, methods: METHODS });
}
/* POST { op, ... }:
   client { client }          add or change a client (with client.id to change)
   import { clients: [...] }  add many at once (from past orders and invoices); same phone or code is skipped
   delclient { id }           only a client with no payments or returns; otherwise switch it off
   pay { pay }                record a payment, charge or discount
   delpay { id }              remove a payment entered by mistake
   return { doc }             issue a sales return, numbered SR-YYYY-NNNN
   voidreturn { no }          cancel a return (units put back in stock are taken out again) */
export async function clientsPOST(b, who) {
  const by = who.role === "owner" ? "Owner" : who.n || "Accountant";
  const bad = (e, s = 400) => json({ error: e }, s);
  switch (b.op) {
    case "client": {
      const list = await loadClients(), x = b.client || {};
      const old = x.id ? list.find((c) => c.id === x.id) : null;
      if (x.id && !old) return bad("not_found", 404);
      let c; try { c = cleanClient(x, old, list); } catch (e) { return bad(e.message); }
      if (old) list[list.indexOf(old)] = c; else list.push(c);
      await saveClients(list);
      return json({ ok: true, client: c });
    }
    case "import": {
      const list = await loadClients();
      let added = 0, updated = 0;
      for (const x of (Array.isArray(b.clients) ? b.clients : []).slice(0, 1000)) { const r = mergeClient(list, x); if (r === "added") added++; if (r === "updated") updated++; }
      if (added || updated) await saveClients(list);
      return json({ ok: true, added, updated, clients: list });
    }
    case "delclient": {
      const [list, pays, rets] = await Promise.all([loadClients(), loadPays(), loadReturns()]);
      const c = list.find((x) => x.id === b.id); if (!c) return bad("not_found", 404);
      if (pays.some((p) => p.cl === c.id) || rets.some((r) => r.cl === c.id && !r.void)) return bad("has_history", 409);
      await saveClients(list.filter((x) => x !== c));
      return json({ ok: true });
    }
    case "pay": {
      const list = await loadClients();
      let p; try { p = cleanPay(b.pay || {}, by); } catch (e) { return bad(e.message); }
      if (!list.some((c) => c.id === p.cl)) return bad("client_needed");
      const pays = await loadPays(); pays.push(p); await savePays(pays);
      console.log("accounts.pay", p.cl, p.k, p.amt, by);
      return json({ ok: true, pay: p });
    }
    case "delpay": {
      const pays = await loadPays(), p = pays.find((x) => x.id === b.id);
      if (!p) return bad("not_found", 404);
      await savePays(pays.filter((x) => x !== p));
      console.log("accounts.delpay", p.cl, p.k, p.amt, by);
      return json({ ok: true });
    }
    case "return": {
      let d; try { d = cleanReturn(b.doc || {}); } catch (e) { return bad(e.message); }
      if (!(await loadClients()).some((c) => c.id === d.cl)) return bad("client_needed");
      const y = new Date().getUTCFullYear();
      let n = 0;
      for (const f of await listAll(`return/${y}-`)) { const m = f.pathname.match(RPATH); if (m) n = Math.max(n, +m[2]); }
      const out = { ...d, no: `SR-${y}-${String(n + 1).padStart(4, "0")}`, moved: [], by, at: new Date().toISOString() };
      await writeReturn(out);
      if (d.restock) {
        try { out.moved = await restock(d.lines.filter((l) => l.id).map((l) => [l.id, l.q]), 1, { k: "ret", date: d.date, ref: out.no, cl: d.cl, note: d.reason, by }); if (out.moved.length) await writeReturn(out); }
        catch (e) { console.error("return.restock_failed", out.no, e && e.message); }
      }
      console.log("accounts.return", out.no, d.cl, by);
      return json({ ok: true, doc: out });
    }
    case "voidreturn": {
      const f = (await listAll("return/")).find((x) => x.pathname === `return/${String(b.no || "").replace(/^SR-/, "")}.json`);
      if (!f) return bad("not_found", 404);
      const d = await readReturn(f);
      if (d.void) return json({ ok: true, doc: d });
      d.void = { at: new Date().toISOString(), by };
      if (d.moved && d.moved.length) { try { await restock(d.moved, -1, { k: "rcx", ref: d.no, cl: d.cl, note: "Return cancelled", by }); } catch (e) { console.error("return.unstock_failed", d.no, e && e.message); } }
      await writeReturn(d);
      return json({ ok: true, doc: d });
    }
  }
  return bad("bad_request");
}
