import { type Page } from "@playwright/test";
import { bech32 } from "@scure/base";
import {
  DEFAULT_V1_COST_MODEL_LIST,
  DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST,
} from "@meshsdk/core";

import { buildCip30MockScript } from "./cip30Mock";
import { buildTwoOfThreeScript } from "./apiHelpers";

// No signing, database writes or real IPFS uploads. Exercise the actual pages,
// wallet bridge and tRPC query cache with synthetic accounts and a local API.
export const hex = (byte: string) => "00" + byte.repeat(56);
export const encode = (raw: string, prefix = "addr_test") =>
  bech32.encode(prefix, bech32.toWords(Buffer.from(raw, "hex")), false);
export const signers = ["11", "22", "33"].map((byte) => encode(hex(byte)));
export const address = signers[0]!;
const reward = "e0" + "11".repeat(28);
// Playwright matches the newest route first. Register these after the app API
// mock because Blockfrost also includes /api/ in its URLs.
export async function mockChainReads(page: Page) {
  await page.route("**/epochs/latest/parameters", (route) =>
    route.fulfill({
      json: {
        cost_models_raw: {
          PlutusV1: DEFAULT_V1_COST_MODEL_LIST,
          PlutusV2: DEFAULT_V2_COST_MODEL_LIST,
          PlutusV3: DEFAULT_V3_COST_MODEL_LIST,
        },
      },
    }),
  );
  await page.route("**/addresses/*/utxos*", (route) =>
    route.fulfill({ json: [] }),
  );
}

export async function setupWallet(page: Page) {
  const wallet = {
    id: "profile-fixture",
    name: "Treasury",
    description: "",
    type: "atLeast",
    signersDescriptions: ["Treasurer", "Second signer", "Third signer"],
    signersAddresses: signers,
    signersStakeKeys: [],
    signersDRepKeys: [],
    verified: [address],
    ownerAddress: address,
    numRequiredSigners: 2,
    isArchived: false,
    scriptCbor: (await buildTwoOfThreeScript(signers)).scriptCbor,
  };
  const user = {
    id: "test-user",
    address,
    stakeAddress: encode(reward, "stake_test"),
    drepKeyHash: "",
    discordId: "",
    nostrKey: null,
  };
  await page.addInitScript({
    content: buildCip30MockScript({
      walletName: "meshci",
      changeAddress: hex("11"),
      usedAddresses: [hex("11")],
      rewardAddresses: [reward],
    }),
  });
  await page.addInitScript(() => {
    localStorage.setItem(
      "mesh-wallet-persist",
      JSON.stringify({ walletName: "meshci" }),
    );
    Object.assign(window, { __ci_getUtxos: async () => [] });
  });
  return { wallet, user };
}
