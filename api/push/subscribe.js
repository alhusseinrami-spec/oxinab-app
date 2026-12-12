import { createHash } from "node:crypto";
import { put, list, del } from "@vercel/blob";
import { json, blobReady, sameOrigin } from "../_lib.js";
import { trackPath, linkOrderPush } from "../_orders.js";

const PUSH_HOSTS = /(^|\.)(fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com|push\.apple\.com|web\.push\.apple\.com)$/;
function parse(b) {
  const s = b && b.subscription;
  if (!s || typeof s.endpoint !== "string" || !s.keys || typeof s.keys.p256dh !== "string" || typeof s.keys.auth !== "string") return null;
  let u; try { u = new URL(s.endpoint); } catch { return null; }
  if (u.protocol !== "https:" || !PUSH_HOSTS.test(u.hostname) || s.endpoint.length > 1000) return null;
  return { endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh.slice(0, 200), auth: s.keys.auth.slice(0, 100) } };
}
const key = (endpoint) => "subs/" + createHash("sha256").update(endpoint).digest("hex").slice(0, 32);

export async function POST(req) {
  if (!sameOrigin(req)) return json({ error: "bad_origin" }, 403);
  if (!blobReady()) return json({ error: "storage_not_connected" }, 503);
  let b = {}; try { b = await req.json(); } catch {}
  const sub = parse(b);
  if (!sub) return json({ error: "bad_subscription" }, 400);
  // Order notifications: { subscription, orders: [tracking address…], lang }. Each address proves the phone sent that order.
  if (Array.isArray(b.orders)) {
    let linked = 0;
    for (const u of b.orders.slice(0, 30)) {
      const m = String(u || "").match(/track\/([A-Z0-9]{6})-([0-9a-f]{16})\.json$/);
      if (m && trackPath(m[1]) === `track/${m[1]}-${m[2]}.json` && (await linkOrderPush(m[1], sub, b.lang))) linked++;
    }
    if (!b.offers) return json({ ok: true, linked });
  }
  // The phone's language (ar or en), so announcements reach each phone in its own language.
  const lang = b.lang === "ar" || b.lang === "en" ? b.lang : null;
  const k = key(sub.endpoint);
  const have = await list({ prefix: k });
  if (have.blobs.length && lang) {
    let old = null; try { old = await (await fetch(have.blobs[0].url, { cache: "no-store" })).json(); } catch {}
    if (old && old.lang === lang) return json({ ok: true });
    await del(have.blobs.map((x) => x.url));
  } else if (have.blobs.length) return json({ ok: true });
  // A language update ({ sync: true }) only changes a phone that already turned offers on; it never signs one up.
  if (b.sync && !have.blobs.length) return json({ ok: true });
  await put(k + ".json", JSON.stringify(lang ? { ...sub, lang } : sub), { access: "public", addRandomSuffix: true, contentType: "application/json" });
  return json({ ok: true });
}

export async function DELETE(req) {
  if (!sameOrigin(req)) return json({ error: "bad_origin" }, 403);
  if (!blobReady()) return json({ ok: true });
  let b = {}; try { b = await req.json(); } catch {}
  const sub = parse(b);
  if (!sub) return json({ error: "bad_subscription" }, 400);
  const have = await list({ prefix: key(sub.endpoint) });
  if (have.blobs.length) await del(have.blobs.map((x) => x.url));
  return json({ ok: true });
}
