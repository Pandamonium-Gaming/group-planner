'use client';

import { useState, useCallback, useEffect } from 'react';
import { useAuth } from './useAuth';
import { useGroupMembership } from './useGroupMembership';
import { apiFetch } from '@/lib/apiFetch';
import { GroupRole, roleHasPermission, canManageRole, PERMISSIONS } from '@/lib/permissions';

export interface RolePermissions {
  role: GroupRole;
  permissions: Set<string>;
}

export function usePermissions(groupId?: string) {
  const { user } = useAuth();
  const { membership } = useGroupMembership(groupId || null, user?.id || null);
  const [customPermissions, setCustomPermissions] = useState<Record<string, boolean> | null>(null);
  const [effectivePermissions, setEffectivePermissions] = useState<Set<string> | null>(null);
  const [resolvedRole, setResolvedRole] = useState<GroupRole | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!groupId || !user) {
      queueMicrotask(() => {
        setCustomPermissions(null);
        setEffectivePermissions(null);
        setResolvedRole(null);
      });
      return;
    }

    let isCancelled = false;

    const fetchPermissions = async () => {
      let didStartLoading = false;

      try {
        if (!isCancelled) {
          setLoading(true);
          didStartLoading = true;
        }

        const response = await apiFetch(`/api/groups/${encodeURIComponent(groupId)}/permissions`, {
          credentials: 'include',
          cache: 'no-store',
        });

        if (!response.ok) {
          const payload = await response.json().catch(() => ({})) as { error?: string };
          throw new Error(payload.error || `Failed to fetch permissions (${response.status})`);
        }

        const payload = await response.json() as { role?: unknown; permissions?: unknown };
        const validRoles: Array<GroupRole | null> = ['admin', 'officer', 'member', 'trial', 'pending', null];
        if (!validRoles.includes(payload.role as GroupRole | null) || !Array.isArray(payload.permissions)
          || !payload.permissions.every((permission: unknown) => typeof permission === 'string')) {
          throw new Error('Invalid group permissions API response');
        }

        const permissions = new Set<string>(payload.permissions);
        const permissionValues = Object.fromEntries(
          Object.keys(PERMISSIONS).map(permission => [permission, permissions.has(permission)])
        );
        if (!isCancelled) {
          setResolvedRole(payload.role as GroupRole | null);
          setEffectivePermissions(permissions);
          setCustomPermissions(permissionValues);
        }
      } catch (error) {
        console.error('Error fetching permissions:', error);
      } finally {
        if (!isCancelled && didStartLoading) {
          setLoading(false);
        }
      }
    };

    void fetchPermissions();

    return () => {
      isCancelled = true;
    };
  }, [groupId, user]);

  const hasPermission = useCallback((permission: string): boolean => {
    if (!user) return false;
    if (effectivePermissions !== null) return effectivePermissions.has(permission);
    if (!membership) return false;

    if (customPermissions !== null && permission in customPermissions) {
      return customPermissions[permission];
    }

    return roleHasPermission(membership.role as GroupRole, permission);
  }, [user, membership, customPermissions, effectivePermissions]);

  const getUserRole = useCallback((): GroupRole => {
    return resolvedRole ?? (membership?.role as GroupRole) ?? 'pending';
  }, [membership, resolvedRole]);

  const canManage = useCallback((targetRole: GroupRole): boolean => {
    return canManageRole(getUserRole(), targetRole);
  }, [getUserRole]);

  const hasAllPermissions = useCallback((permissions: string[]): boolean => {
    return permissions.every(permission => hasPermission(permission));
  }, [hasPermission]);

  const hasAnyPermission = useCallback((permissions: string[]): boolean => {
    return permissions.some(permission => hasPermission(permission));
  }, [hasPermission]);

  const isAdmin = useCallback((): boolean => getUserRole() === 'admin', [getUserRole]);

  const isLeadership = useCallback((): boolean => {
    const role = getUserRole();
    return role === 'admin' || role === 'officer';
  }, [getUserRole]);

  return {
    userRole: getUserRole(),
    hasPermission,
    canManage,
    hasAllPermissions,
    hasAnyPermission,
    isAdmin,
    isLeadership,
    rolePermissions: customPermissions,
    loading,
  };
}
