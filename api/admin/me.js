import { json, passwordConfigured, blobReady, listAll } from "../_lib.js";
import { whoAmI } from "../_staff.js";

export async function GET(req) {
  const who = await whoAmI(req);
  if (!who) return json({ signedIn: false, setUp: passwordConfigured() });
  let subscribers = null;
  if (who.role === "owner" && blobReady()) { try { subscribers = (await listAll("subs/")).length; } catch {} }
  return json({ signedIn: true, role: who.role, name: who.n || "", storage: blobReady(), push: !!(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY), subscribers });
}
