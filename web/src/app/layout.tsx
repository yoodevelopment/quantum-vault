import type { Metadata } from "next";
import { JetBrains_Mono, Manrope } from "next/font/google";
import "./globals.css";

const manrope = Manrope({
  variable: "--font-manrope",
  subsets: ["latin", "cyrillic"],
});

const jetbrainsMono = JetBrains_Mono({
  variable: "--font-jetbrains-mono",
  subsets: ["latin", "cyrillic"],
});

export const metadata: Metadata = {
  title: "QuantumVault — Post-Quantum Treasury on Stellar Protocol 30",
  description:
    "Multi-envelope treasury on Stellar Protocol 30 (Bell) combining CAP-84 W... Muxed Contract Addresses, timelocked spend caps, and CAP-87 M-of-N ML-DSA-44/65/87 post-quantum guardian quorums.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${manrope.variable} ${jetbrainsMono.variable} dark h-full`}
    >
      <body className="min-h-full bg-[#09090B] text-zinc-100">{children}</body>
    </html>
  );
}
