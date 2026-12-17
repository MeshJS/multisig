import { QueryClient } from "@tanstack/react-query";
import { expect, it } from "@jest/globals";

import { clearAccountContacts } from "@/hooks/useContactCache";

it("clears the outgoing account's profiles, contacts and pending results only", async () => {
  const client = new QueryClient();
  const key = (router: string, procedure: string, activeAddress = "alice") => [
    [router, procedure],
    { type: "query", input: { activeAddress, walletId: "wallet" } },
  ];
  const personal = key("personalContact", "list");
  const shared = key("contact", "getAll");
  const profile = key("profile", "getMine");
  const pending = key("profile", "forWallet");
  const incoming = key("personalContact", "list", "bob");
  const unrelated = key("wallet", "getWallet");
  for (const queryKey of [personal, shared, profile, incoming, unrelated]) {
    client.setQueryData(queryKey, "data");
  }
  const request = client.prefetchQuery({
    queryKey: pending,
    queryFn: async () => "late data",
  });
  const mutations = client.getMutationCache();
  const edit = mutations.build(client, {
    mutationKey: [["profile", "saveMine"]],
    mutationFn: async (input: { activeAddress: string }) => input,
  });
  await edit.execute({ activeAddress: "alice" });

  clearAccountContacts(client, "alice");
  await request;
  for (const queryKey of [personal, shared, profile, pending]) {
    expect(client.getQueryState(queryKey)).toBeUndefined();
  }
  expect(mutations.getAll()).toHaveLength(0);
  expect(client.getQueryData(incoming)).toBe("data");
  expect(client.getQueryData(unrelated)).toBe("data");
  client.clear();
});
