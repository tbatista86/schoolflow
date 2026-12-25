// Sessão administrativa, regra de propriedade, recuperação e setup da prova (design D1).
// TypeScript "apagável": roda no Vitest e no processo filho do AC-21 (Node com type stripping).
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import {
  ADMIN_APP_NAME,
  APP_ROLE,
  LOCK_KEY,
  MARKER,
  OWNER_ROLE,
  TARGET_DB,
  validateAdminEnv,
  type AdminParams,
} from './safety.js';

export type PausePoint = 'P1' | 'P2' | 'P4' | 'P5';

export interface PauseInfo {
  point: PausePoint;
  runId: string;
  adminPid: number;
}

export interface RecoveryReport {
  removed: { database: boolean; app: boolean; owner: boolean };
  /** run id lido da âncora encontrada, se havia uma. */
  previousRun?: string;
}

export interface SetupOptions {
  ownerPassword: string;
  appPassword: string;
  pauseAt?: PausePoint;
  onPause?: (info: PauseInfo) => Promise<void>;
  /** Chamado em todos os pontos (P1, P2, P4, P5), para observação em processo. */
  onCheckpoint?: (info: PauseInfo) => Promise<void>;
  env?: Record<string, string | undefined>;
}

export interface SetupResult {
  runId: string;
  recovery: RecoveryReport;
  params: AdminParams;
}

/** Objeto com nome da prova que não pertence a ela: a limpeza aborta sem remover nada. */
export class ForeignObjectError extends Error {
  readonly objects: string[];
  constructor(objects: string[]) {
    super(
      `[tenancy-rls-spike] objetos alheios encontrados, nada foi removido: ${objects.join('; ')}`,
    );
    this.name = 'ForeignObjectError';
    this.objects = objects;
  }
}

const SETUP_SQL_URL = new URL('./setup.sql', import.meta.url);
const PASSWORD_RE = /^[0-9a-f]{32,}$/;

function quoteLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function assertPassword(password: string): void {
  // As senhas entram em DDL (CREATE ROLE ... PASSWORD), que não aceita parâmetros.
  if (!PASSWORD_RE.test(password)) {
    throw new Error(
      '[tenancy-rls-spike] senha de papel da prova deve ser hex aleatório',
    );
  }
}

function parseRun(comment: string | null): string | undefined {
  return comment?.match(/;run=([^;]+)/)?.[1];
}

/**
 * Abre UMA sessão administrativa (pg.Client, nunca Pool), adquire o advisory lock como
 * primeira instrução e o mantém até o fim de `fn`. Sem reconexão: se a sessão cair,
 * a fase aborta com erro.
 */
export async function withAdminSession<T>(
  params: AdminParams,
  fn: (client: pg.Client, adminPid: number) => Promise<T>,
): Promise<T> {
  const client = new pg.Client({
    host: params.host,
    port: params.port,
    user: params.user,
    password: params.password,
    database: params.adminDb,
    application_name: ADMIN_APP_NAME,
  });
  let sessionError: Error | undefined;
  client.on('error', (error) => {
    sessionError = error;
  });
  await client.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
    const { rows } = await client.query<{ db: string; pid: number }>(
      'SELECT current_database() AS db, pg_backend_pid() AS pid',
    );
    if (rows[0]?.db !== 'postgres') {
      throw new Error(
        `[tenancy-rls-spike] sessão administrativa fora de "postgres": ${rows[0]?.db}`,
      );
    }
    const result = await fn(client, rows[0].pid);
    if (sessionError) throw sessionError;
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]);
    return result;
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** Regra de propriedade + remoção na ordem banco, spike_app, âncora. */
export async function recover(client: pg.Client): Promise<RecoveryReport> {
  const roles = await client.query<{ rolname: string; comment: string | null }>(
    `SELECT rolname, shobj_description(oid, 'pg_authid') AS comment
       FROM pg_roles WHERE rolname = ANY($1)`,
    [[OWNER_ROLE, APP_ROLE]],
  );
  const dbs = await client.query<{ owner: string }>(
    `SELECT pg_get_userbyid(datdba) AS owner FROM pg_database WHERE datname = $1`,
    [TARGET_DB],
  );

  const ours = (comment: string | null) =>
    comment !== null && comment.startsWith(MARKER);
  const owner = roles.rows.find((r) => r.rolname === OWNER_ROLE);
  const app = roles.rows.find((r) => r.rolname === APP_ROLE);
  const db = dbs.rows[0];

  const foreign: string[] = [];
  if (owner && !ours(owner.comment))
    foreign.push(`papel ${OWNER_ROLE} sem marcador`);
  if (app && !ours(app.comment)) foreign.push(`papel ${APP_ROLE} sem marcador`);
  if (db) {
    const ownedByAnchor =
      db.owner === OWNER_ROLE && owner !== undefined && ours(owner.comment);
    if (!ownedByAnchor)
      foreign.push(
        `banco ${TARGET_DB} com dono ${db.owner} fora da regra de propriedade`,
      );
  }
  if (foreign.length > 0) throw new ForeignObjectError(foreign);

  const report: RecoveryReport = {
    removed: { database: false, app: false, owner: false },
    previousRun: parseRun(owner?.comment ?? null),
  };
  if (db) {
    await client.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
        WHERE datname = $1 AND pid <> pg_backend_pid()`,
      [TARGET_DB],
    );
    await client.query(`DROP DATABASE IF EXISTS ${TARGET_DB} WITH (FORCE)`);
    report.removed.database = true;
  }
  if (app) {
    await client.query(`DROP ROLE IF EXISTS ${APP_ROLE}`);
    report.removed.app = true;
  }
  if (owner) {
    await client.query(`DROP ROLE IF EXISTS ${OWNER_ROLE}`);
    report.removed.owner = true;
  }
  return report;
}

/** Teardown (e limpeza manual): sessão administrativa + lock + recuperação. */
export async function runTeardown(
  env: Record<string, string | undefined> = process.env,
): Promise<RecoveryReport> {
  const params = validateAdminEnv(env);
  return withAdminSession(params, (client) => recover(client));
}

/**
 * Setup completo (design D1, passos 1 a 6). Recupera execuções anteriores e cria os
 * recursos na mesma sessão, com o lock adquirido do começo ao fim. `pauseAt`/`onPause`
 * existem só para o AC-21: `onPause` é chamado depois do commit do passo correspondente.
 */
export async function runSetup(options: SetupOptions): Promise<SetupResult> {
  assertPassword(options.ownerPassword);
  assertPassword(options.appPassword);
  const params = validateAdminEnv(options.env ?? process.env);
  const runId = randomUUID();
  const setupSql = await readFile(SETUP_SQL_URL, 'utf8');

  return withAdminSession(params, async (client, adminPid) => {
    const pause = async (point: PausePoint) => {
      await options.onCheckpoint?.({ point, runId, adminPid });
      if (options.pauseAt === point && options.onPause) {
        await options.onPause({ point, runId, adminPid });
      }
    };

    const recovery = await recover(client);

    // Passo 1: âncora e marcador na mesma transação.
    const anchorComment = `${MARKER};run=${runId};started=${new Date().toISOString()}`;
    await client.query('BEGIN');
    await client.query(
      `CREATE ROLE ${OWNER_ROLE} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION
         PASSWORD ${quoteLiteral(options.ownerPassword)}`,
    );
    await client.query(
      `COMMENT ON ROLE ${OWNER_ROLE} IS ${quoteLiteral(anchorComment)}`,
    );
    await client.query('COMMIT');
    await pause('P1');

    // Passo 2: banco já nasce pertencendo à âncora.
    await client.query(`CREATE DATABASE ${TARGET_DB} OWNER ${OWNER_ROLE}`);
    await pause('P2');

    // Passo 3: comentário do banco (só diagnóstico).
    await client.query(
      `COMMENT ON DATABASE ${TARGET_DB} IS ${quoteLiteral(`${MARKER};run=${runId}`)}`,
    );

    // Passo 4: papel de aplicação e marcador na mesma transação.
    await client.query('BEGIN');
    await client.query(
      `CREATE ROLE ${APP_ROLE} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT NOREPLICATION
         PASSWORD ${quoteLiteral(options.appPassword)}`,
    );
    await client.query(
      `COMMENT ON ROLE ${APP_ROLE} IS ${quoteLiteral(`${MARKER};run=${runId}`)}`,
    );
    await client.query('COMMIT');
    await pause('P4');

    // Passo 5: conexão subordinada como spike_owner (login temporário), setup.sql numa transação.
    const owner = new pg.Client({
      host: params.host,
      port: params.port,
      user: OWNER_ROLE,
      password: options.ownerPassword,
      database: TARGET_DB,
      application_name: 'tenancy-rls-spike-setup',
    });
    await owner.connect();
    try {
      await owner.query('BEGIN');
      await owner.query(setupSql);
      await owner.query('COMMIT');
    } finally {
      await owner.end();
    }
    await pause('P5');

    // Passo 6 (unlock e fim da sessão) acontece em withAdminSession.
    return { runId, recovery, params };
  });
}
