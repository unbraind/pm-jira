/** The packed package, installed like a user installs it and run by the real pm CLI. */
import { PM_BIN, PM_SPAWN_OPTS, isolatedFixtureEnv, scratchDir } from "./support/runtime.ts";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

/** What `pm contracts --flags-only` reports about one option. */
interface Flag { flag: string; value_type: string; value_name?: string; description: string }

test("an installed package takes the options of the old importer and runs the README example", async t => {
  const root = scratchDir(t, "jira-installed-");
  const { JIRA_BASE_URL: _url, JIRA_EMAIL: _email, JIRA_API_TOKEN: _token, ...env } = isolatedFixtureEnv(root, "fixture");
  // The explicit root keeps a tracker that the environment names out of the test.
  const pm = (...args: string[]) => spawnSync(process.execPath, [PM_BIN, "--path", join(root, ".agents", "pm"), ...args], { ...PM_SPAWN_OPTS, cwd: root, env });
  // The shell that npm needs on Windows would split an argument at a space, so the folder is a setting.
  execFileSync("npm", ["pack", "--ignore-scripts"], { env: { ...env, npm_config_pack_destination: root }, stdio: "pipe", shell: process.platform === "win32" });
  const archive = readdirSync(root).find(name => name.endsWith(".tgz"))!;
  assert.equal(pm("init", "demo", "--defaults", "--agent-guidance", "skip").status, 0);
  const installed = pm("package", "install", join(root, archive), "--project");
  assert.equal(installed.status, 0, installed.stderr);

  await t.test("jira-sync import reads its options with a space and with =", () => {
    for (const args of [["--project", "DEMO", "--max-results", "7"], ["--project=DEMO", "--max-results=7"]]) {
      const preview = pm("jira-sync", "import", ...args, "--dry-run", "--json");
      assert.equal(preview.status, 0, preview.stderr);
      const { dryRun, project, maxResults } = JSON.parse(preview.stdout) as { dryRun: boolean; project: string; maxResults: number };
      assert.deepEqual({ dryRun, project, maxResults }, { dryRun: true, project: "DEMO", maxResults: 7 });
    }
    const unknown = pm("jira-sync", "import", "--project", "DEMO", "--atomci");
    assert.equal(unknown.status, 2);
    assert.match(unknown.stderr, /Unknown option '--atomci'/);
  });

  await t.test("jira-sync import shows the options of jira import, and no credentials in its help", () => {
    /** The options that pm reports for a command. */
    const declared = (command: string) => (JSON.parse(pm("contracts", "--command", command, "--flags-only", "--output-budget", "unbounded", "--json").stdout) as { command_flags: { flags: Flag[] }[] }).command_flags[0]!.flags;
    const shared = declared("jira import");
    const flags = declared("jira-sync import");
    assert.ok(shared.length > 0);
    assert.deepEqual(flags.filter(({ flag }) => !flag.startsWith("--jira_")), shared);
    const help = pm("jira-sync", "import", "--help").stdout;
    for (const { flag, value_type, description } of shared) assert.ok(help.includes(flag) && value_type && description, flag);
    assert.doesNotMatch(help, /jira_api_token/i);
  });

  await t.test("the create preview of the README finds its example", () => {
    const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
    const command = readme.match(/^pm jira preview-create --contract .*$/m)?.[0];
    assert.ok(command, "the README must show the preview");
    const preview = pm(...command.split(" ").slice(1));
    assert.equal(preview.status, 2);
    const { kind, counts } = JSON.parse(preview.stdout) as { kind: string; counts: { missing: number } };
    assert.deepEqual([kind, counts.missing], ["incomplete", 1]);
  });
});
