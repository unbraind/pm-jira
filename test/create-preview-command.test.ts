/** Real command rendering and immutable no-git SDK state verification. */
import { requiredTeamContract } from "./support/create-contract.ts";
import { PM_BIN, initFixture, installFixturePackage, isolatedFixtureEnv, jiraHarness, readFixtureItems, scratchDir, useFixtureCredentials } from "./support/runtime.ts";
import assert from "node:assert/strict";
import test from "node:test";
import fs, { mkdirSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { PmClient, listAllComplete } from "@unbrained/pm-cli/sdk";
import extension from "../index.ts";
import { readCreateContract, runCreatePreview } from "../create-preview-command.ts";

test("bounded file adapter rejects missing, invalid, nonregular and oversized input", t => {
  const root = scratchDir(t, "create-files-");
  assert.equal(runCreatePreview({}, root).kind, "refused");
  for (const contract of ["", " ", false]) assert.throws(() => runCreatePreview({ contract }, root), /nonblank/);
  for (const file of ["missing", "."]) assert.equal(runCreatePreview({ contract: file }, root).kind, "refused");
  writeFileSync(join(root, "bad"), "{"); assert.equal(runCreatePreview({ contract: "bad" }, root).kind, "refused");
  writeFileSync(join(root, "big"), Buffer.alloc(1024 * 1024 + 1, 32)); assert.equal(runCreatePreview({ contract: "big" }, root).kind, "refused");
  writeFileSync(join(root, "good"), JSON.stringify(requiredTeamContract())); assert.equal(runCreatePreview({ contract: "good" }, root).kind, "incomplete");
  t.mock.method(fs, "readSync", () => { throw new Error("synthetic disk fault"); }); syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  assert.equal("kind" in readCreateContract(join(root, "good")), true);
});

test("registered SDK command uses semantic refusals", async () => {
  const ext = await jiraHarness(extension);
  ext.assertCommandContract({ command: "jira preview-create", flags: ["--contract"] });
  const result = await ext.runCommand({ command: "jira preview-create", pmRoot: ".", options: {} });
  assert.equal(result.exitCode, 2); assert.equal(result.errorCode, "invalid_input");
});

test("installed CLI produces JSON/TOON in a non-git tracker with no git executable", async t => {
  const root = scratchDir(t, "create-no-git-");
  const cli = PM_BIN;
  const env = isolatedFixtureEnv(root, "create-fixture");
  initFixture(root, env);
  installFixturePackage(root, env);
  const client = new PmClient({ pmRoot: root, cwd: root, author: "create-fixture", noExtensions: true });
  const parent = await client.create({ title: "Parent", type: "Epic", status: "open" });
  await client.create({ title: "Child", type: "Task", status: "open", parent: parent.item.id, body: "  Independent\r\nnotes  " });
  const before = await listAllComplete({ includeBody: true }, { pmRoot: root, cwd: root, noExtensions: true });
  const bin = join(root, "empty-bin"); mkdirSync(bin);
  for (const json of [true, false]) for (const ready of [true, false]) {
    const fixture = requiredTeamContract(); if (ready) Object.assign(fixture.answers, { customfield_1: { id: "1" } });
    writeFileSync(join(root, "create.json"), JSON.stringify(fixture));
    const result = spawnSync(process.execPath, [cli, "--path", root, "jira", "preview-create", "--contract", "create.json", ...(json ? ["--json"] : [])], { cwd: root, env: { ...env, PATH: bin }, encoding: "utf8" });
    assert.equal(result.status, ready ? 0 : 2, result.stdout + result.stderr);
    assert.match(result.stdout, ready ? /ready/ : /incomplete/);
    if (json) assert.equal((JSON.parse(result.stdout) as { posts: number }).posts, 0);
  }
  const large = requiredTeamContract();
  large.metadata.fields[0]!.allowedValues = Array.from({ length: 128 }, (_, index) => ({ id: `${index}-${"x".repeat(60)}` }));
  writeFileSync(join(root, "create.json"), JSON.stringify({ ...large, budget: 4096 }));
  for (const format of ["json", "toon"]) {
    const result = spawnSync(process.execPath, [cli, "--path", root, "jira", "preview-create", "--contract", "create.json", ...(format === "json" ? ["--json"] : [])], { cwd: root, env: { ...env, PATH: bin }, encoding: "utf8" });
    assert.equal(result.status, 2, result.stdout + result.stderr); assert.ok(Buffer.byteLength(result.stdout) <= 4096);
    if (format === "json") assert.ok((JSON.parse(result.stdout) as { page: { nextOffset: number } }).page.nextOffset > 0);
    else assert.match(result.stdout, /nextOffset/);
  }
  assert.deepEqual(await readFixtureItems(root), before.items);
});

test("registered export push reads the contract and refuses before any HTTP request", async t => {
  const root = scratchDir(t, "create-export-");
  initFixture(root);
  const client = new PmClient({ pmRoot: root, cwd: root, noExtensions: true });
  await client.create({ title: "Unanswered required team", type: "Task", status: "open" });
  const ext = await jiraHarness(extension);
  useFixtureCredentials(t);
  const contractFile = join(root, "create.json"); writeFileSync(contractFile, JSON.stringify(requiredTeamContract()));
  for (const file of [join(root, "missing"), contractFile]) {
    await assert.rejects(ext.runExporter({ exporter: "jira", pmRoot: root, options: { push: true, host: "https://example.invalid", project: "DEMO", "create-contract": file } }), /regular JSON|missing or invalid/);
  }
});
