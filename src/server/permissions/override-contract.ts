import type { Prisma } from '@prisma/client';
import { PERMISSIONS } from '@/lib/permissions';

export const permissionOverrideSelect = {
  id: true,
  group_id: true,
  role: true,
  characters_create: true,
  characters_read_all: true,
  characters_edit_own: true,
  characters_edit_any: true,
  characters_delete_own: true,
  characters_delete_any: true,
  guild_bank_withdraw: true,
  guild_bank_deposit: true,
  guild_bank_view_history: true,
  guild_bank_manage: true,
  events_create: true,
  events_read: true,
  events_edit_own: true,
  events_edit_any: true,
  events_delete_own: true,
  events_delete_any: true,
  events_rsvp: true,
  events_manage_rsvps: true,
  parties_create: true,
  parties_read: true,
  parties_edit_own: true,
  parties_edit_any: true,
  parties_delete_own: true,
  parties_delete_any: true,
  siege_view_rosters: true,
  siege_edit_rosters: true,
  siege_create_event: true,
  ships_create: true,
  ships_edit_own: true,
  ships_edit_any: true,
  ships_delete_own: true,
  ships_delete_any: true,
  announcements_create: true,
  announcements_edit: true,
  announcements_delete: true,
  recruitment_manage: true,
  settings_edit: true,
  settings_edit_roles: true,
  settings_view_permissions: true,
  created_at: true,
  updated_at: true,
} satisfies Prisma.group_permission_overridesSelect;

export const permissionOverrideColumns = Object.keys(permissionOverrideSelect).join(', ');

export const supabaseUnsupportedPermissionColumns = new Set(['events_manage_rsvps', 'guild_bank_manage']);

export const supabasePermissionOverrideColumns = Object.keys(permissionOverrideSelect)
  .filter(column => !supabaseUnsupportedPermissionColumns.has(column))
  .join(', ');

export const supabasePermissionOverrideSaveColumns = new Set(
  Object.keys(PERMISSIONS).filter(column => !supabaseUnsupportedPermissionColumns.has(column)),
);
