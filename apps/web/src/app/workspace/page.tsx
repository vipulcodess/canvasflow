import { auth } from "@clerk/nextjs/server";
import { Building2, ShieldCheck, Sparkles, UserCheck } from "lucide-react";
import Link from "next/link";
import { isClerkServerConfigured } from "@/lib/clerk-config";

export const dynamic = "force-dynamic";

export default async function WorkspacePage() {
  if (!isClerkServerConfigured()) {
    return (
      <div className="mx-auto max-w-5xl px-4 py-12 sm:px-6">
        <div className="rounded-2xl border border-amber-500/30 bg-amber-500/5 p-6">
          <h1 className="text-xl font-semibold text-zinc-100">
            Workspace Shell (Local Preview Mode)
          </h1>
          <p className="mt-2 text-sm text-zinc-300">
            Clerk credentials are not configured yet. Copy{" "}
            <code className="rounded bg-zinc-900 px-1.5 py-0.5 text-xs text-amber-300">
              apps/web/.env.example
            </code>{" "}
            to{" "}
            <code className="rounded bg-zinc-900 px-1.5 py-0.5 text-xs text-amber-300">
              apps/web/.env.local
            </code>{" "}
            with your Clerk keys to activate sign-in and organization switching.
          </p>
        </div>
      </div>
    );
  }

  const { userId, orgId, orgSlug, orgRole } = await auth.protect();

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-10 sm:px-6">
      <div className="flex flex-col justify-between gap-4 rounded-2xl border border-zinc-800 bg-zinc-900/60 p-6 sm:flex-row sm:items-center">
        <div>
          <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-indigo-400">
            <Sparkles className="h-3.5 w-3.5" />
            Active Canvas Session
          </div>
          <h1 className="mt-1 text-2xl font-semibold text-zinc-50">
            {orgSlug ? `${orgSlug} Workspace` : "Personal Workspace"}
          </h1>
          <p className="mt-1 text-sm text-zinc-400">
            Use the organization switcher in the top bar to switch tenants or create a new team
            workspace.
          </p>
        </div>

        <Link
          href="/organization"
          className="inline-flex items-center gap-2 self-start rounded-lg border border-zinc-700 bg-zinc-900 px-3.5 py-2 text-sm font-medium text-zinc-200 transition hover:bg-zinc-800"
        >
          <Building2 className="h-4 w-4 text-indigo-400" />
          Manage Organization
        </Link>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
          <div className="flex items-center gap-2 text-xs font-medium text-zinc-400">
            <UserCheck className="h-3.5 w-3.5 text-emerald-400" />
            Authenticated User
          </div>
          <p className="mt-2 truncate font-mono text-xs text-zinc-200">{userId}</p>
        </div>

        <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
          <div className="flex items-center gap-2 text-xs font-medium text-zinc-400">
            <Building2 className="h-3.5 w-3.5 text-indigo-400" />
            Tenant Scope (org_id)
          </div>
          <p className="mt-2 truncate font-mono text-xs text-zinc-200">
            {orgId ?? "personal (no active org)"}
          </p>
        </div>

        <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
          <div className="flex items-center gap-2 text-xs font-medium text-zinc-400">
            <ShieldCheck className="h-3.5 w-3.5 text-sky-400" />
            Role
          </div>
          <p className="mt-2 font-mono text-xs text-zinc-200">{orgRole ?? "personal:owner"}</p>
        </div>
      </div>

      <div className="rounded-2xl border border-dashed border-zinc-800 bg-zinc-950/60 p-10 text-center">
        <p className="text-sm font-medium text-zinc-300">
          Generative UI Canvas Ready
        </p>
        <p className="mt-1 text-xs text-zinc-500">
          Streaming OpenUI components (Chart, Table, Card, Diagram) will render here in Day 9.
        </p>
      </div>
    </div>
  );
}
