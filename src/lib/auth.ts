import { getURL } from './url';
import type { AuthChangeEvent, Session } from '@supabase/supabase-js';
import { apiFetch } from './apiFetch';

export type UserRole = 'admin' | 'officer' | 'member' | 'trial' | 'pending' | null;

export interface UserProfile {
  id: string;
  discord_id: string | null;
  discord_username: string | null;
  discord_avatar: string | null;
  display_name: string | null;
  timezone: string | null;
}

export async function signInWithDiscord(redirectTo?: string) {
  const { supabase } = await import('./supabase');
  const baseUrl = getURL();
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: 'discord',
    options: {
      redirectTo: `${baseUrl}auth/callback`,
      scopes: 'identify',
    },
  });
  if (error) throw error;
  return data;
}

export async function signOut() {
  const { supabase } = await import('./supabase');
  const { error } = await supabase.auth.signOut();
  if (error) throw error;
}

export async function getSession() {
  const { supabase } = await import('./supabase');
  const { data: { session }, error } = await supabase.auth.getSession();
  if (error) throw error;
  return session;
}

export async function onAuthStateChange(
  callback: (event: AuthChangeEvent, session: Session | null) => void | Promise<void>
) {
  const { supabase } = await import('./supabase');
  const { data: { subscription } } = supabase.auth.onAuthStateChange(callback);
  return { subscription };
}

export async function syncDiscordIdToMembers(userId: string): Promise<number> {
  try {
    const { supabase } = await import('./supabase');
    const { data: { user: authUser }, error: authError } = await supabase.auth.getUser();
    if (authError) throw authError;
    if (!authUser || authUser.id !== userId) return 0;

    const discordId = authUser.user_metadata?.provider_id || null;
    if (!discordId) {
      console.warn(`No Discord ID found in auth metadata for user ${userId}`);
      return 0;
    }

    const { data, error } = await supabase
      .from('members')
      .update({ discord_id: discordId })
      .eq('user_id', userId)
      .is('discord_id', null)
      .select();
    if (error) throw error;

    return (data || []).length;
  } catch (error) {
    console.error('Error syncing Discord ID to members:', error);
    return 0;
  }
}

export async function createGroup(slug: string, name: string) {
  const response = await apiFetch('/api/groups', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ slug, name }),
  });

  const payload = await response.json() as {
    group?: { id: string; slug: string; name: string; group_icon_url: string | null };
    error?: string;
  };
  if (!response.ok) {
    throw new Error(payload.error || `Failed to create group (${response.status})`);
  }
  if (!payload.group) throw new Error('Group creation returned no group');
  return payload.group;
}

export async function getGroupBySlug(slug: string) {
  const response = await apiFetch(`/api/groups/by-slug?slug=${encodeURIComponent(slug)}`, {
    credentials: 'include',
    cache: 'no-store',
  });
  if (response.status === 404) return null;

  const payload = await response.json() as {
    group?: { id: string; slug: string; name: string; group_icon_url: string | null } | null;
    error?: string;
  };
  if (!response.ok) {
    throw new Error(payload.error || `Failed to load group (${response.status})`);
  }
  return payload.group || null;
}
