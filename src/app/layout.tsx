import type { Metadata } from "next";
import "./globals.css";
import "@/components/ui/ui.css";

export const metadata: Metadata = {
  title: "PocketNotch",
  description: "Your computer's voice assistant, in your pocket.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
