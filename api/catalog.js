import { json, loadCatalogFast as loadCatalog, applyPatch, publicPrices, repFromReq, isAdmin } from "./_lib.js";
import SEED from "./_seed.js";

// Public: the live catalogue. Cached briefly at the edge so a change reaches phones within about a minute.
// While offers are off (Settings tab), customers get only public prices: no discounts, free goods or deals.
// The sales app asks with ?for=sales: a signed-in rep (or the owner) still gets the full catalogue, never cached.
export async function GET(req) {
  let data = SEED;
  try { data = applyPatch(structuredClone(SEED)); } catch {}
  try { data = (await loadCatalog()).data; } catch (e) { console.error("catalog.load_failed", String(e)); }
  if (req && new URL(req.url).searchParams.get("for") === "sales") {
    const staff = !!(repFromReq(req) || isAdmin(req));
    return json(staff ? data : publicPrices(data), 200, { "cache-control": "private, no-store" });
  }
  return json(publicPrices(data), 200, { "cache-control": "public, max-age=0, s-maxage=60, stale-while-revalidate=600" });
}
