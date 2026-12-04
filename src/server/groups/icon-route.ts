import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { MemberRequestError, memberId } from './member-request';
import { getStandaloneGroupIcon, putStandaloneGroupIcon } from './icon-service';
import { MAX_GROUP_ICON_BYTES, validateGroupIcon } from './icon-validation';
import { getRequestUser } from '@/server/auth/request-user';
import { getGroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';

const MAX_REQUEST_BYTES = MAX_GROUP_ICON_BYTES + 64 * 1024;

function getSupabaseAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Server missing Supabase service credentials');
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function readMultipartForm(request: NextRequest) {
  const contentType = request.headers.get('content-type');
  const reader = request.body?.getReader();
  if (!contentType?.toLowerCase().startsWith('multipart/form-data;') || !reader) {
    throw new MemberRequestError(400, 'Invalid multipart upload');
  }

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > MAX_REQUEST_BYTES) {
      await reader.cancel();
      throw new MemberRequestError(413, 'Group icons must be no larger than 5 MB');
    }
    chunks.push(value);
  }
  return new Request(request.url, {
    method: 'POST',
    headers: { 'content-type': contentType },
    body: Buffer.concat(chunks),
  }).formData();
}

function failureResponse(error: unknown) {
  if (error instanceof MemberRequestError) {
    return NextResponse.json({ error: error.message }, { status: error.status });
  }
  console.error('[group-icon] Standalone storage request failed:', error);
  return NextResponse.json({ error: 'Group icon request failed' }, { status: 500 });
}

export async function standaloneGroupIconUpload(request: NextRequest) {
  try {
    const user = await getRequestUser(request);
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const contentLength = Number(request.headers.get('content-length'));
    if (Number.isFinite(contentLength) && contentLength > MAX_REQUEST_BYTES) {
      return NextResponse.json({ error: 'Group icons must be no larger than 5 MB' }, { status: 413 });
    }

    let form: FormData;
    try {
      form = await readMultipartForm(request);
    } catch (error) {
      if (error instanceof MemberRequestError) {
        return NextResponse.json({ error: error.message }, { status: error.status });
      }
      return NextResponse.json({ error: 'Invalid multipart upload' }, { status: 400 });
    }
    const groupId = form.get('group_id');
    const file = form.get('file');
    if (typeof groupId !== 'string' || !(file instanceof File)) {
      return NextResponse.json({ error: 'Missing group_id or file' }, { status: 400 });
    }
    if (file.size > MAX_GROUP_ICON_BYTES) {
      return NextResponse.json({ error: 'Group icons must be no larger than 5 MB' }, { status: 413 });
    }
    return NextResponse.json(await putStandaloneGroupIcon(
      user.id,
      groupId,
      Buffer.from(await file.arrayBuffer()),
      file.type,
    ));
  } catch (error) {
    return failureResponse(error);
  }
}

export async function legacyGroupIconUpload(request: NextRequest) {
  try {
    const user = await getRequestUser(request);
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const contentLength = Number(request.headers.get('content-length'));
    if (Number.isFinite(contentLength) && contentLength > MAX_REQUEST_BYTES) {
      return NextResponse.json({ error: 'Group icons must be no larger than 5 MB' }, { status: 413 });
    }

    let form: FormData;
    try {
      form = await readMultipartForm(request);
    } catch (error) {
      if (error instanceof MemberRequestError) {
        return NextResponse.json({ error: error.message }, { status: error.status });
      }
      return NextResponse.json({ error: 'Invalid multipart upload' }, { status: 400 });
    }

    const rawGroupId = form.get('group_id');
    const file = form.get('file');
    if (typeof rawGroupId !== 'string' || !(file instanceof File)) {
      return NextResponse.json({ error: 'Missing group_id or file' }, { status: 400 });
    }
    const groupId = memberId(rawGroupId);
    if (file.size > MAX_GROUP_ICON_BYTES) {
      return NextResponse.json({ error: 'Group icons must be no larger than 5 MB' }, { status: 413 });
    }

    const bytes = Buffer.from(await file.arrayBuffer());
    validateGroupIcon(bytes, file.type);

    const permissions = await getGroupPermissionsSnapshot(groupId, [user.id]);
    if (!permissions?.permissions.includes('settings_edit')) {
      throw new MemberRequestError(403, 'Forbidden');
    }

    const supabase = getSupabaseAdmin();
    const bucket = process.env.NEXT_PUBLIC_GUILD_ICON_BUCKET || 'aoc-guild-icons';
    const path = `${groupId}/icon/${crypto.randomUUID()}`;
    const { error: uploadError } = await supabase.storage.from(bucket).upload(path, bytes, {
      contentType: file.type,
      upsert: false,
    });
    if (uploadError) throw new Error(`Failed to upload group icon: ${uploadError.message}`);

    const { data } = supabase.storage.from(bucket).getPublicUrl(path);
    if (!data.publicUrl) throw new Error('Could not create public group icon URL');
    const { data: updatedGroup, error: updateError } = await supabase.from('groups')
      .update({ group_icon_url: data.publicUrl })
      .eq('id', groupId)
      .select('id')
      .maybeSingle();
    if (updateError || !updatedGroup) {
      const { error: cleanupError } = await supabase.storage.from(bucket).remove([path]);
      if (cleanupError) console.error('[group-icon] Failed to remove an unreferenced upload:', cleanupError);
      if (updateError) throw new Error(`Failed to update group icon URL: ${updateError.message}`);
      throw new MemberRequestError(404, 'Group not found');
    }
    return NextResponse.json({ success: true, url: data.publicUrl });
  } catch (error) {
    if (error instanceof MemberRequestError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('[group-icon] Legacy storage request failed:', error);
    return NextResponse.json({ error: 'Group icon request failed' }, { status: 500 });
  }
}

export async function standaloneGroupIconRead(request: NextRequest) {
  try {
    const groupId = request.nextUrl.searchParams.get('group_id');
    const version = request.nextUrl.searchParams.get('v');
    if (!groupId || !version) return NextResponse.json({ error: 'Missing group_id or version' }, { status: 400 });
    const icon = await getStandaloneGroupIcon(groupId, version);
    return new NextResponse(new Uint8Array(icon.body), {
      headers: {
        'Content-Type': icon.contentType,
        'Cache-Control': 'public, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (error) {
    if (error instanceof MemberRequestError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('[group-icon] Standalone icon read failed:', error);
    return NextResponse.json({ error: 'Group icon request failed' }, { status: 500 });
  }
}
