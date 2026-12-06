import { describe, expect, it, afterEach, vi } from "vitest";
import {
  isClerkPublishableKeyValid,
  isClerkServerConfigured,
} from "@/lib/clerk-config";

describe("clerk-config", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("rejects missing or placeholder publishable keys", () => {
    expect(isClerkPublishableKeyValid(undefined)).toBe(false);
    expect(isClerkPublishableKeyValid("")).toBe(false);
    expect(isClerkPublishableKeyValid("pk_test_your_publishable_key")).toBe(false);
    expect(isClerkPublishableKeyValid("pk_test_placeholder_123456789")).toBe(false);
    expect(isClerkPublishableKeyValid("invalid_prefix_123456789012345")).toBe(false);
  });

  it("accepts valid test and live publishable keys", () => {
    expect(isClerkPublishableKeyValid("pk_test_Y2FudmFzZmxvdy1kZXYtMTIzNDU2")).toBe(
      true,
    );
    expect(isClerkPublishableKeyValid("pk_live_Y2FudmFzZmxvdy1wcm9kLTEyMzQ1")).toBe(
      true,
    );
  });

  it("requires both publishable and secret keys for server auth", () => {
    vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "pk_test_Y2FudmFzZmxvdy1kZXYtMTIzNDU2");
    vi.stubEnv("CLERK_SECRET_KEY", "");
    expect(isClerkServerConfigured()).toBe(false);

    vi.stubEnv("CLERK_SECRET_KEY", "sk_test_Y2FudmFzZmxvdy1zZWNyZXQtMTIzNDU2");
    expect(isClerkServerConfigured()).toBe(true);
  });
});
