# GM-controlled screen mode

**Proposed · 13 December 2026 · [Roadmap item 20](../../ROADMAP.md#playing-together)**

A GM can put a handout, a portrait or a map on a TV or projector while continuing to prepare the next scene privately. The display needs a browser on the same network. The hosting computer runs the service, even when the GM controls it from a paired laptop.

## A session at the table

1. The GM starts hosting, opens **Table → Screen** and selects **Connect a screen**. Show a copyable address and QR code for the selected table address with `/screen` appended. For example, if players open `http://192.168.1.40:47530/`, the TV opens `http://192.168.1.40:47530/screen`. Keep the actual host, scheme and port, including configured HTTPS.
2. Someone types that address into the TV browser, enters the existing six-digit room code and presses **Connect**. Preserve leading zeroes. Ask for the code even when the table is discoverable. No player name, app install or account is needed.
3. The TV and GM panel show the same short pairing phrase. The GM compares them and presses **Allow**. Until then the TV sees only a waiting page. On approval, show a neutral background and an optional **Full screen** button. The page still fills the browser if fullscreen is unavailable.
4. The GM opens a public location, chooses **Preview for screen**, checks the exact player-facing content privately and presses **Show on screen**. The TV now shows the location. Opening a monster's stat block on the GM device leaves the TV unchanged.
5. The GM can page through the text, replace it with a clue or blank the screen between scenes. Disconnecting ends the pairing. Ending the table also clears presentation state.

## Three separate destinations

| Path      | Who uses it                                  | What happens when the GM presents                                                                                      |
| --------- | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `/`       | Players on their own devices                 | Their current page stays open. **Show to players** still offers an optional spotlight.                                 |
| `/gm`     | An authorised GM browser                     | The GM can preview, present, blank or disconnect just as on the host.                                                  |
| `/screen` | One approved shared display per hosted table | The selected item fills the page immediately. No library, navigation, chat, roster, controls for play or GM interface. |

Keep the display independent of the current editor, player spotlight and whispers. A second browser cannot displace an approved display. **Replace screen** first clears and revokes the old session. Wait for a clear acknowledgement or the last display permission to expire before opening another pairing window.

## What the GM controls

Keep a **Screen** control visible while the GM moves between views. Show connection state, the current item and an always available **Blank** button. The Table panel holds the larger preview, display address and connection controls.

| Action                 | Behaviour                                                                                                                                                                         |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Preview for screen** | Commit focused fields and wait for pending saves. Stop on conflict or failure. Show the exact public output privately, including any whole-body warning outside the display area. |
| **Show / Replace**     | Recheck the approved display, GM access and preview version on the host. Show **Sending** until the TV confirms it rendered this revision.                                        |
| **Previous / Next**    | Let the GM advance large, readable pages of text. Use the display size to paginate and show the GM the page count.                                                                |
| **Blank**              | Clear the current item, revoke its media and keep the pairing. Require a fresh **Show** for the next item.                                                                        |
| **Disconnect**         | Clear the display, revoke the pairing and return the TV to the code form.                                                                                                         |

### First release

- **Quick message.** Type a clue such as “The bell rings twice” and preview it as plain text. Keep it in memory until replaced, blanked or disconnected. It creates no campaign page or chat message.
- **Text handout.** Show a title and the public Markdown section with large type. Allow only approved formatting. Discard raw HTML and embedded resources. Render eligible links as inert text.

Follow the [public content rules](README.md#public-content-rules). Presenting never sets `shared` or changes an audience. A private page, a restricted handout or a malformed audience cannot be shown. The GM can prepare a separate public copy.

### Later releases

Add control from an authorised GM device. Then show individual public portraits and maps. Start fitted to the display and send **Zoom** and **Move** in image-relative coordinates. A viewport never grants access to hidden pixels. Only show protected maps with the [host-rendered image and permitted overlays](map-fog-of-war.md). If a safe render is unavailable, block presentation and explain why to the GM. A standalone picture, a single rendered PDF page and public turn order can follow. Never send an entire PDF to show one page.

## Pairing and access

1. Register `/screen` and `/screen/` beside the existing pages in [server.rs](../../src-tauri/src/table/server.rs). Serve a small embedded page with local assets, a restrictive content security policy and no persistent campaign content. Use the selected address from [HostPanel.tsx](../../src/features/table/HostPanel.tsx). Encode only the URL in the QR code. For [HTTPS tables](../playing-at-the-table.md#secure-table-connections), require the TV to trust the certificate and keep HTTPS and WSS throughout.
2. Accept the current room code only during a short GM-opened pairing window. Send it in a request body. Rate-limit attempts and expire pending requests. Explain closed pairing, waiting, denial and expiry on the TV without revealing table details. Bind **Allow** to the matched pending request and close the window after approval.
3. Keep a new credential in memory, scoped to this display and hosting session. Never read saved player or GM credentials, create a player seat or put secrets in URLs or logs. A reload, expired pairing, campaign switch or host restart requires a fresh code entry and approval.
4. Use a separate screen stream following the [live connection](../../src-tauri/src/table/server/live.rs) patterns for origin checks, single-use tickets and fresh snapshots. Send only `blank`, `present` or `closed` state and the minimum display data. Recheck permission on every media request and use `Cache-Control: no-store`. Deny access to the element index, raw assets, player actions and GM calls.

## Keeping controllers in sync

Keep the presentation in host memory beside `Spotlight` in [table/mod.rs](../../src-tauri/src/table/mod.rs). Track a new epoch for each host session, display identity, presentation revision, source ID and versions, page or viewport and last acknowledgement. Use typed controls via [tauri.ts](../../src/lib/tauri.ts) and the [GM command handler](../../src-tauri/src/table/gm.rs).

- Subscribe once per active GM workspace to host events or GM-only live updates. Keep the subscription active with the Table panel closed. Fetch the current state after reconnect and reject status from an old epoch or revision. Never send controller state or previews to the TV or players.
- Carry the authenticated controller identity, epoch, display and expected revision through each command. Bind preview to the exact text, permissions, linked targets, image digests, annotations and reveal revision. After any slow read or render, recheck the controller’s GM role, session, display, source and expected revision immediately before publishing. Reject stale commands and clear on loss of the presenting GM’s authority.
- **Blank** and revocation must interrupt pending work. Advance the revision, stop renewals and invalidate old references immediately. Discard late responses, renders and acknowledgements. Confirm **On screen** only after the TV has rendered the current revision.

## Failure and recovery

**Check the source every five seconds.** Renew permission to show the item for at most 15 seconds only after fresh validation of the session, controller, audience, content and actual media bytes. A file watcher alone can miss an image replaced in place. A failed read, change, deletion or loss of access clears the presentation and requires another preview. Unrelated edits leave it alone.

**Enforce expiry on the TV.** Tie each renewal to the epoch, display, revision and a fresh request with a fixed deadline. Measure the 15 seconds from the request on the TV’s monotonic clock. Reject late or replayed replies. A heartbeat, image load or old frame cannot extend the deadline. On expiry, socket loss, render failure or `pagehide`, clear the content and release media immediately. Keep it blank on history restoration or reconnect until a fresh authenticated snapshot arrives.

**Report uncertainty.** Send a clear acknowledgement only after removing the old content. Without it, show **Clear unconfirmed** until the last lease expires, then **Expired**. Expiry lets the host proceed with replacement. It cannot prove a frozen TV has cleared or recall screenshots.

**Allow one map exception.** Only a successful, explicit **Apply to map** for the displayed map may automatically refresh its reveal. Record the authorised change from the old reveal revision to the new one alongside the verified save. A renewal that sees this change while rendering is in progress must withhold the old lease and wait for the verified render. If the lease expires first, clear the screen, cancel the pending render and require a new preview. Recheck the controller, display, presentation revision, map identity, audience, body, source image and underlying annotations. If only the reveal changed, recompute permitted overlays and send the new render. Otherwise clear and require another preview. A newer **Blank** or **Replace** always wins.

## Delivery and acceptance

| Slice               | Evidence required                                                                                                                                                                                                                                                                                                                       |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pair and blank      | Test leading zeroes, wrong and expired codes, denial, broadcast on and off, trusted HTTPS, replacement and unchanged player counts. Prove display credentials cannot access the player library or GM commands.                                                                                                                          |
| Present text        | Inspect transmitted bytes and displayed text for the [shared fixtures](README.md#public-content-rules). Check long pages at 720p and 1080p. Confirm a message creates no file or chat record. A targeted spotlight and private GM navigation leave the screen alone.                                                                    |
| Recover             | Drop Wi-Fi, replay an old renewal, restore browser history and stop hosting. Confirm expiry within 15 seconds of the last valid request, honest unconfirmed status and no stale content after reconnect or replacement.                                                                                                                 |
| Control remotely    | Use an authorised GM browser with its panel closed and a player on the same LAN. Revoke access or blank the screen from the host during a slow command. Reject stale status, acknowledgements and commands across host restarts.                                                                                                        |
| Add images and maps | Replace an image in place without a watcher event, blank during a slow load and change an annotation during a reveal. Trigger a renewal during a slow **Apply**, then repeat with a concurrent **Blank**. Inspect the actual bytes for hidden pixels. Only a deliberate reveal on an otherwise unchanged map may refresh automatically. |

Update [Playing at the table](../playing-at-the-table.md) with the three addresses and a TV setup checklist when the feature ships.
