/** Shared scaffolding for real SDK, CLI and loopback Jira tests. */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import https from "node:https";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { TestContext } from "node:test";
import { generate } from "selfsigned";
import { listAllComplete, PmClient } from "@unbrained/pm-cli/sdk";
import { createExtensionTestHarness } from "@unbrained/pm-cli/sdk/testing";

/** Pinned CLI entrypoint, independent of global installations or a test runner PATH. */
export const PM_BIN = resolve("node_modules/@unbrained/pm-cli/dist/cli.js");
/** Capture UTF-8 CLI output for real tracker assertions. */
export const PM_SPAWN_OPTS = { encoding: "utf-8" as const };
/** Synthetic values accepted by the recording Jira server. */
export const JIRA_FIXTURE_CREDENTIALS = { JIRA_EMAIL: "fixture@example.invalid", JIRA_API_TOKEN: "synthetic" };

/** Activate a real pm-jira extension with its full registration surface. */
export function jiraHarness(extension: Parameters<typeof createExtensionTestHarness>[0]) {
  return createExtensionTestHarness(extension, {
    name: "pm-jira", capabilities: ["commands", "schema", "importers", "hooks", "preflight"],
  });
}

/** Make a lazily activated harness for tests that share one per file. */
export function jiraHarnessFactory(extension: Parameters<typeof jiraHarness>[0]) {
  let harness: ReturnType<typeof jiraHarness> | undefined;
  return () => harness ??= jiraHarness(extension).then(result => {
    assert.deepEqual(result.activation.failed, [], "activation must not fail");
    return result;
  });
}

/** Create a per-test directory and register cleanup. */
export function scratchDir(t: TestContext, prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

/** Read the complete native rows without refreshing the extension cache. */
export async function readFixtureItems(root: string) {
  return (await listAllComplete({ includeBody: true }, { pmRoot: root, cwd: root, noExtensions: true })).items;
}

/** Initialize a real tracker using the pinned test CLI. */
export function initFixture(root: string, childEnv?: NodeJS.ProcessEnv) {
  execFileSync(process.execPath, [PM_BIN, "--path", root, "init", "fixture"], { env: childEnv, stdio: "pipe" });
}

/** Isolate no-git CLI invocations from the developer's ambient project and home. */
export function isolatedFixtureEnv(root: string, author: string): NodeJS.ProcessEnv {
  return { ...process.env, GIT_CEILING_DIRECTORIES: dirname(root), PM_AUTHOR: author, HOME: join(root, "home") };
}

/** Install the locally built package in a real disposable tracker. */
export function installFixturePackage(root: string, childEnv?: NodeJS.ProcessEnv): void {
  const pkg = join(root, "package");
  mkdirSync(pkg);
  cpSync(resolve("dist"), join(pkg, "dist"), { recursive: true });
  cpSync(resolve("manifest.json"), join(pkg, "manifest.json"));
  execFileSync(process.execPath, [PM_BIN, "--path", root, "package", "install", pkg, "--project"], { env: childEnv, stdio: "pipe" });
}

/** Initialize a throwaway test tracker; optionally assert that it starts empty. */
export function freshTracker(prefix: string, checkEmpty = false): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  try {
    const init = spawnSync(process.execPath, [PM_BIN, "--path", root, "init", "test"], PM_SPAWN_OPTS);
    assert.equal(init.status, 0, `pm init failed: ${init.error?.message ?? init.stderr}`);
    if (checkEmpty) assert.equal(itemCount(root), 0, "fresh tracker must be empty");
    return root;
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

/** Read current item count through the real pinned CLI. */
export function itemCount(root: string): number {
  const result = spawnSync(process.execPath, [PM_BIN, "--path", root, "list", "--json"], PM_SPAWN_OPTS);
  assert.equal(result.status, 0, `pm list failed: ${result.error?.message ?? result.stderr}`);
  return JSON.parse(result.stdout).items.length;
}

/** Set synthetic credentials for this test only. */
export function useFixtureCredentials(t: TestContext, host?: string): void {
  const updates = host === undefined ? JIRA_FIXTURE_CREDENTIALS : { ...JIRA_FIXTURE_CREDENTIALS, JIRA_BASE_URL: host };
  t.after(overrideFixtureEnv(updates));
}

/** Generate a loopback-only certificate for recording Jira fixtures. */
export function localhostCertificate() {
  return generate([{ name: "commonName", value: "localhost" }], {
    keyType: "ec", algorithm: "sha256",
    extensions: [{ name: "subjectAltName", altNames: [{ type: 7, ip: "127.0.0.1" }] }],
  });
}

/** Trust the fixture certificate for the duration of this process-local scenario. */
export function trustFixtureCertificate(cert: string): () => void {
  const previous = https.globalAgent.options.ca;
  https.globalAgent.options.ca = cert;
  return () => { https.globalAgent.options.ca = previous; };
}

/** Wait for the loopback server and return the actual Jira endpoint. */
export async function listenOnLoopback(server: https.Server): Promise<string> {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return `https://127.0.0.1:${address.port}`;
}

/** Close recording connections without waiting for HTTP keep-alive to expire. */
export async function closeFixtureServer(server: https.Server): Promise<void> {
  server.closeAllConnections();
  server.close();
  await once(server, "close");
}

/** Start the server and register normal test cleanup. */
export async function startFixtureServer(t: TestContext, server: https.Server): Promise<string> {
  const host = await listenOnLoopback(server);
  t.after(() => closeFixtureServer(server));
  return host;
}

/** Capture diagnostics in order while preserving the original stderr writer. */
export function captureConsoleErrors() {
  const lines: string[] = [];
  const previous = console.error;
  console.error = (...values: unknown[]) => { lines.push(values.map(String).join(" ")); };
  return { lines, restore: () => { console.error = previous; } };
}

/** Temporarily replace environment values, then restore their exact prior state. */
export function overrideFixtureEnv(updates: NodeJS.ProcessEnv): () => void {
  const previous = new Map<string, string | undefined>();
  for (const [name, value] of Object.entries(updates)) {
    previous.set(name, process.env[name]);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  return () => {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
}

/** Issue a test-owned certificate and register restoration of the global trust setting. */
export async function trustedFixtureCertificate(t: TestContext) {
  const certificate = await localhostCertificate();
  t.after(trustFixtureCertificate(certificate.cert));
  return certificate;
}

/** Seed a real non-git tracker for export and retain the original local rows. */
export async function seedExportFixture(
  t: TestContext, prefix: string, author: string, values: Parameters<PmClient["create"]>[0],
) {
  const root = scratchDir(t, prefix);
  initFixture(root, { ...process.env, GIT_CEILING_DIRECTORIES: dirname(root) });
  await new PmClient({ pmRoot: root, cwd: root, noExtensions: true, author }).create(values);
  const readback = () => readFixtureItems(root);
  return { root, readback, before: await readback() };
}

/** Accumulate the raw request body in arrival order for the recording Jira assertions. */
export function readRequestBody(request: IncomingMessage, receive: (body: string) => void): void {
  let body = "";
  request.on("data", data => { body += String(data); });
  request.on("end", () => receive(body));
}
