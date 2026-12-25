// AC-14 (papel de aplicação sem bypass) e AC-15 (detector de tabelas sem isolamento, D13).
import { describe, expect, it } from 'vitest';
import { appPgClient, ownerClient } from './clients.js';
import {
  BENCHMARK_EXCEPTIONS,
  GLOBAL_TABLES,
  detectUnisolatedTables,
} from './detector.js';
import { adminParams } from './harness.js';
import { APP_ROLE, OWNER_ROLE } from './safety.js';

describe('AC-14 papel de aplicação sem bypass', () => {
  it('atributos falsos e nenhuma membership', async () => {
    const client = await appPgClient();
    try {
      const { rows } = await client.query(
        `SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolreplication
           FROM pg_roles WHERE rolname = $1`,
        [APP_ROLE],
      );
      expect(rows).toEqual([
        {
          rolsuper: false,
          rolbypassrls: false,
          rolcreaterole: false,
          rolcreatedb: false,
          rolreplication: false,
        },
      ]);
      const members = await client.query(
        `SELECT 1 FROM pg_auth_members WHERE member = (SELECT oid FROM pg_roles WHERE rolname = $1)`,
        [APP_ROLE],
      );
      expect(members.rowCount).toBe(0);
    } finally {
      await client.end();
    }
  });

  const superuser = () => adminParams().user;
  const attempts: Array<[string, () => string]> = [
    ['SET ROLE spike_owner', () => `SET ROLE ${OWNER_ROLE}`],
    [
      'SET ROLE para o superusuário do compose',
      () => `SET ROLE "${superuser()}"`,
    ],
    [
      'SET SESSION AUTHORIZATION',
      () => `SET SESSION AUTHORIZATION ${OWNER_ROLE}`,
    ],
    [
      'DISABLE ROW LEVEL SECURITY',
      () => 'ALTER TABLE spike_class DISABLE ROW LEVEL SECURITY',
    ],
    [
      'NO FORCE ROW LEVEL SECURITY',
      () => 'ALTER TABLE spike_class NO FORCE ROW LEVEL SECURITY',
    ],
    ['DROP POLICY', () => 'DROP POLICY tenant_isolation ON spike_class'],
    ['ALTER ROLE BYPASSRLS', () => `ALTER ROLE ${APP_ROLE} BYPASSRLS`],
    [
      'CREATE TABLE em public',
      () => 'CREATE TABLE public.spike_intruder (id int)',
    ],
    ['CREATE TABLE em app', () => 'CREATE TABLE app.spike_intruder (id int)'],
    ['CREATE TEMP TABLE', () => 'CREATE TEMP TABLE spike_intruder (id int)'],
    [
      'CREATE FUNCTION em public',
      () =>
        'CREATE FUNCTION public.spike_f() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$',
    ],
    [
      'CREATE FUNCTION em app',
      () =>
        'CREATE FUNCTION app.spike_f() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$',
    ],
  ];

  it.each(attempts)('falha com erro de permissão: %s', async (_label, sql) => {
    const client = await appPgClient();
    try {
      await expect(client.query(sql())).rejects.toMatchObject({
        code: '42501',
      });
    } finally {
      await client.end();
    }
  });

  it('SET row_security = off seguido de consulta sujeita à política resulta em erro', async () => {
    const client = await appPgClient();
    try {
      await client.query('SET row_security = off');
      await expect(
        client.query('SELECT * FROM spike_class'),
      ).rejects.toMatchObject({
        code: '42501',
      });
    } finally {
      await client.end();
    }
  });
});

describe('AC-15 detector de tabelas sem isolamento', () => {
  it('as listas explícitas são as do design D13', () => {
    expect(GLOBAL_TABLES).toEqual(['spike_school']);
    expect(BENCHMARK_EXCEPTIONS).toEqual(['spike_class_baseline']);
  });

  it('relatório vazio no setup correto', async () => {
    const client = await ownerClient();
    try {
      expect(await detectUnisolatedTables(client)).toEqual([]);
    } finally {
      await client.end();
    }
  });

  it('cada controle negativo aparece com o motivo correto', async () => {
    const client = await ownerClient();
    try {
      await client.query('BEGIN');
      // Cada controle viola exatamente uma regra.
      await client.query(`CREATE TABLE neg_sem_school (id uuid PRIMARY KEY);
        ALTER TABLE neg_sem_school ENABLE ROW LEVEL SECURITY; ALTER TABLE neg_sem_school FORCE ROW LEVEL SECURITY;`);
      await client.query(`CREATE TABLE neg_anulavel (id uuid PRIMARY KEY, school_id uuid);
        ALTER TABLE neg_anulavel ENABLE ROW LEVEL SECURITY; ALTER TABLE neg_anulavel FORCE ROW LEVEL SECURITY;`);
      await client.query(`CREATE TABLE neg_sem_rls (id uuid PRIMARY KEY, school_id uuid NOT NULL);
        ALTER TABLE neg_sem_rls FORCE ROW LEVEL SECURITY;`);
      await client.query(`CREATE TABLE neg_sem_force (id uuid PRIMARY KEY, school_id uuid NOT NULL);
        ALTER TABLE neg_sem_force ENABLE ROW LEVEL SECURITY;`);

      const report = await detectUnisolatedTables(client);
      expect(report).toEqual(
        expect.arrayContaining([
          { table: 'public.neg_sem_school', reason: 'missing_school_id' },
          { table: 'public.neg_anulavel', reason: 'school_id_nullable' },
          { table: 'public.neg_sem_rls', reason: 'rls_disabled' },
          { table: 'public.neg_sem_force', reason: 'rls_not_forced' },
        ]),
      );
      // Nenhuma tabela legítima é reportada, e cada controle só pelos motivos esperados.
      expect(report).toHaveLength(4);
    } finally {
      await client.query('ROLLBACK');
      await client.end();
    }
  });

  it('nome numa lista explícita que não existe no catálogo é reportado', async () => {
    const client = await ownerClient();
    try {
      const report = await detectUnisolatedTables(client, {
        globals: [...GLOBAL_TABLES, 'spike_fantasma'],
        benchmark: BENCHMARK_EXCEPTIONS,
      });
      expect(report).toEqual([
        { table: 'spike_fantasma', reason: 'listed_but_missing' },
      ]);
    } finally {
      await client.end();
    }
  });
});
