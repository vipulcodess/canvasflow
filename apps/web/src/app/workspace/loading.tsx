export default function WorkspaceLoading() {
  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-10 sm:px-6">
      <div className="h-28 animate-pulse rounded-2xl border border-zinc-800 bg-zinc-900/50" />
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="h-20 animate-pulse rounded-xl border border-zinc-800 bg-zinc-900/40" />
        <div className="h-20 animate-pulse rounded-xl border border-zinc-800 bg-zinc-900/40" />
        <div className="h-20 animate-pulse rounded-xl border border-zinc-800 bg-zinc-900/40" />
      </div>
    </div>
  );
}
