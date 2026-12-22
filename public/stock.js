/* Oxinab Command Center: Stock tab.
   Stock report (what is in stock, its value at cost, low and out of stock), item movement (every unit in and out,
   with the balance after), purchases from suppliers (stock in with cost, batch and expiry), stock adjustments
   (damaged, expired, lost, samples, stock counts), expiry dates by batch, and the profit report by product and client.
   Every table can be downloaded for Excel. The owner and accountants can use all of it.
   Uses the helpers in admin.js, invoice.js (ivSums, ivLine, ivNum, ivDate, ivToday, r2, ivCat) and clients.js (AC, acLoad, acPdf…). */
let SK = null, SKERR = false; // { from, to, moves, costs, batches, purchases, nextPurchase, reasons }
const SV = { sub: "report", q: "", cat: -1, f: "all", it: "", k: "all", from: "", to: "", exp: 90 };
const SK_K = { in: "Purchase", pcx: "Purchase cancelled", adj: "Adjustment", sale: "Invoice", so: "Sales app order", cx: "Order cancelled", ret: "Sales return", rcx: "Return cancelled", set: "Typed in Products" };
const skUrl = "/api/admin/proforma?do=stock";
const skPost = (body) => api(skUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const skM = (v) => "$" + ivNum(v);
const skLive = () => (LIVE || W).items;
const skItem = (id) => skLive().find((i) => i.id === id);
const skCost = (id) => (SK && SK.costs[id] && SK.costs[id].avg) || 0;
const skNet = (i) => r2((i.p || 0) * (1 - (i.dc || 0) / 100));
const skDaysTo = (d) => Math.round((Date.parse(d) - Date.parse(ivToday())) / 864e5);
const skDaysAgo = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);

async function skLoad(force, from, to) {
  if (SK && !force && (!from || from >= SK.from) && (!to || to <= SK.to)) return SK;
  const q = from || to ? `&from=${encodeURIComponent(from || (SK && SK.from) || "")}&to=${encodeURIComponent(to || ivToday())}` : "";
  try { SK = await api(skUrl + q); SKERR = false; } catch (e) { SKERR = true; throw e; }
  skBadge();
  return SK;
}
// The tab's badge: products out of stock or low, and batches that expire within 30 days.
function skBadge() {
  const el = $("kbadge"); if (!el || !LIVE) return;
  const low = (W.set && W.set.low) || 0;
  let n = skLive().filter((i) => i.s != null && (i.s === 0 || (low && i.s <= low))).length;
  if (SK) for (const bl of Object.values(SK.batches)) for (const b of bl) if (b.exp && skDaysTo(b.exp) <= 30) n++;
  el.hidden = !n; el.textContent = n;
}
// A download for Excel: sheets = [{ name, rows: [{ column: value }] }].
let xlsxLib = null;
async function xlsxDownload(file, sheets) {
  try { await (xlsxLib || (xlsxLib = loadJs("/vendor/xlsx.mini.min.js"))); } catch (e) { xlsxLib = null; toast("Could not load the Excel maker. Check your connection and try again."); return; }
  const wb = XLSX.utils.book_new();
  for (const s of sheets) {
    const ws = XLSX.utils.json_to_sheet(s.rows.length ? s.rows : [{ "": "Nothing to show" }]);
    const keys = Object.keys(s.rows[0] || { "": "" });
    ws["!cols"] = keys.map((k) => ({ wch: Math.min(48, Math.max(k.length, ...s.rows.slice(0, 300).map((r) => String(r[k] == null ? "" : r[k]).length)) + 2) }));
    XLSX.utils.book_append_sheet(wb, ws, s.name.slice(0, 31));
  }
  XLSX.writeFile(wb, file);
}

function renderStock() {
  const el = $("t-stock"); if (!el) return;
  if (!SK) {
    el.innerHTML = SKERR ? '<div class="notice bad">Could not load the stock records. <button class="btn" id="skretry">Try again</button></div>' : '<p class="mu">Loading stock…</p>';
    if (SKERR) $("skretry").onclick = () => { SKERR = false; renderStock(); };
    else skLoad().then(() => TAB === "stock" && renderStock()).catch(() => TAB === "stock" && renderStock());
    return;
  }
  const tab = (k, t) => `<button role="tab" data-sks="${k}" aria-selected="${SV.sub === k}">${t}</button>`;
  el.innerHTML = `<nav class="tabs" role="tablist" id="sksub" style="margin:0 0 12px">${tab("report", "Stock report")}${tab("move", "Item movement")}${tab("buy", "Purchases")}${tab("adj", "Adjustments")}${tab("exp", "Expiry dates")}${tab("profit", "Profit")}</nav><div id="skbody"></div>`;
  $("sksub").onclick = (e) => { const b = e.target.closest("[data-sks]"); if (b) { SV.sub = b.dataset.sks; renderStock(); } };
  ({ report: skReport, move: skMoves, buy: skBuys, adj: skAdjs, exp: skExpiry, profit: skProfit })[SV.sub]();
}
const skBar = (extra) => `<div class="bar">${extra}<span class="sp"></span><button class="btn" id="skref">↻ Refresh</button><button class="btn" id="skxl">⬇ Excel</button></div>`;
function skBarWire(rowsFn, file, sheet) {
  $("skref").onclick = async () => { $("skref").disabled = true; try { await skLoad(true, SK.from, SK.to); const r = await api("/api/admin/catalog"); if (!dirty()) { LIVE = r.data; VERSION = r.version; W = clone(LIVE); } else LIVE = r.data; } catch (e) {} renderStock(); };
  $("skxl").onclick = () => xlsxDownload(file, [{ name: sheet, rows: rowsFn() }]);
}

/* ---------- Stock report ---------- */
function skSold(days) { const since = skDaysAgo(days), m = {}; for (const x of SK.moves) if ((x.k === "sale" || x.k === "so") && x.date >= since) m[x.it] = (m[x.it] || 0) - x.q; for (const x of SK.moves) if ((x.k === "ret" || x.k === "cx") && x.date >= since) m[x.it] = (m[x.it] || 0) - x.q; return m; }
function skNextExp(id) { const bl = (SK.batches[id] || []).filter((b) => b.exp && b.q > 0).sort((a, b) => (a.exp < b.exp ? -1 : 1)); return bl[0] || null; }
function skReport() {
  const low = (W.set && W.set.low) || 0, sold = skSold(30), cats = (LIVE || W).cats;
  const all = skLive().filter((i) => i.s != null);
  const isLow = (i) => low && i.s > 0 && i.s <= low;
  const val = r2(all.reduce((s, i) => s + i.s * skCost(i.id), 0)), retail = r2(all.reduce((s, i) => s + i.s * skNet(i), 0));
  const exp60 = all.filter((i) => { const b = skNextExp(i.id); return b && skDaysTo(b.exp) <= 60; }).length;
  const rows = () => {
    const q = SV.q.trim().toLowerCase();
    return all.filter((i) => (SV.cat < 0 || i.k === SV.cat) && (SV.f === "all" || (SV.f === "low" && isLow(i)) || (SV.f === "out" && i.s === 0) || (SV.f === "exp" && skNextExp(i.id) && skDaysTo(skNextExp(i.id).exp) <= 60) || (SV.f === "nocost" && !skCost(i.id)))
      && (!q || (i.id + " " + i.n).toLowerCase().includes(q))).sort((a, b) => a.k - b.k || a.n.localeCompare(b.n));
  };
  const xl = () => rows().map((i) => { const c = skCost(i.id), b = skNextExp(i.id), s30 = sold[i.id] || 0; return { Code: i.id, Product: i.n, Category: (cats[i.k] || {}).n || "", "In stock": i.s, "Average cost $": c, "Stock value at cost $": r2(i.s * c), "Client price $": skNet(i), "Stock value at client price $": r2(i.s * skNet(i)), "Margin %": c && skNet(i) ? r2((1 - c / skNet(i)) * 100) : "", "Sold last 30 days": s30, "Days of stock left": s30 > 0 ? Math.round(i.s / (s30 / 30)) : "", "Next expiry": b ? b.exp : "", Status: i.s === 0 ? "Out of stock" : isLow(i) ? "Low" : "" }; });
  $("skbody").innerHTML = `<div class="sum"><button data-skf="all"><b>${all.length}</b><span>Products with stock tracked</span></button><button data-skf="nocost"><b>${skM(val)}</b><span>Stock value at cost</span></button><button data-skf="all"><b>${skM(retail)}</b><span>At client prices</span></button><button data-skf="low" class="w"><b>${all.filter(isLow).length}</b><span>Low stock${low ? ` (${low} or less)` : ""}</span></button><button data-skf="out" class="x"><b>${all.filter((i) => i.s === 0).length}</b><span>Out of stock</span></button><button data-skf="exp" class="w"><b>${exp60}</b><span>Expiring within 60 days</span></button></div>
${skBar(`<input type="search" id="skq" placeholder="Search code or product" value="${esc(SV.q)}" style="flex:1 1 200px" aria-label="Search products"><select id="skcat" aria-label="Category"><option value="-1">All categories</option>${cats.map((c, k) => `<option value="${k}">${esc(c.n)}</option>`).join("")}</select><select id="skf" aria-label="Show"><option value="all">All products</option><option value="low">Low stock</option><option value="out">Out of stock</option><option value="exp">Expiring within 60 days</option><option value="nocost">No cost yet</option></select><button class="btn" id="skpdf">📄 PDF</button>`)}
${low ? "" : '<div class="notice">Low-stock alerts are off. Set "Low-stock warning at" in the Settings tab to see which products to reorder.</div>'}
<div class="tw"><table><thead><tr><th>Code</th><th>Product</th><th style="text-align:end">In stock</th><th style="text-align:end">Avg cost</th><th style="text-align:end">Value at cost</th><th style="text-align:end">Client price</th><th style="text-align:end">Margin</th><th style="text-align:end">Sold 30 days</th><th style="text-align:end">Days left</th><th>Next expiry</th></tr></thead><tbody id="skrows"></tbody></table></div>
<p class="mu sm">Average cost comes from purchases. For stock that was there before, click a cost to type it in. Stock goes down when an invoice is issued or a sales-app order is placed, and up with purchases and returns.</p>`;
  $("skcat").value = SV.cat; $("skf").value = SV.f;
  const draw = () => {
    $("skrows").innerHTML = rows().map((i) => {
      const c = skCost(i.id), b = skNextExp(i.id), s30 = sold[i.id] || 0, left = s30 > 0 ? Math.round(i.s / (s30 / 30)) : null, mg = c && skNet(i) ? Math.round((1 - c / skNet(i)) * 100) : null;
      return `<tr><td class="ref">${esc(i.id)}</td><td>${esc(i.n)}</td><td style="text-align:end"><b class="${i.s === 0 ? "st-cancelled" : isLow(i) ? "st-preparing" : ""}">${i.s}</b>${i.s === 0 ? ' <span class="pill out">Out</span>' : isLow(i) ? ' <span class="pill low">Low</span>' : ""}</td><td style="text-align:end"><a href="#" data-skcost="${esc(i.id)}" title="Set the cost">${c ? skM(c) : "set cost"}</a></td><td style="text-align:end">${c ? skM(i.s * c) : "–"}</td><td style="text-align:end">${skM(skNet(i))}</td><td style="text-align:end">${mg == null ? "–" : mg + "%"}</td><td style="text-align:end">${s30 || ""}</td><td style="text-align:end" class="${left != null && left < 14 ? "st-cancelled" : ""}">${left == null ? "" : left}</td><td>${b ? `<span class="${skDaysTo(b.exp) < 0 ? "st-cancelled" : skDaysTo(b.exp) <= 60 ? "st-preparing" : ""}">${ivDate(b.exp)}</span>` : ""}</td></tr>`;
    }).join("") || '<tr><td colspan="10" class="mu">No products match. Products show here once they have a stock number.</td></tr>';
  };
  draw();
  $("skq").oninput = (e) => { SV.q = e.target.value; draw(); };
  $("skcat").onchange = (e) => { SV.cat = +e.target.value; draw(); };
  $("skf").onchange = (e) => { SV.f = e.target.value; draw(); };
  $("skbody").querySelector(".sum").onclick = (e) => { const b = e.target.closest("[data-skf]"); if (b) { SV.f = b.dataset.skf; $("skf").value = SV.f; draw(); } };
  $("skrows").onclick = async (e) => {
    const a = e.target.closest("[data-skcost]"); if (!a) return; e.preventDefault();
    const v = prompt(`Average cost per unit for ${a.dataset.skcost} ($)`, skCost(a.dataset.skcost) || "");
    if (v === null || !(+v >= 0)) return;
    try { const r = await skPost({ op: "cost", id: a.dataset.skcost, avg: +v }); SK.costs = r.costs; draw(); toast("Cost saved."); } catch (err) { if (err.status !== 401) toast("Could not save the cost. Try again."); }
  };
  skBarWire(xl, `Oxinab-stock-report-${ivToday()}.xlsx`, "Stock report");
  $("skpdf").onclick = () => {
    const r = xl();
    acShowPdf("Stock report", `Oxinab-stock-report-${ivToday()}.pdf`, {
      title: "STOCK REPORT", cont: "STOCK REPORT", meta: [["Date", ivDate(ivToday())], ["Products", r.length], ["Value at cost", skM(r.reduce((s, x) => s + x["Stock value at cost $"], 0))]], bill: null,
      cols: `<colgroup><col style="width:86px"><col style="width:300px"><col style="width:70px"><col style="width:90px"><col style="width:98px"><col style="width:90px"></colgroup>`,
      thead: `<thead><tr><th>Code</th><th>PRODUCT</th><th>In stock</th><th>Avg cost</th><th>Value</th><th>Expiry</th></tr></thead>`,
      rows: r.map((x) => `<td>${esc(x.Code)}</td><td>${esc(x.Product)}</td><td class="c">${x["In stock"]}${x.Status ? " " + (x.Status === "Low" ? "▼" : "✕") : ""}</td><td class="c">${x["Average cost $"] ? "$" + ivNum(x["Average cost $"]) : "–"}</td><td>${acMo(x["Stock value at cost $"])}</td><td class="c">${x["Next expiry"] ? ivDate(x["Next expiry"]) : ""}</td>`),
      end: `<p class="acnote">▼ low stock · ✕ out of stock. Values use the average purchase cost.</p>`,
    }, { tel: "" }, "Oxinab stock report");
  };
}

/* ---------- Item movement ---------- */
async function skRange(from, to) { if (from < SK.from || to > SK.to) { $("skbody").innerHTML = '<p class="mu">Loading…</p>'; try { await skLoad(true, from < SK.from ? from : SK.from, to > SK.to ? to : SK.to); } catch (e) { toast("Could not load that period. Try again."); } } }
function skMoves() {
  if (!SV.from) SV.from = skDaysAgo(30); if (!SV.to) SV.to = ivToday();
  const it = SV.it ? skItem(SV.it) : null;
  const list = () => SK.moves.filter((x) => x.date >= SV.from && x.date <= SV.to && (!SV.it || x.it === SV.it) && (SV.k === "all" || x.k === SV.k)).sort((a, b) => (a.at < b.at ? -1 : 1));
  const L = list(), ins = L.reduce((s, x) => s + Math.max(0, x.q), 0), outs = L.reduce((s, x) => s + Math.max(0, -x.q), 0);
  const first = L.find((x) => x.bal != null), open = first ? first.bal - first.q : null;
  const xl = () => list().map((x) => ({ Date: x.date, Code: x.it, Product: x.n, Type: SK_K[x.k] || x.k, Reference: x.ref, Details: x.note + (x.cl && typeof acClient === "function" && acClient(x.cl) ? " · " + acClient(x.cl).n : ""), In: x.q > 0 ? x.q : "", Out: x.q < 0 ? -x.q : "", "Balance after": x.bal == null ? "" : x.bal, "Cost $": x.cost || "", "Amount $": x.amt || "", By: x.by }));
  $("skbody").innerHTML = `${skBar(`<input id="skit" list="skdl" placeholder="All products, or type a code or name" value="${it ? esc(it.id + " · " + it.n) : ""}" style="flex:1 1 240px" aria-label="Product"><datalist id="skdl">${skLive().map((i) => `<option value="${esc(i.id)} · ${esc(i.n)}">`).join("")}</datalist>
<label class="f">From<input type="date" id="skfrom" value="${SV.from}"></label><label class="f">To<input type="date" id="skto" value="${SV.to}"></label><select id="skk" aria-label="Type" style="align-self:flex-end"><option value="all">All movements</option>${Object.entries(SK_K).map(([k, t]) => `<option value="${k}">${t}</option>`).join("")}</select>`)}
${it ? `<div class="sum"><div class="panel" style="padding:10px 14px;gap:0"><span class="mu sm">At the start</span><b style="font:700 20px Outfit,sans-serif">${open == null ? "–" : open}</b></div><div class="panel" style="padding:10px 14px;gap:0"><span class="mu sm">In</span><b style="font:700 20px Outfit,sans-serif" class="st-paid">+${ins}</b></div><div class="panel" style="padding:10px 14px;gap:0"><span class="mu sm">Out</span><b style="font:700 20px Outfit,sans-serif" class="st-cancelled">−${outs}</b></div><div class="panel" style="padding:10px 14px;gap:0"><span class="mu sm">In stock now</span><b style="font:700 20px Outfit,sans-serif">${it.s == null ? "Not tracked" : it.s}</b></div></div>` : ""}
<div class="tw"><table><thead><tr><th>Date</th>${it ? "" : "<th>Product</th>"}<th>Type</th><th>Ref</th><th>Details</th><th style="text-align:end">In</th><th style="text-align:end">Out</th><th style="text-align:end">Balance</th><th>By</th></tr></thead><tbody>${L.slice(-1500).reverse().map((x) => `<tr><td>${ivDate(x.date)}</td>${it ? "" : `<td><a href="#" data-skit="${esc(x.it)}">${esc(x.n)}</a> <span class="mu sm">${esc(x.it)}</span></td>`}<td>${SK_K[x.k] || x.k}</td><td class="ref">${esc(x.ref)}</td><td>${esc(x.note)}${x.cl && typeof acClient === "function" && acClient(x.cl) ? ` · ${esc(acClient(x.cl).n)}` : ""}${x.batch ? ` <span class="mu sm">batch ${esc(x.batch)}</span>` : ""}</td><td style="text-align:end" class="st-paid">${x.q > 0 ? "+" + x.q : ""}</td><td style="text-align:end" class="st-cancelled">${x.q < 0 ? "−" + -x.q : ""}</td><td style="text-align:end">${x.bal == null ? "–" : x.bal}</td><td class="sm">${esc(x.by)}</td></tr>`).join("") || `<tr><td colspan="9" class="mu">No movements in this period.</td></tr>`}</tbody></table></div>
<p class="mu sm">Newest first. Movements are recorded from today on: purchases, invoices, sales-app orders, returns, adjustments and stock typed in the Products tab.</p>`;
  $("skk").value = SV.k;
  const pick = () => { const v = $("skit").value.trim(); if (!v) { SV.it = ""; skMoves(); return; } const i = ivCat(v.split(" · ")[0].trim()); if (i) { SV.it = i.id; skMoves(); } };
  $("skit").onchange = pick;
  $("skfrom").onchange = async (e) => { SV.from = e.target.value || skDaysAgo(30); await skRange(SV.from, SV.to); skMoves(); };
  $("skto").onchange = async (e) => { SV.to = e.target.value || ivToday(); await skRange(SV.from, SV.to); skMoves(); };
  $("skk").onchange = (e) => { SV.k = e.target.value; skMoves(); };
  $("skbody").querySelector("tbody").onclick = (e) => { const a = e.target.closest("[data-skit]"); if (a) { e.preventDefault(); SV.it = a.dataset.skit; skMoves(); } };
  skBarWire(xl, `Oxinab-item-movement-${SV.it ? SV.it + "-" : ""}${SV.from}-to-${SV.to}.xlsx`, "Item movement");
}

/* ---------- Purchases ---------- */
const skBuyTotal = (d) => r2(d.lines.reduce((s, l) => s + l.q * l.cost, 0));
function skBuys() {
  const P = SK.purchases;
  const xl = () => P.flatMap((d) => d.lines.map((l) => ({ "Purchase #": d.no, Date: d.date, Supplier: d.sup, "Supplier invoice": d.sinv, Code: l.id, Product: l.n, Qty: l.q, "Unit cost $": l.cost, "Total $": r2(l.q * l.cost), Batch: l.batch, Expiry: l.exp, Cancelled: d.void ? "Yes" : "" })));
  $("skbody").innerHTML = `${skBar(`<button class="btn pri" id="skbuy">+ New purchase</button>`)}
<div class="tw"><table><thead><tr><th>Purchase #</th><th>Date</th><th>Supplier</th><th>Supplier invoice</th><th>Items</th><th style="text-align:end">Total cost</th><th>By</th><th></th></tr></thead><tbody>${P.map((d) => `<tr${d.void ? ' class="off"' : ""}><td class="ref">${esc(d.no)}</td><td>${ivDate(d.date)}</td><td>${esc(d.sup)}</td><td>${esc(d.sinv)}</td><td>${d.lines.map((l) => `${l.q} × ${esc(l.n)}${l.exp ? ` <span class="mu sm">exp ${ivDate(l.exp)}</span>` : ""}`).join("<br>")}</td><td style="text-align:end">${skM(skBuyTotal(d))}</td><td class="sm">${esc(d.by)}${d.void ? `<br><b class="st-cancelled">Cancelled</b>` : ""}</td><td>${d.void ? "" : `<button class="btn dng" data-skvoid="${esc(d.no)}">Cancel</button>`}</td></tr>`).join("") || '<tr><td colspan="8" class="mu">No purchases yet. When goods arrive from a supplier, press "+ New purchase": the stock goes up and the cost is kept for the profit report.</td></tr>'}</tbody></table></div>`;
  $("skbuy").onclick = skBuyForm;
  $("skbody").querySelector("tbody").onclick = async (e) => {
    const b = e.target.closest("[data-skvoid]"); if (!b) return;
    if (!confirmTwice(b, "Cancel? Tap again")) return;
    b.disabled = true;
    try { const r = await skPost({ op: "voidpurchase", no: b.dataset.skvoid }); const k = SK.purchases.findIndex((x) => x.no === r.doc.no); SK.purchases[k] = r.doc; await skAfter(`Purchase ${r.doc.no} cancelled; its units are out of stock again.`); }
    catch (err) { b.disabled = false; if (err.status !== 401) toast("Could not cancel. Try again."); }
  };
  skBarWire(xl, `Oxinab-purchases-${ivToday()}.xlsx`, "Purchases");
}
// After a change on the server: new stock records, and the new catalogue (unless there are unpublished product edits).
async function skAfter(msg) {
  try { await skLoad(true, SK.from, SK.to); } catch (e) {}
  try { const r = await api("/api/admin/catalog"); if (dirty()) LIVE = r.data; else { LIVE = r.data; VERSION = r.version; W = clone(LIVE); } state(); } catch (e) {}
  toast(msg + (dirty() ? " You have unpublished product edits: publish them, then reload the page to see the new stock." : ""));
  if (TAB === "stock") renderStock();
}
function skLinesForm(title, cols, rowHtml, onAdd, foot) {
  const m = acModal(title, `${cols.head}<div class="tw"><table class="ivrows"><thead><tr>${cols.th}</tr></thead><tbody id="skl"></tbody></table></div>
<div class="row"><input id="skadd" list="skadl" placeholder="Add a product: type a code or name" style="flex:1 1 240px"><datalist id="skadl">${skLive().map((i) => `<option value="${esc(i.id)} · ${esc(i.n)}">`).join("")}</datalist></div>${foot}`);
  m.querySelector(".box").style.width = "min(980px,100%)";
  const add = () => { const v = $("skadd").value, it = ivCat(v.split(" · ")[0].trim()); if (!it) return; onAdd(it); $("skadd").value = ""; };
  $("skadd").addEventListener("change", add);
  $("skadd").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); add(); } });
  return m;
}
function skBuyForm() {
  const R = { lines: [] }, sups = [...new Set(SK.purchases.map((d) => d.sup).filter(Boolean))];
  const draw = () => { $("skl").innerHTML = R.lines.map((l, k) => `<tr data-k="${k}"><td class="ref">${esc(l.id)}</td><td>${esc(l.n)}<br><span class="mu sm">In stock ${skItem(l.id) && skItem(l.id).s != null ? skItem(l.id).s : "–"}</span></td><td><input class="n" type="number" min="1" step="1" data-b="q" value="${l.q}" style="width:70px" aria-label="Quantity"></td><td><input class="n" type="number" min="0" step="0.0001" data-b="cost" value="${l.cost || ""}" placeholder="0.00" style="width:90px" aria-label="Unit cost"></td><td><input data-b="batch" value="${esc(l.batch)}" maxlength="40" style="width:110px" aria-label="Batch or lot"></td><td><input type="date" data-b="exp" value="${esc(l.exp)}" aria-label="Expiry date"></td><td style="text-align:end" data-amt>${skM(l.q * l.cost)}</td><td><button class="btn" data-rm aria-label="Remove row">✕</button></td></tr>`).join("") || '<tr><td colspan="8" class="mu">Add the products that arrived.</td></tr>'; tot(); };
  const tot = () => { $("sktot").textContent = "Total cost: " + skM(R.lines.reduce((s, l) => s + l.q * l.cost, 0)); $("skl").querySelectorAll("tr[data-k]").forEach((r) => { const l = R.lines[+r.dataset.k]; r.querySelector("[data-amt]").textContent = skM(l.q * l.cost); }); };
  skLinesForm("New purchase from a supplier", {
    head: `<div class="g2"><label class="f">Supplier<input id="sksup" list="sksupl" maxlength="80"><datalist id="sksupl">${sups.map((s) => `<option value="${esc(s)}">`).join("")}</datalist></label><label class="f">Supplier invoice no.<input id="sksinv" maxlength="40"></label><label class="f">Date received<input type="date" id="skdate" value="${ivToday()}"></label><label class="f">Note<input id="sknote" maxlength="400"></label></div>`,
    th: `<th>Code</th><th>Product</th><th>Qty</th><th>Unit cost $</th><th>Batch / lot</th><th>Expiry</th><th style="text-align:end">Total</th><th></th>`,
  }, null, (it) => { const have = R.lines.find((l) => l.id === it.id); if (have) have.q++; else R.lines.push({ id: it.id, n: it.n, q: 1, cost: (SK.costs[it.id] && SK.costs[it.id].last) || 0, batch: "", exp: "" }); draw(); },
  `<div class="row"><b id="sktot"></b><span class="sp"></span><p class="err" id="skerr" style="margin:0"></p><button class="btn pri" id="skgo">Save purchase</button></div><p class="mu sm" style="margin:0">Saving adds the units to stock (${esc(SK.nextPurchase)}). Products without stock tracking start tracking with this number.</p>`);
  draw();
  $("skl").oninput = (e) => { const t = e.target, l = R.lines[+t.closest("tr").dataset.k]; if (!t.dataset.b) return; l[t.dataset.b] = t.dataset.b === "q" ? Math.max(0, Math.floor(+t.value) || 0) : t.dataset.b === "cost" ? Math.max(0, +t.value || 0) : t.value; tot(); };
  $("skl").onclick = (e) => { if (e.target.closest("[data-rm]")) { R.lines.splice(+e.target.closest("tr").dataset.k, 1); draw(); } };
  $("skgo").onclick = async () => {
    const lines = R.lines.filter((l) => l.q > 0);
    if (!lines.length) { $("skerr").textContent = "Add at least one product."; return; }
    const b = $("skgo"); b.disabled = true; b.textContent = "Saving…";
    try { const r = await skPost({ op: "purchase", doc: { sup: $("sksup").value, sinv: $("sksinv").value, date: $("skdate").value, note: $("sknote").value, lines } }); close(); SV.sub = "buy"; await skAfter(`Purchase ${r.doc.no} saved. ${lines.reduce((s, l) => s + l.q, 0)} units added to stock.`); }
    catch (err) { b.disabled = false; b.textContent = "Save purchase"; if (err.status !== 401) $("skerr").textContent = "Could not save. Try again."; }
  };
}

/* ---------- Adjustments ---------- */
function skAdjs() {
  const A = SK.moves.filter((x) => x.k === "adj").sort((a, b) => (a.at < b.at ? 1 : -1));
  const xl = () => A.map((x) => ({ Date: x.date, Reference: x.ref, Code: x.it, Product: x.n, Change: x.q, "Balance after": x.bal, "Reason and note": x.note, "Value at cost $": r2(x.q * (x.cost || 0)), By: x.by }));
  $("skbody").innerHTML = `${skBar(`<button class="btn pri" id="skadj">+ Stock adjustment</button>`)}
<div class="tw"><table><thead><tr><th>Date</th><th>Ref</th><th>Product</th><th style="text-align:end">Change</th><th style="text-align:end">Balance</th><th>Reason</th><th style="text-align:end">Value at cost</th><th>By</th></tr></thead><tbody>${A.map((x) => `<tr><td>${ivDate(x.date)}</td><td class="ref">${esc(x.ref)}</td><td>${esc(x.n)} <span class="mu sm">${esc(x.it)}</span></td><td style="text-align:end" class="${x.q < 0 ? "st-cancelled" : "st-paid"}">${x.q > 0 ? "+" : "−"}${Math.abs(x.q)}</td><td style="text-align:end">${x.bal == null ? "–" : x.bal}</td><td>${esc(x.note)}</td><td style="text-align:end">${x.cost ? skM(x.q * x.cost) : "–"}</td><td class="sm">${esc(x.by)}</td></tr>`).join("") || `<tr><td colspan="8" class="mu">No adjustments in the loaded period. Use one for damaged, expired, lost or sample units, or after counting the stock.</td></tr>`}</tbody></table></div>`;
  $("skadj").onclick = skAdjForm;
  skBarWire(xl, `Oxinab-stock-adjustments-${ivToday()}.xlsx`, "Adjustments");
}
function skAdjForm() {
  const R = { lines: [] };
  const count = () => $("skreason").value === "count";
  const draw = () => { $("skl").innerHTML = R.lines.map((l, k) => { const it = skItem(l.id), bl = SK.batches[l.id] || []; return `<tr data-k="${k}"><td class="ref">${esc(l.id)}</td><td>${esc(l.n)}</td><td style="text-align:end">${it && it.s != null ? it.s : "–"}</td><td><input class="n" type="number" step="1" ${count() ? 'min="0"' : ""} data-a="q" value="${l.q}" style="width:80px" aria-label="${count() ? "Counted" : "Change"}"></td><td>${bl.length ? `<select data-a="batch" aria-label="Batch"><option value="">Soonest to expire</option>${bl.map((b) => `<option value="${esc(b.b)}" ${b.b === l.batch ? "selected" : ""}>${esc(b.b || "no batch")}${b.exp ? " · exp " + ivDate(b.exp) : ""} (${b.q})</option>`).join("")}</select>` : '<span class="mu sm">–</span>'}</td><td><button class="btn" data-rm aria-label="Remove row">✕</button></td></tr>`; }).join("") || '<tr><td colspan="6" class="mu">Add the products to adjust.</td></tr>'; $("skqh").textContent = count() ? "Counted" : "Change (− out, + in)"; };
  skLinesForm("Stock adjustment", {
    head: `<div class="g2"><label class="f">Reason<select id="skreason">${Object.entries(SK.reasons).map(([k, t]) => `<option value="${k}">${t}</option>`).join("")}</select></label><label class="f">Date<input type="date" id="skdate" value="${ivToday()}"></label><label class="f" style="grid-column:1/-1">Note<input id="sknote" maxlength="300"></label></div>`,
    th: `<th>Code</th><th>Product</th><th style="text-align:end">In stock</th><th id="skqh">Change</th><th>Batch</th><th></th>`,
  }, null, (it) => { if (!R.lines.some((l) => l.id === it.id)) R.lines.push({ id: it.id, n: it.n, q: count() ? (it.s || 0) : -1, batch: "" }); draw(); },
  `<div class="row"><span class="mu sm" id="skhint" style="flex:1"></span><p class="err" id="skerr" style="margin:0"></p><button class="btn pri" id="skgo">Save adjustment</button></div>`);
  const hint = () => ($("skhint").textContent = count() ? "Type the number you counted; the app records the difference." : "Type −2 for two units out (damaged, lost, sample…) or +2 for two found.");
  $("skreason").onchange = () => { R.lines.forEach((l) => { const it = skItem(l.id); l.q = count() ? (it && it.s) || 0 : -1; }); draw(); hint(); };
  draw(); hint();
  $("skl").oninput = (e) => { const t = e.target, l = R.lines[+t.closest("tr").dataset.k]; if (t.dataset.a === "q") l.q = Math.round(+t.value) || 0; };
  $("skl").onchange = (e) => { const t = e.target; if (t.dataset.a === "batch") R.lines[+t.closest("tr").dataset.k].batch = t.value; };
  $("skl").onclick = (e) => { if (e.target.closest("[data-rm]")) { R.lines.splice(+e.target.closest("tr").dataset.k, 1); draw(); } };
  $("skgo").onclick = async () => {
    if (!R.lines.length) { $("skerr").textContent = "Add at least one product."; return; }
    const b = $("skgo"); b.disabled = true;
    try { const r = await skPost({ op: "adjust", reason: $("skreason").value, date: $("skdate").value, note: $("sknote").value, lines: R.lines }); close(); SV.sub = "adj"; await skAfter(`Adjustment ${r.ref} saved.`); }
    catch (err) { b.disabled = false; if (err.status !== 401) $("skerr").textContent = err.message === "no_change" ? "Nothing changes: the counted numbers match the stock." : "Could not save. Try again."; }
  };
}

/* ---------- Expiry dates ---------- */
function skExpiry() {
  const all = [];
  for (const [id, bl] of Object.entries(SK.batches)) { const it = skItem(id); for (const b of bl) if (b.q > 0) all.push({ id, n: it ? it.n : id, ...b, days: b.exp ? skDaysTo(b.exp) : null }); }
  const rows = () => all.filter((x) => SV.exp === 0 || (x.days != null && x.days <= SV.exp)).sort((a, b) => (a.exp || "9999") < (b.exp || "9999") ? -1 : 1);
  const xl = () => rows().map((x) => ({ Code: x.id, Product: x.n, Batch: x.b, Expiry: x.exp, "Days left": x.days == null ? "" : x.days, Units: x.q, "Value at cost $": r2(x.q * skCost(x.id)) }));
  const R = rows();
  $("skbody").innerHTML = `${skBar(`<select id="skexp" aria-label="Show"><option value="0">All batches</option><option value="30">Expired or within 30 days</option><option value="60">Within 60 days</option><option value="90">Within 90 days</option><option value="180">Within 6 months</option></select>`)}
<div class="sum"><div class="panel" style="padding:10px 14px;gap:0"><span class="mu sm">Expired</span><b style="font:700 20px Outfit,sans-serif" class="st-cancelled">${all.filter((x) => x.days != null && x.days < 0).reduce((s, x) => s + x.q, 0)} units</b></div><div class="panel" style="padding:10px 14px;gap:0"><span class="mu sm">Within 30 days</span><b style="font:700 20px Outfit,sans-serif" class="st-preparing">${all.filter((x) => x.days != null && x.days >= 0 && x.days <= 30).reduce((s, x) => s + x.q, 0)} units</b></div><div class="panel" style="padding:10px 14px;gap:0"><span class="mu sm">Value at risk (90 days)</span><b style="font:700 20px Outfit,sans-serif">${skM(all.filter((x) => x.days != null && x.days <= 90).reduce((s, x) => s + x.q * skCost(x.id), 0))}</b></div></div>
<div class="tw"><table><thead><tr><th>Code</th><th>Product</th><th>Batch</th><th>Expiry</th><th style="text-align:end">Days left</th><th style="text-align:end">Units</th><th style="text-align:end">Value at cost</th></tr></thead><tbody>${R.map((x) => `<tr><td class="ref">${esc(x.id)}</td><td>${esc(x.n)}</td><td>${esc(x.b || "–")}</td><td>${x.exp ? ivDate(x.exp) : "–"}</td><td style="text-align:end" class="${x.days != null && x.days < 0 ? "st-cancelled" : x.days != null && x.days <= 60 ? "st-preparing" : ""}">${x.days == null ? "" : x.days < 0 ? "Expired" : x.days}</td><td style="text-align:end">${x.q}</td><td style="text-align:end">${skCost(x.id) ? skM(x.q * skCost(x.id)) : "–"}</td></tr>`).join("") || `<tr><td colspan="7" class="mu">${all.length ? "No batches in this window." : "No batches yet. Enter the batch and expiry date on purchases to follow them here."}</td></tr>`}</tbody></table></div>
<p class="mu sm">Sales take units from the batch that expires first. Expired units can be taken out with an adjustment (reason Expired).</p>`;
  $("skexp").value = SV.exp;
  $("skexp").onchange = (e) => { SV.exp = +e.target.value; skExpiry(); };
  skBarWire(xl, `Oxinab-expiry-${ivToday()}.xlsx`, "Expiry dates");
}

/* ---------- Profit ---------- */
function skProfit() {
  if (!AC) { $("skbody").innerHTML = '<p class="mu">Loading invoices…</p>'; acLoad().then(() => SV.sub === "profit" && TAB === "stock" && skProfit()).catch(() => ($("skbody").innerHTML = '<div class="notice bad">Could not load the invoices.</div>')); return; }
  acIndex();
  if (!SV.from) SV.from = skDaysAgo(30); if (!SV.to) SV.to = ivToday();
  const saleCost = {}; for (const x of SK.moves) if (x.k === "sale" && x.cost) saleCost[x.ref + "|" + x.it] = x.cost;
  const P = new Map(), C = new Map(); let nocost = 0;
  const owner = (d) => { for (const [cid, l] of Object.entries(ACX.inv)) if (l.includes(d)) return acClient(cid); return null; };
  const add = (key, map, label, rev, cost, q) => { const x = map.get(key) || { label, q: 0, rev: 0, cost: 0 }; x.q += q; x.rev = r2(x.rev + rev); x.cost = r2(x.cost + cost); map.set(key, x); };
  for (const d of AC.invoices) {
    if (d.date < SV.from || d.date > SV.to) continue;
    const c = owner(d), ck = c ? c.id : "_" + (d.client.name || "?"), cl = c ? `${c.code} · ${c.n}` : (d.client.name || "No client") + " (no account)";
    const s = ivSums(d), extra = s.ship; // delivery charged is revenue without a product cost
    for (const l of d.lines) {
      const unit = saleCost[d.no + "|" + l.id] || skCost(l.id); if (!unit && l.id) nocost++;
      const rev = ivLine(l), cost = r2(unit * l.q), key = l.id || l.n;
      add(key, P, [l.id, l.n], rev, cost, l.q); add(ck, C, cl, rev, cost, l.q);
    }
    if (extra) { add("_ship", P, ["", "Delivery charged"], extra, 0, 0); add(ck, C, cl, extra, 0, 0); }
    if (s.disc) { add("_disc", P, ["", "Discounts on invoice totals"], -s.disc, 0, 0); add(ck, C, cl, -s.disc, 0, 0); }
  }
  for (const r of AC.returns) {
    if (r.void || r.date < SV.from || r.date > SV.to) continue;
    const c = acClient(r.cl), ck = c ? c.id : "_?", cl = c ? `${c.code} · ${c.n}` : "?";
    for (const l of r.lines) { const unit = skCost(l.id), rev = -ivLine(l), cost = -r2(unit * l.q); add(l.id || l.n, P, [l.id, l.n], rev, cost, -l.q); add(ck, C, cl, rev, cost, -l.q); }
  }
  const tot = [...P.values()].reduce((a, x) => ({ rev: a.rev + x.rev, cost: a.cost + x.cost }), { rev: 0, cost: 0 });
  const mg = (x) => (x.rev ? Math.round(((x.rev - x.cost) / x.rev) * 1000) / 10 + "%" : "–");
  const tbl = (map, prod) => [...map.values()].sort((a, b) => b.rev - b.cost - (a.rev - a.cost)).map((x) => `<tr><td>${prod ? `${esc(x.label[1])} <span class="mu sm">${esc(x.label[0])}</span>` : esc(x.label)}</td>${prod ? `<td style="text-align:end">${x.q}</td>` : ""}<td style="text-align:end">${skM(x.rev)}</td><td style="text-align:end">${skM(x.cost)}</td><td style="text-align:end" class="${x.rev - x.cost < 0 ? "st-cancelled" : ""}"><b>${skM(r2(x.rev - x.cost))}</b></td><td style="text-align:end">${mg(x)}</td></tr>`).join("") || `<tr><td colspan="6" class="mu">No invoices in this period.</td></tr>`;
  const xl = () => [
    { name: "By product", rows: [...P.values()].map((x) => ({ Code: x.label[0], Product: x.label[1], Units: x.q, "Sales $": x.rev, "Cost $": x.cost, "Profit $": r2(x.rev - x.cost), "Margin %": x.rev ? r2(((x.rev - x.cost) / x.rev) * 100) : "" })) },
    { name: "By client", rows: [...C.values()].map((x) => ({ Client: x.label, "Sales $": x.rev, "Cost $": x.cost, "Profit $": r2(x.rev - x.cost), "Margin %": x.rev ? r2(((x.rev - x.cost) / x.rev) * 100) : "" })) },
  ];
  $("skbody").innerHTML = `${skBar(`<label class="f">From<input type="date" id="skfrom" value="${SV.from}"></label><label class="f">To<input type="date" id="skto" value="${SV.to}"></label>`)}
<div class="sum"><div class="panel" style="padding:10px 14px;gap:0"><span class="mu sm">Sales (net of returns)</span><b style="font:700 22px Outfit,sans-serif">${skM(r2(tot.rev))}</b></div><div class="panel" style="padding:10px 14px;gap:0"><span class="mu sm">Cost of goods</span><b style="font:700 22px Outfit,sans-serif">${skM(r2(tot.cost))}</b></div><div class="panel" style="padding:10px 14px;gap:0"><span class="mu sm">Gross profit</span><b style="font:700 22px Outfit,sans-serif" class="st-paid">${skM(r2(tot.rev - tot.cost))}</b></div><div class="panel" style="padding:10px 14px;gap:0"><span class="mu sm">Margin</span><b style="font:700 22px Outfit,sans-serif">${mg(tot)}</b></div></div>
${nocost ? `<div class="notice">${nocost} invoice ${nocost === 1 ? "line has" : "lines have"} a product without a cost, so the profit there is overstated. Add purchases, or set costs in the Stock report.</div>` : ""}
<div class="g2" style="align-items:start"><div class="tw"><table><thead><tr><th>Product</th><th style="text-align:end">Units</th><th style="text-align:end">Sales</th><th style="text-align:end">Cost</th><th style="text-align:end">Profit</th><th style="text-align:end">Margin</th></tr></thead><tbody>${tbl(P, true)}</tbody></table></div>
<div class="tw"><table><thead><tr><th>Client</th><th style="text-align:end">Sales</th><th style="text-align:end">Cost</th><th style="text-align:end">Profit</th><th style="text-align:end">Margin</th></tr></thead><tbody>${tbl(C, false)}</tbody></table></div></div>
<p class="mu sm">From invoices and sales returns in the period. Cost is the average purchase cost when the invoice was issued (or today's average for older invoices).</p>`;
  $("skfrom").onchange = (e) => { SV.from = e.target.value || skDaysAgo(30); skProfit(); };
  $("skto").onchange = (e) => { SV.to = e.target.value || ivToday(); skProfit(); };
  $("skref").onclick = async () => { try { await Promise.all([acLoad(true), skLoad(true, SK.from, SK.to)]); } catch (e) {} skProfit(); };
  $("skxl").onclick = () => xlsxDownload(`Oxinab-profit-${SV.from}-to-${SV.to}.xlsx`, xl());
}
