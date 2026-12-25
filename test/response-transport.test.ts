/** Interrupted and split Jira responses, sent by a real TLS server. */
import { initFixture, readFixtureItems, scratchDir, startFixtureServer, trustedFixtureCertificate, useFixtureCredentials } from "./support/runtime.ts";
import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import https from "node:https";
import { test, type TestContext } from "node:test";
import { buildExportPlan, runExportPush, runImport } from "../index.ts";

/** Serve one handler per request, count the requests and prepare an empty tracker. */
async function serve(t: TestContext, ...handlers: Array<(req: IncomingMessage, res: ServerResponse) => void>) {
  useFixtureCredentials(t);
  const { cert, private: key } = await trustedFixtureCertificate(t);
  const seen: { method: string; socket: unknown }[] = [];
  const host = await startFixtureServer(t, https.createServer({ key, cert }, (req, res) => {
    seen.push({ method: req.method!, socket: req.socket });
    req.resume().on("end", () => (handlers[seen.length - 1] ?? ((_req, response) => response.writeHead(500).end("unexpected request")))(req, res));
  }));
  const root = scratchDir(t, "pm-jira-transport-");
  initFixture(root);
  return { host, seen, root, importing: () => runImport({ project: "ONE", host }, root, { atomic: true }) };
}

/** One search page with a single issue. */
const page = (key: string, summary: string, nextPageToken?: string) => Buffer.from(JSON.stringify({
  isLast: nextPageToken === undefined, nextPageToken,
  issues: [{ key, fields: { summary, status: { name: "To Do", statusCategory: { key: "new" } } } }],
}));

/** Send the first bytes of a body, then drop the connection. */
const dropAfter = (body: Buffer) => (_req: IncomingMessage, res: ServerResponse) => {
  res.writeHead(200, { "Content-Length": body.length });
  res.write(body.subarray(0, 8), () => setTimeout(() => res.destroy(), 20));
};

/** Drop the connection before any response byte. */
const drop = (req: IncomingMessage) => { req.socket.destroy(); };

test("a character split between two packets is imported unchanged", async t => {
  const body = page("ONE-1", "Größe prüfen 🚀");
  const { importing, root } = await serve(t, (_req, res) => {
    const cut = body.indexOf(0xc3) + 1;
    res.write(body.subarray(0, cut), () => setTimeout(() => res.end(body.subarray(cut)), 50));
  });
  await importing();
  assert.match((await readFixtureItems(root))[0]!.title, /Größe prüfen 🚀/);
});

test("a response that ends early fails the import before any write", { timeout: 60_000 }, async t => {
  const { importing, root, seen } = await serve(t, dropAfter(page("ONE-1", "Cut")));
  await assert.rejects(importing(), /closed the connection before its response was complete/);
  assert.equal(seen.length, 1);
  assert.deepEqual(await readFixtureItems(root), []);
});

test("a read is sent again once when the reused connection was closed", async t => {
  const first = (_req: IncomingMessage, res: ServerResponse) => { res.end(page("ONE-1", "First", "next")); };
  const recovered = await serve(t, first, drop, (_req, res) => { res.end(page("ONE-2", "Second")); });
  await recovered.importing();
  assert.equal(recovered.seen[1]!.socket, recovered.seen[0]!.socket);
  assert.equal((await readFixtureItems(recovered.root)).length, 2);

  const refused = await serve(t, first, drop, drop);
  await assert.rejects(refused.importing(), /closed the connection without a response/);
  assert.equal(refused.seen.length, 3);
  assert.deepEqual(await readFixtureItems(refused.root), []);
});

test("an interrupted export is reported as uncertain and never sent again", { timeout: 60_000 }, async t => {
  const created = Buffer.from('{"key":"ONE-1"}');
  const { host, seen } = await serve(t, (_req, res) => { res.writeHead(201).end(created); }, drop, dropAfter(created));
  const plan = buildExportPlan(["a", "b", "c"].map(id => ({ id, title: id })), host, { projectKey: "ONE" });
  const result = await runExportPush(plan, { authHeader: "Basic x", updateExisting: false });
  assert.equal(seen[1]!.socket, seen[0]!.socket);
  assert.deepEqual(seen.map(request => request.method), ["POST", "POST", "POST"]);
  assert.deepEqual([result.created, result.failed], [1, 2]);
  for (const { message } of result.failures) assert.match(message, /Jira may have saved this change/);
});
