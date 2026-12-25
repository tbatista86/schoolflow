// Variante com parâmetro tx explícito nos repositórios de teste (design D3/D6), cobrindo os
// mesmos cenários de AC-02 e AC-03, para comparar com db().
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrisma, ownerClient, type SpikePrisma } from './clients.js';
import { SchoolContextError, withSchoolTx, type Tx } from './context.js';
import { seedSchools, type SeededSchool } from './fixtures.js';
import { APP_ROLE } from './safety.js';
import { signature } from './signature.js';

// Repositório de teste: recebe o cliente por parâmetro em cada operação.
const classRepo = {
  list: (tx: Tx) =>
    tx.spike_class.findMany({ select: { id: true, school_id: true } }),
  count: (tx: Tx) => tx.spike_class.count(),
  create: (tx: Tx, data: { id: string; school_id: string; name: string }) =>
    tx.spike_class.create({ data }),
  find: (tx: Tx, id: string) => tx.spike_class.findUnique({ where: { id } }),
};

let app: SpikePrisma;
let schools: SeededSchool[];

beforeAll(async () => {
  schools = await seedSchools(2, 5);
  app = createPrisma(APP_ROLE, 2);
});

afterAll(async () => {
  await app.close();
});

describe('variante tx explícito: cenários de AC-02', () => {
  it('app.school_id = A em todas as queries e só as linhas de A', async () => {
    const [a, b] = schools as [SeededSchool, SeededSchool];
    const result = await withSchoolTx(app.prisma, a.id, async (tx) => ({
      first: await signature(tx),
      rows: await classRepo.list(tx),
      count: await classRepo.count(tx),
      second: await signature(tx),
    }));
    expect(result.first.school).toBe(a.id);
    expect(result.second.school).toBe(a.id);
    expect(result.rows.map((r) => r.id).sort()).toEqual([...a.classIds].sort());
    expect(result.rows.some((r) => b.classIds.includes(r.id))).toBe(false);
    expect(result.count).toBe(a.classIds.length);
  });

  it('id ausente ou inválido falha antes de qualquer query', async () => {
    for (const bad of [undefined, '', 'nao-uuid']) {
      await expect(
        withSchoolTx(app.prisma, bad, async () => 1),
      ).rejects.toBeInstanceOf(SchoolContextError);
    }
  });
});

describe('variante tx explícito: cenários de AC-03', () => {
  it('mesmo pid e txid, e leitura da própria escrita não commitada', async () => {
    const [a] = schools as [SeededSchool];
    const id = crypto.randomUUID();
    const outside = await ownerClient();
    try {
      const result = await withSchoolTx(app.prisma, a.id, async (tx) => {
        const sigs = [await signature(tx)];
        await classRepo.create(tx, { id, school_id: a.id, name: 'nova' });
        sigs.push(await signature(tx));
        const seen = await classRepo.find(tx, id);
        sigs.push(await signature(tx));
        await outside.query('BEGIN');
        await outside.query(`SELECT set_config('app.school_id', $1, true)`, [
          a.id,
        ]);
        const { rowCount } = await outside.query(
          'SELECT 1 FROM spike_class WHERE id = $1',
          [id],
        );
        await outside.query('COMMIT');
        return { sigs, seen, seenOutside: rowCount };
      });
      expect(new Set(result.sigs.map((s) => s.pid)).size).toBe(1);
      expect(new Set(result.sigs.map((s) => s.txid)).size).toBe(1);
      expect(result.sigs.every((s) => s.school === a.id)).toBe(true);
      expect(result.seen?.id).toBe(id);
      expect(result.seenOutside).toBe(0);
    } finally {
      await outside.end();
    }
  });

  it('a garantia depende do chamador: o repositório aceita o cliente raiz e então lê zero linhas', async () => {
    // Nada no tipo impede passar o cliente raiz (PrismaClient é atribuível a Tx).
    const rows = await classRepo.list(app.prisma);
    expect(rows).toEqual([]);
  });
});
