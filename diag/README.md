# Isolated source coverage gate

This patch is dormant. It adds no Actions workflow. It is scoped to the
settlements reached by the configured accounts at the safe common cutoff.
It cannot authorize a report, create a fresh view or establish a new P&L.

## Offline review

On Node 24 with the locked dependencies installed and a local Linux Docker
daemon, run `bash diag/verify.sh` in a clean checkout as an unprivileged user.
This builds a scratch image locally. The test relay has no online transport.
The container tests require a read-only filesystem, private tmpfs, no external
network interface, and a sealed relay that refuses even a valid read. The
source cases use only synthetic chain inputs and the exact pinned run prefix.
Host tests also exercise denied writes, filter bounds and malformed outputs.
The synthetic browser/report suite is a separate patch.

## One approved job only

Before any activation, separately verify the base, branch nonexistence, cache
availability, run identity and unchanged workflow triggers. Require explicit
approval of the exact resulting tree, recipients, RPC scope and limits.
The proposed single child of 3a42e1b2c92688af8c8e06922989f1fceafa50a0
includes this directory, an identical copy of source.yml.in at the workflow
path named there, and just the extra trigger row checked by the template in
test/acceptance/branches.test.mjs. Only initial branch creation, attempt one
and run number one are eligible. No manual dispatch, retry or cache fallback.
Do not push this review branch or alter main. Do not run run.sh locally.

The template can only restore the specified encrypted cache. The old scan
checkpoint must already be initialized for every configured wallet. The job
never substitutes a blank initial scan or replays an old failure at a
purported historical cutoff. It reads new safe heads once and uses the
pinned production scan, common-time balances, snapshot and settlement path.
No added accounts, external pricing, report output, notifications, uploads,
cache save or deploy. The holding area for decrypted inputs and writes is
private container memory and tmpfs. The runner handles the encrypted file
and transient pipes, and must be ephemeral. No real evidence survives a job.

Only the four tracked chains' existing public archive, log and trace URLs
in lib/config.mjs may receive the specific read methods in gate.mjs.
Requests can reveal the public account, contract, NFT, transaction, block
and event identifiers, filters and read-only call arguments needed by the
normal scan. No new endpoint, subscription or credential is configured.
The job hard stops at 20 minutes. Its relay permits at most 24,000 logical
reads in 1,030 seconds, including every batch item, retry and all checks.
The production settlement budget remains 256 logical calls / 45 seconds.
Only after all settlement checks succeed, independently require both index
cursors from mint to cutoff for each tracked manager claim. Verify archive
headers and full receipts for the indexed transactions, up to 128 distinct
headers including cutoffs and 128 receipts, 256 wire reads including retries
and 45 seconds within the same global cap. A cap is not a capacity estimate.

After sealing the relay, re-run all four settlement proofs from the original
in-memory snapshots, a copy of the pre-settlement events and strict method,
argument and response tapes. Both unmatched requests and unused responses
fail. The worker never calls update, build or fresh. SOURCE_REPLAY_OK requires
the target mint/stake path and equality of the resulting events. This is
coverage of the settlement history only. It does not independently rescan
all unrelated wallet activity or rule out omissions shared by all sources.

Only safe.mjs output is emitted after padding. A line number refers to
lib/collect-history.mjs at the pinned revision. Distinguish exhausted budgets,
transport failure and returned data disagreement. An unavailable source needs
a separately reviewed archive with exact manager filters, historical headers,
receipts and state. Do not switch providers on a conflicting result or treat
missing evidence as a zero. Full safe and fresh runs, independent accounting,
offline replay and browser acceptance still have to pass before release.
