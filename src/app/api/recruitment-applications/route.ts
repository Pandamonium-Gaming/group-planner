import { TextDecoder } from 'node:util';
import { NextRequest, NextResponse } from 'next/server';
import { getDataBackend } from '@/server/data/backend';
import { MemberRequestError } from '@/server/groups/member-request';
import {
  submitLegacyRecruitmentApplication,
  submitStandaloneRecruitmentApplication,
} from '@/server/groups/public-service';

const MAX_BODY_BYTES = 32 * 1024;

async function readBodyWithinLimit(request: Request): Promise<string | null> {
  const reader = request.body?.getReader();
  if (!reader) return '';

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_BODY_BYTES) {
        try {
          await reader.cancel();
        } catch (error) {
          console.error('[recruitment-applications] Failed to cancel oversized request body:', error);
        }
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const body = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(body);
}

export async function POST(request: NextRequest) {
  const contentLength = Number(request.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    return NextResponse.json({ error: 'Application is too large' }, { status: 413 });
  }

  try {
    const body = await readBodyWithinLimit(request);
    if (body === null) {
      return NextResponse.json({ error: 'Application is too large' }, { status: 413 });
    }
    const input: unknown = JSON.parse(body);
    const result = getDataBackend() === 'postgres'
      ? await submitStandaloneRecruitmentApplication(input)
      : await submitLegacyRecruitmentApplication(input);
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    if (error instanceof MemberRequestError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    if (error instanceof SyntaxError) {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
    }
    console.error('[recruitment-applications] Standalone submission failed:', error);
    return NextResponse.json({ error: 'Failed to submit application' }, { status: 500 });
  }
}
