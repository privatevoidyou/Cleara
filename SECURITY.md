# Security & Code Signing Policy

## Supported Versions

Cleara is actively maintained on the latest release branch. Only the latest published `v0.x` release receives security fixes.

| Version | Supported |
| :--- | :---: |
| Latest (`v0.8.x`) | ✅ |
| Older versions | ❌ |

---

## Reporting a Vulnerability

Cleara operates on local user filesystems and Windows settings, so we treat safety boundaries and security issues with the highest priority.

If you discover a security vulnerability, safety-guard bypass, or path-protection issue:

1. **Please do NOT open a public GitHub Issue** with exploit details.
2. Report it privately via **[GitHub Security Advisories](https://github.com/privatevoidyou/Cleara/security/advisories/new)**.
3. Include your Cleara version, Windows version, and clear reproduction steps (redacting any personal paths or secrets).

We aim to acknowledge reports within 72 hours and ship a verified fix with release notes and SHA-256 checksums.

---

## Code Signing Policy

Cleara publishes standalone Windows x64 portable binaries built strictly from this public MIT-licensed repository.

- **Signing Provider (Application / Integration)**: Cleara integrates with **[SignPath.io](https://signpath.io)** for automated CI code signing. Once enrolled in the SignPath Foundation open-source program, official release binaries are signed with:
  > Free code signing provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org).
- **Build & Artifact Scope**:
  - Only first-party Cleara binaries compiled directly from tagged commits of `https://github.com/privatevoidyou/Cleara` on **GitHub-hosted runners** (`windows-latest`) are eligible for signing.
  - No third-party proprietary binaries, adware, installers, or bundled PUPs are ever signed or distributed.
  - Every official release publishes `SHA256SUMS.txt` and `latest.json` computed **after** signing so users and Cleara's built-in updater can verify 64-character SHA-256 integrity.
- **Team Roles**:
  - **Maintainer / Committer / Reviewer / Approver**: [@privatevoidyou](https://github.com/privatevoidyou)
- **Privacy Policy**:
  - Cleara collects **zero telemetry, analytics, crash uploads, or tracking identifiers**.
  - All disk scanning, cleanup, RAM boosting, startup management, and C: drive diagnostics run 100% locally offline.
  - Network requests occur **only** when checking/downloading updates (from official GitHub Releases, Cloudflare Pages, or CNB mirrors, strictly over HTTPS with SHA-256 verification) or when the user explicitly configures and invokes an AI provider.
