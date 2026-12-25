// Processo filho do AC-21 (design D1, protocolo determinístico de interrupção).
// Recebe o ponto de pausa SÓ como argumento do processo. Roda o setup até o commit do
// passo correspondente, avisa o pai por IPC e fica bloqueado até ser morto com SIGKILL.
import 'dotenv/config';
import { randomBytes } from 'node:crypto';
import { runSetup, type PausePoint } from './admin.js';

const POINTS: readonly string[] = ['P1', 'P2', 'P4', 'P5'];
const point = process.argv[2];
if (
  point === undefined ||
  !POINTS.includes(point) ||
  typeof process.send !== 'function'
) {
  console.error('uso: fork(child-setup.ts, [P1|P2|P4|P5]) com canal IPC');
  process.exit(2);
}

await runSetup({
  ownerPassword: randomBytes(24).toString('hex'),
  appPassword: randomBytes(24).toString('hex'),
  pauseAt: point as PausePoint,
  onPause: async (info) => {
    process.send?.(info);
    // Bloqueia para sempre: a sessão administrativa (e o lock) continuam abertos.
    await new Promise<never>(() => undefined);
  },
});
