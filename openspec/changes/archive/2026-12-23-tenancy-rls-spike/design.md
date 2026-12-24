# Design

## Context

A motivação e o escopo estão no [proposal.md](proposal.md). A fonte de verdade arquitetural é a [ADR-002](../../../docs/adr/ADR-002-multi-tenancy-strategy.md) (status **Proposed**): esta prova valida as decisões D4 a D9 da ADR e responde às perguntas de teste 1 a 9, 11 e 12. A pergunta 10 (Prisma Migrate) fica fora.

Estado atual relevante:

- `apps/api` é NestJS 12 ESM, com Prisma 7.10.1 (generator `prisma-client`, config em `prisma7.config.ts`), schema sem models e nenhum driver adapter instalado.
- O PostgreSQL 17 do `docker-compose.yml` fica em `localhost:5433`. O `POSTGRES_USER` do compose é superusuário do container, e só ele pode criar bancos e papéis.
- O repositório é público: nenhuma senha real pode ser versionada.

Visão geral da prova:

```
 vitest (test:spike, arquivos em sequência)
   |
   |  globalSetup (conexão admin DEDICADA = SPIKE_ADMIN_DATABASE_URL)
   |    - valida host (local), porta (5433), banco de manutenção e alvo exato
   |    - advisory lock + recuperação idempotente (só objetos da prova, pela regra de propriedade)
   |    - BEGIN; CREATE ROLE spike_owner + marcador/run id; COMMIT   (âncora = registro da execução)
   |    - CREATE DATABASE schoolflow_spike_rls OWNER spike_owner      (dono atômico)
   |    - BEGIN; CREATE ROLE spike_app + marcador; COMMIT             (senhas aleatórias em memória)
   |    - setup.sql como spike_owner: schema app, função STABLE, tabelas, FKs compostas, RLS, políticas
   |    - GRANT DML a spike_app; conexão admin encerrada antes dos testes
   |
   v
 cliente Prisma da prova (generated/spike-rls) + PrismaPg(pool pequeno)
   conectado como spike_app  ----------------------------->  PostgreSQL 17
   |                                                          RLS: USING / WITH CHECK
   |  runInSchool(schoolId, fn)                               school_id = app.current_school_id()
   |    $transaction(async tx => {
   |      tx.$queryRaw  SELECT set_config('app.school_id', $1, true)
   |      als.run({ tx, schoolId }, fn)
   |    })
   |
   |  db()  -> tx da store do AsyncLocalStorage, ou erro (nunca o cliente raiz)
   v
 globalTeardown: mesma limpeza idempotente do setup (DROP DATABASE, DROP ROLE)
```

## Goals / Non-Goals

**Goals:**

- Dar uma resposta binária, reproduzível e automatizada para cada critério de aceite (AC) abaixo.
- Definir, com evidência, a regra de compartilhamento de transação entre operações de repositório (D5 da ADR).
- Produzir números de custo comparáveis entre o baseline e o mecanismo completo (RLS + transação + configuração de contexto).
- Propor, para revisão, uma redação do R3 da ADR-002 coerente com a limitação demonstrada em D10 (D15).
- Registrar limitações e questões em aberto para a revisão da ADR-002.

**Non-Goals:**

- Código reutilizável de produção. O helper `runInSchool`/`db()` é deliberadamente pequeno e vive em `test/spike/`. A `tenant-context` decide a forma definitiva.
- Comparar dezenas de estratégias. Existe um único mecanismo candidato (transação interativa). A extensão de query com transação em lote entra só como braço de medição e de comportamento (D7), não como alternativa a implementar.
- Benchmark de capacidade de produção. A medição é relativa e local.

## Decisions

### D1. Banco e papéis descartáveis, com setup seguro e idempotente

O `globalSetup` cria `schoolflow_spike_rls` e os papéis `spike_owner` e `spike_app` no PostgreSQL do compose. O `globalTeardown` remove tudo. Setup e teardown usam a **mesma** rotina de limpeza.

**Conexão administrativa dedicada.**
- A prova lê **só** `SPIKE_ADMIN_DATABASE_URL`, definida no `.env` local, com placeholder no `.env.example`. Não existe fallback para `DATABASE_URL`: sem a variável, a prova aborta antes de abrir qualquer conexão.
- A URL deve apontar para o banco de manutenção `postgres`. Os comandos `CREATE/DROP DATABASE` não podem rodar conectados ao banco-alvo.
- A conexão administrativa é **uma única sessão PostgreSQL**, aberta com um `pg.Client` (nunca `pg.Pool`), usada do início ao fim de cada fase: recuperação + criação no setup, recuperação/remoção no teardown. Não há alternância nem reconexão: se essa sessão cair no meio de uma fase, a fase aborta com erro e não continua numa conexão nova. A recuperação fica para a próxima execução, que tem a regra de propriedade como garantia. Só o setup e o teardown a usam, e ela é fechada antes do primeiro teste. Os testes nunca a recebem.

**Advisory lock preso à sessão administrativa.**
- A primeira instrução de cada fase, nessa mesma sessão, é `pg_advisory_lock(<chave constante da prova>)`, em nível de sessão. O lock **permanece adquirido nessa sessão durante toda a recuperação, a criação dos recursos (passos 1 a 5) e a remoção**. Só é liberado (`pg_advisory_unlock`) depois do último comando da fase, imediatamente antes de fechar a sessão.
- Nenhum comando de nível de cluster (`CREATE/DROP DATABASE`, `CREATE/DROP ROLE`, `COMMENT`, `pg_terminate_backend`) roda fora dessa sessão.
- Se o processo morrer, o servidor encerra a sessão e libera o lock automaticamente. Assim, um processo morto nunca deixa o lock preso. A recuperação seguinte só começa depois de obter o lock, o que garante que a sessão da execução anterior já terminou.

**Execução do `setup.sql` como `spike_owner`.** Uma sessão PostgreSQL fica presa a um banco, e a sessão administrativa está em `postgres`. Por isso o DDL dentro de `schoolflow_spike_rls` precisa de uma segunda conexão. Ela é **subordinada** à sessão administrativa: aberta só no passo 5, enquanto o lock está adquirido, e fechada antes de ele ser liberado. Não é uma alternância da conexão administrativa, que continua aberta e segurando o lock.
- **Decisão: login temporário como `spike_owner`, com a senha aleatória da execução.** Foi preferido a `SET ROLE` sobre uma sessão de superusuário porque:
  - o `setup.sql` roda com os privilégios efetivos de `spike_owner`, e não com os de superusuário;
  - um `RESET ROLE` dentro do script não devolve poderes de superusuário;
  - a prova demonstra que um dono sem `SUPERUSER` consegue montar todo o isolamento, como a ADR exige do papel de migrations (D7).
- A senha existe só em memória durante a execução, e o papel é removido no teardown. Ela é repassada aos testes que precisam do dono (AC-11, AC-13, braço A de D8) pelo `provide`/`inject` do Vitest, nunca por arquivo ou variável de ambiente. O mesmo vale para a senha de `spike_app`.
- **Privilégios necessários de `spike_owner`**, e nenhum além deles:
  - `LOGIN`;
  - ser dono de `schoolflow_spike_rls` (passo 2), o que dá `CONNECT`, `CREATE` (para criar o schema `app`) e, no PostgreSQL 15+, a posse do schema `public` via `pg_database_owner`;
  - ser dono dos objetos que cria, o que permite `ALTER TABLE ... ENABLE/FORCE ROW LEVEL SECURITY`, `CREATE POLICY`, `REVOKE ... FROM PUBLIC` e `GRANT ... TO spike_app` sobre eles.
  - Não precisa de `CREATEROLE`, `CREATEDB` nem `SUPERUSER`, porque os papéis e o banco são criados pela sessão administrativa.
- O `setup.sql` roda **numa única transação** nessa conexão. O DDL do PostgreSQL é transacional, então uma interrupção deixa o banco vazio ou completo, nunca pela metade. O script inclui `REVOKE ALL ON DATABASE schoolflow_spike_rls FROM PUBLIC` e `GRANT CONNECT ... TO spike_app`, para que outros papéis não se conectem ao banco da prova.
- Pressuposto a verificar na implementação: o `pg_hba.conf` da imagem `postgres:17-alpine` aceita autenticação por senha (`scram-sha-256`) para conexões TCP do host, para qualquer papel.

**Validação antes de qualquer operação destrutiva.** Um validador puro (sem I/O, testado isoladamente, AC-20) recebe a URL e retorna os parâmetros ou um erro. Ele exige:
- host em `localhost`, `127.0.0.1` ou `::1`;
- porta `5433` explícita, a do compose;
- banco da URL administrativa igual a `postgres`;
- banco-alvo igual à constante `schoolflow_spike_rls`, com comparação exata. O nome nunca vem de variável de ambiente;
- banco-alvo diferente do banco da URL administrativa e do banco de `DATABASE_URL`, quando esta existir; diferente também de `postgres`, `template0`, `template1` e `schoolflow`.

Já conectado, e antes de qualquer `DROP`, o setup confirma no servidor que `current_database()` é `postgres` e aplica a regra de propriedade descrita abaixo a cada objeto que pretende remover.

**Isolamento de papéis.**
- Os nomes `spike_owner` e `spike_app` são constantes e distintos dos papéis previstos na ADR (`schoolflow_owner`, `schoolflow_app`) e do `POSTGRES_USER` do compose.
- `spike_owner`: `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION`. É dono do schema `app`, das tabelas e da função, e aplica o `setup.sql`.
- `spike_app`: `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT NOREPLICATION`, sem `GRANT` de nenhum papel. Tem só `CONNECT` em `schoolflow_spike_rls`, `USAGE` nos schemas da prova, `EXECUTE` em `app.current_school_id()` e `SELECT, INSERT, UPDATE, DELETE` nas tabelas, sem `CREATE` em schema algum.
- Nenhum papel da prova recebe grant em objetos do banco `schoolflow`, nem é membro de papéis existentes. Nenhum papel existente é membro dos papéis da prova. O AC-20 verifica isso.
- As senhas vêm de `crypto.randomBytes` a cada execução e nunca são gravadas em disco. Isso atende à regra de zero segredos no repositório.

**Registro da execução: o papel-âncora.** O problema a resolver é a janela entre criar um recurso e marcá-lo. Se o processo morrer nessa janela, o recurso fica sem marcador e não pode ser distinguido de um objeto alheio. A solução usa duas propriedades do PostgreSQL:
- `CREATE ROLE` e `COMMENT ON ROLE` são transacionais: rodam juntos em `BEGIN ... COMMIT`, então um papel nunca existe sem o marcador;
- `CREATE DATABASE` não roda dentro de transação, mas `CREATE DATABASE ... OWNER <papel>` define o dono **no mesmo comando**: o banco já nasce pertencendo ao papel indicado.

Com isso, `spike_owner` passa a ser o **registro da execução** (a âncora). Ele é o primeiro recurso criado e o último removido. Seu comentário é `schoolflow:tenancy-rls-spike;run=<uuid>;started=<ISO-8601>`, gravado na mesma transação que o cria.

Ordem de criação:

```
 1. BEGIN; CREATE ROLE spike_owner ...; COMMENT ON ROLE spike_owner IS '<marcador;run;started>'; COMMIT;   (atômico)
 2. CREATE DATABASE schoolflow_spike_rls OWNER spike_owner;                                                (dono atômico)
 3. COMMENT ON DATABASE schoolflow_spike_rls IS '<marcador;run>';                                          (redundante, diagnóstico)
 4. BEGIN; CREATE ROLE spike_app ...; COMMENT ON ROLE spike_app IS '<marcador;run>'; COMMIT;               (atômico)
 5. conexão subordinada a schoolflow_spike_rls como spike_owner: BEGIN; setup.sql (inclui grants a spike_app); COMMIT; fecha a conexão
 6. pg_advisory_unlock; fecha a sessão administrativa
```

Todos os passos, menos o corpo do passo 5, rodam na sessão administrativa, com o lock adquirido desde antes da recuperação.

**Regra de propriedade, usada antes de qualquer remoção:**
- um **papel** `spike_owner`/`spike_app` pertence à prova se, e só se, o comentário começa com o marcador. Como papel e marcador nascem na mesma transação, não existe papel da prova sem marcador;
- o **banco** `schoolflow_spike_rls` pertence à prova se, e só se, o dono for `spike_owner` **e** `spike_owner` carregar o marcador. O comentário do banco é só diagnóstico, e sua ausência (interrupção entre os passos 2 e 3) não impede a recuperação;
- qualquer outra combinação (papel com o nome mas sem marcador, banco com outro dono) é objeto alheio: a prova **aborta sem remover nada** e informa o objeto encontrado.

**Recuperação e idempotência.** A rotina de limpeza roda no início do setup (recuperando execuções anteriores) e no teardown:
1. adquire `pg_advisory_lock` com uma chave constante da prova, na sessão administrativa, para serializar setup e teardown concorrentes. É um lock de sessão, não cria objeto algum e, no setup, continua adquirido durante a criação que segue a recuperação;
2. aplica a regra de propriedade aos três objetos e aborta se algum for alheio;
3. encerra conexões abertas ao banco-alvo (`pg_terminate_backend` filtrado por `datname = 'schoolflow_spike_rls'`);
4. remove o banco (`DROP DATABASE IF EXISTS`), depois `spike_app`, depois a âncora `spike_owner` (`DROP ROLE IF EXISTS`);
5. no teardown, libera o lock e fecha a sessão. No setup, segue para a criação com o lock ainda adquirido.

Cobertura por ponto de interrupção:

| Interrompido depois de | Estado deixado | Recuperação |
|---|---|---|
| nada criado | vazio | nada a fazer |
| passo 1 | âncora com marcador | remove a âncora |
| passo 2, antes do 3 | banco sem comentário, dono = âncora marcada | remove o banco pela regra de propriedade, depois a âncora |
| passo 3 ou 4 | banco e papéis marcados | remove tudo |
| durante o passo 5 | banco vazio (a transação do `setup.sql` não commitou) e papéis marcados | remove tudo |
| passo 5, ou durante os testes | tudo criado, talvez com conexões abertas | encerra conexões e remove tudo |

Isso garante: rodar a prova duas vezes seguidas funciona; uma execução interrompida em qualquer ponto, inclusive por `SIGKILL` (sem `finally`), é recuperada pela execução seguinte; teardown duas vezes não falha; o teardown roda mesmo quando o setup falhou no meio.

**Protocolo determinístico de interrupção (AC-21).** O setup aceita, só no código da prova, um ponto de pausa (`P1`, `P2`, `P4` ou `P5`). Ele é recebido como argumento do processo filho, nunca por variável de ambiente. O teste segue sempre a mesma sequência:

```
 pai (teste)                                    filho (child_process.fork, canal IPC)
   |  fork(setup, pauseAt = Pn)  ------------->   setup roda até o fim do passo de Pn (já commitado)
   |                                              envia { point: Pn, runId, adminPid } e fica bloqueado
   |  <-------------------------------------------  (aguardando uma mensagem que nunca vem)
   |  observador (sessão admin própria do pai) confere o catálogo esperado para Pn
   |  kill(filho, 'SIGKILL')
   |  aguarda o evento 'exit' com signal = 'SIGKILL'
   |  aguarda adminPid sumir de pg_stat_activity e o advisory lock sumir de pg_locks
   |  roda setup normal (recuperação + criação) e confere o estado completo
   |  roda teardown e confere o estado vazio
```

- O filho só sinaliza **depois** que o passo correspondente foi commitado. Assim, o que o pai observa é estado persistido, e não intenção.
- Cada espera tem timeout (por exemplo, 10 s). Estourar o timeout falha o teste, que nunca trava. Um `afterEach` mata o filho, se ainda vivo, e roda a recuperação.
- O observador do pai lê apenas catálogos (`pg_roles`, `pg_shdescription`, `pg_database`, `pg_locks`, `pg_stat_activity` e, para `P5`, `pg_namespace`, `pg_class`, `pg_proc` dentro do banco da prova). Ele não tenta obter o advisory lock, que está com o filho.

Estado esperado no catálogo, conferido antes do `SIGKILL`:

| Ponto | Após o passo | `spike_owner` | Banco `schoolflow_spike_rls` | `spike_app` | Dentro do banco | Advisory lock |
|---|---|---|---|---|---|---|
| P1 | 1 | existe, comentário com marcador e `run` do filho | não existe | não existe | n/a | adquirido pelo `adminPid` do filho |
| P2 | 2 (antes do 3) | idem | existe, `datdba` = `spike_owner`, **sem comentário** | não existe | vazio (sem schema `app`) | idem |
| P4 | 4 | idem | existe, com comentário de marcador e `run` | existe, com marcador e `run` | vazio (sem schema `app`) | idem |
| P5 | 5 (commit do `setup.sql`) | idem | idem | idem | schema `app`, função e tabelas com `relrowsecurity`/`relforcerowsecurity`; nenhuma sessão de `spike_owner` aberta | idem |

Após o `SIGKILL`, em todos os pontos: nenhuma sessão do `adminPid` em `pg_stat_activity` e nenhum advisory lock da chave da prova. A execução seguinte reporta a recuperação do `run` do filho, termina o setup no estado completo de `P5`, com um `run` novo, e o teardown deixa os três objetos inexistentes.

**Limite conhecido:** duas execuções simultâneas da prova contra o mesmo servidor não são suportadas. O advisory lock impede que setups e teardowns se intercalem, mas uma segunda execução recupera (e portanto remove) os recursos de uma primeira que ainda esteja rodando testes. O run id na âncora permite diagnosticar o caso.

*Alternativas:*
- Usar o banco `schoolflow` de desenvolvimento: polui o banco e mistura papéis.
- Reutilizar o `DATABASE_URL` como conexão administrativa: mistura a credencial da aplicação com operações destrutivas e foi descartado.
- Alterar o `docker-compose.yml` com um init script: muda infraestrutura compartilhada antes da decisão, e fica para a `database-foundation`.
- Testcontainers: o pedido exige a instância real do compose.

### D2. Fixtures mínimas com o padrão da ADR (D8), em SQL cru

O `setup.sql`, executado como `spike_owner`, cria:

- `spike_school(id uuid pk)`, tabela global, sem RLS, como na ADR (D2);
- `spike_class(id uuid, school_id uuid not null references spike_school, name text, primary key (id), unique (school_id, id))`, com índice `(school_id, name)`;
- `spike_student(id uuid pk, school_id uuid not null, class_id uuid not null, name text, foreign key (school_id, class_id) references spike_class(school_id, id))`;
- `spike_student_simple_fk`, igual a `spike_student` mas com FK simples `class_id -> spike_class(id)`. Serve só para demonstrar a lacuna que a FK composta fecha (AC-12);
- o schema `app`, de propriedade de `spike_owner`, e a função `app.current_school_id()`, com os mesmos nomes da ADR-002 (D8) e a forma definida em D12;
- para `spike_class`, `spike_student` e `spike_student_simple_fk`: `ENABLE` e `FORCE ROW LEVEL SECURITY` e a política `tenant_isolation` com `USING (school_id = app.current_school_id()) WITH CHECK (school_id = app.current_school_id())`;
- `spike_class_baseline`, cópia de `spike_class` **sem** RLS, usada só no baseline de performance (D8) e acessível só pelo dono.

O DDL é SQL cru, e não Prisma Migrate, porque o objetivo é exercitar exatamente o SQL de política que irá para dentro das migrations (ADR D8). Um schema Prisma separado (`test/spike/tenancy-rls/prisma/schema.prisma`, gerando em `apps/api/generated/spike-rls`) espelha essas tabelas, só para obter o cliente tipado. O `schema.prisma` de produção não é tocado.

### D3. Mecanismo candidato: transação interativa com o cliente transacional no AsyncLocalStorage

```
runInSchool(schoolId, fn):
  if schoolId ausente/inválido          -> erro antes de tocar o banco
  store = als.getStore()
  if store e store.schoolId == schoolId -> fn() reutiliza store.tx (junta-se)
  if store e store.schoolId != schoolId -> erro (troca de escola dentro da transação)
  senão:
    prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT set_config('app.school_id', ${schoolId}, true)`
      return als.run({ tx, schoolId, closed: false }, fn)   // marca closed no finally
    }, { timeout, maxWait })

db():
  store = als.getStore()
  if !store || store.closed -> erro "sem contexto de escola"
  return store.tx                        // nunca devolve o cliente raiz
```

- O valor é passado como parâmetro do tagged template (`$1`), nunca por interpolação de string.
- **Não se presume** que o `AsyncLocalStorage` propague o cliente transacional do Prisma: o `tx` é colocado na store **explicitamente**, e os testes AC-02 a AC-04 provam que as queries feitas via `db()` rodam na mesma transação e na mesma conexão.
- Os repositórios de teste não recebem cliente por parâmetro: chamam `db()`. Um segundo conjunto de testes usa um parâmetro `tx` explícito, para comparar ergonomia e garantias (D6).
- **Ciclo de vida da store:** só o `runInSchool` que abriu a transação encerra a store (`closed = true`), e ele o faz no fim da própria transação. Uma chamada aninhada da mesma escola reaproveita a store e o `tx` do chamador externo, mas nunca encerra a store nem invalida a transação externa. Quando ela retorna, o chamador externo continua usando `db()` na mesma transação (AC-16).

*Alternativas:* request-scoped providers e parâmetros explícitos como único mecanismo (rejeitados na ADR D4), e transação durante a requisição inteira (rejeitada na ADR D6).

### D4. Prova de "mesmo cliente transacional"

Cada operação dos testes de propagação também lê `pg_backend_pid()`, `txid_current()` e `current_setting('app.school_id', true)`. Dentro de um `runInSchool`, os três valores devem ser constantes. Como contraprova, uma query feita com o cliente **raiz** dentro do mesmo `runInSchool` deve mostrar outra transação e nenhuma escola, e portanto zero linhas. Isso demonstra o risco que o `db()` elimina.

### D5. Pool pequeno e determinismo

- Os testes de reutilização usam `max: 1`, para garantir que a transação seguinte pegue a mesma conexão física (mesmo `pg_backend_pid()`).
- Os testes de concorrência usam `max: 2`, com 3 escolas e pelo menos 60 transações simultâneas. Cada transação faz leitura, `pg_sleep` aleatório curto (0 a 20 ms) para forçar intercalação, e nova leitura. O teste também prova que houve reutilização: número de transações maior que o número de `pg_backend_pid()` distintos.
- A suíte de concorrência roda 20 iterações por execução, para expor intermitência.
- A forma de passar opções de pool ao `PrismaPg` (objeto `PoolConfig` ou instância de `pg.Pool`) é verificada na primeira tarefa e registrada.

### D6. Transações aninhadas e regra de compartilhamento

A investigação cobre, com resultado registrado:

1. se o cliente transacional (`tx`) expõe ou não `$transaction`;
2. `prisma.$transaction` raiz chamado dentro de um `runInSchool`: abre outra conexão, fica sem contexto e, com `max: 1`, esgota o `maxWait`. É o cenário de deadlock lógico;
3. `runInSchool` aninhado com a mesma escola: junta-se à transação externa, e um erro interno desfaz tudo;
4. `runInSchool` aninhado com outra escola: erro;
5. suporte a savepoints/transação aninhada real no Prisma 7.10.1. A hipótese é que não existe, e só uma confirmação muda isso.

**Regra proposta (a confirmar pelos testes):** uma operação de repositório nunca abre transação própria. Ela usa `db()`, e quem define a fronteira transacional é o chamador mais externo, via `runInSchool`. Uma chamada aninhada junta-se à transação existente, sem savepoints. O resultado de D6 entra na seção Findings.

**A chamada aninhada não é dona da transação.** Uma chamada aninhada da mesma escola não encerra a store, não faz commit nem rollback e não invalida a transação externa. Quando termina com sucesso, o chamador externo continua na mesma transação (mesmo `txid` e pid) e o commit externo persiste tudo. Quando falha, o efeito é o rollback total da transação externa (`NESTED_FAILURE`, F9), e nunca um encerramento parcial da store.

**Escape pela forma em lote de `$transaction`.** O tipo `TransactionClient` omite `$transaction`, mas o objeto `tx` o expõe em tempo de execução (F9). A forma em lote, `tx.$transaction([...])`, pode **escapar da transação interativa**: ela roda noutra conexão do pool, noutra transação, sem `app.school_id`. Com RLS, falha fechado, mas a operação sai da fronteira transacional e do contexto, e o detector de D11 não a vê, porque vigia o cliente raiz. A extensão em lote de D7 tem o mesmo efeito. A prova só **registra** esse comportamento em teste de observação. A implementação definitiva (`tenant-context`/`database-foundation`) deverá **bloqueá-lo**, por exemplo com `db()` devolvendo um `tx` que recuse `$transaction`, **ou impor uma restrição arquitetural verificável**: uma regra de lint ou um teste de arquitetura que falhe no CI quando `$transaction` for chamado fora do helper. Uma convenção apenas documentada não basta.

### D7. Extensão de query com transação em lote: só medição e comportamento

Para responder à ADR (D5), mede-se também uma extensão `$extends` em `$allOperations` que envolve cada operação em `$transaction([set_config, query])`. Investiga-se o que acontece quando ela é usada dentro de uma transação interativa. Não é implementada como alternativa de produção, a menos que os números e o comportamento justifiquem uma revisão da ADR.

### D8. Medição de custo do mecanismo completo

**O que se mede.** O benchmark compara o custo do **mecanismo completo** proposto na ADR com o de um baseline sem isolamento no banco. O mecanismo completo soma:
- RLS com a política;
- a transação interativa (`BEGIN`/`COMMIT` e idas e voltas extras);
- o `set_config` do contexto;
- o `AsyncLocalStorage`.

**Ele não mede o custo isolado do RLS.** A diferença entre A e B não pode ser atribuída só às políticas. Isolar o RLS exigiria um braço com transação e `set_config` sobre uma tabela sem RLS, que não faz parte desta prova; fica como pergunta em aberto, caso os números de B justifiquem investigar.

Mesmo banco, mesmo pool (`max: 5`), concorrência 10, 3 escolas com 1.000 turmas cada, pelo menos 2.000 operações por braço, após aquecimento:

| Braço | O que mede |
|---|---|
| A, baseline | `findMany` por `school_id` em `spike_class_baseline` (sem RLS, sem transação, sem contexto), cliente do dono. Representa a Opção 1 da ADR |
| B | mecanismo completo com 1 operação: `runInSchool` (transação + `set_config` + ALS) e 1 `findMany` em `spike_class` (RLS) |
| C | mecanismo completo com 3 operações (2 leituras e 1 escrita) na mesma transação, para ver a amortização do custo fixo |
| D | extensão em lote (D7): transação em lote + `set_config` + RLS, 1 operação |

São registrados p50, p95 e throughput por braço, além do `EXPLAIN (ANALYZE, BUFFERS)` de B. Esse plano é **só registrado**: com cerca de 33% das linhas por escola, o planner pode legitimamente preferir uma varredura sequencial, e nada é exigido sobre índice aqui. A elegibilidade do índice é coberta pelo AC-22 (D12). **A medição não é critério de aprovação binário.** Os números entram em Findings, rotulados como custo do mecanismo completo. Um custo de B maior que 2x o p95 de A, ou maior que +5 ms absolutos no p95, é sinal de alerta que deve ser discutido na revisão da ADR.

### D9. Isolamento da prova no projeto

- Os arquivos de teste usam a extensão `*.spike.ts`, incluída só por `vitest.config.spike.ts`, com `fileParallelism: false`, `globalSetup` e timeout ampliado. Não casam com `**/*.spec.ts` nem com `**/*.e2e-spec.ts`.
- O script `npm run test:spike` roda a prova. Ela fica fora de `npm test`, de `test:e2e` e do build (`tsconfig.build.json` já exclui `test`).
- O cliente gerado em `apps/api/generated/spike-rls` é adicionado ao `.gitignore` de `apps/api`.
- O código da prova permanece no repositório como evidência até a `database-foundation` produzir a suíte definitiva. A remoção fica registrada como tarefa daquela change.

### D10. Limitação conhecida: a configuração `app.school_id` é controlada pela aplicação

Configurações customizadas (GUCs `app.*`) podem ser definidas por qualquer sessão: o PostgreSQL não restringe quem chama `set_config` em uma GUC customizada. O RLS proposto, portanto, **confia na aplicação** para pôr o UUID correto em `app.school_id`. Essa é uma propriedade do desenho, e não um defeito a corrigir nesta prova.

**Fronteira de confiança.** `app.school_id` é uma configuração **confiável** da aplicação: o banco aceita o valor que a camada de contexto define, sem verificá-lo. A fronteira de confiança passa entre essa camada (`runInSchool`/`set_config`) e o restante do código. O RLS isola as queries **dado** um contexto correto. Ele **não** protege contra uma camada de contexto comprometida, nem contra uma que configure a escola errada. A escola certa tem de ser derivada no servidor, a partir do usuário autenticado e do seu vínculo, nunca do `tenantId` enviado pelo frontend (ADR-002), e garantida pela própria camada de contexto.

A prova torna isso explícito com testes que **devem passar** ao demonstrar a limitação (AC-18):
- dentro de `runInSchool(A)`, o código executa `set_config('app.school_id', <B>, true)` pelo próprio `tx` e passa a ler e escrever linhas de B;
- fora do helper, o papel de aplicação executa `set_config('app.school_id', <B>, false)`, em nível de sessão, e a configuração sobrevive ao fim da transação na mesma conexão física (com `max: 1`). É o risco de vazamento pelo pool que a ADR (D6) proíbe, e que só a disciplina do código evita.

Os testes ficam num bloco nomeado como limitação conhecida. A asserção é "o bypass funciona", com uma mensagem que remete a esta seção. Se um dia o bypass deixar de funcionar, o teste falha e obriga a revisar esta seção, em vez de passar em silêncio.

O que o RLS protege:
- filtro esquecido;
- SQL cru sem filtro;
- `UPDATE` que move uma linha para outra escola;
- referência cruzada (com a FK composta).

O que não protege:
- código da aplicação comprometido;
- SQL injection capaz de executar `set_config`;
- bug que defina a escola errada.

As mitigações (por exemplo, uma função `SECURITY DEFINER` que valide o vínculo, ou uma revisão de código e lint que proíbam `set_config` fora do helper) ficam como recomendação para a revisão da ADR, fora desta prova.

### D11. Detector de execução pelo cliente raiz sob concorrência

Para provar que operações concorrentes sob `AsyncLocalStorage` nunca caem no cliente Prisma raiz por acidente (AC-19), a prova combina três mecanismos:

1. **Cliente raiz vigiado.** O código de teste recebe o cliente raiz embrulhado num `Proxy` que só permite `$transaction` e `$disconnect`. Qualquer outro acesso (delegates de modelo, `$queryRaw`, `$executeRaw`) é registrado num contador e lança erro. O `tx` real que o Prisma entrega ao callback de `$transaction` não passa pelo `Proxy`.
2. **Assinatura transacional por operação.** Cada operação de repositório na carga concorrente retorna, junto com o resultado, `txid_current()` e `current_setting('app.school_id', true)`, obtidos via `db()` na mesma operação. Os dois valores devem ser iguais aos capturados no início do `runInSchool` correspondente.
3. **Controle negativo.** Um repositório deliberadamente defeituoso, que usa o cliente raiz, roda na mesma carga e **precisa** ser detectado pelo contador. Isso prova que o detector funciona e que o resultado "zero acessos" não é falso negativo.

A carga usa `max: 2`, 3 escolas e pelo menos 60 contextos concorrentes, cada um com várias operações. As operações intercalam `await` sequenciais, `Promise.all` aninhado, `setImmediate` e `pg_sleep` aleatório, e a carga roda 20 iterações por execução.

### D12. Função de contexto `app.current_school_id()`

Forma definida para a prova:

```sql
CREATE FUNCTION app.current_school_id() RETURNS uuid
  LANGUAGE sql
  STABLE
  SECURITY INVOKER
  AS $$ SELECT NULLIF(pg_catalog.current_setting('app.school_id', true), '')::uuid $$;

REVOKE ALL ON FUNCTION app.current_school_id() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.current_school_id() TO spike_app;
```

**Avaliação da volatilidade:**
- **`STABLE` é a escolha correta.** O valor não muda dentro de um mesmo comando, o que torna `school_id = app.current_school_id()` **elegível** como condição de índice (Index Cond).
- **O padrão `VOLATILE`**, que vale quando nada é declarado, em princípio obriga a avaliar a função linha a linha e tira a elegibilidade do predicado como Index Cond, deixando-o como `Filter`.
- **`IMMUTABLE` seria incorreto e perigoso.** Permitiria que o valor fosse resolvido no planejamento e reaproveitado em planos em cache (prepared statements), com risco de aplicar a escola de outra transação.
- **Ressalva a observar, sem presumir:** funções `LANGUAGE sql` simples podem ser *inlined* pelo planner, que passa a ver diretamente `NULLIF(current_setting(...), '')::uuid`. Dependendo das regras de inlining, a volatilidade declarada pode não mudar o plano. O AC-22 registra o que acontece de fato. A declaração `STABLE` continua obrigatória e verificada no catálogo, porque é ela que vale se a função deixar de ser inlined (por exemplo, se mudar de linguagem ou de corpo).

**Elegibilidade versus escolha do planner.** São perguntas diferentes, e a prova trata cada uma de um jeito:
- **Elegibilidade** (o índice *pode* ser usado com esse predicado?) é **afirmada** no AC-22, sob condições controladas;
- **Escolha efetiva** (o planner *decide* usar o índice com as configurações padrão?) depende de seletividade, estatísticas e custos. Ela é só **registrada** em Findings, e nenhum teste exige `Index Scan` com as configurações padrão.

**Condições controladas do teste de plano (AC-22):**
- **Dados:** dentro de uma transação do dono que termina em `ROLLBACK`, `spike_class` recebe pelo menos 50 escolas com pelo menos 200 turmas cada. A seletividade de uma escola fica em cerca de 2%. O volume de 3 escolas de D8 (cerca de 33% por escola) não serve para essa pergunta. Como o dono está sujeito ao `FORCE`, a carga define `app.school_id` escola a escola antes de inserir.
- **Estatísticas:** `ANALYZE spike_class` dentro da mesma transação, antes dos `EXPLAIN`. As estatísticas também são desfeitas pelo `ROLLBACK`.
- **Consulta:** `EXPLAIN (COSTS OFF)` de `SELECT ... FROM spike_class` sem filtro explícito, com `app.school_id` definido. O predicado vem só da política.
- **Elegibilidade:** `SET LOCAL enable_seqscan = off`, usado **exclusivamente neste teste**, local à transação, documentado no código e desfeito pelo `ROLLBACK`. Com `STABLE`, o plano deve conter uma varredura de índice (`Index Scan`, `Index Only Scan` ou `Bitmap Index Scan`) cujo Index Cond contém o predicado da política (a função ou sua expressão inlined).
- **Comparação `VOLATILE`:** na mesma transação, `ALTER FUNCTION app.current_school_id() VOLATILE` (desfeito pelo `ROLLBACK`), seguido do mesmo `EXPLAIN` com `enable_seqscan = off`. O plano é registrado em Findings **sem asserção**, por causa da ressalva de inlining.
- **Escolha efetiva:** o mesmo `EXPLAIN` com `enable_seqscan` no valor padrão, só registrado em Findings, com a seletividade.
- A verificação de catálogo (`pg_proc.provolatile = 's'`, `prosecdef = false`) é afirmada sempre. Nada disso vira braço de benchmark.

**Privilégios.**
- `EXECUTE` é revogado explicitamente de `PUBLIC` (o PostgreSQL concede por padrão) e concedido só a `spike_app`. `spike_owner` mantém o acesso por ser dono, o que é necessário para o efeito do `FORCE` (AC-13).
- **ACL explícita versus privilégio efetivo.** São verificações diferentes, e o AC-22 trata cada uma separadamente:
  - **ACL explícita** (`pg_proc.proacl` via `aclexplode`): o que está registrado. Depois do `REVOKE ... FROM PUBLIC`, a ACL deixa de ser nula e passa a conter a entrada **materializada do dono** (`spike_owner`, privilégio implícito de proprietário que o PostgreSQL grava ao criar a ACL) e a de `spike_app`. Nenhuma entrada com grantee `0` (`PUBLIC`).
  - **Privilégio efetivo** (`has_function_privilege`): o que o PostgreSQL de fato permite, considerando herança de papéis, a ACL e a propriedade. **Superusuários** têm privilégio efetivo sobre qualquer objeto, ignorando a ACL. Incluí-los numa checagem "nenhum outro papel pode executar" geraria falso positivo, então eles ficam excluídos da asserção e documentados como fora do modelo, porque a aplicação nunca usa superusuário (AC-14). O dono também tem privilégio efetivo por ser proprietário, independentemente da ACL.
- A função é `SECURITY INVOKER`, nunca `SECURITY DEFINER`. Ela usa `pg_catalog.current_setting` qualificado, para não depender do `search_path`.
- Sem `EXECUTE`, a avaliação da política falha com erro de permissão, o que também é fechado.

**Fail-closed preservado:** o `NULLIF(..., '')` e o `current_setting(..., true)` (sem erro quando a configuração não existe) mantêm a semântica de AC-09: nulo ou vazio resultam em zero linhas, e um valor que não é uuid gera erro.

### D13. Detector de tabelas sem isolamento

Uma consulta ao catálogo (`pg_class`, `pg_attribute`, `pg_namespace`) percorre todas as tabelas (`relkind` em `r` e `p`) dos schemas da prova e as classifica com **listas explícitas**, mantidas no código da prova:

| Lista | Tabelas | Tratamento |
|---|---|---|
| Globais permitidas | `spike_school` | Dispensadas de `school_id` e RLS (equivalem às tabelas globais da ADR, D2) |
| Exceções de benchmark | `spike_class_baseline` | Dispensadas de RLS. Existem só para o braço A de D8 e não são acessíveis a `spike_app` |
| Todas as demais | tabelas de negócio | Devem cumprir as quatro regras abaixo |

Regras para tabela de negócio, cada violação reportada com o motivo:
1. ter a coluna `school_id`;
2. `school_id` com `NOT NULL` (`attnotnull`);
3. `relrowsecurity = true`;
4. `relforcerowsecurity = true`.

Além disso, um nome presente numa lista explícita que não exista no catálogo também é reportado, para que a lista não envelheça em silêncio. Com o setup correto, o relatório é vazio. A prova cria tabelas temporárias de controle negativo, uma por regra, e cada uma deve aparecer com o motivo correto (AC-15).

### D14. Semântica dos testes Prisma sob RLS

Para uma linha que o RLS esconde (de outra escola, ou qualquer linha sem contexto), a política `USING` faz a linha não existir para a transação. As operações do Prisma reagem de formas diferentes, e os testes precisam afirmar a reação certa:

| Operação | Resultado esperado para linha de outra escola |
|---|---|
| `findUnique`/`findFirst` | `null` |
| `findMany`/`count` | sem a linha / contagem sem ela |
| `update`/`delete` (singulares) | **exceção `P2025`** (registro não encontrado). Não há contagem zero |
| `updateMany`/`deleteMany` (em lote) | **`{ count: 0 }`**, sem exceção |
| `$executeRaw` com `UPDATE`/`DELETE` | `0` linhas afetadas, sem exceção |
| `create` ou `$executeRaw INSERT` com `school_id` de outra escola | erro do PostgreSQL `42501` (`new row violates row-level security policy`) |
| `update` que muda `school_id` de uma linha visível para outra escola | erro `42501`, pelo `WITH CHECK` |
| inserção com FK composta para turma de outra escola | erro `23503` (violação de FK) |

Os testes afirmam o código SQLSTATE quando ele chega ao chamador. Para os erros do PostgreSQL, registram em Findings com que código e classe do Prisma eles aparecem, em vez de presumir um mapeamento (por exemplo, `P2003` para FK). Em todos os casos, o dono confirma depois que a linha de outra escola continua intacta.

### D15. Proposta de redação do R3 da ADR-002 (para revisão, não aplicada)

O D10 mostra que o R3 atual ("one bug in one layer must not be enough to leak data between schools") promete mais do que o mecanismo entrega: um bug na camada de contexto, a que define `app.school_id`, basta para expor outra escola. A ADR-002 **não é alterada nesta change**. A redação abaixo fica para o tech lead revisar, e só entra na ADR por decisão explícita dele.

Redação proposta, em inglês, como a ADR:

> **R3.** Defense in depth: a missing or wrong tenant filter in business code must not be enough to read or write another school's data. PostgreSQL Row-Level Security enforces isolation independently of query code: it covers forgotten filters, raw SQL without a filter, and writes incompatible with the policies (inserting or moving a row into another school). RLS does **not** protect against a compromised tenant-context layer, or one that sets the wrong school: the value of `app.school_id` is trusted. That layer must therefore be a single, small, reviewed and tested component (D5, D9).

Tradução para referência:

> **R3.** Defesa em profundidade: um filtro de escola ausente ou errado no código de negócio não deve bastar para ler ou escrever dados de outra escola. O RLS do PostgreSQL impõe o isolamento independentemente do código das queries: cobre filtros esquecidos, SQL cru sem filtro e escritas incompatíveis com as políticas (inserir uma linha em outra escola ou mover uma linha para ela). O RLS **não** protege contra uma camada de contexto comprometida, ou que defina a escola errada: o valor de `app.school_id` é confiável por definição. Por isso essa camada deve ser um componente único, pequeno, revisado e testado (D5, D9).

Trechos da ADR que precisariam acompanhar a nova redação, se aprovada:
- "Fails R3", na Opção 1: continua verdadeiro com a nova redação;
- a consequência positiva "Two independent barriers (application and database)": as barreiras são independentes para as queries, mas não para a definição do contexto;
- o "Each layer fails closed", na seção Decision: continua verdadeiro para contexto ausente, mas não para contexto errado.

## Critérios de aceite

Cada AC corresponde a pelo menos um teste automatizado. "Passa" significa passar em **3 execuções consecutivas e completas** de `npm run test:spike`, com a suíte de concorrência em 20 iterações por execução. Salvo indicação, todos os testes conectam como `spike_app`.

| AC | Comportamento crítico | Critério de aceite |
|---|---|---|
| AC-01 | Driver adapter real | O cliente da prova é instanciado com `PrismaPg` (`@prisma/adapter-pg@7.10.1`) e conecta ao PostgreSQL do compose. Um teste falha se o adapter ou a versão forem outros. |
| AC-02 | `set_config` em transação interativa | Dentro de `runInSchool(A)`, `current_setting('app.school_id', true)` retorna o id de A em todas as queries feitas via `db()`, e só as linhas de A são retornadas. |
| AC-03 | Mesmo cliente transacional | Dentro de um `runInSchool`, todas as queries via `db()` retornam o mesmo `pg_backend_pid()` e o mesmo `txid_current()`, e enxergam escritas ainda não commitadas da própria transação. |
| AC-04 | Propagação explícita, não presumida | O `tx` vem de `db()` após `await` sequenciais, `Promise.all`, `setTimeout`/`setImmediate` e um listener de `EventEmitter` registrado dentro do contexto. Para cada caso, o teste registra se a store chegou. Onde não chegar, `db()` **lança erro**, e nunca cai no cliente raiz. A contraprova mostra que o cliente raiz dentro do contexto roda em outra transação e lê zero linhas. |
| AC-05 | Store vazada após o fim da transação | Um callback que guarda a store e executa depois do commit recebe erro de `db()` (store fechada) ou do Prisma (transação encerrada). Nenhuma query roda fora da transação. |
| AC-06 | Commit | Após o commit de `runInSchool(A)` com `max: 1`, a transação seguinte na **mesma** conexão (mesmo `pg_backend_pid()`), sem contexto, vê `current_setting` vazio ou nulo e zero linhas. As escritas de A persistem. |
| AC-07 | Rollback | Um erro lançado dentro de `runInSchool(A)` desfaz as escritas. A transação seguinte na mesma conexão vê a configuração vazia e zero linhas. |
| AC-08 | Sem contexto | `runInSchool` com id ausente ou inválido lança erro **antes** de qualquer query. `db()` fora de contexto lança erro. Com o papel de aplicação e sem `set_config`: `SELECT` retorna zero linhas, `INSERT` é rejeitado pela política (`WITH CHECK`, `42501`), `UPDATE`/`DELETE` em SQL cru e `updateMany`/`deleteMany` afetam zero linhas, e `update`/`delete` singulares lançam `P2025` (D14). |
| AC-09 | Configuração vazia ou nula | Os três estados ("conexão nova", ou seja nulo; "após transação local", ou seja `''`; e `set_config(..., '', true)` explícito) resultam em zero linhas, **sem** erro de cast. Um valor que não é uuid gera erro, falhando fechado, e o teste documenta esse comportamento. |
| AC-10 | Pool pequeno e concorrência | Com `max: 2`, 3 escolas e pelo menos 60 transações concorrentes com intercalação forçada, nenhuma transação lê ou escreve linha de outra escola em nenhuma das iterações. O número de transações é maior que o de `pg_backend_pid()` distintos, o que prova a reutilização. |
| AC-11 | Matriz de RLS (Prisma e SQL cru) | Para `SELECT`, `INSERT`, `UPDATE` e `DELETE`, via API do Prisma (`findUnique`, `findMany`, `count`, `create`, `update`, `updateMany`, `delete`, `deleteMany`) **e** via `$queryRaw`/`$executeRaw`, no contexto de A, com os resultados de D14: (a) linhas de B nunca são lidas (`findUnique` retorna `null`); (b) `INSERT` com `school_id` de B é rejeitado com `42501`; (c) `update`/`delete` singulares em linha de B lançam `P2025`, `updateMany`/`deleteMany` retornam `{ count: 0 }` e `$executeRaw` retorna `0`, e o dono confirma que as linhas de B continuam intactas; (d) um `update` que move uma linha de A para B é rejeitado pelo `WITH CHECK` com `42501`. O código e a classe de erro do Prisma de cada caso ficam registrados em Findings. |
| AC-12 | FKs compostas | No contexto de A, inserir aluno com `class_id` de uma turma de B falha por violação da FK composta. Na tabela de FK simples, a mesma inserção é aceita: o teste registra a lacuna que a FK composta fecha. |
| AC-13 | `FORCE ROW LEVEL SECURITY` | Com o papel de aplicação, as garantias de AC-08 e AC-11 valem. Como `spike_owner` (dono), sem contexto, `SELECT` também retorna zero linhas, o que prova o efeito do `FORCE`. `pg_class.relrowsecurity` e `relforcerowsecurity` são verdadeiros nas três tabelas de negócio. |
| AC-14 | Papel de aplicação sem bypass | Para `spike_app`: `rolsuper`, `rolbypassrls`, `rolcreaterole`, `rolcreatedb` e `rolreplication` são falsos, e ele não é membro de nenhum papel (`pg_auth_members`). Falham com erro de permissão: `SET ROLE spike_owner`, `SET ROLE` para o superusuário do compose, `SET SESSION AUTHORIZATION`, `ALTER TABLE ... DISABLE/NO FORCE ROW LEVEL SECURITY`, `DROP POLICY`, `ALTER ROLE spike_app BYPASSRLS`, `CREATE TABLE`/`CREATE FUNCTION` em qualquer schema. `SET row_security = off` seguido de uma consulta sujeita à política resulta em erro, e não em leitura sem filtro. |
| AC-15 | Detecção de tabelas sem isolamento (D13) | Com as listas explícitas (globais: `spike_school`; benchmark: `spike_class_baseline`), o detector reporta lista vazia no setup correto. Cada controle negativo aparece com o motivo correto: tabela de negócio sem `school_id`; com `school_id` anulável; sem `relrowsecurity`; com RLS mas sem `relforcerowsecurity`. Um nome nas listas explícitas que não exista no catálogo também é reportado. |
| AC-16 | Transações aninhadas | Os cinco cenários de D6 têm o comportamento observado registrado em teste. A regra "repositório nunca abre transação, aninhamento junta-se, outra escola gera erro" é verificada por testes que passam. O cenário 2 (transação raiz dentro do contexto com `max: 1`) termina em erro de `maxWait` dentro do timeout do teste, e não trava a suíte. **A chamada aninhada não encerra a store nem invalida a transação externa (D3, D6):** depois de uma chamada aninhada da mesma escola que termina com sucesso, o chamador externo continua obtendo de `db()`, sem `CONTEXT_CLOSED`, o mesmo `tx` (mesmo `txid` e pid), executa novas operações, e o commit externo persiste as escritas de antes, de dentro e de depois da chamada aninhada. Depois de uma chamada aninhada que falha, a store também continua aberta até o fim do `runInSchool` externo, e o resultado é o rollback total (`NESTED_FAILURE`). O escape da forma em lote `tx.$transaction([...])` fica registrado em teste de observação (D6). |
| AC-17 | Medição do mecanismo completo | Os quatro braços de D8 rodam, e p50, p95, throughput e o `EXPLAIN (ANALYZE, BUFFERS)` de B ficam registrados em Findings, com a configuração da máquina e das versões. Os resultados são rotulados como custo do mecanismo completo (RLS + transação + `set_config` + ALS), e não como custo isolado do RLS. Nenhuma asserção é feita sobre o plano escolhido em B. |
| AC-18 | Limitação conhecida da GUC (D10) | Teste **esperado para passar**, em bloco identificado como limitação conhecida. (a) Dentro de `runInSchool(A)`, `set_config('app.school_id', <B>, true)` pelo `tx` faz a transação ler e escrever linhas de B. (b) Com `max: 1`, `set_config('app.school_id', <B>, false)` pelo papel de aplicação persiste na conexão após o fim da transação, e a transação seguinte sem contexto lê linhas de B. (c) As mensagens das asserções remetem a D10. Se o bypass deixar de funcionar, o teste falha e exige revisar D10. |
| AC-19 | Nunca pelo cliente raiz sob concorrência (D11) | Com `max: 2`, 3 escolas, pelo menos 60 contextos concorrentes com intercalação e 20 iterações: o contador do cliente raiz vigiado registra **zero** acessos vindos dos repositórios corretos; 100% das operações retornam `txid_current()` e `app.school_id` iguais aos do seu `runInSchool`; e o repositório defeituoso do controle negativo é detectado em todas as iterações. |
| AC-20 | Segurança do setup (D1) | (a) O validador puro rejeita, com erro específico, cada um destes casos, sem abrir conexão: `SPIKE_ADMIN_DATABASE_URL` ausente; host não local; porta diferente de 5433 ou omitida; banco administrativo diferente de `postgres`; banco-alvo igual ao banco administrativo, a `postgres`, a `template0`/`template1`, a `schoolflow` ou ao banco de `DATABASE_URL`. (b) Um objeto alheio pela regra de propriedade de D1 faz a prova abortar sem remover nada e preserva o objeto: papel `spike_owner` ou `spike_app` sem marcador; banco `schoolflow_spike_rls` cujo dono não é `spike_owner`; banco cujo dono é `spike_owner` mas `spike_owner` não tem marcador. (c) Rodar setup duas vezes e teardown duas vezes termina sem erro e no mesmo estado final. (d) `spike_owner` e `spike_app` não são membros de nenhum papel, nenhum papel é membro deles, e eles não têm grants em objetos do banco `schoolflow`. (e) A conexão administrativa está fechada quando o primeiro teste roda. |
| AC-21 | Recuperação de setup interrompido (D1) | Para cada ponto `P1`, `P2`, `P4` e `P5`, seguindo o protocolo determinístico de D1: (a) o filho sinaliza ao pai, por IPC, que alcançou o ponto depois do commit do passo; (b) antes do `SIGKILL`, o pai confere no catálogo **exatamente** o estado esperado da tabela de D1 para aquele ponto, inclusive o advisory lock adquirido pelo `adminPid` do filho e, em `P2`, o banco com dono = âncora e sem comentário; (c) depois do `SIGKILL`, o pai confirma `exit` com sinal `SIGKILL`, ausência do `adminPid` em `pg_stat_activity` e do advisory lock em `pg_locks`; (d) o setup seguinte reporta a recuperação do `run` do filho e termina no estado completo de `P5` com um `run` novo; (e) o teardown deixa `schoolflow_spike_rls`, `spike_owner` e `spike_app` inexistentes. Toda espera tem timeout e falha em vez de travar. Um papel da prova nunca é observado sem marcador. |
| AC-22 | Função de contexto (D12) | (a) `pg_proc` mostra `app.current_school_id()` com `provolatile = 's'` (`STABLE`) e `prosecdef = false`. (b) **ACL explícita versus privilégio efetivo (D12).** (b1) **ACL explícita:** `proacl` não é nula, e `aclexplode(proacl)` com `privilege_type = 'EXECUTE'` tem exatamente os grantees `spike_owner` (entrada materializada do dono) e `spike_app`, sem o grantee `0` (`PUBLIC`). (b2) **Privilégio efetivo:** `has_function_privilege(..., 'EXECUTE')` é verdadeiro para `spike_app` e para `spike_owner`, e falso para todo papel de `pg_roles` que não seja superusuário (`rolsuper = false`) nem `spike_owner`/`spike_app`, inclusive os papéis predefinidos `pg_*`. Os superusuários ficam fora da asserção, porque têm privilégio efetivo por definição, e o teste registra quantos foram excluídos. Uma asserção de privilégio efetivo nunca usa a ACL como prova, e vice-versa. (c) **Elegibilidade**: nas condições controladas de D12 (pelo menos 50 escolas × 200 turmas, `ANALYZE`, `SET LOCAL enable_seqscan = off` só neste teste, tudo desfeito por `ROLLBACK`), o plano com a função `STABLE` contém uma varredura de índice cujo Index Cond contém o predicado da política. (d) **Sem asserção**: o plano com `ALTER FUNCTION ... VOLATILE` e o plano com `enable_seqscan` padrão (escolha efetiva do planner) ficam registrados em Findings, com a seletividade e a observação sobre inlining. (e) A semântica fail-closed de AC-09 continua valendo. Nenhum teste exige `Index Scan` com as configurações padrão. |

## Risks / Trade-offs

- **[O app pode definir qualquer escola]**: limitação conhecida de GUCs controladas pela aplicação (D10). O RLS confia no valor de `app.school_id`. → Documentada e demonstrada pelo AC-18, como comportamento esperado. Registrar na revisão da ADR, com as mitigações candidatas de D10 fora desta prova.
- **[O R3 da ADR promete mais do que o mecanismo entrega]**: um erro na camada de contexto basta para expor outra escola. → Redação revisada proposta em D15, para decisão do tech lead. A ADR não é alterada nesta change.
- **[Operação destrutiva no banco errado]**: a prova cria e remove bancos e papéis com um usuário administrativo. → Conexão dedicada, validador puro de host, porta e nomes, nome-alvo constante, regra de propriedade baseada no papel-âncora para qualquer `DROP` e limpeza idempotente (D1, AC-20).
- **[Interrupção entre criar e marcar um recurso]**: → Papéis criados e marcados na mesma transação, banco criado já com dono = âncora, e `setup.sql` numa única transação. A recuperação reconhece o banco pelo dono, mesmo sem comentário. O AC-21 prova cada ponto com sinalização por IPC e conferência de catálogo antes do `SIGKILL` (D1).
- **[Execuções simultâneas da prova]**: uma segunda execução recupera os recursos de uma primeira ainda ativa. → Não suportado. O advisory lock serializa setup e teardown, e o run id na âncora permite diagnosticar o caso.
- **[Função de contexto com volatilidade errada]**: `VOLATILE` pode tirar a elegibilidade do índice, e `IMMUTABLE` arrisca reaproveitar a escola em planos em cache. → `STABLE`, verificada no catálogo, com elegibilidade afirmada sob condições controladas e escolha efetiva do planner só registrada (D12, AC-22).
- **[Atribuir ao RLS o custo do mecanismo inteiro]**: → O benchmark é rotulado como custo do mecanismo completo (D8, AC-17).
- **[Propagação do `AsyncLocalStorage` varia por tipo de callback]**: alguns caminhos (emitters registrados fora do contexto, pools de terceiros) perdem a store. → O AC-04 exige falha fechada e registra os caminhos que não propagam.
- **[Escape da transação pela forma em lote de `$transaction`]**: `tx.$transaction([...])` e a extensão em lote de D7 rodam fora da transação interativa, sem contexto (F9). O RLS faz a operação falhar fechado, mas ela sai da fronteira transacional. → Registrado em teste de observação (D6, AC-16). A implementação definitiva deve bloquear o método ou impor uma restrição arquitetural verificável no CI (D6).
- **[Deadlock lógico com pool pequeno]**: uma transação raiz aberta dentro do contexto espera uma conexão que nunca vem. → O AC-16 transforma isso em regra e em teste. A `tenant-context` deve impedir o acesso ao cliente raiz nos módulos de negócio (ADR D9).
- **[Medição local não é capacidade de produção]**: → Usar os números só como comparação relativa entre braços.
- **[Flakiness em concorrência]**: → 20 iterações por execução e 3 execuções consecutivas, com `pg_sleep` para forçar intercalação.
- **[Testes de plano frágeis]**: exigir uma escolha específica do planner quebraria com dados ou versão diferentes. → Só a elegibilidade é afirmada, com dados, `ANALYZE` e `enable_seqscan = off` controlados e locais ao teste; a escolha efetiva é só registrada (D12, AC-22).
- **[Duas conexões no setup]**: o DDL no banco da prova exige uma conexão própria. → Ela é subordinada à sessão administrativa, que segura o advisory lock do começo ao fim e não é trocada nem reaberta (D1).

## Migration Plan

Não se aplica: nada é implantado. O rollback consiste em remover `apps/api/test/spike/tenancy-rls/`, `vitest.config.spike.ts`, o script `test:spike`, a linha do `.gitignore`, a variável `SPIKE_ADMIN_DATABASE_URL` do `.env.example` e as três devDependencies. O banco e os papéis já são removidos a cada execução.

## Open Questions

- A forma final do acesso a dados (`db()` via `AsyncLocalStorage` ou parâmetro `tx` explícito nos repositórios) é escolhida na `tenant-context`, com base nos Findings de AC-04 e AC-16.
- O comportamento das políticas de RLS com Prisma Migrate (`migrate dev --create-only`, `migrate diff`, drift) fica para a `database-foundation` (pergunta 10 da ADR).
- O custo isolado do RLS (sem transação nem `set_config`) não é medido. Fica para investigar só se o custo do mecanismo completo (D8) ultrapassar o limiar de alerta.
- Mecanismo de bloqueio do escape de `tx.$transaction([...])` (D6): `tx` restrito devolvido por `db()`, regra de lint ou teste de arquitetura. A escolha fica para a `tenant-context`, mas uma das formas verificáveis é obrigatória.
- PgBouncer em modo transaction não é testado. O `set_config` local é compatível em teoria, mas fica como verificação futura caso se adote um pooler externo.

## Findings

### F1. Pool do `PrismaPg` (tarefa 1.2)

- A assinatura em `@prisma/adapter-pg@7.10.1` é `new PrismaPg(poolOrConfig: pg.Pool | pg.PoolConfig | string, options?)`. As opções incluem `schema`, `disposeExternalPool` (padrão `false`), `onPoolError` e `onConnectionError`.
- A prova usa uma **instância externa de `pg.Pool`**, o que permite controlar `max` e inspecionar o pool (`totalCount`) nos testes. Fechar o pool é responsabilidade da prova.
- Verificado com um script descartável fora do repositório: `new pg.Pool({ max: 1 })` + `PrismaPg(pool)` + `PrismaClient({ adapter })`. Duas queries seguidas retornaram o mesmo `pg_backend_pid()`, com `pool.options.max = 1` e `totalCount = 1`.
- O cliente gerado pelo `prisma-client` é TypeScript com imports `.js`. Ele roda via Vite/Vitest, mas não diretamente com o `node --experimental-strip-types`.

### F2. Setup, sessão administrativa e `pg_hba` (tarefas 2.1 a 2.3)

- O pressuposto do `pg_hba.conf` foi confirmado. A imagem `postgres:17-alpine` termina com `host all all all scram-sha-256`, e `password_encryption = scram-sha-256`. As conexões do host chegam pelo gateway do Docker e caem nessa regra, então o login de `spike_owner` e `spike_app` exige a senha aleatória da execução. As regras `trust` valem só para `127.0.0.1`/`::1` *dentro* do container, e não se aplicam à prova.
- O `setup.sql` rodou como `spike_owner` (sem `SUPERUSER`, `CREATEDB` nem `CREATEROLE`), com sucesso.
- Um teste com observador por checkpoint mostrou o advisory lock adquirido pelo mesmo `pg_backend_pid()` da sessão administrativa em `P1`, `P2`, `P4` e `P5`, e liberado ao fim do setup.
- O setup recusa rodar sem `SPIKE_ADMIN_DATABASE_URL` (`SpikeSafetyError`), mesmo com `DATABASE_URL` definido.
- Desvio de implementação: o validador verifica "alvo protegido" e "alvo igual ao banco administrativo" antes de "alvo diferente da constante", para que cada caso do AC-20 (a) produza o erro específico.

### F3. Ciclo de vida, recuperação e função de contexto (tarefas 2.4 e 2.5)

- **AC-20 (c) a (e) e AC-21:** passaram em 3 execuções consecutivas. Os quatro pontos (`P1`, `P2`, `P4`, `P5`) seguiram o protocolo: sinal por IPC depois do commit, catálogo conferido antes do `SIGKILL`, sessão e lock liberados pelo servidor, setup seguinte reportando o `run` do filho e teardown vazio. Depois de `npm run test:spike`, `psql` não encontra `schoolflow_spike_rls`, `spike_owner`, `spike_app` nem a fixture `spike_foreign_fixture`.
- **Como o filho roda TypeScript:** o filho do AC-21 é o próprio `admin.ts`, executado pelo Node 24 com type stripping nativo e um hook de resolução de 20 linhas (`ts-resolve-hook.mjs`) que mapeia imports relativos `.js` para `.ts`. Não foi preciso adicionar `tsx` nem outra dependência. Os módulos usados pelo filho (`safety.ts`, `admin.ts`) são TypeScript "apagável".
- **Testes de ciclo de vida e os outros arquivos:** depois de recriar ou remover o ambiente, os testes de ciclo de vida o restauram com as mesmas senhas fornecidas pelo `globalSetup` (`restoreSpikeEnvironment`). Os arquivos seguintes continuam funcionando em qualquer ordem.
- **AC-22, planos registrados** (50 escolas × 200 turmas, cerca de 2% por escola, `ANALYZE` na transação):
  - **escolha efetiva (padrão, `STABLE`):** `Bitmap Heap Scan on spike_class` → `Bitmap Index Scan on spike_class_school_id_id_key`, com `Index Cond: (school_id = (NULLIF(current_setting('app.school_id'::text, true), ''::text))::uuid)`;
  - **`STABLE` com `enable_seqscan = off`:** plano idêntico, e a elegibilidade foi afirmada;
  - **`VOLATILE` com `enable_seqscan = off`:** plano **idêntico**. A ressalva de D12 se confirmou: a função `LANGUAGE sql` é *inlined* (o plano mostra a expressão `NULLIF(current_setting(...))`, e não o nome da função). Como o corpo é estável, a volatilidade declarada não altera o plano nesta forma. A declaração `STABLE` continua obrigatória e verificada no catálogo, porque é ela que vale se a função deixar de ser inlined.
  - O índice escolhido foi o `UNIQUE (school_id, id)`, e não o `(school_id, name)`. Qualquer índice que comece por `school_id` serve à política.

### F4. Helper de contexto e propagação da store (tarefas 3.1 a 3.3)

- **Helper (`context.ts`):** `createSchoolContext(root)` devolve `runInSchool`/`db()` exatamente como em D3. O id é validado (ausente ou não-uuid) antes de qualquer query. `set_config('app.school_id', ${schoolId}, true)` é parametrizado pelo tagged template. A store `{ tx, schoolId, closed }` é colocada explicitamente com `als.run` dentro do callback de `$transaction`, e `closed` vira `true` no `finally`. A junção da mesma escola e o erro de troca de escola (D6) já estão no helper, porque D3 os define.
- **AC-01:** `@prisma/adapter-pg` 7.10.1, `Prisma.prismaVersion.client` 7.10.1, `adapter instanceof PrismaPg`, `adapterName = '@prisma/adapter-pg'`, servidor `PostgreSQL 17.x`, `current_user = spike_app`.
- **AC-03:** pid e `txid_current()` constantes entre leitura, `create` e `findUnique` via `db()`. A linha criada é visível dentro da transação e invisível para outra conexão no contexto da mesma escola até o commit.
- **AC-04, caminho a caminho** (todos executados dentro de `runInSchool`, salvo indicação):

  | Caminho | A store chegou? |
  |---|---|
  | `await` sequenciais | sim, mesmo pid e txid |
  | `Promise.all` (inclusive aninhado) | sim |
  | `setTimeout` | sim |
  | `setImmediate` | sim |
  | listener de `EventEmitter` registrado e emitido dentro do contexto | sim |
  | listener registrado dentro do contexto, mas **emitido de fora** | **não**: `db()` lança `NO_CONTEXT` |

  Conclusão: o `AsyncLocalStorage` segue a cadeia de **quem chama**, e não a de quem registrou o callback. Um `EventEmitter` comum executa o listener no contexto de quem emite. É por isso que `db()` precisa falhar fechado, e não cair no cliente raiz.
- **Contraprova (D4):** o cliente raiz dentro de `runInSchool` roda em **outra** transação, com `app.school_id` nulo, e lê 0 linhas, enquanto `db()` lê as linhas da escola.
- **AC-05:** um callback agendado dentro do contexto e executado depois do commit recebe `CONTEXT_CLOSED` de `db()`. O `tx` guardado e usado depois do commit é recusado pelo próprio Prisma com `PrismaClientKnownRequestError` **`P2028`** ("Transaction already closed: A query cannot be executed on a committed transaction"). O dono confirma que nenhuma linha foi escrita.

### F5. `db()` versus parâmetro `tx` explícito (tarefa 3.4)

As duas variantes passam nos mesmos cenários de AC-02 e AC-03: mesmo pid, mesmo txid, `app.school_id` constante, leitura da própria escrita não commitada e id inválido rejeitado antes de qualquer query. A diferença está no que é garantido **pela construção**:

| Aspecto | `db()` no ALS | parâmetro `tx` explícito |
|---|---|---|
| Assinatura dos repositórios | sem cliente; chamam `db()` | todo método recebe `tx`, propagado por todas as camadas |
| Chamada fora de contexto | erro (`NO_CONTEXT`/`CONTEXT_CLOSED`) | sem erro: o tipo aceita o cliente raiz (`PrismaClient` é atribuível a `TransactionClient`), e a consulta lê zero linhas em silêncio (teste "a garantia depende do chamador") |
| Callback emitido fora do contexto | erro fechado (F4) | o `tx` capturado é usado normalmente enquanto a transação estiver aberta; depois, `P2028` |
| Rastreabilidade | implícita, depende do ALS | explícita no código e no tipo |
| Junção a transação existente (D6) | automática no helper | responsabilidade do chamador |

Leitura: o parâmetro explícito é mais legível, mas não impede o erro que a ADR quer evitar (usar o cliente errado). Com RLS, esse erro falha fechado em zero linhas, mas **silenciosamente**. `db()` transforma o mesmo erro em exceção. A recomendação para a revisão da ADR é manter `db()` como caminho padrão e, se o parâmetro explícito for adotado em algum ponto, tipá-lo com um tipo nominal que o cliente raiz não satisfaça.

### F6. Detector do cliente raiz sob concorrência (tarefa 3.5)

- **Controle negativo:** um repositório que usa o cliente raiz vigiado é contado (`spike_class`) e recusado com `WatchedRootError`. O `$transaction` permitido, usado pelo próprio `runInSchool`, não conta.
- **Carga do AC-19:** `max: 2`, 3 escolas, 60 contextos concorrentes por iteração e 20 iterações. Cada contexto executa 6 operações intercaladas por `await` sequencial, `Promise.all` aninhado, `setImmediate` e `pg_sleep` aleatório de 0 a 20 ms. Resultado: **7.200 operações** com `txid_current()` e `app.school_id` iguais aos do seu `runInSchool` (100%) e **zero** acessos ao cliente raiz vindos dos repositórios corretos. Os 3 repositórios defeituosos sorteados por iteração foram detectados nas 20 iterações (60 de 60). Os 60 contextos de cada iteração tiveram 60 `txid` distintos.
- **Detalhe de implementação:** o `Proxy` precisa devolver `$transaction` ligado ao alvo real (`bind(target)`). Assim os acessos internos do Prisma ao próprio cliente não passam pelo `Proxy` nem geram falso positivo. Os acessos por símbolo (inspeção) são ignorados.
- **Tempo:** a carga leva cerca de 49 s, dominada pelo `pg_sleep` serializado em 2 conexões.

### F7. Ciclo de vida da transação e do pool (tarefas 4.1 a 4.3)

- **AC-06/AC-07 (`max: 1`):** depois do commit, e também depois do rollback provocado por exceção, a transação seguinte roda **no mesmo `pg_backend_pid()`**, vê `app.school_id` vazio e conta 0 linhas. O commit persiste a escrita e o rollback a desfaz (conferido pelo dono).
- **AC-09:** os três estados resultam em 0 linhas sem erro de cast: conexão nova (`current_setting` = `NULL`); depois de uma transação local, mesma conexão (`''`, porque a GUC customizada continua definida, mas vazia); e `set_config(..., '', true)` explícito (`''`). O `NULLIF` de D12 é o que evita o erro de cast no estado `''`. Um valor que não é uuid falha fechado: SQLSTATE **`22P02`**, que via Prisma (`count`) chega como `PrismaClientKnownRequestError` **`P2007`**, e via `$queryRaw` como **`P2010`**.
- **AC-08:** id ausente, `null`, `''`, não-uuid ou com tentativa de injeção é rejeitado pelo helper (`MISSING_SCHOOL`/`INVALID_SCHOOL`) **sem abrir conexão** (`pool.totalCount = 0`). `db()` fora de contexto lança `NO_CONTEXT`. Com `spike_app` e sem `set_config`:

  | Operação | Resultado observado |
  |---|---|
  | `findMany` / `$queryRaw SELECT` | `[]` |
  | `create` | `PrismaClientKnownRequestError` **`P2039`**, SQLSTATE `42501` |
  | `$executeRaw INSERT` | `PrismaClientKnownRequestError` **`P2010`**, SQLSTATE `42501` |
  | `$executeRaw UPDATE` / `DELETE` | `0` |
  | `updateMany` / `deleteMany` | `{ count: 0 }` |
  | `update` / `delete` singulares | `PrismaClientKnownRequestError` **`P2025`** |

  O SQLSTATE é lido de `meta.driverAdapterError.cause.originalCode` (o `DriverAdapterError` do `@prisma/adapter-pg`). O código do Prisma varia com a API: `P2039` para `create`, `P2010` para raw, `P2007` para o cast em `count`. Por isso os testes afirmam o SQLSTATE, e não um código Prisma presumido.
- **AC-10:** 20 iterações × 60 transações concorrentes (3 escolas, `max: 2`, leitura, escrita, `pg_sleep` de 0 a 20 ms e nova leitura): **1.200 transações em 2 pids**, nenhuma leitura cruzada, e a contagem por escola, feita pelo dono, igual às turmas semeadas mais as escritas da própria escola. Cerca de 11 s.
- **Estabilidade:** `npm run test:spike` completo passou em 3 execuções consecutivas (12 arquivos, 79 testes cada).

### F8. RLS, FORCE, chaves compostas e limitação conhecida (tarefas 5.1 a 5.4)

- **AC-11, no contexto de A, com `spike_app`.** Cada caso com erro roda na sua própria transação, porque um erro do PostgreSQL aborta a transação inteira:

  | Caso | Resultado observado | Classe / código Prisma | SQLSTATE |
  |---|---|---|---|
  | `findUnique`/`findFirst` de linha de B | `null` | — | — |
  | `findMany` por ids de B, `count` por `school_id` de B, `$queryRaw` | `[]` / `0` / `[]` | — | — |
  | `create` com `school_id` de B | erro | `PrismaClientKnownRequestError` `P2039` | `42501` |
  | `$executeRaw INSERT` com B | erro | `PrismaClientKnownRequestError` `P2010` | `42501` |
  | `update` singular em linha de B | erro | `PrismaClientKnownRequestError` `P2025` | — |
  | `delete` singular em linha de B | erro | `PrismaClientKnownRequestError` `P2025` | — |
  | `updateMany`/`deleteMany` em B | `{ count: 0 }` | — | — |
  | `$executeRaw UPDATE`/`DELETE` em B | `0` | — | — |
  | `update` que move linha de A para B | erro (`WITH CHECK`) | `PrismaClientKnownRequestError` `P2039` | `42501` |
  | `$executeRaw UPDATE` que move para B | erro | `PrismaClientKnownRequestError` `P2010` | `42501` |

  Depois de cada caso, o dono confirma que as linhas de B continuam intactas (mesmo número e nomes originais). O controle positivo (`create`/`update`/`delete` em linhas de A) funciona.
- **AC-13:** o dono, sem contexto, lê 0 linhas em `spike_class`, `spike_student` e `spike_student_simple_fk`, mesmo havendo linhas (vistas por ele com contexto), por efeito do `FORCE`. `relrowsecurity` e `relforcerowsecurity` são verdadeiros nas três tabelas. AC-08 e AC-11 rodam com `current_user = spike_app`.
- **AC-12:** o aluno de A com turma de B falha pela FK composta: `PrismaClientKnownRequestError` **`P2003`**, SQLSTATE `23503`. Na tabela de FK simples, a mesma inserção é **aceita**. A verificação de integridade referencial do PostgreSQL não aplica RLS à tabela referenciada, então uma FK simples aceita um `class_id` que a própria transação não consegue ler. É essa a lacuna que a FK composta `(school_id, class_id)` fecha. O controle positivo (aluno e turma de A) passa.
- **AC-18 (limitação conhecida, D10), passando como esperado:** (a) dentro de `runInSchool(A)`, `set_config('app.school_id', <B>, true)` pelo próprio `tx` faz a transação ler as linhas de B e gravar uma linha em B (confirmada pelo dono); (b) com `max: 1`, `set_config(<B>, false)` executado fora de transação persiste na conexão, e a transação seguinte, sem contexto e no mesmo pid, vê `app.school_id = B` e lê as linhas de B. As mensagens das asserções remetem a D10. O teste descarta o pool contaminado no `finally`.

### F9. Transações aninhadas (tarefas 6.1 e 6.2)

Comportamento observado dos cinco cenários de D6 (Prisma 7.10.1 com `@prisma/adapter-pg`):

1. **O `tx` expõe `$transaction`.** O tipo `TransactionClient` o omite (`ITXClientDenyList`), mas em tempo de execução ele existe, com duas formas de comportamento muito diferentes:
   - **callback** (`tx.$transaction(async inner => ...)`): reusa a mesma transação (mesmo pid e txid) e se comporta como savepoint (cenário 5);
   - **lote** (`tx.$transaction([op1, op2])`): **escapa da transação**. Roda noutra conexão do pool e noutra transação, **sem `app.school_id`**. Com RLS, falha fechado (zero linhas; escrita seria rejeitada), mas a operação deixa de pertencer à fronteira transacional e ao contexto. É um caminho que o `db()` não bloqueia, e que o detector de D11 também não vê, porque ele vigia o cliente raiz e não o `tx`.
2. **`$transaction` raiz dentro do contexto com `max: 1`:** termina em `PrismaClientKnownRequestError` **`P2028`** (não conseguiu iniciar a transação dentro do `maxWait`) em cerca de 1 s com `maxWait: 1000`, sem travar a suíte. É o deadlock lógico previsto.
3. **`runInSchool` aninhado com a mesma escola:** junta-se à transação externa (mesmo pid e txid).
4. **`runInSchool` aninhado com outra escola:** `SCHOOL_SWITCH`, e a transação externa é desfeita.
5. **Savepoints: a hipótese de D6 foi refutada.** O Prisma 7.10.1 implementa a forma callback aninhada como savepoint: um erro no trecho interno desfaz só esse trecho, e a transação externa continua e faz commit do resto. `SAVEPOINT`/`ROLLBACK TO SAVEPOINT` por `$executeRaw` também funciona.

**Regra de D6 implementada (AC-16):** o repositório nunca abre transação (usa `db()`); um `runInSchool` aninhado da mesma escola junta-se, sem savepoint; outra escola gera erro. Para garantir o **rollback total** mesmo quando o chamador externo captura o erro do trecho interno, o helper marca a store (`nestedFailed`) e, ao fim do `runInSchool` externo, lança `NESTED_FAILURE`, o que desfaz tudo. Sem essa marcação, o teste "falha interna capturada" faria commit da escrita externa. Os testes cobrem: junção com mesma transação, rollback total com erro não capturado, rollback total com erro capturado (`NESTED_FAILURE`) e outra escola com erro.

**Para a revisão da ADR:**
- a existência de savepoints reais abre uma alternativa à regra "junta-se sem savepoint". A regra proposta continua mais simples e previsível (tudo ou nada), mas a escolha deve ser explícita;
- a forma em lote de `$transaction` sobre o `tx` deve ser proibida, por lint ou com `db()` devolvendo um `Proxy` do `tx` que recuse `$transaction`. Isso fica como mitigação candidata, fora desta prova.

### F10. Medição do custo do mecanismo completo (tarefas 7.1 e 7.2)

> **Rótulo:** custo do **mecanismo completo** (RLS + transação interativa + `set_config` + `AsyncLocalStorage`) contra um baseline **sem isolamento no banco**. Não é o custo isolado do RLS (D8).

**Configuração:** pool `max: 5`, concorrência 10, 3 escolas × 1.000 turmas (cerca de 33% por escola), 200 operações de aquecimento e 2.000 operações medidas por braço. `findMany` por `school_id` selecionando `id` e `name` (1.000 linhas por operação). `ANALYZE` antes da medição.

**Ambiente:** Node v24.21.0; PostgreSQL 17.12 (Docker Compose do projeto, porta 5433, mesma máquina); `@prisma/client` e `prisma` 7.10.1; `@prisma/adapter-pg` 7.10.1; `pg` 8.23.1. Intel Core i5-1235U (12 CPUs lógicas), 7 GB de RAM, Linux 6.4.13, com outras cargas de desktop ativas. Os números são de uma máquina de desenvolvimento e servem só para comparar os braços entre si.

Três execuções (p50 / p95 em ms; throughput em op/s):

| Braço | Execução 1 | Execução 2 | Execução 3 |
|---|---|---|---|
| A, baseline (sem RLS, sem transação, dono) | 5,52 / 12,21 / 1.456 | 5,87 / 12,38 / 1.438 | 6,12 / 12,52 / 1.364 |
| B, mecanismo completo, 1 operação | 8,75 / 15,66 / 1.018 | 8,72 / 15,54 / 1.024 | 8,76 / 16,59 / 1.000 |
| C, mecanismo completo, 3 operações (2 leituras + 1 escrita) | 11,22 / 17,70 / 824 | 11,18 / 16,85 / 832 | 14,43 / 21,60 / 650 |
| D, extensão em lote (D7), 1 operação | 14,29 / 19,01 / 687 | 14,73 / 19,98 / 664 | 16,77 / 22,27 / 584 |

**Leitura:**
- **B contra A:** cerca de +3 ms no p50, +3,3 a +4,1 ms no p95 e cerca de 30% menos throughput. Isso fica **abaixo do limiar de alerta de D8** (p95 de B > 2× p95 de A, ou > +5 ms) nas três execuções. O custo vem principalmente das idas e voltas extras (`BEGIN`, `set_config`, `COMMIT`), e não da avaliação da política: no `EXPLAIN`, a execução no servidor leva cerca de 0,2 a 0,3 ms.
- **C** amortiza o custo fixo: três operações custam cerca de 1,3× o tempo de uma (B).
- **D** (extensão em lote) é **o mais lento** dos braços isolados, e não oferece vantagem que justifique revisar a ADR (D5). Além disso, quando usado dentro de uma transação interativa, roda **fora** dela (txid diferente), o mesmo escape observado em F9 para `$transaction` em lote.
- Um braço "transação + `set_config` sem RLS", que isolaria o custo do RLS, continua como pergunta em aberto (D8). Os números não justificaram investigar.

**`EXPLAIN (ANALYZE, BUFFERS)` de B** (só registro, sem asserção; a elegibilidade do índice é coberta pelo AC-22):

```
Result  (cost=0.01..71.51 rows=1000 width=26) (actual time=0.013..0.289 rows=1000 loops=1)
  One-Time Filter: ((NULLIF(current_setting('app.school_id'::text, true), ''::text))::uuid = '<escola>'::uuid)
  Buffers: shared hit=34
  ->  Seq Scan on spike_class  (cost=0.01..71.51 rows=1000 width=26) (actual time=0.008..0.197 rows=1000 loops=1)
        Filter: (school_id = '<escola>'::uuid)
        Rows Removed by Filter: 2000
        Buffers: shared hit=34
Planning Time: 0.078 ms
Execution Time: 0.334 ms
```

Com o filtro explícito da aplicação (`school_id = $1`) e o predicado da política, o planner deduz a igualdade transitiva e transforma o predicado da política num **`One-Time Filter`**, avaliado uma vez por execução, e não por linha. Com 33% das linhas por escola, escolhe `Seq Scan`, como D8 previa. Essa dedução só é possível porque a função é `STABLE` e foi inlined (F3): é mais um efeito prático da decisão de D12.

### F11. Resultado por critério de aceite

`npm run test:spike` passou em 3 execuções consecutivas a partir de um banco recriado pelo `globalSetup` (16 arquivos, 102 testes, cerca de 79 s cada), sem sobras de papéis ou banco depois. `npm test`, `npm run test:e2e`, `npm run lint` (sem warnings) e `npm run build` continuam passando, e o build não inclui a prova.

| AC | Resultado | Onde |
|---|---|---|
| AC-01 | passou | `context.spike.ts`, F4 |
| AC-02 | passou | `context.spike.ts`, F4 |
| AC-03 | passou | `context.spike.ts`, F4 |
| AC-04 | passou; a store não chega a listener emitido de fora, e `db()` falha fechado | `propagation.spike.ts`, F4 |
| AC-05 | passou (`CONTEXT_CLOSED` e `P2028`) | `propagation.spike.ts`, F4 |
| AC-06 | passou | `commit-rollback.spike.ts`, F7 |
| AC-07 | passou | `commit-rollback.spike.ts`, F7 |
| AC-08 | passou | `commit-rollback.spike.ts`, F7 |
| AC-09 | passou | `commit-rollback.spike.ts`, F7 |
| AC-10 | passou (1.200 transações em 2 pids) | `concurrency.spike.ts`, F7 |
| AC-11 | passou | `rls.spike.ts`, F8 |
| AC-12 | passou; lacuna da FK simples demonstrada | `rls.spike.ts`, F8 |
| AC-13 | passou | `rls.spike.ts`, F8 |
| AC-14 | passou (todas as tentativas com `42501`) | `roles-detector.spike.ts` |
| AC-15 | passou | `roles-detector.spike.ts` |
| AC-16 | passou, com a regra de D6 e `NESTED_FAILURE` | `nested.spike.ts`, F9 |
| AC-17 | concluído; B abaixo do limiar de alerta | `benchmark.spike.ts`, F10 |
| AC-18 | passou **como limitação conhecida** (bypass demonstrado) | `known-limitation.spike.ts`, F8 |
| AC-19 | passou (7.200 operações, 60 de 60 defeitos detectados) | `root-detector.spike.ts`, F6 |
| AC-20 | passou | `safety-validator`, `ownership`, `lifecycle`, `setup-session` |
| AC-21 | passou nos 4 pontos | `lifecycle.spike.ts`, F3 |
| AC-22 | passou; planos registrados | `function.spike.ts`, F3 |

### F12. Limitações

- **Limitação conhecida de D10 (AC-18):** o RLS confia no valor de `app.school_id`. Código da aplicação que chame `set_config`, local ou de sessão, troca a escola, e a forma de sessão vaza pelo pool. Mitigações candidatas: lint ou revisão que proíba `set_config` fora do helper; papel de aplicação sem acesso a SQL cru nos módulos de negócio; função `SECURITY DEFINER` que valide o vínculo do usuário com a escola antes de definir a GUC.
- **Escape pela forma em lote de `$transaction` (F9, F10):** `tx.$transaction([...])`, e qualquer extensão em lote, roda fora da transação interativa e sem contexto. Com RLS falha fechado, mas sai da fronteira transacional. O tipo `TransactionClient` esconde o método, mas o objeto o expõe.
- **Callbacks emitidos fora do contexto (F4):** `EventEmitter` e afins executam o listener no contexto de quem emite. O `db()` falha fechado, mas um código que guarde o `tx` diretamente (em vez de chamar `db()`) o usaria enquanto a transação estiver aberta.
- **Parâmetro `tx` explícito (F5):** aceita o cliente raiz no tipo e falha em silêncio (zero linhas).
- **FK simples (F8):** a integridade referencial não aplica RLS à tabela referenciada. Toda referência entre tabelas de negócio precisa da FK composta da ADR (D8).
- **Escopo da prova:** máquina única, sem PgBouncer, sem Prisma Migrate e sem carga de produção. Os números de F10 são relativos.

### F13. Questões não resolvidas

- Escolha entre "junta-se sem savepoint, tudo ou nada" (implementada) e os savepoints reais do Prisma 7.10.1 (F9) para chamadas aninhadas.
- Como bloquear `tx.$transaction` na camada de contexto: `Proxy` no `db()` ou regra de lint.
- Custo isolado do RLS (braço "transação + `set_config` sem RLS"): não medido, e os números não justificaram medir.
- RLS com Prisma Migrate e PgBouncer em modo transaction: continuam em aberto, como nas Open Questions.

### F14. Recomendação: regra de transação e acesso a dados

1. **`runInSchool` como única fronteira transacional de operações com escola**, aberta pelo chamador mais externo (caso de uso ou handler), nunca pelo repositório.
2. **Repositórios usam `db()`**, e não um parâmetro `tx` (F5). `db()` falha fechado sem contexto, com contexto encerrado e em troca de escola.
3. **Aninhamento:** mesma escola junta-se; outra escola é erro; falha interna desfaz tudo, mesmo se capturada (`NESTED_FAILURE`). Savepoints ficam como opção explícita e futura, e não como comportamento implícito.
4. **O cliente raiz não fica acessível aos módulos de negócio** (ADR D9). O `Proxy` vigiado de F6 mostra uma forma barata de verificar isso em teste.
5. **`db()` deve devolver o `tx` sem `$transaction`** (ou o lint deve proibir o método), para fechar o escape de F9.
6. **Nada de `set_config` fora do helper**, imposto por lint e revisão (D10).

### F15. Recomendações para a revisão da ADR-002

A prova demonstra que o mecanismo da Opção 2 funciona de forma confiável nos critérios definidos. A decisão de aceitar a ADR é do tech lead, e **a ADR-002 continua `Proposed`, sem alterações** (conferido: `Status: Proposed`, arquivo não modificado nesta change). Pontos para a revisão:

- **R3:** adotar a redação de D15. Ela limita a promessa de defesa em profundidade às queries e declara que o valor de `app.school_id` é confiável (F12, AC-18).
- **D5 (extensão em lote):** registrar que a alternativa foi medida, é a mais lenta (F10) e escapa de transações interativas (F9). Isso reforça a escolha da transação interativa com `set_config` local.
- **D6:** acrescentar a regra de aninhamento de F14 e a proibição de `$transaction` em lote sobre o `tx`.
- **D8:** acrescentar que toda FK entre tabelas de negócio deve ser composta, citando a lacuna demonstrada da FK simples (F8).
- **D9:** citar o detector de tabelas sem isolamento (D13, AC-15) e o cliente raiz vigiado (D11, AC-19) como verificações candidatas para a suíte definitiva da `database-foundation`.
- **D12/função:** fixar `STABLE`, `SECURITY INVOKER`, `NULLIF(..., '')` e `REVOKE EXECUTE FROM PUBLIC` (AC-22, F3, F10).
- **Custo:** registrar o custo do mecanismo completo de F10 (cerca de +3 a +4 ms no p95 por operação isolada, abaixo do limiar), rotulado como tal.

### F16. Refinamentos de fechamento (revisão posterior aos resultados)

Depois dos resultados de F3 a F15, a revisão de fechamento refinou dois critérios e explicitou dois registros. **Os resultados anteriores ficam preservados como estão.** Eles valem para a redação original dos critérios, e os critérios refinados ainda precisam ser reverificados pelas tarefas 9.1 a 9.3:

- **AC-22(b):** passa a separar a ACL explícita do privilégio efetivo e a excluir os superusuários da asserção de privilégio efetivo (D12). O teste executado em F3 verificou a ACL (grantees exatamente `spike_app` e `spike_owner`) e o privilégio efetivo de `spike_app`, mas não o privilégio efetivo negativo dos demais papéis não superusuários.
- **AC-16:** passa a exigir explicitamente que uma chamada aninhada da mesma escola não encerre a store nem invalide a transação externa (D3, D6). Os testes de F9 cobrem junção e rollback total, mas não executam operações do chamador externo **depois** do retorno da chamada aninhada.
- **Escape de `tx.$transaction([...])`:** já demonstrado em F9 e F10. Agora está registrado em D6 como comportamento que a implementação definitiva deve bloquear ou restringir de forma verificável.
- **Fronteira de confiança:** explicitada em D10. `app.school_id` é confiável, e o RLS não protege contra uma camada de contexto comprometida ou que configure a escola errada (AC-18, D15).

**Reverificação dos critérios refinados (tarefas 9.1 a 9.3):**

- **AC-22(b), tarefa 9.1:** o teste foi dividido em `(b1)` e `(b2)` (`function.spike.ts`), e os dois passam.
  - `(b1)` ACL explícita: `proacl` não é nula, e os grantees de `EXECUTE` são exatamente `spike_app` e `spike_owner` (entrada materializada do dono), sem `PUBLIC`.
  - `(b2)` privilégio efetivo, por `has_function_privilege` sobre `pg_roles`: verdadeiro para `spike_app` e `spike_owner`. Foram verificados 18 papéis. Os 15 papéis não superusuários além desses dois (todos predefinidos `pg_*`) não têm `EXECUTE` efetivo. 1 superusuário (o do Compose) foi excluído da asserção e contado no registro. Nenhuma asserção de `(b2)` usa a ACL.
  - O setup não precisou de nenhuma alteração.
- **AC-16 refinado, tarefa 9.2:** dois testes novos em `nested.spike.ts`, que passam **sem nenhuma alteração no helper** (`context.ts` não mudou). Não houve defeito a diagnosticar.
  - Chamada aninhada da mesma escola que termina com sucesso: depois do retorno, `store.closed = false`, e `db()` devolve o mesmo `tx` (mesmo `txid` e pid da transação externa). O chamador externo faz uma nova escrita, e o dono confirma, depois do commit, as 3 escritas (antes, dentro e depois da chamada aninhada).
  - Chamada aninhada que falha e é capturada: em seguida, `store.closed = false`, e `db()` continua no mesmo `txid` e aceita nova escrita. Ao fim do `runInSchool` externo, o resultado é `NESTED_FAILURE`, e o dono confirma 0 das 3 escritas (rollback total).
  - Isso confirma, por teste, o ciclo de vida da store de D3: só o `runInSchool` que abriu a transação a encerra.
- **Tarefa 9.3:**
  - `npm run test:spike` passou em 3 execuções consecutivas: 16 arquivos e 105 testes cada, em 79,5 s, 79,2 s e 95,7 s. Depois das execuções, `psql` não encontra papéis `spike%` nem o banco `schoolflow_spike_rls`.
  - `npm test` (2 testes), `npm run test:e2e` (2 testes), `npm run lint` (sem avisos), `npm run build` e `tsc --noEmit` passaram.
  - `openspec validate tenancy-rls-spike --strict` passou.
  - A ADR-002 continua com `Status: Proposed`, sem alteração desde a criação.
  - F1 a F15 não foram alterados.
