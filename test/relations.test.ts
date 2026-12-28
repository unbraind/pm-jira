/** Parents and links of imported issues become relations of the new items, and nothing else changes. */
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { BUILTIN_RELATIONSHIP_KINDS, commitItemMutations, RelationshipKindRegistry, WorkspaceTransactionInterruptedError } from "@unbrained/pm-cli/sdk";
import { runImport, type JiraIssue, type JiraIssueLink } from "../index.ts";
import { type ItemRelations, orderRelationHolders, planItemRelations, relationOptions, singleRelations } from "../relations.ts";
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

/** The counts an import result reports. */
function counts(result: ImportResult): unknown[] {
  return [result.imported, result.relations, result.relations_left_out.count];
}

test("an epic, its story and its tasks arrive as a hierarchy with every link, and the old item stays as it was", async (t) => {
  const jira = await rememberingJira(t, []);
  const old = await jira.pm.create({ title: "Old issue", description: `Jira DEMO-20: ${jira.host}/browse/DEMO-20` });
  const before = await itemFile(jira.root, old.item.id);
  jira.issues.push(...project());

  const result = await jira.importing();
  assert.deepEqual(counts(result), [7, 9, 3]);
  assert.deepEqual(result.relations_left_out.relations, [
    { key: "DEMO-4", other: "DEMO-2", reason: "other link type" },
    { key: "DEMO-4", other: "DEMO-99", reason: "not in the tracker" },
    { key: "DEMO-9", reason: "refused by pm" },
  ]);
  assert.ok(jira.said.some((line) => /Left out 1 relation of DEMO-9: .*cycle/.test(line)), jira.said.join("\n"));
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
  assert.deepEqual([counts(withoutLinks), withoutLinks.relations_left_out.relations], [[5, 3, 0], []]);
  assert.deepEqual((await graph(links, ["DEMO-2", "DEMO-3", "DEMO-4", "DEMO-5"])).map(({ parent, deps }) => [parent, deps.length]), [["DEMO-1", 0], ["DEMO-2", 0], [undefined, 0], ["DEMO-2", 0]]);

  const withoutParent = await rememberingJira(t, project().slice(0, 5));
  const parents = await withoutParent.importing({ map: "parent=skip" });
  assert.deepEqual([counts(parents), parents.relations_left_out.relations], [[5, 2, 4], [
    { key: "DEMO-2", other: "DEMO-20", reason: "not in the tracker" },
    { key: "DEMO-4", other: "DEMO-20", reason: "not in the tracker" },
    { key: "DEMO-4", other: "DEMO-2", reason: "other link type" },
    { key: "DEMO-4", other: "DEMO-99", reason: "not in the tracker" },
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
  assert.deepEqual([counts(result), result.relations_left_out.relations], [[5, 7, 2], [
    { key: "DEMO-4", other: "DEMO-2", reason: "other link type" },
    { key: "DEMO-4", other: "DEMO-99", reason: "not in the tracker" },
  ]]);
  assert.ok(result.transactionId);
  assert.deepEqual(await graph(jira, ["DEMO-1", "DEMO-2", "DEMO-3", "DEMO-4", "DEMO-5"]), HIERARCHY);
  // Each item has one history entry, so no relation was written after the creates.
  for (const { id, title } of await jira.items()) assert.equal((await readFile(join(jira.root, "history", `${id}.jsonl`), "utf8")).trim().split("\n").length, 1, title);
  // The same import again is a no-op that keeps the receipt.
  const again = await jira.importing({ atomic: true });
  assert.deepEqual([again.imported, again.relations, again.relations_left_out.count, again.transactionId === result.transactionId], [0, 0, 0, true]);
});

test("an interrupted atomic import resumes with its relations, and leaves a circle out", async (t) => {
  const jira = await rememberingJira(t, [
    related("DEMO-2", "DEMO-1", blockedBy("DEMO-4")), related("DEMO-3", "DEMO-2"), related("DEMO-4", undefined, blocks("DEMO-2")),
    related("DEMO-8", "DEMO-9"), related("DEMO-9", "DEMO-8"),
  ]);
  await assert.rejects(() => runImport({ project: "DEMO", host: jira.host }, jira.root, { atomic: true, issues: jira.issues, commitItemMutations: (batch) => commitItemMutations({ ...batch, onTransition(event) {
    if (event.transition === "step_recorded") throw new WorkspaceTransactionInterruptedError("Boundary");
  } }) }), /interrupted; applied creates may remain/);
  const resumed = await runImport({ project: "DEMO", host: jira.host }, jira.root, { atomic: true, issues: jira.issues });
  assert.ok("imported" in resumed);
  assert.deepEqual([counts(resumed), resumed.relations_left_out.relations], [[4, 3, 2], [
    { key: "DEMO-2", other: "DEMO-1", reason: "not in the tracker" },
    { key: "DEMO-8", other: "DEMO-9", reason: "circle" },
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
  assert.deepEqual(planItemRelations([child], none, BASE, without("parent")), { edges: [], leftOut: [{ key: "DEMO-2", other: "DEMO-1", reason: "no pm kind" }] });
  const [blocked, blocker] = [related("DEMO-2", undefined, blockedBy("DEMO-1")), related("DEMO-3", undefined, blocks("DEMO-1"))];
  assert.deepEqual(planItemRelations([{ issue: blocked, id: "n-2" }], none, BASE, without("blocked_by")).leftOut, [{ key: "DEMO-2", other: "DEMO-1", reason: "no pm kind" }]);
  assert.deepEqual(planItemRelations([{ issue: blocker, id: "n-3" }], () => "old-1", BASE, without("blocks")).leftOut, [{ key: "DEMO-3", other: "DEMO-1", reason: "no pm kind" }]);
  assert.deepEqual(planItemRelations([{ issue: related("DEMO-2", undefined, link("Relates", "DEMO-1", false)), id: "n-2" }], none, BASE, without("related")).leftOut, [{ key: "DEMO-2", other: "DEMO-1", reason: "no pm kind" }]);
  assert.deepEqual(planItemRelations([child], none, BASE, without("parent"), { parent: "skip" }), { edges: [], leftOut: [] });
});

test("the planner keeps one edge per relation, refuses a self relation and ignores a link without an issue", () => {
  const registry = new RelationshipKindRegistry();
  const [a, b] = [
    { issue: related("DEMO-1", undefined, blocks("DEMO-2"), link("Relates", "DEMO-2", true)), id: "a" },
    { issue: related("DEMO-2", undefined, blockedBy("DEMO-1"), link("Relates", "DEMO-1", false)), id: "b" },
  ];
  const planned = planItemRelations([a, b], () => undefined, BASE, registry);
  assert.deepEqual(planned.edges, [
    { holder: "DEMO-2", kind: "blocked_by", target: "a", createdTarget: "DEMO-1" },
    { holder: "DEMO-2", kind: "related", target: "a", createdTarget: "DEMO-1" },
  ]);
  assert.deepEqual(planned.leftOut, []);
  const self = { issue: related("DEMO-5", undefined, blockedBy("DEMO-5"), { type: { name: "Relates", inward: "", outward: "" } }), id: "c" };
  assert.deepEqual(planItemRelations([self], () => "old-1", BASE, registry), { edges: [], leftOut: [{ key: "DEMO-5", other: "DEMO-5", reason: "refused by pm" }] });
});

test("the planner points at an item that was there before, orders the new items after their targets and drops a circle", () => {
  const registry = new RelationshipKindRegistry();
  const created = [
    { issue: related("DEMO-1", "DEMO-2"), id: "a" },
    { issue: related("DEMO-2", "DEMO-3"), id: "b" },
    { issue: related("DEMO-3", "DEMO-2"), id: "c" },
    { issue: related("DEMO-4", undefined, link("Relates", "DEMO-9", false)), id: "d" },
    { issue: related("DEMO-5", "DEMO-1"), id: "e" },
  ];
  const planned = planItemRelations(created, (url) => (url === browse("DEMO-9") ? "old-9" : undefined), BASE, registry);
  // A circle is broken at its first issue, so DEMO-1 and DEMO-5 keep their parents.
  const ordered = orderRelationHolders(created, planned);
  assert.deepEqual(ordered.order.map(({ issue }) => issue.key), ["DEMO-4", "DEMO-2", "DEMO-1", "DEMO-3", "DEMO-5"]);
  assert.deepEqual(ordered.leftOut, [{ key: "DEMO-2", other: "DEMO-3", reason: "circle" }]);
  assert.deepEqual([...relationOptions(ordered.edges)], [
    ["DEMO-1", { parent: "b" }],
    ["DEMO-3", { parent: "b" }],
    ["DEMO-4", { dep: ["id=old-9,kind=related"] }],
    ["DEMO-5", { parent: "a" }],
  ]);
  assert.equal(relationOptions([]).size, 0);
  const [[, options]] = [...relationOptions(["z", "y"].map((target) => ({ holder: "DEMO-1", kind: "blocked_by", target })))] as [[string, ItemRelations]];
  assert.deepEqual([singleRelations(options), singleRelations({ parent: "p" })], [[{ dep: ["id=y,kind=blocked_by"] }, { dep: ["id=z,kind=blocked_by"] }], [{ parent: "p" }]], "one at a time");
});

test("a result names at most twenty left-out relations and counts them all", async (t) => {
  const jira = await rememberingJira(t, []);
  const issues = Array.from({ length: 25 }, (_, n) => related(`DEMO-${n + 1}`, undefined, blockedBy("DEMO-99")));
  const result = await runImport({ project: "DEMO", host: BASE }, jira.root, { issues });
  assert.ok("imported" in result);
  assert.deepEqual(counts(result), [25, 0, 25]);
  assert.deepEqual(result.relations_left_out.relations.slice(0, 2), [{ key: "DEMO-1", other: "DEMO-99", reason: "not in the tracker" }, { key: "DEMO-10", other: "DEMO-99", reason: "not in the tracker" }]);
  assert.equal(result.relations_left_out.relations.length, 20);
});
