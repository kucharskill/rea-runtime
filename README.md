# REA Runtime

Run the [REA CLI and MCP server](https://github.com/morluto/rea) on Windows x64 with a private copy of REA and optional tools.

```powershell
npx -y --prefer-online rea-runtime@latest --version
```

The first run downloads REA. The command prints its version, for example `7.2.0`. Use x64 Node.js with npm. REA 7.2.0 requires Node `^22.23.4 || ^24.22.1 || >=26.12.1`.

## Start an MCP session

```powershell
npx -y --prefer-online rea-runtime@latest mcp
```

This starts REA over stdio with its original tools and schemas. Discovery needs only REA. To enable optional tools, set `REA_RUNTIME_MODULES` in the MCP client's environment before starting the server. Restart the session after changing the selection.

```powershell
$env:REA_RUNTIME_MODULES = "ghidra,jadx"
npx -y --prefer-online rea-runtime@latest runtime prepare
npx -y --prefer-online rea-runtime@latest doctor --provider ghidra --provider jadx --format json
```

Look for `"healthy":true` in the scoped report. Preparing large downloads in advance helps clients with short startup timeouts.

## Choose tools

`runtime prepare ghidra jadx` prepares the named tools in addition to the environment selection. The selection applies to this invocation. `runtime info --json` prepares the current selection and reports versions, paths and checksums. Other arguments go directly to REA.

| Module | What REA receives | Version setting |
| --- | --- | --- |
| `ghidra` | [Ghidra](https://github.com/NationalSecurityAgency/ghidra/releases) 12.x from 12.2 in `GHIDRA_INSTALL_DIR` | `REA_RUNTIME_GHIDRA` |
| `jadx` | [JADX headless MCP](https://github.com/1013503897/jadx-headless-mcp/releases) JAR selected by REA via `REA_JADX_MCP_JAR` | `REA_RUNTIME_JADX` must match REA |
| `apktool` | [Apktool](https://github.com/iBotPeaches/Apktool/releases) 3.0.2 or newer via `REA_APKTOOL_COMMAND` | `REA_RUNTIME_APKTOOL` |
| `wabt` | [WABT](https://github.com/WebAssembly/wabt/releases) `>=1.0.42 <1.1.0` via `REA_WABT_BIN_DIRECTORY` | `REA_RUNTIME_WABT` |
| `adb` | [Android SDK Platform-Tools](https://developer.android.com/tools/releases/platform-tools) via `REA_ADB_PATH` | `REA_RUNTIME_ADB` required |

Ghidra, JADX and Apktool share a private [Temurin JDK](https://adoptium.net/temurin/releases/). Set `REA_RUNTIME_JDK` to an exact build such as `27.0.1.1+4` to pin it. Only child processes receive the selected `JAVA_HOME` and updated `PATH`.

CLI commands for JADX, Apktool and WASM inspection select their tool automatically. So does `doctor --provider ghidra` or `doctor --provider jadx`. For commands with several possible providers, set `REA_RUNTIME_MODULES` explicitly. Help and version flags skip optional tools.

## Android Platform-Tools

Select `adb` explicitly. Review the [Google SDK terms and download page](https://developer.android.com/tools/releases/platform-tools) first. Supply the exact release and an independently trusted SHA-256 for the complete Windows ZIP.

```powershell
$env:REA_RUNTIME_MODULES = "adb"
$env:REA_RUNTIME_ADB = "37.0.3"
$env:REA_RUNTIME_ADB_SHA256 = "<64 hexadecimal digits>"
$env:REA_RUNTIME_ADB_ZIP = "C:\Downloads\platform-tools_r37.0.3-win.zip"
npx -y --prefer-online rea-runtime@latest runtime prepare
```

For a direct Google download, omit `REA_RUNTIME_ADB_ZIP`. Only after accepting Google's terms yourself, set both `REA_RUNTIME_SDK_LICENSE_ACCEPTED=true` and `REA_RUNTIME_ADB_DOWNLOAD=true`. The pinned release must appear on Google's stable channel. Keep the version and hash set for later starts. The ZIP is only needed for installation.

## Updates and offline use

The default cache is `%LOCALAPPDATA%\rea-runtime`. Set `REA_RUNTIME_CACHE` to a private absolute local directory to change it. The wrapper verifies the full [rea-agents](https://www.npmjs.com/package/rea-agents) archive against npm SHA-512 and optional downloads against SHA-256. It uses the dependencies bundled with REA. Separately installed optional integrations are outside this package.

By default, the wrapper checks for updates to REA and selected tools on first use and at most once every 24 hours per selection, including failed attempts. It keeps verified installations for fallback. Use `REA_RUNTIME_VERSION=7.2.0` to pin REA. Version settings take exact release numbers without a leading `v`.

Set `REA_RUNTIME_OFFLINE=true` to use only verified installations. For a disconnected machine, install the wrapper locally in advance and run `rea-runtime` directly. `npx --prefer-online` may contact npm before the wrapper starts.

The [MIT license](LICENSE) covers this wrapper. Each downloaded tool retains its own license and notices.
