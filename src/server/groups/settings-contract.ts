import type { Prisma } from '@prisma/client';

const prefixes = ['aoc', 'sc', 'ror', 'wowforever'] as const;
const recruitmentFields = ['recruitment_open', 'recruitment_message', 'public_description'] as const;
const gameFields = ['webhook_url', 'events_webhook_url', 'announcement_role_id', 'events_role_id',
  'recruitment_open', 'recruitment_message', 'public_description', 'ranks_enabled', 'custom_ranks'] as const;
const baseFields = ['is_public', ...recruitmentFields, 'approval_required', 'default_role',
  'group_webhook_url', 'group_welcome_webhook_url', 'notify_on_events', 'notify_on_announcements'] as const;
const fieldNames: (keyof Prisma.groupsSelect)[] =
  [...baseFields, ...prefixes.flatMap(prefix => gameFields.map(field => `${prefix}_${field}` as const))];

export const GROUP_SETTINGS_FIELDS = new Set<string>(fieldNames);
export const RECRUITMENT_SETTINGS_FIELDS = new Set<string>([
  'is_public', 'approval_required', 'default_role', ...recruitmentFields,
  ...prefixes.flatMap(prefix => recruitmentFields.map(field => `${prefix}_${field}`)),
]);

export function groupSettingsPermission(field: string) {
  if (!GROUP_SETTINGS_FIELDS.has(field)) return null;
  if (field.endsWith('_ranks_enabled') || field.endsWith('_custom_ranks')) return 'settings_edit_roles';
  if (RECRUITMENT_SETTINGS_FIELDS.has(field)) return 'recruitment_manage';
  return 'settings_edit';
}

const recruitmentApplicationSelect = {
  id: true,
  group_id: true,
  user_id: true,
  game_slug: true,
  discord_username: true,
  character_name: true,
  primary_class: true,
  experience: true,
  availability: true,
  message: true,
  status: true,
  created_at: true,
  reviewed_at: true,
  reviewed_by: true,
  review_notes: true,
} satisfies Prisma.recruitment_applicationsSelect;

export const recruitmentApplicationColumns =
  'id, group_id, user_id, game_slug, discord_username, character_name, primary_class, experience, availability, message, status, created_at, reviewed_at, reviewed_by, review_notes' as const;
export { recruitmentApplicationSelect };
