// AC-17 (design D8, D7): custo do MECANISMO COMPLETO (RLS + transação + set_config + ALS)
// contra um baseline sem isolamento no banco. Não mede o custo isolado do RLS.
// Não é critério binário: os números são registrados em Findings.
import { AsyncLocalStorage } from 'node:async_hooks';
import { performance } from 'node:perf_hooks';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrisma, ownerClient, type SpikePrisma } from './clients.js';
import { createSchoolContext, type SchoolContext } from './context.js';
import { seedSchools, type SeededSchool } from './fixtures.js';
import { APP_ROLE, OWNER_ROLE } from './safety.js';

const POOL = 5;
const CONCURRENCY = 10;
const CLASSES_PER_SCHOOL = 1_000;
const WARMUP = 200;
const OPERATIONS = 2_000;

let owner: SpikePrisma;
let app: SpikePrisma;
let ctx: SchoolContext;
let schools: SeededSchool[];

// Braço D (D7): extensão que envolve cada operação numa transação em lote com set_config.
const batchAls = new AsyncLocalStorage<string>();
function batchExtended(base: SpikePrisma['prisma']) {
  return base.$extends({
    query: {
      async $allOperations({ args, query }) {
        const schoolId = batchAls.getStore();
        if (!schoolId) throw new Error('sem contexto de escola');
        const [, result] = await base.$transaction([
          base.$executeRaw`SELECT set_config('app.school_id', ${schoolId}, true)`,
          query(args),
        ]);
        return result;
      },
    },
  });
}
let ext: ReturnType<typeof batchExtended>;

interface Stats {
  arm: string;
  p50: number;
  p95: number;
  throughput: number;
}

async function measure(
  arm: string,
  op: (schoolId: string, i: number) => Promise<unknown>,
): Promise<Stats> {
  const run = async (total: number, latencies?: number[]) => {
    let next = 0;
    const worker = async () => {
      while (next < total) {
        const i = next++;
        const school = schools[i % schools.length]!.id;
        const t0 = performance.now();
        await op(school, i);
        latencies?.push(performance.now() - t0);
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  };
  await run(WARMUP);
  const latencies: number[] = [];
  const t0 = performance.now();
  await run(OPERATIONS, latencies);
  const seconds = (performance.now() - t0) / 1000;
  latencies.sort((x, y) => x - y);
  const pct = (p: number) =>
    latencies[
      Math.min(latencies.length - 1, Math.floor(p * latencies.length))
    ]!;
  return {
    arm,
    p50: pct(0.5),
    p95: pct(0.95),
    throughput: OPERATIONS / seconds,
  };
}

beforeAll(async () => {
  schools = await seedSchools(3, CLASSES_PER_SCHOOL);
  const c = await ownerClient();
  try {
    await c.query('BEGIN');
    for (const s of schools) {
      await c.query(`SELECT set_config('app.school_id', $1, true)`, [s.id]);
      await c.query(
        'INSERT INTO spike_class_baseline (id, school_id, name) SELECT id, school_id, name FROM spike_class',
      );
    }
    await c.query('COMMIT');
    await c.query('ANALYZE spike_class');
    await c.query('ANALYZE spike_class_baseline');
  } finally {
    await c.end();
  }
  owner = createPrisma(OWNER_ROLE, POOL);
  app = createPrisma(APP_ROLE, POOL);
  ctx = createSchoolContext(app.prisma, { maxWait: 30_000, timeout: 30_000 });
  ext = batchExtended(app.prisma);
}, 300_000);

afterAll(async () => {
  await owner.close();
  await app.close();
});

describe('AC-17 medição do mecanismo completo', () => {
  it(
    'braços A, B, C e D: p50, p95 e throughput, e EXPLAIN de B só registrado',
    { timeout: 600_000 },
    async () => {
      const select = { id: true, name: true } as const;
      const results: Stats[] = [];

      results.push(
        await measure('A baseline (sem RLS, sem transação, dono)', (school) =>
          owner.prisma.spike_class_baseline.findMany({
            where: { school_id: school },
            select,
          }),
        ),
      );
      results.push(
        await measure('B mecanismo completo, 1 operação', (school) =>
          ctx.runInSchool(school, () =>
            ctx
              .db()
              .spike_class.findMany({ where: { school_id: school }, select }),
          ),
        ),
      );
      results.push(
        await measure(
          'C mecanismo completo, 3 operações (2 leituras + 1 escrita)',
          (school, i) => {
            const classId = schools.find((s) => s.id === school)!.classIds[
              i % CLASSES_PER_SCHOOL
            ]!;
            return ctx.runInSchool(school, async () => {
              const db = ctx.db();
              await db.spike_class.findMany({
                where: { school_id: school },
                select,
              });
              await db.spike_class.findUnique({
                where: { id: classId },
                select,
              });
              await db.spike_class.update({
                where: { id: classId },
                data: { name: `turma ${i}` },
                select: { id: true },
              });
            });
          },
        ),
      );
      results.push(
        await measure('D extensão em lote (D7), 1 operação', (school) =>
          batchAls.run(
            school,
            async () =>
              await ext.spike_class.findMany({
                where: { school_id: school },
                select,
              }),
          ),
        ),
      );

      // Sanidade: cada braço lê as 1.000 turmas da escola.
      const school = schools[0]!.id;
      expect(
        await owner.prisma.spike_class_baseline.count({
          where: { school_id: school },
        }),
      ).toBe(CLASSES_PER_SCHOOL);
      expect(
        await ctx.runInSchool(school, () => ctx.db().spike_class.count()),
      ).toBe(CLASSES_PER_SCHOOL);
      expect(
        await batchAls.run(school, async () => await ext.spike_class.count()),
      ).toBe(CLASSES_PER_SCHOOL);

      // EXPLAIN (ANALYZE, BUFFERS) do braço B: só registro, sem asserção sobre o plano.
      const plan = await ctx.runInSchool(school, () =>
        ctx
          .db()
          .$queryRawUnsafe<Array<{ 'QUERY PLAN': string }>>(
            'EXPLAIN (ANALYZE, BUFFERS) SELECT id, name FROM spike_class WHERE school_id = $1::uuid',
            school,
          ),
      );

      // D7: a extensão usada dentro de uma transação interativa roda fora dela.
      const d7 = await ctx.runInSchool(school, async () => {
        const inside = await ctx.db().$queryRaw<
          Array<{ txid: string }>
        >`SELECT txid_current()::text AS txid`;
        // PrismaPromise é preguiçosa: precisa ser aguardada dentro do run para ver a store.
        const viaExt = await batchAls.run(
          school,
          async () =>
            await ext.$queryRaw<
              Array<{ txid: string }>
            >`SELECT txid_current()::text AS txid`,
        );
        return { inside: inside[0]!.txid, viaExt: viaExt[0]!.txid };
      });

      const a = results[0]!;
      const b = results[1]!;
      const alert = b.p95 > 2 * a.p95 || b.p95 - a.p95 > 5;
      const fmt = (n: number) => n.toFixed(2);
      console.info(
        `[AC-17] pool ${POOL}, concorrência ${CONCURRENCY}, ${schools.length} escolas x ${CLASSES_PER_SCHOOL} turmas, ` +
          `aquecimento ${WARMUP}, ${OPERATIONS} operações por braço\n` +
          `| Braço | p50 (ms) | p95 (ms) | throughput (op/s) |\n|---|---|---|---|\n` +
          results
            .map(
              (r) =>
                `| ${r.arm} | ${fmt(r.p50)} | ${fmt(r.p95)} | ${r.throughput.toFixed(0)} |`,
            )
            .join('\n') +
          `\n[AC-17] alerta de D8 (p95 de B > 2x p95 de A ou > +5 ms): ${alert ? 'SIM' : 'não'}` +
          `\n[AC-17] D7 dentro de transação interativa: txid interno ${d7.inside}, via extensão ${d7.viaExt}` +
          `\n[AC-17] EXPLAIN (ANALYZE, BUFFERS) de B:\n${plan.map((r) => r['QUERY PLAN']).join('\n')}`,
      );
      expect(results).toHaveLength(4);
      expect(d7.viaExt).not.toBe(d7.inside);
    },
  );
});
