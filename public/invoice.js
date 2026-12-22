/* Oxinab Command Center: Invoice tab.
   Paste an order as text (a WhatsApp order, or lines like "G03253 x3 25%"), check the rows, and issue the stamped
   Oxinab invoice as an A4 PDF, laid out like the paper invoice. Numbers come from the server (202600125, 202600126…).
   Uses the helpers in admin.js ($, esc, api, toast, W, ORD) and proforma.js (pfLibs). */
let INV = null; // { next, docs }
const IVKEY = "oxinv-draft";
const IV_NOTES = "Goods sold are non-returnable and non-exchangeable after 7 days from the date of receipt.\nInvoice payment in Lebanese Lira or US Dollars based on the official exchange rate.\nPrice includes delivery.";
const ivToday = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); };
const ivBlank = () => ({ text: "", no: "", cid: "", cl: "", date: ivToday(), due: ivToday(), order: "", client: { name: "", addr: "", phone: "" }, lines: [], tva: 0, ship: 0, notes: IV_NOTES });
let IVD = (() => { try { return { ...ivBlank(), ...JSON.parse(localStorage.getItem(IVKEY) || "{}") }; } catch (e) { return ivBlank(); } })();
const ivSave = () => { try { localStorage.setItem(IVKEY, JSON.stringify(IVD)); } catch (e) {} };
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const ivLine = (l) => r2((Number(l.q) || 0) * (l.np != null ? Number(l.np) || 0 : (Number(l.p) || 0) * (1 - (Number(l.dc) || 0) / 100)));
function ivSums(d) {
  const sub = r2(d.lines.reduce((s, l) => s + ivLine(l), 0)), disc = Math.min(r2(d.disc), sub), tva = r2((sub - disc) * (Number(d.tva) || 0) / 100), ship = r2(d.ship);
  return { sub, disc, tva, ship, total: r2(sub - disc + tva + ship) };
}
const ivNum = (v) => Number(v || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const ivDate = (s) => (s || "").split("-").reverse().join("-"); // 2026-12-04 → 04-12-2026
async function ivLoad(force) {
  if (INV && !force) return INV;
  INV = await api("/api/admin/proforma?do=invoice");
  return INV;
}

/* ---------- Reading pasted text ---------- */
// A catalogue row: the price before discount, and the catalogue discount.
const ivCat = (id) => W.items.find((i) => i.id.toUpperCase() === String(id).toUpperCase());
function ivFromItem(it, q, dc, p) {
  return { id: it.id, n: it.n, q, p: p != null ? p : r2(it.p), dc: dc != null ? dc : (Number(it.dc) || 0) };
}
function ivFindName(line) {
  const words = (s) => s.toLowerCase().replace(/[^a-z0-9؀-ۿ]+/g, " ").split(" ").filter((w) => w.length >= 3);
  const have = new Set(words(line));
  let best = null, score = 0, tie = false;
  for (const it of W.items) {
    const w = [...new Set([...words(it.n), ...words(it.a || "")])];
    if (!w.length) continue;
    const sc = w.filter((x) => have.has(x)).length / Math.min(w.length, 4);
    if (sc > score) { best = it; score = sc; tie = false; } else if (sc === score) tie = true;
  }
  return score >= 0.75 && !tie ? best : null;
}
function ivParse(text) {
  const out = { lines: [], client: {}, missed: [] };
  const ids = new Map(W.items.map((i) => [i.id.toUpperCase(), i]));
  let discAll = null;
  for (let raw of String(text || "").split(/\r?\n/)) {
    let s = raw.replace(/^[\s•*·\-–>]+/, "").trim();
    if (!s) continue;
    let m;
    if ((m = s.match(/(?:order\s*(?:#|no\.?|number)?|طلب رقم)\s*#?\s*([A-Z0-9]{6})\b/i)) && !/[x×]\s*\d/.test(s)) { out.order = m[1].toUpperCase(); continue; }
    if ((m = s.match(/^(?:name|client|customer|bill\s*to|pharmacy|الاسم)\s*[:\-]\s*(.+)$/i))) { out.client.name = m[1].trim(); continue; }
    if ((m = s.match(/^(?:phone|tel|mobile|whatsapp|wa|الهاتف)\s*[:\-]\s*(.+)$/i))) { out.client.phone = m[1].trim(); continue; }
    if ((m = s.match(/^(?:address|area|العنوان)\s*[:\-]\s*(.+)$/i))) { out.client.addr = m[1].trim(); continue; }
    if ((m = s.match(/^(?:customer\s*id|client\s*id|id)\s*[:\-#]?\s*(\w+)$/i))) { out.cid = m[1]; continue; }
    // The product code: the longest token that is a catalogue reference.
    const toks = s.match(/[A-Za-z0-9][A-Za-z0-9.\/\-]*[A-Za-z0-9]|[A-Za-z0-9]/g) || [];
    let it = null, tok = "";
    for (const t of toks) { const c = ids.get(t.toUpperCase()); if (c && t.length > tok.length) { it = c; tok = t; } }
    const pct = s.match(/(\d+(?:[.,]\d+)?)\s*%/), price = s.match(/\$\s*(\d+(?:[.,]\d+)?)|(\d+(?:[.,]\d+)?)\s*\$|(?:@|price\s*:?)\s*(\d+(?:[.,]\d+)?)/i);
    const pv = price ? +String(price[1] || price[2] || price[3]).replace(",", ".") : null, dv = pct ? +pct[1].replace(",", ".") : null;
    if (!it) {
      if (/^(?:delivery|shipping|توصيل)/i.test(s) && pv != null) { out.ship = pv; continue; }
      if (/^(?:delivery|shipping|توصيل)/i.test(s) && (m = s.match(/(\d+(?:[.,]\d+)?)/))) { out.ship = +m[1].replace(",", "."); continue; }
      if (/\b(?:tva|vat)\b/i.test(s) && dv != null) { out.tva = dv; continue; }
      if (/discount|remise|خصم/i.test(s) && dv != null && !/[x×]\s*\d/.test(s)) { discAll = dv; continue; }
      if (/^(?:hello|hi|payment|estimated total|total|الدفع|مرحباً|المجموع)/i.test(s)) continue;
      it = ivFindName(s);
    }
    // Quantity: "x 3", "× 3", "3 pcs", "qty 3", or a lone small number.
    let rest = s.replace(tok, " ").replace(/\$\s*\d+(?:[.,]\d+)?|\d+(?:[.,]\d+)?\s*\$|\d+(?:[.,]\d+)?\s*%|(?:@|price\s*:?)\s*\d+(?:[.,]\d+)?/gi, " ");
    const free = rest.match(/\+\s*(\d+)\s*(?:free|gratuit|مجاناً|مجانا)/i); if (free) rest = rest.replace(free[0], " ");
    const qm = [...rest.matchAll(/(?:^|\s)[x×*]\s*(\d+)\b/gi)].pop() || rest.match(/\b(\d+)\s*(?:x|×|pcs?|pieces?|units?|box(?:es)?|boites?)\b/i) || rest.match(/\b(?:qty|quantity|qte)\s*:?\s*(\d+)/i) || (it ? rest.match(/(?:^|\s)(\d{1,4})(?=\s|$)/) : null);
    const q = qm ? +qm[1] : 1;
    if (it) {
      out.lines.push({ ...ivFromItem(it, q, dv, pv), set: dv != null });
      if (free) out.lines.push({ ...ivFromItem(it, +free[1], 100, pv), set: true });
    } else if (pv != null) {
      out.lines.push({ id: "", n: s.replace(/\$\s*\d+(?:[.,]\d+)?|\d+(?:[.,]\d+)?\s*\$|\d+(?:[.,]\d+)?\s*%|(?:^|\s)[x×]\s*\d+/gi, " ").replace(/\s+/g, " ").trim(), q, p: pv, dc: dv || 0, set: dv != null });
    } else if (/\d/.test(s) || s.length < 60) out.missed.push(raw.trim());
  }
  if (discAll != null) out.lines.forEach((l) => { if (!l.set) l.dc = discAll; });
  out.lines.forEach((l) => delete l.set);
  return out;
}
// Lines and client from an order in the Orders tab.
function ivFromOrder(o) {
  const lines = o.items.flatMap((i) => {
    const it = ivCat(i.id), p = i.rp && i.dc ? i.rp : (i.p || (it ? r2(it.p * (1 - (it.dc || 0) / 100)) : 0)), dc = i.rp && i.dc ? i.dc : 0;
    return [{ id: i.id, n: i.n, q: i.q, p: r2(p), dc }, ...(i.fq ? [{ id: i.id, n: i.n, q: i.fq, p: r2(p), dc: 100 }] : [])];
  });
  return { lines, client: { name: o.name || "", phone: o.phone || "", addr: o.addr || "" } };
}

/* ---------- The tab ---------- */
function renderInvoice() {
  const el = $("t-invoice"); if (!el) return;
  const D = IVD;
  el.innerHTML = `<div class="panel" style="max-width:none"><h2 style="font-size:18px">Invoice from text</h2>
<p class="mu sm" style="margin:0">Paste an order: a WhatsApp order from the catalogue, or one product per line, like <code>G03253 x3 25%</code> or <code>G03248 1 $11.60</code>. Codes are matched to the catalogue for the name and price. Lines like <code>discount 25%</code>, <code>delivery $3</code>, <code>TVA 11%</code>, <code>Name: …</code>, <code>Phone: …</code> fill the rest.</p>
<textarea id="ivtext" rows="6" style="width:100%;margin-top:8px" placeholder="Paste the order text here">${esc(D.text)}</textarea>
<div class="row" style="margin-top:6px"><button class="btn pri" id="ivread">Read text</button><button class="btn" id="ivclear">Start a new invoice</button><span class="mu sm" id="ivmsg"></span></div></div>
<div class="panel" style="max-width:none;margin-top:14px"><div class="g2">
<fieldset class="pfs"><legend>Bill to</legend>
<label class="f">Client account<input id="ivcl" list="ivcll" value="${esc(ivClLabel(D.cl))}" placeholder="Type a client's name, code or phone"><datalist id="ivcll">${(typeof AC !== "undefined" && AC ? AC.clients.filter((c) => c.on) : []).map((c) => `<option value="${esc(ivClLabel(c.id))}">`).join("")}</datalist></label>
<label class="f">Name / pharmacy<input data-c="name" value="${esc(D.client.name)}" maxlength="80"></label>
<label class="f">Area / address<input data-c="addr" value="${esc(D.client.addr)}" maxlength="200"></label>
<label class="f">Phone<input data-c="phone" value="${esc(D.client.phone)}" maxlength="30" dir="ltr" inputmode="tel"></label></fieldset>
<fieldset class="pfs"><legend>Invoice</legend><div class="g2">
<label class="f">Invoice #<input data-d="no" value="${esc(D.no || (INV ? INV.next : ""))}" inputmode="numeric" maxlength="12" placeholder="${INV ? INV.next : "next number"}"></label>
<label class="f">Customer ID<input data-d="cid" value="${esc(D.cid)}" maxlength="20"></label>
<label class="f">Date<input type="date" data-d="date" value="${esc(D.date)}"></label>
<label class="f">Due date<input type="date" data-d="due" value="${esc(D.due)}"></label></div>
<p class="mu sm" style="margin:4px 0 0">The number counts up by itself; change it only to skip numbers.</p></fieldset></div>
<fieldset class="pfs" style="margin-top:12px"><legend>Items</legend><div class="tw"><table class="ivrows"><thead><tr><th>Code</th><th>Description</th><th>Qty</th><th>Price $</th><th>Discount %</th><th style="text-align:end">Total</th><th></th></tr></thead><tbody id="ivl"></tbody></table></div>
<div class="row" style="margin-top:8px"><input id="ivadd" list="ivdl" placeholder="Add a product: type a code or name" style="flex:1 1 240px"><datalist id="ivdl">${W.items.map((i) => `<option value="${esc(i.id)} · ${esc(i.n)}">`).join("")}</datalist><button class="btn" id="ivblank">+ Custom line</button></div>
<p class="err" id="ivwarn" style="margin:6px 0 0"></p></fieldset>
<div class="g2" style="margin-top:12px"><fieldset class="pfs"><legend>Totals</legend><div class="g2">
<label class="f">TVA %<input type="number" min="0" max="50" step="0.01" data-d="tva" value="${D.tva || ""}" placeholder="0"></label>
<label class="f">Delivery $<input type="number" min="0" step="0.01" data-d="ship" value="${D.ship || ""}" placeholder="0"></label></div></fieldset>
<div class="pfsum" id="ivsum"></div></div>
<label class="f" style="margin-top:12px">Other comments (one per line)<textarea data-d="notes" rows="3" maxlength="800">${esc(D.notes)}</textarea></label>
<div class="row" style="margin-top:10px"><button class="btn" id="ivprev">Preview</button><span class="sp"></span><label class="row sm"><input type="checkbox" id="ivstock" ${D.nostock ? "" : "checked"}> Take these units out of stock</label><button class="btn pri" id="ivgo">Issue invoice (stamped PDF)</button></div></div>
<div id="ivlist" style="margin-top:14px"></div>`;
  ivRows(); ivListDraw();
  if (typeof AC !== "undefined" && !AC) acLoad().then(() => { if (TAB === "invoice") renderInvoice(); }).catch(() => {});
  $("ivcl").onchange = (e) => {
    const c = AC && AC.clients.find((x) => ivClLabel(x.id) === e.target.value);
    if (!e.target.value) { D.cl = ""; ivSave(); return; }
    if (!c) return;
    D.cl = c.id; D.cid = c.code;
    D.client = { name: c.co && c.co !== c.n ? `${c.co} (${c.n})` : c.n, addr: [c.addr, c.area].filter(Boolean).join(", "), phone: c.tel };
    ivSave(); renderInvoice();
  };
  if (!INV) ivLoad().then(() => { const n = el.querySelector('[data-d="no"]'); if (n && !IVD.no) { n.value = INV.next; n.placeholder = INV.next; } ivListDraw(); }).catch(() => {});
  el.oninput = (e) => {
    const t = e.target;
    if (t.id === "ivtext") { D.text = t.value; }
    else if (t.dataset.c) D.client[t.dataset.c] = t.value;
    else if (t.dataset.d) { D[t.dataset.d] = ["tva", "ship"].includes(t.dataset.d) ? Math.max(0, +t.value || 0) : t.value; if (t.dataset.d === "date" && D.due < D.date) { D.due = D.date; el.querySelector('[data-d="due"]').value = D.date; } ivSum(); }
    else if (t.dataset.l) { const l = D.lines[+t.closest("tr").dataset.k]; l[t.dataset.l] = t.dataset.l === "q" ? Math.max(0, Math.floor(+t.value) || 0) : ["p", "dc"].includes(t.dataset.l) ? Math.min(t.dataset.l === "dc" ? 100 : 1e7, Math.max(0, +t.value || 0)) : t.value; ivSum(); }
    ivSave();
  };
  el.onclick = (e) => { const rm = e.target.closest("[data-ivrm]"); if (rm) { D.lines.splice(+rm.closest("tr").dataset.k, 1); ivRows(); ivSave(); } };
  $("ivread").onclick = () => {
    const r = ivParse(D.text);
    const o = r.order && typeof ORD !== "undefined" && ORD ? ORD.find((x) => x.id === r.order) : null;
    if (!r.lines.length && o) Object.assign(r, { lines: ivFromOrder(o).lines });
    if (!r.lines.length) { $("ivmsg").textContent = "No products found in the text. Check the codes, or add rows below."; return; }
    D.lines = r.lines; D.order = r.order || "";
    const c = o ? ivFromOrder(o).client : {};
    ["name", "addr", "phone"].forEach((k) => { if (r.client[k] || c[k]) D.client[k] = r.client[k] || c[k]; });
    if (r.cid) D.cid = r.cid; if (r.tva != null) D.tva = r.tva; if (r.ship != null) D.ship = r.ship;
    ivSave(); renderInvoice();
    $("ivmsg").textContent = `${r.lines.length} ${r.lines.length === 1 ? "row" : "rows"} read.` + (r.missed.length ? ` Not understood: ${r.missed.slice(0, 3).join(" · ")}${r.missed.length > 3 ? " …" : ""}` : "");
  };
  $("ivclear").onclick = () => { if (!confirmTwice($("ivclear"), "Tap again to clear")) return; IVD = ivBlank(); ivSave(); renderInvoice(); };
  const add = () => {
    const v = $("ivadd").value, it = ivCat(v.split(" · ")[0].trim());
    if (!it) return;
    const have = D.lines.find((l) => l.id === it.id && l.dc < 100);
    if (have) have.q++; else D.lines.push(ivFromItem(it, 1));
    $("ivadd").value = ""; ivRows(); ivSave();
  };
  $("ivadd").addEventListener("change", add);
  $("ivadd").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); add(); } });
  $("ivblank").onclick = () => { D.lines.push({ id: "", n: "", q: 1, p: 0, dc: 0 }); ivRows(); $("ivl").lastElementChild.querySelector("[data-l=n]").focus(); };
  $("ivprev").onclick = () => { if (ivCheck()) ivShow({ ...ivDoc(), no: String(D.no || (INV && INV.next) || "") }, true); };
  $("ivgo").onclick = async () => {
    if (!ivCheck()) return;
    const b = $("ivgo"); b.disabled = true; b.textContent = "Issuing…";
    try {
      const r = await api("/api/admin/proforma?do=invoice", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ doc: ivDoc(), no: Number(D.no) || 0, stock: $("ivstock").checked }) });
      if ((r.moved || []).length && typeof skAfter === "function") skAfter(`Invoice ${r.doc.no} issued; ${r.moved.reduce((s, x) => s - x[1], 0)} units out of stock.`).catch(() => {});
      await ivLoad(true).catch(() => {});
      if (typeof AC !== "undefined" && AC) AC.invoices.unshift(r.doc);
      IVD = { ...ivBlank(), notes: D.notes }; ivSave(); renderInvoice();
      ivShow(r.doc);
    } catch (e) { if (e.status !== 401) toast("Could not issue the invoice. Try again."); b.disabled = false; b.textContent = "Issue invoice (stamped PDF)"; }
  };
}
// The client account an invoice goes on: the one picked, or the one with the same phone number.
const ivClLabel = (id) => { const c = id && typeof AC !== "undefined" && AC && AC.clients.find((x) => x.id === id); return c ? `${c.code} · ${c.n}${c.tel ? " · " + c.tel : ""}` : ""; };
const ivClOf = () => IVD.cl || (typeof acByPhone === "function" && (acByPhone(IVD.client.phone) || {}).id) || "";
const ivDoc = () => ({ date: IVD.date, due: IVD.due, cid: IVD.cid || ((typeof AC !== "undefined" && AC && (AC.clients.find((c) => c.id === ivClOf()) || {}).code) || ""), cl: ivClOf(), order: IVD.order, client: IVD.client, lines: IVD.lines.filter((l) => l.q > 0 && (l.n || l.id)).map((l) => ({ ...l, n: l.n || l.id })), tva: IVD.tva, ship: IVD.ship, notes: IVD.notes });
function ivCheck() {
  if (!IVD.lines.some((l) => l.q > 0 && (l.n || l.id))) { $("ivwarn").textContent = "Add at least one item."; return false; }
  return true;
}
function ivRows() {
  const D = IVD;
  $("ivl").innerHTML = D.lines.map((l, k) => `<tr data-k="${k}"${l.p > 0 ? "" : ' class="ivmiss"'}><td><input data-l="id" value="${esc(l.id)}" maxlength="24" style="width:96px" aria-label="Code"></td><td><input data-l="n" value="${esc(l.n)}" maxlength="160" style="width:100%;min-width:200px" aria-label="Description"></td><td><input class="n" type="number" min="1" step="1" data-l="q" value="${l.q}" style="width:64px" aria-label="Quantity"></td><td><input class="n" type="number" min="0" step="0.01" data-l="p" value="${l.p || ""}" placeholder="0.00" style="width:84px" aria-label="Price"></td><td><input class="n" type="number" min="0" max="100" step="0.01" data-l="dc" value="${l.dc || ""}" placeholder="0" style="width:64px" aria-label="Discount %"></td><td style="text-align:end;white-space:nowrap" data-amt></td><td><button class="btn" data-ivrm aria-label="Remove row">✕</button></td></tr>`).join("")
    || `<tr><td colspan="7" class="mu">No items yet. Paste the order above and press Read text, or add a product below.</td></tr>`;
  ivSum();
}
function ivSum() {
  const D = IVD, s = ivSums(D), miss = D.lines.filter((l) => !(l.p > 0) && l.dc < 100).length;
  $("ivsum").innerHTML = `<div><span>Subtotal</span><b>$${ivNum(s.sub)}</b></div>${s.tva ? `<div><span>TVA ${D.tva}%</span><b>$${ivNum(s.tva)}</b></div>` : ""}${s.ship ? `<div><span>Delivery</span><b>$${ivNum(s.ship)}</b></div>` : ""}<div class="tot"><span>TOTAL</span><b>$${ivNum(s.total)}</b></div>`;
  $("ivwarn").textContent = miss ? `${miss} ${miss === 1 ? "row has" : "rows have"} no price yet.` : "";
  $("ivl").querySelectorAll("tr[data-k]").forEach((r) => { const l = D.lines[+r.dataset.k]; r.querySelector("[data-amt]").textContent = "$" + ivNum(ivLine(l)); r.classList.toggle("ivmiss", !(l.p > 0) && l.dc < 100); });
}
function ivListDraw() {
  const el = $("ivlist"); if (!el) return;
  if (!INV) { el.innerHTML = ""; return; }
  el.innerHTML = `<div class="panel" style="max-width:none"><h2 style="font-size:18px">Recent invoices</h2>${INV.docs.length ? `<div class="tw"><table><thead><tr><th>Invoice #</th><th>Date</th><th>Bill to</th><th style="text-align:end">Total</th><th></th></tr></thead><tbody>${INV.docs.map((d, k) => `<tr><td class="ref">${esc(d.no)}</td><td>${ivDate(d.date)}</td><td>${esc(d.client.name || "–")}</td><td style="text-align:end">$${ivNum(ivSums(d).total)}</td><td><button class="btn" data-ivk="${k}">Open PDF</button></td></tr>`).join("")}</tbody></table></div>` : `<p class="mu" style="margin:0">No invoices yet.</p>`}</div>`;
}
document.addEventListener("click", (e) => {
  const k = e.target.closest("[data-ivk]"); if (k) { ivShow(INV.docs[+k.dataset.ivk]); return; }
  const o = typeof ORD !== "undefined" && ORD && e.target.closest("[data-inv]"); if (o) {
    const ord = ORD.find((x) => x.id === o.dataset.inv); if (!ord) return;
    const f = ivFromOrder(ord);
    IVD = { ...ivBlank(), notes: IVD.notes, order: ord.id, text: `Order #${ord.id}`, lines: f.lines, client: { ...ivBlank().client, ...f.client } }; ivSave();
    document.querySelector('nav.tabs button[data-t="invoice"]').click();
  }
});

/* ---------- The A4 page ---------- */
function ivPages(d) {
  const host = document.createElement("div"); host.className = "pfhost"; document.body.appendChild(host);
  const s = ivSums(d), pages = [];
  const cols = `<colgroup><col style="width:100px"><col style="width:352px"><col style="width:66px"><col style="width:64px"><col style="width:54px"><col style="width:98px"></colgroup>`;
  const thead = `<thead><tr><th>Code</th><th>DESCRIPTION</th><th>Quantity</th><th>price</th><th>discount</th><th>Total</th></tr></thead>`;
  const head = `<div class="ivtop"><div><img class="ivlogo" src="/invoice-logo.jpg" alt=""><p class="ivfrom"><b>Beirut - Lebanon</b><br><b>WA : +961 76 878 113</b><br><b>Email :</b> sales@oxinab.me</p></div>
<div class="ivr"><h1>INVOICE</h1><table class="ivmeta"><tr><td>Date</td><td class="bx">${ivDate(d.date)}</td></tr><tr><td>Invoice #</td><td class="bx">${esc(d.no)}</td></tr><tr><td>Customer ID</td><td class="bx">${esc(d.cid) || "&nbsp;"}</td></tr><tr><td>Due date</td><td class="bx">${ivDate(d.due)}</td></tr></table></div></div>
<div class="ivbill"><div class="ivbar">BILL TO</div><p>${[d.client.name, d.client.addr, d.client.phone].filter(Boolean).map(esc).join("<br>") || "&nbsp;"}</p></div>`;
  const page = (first) => {
    const p = document.createElement("section"); p.className = "ivp";
    p.innerHTML = `<div class="ivin">${first ? head : `<div class="ivcont"><img src="/invoice-logo.jpg" alt=""><b>INVOICE # ${esc(d.no)} <span style="color:#111;font-weight:400;font-size:13px">continued</span></b></div>`}<table class="ivt">${cols}${thead}<tbody></tbody></table><div class="ivend"></div></div><span class="ivpg"></span>`;
    host.appendChild(p); pages.push(p); return p;
  };
  const full = (p) => p.querySelector(".ivin").scrollHeight > p.querySelector(".ivin").clientHeight;
  const money = (v) => `<div class="mo"><span>$</span><span>${v == null ? "-" : ivNum(v)}</span></div>`;
  const rows = d.lines.map((l) => `<td>${esc(l.id)}</td><td>${esc(l.n)}</td><td class="c">${l.q}</td><td class="c">${l.p ? "$" + ivNum(l.p) : ""}</td><td class="c">${l.dc ? (+l.dc).toString() + "%" : ""}</td><td>${money(ivLine(l))}</td>`);
  while (rows.length < 4) rows.push(`<td>&nbsp;</td><td></td><td></td><td></td><td></td><td>${money(null)}</td>`);
  let p = page(true);
  rows.forEach((html) => {
    const tr = document.createElement("tr"); tr.innerHTML = html;
    p.querySelector(".ivt tbody").appendChild(tr);
    if (full(p) && p.querySelector(".ivt tbody").children.length > 1) { tr.remove(); p = page(false); p.querySelector(".ivt tbody").appendChild(tr); }
  });
  const notes = String(d.notes || "").split("\n").map((x) => x.trim()).filter(Boolean);
  const end = `<div class="ivsub"><div class="lab">Subtotal</div><div class="box">${money(s.sub)}</div></div>
<div class="ivmid"><div class="ivc"><div class="ivbar">OTHER COMMENTS</div><ul>${notes.map((x) => `<li>${esc(x)}</li>`).join("") || "<li>&nbsp;</li>"}</ul></div>
<div class="ivtot">${s.disc ? `<div><div class="lab">Discount</div><div class="box"><div class="mo"><span>-$</span><span>${ivNum(s.disc)}</span></div></div></div><div class="gap"></div>` : ""}<div><div class="lab">TVA${d.tva ? " " + d.tva + "%" : ""}</div><div class="box">${s.tva ? money(s.tva) : ""}</div></div><div class="gap"></div>
<div><div class="lab">Delivery</div><div class="box">${money(s.ship || null)}</div></div><div class="tt"><div class="lab">TOTAL</div><div class="box">${money(s.total)}</div></div></div></div>
<div class="ivbank"><div><h3>BLOM BANK s.a.l.</h3><p><b>Client Name:</b> Oxinab est.</p><p><b>Account Details:</b></p><p><b>LBP Account</b></p><p>Account Number: 01-353-2482143-1</p><p><b>IBAN: LB76 0014 0000 4701 3532 4821 4311</b></p><p><b>USD Account</b></p><p>Account Number: 02-353-2482143-0</p><p><b>IBAN: LB14 0014 0000 4702 3532 4821 4310</b></p><p><b>Bank BIC / SWIFT Code:</b> BLOMLBBX</p></div>
<img class="ivstamp" src="/invoice-stamp.png" alt=""></div>
<div class="ivthanks"><i>Thank You For Your Business!</i><span>www.oxinab.me</span></div>`;
  p.querySelector(".ivend").innerHTML = end;
  if (full(p)) { p.querySelector(".ivend").innerHTML = ""; p = page(false); p.querySelector(".ivt").remove(); p.querySelector(".ivend").innerHTML = end; }
  if (pages.length > 1) pages.forEach((x, i) => (x.querySelector(".ivpg").textContent = `Page ${i + 1} of ${pages.length}`));
  return { host, pages };
}
async function ivPdf(d) {
  await pfLibs();
  const { host, pages } = ivPages(d);
  try {
    await document.fonts.ready;
    await Promise.all([...host.querySelectorAll("img")].map((i) => i.complete ? 0 : new Promise((r) => { i.onload = i.onerror = r; })));
    const pdf = new window.jspdf.jsPDF({ unit: "mm", format: "a4", compress: true });
    const shots = [];
    for (let i = 0; i < pages.length; i++) {
      const cv = await window.html2canvas(pages[i], { scale: 2.5, backgroundColor: "#ffffff", logging: false });
      const url = cv.toDataURL("image/jpeg", 0.93); shots.push(url);
      if (i) pdf.addPage();
      pdf.addImage(url, "JPEG", 0, 0, 210, 297, undefined, "FAST");
    }
    pdf.setProperties({ title: `Invoice ${d.no}`, subject: `Invoice for ${d.client.name || "client"}`, author: "Oxinab", creator: "Oxinab Command Center" });
    return { blob: pdf.output("blob"), shots };
  } finally { host.remove(); }
}

/* ---------- Preview, download, print and share ---------- */
async function ivShow(d, draft) {
  const m = document.createElement("div"); m.className = "mod"; m.id = "mod";
  m.innerHTML = `<div class="box pfbox" role="dialog" aria-label="Invoice ${esc(d.no)}"><div class="row"><h2 style="font-size:19px">${draft ? "Preview, not issued yet" : "Invoice " + esc(d.no)}</h2><span class="sp"></span><button class="btn" data-x>Close</button></div><div id="pfprev" class="pfprev"><p class="mu">Making the PDF…</p></div><div class="row" id="pfact"></div><p class="mu sm" id="pfhint" style="margin:0"></p></div>`;
  document.body.appendChild(m);
  m.querySelector("[data-x]").onclick = () => m.remove();
  let out;
  try { out = await ivPdf(d); } catch (e) { $("pfprev").innerHTML = '<p class="err">Could not make the PDF. Check your connection and try again.</p>'; return; }
  $("pfprev").innerHTML = out.shots.map((u, i) => `<img src="${u}" alt="Page ${i + 1}">`).join("");
  if (draft) { $("pfhint").textContent = "This is how the invoice will look. Close it and press Issue invoice to give it its number and download it."; return; }
  const name = `Oxinab-invoice-${d.no}.pdf`, file = new File([out.blob], name, { type: "application/pdf" }), url = URL.createObjectURL(out.blob);
  const tel = (d.client.phone || "").replace(/[^\d+]/g, "").replace(/^\+/, "").replace(/^00/, "").replace(/^0/, "961");
  const msg = `Hello${d.client.name ? " " + d.client.name : ""}, please find attached Oxinab invoice ${d.no}. Total: $${ivNum(ivSums(d).total)}. Thank you for your business!`;
  const canShare = navigator.canShare && navigator.canShare({ files: [file] });
  $("pfact").innerHTML = `<a class="btn pri" href="${url}" download="${esc(name)}">⬇ Download PDF</a><a class="btn" href="${url}" target="_blank" rel="noopener">🖨 Open to print</a>${canShare ? `<button class="btn pri" id="ivshare">Share PDF (WhatsApp…)</button>` : ""}${tel ? `<a class="btn" target="_blank" rel="noopener" href="https://wa.me/${esc(tel)}?text=${encodeURIComponent(msg)}">Open WhatsApp chat with client</a>` : ""}`;
  $("pfhint").textContent = canShare ? "Share sends the PDF straight to WhatsApp or another app on this device." : "On a computer: download the PDF, then open the WhatsApp chat and attach it.";
  if (canShare) $("ivshare").onclick = async () => { try { await navigator.share({ files: [file], title: `Invoice ${d.no}`, text: msg }); } catch (e) {} };
}
