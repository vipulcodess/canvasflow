"use client";

import {
  OrganizationSwitcher,
  Show,
  SignInButton,
  SignUpButton,
  UserButton,
  useOrganization,
} from "@clerk/nextjs";
import { Building2, KeyRound, User } from "lucide-react";
import Link from "next/link";
import { isClerkPublishableKeyValid } from "@/lib/clerk-config";

function ClerkOrgControls() {
  const { organization, membership } = useOrganization();

  return (
    <div className="flex items-center gap-3">
      <Show when="signed-out">
        <div className="flex items-center gap-2">
          <SignInButton mode="modal">
            <button
              type="button"
              className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-sm font-medium text-zinc-200 transition hover:border-zinc-500 hover:bg-zinc-800"
            >
              Sign in
            </button>
          </SignInButton>
          <SignUpButton mode="modal">
            <button
              type="button"
              className="rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white transition hover:bg-indigo-500"
            >
              Get started
            </button>
          </SignUpButton>
        </div>
      </Show>

      <Show when="signed-in">
        <div className="flex items-center gap-3">
          <div
            data-testid="active-tenant-badge"
            className="hidden items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900/80 px-2.5 py-1 text-xs text-zinc-300 md:flex"
          >
            {organization ? (
              <>
                <Building2 className="h-3.5 w-3.5 text-indigo-400" />
                <span className="font-medium text-zinc-100">{organization.name}</span>
                {membership?.role ? (
                  <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-medium text-indigo-300">
                    {membership.role.replace("org:", "")}
                  </span>
                ) : null}
              </>
            ) : (
              <>
                <User className="h-3.5 w-3.5 text-zinc-400" />
                <span>Personal Workspace</span>
              </>
            )}
          </div>

          <OrganizationSwitcher
            hidePersonal={false}
            afterCreateOrganizationUrl="/workspace"
            afterSelectOrganizationUrl="/workspace"
            afterSelectPersonalUrl="/workspace"
            appearance={{
              elements: {
                rootBox: "flex items-center",
                organizationSwitcherTrigger:
                  "rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-sm text-zinc-100 hover:bg-zinc-800 transition",
              },
            }}
          />

          <UserButton
            appearance={{
              elements: {
                avatarBox: "h-8 w-8 ring-1 ring-zinc-700",
              },
            }}
          />
        </div>
      </Show>
    </div>
  );
}

interface OrgSwitcherBarProps {
  clerkEnabled?: boolean;
}

export function OrgSwitcherBar({ clerkEnabled }: OrgSwitcherBarProps) {
  const isEnabled = clerkEnabled ?? isClerkPublishableKeyValid();

  if (!isEnabled) {
    return (
      <div className="flex items-center gap-2.5" data-testid="clerk-unconfigured-bar">
        <span className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-xs font-medium text-amber-300">
          <KeyRound className="h-3.5 w-3.5" />
          Auth setup pending
        </span>
        <Link
          href="/workspace"
          className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800"
        >
          Preview Workspace
        </Link>
      </div>
    );
  }

  return <ClerkOrgControls />;
}
