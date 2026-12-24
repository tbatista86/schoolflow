# release-promotion Specification

## Purpose

Defines how SchoolFlow releases reach homologation and then production: every release from the main branch is registered once in a durable release record, by a serialized process, and deployed to HML in main-branch order at most once per attempt, production only runs artifacts already validated in HML, every PROD deployment is explicitly approved, and every deployment is recorded.

## Requirements

### Requirement: Every release is registered once under a deterministic key
For each remote environment, one serialized process SHALL register and promote releases in a durable release record kept outside the deployment host. Each entry MUST be keyed by environment and full commit SHA. Registration MUST be idempotent, and if concurrent registrations still create several entries for one key, the earliest MUST be canonical and the others MUST be marked as duplicates and never executed.

#### Scenario: Publication retried
- **WHEN** registration runs again for a commit that already has an entry for HML
- **THEN** the existing entry is reused and no second entry is created

#### Scenario: Concurrent registrations of the same release
- **WHEN** two executions register the same environment and commit at the same time and two entries are created
- **THEN** the earliest entry is kept as canonical, the other is marked as a duplicate of it, and the release is deployed at most once

#### Scenario: Deployment run cancelled before starting
- **WHEN** the run started for a release is cancelled or superseded before it deploys anything
- **THEN** the release's entry remains pending and is deployed by a later execution

#### Scenario: Host lost
- **WHEN** the HML host is lost
- **THEN** the release record still lists every release with its manifest and last known state

### Requirement: Release entries follow defined states and transitions
A release entry SHALL be in exactly one state: pending, in progress, succeeded, failed and reverted, failed and halted, or interrupted. Only these transitions MUST be allowed: pending to in progress, set only after the host has durably recorded the start of the execution; in progress to a terminal state; failed and halted or interrupted to resolved by a recorded operator decision.

#### Scenario: Normal deployment
- **WHEN** a pending release is deployed successfully
- **THEN** its entry moves from pending to in progress and then to succeeded, with the time of each transition

#### Scenario: Failure between registration and host start
- **WHEN** the process fails after the entry was created but before the host recorded any start for that release
- **THEN** the entry is still pending, the host has no record of it, and the next execution starts it normally and only once

#### Scenario: Terminal states do not move back
- **WHEN** an execution finds a release in a terminal state
- **THEN** it does not deploy it again, and only an explicit operator redeploy or rollback creates a new deployment attempt

### Requirement: A release is processed by at most one execution at a time
Executing a release on a host SHALL require an exclusive per-environment lock held on that host for the whole execution, regardless of any pipeline concurrency or queueing feature. The host MUST refuse to execute a release key it has already started or completed, unless the request is an explicit new attempt recorded by the operator.

#### Scenario: Two executions overlap
- **WHEN** two deployment executions for HML start at the same time, for example a scheduled reconciliation and a run triggered by a merge
- **THEN** only one acquires the lock and deploys, and the other exits without changing the host or the record

#### Scenario: Duplicate request reaches the host
- **WHEN** the host receives a request for a release key that its execution journal shows as started or completed
- **THEN** it refuses the request without changing anything and reports the journaled state

### Requirement: Interrupted or unknown executions block the queue until reconciled
An entry left in progress whose execution no longer holds the lock SHALL be reconciled from the execution journal kept on the host: a completed execution is recorded with its result, and an incomplete one MUST be marked interrupted. While the outcome of an earlier execution is unknown, because the journal cannot be read or disagrees with the record, no later release MUST start.

#### Scenario: Runner lost after the host finished
- **WHEN** the pipeline runner disappears after the host completed the deployment
- **THEN** the next execution reads the host journal and records the actual result without redeploying

#### Scenario: Execution killed during migration
- **WHEN** an execution stopped while its migration step was running
- **THEN** the entry is marked interrupted, later releases wait, and the operator is notified to inspect the database

#### Scenario: Host unreachable during reconciliation
- **WHEN** an entry is in progress and the host journal cannot be read
- **THEN** the state is treated as unknown, no later release starts, and the maintainer is notified after the documented threshold

### Requirement: HML deploys pending releases in main branch order
HML deployments SHALL process releases one at a time, in the first-parent order of the main branch, without manual approval, regardless of the order in which builds finish or runs are queued. Each release MUST descend from the last release executed in HML and MUST end with its own recorded outcome. An older or non-descendant pending release MUST halt the queue for an operator decision.

#### Scenario: Two merges in quick succession
- **WHEN** releases A and B are published for consecutive commits on main while no deployment is running
- **THEN** A is deployed and verified first, then B, and each has its own outcome in the record

#### Scenario: Builds finish out of order
- **WHEN** the release of commit B is published before the release of its first-parent predecessor A, whose build is still running
- **THEN** B waits until A is published and deployed, even if B's run entered the pipeline queue first

#### Scenario: Pending releases are drained
- **WHEN** a deployment execution starts and finds several pending releases
- **THEN** it deploys them in main branch order until none is pending or the queue halts

#### Scenario: Release does not descend from the last executed release
- **WHEN** the next pending release is not a descendant of the last release executed in HML, or is older than it
- **THEN** it is not deployed, the queue halts, and the operator must record a resolution

### Requirement: Pending releases are reconciled
The platform SHALL periodically check the release record for HML releases that stayed pending or in progress longer than a documented threshold, and either deploy or reconcile them in order, or notify the maintainer.

#### Scenario: Stuck pending release
- **WHEN** a release stays pending longer than the threshold
- **THEN** the reconciliation deploys it in order or, if the queue is halted, notifies the maintainer with the release and the reason

### Requirement: The HML queue halts when a human decision is needed
When an HML deployment ends failed and halted or interrupted (for example a migration failure, a failed compatibility check or a failed automatic revert), later releases SHALL stay pending and MUST NOT be deployed until the operator records a resolution.

#### Scenario: Migration failure halts the queue
- **WHEN** release A fails in its migration step and release B is pending
- **THEN** B is not deployed, the queue is shown as halted with A's failure, and deployment resumes only after the operator records a resolution

#### Scenario: Reverted failure does not halt the queue
- **WHEN** release A fails its smoke tests and HML is automatically reverted to the last successful release
- **THEN** A is recorded as failed and reverted, it is ineligible for PROD, and the next pending release is deployed

### Requirement: PROD only runs releases verified in HML
A release SHALL be eligible for PROD only if the same release, identified by the same image digests, succeeded in HML with every applicable verification, including its compatibility evidence. A forward promotion MUST descend from the release running in PROD. An older release MUST reach PROD only through the rollback path.

#### Scenario: Promote a verified release
- **WHEN** a PROD deployment is requested for a release that succeeded in HML
- **THEN** the deployment proceeds to the approval step

#### Scenario: Release never verified in HML
- **WHEN** a PROD deployment is requested for a release that was not deployed to HML, or whose HML entry is not succeeded
- **THEN** the request is rejected before approval and nothing is deployed

#### Scenario: Promotion of an older release
- **WHEN** a forward promotion is requested for a release that is an ancestor of, or unrelated to, the release running in PROD
- **THEN** the request is rejected, and the operator is directed to the rollback path with its compatibility evidence

### Requirement: Promotion reuses the exact artifact
A PROD deployment SHALL use the same image digests that were verified in HML. The pipeline MUST NOT rebuild, retag to a different digest or otherwise produce a new artifact for PROD.

#### Scenario: Digest equality
- **WHEN** a release is deployed to PROD
- **THEN** the web, API and migration image digests running in PROD are identical to the ones verified in HML for that release

### Requirement: PROD deployments require explicit approval
Every PROD deployment, including a rollback, SHALL wait for explicit approval from a configured reviewer, given after the request. It MUST NOT start if the approval is rejected or not given within the allowed time.

#### Scenario: Approval granted
- **WHEN** a configured reviewer approves a pending PROD deployment
- **THEN** the deployment starts, and the approver and the time are recorded

#### Scenario: Approval rejected or expired
- **WHEN** the approval is rejected or not given within the allowed time
- **THEN** the deployment does not start and PROD is unchanged

### Requirement: Approval records do not overstate separation of duties
Each PROD deployment record SHALL show both the actor who requested it and the reviewer who approved it, so that a self-approval is identifiable. The approval MUST NOT be described as separation of duties unless two independent reviewers are configured and self-approval is prevented.

#### Scenario: Single maintainer approves their own request
- **WHEN** the only configured reviewer approves a PROD deployment they requested
- **THEN** the deployment proceeds and its record shows the same identity as requester and approver

#### Scenario: Independent reviewers configured
- **WHEN** at least two independent reviewers are configured and self-approval prevention is enabled
- **THEN** the requester of a PROD deployment cannot approve it

### Requirement: Deployments originate only from the protected main branch
Deployments to HML and PROD SHALL originate only from pipeline runs on the protected main branch. PROD secrets MUST be available only to the approved PROD deployment job.

#### Scenario: Deployment from another branch
- **WHEN** a pipeline run from any branch other than main attempts to deploy to HML or PROD
- **THEN** the environment refuses the deployment and exposes none of its secrets

### Requirement: Deployments to an environment are serialized
At most one deployment SHALL run against a given environment at a time, and a deployment in progress MUST NOT be cancelled by a newer one. Pipeline queueing MAY reduce cancelled runs, but MUST NOT be relied on for ordering or uniqueness.

#### Scenario: New release during a deployment
- **WHEN** a new release is published while another release is being deployed to HML
- **THEN** the running deployment completes, and the new release waits as pending

### Requirement: Every deployment is recorded
Each deployment attempt SHALL be recorded with the environment, the release commit, the manifest, the image digests, the migrations applied, the compatibility evidence, who requested and who approved it, the start and end time, and the outcome.

#### Scenario: Audit what runs in PROD
- **WHEN** an operator asks which release is running in PROD and who approved it
- **THEN** the deployment record answers with the commit, the digests, the approver and the time, without inspecting the host
