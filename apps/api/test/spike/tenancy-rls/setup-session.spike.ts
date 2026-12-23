// Tarefa 2.3 (design D1): recusa sem SPIKE_ADMIN_DATABASE_URL e advisory lock preso
// à MESMA sessão administrativa do começo ao fim do setup.
import { describe, expect, inject, it } from 'vitest';
import { runSetup, type PauseInfo } from './admin.js';
import { adminQuery } from './harness.js';
import { LOCK_KEY, SpikeSafetyError } from './safety.js';

describe('setup: sessão administrativa única', () => {
  it('recusa rodar sem SPIKE_ADMIN_DATABASE_URL (sem fallback para DATABASE_URL)', async () => {
    const db = inject('spikeDb');
    await expect(
      runSetup({
        ownerPassword: db.ownerPassword,
        appPassword: db.appPassword,
        env: { DATABASE_URL: process.env.DATABASE_URL },
      }),
    ).rejects.toBeInstanceOf(SpikeSafetyError);
  });

  it('mantém o advisory lock no mesmo pid em P1, P2, P4 e P5', async () => {
    const db = inject('spikeDb');
    const seen: Array<PauseInfo & { holders: number[] }> = [];
    await runSetup({
      ownerPassword: db.ownerPassword,
      appPassword: db.appPassword,
      onCheckpoint: async (info) => {
        const rows = await adminQuery<{ pid: number }>(
          `SELECT pid FROM pg_locks
            WHERE locktype = 'advisory' AND classid = 0 AND objid = $1 AND objsubid = 1 AND granted`,
          [LOCK_KEY],
        );
        seen.push({ ...info, holders: rows.map((r) => r.pid) });
      },
    });
    expect(seen.map((s) => s.point)).toEqual(['P1', 'P2', 'P4', 'P5']);
    const adminPid = seen[0]!.adminPid;
    for (const s of seen) {
      expect(s.adminPid).toBe(adminPid);
      expect(s.holders).toEqual([adminPid]);
    }
    // Ao fim do setup, o lock foi liberado e a sessão fechada.
    const after = await adminQuery(
      `SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND classid = 0 AND objid = $1`,
      [LOCK_KEY],
    );
    expect(after).toHaveLength(0);
  });
});
