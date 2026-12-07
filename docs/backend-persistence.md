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
One Jira persistence binding routes certified reads, ordinary creates, revision
and transaction lookups, and `commitItemMutations` through the host client
when supported. All three import routes also use the same
offline request builder for previews. For example,
`PmClient.run("jira export", ...)` works when the caller's working directory
differs from its tracker root. Previously the exporter opened a nested client
with the tracker as its cwd, which the SDK refused.

Direct SDK calls accept a filesystem path, explicit `pm_root` and
`global.author` coordinates, or a reusable binding. The path is resolved
before the first asynchronous operation. The binding uses those coordinates
for every standalone SDK operation. A caller-supplied SDK client cannot
override them. On the pinned SDK the atomic import
still reads core `id_prefix` and validates transaction identity using that
filesystem root through public SDK calls. The host settings-section API
reserves core keys. Jira performs no direct tracker file I/O.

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
| Identity and target revisions | SDK `normalizeItemId` and host `readItemRevision` (or public root-bound SDK reader) | Jira keys, browse URLs and transaction scopes remain package-specific. Revision receipts cover the full item document, including fields and relationships. |
| Atomic creates and recovery (`jira sync`, `jira import`, `jira-sync import`, direct `runImport`) | host `client.commitItemMutations` or the standalone SDK coordinator | The host client owns the batch author, writer lock, journal and compensation. Older hosts without the client batch method use the filesystem coordinator and the explicit invocation author when supplied. Direct path calls retain their coordinator and journal author defaults. |
| History, journal and lock storage | Host client or public SDK status, history and supersession calls | Jira validates the retained item-batch receipt and verified audit evidence. The SDK owns writes, compensation, transaction retirement and the writer lock. No private module or storage path is used. |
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

The pinned SDK `2026.12.6` exposes `PmClientOptions` with only `pmRoot`, `cwd`,
`author` and `noExtensions`. `CommitItemMutationsOptions.pmRoot` and
`CommitWorkspaceTransactionOptions.pmRoot` are required. The public declarations
contain no native persistence backend selector. Bound client transaction methods
exist; the missing capability is a native non-filesystem context, not transactions.
The concrete consumer request is [pm-cli#1826](https://github.com/unbraind/pm-cli/issues/1826).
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
### Filesystem replay and conformance

- Import is create-only. A completed journal is a receipt, not a plan to
  submit again. Only verified creation history assigns a receipt to a Jira
  identity. Current Jira URLs suppress duplicates but cannot reassign a
  receipt. A same-site retry looks up the recorded item IDs and does not
  recreate a locally deleted item even after an ID prefix change. A distinct
  site with the same keys can still get a separate receipt.
- New batches are sent in stable key order. For an interrupted batch, Jira
  matches the newly mapped mutations to the known retained item-batch
  receipt. It submits only the original ordered plan, even when Jira returns
  the same payload in another order. Changed mapped content cannot resume
  that plan. A different set of Jira keys still has its own scope ID.
  Forward recovery refreshes the initial local snapshot after reading an
  unfinished SDK journal so a peer's recorded create is not checked against
  an older list. It refuses missing recorded creates and unknown occupants,
  and checks full SDK revision hashes for retained targets before and after the
  batch. A concurrent change detected after commit is reported as a readback
  conflict, not a rollback.
- A compensating batch is settled through SDK supersession. An absent create
  with retained history is admitted only when verified SDK apply and delete
  audit entries both match the original transaction and step. An ordinary
  local deletion refuses. The SDK completes outstanding compensation under
  its writer lock and durably retires the original ID. Jira re-reads the
  tracker and uses the named successor for forward writes because the SDK
  cannot recreate IDs reserved by tombstones. An interrupted successor is
  reachable by the same Jira batch. After a successor is published, it supplies
  the active plan or completed receipt. Its retired predecessor never blocks
  normal read-only replay of a completed successor. The format and audit checks are
  conservative until a typed API is available in
  [pm-cli#1828](https://github.com/unbraind/pm-cli/issues/1828). The tombstone
  restriction is tracked in [pm-cli#1829](https://github.com/unbraind/pm-cli/issues/1829).
- A certificate and a revision read are not a lock spanning an entire import.
  In particular, the SDK does not yet expose atomic proof that an occupied
  ID in the crash window was created by this transaction. [pm-cli#1827](https://github.com/unbraind/pm-cli/issues/1827)
  tracks that narrower gap. Jira does not claim that its preflight detects an
  identical-identity collision between that read and the SDK writer lock.
- Filesystem peers below the newer public journal/revision surface retain
  legacy atomic replay with a diagnostic. Those runs keep SDK plan-mismatch
  checks but do not claim revision reconciliation.
- Real filesystem SDK and harness tests cover import, export, replay of an
  edited item with a parent, strict complete-read refusal, interruption,
  concurrent writers, and CLI/SDK receipts. Only Jira HTTPS is synthetic.
  There is no non-filesystem result or cross-backend migration result.

Issue #164 remains open until the native context and conformance acceptance is met.
The filesystem tests do not certify native database support or whole-package
migration fidelity.
