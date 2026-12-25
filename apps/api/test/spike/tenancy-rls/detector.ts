// Detector de tabelas sem isolamento (design D13), por consulta ao catálogo.
import type pg from 'pg';

/** Tabelas globais permitidas: dispensadas de school_id e de RLS. */
export const GLOBAL_TABLES: readonly string[] = ['spike_school'];
/** Exceções de benchmark: dispensadas de RLS (só o braço A de D8). */
export const BENCHMARK_EXCEPTIONS: readonly string[] = ['spike_class_baseline'];
/** Schemas da prova percorridos pelo detector. */
export const SPIKE_SCHEMAS: readonly string[] = ['public', 'app'];

export type Reason =
  | 'missing_school_id'
  | 'school_id_nullable'
  | 'rls_disabled'
  | 'rls_not_forced'
  | 'listed_but_missing';

export interface Violation {
  table: string;
  reason: Reason;
}

interface TableRow {
  schema: string;
  name: string;
  rls: boolean;
  force: boolean;
  has_school_id: boolean;
  school_id_not_null: boolean | null;
}

export async function detectUnisolatedTables(
  client: pg.Client,
  lists: { globals: readonly string[]; benchmark: readonly string[] } = {
    globals: GLOBAL_TABLES,
    benchmark: BENCHMARK_EXCEPTIONS,
  },
): Promise<Violation[]> {
  const { rows } = await client.query<TableRow>(
    `SELECT n.nspname AS schema, c.relname AS name,
            c.relrowsecurity AS rls, c.relforcerowsecurity AS force,
            a.attname IS NOT NULL AS has_school_id, a.attnotnull AS school_id_not_null
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       LEFT JOIN pg_attribute a
         ON a.attrelid = c.oid AND a.attname = 'school_id' AND NOT a.attisdropped AND a.attnum > 0
      WHERE c.relkind IN ('r', 'p') AND n.nspname = ANY($1)
      ORDER BY n.nspname, c.relname`,
    [SPIKE_SCHEMAS],
  );

  const exempt = new Set([...lists.globals, ...lists.benchmark]);
  const violations: Violation[] = [];
  for (const t of rows) {
    if (exempt.has(t.name)) continue;
    const table = `${t.schema}.${t.name}`;
    if (!t.has_school_id)
      violations.push({ table, reason: 'missing_school_id' });
    else if (!t.school_id_not_null)
      violations.push({ table, reason: 'school_id_nullable' });
    if (!t.rls) violations.push({ table, reason: 'rls_disabled' });
    if (!t.force) violations.push({ table, reason: 'rls_not_forced' });
  }

  const present = new Set(rows.map((t) => t.name));
  for (const name of exempt) {
    if (!present.has(name))
      violations.push({ table: name, reason: 'listed_but_missing' });
  }
  return violations;
}
