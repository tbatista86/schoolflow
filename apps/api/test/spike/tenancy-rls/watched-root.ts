// Cliente raiz vigiado (design D11): Proxy que só permite $transaction e $disconnect.
// Qualquer outro acesso por nome é contado e lança erro. O tx que o Prisma entrega ao
// callback de $transaction é o objeto real, e não passa pelo Proxy.
import type { PrismaClient } from '../../../generated/spike-rls/client.js';

export class WatchedRootError extends Error {
  constructor(readonly property: string) {
    super(`acesso ao cliente raiz fora de $transaction: ${property}`);
    this.name = 'WatchedRootError';
  }
}

export interface WatchedRoot {
  client: PrismaClient;
  /** Acessos proibidos registrados, na ordem. */
  readonly hits: string[];
  reset(): void;
}

const ALLOWED = new Set(['$transaction', '$disconnect']);

export function watchRoot(root: PrismaClient): WatchedRoot {
  const hits: string[] = [];
  const client = new Proxy(root, {
    get(target, property, receiver) {
      // Símbolos (inspeção, coerção) não são acesso a dados.
      if (typeof property === 'symbol')
        return Reflect.get(target, property, receiver);
      if (ALLOWED.has(property)) {
        const value = Reflect.get(target, property, target) as (
          ...args: unknown[]
        ) => unknown;
        return value.bind(target);
      }
      hits.push(property);
      throw new WatchedRootError(property);
    },
  });
  return { client, hits, reset: () => (hits.length = 0) };
}
