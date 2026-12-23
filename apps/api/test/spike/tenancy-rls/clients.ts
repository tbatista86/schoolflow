// Clientes de banco usados pelos testes da prova, com as credenciais da execução
// recebidas por inject (nunca por arquivo ou variável de ambiente).
import pg from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { inject } from 'vitest';
import { PrismaClient } from '../../../generated/spike-rls/client.js';
import { APP_ROLE, OWNER_ROLE } from './safety.js';

type Role = typeof OWNER_ROLE | typeof APP_ROLE;

function connectionConfig(role: Role): pg.ClientConfig {
  const db = inject('spikeDb');
  return {
    host: db.host,
    port: db.port,
    database: db.database,
    user: role,
    password: role === OWNER_ROLE ? db.ownerPassword : db.appPassword,
    application_name: `tenancy-rls-spike-${role}`,
  };
}

/** pg.Client conectado como spike_owner (dono, sujeito ao FORCE). */
export async function ownerClient(): Promise<pg.Client> {
  const client = new pg.Client(connectionConfig(OWNER_ROLE));
  await client.connect();
  return client;
}

/** pg.Client conectado como spike_app. */
export async function appPgClient(): Promise<pg.Client> {
  const client = new pg.Client(connectionConfig(APP_ROLE));
  await client.connect();
  return client;
}

export interface SpikePrisma {
  prisma: PrismaClient;
  adapter: PrismaPg;
  pool: pg.Pool;
  close: () => Promise<void>;
}

/** PrismaClient com PrismaPg sobre um pg.Pool externo de tamanho `max`. */
export function createPrisma(role: Role, max: number): SpikePrisma {
  const pool = new pg.Pool({ ...connectionConfig(role), max });
  const adapter = new PrismaPg(pool);
  const prisma = new PrismaClient({ adapter });
  return {
    prisma,
    adapter,
    pool,
    close: async () => {
      await prisma.$disconnect();
      await pool.end();
    },
  };
}
