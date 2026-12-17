# Bulk payment metadata and Midnight integration

Research completed: **7 December 2026**. Owner: **Andre**. Status: **Research deliverable complete; implementation proposed, not built or deployed.**

Source: [roadmap scope](../vault/features/Bulk%20Payment%20Metadata%20%26%20Midnight%20Research.md) and [MRP Month 9](../ROADMAP.md). This document is the plan file required by that roadmap item. The scope has no PRD identifier; implementation PRs should cite this plan and the feature note until one is assigned.

## 1. Decision and intended outcome

Keep treasury payments on Cardano. Add a compact, versioned commitment to the approved task breakdown in each payout's transaction metadata. Use a dedicated Midnight Compact contract to prove category totals from that breakdown without disclosing task descriptions. Combine its result with independent Cardano verification in the report viewer.

The first consumers are **Mesh treasury signers**. They may see task descriptions while approving payments. Later, they can verify category spending without opening those descriptions. Support both **individual payout batches** and **monthly task-board spending reports**.

The resulting claim is:

> These category totals come from the task breakdown committed to by this treasury's authorized Cardano payout, and the allocations reconcile to its confirmed outputs.

For monthly reports, add:

> Every qualifying payout in the declared treasury scope and month is included exactly once, subject to the stated chain-observation and confirmation policy.

These are combined verification claims. A Midnight proof alone does not establish Cardano settlement, treasury authorization, or monthly completeness. The report must display those checks separately.

### Decisions agreed in discussion

| Decision | Result |
| --- | --- |
| First consumer | Mesh treasury signers |
| Information to verify | Approved spending by category |
| Task descriptions | Available during approval; omitted from category reports |
| Categories | Small controlled list, defined below |
| Report periods | Individual payout batches and monthly summaries |
| Payment chain | Existing Cardano payouts remain the foundation |

### Proposed implementation defaults

Use UTC calendar months, verify payments independently of the Mesh application's database, and make report contents available to authorized signers by default. Keep category totals off the public Midnight ledger by committing to the report totals; distribute their opening with the authorized report. These are design recommendations, not claims that public publication or a particular hosting arrangement was approved.

No funds need to bridge to Midnight. No recipient needs a Midnight wallet merely to receive a Cardano payout. A reporting operator needs the Midnight proving and transaction infrastructure. Existing multisig signing remains the spending authority.

## 2. Current implementation evidence

Reviewed against this checkout on 7 December 2026; these are code observations, not runtime integration tests.

| Existing component | Evidence and consequence |
| --- | --- |
| [Task and payout models](../prisma/schema.prisma) | `Task` has title, optional description, recipients, and status; it has no spending category. `TaskRecipient` stores integer base-unit quantities as strings. `TaskPayout` links tasks to transactions and tracks Pending/Paid/Cancelled. |
| [Task loading](../src/lib/task-payout/load.ts), [payout state](../src/lib/task-payout/state.ts) | Payable tasks are Done, have recipients, and have no active payout. Current batch limit is 20 tasks; it is not a bound on total recipient or asset rows. |
| [Payout spec](../src/lib/task-payout/spec.ts) | Outputs merge by recipient address and asset across tasks. `metadataMessage` is empty. `recipientsHash` fingerprints task IDs, recipient addresses, asset units, and quantities; it does not cover descriptions or categories. |
| [Preview](../src/lib/task-payout/preview.ts), [confirmation hooks](../src/lib/task-payout/hooks.ts) | Preview binds task origin and recipient fingerprint to a draft token. Confirmation reloads tasks, checks the fingerprint, and inserts payout links. `txJson.tasks` is application provenance, not on-chain metadata. |
| [Proposal pipeline](../src/lib/tx-review/propose.ts) | Confirmation rebuilds against current UTxOs; the final transaction hash can differ from the preview hash. A proposal starts with zero signatures. Do not treat preview confirmation as treasury authorization. |
| [Transaction builder](../src/lib/tx-draft/build-draft-tx.ts) | Metadata is currently attached through the CIP-20 message helper before transaction completion. Structured payout metadata needs a typed path through the shared spec/build/review pipeline. |
| [Completed-output review](../src/lib/tx-draft/outputs.ts) | The builder distinguishes requested lovelace from actual lovelace after minimum-ADA adjustments. Reporting must retain that distinction. |
| [Pending reconstruction](../src/lib/tx-draft/reconstruct-pending.ts) | The editor currently rejects metadata other than the supported CIP-20 message shape. New payout metadata cannot simply be added without deciding preservation/edit behavior. |
| [Task UI rules](../src/components/pages/wallet/tasks/README.md), [payout synchronization](../src/lib/task-payout/sync.ts) | Pending/paid tasks are locked. Paid status follows transaction state changes; it is not independent evidence of block inclusion or sufficient confirmations. |

The current application already has useful payout preparation, review, locking, and reconciliation foundations. The missing work is an approval-bound snapshot, structured metadata, chain-observed receipts, and reporting/proof infrastructure.

## 3. Controlled spending categories

Use stable numeric IDs in the committed representation and readable labels in the interface. Initial taxonomy: `mesh-spend-v1`.

| ID | Code | Label | Includes |
| --- | --- | --- | --- |
| 1 | `product_engineering` | Product & Engineering | Development, product design, testing, technical research, security work |
| 2 | `marketing_community` | Marketing & Community | Promotional content, tutorials, social media, events, community support |
| 3 | `operations` | Operations | Administration, coordination, accounting, general business support |
| 4 | `infrastructure` | Infrastructure | Hosting, storage, APIs, domains, software subscriptions |
| 5 | `other` | Other | Exceptional spending; requires a private explanation during approval |

Rules:

- Every newly reportable task has exactly one category. Split a task before approval if its allocations belong to different categories.
- Categorize work by purpose: developing an integration is Product & Engineering; paying the API subscription is Infrastructure; producing an onboarding tutorial is Marketing & Community.
- Existing tasks start uncategorized, not silently assigned to Other. Require explicit classification before preparing a new reportable payout.
- Review category, amounts, recipients, descriptions, and any Other explanation together. Human signers decide whether the classification is appropriate; the proof only establishes consistency with their approved record.
- Freeze taxonomy version and category assignment in the payout snapshot. Pending changes require cancellation/re-preparation and fresh transaction signatures.
- Do not rewrite settled classifications. Future corrections use a separately authorized amendment, retain the original, and distinguish corrected reports from original approved reports. Amendment implementation is outside the initial release.
- Keep v1 fixed. A later controlled taxonomy revision may add or retire IDs; never reuse an ID or reinterpret historical records.

## 4. Architecture and trust model

```mermaid
flowchart TD
  A[Task details and controlled categories] --> B[Immutable private payout snapshot]
  B --> C[Review exact snapshot and Cardano transaction]
  C --> D[Existing multisig signatures]
  D --> E[Cardano payout with manifest commitment]
  B --> F[Local Midnight proof generation]
  F --> G[Midnight accepts category-proof statement]
  E --> H[Independent Cardano verification]
  G --> I[Signer report verifier]
  H --> I
  J[Complete treasury activity scan for the month] --> I
  I --> K[Batch or monthly report without task descriptions]
```

### Four separate facts

| Fact | How it is established | Remaining trust |
| --- | --- | --- |
| The category arithmetic matches the committed breakdown | Compact circuit recomputes commitments and totals | Circuit correctness, compiler/proof system, recognized deployment and verifier keys |
| The treasury authorized that commitment | Cardano transaction body binds its auxiliary-data hash; verifier checks actual treasury spending authority and accepted transaction | Cardano validation and chain source; a signature does not prove a person read or understood every field |
| Payment occurred as reported | Decode outputs and metadata from a canonical included transaction; apply confirmation and rollback policy | Cardano node/indexer reliability and chosen confirmation policy |
| The month includes all qualifying payouts | Independently enumerate treasury activity, compare the complete eligible set with the report | Complete historical scan and defined treasury/address scope |

**Recommended first release:** a Mesh-operated background observer prepares convenient receipts, but the signer verifier can reconstruct them against a separately configured Cardano source. A database row or Mesh-signed receipt is never sufficient for the combined Verified status. Using a different API removes reliance on the Mesh observer, but still trusts that API; verification against an independently operated node is the stronger option.

A copied metadata commitment on a transaction from another wallet must fail treasury authorization checks. Merely receiving funds at the treasury address is not treasury approval. Initially accept the native multisig payout path with its script identity and funding inputs; proxy/script-based alternatives need their own authority verification before becoming supported report scope.

### Alternatives considered

| Option | Assessment |
| --- | --- |
| Metadata plus ordinary private reports | Lowest complexity. Adequate when consumers receive all details or trust Mesh's aggregation. Does not independently prove category arithmetic while withholding the breakdown. Useful baseline and fallback, clearly labelled unproved. |
| Custom Compact contract with Midnight.js | **Selected integration target.** Small application-specific proof statement, control over disclosure, and reuse of current Cardano payout flow. Requires new circuit and operating infrastructure. |
| EffectStream | Candidate if multi-chain indexing grows. Its Midnight integration observes public state and offers submission adapters; it does not automatically prove Cardano history inside our circuit. Avoid introducing the framework before a small direct integration demonstrates value. [Integration documentation](https://effectstream.github.io/docs/home/chains/midnight/) |
| Trusted observer attestation inside Compact | Possible later: verify a designated observer's signature on payment facts. This makes the observer an explicit trust dependency. It is not the default selected here. Midnight's ZK Loan example demonstrates a signed-attestation pattern. [Tutorial catalogue](https://docs.midnight.network/tutorials) |
| Trustless Cardano verification inside Midnight | Separate research: authenticated headers, consensus/finality and inclusion verification, upgrades, costs, and rollback handling. No suitable general-purpose, production-ready implementation was established by this research. Do not promise this as part of v1. |
| Moving payouts to shielded assets | Different product and settlement model. It would not conceal already-public Cardano payments and is outside this roadmap item's implementation proposal. |

## 5. Metadata and private data design

### 5.1 Three distinct records

1. **Private manifest and review snapshot:** exact task allocation data and the human-readable details reviewed by signers. This is the source for proving.
2. **Public Cardano metadata envelope:** stable batch context and a commitment to the manifest. This is the source of approval binding.
3. **Post-payment receipt and report package:** final transaction/block references, reconciled output mapping, category totals, and Midnight evidence. This is the source for report verification.

Keep database wallet UUIDs and task IDs in the private snapshot. Use a random 128-bit batch ID and random task references in the cryptographic manifest. Identify the treasury externally by its network and authorized payment-script/address scope, not its database UUID.

### 5.2 Public metadata envelope

Allocate a dedicated numeric label after checking the [CIP-10 registry](https://cips.cardano.org/cip/CIP-0010). `PAYOUT_LABEL` below is a placeholder, not an assigned label. Retain CIP-20 label 674 only for an optional generic message such as `Mesh task payout`; never place task titles there. [CIP-20](https://cips.cardano.org/cip/CIP-0020)

Illustrative logical JSON; digest values are placeholders, not computed test vectors:

```json
{
  "PAYOUT_LABEL": {
    "app": "mesh-task-payout",
    "v": 1,
    "batch": "7e203b594c214f008a3f71dce625a940",
    "policy": "mesh-spend-v1",
    "codec": 1,
    "commit": "<64 lowercase hex characters>"
  }
}
```

`v` selects the envelope schema; `policy` selects immutable category/rule definitions; `codec` selects the exact commitment encoding and algorithm suite. Consumers reject unsupported versions instead of guessing. The commitment binds the same batch, policy, and network/treasury context inside the private manifest, preventing substitution across contexts.

The wire envelope uses an integer label and valid Cardano metadata types. Text values must fit 64 **UTF-8 bytes**, not 64 arbitrary characters. A 32-byte commitment encoded as lowercase hex is 64 ASCII bytes. Avoid floating point, JSON booleans, nulls, oversized address strings, and unbounded URLs in this public envelope. Measure the serialized transaction with its eventual witnesses against live protocol limits. [Cardano metadata format](https://developers.cardano.org/docs/build/transaction-metadata/how-to-create-a-metadata-transaction-wallet/)

Do not embed the transaction's own hash in its metadata: adding it changes the transaction body hash. Do not require a Midnight transaction hash before the Cardano payout. The common manifest commitment links the two records, and the later receipt supplies final hashes.

### 5.3 Private manifest example

The example deliberately uses symbolic addresses and hashes. Production encodings must use validated address bytes and real digests; this is a schema example, not a submission fixture.

```json
{
  "v": 1,
  "batchId": "7e203b594c214f008a3f71dce625a940",
  "cardanoNetwork": "mainnet",
  "treasuryScopeHash": "<scope digest>",
  "policyVersion": "mesh-spend-v1",
  "tasks": [
    {
      "taskRef": "<random task reference A>",
      "categoryId": 1,
      "reviewDetailsDigest": "<digest of exact private review details A>",
      "allocations": [
        { "address": "<recipient-A>", "unit": "lovelace", "quantity": "800000000" }
      ]
    },
    {
      "taskRef": "<random task reference B>",
      "categoryId": 1,
      "reviewDetailsDigest": "<digest of exact private review details B>",
      "allocations": [
        { "address": "<recipient-A>", "unit": "lovelace", "quantity": "1200000000" }
      ]
    },
    {
      "taskRef": "<random task reference C>",
      "categoryId": 2,
      "reviewDetailsDigest": "<digest of exact private review details C>",
      "allocations": [
        { "address": "<recipient-B>", "unit": "lovelace", "quantity": "500000000" }
      ]
    }
  ]
}
```

The separate private review snapshot holds database IDs, exact title/description text, Other explanations, and any evidence references. The signer client recomputes each `reviewDetailsDigest` and then the manifest commitment before signing. Descriptions are not merely displayed from a mutable task row next to an unrelated commitment.

The example yields 2,000 ADA for Product & Engineering and 500 ADA for Marketing & Community. Recipient A receives one 2,000 ADA output even though it covers two tasks. Recipient B receives 500 ADA. Fees and change are additional transaction accounting, not category spending.

### 5.4 Encoding and commitment rules

Define `codec = 1` only after the prototype produces shared TypeScript/Compact test vectors. Recommended construction is a typed manifest using Compact's persistent commitment primitive and a fresh secret 32-byte random salt per snapshot. Midnight documents `persistentCommit` as a hiding commitment and warns that its randomness is the application's responsibility. [Commitment guidance](https://docs.midnight.network/guides/build-a-private-smart-contract)

The encoding specification must fix:

- A purpose/domain tag, schema and policy versions, Cardano network identity, treasury scope digest, and batch ID.
- Sorting by task reference and by address bytes/asset identity; merge duplicate allocation keys deterministically before commitment. Reject duplicate task references.
- Validated address bytes; assets represented by policy ID and asset-name bytes, with a distinct ADA representation. Never use token ticker or display name as identity.
- Integer quantities, explicit widths, checked sums, and rejection of negatives, zero allocations, overflow, or ambiguous decimal spellings.
- Length prefixes, list bounds, and padding rules. Padding cannot contribute value. Twenty tasks do not imply twenty allocations: benchmark and set independent row/asset limits.
- Exact text encoding for the private review-details digest, including normalization policy; commit to the same text rendered for approval.
- A separate domain for the public payment-allocation digest and for the private category-report commitment.

Use a salt stored with the immutable snapshot; never regenerate it on retry. The existing unsalted `recipientsHash` is not a privacy commitment and must not be published as a substitute. A manifest commitment is neither encrypted storage nor a backup.

### 5.5 Report and receipt example

The following is the authorized off-chain report shape, not Cardano metadata. A completed receipt would contain real hashes, output indices, confirmation policy, and evidence references.

```json
{
  "v": 1,
  "kind": "batch",
  "scope": "task-board-spending",
  "batchId": "7e203b594c214f008a3f71dce625a940",
  "policyVersion": "mesh-spend-v1",
  "cardano": {
    "network": "mainnet",
    "txHash": "<final transaction hash>",
    "blockHash": "<observed inclusion block hash>",
    "includedAt": "2026-12-07T10:00:00Z",
    "confirmationPolicy": "<versioned policy ID>"
  },
  "categoryTotals": [
    { "categoryId": 1, "unit": "lovelace", "quantity": "2000000000" },
    { "categoryId": 2, "unit": "lovelace", "quantity": "500000000" }
  ],
  "paymentAllocationsDigest": "<canonical recipient and requested-amount digest>",
  "manifestCommitment": "<commitment from Cardano metadata>",
  "reportCommitment": "<commitment to category totals and batch context>",
  "reportOpening": "<secret report salt supplied only with the authorized report>",
  "midnight": {
    "network": "<Midnight network>",
    "contractAddress": "<recognized reporting contract>",
    "circuitVersion": "<pinned version>",
    "txHash": "<accepted Midnight transaction>",
    "statementId": "<statement digest>"
  }
}
```

Add an output-reconciliation appendix containing final output indices, recipient/asset quantities, requested versus actual lovelace, permitted minimum-ADA additions, fee, and change classification. Bind the requested-allocation digest to this appendix. Do not infer allocation by output position alone or treat every output back to the treasury as change: self-payments need explicit classification. Reject ambiguous mapping.

The consumer derives status from evidence; a report's self-declared `verified: true` would prove nothing. It validates the report commitment opening, matches both chains' context, checks the recognized circuit, reconciles payment outputs, and checks treasury authorization and confirmations. An unsupported circuit/codec is unverifiable, not successful.

## 6. Midnight proof statement and disclosure

### Batch circuit

Proposed contract: `MeshPayoutCategoryReport` (application-specific, not an existing deployed service).

Private inputs: bounded task allocation records, review-details digests, manifest salt, computed category totals, and report salt. Public statement: schema/policy/codec, network and treasury context, batch ID, final Cardano transaction reference, manifest commitment, requested-payment digest, and report commitment.

The circuit must:

1. Recompute the manifest commitment from the exact constrained records and salt.
2. Validate allowed category IDs, unique task references, asset identities, positive bounded amounts, and every list length/padding rule.
3. Derive recipient/asset totals from **all** allocation rows and match the public requested-payment digest.
4. Derive category/asset totals from those same rows, with overflow checks, and bind them to the report commitment and full batch context.
5. Reject an inconsistent commitment, supplied total, context, or allocation digest.

No private witness may simply assert `paid`, `approved`, or `total` without the relevant constraints. Midnight explicitly treats witness values as untrusted. [Witness model](https://docs.midnight.network/guides/private-state-witnesses)

This circuit does not verify Cardano headers, signatures, or outputs. A final Cardano transaction hash in its public statement is a binding reference, not proof of inclusion. The independent verifier supplies those missing checks.

Store immutable statements keyed by a digest of the entire public statement, or use equivalent append-only result semantics. Repeated identical submissions are idempotent. An attacker cannot reserve a batch ID with a different root and overwrite or block its legitimate result. Consumers must match the whole statement and recognized contract/version, not the latest row bearing the batch name.

### Disclosure table

| Data | Approval view | Cardano ledger | Midnight ledger | Authorized category report |
| --- | --- | --- | --- | --- |
| Task titles/descriptions and Other explanations | Visible | Never added | Never added | Omitted |
| Internal task/wallet IDs | Available where needed | Omitted | Omitted | Omitted |
| Individual task category/amount allocations | Visible | Hidden behind commitment | Private proof inputs | Omitted |
| Recipient addresses and actual transferred amounts | Visible | Already public | Digest/reference sufficient | Available in payment evidence |
| Batch ID, manifest commitment, policy | Visible | Public | Public | Visible |
| Category totals | Visible | Not required | Commitment by default | Visible with report opening |
| Manifest salt/private snapshot | Authorized access | Never added | Never added | Not required |
| Report opening | Not needed to approve payment | Never added | Never added | Supplied to authorized verifier |

Keeping totals off-ledger is a proposed privacy default. Publishing totals later requires an explicit product decision; private report access controls do not make public ledger fields private. Reports and payment patterns can still reveal information by inference, especially for a one-task batch. Nothing retracts information signers already saw or hides Cardano payment addresses and amounts.

### Monthly proof composition

V1 monthly verification checks every included batch's accepted Midnight statement and report opening, then deterministically sums category/asset totals. It also verifies the independently enumerated Cardano batch set. This delivers a verifiable monthly report without assuming recursive proof support or building a large all-month circuit.

A single succinct monthly proof or on-chain monthly report anchor is optional future work. It would still need an authenticated complete batch set; a proof of sums alone cannot establish that no batch was omitted.

## 7. Monthly reporting and completeness

### Period and accounting policy

- Default month is the half-open UTC interval `[month start 00:00:00, next month start 00:00:00)`.
- Assign payment to the month of canonical Cardano block inclusion, not task completion, preview, signature, submission, or proof-generation time.
- A transaction included at month end but sufficiently confirmed next month remains in its inclusion month; the report waits to finalize.
- Preserve asset units separately. Show ADA in readable units, but calculate with lovelace. No implied fiat valuation or sum across different tokens.
- Show transaction fees and approved minimum-ADA additions separately from category amounts. Include staking deposits or other transaction-side effects as separate accounting if encountered; otherwise reject the unsupported transaction shape.
- Incoming refunds appear as separately identified activity and do not silently reduce original approved-spending totals. Net-spend/refund classification is future work.
- Pending, cancelled, expired, rejected, or rolled-back transactions do not count as paid. Their statuses can appear in a separate activity section.
- Historical payouts without the new commitment cannot be retroactively labelled as cryptographically category-approved. Show them as legacy/unverified if they fall within the declared coverage period.

### Scope and enumeration algorithm

1. Freeze a treasury scope record: Cardano network, authorized payment credentials/addresses and their effective intervals, coverage start, supported payout formats, and authority policy. Scope changes create a new version; a database wallet UUID alone is insufficient.
2. Scan **all relevant treasury spending activity** over the interval against a stable observed chain tip. Use full historical input/address activity, not only current UTxOs, Mesh's database, or a global metadata-label query. Resolve spent inputs to establish treasury participation.
3. Select transactions whose known metadata envelope and treasury authority satisfy the report policy. Record every eligible transaction hash, batch ID, commitment, inclusion block, and codec/policy version.
4. Independently collect untagged transactions, malformed/unknown envelopes, unsupported authority paths, and legacy records into an exceptions section. An application can omit a label, so no on-chain scanner can prove that every unlabelled payment was unrelated to tasks. Disclose that limit.
5. Sort and deduplicate eligible receipts by `(network, txHash)`. Duplicate batch IDs on different paid transactions are exceptions requiring investigation, not a reason to drop one payment. A replayed report package cannot count the same transaction twice.
6. Compare the complete eligible set to the submitted report set, including commitment and statement bindings. Any missing batch/proof/opening prevents complete verified status. Retain verified subtotals with an explicit partial status.
7. Verify every batch, sum exact category/asset totals, and include coverage bounds, source, observed tip, confirmation policy, included set digest, exclusions, and exceptions in the versioned report.
8. Recheck inclusion and coverage when finalizing. A rollback invalidates affected receipts and supersedes derived monthly reports; preserve prior report versions with an invalidated/superseded status.

Use two separate completion labels: **All eligible tagged batches included** and **Treasury activity reconciled**. An exception may allow the first to pass while preventing the second. A statement that all task-board spending is captured also depends on enforcing metadata on every supported task-payout creation path and disclosing legacy/untagged activity.

Proposed monthly package, omitting repeated receipt fields:

```json
{
  "v": 1,
  "kind": "monthly",
  "scope": "task-board-spending",
  "treasuryScopeHash": "<scope digest>",
  "period": {
    "start": "2026-12-01T00:00:00Z",
    "endExclusive": "2027-01-01T00:00:00Z",
    "timezone": "UTC"
  },
  "revision": 1,
  "includedBatches": ["<network:txHash and statement reference>"],
  "includedSetDigest": "<canonical batch-set digest>",
  "categoryTotals": [
    { "categoryId": 1, "unit": "lovelace", "quantity": "2000000000" },
    { "categoryId": 2, "unit": "lovelace", "quantity": "500000000" }
  ],
  "coverage": {
    "source": "<Cardano node/indexer identifier>",
    "observedTipHash": "<tip hash>",
    "confirmationPolicy": "<policy ID>",
    "eligibleBatches": 1,
    "verifiedBatches": 1,
    "exceptions": []
  }
}
```

A zero-spend month also needs a completed activity scan. Never infer zero from an empty application table, an unavailable API, or an unfinished pagination loop.

## 8. End-to-end application changes

### Preparation and approval

1. Add category selection and required Other explanation to task editing and authorized task APIs. Extend loaders to include exact review details and category version.
2. Generate a stable random batch ID and snapshot salt at preparation. Store preview material in an access-controlled expiring staging record, or an equivalently protected mechanism. Existing preview persists nothing; this is an explicit architectural change. Do not put private descriptions or salts in readable JWT claims, audit logs, MCP cards, or URLs.
3. Freeze a snapshot and its commitment. Extend the preview binding beyond `recipientsHash` to cover category, taxonomy, descriptions, explanations, and allocations. Reload/revalidate at confirm under the existing transactional hooks; concurrent edits or payouts invalidate preparation.
4. Extend the typed transaction spec and builder to attach the envelope before completion. Keep the commitment stable across input/fee rebuilding when the reviewed task snapshot is unchanged. Check the resulting metadata in decoded CBOR, not just builder JSON.
5. Before each actual signature, recompute the commitment from the stored snapshot and show the exact task details, categories, payments, and separate transaction overhead. Bind the UI to the final transaction body; if its economics change, require a fresh review. A refreshed transaction hash is never substituted after a signature has been collected.
6. Initially disable generic editing for pending reportable payouts with a clear cancel-and-reprepare route. Later support is allowed only if metadata survives round trips and snapshot-changing edits reset all signatures. Imports and alternate API paths must not strip the envelope or falsely adopt reportable provenance.
7. Atomically link the snapshot, pending transaction, and existing TaskPayout rows. Retries reuse the same artifact. Cancellations retain audit history but cannot create paid report entries.

### Confirmation, proof, and report

8. Observe submission, then inclusion and confirmations separately. Record final transaction/body/auxiliary-data evidence and funding authority. Do not use `TaskPayout.status = Paid` as settlement proof.
9. Match requested payments to final outputs, account for permitted ADA additions, and reject extra/unexplained payment outputs. Record fees, change, and any supported ancillary effects separately.
10. Queue proof generation using the immutable snapshot. Produce category totals and their report commitment, submit to the recognized Midnight contract, and wait for accepted chain evidence. Proof failure never causes the Cardano payout to be submitted again.
11. Make the report available to authorized signers with a verifier that can use their chosen Cardano/Midnight sources. Separate Category proof, Treasury authorization, Payment confirmation, and Monthly coverage statuses. Only their conjunction produces the combined verified result.
12. Assemble monthly reports from verified batches and the independent activity scan. Failed/missing proof jobs remain visible as gaps and can be retried without changing financial records.

Suggested lifecycle: `Prepared -> Awaiting signatures -> Submitted -> Included -> Confirmed`, with separate proof states `Not requested / Queued / Proving / Accepted / Failed`. Rollback and cancellation are explicit states. Report revisions are append-only.

### Storage and recovery

Conceptual additions, to be translated into a reviewed data-model spec before implementation:

| Record | Purpose |
| --- | --- |
| Category policy | Immutable taxonomy IDs, labels, effective policy version |
| Payout snapshot | Encrypted review details and manifest, salt, commitment, batch ID, transaction linkage, state |
| Chain receipt | Final hash, inclusion block/slot/time, observed tip, authority evidence, output mapping, confirmation policy |
| Proof job/result | Idempotency key, expected statement, deployment/version, attempts, accepted transaction, failure state |
| Report revision | Batch or monthly package, scope/period, totals opening, source coverage, exceptions, supersession linkage |

Enforce unique financial identity by chain and transaction hash; constrain legitimate snapshot/batch relationships and report revisions. Encrypt private artifacts at rest, authorize by wallet role, and keep salts out of ordinary logs. Back up encryption keys, snapshots, and proof/report openings together with tested restoration. Database loss must not make an already-paid batch silently disappear from monthly coverage.

For the initial native multisig flow, a reporting operator can export the authorized snapshot into a local proving environment with its own local proof server and Midnight wallet. This operator sees the private data. Hosting a remote proof endpoint is not privacy-neutral: current Midnight guidance warns that proving requests can include private state and key material and recommends local proving. Decide any server/TEE arrangement explicitly after a threat and operations review. [Proof-server guidance](https://docs.midnight.network/guides/run-proof-server)

## 9. Feasibility, dependencies, and limitations

**Assessment:** feasible as a staged integration, with the cryptographic encoding and proof performance still requiring a prototype. The metadata and reporting work fits the existing architecture. No runtime proof, latency, cost, or production-readiness claim is established by this document.

| Area | Finding | Required evidence before release |
| --- | --- | --- |
| Cardano attachment | Builder metadata hook exists; new structured shape is needed | Real decoded CBOR and multisig signatures bind the expected envelope |
| Approval binding | Current recipient hash is too narrow | Category/description mutation tests and signer-side commitment recomputation |
| Compact computation | Witnesses, commitments, and constrained arithmetic fit the intended calculation | Working codec and circuit; negative tests; bounded proof benchmarks |
| Cross-chain verification | Independent checks are selected; no implicit bridge assumed | Verifier reproduces receipt from a separately configured source |
| Monthly reporting | Enumeration plus batch proofs is sufficient for scoped reports | Full pagination/rollback/exception tests and month-boundary fixtures |
| Privacy | Descriptions need not enter either ledger | Review disclosure paths, logs, exports, and proof-server configuration |
| Operations | Requires proof infrastructure, Midnight submission wallet, DUST, indexer and recovery | Measured resource costs, retry isolation, key/backup restoration |

### Current toolchain evidence

The [Midnight compatibility matrix](https://docs.midnight.network/relnotes/support-matrix), checked 7 December 2026, lists ledger 9 with Compact toolchain **0.37.0**, Compact runtime **0.22.0**, Midnight.js **6.0.0**, Wallet SDK **2.0.1**, and proof server **9.0.2**. It also records the scope change to `@midnightntwrk` for Midnight.js while Compact runtime remains under `@midnight-ntwrk`. Pin a complete matrix-compatible set, including generated artifacts, in the prototype.

The [network page](https://docs.midnight.network/relnotes/network) still references Midnight.js 5.0.1 in one upgrade paragraph, and the [deployment guide](https://docs.midnight.network/guides/deploy-and-operate) warns that its examples use ledger 8. Prefer the newer support matrix for dependency selection; do not copy older examples unchanged. Public Preprod/Mainnet RPC and indexer access now use Blockfrost endpoints and credentials. Recheck versions and endpoint availability at implementation time.

Begin on a local network, then Cardano testnet and Midnight Preview/Preprod with explicit independent network IDs. A shared network name is not cross-chain authentication. Production requires a recognized contract address, pinned circuit/verifier identity, upgrade policy, service credentials, and a funded DUST strategy.

Keep the initial circuit in an isolated prototype package so compiler/runtime changes do not destabilize the existing Next.js application. The browser/app consumes a narrow versioned adapter. No repository split is required by this research; choose packaging after the prototype.

### Limits that must remain visible

- Public Cardano transfers remain public. Hiding descriptions is not private payroll or recipient anonymity.
- Correct category arithmetic cannot prove that a human chose a truthful category, completed real work, or reviewed the screen.
- A commitment cannot recover private data, prevent an authorized viewer copying it, or remove information already disclosed.
- Metadata omission, legacy transactions, unsupported authority paths, indexer gaps, and off-scope addresses limit completeness claims.
- Current report proofs do not prove a task was never paid in some other wallet/batch. The application prevents ordinary duplicates; global duplicate-work detection would require a separately designed identity/nullifier policy.
- Midnight and Cardano complete independently. A paid batch can temporarily have no proof; proof failure is a reporting problem, not grounds to pay again.
- A deployment upgrade can change the meaning of verification. Preserve historical verifier versions, reject unknown upgrades, and never silently reinterpret old statements.

## 10. Implementation work packages and gates

All work below is future implementation. The roadmap research item is complete when this plan is linked; these unchecked items are not prerequisites for research completion.

| Phase | Work | Exit evidence |
| --- | --- | --- |
| 0. Freeze protocol | Specify label choice, codec, disclosure policy, treasury authority scope, confirmation policy, category IDs, bounds, and report formats | Reviewed spec with exact test vectors and recorded choices from section 12 |
| 1. Feasibility prototype | Compile a small Compact contract, match TypeScript commitments, prove the three-task example, verify a report opening | Real local proof, false-total rejection, benchmark results; go/no-go for full integration |
| 2. Categories and snapshots | Task UI/API validation, immutable snapshots, protected preview storage, complete change binding | Signers review exact committed details; concurrent edits/retries cannot substitute records |
| 3. Cardano metadata | Typed spec/build/review plumbing, decoded metadata checks, signing/import/edit protection | Confirmed testnet multisig payout carrying the intended commitment and preserved metadata |
| 4. Receipts and verifier | Chain observer, output reconciliation, scope/authority validation, confirmation/rollback lifecycle | Another configured source reconstructs the same valid receipt and rejects altered evidence |
| 5. Batch reporting | Proof jobs, local proving workflow, DUST operations, accepted statement lookup, category report viewer/export | End-to-end batch verification without task descriptions; retry never resubmits payment |
| 6. Monthly reporting | Full activity scan, period assignment, exception handling, deterministic aggregation, report revisions | Complete multi-batch month, omission detection, zero month, and rollback demonstrations |
| 7. Release preparation | Circuit review, bounded load testing, key/backup recovery, compatibility lock, operator documentation | Recorded acceptance evidence and explicit deployment decision |

Phases 2-6 may be developed after the prototype gate, but a production Verified label requires all corresponding checks. Estimate engineering time only after phase 1 measures proof complexity and storage/provider constraints. Do not equate a compiler passing with production readiness.

Implementation touchpoints include `task-payout/*`, `tx-review/*`, `tx-draft/*`, task routers and REST handlers, task/signing UI, pending import/edit paths, chain observation, and new reporting/proof modules. Keep human/bot authorization consistent. If new REST reporting routes are added, update Swagger and relevant bot documentation. MCP may prepare unsigned drafts under its existing scope; it must not gain signing or broadcasting privileges.

## 11. Validation and acceptance plan

Use synthetic descriptions and test funds throughout development. Save reproducible evidence, not only screenshots of a success badge.

| Scenario | Required result |
| --- | --- |
| Three tasks, two categories, merged recipient | 2,000 ADA engineering and 500 ADA marketing; two intended recipient outputs; category proof and chain checks agree |
| Same recipient in different categories | One merged output still reconciles to all private category allocations |
| Multi-asset task and minimum-ADA addition | Separate asset totals; extra ADA reported separately; no invented token decimals or category amounts |
| Category/description/Other explanation changed after preview | Confirmation or pre-sign validation refuses stale snapshot; fresh approval required |
| Metadata omitted or modified in an import/editor/API path | Reportable flow fails closed; no silent metadata stripping |
| False totals, changed salt/context, dropped allocation, invalid category, overflow | Proof generation/verification fails; result not accepted |
| Forged receipt, copied commitment from another treasury, wrong network/transaction | Combined report verification fails even if an unrelated Midnight proof is valid |
| Changed fee/input set before signatures | Final transaction is reviewed and bound correctly; task commitment remains consistent or preparation is invalidated |
| Cancellation, expiry, failed submission, duplicate job | No paid report from an unconfirmed draft; no second payment on proof retry |
| Generic on-chain Paid badge but no confirmed inclusion | Reporting remains unconfirmed |
| Missing batch or unknown metadata in a month | Explicit partial/exception state; totals never presented as complete |
| Duplicate batch IDs on two transactions | Both payments surfaced as an anomaly; neither silently discarded |
| Month-end inclusion with later confirmation | Assigned to inclusion month and finalized only when policy is met |
| Rollback after report generation | Affected receipt/report invalidated; new revision preserves history |
| Empty month, pagination failure, mismatched providers | Zero only after complete scan; failures/disagreement remain visible |
| Authorized category report export | No titles, descriptions, internal task IDs, manifest salt, or private snapshot |
| Restore from backup | Reproduce commitment and proof inputs; recover report openings and identify all paid batches |
| Maximum supported tasks/rows/assets | Record circuit size, proving time, peak RAM, DUST usage, transaction size, and verification latency |

Run relevant existing payout, transaction-draft, signing, API authorization and MCP-boundary tests when implementation changes those paths. Add protocol tests focused on the invariants above, then Cardano/Midnight integration tests and signer UI acceptance. Choose supported row limits and operator hardware from measured results; do not invent throughput or costs in advance.

## 12. Remaining decisions and evidence needed

These do not block the research deliverable. They are explicit implementation gates.

| Decision | Recommended direction | Evidence/owner needed |
| --- | --- | --- |
| Metadata label | Dedicated registered/documented application label | Developer checks current registry and records collision/registration decision before live use |
| Commitment codec and bounds | Typed persistent commitment with fresh secret salt | Cryptographic implementer produces cross-runtime vectors, range checks and benchmarks |
| Who operates proving | Authorized treasury reporting operator, locally initially | Treasury selects operator, backup custodian, machine and DUST budget |
| Visibility of category totals | Private report plus on-chain report commitment | Product/treasury confirms whether any public category publication is wanted |
| Confirmation policy | Versioned threshold and rollback handling | Cardano operator sets network-appropriate depth/time, monthly close delay, and source policy |
| Coverage and authority | Native multisig scope first; explicit addresses and activation date | Treasury records scope and legacy/unsupported handling; proxy paths require extra verification work |
| Independent verification deployment | Downloadable verifier or signer client with configurable sources | Prototype establishes source availability, historical coverage, credential handling and reproducibility |
| Contract upgrades | Versioned recognized deployments/verifier keys with historical verification | Maintainers choose release/upgrade authority and publish a verification manifest |
| Performance and cost | Bound circuit inputs; monthly composition of batch proofs | Phase 1 and load tests measure costs before scheduling production work |

The use-case question is resolved: **Mesh treasury signers verify category spending while task descriptions remain outside reports.** The integration-target question is resolved: **a dedicated Compact reporting contract via Midnight.js, combined with independent Cardano verification.** No named third-party dApp or asset bridge is required.

## 13. Roadmap proof of completion

- [x] Existing bulk payout flow and metadata attachment points reviewed (section 2).
- [x] Consumer, use case, approval visibility and categories defined (sections 1 and 3).
- [x] Integration approach and alternatives assessed (section 4).
- [x] Versioned metadata, private task/batch manifest, receipt and monthly examples proposed (sections 5 and 7).
- [x] Public/private disclosure, commitment verification and trust limits specified (sections 4-6).
- [x] End-to-end data flow, monthly completeness, operations and recovery described (sections 7-8).
- [x] Feasibility, current dependencies and unresolved implementation gates recorded (sections 9 and 12).
- [x] Implementation phases and validation evidence defined (sections 10-11).
- [x] Plan linked from the feature scope and narrative roadmap; roadmap status describes research completion only.

This document completes the requested research/planning artifact. It does not assert that metadata changes, circuits, reports, tests of the proposed integration, or deployments have been implemented.
