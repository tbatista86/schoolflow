# Proposal

## Why

O repositório do SchoolFlow estava vazio: só existia a configuração do OpenSpec. A ADR-001 definiu a arquitetura inicial (Angular 21, NestJS, PostgreSQL, Prisma estável, monólito modular em monorepo sem Nx, e Docker Compose). Nenhuma feature do roadmap de 90 dias pode começar sem essa base instalada e rodando localmente.

Back-end e front-end são projetos independentes que compartilham o mesmo repositório. Cada um instala e roda de forma separada, sem npm workspaces.

## What Changes

- Criar a estrutura do repositório com `apps/`, `packages/` e `docs/`. O `package.json` raiz não declara dependências nem workspaces e tem só scripts de conveniência.
- Gerar `apps/web` com o Angular CLI 21, como projeto npm independente (`node_modules` e `package-lock.json` próprios).
- Gerar `apps/api` com o Nest CLI 12 (projeto ESM), como projeto npm independente, com Prisma ORM **7.10.1 fixado** e configurado para o PostgreSQL local, ainda sem modelos de domínio.
- Expor `GET /health` na api como verificação mínima de vida, usando o tipo compartilhado `HealthStatus`, coberto por testes unitários e e2e.
- Criar `packages/contracts` só com declarações TypeScript (`.d.ts`), consumidas por web e api via alias de `tsconfig` (só tipos, sem instalação, sem build).
- Criar `docker-compose.yml` com o serviço PostgreSQL para desenvolvimento local, publicado por padrão na porta **5433** do host.
- Manter as skills oficiais de agentes de IA do NestJS e do Prisma em `apps/api`, com `.agents/skills` como fonte única. Mantém só as skills relevantes à stack (PostgreSQL local, Prisma ORM, Client e CLI).
- Criar a estrutura de documentação `docs/architecture`, `docs/adr` e `docs/product`, e registrar a ADR-001 como **Accepted**, com o histórico da troca de npm workspaces por projetos independentes.
- Criar `README.md` com os pré-requisitos e os comandos para subir cada projeto separadamente.

## Capabilities

### New Capabilities

Nenhuma. Esta change é só de infraestrutura e ferramental (scaffold, dependências, ambiente local). O `GET /health` é uma sonda técnica do scaffold, não uma capacidade de produto, por isso a change usa `skip_specs: true`.

### Modified Capabilities

Nenhuma.

## Impact

- **Código:** cria toda a estrutura inicial do repositório (`apps/`, `packages/`, `docs/`, arquivos raiz).
- **Dependências:**
  - `apps/web`: Angular 21.2 e TypeScript 5.9 (o `@angular/build` 21 exige TypeScript `>=5.9 <6.0`).
  - `apps/api`: NestJS 12, TypeScript 6.0, Prisma e `@prisma/client` 7.10.1 em versão exata, Vitest e oxlint.
  - Requer Node.js >= 20.19 (o ambiente atual tem 24.21) e Docker Compose.
- **Sistemas:** container PostgreSQL 17 local via Docker Compose, na porta 5433 do host.
- **ADR-001:** o item "A simple npm workspaces monorepo without Nx" passa a ser "A simple monorepo without Nx, with web and api as independent npm projects". Status: Accepted.
- **Fora de escopo:** modelagem multi-tenant (`Tenant` e escopo de queries), autenticação, observabilidade/APM, pipeline de CI e containerização de web e api. Ficam para changes futuras.

## Histórico de revisões

- **Rev. 1:** proposta inicial com npm workspaces.
- **Rev. 2:** web e api viram projetos npm independentes, a pedido do projeto.
- **Rev. 3 (pós-revisão de 2026-12-19):** a versão citada corrigida de "NestJS 11" para NestJS 12, que é a versão que o CLI de fato gerou. Prisma fixado em 7.10.1, porta 5433, `GET /health` incluído no escopo com testes, skills de agentes incluídas no escopo, e ADR-001 como Accepted.
