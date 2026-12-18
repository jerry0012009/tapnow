import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { BlobReader, TextWriter, ZipReader } from "@zip.js/zip.js";

// Both editions are built and tested. Only stage assets selected for publication.
if (process.env.TAPNOW_TRIAL_KEY_FILE) throw new Error("Runtime channel must not contain a trial key");
const { name: packageName, version } = JSON.parse(readFileSync("package.json", "utf8"));
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Invalid version");
const identities = JSON.parse(readFileSync("extension-identities.json", "utf8"));
const companionOnly = ["0.1.36", "0.1.37", "0.1.38", "0.1.39", "0.1.40", "0.1.41", "0.1.42", "0.1.43", "0.1.44"].includes(version);
// The published Runtime ZIP differs from the same-version development build.
const retainedBackup = {
  version: "0.1.35",
  url: "https://github.com/jerry0012009/acu-tapnow/releases/download/v0.1.35/tapnow-backup-0.1.35-chrome.zip",
  sha256: "f8617f5995532f9d324a5d7fca0ff772a2ce19ec6e7da0c6a9777f2462298d64",
  size: 198691
};
if (companionOnly) {
  for (const [edition, id] of Object.entries({ backup: "lohhkeighnafehcjelhlimegfgpelghg", companion: "illffggofpdcjmdcenajnbmnokoclabh" })) {
    const hash = createHash("sha256").update(Buffer.from(identities[edition].key, "base64")).digest("hex");
    const derived = [...hash.slice(0, 32)].map(c => String.fromCharCode(97 + parseInt(c, 16))).join("");
    if (identities[edition].id !== id || derived !== id) throw new Error("Unexpected Runtime extension identity");
  }
  for (const catalog of ["runtime-channel.json", "runtime-release/runtime-channel.json"].filter(existsSync)) {
    const previous = JSON.parse(readFileSync(catalog, "utf8"));
    if (previous.schema !== 1 || !isDeepStrictEqual(previous.packages?.backup, retainedBackup)) {
      throw new Error("Backup catalog differs from verified 0.1.35");
    }
  }
}
const packages = {};
const assets = new Map();
for (const edition of companionOnly ? ["companion"] : ["companion", "backup"]) {
  const name = `tapnow-${edition}-${version}-chrome.zip`;
  const body = readFileSync(`releases/${name}`);
  const built = readFileSync(`.output/${edition}/${packageName}-${version}-chrome.zip`);
  if (!body.equals(built)) throw new Error(`Release ZIP differs from verified build: ${name}`);
  const reader = new ZipReader(new BlobReader(new Blob([body])));
  try {
    const entry = (await reader.getEntries()).find(file => file.filename === "manifest.json");
    const manifest = JSON.parse(await entry.getData(new TextWriter()));
    if (manifest.version !== version || manifest.key !== identities[edition].key) throw new Error(`Wrong version or identity: ${name}`);
  } finally { await reader.close(); }
  packages[edition] = { version, url: `https://github.com/jerry0012009/acu-tapnow/releases/download/v${version}/${name}`,
    sha256: createHash("sha256").update(body).digest("hex"), size: body.length };
  assets.set(name, body);
}
if (companionOnly) packages.backup = retainedBackup;
const channel = JSON.stringify({ schema: 1, packages }, null, 2) + "\n";
const stageArg = process.argv.indexOf("--stage");
if (stageArg !== -1) {
  const stageDir = process.argv[stageArg + 1] || "runtime-release";
  mkdirSync(stageDir); // Refuse to mix stale archives into a new release.
  assets.set("runtime-channel.json", channel);
  for (const [name, data] of assets) writeFileSync(path.join(stageDir, name), data);
} else {
  writeFileSync("runtime-channel.json", channel);
}
