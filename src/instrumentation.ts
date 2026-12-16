// Runs once when the Next server starts.
export function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.OPENNOTCH_HOST_KEY || process.env.OPENNOTCH_DEV_NO_HOST_KEY !== "1") return;
  console.warn(JSON.stringify({ event: "desk.dev_no_host_key", warning: "OPENNOTCH_DEV_NO_HOST_KEY=1: any program on this computer counts as the PC (it can start a session, manage phones and command Jev). For development only." }));
}
