import { Show, SignInButton } from "@clerk/nextjs";
import { ArrowRight, BarChart3, Code2, GitBranch, Table2 } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { isClerkPublishableKeyValid } from "@/lib/clerk-config";

const CAPABILITIES = [
  {
    title: "Live Charts",
    description: "Streamed Vega/SVG time-series and comparison visualizations.",
    icon: BarChart3,
  },
  {
    title: "Editable Tables",
    description: "Interactive structured grids with inline edits and CSV export.",
    icon: Table2,
  },
  {
    title: "System Diagrams",
    description: "Architecture and data-flow diagrams rendered on the canvas.",
    icon: GitBranch,
  },
  {
    title: "Annotated Code",
    description: "Typed snippets paired with model latency & cost telemetry.",
    icon: Code2,
  },
] as const;

function HeroActions() {
  if (!isClerkPublishableKeyValid()) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <Link
          href="/workspace"
          className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-indigo-500"
        >
          Open Workspace Preview
          <ArrowRight className="h-4 w-4" />
        </Link>
        <span className="text-xs text-zinc-400">
          Add Clerk keys to <code className="text-zinc-200">apps/web/.env.local</code> to enable auth.
        </span>
      </div>
    );
  }

  return (
    <Suspense
      fallback={
        <div className="h-10 w-44 animate-pulse rounded-lg bg-zinc-800" />
      }
    >
      <Show when="signed-in">
        <Link
          href="/workspace"
          className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-indigo-500"
        >
          Enter Workspace
          <ArrowRight className="h-4 w-4" />
        </Link>
      </Show>
      <Show when="signed-out">
        <div className="flex flex-wrap items-center gap-3">
          <SignInButton mode="modal">
            <button
              type="button"
              className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-indigo-500"
            >
              Sign in to Workspace
              <ArrowRight className="h-4 w-4" />
            </button>
          </SignInButton>
          <Link
            href="/sign-up"
            className="rounded-lg border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-sm font-medium text-zinc-200 transition hover:bg-zinc-800"
          >
            Create Account
          </Link>
        </div>
      </Show>
    </Suspense>
  );
}

export default function HomePage() {
  return (
    <div className="mx-auto max-w-7xl px-4 py-16 sm:px-6">
      <section className="max-w-3xl space-y-6">
        <div className="inline-flex items-center gap-2 rounded-full border border-indigo-500/30 bg-indigo-500/10 px-3 py-1 text-xs font-medium text-indigo-300">
          Generative UI Workspace · Clerk Orgs · OpenUI Schemas
        </div>

        <h1 className="text-4xl font-semibold tracking-tight text-zinc-50 sm:text-5xl">
          Think in live components, not walls of markdown.
        </h1>

        <p className="text-base leading-relaxed text-zinc-400 sm:text-lg">
          CanvasFlow is a multi-tenant AI research and engineering copilot that streams
          structured charts, editable tables, comparison cards, and diagrams scoped to your
          active organization.
        </p>

        <HeroActions />
      </section>

      <section className="mt-14 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {CAPABILITIES.map(({ title, description, icon: Icon }) => (
          <div
            key={title}
            className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-5 transition hover:border-zinc-700"
          >
            <div className="mb-3 flex h-9 w-9 items-center justify-center rounded-lg bg-zinc-800 text-indigo-400">
              <Icon className="h-4 w-4" />
            </div>
            <h2 className="text-sm font-semibold text-zinc-100">{title}</h2>
            <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">{description}</p>
          </div>
        ))}
      </section>
    </div>
  );
}
