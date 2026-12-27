import type { Page } from "@playwright/test";
import {
  DEFAULT_PROTOCOL_PARAMETERS,
  DEFAULT_V1_COST_MODEL_LIST,
  DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST,
} from "@meshsdk/core";
import type { ReadRequest } from "../../src/lib/koios/contracts";
import type { WalletRequest } from "../../src/lib/koios/wallet";

import type { GovernanceRequest } from "../../src/lib/koios/governance";

type Read = ReadRequest | WalletRequest | GovernanceRequest;

// Different operations share one URL. Delegate unmatched requests to the
// next Playwright handler so a spec can override a single address or hash.
export async function mockRead<K extends Read["operation"]>(
  page: Page,
  operation: K,
  answer: (request: Extract<Read, { operation: K }>) => unknown,
  status = 200,
) {
  await page.route("**/api/koios", async (route) => {
    const request = route.request().postDataJSON() as Read;
    if (request.operation !== operation) return route.fallback();
    const json = await answer(request as Extract<Read, { operation: K }>);
    if (json === undefined) return route.fallback();
    return route.fulfill({ json, status });
  });
}

export function meshOutput(row: {
  address: string;
  tx_hash: string;
  output_index: number;
  amount: { unit: string; quantity: string }[];
  inline_datum?: string | null;
  data_hash?: string | null;
}) {
  return {
    input: { txHash: row.tx_hash, outputIndex: row.output_index },
    output: {
      address: row.address,
      amount: row.amount,
      plutusData: row.inline_datum ?? undefined,
      dataHash: row.data_hash ?? undefined,
    },
  };
}

export async function mockParameters(page: Page) {
  await page.route("**/api/koios-transaction", (route) => {
    const { operation } = route.request().postDataJSON() as {
      operation: string;
    };
    if (operation !== "parameters") return route.abort();
    return route.fulfill({
      json: {
        protocol: DEFAULT_PROTOCOL_PARAMETERS,
        models: {
          PlutusV1: DEFAULT_V1_COST_MODEL_LIST,
          PlutusV2: DEFAULT_V2_COST_MODEL_LIST,
          PlutusV3: DEFAULT_V3_COST_MODEL_LIST,
        },
      },
    });
  });
}
