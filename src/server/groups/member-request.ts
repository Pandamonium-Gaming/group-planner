import { Prisma } from '@prisma/client';

export class MemberRequestError extends Error {
  constructor(public readonly status: number, message: string, public readonly code?: string) { super(message); }
}

export function memberObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new MemberRequestError(400, 'Expected an object');
  return value as Record<string, unknown>;
}

export function memberId(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    throw new MemberRequestError(400, 'Expected a UUID');
  }
  return value;
}

export async function groupLock(tx: Prisma.TransactionClient, groupId: string, userId: string | null) {
  await tx.$queryRaw(Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`group:${groupId}`}, 0))`);
  // Imported audit triggers read this transaction-local actor, never a request-supplied identity.
  await tx.$queryRaw(Prisma.sql`SELECT set_config('request.jwt.claim.sub', ${userId ?? ''}, true)`);
}
