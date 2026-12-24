# ci-quality-gates Specification

## Purpose

Defines the automated quality gates that every change to SchoolFlow must pass before it can reach the main branch, how the main branch is protected, and how the gates grow as new capabilities are implemented.

## Requirements

### Requirement: Pull requests run the active quality gates
Every pull request targeting the main branch SHALL run all active quality gates. A pull request MUST NOT be mergeable while any required gate is failing, pending or skipped.

#### Scenario: Failing gate blocks the merge
- **WHEN** a required gate fails on a pull request
- **THEN** the pull request cannot be merged until a new commit makes every required gate pass

#### Scenario: Branch behind main
- **WHEN** a pull request's branch is behind the main branch
- **THEN** it cannot be merged until it is updated and the gates pass on the updated branch

### Requirement: Main branch protection
The main branch SHALL accept changes only through pull requests, and MUST reject direct pushes, force pushes and branch deletion, for administrators as well as for other contributors.

#### Scenario: Direct push to main
- **WHEN** anyone, including a repository administrator, pushes a commit directly to the main branch
- **THEN** the push is rejected

#### Scenario: Force push to main
- **WHEN** a force push or a deletion of the main branch is attempted
- **THEN** it is rejected

### Requirement: Reproducible installs
Each application SHALL be installed in CI from its own lockfile, and the install MUST fail instead of modifying the lockfile when the lockfile and the dependency manifest disagree.

#### Scenario: Lockfile out of sync
- **WHEN** an application's dependency manifest and lockfile disagree
- **THEN** the install step of that application fails

### Requirement: API quality gates
The active gates SHALL include, for the API: formatting check, lint, type check of the source and test code, unit tests and the production build.

#### Scenario: Type error in the API
- **WHEN** a pull request introduces a TypeScript error in API source or test code
- **THEN** an API gate fails and the pull request is blocked

#### Scenario: Unformatted API file
- **WHEN** a pull request contains an API file that does not follow the formatting rules
- **THEN** the formatting check fails without rewriting the file

### Requirement: Web application quality gates
The active gates SHALL include, for the web application: formatting check, lint, type checking of TypeScript and templates by the Angular compiler with strict template checking, unit tests run non-interactively and the production build. A TypeScript-only check MUST NOT be the only type verification.

#### Scenario: Template type error
- **WHEN** a pull request binds a template to a property or input that does not exist on the component
- **THEN** the web type checking gate fails and the pull request is blocked

#### Scenario: Unit tests do not wait for input
- **WHEN** the web unit test gate runs in CI
- **THEN** it runs every test once and exits with a status reflecting the result, without entering watch mode

### Requirement: Database-backed tests run against PostgreSQL 17
Integration tests that need a database SHALL run against a disposable PostgreSQL 17 created for that pipeline run, with credentials generated for the run, and MUST NOT have access to any HML or PROD connection setting.

#### Scenario: Ephemeral database
- **WHEN** the integration test gate finishes, whether it passes or fails
- **THEN** its database is discarded, and no HML or PROD connection setting was available to it

### Requirement: Tenant isolation gates once the capability exists
Once database-backed business tables exist, the active gates SHALL include the tenant isolation checks that ADR-002 makes mandatory (two-school isolation suite, catalog detector and unscoped-client watch), with behavioural assertions executed through the runtime application role.

#### Scenario: Business table without RLS
- **WHEN** a pull request adds a business table without row-level security enabled and forced
- **THEN** the catalog detector gate fails and the pull request is blocked

#### Scenario: Isolation tests use the runtime role
- **WHEN** the isolation suite runs
- **THEN** its behavioural assertions execute through the application runtime role, not the schema owner or a superuser

### Requirement: Gates are activated incrementally and removed only by approved change
A gate SHALL become required in the same change that delivers the capability it verifies, and MUST NOT require tests for capabilities that do not exist yet. A versioned inventory SHALL list the required gates. Removing or weakening one MUST reference an approved change and update that inventory in the same pull request.

#### Scenario: Capability not yet implemented
- **WHEN** the pipeline runs before any tenant-scoped table exists
- **THEN** no gate fails because tenant isolation tests are absent

#### Scenario: Gate removal
- **WHEN** a pull request removes a required gate or makes it optional
- **THEN** the same pull request updates the gate inventory and references the approved change that decided it, and the review rejects it otherwise

#### Scenario: Inventory matches the protection rules
- **WHEN** the gate inventory is compared with the checks required by the main branch protection
- **THEN** both list the same gates

### Requirement: Specification validation gate
The active gates SHALL validate the OpenSpec changes and specifications in strict mode, and the gate MUST fail on any validation error or warning.

#### Scenario: Malformed scenario
- **WHEN** a pull request adds a requirement without a WHEN/THEN scenario
- **THEN** the specification validation gate fails

### Requirement: Secret scanning over the full history
The active gates SHALL scan the complete git history reachable from the pull request, and from the main branch after each merge, for committed secrets. A detected secret MUST fail the gate even if a later commit removed it.

#### Scenario: Secret removed in a later commit
- **WHEN** a pull request adds a credential in one commit and deletes it in a later commit
- **THEN** the secret scanning gate fails

#### Scenario: Allow-listed false positive
- **WHEN** a finding is allow-listed
- **THEN** the allow-list entry identifies that specific finding with a reason, and an entry matching whole files or directories is rejected in review

### Requirement: Shared vulnerability policy
Dependency audits and image scans SHALL apply one versioned policy: any high or critical vulnerability fails the gate, unless an exception in the shared exception file records its identifier, scope, reason and an expiry date at most 90 days ahead. The gate MUST check the expiry automatically.

#### Scenario: High-severity vulnerability in a dependency
- **WHEN** an application dependency has a known high or critical vulnerability without a valid exception
- **THEN** the dependency audit gate fails

#### Scenario: Exception expires
- **WHEN** the expiry date of a recorded exception has passed
- **THEN** the gate fails for that vulnerability without anyone editing the exception

#### Scenario: Invalid exception
- **WHEN** an exception lacks a reason, a scope or an expiry date, or its expiry is more than 90 days after it was recorded
- **THEN** the gate fails

#### Scenario: Same policy for dependencies and images
- **WHEN** the same vulnerability is found by the dependency audit and by the image scan
- **THEN** both apply the same severity threshold and the same exception entry

### Requirement: Static security analysis
The active gates SHALL include static security analysis of the API and web source code. Findings at or above high severity MUST block the merge until they are fixed or dismissed with a recorded reason visible in the repository's security findings.

#### Scenario: High-severity finding
- **WHEN** a pull request introduces code flagged with a high-severity security finding
- **THEN** the pull request is blocked until the finding is fixed or dismissed with a reason

### Requirement: Pull requests from forks run safely
Pull requests from forks SHALL run every gate without access to any secret and with a read-only repository token. Workflows MUST NOT execute pull request code under triggers that grant secrets or write permissions, and runs from first-time outside contributors MUST wait for maintainer approval.

#### Scenario: Pull request from a fork
- **WHEN** a pull request from a fork runs the pipeline
- **THEN** every gate can run to completion, and no secret, registry write permission or deployment permission is available to it

#### Scenario: First-time contributor
- **WHEN** a first-time outside contributor opens a pull request
- **THEN** its workflows do not run until a maintainer approves them

### Requirement: Least-privilege pipeline permissions
Every pipeline job SHALL declare the minimum repository permissions it needs, and the default for jobs that declare none MUST be read-only.

#### Scenario: Job without declared permissions
- **WHEN** a pipeline job does not declare a permission
- **THEN** it has no write access to the repository, packages, deployments or security findings

### Requirement: Immutable references for pipeline dependencies
Third-party actions SHALL be referenced by full commit SHA and container images used by the pipeline by digest. An automated check that parses the pipeline definitions MUST fail on any other reference, and a versioned inventory MUST list the tools that pipeline steps download or run.

#### Scenario: Action referenced by tag
- **WHEN** a pipeline definition references a third-party action by a tag or branch
- **THEN** the pinning check fails

#### Scenario: Image used inside a step
- **WHEN** a pipeline step runs a container image or downloads a tool that is not in the inventory, or not pinned by digest or exact version
- **THEN** the pull request is rejected until the inventory and the reference are corrected
