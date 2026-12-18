import semver from "semver";
const adoptium = "https://api.adoptium.net/v3/";
export const javaVersion = /^\d+(?:\.\d+){0,3}\+\d+$/;
const hash = /^[a-f0-9]{64}$/;

export async function request(url, { signal, fetcher = fetch }, timeout = 30000) {
  const timer = AbortSignal.timeout(timeout);
  const response = await fetcher(url, {
    signal: signal ? AbortSignal.any([signal, timer]) : timer,
    headers: { "User-Agent": "rea-runtime" },
  });
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel();
    throw Error("HTTP " + response.status + " for " + url);
  }
  return response;
}

export async function temurin({ min, max }, pin, options) {
  const json = async path => (await request(adoptium + path, options)).json();
  const majors = pin ? [Number(pin.split(/[.+]/)[0])] :
    (await json("info/available_releases")).available_releases.sort((a, b) => b - a);
  for (const major of majors) {
    if (!Number.isInteger(major) || major < min || (max && major > max)) continue;
    const path = pin ? "version/" + encodeURIComponent(pin) : "feature_releases/" + major + "/ga";
    const records = await json("assets/" + path +
      "?architecture=x64&image_type=jdk&os=windows&vendor=eclipse&jvm_impl=hotspot&release_type=ga&page_size=1");
    if (Array.isArray(records) && !records.length) continue;
    const release = records[0];
    const version = release.version_data.openjdk_version;
    const binaries = release.binaries.filter(b => b.image_type === "jdk" && b.os === "windows" &&
      b.architecture === "x64" && b.jvm_impl === "hotspot" && b.heap_size === "normal");
    if (release.vendor !== "eclipse" || release.release_type !== "ga" || binaries.length !== 1 ||
        !javaVersion.test(version) || (pin && version !== pin) || Number(version.split(/[.+]/)[0]) !== major)
      throw Error("Expected a stable Windows x64 Temurin JDK");
    const { checksum, link, name } = binaries[0].package;
    const url = "https://github.com/adoptium/temurin" + major + "-binaries/releases/download/jdk-" +
      encodeURIComponent(version) + "/" + name;
    if (!/^OpenJDK\d+U-jdk_x64_windows_hotspot_[\d._]+\.zip$/.test(name) ||
        link !== url || !hash.test(checksum)) throw Error("Invalid Temurin ZIP or SHA-256");
    return { version, sha256: checksum, url };
  }
  throw Error("No compatible stable Temurin JDK found");
}

const feeds = {
  ghidra: ["NationalSecurityAgency/ghidra", /^Ghidra_(12\.\d+(?:\.\d+)?)_build$/, ">=12.2.0 <13"],
  apktool: ["iBotPeaches/Apktool", /^v(\d+\.\d+\.\d+)$/, ">=3.0.2"],
  wabt: ["WebAssembly/wabt", /^(\d+\.\d+\.\d+)$/, ">=1.0.42 <1.1.0"],
};

export function compatible(kind, version) {
  return feeds[kind][1].test(tagOf(kind, version)) &&
    semver.satisfies(semver.coerce(version), feeds[kind][2]);
}

function tagOf(kind, version) {
  return kind === "ghidra" ? "Ghidra_" + version + "_build" : kind === "apktool" ? "v" + version : version;
}

export function githubAsset(kind, rows, pin) {
  const [repo, pattern] = feeds[kind];
  const releases = rows.filter(r => r.draft === false && r.prerelease === false)
    .map(r => ({ ...r, version: pattern.exec(r.tag_name)?.[1] }))
    .filter(r => r.version && (!pin || r.version === pin) && compatible(kind, r.version))
    .sort((a, b) => semver.rcompare(semver.coerce(a.version), semver.coerce(b.version)));
  const release = releases[0];
  if (!release) throw Error("No compatible stable release of " + kind);
  const { version, tag_name: tag, assets } = release;
  const matches = assets.filter(({ name }) => kind === "ghidra"
    ? /^ghidra_([\d.]+)_PUBLIC_\d{8}\.zip$/.exec(name)?.[1] === version
    : name === (kind === "wabt" ? "wabt-" + version + "-windows-x64.tar.gz" : "apktool_" + version + ".jar"));
  const sha256 = /^sha256:([a-f0-9]{64})$/.exec(matches[0]?.digest)?.[1];
  if (matches.length !== 1 || !sha256) throw Error("Missing unique asset or SHA-256 for " + kind);
  if (kind === "ghidra") {
    for (const match of (release.body || "").matchAll(/SHA-256:\s*(?:<code>|[\x60])?([a-f0-9]{64})\b/gi))
      if (match[1].toLowerCase() !== sha256) throw Error("Inconsistent Ghidra checksum");
  }
  return { version, sha256, url: "https://github.com/" + repo + "/releases/download/" + tag + "/" + matches[0].name };
}

export function reaAsset(pkg, pin) {
  const version = pkg.version;
  const url = "https://registry.npmjs.org/rea-agents/-/rea-agents-" + version + ".tgz";
  if (pkg.name !== "rea-agents" || !/^\d+\.\d+\.\d+$/.test(version) || (pin && pin !== version) ||
      pkg.dist.tarball !== url || !/^sha512-[\w+/]{86}==$/.test(pkg.dist.integrity) ||
      !semver.satisfies(process.versions.node, pkg.engines.node))
    throw Error("Unexpected rea-agents release, SHA-512 or incompatible Node.js version");
  return { version, url, sha512: Buffer.from(pkg.dist.integrity.slice(7), "base64").toString("hex") };
}

export function jadxAsset(text, pin) {
  const version = /\bversion: "(\d+\.\d+\.\d+)"/.exec(text)?.[1];
  const sha256 = /\bsha256: "([a-f0-9]{64})"/.exec(text)?.[1];
  const url = "https://github.com/1013503897/jadx-headless-mcp/releases/download/v" + version +
    "/jadx-headless-mcp-" + version + "-all.jar";
  if (!version || !sha256 || !text.includes('url: "' + url + '"') || (pin && version !== pin))
    throw Error("Expected the JADX version and SHA-256 selected by REA");
  return { version, url, sha256 };
}

export async function discover(kind, pin, options) {
  const json = async url => (await request(url, options)).json();
  if (kind === "rea")
    return reaAsset(await json("https://registry.npmjs.org/rea-agents/" + (pin || "latest")), pin);
  if (kind === "jdk") return temurin(options.range, pin, options);
  if (kind === "adb" && options.descriptor.download) {
    const base = "https://dl.google.com/android/repository/";
    const xml = await (await request(base + "repository2-3.xml", options)).text();
    const name = "platform-tools_r" + pin + "-win.zip";
    const stable = xml.match(/<remotePackage\s+path="platform-tools">[\s\S]*?<\/remotePackage>/g) ?? [];
    if (!stable.some(block => /<channelRef ref="channel-0"\s*\/>/.test(block) &&
        /<uses-license ref="android-sdk-license"\s*\/>/.test(block) &&
        block.includes("<url>" + name + "</url>")))
      throw Error("Expected the pinned stable Windows Platform-Tools release from Google");
    return { version: pin, sha256: options.descriptor.sha256, url: base + name };
  }
  if (kind === "adb" || kind === "jadx") return options.descriptor;
  const base = "https://api.github.com/repos/" + feeds[kind][0] + "/releases";
  const rows = pin ? [await json(base + "/tags/" + tagOf(kind, pin))] : await json(base + "?per_page=100");
  return githubAsset(kind, rows, pin);
}
