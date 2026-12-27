import { test, expect, type Page } from "@playwright/test";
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

type MockState = {
  required: Set<Read["operation"]>;
  unexpected: string[];
};
const mocks = new WeakMap<Page, MockState>();

export function hasMockChain(page: Page) {
  return mocks.has(page);
}

// Opt in per mocked spec. Live scenarios (including the ring) never install
// this fallback or replace the signer's own UTxO lookup.
export function registerMockedChain() {
  test.beforeEach(async ({ page }) => {
    const state: MockState = { required: new Set(), unexpected: [] };
    mocks.set(page, state);
    await page.route(
      /\/api\/(?:koios(?:-transaction)?|blockfrost)(?:[/?]|$)|^https?:\/\/(?:[^/]+\.)?(?:blockfrost\.io|koios\.rest)\//i,
      async (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        const operation = request.method() === "POST"
          ? (request.postDataJSON() as { operation?: string })?.operation
          : undefined;
        state.unexpected.push(operation ?? path);
        await route.abort();
      },
    );
    // The wallet layout can refresh these in the background.
    await mockRead(page, "history", () => []);
    await mockRead(page, "drep", () => ({ error: "Not found" }), 404);
    await mockRead(page, "account", () => ({ error: "Not found" }), 404);
    await mockParameters(page);
  });

  test.afterEach(async ({ page }) => {
    const state = mocks.get(page)!;
    expect(state.unexpected, "Unexpected chain calls").toEqual([]);
    expect([...state.required], "Expected Koios mocks were not reached").toEqual([]);
  });
}

export function expectReads(page: Page, ...operations: Read["operation"][]) {
  const state = mocks.get(page);
  if (!state) throw new Error("Install registerMockedChain before expecting reads");
  for (const op of operations) state.required.add(op);
}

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
    mocks.get(page)?.required.delete(operation);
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
    if (operation !== "parameters") {
      // In guarded specs the final handler records unexpected operations.
      // Keep unguarded parameter fixtures from forwarding a submission.
      return hasMockChain(page) ? route.fallback() : route.abort();
    }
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
