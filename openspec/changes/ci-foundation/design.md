# Design: ci-foundation

## Context

Motivação em `proposal.md`. Requisitos em `openspec/specs/ci-quality-gates/spec.md` (alvo) e no delta desta change. Escopo e critérios de conclusão herdados do design arquivado `2026-12-24-delivery-architecture` (seção "Changes de implementação", item 1, e seção "CI").

Fatos verificados no repositório (commit `97ba072`):

- **Monorepo sem workspaces.** `apps/api` e `apps/web` são projetos npm independentes, cada um com `package-lock.json` (lockfileVersion 3). A raiz tem `package.json` sem dependências e sem lockfile; `engines.node >=20.19`. Não há arquivo de versão do Node. `apps/web` declara `packageManager: npm@11.19.0`. Ambiente local: Node 24.21.0, npm 11.19.0.
- **`packages/contracts`:** só `.d.ts`, consumido pelas apps via `paths` do tsconfig. Sem `package.json`; é verificado indiretamente pela compilação das apps.
- **API (`apps/api`), scripts existentes:** `lint` (`oxlint --type-aware src/ test/`), `test` (`vitest run`, `**/*.spec.ts`), `test:e2e` (sem banco hoje: `AppModule` não importa Prisma), `build` (`nest build`, `tsconfig.build.json` exclui `test` e `*spec.ts`), `format` (só escreve). Não há `format:check` nem verificação de tipos dos testes.
- **API, tipos dos testes:** `tsconfig.json` não tem `include`, logo cobre `test/spike/**`, que importa clientes Prisma gerados em `generated/` (ignorados pelo Git).
- **Web (`apps/web`), scripts existentes:** `build` (`ng build`, configuração padrão `production`, `strictTemplates: true`), `test` (`ng test`, builder `@angular/build:unit-test`). Prettier instalado, sem script. Sem lint.
- **OpenSpec:** CLI `@fission-ai/openspec@2.4.1` instalado globalmente na máquina local; não é dependência de nenhum `package.json`.
- **GitHub:** repositório público; `main` sem branch protection e sem rulesets; único workflow `secret-scan`.

## Goals / Non-Goals

**Goals:** todos os requisitos de `ci-quality-gates`, exceto "Database-backed tests run against PostgreSQL 17" e "Tenant isolation gates once the capability exists"; os requisitos adicionados pelo delta.

**Non-Goals:** gates de banco e de isolamento; build e varredura de imagens (`container-images`); deploy; mudar a estrutura do monorepo (sem workspaces, sem Nx, conforme ADR-001/README); cache de build do Angular ou do TypeScript; verificação de tipos e execução do spike `tenancy-rls-spike`.

## Decisions

Decisões D2, D3, D5, D7, D9 (ferramenta) e D4 (lint) aprovadas pelo Tech Lead em 2026-12-25.

### D1. Topologia dos workflows

- `ci.yml` (`pull_request` para `main` e `push` em `main`): jobs `api`, `web`, `openspec`, `vulnerability-policy`, `workflow-lint`.
- `secret-scan.yml` (existente, mantido como workflow próprio, referências corrigidas).
- `codeql.yml` (`pull_request`, `push` em `main` e agendamento semanal).
- Cada job de app executa seus gates em steps sequenciais, com `working-directory` da app. O nome do check identifica a app.
- **Todos os gates obrigatórios reportam status em todo PR para a `main`:** sem `paths`/`paths-ignore` nos workflows com checks obrigatórios, sem `if:` em nível de job que possa pular um check obrigatório, e sem `[skip ci]` aceito como forma de contornar (um check ausente deixa o PR bloqueado pelo ruleset, nunca liberado). Nomes de job estáveis, pois são os nomes registrados no ruleset.
- `concurrency` por `workflow + ref` com `cancel-in-progress: true` só para eventos `pull_request`; um run cancelado é substituído pelo run do commit mais novo, que reporta os mesmos checks.
- **Alternativa rejeitada:** um job por gate (matriz app × gate). Multiplica instalações e checks obrigatórios sem ganho de diagnóstico.

### D2. Instalação e runtime (aprovado)

- `npm ci` em cada app. Falha se `package.json` e lockfile divergem.
- **`.nvmrc` na raiz com `24.21.0`, fonte única da versão do Node.** Todo job que instala ou executa uma app usa `actions/setup-node` com `node-version-file: .nvmrc`. Nenhum workflow declara `node-version` literal (conferido na revisão do PR e no checklist do inventário).
- **Coerência com `engines`:** `24.21.0` satisfaz `engines.node >=20.19` da raiz, que não é alterado nesta change. As apps não declaram `engines`. Um step do job `workflow-lint` verifica que o `.nvmrc` satisfaz o `engines` da raiz com o pacote `semver` em versão exata (`npx --yes semver@<exata> -r "<engines>" "$(cat .nvmrc)"`), registrado no inventário. Mudar um dos dois de forma incompatível falha o gate.
- Atualização do `.nvmrc` por PR manual (o Dependabot não cobre esse arquivo).

### D3. Gates da API (typecheck aprovado)

| Gate | Comando | Situação |
|---|---|---|
| Formato | `npm run format:check` → `prettier --check "src/**/*.ts" "test/**/*.ts"` (mesmos globs do `format`) | script novo |
| Lint | `npm run lint` | existente |
| Tipos | `npm run typecheck` → `tsc --noEmit -p tsconfig.typecheck.json` | script e tsconfig novos |
| Testes | `npm test` | existente |
| e2e | `npm run test:e2e` | existente; sem banco hoje |
| Build | `npm run build` | existente |

- **`tsconfig.typecheck.json`** estende `tsconfig.json`, com `include: ["src/**/*.ts", "test/**/*.ts"]` e `exclude: ["test/spike/**", "node_modules", "dist", "generated"]`.
  - Cobre todo o código de produção (`src/**`, incluindo os arquivos que o `build` compila) e os testes unitários e e2e.
  - **Exclui explicitamente `test/spike`**, prova arquivada executada só por `test:spike`. Nenhum `prisma generate` é executado no CI para satisfazer o spike.
  - Prova de cobertura: a task de implementação insere um erro de tipo em `src/` e em `test/` e confirma a falha; e confirma que o gate passa sem o diretório `generated/`.
- O `build` continua sendo o gate de compilação de produção; o `typecheck` acrescenta os testes.
- `test:e2e` entra como gate enquanto não precisar de banco. Quando a `database-foundation` ligar o `AppModule` ao Prisma, ela move o e2e para o gate de banco.

### D4. Gates da web (lint aprovado)

| Gate | Comando | Situação |
|---|---|---|
| Formato | `npm run format:check` → `prettier --check "src/**/*.{ts,html,scss}"` | script novo |
| Lint | `npm run lint` → `ng lint` | script novo, via angular-eslint 21.x |
| Tipos + templates | `npm run build` (AOT, `strictTemplates`) | existente |
| Testes | `npm test -- <flag de execução única>` | flag a confirmar com `ng test --help` na versão instalada |
| Build | o mesmo `npm run build` | existente |

- **Lint:** `angular-eslint` na **major 21**, alinhada ao Angular 21.2. A instalação fixa a major no `package.json` e a versão exata no lockfile; uma major diferente da do Angular é recusada na revisão.
- O gate de tipos da web é o compilador Angular; um `tsc` isolado não substitui (spec).

### D5. Validação OpenSpec (aprovado)

- Job `openspec`: `npx --yes @fission-ai/openspec@2.4.1 validate --all --strict` (flags confirmadas com `openspec validate --help` na implementação).
- Versão `2.4.1` fixada no workflow e registrada no inventário de ferramentas. Atualização por PR que muda os dois.

### D6. Gitleaks

- Mantém `fetch-depth: 0` e o escopo atual (histórico completo em PR e push na `main`).
- `actions/checkout` por SHA completo; imagem `zricethezav/gitleaks` por digest (`@sha256:...`), registrada no inventário.
- Allow-list, se surgir, só por fingerprint de finding com motivo (`.gitleaksignore`), nunca por caminho.

### D7. Política de vulnerabilidades (aprovado)

Origem: D24 do design arquivado `2026-12-24-delivery-architecture` (ADR-003, item 7). Contrato detalhado (P1–P8 abaixo) aprovado pelo Tech Lead em 2026-12-26.

- **Arquivo único versionado** `security/vulnerability-policy.json`: limiar (`high`) e exceções `{ id, scope, reason, recorded, expires }`, com `scope` como `npm:api`, `npm:web` (e, futuramente, `image:*` na `container-images`).
- **Verificador próprio** `scripts/ci/vulnerability-policy.mjs`, sem dependências externas, que lê `npm audit --json` de cada app.
- **Falha (fail-closed) em qualquer um destes casos:**
  - vulnerabilidade `high` ou `critical` sem exceção válida para o mesmo `id` e `scope`;
  - exceção vencida (data do relógio do runner, sem edição manual);
  - exceção sem `id`, `scope`, `reason` não vazio, `recorded` ou `expires`, ou com data inválida;
  - `expires - recorded > 90 dias`, ou `recorded` no futuro;
  - arquivo de política ausente, ilegível, JSON inválido ou com campo desconhecido;
  - `npm audit` que falha por erro de execução (rede, registro), saída vazia ou JSON que não segue o formato esperado;
  - severidade desconhecida (tratada como `critical`).
- Exceção sem achado correspondente gera aviso no log (não falha), para limpeza.
- **Testes obrigatórios:** `node --test` com fixtures cobrindo cada caso acima e o caminho feliz, executados no mesmo job antes do verificador. O job falha se os testes falharem.

#### P1. Esquema da política (estrito)

- Raiz com exatamente três chaves: `version` (número `1`), `threshold` (somente `"high"`: um limiar mais alto violaria a ADR-003, item 7; um mais baixo não está aprovado) e `exceptions` (lista).
- Cada exceção tem exatamente `id`, `scope`, `reason`, `recorded`, `expires`, todos strings.
- Chave desconhecida, ausente ou com tipo errado, em qualquer nível, falha. `reason` vazio ou só com espaços falha. Par (`id`, `scope`) duplicado falha.
- `scope` aceito nesta change: `npm:api` ou `npm:web`; qualquer outro falha. Escopos `image:*` e o formato de `id` correspondente são definidos pela `container-images` (com `version: 2`, se necessário).

```json
{ "version": 1, "threshold": "high", "exceptions": [] }
```

```json
{
  "version": 1,
  "threshold": "high",
  "exceptions": [
    {
      "id": "GHSA-2c8w-hjqr-mv4x",
      "scope": "npm:web",
      "reason": "Afeta só o servidor de desenvolvimento; correção upstream pendente (link do advisory)",
      "recorded": "2026-12-26",
      "expires": "2027-03-26"
    }
  ]
}
```

#### P2. Identificador (escopo npm)

- **No escopo `npm:*`, o `id` é exclusivamente o GHSA** do advisory, extraído de `via[].url` (`https://github.com/advisories/GHSA-…`) e validado por `^GHSA(-[23456789cfghjmpqrvwx]{4}){3}$`. Exceção `npm:*` com `id` fora desse formato falha.
- Advisory no relatório npm sem URL GHSA válida é formato inesperado (falha).
- Uma exceção cobre o advisory em todos os pacotes afetados daquele escopo, e só ele.
- **Essa regra não se aplica à futura política de imagens:** o formato de `id` dos escopos `image:*` (por exemplo, CVE) é decidido na `container-images`.

#### P3. Entrada do verificador

- O verificador **não executa o npm**: só lê arquivos e decide pelo conteúdo, o que permite testes por fixtures.
- O workflow gera os relatórios a partir do lockfile, sem `npm ci` e sem scripts de instalação, incluindo dependências de desenvolvimento (supply chain do toolchain):

  ```sh
  npm audit --json --package-lock-only --prefix apps/api > "$RUNNER_TEMP/audit-api.json" || true
  npm audit --json --package-lock-only --prefix apps/web > "$RUNNER_TEMP/audit-web.json" || true
  ```

- O `|| true` é seguro: o código de saída do `npm audit` é ambíguo (1 tanto para achado quanto para erro) e quem decide é o conteúdo (P4).

#### P4. Achado × erro operacional; validação de contagens

Um relatório só é válido se tiver:

- `auditReportVersion === 2`;
- nenhuma chave `error` na raiz (presença de `{"error": …}` é erro operacional);
- `vulnerabilities` como objeto. Cada entrada representa **um pacote**, com `severity` (string) e `via` (lista não vazia de objetos de advisory e/ou nomes de pacote, estes apenas propagação). `via` ausente ou vazio, ou que cite um pacote sem entrada em `vulnerabilities`, torna o relatório inválido (saída 2): sem a origem, um achado alto passaria sem ser avaliado;
- `metadata.vulnerabilities` como objeto de inteiros ≥ 0, com `total`.

**Validação de contagens:** `metadata.vulnerabilities` conta **pacotes** (entradas de `vulnerabilities`) pela `severity` do pacote, e **não advisories**. Um pacote com vários advisories conta uma única vez. O verificador exige:

- `total` igual ao número de entradas de `vulnerabilities`;
- para cada severidade presente nas entradas ou em `metadata.vulnerabilities` (exceto `total`), a contagem do metadata (ausente = 0) igual ao número de entradas com aquela `severity`.

Divergência indica saída truncada ou formato inesperado e é erro operacional (saída 2).

- A política é avaliada **por advisory** (objetos em `via`), deduplicados por GHSA dentro do escopo; um pacote com vários advisories tem cada um avaliado e coberto separadamente.
- Severidades conhecidas: `info`, `low`, `moderate`, `high`, `critical`. Qualquer outra é tratada como `critical`.
- Arquivo ausente, vazio ou JSON inválido é erro operacional.

#### P5. Datas (UTC)

- Formato estrito `YYYY-MM-DD` com validação de calendário (`2027-02-30` falha).
- "Hoje" é a data UTC do relógio do runner.
- `expires` é inclusivo: a exceção vale até o fim desse dia UTC e vence quando hoje > `expires`.
- `recorded` > hoje falha; `expires` < `recorded` falha; `expires − recorded > 90` dias falha (exatamente 90 é aceito).

#### P6. Relógio nos testes

- O módulo exporta a função pura `evaluate({ policy, audits, today })`; a CLI usa sempre `new Date()`.
- Não há `--now` nem variável de ambiente para alterar a data (regra de D7: relógio do runner, sem edição manual).
- Casos dependentes de data são testados pela função pura; os testes da CLI cobrem só entrada e saída, sem dependência de data.

#### P7. Localização

- `scripts/ci/vulnerability-policy.mjs`: CLI e exports; executa como CLI só quando chamado diretamente.
- `scripts/ci/vulnerability-policy.test.mjs`.
- `scripts/ci/fixtures/vulnerability-policy/{policy,audit}/*.json`.
- Execução: `node --test "scripts/ci/**/*.test.mjs"`.

#### P8. Integração com o job `vulnerability-policy` (task 5.3)

- O `package.json` da raiz (versionado, sem dependências nem lockfile) não é alterado.
- Sequência do job: checkout → `setup-node` com `node-version-file: .nvmrc`, **sem cache** (nada é instalado) → testes (P7) → os dois `npm audit` (P3) → verificador. Se os testes falharem, o job para antes de avaliar qualquer resultado de audit.

#### Contrato da CLI

```sh
node scripts/ci/vulnerability-policy.mjs --policy security/vulnerability-policy.json \
  --audit npm:api="$RUNNER_TEMP/audit-api.json" --audit npm:web="$RUNNER_TEMP/audit-web.json"
```

- **Exige exatamente os dois escopos `npm:api` e `npm:web`**, cada um uma única vez. Escopo ausente, repetido ou desconhecido é erro de uso.
- **Saída 0:** nenhum advisory com severidade ≥ limiar sem exceção válida. Exceção sem achado correspondente gera `WARN` no stderr, sem falhar.
- **Saída 1 (violação de política):** uma linha por achado (`scope id severidade pacotes`) ou exceção vencida.
- **Saída 2 (entrada inválida):** uso incorreto; política ausente, ilegível ou fora do esquema (P1, P2, P5); relatório inválido (P4). Precedência sobre a saída 1. Todos os erros encontrados são listados, não só o primeiro; com política inválida, os relatórios não são avaliados.

#### Casos de teste obrigatórios (task 4.2)

- **Saída 0:** sem achados; só achado `moderate`; achado `high` com exceção válida; `expires` igual a hoje; exatamente 90 dias; exceção sem achado (WARN).
- **Saída 1:** `high` sem exceção; `critical` sem exceção; exceção com outro escopo; exceção vencida; severidade desconhecida; **um pacote com múltiplos advisories** (um `high` com exceção e outro `high` sem exceção falha; ambos com exceção passa, saída 0; contagem do metadata igual a 1).
- **Saída 2, política:** ausente; JSON inválido; campo desconhecido na raiz e na exceção; sem `id`, sem `scope`, sem `reason` (um caso por campo); `reason` vazio; data inválida; > 90 dias; `recorded` no futuro; `expires` < `recorded`; `threshold` ≠ `high`; escopo desconhecido; `id` npm fora do formato GHSA; exceção duplicada.
- **Saída 2, relatório:** vazio; JSON inválido; `{"error": …}`; `auditReportVersion` ≠ 2; `total` divergente; contagem por severidade divergente; advisory sem GHSA; `via` ausente; `via` vazio; `via` que cita pacote fora do relatório.
- **CLI:** códigos de saída; escopo ausente, repetido ou desconhecido; argumento inválido.

#### Tratamento dos achados altos (task 4.4)

Aprovado pelo Tech Lead em 2026-12-28.

| App | Override | Corrige | Versão fixada pela dependência | Remover quando |
|---|---|---|---|---|
| `api` | `effect` `^3.22.1` | GHSA-7589-6fvf-x4pw | 3.20.0 (`@prisma/config` 7.10.1) | o Prisma trouxer `effect` >= 3.22.1 |
| `api` | `mysql2` `^3.27.0` | GHSA-f763-mv98-7rv9 | 3.24.4 (`prisma` 7.10.1) | o Prisma trouxer `mysql2` >= 3.27.0 |
| `web` | `beasties` `^0.5.7` | GHSA-42h4-gpjh-8xhf e GHSA-67qx-9g9r-35qr (`domutils`) | 0.4.1 (`@angular/build` 21.2.34) | o `@angular/build` trouxer `beasties` >= 0.5.7 |

- Os overrides saem das versões que Prisma e Angular fixam. Prisma continua em 7.10.1 e Angular na major 21. O Prisma com essas versões não foi testado contra um banco real; a `database-foundation` repete a verificação.
- **`domutils` direto rejeitado:** forçar a major 4 sem atualizar o `beasties` quebra o build de produção (`adapter.isTag is not a function`).
- **`tar` (21 advisories, `npm:web`): exceções até 2027-03-28.** O `tar` 8 passa nos gates, mas quebra a extração do `pacote` (`extract needs input or file`), e o `pacote` mais recente ainda exige `tar` ^7. As exceções são removidas quando o Angular CLI usar `pacote` e `node-gyp` com `tar` >= 8.0.2.

### D8. CodeQL

- `github/codeql-action` (por SHA), linguagem `javascript-typescript`, `build-mode: none`, `security-events: write` só nesse job.
- Bloqueio pela regra de code scanning do ruleset (alertas de segurança `high` ou superior), disponível em repositório público. Se indisponível, o check do CodeQL entra como obrigatório.
- Dismiss exige motivo no próprio alerta (política documentada no inventário de gates).

### D9. Permissões mínimas, forks e fixação (zizmor aprovado)

- **`GITHUB_TOKEN` com permissões mínimas:**
  - `permissions: contents: read` no topo de todo workflow;
  - jobs só elevam o que usam: `security-events: write` no CodeQL; nenhum outro job desta change precisa de escrita;
  - padrão do repositório para o token configurado como somente leitura (Settings > Actions > Workflow permissions), para que um workflow sem `permissions` não herde escrita;
  - `actions/checkout` com `persist-credentials: false`.
- **Forks:** só o evento `pull_request`; nenhum `pull_request_target` ou `workflow_run` executando código do PR; nenhum segredo usado pelos gates; aprovação obrigatória para runs de contribuidores externos de primeira vez.
- **zizmor** no job `workflow-lint`, com versão exata no inventário. Política: **toda action referenciada por SHA completo de 40 caracteres, inclusive as de `actions/*` e `github/*`** (configuração da auditoria `unpinned-uses` exigindo hash para todos os `uses:`). Também falha em triggers perigosos, permissões excessivas e credenciais persistidas.
- **Inventário de ferramentas** (`docs/architecture/ci-tools.md`): cada action (SHA + versão legível), imagem (digest) e ferramenta executada em `run:` (versão exata), com origem. O zizmor cobre os `uses:`; o restante é conferido na revisão do PR.
- Se o plano oferecer a política "require actions to be pinned to a full-length commit SHA", ela é ativada como camada extra.

### D10. Cache sem compartilhamento entre fronteiras de confiança

- Único cache: `actions/setup-node` com `cache: npm` e `cache-dependency-path` no lockfile de cada app. Guarda o cache de downloads do npm (conteúdo endereçado por hash), com chave derivada do hash do lockfile.
- Sem cache de `node_modules`, `dist`, `.angular/cache`, `tsbuildinfo`, nem `actions/cache` manual.
- **Fronteiras:**
  - PR → `main`: o escopo de cache do GitHub Actions impede que a `main` restaure cache escrito no ref de um PR; PRs só leem o próprio ref e o da base;
  - integridade: o `npm ci` verifica cada tarball contra o `integrity` do lockfile; cache adulterado não é usado;
  - jobs privilegiados: o job do CodeQL (único com escrita) não restaura nem grava cache. Workflows futuros com escrita ou segredos (release, deploy) seguem a mesma regra, registrada no inventário para a `container-images`.

### D11. Inventário de checks e ativação do ruleset

- **Inventário** `docs/architecture/ci-gates.md`: nome exato de cada check obrigatório (`<workflow> / <job>`), o que verifica, a change que o ativou, a regra de remoção (change aprovada + inventário no mesmo PR) e os gates futuros (banco, isolamento) com a change responsável.
- **Referência do ruleset** versionada em `docs/architecture/main-ruleset.json`: alvo `main`, PR obrigatório com 0 aprovações (mantenedor único, declarado), checks obrigatórios do inventário com branch atualizada, bloqueio de push direto (via PR obrigatório), force push e deleção, lista de bypass vazia, regra de code scanning (D8).
- **Procedimento de ativação** (executado pelo Tech Lead, documentado no inventário):
  1. Confirmar, no PR da change, que todos os checks do inventário rodaram e estão verdes com os nomes exatos.
  2. Configurar o token padrão como somente leitura e a aprovação para contribuidores externos de primeira vez.
  3. Criar o ruleset a partir de `main-ruleset.json` (`gh api -X POST repos/{owner}/{repo}/rulesets --input docs/architecture/main-ruleset.json`) em modo `active`.
  4. Verificar com `gh api repos/{owner}/{repo}/rulesets/<id>` que checks e bypass coincidem com o arquivo.
  5. Tentar push direto de teste na `main` e confirmar recusa.
  6. Fazer o merge do PR da change pelo fluxo normal, já sob o ruleset.
  - **Rollback:** desativar o ruleset (`enforcement: disabled`) e reverter o PR; registrar o motivo.
- **Conferência inventário × ruleset:** manual na ativação e em todo PR que altera gates (checklist do PR). Automação só se o `GITHUB_TOKEN` com `contents: read` puder ler rulesets; nenhum PAT de longa duração é introduzido para isso.

### D12. Dependabot

- `npm` em `/apps/api` e `/apps/web`, `github-actions` em `/`, cadência semanal. Os PRs passam pelos mesmos gates (sem segredos no evento `pull_request` do Dependabot).
- **Espera de 7 dias** (`cooldown`) antes de propor uma versão nova, para reduzir o risco de pacote recém-comprometido. Aprovado pelo Tech Lead em 2026-12-28.
- **Majors do Angular (inclui `angular-eslint`, alinhado à major do Angular em D4) e do Prisma ignoradas:** as versões atuais foram fixadas por decisão; mudar de major exige change própria. Aprovado pelo Tech Lead em 2026-12-28.
- Um grupo por app para minor e patch, e um para actions; as demais majors vêm em PR próprio.

## Risks / Trade-offs

- [O CI pode revelar falhas pré-existentes (formato, lint da web, `npm audit` com altas)] → os gates rodam localmente primeiro; correção ou exceção com prazo antes do ruleset.
- [Flag de execução única do `ng test` diferente do esperado] → confirmada com `ng test --help` antes do workflow.
- [`npm audit` indisponível falha o gate] → aceito por desenho (fail-closed); reexecução manual.
- [Ruleset sem bypass trava o mantenedor se um check for renomeado] → nomes estáveis no inventário; renomear exige alterar ruleset e inventário no mesmo PR, com desativação temporária registrada.
- [Spike fora do typecheck pode quebrar sem aviso] → aceito: é prova arquivada, fora do CI; executado manualmente por `test:spike` quando necessário.
- [Atualizações de SHA geram ruído] → Dependabot `github-actions` semanal e agrupado.

## Migration Plan

1. Scripts novos e correções locais até todos os gates passarem na máquina.
2. Workflows e inventários num PR desta branch; os checks rodam, ainda não obrigatórios.
3. PRs de teste demonstram os critérios de conclusão.
4. Tech Lead executa o procedimento de ativação (D11).

**Rollback:** procedimento de D11. Nenhum dado ou ambiente é afetado.

## Open Questions

- Cadência e agrupamento exatos do Dependabot (ajustáveis sem mudar specs ou tasks).
