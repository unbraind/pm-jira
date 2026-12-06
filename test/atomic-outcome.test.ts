/** Recovery diagnostics must describe observed outcomes, not presumed rollback. */
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PmClient, commitItemMutations, readWorkspaceTransaction, normalizeItemId, WorkspaceTransactionInterruptedError } from "@unbrained/pm-cli/sdk";
import { buildAtomicCreateMutation, buildJql, deriveAtomicTransactionId, importJiraAtomic, issueToItem, readPmItems, runImport, type JiraIssue } from "../index.ts";

/** Use real SDK initialization without Git or a CLI subprocess. */
async function tracker() {
  const root = await mkdtemp(join(tmpdir(), "jira-outcome-"));
  await new PmClient({ pmRoot: root, cwd: root, noExtensions: true }).init("fixture");
  return root;
}

/** Build a deterministic synthetic batch. */
function issues(summary = "Original"): JiraIssue[] {
  return [1, 2].map(n => ({ key: `ONE-${n}`, fields: { summary, status: { name: "To Do", statusCategory: { key: "new" } } } }));
}
const options = { project: "ONE", host: "https://example.invalid" };

test("interruption reports resumable retained work, then retries the real SDK journal", async t => {
  const root = await tracker();
  t.after(() => rm(root, { recursive: true, force: true }));
  await assert.rejects(() => runImport(options, root, { atomic: true, issues: issues(),
    commitItemMutations: params => commitItemMutations({ ...params, onTransition(context) {
      if (context.transition === "step_applied") throw new WorkspaceTransactionInterruptedError("Synthetic boundary");
    } }),
  }), error => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /interrupted.*Retry the same input to resume/s);
    assert.doesNotMatch(error.message, /was rolled back|no committed items|every applied create was compensated/);
    return true;
  });
  assert.equal((await readPmItems(root)).length, 1);
  const resumed = await runImport(options, root, { atomic: true, issues: issues() });
  assert.ok("imported" in resumed);
  assert.equal(resumed.imported, 1);
  assert.equal((await readPmItems(root)).length, 2);
});

test("changed Jira input after a completed batch keeps current fields and references", async t => {
  const root = await tracker();
  t.after(() => rm(root, { recursive: true, force: true }));
  const client = new PmClient({ pmRoot: root, cwd: root, noExtensions: true });
  const first = await runImport(options, root, { atomic: true, issues: issues() });
  assert.ok("imported" in first && first.transactionId);
  const local = (await readPmItems(root)).find(item => item.title?.startsWith("[ONE-1]"))!;
  const parent = await client.create({ id: "fixture-parent", title: "Local parent", type: "Epic" });
  await client.update(local.id!, { title: "Locally edited", body: "Local body", status: "in_progress",
    priority: 1, tags: "local", parent: parent.item.id });
  const before = (await client.get(local.id!, { full: true })).item;
  assert.equal(before.parent, parent.item.id);
  const receipt = await readWorkspaceTransaction(root, first.transactionId);

  const changed = await runImport(options, root, { atomic: true, issues: issues("Changed") });
  assert.ok("imported" in changed);
  assert.equal(changed.imported, 0);
  assert.equal(changed.transactionId, first.transactionId);
  assert.deepEqual((await client.get(local.id!, { full: true })).item, before);
  assert.deepEqual(await readWorkspaceTransaction(root, first.transactionId), receipt);
});

test("interrupted plan rejects changed input and resumes without overwriting local edits", async t => {
  const root = await tracker();
  t.after(() => rm(root, { recursive: true, force: true }));
  const client = new PmClient({ pmRoot: root, cwd: root, noExtensions: true });
  await assert.rejects(() => runImport(options, root, { atomic: true, issues: issues(),
    commitItemMutations: params => commitItemMutations({ ...params, onTransition(context) {
      if (context.transition === "step_recorded") throw new WorkspaceTransactionInterruptedError("Recorded boundary");
    } }),
  }), /Recorded boundary/);
  const local = (await readPmItems(root))[0]!;
  await client.update(local.id!, { body: "Preserve local work", status: "in_progress" });
  const before = (await client.get(local.id!, { full: true })).item;
  await assert.rejects(() => runImport(options, root, { atomic: true, issues: issues("Changed") }), error => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /rollback is not confirmed.*journal does not match the supplied plan/s);
    return true;
  });
  assert.equal((await readPmItems(root)).length, 1);
  assert.deepEqual((await client.get(local.id!, { full: true })).item, before);
  const resumed = await runImport(options, root, { atomic: true, issues: issues() });
  assert.ok("imported" in resumed && resumed.imported === 1);
  assert.deepEqual((await client.get(local.id!, { full: true })).item, before);
});

test("same Jira keys from a second site receive a distinct resumable batch", async t => {
  const root = await tracker();
  t.after(() => rm(root, { recursive: true, force: true }));
  const first = await runImport(options, root, { atomic: true, issues: issues() });
  assert.ok("imported" in first && first.transactionId);
  const other = { ...options, host: "https://second.invalid" };
  await assert.rejects(() => runImport(other, root, { atomic: true, issues: issues("Second site"),
    commitItemMutations: params => commitItemMutations({ ...params, onTransition(context) {
      if (context.transition === "step_applied") throw new WorkspaceTransactionInterruptedError("Second site boundary");
    } }),
  }), /Second site boundary/);
  const second = await runImport(other, root, { atomic: true, issues: issues("Second site") });
  assert.ok("imported" in second && second.transactionId);
  assert.equal(second.imported, 1);
  assert.notEqual(second.transactionId, first.transactionId);
  const repeated = await runImport(other, root, { atomic: true, issues: issues("Changed again") });
  assert.ok("imported" in repeated);
  assert.equal(repeated.transactionId, second.transactionId);
  assert.equal(repeated.imported, 0);
  const rows = await readPmItems(root);
  assert.equal(rows.filter(row => row.description?.includes(options.host)).length, 2);
  assert.equal(rows.filter(row => row.description?.includes(other.host)).length, 2);
});

test("deleted targets settle only the original Jira site recorded in SDK history", async t => {
  const root = await tracker();
  t.after(() => rm(root, { recursive: true, force: true }));
  const client = new PmClient({ pmRoot: root, cwd: root, noExtensions: true });
  const first = await runImport(options, root, { atomic: true, issues: issues() });
  assert.ok("imported" in first && first.transactionId);
  for (const row of await readPmItems(root)) await client.delete(row.id!, { force: true });
  assert.deepEqual(await readPmItems(root), []);

  const originalRetry = await runImport(options, root, { atomic: true, issues: issues("Changed") });
  assert.ok("imported" in originalRetry);
  assert.equal(originalRetry.imported, 0);
  assert.equal(originalRetry.transactionId, first.transactionId);
  assert.deepEqual(await readPmItems(root), []);

  const other = { ...options, host: "https://second.invalid" };
  const imported = await runImport(other, root, { atomic: true, issues: issues("Second site") });
  assert.ok("imported" in imported && imported.transactionId);
  assert.equal(imported.imported, 2);
  assert.notEqual(imported.transactionId, first.transactionId);
  assert.ok((await readPmItems(root)).every(row => row.description?.includes(other.host)));
  const repeated = await runImport(other, root, { atomic: true, issues: issues() });
  assert.ok("imported" in repeated);
  assert.equal(repeated.transactionId, imported.transactionId);
  assert.equal(repeated.imported, 0);
});

test("a completed receipt with no historical Jira provenance cannot settle a new import", async t => {
  const root = await tracker();
  t.after(() => rm(root, { recursive: true, force: true }));
  const selected = issues().slice(0, 1);
  const tx = deriveAtomicTransactionId(buildJql({ project: "ONE" }), selected.map(issue => issue.key));
  const issue = selected[0]!;
  const target = buildAtomicCreateMutation(issueToItem(issue, options.host), issue.key, tx, "fixture-", normalizeItemId);
  await commitItemMutations({ pmRoot: root, transactionId: tx, author: "local",
    mutations: [{ ...target, options: { title: "Not a Jira item" } }] });
  const before = await readPmItems(root);
  await assert.rejects(() => runImport(options, root, { atomic: true, issues: selected }), /history has no original Jira identity/);
  assert.deepEqual(await readPmItems(root), before);
});

test("a foreign occupant at a future target ID is refused before a journal or history write", async t => {
  const root = await tracker();
  t.after(() => rm(root, { recursive: true, force: true }));
  const client = new PmClient({ pmRoot: root, cwd: root, noExtensions: true });
  const selected = issues();
  const tx = deriveAtomicTransactionId(buildJql({ project: "ONE" }), selected.map(issue => issue.key));
  const occupant = buildAtomicCreateMutation(issueToItem(selected[0]!, options.host), "ONE-1", tx, "fixture-", normalizeItemId);
  await client.create({ id: occupant.id, title: "Foreign item", body: "Keep it" });
  const before = (await client.get(occupant.id, { full: true })).item;
  await assert.rejects(() => runImport(options, root, { atomic: true, issues: selected }), /planned item ID is occupied/);
  assert.equal(await readWorkspaceTransaction(root, tx), undefined);
  assert.equal((await readPmItems(root)).length, 1);
  assert.deepEqual((await client.get(occupant.id, { full: true })).item, before);
});


test("interrupted retry refuses a foreign item claiming a step the original transaction never started", async t => {
  const root = await tracker();
  t.after(() => rm(root, { recursive: true, force: true }));
  const client = new PmClient({ pmRoot: root, cwd: root, noExtensions: true });
  const selected = issues();
  const tx = deriveAtomicTransactionId(buildJql({ project: "ONE" }), selected.map(issue => issue.key));
  await assert.rejects(() => runImport(options, root, { atomic: true, issues: selected,
    commitItemMutations: batch => commitItemMutations({ ...batch, onTransition(event) {
      if (event.transition === "step_recorded") throw new WorkspaceTransactionInterruptedError("Ownership boundary");
    } }),
  }), /Ownership boundary/);
  const remote = issueToItem(selected[1]!, options.host);
  const target = buildAtomicCreateMutation(remote, selected[1]!.key, tx, "fixture-", normalizeItemId);
  await client.create({ id: target.id, title: "Not created by the batch", description: remote.description, body: "Foreign" });
  const before = await readPmItems(root);
  const journal = await readWorkspaceTransaction(root, tx);
  await assert.rejects(() => runImport(options, root, { atomic: true, issues: selected }), /plan never started/);
  assert.deepEqual(await readPmItems(root), before);
  assert.deepEqual(await readWorkspaceTransaction(root, tx), journal);
});

test("recovery reports a changed target revision without overwriting an intervening local edit", async t => {
  const root = await tracker();
  t.after(() => rm(root, { recursive: true, force: true }));
  const client = new PmClient({ pmRoot: root, cwd: root, noExtensions: true });
  await assert.rejects(() => runImport(options, root, { atomic: true, issues: issues(),
    commitItemMutations: batch => commitItemMutations({ ...batch, onTransition(event) {
      if (event.transition === "step_recorded") throw new WorkspaceTransactionInterruptedError("Revision boundary");
    } }),
  }), /Revision boundary/);
  const first = (await readPmItems(root))[0]!;
  await assert.rejects(() => runImport(options, root, { atomic: true, issues: issues(),
    commitItemMutations: batch => commitItemMutations({ ...batch, async onTransition(event) {
      await batch.onTransition?.(event);
      if (event.transition === "committing") await client.update(first.id!, { body: "Concurrent local edit" });
    } }),
  }), /committed, but target readback changed/);
  const rows = await readPmItems(root);
  assert.equal(rows.length, 2);
  assert.equal(rows.find(row => row.id === first.id)?.body, "Concurrent local edit");
});


test("concurrent identical attempts acknowledge only the creates each SDK run advanced", async t => {
  const root = await tracker();
  t.after(() => rm(root, { recursive: true, force: true }));
  let arrivals = 0;
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  const results = await Promise.all([1, 2].map(() => runImport(options, root, { atomic: true, issues: issues(),
    commitItemMutations: async batch => {
      if (++arrivals === 2) release();
      await ready;
      return commitItemMutations(batch);
    },
  })));
  const imports = results.map(result => {
    assert.ok("imported" in result);
    return result.imported;
  });
  assert.deepEqual(imports.sort(), [0, 2]);
  assert.equal((await readPmItems(root)).length, 2);
});


test("retry refuses when a recorded target has lost its Jira identity", async t => {
  const root = await tracker();
  t.after(() => rm(root, { recursive: true, force: true }));
  const client = new PmClient({ pmRoot: root, cwd: root, noExtensions: true });
  const selected = issues();
  const tx = deriveAtomicTransactionId(buildJql({ project: "ONE" }), selected.map(issue => issue.key));
  await assert.rejects(() => runImport(options, root, { atomic: true, issues: selected,
    commitItemMutations: batch => commitItemMutations({ ...batch, onTransition(event) {
      if (event.transition === "step_recorded") throw new WorkspaceTransactionInterruptedError("Identity boundary");
    } }),
  }), /Identity boundary/);
  const target = (await readPmItems(root))[0]!;
  await client.update(target.id!, { description: "Local provenance replacement" });
  const before = await readPmItems(root);
  const journal = await readWorkspaceTransaction(root, tx);
  await assert.rejects(() => runImport(options, root, { atomic: true, issues: selected }), /recorded target is missing or its Jira identity changed/);
  assert.deepEqual(await readPmItems(root), before);
  assert.deepEqual(await readWorkspaceTransaction(root, tx), journal);
  await client.delete(target.id!, { force: true });
  await assert.rejects(() => runImport(options, root, { atomic: true, issues: selected }), /recorded target is missing or its Jira identity changed/);
  assert.deepEqual(await readWorkspaceTransaction(root, tx), journal);
});

test("a prepared plan cannot claim Jira identities written under unrelated local IDs", async t => {
  const root = await tracker();
  t.after(() => rm(root, { recursive: true, force: true }));
  const client = new PmClient({ pmRoot: root, cwd: root, noExtensions: true });
  const selected = issues();
  await assert.rejects(() => runImport(options, root, { atomic: true, issues: selected,
    commitItemMutations: batch => commitItemMutations({ ...batch, onTransition(event) {
      if (event.transition === "prepared") throw new WorkspaceTransactionInterruptedError("Prepared boundary");
    } }),
  }), /Prepared boundary/);
  for (const issue of selected) {
    await client.create({ title: "Existing local item", description: issueToItem(issue, options.host).description });
  }
  const before = await readPmItems(root);
  await assert.rejects(() => runImport(options, root, { atomic: true, issues: selected }), /no eligible targets remain/);
  assert.deepEqual(await readPmItems(root), before);
});

test("an SDK acknowledgement for a different transaction does not certify the requested batch", async t => {
  const root = await tracker();
  t.after(() => rm(root, { recursive: true, force: true }));
  const tx = "other-transaction";
  await assert.rejects(() => runImport(options, root, { atomic: true, issues: issues(),
    commitItemMutations: batch => commitItemMutations({ ...batch, transactionId: tx }),
  }), /acknowledgement has no committed journal receipt/);
  assert.equal((await readWorkspaceTransaction(root, tx))?.status, "committed");
});


test("retry does not submit started targets under another step's position", async t => {
  const root = await tracker();
  t.after(() => rm(root, { recursive: true, force: true }));
  const selected = issues();
  let recorded = 0;
  await assert.rejects(() => runImport(options, root, { atomic: true, issues: selected,
    commitItemMutations: batch => commitItemMutations({ ...batch, onTransition(event) {
      if (event.transition === "step_recorded" && ++recorded === 2) throw new WorkspaceTransactionInterruptedError("Position boundary");
    } }),
  }), /Position boundary/);
  const before = await readPmItems(root);
  await assert.rejects(() => runImport(options, root, { atomic: true, issues: [...selected].reverse() }), /target does not match its recorded step/);
  assert.deepEqual(await readPmItems(root), before);
  const resumed = await runImport(options, root, { atomic: true, issues: selected });
  assert.ok("imported" in resumed && resumed.imported === 0);
});

test("post-commit readback does not count an occupant the coordinator adopted without starting a create", async t => {
  const root = await tracker();
  t.after(() => rm(root, { recursive: true, force: true }));
  const client = new PmClient({ pmRoot: root, cwd: root, noExtensions: true });
  const selected = issues().slice(0, 1);
  let foreignId: string | undefined;
  await assert.rejects(() => runImport(options, root, { atomic: true, issues: selected,
    commitItemMutations: async batch => {
      foreignId = batch.mutations[0]!.id;
      await client.create({ id: foreignId, title: "Concurrent local item", description: issueToItem(selected[0]!, options.host).description });
      return commitItemMutations(batch);
    },
  }), /committed, but target readback changed/);
  assert.ok(foreignId);
  assert.equal((await client.get(foreignId)).item.title, "Concurrent local item");
  assert.equal((await readPmItems(root)).length, 1);
});


/** Snapshot durable native state to prove validation precedes every tracker write. */
async function snapshot(root: string): Promise<Map<string, string>> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const result = new Map<string, string>();
  for (const entry of entries) if (entry.isFile()) {
    const path = join(entry.parentPath, entry.name);
    result.set(path.slice(root.length + 1), await readFile(path, "utf8"));
  }
  return result;
}

for (const scenario of [
  { name: "empty batch", empty: true, controls: {} },
  { name: "blank author", empty: false, controls: { atomicAuthor: " \t " } },
  { name: "invalid transaction identity", empty: false, controls: { atomicTransactionId: "invalid/id" } },
]) test(`pre-commit ${scenario.name} refusal gives no journal recovery advice`, async t => {
  const root = await tracker();
  t.after(() => rm(root, { recursive: true, force: true }));
  const before = await snapshot(root);
  const selected = scenario.empty ? [] : issues().map(issue => ({ issue, item: issueToItem(issue, options.host) }));
  await assert.rejects(() => importJiraAtomic(root, "project = ONE", selected, scenario.controls), error => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /Atomic Jira import validation failed/);
    assert.doesNotMatch(error.message, /journal|rollback|Retry the same input|Transaction id:/);
    assert.equal(Reflect.get(error, "exitCode"), 2);
    return true;
  });
  assert.deepEqual(await snapshot(root), before);
  assert.deepEqual(await readPmItems(root), []);
  // Valid padded controls retain the existing item-ID derivation and SDK normalization.
  const fetched = issues();
  const validSelected = fetched.map(issue => ({ issue, item: issueToItem(issue, options.host) }));
  const first = await importJiraAtomic(root, "project = ONE", validSelected,
    { atomicAuthor: "  fixture café  ", atomicTransactionId: "  valid-identity  " });
  assert.equal(first.created, 2);
  assert.equal(first.transactionId, "  valid-identity  ");
  assert.equal((await readWorkspaceTransaction(root, "valid-identity"))!.transactionId, "valid-identity");
  const journal = await readWorkspaceTransaction(root, first.transactionId);
  assert.equal(journal!.author, "fixture café");
  const committed = await snapshot(root);
  const replay = await importJiraAtomic(root, "project = ONE", validSelected,
    { atomicAuthor: "  fixture café  ", atomicTransactionId: "  valid-identity  " });
  assert.equal(replay.transactionId, first.transactionId);
  assert.deepEqual(await snapshot(root), committed);
  assert.equal((await readPmItems(root)).length, 2);
});
