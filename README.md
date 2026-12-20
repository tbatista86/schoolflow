# SchoolFlow

SaaS **multi-tenant** de gestão escolar: uma única aplicação compartilhada atende várias escolas, com o isolamento entre elas (tenants) garantido pelo backend e por constraints do banco relacional.

> **Status:** fase inicial (bootstrap). O monorepo, o banco local, a API com health check e o frontend Angular já estão configurados. As funcionalidades de negócio serão entregues de forma incremental, guiadas por specs do [OpenSpec](#fluxo-de-desenvolvimento-openspec).

## Sobre o projeto

Projeto de portfólio conduzido por **Tiago Batista**, no papel de **Tech Lead com abordagem AI-first**: agentes de IA (Claude Code e skills oficiais do NestJS, do Prisma e do Angular) participam de todo o ciclo, da proposta à revisão. As decisões técnicas, os padrões e a validação final ficam com o tech lead. Na prática:

- **Decisões registradas**: a arquitetura é definida em ADRs ([`docs/adr/`](docs/adr/)), com alternativas e histórico.
- **Desenvolvimento orientado a spec**: cada mudança nasce como uma change do OpenSpec (proposta, design e tasks) antes de virar código.
- **Agentes com regras explícitas**: `AGENTS.md` e as skills versionadas dizem aos agentes quais versões, padrões e limites seguir.
- **Segurança desde o início**: nenhum segredo no repositório e varredura automática no CI (veja [Segurança](#segurança)).

## Arquitetura

As decisões estão registradas na [ADR-001](docs/adr/ADR-001-initial-architecture.md). Em resumo:

- **Monólito modular**: microsserviços foram descartados por ora, por causa da complexidade operacional.
- **Banco compartilhado entre tenants**: PostgreSQL, com as queries e a autorização sempre filtradas pelo tenant.
- **Monorepo simples**, sem Nx e sem npm workspaces. **`apps/api` e `apps/web` são projetos npm independentes**: cada um tem o próprio `package.json`, `package-lock.json` e `node_modules`, e é instalado e executado separadamente.
- **Docker Compose** para o ambiente local.

| Camada | Stack | Observação |
|---|---|---|
| Backend (`apps/api`) | NestJS 12, TypeScript 6.0, Prisma ORM 7.10.1, Vitest | Projeto **ESM** (`"type": "module"`): imports relativos terminam em `.js`. O Prisma fica fixado em versão exata, porque a tag `latest` do npm aponta para uma RC do Prisma 8. |
| Frontend (`apps/web`) | Angular 21.2, TypeScript 5.9, Vitest | O `@angular/build` 21 exige TypeScript `>=5.9 <6.0`. |
| Banco | PostgreSQL 17 (`postgres:17-alpine`) | Porta **5433** no host e 5432 no container. |
| Contratos (`packages/contracts`) | Tipos TypeScript (`.d.ts`) | Compartilhados entre API e web, sem instalação. |

## Estrutura

```
schoolflow/
├── apps/
│   ├── api/                NestJS + Prisma (backend)
│   └── web/                Angular (frontend)
├── packages/
│   └── contracts/          tipos TypeScript compartilhados (só .d.ts)
├── docs/
│   ├── adr/                decisões de arquitetura (ADRs)
│   ├── architecture/
│   └── product/
├── openspec/               specs e changes (desenvolvimento orientado a spec)
├── docker-compose.yml      PostgreSQL 17 local
├── .env.example            credenciais do banco local
└── package.json            atalhos opcionais (sem dependências)
```

## Pré-requisitos

- Node.js >= 20.19 (testado com 24)
- npm >= 10
- Docker com Docker Compose

## Como rodar localmente

### 1. Banco de dados

```bash
cp .env.example .env     # depois troque POSTGRES_PASSWORD no .env
docker compose up -d
docker compose ps        # aguarde o status "healthy"
```

O `docker compose` só sobe se `POSTGRES_PASSWORD` estiver definido no `.env`: não existe senha padrão no código. O PostgreSQL fica em `localhost:5433`. A porta 5433 evita conflito com outro Postgres que já use a 5432 no host. Para trocá-la, altere `POSTGRES_PORT` no `.env` da raiz **e** o `DATABASE_URL` em `apps/api/.env`, mantendo os dois em sincronia.

> `docker compose down` (ou `npm run db:down`) para o container, mas preserva os dados no volume `postgres-data`. **Não** use `down -v`, a menos que queira apagar o banco.

### 2. API (`apps/api`)

```bash
cd apps/api
cp .env.example .env        # use no DATABASE_URL a mesma senha do .env da raiz
npm install
npx prisma migrate status   # confirma a conexão com o banco
npx prisma generate         # gera o Prisma Client em generated/prisma
npm run start:dev           # http://localhost:3000
```

Confira se a API está no ar:

```bash
curl http://localhost:3000/health
# {"status":"ok","timestamp":"..."}
```

| Script | O que faz |
|---|---|
| `npm run start:dev` | sobe a API em modo watch |
| `npm run build` | compila para `dist/` |
| `npm test` | testes unitários (Vitest) |
| `npm run test:e2e` | testes end-to-end |
| `npm run lint` | lint com oxlint |

### 3. Web (`apps/web`)

```bash
cd apps/web
npm install
npm start                   # http://localhost:4200
```

Outros scripts: `npm run build` e `npm test`.

### Atalhos na raiz (opcionais)

Os scripts do `package.json` da raiz apenas repassam os comandos para as apps:

| Script | O que faz |
|---|---|
| `npm run install:all` | roda `npm install` em `apps/api` e em `apps/web` |
| `npm run dev:api` | sobe a API em modo watch |
| `npm run dev:web` | sobe a web (`ng serve`) |
| `npm run db:up` / `npm run db:down` | sobe e derruba o PostgreSQL |

## Contratos compartilhados

`packages/contracts/src/index.d.ts` reúne os tipos usados pela API e pela web. Cada app o resolve pelo alias `@schoolflow/contracts`, definido em `paths` no próprio `tsconfig.json`:

```ts
import type { HealthStatus } from '@schoolflow/contracts';
```

Use sempre `import type`. Como é um arquivo `.d.ts`, ele não pode conter código de runtime.

## Fluxo de desenvolvimento (OpenSpec)

Toda mudança relevante passa por uma *change* do [OpenSpec](https://github.com/Fission-AI/OpenSpec) antes de ser implementada:

1. **Proposta**: `proposal.md`, `design.md` e `tasks.md` em `openspec/changes/<nome>/`.
2. **Implementação**: execução das tasks.
3. **Arquivamento**: a change vai para `openspec/changes/archive/` e as specs resultantes passam a valer em `openspec/specs/`.

O bootstrap do monorepo foi a primeira change: [`2026-12-19-bootstrap-monorepo`](openspec/changes/archive/2026-12-19-bootstrap-monorepo/).

Decisões de arquitetura duradouras ficam em [`docs/adr/`](docs/adr/).

## Segurança

- **Nenhum segredo versionado.** Os arquivos `.env` estão no `.gitignore`. O repositório só tem os `.env.example`, com valores de exemplo (`troque-esta-senha`).
- **Varredura de segredos no CI.** O workflow [`secret-scan`](.github/workflows/secret-scan.yml) roda o [gitleaks](https://github.com/gitleaks/gitleaks) no histórico completo a cada push e a cada pull request, e falha se encontrar uma credencial.
- **Proteção no GitHub.** O *secret scanning* e o *push protection* estão ativos: um push com uma chave conhecida é bloqueado antes de chegar ao repositório.
- **Verificação local** antes de abrir um PR:

  ```bash
  docker run --rm -v "$PWD":/repo zricethezav/gitleaks:latest git /repo --redact -v
  ```

Se uma credencial vazar, revogue-a no provedor **primeiro**. Apagá-la do histórico do Git não basta, porque ela já pode ter sido copiada.

## Assistentes de IA

- `apps/web/.vscode/mcp.json`: MCP do Angular CLI (boas práticas e exemplos do Angular).
- `apps/api/.agents/skills/`: **fonte única** das skills oficiais do NestJS (`nestjs*`) e do Prisma (`prisma-cli`, `prisma-client-api`, `prisma-orm-setup`). As versões das skills do Prisma estão em `apps/api/skills-lock.json`.
- `apps/api/.claude/skills/`: symlinks relativos para `.agents/skills/`, usados pelo Claude Code.
- `apps/api/AGENTS.md`: regras do projeto para agentes (versões fixadas, porta, contratos, skills).

Ao reinstalar as skills do NestJS (`npx @nestjs/skills add --agent all`), o comando volta a copiar as skills para `.claude/skills/`. Depois disso, troque as cópias por symlinks de novo.
