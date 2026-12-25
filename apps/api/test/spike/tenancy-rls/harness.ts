// Utilitários dos testes da prova. Usa conexões administrativas curtas, separadas da
// sessão administrativa do setup, só para observar o catálogo e montar fixtures.
import 'dotenv/config';
import pg from 'pg';
import { inject } from 'vitest';
import { runSetup } from './admin.js';
import { validateAdminEnv } from './safety.js';

export function adminParams() {
  return validateAdminEnv(process.env);
}

/** Executa uma consulta numa conexão administrativa curta (observador). */
export async function adminQuery<
  T extends pg.QueryResultRow = pg.QueryResultRow,
>(sql: string, values?: unknown[], database?: string): Promise<T[]> {
  const p = adminParams();
  const client = new pg.Client({
    host: p.host,
    port: p.port,
    user: p.user,
    password: p.password,
    database: database ?? p.adminDb,
    application_name: 'tenancy-rls-spike-observer',
  });
  await client.connect();
  try {
    const result = await client.query<T>(sql, values);
    return result.rows;
  } finally {
    await client.end();
  }
}

/**
 * Recria o ambiente completo da prova com as MESMAS senhas fornecidas pelo globalSetup,
 * para que os arquivos seguintes continuem funcionando depois de testes de ciclo de vida.
 */
export async function restoreSpikeEnvironment(): Promise<void> {
  const db = inject('spikeDb');
  await runSetup({
    ownerPassword: db.ownerPassword,
    appPassword: db.appPassword,
  });
}
