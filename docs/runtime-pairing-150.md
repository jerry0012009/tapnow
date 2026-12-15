# Companion and Runtime pairing verification

## Reproduction

The reported popup text was reproduced twice with the actual channel Companion
0.1.36 ZIP and the v0.1.180 Runtime native host built from
`81cd01418f59c30f091b31dba71ac743745a3b88`. Runtime uses the `acu-tapnow`
channel, not the source repository's latest GitHub release. The Companion SHA-256
was `22307eb7e13fea2eb014aacc5113b881fc48934e6e8c98774bf8c99679c58c44`.
Backup 0.1.35 was `f8617f5995532f9d324a5d7fca0ff772a2ce19ec6e7da0c6a9777f2462298d64`.

In Runtime's isolated native browser harness, connect Companion successfully,
open its popup again, save ordinary settings without entering a key, then press
Connect twice. Saving cleared `runtimeConnection` while Runtime kept its
configured grant. Each attempt returned the same confirmed receipt and showed
“本机配置或浏览器目录已改变，请在 Runtime 重新接入”. A fresh Chrome profile
also lacks the old receipt. The user's precise preceding action is unknown.

## Desktop test

Candidate versions retain the source manifests (Companion 0.1.36, Runtime
0.1.180). Identify candidates by PR commits, not version numbers. Build both
from their task branches. On Linux with GTK3, WebKitGTK 4.1, Google Chrome,
Xvfb, D-Bus, Openbox, xdotool and scrot, run from Runtime then TapNow respectively.

```sh
go test -c -tags desktop,production,gtk3 -o .build/pairing/desktop .
```

```sh
npm run extension:build
ACU_DESKTOP_TEST=/absolute/path/to/desktop ACU_LEGACY_HOST=/absolute/path/to/v0.1.180-host xvfb-run -a -s '-screen 0 1600x1000x24' dbus-run-session -- node scripts/check-runtime-desktop.mjs
```

The optional legacy host is built with `go build` from v0.1.180. The desktop
fixture runs the Wails main window, Go handlers, native host registration and
stdio path. It supplies two already logged-in test identities with different
selected keys, an isolated kernel and local HTTP transport fixtures. Chrome
157.0.8103.78 used its developer-mode directory picker. Each private user data
directory links to the fixture HOME's actual native registration. Popup tests
open the extension's own `popup.html`. A synthetic text draft goes through
the installed MV3 background listener and Runtime to the isolated upstream.
No paid model or live account was used.

Expected and observed results on 2026-12-15, with screenshots relative to
`artifacts/private/pairing/chrome/` on the test host, are below.

| Input and action | Expected | Observed | Screenshot |
| --- | --- | --- | --- |
| New install with account A, click once on the auto-opened connection page | Configured, A review | A reply, no local or synced API key, no pending receipt | `fresh.png` |
| Save popup settings and reopen | Still configured | A reply | `settings.png` |
| Load the build in another user data directory, click Connect once | New profile replaces old | A reply | `new-profile.png` |
| Expand Other Agents in Runtime | Receipt confirmed | TapNow Companion connected and setup complete | `desktop-other.png` |
| Quit and restart Runtime with A | No additional click | A reply | `restart.png` |
| Start Runtime with B, open popup and try an A review | No implicit switch | Review denied | `blocked-account.png` |
| Click Connect for B | Use B only | B reply | `explicit-account.png` |
| Replace the native executable with the old host and click Connect | Require app update | Update instruction, no key saved | `legacy-host.png` |

The reverse combination passed Runtime's `scripts/test-tapnow-native.cjs`
with both official ZIPs and the candidate Runtime. It retains the old explicit
Runtime setup and key handoff until the Companion update. Publish Runtime first,
then the independently versioned Companion. Reverting Runtime alone leaves
managed requests unavailable. Reverting Companion requires reconfiguration.

Earlier runs found missing GTK4 (used supported GTK3), a disabled Chrome CDP
install method (used the UI), a picker focus race, a blank Wails window when
running GTK off the initial thread, and an invalid synthetic decision (`pass`
instead of `allow`). These were corrected and the full desktop path rerun.
Legacy tests expecting a stored key and stale-success fallback were adapted to
require a key-free receipt, refusal on account mismatch and explicit retry.
No Windows registry or macOS registration, real login renewal, paid inference,
live canvas, media processing or live team feedback was exercised here.

## Review follow-up on 2026-12-15

The original PR heads `fea14c0765233398ed9c8bd3b07266be48a8682e` (Runtime)
and `69932431aa8d4ff9836683e0f8e96716225cb188` (Companion) reproduced all three
reports. The same tests were repeated with the fixes. To include the new
desktop cases, set `ACU_TAPNOW_VIDEO_SMOKE=1` and `ACU_TAPNOW_SLOW_SMOKE=1`
on the `xvfb-run` command above. The video case downloads the pinned official
tool into the isolated profile. No user media or live credentials are needed.

| Review | Original observation | Retest |
| --- | --- | --- |
| Runtime 4935738564 | First video after direct pairing made zero preparation attempts and returned HTTP 400. | In Chrome, the first `/video-frames` request installed and reached the pinned 0.2.3 tool. A fragment in the synthetic URL triggered the tool's own rejection before downloading media. In a separate fresh directory, the Go test also ran that installed tool's synthetic MOV self-test and observed 12 frames including the late frame. |
| Runtime 4935738590 | A raw 422,390-byte body with escaped characters and a request ID produced a 1,024,001-byte envelope and `invalid native reply`. | Actual loopback and stdio returned the entire body and header at 1,023,999 and 1,024,000 bytes. At 1,024,001 bytes the handler returned a size error, with an 85-byte error frame. |
| Companion 4935737906 | A pending request and a never-answering capability check stayed pending after abort. | Both settled on abort. No listeners remained. A late failure did not affect the next request. With a 75-second memory fixture, the installed extension used the 48-second timeout and returned an isolated review in 48,739 ms. |

Runtime's targeted command was `ACU_TAPNOW_VIDEO_SMOKE=1 go test -count=1
-run 'TestTapnowManaged(Video|Serialized)' -v .`. Companion's was
`node --import tsx --test test/runtime-native.test.ts`. The desktop run also
repeated all rows above, including the old native host. Chrome's one-shot
native messaging API cannot cancel work already sent to the host. Aborting
ends the extension's wait and ignores any later result. No live TapNow media
download or paid audio analysis was attempted.
