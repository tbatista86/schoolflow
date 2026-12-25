// AC-20 (a): validador puro da conexão administrativa (design D1). Nenhum teste abre conexão.
import { describe, expect, it } from 'vitest';
import {
  SpikeSafetyError,
  TARGET_DB,
  assertSafeTarget,
  validateAdminEnv,
} from './safety.js';

const OK_URL = 'postgresql://admin:x@localhost:5433/postgres';

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    if (error instanceof SpikeSafetyError) return error.code;
    throw error;
  }
  return undefined;
}

describe('AC-20 (a) validador da conexão administrativa', () => {
  it('aceita a URL local na porta 5433 apontando para postgres', () => {
    const params = validateAdminEnv({ SPIKE_ADMIN_DATABASE_URL: OK_URL });
    expect(params).toMatchObject({
      host: 'localhost',
      port: 5433,
      adminDb: 'postgres',
    });
  });

  it.each(['localhost', '127.0.0.1', '[::1]'])(
    'aceita o host local %s',
    (host) => {
      const url = `postgresql://admin:x@${host}:5433/postgres`;
      expect(
        codeOf(() => validateAdminEnv({ SPIKE_ADMIN_DATABASE_URL: url })),
      ).toBeUndefined();
    },
  );

  it('rejeita variável ausente, sem fallback para DATABASE_URL', () => {
    expect(
      codeOf(() =>
        validateAdminEnv({
          DATABASE_URL: 'postgresql://a:b@localhost:5433/schoolflow',
        }),
      ),
    ).toBe('MISSING_ADMIN_URL');
    expect(
      codeOf(() => validateAdminEnv({ SPIKE_ADMIN_DATABASE_URL: '' })),
    ).toBe('MISSING_ADMIN_URL');
  });

  it('rejeita URL inválida ou de outro protocolo', () => {
    expect(
      codeOf(() => validateAdminEnv({ SPIKE_ADMIN_DATABASE_URL: 'not a url' })),
    ).toBe('INVALID_ADMIN_URL');
    expect(
      codeOf(() =>
        validateAdminEnv({
          SPIKE_ADMIN_DATABASE_URL: 'mysql://a:b@localhost:5433/postgres',
        }),
      ),
    ).toBe('INVALID_ADMIN_URL');
  });

  it.each(['db.example.com', '10.0.0.5', 'postgres', '0.0.0.0'])(
    'rejeita host não local %s',
    (host) => {
      const url = `postgresql://admin:x@${host}:5433/postgres`;
      expect(
        codeOf(() => validateAdminEnv({ SPIKE_ADMIN_DATABASE_URL: url })),
      ).toBe('NON_LOCAL_HOST');
    },
  );

  it('rejeita porta omitida ou diferente de 5433', () => {
    expect(
      codeOf(() =>
        validateAdminEnv({
          SPIKE_ADMIN_DATABASE_URL: 'postgresql://a:b@localhost/postgres',
        }),
      ),
    ).toBe('BAD_PORT');
    expect(
      codeOf(() =>
        validateAdminEnv({
          SPIKE_ADMIN_DATABASE_URL: 'postgresql://a:b@localhost:5432/postgres',
        }),
      ),
    ).toBe('BAD_PORT');
  });

  it('rejeita banco administrativo diferente de postgres', () => {
    for (const db of ['schoolflow', 'schoolflow_spike_rls', 'template1', '']) {
      const url = `postgresql://a:b@localhost:5433/${db}`;
      expect(
        codeOf(() => validateAdminEnv({ SPIKE_ADMIN_DATABASE_URL: url })),
      ).toBe('ADMIN_DB_NOT_POSTGRES');
    }
  });

  it('o banco-alvo é a constante schoolflow_spike_rls, nunca lida do ambiente', () => {
    expect(TARGET_DB).toBe('schoolflow_spike_rls');
    const params = validateAdminEnv({
      SPIKE_ADMIN_DATABASE_URL: OK_URL,
      SPIKE_TARGET_DB: 'schoolflow',
      TARGET_DB: 'schoolflow',
    });
    expect(params.targetDb).toBe('schoolflow_spike_rls');
  });

  it('rejeita banco-alvo diferente da constante', () => {
    expect(
      codeOf(() => assertSafeTarget('outro_banco', { adminDb: 'postgres' })),
    ).toBe('TARGET_NOT_CONSTANT');
  });

  it.each(['postgres', 'template0', 'template1', 'schoolflow'])(
    'rejeita banco-alvo protegido %s',
    (target) => {
      expect(
        codeOf(() => assertSafeTarget(target, { adminDb: 'postgres' })),
      ).toBe('TARGET_PROTECTED');
    },
  );

  it('rejeita banco-alvo igual ao banco administrativo', () => {
    expect(
      codeOf(() => assertSafeTarget(TARGET_DB, { adminDb: TARGET_DB })),
    ).toBe('TARGET_EQUALS_ADMIN_DB');
  });

  it('rejeita banco-alvo igual ao banco de DATABASE_URL', () => {
    expect(
      codeOf(() =>
        validateAdminEnv({
          SPIKE_ADMIN_DATABASE_URL: OK_URL,
          DATABASE_URL: `postgresql://a:b@localhost:5433/${TARGET_DB}?schema=public`,
        }),
      ),
    ).toBe('TARGET_EQUALS_APP_DB');
  });
});
