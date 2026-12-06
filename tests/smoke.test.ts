import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

describe("manifest", () => {
  const manifest = JSON.parse(readFileSync("manifest.json", "utf8"));

  it("is desktop only (acceptance 1.5)", () => {
    expect(manifest.isDesktopOnly).toBe(true);
  });

  it("uses the agreed id and a prerelease semver", () => {
    expect(manifest.id).toBe("git-subfolder");
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/);
  });

  it("matches package.json and versions.json", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8"));
    const versions = JSON.parse(readFileSync("versions.json", "utf8"));
    expect(pkg.version).toBe(manifest.version);
    expect(versions[manifest.version]).toBe(manifest.minAppVersion);
  });
});
