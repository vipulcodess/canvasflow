import { OrganizationProfile } from "@clerk/nextjs";
import { Suspense } from "react";
import { isClerkPublishableKeyValid } from "@/lib/clerk-config";

export default function OrganizationPage() {
  if (!isClerkPublishableKeyValid()) {
    return (
      <div className="mx-auto max-w-lg px-4 py-16 text-center">
        <h1 className="text-lg font-semibold text-zinc-100">Organization Settings</h1>
        <p className="mt-2 text-sm text-zinc-400">
          Configure Clerk keys in <code className="text-zinc-200">apps/web/.env.local</code> to
          manage organization members, invitations, and roles.
        </p>
      </div>
    );
  }

  return (
    <div className="mx-auto flex max-w-5xl justify-center px-4 py-10 sm:px-6">
      <Suspense fallback={<div className="h-96 w-full animate-pulse rounded-xl bg-zinc-900" />}>
        <OrganizationProfile />
      </Suspense>
    </div>
  );
}
