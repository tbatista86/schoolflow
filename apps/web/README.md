# SchoolFlow Web

Frontend Angular 21 do SchoolFlow. É um projeto npm independente. O setup completo está no [README da raiz](../../README.md).

```bash
npm install
npm start        # http://localhost:4200
npm test         # testes unitários (Vitest)
npm run build    # build de produção em dist/
```

Os tipos compartilhados com a API vêm de `@schoolflow/contracts` (alias em `tsconfig.json`). Importe sempre com `import type`.
