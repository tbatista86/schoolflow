// AC-11 (matriz de RLS via Prisma e SQL cru, com a semântica de D14), AC-13 (FORCE) e
// AC-12 (FKs compostas). Tudo com spike_app, salvo as conferências feitas pelo dono.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPrisma, ownerClient, type SpikePrisma } from './clients.js';
import { createSchoolContext, type SchoolContext, type Tx } from './context.js';
import { captureError, type ErrorInfo } from './errors.js';
import { ownerCount, seedSchools, type SeededSchool } from './fixtures.js';
import { APP_ROLE } from './safety.js';

let app: SpikePrisma;
let ctx: SchoolContext;
let a: SeededSchool;
let b: SeededSchool;
const recorded: Record<string, ErrorInfo> = {};

/** Cada caso roda na sua própria transação de A: um erro aborta a transação inteira. */
const inA = <T>(fn: (db: Tx) => Promise<T>) =>
  ctx.runInSchool(a.id, () => fn(ctx.db()));

async function expectBIntact(): Promise<void> {
  expect(
    await ownerCount(
      'spike_class',
      b.id,
      `school_id = $1 AND name LIKE 'turma %'`,
      [b.id],
    ),
    'linhas de B intactas (conferidas pelo dono)',
  ).toBe(b.classIds.length);
}

beforeAll(() => {
  app = createPrisma(APP_ROLE, 2);
  ctx = createSchoolContext(app.prisma);
});

beforeEach(async () => {
  [a, b] = (await seedSchools(2, 3)) as [SeededSchool, SeededSchool];
});

afterAll(async () => {
  console.info(
    `[AC-11/12] erros observados:\n${JSON.stringify(recorded, null, 2)}`,
  );
  await app.close();
});

describe('AC-11 matriz de RLS no contexto de A', () => {
  it('SELECT: linhas de B nunca são lidas', async () => {
    const bId = b.classIds[0]!;
    const r = await inA(async (db) => ({
      unique: await db.spike_class.findUnique({ where: { id: bId } }),
      first: await db.spike_class.findFirst({ where: { school_id: b.id } }),
      many: await db.spike_class.findMany({
        where: { id: { in: b.classIds } },
      }),
      all: await db.spike_class.findMany({ select: { school_id: true } }),
      count: await db.spike_class.count({ where: { school_id: b.id } }),
      raw: await db.$queryRaw<
        unknown[]
      >`SELECT * FROM spike_class WHERE school_id = ${b.id}::uuid`,
      rawAll: await db.$queryRaw<
        Array<{ n: number }>
      >`SELECT count(*)::int AS n FROM spike_class`,
    }));
    expect(r.unique).toBeNull();
    expect(r.first).toBeNull();
    expect(r.many).toEqual([]);
    expect(r.all.every((row) => row.school_id === a.id)).toBe(true);
    expect(r.count).toBe(0);
    expect(r.raw).toEqual([]);
    expect(r.rawAll[0]!.n).toBe(a.classIds.length);
  });

  it('INSERT com school_id de B é rejeitado com 42501 (Prisma e SQL cru)', async () => {
    recorded.createB = await captureError(() =>
      inA((db) =>
        db.spike_class.create({
          data: { id: crypto.randomUUID(), school_id: b.id, name: 'invasora' },
        }),
      ),
    );
    recorded.rawInsertB = await captureError(() =>
      inA(
        (db) =>
          db.$executeRaw`INSERT INTO spike_class (id, school_id, name) VALUES (gen_random_uuid(), ${b.id}::uuid, 'invasora')`,
      ),
    );
    expect(recorded.createB.sqlState).toBe('42501');
    expect(recorded.rawInsertB.sqlState).toBe('42501');
    await expectBIntact();
  });

  it('UPDATE em linha de B: P2025 no singular, count 0 em lote, 0 em SQL cru', async () => {
    const bId = b.classIds[0]!;
    recorded.updateB = await captureError(() =>
      inA((db) =>
        db.spike_class.update({ where: { id: bId }, data: { name: 'x' } }),
      ),
    );
    expect(recorded.updateB.prismaCode).toBe('P2025');
    expect(
      await inA((db) =>
        db.spike_class.updateMany({
          where: { school_id: b.id },
          data: { name: 'x' },
        }),
      ),
    ).toEqual({ count: 0 });
    expect(
      await inA(
        (db) =>
          db.$executeRaw`UPDATE spike_class SET name = 'x' WHERE school_id = ${b.id}::uuid`,
      ),
    ).toBe(0);
    await expectBIntact();
  });

  it('DELETE em linha de B: P2025 no singular, count 0 em lote, 0 em SQL cru', async () => {
    const bId = b.classIds[0]!;
    recorded.deleteB = await captureError(() =>
      inA((db) => db.spike_class.delete({ where: { id: bId } })),
    );
    expect(recorded.deleteB.prismaCode).toBe('P2025');
    expect(
      await inA((db) =>
        db.spike_class.deleteMany({ where: { school_id: b.id } }),
      ),
    ).toEqual({ count: 0 });
    expect(
      await inA(
        (db) =>
          db.$executeRaw`DELETE FROM spike_class WHERE school_id = ${b.id}::uuid`,
      ),
    ).toBe(0);
    await expectBIntact();
  });

  it('UPDATE que move uma linha de A para B é rejeitado pelo WITH CHECK com 42501', async () => {
    const aId = a.classIds[0]!;
    recorded.moveToB = await captureError(() =>
      inA((db) =>
        db.spike_class.update({
          where: { id: aId },
          data: { school_id: b.id },
        }),
      ),
    );
    recorded.rawMoveToB = await captureError(() =>
      inA(
        (db) =>
          db.$executeRaw`UPDATE spike_class SET school_id = ${b.id}::uuid WHERE id = ${aId}::uuid`,
      ),
    );
    expect(recorded.moveToB.sqlState).toBe('42501');
    expect(recorded.rawMoveToB.sqlState).toBe('42501');
    expect(await ownerCount('spike_class', a.id, 'id = $1', [aId])).toBe(1);
    await expectBIntact();
  });

  it('controle positivo: as mesmas operações em linhas de A funcionam', async () => {
    const [first, second] = a.classIds as [string, string];
    await inA(async (db) => {
      await db.spike_class.create({
        data: { id: crypto.randomUUID(), school_id: a.id, name: 'nova' },
      });
      await db.spike_class.update({
        where: { id: first },
        data: { name: 'renomeada' },
      });
      await db.spike_class.delete({ where: { id: second } });
    });
    expect(await ownerCount('spike_class', a.id)).toBe(a.classIds.length);
    expect(
      await ownerCount('spike_class', a.id, `id = $1 AND name = 'renomeada'`, [
        first,
      ]),
    ).toBe(1);
  });
});

describe('AC-13 FORCE ROW LEVEL SECURITY', () => {
  it('o dono, sem contexto, lê zero linhas nas três tabelas de negócio', async () => {
    // Uma linha em cada tabela, criada pelo dono com contexto.
    const owner = await ownerClient();
    try {
      await owner.query('BEGIN');
      await owner.query(`SELECT set_config('app.school_id', $1, true)`, [a.id]);
      await owner.query(
        `INSERT INTO spike_student VALUES (gen_random_uuid(), $1, $2, 'aluno')`,
        [a.id, a.classIds[0]],
      );
      await owner.query(
        `INSERT INTO spike_student_simple_fk VALUES (gen_random_uuid(), $1, $2, 'aluno')`,
        [a.id, a.classIds[0]],
      );
      await owner.query('COMMIT');

      const { rows } = await owner.query<{ c: number; s: number; f: number }>(
        `SELECT (SELECT count(*) FROM spike_class)::int AS c, (SELECT count(*) FROM spike_student)::int AS s,
                (SELECT count(*) FROM spike_student_simple_fk)::int AS f`,
      );
      expect(rows[0]).toEqual({ c: 0, s: 0, f: 0 });
      expect(await ownerCount('spike_student', a.id)).toBe(1);
    } finally {
      await owner.end();
    }
  });

  it('relrowsecurity e relforcerowsecurity verdadeiros nas três tabelas de negócio', async () => {
    const owner = await ownerClient();
    try {
      const { rows } = await owner.query(
        `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
          WHERE relnamespace = 'public'::regnamespace
            AND relname IN ('spike_class', 'spike_student', 'spike_student_simple_fk') ORDER BY relname`,
      );
      expect(rows).toEqual(
        ['spike_class', 'spike_student', 'spike_student_simple_fk'].map(
          (relname) => ({
            relname,
            relrowsecurity: true,
            relforcerowsecurity: true,
          }),
        ),
      );
    } finally {
      await owner.end();
    }
  });

  it('as garantias de AC-08 e AC-11 rodam com spike_app', async () => {
    const [row] = await app.prisma.$queryRaw<
      Array<{ user: string }>
    >`SELECT current_user AS user`;
    expect(row!.user).toBe(APP_ROLE);
  });
});

describe('AC-12 FKs compostas', () => {
  it('aluno de A com turma de B falha pela FK composta; na FK simples é aceito (lacuna)', async () => {
    const bClass = b.classIds[0]!;
    recorded.compositeFk = await captureError(() =>
      inA((db) =>
        db.spike_student.create({
          data: {
            id: crypto.randomUUID(),
            school_id: a.id,
            class_id: bClass,
            name: 'aluno',
          },
        }),
      ),
    );
    expect(recorded.compositeFk.sqlState).toBe('23503');

    const simpleId = crypto.randomUUID();
    await inA((db) =>
      db.spike_student_simple_fk.create({
        data: {
          id: simpleId,
          school_id: a.id,
          class_id: bClass,
          name: 'aluno',
        },
      }),
    );
    expect(
      await ownerCount(
        'spike_student_simple_fk',
        a.id,
        'id = $1 AND class_id = $2',
        [simpleId, bClass],
      ),
    ).toBe(1);
  });

  it('controle positivo: aluno de A com turma de A é aceito pela FK composta', async () => {
    await inA((db) =>
      db.spike_student.create({
        data: {
          id: crypto.randomUUID(),
          school_id: a.id,
          class_id: a.classIds[0]!,
          name: 'aluno',
        },
      }),
    );
    expect(await ownerCount('spike_student', a.id)).toBe(1);
  });
});
