import type { Prisma } from '@prisma/client';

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
