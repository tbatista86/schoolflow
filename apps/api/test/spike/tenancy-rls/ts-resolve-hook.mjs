// Hook de resolução usado só pelo processo filho do AC-21 (node --import).
// O projeto importa arquivos TypeScript com a extensão ".js" (convenção ESM do NestJS);
// o Node remove os tipos nativamente, mas não mapeia ".js" para ".ts". Este hook faz
// só esse mapeamento, para imports relativos cujo ".js" não existe e o ".ts" existe.
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && specifier.endsWith('.js') && context.parentURL) {
      const jsUrl = new URL(specifier, context.parentURL);
      const tsUrl = new URL(`${jsUrl.href.slice(0, -3)}.ts`);
      if (!existsSync(fileURLToPath(jsUrl)) && existsSync(fileURLToPath(tsUrl))) {
        return nextResolve(tsUrl.href, context);
      }
    }
    return nextResolve(specifier, context);
  },
});
