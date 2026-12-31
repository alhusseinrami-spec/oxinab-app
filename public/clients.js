/* Oxinab Command Center: Clients tab.
   Client accounts with their full history: invoices (from the Invoice tab), orders and proformas with the same phone,
   payments received, charges and discounts, and sales returns. Each client has a statement of account with a running
   balance and an aging of what is still owed, made into an A4 PDF to send on WhatsApp.
   The owner and accountants can use all of it. Uses the helpers in admin.js ($, esc, api, toast, W, ORD, confirmTwice),
   invoice.js (ivSums, ivLine, ivNum, ivDate, ivToday, ivShow, IVD, ivBlank, ivSave) and proforma.js (pfLibs, pfLoad, pfShow, PF). */
let AC = null, ACERR = false; // { clients, pays, returns, invoices, nextCode, nextReturn, kinds, methods }
const CV = { q: "", f: "all", open: "", sub: "statement", from: "", to: "" };
const AC_KIND = { pharmacy: "Pharmacy", hospital: "Hospital", clinic: "Clinic", doctor: "Doctor", lab: "Laboratory", ngo: "NGO", company: "Company", person: "Person", other: "Other" };
const AC_METH = { cash: "Cash", cheque: "Cheque", transfer: "Bank transfer", card: "Card", whish: "Whish", omt: "OMT", other: "Other" };
const AC_TX = { pay: "Payment received", chg: "Charge", disc: "Discount / write-off" };
const acUrl = "/api/admin/proforma?do=clients";
const acPost = (body) => api(acUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
// Same number written different ways (03 123 456, +961 3 123 456, 00961…) gives the same digits.
const acDig = (p) => String(p || "").replace(/\D/g, "").replace(/^00/, "").replace(/^961/, "").replace(/^0+/, "").slice(-8);
const acM = (v) => (v < 0 ? "-$" : "$") + ivNum(Math.abs(v));
const acRetTotal = (r) => r2(r.lines.reduce((s, l) => s + ivLine(l), 0));
const acDays = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
const acYearStart = () => ivToday().slice(0, 4) + "-01-01";

async function acLoad(force) {
  if (AC && !force) return AC;
  try { AC = await api(acUrl); ACERR = false; acIndex(); }
  catch (e) { ACERR = true; if (e.status !== 401 && TAB === "clients") renderClients(); throw e; }
  return AC;
}
/* Each invoice, order and proforma belongs to at most one client: by client id, then by Customer ID (the client's code),
   then by phone number (for documents made before the client account). */
let ACX = { inv: {}, ord: {}, pf: {} };
function acIndex() {
  if (!AC) return;
  const byId = new Map(AC.clients.map((c) => [c.id, c]));
  const byCode = new Map(AC.clients.filter((c) => c.code).map((c) => [String(c.code).toUpperCase(), c]));
  const byTel = new Map(); AC.clients.forEach((c) => { const d = acDig(c.tel); if (d.length >= 6 && !byTel.has(d)) byTel.set(d, c); });
  const who = (cl, cid, tel) => (cl && byId.get(cl)) || (cid && byCode.get(String(cid).toUpperCase())) || byTel.get(acDig(tel)) || null;
  ACX = { inv: {}, ord: {}, pf: {} };
  for (const d of AC.invoices) { const c = who(d.cl, d.cid, d.client && d.client.phone); if (c) (ACX.inv[c.id] = ACX.inv[c.id] || []).push(d); }
  for (const o of ORD || []) { const c = who("", "", o.phone); if (c) (ACX.ord[c.id] = ACX.ord[c.id] || []).push(o); }
  for (const p of (typeof PF !== "undefined" && PF && PF.docs) || []) { const c = who("", "", p.client && p.client.phone); if (c) (ACX.pf[c.id] = ACX.pf[c.id] || []).push(p); }
}
const acClient = (id) => AC && AC.clients.find((c) => c.id === id);
const acByPhone = (tel) => { const d = acDig(tel); return d.length >= 6 && AC ? AC.clients.find((c) => acDig(c.tel) === d) : null; };

/* ---------- Ledger: every line that changes what a client owes ---------- */
function acLedger(c) {
  const L = [];
  if (c.ob) L.push({ date: c.obd, k: "ob", ref: "", desc: "Opening balance", dr: c.ob > 0 ? c.ob : 0, cr: c.ob < 0 ? -c.ob : 0, due: c.obd, at: "0" });
  for (const d of ACX.inv[c.id] || []) L.push({ date: d.date, k: "inv", ref: d.no, desc: "Invoice" + (d.order ? ` (order #${d.order})` : ""), dr: ivSums(d).total, cr: 0, due: d.due || d.date, at: d.at, doc: d });
  for (const r of AC.returns) if (r.cl === c.id && !r.void) L.push({ date: r.date, k: "ret", ref: r.no, desc: "Sales return" + (r.inv ? ` (invoice ${r.inv})` : ""), dr: 0, cr: acRetTotal(r), at: r.at, doc: r });
  for (const p of AC.pays) if (p.cl === c.id) L.push({
    date: p.date, k: p.k, ref: p.ref, at: p.at, doc: p, due: p.date,
    desc: p.k === "pay" ? `Payment, ${(AC_METH[p.m] || p.m).toLowerCase()}` + (p.note ? ` · ${p.note}` : "") : (p.k === "chg" ? "Charge" : "Discount") + (p.note ? ` · ${p.note}` : ""),
    dr: p.k === "chg" ? p.amt : 0, cr: p.k === "chg" ? 0 : p.amt,
  });
  return L.sort((a, b) => (a.date === b.date ? String(a.at).localeCompare(String(b.at)) : a.date < b.date ? -1 : 1));
}
const acBal = (L, upto) => r2(L.filter((x) => !upto || x.date <= upto).reduce((s, x) => s + x.dr - x.cr, 0));
// What is still owed, by how late it is on a date: payments and credits pay the oldest debts first.
function acAging(L, asOf) {
  const rows = L.filter((x) => x.date <= asOf);
  let credit = rows.reduce((s, x) => s + x.cr, 0);
  const b = { cur: 0, d30: 0, d60: 0, d90: 0, old: 0 };
  for (const x of rows.filter((x) => x.dr > 0)) {
    const left = Math.max(0, x.dr - credit); credit = Math.max(0, credit - x.dr);
    if (!left) continue;
    const late = acDays(x.due || x.date, asOf);
    b[late <= 0 ? "cur" : late <= 30 ? "d30" : late <= 60 ? "d60" : late <= 90 ? "d90" : "old"] += left;
  }
  Object.keys(b).forEach((k) => (b[k] = r2(b[k])));
  return b;
}
function acStats(c) {
  const L = acLedger(c), today = ivToday(), ag = acAging(L, today), inv = ACX.inv[c.id] || [];
  const bought = r2(inv.reduce((s, d) => s + ivSums(d).total, 0) - AC.returns.filter((r) => r.cl === c.id && !r.void).reduce((s, r) => s + acRetTotal(r), 0));
  const last = [...inv.map((d) => d.date), ...(ACX.ord[c.id] || []).filter((o) => o.status !== "cancelled").map((o) => o.at.slice(0, 10))].sort().pop() || "";
  return { L, bal: acBal(L), over: r2(ag.d30 + ag.d60 + ag.d90 + ag.old), ag, bought, last };
}

/* ---------- The tab ---------- */
function renderClients() {
  const el = $("t-clients"); if (!el) return;
  if (!AC) { el.innerHTML = ACERR ? '<div class="notice bad">Could not load the client accounts. <button class="btn" id="acretry">Try again</button></div>' : '<p class="mu">Loading client accounts…</p>'; if (ACERR) $("acretry").onclick = () => { ACERR = false; renderClients(); acLoad(true).then(renderClients).catch(() => {}); }; else acLoad().then(() => TAB === "clients" && renderClients()).catch(() => {}); return; }
  acIndex();
  if (CV.open && acClient(CV.open)) return acView(acClient(CV.open));
  CV.open = "";
  const S = new Map(AC.clients.map((c) => [c.id, acStats(c)]));
  const on = AC.clients.filter((c) => c.on), owed = r2([...S.values()].reduce((s, x) => s + Math.max(0, x.bal), 0)), over = r2([...S.values()].reduce((s, x) => s + x.over, 0));
  const m0 = ivToday().slice(0, 7), month = r2(AC.invoices.filter((d) => (d.date || "").startsWith(m0)).reduce((s, d) => s + ivSums(d).total, 0) - AC.returns.filter((r) => !r.void && r.date.startsWith(m0)).reduce((s, r) => s + acRetTotal(r), 0));
  const unl = AC.invoices.filter((d) => !Object.values(ACX.inv).some((l) => l.includes(d))).length;
  el.innerHTML = `<div class="sum"><button data-acf="all"><b>${on.length}</b><span>Active clients</span></button><button data-acf="owing"><b>${acM(owed)}</b><span>Owed to us</span></button><button data-acf="overdue" class="x"><b>${acM(over)}</b><span>Overdue</span></button><button data-acf="all"><b>${acM(month)}</b><span>Sales this month (net of returns)</span></button></div>
<div class="bar"><input type="search" id="acq" placeholder="Search name, code, phone or area" value="${esc(CV.q)}" aria-label="Search clients">
<select id="acf" aria-label="Show"><option value="all">All active clients</option><option value="owing">Owing money</option><option value="overdue">Overdue</option><option value="limit">Over credit limit</option><option value="off">Switched off</option></select>
<button class="btn" id="acref">↻ Refresh</button><button class="btn" id="acxl">⬇ Excel</button><span class="sp"></span><button class="btn" id="acimp">Find clients in the sales app, proformas and orders</button><button class="btn pri" id="acnew">+ New client</button></div>
${unl ? `<div class="notice">${unl} ${unl === 1 ? "invoice is" : "invoices are"} not linked to a client account yet. Use "Find clients in the sales app, proformas and orders", or give the client the same phone number or Customer ID as on the invoice.</div>` : ""}
<div class="tw"><table><thead><tr><th>Code</th><th>Client</th><th>Phone</th><th>Area</th><th style="text-align:end">Bought</th><th>Last purchase</th><th style="text-align:end">Balance</th><th></th></tr></thead><tbody id="acrows"></tbody></table></div>
<p class="mu sm">The balance is invoices and charges, less payments, discounts and sales returns. Orders show in each client's history; they count in the balance once you make their invoice.</p>`;
  $("acf").value = CV.f;
  const rows = () => {
    const q = CV.q.trim().toLowerCase();
    const it = AC.clients.filter((c) => (CV.f === "off" ? !c.on : c.on)).filter((c) => {
      const s = S.get(c.id);
      return (CV.f !== "owing" || s.bal > 0.005) && (CV.f !== "overdue" || s.over > 0.005) && (CV.f !== "limit" || (c.lim > 0 && s.bal > c.lim))
        && (!q || [c.code, c.n, c.co, c.tel, c.area, c.addr].join(" ").toLowerCase().includes(q));
    }).sort((a, b) => S.get(b.id).bal - S.get(a.id).bal || a.n.localeCompare(b.n));
    $("acrows").innerHTML = it.map((c) => {
      const s = S.get(c.id), cls = s.over > 0.005 || (c.lim > 0 && s.bal > c.lim) ? "st-cancelled" : s.bal > 0.005 ? "st-preparing" : "st-paid";
      return `<tr><td class="ref">${esc(c.code)}</td><td><b>${esc(c.n)}</b>${c.co && c.co !== c.n ? `<br><span class="mu sm">${esc(c.co)}</span>` : ""}</td><td dir="ltr">${esc(c.tel)}</td><td>${esc(c.area)}</td><td style="text-align:end">${acM(s.bought)}</td><td>${s.last ? ivDate(s.last) : "–"}</td><td style="text-align:end" class="${cls}"><b>${acM(s.bal)}</b>${s.over > 0.005 ? `<br><span class="sm">${acM(s.over)} overdue</span>` : ""}</td><td><button class="btn" data-acopen="${esc(c.id)}">Open</button></td></tr>`;
    }).join("") || `<tr><td colspan="8" class="mu">${AC.clients.length ? "No clients match." : 'No client accounts yet. Add one with "+ New client", or press "Find clients in the sales app, proformas and orders".'}</td></tr>`;
  };
  rows();
  $("acq").oninput = (e) => { CV.q = e.target.value; rows(); };
  $("acf").onchange = (e) => { CV.f = e.target.value; rows(); };
  el.querySelector(".sum").onclick = (e) => { const b = e.target.closest("[data-acf]"); if (b) { CV.f = b.dataset.acf; $("acf").value = CV.f; rows(); } };
  $("acref").onclick = async () => { $("acref").disabled = true; try { await Promise.all([acLoad(true), loadOrders()]); toast("Client accounts are up to date."); } catch (e) {} renderClients(); };
  $("acnew").onclick = () => acEdit(null);
  $("acxl").onclick = () => xlsxDownload(`Oxinab-clients-${ivToday()}.xlsx`, [{ name: "Clients", rows: AC.clients.map((c) => { const s = S.get(c.id); return { "Customer ID": c.code, Name: c.n, Company: c.co, "Financial No.": c.fin || "", Type: AC_KIND[c.k] || c.k, Phone: c.tel, Email: c.em, Area: c.area, Address: c.addr, "Terms (days)": c.terms, "Credit limit $": c.lim, "Bought (net) $": s.bought, "Last purchase": s.last, "Balance $": s.bal, "Not due $": s.ag.cur, "1-30 days $": s.ag.d30, "31-60 days $": s.ag.d60, "61-90 days $": s.ag.d90, "Over 90 days $": s.ag.old, Active: c.on ? "Yes" : "No" }; }) }]);
  $("acimp").onclick = acImport;
  $("acrows").onclick = (e) => { const b = e.target.closest("[data-acopen]"); if (b) { CV.open = b.dataset.acopen; CV.sub = "statement"; renderClients(); window.scrollTo(0, 0); } };
}

// New client accounts from the sales app's clients (with a proforma, invoice or order there), proformas,
// past orders and invoices. The same client is found by phone, or by name when one of the two has no phone (as the server does).
const acKey = (s) => String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
function acFind(list, x) {
  const d = acDig(x.tel);
  if (d.length >= 6) { const c = list.find((c) => acDig(c.tel) === d); if (c) return c; }
  const names = [x.n, x.co].map(acKey).filter(Boolean);
  return names.length ? list.find((c) => !(d.length >= 6 && acDig(c.tel).length >= 6) && [c.n, c.co].map(acKey).some((k) => k && names.includes(k))) || null : null;
}
async function acImport() {
  const b = $("acimp"); b.disabled = true;
  if (typeof salesLoad === "function" && (typeof SA === "undefined" || !SA) && !isAcct()) await salesLoad();
  try { await pfLoad(); } catch (e) {}
  const pool = AC.clients.map((c) => ({ ...c })), out = [];
  let fins = 0;
  const add = (x) => {
    if (!x.n && !x.co) return;
    const old = acFind(pool, x);
    if (old) { if (x.fin && !old.fin) { old.fin = x.fin; out.push(x); fins++; } return; }
    pool.push(x); out.push(x);
  };
  if (typeof SA !== "undefined" && SA && SA.docs) for (const [rid, d] of Object.entries(SA.docs)) {
    const rep = ((SA.reps || []).find((r) => r.id === rid) || {}).n || "a rep";
    const used = new Set([...(d.of || []).filter((o) => o.pf || o.ord || o.inv).map((o) => o.cl), ...(d.od || []).map((o) => o.cl)]);
    for (const c of d.cl || []) if (c.st === "client" || used.has(c.id)) add({ n: c.n, co: c.co, k: AC.kinds.includes(c.k) ? c.k : "other", tel: c.tel, em: c.em, addr: c.addr, area: c.area, note: `Added from the sales app (${rep})` });
  }
  for (const p of (PF && PF.docs) || []) add({ n: p.client.name, co: p.client.co, fin: p.client.fin, tel: p.client.phone, addr: p.client.addr, note: `Added from proforma ${p.no}` });
  for (const d of AC.invoices) add({ n: d.client.name, co: d.client.co, tel: d.client.phone, addr: d.client.addr });
  for (const o of ORD || []) if (o.status !== "cancelled") add({ n: o.name, tel: o.phone, addr: o.addr });
  const nw = out.length - fins;
  if (!out.length) { toast("No new clients found: everyone in the sales app, proformas, orders and invoices already has an account."); b.disabled = false; return; }
  const what = [nw ? `Add ${nw} client${nw === 1 ? "" : "s"}` : "", fins ? `${nw ? "and fill" : "Fill"} ${fins} financial number${fins === 1 ? "" : "s"}` : ""].filter(Boolean).join(" ");
  if (!confirmTwice(b, `${what}? Tap again`)) { b.disabled = false; return; }
  try { const r = await acPost({ op: "import", clients: out }); AC.clients = r.clients; acIndex(); toast(`${r.added} client account${r.added === 1 ? "" : "s"} added${r.updated ? `, ${r.updated} financial number${r.updated === 1 ? "" : "s"} filled` : ""}. Check their names and details.`); renderClients(); }
  catch (e) { if (e.status !== 401) toast("Could not add the clients. Try again."); b.disabled = false; }
}

/* ---------- One client ---------- */
function acView(c) {
  const el = $("t-clients"), s = acStats(c), tel = (c.tel || "").replace(/[^\d+]/g, "").replace(/^\+/, "").replace(/^00/, "").replace(/^0/, "961");
  if (!CV.from) CV.from = acYearStart(); if (!CV.to) CV.to = ivToday();
  const tab = (k, t) => `<button role="tab" data-acs="${k}" aria-selected="${CV.sub === k}">${t}</button>`;
  el.innerHTML = `<div class="bar"><button class="btn" id="acback">← All clients</button><span class="sp"></span><button class="btn" id="acedit">Edit details</button><button class="btn" id="acinv">🧾 New invoice</button><button class="btn" id="acret">↩ Sales return</button><button class="btn pri" id="acpay">+ Payment</button></div>
<div class="panel" style="max-width:none"><div class="row" style="align-items:flex-start;gap:16px"><div style="flex:1 1 280px"><h2 style="font-size:20px">${esc(c.n)} <span class="pill none">${esc(c.code)}</span>${c.on ? "" : ' <span class="pill out">Switched off</span>'}</h2>
<p class="mu sm" style="margin:4px 0 0">${[AC_KIND[c.k] || "", c.co && c.co !== c.n ? esc(c.co) : "", esc([c.addr, c.area].filter(Boolean).join(", ")), c.fin ? `Financial No. <span dir="ltr">${esc(c.fin)}</span>` : ""].filter(Boolean).join(" · ")}</p>
<p class="sm" style="margin:4px 0 0">${c.tel ? `📞 <a href="https://wa.me/${esc(tel)}" target="_blank" rel="noopener" dir="ltr">${esc(c.tel)}</a>` : ""}${c.em ? ` · ✉ ${esc(c.em)}` : ""} · Pays within ${c.terms} days${c.lim ? ` · Credit limit ${acM(c.lim)}` : ""}</p>${c.note ? `<p class="mu sm" style="margin:4px 0 0">📝 ${esc(c.note)}</p>` : ""}</div>
<div class="sum" style="flex:1 1 420px;margin:0"><div class="panel" style="padding:10px 14px;gap:0"><span class="mu sm">Balance</span><b style="font:700 22px Outfit,sans-serif" class="${s.bal > 0.005 ? (s.over > 0.005 ? "st-cancelled" : "st-preparing") : "st-paid"}">${acM(s.bal)}</b>${c.lim && s.bal > c.lim ? '<span class="sm st-cancelled">Over the credit limit</span>' : ""}</div>
<div class="panel" style="padding:10px 14px;gap:0"><span class="mu sm">Overdue</span><b style="font:700 22px Outfit,sans-serif" class="${s.over > 0.005 ? "st-cancelled" : ""}">${acM(s.over)}</b></div>
<div class="panel" style="padding:10px 14px;gap:0"><span class="mu sm">Bought (net)</span><b style="font:700 22px Outfit,sans-serif">${acM(s.bought)}</b><span class="mu sm">${s.last ? "Last " + ivDate(s.last) : "No purchases yet"}</span></div></div></div></div>
<nav class="tabs" role="tablist" id="acsub" style="margin:12px 0">${tab("statement", "Statement of account")}${tab("purchases", "Purchases")}${tab("returns", "Sales returns")}${tab("payments", "Payments")}</nav><div id="acbody"></div>`;
  $("acback").onclick = () => { CV.open = ""; renderClients(); };
  $("acedit").onclick = () => acEdit(c);
  $("acpay").onclick = () => acPayForm(c);
  $("acret").onclick = () => acReturnForm(c);
  $("acinv").onclick = () => acNewInvoice(c);
  $("acsub").onclick = (e) => { const b = e.target.closest("[data-acs]"); if (b) { CV.sub = b.dataset.acs; acView(c); } };
  ({ statement: acStatementView, purchases: acPurchases, returns: acReturnsView, payments: acPaysView })[CV.sub](c, s);
  $("acbody").onclick = async (e) => {
    const t = e.target;
    const iv = t.closest("[data-acinv]"); if (iv) { ivShow(AC.invoices.find((d) => d.no === iv.dataset.acinv)); return; }
    const rp = t.closest("[data-acrpdf]"); if (rp) { acReturnShow(AC.returns.find((r) => r.no === rp.dataset.acrpdf), c); return; }
    const pf = t.closest("[data-acpf]"); if (pf) { pfShow(PF.docs.find((d) => d.no === pf.dataset.acpf)); return; }
    const dp = t.closest("[data-acdelpay]");
    if (dp) {
      if (!confirmTwice(dp, "Remove? Tap again")) return;
      dp.disabled = true;
      try { await acPost({ op: "delpay", id: dp.dataset.acdelpay }); AC.pays = AC.pays.filter((p) => p.id !== dp.dataset.acdelpay); toast("Removed."); acView(c); }
      catch (err) { dp.disabled = false; if (err.status !== 401) toast("Could not remove it. Try again."); }
      return;
    }
    const vr = t.closest("[data-acvoid]");
    if (vr) {
      if (!confirmTwice(vr, "Cancel return? Tap again")) return;
      vr.disabled = true;
      try { const r = await acPost({ op: "voidreturn", no: vr.dataset.acvoid }); const k = AC.returns.findIndex((x) => x.no === r.doc.no); AC.returns[k] = r.doc; toast(`Return ${r.doc.no} cancelled.` + ((r.doc.moved || []).length ? " Its units were taken out of stock again." : "")); acView(c); }
      catch (err) { vr.disabled = false; if (err.status !== 401) toast("Could not cancel the return. Try again."); }
    }
  };
}

function acStatementView(c, s) {
  const L = s.L, from = CV.from, to = CV.to, bf = acBal(L.filter((x) => x.date < from)), rows = L.filter((x) => x.date >= from && x.date <= to);
  let run = bf;
  const ag = acAging(L, to), close = acBal(L, to);
  $("acbody").innerHTML = `<div class="bar"><label class="f">From<input type="date" id="acfrom" value="${esc(from)}"></label><label class="f">To<input type="date" id="acto" value="${esc(to)}"></label>
<div class="row" style="align-self:flex-end"><button class="btn" data-acper="year">This year</button><button class="btn" data-acper="all">All time</button><button class="btn" data-acper="90">Last 90 days</button></div><span class="sp"></span>
<button class="btn" id="acstxl" style="align-self:flex-end">⬇ Excel</button><button class="btn pri" id="acstpdf" style="align-self:flex-end">📄 Statement PDF</button></div>
<div class="tw"><table><thead><tr><th>Date</th><th>Ref</th><th>Details</th><th style="text-align:end">Debit</th><th style="text-align:end">Credit</th><th style="text-align:end">Balance</th><th></th></tr></thead><tbody>
<tr><td>${ivDate(from)}</td><td></td><td><b>Balance brought forward</b></td><td></td><td></td><td style="text-align:end"><b>${acM(bf)}</b></td><td></td></tr>
${rows.map((x) => { run = r2(run + x.dr - x.cr); return `<tr><td>${ivDate(x.date)}</td><td class="ref">${x.k === "inv" ? `<a href="#" data-acinv="${esc(x.ref)}">${esc(x.ref)}</a>` : x.k === "ret" ? `<a href="#" data-acrpdf="${esc(x.ref)}">${esc(x.ref)}</a>` : esc(x.ref)}</td><td>${esc(x.desc)}${x.k === "inv" && x.due && x.due !== x.date ? `<br><span class="mu sm">Due ${ivDate(x.due)}</span>` : ""}</td><td style="text-align:end">${x.dr ? acM(x.dr) : ""}</td><td style="text-align:end">${x.cr ? acM(x.cr) : ""}</td><td style="text-align:end">${acM(run)}</td><td>${["pay", "chg", "disc"].includes(x.k) ? `<button class="btn" data-acdelpay="${esc(x.doc.id)}" aria-label="Remove this line" title="Entered by ${esc(x.doc.by || "")}">✕</button>` : ""}</td></tr>`; }).join("")}
<tr><td>${ivDate(to)}</td><td></td><td><b>Balance due</b></td><td style="text-align:end">${acM(r2(rows.reduce((a, x) => a + x.dr, 0)))}</td><td style="text-align:end">${acM(r2(rows.reduce((a, x) => a + x.cr, 0)))}</td><td style="text-align:end"><b>${acM(close)}</b></td><td></td></tr></tbody></table></div>
<div class="sum" style="margin-top:12px">${[["cur", "Not due yet"], ["d30", "1–30 days late"], ["d60", "31–60 days late"], ["d90", "61–90 days late"], ["old", "Over 90 days late"]].map(([k, t]) => `<div class="panel" style="padding:10px 14px;gap:0"><span class="mu sm">${t}</span><b style="font:700 18px Outfit,sans-serif" class="${k !== "cur" && ag[k] > 0 ? "st-cancelled" : ""}">${acM(ag[k])}</b></div>`).join("")}</div>
<p class="mu sm">Late is counted from each invoice's due date. Payments, discounts and returns pay the oldest amounts first.</p>`;
  const go = () => acView(c);
  $("acfrom").onchange = (e) => { CV.from = e.target.value || acYearStart(); go(); };
  $("acto").onchange = (e) => { CV.to = e.target.value || ivToday(); go(); };
  $("acbody").querySelectorAll("[data-acper]").forEach((b) => (b.onclick = () => {
    const p = b.dataset.acper; CV.to = ivToday();
    CV.from = p === "year" ? acYearStart() : p === "all" ? ([...L.map((x) => x.date)].sort()[0] || CV.to) : new Date(Date.now() - 90 * 864e5).toISOString().slice(0, 10);
    go();
  }));
  $("acstpdf").onclick = () => acStatementShow(c, from, to);
  $("acstxl").onclick = () => { let b = bf; xlsxDownload(`Oxinab-statement-${c.code}-${from}-to-${to}.xlsx`, [{ name: "Statement " + c.code, rows: [{ Date: from, Ref: "", Details: "Balance brought forward", "Debit $": "", "Credit $": "", "Balance $": bf }, ...rows.map((x) => { b = r2(b + x.dr - x.cr); return { Date: x.date, Ref: x.ref, Details: x.desc, "Debit $": x.dr || "", "Credit $": x.cr || "", "Balance $": b }; })] }]); };
}

function acPurchases(c) {
  const inv = [...(ACX.inv[c.id] || [])].sort((a, b) => (a.date < b.date ? 1 : -1)), ord = ACX.ord[c.id] || [], pfs = ACX.pf[c.id] || [];
  const rets = AC.returns.filter((r) => r.cl === c.id && !r.void);
  // What the client buys most: units and amount by product, from invoices less returns.
  const P = new Map();
  const put = (l, sign) => { const k = l.id || l.n; const x = P.get(k) || { id: l.id, n: l.n, q: 0, amt: 0 }; x.q += sign * l.q; x.amt = r2(x.amt + sign * ivLine(l)); P.set(k, x); };
  inv.forEach((d) => d.lines.forEach((l) => put(l, 1))); rets.forEach((r) => r.lines.forEach((l) => put(l, -1)));
  const top = [...P.values()].filter((x) => x.q > 0).sort((a, b) => b.amt - a.amt);
  const ost = (typeof ST !== "undefined" && ST) || {};
  $("acbody").innerHTML = `<div class="g2" style="align-items:start"><div class="panel" style="max-width:none"><h3 style="font-size:16px">Invoices (${inv.length})</h3>${inv.length ? `<div class="tw"><table><thead><tr><th>Invoice #</th><th>Date</th><th>Items</th><th style="text-align:end">Total</th></tr></thead><tbody>${inv.map((d) => `<tr><td class="ref"><a href="#" data-acinv="${esc(d.no)}">${esc(d.no)}</a></td><td>${ivDate(d.date)}</td><td>${d.lines.length}</td><td style="text-align:end">${acM(ivSums(d).total)}</td></tr>`).join("")}</tbody></table></div>` : '<p class="mu" style="margin:0">No invoices yet. Use "New invoice" above.</p>'}</div>
<div class="panel" style="max-width:none"><h3 style="font-size:16px">Products bought</h3>${top.length ? `<div class="tw"><table><thead><tr><th>Product</th><th style="text-align:end">Units</th><th style="text-align:end">Amount</th></tr></thead><tbody>${top.slice(0, 40).map((x) => `<tr><td>${esc(x.n)} <span class="mu sm">${esc(x.id)}</span></td><td style="text-align:end">${x.q}</td><td style="text-align:end">${acM(x.amt)}</td></tr>`).join("")}</tbody></table></div>` : '<p class="mu" style="margin:0">Nothing invoiced yet.</p>'}</div></div>
<div class="g2" style="align-items:start;margin-top:12px"><div class="panel" style="max-width:none"><h3 style="font-size:16px">Orders from the app (${ord.length})</h3>${ord.length ? `<div class="tw"><table><thead><tr><th>Order</th><th>Date</th><th>Status</th><th style="text-align:end">Total</th><th></th></tr></thead><tbody>${ord.map((o) => { const done = AC.invoices.some((d) => d.order === o.id); return `<tr><td class="ref">#${esc(o.id)}</td><td>${ivDate(o.at.slice(0, 10))}</td><td class="st-${o.status}">${esc(ost[o.status] || o.status)}</td><td style="text-align:end">${o.total != null ? acM(o.total) : "–"}</td><td>${done ? '<span class="mu sm">Invoiced</span>' : o.status === "cancelled" ? "" : `<button class="btn" data-inv="${esc(o.id)}">🧾 Invoice</button>`}</td></tr>`; }).join("")}</tbody></table></div>` : '<p class="mu" style="margin:0">No app orders with this phone number.</p>'}</div>
<div class="panel" style="max-width:none"><h3 style="font-size:16px">Proformas (${pfs.length})</h3>${pfs.length ? `<div class="tw"><table><thead><tr><th>No.</th><th>Date</th><th style="text-align:end">Total</th></tr></thead><tbody>${pfs.map((d) => `<tr><td class="ref"><a href="#" data-acpf="${esc(d.no)}">${esc(d.no)}</a></td><td>${ivDate(d.at.slice(0, 10))}</td><td style="text-align:end">${acM(pfSums(d).total)}</td></tr>`).join("")}</tbody></table></div>` : '<p class="mu" style="margin:0">No proformas with this phone number.</p>'}</div></div>`;
  if (typeof PF === "undefined" || !PF) pfLoad().then(() => { acIndex(); if (TAB === "clients" && CV.open === c.id && CV.sub === "purchases") acPurchases(c); }).catch(() => {});
}
function acReturnsView(c) {
  const rets = AC.returns.filter((r) => r.cl === c.id);
  $("acbody").innerHTML = `<div class="panel" style="max-width:none">${rets.length ? `<div class="tw"><table><thead><tr><th>Return #</th><th>Date</th><th>From invoice</th><th>Items</th><th>Reason</th><th style="text-align:end">Amount</th><th></th></tr></thead><tbody>${rets.map((r) => `<tr${r.void ? ' class="off"' : ""}><td class="ref">${esc(r.no)}</td><td>${ivDate(r.date)}</td><td class="ref">${esc(r.inv || "–")}</td><td>${r.lines.map((l) => `${l.q} × ${esc(l.n)}`).join("<br>")}</td><td>${esc(r.reason)}${r.void ? `<br><b class="st-cancelled sm">Cancelled by ${esc(r.void.by)}</b>` : ""}</td><td style="text-align:end">${acM(acRetTotal(r))}</td><td style="white-space:nowrap"><button class="btn" data-acrpdf="${esc(r.no)}">PDF</button>${r.void ? "" : ` <button class="btn dng" data-acvoid="${esc(r.no)}">Cancel</button>`}</td></tr>`).join("")}</tbody></table></div>` : '<p class="mu" style="margin:0">No sales returns. When the client sends goods back, press "Sales return" above: it lowers their balance and can put the units back in stock.</p>'}</div>`;
}
function acPaysView(c) {
  const ps = AC.pays.filter((p) => p.cl === c.id).sort((a, b) => (a.date < b.date ? 1 : -1));
  $("acbody").innerHTML = `<div class="panel" style="max-width:none">${ps.length ? `<div class="tw"><table><thead><tr><th>Date</th><th>Type</th><th>Method</th><th>Reference</th><th>Note</th><th>Entered by</th><th style="text-align:end">Amount</th><th></th></tr></thead><tbody>${ps.map((p) => `<tr><td>${ivDate(p.date)}</td><td>${AC_TX[p.k]}</td><td>${p.k === "pay" ? AC_METH[p.m] || p.m : ""}</td><td>${esc(p.ref)}</td><td>${esc(p.note)}</td><td>${esc(p.by)}</td><td style="text-align:end" class="${p.k === "chg" ? "" : "st-paid"}">${p.k === "chg" ? "+" : "−"}${acM(p.amt)}</td><td><button class="btn" data-acdelpay="${esc(p.id)}" aria-label="Remove">✕</button></td></tr>`).join("")}</tbody></table></div>` : '<p class="mu" style="margin:0">No payments recorded yet. Press "+ Payment" when the client pays.</p>'}</div>`;
}

/* ---------- Forms ---------- */
function acModal(title, body) {
  close();
  const m = document.createElement("div"); m.className = "mod"; m.id = "mod";
  m.innerHTML = `<div class="box" role="dialog" aria-label="${esc(title)}"><div class="row"><h2 style="font-size:19px">${esc(title)}</h2><span class="sp"></span><button class="btn" data-x>Close</button></div>${body}</div>`;
  document.body.appendChild(m);
  m.querySelector("[data-x]").onclick = close;
  m.onclick = (e) => { if (e.target === m) close(); };
  return m;
}
function acEdit(c) {
  const x = c || { code: AC.nextCode, n: "", co: "", fin: "", k: "pharmacy", tel: "", em: "", addr: "", area: "", terms: 30, lim: 0, ob: 0, obd: ivToday(), note: "", on: 1 };
  const m = acModal(c ? "Edit client" : "New client", `<form id="acform" class="g2">
<label class="f">Customer ID (code)<input name="code" value="${esc(x.code)}" maxlength="20" required></label>
<label class="f">Type<select name="k">${AC.kinds.map((k) => `<option value="${k}" ${k === x.k ? "selected" : ""}>${AC_KIND[k] || k}</option>`).join("")}</select></label>
<label class="f">Name<input name="n" value="${esc(x.n)}" maxlength="80" required></label>
<label class="f">Company / pharmacy<input name="co" value="${esc(x.co)}" maxlength="80"></label>
<label class="f">Financial number (الرقم المالي, optional)<input name="fin" value="${esc(x.fin || "")}" maxlength="40" dir="ltr" placeholder="Printed on proformas under Bill to"></label>
<label class="f">Phone<input name="tel" value="${esc(x.tel)}" maxlength="30" dir="ltr" inputmode="tel"></label>
<label class="f">Email<input name="em" type="email" value="${esc(x.em)}" maxlength="80"></label>
<label class="f">Area<input name="area" value="${esc(x.area)}" maxlength="60"></label>
<label class="f">Address<input name="addr" value="${esc(x.addr)}" maxlength="200"></label>
<label class="f">Pays within (days)<input name="terms" type="number" min="0" max="365" value="${x.terms}"></label>
<label class="f">Credit limit $ (0 = none)<input name="lim" type="number" min="0" step="0.01" value="${x.lim || ""}" placeholder="0"></label>
<label class="f">Opening balance $ (owed before the app)<input name="ob" type="number" step="0.01" value="${x.ob || ""}" placeholder="0"></label>
<label class="f">Opening balance date<input name="obd" type="date" value="${esc(x.obd)}"></label>
<label class="f" style="grid-column:1/-1">Notes<textarea name="note" rows="2" maxlength="600">${esc(x.note)}</textarea></label>
<label class="row sm" style="grid-column:1/-1"><span class="sw"><input type="checkbox" name="on" ${x.on ? "checked" : ""}><i></i></span> Active (switched-off clients are hidden from the list)</label>
<p class="err" id="acerr" style="grid-column:1/-1"></p>
<div class="row" style="grid-column:1/-1">${c ? '<button type="button" class="btn dng" id="acdel">Delete client</button>' : ""}<span class="sp"></span><button class="btn pri" type="submit">Save</button></div></form>
<p class="mu sm" style="margin:0">Invoices with this phone number or Customer ID count on this account. A negative opening balance means the client has credit with you.</p>`);
  const f = m.querySelector("#acform");
  f.onsubmit = async (e) => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(f)); v.on = f.on.checked; if (c) v.id = c.id;
    const b = f.querySelector("[type=submit]"); b.disabled = true;
    try {
      const r = await acPost({ op: "client", client: v });
      const k = AC.clients.findIndex((y) => y.id === r.client.id); if (k >= 0) AC.clients[k] = r.client; else AC.clients.push(r.client);
      if (!c) { AC.nextCode = "C" + String((+(r.client.code.match(/(\d+)$/) || [0, 0])[1]) + 1).padStart(4, "0"); CV.open = r.client.id; CV.sub = "statement"; }
      close(); acIndex(); renderClients(); toast(c ? "Client saved." : `Client ${r.client.code} added.`);
    } catch (err) { b.disabled = false; if (err.status !== 401) $("acerr").textContent = err.message === "same_code" ? "Another client already has this Customer ID." : err.message === "name_needed" ? "Give the client a name." : "Could not save. Try again."; }
  };
  if (c) m.querySelector("#acdel").onclick = async (e) => {
    if (!confirmTwice(e.target, "Tap again to delete")) return;
    try { await acPost({ op: "delclient", id: c.id }); AC.clients = AC.clients.filter((y) => y.id !== c.id); CV.open = ""; close(); acIndex(); renderClients(); toast("Client deleted."); }
    catch (err) { if (err.status !== 401) $("acerr").textContent = err.message === "has_history" ? "This client has payments or returns, so it can't be deleted. Switch it off instead." : "Could not delete. Try again."; }
  };
}
function acPayForm(c) {
  const bal = acStats(c).bal;
  const m = acModal(`Payment, ${c.n}`, `<form id="acpf" class="g2">
<label class="f">Type<select name="k">${Object.entries(AC_TX).map(([k, t]) => `<option value="${k}">${t}</option>`).join("")}</select></label>
<label class="f">Date<input type="date" name="date" value="${ivToday()}" required></label>
<label class="f">Amount $<input type="number" name="amt" min="0.01" step="0.01" required value="${bal > 0 ? bal.toFixed(2) : ""}"></label>
<label class="f" id="acmeth">Method<select name="m">${AC.methods.map((k) => `<option value="${k}">${AC_METH[k] || k}</option>`).join("")}</select></label>
<label class="f">Reference (receipt or cheque no.)<input name="ref" maxlength="60"></label>
<label class="f">Note<input name="note" maxlength="300"></label>
<p class="mu sm" style="grid-column:1/-1;margin:0" id="acafter"></p><p class="err" id="acerr" style="grid-column:1/-1"></p>
<div class="row" style="grid-column:1/-1"><span class="sp"></span><button class="btn pri" type="submit">Save</button></div></form>`);
  const f = m.querySelector("#acpf");
  const after = () => { const a = +f.amt.value || 0, k = f.k.value; $("acmeth").hidden = k !== "pay"; $("acafter").textContent = `Balance now ${acM(bal)}. After this: ${acM(r2(bal + (k === "chg" ? a : -a)))}.`; };
  f.oninput = after; after();
  f.onsubmit = async (e) => {
    e.preventDefault();
    const v = { ...Object.fromEntries(new FormData(f)), cl: c.id }, b = f.querySelector("[type=submit]"); b.disabled = true;
    try { const r = await acPost({ op: "pay", pay: v }); AC.pays.push(r.pay); close(); acView(c); toast(`${AC_TX[r.pay.k]} of ${acM(r.pay.amt)} saved.`); }
    catch (err) { b.disabled = false; if (err.status !== 401) $("acerr").textContent = err.message === "amount_needed" ? "Enter an amount." : "Could not save. Try again."; }
  };
}
function acReturnForm(c) {
  const inv = [...(ACX.inv[c.id] || [])].sort((a, b) => (a.date < b.date ? 1 : -1));
  const R = { inv: "", lines: [], reason: "", restock: true, date: ivToday() };
  const m = acModal(`Sales return, ${c.n}`, `<div class="g2"><label class="f">From invoice<select id="arinv"><option value="">No invoice (add products below)</option>${inv.map((d) => `<option value="${esc(d.no)}">${esc(d.no)} · ${ivDate(d.date)} · ${acM(ivSums(d).total)}</option>`).join("")}</select></label>
<label class="f">Date<input type="date" id="ardate" value="${R.date}"></label></div>
<div class="tw"><table class="ivrows"><thead><tr><th>Code</th><th>Product</th><th>Qty back</th><th>Price $</th><th>Disc %</th><th style="text-align:end">Amount</th><th></th></tr></thead><tbody id="arl"></tbody></table></div>
<div class="row"><input id="aradd" list="ardl" placeholder="Add a product: type a code or name" style="flex:1 1 240px"><datalist id="ardl">${W.items.map((i) => `<option value="${esc(i.id)} · ${esc(i.n)}">`).join("")}</datalist></div>
<label class="f">Reason<input id="arwhy" maxlength="400" placeholder="Expired, damaged, wrong item, not needed…"></label>
<label class="row sm"><input type="checkbox" id="arstock" checked> Put the returned units back in stock</label>
<div class="row"><b id="artot"></b><span class="sp"></span><p class="err" id="acerr" style="margin:0"></p><button class="btn pri" id="argo">Issue sales return</button></div>
<p class="mu sm" style="margin:0">The return gets the next number (${esc(AC.nextReturn)}), lowers the client's balance and is kept for re-downloading.</p>`);
  m.querySelector(".box").style.width = "min(900px,100%)";
  const draw = () => {
    $("arl").innerHTML = R.lines.map((l, k) => `<tr data-k="${k}"><td class="ref">${esc(l.id)}</td><td>${esc(l.n)}${l.max ? `<br><span class="mu sm">${l.max} on the invoice</span>` : ""}</td><td><input class="n" type="number" min="0" ${l.max ? `max="${l.max}"` : ""} step="1" data-r="q" value="${l.q}" style="width:64px" aria-label="Quantity returned"></td><td><input class="n" type="number" min="0" step="0.01" data-r="p" value="${l.p}" style="width:84px" aria-label="Price"></td><td><input class="n" type="number" min="0" max="100" step="0.01" data-r="dc" value="${l.dc || ""}" placeholder="0" style="width:60px" aria-label="Discount"></td><td style="text-align:end" data-amt>${acM(ivLine(l))}</td><td><button class="btn" data-rrm aria-label="Remove row">✕</button></td></tr>`).join("") || '<tr><td colspan="7" class="mu">Pick the invoice the goods come from, or add products below.</td></tr>';
    tot();
  };
  const tot = () => { $("artot").textContent = "Credit to the client: " + acM(r2(R.lines.reduce((s, l) => s + ivLine(l), 0))); $("arl").querySelectorAll("tr[data-k]").forEach((r) => (r.querySelector("[data-amt]").textContent = acM(ivLine(R.lines[+r.dataset.k])))); };
  $("arinv").onchange = (e) => { R.inv = e.target.value; const d = inv.find((x) => x.no === R.inv); R.lines = d ? d.lines.filter((l) => l.dc < 100).map((l) => ({ id: l.id, n: l.n, q: 0, p: l.p, dc: l.dc || 0, max: l.q })) : []; draw(); };
  $("arl").oninput = (e) => { const t = e.target, l = R.lines[+t.closest("tr").dataset.k]; if (!t.dataset.r) return; l[t.dataset.r] = t.dataset.r === "q" ? Math.max(0, Math.floor(+t.value) || 0) : Math.max(0, +t.value || 0); tot(); };
  $("arl").onclick = (e) => { if (e.target.closest("[data-rrm]")) { R.lines.splice(+e.target.closest("tr").dataset.k, 1); draw(); } };
  const add = () => { const v = $("aradd").value, it = ivCat(v.split(" · ")[0].trim()); if (!it) return; const have = R.lines.find((l) => l.id === it.id); if (have) have.q++; else R.lines.push({ id: it.id, n: it.n, q: 1, p: r2(it.p), dc: Number(it.dc) || 0 }); $("aradd").value = ""; draw(); };
  $("aradd").addEventListener("change", add);
  $("aradd").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); add(); } });
  draw();
  $("argo").onclick = async () => {
    const lines = R.lines.filter((l) => l.q > 0).map(({ id, n, q, p, dc }) => ({ id, n, q, p, dc }));
    if (!lines.length) { $("acerr").textContent = "Enter how many units came back."; return; }
    if (R.lines.some((l) => l.max && l.q > l.max)) { $("acerr").textContent = "A quantity is more than was on the invoice."; return; }
    const b = $("argo"); b.disabled = true; b.textContent = "Issuing…";
    try {
      const r = await acPost({ op: "return", doc: { cl: c.id, inv: R.inv, date: $("ardate").value, lines, reason: $("arwhy").value, restock: $("arstock").checked } });
      AC.returns.unshift(r.doc);
      const n = +r.doc.no.split("-")[2] + 1; AC.nextReturn = r.doc.no.replace(/\d+$/, String(n).padStart(4, "0"));
      close(); CV.sub = "returns"; acView(c);
      await acStockChanged(r.doc.moved, `Sales return ${r.doc.no} issued.`);
      acReturnShow(r.doc, c);
    } catch (err) { b.disabled = false; b.textContent = "Issue sales return"; if (err.status !== 401) $("acerr").textContent = "Could not issue the return. Try again."; }
  };
}
/* The server changed the stock (a return put units back). Take the new catalogue so the next publish
   doesn't count as a conflict; with unpublished product edits, say so instead of dropping them. */
async function acStockChanged(moved, msg) {
  const n = (moved || []).reduce((s, x) => s + x[1], 0);
  if (!n) { toast(msg); return; }
  if (dirty()) { toast(`${msg} ${n} units are back in stock. You have unpublished product edits: publish them, then reload the page to see the new stock.`); return; }
  try { const r = await api("/api/admin/catalog"); LIVE = r.data; VERSION = r.version; W = clone(LIVE); state(); } catch (e) {}
  toast(`${msg} ${n} units are back in stock.`);
}
// Make an invoice for this client in the Invoice tab, with their details filled in.
function acNewInvoice(c) {
  IVD = { ...ivBlank(), notes: IVD.notes, cl: c.id, cid: c.code, client: { name: c.co && c.co !== c.n ? `${c.co} (${c.n})` : c.n, addr: [c.addr, c.area].filter(Boolean).join(", "), phone: c.tel } };
  const due = new Date(Date.now() + (c.terms || 0) * 864e5); IVD.due = new Date(due - due.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
  ivSave();
  document.querySelector('nav.tabs button[data-t="invoice"]').click();
}

/* ---------- A4 PDFs: statement of account and sales return, in the look of the Oxinab invoice ---------- */
function acPages({ title, meta, bill, cols, thead, rows, end, cont }) {
  const host = document.createElement("div"); host.className = "pfhost"; document.body.appendChild(host);
  const pages = [];
  const head = `<div class="ivtop"><div><img class="ivlogo" src="/invoice-logo.jpg" alt=""><p class="ivfrom"><b>Beirut - Lebanon</b><br><b>WA : +961 76 878 113</b><br><b>Email :</b> sales@oxinab.me</p></div>
<div class="ivr"><h1 class="ach">${title}</h1><table class="ivmeta">${meta.map(([k, v]) => `<tr><td>${k}</td><td class="bx">${v || "&nbsp;"}</td></tr>`).join("")}</table></div></div>
${bill ? `<div class="ivbill"><div class="bar">${bill[0]}</div><p>${bill[1] || "&nbsp;"}</p></div>` : ""}`;
  const page = (first) => {
    const p = document.createElement("section"); p.className = "ivp acp";
    p.innerHTML = `<div class="ivin">${first ? head : `<div class="ivcont"><img src="/invoice-logo.jpg" alt=""><b>${cont} <span style="color:#111;font-weight:400;font-size:13px">continued</span></b></div>`}<table class="ivt">${cols}${thead}<tbody></tbody></table><div class="ivend"></div></div><span class="ivpg"></span>`;
    host.appendChild(p); pages.push(p); return p;
  };
  const full = (p) => p.querySelector(".ivin").scrollHeight > p.querySelector(".ivin").clientHeight;
  let p = page(true);
  rows.forEach((html) => {
    const tr = document.createElement("tr"); tr.innerHTML = html;
    p.querySelector(".ivt tbody").appendChild(tr);
    if (full(p) && p.querySelector(".ivt tbody").children.length > 1) { tr.remove(); p = page(false); p.querySelector(".ivt tbody").appendChild(tr); }
  });
  p.querySelector(".ivend").innerHTML = end;
  if (full(p)) { p.querySelector(".ivend").innerHTML = ""; p = page(false); p.querySelector(".ivt").remove(); p.querySelector(".ivend").innerHTML = end; }
  if (pages.length > 1) pages.forEach((x, i) => (x.querySelector(".ivpg").textContent = `Page ${i + 1} of ${pages.length}`));
  return { host, pages };
}
async function acPdf(spec, props) {
  await pfLibs();
  const { host, pages } = acPages(spec);
  try {
    await document.fonts.ready;
    await Promise.all([...host.querySelectorAll("img")].map((i) => i.complete ? 0 : new Promise((r) => { i.onload = i.onerror = r; })));
    const pdf = new window.jspdf.jsPDF({ unit: "mm", format: "a4", compress: true }), shots = [];
    for (let i = 0; i < pages.length; i++) {
      const cv = await window.html2canvas(pages[i], { scale: 2.5, backgroundColor: "#ffffff", logging: false });
      const url = cv.toDataURL("image/jpeg", 0.93); shots.push(url);
      if (i) pdf.addPage();
      pdf.addImage(url, "JPEG", 0, 0, 210, 297, undefined, "FAST");
    }
    pdf.setProperties({ ...props, author: "Oxinab", creator: "Oxinab Command Center" });
    return { blob: pdf.output("blob"), shots };
  } finally { host.remove(); }
}
async function acShowPdf(title, name, spec, c, msg) {
  const m = document.createElement("div"); m.className = "mod"; m.id = "mod";
  m.innerHTML = `<div class="box pfbox" role="dialog" aria-label="${esc(title)}"><div class="row"><h2 style="font-size:19px">${esc(title)}</h2><span class="sp"></span><button class="btn" data-x>Close</button></div><div id="pfprev" class="pfprev"><p class="mu">Making the PDF…</p></div><div class="row" id="pfact"></div><p class="mu sm" id="pfhint" style="margin:0"></p></div>`;
  document.body.appendChild(m);
  m.querySelector("[data-x]").onclick = () => m.remove();
  let out;
  try { out = await acPdf(spec, { title }); } catch (e) { $("pfprev").innerHTML = '<p class="err">Could not make the PDF. Check your connection and try again.</p>'; return; }
  $("pfprev").innerHTML = out.shots.map((u, i) => `<img src="${u}" alt="Page ${i + 1}">`).join("");
  const file = new File([out.blob], name, { type: "application/pdf" }), url = URL.createObjectURL(out.blob);
  const tel = (c.tel || "").replace(/[^\d+]/g, "").replace(/^\+/, "").replace(/^00/, "").replace(/^0/, "961");
  const canShare = navigator.canShare && navigator.canShare({ files: [file] });
  $("pfact").innerHTML = `<a class="btn pri" href="${url}" download="${esc(name)}">⬇ Download PDF</a><a class="btn" href="${url}" target="_blank" rel="noopener">🖨 Open to print</a>${canShare ? `<button class="btn pri" id="acshare">Share PDF (WhatsApp…)</button>` : ""}${tel ? `<a class="btn" target="_blank" rel="noopener" href="https://wa.me/${esc(tel)}?text=${encodeURIComponent(msg)}">Open WhatsApp chat with client</a>` : ""}`;
  $("pfhint").textContent = canShare ? "Share sends the PDF straight to WhatsApp or another app on this device." : "On a computer: download the PDF, then open the WhatsApp chat and attach it.";
  if (canShare) $("acshare").onclick = async () => { try { await navigator.share({ files: [file], title, text: msg }); } catch (e) {} };
}
const acMo = (v) => `<div class="mo"><span>${v < 0 ? "-$" : "$"}</span><span>${v == null || v === "" ? "" : ivNum(Math.abs(v))}</span></div>`;
const acBill = (c) => [c.co && c.co !== c.n ? c.co : "", c.n, [c.addr, c.area].filter(Boolean).join(", "), c.tel].filter(Boolean).map(esc).join("<br>");
const acBank = `<div class="ivbank"><div><h3>BLOM BANK s.a.l.</h3><p><b>Client Name:</b> Oxinab est.</p><p><b>USD Account</b> 02-353-2482143-0</p><p><b>IBAN: LB14 0014 0000 4702 3532 4821 4310</b></p><p><b>LBP Account</b> 01-353-2482143-1</p><p><b>IBAN: LB76 0014 0000 4701 3532 4821 4311</b></p><p><b>Bank BIC / SWIFT Code:</b> BLOMLBBX</p></div><img class="ivstamp" src="/invoice-stamp.png" alt=""></div>`;
function acStatementShow(c, from, to) {
  const L = acLedger(c), bf = acBal(L.filter((x) => x.date < from)), rows = L.filter((x) => x.date >= from && x.date <= to), ag = acAging(L, to), close_ = acBal(L, to);
  let run = bf;
  const tr = [`<td>${ivDate(from)}</td><td></td><td><b>Balance brought forward</b></td><td></td><td></td><td>${acMo(bf)}</td>`,
    ...rows.map((x) => { run = r2(run + x.dr - x.cr); return `<td>${ivDate(x.date)}</td><td class="c">${esc(x.ref)}</td><td>${esc(x.desc)}</td><td>${x.dr ? acMo(x.dr) : ""}</td><td>${x.cr ? acMo(x.cr) : ""}</td><td>${acMo(run)}</td>`; })];
  const sdr = r2(rows.reduce((a, x) => a + x.dr, 0)), scr = r2(rows.reduce((a, x) => a + x.cr, 0));
  const end = `<div class="acsum"><table><tr><td>Brought forward</td><td>${acMo(bf)}</td></tr><tr><td>Invoices and charges</td><td>${acMo(sdr)}</td></tr><tr><td>Payments, discounts and returns</td><td>${acMo(-scr)}</td></tr><tr class="tt"><td>BALANCE DUE</td><td>${acMo(close_)}</td></tr></table></div>
<table class="acage"><thead><tr><th>Not due yet</th><th>1-30 days</th><th>31-60 days</th><th>61-90 days</th><th>Over 90 days</th><th>Total due</th></tr></thead><tbody><tr>${["cur", "d30", "d60", "d90", "old"].map((k) => `<td>${acMo(ag[k])}</td>`).join("")}<td><b>${acMo(Math.max(0, close_))}</b></td></tr></tbody></table>
<p class="acnote">Please check this statement and tell us within 7 days if anything is not right. Payment is due within ${c.terms} days of each invoice.</p>${acBank}
<div class="ivthanks"><i>Thank You For Your Business!</i><span>www.oxinab.me</span></div>`;
  const spec = {
    title: "STATEMENT OF ACCOUNT", cont: `STATEMENT · ${esc(c.code)}`,
    meta: [["Date", ivDate(ivToday())], ["Customer ID", esc(c.code)], ["From", ivDate(from)], ["To", ivDate(to)]],
    bill: ["CLIENT", acBill(c)],
    cols: `<colgroup><col style="width:82px"><col style="width:96px"><col style="width:262px"><col style="width:98px"><col style="width:98px"><col style="width:98px"></colgroup>`,
    thead: `<thead><tr><th>Date</th><th>Ref</th><th>DESCRIPTION</th><th>Debit</th><th>Credit</th><th>Balance</th></tr></thead>`,
    rows: tr, end,
  };
  const msg = `Hello${c.n ? " " + c.n : ""}, please find attached your Oxinab statement of account from ${ivDate(from)} to ${ivDate(to)}. Balance due: ${acM(close_)}. Thank you!`;
  acShowPdf(`Statement, ${c.n}`, `Oxinab-statement-${c.code}-${to}.pdf`, spec, c, msg);
}
function acReturnShow(r, c) {
  if (!r) return;
  c = c || acClient(r.cl) || { n: "", code: "", tel: "" };
  const t = acRetTotal(r);
  const rows = r.lines.map((l) => `<td>${esc(l.id)}</td><td>${esc(l.n)}</td><td class="c">${l.q}</td><td class="c">${l.p ? "$" + ivNum(l.p) : ""}</td><td class="c">${l.dc ? (+l.dc).toString() + "%" : ""}</td><td>${acMo(ivLine(l))}</td>`);
  while (rows.length < 4) rows.push(`<td>&nbsp;</td><td></td><td></td><td></td><td></td><td></td>`);
  const end = `<div class="acsum"><table><tr class="tt"><td>TOTAL CREDITED</td><td>${acMo(t)}</td></tr></table></div>
<div class="ivmid"><div class="ivc"><div class="bar">REASON</div><ul><li>${esc(r.reason) || "Goods returned by the client."}</li>${r.restock ? "<li>The returned goods were received back into Oxinab stock.</li>" : ""}<li>This amount is credited to the client's account.</li></ul></div></div>
${r.void ? `<p class="acvoid">CANCELLED ${ivDate(r.void.at.slice(0, 10))}</p>` : ""}${acBank}<div class="ivthanks"><i>Thank You For Your Business!</i><span>www.oxinab.me</span></div>`;
  const spec = {
    title: "SALES RETURN", cont: `SALES RETURN # ${esc(r.no)}`,
    meta: [["Date", ivDate(r.date)], ["Return #", esc(r.no)], ["Customer ID", esc(c.code)], ["Invoice #", esc(r.inv)]],
    bill: ["RETURNED BY", acBill(c)],
    cols: `<colgroup><col style="width:100px"><col style="width:352px"><col style="width:66px"><col style="width:64px"><col style="width:54px"><col style="width:98px"></colgroup>`,
    thead: `<thead><tr><th>Code</th><th>DESCRIPTION</th><th>Quantity</th><th>price</th><th>discount</th><th>Total</th></tr></thead>`,
    rows, end,
  };
  acShowPdf(`Sales return ${r.no}`, `Oxinab-sales-return-${r.no}.pdf`, spec, c, `Hello${c.n ? " " + c.n : ""}, please find attached Oxinab sales return ${r.no}. ${acM(t)} has been credited to your account. Thank you!`);
}
