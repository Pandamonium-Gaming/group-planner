import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { getPrisma } from '../../src/server/data/prisma.ts';
import {
  mutateStandaloneGuildBank,
  readStandaloneGuildBank,
} from '../../src/server/groups/guild-bank-service.ts';
import { MemberRequestError } from '../../src/server/groups/member-request.ts';

const connectionString = process.env.GP_STANDALONE_TEST_DATABASE_URL;

test('standalone guild bank enforces permissions, minimum roles and atomic transactions', { skip: !connectionString }, async () => {
  if (!connectionString) throw new Error('Standalone test database is required');
  const url = new URL(connectionString);
  assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname));
  assert.ok(['/group_planner_rehearsal_validation', '/group_planner_bank_scope_reconcile_20261201'].includes(url.pathname));
  assert.equal(url.search, '');
  assert.equal(url.hash, '');
  process.env.APP_DATABASE_URL = connectionString;
  process.env.APP_DATA_BACKEND = 'postgres';
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;

  const database = getPrisma();
  const groupId = randomUUID();
  const outsiderId = randomUUID();
  const memberId = randomUUID();
  const officerId = randomUUID();
  const adminId = randomUUID();
  const memberCharacterId = randomUUID();
  const resourceId = randomUUID();
  try {
    await database.public_users.createMany({ data: [outsiderId, memberId, officerId, adminId].map((id, index) => ({
      id, discord_id: randomUUID().replace(/\D/g, '').padEnd(20, String(index + 1)).slice(0, 20),
      display_name: `Bank fixture ${index}`,
    })) });
    await database.groups.create({ data: {
      id: groupId, slug: `bank-${groupId}`, name: 'Guild bank test group',
    } });
    await database.group_members.createMany({ data: [
      { group_id: groupId, user_id: memberId, role: 'member' },
      { group_id: groupId, user_id: officerId, role: 'officer' },
      { group_id: groupId, user_id: adminId, role: 'admin' },
    ] });
    await database.members.create({ data: {
      id: memberCharacterId, group_id: groupId, user_id: memberId,
      name: 'Bank fixture character', game_slug: 'aoc',
    } });
    await database.resource_catalog.create({ data: {
      id: resourceId, name: `Bank fixture resource ${resourceId}`, category: 'raw_material',
    } });
    await database.guild_banks.create({ data: {
      group_id: groupId, name: 'Test Treasury', deposit_min_role: 'member', withdraw_min_role: 'officer',
    } });
    await database.bank_inventory.create({ data: {
      bank_id: (await database.guild_banks.findUniqueOrThrow({ where: { group_id_game_slug: { group_id: groupId, game_slug: 'aoc' } } })).id,
      resource_id: resourceId, quantity: 10,
    } });

    const wowBank = await mutateStandaloneGuildBank(adminId, {
      action: 'initialize_bank', group_id: groupId, game_slug: 'wowforever',
    });
    assert.ok('bank' in wowBank && wowBank.bank);
    const wowResource = await database.resource_catalog.findFirstOrThrow({
      where: { game_slug: 'wowforever', name: 'Runecloth' },
    });
    await mutateStandaloneGuildBank(memberId, {
      action: 'deposit', group_id: groupId, game_slug: 'wowforever',
      resource_id: wowResource.id, quantity: 3,
    });
    await mutateStandaloneGuildBank(officerId, {
      action: 'adjust_gold', group_id: groupId, game_slug: 'wowforever', amount: 123456,
    });
    const wowRead = await readStandaloneGuildBank(adminId, groupId, 'wowforever');
    assert.equal(wowRead.bank?.gold_balance, 123456);
    assert.equal(wowRead.inventory[0].quantity, 3);
    assert.ok(wowRead.resourceCatalog.every(resource => resource.game_slug === 'wowforever'));
    await assert.rejects(mutateStandaloneGuildBank(officerId, {
      action: 'adjust_gold', group_id: groupId, game_slug: 'wowforever',
      amount: 100, notes: 'x'.repeat(1001),
    }), error => error instanceof MemberRequestError && error.status === 400);
    assert.equal((await readStandaloneGuildBank(adminId, groupId, 'wowforever')).bank?.gold_balance, 123456);
    await assert.rejects(mutateStandaloneGuildBank(memberId, {
      action: 'deposit', group_id: groupId, game_slug: 'wowforever', resource_id: resourceId, quantity: 1,
    }), error => error instanceof MemberRequestError && error.status === 404);
    if (url.pathname === '/group_planner_bank_scope_reconcile_20261201') {
      await database.$executeRaw`ALTER TABLE public.bank_transactions ADD CONSTRAINT bank_reconcile_test_audit_failure CHECK (notes IS DISTINCT FROM 'reconcile-reject-audit')`;
      try {
        await assert.rejects(mutateStandaloneGuildBank(memberId, {
          action: 'deposit', group_id: groupId, game_slug: 'wowforever', resource_id: wowResource.id,
          quantity: 2, notes: 'reconcile-reject-audit',
        }));
        const afterFailure = await readStandaloneGuildBank(adminId, groupId, 'wowforever');
        assert.equal(afterFailure.inventory[0].quantity, 3);
        assert.equal(afterFailure.transactions.length, wowRead.transactions.length);
      } finally {
        await database.$executeRaw`ALTER TABLE public.bank_transactions DROP CONSTRAINT bank_reconcile_test_audit_failure`;
      }
    }
    await assert.rejects(mutateStandaloneGuildBank(memberId, {
      action: 'create_request', group_id: groupId, game_slug: 'wowforever', resource_id: wowResource.id,
      quantity: 1, character_id: memberCharacterId,
    }), error => error instanceof MemberRequestError && error.status === 404);
    assert.equal((await readStandaloneGuildBank(adminId, groupId)).bank?.gold_balance, 0);

    await assert.rejects(readStandaloneGuildBank(outsiderId, groupId),
      error => error instanceof MemberRequestError && error.status === 403);
    const memberRead = await readStandaloneGuildBank(memberId, groupId);
    assert.equal(memberRead.bank?.name, 'Test Treasury');
    assert.equal(memberRead.inventory[0].quantity, 10);
    assert.equal(memberRead.transactions.length, 0);

    await mutateStandaloneGuildBank(memberId, {
      action: 'deposit', group_id: groupId, resource_id: resourceId, quantity: 5, notes: 'Member deposit',
    });
    await assert.rejects(mutateStandaloneGuildBank(memberId, {
      action: 'withdraw', group_id: groupId, resource_id: resourceId, quantity: 1,
    }), error => error instanceof MemberRequestError && error.status === 403);
    await assert.rejects(mutateStandaloneGuildBank(memberId, {
      action: 'deposit', group_id: groupId, resource_id: resourceId, quantity: 0,
    }), error => error instanceof MemberRequestError && error.status === 400);
    await assert.rejects(mutateStandaloneGuildBank(memberId, {
      action: 'deposit', group_id: groupId, resource_id: randomUUID(), quantity: 1,
    }), error => error instanceof MemberRequestError && error.status === 404);
    await assert.rejects(mutateStandaloneGuildBank(memberId, {
      action: 'create_request', group_id: groupId, resource_id: resourceId, quantity: 1,
      character_id: randomUUID(),
    }), error => error instanceof MemberRequestError && error.status === 404);

    await mutateStandaloneGuildBank(officerId, {
      action: 'withdraw', group_id: groupId, resource_id: resourceId, quantity: 2,
    });
    const concurrentWithdrawals = await Promise.allSettled([
      mutateStandaloneGuildBank(officerId, {
        action: 'withdraw', group_id: groupId, resource_id: resourceId, quantity: 7,
      }),
      mutateStandaloneGuildBank(officerId, {
        action: 'withdraw', group_id: groupId, resource_id: resourceId, quantity: 7,
      }),
    ]);
    assert.equal(concurrentWithdrawals.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(concurrentWithdrawals.filter(result => result.status === 'rejected'
      && result.reason instanceof MemberRequestError && result.reason.status === 400).length, 1);

    await mutateStandaloneGuildBank(officerId, {
      action: 'adjust_gold', group_id: groupId, amount: 100,
    });
    await mutateStandaloneGuildBank(officerId, {
      action: 'adjust_gold', group_id: groupId, amount: -25,
    });
    await assert.rejects(mutateStandaloneGuildBank(officerId, {
      action: 'adjust_gold', group_id: groupId, amount: -1000,
    }), error => error instanceof MemberRequestError && error.status === 400);
    assert.equal(Number((await database.guild_banks.findUniqueOrThrow({ where: { group_id_game_slug: { group_id: groupId, game_slug: 'aoc' } } })).gold_balance), 75);

    await mutateStandaloneGuildBank(memberId, {
      action: 'create_request', group_id: groupId, resource_id: resourceId, quantity: 2,
      character_id: memberCharacterId, reason: 'Crafting materials',
    });
    const ownRequests = await readStandaloneGuildBank(memberId, groupId);
    assert.equal(ownRequests.requests.length, 1);
    assert.equal(ownRequests.requests[0].requested_by, memberId);
    await assert.rejects(mutateStandaloneGuildBank(memberId, {
      action: 'approve_request', group_id: groupId, request_id: ownRequests.requests[0].id,
    }), error => error instanceof MemberRequestError && error.status === 403);
    await mutateStandaloneGuildBank(officerId, {
      action: 'approve_request', group_id: groupId, request_id: ownRequests.requests[0].id,
    });
    await mutateStandaloneGuildBank(officerId, {
      action: 'fulfill_request', group_id: groupId, request_id: ownRequests.requests[0].id,
    });
    const adminRead = await readStandaloneGuildBank(adminId, groupId);
    assert.equal(adminRead.requests.length, 0);
    assert.equal(adminRead.transactions.length, 6);
    assert.equal(adminRead.bank?.gold_balance, 75);
    assert.equal((await database.bank_inventory.findUniqueOrThrow({
      where: { bank_id_resource_id: { bank_id: adminRead.bank!.id, resource_id: resourceId } },
    })).quantity, 4);
    assert.equal((await database.resource_requests.findUniqueOrThrow({
      where: { id: ownRequests.requests[0].id },
    })).status, 'fulfilled');
  } finally {
    await database.groups.deleteMany({ where: { id: groupId } });
    await database.resource_catalog.deleteMany({ where: { id: resourceId } });
    await database.public_users.deleteMany({ where: { id: { in: [outsiderId, memberId, officerId, adminId] } } });
  }
});
