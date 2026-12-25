## ADDED Requirements

### Requirement: Each application is gated independently
The pipeline SHALL install, verify and build each application of the monorepo separately, from that application's own directory, manifest and lockfile. A gate result MUST identify the application it verified, and a failure in one application MUST NOT be reported as a failure of another.

#### Scenario: Failure in one application
- **WHEN** a pull request breaks a gate of the web application only
- **THEN** the failing check names the web application, and the API gates report their own result

#### Scenario: Application without root workspace
- **WHEN** the pipeline installs dependencies
- **THEN** each application is installed from its own lockfile, and no install reads or writes a lockfile at the repository root

### Requirement: Required gates always report a status
Every required gate SHALL run and report a final status on every pull request targeting the main branch, regardless of which files changed. Required gates MUST NOT be skipped by path filters or conditions that leave the check pending or absent.

#### Scenario: Documentation-only pull request
- **WHEN** a pull request changes only documentation files
- **THEN** every required gate still runs and reports a final status, and the pull request is not left waiting for a check that never starts

### Requirement: Pipeline caches do not cross trust boundaries
Pipeline caches SHALL hold only data that is verified again after restore. Dependency caches MUST be keyed by the hash of the lockfile they serve, MUST NOT contain installed dependency trees or build outputs, and MUST NOT let a cache written by a pull request be restored on the main branch. A restored cache MUST NOT bypass the integrity check of the dependencies against the lockfile.

#### Scenario: Lockfile changes
- **WHEN** a pull request changes an application's lockfile
- **THEN** the dependency cache for that application is not reused from the previous lockfile, and the install verifies every package against the new lockfile

#### Scenario: Cache written by a pull request
- **WHEN** a pull request run writes a dependency cache
- **THEN** runs on the main branch never restore that cache

#### Scenario: Tampered cache entry
- **WHEN** a restored cache holds a package whose content does not match the integrity recorded in the lockfile
- **THEN** the install does not use that content, and fails or downloads the package again

### Requirement: Declared runtime version
The runtime version used by the pipeline SHALL be an exact version read from a single versioned file in the repository, and every job that installs or runs an application MUST use that same version. The declared version MUST satisfy the runtime range declared by the repository's manifests.

#### Scenario: Runtime version changes
- **WHEN** a pull request changes the declared runtime version
- **THEN** every application job runs on the new version, and no job keeps a version defined elsewhere

#### Scenario: Runtime outside the declared range
- **WHEN** the declared runtime version does not satisfy the runtime range of a manifest
- **THEN** a gate fails and the pull request is blocked

### Requirement: Vulnerability gate fails closed
The dependency audit gate SHALL fail whenever it cannot establish that the policy is satisfied. An unreadable or malformed policy file, an exception with an unknown or invalid field, an audit that cannot run or returns unexpected output, and a finding with an unknown severity MUST each fail the gate. The policy checker MUST be covered by automated tests that run in the same gate.

#### Scenario: Audit cannot reach the advisory source
- **WHEN** the dependency audit fails to run or returns output the checker cannot interpret
- **THEN** the gate fails instead of reporting success

#### Scenario: Malformed policy file
- **WHEN** the policy file is missing, is not valid, or contains an exception with an invalid date
- **THEN** the gate fails

#### Scenario: Checker tests fail
- **WHEN** a change breaks the policy checker so that its tests fail
- **THEN** the gate fails before any audit result is evaluated

### Requirement: Read-only token by default
The repository default for the pipeline token SHALL be read-only, and every workflow MUST declare read-only repository contents at its top level, granting additional permissions only to the job that needs them. Pipeline steps MUST NOT keep the token in the checked-out repository after checkout.

#### Scenario: New workflow without permissions
- **WHEN** a workflow is added without a permissions declaration
- **THEN** its jobs receive only read access, and the workflow check rejects it until it declares its permissions

#### Scenario: Token after checkout
- **WHEN** a later step of a job reads the git configuration of the checked-out repository
- **THEN** it finds no pipeline token stored there
