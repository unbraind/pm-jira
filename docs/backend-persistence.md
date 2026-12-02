# Jira persistence in CLI and SDK workflows

Jira consumes the PM SDK for authoritative item storage. This slice of #164
supports filesystem trackers, including trackers outside Git.

The registered handlers for `jira sync`, `jira import`, `jira-sync import` and
`jira export` reuse the dispatcher's client for certified reads and ordinary
creates. The dispatcher supplies an absolute tracker path and a client bound to
that path with the active schema and author. `jira sync --atomic`,
`jira import --atomic`, and `PmClient.run("jira-sync import", { options })`
with `options.atomic: true` use the same batch pipeline. The CLI passes its
flags to the registered modern import or sync command.
The pipeline calls `commitItemMutations`
on the host client when supported. All three import routes also use the same
offline request builder for previews. For example,
`PmClient.run("jira export", ...)` works when the caller's working directory
differs from its tracker root. Previously the exporter opened a nested client
with the tracker as its cwd, which the SDK refused.

Direct SDK calls accept a filesystem path, explicit `pm_root` and
`global.author` coordinates, or a reusable binding. The path is resolved
before the first asynchronous operation. The binding uses those coordinates
for every standalone SDK operation. A caller-supplied SDK client cannot
override them. On the pinned SDK the atomic import
still reads the core `id_prefix` setting and validates transaction identity
using that filesystem root. The host settings-section API reserves core keys.

Only the registered dispatch handlers can attach their SDK client to a binding.
Registered batches use that client's actor. Standalone callers can supply
`atomicAuthor` or use the declared `global.author` when binding explicit
coordinates. An explicitly supplied `commitItemMutations` receives the pinned
root and the selected author.

```ts
import { bindJiraPersistence, readPmItems, runImport } from "pm-jira";

const target = bindJiraPersistence(".agents/pm");
const before = await readPmItems(target);
const result = await runImport({ project: "DEMO" }, target, { atomic: true });
```

The example performs a live Jira read and requires the existing credential gates.
Import previews return before reading the tracker or contacting Jira. Preview
and live endpoints require an HTTPS base without credentials, a query, or a
fragment. Export planning applies the same check only to URLs in the text
provenance markers it reads. Import deduplication validates the stored `jira_url`
when present and falls back to text provenance when that field is absent.
URL refusals use a fixed diagnostic that omits the input value.

## Persistence inventory

| Dependency / callers | Bound operation | Contract owner / limits |
| --- | --- | --- |
| Export planning and import deduplication (`readPmItems`, `existingJiraUrls`) | `readComplete` → host client’s `listAllComplete` with bodies, or the standalone SDK read with `noExtensions` | SDK certifies whole-corpus reads; package validates Jira-consumed field types. Terminal items remain included. A certificate is not snapshot isolation across a later write. |
| Ordinary imports (`runImport`, legacy `jira-sync`) | `create` → `PmClient.create` | SDK validates fields and appends history. Registered handlers reuse the active invocation's author and schema. Standalone calls load extensions for the bound tracker. Ordinary imports can succeed per item. |
| Prefix for atomic IDs and recovery matching | `readSettings` → SDK `readSettings` | Same pinned tracker as reads/writes. The existing direct atomic helper's default-prefix fallback remains; the normal importer reads settings before committing. |
| Identity normalization | SDK `normalizeItemId`; Jira keys/URLs and transaction IDs remain package-specific | Pure normalization has no separate backend IO. Key-only replay identity limitations remain tracked separately. |
| Atomic creates and recovery (`jira sync`, `jira import`, `jira-sync import`, direct `runImport`) | host `client.commitItemMutations` or the standalone SDK coordinator | The host client owns the batch author, writer lock, journal and compensation. Older hosts without the client batch method use the filesystem coordinator and the explicit invocation author when supplied. Direct path calls retain their coordinator and journal author defaults. |
| History, journal and lock storage | Transitive SDK persistence | No direct package filesystem writes to tracker data. History verification in tests uses the public SDK. |
| Create-contract, ADF and JQL evidence input | Bounded regular-file readers in the command modules | Explicit user input/artifact transport, not a tracker persistence backend. |
| Export/update/transition calls and push-on-write hook | Jira HTTPS; hook uses host-supplied item | Provider IO remains separate. Jira search is eventually consistent, and does not certify a database snapshot. |

The binding declares only `backend: filesystem`,
`completeRead: certified-corpus`, and `batchWrite: recoverable-compensation`.
These are scope descriptions, not generic adapter capabilities. Ordinary imports
have no cross-process uniqueness guarantee for overlapping Jira identities;
complete reads and later writes do not form one compare-and-set transaction.
The process test holds a real writer lease until both writers report contention.
It then retries those same issue keys and checks both writes and their histories
on the original non-Git tracker, even after each worker changes cwd.

## Recovery reporting

Empty direct atomic batches and invalid transaction identities (including blank
authors) refuse before tracker access, without journal recovery advice. The
SDK validates transaction identity; successful calls retain the existing item-ID
derivation and the SDK-owned author/journal normalization for replay compatibility.
Ordinary imports with no selected issues continue to succeed without a transaction.

`WorkspaceTransactionInterruptedError` reports retained work and instructs retry
with the same input. Other errors report that rollback is unconfirmed and retain
the transaction ID and underlying error for journal inspection. A thrown error
cannot establish successful compensation: plan mismatch, lock refusal and failed
compensation are also possible. SDK compensation semantics remain unchanged.
The existing `pm-jira-d3tp` item owns this diagnostic correction.

## Remaining roadmap and acceptance

The pinned SDK `2026.11.29` exposes `PmClientOptions` with only `pmRoot`, `cwd`,
`author` and `noExtensions`. `CommitItemMutationsOptions.pmRoot` and
`CommitWorkspaceTransactionOptions.pmRoot` are required. The public declarations
contain no native persistence backend selector. Bound client transaction methods
exist; the missing capability is a native non-filesystem context, not transactions.
Upstream work is tracked in [#1587](https://github.com/unbraind/pm-cli/issues/1587),
[#1588](https://github.com/unbraind/pm-cli/issues/1588),
[#1589](https://github.com/unbraind/pm-cli/issues/1589) and
[#1399](https://github.com/unbraind/pm-cli/issues/1399).

- **[Native context (#242)](https://github.com/unbraind/pm-jira/issues/242)** — adopt the shared native context
  when the upstream contract exists. Route settings, identity, certified reads,
  writes, history and transactions through it without a tracker directory or
  subprocess bridge. Preserve current filesystem callers and credential/dry-run
  gates. Declare unsupported CAS/history/transaction capabilities and refuse
  before writes or emit an explicitly weaker receipt. Review compatibility
  separately before changing the dependency floor.
- **[Native conformance (#243)](https://github.com/unbraind/pm-jira/issues/243)** — run identical synthetic
  import/export/reconcile scenarios against filesystem and a real native
  non-filesystem backend without a tracker directory. Verify custom fields,
  bodies, statuses and references. Exercise incomplete-read refusal, deterministic
  replay, interruption and resume, concurrent writers, local edits, capability
  refusal and CLI/SDK parity. Use real OS processes and no SDK mocks. Link migration-fidelity
  evidence and state exactly which surfaces pass.
- **[Atomic replay revisions (#244)](https://github.com/unbraind/pm-jira/issues/244)** — retain the existing
  recovery-identity/ownership work. Changed input for a reused key-only journal
  still refuses. The original journal remains available for an identical retry.

Issue #164 remains open until the native context and conformance acceptance is met.
The filesystem tests do not certify native database support or whole-package
migration fidelity.
