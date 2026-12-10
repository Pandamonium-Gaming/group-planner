import { createClient } from '@supabase/supabase-js';
import { auth } from '@/auth';
import { getServerAuthStack } from '@/lib/authStack';

export interface RequestUser {
  id: string;
  discordId: string | null;
  displayName: string | null;
  discordUsername: string | null;
  discordAvatar: string | null;
}

export async function getRequestUser(request: Request): Promise<RequestUser | null> {
  if (getServerAuthStack() === 'v2') {
    const session = await auth();
    if (!session?.user?.id) return null;
    return {
      id: session.user.id,
      discordId: session.user.discordId ?? null,
      displayName: session.user.name ?? null,
      discordUsername: null,
      discordAvatar: null,
    };
  }

  const authorization = request.headers.get('authorization');
  const token = authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return null;

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseAnonKey) return null;

  const userClient = createClient(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: { user }, error } = await userClient.auth.getUser(token);
  if (error || !user) return null;

  const metadata = user.user_metadata || {};
  const username = typeof metadata.full_name === 'string'
    ? metadata.full_name
    : typeof metadata.name === 'string' ? metadata.name : null;
  const discordIdentity = user.identities?.find(identity => identity.provider === 'discord');
  const discordId = discordIdentity?.identity_data?.sub;

  return {
    id: user.id,
    discordId: typeof discordId === 'string' ? discordId : null,
    displayName: username,
    discordUsername: username,
    discordAvatar: typeof metadata.avatar_url === 'string' ? metadata.avatar_url : null,
  };
}
