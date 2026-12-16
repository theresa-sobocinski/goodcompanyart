import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

test('security review: reproduce legacy definer temporary-table shadowing and verify the pending fix offline', async () => {
  // No application/provider connections: use the exact repository function body
  // in a minimal disposable PostgreSQL model. This is not a hosted SQL attack.
  const migration = await readFile(new URL('../supabase/migrations/202612050005_persistent_carts.sql', import.meta.url), 'utf8');
  const definition = migration.match(/create function public\.cart_version_owned\(version_uuid uuid\)[\s\S]*?\$\$;/)?.[0];
  assert.ok(definition);
  const pg = new PGlite();
  const attacker = '11111111-1111-4111-8111-111111111111';
  const victim = '22222222-2222-4222-8222-222222222222';
  const session = '33333333-3333-4333-8333-333333333333';
  const version = '44444444-4444-4444-8444-444444444444';
  try {
    await pg.exec(`create role authenticated;
      create schema auth;
      create function auth.uid() returns uuid language sql as
        $$select current_setting('request.jwt.claim.sub')::uuid$$;
      create table public.guest_sessions(id uuid,customer_id uuid);
      create table public.artwork_versions(id uuid,session_id uuid);
      grant usage on schema public,auth to authenticated;`);
    await pg.exec(definition);
    await pg.query('insert into public.guest_sessions values($1,$2)', [session, victim]);
    await pg.query('insert into public.artwork_versions values($1,$2)', [version, session]);
    await pg.query("select set_config('request.jwt.claim.sub',$1,false)", [attacker]);
    const owned = async () => {
      await pg.exec('set role authenticated');
      try { return (await pg.query('select public.cart_version_owned($1) owned', [version])).rows[0].owned; }
      finally { await pg.exec('reset role'); }
    };
    assert.equal(await owned(), false);
    await pg.exec(`set role authenticated;
      create temporary table guest_sessions(id uuid,customer_id uuid);
      create temporary table artwork_versions(id uuid,session_id uuid);
      reset role;`);
    await pg.query('insert into pg_temp.guest_sessions values($1,$2)', [session, attacker]);
    await pg.query('insert into pg_temp.artwork_versions values($1,$2)', [version, session]);
    assert.equal(await owned(), true, 'old search_path permits fabricated ownership');
    await pg.exec('alter function public.cart_version_owned(uuid) set search_path=public,pg_temp');
    assert.equal(await owned(), false, 'pending migration makes public relations authoritative');
  } finally { await pg.close(); }
});