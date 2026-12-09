import { testTime } from "./support/time.ts";
/** Bound persistence regressions using real SDK trackers outside Git. */
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { PmClient, acquireLockLease, createExtensionCommandSdk, getHistoryPath, readHistoryEntries, readWorkspaceTransaction, verifyHistoryEntries } from "@unbrained/pm-cli/sdk";
import { bindJiraPersistence, readPmItems, runImport, type JiraIssue } from "../index.ts";
import * as persistenceSource from "../persistence.ts";
import * as persistencePackage from "../dist/persistence.js";

/** Create two independent real trackers sharing the same relative path. */
async function trackers(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "jira-binding-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const name of ["first", "second"]) {
    const cwd = join(root, name);
    await mkdir(cwd);
    const client = new PmClient({ pmRoot: join(cwd, "tracker"), cwd, noExtensions: true });
    await client.init(name);
    await client.create({ title: name });
  }
  return root;
}

/** A synthetic remote issue whose fields exercise the normal mapping path. */
function issue(): JiraIssue {
  return { key: "ONE-1", fields: { summary: "Bound target", status: { name: "To Do", statusCategory: { key: "new" } } } };
}

/** Run against a caller cwd and restore it even if an assertion fails. */
async function withCwd<T>(cwd: string, action: () => Promise<T>): Promise<T> {
  const original = process.cwd();
  try {
    process.chdir(cwd);
    return await action();
  } finally { process.chdir(original); }
}

test("complete reads bind relative roots before their first asynchronous boundary", async t => {
  const root = await trackers(t);
  await withCwd(join(root, "first"), async () => {
    const reading = readPmItems("tracker");
    process.chdir(join(root, "second"));
    assert.equal((await reading)[0]!.title, "first");
  });
});

for (const atomic of [false, true]) test(`imports keep reads, settings and writes on the bound root (atomic=${atomic})`, async t => {
  const root = await trackers(t);
  await withCwd(join(root, "first"), async () => {
    const importing = runImport({ project: "ONE", host: "https://example.invalid" }, "tracker",
      { atomic, issues: [issue()] });
    process.chdir(join(root, "second"));
    const result = await importing;
    assert.ok("imported" in result);
    assert.equal(result.imported, 1);
    const first = await readPmItems(join(root, "first", "tracker"));
    assert.equal(first.length, 2);
    assert.match(first.find(row => row.title?.includes("Bound target"))!.id!, /^first-/);
    assert.equal((await readPmItems(join(root, "second", "tracker"))).length, 1);
  });
});


test("public bindings pin reads, settings, creates and journals despite caller-supplied clients", async t => {
  for (const module of [persistenceSource, persistencePackage]) {
    assert.deepEqual(Object.keys(module).sort(), ["JiraPersistence", "bindJiraHostInvocation", "bindJiraPersistence"]);
  }
  const root = await trackers(t);
  const first = join(root, "first");
  const second = join(root, "second");
  const destination = join(first, "tracker");
  const other = join(second, "tracker");
  const cwd = process.cwd();
  try {
    // Test a relative client and an already divergent absolute client.
    for (const [i, clientRoot] of ["tracker", other].entries()) {
      process.chdir(first);
      const client = new PmClient({ pmRoot: clientRoot, author: "different-actor" });
      const author = "bound-actor";
      const target = bindJiraPersistence({
        pm_root: i === 0 ? "tracker" : destination,
        global: { json: true, noPager: true, quiet: true, author },
        sdk: createExtensionCommandSdk(destination, client),
      });
      process.chdir(second);
      assert.equal((await target.readSettings()).id_prefix, "first-");
      const rows = await readPmItems(target);
      assert.ok(rows.some(row => row.title === "first"));
      assert.ok(rows.every(row => row.id?.startsWith("first-")));

      for (const atomic of [false, true]) {
        const key = `PIN-${i * 2 + Number(atomic) + 1}`;
        const result = await runImport({ project: "ONE", host: "https://example.invalid" }, target,
          { atomic, issues: [{ ...issue(), key }] });
        assert.ok("imported" in result && result.imported === 1);
        const saved = (await readPmItems(destination)).find(row => row.title?.includes(key));
        assert.ok(saved?.id);
        assert.match(saved.id, /^first-/);
        assert.equal((await readHistoryEntries(getHistoryPath(destination, saved.id), saved.id))[0]!.author, author);
        if (atomic) {
          assert.ok(result.transactionId);
          assert.equal((await readWorkspaceTransaction(destination, result.transactionId))?.author, author);
          assert.equal(await readWorkspaceTransaction(other, result.transactionId), undefined);
        }
      }
      assert.deepEqual((await readPmItems(other)).map(row => row.title), ["second"]);
    }
  } finally { process.chdir(cwd); }
});

test("reusable bindings are immutable and separate processes preserve shared tracker writes", { timeout: testTime(60000) }, async t => {
  const root = await trackers(t);
  const target = bindJiraPersistence(join(root, "first", "tracker"));
  assert.equal(bindJiraPersistence(target), target);
  assert.ok(Object.isFrozen(target));
  assert.ok(Object.isFrozen(target.capabilities));
  assert.deepEqual(target.capabilities, { backend: "filesystem", completeRead: "certified-corpus",
    batchWrite: "recoverable-compensation" });
  const lockId = "sdk-workspace-transaction";
  /** Launch a wave of writers and return only the keys refused by the writer lock. */
  const writeConcurrently = async (keys: number[], waitMs: number) => {
    const children = keys.map(key => fork(fileURLToPath(new URL("./fixtures/persistence-worker.ts", import.meta.url)),
      [join(root, "second"), String(key)], { cwd: join(root, "first"),
        env: {
          PATH: process.env.PATH, NODE_OPTIONS: process.env.NODE_OPTIONS, PM_AUTHOR: "jira-fixture",
          PM_TELEMETRY_DISABLED: "1", PM_SENTRY_DISABLED: "1", PM_LOCK_WAIT_MS: String(waitMs),
        }, silent: true }));
    const exits = children.map(child => once(child, "exit"));
    t.after(() => { for (const child of children) if (child.exitCode === null) child.kill(); });
    for (const [message] of await Promise.all(children.map(child => once(child, "message")))) assert.equal(message, "ready");
    const results = children.map(child => once(child, "message"));
    for (const child of children) child.send("start");
    const outcomes = await Promise.all(results);
    const statuses = await Promise.all(exits);
    return keys.filter((_, index) => {
      const [result] = outcomes[index]!;
      const [code] = statuses[index]!;
      if (code === 0) {
        assert.equal(result.imported, 1, JSON.stringify(result));
        return false;
      }
      assert.equal(code, 1);
      assert.ok(typeof result.error === "string", JSON.stringify(result));
      assert.ok(result.error.includes(`Underlying error: Item ${lockId} is locked`), result.error);
      return true;
    });
  };

  const keys = [10, 11];
  const lease = await acquireLockLease(target.pmRoot, lockId, Math.ceil(testTime(120000) / 1000), "fixture-holder");
  let pending: number[];
  try {
    // A real held lease forces both attempts to refuse even on an idle host.
    pending = await writeConcurrently(keys, 100);
    assert.deepEqual(pending, keys);
    assert.equal((await readPmItems(target)).length, 1);
  } finally { await lease.release(); }
  // Keep the original issue keys and retry only a verified lock refusal. A
  // slower worker or unequal lock acquisition must still preserve both writes.
  for (let attempt = 0; pending.length > 0 && attempt < 3; attempt++) {
    pending = await writeConcurrently(pending, testTime(3000));
  }
  assert.deepEqual(pending, []);
  const rows = await readPmItems(target);
  assert.equal(rows.length, 3);
  assert.equal((await readPmItems(join(root, "second", "tracker"))).length, 1);
  for (const row of rows.filter(row => row.title?.includes("Concurrent"))) {
    assert.match(row.id!, /^first-/);
    assert.equal(row.status, "in_progress");
    assert.equal(row.body, "Preserved body");
    const history = await readHistoryEntries(getHistoryPath(target.pmRoot, row.id!), row.id!);
    assert.ok(history.length > 0);
    assert.equal(verifyHistoryEntries(history).ok, true);
  }
});
