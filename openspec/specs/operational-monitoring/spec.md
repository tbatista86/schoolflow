# operational-monitoring Specification

## Purpose

Defines the minimum observability of the remote SchoolFlow environments: structured, correlated and redacted logs with bounded storage, external availability monitoring with stricter rules for PROD than for HML, operational alerts, automatic restarts and a record of operational failures.

## Requirements

### Requirement: Structured API logs in remote environments
In HML and PROD, the API SHALL write logs to standard output as one structured record per line, each with timestamp, level, message, service name, environment and release commit.

#### Scenario: Log record format
- **WHEN** the API handles a request in HML
- **THEN** each emitted log line parses as a structured record containing the timestamp, level, service, environment and release commit

### Requirement: Request correlation in logs
Every log record emitted while handling an HTTP request SHALL include a request identifier that is also returned in a response header, and, once tenant context exists, the school identifier of the request. An incoming identifier MUST be reused only if well-formed, and replaced otherwise.

#### Scenario: Correlate an error with a request
- **WHEN** a request fails with a server error
- **THEN** the response carries a request identifier, and every API log record for that request contains it

#### Scenario: Malformed incoming identifier
- **WHEN** a request arrives with a request identifier header that is too long or contains forbidden characters
- **THEN** the API generates a new identifier and does not log the received value as-is

### Requirement: Logs exclude secrets and sensitive data
Logs SHALL NOT contain passwords, tokens, connection strings, authorization headers, cookies or request bodies with personal data. An automated test MUST verify that these values are redacted.

#### Scenario: Authorization header
- **WHEN** a request with an authorization header and a cookie is logged
- **THEN** neither value appears in the log output

### Requirement: Container log rotation is bounded and ephemeral
Container logs on remote hosts SHALL be rotated with a size limit per container, so that logs cannot fill the host's disk. Rotated container logs MUST NOT be the only record of any operational event.

#### Scenario: Verbose container
- **WHEN** a container writes logs continuously
- **THEN** its log files on the host never exceed the configured limit

#### Scenario: Event survives rotation
- **WHEN** the container logs covering a past restart have been rotated away
- **THEN** the restart is still found in the persistent operational records

### Requirement: Health signals are layered
The platform SHALL keep three distinct health signals: internal container health checks used by the engine and by the deployment, external availability checks against the public URL, and smoke tests run by each deployment. A container that runs but is unhealthy MUST be reported by the external checks, because the engine does not restart it.

#### Scenario: API running but unhealthy
- **WHEN** the API process stays up but its readiness fails
- **THEN** the container is marked unhealthy, the external availability check fails, and the maintainer is notified according to the environment's monitoring rules

### Requirement: PROD external availability monitoring
The public readiness endpoint of PROD SHALL be checked from outside the host at least every five minutes. The maintainer MUST be alerted after a documented number of consecutive failures, and notified again when it recovers.

#### Scenario: PROD unavailable
- **WHEN** the PROD readiness check fails consecutively for the documented threshold
- **THEN** the maintainer receives an alert naming the environment and the failing endpoint, and a recovery notice when it succeeds again

### Requirement: HML availability monitoring
HML availability SHALL be checked by every HML deployment and from outside the host at least once a day. HML failures MUST be reported to the maintainer as non-urgent notifications, distinct from PROD alerts.

#### Scenario: HML unavailable between deployments
- **WHEN** the daily external check finds HML unavailable
- **THEN** the maintainer receives a notification marked as HML, without a PROD alert being raised

### Requirement: Operational alerts
The maintainer SHALL be alerted when a PROD backup or restore drill fails or does not run on schedule, when a remote host's disk usage crosses a documented threshold, and when a public certificate is close to expiry.

#### Scenario: Backup job does not run
- **WHEN** the daily PROD backup does not report success within its expected window
- **THEN** the maintainer is alerted on the same day

#### Scenario: Disk almost full
- **WHEN** disk usage on a remote host crosses the documented threshold
- **THEN** the maintainer is alerted before the database runs out of space

#### Scenario: Certificate close to expiry
- **WHEN** a public certificate is within the documented number of days of its expiry
- **THEN** the maintainer is alerted

### Requirement: Containers restart automatically
Application, database and entry-point containers in remote environments SHALL restart automatically when they exit unexpectedly and after a host reboot.

#### Scenario: Host reboot
- **WHEN** a remote host reboots
- **THEN** every active environment's stack comes back without manual action and its readiness check succeeds

#### Scenario: Process crash
- **WHEN** the API process exits unexpectedly
- **THEN** its container is restarted automatically

### Requirement: Persistent operational records
Operational events SHALL be kept in persistent records: deployment outcomes in the release record and backup outcomes in backup manifests, both outside the host. Container starts, exits, restarts, out-of-memory kills, health changes, host reboots and administrative logins MUST be kept in persistent host records for at least 30 days, with bounded size.

#### Scenario: Investigate recent restarts
- **WHEN** an operator asks which containers restarted or were killed for memory in the last seven days
- **THEN** the persistent host records list each event with time, environment and container, even for containers since removed

#### Scenario: Host lost
- **WHEN** a host is lost
- **THEN** deployment and backup outcomes remain available outside it, and the loss of host-only records is an accepted limitation
