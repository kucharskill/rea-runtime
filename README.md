# REA Runtime

Run the [REA CLI](https://github.com/morluto/rea) on Windows x64 without installing REA globally.

```powershell
npx -y --prefer-online rea-runtime@latest --version
```

The command prints the REA version, for example `7.2.0`. The `@latest` tag selects the wrapper version. The first version check downloads REA with its bundled dependencies and skips optional modules.

Use x64 Node.js with npm. REA 7.2.0 requires Node `^22.23.4 || ^24.22.1 || >=26.12.1`.

## Start an MCP session

```powershell
npx -y --prefer-online rea-runtime@latest mcp
```

REA serves its tools and schemas over stdio. Discovery requires no optional modules. To enable them, set `REA_RUNTIME_MODULES` in your MCP client's environment and restart the session.

## Choose modules

In PowerShell, select modules for the current shell and check their status.

```powershell
$env:REA_RUNTIME_MODULES = "ghidra,jadx"
npx -y --prefer-online rea-runtime@latest runtime prepare
npx -y --prefer-online rea-runtime@latest doctor --provider ghidra --provider jadx --format json
```

Look for `"healthy":true` in the report. Preparing large downloads before connecting helps avoid MCP startup timeouts.

- `runtime prepare ghidra jadx` adds both modules for that command only. It leaves the MCP client's selection unchanged.
- `runtime info --json` prepares the selected modules and prints versions, paths and checksums.

The wrapper forwards other commands to REA. It selects modules automatically for JADX, Apktool, `inspect-wasm-artifact` and `doctor` with `--provider ghidra` or `--provider jadx`. For ambiguous commands, set `REA_RUNTIME_MODULES`. Help and version flags skip optional modules.

| Module | What REA receives | Version setting |
| --- | --- | --- |
| `ghidra` | [Ghidra](https://github.com/NationalSecurityAgency/ghidra/releases) 12.x from 12.2 in `GHIDRA_INSTALL_DIR` | `REA_RUNTIME_GHIDRA` |
| `jadx` | [JADX headless MCP](https://github.com/1013503897/jadx-headless-mcp/releases) JAR selected by REA via `REA_JADX_MCP_JAR` | `REA_RUNTIME_JADX` must match REA |
| `apktool` | [Apktool](https://github.com/iBotPeaches/Apktool/releases) 3.0.2 or newer via `REA_APKTOOL_COMMAND` | `REA_RUNTIME_APKTOOL` |
| `wabt` | [WABT](https://github.com/WebAssembly/wabt/releases) `>=1.0.42 <1.1.0` via `REA_WABT_BIN_DIRECTORY` | `REA_RUNTIME_WABT` |
| `adb` | [Android SDK Platform-Tools](https://developer.android.com/tools/releases/platform-tools) via `REA_ADB_PATH` | `REA_RUNTIME_ADB` required |

Ghidra, JADX and Apktool share a private [Temurin JDK](https://adoptium.net/temurin/releases/). Set `REA_RUNTIME_JDK` to an exact build such as `27.0.1.1+4` to pin it. Only child processes receive the selected `JAVA_HOME` and updated `PATH`.

## Android Platform-Tools

Select `adb` explicitly. Review the [Google SDK terms and download page](https://developer.android.com/tools/releases/platform-tools) first. Supply the exact release and an independently trusted SHA-256 for the complete Windows ZIP.

```powershell
$env:REA_RUNTIME_MODULES = "adb"
$env:REA_RUNTIME_ADB = "37.0.3"
$env:REA_RUNTIME_ADB_SHA256 = "<64 hexadecimal digits>"
$env:REA_RUNTIME_ADB_ZIP = "C:\Downloads\platform-tools_r37.0.3-win.zip"
npx -y --prefer-online rea-runtime@latest runtime prepare
```

For a direct Google download, leave `REA_RUNTIME_ADB_ZIP` unset. Only after accepting Google's terms yourself, set both `REA_RUNTIME_SDK_LICENSE_ACCEPTED=true` and `REA_RUNTIME_ADB_DOWNLOAD=true`. The pinned release must appear on Google's stable channel. Keep the version and hash set for later starts. The ZIP is only needed for installation.

## Updates and offline use

The default cache is `%LOCALAPPDATA%\rea-runtime`. To change it, set `REA_RUNTIME_CACHE` to an absolute path on a local drive without semicolons. The wrapper verifies the [rea-agents](https://www.npmjs.com/package/rea-agents) archive against npm SHA-512 and optional downloads against SHA-256.

The wrapper checks for updates to REA and selected tools on first use and at most once every 24 hours per selection, including failed attempts. It keeps verified installations for fallback. Restart an MCP session to use updated tools. To pin a version, use the exact release number without a leading `v`, for example `REA_RUNTIME_VERSION=7.2.0`.

Set `REA_RUNTIME_OFFLINE=true` to use only verified installations. For a disconnected machine, install the wrapper locally in advance and run `rea-runtime` directly. `npx --prefer-online` may contact npm before the wrapper starts.

The [MIT license](LICENSE) covers this wrapper. Each downloaded tool retains its own license and notices.
