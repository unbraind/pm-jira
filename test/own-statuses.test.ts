/** `--status-map` reaches every status of the project, those that it registered itself included. */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { PmClient } from "@unbrained/pm-cli/sdk";
import { issueToItem, parseStatusMap, runImport, type JiraIssue } from "../index.ts";

/** A Jira issue with only what the import reads. */
const issue = (key: string, name: string, category: string): JiraIssue =>
  ({ id: key, key, fields: { summary: `About ${key}`, status: { name, statusCategory: { key: category } } } }) as unknown as JiraIssue;
const ISSUES = [issue("PROJ-1", "Released", "done"), issue("PROJ-2", "Won't Do", "done"), issue("PROJ-3", "Code Freeze", "indeterminate"), issue("PROJ-4", "Done", "done"), issue("PROJ-5", "Parked", "done")];
const MAP = "Released=Shipped,Won't Do=cancelled,Code Freeze=review,Parked=open";

/** A project with a finished and an active status of its own. */
async function project(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), "jira-status-")), pmRoot = join(cwd, ".agents", "pm");
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const client = new PmClient({ cwd, pmRoot, author: "fixture", noExtensions: true });
  await client.init("own", { defaults: true, mergeFence: false, agentGuidance: "skip" });
  await client.schemaAddStatus("shipped", { role: ["terminal"] });
  await client.schemaAddStatus("review", { role: ["active"] });
  return { client, pmRoot };
}

for (const atomic of [false, true]) {
  test(`an import writes the statuses of the project${atomic ? ", in one transaction" : ""}`, async (t) => {
    const { client, pmRoot } = await project(t);
    await runImport({ project: "PROJ", statusMap: MAP }, pmRoot, { issues: ISSUES, atomic });
    const { items } = await client.listAllComplete();
    assert.deepEqual(Object.fromEntries(items.map(({ title, status, close_reason }) => [title.slice(1, 7), [status, ...(close_reason ? [close_reason] : [])]])), {
      "PROJ-1": ["shipped", "Jira issue PROJ-1 closed"], "PROJ-2": ["canceled", "Jira issue PROJ-2 closed"], "PROJ-3": ["review"],
      "PROJ-4": ["closed", "Jira issue PROJ-4 closed"], "PROJ-5": ["open"],
    });
  });
}

test("a preview reads no tracker, and says that the import checks the targets", async (t) => {
  const lines = t.mock.method(console, "error", () => {}), nowhere = join(tmpdir(), "jira-status-missing", "\0");
  const result = await runImport({ project: "PROJ", statusMap: "Released=delivered,Released=shipped,Won't Do=canceled", dryRun: true }, nowhere) as { dryRun?: boolean };
  assert.equal(result.dryRun, true);
  assert.match(lines.mock.calls.map(({ arguments: [line] }) => String(line)).join("\n"), /checks the targets of --status-map against the statuses of the project: delivered, shipped, canceled\./);
  for (const statusMap of ["Released", "Released= ", "=shipped"]) await assert.rejects(runImport({ project: "PROJ", statusMap, dryRun: true }, nowhere), /Invalid --status-map (entry|target)/, statusMap);
});

test("a project that replaced the statuses of pm gets its own ones, also through the filter", async (t) => {
  const { client, pmRoot } = await project(t), file = join(pmRoot, "schema", "statuses.json");
  // Work in progress is called "building" here, and nothing is ever just closed.
  const document = JSON.parse(readFileSync(file, "utf8")) as { statuses: Array<{ id: string; roles?: string[]; aliases?: string[] }> };
  document.statuses.push({ id: "building", roles: ["active"], aliases: ["in_progress"] });
  document.statuses = document.statuses.filter(({ id }) => id !== "in_progress");
  writeFileSync(file, JSON.stringify(document));
  const statuses = { names: ["open", "shipped"], normalize: (value: string) => ["open", "shipped"].find((name) => name === value.toLowerCase()), isFinished: (status: string) => status === "shipped" };
  assert.throws(() => parseStatusMap("Done=closed", statuses), /expected one of open\|shipped/);
  await runImport({ project: "PROJ", statusMap: "QA=in_progress", status: "in_progress" }, pmRoot, { issues: [issue("PROJ-6", "QA", "indeterminate"), issue("PROJ-7", "In Progress", "indeterminate"), issue("PROJ-8", "To Do", "new")] });
  assert.deepEqual((await client.listAllComplete()).items.map(({ title, status }) => [title.slice(1, 7), status]).sort(), [["PROJ-6", "building"], ["PROJ-7", "building"]]);
});

test("a target that the project does not have is refused with the ones that it has", async (t) => {
  const { pmRoot } = await project(t);
  await assert.rejects(runImport({ project: "PROJ", statusMap: "Released=delivered" }, pmRoot, { issues: ISSUES }), /Invalid --status-map target "delivered" \(expected one of .*canceled.*shipped.*review/);
  // Without a project, only the statuses that a transition can reach are targets.
  assert.throws(() => parseStatusMap("Released=shipped"), /expected one of open\|in_progress\|closed\|blocked/);
  assert.equal(issueToItem(ISSUES[4]!, "https://example.atlassian.net", { parked: "open" }).status, "open", "an explicit open counts more than the category of the status");
});
