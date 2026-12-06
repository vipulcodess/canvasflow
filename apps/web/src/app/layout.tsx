import type { Metadata } from "next";
import type { ReactNode } from "react";
import { ClerkProviderShell } from "@/components/auth/clerk-provider-shell";
import { AppHeader } from "@/components/layout/app-header";
import "./globals.css";

export const metadata: Metadata = {
  title: "CanvasFlow — Generative UI AI Workspace",
  description:
    "Multi-tenant AI research & engineering copilot that streams interactive charts, tables, cards, and diagrams.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen bg-zinc-950 text-zinc-100 antialiased">
        <ClerkProviderShell>
          <div className="flex min-h-screen flex-col">
            <AppHeader />
            <main className="flex-1">{children}</main>
          </div>
        </ClerkProviderShell>
      </body>
    </html>
  );
}
