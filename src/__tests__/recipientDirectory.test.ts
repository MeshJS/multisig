import { bech32 } from "@scure/base";
import { recipientDirectory, paymentProblem } from "@/lib/recipientDirectory";
import {
  stageRecipient,
  cancelRecipient,
  consumeRecipient,
  draftAction,
} from "@/lib/contactDraft";
import { useTxBuilderStore } from "@/lib/zustand/tx-builder";
const encode = (header: string, byte: string, prefix = "addr_test") =>
  bech32.encode(
    prefix,
    bech32.toWords(Buffer.from(header + byte.repeat(28), "hex")),
    false,
  );
const account = encode("60", "11");
const recipient = encode("60", "22");
const script = encode("70", "33");
const other = encode("60", "44");
const wallet = {
  rawImportBodies: null,
  address: script,
  signersAddresses: [recipient, account],
  signersDescriptions: ["", "Treasurer"],
  verified: [recipient, account],
};
const names = {
  [recipient]: { displayName: "Alex", bio: "bio", avatarCid: null },
};
const personal = [
  { name: "Private", address: recipient, description: "Never share" },
  { name: "Private", address: other, description: "Other" },
];
const shared = [
  { name: "Supplier", address: recipient },
  { name: "Other", address: account },
];

it("resolves exact addresses by source and keeps signer status independent", () => {
  const directory = recipientDirectory(
    wallet,
    shared,
    personal,
    names,
    account,
    0,
  );
  expect(directory.labelAddress(script)).toEqual({
    label: "Self (Multisig)",
    type: "self",
  });
  expect(directory.labelAddress(account)).toEqual({
    label: "Treasurer",
    type: "signer",
  });
  expect(directory.labelAddress(recipient)).toEqual({
    label: "Supplier · Wallet Contacts · Signer 1",
    type: "signer",
  });
  expect(directory.labelAddress(recipient.slice(0, -1))).toEqual({
    label: "",
    type: "unknown",
  });
  expect(
    directory.getGroups()[2]!.entries.map((entry) => entry.address),
  ).toEqual([recipient, other]);
  expect(JSON.stringify(directory.getGroups())).not.toContain("Never share");
  expect(
    recipientDirectory(wallet, [], personal, names, account, 0).labelAddress(
      recipient,
    ).label,
  ).toBe("Private · My Contacts · Signer 1");
  expect(
    recipientDirectory(wallet, [], [], names, account, 0).labelAddress(
      recipient,
    ).label,
  ).toBe("Alex · Profile · Signer 1");
  expect(
    recipientDirectory(
      { ...wallet, verified: [] },
      [],
      [],
      names,
      account,
      0,
    ).labelAddress(recipient).label,
  ).toBe("Signer 1");
});

it("keeps script indicators and rejects legacy and incompatible addresses", () => {
  const directory = recipientDirectory(
    wallet,
    [],
    [{ address: encode("70", "55"), name: "Contract" }],
    undefined,
    account,
    0,
  );
  expect(directory.labelAddress(encode("70", "55"))).toEqual({
    label: "Contract · My Contacts · Script address",
    type: "script",
  });
  expect(paymentProblem(script, account, 0)).toBeUndefined();
  for (const address of [
    "",
    "legacy",
    "aa".repeat(28),
    encode("e0", "11", "stake_test"),
    encode("61", "22", "addr"),
    encode("61", "22"),
  ]) {
    expect(paymentProblem(address, account, 0)).toBeTruthy();
  }
  expect(paymentProblem(recipient, account, 1)).toBeTruthy();
});

describe("Contacts to canvas", () => {
  const get = useTxBuilderStore.getState;
  const funding = { account, network: 0, walletId: "wallet-1" };
  const stage = () => stageRecipient(funding, recipient, get(), jest.fn());
  beforeEach(() => get().resetDraft("wallet-1"));
  afterEach(() => cancelRecipient());
  it("appends exactly once and retains the original address when the book changes", () => {
    get().addOutput({ address: other });
    expect(draftAction(get(), "wallet-1")).toBe("append");
    const contact = { ...personal[0]! };
    stageRecipient(funding, contact.address, get(), jest.fn());
    expect(consumeRecipient(funding)).toBe(true);
    contact.address = other;
    contact.name = "Changed";
    expect(consumeRecipient(funding)).toBeUndefined();
    expect(get().draft.outputs).toMatchObject([
      { address: other },
      { address: recipient, assets: [] },
    ]);
    expect(Object.keys(get().draft.outputs[1]!).sort()).toEqual([
      "address",
      "assets",
      "id",
    ]);
  });
  it("cancels without touching unsaved work in a different wallet", () => {
    get().resetDraft("wallet-2");
    get().setMetadata("keep");
    const snapshot = get().draft;
    expect(draftAction(get(), "wallet-1")).toBe("replace");
    cancelRecipient(stage());
    expect(consumeRecipient(funding)).toBeUndefined();
    expect(get().draft).toBe(snapshot);
    stage();
    expect(consumeRecipient(funding)).toBe(true);
    expect(get().walletId).toBe("wallet-1");
    expect(get().draft.metadata).toBe("");
  });
  it.each([{ account: other }, { network: 1 }, { walletId: "wallet-2" }])(
    "drops mismatched context %o",
    (changes) => {
      const snapshot = get().draft;
      stage();
      expect(consumeRecipient({ ...funding, ...changes })).toBe(false);
      expect(consumeRecipient(funding)).toBeUndefined();
      expect(get().draft).toBe(snapshot);
    },
  );
  it("keeps changes made after confirmation", () => {
    stage();
    get().setDescription("new work");
    expect(consumeRecipient(funding)).toBe(false);
    expect(get().draft.description).toBe("new work");
    expect(get().draft.outputs).toHaveLength(0);
  });
  it("requires replacement of a draft funded by an external source", () => {
    get().setSource({ kind: "connected" });
    expect(draftAction(get(), "wallet-1")).toBe("replace");
    stage();
    consumeRecipient(funding);
    expect(get().draft.source.kind).toBe("multisig");
  });
});
