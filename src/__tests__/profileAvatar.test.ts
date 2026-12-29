import { expect, it } from "@jest/globals";
import { base32nopad, base58 } from "@scure/base";
import { isAvatarCid } from "@/lib/profile";

const digest = Uint8Array.from([0x12, 32, ...new Uint8Array(32)]);
const v0 = base58.encode(digest);
const v1 = (codec: number) =>
  "b" +
  base32nopad.encode(Uint8Array.from([1, codec, ...digest])).toLowerCase();

it.each([v0, v1(0x70), v1(0x55)])("accepts an upload CID %s", (cid) => {
  expect(isAvatarCid(cid)).toBe(true);
});

it.each([
  "",
  `https://example.org/ipfs/${v0}`,
  `ipfs://${v0}`,
  `${v0}/avatar.jpg`,
  `${v0}?download=true`,
  v1(0x71), // DAG-CBOR
  v1(0x55).slice(0, -1),
  v1(0x55).toUpperCase(),
])("rejects an unsupported avatar reference %s", (value) => {
  expect(isAvatarCid(value)).toBe(false);
});
