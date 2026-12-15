import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { normalizeAcuEndpoint } from "../utils/acu-endpoint.ts";
import { assertOpenAiUrl } from "../utils/llm.ts";
import { TAPNOW_MATCHES } from "../utils/tapnow-site.ts";

function extensionIdFromPublicKey(base64Key) {
  const digest = crypto.createHash("sha256").update(Buffer.from(base64Key, "base64")).digest();
  return [...digest.subarray(0, 16)]
    .flatMap((byte) => [byte >> 4, byte & 15])
    .map((nibble) => String.fromCharCode(97 + nibble))
    .join("");
}

test("built 0.1.36 Companion and Backup manifests preserve fixed Runtime IDs, dual-site matches, and WorkRally assets", () => {
  const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
  const identities = JSON.parse(fs.readFileSync("extension-identities.json", "utf8"));
  assert.equal(pkg.version, "0.1.36");

  const companionDir = path.resolve(".output/companion/chrome-mv3");
  const backupDir = path.resolve(".output/backup/chrome-mv3");
  assert.equal(fs.existsSync(path.join(companionDir, "manifest.json")), true);
  assert.equal(fs.existsSync(path.join(backupDir, "manifest.json")), true);

  const companionManifest = JSON.parse(fs.readFileSync(path.join(companionDir, "manifest.json"), "utf8"));
  const backupManifest = JSON.parse(fs.readFileSync(path.join(backupDir, "manifest.json"), "utf8"));

  assert.equal(companionManifest.version, pkg.version);
  assert.equal(backupManifest.version, pkg.version);
  assert.equal(companionManifest.key, identities.companion.key);
  assert.equal(backupManifest.key, identities.backup.key);
  assert.equal(extensionIdFromPublicKey(companionManifest.key), identities.companion.id);
  assert.equal(extensionIdFromPublicKey(backupManifest.key), identities.backup.id);

  assert.deepEqual(companionManifest.content_scripts[0].matches, [...TAPNOW_MATCHES, "https://workrally.qq.com/*"]);
  assert.ok(companionManifest.host_permissions.includes("https://workrally.qq.com/*"));
  assert.ok(companionManifest.host_permissions.includes("https://*.acucompute.com/*"));
  assert.ok(companionManifest.host_permissions.includes("https://*.acu.best/*"));
  assert.ok(companionManifest.permissions.includes("sidePanel"));
  assert.ok(companionManifest.permissions.includes("nativeMessaging"));
  assert.equal(companionManifest.side_panel?.default_path, "sidepanel.html");
  assert.equal(fs.existsSync(path.join(companionDir, "connect.html")), true);
  assert.equal(fs.existsSync(path.join(companionDir, "sidepanel.html")), true);
  assert.equal(fs.existsSync(path.join(companionDir, "WorkRally-LICENSE.txt")), true);
  assert.equal(fs.existsSync(path.join(companionDir, "zip-js-LICENSE.txt")), true);

  assert.equal(fs.existsSync(path.join(backupDir, "connect.html")), true);
  assert.equal(fs.existsSync(path.join(backupDir, "backup.html")), true);
  assert.equal(fs.existsSync(path.join(backupDir, "library.html")), true);
});

test("export-runtime-source allowlists companion-public and excludes repo history and release ZIPs", () => {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), "tapnow-runtime-export-"));
  try {
    execFileSync(process.execPath, ["scripts/export-runtime-source.mjs", target], { stdio: "pipe" });
    assert.equal(fs.existsSync(path.join(target, "companion-public", "WorkRally-LICENSE.txt")), true);
    assert.equal(fs.existsSync(path.join(target, "extension-identities.json")), true);
    assert.equal(fs.existsSync(path.join(target, "docs", "RUNTIME_AGENT.md")), true);
    assert.equal(fs.existsSync(path.join(target, ".github", "workflows", "release.yml")), true);
    const releaseWorkflow = fs.readFileSync(path.join(target, ".github", "workflows", "release.yml"), "utf8");
    const zipStepIndex = releaseWorkflow.indexOf("npm run extension:zip");
    const testStepIndex = releaseWorkflow.indexOf("npm test");
    assert.ok(zipStepIndex >= 0 && testStepIndex > zipStepIndex);
    assert.equal(fs.existsSync(path.join(target, ".git")), false);
    assert.equal(fs.existsSync(path.join(target, "releases")), false);
    assert.equal(fs.existsSync(path.join(target, "artifacts")), false);
    assert.equal(fs.existsSync(path.join(target, "examples")), false);
  } finally {
    fs.rmSync(target, { recursive: true, force: true });
  }
});

test("assertOpenAiUrl and normalizeAcuEndpoint enforce HTTPS official ACU and OpenAI endpoints", () => {
  assert.equal(normalizeAcuEndpoint("https://acu.best"), "https://acu.best/v1");
  assert.equal(normalizeAcuEndpoint("https://console.acucompute.com/acu"), "https://console.acucompute.com/acu/v1");
  assert.equal(assertOpenAiUrl("https://api.openai.com/v1/"), "https://api.openai.com/v1");
  assert.equal(assertOpenAiUrl("https://api.acucompute.com/v1"), "https://api.acucompute.com/v1");
  assert.equal(assertOpenAiUrl("http://127.0.0.1:8787/v1", true), "http://127.0.0.1:8787/v1");

  assert.throws(() => normalizeAcuEndpoint("https://evil-acu.best/v1"));
  assert.throws(() => assertOpenAiUrl("http://api.openai.com/v1"));
  assert.throws(() => assertOpenAiUrl("https://example.com/v1"));
  assert.throws(() => assertOpenAiUrl("https://user:pass@api.openai.com/v1"));
});
