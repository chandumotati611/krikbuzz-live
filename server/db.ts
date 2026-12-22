import { readFile } from 'node:fs/promises';
import { sql, type SQL } from 'drizzle-orm';

export interface Store extends Database {
  transaction<T>(work: (tx: Database) => Promise<T>): Promise<T>;
}

export interface Database {
  execute(query: SQL): PromiseLike<{ rows: Record<string, unknown>[] }>;
}

export async function migrate(db: Database) {
  const file = new URL('../migrations/001_init.sql', import.meta.url);
  const statements = (await readFile(file, 'utf8')).split(';');
  for (const statement of statements) {
    if (statement.trim()) await db.execute(sql.raw(statement));
  }
}
