import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Client } from 'pg';

const connectionString = process.env.GP_STANDALONE_TEST_DATABASE_URL;

test('legacy bank RPC enforces scope, roles and atomic audit writes', { skip: !connectionString }, async () => {
  if (!connectionString) throw new Error('Local bank test database is required');
  const url = new URL(connectionString);
  assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname));
  assert.equal(url.port, '55439');
  assert.ok(['/group_planner_bank_scope_reconcile_20261201',
    '/group_planner_bank_snapshot_rpc_reconcile_20261201'].includes(url.pathname));
  assert.equal(url.search, '');
  assert.equal(url.hash, '');
  const client = new Client({ connectionString });
  await client.connect();
  const group = randomUUID();
  const member = randomUUID();
  const officer = randomUUID();
  const aocBank = randomUUID();
  const wowBank = randomUUID();
  const resource = randomUUID();
  const wowResource = randomUUID();
  const request = randomUUID();
  const call = (bank: string, actor: string, action: string, resourceId: string | null = null,
    quantity: number | null = null, amount: number | null = null, notes: string | null = null, requestId: string | null = null) =>
    client.query('SELECT public.server_apply_bank_transaction($1, $2, $3, $4, $5, $6, $7, $8) AS result',
      [bank, actor, action, resourceId, quantity, amount, notes, requestId]);
  const reject = async (operation: () => Promise<unknown>, code: string) => {
    await client.query('SAVEPOINT expected_failure');
    try { await assert.rejects(operation, (error: { code?: string }) => error.code === code); }
    finally { await client.query('ROLLBACK TO SAVEPOINT expected_failure'); }
  };
  try {
    await client.query('BEGIN');
    await client.query('GRANT USAGE ON SCHEMA public TO service_role, authenticated');
    await client.query(`GRANT INSERT, UPDATE, DELETE ON public.guild_banks, public.bank_inventory,
      public.bank_transactions, public.resource_requests TO authenticated`);
    await client.query('GRANT INSERT (group_id, game_slug), UPDATE (name) ON public.guild_banks TO authenticated');
    await client.query('GRANT EXECUTE ON FUNCTION public.apply_bank_gold_transaction(uuid, bigint, text) TO authenticated');
    await client.query('GRANT EXECUTE ON FUNCTION public.apply_bank_resource_transaction(uuid, uuid, integer, text, text) TO authenticated');
    const migration = await readFile(new URL('../../supabase/migrations/028_server_atomic_bank_operations.sql', import.meta.url), 'utf8');
    await client.query(migration.replace(/^BEGIN;\s*/, '').replace(/\s*COMMIT;\s*$/, ''));
    const legacyGrants = await client.query(`SELECT
      has_table_privilege('authenticated', 'public.bank_inventory', 'insert') AS inventory_write,
      has_table_privilege('authenticated', 'public.bank_transactions', 'insert') AS audit_write,
      has_table_privilege('authenticated', 'public.resource_requests', 'update') AS request_write,
      has_column_privilege('authenticated', 'public.guild_banks', 'game_slug', 'insert') AS bank_insert,
      has_column_privilege('authenticated', 'public.guild_banks', 'name', 'update') AS bank_update,
      has_function_privilege('authenticated', 'public.apply_bank_gold_transaction(uuid,bigint,text)', 'execute') AS old_gold,
      has_function_privilege('authenticated', 'public.apply_bank_resource_transaction(uuid,uuid,integer,text,text)', 'execute') AS old_resource`);
    assert.deepEqual(legacyGrants.rows[0], {
      inventory_write: false, audit_write: false, request_write: false, bank_insert: false,
      bank_update: false, old_gold: false, old_resource: false,
    });
    await client.query(`INSERT INTO public.users (id, discord_id, display_name) VALUES
      ($1, $2, 'Bank member'), ($3, $4, 'Bank officer')`,
    [member, randomUUID(), officer, randomUUID()]);
    await client.query("INSERT INTO public.groups(id, slug, name) VALUES ($1, $2, 'Bank fixture')", [group, group]);
    await client.query(`INSERT INTO public.group_members(group_id, user_id, role) VALUES
      ($1, $2, 'member'), ($1, $3, 'officer')`, [group, member, officer]);
    await client.query(`INSERT INTO public.guild_banks(id, group_id, game_slug) VALUES
      ($1, $3, 'aoc'), ($2, $3, 'wowforever')`, [aocBank, wowBank, group]);
    await client.query(`INSERT INTO public.resource_catalog(id, name, category, game_slug) VALUES
      ($1, $3, 'raw_material', 'aoc'), ($2, $4, 'raw_material', 'wowforever')`,
    [resource, wowResource, resource, wowResource]);
    const privileges = await client.query(`SELECT
      has_function_privilege('authenticated', 'public.server_apply_bank_transaction(uuid,uuid,text,uuid,integer,bigint,text,uuid)', 'execute') AS authenticated,
      has_function_privilege('anon', 'public.server_apply_bank_transaction(uuid,uuid,text,uuid,integer,bigint,text,uuid)', 'execute') AS anon,
      has_function_privilege('service_role', 'public.server_apply_bank_transaction(uuid,uuid,text,uuid,integer,bigint,text,uuid)', 'execute') AS service`);
    assert.deepEqual(privileges.rows[0], { authenticated: false, anon: false, service: true });
    await client.query('SET LOCAL ROLE authenticated');
    await reject(() => call(wowBank, member, 'deposit', wowResource, 1), '42501');
    await client.query('RESET ROLE');
    await client.query('SET LOCAL ROLE service_role');
    await call(wowBank, member, 'deposit', wowResource, 5);
    await reject(() => call(wowBank, randomUUID(), 'deposit', wowResource, 1), '42501');
    await reject(() => call(wowBank, member, 'deposit', resource, 1), 'P0002');
    await reject(() => call(wowBank, member, 'withdraw', wowResource, 1), '42501');
    await call(wowBank, officer, 'adjust_gold', null, null, 123456);
    await reject(() => call(wowBank, officer, 'adjust_gold', null, null, -123457), '22003');
    await reject(() => call(wowBank, officer, 'adjust_gold', null, null, Number.MAX_SAFE_INTEGER), '22003');
    await client.query('RESET ROLE');
    assert.equal((await client.query('SELECT gold_balance FROM public.guild_banks WHERE id = $1', [wowBank])).rows[0].gold_balance, '123456');
    assert.equal((await client.query('SELECT gold_balance FROM public.guild_banks WHERE id = $1', [aocBank])).rows[0].gold_balance, '0');
    await client.query(`ALTER TABLE public.bank_transactions ADD CONSTRAINT bank_rpc_test_failure
      CHECK (notes IS NULL OR notes NOT LIKE '%reject-audit%')`);
    await client.query('UPDATE public.bank_inventory SET reserved_quantity = 2 WHERE bank_id = $1', [wowBank]);
    await client.query('SET LOCAL ROLE service_role');
    await reject(() => call(wowBank, member, 'deposit', wowResource, 2, null, 'reject-audit'), '23514');
    await reject(() => call(wowBank, officer, 'withdraw', wowResource, 4), '22023');
    await reject(() => call(wowBank, officer, 'adjust_gold', null, null, 1, 'reject-audit'), '23514');
    await client.query('RESET ROLE');
    assert.equal((await client.query('SELECT quantity FROM public.bank_inventory WHERE bank_id = $1', [wowBank])).rows[0].quantity, 5);
    assert.equal((await client.query('SELECT gold_balance FROM public.guild_banks WHERE id = $1', [wowBank])).rows[0].gold_balance, '123456');
    await client.query(`INSERT INTO public.resource_requests(id, bank_id, resource_id, requested_by, quantity, status)
      VALUES ($1, $2, $3, $4, 3, 'approved')`, [request, wowBank, wowResource, member]);
    await client.query("UPDATE public.resource_requests SET reason = 'reject-audit' WHERE id = $1", [request]);
    await client.query('SET LOCAL ROLE service_role');
    await reject(() => call(wowBank, officer, 'fulfill_request', null, null, null, null, request), '23514');
    await client.query('RESET ROLE');
    assert.equal((await client.query('SELECT status FROM public.resource_requests WHERE id = $1', [request])).rows[0].status, 'approved');
    assert.equal((await client.query('SELECT quantity FROM public.bank_inventory WHERE bank_id = $1', [wowBank])).rows[0].quantity, 5);
    await client.query('UPDATE public.resource_requests SET reason = NULL WHERE id = $1', [request]);
    await client.query('SET LOCAL ROLE service_role');
    await call(wowBank, officer, 'fulfill_request', null, null, null, null, request);
    await reject(() => call(wowBank, officer, 'fulfill_request', null, null, null, null, request), 'P0002');
    await client.query('RESET ROLE');
    assert.equal((await client.query('SELECT quantity FROM public.bank_inventory WHERE bank_id = $1', [wowBank])).rows[0].quantity, 2);
    assert.equal((await client.query('SELECT status FROM public.resource_requests WHERE id = $1', [request])).rows[0].status, 'fulfilled');
    await client.query(`INSERT INTO public.group_permission_overrides(group_id, role, guild_bank_deposit)
      VALUES ($1, 'member', false)`, [group]);
    await client.query('SET LOCAL ROLE service_role');
    await reject(() => call(wowBank, member, 'deposit', wowResource, 1), '42501');
    await client.query('RESET ROLE');
    await client.query('ALTER TABLE public.group_permission_overrides DROP COLUMN IF EXISTS guild_bank_manage');
    await client.query('SET LOCAL ROLE service_role');
    await call(wowBank, officer, 'adjust_gold', null, null, 1);
    await reject(() => call(wowBank, member, 'deposit', wowResource, 1), '42501');
  } finally {
    await client.query('ROLLBACK');
    await client.end();
  }
});

test('legacy bank RPC serializes concurrent currency withdrawals', {
  skip: !connectionString || new URL(connectionString).pathname !== '/group_planner_bank_scope_reconcile_20261201',
}, async () => {
  if (!connectionString) throw new Error('Local bank test database is required');
  const url = new URL(connectionString);
  assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname));
  assert.equal(url.port, '55439');
  assert.equal(url.pathname, '/group_planner_bank_scope_reconcile_20261201');
  assert.equal(url.search, '');
  assert.equal(url.hash, '');
  const clients = [new Client({ connectionString }), new Client({ connectionString })];
  await Promise.all(clients.map(client => client.connect()));
  const [first, second] = clients;
  const group = randomUUID();
  const officer = randomUUID();
  const bank = randomUUID();
  try {
    await first.query('BEGIN');
    await first.query("INSERT INTO public.users(id, discord_id, display_name) VALUES ($1, $2, 'Bank concurrency fixture')", [officer, randomUUID()]);
    await first.query("INSERT INTO public.groups(id, slug, name) VALUES ($1, $2, 'Bank concurrency fixture')", [group, group]);
    await first.query("INSERT INTO public.group_members(group_id, user_id, role) VALUES ($1, $2, 'officer')", [group, officer]);
    await first.query("INSERT INTO public.guild_banks(id, group_id, game_slug, gold_balance) VALUES ($1, $2, 'aoc', 100)", [bank, group]);
    await first.query('COMMIT');
    const withdraw = (client: Client) => client.query(
      "SELECT public.server_apply_bank_transaction($1, $2, 'adjust_gold', NULL, NULL, -80, NULL, NULL)",
      [bank, officer]);
    const results = await Promise.allSettled([withdraw(first), withdraw(second)]);
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    const failure = results.find(result => result.status === 'rejected');
    assert.ok(failure && failure.status === 'rejected');
    assert.equal(failure.reason.code, '22003');
    assert.equal((await first.query('SELECT gold_balance FROM public.guild_banks WHERE id = $1', [bank])).rows[0].gold_balance, '20');
    assert.equal((await first.query('SELECT count(*)::int AS n FROM public.bank_transactions WHERE bank_id = $1', [bank])).rows[0].n, 1);
  } finally {
    await first.query('ROLLBACK');
    await first.query('DELETE FROM public.groups WHERE id = $1', [group]);
    await first.query('DELETE FROM public.users WHERE id = $1', [officer]);
    await Promise.all(clients.map(client => client.end()));
  }
});
