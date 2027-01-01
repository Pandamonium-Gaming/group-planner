"use client";
import { useEffect, useState } from 'react';
import { useAuthContext } from '@/components/auth/AuthProvider';
import { MigrationBanner } from '@/components/common/MigrationBanner';
import { apiFetch } from '@/lib/apiFetch';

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

      try {
        const response = await apiFetch('/api/migration-status', {
          credentials: 'include',
          cache: 'no-store',
        });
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
        console.error('Error checking migration status:', error);
        if (isActive) {
          setIsAdmin(false);
          setUnappliedMigrations(undefined);
        }
      }
    };

    fetchAdminStatus();

    return () => {
      isActive = false;
    };
  }, [user]);

  return <MigrationBanner isAdmin={isAdmin} initialUnapplied={unappliedMigrations} />;
}
