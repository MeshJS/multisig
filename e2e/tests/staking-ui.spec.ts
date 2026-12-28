// Phase 3 item 6: Staking UI.
//
// Proves the SDK staking page works in the browser without touching the chain:
//   - the page loads staking state and gates actions on pool selection
//   - inactive stake exposes RegisterAndDelegate; active stake exposes
//     Delegate + Deregister
//   - proposing a register+delegate certificate creates a pending transaction
//
// Runs against a throwaway 2-of-3 wallet created with the CI signers' stake
// keys (the app classifies it as an SDK wallet, so the staking page can derive
// a stake address and staking script). The wallet is unfunded: UTxOs and the
// account state are mocked, and the 2-of-3 threshold means the certificate
// proposal stays pending — nothing is broadcast. The stranded pending row is
// deleted in cleanup so reruns and parallel workers stay clean.

import { test, expect } from "../fixtures/authFixture";
import { resolvePoolId } from "@meshsdk/core";
import { mockRead } from "../helpers/koiosMocks";
import { loadContext } from "../helpers/contextLoader";
import { createThrowawayWallet, trpcMutate } from "../helpers/apiHelpers";
import {
  mockWalletUtxos,
  mockAccountState,
  mockPoolList,
  resolveStakePoolHex,
  waitForSinglePendingTransaction,
} from "../helpers/phase3Mocks";

test.describe("staking UI", () => {
  test("staking page gates actions on pool selection and account state", async ({
    page,
    authenticateAs,
  }) => {
    test.setTimeout(240_000);
    const ctx = loadContext();
    const poolHex = await resolveStakePoolHex(ctx);

    await authenticateAs(page, 0);
    const wallet = await createThrowawayWallet(
      page,
      ctx,
      `E2E staking-gates ${Date.now()}-${test.info().workerIndex}`,
      { withStakeKeys: true },
    );
    await mockWalletUtxos(page);
    await mockPoolList(page);
    await mockAccountState(page, { active: false });

    await page.goto(`/wallets/${wallet.walletId}/staking`);

    // Staking info loads from the mocked account state.
    await expect(page.getByRole("heading", { name: "Staking Info", exact: true })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText("Inactive", { exact: true })).toBeVisible();
    await expect(page.getByRole("group", { name: "Wallet vote delegation" })).toContainText("No vote delegation");

    // No staking actions are offered until a pool is chosen.
    await expect(page.getByRole("heading", { name: "Staking Actions" })).toHaveCount(0);

    const poolInput = page.getByPlaceholder("Enter pool ID");
    await poolInput.fill(poolHex);
    await expect(page.getByText("Selected Pool ID:")).toBeVisible();

    // Inactive stake: only the combined register+delegate action is offered.
    await expect(page.getByRole("heading", { name: "Staking Actions" })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "RegisterAndDelegate" }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Deregister" })).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Delegate", exact: true }),
    ).toHaveCount(0);

    const mode = page.getByLabel(/Governance vote delegation/);
    await expect(mode).toHaveAccessibleDescription(/takes you to .*Governance page/);
    await mode.selectOption({ label: "No-Confidence" });
    await expect(mode).toHaveValue("Always No Confidence");
    await mode.selectOption({ label: "Auto-Abstain" });
    await expect(mode).toHaveValue("Always Abstain");

    const drepId = "drep1ygqgayvx8yzsaj9hprja3l6jy3v4px9z3u8uvecuvm3f92ce7mckx";
    const details = { drep_id: drepId, drep_status: "registered", is_active: true, amount: "1000000" };
    await mockRead(page, "drepDirectory", ({ filter, page }) => ({
      counts: { all: 27, active: 26, inactive: 1 },
      totalLovelace: "27000000",
      profiles: [{
        details: { ...details, is_active: filter !== "inactive" },
        metadata: { json_metadata: { body: { givenName: `${filter} DRep ${page}` } } },
      }],
    }));
    await mockRead(page, "drep", () => details);
    await mode.selectOption({ label: "Choose a DRep (opens Governance)" });
    const directory = `/wallets/${wallet.walletId}/governance/drep`;
    await expect(page).toHaveURL(`**${directory}`);
    await expect(page.getByRole("button", { name: "Active", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("link", { name: "active DRep 1", exact: true })).toHaveAttribute("href", `${directory}/${drepId}`);
    const next = page.getByRole("button", { name: "Next page" });
    await next.click();
    await expect(page.getByRole("link", { name: "active DRep 2" })).toBeVisible();
    await expect(next).toBeDisabled();
    await page.getByRole("button", { name: "Inactive", exact: true }).click();
    await expect(page.getByRole("link", { name: "inactive DRep 1" })).toBeVisible();
    await expect(next).toBeDisabled();
    await page.getByRole("button", { name: "Active", exact: true }).click();
    await expect(page.getByRole("link", { name: "active DRep 1", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Delegate", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: /Delegate this wallet/ });
    await expect(dialog).toContainText(drepId);
    await expect(dialog.getByRole("button", { name: "Register stake and delegate vote" })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("link", { name: /Back to staking/ }).click();
    await expect(page).toHaveURL(`**/wallets/${wallet.walletId}/staking`);
  });

  test("active stake exposes delegate and deregister actions", async ({
    page,
    authenticateAs,
  }) => {
    test.setTimeout(240_000);
    const ctx = loadContext();
    const poolHex = await resolveStakePoolHex(ctx);

    await authenticateAs(page, 0);
    const wallet = await createThrowawayWallet(
      page,
      ctx,
      `E2E staking-active ${Date.now()}-${test.info().workerIndex}`,
      { withStakeKeys: true },
    );
    await mockWalletUtxos(page);
    await mockPoolList(page);
    await mockAccountState(page, {
      active: true, poolId: resolvePoolId(poolHex), rewards: "9000000", withdrawable: "3000000",
      dRepId: "drep_always_abstain",
    });

    await page.goto(`/wallets/${wallet.walletId}/staking`);
    await expect(page.getByRole("heading", { name: "Staking Info", exact: true })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText("Active", { exact: true })).toBeVisible();
    const delegation = page.getByRole("group", { name: "Wallet vote delegation" });
    await expect(delegation).toContainText("Auto-Abstain");
    await expect(delegation.getByRole("button", { name: "Auto-Abstain" })).toHaveCount(0);
    await delegation.getByRole("button", { name: "No-Confidence" }).click();
    const voteDialog = page.getByRole("dialog", { name: "Switch to No-Confidence?" });
    await expect(voteDialog.getByRole("button", { name: "Delegate vote", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(voteDialog).toHaveCount(0);
    await expect(delegation).toContainText("Auto-Abstain");
    await expect(delegation.getByRole("link", { name: "Browse DReps" })).toHaveAttribute(
      "href", `/wallets/${wallet.walletId}/governance/drep`,
    );
    await expect(page.getByText("₳ 3", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Withdrawal" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Delegate", exact: true })).toHaveCount(0);

    await page.getByPlaceholder("Enter pool ID").fill(poolHex);
    await expect(page.getByText(/already delegated to this pool/)).toBeVisible();

    await expect(page.getByRole("heading", { name: "Staking Actions" })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Delegate", exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Deregister" })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "RegisterAndDelegate" }),
    ).toHaveCount(0);
  });

  test("register & delegate certificate proposal creates a pending transaction", async ({
    page,
    authenticateAs,
  }) => {
    test.setTimeout(240_000);
    const ctx = loadContext();
    const poolHex = await resolveStakePoolHex(ctx);

    await authenticateAs(page, 0);
    const wallet = await createThrowawayWallet(
      page,
      ctx,
      `E2E staking-propose ${Date.now()}-${test.info().workerIndex}`,
      { withStakeKeys: true },
    );
    await mockWalletUtxos(page);
    await mockPoolList(page);
    await mockAccountState(page, { active: false });

    await page.goto(`/wallets/${wallet.walletId}/staking`);
    await expect(page.getByRole("heading", { name: "Staking Info", exact: true })).toBeVisible({ timeout: 60_000 });
    await page.getByPlaceholder("Enter pool ID").fill(poolHex);

    // The action card's UTxO selector must auto-select the mocked UTxO before
    // the certificate transaction can be built.
    await page.waitForSelector(
      '[data-testid="utxo-selector"][data-loaded="true"]',
      { timeout: 60_000 },
    );

    const createTransactionResponsePromise = page.waitForResponse(
      (response) =>
        response.url().includes("transaction.createTransaction") &&
        response.request().method() === "POST",
      { timeout: 120_000 },
    );
    await page.getByRole("button", { name: "RegisterAndDelegate" }).click();
    const createTransactionResponse = await createTransactionResponsePromise;
    expect(
      createTransactionResponse.ok(),
      `createTransaction failed ${createTransactionResponse.status()}: ${await createTransactionResponse.text().catch(() => "")}`,
    ).toBe(true);

    await expect(page.getByText("Stake Registered & Delegated").first()).toBeVisible({
      timeout: 30_000,
    });

    const pending = await waitForSinglePendingTransaction(
      page,
      wallet.walletId,
      ctx.signerAddresses[0]!,
    );
    try {
      // Only the proposer signed; 2-of-3 keeps the certificate pending.
      expect(pending.signedAddresses).toEqual([ctx.signerAddresses[0]!]);
      expect(pending.state).toBe(0);
    } finally {
      await trpcMutate(page, "transaction.deleteTransaction", {
        transactionId: pending.id,
      }).catch(() => undefined);
    }
  });
});
