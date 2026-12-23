<p align="center">
  <img src="src-tauri/icons/128x128@2x.png" width="88" alt="Cleara Logo" />
</p>

<h1 align="center">Cleara</h1>

<p align="center">
  <b>A clean, transparent Windows disk cleaner & tray memory booster you can actually trust.</b><br/>
  <sub>Free & Open Source · Zero Ads · ~11 MB Single Portable EXE · Runs Without Admin · English / 简体中文</sub>
</p>

<p align="center">
  <a href="./README.md">简体中文</a> ·
  <a href="./README_EN.md"><b>English</b></a>
</p>

<p align="center">
  <a href="https://github.com/privatevoidyou/Cleara/releases"><img src="https://img.shields.io/github/v/release/privatevoidyou/Cleara?display_name=tag&style=flat-square&color=111827" alt="Release" /></a>
  <img src="https://img.shields.io/badge/Platform-Windows%2010%20%2F%2011%20x64-0ea5e9?style=flat-square" alt="Platform" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-22c55e?style=flat-square" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/Portable-~11%20MB%20Single%20EXE-6366f1?style=flat-square" alt="Portable" />
</p>

<p align="center">
  <a href="https://cleara-app.pages.dev"><b>🚀 Official Website</b></a>
  &nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="https://github.com/privatevoidyou/Cleara/releases"><b>📦 GitHub Releases</b></a>
  &nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="#-support-cleara"><b>☕ Buy Me a Coffee</b></a>
</p>

---

## 💡 Why We Built Cleara

Every Windows user knows the frustration of seeing a red `C:` drive and facing two terrible options:

- Install a traditional "PC Optimizer" — and get flooded with ads, fake warnings, bundled bloatware, and subscription paywalls.
- Dig through `AppData` manually — staring at cryptic folders with no idea what is safe cache versus what will break Windows or wipe years of chat history.

**We built Cleara to be the cleaner we always wished existed** — something clean enough to run on our own machines every day, and safe enough to hand to non-technical friends and family:

1. **Quiet, light, and honest**: 100% free, MIT open source, zero ads, zero tray interruptions (update notices appear only when you open the main window). One ~11 MB portable `.exe` that launches immediately without administrator prompts.
2. **Engine-level safety, user-level control**: Windows OS components, account credentials, and SSH/cloud keys are hard-locked inside the Rust deletion engine. Everything else — caches, old installers, chat media, phone backups — is explained in plain language so **you** decide what goes, with a 1-click Recycle Bin safety toggle before every clean.
3. **100% offline-capable, smarter when paired with your AI**: Every core feature works completely offline with zero AI setup. When you run into an unfamiliar folder or app, you can optionally ask the built-in **read-only AI advisor** (reusing local tools like Claude Code, Codex, Antigravity, Ollama, or your own API key) to inspect it, explain the impact clearly, and queue suggestions for you to review.

---

## ✨ What Cleara Does

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🧹 Unified Progressive Disk Clean</h3>
      <p>One scan does it all: everyday temp files & browser caches appear in 2 seconds while full-drive scanning seamlessly fills in <code>C/D/E/F</code> caches for messaging apps (WeChat, QQ, Discord, Slack, Teams), creative suites (CapCut, Adobe, OBS), launchers, GPU driver unpacks, duplicate installers & phone backups — deduplicated with <b>90 / 180 / 365-day</b> filters.</p>
    </td>
    <td width="50%" valign="top">
      <h3>🤖 Optional Read-Only AI Advisor</h3>
      <p>Unsure whether a giant folder or preinstalled app is safe to remove? Ask a question or paste a screenshot (<code>Ctrl+V</code>). The AI has <b>zero write permissions</b>: it verifies real disk sizes, explains consequences in plain English, and pushes unchecked items into the "AI Picks" queue or renders an official uninstall card. Works 100% offline without AI.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>⚡ Live RAM% Tray · Double-Click Trim & Port Killer</h3>
      <p>Displays live RAM% right on the taskbar tray icon; single-click opens the frosted popover, and double-click trims background RAM instantly (customizable in Settings to open the main window or turn off). Matches Task Manager stats, <b>never closes active apps or audio</b>, and kills stuck dev ports like <code>3000</code> or <code>5173</code> in seconds.</p>
    </td>
    <td width="50%" valign="top">
      <h3>📦 Safe Uninstaller & Residual Cleaner</h3>
      <p>Manages Windows apps, Steam, and Epic games through official uninstallers. Right after an app is uninstalled, Cleara <b>automatically scans for leftover install/cache directories</b> (strictly avoiding shared vendor parents, Recycle Bin by default) and removes broken startup & registry leftovers.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🩺 C-Drive Health & Startup Manager</h3>
      <p>Breaks down where <code>C:</code> space actually went (pagefile, hibernation, hidden folders) and saves quiet weekly snapshots to track 7-day / 30-day growth trends, with one-click virtual memory presets. Startup toggles stay cleanly synced with Windows Task Manager, paired with plain-language <b>"what happens if I turn this off?"</b> hints.</p>
    </td>
    <td width="50%" valign="top">
      <h3>🎨 7 Crafted Themes · Bilingual UI</h3>
      <p>Includes 7 restrained frosted-material themes (<b>Frost Light, Lacquer Gold, Industrial Aluminum, Smoked Dark, Warm Sand, Glacier Dark & Light</b>), instant <b>English / 简体中文</b> switching (auto-detects system language), and SHA-256 verified in-place updates.</p>
    </td>
  </tr>
</table>

---

## 🛡️ Three Safety Promises We Never Break

- **Zero Admin by Default**: Launches as a standard user with no scary permission prompts. Optional on-demand elevation is available only for system-wide startup entries, virtual memory settings, or deep memory cleanup — and **the deletion engine keeps the exact same OS redlines even when elevated**.
- **High-Impact Data Is Never Auto-Checked**: Chat databases, phone backups (iPhone/Huawei/Xiaomi), AI session memory, local LLM weights, and game packages are never auto-selected and always display a **red `!` warning** requiring explicit confirmation.
- **Instant Stop & Undo Safety Net**: Files are frozen and verified by handle before deletion, with an instant **Stop** brake mid-clean, a 1-click **Move to Recycle Bin** switch in every confirmation sheet, and a persistent cleanup journal.

<details>
<summary><b>🔍 Under the Hood: Safety Architecture & AI Sandbox (for engineers)</b></summary>

<br/>

```mermaid
flowchart LR
  A["Question / Pasted Screenshot"] --> B["Read-Only AI Advisor<br/>(Local CLI / Gateway / Cloud API)"]
  B --> C["Read-Only Disk Inspection<br/>Deep Summary · Dir Measure · Apps · Startup"]
  C --> D{"Rust Dual-End Path Guard<br/>Hard-Blocks C:\\Windows · OS Components · Credentials · Symlinks"}
  D -->|Verified Cleanup Items| E["Queue into 'AI Picks'<br/>(Unchecked by Default · Red ! for High Impact)"]
  D -->|Installed App Match| F["Render 'Official Uninstall Card'<br/>(Exact Local appId Match)"]
  E --> G["Handle-Level FileIdentity Clean<br/>(Skips Locked Files · Instant Stop)"]
  F --> H["Confirmed Official Uninstaller<br/>+ Post-Uninstall Residual Scan"]
```

- **Hard-Locked Engine Redlines (`src-tauri/src/exec.rs`)**: Permanently blocks `C:\Windows`, built-in OS components under `Program Files`, `ProgramData\Microsoft`, `ProgramData\Package Cache`, Windows DPAPI credentials, `.ssh` / `.gnupg` / `.aws` / `.kube`, browser passwords/cookies/bookmarks, password vaults (`.kdbx` / Bitwarden / 1Password), AI auth configs (`auth.json` / `config.toml`), Telegram `tdata`, and top-level user libraries (`Desktop`, `Documents`, `Downloads`).
- **TOCTOU-Safe Handle Verification**: Freezes every file's `FileIdentity` at plan time, opens an exclusive handle during permanent delete, re-verifies via `GetFileInformationByHandle`, and unlinks via `SetFileInformationByHandle(FileDispositionInfo)` — never following symlinks or junctions.
- **Zero-Write AI Sandbox**: No delete, move, or shell-write tool is ever exposed to any LLM. Auto-detects `Antigravity (agy) → Codex → Claude Code → OpenCode → WorkBuddy → Magpie → CC Switch → Ollama → LM Studio → Custom API`, with username path redaction enabled by default.
- **SHA-256 Verified In-Place Updates**: Built-in `updater.rs` races GitHub Releases and Cloudflare Pages mirrors, enforces 64-char SHA-256 verification while downloading, and performs clean in-place portable replacement.

</details>

---

## 📦 Getting Started

1. Download `Cleara-v*-windows-x64-portable.exe` from the [**Official Website**](https://cleara-app.pages.dev) or [**GitHub Releases**](https://github.com/privatevoidyou/Cleara/releases).
2. Double-click to run — no installer, no background bloat.
3. > **First-Run Note**: Cleara is an indie open-source project and does not yet have a commercial code-signing certificate (we are preparing to apply for open-source code signing). If Windows SmartScreen displays a blue warning on first launch, click **"More info" → "Run anyway"**, or verify the `SHA256SUMS.txt` hash / build from source yourself.

<details>
<summary><b>🛠️ Build from Source</b></summary>

<br/>

**Requirements**: Windows 10 / 11 (x64) · Node.js 20+ · Rust 1.77+ (`stable-x86_64-pc-windows-msvc`) · WebView2 Runtime

```powershell
# Install frontend dependencies
npm install

# Type-check, build, and test frontend
npm run build
npm test

# Run Rust backend tests (single-threaded for filesystem/env isolation)
Set-Location src-tauri
cargo test -- --test-threads=1

# Run desktop dev mode
Set-Location ..
npm run tauri dev

# Build portable single-file release (output: src-tauri\target\release\cleara.exe)
npm run tauri build -- --no-bundle
```

</details>

---

## ☕ Support Cleara

Cleara is an independent, ad-free MIT open-source project. **Every feature is free today and will stay free forever — no paywalls, no nag screens.**

If Cleara helped you reclaim gigabytes of disk space cleanly and safely, a **⭐ Star** on GitHub already means the world. If you'd like to buy the author a coffee and help support ongoing maintenance and code signing, donations via WeChat Pay or Alipay are deeply appreciated ❤️

<table align="center">
  <tr>
    <td align="center" width="260">
      <img src="./docs/assets/sponsor-wechat.jpg" height="230" alt="WeChat Pay Sponsor QR" /><br/>
      <b>WeChat Pay</b><br/>
      <sub>Thank you for supporting open source</sub>
    </td>
    <td align="center" width="260">
      <img src="./docs/assets/sponsor-alipay.jpg" height="230" alt="Alipay Sponsor QR" /><br/>
      <b>Alipay</b><br/>
      <sub>Thanks for the coffee ☕</sub>
    </td>
  </tr>
</table>

---

## 📄 License & Security Policy

Released under the [MIT License](./LICENSE). Bug reports, new app cache rule requests, and feedback are always welcome via [GitHub Issues](https://github.com/privatevoidyou/Cleara/issues). See [SECURITY.md](./SECURITY.md) for our vulnerability disclosure and **Code Signing Policy**, and [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md) for community guidelines.
