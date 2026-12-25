// Transações aninhadas (design D6). Tarefa 6.1: registra o comportamento observado dos
// cinco cenários. Tarefa 6.2 (AC-16): a regra de compartilhamento.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPrisma, type SpikePrisma } from './clients.js';
import {
  createSchoolContext,
  SchoolContextError,
  type SchoolContext,
} from './context.js';
import { captureError, describeError } from './errors.js';
import { ownerCount, seedSchools, type SeededSchool } from './fixtures.js';
import { APP_ROLE } from './safety.js';
import { signature } from './signature.js';

let app: SpikePrisma;
let ctx: SchoolContext;
let a: SeededSchool;
let b: SeededSchool;
const observed: Record<string, unknown> = {};

beforeAll(() => {
  app = createPrisma(APP_ROLE, 2);
  ctx = createSchoolContext(app.prisma);
});

beforeEach(async () => {
  [a, b] = (await seedSchools(2, 2)) as [SeededSchool, SeededSchool];
});

afterAll(async () => {
  console.info(
    `[D6] comportamento observado:\n${JSON.stringify(observed, null, 2)}`,
  );
  await app.close();
});

const newClass = (schoolId: string, name: string) => ({
  id: crypto.randomUUID(),
  school_id: schoolId,
  name,
});

describe('D6 cenários observados (tarefa 6.1)', () => {
  it('1. o tx expõe $transaction em tempo de execução (o tipo o omite): callback reusa a transação, lote escapa', async () => {
    const r = await ctx.runInSchool(a.id, async () => {
      // TransactionClient omite $transaction no tipo; em tempo de execução ele existe.
      const tx = ctx.db() as unknown as {
        $transaction: (arg: unknown) => Promise<unknown>;
        $queryRaw: (s: TemplateStringsArray) => Promise<unknown>;
      };
      const kind = typeof tx.$transaction;
      const outer = await signature(ctx.db());
      const viaCallback = (await tx.$transaction(async (inner: unknown) =>
        signature(inner as Parameters<typeof signature>[0]),
      )) as Awaited<ReturnType<typeof signature>>;
      const [viaBatch] = (await tx.$transaction([
        tx.$queryRaw`SELECT pg_backend_pid() AS pid, txid_current()::text AS txid,
                            current_setting('app.school_id', true) AS school`,
      ])) as [[Awaited<ReturnType<typeof signature>>]];
      return { kind, outer, viaCallback, viaBatch: viaBatch[0] };
    });
    observed['1_tx.$transaction'] = {
      runtimeType: r.kind,
      callback:
        r.viaCallback.txid === r.outer.txid
          ? 'mesma transação'
          : 'outra transação',
      batch: {
        samePid: r.viaBatch.pid === r.outer.pid,
        sameTxid: r.viaBatch.txid === r.outer.txid,
        school: r.viaBatch.school,
      },
    };
    expect(r.kind).toBe('function');
    expect(r.viaCallback.txid).toBe(r.outer.txid);
    // ESCAPE: a forma em lote roda em outra conexão e transação, sem contexto de escola.
    expect(r.viaBatch.txid).not.toBe(r.outer.txid);
    expect(r.viaBatch.school ?? '').toBe('');
  });

  it(
    '2. $transaction raiz dentro do contexto com max: 1 termina em erro de maxWait, sem travar',
    { timeout: 20_000 },
    async () => {
      const single = createPrisma(APP_ROLE, 1);
      const singleCtx = createSchoolContext(single.prisma);
      try {
        const started = Date.now();
        const info = await captureError(() =>
          singleCtx.runInSchool(a.id, () =>
            single.prisma.$transaction(async (tx) => tx.spike_class.count(), {
              maxWait: 1_000,
            }),
          ),
        );
        const elapsed = Date.now() - started;
        observed['2_root_tx_inside_context_max1'] = {
          ...info,
          elapsedMs: elapsed,
        };
        expect(info.prismaCode).toBeDefined();
        expect(elapsed).toBeLessThan(10_000);
      } finally {
        await single.close();
      }
    },
  );

  it('3. runInSchool aninhado com a mesma escola junta-se à transação externa', async () => {
    const r = await ctx.runInSchool(a.id, async () => {
      const outer = await signature(ctx.db());
      const inner = await ctx.runInSchool(a.id, async () =>
        signature(ctx.db()),
      );
      return { outer, inner };
    });
    observed['3_same_school'] =
      r.inner.txid === r.outer.txid
        ? 'junta-se (mesmo txid e pid)'
        : 'outra transação';
    expect(r.inner.txid).toBe(r.outer.txid);
    expect(r.inner.pid).toBe(r.outer.pid);
  });

  it('4. runInSchool aninhado com outra escola lança erro e a transação externa é desfeita', async () => {
    const created = newClass(a.id, 'externa');
    const error = await ctx
      .runInSchool(a.id, async () => {
        await ctx.db().spike_class.create({ data: created });
        await ctx.runInSchool(b.id, async () => 1);
      })
      .then(
        () => null,
        (e: unknown) => e,
      );
    observed['4_other_school'] =
      error instanceof SchoolContextError ? error.code : describeError(error);
    expect(error).toMatchObject({ code: 'SCHOOL_SWITCH' });
    expect(await ownerCount('spike_class', a.id, 'id = $1', [created.id])).toBe(
      0,
    );
  });

  it('5. savepoints: tx.$transaction(callback) aninhado desfaz só o trecho interno; SAVEPOINT em SQL cru também funciona', async () => {
    const kept = newClass(a.id, 'mantida');
    const undone = newClass(a.id, 'desfeita');
    const rawKept = newClass(a.id, 'mantida-raw');
    const rawUndone = newClass(a.id, 'desfeita-raw');
    const innerError = await ctx.runInSchool(a.id, async () => {
      const db = ctx.db();
      const withNested = db as unknown as {
        $transaction: (
          fn: (t: typeof db) => Promise<unknown>,
        ) => Promise<unknown>;
      };
      await db.spike_class.create({ data: kept });
      const err = await withNested
        .$transaction(async (inner) => {
          await inner.spike_class.create({ data: undone });
          throw new Error('falha interna');
        })
        .then(
          () => null,
          (e: Error) => e.message,
        );
      await db.spike_class.create({ data: rawKept });
      await db.$executeRaw`SAVEPOINT sp1`;
      await db.spike_class.create({ data: rawUndone });
      await db.$executeRaw`ROLLBACK TO SAVEPOINT sp1`;
      return err;
    });
    observed['5_savepoints'] =
      'tx.$transaction(callback) aninhado = savepoint (erro interno desfaz só o trecho); SAVEPOINT cru também funciona';
    expect(innerError).toBe('falha interna');
    expect(
      await ownerCount('spike_class', a.id, 'id = ANY($1)', [
        [kept.id, rawKept.id],
      ]),
    ).toBe(2);
    expect(
      await ownerCount('spike_class', a.id, 'id = ANY($1)', [
        [undone.id, rawUndone.id],
      ]),
    ).toBe(0);
  });
});

describe('AC-16 regra de compartilhamento (tarefa 6.2)', () => {
  // Repositório de teste: nunca abre transação, usa db().
  const classRepo = {
    create: (data: ReturnType<typeof newClass>) =>
      ctx.db().spike_class.create({ data }),
  };
  // Serviço que define fronteira própria e pode ser chamado dentro de outra.
  const createInSchool = (
    schoolId: string,
    data: ReturnType<typeof newClass>,
  ) => ctx.runInSchool(schoolId, () => classRepo.create(data));

  it('serviço chamado dentro de outro contexto da mesma escola usa a mesma transação', async () => {
    const outer = newClass(a.id, 'externa');
    const inner = newClass(a.id, 'interna');
    await ctx.runInSchool(a.id, async () => {
      await classRepo.create(outer);
      await createInSchool(a.id, inner);
    });
    expect(
      await ownerCount('spike_class', a.id, 'id = ANY($1)', [
        [outer.id, inner.id],
      ]),
    ).toBe(2);
  });

  it('falha no trecho interno não capturada: rollback total', async () => {
    const outer = newClass(a.id, 'externa');
    const inner = newClass(a.id, 'interna');
    await expect(
      ctx.runInSchool(a.id, async () => {
        await classRepo.create(outer);
        await ctx.runInSchool(a.id, async () => {
          await classRepo.create(inner);
          throw new Error('falha interna');
        });
      }),
    ).rejects.toThrow('falha interna');
    expect(
      await ownerCount('spike_class', a.id, 'id = ANY($1)', [
        [outer.id, inner.id],
      ]),
    ).toBe(0);
  });

  it('falha no trecho interno capturada pelo chamador externo: rollback total mesmo assim', async () => {
    const outer = newClass(a.id, 'externa');
    const inner = newClass(a.id, 'interna');
    const error = await ctx
      .runInSchool(a.id, async () => {
        await classRepo.create(outer);
        await ctx
          .runInSchool(a.id, async () => {
            await classRepo.create(inner);
            throw new Error('falha interna');
          })
          .catch(() => undefined); // o chamador externo engole o erro
        return 'externo terminou';
      })
      .then(
        () => null,
        (e: unknown) => e,
      );
    observed['ac16_inner_caught'] =
      error instanceof SchoolContextError ? error.code : String(error);
    expect(error).toMatchObject({ code: 'NESTED_FAILURE' });
    expect(
      await ownerCount('spike_class', a.id, 'id = ANY($1)', [
        [outer.id, inner.id],
      ]),
    ).toBe(0);
  });

  it('chamada aninhada bem-sucedida não encerra a store nem invalida a transação externa', async () => {
    const before = newClass(a.id, 'antes');
    const inside = newClass(a.id, 'dentro');
    const after = newClass(a.id, 'depois');
    const r = await ctx.runInSchool(a.id, async () => {
      const outerSig = await signature(ctx.db());
      await classRepo.create(before);
      const innerSig = await createInSchool(a.id, inside).then(() =>
        signature(ctx.db()),
      );
      // Depois do retorno: a store continua aberta e db() devolve o mesmo tx.
      const store = ctx.currentStore();
      const afterSig = await signature(ctx.db());
      await classRepo.create(after);
      return { outerSig, innerSig, afterSig, closed: store?.closed };
    });
    observed['ac16_store_after_nested_success'] = {
      closed: r.closed,
      sameTxid: r.afterSig.txid === r.outerSig.txid,
    };
    expect(r.closed).toBe(false);
    expect(r.innerSig.txid).toBe(r.outerSig.txid);
    expect(r.afterSig.txid).toBe(r.outerSig.txid);
    expect(r.afterSig.pid).toBe(r.outerSig.pid);
    expect(
      await ownerCount('spike_class', a.id, 'id = ANY($1)', [
        [before.id, inside.id, after.id],
      ]),
    ).toBe(3);
  });

  it('chamada aninhada que falha e é capturada: db() segue disponível até o fim, e o resultado é rollback total', async () => {
    const before = newClass(a.id, 'antes');
    const inside = newClass(a.id, 'dentro');
    const after = newClass(a.id, 'depois');
    let afterFailure:
      | { closed: boolean | undefined; txid: string; outerTxid: string }
      | undefined;
    const error = await ctx
      .runInSchool(a.id, async () => {
        const outerTxid = (await signature(ctx.db())).txid;
        await classRepo.create(before);
        await ctx
          .runInSchool(a.id, async () => {
            await classRepo.create(inside);
            throw new Error('falha interna');
          })
          .catch(() => undefined);
        // A falha interna não encerrou a store: db() funciona e escreve na mesma transação.
        const closed = ctx.currentStore()?.closed;
        const txid = (await signature(ctx.db())).txid;
        await classRepo.create(after);
        afterFailure = { closed, txid, outerTxid };
      })
      .then(
        () => null,
        (e: unknown) => e,
      );
    observed['ac16_store_after_nested_failure'] = {
      ...afterFailure,
      result: (error as { code?: string })?.code,
    };
    expect(afterFailure?.closed).toBe(false);
    expect(afterFailure?.txid).toBe(afterFailure?.outerTxid);
    expect(error).toMatchObject({ code: 'NESTED_FAILURE' });
    expect(
      await ownerCount('spike_class', a.id, 'id = ANY($1)', [
        [before.id, inside.id, after.id],
      ]),
    ).toBe(0);
  });

  it('outra escola dentro do contexto: erro', async () => {
    await expect(
      ctx.runInSchool(a.id, () => createInSchool(b.id, newClass(b.id, 'x'))),
    ).rejects.toMatchObject({
      code: 'SCHOOL_SWITCH',
    });
  });
});
