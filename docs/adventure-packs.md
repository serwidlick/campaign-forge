# Adventure packs

Hand an adventure to another GM as one file, or add one that somebody else made. A pack holds the pages you tick with their GM notes, maps, pictures, PDFs, scenes and prepared recordings.

**A pack is for another GM and contains spoilers.** Do not give one to players. To give players a handout, [share the page at the table](playing-at-the-table.md#what-players-see). To move or keep your whole campaign, use a [backup](your-files.md#backups-and-cloud-drives).

Nothing is uploaded. Making and importing packs works offline, on the computer that holds the campaign.

## Make a pack

Open an arc and choose **Export**, or choose **Make an adventure pack** from the **Import** menu above the element list.

1. **Contents.** Tick what goes in. **Needed** starts ticked: the arc's sessions, their encounters, the maps and creatures those use, and pages linked from them. **Linked** is offered but not ticked. **Left out** never goes in. Each row says why it is there. Add any other page or scene by name.
2. **Clean up.** **Reset play progress** is on. Sessions become planned, beats undone and fights unstarted, and hit points go back to full.
3. **Details.** Give a title. The author stays empty unless you fill it in. Add content notes and what others may do with the pack.
4. **Review.** Read every page exactly as it will be written, look at the pictures and play the recordings. Notes in yellow say what was changed or removed. The app also points out pages that mention the name of somebody who plays in your campaign.
5. **Save.** Tick that you have the right to share everything in the pack, then save it. If the campaign changed after the review, review it again.

When a linked page stays behind, its link becomes plain words. Read them: the words themselves can give a secret away.

A [random table](world-bible.md#random-tables) keeps its dice, weights and rows. Rows are cleaned like any other text, so a link to a page you left out becomes words.

### What never goes in

- Notes, journal entries, conversations, playlists, import records, deleted pages and campaign settings
- Players, devices, messages, who a page is shared with, who wrote it and what fog of war has revealed
- Drawings hidden from players
- File paths, original file names, and hidden data in pictures and PDFs, such as where a photo was taken
- The original recording behind a film or sound
- Any setting the app does not recognise. The review names each one so you can put useful details in the page's text.

A scene's own GM notes do go in with the scene. A map picture goes in whole, including anything fog covered.

Player characters stay out unless you tick each one. Only share a character you wrote, or one its player agreed to share. The player's name is removed.

A PDF that is encrypted or cannot be cleaned is left out, and the review says so.

### Scenes and recordings

Scenes linked to a session in a playlist are offered under **Linked**. Ticking one brings its pages and pictures. Its recordings are offered one by one, never ticked for you.

A recording needs a ready playback copy that was converted. A copy made with **Use fast preparation** repackages the whole original, so it cannot go into a pack. In **Scenes → Media**, prepare another copy with that box unticked and use it in the scene. The app's built-in sounds need no file and always work.

### Publish a new release

Under **Contents**, choose the earlier pack under **This is**. Your choices and details come back. GMs who imported the earlier release can update.

## Import a pack

1. Open the **Import** menu and choose **Adventure pack**. The whole file is checked first. A pack with anything wrong is refused, and the message names the file.
2. Read the title, content notes, terms and warnings.
3. Choose **Review its pages**. Untick what you do not want. Links to those pages become plain words.
4. Press **Import**. Everything arrives or nothing does. If the app stops halfway, the import finishes the next time you open the campaign.

Every page arrives private. Nothing in an imported scene can appear on a screen until you allow each picture and recording in **Scenes → Media**. Pages get new IDs, so a pack can never replace a page you already have.

Check a page before you share it. Without a **Players know** heading, sharing sends its whole text.

PDFs arrive exactly as they are in the pack. The app cleans them when it makes a pack, but one put together another way can still hold a PDF with hidden details, such as its author's name.

Pictures on websites become ordinary links, because loading one would tell its owner that you opened the page. HTML in a page stays as text and never runs.

If a scene was made with a newer version of the app, it is skipped and the rest is imported.

### Import it again

Importing the same release again adds another copy. For a later release, choose between another copy and **Update the pages you imported**:

- Pages you have not touched are updated.
- Pages you changed or shared are kept. Tick one to replace it. Your version is discarded and the page becomes private.
- Pages you deleted stay deleted. Pages that are no longer in the pack stay in your campaign.

## The file

`<title>.adventure.zip` is an ordinary uncompressed ZIP that any ZIP tool can open.

```text
adventure.json                       title, terms, release and a checksum of every file
elements/<kind>/<name>.md            pages, as in a campaign
assets/maps, images, docs/<name>     map pictures, pictures and PDFs
scenes/<name>.md                     scene layouts with their GM notes
screen-media/<id>.md                 the name and length of a screen picture or recording
assets/screen/<id>.png, .jpg         a screen picture, or the first frame of a film
assets/screen/<id>.mp4               the converted picture of a film, without sound
assets/screen/<id>.m4a               converted sound
```

IDs in a pack are made up for it and lead nowhere in the campaign it came from. A checksum shows that a file arrived undamaged. It does not prove who made the pack.

A pack can hold up to 5,000 files and 2 GiB.

## How recordings travel

This section explains the design for people who work on the app.

A clip in a campaign is a private original and one or more playback copies. A copy normally counts as ready only while its original is present, and that original can hold material outside the cut. A pack therefore never holds an original. It holds a copy that works alone.

**What is allowed.** Only a converted copy. The converter decodes the chosen range and encodes it again, without titles, chapters or other tracks. A remuxed copy keeps the original's compressed data and embedded information, so it is refused.

**How it is checked.** The export verifies the copy's checksums. Then [`standalone.rs`](../src-tauri/src/storage/scenes/clips/standalone.rs) reads the file and accepts only the layout the converter writes: a fixed list of boxes, no text apart from the encoder's name, only picture slices in the video, and samples that account for every byte of media. The import repeats the check and builds its own seek index. Nothing in the pack is trusted for that.

**What the recipient gets.** An ordinary clip marked `standalone: true`, whose original is the prepared file itself. It starts at zero, ends with its media and has one playback copy that is not allowed on screens yet. The file is kept twice, as original and as copy, so the usual checks, backups and relinking apply unchanged. It cannot be cut again. To trim it differently, import the original recording.

An older version of the app shows imported films as usual but reports an imported sound as changed. Update every GM computer before using one.
