import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AppHeader } from "@/components/layout/app-header";

describe("AppHeader", () => {
  afterEach(() => {
    cleanup();
  });

  it("renders CanvasFlow brand and primary navigation links", () => {
    render(<AppHeader clerkEnabled={false} />);

    expect(screen.getByRole("link", { name: /CanvasFlow/i })).toHaveAttribute("href", "/");
    expect(screen.getByRole("link", { name: "Workspace" })).toHaveAttribute(
      "href",
      "/workspace",
    );
    expect(screen.getByRole("link", { name: "Organization" })).toHaveAttribute(
      "href",
      "/organization",
    );
    expect(screen.getByTestId("clerk-unconfigured-bar")).toBeInTheDocument();
  });
});
