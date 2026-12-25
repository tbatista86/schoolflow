// AC-04 (propagação explícita, não presumida) e AC-05 (store vazada após o commit).
// Cada caminho registra se a store do AsyncLocalStorage chegou; onde não chega, db() lança
// erro e nunca cai no cliente raiz.
import { EventEmitter } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrisma, type SpikePrisma } from './clients.js';
import {
  createSchoolContext,
  SchoolContextError,
  type SchoolContext,
} from './context.js';
import { ownerCount, seedSchools, type SeededSchool } from './fixtures.js';
import { APP_ROLE } from './safety.js';
import { signature, type Signature } from './signature.js';

let app: SpikePrisma;
let ctx: SchoolContext;
let school: SeededSchool;

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

type Outcome =
  { propagated: true; sig: Signature } | { propagated: false; error: string };

/** Tenta usar db() no ponto atual: assinatura se a store chegou, código do erro se não. */
async function probe(c: SchoolContext): Promise<Outcome> {
  let tx;
  try {
    tx = c.db();
  } catch (error) {
    if (error instanceof SchoolContextError)
      return { propagated: false, error: error.code };
    throw error;
  }
  return { propagated: true, sig: await signature(tx) };
}

const report: Record<string, string> = {};

beforeAll(async () => {
  [school] = (await seedSchools(1, 3)) as [SeededSchool];
  app = createPrisma(APP_ROLE, 2);
  ctx = createSchoolContext(app.prisma);
});

afterAll(async () => {
  console.info(
    `[AC-04/05] propagação da store por caminho:\n${JSON.stringify(report, null, 2)}`,
  );
  await app.close();
});

describe('AC-04 propagação explícita, não presumida', () => {
  it('await sequencial, Promise.all, setTimeout, setImmediate e listener emitido no contexto', async () => {
    const outcomes = await ctx.runInSchool(school.id, async () => {
      const base = await signature(ctx.db());
      const seq1 = await probe(ctx);
      const seq2 = await probe(ctx);
      const all = await Promise.all([
        probe(ctx),
        probe(ctx),
        Promise.all([probe(ctx), probe(ctx)]).then(([o]) => o!),
      ]);
      const timeout = await new Promise<Outcome>((r) =>
        setTimeout(() => void probe(ctx).then(r), 5),
      );
      const immediate = await new Promise<Outcome>((r) =>
        setImmediate(() => void probe(ctx).then(r)),
      );

      const emitter = new EventEmitter();
      const fromListener = new Promise<Outcome>((r) =>
        emitter.once('go', () => void probe(ctx).then(r)),
      );
      emitter.emit('go');
      return {
        base,
        cases: {
          seq1,
          seq2,
          all0: all[0],
          all1: all[1],
          allNested: all[2],
          timeout,
          immediate,
          listenerEmittedInside: await fromListener,
        },
      };
    });

    for (const [name, outcome] of Object.entries(outcomes.cases)) {
      report[name] = outcome.propagated
        ? 'propagou (mesmo txid)'
        : `não propagou: ${outcome.error}`;
      expect(outcome.propagated, name).toBe(true);
      if (outcome.propagated) {
        expect(outcome.sig.txid, name).toBe(outcomes.base.txid);
        expect(outcome.sig.pid, name).toBe(outcomes.base.pid);
        expect(outcome.sig.school, name).toBe(school.id);
      }
    }
  });

  it('listener registrado no contexto mas emitido de fora: a store não chega e db() lança erro', async () => {
    const emitter = new EventEmitter();
    const ready = deferred();
    const done = deferred<Outcome>();
    const run = ctx.runInSchool(school.id, async () => {
      emitter.once('go', () => void probe(ctx).then(done.resolve));
      ready.resolve();
      return done.promise;
    });
    await ready.promise;
    emitter.emit('go'); // emitido pelo fluxo do teste, fora de qualquer contexto
    const outcome = await run;
    report.listenerEmittedOutside = outcome.propagated
      ? 'propagou'
      : `não propagou: ${outcome.error}`;
    expect(outcome).toEqual({ propagated: false, error: 'NO_CONTEXT' });
  });

  it('contraprova: o cliente raiz dentro do contexto roda em outra transação, sem escola, e lê zero linhas', async () => {
    const result = await ctx.runInSchool(school.id, async () => {
      const inside = await signature(ctx.db());
      const rootSig = await signature(app.prisma);
      const rootRows = await app.prisma.spike_class.count();
      const ctxRows = await ctx.db().spike_class.count();
      return { inside, rootSig, rootRows, ctxRows };
    });
    report.rootClientInsideContext = `outra transação (${result.rootSig.txid} != ${result.inside.txid}), escola=${JSON.stringify(result.rootSig.school)}, ${result.rootRows} linhas`;
    expect(result.rootSig.txid).not.toBe(result.inside.txid);
    expect(result.rootSig.school ?? '').toBe('');
    expect(result.rootRows).toBe(0);
    expect(result.ctxRows).toBe(school.classIds.length);
  });
});

describe('AC-05 store vazada após o fim da transação', () => {
  it('callback agendado no contexto e executado após o commit recebe erro de db()', async () => {
    const later = deferred<Outcome>();
    await ctx.runInSchool(school.id, async () => {
      setTimeout(() => void probe(ctx).then(later.resolve), 50);
    });
    const outcome = await later.promise;
    report.callbackAfterCommit = outcome.propagated
      ? 'propagou'
      : `bloqueado: ${outcome.error}`;
    expect(outcome).toEqual({ propagated: false, error: 'CONTEXT_CLOSED' });
  });

  it('tx guardado e usado após o commit é recusado pelo Prisma, e nenhuma escrita acontece', async () => {
    let leaked!: ReturnType<SchoolContext['db']>;
    await ctx.runInSchool(school.id, async () => {
      leaked = ctx.db();
    });
    await sleep(10);
    const id = crypto.randomUUID();
    const error = await leaked.spike_class
      .create({ data: { id, school_id: school.id, name: 'vazada' } })
      .then(
        () => null,
        (e: unknown) => e as { code?: string; name?: string; message: string },
      );
    report.leakedTxAfterCommit = `Prisma: ${error?.name} ${error?.code ?? ''} ${error?.message.split('\n').at(-1) ?? ''}`;
    expect(error).not.toBeNull();
    expect(await ownerCount('spike_class', school.id, 'id = $1', [id])).toBe(0);
  });
});
