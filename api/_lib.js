// Shared helpers for the Oxinab API. Files starting with "_" are not deployed as routes.
import { createHmac, createHash, timingSafeEqual, randomBytes } from "node:crypto";
import { put, list, del, head } from "@vercel/blob";
import SEED from "./_seed.js";
import PATCH from "./_catpatch.js";

/* ---------- Home page slides (brands and offers) ----------
   Shown until an admin publishes their own. Each slide: im image, t/ta title EN/AR, s/sa line EN/AR, l/la small label EN/AR,
   go where a tap leads ("" nothing, "c3" a category, "q:word" a search), bg colour, on shown or hidden. */
export const DEFAULT_BANNERS = [
  { im: "/img/p31.jpg", l: "Brand", la: "علامة تجارية", t: "Burnshield burn care", ta: "Burnshield لعلاج الحروق", s: "Hydrogel gels, sprays and dressings that cool and cover burns fast.", sa: "جل وبخاخات وضمادات هيدروجيل تبرّد الحروق وتغطيها بسرعة.", go: "q:Burnshield", bg: "#c62828", on: 1 },
  { im: "/img/p82.jpg", l: "Brand", la: "علامة تجارية", t: "Biosynex home health", ta: "Biosynex للصحة المنزلية", s: "Blood pressure monitors, thermometers, oximeters and self-tests.", sa: "أجهزة ضغط، موازين حرارة، أجهزة أكسجة واختبارات ذاتية.", go: "q:Biosynex", bg: "#0d47a1", on: 1 },
  { im: "/img/p48.jpg", l: "New", la: "جديد", t: "BoonFeet custom insoles", ta: "نعال BoonFeet الطبية", s: "Five sizes, moulded to your foot for all-day comfort.", sa: "خمسة مقاسات، تتشكّل حسب قدمك لراحة طوال اليوم.", go: "q:BoonFeet", bg: "#00897b", on: 1 },
];
if (!Array.isArray(SEED.banners)) SEED.banners = DEFAULT_BANNERS;

export const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });

export const blobReady = () => !!process.env.BLOB_READ_WRITE_TOKEN;

/* ---------- Admin sign-in ----------
   The password lives only in the ADMIN_PASSWORD environment variable, set by the owner in Vercel.
   The session cookie is signed with a key derived from that password, so changing the password signs everyone out. */
const COOKIE = "oxa";
const SESSION_HOURS = 12;
const secret = () => createHash("sha256").update("oxinab-session:" + (process.env.ADMIN_PASSWORD || "")).digest();
const sign = (v) => createHmac("sha256", secret()).update(v).digest("base64url");

export function passwordConfigured() {
  return (process.env.ADMIN_PASSWORD || "").length >= 10;
}
export function checkPassword(given) {
  if (!passwordConfigured() || typeof given !== "string") return false;
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(process.env.ADMIN_PASSWORD).digest();
  return timingSafeEqual(a, b);
}
export function sessionCookie() {
  const exp = String(Date.now() + SESSION_HOURS * 3600e3);
  const nonce = randomBytes(9).toString("base64url");
  const v = exp + "." + nonce;
  return `${COOKIE}=${v}.${sign(v)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_HOURS * 3600}`;
}
export const clearCookie = () => `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
export function isAdmin(req) {
  if (!passwordConfigured()) return false;
  const m = (req.headers.get("cookie") || "").match(/(?:^|;\s*)oxa=([^;]+)/);
  if (!m) return false;
  const [exp, nonce, sig] = m[1].split(".");
  if (!exp || !nonce || !sig) return false;
  const want = sign(exp + "." + nonce);
  if (want.length !== sig.length || !timingSafeEqual(Buffer.from(want), Buffer.from(sig))) return false;
  return Number(exp) > Date.now();
}
/* ---------- Driver sign-in ----------
   Drivers sign in with their phone number and a PIN the admin gives them. The cookie names the driver and a fingerprint
   of their PIN, so a new PIN (or removing the driver) signs that driver out. */
const DCOOKIE = "oxdv", DRIVER_DAYS = 30;
export function driverCookie(id, pv) {
  const exp = String(Date.now() + DRIVER_DAYS * 864e5), v = `${id}.${pv}.${exp}`;
  return `${DCOOKIE}=${v}.${sign("drv:" + v)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${DRIVER_DAYS * 86400}`;
}
export const clearDriverCookie = () => `${DCOOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
export function driverFromReq(req) {
  if (!passwordConfigured()) return null;
  const m = (req.headers.get("cookie") || "").match(/(?:^|;\s*)oxdv=([^;]+)/);
  if (!m) return null;
  const [id, pv, exp, sig] = m[1].split(".");
  if (!id || !pv || !exp || !sig) return null;
  const want = sign(`drv:${id}.${pv}.${exp}`);
  if (want.length !== sig.length || !timingSafeEqual(Buffer.from(want), Buffer.from(sig))) return null;
  return Number(exp) > Date.now() ? { id, pv } : null;
}

/* ---------- Sales rep sign-in ----------
   Same idea as drivers: phone number and PIN set in the command center; a new PIN or switching the rep off signs them out. */
const RCOOKIE = "oxsr", REP_DAYS = 30;
export function repCookie(id, pv) {
  const exp = String(Date.now() + REP_DAYS * 864e5), v = `${id}.${pv}.${exp}`;
  return `${RCOOKIE}=${v}.${sign("rep:" + v)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${REP_DAYS * 86400}`;
}
export const clearRepCookie = () => `${RCOOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
export function repFromReq(req) {
  if (!passwordConfigured()) return null;
  const m = (req.headers.get("cookie") || "").match(/(?:^|;\s*)oxsr=([^;]+)/);
  if (!m) return null;
  const [id, pv, exp, sig] = m[1].split(".");
  if (!id || !pv || !exp || !sig) return null;
  const want = sign(`rep:${id}.${pv}.${exp}`);
  if (want.length !== sig.length || !timingSafeEqual(Buffer.from(want), Buffer.from(sig))) return null;
  return Number(exp) > Date.now() ? { id, pv } : null;
}

/* ---------- Accountant sign-in (command center) ----------
   The owner makes accountant accounts in the command center (Settings tab): phone number and PIN, like drivers.
   An accountant uses the command center like the owner, except order statuses, accounts, notifications and the sales team.
   The cookie names the account and a fingerprint of its PIN; _staff.js checks it against the saved accounts. */
const ACOOKIE = "oxac", ACCT_HOURS = 12;
export function acctCookie(id, pv) {
  const exp = String(Date.now() + ACCT_HOURS * 3600e3), v = `${id}.${pv}.${exp}`;
  return `${ACOOKIE}=${v}.${sign("acct:" + v)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${ACCT_HOURS * 3600}`;
}
export const clearAcctCookie = () => `${ACOOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
export function acctFromReq(req) {
  if (!passwordConfigured()) return null;
  const m = (req.headers.get("cookie") || "").match(/(?:^|;\s*)oxac=([^;]+)/);
  if (!m) return null;
  const [id, pv, exp, sig] = m[1].split(".");
  if (!id || !pv || !exp || !sig) return null;
  const want = sign(`acct:${id}.${pv}.${exp}`);
  if (want.length !== sig.length || !timingSafeEqual(Buffer.from(want), Buffer.from(sig))) return null;
  return Number(exp) > Date.now() ? { id, pv } : null;
}

/* Admin writes must come from this site (blocks cross-site form posts). */
export function sameOrigin(req) {
  const o = req.headers.get("origin");
  if (!o) return true;
  try { return new URL(o).host === new URL(req.url).host; } catch { return false; }
}
// Owner only. An accountant gets "not_allowed" (403), so the command center does not sign them out.
export function guard(req) {
  if (!isAdmin(req)) return acctFromReq(req) ? json({ error: "not_allowed" }, 403) : json({ error: "signed_out" }, 401);
  if (req.method !== "GET" && !sameOrigin(req)) return json({ error: "bad_origin" }, 403);
  if (!blobReady()) return json({ error: "storage_not_connected" }, 503);
  return null;
}

/* ---------- Catalogue storage ----------
   Each save is a new file catalog/<time>-<random>.json; the newest one is live. Old versions are kept as history (last 20). */
export async function listAll(prefix) {
  const out = [];
  let cursor;
  do {
    const r = await list({ prefix, cursor, limit: 1000 });
    out.push(...r.blobs);
    cursor = r.hasMore ? r.cursor : undefined;
  } while (cursor);
  return out;
}
const seedData = () => applyPatch(structuredClone(SEED));
export async function loadCatalog() {
  if (!blobReady()) return { data: seedData(), version: "seed" };
  const all = await listAll("catalog/");
  if (!all.length) return { data: seedData(), version: "seed" };
  all.sort((a, b) => b.pathname.localeCompare(a.pathname));
  const r = await fetch(all[0].url, { cache: "no-store" });
  if (!r.ok) throw new Error("catalog_fetch_" + r.status);
  return fixup(await r.json(), all[0].pathname);
}
function fixup(data, version) {
  // A newer product list shipped in the code replaces the saved one once; the shop's settings are kept.
  if (!Array.isArray(data.banners)) data.banners = DEFAULT_BANNERS;
  if ((data.seedv || 1) < (SEED.seedv || 1)) data = { ...structuredClone(SEED), set: { ...SEED.set, ...data.set }, banners: data.banners, deals: data.deals || [] };
  return { data: applyPatch(data), version };
}
/* Supplier catalogue prices, offers and photos (_catpatch.js), filled in where the catalogue has nothing yet.
   It runs on every load until a publish carries pv; a publish from a copy opened before the patch has no pv,
   so the patch fills the gaps again on the next load instead of being lost. Existing values are never replaced. */
export function applyPatch(data) {
  if (!data || !Array.isArray(data.items)) return data;
  if ((data.pv || 0) < PATCH.v) {
    // New categories go at the end; a category that already exists gets the subcategories it is missing.
    if (Array.isArray(data.cats)) for (const c of PATCH.cats || []) {
      const have = data.cats.find((x) => x.n.toLowerCase() === c.n.toLowerCase());
      if (!have) { if (data.cats.length < 60) data.cats.push(structuredClone(c)); continue; }
      for (const y of c.sub || []) {
        if (!Array.isArray(have.sub)) have.sub = [];
        if (!have.sub.some((z) => z.n.toLowerCase() === y.n.toLowerCase()) && have.sub.length < 30) have.sub.push({ ...y });
      }
    }
    const rm = PATCH.remove;
    if (rm && (data.pv || 0) < rm.v) {
      const gone = new Set(rm.ids);
      data.items = data.items.filter((i) => !gone.has(i.id));
      if (Array.isArray(data.deals)) data.deals = data.deals
        .map((d) => ({ ...d, items: (d.items || []).filter((x) => !gone.has(x.id)) }))
        .filter((d) => d.items.length);
    }
    const byId = new Map(data.items.map((i) => [i.id, i]));
    for (const x of PATCH.items) {
      let it = byId.get(x.id);
      if (!it) {
        if (!x.add || !Array.isArray(data.cats)) continue;
        const k = data.cats.findIndex((c) => c.n.toLowerCase() === x.add.cat.toLowerCase());
        // A new product starts with the placeholder stock, so it can be ordered until the real stock is uploaded.
        const c = data.cats[k], sc = x.add.sub && c && Array.isArray(c.sub) ? c.sub.findIndex((y) => y.n.toLowerCase() === x.add.sub.toLowerCase()) : -1;
        it = { id: x.id, k: k < 0 ? 0 : k, ...(sc >= 0 ? { sc } : {}), n: x.add.n, a: x.add.a || "", d: x.add.d || "", ad: x.add.ad || "", p: 0, s: PATCH.fillStock ? PATCH.fillStock.s : null, off: 0, im: "" };
        data.items.push(it); byId.set(x.id, it);
      }
      if (x.im && (!it.im || (x.imOld && it.im === x.imOld))) it.im = x.im;
      if (!(it.p > 0) && x.p > 0) {
        it.p = x.p;
        if (!it.dc && !it.ob) { if (x.dc) it.dc = x.dc; if (x.ob && x.of) { it.ob = x.ob; it.of = x.of; } }
      }
    }
    // discount sets the client discount on every product of a category once (when pv goes past discount.v).
    const dq = PATCH.discount;
    if (dq && (data.pv || 0) < dq.v && Array.isArray(data.cats)) {
      const k = data.cats.findIndex((c) => c.n.toLowerCase() === dq.cat.toLowerCase());
      if (k >= 0) for (const i of data.items) if (i.k === k) { if (dq.dc > 0) i.dc = dq.dc; else delete i.dc; }
    }
    const fs = PATCH.fillStock;
    if (fs && (data.pv || 0) < fs.v) for (const i of data.items) if (!(i.s > 0)) i.s = fs.s;
    data.pv = PATCH.v;
  }
  // The client always chooses the discount or the free goods, never both.
  for (const i of data.items) { if (i.dc > 0 && i.ob > 0 && i.of > 0) i.xo = 1; else delete i.xo; }
  return data;
}
/* The shop and new orders read the live catalogue from one fixed file, catalog-live.json, through the storage's cache.
   Listing files is a counted operation on the free plan (2,000 a month), so it is kept for the command center only.
   A published change reaches phones within about a minute. */
const LIVE = "catalog-live.json";
let liveUrl = null;
const putLive = (data) => put(LIVE, JSON.stringify(data), { access: "public", addRandomSuffix: false, allowOverwrite: true, contentType: "application/json", cacheControlMaxAge: 60 });
export async function loadCatalogFast() {
  if (!blobReady()) return { data: seedData(), version: "seed" };
  try {
    if (!liveUrl) liveUrl = (await head(LIVE)).url;
    const r = await fetch(liveUrl + "?v=" + Math.floor(Date.now() / 60000));
    if (r.ok) return fixup(await r.json(), "live");
  } catch {}
  const c = await loadCatalog();
  if (c.version !== "seed") { try { liveUrl = (await putLive(c.data)).url; } catch {} }
  return c;
}
export async function saveCatalog(data) {
  const name = "catalog/" + String(Date.now()).padStart(15, "0") + ".json";
  const b = await put(name, JSON.stringify(data), { access: "public", addRandomSuffix: true, contentType: "application/json", cacheControlMaxAge: 31536000 });
  try { liveUrl = (await putLive(data)).url; } catch (e) { console.error("catalog.live_write_failed", String(e)); }
  const all = await listAll("catalog/");
  all.sort((a, b) => b.pathname.localeCompare(a.pathname));
  const old = all.slice(20).map((x) => x.url);
  if (old.length) await del(old);
  return b.pathname;
}

/* ---------- Validation of a catalogue sent by the admin ---------- */
const str = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const okImg = (s) => s === "" || /^\/img\/[\w.-]+$/.test(s) || /^https:\/\/[a-z0-9-]+\.public\.blob\.vercel-storage\.com\/[\w./-]+$/i.test(s);
// Client price: the public (original) price less the client's discount. Free goods: "buy ob, get of free".
export const netPrice = (i) => { const p = Number(i && i.p) || 0, dc = Number(i && i.dc) || 0; return Math.round(p * (1 - dc / 100) * 100) / 100; };
export const freeQty = (i, q) => (i && i.ob > 0 && i.of > 0 ? Math.floor(q / i.ob) * i.of : 0);
/* Offers switch (Settings tab). While it is off, customers see and pay only the public price: the client discount,
   the free goods and the flash deals and bundles are kept in the command center but left out of the shop, its orders
   and the pro-forma comparison. Off unless the owner turns it on. */
export const offersOn = (data) => !!(data && data.set && data.set.offers);
export function publicPrices(data) {
  if (!data || offersOn(data)) return data;
  return { ...data, items: (data.items || []).map(({ dc, ob, of, xo, ...i }) => i), deals: [] };
}

export function cleanCatalog(input) {
  if (!input || typeof input !== "object" || !Array.isArray(input.cats) || !Array.isArray(input.items)) throw new Error("shape");
  if (input.cats.length > 60 || input.items.length > 3000) throw new Error("too_many");
  const cats = input.cats.map((c) => ({
    n: str(c.n, 60) || "Category",
    a: str(c.a, 60),
    c: /^#[0-9a-f]{6}$/i.test(c.c) ? c.c : "#008dd5",
    e: str(c.e, 8) || "📦",
    // Subcategories: a product's sc is its place in this list.
    ...(Array.isArray(c.sub) && c.sub.length ? { sub: c.sub.slice(0, 30).map((x) => ({ n: str(x && x.n, 60) || "Subcategory", a: str(x && x.a, 60) })) } : {}),
  }));
  const seen = new Set();
  const items = input.items.map((i) => {
    const id = str(i.id, 24).replace(/\s+/g, "-").replace(/[^A-Za-z0-9_./-]/g, "");
    if (!id || seen.has(id)) throw new Error("bad_ref:" + id);
    seen.add(id);
    const k = Number.isInteger(i.k) && i.k >= 0 && i.k < cats.length ? i.k : 0;
    const sc = Number.isInteger(i.sc) && i.sc >= 0 && i.sc < (cats[k].sub || []).length ? i.sc : -1;
    const p = Number(i.p);
    const s = i.s === null || i.s === "" || i.s === undefined ? null : Math.max(0, Math.floor(Number(i.s)) || 0);
    const im = str(i.im, 300);
    if (!okImg(im)) throw new Error("bad_image:" + id);
    const dc = Number(i.dc), ob = Math.floor(Number(i.ob)), of = Math.floor(Number(i.of));
    const offer = ob > 0 && ob <= 999 && of > 0 && of <= 999;
    return {
      id, k, ...(sc >= 0 ? { sc } : {}),
      n: str(i.n, 140) || id, a: str(i.a, 140),
      d: str(i.d, 400), ad: str(i.ad, 400),
      p: isFinite(p) && p >= 0 ? Math.round(p * 100) / 100 : 0,
      s, off: i.off ? 1 : 0, im,
      ...(isFinite(dc) && dc > 0 && dc < 100 ? { dc: Math.round(dc * 100) / 100 } : {}),
      ...(offer ? { ob, of } : {}),
      ...(offer && dc > 0 && dc < 100 ? { xo: 1 } : {}), // discount OR free goods: the client always chooses one
    };
  });
  const banners = (Array.isArray(input.banners) ? input.banners : DEFAULT_BANNERS).slice(0, 12).map((b, n) => {
    const im = str(b.im, 300);
    if (!okImg(im)) throw new Error("bad_slide_image:" + (n + 1));
    let go = str(b.go, 62);
    const m = /^c(\d{1,2})$/.exec(go);
    if (m ? +m[1] >= cats.length : !/^q:.+/.test(go)) go = "";
    return {
      im, go,
      t: str(b.t, 80), ta: str(b.ta, 80), s: str(b.s, 160), sa: str(b.sa, 160), l: str(b.l, 24), la: str(b.la, 24),
      bg: /^#[0-9a-f]{6}$/i.test(b.bg) ? b.bg : "#001765",
      on: b.on ? 1 : 0,
    };
  });
  // Flash deals (one or more products at a deal price until a set time) and bundles of the week.
  const byRef = new Set(items.map((i) => i.id)), iso = (v) => { const d = v ? new Date(v) : null; return d && !isNaN(d) ? d.toISOString() : ""; };
  const deals = (Array.isArray(input.deals) ? input.deals : []).slice(0, 30).map((d, n) => {
    const parts = (Array.isArray(d.items) ? d.items : []).slice(0, 10)
      .map((x) => ({ id: str(x && x.id, 24), q: Math.max(1, Math.min(99, Math.floor(Number(x && x.q)) || 1)) }))
      .filter((x) => byRef.has(x.id));
    if (!parts.length) throw new Error("deal_without_products:" + (n + 1));
    const pr = Number(d.pr);
    if (!(isFinite(pr) && pr > 0)) throw new Error("deal_without_price:" + (n + 1));
    const end = iso(d.end), st0 = iso(d.st);
    if (d.k === "f" && !end) throw new Error("flash_deal_without_end:" + (n + 1));
    return {
      id: /^[a-z0-9]{6,10}$/.test(d.id) ? d.id : Math.random().toString(36).slice(2, 10).padEnd(6, "0"),
      k: d.k === "f" ? "f" : "b",
      t: str(d.t, 80) || (d.k === "f" ? "Flash deal" : "Bundle of the week"), ta: str(d.ta, 80),
      s: str(d.s, 160), sa: str(d.sa, 160),
      items: parts, pr: Math.round(pr * 100) / 100, st: st0, end, on: d.on ? 1 : 0,
    };
  });
  const st = input.set || {};
  const wa = String(st.wa || "").replace(/\D/g, "").replace(/^00/, "");
  return {
    v: 1,
    seedv: Math.max(Number(input.seedv) || 1, SEED.seedv || 1),
    ...(Number(input.pv) > 0 ? { pv: Math.min(Math.floor(Number(input.pv)), PATCH.v) } : {}),
    set: {
      price: st.price ? 1 : 0,
      offers: st.offers ? 1 : 0,
      low: Math.max(0, Math.min(999, Math.floor(Number(st.low)) || 0)),
      wa: wa.length >= 8 && wa.length <= 15 ? wa : "96176878113",
      upd: new Date().toISOString(),
    },
    cats, items, banners, deals,
  };
}

/* A deal can be ordered while it is switched on and between its start and end. A few minutes of grace after the
   end let a customer who was already at the basket still send it. */
export const dealLive = (d, now = Date.now(), grace = 0) =>
  !!d && !!d.on && (!d.st || Date.parse(d.st) <= now) && (!d.end || Date.parse(d.end) + grace > now);
