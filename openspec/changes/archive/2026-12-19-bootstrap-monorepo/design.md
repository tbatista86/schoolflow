# Design

## Context

No início, o repositório tinha só `openspec/`. O ambiente local tem Node 24.21, npm 11.19, Docker 29.8 e Docker Compose v5.5. Nele já roda um container `postgres` de outro projeto na porta 5432. As decisões de stack vêm da ADR-001 (ver proposal.md, seção Why). Este documento cobre só **como** montar a base.

Estrutura alvo:

```
schoolflow/
+-- apps/
|   +-- web/            Angular 21.2 / TS 5.9   (package.json + lock + node_modules proprios)
|   +-- api/            NestJS 12 (ESM) / TS 6.0 / Prisma 7.10.1  (idem)
|       +-- .agents/skills/   skills de agentes (fonte unica)
|       +-- .claude/skills/   symlinks -> ../../.agents/skills/*
+-- packages/
|   +-- contracts/      src/index.d.ts (so declaracoes; sem install, sem build)
+-- docs/
|   +-- architecture/
|   +-- adr/            ADR-001-initial-architecture.md (Accepted)
|   +-- product/
+-- docker-compose.yml  (postgres 17, host:5433 -> container:5432)
+-- package.json        (so scripts de conveniencia, sem deps, sem workspaces)
+-- README.md
```

```
  apps/web ---(tsconfig paths, import type)---+
                                              v
                              packages/contracts/src/index.d.ts
                                              ^
  apps/api ---(tsconfig paths, import type)---+
     |
     +-- GET /health  --> HealthStatus
     +-- Prisma 7.10.1 (prisma7.config.ts) --> postgres :5433 (docker compose)
```

## Goals / Non-Goals

**Goals:**
- Cada app instala e roda isoladamente: `cd apps/api && npm install && npm run start:dev`, e o mesmo para `apps/web` com `npm start`.
- Nenhuma app depende do `node_modules` da outra nem de um `node_modules` na raiz.
- `docker compose up -d` sobe um PostgreSQL acessível pela api.
- web e api enxergam os tipos de `packages/contracts` sem instalar nada.

**Non-Goals:**
- Sem npm workspaces, sem lockfile na raiz e sem hoisting.
- Nenhum modelo Prisma de domínio, nem `Tenant`. O isolamento multi-tenant terá uma change própria.
- Sem CI, sem Dockerfile para web ou api, sem configuração de deploy.
- Sem observabilidade/APM de terceiros (ver D9).
- Sem commits nesta change.

## Decisions

### D1. Apps como projetos npm independentes, sem workspaces
Cada app tem seu próprio `package.json`, `package-lock.json` e `node_modules`, com versões de TypeScript, linter e test runner escolhidas por cada framework.
- **Por quê:** web e api são projetos separados que rodam separadamente. Não compartilhar `node_modules` evita conflitos de versão entre Angular e Nest (TypeScript, RxJS, test runners) e permite atualizar um sem afetar o outro. Também facilita uma futura separação em repositórios distintos, prevista na ADR.
- **Alternativa:** npm workspaces com lockfile único. Foi a proposta original (Rev. 1), rejeitada a pedido do projeto: o acoplamento das instalações não compensa nesta fase.
- **Consequência:** a ADR-001 foi ajustada e aceita com esse texto (ver D6).

### D2. Scaffold com os CLIs oficiais
`apps/web` foi gerada com `@angular/cli@21` (`ng new`) e `apps/api` com `@nestjs/cli@latest` (`nest new`, que resolveu para a 12), ambos com `--skip-git`. Cada CLI instala as dependências na própria pasta.
- **Por quê:** os CLIs entregam lint, testes e build já configurados e alinhados às convenções de cada framework.
- **Alternativa:** montar as apps à mão, com setup mínimo. Foi rejeitada: dá mais trabalho e tende a divergir das convenções oficiais.
- **Pós-scaffold:** os pacotes foram renomeados para `@schoolflow/api` e `@schoolflow/web`. Removi o que o scaffold do Nest trouxe além do pedido (ver D9).

### D3. Docker Compose só com o PostgreSQL, porta 5433 no host
O `docker-compose.yml` sobe só o serviço `postgres` (`postgres:17-alpine`), com volume nomeado `postgres-data` e healthcheck `pg_isready`. As credenciais ficam no `.env` da raiz, com um `.env.example` versionado. A api tem o próprio `apps/api/.env` (e `.env.example`) com `DATABASE_URL`.
- **Porta 5433 (revisão):** a 5432 do host já está ocupada pelo container `postgres` de outro projeto. Por padrão, o SchoolFlow publica `${POSTGRES_PORT:-5433}:5432`. Dentro do container a porta segue 5432. Quem tiver a 5432 livre pode mudar `POSTGRES_PORT` no `.env` da raiz e o `DATABASE_URL` em `apps/api/.env`, que precisam ficar em sincronia.
- **Por quê:** hot-reload mais rápido e menos atrito no dia a dia. Containerizar as apps só agrega valor quando houver deploy.
- **Alternativa:** compose com web, api e db. Fica adiado.

### D4. `packages/contracts` só com declarações `.d.ts`, consumido via alias de `tsconfig`
`packages/contracts` contém **apenas** `src/index.d.ts` (com `type` e `interface`) e um `tsconfig.json`, sem `package.json` e sem build. Cada app declara em seu `tsconfig.json` um alias `"@schoolflow/contracts": ["../../packages/contracts/src/index.d.ts"]` e importa só com `import type`.
- **Por que `.d.ts`, e não `.ts`:** descoberto na implementação. O `tsc` do Nest rejeita qualquer `.ts` fora do `rootDir` (TS6059), mesmo com `import type`. Arquivos de declaração ficam isentos dessa checagem, e a linguagem passa a impedir código de runtime no pacote. O `tsconfig` do pacote usa `skipLibCheck: false` para que o próprio `.d.ts` seja checado.
- **Por quê:** mantém as apps independentes (nenhum link ou instalação cruzada) e ainda garante um contrato único. Como `import type` é apagado na compilação, nada de `contracts` entra no bundle da web nem no `dist` da api.
- **Alternativas:** (a) `"@schoolflow/contracts": "file:../../packages/contracts"` no `package.json` de cada app, que cria um symlink no `node_modules` e acopla as instalações; (b) publicar o pacote num registry privado, que é excessivo agora. Vamos reavaliar quando o pacote precisar de código de runtime, como validadores ou enums.
- **Regras:**
  - Proibido import de valor de `@schoolflow/contracts`, só `import type`.
  - Nenhum arquivo além de `*.d.ts` e `tsconfig.json` em `packages/contracts`.
  - A checagem é feita com o `tsc` de **cada app** (TS 6.0 e TS 5.9), nunca com um `typescript@latest` avulso.
- **Incidente (revisão):** o `nest build` que falhou com TS6059, quando o pacote ainda era `index.ts`, emitiu `src/index.js` e `src/index.js.map` ao lado do fonte. Isso acontece porque o Nest compila com `noEmitOnError` desligado. Esses arquivos foram removidos, e o `.gitignore` passou a bloquear `packages/contracts/**/*.js*`.

### D5. `package.json` raiz só com conveniência
O `package.json` raiz tem `"private": true`, sem `dependencies` e sem `workspaces`. Os scripts só delegam para as apps via `npm --prefix`: `install:all`, `dev:api`, `dev:web`, `db:up`, `db:down`. Usá-los é opcional, e cada app continua funcionando sozinha dentro da própria pasta.

### D6. Documentação e ADR
A ADR-001 está em `docs/adr/ADR-001-initial-architecture.md`, com o item "A simple npm workspaces monorepo without Nx" trocado por "A simple monorepo without Nx, with web and api as independent npm projects".
- **Status (revisão):** passou de `Proposed` para `Accepted`, com uma seção *Decision History* que registra a troca de workspaces por projetos independentes e o motivo. Como a ADR nunca tinha sido aceita, editar o texto antes da aceitação é legítimo, e não é preciso criar uma ADR-002.
- As pastas `architecture/` e `product/` ficam com um `.gitkeep`. O `README.md` documenta o setup de cada app separadamente.

### D7. Versões e compatibilidade (revisão)

| Projeto | Pacote | Versão | Faixa no package.json | Motivo |
|---|---|---|---|---|
| api | `@nestjs/*` | 12.7.x | `^12` | Major atual do CLI. Exige Node >= 20. |
| api | `typescript` | 6.0.x | `^6.0.2` | Default do scaffold do Nest 12. |
| api | `prisma`, `@prisma/client` | 7.10.1 | **exata** | A tag `latest` do CLI no npm aponta para `8.0.0-rc.45` (pré-release), e a ADR exige versão estável. A versão exata evita que um `npm i prisma@latest` ou um `npm update` puxe a RC. |
| api | `vitest` / `oxlint` | 4.1 / 1.x | `^` | Default do scaffold. |
| web | `@angular/*` | 21.2.x | `^21.2.0` | ADR-001. A 22 existe, mas está fora da stack aprovada. |
| web | `typescript` | 5.9.x | `~5.9.2` | O `@angular/build` 21 exige `>=5.9 <6.0`. |

- **Api em ESM:** o Nest 12 gera o projeto com `"type": "module"` e `module`/`moduleResolution: nodenext`. Imports relativos precisam da extensão `.js` (ex.: `./app.service.js`), e o bootstrap usa top-level `await`.
- **Prisma 7:** a configuração fica em `prisma7.config.ts` (nome gerado pelo `prisma init` 7.10), que carrega `.env` via `dotenv/config` e fornece `DATABASE_URL`. O generator é `prisma-client`, com saída em `generated/prisma` (ignorado pelo git).
- **Install scripts:** o npm 11 bloqueia por padrão os scripts `prisma` (preinstall) e `@prisma/engines` (postinstall). `validate`, `migrate status` e `generate` foram verificados sem eles (ver tasks 8.x). Se algum comando de migração exigir os engines, a liberação é `npm install-scripts approve prisma @prisma/engines` em `apps/api`. Essa liberação é uma decisão consciente e deve ser registrada.

### D8. Skills de agentes de IA (revisão)
As skills oficiais vêm de duas fontes: `npx @nestjs/skills add --agent all`, rodado pelo scaffold do Nest, e o `prisma init`, que registra as versões em `skills-lock.json`. Ficam em `apps/api`.
- **Fonte única:** `apps/api/.agents/skills/`.
- **Claude Code:** `apps/api/.claude/skills/<skill>` são **symlinks relativos** para `../../.agents/skills/<skill>`. Antes, as 6 skills do NestJS eram cópias idênticas em `.claude`, o que trazia risco de divergência.
- **Windsurf:** a pasta `.windsurf/` foi removida. O Windsurf não está instalado no ambiente, nem como app nem como extensão, e a decisão é manter integrações específicas de ferramenta só quando forem necessárias e funcionais. Se alguém passar a usar Windsurf, basta recriar os symlinks.
- **Skills mantidas:**
  - NestJS: `nestjs`, `nestjs-auth`, `nestjs-data`, `nestjs-feature`, `nestjs-production`, `nestjs-testing`.
  - Prisma: `prisma-cli`, `prisma-client-api`, `prisma-orm-setup`.
- **Skills removidas e motivo:**
  - `prisma-mongodb-upgrade`: o banco é PostgreSQL.
  - `prisma-compute`: hospedagem na Prisma Compute.
  - `prisma-postgres-setup`: banco na nuvem Prisma Postgres, enquanto o nosso é local.
  - `prisma-postgres-upgrade`: migração para Prisma 8, enquanto a stack fixa a 7.10.1.
  - `prisma-driver-adapter-implementation`: serve para desenvolver adapters, e não há necessidade concreta.
  - `prisma-upgrade-v7`: o projeto já nasceu na v7.
  - `prisma-database-setup` e `prisma-postgres`: aliases descontinuados de skills que já estão cobertas ou foram removidas.
  - As entradas correspondentes saem do `skills-lock.json`.
- **Atenção:** a `prisma-orm-setup` sugere Prisma 8 para aplicações **novas**. Neste projeto vale a versão fixada (D7). Ao rodar `npx @nestjs/skills add --agent all` de novo, o comando recria cópias em `.claude`, que precisam ser trocadas por symlinks outra vez.

### D9. Itens do scaffold removidos
- **`@nestjs/observe`:** agente de APM ligado por padrão ao SaaS `observe.nestjs.com`. Foi removido, junto com a seção correspondente do `AGENTS.md` e do README da api. Motivo: enviaria traces, logs e erros de um sistema com dados de alunos para um terceiro, com implicações de LGPD. Observabilidade terá uma change própria.
- **`@nestjs/mau` e o script `deploy`:** deploy na nuvem do Nest, fora do escopo.

### D10. `GET /health` (revisão)
O controller raiz da api expõe `GET /health`, que retorna `HealthStatus` (`{ status: 'ok', timestamp: <ISO 8601> }`). É a sonda mínima usada na verificação integrada e prova o consumo de `@schoolflow/contracts` em tempo de compilação. Não consulta o banco: verificar a saúde de dependências fica para a change de observabilidade. Tem cobertura no teste unitário do controller e no e2e.

## Risks / Trade-offs

- [Versões de TypeScript divergentes (6.0 e 5.9) podem interpretar os tipos de `contracts` de forma diferente] → manter `contracts` com TypeScript simples e checar com o `tsc` de ambas as apps (D4).
- [Alguém fazer import de valor de `contracts` e quebrar o build] → `.d.ts` impede código de runtime, e a regra de `import type` reforça.
- [O Nest emite saída mesmo com erro de tipo (`noEmitOnError` desligado) e pode sujar diretórios fora do `rootDir`] → `.gitignore` bloqueia `.js` em `contracts`, e a checagem de "só `.d.ts`" entra na verificação.
- [Duas instalações completas ocupam mais disco e tempo de CI] → aceito em troca do isolamento.
- [Porta do Postgres em conflito] → padrão 5433, configurável via `POSTGRES_PORT`, sempre em sincronia com o `DATABASE_URL` da api.
- [Prisma `latest` é uma RC] → versões exatas no `package.json`, que só devem ser atualizadas com decisão explícita.
- [Skills reinstaladas voltam a duplicar ou trazem skills irrelevantes] → documentado em D8, verificado com `diff`/`find -xtype l`.
- [Credenciais no `.env` vazarem] → versionar só os `.env.example` e incluir `.env` no `.gitignore`.
