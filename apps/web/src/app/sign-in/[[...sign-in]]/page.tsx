import { SignIn } from "@clerk/nextjs";
import { Suspense } from "react";
import { isClerkPublishableKeyValid } from "@/lib/clerk-config";

export default function SignInPage() {
  if (!isClerkPublishableKeyValid()) {
    return (
      <div className="mx-auto max-w-md px-4 py-16 text-center">
        <h1 className="text-lg font-semibold text-zinc-100">Clerk Sign-In Not Configured</h1>
        <p className="mt-2 text-sm text-zinc-400">
          Set <code className="text-zinc-200">NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY</code> and{" "}
          <code className="text-zinc-200">CLERK_SECRET_KEY</code> in{" "}
          <code className="text-zinc-200">apps/web/.env.local</code>.
        </p>
      </div>
    );
  }

  return (
    <div className="flex min-h-[calc(100vh-4rem)] items-center justify-center px-4 py-12">
      <Suspense fallback={<div className="h-96 w-96 animate-pulse rounded-xl bg-zinc-900" />}>
        <SignIn />
      </Suspense>
    </div>
  );
}
