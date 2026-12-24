# deployment-environments Specification

## Purpose

Defines the SchoolFlow environments (local development, homologation and production) and the isolation and configuration guarantees that keep each environment's data, credentials, networks and settings independent of the others.

## Requirements

### Requirement: Three named environments
The delivery platform SHALL define exactly three environments: DEV (local development), HML (homologation, the first remote environment) and PROD (production). Every deployment, secret and configuration value MUST belong to exactly one of them.

#### Scenario: Deployment target is always a named environment
- **WHEN** a deployment is requested
- **THEN** it targets exactly one of HML or PROD, and a request without a target environment, or with any other name, is rejected before anything is deployed

#### Scenario: DEV is never a deployment target
- **WHEN** the delivery pipeline runs
- **THEN** it never deploys to DEV, which runs only on a developer's machine

### Requirement: DEV runs locally without paid infrastructure
DEV SHALL run entirely on the developer's machine with a local PostgreSQL 17, and MUST NOT require any remote service, cloud account or paid resource to build, run or test the applications.

#### Scenario: Offline local setup
- **WHEN** a developer follows the documented local setup on a machine with the prerequisites installed
- **THEN** the database, the API and the web application run locally without credentials for any remote environment

#### Scenario: DEV credentials are local placeholders
- **WHEN** the repository is inspected
- **THEN** the only database credentials it contains are local placeholders documented as examples, and none of them is valid for HML or PROD

### Requirement: Dedicated database instance per remote environment
HML and PROD SHALL each run their own PostgreSQL instance, with their own data volume, roles and credentials. No database instance, role, volume or backup MUST be shared between HML and PROD.

#### Scenario: HML cannot reach PROD data
- **WHEN** a process running in the HML stack tries to connect to the PROD database
- **THEN** the connection cannot be established, because no HML container shares a network with the PROD database and HML holds no PROD credentials

#### Scenario: Resetting HML leaves PROD untouched
- **WHEN** the HML database instance and its volume are removed and recreated
- **THEN** PROD data, roles and backups are unchanged

### Requirement: Distinct credentials per environment
Every secret (database passwords, signing keys, deploy keys and tokens) SHALL have a distinct value in each environment. A secret value MUST NOT be reused across DEV, HML and PROD.

#### Scenario: Leaked HML secret does not open PROD
- **WHEN** an HML secret is disclosed
- **THEN** that value grants no access to PROD, and rotating it requires no PROD change

### Requirement: Separate stacks and private networks per environment
Each remote environment SHALL run as its own application stack with its own private networks. HML and PROD MUST NOT share any private application or database network.

#### Scenario: Stacks restart independently
- **WHEN** the HML stack is stopped, upgraded or removed
- **THEN** the PROD stack's containers keep running and keep serving requests through the entry point

#### Scenario: No shared private network
- **WHEN** the container networks of the host are inspected
- **THEN** no network contains both an HML container and a PROD container, except the entry point's attachments described in the entry point requirement

### Requirement: Entry point reaches only web and API services
The public entry point SHALL be attached only to the networks that expose the web and API services of each environment. It MUST NOT be attached to any database network, and database networks MUST NOT be reachable from the entry point.

#### Scenario: Entry point cannot reach a database
- **WHEN** a connection to the PostgreSQL port of HML or PROD is attempted from inside the entry point container
- **THEN** the connection cannot be established

#### Scenario: Database network membership
- **WHEN** each environment's database network is inspected
- **THEN** it contains only that environment's database, its API containers (including a temporary compatibility container) and its short-lived migration, verification, backup or restore containers

### Requirement: Single shared entry point for both environments
On a shared host, one entry point SHALL be the only process publishing ports 80 and 443. It MUST route by host name, address each environment's upstreams by names unique to that environment, run as a stack separate from HML and PROD, and be changed only by its own deployment, never as a side effect of an environment deployment.

#### Scenario: Host name routing
- **WHEN** a request arrives for the HML host name
- **THEN** it is routed only to HML upstreams, and no HML host name or path reaches a PROD upstream

#### Scenario: Environment deployment does not restart the entry point
- **WHEN** a release is deployed to HML or PROD
- **THEN** the entry point keeps running without restart or configuration change

#### Scenario: Unique upstream names
- **WHEN** the entry point resolves an upstream service name
- **THEN** the name exists in exactly one environment network, so the same service name in HML and PROD cannot be confused

#### Scenario: Entry point is a declared shared dependency
- **WHEN** the entry point stops
- **THEN** both environments are unreachable from the internet, and this is listed as an accepted risk of the shared host

### Requirement: Shared host isolation is logical and documented
When HML and PROD share a host, the architecture SHALL document that their isolation is logical only: they share the kernel, the container engine, the operating system, the disk, the physical CPU and memory, and the public entry point. It MUST NOT claim that PROD availability is independent of HML load or of host failures.

#### Scenario: Shared components are documented
- **WHEN** the delivery architecture decision record is reviewed
- **THEN** it lists the shared kernel, container engine, operating system, disk, physical resources and public entry point, with their availability and security risks, as accepted trade-offs

#### Scenario: Host failure affects both environments
- **WHEN** the shared host or its container engine stops
- **THEN** both HML and PROD are unavailable, and this outcome is listed as an accepted risk rather than a defect

### Requirement: Resource limits on a shared host
When HML and PROD share a host, every container of both environments SHALL have explicit memory and CPU limits. The limits MUST be documented as provisional until measured, and as not isolating disk space, disk I/O, the kernel or the container engine.

#### Scenario: HML container exceeds its memory limit
- **WHEN** an HML container exceeds its memory limit
- **THEN** only that container is terminated or throttled by its limit, and no PROD container is terminated by that event

#### Scenario: Limits are declared
- **WHEN** the containers of a shared host are inspected
- **THEN** each one has a memory limit and a CPU limit, matching the values recorded in the documentation

### Requirement: PROD can move to dedicated infrastructure
The PROD stack SHALL be movable to a dedicated host without rebuilding images and without changing HML, using only host provisioning, PROD configuration, DNS and a database restore or migration.

#### Scenario: PROD moved to its own host
- **WHEN** PROD is moved to a dedicated host
- **THEN** it runs the same release digests it ran before, and no HML configuration, credential or container is changed

### Requirement: Configuration is external to the artifact
Environment-specific configuration (URLs, credentials, feature settings, log level) SHALL be supplied at runtime. The same container images MUST run unchanged in HML and PROD, with no environment value baked into them.

#### Scenario: Same image, different environment
- **WHEN** the image validated in HML is started in PROD
- **THEN** it reads PROD configuration at runtime and contains no HML value

### Requirement: Environment-independent web bundle
The web bundle SHALL contain only values that are identical in every environment. It MUST reach the API through the relative path `/api` on its own origin, and MUST NOT contain environment-specific host names, URLs or settings.

#### Scenario: Bundle inspection
- **WHEN** the files of the web image are searched for the HML and PROD host names
- **THEN** neither host name is found

#### Scenario: API calls use the relative path
- **WHEN** the web application calls the API in any remote environment
- **THEN** the request goes to `/api` on the same origin that served the application

### Requirement: Public runtime configuration for the web application
Environment-specific settings the web application needs SHALL be delivered at runtime by the serving environment, from an explicit allow-list of public keys. That configuration MUST be treated as public and MUST NOT contain credentials, tokens or private keys.

#### Scenario: Same web image shows each environment's settings
- **WHEN** the same web image digest is served in HML and in PROD
- **THEN** each environment delivers its own public settings to the browser without any change to the image

#### Scenario: No secret reaches the browser
- **WHEN** the runtime configuration delivered to the browser is compared with the environment's secret store
- **THEN** it contains none of the secret values and only keys on the public allow-list

### Requirement: Configuration is validated at startup
The API SHALL validate its required configuration when it starts and MUST refuse to start, with an error that names the missing or invalid key and not its value, when a required value is missing or malformed.

#### Scenario: Missing database URL
- **WHEN** the API starts without its runtime database connection setting
- **THEN** it exits with a non-zero status and a log entry naming the missing key, before accepting any request

#### Scenario: Secret values are not echoed
- **WHEN** a configuration value fails validation
- **THEN** the error identifies the key and the rule that failed, without printing the value

### Requirement: HML holds only synthetic data
HML SHALL contain only synthetic or anonymized data created for testing. Real personal data from PROD, including PROD backups, MUST NOT be loaded into HML or DEV.

#### Scenario: Restore target
- **WHEN** a PROD backup is restored
- **THEN** the target is PROD itself or an isolated, disposable database used for a restore drill, never HML or DEV

#### Scenario: Seeding HML
- **WHEN** HML needs test data
- **THEN** it is generated by a documented seed process that produces fictitious schools, users and students

### Requirement: PROD activation is deliberate
PROD SHALL remain inactive until its activation is explicitly approved. Until then, no PROD host, database or secret MUST exist, and the pipeline MUST refuse PROD deployments.

#### Scenario: PROD not yet activated
- **WHEN** a PROD deployment is requested before PROD activation is approved
- **THEN** the request fails with an explanation and nothing is created or deployed
