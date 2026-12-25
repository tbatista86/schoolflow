// AC-22 (design D12): função de contexto app.current_school_id().
// Elegibilidade do índice é afirmada sob condições controladas; a escolha efetiva do
// planner e o plano com VOLATILE são só registrados (console), sem asserção.
import { describe, expect, it } from 'vitest';
import { adminQuery } from './harness.js';
import { ownerClient } from './clients.js';
import { APP_ROLE, OWNER_ROLE, TARGET_DB } from './safety.js';

function planText(rows: Array<{ 'QUERY PLAN': string }>): string {
  return rows.map((r) => r['QUERY PLAN']).join('\n');
}

describe('AC-22 função de contexto', () => {
  it('(a) é STABLE e SECURITY INVOKER', async () => {
    const rows = await adminQuery<{ provolatile: string; prosecdef: boolean }>(
      `SELECT provolatile, prosecdef FROM pg_proc
        WHERE oid = 'app.current_school_id()'::regprocedure`,
      [],
      TARGET_DB,
    );
    expect(rows).toEqual([{ provolatile: 's', prosecdef: false }]);
  });

  // (b) D12: ACL explícita e privilégio efetivo são verificações diferentes. Nenhuma asserção
  // de privilégio efetivo usa a ACL como prova, e vice-versa.
  it('(b1) ACL explícita: proacl não nula, EXECUTE só para o dono (entrada materializada) e spike_app, sem PUBLIC', async () => {
    const [acl] = await adminQuery<{ has_acl: boolean }>(
      `SELECT proacl IS NOT NULL AS has_acl FROM pg_proc WHERE oid = 'app.current_school_id()'::regprocedure`,
      [],
      TARGET_DB,
    );
    expect(acl?.has_acl, 'o REVOKE FROM PUBLIC materializa a ACL').toBe(true);
    const grantees = await adminQuery<{ grantee: string }>(
      `SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END AS grantee
         FROM pg_proc p, aclexplode(p.proacl) a
        WHERE p.oid = 'app.current_school_id()'::regprocedure AND a.privilege_type = 'EXECUTE'
        ORDER BY 1`,
      [],
      TARGET_DB,
    );
    expect(grantees.map((g) => g.grantee)).toEqual(
      [APP_ROLE, OWNER_ROLE].sort(),
    );
    expect(grantees.map((g) => g.grantee)).not.toContain('PUBLIC');
  });

  it('(b2) privilégio efetivo: verdadeiro para spike_app e o dono, falso para todo outro papel não superusuário', async () => {
    const roles = await adminQuery<{
      rolname: string;
      rolsuper: boolean;
      can_execute: boolean;
    }>(
      `SELECT r.rolname, r.rolsuper,
              has_function_privilege(r.oid, 'app.current_school_id()'::regprocedure, 'EXECUTE') AS can_execute
         FROM pg_roles r ORDER BY r.rolname`,
      [],
      TARGET_DB,
    );
    const byName = new Map(roles.map((r) => [r.rolname, r]));
    expect(byName.get(APP_ROLE)?.can_execute, 'spike_app executa').toBe(true);
    expect(
      byName.get(OWNER_ROLE)?.can_execute,
      'o dono executa (proprietário)',
    ).toBe(true);

    // Superusuários têm privilégio efetivo por definição, ignorando a ACL: ficam fora da
    // asserção (a aplicação nunca usa superusuário, AC-14) e são só contados.
    const superusers = roles.filter((r) => r.rolsuper);
    const others = roles.filter(
      (r) => !r.rolsuper && r.rolname !== APP_ROLE && r.rolname !== OWNER_ROLE,
    );
    const unexpected = others
      .filter((r) => r.can_execute)
      .map((r) => r.rolname);
    expect(
      unexpected,
      'nenhum outro papel não superusuário executa a função',
    ).toEqual([]);
    expect(
      others.some((r) => r.rolname.startsWith('pg_')),
      'papéis predefinidos pg_* incluídos',
    ).toBe(true);

    console.info(
      `[AC-22b] papéis verificados: ${roles.length}; não superusuários além do dono e de spike_app: ` +
        `${others.length} (${others.filter((r) => r.rolname.startsWith('pg_')).length} predefinidos pg_*), todos sem EXECUTE; ` +
        `superusuários excluídos da asserção: ${superusers.length}`,
    );
  });

  it('(c) elegibilidade do índice com STABLE; (d) planos VOLATILE e padrão só registrados', async () => {
    const client = await ownerClient();
    try {
      await client.query('BEGIN');
      // Dados controlados: 50 escolas x 200 turmas (cerca de 2% por escola). Tudo é desfeito
      // pelo ROLLBACK ao fim, inclusive as estatísticas do ANALYZE.
      const { rows: schools } = await client.query<{ id: string }>(
        `INSERT INTO spike_school (id) SELECT gen_random_uuid() FROM generate_series(1, 50) RETURNING id`,
      );
      for (const { id } of schools) {
        // O dono está sujeito ao FORCE: define a escola antes de inserir.
        await client.query(`SELECT set_config('app.school_id', $1, true)`, [
          id,
        ]);
        await client.query(
          `INSERT INTO spike_class (id, school_id, name)
           SELECT gen_random_uuid(), $1, 'turma ' || g FROM generate_series(1, 200) g`,
          [id],
        );
      }
      await client.query('ANALYZE spike_class');
      await client.query(`SELECT set_config('app.school_id', $1, true)`, [
        schools[0]!.id,
      ]);
      const query = 'EXPLAIN (COSTS OFF) SELECT id, name FROM spike_class';

      // Escolha efetiva do planner com as configurações padrão: só registro.
      const defaultPlan = planText((await client.query(query)).rows);

      // SOMENTE NESTE TESTE: enable_seqscan = off, local à transação e desfeito pelo
      // ROLLBACK, para perguntar se o índice é ELEGÍVEL com o predicado da política.
      await client.query('SET LOCAL enable_seqscan = off');
      const stablePlan = planText((await client.query(query)).rows);

      await client.query('ALTER FUNCTION app.current_school_id() VOLATILE');
      const volatilePlan = planText((await client.query(query)).rows);

      console.info(
        `[AC-22] seletividade: 1 de 50 escolas (~2%), 200 de 10000 turmas\n` +
          `[AC-22] plano padrão (STABLE, enable_seqscan padrão):\n${defaultPlan}\n` +
          `[AC-22] plano STABLE com enable_seqscan=off:\n${stablePlan}\n` +
          `[AC-22] plano VOLATILE com enable_seqscan=off:\n${volatilePlan}`,
      );

      expect(stablePlan).toMatch(
        /Index Scan|Index Only Scan|Bitmap Index Scan/,
      );
      const indexCond = stablePlan
        .split('\n')
        .find((l) => l.includes('Index Cond'));
      expect(indexCond).toBeDefined();
      expect(indexCond).toMatch(/school_id/);
      expect(indexCond).toMatch(/current_school_id|current_setting/);
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      await client.end();
    }
  });

  it('(e) fail-closed preservado: nulo ou vazio viram NULL, não-uuid gera erro', async () => {
    const client = await ownerClient();
    try {
      await client.query('BEGIN');
      const empty = await client.query(
        `SELECT set_config('app.school_id', '', true), app.current_school_id() AS id`,
      );
      expect(empty.rows[0].id).toBeNull();
      await expect(
        client.query(
          `SELECT set_config('app.school_id', 'nao-uuid', true), app.current_school_id()`,
        ),
      ).rejects.toMatchObject({ code: '22P02' });
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      await client.end();
    }
  });
});
