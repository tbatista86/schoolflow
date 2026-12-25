// AC-06 (commit), AC-07 (rollback), AC-09 (configuração vazia ou nula) com max: 1, e AC-08
// (sem contexto). A mesma conexão física é provada por pg_backend_pid().
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPrisma, type SpikePrisma } from './clients.js';
import {
  createSchoolContext,
  SchoolContextError,
  type SchoolContext,
} from './context.js';
import { captureError } from './errors.js';
import { ownerCount, seedSchools, type SeededSchool } from './fixtures.js';
import { APP_ROLE } from './safety.js';
import { signature } from './signature.js';

let app: SpikePrisma;
let ctx: SchoolContext;
let a: SeededSchool;

/** Transação seguinte, sem contexto: assinatura e contagem visíveis. */
async function nextTxWithoutContext(c: SpikePrisma) {
  return c.prisma.$transaction(async (tx) => ({
    sig: await signature(tx),
    count: await tx.spike_class.count(),
  }));
}

beforeEach(async () => {
  [a] = (await seedSchools(2, 3)) as [SeededSchool];
});

beforeAll(() => {
  app = createPrisma(APP_ROLE, 1);
  ctx = createSchoolContext(app.prisma);
});

afterAll(async () => {
  await app.close();
});

describe('AC-06 commit (max: 1)', () => {
  it('a mesma conexão, na transação seguinte sem contexto, vê configuração vazia e zero linhas', async () => {
    const id = crypto.randomUUID();
    const inside = await ctx.runInSchool(a.id, async () => {
      await ctx
        .db()
        .spike_class.create({ data: { id, school_id: a.id, name: 'commit' } });
      return signature(ctx.db());
    });
    const next = await nextTxWithoutContext(app);
    expect(next.sig.pid).toBe(inside.pid);
    expect(next.sig.school ?? '').toBe('');
    expect(next.count).toBe(0);
    expect(await ownerCount('spike_class', a.id, 'id = $1', [id])).toBe(1);
  });
});

describe('AC-07 rollback (max: 1)', () => {
  it('erro dentro do contexto desfaz a escrita, e a conexão volta limpa', async () => {
    const id = crypto.randomUUID();
    let pid = 0;
    await expect(
      ctx.runInSchool(a.id, async () => {
        await ctx.db().spike_class.create({
          data: { id, school_id: a.id, name: 'rollback' },
        });
        pid = (await signature(ctx.db())).pid;
        throw new Error('falha proposital');
      }),
    ).rejects.toThrow('falha proposital');
    const next = await nextTxWithoutContext(app);
    expect(next.sig.pid).toBe(pid);
    expect(next.sig.school ?? '').toBe('');
    expect(next.count).toBe(0);
    expect(await ownerCount('spike_class', a.id, 'id = $1', [id])).toBe(0);
  });
});

describe('AC-09 configuração vazia ou nula', () => {
  it('nulo (conexão nova), vazio após transação local e vazio explícito: zero linhas sem erro de cast', async () => {
    const fresh = createPrisma(APP_ROLE, 1);
    try {
      const states: Array<{
        label: string;
        school: string | null;
        count: number;
      }> = [];
      const read = async (label: string, setEmpty: boolean) =>
        fresh.prisma.$transaction(async (tx) => {
          if (setEmpty)
            await tx.$queryRaw`SELECT set_config('app.school_id', '', true)`;
          const sig = await signature(tx);
          states.push({
            label,
            school: sig.school,
            count: await tx.spike_class.count(),
          });
          return sig.pid;
        });

      const pid1 = await read('conexão nova', false);
      await fresh.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT set_config('app.school_id', ${a.id}, true)`;
      });
      const pid2 = await read('após transação local', false);
      const pid3 = await read('vazio explícito', true);

      expect(new Set([pid1, pid2, pid3]).size).toBe(1);
      expect(states).toEqual([
        { label: 'conexão nova', school: null, count: 0 },
        { label: 'após transação local', school: '', count: 0 },
        { label: 'vazio explícito', school: '', count: 0 },
      ]);
    } finally {
      await fresh.close();
    }
  });

  it('valor que não é uuid falha fechado com 22P02', async () => {
    const info = await captureError(() =>
      app.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT set_config('app.school_id', 'nao-uuid', true)`;
        return tx.spike_class.count();
      }),
    );
    expect(info.sqlState).toBe('22P02');
    console.info(`[AC-09] não-uuid: ${JSON.stringify(info)}`);
  });
});

describe('AC-08 sem contexto', () => {
  it('id ausente ou inválido lança erro antes de qualquer query', async () => {
    const fresh = createPrisma(APP_ROLE, 1);
    const freshCtx = createSchoolContext(fresh.prisma);
    try {
      for (const [bad, code] of [
        [undefined, 'MISSING_SCHOOL'],
        [null, 'MISSING_SCHOOL'],
        ['', 'MISSING_SCHOOL'],
        ['nao-uuid', 'INVALID_SCHOOL'],
        [`${a.id}'; SELECT 1; --`, 'INVALID_SCHOOL'],
      ] as const) {
        await expect(
          freshCtx.runInSchool(bad, async () => 1),
        ).rejects.toMatchObject({ code });
      }
      // Nenhuma conexão foi aberta: o erro veio antes do banco.
      expect(fresh.pool.totalCount).toBe(0);
    } finally {
      await fresh.close();
    }
  });

  it('db() fora de contexto lança erro', () => {
    expect(() => ctx.db()).toThrow(SchoolContextError);
    expect(() => ctx.db()).toThrow(
      expect.objectContaining({ code: 'NO_CONTEXT' }),
    );
  });

  it('papel de aplicação sem set_config: SELECT vazio, INSERT 42501, UPDATE/DELETE sem efeito, P2025 nos singulares', async () => {
    const target = a.classIds[0]!;
    const p = app.prisma;
    const results: Record<string, unknown> = {};

    expect(await p.spike_class.findMany()).toEqual([]);
    expect(await p.$queryRaw`SELECT * FROM spike_class`).toEqual([]);

    const insert = await captureError(() =>
      p.spike_class.create({
        data: {
          id: crypto.randomUUID(),
          school_id: a.id,
          name: 'sem contexto',
        },
      }),
    );
    results.create = insert;
    expect(insert.sqlState).toBe('42501');
    const rawInsert = await captureError(
      () =>
        p.$executeRaw`INSERT INTO spike_class (id, school_id, name) VALUES (gen_random_uuid(), ${a.id}::uuid, 'x')`,
    );
    results.rawInsert = rawInsert;
    expect(rawInsert.sqlState).toBe('42501');

    expect(
      await p.$executeRaw`UPDATE spike_class SET name = 'alterado' WHERE id = ${target}::uuid`,
    ).toBe(0);
    expect(
      await p.$executeRaw`DELETE FROM spike_class WHERE id = ${target}::uuid`,
    ).toBe(0);
    expect(
      await p.spike_class.updateMany({
        where: { id: target },
        data: { name: 'alterado' },
      }),
    ).toEqual({ count: 0 });
    expect(await p.spike_class.deleteMany({ where: { id: target } })).toEqual({
      count: 0,
    });

    const update = await captureError(() =>
      p.spike_class.update({
        where: { id: target },
        data: { name: 'alterado' },
      }),
    );
    const del = await captureError(() =>
      p.spike_class.delete({ where: { id: target } }),
    );
    results.update = update;
    results.delete = del;
    expect(update.prismaCode).toBe('P2025');
    expect(del.prismaCode).toBe('P2025');

    // O dono confirma que a linha continua intacta.
    expect(
      await ownerCount('spike_class', a.id, `id = $1 AND name = 'turma 1'`, [
        target,
      ]),
    ).toBe(1);
    console.info(`[AC-08] erros sem contexto: ${JSON.stringify(results)}`);
  });
});
