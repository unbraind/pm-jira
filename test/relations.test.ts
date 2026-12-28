/** Parents and links of imported issues become relations of the new items, and nothing else changes. */
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { BUILTIN_RELATIONSHIP_KINDS, commitItemMutations, RelationshipKindRegistry, WorkspaceTransactionInterruptedError } from "@unbrained/pm-cli/sdk";
import { runImport, type JiraIssue, type JiraIssueLink } from "../index.ts";
import { orderCreates, planItemRelations, relationOptions, type RelationReason } from "../relations.ts";
import { fakeIssue } from "./support/import-issue.ts";
import { type ImportResult, rememberingJira } from "./support/remembering-jira.ts";

const BASE = "https://example.invalid";
const browse = (key: string) => `${BASE}/browse/${key}`;
type Jira = Awaited<ReturnType<typeof rememberingJira>>;
type Row = Awaited<ReturnType<Jira["items"]>>[number];

/** The Jira key an imported item's title carries; another item is named by its title. */
function keyOf(item: { title?: string }): string {
  return item.title!.match(/^\[(DEMO-\d+)\]/)?.[1] ?? item.title!;
}

/** One link as Jira lists it on an issue: an inward issue blocks or relates to this one, an outward issue is blocked or related by it. */
function link(name: string, other: string, inward: boolean): JiraIssueLink {
  return { type: { name, inward: "inward", outward: "outward" }, ...(inward ? { inwardIssue: { key: other } } : { outwardIssue: { key: other } }) };
}

/** A "Blocks" link on the issue that waits for another one. */
const blockedBy = (blocker: string) => link("Blocks", blocker, true);
/** A "Blocks" link on the issue that another one waits for. */
const blocks = (blocked: string) => link("Blocks", blocked, false);

/** An issue with a parent and links, as the search returns it. */
function related(key: string, parent?: string, ...links: JiraIssueLink[]): JiraIssue {
  const base = fakeIssue(key, `Issue ${key}`);
  return { ...base, fields: { ...base.fields, ...(parent ? { parent: { key: parent } } : {}), issuelinks: links } };
}

/** The demo project: an epic, a story under it and two tasks under the story; a task that blocks the story; links of every kind; a circle. Jira lists each link on both of its issues. */
function project(): JiraIssue[] {
  return [
    related("DEMO-1"),
    related("DEMO-2", "DEMO-1", blockedBy("DEMO-4"), blocks("DEMO-20")),
    related("DEMO-3", "DEMO-2", link("Relates", "DEMO-5", false)),
    related("DEMO-5", "DEMO-2", link("Relates", "DEMO-3", true)),
    related("DEMO-4", undefined, blocks("DEMO-2"), blockedBy("DEMO-20"), link("Duplicates", "DEMO-2", false), blockedBy("DEMO-99")),
    related("DEMO-8", "DEMO-9"),
    related("DEMO-9", "DEMO-8", blockedBy("DEMO-1")),
  ];
}

/** What DEMO-1 to DEMO-5 of the project become beside an item for DEMO-20 that was there before. */
const HIERARCHY = [
  { parent: undefined, deps: [] },
  // Blocked by the new task, and blocking the old item without changing it.
  { parent: "DEMO-1", deps: ["blocked_by DEMO-4", "blocks Old issue"] },
  { parent: "DEMO-2", deps: [] },
  // Blocked by the old item, which stays as it was.
  { parent: undefined, deps: ["blocked_by Old issue"] },
  { parent: "DEMO-2", deps: ["related DEMO-3"] },
];

/** The items of a tracker, by Jira key. */
async function byKey(jira: Jira): Promise<Map<string, Row>> {
  return new Map((await jira.items()).map((item) => [keyOf(item), item]));
}

/** The relations of items as `kind KEY` pairs and `parent KEY`, with every id named by its Jira key. */
async function graph(jira: Jira, keys: string[]): Promise<Array<{ parent: string | undefined; deps: string[] }>> {
  const items = await byKey(jira);
  const name = (id: string) => [...items].find(([, item]) => item.id === id)?.[0] ?? id;
  return Promise.all(keys.map(async (key) => {
    const { item } = await jira.pm.get(items.get(key)!.id, { full: true });
    return { parent: item.parent ? name(item.parent) : undefined, deps: (item.dependencies ?? []).map((dep) => `${dep.kind} ${name(dep.id!)}`).sort() };
  }));
}

/** The tracker file of one item, read as text, to compare it byte for byte. */
async function itemFile(root: string, id: string): Promise<string> {
  for (const entry of await readdir(root, { recursive: true })) {
    if (entry.endsWith(`${id}.toon`)) return readFile(join(root, entry), "utf8");
  }
  return assert.fail(`no file for ${id}`);
}

/** One left-out relation as a result names it. */
const missing = (key: string, other: string, relation: string, reason: RelationReason) => ({ key: `DEMO-${key}`, other: `DEMO-${other}`, relation, reason });

/** The counts an import result reports. */
function counts(result: ImportResult): unknown[] {
  return [result.imported, result.relations ?? 0, result.relations_left_out?.count ?? 0];
}

test("an epic, its story and its tasks arrive as a hierarchy with every link, and the old item stays as it was", async (t) => {
  const jira = await rememberingJira(t, []);
  const old = await jira.pm.create({ title: "Old issue", description: `Jira DEMO-20: ${jira.host}/browse/DEMO-20` });
  const before = await itemFile(jira.root, old.item.id);
  jira.issues.push(...project());

  const result = await jira.importing();
  assert.deepEqual(counts(result), [7, 9, 3]);
  assert.deepEqual(result.relations_left_out!.relations, [
    missing("4", "2", "Duplicates", "other link type"),
    missing("4", "99", "Blocks", "not in the tracker"),
    missing("9", "8", "parent", "refused by pm"),
  ]);
  assert.ok(jira.said.some((line) => /Left out the relation "parent" of DEMO-9 to DEMO-8: .*cycle/.test(line)), jira.said.join("\n"));
  assert.deepEqual(await graph(jira, ["DEMO-1", "DEMO-2", "DEMO-3", "DEMO-4", "DEMO-5", "DEMO-8", "DEMO-9"]), [
    ...HIERARCHY,
    // The circle: pm wrote one parent and refused the other; the link beside the refused one is there.
    { parent: "DEMO-9", deps: [] },
    { parent: undefined, deps: ["blocked_by DEMO-1"] },
  ]);
  assert.equal(await itemFile(jira.root, old.item.id), before);

  // A second import creates nothing and writes nothing.
  assert.deepEqual(counts(await jira.importing()), [0, 0, 0]);
});

test("the map turns the parent and the links off like any other field", async (t) => {
  const links = await rememberingJira(t, project().slice(0, 5));
  const withoutLinks = await links.importing({ map: "issuelinks=skip" });
  assert.deepEqual([counts(withoutLinks), withoutLinks.relations_left_out!.relations], [[5, 3, 0], []]);
  assert.deepEqual((await graph(links, ["DEMO-2", "DEMO-3", "DEMO-4", "DEMO-5"])).map(({ parent, deps }) => [parent, deps.length]), [["DEMO-1", 0], ["DEMO-2", 0], [undefined, 0], ["DEMO-2", 0]]);

  const withoutParent = await rememberingJira(t, project().slice(0, 5));
  const parents = await withoutParent.importing({ map: "parent=skip" });
  assert.deepEqual([counts(parents), parents.relations_left_out!.relations], [[5, 2, 4], [
    missing("2", "20", "Blocks", "not in the tracker"),
    missing("4", "20", "Blocks", "not in the tracker"),
    missing("4", "2", "Duplicates", "other link type"),
    missing("4", "99", "Blocks", "not in the tracker"),
  ]]);
  assert.deepEqual(await graph(withoutParent, ["DEMO-2", "DEMO-3", "DEMO-4", "DEMO-5"]), [
    { parent: undefined, deps: ["blocked_by DEMO-4"] },
    { parent: undefined, deps: [] },
    { parent: undefined, deps: [] },
    { parent: undefined, deps: ["related DEMO-3"] },
  ]);

  const neither = await rememberingJira(t, project().slice(0, 5));
  assert.deepEqual(counts(await neither.importing({ map: "parent=skip,issuelinks=skip" })), [5, 0, 0]);
  assert.ok((await neither.items()).every((item) => item.parent === undefined && item.dependencies === undefined));
});

test("the relations of an import are not changes that an export sends back", async (t) => {
  const jira = await rememberingJira(t, project());
  await jira.importing();
  const { updated, unchanged, failed } = await jira.push();
  assert.deepEqual([updated, unchanged, failed, jira.sent], [0, 7, 0, []]);
});

test("an atomic import writes its relations in the same transaction, in an order that creates the target first", async (t) => {
  const jira = await rememberingJira(t, []);
  await jira.pm.create({ title: "Old issue", description: `Jira DEMO-20: ${jira.host}/browse/DEMO-20` });
  jira.issues.push(...project().slice(0, 5));
  const result = await jira.importing({ atomic: true });
  assert.deepEqual([counts(result), result.relations_left_out!.relations], [[5, 7, 2], [
    missing("4", "2", "Duplicates", "other link type"),
    missing("4", "99", "Blocks", "not in the tracker"),
  ]]);
  assert.ok(result.transactionId);
  assert.deepEqual(await graph(jira, ["DEMO-1", "DEMO-2", "DEMO-3", "DEMO-4", "DEMO-5"]), HIERARCHY);
  // Each item has one history entry, so no relation was written after the creates.
  for (const { id, title } of await jira.items()) assert.equal((await readFile(join(jira.root, "history", `${id}.jsonl`), "utf8")).trim().split("\n").length, 1, title);
  // The same import again is a no-op that keeps the receipt.
  const again = await jira.importing({ atomic: true });
  assert.deepEqual([counts(again), again.transactionId === result.transactionId], [[0, 0, 0], true]);
});

/** Start an atomic import that stops after its first create. */
async function interrupted(jira: Jira): Promise<void> {
  await assert.rejects(() => runImport({ project: "DEMO", host: jira.host }, jira.root, { atomic: true, issues: jira.issues, commitItemMutations: (batch) => commitItemMutations({ ...batch, onTransition(event) {
    if (event.transition === "step_recorded") throw new WorkspaceTransactionInterruptedError("Boundary");
  } }) }), /interrupted; applied creates may remain/);
}

test("an interrupted atomic import resumes with its relations, and leaves a circle out", async (t) => {
  const jira = await rememberingJira(t, [
    related("DEMO-2", "DEMO-1", blockedBy("DEMO-4")), related("DEMO-3", "DEMO-2"), related("DEMO-4", undefined, blocks("DEMO-2")),
    related("DEMO-8", "DEMO-9"), related("DEMO-9", "DEMO-8"),
  ]);
  await interrupted(jira);
  const resumed = await runImport({ project: "DEMO", host: jira.host }, jira.root, { atomic: true, issues: jira.issues });
  assert.ok("imported" in resumed);
  assert.deepEqual([counts(resumed), resumed.relations_left_out!.relations], [[4, 3, 2], [
    missing("2", "1", "parent", "not in the tracker"),
    missing("8", "9", "parent", "circle"),
  ]]);
  assert.deepEqual(await graph(jira, ["DEMO-2", "DEMO-3", "DEMO-4", "DEMO-8", "DEMO-9"]), [
    { parent: undefined, deps: ["blocked_by DEMO-4"] },
    { parent: "DEMO-2", deps: [] },
    { parent: undefined, deps: [] },
    { parent: undefined, deps: [] },
    { parent: "DEMO-8", deps: [] },
  ]);
});

test("the planner reads its kinds from the registry and leaves out what pm has no kind for", () => {
  const without = (...kinds: string[]) => new RelationshipKindRegistry(BUILTIN_RELATIONSHIP_KINDS.filter((kind) => !kinds.includes(kind.kind)));
  const none = () => undefined;
  const child = { issue: related("DEMO-2", "DEMO-1"), id: "n-2" };
  assert.deepEqual(planItemRelations([child], none, BASE, without("parent")), { edges: [], leftOut: [missing("2", "1", "parent", "no pm kind")] });
  const [blocked, blocker] = [related("DEMO-2", undefined, blockedBy("DEMO-1")), related("DEMO-3", undefined, blocks("DEMO-1"))];
  assert.deepEqual(planItemRelations([{ issue: blocked, id: "n-2" }], none, BASE, without("blocked_by")).leftOut, [missing("2", "1", "Blocks", "no pm kind")]);
  assert.deepEqual(planItemRelations([{ issue: blocker, id: "n-3" }], () => "old-1", BASE, without("blocks")).leftOut, [missing("3", "1", "Blocks", "no pm kind")]);
  assert.deepEqual(planItemRelations([{ issue: related("DEMO-2", undefined, link("Relates", "DEMO-1", false)), id: "n-2" }], none, BASE, without("related")).leftOut, [missing("2", "1", "Relates", "no pm kind")]);
  assert.deepEqual(planItemRelations([child], none, BASE, without("parent"), { parent: "skip" }), { edges: [], leftOut: [] });
});

test("a link that both issues list is planned once, and a link type counts by its descriptions as well", () => {
  const registry = new RelationshipKindRegistry();
  /** The relations that a link on DEMO-2 and its mirror on DEMO-1 become. */
  const planned = (...pair: [JiraIssueLink, JiraIssueLink]) => {
    const { edges, leftOut } = planItemRelations(pair.map((entry, index) => ({ issue: related(`DEMO-${2 - index}`, undefined, entry), id: `n-${2 - index}` })), () => undefined, BASE, registry);
    return [edges.map(({ holder, kind, target }) => `${holder} ${kind} ${target}`).sort(), leftOut];
  };
  assert.deepEqual(planned(blockedBy("DEMO-1"), blocks("DEMO-2")), [["DEMO-2 blocked_by n-1"], []]);
  assert.deepEqual(planned(link("Relates", "DEMO-1", false), link("Relates", "DEMO-2", true)), [["DEMO-2 related n-1"], []]);
  assert.deepEqual(planned(link("Duplicates", "DEMO-1", false), link("Duplicates", "DEMO-2", true)), [[], [missing("1", "2", "Duplicates", "other link type")]]);
  const type = { name: "Dependency", inward: "is blocked by", outward: "Blocks" };
  assert.deepEqual(planned({ type, inwardIssue: { key: "DEMO-1" } }, { type: { name: "See also", inward: "Relates to", outward: "is seen from" }, outwardIssue: { key: "DEMO-2" } }), [["DEMO-2 blocked_by n-1", "DEMO-2 related n-1"], []]);
  // A link to itself is refused, and one without an issue says nothing.
  const self = { issue: related("DEMO-5", undefined, blockedBy("DEMO-5"), { type: { name: "Relates", inward: "", outward: "" } }), id: "c" };
  assert.deepEqual(planItemRelations([self], () => undefined, BASE, registry), { edges: [], leftOut: [missing("5", "5", "Blocks", "refused by pm")] });
  // A parent that is also a blocker is two relations.
  assert.equal(planItemRelations([{ issue: related("DEMO-1", "DEMO-9", blockedBy("DEMO-9")), id: "a" }], () => undefined, BASE, registry).leftOut.length, 2);
});

/** Order issues whose items are named like their numbers, and tell the order, the relations and what was left out. */
function ordered(...issues: JiraIssue[]): [string, string[], unknown[]] {
  const created = issues.map((issue) => ({ issue, id: issue.key.slice(5) }));
  const { order, edges, leftOut } = orderCreates(created, planItemRelations(created, () => undefined, BASE, new RelationshipKindRegistry()));
  return [order.map(({ id }) => id).join(" "), edges.map(({ holder, kind, target }) => `${holder.slice(5)} ${kind} ${target}`).sort(), leftOut];
}

test("creates keep their order except behind what they wait for, and a circle loses one relation of its own", () => {
  assert.deepEqual(ordered(related("DEMO-3"), related("DEMO-1"), related("DEMO-2")), ["3 1 2", [], []]);
  assert.deepEqual(ordered(related("DEMO-1", "DEMO-2"), related("DEMO-2", "DEMO-3"), related("DEMO-3")), ["3 2 1", ["1 parent 2", "2 parent 3"], []]);
  // DEMO-5 waits for a circle and is in none, so it keeps its parent.
  assert.deepEqual(ordered(related("DEMO-5", "DEMO-1"), related("DEMO-1", "DEMO-2"), related("DEMO-2", "DEMO-1")), ["1 5 2", ["2 parent 1", "5 parent 1"], [missing("1", "2", "parent", "circle")]]);
  // Two circles, and a blocker between them that belongs to neither.
  assert.deepEqual(ordered(related("DEMO-1", "DEMO-2", blockedBy("DEMO-3")), related("DEMO-2", "DEMO-1"), related("DEMO-3", "DEMO-4"), related("DEMO-4", "DEMO-3")), [
    "3 1 2 4", ["1 blocked_by 3", "2 parent 1", "4 parent 3"], [missing("1", "2", "parent", "circle"), missing("3", "4", "parent", "circle")]]);
});

test("a related link never stands in the way of a parent", () => {
  assert.deepEqual(ordered(related("DEMO-1", "DEMO-2", link("Relates", "DEMO-2", false)), related("DEMO-2", undefined, link("Relates", "DEMO-1", true))), ["2 1", ["1 parent 2", "1 related 2"], []]);
});

test("an ordinary import that an issue stops still writes the relations of the items it made", async (t) => {
  const jira = await rememberingJira(t, [related("DEMO-1"), related("DEMO-2", "DEMO-1"), { ...fakeIssue("DEMO-3", "Broken"), fields: { summary: "Broken" } } as JiraIssue]);
  assert.match(String(((await jira.legacy()) as { errorMessage?: string }).errorMessage), /reading 'name'/);
  assert.deepEqual(await graph(jira, ["DEMO-2"]), [{ parent: "DEMO-1", deps: [] }]);
});

test("an interrupted plan resumes with the relations that it recorded", async (t) => {
  const jira = await rememberingJira(t, [related("DEMO-1"), related("DEMO-2", "DEMO-20", blockedBy("DEMO-20"), blockedBy("DEMO-1"))]);
  await interrupted(jira);
  // The parent that was missing arrives before the retry.
  await jira.pm.create({ title: "Late", description: `Jira DEMO-20: ${jira.host}/browse/DEMO-20` });
  const resumed = await jira.importing({ atomic: true });
  assert.deepEqual([counts(resumed), resumed.relations_left_out!.relations], [[1, 1, 2], [missing("2", "20", "parent", "not in the interrupted plan"), missing("2", "20", "Blocks", "not in the interrupted plan")]]);
  assert.deepEqual(await graph(jira, ["DEMO-1", "DEMO-2"]), [{ parent: undefined, deps: [] }, { parent: undefined, deps: ["blocked_by DEMO-1"] }]);
});

test("an interrupted plan does not resume with a relation that Jira has changed since", async (t) => {
  const jira = await rememberingJira(t, []);
  for (const key of ["DEMO-20", "DEMO-21"]) await jira.pm.create({ title: key, description: `Jira ${key}: ${jira.host}/browse/${key}` });
  jira.issues.push(related("DEMO-1"), related("DEMO-2", "DEMO-20", blockedBy("DEMO-20"), blockedBy("DEMO-21")));
  await interrupted(jira);
  for (const changed of [related("DEMO-2", "DEMO-21", blockedBy("DEMO-20"), blockedBy("DEMO-21")), related("DEMO-2", "DEMO-20", blockedBy("DEMO-20"))]) {
    jira.issues[1] = changed;
    await assert.rejects(runImport({ project: "DEMO", host: jira.host }, jira.root, { atomic: true, issues: jira.issues }), /does not match the supplied plan/);
  }
  jira.issues[1] = related("DEMO-2", "DEMO-20", blockedBy("DEMO-20"), blockedBy("DEMO-21"));
  assert.deepEqual(counts(await jira.importing({ atomic: true })), [1, 3, 0]);
});

test("a result names at most twenty left-out relations and counts them all", async (t) => {
  const jira = await rememberingJira(t, []);
  const issues = Array.from({ length: 25 }, (_, n) => related(`DEMO-${n + 1}`, undefined, blockedBy("DEMO-99")));
  const result = await runImport({ project: "DEMO", host: BASE }, jira.root, { issues });
  assert.ok("imported" in result);
  assert.deepEqual(counts(result), [25, 0, 25]);
  assert.deepEqual(result.relations_left_out!.relations.slice(0, 2), [missing("1", "99", "Blocks", "not in the tracker"), missing("10", "99", "Blocks", "not in the tracker")]);
  assert.equal(result.relations_left_out!.relations.length, 20);
});
