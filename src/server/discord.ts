import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { NextRequest } from 'next/server';
import { auth } from '@/auth';
import { getServerAuthStack } from '@/lib/authStack';
import type { DiscordWebhookPayload, WebhookContext } from '@/lib/discord';
import { AdminError } from '@/server/admin-errors';
import { attemptDiscordWebhook } from '@/server/discord-delivery';

export async function webhookSession(request: NextRequest) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new AdminError('server_credentials', `${url ? '' : 'NEXT_PUBLIC_SUPABASE_URL '}${key ? '' : 'SUPABASE_SERVICE_ROLE_KEY'}`.trim() + ' not set');
  const client = createClient(url, key);
  let userId = getServerAuthStack() === 'v2' ? (await auth())?.user?.id : undefined;
  if (!userId) {
    const header = request.headers.get('authorization');
    const token = header?.match(/^Bearer\s+(.+)$/i)?.[1];
    if (token) {
      const { data, error } = await client.auth.getUser(token);
      if (!error) userId = data.user?.id;
    }
  }
  return { client, userId };
}

export async function deliverWebhook(
  client: SupabaseClient, actorId: string, context: WebhookContext,
  webhook: string | null, payload: DiscordWebhookPayload, skipReason?: string
): Promise<{ success: boolean; error?: string; skipped?: boolean }> {
  const { data: log, error: insertError } = await client.from('discord_webhook_logs').insert({
    group_id: context.groupId, game_slug: context.gameSlug || null, kind: context.kind,
    subject_id: context.subjectId || null, actor_id: actorId,
  }).select('id').single();
  if (insertError || !log) throw new Error('Unable to record webhook attempt; notification was not sent');
  const result = await attemptDiscordWebhook(webhook, payload, skipReason);
  const { error: updateError } = await client.from('discord_webhook_logs').update({
    status: result.status, http_status: result.httpStatus, error: result.message,
  }).eq('id', log.id);
  if (updateError) {
    console.error('[discord] Unable to update webhook log:', updateError.code);
    throw new Error('Webhook delivery was attempted but its final status could not be recorded; check Discord before retrying');
  }
  if (result.status === 'failed') console.error('[discord] Delivery failed:', result.message);
  return { success: result.status !== 'failed', skipped: result.status === 'skipped', error: result.message || undefined };
}
