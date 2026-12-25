// AC-01 a AC-03 (design D3, D4): adapter real, set_config na transação interativa e
// mesmo cliente transacional obtido via db() dentro de runInSchool.
import { readFileSync } from 'node:fs';
import { PrismaPg } from '@prisma/adapter-pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Prisma } from '../../../generated/spike-rls/client.js';
import { createPrisma, ownerClient, type SpikePrisma } from './clients.js';
import { createSchoolContext, type SchoolContext } from './context.js';
import { seedSchools, type SeededSchool } from './fixtures.js';
import { APP_ROLE } from './safety.js';
import { signature, type Signature } from './signature.js';

let app: SpikePrisma;
let ctx: SchoolContext;
let schools: SeededSchool[];

beforeAll(async () => {
  schools = await seedSchools(2, 5);
  app = createPrisma(APP_ROLE, 2);
  ctx = createSchoolContext(app.prisma);
});

afterAll(async () => {
  await app.close();
});

describe('AC-01 driver adapter real', () => {
  it('cliente instanciado com PrismaPg 7.10.1, Prisma 7.10.1, conectado ao PostgreSQL 17 do compose', async () => {
    const pkg = JSON.parse(
      readFileSync(
        new URL(
          '../../../node_modules/@prisma/adapter-pg/package.json',
          import.meta.url,
        ),
        'utf8',
      ),
    ) as { version: string };
    expect(pkg.version).toBe('7.10.1');
    expect(Prisma.prismaVersion.client).toBe('7.10.1');
    expect(app.adapter).toBeInstanceOf(PrismaPg);
    expect(app.adapter.adapterName).toBe('@prisma/adapter-pg');

    const [row] = await app.prisma.$queryRaw<
      Array<{ version: string; user: string }>
    >`
      SELECT version() AS version, current_user AS user`;
    expect(row!.version).toMatch(/^PostgreSQL 17\./);
    expect(row!.user).toBe(APP_ROLE);
    // A conexão veio do pool externo entregue ao adapter.
    expect(app.pool.totalCount).toBeGreaterThan(0);
  });
});

describe('AC-02 set_config em transação interativa', () => {
  it('db() vê app.school_id = A em todas as queries e só as linhas de A', async () => {
    const [a, b] = schools as [SeededSchool, SeededSchool];
    const result = await ctx.runInSchool(a.id, async () => {
      const first = await signature(ctx.db());
      const rows = await ctx
        .db()
        .spike_class.findMany({ select: { id: true, school_id: true } });
      const count = await ctx.db().spike_class.count();
      const second = await signature(ctx.db());
      return { first, second, rows, count };
    });
    expect(result.first.school).toBe(a.id);
    expect(result.second.school).toBe(a.id);
    expect(result.rows.map((r) => r.id).sort()).toEqual([...a.classIds].sort());
    expect(result.rows.every((r) => r.school_id === a.id)).toBe(true);
    expect(result.count).toBe(a.classIds.length);
    expect(result.rows.some((r) => b.classIds.includes(r.id))).toBe(false);
  });
});

describe('AC-03 mesmo cliente transacional', () => {
  it('mesmo pid e txid em todas as queries, e leitura da própria escrita não commitada', async () => {
    const [a] = schools as [SeededSchool];
    const newId = crypto.randomUUID();
    const outside = await ownerClient();
    try {
      const result = await ctx.runInSchool(a.id, async () => {
        const sigs: Signature[] = [await signature(ctx.db())];
        await ctx.db().spike_class.create({
          data: { id: newId, school_id: a.id, name: 'nova' },
        });
        sigs.push(await signature(ctx.db()));
        const seenInside = await ctx
          .db()
          .spike_class.findUnique({ where: { id: newId } });
        sigs.push(await signature(ctx.db()));

        // Outra conexão, no contexto de A, ainda não enxerga a linha: não foi commitada.
        await outside.query('BEGIN');
        await outside.query(`SELECT set_config('app.school_id', $1, true)`, [
          a.id,
        ]);
        const { rowCount } = await outside.query(
          'SELECT 1 FROM spike_class WHERE id = $1',
          [newId],
        );
        await outside.query('COMMIT');
        return { sigs, seenInside, seenOutside: rowCount };
      });

      expect(new Set(result.sigs.map((s) => s.pid)).size).toBe(1);
      expect(new Set(result.sigs.map((s) => s.txid)).size).toBe(1);
      expect(result.sigs.every((s) => s.school === a.id)).toBe(true);
      expect(result.seenInside?.id).toBe(newId);
      expect(result.seenOutside).toBe(0);
    } finally {
      await outside.end();
    }
  });
});
