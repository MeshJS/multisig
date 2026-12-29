import { describe, expect, it } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * The Railway preprod service sets NODE_ENV=development (so `npm install`
 * keeps devDependencies). If `next build` inherits that value, Next prerenders
 * static pages with its development pages runtime against a production
 * bundle and every prerendered page fails with "NextRouter was not mounted" —
 * which kept every Railway deploy red from #453 (the first static page) on.
 * These assertions pin the build command so that cannot silently return.
 */
const railwayToml = readFileSync(path.join(process.cwd(), "railway.toml"), "utf8");

function buildCommand(): string {
  const match = /^\s*buildCommand\s*=\s*"([^"]*)"/m.exec(railwayToml);
  if (!match?.[1]) throw new Error("railway.toml has no [build] buildCommand");
  return match[1];
}

describe("railway.toml build command", () => {
  it("runs the Next build under NODE_ENV=production", () => {
    const steps = buildCommand().split("&&").map((step) => step.trim());
    const buildStep = steps.find((step) => /\bnpm run build(\s|$)|\bnext build\b/.test(step));
    expect(buildStep).toBeDefined();
    expect(buildStep).toMatch(/^NODE_ENV=production\s/);
  });

  it("leaves the install step on the service environment so devDependencies are installed", () => {
    const steps = buildCommand().split("&&").map((step) => step.trim());
    const installStep = steps.find((step) => /^npm (install|ci)\b/.test(step));
    expect(installStep).toBeDefined();
    expect(installStep).not.toMatch(/NODE_ENV=production/);
  });
});
