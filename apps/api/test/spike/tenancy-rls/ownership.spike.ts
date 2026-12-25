// AC-20 (b): regra de propriedade do design D1. Objetos alheios fazem a limpeza abortar
// e permanecem intactos. As fixtures alheias são criadas e removidas aqui, por nome exato.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ForeignObjectError, runTeardown } from './admin.js';
import { adminQuery, restoreSpikeEnvironment } from './harness.js';
import { APP_ROLE, OWNER_ROLE, TARGET_DB } from './safety.js';

const FOREIGN_ROLE = 'spike_foreign_fixture';

async function snapshot() {
  const roles = await adminQuery<{ rolname: string; comment: string | null }>(
    `SELECT rolname, shobj_description(oid, 'pg_authid') AS comment
       FROM pg_roles WHERE rolname = ANY($1) ORDER BY rolname`,
    [[OWNER_ROLE, APP_ROLE, FOREIGN_ROLE]],
  );
  const dbs = await adminQuery<{
    datname: string;
    owner: string;
    comment: string | null;
  }>(
    `SELECT datname, pg_get_userbyid(datdba) AS owner, shobj_description(oid, 'pg_database') AS comment
       FROM pg_database WHERE datname = $1`,
    [TARGET_DB],
  );
  return { roles, dbs };
}

async function dropFixtures() {
  // Remove só as fixtures deste teste, por nome exato. Nunca usa a rotina de limpeza da prova.
  await adminQuery(`DROP DATABASE IF EXISTS ${TARGET_DB} WITH (FORCE)`);
  for (const role of [APP_ROLE, OWNER_ROLE, FOREIGN_ROLE]) {
    await adminQuery(`DROP ROLE IF EXISTS ${role}`);
  }
}

describe('AC-20 (b) regra de propriedade', () => {
  beforeAll(async () => {
    // Parte de um servidor sem recursos da prova (a rotina oficial remove os da execução atual).
    await runTeardown();
  });

  afterEach(async () => {
    await dropFixtures();
  });

  afterAll(async () => {
    await restoreSpikeEnvironment();
  });

  it('papel spike_app sem marcador: aborta e preserva', async () => {
    await adminQuery(`CREATE ROLE ${APP_ROLE} NOLOGIN`);
    const before = await snapshot();
    await expect(runTeardown()).rejects.toBeInstanceOf(ForeignObjectError);
    expect(await snapshot()).toEqual(before);
  });

  it('papel spike_owner sem marcador: aborta e preserva', async () => {
    await adminQuery(`CREATE ROLE ${OWNER_ROLE} NOLOGIN`);
    await adminQuery(`COMMENT ON ROLE ${OWNER_ROLE} IS 'outro sistema'`);
    const before = await snapshot();
    await expect(runTeardown()).rejects.toBeInstanceOf(ForeignObjectError);
    expect(await snapshot()).toEqual(before);
  });

  it('banco cujo dono não é spike_owner: aborta e preserva', async () => {
    await adminQuery(`CREATE ROLE ${FOREIGN_ROLE} NOLOGIN`);
    await adminQuery(`CREATE DATABASE ${TARGET_DB} OWNER ${FOREIGN_ROLE}`);
    const before = await snapshot();
    await expect(runTeardown()).rejects.toBeInstanceOf(ForeignObjectError);
    expect(await snapshot()).toEqual(before);
    expect(before.dbs).toHaveLength(1);
  });

  it('banco cujo dono é um spike_owner sem marcador: aborta e preserva', async () => {
    await adminQuery(`CREATE ROLE ${OWNER_ROLE} NOLOGIN`);
    await adminQuery(`CREATE DATABASE ${TARGET_DB} OWNER ${OWNER_ROLE}`);
    const before = await snapshot();
    await expect(runTeardown()).rejects.toBeInstanceOf(ForeignObjectError);
    expect(await snapshot()).toEqual(before);
    expect(before.dbs[0]?.owner).toBe(OWNER_ROLE);
  });

  it('banco sem comentário cujo dono é a âncora marcada: pertence à prova e é removido', async () => {
    await adminQuery(`CREATE ROLE ${OWNER_ROLE} NOLOGIN`);
    await adminQuery(
      `COMMENT ON ROLE ${OWNER_ROLE} IS 'schoolflow:tenancy-rls-spike;run=fixture;started=fixture'`,
    );
    await adminQuery(`CREATE DATABASE ${TARGET_DB} OWNER ${OWNER_ROLE}`);
    const report = await runTeardown();
    expect(report.removed).toEqual({ database: true, app: false, owner: true });
    expect(report.previousRun).toBe('fixture');
    const after = await snapshot();
    expect(after.dbs).toHaveLength(0);
    expect(after.roles).toHaveLength(0);
  });
});
