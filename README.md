# SchoolFlow

SaaS multi-tenant de gestão escolar. A arquitetura está descrita na [ADR-001](docs/adr/ADR-001-initial-architecture.md).

O repositório é um monorepo simples, sem Nx e sem npm workspaces. **`apps/api` e `apps/web` são projetos npm independentes:** cada um tem o próprio `package.json`, `package-lock.json` e `node_modules`, e é instalado e executado separadamente.

## Estrutura

```
schoolflow/
+-- apps/
|   +-- api/            NestJS 12 (ESM) + Prisma 7.10.1 (backend)
|   +-- web/            Angular 21 (frontend)
+-- packages/
|   +-- contracts/      tipos TypeScript compartilhados (só .d.ts)
+-- docs/
|   +-- architecture/
|   +-- adr/
|   +-- product/
+-- docker-compose.yml  PostgreSQL 17 local (host:5433)
+-- package.json        atalhos opcionais (sem dependências)
+-- README.md
```

## Pré-requisitos

- Node.js >= 20.19 (testado com 24)
- npm >= 10
- Docker com Docker Compose

## Versões

| Projeto | Stack | Observação |
|---|---|---|
| `apps/api` | NestJS 12, TypeScript 6.0, Prisma ORM 7.10.1, Vitest | Projeto **ESM** (`"type": "module"`): imports relativos terminam em `.js`. Prisma fixado em versão exata: a tag `latest` do npm é uma RC do Prisma 8. |
| `apps/web` | Angular 21.2, TypeScript 5.9, Vitest | O `@angular/build` 21 exige TypeScript `>=5.9 <6.0`. |
| banco | PostgreSQL 17 (`postgres:17-alpine`) | Porta **5433** no host, 5432 no container. |

## Setup

### 1. Banco de dados

```bash
cp .env.example .env
docker compose up -d
docker compose ps        # aguarde o status "healthy"
```

O PostgreSQL fica exposto em `localhost:5433` por padrão. A 5433 foi escolhida para não conflitar com outro Postgres que já use a 5432 no host. Para mudar a porta, altere `POSTGRES_PORT` em `.env` e o `DATABASE_URL` em `apps/api/.env`. Os dois precisam ficar em sincronia.

> `npm run db:down` (ou `docker compose down`) para o container, mas preserva os dados no volume `postgres-data`. **Não** use `down -v` a menos que queira apagar o banco.

### 2. API (`apps/api`)

```bash
cd apps/api
cp .env.example .env
npm install
npx prisma migrate status   # confirma a conexão com o banco
npx prisma generate         # gera o Prisma Client em generated/prisma
npm run start:dev           # http://localhost:3000 (health: GET /health)
```

Outros scripts: `npm run build`, `npm test`, `npm run test:e2e`, `npm run lint`.

### 3. Web (`apps/web`)

```bash
cd apps/web
npm install
npm start                   # http://localhost:4200
```

Outros scripts: `npm run build`, `npm test`.

## Atalhos na raiz (opcionais)

Os scripts do `package.json` da raiz só repassam os comandos para as apps:

| Script | O que faz |
|---|---|
| `npm run install:all` | `npm install` em `apps/api` e em `apps/web` |
| `npm run dev:api` | sobe a API em modo watch |
| `npm run dev:web` | sobe a web (`ng serve`) |
| `npm run db:up` / `npm run db:down` | sobe e derruba o PostgreSQL |

## Contratos compartilhados

`packages/contracts/src/index.d.ts` guarda os tipos usados pela API e pela web. Cada app aponta para ele via `paths` no próprio `tsconfig.json` (`@schoolflow/contracts`), sem instalação.

```ts
import type { HealthStatus } from '@schoolflow/contracts';
```

Use sempre `import type`. Por ser um arquivo `.d.ts`, ele não pode conter código de runtime.

## Assistentes de IA

- `apps/web/.vscode/mcp.json`: MCP do Angular CLI (boas práticas e exemplos do Angular).
- `apps/api/.agents/skills/`: **fonte única** das skills oficiais do NestJS (`nestjs*`) e do Prisma (`prisma-cli`, `prisma-client-api`, `prisma-orm-setup`). As versões do Prisma estão em `apps/api/skills-lock.json`.
- `apps/api/.claude/skills/`: symlinks relativos para `.agents/skills/`, usados pelo Claude Code.
- `apps/api/AGENTS.md`: regras do projeto para agentes (versões fixadas, porta, contratos, skills).

Ao reinstalar as skills do NestJS (`npx @nestjs/skills add --agent all`), o comando volta a copiar as skills para `.claude/skills/`. Troque as cópias por symlinks de novo.
