# Proposal

## Why

**Contexto.** O SchoolFlow já tem o monorepo (ADR-001) e uma estratégia de multi-tenancy aceita (ADR-002: banco compartilhado com RLS, papéis `schoolflow_owner` e `schoolflow_app`). Hoje o repositório só roda em desenvolvimento local:

- o `docker-compose.yml` sobe apenas o PostgreSQL;
- a API e a web rodam no host;
- o único workflow de CI é o `secret-scan` (gitleaks).

Não existem imagens de container, ambientes remotos, pipeline de entrega nem regras de operação.

**Problema.** Sem uma arquitetura de entrega definida antes das próximas changes, cada uma tomaria decisões de infraestrutura isoladas e implícitas. Riscos concretos:

- credenciais de `schoolflow_owner` no runtime (por exemplo, por um *release command* de plataforma que compartilha as variáveis do serviço), violando a ADR-002 D7;
- um artefato reconstruído para PROD, diferente do validado em HML;
- releases perdidos na fila de deploy;
- backups silenciosamente parciais sob `FORCE ROW LEVEL SECURITY`;
- os gates de isolamento da ADR-002 (D9) sem lugar para rodar;
- identidades privilegiadas (backup, restore, administração) misturadas com as de runtime ou de deploy.

**Motivação.** Definir agora, sem implementar, o estado-alvo da plataforma de entrega (nove specs), as decisões (ADR-003, Proposed) e uma divisão em changes de implementação independentes. Cada uma delas entrega a sua parte contra um contrato revisado, com custo baixo e sem complexidade prematura.

## What Changes

Esta change é **só de planejamento e documentação**. Ela não altera código, workflows, Dockerfiles, `docker-compose.yml`, ADR-001 nem ADR-002. Ela é **arquivada depois da aprovação arquitetural e da validação documental**, e não fica aberta durante a implementação.

- **Ambientes:** três ambientes independentes.
  - DEV: local, sem custo.
  - HML: remoto, deploy automático em ordem.
  - PROD: planejado e ativado só por decisão explícita.

  HML e PROD podem começar num VPS compartilhado, com isolamento **lógico** (não físico) declarado e documentado. Cada um tem instância PostgreSQL, volumes, credenciais e redes privadas próprias, e o caminho para levar PROD a um host dedicado fica previsto.
- **Ponto de entrada:** um único Caddy compartilhado, único dono de 80/443, com roteamento por nome de host, deploy próprio e nenhum acesso às redes de banco. Ele é declarado como dependência compartilhada.
- **Configuração da web:** a mesma imagem serve HML e PROD. A API fica na mesma origem, em `/api`, e a configuração pública chega em runtime. Segredos existem só no backend.
- **CI:** gates de PR compatíveis com Angular 21 (o compilador Angular verifica templates), segurança do pipeline e ativação incremental dos gates.
- **Artefatos:** três imagens por release, tag pelo SHA, manifesto imutável e deploy por digest, sob *build once, promote the same immutable artifact*. O conteúdo é imutável pelo digest; a tag `sha-<40>` tem proteção operacional contra sobrescrita (a imutabilidade nativa do GHCR não está comprovada, e o risco residual fica documentado); a attestation é verificada antes de todo deploy; a retenção é objetiva e há uma política de vulnerabilidades única para CI e imagens.
- **Fila de HML:** GitHub Deployments como registro oficial, sem presumir unicidade. Um único controlador serializado por ambiente, com chave determinística `(ambiente, sha)`, deduplicação, ordem pelo histórico de primeiro pai da `main` com verificação de ancestralidade, aperto de mão com o host, trava exclusiva, diário de execução e bloqueio enquanto houver estado desconhecido. Nem o `concurrency` nem o `queue: max` do GitHub Actions resolvem sozinhos a ordem ou a idempotência.
- **Aprovação de PROD:** com um único mantenedor, a aprovação é declarada como pausa auditável, não como segregação de funções.
- **Identidades e acesso:** identidades de banco separadas por processo (runtime, migração, backup só leitura, restore e shadow temporários, verificação sem privilégios extras). Há uma conta Unix de deploy por alvo (`deploy-hml`, `deploy-prod`, `deploy-edge`), separada das demais e das contas administrativas pessoais e fora do grupo `docker`. Cada uma só eleva o wrapper pertencente ao root para o próprio alvo, com conferência do `SUDO_UID`, validação estrita, sem shell e com auditoria. O acesso ao banco só passa por túnel SSH registrado.
- **Migrations:** passo dedicado, com verificações do Prisma (histórico, checksum, drift com shadow efêmero) separadas das verificações diretas do catálogo (RLS, `FORCE`, políticas, papéis, grants, extensões). A atomicidade não é presumida, e os comportamentos do Prisma 7.10.1 e do PostgreSQL 17 são validados na `database-foundation`. Ficam ainda: falha bloqueante com resolução explícita; evidência de compatibilidade N-1 em container isolado em HML; evidência e confirmação para rollbacks mais antigos; três caminhos de recuperação; nenhuma migration reversa automática.
- **Backups:** completos sob RLS, com contagens no mesmo snapshot, identidade só leitura, chave de cifra em duas cópias independentes (sem depender de uma pessoa, dispositivo ou local), testadas por cópia antes de PROD, após rotação e anualmente, com verificação trimestral de acesso, retenção ligada aos releases, restore lado a lado e drill com verificação comportamental de isolamento.
- **Valores provisórios:** RPO, RTO e limites de recursos ficam marcados como provisórios até serem medidos.
- **Operação:** rotação de logs separada dos registros operacionais persistentes, sinais de saúde em camadas (interno, externo, smoke), política de atualização e reinício do host e monitoramento diferenciado entre HML e PROD, só com planos gratuitos.
- **Hospedagem:** comparação de três alternativas, com recomendação econômica provisória. O provedor fica pendente de preços reais.
- **ADR-003:** criação de `docs/adr/ADR-003-infrastructure-and-delivery.md` com status **Proposed**. A aceitação é do Tech Lead.

## Capabilities

As nove capacidades são novas: `openspec/specs/` está vazio, e as changes anteriores usaram `skip_specs: true`. As specs descrevem o **estado-alvo** e entram em `openspec/specs/` no arquivamento desta change. A matriz de cobertura do `design.md` diz qual change futura implementa cada requisito. As specs estão em inglês, como as ADRs, porque o validador exige `SHALL`/`MUST`. Os artefatos de change seguem em português.

### New Capabilities

- `deployment-environments`: ambientes, isolamento de banco, credenciais e redes; ponto de entrada único compartilhado; limites do host compartilhado; configuração externa ao artefato e configuração pública da web; validação na inicialização; dados sintéticos em HML; ativação deliberada de PROD.
- `ci-quality-gates`: gates de PR da API e da web, proteção da `main`, varredura de segredos, política de vulnerabilidades compartilhada, análise estática, PRs de forks, permissões mínimas, referências imutáveis, ativação incremental.
- `release-artifacts`: construção, manifesto com hash registrado, tags protegidas contra sobrescrita, deploy por digest, proveniência atestada e verificada, ausência de segredos, conteúdo mínimo, varredura e retenção objetiva.
- `release-promotion`: registro único por chave determinística via controlador serializado, estados, exclusão por release, bloqueio por execução interrompida ou desconhecida, fila de HML na ordem do histórico com ancestralidade, reconciliação, parada da fila, promoção do mesmo artefato, aprovação de PROD e registros que não superestimam a segregação de funções.
- `migration-execution`: passo dedicado com o papel dono, histórico, drift do Prisma com shadow efêmero, catálogo direto, atomicidade demonstrada, ordem, bloqueio após falha, compatibilidade com a versão anterior e backup antes de migrar em PROD.
- `deployment-security`: segredos; identidades de runtime, backup, restore e verificação; exposição de rede e firewall IPv4/IPv6; TLS; identidade de deploy e wrapper root validado; acesso administrativo pessoal e túnel ao banco; endurecimento de containers; HML protegido; atualizações e reinícios controlados.
- `deployment-verification`: vida e prontidão, verificação de catálogo pós-migration, checagem N-1 isolada em HML, checagem sob demanda em schema descartável, smoke externo, isolamento em HML e resultado notificado.
- `release-recovery`: caminhos de recuperação distintos, rollback com evidência de compatibilidade, revert automático condicionado, restore lado a lado, backups completos sob RLS, chaves recuperáveis e testadas por cópia, retenção ligada aos releases, drills e objetivos provisórios.
- `operational-monitoring`: logs estruturados, correlação, redação, rotação efêmera, sinais de saúde em camadas, monitoramento de PROD e de HML, alertas, reinício e registros operacionais persistentes.

### Modified Capabilities

Nenhuma.

## Impact

**Arquivos:** arquivos novos em `openspec/changes/delivery-architecture/` (`proposal.md`, `design.md`, `tasks.md`, nove `specs/*/spec.md`) e o rascunho `docs/adr/ADR-003-infrastructure-and-delivery.md` (Proposed). Nenhum arquivo existente muda.

**Divisão da implementação.** São cinco changes independentes, criadas depois do arquivamento desta. Escopo, dependências, critérios de conclusão e specs de cada uma estão no `design.md` e no `tasks.md`.

| Change | Pré-requisitos |
|---|---|
| `ci-foundation` | Branch `chore/tenancy-rls-spike` integrada à `main` (atendido: PR #1, merge commit `8b10166`); arquivamento desta change; Q12 (não bloqueante) |
| `container-images` | `ci-foundation`, `api-foundation`, `database-foundation` (bootstrap de papéis e extrator de catálogo); Q4, Q19. Produz também os artefatos do edge (`Caddyfile` com attestation e allow-list de digests do Caddy), consumidos pela `hml-delivery` |
| `hml-delivery` | `container-images`, `api-foundation`, `database-foundation` (questão 10 da ADR-002 e comportamentos do Prisma demonstrados); Q1, Q3, Q5, Q10, Q11, Q15, Q17, Q18; host contratado |
| `observability-and-recovery` | `hml-delivery`, `database-foundation`; Q6, Q7, Q9, Q10, Q21 |
| `prod-activation` | `observability-and-recovery`, `hml-delivery`; Q2, Q8, Q14, Q16, Q17, Q21; decisão de ativação |

**Dependências com changes e ADRs existentes:**

| Item | Situação | Relação |
|---|---|---|
| ADR-001 (Accepted) | Compose; Kubernetes e microsserviços rejeitados | Respeitada, sem alteração |
| ADR-002 (Accepted) | D7, D8, D9 e questão 10 | Respeitada sem reinterpretação; as specs operacionalizam D7 e D9 na entrega |
| `tenancy-rls-spike` | Change arquivada. Branch `chore/tenancy-rls-spike` (`800dd7e`) **integrada** à `main` em 2026-12-24 pelo PR #1, com merge commit `8b10166`; os 3 commits estão no histórico da `main`, e a ADR-002 Accepted existe na `main` | Pré-requisito atendido: esta change e a ADR-003 podem chegar à `main`, e a `ci-foundation` já não espera pela integração (task 3.3). Nada é integrado nesta change |
| `api-foundation`, `database-foundation`, `identity-and-schools`, `tenant-context`, `first-business-module` | Não criadas | Mantêm as dependências da ADR-002 e herdam os requisitos de entrega listados no design ("Obrigações herdadas"). A `database-foundation` passa a entregar também os testes de comportamento do Prisma, o bootstrap de papéis com `schoolflow_backup` e o extrator de catálogo. A verificação de isolamento em HML é entregue pela change que terminar por último entre `first-business-module` e `hml-delivery` |

**Fora de escopo:**

- implementar workflows, Dockerfiles, Compose remoto ou scripts;
- contratar hospedagem, criar contas, VPS ou DNS;
- escolher serviços pagos;
- criar ou iniciar qualquer change de implementação;
- alterar as ADR-001 e ADR-002;
- aceitar a ADR-003;
- Kubernetes, orquestradores, microsserviços, alta disponibilidade multi-host, CDN, réplicas e PgBouncer.

**Resultados esperados:**

- Arquitetura revisável, com as decisões confirmadas, propostas e pendentes separadas.
- Nove specs como estado-alvo, com cenários verificáveis.
- ADR-003 Proposed.
- Divisão em changes sem ciclos, com uma change responsável por cada requisito.

**Critérios de aceite desta change:**

1. `openspec validate delivery-architecture --strict` passa sem erros nem avisos.
2. Cada requisito das nove specs tem ao menos um cenário WHEN/THEN e uma change responsável na matriz de cobertura.
3. Cada change de implementação tem objetivo, escopo, dependências, critérios de conclusão e specs atendidas, e o grafo não tem ciclos.
4. A ADR-003 existe com status `Proposed`, separa confirmado, proposto e pendente, e não contém preço sem fonte e data.
5. O design documenta: o isolamento lógico do host compartilhado e a topologia do Caddy; a configuração pública da web em runtime; as identidades de banco e o acesso administrativo; a política de aprovação com um mantenedor; o controlador de releases, a chave determinística, a ordem por ancestralidade e os estados; o wrapper de deploy; as verificações do Prisma e do catálogo; a compatibilidade N-1; o backup sob `FORCE` com chave e retenção; os registros operacionais; os três níveis de imutabilidade dos artefatos, com o risco residual, e a proveniência; a custódia e os testes por cópia da chave de backup; e os valores provisórios de D17 e D18.
6. `git status --short`, desconsiderando o `CLAUDE.md` (fora do escopo desta change, não versionado por ela e não ignorado), mostra alterações só em `openspec/changes/delivery-architecture/` e em `docs/adr/ADR-003-infrastructure-and-delivery.md`. As ADR-001 e ADR-002 continuam idênticas.
7. Nenhuma task está marcada como concluída, e todas as tasks desta change são documentais.

## Histórico de revisões

- **Rev. 1 (2026-12-24):** proposta inicial, com os incrementos de implementação como grupos de tasks desta change.
- **Rev. 2 (2026-12-24, revisão arquitetural):**
  - implementação dividida em cinco changes independentes, e esta change passa a ser arquivada após a aprovação;
  - isolamento lógico do host compartilhado explicitado e topologia de redes corrigida;
  - configuração pública da web em runtime;
  - aprovação de PROD com mantenedor único;
  - fila durável de HML;
  - preflight de migrations, atomicidade e checagem N-1;
  - backup sob `FORCE ROW LEVEL SECURITY`;
  - gates de CI para Angular e segurança do pipeline;
  - D17 e D18 como provisórios;
  - monitoramento diferenciado entre HML e PROD;
  - ADR-003 criada como Proposed.

- **Rev. 3 (2026-12-24, revisão corretiva):**
  - Caddy único compartilhado em 80/443, com roteamento por nome de host, aliases únicos e deploy próprio;
  - identidades de backup, restore, shadow e verificação separadas;
  - acesso administrativo pessoal separado da conta de deploy, e banco só por túnel SSH;
  - registro durável de releases com estados, idempotência, trava no host e reconciliação;
  - verificações do Prisma separadas das do catálogo, shadow efêmero e atomicidade a demonstrar;
  - checagem N-1 isolada com evidência, e evidência mais confirmação para rollbacks antigos;
  - backup com contagens no snapshot, gestão de chave, retenção ligada aos releases, drill comportamental e restore lado a lado;
  - registros operacionais persistentes, sinais de saúde em camadas e política de reinício do host;
  - imutabilidade imposta, attestation verificada, retenção objetiva e política de vulnerabilidades única;
  - evidência de que a ADR-002 não está na `main`.
- **Rev. 4 (2026-12-24, revisão corretiva final):**
  - GitHub Deployments mantidos como registro oficial, sem tratá-los como fila transacional;
  - controlador serializado por ambiente, chave `(ambiente, sha)`, deduplicação determinística, aperto de mão com o host, ordem pelo histórico com ancestralidade, bloqueio em estado desconhecido;
  - `queue: max` avaliado só como camada extra (Q20);
  - imutabilidade separada em conteúdo por digest, proteção operacional da tag e imutabilidade nativa não comprovada (Q19 pendente), com risco residual;
  - chave de backup: duas cópias com custódios, dispositivos e locais distintos (Q21), testes por cópia antes de PROD, após rotação e anuais, verificação trimestral e procedimento de cópia indisponível;
  - conta `deploy`: wrapper root, validação estrita, `sudo` mínimo, sem acesso ao Docker, sem shell, auditoria; o comando forçado deixa de ser tratado como garantia isolada;
  - 117 requisitos e 226 cenários.
- **Rev. 4.1 (2026-12-24, correção de segurança):** a operação chega ao wrapper por JSON validado na entrada padrão, e o *fingerprint* da chave vem do registro do `sshd`, correlacionado pela cadeia de processos do kernel, com falha fechada. Ficam preservados `env_reset`, a ausência de `SETENV` e o privilégio mínimo. Specs inalteradas.
- **Rev. 4.2 (2026-12-24, isolamento das identidades de deploy):**
  - a correlação com o log do `sshd` foi substituída por contas Unix por alvo (`deploy-hml`, `deploy-prod`, `deploy-edge`);
  - chaves em local do root, `sudo` com argumento fixo por conta e conferência do `SUDO_UID`;
  - `deploy-edge` sem credenciais de dados;
  - o *fingerprint* passa a ser só evidência complementar;
  - spec `deployment-security` ajustada: 117 requisitos e 231 cenários.
- **Rev. 4.3 (2026-12-24, correções finais de segurança):**
  - arquivos de segredo legíveis só pelo root e pelos serviços;
  - manifesto estrito do edge (digest do Caddy em allow-list, `Caddyfile` com attestation vinculado a commit da `main`, `caddy validate` antes do *reload*);
  - recusas do `SUDO_UID`;
  - shell `/bin/sh` com `ForceCommand` por conta e só chave pública;
  - testes obrigatórios da `hml-delivery` registrados como pendentes;
  - 117 requisitos e 235 cenários.
- **Rev. 4.4 (2026-12-24, decisões do Tech Lead):**
  - Q19 decidida: risco residual das tags aceito; digest, attestation e controles mantidos; imutabilidade nativa não presumida;
  - Q20 decidida: sem dependência do `queue: max`;
  - Q21 continua **pendente e bloqueante** até a designação nominal do custódio; testes por cópia com restore completo, e backup sintético do mecanismo no teste antes de PROD.

- **Aprovação (2026-12-24):** o Tech Lead aprovou a change e a ADR-003, que passa a `Accepted`. Base: auditoria final com `openspec validate --strict` válido, 117 requisitos, 235 cenários e matriz com uma linha por requisito. Continuam pendentes as decisões da tabela de Open Questions do design, incluindo a Q21 (bloqueante), e a pesquisa de preços (tasks 2.1 e 2.2). Nenhuma implementação foi iniciada.
- **Encerramento documental (2026-12-24):** tasks 1.2 e 1.3 cobertas pela aprovação formal do Tech Lead; D16 confirmada e Q13 resolvida; 3.1 e 3.2 conferidas (Q12 incluída como não bloqueante na `ci-foundation`; Q9 e Q10 incluídas no grafo da `observability-and-recovery`); critério da 4.2 e do item 6 dos critérios de aceite ajustado para desconsiderar o `CLAUDE.md`, fora do escopo. As tasks 2.1 e 2.2 (preços reais) ficam abertas e são adiadas para a Q1, a resolver antes da `hml-delivery`.
