---
type: feature
area: Wallets & Discovery
state: in-progress
owner: Andre
milestone: 2026-12
updated: 2026-12-28
---

# Wallet Address Compatibility

The app and API now agree on receiving addresses. New wallets sort payment keys. Legacy, Summon and CBOR imports preserve their original scripts, and hex stake addresses are recognized.

Adding a missing stake key keeps the receiving address unchanged. Switching to a staking address requires the wallet’s approval threshold. Moving funds from an earlier address requires a separate signed transaction. All nine local wallet addresses matched both main and preprod.

## December CI coverage

Preprod PRs run the full unit suite. PostgreSQL tests cover legacy and Summon imports, concurrent approvals and duplicate recovery proposals. Playwright and the native-script smoke test check receiving addresses against the API.

[[Legacy Wallet Compatibility]] · [[Wallet Import]] · [[Staking and DRep Delegation]] · [[Koios Migration]] · [[Real-Chain Smoke Tests]]
