import { NextRequest, NextResponse } from 'next/server';
import { findOrCreateUserProfileById, updateUserProfileById, type UserProfileUpdate } from '@/server/users/user-profile-repository';
import { getRequestUser } from '@/server/auth/request-user';

export async function GET(request: NextRequest) {
  try {
    const user = await getRequestUser(request);
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const profile = await findOrCreateUserProfileById(user.id, {
      discordId: user.discordId,
      discordUsername: user.discordUsername,
      discordAvatar: user.discordAvatar,
      displayName: user.displayName,
      timezone: 'UTC',
    });

    if (!profile) {
      return NextResponse.json({ error: 'Profile not found' }, { status: 404 });
    }

    return NextResponse.json({ profile });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Server error' },
      { status: 500 }
    );
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const user = await getRequestUser(request);
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = (await request.json()) as {
      timezone?: string;
      display_name?: string | null;
    };
    if (body.display_name !== undefined && body.display_name !== null &&
      (typeof body.display_name !== 'string' || body.display_name.trim().length > 100 ||
        /[\u0000-\u001f]/.test(body.display_name))) {
      return NextResponse.json({ error: 'Display name must be at most 100 characters without control characters' }, { status: 400 });
    }

    const updatePayload: UserProfileUpdate = {};

    if (typeof body.timezone === 'string') {
      updatePayload.timezone = body.timezone;
    }

    if (body.display_name !== undefined) {
      updatePayload.display_name = body.display_name?.trim() || null;
    }

    if (Object.keys(updatePayload).length === 0) {
      return NextResponse.json({ error: 'No updates provided' }, { status: 400 });
    }

    const existing = await findOrCreateUserProfileById(user.id, {
      discordId: user.discordId,
      discordUsername: user.discordUsername,
      discordAvatar: user.discordAvatar,
      displayName: user.displayName,
    });
    if (!existing) return NextResponse.json({ error: 'Profile not found' }, { status: 404 });
    const profile = await updateUserProfileById(user.id, updatePayload);

    return NextResponse.json({ profile });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Server error' },
      { status: 500 }
    );
  }
}
