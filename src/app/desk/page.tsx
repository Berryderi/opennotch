import type { Metadata } from "next";
import DeskPhone from "@/components/desk/DeskPhone";

export const metadata: Metadata = { title: "OpenNotch" };

export default function DeskPage() {
  return <DeskPhone />;
}
