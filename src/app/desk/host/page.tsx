import { Suspense } from "react";
import DeskHost from "@/components/desk/DeskHost";

export const metadata = { title: "PocketNotch on your Mac | VoiceOS from your phone" };

export default function DeskHostPage() {
  // DeskHost reads ?role= and ?join= with useSearchParams, which needs a Suspense boundary for the static build.
  return (
    <Suspense fallback={null}>
      <DeskHost />
    </Suspense>
  );
}
