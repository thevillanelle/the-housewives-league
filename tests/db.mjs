// A private Postgres in memory with every migration applied, set up like Supabase:
// people act as `authenticated` with auth.uid(), and row level security is on everywhere.
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const MIGRATIONS = new URL('../supabase/migrations/', import.meta.url);

export const user = n => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;

export async function createDb({ users = 9 } = {}) {
  const db = new PGlite();
  await db.exec(`
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id UUID PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS UUID LANGUAGE sql STABLE
      AS $$ SELECT nullif(current_setting('app.uid', true), '')::uuid $$;
    CREATE ROLE anon; CREATE ROLE authenticated;
    GRANT USAGE ON SCHEMA auth, public TO anon, authenticated;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated;`);
  for (const file of readdirSync(MIGRATIONS).filter(f => f.endsWith('.sql')).sort()) {
    // Columns the live table has that no migration here adds.
    if (file.startsWith('20261224')) {
      await db.exec(`ALTER TABLE housewives ADD COLUMN tier TEXT DEFAULT 'standard', ADD COLUMN status TEXT DEFAULT 'current',
        ADD COLUMN tagline TEXT, ADD COLUMN seasons_on_show INTEGER DEFAULT 1, ADD COLUMN primary_franchise_slug TEXT`);
    }
    await db.exec(readFileSync(new URL(file, MIGRATIONS), 'utf8'));
  }
  // The live project has row level security on for every table; the first migration doesn't.
  const { rows: tables } = await db.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public'");
  for (const { tablename } of tables) await db.exec(`ALTER TABLE ${tablename} ENABLE ROW LEVEL SECURITY`);
  for (let i = 1; i <= users; i++) await db.query('INSERT INTO auth.users VALUES ($1)', [user(i)]);

  const rows = async (sql, params) => (await db.query(sql, params)).rows;
  /** Runs one statement as a signed-in user, or signed out when `who` is null. */
  const as = (who, sql, params) => db.transaction(async tx => {
    await tx.exec(`SET LOCAL ROLE ${who === null ? 'anon' : 'authenticated'}`);
    await tx.query("SELECT set_config('app.uid', $1, true)", [who === null ? '' : user(who)]);
    return (await tx.query(sql, params)).rows;
  });
  return { rows, as };
}
