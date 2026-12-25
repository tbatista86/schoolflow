// AC-20 (c) a (e) e AC-21 (design D1): idempotência, isolamento dos papéis, sessão
// administrativa encerrada e recuperação determinística de setup interrompido por SIGKILL.
import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  inject,
  it,
} from 'vitest';
import {
  runSetup,
  runTeardown,
  type PauseInfo,
  type PausePoint,
} from './admin.js';
import { adminQuery, restoreSpikeEnvironment } from './harness.js';
import {
  ADMIN_APP_NAME,
  APP_ROLE,
  LOCK_KEY,
  MARKER,
  OWNER_ROLE,
  TARGET_DB,
} from './safety.js';

const CHILD = fileURLToPath(new URL('./child-setup.ts', import.meta.url));
const HOOK = new URL('./ts-resolve-hook.mjs', import.meta.url).href;
const WAIT_MS = 15_000;

interface RoleRow {
  rolname: string;
  comment: string | null;
}

async function roles(): Promise<RoleRow[]> {
  return adminQuery<RoleRow>(
    `SELECT rolname, shobj_description(oid, 'pg_authid') AS comment
       FROM pg_roles WHERE rolname = ANY($1) ORDER BY rolname`,
    [[OWNER_ROLE, APP_ROLE]],
  );
}

async function database(): Promise<
  { owner: string; comment: string | null } | undefined
> {
  const rows = await adminQuery<{ owner: string; comment: string | null }>(
    `SELECT pg_get_userbyid(datdba) AS owner, shobj_description(oid, 'pg_database') AS comment
       FROM pg_database WHERE datname = $1`,
    [TARGET_DB],
  );
  return rows[0];
}

async function lockHolders(): Promise<number[]> {
  const rows = await adminQuery<{ pid: number }>(
    `SELECT pid FROM pg_locks
      WHERE locktype = 'advisory' AND classid = 0 AND objid = $1 AND objsubid = 1 AND granted`,
    [LOCK_KEY],
  );
  return rows.map((r) => r.pid);
}

async function insideDb() {
  const [ns] = await adminQuery<{ app: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'app') AS app`,
    [],
    TARGET_DB,
  );
  const fn = await adminQuery(
    `SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'app' AND p.proname = 'current_school_id'`,
    [],
    TARGET_DB,
  );
  const tables = await adminQuery<{
    relname: string;
    rls: boolean;
    force: boolean;
  }>(
    `SELECT relname, relrowsecurity AS rls, relforcerowsecurity AS force
       FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace ORDER BY relname`,
    [],
    TARGET_DB,
  );
  return { app: ns?.app ?? false, fn: fn.length === 1, tables };
}

/** Estado "setup completo" (P5) com um run específico. */
async function expectComplete(runId: string) {
  const r = await roles();
  expect(r.map((x) => x.rolname)).toEqual([APP_ROLE, OWNER_ROLE]);
  for (const role of r) {
    expect(role.comment?.startsWith(`${MARKER};run=${runId}`)).toBe(true);
  }
  const db = await database();
  expect(db).toEqual({ owner: OWNER_ROLE, comment: `${MARKER};run=${runId}` });
  const inside = await insideDb();
  expect(inside.app).toBe(true);
  expect(inside.fn).toBe(true);
  const business = inside.tables.filter((t) =>
    ['spike_class', 'spike_student', 'spike_student_simple_fk'].includes(
      t.relname,
    ),
  );
  expect(business).toHaveLength(3);
  for (const t of business) expect([t.rls, t.force]).toEqual([true, true]);
}

async function expectEmpty() {
  expect(await roles()).toEqual([]);
  expect(await database()).toBeUndefined();
}

/** Tabela de estados esperados de D1, conferida antes do SIGKILL. */
async function expectCheckpoint(point: PausePoint, info: PauseInfo) {
  const r = await roles();
  const owner = r.find((x) => x.rolname === OWNER_ROLE);
  const app = r.find((x) => x.rolname === APP_ROLE);
  // Âncora sempre presente e marcada com o run do filho.
  expect(
    owner?.comment?.startsWith(`${MARKER};run=${info.runId};started=`),
  ).toBe(true);
  // Um papel da prova nunca existe sem marcador.
  for (const role of r) expect(role.comment?.startsWith(MARKER)).toBe(true);

  const db = await database();
  if (point === 'P1') {
    expect(db).toBeUndefined();
    expect(app).toBeUndefined();
  }
  if (point === 'P2') {
    expect(db).toEqual({ owner: OWNER_ROLE, comment: null });
    expect(app).toBeUndefined();
    expect((await insideDb()).app).toBe(false);
  }
  if (point === 'P4' || point === 'P5') {
    expect(db).toEqual({
      owner: OWNER_ROLE,
      comment: `${MARKER};run=${info.runId}`,
    });
    expect(app?.comment).toBe(`${MARKER};run=${info.runId}`);
  }
  if (point === 'P4') expect((await insideDb()).app).toBe(false);
  if (point === 'P5') {
    const inside = await insideDb();
    expect(inside.app).toBe(true);
    expect(inside.fn).toBe(true);
    const sessions = await adminQuery(
      `SELECT 1 FROM pg_stat_activity WHERE usename = $1`,
      [OWNER_ROLE],
    );
    expect(sessions).toHaveLength(0);
  }
  expect(await lockHolders()).toEqual([info.adminPid]);
}

function withTimeout<T>(promise: Promise<T>, what: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(
        () => reject(new Error(`timeout (${WAIT_MS} ms): ${what}`)),
        WAIT_MS,
      ),
    ),
  ]);
}

async function waitUntil(check: () => Promise<boolean>, what: string) {
  const deadline = Date.now() + WAIT_MS;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timeout (${WAIT_MS} ms): ${what}`);
}

describe('AC-20 (c) a (e) ciclo de vida do setup', () => {
  it('(e) a conexão administrativa está fechada quando os testes rodam', async () => {
    const rows = await adminQuery(
      `SELECT 1 FROM pg_stat_activity WHERE application_name = $1`,
      [ADMIN_APP_NAME],
    );
    expect(rows).toHaveLength(0);
    expect(await lockHolders()).toEqual([]);
  });

  it('(d) papéis da prova sem memberships e sem grants no banco schoolflow', async () => {
    const members = await adminQuery(
      `SELECT 1 FROM pg_auth_members m
        WHERE m.member IN (SELECT oid FROM pg_roles WHERE rolname = ANY($1))
           OR m.roleid IN (SELECT oid FROM pg_roles WHERE rolname = ANY($1))`,
      [[OWNER_ROLE, APP_ROLE]],
    );
    expect(members).toHaveLength(0);

    const spikeOids = `(SELECT oid FROM pg_roles WHERE rolname IN ('${OWNER_ROLE}', '${APP_ROLE}'))`;
    const grants = await adminQuery(
      `SELECT 'class' AS kind, relname AS name FROM pg_class, aclexplode(relacl) a
        WHERE a.grantee IN ${spikeOids}
       UNION ALL
       SELECT 'namespace', nspname FROM pg_namespace, aclexplode(nspacl) a WHERE a.grantee IN ${spikeOids}
       UNION ALL
       SELECT 'proc', proname FROM pg_proc, aclexplode(proacl) a WHERE a.grantee IN ${spikeOids}
       UNION ALL
       SELECT 'database', datname FROM pg_database, aclexplode(datacl) a
        WHERE datname = 'schoolflow' AND a.grantee IN ${spikeOids}`,
      [],
      'schoolflow',
    );
    expect(grants).toEqual([]);
  });

  describe('(c) idempotência', () => {
    afterAll(async () => {
      await restoreSpikeEnvironment();
    });

    it('setup duas vezes termina no mesmo estado completo', async () => {
      const db = inject('spikeDb');
      const first = await runSetup({
        ownerPassword: db.ownerPassword,
        appPassword: db.appPassword,
      });
      await expectComplete(first.runId);
      const second = await runSetup({
        ownerPassword: db.ownerPassword,
        appPassword: db.appPassword,
      });
      expect(second.recovery.previousRun).toBe(first.runId);
      await expectComplete(second.runId);
    });

    it('teardown duas vezes termina vazio, sem erro', async () => {
      await runTeardown();
      await expectEmpty();
      const again = await runTeardown();
      expect(again.removed).toEqual({
        database: false,
        app: false,
        owner: false,
      });
      await expectEmpty();
    });
  });
});

describe('AC-21 recuperação determinística de setup interrompido', () => {
  let child: ChildProcess | undefined;
  let childOutput = '';

  beforeAll(() => {
    childOutput = '';
  });

  afterEach(async (ctx) => {
    if (child && child.exitCode === null && child.signalCode === null)
      child.kill('SIGKILL');
    child = undefined;
    if (ctx.task.result?.state === 'fail') console.error(childOutput);
    await restoreSpikeEnvironment();
  });

  it.each<PausePoint>(['P1', 'P2', 'P4', 'P5'])('ponto %s', async (point) => {
    childOutput = '';
    const proc = fork(CHILD, [point], {
      execArgv: ['--no-warnings', '--import', HOOK],
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    child = proc;
    proc.stdout?.on('data', (d) => (childOutput += String(d)));
    proc.stderr?.on('data', (d) => (childOutput += String(d)));
    const exited = new Promise<NodeJS.Signals | null>((resolve) =>
      proc.once('exit', (_code, signal) => resolve(signal)),
    );

    // (a) o filho sinaliza depois do commit do passo.
    const info = await withTimeout(
      new Promise<PauseInfo>((resolve, reject) => {
        proc.once('message', (m) => resolve(m as PauseInfo));
        proc.once('exit', (code) =>
          reject(new Error(`filho saiu antes de ${point} (code ${code})`)),
        );
      }),
      `sinal do filho em ${point}`,
    );
    expect(info.point).toBe(point);

    // (b) estado persistido exato antes do SIGKILL.
    await expectCheckpoint(point, info);

    // (c) SIGKILL, sem finally no filho; sessão e lock somem no servidor.
    proc.kill('SIGKILL');
    expect(await withTimeout(exited, 'exit do filho')).toBe('SIGKILL');
    await waitUntil(async () => {
      const s = await adminQuery(
        `SELECT 1 FROM pg_stat_activity WHERE pid = $1`,
        [info.adminPid],
      );
      return s.length === 0 && (await lockHolders()).length === 0;
    }, 'sessão administrativa do filho encerrada');

    // (d) o setup seguinte recupera o run do filho e termina completo com um run novo.
    const db = inject('spikeDb');
    const next = await runSetup({
      ownerPassword: db.ownerPassword,
      appPassword: db.appPassword,
    });
    expect(next.recovery.previousRun).toBe(info.runId);
    expect(next.runId).not.toBe(info.runId);
    await expectComplete(next.runId);

    // (e) o teardown deixa os três objetos inexistentes.
    await runTeardown();
    await expectEmpty();
  });
});
