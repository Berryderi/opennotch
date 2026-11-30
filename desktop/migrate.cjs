// PocketNotch became OpenNotch (Andrei, 2026-11-30). The app's settings folder is named after the app, so the old one
// (%APPDATA%\pocketnotch: settings, Jev's data and models, the saved Claude key) moves once to the new name. Windows'
// encryption of the key keeps working because its "Local State" file moves with the folder.
"use strict";
const fs = require("node:fs");

/**
 * Moves `from` to `to` when only `from` exists. `use` is the folder the app should run from: the old one whenever the
 * move did not happen while it still holds data (both exist, or the rename failed), so nothing is ever left behind.
 */
function moveOldUserData(from, to, fsApi = fs) {
  const hasOld = fsApi.existsSync(from);
  if (fsApi.existsSync(to)) {
    if (!hasOld) return { result: "already_moved", use: to };
    // Electron creates the new folder, empty, before this code runs (seen on Andrei's PC, 2026-11-30): that one goes.
    if (fsApi.readdirSync(to).length > 0) return { result: "both_exist", use: from };
  } else if (!hasOld) return { result: "nothing_to_move", use: to };
  try {
    if (fsApi.existsSync(to)) fsApi.rmdirSync(to);
    fsApi.renameSync(from, to);
    return { result: "moved", use: to };
  } catch (err) {
    return { result: `failed_${(err && err.code) || "error"}`, use: from };
  }
}

module.exports = { moveOldUserData };
