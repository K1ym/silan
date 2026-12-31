<div align="center">
  <a href="https://silan.io">
    <img src="https://raw.githubusercontent.com/K1ym/silan/main/docs/brand/readme-hero-21x9.jpg" width="100%" alt="Silan — The Agentic OS" />
  </a>

  <br /><br />

  <p>
    <img src="https://raw.githubusercontent.com/K1ym/silan/main/packages/ui/logo/silan-logo-quarter-glass.svg" width="20" height="20" alt="Silan" align="absmiddle" />
    &nbsp;<strong><code>@eremion/silan</code> · The Agentic OS · Reach everything meant for you.</strong><br />
    <em>Local-first 4-ring microkernel CLI &amp; single-authority daemon launcher.</em>
  </p>

  <p>
    <a href="https://silan.io">Website</a> ·
    <a href="https://github.com/K1ym/silan">GitHub</a> ·
    <a href="https://github.com/K1ym/silan/blob/main/README.zh-CN.md">简体中文</a> ·
    <a href="https://github.com/K1ym/silan/blob/main/docs/RELEASE.md">Release Notes</a>
  </p>
</div>

## Why Silan

- **One Shared Desk**: Co-author Dynamic Notes (full revision timeline & human-block protection), Infinite Canvas with live cross-canvas block write-through, and declarative `SurfaceSpec` tools alongside your native agent.
- **White-Box Memory + True Cryptographic Forgetting**: 5-scope memory (`512d Int8` hybrid vector + CJK FTS5), Personal Wiki, SEAMS self-evolution (`P0–P4`), and Ring-0 KEK destruction on Forget.
- **Local-First, Optional Remote (`Silan Connect`)**: Works 100% offline with zero mandatory login (`~/.silan-data`); opt in to Cloudflare Tunnel + Clerk (`relay.silan.io`) whenever you want cross-device access.
- **Fail-Closed Verification**: Zero external npm dependencies; verifies `SHA256SUMS.txt` and prevents tar path traversal before activating any downloaded release runtime.

## Requirements

- **Node.js ≥ 24.0.0** (native TypeScript stripping + built-in `node:sqlite`)

## Quick Start

```bash
# Install v2 pre-release channel (clean-room 4-ring Agentic OS)
npm install -g @eremion/silan@next

# Start single-authority local daemon + bundled web workspace
silan daemon start --data-dir ~/.silan-data

# Optional: probe Cloudflare Relay + Clerk + cloudflared remote connectivity
silan cloud probe
```

## License & Trademark

- Source code: **Apache-2.0**
- The **Silan / 思兰** name and **Quarter Forget-Me-Not in Liquid Glass** logo remain reserved trademarks of the author (`Lev Nyo / K1ym`).
