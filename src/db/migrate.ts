import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { db, closeDb } from './pool.js';

async function migrate(): Promise<void> {
  const directory = join(process.cwd(), 'db', 'migrations');
  const files = (await readdir(directory)).filter(file => file.endsWith('.sql')).sort();
  await db().query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  for (const file of files) {
    const exists = await db().query('SELECT 1 FROM schema_migrations WHERE name = $1', [file]);
    if (exists.rowCount) continue;
    const sql = (await readFile(join(directory, file), 'utf8')).replace(/^\uFEFF/, '');
    const client = await db().connect();
    try { await client.query('BEGIN'); await client.query(sql); await client.query('INSERT INTO schema_migrations(name) VALUES($1)', [file]); await client.query('COMMIT'); }
    catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
    console.log(`Applied ${file}`);
  }
}

migrate().catch(error => { console.error(error); process.exitCode = 1; }).finally(closeDb);
