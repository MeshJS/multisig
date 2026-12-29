import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Wallet } from "@/types/wallet";
import OriginalFunds, {
  AddressRows,
} from "@/components/pages/wallet/original-funds";
import { UpgradeStakingWallet } from "@/components/pages/wallet/info/upgrade-staking-wallet";

const mockRead = jest.fn<unknown, [{ source: string }, unknown]>();
const mockWallets = jest.fn<unknown, []>();
jest.mock("@/hooks/useUserWallets", () => () => mockWallets());
jest.mock("@/lib/zustand/user", () => ({ useUserStore: () => "signer" }));
jest.mock("@/lib/zustand/site", () => ({ useSiteStore: () => 0 }));
jest.mock("@/utils/api", () => ({
  api: {
    useUtils: () => ({}),
    useQueries: (
      queries: (api: {
        transaction: { originalFunds: typeof mockRead };
      }) => unknown[],
    ) => queries({ transaction: { originalFunds: mockRead } }),
    wallet: { approveStakingUpgrade: { useMutation: () => ({}) } },
    transaction: {
      originalFunds: { useQuery: () => ({}) },
      proposeOriginalTransfer: { useMutation: () => ({}) },
    },
  },
}));

const funds = {
  noticeVersion: "first",
  source: "old",
  destination: "default",
  assets: [
    { unit: "lovelace", quantity: "12345678" },
    { unit: "token", quantity: "1" },
  ],
};

const wallet = {
  id: "one",
  address: "default",
  capabilities: { originalAddress: "old" },
} as Wallet;

function render(data: unknown, eligible = true, overview = false) {
  mockRead.mockReturnValue({ data, isError: data instanceof Error });
  return renderToStaticMarkup(
    createElement(OriginalFunds, {
      wallet: eligible ? wallet : { ...wallet, capabilities: undefined },
      overview,
    }),
  );
}

function expanded(data: unknown, sources = ["old"]) {
  mockRead.mockReturnValue({ data, isError: data instanceof Error });
  return renderToStaticMarkup(
    createElement(AddressRows, {
      wallet,
      user: "signer",
      network: 0,
      sources,
      expanded: true,
      onToggle: jest.fn(),
    }),
  );
}

describe("staking upgrade notice", () => {
  const wallet = {
    id: "one",
    type: "all",
    address: "old",
    signersAddresses: ["signer", "second"],
    capabilities: { canStake: false, stakingUpgradeAddress: "new" },
    rawImportBodies: {
      paymentOnly: true,
      stakingUpgrade: {
        source: "old",
        destination: "new",
        approvals: ["signer"],
      },
    },
  } as Wallet;
  it("offers review and displays the signed-in signer's pending approval", () => {
    const html = renderToStaticMarkup(
      createElement(UpgradeStakingWallet, { appWallet: wallet }),
    );
    expect(html).toContain("1 of 2 required approvals");
    expect(html).toContain("You approved");
    expect(html).toContain("Review address change");
    expect(html).not.toContain("Approve address change");
  });
  it("hides upgrade prompts after the switch", () => {
    const appWallet = {
      ...wallet,
      capabilities: { canStake: true, canVote: false, address: "new" },
    };
    expect(
      renderToStaticMarkup(createElement(UpgradeStakingWallet, { appWallet })),
    ).toBe("");
  });
});

describe("original funds notice", () => {
  beforeEach(() => {
    mockRead.mockClear();
    mockWallets.mockReturnValue({ wallets: [] });
  });

  it("skips lookups on ineligible wallets and hides empty or stale results", () => {
    expect(render(null, false)).toBe("");
    expect(mockRead).not.toHaveBeenCalled();
    expect(render(null)).toBe("");
    expect(render({ ...funds, destination: "different" })).toBe("");
    expect(render({ ...funds, source: "different" })).toBe("");
    expect(render(new Error("offline"))).toBe("");
  });

  it("keeps checking without showing a dropdown for empty, failed, loading or mismatched addresses", () => {
    for (const data of [
      null,
      undefined,
      new Error("offline"),
      { ...funds, assets: [] },
      { ...funds, assets: [{ unit: "lovelace", quantity: "0" }] },
      { ...funds, source: "different" },
      { ...funds, destination: "different" },
    ]) {
      expect(render(data, true, true)).toBe("");
      expect(expanded(data)).toBe("");
    }
    expect(mockRead).toHaveBeenCalledWith(
      { walletId: "one", network: 0, source: "old", review: false },
      expect.objectContaining({ refetchInterval: 60_000, retry: 1 }),
    );
  });

  it("explains the balances only when expanded and lists only confirmed funded addresses", () => {
    const overview = render(funds, true, true);
    expect(overview).toContain("Other wallet addresses");
    expect(overview).toContain('aria-expanded="false"');
    expect(overview).not.toContain("Earlier versions");
    mockRead
      .mockReturnValueOnce({ data: null })
      .mockReturnValueOnce({
        data: { ...funds, source: "failed-address" },
        isError: true,
      })
      .mockReturnValueOnce({ data: undefined });
    const html = expanded(funds, [
      "empty-address",
      "failed-address",
      "loading-address",
      "old",
    ]);
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain("Earlier versions of Mesh Multisig");
    expect(html).toContain("separate from your current balance");
    expect(html.indexOf("Earlier versions")).toBeLessThan(
      html.indexOf("Refresh"),
    );
    expect(html).not.toMatch(/empty-address|failed-address|loading-address/);
    expect(html.match(/Refresh/g)).toHaveLength(1);
    expect(html).toContain("Review transfer");
  });

  it("shows a separate precise balance and offers review before any proposal", () => {
    const html = render(funds);
    expect(html).toContain("Additional balance available");
    expect(html).not.toContain('role="alert"');
    expect(html).toContain("₳12.345678 and 1 native asset");
    expect(html).toContain("Review transfer");
    expect(html).toContain("Dismiss");
    expect(html).not.toContain("Create proposal");
  });

  it("keeps uncertain matches and pending transfers inside the address list", () => {
    const other = { ...funds, blocked: "shared" };
    expect(render(other)).toBe("");
    expect(render(other, true, true)).toContain("Other wallet addresses");
    expect(render(other, true, true)).not.toContain("View details");
    const shared = expanded(other);
    expect(shared).toContain("View details");
    expect(shared).not.toContain("Review transfer");
    expect(shared).not.toContain("Another registered wallet");
    const pendingData = { ...funds, blocked: "pending", pendingId: "abc" };
    expect(render(pendingData)).toBe("");
    expect(render(pendingData, true, true)).toContain("Other wallet addresses");
    const pending = expanded(pendingData);
    expect(pending).toContain("/wallets/one/transactions#tx-abc");
    expect(pending).not.toContain("Review transfer");
    const recent = expanded({ ...pendingData, pendingId: null });
    expect(recent).toContain("View transactions");
    expect(recent).not.toContain("#tx-");
  });

  it("links only accessible exact matches, preferring active wallets", () => {
    const other = {
      name: "Treasury",
      id: "two",
      address: "old",
      signersAddresses: ["signer"],
    };
    const archived = { ...other, id: "archive", isArchived: true };
    mockWallets.mockReturnValue({ wallets: [archived, other] });
    expect(render(funds)).toBe("");
    expect(render(funds, true, true)).toContain("Other wallet addresses");
    const linked = expanded({ ...funds, blocked: "shared" });
    expect(linked).toContain("Treasury");
    expect(linked).toContain("/wallets/two/transactions");
    expect(linked).not.toContain("Review transfer");
    mockWallets.mockReturnValue({ wallets: [archived] });
    expect(expanded(funds)).toContain("(archived)");
    mockWallets.mockReturnValue({
      wallets: [
        { ...other, address: "different" },
        { ...other, signersAddresses: ["someone"] },
      ],
    });
    expect(expanded({ ...funds, blocked: "shared" })).not.toContain("Treasury");
    mockWallets.mockReturnValue({ wallets: [other], needsAuthorization: true });
    expect(expanded(funds)).not.toContain("Treasury");
    expect(render(funds)).toBe("");
    mockWallets.mockReturnValue({ isLoading: true });
    expect(render(funds)).toBe("");
  });

  it("keeps dismissed funds discoverable and shows new deposits", () => {
    const getItem = jest.fn().mockReturnValue("first");
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { localStorage: { getItem } },
    });
    try {
      expect(render(funds)).toBe("");
      expect(render(funds, true, true)).toContain("Other wallet addresses");
      expect(getItem).toHaveBeenCalledWith(
        "original-funds:signer:0:one:default:old",
      );
      expect(expanded(funds)).toContain("Review transfer");
      expect(render({ ...funds, noticeVersion: "second" })).toContain(
        "Review transfer",
      );
      getItem.mockImplementation(() => {
        throw new Error("unavailable");
      });
      expect(render(funds)).toContain("Review transfer");
    } finally {
      Reflect.deleteProperty(globalThis, "window");
    }
  });
});
