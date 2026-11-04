"use client";
import { useEffect, useState } from 'react';
import { useAuthContext } from '@/components/auth/AuthProvider';
import { MigrationBanner } from '@/components/common/MigrationBanner';
import { supabase } from '@/lib/supabase';
import { getClientAuthStack } from '@/lib/authStack';

export function IsAdminBannerWrapper() {
  const { user } = useAuthContext();
  const [isAdmin, setIsAdmin] = useState(false);
  const [unappliedMigrations, setUnappliedMigrations] = useState<string[] | undefined>();

  useEffect(() => {
    let isActive = true;

    const fetchAdminStatus = async () => {
      if (!user) {
        if (isActive) {
          setIsAdmin(false);
          setUnappliedMigrations(undefined);
        }
        return;
      }

      if (getClientAuthStack() === 'v2') {
        try {
          const response = await fetch('/api/migration-status', { credentials: 'include', cache: 'no-store' });
          if (response.status === 401 || response.status === 403) {
            if (isActive) {
              setIsAdmin(false);
              setUnappliedMigrations(undefined);
            }
            return;
          }
          if (!response.ok) throw new Error(`Failed to load migration status (${response.status})`);
          const payload = await response.json() as { unapplied?: string[] };
          if (!Array.isArray(payload.unapplied)) throw new Error('Invalid migration status response');
          if (isActive) {
            setUnappliedMigrations(payload.unapplied);
            setIsAdmin(true);
          }
        } catch (error) {
          console.error('Error checking standalone migration status:', error);
          if (isActive) {
            setIsAdmin(false);
            setUnappliedMigrations(undefined);
          }
        }
        return;
      }

      setUnappliedMigrations(undefined);
      const { data, error } = await supabase
        .from('group_members')
        .select('id')
        .eq('user_id', user.id)
        .or('role.eq.admin,is_creator.eq.true')
        .limit(1);

      if (!isActive) return;

      if (error) {
        console.error('Error checking admin status:', error);
        setIsAdmin(false);
        return;
      }

      setIsAdmin(Boolean(data?.length));
    };

    fetchAdminStatus();

    return () => {
      isActive = false;
    };
  }, [user]);

  return <MigrationBanner isAdmin={isAdmin} initialUnapplied={unappliedMigrations} />;
}
