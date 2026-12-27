# Your files

A campaign is a folder. You can open it in any editor, put it in a cloud drive, copy it to another machine, or check it into git. The app never keeps campaign content anywhere else.

## Layout

```text
my-campaign/
  campaign.json              name, system, calendar, travel paces, plugins, clocks, dismissed loose ends
  elements/
    character/
      harbourmaster-ivel.md
    location/
      the-rusty-tankard.md
    map/
      sword-coast.md
    session/
      session-12.md
    ...one folder per kind
  assets/
    maps/sword-coast.png      map images
    images/ivel.png           element pictures
    docs/players-handbook.pdf documents
    screen/<id>.<ext>         private originals (PNG, JPEG, MP3, WAV or MP4)
    screen/prepared/<id>/
      <cut>.audio.mp4         selected audio, when included
      <cut>.video.mp4         silent video, for video cuts
      <cut>.poster.jpg        first frame of the video cut
  screen-media/
    <id>.md                   picture approval or private clip metadata
    cuts/<id>/
      <cut>.md                range, streams, file checks and approval
      <cut>.audio.json        audio segment index, when included
      <cut>.video.json        video segment index, for video cuts
  scenes/
    lantern-inn-<id>.md       private layout, tracks, mix defaults and GM notes
    templates/                reusable empty layouts
    collections/              favourites and scene groups
    playlists/                ordered cues and private notes
    bookmarks/                saved camera positions
    .trash/                   deleted scene files
  stash/
    party.md                  the party stash and who took what
  imports/
    b7f3…a20.json             what a vault or pack import made
  adventure-packs/
    0d5e…c17.json             the choices behind a pack you made
  conversations/
    3f2b…e91.json             saved assistant conversations
  captures/
    2026-12-24.md             lines you captured that day
  .trash/
    location/old-mill.md      recently deleted elements, kept 30 days
```

[Scenes](playing-at-the-table.md#prepare-and-switch-scenes) reference campaign pages, pictures and playback copies by ID. Several scenes can share the same recording. A scene with tracks uses version 3 frontmatter. It stores channel settings, timing, video placement and transition settings. Pairings, TV routing, device calibration, playback position and temporary mixer changes exist only while hosting. Use [Save mix as defaults](playing-at-the-table.md#control-live-sound-and-video) and save the scene to keep selected levels, pan or mute.

[Media](playing-at-the-table.md#import-and-preview-media) keeps a private copy of each original in the campaign. Its Markdown record contains the filename, format, duration, size and SHA-256 digest. [Prepare for scenes](playing-at-the-table.md#prepare-a-playback-copy) creates separate files for the chosen range and streams. Once the files pass their checks, the copy is available for scenes. Changing the original or the generated files invalidates that access. Keep `assets/screen/`, `screen-media/` and `scenes/` together when moving or syncing a campaign.

If a file changed or disappeared, check **Scenes → Media**. Restore missing files from a backup or use **Relink file** for an identical original. To use different material, import it separately, prepare a new copy, then replace the track in each affected scene. **Used in** helps you find them.

File names come from the element's name when it is created and do not change on rename; links use the id, not the name, so nothing breaks. The kind comes from the `type` line in the file, not from the folder it sits in: to turn a journal entry into an encounter, change its kind in the app (the kind label above the name), which rewrites `type` and moves the file, or edit the `type` line yourself.

## An element file

```markdown
---
id: 7f0c6a2e-1b1a-4f5c-9d2e-0e4f3a2b1c0d
type: location
name: The Rusty Tankard
tags: [inn, harbour]
createdAt: 2026-11-02T18:04:11Z
updatedAt: 2026-11-03T21:12:40Z
shared: true
portrait: assets/images/the-rusty-tankard.png
---

A low-beamed inn by the harbour, run by [Ivel](cf://element/9a1b...).

## Players know

Cheap ale, good gossip, never ask about the cellar.
```

The part between the `---` lines is YAML frontmatter. Keys the app knows:

| Key                                                                                                    | On        | Meaning                                                                                                          |
| ------------------------------------------------------------------------------------------------------ | --------- | ---------------------------------------------------------------------------------------------------------------- |
| `id`, `type`, `name`                                                                                   | all       | Identity. Never edit `id`.                                                                                       |
| `tags`                                                                                                 | all       | List of strings.                                                                                                 |
| `shared`                                                                                               | all       | `true` shares an ordinary element. Maps with fog keep this false and use `fog.published`.                        |
| `audience`                                                                                             | all       | Paired player IDs. An empty or missing list means everyone when shared. Invalid lists block sharing.             |
| `playerUpdatedAt`                                                                                      | all       | Kept by the app after a private edit. See below.                                                                 |
| `portrait`                                                                                             | all       | Path of the picture under `assets/images/`.                                                                      |
| `role`, `sheet`                                                                                        | character | PC or NPC role and the D&D 5e character sheet.                                                                   |
| `statblock`                                                                                            | creature  | [D&D 5e creature stats, traits and actions](world-bible.md#creature-stat-blocks).                                |
| `arc`, `number`, `date`, `status`, `beats`, `worldDate`                                                | session   | See [sessions](sessions-and-journals.md).                                                                        |
| `status`                                                                                               | arc       | `active` or `complete`.                                                                                          |
| `status`                                                                                               | quest     | `active`, `complete` or `dropped`. [For GMs only](sessions-and-journals.md#quest-status).                        |
| `status`, `round`, `turn`, `combatants`                                                                | encounter | See [encounters](encounters.md). Each combatant keeps its own hp, ac and conditions.                             |
| `when`, `until`                                                                                        | event     | In-world dates `{ year, month, day }`.                                                                           |
| `date`, `worldDate`, `scope`                                                                           | journal   | Real date, in-world date, and `{ type, id }` where type is campaign, arc or session.                             |
| `image`, `width`, `height`, `fit`, `scale`, `grid`, `pins`, `routes`, `territories`, `drawings`, `fog` | map       | See [maps](maps.md). Pins, routes and territories each carry `shared`.                                           |
| `file`, `fileName`, `fileBytes`                                                                        | document  | The PDF under `assets/docs/`.                                                                                    |
| `author`, `authorName`                                                                                 | note      | The player who wrote it: their player ID, or their table name before pairing, and the name to show.              |
| `secret`                                                                                               | secret    | Title for players, ways to find it and who learned it. Players never get the key itself. [See below](#a-secret). |
| `theory`                                                                                               | theory    | The players' board. See [the theory board](#the-theory-board). Players never get the key itself.                 |
| `relations`                                                                                            | all       | How this page relates to others. Players get only the relations you share. See [Relations](#relations).          |

Unknown keys are preserved, so other tools can add their own. They stay with you: when you share a page, players' devices receive only keys from this table, and only on the kinds listed. Players never receive a session's `beats`, an encounter's `battle`, a map's `fog`, a quest's `status`, or any page's `secret` or `theory`. They receive [`relations`](#relations) only as described below. In the turn order they get each combatant's name, initiative, conditions and place, and no other numbers or notes. App versions before 0.8.0 do send unknown keys on a shared page, and the oldest also send a quest's `status`, so update every computer that hosts the campaign. A page with a `secret` or `theory` key, or with either as its `type`, cannot be shared. The author of a note can still read it.

`playerUpdatedAt` appears when your latest edits changed nothing players can see. It holds two times separated by `/`: when players last saw the page change, and the `updatedAt` it was saved with. Players get the first as the page's date, so a private edit does not show. If the second no longer matches `updatedAt`, the app ignores the key. You never need to edit it, and it is safe to delete.

Links in bodies look like `[Name](cf://element/<id>)`. The id is the target's `id`. The text is just the label that was current when the link was made.

### Relations

Each row of `relations` is one relation, kept on the page it was written on. The other page's file is not changed.

```yaml
relations:
  - id: 5d0c...
    element: 7e2f...
    label: sister of
    inverse: brother of
    shared: true
```

| Key       | Meaning                                                                                                   |
| --------- | --------------------------------------------------------------------------------------------------------- |
| `id`      | Tells the row apart from others. The app adds one when you edit a row written by hand.                    |
| `element` | The `id` of the other page, never its name.                                                               |
| `label`   | How this page relates to the other. One line, up to 80 characters.                                        |
| `inverse` | Optional. How the other page relates to this one, with the same limits.                                   |
| `shared`  | Only `true` lets players see it, and only those who can open both pages. Leave it out to keep it private. |

Players receive `element`, `label` and `inverse` of the relations they may see. They are not told about any others, and extra keys you add to a row stay in your file. A row the app cannot read is kept as written and never sent. A row with an `audience` that is not an empty list is not sent either.

**Update every computer that hosts this campaign before you host again. Older versions can send private relations to players.** This also applies if you add rows by hand.

A [random table](world-bible.md#random-tables) has `type: random-table` and no keys of its own. The app rolls the first Markdown table in the body, and the heading of its first column says how: dice, `Weight` or equal chances. Rolling never writes to the file. Editing rows in the app rewrites only the lines of those rows.

### A secret

A [secret](world-bible.md#secrets) is `elements/secret/<name>.md`. Everything private about it is under one key:

```yaml
type: secret
name: Ivel forged the tide ledger
secret:
  version: 1
  title: The tide ledger is a forgery
  sources:
    - id: k3v9q2
      element: 0b9d3f52-6f0e-4b0f-8f39-6f8f4c0a7e21
      note: If pressed about the tide tables
    - id: m81xze
      element: 9a7e1c44-2c55-4f7c-b0cb-3a1b8f0f5d02
      closed: true
  learned:
    - id: r5t0ab
      by: [7d1c0a52-90a4-4c39-8a0e-5a4d6a1f3c77]
      session: c2f4e8aa-1f0b-4c43-a3b7-0f2f7f3b9e10
      via: k3v9q2
      at: 2027-01-09T21:14:00Z
      sent: true
```

- `title` is the only name players get. `name`, the tags and the file name stay with you.
- `sources` are the ways to find it, each pointing at a page by `id`.
- `learned` records who found it out. `by` is `party` for everyone at the table, or a list of player ids from `campaign.json`. Anything else, such as an empty list or a player's name, is nobody. `session` and `via` (one of the `sources`) are optional.
- `sent: true` puts the page on the devices of the players in `by`. Without it the entry is only your own record. The app writes it when you confirm the text players will get, so take care when adding it by hand.
- `shared: true` has no effect on a secret, and the app removes it at the next change.

Extra keys are kept. A secret with a different `version` stays private, and the app does not change its record.

**Update every computer that hosts this campaign. On an older version, sharing a secret page reveals everything in it**: the name, who learned it, the ways to find it and, without a **Players know** section, the whole body. An older version that only opens the campaign keeps the `secret` key when it saves the page.

## The theory board

When players start a [theory board](playing-at-the-table.md#theories), the app writes one page for the whole party:

```markdown
---
id: 51c0…
type: theory
name: What is going on?
createdAt: 2026-12-20T19:00:00Z
updatedAt: 2026-12-20T21:12:40Z
theory:
  version: 1
  for: party
  cards:
    - { id: 4be1…, element: 9a1b…, x: 5000, y: 5000, by: 2f6d… }
    - {
        id: 97aa…,
        text: The mayor never leaves the house by day.,
        x: 5260,
        y: 5000,
        by: Jules,
      }
  threads:
    - { id: c03e…, from: 4be1…, to: 97aa…, label: works for, by: Jules }
---
```

- A card has either `element`, the `id` of the pinned page, or `text` of up to 280 characters. The page's name and picture are not copied here.
- `x` and `y` are the middle of the card, in whole numbers from 0 to 10000.
- A thread joins two cards by their `id`. Its `label` has up to 80 characters and may be empty.
- `by` is the paired player's `id`, or the name a guest sat down with.

`for: party` is what lets players open the board. Never set `shared: true` on it: current versions ignore that, but a host that does not know the feature would show every pin to everyone.

The app skips a card or thread it cannot read and leaves it in the file, along with keys it does not know and any text below the frontmatter. If `version` is not 1, or a copy of the file shares its `id`, players can read the board but not change it. If there are several party boards, players get the one with the oldest `createdAt`.

## Campaign settings

`campaign.json` holds the campaign's name, system, creation dates and settings: `rules` (`dnd5e` or `generic`), the `calendar` (months, weekdays, eras, today), `travel` (hours per day and the list of paces), `improvise` (the ids of the random tables chosen for [improvised NPCs](world-bible.md#improvising-an-npc)), `solo`, `plugins` and `looseEnds`.

`solo` holds the [solo play](sessions-and-journals.md#playing-solo) choices: `enabled`, `oracles` (the ids of the tables for `unlikely`, `even` and `likely`) and `prompt` (the ids of the action and theme tables, in that order). A missing or `null` id means the built-in table. The app reads anything but `enabled: true` as off. Oracle answers you add to an entry are ordinary quotes in its text. The app never reads them back, and they have no frontmatter keys.

`plugins` holds who has each [plugin](playing-at-the-table.md#plugins), such as `{ "chat": "everyone", "party-stash": "gm" }`. The words are `off`, `everyone`, `gm` and `players`. The app reads a missing entry or any other word as off, and keeps entries for plugins it doesn't know.

`tableSafety` holds the [safety settings](playing-at-the-table.md#safety):

```json
"tableSafety": {
  "pause": true,
  "lines": [{ "id": "6d0f2c1e-8a44-4b0e-9a53-0b7f3f3a1c22", "text": "Harm to children" }],
  "veils": []
}
```

The pause button is on unless `pause` is `false`. Each entry needs an `id` of its own, a UUID like the one above, and a `text` of up to 200 characters on one line. Campaign Forge ignores an entry it can’t read, tells the GM how many there are and leaves them in the file. If `tableSafety` isn’t an object, fix it by hand before changing anything in the app. The list is readable by anyone who has the folder or a [backup](#backups-and-cloud-drives) of it. Pauses, and answers to **Ask the table** that the GM hasn’t added to the list, are never written to disk.

`looseEnds` holds what you chose on the [Loose ends](sessions-and-journals.md#loose-ends) page. The results themselves are worked out each time and never saved.

```json
"looseEnds": {
  "sessions": 3,
  "dismissed": {
    "seen-once": {
      "7f0c6a2e-1b1a-4f5c-9d2e-0e4f3a2b1c0d": {
        "name": "Sister Oda",
        "on": "2026-12-24",
        "lastSession": "2d7a4c1e-88b0-4f8e-9a55-6f0c1b7e3d20"
      }
    }
  }
}
```

- `sessions` is how many played sessions count as recent, from 1 to 10. Anything else means 3.
- `dismissed` has a group for each list: `quiet-quest`, `seen-once` and `unlinked`. Inside, the key is the page's `id`. `name` and `on` are there for you to read and are never matched.
- `lastSession` is the last session that mentioned the page, or `null` if none had. The dismissal ends when a different session becomes the last one. `unlinked` does not use it.

An entry the app cannot read is ignored, so the page is listed again. Delete `looseEnds` to start over. Players never receive any of it.

Two more settings appear once you use [faction clocks and Move date](timeline-and-calendar.md#moving-the-date). Players never receive them.

```json
"clocks": [
  {
    "id": "4c1f09ae-2d7b-4e60-9a35-1f8c6b7d2e10",
    "owner": { "type": "faction", "id": "7f0c6a2e-1b1a-4f5c-9d2e-0e4f3a2b1c0d" },
    "name": "Buy the harbour watch",
    "size": 6,
    "value": 4,
    "every": 7,
    "through": { "year": 1492, "month": 12, "day": 8 },
    "outcome": "The harbour watch answers to the Smugglers"
  }
],
"worldReview": {
  "through": { "year": 1492, "month": 12, "day": 1 },
  "seen": [{ "event": "9a1b0c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d" }]
}
```

- **`clocks`** lists every clock with the page it belongs to. `every` is the interval in days and `through` the date it has been counted through. Both are absent on a clock ticked by hand. A full clock can also have `completed`, the date it filled, and `event`, the event that recorded it. Entries the app cannot read, and clocks on other kinds of page, are kept.
- **`worldReview`** holds how far events have been reviewed. `seen` lists events already decided in an unfinished review, with `when` if you kept one on that date, and events a clock wrote. `recording` appears only while an approved event is being written. Leave it there: the app uses it to finish.

## The party stash

`stash/party.md` holds the [party stash](playing-at-the-table.md#party-stash). It is private: players only get a filtered view of the entries you offer, and only while the plugin is on for them. It appears once you first add something.

```markdown
---
id: 5b0c…
type: party-stash
version: 1
approval: false
units: [pp, gp, ep, sp, cp]
entries:
  - id: 1a2b3c4d
    state: offered
    item: 9f31…
    name: Tarnished ring
    qty: 1
    gmNotes: Attunes at the next full moon
  - id: 5e6f7a8b
    state: prepared
    coins: { gp: 120, sp: 35 }
claims:
  - id: 0d9e…
    entry: 1a2b3c4d
    character: 77ab…
    by: 3c5d…
    byName: Mira
    qty: 1
    row: c0ffee12
    state: done
    at: 2026-12-24T19:30:00Z
---

Your own notes about the stash.
```

- `entries` is what you put in. `state` is `prepared` or `offered`, `item` is the ID of an Item page, and an entry has either `qty` or `coins`. The amount is what you put in, not what is left: the app works that out from the claims.
- `claims` is who took what. `row` is the row it became on the character's sheet. `state` is `asked`, `done`, `returned` or `refused`. `writing` and `returning` mark a claim that was interrupted, with fingerprints of the sheet in `before` and `after`. Let the app finish those.
- `approval: true` is **Ask me first**, and `units` are the names of the coins.

You can edit the file by hand. Keep the IDs, and close the campaign first or wait until nobody is claiming anything. Players don't see entries the app can't read, and the editor says what is wrong with them. The app keeps keys it doesn't know.

The sheet doesn't record which page an item came from, since a page's ID would tell the player that it exists.

A sync program can leave a second file here, such as `party (conflicted copy).md`. The app only uses `party.md` and warns you about the other. Compare the two, move over what is missing, then delete the copy.

## Assistant conversations

`conversations/` holds one JSON file per [assistant](assistant.md) conversation: its title and dates, the chat as you saw it, and the exact transcript sent to Anthropic, which the app replays when you reopen it. They are GM-only and never shown to players. Deleting a file removes that conversation from the list; the rest of the campaign does not depend on them. If you keep the campaign in git and do not want them tracked, add `conversations/` to your `.gitignore`.

## Captures

`captures/` holds the lines you [capture during play](sessions-and-journals.md#capture-a-line-during-play), one file for each day, by the date on the device you typed on:

```markdown
---
id: 0d3c1f7a-52c5-4a43-9a55-6f0b0c1f2e77
type: captures
date: 2026-12-24
---

- [ ] 20:14:32+01:00 Ivel's sister is Maren, runs the ropewalk ^3f2a91bc
- [x] 20:31:05+01:00 The ledger is in the lighthouse ^a07c44de
  - Sorted to [The missing ledger](cf://element/5b1f...)
- [x] 20:40:18+01:00 Check grapple rules ^19be02f7
  - Discarded
```

`[ ]` is waiting and `[x]` is sorted. The time carries the device's offset from UTC, and the eight characters after `^` identify the line, so leave both in place if you edit the text. The app reads a line as a capture only when its box, time and identifier are all valid. It keeps everything else in the file exactly as it is, and **Captures** says how many such lines there are.

The app reads every `.md` file in the folder. If a sync client leaves a conflict copy, a line that is in both files appears once, with a warning, and sorting it marks every copy.

Captures are GM-only: they are never sent to players or paired screens, and search, the graph and the assistant do not read them. If you share the campaign folder with someone, leave `captures/` out.

## Import records

`imports/` holds one JSON file for each [imported vault](importing-a-vault.md): the path of every note within the vault, the page it made, its original properties, the links that were changed and what was left out. It never holds the vault's location on your computer. Players and GMs on other devices cannot read it.

An imported [adventure pack](adventure-packs.md) leaves a record too. It holds the pack's ID and release, and which page, picture or recording each part became.

Importing the vault again uses this file to recognise your pages. If you delete it, the pages keep working, but the imported properties are gone and the vault is treated as new. The same goes for a pack.

A folder called `imports/.staging-…` holds an import that is still being written. The app removes it when the import ends. If one remains, see [If something goes wrong](importing-a-vault.md#if-something-goes-wrong).

## Packs you made

`adventure-packs/` holds one JSON file for each [adventure pack](adventure-packs.md) you saved: its title, release and the pages you ticked. A later release starts from these choices. The file is private and never goes into a pack. If you delete it, your next export is a new pack that GMs cannot use as an update.

## Recently deleted

Deleting an element moves its Markdown file to `.trash/` without changing its contents. A sibling `.md.json` file records when it was deleted and where it came from. **Recently deleted** in the app lists these files and restores them with their ids, fields and notes intact. Anything deleted more than 30 days ago is removed when the campaign is opened. The folder is never searched or shown to players. If you keep the campaign in git, you may want `.trash/` in your `.gitignore`.

[Deleted scenes](playing-at-the-table.md#organise-and-recover-scenes) go into `scenes/.trash/` separately. Restore them from **Organise scenes**. This preserves the last saved layout and its IDs. Keep the source pages and original artwork with the campaign. The deleted layout stores references and needs those original files.

## Backups and cloud drives

On the desktop that holds your campaign, press **Back up now** at the foot of the sidebar. Choose a new `.zip` file outside the campaign folder. The app saves pending edits first. If a save fails, resolve it and try again. Pause external edits and syncing until the sidebar confirms where the ZIP was saved.

Keep this archive private. The ZIP is unencrypted and includes GM notes, maps, PDFs, captured lines, saved assistant conversations and recently deleted files. Git metadata (`.git`) is excluded. Symbolic links and junctions stop the backup so you can resolve them before trying again.

Backups include the full private recordings, completed playback copies, indexes and approvals. Someone with the archive can access the entire original, including material outside a shared cut. Import records are included. Temporary import files are skipped. Let imports and conversion finish before backing up. Check the total size in **Scenes → Media** when planning space for large videos and repeated backups.

To give players a handout today, [share the relevant page at the table](playing-at-the-table.md#what-players-see). The [export plan](plans/campaign-and-handout-exports.md) describes proposed print, PDF and offline HTML options for public material.

To restore, extract the ZIP to a **new, empty folder**. From the welcome screen, open the folder containing `campaign.json`. Check your notes and assets there before replacing any files in the original. To recover one overwritten note, you can copy its text from the extracted Markdown file.

For a reminder before each session, enable **Remind me to back up before hosting on this computer** in **Table**. This applies to all campaigns on that computer. **Continue & host** will pause at the Table panel. Choose **Back up and host** or **Host without backup**. If you cancel the save dialog or the backup fails, the table stays closed.

You can keep the campaign folder in Dropbox, OneDrive, iCloud Drive or Google Drive. Edit on one machine at a time and let it finish syncing before switching. If a sync client creates a [conflicted copy](troubleshooting.md#the-folder-is-in-a-cloud-drive-and-i-see-a-conflicted-copy-file), reconcile the files before deleting or restoring that page.

## Editing files by hand

The app watches the campaign folder for changes to Markdown files. Keep the frontmatter valid YAML and preserve each `id`. If an open page changes elsewhere while you are editing it, the app can pause saving and show a conflict.

Copy any text you need from both versions before choosing. **Load their version** takes the version on disk and discards your pending edits. **Keep mine** writes your edits over the other version. Neither choice merges the two.
