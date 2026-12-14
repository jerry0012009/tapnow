import { spawnSync } from "node:child_process";
import { readFileSync, copyFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { BlobReader, Uint8ArrayWriter, ZipReader } from "@zip.js/zip.js";

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const command = process.argv[2] || "build";
const editions = process.argv[3] ? [process.argv[3]] : ["companion", "backup"];
if (!["build", "zip", "prepare"].includes(command) || editions.some(x => !["backup", "companion"].includes(x))) throw new Error("Invalid build arguments");
for (const edition of editions) {
  const result = spawnSync(process.execPath, ["node_modules/wxt/bin/wxt.mjs", command, "--browser", "chrome", "--mv3"], {
    stdio: "inherit", env: { ...process.env, TAPNOW_EDITION: edition }
  });
  if (result.status !== 0) process.exit(result.status || 1);
  if (command === "zip") {
    const archive = `.output/${edition}/${pkg.name}-${pkg.version}-chrome.zip`;
    const reader = new ZipReader(new BlobReader(new Blob([readFileSync(archive)])));
    let fileCount = 0;
    try {
      const entries = (await reader.getEntries()).filter(entry => !entry.directory);
      const manifestEntry = entries.find(entry => entry.filename === "manifest.json");
      if (!manifestEntry) throw new Error(`Missing manifest.json in ${archive}`);
      const manifest = JSON.parse(Buffer.from(await manifestEntry.getData(new Uint8ArrayWriter())).toString("utf8"));
      if (manifest.version !== pkg.version) throw new Error("Release version mismatch");
      const identity = JSON.parse(readFileSync("extension-identities.json", "utf8"))[edition];
      const derivedID = [...createHash("sha256").update(Buffer.from(manifest.key || "", "base64")).digest("hex").slice(0, 32)]
        .map(c => String.fromCharCode(97 + parseInt(c, 16))).join("");
      if (manifest.key !== identity.key || derivedID !== identity.id) throw new Error("ZIP extension identity mismatch");
      // Publish only the ZIP just built, and compare every entry with the build output.
      for (const entry of entries) {
        const actual = Buffer.from(await entry.getData(new Uint8ArrayWriter()));
        if (!actual.equals(readFileSync(path.join(`.output/${edition}/chrome-mv3`, entry.filename)))) {
          throw new Error(`Stale release entry: ${entry.filename}`);
        }
        fileCount++;
      }
    } finally {
      await reader.close();
    }
    const releaseDir = process.env.TAPNOW_TRIAL_KEY_FILE
      ? "artifacts/private/trial-releases"
      : "releases";
    mkdirSync(releaseDir, { recursive: true });
    const target = `${releaseDir}/tapnow-${edition}-${pkg.version}-chrome.zip`;
    copyFileSync(archive, target);
    console.log(`Release ZIP checked against ${fileCount} build files: ${target}`);
  }
}
