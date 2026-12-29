import { z } from "zod";
import {
  KoiosError,
  transactionHash,
  type Network,
} from "../../koios/contracts";
import { koiosBase, koiosRows, txInfoRows } from "./transport";
import { providerScriptJsonToNativeScript } from "@/utils/nativeScriptJson";

export async function registrations(network: Network) {
  const base = koiosBase(network)!;
  const ids = await koiosRows<{ tx_hash: string }>(base, {
    endpoint: "tx_by_metalabel",
    query: { _label: "1854", order: "block_height.asc,tx_hash.asc" },
  });
  const record = z.object({
    tx_hash: transactionHash,
    block_height: z.number().int(),
    tx_block_index: z.number().int(),
    metadata: z.object({ "1854": z.unknown() }),
  });
  const items: z.infer<typeof record>[] = [];
  const hashes = new Set(ids.map((r) => transactionHash.parse(r.tx_hash)));
  if (hashes.size !== ids.length)
    throw new KoiosError(502, "Duplicate registration");
  for (let i = 0; i < ids.length; i += 50) {
    const batch = ids.slice(i, i + 50).map((r) => r.tx_hash);
    const { rows, missing } = await txInfoRows(base, batch, {
      _metadata: true,
      _inputs: false,
    });
    if (missing.length) throw new KoiosError(502, "Incomplete registrations");
    items.push(...record.array().parse(rows));
  }
  return items
    .sort(
      (a, b) =>
        a.block_height - b.block_height || a.tx_block_index - b.tx_block_index,
    )
    .map((r) => ({ tx_hash: r.tx_hash, json_metadata: r.metadata["1854"] }));
}

export async function scriptJson(network: Network, hash: string) {
  const rows = await koiosRows<{
    script_hash: string;
    type: string;
    value: unknown;
    bytes?: string;
  }>(koiosBase(network)!, {
    endpoint: "script_info",
    query: {},
    body: { _script_hashes: [hash] },
  });
  const row = rows[0];
  if (!row) throw new KoiosError(404);
  if (rows.length !== 1 || row.script_hash !== hash)
    throw new KoiosError(502, "Unexpected script");
  if (/^plutus/i.test(row.type)) return { json: null };
  const { serializeNativeScript } = await import("@meshsdk/core");
  const {
    decodedToNativeScript,
    decodeNativeScriptFromCbor,
    scriptHashFromCbor,
  } = await import("@/utils/nativeScriptUtils");
  const script =
    row.value != null
      ? providerScriptJsonToNativeScript(row.value)
      : decodedToNativeScript(decodeNativeScriptFromCbor(row.bytes ?? ""));
  const encoded = serializeNativeScript(script, undefined, network);
  if (scriptHashFromCbor(encoded.scriptCbor) !== hash)
    throw new KoiosError(502, "Native script hash mismatch");
  return { json: row.value ?? script };
}
