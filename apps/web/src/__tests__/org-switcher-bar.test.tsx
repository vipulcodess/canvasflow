import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OrgSwitcherBar } from "@/components/auth/org-switcher-bar";

const mockState = vi.hoisted(() => ({
  isSignedIn: false,
  organization: null as { id: string; name: string; slug: string } | null,
  membership: null as { role: string } | null,
}));

vi.mock("@clerk/nextjs", () => ({
  Show: ({
    when,
    children,
  }: {
    when: "signed-in" | "signed-out";
    children: ReactNode;
  }) => {
    const matches =
      (when === "signed-in" && mockState.isSignedIn) ||
      (when === "signed-out" && !mockState.isSignedIn);
    return matches ? <>{children}</> : null;
  },
  SignInButton: ({ children }: { children: ReactNode }) => (
    <div data-testid="clerk-signin-btn">{children}</div>
  ),
  SignUpButton: ({ children }: { children: ReactNode }) => (
    <div data-testid="clerk-signup-btn">{children}</div>
  ),
  OrganizationSwitcher: ({
    afterSelectOrganizationUrl,
  }: {
    afterSelectOrganizationUrl?: string;
  }) => (
    <div
      data-testid="clerk-org-switcher"
      data-after-select={afterSelectOrganizationUrl}
    >
      Org Switcher
    </div>
  ),
  UserButton: () => <div data-testid="clerk-user-button">User Button</div>,
  useOrganization: () => ({
    organization: mockState.organization,
    membership: mockState.membership,
  }),
}));

describe("OrgSwitcherBar", () => {
  beforeEach(() => {
    mockState.isSignedIn = false;
    mockState.organization = null;
    mockState.membership = null;
  });

  afterEach(() => {
    cleanup();
  });

  it("renders local preview fallback when Clerk is not configured", () => {
    render(<OrgSwitcherBar clerkEnabled={false} />);
    expect(screen.getByTestId("clerk-unconfigured-bar")).toBeInTheDocument();
    expect(screen.getByText("Auth setup pending")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Preview Workspace" })).toHaveAttribute(
      "href",
      "/workspace",
    );
  });

  it("renders sign-in and sign-up buttons when signed out", () => {
    render(<OrgSwitcherBar clerkEnabled />);
    expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Get started" })).toBeInTheDocument();
    expect(screen.queryByTestId("clerk-org-switcher")).not.toBeInTheDocument();
  });

  it("renders Personal Workspace badge and org switcher when signed in without active org", () => {
    mockState.isSignedIn = true;
    render(<OrgSwitcherBar clerkEnabled />);
    expect(screen.getByTestId("active-tenant-badge")).toHaveTextContent(
      "Personal Workspace",
    );
    expect(screen.getByTestId("clerk-org-switcher")).toHaveAttribute(
      "data-after-select",
      "/workspace",
    );
    expect(screen.getByTestId("clerk-user-button")).toBeInTheDocument();
  });

  it("renders active organization name and role badge when signed in with an org", () => {
    mockState.isSignedIn = true;
    mockState.organization = {
      id: "org_123",
      name: "Acme Research",
      slug: "acme-research",
    };
    mockState.membership = { role: "org:admin" };

    render(<OrgSwitcherBar clerkEnabled />);
    const badge = screen.getByTestId("active-tenant-badge");
    expect(badge).toHaveTextContent("Acme Research");
    expect(badge).toHaveTextContent("admin");
    expect(screen.getByTestId("clerk-org-switcher")).toBeInTheDocument();
  });
});
