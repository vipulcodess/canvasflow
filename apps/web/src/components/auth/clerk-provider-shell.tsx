import { ClerkProvider } from "@clerk/nextjs";
import type { ReactNode } from "react";
import { isClerkPublishableKeyValid } from "@/lib/clerk-config";

interface ClerkProviderShellProps {
  children: ReactNode;
}

export function ClerkProviderShell({ children }: ClerkProviderShellProps) {
  if (!isClerkPublishableKeyValid()) {
    return <>{children}</>;
  }

  return (
    <ClerkProvider
      signInFallbackRedirectUrl="/workspace"
      signUpFallbackRedirectUrl="/workspace"
      afterSignOutUrl="/"
    >
      {children}
    </ClerkProvider>
  );
}
