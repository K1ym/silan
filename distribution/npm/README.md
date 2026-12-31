# `@eremion/silan`

**Silan Agentic OS** CLI & local daemon launcher.

- Local-first 4-ring microkernel architecture (works 100% offline without mandatory cloud login).
- Optional **Silan Connect** (Cloudflare Tunnel + Clerk) for cross-device remote access.
- Verifies SHA-256 checksums before activating any downloaded release runtime.

## Requirements

- **Node.js ≥ 24.0.0** (uses native TypeScript stripping and built-in `node:sqlite`)

## Install

```bash
# v2 pre-release channel (4-ring clean-room Agentic OS)
npm install -g @eremion/silan@next

# Start local daemon + bundled web workspace
silan daemon start --data-dir ~/.silan-data

# Optional: check Silan Connect (Cloudflare Relay + Clerk) connectivity
silan cloud probe
```

## Documentation

- Website: <https://silan.io>
- Source & Architecture: <https://github.com/K1ym/silan>
