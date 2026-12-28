/** An export and an import that follow each other change nothing that nobody changed. */
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { itemToJiraPayload, runExportPush, buildExportPlan, type JiraIssue } from "../index.ts";
import { JiraPersistence } from "../persistence.ts";
import { rememberingJira } from "./support/remembering-jira.ts";

/** A story whose text has formatting that a plain text loses. */
const story = (): JiraIssue => ({ key: "DEMO-1", fields: {
  summary: "Sign in", status: { name: "In Progress" }, priority: { name: "Highest" }, issuetype: { name: "Epic" }, labels: ["Web", "web", "ux"],
  components: [{ name: "auth" }], fixVersions: [{ name: "v2 beta" }], assignee: { displayName: "Ada L" }, customfield_10020: [{ name: "Sprint 7" }],
  description: { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text: "Use passkeys", marks: [{ type: "strong" }] }] }] },
} } as unknown as JiraIssue);

/** Import the story and return the tracker beside its Jira. */
async function imported(t: TestContext) {
  const jira = await rememberingJira(t, [story()]);
  await jira.importing();
  return jira;
}

test("an update sends nothing for an item that nobody changed", async (t) => {
  const { push, sent, issues } = await imported(t);
  for (const rich of [false, true]) {
    const { updated, unchanged, failed } = await push({ rich });
    assert.deepEqual([updated, unchanged, failed], [0, 1, 0]);
  }
  assert.deepEqual([sent, issues], [[], [story()]]);
});

test("an update sends the changed fields only", async (t) => {
  const { pm, push, items, sent, issues } = await imported(t);
  const [{ id, tags }] = await items();
  await pm.update(id, { title: "[DEMO-1] Sign in fast", tags: JSON.stringify([...tags!, "speed up"]) });
  assert.equal((await push()).updated, 1);
  assert.deepEqual([sent.splice(0), issues[0]!.fields.summary, issues[0]!.fields.labels], [["PUT labels summary"], "Sign in fast", ["Web", "web", "ux", "speed-up"]]);
  await pm.update(id, { body: "Use keys", type: "Task", priority: "3" });
  await push({ rich: true });
  assert.deepEqual([sent, issues[0]!.fields.issuetype], [["PUT description issuetype priority"], { name: "Task" }]);
});

test("a change in Jira does not turn its old assignee into a label", async (t) => {
  const { push, sent, issues } = await imported(t);
  Object.assign(issues[0]!.fields, { assignee: { displayName: "Bo" }, customfield_10020: null, components: [] });
  assert.deepEqual([(await push()).unchanged, sent], [1, []]);
});

test("an issue type that a map names is compared as it is", async (t) => {
  const { push, sent, issues } = await imported(t);
  assert.equal((await push({ rich: true, map: "issuetype=Epic" })).unchanged, 1);
  issues[0]!.fields.issuetype = { name: "Spike" };
  await push({ rich: true, map: "issuetype=Task" });
  assert.deepEqual([sent, issues[0]!.fields.issuetype], [["PUT issuetype"], { name: "Task" }]);
});

test("a text in Jira stays while its item has words but no body", async (t) => {
  const { pm, push, items, issues } = await rememberingJira(t, []);
  await pm.create({ title: "Spaces", type: "Task", description: "  Why  " });
  const text = () => JSON.stringify(issues[0]!.fields.description);
  await push();
  const before = text(), [item] = await items();
  assert.match(String(item!.body), /^\s*Why\s*$/, "the sent text became the body");
  // Someone who adds the link by hand has no body.
  await pm.update(item!.id, { body: "" });
  assert.deepEqual([(await push()).unchanged, text()], [1, before]);
});

test("a contract that asks for a plain description links the issue too", async () => {
  const linked: unknown[] = [];
  const plan = buildExportPlan([{ id: "pm-1", title: "New", description: "Why" }], "https://jira.example.com", { projectKey: "DEMO" });
  Object.assign(plan.entries[0]!.payload.fields, { description: "Why" });
  const { failed } = await runExportPush(plan, { authHeader: "synthetic", updateExisting: false }, {
    post: async () => JSON.stringify({ key: "DEMO-7" }), put: async () => "", link: async (...values) => { linked.push(values); },
  });
  assert.deepEqual([failed, linked], [0, [["pm-1", { key: "DEMO-7", url: "https://jira.example.com/browse/DEMO-7" }, "Why"]]]);
});

test("a second push updates the issue that the first one created", async (t) => {
  const { pm, push, importing, items, issues } = await rememberingJira(t, []);
  await pm.create({ title: "Only in pm", type: "Task", description: "Why we do this" });
  await pm.create({ title: "With a body", type: "Task", description: "In short", body: "At length" });
  assert.deepEqual([(await push()).created, issues.length], [2, 2]);
  const again = await push();
  assert.deepEqual([again.created, again.unchanged, issues.length], [0, 2, 2]);
  await importing();
  const [first, second] = await items();
  assert.deepEqual([first!.body, second!.body, (await items()).length], ["Why we do this", "At length", 2]);
  assert.match(first!.description, /^Jira DEMO-\d: https:\S+\/browse\/DEMO-\d\n\nWhy we do this$/);
  await pm.update(first!.id, { body: "", description: first!.description.split("\n")[0]! });
  assert.equal((await push()).updated, 1, "an item without any words clears the text in Jira");
});

test("an issue that could not be linked is reported with what is left to do", async (t) => {
  const { root, pm, push, next, issues } = await rememberingJira(t, []);
  const { item } = await pm.create({ title: "Once", type: "Task" });
  for (const [answer, message] of [
    [() => "<html>", /did not name it\. Look for it there and add the line "Jira <KEY>: <url>"/],
    [() => "{}", /did not name it/],
    [() => { rmSync(join(root, "tasks", `${item.id}.toon`)); return JSON.stringify({ key: "DEMO-3" }); }, /^Created DEMO-3, but the item could not be linked to it: .*Add the line "Jira DEMO-3: https:\S+\/browse\/DEMO-3" to its description before the next push\.$/s],
  ] as const) {
    next.created = answer;
    const { created, failed, failures } = await push();
    assert.deepEqual([created, failed, failures[0]!.op, failures[0]!.ref], [1, 1, "link", item.id]);
    assert.match(failures[0]!.message, message);
  }
  assert.equal(issues.length, 3);
});

test("a caller without a host can save a link", async (t) => {
  const { root, pm, items } = await rememberingJira(t, []);
  const { item } = await pm.create({ title: "Alone", type: "Task", body: "Text" });
  await new JiraPersistence(root).link(item.id, "Jira DEMO-1: https://jira.example.com/browse/DEMO-1", "");
  assert.deepEqual((await items()).map(({ description, body }) => [description, body]), [["Jira DEMO-1: https://jira.example.com/browse/DEMO-1", "Text"]]);
});

test("the key and the link are no text of the item", () => {
  const link = "Jira DEMO-1: https://jira.example.com/browse/DEMO-1";
  const { summary } = itemToJiraPayload({ title: "[DEMO-1] [DEMO-1] Sign in", description: link }).fields;
  assert.equal(summary, "Sign in", "older exports repeated the key");
  const text = (item: Parameters<typeof itemToJiraPayload>[0]) => itemToJiraPayload({ title: "T", ...item }).fields.description.content.flatMap(({ content }) => content?.map((node) => node.text) ?? []).join("|").trim();
  assert.equal(text({ description: link }), "");
  assert.equal(text({ description: "Short", body: `${link}\n\nLong` }), "Long", "old items have the link in their body");
  assert.equal(text({ description: "Short" }), "Short");
});

test("a caller without a reader and a link gets every field sent, as before", async () => {
  const bodies: string[] = [];
  const send = async (_url: string, _auth: string, payload: string) => { bodies.push(payload); return "{}"; };
  const plan = buildExportPlan([{ id: "pm-1", title: "New" }, { id: "pm-2", title: "Known", description: "Jira DEMO-1: https://jira.example.com/browse/DEMO-1" }], "https://jira.example.com", { projectKey: "DEMO" });
  const { created, updated, failed } = await runExportPush(plan, { authHeader: "synthetic", updateExisting: true }, { post: send, put: send });
  assert.deepEqual([created, updated, failed, Object.keys((JSON.parse(bodies[1]!) as { fields: object }).fields).sort()], [1, 1, 0, ["description", "labels", "summary"]]);
});
