# release-artifacts Specification

## Purpose

Defines how SchoolFlow container images are built, identified, published, verified and retained, so that every deployed artifact is selected by immutable content digest, protected against tag overwrite and traced back to the exact commit and build that produced it.

## Requirements

### Requirement: Release images are built only from main after the gates pass
Release images SHALL be built only from a commit on the main branch whose required quality gates have passed. Images built for pull requests MUST NOT be published to the release registry.

#### Scenario: Merge to main
- **WHEN** a pull request is merged into main and its gates pass on the merge commit
- **THEN** one set of release images is built for that commit

#### Scenario: Pull request build
- **WHEN** a pull request builds images to validate its container definitions
- **THEN** those images are discarded and never pushed to the release registry

### Requirement: A release is a fixed set of images described by a manifest
A release SHALL consist of the web, API and migration images built from the same commit in the same pipeline run, described by a release manifest that records the commit, the three image digests, the build run and the build time. The manifest MUST NOT change after publication, and its own hash MUST be stored in the release record so that any altered copy is detected.

#### Scenario: Release composition
- **WHEN** a release manifest is read
- **THEN** it lists exactly one digest for each of the web, API and migration images, all built from the commit it names

#### Scenario: Manifest is immutable
- **WHEN** the pipeline runs again for the same commit
- **THEN** the published manifest of that commit is not replaced by one with different digests

#### Scenario: Altered manifest copy
- **WHEN** a deployment receives a manifest whose hash differs from the one stored in the release record
- **THEN** the deployment is refused before anything changes on the host

### Requirement: Release tags are protected against overwrite
Every release image SHALL carry a tag derived from the full 40-character commit SHA. Content is immutable only through its digest. Unless native tag immutability of the registry is proven and enabled, tag protection is operational: the publishing job MUST refuse to push an existing tag, only the release workflow MUST write release packages, and the residual risk of a tag being repointed by another privileged actor MUST be documented.

#### Scenario: Tag lookup
- **WHEN** an operator looks up the images of commit `<sha>`
- **THEN** each release image is found under a tag containing the full `<sha>`

#### Scenario: Existing tag
- **WHEN** the pipeline would push a release tag that already exists in the registry
- **THEN** the push is refused and the pipeline fails, unless the existing tag already points to the identical digest

#### Scenario: Write access to packages
- **WHEN** the access settings of the release packages are inspected
- **THEN** write access is granted only to the release workflow of this repository, and no long-lived personal token with package write scope is used by the pipeline

#### Scenario: Tag repointed outside the release workflow
- **WHEN** a release tag is changed by an actor other than the release workflow
- **THEN** running and future deployments are unaffected because they use the manifest digests, and the next registry consistency check reports the mismatch

### Requirement: Deployments reference images by digest
Deployments to HML and PROD SHALL reference every image by its content digest, taken from the release manifest. A tag MUST NOT be used to select what runs in a remote environment, so that a moved tag cannot change a deployment.

#### Scenario: Running image matches the manifest
- **WHEN** the containers of a remote environment are inspected after a deployment
- **THEN** every running image digest equals the digest in the manifest of the deployed release

### Requirement: Images carry verifiable provenance
Every release image SHALL embed standard metadata naming the source repository, commit SHA and build time, and SHALL have a signed build provenance attestation identifying the repository, commit and release workflow that built it.

#### Scenario: Trace an image back to its source
- **WHEN** an operator inspects the metadata and the attestation of a running image
- **THEN** both name the same repository and commit, and that commit exists on the main branch

### Requirement: Provenance is verified before deployment
Before any deployment to HML or PROD, the pipeline SHALL verify the build provenance attestation of each image digest in the manifest, and MUST refuse to deploy a digest without a valid attestation from this repository's release workflow on the main branch.

#### Scenario: Image pushed outside the release workflow
- **WHEN** a manifest references a digest that was not built and attested by the release workflow
- **THEN** the deployment is refused before anything changes on the host

### Requirement: Images contain no secrets
Release images SHALL NOT contain credentials, private keys, environment files or any environment-specific secret, in any layer.

#### Scenario: Layer inspection
- **WHEN** the layers and build history of a release image are scanned for secrets
- **THEN** no credential, private key or environment file is found

### Requirement: Runtime images contain only what the runtime needs
The API and web runtime images SHALL exclude development dependencies, test code and build tooling. Schema migration tooling and migration files MUST live only in the migration image.

#### Scenario: Migration tooling not in the API image
- **WHEN** the API runtime image is inspected
- **THEN** it does not contain the schema migration command-line tool or the migration files

#### Scenario: No development dependencies
- **WHEN** the installed packages of the API runtime image are listed
- **THEN** none of the API's development dependencies is present

### Requirement: Images are scanned under the shared vulnerability policy
Release images SHALL be scanned for known vulnerabilities before publication, under the same versioned vulnerability policy and exception file used by the dependency audit. Publication MUST fail whenever that policy fails.

#### Scenario: Critical vulnerability in a base image
- **WHEN** the scan finds a high or critical vulnerability without a valid exception
- **THEN** the images are not published and no deployment starts

#### Scenario: Expired image exception
- **WHEN** the expiry date of an exception used by the image scan has passed
- **THEN** the next release build fails for that vulnerability

### Requirement: Release retention is objective
The registry SHALL retain the images of every release ever deployed to PROD, of every release deployed to HML in the last 90 days, of at least the 20 most recent HML releases, and of the running and last successful release of each environment. It MUST also retain any release whose schema matches a retained backup or that is referenced by a compatibility record.

#### Scenario: Registry cleanup
- **WHEN** old images are cleaned up from the registry
- **THEN** no image covered by any of the retention rules is deleted, and the cleanup lists what it removed

#### Scenario: Images for a retained backup
- **WHEN** a retained backup was taken while release R was deployed
- **THEN** the images of release R are still in the registry, so the backup can be restored together with the application that matches its schema

#### Scenario: Rollback target retained
- **WHEN** an environment needs to roll back to its last successful release
- **THEN** that release's images and manifest are still available, whatever its age
