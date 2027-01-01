import type { Prisma } from '@prisma/client';

export const shipOverviewCharacterSelect = {
  id: true,
  group_id: true,
  user_id: true,
  discord_id: true,
  game_slug: true,
  name: true,
  race: true,
  primary_archetype: true,
  secondary_archetype: true,
  level: true,
  is_main: true,
  created_at: true,
} satisfies Prisma.membersSelect;

export const shipOverviewCharacterColumns =
  'id, group_id, user_id, discord_id, game_slug, name, race, primary_archetype, secondary_archetype, level, is_main, created_at' as const;
