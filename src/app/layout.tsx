import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Blaze Print — Scan. Upload. Pay. Print.",
  description: "Zero-storage QR smart document, Aadhaar, and Passport Photo printing platform for Monty Store.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="antialiased bg-[#F5F8FF] text-[#19243A]">{children}</body>
    </html>
  );
}
