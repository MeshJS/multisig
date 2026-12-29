# Reference bot client

Minimal client to test the multisig v1 bot API. Use it from the Cursor agent or locally.

## Config

Use config in two phases:

1. Registration/claim phase (before credentials exist):

```json
{
  "baseUrl": "http://localhost:3000",
  "paymentAddress": "<Cardano payment address for this bot>"
}
```

2. Authenticated phase (after pickup):

```json
{
  "baseUrl": "http://localhost:3000",
  "botKeyId": "<from GET /api/v1/botPickupSecret>",
  "secret": "<from GET /api/v1/botPickupSecret>",
  "paymentAddress": "<Cardano payment address for this bot>"
}
```

- **baseUrl**: API base (e.g. `http://localhost:3000` for dev).
- **botKeyId** / **secret**: Returned by `GET /api/v1/botPickupSecret` after a human claims the bot.
- **paymentAddress**: The bot’s **own** Cardano payment address (a wallet the bot controls, not the owner’s address). One bot, one address. Required for `auth` and for all authenticated calls.

Provide config in one of these ways:

1. **Env**  
   `BOT_CONFIG='{"baseUrl":"http://localhost:3000","botKeyId":"...","secret":"...","paymentAddress":"addr1_..."}'`

2. **File**  
   Save the JSON as `bot-config.json` in the current directory, or set `BOT_CONFIG_PATH` to the file path.

## Commands

From repo root (or from `scripts/bot-ref` with config in cwd):

```bash
cd scripts/bot-ref
npm install
```

### 1. Register -> claim -> pickup -> auth

1. Bot self-registers and receives a claim code. A new bot registers **without** an address — it has no wallet yet; the address is bound later at its first `botAuth`:

```bash
curl -sS -X POST http://localhost:3000/api/v1/botRegister \
   -H "Content-Type: application/json" \
   -d '{"name":"Reference Bot","requestedScopes":["multisig:read","multisig:sign"]}'
```

Response includes `pendingBotId` and `claimCode`. (`paymentAddress` may still be included if the bot already controls a wallet.)

2. Human claims the bot in the app by entering `pendingBotId` and `claimCode`.

3. Bot picks up credentials:

```bash
curl -sS "http://localhost:3000/api/v1/botPickupSecret?pendingBotId=<pendingBotId>"
```

Response includes `botKeyId` and `secret`.

4. If the bot has no wallet yet, generate one now (`npx tsx generate-bot-wallet.ts`) — the first `auth` binds this address to the bot. Set config with `botKeyId`, `secret`, and `paymentAddress`, then authenticate to get a JWT:

```bash
BOT_CONFIG='{"baseUrl":"http://localhost:3000","botKeyId":"YOUR_KEY","secret":"YOUR_SECRET","paymentAddress":"addr1_xxx"}' npx tsx bot-client.ts auth
```

Or with a config file:

```bash
# bot-config.json has baseUrl, botKeyId, secret, paymentAddress
npx tsx bot-client.ts auth
```

Prints `{ "token": "...", "botId": "..." }`. Set `BOT_TOKEN` to the token for the next steps.

### 2. List wallet IDs

```bash
export BOT_TOKEN='<token from auth>'
# BOT_CONFIG or bot-config.json must still have baseUrl and paymentAddress
npx tsx bot-client.ts walletIds
```

### 3. Pending transactions

```bash
npx tsx bot-client.ts pendingTransactions <walletId>
```

If a signing request loses its response or returns HTTP 502 with
`submissionStatus: "unknown"`, keep the signed transaction body hash and
poll `GET /api/v1/signTransaction?walletId=...&transactionId=...&address=...`
with the same signer credentials. Do not repeat the signing POST. Check that
`submitted` is true and `txHash` matches the signed body before continuing.
The status and pending-transaction reads check uncertain submissions against
the chain. Until the outcome is known, the wallet keeps the inputs reserved.

### 4. Free UTxOs

```bash
npx tsx bot-client.ts freeUtxos <walletId>
```

### 5. Bot “me” (owner address)

```bash
npx tsx bot-client.ts botMe
```

Returns the bot’s own info: `botId`, `paymentAddress`, `displayName`, `botName`, **`ownerAddress`** (the address of the human who claimed the bot). No `paymentAddress` in config needed for this command.

### 6. Owner info

```bash
npx tsx bot-client.ts ownerInfo <walletId>
```

Returns `ownerAddress`, `type` (`user` | `bot` | `all` | null), and optional `user` or `bot` details.

### 7. Create wallet (API)

The bot must have the **multisig:create** scope. Create a JSON payload with at least `name` and `signersAddresses`, then:

```bash
# From file
npx tsx bot-client.ts createWallet create-wallet-payload.json

# From stdin
echo '{"name":"Me and Bot","signersAddresses":["addr1_your...","addr1_bot..."],"numRequiredSigners":2}' | npx tsx bot-client.ts createWallet
```

Optional fields: `description`, `signersDescriptions`, `signersStakeKeys`, `signersDRepKeys`, `numRequiredSigners`, `scriptType` (`atLeast`|`all`|`any`), `stakeCredentialHash`, `network` (0=testnet, 1=mainnet).

New wallets sort payment key hashes lexicographically, including wallets without staking. An explicit `paymentNativeScript` keeps its original structure and order. Use the address returned by the API. To restore a previous wallet, import its original backup instead of recreating it from the signer list.

### 8. Stake certificate (SDK multisig)

The bot must have **multisig:sign** and be a **cosigner** on the wallet. The server builds the same Mesh stake certificates as the UI (`register`, `deregister`, `delegate`, `register_and_delegate`). **Legacy and Summon wallets are rejected.**

1. List free UTxOs and pick inputs; each body field is `txHash` + `outputIndex` as returned by the API.
2. POST `walletId`, `address` (must match JWT / bot payment address), `action`, optional `poolId` (required for `delegate` and `register_and_delegate`; bech32 `pool1...` or 56-char hex), and `utxoRefs`.

```bash
# stake.json example:
# {
#   "walletId": "<uuid>",
#   "address": "<same as bot paymentAddress>",
#   "action": "delegate",
#   "poolId": "pool1...",
#   "utxoRefs": [{ "txHash": "...", "outputIndex": 0 }],
#   "description": "Delegate via bot"
# }
export BOT_TOKEN='<token>'
npx tsx bot-client.ts stakeCert stake.json
```

Stake and DRep certificate requests return unsigned pending transactions. The proposer still needs to sign through `POST /api/v1/signTransaction`. When the stake script needs a separate signature, include `stakeKey` and `stakeSignature` in hex alongside the payment witness. Sign the same transaction body hash with both keys. If `submitted` is false, check `pendingReason`. An existing signer can repeat the payment witness with a missing stake signature without adding another approval.

### 9. DRep certificate (register / retire)

Also requires **multisig:sign**. **Summon** wallets are rejected; **legacy** wallets use payment-script DRep derivation (same as the app). For `register`, send both `anchorUrl` and `anchorJson`; the server does not fetch the URL and computes `hashDrepAnchor(anchorJson)` from the object you provide.

```bash
# drep-register.json — anchorUrl and anchorJson required for register
npx tsx bot-client.ts drepCert drep-register.json
```

### 10. Generate a bot wallet (testing)

From **repo root**: `npx tsx scripts/bot-ref/generate-bot-wallet.ts` — creates gitignored `bot-wallet.json` (mnemonic + address) and updates `bot-config.json`.

### 11. Create “Me and Bot” 2-of-2 wallet

```bash
cd scripts/bot-ref && npx tsx create-wallet-us.ts
```

Uses the owner’s address from `botMe` and the bot’s address from config. **The bot must have its own wallet and address** (not the same as the owner). Set `paymentAddress` in `bot-config.json` to the bot’s Cardano address, complete register -> claim -> pickup, then run `auth` and this script.

### 12. Task board (read-only for bots)

```bash
curl -sS -H "Authorization: Bearer $BOT_TOKEN" \
  "http://localhost:3000/api/v1/tasks?walletId=<uuid>&address=<paymentAddress>&payable=true"
```

Returns `{ tasks, count, payableCount }`: every task with its column, recipients (base
units) and derived `payout` state (`payable`, `blocker`, pending `transactionId`).
Optional `status=Backlog|InProgress|InReview|Done` and `payable=true` filters. Any
granted wallet access is enough (observer included). Writes — `POST /api/v1/taskUpsert`
— are for human wallet JWTs only; bot keys get 403.

## Cursor agent testing

1. Self-register the bot (`POST /api/v1/botRegister`) and capture `pendingBotId` + `claimCode`.
2. Claim it in the app using that ID/code (User page -> Claim a bot).
3. Call `GET /api/v1/botPickupSecret?pendingBotId=...` and place `botKeyId` + `secret` in `scripts/bot-ref/bot-config.json` with the bot `paymentAddress`.
4. Run auth and use the token:

```bash
cd /path/to/multisig/scripts/bot-ref
BOT_CONFIG_PATH=bot-config.json npx tsx bot-client.ts auth
# Then for walletIds (set BOT_TOKEN from auth output):
BOT_TOKEN='...' BOT_CONFIG_PATH=bot-config.json npx tsx bot-client.ts walletIds
```

The reference client only uses **bot-key auth** (POST /api/v1/botAuth). Wallet-based auth (getNonce + sign + authSigner) would require a real Cardano signer; implement that in your bot if needed.

## Proxy bot API

Proxy routes use the normal pending multisig flow and require `multisig:sign` plus **cosigner** access for mutating calls. `GET /api/v1/proxies` and `GET /api/v1/proxyDRepInfo` allow bot observer access. The reference CLI does not wrap these routes yet; call them directly with `BOT_TOKEN`.

All proxy transaction builders accept UTxO references, not raw UTxO JSON:

```json
{ "txHash": "<transaction hash>", "outputIndex": 0 }
```

Use `GET /api/v1/freeUtxos?walletId=...&address=...&fresh=true` to select wallet inputs. `collateralRef` must be an ADA-only UTxO with at least 5 ADA at the bot payment address. Proxy actions also require a wallet input containing the proxy auth token, returned from setup/finalization metadata as `authTokenId`.

**Auth-token hygiene.** A proxy-enabled wallet holds up to 10 auth-token UTxOs. `freeUtxos` marks them with `authToken: true` and `authTokenId`. For `proxySpend`, `proxyDRepCertificate`, and `proxyVote`, include exactly one `authToken: true` UTxO in `utxoRefs` and select the rest of your funding from `authToken: false` UTxOs. The server returns every auth token it spends to the wallet address (split 1 per output for these actions) and audits the finished transaction, so a stray token cannot leak to the proxy address; `signTransaction` also refuses (409) any pending transaction for a proxy wallet that would move a token elsewhere. Cleanup is the exception: pass all auth-token UTxOs (the burn phase needs all 10) plus at least one `authToken: false` UTxO with a few ADA, because token UTxOs may hold only min-ADA and the burn has nothing else to pay the fee and change from. The sweep returns the tokens in a single output together with the swept proxy value.

### Setup and finalize

1. `POST /api/v1/proxySetup` with `walletId`, `address`, `utxoRefs`, `collateralRef`, optional `initialProxyLovelace`, and optional `description`.
2. Sign the returned pending transaction with the required wallet signers. Proxy transactions are persisted with no initial signed addresses, so the proposer still needs to sign through `signTransaction`.
3. After the setup transaction is confirmed, call `POST /api/v1/proxySetupFinalize` with `walletId`, `address`, `txHash`, `proxyAddress`, `authTokenId`, and `paramUtxo` from the setup response. The server validates the confirmed setup outputs and creates or reactivates the `Proxy` row.
4. `GET /api/v1/proxies?walletId=...&address=...` lists active confirmed proxies.

### Spend, DRep, and vote

- `POST /api/v1/proxySpend`: sends proxy-held assets to `outputs[]`. If `proxyUtxoRefs` is omitted, the server selects proxy-address UTxOs sufficient for the requested outputs plus fee buffer.
- `POST /api/v1/proxyDRepCertificate`: `action` is `register`, `update`, or `deregister`. `register` and `update` require both `anchorUrl` and `anchorJson`; the server computes the anchor hash from `anchorJson`.
- `GET /api/v1/proxyDRepInfo`: returns `{ active, dRepId }` for the proxy script DRep credential.
- `POST /api/v1/proxyVote`: votes as the proxy DRep. Each vote uses `proposalId` in `<txHash>#<certIndex>` form (64-character hex hash) and `voteKind` of `Yes`, `No`, or `Abstain`. Up to 256 votes per request, each governance action at most once; the server stores ids in canonical form (lowercase hash, plain index). Malformed or repeated ids are rejected with 400 before any chain lookup.

### Cleanup

`POST /api/v1/proxyCleanup` is safe to call repeatedly during lifecycle cleanup:

1. If the proxy address still has UTxOs, it returns cleanup phase `sweep`; sign and submit that transaction, then wait until the proxy address is empty. When `proxyUtxoRefs` is provided, it must include every currently visible proxy UTxO.
2. Call `POST /api/v1/proxyCleanup` again. When cleanup phase is `burn`, sign and submit the burn transaction.
3. After burn confirmation, call `POST /api/v1/proxyCleanupFinalize` with the confirmed burn `txHash`. The server validates that the auth token was spent and not recreated, that the proxy address has no UTxOs, and deactivates the proxy row unless `deactivateProxy` is `false`.

## Governance bot flow

For governance automation, request and approve these bot scopes during register/claim:

- `governance:read` to call `GET /api/v1/governanceActiveProposals`
- `ballot:write` to call `POST /api/v1/botBallotsUpsert`

Typical sequence:

1. `POST /api/v1/botAuth` -> get bot JWT
2. `GET /api/v1/governanceActiveProposals?network=0|1&details=false`
3. Bot decides `Yes`/`No`/`Abstain` + optional `rationaleComment`
4. `POST /api/v1/botBallotsUpsert` with `{ walletId, ballotId|ballotName, proposals[] }`
5. Human reviews draft rationale in UI and uploads to IPFS via the existing "Upload to IPFS & Save" action

Notes:

- `proposalId` format is `<txHash>#<certIndex>`.
- Bots cannot set `anchorUrl` or `anchorHash`; only `rationaleComment` draft text is accepted.
- If `ballotName` matches multiple governance ballots, the API returns `409`; use `ballotId` to disambiguate.
