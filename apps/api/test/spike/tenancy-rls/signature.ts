// Assinatura transacional de D4: pid, transação e escola vistos por uma query.
import type { Tx } from './context.js';

export interface Signature {
  pid: number;
  txid: string;
  school: string | null;
}

export async function signature(tx: Tx): Promise<Signature> {
  const [row] = await tx.$queryRaw<Signature[]>`
    SELECT pg_backend_pid() AS pid, txid_current()::text AS txid,
           current_setting('app.school_id', true) AS school`;
  return row!;
}
