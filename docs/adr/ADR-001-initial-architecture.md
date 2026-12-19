# ADR-001: Initial Architecture of SchoolFlow

**Status:** Accepted  
**Date:** 2026-12-19  
**Accepted:** 2026-12-19

## Context

SchoolFlow is a multi-tenant school management SaaS designed to support multiple schools using a shared application.

The project must remain maintainable, testable and suitable for incremental development within a 90-day engineering roadmap.

## Decision

We will initially adopt:

- Angular 21 for the frontend.
- NestJS with TypeScript for the backend.
- PostgreSQL for relational persistence.
- Prisma ORM stable release for data access and migrations.
- A modular monolith architecture.
- A simple monorepo without Nx, with web and api as independent npm projects.
- Docker Compose for local development.

Tenant isolation will be enforced by the backend and supported by relational database constraints.

## Alternatives Considered

- Microservices: rejected due to unnecessary operational complexity at the current stage.
- Separate repositories: deferred until independent release cycles or team boundaries justify the separation.
- Kubernetes: rejected because the current deployment requirements do not justify it.
- Database per tenant: deferred pending concrete isolation, compliance or scaling requirements.

## Consequences

**Benefits**
- Lower initial operational complexity.
- Clear module boundaries.
- Easier local development.
- Incremental full-stack delivery.

**Trade-offs**
- The modular monolith requires discipline to prevent cross-module coupling.
- Shared database tenancy requires careful query scoping and authorization.
- The monorepo requires CI pipelines to validate both applications.

## Review Conditions

Revisit this decision when:
- Independent scaling becomes necessary.
- Team ownership requires independent deployments.
- Tenant isolation requirements change.
- Operational complexity justifies separate services.

## Decision History

| Date | Status | Change |
|---|---|---|
| 2026-12-19 | Proposed | Initial proposal: "A simple npm workspaces monorepo without Nx." |
| 2026-12-19 | Proposed (amended) | Replaced npm workspaces with independent npm projects: "A simple monorepo without Nx, with web and api as independent npm projects." |
| 2026-12-19 | Accepted | Accepted after the `bootstrap-monorepo` OpenSpec change implemented and reviewed the structure. |

### npm workspaces versus independent npm projects

- **Original option, npm workspaces:** a single root `package-lock.json` and a hoisted `node_modules` shared by `apps/web`, `apps/api` and `packages/*`.
- **Adopted option, independent npm projects:** `apps/web` and `apps/api` each own their `package.json`, `package-lock.json` and `node_modules`, and are installed and run separately. The root `package.json` has no dependencies and only convenience scripts.
- **Rationale:** the frontend and backend are separate projects with separate lifecycles. Their toolchains already diverge (Angular 21 requires TypeScript `>=5.9 <6.0`, while NestJS 12 ships with TypeScript 6.0), and hoisting would couple their installs and upgrades. Independent projects also keep the path to "Separate repositories" (see Alternatives Considered) open.
- **Consequence:** shared types in `packages/contracts` are consumed through a TypeScript path alias as type-only declarations (`.d.ts`), with no package linking. This is revisited if shared runtime code becomes necessary.

