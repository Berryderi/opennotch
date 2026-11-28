import type { Metadata } from "next";
import DeskPhone from "@/components/desk/DeskPhone";

export const metadata: Metadata = { title: "Desk" };

export default function DeskPage() {
  return <DeskPhone />;
}
