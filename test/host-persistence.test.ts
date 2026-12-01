/** Exercise the registered Jira workflows inside a real host SDK invocation. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import https from "node:https";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import test from "node:test";
import { generate } from "selfsigned";
import { PmClient, commitItemMutations, createExtensionCommandSdk, decodePmTableRows, type PmEncodedTableRows, type PmTableCellEncoding, WorkspaceTransactionInterruptedError, getHistoryPath, readHistoryEntries, readWorkspaceTransaction } from "@unbrained/pm-cli/sdk";
import { decodeToon } from "@unbrained/pm-cli/sdk/testing";
import { readPmItems, runImport } from "../index.ts";
import { bindJiraHostInvocation } from "../persistence.ts";

process.env.PM_TELEMETRY_DISABLED = "1";
process.env.PM_SENTRY_DISABLED = "1";

test("registered Jira workflows retain the active workspace and author", async t => {
  const cwd = await mkdtemp(join(tmpdir(), "jira-host-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const pmRoot = join(cwd, "tracker");
  const author = "invocation-fixture";
  const client = new PmClient({ cwd, pmRoot, author });
  await client.init("fixture");
  // Load this checkout's implementation inside the host, with a working
  // directory distinct from the tracker, exactly as an embedded consumer does.
  const pkg = join(pmRoot, "extensions", "pm-jira");
  await mkdir(pkg, { recursive: true });
  const manifest = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8"));
  await writeFile(join(pkg, "manifest.json"), JSON.stringify({ ...manifest, entry: "index.mjs" }));
  await writeFile(join(pkg, "index.mjs"), `export { default } from ${JSON.stringify(new URL("../index.ts", import.meta.url).href)};`);

  const { cert, private: key } = await generate([{ name: "commonName", value: "localhost" }], {
    keyType: "ec", extensions: [{ name: "subjectAltName", altNames: [{ type: 7, ip: "127.0.0.1" }] }],
  });
  const previousCa = https.globalAgent.options.ca;
  https.globalAgent.options.ca = cert;
  t.after(() => { https.globalAgent.options.ca = previousCa; });
  let issueKeys: string[] = [];
  let expectedAuth: string | undefined;
  let requests = 0;
  const server = https.createServer({ cert, key }, (req, res) => {
    requests++;
    const matches = req.method === "GET" && new URL(req.url!, "https://localhost").pathname === "/rest/api/3/search/jql";
    if (!matches || (expectedAuth && req.headers.authorization !== expectedAuth)) {
      res.writeHead(401);
      res.end();
      return;
    }
    res.setHeader("Connection", "close");
    res.end(JSON.stringify({ isLast: true, issues: issueKeys.map(key => ({ key, fields: {
      summary: "Nested dispatch", status: { name: "In Progress", statusCategory: { key: "indeterminate" } },
      description: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Body" }] }] },
    } })) }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>(done => server.close(() => done())));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const host = `https://127.0.0.1:${address.port}`;
  const credentials = { JIRA_EMAIL: "fixture@example.invalid", JIRA_API_TOKEN: "synthetic" };
  for (const [name, value] of Object.entries(credentials)) {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
  }

  for (const [i, command] of ["jira sync", "jira import", "jira-sync import", "jira import", "jira sync"].entries()) {
    const atomic = i >= 3;
    await t.test(`${command} (${atomic ? "atomic" : "ordinary"})`, async () => {
      const issueKey = `ONE-${i + 1}`;
      issueKeys = [issueKey];
      const options = { project: "ONE", host, atomic };
      const receipt = await client.run(command, { options }) as { imported: number; transactionId?: string };
      assert.equal(receipt.imported, 1);
      const row = (await client.listAllComplete({ includeBody: true })).items.find(item => item.title.includes(issueKey));
      assert.ok(row);
      assert.equal(row.status, "in_progress");
      assert.equal(row.body, "Body");
      assert.equal(row.author, author);
      assert.equal((await readHistoryEntries(getHistoryPath(pmRoot, row.id), row.id))[0]!.author, author);
      if (atomic) {
        assert.match(row.id, /^fixture-jira-tx-/);
        assert.equal((await readWorkspaceTransaction(pmRoot, receipt.transactionId!))!.author, author);
      }
      const repeat = await client.run(command, { options }) as { imported: number };
      assert.equal(repeat.imported, 0);
    });
  }

  await t.test("the legacy importer commits and replays one batch using config credentials", async () => {
    const email = "config@example.invalid";
    const token = "synthetic-config";
    expectedAuth = `Basic ${Buffer.from(`${email}:${token}`).toString("base64")}`;
    try {
      for (const [i, atomic] of [true, "true", "1", "yes"].entries()) {
        issueKeys = [`BATCH-${i * 2 + 1}`, `BATCH-${i * 2 + 2}`];
        const options = { project: "ONE", JIRA_BASE_URL: host, JIRA_EMAIL: email, JIRA_API_TOKEN: token, atomic };
        const receipt = await client.run("jira-sync import", { options }) as { imported: number; atomic?: boolean; transactionId?: string };
        assert.equal(receipt.imported, 2);
        assert.equal(receipt.atomic, true);
        assert.ok(receipt.transactionId);
        const journal = await readWorkspaceTransaction(pmRoot, receipt.transactionId);
        assert.equal(journal?.status, "committed");
        assert.equal(journal.author, author);
        assert.equal(journal.completedStepIds.length, issueKeys.length);
        const items = (await client.listAllComplete()).items;
        const imported = items.filter(row => issueKeys.some(key => row.title.startsWith(`[${key}]`)));
        assert.equal(imported.length, 2);
        assert.ok(imported.every(row => row.id.startsWith("fixture-jira-tx-") && row.author === author));
        const replay = await client.run("jira-sync import", { options }) as { imported: number; transactionId?: string };
        assert.equal(replay.imported, 0);
        assert.equal(replay.transactionId, receipt.transactionId);
      }
    } finally {
      expectedAuth = undefined;
    }
  });

  await t.test("the legacy importer previews its configured host without fetching or writing", async () => {
    const before = await client.listAllComplete({ includeBody: true });
    const sent = requests;
    issueKeys = ["PREVIEW-1"];
    for (const flag of ["dry-run", "dryRun"]) {
      const result = await client.run("jira-sync import", {
        options: { project: "ONE", JIRA_BASE_URL: host, [flag]: true },
      }) as { dryRun: boolean; request: { url: string } };
      assert.equal(result.dryRun, true);
      assert.equal(new URL(result.request.url).origin, host);
    }
    assert.equal(requests, sent);
    assert.deepEqual((await client.listAllComplete({ includeBody: true })).items, before.items);
  });

  await t.test("export agrees through nested SDK dispatch and CLI JSON and TOON", async () => {
    const options = { project: "ONE", "dry-run": true };
    const plan = await client.run("jira export", { options });
    const args = ["--no-install", "pm", "--path", pmRoot, "jira", "export", "--project", "ONE", "--dry-run"];
    const cli = (extra: string[]) => execFileSync("npx", [...args, ...extra], { encoding: "utf8" });
    assert.deepEqual(JSON.parse(cli(["--json"])), plan);
    const toon = decodeToon(cli([])) as unknown as {
      plan: { entries: PmEncodedTableRows["rows"]; entries_encoding: PmTableCellEncoding };
    };
    const { entries, entries_encoding, ...metadata } = toon.plan;
    assert.deepEqual({ ...toon, plan: { ...metadata, entries: decodePmTableRows({ rows: entries, encoding: entries_encoding }) } }, plan);
  });
});

test("bindings honor client identity and older hosts retain filesystem persistence", async t => {
  const pmRoot = await mkdtemp(join(tmpdir(), "jira-legacy-host-"));
  t.after(() => rm(pmRoot, { recursive: true, force: true }));
  const client = new PmClient({ pmRoot, noExtensions: true });
  await client.init("legacy");
  const global = { json: true, noPager: true, quiet: true };
  const target = bindJiraHostInvocation({ pm_root: pmRoot, global: { ...global, author: "legacy-author" } });
  assert.equal(target.hostClient, undefined);
  await target.create({ title: "Existing item" });
  assert.equal((await readPmItems(target))[0]!.title, "Existing item");
  assert.equal((await client.listAllComplete()).items[0]!.author, "legacy-author");

  const options = { project: "ONE", host: "https://example.invalid" };
  const issues = [{ key: "ONE-1", fields: { summary: "Atomic", status: { name: "To Do", statusCategory: { key: "new" } } } }];
  const atomic = { atomic: true, issues };
  const legacy = await runImport(options, target, atomic);
  assert.ok("transactionId" in legacy && legacy.transactionId);
  assert.equal((await readWorkspaceTransaction(pmRoot, legacy.transactionId))!.author, "legacy-author");

  const override = await runImport(options, target, {
    atomic: true, atomicAuthor: "standalone-author", issues: [{ ...issues[0]!, key: "OLD-1" }],
  });
  assert.ok("transactionId" in override && override.transactionId);
  assert.equal((await readWorkspaceTransaction(pmRoot, override.transactionId))!.author, "standalone-author");
  const existingCount = (await readPmItems(target)).length;

  const actor = "bound-client";
  const hostClient = new PmClient({ pmRoot, author: actor, noExtensions: true });
  const sdk = createExtensionCommandSdk(pmRoot, hostClient);
  const coordinates = { pm_root: pmRoot, global, sdk };
  const relativeHost = bindJiraHostInvocation({ ...coordinates, pm_root: relative(process.cwd(), pmRoot) });
  assert.equal(relativeHost.pmRoot, pmRoot);
  assert.equal(relativeHost.hostClient, undefined);
  const invocation = bindJiraHostInvocation(coordinates);
  issues[0]!.key = "ONE-2";
  await assert.rejects(runImport(options, invocation, { ...atomic, atomicAuthor: actor }), /Cannot verify atomicAuthor.*omit.*atomicAuthor/i);
  const declared = bindJiraHostInvocation({ ...coordinates, global: { ...global, author: actor } });
  await assert.rejects(runImport(options, declared, { ...atomic, atomicAuthor: "other-author" }), /conflicts with the invoking host/);
  assert.equal((await readPmItems(target)).length, existingCount);
  const receipt = await runImport(options, invocation, atomic);
  assert.ok("transactionId" in receipt && receipt.transactionId);
  assert.equal((await readWorkspaceTransaction(pmRoot, receipt.transactionId))!.author, actor);
  const replay = await runImport(options, declared, { ...atomic, atomicAuthor: ` ${actor} ` });
  assert.ok("imported" in replay && replay.imported === 0);

  // An explicitly selected coordinator owns its author, even in a host binding.
  const explicit = await runImport(options, declared, {
    atomic: true, atomicAuthor: "coordinator-actor", commitItemMutations,
    issues: [{ ...issues[0]!, key: "CUSTOM-1" }],
  });
  assert.ok("transactionId" in explicit && explicit.transactionId);
  assert.equal((await readWorkspaceTransaction(pmRoot, explicit.transactionId))!.author, "coordinator-actor");

  const interrupted = ["ONE-3", "ONE-4"].map(key => ({ ...issues[0]!, key }));
  await assert.rejects(runImport(options, invocation, { atomic: true, issues: interrupted,
    commitItemMutations: ({ transactionId, mutations, createCompensation }) =>
      hostClient.commitItemMutations({ transactionId, mutations, createCompensation, onTransition(step) {
        if (step.transition === "step_applied") throw new WorkspaceTransactionInterruptedError("fixture interruption");
      } }),
  }), /Retry the same input to resume/);
  const resumed = await runImport(options, invocation, { atomic: true, issues: interrupted });
  assert.ok("imported" in resumed && resumed.imported === 1);
  const rows = (await client.listAllComplete()).items.filter(row => /ONE-[34]/.test(row.title));
  assert.equal(rows.length, 2);
  assert.ok(rows.every(row => row.author === actor));

  // The earlier filesystem importer wrote its journal as pm-jira. Resume that
  // journal through the new host client without duplicating its first create.
  const priorIssues = ["ONE-5", "ONE-6"].map(key => ({ ...issues[0]!, key }));
  await assert.rejects(runImport(options, pmRoot, { atomic: true, issues: priorIssues,
    commitItemMutations: batch => commitItemMutations({ ...batch, onTransition(step) {
      if (step.transition === "step_applied") throw new WorkspaceTransactionInterruptedError("old journal");
    } }),
  }), /Retry the same input to resume/);
  const oldJournal = await runImport(options, invocation, { atomic: true, issues: priorIssues });
  assert.ok("imported" in oldJournal && oldJournal.imported === 1 && oldJournal.transactionId);
  assert.equal((await readWorkspaceTransaction(pmRoot, oldJournal.transactionId))!.author, "pm-jira");
  const restored = (await client.listAllComplete()).items.filter(row => /ONE-[56]/.test(row.title));
  assert.equal(restored.length, 2);
});
