// AC-10 (design D5): pool pequeno (max: 2), 3 escolas, 60 transações concorrentes com
// pg_sleep aleatório, 20 iterações. Nenhuma leitura ou escrita cruzada, e reutilização de
// conexões provada por transações > pids distintos.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrisma, type SpikePrisma } from './clients.js';
import { createSchoolContext, type SchoolContext } from './context.js';
import { ownerCount, seedSchools, type SeededSchool } from './fixtures.js';
import { APP_ROLE } from './safety.js';

const ITERATIONS = 20;
const TRANSACTIONS = 60;

let app: SpikePrisma;
let ctx: SchoolContext;
let schools: SeededSchool[];

beforeAll(async () => {
  schools = await seedSchools(3, 4);
  app = createPrisma(APP_ROLE, 2);
  ctx = createSchoolContext(app.prisma, { maxWait: 30_000, timeout: 30_000 });
});

afterAll(async () => {
  await app.close();
});

describe('AC-10 pool pequeno e concorrência', () => {
  it(
    `max: 2, 3 escolas, ${TRANSACTIONS} transações, ${ITERATIONS} iterações`,
    { timeout: 300_000 },
    async () => {
      const inserted = new Map(schools.map((s) => [s.id, 0]));
      const pids = new Set<number>();
      let transactions = 0;

      for (let iteration = 0; iteration < ITERATIONS; iteration++) {
        const runs = Array.from({ length: TRANSACTIONS }, (_, i) => {
          const school = schools[i % schools.length]!;
          return ctx.runInSchool(school.id, async () => {
            const db = ctx.db();
            const before = await db.$queryRaw<
              Array<{ school_id: string; pid: number }>
            >`
            SELECT school_id::text, pg_backend_pid() AS pid FROM spike_class`;
            const id = crypto.randomUUID();
            await db.spike_class.create({
              data: { id, school_id: school.id, name: `it${iteration}-tx${i}` },
            });
            await db.$queryRaw`SELECT pg_sleep(${Math.random() * 0.02})::text`;
            const after = await db.spike_class.findMany({
              select: { id: true, school_id: true },
            });
            return {
              school: school.id,
              pid: before[0]?.pid,
              before,
              after,
              id,
            };
          });
        });
        const results = await Promise.all(runs);

        for (const r of results) {
          transactions++;
          if (r.pid !== undefined) pids.add(r.pid);
          expect(
            r.before.every((row) => row.school_id === r.school),
            `iteração ${iteration}: leitura cruzada`,
          ).toBe(true);
          expect(
            r.after.every((row) => row.school_id === r.school),
            `iteração ${iteration}: leitura cruzada`,
          ).toBe(true);
          expect(r.after.some((row) => row.id === r.id)).toBe(true);
          inserted.set(r.school, inserted.get(r.school)! + 1);
        }
      }

      // Escritas: cada escola tem exatamente as suas turmas, nenhuma de outra escola.
      for (const s of schools) {
        const own = await ownerCount('spike_class', s.id);
        expect(own, `escola ${s.id}`).toBe(
          s.classIds.length + inserted.get(s.id)!,
        );
      }
      expect(transactions).toBe(ITERATIONS * TRANSACTIONS);
      expect(pids.size).toBeLessThanOrEqual(2);
      expect(transactions).toBeGreaterThan(pids.size);
      console.info(
        `[AC-10] ${transactions} transações em ${pids.size} pids distintos`,
      );
    },
  );
});
