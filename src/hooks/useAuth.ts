'use client';

import { useState, useEffect, useCallback } from 'react';
import type { User, Session } from '@supabase/supabase-js';
import { getClientAuthStack } from '@/lib/authStack';
import { apiFetch } from '@/lib/apiFetch';
import { signIn as nextAuthSignIn, signOut as nextAuthSignOut } from 'next-auth/react';
import { 
  UserProfile, 
  getSession as getAuthSession,
  onAuthStateChange,
  signInWithDiscord, 
  signOut as authSignOut
} from '@/lib/auth';

interface UseAuthReturn {
  user: User | null;
  profile: UserProfile | null;
  session: Session | null;
  loading: boolean;
  error: Error | null;
  signIn: (redirectTo?: string) => Promise<void>;
  signOut: () => Promise<void>;
  updateDisplayName: (name: string) => Promise<void>;
  refresh: () => Promise<void>;
}

type V2SessionPayload = {
  stack: 'v2';
} & ({
  authenticated: false;
  user: null;
} | {
  authenticated: true;
  user: { id: string; discordId: string | null; displayName: string | null };
});

function isV2SessionPayload(payload: unknown): payload is V2SessionPayload {
  if (!payload || typeof payload !== 'object'
    || !('stack' in payload) || payload.stack !== 'v2'
    || !('authenticated' in payload) || !('user' in payload)) return false;
  if (payload.authenticated === false) return payload.user === null;
  const user = payload.user;
  return payload.authenticated === true && !!user && typeof user === 'object'
    && 'id' in user && typeof user.id === 'string' && user.id.length > 0
    && 'discordId' in user && (user.discordId === null || typeof user.discordId === 'string')
    && 'displayName' in user && (user.displayName === null || typeof user.displayName === 'string');
}

export function useAuth(): UseAuthReturn {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);

  const buildFallbackV2Profile = useCallback((payloadUser: {
    id: string;
    discordId: string | null;
    displayName: string | null;
  }): UserProfile => ({
    id: payloadUser.id,
    discord_id: payloadUser.discordId,
    discord_username: null,
    discord_avatar: null,
    display_name: payloadUser.displayName,
    timezone: null,
  }), []);

  const fetchV2Profile = useCallback(async (fallbackProfile: UserProfile) => {
    try {
      const response = await apiFetch('/api/me/profile', {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
      });

      if (!response.ok) {
        throw new Error(`Failed to fetch v2 profile: ${response.status}`);
      }

      const payload = await response.json() as { profile?: UserProfile | null };
      if (!payload.profile) throw new Error('V2 profile is missing');
      setProfile(payload.profile);
    } catch (error) {
      console.error('Error fetching v2 profile:', error);
      setProfile(fallbackProfile);
    }
  }, []);

  const fetchV2Session = useCallback(async () => {
    setError(null);
    try {
      const response = await fetch('/api/auth/session', { credentials: 'include', cache: 'no-store' });
      if (!response.ok) {
        throw new Error(`Failed to fetch v2 session: ${response.status}`);
      }

      const payload: unknown = await response.json();
      if (!isV2SessionPayload(payload)) {
        throw new Error('Invalid v2 session response; check client and server authentication configuration');
      }

      if (!payload.authenticated) {
        setUser(null);
        setSession(null);
        setProfile(null);
        return;
      }

      // Keep current hook contract for consumers while v2 rollout is gated.
      setUser({ id: payload.user.id } as User);
      setSession(null);

      const fallbackProfile = buildFallbackV2Profile(payload.user);
      await fetchV2Profile(fallbackProfile);
    } catch (error) {
      console.error('Error fetching v2 session:', error);
      setError(error instanceof Error ? error : new Error('Unable to verify session'));
    }
  }, [buildFallbackV2Profile, fetchV2Profile]);

  const fetchProfile = useCallback(async () => {
    try {
      const timeoutPromise = new Promise<UserProfile | null>((_, reject) => {
        setTimeout(() => reject(new Error('Timeout fetching profile')), 5000);
      });

      const userProfile = await Promise.race([
        apiFetch('/api/me/profile', { cache: 'no-store' }).then(async response => {
          if (!response.ok) throw new Error(`Failed to fetch profile: ${response.status}`);
          const payload = await response.json() as { profile: UserProfile | null };
          return payload.profile;
        }),
        timeoutPromise
      ]) as UserProfile | null;

      setProfile(userProfile);
    } catch (error) {
      console.error('Error fetching profile:', error);
      // Even if profile fetch fails/times out, we shouldn't block the UI forever
    }
  }, []);

  useEffect(() => {
    const authStack = getClientAuthStack();

    if (authStack === 'v2') {
      let isCancelled = false;
      const timerId = setTimeout(() => {
        fetchV2Session().finally(() => {
          if (!isCancelled) {
            setLoading(false);
          }
        });
      }, 0);

      return () => {
        isCancelled = true;
        clearTimeout(timerId);
      };
    }

    let isCancelled = false;
    let unsubscribe: (() => void) | undefined;
    const applySession = async (session: Session | null) => {
      if (isCancelled) return;
      setSession(session);
      setUser(session?.user ?? null);
      if (session?.user) await fetchProfile();
      else setProfile(null);
      if (!isCancelled) setLoading(false);
    };

    onAuthStateChange(
      async (_event, session) => {
        await applySession(session);
      }
    ).then(({ subscription }) => {
      if (isCancelled) subscription.unsubscribe();
      else unsubscribe = () => subscription.unsubscribe();
    }).catch(error => {
      console.error('Error subscribing to legacy auth changes:', error);
      if (!isCancelled) setLoading(false);
    });

    getAuthSession().then(applySession).catch(error => {
      console.error('Error fetching legacy session:', error);
      if (!isCancelled) {
        setSession(null);
        setUser(null);
        setProfile(null);
        setLoading(false);
      }
    });

    return () => {
      isCancelled = true;
      unsubscribe?.();
    };
  }, [fetchProfile, fetchV2Session]);

  const signIn = async (redirectTo?: string) => {
    if (getClientAuthStack() === 'v2') {
      await nextAuthSignIn('discord', { callbackUrl: redirectTo || '/' });
      return;
    }

    await signInWithDiscord(redirectTo);
  };

  const signOut = async () => {
    if (getClientAuthStack() === 'v2') {
      await nextAuthSignOut({ callbackUrl: '/' });
      setUser(null);
      setProfile(null);
      setSession(null);
      return;
    }

    await authSignOut();
    setUser(null);
    setProfile(null);
    setSession(null);
  };

  const updateDisplayName = async (name: string) => {
    if (!user) throw new Error('Not authenticated');
    const response = await apiFetch('/api/me/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ display_name: name }),
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => ({})) as { error?: string };
      throw new Error(payload.error || `Failed to update display name (${response.status})`);
    }
    setProfile(prev => prev ? { ...prev, display_name: name } : null);
  };

  const refresh = async () => {
    if (getClientAuthStack() === 'v2') {
      setLoading(true);
      try {
        await fetchV2Session();
      } finally {
        setLoading(false);
      }
      return;
    }

    if (user) {
      await fetchProfile();
    }
  };

  return {
    user,
    profile,
    session,
    loading,
    error,
    signIn,
    signOut,
    updateDisplayName,
    refresh,
  };
}
