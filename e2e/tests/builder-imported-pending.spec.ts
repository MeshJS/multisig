import { registerMockedChain, expectReads, mockRead } from "../helpers/koiosMocks";
import { MeshTxBuilder, serializeNativeScript } from "@meshsdk/core";
import { csl } from "@meshsdk/core-csl";
import superjson from "superjson";
import { test, expect } from "../fixtures/authFixture";
import { getWallet, loadContext } from "../helpers/contextLoader";
import { legacyPaymentScript, signerOrderScript } from "../../scripts/ci/framework/walletScripts";
import {
  FAKE_UTXO_TX_HASH,
  mockTxFlowReads,
  mockWalletUtxos,
} from "../helpers/phase3Mocks";

registerMockedChain();

// Full application routes and real codecs. Pending rows and chain responses are
// boundary fixtures: no proposal is persisted and no transaction is broadcast.
for (const [origin, entry] of [
  ["legacy", "deep link"],
  ["legacy", "pending picker"],
  ["legacy", "transaction card"],
  ["Summon", "deep link"],
] as const) {
  test(`${origin} imported transfer loads, edits and rebuilds via ${entry}`, async ({
    page,
    authenticateAs,
  }) => {
    const context = loadContext();
    const summon = origin === "Summon";
    const wallet = getWallet(context, summon ? "hierarchical" : "legacy");
    const { scriptCbor, address } = summon
      ? serializeNativeScript(
          { type: "all", scripts: [signerOrderScript(wallet.signerAddresses, 2)] },
          undefined, context.networkId, true,
        )
      : legacyPaymentScript(wallet.signerAddresses, 2, context.networkId);
    if (!scriptCbor) throw new Error("Missing imported payment script");
    expect(address).toBe(wallet.walletAddress);
    const description = summon ? "Summon imported transfer" : "Legacy imported transfer";
    const walletRecord = {
      id: wallet.walletId,
      name: "Phase 2 browser wallet",
      description: "",
      type: summon ? "all" : "atLeast",
      numRequiredSigners: 2,
      scriptCbor,
      // The nested API wallet alone would not exercise the Summon import path.
      rawImportBodies: summon
        ? { multisig: { address, payment_script: scriptCbor, stake_script: null } }
        : null,
      signersAddresses: wallet.signerAddresses,
      signersDescriptions: [],
      signersStakeKeys: [],
      signersDRepKeys: [],
      ownerAddress: context.signerAddresses[0],
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const builder = new MeshTxBuilder({});
    const original = await builder
      .txIn(
        FAKE_UTXO_TX_HASH,
        0,
        [{ unit: "lovelace", quantity: "600000000" }],
        address,
      )
      .txInScript(scriptCbor)
      .txOut(context.signerAddresses[0]!, [
        { unit: "lovelace", quantity: "8000000" },
      ])
      .changeAddress(address)
      .complete();
    // Exact legacy importer shape: untyped inputs and no output provenance.
    const txJson = JSON.stringify({
      inputs: [
        {
          txIn: {
            txHash: FAKE_UTXO_TX_HASH,
            txIndex: 0,
            address,
            amount: [{ unit: "lovelace", quantity: "600000000" }],
          },
        },
      ],
      outputs: builder.meshTxBuilderBody.outputs,
      changeAddress: context.signerAddresses[0],
      fee: builder.meshTxBuilderBody.fee,
    });
    const id = "phase2-imported";
    let spent = entry === "pending picker";
    await authenticateAs(page, 0);
    expectReads(page, "addressUTxOs");
    await mockWalletUtxos(page);
    await mockTxFlowReads(page, address, { lovelace: "600000000" });
    // Exercise the unavailable -> retry transition in the real picker.
    await mockRead(page, "addressUTxOs", (r) =>
      spent && r.address === address ? [] : undefined,
    );
    const unsupportedTx = csl.Transaction.from_hex(original);
    const unsupportedInputs = csl.TransactionInputs.new();
    unsupportedInputs.add(
      csl.TransactionInput.new(
        csl.TransactionHash.from_hex("44".repeat(32)),
        0,
      ),
    );
    const unsupportedBody = csl.TransactionBody.new_tx_body(
      unsupportedInputs,
      unsupportedTx.body().outputs(),
      unsupportedTx.body().fee(),
    );
    unsupportedBody.set_ttl(csl.BigNum.from_str("0"));
    const unsupported = csl.Transaction.new(
      unsupportedBody,
      unsupportedTx.witness_set(),
    ).to_hex();
    await page.route("**/api/trpc/**", async (route) => {
      const procedures = new URL(route.request().url()).pathname
        .split("/api/trpc/")[1]!
        .split(",");
      const index = procedures.indexOf("transaction.getPendingTransactions");
      if (
        index < 0 &&
        !procedures.some((name) =>
          ["wallet.getWallet", "wallet.getUserWallets"].includes(name),
        )
      )
        return route.fallback();
      const response = await route.fetch();
      const payload: unknown = await response.json();
      if (!Array.isArray(payload)) throw new Error("Expected a tRPC batch response");
      procedures.forEach((name, i) => {
        if (name === "wallet.getWallet" || name === "wallet.getUserWallets")
          payload[i] = {
            result: {
              data: superjson.serialize(
                name === "wallet.getWallet" ? walletRecord : [walletRecord],
              ),
            },
          };
      });
      const row = {
        id,
        walletId: wallet.walletId,
        txCbor: original,
        txJson,
        signedAddresses: context.signerAddresses.slice(0, 1),
        rejectedAddresses: [],
        state: 0,
        description,
        createdAt: new Date(),
        updatedAt: new Date(),
        txHash: null,
      };
      if (index >= 0)
        payload[index] = {
          result: {
            data: superjson.serialize([
              row,
              // JSON claims an ordinary transfer; the original bytes contain a TTL.
              {
                ...row,
                id: "phase2-unsupported",
                txCbor: unsupported,
                txJson: txJson.replaceAll(FAKE_UTXO_TX_HASH, "44".repeat(32)),
                description: "Unsupported validity window",
              },
            ]),
          },
        };
      await route.fulfill({ response, status: 200, json: payload });
    });
    await page.goto(
      `/wallets/${wallet.walletId}/${entry === "transaction card" ? "transactions" : `build${entry === "deep link" ? `?tx=${id}` : ""}`}`,
    );
    if (entry === "transaction card") {
      await page
        .getByRole("button", { name: "More", exact: true })
        .first()
        .click();
      await expect(page.getByTestId(`edit-in-builder-${id}`)).toContainText(
        "Edit in Builder",
      );
      await expect(page.getByTestId(`edit-in-builder-${id}`)).not.toContainText(
        "Checking",
      );
      await page.getByTestId(`edit-in-builder-${id}`).click();
    }
    if (entry === "pending picker") {
      await page.getByTestId("tx-builder-load-pending").click();
      const picker = page.getByRole("dialog", {
        name: "Edit a pending transaction",
      });
      await expect(picker.getByTestId(`load-pending-tx-${id}`)).toContainText(
        /unavailable or spent/,
      );
      await expect(picker.getByTestId(`load-pending-tx-${id}`)).toBeDisabled();
      await expect(
        picker.getByTestId("load-pending-tx-phase2-unsupported"),
      ).toContainText("Validity windows");
      await expect(
        picker.getByTestId("load-pending-tx-phase2-unsupported"),
      ).toBeDisabled();
      spent = false;
      await picker
        .getByRole("button", {
          name: "Retry editing compatibility for Legacy imported transfer",
        })
        .click();
      await expect(picker.getByTestId(`load-pending-tx-${id}`)).toBeEnabled();
      await picker.getByTestId(`load-pending-tx-${id}`).click();
    }
    await expect(page.getByTestId("tx-builder-editing-banner")).toContainText(
      description,
    );
    await expect(
      page.locator('[data-testid^="tx-flow-node-draftout:"]'),
    ).toHaveCount(2);
    // Both outputs survive; choose the payment by its signer label.
    await page
      .locator('[data-testid^="tx-flow-node-draftout:"]')
      .filter({ hasText: "Signer 1" })
      .click();
    await page.getByRole("spinbutton").fill("7");
    await page.getByTestId("tx-builder-test-build").click();
    await expect(page.getByTestId("tx-builder-build-result")).toHaveAttribute(
      "data-status",
      "ok",
    );
    await page.getByTestId("tx-builder-build").click();
    const replacement = page.getByRole("dialog", {
      name: "Replace pending transaction?",
    });
    await expect(replacement).toContainText("You'll sign the new version now.");
    await replacement
      .getByRole("button", { name: "Cancel", exact: true })
      .click();
  });
}
