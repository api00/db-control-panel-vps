import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "DB Control Panel",
  description: "Provision and manage Postgres databases on one VPS.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
