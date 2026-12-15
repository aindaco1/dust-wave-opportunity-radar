import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  allowScripts: Record<string, boolean>;
};
const lock = JSON.parse(readFileSync(new URL("../package-lock.json", import.meta.url), "utf8")) as {
  packages: Record<string, { version: string; dependencies?: Record<string, string> }>;
};

describe("locked toolchain compatibility", () => {
  it("generates the checked-in runtime types with the locked workerd version", () => {
    const declarations = readFileSync(new URL("../worker-configuration.d.ts", import.meta.url), "utf8");
    const generatedVersion = declarations.match(/^\/\/ Runtime types generated with workerd@(\S+) /m)?.[1];
    const runtime = lock.packages["node_modules/workerd"];
    expect(runtime).toBeDefined();
    expect(generatedVersion).toBe(runtime!.version);
  });

  it.each(["workerd", "esbuild"])("allows the exact locked %s installer needed by runtime tests and builds", (name) => {
    const dependency = lock.packages[`node_modules/${name}`];
    expect(dependency).toBeDefined();
    expect(manifest.allowScripts[`${name}@${dependency!.version}`]).toBe(true);
  });

  it.each(["workerd", "esbuild"])("does not retain stale or broad %s installer allowances", (name) => {
    const dependency = lock.packages[`node_modules/${name}`];
    expect(dependency).toBeDefined();
    const allowedInstallers = Object.entries(manifest.allowScripts)
      .filter(([key, allowed]) => allowed && (key === name || key.startsWith(`${name}@`)))
      .map(([name]) => name);
    expect(allowedInstallers).toEqual([`${name}@${dependency!.version}`]);
  });

  it("respects the Undici version pinned by Wrangler", () => {
    const wrangler = lock.packages["node_modules/wrangler"];
    const undici = lock.packages["node_modules/wrangler/node_modules/undici"] ?? lock.packages["node_modules/undici"];
    expect(wrangler?.dependencies?.undici).toBeDefined();
    expect(undici?.version).toBe(wrangler!.dependencies!.undici);
  });

  it("keeps the Vitest runner and coverage provider on the same version", () => {
    const runner = lock.packages["node_modules/vitest"];
    const coverage = lock.packages["node_modules/@vitest/coverage-v8"];
    expect(runner).toBeDefined();
    expect(coverage).toBeDefined();
    expect(coverage!.version).toBe(runner!.version);
  });
});
