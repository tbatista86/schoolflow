// Dados de teste da prova, criados e limpos pelo dono (spike_owner).
// O dono está sujeito ao FORCE: define app.school_id antes de inserir em tabela com RLS.
// TRUNCATE não passa pela política, por isso limpa todas as escolas.
import { randomUUID } from 'node:crypto';
import { ownerClient } from './clients.js';

export interface SeededSchool {
  id: string;
  classIds: string[];
}

/** Remove todos os dados das tabelas da prova. */
export async function resetData(): Promise<void> {
  const client = await ownerClient();
  try {
    await client.query(
      'TRUNCATE spike_student, spike_student_simple_fk, spike_class, spike_class_baseline, spike_school',
    );
  } finally {
    await client.end();
  }
}

/** Limpa os dados e cria `schools` escolas com `classesPerSchool` turmas cada. */
export async function seedSchools(
  schools: number,
  classesPerSchool: number,
): Promise<SeededSchool[]> {
  await resetData();
  const client = await ownerClient();
  try {
    const result: SeededSchool[] = [];
    await client.query('BEGIN');
    for (let s = 0; s < schools; s++) {
      const id = randomUUID();
      const classIds = Array.from({ length: classesPerSchool }, () =>
        randomUUID(),
      );
      await client.query('INSERT INTO spike_school (id) VALUES ($1)', [id]);
      await client.query(`SELECT set_config('app.school_id', $1, true)`, [id]);
      await client.query(
        `INSERT INTO spike_class (id, school_id, name)
         SELECT c, $1, 'turma ' || ord FROM unnest($2::uuid[]) WITH ORDINALITY AS t(c, ord)`,
        [id, classIds],
      );
      result.push({ id, classIds });
    }
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    await client.end();
  }
}

/** Conta, como dono e no contexto de `schoolId`, as linhas de uma tabela de negócio. */
export async function ownerCount(
  table: string,
  schoolId: string,
  where = 'true',
  values: unknown[] = [],
): Promise<number> {
  const client = await ownerClient();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.school_id', $1, true)`, [
      schoolId,
    ]);
    const { rows } = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM ${table} WHERE ${where}`,
      values,
    );
    await client.query('COMMIT');
    return rows[0]!.n;
  } finally {
    await client.end();
  }
}
