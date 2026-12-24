# ADR-003: Infrastructure and Delivery Architecture

**Status:** Accepted
**Date:** 2026-12-24
**Accepted:** 2026-12-24
**Builds on:** [ADR-001](ADR-001-initial-architecture.md) (modular monolith, Docker Compose, no Kubernetes or microservices) and [ADR-002](ADR-002-multi-tenancy-strategy.md) (D7 database roles, D9 CI checks, question 10 migrations).
**Evidence and requirements:** OpenSpec change `delivery-architecture` (`design.md` and nine specs: `deployment-environments`, `ci-quality-gates`, `release-artifacts`, `release-promotion`, `migration-execution`, `deployment-security`, `deployment-verification`, `release-recovery`, `operational-monitoring`).

> **Scope.** Nothing described here is implemented yet. The Tech Lead accepted this ADR on 2026-12-24: the decisions marked **Proposed** below are accepted and are implemented by the changes listed in item 19, the **Pending** items remain open until the change named for each, and the values requiring validation remain hypotheses. Decisions are marked **Confirmed** (inherited from an accepted ADR or a verified repository fact), **Proposed** (recommended, pending acceptance of this ADR) or **Pending** (needs information that does not exist yet). No hosting provider, domain or paid service is selected, and no price is recorded. Real prices enter this ADR only with a verifiable source and date.
>
> **Integration prerequisite (met).** This ADR depends on ADR-002. On 2026-12-24, pull request #1 merged the branch `chore/tenancy-rls-spike` into `main` with merge commit `8b10166`, so ADR-002 (Accepted) is on `main`.

## Context

SchoolFlow runs today only in local development:

- the Compose file starts PostgreSQL 17;
- the API and the web application run on the host;
- the only CI workflow is a full-history secret scan.

There are no container images, remote environments or delivery pipeline.

ADR-002 imposes delivery constraints that must hold in every remote environment:

- the runtime connects only as `schoolflow_app` (`NOBYPASSRLS`, not owner) and never receives `schoolflow_owner` credentials;
- migrations run with the owner role and never at application startup;
- business tables use `ENABLE` and `FORCE ROW LEVEL SECURITY`;
- the isolation checks of D9 must run in CI once the capability exists.

Constraints: low budget; one main maintainer; public repository; no Kubernetes or microservices (ADR-001).

## Decision

### Confirmed (inherited)

- Modular monolith with Docker Compose (ADR-001).
- `schoolflow_owner` for migrations, `schoolflow_app` for the runtime, RLS enabled and forced on business tables (ADR-002 D7, D8).

### Proposed

1. **Environments.** There are three environments:
   - DEV: local, no cost;
   - HML: the first remote environment, deployed automatically;
   - PROD: planned now, activated only by explicit decision.

   Each remote environment has its own PostgreSQL instance, volume, roles, credentials and private networks. HML holds only synthetic data.
2. **Shared host, logical isolation.** HML and PROD may start on one low-cost VPS. Their isolation is **logical, not physical**:
   - they share the kernel, the Docker Engine, the operating system, the disk, the physical CPU and memory, and the public entry point;
   - a failure of any of these stops both environments;
   - a compromise of the kernel, the engine or the host reaches both;
   - memory and CPU limits bound contention but do not isolate disk I/O.

   PROD availability is therefore **not** independent of HML load or host failures. PROD can move to a dedicated host without rebuilding images or changing HML.
3. **Single shared entry point.** Only one process can listen on 80/443. On a shared host, that process is one Caddy instance in its own Compose project (`schoolflow-edge`), the only container that publishes ports.
   - **Routing:** by host name, to the web and API of each environment. Unknown hosts get no upstream.
   - **Upstream names:** unique per environment (for example `hml-api`, `prod-api`), so that DNS resolution on two networks is never ambiguous.
   - **No privileged access:** Caddy has no Docker socket, keeps its admin API local, and joins only the `hml_edge` and `prod_edge` networks, never a database network.
   - **Declared shared dependency:** a Caddy failure stops both environments. The configuration is versioned and validated before a graceful reload, and the edge is deployed by its own deployment, never by an environment deployment. After PROD activation, edge changes need PROD approval.
   - **Rejected:** Traefik with the Docker provider, because it needs the socket.
4. **Networks.** Each environment has:
   - `<env>_edge`: entry point, web, API;
   - `<env>_db`, internal: PostgreSQL, the API and short-lived migration, verification, backup, restore and, in HML, compatibility containers;
   - `<env>_shadow`, internal: the migration step and its ephemeral shadow database.

   No private network mixes HML and PROD containers, except that the entry point joins both `*_edge` networks.
5. **Web configuration.** The API is same-origin, under `/api`. The web bundle contains only environment-independent values. Environment-specific settings are a **public** runtime configuration served by the web container from an allow-list. Secrets exist only on the backend. The concrete mechanism is decided in `container-images`.
6. **Artifacts.** Each release has three images (web, API, migrate), built once from one main-branch commit, tagged `sha-<40-char>` and described by a release manifest. The manifest records the three digests and the release's expected database catalog, and its hash is stored in the release record. The API image contains no migration tooling.
   - **Immutability, three distinct levels:**
     - *content by digest*: a technical guarantee. An image fetched by digest cannot have other content;
     - *operational tag protection*: our control, not a registry guarantee. The release workflow refuses to publish an existing tag (unless it already points to the same digest), only the release workflow can write packages, and a consistency check compares tags with manifests;
     - *native tag immutability in GHCR*: **not proven**, so not assumed. GitHub Immutable Releases protect repository releases and their assets, not GHCR image tags.
   - **Residual risk:** without native immutability, a repository or organization administrator, or a token with package write access, can move or delete a tag. Deployments are unaffected because they use manifest digests with verified attestations, and the consistency check reports the mismatch.
   - **Provenance:** every digest carries a signed build attestation. Every deployment, HML and PROD, verifies it against this repository and the release workflow, and refuses on failure.
   - **Retention:**
     - releases that reached PROD are kept forever;
     - HML releases are kept for 90 days, and always at least the 20 most recent;
     - the running and last successful release of each environment are kept, as rollback targets;
     - releases referenced by retained backups or compatibility evidence are kept as well.
7. **One vulnerability policy.** One shared policy and exception file governs both the CI dependency audit and image scanning. Any high or critical finding fails. An exception carries identifier, scope, reason and an expiry at most 90 days ahead, checked automatically.
8. **CI and CD platform.** GitHub Actions, GHCR and GitHub Environments.
   - CI gates for the API: format check, lint, type check, tests, build.
   - CI gates for the web: format check, lint, Angular compiler type and template checking with strict templates, non-interactive tests, production build.
   - Across the pipeline: full-history secret scan, the shared vulnerability policy, CodeQL, strict OpenSpec validation.
   - Pipeline hardening:
     - main branch protection without admin bypass;
     - safe fork pull requests;
     - least-privilege permissions;
     - actions pinned by SHA and verified by a workflow-parsing tool, plus an inventory of tools run inside steps.
   - Database and isolation gates are activated by the changes that create those capabilities.
9. **Release record, controller and queue.** No single mechanism provides ordering and uniqueness.
   - **GitHub Deployments are the official record.** The record is durable and off the host, but the API offers no uniqueness or transactional check between lookup and creation, so it is not treated as a transactional queue.
   - **GitHub Actions concurrency** serializes runs but can cancel pending ones. The architecture does **not** depend on `queue: max`. If it exists and behaves as documented, it avoids those cancellations, but its FIFO order is the time a run entered the queue, not commit ancestry. It is an extra layer only, never the source of order or idempotency.
   - **One serialized process per environment,** the release controller, is the only process that registers and promotes releases. Publication, scheduled reconciliation and manual triggers only wake it. Each run re-reads the record and the host journal and decides from scratch.
   - **Deterministic key:** `(environment, full commit SHA)`, stored in the deployment payload together with the manifest hash. Registration reuses an existing entry. If concurrent registrations still create several entries, the lowest id is canonical and the others are marked duplicates and never executed. The host also refuses a key that its journal shows as started or completed, unless it is an explicit operator attempt.
   - **Order:** derived from the first-parent history of `main`, not from run arrival order. A release waits for the release of its predecessor, and must descend from the last release executed in the environment. An older or non-descendant pending release halts the queue for an operator decision. Rollbacks and redeployments are explicit attempts governed by the recovery rules.
   - **States:**
     - pending;
     - in progress, set only after the host has durably journaled the start;
     - succeeded;
     - failed and reverted;
     - failed and halted;
     - interrupted;
     - plus a recorded operator resolution, which is required to resume after halted or interrupted.

     Terminal states never revert. A redeployment is a new, explicitly requested attempt.
   - **Exclusion:** an exclusive per-environment lock on the host, held for the whole execution. The deployment runs detached from the SSH session and writes a host execution journal per key and attempt.
   - **Recovery:**
     - a failure after registration but before the host journaled a start leaves the entry pending, and it is safely retried;
     - an entry whose lock is free is completed from the journal, without redeploying;
     - a start without completion is marked interrupted and halts the queue;
     - if the journal cannot be read, or disagrees with the record, the state is unknown and no later release starts.
   - **No coalescing:** every release gets its own outcome.
10. **Promotion and approval.** PROD runs only releases verified in HML, with identical digests and recorded compatibility evidence, after explicit approval. A forward promotion must descend from the release running in PROD; older releases reach PROD only through rollback. Approval is given in the `production` environment. With a single maintainer, the approval is a deliberate, auditable checkpoint, **not separation of duties**:
    - self-approval stays allowed, because enabling self-review prevention with one reviewer would make PROD undeployable;
    - the record shows the requester and the approver;
    - administrator bypass is disabled;
    - if the maintainer is unavailable, PROD stays on its current version.
    - The final policy is confirmed before PROD activation.
11. **Deployment identity and administrative access.** These are separate.
    - **Deployment accounts, one Unix account per target:** `deploy-hml`, `deploy-prod` and `deploy-edge`. The boundary between targets is enforced by the operating system, not only by SSH, and the SSH forced command is one layer, not the security guarantee.
      - **Accounts:** password-locked, never interactive, no PTY, no port or agent forwarding, and none in the `docker` group. The login shell is `/bin/sh`, because sshd runs the forced command through it; it only ever receives the fixed forced command. Each has its own keys and permissions, and its private keys exist only in that target's GitHub Environment.
      - **Authorized keys:** stored in a root-owned location (`/etc/ssh/authorized_keys/%u`) that the accounts cannot modify. Each key's line forces `sudo -n` on the root-owned wrapper with that account's target.
      - **sshd:**
        - `AuthenticationMethods publickey`, with password, keyboard-interactive, host-based and GSSAPI authentication disabled, and no root login;
        - a `Match User` block per account sets that account's `ForceCommand` and disables forwarding, PTY and user rc files;
        - `ForceCommand` overrides both the key's `command=` and the client's command, so a key added without `command=` still runs only that account's target, without a shell.
        - The chain is sshd `ForceCommand` -> `/bin/sh -c` with a fixed string -> sudo with a fixed argument -> wrapper checking `SUDO_UID`. Each layer fails independently.
      - **Sudo:** one rule per account, allowing only the wrapper with its own fixed target argument, with no wildcards, keeping `env_reset` and forbidding `SETENV`. A compromised `deploy-hml` cannot elevate `prod` or `edge`.
      - **Caller check:** sudo sets `SUDO_UID` from the caller's real UID. The wrapper refuses, before any privileged action, when:
        - the value is missing, empty or not an unsigned decimal integer;
        - the wrapper was not invoked through sudo (not running as root, or a `SUDO_COMMAND` that is not the wrapper with that target);
        - the target is absent from the root-owned target-to-UID map;
        - the mapped UID differs from `SUDO_UID`.

        This identifies the Unix account, not the SSH key.
      - **`deploy-edge`:** operates only the edge project, receives no database or application credentials, and starts nothing on database networks. Its manifest is validated strictly too:
        - a 40-hex main-branch commit;
        - a Caddy image digest on a root-owned allow-list;
        - the SHA-256 of a `Caddyfile` that the release workflow built from that commit, with an attestation the runner verifies before SSH.

        The wrapper runs `caddy validate` before a graceful reload, and on failure the running configuration is kept.
      - **Secret files:** `runtime.env` and `backup.env` are root-owned with mode `0600`, readable only by root and delivered to the services that need them through the engine. No deployment account can read them.
      - **Ownership:** the wrapper, its configuration (target-to-account map, allow-lists) and their directories are root-owned and not writable by any deployment account.
      - **Input:** the wrapper reads no SSH session variable, and a command sent by the client is ignored. Everything except the target arrives as one size-limited JSON document on standard input: operation, release key, attempt id, manifest, manifest hash and secrets. Unknown fields, duplicate keys and malformed input are rejected.
      - **Validation:** before any lock, pull or container operation, the wrapper validates the operation against a per-target allow-list, the manifest against a strict schema (40-hex commit, `sha256` digests, allow-listed repositories, matching environment and key, matching manifest hash), the attempt id and the secret names.
      - **No shell:** input never reaches a shell; there is no `sh -c`, `eval` or string-built command.
      - **Audit:**
        - every invocation, including refusals, is recorded with invoking account, UID, target, operation, manifest hash, time and result;
        - sudo logs each elevation, and sshd logs each authentication;
        - the SSH key fingerprint from the sshd log is supplementary evidence only, never the basis of authorization.
      - **Key rotation:** an account may temporarily hold two keys, which grant exactly the same single-target access. The old key is removed when the rotation ends.
      - **Mandatory tests in `hml-delivery` (not yet executed):**
        - real end-to-end execution of the three targets;
        - SSH authentication methods, and keys without `command=`;
        - file permissions;
        - sudo, `env_reset` and `SUDO_UID` refusals;
        - JSON injection cases;
        - edge isolation.
      - **Residual risks:**
        - root or wrapper compromise controls the host;
        - which of two rotating keys was used is known only from the sshd log;
        - a compromised GitHub Environment gives access to its own target.

        The wrapper is kept small, reviewed and tested against malicious input. SSH certificates with per-target principals are a future improvement.
    - **Administrators:** each has a personal account with a personal key. They are authorized by the Tech Lead and recorded in the runbook. Logins and sudo are kept in persistent host logs for at least 30 days. Root login and password login are disabled.
    - **Database access:** only from a personal administrative SSH session, which is the encrypted tunnel, by `docker exec` into the database container. No database port is published, and each session's reason is recorded. The runtime role with an explicit school context is preferred. The bootstrap superuser is break-glass only, and the backup identity is never used.
    - **Rejected:** a self-hosted runner, because fork pull requests in a public repository could run code on the server.
12. **Database identities.** Each identity is confined to one process:

    | Identity | Attributes | Used only by |
    |---|---|---|
    | `schoolflow_app` | Runtime role from ADR-002 | The API and every verification process (post-migration catalog, compatibility, isolation) |
    | `schoolflow_owner` | Owner role from ADR-002 | The migration step |
    | `schoolflow_backup` | Login, `BYPASSRLS`, not superuser, member of `pg_read_all_data`, no ownership and no write, create or role privileges. It reads everything under forced RLS and changes nothing. Created by the `database-foundation` bootstrap, since only a superuser can grant `BYPASSRLS`. A superuser was rejected for backups because it can write | The backup job |
    | Restore credentials | Superuser of a **new** instance, with a password generated per run | An isolated restore process. Invalidated after the switch or destroyed with a disposable instance |
    | Shadow database credentials | Ephemeral, on an isolated network | The migration step's drift check; destroyed with the shadow instance |

    None of the privileged credentials is ever available to the API, to verification processes or to the normal migration process, except the owner credentials in the migration step and the shadow credentials it creates itself.
13. **Migrations and drift.** A short-lived `migrate` container runs before the new API version starts. It performs two separate families of checks.
    - **Prisma checks:**
      - read the migration history directly: failed or unfinished entries, applied migrations missing from the release, checksum mismatches;
      - compare drift for the objects Prisma represents, against an ephemeral PostgreSQL 17 shadow database. The shadow uses the environment's image digest and an isolated network, gets temporary credentials, and is never created inside the environment's instance.
    - **Direct catalog checks:**
      - cover what Prisma does not represent: RLS and FORCE per table, policies, functions, roles and memberships, grants, default privileges, schemas and extensions;
      - compare against the expected catalog of the running release before applying, and of the new release after applying (the latter with the runtime role).
    - **Atomicity is not assumed.** Until `database-foundation` demonstrates with tests on Prisma 7.10.1 and PostgreSQL 17 how migrations are wrapped, recorded and locked, every failure is treated as possibly partial.
    - **Blocking failures:** a failed migration blocks further attempts until an operator inspects the schema and records a resolution.
    - **Destructive changes** follow expand/contract across releases.
14. **Compatibility evidence.** In HML, after migrations and before the switch, the previous release's API runs temporarily in an isolated project:
    - runtime credentials only;
    - on the database network and an internal compatibility network, but not on the edge network, so it receives no public traffic;
    - with resource limits, and removed afterwards.

    Read-only or verification-reserved checks run against it, so the live API is unaffected. The evidence (release, predecessor digest, migrations, checks, result, time) is stored in the release record. PROD eligibility and automatic revert both require it.

    Rolling back further than the immediate predecessor needs on-demand evidence, produced on a disposable database built from the current migrations, **and** operator confirmation. Confirmation alone is refused.
15. **Recovery.** Three distinct paths:
    - application rollback, which never touches the schema;
    - forward corrective migration;
    - restore from backup, an operator decision with a declared data loss window.

    A PROD restore is **side by side**: a new instance and volume, verification before the switch, and the previous volume kept until explicitly discarded. No reverse migration is ever run automatically.
16. **Backups.** PROD gets daily and pre-migration logical backups by `schoolflow_backup`.
    - **Consistency:** taken from an exported snapshot. Per-table row counts are computed in the same snapshot and stored in the backup manifest, together with the release and the encrypted file's hash.
    - **Storage:** encrypted on the host with a public key, then stored in external immutable object storage with write-only credentials.
    - **Encryption keys:** the private key lives outside the host and outside the deployment secret stores.
      - **Copies:** two independent copies, so that recovery depends on no single person, device or location. One is in the maintainer's password manager, with the manager's own emergency access. The other is an offline encrypted copy in another physical location, held by a second trusted custodian designated by name by the Tech Lead (blocking, not yet designated), with its passphrase delivered separately.
      - **Tests:** each copy is tested independently by a full restore, decrypting and restoring a backup produced by the backup mechanism on a disposable instance, before PROD activation (with a synthetic backup), after every rotation and at least yearly.
      - **Access checks:** access to each copy is verified quarterly, with an alert when overdue.
      - **Records:** every test and check records which copy was used, who performed it, the key fingerprint, the time and the result.
      - **A copy unavailable:** it is re-created from the surviving copy and tested within 7 days. If no copy of the current key survives, the key is rotated and a new backup is taken immediately.
      - **Rotation:** keys are rotated yearly, and old keys are kept in both copies while their backups are retained.
    - **Retention:** at least 7 daily and 4 weekly. Pre-migration backups are kept until two later PROD releases have succeeded and 30 days have passed. The release images matching a retained backup are retained too.
    - **Monthly restore drills** on a disposable instance check counts, the catalog, and **behavioural isolation** with the runtime role.
    - `--enable-row-security` partial backups are forbidden.
17. **Observability.** Structured JSON logs with request ID (and school ID once tenant context exists), with redaction tested automatically.
    - **Container logs** are rotated, bounded and treated as ephemeral.
    - **Persistent operational records** are separate:
      - deployment outcomes live in the release record and backup outcomes in backup manifests, both off the host;
      - container events (restarts, exits, OOM kills, health changes), host reboots and administrative access live in persistent host logs, for at least 30 days and bounded in size.
    - **Health signals are layered:**
      - internal container health checks, used by deployments. The engine does not restart unhealthy running containers;
      - external availability checks;
      - smoke tests run from outside the host at each deployment.
    - **Monitoring** uses free tiers only:
      - PROD: external readiness check every five minutes, with alerts;
      - HML: a check at every deployment plus a daily external check, with non-urgent notifications.
18. **Host updates and reboots.** Operating system security updates are automatic, except the Docker Engine, which is updated in a planned window. Reboots that updates require happen automatically only in a maintenance window, and only when no deployment, migration, backup or restore is running, with notifications before and after. On a shared host, a reboot stops both environments briefly. The policy is revisited at PROD activation.
19. **Implementation in independent changes.** `ci-foundation` -> `container-images` -> `hml-delivery` -> `observability-and-recovery` -> `prod-activation`, interleaved with the ADR-002 track (`api-foundation`, `database-foundation`, `identity-and-schools`, `tenant-context`, `first-business-module`).
    - HML isolation verification is delivered by whichever of `hml-delivery` and `first-business-module` finishes last.
    - The scope, dependencies and completion criteria of each change are in the `delivery-architecture` design.
    - That change is archived after approval, and its specs become the target state.

### Pending

| Item | Needed before |
|---|---|
| Hosting provider and object storage provider (real prices with source and date) | `hml-delivery` |
| Domain | `hml-delivery` |
| Region and LGPD for real customer data | `prod-activation` |
| Public or private images in GHCR | `container-images` |
| SSH with forced command only, or SSH behind a VPN | `hml-delivery` |
| How the `database-foundation` bootstrap creates `schoolflow_backup` in real, shadow and restore instances | `observability-and-recovery` |
| Restore drill trigger (operator-triggered with the key supplied over the admin session is recommended) | `observability-and-recovery` |
| PROD activation criterion; shared or dedicated PROD host | `prod-activation` |
| PROD approval policy | `prod-activation` |
| Whether GitHub Deployments support the state mapping, lookup by payload key, duplicate marking and resolution records with minimal permissions | `hml-delivery` |
| **Blocking:** second trusted custodian of the backup key's offline copy, to be designated by name by the Tech Lead, and its location | `observability-and-recovery` cannot complete key custody, and `prod-activation` cannot start, until resolved |
| Maintenance window; whether PROD reboots need confirmation; sudo policy | `hml-delivery`, `prod-activation` |
| Free monitoring and heartbeat services; HML access control method | `hml-delivery` |
| Tools for vulnerability exceptions, pinning verification and smoke tests | `ci-foundation`, `hml-delivery` |

### Decisions recorded by the Tech Lead (2026-12-24)

These are part of this proposal and take effect when the ADR is accepted.

- **GHCR tags:** the residual risk is accepted that repository or organization administrators, or tokens with package write access, can move tags. Deploy by digest, attestation verification and the operational controls stay mandatory. Native tag immutability is not proven and not assumed. `container-images` may verify it and, if proven, enable it as an extra layer.
- **Release queue:** the architecture does not depend on `queue: max`. Serialization, idempotency, deduplication and reconciliation come from the release controller, the deterministic key, history-derived ordering and the host lock and journal. `queue: max` may be used only as extra protection.
- **Backup key custody:** remains **blocked** until the Tech Lead designates the second custodian by name. Each key copy is tested independently by a full restore. The pre-PROD test uses a synthetic backup produced by the backup mechanism itself.

### Values requiring validation

These are initial hypotheses, not measured guarantees.

- RPO 24 hours and RTO 4 hours for PROD. RTO includes rebuilding the host. Validated by restore drills and a host rebuild rehearsal before PROD activation.
- Container memory limits (API 384 MB, web 64 MB, PostgreSQL 512 MB per environment, Caddy 64 MB) and a 2 vCPU / 4 GB VPS. Validated by measurement in `hml-delivery` and reviewed at PROD activation.
- Prisma 7.10.1 behaviour on PostgreSQL 17:
  - transaction wrapping;
  - partial failure state and how it is recorded;
  - non-transactional statements;
  - refusal on failed, missing or modified migrations;
  - checksum algorithm;
  - concurrency lock;
  - drift-diff flags.

  These are demonstrated in `database-foundation` before any remote migration.

## Alternatives Considered

- **Kubernetes or another orchestrator:** rejected, as in ADR-001.
- **Managed application hosting (Option B):** higher cost and lock-in. Many platforms run release commands with the service's environment, which would expose owner credentials to the runtime and violate ADR-002 D7, unless the platform offers a migration job with its own secrets.
- **VPS with managed PostgreSQL (Option C):** viable only if the database is on the provider's private network and the service allows a non-superuser `BYPASSRLS` backup role. Re-evaluated for the PROD database at PROD activation.
- **One PostgreSQL cluster for HML and PROD:** rejected. Roles are cluster-wide, which would force role names different from ADR-002 and allow cross-environment grants.
- **One Caddy per environment on different ports, or a layer-4 SNI proxy in front of two Caddy instances:** rejected. The first uses non-standard ports, and the second adds parts without benefit at this scale.
- **Traefik with the Docker provider, or an autoheal container:** rejected (Docker socket).
- **Self-hosted runner on the server:** rejected (fork pull requests in a public repository).
- **Migrations at API startup, or a release command sharing the service environment:** rejected (ADR-002 D7).
- **Relying on Actions concurrency alone as the HML queue, or a queue file only on the host:** rejected. Pending runs can be cancelled, and a host file is lost with the host.
- **Coalescing queued releases (deploy only the newest):** rejected. Every release needs its own outcome and PROD eligibility.
- **Owner or superuser as backup identity; `pg_dump --enable-row-security`:** rejected. The owner fails under forced RLS, a superuser can write, and the flag silently produces partial backups.
- **Shadow database inside the environment's instance:** rejected, because it would require extra privileges for environment credentials.
- **In-place restore over the PROD volume:** rejected, because it destroys the fallback.
- **Presenting the PROD approval as separation of duties:** rejected while there is a single reviewer.

## Consequences

**Positive**

- Low and predictable cost, with a portable stack (Compose and OCI images) and low lock-in.
- PROD runs exactly the artifact validated in HML, traceable and attested from commit to manifest to digest to deployment.
- Each database identity is confined to one process. The runtime structurally cannot obtain owner, backup or restore credentials.
- Schema changes are verified by Prisma and by the catalog before and after they apply, and rollback never depends on reversing the database.
- Releases have a durable record with explicit states, so concurrent or interrupted executions cannot silently redeploy or skip a release.
- Every requirement has an owning implementation change.

**Negative**

- On a shared host, HML and PROD share the failure domain and the security boundary of one kernel, engine, operating system, disk and entry point.
- One host is a single point of failure, each deployment has a short downtime window, and controlled reboots stop both environments.
- The PROD approval does not provide two-person control. An unavailable maintainer freezes PROD.
- HML deploys every release one at a time, so bursts of merges delay HML. Interrupted executions always need human inspection.
- The operations are ours to run: OS updates, firewall, backups, key custody, restore drills.
- A read-everything backup identity exists on the host, though confined to the backup job.
- Without proven native tag immutability in GHCR, privileged actors can move tags. Deployments by digest make this harmless to running systems, but it remains a documented residual risk.
- Backup key custody needs a second trusted person, which a single-maintainer project must still designate.
- The deployment wrapper is a privileged component whose correctness is security-critical.
- Delivery depends on the GitHub API for the release record and attestations.
- Specs enter `openspec/specs/` as a target state before they are implemented.

## Open Questions

The open questions are the items in the Pending table above. The backup key custodian remains blocking.

## Review Conditions

Revisit this decision when:

- the first real school or real personal data is about to reach PROD;
- availability needs exceed what one host can provide;
- measured resource use or real prices invalidate the VPS sizing;
- a second independent reviewer becomes available (enable self-review prevention);
- the hosting provider, GitHub Actions, GHCR or Prisma changes behaviour that this ADR relies on.

## Decision History

| Date | Status | Change |
|---|---|---|
| 2026-12-24 | Proposed | Initial proposal from the `delivery-architecture` change, after its architectural review: logical isolation on a shared host, network topology, public runtime configuration for the web application, single-maintainer approval policy, durable HML release queue, migration preflight and N-1 check, complete backups under forced RLS, provisional RPO/RTO and resource limits, implementation in independent changes. Not accepted. |
| 2026-12-24 | Proposed | Corrective review: single shared Caddy entry point and network topology; separate backup, restore, shadow and verification identities; deployment identity separated from personal administrative access and tunnelled database access; durable release record with states, idempotency, host lock and interrupted-run reconciliation; Prisma checks separated from direct catalog checks, ephemeral shadow database, atomicity to be demonstrated; isolated N-1 compatibility evidence; snapshot-consistent backup counts, key custody, retention tied to releases, behavioural isolation in drills, side-by-side restore; persistent operational records, layered health signals and reboot policy; enforced registry immutability, mandatory attestation verification, objective retention and one vulnerability policy. Still not accepted. |
| 2026-12-24 | Proposed | Final corrective review: GitHub Deployments as official record without assumed uniqueness; one serialized release controller per environment, deterministic key with duplicate resolution, history-derived ordering and ancestry checks, host handshake and unknown-state blocking, `queue: max` evaluated as an extra layer only; digest content immutability separated from operational tag protection and unproven native GHCR tag immutability, with documented residual risk; per-copy backup key tests, quarterly access checks, recovery of a lost copy and no single person, device or location; root-owned validated deployment wrapper with minimal sudo and no engine access for the deployment account. Still not accepted. |
| 2026-12-24 | Proposed | Security fix: since sudo `env_reset` removes SSH session variables, the deployment wrapper receives the operation in a strictly validated JSON document on standard input, and derives the key fingerprint by correlating its kernel parent-process chain with the sshd authentication record, failing closed. `env_reset`, no `SETENV` and minimal privilege are preserved. Still not accepted. |
| 2026-12-24 | Proposed | Deployment identity isolation: the sshd log correlation is replaced by one Unix account per target (`deploy-hml`, `deploy-prod`, `deploy-edge`). Root-owned authorized keys, one sudo rule per account with a fixed target, a `SUDO_UID` caller check and no data credentials for `deploy-edge`. The key fingerprint becomes supplementary audit evidence only. Still not accepted. |
| 2026-12-24 | Proposed | Final security corrections: secret files readable only by root and the services that need them; strict edge manifest (allow-listed Caddy digest, attested `Caddyfile` hash from a main commit); `SUDO_UID` refusals for missing, invalid, direct-invocation, unmapped and mismatched cases; `/bin/sh` login shell with a per-account `ForceCommand`, public key authentication only, alternative methods disabled; mandatory `hml-delivery` tests recorded as pending. Still not accepted. |
| 2026-12-24 | Proposed | Tech Lead decisions recorded: GHCR tag residual risk accepted, with native immutability not assumed; no dependency on `queue: max`; backup key custody blocked until the second custodian is named, with per-copy full-restore tests and a synthetic backup for the pre-PROD test. Still not accepted. |
| 2026-12-24 | Accepted | Accepted by the Tech Lead after the final audit of the `delivery-architecture` change (strict OpenSpec validation, 117 requirements, 235 scenarios, one coverage matrix row per requirement). Accepted: the Proposed decisions 1 to 19 and the Tech Lead decisions on GHCR tags and `queue: max`. Still open: the Pending items, including the blocking second custodian of the backup key, and real hosting prices. Nothing is implemented. |
