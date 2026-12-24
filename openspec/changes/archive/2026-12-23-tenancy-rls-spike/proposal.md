# Proposal

## Why

A [ADR-002](../../../docs/adr/ADR-002-multi-tenancy-strategy.md) propõe isolar as escolas com duas barreiras: um filtro explícito por escola na aplicação e Row-Level Security (RLS) no PostgreSQL. O contexto da escola chega ao banco por `set_config(..., true)` dentro da mesma transação das queries de negócio. A ADR está como **Proposed** porque esse mecanismo depende de detalhes que só um teste contra o banco real responde:

- o comportamento do Prisma 7 com o driver adapter `@prisma/adapter-pg`;
- as transações interativas e a reutilização de conexões do pool;
- a propagação do cliente transacional pela aplicação;
- os privilégios efetivos do papel de banco usado pela aplicação.

Essa prova tem que vir **antes** da persistência definitiva: se o mecanismo falhar, a ADR muda e nenhum módulo de produção precisa ser refeito.

## What Changes

- Criar uma prova técnica, só de teste e test-first, em `apps/api/test/spike/tenancy-rls/`. Ela roda contra o PostgreSQL 17 real do `docker-compose.yml` e usa o Prisma 7.10.1 com `@prisma/adapter-pg`.
- Provisionar, só durante a execução da prova, um banco descartável (`schoolflow_spike_rls`, nome exato e fixo no código) com dois papéis exclusivos da prova: dono das tabelas e aplicação. O papel de aplicação não tem `SUPERUSER`, nem `BYPASSRLS`, nem é membro de papéis privilegiados. Os papéis da prova ficam isolados dos papéis de desenvolvimento e de produção. As senhas são geradas em memória, e banco e papéis são removidos ao fim.
- Exigir uma conexão administrativa dedicada à prova (`SPIKE_ADMIN_DATABASE_URL`), sem fallback para o `DATABASE_URL` da aplicação. Host, porta e nome do banco são validados antes de qualquer operação destrutiva, e o setup e a limpeza são idempotentes.
- Registrar cada execução num papel-âncora criado e marcado na mesma transação, e criar o banco já pertencendo a essa âncora. Assim, uma execução interrompida em qualquer ponto, inclusive entre criar e marcar um recurso, é recuperada pela execução seguinte, sem nunca remover objetos que não pertençam à prova. Toda a recuperação, criação e remoção acontece numa única sessão administrativa que segura um advisory lock do começo ao fim. O `setup.sql` roda como `spike_owner`, por login temporário com a senha aleatória da execução, numa única transação.
- Criar tabelas de fixture mínimas (escola, turma, aluno) com `school_id`, chaves estrangeiras compostas, `ENABLE` + `FORCE ROW LEVEL SECURITY` e políticas `USING` / `WITH CHECK` baseadas na função `app.current_school_id()`, que lê a configuração `app.school_id`. A função é `STABLE`, com `EXECUTE` revogado de `PUBLIC` e concedido só ao papel de aplicação. São fixtures de teste, não o domínio de escolas.
- Detectar, por catálogo, tabelas de negócio sem `school_id`, com `school_id` anulável, sem RLS ou sem `FORCE`, usando listas explícitas de tabelas globais e de exceções de benchmark.
- Implementar, **só dentro da prova**, o mecanismo candidato da ADR-002 (D4/D5): uma transação interativa que executa `set_config('app.school_id', $1, true)` e disponibiliza o cliente transacional ao código por `AsyncLocalStorage`, falhando fechado sem contexto.
- Provar com testes automatizados:
  - que o contexto se propaga e que todas as queries usam o mesmo cliente transacional;
  - a reutilização de conexões com pool pequeno e concorrência entre escolas;
  - o comportamento em commit, rollback, sem contexto e com configuração vazia;
  - que operações concorrentes sob `AsyncLocalStorage` nunca executam, por acidente, pelo cliente Prisma raiz;
  - o RLS em `SELECT`, `INSERT`, `UPDATE` e `DELETE`, via API do Prisma e via SQL cru, distinguindo a exceção `P2025` de `update`/`delete` singulares da contagem zero de `updateMany`/`deleteMany`;
  - a **limitação conhecida** de configurações customizadas controladas pela aplicação: o papel de aplicação consegue definir `app.school_id` com o UUID de outra escola. O teste documenta esse comportamento como esperado, e não como falha;
  - o `FORCE ROW LEVEL SECURITY` e a impossibilidade de contornar o RLS com o papel de aplicação;
  - as FKs compostas entre escolas e o comportamento de transações aninhadas, inclusive que uma chamada aninhada da mesma escola não encerra a store nem invalida a transação externa;
  - a separação entre a ACL explícita da função de contexto e os privilégios efetivos do PostgreSQL, sem falsos positivos com superusuários ou com o privilégio implícito do dono.
- Medir, sob uma carga concorrente pequena, o custo do **mecanismo completo** (RLS + transação + configuração de contexto) contra um baseline sem isolamento no banco. Não se mede o custo isolado do RLS.
- Registrar resultados, limitações e questões em aberto no `design.md` desta change, como subsídio para revisar a ADR-002.
- Propor, só para revisão, uma nova redação do requisito R3 da ADR-002, coerente com a limitação demonstrada: o RLS protege contra filtros esquecidos, SQL sem filtro e operações incompatíveis com as políticas, mas não contra uma camada de contexto comprometida ou que defina a escola errada.
- Adicionar `@prisma/adapter-pg` (7.10.1, exato), `pg` e `@types/pg` como **devDependencies** de `apps/api`, junto com um script `test:spike` e uma configuração Vitest própria. A prova fica fora de `npm test` e de `npm run test:e2e`.

## Capabilities

### New Capabilities

Nenhuma. Esta change é uma prova técnica descartável. Ela não entrega comportamento de sistema, não cria módulo de produção e não altera `src/` nem `prisma/schema.prisma`. Os critérios de aceite ficam no `design.md`, e a change usa `skip_specs: true`. Os requisitos duráveis de isolamento entre escolas nascerão como specs nas changes que implementarem a persistência e o contexto de escola (`database-foundation`, `tenant-context`).

### Modified Capabilities

Nenhuma.

## Impact

- **Código:** novos arquivos só em `apps/api/test/spike/tenancy-rls/` (testes, SQL de setup, schema Prisma da prova e configuração do Prisma da prova), além de `apps/api/vitest.config.spike.ts`. Nada em `apps/api/src/` nem em `apps/api/prisma/` muda.
- **Arquivos existentes alterados na implementação:**
  - `apps/api/package.json`: devDependencies e o script `test:spike`;
  - `apps/api/package-lock.json`;
  - `apps/api/.gitignore`: o cliente Prisma gerado pela prova;
  - `apps/api/.env.example`: a variável `SPIKE_ADMIN_DATABASE_URL`, só com placeholder.
- **Dependências:**
  - `@prisma/adapter-pg@7.10.1`, fixado na mesma versão do Prisma (o AGENTS.md proíbe seguir o Prisma 8);
  - `pg` e `@types/pg`.
  - Todas como devDependencies. A promoção para dependencies fica para a `database-foundation`.
- **Sistemas:** usa o container PostgreSQL do Docker Compose em `localhost:5433`, por meio de uma conexão administrativa dedicada (`SPIKE_ADMIN_DATABASE_URL`, definida só no `.env` local) com permissão para criar banco e papéis. A prova se recusa a rodar se essa variável faltar, se o host não for local, se a porta não for 5433 ou se o banco-alvo não for exatamente `schoolflow_spike_rls`. Nunca toca o banco `schoolflow` de desenvolvimento.
- **ADRs:** a ADR-001 não muda. A ADR-002 já usa `app.school_id` (configuração) e `app.current_school_id()` (função), os nomes adotados nesta change, e **continua Proposed** e sem alterações. Esta change produz evidências; aceitar a ADR ou alterá-la é uma decisão separada do tech lead, depois de revisar os resultados.
- **Limitação conhecida, a registrar na revisão da ADR:** `app.school_id` é uma configuração confiável da aplicação: o RLS confia no valor definido pela camada de contexto. Ele protege contra filtro esquecido, SQL cru sem filtro e escritas incompatíveis com as políticas, mas não contra uma camada de contexto comprometida ou que defina a escola errada (inclusive por SQL injection capaz de chamar `set_config`).
- **Escape de transação, a registrar na revisão da ADR:** a forma em lote `tx.$transaction([...])` pode escapar da transação interativa e rodar sem contexto de escola. A implementação definitiva deve bloquear esse caminho ou impor uma restrição arquitetural verificável (design D6).
- **Requisito R3 da ADR-002:** o texto atual ("one bug in one layer must not be enough to leak data between schools") promete mais do que o mecanismo entrega. Uma redação revisada está proposta no `design.md` (D15). Ela só entra na ADR depois da revisão e da aprovação explícita do tech lead.
- **Fora de escopo:**
  - módulos de produção, `PrismaService`/`DatabaseModule` de produção, domínio de escolas, usuários e vínculos, autenticação e autorização;
  - Prisma Migrate aplicado às políticas de RLS (questão 10 da ADR) e PgBouncer;
  - execução da prova no CI;
  - mudanças no `docker-compose.yml`.
