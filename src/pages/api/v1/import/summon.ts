import type { NextApiRequest, NextApiResponse } from "next";
import { cors, addCorsCacheBustingHeaders } from "@/lib/cors";
import { validateMultisigImportPayload } from "@/utils/validateMultisigImport";
import { inviteUrlFor } from "@/utils/inviteUrl";
import { db } from "@/server/db";
import { checkRateLimit, getClientIP } from "@/lib/security/rateLimit";


// Draft endpoint: accepts POST request values and logs them
export default async function handler(
    req: NextApiRequest,
    res: NextApiResponse,
) {
    // Add cache-busting headers for CORS
    addCorsCacheBustingHeaders(res);

    await cors(req, res);
    if (req.method === "OPTIONS") {
        return res.status(200).end();
    }

    if (req.method !== "POST") {
        return res.status(405).json({ error: "Method Not Allowed" });
    }

    try {
    // Basic rate limiting to reduce DoS risk. Namespaced per endpoint: on the
    // bare IP it shared one counter with the dApp card endpoints, so browsing
    // the landing page could make an import from the same address answer 429.
    const clientIP = getClientIP(req);
    const isDevelopment = process.env.NODE_ENV === "development";
    const maxRequests = isDevelopment ? 50 : 10; // per minute
    if (!checkRateLimit(`${clientIP}:v1/import/summon`, maxRequests, 60 * 1000)) {
      return res.status(429).json({ error: "Too many requests" });
    }

    // Early shape guard
    if (typeof req.body !== "object" || req.body === null) {
      return res.status(400).json({ error: "Invalid request body" });
    }

    // Payload size cap (approx bytes)
    const bodySizeBytes = Buffer.byteLength(JSON.stringify(req.body ?? ""), "utf8");
    const maxSizeBytes = 200 * 1024; // 200KB
    if (bodySizeBytes > maxSizeBytes) {
      return res.status(413).json({ error: "Request entity too large" });
    }

    // Cap users array length to avoid heavy processing on huge payloads
    const usersArray = (req.body as any)?.users;
    if (Array.isArray(usersArray) && usersArray.length > 200) {
      return res.status(400).json({ error: "Too many users in payload (max 200)" });
    }

        const receivedAt = new Date().toISOString();

        const result = await validateMultisigImportPayload(req.body);
        if (!result.ok) {
            return res.status(result.status).json(result.body);
        }
        const { summary, rows } = result;

		// Normalize request body into an array for consistent handling of signersDescriptions
		const bodyAsArray: unknown[] = req.body == null
			? []
			: Array.isArray(req.body)
				? (req.body as unknown[])
				: [req.body];
        // Build wallet description from the first non-empty tagless community_description
        function removeTagsLinear(input: string) {
            let out = "";
            let inTag = false;
            for (let i = 0; i < input.length; i++) {
                const ch = input[i]!;
                if (ch === "<") { inTag = true; continue; }
                if (ch === ">") { inTag = false; continue; }
                if (!inTag) out += ch;
            }
            return out;
        }
        function sanitizeDescription(v: string) {
            const noTags = removeTagsLinear(v);
            return noTags
                .replace(/&/g, "&amp;")
                .replace(/</g, "&lt;")
                .replace(/>/g, "&gt;")
                .replace(/"/g, "&quot;")
                .replace(/'/g, "&#39;")
                .replace(/`/g, "&#96;")
                .trim();
        }
        const walletDescription = (() => {
            // Prefer new shape: req.body.community.description
            const maybeDesc = (req.body as any)?.community?.description;
            if (typeof maybeDesc === "string" && maybeDesc.trim().length > 0) {
                return sanitizeDescription(maybeDesc);
            }
            for (const r of rows) {
                const desc = (r as { community_description?: unknown }).community_description;
                if (typeof desc === "string" && desc.trim().length > 0) {
                    return sanitizeDescription(desc);
                }
            }
            return "";
        })();

        // Use descriptions computed from validation (user_name aligned with signerAddresses)
        const signersDescriptions = Array.isArray(summary.signersDescriptions) ? summary.signersDescriptions : [];

        // Use signer payment addresses as provided; leave empty string if missing
        const paymentAddressesUsed = Array.isArray(summary.signerAddresses)
            ? summary.signerAddresses.map((addr: string) => (typeof addr === "string" ? addr.trim() : ""))
            : [];

        // Store the raw request body directly (new API only receives new shape)
        const rawImportBodies = req.body;

        // Persist to NewWallet using validated data
        let dbUpdated = false;
        let newWalletId: string | null = null;
        try {
            const specifiedId = typeof summary.multisigId === "string" && summary.multisigId.trim().length > 0
                ? summary.multisigId.trim()
                : null;

            if (specifiedId) {
                const updateData: any = {
                    name: summary.multisigName ?? "Imported Multisig",
                    description: walletDescription,
                    signersAddresses: paymentAddressesUsed,
                    signersStakeKeys: summary.stakeAddressesUsed,
                    signersDRepKeys: [],
                    signersDescriptions,
                    numRequiredSigners: summary.numRequiredSigners,
                    ownerAddress: "all",
                    stakeCredentialHash: null,
                    scriptType: summary.scriptType ?? null,
                    paymentCbor: summary.paymentCbor ?? "",
                    stakeCbor: summary.stakeCbor ?? "",
                    usesStored: Boolean(summary.usesStored),
                    rawImportBodies,
                };
                const createDataWithId: any = {
                    id: specifiedId,
                    name: summary.multisigName ?? "Imported Multisig",
                    description: walletDescription,
                    signersAddresses: paymentAddressesUsed,
                    signersStakeKeys: summary.stakeAddressesUsed,
                    signersDRepKeys: [],
                    signersDescriptions,
                    numRequiredSigners: summary.numRequiredSigners,
                    ownerAddress: "all",
                    stakeCredentialHash: null,
                    scriptType: summary.scriptType ?? null,
                    paymentCbor: summary.paymentCbor ?? "",
                    stakeCbor: summary.stakeCbor ?? "",
                    usesStored: Boolean(summary.usesStored),
                    rawImportBodies,
                };
                const saved = await db.newWallet.upsert({
                    where: { id: specifiedId },
                    update: updateData,
                    create: createDataWithId,
                });
                console.log("[api/v1/import/summon] NewWallet upsert success:", { id: saved.id });
                dbUpdated = true;
                newWalletId = saved.id;
            } else {
                const createData: any = {
                    name: summary.multisigName ?? "Imported Multisig",
                    description: walletDescription,
                    signersAddresses: paymentAddressesUsed,
                    signersStakeKeys: summary.stakeAddressesUsed,
                    signersDRepKeys: [],
                    signersDescriptions,
                    numRequiredSigners: summary.numRequiredSigners,
                    ownerAddress: "all",
                    stakeCredentialHash: null,
                    scriptType: summary.scriptType ?? null,
                    paymentCbor: summary.paymentCbor ?? "",
                    stakeCbor: summary.stakeCbor ?? "",
                    usesStored: Boolean(summary.usesStored),
                    rawImportBodies,
                };
                const created = await db.newWallet.create({
                    data: createData,
                });
                console.log("[api/v1/import/summon] NewWallet create success:", { id: created.id });
                dbUpdated = true;
                newWalletId = created.id;
            }
        } catch (err) {
            console.error("[api/v1/import/summon] NewWallet upsert failed:", err);
        }

        // Invite page on the configured site URL (NEXT_PUBLIC_SITE_URL, production
        // by default) instead of a hard-coded production host: the draft only
        // exists in this deployment's database, so a deployment that sets its
        // own site URL must hand out links to itself.
        const inviteUrl = newWalletId ? inviteUrlFor(newWalletId) : null;

        return res.status(200).json({
            ok: true,
            receivedAt,
            multisigAddress: summary.multisigAddress,
            dbUpdated,
            inviteUrl
        });
    } catch (error) {
        console.error("[api/v1/import/summon] Error handling POST:", error);
        return res.status(500).json({ error: "Internal Server Error" });
    }
}


