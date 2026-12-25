// Descrição dos erros vistos pelo chamador (design D14): classe e código do Prisma, e o
// SQLSTATE do PostgreSQL quando ele chega, sem presumir o mapeamento.
export interface ErrorInfo {
  className: string;
  prismaCode: string | undefined;
  sqlState: string | undefined;
}

interface MaybePrismaError {
  name?: string;
  code?: unknown;
  message?: string;
  meta?: {
    driverAdapterError?: { cause?: { originalCode?: unknown; kind?: unknown } };
  };
}

export function describeError(error: unknown): ErrorInfo {
  const e = (error ?? {}) as MaybePrismaError;
  const structured = e.meta?.driverAdapterError?.cause?.originalCode;
  const fromMessage = /Code: `([0-9A-Z]{5})`/.exec(e.message ?? '')?.[1];
  const sqlState = typeof structured === 'string' ? structured : fromMessage;
  return {
    className: e.name ?? typeof error,
    prismaCode:
      typeof e.code === 'string' && e.code.startsWith('P') ? e.code : undefined,
    sqlState:
      sqlState ??
      (typeof e.code === 'string' && !e.code.startsWith('P')
        ? e.code
        : undefined),
  };
}

/** Executa e devolve a descrição do erro; falha o teste se não houver erro. */
export async function captureError(
  run: () => Promise<unknown>,
): Promise<ErrorInfo> {
  try {
    await run();
  } catch (error) {
    return describeError(error);
  }
  throw new Error('a operação deveria ter falhado');
}
