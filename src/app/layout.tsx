import type { Metadata } from "next";
import { Inter, Sora } from "next/font/google";
import "./globals.css";
import "@/components/ui/ui.css";
import AnalyticsProvider from "@/components/AnalyticsProvider";
import { HubProvider } from "@/lib/hub/useHub";

const sora = Sora({
  variable: "--font-sora",
  subsets: ["latin"],
});

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "VoiceOS live",
  description: "Speak to VoiceOS and watch it happen on screen.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${sora.variable} ${inter.variable}`}>
      <body>
        <AnalyticsProvider />
        <HubProvider>{children}</HubProvider>
      </body>
    </html>
  );
}
