import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { TextReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js";
import { IMAGE_REVIEW_TIMEOUT_MS, remainingTeamReviewMs } from "../utils/limits.ts";

test("team review shares the existing page budget and keeps a delivery margin", () => {
  assert.equal(IMAGE_REVIEW_TIMEOUT_MS, 675_000);
  assert.equal(remainingTeamReviewMs(0, 190_000), 350_000);
  assert.equal(remainingTeamReviewMs(0, 20_000 + 180_000 + 190_000), 275_000);
  assert.equal(remainingTeamReviewMs(0, 664_000), 1_000);
  assert.throws(() => remainingTeamReviewMs(0, 664_001), /超时/);
  assert.throws(() => remainingTeamReviewMs(0, 665_000), /超时/);
});

const backup = { version: "0.1.35", size: 198691,
  sha256: "f8617f5995532f9d324a5d7fca0ff772a2ce19ec6e7da0c6a9777f2462298d64",
  url: "https://github.com/jerry0012009/acu-tapnow/releases/download/v0.1.35/tapnow-backup-0.1.35-chrome.zip" };
const identities = JSON.parse(fs.readFileSync("extension-identities.json", "utf8"));

async function fixture(t, version) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "tapnow-scope-"));
  t.after(() => fs.rmSync(cwd, { force: true, recursive: true }));
  const file = name => path.join(cwd, name);
  const json = (name, value) => fs.writeFileSync(file(name), JSON.stringify(value));
  const previous = value => json("runtime-channel.json", { schema: 1, packages: { backup: value } });
  previous(backup);
  json("extension-identities.json", identities);
  json("package.json", { name: "fixture", version });
  fs.mkdirSync(file("releases"));
  for (const edition of ["companion", "backup"]) {
    const writer = new ZipWriter(new Uint8ArrayWriter());
    await writer.add("manifest.json", new TextReader(JSON.stringify({ version, key: identities[edition].key })));
    const body = await writer.close();
    fs.mkdirSync(file(`.output/${edition}`), { recursive: true });
    fs.writeFileSync(file(`.output/${edition}/fixture-${version}-chrome.zip`), body);
    fs.writeFileSync(file(`releases/tapnow-${edition}-${version}-chrome.zip`), body);
  }
  const stage = () => execFileSync(process.execPath, [path.resolve("scripts/runtime-channel.mjs"), "--stage"], { cwd, stdio: "pipe" });
  return { file, previous, stage, json };
}

for (const version of ["0.1.36", "0.1.37", "0.1.38", "0.1.39", "0.1.40", "0.1.41", "0.1.42", "0.1.43", "0.1.44"]) {
  test(`${version} publishes only Companion and the catalog, with the verified previous Backup`, async t => {
    const { file, stage } = await fixture(t, version);
    const archive = `tapnow-companion-${version}-chrome.zip`;
    stage();
    assert.deepEqual(fs.readdirSync(file("runtime-release")).sort(), ["runtime-channel.json", archive]);
    const { packages } = JSON.parse(fs.readFileSync(file("runtime-release/runtime-channel.json")));
    assert.deepEqual(packages.backup, backup);
    const body = fs.readFileSync(file(`runtime-release/${archive}`));
    assert.equal(packages.companion.sha256, createHash("sha256").update(body).digest("hex"));
    assert.equal(packages.companion.size, body.length);
    assert.equal(packages.companion.version, version);
    assert.equal(packages.companion.url, `https://github.com/jerry0012009/acu-tapnow/releases/download/v${version}/${archive}`);
    assert.throws(stage, /EEXIST/);
  });
  test(`${version} rejects drift in retained version, hash, URL, size, fixed key and new ZIP`, async t => {
    await checkDrift(t, version);
  });
}

async function checkDrift(t, version) {
  const { file, stage, previous, json } = await fixture(t, version);
  for (const change of [{ version: "0.1.36" }, { sha256: "a".repeat(64) }, { url: "https://example.com" }, { size: 1 }]) {
    previous({ ...backup, ...change });
    assert.throws(stage, /Backup catalog differs/);
  }
  previous(backup);
  json("extension-identities.json", { ...identities, backup: { ...identities.backup, key: identities.companion.key } });
  assert.throws(stage, /Unexpected Runtime extension identity/);
  json("extension-identities.json", identities);
  const archive = file(`releases/tapnow-companion-${version}-chrome.zip`);
  fs.appendFileSync(archive, "corrupt");
  assert.throws(stage, /ZIP differs/);
  const writer = new ZipWriter(new Uint8ArrayWriter());
  await writer.add("manifest.json", new TextReader(JSON.stringify({ version: "0.1.35", key: identities.companion.key })));
  const wrongVersion = await writer.close();
  fs.writeFileSync(file(`.output/companion/fixture-${version}-chrome.zip`), wrongVersion);
  fs.writeFileSync(archive, wrongVersion);
  assert.throws(stage, /Wrong version or identity/);
  assert.ok(!fs.existsSync(file("runtime-release")));
}

test("normal dual releases keep both current ZIPs and exclude unrelated files", async t => {
  const { file, stage } = await fixture(t, "0.1.34");
  fs.writeFileSync(file("releases/unrelated-chrome.zip"), "old");
  stage();
  assert.deepEqual(fs.readdirSync(file("runtime-release")).sort(), ["runtime-channel.json",
    "tapnow-backup-0.1.34-chrome.zip", "tapnow-companion-0.1.34-chrome.zip"]);
  const { packages } = JSON.parse(fs.readFileSync(file("runtime-release/runtime-channel.json")));
  assert.equal(packages.backup.version, "0.1.34");
  assert.equal(packages.companion.version, "0.1.34");
});
