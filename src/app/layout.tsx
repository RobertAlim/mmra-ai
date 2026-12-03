import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "MMRA IT Solutions – CCTV Operations", template: "%s · MMRA" },
  description: "AI-assisted CCTV project operations platform for MMRA IT Solutions",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#121412" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
