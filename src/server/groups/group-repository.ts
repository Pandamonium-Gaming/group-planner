import { getPrisma } from '@/server/data/prisma';
import { getDataBackend } from '@/server/data/backend';

export async function findPublicEventsGroupBySlug(slug: string) {
  if (getDataBackend() === 'postgres') {
    return getPrisma().groups.findUnique({
      where: { slug },
      select: { id: true, name: true, slug: true },
    });
  }
  const { supabase } = await import('@/lib/supabase');
  const { data, error } = await supabase.from('groups')
    .select('id, name, slug').eq('slug', slug).maybeSingle();
  if (error) throw new Error(`Failed to load public events group: ${error.message}`);
  return data;
}

const standaloneGroupLookupSelect = {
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
} as const;

export const standaloneGroupLookupColumns = Object.keys(standaloneGroupLookupSelect).join(', ');

// Group discovery is needed before joining. Never return webhook credentials.
export async function findStandaloneGroupBySlug(slug: string) {
  return getPrisma().groups.findUnique({
    where: { slug },
    select: standaloneGroupLookupSelect,
  });
}

export async function listStandalonePublicGroups() {
  return getPrisma().groups.findMany({
    where: { is_public: true },
    select: { id: true, slug: true, name: true, group_icon_url: true, public_description: true, recruitment_open: true },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
  });
}

export async function searchStandalonePublicGroups(query: string) {
  return getPrisma().groups.findMany({
    where: { is_public: true, name: { contains: query, mode: 'insensitive' } },
    select: { id: true, name: true, slug: true },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    take: 10,
  });
}

export async function listStandaloneUserGroups(userId: string) {
  const memberships = await getPrisma().group_members.findMany({
    where: { user_id: userId, role: { not: 'pending' } },
    select: {
      role: true,
      is_creator: true,
      groups: { select: { id: true, slug: true, name: true, game: true, group_icon_url: true } },
    },
  });
  return memberships.flatMap(({ role, is_creator, groups }) => groups ? [{
    id: groups.id,
    slug: groups.slug,
    name: groups.name,
    game: groups.game,
    role,
    isCreator: is_creator ?? false,
    group_icon_url: groups.group_icon_url,
  }] : []);
}
