import type { Prisma } from '@prisma/client';
import { getCurrentMonthKey, getSubscriberMonthInfo } from '@/games/starcitizen/config/subscriber-ships';
import shipsData from '@/config/games/star-citizen-ships.json';
import { MemberRequestError } from './member-request';

export function subscriberTier(value: unknown): 'centurion' | 'imperator' | null {
  if (value !== null && value !== 'centurion' && value !== 'imperator') {
    throw new MemberRequestError(400, 'Invalid subscriber tier');
  }
  return value;
}

export function subscriberFields(input: Record<string, unknown>, storedMonth: string | null = null) {
  const fields: { subscriber_tier?: 'centurion' | 'imperator' | null; subscriber_since?: Date | null } = {};
  if ('subscriber_tier' in input) fields.subscriber_tier = subscriberTier(input.subscriber_tier);
  if ('subscriber_since' in input) {
    const value = input.subscriber_since;
    if (value === null) fields.subscriber_since = null;
    else {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
        || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) {
        throw new MemberRequestError(400, 'Invalid subscriber start date');
      }
      fields.subscriber_since = new Date(value);
    }
  }
  if ('subscriber_ships_month' in input && input.subscriber_ships_month !== storedMonth) {
    throw new MemberRequestError(400, 'Subscriber sync month is managed by the server');
  }
  return fields;
}

export async function syncStandaloneSubscriberShips(tx: Prisma.TransactionClient, characterId: string, tierValue: unknown) {
  const tier = subscriberTier(tierValue);
  const month = getCurrentMonthKey();
  const promotion = tier ? getSubscriberMonthInfo(month) : null;
  if (tier && !promotion) {
    throw new MemberRequestError(409, `Subscriber ship data is unavailable for ${month}; no changes were saved`);
  }
  const expected = [...new Set(tier && promotion ? promotion[tier] : [])];
  if (expected.some(id => !shipsData.ships.some(ship => ship.id === id))) {
    throw new MemberRequestError(409, 'Subscriber promotion contains an unknown ship; no changes were saved');
  }
  await tx.character_ships.deleteMany({ where: { character_id: characterId, ownership_type: 'subscriber', ship_id: { notIn: expected } } });
  for (const shipId of expected) {
    const data = { notes: `${tier} subscriber perk (${month})` };
    await tx.character_ships.upsert({
      where: { character_id_ship_id_ownership_type: { character_id: characterId, ship_id: shipId, ownership_type: 'subscriber' } },
      create: { character_id: characterId, ship_id: shipId, ownership_type: 'subscriber', ...data }, update: data,
    });
  }
  const syncedMonth = tier ? month : null;
  await tx.members.update({ where: { id: characterId }, data: { subscriber_ships_month: syncedMonth } });
  return { subscriber_ships_month: syncedMonth };
}
