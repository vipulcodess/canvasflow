import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const WEB_ROOT = path.resolve(import.meta.dirname, "../..");

function parseJsonc(content: string): Record<string, unknown> {
  const withoutBlockComments = content.replace(/\/\*[\s\S]*?\*\//g, "");
  const withoutLineComments = withoutBlockComments.replace(/^\s*\/\/.*$/gm, "");
  return JSON.parse(withoutLineComments) as Record<string, unknown>;
}

describe("Cloudflare deployment configuration", () => {
  it("defines valid wrangler.jsonc bindings, assets, and observability for OpenNext", () => {
    const wranglerPath = path.join(WEB_ROOT, "wrangler.jsonc");
    expect(existsSync(wranglerPath)).toBe(true);

    const config = parseJsonc(readFileSync(wranglerPath, "utf8"));
    expect(config.name).toBe("canvasflow-web");
    expect(config.main).toBe(".open-next/worker.js");
    expect(String(config.compatibility_date)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(config.compatibility_flags).toEqual(
      expect.arrayContaining(["nodejs_compat", "global_fetch_strictly_public"]),
    );

    expect(config.assets).toEqual({
      directory: ".open-next/assets",
      binding: "ASSETS",
    });

    expect(config.services).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          binding: "WORKER_SELF_REFERENCE",
          service: "canvasflow-web",
        }),
      ]),
    );

    expect(config.observability).toEqual({
      enabled: true,
      traces: { enabled: true },
    });

    const vars = config.vars as Record<string, string>;
    expect(vars.NEXT_PUBLIC_CLERK_SIGN_IN_URL).toBe("/sign-in");
    expect(vars.NEXT_PUBLIC_CLERK_SIGN_UP_URL).toBe("/sign-up");
    expect(vars.NEXT_PUBLIC_CLERK_AFTER_SIGN_IN_URL).toBe("/workspace");
    expect(vars.NEXT_PUBLIC_CLERK_AFTER_SIGN_UP_URL).toBe("/workspace");
    expect(vars.NEXT_PUBLIC_API_URL).toBeTruthy();
  });

  it("includes open-next.config.ts, .dev.vars.example, generated types, and Cloudflare scripts", () => {
    const openNextConfig = readFileSync(path.join(WEB_ROOT, "open-next.config.ts"), "utf8");
    expect(openNextConfig).toContain("defineCloudflareConfig");

    const devVarsExample = readFileSync(path.join(WEB_ROOT, ".dev.vars.example"), "utf8");
    expect(devVarsExample).toContain("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=");
    expect(devVarsExample).toContain("CLERK_SECRET_KEY=");
    expect(devVarsExample).toContain("NEXT_PUBLIC_API_URL=");

    const cfEnvTypes = readFileSync(path.join(WEB_ROOT, "cloudflare-env.d.ts"), "utf8");
    expect(cfEnvTypes).toContain("interface CloudflareEnv");

    const pkg = JSON.parse(readFileSync(path.join(WEB_ROOT, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts["build:cloudflare"]).toBe("opennextjs-cloudflare build");
    expect(pkg.scripts.preview).toBe("opennextjs-cloudflare preview");
    expect(pkg.scripts.deploy).toBe("opennextjs-cloudflare deploy");
    expect(pkg.scripts["cf-typegen"]).toContain("wrangler types");
  });
});
