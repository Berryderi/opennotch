// The PC page's "Paired phones" list. Only from the PC itself (fromThisMac), like /api/desk/session.
// GET    /api/desk/devices          -> {devices: [{id, name, pairedAt, lastSeenAt, online}], persistent}
// DELETE /api/desk/devices?id=<id>  -> {ok}            remove one phone (404: no such phone)
// DELETE /api/desk/devices?all=1    -> {ok, removed}   remove every phone
// A removal takes effect at once: the phone's waiting long-polls end and its next request gets 401 "removed".
import { fail, json, refuseUnlessThisMac } from "@/lib/desk/http";
import { deviceRegistry } from "@/lib/desk/devices";
import { dropReminders, ONLINE_MS, wakeEveryone } from "@/lib/desk/store";
import type { DeskDevice } from "@/lib/desk/client";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NOT_PC = "Only the PC itself can manage paired phones.";
/** A removal is refused at once in memory either way; this says the file on disk couldn't be updated. */
const NOT_SAVED = "Couldn't save. Removed for now, but it may come back after a restart (devices.json can't be written). It's saved as soon as the disk works again.";

export function GET(request: Request) {
  const refused = refuseUnlessThisMac(request, NOT_PC);
  if (refused) return refused;
  const registry = deviceRegistry();
  const now = Date.now();
  const devices: DeskDevice[] = registry.list().map((d) => ({ ...d, online: registry.isPolling(d.id) || now - registry.lastActive(d.id) < ONLINE_MS }));
  return json({ devices, persistent: registry.persistent, unsaved: registry.unsaved() });
}

export function DELETE(request: Request) {
  const refused = refuseUnlessThisMac(request, NOT_PC);
  if (refused) return refused;
  const params = new URL(request.url).searchParams;
  const registry = deviceRegistry();
  if (params.get("all") === "1") {
    const { count, saved } = registry.removeAll();
    dropReminders();
    wakeEveryone();
    return saved ? json({ ok: true, removed: count }) : fail(500, NOT_SAVED);
  }
  const id = params.get("id") ?? "";
  const removed = registry.remove(id);
  if (!removed) return fail(404, "No paired phone with that id.");
  dropReminders();
  wakeEveryone();
  return removed.saved ? json({ ok: true }) : fail(500, NOT_SAVED);
}
