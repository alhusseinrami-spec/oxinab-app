// Accountant accounts for the command center: name, phone, PIN (stored only as a salted hash) and whether they may sign in.
import { json, isAdmin, guard, acctFromReq, sameOrigin, blobReady } from "./_lib.js";
import { getState, setState } from "./_orders.js";
import { pinVer } from "./_drivers.js";

export const loadStaff = async () => (await getState("staff")) || [];
export const saveStaff = (list) => setState("staff", list);
export const publicStaff = ({ id, n, tel, on }) => ({ id, n, tel, on: !!on });

// Who is signed in to the command center: { role: "owner" } or { role: "acct", id, n }, or null.
export async function whoAmI(req) {
  if (isAdmin(req)) return { role: "owner" };
  const me = acctFromReq(req);
  if (!me || !blobReady()) return null;
  const a = (await loadStaff()).find((x) => x.id === me.id);
  return a && a.on && pinVer(a) === me.pv ? { role: "acct", id: a.id, n: a.n } : null;
}
// Like guard(), but an accountant may pass too. Returns { err } or { who }.
export async function staffGuard(req) {
  if (isAdmin(req)) { const g = guard(req); return g ? { err: g } : { who: { role: "owner" } }; }
  if (req.method !== "GET" && !sameOrigin(req)) return { err: json({ error: "bad_origin" }, 403) };
  if (!blobReady()) return { err: json({ error: "storage_not_connected" }, 503) };
  const who = await whoAmI(req);
  return who ? { who } : { err: json({ error: "signed_out" }, 401) };
}
