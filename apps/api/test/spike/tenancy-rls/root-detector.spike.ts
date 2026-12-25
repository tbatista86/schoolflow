// AC-19 (design D11): sob concorrência, os repositórios corretos nunca usam o cliente raiz.
// Três mecanismos: cliente raiz vigiado, assinatura transacional por operação e controle
// negativo (repositório defeituoso que precisa ser detectado).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrisma, type SpikePrisma } from './clients.js';
import { createSchoolContext, type SchoolContext } from './context.js';
import { seedSchools, type SeededSchool } from './fixtures.js';
import { APP_ROLE } from './safety.js';
import {
  watchRoot,
  WatchedRootError,
  type WatchedRoot,
} from './watched-root.js';

interface OpSig {
  txid: string;
  school: string | null;
  n: number;
}

let app: SpikePrisma;
let watched: WatchedRoot;
let ctx: SchoolContext;
let schools: SeededSchool[];

/** Operação de repositório correta: via db(), com a assinatura na mesma query. */
async function correctOp(c: SchoolContext): Promise<OpSig> {
  const sleep = Math.random() * 0.02;
  const [row] = await c.db().$queryRaw<OpSig[]>`
    SELECT txid_current()::text AS txid, current_setting('app.school_id', true) AS school,
           (SELECT count(*)::int FROM spike_class) AS n, pg_sleep(${sleep})::text AS _s`;
  return row!;
}

/** Repositório defeituoso: usa o cliente raiz (vigiado) em vez de db(). */
async function defectiveOp(root: WatchedRoot): Promise<number> {
  return root.client.spike_class.count();
}

beforeAll(async () => {
  schools = await seedSchools(3, 4);
  app = createPrisma(APP_ROLE, 2);
  watched = watchRoot(app.prisma);
  ctx = createSchoolContext(watched.client, {
    maxWait: 30_000,
    timeout: 30_000,
  });
});

afterAll(async () => {
  await app.close();
});

describe('AC-19 controle negativo do detector', () => {
  it('o repositório defeituoso é contado e recusado; os acessos permitidos não contam', async () => {
    watched.reset();
    const school = schools[0]!;
    const error = await ctx.runInSchool(school.id, async () => {
      await correctOp(ctx); // não conta
      return defectiveOp(watched).then(
        () => null,
        (e: unknown) => e,
      );
    });
    expect(error).toBeInstanceOf(WatchedRootError);
    expect(watched.hits).toEqual(['spike_class']);
  });
});

describe('AC-19 carga concorrente', () => {
  const ITERATIONS = 20;
  const CONTEXTS = 60;
  const DEFECTIVE_PER_ITERATION = 3;

  it(
    `max: 2, 3 escolas, ${CONTEXTS} contextos, ${ITERATIONS} iterações`,
    { timeout: 300_000 },
    async () => {
      let totalOps = 0;
      for (let iteration = 0; iteration < ITERATIONS; iteration++) {
        watched.reset();
        const defectiveIdx = new Set(
          Array.from({ length: DEFECTIVE_PER_ITERATION }, (_, k) =>
            Math.floor(
              ((k + Math.random()) * CONTEXTS) / DEFECTIVE_PER_ITERATION,
            ),
          ),
        );

        const runs = Array.from({ length: CONTEXTS }, (_, i) => {
          const school = schools[i % schools.length]!;
          return ctx.runInSchool(school.id, async () => {
            const base = await correctOp(ctx);
            const sigs: OpSig[] = [base];
            sigs.push(await correctOp(ctx)); // await sequencial
            const nested = await Promise.all([
              correctOp(ctx),
              Promise.all([correctOp(ctx), correctOp(ctx)]),
            ]); // Promise.all aninhado
            sigs.push(nested[0], ...nested[1]);
            sigs.push(
              await new Promise<OpSig>((r, j) =>
                setImmediate(() => correctOp(ctx).then(r, j)),
              ),
            );

            let defective: unknown = 'não executado';
            if (defectiveIdx.has(i))
              defective = await defectiveOp(watched).then(
                () => null,
                (e: unknown) => e,
              );
            return { school: school.id, base, sigs, defective };
          });
        });
        const results = await Promise.all(runs);

        // Zero acessos dos repositórios corretos: só os defeituosos aparecem no contador.
        expect(watched.hits, `iteração ${iteration}`).toHaveLength(
          defectiveIdx.size,
        );
        for (const [i, r] of results.entries()) {
          if (defectiveIdx.has(i))
            expect(r.defective, `iteração ${iteration}`).toBeInstanceOf(
              WatchedRootError,
            );
          expect(r.base.school).toBe(r.school);
          for (const sig of r.sigs) {
            expect(sig.txid, `iteração ${iteration}, contexto ${i}`).toBe(
              r.base.txid,
            );
            expect(sig.school, `iteração ${iteration}, contexto ${i}`).toBe(
              r.school,
            );
            expect(sig.n).toBe(4);
            totalOps++;
          }
        }
        // Transações distintas por contexto.
        expect(new Set(results.map((r) => r.base.txid)).size).toBe(CONTEXTS);
      }
      console.info(
        `[AC-19] ${ITERATIONS} iterações, ${totalOps} operações verificadas, ${ITERATIONS * DEFECTIVE_PER_ITERATION} acessos defeituosos detectados`,
      );
    },
  );
});
