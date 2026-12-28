import type { NextApiRequest, NextApiResponse } from "next";
import { db } from "@/server/db";
import { cors, addCorsCacheBustingHeaders } from "@/lib/cors";
import { applyRateLimit, enforceBodySize } from "@/lib/security/requestGuards";
import { getClientIP } from "@/lib/security/rateLimit";
import { audit } from "@/lib/observability/audit";
import { transferMetadata } from "@/utils/walletAddressMode";
import { scriptHashFromCbor } from "@/utils/nativeScriptUtils";
import { Address } from "@meshsdk/core-cst";
import {
  isCardanoBech32Address,
  normalizeAddressToBech32,
  normalizeStakeAddress,
} from "@/utils/addressCompatibility";
import {
  WALLET_TRANSFER_FORMAT,
  WALLET_TRANSFER_VERSION,
  type WalletTransferBallot,
  type WalletTransferContact,
  type WalletTransferDefinition,
  type WalletTransferPayloadV1,
  type WalletTransferType,
} from "@/types/walletTransfer";

const ALLOWED_TYPES: WalletTransferType[] = ["atLeast", "all", "any"];
const MAX_SIGNERS = 200;
const MAX_CONTACTS = 500;
const MAX_BALLOTS = 200;

function stripHtml(input: string): string {
  let out = "";
  let inTag = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (ch === "<") {
      inTag = true;
      continue;
    }
    if (ch === ">") {
      inTag = false;
      continue;
    }
    if (!inTag) out += ch;
  }
  return out;
}

function sanitizeText(value: unknown, maxLen: number): string {
  if (typeof value !== "string") return "";
  return stripHtml(value).slice(0, maxLen).trim();
}

function asStringArray(value: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, maxItems)
    .map((v) => (typeof v === "string" ? sanitizeText(v, maxLen) : ""));
}

const KEY_HASH_RE = /^[0-9a-f]{56}$/i;

function isSignerSlot(value: string): boolean {
  return KEY_HASH_RE.test(value) || isCardanoBech32Address(normalizeAddressToBech32(value));
}

function validateDefinition(input: unknown): { ok: true; value: WalletTransferDefinition } | { ok: false; error: string } {
  if (typeof input !== "object" || input === null) {
    return { ok: false, error: "wallet field must be an object" };
  }
  const w = input as Record<string, unknown>;
  const name = sanitizeText(w.name, 256);
  if (!name) return { ok: false, error: "wallet.name is required" };
  const type = w.type as WalletTransferType;
  if (!ALLOWED_TYPES.includes(type)) {
    return { ok: false, error: "wallet.type must be 'atLeast', 'all', or 'any'" };
  }
  const scriptCbor = typeof w.scriptCbor === "string" ? w.scriptCbor.trim() : "";
  if (!scriptCbor) {
    return { ok: false, error: "wallet.scriptCbor is required" };
  }
  let multisig: WalletTransferDefinition["multisig"];
  if (w.multisig !== undefined) {
    const m = w.multisig as Record<string, unknown> | null;
    if (!m || typeof m.address !== "string" || !isCardanoBech32Address(m.address) ||
        typeof m.payment_script !== "string" ||
        (m.stake_script !== undefined && typeof m.stake_script !== "string"))
      return { ok: false, error: "Invalid Summon credentials" };
    const bytes = Address.fromBech32(m.address).toBytes();
    const payment = scriptHashFromCbor(m.payment_script);
    const stake = typeof m.stake_script === "string" ? scriptHashFromCbor(m.stake_script) : undefined;
    // Some older exports had their payment and stake script fields reversed.
    if (!/^[1357]/.test(bytes) || !payment || (m.stake_script && !stake) ||
        ![payment, stake].includes(bytes.slice(2,58)) ||
        ![payment, stake].includes(scriptHashFromCbor(scriptCbor) ?? "") ||
        (bytes.startsWith("3") && stake && ![payment,stake].includes(bytes.slice(58))))
      return { ok: false, error: "Summon address does not match the exported scripts" };
    multisig = {address:m.address, payment_script:m.payment_script,
      ...(m.stake_script ? {stake_script:m.stake_script} : {})};
  }
  const signersAddresses = asStringArray(w.signersAddresses, MAX_SIGNERS, 512);
  if (signersAddresses.length === 0) {
    return { ok: false, error: "wallet.signersAddresses must be a non-empty array" };
  }
  // asStringArray turns a non-string entry into "", so a list like [null, 5]
  // used to pass the emptiness check above and land as blank signers. A real
  // wallet's signer slot holds one of three things, and an export copies them
  // verbatim: a bech32 address (payment or stake), a hex CIP-30 address from a
  // mobile wallet, or a raw 56-hex key hash — the placeholder Summon imports
  // leave for signers nobody has claimed yet, which the invite page shows as
  // an open slot. Anything else is not a signer.
  const badSigner = signersAddresses.findIndex((a) => !isSignerSlot(a));
  if (badSigner !== -1) {
    return {
      ok: false,
      error: `wallet.signersAddresses[${badSigner}] is not a Cardano address or key hash`,
    };
  }
  const signersStakeKeys = asStringArray(w.signersStakeKeys, MAX_SIGNERS, 512);
  const signersDRepKeys = asStringArray(w.signersDRepKeys, MAX_SIGNERS, 512);
  const signersDescriptions = asStringArray(w.signersDescriptions, MAX_SIGNERS, 256);
  const description = sanitizeText(w.description, 2000);

  let numRequiredSigners: number | null = null;
  if (type === "atLeast") {
    const n = w.numRequiredSigners;
    if (typeof n !== "number" || !Number.isFinite(n) || n < 1) {
      return { ok: false, error: "wallet.numRequiredSigners must be a positive number when type is 'atLeast'" };
    }
    numRequiredSigners = Math.min(Math.floor(n), signersAddresses.length);
  }

  const stakeCredentialHash =
    typeof w.stakeCredentialHash === "string" && w.stakeCredentialHash.length > 0
      ? w.stakeCredentialHash
      : null;
  const profileImageIpfsUrl =
    typeof w.profileImageIpfsUrl === "string" && w.profileImageIpfsUrl.length > 0
      ? w.profileImageIpfsUrl.slice(0, 1024)
      : null;

  return {
    ok: true,
    value: {
      name,
      description,
      type,
      signersAddresses,
      signersStakeKeys: signersStakeKeys.length ? signersStakeKeys : signersAddresses.map(() => ""),
      paymentOnly: w.paymentOnly === true || signersStakeKeys.some((key) => normalizeStakeAddress(key) !== key),
      ...(w.paymentScriptMode === "stored" || w.paymentScriptMode === "sorted" ? { paymentScriptMode: w.paymentScriptMode } : {}),
      ...(w.upgradedFromPayment === true ? { upgradedFromPayment: true } : {}),
      ...(multisig ? { multisig } : {}),
      signersDRepKeys: signersDRepKeys.length ? signersDRepKeys : signersAddresses.map(() => ""),
      signersDescriptions: signersDescriptions.length ? signersDescriptions : signersAddresses.map(() => ""),
      numRequiredSigners,
      scriptCbor,
      stakeCredentialHash,
      profileImageIpfsUrl,
    },
  };
}

function validateContacts(input: unknown): WalletTransferContact[] {
  if (!Array.isArray(input)) return [];
  const result: WalletTransferContact[] = [];
  for (const c of input.slice(0, MAX_CONTACTS)) {
    if (typeof c !== "object" || c === null) continue;
    const obj = c as Record<string, unknown>;
    const name = sanitizeText(obj.name, 128);
    const address = sanitizeText(obj.address, 512);
    if (!name || !address) continue;
    result.push({
      name,
      address,
      description: sanitizeText(obj.description, 1000) || null,
    });
  }
  return result;
}

function validateBallots(input: unknown): WalletTransferBallot[] {
  if (!Array.isArray(input)) return [];
  const result: WalletTransferBallot[] = [];
  for (const b of input.slice(0, MAX_BALLOTS)) {
    if (typeof b !== "object" || b === null) continue;
    const obj = b as Record<string, unknown>;
    const items = asStringArray(obj.items, 256, 256);
    if (items.length === 0) continue;
    result.push({
      description: sanitizeText(obj.description, 1000) || null,
      items,
      itemDescriptions: asStringArray(obj.itemDescriptions, 256, 1000),
      choices: asStringArray(obj.choices, 256, 32),
      anchorUrls: asStringArray(obj.anchorUrls, 256, 1024),
      anchorHashes: asStringArray(obj.anchorHashes, 256, 256),
      rationaleComments: asStringArray(obj.rationaleComments, 256, 4000),
      type:
        typeof obj.type === "number" && Number.isFinite(obj.type)
          ? Math.floor(obj.type)
          : 0,
    });
  }
  return result;
}

function buildInviteUrl(req: NextApiRequest, newWalletId: string): string {
  const proto = (req.headers["x-forwarded-proto"] as string | undefined) ?? "https";
  const host = req.headers.host ?? "multisig.meshjs.dev";
  return `${proto}://${host}/wallets/invite/${newWalletId}`;
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  addCorsCacheBustingHeaders(res);

  if (!applyRateLimit(req, res, { keySuffix: "v1/wallet/transfer/import", maxRequests: 5 })) {
    return;
  }

  await cors(req, res);
  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method Not Allowed" });
  }

  if (!enforceBodySize(req, res, 200 * 1024)) {
    return;
  }

  if (typeof req.body !== "object" || req.body === null) {
    return res.status(400).json({ error: "Invalid request body" });
  }

  const body = req.body as Partial<WalletTransferPayloadV1>;

  if (body.format !== WALLET_TRANSFER_FORMAT) {
    return res.status(400).json({ error: "Invalid payload format" });
  }
  if (body.version !== WALLET_TRANSFER_VERSION) {
    return res.status(400).json({ error: `Unsupported payload version (expected ${WALLET_TRANSFER_VERSION})` });
  }

  const validation = validateDefinition(body.wallet);
  if (!validation.ok) {
    return res.status(400).json({ error: validation.error });
  }
  const def = validation.value;

  const contacts = validateContacts(body.contacts);
  const ballots = validateBallots(body.ballots);

  try {
    const exporterAddress = sanitizeText(body.exporterAddress, 512) || null;
    const exportedFromOrigin = sanitizeText(body.exportedFromOrigin, 512) || null;

    // One transaction: if the contacts or ballots fail to write, the caller
    // gets a 500 and may retry — without it each failed attempt left another
    // half-imported invite behind.
    const newWallet = await db.$transaction(async (tx) => {
      const created = await tx.newWallet.create({
        data: {
          name: def.name,
          description: def.description,
          signersAddresses: def.signersAddresses,
          signersStakeKeys: def.signersStakeKeys.map(normalizeStakeAddress),
          signersDRepKeys: def.signersDRepKeys,
          signersDescriptions: def.signersDescriptions,
          numRequiredSigners: def.numRequiredSigners ?? null,
          ownerAddress: "all",
          stakeCredentialHash: def.stakeCredentialHash,
          scriptType: def.type,
          paymentCbor: def.scriptCbor,
          stakeCbor: "",
          usesStored: false,
          rawImportBodies: {
            source: "wallet-transfer",
            ...transferMetadata({rawImportBodies: def, signersStakeKeys: def.signersStakeKeys}),
            exporterAddress,
            exportedFromOrigin,
            exportedAt: typeof body.exportedAt === "string" ? body.exportedAt : null,
            profileImageIpfsUrl: def.profileImageIpfsUrl ?? null,
          },
        },
      });

      if (contacts.length > 0) {
        await tx.contact.createMany({
          data: contacts.map((c) => ({
            walletId: created.id,
            name: c.name,
            address: c.address,
            description: c.description ?? null,
          })),
          skipDuplicates: true,
        });
      }

      if (ballots.length > 0) {
        await tx.ballot.createMany({
          data: ballots.map((b) => ({
            walletId: created.id,
            description: b.description ?? null,
            items: b.items,
            itemDescriptions: b.itemDescriptions,
            choices: b.choices,
            anchorUrls: b.anchorUrls,
            anchorHashes: b.anchorHashes,
            rationaleComments: b.rationaleComments,
            type: b.type,
          })),
        });
      }

      return created;
    });

    const inviteUrl = buildInviteUrl(req, newWallet.id);

    // This endpoint takes no credentials, so exporterAddress is whatever the
    // payload says. It goes in the metadata as a claim, never in actorAddress:
    // the audit log would otherwise attribute an anonymous import to any
    // address the caller chose to name.
    void audit(db, {
      actorAddress: null,
      actorType: "user",
      action: "wallet.transfer.import",
      resourceType: "wallet",
      resourceId: newWallet.id,
      ip: getClientIP(req),
      outcome: "success",
      metadata: {
        claimedExporterAddress: exporterAddress,
        exportedFromOrigin,
        signerCount: def.signersAddresses.length,
        contactCount: contacts.length,
        ballotCount: ballots.length,
      },
    });

    return res.status(200).json({
      newWalletId: newWallet.id,
      inviteUrl,
    });
  } catch (err) {
    console.error("[api/v1/wallet/transfer/import] failed:", err);
    return res.status(500).json({ error: "Failed to import wallet" });
  }
}
