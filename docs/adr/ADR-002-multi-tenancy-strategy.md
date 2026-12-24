# ADR-002: Multi-Tenancy Strategy

**Status:** Accepted
**Date:** 2026-12-23
**Accepted:** 2026-12-23
**Refines:** [ADR-001](ADR-001-initial-architecture.md) ("Tenant isolation will be enforced by the backend and supported by relational database constraints.")
**Evidence:** OpenSpec change `tenancy-rls-spike` (`design.md`, acceptance criteria AC-01 to AC-22 and findings F1 to F16).

> **Scope of the acceptance.** This ADR is accepted on the evidence of a test-only proof. The strategy and the rules below are decided. The production components that implement them (database module, tenant context, identity, CI checks) **do not exist yet**: they are built and verified by the changes listed in "Incremental implementation plan". Questions 7 to 10 remain open and are mandatory gates of those changes (see "Integration test questions").

## Context

SchoolFlow is a multi-tenant school management SaaS. ADR-001 chose a modular monolith on a shared PostgreSQL database and deferred database-per-tenant. Before any business table exists, we must decide how tenants are identified, how the tenant context reaches the data layer, and how the database itself refuses cross-tenant access.

Constraints:

- NestJS 12 (ESM), Node.js LTS, TypeScript.
- PostgreSQL 17.
- Prisma ORM 7.10.1 with the `prisma-client` generator and a driver adapter (`@prisma/adapter-pg` over `pg.Pool`).
- Public portfolio repository: no secrets in code, security decisions must be explicit.

Non-negotiable requirements:

- **R1.** The tenant is never taken only from what the frontend sends.
- **R2.** No business query may run without a tenant context.
- **R3.** Defense in depth: a missing or wrong tenant filter in business code must not be enough to read or write another school's data. PostgreSQL Row-Level Security enforces isolation independently of query code: it covers forgotten filters, raw SQL without a filter, and writes incompatible with the policies (inserting or moving a row into another school). RLS does **not** protect against a compromised tenant-context layer, or one that sets the wrong school: the value of `app.school_id` is trusted. That layer must therefore be a single, small, reviewed and tested component (D5, D9).
- **R4.** No unnecessary abstractions.

**Vocabulary.** In this ADR, *tenant* means *school*: the Prisma field is `schoolId` and the column is `school_id`. A *business table* holds data owned by one school (students, classes, grades, ...). A *global table* holds data that exists before or across schools (`schools`, `users`, `memberships`).

## Options considered

### Option 1: Shared database and schema, isolation in the application only

Every business table has `school_id`. Repositories add `where: { schoolId }` to every query.

- Cheapest to run and simplest to migrate: one schema, one pool, one set of migrations.
- **Isolation depends entirely on every query being right.** A single forgotten filter, a `$queryRaw`, a report written in a hurry or a new developer (or agent) can leak data, and nothing below the application notices.
- Fails R3.

### Option 2: Shared database and schema, with PostgreSQL Row-Level Security

Same layout as Option 1. In addition, every business table has RLS policies that compare `school_id` with a transaction-local setting (`app.school_id`). The runtime connects with a role that cannot bypass RLS.

- Keeps Option 1's cost and operational simplicity.
- The database refuses cross-tenant reads and writes even when the query code is wrong, raw SQL included, as long as the tenant context itself is correct (see "Trust boundary").
- Costs: RLS policies live in hand-written SQL inside Prisma migrations (Prisma does not model policies); two database roles are needed; every business access must happen inside a transaction that sets the context; per-query overhead must be measured.

### Option 3: Database or schema per tenant

Each school gets its own database (or PostgreSQL schema).

- Strongest physical isolation; per-tenant backup and restore; easy per-tenant data deletion.
- Migrations run N times and can fail partway through the fleet; onboarding a school becomes provisioning.
- With Prisma, one client and one pool per tenant: connections grow with the number of schools, and schema-per-tenant relies on `search_path` tricks Prisma migrations do not support well.
- Cross-school reporting and platform administration become federation problems.
- Higher infrastructure cost from the first customer on.

## Decision

**We adopt Option 2: shared database and schema, with isolation enforced in the application (Option 1) and enforced again by PostgreSQL Row-Level Security.** RLS is the safety net, not a replacement for correct queries.

```
 Request
   |
   v
 [1] Authentication (global guard, deny by default)  -> who is the user?
   |
   v
 [2] Tenant resolution (server-side)                  -> which school, and is the user a member?
   |                                                     context stored in AsyncLocalStorage
   v
 [3] Authorization (policies on membership role)      -> may this member do this?
   |
   v
 [4] Repository: explicit schoolId in where/data      -> application-level isolation
   |
   v
 [5] Tenant transaction: set_config('app.school_id', id, true)
   |
   v
 [6] PostgreSQL RLS (USING + WITH CHECK), app role without BYPASSRLS
   |
   v
 [7] Composite foreign keys (school_id, id)           -> no cross-school references
```

Each layer fails closed when the context is **missing**: an exception in [2]/[5] and zero rows or a rejected write in [6]. A **wrong** context is not caught by [5] to [7]; see "Trust boundary".

### Trust boundary

`app.school_id` is a **trusted application setting**. PostgreSQL lets any session set a custom setting, and the policies accept whatever value the tenant-context layer puts there. The trust boundary therefore runs between that layer ([2] and [5]) and the rest of the code:

- RLS isolates queries **given a correct context**. It protects against forgotten filters, raw SQL without a filter and writes that violate the policies.
- RLS does **not** protect against a compromised tenant-context layer, a bug that sets the wrong school, or code (including SQL injection) able to call `set_config`. The spike demonstrated both forms: `set_config` with another school inside a tenant transaction reads and writes that school's rows, and a session-level `set_config` leaks to the next transaction on the same pooled connection.
- The correct school is derived on the server from the authenticated user and an active membership (D1, R1), and only the data-access component of D5 writes it to `app.school_id`.

### D1. Tenant identification

- The tenant is resolved **on the server, from the authenticated user**, never from a request body, query string, route parameter or header taken at face value (R1).
- The access token carries `sub` (user id) and `sid` (active school id). The server issues `sid` only after checking an active membership, at sign-in or through an explicit "switch school" endpoint.
- On every request, the authentication provider's `validate()` loads the user **and the membership for `sid`**. A revoked membership or a disabled school stops working at the next request, not when the token expires. Roles come from the membership row, not from token claims.
- A `schoolId` that appears in a route or body is either ignored or must equal the context; a mismatch answers `404` (not `403`, to avoid confirming that the resource exists).
- Subdomains (`escola-x.schoolflow...`) may later be used for branding or as a hint to pre-select a school at sign-in. They never replace the membership check.

### D2. Users and schools

```
 users (global)          memberships (global)                 schools (global, = tenant)
 +-----------+          +------------------------------+      +-------------+
 | id        |<---------| user_id                      |----->| id          |
 | email (uq)|          | school_id                    |      | name        |
 | ...       |          | role   (admin, teacher, ...) |      | status      |
 +-----------+          | status (active, revoked)     |      +-------------+
                        | unique (user_id, school_id)  |
                        +------------------------------+
```

- A user is a global identity (one login) and may belong to several schools, with a role per school.
- `users`, `schools` and `memberships` are global tables: sign-in must read them before a school is chosen. They are not RLS-protected in the first version and are accessed **only** by the identity/tenancy module. Every other table is a business table.

### D3. JWT and authorization

- Authentication: `@nestjs/authentication` with a JWT bearer provider. Short-lived access token (about 15 minutes) and rotating refresh tokens. Its global guard is deny-by-default; routes without a user are marked `@Public()`.
- Authorization: `@nestjs/authorization` (deny by default, policies as singletons) with policies over the membership role.
- Routes that are authenticated but have no school (for example listing my schools, switching school) are explicitly marked. The default for every other authenticated route is "school context required".
- Signing secrets come from configuration (`@nestjs/config`), never from the repository.

### D4. Propagating the context

| Approach | Verdict |
|---|---|
| Explicit parameters everywhere (`tenantId` through controller, service, repository) | Rejected as the only mechanism: verbose, and forgetting it compiles fine. |
| Request-scoped providers (`Scope.REQUEST`) | Rejected: scope bubbles up the DI graph, instances per request cost performance, and `@nestjs/authorization` policies must be singletons. |
| **`AsyncLocalStorage` (`node:async_hooks`)** | **Adopted.** |

- A middleware opens an `AsyncLocalStorage` store for every request. After authentication, a guard writes the resolved `{ schoolId, userId, role }` into it.
- One small injectable (the tenant context) exposes `require()`, which **throws** when there is no school. Only the data-access layer and policies read it.
- We use Node's native `AsyncLocalStorage` directly. The spike found no need for a library such as `nestjs-cls` (R4).
- During a tenant transaction (D5), the store also holds that transaction's client. Data access obtains it through a single accessor that throws when there is no open tenant transaction, and never falls back to the unscoped client. Passing the transaction client as an explicit parameter is not the primary mechanism: the unscoped `PrismaClient` satisfies the same type, so a wrong argument compiles and silently reads zero rows.
- Work outside an HTTP request (jobs, queue consumers, scripts) opens its own store with an explicit `schoolId` per unit of work. There is no ambient "all schools" context.

### D5. Prisma 7, driver adapter and transactions

- The context reaches PostgreSQL through `SELECT set_config('app.school_id', $1, true)`, executed **inside the same transaction** as the business statements. `is_local = true` gives `SET LOCAL` semantics: the value disappears at commit or rollback.
- One database-access component in the database module owns this rule. It reads the context, fails without it, and runs business work in a tenant transaction.
- **Mechanism: an interactive tenant transaction.** The component validates the school id before touching the database, opens an interactive `$transaction`, runs the parameterized `set_config` as its first statement and places the transaction client explicitly in the `AsyncLocalStorage` store (D4). The spike proved that every query through the accessor runs on the same connection and transaction and sees the school, also under concurrency with a small pool.
- **Rejected: a query extension that wraps each operation in a batch `$transaction`.** It was the slowest option measured, and when used inside an interactive transaction it runs outside it.

#### Nested tenant transactions

- A repository never opens a transaction. The outermost caller defines the transaction boundary.
- A nested tenant transaction for the **same** school joins the outer one, without a savepoint. It never commits, rolls back or closes the outer context: after it returns, the caller continues in the same transaction.
- If the nested part fails, the **whole** transaction is rolled back, even when the caller catches the error.
- A nested tenant transaction for **another** school is an error.
- Opening an unscoped `$transaction` inside a tenant transaction is forbidden: it runs on another connection without a school, and with a small pool it waits for a connection until `maxWait` expires.
- Prisma 7.10.1 implements a nested callback-form `$transaction` on the transaction client as a savepoint. This ADR does not use savepoints for nesting; adopting them would be a separate decision.

#### Batch `$transaction` on the transaction client

- The `TransactionClient` type omits `$transaction`, but the object exposes it at runtime. The **batch** form, `tx.$transaction([...])`, runs on another pooled connection, in another transaction, **without** `app.school_id`. RLS makes it fail closed, but the work leaves the transaction boundary and the tenant context.
- It is **forbidden**, and the restriction must be **verifiable in CI**: the accessor returns a client that refuses `$transaction`, or a lint rule or architecture test fails the build. A documented convention alone is not enough. The mechanism is chosen in the `tenant-context` change.
- Business modules never receive the unscoped `PrismaClient`. Only the identity/tenancy module and migrations use it.

### D6. Connection pooling

- The pool (`pg.Pool` behind `@prisma/adapter-pg`, and any later PgBouncer in transaction mode) is shared by all schools. Transaction-local settings make this safe: a connection returned to the pool carries no school.
- **Session-level `SET` / `set_config(..., false)` is forbidden**: it would survive on the pooled connection and serve the next school. The spike demonstrated this leak.
- `set_config('app.school_id', ...)` appears only in the data-access component of D5. The restriction must be verifiable in CI (lint rule or architecture test).
- No connection is held for the whole request (no request-long interactive transaction), to avoid exhausting the pool.

### D7. Database roles

| Role | Used by | Rights |
|---|---|---|
| `schoolflow_owner` | Prisma migrations (CLI) | Owns tables, creates policies |
| `schoolflow_app` | NestJS runtime | DML on tables only; not owner; `NOBYPASSRLS`; not superuser |

- Business tables also get `ALTER TABLE ... FORCE ROW LEVEL SECURITY`, so even the owner is subject to policies outside migrations.
- Verified by the spike with equivalent roles: the app role has none of the superuser, bypass-RLS, create-role, create-database or replication attributes and no memberships. Every bypass attempt (`SET ROLE`, `SET SESSION AUTHORIZATION`, disabling or not forcing RLS, `DROP POLICY`, granting itself `BYPASSRLS`, creating tables or functions, `row_security = off`) fails. The owner reads zero rows without context.
- Two connection strings: the runtime uses the app role; the Prisma config uses the owner role. Both are local placeholders in `.env.example`, never real values.

### D8. Schema conventions

- Every business table: `school_id uuid NOT NULL` referencing `schools(id)`.
- Every business table that is referenced: `UNIQUE (school_id, id)`.
- Every reference between business tables **must** be a **composite foreign key** `(school_id, x_id) -> x(school_id, id)`, so a row cannot point to another school's row even through a bug. A simple foreign key is not enough, even with RLS: PostgreSQL's referential checks do not apply RLS to the referenced table, so a simple foreign key accepts a reference to another school's row that the transaction itself cannot read. The spike demonstrated this gap. Prisma supports composite keys with `@relation(fields: [schoolId, classId], references: [schoolId, id])` and `@@unique([schoolId, id])` on the parent.
- Business uniqueness is per school: `@@unique([schoolId, enrollmentNumber])`, never a global unique on a business key.
- Indexes lead with `school_id`: `@@index([schoolId, ...])`.
- Primary keys are UUIDs; whether to use UUIDv7 (`@default(uuid(7))`, generated by Prisma, since PostgreSQL 17 has no native v7) for index locality is a detail for the database-foundation change.
- RLS policy template, written in each migration that creates a business table:

  ```sql
  ALTER TABLE students ENABLE ROW LEVEL SECURITY;
  ALTER TABLE students FORCE ROW LEVEL SECURITY;
  CREATE POLICY tenant_isolation ON students
    USING      (school_id = app.current_school_id())
    WITH CHECK (school_id = app.current_school_id());
  ```

  `app.current_school_id()` returns `NULLIF(current_setting('app.school_id', true), '')::uuid`. The `NULLIF` matters: on a reused connection the setting may read as an empty string, which must mean "no school" (no rows) instead of a cast error. A value that is not a uuid raises an error, which also fails closed.

  ```sql
  CREATE FUNCTION app.current_school_id() RETURNS uuid
    LANGUAGE sql STABLE SECURITY INVOKER
    AS $$ SELECT NULLIF(pg_catalog.current_setting('app.school_id', true), '')::uuid $$;
  REVOKE ALL ON FUNCTION app.current_school_id() FROM PUBLIC;
  GRANT EXECUTE ON FUNCTION app.current_school_id() TO schoolflow_app;
  ```

  - `STABLE`: the policy predicate becomes eligible as an index condition, and the planner can turn it into a one-time filter when the query also filters by `school_id`. `IMMUTABLE` would be unsafe with cached plans.
  - `SECURITY INVOKER`, never `SECURITY DEFINER`, with a schema-qualified `current_setting`.
  - `EXECUTE` is revoked from `PUBLIC` and granted only to the app role. The owner keeps it through ownership. Checks distinguish the explicit ACL from effective privileges, and superusers are outside the model because they always have effective privileges.

### D9. Preventing queries without a school

| Layer | Mechanism | Fails how |
|---|---|---|
| HTTP | Authentication and authorization guards, deny by default; school-less routes are explicit | 401 / 403 |
| Context | `require()` throws when no school is set | 500, logged as a defect |
| Code boundaries | Business modules cannot import the unscoped client; enforced with a lint rule (`no-restricted-imports`) or an architecture test | Build or test fails |
| Code boundaries | No batch `$transaction` on the transaction client, and no `set_config` outside the data-access component (D5, D6) | Build or test fails |
| Data access | The accessor throws when there is no open tenant transaction, and never returns the unscoped client | Exception |
| Repository | Explicit `schoolId` in `where` and `data` | Correct, efficient queries |
| Database | RLS with `USING` and `WITH CHECK` on a non-bypass role | Zero rows / write rejected |
| Database | Composite foreign keys | Constraint violation |
| Tests | Two-school isolation suite required for every business module | CI fails |
| Tests | Catalog detector: every table that is not on an explicit allow-list of global tables must have `school_id NOT NULL`, RLS enabled and forced; a name on the allow-list that does not exist is also reported | CI fails |
| Tests | Unscoped-client watch: under concurrent load, a watched unscoped client counts any access from repositories, with a deliberately faulty repository as negative control | CI fails |

The catalog detector and the unscoped-client watch are **mandatory** in the definitive test suite. The code-boundary, data-access and test rows are decisions: the spike showed that each check is feasible, but they are implemented and enforced only by `database-foundation` and `tenant-context`. Until then they are not in place.

## Rejected alternatives

- **Option 1 alone:** isolation depends on every query being correct. It fails R3: one missed filter or one raw query is a data breach between schools, which for student data also has LGPD implications.
- **Option 3 (deferred, as in ADR-001):** cost and operational load (N migrations, provisioning, pool per tenant, federated reporting) are not justified by any current isolation, compliance or scale requirement. Option 2 keeps the door open: because every row has `school_id`, a future dedicated database for one large or regulated school is an export by key, not a redesign.
- **Request-scoped providers and explicit parameters as the only propagation:** see D4.
- **Tenant from a header, subdomain or body without a membership check:** violates R1.
- **A request-long interactive transaction carrying the tenant:** holds a pooled connection for the whole request, see D6.

## Consequences

**Positive**

- Two barriers between schools (application and database), independent for query code (missing or wrong filters, raw SQL) but not for the tenant context, which both trust. Composite foreign keys add a third barrier against cross-school references.
- Single database, single schema, single migration path: the lowest cost and operational complexity, consistent with ADR-001.
- Raw SQL, reports and future ad-hoc queries run by the app role are covered by RLS too.
- No request-scoped DI; policies and services stay singletons.
- Clear rules that agents and reviewers can check mechanically (lint, isolation suite).

**Negative**

- Every business access runs inside a transaction: extra round-trips per query (BEGIN, `set_config`, COMMIT). Measured in the spike on a development machine, for the full mechanism (RLS, transaction, `set_config`, `AsyncLocalStorage`) against a baseline without database isolation: about +3 ms at p50 and +3 to +4 ms at p95 for an isolated operation, below the alert threshold. Several operations in one transaction amortize the fixed cost. These are relative numbers, not production capacity, and the isolated cost of RLS was not measured.
- RLS policies and helper functions are hand-written SQL in migrations: Prisma does not model them, so reviews must check them, and a table created without a policy is a gap (mitigated by a test that lists business tables without RLS).
- Two database roles and two connection strings, also in local development (Docker Compose init script).
- `AsyncLocalStorage` context propagates across `await`, `Promise.all`, timers, `setImmediate` and listeners emitted inside the context. It is lost when a listener registered inside the context is emitted from outside it; data access then fails closed. Streaming responses and jobs were not tested yet.
- RLS trusts `app.school_id`: a wrong context is not caught by the database (see "Trust boundary").
- Prisma exposes `$transaction` on the transaction client at runtime, and its batch form escapes the tenant transaction; this needs a verifiable restriction (D5).
- Noisy neighbour: a heavy school shares CPU, I/O and the pool with all others.
- Global tables (`users`, `schools`, `memberships`) are protected only by the application layer and module boundaries in the first version.

**Performance, maintenance, cost and scalability**

| Aspect | Impact |
|---|---|
| Performance | RLS adds a predicate the planner can serve with `school_id`-leading indexes (index eligibility verified). The main cost is the per-operation transaction, measured in the spike (see Negative). |
| Maintenance | One schema; per-table RLS boilerplate guarded by a template and a test. |
| Cost | One database instance for all schools. |
| Scalability | Vertical scaling and read replicas first; later partitioning by `school_id`, or moving one school to a dedicated database. |

## Integration test questions

These must be answered by tests against a real PostgreSQL 17 (Docker Compose).

- **Prerequisites for accepting the strategy:** questions 1 to 6, 11 and 12. They were answered by `tenancy-rls-spike`.
- **Mandatory gates of later changes:** questions 7 and 8 in `identity-and-schools`; question 9 in `tenant-context`, including the scenarios not yet tested; question 10 in `database-foundation`. A change cannot be completed while its question is unanswered. Accepting this ADR does not claim these questions as verified.

| Question | Status after `tenancy-rls-spike` | Evidence |
|---|---|---|
| 1 | Answered. `set_config` works through `@prisma/adapter-pg`. The batch form runs outside interactive transactions, so the interactive mechanism of D5 was chosen | AC-02, F9, F10 |
| 2 | Answered | AC-06, AC-07, AC-09 |
| 3 | Answered: no cross-school read or write in 1,200 concurrent transactions over 2 connections | AC-10, AC-19 |
| 4 | Answered, with the nested rule of D5 | AC-03, AC-16, F9 |
| 5 | Answered | AC-08, AC-11, AC-13 |
| 6 | Answered | AC-12 |
| 7 | Open. Mandatory gate of `identity-and-schools` | |
| 8 | Open. Mandatory gate of `identity-and-schools` | |
| 9 | Partly answered (`await`, `Promise.all`, timers, `setImmediate`, emitters). Open, and a mandatory gate of `tenant-context`: streaming responses, jobs and queue consumers, and any other async path the context layer relies on | AC-04 |
| 10 | Open. **Mandatory gate of `database-foundation`.** The spike created the policies with raw SQL outside Prisma Migrate, so nothing about migrations is verified yet | |
| 11 | Answered by a catalog detector | AC-15 |
| 12 | Answered: overhead measured, index eligibility verified | AC-17, AC-22 |

1. Does `set_config('app.school_id', ..., true)` run through `@prisma/adapter-pg` inside a batch `$transaction`, and do the following statements in that transaction see it?
2. After commit, does a reused pooled connection carry no school? Does a query without context return zero rows instead of failing on the `''::uuid` cast?
3. With a small pool (`max = 2`) and many concurrent requests from different schools, does any request ever see another school's rows?
4. How does the chosen Prisma mechanism behave with interactive transactions and nested `$transaction` calls? Is the setting applied exactly once and in the right transaction?
5. With the app role: does `SELECT` without context return zero rows; is `INSERT` with another school's `school_id` rejected by `WITH CHECK`; is an `UPDATE` that changes `school_id` rejected; is `$queryRaw` filtered too?
6. Does a composite foreign key reject a row that references another school's record?
7. HTTP: does a member of school A, with a valid token, get `404` for a resource id of school B; and are `schoolId` values in route, body or headers ignored or rejected?
8. Is a revoked membership denied at the next request even with an unexpired token? Does "switch school" work for a user with two memberships and fail for a school without membership?
9. Is the `AsyncLocalStorage` context kept across `await`, event emitters, timers and streaming responses? Does a job without context fail closed?
10. Do migrations run with the owner role (RLS SQL inside Prisma migrations, `migrate deploy`, `migrate diff` without drift) while the runtime cannot alter schema? **Mandatory gate of `database-foundation`**, answered with real migrations, not with raw setup SQL:
    - migrations that create business tables with `ENABLE` and `FORCE ROW LEVEL SECURITY`, the `tenant_isolation` policy and the function of D8 are applied with the owner role through `migrate deploy`;
    - a later migration that changes a policy or adds a business table keeps RLS enabled and forced;
    - `migrate diff` reports no drift, for the resources Prisma supports, after the policies are applied. This is **not** a full validation of RLS: Prisma does not fully represent policies, `FORCE ROW LEVEL SECURITY`, functions or grants, so an absence of drift says nothing about them;
    - the app role cannot run DDL;
    - the catalog detector of D9 passes on the migrated schema.

    The RLS configuration itself is validated by dedicated tests against the PostgreSQL catalog on the migrated schema. They check:
    - RLS enabled and forced on every business table;
    - every expected policy exists, with its command, roles, `USING` and `WITH CHECK` expressions;
    - `app.current_school_id()` exists, with the implementation of D8 (`STABLE`, `SECURITY INVOKER`, expected body) and its privileges (no `EXECUTE` for `PUBLIC`, `EXECUTE` for the app role, explicit ACL checked separately from effective privileges);
    - the owner and app roles have the expected attributes and privileges (D7).

    These tests must also show that they fail when a policy is altered or dropped improperly. The behavioral isolation tests keep running with the real `schoolflow_app` role, not with the owner.
11. Does a test detect a business table created without RLS enabled and forced?
12. What is the latency overhead of the per-query tenant transaction versus a plain query, and does `EXPLAIN` show index use with the RLS predicate?

## Incremental implementation plan

Each step is its own OpenSpec change.

1. **`tenancy-rls-spike` (done):** a minimal, test-only proof with two roles, business tables, the policy template and `@prisma/adapter-pg`. Answered questions 1 to 6, 11 and 12, and part of 9. Question 10 moved to `database-foundation`. Outcome: this amendment and the acceptance of this ADR.
2. **`api-foundation`:** `@nestjs/config` with environment validation, a real health module (database check), shutdown hooks, removal of the sample route.
3. **`database-foundation`:** driver adapter, database module, owner and app roles in the local Compose setup, two connection strings, migration conventions and RLS template, the function of D8, test database setup. **Gate:** cannot be completed until question 10 is answered with real migrations that create and maintain the RLS policies.
4. **`identity-and-schools`:** `schools`, `users`, `memberships`; `@nestjs/authentication` (JWT and refresh), switch-school endpoint, `@nestjs/authorization` policies on membership roles. **Gate:** questions 7 and 8.
5. **`tenant-context`:** `AsyncLocalStorage` middleware and guard, fail-closed context, tenant-scoped data access with the nested rule of D5, the verifiable restriction on batch `$transaction` and on `set_config`, import restriction for the unscoped client, two-school test fixture, the catalog detector and the unscoped-client watch of D9. Re-verifies question 4 on the final code. **Gate:** question 9, including the scenarios not yet tested.
6. **First business module (reference module):** for example classes and students, with composite foreign keys, RLS policies and the full isolation suite, which re-verifies questions 3, 6 and 7 on real business tables. It becomes the template for every later module.
7. **Hardening:** school id and trace id in logs, rate limiting on authentication routes, a reviewed path for platform administration and cross-school jobs (still without `BYPASSRLS` at runtime unless a later ADR decides otherwise).

## Open questions

- Is the tenant always a single school, or will a school network (several schools under one contract) need to become a tenant level above the school?
- Platform administration (support staff, cross-school reports): per-school context iteration, or a separate audited role? To be decided in step 7.
- Should global tables gain RLS later (for example, `memberships` visible only to the user or to the school)?
- Should the database validate the tenant context itself (for example, a `SECURITY DEFINER` function that sets `app.school_id` only after checking the membership), narrowing the trust boundary? Not evaluated by the spike.
- What is the isolated cost of RLS, without the transaction and `set_config`? Not measured, because the full-mechanism cost was below the alert threshold.
- Does the mechanism stay correct behind PgBouncer in transaction mode? Not tested.

## Review Conditions

Revisit this decision when:

- A customer, contract or regulation requires physical isolation of a school's data.
- A single school's load harms others in ways that indexes, replicas or partitioning cannot fix.
- The measured per-query transaction overhead becomes a bottleneck.
- Prisma changes how driver adapters, transactions or extensions work (for example, a move to Prisma 8), including the runtime behavior of `$transaction` on the transaction client (batch form, nested savepoints).

## Decision History

| Date | Status | Change |
|---|---|---|
| 2026-12-23 | Proposed | Initial proposal: shared schema with application isolation and PostgreSQL RLS. Acceptance pending the `tenancy-rls-spike` change. |
| 2026-12-23 | Proposed (amended) | Amended with the `tenancy-rls-spike` evidence: R3 reworded; trust boundary of `app.school_id`; interactive tenant transaction as the mechanism and batch extension rejected; nested transaction rule; verifiable ban on batch `$transaction` on the transaction client; composite foreign keys mandatory, with the demonstrated gap of simple ones; function and privilege rules; catalog detector and unscoped-client watch as CI checks; status of the integration questions. |
| 2026-12-23 | Accepted | Accepted by the Tech Lead after reviewing the `tenancy-rls-spike` evidence (AC-01 to AC-22, 105 tests passing in three consecutive runs). Approved decisions: R3 reworded (D15 of the spike); interactive tenant transaction with the transaction client in `AsyncLocalStorage`; same-school nesting joins the outer transaction, with total rollback on inner failure; CI-verifiable restrictions on batch `$transaction` and on `set_config` outside the data-access component; catalog detector and unscoped-client watch mandatory. Questions 1 to 6, 11 and 12 answered; questions 7 and 8 are gates of `identity-and-schools`, 9 of `tenant-context` and 10 of `database-foundation`. The production components are not implemented yet. |
| 2026-12-23 | Accepted (clarified) | Question 10 clarified: `migrate diff` covers only the resources Prisma supports and is not a full validation of RLS. Dedicated PostgreSQL catalog tests validate RLS, policies, the context function and role privileges, must fail when a policy is altered or dropped improperly, and the behavioral isolation tests keep using the real `schoolflow_app` role. No decision changed. |
