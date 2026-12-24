# migration-execution Specification

## Purpose

Defines how database schema migrations are executed during SchoolFlow deliveries: in a dedicated, controlled step that alone holds the schema owner credentials, after verifying the recorded history and the schema state, in a defined order relative to the application deployment, and compatible with the version already running.

## Requirements

### Requirement: Migrations run in a dedicated step
Schema migrations SHALL run in a dedicated, short-lived process, separate from the API runtime, started explicitly by the deployment. The API MUST NOT apply or create schema changes when it starts or while it runs.

#### Scenario: API startup does not migrate
- **WHEN** the API starts against a database with pending migrations
- **THEN** it applies none of them, and they remain pending until the migration step runs

#### Scenario: Migration process ends
- **WHEN** the migration step finishes, successfully or not
- **THEN** its process exits and no long-running process keeps the schema owner credentials

### Requirement: Migrations run with the schema owner role only
The migration step SHALL connect with the schema owner role defined by ADR-002, and that role's credentials MUST be available only to the migration step of the target environment, for the duration of that step.

#### Scenario: Owner credentials are scoped to one migration run
- **WHEN** the HML migration step runs
- **THEN** it receives only the HML owner credentials, they are not written to the host's persistent configuration, and no other job or container of the deployment receives them

#### Scenario: Runtime role cannot migrate
- **WHEN** a schema change is attempted with the runtime application role
- **THEN** PostgreSQL rejects it with a permission error

### Requirement: Migration history is verified before applying
Before applying anything, the migration step SHALL compare the database's recorded migration history with the release's migrations, and MUST refuse to apply any migration when the recorded history contains a failed or unfinished migration, a migration absent from the release, or a migration whose checksum differs from the release's file.

#### Scenario: Unfinished or failed migration recorded
- **WHEN** the history records a migration that started but did not finish, or that is marked as failed
- **THEN** the step applies nothing and reports the migration's name and state

#### Scenario: Applied migration missing from the release
- **WHEN** the history records an applied migration that does not exist in the release
- **THEN** the step applies nothing and reports that the release is older than, or diverges from, the database

#### Scenario: Checksum mismatch
- **WHEN** an applied migration's recorded checksum differs from the checksum of the same migration in the release
- **THEN** the step applies nothing and reports the migration whose content changed

### Requirement: Prisma drift check uses an ephemeral shadow database
Before applying migrations, the migration step SHALL compare the live schema with the schema produced by the release's applied migrations, for the objects the migration tool represents, using an ephemeral shadow database created for that step only. It MUST stop on any difference.

#### Scenario: Out-of-band column
- **WHEN** a column was added to a table manually, outside any migration
- **THEN** the drift check reports it and the step applies nothing

#### Scenario: Shadow database lifecycle
- **WHEN** the migration step finishes, successfully or not
- **THEN** its shadow database and the temporary credentials created for it no longer exist, and the shadow database never ran inside the environment's database instance

### Requirement: Catalog state is verified directly before applying
Before applying migrations, the migration step SHALL compare the live PostgreSQL catalog with the expected catalog of the release currently deployed, covering what the migration tool does not represent: row-level security enabled and forced, policies, functions, roles and memberships, grants, default privileges, schemas and extensions. It MUST stop on any difference.

#### Scenario: Policy changed out of band
- **WHEN** a tenant policy was altered or dropped manually
- **THEN** the catalog check reports the policy and the step applies nothing

#### Scenario: Unexpected extension or grant
- **WHEN** the live database has an extension or a grant that the expected catalog does not list
- **THEN** the catalog check reports it and the step applies nothing

### Requirement: Migrations are atomic unless marked otherwise
Each migration SHALL apply all of its statements in a single transaction, or be explicitly marked non-transactional and reviewed as such. This behaviour MUST be demonstrated by automated tests on the pinned migration tool and PostgreSQL versions before migrations run in a remote environment, and never assumed.

#### Scenario: Failure inside an atomic migration
- **WHEN** a statement of an atomic migration fails
- **THEN** none of that migration's statements remain applied, and the migration is recorded as failed

#### Scenario: Non-transactional migration fails
- **WHEN** a migration marked as non-transactional fails after some statements took effect
- **THEN** it is recorded as failed, and the failure report states that the schema may be partially changed and must be inspected

#### Scenario: Atomicity not yet demonstrated
- **WHEN** a migration fails and the atomicity tests have not passed for the pinned versions
- **THEN** the failure is treated as possibly partial and requires the same inspection as a non-transactional migration

### Requirement: Migrations run before the new application version
For every deployment, the migration step, including its verifications, SHALL complete successfully before any container of the new API version starts. A deployment without pending migrations MUST still run the verifications.

#### Scenario: Ordered deployment
- **WHEN** a release with a new migration is deployed
- **THEN** the migration is applied first, and only afterwards are the new API containers started

#### Scenario: No pending migrations
- **WHEN** a release without new migrations is deployed
- **THEN** the migration step verifies the history and the schema, reports that the schema is up to date, and the deployment continues

### Requirement: Migrations apply in a fixed, recorded order
Migrations SHALL be applied in the order defined by the repository, each at most once per database, and the database MUST record which migrations have been applied, with their checksums.

#### Scenario: Repeated migration step
- **WHEN** the migration step runs twice for the same release
- **THEN** the second run applies nothing and reports the schema as up to date

### Requirement: A failed migration blocks further attempts until resolved
If the migration step fails, the deployment SHALL stop before starting the new application version and keep the previous version running. No later migration attempt MUST run in that environment until an operator records a resolution for the failed migration.

#### Scenario: Migration error
- **WHEN** a migration fails while being applied
- **THEN** the new API version is not started, the previous version keeps serving, and the failure is reported with the failing migration's name

#### Scenario: Next deployment after a failure
- **WHEN** a new deployment reaches the migration step while a failed migration has no recorded resolution
- **THEN** the step refuses to apply anything and reports the unresolved failure

#### Scenario: Recorded resolution
- **WHEN** the operator has fixed the cause and recorded the failed migration as rolled back or as applied, according to the inspected schema state
- **THEN** the next migration step verifies the history again before applying anything

### Requirement: Migrations stay compatible with the running version
Each migration SHALL keep the schema usable by the application version currently deployed (the previous release). Destructive changes (dropping or renaming columns and tables, adding non-nullable columns without defaults, narrowing types) MUST be split into an expand step and a later contract step, in separate releases.

#### Scenario: Column rename
- **WHEN** a column must be renamed
- **THEN** one release adds the new column and keeps both in sync, and a later release, deployed after no running version reads the old column, removes it

### Requirement: PROD migrations require a fresh backup
A PROD deployment that applies at least one migration SHALL take and verify a backup of the PROD database immediately before the migration step, and MUST NOT run the migration if the backup fails.

#### Scenario: Backup failure
- **WHEN** the pre-migration backup fails or cannot be verified
- **THEN** no migration runs, PROD keeps the previous version, and the deployment is recorded as failed

### Requirement: Schema changes are never reverted automatically
No deployment, rollback or recovery process SHALL run reverse migrations automatically. Reverting a schema change MUST be a new forward migration, or a restore from backup decided by an operator.

#### Scenario: Application rollback after a migration
- **WHEN** an application rollback is performed after a release applied migrations
- **THEN** the schema stays as migrated, and the previous application version runs on it
