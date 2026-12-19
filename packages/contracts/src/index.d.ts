/**
 * Contratos compartilhados entre apps/api e apps/web.
 *
 * Regra: este pacote contém apenas tipos (type/interface).
 * Por ser um arquivo .d.ts, não pode conter código de runtime.
 * Consuma sempre com `import type`.
 */

export type HealthState = 'ok' | 'degraded' | 'down';

export interface HealthStatus {
  status: HealthState;
  timestamp: string;
}
