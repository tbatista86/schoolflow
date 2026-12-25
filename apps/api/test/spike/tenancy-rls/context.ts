// Helper mínimo de contexto de escola da prova (design D3). Não é código de produção.
//
// runInSchool abre uma transação interativa, define app.school_id com set_config(..., true)
// parametrizado e coloca o cliente transacional (tx) EXPLICITAMENTE na store do
// AsyncLocalStorage. db() devolve esse tx e nunca o cliente raiz: sem store, ou com a
// store já encerrada, lança erro (falha fechada).
import { AsyncLocalStorage } from 'node:async_hooks';
import type {
  Prisma,
  PrismaClient,
} from '../../../generated/spike-rls/client.js';

export type Tx = Prisma.TransactionClient;

export type SchoolContextErrorCode =
  | 'MISSING_SCHOOL'
  | 'INVALID_SCHOOL'
  | 'NO_CONTEXT'
  | 'CONTEXT_CLOSED'
  | 'SCHOOL_SWITCH'
  | 'NESTED_FAILURE';

export class SchoolContextError extends Error {
  constructor(
    readonly code: SchoolContextErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'SchoolContextError';
  }
}

interface Store {
  readonly tx: Tx;
  readonly schoolId: string;
  closed: boolean;
  /** Um trecho aninhado falhou: a transação inteira tem de ser desfeita (D6). */
  nestedFailed: boolean;
}

export interface SchoolContextOptions {
  /** Tempo máximo da transação interativa, em ms. */
  timeout?: number;
  /** Espera máxima por uma conexão do pool, em ms. */
  maxWait?: number;
}

export interface SchoolContext {
  runInSchool<T>(
    schoolId: string | null | undefined,
    fn: () => Promise<T>,
  ): Promise<T>;
  db(): Tx;
  /** Só para os testes de vazamento (AC-05): a store corrente, sem validar. */
  currentStore(): Readonly<Store> | undefined;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertSchoolId(
  schoolId: string | null | undefined,
): asserts schoolId is string {
  if (schoolId === undefined || schoolId === null || schoolId === '') {
    throw new SchoolContextError(
      'MISSING_SCHOOL',
      'runInSchool exige o id da escola',
    );
  }
  if (!UUID.test(schoolId)) {
    throw new SchoolContextError(
      'INVALID_SCHOOL',
      'id da escola não é um uuid',
    );
  }
}

/** Cria um par runInSchool/db() ligado a um cliente Prisma raiz. */
export function createSchoolContext(
  root: PrismaClient,
  options: SchoolContextOptions = {},
): SchoolContext {
  const als = new AsyncLocalStorage<Store>();
  const { timeout = 10_000, maxWait = 5_000 } = options;

  return {
    async runInSchool(schoolId, fn) {
      // Falha antes de qualquer query.
      assertSchoolId(schoolId);

      const current = als.getStore();
      if (current && !current.closed) {
        if (current.schoolId !== schoolId) {
          throw new SchoolContextError(
            'SCHOOL_SWITCH',
            'troca de escola dentro de uma transação',
          );
        }
        // Mesma escola: junta-se à transação externa (D6), sem savepoint. Se o trecho
        // interno falhar, a transação inteira é desfeita, mesmo que o chamador externo
        // capture o erro.
        try {
          return await fn();
        } catch (error) {
          current.nestedFailed = true;
          throw error;
        }
      }

      return root.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT set_config('app.school_id', ${schoolId}, true)`;
          const store: Store = {
            tx,
            schoolId,
            closed: false,
            nestedFailed: false,
          };
          try {
            const result = await als.run(store, fn);
            if (store.nestedFailed) {
              throw new SchoolContextError(
                'NESTED_FAILURE',
                'um trecho aninhado falhou; a transação inteira foi desfeita',
              );
            }
            return result;
          } finally {
            store.closed = true;
          }
        },
        { timeout, maxWait },
      );
    },

    db() {
      const store = als.getStore();
      if (!store)
        throw new SchoolContextError(
          'NO_CONTEXT',
          'db() chamado sem contexto de escola',
        );
      if (store.closed)
        throw new SchoolContextError(
          'CONTEXT_CLOSED',
          'db() chamado após o fim da transação',
        );
      return store.tx;
    },

    currentStore() {
      return als.getStore();
    },
  };
}

/**
 * Variante com parâmetro tx explícito (D3/D6), só para comparação: abre a mesma transação
 * com set_config, mas entrega o tx ao callback em vez de pô-lo no AsyncLocalStorage.
 */
export async function withSchoolTx<T>(
  root: PrismaClient,
  schoolId: string | null | undefined,
  fn: (tx: Tx) => Promise<T>,
  options: SchoolContextOptions = {},
): Promise<T> {
  assertSchoolId(schoolId);
  const { timeout = 10_000, maxWait = 5_000 } = options;
  return root.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.school_id', ${schoolId}, true)`;
      return fn(tx);
    },
    { timeout, maxWait },
  );
}
