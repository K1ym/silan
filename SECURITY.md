# Security Policy

## Supported Versions

Silan is currently in active pre-1.0 development. Security fixes are applied to the `main` branch and latest published release.

| Branch / Version | Supported |
| :--- | :--- |
| `main` (active) | Yes |
| Earlier snapshots / tags | No |

## Reporting a Vulnerability

Please **do not** open public GitHub issues for suspected security vulnerabilities.

Instead, report vulnerabilities privately through **GitHub Security Advisories** ("Report a vulnerability" under the repository's **Security** tab):
https://github.com/K1ym/silan/security/advisories/new

Please include:
- A clear description of the affected component (e.g., Ring-0 kernel, `bwrap` sandbox runner, credential vault / outbound leak firewall, `LocalPinningProxy`, MCP/CLI executor adapters, or HTTP/WS routes).
- Minimal reproduction steps or a proof-of-concept test case.
- Potential impact and any suggested remediation.

We aim to acknowledge reports within 72 hours and coordinate fixes prior to public disclosure.

## Security Boundaries & Scope

Silan's primary security invariants include:
- **Zero-plaintext secrets & outbound leak firewall** (`packages/secrets`, `packages/ports/src/net`)
- **OS-level CLI & tool confinement** (`packages/sandbox`, Linux `bwrap --unshare-all`, Unix-socket MCP/egress bridges)
- **Cryptographic erasure (0-byte Forget)** across SQLite, WAL/SHM, and vector embeddings (`packages/kernel`, `packages/memory`)
- **Explicit confirmation boundaries (`2PC`) & SSRF lockdown** for external effects, browser automation, and connectors (`packages/ports/src/browser`, `apps/daemon`)
