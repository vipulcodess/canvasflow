import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..");
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function extractEnvKeys(content: string): string[] {
  return content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#") && line.includes("="))
    .map((line) => line.split("=", 1)[0].trim());
}

describe("README documentation, env template, and screenshots", () => {
  it("documents Mermaid architecture diagrams, setup guide, env template, and Cloudflare deploy", () => {
    const readmePath = path.join(REPO_ROOT, "README.md");
    expect(existsSync(readmePath)).toBe(true);

    const readme = readFileSync(readmePath, "utf8");
    expect(readme).toContain("```mermaid");
    expect(readme).toContain("flowchart LR");
    expect(readme).toContain("sequenceDiagram");
    expect(readme).toContain("## Setup Guide");
    expect(readme).toContain("## Environment Template");
    expect(readme).toContain("## API Endpoints");
    expect(readme).toContain("## Cloudflare Production Deployment");
  });

  it("references existing valid PNG screenshots under docs/screenshots", () => {
    const readme = readFileSync(path.join(REPO_ROOT, "README.md"), "utf8");
    const imageMatches = [...readme.matchAll(/!\[[^\]]*\]\((docs\/screenshots\/[^)]+\.png)\)/g)];

    expect(imageMatches.length).toBeGreaterThanOrEqual(3);

    for (const match of imageMatches) {
      const relativePath = match[1];
      const fullPath = path.join(REPO_ROOT, relativePath);
      expect(existsSync(fullPath)).toBe(true);
      expect(statSync(fullPath).size).toBeGreaterThan(1024);

      const header = readFileSync(fullPath).subarray(0, 8);
      expect(header.equals(PNG_MAGIC)).toBe(true);
    }
  });

  it("provides a root .env.example aligned with apps/web and apps/api env templates", () => {
    const rootEnvPath = path.join(REPO_ROOT, ".env.example");
    const webEnvPath = path.join(REPO_ROOT, "apps/web/.env.example");
    const apiEnvPath = path.join(REPO_ROOT, "apps/api/.env.example");

    expect(existsSync(rootEnvPath)).toBe(true);
    const rootKeys = new Set(extractEnvKeys(readFileSync(rootEnvPath, "utf8")));
    const webKeys = extractEnvKeys(readFileSync(webEnvPath, "utf8"));
    const apiKeys = extractEnvKeys(readFileSync(apiEnvPath, "utf8"));

    for (const key of [...webKeys, ...apiKeys]) {
      expect(rootKeys.has(key)).toBe(true);
    }
  });
});
