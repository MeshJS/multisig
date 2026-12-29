import { deserializeAddress, resolvePaymentKeyHash, serializeNativeScript } from "@meshsdk/core";

/** The ring uses only script addresses on one network. Ignore stake credentials. */
export function sharePaymentScript(first: string, second: string) {
  const left = deserializeAddress(first).scriptHash;
  const right = deserializeAddress(second).scriptHash;
  if (!left || !right) throw new Error("Expected multisig script addresses in the CI ring");
  return left === right;
}

/** Historical and nested scripts preserve signer slots exactly. */
export function signerOrderScript(signers: string[], required: number) {
  return {
    type: "atLeast" as const,
    required,
    scripts: signers.map((address) => ({
      type: "sig" as const,
      keyHash: resolvePaymentKeyHash(address),
    })),
  };
}

/** Reproduce the funded pre-migration payment script in CI signer order. */
export function legacyPaymentScript(
  signers: string[],
  required: number,
  network: 0 | 1,
) {
  const { address, scriptCbor } = serializeNativeScript(
    signerOrderScript(signers, required),
    undefined,
    network,
    true,
  );
  if (!scriptCbor) throw new Error("Missing legacy CI payment script");
  return { address, scriptCbor };
}
