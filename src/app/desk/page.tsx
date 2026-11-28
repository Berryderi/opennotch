import type { Metadata } from "next";
import DeskPhone from "@/components/desk/DeskPhone";

export const metadata: Metadata = { title: "PocketNotch" };

export default function DeskPage() {
  return <DeskPhone />;
}
