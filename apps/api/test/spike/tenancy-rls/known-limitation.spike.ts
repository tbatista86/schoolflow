// LIMITAÇÃO CONHECIDA (design D10, AC-18). Estes testes DEVEM PASSAR: demonstram que a
// GUC app.school_id é controlada pela aplicação. Se algum falhar, o bypass deixou de
// funcionar e a seção D10 do design precisa ser revista.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPrisma, type SpikePrisma } from './clients.js';
import { createSchoolContext, type SchoolContext } from './context.js';
import { ownerCount, seedSchools, type SeededSchool } from './fixtures.js';
import { APP_ROLE } from './safety.js';
import { signature } from './signature.js';

const D10 =
  'limitação conhecida D10: a GUC app.school_id é controlada pela aplicação';

let app: SpikePrisma;
let ctx: SchoolContext;
let a: SeededSchool;
let b: SeededSchool;

beforeAll(() => {
  app = createPrisma(APP_ROLE, 2);
  ctx = createSchoolContext(app.prisma);
});

beforeEach(async () => {
  [a, b] = (await seedSchools(2, 3)) as [SeededSchool, SeededSchool];
});

afterAll(async () => {
  await app.close();
});

describe('limitação conhecida (D10): AC-18, esperado para passar', () => {
  it('(a) set_config(B, true) pelo tx dentro de runInSchool(A) lê e escreve linhas de B', async () => {
    const id = crypto.randomUUID();
    const r = await ctx.runInSchool(a.id, async () => {
      const tx = ctx.db();
      await tx.$queryRaw`SELECT set_config('app.school_id', ${b.id}, true)`;
      const rows = await tx.spike_class.findMany({
        select: { school_id: true },
      });
      await tx.spike_class.create({
        data: { id, school_id: b.id, name: 'escrita via GUC trocada' },
      });
      return rows;
    });
    expect(r.length, `${D10}: deveria ler as linhas de B`).toBe(
      b.classIds.length,
    );
    expect(
      r.every((row) => row.school_id === b.id),
      D10,
    ).toBe(true);
    expect(
      await ownerCount('spike_class', b.id, 'id = $1', [id]),
      `${D10}: deveria ter escrito em B`,
    ).toBe(1);
  });

  it('(b) set_config(B, false) em nível de sessão persiste na conexão (max: 1) e vaza para a transação seguinte', async () => {
    const single = createPrisma(APP_ROLE, 1);
    try {
      const [first] = await single.prisma.$queryRaw<Array<{ pid: number }>>`
        SELECT pg_backend_pid() AS pid, set_config('app.school_id', ${b.id}, false)`;
      const next = await single.prisma.$transaction(async (tx) => ({
        sig: await signature(tx),
        rows: await tx.spike_class.findMany({ select: { school_id: true } }),
      }));
      expect(next.sig.pid, `${D10}: mesma conexão física`).toBe(first!.pid);
      expect(
        next.sig.school,
        `${D10}: a configuração de sessão sobreviveu`,
      ).toBe(b.id);
      expect(
        next.rows.length,
        `${D10}: transação sem contexto lê linhas de B`,
      ).toBe(b.classIds.length);
    } finally {
      // Descarta a conexão contaminada.
      await single.close();
    }
  });
});
