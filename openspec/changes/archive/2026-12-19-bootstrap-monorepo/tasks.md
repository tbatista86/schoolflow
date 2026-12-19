# Tasks

## 1. Estrutura do repositório

- [x] 1.1 Criar as pastas `apps/`, `packages/`, `docs/architecture/`, `docs/adr/` e `docs/product/` (com `.gitkeep` nas pastas vazias) e verificar com `find docs apps packages -maxdepth 1`
- [x] 1.2 Criar o `.gitignore` raiz (`node_modules`, `dist`, `.env`, `.angular`, coverage, em qualquer nível) e verificar com `git check-ignore -v .env apps/api/.env` que os `.env` estão ignorados

## 2. Contratos compartilhados

- [x] 2.1 Criar `packages/contracts/src/index.d.ts` exportando um tipo de exemplo (ex.: `HealthStatus`) e um `tsconfig.json` mínimo, sem `package.json`, e verificar com o `tsc` de cada app (`apps/api/node_modules/.bin/tsc --noEmit -p packages/contracts` e `apps/web/node_modules/.bin/tsc --noEmit -p packages/contracts`) e com `find packages/contracts -type f ! -name '*.d.ts' ! -name tsconfig.json` sem resultado (revisão: a verificação original usou `typescript@latest`, a 7.1, e havia `.js` gerados por engano)

## 3. API (NestJS + Prisma) como projeto independente

- [x] 3.1 Gerar `apps/api` com `npx @nestjs/cli new api --directory apps/api --skip-git --package-manager npm` e verificar que `apps/api/package-lock.json` e `apps/api/node_modules` existem e que `npm run build` passa dentro de `apps/api`
- [x] 3.2 Adicionar o alias `@schoolflow/contracts` no `apps/api/tsconfig.json` e usar `import type { HealthStatus }` em um ponto do código, verificando que `npm run build` em `apps/api` compila
- [x] 3.3 Instalar `prisma` (dev) e `@prisma/client` em `apps/api` na versão estável 7.10.1 exata, rodar `npx prisma init`, criar `apps/api/.env.example` com `DATABASE_URL` e verificar que `npx prisma validate` passa em `apps/api`

## 4. Web (Angular 21) como projeto independente

- [x] 4.1 Gerar `apps/web` com `npx @angular/cli@21 new web --directory apps/web --skip-git` (standalone, roteamento, SCSS) e verificar que `apps/web/package-lock.json` e `apps/web/node_modules` existem e que `npm run build` passa dentro de `apps/web`
- [x] 4.2 Adicionar o alias `@schoolflow/contracts` no `apps/web/tsconfig.json` e usar `import type { HealthStatus }` em um componente, verificando que `npm run build` em `apps/web` compila

## 5. Banco local e scripts de conveniência

- [x] 5.1 Criar o `.env.example` raiz (`POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `POSTGRES_PORT=5433`) e o `docker-compose.yml` com o serviço `postgres` (imagem oficial com major fixado, volume nomeado, healthcheck), e verificar com `docker compose config`
- [x] 5.2 Subir o banco com `docker compose up -d` e verificar o status `healthy` em `docker compose ps`. Em seguida, verificar a conexão rodando `npx prisma migrate status` em `apps/api`, sem erro de conexão
- [x] 5.3 Criar o `package.json` raiz (`"private": true`, sem `dependencies` e sem `workspaces`) com os scripts `install:all`, `dev:api`, `dev:web`, `db:up` e `db:down` via `npm --prefix`, e verificar que não existe `node_modules` nem `package-lock.json` na raiz depois de `npm run install:all`

## 6. Documentação

- [x] 6.1 Salvar a ADR-001 em `docs/adr/ADR-001-initial-architecture.md` com status **Accepted**, o item de monorepo trocado por "independent npm projects" e uma seção *Decision History* com workspaces versus projetos independentes, e verificar que só o status, esse item e o histórico diferem do texto original
- [x] 6.2 Escrever o `README.md` raiz (pré-requisitos, setup separado de api e de web, banco via compose na porta 5433, scripts opcionais da raiz, estrutura de pastas, skills) e verificar que os comandos documentados funcionam na ordem escrita, incluindo `npm run dev:api` e `npm run dev:web` pela raiz

## 7. Correções da revisão (2026-12-19)

- [x] 7.1 Remover `packages/contracts/src/index.js` e `index.js.map` e bloquear `.js` em `packages/contracts` no `.gitignore`, verificando com `find packages/contracts -type f` (só `index.d.ts` e `tsconfig.json`) e `git check-ignore`
- [x] 7.2 Adicionar testes de `GET /health` (unitário no `app.controller.spec.ts` e e2e em `test/app.e2e-spec.ts`), verificando com `npm test` e `npm run test:e2e` em `apps/api`
- [x] 7.3 Trocar as cópias das 6 skills do NestJS em `apps/api/.claude/skills` por symlinks relativos para `../../.agents/skills/<skill>`, verificando com `find .claude/skills -mindepth 1 -maxdepth 1 ! -type l` vazio, `find .claude -xtype l` vazio e `diff -rq .agents/skills .claude/skills` sem diferenças
- [x] 7.4 Remover as skills do Prisma fora do escopo (`prisma-mongodb-upgrade`, `prisma-compute`, `prisma-postgres-setup`, `prisma-postgres-upgrade`, `prisma-driver-adapter-implementation`, `prisma-upgrade-v7`, `prisma-database-setup`, `prisma-postgres`) de `.agents/skills`, junto com seus symlinks e suas entradas no `skills-lock.json`, verificando que restam só `prisma-cli`, `prisma-client-api` e `prisma-orm-setup` e que o `skills-lock.json` continua como JSON válido
- [x] 7.5 Remover `apps/api/.windsurf/` (Windsurf não instalado no ambiente), verificando que a pasta não existe e que não há symlinks quebrados em `apps/api`
- [x] 7.6 Atualizar `README.md` e `apps/api/AGENTS.md` com as versões (NestJS 12 ESM, Prisma 7.10.1 exato), a porta 5433 e a organização das skills, verificando por leitura que batem com o design (D3, D7 e D8)
- [x] 7.7 Verificar que o Prisma funciona sem os install scripts bloqueados, rodando `npx prisma validate`, `npx prisma migrate status` e `npx prisma generate` em `apps/api` sem erro

## 8. Verificação integrada

- [x] 8.1 Sem destruir dados (sem `docker compose down -v`, mantendo o volume e os `.env` atuais): remover os `node_modules` e `dist` das apps, rodar `npm run install:all`, conferir que os `.env` batem com os `.env.example`, garantir o banco `healthy`, rodar `lint`, `build`, `test` e `test:e2e` da api e `build` e `test` da web, subir `dev:api` e `dev:web` pela raiz e verificar que `GET localhost:3000/health` responde `status: ok` e que `localhost:4200` serve o `app-root`
- [x] 8.2 Rodar `openspec validate bootstrap-monorepo --strict` sem erros
