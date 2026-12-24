# deployment-verification Specification

## Purpose

Defines how a SchoolFlow deployment is verified after it is applied (health checks, catalog verification, compatibility with other application versions, smoke tests and tenant isolation checks) and when a deployment counts as successful or failed.

## Requirements

### Requirement: Liveness check
The API SHALL expose an unauthenticated liveness endpoint that reports whether the process is running, without depending on the database or any external service, and without revealing versions, configuration or internal errors.

#### Scenario: Database down
- **WHEN** the database is unreachable
- **THEN** the liveness endpoint still answers success, so the process is not restarted in a loop

#### Scenario: Minimal response
- **WHEN** the liveness endpoint is called
- **THEN** the response contains only a status and a timestamp

### Requirement: Readiness check
The API SHALL expose an unauthenticated readiness endpoint that reports success only when the API can serve requests, including a successful round trip to its database with the runtime role, and failure otherwise, without exposing error details.

#### Scenario: Database unreachable
- **WHEN** the database is unreachable or rejects the runtime credentials
- **THEN** the readiness endpoint answers with a failure status and no connection details

#### Scenario: Ready
- **WHEN** the API is started and its database is reachable
- **THEN** the readiness endpoint answers success

### Requirement: Web application health
The web container SHALL answer a health request that succeeds only when it can serve the application's entry page.

#### Scenario: Web container started
- **WHEN** the web container has started
- **THEN** its health request succeeds and the entry page is served through the public entry point

### Requirement: Post-migration catalog verification
After the migration step and before the new API version starts, the deployment SHALL compare the target database's catalog with the expected catalog of the new release, including forced row-level security on every business table, policies, functions, grants, extensions and the attributes of every database identity defined by the architecture.

#### Scenario: Table left without forced RLS
- **WHEN** a migration applied in the deployment leaves a business table without forced row-level security
- **THEN** the verification fails and the deployment stops before the new API version starts

#### Scenario: Identity drift
- **WHEN** the runtime role has gained a bypass-RLS or superuser attribute, or the backup identity has gained a write privilege
- **THEN** the verification fails and the deployment stops before the new API version starts

### Requirement: Previous-version compatibility check in HML
For every release that applies migrations in HML, the deployment SHALL start the previous release's API image temporarily against the migrated schema, with runtime credentials, in a container unreachable from the entry point and without affecting the running API, and MUST record the result as compatibility evidence.

#### Scenario: Destructive migration detected
- **WHEN** a release's migration drops a column that the previous release still reads
- **THEN** the previous release fails its readiness or smoke tests in the temporary container, the release is ineligible for PROD, and later HML releases wait for an operator decision

#### Scenario: Isolation of the temporary container
- **WHEN** the compatibility check runs
- **THEN** the temporary container uses only the runtime role, receives no public traffic, writes only to verification records, has resource limits, and is removed afterwards

#### Scenario: Compatibility evidence
- **WHEN** the compatibility check finishes
- **THEN** the release record stores the release, the predecessor's API digest, the migrations involved, the checks run, the result and the time

### Requirement: On-demand compatibility check on a disposable schema
For an application rollback to a release older than the immediate predecessor, the platform SHALL run the target release's API against a disposable database built with the current release's migrations and synthetic data, and MUST record the result as compatibility evidence for that pair of releases.

#### Scenario: Check for an older target
- **WHEN** an operator requests evidence that release T works on the schema of current release C
- **THEN** a disposable database is built with C's migrations and synthetic data, T's API runs readiness and smoke tests against it, the database is discarded, and the result is recorded for the pair T and C

### Requirement: Deployment waits for readiness
After starting a new version, the deployment SHALL wait, within a bounded time, for every new container to report healthy and for the API readiness check to succeed through the public entry point.

#### Scenario: Readiness timeout
- **WHEN** the new API version does not become ready within the configured time
- **THEN** the deployment is marked failed and the recovery requirements apply

### Requirement: Smoke tests after every remote deployment
After readiness, the deployment SHALL run an automated smoke test suite from outside the host against the public URL of the environment, covering at least the web entry page, the API readiness and, once authentication exists, one authenticated request.

#### Scenario: Smoke test failure
- **WHEN** any smoke test fails
- **THEN** the deployment is marked failed, and in HML the release becomes ineligible for PROD

#### Scenario: Smoke tests do not change real data
- **WHEN** smoke tests run in PROD
- **THEN** they only read data, or write only to records reserved for verification, and never touch real school data

### Requirement: Tenant isolation verification in HML
Once tenant-scoped data is reachable through the API, every HML deployment SHALL run a tenant isolation check through the public API with two dedicated synthetic schools, and the release MUST NOT be eligible for PROD unless it passes.

#### Scenario: Cross-school read
- **WHEN** a member of verification school A requests a resource of verification school B through the HML API
- **THEN** the API answers not found, and the check fails the deployment if any data of school B is returned

### Requirement: Deployment outcome is binary and notified
A deployment SHALL be marked successful only when the migration step and its verifications, the catalog verification, the applicable compatibility check, readiness, smoke tests and applicable isolation checks all pass, and failed otherwise. Every failure MUST notify the maintainer.

#### Scenario: Failure notification
- **WHEN** a deployment fails at any step
- **THEN** the maintainer is notified with the environment, the release, the failed step and a link to the logs, and the outcome is visible in the deployment record
