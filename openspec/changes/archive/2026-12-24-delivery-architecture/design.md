# Design

## Context

A motivação e o escopo estão no [proposal.md](proposal.md). Os requisitos (estado-alvo) estão nas nove specs desta change (`specs/*/spec.md`). Este documento explica **como** atendê-los, por quê e em qual change futura cada parte é implementada. A ADR-003 ([`docs/adr/ADR-003-infrastructure-and-delivery.md`](../../../docs/adr/ADR-003-infrastructure-and-delivery.md), status **Proposed**) registra as decisões duráveis.

Estado atual do repositório (verificado em 2026-12-24):

- **DEV:** o `docker-compose.yml` sobe só o PostgreSQL 17 (`postgres:17-alpine`, porta 5433 do host), com um único usuário (`POSTGRES_USER`). A API (NestJS 12, ESM) e a web (Angular 21.2) rodam no host, cada uma com o seu `package.json` e lockfile (ADR-001).
- **API:**
  - scripts reais: `build`, `format` (só escreve), `lint` (oxlint), `test`, `test:e2e` e `test:spike`. Não há `format:check`;
  - não há validação de configuração, health de prontidão nem logs estruturados (o `GET /health` é uma sonda do scaffold);
  - o `prisma7.config.ts` lê `DATABASE_URL`, e ainda não existem migrations nem os papéis `schoolflow_owner`/`schoolflow_app` (é a `database-foundation`).
- **Web:**
  - scripts reais: `start`, `build`, `watch` e `test`. Não há lint nem `format:check`;
  - o builder de `build` é `@angular/build:application`, com configuração padrão `production`;
  - o de `test` é `@angular/build:unit-test`;
  - o `tsconfig.json` tem `strict: true` e `strictTemplates: true`.
- **CI:** só o workflow `secret-scan`, com gitleaks no histórico completo (`fetch-depth: 0`) em push na `main` e em PR. Ele usa `actions/checkout@v4` e `zricethezav/gitleaks:latest`, duas referências mutáveis que a spec `ci-quality-gates` proíbe. A correção é da `ci-foundation`.
- **ADR-002 (Accepted):** D7 (dois papéis; runtime `NOBYPASSRLS`; `FORCE ROW LEVEL SECURITY`); D9 (gates de isolamento); questão 10 (migrations com RLS, gate da `database-foundation`).
- **Branches:** a change `tenancy-rls-spike` foi arquivada, mas a branch `chore/tenancy-rls-spike` **não** está integrada à `main`, e a ADR-002 aceita só existe nessa branch. A evidência (histórico e diff) está em "Governança".

Restrições: orçamento baixo; um mantenedor principal; repositório público (nada sensível em imagem, log ou workflow); sem Kubernetes nem microsserviços (ADR-001).

## Goals / Non-Goals

**Goals:**

- Uma topologia barata, operável por uma pessoa, que satisfaz as specs sem depender de um provedor específico.
- Artefato de PROD idêntico, byte a byte, ao validado em HML.
- Execução de migrations em que a API **não tem como** receber as credenciais de `schoolflow_owner`.
- Implementação em changes independentes, cada uma com escopo, dependências e critério de conclusão próprios, sem dependência circular.

**Non-Goals:**

- Alta disponibilidade, zero downtime garantido, autoscaling e balanceamento entre instâncias.
- Infraestrutura como código completa (Terraform, Ansible). O provisionamento usa runbook e script de bootstrap revisáveis.
- Observabilidade completa (métricas, tracing, agregação centralizada de logs).
- Escolher provedor, domínio ou serviços pagos.
- Implementar qualquer parte nesta change.

## Status das decisões

| Marcação | Significado |
|---|---|
| **Confirmada** | Vem de uma ADR aceita ou de um fato verificado do repositório. |
| **Proposta** | Recomendação desta change. Vira decisão quando a ADR-003 for aceita pelo Tech Lead. |
| **Pendente** | Depende de informação que ainda não existe (preço real, uso, requisito legal, decisão do Tech Lead). |
| **Validar depois** | Valor ou comportamento proposto que precisa de medição ou teste numa change futura. |

| # | Decisão | Status |
|---|---|---|
| D1 | Monólito modular, Docker Compose, sem Kubernetes nem microsserviços | Confirmada (ADR-001) |
| D2 | Papéis `schoolflow_owner` (migrations) e `schoolflow_app` (runtime, `NOBYPASSRLS`); RLS `ENABLE` + `FORCE` | Confirmada (ADR-002 D7, D8) |
| D3 | GitHub, GitHub Actions e GHCR | Proposta |
| D4 | Três ambientes; HML e PROD podem dividir um VPS, com isolamento **lógico** | Proposta |
| D5 | Uma instância PostgreSQL por ambiente | Proposta |
| D6 | **Um único Caddy compartilhado** (projeto `schoolflow-edge`), único dono de 80/443, roteamento por nome de host, aliases de upstream únicos por ambiente, deploy próprio | Proposta |
| D7 | Web em Nginx sem privilégios; API na mesma origem, em `/api`; configuração pública em runtime | Proposta |
| D8 | Três imagens por release; conteúdo imutável pelo digest; tag `sha-<40>` protegida operacionalmente contra sobrescrita (sem garantia nativa do GHCR comprovada); manifesto; deploy só por digest | Proposta; risco residual **aceito pelo Tech Lead** (Q19, 2026-12-24); imutabilidade nativa não comprovada e não presumida |
| D9 | Deploy por SSH: uma conta Unix por alvo (`deploy-hml`, `deploy-prod`, `deploy-edge`), chave restrita + `sudo` com argumento fixo + conferência do `SUDO_UID` + wrapper root validado; execução desacoplada da sessão SSH | Proposta |
| D10 | GitHub Environments como fonte de verdade dos segredos remotos | Proposta |
| D11 | Migrations em container efêmero da imagem `migrate`, com preflight (histórico, drift do Prisma com shadow efêmero, catálogo direto) | Proposta |
| D12 | Expand/contract com evidência de compatibilidade registrada; nenhuma migration reversa automática | Proposta |
| D13 | Backups lógicos diários e pré-migration, no mesmo snapshot das contagens, cifrados, em armazenamento externo imutável | Proposta |
| D14 | Identidade de backup dedicada `schoolflow_backup`: `BYPASSRLS`, só leitura, sem escrita nem posse. O superusuário foi rejeitado para o backup, porque tem privilégios de escrita | Proposta; mecanismo de criação **Pendente** (Q6, com a `database-foundation`) |
| D15 | Opção A (VPS + Compose) como recomendação provisória | Proposta; provedor **Pendente** (Q1) |
| D16 | Implementação em cinco changes independentes; esta change é arquivada após a aprovação | Confirmada (task 1.2: aprovação do Tech Lead e ADR-003 Accepted, 2026-12-24) |
| D17 | RPO 24 h e RTO 4 h para PROD | Proposta, **validar depois** |
| D18 | Limites de memória e CPU iniciais; VPS de 2 vCPU/4 GB | **Validar depois** |
| D19 | Controlador serializado por ambiente; GitHub Deployments como registro oficial (sem garantia de unicidade); chave `(ambiente, sha)` com deduplicação determinística; ordem pelo histórico de primeiro pai; trava e diário no host | Proposta; API **validar depois** (Q15); **não depende** de `queue: max`, decidido pelo Tech Lead (Q20, 2026-12-24) |
| D20 | Política de aprovação de PROD para mantenedor único (autoaprovação identificável, sem bypass de admin) | Proposta; confirmar antes da `prod-activation` (Q14) |
| D21 | Identidades de banco separadas por processo: runtime, migração, backup, restore temporário, shadow temporário e verificação sem privilégios extras | Proposta |
| D22 | Contas de deploy (uma por alvo) separadas entre si e das contas administrativas pessoais, fora do grupo `docker`; acesso ao banco só por sessão SSH pessoal, sem porta publicada, registrado | Proposta |
| D23 | Atualizações automáticas do SO, exceto o Docker Engine; reinício automático só em janela de manutenção e sem operação em andamento | Proposta; janela **Pendente** (Q17) |
| D24 | Uma política de vulnerabilidades e um arquivo de exceções para o `npm audit` e para a varredura de imagens (alto/crítico falha; exceção expira em até 90 dias) | Proposta |
| D25 | Attestation de proveniência verificada antes de todo deploy | Proposta |
| D26 | Retenção objetiva: releases de PROD para sempre; HML 90 dias e pelo menos os 20 mais recentes; releases ligados a backups ou a evidências de compatibilidade | Proposta |
| D27 | Chave privada dos backups em duas cópias independentes, fora do host e dos segredos de deploy, sem depender de uma única pessoa, dispositivo ou local; teste por cópia antes de PROD, após rotação e anual; verificação trimestral de acesso | Proposta; segundo custódio **Pendente e bloqueante** até designação nominal pelo Tech Lead (Q21) |
| D28 | Restore de PROD lado a lado (instância nova, verificação, troca, volume anterior preservado) | Proposta |

## Governança e divisão em changes (D16)

**Papel desta change:**

- consolidar a arquitetura de entrega;
- definir o estado-alvo nas nove specs;
- registrar as decisões na ADR-003 (Proposed);
- fixar as dependências e os critérios de conclusão das changes de implementação.

Ela termina com tarefas só documentais. Ela é **arquivada depois da aprovação arquitetural e da validação documental**, e não fica aberta durante a implementação.

**Specs como estado-alvo:**

- No arquivamento, as nove specs entram em `openspec/specs/` antes de estarem implementadas. Elas descrevem o que a plataforma de entrega **deve** garantir.
- A matriz de cobertura abaixo diz qual change implementa cada requisito. Cada change futura declara, no seu `proposal.md`, os requisitos que implementa.
- Se uma change precisar alterar um requisito, ela traz um delta `MODIFIED`. Um requisito não é alterado em silêncio.

**Pré-requisito de integração da branch do spike (atendido em 2026-12-24).** O PR #1 integrou a branch `chore/tenancy-rls-spike` (`800dd7e`) à `main` pelo merge commit `8b10166`:

- os três commits do spike (`10b1d51`, `2371876`, `800dd7e`) estão no histórico da `main`, e `git merge-base --is-ancestor 800dd7e main` retorna verdadeiro;
- `docs/adr/ADR-002-multi-tenancy-strategy.md`, com status Accepted, existe na `main`.

Consequências:

- esta change, que depende da ADR-002, pode chegar à `main`;
- a `ci-foundation` já tem esse pré-requisito atendido e ainda depende do arquivamento desta change.

Esta change não integra nem altera branches.

### Grafo de dependências

```
     [chore/tenancy-rls-spike integrada a main]   (ADR-002 passa a existir na main)
                          |
                          v
            delivery-architecture (arquivada apos aprovacao)
                          |
                          v
                    ci-foundation  <-- Q12 (nao bloqueante)
                          |
          +---------------+-------------------------+
          | (ordem recomendada)                     |
          v                                         |
   api-foundation  ------>  database-foundation     |
   (ADR-002 passo 2)        (ADR-002 passo 3,       |
          |                  gate Q10; gate de      |
          |                  banco no CI)           |
          +-------------+-----------+               |
                        v                           |
                 container-images  <----------------+   <-- Q4, Q19
                        |
                        v
                  hml-delivery  <-- Q1, Q3, Q5, Q10, Q11, Q15, Q17, Q18
                        |
                        v
           observability-and-recovery  <-- Q6, Q7, Q9, Q10, Q21 (com database-foundation)
                        |
                        v
                 prod-activation  <-- Q2, Q8, Q14, Q16, Q17, Q21 e decisao de ativacao

 Trilha de produto (ADR-002), depois da database-foundation:
   database-foundation -> identity-and-schools -> tenant-context -> first-business-module
```

- As setas de `ci-foundation` para `api-foundation` e `database-foundation` indicam **ordem recomendada**, não dependência rígida: a ADR-002 não as exige. A única dependência real é que o gate de banco da `database-foundation` precisa do pipeline da `ci-foundation`. Se a `database-foundation` vier antes, esse gate passa para a `ci-foundation`.
- **Itens que dependem das duas trilhas**, sem ciclo, porque nenhuma change espera pela outra para ser concluída:
  - **verificação de isolamento em HML:** exige usuários e vínculos (`identity-and-schools`), contexto de escola (`tenant-context`), dados de negócio por escola acessíveis pela API (`first-business-module`) e a stack de HML (`hml-delivery`). Ela é entregue pela change que terminar por último entre `first-business-module` e `hml-delivery`, e essa mesma change estende o seed sintético com as duas escolas de verificação, os usuários e os registros de negócio. Antes disso, o requisito não se aplica ("once tenant-scoped data is reachable through the API");
  - **smoke autenticado:** entregue pela change que terminar por último entre `identity-and-schools` e `hml-delivery`.

### Changes de implementação

#### 1. `ci-foundation`

- **Objetivo:** fazer todo PR passar por gates de qualidade e de segurança antes da `main`.
- **Escopo:**
  - gates da API: `format:check` (a criar), `lint`, tipos, `test`, `build`;
  - gates da web: `format:check` e lint (a criar), compilador Angular via `build` de produção com `strictTemplates`, `test` não interativo;
  - `npm ci`;
  - validação OpenSpec estrita;
  - gitleaks no histórico completo;
  - política de vulnerabilidades e arquivo de exceções compartilhados (D24), na parte do `npm audit`;
  - CodeQL com política de findings;
  - proteção da `main` sem bypass;
  - PRs de forks seguros e permissões mínimas;
  - verificação de fixação por ferramenta e inventário de ferramentas;
  - inventário de gates;
  - Dependabot (npm e Actions).
- **Dependências:** branch do spike integrada à `main`; arquivamento desta change; ferramentas escolhidas no próprio design (Q12, não bloqueante).
- **Critérios de conclusão:** os requisitos atribuídos demonstrados em PRs de teste (erro de template, segredo removido em commit posterior, exceção vencida e exceção com mais de 90 dias, action por tag, PR de fork sem segredos, push direto recusado); o inventário de gates coincide com os checks obrigatórios.
- **Specs atendidas:** ver matriz (`ci-quality-gates`, exceto os gates de banco e de isolamento).

#### 2. `container-images`

- **Objetivo:** produzir, uma vez por commit da `main`, um release identificado por digest, atestado, protegido contra sobrescrita de tag e rastreável.
- **Escopo:**
  - imagens web, api e migrate;
  - configuração pública em runtime da web;
  - build em PR sem push;
  - workflow de release com tag `sha-<40>` e recusa de tag existente;
  - escrita nos pacotes só pelo workflow de release;
  - verificação de consistência do registro (tags x manifestos);
  - verificação, sem dependência, de imutabilidade nativa no GHCR (Q19 decidida: risco residual aceito) e documentação do risco residual;
  - manifesto imutável, com hash registrado (local de guarda decidido aqui; por exemplo, *asset* de um GitHub Release imutável);
  - `Caddyfile` do edge publicado como artefato com attestation, e allow-list dos digests aprovados da imagem do Caddy;
  - ao publicar, apenas acorda o `release-controller` (não cria deployments);
  - **catálogo esperado** de cada release, gerado aplicando as migrations num PostgreSQL 17 efêmero com o bootstrap de papéis e publicado junto com o manifesto;
  - attestation de proveniência;
  - varredura de imagens sob a política compartilhada (D24);
  - Dependabot de bases;
  - limpeza do registro segundo a retenção objetiva (D26);
  - documentação de rastreabilidade.
- **Dependências:** `ci-foundation`; `api-foundation` (configuração validada, health); `database-foundation` (configuração de migração com a URL do dono separada, bootstrap de papéis, extrator de catálogo); Q4, Q19.
- **Critérios de conclusão:**
  - um merge publica três imagens, o manifesto e o catálogo esperado;
  - um segundo run não altera digests, e um push sobre tag existente falha (salvo mesmo digest);
  - uma tag movida fora do workflow é reportada pela verificação de consistência e não altera nenhum deploy;
  - `gh attestation verify` passa para os três digests;
  - a imagem da API não tem o CLI de migração;
  - o mesmo digest web serve configurações públicas diferentes em dois containers.
- **Specs atendidas:** ver matriz.

#### 3. `hml-delivery`

- **Objetivo:** cada release chega a HML na ordem do histórico da `main`, no máximo uma vez por tentativa, migrado, verificado e registrado.
- **Escopo:**
  - runbook e bootstrap do host;
  - firewall IPv4/IPv6 com negação por padrão;
  - contas `deploy-hml`, `deploy-prod` e `deploy-edge`, e contas administrativas pessoais, registros persistentes do host e política de atualização e reinício (D22, D23);
  - edge compartilhado (D6) com a rota de HML e deploy próprio;
  - stack de HML com redes `hml_edge`/`hml_db`;
  - limites e endurecimento de containers;
  - deploy por SSH: uma conta Unix por alvo, chaves em local do root, regra `sudo` com argumento fixo por conta, conferência do `SUDO_UID`, contas fora do grupo `docker`, wrapper root com validação estrita, sem shell e auditado; execução desacoplada;
  - `release-controller` (D19): processo serializado, chave `(ambiente, sha)`, deduplicação, ordem pelo histórico de primeiro pai, ancestralidade, aperto de mão com o host, trava, diário, estados, reconciliação e estado desconhecido; validação de Q15 (o `queue: max` é opcional, Q20 decidida);
  - verificação de attestation antes do deploy;
  - `migrate` com preflight (histórico, drift com shadow efêmero, catálogo direto);
  - verificação de catálogo pós-migration;
  - checagem N-1 em container temporário isolado e checagem sob demanda;
  - prontidão e smoke externo;
  - revert condicionado e rollback de HML;
  - seed sintético;
  - rotação de segredo;
  - monitoramento de HML;
  - medição de recursos;
  - recusa de PROD inativo.
- **Dependências:** `container-images`; `api-foundation`; `database-foundation` (questão 10 respondida e comportamentos do Prisma confirmados); Q1, Q3, Q5, Q10, Q11, Q15, Q17, Q18; host contratado pelo Tech Lead.
- **Critérios de conclusão:**
  - dois merges seguidos chegam a HML em ordem, com resultados individuais;
  - duas execuções simultâneas não implantam o mesmo release, e duas entradas duplicadas para a mesma chave convergem para uma só execução;
  - um release cujo build termina antes do build do antecessor espera o antecessor;
  - um release não descendente do último executado para a fila;
  - uma falha entre a criação do deployment e o início no host é retomada sem execução dupla;
  - um runner perdido depois do fim no host é reconciliado sem reimplantar;
  - com o host inacessível, nenhum release posterior começa;
  - o wrapper recusa entradas maliciosas (JSON inválido, campo desconhecido, operação fora da allow-list do alvo, imagem fora da allow-list, digest malformado) antes de qualquer operação privilegiada, ignora o comando enviado pelo cliente SSH e não lê variáveis da sessão, e nenhuma conta de deploy acessa o Docker nem eleva outro comando;
  - todos os testes obrigatórios do item 12 da seção "Contas de deploy e wrapper" (execução real, autenticação SSH, permissões, `sudo`/`env_reset`/`SUDO_UID`, injeção no JSON e isolamento do edge) passam;
  - uma execução morta durante a migration fica `interrompida` e para a fila;
  - uma migration destrutiva é barrada pela checagem N-1;
  - uma alteração manual de política é barrada pelo preflight de catálogo;
  - a varredura externa (IPv4/IPv6) mostra só 22, 80 e 443;
  - o reboot restaura a stack;
  - os valores de D18 medidos são registrados na ADR-003.
- **Specs atendidas:** ver matriz.

#### 4. `observability-and-recovery`

Esta change existe porque os requisitos de backup, restore, chaves, objetivos de recuperação e alertas de PROD não cabem na `hml-delivery` sem inflá-la, e são pré-requisitos de PROD.

- **Objetivo:** antes de existir PROD, ter backups completos sob RLS, restore testado e alertas operacionais, validados com dados sintéticos.
- **Escopo:**
  - `schoolflow_backup` (Q6, pelo bootstrap da `database-foundation`);
  - backup no mesmo snapshot das contagens;
  - cifra com gestão de chave (D27): duas cópias com custódios distintos (Q21), testes por cópia, verificação trimestral de acesso e alerta de atraso, registro por cópia, procedimento de cópia indisponível;
  - armazenamento externo imutável;
  - retenção ligada aos releases;
  - restore lado a lado (D28) com credenciais temporárias;
  - restore drill com verificação comportamental de isolamento;
  - ensaio de reconstrução do host;
  - heartbeat;
  - alertas de disco, de certificado, de backup e de drill;
  - monitoramento externo de PROD preparado.
- **Dependências:** `hml-delivery`; `database-foundation`; Q6, Q7, Q9, Q10, Q21.
- **Critérios de conclusão:**
  - um backup restaura numa instância descartável com contagens iguais às do manifesto, catálogo igual ao esperado e isolamento comportamental verificado com `schoolflow_app`;
  - uma identidade sujeita a RLS faz o backup falhar sem publicar arquivo;
  - `schoolflow_backup` não consegue escrever;
  - a credencial do host não apaga backups;
  - cada cópia da chave decifra, sozinha, um backup, e o registro mostra qual cópia foi usada;
  - o procedimento de cópia indisponível é ensaiado (recriação a partir da sobrevivente);
  - o RPO e o RTO medidos são registrados na ADR-003.
- **Specs atendidas:** ver matriz.

#### 5. `prod-activation`

- **Objetivo:** ativar PROD por decisão explícita, promovendo só releases verificados em HML.
- **Escopo:**
  - decisão de ativação (Q8), região e LGPD (Q2), host compartilhado ou dedicado (Q16), política de aprovação (Q14);
  - Environment `production`;
  - stack de PROD e rota de PROD no edge (a partir daqui, mudanças no edge passam pela aprovação de PROD);
  - promoção por digest com verificação de attestation;
  - backup pré-migration;
  - smoke externo somente leitura;
  - rollback de PROD com aprovação e evidência;
  - monitoramento, alertas e backups de PROD habilitados;
  - política de reinício revista para PROD (Q17);
  - teste independente de cada cópia da chave de backup antes da ativação, por restore de backup sintético do mecanismo (exige Q21 resolvida, com custódio designado nominalmente);
  - promoção para frente só de descendentes do release em PROD;
  - procedimento de migração para host dedicado.
- **Dependências:** `observability-and-recovery`; `hml-delivery`; Q2, Q8, Q14, Q16, Q17, Q21.
- **Critérios de conclusão:**
  - um release verificado chega a PROD com os mesmos digests após aprovação;
  - um não verificado é recusado, e um release mais antigo que o de PROD é recusado como promoção;
  - a ativação é recusada sem teste registrado de cada cópia da chave;
  - um backup com falha impede o `migrate`;
  - o primeiro backup e o primeiro drill de PROD são registrados;
  - a ADR-003 é atualizada com os custos reais.
- **Specs atendidas:** ver matriz.

### Obrigações herdadas por changes já previstas

As changes da ADR-002 mantêm o escopo, a ordem e os gates definidos nela. Esta change só acrescenta os requisitos de entrega que, pela regra de ativação incremental, nascem junto com a capacidade de cada uma:

| Change | Entrega |
|---|---|
| `api-foundation` | Validação de configuração na inicialização; health de vida e de prontidão; logs estruturados, request ID e redação com teste |
| `database-foundation` | Gate de banco no CI; convenção e **testes de atomicidade** das migrations; **validação dos comportamentos do Prisma 7.10.1** usados pelo preflight (lista em "Migrations"); **bootstrap de papéis** reutilizável (instâncias reais, shadow, restore) que inclua `schoolflow_backup`; **extrator de catálogo** usado pelo catálogo esperado e pelas verificações; manutenção do DEV com os papéis locais |
| `identity-and-schools` | Smoke autenticado, se a `hml-delivery` já existir |
| `tenant-context` | Detector de catálogo e vigia do cliente sem escopo como gates de CI; `schoolId` nos logs |
| `first-business-module` | Suíte de isolamento de duas escolas como gate de CI; verificação de isolamento em HML e extensão do seed, se a `hml-delivery` já existir (senão, a `hml-delivery` os inclui) |

### Matriz de cobertura (requisito -> change)

Legenda: CI = `ci-foundation`, IMG = `container-images`, HML = `hml-delivery`, OR = `observability-and-recovery`, PROD = `prod-activation`, API = `api-foundation`, DB = `database-foundation`, ID = `identity-and-schools`, TC = `tenant-context`, FBM = `first-business-module`.

A matriz tem uma linha por requisito, sem agregação. As 117 linhas correspondem aos 117 requisitos das nove specs.

| Spec | Requisito | Change |
|---|---|---|
| deployment-environments | Three named environments | HML |
| | DEV runs locally without paid infrastructure | Já atendido hoje; mantido por DB |
| | Dedicated database instance per remote environment | HML (HML), PROD (PROD) |
| | Distinct credentials per environment | HML, PROD |
| | Separate stacks and private networks per environment | HML, PROD |
| | Entry point reaches only web and API services | HML, PROD |
| | Single shared entry point for both environments | HML (edge e rota de HML), PROD (rota de PROD) |
| | Shared host isolation is logical and documented | ADR-003 (esta change); verificado em HML |
| | Resource limits on a shared host | HML, PROD |
| | PROD can move to dedicated infrastructure | PROD |
| | Configuration is external to the artifact | IMG |
| | Environment-independent web bundle | IMG |
| | Public runtime configuration for the web application | IMG |
| | Configuration is validated at startup | API |
| | HML holds only synthetic data | HML (seed estendido por FBM ou HML, a que terminar por último) |
| | PROD activation is deliberate | HML (recusa), PROD (ativação) |
| ci-quality-gates | Pull requests run the active quality gates | CI |
| | Main branch protection | CI |
| | Reproducible installs | CI |
| | API quality gates | CI |
| | Web application quality gates | CI |
| | Database-backed tests run against PostgreSQL 17 | DB |
| | Tenant isolation gates once the capability exists | TC, FBM |
| | Gates are activated incrementally and removed only by approved change | CI |
| | Specification validation gate | CI |
| | Secret scanning over the full history | CI |
| | Shared vulnerability policy | CI (política e `npm audit`), IMG (imagens) |
| | Static security analysis | CI |
| | Pull requests from forks run safely | CI |
| | Least-privilege pipeline permissions | CI |
| | Immutable references for pipeline dependencies | CI |
| release-artifacts | Release images are built only from main after the gates pass | IMG |
| | A release is a fixed set of images described by a manifest | IMG |
| | Release tags are protected against overwrite | IMG |
| | Deployments reference images by digest | HML, PROD |
| | Images carry verifiable provenance | IMG |
| | Provenance is verified before deployment | HML, PROD |
| | Images contain no secrets | IMG |
| | Runtime images contain only what the runtime needs | IMG |
| | Images are scanned under the shared vulnerability policy | IMG |
| | Release retention is objective | IMG |
| release-promotion | Every release is registered once under a deterministic key | HML (controlador; o IMG só acorda o controlador) |
| | Release entries follow defined states and transitions | HML |
| | A release is processed by at most one execution at a time | HML (HML), PROD (PROD) |
| | Interrupted or unknown executions block the queue until reconciled | HML |
| | HML deploys pending releases in main branch order | HML |
| | Pending releases are reconciled | HML |
| | The HML queue halts when a human decision is needed | HML |
| | PROD only runs releases verified in HML | PROD |
| | Promotion reuses the exact artifact | PROD |
| | PROD deployments require explicit approval | PROD |
| | Approval records do not overstate separation of duties | PROD |
| | Deployments originate only from the protected main branch | HML, PROD |
| | Deployments to an environment are serialized | HML, PROD |
| | Every deployment is recorded | HML |
| migration-execution | Migrations run in a dedicated step | HML |
| | Migrations run with the schema owner role only | HML |
| | Migration history is verified before applying | HML (comportamentos confirmados por DB) |
| | Prisma drift check uses an ephemeral shadow database | HML (flags confirmadas por DB) |
| | Catalog state is verified directly before applying | HML (extrator de DB; catálogo esperado de IMG) |
| | Migrations are atomic unless marked otherwise | DB |
| | Migrations run before the new application version | HML |
| | Migrations apply in a fixed, recorded order | HML |
| | A failed migration blocks further attempts until resolved | HML |
| | Migrations stay compatible with the running version | HML (convenção de DB) |
| | PROD migrations require a fresh backup | PROD (usa o job de OR) |
| | Schema changes are never reverted automatically | HML |
| deployment-security | Secrets live only in the secret stores of their environment | HML, PROD |
| | Runtime holds only runtime database credentials | HML |
| | Backup identity reads everything and changes nothing | OR (papel criado pelo bootstrap de DB) |
| | Restore uses temporary privileged credentials in an isolated process | OR |
| | Verification runs without extra privileges | HML |
| | Secrets can be rotated without a rebuild | HML |
| | PostgreSQL is never exposed publicly | HML |
| | Only the public entry point is reachable from the internet | HML |
| | All public traffic uses HTTPS | HML |
| | Deployment identity is restricted per environment | HML (HML e edge), PROD (PROD) |
| | The deployment entry point is root-owned and validates all input | HML |
| | Administrative access is personal and audited | HML |
| | Administrative database access goes through an encrypted tunnel | HML |
| | Containers run with least privilege | IMG (imagem), HML (execução) |
| | HML is access-controlled and not indexed | HML |
| | Hosts and base images receive security updates | IMG (imagens), HML (host) |
| | Host reboots after updates are controlled | HML (revisão em PROD) |
| deployment-verification | Liveness check | API |
| | Readiness check | API |
| | Web application health | IMG |
| | Post-migration catalog verification | HML |
| | Previous-version compatibility check in HML | HML |
| | On-demand compatibility check on a disposable schema | HML |
| | Deployment waits for readiness | HML |
| | Smoke tests after every remote deployment | HML (parte autenticada: ID ou HML, a que terminar por último) |
| | Tenant isolation verification in HML | FBM ou HML (a que terminar por último) |
| | Deployment outcome is binary and notified | HML |
| release-recovery | Recovery paths are distinct and recorded | HML |
| | Application rollback to a previous release | HML (HML), PROD (PROD) |
| | Rollback requires schema compatibility evidence | HML |
| | Automatic revert only with compatibility evidence | HML |
| | Database rollback is an explicit operator decision | OR |
| | PROD restore is performed side by side | OR (procedimento), PROD (uso) |
| | PROD backups are automatic, external and encrypted | OR (mecanismo), PROD (habilitação) |
| | Backup encryption keys remain recoverable | OR (Q21) |
| | Backup key copies are tested and their access verified | OR (testes e verificação), PROD (teste por cópia como critério de ativação) |
| | Backups are complete under row-level security | OR |
| | Backup retention follows release retention | OR |
| | Restores are tested regularly | OR |
| | Recovery objectives are provisional until measured | OR |
| operational-monitoring | Structured API logs in remote environments | API |
| | Request correlation in logs | API (TC para `schoolId`) |
| | Logs exclude secrets and sensitive data | API |
| | Container log rotation is bounded and ephemeral | HML |
| | Health signals are layered | HML |
| | PROD external availability monitoring | OR (preparado), PROD (habilitado) |
| | HML availability monitoring | HML |
| | Operational alerts | OR |
| | Containers restart automatically | HML |
| | Persistent operational records | HML (OR para os manifestos de backup) |

## Decisões

### Arquitetura de infraestrutura e redes

```
                                   Internet (IPv4 e IPv6)
                                           |
                          firewall do provedor + firewall do host
                          (nega tudo; libera 80, 443, 22)
                                           |
+------------------------------------------|---------------------------------------+
| VPS Linux (um kernel, um Docker Engine, um disco)                                |
|                                          v  :80 / :443 (unico publicador)        |
|                           +-----------------------------+                        |
|                           | Caddy  (projeto schoolflow- |                        |
|                           | edge; sem socket do Docker; |                        |
|                           | admin so em localhost)      |                        |
|                           +------+---------------+------+                        |
|           hml.<dominio>          |               |        app.<dominio>          |
|         rede hml_edge            |               |        rede prod_edge         |
|  +-------------------------------+--+   +--------+--------------------------+    |
|  | projeto schoolflow-hml           |   | projeto schoolflow-prod           |    |
|  |  hml-web   hml-api   (compat)    |   |  prod-web   prod-api              |    |
|  |              |          |        |   |               |                   |    |
|  |  rede hml_db (internal)  |        |   |  rede prod_db (internal)          |    |
|  |   +----------v----------v--+     |   |   +-----------v-----------+       |    |
|  |   |  postgres 17 (vol hml) |     |   |   | postgres 17 (vol prod)|       |    |
|  |   +----^-----^-----^-------+     |   |   +----^-----^------^-----+       |    |
|  |  migrate verify backup           |   |  migrate verify backup restore    |    |
|  |  (efemeros)                      |   |  (efemeros)                       |    |
|  |  rede hml_shadow (internal):     |   |  rede prod_shadow (internal):     |    |
|  |   migrate <-> pg shadow efemero  |   |   migrate <-> pg shadow efemero   |    |
|  +----------------------------------+   +-----------------------------------+    |
+----------------------------------------------------------------------------------+
        backup cifrado (PROD) --> armazenamento de objetos externo, imutavel
```

**D6 (Proposta): um único Caddy compartilhado, com roteamento por nome de host.**

- **Portas públicas:** só um processo pode escutar 80/443 no host. Esse processo é o Caddy do projeto Compose `schoolflow-edge`, o **único** container que publica portas, em IPv4 e IPv6.
- **Roteamento:** por nome de host (SNI e `Host`):
  - `hml.<domínio>`: `/api/*` vai para `hml-api:3000` e o resto para `hml-web:8080`;
  - `app.<domínio>`: `/api/*` vai para `prod-api:3000` e o resto para `prod-web:8080`.

  Um host desconhecido recebe `404` sem upstream.
- **Nomes únicos:** os upstreams são **aliases de rede únicos por ambiente** (`hml-api`, `prod-api`...). O Caddy participa de duas redes, e um nome de serviço comum aos dois ambientes (por exemplo `api`) seria resolvido de forma ambígua pelo DNS do Docker. A spec "Single shared entry point" exige essa unicidade.
- **Redes:** `hml_edge` e `prod_edge` pertencem ao projeto `schoolflow-edge` e são declaradas `external` pelos projetos de ambiente. Assim, um `down` de ambiente não remove a rede do Caddy.
  - O Caddy **não** participa de `*_db` nem de `*_shadow`.
  - `*_db` e `*_shadow` são `internal`.
- **Dependência compartilhada declarada:** uma falha ou uma configuração errada do Caddy derruba os dois ambientes (spec "Shared host isolation is logical"). Para conter o risco:
  - o `Caddyfile` é versionado e publicado pelo workflow de release como artefato com attestation, validado pelo wrapper antes do *reload*;
  - o edge tem deploy próprio (conta `deploy-edge`, comando forçado `schoolflow-deploy edge`, sem credenciais de banco ou de aplicação), com `caddy validate` antes de um *reload* gracioso;
  - os deploys de HML e PROD **nunca** tocam no edge;
  - antes da ativação de PROD, o deploy do edge sai da `main` sem aprovação. Depois, passa pela aprovação de PROD, porque afeta PROD.
- **Outros detalhes:** a API administrativa do Caddy fica só em `localhost` dentro do próprio container. Os certificados ACME (HTTP-01 na porta 80) ficam num volume do edge e podem ser reemitidos, por isso não entram no backup. Em HML, o Caddy aplica o controle de acesso (Q11) e `X-Robots-Tag: noindex`.
- **Alternativas rejeitadas:**
  - um Caddy por ambiente em portas diferentes: portas fora do padrão, e só um consegue a 443;
  - um proxy SNI de camada 4 na frente de dois Caddy: mais peças, sem ganho no início;
  - Traefik com provedor Docker: exige o socket.
- **Separação futura:** se PROD for para host próprio (Q16), cada host terá o seu Caddy, e o edge compartilhado deixa de existir.

**Topologia de redes (spec `deployment-environments`):**

- `<env>_edge` liga o Caddy, a web e a api daquele ambiente. O Caddy participa de `hml_edge` e de `prod_edge`, e de nenhuma outra rede.
- `<env>_db` é `internal` e liga só o PostgreSQL, a api e os containers de curta duração daquele ambiente: `migrate`, verificação, backup, restore e o container temporário de compatibilidade (só em HML). O Caddy **não** participa de nenhuma `*_db`.
- `<env>_shadow` é `internal` e liga só o `migrate` e a instância shadow efêmera.
- `hml_compat` é `internal` e liga só o container de compatibilidade e o de verificação.
- Nenhuma rede contém containers de HML e de PROD ao mesmo tempo, com uma exceção: o Caddy, presente nas duas `*_edge`. É um risco aceito: um Caddy comprometido alcança web e api dos dois ambientes, mas nenhum banco.

**Caddy em vez de Traefik:**

| Critério | Caddy | Traefik |
|---|---|---|
| TLS automático (ACME) | Nativo, padrão | Nativo |
| Configuração | `Caddyfile` estático e versionado | Rótulos dinâmicos, que exigem o socket do Docker ou um proxy dele |
| Superfície | Sem socket | O socket do Docker equivale a root no host |

**D3 (Proposta): GitHub Actions + GHCR.** O código já está no GitHub. Para repositório público, Actions, GHCR, Environments com revisores obrigatórios, attestations e CodeQL não têm custo.

### Isolamento lógico no host compartilhado (D4)

Duas stacks no mesmo VPS oferecem **isolamento lógico, não físico**:

| Compartilhado | Risco de disponibilidade | Risco de segurança | Mitigação no início |
|---|---|---|---|
| Kernel | Um pânico ou o reboot de uma atualização de kernel derruba os dois ambientes (reboot só em janela, D23) | Um escape de container de HML alcança PROD | Containers não root, `no-new-privileges`, `cap_drop: ALL`, atualizações automáticas; HML só com dados sintéticos e atrás de controle de acesso |
| Docker Engine | Reiniciar ou atualizar o daemon derruba os dois (por isso ele é atualizado só em janela, D23) | Quem controla o daemon (grupo `docker`, socket) controla os dois | Nenhum container monta o socket; uma conta de deploy por alvo, sem acesso ao socket; acesso humano separado |
| Sistema operacional | Pacote quebrado ou configuração errada afeta os dois | Comprometimento do host é comprometimento dos dois | Hardening do host, firewall do provedor, só 22/80/443 |
| Disco | Logs, imagens ou volume de HML enchendo o disco param o PostgreSQL de PROD | — | Rotação de logs, limpeza de imagens antigas, alerta de disco (80 %) |
| CPU e memória físicas | Carga de HML compete com PROD | — | Limites de memória e CPU em **todos** os containers (cgroups). Eles limitam memória e CPU, mas **não** isolam I/O de disco, cache de página nem kernel |
| Rede do host e IP público | Ataque ou bloqueio de IP afeta os dois | — | Firewall do provedor |
| Ponto de entrada (Caddy, D6) | Uma falha ou uma configuração errada do Caddy derruba os dois | Um Caddy comprometido alcança web e api dos dois, mas nenhum banco | `Caddyfile` versionado, `caddy validate` antes do *reload*, deploy próprio do edge, sem socket, fora de `*_db` |

Consequências (e por isso a spec não promete disponibilidade de PROD independente de HML):

- com sobrecarga de HML, os limites de cgroup reduzem a disputa, mas a latência de PROD ainda pode piorar (I/O, CPU roubada pelo hipervisor do VPS);
- uma falha do host, do kernel ou do Docker Engine derruba os dois ambientes;
- a separação de PROD num host dedicado é reavaliada na `prod-activation` (Q16) e é um caminho previsto: a spec "PROD can move to dedicated infrastructure" exige que isso seja feito sem rebuild e sem tocar em HML. Basta provisionar o host, copiar o Compose de PROD, entregar os segredos de PROD, restaurar o banco a partir do backup e apontar o DNS.

### Ambientes e configuração

**D4 (Proposta):**

| Aspecto | DEV | HML | PROD |
|---|---|---|---|
| Onde | Máquina do desenvolvedor | VPS remoto | VPS remoto (o mesmo no início ou dedicado, Q16) |
| API e web | No host (`start:dev`, `ng serve`) | Imagens de release por digest | As **mesmas** imagens validadas em HML |
| PostgreSQL | Container do `docker-compose.yml` atual | Instância própria, volume próprio | Instância própria, volume próprio |
| Papéis | Os da `database-foundation`, com senhas locais de exemplo | Nomes da ADR-002, senhas de HML | Nomes da ADR-002, senhas de PROD |
| Dados | Fictícios | Só sintéticos (seed documentado) | Reais |
| Deploy | Manual, local | Automático, pela fila (D19) | Manual, com aprovação (D20) |
| Migrations | Locais | Passo `migrate` + N-1 | Backup, depois o passo `migrate` |
| Acesso | localhost | Controle de acesso no Caddy + `noindex` | Público, via HTTPS |
| Backups | Não | Não exigidos; usados para validar o mecanismo em `observability-and-recovery` | Diários + pré-migration |
| Monitoramento | — | Verificado a cada deploy + checagem externa diária, notificação não urgente | Checagem externa a cada 5 min, alertas |
| Log | Texto legível | JSON | JSON |

**D5 (Proposta): uma instância PostgreSQL por ambiente.** Papéis são globais ao cluster PostgreSQL. Com um cluster único, HML e PROD precisariam de nomes de papel diferentes dos fixados na ADR-002, e um `GRANT` errado poderia cruzar os ambientes. O custo extra é a memória de um segundo processo PostgreSQL. A estimativa não está medida (D18).

**Gestão de configuração:**

- 12-factor: toda configuração entra por variáveis de ambiente. A `api-foundation` valida o esquema na inicialização sem ecoar valores.
- **D10 (Proposta):** os GitHub Environments são a fonte de verdade dos segredos remotos. Os *secrets* ficam no Environment de cada ambiente, e as *variables* guardam os valores públicos. O deploy entrega os segredos ao host a cada execução, e `/srv/schoolflow/<env>/runtime.env` (modo `0600`) é uma cópia derivada, **sem** a senha do dono nem a de backup. Rotacionar é atualizar o segredo e reimplantar o mesmo release. A alternativa, segredos gerenciados à mão no host, torna a rotação manual e sem rastro, e não reduz a confiança no GitHub, que já detém a chave de deploy.
- DEV continua com os `.env` locais e os `.env.example` só com placeholders. Esta change não altera esses arquivos.

### Configuração da aplicação Angular em runtime (D7)

O *build once* exige que **a mesma imagem web**, com o mesmo digest, rode em HML e em PROD. Para isso a configuração é separada em três classes:

| Classe | Onde vive | Exemplos | Regra |
|---|---|---|---|
| Incorporada ao bundle no build | Arquivos JS gerados pelo `ng build` (configuração `production`) | Modo de produção, caminho base da API (`/api`), commit do release | Só valores **idênticos em todos os ambientes**. Nenhuma URL, host ou chave de ambiente. |
| Configuração pública em runtime | Documento entregue pelo container web, gerado a partir de variáveis do ambiente | Nome do ambiente, URL pública para links, *feature flags*, futuras chaves públicas de telemetria | Allow-list explícita de chaves; **tudo nele é público** (qualquer visitante lê); servido sem cache. |
| Segredos privados | Só no `runtime.env` da API e nos GitHub Environments | Senha do banco, chaves de assinatura de JWT, credenciais de provedores | **Nunca** chegam ao navegador nem à imagem web. |

Mecanismo arquitetural (Proposta):

- **API na mesma origem:** o Caddy roteia `/api/*` para a api e o resto para a web. O bundle chama sempre o caminho relativo `/api`, sem CORS e sem host de ambiente. Se o prefixo é removido no Caddy ou é um prefixo global da API, decide a `api-foundation`.
- **Configuração pública em runtime:**
  - quando o container web inicia, ele publica um documento de configuração pública a partir de uma allow-list de variáveis de ambiente;
  - a aplicação carrega esse documento **antes** do bootstrap (inicializador da aplicação) e mostra um erro visível se ele faltar ou for inválido;
  - o nome do arquivo, o formato, a forma de geração (template no entrypoint, rota do Nginx) e o tratamento de erro são decididos na `container-images`.
- **Verificação:**
  - o bundle é inspecionado contra os hosts de HML e PROD;
  - o documento público é comparado com o conjunto de segredos do ambiente, sem nenhuma coincidência;
  - o mesmo digest web é servido com configurações diferentes em dois ambientes.
- **Web em Nginx sem privilégios:** `nginx-unprivileged`, porta 8080, fallback de SPA, `index.html` e configuração pública sem cache, assets com hash e `immutable`, e cabeçalhos de segurança (CSP, `X-Content-Type-Options`, `Referrer-Policy`, `frame-ancestors`).

### Estratégia de containers e artefatos (D8, D24, D25, D26)

| Imagem | Conteúdo | Usuário |
|---|---|---|
| `schoolflow-web` | Bundle de produção sobre `nginx-unprivileged` e gerador da configuração pública | não root |
| `schoolflow-api` | `dist/`, dependências de produção, cliente Prisma gerado; sem o CLI do Prisma nem `prisma/migrations` | `node` |
| `schoolflow-migrate` | CLI do Prisma 7.10.1 fixado, `prisma/`, configuração de migração, preflight, extrator de catálogo e bootstrap de papéis (da `database-foundation`) | não root |

- Multi-stage a partir do mesmo commit, com bases por digest (Dependabot). A API roda em Node 24 LTS.
- **Identificação:** `ghcr.io/<owner>/schoolflow-<web|api|migrate>`, com uma única tag `sha-<40>` e sem tags móveis. O deploy usa `@sha256:<digest>`.
- **Manifesto de release:** commit, três digests, id do run, data e digest do **catálogo esperado**. O hash do manifesto fica no deployment, e uma cópia alterada é recusada no host (JSON normalizado do catálogo PostgreSQL depois de aplicar as migrations do release num PostgreSQL 17 efêmero com o bootstrap de papéis). O manifesto é imutável e anexado a cada registro de deploy. Ele liga commit -> manifesto -> digests -> deploy.
- **Imutabilidade: três coisas diferentes (spec "Release tags are protected against overwrite"):**

  | Nível | O que é | Situação |
  |---|---|---|
  | Conteúdo por digest | O digest `sha256` identifica o conteúdo; uma imagem buscada por digest não pode ter outro conteúdo | **Garantia técnica**, independente do registro |
  | Proteção operacional da tag | Medidas que impedem a sobrescrita da tag `sha-<40>` pelo pipeline e por quem não deveria escrever | **Controle nosso**, não garantia do registro |
  | Imutabilidade nativa da tag | O registro recusa mover uma tag existente, para qualquer ator | **Não comprovada** para o GHCR (Q19, pendente). Não é suposta |

  Os *GitHub Immutable Releases* protegem releases do repositório (a tag git e os *assets* de um GitHub Release). Eles **não** tornam imutáveis as tags de imagens do GHCR. Podem servir para guardar o manifesto como *asset* imutável, opção avaliada na `container-images`.

  **Estratégia mínima:**
  1. deploy **exclusivamente por digest** retirado do manifesto;
  2. tag com o SHA completo, sem tags móveis;
  3. o job de publicação **recusa** publicar se a tag já existir (exceto se apontar para o mesmo digest, caso de um re-run idempotente);
  4. escrita nos pacotes só pelo workflow de release (pacote vinculado ao repositório, `packages: write` só nesse job, nenhum token pessoal de escrita no pipeline);
  5. attestation verificada antes de qualquer deploy (abaixo);
  6. digests registrados no manifesto, e o hash do manifesto registrado no deployment;
  7. retenção que preserva os artefatos de rollback (abaixo);
  8. uma verificação de consistência do registro (tags x manifestos) no workflow de release e na limpeza, que reporta divergências.

  **Limitação e risco residual:** sem imutabilidade nativa, um administrador do repositório ou da organização, ou um token com escrita de pacotes, **pode** mover ou apagar uma tag. Esse risco é aceito e mitigado assim:
  - mover a tag não altera nenhum deploy, porque o deploy usa digest e attestation;
  - a verificação de consistência reporta a divergência;
  - a remoção de uma imagem necessária é tratada pela retenção e pelo alerta da limpeza.

  Se a Q19 comprovar o suporte nativo, ele é ativado como camada adicional, sem retirar as outras.
- **Proveniência verificável (D25):**
  - cada digest recebe uma attestation de build assinada, gerada pelo GitHub no workflow de release;
  - o job de deploy (HML e PROD) executa `gh attestation verify` para os três digests, exigindo este repositório e o workflow de release na `main`, e **recusa** o deploy se a verificação falhar;
  - isso fecha o caso de um digest publicado fora do workflow, por exemplo por um token pessoal;
  - SBOM e assinatura própria (cosign) ficam como melhorias futuras.
- **Política de vulnerabilidades compartilhada (D24):**
  - um único arquivo de política e de exceções vale para o `npm audit` (CI) e para a varredura de imagens (publicação);
  - qualquer vulnerabilidade alta ou crítica falha o gate, tenha correção ou não;
  - uma exceção registra id, escopo (por exemplo `npm:api`, `image:web`), motivo e expiração em até 90 dias. O gate verifica a validade sozinho;
  - antes, as regras eram diferentes ("alto" no `npm audit` e "crítico com correção" nas imagens); agora há uma regra só.
- **Retenção objetiva (D26):**
  - releases que foram a PROD ficam **para sempre**;
  - releases de HML ficam por 90 dias, e no mínimo os 20 mais recentes;
  - ficam também, sempre, o release em execução em cada ambiente, o último bem-sucedido (alvo do rollback), os releases citados em evidências de compatibilidade e os releases cujo schema corresponde a um backup retido (o backup registra o release; spec `release-recovery`);
  - a limpeza é automatizada na `container-images` e lista o que removeu.
- **Execução (spec "Containers run with least privilege"):**
  - não root, `no-new-privileges`, `cap_drop: ALL`, sem `privileged`, sem namespaces do host, sem socket e `pids_limit`;
  - api e web com `read_only: true` e `tmpfs` para `/tmp` (e para cache e PID do Nginx);
  - PostgreSQL e Caddy sem sistema de arquivos somente leitura (precisam de volume), mas com as demais restrições aplicáveis;
  - limites de memória e CPU em todos (D18).

### CI (spec `ci-quality-gates`)

| Gate | API (scripts reais hoje) | Web (scripts reais hoje) | A criar na `ci-foundation` |
|---|---|---|---|
| Instalação | `npm ci` (lockfile próprio) | `npm ci` (lockfile próprio) | — |
| Formato | `format` só escreve | Prettier instalado, sem script | `format:check` nas duas apps |
| Lint | `lint` (oxlint, type-aware) | Inexistente | Lint da web (por exemplo angular-eslint) |
| Tipos | Compilação do `build` (código) e dos testes | **Compilador Angular** no `build` de produção (AOT, `strictTemplates: true` já configurado) | Verificação de tipos dos testes da API sem build completo, se o `build` não os cobrir (avaliar na `ci-foundation`) |
| Testes | `test` (Vitest) | `test` (`@angular/build:unit-test`) em modo não interativo (flag de execução única, confirmada na `ci-foundation`) | — |
| Build | `build` | `build` (configuração padrão `production`) | — |

- **Por que não basta `tsc --noEmit` na web:** o `tsc` não verifica templates. Bindings para propriedades inexistentes, inputs errados e tipos de eventos só são verificados pelo compilador Angular (AOT com `strictTemplates`). O gate de tipos da web é, portanto, o compilador Angular, executado pelo build de produção. Um `tsc` extra pode existir, mas não substitui esse gate.
- **Gitleaks:** histórico completo (`fetch-depth: 0`) em todo PR e após cada merge. Um segredo removido num commit posterior ainda falha. A allow-list aceita só findings específicos, com motivo.
- **Política de vulnerabilidades (D24):** um único arquivo versionado de política e de exceções, compartilhado com a varredura de imagens da `container-images`. Qualquer vulnerabilidade alta ou crítica falha. Uma exceção registra id, escopo, motivo e expiração em até 90 dias, e o gate falha em exceção vencida, sem data, sem motivo ou com expiração além de 90 dias, sem depender de revisão humana. Como o `npm audit` não tem allowlist nativa, a ferramenta ou o script é escolhido na `ci-foundation` (Q12).
- **CodeQL:**
  - análise de JavaScript/TypeScript nas duas apps;
  - findings de severidade de segurança alta ou crítica bloqueiam o merge, pela regra de proteção de *code scanning* ou, se ela não estiver disponível, pelo check obrigatório;
  - descartar um finding exige um motivo registrado no próprio alerta.
- **Proteção da `main`:**
  - regras de branch ou ruleset: PR obrigatório, checks obrigatórios, branch atualizada, sem push direto, sem force push, sem deleção, **sem bypass para administradores**;
  - com mantenedor único, o número de aprovações de PR fica em 0, porque o GitHub não permite aprovar o próprio PR. A revisão é o checklist do PR. Isso é declarado, não escondido.
- **PRs de forks:**
  - só o evento `pull_request` (nunca `pull_request_target` executando código do PR), com token somente leitura e sem segredos;
  - aprovação obrigatória do mantenedor para runs de contribuidores externos de primeira vez (configuração do repositório);
  - o PostgreSQL de teste usa senha gerada no job.
- **Permissões:** `permissions: contents: read` no topo de cada workflow. Os jobs pedem só o que usam: `packages: write` só no build de release, `security-events: write` só no CodeQL.
- **Referências imutáveis:**
  - actions por SHA completo e imagens por digest;
  - a prova **não é um grep**: uma ferramenta que interpreta os workflows (por exemplo um auditor de workflows com regra de *unpinned uses*) falha em qualquer `uses:` sem SHA completo;
  - imagens e ferramentas usadas dentro de `run:` (como `docker run` do gitleaks) não aparecem em `uses:` e por isso ficam num **inventário versionado**, conferido no PR;
  - se o plano do GitHub oferecer a política que exige SHA completo para actions, ela é ativada como camada adicional.
  - A ferramenta é escolhida na `ci-foundation` (Q12).
- **Ativação incremental:** o inventário de gates fica em `docs/architecture/` e coincide com os checks obrigatórios. O gate de banco entra na `database-foundation`, e os de isolamento na `tenant-context` e no `first-business-module`. Gates obrigatórios rodam sempre, sem filtro de caminho, porque um check obrigatório que não roda fica pendente para sempre.

### Promoção, fila de HML e registro (D19)

**O que cada peça garante, e o que não garante:**

| Peça | Garante | **Não** garante |
|---|---|---|
| GitHub Deployments | Registro oficial, durável e fora do host, de cada deployment: estado, manifesto, autor, aprovação, evidências | Unicidade: a API não impede dois deployments para o mesmo par (ambiente, commit), nem oferece transação ou *compare-and-set* entre leitura e criação |
| `concurrency` do Actions | Uma execução por grupo de cada vez | Fila: um pendente cancela o anterior. Ordem por ancestralidade: não conhece commits |
| `queue: max` do Actions (opcional; a arquitetura não depende dele, Q20) | Pendentes não são cancelados; FIFO pela **hora de entrada** na fila | Ordem por ancestralidade (o build de B pode terminar antes do de A, e um *re-run* antigo entra no fim da fila); idempotência; exclusão no host |
| Trava `flock` no host | Duas execuções nunca operam o mesmo ambiente ao mesmo tempo | Registro fora do host |
| Diário de execução no host | O que de fato aconteceu no host, por chave de release | Sobrevivência à perda do host |

A ordem e a unicidade vêm da **combinação**: um único processo serializado decide, uma chave determinística identifica o release, a ordem é derivada do histórico da `main` (não da ordem de chegada dos runs) e o host recusa repetir o que o diário já registra. Nenhuma peça isolada, nem o `queue: max`, resolve ordenação ou idempotência sozinha.

**Controlador de releases (um processo serializado por ambiente):**

- Um único workflow, `release-controller`, com um job por ambiente, é o **único** processo que registra releases e os promove. Ele roda sob `concurrency: release-controller-<env>` sem cancelar execuções em andamento, com `queue: max` como camada extra se a Q20 confirmar o recurso.
- Publicação de release, reconciliação agendada (proposta: a cada hora) e disparo manual **só acordam** o controlador. Nenhum deles cria deployments ou chama o host diretamente.
- Cada execução do controlador é idempotente: ela relê o estado (registro + diário do host) e decide do zero. Por isso um run cancelado ou repetido não causa efeito duplicado.

**Chave determinística e deduplicação:**

- `release_key = <ambiente>:<sha de 40 caracteres>`, gravada no payload do deployment, junto com o hash do manifesto.
- **Registro:** o controlador lista os deployments do ambiente com aquela chave. Se existe algum, reutiliza; se não, cria um.
- **Duplicatas:** se duas execuções concorrentes (por falha de configuração ou do GitHub) criarem dois deployments para a mesma chave, a regra é determinística: o de **menor id** é o canônico, e os demais recebem o status `inactive` com a descrição "duplicata de #<id>" e nunca são executados. Qualquer execução que encontre duplicatas aplica a mesma regra e converge para o mesmo resultado.
- **No host:** o wrapper recebe a `release_key` e o id da tentativa. Ele recusa uma chave que o diário mostre como iniciada ou concluída, a menos que a tentativa seja um *redeploy* ou rollback registrado pelo operador. Assim, mesmo duplicatas não detectadas no registro não executam duas vezes.

**Ordem e ancestralidade:**

- **A fila é derivada do histórico, não dos eventos:** o controlador percorre o histórico de primeiro pai da `main`, do último release executado no ambiente até o `HEAD`, e considera os commits com release publicado (manifesto e attestation).
- **Build ainda em andamento** para um commit anterior: o controlador **espera** e não pula o commit, mesmo que o release de um commit posterior já esteja publicado (o build de B terminou antes do de A).
- **Build que falhou** (gates na `main` falharam): o commit não tem release, fica registrado como "sem release" e não entra na fila.
- **Descendência obrigatória:** o próximo release precisa descender do último release executado (`git merge-base --is-ancestor`). Uma entrada pendente mais antiga que o último executado, ou não descendente (história reescrita, o que a proteção da `main` impede, ou registro manipulado), **não** é implantada: a fila para e exige resolução registrada.
- **Rollback e *redeploy*** são tentativas explícitas do operador, fora dessa regra, governadas pela spec `release-recovery` (evidência de compatibilidade).

**Estados e transições (spec "Release entries follow defined states and transitions"):**

```
              +---------+  host registrou o inicio  +-------------+
  registrado->| pending |-------------------------->| in_progress |
              +---------+                            +------+------+
                                                            |
             +--------------------+-------------------------+-------------------+
             v                    v                         v                   v
       +-----------+   +-------------------+       +----------------+   +-------------+
       | succeeded |   | failed_reverted   |       | failed_halted  |   | interrupted |
       +-----------+   | (revert ok; fila  |       | (fila parada)  |   | (fila       |
                       |  segue)           |       +-------+--------+   |  parada)    |
                       +-------------------+               |            +------+------+
                                                           v                   v
                                              resolucao registrada pelo operador
                                              (nota + decisao; fila retomada)
```

- **Aperto de mão com o host:** o controlador chama o wrapper. O wrapper valida a entrada, obtém a trava e grava no diário (com `fsync`) o registro de início com a `release_key` e o id da tentativa, **antes** de qualquer alteração. Só então responde "iniciado", e só depois dessa resposta o controlador marca `in_progress`.
- `in_progress -> terminal` só pela execução dona da trava, ou pela reconciliação.
- **Terminais não voltam.** Reimplantar exige um pedido explícito do operador, que cria uma **nova** tentativa ligada ao release.
- `failed_halted` e `interrupted` param a fila. Só uma resolução registrada (quem, quando, o quê, por quê) a retoma.

**Recuperação de falhas por ponto de parada:**

| Onde parou | O que o registro mostra | O que o diário mostra | O que o controlador faz |
|---|---|---|---|
| Depois de criar o deployment, antes de chamar o host | `pending` | Nada para a chave | Inicia normalmente: nada aconteceu no host |
| Host gravou o início, controlador caiu antes de marcar `in_progress` | `pending` | Início, talvez fim | Trata como a linha abaixo: o diário manda |
| Execução no host terminou, runner perdido | `in_progress` (ou `pending`) | Início e fim | Grava o resultado real do diário, **sem reimplantar** |
| Execução no host morreu no meio | `in_progress` (ou `pending`) | Início sem fim, trava livre | Marca `interrupted`, para a fila, notifica |
| Execução ainda em andamento | `in_progress` | Início sem fim, trava **ocupada** | Não faz nada e espera |
| Host inacessível ou diário ilegível | Qualquer estado não terminal | Desconhecido | **Estado desconhecido:** nenhum release posterior começa; notificação após o limite (proposta: 2 h) |
| Registro e diário em desacordo (por exemplo, registro `succeeded` e diário sem fim) | — | — | Estado desconhecido: fila parada até resolução registrada |

**Execução desacoplada no host:**

- O wrapper roda o deploy como uma unidade transitória do systemd, desacoplada da sessão SSH. Uma queda do runner ou da conexão não mata o deploy.
- A unidade adquire `flock` exclusivo em `/run/lock/schoolflow-<env>.lock` antes de tocar em qualquer coisa e o mantém até o fim. O `flock` é liberado automaticamente se o processo morrer.
- Uma segunda execução que não obtém a trava sai sem alterar o host nem o registro.
- O **diário de execução** (`/var/lib/schoolflow/<env>/journal/`, JSON por linha, copiado para o journald persistente) guarda início, cada passo (preflight, migrate, verificação, N-1, troca, smoke) e fim, por `release_key` e tentativa.

**Sem coalescência:** todo release recebe resultado e elegibilidade próprios. Um run cancelado pelo GitHub não perde o release: a entrada continua `pending`.

**PROD:**

- O mesmo controlador, com um job para PROD acionado só por pedido explícito, depois da aprovação do Environment `production`.
- **Elegibilidade:** entrada `succeeded` em HML para o commit, com os mesmos digests e com evidência de compatibilidade quando houver migrations.
- **Promoção para frente:** precisa descender do release em execução em PROD. Um release mais antigo só chega a PROD pelo caminho de rollback.
- Sem passo de build; verificação das attestations; mesma trava, mesmo diário e mesmo aperto de mão no host de PROD.

### Aprovação de PROD com um mantenedor (D20)

Comportamento dos GitHub Environments, segundo a documentação vigente e a reconfirmar na `prod-activation`:

- *required reviewers*: até seis pessoas ou times, e basta **uma** aprovação;
- o job espera a aprovação e falha se ela não vier no prazo máximo da plataforma;
- a opção *prevent self-review* impede quem disparou o run de aprová-lo;
- administradores podem receber permissão de *bypass* das regras do Environment;
- para repositório público, o recurso está disponível sem custo. Se o repositório ficar privado, a disponibilidade depende do plano.

Situação real: **há um mantenedor principal e nenhum segundo revisor independente**. Logo:

- **Autoaprovação:** com *prevent self-review* ativado e um único revisor, nenhum deploy de PROD, nem mesmo um rollback, poderia ser aprovado (**impasse**). Por isso a opção fica **desativada** enquanto houver um único revisor. O mantenedor aprova os próprios pedidos.
- **O que a aprovação é:** uma pausa deliberada, com registro auditável de quem pediu, quem aprovou e quando. Ela evita deploys acidentais e força a conferência do release e do backup.
- **O que ela não é:** segregação de funções entre pessoas. A spec "Approval records do not overstate separation of duties" proíbe descrevê-la assim, e o registro mostra o mesmo usuário como solicitante e aprovador.
- **Indisponibilidade do mantenedor:** PROD fica na versão atual, sem deploy nem rollback, até ele voltar. É um risco aceito, coerente com a regra de nunca implantar em PROD sem aprovação. Não existe caminho automático alternativo.
- **Política a confirmar antes da `prod-activation` (Q14):**
  - lista de revisores (hoje, só o mantenedor);
  - *prevent self-review* desativado até existir um segundo revisor independente, e então ativado;
  - *bypass* de administradores desativado;
  - política de branch: só `main`;
  - prazo de espera e uso ou não de *wait timer*;
  - registro da política na ADR-003.

  Nenhum segundo revisor é presumido.

### Mecanismo de deploy, identidades e acesso administrativo (D9, D21, D22)

**Contas de deploy e wrapper (specs "Deployment identity is restricted per environment" e "The deployment entry point is root-owned and validates all input").** O comando forçado do SSH é **uma** camada, não a garantia de segurança. A fronteira entre alvos é do sistema operacional: **uma conta Unix por alvo**.

1. **Contas por alvo:** `deploy-hml`, `deploy-prod` e `deploy-edge`.
   - Sem senha (conta bloqueada para senha), fora do grupo `docker`, sem home gravável relevante.
   - **Shell de login `/bin/sh`:** o `sshd` executa o comando forçado por `<shell de login> -c "<comando>"`, então a conta precisa de um shell real. Com `nologin`, o deploy não rodaria. O shell só recebe a string fixa do `ForceCommand`, nunca texto do cliente, e nunca há sessão interativa.
   - Cada uma tem as próprias chaves, as próprias regras e nenhuma permissão sobre as outras.
   - Uma conta comprometida só alcança o próprio alvo.
2. **Chaves em local do root e `sshd` restrito:**
   - `AuthorizedKeysFile /etc/ssh/authorized_keys/%u`: arquivos `root:root` com modo `0644`, diretório `root:root` com modo `0755`, sem escrita para as contas de deploy; `StrictModes yes`; `PermitUserEnvironment no`;
   - cada linha de chave tem `restrict,command="sudo -n /usr/local/sbin/schoolflow-deploy <alvo>"`, como segunda camada;
   - **configuração global do `sshd`:** `AuthenticationMethods publickey`, `PubkeyAuthentication yes`, `PasswordAuthentication no`, `KbdInteractiveAuthentication no`, `HostbasedAuthentication no`, `GSSAPIAuthentication no`, `PermitRootLogin no`, `PermitEmptyPasswords no`;
   - **um bloco `Match` por conta** (a fonte principal da restrição):

     ```
     Match User deploy-hml
         ForceCommand sudo -n /usr/local/sbin/schoolflow-deploy hml
         DisableForwarding yes
         PermitTTY no
         PermitUserRC no
         AllowAgentForwarding no
     ```

     O mesmo vale para `deploy-prod` (`prod`) e `deploy-edge` (`edge`);
   - **como as camadas interagem:**
     1. o `sshd` aceita só chave pública que esteja no arquivo da conta, mantido pelo root;
     2. o `ForceCommand` do `Match` **prevalece** sobre o `command=` da linha de chave e sobre o comando enviado pelo cliente. Por isso uma chave adicionada por engano sem `command=` continua sem shell, sem PTY e sem *forwarding*, e só executa o alvo daquela conta;
     3. o shell `/bin/sh` executa a string fixa, que chama o `sudo`;
     4. o `sudo` só aceita o wrapper com o argumento do próprio alvo;
     5. o wrapper confere o `SUDO_UID` (item 4).

     Cada camada falha de forma independente, e nenhuma delas sozinha é a garantia;
   - as chaves privadas ficam só no GitHub Environment do alvo.
3. **`sudo` mínimo e explícito:** uma única regra por conta, com caminho absoluto e o argumento fixo do próprio alvo, sem curinga, sem `SETENV`, com `env_reset` e `secure_path`:

   ```
   deploy-hml  ALL=(root) NOPASSWD: /usr/local/sbin/schoolflow-deploy hml
   deploy-prod ALL=(root) NOPASSWD: /usr/local/sbin/schoolflow-deploy prod
   deploy-edge ALL=(root) NOPASSWD: /usr/local/sbin/schoolflow-deploy edge
   ```

   Qualquer outra elevação, inclusive `deploy-hml` pedindo `prod`, é negada e registrada pelo `sudo`.
4. **Conferência do chamador (`SUDO_UID`):**
   - **Origem:** o `SUDO_UID` é definido pelo próprio `sudo` a partir do UID real de quem o chamou, depois do `env_reset`. Ele não vem do ambiente do chamador. `env_reset` fica habilitado, e `SETENV` é proibido nas regras;
   - **Recusa, antes de qualquer ação privilegiada e com a recusa registrada, quando:**
     - o `SUDO_UID` está ausente ou vazio, ou não é um inteiro decimal sem sinal;
     - o wrapper não foi invocado pelo `sudo` (UID efetivo diferente de 0, UID real diferente de 0, processo pai que não é o `sudo` esperado ou `SUDO_COMMAND` diferente do caminho do wrapper com o argumento do alvo);
     - o alvo não existe no mapa `alvo -> UID`, que pertence ao root;
     - o UID do mapa difere do `SUDO_UID`;
   - **Leitura do mapa:** o UID esperado é resolvido a partir do mapa, não do nome informado. Um administrador que execute o wrapper como root sem o `sudo` também é recusado: a operação manual passa por uma ferramenta administrativa própria, não pelo wrapper de automação;
   - isso é uma **segunda checagem** da regra `sudo`. O `SUDO_UID` identifica a conta Unix, **não** a chave SSH.
5. **Sem acesso direto ao Docker:** nenhuma conta de deploy lê o socket. Só o wrapper, como root, fala com o Docker Engine, e só com as operações que ele próprio monta para o alvo.
6. **Wrapper e segredos pertencentes ao root:**
   - o wrapper, a configuração dele (mapa `alvo -> UID`, allow-lists de operações, imagens, digests do Caddy e segredos, caminhos dos projetos Compose) e os diretórios que os contêm são `root:root`, sem escrita para as contas de deploy. O `/srv/schoolflow/` também não é gravável por elas;
   - `runtime.env` e `backup.env` são `root:root` com modo `0600`, num diretório `0700` do root. Só o root os lê; os serviços recebem os valores pelo Docker Engine (`env_file` lido pelo daemon, ou *mount* só no container que precisa, como o de backup);
   - nenhuma conta de deploy lê esses arquivos, nem os do próprio alvo, porque é o wrapper, como root, que os grava a partir da entrada.
7. **`deploy-edge` sem acesso a dados:**
   - o alvo `edge` só opera o projeto `schoolflow-edge`;
   - a allow-list de segredos dele não tem nenhuma credencial de banco nem de aplicação (só o necessário para o Caddy, como o hash da autenticação básica de HML);
   - o projeto do edge não declara redes `*_db`, `*_shadow` nem `hml_compat`;
   - o deploy do edge também passa pela validação de manifesto (item 8).
8. **Ambiente controlado e validação estrita antes de qualquer operação privilegiada,** isto é, antes da trava, do `pull` e de qualquer container:
   - **O `sudo` limpa o ambiente** (`env_reset`, sem `SETENV`, `secure_path`). O wrapper **não lê nenhuma variável de ambiente** vinda da sessão SSH: nem `SSH_ORIGINAL_COMMAND`, nem `SSH_CONNECTION`, nem `SSH_USER_AUTH`. Um comando enviado pelo cliente SSH é ignorado pelo comando forçado e nunca chega ao wrapper. `ExposeAuthInfo` fica desligado;
   - o **alvo** vem só do argumento fixado na chave e na regra `sudo`, nunca da entrada, e o chamador é conferido pelo `SUDO_UID` (item 4);
   - todo o resto chega como **um único documento JSON na entrada padrão**:
     - limite de tamanho (proposta: 256 KiB), UTF-8, um só objeto, sem chaves duplicadas e sem campos desconhecidos;
     - leitura com prazo máximo; entrada vazia, truncada ou com mais de um documento é recusada;
     - campos: `operation`, `release_key`, `attempt_id`, `manifest`, `manifest_sha256` e `secrets`;
   - **`operation`** é validada contra uma allow-list **por alvo**: `deploy`, `status`, `reconcile` e `rollback` para `hml` e `prod`; só `deploy` e `status` para `edge`. Qualquer outro valor é recusado;
   - **`manifest`** é validado contra um esquema estrito:
     - `commit` com 40 hexadecimais;
     - digests `sha256:` com 64 hexadecimais;
     - repositórios de imagem de uma allow-list fixa (`ghcr.io/<owner>/schoolflow-{web,api,migrate}`);
     - ambiente igual ao alvo;
     - `release_key` igual a `<alvo>:<commit>`;
     - SHA-256 do manifesto canônico igual a `manifest_sha256`, que o controlador também grava no registro;
   - **manifesto do `edge`** (esquema próprio, recusado se faltar qualquer campo):
     - `commit` com 40 hexadecimais, de um commit da `main`;
     - `caddy_image` por digest `sha256:`, presente na allow-list de digests aprovados do root. A allow-list é atualizada por PR revisado, por exemplo vindo do Dependabot;
     - `caddyfile_sha256` igual ao SHA-256 do `Caddyfile` recebido;
     - o `Caddyfile` é um artefato gerado pelo workflow de release a partir daquele commit, com attestation própria. O runner verifica essa attestation (repositório, workflow de release, `main`) antes do SSH, como faz com as imagens, e o `release_key` é `edge:<commit>`;
     - depois da validação, o wrapper executa `caddy validate` sobre o arquivo antes do *reload* gracioso. Uma falha mantém a configuração em execução;
   - **`attempt_id`** tem formato fixo. Em `rollback` e em *redeploy*, ele precisa ser a tentativa registrada pelo operador;
   - **`secrets`** aceita só nomes de uma allow-list por alvo, e os valores são gravados em arquivo `0600` sem passar por shell nem por linha de comando;
   - qualquer falha de validação encerra o wrapper **antes** de qualquer efeito, com a recusa registrada (item 10).
9. **Sem interpolação insegura:** o wrapper é um programa pequeno, num runtime que executa processos com vetor de argumentos (por exemplo Python com `subprocess` e lista de argumentos, ou um binário estático). Ele nunca usa `sh -c`, `eval` nem montagem de comando por concatenação, e os valores de entrada nunca chegam a um shell. A linguagem é escolhida na `hml-delivery`.
10. **Auditoria:**
    - **Autorização:** vem **só** da conta Unix (regra `sudo` + `SUDO_UID`) e do alvo fixo. Nunca do *fingerprint* da chave.
    - **Registro de cada invocação:** o wrapper grava no journald persistente (`SYSLOG_IDENTIFIER=schoolflow-deploy`), **inclusive as recusas**: a conta chamadora, o UID, o alvo, a operação, o `manifest_sha256`, a `release_key`, o `attempt_id`, a hora e o resultado. O `sudo` registra cada elevação, e o `sshd` registra a autenticação da conta.
    - **Fingerprint (complementar):** a linha "Accepted publickey" do `sshd` mostra qual chave da conta foi usada, útil durante uma rotação com duas chaves. É evidência de auditoria cruzada pela conta e pela hora, sem efeito sobre a autorização, e a ausência dela não bloqueia o deploy. Uma divergência (por exemplo, uma chave fora da lista do runbook) gera alerta.
11. **Rotação de chaves:**
    - a chave nova é adicionada pelo root ao arquivo da conta, com a mesma linha `restrict,command=...`;
    - o Environment passa a usar a chave nova, um deploy é verificado, e a antiga é removida;
    - durante a janela, as duas chaves dão **exatamente** o mesmo acesso de um único alvo, sem ampliar privilégios;
    - cada passo fica registrado no runbook.
12. **Testes obrigatórios na `hml-delivery`** (nenhum deles foi executado; são critérios de conclusão daquela change):
    - **execução real:** os três alvos funcionam pelo caminho completo (SSH, `ForceCommand`, `/bin/sh`, `sudo`, wrapper);
    - **autenticação SSH:** senha, *keyboard-interactive*, *host-based* e GSSAPI são recusados; uma chave sem `command=` não abre shell, PTY nem *forwarding*, e só executa o próprio alvo; root não entra;
    - **permissões:** as contas de deploy não alteram o `authorized_keys`, o wrapper, a configuração nem o `/srv/schoolflow/`, não leem `runtime.env` nem `backup.env` e não acessam o socket do Docker;
    - **`sudo` e `env_reset`:** variáveis definidas pelo cliente não chegam ao wrapper; `deploy-hml` não eleva `prod` nem `edge`; argumentos extras são recusados; `SUDO_UID` ausente, vazio, não numérico, divergente ou com o wrapper chamado sem `sudo` é recusado;
    - **injeção no JSON:** campo desconhecido, chave duplicada, documento truncado, múltiplos documentos, tamanho excedido, metacaracteres, operação fora da allow-list, imagem fora da allow-list, digest ou commit malformado, `manifest_sha256` divergente — todos recusados antes de qualquer efeito e registrados;
    - **isolamento do edge:** o alvo `edge` recusa digest do Caddy fora da allow-list, `Caddyfile` sem attestation ou com hash divergente; não recebe credenciais de banco ou de aplicação; nenhum container que ele sobe entra em rede de banco; um `Caddyfile` inválido não derruba o edge em execução.
13. **Separação de identidades:** automação usa só as contas `deploy-*`, e pessoas usam só contas pessoais (tabela abaixo). Nenhuma chave pessoal fica numa conta de deploy, e nenhuma chave de automação dá shell.

**Limites e riscos residuais:**
- quem controla o wrapper ou obtém root controla o host;
- a separação por conta não isola o que o próprio wrapper faz como root para o alvo autorizado, por isso a validação estrita continua necessária;
- com duas chaves ativas, saber qual delas foi usada depende do log do `sshd`, o que não afeta a autorização;
- o comprometimento do GitHub Environment de um alvo dá acesso àquele alvo;
- certificados SSH com *principals* por alvo ficam como melhoria futura para a rotação.

O risco residual é aceito e registrado: quem controla o wrapper como root controla o host. A defesa é o wrapper ser pequeno, revisado e testado contra entradas maliciosas na `hml-delivery`.

**Fluxo do wrapper** `schoolflow-deploy <alvo>`, executado como unidade transitória com trava (ver D19):

1. valida operação, manifesto e segredos (acima; a attestation já foi verificada no runner), obtém a trava e grava o início no diário;
2. faz `docker pull` por digest;
3. reescreve o `runtime.env` (só a credencial de runtime);
4. em PROD, executa e verifica o backup pré-migration;
5. executa o `migrate`: preflight de histórico, drift do Prisma com shadow efêmero, catálogo direto e aplicação;
6. executa a verificação pós-migration num container separado, com `schoolflow_app`;
7. em HML, executa a checagem N-1;
8. sobe a nova versão com `docker compose up -d --wait`;
9. grava o resultado no diário.

O runner executa o smoke externo e grava o estado final no registro. O Compose de cada ambiente é versionado e copiado com o release.

**Identidades de banco (D21):**

| Identidade | Atributos | Usada por | Onde a credencial vive | Nunca disponível para |
|---|---|---|---|---|
| `schoolflow_app` | `LOGIN`, `NOSUPERUSER`, `NOBYPASSRLS`, só DML, sem posse (ADR-002 D7) | API; processos de verificação (pós-migration, N-1, isolamento) | `runtime.env` (`0600`) e GitHub Environment | — |
| `schoolflow_owner` | Dono das tabelas, `NOSUPERUSER`, sujeito ao `FORCE` (ADR-002 D7) | Só o passo `migrate` | Payload do deploy, só na memória e no ambiente do container `migrate` | API, verificação, backup, restore, edge |
| `schoolflow_backup` (D14) | `LOGIN`, `BYPASSRLS`, `NOSUPERUSER`, membro de `pg_read_all_data`, sem posse, sem escrita, sem `CREATE`, sem `CREATEROLE` | Só o job de backup | `/srv/schoolflow/prod/backup.env` (`0600`, root), montado só no container de backup; origem: GitHub Environment | API, `migrate`, verificação, edge, sessões administrativas |
| Restore temporário | Superusuário da **instância nova** criada para o restore ou drill, com senha aleatória gerada no processo | Só o processo de restore | Memória do processo; deixa de existir com a instância descartável ou é invalidado após a troca (D28) | Todos os demais |
| Shadow temporário | Superusuário da instância shadow efêmera, na rede `<env>_shadow` | Só o passo `migrate` (drift do Prisma) | Memória do processo `migrate`; a instância é destruída ao fim | Todos os demais |
| Superusuário de bootstrap da instância | Superusuário criado na inicialização do container | Bootstrap de papéis (`database-foundation`) e acesso administrativo excepcional pelo socket local | Não fica em `runtime.env` nem nos segredos de deploy. Depois do bootstrap, a senha é trocada e guardada fora do host; o acesso administrativo usa o socket local do container | API, `migrate`, backup |

- Criar `schoolflow_backup` com `BYPASSRLS` exige superusuário, por isso o papel nasce no bootstrap da `database-foundation` (Q6). O superusuário foi rejeitado como identidade de backup porque pode escrever, o que viola "Backup identity reads everything and changes nothing".
- As verificações usam `schoolflow_app`. As leituras de catálogo (`pg_class`, `pg_policy`, `pg_proc`, `pg_roles`, ACLs) estão disponíveis a qualquer papel com login. A exceção é o preflight de catálogo **antes** da migration, que roda dentro do passo `migrate`, com o dono, por fazer parte desse passo.

**Contas do host (D22):**

| Conta | Autenticação | Escopo | Autorização | Auditoria |
|---|---|---|---|---|
| `deploy-hml`, `deploy-prod`, `deploy-edge` (uma por alvo) | Só chave pública (`AuthenticationMethods publickey`); chaves próprias em `/etc/ssh/authorized_keys/%u` (root); `ForceCommand` por conta num bloco `Match`, mais `restrict,command=...` na linha; shell `/bin/sh` só para o comando forçado; sem sessão interativa, PTY nem *forwarding*; fora do grupo `docker`; até duas chaves só durante a rotação | Só o wrapper do próprio alvo, por uma regra `sudo` com argumento fixo, conferida pelo `SUDO_UID`; `deploy-edge` sem credenciais de banco ou de aplicação | As chaves privadas ficam só no GitHub Environment do alvo; o root mantém os arquivos de chaves; PROD (e o edge depois da ativação) exige aprovação | `sshd` e `sudo` no journald persistente; registro de cada invocação do wrapper com conta e UID, inclusive recusas; *fingerprint* só como evidência complementar; diário de execução; registro de releases |
| Administrador pessoal (uma conta por pessoa; hoje só o Tech Lead) | Chave pessoal, sem senha no SSH; `sudo` com senha local, não usada no SSH; chave de hardware como melhoria futura | Shell e `sudo`; *port forwarding* permitido só a estas contas | O Tech Lead inclui e remove contas e chaves; a lista de *fingerprints* fica no runbook | `sshd` e `sudo` no journald persistente (30 dias, tamanho limitado); nota obrigatória para cada sessão de banco |
| `root` | Login direto desativado | — | — | — |

**Acesso administrativo ao banco (spec "Administrative database access goes through an encrypted tunnel"):**

- **Canal:** a sessão SSH da conta pessoal é o túnel cifrado. Dentro do host, o administrador usa `sudo docker exec` com `psql` no container PostgreSQL do ambiente. **Nenhuma porta de banco é publicada**, nem em `127.0.0.1`. Clientes gráficos remotos ficam fora do escopo inicial.
- **Papel, em ordem de preferência:**
  1. `schoolflow_app` com `set_config('app.school_id', ..., true)` dentro de uma transação, para investigar uma escola (o RLS continua valendo);
  2. o superusuário pelo socket local, só como exceção (*break-glass*).

  `schoolflow_backup` **nunca** é usado para isso.
- **Registro:** antes da sessão, um comando de registro grava operador, ambiente, motivo e hora no journald persistente. O PostgreSQL registra conexões e desconexões (`log_connections`, `log_disconnections`). `pgaudit` fica como melhoria futura.

**Alternativas** para o mecanismo de deploy:

| Alternativa | Status |
|---|---|
| Runner auto-hospedado no VPS | **Rejeitada:** em repositório público, um PR de fork poderia executar código no servidor |
| Agente no host que busca releases (pull) | Adiada |
| Porta 22 só por VPN/tailnet | Melhoria futura (Q5) |

### Migrations, drift e compatibilidade (D11, D12)

**Execução:** `docker compose run --rm migrate` nas redes `<env>_db` e `<env>_shadow`. A URL do dono chega só a esse processo, vinda do payload. Ela não fica no `runtime.env` nem no serviço `api` e desaparece com o container (ADR-002 D7).

**Sequência:**

```
 [1] preflight de historico (_prisma_migrations, leitura direta)
       falha/inacabada? ausente do release? checksum diferente?  --> PARA, nada aplicado
 [2] drift do Prisma (shadow efemero)                           --> diferenca? PARA
 [3] catalogo direto vs catalogo esperado do release EM EXECUCAO --> diferenca? PARA
 [4] PROD: backup verificado (D13)                              --> falhou? PARA
 [5] aplica migrations pendentes, em ordem
       falha --> registrada; versao anterior segue; fila parada (failed_halted)
 [6] verificacao pos-migration (container separado, schoolflow_app):
       catalogo direto vs catalogo esperado do NOVO release      --> diferenca? PARA
 [7] HML: checagem N-1 (container temporario isolado)            --> falha? fila parada
 [8] nova API e nova web -> prontidao -> smoke externo -> [isolamento]
```

**Duas famílias de verificação, separadas:**

| | Verificações do Prisma | Verificações diretas do catálogo PostgreSQL |
|---|---|---|
| O que cobrem | Histórico de migrations (`_prisma_migrations`: nome, checksum, `started_at`, `finished_at`, `rolled_back_at`, `logs`, passos aplicados) e drift das estruturas que o Prisma representa (tabelas, colunas, tipos, índices, chaves, enums) | O que o Prisma **não** representa: `relrowsecurity` e `relforcerowsecurity` por tabela, políticas (nome, comando, papéis, `USING`, `WITH CHECK`), funções (`app.current_school_id()`: volatilidade, `SECURITY INVOKER`, corpo, ACL), papéis (atributos e participações), grants de tabela, sequência, schema e função, privilégios padrão, schemas e extensões (nome e versão) |
| Como | Preflight [1] lê a tabela diretamente; drift [2] com `prisma migrate diff` contra um shadow efêmero (flags confirmadas na `database-foundation`) | Extrator de catálogo da `database-foundation` produz um JSON normalizado, comparado com o **catálogo esperado** do release, gerado na `container-images` num PostgreSQL 17 efêmero com o bootstrap de papéis |
| Quando | Antes de aplicar | Antes de aplicar [3], contra o catálogo do release em execução (no primeiro deploy, contra o estado do bootstrap), e depois de aplicar [6], contra o do novo release |
| Limite | Não cobre RLS, políticas, funções, grants nem extensões (ADR-002, questão 10) | Depende da completude do extrator; as listas acima são o mínimo |

**Shadow database (spec "Prisma drift check uses an ephemeral shadow database"):**

- O passo `migrate` sobe uma instância PostgreSQL 17 efêmera, com a **mesma imagem por digest** da instância do ambiente, só na rede `<env>_shadow` (`internal`), com limites de recursos.
- O superusuário dela tem senha aleatória gerada no próprio processo. O bootstrap de papéis cria os mesmos papéis, porque as migrations referenciam `schoolflow_app` nos grants.
- O shadow é destruído ao fim, com sucesso ou falha.
- **Nunca** se cria shadow dentro da instância do ambiente, e o dono não recebe `CREATEDB`. Assim, nenhuma credencial do ambiente ganha privilégio por causa do drift.

**Atomicidade: não presumida.** A `database-foundation` precisa demonstrar, com testes automatizados no Prisma 7.10.1 e no PostgreSQL 17 fixados, antes de qualquer migration remota:

1. se o `migrate deploy` envolve cada migration numa transação no PostgreSQL, ou se o arquivo precisa fazê-lo, e o efeito de `BEGIN`/`COMMIT` explícitos no `migration.sql`;
2. o estado deixado por uma migration cujo segundo comando falha: efeitos do primeiro e linha em `_prisma_migrations`;
3. o comportamento de comandos não transacionais (por exemplo `CREATE INDEX CONCURRENTLY`), que ficam em migrations próprias, marcadas e revisadas;
4. a recusa do `migrate deploy` diante de migration com falha no histórico, de migration aplicada ausente dos arquivos e de checksum alterado;
5. o algoritmo do checksum, para que o preflight o recalcule de forma idêntica;
6. o uso de trava pelo `migrate deploy` em execuções concorrentes (*advisory lock*);
7. as flags do `prisma migrate diff` para o drift contra o shadow, e a saída que indica diferença.

Enquanto um item não estiver demonstrado, o preflight compensa com leitura direta e trata **toda falha como possivelmente parcial** (spec "Migrations are atomic unless marked otherwise").

**Falha bloqueante e resolução explícita (preservadas):**

- uma linha com `started_at` sem `finished_at` nem `rolled_back_at` é falha ou execução inacabada, e o preflight recusa;
- o operador inspeciona o schema (catálogo e dados) e registra a resolução: `prisma migrate resolve --rolled-back` (efeitos ausentes ou desfeitos, com a correção num novo release) ou `--applied` (concluída manualmente), mais uma nota no registro de releases;
- até lá, a fila de HML fica `failed_halted` e o `migrate` recusa.

**Expand/contract (D12):**

```
 release N   : expand   (estrutura nova compativel; codigo escreve nas duas)
 release N+1 : backfill e troca da leitura
 release N+2 : contract (remove a estrutura antiga), quando nenhuma versao em uso a le
```

- **Backfill sob `FORCE`:** como dono e sem `app.school_id`, o `UPDATE` não altera nada (verificado no spike). O padrão é definido pela `database-foundation`: escola a escola com `set_config` local, ou `NO FORCE` temporário na mesma transação seguido de `FORCE`, com a verificação [6] garantindo o estado final.

**Checagem N-1 em HML (spec "Previous-version compatibility check in HML"):**

- **Quando:** depois de [6] e antes da troca, se o release aplicou migrations.
- **Como:**
  - um projeto Compose temporário `schoolflow-hml-compat` sobe a imagem da API do **release anterior**, por digest e retida no GHCR, com o alias `hml-compat-api`;
  - a rede `hml_db` dá acesso ao banco, e uma rede `hml_compat` (`internal`) liga só esse container e o container de verificação;
  - o container **não** entra em `hml_edge`, então o Caddy não o enxerga e ele não recebe tráfego público;
  - credenciais: só `schoolflow_app`;
  - limites de memória e CPU próprios, removido ao fim.
- **Sem interferência na API ativa:**
  - o container de compatibilidade não aplica migrations (nenhuma API aplica);
  - o smoke de compatibilidade só lê, ou escreve em registros reservados à verificação de uma escola sintética;
  - limites de recursos impedem a disputa com a API ativa.

  Antes da troca, a API ativa de HML **é** a versão anterior, então a checagem também simula uma inicialização limpa dela no schema novo.
- **Evidência:** o registro do release guarda o release, o digest da API anterior, as migrations envolvidas, os testes executados, o resultado e a hora. A elegibilidade para PROD e o revert automático leem essa evidência.

**Checagem sob demanda para rollback a releases mais antigos (spec "On-demand compatibility check on a disposable schema"):**

- sobe um PostgreSQL efêmero com o bootstrap de papéis, aplica as migrations do release **atual** C e carrega dados sintéticos;
- sobe a API do release-alvo T contra ele, com `schoolflow_app`, e executa prontidão e smoke;
- descarta tudo e registra a evidência para o par (T, C).

Sem essa evidência, o rollback para além do antecessor imediato é **recusado**, mesmo com confirmação humana. Com ela, exige ainda a confirmação explícita do operador (spec "Rollback requires schema compatibility evidence").

**Três caminhos de recuperação (spec `release-recovery`):**

| Caminho | Quando | Quem decide | Muda o schema? |
|---|---|---|---|
| 1. Rollback da aplicação | Nova versão com defeito, schema compatível com o alvo | Automático só com evidência (abaixo); senão, o operador, com evidência e confirmação | Não |
| 2. Correção por nova migration | Erro de schema, dados íntegros | Operador, por novo release que passa pela fila | Sim, para frente |
| 3. Restore de backup | Perda ou corrupção de dados | Operador, com janela de perda declarada; restore lado a lado (D28) | Sim (volta ao ponto do backup) |

Não existe migration reversa automática.

**Rollback automático permitido** só depois da troca, **e** quando o release que falhou não aplicou migrations ou tem evidência de compatibilidade aprovada, **e** quando as imagens do último release bem-sucedido estão retidas.

**Parar e exigir intervenção humana** em qualquer destes casos:

- falha ou estado inacabado no histórico;
- migration ausente do release;
- checksum divergente;
- drift do Prisma;
- diferença de catálogo antes ou depois;
- falha ao aplicar;
- falha da checagem N-1;
- backup pré-migration com falha;
- execução interrompida;
- revert automático não permitido ou que falhou;
- rollback para além do antecessor sem evidência.

### Backup, restore e RLS (D13, D14, D27, D28)

- **Comportamento a respeitar:**
  - o `pg_dump` define `row_security = off` e **falha** quando uma política filtraria linhas para a identidade que o executa;
  - com `FORCE ROW LEVEL SECURITY` (ADR-002 D7), isso inclui `schoolflow_owner`, por isso **não se presume** que o dono faz backup;
  - `--enable-row-security` produziria um backup parcial, e é proibido.
- **Identidade:** `schoolflow_backup` (D14, D21). Ela lê tudo e não altera nada.
- **Snapshot consistente para as contagens (spec "Backups are complete under row-level security"):**
  1. o job abre uma sessão como `schoolflow_backup` e inicia `BEGIN ISOLATION LEVEL REPEATABLE READ, READ ONLY`;
  2. executa `SELECT pg_export_snapshot()`;
  3. na **mesma** transação, conta as linhas de cada tabela de negócio e registra as contagens no manifesto do backup;
  4. executa `pg_dump --snapshot=<id>` com a mesma identidade, mantendo a sessão exportadora aberta até o `pg_dump` terminar;
  5. dump e contagens veem o mesmo estado, e qualquer erro invalida o backup, que não é publicado.
- **Manifesto do backup:** data, release em execução (commit e digests, para restaurar junto com a aplicação compatível), tipo (diário ou pré-migration, com o release que o motivou), contagens por tabela, *fingerprint* da chave usada e SHA-256 do arquivo cifrado. Ele é guardado junto ao backup, fora do host.
- **Papéis e globais:** o `pg_dump` não inclui papéis. O restore recria os papéis pelo bootstrap da `database-foundation`, e um dump de globais sem senhas acompanha o backup como referência.
- **Cifra e chave (D27, specs "Backup encryption keys remain recoverable" e "Backup key copies are tested and their access verified"):**
  - par de chaves `age` (ou equivalente) gerado **fora do host** pelo Tech Lead; no host fica só a chave **pública**, que não é segredo;
  - **duas cópias independentes** da chave privada, fora do host e fora dos GitHub Environments de deploy, sem depender de uma única pessoa, dispositivo ou local:
    - **cópia A:** cofre de senhas do mantenedor, com acesso recuperável por mecanismo do próprio cofre (por exemplo, kit de emergência ou contato de emergência), não só pelo dispositivo do mantenedor;
    - **cópia B:** cópia cifrada offline (por exemplo, papel ou mídia lacrada com a chave cifrada por senha forte), guardada em **outro local físico** e sob a custódia de uma **segunda pessoa de confiança** designada pelo Tech Lead (Q21), com a senha entregue por canal separado;
  - o *fingerprint* de cada chave fica registrado no runbook;
  - **testes por cópia** (cada teste decifra **e restaura** um backup produzido pelo próprio mecanismo numa instância descartável, usando **só** aquela cópia, ou seja, uma recuperação real completa, não só a decifração):
    - antes da ativação de PROD, para cada cópia da chave atual, com um **backup sintético** produzido pelo próprio mecanismo (ainda não há dados reais; critério da `prod-activation`);
    - depois de cada rotação, para cada cópia da chave nova;
    - pelo menos uma vez por ano, para cada cópia;
  - **verificação de acesso** a cada cópia pelo menos a cada trimestre (abrir o cofre ou conferir a mídia e o *fingerprint*, sem expor a chave), com alerta se estiver atrasada;
  - **registro de cada teste e verificação:** cópia usada (A ou B), quem executou, *fingerprint*, data, backup usado e resultado, guardado junto aos manifestos de backup, fora do host;
  - **rotação:** anual ou por suspeita. A chave nova cifra os backups seguintes, e a antiga é mantida (nas duas cópias) enquanto houver backup retido cifrado com ela;
  - **uma cópia indisponível:** a perda é registrada, e uma nova cópia é recriada a partir da sobrevivente e testada em até 7 dias (prazo proposto). Se nenhuma cópia da chave **atual** sobreviver, a chave é rotacionada e um backup novo é feito imediatamente. Os backups antigos cifrados só com a chave perdida são declarados irrecuperáveis no registro;
  - perda do host: a chave não é afetada.
- **Armazenamento:** armazenamento de objetos compatível com S3 em outro provedor ou região, com versionamento ou *object lock*. A credencial do host só grava.
- **Retenção ligada aos releases (spec "Backup retention follows release retention"):**
  - no mínimo 7 diários e 4 semanais;
  - pré-migration até haver dois releases de PROD bem-sucedidos depois do seu e pelo menos 30 dias;
  - como cada backup registra o seu release, as imagens desse release ficam retidas enquanto o backup existir (D26).
- **Restore lado a lado (D28) e credenciais temporárias:**
  1. o processo de restore cria uma **instância nova** (volume novo), com superusuário de senha aleatória gerada no processo;
  2. roda o bootstrap de papéis;
  3. decifra e restaura;
  4. executa contagens, catálogo e isolamento;
  5. só então a API de PROD é apontada para a nova instância (com aprovação de PROD).

  O volume anterior fica preservado até o operador descartá-lo explicitamente, e a senha temporária é invalidada depois da troca. As credenciais de restore nunca são dadas à API, ao `migrate` nem ao backup.
- **Restore drill mensal (spec "Restores are tested regularly"):**
  - o operador dispara no host de PROD, numa instância descartável e isolada (rede `internal` própria), nunca em HML ou DEV;
  - a chave privada é entregue **na hora**, pela sessão SSH administrativa, a partir do cofre do operador, e fica só na memória do processo (Q7);
  - um heartbeat alerta se o drill do mês não acontecer;
  - verificações:
    - contagens iguais às do manifesto;
    - catálogo igual ao catálogo esperado do release registrado;
    - **isolamento comportamental** com `schoolflow_app` (senha definida no drill): sem contexto, zero linhas; no contexto de uma escola, só as linhas dela; uma escrita com o `school_id` de outra escola é rejeitada;
  - o resultado e a duração ficam registrados (contra o RTO).

### Recursos e disponibilidade (D17, D18)

Nenhum valor abaixo foi medido. São hipóteses iniciais.

| Item | Valor provisório | Depende de | Como validar | Onde |
|---|---|---|---|---|
| RPO de PROD | 24 h | Frequência do backup diário | Heartbeat do backup e intervalo real entre backups válidos | `observability-and-recovery` |
| RTO de PROD | 4 h | Tempo de restore e tempo de reconstruir o host | Duração do drill de restore; um ensaio de reconstrução do host pelo runbook antes da ativação de PROD | `observability-and-recovery` |
| Limites por ambiente | api 384 MB, web 64 MB, postgres 512 MB; Caddy 64 MB (compartilhado); CPU a definir | Consumo real | Medição sob o smoke e uma carga sintética leve, com pico observado mais uma margem (proposta: 30 %) | `hml-delivery`; revisão na `prod-activation` |
| Tamanho do VPS | 2 vCPU/4 GB | Soma dos limites dos dois ambientes + SO | Medição com HML ativo e projeção com PROD | `hml-delivery`; revisão na `prod-activation` |

Limitações que permanecem com o VPS compartilhado, mesmo depois das medições:

- não há alta disponibilidade: uma falha do host derruba os dois ambientes e acrescenta o tempo de reconstrução ao RTO;
- cada deploy tem uma janela curta de indisponibilidade;
- a vCPU de um VPS pode ser compartilhada pelo provedor, então medições num provedor não se transferem para outro;
- os limites de cgroup não isolam I/O de disco;
- um RPO menor que 24 h exige arquivamento contínuo de WAL (pgBackRest ou WAL-G), uma melhoria futura para quando houver dados reais.

### Segurança

| Área | Obrigatório (antes do primeiro deploy remoto) | Melhoria futura |
|---|---|---|
| Segredos | GitHub Environments + arquivos `0600` no host; nunca em imagem, log, repositório ou navegador; valores distintos por ambiente; rotação sem rebuild | Gerenciador de segredos externo; rotação automática |
| Identidades de banco (D21) | `schoolflow_app` no runtime e nas verificações; dono só no `migrate`; `schoolflow_backup` só leitura, só no backup; restore e shadow com credenciais temporárias em processo isolado | Rotação programada; `pgaudit` |
| GitHub | Environments com política de branch `main`; revisor em `production` (D20); permissões mínimas; actions por SHA verificado por ferramenta; sem `pull_request_target` com código do PR; proteção da `main` sem bypass; escrita de pacotes só pelo workflow de release | — |
| Artefatos | Deploy só por digest; recusa de tag existente; escrita só pelo workflow de release; consistência tags x manifestos; attestation verificada antes do deploy (D25); política de vulnerabilidades única (D24). Sem imutabilidade nativa comprovada (Q19): risco residual documentado | Imutabilidade nativa, se comprovada; SBOM por release; assinatura própria |
| SSH e contas (D22) | Só chave; sem senha; sem root; uma conta de deploy por alvo (`deploy-hml`, `deploy-prod`, `deploy-edge`) com chaves em local do root, `sudo` só para o wrapper do próprio alvo, conferência do `SUDO_UID`, fora do grupo `docker`; wrapper root com validação estrita e sem shell; contas administrativas pessoais com `sudo` registrado; limite de taxa | Porta 22 fechada à internet (VPN/tailnet); chaves de hardware; certificados SSH curtos |
| Firewall | Firewall do provedor **e** do host, negando tudo por padrão em IPv4 e IPv6; liberados 80, 443 e 22; varredura externa IPv4/IPv6 após o provisionamento | Restringir a porta 22 por origem; restringir a saída (*egress*) |
| Docker + firewall | Portas publicadas pelo Docker **contornam o UFW**, por isso só o Caddy publica portas, e o firewall do provedor é a barreira que vale | Varredura periódica automatizada |
| HTTPS/TLS | TLS automático; redirect; HSTS | HSTS preload |
| Containers | Não root; `no-new-privileges`; `cap_drop: ALL`; sem `privileged` nem namespaces do host; sem socket; `pids_limit`; api e web com sistema de arquivos raiz somente leitura e `tmpfs`; limites de recursos; bases por digest | Perfis seccomp/AppArmor dedicados; imagens distroless |
| PostgreSQL | Nenhuma porta publicada, em nenhuma interface; redes `*_db` e `*_shadow` internas; acesso administrativo só por sessão SSH pessoal + `docker exec`, registrado | TLS interno |
| Backups | Cifrados antes de sair do host; chave privada em duas cópias independentes (pessoas, dispositivos e locais distintos), testadas por cópia (D27); armazenamento imutável; credencial só de gravação; completude no snapshot | Segunda região; WAL contínuo |
| Logs e registros | Sem segredos nem dados pessoais (teste de redação); registros persistentes do host por 30 dias | Envio a armazenamento externo |
| HML | Controle de acesso no Caddy; `noindex`; só dados sintéticos | SSO na frente de HML |
| Host (D23) | Atualizações automáticas de segurança do SO; Docker Engine excluído e atualizado em janela; reinício automático só em janela e sem operação em andamento, com notificação | Imagem de host endurecida e reprodutível |

### Logs, saúde e registros operacionais (spec `operational-monitoring`)

- **Logs estruturados (`api-foundation`):**
  - JSON em stdout em HML e PROD; texto legível em DEV;
  - campos `timestamp`, `level`, `msg`, `service`, `env`, `release` e `requestId`; `schoolId` depois da `tenant-context`;
  - logger JSON nativo do NestJS antes de qualquer biblioteca (ADR-002 R4).
- **Request ID:** aceito do cliente só se bem formado, senão gerado. Devolvido num cabeçalho.
- **Redação:** `authorization`, `cookie`, `set-cookie`, senhas, tokens, connection strings e corpos com dados pessoais, com teste automatizado.

**Rotação de logs e registro persistente são coisas diferentes:**

| | Logs dos containers | Registros operacionais persistentes |
|---|---|---|
| Para quê | Depuração recente | Investigação e auditoria |
| Onde | Driver `json-file` com `max-size` e `max-file` por container | Fora do host: o registro de releases (GitHub Deployments, D19) e os manifestos de backup no armazenamento externo. No host: journald persistente (`Storage=persistent`, tamanho máximo e retenção mínima de 30 dias) |
| O que | Saída das aplicações | Deploys (início, passos, resultado), backups e drills (resultado, contagens, duração), reinícios, saídas, mortes por falta de memória e mudanças de saúde dos containers (eventos do Docker capturados por uma unidade systemd simples que grava no journald, porque o Docker não persiste eventos), reboots do host, logins SSH, `sudo` e notas de sessões de banco |
| Perda do host | Perdidos | Registros de deploy e de backup preservados fora do host; os registros só do host se perdem (limitação aceita) |

**Três sinais de saúde, separados (spec "Health signals are layered"):**

| Sinal | Quem executa | Contra o quê | Quem consome | O que **não** faz |
|---|---|---|---|---|
| Health check interno do container | Docker Engine, dentro do host | Vida (api), página de entrada (web), `pg_isready` (postgres) | `compose up --wait` no deploy; estado `unhealthy` nos registros | **Não** reinicia o container: o Engine só reinicia quando o processo sai |
| Verificação externa de disponibilidade | Serviço externo gratuito (Q10) | Prontidão pela URL pública | Alertas (PROD) e notificações (HML) | Não muda nada no host |
| Smoke tests | Runner do pipeline, de fora do host | URL pública, a cada deploy | Resultado do deploy | Não roda fora de deploys |

Um container em execução mas `unhealthy` é detectado pela verificação externa e notificado. Um *autoheal* foi rejeitado porque exige o socket do Docker.

- **Monitoramento externo, por plano gratuito** (nenhum serviço pago; Q10):

  | | HML | PROD |
  |---|---|---|
  | Verificação | A cada deploy (prontidão + smoke) e checagem externa diária | Checagem externa da prontidão a cada 5 min |
  | Falha | Notificação não urgente, marcada como HML | Alerta após N falhas consecutivas (proposta: 2) e aviso de recuperação |

- **Alertas:**
  - backup e drill por heartbeat (alerta pela ausência do sinal);
  - disco acima de 80 %;
  - certificado a menos de 14 dias da expiração (proposta);
  - falha de deploy pela notificação do pipeline.
- **Reinício de containers:** `restart: unless-stopped` e Docker habilitado no boot.
- **Atualização e reinício do host (D23, spec "Host reboots after updates are controlled"):**
  - atualizações automáticas de segurança do SO;
  - o Docker Engine fica **excluído** das atualizações automáticas, porque reiniciar o daemon derruba os dois ambientes, e é atualizado numa janela de manutenção documentada;
  - quando uma atualização exige reboot (por exemplo, kernel), o host reinicia **automaticamente só dentro da janela** (proposta: madrugada, horário de Brasília; Q17), e só se nenhuma trava de deploy, migration, backup ou restore estiver ativa;
  - o mantenedor é notificado antes e depois, e a prontidão dos ambientes é verificada após o reboot;
  - com HML e PROD no mesmo host, um reboot derruba os dois por alguns minutos (risco aceito). Na `prod-activation`, a política é revista: por exemplo, reboot de PROD só com confirmação.

## Hospedagem

**Estimativas de ordem de grandeza, não verificadas.** Não são preços reais nem devem embasar a decisão. A task 2.1 levanta preços reais com fonte e data, e só esses vão para a ADR-003.

| Critério | A: VPS + Docker Compose | B: hospedagem gerenciada de aplicação | C: VPS + PostgreSQL gerenciado |
|---|---|---|---|
| Custo mensal (estimativa não verificada) | Baixo: um VPS pequeno + armazenamento de backup (ordem de US$ 7 a 35) | Mais alto: instâncias por serviço e por ambiente + banco gerenciado por ambiente (ordem de US$ 30 a 120); planos gratuitos hibernam ou expiram | Médio: VPS + 1 ou 2 bancos gerenciados (ordem de US$ 25 a 85) |
| Complexidade operacional | Maior (SO, firewall, Docker, backups) | Menor | Média |
| Responsabilidade de segurança | Toda nossa | Infraestrutura do provedor; aplicação e configuração nossas | Dividida |
| Backups | Nossos (D13), com drills | Do provedor; exportação externa por nossa conta | Do provedor (PITR); restore pela plataforma |
| Escalabilidade | Vertical | Horizontal simples | Banco à parte; app vertical |
| Disponibilidade | Um host, ponto único de falha | Alta | Banco com alta disponibilidade opcional (paga); app num host |
| Dependência de fornecedor | Baixa (Compose + OCI) | Alta | Média |
| Valor de portfólio | Alto (rede, TLS, hardening, backups, deploy imutável) | Médio | Alto |

**Compatibilidade com a ADR-002 e com as specs (eliminatória):**

- **A:** controle total dos papéis, igual ao spike.
- **B:** muitas plataformas executam o *release command* com as variáveis do serviço. A URL do dono ficaria no runtime, o que viola a ADR-002 D7. Só é aceitável com um job de migração que tenha segredos próprios. É preciso confirmar a criação de papéis `NOBYPASSRLS` e a concessão de `BYPASSRLS` ao papel de backup.
- **C:** o banco precisa ficar na rede privada do mesmo provedor, porque um endpoint público com allow-list viola "PostgreSQL is never exposed publicly". Valem as mesmas verificações de papéis, e o serviço precisa permitir um papel `BYPASSRLS` sem superusuário para o backup (D14). Isso é um critério eliminatório a confirmar.

**Recomendação provisória (D15):** Opção A num único VPS de região próxima dos usuários, com HML ativo e PROD inativo. Na `prod-activation`, reavaliar um host dedicado para PROD (Q16) e a Opção C só para o banco de PROD.

**Critérios para a escolha do provedor (task 2.1):**

- preço real de 2 vCPU/4 GB e de 4 vCPU/8 GB;
- região e latência para o Brasil;
- firewall de rede gratuito, snapshots e IPv4 incluído;
- termos de processamento de dados;
- armazenamento de objetos com imutabilidade num provedor diferente.

## Risks / Trade-offs

- **[Isolamento só lógico entre HML e PROD]** → Kernel, Docker Engine, SO, disco, CPU e memória físicas e o Caddy são compartilhados (ver "Isolamento lógico"). As mitigações estão na tabela; o risco residual é aceito até a `prod-activation`, que decide sobre o host dedicado (Q16).
- **[Caddy compartilhado é ponto único de falha]** → Configuração versionada, `caddy validate` antes do *reload*, deploy próprio do edge, sem relação com os deploys de ambiente.
- **[Um único VPS é ponto único de falha]** → Backups fora do host, restore testado, Compose portável. O RTO inclui reconstruir o host.
- **[Reboot do host derruba os dois ambientes]** → Só em janela, sem operação em andamento, com notificação (D23).
- **[Indisponibilidade curta em cada deploy]** → Aceita no início. A melhoria futura é *blue/green* local no Caddy.
- **[A aprovação de PROD não separa funções]** → D20. Autoaprovação identificável no registro, *bypass* de admin desativado, política confirmada antes da ativação (Q14).
- **[Impasse de aprovação]** → Ativar *prevent self-review* com um único revisor bloquearia PROD. Isso fica proibido até existir um segundo revisor.
- **[Mantenedor indisponível]** → PROD fica congelado, sem deploy nem rollback. Risco aceito.
- **[Registro de releases fora do host depende da API do GitHub]** → Indisponibilidade do GitHub impede novos deploys, mas não afeta o que já roda. A trava e o diário no host garantem exclusão e recuperação. A semântica da API é validada na `hml-delivery` (Q15).
- **[Execução interrompida durante a migration]** → Marcada `interrupted`, fila parada, inspeção humana. Isso é conservador e pode exigir intervenção mesmo quando a migration terminou: é o custo aceito para nunca presumir sucesso.
- **[Releases rápidos atrasam HML]** → Sem coalescência, cada release é implantado. O custo é tempo, não rastreabilidade.
- **[Contas de deploy elevam um wrapper root]** → O comando forçado não basta sozinho. Há também uma conta Unix por alvo, chaves em local do root, `sudo` com argumento fixo por conta, conferência do `SUDO_UID`, contas fora do grupo `docker`, wrapper root com validação estrita e sem shell, e auditoria de cada invocação. Uma conta comprometida alcança só o próprio alvo. Risco residual: um defeito no wrapper. Mitigação: wrapper pequeno, revisado e testado contra entradas maliciosas. O *fingerprint* da chave é só evidência complementar.
- **[Tags do GHCR sem imutabilidade nativa comprovada]** → Um administrador ou um token com escrita pode mover uma tag. Deploy só por digest com attestation, recusa de tag existente, escrita restrita e verificação de consistência (Q19).
- **[GitHub Deployments sem unicidade]** → Controlador serializado, chave determinística, regra de deduplicação (menor id canônico) e recusa no host de chave já executada.
- **[Porta 22 aberta aos runners do GitHub]** → Só chave, limite de taxa, comando forçado. Melhoria futura: VPN (Q5).
- **[Portas do Docker contornam o UFW]** → Só o Caddy publica, firewall do provedor obrigatório, varredura IPv4/IPv6.
- **[Comportamentos do Prisma não demonstrados]** → Lista de validações obrigatórias na `database-foundation`. Até lá, leitura direta de `_prisma_migrations` e toda falha tratada como parcial.
- **[Extrator de catálogo incompleto]** → Um objeto não coberto passaria sem ser visto. As listas mínimas estão no design, e o extrator é testado contra alterações deliberadas (ADR-002, questão 10).
- **[Checagem N-1 em HML afeta a versão em execução]** → Com uma migration destrutiva, a versão anterior de HML já está afetada quando a checagem falha. É aceitável em HML (dados sintéticos), e é o que impede o release de chegar a PROD.
- **[Identidade de backup poderosa para leitura]** → Só leitura, credencial só no container de backup, fora do runtime e das sessões administrativas.
- **[Perda da chave privada dos backups]** → Duas cópias com custódios, dispositivos e locais distintos; teste por cópia antes de PROD, após rotação e anual; verificação trimestral; recriação em 7 dias. Com mantenedor único, a segunda pessoa de confiança ainda precisa ser designada (Q21).
- **[Drill dependente do operador]** → A chave não fica online. Um heartbeat alerta se o drill do mês não acontecer.
- **[Specs em `openspec/specs/` antes da implementação]** → A matriz de cobertura e os proposals das changes futuras dizem o que já está implementado. As specs são o estado-alvo.
- **[ADR-002 ausente da `main`]** → Resolvido em 2026-12-24: o PR #1 (merge commit `8b10166`) levou a ADR-002 Accepted para a `main`.
- **[Estimativas de custo não verificadas]** → Marcadas como tal; preços reais só com fonte e data (task 2.1).
- **[Specs em inglês, artefatos de change em português]** → Mesmo padrão das ADRs. O validador exige `SHALL`/`MUST`.

## Migration Plan

Esta change não implanta nada. Ordem de execução proposta:

1. Integração da branch `chore/tenancy-rls-spike` à `main`, feita fora desta change e por decisão do Tech Lead.
2. Revisão e aprovação desta change (tasks), com a ADR-003 Proposed revisada.
3. Arquivamento desta change. As nove specs entram em `openspec/specs/` como estado-alvo.
4. `ci-foundation`.
5. `api-foundation` e `database-foundation` (trilha da ADR-002), que ativam os gates e as obrigações herdadas.
6. `container-images`.
7. `hml-delivery`, depois das decisões e da contratação do host.
8. `observability-and-recovery`.
9. `prod-activation`, só com a ativação aprovada.

A trilha de produto (`identity-and-schools`, `tenant-context`, `first-business-module`) segue depois da `database-foundation`.

Para desfazer esta change: remover `openspec/changes/delivery-architecture/` e o rascunho `docs/adr/ADR-003-infrastructure-and-delivery.md`. Nenhum outro arquivo foi alterado.

## Open Questions

Nenhuma destas questões muda as specs. Cada uma tem o momento em que precisa estar resolvida.

| # | Questão | Resolver antes de | Recomendação |
|---|---|---|---|
| Q1 | Qual provedor de VPS e de armazenamento de objetos (D15)? | `hml-delivery` | Decidir com os preços reais da task 2.1 |
| Q2 | Região e LGPD: dados de escolas brasileiras podem ficar fora do Brasil (art. 33)? | `prod-activation` | Com dados fictícios, qualquer região; com clientes reais, análise jurídica |
| Q3 | Domínio e registrador? | `hml-delivery` | — |
| Q4 | Imagens no GHCR públicas ou privadas? | `container-images` | Públicas (sem token de leitura no host) |
| Q5 | SSH com só chave + comando forçado, ou porta 22 fechada com VPN/tailnet? | `hml-delivery` | Começar com o primeiro e reavaliar na `prod-activation` |
| Q6 | Como o bootstrap da `database-foundation` cria `schoolflow_backup` (`BYPASSRLS`, só leitura) nas instâncias reais, no shadow e no restore? | `observability-and-recovery` (com a `database-foundation`) | Script de bootstrap único e idempotente, executado com o superusuário de bootstrap |
| Q7 | Restore drill disparado pelo operador com a chave entregue pela sessão SSH, ou automatizado com a chave num Environment protegido? | `observability-and-recovery` | Disparado pelo operador (a chave não fica online), com heartbeat |
| Q8 | Qual o critério de ativação de PROD? | `prod-activation` | — |
| Q9 | Quais os valores finais de RPO, RTO e limites (D17, D18)? | Medição em `hml-delivery` e `observability-and-recovery`; revisão na `prod-activation` | — |
| Q10 | Quais serviços gratuitos de monitoramento externo e de heartbeat? | `hml-delivery` | Só planos gratuitos |
| Q11 | Controle de acesso de HML: autenticação básica ou allow-list? | `hml-delivery` | Autenticação básica (o runner precisa acessar para o smoke) |
| Q12 | Quais ferramentas de exceções, de verificação de fixação e de smoke? | Escolhidas no design da própria `ci-foundation` e da `hml-delivery`; não bloqueiam a criação dessas changes | — |
| Q13 | Divisão em cinco changes independentes (D16) | **Resolvida (2026-12-24):** confirmada pela aprovação do Tech Lead e pela ADR-003 Accepted (task 1.2) | — |
| Q14 | Política de aprovação de PROD (D20) | `prod-activation` | Autoaprovação permitida com um revisor; *bypass* de admin desativado |
| Q15 | Os GitHub Deployments suportam o mapeamento de estados, a consulta por chave no payload, a marcação de duplicatas e o registro de resolução de D19 com permissões mínimas? | `hml-delivery` (validação) | Deployments como registro oficial; unicidade garantida pelo controlador, não pela API |
| Q16 | PROD no mesmo VPS ou em host dedicado na ativação? | `prod-activation` | Decidir com o Q8 e os dados reais |
| Q17 | Janela de manutenção (reboot e Docker Engine) e se reboots de PROD exigem confirmação | `hml-delivery` (janela); `prod-activation` (PROD) | Madrugada no horário de Brasília; confirmação para PROD |
| Q18 | Política de `sudo` das contas administrativas (senha local ou chave de hardware) | `hml-delivery` | Senha local agora; chave de hardware como melhoria |
| Q19 | O GHCR oferece imutabilidade de tag nativa, comprovada para pacotes de container (não confundir com *Immutable Releases*)? | **Decidida (2026-12-24):** o Tech Lead aceitou o risco residual de que administradores ou tokens com escrita movam tags. Ficam mantidos o deploy por digest, a verificação de attestation e os controles operacionais. A imutabilidade nativa **não** está comprovada nem é presumida; a `container-images` apenas verifica se o recurso existe e, se comprovado, o ativa como camada extra | Encerrada como decisão; verificação opcional na `container-images` |
| Q20 | A arquitetura depende do `queue: max`? | **Decidida (2026-12-24):** não. Serialização, idempotência, deduplicação e reconciliação funcionam sem esse recurso (controlador serializado, chave determinística, ordem pelo histórico, trava e diário no host). Se existir e se comportar como documentado, a `hml-delivery` pode usá-lo só como proteção extra contra cancelamentos | Encerrada como decisão; uso opcional na `hml-delivery` |
| Q21 | Quem é a segunda pessoa de confiança que custodia a cópia B da chave de backup, e onde ela fica? | **Pendente e bloqueante:** a decisão operacional fica bloqueada até o Tech Lead designar o custódio **nominalmente**. A `observability-and-recovery` não conclui o procedimento de custódia sem ele, e a `prod-activation` não começa sem ele. Cada cópia é testada de forma independente, por restore completo; o teste antes de PROD usa um backup sintético produzido pelo próprio mecanismo | Pessoa designada pelo Tech Lead, em local físico distinto, com a senha por canal separado |

## ADR-003

A ADR está em `docs/adr/ADR-003-infrastructure-and-delivery.md`, com status **Accepted** desde 2026-12-24 (aceita pelo Tech Lead). Ele reflete este design: decisões confirmadas, propostas e pendentes, alternativas, consequências e questões em aberto. Ele não contém preços: só preços reais, com fonte e data, entram depois da task 2.1. A aceitação é decisão exclusiva do Tech Lead (task 4.3).
