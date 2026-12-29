import type { Metadata } from "next";
import { Archivo, Geist, Geist_Mono } from "next/font/google";
import { SITE_URL } from "@/lib/urls";
import "./globals.css";

// Geist for everything, Geist Mono for numbers and small labels (the v3 look, after datavendor.ai, 2026-11-25).
const geist = Geist({ variable: "--font-geist", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });
// Archivo with its width axis, set wide (font-stretch 125%) for the landing's display headings (Elyx look, 2026-12-23).
const archivo = Archivo({ variable: "--font-archivo", subsets: ["latin"], axes: ["wdth"] });

export const metadata: Metadata = {
  title: "Veul · Swap. Earn. Own.",
  description: "Veul is the swap app on Robinhood Chain that pays you back in stocks. 0.25% of every trade comes back as the stock you pick.",
  metadataBase: new URL(SITE_URL),
  openGraph: { siteName: "Veul", type: "website" },
  twitter: { card: "summary_large_image" },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geist.variable} ${geistMono.variable} ${archivo.variable}`}>
      <body>{children}</body>
    </html>
  );
}
