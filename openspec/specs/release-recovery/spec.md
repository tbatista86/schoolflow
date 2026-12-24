# release-recovery Specification

## Purpose

Defines how SchoolFlow recovers from a bad release or from data loss, keeping three paths distinct: application rollback to a previous release, schema correction by a new forward migration, and database restore from complete, encrypted, external and tested backups.

## Requirements

### Requirement: Recovery paths are distinct and recorded
Recovery SHALL use one of three distinct paths: application rollback, schema correction by a new forward migration, or database restore from backup. Each recovery MUST be recorded with the path used, and an application rollback MUST NOT be treated as reverting the database.

#### Scenario: Application rollback record
- **WHEN** an application rollback completes
- **THEN** its record states that only the application changed and lists the migrations that remain applied

### Requirement: Application rollback to a previous release
An operator SHALL be able to redeploy any retained release previously verified in the same environment, selected from the deployment records, without building new images. A PROD rollback MUST go through the same approval as any PROD deployment.

#### Scenario: Roll back the API
- **WHEN** an operator selects the previous verified release for PROD and the rollback is approved
- **THEN** PROD runs that release's exact image digests, and the rollback is recorded as a deployment

#### Scenario: Release not retained
- **WHEN** the selected release's images are no longer in the registry
- **THEN** the rollback is refused before anything changes

### Requirement: Rollback requires schema compatibility evidence
An application rollback SHALL NOT run migrations. Rolling back to the immediate predecessor requires the current release's recorded compatibility evidence. Rolling back further MUST require both recorded evidence from an on-demand compatibility check for that pair of releases and explicit operator confirmation.

#### Scenario: Rollback to the immediate predecessor
- **WHEN** the current release has passed compatibility evidence and the target is its predecessor
- **THEN** the rollback proceeds and reports the migrations the target release does not know

#### Scenario: Rollback further back without evidence
- **WHEN** the target release is older than the immediate predecessor and no passed compatibility evidence exists for it on the current schema
- **THEN** the rollback is refused, even if an operator confirms it

#### Scenario: Rollback further back with evidence
- **WHEN** passed compatibility evidence exists for the target on the current schema and the operator confirms
- **THEN** the rollback proceeds, and its record references the evidence and the confirmation

### Requirement: Automatic revert only with compatibility evidence
When a deployment fails after the new version started, the environment SHALL revert automatically to the last successful release only if the failed release applied no migrations or has passed compatibility evidence, and that release's images are retained. Otherwise it MUST stop and alert the operator.

#### Scenario: Smoke failure with compatible migrations
- **WHEN** smoke tests fail for a release whose migrations have passed compatibility evidence
- **THEN** the last successful release is redeployed automatically and both outcomes are recorded

#### Scenario: No compatibility evidence
- **WHEN** a deployment fails after the switch and the failed release has migrations without passed compatibility evidence
- **THEN** no automatic revert happens, the environment is left as is, and the operator is alerted to decide

#### Scenario: Failure before the switch
- **WHEN** a deployment fails in the migration step or in a verification before the new version starts
- **THEN** no revert is needed, because the previous version is still running

### Requirement: Database rollback is an explicit operator decision
Reverting the database SHALL be done only by a forward corrective migration or by a restore from backup, each decided and recorded by an operator. A restore MUST state the backup used and the expected data loss window before it starts.

#### Scenario: Restore decision
- **WHEN** an operator decides to restore PROD from a backup
- **THEN** the decision records the backup used, the time range of data that will be lost and the reason, before the restore starts

### Requirement: PROD restore is performed side by side
A PROD restore SHALL write into a new database instance and volume, pass the completeness, catalog and isolation checks there, and only then replace the live database. The previous volume MUST be kept until an operator explicitly discards it.

#### Scenario: Restore verified before the switch
- **WHEN** a PROD restore completes in the new instance
- **THEN** the API is switched to it only after the checks pass, and the previous volume remains available

#### Scenario: Restore fails its checks
- **WHEN** the restored instance fails any check
- **THEN** the live database is not replaced and the operator is alerted

### Requirement: PROD backups are automatic, external and encrypted
PROD SHALL be backed up automatically at least once a day and before every migration. Backups MUST be encrypted before leaving the host and stored with a provider or region independent of the host, with upload credentials that cannot delete or overwrite existing backups.

#### Scenario: Host lost
- **WHEN** the PROD host and its disks are lost
- **THEN** the latest backup is available from the external storage, no older than the backup interval

#### Scenario: Backup credentials compromised on the host
- **WHEN** the upload credentials stored on the host are used to delete or overwrite an existing backup
- **THEN** the storage refuses the operation or keeps the previous version

### Requirement: Backup encryption keys remain recoverable
The private key that decrypts backups SHALL be kept outside the host and outside the deployment secret stores, in at least two independent copies, so that recovery depends on no single person, device or location. Every key that encrypted a retained backup MUST stay available. When a copy becomes unavailable, it MUST be re-created from the surviving copy within a documented deadline.

#### Scenario: Host and pipeline compromised
- **WHEN** the host and the deployment secrets are disclosed
- **THEN** no backup can be decrypted with what was disclosed

#### Scenario: Key rotation
- **WHEN** the encryption key is rotated
- **THEN** new backups use the new key, and the old private key is kept until the last backup encrypted with it leaves retention

#### Scenario: Maintainer or device unavailable
- **WHEN** the maintainer, their device or one storage location is unavailable
- **THEN** the other copy, held by a different custodian or in a different location, still decrypts a backup

#### Scenario: One copy lost
- **WHEN** a copy is found unavailable
- **THEN** the loss is recorded, a replacement copy is created from the surviving one and tested within the deadline, and if no copy of the current key survives, the key is rotated and a new backup is taken immediately

### Requirement: Backup key copies are tested and their access verified
Each copy of the backup key SHALL be tested independently, by decrypting and restoring a backup produced by the backup mechanism on a disposable instance, before PROD activation (with a synthetic backup), after every rotation and at least once a year, and access to each copy MUST be verified at least every quarter. Every test and verification MUST record which copy was used, who performed it, the key fingerprint, the time and the result.

#### Scenario: Before PROD activation
- **WHEN** PROD activation is requested
- **THEN** it is refused unless each copy of the current key has a recorded successful independent restore test using a synthetic backup produced by the backup mechanism

#### Scenario: After rotation
- **WHEN** a new key is put into use
- **THEN** each of its copies is tested independently against a backup encrypted with it, and the results are recorded per copy

#### Scenario: Quarterly access verification overdue
- **WHEN** a copy has no recorded access verification in the last quarter
- **THEN** the maintainer is alerted

### Requirement: Backups are complete under row-level security
A backup SHALL contain every row of every school, regardless of row-level security, and MUST fail instead of producing partial output. The per-table row counts used to verify it MUST be taken in the same consistent snapshot as the dump.

#### Scenario: Identity subject to RLS
- **WHEN** a backup is attempted with an identity whose reads are filtered by forced row-level security
- **THEN** the backup fails with an error, and no file is published as a valid backup

#### Scenario: Counts match the snapshot
- **WHEN** a backup completes
- **THEN** its manifest holds the row count of each business table read in the dump's snapshot, and a restore of that backup has exactly those counts

### Requirement: Backup retention follows release retention
PROD SHALL keep at least seven daily and four weekly backups. A pre-migration backup MUST be kept until two later PROD releases succeeded and at least 30 days passed. Each backup MUST record the release deployed when it was taken.

#### Scenario: Retention applied
- **WHEN** the backup storage is inspected
- **THEN** it holds at least the last seven daily and the last four weekly backups, and every pre-migration backup still within its window

#### Scenario: Backup names its release
- **WHEN** a backup is selected for a restore
- **THEN** its manifest names the release that was deployed, so the matching application release can be redeployed with it

### Requirement: Restores are tested regularly
A PROD backup SHALL be restored into an isolated, disposable instance at least once a month and after any change to the backup procedure. The restored database MUST pass the row count, catalog and behavioural tenant isolation checks, the last executed with the runtime role.

#### Scenario: Monthly restore drill
- **WHEN** the restore drill runs
- **THEN** the backup restores without errors, the counts match its manifest, the catalog matches the expected catalog of its release, and the drill result and duration are recorded

#### Scenario: Behavioural isolation on the restored data
- **WHEN** the drill connects to the restored database with the runtime role
- **THEN** a query without a school context returns no rows, a query in one school's context returns only that school's rows, and a write with another school's identifier is rejected

#### Scenario: Restore drill failure
- **WHEN** a backup cannot be restored or fails any check
- **THEN** the maintainer is alerted and the backup is not counted as valid

### Requirement: Recovery objectives are provisional until measured
PROD SHALL have a documented recovery point objective and recovery time objective, labelled provisional until validated. Restore drills MUST measure the restore time against the objective, and the host rebuild time MUST be measured at least once before PROD activation.

#### Scenario: Restore slower than the objective
- **WHEN** a restore drill takes longer than the recovery time objective
- **THEN** the result is recorded as a breach and the maintainer is alerted

#### Scenario: Objective not yet validated
- **WHEN** the objectives are read before any drill has measured them
- **THEN** they are marked as provisional targets, not as guarantees
