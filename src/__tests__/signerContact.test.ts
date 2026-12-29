import { expect, it } from "@jest/globals";
import { bech32 } from "@scure/base";
import { canSaveSigner } from "@/lib/signerContact";

function encode(header: string, bytes: number, prefix = "addr_test") {
  return bech32.encode(
    prefix,
    bech32.toWords(Buffer.from(header + "33".repeat(bytes), "hex")),
    false,
  );
}
const account = encode("00", 56);
const enterprise = encode("60", 28);
const locked = { lockedSigners: true };
const cbor = {
  provenance: {
    origin: "cbor" as const,
    verifiedSigner: account,
    importedAt: "",
  },
};

it.each([
  "",
  "unresolved",
  "33".repeat(28),
  encode("e0", 28, "stake_test"),
  encode("01", 56, "addr"),
  encode("01", 56),
  encode("70", 28),
  account.slice(0, -1),
])("omits the signer shortcut for an unusable address %s", (address) => {
  expect(canSaveSigner(address, account, true)).toBe(false);
});

it("keeps exact payment addresses and rejects ambiguous enterprise slots from imports", () => {
  expect(canSaveSigner(account, account, false, locked)).toBe(true);
  expect(canSaveSigner(enterprise, account, false)).toBe(true);
  for (const imported of [locked, cbor]) {
    expect(canSaveSigner(enterprise, account, false, imported)).toBe(false);
    expect(canSaveSigner(enterprise, account, true, imported)).toBe(true);
    expect(canSaveSigner(enterprise, enterprise, false, imported)).toBe(true);
  }
  expect(
    canSaveSigner(enterprise, account, false, {
      provenance: { ...cbor.provenance, verifiedSigner: enterprise },
    }),
  ).toBe(true);
});
