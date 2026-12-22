---
type: feature
area: Growth & Accounts
state: in-progress
owner: Andre
milestone: 2026-12
updated: 2026-12-20
---

# User Profiles & Contacts

Scheduled for **MRP Month 9 — December 2026**, owned by **Andre**.
See the [implementation plan](../../docs/user-profiles-contacts-plan.md)
and [roadmap](../../ROADMAP.md#month-9--december-2026).

**Progress, 2026-12-20.** Phases 1–6 are verified locally. The Phase 1
migration is applied to the local development database. Users can edit their
profile, opt into sharing with accepted wallets and view shared signer profiles
on Overview. The Contacts page supports private and wallet address books,
including reviewed copies to a wallet. Overview previews shared contacts and
lets users save signers privately. Pending signer lists show permitted profiles.
Users can save recipients from pending and historical payments, search both
books and signers in either builder, and start an editable draft from Contacts.
Production deployment and [release checks](../../docs/user-profiles-contacts-plan.md#release-steps) remain open.

## Goal

Help people recognise the collaborators they already work with and the
recipients they pay, even when they manage several multisigs. A signer should
be able to save a contractor once, recognise them in payment history and use
the same address in another wallet without sharing private notes.

## Planned experience

### My profile

Edit an optional display name, photo and short bio at the top of `/user`.
Show the current user's name and avatar in the account menu. Profiles start
private. Users can opt in to sharing with members of multisigs they have
explicitly accepted and turn sharing off again. Adding someone's address to a
wallet or contact book cannot grant access to their profile.

Explain before upload that IPFS images are public and may remain accessible
even after someone removes the photo from their profile. Keep Discord and
other account details separate from the shared profile.

### Contacts

Place **Contacts** alongside **My wallets** in the desktop and mobile menus.
The dedicated `/contacts` page has two tabs.

| Tab | Who can use it | Where entries appear |
| --- | --- | --- |
| My Contacts | Only the connected user | Across that user's multisigs |
| Wallet Contacts | Signers and owners of the selected multisig | In that wallet only, with a wallet selector to switch books |

Search by name or address, add, edit and delete entries, copy a full address
and start a payment. Recipients need only a valid Cardano payment address.
Copying a personal contact to a wallet requires confirming the destination
and the fields other members will see. Leave private notes out by default.
The resulting entries can be edited independently.

Keep a compact Contacts summary on Wallet Overview. **View all contacts**
opens Wallet Contacts with that multisig selected.

### Recognising people while working

- Open a signer's profile from Overview and save their address to My Contacts.
  Keep their wallet role visible alongside any permitted profile.
- Search signers, wallet contacts and personal contacts in both transaction
  builders. Show the source of each entry and let users inspect the full address.
- Recognise signers and recipients on pending and historical transactions.
  Offer **Save contact** for unfamiliar payment addresses.
- Keep wallet descriptions, saved names and self-chosen profile names distinct.
  A profile edit cannot rename a saved contact or redirect a payment.

## Acceptance criteria

1. A new user can skip profile setup. Editing or clearing a profile works
   without changing the multisig's image, signer descriptions or account links.
2. A private profile is visible only to its owner. Sharing requires both opt-in
   and wallet acceptance by the profile owner. Revoking either removes access
   on the next read. An unrelated user cannot retrieve the profile by address.
3. My Contacts works with zero multisigs. Switching connected accounts clears
   the previous user's contacts and profile from view. A wallet switch shows
   only that wallet's shared entries.
4. Existing wallet contacts remain usable. Copying into a shared book previews
   what will be shared, catches duplicates and never overwrites an existing
   entry silently. Wallet transfers exclude personal books and profiles.
5. A recipient saved from history can be found in both builders. Choosing
   **Send** opens an editable draft for the intended wallet and address.
   Invalid or incompatible addresses cannot be used for payment.
6. If names conflict, the user can identify the source and inspect the actual
   address. A label never implies verification, hides a warning or changes a
   draft. Private names and notes stay out of shared reviews and exports.
7. The account page, Contacts, Overview and both pickers work on phone,
   tablet and desktop with empty lists, long entries and unavailable images.

## Verification evidence

Local checks on 2026-12-20 used isolated PostgreSQL databases and Chromium
with synthetic wallet, API, chain and upload responses. Each row corresponds
to the acceptance criterion above.

| Criterion | Evidence | Remaining live checks |
| --- | --- | --- |
| 1. Optional profile | [PostgreSQL tests](../../src/__tests__/trpc/profilesContacts.test.ts) verify an empty private profile without a database insert. [Profile tests](../../e2e/tests/user-profile.spec.ts) cover save, reload, clear, upload failure and initials when an image is unavailable. | Live IPFS and gateway behaviour. |
| 2. Consent | The database suite checks opt-in, acceptance by wallet, revocation, signer removal, unrelated users and multi-address sessions. [Lookup tests](../../src/__tests__/userLookupPrivacy.test.ts) keep profile and book data out of general user queries. | Verify API roles and consent against the release environment. |
| 3. Account separation | [Contacts tests](../../e2e/tests/contacts.spec.ts) cover no wallets, keyboard tab changes, logout and reconnection with another account, and switching shared books. [Cache tests](../../src/__tests__/contactCache.test.ts) cover late results. | Wallet extension behaviour outside the synthetic provider. |
| 4. Existing contacts | The [rehearsal](../../scripts/verify-profiles-contacts.sql) preserves existing rows. Database tests race duplicate writes and pass an export through the receiving API. A shared entry and private entry with the same address retain distinct names and notes. | Transfer between separately deployed instances. |
| 5. Payments | [Recipient tests](../../e2e/tests/recipients.spec.ts) save from history, use both builders in another wallet, reject invalid and incompatible addresses and confirm the funding wallet. | Payment checks stop at editable drafts by design. |
| 6. Labels and drafts | [Directory tests](../../src/__tests__/recipientDirectory.test.ts) check label priority and script indicators. [Draft tests](../../src/__tests__/txBuilderStore.test.ts) preserve pending edits. [Review tests](../../src/__tests__/txReviewSummary.test.ts) use wallet labels. The browser test changes the saved address while a draft is open. | Check a shared review with two deployed accounts. |
| 7. Layout | [Layout checks](../../e2e/helpers/profileLayout.ts) test clipping and overlapping controls on the account editor, Contacts, Overview and both pickers at 375, 412, 768, 820, 1024, 1280 and 1440 px. | Physical devices and the separate chain-backed Overview and bot-grant suite. |

## Out of scope

Public directories, username search, friend requests, following, messaging,
social feeds, changes to invitations, and changes to transaction signing or
on-chain behaviour.

## Related

[[Invite Flow]] · [[Discover Page]]
