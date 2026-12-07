/** Recovery diagnostics must describe observed outcomes, not presumed rollback. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PmClient, appendHistoryEntry, commitItemMutations, commitWorkspaceTransaction, config, createExtensionCommandSdk, getHistoryPath, readHistoryEntries, readSettings, readWorkspaceTransaction, normalizeItemId, WorkspaceTransactionInterruptedError, type WorkspaceTransactionTransition } from "@unbrained/pm-cli/sdk";
import { buildAtomicCreateMutation, buildJql, deriveAtomicTransactionId, importJiraAtomic, issueToItem, readPmItems, runImport, type JiraIssue } from "../index.ts";
import { bindJiraHostInvocation, JiraPersistence } from "../persistence.ts";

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
    assert.match(error.message, /journal does not match the supplied plan/);
    assert.doesNotMatch(error.message, /rollback/);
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

for (const prefixChanged of [false, true]) test(`deleted targets settle only the original Jira site recorded in SDK history (prefix changed=${prefixChanged})`, async t => {
  const root = await tracker();
  t.after(() => rm(root, { recursive: true, force: true }));
  const client = new PmClient({ pmRoot: root, cwd: root, noExtensions: true });
  const first = await runImport(options, root, { atomic: true, issues: issues() });
  assert.ok("imported" in first && first.transactionId);
  for (const row of await readPmItems(root)) await client.delete(row.id!, { force: true });
  assert.deepEqual(await readPmItems(root), []);
  if (prefixChanged) {
    await config("project", "set", "id-prefix", "renamed-", {}, { pmRoot: root, cwd: root });
    assert.equal((await readSettings(root)).id_prefix, "renamed-");
  }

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

test("editing a Jira URL suppresses duplicates without reassigning the completed receipt", async t => {
  const root = await tracker();
  t.after(() => rm(root, { recursive: true, force: true }));
  const client = new PmClient({ pmRoot: root, cwd: root, noExtensions: true });
  const first = await runImport(options, root, { atomic: true, issues: issues() });
  assert.ok("imported" in first && first.transactionId);
  const other = { ...options, host: "https://second.invalid" };
  for (const row of await readPmItems(root)) {
    await client.update(row.id!, { description: row.description!.replace(options.host, other.host) });
  }
  const before = await readPmItems(root);
  const retry = await runImport(other, root, { atomic: true, issues: issues() });
  assert.ok("imported" in retry && retry.imported === 0);
  assert.equal(retry.transactionId, undefined);
  const original = await runImport(options, root, { atomic: true, issues: issues() });
  assert.ok("imported" in original && original.imported === 0);
  assert.equal(original.transactionId, first.transactionId);
  assert.deepEqual(await readPmItems(root), before);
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

test("an identical peer process can record a target before retry reads the SDK journal", async t => {
  const root = await tracker();
  t.after(() => rm(root, { recursive: true, force: true }));
  const selected = issues();
  let peerStarted = false;
  // Hold the first journal read while a separate importer writes a real SDK
  // checkpoint. Only the read order is controlled, not the SDK or its data.
  class ConcurrentPeer extends JiraPersistence {
    override async transaction(id: string) {
      if (!peerStarted) {
        peerStarted = true;
        const peer = spawnSync(process.execPath, ["--input-type=module", "-e", `
          import { commitItemMutations, WorkspaceTransactionInterruptedError } from "@unbrained/pm-cli/sdk";
          const [module, root, options, issues] = process.argv.slice(1);
          const { runImport } = await import(module);
          try {
            await runImport(JSON.parse(options), root, { atomic: true, issues: JSON.parse(issues),
              commitItemMutations: batch => commitItemMutations({ ...batch, onTransition(event) {
                if (event.transition === "step_recorded") throw new WorkspaceTransactionInterruptedError("Peer recorded its first create");
              } }),
            });
          } catch (error) {
            if (!error.message.includes("Peer recorded its first create")) throw error;
            process.exitCode = 73;
          }
        `, new URL("../index.ts", import.meta.url).href, root, JSON.stringify(options), JSON.stringify(selected)],
        { encoding: "utf8", timeout: 30_000 });
        assert.equal(peer.status, 73, peer.error?.message ?? peer.stderr);
        assert.equal((await readPmItems(root)).length, 1);
      }
      return super.transaction(id);
    }
  }
  const resumed = await runImport(options, new ConcurrentPeer(root), { atomic: true, issues: selected });
  assert.ok("imported" in resumed && resumed.transactionId);
  assert.equal(resumed.imported, 1);
  const receipt = await readWorkspaceTransaction(root, resumed.transactionId);
  assert.ok(receipt, "the resumed transaction left a durable receipt");
  assert.equal(receipt.status, "committed");
  assert.equal(receipt.completedStepIds.length, 2);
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


/** The SDK's observable boundaries, the durable phase at each stop, and retained item count. */
const boundaries = [
  ["prepared", "applying", 0],
  ["step_applied", "applying", 1],
  ["step_recorded", "applying", 1],
  ["committing", "applying", 2],
  ["committed", "committed", 2],
  ["compensating", "compensating", 1],
  ["step_compensating", "compensating", 1],
  ["step_compensated", "compensating", 0],
  ["compensated", "compensated", 0],
] as const satisfies readonly [WorkspaceTransactionTransition, string, number][];

for (const [boundary, phase, retained] of boundaries) {
  for (const retry of ["same order", "reordered", "different batch"] as const) {
    test(`journal matrix: ${boundary} / ${retry}`, async t => {
      const root = await tracker();
      t.after(() => rm(root, { recursive: true, force: true }));
      // Standalone SDK seeding deliberately supports an order that before
      // Jira's sorted submission could have been persisted by a legacy caller.
      const selected = issues().reverse();
      const tx = deriveAtomicTransactionId(buildJql({ project: "ONE" }), selected.map(issue => issue.key));
      let reached = false;
      await assert.rejects(() => commitItemMutations({
        pmRoot: root, author: "pm-jira", transactionId: tx, createCompensation: "delete",
        mutations: selected.map(issue => buildAtomicCreateMutation(issueToItem(issue, options.host), issue.key, tx, "fixture-", normalizeItemId)),
        onTransition(event) {
          if (event.transition === boundary) {
            reached = true;
            throw new WorkspaceTransactionInterruptedError(`Crash boundary ${boundary}`);
          }
          if (phase.startsWith("compensat") && event.transition === "step_recorded") throw new Error("Transient failure");
        },
      }));
      assert.ok(reached, `the real SDK emitted ${boundary}`);
      const journal = await readWorkspaceTransaction(root, tx);
      assert.equal(journal?.status, phase);
      const before = await readPmItems(root);
      assert.equal(before.length, retained);
      const fetched = retry === "different batch" ? issues("Changed mapped payload")
        : retry === "reordered" ? [...selected].reverse() : selected;
      const host = new PmClient({ pmRoot: root, cwd: root, author: "pm-jira", noExtensions: true });
      const binding = phase === "compensating" && retry === "same order"
        ? bindJiraHostInvocation({ pm_root: root, global: { author: "pm-jira" }, sdk: createExtensionCommandSdk(root, host) })
        : root;
      const run = () => runImport(options, binding, { atomic: true, issues: fetched });
      if (retry === "different batch" && phase !== "committed") {
        await assert.rejects(run, /journal does not match the supplied plan/);
        assert.deepEqual(await readWorkspaceTransaction(root, tx), journal);
        assert.deepEqual(await readPmItems(root), before);
      } else {
        const result = await run();
        assert.ok("imported" in result);
        assert.ok(result.transactionId);
        assert.equal(result.imported, phase.startsWith("compensat") ? 2 : 2 - retained);
        if (phase.startsWith("compensat")) {
          assert.notEqual(result.transactionId, tx);
          const retired = await readWorkspaceTransaction(root, tx);
          assert.equal(retired?.status, "abandoned");
          assert.equal(retired?.abandonment?.supersededBy, result.transactionId);
          const repeated = await run();
          assert.ok("imported" in repeated && repeated.imported === 0);
          assert.equal(repeated.transactionId, result.transactionId);
        } else {
          assert.equal(result.transactionId, tx);
        }
        assert.equal((await readWorkspaceTransaction(root, result.transactionId))?.status, "committed");
        const rows = await readPmItems(root);
        assert.equal(rows.length, 2);
        if (!phase.startsWith("compensat")) {
          for (const row of before) assert.deepEqual(rows.find(item => item.id === row.id), row);
        }
      }
    });
  }
}

test("recovery finishes SDK compensation after deletion but before its journal checkpoint", async t => {
  const root = await tracker();
  t.after(() => rm(root, { recursive: true, force: true }));
  const extension = join(root, "extensions", "crash-fixture");
  await mkdir(extension, { recursive: true });
  await writeFile(join(extension, "manifest.json"), JSON.stringify({
    name: "crash-fixture", version: "1.0.0", entry: "./index.mjs", capabilities: ["hooks"],
  }));
  await writeFile(join(extension, "index.mjs"), `
    export default {activate(api) { api.hooks.onWrite(event => {
      if (event.op === "delete") process.exit(73);
    }); }};
  `);
  const selected = issues();
  const tx = deriveAtomicTransactionId(buildJql({ project: "ONE" }), selected.map(issue => issue.key));
  const mutations = selected.map(issue => buildAtomicCreateMutation(issueToItem(issue, options.host), issue.key, tx, "fixture-", normalizeItemId));
  const processCrash = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { commitItemMutations, runWithActiveExtensions } from "@unbrained/pm-cli/sdk";
    const [pmRoot, transactionId, plan] = process.argv.slice(1);
    await runWithActiveExtensions({path: pmRoot, cwd: pmRoot}, () => commitItemMutations({
      pmRoot, transactionId, author: "pm-jira", mutations: JSON.parse(plan),
      createCompensation: "delete", lockTtlSeconds: 1,
      onTransition(event) {
        if (event.transition === "step_recorded") throw new Error("Transient failure");
      },
    }));
  `, root, tx, JSON.stringify(mutations)], { encoding: "utf8", timeout: 30000 });
  assert.equal(processCrash.status, 73, processCrash.error?.message ?? processCrash.stderr);
  const journal = await readWorkspaceTransaction(root, tx);
  assert.equal(journal?.status, "compensating");
  assert.equal(journal?.completedStepIds.length, 1, "the crash occurred before SDK journal cleanup");
  assert.deepEqual(await readPmItems(root), [], "the SDK delete was already durable");
  const result = await runImport(options, root, { atomic: true, issues: selected });
  assert.ok("imported" in result);
  assert.equal(result.imported, 2);
  assert.ok(result.transactionId);
  assert.notEqual(result.transactionId, tx);
  const retired = await readWorkspaceTransaction(root, tx);
  assert.equal(retired?.status, "abandoned");
  assert.equal(retired?.abandonment?.supersededBy, result.transactionId);
  assert.equal((await readWorkspaceTransaction(root, result.transactionId))?.status, "committed");
});

test("a later invocation can resume the durable successor without reviving old item IDs", async t => {
  const root = await tracker();
  t.after(() => rm(root, { recursive: true, force: true }));
  await assert.rejects(() => runImport(options, root, { atomic: true, issues: issues(),
    commitItemMutations: batch => commitItemMutations({ ...batch, onTransition(event) {
      if (event.transition === "step_recorded") throw new Error("Transient failure");
    } }),
  }), /Transient failure/);
  const old = deriveAtomicTransactionId(buildJql({ project: "ONE" }), issues().map(issue => issue.key));
  await assert.rejects(() => runImport(options, root, { atomic: true, issues: issues(),
    commitItemMutations: batch => commitItemMutations({ ...batch, onTransition(event) {
      if (event.transition === "prepared") throw new WorkspaceTransactionInterruptedError("Successor prepared");
    } }),
  }), /Successor prepared/);
  const retired = await readWorkspaceTransaction(root, old);
  assert.equal(retired?.status, "abandoned");
  const next = retired?.abandonment?.supersededBy;
  assert.ok(next);
  assert.equal((await readWorkspaceTransaction(root, next))?.status, "applying");
  const changed = () => runImport(options, root, { atomic: true, issues: issues("Changed batch") });
  await assert.rejects(changed, /journal does not match the supplied plan/);
  const recovered = await runImport(options, root, { atomic: true, issues: issues().reverse() });
  assert.ok("imported" in recovered);
  assert.equal(recovered.imported, 2);
  assert.equal(recovered.transactionId, next);
  assert.equal((await readWorkspaceTransaction(root, next))?.status, "committed");
  const settled = await changed();
  assert.ok("imported" in settled);
  assert.equal(settled.imported, 0);
  assert.equal(settled.transactionId, next);
});

test("non-Jira active and retired journals do not authorize a retry", async t => {
  const root = await tracker();
  t.after(() => rm(root, { recursive: true, force: true }));
  const selected = issues();
  const tx = deriveAtomicTransactionId(buildJql({ project: "ONE" }), selected.map(issue => issue.key));
  await assert.rejects(() => commitWorkspaceTransaction({ pmRoot: root, transactionId: tx, author: "local",
    steps: [{ id: "foreign-step", inspect: async () => ({ state: "pending" }), apply: async () => undefined,
      compensate: async () => {} }],
    onTransition() { throw new WorkspaceTransactionInterruptedError("Foreign prepared"); },
  }), /Foreign prepared/);
  await assert.rejects(() => runImport(options, root, { atomic: true, issues: selected }), /cannot certify the retained ordered SDK plan/);
  assert.deepEqual(await readPmItems(root), []);
  const owned = issues().slice(0, 1);
  const ownedTx = deriveAtomicTransactionId(buildJql({ project: "ONE" }), owned.map(issue => issue.key));
  await assert.rejects(() => runImport(options, root, { atomic: true, issues: owned,
    commitItemMutations: batch => commitItemMutations({ ...batch, onTransition() {
      throw new WorkspaceTransactionInterruptedError("Prepared for manual retirement");
    } }),
  }), /Prepared for manual retirement/);
  const client = new PmClient({ pmRoot: root, cwd: root, noExtensions: true });
  await client.itemTransactions.abandon(ownedTx, { reason: "Manual retirement" });
  await assert.rejects(() => runImport(options, root, { atomic: true, issues: owned }), /journal was abandoned/);
  assert.deepEqual(await readPmItems(root), []);
});

test("retry cannot add an issue previously excluded by a local Jira identity", async t => {
  const root = await tracker();
  t.after(() => rm(root, { recursive: true, force: true }));
  const client = new PmClient({ pmRoot: root, cwd: root, noExtensions: true });
  const selected = issues();
  const existing = await client.create({ title: "Existing local item",
    description: issueToItem(selected[0]!, options.host).description });
  const tx = deriveAtomicTransactionId(buildJql({ project: "ONE" }), selected.map(issue => issue.key));
  await assert.rejects(() => runImport(options, root, { atomic: true, issues: selected,
    commitItemMutations: batch => commitItemMutations({ ...batch, onTransition(event) {
      if (event.transition === "prepared") throw new WorkspaceTransactionInterruptedError("Subset prepared");
    } }),
  }), /Subset prepared/);
  const partial = await readWorkspaceTransaction(root, tx);
  assert.equal(partial?.stepIds.length, 1);
  await client.delete(existing.item.id, { force: true });
  await assert.rejects(() => runImport(options, root, { atomic: true, issues: selected }), /journal does not match the supplied plan/);
  assert.deepEqual(await readWorkspaceTransaction(root, tx), partial);
  assert.deepEqual(await readPmItems(root), []);
  await client.restore(existing.item.id, "1", { force: true });
  const recovered = await runImport(options, root, { atomic: true, issues: selected });
  assert.ok("imported" in recovered && recovered.imported === 1);
  assert.equal(recovered.transactionId, tx);
});

test("a contradictory recorded result does not authorize an occupied step", async t => {
  const source = await tracker();
  const root = await tracker();
  t.after(() => Promise.all([source, root].map(path => rm(path, { recursive: true, force: true }))));
  const selected = issues().slice(0, 1);
  const issue = selected[0]!;
  const tx = deriveAtomicTransactionId(buildJql({ project: "ONE" }), [issue.key]);
  const mutation = buildAtomicCreateMutation(issueToItem(issue, options.host), issue.key, tx, "fixture-", normalizeItemId);
  await assert.rejects(() => commitItemMutations({ pmRoot: source, author: "pm-jira", transactionId: tx,
    mutations: [mutation], createCompensation: "delete", onTransition() {
      throw new WorkspaceTransactionInterruptedError("Copied plan");
    },
  }), /Copied plan/);
  const seed = await readWorkspaceTransaction(source, tx);
  assert.ok(seed);
  const client = new PmClient({ pmRoot: root, noExtensions: true });
  await assert.rejects(() => commitWorkspaceTransaction({ pmRoot: root, author: "pm-jira", transactionId: tx,
    recoveryData: seed.recoveryData, steps: [{
      id: seed.stepIds[0]!, inspect: async () => ({ state: "pending" }), async apply() {
        await client.create({ ...mutation.options, id: mutation.id });
        return { op: "create", id: "fixture-foreign" };
      }, compensate: async () => {},
    }],
    onTransition(event) {
      if (event.transition === "step_recorded") throw new WorkspaceTransactionInterruptedError("Contradictory checkpoint");
    },
  }), /Contradictory checkpoint/);
  const before = await readPmItems(root);
  await assert.rejects(() => runImport(options, root, { atomic: true, issues: selected }), /does not match its recorded step/);
  assert.deepEqual(await readPmItems(root), before);
});

test("unverifiable compensation history is not treated as a missing item", async t => {
  const root = await tracker();
  t.after(() => rm(root, { recursive: true, force: true }));
  const selected = issues();
  const tx = deriveAtomicTransactionId(buildJql({ project: "ONE" }), selected.map(issue => issue.key));
  const target = buildAtomicCreateMutation(issueToItem(selected[0]!, options.host), selected[0]!.key, tx, "fixture-", normalizeItemId);
  await assert.rejects(() => runImport(options, root, { atomic: true, issues: selected,
    commitItemMutations: batch => commitItemMutations({ ...batch, onTransition(event) {
      if (event.transition === "step_recorded") throw new Error("Transient failure");
    } }),
  }), /Transient failure/);
  const before = await readWorkspaceTransaction(root, tx);
  const path = getHistoryPath(root, target.id);
  const first = (await readHistoryEntries(path, target.id))[0]!;
  // Use the real audit writer to create a discontinuity in this disposable history.
  await appendHistoryEntry(path, { ...first, op: "update", before_hash: first.after_hash });
  await assert.rejects(() => runImport(options, root, { atomic: true, issues: selected }), { message: "Cannot verify the SDK item audit history." });
  assert.deepEqual(await readWorkspaceTransaction(root, tx), before);
  assert.deepEqual(await readPmItems(root), []);
});

test("malformed retained create entries cannot become a retry plan", async t => {
  const root = await tracker();
  t.after(() => rm(root, { recursive: true, force: true }));
  const selected = issues();
  const tx = deriveAtomicTransactionId(buildJql({ project: "ONE" }), selected.map(issue => issue.key));
  await assert.rejects(() => commitWorkspaceTransaction({ pmRoot: root, transactionId: tx, author: "local",
    recoveryData: { kind: "item-mutations-v1", createCompensation: "delete", mutations: [null] },
    steps: [{ id: "foreign-step", inspect: async () => ({ state: "pending" }), apply: async () => undefined,
      compensate: async () => {} }],
    onTransition() { throw new WorkspaceTransactionInterruptedError("Malformed retained plan"); },
  }), /Malformed retained plan/);
  const original = await readWorkspaceTransaction(root, tx);
  await assert.rejects(() => runImport(options, root, { atomic: true, issues: selected }), /journal does not match the supplied plan/);
  assert.deepEqual(await readWorkspaceTransaction(root, tx), original);
  assert.deepEqual(await readPmItems(root), []);
});

for (const mimic of [false, true]) {
  test(`ordinary deletions during compensation are not re-created (copied audit message=${mimic})`, async t => {
    const root = await tracker();
    t.after(() => rm(root, { recursive: true, force: true }));
    const client = new PmClient({ pmRoot: root, cwd: root, noExtensions: true });
    const selected = issues();
    const tx = deriveAtomicTransactionId(buildJql({ project: "ONE" }), selected.map(issue => issue.key));
    let interruptedStep: string | undefined;
    await assert.rejects(() => runImport(options, root, { atomic: true, issues: selected,
      commitItemMutations: batch => commitItemMutations({ ...batch, onTransition(event) {
        if (event.transition === "step_recorded") throw new Error("Transient failure");
        if (event.transition === "step_compensating") {
          interruptedStep = event.stepId;
          throw new WorkspaceTransactionInterruptedError("Pre-delete boundary");
        }
      } }),
    }));
    assert.ok(interruptedStep);
    const target = (await readPmItems(root))[0]!;
    if (mimic) await client.update(target.id!, { body: "Intervening local work", author: "pm-jira" });
    // The original actor or a copied audit message alone does not establish ownership.
    await client.delete(target.id!, { force: true, author: "pm-jira",
      message: mimic ? `bulk-item-transaction ${tx} ${interruptedStep} compensate` : "Local deletion" });
    await assert.rejects(() => runImport(options, root, { atomic: true, issues: selected }), /missing target has no verified SDK compensation/);
    assert.deepEqual(await readPmItems(root), []);
  });
}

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
