import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { MemberRequestError } from './member-request';
import { getStandaloneGroupIcon, putStandaloneGroupIcon } from './icon-service';

const MAX_REQUEST_BYTES = 5 * 1024 * 1024 + 64 * 1024;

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
    const userId = (await auth())?.user?.id;
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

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
    if (file.size > 5 * 1024 * 1024) {
      return NextResponse.json({ error: 'Group icons must be no larger than 5 MB' }, { status: 413 });
    }
    return NextResponse.json(await putStandaloneGroupIcon(
      userId,
      groupId,
      Buffer.from(await file.arrayBuffer()),
      file.type,
    ));
  } catch (error) {
    return failureResponse(error);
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
