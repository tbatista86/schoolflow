# deployment-security Specification

## Purpose

Defines the mandatory security guarantees of the SchoolFlow delivery platform: how secrets and database identities are separated by process, what is exposed to the network, how automated deployment and human administration access the servers, how containers are hardened and how hosts are kept up to date.

## Requirements

### Requirement: Secrets live only in the secret stores of their environment
Remote environment secrets SHALL be stored only in the deployment platform's per-environment secret store and in the files of the target host that need them. They MUST NOT appear in the repository, images, pipeline logs, deployment records or the browser.

#### Scenario: Secret in pipeline output
- **WHEN** a deployment job prints a value that is a registered secret
- **THEN** the value is masked in the log

#### Scenario: Host secret files
- **WHEN** the runtime and backup secret files on a remote host are inspected
- **THEN** they are readable only by root and by the services that need them, and no deployment account or other user can read them

### Requirement: Runtime holds only runtime database credentials
The API runtime SHALL connect to PostgreSQL only with the runtime application role defined by ADR-002, which is not superuser, owns no table and cannot bypass row-level security. Its environment and configuration files MUST NOT contain owner, backup, restore or superuser credentials.

#### Scenario: Runtime role attributes
- **WHEN** the role used by the running API is inspected in PostgreSQL
- **THEN** it has no superuser, bypass-RLS, create-role, create-database or replication attribute and owns no table

#### Scenario: No privileged credentials for the runtime
- **WHEN** the environment of the API containers and the configuration files used to start the API stack are inspected
- **THEN** they contain no schema owner, backup, restore or superuser password

### Requirement: Backup identity reads everything and changes nothing
Backups SHALL use a dedicated database identity that can read every row of every table despite forced row-level security, and has no privilege to insert, update, delete, own objects, create objects or change roles. Its credentials MUST be available only to the backup process.

#### Scenario: Backup identity cannot change data
- **WHEN** the backup identity attempts to insert, update, delete, create a table or alter a role
- **THEN** PostgreSQL rejects the statement with a permission error

#### Scenario: Backup credentials scope
- **WHEN** the credentials available to the API, the migration step, the verification process and the entry point are inspected
- **THEN** none of them includes the backup identity's credentials

### Requirement: Restore uses temporary privileged credentials in an isolated process
A restore, including a restore drill, SHALL run as a separate short-lived process against a new database instance, using privileged credentials created for that restore only and invalidated when it ends. These credentials MUST NOT be stored in the host's persistent configuration.

#### Scenario: Restore credentials lifetime
- **WHEN** a restore finishes, successfully or not
- **THEN** the privileged credentials it used no longer authenticate, and no file on the host contains them

#### Scenario: Restore credentials scope
- **WHEN** the credentials available to the API, the migration step and the backup process are inspected
- **THEN** none of them includes restore credentials

### Requirement: Verification runs without extra privileges
Post-migration, compatibility and isolation verifications SHALL run as processes separate from the migration step, using the runtime role or the catalog read access every login role already has, and MUST NOT receive owner, backup, restore or superuser credentials.

#### Scenario: Verification credentials
- **WHEN** the credentials passed to a verification process are inspected
- **THEN** they are runtime-role credentials only

### Requirement: Secrets can be rotated without a rebuild
Every remote environment secret SHALL be rotatable by updating the secret store and redeploying the same release, without building new images.

#### Scenario: Rotate the runtime database password
- **WHEN** the runtime role password is changed and the current release is redeployed
- **THEN** the API reconnects with the new password, and the old password no longer authenticates

### Requirement: PostgreSQL is never exposed publicly
Remote PostgreSQL instances SHALL accept connections only from their own environment's private network. No database port MUST be published on any interface of the host.

#### Scenario: External connection attempt
- **WHEN** a connection to the PostgreSQL port is attempted from the internet against the host's public IPv4 or IPv6 address
- **THEN** the connection is refused or times out

### Requirement: Only the public entry point is reachable from the internet
A remote host SHALL deny all inbound traffic by default, for IPv4 and IPv6, except the HTTPS entry point, an HTTP listener that only redirects to HTTPS, and SSH. This MUST be enforced by a firewall outside the container engine, and only the entry point MUST publish container ports.

#### Scenario: Port scan
- **WHEN** the host's public IPv4 and IPv6 addresses are scanned from outside
- **THEN** only the HTTP redirect, HTTPS and SSH ports answer

#### Scenario: Container port published by mistake
- **WHEN** a container other than the entry point publishes a port on the host
- **THEN** the external firewall still blocks it, and the provisioning check reports the published port

### Requirement: All public traffic uses HTTPS
Public endpoints SHALL be served only over HTTPS with a valid, automatically renewed certificate and a current TLS configuration. Plain HTTP requests MUST be redirected to HTTPS, and responses MUST instruct browsers to keep using HTTPS.

#### Scenario: Plain HTTP request
- **WHEN** a client requests a public URL over HTTP
- **THEN** it receives a permanent redirect to the HTTPS URL and no application content

#### Scenario: Certificate renewal
- **WHEN** a certificate approaches expiry
- **THEN** it is renewed automatically before it expires, without a deployment

### Requirement: Deployment identity is restricted per environment
Automated deployments SHALL use one dedicated host account per target (HML, PROD, edge), separate from personal accounts and from each other, each with its own keys in a root-controlled authorized keys location, limited to that target's entry point, without shell or forwarding. No account MUST be able to elevate another target or use the container engine. The edge account MUST receive no database or application credentials. Password and root login MUST be disabled.

#### Scenario: Deployment key misuse
- **WHEN** the HML deployment key is used to request a shell, an arbitrary command, a port forward or a PROD deployment
- **THEN** the request is refused

#### Scenario: Compromised HML deployment account
- **WHEN** code runs as the HML deployment account and requests the PROD or edge entry point through privilege elevation
- **THEN** the elevation is refused and recorded, because that account's rule allows only the HML target

#### Scenario: Authorized keys are not self-managed
- **WHEN** a deployment account tries to add, replace or remove its authorized keys
- **THEN** the change is refused, because the keys live in a location owned and writable only by root

#### Scenario: Key rotation
- **WHEN** a deployment account temporarily has two authorized keys during a rotation
- **THEN** both keys give exactly the same single-target access, and the old key is removed when the rotation ends

#### Scenario: Edge account has no data access
- **WHEN** the edge deployment account deploys the entry point
- **THEN** it receives no database or application credential and no container it starts joins a database network

#### Scenario: Key added without a forced command
- **WHEN** a key is present in a deployment account's authorized keys without a command restriction
- **THEN** every session of that account still runs only that account's target entry point, without shell, terminal or forwarding

#### Scenario: Alternative authentication methods
- **WHEN** someone tries to authenticate as a deployment account with keyboard-interactive, host-based, GSSAPI or password authentication
- **THEN** the authentication is refused, because only public key authentication is accepted

#### Scenario: Container engine access
- **WHEN** a deployment account tries to use the container engine directly
- **THEN** access is denied, because the account is not in the engine group and cannot read the socket

#### Scenario: Password login attempt
- **WHEN** someone tries to log in to the host with a password, or as root
- **THEN** the login is refused

### Requirement: The deployment entry point is root-owned and validates all input
The deployment entry point SHALL be owned by root and not writable by any deployment account, and be the only command each account may elevate, through an explicit rule with that account's fixed target. Before any privileged action it MUST check that the invoking account reported by the elevation mechanism matches the target, validate the operation against an allow-list and the manifest against a strict schema, never pass input to a shell, and record every invocation.

#### Scenario: Wrapper tampering
- **WHEN** a deployment account tries to modify the entry point, its configuration or their directories
- **THEN** the write is refused

#### Scenario: Injection attempt
- **WHEN** a request carries shell metacharacters, an unknown operation, an image outside the allowed repositories or a malformed digest or commit
- **THEN** it is rejected before any lock, pull or container operation, and the rejection is recorded

#### Scenario: Elevation outside the entry point
- **WHEN** a deployment account requests elevated privileges for any other command or other arguments
- **THEN** the elevation is refused and recorded

#### Scenario: Invoking account does not match the target
- **WHEN** the entry point runs for a target whose expected account differs from the invoking account reported by the elevation mechanism
- **THEN** it refuses before any privileged action and records the mismatch

#### Scenario: Missing or invalid caller identity
- **WHEN** the entry point runs without the caller identity set by the elevation mechanism, with an empty or non-numeric value, without having been invoked through that mechanism, or for a target absent from the target-to-account map
- **THEN** it refuses before any privileged action and records the refusal

#### Scenario: Edge manifest validation
- **WHEN** the edge target receives a request whose proxy image digest is not allow-listed, whose configuration hash does not match the attested configuration built from a main branch commit, or whose attestation is missing
- **THEN** the deployment is refused before the running entry point is changed

#### Scenario: Audit of an invocation
- **WHEN** an operator reviews a deployment
- **THEN** the persistent host records show the invoking account, target, operation, manifest hash, time and result of each invocation, and the SSH key fingerprint appears only as supplementary evidence, never as the basis of authorization

### Requirement: Administrative access is personal and audited
Human administration SHALL use personal accounts and keys, separate from the deployment account, authorized by the Tech Lead. Logins, privilege elevation and the reason for each database session MUST be recorded in persistent host records kept at least 30 days.

#### Scenario: Administrator login
- **WHEN** an administrator logs in and elevates privileges
- **THEN** the persistent host records show the account, the key fingerprint, the time and the elevated commands

#### Scenario: Deployment account used by a person
- **WHEN** someone tries to use a deployment account for administration
- **THEN** only the deployment command is available to them

### Requirement: Administrative database access goes through an encrypted tunnel
Direct database access for administration SHALL be an exception: it MUST run inside an authenticated SSH session of a personal administrative account, without publishing any database port, and MUST be recorded with operator, environment, time and reason. The backup identity MUST NOT be used for it.

#### Scenario: Investigating PROD data
- **WHEN** an administrator needs to query the PROD database
- **THEN** they open an SSH session with their personal account, reach the database from inside the host, and the session is recorded with its reason

### Requirement: Containers run with least privilege
Application and entry-point containers SHALL run as non-root users where the image supports it, without privileged mode, extra capabilities, host namespaces or the engine's control socket, with privilege escalation disabled and a process limit. The API and web containers MUST also use a read-only root filesystem.

#### Scenario: Container hardening
- **WHEN** a running API or web container is inspected
- **THEN** its process is not root, it is not privileged, it has no added capabilities, privilege escalation is disabled, its root filesystem is read-only and a process limit is set

#### Scenario: Control socket
- **WHEN** the mounts of every application and entry-point container are inspected
- **THEN** none of them mounts the container engine's control socket

### Requirement: HML is access-controlled and not indexed
HML SHALL require an access control in front of the application (authentication or an allow-list) and MUST tell search engines not to index it.

#### Scenario: Anonymous visitor on HML
- **WHEN** an unauthenticated visitor outside the allow-list opens the HML URL
- **THEN** the request is refused before reaching the application

#### Scenario: Indexing directive
- **WHEN** any HML response is inspected
- **THEN** it carries a directive telling search engines not to index it

### Requirement: Hosts and base images receive security updates
Remote hosts SHALL apply operating system security updates automatically, except the container engine, which is updated in a planned window. Base images of application containers MUST be updated through reviewed pull requests when new versions are published.

#### Scenario: Outdated base image
- **WHEN** a new patch version of a base image is published
- **THEN** a pull request proposing the update is opened and goes through the quality gates

#### Scenario: Container engine update available
- **WHEN** a new container engine version is available
- **THEN** it is not installed automatically, and its installation is scheduled in a documented maintenance window

### Requirement: Host reboots after updates are controlled
When an update requires a reboot, the host SHALL reboot automatically only inside a documented maintenance window, only when no deployment, migration, backup or restore is running, and MUST notify the maintainer before and after the reboot.

#### Scenario: Reboot required during a deployment
- **WHEN** a reboot becomes required while a deployment is running
- **THEN** the reboot waits until the deployment ends and the next maintenance window starts

#### Scenario: Reboot completed
- **WHEN** the host reboots in the window
- **THEN** the maintainer is notified, and the readiness of every active environment is checked after the reboot
