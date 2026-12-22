# User profiles and contacts implementation plan

**Phases 1–6 verified locally · Andre · December 2026 · Updated 2026-12-20**

[Feature note and acceptance criteria](../vault/features/User%20Profiles%20%26%20Contacts.md) · [Month 9 roadmap](../ROADMAP.md#month-9--december-2026)

## Outcome

A signer saves a contractor from payment history in one multisig, finds them
by name in another and verifies the address before paying. Other signers see
only their wallet's labels unless the user explicitly copies an entry into
that wallet. Collaborators can share a name, avatar and bio with people in
wallets they have accepted.

Local verification is complete. See the [acceptance evidence](../vault/features/User%20Profiles%20%26%20Contacts.md#verification-evidence)
and [release steps](#release-steps) before deploying.

## Starting points

| Existing behaviour | Implementation consequence |
| --- | --- |
| [User and Wallet](../prisma/schema.prisma) store account identity and the multisig's image separately. The [user lookup](../src/server/api/routers/users.ts) also runs before authorisation. | Keep the public lookup unchanged. Fetch personal data separately after authorisation. |
| [Contacts](../src/server/api/routers/contacts.ts) are unique per wallet and address. Signers and owners can manage them through [Overview](../src/components/pages/wallet/info/manage-contacts.tsx). | Reuse the records, permissions and editing flows. No backfill or automatic copying into personal books. |
| [Signer cards](../src/components/pages/wallet/info/signers/card-show-signers.tsx) show wallet descriptions, verification and Discord avatars. | Keep roles and verification independent of the new display name. Preserve existing Discord permissions. |
| [The form](../src/components/pages/wallet/new-transaction/index.tsx) and [canvas](../src/components/pages/wallet/build/index.tsx) already select contacts. The form and [transaction card](../src/components/pages/wallet/transactions/transaction-card.tsx) duplicate label logic. | Share the picker and label resolution while keeping the existing draft and validation flows. |
| [Server review cards](../src/lib/tx-review/labels.ts) and [wallet transfers](../src/pages/api/v1/wallet/transfer/export.ts) use wallet records. | Keep personal data out of these paths, including MCP reviews and optional contact exports. |

## Phase 1 — Data and permissions

### Prisma changes

| Model | Fields and constraints |
| --- | --- |
| `UserProfile` | `userId` as primary key referencing `User.id`, nullable `displayName`, `bio`, `avatarCid`, visibility enum defaulting to `PRIVATE` with one alternative `ACCEPTED_WALLETS`, `createdAt`, `updatedAt` |
| `PersonalContact` | `id` primary key, `userId` referencing `User.id`, required `name` and `address`, nullable `description`, `createdAt`, `updatedAt`. Unique on `(userId, address)` with a listing index on `(userId, name, id)` |
| `Contact` | Keep existing `(walletId, address)` uniqueness and all current rows. No profile foreign key or dependency on recipient registration. |

Use the existing user record for the active payment address. Do not merge
accounts by stake address, display name or Discord identity. A missing profile
behaves like an empty private profile. Create it on first save.

- [x] Add an additive migration and generate Prisma types. Follow the
  [existing RLS migration](../prisma/migrations/20260706100000_enable_rls_followup_tables/migration.sql)
  for direct Supabase access. Verify the new tables and existing `Contact`
  deny direct reads and writes by `anon` and `authenticated` where those roles
  exist. Test server access independently.
- [x] Register protected tRPC routers in [root.ts](../src/server/api/root.ts).
  Resolve the requested active address against the server's proven session
  addresses on every operation, then derive `userId` server-side. Scope reads,
  updates and deletes by owner even when a record ID is known.

### API contract

| Procedure | Access and result |
| --- | --- |
| `profile.getMine`, `profile.saveMine` | Owner only. Accept only profile fields. Support clearing each optional field and changing visibility. |
| `profile.forWallet` | Authorise the viewer as a current signer or owner. Derive the signer list from that wallet on the server. Return a map of eligible signer addresses to display name, avatar and bio only. |
| `personalContact.list/create/update/delete` | Active user only. A personal book requires no multisig membership. |
| Existing `contact.getAll/create/update/delete/getByAddress` | Maintain wallet signer and owner permissions. A confirmed copy uses `contact.create` with the reviewed fields. |

- [x] For each other signer, require both `ACCEPTED_WALLETS` and that signer's
  own acceptance of **this** wallet. Check current signer membership and
  `Wallet.verified` together. Confirm creation, import and
  [verification](../src/server/api/routers/wallets.ts) cannot confer acceptance
  on someone else's behalf. If acceptance cannot be established, omit the
  profile. Contact entries alone never qualify. Batch eligible profiles in
  one lookup and omit absent and private profiles identically.
- [x] Trim names, reject blank values and support clearing descriptions.
  Align contact text limits with [transfer import](../src/pages/api/v1/wallet/transfer/import.ts).
  Validate payment addresses on creation and address changes, including
  script recipients. Reuse [draft validation](../src/lib/tx-draft/validate.ts)
  for payment and network checks. Keep legacy entries readable and editable
  for correction. Reject duplicates within a book without silent replacement.
- [x] Key private queries by active identity and wallet where applicable.
  Cancel stale requests, clear private cached data and reset open forms on
  disconnect or account change. Refresh affected views after edits, wallet
  changes and visibility or acceptance changes.

**Exit check** — Two users can save different names for the same address.
Neither can access the other's book. Listing a signer without their acceptance
returns no shared profile. Public user lookup responses remain unchanged.

### Phase 1 handoff

- [Profile procedures](../src/server/api/routers/profiles.ts) and
  [personal contacts](../src/server/api/routers/personalContacts.ts) require
  `activeAddress` on every request. For shared profiles also pass `walletId`.
  The server checks the selected address against the session. Existing wallet
  contact calls without an explicit address retain their compatibility path.
- Omit fields to preserve them and send `null` to clear optional values.
  Display names allow 128 characters and bios allow 160. The avatar field
  accepts a bare Pinata SHA-256 CID, either CIDv0 or base32 CIDv1. A contact
  address must match the network of the authorised account. A duplicate
  address returns `CONFLICT`.
- The [migration](../prisma/migrations/20261217090000_user_profiles_and_personal_contacts/migration.sql)
  was rehearsed on a temporary PostgreSQL instance after the 47 previous
  migrations and applied to the local development database. The rehearsal
  preserved existing user and contact fixtures. Both
  `anon` and `authenticated` were denied direct reads, inserts, updates and
  deletes on all three tables even with table privileges granted for the test.
- [PostgreSQL coverage](../src/__tests__/trpc/profilesContacts.test.ts)
  exercises account isolation, wallet consent and revocation, address checks,
  duplicates and transfers. [Cache coverage](../src/__tests__/contactCache.test.ts)
  checks account changes and in-flight results. Verify the new forms and
  account switching in the browser as each UI phase lands.

## Phase 2 — Profile editor and identity components

- [x] Add a profile card to [the account page](../src/pages/user/index.tsx)
  with edit, save, cancel and clear actions. Limit bios to 160 characters.
  Explain that opting in covers all accepted wallets, including future ones.
- [x] Adapt [ImgDragAndDrop](../src/components/common/ImgDragAndDrop.tsx)
  for upload-only avatars. Warn before upload that IPFS files may persist
  publicly even if the edit is cancelled. Reuse the authenticated
  [Pinata endpoint](../src/pages/api/pinata-storage/image/put.ts) and its
  1 MB limit. Store a validated CID and render through the app's gateway.
  Removing a photo clears the reference. Never promise deletion from IPFS.
- [x] Share `UserAvatar` and `UserProfilePopover` across the account menu
  and signer cards. Fall back to initials or a neutral icon on missing or
  failed images. Keep the existing account, bot and connection controls.

**Exit check** — Save, reload, edit, revoke sharing and clear a profile.
The wallet image and linked accounts remain unchanged.

### Phase 2 handoff

- The [editor](../src/components/pages/user/ProfileCard.tsx) previews a selected
  photo locally until **Save changes**. If the upload succeeds but the profile
  write fails, retrying reuses the CID. Cancelling then leaves the upload on
  IPFS. **Clear profile** clears the draft and switches off sharing. Save to
  apply those changes or cancel to keep the previous profile.
- The [identity components](../src/components/common/UserProfile.tsx) show
  your name and address in the account menu. On Overview, open a shared
  signer avatar to see the bio and full address alongside the signer's role.
- The [browser test](../e2e/tests/user-profile.spec.ts) uses a synthetic wallet
  and simulated API and gateway responses. Phase 2 uses the Phase 1 schema
  without another migration.

## Phase 3 — Dedicated Contacts page

- [x] Add [Contacts](../src/pages/contacts/index.tsx) and a Contacts link alongside
  My wallets in [MenuWallets](../src/components/common/overall-layout/menus/wallets.tsx).
  Check desktop, mobile and the signed-out public shell. Require wallet
  authorisation before fetching any private records.
- [x] Default to **My Contacts**. Support
  `/contacts?tab=wallet&walletId=<id>` for **Wallet Contacts**. Limit the
  selector to accessible wallets. Handle no wallets, stale links and lost
  access without silently changing the destination of an edit.
- [x] Extract a reusable `ContactList` and `ContactDialog` from Overview.
  Include name/address search, copy full address, add, edit, confirm delete
  and loading, empty, no-match and retry states. Show the active book in
  dialogs and display both addresses when confirming an address change.
- [x] For **Copy to wallet**, select the destination and preview the shared
  name and full address. Start with a blank description. Explicitly confirm
  what will be visible to other members. Save an independent copy and
  invalidate the destination list. Keep both records intact on conflicts.

**Exit check** — A user without a multisig can manage private contacts.
With two wallets, the selector, deep links and mutations target the correct
book. Editing the source after copying leaves the shared copy unchanged.

### Phase 3 handoff

- [Wallet choices](../src/server/api/routers/contacts.ts) come from
  `contact.listWallets`. The query returns IDs and names for the active
  account's signer and owner memberships. Without a valid selection, the
  shared tab prompts the user to choose a wallet.
- The [list](../src/components/pages/contacts/ContactList.tsx) and
  [dialog](../src/components/pages/contacts/ContactDialog.tsx) also power
  Overview. A copy uses the existing shared create operation after review.
  Private notes stay in the original record. No schema changes are needed.
- [Browser coverage](../e2e/tests/contacts.spec.ts) uses simulated wallet
  and API responses. [PostgreSQL tests](../src/__tests__/trpc/profilesContacts.test.ts)
  check wallet choices and access isolation.

## Phase 4 — Overview and signer recognition

- [x] Keep a compact, full-width Contacts card on Overview with a count,
  short preview, Add contact and **View all contacts** linking to that
  wallet's book. Preserve existing edit and delete access on the full page.
- [x] Show permitted profiles alongside signer roles and verification.
  Include **Save to My Contacts** with the exact signer payment address and
  an editable suggested name. If the address already exists, open the entry.
  Omit payment actions for unresolved signer slots or key hashes.
- [x] Reuse wallet-level profile data for pending signer lists. Preserve
  existing controls for imported wallets with locked signer details.

**Exit check** — A signer with a private or unavailable profile still has a
usable signer row. Saving a signer does not modify the wallet's signer list.

### Phase 4 handoff

- The [Overview summary](../src/components/pages/wallet/info/manage-contacts.tsx)
  previews the first three shared entries. Add here to save to the wallet.
  Use **View all contacts** to search, edit or delete.
- The [signer shortcut](../src/components/pages/wallet/info/signers/card-show-signers.tsx)
  opens a private contact by exact address. For new entries it suggests the
  shared name, wallet role or signer number. The payment address stays fixed.
  [Eligibility checks](../src/lib/signerContact.ts) exclude key hashes and
  unknown slots. Some imports derive enterprise addresses from key hashes.
  Where the source is ambiguous, the shortcut requires verification or an
  exact match with the connected account or the import's verified signer.
- [Wallet profiles](../src/hooks/useWalletProfiles.ts) are fetched once for
  the pending list and displayed alongside the existing roles and statuses.
  The signer shortcut and profile display require no schema changes.

## Phase 5 — Recipient selection, history and payments

- [x] Build a searchable `ContactPicker` with separate Signers, Wallet Contacts
  and My Contacts groups. Integrate it into both form layouts and the
  [canvas palette](../src/components/pages/wallet/build/palette.tsx).
  Keep manual entry. Distinguish duplicate names and expose the full address
  before selection. A selection supplies only the payment address.
- [x] Consolidate client label resolution around
  [useAddressLabels](../src/hooks/useAddressLabels.ts). Match exact addresses.
  Prefer the multisig itself, explicit wallet signer description, wallet
  contact, personal contact, then permitted profile name. Preserve signer
  status independently, including the numbered fallback. Keep script
  indicators, full address access and risk warnings regardless of the label.
- [x] Show the label source when it could be confused with a wallet-approved
  name. Personal labels and profile names are local display hints. Never
  serialise them into transactions, shared reviews, exports or metadata.
  Keep server-side review labels wallet-controlled.
- [x] Add **Save contact** to eligible recipients in pending and historical
  transactions. Pre-fill the exact address. Default to the personal book
  and refresh labels immediately after saving.
- [x] **Send** from a shared book targets that wallet. From My Contacts,
  prompt for an eligible wallet if needed. If none exists, explain why Send
  is unavailable. Confirm the funding wallet and network, then open
  `/wallets/[wallet]/build` with an editable recipient and no amount.
  Check the [draft store](../src/lib/zustand/tx-builder.ts) before navigation.
  Confirm before appending to an existing draft or switching away from unsaved
  work. Consume a one-time in-memory selection after the correct wallet loads.
  Cancel leaves the draft untouched. Do not propose, sign or submit.

**Exit check** — Save an address from history in wallet A and select it in
both builders in wallet B. Changing its label or saved address leaves an
open draft's recipient unchanged. Reloading cannot add a duplicate output.

### Phase 5 handoff

- Both form layouts and the canvas use the same [recipient picker](../src/components/pages/contacts/ContactPicker.tsx).
  The [directory](../src/lib/recipientDirectory.ts) matches exact addresses
  and keeps personal and profile labels in the client. Only the address
  goes into the draft. Shared reviews retain wallet-controlled labels.
- [Save contact](../src/components/pages/wallet/transactions/recipient-identity.tsx)
  uses the payment address from a pending or historical output. It saves
  privately. Use **Copy to wallet** from Contacts to review and share an entry.
- [Send](../src/components/pages/contacts/SendDialog.tsx) requires signer
  access to an active wallet. It confirms the wallet, network and any draft
  changes. The [one-time selection](../src/lib/contactDraft.ts) checks the
  account, wallet, network and original draft again before adding an output.
  A draft funded from another source requires explicit replacement.
- [Unit tests](../src/__tests__/recipientDirectory.test.ts) cover address
  matching, network checks and draft changes. [Browser tests](../e2e/tests/recipients.spec.ts)
  use mocked wallets and transactions and stop at an editable draft.
  Phase 5 requires no database changes.

## Phase 6 — Verification and rollout

- [x] **Unit tests** cover validation, label priority, missing profiles,
  duplicate addresses, conflicting names, draft preservation and network
  mismatch. Extend [user lookup privacy](../src/__tests__/userLookupPrivacy.test.ts)
  and [draft store](../src/__tests__/txBuilderStore.test.ts) coverage.
- [x] **Database tests** use two users and two wallets. Exercise unauthorised
  access by ID, multi-address sessions, owner and signer access, unaccepted
  and revoked profiles, concurrent duplicate creation, and import/export
  isolation. Follow the [tRPC fixture](../src/__tests__/trpc/getDiscordIds.test.ts).
- [x] **Browser tests** extend [Overview and profile layout](../e2e/tests/overview-profile-layout.spec.ts)
  and cover keyboard navigation, tab changes, empty and populated lists,
  long addresses, failed uploads, account switching and both builders.
  Check 375, 412, 768, 820, 1024, 1280 and 1440 px widths for clipping and
  overlapping controls. Stop payment tests at the editable draft.
- [x] Run `npm run lint`, `npm run typecheck`, `npm test -- --runInBand`
  and `npm run build`. Run `npm run test:trpc` against an isolated test
  database and `npm run test:e2e` with the local browser fixtures. Record
  results and any untested paths against the feature note's seven criteria.
- [x] Rehearse the additive migration with existing users and contacts.
  Verify database role restrictions and existing wallet transfers. Record
  the local results in the feature note and roadmap.

### Phase 6 handoff

- The build, TypeScript and lint checks passed locally. ESLint reported
  4,848 warnings and no errors. Jest passed 3,004 tests across its two configurations and skipped
  two. The [integration suite](../jest.trpc.config.mjs) passed 184 tests in
  21 suites against a freshly migrated, isolated PostgreSQL 18 database.
  Jest warned about a delayed exit and then exited successfully. A focused
  run of all eight profile and contact database tests with `--detectOpenHandles`
  passed without reporting any open handles.
- To repeat the browser checks, start the built app on localhost. Set
  `APP_URL` to that origin and `PLAYWRIGHT_LOCAL_PROFILES=1`, then run
  `npm run test:e2e -- --workers=1`. The [configuration](../e2e/playwright.config.ts)
  limits this mode to the three fixture-based specs. Unset the flag to
  restore the chain-backed suite and its normal setup. All 12 local tests
  passed in Chromium. No live wallet, IPFS upload or on-chain action was used.
- To repeat the [migration rehearsal](../scripts/verify-profiles-contacts.sql),
  use a disposable local cluster with the non-login roles `anon` and
  `authenticated`. Create an empty database named `rehearsal_test` and apply
  the repository migrations through `20260910090000_add_task_board` in order.
  Run `psql -X -d rehearsal_test -f scripts/verify-profiles-contacts.sql`
  against that instance. The script seeds two users, a wallet and a legacy
  contact, applies the actual migration and compares every existing row.
  It tests both API roles with extra grants and permissive policies inside a
  transaction that rolls back. The fixture and migration remain in this
  throwaway database. Use a separate fresh database for `npm run test:trpc`.

### Release steps

- [ ] Before routing traffic to the new app, run the existing
  [migration workflow](../.github/workflows/deploy-migrations.yml) against the
  release database. Verify `20261217090000_user_profiles_and_personal_contacts`
  is applied with `prisma migrate status`. Confirm RLS is enabled and the
  API roles cannot read or change either private table. Verify the application
  role can read its own test profile and contacts through the authorised API.
- [ ] Release the application. Check an existing wallet and its contacts,
  opt-in and revocation with two test accounts, a wallet transfer containing
  only shared entries, and a payment draft. Stop before proposing a transaction.
- [ ] If rollback is needed, revert the application release. Keep the additive
  schema and all new rows. Record the deployed version and smoke-test results
  before marking the feature shipped.
