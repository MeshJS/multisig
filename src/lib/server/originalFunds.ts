import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import type { Prisma, Wallet as DbWallet } from "@prisma/client";
import type { UTxO } from "@meshsdk/core";
import { csl } from "@meshsdk/core-csl";
import { resolveTxHash } from "@meshsdk/core-cst";
import { assertWalletAccess, getSessionAddresses } from "@/server/api/auth";
import type { AuthCtx } from "@/server/api/trpc";
import {
  buildWallet,
  getWalletType,
  historicalPaymentRoutes,
} from "@/utils/common";
import { walletAmounts } from "@/utils/get-provider";
import { getTxBuilder } from "@/utils/get-tx-builder";
import { scriptHashFromCbor } from "@/utils/nativeScriptUtils";
import { paymentCredential } from "@/lib/tx-risk/classify";
import { assetsFromValue, refs } from "@/lib/tx-risk/transaction";
import { utxoRefKey } from "@/lib/tx-draft/utxo-ref";
import type { DbWalletWithLegacy } from "@/types/wallet";
import { getKoiosReader } from "./koios/reader";
import { createPendingMultisigTransaction } from "./createPendingMultisigTransaction";
import { auditPendingTxForProxyWallet } from "./proxyAuthTokenAudit";
import { audit } from "@/lib/observability/audit";

type Request = { walletId: string; network: 0 | 1; source?: string };
type Database = Pick<Prisma.TransactionClient, "transaction" | "wallet">;

function conflict(message: string): never {
  throw new TRPCError({ code: "CONFLICT", message });
}

/** The requested source can only select a route derived from the database. */
export function originalRoute(
  row: DbWallet,
  network: number,
  requested?: string,
) {
  const wallet = row as DbWalletWithLegacy;
  if (getWalletType(wallet) !== "sdk") return null;
  const built = buildWallet(wallet, network);
  const routes = historicalPaymentRoutes(
    wallet,
    network,
    built.address,
    built.capabilities?.stakingUpgradeAddress,
  );
  const script = requested
    ? routes.find((r) => r.address === requested)
    : routes[0];
  if (!script) return null;
  const source = script.address;
  const from = paymentCredential(source);
  const to = paymentCredential(built.address);
  const stored = scriptHashFromCbor(wallet.scriptCbor);
  if (
    !script.scriptCbor ||
    from.kind !== "script" ||
    to.kind !== "script" ||
    from.networkId !== network ||
    to.networkId !== network ||
    from.paymentHash !== scriptHashFromCbor(script.scriptCbor) ||
    (stored !== to.paymentHash &&
      !routes.some((r) => stored === scriptHashFromCbor(r.scriptCbor))) ||
    !("scripts" in built.nativeScript) ||
    built.nativeScript.scripts.length !== wallet.signersAddresses.length ||
    wallet.signersAddresses.some(
      (a) => paymentCredential(a).networkId !== network,
    )
  ) {
    conflict("The wallet's payment script or network could not be verified.");
  }
  return { source, destination: built.address, scriptCbor: script.scriptCbor };
}

type Route = NonNullable<ReturnType<typeof originalRoute>>;

async function checkAvailability(
  db: Database,
  wallet: DbWallet,
  route: Route,
  inputs: UTxO[],
  excludeId?: string,
) {
  // A separately registered legacy wallet may own exactly this address.
  // Return no details about wallets outside the caller's session.
  const registrations = await db.wallet.findMany({
    where: {
      id: { not: wallet.id },
      OR: [
        {
          scriptCbor: {
            in: [route.scriptCbor, wallet.scriptCbor],
            mode: "insensitive",
          },
        },
        {
          signersAddresses: { hasEvery: wallet.signersAddresses },
          type: wallet.type,
          numRequiredSigners: wallet.numRequiredSigners,
        },
        {
          rawImportBodies: {
            path: ["multisig", "address"],
            equals: route.source,
          },
        },
      ],
    },
    select: { signersAddresses: true, scriptCbor: true, rawImportBodies: true },
  });
  const network = paymentCredential(route.source).networkId;
  const hashes = [
    scriptHashFromCbor(route.scriptCbor),
    scriptHashFromCbor(wallet.scriptCbor),
  ];
  const shared = registrations.some((other) => {
    const imported = (
      other.rawImportBodies as DbWalletWithLegacy["rawImportBodies"]
    )?.multisig;
    if (imported?.address) return imported.address === route.source;
    const first = other.signersAddresses.find((a) => a.startsWith("addr"));
    if (first && (first.startsWith("addr_test1") ? 0 : 1) !== network)
      return false;
    return (
      hashes.includes(scriptHashFromCbor(other.scriptCbor)) ||
      (wallet.signersAddresses.length === other.signersAddresses.length &&
        wallet.signersAddresses.every((a) =>
          other.signersAddresses.includes(a),
        ))
    );
  });
  if (shared) return { blocked: "shared" } as const;

  // Include just-submitted transfers while the indexer still returns their inputs.
  const pending = await db.transaction.findMany({
    where: {
      walletId: wallet.id,
      OR: [
        { state: 0 },
        { state: 1, updatedAt: { gte: new Date(Date.now() - 5 * 60_000) } },
      ],
      ...(excludeId ? { id: { not: excludeId } } : {}),
    },
    select: { id: true, state: true, txCbor: true },
    orderBy: { state: "asc" },
  });
  const live = new Set(inputs.map((u) => utxoRefKey(u.input)));
  for (const tx of pending) {
    const body = csl.Transaction.from_hex(tx.txCbor).body();
    if (refs(body.inputs()).some((input) => live.has(utxoRefKey(input))))
      return {
        blocked: "pending",
        pendingId: tx.state === 0 ? tx.id : null,
      } as const;
  }
  return null;
}

/** All inputs are explicit. Mesh balances the entire remainder, including
 * native assets, to the sole change address using live protocol parameters. */
async function buildOriginalTransfer(
  builder: Awaited<ReturnType<typeof getTxBuilder>>,
  route: Route,
  inputs: UTxO[],
) {
  if (!inputs.length || inputs.some((u) => u.output.address !== route.source))
    conflict("The original address inputs changed.");
  for (const { input, output } of inputs) {
    builder
      .txIn(input.txHash, input.outputIndex, output.amount, output.address)
      .txInScript(route.scriptCbor);
  }
  builder.changeAddress(route.destination);
  const txCbor = await builder.complete();
  const tx = csl.Transaction.from_hex(txCbor);
  const body = tx.body();
  const selected = refs(body.inputs()).map(utxoRefKey);
  const expected = new Set(inputs.map((u) => utxoRefKey(u.input)));
  if (
    selected.length !== inputs.length ||
    selected.some((key) => !expected.delete(key)) ||
    expected.size ||
    !body.outputs().len() ||
    tx.witness_set().vkeys()?.len() ||
    tx.witness_set().native_scripts()?.get(0).hash().to_hex() !==
      scriptHashFromCbor(route.scriptCbor)
  )
    conflict("The completed transfer could not be verified.");

  // Confirm conservation against the actual serialized outputs, including
  // exact quantities for large token supplies and NFTs.
  const remaining = new Map(
    walletAmounts(inputs).map((a) => [a.unit, BigInt(a.quantity)]),
  );
  const fee = body.fee().to_str();
  const protocol = await builder.chainReader.fetchProtocolParameters();
  const signedSize =
    Math.max(txCbor.length, builder.serializeMockTx().length) / 2;
  if (
    signedSize > protocol.maxTxSize ||
    BigInt(fee) < builder.calculateFeeForSerializedTx(signedSize)
  )
    conflict(
      "The transfer exceeds the size limit or cannot cover the required fee.",
    );
  const cost = csl.DataCost.new_coins_per_byte(
    csl.BigNum.from_str(String(protocol.coinsPerUtxoSize)),
  );
  remaining.set("lovelace", (remaining.get("lovelace") ?? 0n) - BigInt(fee));
  for (let i = 0; i < body.outputs().len(); i++) {
    const out = body.outputs().get(i);
    if (out.address().to_bech32() !== route.destination)
      conflict("Unexpected transfer destination.");
    if (out.amount().coin().compare(csl.min_ada_for_output(out, cost)) < 0)
      conflict(
        "The original address needs more ADA to cover the fee and minimum ADA.",
      );
    for (const { unit, quantity } of assetsFromValue(out.amount()))
      remaining.set(unit, (remaining.get(unit) ?? 0n) - BigInt(quantity));
  }
  if ([...remaining.values()].some((n) => n !== 0n))
    conflict("The transfer does not account for every asset.");
  return {
    txCbor,
    fee,
    hash: resolveTxHash(txCbor),
    body: builder.meshTxBuilderBody,
  };
}

async function load(ctx: AuthCtx, input: Request) {
  const wallet = await assertWalletAccess(ctx, input.walletId);
  const signer = getSessionAddresses(ctx).find((a) =>
    wallet.signersAddresses.includes(a),
  );
  if (!signer) throw new TRPCError({ code: "FORBIDDEN" });
  const route = originalRoute(wallet, input.network, input.source);
  if (!route) return null;
  const inputs = await getKoiosReader(input.network).fetchAddressUTxOs(
    route.source,
  );
  if (!inputs.length) return null;
  const conflict = await checkAvailability(ctx.db, wallet, route, inputs);
  return {
    wallet,
    signer,
    route,
    inputs,
    blocked: conflict?.blocked ?? null,
    pendingId: conflict?.blocked === "pending" ? conflict.pendingId : null,
  };
}

async function prepare(network: number, route: Route, inputs: UTxO[]) {
  const builder = await getTxBuilder(network, false, true);
  try {
    return await buildOriginalTransfer(builder, route, inputs);
  } catch (error) {
    if (error instanceof TRPCError) throw error;
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "Could not build a single transfer. Check that the original balance covers fees and minimum ADA and that the assets fit in one transaction.",
      cause: error,
    });
  }
}

export async function originalFunds(
  ctx: AuthCtx,
  input: Request & { review: boolean },
) {
  const result = await load(ctx, input);
  if (!result) return null;
  const { inputs, route, blocked, pendingId } = result;
  const transfer =
    input.review && !blocked
      ? await prepare(input.network, route, inputs)
      : null;
  return {
    source: route.source,
    destination: route.destination,
    assets: walletAmounts(inputs),
    blocked,
    pendingId,
    // A fresh deposit should resurface even if it replaces the same balance.
    // Persist only this identifier in the browser, never the asset list.
    noticeVersion: createHash("sha256")
      .update(JSON.stringify(inputs.map((u) => utxoRefKey(u.input)).sort()))
      .digest("hex"),
    review: transfer ? { hash: transfer.hash, fee: transfer.fee } : null,
  };
}

export async function proposeOriginalTransfer(
  ctx: AuthCtx,
  input: Request & { hash: string },
) {
  const result = await load(ctx, input);
  if (!result || result.blocked)
    conflict("Funds are unavailable or already reserved. Refresh the wallet.");
  const { wallet, signer, route, inputs } = result;
  const transfer = await prepare(input.network, route, inputs);
  if (transfer.hash !== input.hash)
    conflict("The transfer changed. Review the updated amounts first.");
  const error = await auditPendingTxForProxyWallet(ctx.db, {
    wallet,
    signerAddress: signer,
    txCbor: transfer.txCbor,
    context: "originalFunds",
  });
  if (error)
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: error });

  // Always create an unsigned proposal, even for a 1-of-N wallet.
  const row = await createPendingMultisigTransaction(ctx.db, {
    walletId: wallet.id,
    wallet,
    proposerAddress: signer,
    network: input.network,
    description:
      "Move funds from an alternate address to the default receiving address",
    txCbor: transfer.txCbor,
    txJson: transfer.body,
    initialSignedAddresses: [],
    notificationCreatorAddress: null,
    afterCreate: async (db, created) => {
      // Serialize competing proposals before the final pending-input check.
      // A conflict rolls back the insert before any notifications are sent.
      await db.$queryRaw`SELECT id FROM "Wallet" WHERE id = ${wallet.id} FOR NO KEY UPDATE`;
      const current = await db.wallet.findUnique({ where: { id: wallet.id } });
      const checked =
        current && originalRoute(current, input.network, route.source);
      if (
        !current ||
        !current.signersAddresses.includes(signer) ||
        checked?.destination !== route.destination ||
        checked.source !== route.source ||
        (await checkAvailability(db, current, route, inputs, created.id))
      )
        conflict(
          "The wallet changed or another proposal already uses these funds.",
        );
    },
  });
  if (typeof row === "string") throw new Error("Expected an unsigned proposal");
  void audit(ctx.db, {
    actorAddress: signer,
    actorType: "user",
    action: "transaction.create",
    resourceType: "transaction",
    resourceId: row.id,
    ip: ctx.ip,
    outcome: "success",
    metadata: {
      walletId: wallet.id,
      initialSigners: 0,
      originalAddress: route.source,
    },
  });
  return { transactionId: row.id };
}
