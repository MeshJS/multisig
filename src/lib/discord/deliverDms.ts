import { isDiscordSnowflake } from "./walletNotification";

/**
 * Delivers one server-written message as a DM from the project's Discord bot
 * to each recipient, and reports per recipient whether it arrived.
 *
 * Each recipient is independent. Discord refuses a DM for reasons that belong
 * to that one person — DMs closed, no server shared with the bot (403, code
 * 50007) — and the relay used to return on the first refusal, so every signer
 * after them in the list silently got nothing. A DM channel that could not be
 * opened was also skipped without counting as a failure, so a reminder to a
 * single unreachable signer reported success. Both are now failures of that
 * recipient only, and the caller decides what the totals mean.
 */

const DISCORD_API = "https://discord.com/api/v10";

/**
 * Per Discord call. Without a deadline one stalled request held the whole
 * relay open; a DM round-trip normally takes well under a second.
 */
export const DISCORD_CALL_TIMEOUT_MS = 8_000;

/**
 * For the whole delivery. vercel.json caps the function at 60 s; past that
 * the platform kills it and the browser learns nothing. Recipients not reached
 * within the budget are reported as failed instead.
 */
export const DISCORD_DELIVERY_BUDGET_MS = 45_000;

export type DmDeliveryResult = {
  sent: string[];
  failed: string[];
};

type FetchLike = typeof fetch;

/**
 * A refusal that is about the bot, not the recipient: a bad token (401) or a
 * rate limit (429). Every later call would fail the same way, and Discord
 * counts those invalid requests toward a temporary ban of the bot's IP, so
 * delivery stops instead of trying the rest.
 */
class BotRefusedError extends Error {}

async function discordPost(
  fetchImpl: FetchLike,
  path: string,
  botToken: string,
  body: unknown,
  deadline: number,
): Promise<Response> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new BotRefusedError("delivery budget spent");
  return fetchImpl(`${DISCORD_API}${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bot ${botToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(Math.min(DISCORD_CALL_TIMEOUT_MS, remaining)),
  });
}

function assertOk(response: Response, step: string): void {
  if (response.ok) return;
  // An unread body keeps its connection out of the pool; nothing in it is needed.
  void response.body?.cancel().catch(() => undefined);
  const message = `${step}: HTTP ${response.status}`;
  if (response.status === 401 || response.status === 429) {
    throw new BotRefusedError(message);
  }
  throw new Error(message);
}

async function deliverOne(
  discordId: string,
  content: string,
  botToken: string,
  fetchImpl: FetchLike,
  deadline: number,
): Promise<void> {
  const channelResponse = await discordPost(
    fetchImpl,
    "/users/@me/channels",
    botToken,
    { recipient_id: discordId },
    deadline,
  );
  assertOk(channelResponse, "open DM channel");
  const channel = (await channelResponse.json()) as { id?: unknown };
  // The id goes into a bot-authenticated URL path, so it must be a plain
  // snowflake like every other id this module sends to Discord.
  if (!isDiscordSnowflake(channel.id)) {
    throw new Error("open DM channel: no channel id in response");
  }

  const messageResponse = await discordPost(
    fetchImpl,
    `/channels/${channel.id}/messages`,
    botToken,
    { content },
    deadline,
  );
  assertOk(messageResponse, "send DM");
  void messageResponse.body?.cancel().catch(() => undefined);
}

/**
 * Sends sequentially, as before: Discord rate-limits DM channel creation per
 * bot, and a wallet has a handful of signers, so parallel requests would buy
 * little and invite 429s that turn into failed deliveries.
 */
export async function deliverDiscordDms(
  recipients: readonly string[],
  content: string,
  botToken: string,
  fetchImpl: FetchLike = fetch,
): Promise<DmDeliveryResult> {
  const deadline = Date.now() + DISCORD_DELIVERY_BUDGET_MS;
  const result: DmDeliveryResult = { sent: [], failed: [] };
  for (const [index, discordId] of recipients.entries()) {
    try {
      await deliverOne(discordId, content, botToken, fetchImpl, deadline);
      result.sent.push(discordId);
    } catch (error) {
      // Discord's error bodies stay out of the response; the log is enough to
      // tell a closed DM (403) from a bad token (401) or a rate limit (429).
      console.error(
        "Discord DM failed:",
        error instanceof Error ? error.message : error,
      );
      if (error instanceof BotRefusedError) {
        result.failed.push(...recipients.slice(index));
        break;
      }
      result.failed.push(discordId);
    }
  }
  return result;
}
