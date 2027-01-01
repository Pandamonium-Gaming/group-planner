import { Prisma, type builds } from '@prisma/client';
import { getPrisma } from '@/server/data/prisma';
import { MemberRequestError, memberId, memberObject } from './member-request';

const groupRoles = ['admin', 'officer', 'member'];

function text(value: unknown, maximum: number, empty = false) {
  if (typeof value !== 'string' || (!empty && !value.trim()) || value.length > maximum || value.includes('\0')) {
    throw new MemberRequestError(400, 'Invalid build text');
  }
  return value.trim();
}

function fields(input: unknown, creating: boolean) {
  const data = memberObject(input);
  const allowed = ['name', 'description', 'primary_archetype', 'secondary_archetype', 'skills', 'augments',
    'equipment', 'stats', 'tags', 'role', 'visibility'];
  if (Object.keys(data).some(key => !allowed.includes(key)) || (!creating && !Object.keys(data).length)) {
    throw new MemberRequestError(400, 'Unsupported build fields');
  }
  const result: Partial<Prisma.buildsCreateManyInput> = {};
  for (const key of ['name', 'primary_archetype'] as const) {
    if (creating || key in data) result[key] = text(data[key], key === 'name' ? 100 : 50);
  }
  for (const key of ['description', 'secondary_archetype', 'role'] as const) {
    if (key in data) result[key] = data[key] === null ? null : text(data[key], key === 'description' ? 20000 : 50, true);
  }
  if ('visibility' in data) {
    if (data.visibility !== 'public' && data.visibility !== 'private' && data.visibility !== 'guild') {
      throw new MemberRequestError(400, 'Invalid build visibility');
    }
    result.visibility = data.visibility;
  }
  if ('tags' in data) {
    if (!Array.isArray(data.tags) || data.tags.length > 50) throw new MemberRequestError(400, 'Invalid build tags');
    result.tags = data.tags.map(tag => text(tag, 100));
  }
  for (const key of ['skills', 'augments', 'equipment', 'stats'] as const) {
    if (!(key in data)) continue;
    const value = data[key];
    const array = key === 'skills' || key === 'augments';
    if (value === null || typeof value !== 'object' || Array.isArray(value) !== array
      || (array && (!Array.isArray(value) || !value.every(item => item && typeof item === 'object' && !Array.isArray(item))))) {
      throw new MemberRequestError(400, 'Invalid build configuration');
    }
    const serialized = JSON.stringify(value);
    if (!serialized || serialized.length > 100000 || serialized.includes('\\u0000')) {
      throw new MemberRequestError(400, 'Build configuration is too large or invalid');
    }
    result[key] = JSON.parse(serialized) as Prisma.InputJsonValue;
  }
  return result;
}

async function requireGroup(tx: Prisma.TransactionClient, userId: string, groupId: string | null, guildOnly = false) {
  if (!groupId) return;
  const membership = await tx.group_members.findUnique({ where: { group_id_user_id: { group_id: groupId, user_id: userId } } });
  if (!membership || !(guildOnly ? groupRoles : [...groupRoles, 'trial']).includes(membership.role)) {
    throw new MemberRequestError(403, 'Builds require eligible group membership');
  }
}

async function visibleBuild(tx: Prisma.TransactionClient, userId: string | null, id: string) {
  const build = await tx.builds.findUnique({ where: { id } });
  if (!build) throw new MemberRequestError(404, 'Build not found');
  if (build.visibility === 'public' || build.created_by === userId) return build;
  if (build.visibility === 'guild' && build.group_id && userId) {
    const membership = await tx.group_members.findUnique({ where: { group_id_user_id: { group_id: build.group_id, user_id: userId } } });
    if (membership && groupRoles.includes(membership.role)) return build;
  }
  throw new MemberRequestError(404, 'Build not found');
}

function buildData(build: builds) {
  return {
    name: build.name, description: build.description, primary_archetype: build.primary_archetype,
    secondary_archetype: build.secondary_archetype, skills: build.skills ?? [], augments: build.augments ?? [],
    equipment: build.equipment ?? {}, stats: build.stats ?? {}, tags: build.tags, role: build.role,
  };
}

export async function readStandaloneBuilds(userId: string | null, groupId: string | null, commentsFor: string | null) {
  if (groupId !== null) memberId(groupId);
  if (commentsFor !== null) memberId(commentsFor);
  return getPrisma().$transaction(async tx => {
    if (commentsFor) {
      await visibleBuild(tx, userId, commentsFor);
      const comments = await tx.build_comments.findMany({ where: { build_id: commentsFor },
        include: { users: { select: { display_name: true } } }, orderBy: [{ created_at: 'asc' }, { id: 'asc' }] });
      return { comments: comments.map(({ users, ...comment }) => ({ ...comment, user: users })) };
    }
    const visible: Prisma.buildsWhereInput[] = [{ visibility: 'public' }];
    if (userId) {
      visible.push({ created_by: userId });
      if (groupId) {
        const membership = await tx.group_members.findUnique({ where: { group_id_user_id: { group_id: groupId, user_id: userId } } });
        if (membership && groupRoles.includes(membership.role)) visible.push({ visibility: 'guild', group_id: groupId });
      }
    }
    const records = await tx.builds.findMany({ where: { OR: visible },
      include: { users: { select: { display_name: true } }, build_likes: { where: userId ? { user_id: userId } : { id: { in: [] } }, select: { id: true } } },
      orderBy: [{ likes_count: 'desc' }, { id: 'asc' }], take: 100 });
    return { current_user_id: userId, builds: records.map(({ users, build_likes, ...build }) => ({
      ...build, creator: users, is_liked: build_likes.length > 0,
    })) };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}

export async function mutateStandaloneBuild(userId: string, input: unknown) {
  const body = memberObject(input);
  const action = body.action;
  if (!['create', 'update', 'delete', 'copy', 'like', 'unlike', 'add_comment'].includes(String(action))) {
    throw new MemberRequestError(400, 'Unsupported action');
  }
  return getPrisma().$transaction(async tx => {
    if (action === 'create') {
      const groupId = body.group_id === null ? null : memberId(body.group_id);
      const data = fields(body.data, true);
      if (data.visibility === 'guild' && !groupId) throw new MemberRequestError(400, 'Group visibility requires a group');
      await requireGroup(tx, userId, groupId, data.visibility === 'guild');
      const build = await tx.builds.create({ data: {
        ...data, name: text(data.name, 100), primary_archetype: text(data.primary_archetype, 50), created_by: userId, group_id: groupId,
      } });
      return { build };
    }
    const id = memberId(action === 'add_comment' ? body.build_id : body.id);
    await tx.$queryRaw(Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`build:${id}`}, 0))`);
    const original = await visibleBuild(tx, userId, id);
    if (action === 'update' || action === 'delete') {
      if (original.created_by !== userId) throw new MemberRequestError(403, 'Only the creator can change this build');
      if (action === 'delete') await tx.builds.delete({ where: { id } });
      else {
        const data = fields(body.data, false);
        if (data.visibility === 'guild') {
          if (!original.group_id) throw new MemberRequestError(400, 'Group visibility requires a group');
          await requireGroup(tx, userId, original.group_id, true);
        }
        await tx.builds.update({ where: { id }, data: { ...data, updated_at: new Date() } });
      }
      return { success: true };
    }
    if (action === 'copy') {
      const groupId = body.group_id === null ? null : memberId(body.group_id);
      await requireGroup(tx, userId, groupId);
      const build = await tx.builds.create({ data: { ...buildData(original), name: `${original.name.slice(0, 93)} (Copy)`,
        created_by: userId, group_id: groupId, visibility: 'private' } });
      await tx.builds.update({ where: { id }, data: { copies_count: (original.copies_count ?? 0) + 1 } });
      return { build };
    }
    if (action === 'add_comment') {
      const content = text(body.content, 10000);
      const parentId = body.parent_id == null ? null : memberId(body.parent_id);
      if (parentId && !await tx.build_comments.findFirst({ where: { id: parentId, build_id: id } })) {
        throw new MemberRequestError(400, 'Comment parent must belong to this build');
      }
      await tx.build_comments.create({ data: { build_id: id, user_id: userId, content, parent_id: parentId } });
      return { success: true };
    }
    if (action === 'like') {
      await tx.build_likes.createMany({ data: [{ build_id: id, user_id: userId }], skipDuplicates: true });
    } else await tx.build_likes.deleteMany({ where: { build_id: id, user_id: userId } });
    const count = await tx.build_likes.count({ where: { build_id: id } });
    await tx.builds.update({ where: { id }, data: { likes_count: count } });
    return { success: true };
  }, { timeout: 15000 });
}
