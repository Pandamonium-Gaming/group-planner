import { NextRequest, NextResponse } from 'next/server';
import { getDataBackend } from '@/server/data/backend';
import { MemberRequestError } from '@/server/groups/member-request';
import {
  submitLegacyRecruitmentApplication,
  submitStandaloneRecruitmentApplication,
} from '@/server/groups/public-service';

const MAX_BODY_BYTES = 32 * 1024;

export async function POST(request: NextRequest) {
  const contentLength = Number(request.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    return NextResponse.json({ error: 'Application is too large' }, { status: 413 });
  }

  try {
    const input: unknown = await request.json();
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
