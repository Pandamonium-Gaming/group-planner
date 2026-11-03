import type { DiscordWebhookPayload } from '@/lib/discord';
import { isDiscordWebhookUrl } from '@/lib/discordConfig';

export async function attemptDiscordWebhook(
  webhook: string | null, payload: DiscordWebhookPayload, skipReason?: string
): Promise<{ status: 'sent' | 'failed' | 'skipped'; httpStatus: number | null; message: string | null }> {
  if (skipReason) return { status: 'skipped', httpStatus: null, message: skipReason };
  if (!webhook) return { status: 'failed', httpStatus: null, message: 'No Discord webhook configured' };
  if (!isDiscordWebhookUrl(webhook)) {
    return { status: 'failed', httpStatus: null, message: 'Invalid configured Discord webhook URL' };
  }
  try {
    const response = await fetch(webhook, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'Group Planner', ...payload }),
    });
    return response.ok
      ? { status: 'sent', httpStatus: response.status, message: null }
      : { status: 'failed', httpStatus: response.status, message: `Discord rejected the notification (HTTP ${response.status})` };
  } catch {
    return {
      status: 'failed', httpStatus: null,
      message: 'Discord delivery failed or timed out; check the channel before retrying',
    };
  }
}
