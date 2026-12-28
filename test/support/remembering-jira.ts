/** A Jira that keeps its issues between requests, for exports and imports that follow each other. */
import https from "node:https";
import type { TestContext } from "node:test";
import { PmClient } from "@unbrained/pm-cli/sdk";
import extension, { type ExportPushResult, type JiraIssue, type RelationReport } from "../../index.ts";
import { initFixture, isolatedFixtureEnv, jiraHarness, readRequestBody, scratchDir, startFixtureServer, trustedFixtureCertificate, useFixtureCredentials } from "./runtime.ts";

/** What an import reports. */
export interface ImportResult extends RelationReport {
  imported: number;
  transactionId?: string;
}

/** Start a Jira with the given issues and a tracker beside it. `created` replaces the answer to the next create, after the issue exists. `importing` takes the importer's options; `atomic` selects the atomic mode. */
export async function rememberingJira(t: TestContext, issues: JiraIssue[]) {
  const root = scratchDir(t, "jira-remember-");
  initFixture(root, isolatedFixtureEnv(root, "fixture"));
  const pm = new PmClient({ pmRoot: root, cwd: root, noExtensions: true, author: "fixture" });
  const next: { created?: () => string } = {}, sent: string[] = [];
  const { cert, private: key } = await trustedFixtureCertificate(t);
  const server = https.createServer({ key, cert }, (request, response) => readRequestBody(request, (raw) => {
    response.setHeader("Content-Type", "application/json").setHeader("Connection", "close");
    const known = issues.find((issue) => new URL(request.url!, "https://jira.invalid").pathname.endsWith(`/${issue.key}`));
    if (request.method === "GET") return response.end(JSON.stringify(known ?? { isLast: true, issues }));
    const { fields } = JSON.parse(raw) as { fields: JiraIssue["fields"] };
    sent.push(`${request.method} ${Object.keys(fields).sort().join(" ")}`);
    if (known) {
      Object.assign(known.fields, fields);
      return response.writeHead(204).end();
    }
    const issue = { key: `DEMO-${issues.length + 1}`, fields: { ...fields, status: { name: "To Do" } } } as JiraIssue;
    issues.push(issue);
    return response.writeHead(201).end(next.created?.() ?? JSON.stringify({ id: "1", key: issue.key }));
  }));
  const host = await startFixtureServer(t, server);
  useFixtureCredentials(t, host);
  const said: string[] = [];
  t.mock.method(console, "error", (line: string) => { said.push(line); });
  const harness = await jiraHarness(extension);
  const at = { pmRoot: root, global: { json: true } };
  return {
    root, pm, issues, sent, said, next, host,
    importing: async (options: Record<string, unknown> = {}) => (await harness.runImporter({ importer: "jira", ...at, options: { project: "DEMO", host, ...options } })).result as ImportResult,
    /** The deprecated importer, which maps each issue when its turn comes. */
    legacy: () => harness.runImporter({ importer: "jira-sync", ...at, options: { project: "DEMO", host } }),
    push: async (options: Record<string, unknown> = {}) => (await harness.runExporter({ exporter: "jira", ...at, options: { project: "DEMO", host, push: true, "update-existing": true, ...options } })).result as ExportPushResult,
    items: async () => (await pm.listAllComplete({ includeBody: true })).items.sort((a, b) => a.title.localeCompare(b.title)),
  };
}
