# Migrate Mesh Multisig from Blockfrost to Koios

Proposed 27 December 2026. Reviewed against [preprod at ff19cd4b](https://github.com/MeshJS/multisig/commit/ff19cd4b84cf6982af98dc58a297ca8420f32617) after [PR #492](https://github.com/MeshJS/multisig/pull/492) added parallel transaction risk lookups. All six phases are implemented locally. The [PR description and release checks](#single-pr-and-release-checks) separate local evidence from live Preprod and deployment checks.

**Target Preprod by 29 December and Mainnet by 15 January.** [Blockfrost's shutdown notice](https://blog.blockfrost.io/blockfrost-is-shutting-down/) gives 30 December 2026 for Preprod and IPFS and 31 January 2027 for Mainnet. It gives no cutoff hour. [Demeter's instructions](https://demeter.run/docs/blockfrost) cover its own compatible service. Koios has different operations, request bodies and responses.

**Decide before scheduling the merge.** Identify which deployed builds, background jobs and CI runners serve each network. If a single build serves both networks, Phase 6 makes the first deployment a cutover for both. In that case, move the Mainnet checks up to the Preprod deadline. The January window only applies to deployments that can stay on their previous build independently.

Success means every chain request controlled by this project uses Koios on both networks, including browser, server, scheduled jobs, scripts and tests. Keep the existing UI, REST v1, tRPC, bot and MCP contracts. Leave signing and submission delegated to external CIP-30 wallets where the app already does so. Their private infrastructure is outside this migration.

**Scope for every phase.** Replace Blockfrost calls and adapt Koios responses to the existing contracts. Preserve signing thresholds, certificate flows, transaction storage, input selection and pending transaction behaviour. No database migration, new submission tracking, new wallet features or unrelated fixes are part of this PR. Record any unrelated issues separately.

## One branch, six phases, one pull request

Work on one migration branch based on `preprod`. Each phase should leave the branch buildable and include its own tests. Keep existing call sites working until their replacement is ready. The changes ship together so no intermediate commit needs to be deployed.

**André makes every commit.** For each phase, the implementing agent changes only that phase's scope, runs the focused checks and typecheck, then reports the changed files, results, unresolved issues and suggested commit message. Leave the changes unstaged and pause for André to review and commit before starting the next phase. Do not stage or commit changes on André's behalf. If a check fails, fix it within the phase or flag the blocker explicitly.

| Done | Phase | Suggested commit for André |
| --- | --- | --- |
| [x] | 1. Transport and baseline | `feat(koios): add shared transport and chain data contracts` |
| [x] | 2. Transaction building, evaluation and submission | `feat(koios): support transaction building, evaluation and submission` |
| [x] | 3. Wallet and discovery | `feat(koios): migrate wallet data, staking and multisig discovery` |
| [x] | 4. Governance | `feat(koios): migrate governance queries and deadline jobs` |
| [x] | 5. CI and configuration | `test(koios): migrate browser tests, CI and runtime configuration` |
| [x] | 6. Cleanup and verification | `chore(koios): remove Blockfrost integration and update runbooks` |

Open **one PR into `preprod` after Phase 6**. Review the commits in order and run the release checks on the combined change. The main risk is discovering a cross-feature failure too late for the Preprod cutoff. Test the transaction path early and allow time for the two live workflows, which share test wallets and run serially.

## Proposed schedule

| Target | Work and dependencies | Evidence needed to advance |
| --- | --- | --- |
| Dec 27 | Phases 1–2. Capture redacted fixtures before Preprod closes. Check IPFS dependencies now. | Read a funded Preprod wallet, build a native transaction and evaluate a Plutus transaction with additional inputs. |
| Dec 28 | Phases 3–6. Test the branch without Blockfrost credentials or connectivity. Open the single PR after André's final commit. | Run the combined checks below, including the live Preprod jobs. Start Mainnet read-only comparisons. |
| Dec 29 | Merge after review and passing checks. Deploy to all Preprod callers, including CI, scheduled jobs, public demos and the Preprod option on production. | Record the release SHA and results. If incomplete, use the outage procedure below. |
| Jan 4–15, 2027 | Complete Mainnet rollout of the same reviewed code. Check load and read parity before expanding traffic. | No unexplained critical differences. Monitor normal authorised submissions and confirmations. No synthetic Mainnet spends. |
| By Jan 22 | Retire old credentials after the observation window. | Verify both deployments operate without Blockfrost. |

Dates are proposed targets. The network selector and the Git branch are separate. A merge to `preprod` alone cannot establish that all Preprod callers have moved.

Use separate read-only comparisons against the previous release or saved fixtures. Never send a transaction through both providers.

## Findings and proof still needed

- [get-provider.ts](../src/utils/get-provider.ts) uses the project adapter for wallet reads. Both Mesh Koios implementations inspected in the lockfile throw on `fetchCostModels()` and return an empty array on address lookup failures. Keep the adapter's explicit errors and complete pagination.
- [completeTxWithFreshCostModels.ts](../src/lib/completeTxWithFreshCostModels.ts) uses the same snapshot as Mesh to recompute the script-data hash. UTXOS and governance now use validated Koios operations. Phase 6 removed the legacy reader, proxy and key configuration.
- [Koios governance helpers](../src/lib/governance/koios.ts), [drepVotes](../src/pages/api/governance/drepVotes.ts) and [txGovernance](../src/pages/api/governance/txGovernance.ts) now use the [shared transport](../src/lib/server/koios/transport.ts). Phase 1 replaced the silent 4,000-row cutoff with range checks and an explicit error if a read cannot finish within 20 pages.
- Pinning uses `src/pages/api/pinata-storage/` and reads use [gateway fallback](../src/lib/ipfs.ts). No direct Blockfrost IPFS client was found. Check deployed gateway overrides, external jobs, pins and webhooks before Dec 30. Repin any Blockfrost-only content independently and verify existing CIDs, avatars and rationale anchors.

### Read-only verification on 27 December

The [Koios OpenAPI file](https://raw.githubusercontent.com/cardano-community/koios-artifacts/master/specs/results/koiosapi-mainnet.yaml) reviewed was **v1.5.0rc**. Treat it as a reference. Save sanitized examples from each deployed network, validate required fields at runtime and test for changes to response shapes.

| What was checked | Result and implication |
| --- | --- |
| Both networks | `tip`, `epoch_info`, V1/V2/V3 cost model arrays, proposals, votes and Ogmios `queryNetwork/tip` responded. Label 1854 resolved through `tx_by_metalabel` followed by `tx_metadata` or `tx_info`. Preprod also returned extended UTxO and native script fields. |
| [Five recorded Plutus cases](evidence/plutus-acceptance-2026-10-27.json) | All five Preprod transactions matched the recorded ID, block, fee, funding input and collateral reference. Both inline cases matched datum bytes. The sampled `tx_info` and `tx_cbor` JSON omitted `valid_contract` even though the specification lists it. Decoding `tx_cbor.cbor` with CSL returned `is_valid() === true` in all five cases. |
| Limits of the check | Historical successes do not exercise failed scripts, current collateral availability, ledger cost ordering, a live evaluation or submission, or production load. Keep those checks in the phases below. |

## Phase 1 — Shared Koios transport and contracts

Capture redacted examples of the same historical transactions, wallet outputs, registrations, governance records and same-epoch parameters for both providers. Run a clean lockfile install and record baseline failures. Verify the IPFS configuration described above before the shutdown.

1. Extract the transport from `src/lib/governance/koios.ts` into a server-only module usable by Next.js and Node scripts. Allow only network 0 → `https://preprod.koios.rest/api/v1` and 1 → `https://api.koios.rest/api/v1`. Reject unknown IDs and mismatched addresses. Remove the opposite-network retry in `stats/run-snapshots-batch.ts`. Isolate caches and in-flight requests by network.
2. Define typed operations for the Mesh fetcher, evaluator and submitter. Build the Koios adapter alongside the current factory. Implement address UTxOs and historical transaction outputs first so Phase 2 can use real inputs. Leave `getProvider(network)` unchanged until its callers have migrated.
3. Add validated same-origin browser operations and a lightweight client that avoids Mesh/WASM on public pages. Server handlers and scripts call the underlying service directly. Preserve method restrictions, CORS, validation, per-IP limits and bounded request bodies. Never forward arbitrary paths, filters or JSON-RPC methods.
4. Configure one optional server-only `KOIOS_TOKEN` for Preprod and Mainnet. Keep it out of client bundles, build arguments, logs and errors. Restrict authenticated requests to the configured Koios origin. Only retry idempotent reads, including read-only POSTs, within a timeout and attempt budget. Respect `Retry-After` when present. Split oversized read batches on 413, never signed CBOR or evaluation requests.
5. Translate page/count/order to stable ordering with limit/offset or a cursor for GET and POST reads. Check `Content-Range` where available. Test ties, exact boundaries, duplicate rows, smaller upstream page limits and a failed second page. Match batched results by ID, never array position. Report missing rows and truncation explicitly. Map genuine absence to each caller's empty, inactive or missing result. Surface transport, schema, authorization and rate errors separately. Preserve `fresh=true` and bypass caches for spend checks. Keep amounts as decimal strings or bigint throughout.
6. Account for [transaction risk review](../src/lib/tx-risk/transaction.ts) when sizing the transport. The resolver already runs up to `RISK_LOOKUP_CONCURRENCY` (currently 8) lookups per review. Apply the shared Koios request limit across reviews and paginated reads. Keep the resolver's single shared retry for a failed address lookup and avoid multiplying attempts with automatic transport retries. Evict rejected promises so the retry makes a fresh request.

**Capacity check.** [Koios publishes](https://www.koios.rest/tiers.html) 5,000 requests/day on Public and 50,000 on registered Free, both at 100 requests per 10 seconds. Tokens work across networks. Mainnet usage is separate from the combined Preprod and Preview allowance. Count actual upstream calls across replicas, cold wallet refreshes, hourly reminders, daily snapshots, CI and polling. Record peak ten-second and daily demand with headroom, the selected tier and a token renewal owner before rollout. Reserve capacity for transaction operations when background reads spike. A per-process concurrency limit alone cannot enforce those quotas.

**Phase 1 checkpoint.** Test routing, cache isolation, pagination, request guards and error handling. Compare one funded and one empty wallet. A failed lookup must never appear as an empty wallet. Version the existing `blockchain-cache.ts` keys so cached payloads from the old provider cannot cross the migration.

### Phase 1 evidence, 27 December 2026

The local dependency tree differed from the lockfile, so verification used an isolated copy with `npm ci`. Typechecking passed before and after the changes. All 76 focused tests passed. The full Jest run passed 3,090 tests and skipped two. Targeted ESLint reported nine existing warnings in the snapshot handler and no errors.

The [reader tests](../src/__tests__/koiosReader.test.ts) use synthetic addresses, references and quantities. The following paired read-only samples omit identifiers and signer data. Counts reflect a single observation and can change.

| Same record on each provider | Blockfrost | Koios |
| --- | --- | --- |
| Live output on each network | `tx_hash`, `output_index`, `amount[unit=lovelace].quantity` | Matching `tx_hash`, `tx_index` and decimal `value`. Both samples had `is_spent=false`, `asset_list=[]`, no datum and no script. |
| Historical transaction on each network | `txs/{hash}/utxos` output index, address and lovelace | `tx_info.outputs` matched the output count and all three fields by index using `payment_addr.bech32` and `value`. |
| Registration on each network | Label 1854 `json_metadata.participants` | Matching `metadata["1854"].participants`. Other rows with that label lacked participants. Skip those during registration discovery. |
| Proposals, Preprod | `info_action` expiration 340, expired `treasury_withdrawals` 334 | `InfoAction` 340, `TreasuryWithdrawals` 334 |
| Proposals, Mainnet | `treasury_withdrawals` expiration 682, expired 675 | `TreasuryWithdrawals` 682, expired 675 |
| Parameters, Preprod epoch 334 and Mainnet epoch 676 | `min_fee_a=44`, `min_fee_b=155381`, `key_deposit="2000000"` | All three values matched for the same epoch on each network. |

The new reader returned 7 live outputs on the sampled Preprod address and 64 on Mainnet. A synthetic empty address on each network returned zero. The existing vote and title reads also succeeded on each network. These checks used public Koios access. The app provider remains unchanged.

Local IPFS settings use Pinata with no Blockfrost gateway override found. Deployment overrides, external pins, jobs and webhooks still need an operator check. The transport limits each network to eight active requests and 100 starts per ten seconds per process. Confirm aggregate usage, daily allowance and token ownership before rollout.

## Phase 2 — Transaction building, evaluation and submission

Use the Phase 1 adapter explicitly in transaction builders and submission paths. Keep unrelated readers on their existing provider until their phase. Test submission with controlled responses here and reserve live broadcasts for the designated Preprod workflows.

| Existing path | Koios implementation and release check |
| --- | --- |
| `get-tx-builder.ts`, `completeTxWithFreshCostModels.ts`, `tx-draft/` | Read `tip`, `epoch_params` and `cli_protocol_params`. Share a validated snapshot per network and epoch. Supply both the Mesh tuple and CSL language map from the same ordered arrays. Refresh at rollover and before final hashing. Reject missing or unordered models. Compare fees, deposits, execution limits, collateral and script-data hashes against fixed transactions for every supported language. |
| Mesh evaluator, proxy builders, `evaluate-plutus.ts` | Call [Ogmios evaluation](https://ogmios.dev/mini-protocols/local-tx-submission/#evaluating-transactions) via Koios `POST /ogmios`. Allow only `evaluateTransaction` on this operation. Map purpose, index, CPU and memory. Detect JSON-RPC errors even on HTTP 200. Retain budget coverage, ledger checks and final validation. |
| `createPendingMultisigTransaction.ts`, `signTransaction.ts`, `useTransaction.ts`, `transaction-card.tsx` and UTXOS | Send signed bytes as `application/cbor` to `POST /submittx`. HTTP 202 with a matching 64-hex transaction ID means accepted for submission. Confirm separately. Preserve explicit ledger rejections for witness recovery. Never automatically retry or repair after an ambiguous response. Preserve signer thresholds. |

**Evaluation fixtures.** The installed Mesh helper converts asset quantities to JavaScript numbers and omits datum and script fields in its Koios additional UTxO mapping. Test an unconfirmed parent transaction, multi-asset values above the safe integer range, inline datums and reference scripts. Preserve exact values and required fields in the Ogmios payload or reject unsupported inputs before signing. If the epoch changes mid-build, refresh the entire parameter snapshot and rebuild before collecting signatures.

**Preserve submission behaviour.** Use the Koios submitter at the existing browser and server call sites. Keep immediate submission before pending row creation when the existing signer rules allow it. Keep [signTransaction.ts](../src/pages/api/v1/signTransaction.ts) and [freeUtxos.ts](../src/pages/api/v1/freeUtxos.ts) on their current state and error conventions. Keep MCP proposals unsigned and leave certificate signing rules unchanged.

**Ambiguous responses.** Calculate the transaction ID from the original CBOR. If the request times out or returns a malformed or mismatched response, report the ID and stop. Test that neither the transport nor witness recovery sends another request in that case. The existing v1 input filter can release inputs after a submission error. Check the original ID on chain before retrying manually. Persistent reservations and automatic reconciliation are outside this PR.

**Phase 2 checkpoint.** Build a native transaction and run a live Preprod Plutus evaluation without broadcasting. Check script-data hashes, additional inputs, budget coverage, rejection and ambiguous timeout handling. Stop here if the evaluator or cost models cannot be verified.

### Phase 2 evidence, 27 December 2026

The integrated builder produced an unsigned 166-byte payment with a 168,581 lovelace fee. Preprod epoch 334 and Mainnet epoch 676 returned V1/V2/V3 cost arrays of 332, 332 and 350 elements. The five [acceptance fixture](../e2e/fixtures/plutus-acceptance.json) cases below used synthetic inputs and live Preprod evaluation. CSL recomputed each final hash from its redeemers, datum witnesses and language-specific cost array. A second evaluation of each completed transaction fit the serialized budgets.

| Language and datum | Memory | CPU | Fee in lovelace | Script-data hash |
| --- | ---: | ---: | ---: | --- |
| V1 supplied | 1,100 | 160,100 | 175,081 | `57ec72c27b885d4bd8fe7728e583c4797fc4549e37c9945d499b3e4371079f7d` |
| V2 inline | 1,100 | 160,100 | 174,905 | `0330acafc1053021d5bc06b559d80c40ad70ee96d302be08f736954dc27d1fb3` |
| V2 supplied | 1,100 | 160,100 | 175,169 | `4b3df7fbffd903d718ba72494b285a36c6e2bf299359e4a55a00c5f41b437779` |
| V3 inline | 500 | 64,100 | 174,643 | `9eb87d643dc46188f15ea1d12dc55d18bce8b4306ec72d12ae8eeae985299fc4` |
| V3 supplied | 500 | 64,100 | 174,907 | `77d9b275c6965a1998d3bd5baee924192792120a30755704bfc783cab8f50b6d` |

An additional V2 run passed with an unconfirmed parent carrying 9,007,199,254,740,993 asset units, an inline datum and an additional Plutus reference script. The evaluator rejects unsupported native reference scripts in additional inputs. An epoch change invalidates the draft and requires a rebuild before signing. All live calls were reads or unsigned evaluations. [Submission tests](../src/__tests__/koiosTransactions.test.ts) use controlled responses for acceptance, rejection, timeouts and unexpected hashes. Live submission remains a Preprod workflow check.

Verification used a clean lockfile installation in an isolated checkout. TypeScript passed. Jest passed 3,100 tests and skipped the two opt-in bot database tests. ESLint reported 262 warnings and no errors across the changed source files. The Prisma schema and migrations match Phase 1.

## Phase 3 — Wallet, discovery and history

Migrate wallet and history callers to the Phase 2 adapter. Switch `useUTXOS.ts` from [the catch-all proxy](../src/pages/api/blockfrost/%5B...slug%5D.ts) to the validated operations. Exercise the lockfile's UTXOS SDK with its injected fetcher and submitter. Keep its separate project ID. Update affected browser mocks alongside each caller.

Test each transformation against caller expectations on both networks. Keep the raw Koios shapes inside the adapter. Preserve exact quantity strings in the adapter, including values above `Number.MAX_SAFE_INTEGER`. Keep existing balance calculations unchanged.

| Consumers | Koios operations | Required behaviour |
| --- | --- | --- |
| Wallet loader, balances, UTxO selector, `freeUtxos`, snapshots, proxy audit, risk, collateral and MCP review | `address_info`, `address_utxos` with `_extended: true`, `utxo_info`, `tx_info` | Map `tx_index` to output index, `value` to lovelace, and `asset_list` to policy plus asset-name hex and quantity. Preserve datum hash, inline bytes and script references. Derive the wallet's full amount list from live outputs. A failed second page in `utxoSelector.tsx` must not look like the end of the list. |
| `useTxFlowData`, mobile history, public demo, transaction router, proxy setup and cleanup | `address_txs` then batched `tx_info` and, where needed, `tx_cbor` | Request `_inputs`, `_assets`, `_withdrawals`, `_certs`, `_scripts`, `_bytecode`, `_metadata` and `_governance` as required. Map `tx_timestamp`, `tx_block_index`, `fee`, deposits, certificates and separate collateral/reference fields. Verify proxy state transitions against confirmed outputs. |
| `label1854Index`, `lookupMultisigWallet`, `resolveRegistrationScript`, `resolveScript` | `tx_by_metalabel?_label=1854` then batched `tx_metadata` or `tx_info`, plus `script_info` | Extract `metadata["1854"]` as registration JSON. Restore oldest-first order using block height and transaction index, including ties. Preserve the shared cache, participant filtering and native script signer extraction. Check native JSON or decode bytes, verify the script hash and handle missing or Plutus scripts separately. |
| Assets, ADA Handle, proxy recovery | `asset_info`, `asset_addresses`, `asset_history`, `tx_info` | Preserve registry and on-chain metadata, decimals, empty asset names, mainnet handle policy, mint versus burn and original mint inputs. Verify exact auth-token identity before adopting a proxy. |
| Staking, import, invites, pool selector, review cards and bot certificates | `account_info`, `account_addresses`, `pool_list`, `pool_info`, `pool_metadata` | Map registration from `status`, delegation from `delegated_pool` and `delegated_drep`, and distinguish total balance, rewards earned, withdrawals and available rewards. Ignore stale delegation after deregistration. Test special DRep choices. Preserve pool hex and bech32 IDs. Koios saturation is already a percentage. Convert once for [PoolSelector](../src/components/pages/wallet/staking/poolSelector.tsx), which multiplies by 100. Test null and over-100% values. |

**Historical and live outputs.** Keep `fetchUTxOs(hash, index?)` capable of resolving past outputs, including spent ones. For proxy funding and collateral, check the exact reference and expected address in [proxyUtxos.ts](../src/lib/server/proxyUtxos.ts) and [resolveUtxoRefsFromChain.ts](../src/lib/server/resolveUtxoRefsFromChain.ts). Require a fresh live match or an explicit `is_spent: false` from `utxo_info` for the requested `hash#index`. Never infer spendability from a historical output or a missing row. Preserve the pending-input exclusions in `freeUtxos` and MCP's use of that handler.

**Phase 3 compatibility follow-up.** Preserve every transaction listed by `address_txs` when a `tx_info` detail is missing, malformed or unavailable. Keep the listed hash, block height and time, with empty inputs and outputs for affected entries. Use the ledger index when available. If it is missing, `tx_index: -1` marks an unknown position and ties retain hash order. Listing failures and direct transaction lookups still report errors. Include Koios's separate `collateral_output` in historical lookups by its original output index, subject to the same hash, index and network validation as ordinary outputs.

**Script validity.** Share a validity reader between [token flow](../src/utils/token-flow/from-onchain.ts) and the evidence checks in Phase 5. If `valid_contract` is absent for a script transaction, fetch its indexed CBOR, verify the transaction ID and read `csl.Transaction.from_hex(cbor).is_valid()` on the server. Missing or conflicting evidence is an unknown outcome. Test a failed-script fixture where only collateral moves and no ordinary transfers, minting or certificate effects are shown.

**Transaction risk review.** Preserve parallel resolution of distinct spending, collateral and reference inputs. Match each historical output by hash and index, then verify it against live UTxOs at the same address. Share one live lookup per address within a review. Keep results in transaction order even when responses arrive out of order. A persistent failure must leave only the affected inputs unresolved and the review incomplete. Stop starting new lookups when a review is superseded and discard stale results.

**Phase 3 checkpoint.** Run [txRiskLookups.test.ts](../src/__tests__/txRiskLookups.test.ts) and add a Koios adapter test with mocked HTTP responses. Verify that concurrent inputs at one address share a single retry after a 429 and that persistent failures never become empty balances. Check the wallet builder, pending signer review and unsigned MCP preview. Compare complete multi-page balances, token flows, reserved inputs, staking status and recovered signers with the fixtures. Verify UTXOS connect and network change and proxy recovery.

### Phase 3 evidence, 27 December 2026

- [Wallet reads](../src/utils/get-provider.ts) translate existing calls into validated operations. The browser sends named requests to `/api/koios`. The wallet loader shares a live snapshot between the amount list and coin selection. History joins transaction details in batches. Proxy recovery checks the exact token and funding inputs, and spendability checks use fresh live outputs.
- Read-only checks on Preprod and Mainnet covered balances, history, asset metadata, stake accounts and addresses, 100 pools per network, pool metadata and native script hashes. The label 1854 sweeps found 91 registrations on Preprod and 178 on Mainnet, including 81 and 171 respectively with participants. These counts describe the check date only.
- Replayed all five [saved Preprod Plutus cases](evidence/plutus-acceptance-2026-10-27.json) through the history adapter. Indexed CBOR validity, fees, funding inputs and collateral references matched. No transactions were broadcast.
- The [history tests](../src/__tests__/koiosWallet.test.ts) cover partial results and failed batches. The [reader tests](../src/__tests__/koiosReader.test.ts) cover collateral returns and invalid references. Follow-up read-only checks loaded five history entries with details on each network and resolved Mainnet collateral return `d6e9540f0f36c9a528ef610b1b7d550552edfd88d3140e1506a2fa666f2a0c7a#4` in both the full output list and the indexed lookup.
- [Adapter tests](../src/__tests__/koiosWallet.test.ts) cover pagination, exact amounts, shared retries, invalid scripts, ledger order, staking, assets and discovery. The locked UTXOS SDK 0.1.5 initialized on network IDs 0 and 1 and used the expected read and submission routes with mocked HTTP. Real popup login, switching networks in a connected session and funded workflows remain release checks.

Verification used an isolated install from the lockfile. TypeScript and the production build passed. Jest passed 3,112 tests and skipped two opt-in bot database tests. ESLint reported 162 warnings and no errors across changed TypeScript files. All four mocked [recipient browser tests](../e2e/tests/recipients.spec.ts) passed against the production build, including wallet history and both transaction builders. The build used placeholders for the two public Blockfrost variables still required by the environment schema. Phase 5 removes that requirement.

## Phase 4 — Governance and scheduled jobs

- Remove the raw REST fallback in `src/lib/governance/provider.ts` and direct requests in `botBallotsUpsert.ts` and `proxyDRepInfo.ts`. Share the new operations with `governanceActiveProposals.ts`, `drepInfo.ts`, the public explorer, wallet governance, proxy and Hydra flows, vote builder, tRPC tallies, review cards and notifications.
- Use `drep_list` with batched `drep_info` and `drep_metadata` for profiles and stats. Use `drep_updates` and `drep_delegators` for history and proxy checks. Preserve key versus script credentials when converting CIP-105 to CIP-129. Test missing metadata and retired DReps.
- **Separate registration from activity.** Both networks returned registered DReps with `active: false`. [Koios computes activity separately](https://github.com/cardano-community/koios-artifacts/blob/master/files/grest/rpc/governance/drep_info.sql). Use `drep_status` for registration decisions in [drep-status.ts](../src/lib/governance/drep-status.ts), wallet and proxy certificate flows, v1 and MCP. Keep the existing registration meaning of v1 `active`. Use Koios `active` for current activity and `expires_epoch_no` for expiry. An inactive registered DRep must not trigger duplicate registration.
- Use `proposal_list` for details, status, metadata, parameter changes and withdrawals. Map `proposal_tx_hash` and `proposal_index` to the existing hash and certificate index. Preserve the identifiers accepted by existing callers. Preserve anchor resolution, status precedence, `includeRatified` and pagination semantics. Keep the advisory ballot existence check in `botBallotsUpsert.ts` tri-state. A confirmed miss differs from an unavailable provider. Required draft registration checks must surface outages.
- **Preserve the public expiration value.** Both providers returned the same `expiration` for matching current and expired proposals on both networks. Preserve that boundary E in v1, including nulls, and keep terminal status fields unchanged. Only derive E−1 for calculations that require the last votable epoch, including [ballot reminders](../src/lib/notifications/ballotDeadlines.ts). Check `tip.epoch_no`, `epoch_info.end_time`, expiry transitions, 24/48-hour windows and duplicate suppression without sending notifications.
- **Deadline regression fixture.** The [Cardano CLI example](https://developerportal.cf-deployments.org/docs/get-started/cardano-cli/governance/gov-queries) reports `proposedIn=812` and `expiresAfter=842`. [The same proposal on Koios Preview](https://preview.koios.rest/api/v1/proposal_list?proposal_tx_hash=eq.d098afe0db98605c243c13c8a537a3eb51e6ded5e3a48acca83e7082a0086428&proposal_index=eq.0&select=proposal_tx_hash,proposal_index,proposed_epoch,expiration,expired_epoch) returned `proposed_epoch=812`, `expiration=843` and `expired_epoch=843`. Assert the app deadline is the end of 842. Use this as an offline fixture only. Verify one known action on each supported network before enabling reminders.
- Use `proposal_votes` for Blockfrost-backed voter-level tallies. Leave existing Koios DRep history calls in place. Map `voter_role` and `voter_id` explicitly in [the tally router](../src/server/api/routers/governance.ts). Its current fallback keys do not match the sampled response. Preserve rationale anchors and proposal titles. For repeat votes use ledger order, joining `vote_tx_hash` to `tx_info.tx_block_index` for same-block ties where needed. Keep raw vote history separate from latest-vote counts and voting power.
- Move the remaining public readers off `blockfrost-get.ts`. Remove the temporary `/governance/` and `/epochs/` delegation in `getProvider(network)` and audit remaining raw `.get(path)` calls.

**Phase 4 checkpoint.** Verify proposal status, latest-vote tallies, DRep profiles, ballot deadlines and bot responses on both networks. Dry-run scheduled jobs. Confirm the app makes no Blockfrost requests, including on upstream failure.

### Phase 4 evidence, 27 December 2026

The [governance reader](../src/lib/koios/governance.ts) translates existing lookups to validated operations. A proposal page supplies its own details and anchors. The [server adapter](../src/lib/server/koios/governance.ts) batches DRep profiles and preserves the registration meaning of v1 `active`. The explorer uses Koios activity and expiry separately. Read-only checks covered proposal pagination, DRep metadata, updates, delegators and voting history on Preprod and Mainnet. Both networks returned registered but inactive DReps.

On each network the sampled action's public `expiration` matched `expired_epoch`. The reminder calculation matched Koios `epoch_info.end_time` for the preceding epoch. Tallies count one vote per voter role and ID, without weighting by voting power.

| Network and action | Expiration | Last votable epoch | End time (Unix seconds) | Yes / No / Abstain |
| --- | ---: | ---: | ---: | ---: |
| Preprod `e63960c0253b73e60648f884e9ee8536666c8af90e49bae6857d5753ce90e199#0` | 334 | 333 | 1798329600 | 0 / 1 / 2 |
| Mainnet `6b40978780eb15f44786329b39c947f5ff37162464ec4947dcffb55d9139adc7#0` | 675 | 674 | 1797803091 | 124 / 15 / 10 |

The [adapter tests](../src/__tests__/koiosGovernance.test.ts) cover credential conversion, missing metadata, terminal epochs, pagination and same-block vote ordering. Bot handler tests used mocked responses for both networks and checked failures without a Blockfrost retry. The [reminder dry run](../src/__tests__/ballotDeadlines.test.ts) used mocked Koios responses and an in-memory outbox. Two scans reused each signer's key. No emails or transactions were sent.

An isolated lockfile install passed TypeScript, the production build and the bundle budget. Jest passed 3,128 tests and skipped two opt-in database tests. The build used placeholders for the legacy public keys still required until Phase 5. Live authenticated bot and browser workflows remain for Phase 5.

## Phase 5 — CI, browser tests and configuration

- Replace `e2e/helpers/blockfrostUtils.ts` and its fixture imports. Update global setup and explicit HTTP calls in `ring-transfer`, `transaction-risk-preprod` and `plutus-acceptance-matrix`. Phase 3 moved wallet, signing and risk mocks to [named operations](../e2e/helpers/koiosMocks.ts). Check the remaining governance mocks after Phase 4.
- Audit URL-only mocks in `builder-collateral`, `builder-imported-pending`, `builder-script-inputs`, `new-transaction-validation`, `recipients`, `responsive-smoke` and `tasks-assets-layout`. Update both route and unroute patterns. Assert each expected mock is reached and fail mocked scenarios on unexpected chain calls. Keep live workflows separate.
- Extend the Node adapter already used by `proxyChainRecovery` to `scripts/ci/framework/walletBalances.ts`, `transferFlow`, `utxoShapeFlow`, `proxyBot`, `proxyOrphanAdoption` and `scripts/plutus-acceptance-evidence.mjs`. Check certificate cleanup, stale reads, confirmation polling and failure reporting.
- Preserve [the Plutus evidence script's](../scripts/plutus-acceptance-evidence.mjs) assertions. Koios `is_spent` cannot identify the spender by itself. Prove consumption using the confirmed valid spending transaction's ordinary inputs and exact funding reference. Check the original collateral reference independently remains unspent at verification time. Replay all five saved cases for immutable fields, then run fresh cases for live collateral and signing checks. Never default missing `consumed_by_tx` to null or missing validity to true.
- Update `src/env.js`, `.env.example`, Jest setup, `Dockerfile.ci`, both CI and Playwright Compose files, and the `pr-multisig-v1-smoke` and `pr-playwright-browser` workflows. Remove mandatory public keys and old secret-based skip conditions. Inject any Koios credentials at runtime only. Keep unrelated wallet and JWT secret checks. A skipped live job provides no cutover evidence.

**Phase 5 checkpoint.** Build the app and both test environments without Blockfrost keys. Run the bot unit suite and use `npm run test:e2e` with a filter for the mocked Playwright flows. Verify both workflows still select their intended live scenarios and preserve the shared wallet concurrency group.

### Phase 5 evidence, 27 December 2026

The CI scenarios and Playwright bridge now use the [Node reader](../src/lib/server/koios/reader.ts) and the app's [transaction builder](../src/utils/get-tx-builder.ts). Both workflows keep the `ci-preprod-wallets` concurrency group and existing wallet, JWT and scenario checks. The optional `KOIOS_TOKEN` secret goes to containers at runtime. At this checkpoint the unused proxy and reader could still read optional legacy key variables. Phase 6 removed them.

The [confirmation reader](../src/lib/server/koios/history.ts) requires positive validity evidence and excludes reference and collateral inputs. Read-only Preprod replay of all five [saved cases](evidence/plutus-acceptance-2026-10-27.json) verified funding references, amounts, datums, ordinary spending inputs, recovered payments, blocks, fees and validity. The [evidence script](../scripts/plutus-acceptance-evidence.mjs) independently looks up the original collateral reference in the owner's live UTxOs. Run it with `node --experimental-wasm-modules scripts/plutus-acceptance-evidence.mjs <persistent-state-dir> <report.json>`.

The local production build without Blockfrost keys, TypeScript, bundle budget, 391 bot unit tests, 49 focused tests and four mocked recipient browser tests passed. Playwright discovered 148 tests, including all three ring legs and the five opt-in Plutus cases. ESLint found 16 errors on unchanged lines in the browser fixtures, specs and proxy CI script.

Both Compose environments built without Blockfrost keys. Docker disconnected during the first app build with 31 Next.js workers. The isolated retry used `CIRCLE_NODE_TOTAL=3 npm run build` for two workers. The checked-in Dockerfile retains its existing worker settings.

Historical replay and discovery do not verify fresh signing, submission, current collateral or deployed CI. Run those workflows under the shared wallet lease before rollout. No transactions were signed or broadcast during these checks.

## Phase 6 — Remove the old integration and verify the branch

Delete the unused proxy, key reader, provider-specific types, error parsing, throttle and stale mocks. Retain equivalent caching and rate controls. Update README, agent setup instructions, Swagger, bot/MCP docs, CI and Playwright runbooks and Plutus evidence instructions. Leave deployed credentials in place until the rollout is complete.

Review each search result, including indirect SDK consumers and generated URLs. Historical documentation and explicit regression guards may mention Blockfrost.

```sh
git grep -inE 'blockfrost|project_id|koios' -- src scripts e2e .github .env.example Dockerfile.ci 'docker-compose*.yml'
git grep -nE 'getProvider\(|\.get\(|fetchAddressUTxOs|fetchUTxOs|fetchCostModels|evaluateTx|submitTx' -- src scripts e2e
git grep -nE 'page\.(route|unroute)\(|epochs/latest|utils/txs|consumed_by_tx|valid_contract' -- e2e scripts src
```

**Phase 6 checkpoint.** Run the local checks below on the combined branch. Report any unresolved references or skipped checks to André before his final commit. Include the phase summaries, test evidence, rollout steps and rollback procedure in the single PR description.

### Phase 6 audit, 27 December 2026

The legacy proxy, key reader, provider error parser and old cache namespace have been removed. The [chain throttle](../src/utils/chain-throttle.ts) preserves background pacing, backoff and the failure limit. It honours `Retry-After` on throttled reads. Registration and script lookups recognize a missing record only from a typed 404. The [wallet adapter](../src/utils/get-provider.ts) and [governance adapter](../src/lib/koios/governance.ts) still accept local lookup paths to preserve caller behaviour. The adapters translate them to validated operations before any network request.

The remaining executable Blockfrost references are in [the Playwright guard](../e2e/helpers/koiosMocks.ts) and [the recipient test](../e2e/tests/recipients.spec.ts), which passes unexpected calls to that guard. Historical notes and the migration plan retain provider names. `NEXT_PUBLIC_UTXOS_PROJECT_ID` belongs to the separate wallet integration. Deployed secrets, external services and credentials were left untouched.

## Single PR and release checks

### PR description for André

**Migrate Multisig chain requests from Blockfrost to Koios**

Merge `refactor/migrate-blockfrost-to-koios` into `preprod`. Preserve existing wallet, bot and MCP behaviour, signing rules and pending transaction storage. No database migration is required.

1. Add a shared Koios transport with network validation, bounded pagination and same-origin browser reads.
2. Use Koios parameters, evaluation and submission. Stop on uncertain submission results and retain the transaction hash for reconciliation.
3. Move wallet balances, history, discovery, staking and script recovery to the new adapter.
4. Migrate governance, ballot reminders and remaining governance API reads. Use the shared reader for balance snapshots.
5. Switch CI, Playwright and evidence tools to Koios. Use one optional server-side `KOIOS_TOKEN` for both networks. Keep separate endpoints and rate limits.
6. Remove the legacy proxy, credentials from app configuration and obsolete mocks. Update setup, API and test instructions.

**Local checks on 27 December 2026**

- A clean `npm ci` in an isolated checkout installed `@utxos/sdk` 0.1.5. TypeScript, the production build with two workers and the public bundle budget passed.
- `npm run test:ci` passed 3,092 tests across both Jest configurations. Two opt-in bot database tests were skipped. The separate bot unit command passed all 391 tests. These totals overlap. Scheduled-job checks used mocked data for balance snapshots and ballot reminders.
- All four mocked recipient tests passed in Chromium against the local production build. The browser and Node guards recorded no attempted Blockfrost calls during the local checks. No live transactions were signed or submitted.
- The production build exposed `/api/koios` and `/api/koios-transaction`. It contained no legacy proxy. The initial scan of all 177 static assets found no test token values. The browser environment schema contained only the variable names. No browser JavaScript referenced Blockfrost.
- `npm run lint` failed with seven errors on lines unchanged from `ff19cd4b`. Four are in `publicPageA11y.test.ts`, with one each in `resolveRegistrationScript.test.ts`, `trpc/botClaim.test.ts` and `useInviteUrl.ts`. These unrelated issues remain open.

**Shared token follow-up** — After switching to one `KOIOS_TOKEN`, all 57 focused tests, typechecking, targeted lint, the production build and the bundle budget passed. The test token value was absent from all 177 browser assets. Both Compose setups resolved with and without the token. A mocked load check reached eight simultaneous requests on each network independently. The full CI and browser results above precede this change.

**Release** — Run the Preprod API smoke workflow, normal Playwright suite and separate `plutus_matrix=true` run serially on the final commit. Verify signing, confirmation and collateral. Check both networks before deploying a shared build. Monitor read parity, rate limits, confirmations and scheduled jobs. Keep old credentials until the observation window passes.

**Rollback** — Pause affected writes and jobs. Restore a verified release that still works on the same network. If none is available, keep the affected operations disabled. Reconcile uncertain submissions by transaction hash before retrying.

### Before opening the PR

- [x] Run the clean lockfile install, typecheck, lint, CI suite, bot tests, build and bundle budget check. See the seven outstanding lint errors above.
- [x] Extend existing Jest suites for provider errors, proxy request guards, cost models, script recovery, registration, governance and balances. Include empty, multi-page and multi-asset wallets, spent outputs, partial pages, malformed bodies, 401/403/413/429/5xx, timeouts and epoch changes. Simulate ambiguous submission and verify the provider and witness recovery stop without a second broadcast. Check existing pending and free-input behaviour against the baseline.
- [x] Run the local browser, Node and scheduled-job checks with outbound Blockfrost hosts denied. Inspect attempted calls, including SDK defaults. Check the built client for provider credentials.

### Before merging the PR

- [ ] Verify the final commit passed both live Preprod workflows. Run the normal browser suite and separately dispatch Playwright with `plutus_matrix=true` for [Plutus acceptance](plutus-acceptance-matrix.md). These workflows share wallets, so keep them serial. Use only designated Preprod test wallets. Verify UTXOS connect and network change, send and multisign, reject, confirm, stake, vote and proxy lifecycle. Check MCP preview and proposal remain unsigned. Confirm the jobs ran with assertions enabled and no Blockfrost connectivity.
- [ ] Review the combined diff and rehearse disabling writes and restoring a tested release. Check all networks served by the first deployment against the read and capacity criteria before switching traffic. Recheck affected phases and required CI after any review fixes. André commits those fixes on the same branch.

### After merge, for each deployment

- [ ] Verify [the deployed Preprod smoke run](../.github/workflows/ci-smoke-preprod.yml) targeted the released SHA and actually executed. Check the daily balance snapshot and hourly ballot reminder jobs against their configured hosts. Watch for stale data, false zeroes and shifted deadlines.
- [ ] Compare normalized reads at equivalent chain points. Require exact UTxO references, quantities, script data, proposal identities, registration state and vote counts. Recheck indexing lag after convergence. Record latency, 429s, failed requests, tip lag, evaluation failures and time to confirmation against baseline before expanding traffic.
- [ ] Inspect browser, Node, CI and scheduled-job traffic for attempted Blockfrost calls, including stale browser bundles. Once both networks pass the observation window, revoke and remove old hosting, CI and local credentials.

**If a check fails**, pause expansion for that network. Before shutdown, a still-operational previous release is a temporary rollback only if validated on the same network. After shutdown, use the last working Koios release or disable affected actions explicitly. Show unavailable data as unavailable. Suspend jobs that would persist false zero balances or send incorrect reminders. Preserve pending transactions and check ambiguous submissions by hash before retrying. Never redirect to another network. A degraded deployment remains incomplete.

Close the migration only after both networks pass without old keys, old runtime paths, attempted Blockfrost traffic or skipped critical tests.
