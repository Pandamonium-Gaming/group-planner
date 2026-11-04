import { NextRequest, NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { auth } from '@/auth';
import { PERMISSIONS, DEFAULT_ROLE_PERMISSIONS } from '@/lib/permissions';
import { getPrisma } from '@/server/data/prisma';
import { groupLock, memberId, memberObject, MemberRequestError } from '@/server/groups/member-request';
import { permissionOverrideSelect } from './override-contract';

export async function standaloneOverrideRequest(request: NextRequest, mutation = false) {
  try {
    const userId = (await auth())?.user?.id;
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    let input: unknown;
    if (mutation) {
      try { input = await request.json(); } catch { throw new MemberRequestError(400, 'Invalid JSON body'); }
    }
    const body = mutation ? memberObject(input) : null;
    const groupId = memberId(body ? body.groupId : request.nextUrl.searchParams.get('group_id'));
    const result = await getPrisma().$transaction(async tx => {
      if (mutation) await groupLock(tx, groupId, userId);
      const membership = await tx.group_members.findUnique({ where: { group_id_user_id: { group_id: groupId, user_id: userId } } });
      if (!membership || membership.role === 'pending' || (mutation && membership.role !== 'admin')) throw new MemberRequestError(403, 'Forbidden');
      if (!body) return { permissions: await tx.group_permission_overrides.findMany({
        where: { group_id: groupId }, orderBy: { role: 'asc' }, select: permissionOverrideSelect,
      }) };
      const roles = memberObject(body.rolePermissions);
      if (!Object.keys(roles).length) throw new MemberRequestError(400, 'Invalid permission roles');
      let saved = 0;
      for (const [role, values] of Object.entries(roles)) {
        if (role !== 'admin' && role !== 'pending' && role !== 'officer' && role !== 'member' && role !== 'trial') throw new MemberRequestError(400, 'Invalid permission role');
        const fields = memberObject(values);
        if (Object.entries(fields).some(([key, value]) => !Object.hasOwn(PERMISSIONS, key) || typeof value !== 'boolean')) throw new MemberRequestError(400, 'Invalid permission fields');
        if (role === 'admin' || role === 'pending') {
          if (Object.entries(fields).some(([key, value]) => value !== DEFAULT_ROLE_PERMISSIONS[role].has(key))) throw new MemberRequestError(400, 'Admin and pending permissions are immutable');
          continue;
        }
        const changes: Prisma.group_permission_overridesUncheckedUpdateInput = {};
        for (const [field, value] of Object.entries(fields)) Object.assign(changes, { [field]: value });
        const create: Prisma.group_permission_overridesUncheckedCreateInput = { group_id: groupId, role };
        Object.assign(create, Object.fromEntries(Object.keys(PERMISSIONS).map(key =>
          [key, DEFAULT_ROLE_PERMISSIONS[role].has(key)])), fields);
        await tx.group_permission_overrides.upsert({ where: { group_id_role: { group_id: groupId, role } },
          create, update: { ...changes, updated_at: new Date() } });
        saved++;
      }
      return { success: true, saved };
    });
    return NextResponse.json(result);
  } catch (error) {
    console.error('[permissions] Standalone override request failed:', error);
    return NextResponse.json({ error: error instanceof MemberRequestError ? error.message : 'Permission request failed' },
      { status: error instanceof MemberRequestError ? error.status : 500 });
  }
}
