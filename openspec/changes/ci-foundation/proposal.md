# Proposal: ci-foundation

## Why

A `main` aceita hoje push direto e o único CI é o `secret-scan`, que usa duas referências mutáveis (`actions/checkout@v4` e `zricethezav/gitleaks:latest`) proibidas pela spec `ci-quality-gates`. A ADR-003 (item 19) coloca a `ci-foundation` como primeira change de implementação da trilha de entrega: sem gates obrigatórios, nenhuma change seguinte (`api-foundation`, `database-foundation`, `container-images`) tem como provar que chega à `main` verificada.

## What Changes

- Workflows do GitHub Actions para PRs contra a `main` e para push na `main`, com um job por aplicação (`apps/api`, `apps/web`) e jobs transversais.
- Instalação reproduzível: `npm ci` por aplicação, a partir do próprio lockfile, com Node `24.21.0` fixado em `.nvmrc`, fonte única no CI e coerente com `engines`.
- Gates da API: verificação de formato (script novo), `lint` (existente), verificação de tipos do código de produção e dos testes, excluindo `test/spike` (script novo, sem `prisma generate`), `test` (existente), `build` (existente).
- Gates da web: verificação de formato e lint com angular-eslint 21 (scripts novos), compilador Angular com `strictTemplates` via `build` de produção (existente), testes em execução única (flag a confirmar), `build`.
- Gate de validação OpenSpec em modo estrito, com o CLI fixado em `2.4.1`.
- Gitleaks no histórico completo, agora com action por SHA e imagem por digest (**altera** o workflow `secret-scan` existente).
- Política de vulnerabilidades compartilhada (D24 do design arquivado `2026-12-24-delivery-architecture`; ADR-003, item 7), parte do `npm audit`: verificador próprio testado, fail-closed, com exceções justificadas e com validade.
- CodeQL para JavaScript/TypeScript, com bloqueio de findings altos ou críticos.
- Endurecimento: permissões mínimas, PRs de forks sem segredos, actions por SHA completo verificadas pelo zizmor, inventário de ferramentas usadas em `run:`.
- Cache seguro: apenas o cache de downloads do npm, por lockfile, sem cache de `node_modules` ou de saídas de build.
- Inventário de gates em `docs/architecture/` e proteção da `main` (ruleset) com os mesmos checks, sem bypass.
- Dependabot para npm (duas apps) e GitHub Actions.

## Capabilities

### New Capabilities

Nenhuma.

### Modified Capabilities

- `ci-quality-gates`: acrescenta requisitos de estratégia de monorepo (gates por aplicação), de gates obrigatórios que sempre reportam status, de cache que não atravessa fronteiras de confiança, de runtime exato declarado, de gate de vulnerabilidades fail-closed e de token somente leitura por padrão. Os requisitos existentes não mudam; esta change os implementa, exceto os gates de banco e de isolamento (atribuídos à `database-foundation`, `tenant-context` e `first-business-module`).

## Impact

- **Arquivos novos:** `.github/workflows/*`, `.github/dependabot.yml`, arquivo de versão do Node, arquivo de política de vulnerabilidades, script de verificação da política e seus testes, inventários de gates e de ferramentas em `docs/architecture/`.
- **Arquivos alterados:** `.github/workflows/secret-scan.yml`; `apps/api/package.json` e `apps/web/package.json` (scripts novos, devDependencies de lint da web); lockfiles das apps; possivelmente arquivos com formatação divergente.
- **Configuração do GitHub (fora do repositório, feita pelo Tech Lead):** ruleset da `main`, aprovação para contribuidores externos de primeira vez, CodeQL/code scanning.
- **Fora do escopo:** gates de banco e de isolamento, imagens, varredura de imagens, deploy.
- **Dependências:** ADR-002 e ADR-003 aceitas na `main` (atendido em `97ba072`); ferramentas (Q12) aprovadas pelo Tech Lead em 2026-12-25: zizmor, verificador próprio, angular-eslint 21, OpenSpec CLI 2.4.1.
