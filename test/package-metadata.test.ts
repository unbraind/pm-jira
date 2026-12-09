/** Regression coverage for the npm package links shipped in package.json. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const packageJson = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as Record<string, unknown>;

test("npm homepage points to the package catalog", () => {
  assert.equal(packageJson.homepage, "https://pm-cli.unbrained.dev/packages/pm-jira");
});

test("npm author links to the maintainer about page", () => {
  assert.deepEqual(packageJson.author, {
    name: "unbrained",
    url: "https://unbrained.dev/about",
  });
});

test("npm repository points to the package repository", () => {
  assert.deepEqual(packageJson.repository, {
    "type": "git",
    "url": "git+https://github.com/unbraind/pm-jira.git"
  });
});

test("npm bugs points to the package issue tracker", () => {
  assert.deepEqual(packageJson.bugs, {
    "url": "https://github.com/unbraind/pm-jira/issues"
  });
});

test("the release check runs the canonical quality launchers after typecheck", () => {
  const scripts = packageJson.scripts as Record<string, string>;
  assert.equal(scripts.lint, "node scripts/lint.ts");
  assert.equal(scripts.duplication, "node scripts/duplication-gate.ts");
  const steps = scripts["release:check"]!.split(/\s*&&\s*/u);
  const typecheck = steps.indexOf("npm run typecheck");
  assert.notEqual(typecheck, -1);
  assert.deepEqual(steps.slice(typecheck + 1, typecheck + 3), ["npm run lint", "npm run duplication"]);
});
