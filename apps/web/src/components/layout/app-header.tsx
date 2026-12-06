import { Layers } from "lucide-react";
import Link from "next/link";
import { OrgSwitcherBar } from "@/components/auth/org-switcher-bar";

interface AppHeaderProps {
  clerkEnabled?: boolean;
}

export function AppHeader({ clerkEnabled }: AppHeaderProps) {
  return (
    <header className="sticky top-0 z-40 border-b border-zinc-800/80 bg-zinc-950/85 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between px-4 sm:px-6">
        <div className="flex items-center gap-6">
          <Link
            href="/"
            className="flex items-center gap-2.5 font-semibold tracking-tight text-zinc-100 transition hover:text-white"
          >
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-600/20 ring-1 ring-indigo-500/40">
              <Layers className="h-4 w-4 text-indigo-400" />
            </span>
            <span>CanvasFlow</span>
          </Link>

          <nav aria-label="Primary" className="hidden items-center gap-4 text-sm sm:flex">
            <Link
              href="/workspace"
              className="rounded-md px-2.5 py-1 text-zinc-400 transition hover:bg-zinc-900 hover:text-zinc-100"
            >
              Workspace
            </Link>
            <Link
              href="/organization"
              className="rounded-md px-2.5 py-1 text-zinc-400 transition hover:bg-zinc-900 hover:text-zinc-100"
            >
              Organization
            </Link>
          </nav>
        </div>

        <OrgSwitcherBar clerkEnabled={clerkEnabled} />
      </div>
    </header>
  );
}
