import { serializeNativeScript, type NativeScript } from "@meshsdk/core";
import type { Context, ScenarioResult } from "./types";

export async function nativeScriptScenario(
  ctx: Context,
): Promise<ScenarioResult> {
  const start = Date.now();
  try {
    const wallet = ctx.wallets.legacy;
    const query = new URLSearchParams({
      walletId: wallet.id,
      address: ctx.botAddress,
    });
    const base = ctx.baseUrl.replace(/\/$/, "");
    const res = await fetch(`${base}/api/v1/nativeScript?${query}`, {
      headers: { Authorization: `Bearer ${ctx.botToken}` },
    });

    if (!res.ok) {
      return {
        name: "native-script",
        passed: false,
        critical: false,
        message: `nativeScript returned ${res.status}: ${await res.text()}`,
        durationMs: Date.now() - start,
      };
    }

    const data: unknown = await res.json();
    const scripts: unknown[] = Array.isArray(data) ? data : [];
    const payment = scripts.find(
      (entry): entry is { type: "payment"; script: NativeScript } =>
        !!entry && typeof entry === "object" &&
        "type" in entry && entry.type === "payment" &&
        "script" in entry && typeof entry.script === "object",
    )?.script;
    if (
      !payment ||
      serializeNativeScript(payment, undefined, 0).address !== wallet.address
    ) {
      return {
        name: "native-script",
        passed: false,
        critical: false,
        message:
          "Missing payment script or script does not match the preprod wallet address",
        durationMs: Date.now() - start,
      };
    }

    return {
      name: "native-script",
      passed: true,
      critical: false,
      message: "Payment script matches the created wallet address",
      durationMs: Date.now() - start,
    };
  } catch (err) {
    return {
      name: "native-script",
      passed: false,
      critical: false,
      message: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - start,
    };
  }
}
