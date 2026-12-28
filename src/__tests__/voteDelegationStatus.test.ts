import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import VoteDelegationStatus from "@/components/pages/wallet/governance/vote-delegation-status";
import StakingInfoCard from "@/components/pages/wallet/staking/stakingInfoCard";

const dRepId = "drep1ygqgayvx8yzsaj9hprja3l6jy3v4px9z3u8uvecuvm3f92ce7mckx";
const directory = "/wallets/treasury/governance/drep";

function render(id: string | null | undefined, unavailable = false) {
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement(VoteDelegationStatus, {
        walletId: "treasury",
        network: 0,
        dRepId: id,
        unavailable,
      }),
    ),
  );
}

test.each([
  ["drep_always_abstain", "Auto-Abstain"],
  ["drep_always_no_confidence", "No-Confidence"],
  [null, "No vote delegation"],
  [undefined, "Checking vote delegation"],
])("shows %s without linking to a fake DRep profile", (id, label) => {
  const html = render(id);
  expect(html).toContain(label);
  expect(html).toContain(`href="${directory}"`);
  expect(html).not.toContain(`href="${directory}/`);
});

test("keeps a link to the wallet's delegated DRep without metadata", () => {
  const html = render(dRepId);
  expect(html).toContain("Delegated to a DRep");
  expect(html).toContain(`href="${directory}/${dRepId}"`);
  expect(html).toContain(`>${dRepId}<`);
});

test.each([null, dRepId])("offers both built-in vote choices for %s", (id) => {
  const html = render(id);
  expect(html).toContain(">Auto-Abstain</button>");
  expect(html).toContain(">No-Confidence</button>");
});

test.each([
  ["drep_always_abstain", "Auto-Abstain", "No-Confidence"],
  ["drep_always_no_confidence", "No-Confidence", "Auto-Abstain"],
  ["Always Abstain", "Auto-Abstain", "No-Confidence"],
  ["Always No Confidence", "No-Confidence", "Auto-Abstain"],
])("only offers alternatives to %s", (id, current, alternative) => {
  const html = render(id);
  expect(html).not.toContain(`>${current}</button>`);
  expect(html).toContain(`>${alternative}</button>`);
});

test("a failed lookup does not claim the wallet has no vote delegation", () => {
  const html = render(undefined, true);
  expect(html).toContain("Delegation status unavailable");
  expect(html).not.toContain("No vote delegation");
  expect(html).not.toContain("<button");
  expect(render(undefined)).not.toContain("<button");
});

test("staking shows the delegated DRep name and ID alongside the pool", () => {
  const client = new QueryClient();
  client.setQueryData(["delegatedDRepName", 0, dRepId], "Test delegate");
  const html = renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(StakingInfoCard, {
        walletId: "treasury",
        network: 0,
        stakingInfo: {
          active: true,
          poolId: "pool1test",
          balance: "1000000",
          rewards: "0",
          withdrawals: "0",
          dRepId,
        },
      }),
    ),
  );
  expect(html).toContain("pool1test");
  expect(html).toContain("Delegated to Test delegate");
  expect(html).toContain(`href="${directory}/${dRepId}"`);
});
