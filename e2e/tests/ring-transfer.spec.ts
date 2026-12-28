// Phase 4: Full browser-driven ring transfer test.
//
// Three legs run in parallel (one worker each). Every leg spends from a
// different multisig wallet (legacy, hierarchical, sdk), so the legs never
// compete for the same UTxOs — incoming deposits from a concurrent leg do not
// invalidate a source wallet's existing inputs. Each source wallet must hold
// enough ADA on its own (transfer amount + ~0.5 ADA fees); bootstrap funds
// each with at least 5 ADA.  Each leg:
//   1. Proposer (signer 0) creates the transaction via the UI — the proposer
//      auto-signs during creation (1 of 2 required signatures).
//   2. Signer 1 opens the transactions page and clicks "Approve & Sign" —
//      this reaches the 2-of-3 threshold and triggers an on-chain broadcast.
//   3. Test asserts the tx-broadcast-success indicator appears and the card
//      disappears from pending.

import { test, expect } from "../fixtures/authFixture";
import { loadContext, getWallet } from "../helpers/contextLoader";
import type { CIWalletType } from "../helpers/contextLoader";
import type { UTxO } from "@meshsdk/core";
import { getKoiosReader } from "../../src/lib/server/koios/reader";
import { mockRead } from "../helpers/koiosMocks";
import { sharePaymentScript } from "../../scripts/ci/framework/walletScripts";
import type { Page } from "@playwright/test";
import jwt from "jsonwebtoken";
const { sign } = jwt;

const LOVELACE = Number(process.env.CI_TRANSFER_LOVELACE ?? "2000000");
// The new-transaction form amount input expects ADA (lovelace / 1_000_000)
const ADA_AMOUNT = String(LOVELACE / 1_000_000);
const MIN_SOURCE_LOVELACE = LOVELACE + 500_000;

const LEGS: Array<{ name: string; srcType: CIWalletType; dstType: CIWalletType }> = [
  { name: "legacy → hierarchical", srcType: "legacy",       dstType: "hierarchical" },
  { name: "hierarchical → sdk",    srcType: "hierarchical", dstType: "sdk"          },
  { name: "sdk → legacy",          srcType: "sdk",          dstType: "legacy"       },
];

type PendingTransaction = {
  id: string;
  signedAddresses?: string[];
  rejectedAddresses?: string[];
  state?: number;
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function totalLovelace(utxos: UTxO[]): number {
  return utxos.reduce((sum, utxo) => {
    const lovelace = utxo.output.amount.find((asset) => asset.unit === "lovelace");
    return sum + Number(lovelace?.quantity ?? 0);
  }, 0);
}

// 300s timeout: when a prior run left a source wallet underfunded, the leg
// that refills it runs concurrently — broadcast plus preprod confirmation can
// take a few minutes, and this wait is what lets the ring self-heal.
async function waitForSpendableUtxos(
  address: string,
  minLovelace: number,
  timeoutMs = 300_000,
): Promise<UTxO[]> {
  const deadline = Date.now() + timeoutMs;
  const provider = getKoiosReader(0);
  let lastBalance: number | undefined;
  let lastError: Error | undefined;

  while (Date.now() < deadline) {
    let utxos: UTxO[];
    try {
      utxos = await provider.fetchAddressUTxOs(address);
      lastError = undefined;
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      await sleep(10_000);
      continue;
    }
    lastBalance = totalLovelace(utxos);
    if (utxos.length > 0 && lastBalance >= minLovelace) {
      return utxos;
    }
    await sleep(10_000);
  }

  if (lastError) throw lastError;
  throw new Error(
    `Wallet ${address} did not expose spendable UTxOs >= ${minLovelace} lovelace after ${timeoutMs}ms; last balance was ${lastBalance}`,
  );
}

async function waitForUtxoSelectorLoaded(
  page: Page,
  newTransactionUrl: string,
  diagnostics: string[],
): Promise<void> {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    diagnostics.push(`loading new transaction page attempt ${attempt}`);
    await page.goto(newTransactionUrl);

    const loaded = await page
      .waitForSelector('[data-testid="utxo-selector"][data-loaded="true"]', {
        timeout: 60_000,
      })
      .then(() => true)
      .catch(() => false);

    if (loaded) {
      diagnostics.push(`utxo selector loaded on attempt ${attempt}`);
      return;
    }

    const state = await page
      .evaluate(() => {
        const selector = document.querySelector('[data-testid="utxo-selector"]');
        return {
          href: window.location.href,
          selectorExists: !!selector,
          selectorLoaded: selector?.getAttribute("data-loaded") ?? null,
          bodyText: document.body.innerText.slice(0, 2000),
        };
      })
      .catch((error) => ({ evaluateError: String(error) }));
    diagnostics.push(`attempt ${attempt} page state: ${JSON.stringify(state)}`);
  }

  throw new Error(
    `UTxO selector did not finish loading after 3 page loads\n${diagnostics.join("\n")}`,
  );
}

async function waitForSelectedInputUtxos(
  page: Page,
  diagnostics: string[],
): Promise<void> {
  const selectedCount = await page
    .waitForFunction(
      () => {
        const match = /Input UTxOs \((\d+)\)/.exec(document.body.innerText);
        const count = match ? Number(match[1]) : 0;
        return count > 0 ? count : false;
      },
      { timeout: 30_000 },
    )
    .then((handle) => handle.jsonValue() as Promise<number>)
    .catch(async () => {
      await page
        .getByRole("button", { name: /select multisig utxos/i })
        .click({ timeout: 2_000 })
        .catch(() => undefined);

      const state = await page
        .evaluate(() => ({
          href: window.location.href,
          bodyText: document.body.innerText.slice(0, 4000),
        }))
        .catch((error) => ({ evaluateError: String(error) }));

      throw new Error(
        `No input UTxOs were selected before submit.\n${diagnostics.join("\n")}\npage state: ${JSON.stringify(state)}`,
      );
    });

  diagnostics.push(`input utxos selected=${selectedCount}`);
}

async function getPendingTransactions(
  page: Page,
  walletId: string,
  signerAddress: string,
): Promise<PendingTransaction[]> {
  const jwtSecret = process.env.CI_JWT_SECRET;
  if (!jwtSecret) {
    throw new Error("CI_JWT_SECRET must be set to verify pending transactions");
  }
  const token = sign({ address: signerAddress }, jwtSecret, { expiresIn: "1h" });
  const resp = await page.request.get(
    `/api/v1/pendingTransactions?walletId=${encodeURIComponent(walletId)}&address=${encodeURIComponent(signerAddress)}`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  );
  if (!resp.ok()) {
    throw new Error(
      `pendingTransactions failed ${resp.status()}: ${await resp.text().catch(() => "")}`,
    );
  }
  return (await resp.json()) as PendingTransaction[];
}

async function expectNoPendingTransactions(
  page: Page,
  walletId: string,
  signerAddress: string,
): Promise<void> {
  const transactions = await getPendingTransactions(page, walletId, signerAddress);
  if (transactions.length > 0) {
    throw new Error(
      `Wallet ${walletId} has ${transactions.length} pending transaction(s) before this leg: ${transactions
        .map((transaction) => transaction.id)
        .join(", ")}. Reset the Playwright stack with docker compose -f docker-compose.playwright.yml --env-file .env.playwright down -v --remove-orphans, then rerun bootstrap.`,
    );
  }
}

async function expectPendingTransactionState(
  page: Page,
  walletId: string,
  signerAddress: string,
  txId: string,
  expected: {
    signedAddresses: string[];
    rejectedAddresses?: string[];
    state?: number;
  },
): Promise<PendingTransaction> {
  const transactions = await getPendingTransactions(page, walletId, signerAddress);
  const transaction = transactions.find((pending) => pending.id === txId);

  expect(
    transaction,
    `Expected pending transaction ${txId} in wallet ${walletId}`,
  ).toBeTruthy();

  const signedAddresses = transaction!.signedAddresses ?? [];
  expect(
    signedAddresses.sort(),
    `Unexpected signed addresses for pending transaction ${txId}`,
  ).toEqual([...expected.signedAddresses].sort());

  if (expected.rejectedAddresses) {
    const rejectedAddresses = transaction!.rejectedAddresses ?? [];
    expect(
      rejectedAddresses.sort(),
      `Unexpected rejected addresses for pending transaction ${txId}`,
    ).toEqual([...expected.rejectedAddresses].sort());
  }

  if (expected.state !== undefined) {
    expect(transaction!.state).toBe(expected.state);
  }

  return transaction!;
}

// Poll /api/v1/pendingTransactions until the given tx ID is no longer listed,
// indicating the broadcast was accepted and the DB record updated.
async function waitForTxCleared(
  page: Page,
  walletId: string,
  signerAddress: string,
  txId: string,
  timeoutMs = 120_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const transactions = await getPendingTransactions(page, walletId, signerAddress);
    if (!transactions.some((t) => t.id === txId)) return;
    await page.waitForTimeout(5_000);
  }
  throw new Error(
    `Transaction ${txId} still pending in wallet ${walletId} after ${timeoutMs}ms`,
  );
}

test.describe("ring transfer", () => {
  // Each leg has a distinct source wallet, so they can run on separate workers.
  test.describe.configure({ mode: "parallel" });

  for (const leg of LEGS) {
    test(`ring transfer: ${leg.name}`, async ({ page, authenticateAs }) => {
      test.setTimeout(600_000);

      const ctx = loadContext();
      expect(ctx.networkId).toBe(0);
      const srcWallet = getWallet(ctx, leg.srcType);
      const dstWallet = getWallet(ctx, leg.dstType);
      const diagnostics: string[] = [];
      page.on("console", (message) => {
        if (message.type() === "error" || message.type() === "warning") {
          diagnostics.push(`browser console ${message.type()}: ${message.text()}`);
        }
      });
      page.on("pageerror", (error) => {
        diagnostics.push(`browser pageerror: ${error.message}`);
      });

      // ── Step 1: Proposer (signer 0) creates the transaction ───────────────
      await authenticateAs(page, 0);
      await expectNoPendingTransactions(
        page,
        srcWallet.walletId,
        ctx.signerAddresses[0]!,
      );

      const sourceUtxos = await waitForSpendableUtxos(
        srcWallet.walletAddress,
        MIN_SOURCE_LOVELACE,
      );
      diagnostics.push(
        `source ${srcWallet.walletAddress} visible utxos=${sourceUtxos.length} lovelace=${totalLovelace(sourceUtxos)}`,
      );
      // Pin only this source address to the complete live snapshot. Other
      // requests (including submission) still use the real Preprod backend.
      let reads = 0;
      await mockRead(page, "addressUTxOs", (request) => {
        if (request.address !== srcWallet.walletAddress || request.asset)
          return undefined;
        expect(request.network).toBe(0);
        reads++;
        return sourceUtxos;
      });
      await waitForUtxoSelectorLoaded(
        page,
        `/wallets/${srcWallet.walletId}/transactions/new`,
        diagnostics,
      );

      // Fill first recipient row (index 0)
      await page.fill(`[data-testid="recipient-address-input-0"]`, dstWallet.walletAddress);
      await page.fill(`[data-testid="amount-input-0"]`, ADA_AMOUNT);
      await waitForSelectedInputUtxos(page, diagnostics);
      expect(reads).toBeGreaterThan(0);

      // The layout re-checks the wallet session on every full-page navigation.
      // If the WalletAuthModal appears (session check returned unauthorized), wait for
      // it to auto-close — with autoAuthorize=true and the wallet mock connected it
      // signs and closes within a few seconds.  waitForFunction returns immediately
      // when no dialog is present so this adds negligible delay in the happy path.
      await page.waitForFunction(
        () => document.querySelectorAll('[role="dialog"][data-state="open"]').length === 0,
        { timeout: 30_000 },
      ).catch(() => undefined);

      // Submit — the hook calls activeWallet.signTx (bridges to meshSign) then
      // calls createTransaction tRPC mutation and redirects to transactions page.
      const createTransactionResponsePromise = page.waitForResponse(
        (response) =>
          response.url().includes("/api/trpc/transaction.createTransaction") &&
          response.request().method() === "POST",
        { timeout: 90_000 },
      );
      await page.click('[data-testid="create-transaction-button"]');

      const createTransactionResponse = await createTransactionResponsePromise;
      expect(
        createTransactionResponse.ok(),
        `createTransaction failed ${createTransactionResponse.status()}: ${await createTransactionResponse.text().catch(() => "")}`,
      ).toBe(true);

      const transactionsUrl = `/wallets/${srcWallet.walletId}/transactions`;
      await page.goto(transactionsUrl);
      await expect(page).toHaveURL(new RegExp(`/wallets/${srcWallet.walletId}/transactions$`));

      // Extract the newly created transaction's ID from the first pending tx card
      const txCard = page.locator('[data-testid^="tx-card-"]').first();
      await txCard.waitFor({ state: "visible", timeout: 30_000 });
      const cardTestId = await txCard.getAttribute("data-testid");
      const transactionId = cardTestId!.replace("tx-card-", "");
      expect(transactionId).toBeTruthy();

      await expectPendingTransactionState(
        page,
        srcWallet.walletId,
        ctx.signerAddresses[0]!,
        transactionId,
        {
          signedAddresses: [ctx.signerAddresses[0]!],
          rejectedAddresses: [],
          state: 0,
        },
      );

      // The proposer auto-signed while creating the transaction, so they should
      // see the pending card but no duplicate signing action.
      await expect(
        page.locator(`[data-testid="tx-card-${transactionId}"]`),
      ).toBeVisible();
      await expect(
        page.locator(`[data-testid="sign-button-${transactionId}"]`),
      ).toHaveCount(0);

      // ── Step 2: Signer 1 signs → broadcast (threshold 2-of-3 now met) ─────
      await authenticateAs(page, 1);

      await page.goto(`/wallets/${srcWallet.walletId}/transactions`);

      // Confirm the tx card is still pending (proposer signed, threshold not yet met)
      await page.waitForSelector(`[data-testid="tx-card-${transactionId}"]`, {
        timeout: 20_000,
      });
      await expectPendingTransactionState(
        page,
        srcWallet.walletId,
        ctx.signerAddresses[1]!,
        transactionId,
        {
          signedAddresses: [ctx.signerAddresses[0]!],
          rejectedAddresses: [],
          state: 0,
        },
      );
      await expect(
        page.locator(`[data-testid="sign-button-${transactionId}"]`),
      ).toBeVisible();

      // Different addresses may share the same payment script. In that case
      // signing can submit immediately, so arm the listeners before the click.
      const sameScript = sharePaymentScript(srcWallet.walletAddress, dstWallet.walletAddress);
      const signButton = page.getByTestId(`sign-button-${transactionId}`);
      let submitButton = signButton;
      if (!sameScript) {
        await signButton.click();
        const reviewDialog = page.getByTestId("pending-risk-dialog");
        await expect(reviewDialog).toBeVisible({ timeout: 90_000 });
        await expect(reviewDialog).toContainText(dstWallet.walletAddress);
        await expect(reviewDialog.getByRole("checkbox")).toHaveCount(0);
        submitButton = reviewDialog.getByRole("button", { name: "Continue to signing" });
        await expect(submitButton).toBeEnabled();
      }

      const [updateTransactionResponse] = await Promise.all([
        page.waitForResponse(
          (response) =>
            response.url().includes("/api/trpc/transaction.updateTransaction") &&
            response.request().method() === "POST",
          { timeout: 90_000 },
        ),
        page.waitForSelector('[data-testid="tx-broadcast-success"]', {
          timeout: 90_000,
        }),
        submitButton.click(),
      ]);
      expect(
        updateTransactionResponse.ok(),
        `updateTransaction failed ${updateTransactionResponse.status()}: ${await updateTransactionResponse.text().catch(() => "")}`,
      ).toBe(true);

      // The pending tx card should be removed once the updateTransaction mutation
      // invalidates getPendingTransactions and the list refetches.
      await page
        .waitForSelector(`[data-testid="tx-card-${transactionId}"]`, {
          state: "detached",
          timeout: 30_000,
        })
        .catch(() => {
          // If the card hasn't detached yet, also poll the REST API as a fallback
        });

      // REST-level verification — confirms the DB record is no longer pending
      await waitForTxCleared(
        page,
        srcWallet.walletId,
        ctx.signerAddresses[1]!,
        transactionId,
        60_000,
      );
    });
  }
});
