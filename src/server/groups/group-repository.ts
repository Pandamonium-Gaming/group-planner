import { getPrisma } from '@/server/data/prisma';

// Group discovery is needed before joining. Never return webhook credentials.
export async function findStandaloneGroupBySlug(slug: string) {
  return getPrisma().groups.findUnique({
    where: { slug },
    select: {
      id: true, slug: true, name: true, created_at: true, created_by: true, game: true,
      is_public: true, recruitment_open: true, recruitment_message: true, public_description: true,
      banner_url: true, group_icon_url: true, approval_required: true, default_role: true,
      notify_on_events: true, notify_on_announcements: true,
      aoc_welcome_enabled: true, sc_welcome_enabled: true,
      aoc_recruitment_open: true, sc_recruitment_open: true, ror_recruitment_open: true, wowforever_recruitment_open: true,
      aoc_recruitment_message: true, sc_recruitment_message: true, ror_recruitment_message: true, wowforever_recruitment_message: true,
      aoc_public_description: true, sc_public_description: true, ror_public_description: true, wowforever_public_description: true,
      aoc_ranks_enabled: true, sc_ranks_enabled: true, ror_ranks_enabled: true, wowforever_ranks_enabled: true,
      aoc_custom_ranks: true, sc_custom_ranks: true, ror_custom_ranks: true, wowforever_custom_ranks: true,
    },
  });
}

export async function listStandalonePublicGroups() {
  return getPrisma().groups.findMany({
    where: { is_public: true },
    select: { id: true, slug: true, name: true, group_icon_url: true, public_description: true, recruitment_open: true },
    orderBy: { name: 'asc' },
  });
}
