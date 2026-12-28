# Changelog

What changed in each version of Campaign Forge. The first part of each version is for people who use the app. **For developers** covers the code, the build and the file formats.

Downloads for every version are on the [Releases page](https://github.com/serwidlick/campaign-forge/releases). To add an entry, see [Changelog entries](https://github.com/serwidlick/campaign-forge/blob/development/README.md#changelog-entries).

## Unreleased

### New

- **Resume table** brings a table back after the app or the computer crashed, with the same join code. Players who were seated sit back down by themselves, with their page and their unsaved typing. Chat, minigames and an active pause do not come back. If the computer's credential store can't be used, the app says that players have to join again by hand.
- If you start a new table instead, paired devices still come back to it without anyone pressing Join.
- **The Android app has a player view made for phones.** Five tabs sit under your thumb: Home, Character, Map, Known and Notes. Home opens on the picture the GM is showing, with the party and their hit points below it. Tablets, TVs and the desktop app look as they did.
- On a phone, tap your hit points to type damage or healing, and take a short or long rest from the sheet. **Undo** takes back a slip.
- On a phone, everyone at the table, the chat, the games, the party stash and **Leave table** are behind the faces at the top. **Pause** stays beside them on every screen.

### Improved

- On a phone, **You’re up** fills the screen when your turn comes. While you are writing it is only a line at the top.
- The Android app looks for tables on the Wi-Fi as soon as you open it. Tap one to sit down. The first time at a table it asks for the GM’s code, which also shows you the agreed lines and veils. You can skip it.
- If the GM's computer changes network while hosting, the Table panel shows the new address and QR code within about ten seconds and says what players need to do.
- A phone that opened the table at a number address now says when the GM may have changed network, instead of only trying again.

### Fixed

- A player's open note or character sheet no longer closes, taking unsaved typing with it, when the app loses the GM.
- Pausing while you write a note at a table no longer adds empty lines to it. In the player app the next words landed on a line of their own. A space you type at the end of the title stays too.
- A table that could not be announced when hosting started is announced once the network allows it.
- The GM’s page in a browser no longer opens with an error saying “get campaign is only available in the Campaign Forge app”, and reloading it keeps your place at the table instead of joining again.

### For developers

- `GET /api/table` has two new optional fields, `run` and `table`. `GET /api/host-proof` returns them signed by a new host key, kept beside the device key. `JoinRequest` takes `rejoin` (#190).
- While hosting, the app keeps `table-session.json` in its data directory. It is deleted when hosting stops or the app quits. Devices removed from the table then move to `table-removed.json` (#190).
- `src/features/mobile/` holds the phone's screens. `usePhone()` in `src/lib/use-phone.ts` picks them in `App.tsx`, and nothing else loads them. They share the store, the `PlayerSource` and the drafts (`use-sheet-draft.ts`, `use-note-draft.ts`) with the desktop's player view. `node tests/browser/mobile-player.mjs` walks through them (#221).
- Editing the title or description of a pull request runs **commitlint** again instead of skipping it. The skip blocked the release pull request until it was closed and reopened (#217).
- CI now audits JavaScript dependencies too: `pnpm js:audit` fails on a high or critical advisory, and temporary exceptions go in `pnpm-workspace.yaml`. Vite (8.3.7), DOMPurify (3.5.2, including the copies the phone page and website ship), cross-spawn and semver are updated past known advisories. (#199)

## 0.8.0 - 2026-12-28

### Before you update

- **Chat is off until the GM switches it on.** To have it back, open **Plugins** and set **Chat** to **Everyone**. You do this once for each campaign.
- **Update every computer that hosts the campaign**, every GM and the installed player and TV apps together, and reload any browser that has the table open. Hosts on 0.7.4 or older can send quest statuses, private relations, secrets and hidden theory pins to players.
- The **Pause** button is on in every campaign, older ones included. Read [what it can and can't hide](https://github.com/serwidlick/campaign-forge/blob/development/docs/playing-at-the-table.md#safety) with your players first.
- **Look through your older encounters.** Combatants you ticked **Show on screen** now appear on a TV with their portrait and name, not one letter. An alias such as “Hooded figure” keeps the portrait hidden.

### New

- **Prep next session** gathers last time, unfinished beats, open quests and likely characters on one page. Beats you did not reach can be carried over.
- **Loose ends** lists quiet quests, NPCs seen once and pages nothing links to.
- Quests can be marked **Active**, **Complete** or **Dropped**. Players never see this.
- **Relations** say how two pages are connected, such as _sister of_ or _owes money to_, and show on both pages and in the graph. They are private until you share them.
- **Secrets** hold things the party can find out, with a record of who has learned each one. Players who learn one get it as a clue, without your notes.
- **Random tables** roll from a page by dice, weight or equal chance. Edit the rows in a grid and add results to what you are writing.
- **Improvise NPC** rolls a name, a want and a quirk over whatever page is open.
- **Solo play** adds an oracle beside your journal.
- **Capture** a line during play and sort it onto the right page later.
- **Faction clocks** show what is due when you move the world's date, and you decide what happens.
- Draw a **battle map** in the app from a blank sheet, with walls, rooms and terrain.
- Import an **Obsidian vault**, or any folder of Markdown, as linked pages.
- Hand an adventure to another GM as one file with **adventure packs**.
- A **Plugins** menu chooses who has chat, the dice tray, the party stash and theories.
- **Theories** gives players a shared board to pin pages, write cards and connect them.
- The **party stash** holds shared loot and coins that players claim onto their sheets.
- **Safety tools**: anyone can pause the table without the app showing who asked, and the group's lines and veils are in reach.
- **Turn alerts** tell players when their character is up or next in a shared encounter, with a banner on every page and a buzz on phones that can. The bell at the top turns the alerts, or all buzzing, off on that device.
- Players can search the pages shared with them, and see which are new or updated.
- **What’s new** on the welcome screen shows this list in the app, on Android too. On a computer, the update strip also shows what a new version brings before you install it.
- The Android app has a layout for Android TV and Google TV that works with the remote.

### Improved

- **Connect a TV without typing the room code.** While you connect a screen, your table shows up on the TV, even if you keep it unlisted. Choose it there, check that both screens show the same phrase and press **Allow screen**. The room code still works. Update the TV app to see the list.
- **A TV follows a running scene almost at once.** That goes for turns, token moves, counters, dice, dates, text, what you show or hide, and dragging or zooming a map. Tokens slide to their new square. A part of a map that comes into view can look soft for a moment and turns sharp when you stop. Update the installed TV apps, and reload a TV that uses the browser page. Older ones still work, at the old speed.
- Battle maps on a TV show the portrait and name of each combatant you tick **Show on screen** in the encounter. **Show all on screen** ticks everyone at once.
- **Scenes** says how many tokens on a battle map are blank, and why.
- Campaigns with many pages open faster.
- Lists with many portraits load faster.
- The graph can be used with a keyboard.

### Fixed

- In the Windows app, characters can be dragged onto a battle map. You can also drag combatants and the scenes of a playlist into order, and drag campaign sources onto a scene. Before, none of these did anything there.
- Players' devices receive only the page details meant for them. Before, they also got any the host did not know to be private, such as those added by other programs.
- A guest can no longer sit down under a player’s ID and read, change or delete that player’s private notes. The table no longer tells a device that has not joined who the players are.
- Page links open in the player reader and the assistant.
- A note the assistant adds to a page, and a section a book import adds to one, no longer land under **Players know**, where players at the table could read them at once. They go above that heading. The assistant leaves a shared page without a **Players know** section alone and says why, a book import stops before writing anything, and its review marks every match that is **shared with players**.
- Text you had just typed on an open page is no longer replaced when the assistant or a book import changes that page. Your text is saved first, and the page then shows both.
- The table no longer offers the address of a network adapter that is down.
- A picture in an assistant reply, or in a page a player reads in the app, is shown as its description and is no longer fetched from the internet, where its address could give away what you wrote. The app now loads pictures only from the campaign and the table.
- The Android player app is now built to work on devices that use 16 KB memory pages.
- A paragraph that starts with **Mr.**, **Dr.**, **St.**, **No.**, **Ms.** or another short word and a full stop is no longer saved as `1.`. Check pages you edited before this update for paragraphs that now start with `1.`.
- Clicking into a page that ends in a list, heading, quote or code block no longer saves it again. To write below one of these, press **Enter** at its end, twice in a list or quote, or the down arrow in a code block.
- `&`, `<` and `>` in a page stay as you typed them instead of being saved as `&amp;`, `&lt;` and `&gt;`. Ones saved that way before are put right the next time you edit the page.
- A film or soundtrack no longer gets stuck when a TV, or the preview in **Now playing**, joins it at an unlucky moment.
- On the desktop app, saying no now stops the action when you are asked about removing every drawing from a map, replacing the image of a map with fog, importing or preparing very large media, downloading from YouTube, or cancelling a media task before you close. Before, the action went ahead without waiting for your answer.
- The phone page in a browser shows the turn order of a shared encounter. Without a battle map it showed only the title and any text.
- **One damaged file no longer stops a campaign opening.** A page that is not plain UTF-8 text or cannot be read, or a second copy of a screen media file left by Dropbox, OneDrive or Syncthing, is left out and the rest of the campaign opens. A notice at the top lists the files that were left out and why. They stay on disk untouched and are never sent to players. If a second copy of a damaged page is in the folder, players don’t see that copy either until you repair or remove the damaged file.

### For developers

- A screen can `pair` without a `code` while the GM is connecting one, and `preflight` says so with `joinable`. `Registration::show_to_screens` announces an unlisted table to TVs for that time.
- Things inside the page are dragged with `useListDrag` or `useDragOnto` from `src/components`. HTML drag and drop does nothing in the Windows app, so lint and the browser checks refuse it.
- Every change to a running scene goes through `Session::update_picture`, which sends a display the difference between two pictures instead of a new one. A new kind of layer gets this without code of its own, and a test fails until it has an example. See [Changing a picture that a TV shows](https://github.com/serwidlick/campaign-forge/blob/development/docs/architecture.md#changing-a-picture-that-a-tv-shows) (#209).
- A map that is dragged or zoomed live is sent to a display as a shift and the parts that are new, worked out against the picture that display confirmed. Maps are drawn on whole pixels, with a dedicated scaling routine on several threads. Loops over every pixel live in the small `src-tauri/pixels` crate, so `pnpm tauri:dev` and the tests optimize them (#194).
- A picture with a map or a turn order is split into a still picture and small sprites. A display that says it can draw them gets a turn or a move as positions in its next poll, under the same picture revision (#186).
- Players receive only the frontmatter keys listed for each kind of page. A test fails when a new field has no decision about who sees it (#170).
- The host checks the seat before it reads a request body, and limits what a device can send (#168).
- `GET /api/table` gives the players and the calendar only to a request with a session token, and a guest name shaped like an ID is refused at the join. `Viewer::is` in `table/share.rs` is the one check that a note, a sheet or a stash claim is the caller’s (#206).
- Plugins are registered in Rust, and each campaign's choices are saved in `campaign.json` (#132, #134).
- A write to a page from outside its editor goes through `writeOutsideEditor` in the campaign store: it saves the editor’s draft, takes its turn in the page’s write queue and refreshes an open copy. `addGmText` in `features/bible/gm-text.ts` places text outside the players’ section (#198).
- One list decides which files an import may write (#172), and one helper retries settings that another GM changed first (#171).
- The desktop content security policy no longer allows `https:` in `img-src`, and the Markdown renderers for assistant replies and the player reader map `img` to `imageAsText` in `src/lib/markdown-image.tsx`. A feature that needs a remote picture should fetch it in Rust or allow its one host.
- The website is written in `site-src/` and built into `site/` with `pnpm site:build` (#130).
- The rich editor's Markdown setup lives in `src/features/bible/editor-extensions.ts`, and `tests/markdown.test.mjs` runs against it. It reads ordered lists with marked alone, has no trailing node, and writes `&`, `<` and `>` as entities only where they would be read as an entity, a tag or a quote marker.
- The macOS check in CI runs on Intel runners (#145).
- The element scan skips a file it cannot read or decode instead of failing, and an ordinary open skips a screen media record or playback record that is unreadable or not named by an ID. `list_skipped_files` (also a remote GM command) returns their paths and reasons. The offline scene upgrade still refuses such records.
- Release pages, the app's **What’s new** window and the notes in `latest.json` all come from this file.

## 0.7.4 - 2026-12-18

### New

- Import a 5e character sheet from a PDF, and repair one that came in wrong.
- Run live scenes straight from **Now playing**.

### Improved

- **Now playing** keeps its pictures, queue and map controls steady while screens update.

### Fixed

- Unsaved drafts and players' notes survive page changes, slow saves and pairing.
- Scenes the GM chose stay on screen when player sharing changes.
- Screens update when a linked map pin's page is shared or hidden.
- 5e spell slots and repeated hit point changes are counted correctly.

### For developers

- Character sheet saves are versioned, so changes made at the same time are not overwritten.
- Players and screens use the same rules for where a Markdown section ends.

## 0.7.3 - 2026-12-17

### Before you update

- Campaigns from older versions are upgraded in a copy. Pause any cloud sync before you open one, keep the original and the backup, and use the upgraded copy from then on.

### New

- Fight on a **battle map** with a square grid and tokens. Players can move their own token on their turn, in the app or a browser, and the map can go on a screen.
- Organise visual cues in groups and play several at once.
- Add countdowns, progress trackers, world dates and private dice rolls to scenes.
- Show a page or a cropped part of a PDF in a scene.
- Rehearse a scene's video in private, and choose how it is framed.

### Improved

- Snow, embers, autumn leaves and fog look better.
- Moving a map from **Now playing** responds at once while the screens catch up.

### Fixed

- Timers and cues keep running when a map or a token moves.

### For developers

- Scene playback uses one cue overlay and one group scheduler (#109).
- Android releases are checked against the release keystore's certificate.

## 0.7.2 - 2026-12-16

### New

- **Visual cues** for scenes: image and portrait cards, map highlights, and weather such as rain, fog, waves and thunder.
- An effect library to browse, preview, save and layer your own effects.
- Built-in ambience, and sounds linked to a cue.

### Improved

- The scene queue and live controls are in one place, with a preview that matches the players' screen.
- Larger recordings can be imported, with a warning before a long transfer.

### Fixed

- Cues and timers keep running when you move a live map.
- Controls in **Now playing** and the scene editor stay where they are during updates.

## 0.7.1 - 2026-12-16

This version also holds the work prepared as 0.7.0, which was never published.

### New

- Control up to eight TVs, projectors and browser displays from the GM's window.
- **Scenes**: prepare what the screens show, run it from a queue, and edit it live.
- **Now playing** shows the running scene, its play order, sound and screens together.
- **Fog of war** hides the parts of a map the party has not seen.
- Play audio and video in scenes, with playlists, sound groups and a sound check for each screen.
- Import YouTube videos you have the right to use, on the desktop.
- Back up a campaign to a zip file.
- Choose which combatants a screen shows, and under what name.
- Link encounters to the beats of a session.

### Fixed

- Edits are saved before you leave a page or close the app. A failed save is shown and can be retried.
- Markdown the editor cannot show is kept, and opens as source.
- A page whose sharing settings cannot be read stays private.
- Calendar changes that would break existing dates are refused.
- Removing the combatant whose turn it is moves the turn on.
- Empty inventory rows no longer add to carried weight.

### For developers

- Scene editing, playback and campaign storage are separate modules (#76).
- Compatible videos are remuxed instead of re-encoded (#75).

## 0.6.0 - 2026-12-10

### New

- Six small games for players between scenes: Noughts & Crosses, Connect Four, Reversi, Dots & Boxes, Pig and Minesweeper.
- A conversation for the whole table, and a mute for any conversation.
- Players land on a **Home** screen with what the GM is showing, their character, the map and the party.
- Continue a recent campaign and host its table in one click.

### Improved

- Changes made by another computer are noticed in campaign folders on network shares and USB drives.

### Fixed

- **Show to players** appears in the GM's player preview.

## 0.5.0 - 2026-12-03

### New

- Bubbles show who is at the table, and whether they are active, away or disconnected.
- Message people from their bubble. GMs can also show someone a page, make them a GM or remove them from the table.
- Tables on the network are listed on the welcome screen, and an open one can be joined without a code.
- **Recently deleted** keeps deleted pages for 30 days.
- Search finds words inside notes as well as names and tags.
- An icon rail switches between views, and a bar shows the state of the table.
- Unpair a single device from a player.

### Improved

- The table updates live instead of checking for changes.

### Fixed

- When two tables are hosted on one network, each entry in the list opens the right one.

### For developers

- Live updates use WebSockets, secure where the table has TLS. Long polling is gone.
- Work now lands on `development` and is promoted to `master` with a squash merge.

## 0.4.0 - 2026-11-19

### New

- 5e characters can have more than one class.

## 0.3.0 - 2026-11-19

### New

- An **Android app** for players, which joins a table on the same network.
- **Encounters** track turn order, hit points and conditions round by round.
- Change a page's kind from its header, without breaking links.
- Eight colour themes, five dark and three light.

### Improved

- Inventory on the character sheet is easier to manage.
- Players see each shared character's whole sheet.

### For developers

- Desktop-only plugins are gated with `cfg(desktop)`, and permissions are split into desktop and mobile files.

## 0.2.0 - 2026-11-17

### New

- **5e character sheets**, which players can edit, and creature stat blocks.
- Players see which dice to roll for checks, saves and attacks.
- Pair a device with a player, and share a page with chosen players only.
- Players without the app can join from a phone's browser.
- A **Players know** section shares part of a page and keeps the rest private.
- Add pictures and PDF documents to a campaign, and build pages from a PDF.
- Choose icons and colours for map pins.
- Conversations with the assistant are saved.
- A user guide and a new welcome screen.

### Fixed

- Updates install on macOS.

## 0.1.1 - 2026-11-03

### New

- The app updates itself from GitHub Releases. Copies of 0.1.0 need one last manual download.
- Show a page to every player at the table.
- Search for tables on the network when you want to join one.

### Improved

- Players are told when the GM ends the table.

### For developers

- macOS builds are for Apple Silicon only.

## 0.1.0 - 2026-11-03

The first release: a world bible of linked Markdown pages, maps with pins, routes and territories, arcs and sessions, a campaign calendar and timeline, dated journals, a connection graph, tables hosted over the local network, and an optional assistant that uses your own API key.
