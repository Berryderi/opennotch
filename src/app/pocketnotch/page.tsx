import { redirect } from "next/navigation";

// The landing page's address until PocketNotch became OpenNotch (2026-11-30): old links still land on it.
export default function OldLanding() {
  redirect("/opennotch");
}
