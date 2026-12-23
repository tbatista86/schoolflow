import { defineConfig } from 'vitest/config';

// Prova técnica tenancy-rls-spike (openspec/changes/archive/2026-12-23-tenancy-rls-spike).
// Roda só com `npm run test:spike`: fora de `npm test` e de `npm run test:e2e`.
export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['test/spike/**/*.spike.ts'],
    globalSetup: ['./test/spike/tenancy-rls/global-setup.ts'],
    // Os arquivos compartilham o mesmo banco descartável: execução em sequência.
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
