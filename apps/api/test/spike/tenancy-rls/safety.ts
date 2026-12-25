// Constantes e validador puro da prova tenancy-rls-spike (design D1).
// Sem I/O: nada aqui abre conexão. Escrito em TypeScript "apagável" (sem enums,
// namespaces nem parameter properties) para rodar também no processo filho do AC-21.

/** Banco descartável da prova. Constante: nunca vem do ambiente. */
export const TARGET_DB = 'schoolflow_spike_rls';
/** Papel-âncora (registro da execução) e dono das tabelas. */
export const OWNER_ROLE = 'spike_owner';
/** Papel usado pela aplicação nos testes. */
export const APP_ROLE = 'spike_app';
/** Prefixo do comentário que marca objetos criados pela prova. */
export const MARKER = 'schoolflow:tenancy-rls-spike';
/** Chave do advisory lock de sessão (< 2^31: aparece em pg_locks como classid 0, objid = chave). */
export const LOCK_KEY = 742001;
/** Porta publicada pelo docker-compose.yml. */
export const EXPECTED_PORT = 5433;
/** application_name da sessão administrativa, para inspeção em pg_stat_activity. */
export const ADMIN_APP_NAME = 'tenancy-rls-spike-admin';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const PROTECTED_DBS = new Set([
  'postgres',
  'template0',
  'template1',
  'schoolflow',
]);

export type SafetyCode =
  | 'MISSING_ADMIN_URL'
  | 'INVALID_ADMIN_URL'
  | 'NON_LOCAL_HOST'
  | 'BAD_PORT'
  | 'ADMIN_DB_NOT_POSTGRES'
  | 'TARGET_NOT_CONSTANT'
  | 'TARGET_PROTECTED'
  | 'TARGET_EQUALS_ADMIN_DB'
  | 'TARGET_EQUALS_APP_DB';

export class SpikeSafetyError extends Error {
  readonly code: SafetyCode;
  constructor(code: SafetyCode, message: string) {
    super(`[tenancy-rls-spike] ${code}: ${message}`);
    this.name = 'SpikeSafetyError';
    this.code = code;
  }
}

export interface AdminParams {
  host: string;
  port: number;
  user: string;
  password: string;
  adminDb: string;
  targetDb: string;
}

function databaseOf(url: URL): string {
  return decodeURIComponent(url.pathname.replace(/^\//, ''));
}

/** Valida o banco-alvo contra a constante e contra bancos protegidos. */
export function assertSafeTarget(
  target: string,
  ctx: { adminDb: string; appDb?: string },
): void {
  if (PROTECTED_DBS.has(target)) {
    throw new SpikeSafetyError(
      'TARGET_PROTECTED',
      `alvo "${target}" é protegido`,
    );
  }
  if (target === ctx.adminDb) {
    throw new SpikeSafetyError(
      'TARGET_EQUALS_ADMIN_DB',
      'alvo igual ao banco administrativo',
    );
  }
  if (target !== TARGET_DB) {
    throw new SpikeSafetyError(
      'TARGET_NOT_CONSTANT',
      `alvo "${target}" difere de "${TARGET_DB}"`,
    );
  }
  if (ctx.appDb !== undefined && target === ctx.appDb) {
    throw new SpikeSafetyError(
      'TARGET_EQUALS_APP_DB',
      'alvo igual ao banco de DATABASE_URL',
    );
  }
}

/**
 * Lê SOMENTE SPIKE_ADMIN_DATABASE_URL (sem fallback para DATABASE_URL) e valida
 * host local, porta 5433 explícita, banco administrativo "postgres" e banco-alvo.
 */
export function validateAdminEnv(
  env: Record<string, string | undefined>,
): AdminParams {
  const raw = env.SPIKE_ADMIN_DATABASE_URL;
  if (raw === undefined || raw.trim() === '') {
    throw new SpikeSafetyError(
      'MISSING_ADMIN_URL',
      'defina SPIKE_ADMIN_DATABASE_URL no .env local',
    );
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SpikeSafetyError(
      'INVALID_ADMIN_URL',
      'SPIKE_ADMIN_DATABASE_URL não é uma URL',
    );
  }
  if (url.protocol !== 'postgresql:' && url.protocol !== 'postgres:') {
    throw new SpikeSafetyError(
      'INVALID_ADMIN_URL',
      `protocolo "${url.protocol}" não suportado`,
    );
  }

  if (!LOCAL_HOSTS.has(url.hostname)) {
    throw new SpikeSafetyError(
      'NON_LOCAL_HOST',
      `host "${url.hostname}" não é local`,
    );
  }
  if (url.port !== String(EXPECTED_PORT)) {
    throw new SpikeSafetyError(
      'BAD_PORT',
      `porta deve ser ${EXPECTED_PORT} e explícita (recebida: "${url.port}")`,
    );
  }

  const adminDb = databaseOf(url);
  if (adminDb !== 'postgres') {
    throw new SpikeSafetyError(
      'ADMIN_DB_NOT_POSTGRES',
      `banco administrativo "${adminDb}"`,
    );
  }

  let appDb: string | undefined;
  if (env.DATABASE_URL) {
    try {
      appDb = databaseOf(new URL(env.DATABASE_URL));
    } catch {
      appDb = undefined;
    }
  }
  assertSafeTarget(TARGET_DB, { adminDb, appDb });

  return {
    host: url.hostname === '[::1]' ? '::1' : url.hostname,
    port: EXPECTED_PORT,
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    adminDb,
    targetDb: TARGET_DB,
  };
}
