---
type: feature
area: Reliability & CI
state: in-progress
owner: Andre
milestone: 2026-12
updated: 2026-12-28
---

# Multisig Signature Checks

The app and signing API check payment and staking scripts independently. A transaction stays pending when signatures are missing. Signers can supply a missing stake signature without adding a second approval. Bot-created stake and DRep certificates start unsigned.

Offline withdrawal tests covered missing signatures, retries and recovery of omitted stake scripts. Simulations used both mainnet and preprod address formats. No transactions were broadcast.

[[Staking and DRep Delegation]] · [[Signing & Auth Reliability]] · [[Transaction Builder & tRPC Tests]]
