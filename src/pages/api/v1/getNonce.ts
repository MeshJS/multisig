import type { NextApiRequest, NextApiResponse } from "next";
import { randomBytes } from "crypto";
import { db } from "@/server/db";
import { cors, addCorsCacheBustingHeaders } from "@/lib/cors";
import { applyRateLimit } from "@/lib/security/requestGuards";
import {
  isCardanoBech32Address,
  normalizeAddressToBech32,
} from "@/utils/addressCompatibility";

const MAX_ADDRESS_LENGTH = 256;

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  // Add cache-busting headers for CORS
  addCorsCacheBustingHeaders(res);
  
  if (!applyRateLimit(req, res, { keySuffix: "v1/getNonce" })) {
    return;
  }

  await cors(req, res);
  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  if (req.method === "GET") {
    try {
      const { address: rawAddress } = req.query;
      // The length cap only bounds the work below: the longest Cardano
      // address is well under 256 characters in either bech32 or hex form.
      if (typeof rawAddress !== "string" || rawAddress.length > MAX_ADDRESS_LENGTH) {
        return res.status(400).json({ error: "Invalid address" });
      }
      // Store the nonce under the bech32 form. authSigner and wallet-session
      // both normalize hex CIP-30 addresses before looking the nonce up, so a
      // nonce keyed by the raw hex would never be found.
      const address = normalizeAddressToBech32(rawAddress);

      // Only canonical Cardano addresses get a row. This endpoint is
      // unauthenticated, and the Nonce table is keyed by a free-form string it
      // shares with the wallet-export flow ("export:{walletId}:{address}").
      // Without this check a caller could create rows under arbitrary keys —
      // including rotating a pending export nonce out from under the signer
      // who is mid-way through signing it. Volume of well-formed addresses is
      // still bounded only by the rate limit above.
      if (!isCardanoBech32Address(address)) {
        return res.status(400).json({ error: "Invalid address" });
      }

      // Log whether the address has a corresponding user, but don't block nonce issuance.
      // This allows first-time wallet connections to authorize via nonce signing.
      try {
        const user = await db.user.findUnique({ where: { address } });
        if (!user) {
          console.warn("[getNonce] Address has no User record yet:", address);
        } else {
          console.debug("[getNonce] Found User for address:", {
            address,
            userId: user.id,
          });
        }
      } catch (userLookupError) {
        console.warn("[getNonce] User lookup failed (table may not exist yet):", (userLookupError as Error).message);
      }

      // Always rotate the nonce on issue. Reusing a stored nonce is a
      // replay risk: a leaked sig-with-old-nonce stays valid until that row
      // is consumed. Mint a fresh value every call.
      const nonce = randomBytes(16).toString("hex");
      const existing = await db.nonce.findFirst({ where: { address } });
      if (existing) {
        await db.nonce.update({
          where: { id: existing.id },
          data: { value: nonce },
        });
      } else {
        await db.nonce.create({
          data: { address, value: nonce },
        });
      }
      return res.status(200).json({ nonce });
    } catch (error) {
      console.error("[getNonce] Error:", error);
      return res.status(500).json({ error: "Internal Server Error" });
    }
  }

  res.status(405).end();
}
