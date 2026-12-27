import { getKoiosReader } from "../../src/lib/server/koios/reader";

// The CI wallet bridge supplies the connected signer's CIP-30 unspent outputs.
export async function getSignerUtxos(address: string): Promise<string[]> {
  if (!address) return [];
  const { toTxUnspentOutput } = await import("@meshsdk/core-cst");
  const utxos = await getKoiosReader(0).fetchAddressUTxOs(address);
  return utxos.map((utxo) => toTxUnspentOutput(utxo).toCbor());
}
