import { getPrisma } from '@/server/data/prisma';

export async function createStandaloneGroup(userId: string, slug: string, name: string) {
  return getPrisma().$transaction(async tx => {
    const group = await tx.groups.create({
      data: { slug, name, created_by: userId },
      select: { id: true, slug: true, name: true, group_icon_url: true },
    });
    await tx.group_members.create({
      data: {
        group_id: group.id,
        user_id: userId,
        role: 'admin',
        is_creator: true,
        approved_at: new Date(),
        approved_by: userId,
      },
    });
    return group;
  });
}
