/** Interrupted and split Jira responses, sent by a real TLS server. */
import { closeFixtureServer, initFixture, listenOnLoopback, readFixtureItems, scratchDir, startFixtureServer, trustedFixtureCertificate, useFixtureCredentials } from "./support/runtime.ts";
import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import https from "node:https";
import type { Socket } from "node:net";
import { test, type TestContext } from "node:test";
import { buildExportPlan, runExportPush, runImport } from "../index.ts";

/** TCP connections below the TLS sockets, by client port; only these can send a reset. */
const tcp = new Map<number | undefined, Socket>();

/** Serve one handler per request, count the requests and prepare an empty tracker. */
async function serve(t: TestContext, ...handlers: Array<(req: IncomingMessage, res: ServerResponse) => void>) {
  useFixtureCredentials(t);
  const { cert, private: key } = await trustedFixtureCertificate(t);
  const seen: { method: string; socket: unknown }[] = [];
  const server = https.createServer({ key, cert }, (req, res) => {
    seen.push({ method: req.method!, socket: req.socket });
    req.resume().on("end", () => (handlers[seen.length - 1] ?? ((_req, response) => response.writeHead(500).end("unexpected request")))(req, res));
  }).on("connection", (socket: Socket) => { tcp.set(socket.remotePort, socket); });
  const host = await startFixtureServer(t, server);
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

/** Send headers and part of a body, then reset the TCP connection. */
const resetAfterHeaders = (req: IncomingMessage, res: ServerResponse) => {
  res.writeHead(200, { "Content-Length": 99 });
  res.write("{", () => setTimeout(() => tcp.get(req.socket.remotePort)!.resetAndDestroy(), 20));
};

/** Answer with a chunk size that no HTTP parser accepts. */
const invalidChunk = (req: IncomingMessage) => { req.socket.end("HTTP/1.1 201 Created\r\nTransfer-Encoding: chunked\r\n\r\nZZ\r\n"); };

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
  await assert.rejects(importing(), /did not send a complete response/);
  assert.equal(seen.length, 1);
  assert.deepEqual(await readFixtureItems(root), []);
});

/** Answer a first search page, so that the next request reuses its connection. */
const firstPage = (_req: IncomingMessage, res: ServerResponse) => { res.end(page("ONE-1", "First", "next")); };

test("a read is sent again when the reused connection was closed", async t => {
  const { importing, root, seen } = await serve(t, firstPage, drop, (_req, res) => { res.end(page("ONE-2", "Second")); });
  await importing();
  assert.equal(seen[1]!.socket, seen[0]!.socket);
  assert.equal((await readFixtureItems(root)).length, 2);
});

for (const [name, handlers, requests] of [
  ["the second attempt fails too", [drop, drop], 3],
  ["its response had started", [resetAfterHeaders], 2],
] as const) test(`a read is not sent again when ${name}`, { timeout: 60_000 }, async t => {
  const { importing, root, seen } = await serve(t, firstPage, ...handlers);
  await assert.rejects(importing(), /did not send a complete response/);
  assert.equal(seen[1]!.socket, seen[0]!.socket);
  assert.equal(seen.length, requests);
  assert.deepEqual(await readFixtureItems(root), []);
});

test("an interrupted export is reported as uncertain and never sent again", { timeout: 60_000 }, async t => {
  const created = Buffer.from('{"key":"ONE-1"}');
  const { host, seen } = await serve(t, (_req, res) => { res.writeHead(201).end(created); }, drop, dropAfter(created), invalidChunk);
  const plan = buildExportPlan(["a", "b", "c", "d"].map(id => ({ id, title: id })), host, { projectKey: "ONE" });
  const result = await runExportPush(plan, { authHeader: "Basic x", updateExisting: false });
  assert.equal(seen[1]!.socket, seen[0]!.socket);
  assert.deepEqual(seen.map(request => request.method), ["POST", "POST", "POST", "POST"]);
  assert.deepEqual([result.created, result.failed], [1, 3]);
  for (const { message } of result.failures) assert.match(message, /did not send a complete response .* Jira may have saved this change/);
});

test("an export that never reached Jira is not reported as uncertain", async t => {
  const server = https.createServer();
  const host = await listenOnLoopback(server);
  await closeFixtureServer(server);
  const plan = buildExportPlan([{ id: "a", title: "a" }], host, { projectKey: "ONE" });
  const result = await runExportPush(plan, { authHeader: "Basic x", updateExisting: false });
  assert.match(result.failures[0]!.message, /ECONNREFUSED/);
  assert.doesNotMatch(result.failures[0]!.message, /may have saved/);
});
