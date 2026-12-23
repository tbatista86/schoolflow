// globalSetup/globalTeardown da prova tenancy-rls-spike (design D1).
// As senhas são geradas em memória a cada execução e chegam aos testes só por
// provide/inject do Vitest: nunca por arquivo ou variável de ambiente.
import 'dotenv/config';
import { randomBytes } from 'node:crypto';
import type { TestProject } from 'vitest/node';
import { runSetup, runTeardown } from './admin.js';
import { TARGET_DB } from './safety.js';

export interface SpikeDbContext {
  host: string;
  port: number;
  database: string;
  ownerPassword: string;
  appPassword: string;
  runId: string;
}

declare module 'vitest' {
  export interface ProvidedContext {
    spikeDb: SpikeDbContext;
  }
}

export async function setup(project: TestProject): Promise<void> {
  const ownerPassword = randomBytes(24).toString('hex');
  const appPassword = randomBytes(24).toString('hex');
  const result = await runSetup({ ownerPassword, appPassword });
  project.provide('spikeDb', {
    host: result.params.host,
    port: result.params.port,
    database: TARGET_DB,
    ownerPassword,
    appPassword,
    runId: result.runId,
  });
}

export async function teardown(): Promise<void> {
  await runTeardown();
}
