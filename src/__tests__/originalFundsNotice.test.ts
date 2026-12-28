import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Wallet } from "@/types/wallet";
import OriginalFunds from "@/components/pages/wallet/original-funds";
import { UpgradeStakingWallet } from "@/components/pages/wallet/info/upgrade-staking-wallet";

const mockRead = jest.fn();
jest.mock("@/lib/zustand/user", () => ({ useUserStore: () => "signer" }));
jest.mock("@/lib/zustand/site", () => ({ useSiteStore: () => 0 }));
jest.mock("@/utils/api", () => ({
  api: {
    useUtils: () => ({}),
    wallet: { approveStakingUpgrade: { useMutation: () => ({}) } },
    transaction: {
      originalFunds: { useQuery: () => mockRead() },
      proposeOriginalTransfer: { useMutation: () => ({}) },
    },
  },
}));

const funds = {
  source: "old",
  destination: "default",
  assets: [
    { unit: "lovelace", quantity: "12345678" },
    { unit: "token", quantity: "1" },
  ],
};

function render(data: unknown, eligible = true) {
  mockRead.mockReturnValue({ data });
  return renderToStaticMarkup(
    createElement(OriginalFunds, {
      wallet: {
        id: "one",
        address: "default",
        capabilities: eligible ? { originalAddress: "old" } : {},
      } as Wallet,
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
  beforeEach(() => mockRead.mockClear());

  it("skips lookups on ineligible wallets and hides empty or stale results", () => {
    expect(render(null, false)).toBe("");
    expect(mockRead).not.toHaveBeenCalled();
    expect(render(null)).toBe("");
    expect(render({ ...funds, destination: "different" })).toBe("");
  });

  it("shows a separate precise balance and offers review before any proposal", () => {
    const html = render(funds);
    expect(html).toContain("₳12.345678 and 1 native asset");
    expect(html).toContain("Review transfer");
    expect(html).toContain("Dismiss");
    expect(html).not.toContain("Create proposal");
  });

  it("suppresses transfer actions for a shared wallet or pending inputs", () => {
    const shared = render({ ...funds, blocked: "shared" });
    expect(shared).toContain("View details");
    expect(shared).not.toContain("Review transfer");
    const pending = render({ ...funds, blocked: "pending" });
    expect(pending).toContain("View transactions");
    expect(pending).not.toContain("Review transfer");
  });
});
