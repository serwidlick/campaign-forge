# Playing at the table

The GM hosts the campaign. Players on the same network can join from the app or a browser, read shared pages, write [notes](#notes), edit [assigned characters](#your-own-character) and use [table chat](#messages).

## What players see

Choose who can open a page on their own device before making it shared. The GM chooses what appears on [TVs and projectors](#controlling-tvs-and-projectors) separately.

- Every element header has a **Shared / Private** toggle next to the save status. Shared elements show a small eye in the list.
- Use **Share with** to choose paired players before sharing. An empty or missing `audience` list means everyone at the table. If a hand edit leaves an invalid list, sharing is blocked. Open **Invalid audience**, choose recipients, then share the page again.
- An unprotected [map](maps.md#sharing-a-map) shares its whole image. Set up **Fog of war** before sharing to keep undiscovered areas covered. Pins, routes and territories have their own **Shared** checkboxes.
- A Markdown mention of a private, restricted or missing page appears as **(hidden)** for anyone who cannot open it. Public links keep their labels. Check names you have typed as ordinary text separately.
- Session **beats** stay private even when the session is shared.
- A [secret](world-bible.md#secrets) is never shared. Players get a **Clue** with the title and text you wrote for them when you record that they learned it.
- A shared picture or PDF can expose the complete file. The body rules below do not hide content inside it.

### Secure table connections

For encrypted hosting, give the GM machine a stable DNS name that resolves to its LAN address. Use a certificate for that name that players' browsers and native devices already trust. Set these environment variables for the Campaign Forge process before launching the app.

| Variable                  | Value                                                                                                     |
| ------------------------- | --------------------------------------------------------------------------------------------------------- |
| `CAMPAIGN_FORGE_TLS_HOST` | The DNS name on the certificate, without a scheme, path or port                                           |
| `CAMPAIGN_FORGE_TLS_CERT` | Path to the PEM certificate chain, leaf first                                                             |
| `CAMPAIGN_FORGE_TLS_KEY`  | Path to the matching PEM private key, kept outside the campaign folder and readable only by the host user |

Start hosting and use the **HTTPS address in the Table panel** for manual joins and QR codes. Discovered tables connect directly to the private or link-local IPv4 endpoints announced on the LAN and use the HTTPS name for certificate verification. If that name is malformed, discovery offers the HTTPS IP address, which requires a certificate valid for that IP. For a certificate issued only to a hostname, enter the GM’s HTTPS address manually. Supply local DNS at the venue if the table needs to work offline. Restart hosting after renewing the certificate. If the GM machine changes address, the table keeps its HTTPS name and announces the new address, but you must update any DNS record you manage for that name. A change of browser origin can require pairing that browser again.

On a trusted LAN, start hosting with all three TLS settings unset. Current clients join over HTTP and receive updates over an authenticated WebSocket (`ws://`). This mode sends join codes, session credentials and campaign traffic without encryption. For encrypted connections configure TLS above. Clients then use HTTPS and `wss://` exclusively.

Both modes use WebSockets for live updates. Reconnecting replaces the client’s view with the current shared content. The host and native clients must support `table.ws.v1`. Update an older host or native client before joining. Browser players can reload the page served by the updated host. Partial TLS settings or unreadable credentials stop hosting.

### Players know

**Without a public heading the whole body can go to players.** Before sharing, choose **Add a Players know section** and replace the placeholder with what the party knows. The strip under the header checks your draft. Use [Preview](#preview-as-a-player) to check the saved page for a particular player.

Write `## Players know` on its own line. The section ends at the next heading of the same or a higher level, including a heading indented by up to three spaces. “What players know”, “What the players know” and “Player-facing” also work. Leave the section empty to share no body text. Players still see the title and any shared attachments.

The host ignores heading examples inside fenced code. If the only marker is inside a fence, if there are multiple public headings, or if the boundaries are ambiguous, the host withholds the body. Keep one clear heading outside lists, quotes and code. The author of a player note keeps the full text for editing.

Player backlinks come from the visible part of the body only.

### Shared relations

A [relation](world-bible.md#relations) reaches a player only when its **Players can see this** box is ticked and that player can open both pages. It then shows under **Relations** on both, above **Mentioned in**. Both wordings are sent, so check the two of them for spoilers.

- Sharing a relation does not share either page, and sharing a page does not share its relations. New relations are private.
- If one page is private, or its audience leaves a player out, that player is not told that a relation exists. The row tells you what is holding it back.
- Making a page or a relation private removes it from players' devices straight away.
- Maps with fog of war never send relations, from either end.
- Relations are not drawn on TVs, projectors or in exports.
- A player who writes a note cannot see relations you add to it unless you share them.

Update every computer that hosts this campaign before you host again. Older versions can send private relations to players.

### Preview as a player

The **Preview** tile (the eye) at the bottom of the sidebar switches the whole window to the player view, fed from your own files. Use it to check what a handout looks like before the session. Its search finds what that player's own would. **Back to GM view** returns.

## Hosting a table

1. Press the **Table** tile (the radio) in the sidebar and then **Start hosting**. Or press **Continue & host** on a recent campaign to open it and start hosting with network broadcast enabled. If you enable [backup reminders](your-files.md#backups-and-cloud-drives), both routes let you choose **Back up and host** or **Host without backup** before anyone can join.
2. Windows asks once whether to allow Campaign Forge on private networks. Say yes, or nobody can reach you.
3. The panel shows a six-digit **join code** and your machine's addresses. Read the code out.
4. **At the table** lists who has joined, with a green dot while they are connected.
5. Optionally fill in **Your name at the table**: it is what everyone sees for you in the roster. Left empty, you appear as "Game Master".

While you host, every edit or share change reaches players within about a second. **Stop hosting** ends the table; every player's app returns to its welcome screen with a note that the GM ended the table. Quitting the app while hosting does the same.

If the computer changes network while you host, the table stays open and the panel shows the new address and QR code within about ten seconds. See [what players need to do](troubleshooting.md#a-player-is-stuck-on-trying-to-reconnect).

The table is announced on the local network with mDNS, the same mechanism printers use, so players see it under **Rooms on this network** and can join it with one tap, no code. Untick **Broadcast this table on the network** (before **Start hosting**, or any time in the Table panel) to take it off those lists and require the code again: players then join by address and code, and anyone already seated (phones on `forge.local` included) stays. While you [connect a screen](#pair-each-screen), an unlisted table still announces its name so that TVs can find it. Players’ lists leave it out. A device you remove needs the code to come back either way; while the table is broadcast anyone else on the network can still join with one tap, so untick Broadcast to keep someone out. Nothing leaves the network. A device that gets the code wrong five times is turned away for a minute before it may try again, and the hosting machine logs it.

### After a crash

If the app or the computer goes down while you host, open the campaign again. It says **Your table closed unexpectedly** with the time. Hosting never starts by itself:

- **Resume table** brings the table back with the same join code, the same broadcast choice and, when it is free, the same port. Paired devices and the guests who were seated sit back down by themselves, usually within 20 seconds, on the page they had open and with their unsaved typing. If a note or sheet says it was not saved, press **Retry** there. If the port was taken, the panel says so, and anyone in a browser has to scan the new QR code.
- **Don't resume** drops the offer. If you host again, the table has a new code. Paired devices still come back by themselves, and guests join as usual.

Chat, minigames, roll requests and results you haven't used, unsent messages, what you were showing and an active pause do not come back. **If the game was paused, check with the table before going on.** TVs and projectors need pairing again.

Players' devices know the table by a key in your computer's credential store. If Campaign Forge can't use that store, as on a Linux desktop without a keyring, the offer says that players have to join again by hand. The join code stays the same.

A device you took off the table is not let back in by itself, not even when you host the same campaign again within 12 hours. It can still join by hand under the usual rules. The offer lasts 12 hours, and **Stop hosting** or quitting normally leaves nothing to resume.

### Keep the computer awake

If the hosting computer goes to sleep, every player loses the table until it wakes. **Keep this computer awake while hosting**, in the Table panel, stops it from sleeping by itself for as long as the table runs. It is on by default, and each computer remembers its own choice. The display may still turn off.

- **On a laptop, plug in.** Many Windows laptops ignore the request on battery and sleep a few minutes after their usual time. The panel says **Plug in to keep the table running** while you are on battery.
- **Closing the lid or choosing Sleep** still puts the computer to sleep. Once you wake it, it stays awake again for as long as you host.
- If the panel says the computer did not accept the request, turn off automatic sleep in the system's power settings before you play.

## Controlling TVs and projectors

Connect up to eight TVs or projectors on the same network. Use the installed app on a computer or compatible Android TV, or open a browser on the display. You can show different clues on different screens or send the same handout to everyone. Control them on the host or from an [authorised GM device](#running-the-table-from-a-second-machine). Opening a page in your editor or using **Show to players** leaves the screens alone.

**A private page can appear on a TV.** When you present a scene, everyone watching the screen can see the layers you chose, even if only one player can open the source page. Showing a portrait, handout, map, encounter or dated event leaves page access and downloads unchanged. [Maps with fog](maps.md#fog-of-war) still need a saved reveal shared with everyone. Imported media still need screen approval.

**Preview older scenes before using them**, including scenes in playlists. Check for portraits, names, tokens and other items that page sharing used to hide. To take something off a TV, use **Hide** in **Now playing → Scene controls**, or choose **Blank** to clear the whole screen. Making a character sheet private leaves its [token and turn name](encounters.md#turn-order-on-a-tv) on screen.

### Pair each screen

1. Open **Scenes** and choose **Connect a screen** below the canvas. If you haven’t started a table, confirm hosting here. The table starts unlisted unless you choose to broadcast it. Your scene stays private and your draft stays open. If you’re already hosting, you can also start pairing from **Manage screens** in the Table panel.
2. On the TV, open Campaign Forge and choose **Join as screen** on the welcome page. Android TV starts there. Your table appears in the list, marked **Ready to connect a screen**. Choose it to join. If it isn’t there, enter the address shown by the GM. In a browser, scan the QR code or open the full screen address, for example `http://forge.local/screen`. Keep the scheme and port shown by the GM. For [HTTPS](#secure-table-connections), the TV must trust the host certificate. Then press **Join this table**.
3. A phrase appears on the TV and on the GM’s screen. Check that the screen number and phrase match before pressing **Allow screen**. Nothing shows on the TV until then. If they don’t match, someone else asked: press **Deny** and connect again. You can always enter the six-digit room code on the TV instead of pressing Join, including leading zeroes. A device you denied needs the code. Pairing closes after two minutes. If you close the dialog early, choose **Finish pairing** or **Check phrase** below the canvas.
4. A small label such as **Screen 1 connected** identifies a blank display. On a computer or supported browser, choose **Full screen**. On Android TV, the app hides the system bars automatically.
5. To connect another TV, choose **Add screen** and repeat the process. Pair one screen at a time and approve each phrase separately. The other screens keep showing their current content.

### Test screen sound

In **Manage screens**, select a blank TV or **All screens** and choose **Test sound**. Every selected TV must be connected, blank and able to play the test. You should hear eight gentle pulses over about eight seconds. No scene or campaign file is needed.

If a screen reports **Sound blocked**, choose **Enable sound** on that TV while the test is running. It joins at the current pulse. If there is no full pulse left, the GM sees **Test timed out** and can run the test again. **Playing test** confirms the display started playback. Check the TV volume and speaker output if you hear nothing.

Use **Blank** to stop one test or **Blank all** to stop every display. Showing a scene also ends the test on the selected screens. If a TV loses contact, it stays silent after reconnecting until you start another test.

Before the session, open **Now playing**. Each TV under **Screens** has a mute and speaker level; choose **⋯** for its delay. You can adjust them as soon as an audio-capable screen connects, even with nothing playing. These settings apply across scenes for that pairing. If you hear an echo, add a little delay to the **earlier** speaker, up to 2,000 ms. Speaker delay leaves the picture on the shared timeline. For speakers in the same room, [sound on one screen](#choose-where-a-scene-plays) is often simpler.

### Show a clue or handout

1. Open **Scenes** to prepare content. If you just paired a TV in **Manage screens**, choose **Go to scene editor** to keep that TV selected. The TV stays blank until you choose **Show**.
2. Add a **Text** item for a clue, or add a **Handout** and choose a campaign page. Select the destination below the canvas. For example, send a riddle to **Screen 1** while a letter stays on **Screen 2**.
3. Choose **Preview** to see the scene as a picture. For a **Text only** TV or a long handout, make the clue or handout the only visible item, open the arrow beside **Preview** and choose **Preview as pages**. A text clue can have up to 2,000 characters. Use plain text without links or file paths.
4. Check the public content and destination, then choose **Show**. A newly paired TV starts blank. Preview and show the item again to include it.
5. To turn pages, open **Manage screens**, select an individual screen and use **Previous** and **Next**. Each browser fits the text to its own display, so page counts can differ.

Both picture and paged handouts show the page title and plain text from the [Players know](#players-know) section. Links to private, restricted or missing pages appear as **(hidden)**. **Without a recognised heading, the whole body can appear on the TV**, even for a private page. Check the warning and review the text in **Preview** before choosing **Show**. If a page has ambiguous headings, conflicting copies or unsupported markup, prepare a separate plain text handout.

### Show a map or picture

1. Open a map or a page with a portrait and choose **Show on screen…**. You can also add a **Map**, **Portrait** or **Image** in **Scenes**. A single item fills the canvas. Use **Relink** to choose a source if needed. You can present without saving a scene.
2. Use **Arrange** to move and resize layers. In the Inspector, expand **Image fit** and choose **Fit** to see the whole image or **Fill · crop** to fill the frame. Switch to **Interact** above the canvas to explore a map without moving its frame.
3. Select a numbered screen or **All screens** below the canvas, then choose **Preview**. The private preview shows the public picture and what it will replace on each TV. Choose **Show** to send it or **Back to scene** to keep editing. Displays with different proportions keep the same picture with space around it. A browser marked **Text only** needs updating or reconnecting before it can receive pictures.

The Inspector puts the selected layer's main choice first: for a map, **Choose map** and then a layout. The other sections start folded and show their current value beside the heading, such as **Background · Solid** or **Position and size · 100 × 100%**. Select a heading to open or fold it. Folding sections keeps your edits and leaves live screens alone.

For loose artwork, choose **Scenes → Media → Import files**. A remote GM can use **Pictures → Import picture**. Use a static PNG or JPEG up to 16 MiB, 8,192 pixels per side and 16,777,216 pixels in total. Review it privately and tick **Available for screens**. Replacing the file requires a fresh review. A copy of a protected campaign asset stays blocked. Turning off permission clears affected screens.

### Show part of a PDF page

1. On the computer holding the campaign, open **Scenes → Add item → PDF page** and choose an unlocked local PDF up to 32 MiB and 5,000 pages. Use the arrows or enter a page number and choose **Go**.
2. Drag a box around the part to share, or adjust the four edge sliders. Choose **Review crop** and check **Actual size**. PDF annotations and form entries are omitted, so check for private details that markup covered. Use **Back to crop** to make changes.
3. Name the picture, choose **Approve and add**, then preview the scene before showing it. The campaign stores the approved crop as a PNG. The PDF, neighbouring pages and areas outside the crop stay on the device where you selected the file.

If approval fails after import, retry in the same window to reuse the saved picture. If the file changed, review the new version in **Media** before approving it.

This creates a fixed **Image** layer. You can move and reframe it like any other picture. To share a revised page, repeat the import and approve the new picture. To withdraw the old one, clear **Available for screens** in **Media**.

### Import and preview media

On the computer holding the campaign, open **Scenes → Media**. Choose **Import files** or drop files anywhere on Media. You can mix pictures, MP3 audio, uncompressed integer PCM WAV audio and H.264 MP4 video with optional AAC sound. The library checks each file and explains any unsupported formats. **Cancel import** stops the current copy and the remaining queue. Completed imports stay in the library.

Audio and video have no fixed file size limit. If the selection totals **2 GiB or more**, Media shows the size and asks before copying any files. Check that the campaign drive has enough space. Pictures still have a 16 MiB limit per file.

While a file imports or a copy is prepared, a strip across the top of Media shows the step, progress and elapsed time. You can keep browsing the list; actions on files wait until the job ends. For a long import or playback copy, choose **Run in background**, close Media or press Escape. Keep the campaign open and continue editing. Select the progress button in the scene library or the campaign sidebar to check progress, cancel or review the result. Media processes one job at a time. Closing the campaign or quitting the app asks you to confirm cancellation. Unfinished work cannot resume after quitting.

Select a clip and press **Play** to listen or watch privately on this computer. Close the dialog or select another file to stop it. **Test sound** uses its own built-in pulses.

Media lists every file on the left, in alphabetical order, with its kind, length, size and state: **Ready** or **Available** for screens, **Private**, **Needs preparing** or **Missing**. Select a file to see it on the right with its source, the scenes that use it and its playback copies. On a narrow window the file opens on its own; choose **All files** to return to the list.

Type in **Search by filename**, choose **All**, **Pictures**, **Audio** or **Video**, or pick a state such as **Needs preparing** to narrow the list. Each tab counts what the search and state leave. Press Enter in the search to open a single match, or the down arrow to move into the list. In the list, the arrow keys, Home and End move between files, Enter selects one and typing starts a search. You can also search in **Add tracks** or the video picker. If the original still needs preparation, choose **Open in Media** beside it. Your search stays in place when you return.

Imports copy files into the campaign and reuse matching originals. **Source** shows a clip's campaign copy. If it goes missing, choose **Relink file** and select an identical copy. If it changed, move the changed copy aside first. Import a different recording as a new file. **Delete original** at the foot of a file stays unavailable while it has playback copies or a scene uses it, and says what to remove first.

### Import from YouTube

On the desktop campaign computer, open **Scenes → Media → Import from YouTube**. Paste a single HTTPS video link, choose **Video with audio**, **Silent video** or **Audio only**, then choose a maximum picture quality. Confirm that you have permission for automated access, download and use. Choose **Import** to connect. You can cancel while downloading or converting.

The percentage starts over for each step. **Downloading** shows bytes received, **Converting** shows how much of the recording FFmpeg has processed and **Saving to Media** checks and stores the result. If the total is unknown, you still see bytes or recording time. The elapsed clock measures time since you started the import. Choose **Run in background** to keep working and reopen **Media** to check progress. A download that stops transferring for two minutes or a conversion that stops advancing for five minutes reports an error so you can retry.

This optional importer needs [Node.js](https://nodejs.org/) 22.22.2 or later on 22.x, 24.15 or later on 24.x, or 26+, and FFmpeg with libx264, AAC and libmp3lame. Put both programs on `PATH` or set `CAMPAIGN_FORGE_NODE` and `CAMPAIGN_FORGE_FFMPEG` to the executable paths. Restart Campaign Forge after changing them.

Use a recorded video with compatible MP4 streams, up to four hours long. If the selected streams total **2 GiB or more** or YouTube doesn’t report the size, Media asks before downloading. Allow space for the temporary download and the private MP4 or MP3. You can disconnect the internet after import. [Prepare a playback copy](#prepare-a-playback-copy) to use it in a scene. If online import is unavailable, use **Import files** with a creator-provided file or [your own export](https://support.google.com/youtube/answer/56100?hl=en-GB).

### Prepare a playback copy

You can play an original privately as soon as you import it. For screens, Campaign Forge makes a seekable copy, removes ordinary file tags and chapters, and keeps picture and sound separate. Only your chosen soundtrack goes into the copy.

**Use fast preparation** is on by default for whole MP4 videos. Campaign Forge can repackage compatible H.264 video and stereo AAC sound without encoding them again. If only the picture is compatible, the app converts the sound. It converts trimmed selections and incompatible videos automatically. The copy label shows which tracks were copied or converted.

**For sensitive recordings or older screens**, untick **Use fast preparation**. Compressed picture and sound can contain embedded information even after file tags are removed. Converting the recording rebuilds both tracks and uses H.264 Baseline video. To switch an existing scene to a converted copy, choose **Prepare another copy**, untick the option, then use **Replace** in the scene.

Install a current FFmpeg build with libx264, AAC and microsecond progress reporting (`out_time_us`) on the campaign computer. Put the folder containing the executable on `PATH`, or set `CAMPAIGN_FORGE_FFMPEG` to its full path, such as `C:\Tools\ffmpeg\bin\ffmpeg.exe`. Restart Campaign Forge after changing the environment. The app runs FFmpeg locally when preparing a copy. TVs don’t need it.

In **Media**, select a recording and choose **Prepare for scenes**. Media asks before starting if the original or the estimated converted copy is **2 GiB or more**. Actual sizes vary. Even a short trim needs room for a temporary copy of the entire original plus the [generated files](your-files.md#layout).

Media shows the current step and elapsed time. Once preparation and file checks finish, you can use the copy immediately. The original file stays private and nothing plays on a TV until you choose **Show**.

- Under **Prepare another copy**, choose **Preview existing copy** if the trim and soundtrack match. This opens the saved copy immediately and leaves its screen access unchanged.
- To use part of a recording, open **Trim audio** or **Trim & soundtrack**. Enter the start and end in seconds or pause the original and choose **Use playhead** for each point. A cut can run for up to four hours. For MP4, choose **Silent video** or one soundtrack.
- **Preview copy** is optional. A TV can receive the background video on its own, so keep anything private out of the cut even if a map or caption covers it.
- Each playback copy is a card with its trim, soundtrack, size, the scenes using it and its state. Choose the **…** button (**Manage copy**) for less common actions. There, **Revoke screen access** interrupts affected presentations. Use **Enable for scenes** to restore access to an unchanged copy or make an older private copy available.
- **Settings changed** means the saved trim or soundtrack no longer matches the prepared files. Choose **Prepare another copy** and set the range and soundtrack you want.

Several scenes can reuse one copy. To change the trim or soundtrack, prepare another copy and use **Replace** in the scene. **Used in** lists the saved scenes that reference a copy. Remove references before deleting a copy, then delete any remaining playback copies before deleting the original. Check **Recently deleted** if a recoverable scene still uses it.

### Build a soundtrack

On the campaign computer, open **Scenes → Audio**. In **Add tracks** on the right, click a recording to add it directly to the mix, or drag it to where it should go. The list stays open so you can add more recordings. Click a track in the mix to see its **Track settings** in the same panel, then choose **Add tracks** to return to the list. Everything a track can do is set there. To remove a track, choose the bin at the end of its row; **Undo** brings it back. On narrow screens, the panel sits below the mix. Use **Tracks** to jump to it from a populated mix.

Under **Built-in sounds**, click **Rain**, **Waves** or **Thunder** to add it to the group named above the list. A new mix puts it in **Cues** for one play on demand. Drag a sound to **Music** to include it in the playlist or to **Ambience** to start it with the scene. For a **Together** group, choose **Loop** in the track settings to control repetition.

These sounds ship with the app and work offline in new and existing campaigns. Scenes save a reference to each sound. Opening a campaign or backing it up doesn't make extra copies of the recordings.

Choose **Open Media** to import or prepare your own recording, then **Add track** to add it the same way as a click. A video with sound can also supply an audio track. Audio and video share a limit of 16 tracks, separate from the 16 foreground layers.

#### Independent audio groups

Every mix is made of groups, so one scene can run a playlist, ambient sounds and dialogue at once. An empty mix starts with **Music**, **Ambience** and **Cues**. Drag a recording from the list onto a group, or onto a track to place it before or after that track. Clicking any recording adds it to the bottom group. A new group appears at the bottom, so choose **New group** and then click recordings to fill it. The group's playback mode determines when a track plays. Choose **⋯** on a group to change its playback mode and options, type an exact level or delete the group once it is empty. Each group's header shows its mode.

For a tavern scene, try the following setup.

1. Put three songs in **Music**. In the group's settings, choose **Playlist** and tick **Repeat playlist**. Drag the songs into order. **Shuffle** chooses a fresh order each time you audition or show the scene. The same order repeats for that performance across all screens.
2. Put rain and a fire in **Ambience**. Choose **Together** and turn on **Loop** for each sound. For occasional thunder, add the recording and enable **Pause between loops** in its **Track settings**. Set a minimum and maximum pause after each full clip. Use equal values for regular intervals.
3. Put the innkeeper's lines in **Cues**. Leave each line on **Manual only** to play it once from **Now playing**. Choose **Restart** or **Overlap** for repeated button presses. Enable **Lower tracks during cues** to make speech easier to hear. It turns down every track with **Lower during cues** ticked in **Track settings**, which is on for the songs and off for the rain and fire. Those tracks return to their previous level after the last audible cue ends.

For automatic cues, choose **On Show** to play once when the scene goes live. Choose **Public turn change** for a scene with one visible turn order layer. The cue plays when a saved encounter advances to a different visible turn. Hidden turns, label edits and paused playback stay silent. The button remains available for manual triggers.

Drag a track by its grip to reorder it or move it to another group. The orange line shows where it will land. Drop on a group header to add it at the end, even if the group is collapsed. Press **Escape** to cancel a drag or **Undo** to reverse a move.

With the grip focused, use **↑** and **↓** to reorder or **←** and **→** to move to the previous or next group. You can also select a track and choose **Move to group**. Video soundtracks stay with their video layers.

Click a group name to rename it. Use **New group** for another independent playlist, set of loops or soundboard. Empty a group before deleting it. **Copy group** copies settings and track references from another saved scene. Editing the copy leaves the source scene unchanged.

For music that spans scenes, copy the playlist into the next scene and enable **Continue on Show** there. Keep the same recordings, order, delays and repeat setting. Shuffle must be off. If the previous playlist ended, more than one playlist matches, or the selected speakers disagree about the playhead, the new playlist starts at the beginning.

**Audition mix · this device** plays the automatic parts privately. Use a track's headphones to check a manual cue. Save your scene and use **Preview → Show** to send the new mix to your screens. Update the host, other GMs and installed displays together. Reload browser displays after updating.

In a **Playlist** group, each track plays once per pass. A track’s delay comes before its turn. Muting keeps its time slot so screens stay in sync, even when they receive different tracks. Video soundtracks remain independent. Switching the group back to **Together** restores each track's loop and continuation settings.

#### Repeating manual sounds

In a **Cues** group, choose **Manual only** and tick **Repeat until stopped** for a sound that should wait for your signal, such as an alarm. Expand **Loop range** to set the start and end in seconds. Changing the range clears any saved Together pause. Undo restores both settings. Start the cue in **Now playing**. Press **Stop** to end it, including during a delay or pause. Repeating cues restart on another trigger. Turn repeat off to use **Overlap**, automatic triggers or a visual cue's linked sound.

#### Opening a campaign from an earlier version

1. Stop hosting, close other copies and pause folder sync. Open the original folder on the desktop. If scenes, templates, encounters or prepared media need upgrading, review the file counts and space estimate. A campaign can need an upgrade just for its media or turn order. Cancelling here leaves everything as it was.
2. Choose a **private folder outside the campaign** with room for two copies plus overhead. Use a drive that preserves precise file timestamps, such as NTFS on Windows. The app checks the files, makes a verified recovery archive and upgrades a separate copy, including deleted scenes and templates. Git history stays in the original folder. If interrupted, reopen the original and try again.
3. Choose **Open copy**. The folder ending in **(upgraded)** replaces the original in Recent campaigns even if you choose **Close**. Opening the original again offers the existing copy. If you moved it, cancel and locate the latest folder to avoid starting again without your edits. Keep `original.zip` and `inventory.json` private. Both campaigns have the same identity. Never host both.
4. Check the mix and turn order before the session. Existing playlists and manual loops are converted when the copy is created. Renaming a scene or saving the first edit leaves its playback rules intact. The upgrade gives combatants stable IDs where missing. When an older encounter used a display name to opt a combatant in, the copy keeps that name and ticks **Show on screen**. Explicitly hidden rows stay hidden.

The app lists damaged documents and unsupported versions before offering an upgrade. Resolve the listed problems and try again. An interrupted import stays in the backup. The app completes verified effect packs in the new copy and puts partial or conflicting files in `interrupted-imports` beside it. Review the notes in `inventory.json` before showing a scene.

The media upgrade keeps the recordings and approvals intact. It checks the original files, rebuilds missing playback timing and verifies approved playback on a fresh host. Previously private or revoked copies stay private. If a required file is missing or has changed, restore the exact file from a trusted backup before trying again.

If an older file arrives later through sync, pause sync, close the campaign and repeat the upgrade on a new copy.

#### Going back after editing an upgraded campaign

1. Stop hosting, pause sync and close other copies. Preserve the whole private recovery folder, including the upgraded campaign, `inventory.json` and `original.zip`. Keep the upgraded folder in its original location inside that folder for the comparison.
2. In the current desktop app, use **Open campaign folder** to choose the **Campaign Forge recovery-…** folder itself. Choose **Prepare review**. Allow room for another copy. The app checks the archive and creates a separate **Rollback review-…** folder. Nothing is opened or hosted.
3. Read `changes.json`. The **files** folder includes the latest session notes, captured lines, party stash and elements, including map visibility. Deleted files stay deleted. Check **withheld** against your upgraded copy. Reconcile changed scenes, templates, media records, playback indexes and other withheld files manually in the earlier format. Keep the upgraded versions for reference.
4. The app clears paired devices and GM grants from `campaign.review.json`. Check current audiences, map visibility and media approvals. Leave anything uncertain private. When ready, copy that file into **files** as `campaign.json`. Open **files** with the earlier app, inspect Media and rehearse privately before hosting. Pair trusted devices again and grant GM access individually. Keep sync off until you have decided which single copy to keep using.

#### Track settings

- Adjust each track's level or mute it in the track list. Select a track to rename it or adjust pan. A new music or ambience track starts with **Loop** on. Enter loop points in seconds within the prepared copy. **Continue into the next scene** keeps the position when all selected speakers are playing the same recording in sync. If their positions differ, the recording restarts together. **Lower during cues** decides whether **Lower music** in **Now playing** turns the track down.
- The group decides when a track starts. A track in **Cues** waits on the soundboard in **Now playing** unless you choose another **Cue trigger**: choose whether another trigger restarts it or overlaps the previous play. **Timing** sets delay and fades.
- Set **Scene volume** for the whole scene and **Crossfade** beside it to choose how long sound fades in when you switch to it. **Save scene** keeps these defaults. Use **Now playing** to adjust a scene already playing on a screen.
- **Audition mix · this device** plays the automatic tracks privately on the campaign computer. Choose the headphones beside any unmuted track to hear it alone, including manual cues. Stop from that row or the toolbar. You can drag a level while listening. To type an exact percentage, select the track and use **Level** in **Track settings**. Pan, fades and delay are under **Advanced**. Opening a dialog or leaving the scene stops the audition. **Save scene** keeps your settings. Editing the saved mix leaves the live sound alone.

### Prepare a video

Use **New scene → Video** for a full-screen clip. Select a copy under **Scene video** and choose **Prepare scene**. If you need a new clip, choose **Open Media**, prepare the copy and select **Use video**. Your scene name and orientation stay in place.

Choose **Scene → Add item → Video** for each looping video you want to add. The first fills the canvas. Additional videos start as smaller insets with sound off. Drag or resize them independently, even when you use the same clip twice. Select **Full**, **Left**, **Right** or **Inset** in **Video layout** for a starting position. Adding Text above a visible video creates a transparent bottom strip. Other foreground pictures start in a smaller frame.

Open **Video crop** to zoom up to 8× and adjust the horizontal and vertical focus. Moving a slider switches to Fill. **Reset crop** centres the picture at 1×. Choose Fit to show the whole picture. Use **Frame style** to add a white or gold border. **Lock frame · keep video controls** freezes the position and size while you adjust the crop, border or playback. The crop only changes framing. Approve a clip only if you can share the whole recording.

To reuse a layout, choose **Collections, media and more → Organise scenes → Save template**. Each video contributes an empty frame with its position, size, fit and border. The template leaves out clips, sound, crop and playback settings. In **New scene**, select your saved template, then choose a prepared copy for each frame on the campaign computer or select **Skip this frame**. New copies loop with sound off.

If a display starts dropping video frames during visual effects, it can temporarily draw weather and atmosphere at lower resolution and a slower frame rate. The cues keep their timing and sound.

Videos play together behind the maps, pictures and text. In **Layers**, select a video and use **Bring video forward** or **Send video backward** to change which video appears on top. Give each a distinct **Track name** to help you find its channel in **Audio**. Each screen receives the full visible clips, so keep private details out of the recordings even where another layer covers them.

Select the video in **Scene**. Use the silent timeline to play, pause, seek, restart and choose **Use as poster**. In **Playback**, choose **Start on Show** or **Manual** and set the speed. Choose **Loop**, **Hold**, **Poster** or **Blank** under **At end**. Expand **Loop range** to repeat only part of a clip. **Image fit** and **Position and size** control framing.

In **Preview**, choose **Play on-show videos** to rehearse automatic starts. Use **Play**, **Restart** and **Stop** beside an individual manual clip to try it independently, even before the automatic clips start. Video rehearsal is private and muted. Stopping a clip restores its poster. On a second GM device, use **First frame only** or review playback on the campaign computer.

If a clip loses approval, reopen the preview to check which copies need attention. With a screen selected, choose **Rehearse available videos privately** in **Playback destinations** to play the approved clips on the campaign computer. The TVs keep their current picture. Relink or approve missing copies before presenting the full video scene.

If the copy has sound, turn on **Include soundtrack**. Choose the audio icon beside it to adjust its mix in **Audio**. The video and its soundtrack share one track. The eye in **Layers** hides both from the next presentation. Independent tracks keep their settings.

### Choose where a scene plays

1. Select a numbered TV or **All screens** and choose **Preview**. One compatible TV with default settings goes straight to the private preview. Choose **Playback settings** there to change the sound or video.
2. For multiple TVs or incompatible settings, **Playback destinations** opens first. Adjust the settings and choose **Review preview**.
   - **Follow scene** sends sound to every selected TV. Untick destinations per track or choose **Sound on one screen**. Muting a TV still lets it receive the sound stream.
   - If a TV requests reduced motion or cannot play the videos together, choose **First frame only · video sound off** or change displays. This uses the first frame of every visible video in layer order and silences their soundtracks. Other audio tracks keep their destinations. The next preview on those screens keeps this choice while a previously shown video layer remains visible. Use **Playback settings** to switch back to motion.
   - Reload older screen pages before showing multiple videos. If a TV struggles to play them together, hide a video or use still frames. The number of streams a TV can decode depends on its hardware and the recordings.
3. In the private preview, check each screen’s content, sound and replacement before choosing **Show**. You can audition the mix privately here. A single Show coordinates the selected screens. Separate Shows can play independently, even with the same scene.
4. Check the playback status for each TV as well as picture confirmation. Wait for the private preview at every screen shape before choosing **Show**. While the next scene buffers, playback controls for the outgoing scene are locked. You can still choose **Cancel switch**, calibrate speakers, stop audio or blank the screens. If sound is blocked, choose **Enable sound** on the TV. If a switch fails or times out, check the affected screen, then preview and show again. After an interruption, check the connection and use **Retry playback** when offered.

### Prepare and use visual cues

Open **Cues** next to **Scene** and **Audio**. Drag an effect from **Add effects** onto a row to put it above or below that cue. Drop onto a group heading to add it at the end, even when the group is folded. On touch, choose **Add to** and tap the effect. Click a cue to change its settings. In **Cues** and **Preview**, **Try all** plays a group privately and silently. Stop a row to leave the others playing. Try that row on its own and it will keep playing when you stop the group. Adjust **Strength** during a trial without restarting it. If a picture fails to load, check the message beside its cue, correct the source and try it again.

Choose **New group**, type a name and choose how to play the group. If you already have ungrouped cues, your first group puts them in **Single cues**. To copy a group from a saved scene, choose **Reuse group**. Pick a group that fits the space left in your scene. Check any reminders to set up sound links, map details or automatic triggers again. Changes to the copy leave the original alone. **Undo** removes the whole copy in one step.

- **Individual** keeps the group organised for separate triggers.
- **Together** gives you **Try all** here and **Play all** in **Now playing**. For a storm, add Rain, Mist / fog and Thunder. Set a short duration for Thunder and a longer one for Rain. The three start together and finish on their own timers. Individual buttons and automatic triggers still play just their own cue.
- Drag the grip to reorder a group or move a cue. With the grip focused, use ↑ and ↓ to reorder or ← and → to move a cue between groups. You can also choose **Move to group** in **Cue settings**. Each cue has one home. **Duplicate cue** makes an independent copy you can move elsewhere. Move the last cue out before deleting a group.
- To play Snowfall, Embers and Waves together, add them to the same **Together** group. Each cue keeps its own strength, duration and sound. You can add a second Waves cue with different settings, or include a title and a card. Cues that share the same position can cover one another. Use **Try all** to check the result.

Choose **Browse effects** for the full library. Search by name, scene, tag or visible detail such as `glow`, `leaf` or `mist`. Combine terms to narrow the results. For example, `forest glow` finds a forest effect with glowing particles. The star adds a favourite for the campaign's GMs. **From scenes** copies a prepared visual with a fresh cue ID. You can keep its player text. Choose the map detail again if the destination has two copies of that map. Sound and automatic triggers stay in the original scene.

Choose a tile to see its controls. The sample artwork helps you compare styles. **Try here** in the gallery is private and silent. **Add to scene** makes one edit in your draft. Open an existing cue and use **Change effect → Apply** to replace its appearance while keeping its button name, timing and compatible links. **Cancel** discards the working copy. Anything already saved to **My effects** stays in the campaign. At the 12-cue limit use **Browse effects** to try or save more styles.

Choose **Title** for one or two lines of player text, **Focus** to ring a spot on the canvas, or **Edge** to show a coloured border with a symbol. Give the button a GM name. Only **Player text** appears in a title. Use **Place on canvas** or the position sliders to set a focus ring. The ring stays at the same spot on screen as you pan or zoom.

- **Map highlight** links a ring to a shared pin, route or territory. Choose the map layer and detail, then adjust the radius. The ring follows the detail as you move the map. If it leaves the view, the ring disappears and can return before the cue ends. A hidden, fogged, covered, off-screen or ambiguous detail cannot be highlighted.
- **Image card** uses a picture approved for screens. **Portrait card** uses the portrait you select, even from a private page. Choose left, centre or right. Check the card with **Try here**. If you change the artwork, preview and show the scene again before using that card. Revoking an imported picture’s screen approval removes the card without interrupting the underlying scene.
- **Rain**, **Mist / fog**, **Thunder** and **Waves** each have a **Strength** slider from 1% to 100%. Choose **Light** (25%), **Normal** (50%) or **Heavy** (100%) for a starting point. Adjust the slider during **Try here** to see the change. Rain gets denser, fog rolls across the scene in overlapping wisps, thunder brings darker cloud and a brighter lightning strike, and waves reach further in with more spray. Water sloshes in from alternate sides, flings drops at the players and leaves some on the glass. Pick a colour to tint the weather. Displays with reduced motion show static effects.

Choose a colour and a duration of 1–30 seconds. After adding the cue, **Try here** in **Cue settings** or **Preview** plays the cue with any linked sound privately. Stop the trial or let its timer finish to end both. Save to keep them, then use **Preview** and **Show** to update a presentation. Saving a draft alone leaves the current buttons unchanged.

#### Make and reuse an effect

Use **Snowfall** for gusts of fine powder and soft flakes close to the viewer. **Embers** mixes drifting ash with flickering sparks that leave glowing trails. **Autumn leaves** tumbles three leaf shapes through gusts of wind. Pick a colour to change the whole leaf palette. For all three, lower **Strength** for a sparser, more transparent effect. You can adjust it during **Try here** without restarting the cue.

1. Choose **Create effect**. Under **Start with**, choose **Blank particles**, **Mist**, **Vignette**, **Artwork** or a template such as **Snowfall**, **Embers** or **Autumn leaves**.
2. Adjust the appearance. For drifting lantern ash, try glowing particles rising slowly, an amber colour and a little sideways drift. To add mist to the scene, put a separate Mist cue in the same **Together** group.
3. For **Artwork**, import a still PNG with transparency in **Media** and approve it for screens. Choose it in the effect settings. The gallery uses a placeholder for artwork. Choose **Try here** to check the approved image. A changed approval needs a fresh preview and Show.
4. Enter a name and optional comma-separated tags. Choose **Save as new** for a reusable copy. For an existing cue, open **Save to My effects** to save its appearance and suggested duration. A title style leaves player text for each scene. An artwork effect keeps its local PNG link.
5. Choose **Add to scene** when ready. Set the cue name and optional sound in **Cue settings**. Custom atmospheres start manually. In **My effects**, edit the name or settings and choose **Update effect**, or choose **Save as new** for a variation. **Archive effect** hides the entry and its star until you restore it from **Archived**. Existing scenes keep their own copies through edits, archives and removal of the library file.

Before deleting a picture, unlink it from every saved effect that uses it. Restore any archived effects first. In **My effects**, choose **Remove artwork**, then **Update effect**. If the artwork is the only visible part, choose **Replace artwork with particles** instead. Other parts keep their settings and order.

To share styles between campaigns, use **Packs** on the host computer. Select **Export effects**, tick the effects and review their names, tags and settings before saving a new JSON file. A pack holds up to 64 effects and 256 KiB. Leave out effects that use artwork. Private notes, pictures, player text, sound and scene links stay in the campaign. **Import pack** lets you review each entry and select which ones to add. A matching name creates a separate copy.

#### Play prepared cues

In **Now playing**, choose the playing scene if prompted. Two independent Shows of the same scene are separate choices. Under **Visuals**, choose the whole group or one TV. Press a cue to show it. While the countdown runs, press anywhere on the same button to stop it. Press again to play it from the start. If you started the cue separately on different TVs, choose which screens to stop. The map, other audio, pointer and timer stay in place. **Blank all screens** clears the displays. If you see an update message, update the apps and reload the screen page before pairing again.

In a Together group, **Play all** starts the saved cues together on the selected screens. **Stop** ends only the effects still playing from that group. If you restarted Rain separately, it keeps playing. **Keep weather on with Play all** holds eligible weather while timed cues finish. Two members can link to the same sound. Each plays its own copy, and either one can stop without affecting the other. A folded group shows which screens have cues running separately.

In **Preview**, try several cues together. In **Now playing**, press a weather cue for a timed burst or choose **Keep on** to hold it until stopped. All 12 cue rows can play at once, including repeated effects. Starting a group again restarts its members. Other rows keep playing. **Keep on** changes to **Off** in the same row. Press **Off** to stop that effect and its linked sound.

When several weather effects are active, use the crossed-out cloud beside **Visuals** to **Stop all weather** on the selected screens. Titles, rings, borders and cards keep playing. When screens differ, each stop control shows which screens it affects. Panning, zooming or resetting the map view keeps active cues, weather and linked sounds on their original timing. Switching to a different map or showing a new scene clears the effects. A screen that loses the picture will not replay missed cues when it reconnects.

For a storm, keep rain and light fog on. **Thunder** briefly lights up the whole scene with each lightning strike. **Strength** controls the brightness. Turn off **Screen flash** to keep the bolt without lighting up the scene. When several Thunder cues overlap, only one can light up the whole screen. Displays using reduced motion show a still bolt and skip the flash.

For surf, choose a manual **Waves** visual. Under **Play sound with this cue**, select **Add Waves** or an existing manual track. Adding a built-in sound creates a one-shot track in Audio and links it in one undo step. A separate looping copy keeps its own settings. The same steps work for **Thunder**, **Rain** or any other manual visual.

When you trigger a timed visual or choose **Keep on**, its linked sound plays once. It stops when the recording finishes, the timer ends, or you stop or replace the effect, whichever comes first. Linked sounds play while the scene mix stays paused. **Stop all audio** silences them without clearing the visuals. Playing or stopping the same track from **Audio** leaves linked copies alone. To keep a continuous bed of surf under changing visuals, put a looping copy in **Ambience**.

If a linked sound fails during playback, **Now playing** names the cue and screen. Only that cue stops on the affected screen. Music, video and other cues keep playing. To retry silently, untick **Include linked sounds** and select just that screen.

Only selected TVs routed to play the sound can play it. A speaker has room for up to eight extra sounds, including overlapping audio and linked cues, within 32 total channels. If a group would exceed a speaker’s capacity, nothing in the group starts. Let a sound finish or untick **Include linked sounds** before trying again. An amber muted speaker means an individual cue will play the visual alone. Hover over the cue to see why. The **Sounds** buttons and **Alt+1–9** trigger audio independently.

For automatic visuals, choose **On Show** or **Public turn change** under **Trigger**. Each trigger accepts one visual. Turn changes need a single visible turn order. The visual starts after the TV confirms the new picture. Hidden turns, reconnection and label edits do not trigger it. A manual cue takes priority over an automatic trigger for that row only. A title you start yourself can stay visible while a turn change starts Rain. Use a manual trigger to pair a visual with sound.

Cards and map highlights always use a manual trigger. To reveal a hidden layer for the current Show, use **Now playing → Scene → Reveal**. Check the layer name and destination, then choose **Apply**. Edit the layer in **Scenes** if you want it visible next time.

Update the host, GM and installed display apps together. Reload browser GM and TV pages. Older playback clients cannot pair or control a show. Upgrade older campaigns on the desktop before showing scenes. A saved effect with several drawing parts stays together as a single cue.

### Control live sound and video

Choose **Now playing** in Scenes, the world bible or the screen controls. Check **Controlling** for the Show and screens you’re operating. If several Shows are running, choose one, even if two have the same scene name. Choose again if another GM splits or replaces the group. You can edit a different scene privately while this one plays.

Use **Watching Screen** to inspect one TV, including a handout, message or blank screen. This leaves scene controls, clocks, mixer and cue destinations alone. If a TV is paired again, select it again. Under **Screens**, check picture and audio separately. A TV can be playing sound while it waits for the latest picture. Choose **⋯** beside a TV for **Blank** and speaker delay.

Choose **Scene** for live changes and countdowns, **Visuals** for effects or **Sounds** for manual sound cues. The numbers show how many cues are available. With a tab focused, use **←** or **→** to switch tabs and **Home** or **End** to jump to the first or last available tab. You can still see active clocks and public turns. Changing tabs keeps private rolls and cue destinations.

Choose **Expand view** beside the scene name for a larger picture. The queue and individual volume controls fold away. Map controls, live tools, cues, **Blank all screens** and **Stop all audio** stay available. **Restore view** keeps the current playback and countdown running. **Esc** closes a menu, stops the active tool, restores the live view and closes the dialog, one step at a time.

The live monitor and the Scenes editor’s private previews use the TV’s display code for layout, pages, transitions, marks and animated effects. Each device follows its own reduced-motion setting. Video follows the host clock silently for local and joined GMs. Sound stays on the assigned speakers. A loading message or labelled still can appear while video is unavailable. Wait for the moving picture and TV confirmation before using live controls. Losing the live connection clears the picture. Your private draft stays in the editor.

#### Move a live map

Drag any unlocked map in the live view to pan it for players. With that map selected, use the arrow keys to pan, the wheel or **+** and **−** to zoom, and **Reset view** to see the whole map. Double-click to zoom in around the pointer or hold **Shift** and double-click to zoom out.

To reach a pin, area or route by keyboard, tab to **Locations** (the map pin) and press **Enter**. Use **↑** or **↓** to find the location and **Enter** to run its listed action. **Focus** reframes the map for players. **Open map** visits a linked map. Use the back arrow to return. For a linked page, open it in **Scenes** first. Fog stays in place and only shared details appear.

Selecting a map leaves the screens unchanged. Check the **Map** destination before moving it. By default a map on a shared Show moves for the whole presentation, even when **Tools on Screen 1** sends a ping to only one TV. Panning or zooming keeps a running timer on the screens you selected for it, with the same finish time. Moving the map leaves the saved scene untouched. Closing **Now playing** leaves the map where you put it.

Use **Scene → Picture destination** to change just one TV of a shared Show. Check the split warning before continuing. The first picture change separates that TV. Clocks keep their time. Select the Show you want to control after the split. To reunite the group, preview a scene in **Scenes** and show it on all screens.

#### Switch a queued scene

**Now playing** makes temporary changes to the selected Show. Closing the controls keeps the Show running. Switching scenes or blanking a screen drops its temporary changes without a save prompt. Switching also ends the outgoing clocks and discards unpublished rolls. To make a lasting change, use the pencil beside the scene title to open the saved scene privately in **Scenes**.

Use **Scene playlist** to choose a named playlist or the library’s **Play order**. On small windows, expand **Queue** for the full list. A play icon marks the live scene. A clock marks a pending switch. **Up next** names the following cue.

Click anywhere on a row to show the saved scene immediately. Clicking the live row restarts it from the saved version, resetting temporary changes, clocks and playback. **Show next** and **Show previous** also switch in one click. The host checks the saved scene and destinations in the background.

When two TVs share a presentation and only one plays the soundtrack, **Show next** switches both pictures and keeps the other TV silent. A TV showing the same scene independently stays on its own cue. Saved layers from private pages can appear on TV. If a handout would display the entire page, the current scene stays on screen. Choose **Open in Scenes** to check the full text before showing it.

If a playlist or linked beat changes while the host checks the cue, Now playing cancels the switch. A concurrent save to another scene can also trigger this check. Reopen **Now playing**, check the cue and click its row again.

If a scene needs different destinations, a playback decision or further review, choose **Open in Scenes** and use the editor’s preview. Queue rows are disabled until you select a running Show or start one from **Scenes**.

While a scene loads, check **Loading** for its name and each TV’s progress. The current Show stays on screen until the group is ready. **Cancel switch on Screens 1 and 2**, for example, cancels the entire pending switch and leaves both TVs on the current Show. You can also choose a replacement cue.

#### Adjust the mix

Below the picture, check **Controlling** before adjusting **Live volume** or choosing **Pause scene**. Each audio group shows its current playlist track, active ambience sounds or **All muted**. Under **Screens**, mute or adjust the speaker on one TV independently.

Choose **All channels** below the screens to open the full mixer. It replaces the scene view until you choose **Back to scene**. Cues and screens stay in place. Use **Adjust** to change one screen’s mix on its own, then **Restart**, **Stop audio** or **Resume audio**, **Lower music**, **Take over** and **Seek** where they apply. Each group lists its channels with **Mute**, **Solo** and level. A dashed amber outline means the screens disagree on that setting. Choose **⋯** on a channel for pan and fades. Choose a playlist track from the list beside the playlist’s name.

With [independent audio groups](#independent-audio-groups), use the playlist's arrows to change songs while videos, dialogue and ambience keep playing. Pause and resume a playlist or a **Together** group independently. To turn one ambience sound on or off, choose **Mute** on its channel in **All channels**. Use **Stop** beside an active cue to stop all its overlapping plays.

In a scene with video, **Seek** moves the picture and sound together. Changes to playlist order or repeat settings take effect the next time you show the scene.

When controlling several screens, you see tracks shared by all of them. **Mixed** means the screens have different levels. Adjusting the slider sets one level for the whole selection. To change a track or play a cue routed to just one TV, select the TV under **All channels → Adjust** and check **Controlling**. If another GM is controlling playback, choose **Take over** before changing their mix.

Tab to a slider and use the arrow keys to adjust it. You can keep pressing while the host catches up. The slider keeps focus and shows your latest setting. If the mix changes elsewhere, check the reported level before trying again.

Use the named buttons to trigger manual cues. With **Now playing** open, in either view, press **Alt+1** through **Alt+9** for the first nine in **Sounds**. They play on the scene’s routed speakers. **Lower music** lowers the music for speech. Use **Solo** to hear a single channel.

To keep live levels, open the same saved scene on the campaign computer and select **Audio**. Expand **Save mix as defaults** for the chosen screen. Select **Scene volume** or individual channels, then **Apply to draft**. Channel defaults include level, pan and mute. You can undo before choosing **Save scene**. If the saved revision or track references changed, review the scene again. Solo, ducking, playback position, routing and TV calibration stay out of the scene file.

#### Stop audio or blank screens

Closing **Now playing** keeps the picture, saved countdowns and playback running. **Stop all audio** (**Ctrl+Shift+M**) silences all displays and cancels pending sound while keeping the picture. You can still pause, play or restart a silent video. When you see **Audio stopped** or **Some audio off**, choose **Resume audio** below the picture to restore sound on the assigned speakers. For an audio-only mix, choose **Play scene**.

**Blank** clears one TV and its sound. **Blank all screens** clears every display. If a blank or audio stop fails, the alert names the affected screens. **Check screens** reads their latest status without repeating the command. Check the previous TV directly if it disconnected or was replaced. Dismissing the warning only hides it.

### Explore a map in a scene

In **Interact**, drag to pan and scroll to zoom around the pointer. You can also use the arrow keys and **+** or **−**. **Reset view** fits the whole map again.

- Click a pin, territory or route to select it. Choose **Focus** to frame an unlinked area. You can also browse **Map locations** in the Inspector.
- Double-click a linked pin or territory, or select it and choose **Open map** or **Open page**. A nested map opens in the same frame. The back arrow restores the parent map's previous view. A linked page opens privately for the GM.
- Switching modes and selecting a location leave connected screens alone. Panning, zooming and changing maps in Scenes affect the private draft. Use **Now playing** to move the map on the TV. The original campaign map stays intact.

On a map with [fog of war](maps.md#fog-of-war), select the layer and find **GM map view** in the Inspector. **Players** shows the saved reveal. **Grey fog** lets you see covered areas in grey while revealed areas stay in colour. **No fog** shows the original artwork. Both GM views keep the same public pins, routes and territories. The choice resets to **Players** when you leave the layer. Previews and connected screens always keep the saved fog.

Select the map layer and use **Shared map details** in the Inspector to turn **Pins**, **Routes** and **Territories** on or off independently. For example, leave only **Routes** on to show the journey without revealing destinations. These choices apply to this layer, including its preview and live screens. They never change sharing on the source map.

New maps start with all three on. The desktop upgrade preserves each existing choice. For a map with one old switch, all three follow its saved setting. Maps without a saved visibility setting stay private.

**Missing a route or area?** Select the map layer in **Arrange** or **Interact**. Check that its category is on, then expand **hidden map details** to see how many pins, routes and territories were excluded and why. In [Maps](maps.md#sharing-a-map), select each detail you want players to see and tick **Shared**. Check any linked page too. If the detail appears under **Map locations** but is outside the current view, choose **Reset view** in **Interact**.

Shared pins keep their map icons and colours in the scene editor, preview and on connected screens. A rounded square marks a link to another map. A pin or territory without a label can use the name of its linked page. Each detail and any page it links to must be shared with everyone, even on a private map. For [maps with fog](maps.md#fog-of-war), the host sends the saved reveal. A pin, route or territory must fit entirely inside it. Panning and zooming never reveal covered artwork to players.

**If a shared image or PDF disappears**, check where else the campaign uses that file. A player must have access to every page that uses the file or an identical copy. For a TV, several pages can use the same portrait file or the same map file. A private copy at another path, a protected map or a document using the image can still block it. Maps with invalid fog settings, including `fog: null`, keep their original images private.

Artwork imported through **Media** or **Pictures** is for screens only. Importing a copy of a shared portrait there blocks player downloads of the matching file, even after screen approval. To use one image for both players and TVs, keep it on a shared page and choose **Portrait** or **Map** in the scene.

### Prepare and switch scenes

Open **Scenes** in the GM workspace, even before hosting. Choose **New scene** and start with a blank canvas, a single item, a side panel or a split layout. For an inn, put the map on the left, the innkeeper on the right and add the tavern name as a text item. Select an empty frame to choose its contents. Clicking or dragging a campaign source fills a matching empty slot, even when the scene already has 16 items. **Text** opens a private caption field. Choose **Add** when the words are ready. Cancelling leaves the picture untouched. Use a paged handout for text that will not fit.

On the desktop campaign computer, use **Scene** for visual layers and video framing, **Audio** for the [soundtrack](#build-a-soundtrack) and **Cues** for visual effects. Switching tabs keeps the same draft, undo history and screen selection. **Save scene** saves the picture, mix and cues.

If the saved scene changes while you’re editing, choose **Reload** to open the saved version or **Save as new scene** to keep your draft separately. If you dismiss the warning, choose **Resolve** in the top bar to see those options again.

- **Top bar:** the scene name, **Scene** and **Audio**, the save status, undo, redo, **Save scene** and **⋯ Scene options** (save variant, duplicate, move in the library, **Open next** and delete). On the right, **Now playing**, **Stop all audio** and **Blank** stay in the same order while you prepare. The arrow beside **Blank** lists each screen and **Blank all**. Opening it with the keyboard focuses the list, not an item, so a second Enter clears nothing.
- **Library** and **Queue** share the left sidebar. Use **Library** to find or create scenes, manage folders and favourites, or open media from **⋯**. Use **Queue** to set up a playlist and read GM notes. Switching the sidebar leaves the canvas and edits in place.
- **Centre:** **Add**, **Arrange** or **Interact**, the snap, zoom and **Fit** buttons and the canvas orientation. **GM notes** opens under the canvas.
- **Right:** **Layers**, then the selected layer. **⋯ Layer options** beside its name holds **Bring forward**, **Send backward**, **Swap item** and **Remove item**.
- **Bottom:** the screens, **+** to add one, **Open TV copy** and **Preview**.

Drag or resize frames in **Arrange**. Shift-click to select several layers, or use the boxes in the layer list. Move them together and undo the move in one step. Locked frames stay put. Use the magnet to toggle snapping. The workspace zoom and fit buttons change only your view. Choose **Lock frame** to keep the position and size fixed while changing the content. You can still pan a map, edit a caption or adjust a video crop. Use the layer padlock to lock the content too.

The **Layers** list stays above the settings as you scroll. Select a frame on the canvas to bring its row into view. Use the eye and padlock on any row, including a video, to hide or lock that layer without changing selection. Copies with the same name keep their numbers when you reorder foreground layers in the editor. Video numbers follow playback order.

Use **Hide unavailable** in **Add item** or **Swap item** to filter out locked choices. The host checks the selected source before displaying it. Focus an encounter to check the board or roster before adding it. Use **New scene → Encounter** to prepare both layers from the same encounter. Pick either layer on its own or choose **Both**. Landscape places them side by side and portrait stacks them. Undo removes the pair together.

- For **Image** and **Portrait**, zoom in and drag the focus rectangle in **Picture focus**. Arrow keys move the crop, Enter centres it and **Reset** restores the full picture. Select **Keep framing** when replacing a picture to carry the crop over to the new artwork.
- For **Text**, **Handout** and **Turn order**, choose **Side panel**, **Bottom strip**, **Card** or **Full frame** under the layer's main choice. You can still move and resize the frame afterwards. **Public text** shows which words a handout includes.
- A [turn board](encounters.md#turn-order-on-a-tv) added over a scene starts with a transparent background on the right, or at the bottom in portrait orientation. The board highlights the current turn if its name is visible. The inspector shows the current public turn. Use **Now playing** for a temporary turn on this Show. Use **Encounters** to save a turn for all linked displays.

Select a layer and choose its **Background** in the inspector. **Solid** gives the frame a dark backing by default. Choose **Transparent** to put the tavern name directly over the map or let lower layers show through empty space and transparent parts of an image. Opaque parts of the image stay visible. Add a border or change the text alignment and placement for a caption. **Character introduction** is a starting layout for introducing someone to the party.

For **Text** and **Handout**, **Auto** centres up to three fitted lines and left-aligns longer passages. Adding a border or changing placement keeps Auto, including on hidden layers. Choose a fixed alignment to override it, then select **Auto** to restore it.

For **Preview as pages**, leave one **Handout** or **Text** clue visible. Hide any videos and remove audio tracks, including muted tracks, and visual cues. A clue can contain up to 2,000 characters. Choose **More ways to preview → Preview as pages** to include a text-only display in a group.

While preparing a caption, finish a fraction such as `1/2` or remove a link before previewing. **Discard caption edit** restores the previous text. To clear a caption, hide or remove its layer.

The editor opens privately. You can move a map, resize a portrait and see captions change as you type. Check the public picture in Preview before you present it. The host combines visible items into one picture. For [video](#prepare-a-video), that picture sits over the prepared clip. Scene names, GM notes, hidden items, original files and editor controls stay off the TVs. The campaign keeps layouts under `scenes/`, screen assets under `assets/screen/` and approval records under `screen-media/`. Private campaign backups include all three.

1. Choose **Screen 1** below the canvas, select **Preview for Screen 1**, then **Show on Screen 1**. Wait for the screen to confirm the picture. Each display row distinguishes an update still sending from the last confirmed scene. Display the letter on **Screen 2** independently.
2. Open **Now playing**. Choose the scene on Screen 1 and check its name and audience. Use the **Scene** tab to reveal a hidden layer or change a caption. Check the destination and choose **Apply**. Screen 2 keeps its letter.
3. To change the layout, close **Now playing**, select **Screen 1** in Scenes and choose **Open TV copy**. Edit the recovered picture privately. For example, use **Swap item** to replace the innkeeper with the captain in the same frame. Preview and choose **Update on Screen 1** when ready. This starts a new Show.
4. To show the cellar on both displays, open it in **Library**, select **All screens**, check the destinations in preview and show it. Once both TVs confirm the scene, choose it in **Now playing** to control the group. Watching a different TV leaves the group selected.

If you have unsaved changes when you choose **Open TV copy**, **Discard** opens the confirmed picture. **Save** keeps your private edits in the library first. **Stay** keeps your private draft open. If the saved scene and screen copy differ, use **Save as new scene** to keep both. **Blank** immediately clears the selected TV and can discard the last unsaved copy.

### Track progress, dates and dice

Choose **Scene → Add item**, then select a layer in the inspector. Prepare a starting state here. Once the scene is on screen, open **Now playing → Scene** to operate it from any workspace. Frame locks keep content editable. Fully locked layers must first be changed privately in Scenes.

- **Progress tracker** shows a public label and a count. Set the target from 1 to 9,999 and press Enter. Use **+**, **−** or **Reset progress** during play. Lowering the target also caps the count.
- **World date** shows today from the campaign calendar. Choose a dated event to show its name and the number of days remaining or elapsed. The event’s name appears even when its page is private. Use **Calendar display** to change which date this layer shows. **Advance day** moves all date layers on this Show forward one day. Use Calendar settings to change the campaign’s date. Changing just the event date updates its countdown. If you rename the event, preview and show the scene again before the new title can appear.
- **Dice result** lets you roll 1–10 dice of one type. **Roll privately** keeps the result with the GM. **Use result in scene** adds it to the private draft. During play, **Show result** sends only the dice count, type and total to players. After a connection drop, the roll becomes available again when the same Show and screens reconnect. If you chose one TV before rolling and then split it from the group, select that TV’s Show to find the roll. Discarding a private roll leaves the public result intact. **Clear public result** returns the layer to “Ready to roll”.
- **Turn order** has a **Compact** option. The TV shows the current turn and the next standing combatant from the names selected for the screen. When the active name is hidden or play hasn’t started, only the heading appears.

Tracker buttons respond immediately. You can keep pressing them, trigger cues or select the next scene while the screens catch up. The host checks each TV in the background. If a command fails, check the reported screen before repeating the action.

### Save a countdown in a scene

Choose **Scene → Add item → Countdown**. Pick a preset or enter 1 to 3,600 seconds. Move the frame, resize it and choose its border, background and alignment. The digits sit above the scene artwork. Saving stores the duration and appearance. Opening, previewing or showing the scene leaves the countdown stopped.

Open **Now playing → Scene**, choose the presentation and check the screen names beside **Countdown**. Match the number to the layer in the editor. Hidden timers keep their numbers, and changing the layer order leaves the numbers unchanged. Choose **Start**, **Pause**, **Resume** or **Reset**. At zero, use **Restart** to run the full duration again. A single Show across several screens shares one deadline. Separate Shows of the same scene can run independently.

While a clock says **pending**, you can operate other clocks. Changes wait for picture updates and run in order. Wait for confirmation before pressing the same clock again. If a change expires or the Show changes, check the clocks named in the warning before trying again.

The countdown continues while you move the map, use the temporary timer or close Now playing. A screen that reconnects before its permission expires catches up to the host clock. Changing the duration or hiding the layer resets the clock. **Blank** and a replacement Show clear the old clocks.

### Point, draw or start a timer

Use the toolbar below the picture in **Now playing**, including the expanded preview. You can reach it from other workspaces. Choose a colour swatch or enter a six-digit hex colour and select **Apply**. The pointer, pings and drawings share that colour.

In **Now playing**, check **Tools on Screen 1** before you point. It defaults to the TV you are watching. Choose **Tools on all screens** to mark every connected TV when they have confirmed the same Show and picture. Map movement and cues keep their own destinations. One GM can use tools on a given TV at a time. A second GM can still use a different TV.

Tools need a confirmed scene, including an ordinary still picture or a scene without a map. Direct messages and pages, whole-body handouts, and first-frame-only video Shows are view-only. Wait for moving video to load before using the monitor tools.

For keyboard control, select a tool and use **Tab** or **Shift+Tab** to focus the picture. Use the arrow keys to move, or hold **Shift** for larger steps. Press **Enter** to ping, or press it once to start a line and again to finish it.

- **Show pointer** sends an arrow to the selected screen or **All screens**. Its tip follows your position inside the canvas. Moving outside hides the arrow. Choose **Pointer on** to turn it off.
- **Ping** lets you click or tap several spots. Each ring keeps its original colour and disappears after two seconds. Up to 12 pings can overlap. Screens with reduced motion show static rings.
- **Draw** lets you drag a temporary line over the scene. Select **Draw** or **Ping** again to stop that tool.
- **Timer** offers one-tap presets of 30 seconds, 1 minute, 3 minutes and 5 minutes. For a custom countdown enter minutes and seconds, then select **Start timer**. Choose any duration from one second to one hour. The countdown replaces the timer button. Select it to stop early.

Switching tools clears the previous tool. Press **Esc** to dismiss a menu first, then stop a tool, restore an expanded preview and close the window, one press at a time. Expanding and restoring the preview keep the countdown running. Changing the destination, closing the view that started a tool, switching away from the app or preparing a new Show on that TV ends the tool, including any countdown. These controls are temporary and leave the saved scene unchanged.

When you advance a turn or day, change a counter or move the map, a running timer keeps counting down. The pointer can resume once the same screens confirm the new picture. While the view catches up, the TV and **Now playing** can keep the previous picture visible for up to 1.5 seconds. **Blank** still clears the picture immediately.

When panning in **Now playing**, the preview moves with you. The host sends the latest camera position as each picture arrives. The TV smooths movement between approved pictures when one unobstructed item moves or a plain map pans or zooms. On compatible TVs a simple map can use smaller pictures while moving. The final picture returns to full resolution when you stop. Replacements, visibility changes and **Blank** take effect in one step. If the TV browser requests reduced motion, smoothing starts off. To enable it just for that TV, check **Smooth live movement** below the room code before connecting.

If a selected TV changes size, another GM changes the picture or a TV fails to confirm, check each screen before trying again. A delayed TV may already have the new value. Confirm the current count before adding another step.

Changing drafts closes the previous preview, even if both scenes use the same handout. If artwork changes on disk, preview it again. A handout showing its entire body requires a private preview and an explicit **Show**. You can still open the confirmed copy privately to save it. To use picture controls, add a **Players know** section and preview the scene again.

**Live only** means the picture differs from the saved scene. To keep a layout, use **Open TV copy** in the **Scenes** editor while the picture is still available, then save the draft there. The running turn and date stay with the Show.

### Organise and recover scenes

- Star a saved scene to find it under **Favourites**. Choose **⋯** at the bottom of the scene list for **Organise scenes**. Add the current scene to a collection or choose **Save template**. The template keeps the canvas, empty slots and frame styles. Choose it under **New scene** to fill it with different content. Each new countdown starts at 60 seconds and each progress tracker starts at 0 of 6. Templates omit the original labels, event links and dice results.
- **Save variant** in **⋯ Scene options** keeps the current framing, items and notes as a separate scene without changing what is on screen. For a single map, use **Camera bookmarks** in the Inspector and **Save camera position**. Recall positions privately in Scenes. If the underlying image changes, check the map and save a new position.
- Open **⋯ Scene options** in the top bar for **Duplicate scene** or **Delete scene**. Save any live versions you want to keep when prompted. A successful deletion clears the affected TVs. To undo it, open **Organise scenes → Recently deleted → Restore**. Relink any missing pictures. Restoring the saved file leaves displays alone.

### Run a session

1. Open **Scenes → Queue**. Use the library's **Play order** or choose **New playlist**. Add saved scenes, drag cues into order or use the arrows. A playlist can visit the inn twice with different GM notes or [session beats](sessions-and-journals.md#sessions) each time.
2. Choose a cue or use **Open previous** and **Open next** to open it privately. The amber row shows what you’re editing. Green monitor numbers show the confirmed picture on each TV. Opening another cue leaves the current presentation running. Resolve unsaved edits first. Choose **Repair** or **Skip** for a broken link. **Find cue** filters the list without changing its order.
3. Choose one TV or **All screens** below the canvas. On small windows or with several TVs, use the destination menu. Select the preview icon beside a cue to open and preview it in one step. Previewing the current cue keeps your edits. Check the destinations and choose **Show** when ready. The other displays keep their pictures. The default is a cut. When every selected picture receiver supports it, **Fade in from black** adds a short 180 ms fade. Reduced-motion displays use a cut.
4. Use **Now playing → Show next** to switch the group that’s playing. Opening a cue privately leaves the live position alone. The playlist and your place stay available across GM pages in this campaign window. Closing the campaign clears those positions.
5. To reveal a hidden layer during play, select it in **Scene controls**, choose **Reveal**, then **Apply**. To exchange prepared layers, expand **Layers** and use **Replace** to hide one and reveal another in its own frame. For a [turn order](encounters.md#turn-order-on-a-tv), enter a **Display name** before ticking **Show on screen** if you want to keep the combatant’s usual name off the TV. Use **Next turn** to advance this Show. Saving the encounter in **Encounters** updates all linked screens.

If the remote GM loses contact with the host, keep the editor open. The unsent draft stays in memory. Reconnect and check the saved revision and display status before saving or presenting. The app does not replay queued changes.

### Clear or replace a display

In the installed app, press a direction on the remote, tap the display or move the mouse to reveal **Leave screen**. This clears that display and releases its place at the table. Use Back to choose another table. A display uses a separate approval each time and never takes a player seat.

**Blank** in the top bar clears the selected screen and keeps the pairing. Its arrow lists each screen and **Blank all**, which clears every approved screen. In **Manage screens**, select an individual screen. Choose **Disconnect** to remove it, or choose **Replace screen** and keep the panel open while the old screen clears. A reload or a new hosting session requires fresh approval.

If you switch tabs or minimise the paired screen app, the GM sees **In background** for a scene. The current scene keeps playing while the browser or app can still reach the host. **Blank** still stops it. When you return, the screen checks the latest picture and turn order before showing them. If the device suspends the app or freezes the tab, bring it back to the foreground and use **Retry playback** if offered.

The TV clears when it detects a lost connection and checks with the host before showing anything again. Permission to display the item lasts at most 15 seconds without renewal. If a change to the source clears the screen, preview it again. If **Show** times out, wait for the screen status to return and check what the TV is showing before trying again.

If you see **Clear unconfirmed** or **Expired**, check the physical display. A frozen browser may still be showing the last frame. After replacement, **Check previous TV** stays visible until you dismiss it or stop hosting.

The [screen plan](plans/screen-mode.md) and [Scenes plan](plans/scenes.md) describe how pairing, public previews and live updates work together.

## Joining a table

On the welcome screen, in the **Join a table** card:

1. Press **Find tables**. The app listens for eight seconds and lists the tables it hears.
2. Press **Join** on the GM's table, or press **Enter an address instead** and type the address the GM reads out.
3. Give your name and the join code, then **Sit down**.

At the foot of the welcome screen, **Rooms on this network** lists the tables broadcasting on the Wi-Fi for as long as the screen is open. Its **Join** sits you down at once under the name you last used (no code: the GM chose to broadcast the table), or opens the form above when there is no name yet. Guest and corporate Wi-Fi often block this; type the address there instead.

A browser can't listen for broadcasts itself, so the table's web page lists the rooms the hosting machine hears, under **Rooms on this network** below **Sit down**. The name and code fields above always stay. The page's own table comes first with a **Join** button that sits you down with the name you typed, no code; any others have **Join ›**, which opens that table's own page.

The player view then fills the window. **Home** gathers what matters now, and **What do we know?** lists everything shared with you: kinds down the side with counts, a searchable list, and a reader. On a phone its tab reads **Known**. Maps show their shared pins, routes and territories; documents show their PDF. You can write your own notes, which go into the GM's folder (see [Notes](#notes)). **Leave table** at the bottom of the sidebar takes you back.

If the GM's machine goes quiet, the banner says the connection was lost and the app keeps trying until you leave or the GM is back. If the GM's app was restarted, you sit back down by yourself. If that is not possible, the join form opens with your name filled in and says why.

### Searching

The search box on Home and in **What do we know?** lists pages whose name or tags match as you type. After a short pause, **In the text** adds pages with those words in what you can read, each with the sentence around them. The phone browser page searches in the same way. Type 2 to 100 characters. At most 50 pages are listed.

- The GM's machine does the searching, and only in the text you would get by opening each page. Private text, hidden names, other players' notes and pages you can't open are never found, and a search never says that something was left out.
- Names and tags are searched, but details such as map pins, sheets and dates are not. Your own notes are searched whole.
- If the GM withdraws or changes a page, its match disappears at once.
- With an older version of the app on the GM's machine, the box searches names and tags only, and says so.

### What's new to you

A page you have not opened yet has a dot beside it. **What do we know?** shows how many there are, and its **New** filter lists only those. In the app, the **New to you** card on Home lists them too; once you have read everything it becomes **Shared with you**. Opening a page clears its dot, and **Mark all as read** clears the rest. The phone browser page has the same dots, count and filter above its list.

A page you have read is marked **Updated** when what you can see of it changes, and an **Updated** filter lists those pages until you have opened them. That includes a name that was **(hidden)** and can now be read, and a newly revealed part of a map. A GM's edit to private text, or sharing the page with someone else, marks nothing. Encounters and player characters change with every turn, so they are never marked as updated.

- The first time you sit down, everything already shared counts as read. Pages that arrive after that are new, even if you leave before opening any. That holds once the GM has paired your device. As a guest, sitting down again counts as a first visit if you have read none of the pages now shared, because the same name can be used at more than one table. Reloading the phone browser page does not count as sitting down again.
- Your own notes and your own character are never marked.
- If the GM withdraws a page and shares it again, it comes back as you left it, read or new, or updated if it changed meanwhile.
- **Updated** needs a recent version of the app on the GM's machine. After either side updates the app, pages you have read may count as seen as they are then, so a change from just before can go unmarked.
- Each device keeps its own marks, separately for each player who uses it. When the GM pairs a guest, their marks carry over, also when it happens while they are away: join under the same name as before. If this device already has marks for that player from an earlier visit, those are kept instead. The GM can't see what you have opened, and nothing about it is written to the campaign folder.

Clearing the browser's data, changing device or reaching the table at a different address starts again with nothing marked. A browser that blocks site storage, as some private windows do, shows no marks at all. The GM's **Preview** never shows them either.

### Clues

What you have learned of the GM's [secrets](world-bible.md#secrets) is under **Clues** in **What do we know?**. Clues are grouped by the session you learned them in, if the GM shares that session. Only you see the clues you learned alone.

### Who is at the table

In the [Android app on a phone](#phones-and-tablets) the people are behind the faces at the top. Everywhere else, everyone at the table, the GM included, sees a bubble for each person along the left edge of the screen (the bottom edge on a phone held upright): their initials, in a colour that stays the same for them on every device. A green dot means they are here; a crown marks the GM and any player the GM has made a GM. The bubbles float over whatever you are looking at and stay put as you move between pages. Hover over a bubble to see the name, or press it to open that person's card. When there are more people than fit, a **+N** bubble shows the rest.

Drag any bubble and they all move together; let go and they snap to the nearest edge of the screen, top, bottom, left or right. With a keyboard, focus a bubble and use the arrow keys. To get them out of the way, press the small eye at the start of the row: everyone hides behind it, and the eye shows how many are at the table; press it again to bring them back. Each device remembers where you put them and whether you hid them.

Each bubble shows how its person is:

- **Active**: a green dot. They are connected and have used their device in the last five minutes.
- **Away**: a moon, and the bubble turns grey. Their device has had no input for five minutes. Hover over the moon to see how long they have been away ("Away for 7 min"); it updates as time passes. Using the device again makes them active 10 to 20 seconds later. Everyone waits that long, always, so that picking up a phone to [pause](#safety) doesn’t show. After a pause everyone counts as active for a few minutes.
- **Disconnected**: a crossed-out Wi-Fi sign and a dashed ring. Their connection dropped; a phone that locks or a laptop that changes Wi-Fi comes back without anyone noticing. If they are not back within a minute, they leave the list. Leaving the table works the same way. A device that walks out of Wi-Fi range without closing can take up to a minute to be noticed, and that minute counts towards the one it has to come back. A phone whose screen locks usually shows as disconnected rather than away: phones pause a locked page's connection and timers, so the table stops hearing from it before five idle minutes are up. Unlocking it brings the person back.

Your own bubble has a light ring around it and a **You** tag. It comes right after the GM, so the order is the GM, you, then everyone else in the order they arrived, and it always shows, even when the rest fold into **+N**.

If your device loses the GM (the bar at the top says it is trying to reconnect), the GM's bubble and yours show as disconnected straight away, and everyone else fades: what you see of them is only how they were when you last heard. Everything comes back as it was once the table is reached again.

On an Android phone the bubbles give a light buzz when you pick them up, when they snap to an edge, when you press the eye or **+N**, and when the connection to the GM is lost. iPhones do not let web pages vibrate, so the phone page there is silent.

The GM's own bubble goes away and comes back the same way. The roster shows names, roles and these statuses only; it never shows devices or addresses.

### Safety

Anyone at the table can ask everyone to stop, without saying why and without the app showing who asked. The GM can also write down what the group agreed to keep out of the game. Talk about both before the first session: the app helps with that talk and doesn’t replace it.

#### Pause the table

1. Press **Pause**. It stays above maps, PDFs, notes, games and plugins in the app, and in the header of the phone page. The phone page opens a PDF in a browser tab of its own: go back to the table’s tab to press **Pause**.
2. Read who might guess it was you, then press **Pause for everyone**. **Cancel** tells nobody.

Every player sees “The table is paused. Someone asked for a pause.” So does the GM, over whatever they were doing. The person who pressed sees the same message as everyone else. Choose **Keep reading** to fold it into a strip. Nothing is locked: notes, sheets, chat and games keep what you were writing.

As the GM, stop the scene and check in with everyone. Don’t ask who it was. The notice has **Blank all screens** and **Stop all audio** for [paired TVs and projectors](#controlling-tvs-and-projectors), which never show the pause or change by themselves. A blanked screen stays blank until you show something. **Keep working** folds the notice into a strip at the edge of the window, and **Now playing** has **Resume table** at the top while the pause lasts. **Resume** ends the pause. Only a GM can press it. A GM can start a pause too, with **Table → Safety → Pause the table**, and it looks the same.

If your device isn’t connected, **Pause** tells you to say it out loud. If you press it and no pause shows within three seconds, you see “We can’t tell whether the pause went through. Say it out loud.” The app never sends it again by itself. A locked phone shows a pause only once you open it.

The button is on in every campaign, older ones included. To turn it off, open **Table → Safety** and untick **Pause button**. Players are told that it’s off and that they can still speak up. A pause already in force stays until you resume.

#### What Pause can’t hide

The app doesn’t show, save or log who pressed. **It can’t make a pause anonymous.** Somebody may still work it out:

- **From the room.** People see who is holding a phone or a remote. For a moment only your screen shows the question before a pause, or the advice to say it out loud.
- **From the numbers.** With one player the GM knows it was you. With two, the other player does. The dialog tells you when this is the case.
- **From the bubbles.** A phone that was locked or offline shows as connected again when you open it. If a pause follows at once, people may link the two.
- **From what stops.** If you were typing a message or watching a game, that notice can end as you open the question.
- **From who can press.** Someone whose app is too old to have the button can’t have pressed it, and neither can someone who is disconnected. The Safety panel names the people with an old app to the GM, which leaves fewer to guess from.
- **From the timing.** The pause reaches each device at a slightly different moment. The app doesn’t choose the order, but it can’t rule out that the order hints at who pressed.
- **From the network.** Without [TLS](#secure-table-connections), someone recording the Wi-Fi can read which device sent the pause. With TLS, they may still guess from the size and time of what was sent.
- **From a changed app.** The host has to receive the pause from your device. A modified copy of Campaign Forge could note which one.

If any of that matters, say it out loud, or agree on a signal that needs no app.

Older versions of the app can’t show a pause. The Safety panel names anyone at the table who needs an update. If the GM’s app is older, players have no **Safety** or **Pause** button.

#### Write the agreed list

Open **Table → Safety**. You can do this without hosting. **Lines** stay out of the game. **Veils** can happen, but off-screen. Each list holds 50 entries of up to 200 characters. Changes reach players at once.

Players read the list under **Safety**. It goes to paired players and to everyone who joined with the code. Someone who tapped **Join** on a broadcast table without the code is told to ask the GM. **Don’t write who asked for something.** The list stays off paired screens and handouts, and the assistant isn’t given it. It is saved in [`campaign.json`](your-files.md#campaign-settings) and included in backups.

#### Ask the table

To collect suggestions without names, choose **Ask the table** in the Safety panel while hosting. Every player gets the same form for up to five entries and can send it empty. **Later** folds it away with what they wrote. You see nothing until you press **Close round**, not even how many have answered, so leave enough time.

Closing shows all entries in random order, with repeats removed. Reword each one and add it to **Lines** or **Veils**, or discard it. Answers are kept only in memory: anything you haven’t added is gone when you stop hosting.

The limits of Pause apply here too, and wording can give someone away. With one player, the GM knows who wrote everything. Someone who reloads the page or uses a second device can answer twice. A player who joins with an older app isn’t asked.

### Rolls the GM asks for

When the GM asks for a roll, a card comes up along the bottom of the app or the phone page. The page above it stays in reach, and anything you are typing keeps the keyboard. If you play two characters, there is a line for each.

- **Roll for me** has the GM's computer roll. The modifier is filled in from a D&D 5e sheet, and starts at 0 for other systems. Change it if you need to. A single d20 also has **Advantage** and **Disadvantage**. The roll is final unless the GM asks again.
- **Type my total** is for real dice. Include the modifier. You can **Change** the total until the GM uses it or closes the request.
- **Not now** folds the card into a small button. The GM still sees that you haven't answered.

The card says who will see the result. For a hidden roll the GM's computer always rolls, and you only see "Sent to the GM". If you lose the connection, your answer is sent when it returns and counts once. While the table is [paused](#pause-the-table), new requests wait until the GM resumes.

As the GM, ask for initiative from [the encounter](encounters.md#rolling-initiative). For anything else, choose **Ask for a roll** in the Table panel or on a person's card:

1. Type what it is for, such as Perception, and the dice if it isn't a d20.
2. Tick who rolls.
3. Choose who sees the results: **Only me**, where each player still sees their own, **Everyone** or **Hidden from the player**.
4. If you like, write the number they need. It never leaves the GMs' devices, and the results are marked **reached** or **missed**.

Results come back to the Table panel, where you can **Ask again** or **Close** the request. If a character has a different player by then, the app says who plays it now instead of sending them the old request. You can have 20 requests open. They are never saved, so they are gone when hosting stops. If someone's app is too old to answer, the list says that it needs an update. If the GM's app is older, no cards appear.

### Characters

Open your own bubble and choose a name under **Characters** to go straight to one of your assigned sheets. The card lists the characters you can already open at the table. Press another player's bubble to find their shared characters. The app opens the read-only sheet, and the phone browser opens the character summary. In the GM workspace, a character shortcut opens the sheet in the World Bible.

### Plugins

Plugins are extras built into the app. Each one starts **Off** in every campaign. Press **Plugins** on the left edge of the window and choose who has it:

- **Everyone**: you and every player at the table.
- **GM only**: you and anyone seated as a GM.
- **Players only**: the players, and no GM.

| Plugin      | What it does                                                                        | Where players find it                                                                     |
| ----------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Dice tray   | Dice to roll on your own device. Nobody else sees the result, and nothing is saved. | A button in the banner of the app. The phone browser page doesn't have it.                |
| Chat        | [Messages](#messages) for everyone and in private.                                  | The bubbles.                                                                              |
| Party stash | [Loot and coins](#party-stash) you offer and players take.                          | A button in the banner of the app and at the top of the phone page.                       |
| Theories    | [A shared board](#theories) of what the players think is going on.                  | **Theories** in the sidebar or on **Home**, and a button in the header of the phone page. |

Your choice is saved with the campaign and reaches players at once. A player who has a plugin open when you switch it off sees it close.

### Messages

**Chat is off until you switch it on.** Before version 0.8.0 every table had it. To bring it back in a campaign, open [**Plugins**](#plugins) and set **Chat** to **Everyone**. While it is off, nobody can send or read messages and the **Table** bubble is hidden. With **GM only** or **Players only**, that side can write to each other and the other side can't.

Press someone's bubble and their card opens beside it: their name, role and how they are, and a conversation with them. Type in the box at the bottom and press Enter (Shift+Enter for a new line). Anyone can message the GM, and the GM can message anyone; players can message each other unless the GM switches that off in the host panel.

On a touch screen, tap the message box when you're ready to type. The keyboard stays closed while you read the card or choose a character.

- While someone is writing to you, their bubble shows a speech badge and their card shows three moving dots. Only you see that: not the GM, not anyone else.
- A message from someone whose card is closed shows a count on their bubble, a small envelope flies from their bubble to yours, and phones buzz. Opening their card and reading it clears the count, on all your devices.
- Under your newest message it says **Sending…**, then **Sent**, then **Seen** once they have read it. A message that could not go out says **Not sent**, with **Retry**.
- If your connection drops, messages you write wait and go out when the table is back. While offline, the box is turned off and says so.

Messages are for the session only. They are kept in the GM's app while both of you are at the table, and nowhere else: when either of you leaves (or the GM stops hosting), the conversation is gone. Nothing is written to the campaign folder. If the GM pairs a guest's device as a player, the guest's conversations end too, as if they had left. Each conversation keeps its last 100 messages.

#### The table chat

The first bubble after the eye is **Table**: one conversation that everyone at the table is in, the GM included. Press it and its card opens like a person's. Every message from someone else carries their name, and the card says who is writing. Anyone may write there, whatever the GM's switch says about players messaging each other, and nothing there is marked **Seen**. It lasts as long as the table does: someone who sits down sees what is kept of it (the last 100 messages), with none of it counted as unread.

#### Muting a conversation

Any conversation you are in, the table chat included, has a **Mute** button in its card's header (a crossed bell). Muted, its messages still arrive and show in the card, but they make no noise: no buzz, no envelope, no count on the bubble, and the bubble wears a small crossed bell instead. **Unmute** is in the same place. The choice is yours alone, applies on all your devices, and lasts while you are at the table; it ends when the conversation does, or when you leave.

The GM's machine passes every message on, so it holds them while the table runs, and a GM who pairs a device as a player can read that player's conversations from it. On an ordinary home network without secure table connections, other devices on the network could read the traffic, messages included.

### Minigames

While the GM sorts their notes or sets up a scene, players can play a quick game with each other. The GM switches this on in the host panel under **Minigames**, and chooses which games are offered: Noughts & Crosses, Connect Four, Reversi, Battleships (two players each), Dots & Boxes and Pairs (two to four), Pig (two to six, one die, first to 50), Liar's Dice (two to six) and Minesweeper (one player). Each game says how many players it takes. Off, players see nothing of this.

When the games are on, players get a **Games** button in the banner at the top of their table view (in the phone browser, in the header). It opens the lobby over the table: the games open right now, with who is seated and whose move it is, and the games on offer. **New game** opens a room with you in the first seat; others press **Join** and the game starts when the seats are full, or the opener presses **Start now** once enough people are in. Anyone can press **Watch** to look at a game they are not in; a room says how many are watching. A badge on the Games button counts the games waiting for your move.

To ask someone to your game while your room waits for players, press **Invite** under the board and pick them from the list, or open their bubble and use the card's **Invite to your game** button. Either way they get a message with a **Join the game** button in it, and you see "Invited." (or why not) beside their name. **Play again** after a finished game opens a fresh room and sends that invitation to everyone who was in the last one.

Games are made to be dropped: **Back to the table** keeps everything where it was, and the GM showing you something brings you back and opens it. Leaving a game under way ends it for everyone in it, and leaving the table does the same. If the person who opened a room leaves before it starts, the room passes to whoever has been seated longest, and it closes once the last person leaves. You can be in one game at a time, and watch any. Rooms that go quiet close on their own after a while, finished ones within a couple of minutes, and the GM can close any room from the host panel or switch the games off, which closes them all. Nothing about a game is written to the campaign folder.

### Party stash

The party stash holds what the group has found but nobody carries yet. Players take things from it, and what they take lands on their character sheet. Switch it on in [**Plugins**](#plugins), then press **Open Party stash** there.

- **Everyone** and **Players only** show players what you offer. Guests see it too. You keep the editor in both.
- **GM only** lets you prepare in private. Players see nothing, not even that there is a stash.
- **Off** hides it. The file stays where it is.

Press **Add something** and choose an item or coins. An item can point at one of your Item pages, or just have a name. Under **Name for the players**, the editor shows what players will read: the name you type, or the page's title if that page is shared with everyone, or else **Unidentified item**. A private page's title never reaches players. **Your notes** are never shown to them either.

What you add is **Prepared**, which means only you see it. **Offer** opens it to the players and **Withdraw** takes it back. You can't lower an amount below what has been claimed already.

**Give to…** puts all or part of an entry on a player character's sheet yourself. For coins, **Split evenly** gives each character you tick the same amount. Whatever doesn't divide stays in the stash.

**Claimed** lists who took what. **Undo** takes it off the sheet and puts it back. If the row or the coins on the sheet have changed since, Undo stops and says why. Fix the sheet by hand, then press **Return to stash only**, which leaves the sheet alone.

Turn on **Ask me first** to decide each claim yourself. Requests appear under **Waiting for you**, with **Approve** and **Refuse**. A request sets nothing aside, so whoever you approve first gets it.

If the app or the computer stops halfway through a claim, the stash sorts it out the next time you open the campaign. When it can't tell whether the sheet has the item, the claim appears under **Interrupted** and stays set aside. Look at the sheet, then press **Finish** if the character has it or **Put back** if not.

#### Taking something

Players open the stash with **Party stash**, in the banner of the app or at the top of the phone page. Choose how much, and which character if you have more than one, then press **Take it**. The button reads **Claiming…** until the GM's machine has saved both the stash and your sheet. An item becomes a new row in your inventory, and coins are added to what you have. **Put back** returns something you took. If the connection drops, press the button again: the same claim never counts twice.

You need a character the GM has assigned to you. Without one you can look but not take. Unsaved changes on your sheet are saved first. If they can't be, nothing is claimed and your changes stay open. Everyone sees which player took something, but not for which character.

If an item has a page that you can open, **Open page** shows it, and so does **Open item page** on its row of your sheet.

#### Campaigns without D&D sheets

In a campaign with generic rules nothing is written to a character. The stash itself keeps who holds what, and players need a paired device to take things. Name your own coins under **Coins, separated by commas**, such as crowns or credits. If you switch the campaign to D&D 5e later, those coins stay in the stash, but a sheet has no place for them until you enter them again as pp, gp, ep, sp or cp.

### Theories

Players can keep a shared board of what they think is going on. The GM switches it on in [**Plugins**](#plugins) under **Theories**, for **Everyone** or **Players only**. It starts off. **GM only** counts as off for players.

> Update every computer that hosts this campaign. On an older version, sharing the board's page shows every pin to everyone.

There is one board for the party. Players open it from **Theories** in the sidebar. On a phone it is on **Home** and in **Known**, and in the phone browser page it is a button in the header. Any player at the table can press **Start a board**. If two people press it together, they get the same board. Everyone at the table can edit it, and the GM can read it.

- **Write a card** adds a thought of up to 280 characters. It is shown exactly as typed, without formatting or links.
- **Pin a page** adds a page that is shared with you. In the app and the phone browser page, an open page also has **Pin to theories**. A page can be pinned once.
- **Connect to…** joins two cards with a thread, which can carry a label of up to 80 characters. In the board view you can also drag from the dot on a card's edge to another card. Two cards can have one thread between them.
- **Remove** takes away a card with its threads, or a single thread. It never touches the pinned page. Anyone can remove any card they can see. **Undo** puts back the last thing you removed on this device, until you leave or the GM stops hosting.

Each card says who added it. Changes reach everyone at once, and two people can work on the board at the same time. If your connection drops, you can read the board and it takes edits again once you are back.

**List** and **Board** show the same cards. The list is what a phone or TV starts with. In the board view, drag cards to move them, drag the background to pan, and scroll or pinch to zoom. With a keyboard or a TV remote, press Enter or OK on a card to select it, use the arrows to move it, press again for its actions, and press Escape or Back to let go. The phone browser page has the list only, so cards cannot be moved there.

**What others see.** A pin only appears for people who can open its page. For everyone else the card and its threads are not there at all, and nothing says that something is missing. Pinning a page never shares it. If the GM stops sharing a page, its card disappears for the players who lost it and comes back if the page does. Written cards and their labels are visible to everybody at the table, so be careful what you type about a page that only you can open.

A board holds up to 200 cards and 400 threads, counting only the ones you can see.

**For the GM.** **Theories** in your sidebar opens the board, with or without a table running. You can read it and open the pinned pages, but not change it. A dashed card is one that some players cannot see; select it to see who can. **Delete…** moves the board to Recently deleted, where you can restore it. The sidebar button is hidden while the plugin is set to **Players only**, though the board's page stays in your campaign like any other. Switching the plugin off keeps the board for when you switch it on again. The board cannot be shared, sent to a screen or used in a scene.

## Players and devices

Players need no account. Every copy of the app makes itself a key the first time it runs and keeps it in the operating system's credential store. When someone joins your table, from the app or from the phone page, their row in **At the table** shows their device and a **Pair as new player** button (or a dropdown to attach the device to a player you already have). Pairing writes the player, with their device, into `campaign.json`, so it travels with the folder.

From then on:

- That device joins without a code. The app proves it holds the key by signing a one-time challenge; nothing secret is ever sent.
- The player's name is the one you gave, not whatever they typed.
- You can assign pages and characters to them (below).

The **Players** section of the hosting panel lists everyone with their devices. Remove a device and it needs the code again; remove a player and their assignments stop matching. A player with a second laptop simply gets paired again, to the same player. A browser keeps its key in the site's storage, so clearing site data, a private window, or a different browser on the same phone counts as a new device and needs the code once more. A browser that cannot make a key shows as a guest and cannot be paired.

## Only for some players

A shared element normally goes to everyone at the table. For a private letter, choose the recipients under **Share with** while the page is still private. Then click **Private** to share it or **Share and show** to offer it to those players straight away. Only the selected players receive the page.

Once shared, the dropdown reads **Visible to** and changes apply immediately. To remove the last recipient, make the page private or select another player first. Choose **Everyone at the table** explicitly to share with everyone. The player preview has a **Previewing as** selector so you can check each person's view.

## Your own character

In the app, players in a character’s audience can read a shared player character’s sheet. Shared NPCs show a summary. To give someone editing access, choose their paired name in the character’s **Player** field and share the page with them. Only the GM can assign characters. The [body sharing rules](#players-know) still apply.

On a phone or tablet, open your assigned character in the browser. Other characters open as summaries. Your own sheet shows class levels and subclasses, ability scores and modifiers, speed and passive Perception. Tap section headings to show or hide spells, features, proficiencies, personality and roll instructions. The spell list can appear even when you have no slots.

- **Hit points** shows your maximum separately. A dash means your current HP is unknown. Type a starting value before using **−** or **+**. Enter 0 if you’re at zero HP.
- **Resources remaining** shows how many uses you have left. Tap **−** to spend one and **+** to restore one. **Short rest** restores short-rest resources and Pact Magic slots. **Long rest** also restores long-rest resources and ordinary spell slots. Manual resources only change when you adjust them.
- **Attacks and actions** shows each weapon’s listed bonus and damage. Saving throws tell you who rolls and which DC to use. **Roll healing** shows a local result for supported dice formulas. Adjust HP and mark any spent slot yourself.
- **Spell slots used** lets you mark spent slots. You can also edit temporary HP, hit dice, death saves, inspiration, conditions, exhaustion, inventory and coins. Use the app for other sheet changes.

Each edit saves to the GM’s character file after a short pause. Wait for **Saved** before closing the page. If your connection drops, keep this tab open and press **Retry** when you’re back online. If the host already received the edit, the phone confirms it on retry. If something else on the sheet changed meanwhile, such as an item from the [party stash](#party-stash), your edits are saved on top of it. Only when you and the GM changed the same value do you have to choose. Open **Compare unsaved fields** to see both. **Use the GM’s values there, keep my other edits** settles just those, and **Discard draft and reload** drops all your unsaved changes.

## Notes

Anyone at the table can write. Choose **＋ Note** next to the search box and enter a title. The host saves the note as `elements/note/<title>.md` in the campaign folder, with the player recorded as its author. Changes save automatically after a short pause. The GM can see each note and its author in the Bible under **Notes**.

Use the **Player sharing** button to let other players open the note on their devices. Sharing starts **off** for new notes. The GM can show the note as a handout on TV either way. Turning off player sharing won't remove a handout already on screen.

The author and the GM can edit or delete the note. Before pairing, the table recognises the author by their table name. After pairing, it uses their player ID. If a name already belongs to someone at the table or to a paired player, choose another name or ask the GM to pair the device.

In a phone browser, switching notes or pairing under your current name keeps pending edits in the open tab. Return to the note to check its save status before closing or reloading the tab. After a connection failure, your next edit or **Retry** tries again using the version you started editing. If the GM has changed the same note, choose **Keep mine** only if you want to replace the host’s copy with your draft. Check with the GM first if you need both sets of edits.

Your own notes, made with **New** on the Notes view of the bible or from the Everything view, have no author and follow the usual sharing rules.

The same works from a phone or tablet joined through the web page, with no app installed.

## Phones and tablets

The Android app can join as a [display](#controlling-tvs-and-projectors) or as a player. Opening a campaign folder, hosting and running the assistant require a computer. The app always has the player view: it can’t be made a GM, though the same person can be one [on a computer or in a browser](#running-the-table-from-a-second-machine).

On a phone the app looks for tables on your Wi-Fi as soon as it opens. The first time at a table, tap it, give your name and the code, and press **Sit down**. **Skip** sits you down without the code. If the code was wrong, the app says so and asks again when you next join. After that a tap is enough. The code changes each time the GM starts hosting, and only paired players and those who typed it see the agreed [lines and veils](#safety), so ask the GM to pair your phone. The app knows a table again by the campaign’s name and system. If your table isn’t listed, use **Type the GM’s address**. **Use this device as a screen** makes the phone a display.

At the table, five tabs run along the bottom:

- **Home**: the picture the GM is showing, or the newest map, then the party’s hit points, what is new to you and where the last session stopped.
- **Character**: your sheet. Press **−** and **+** for one hit point, or tap the number to type damage, healing or temporary hit points. **Now** has your attacks, conditions, what you have left today and both rests. **Checks**, **Spells**, **Pack** and **About** have the rest. To change anything else, use **Change anything on the sheet** under **Pack** or **About**.
- **Map**: pinch to zoom, and tap a place to see what it is. Tap the map’s name for a list of its places and the other maps.
- **Known**: everything shared with you, with the search and the **New** and **Updated** filters.
- **Notes**: [your notes](#notes), and those others let you read.

**Pause** and the faces of the people at the table are at the top of every screen. Tap the faces to see who is here, write to one person or to everyone, and open the games, the party stash, the dice tray, theories, turn alerts, the theme, and lines and veils. **Leave table** is there too. The phone has no floating bubbles: a number on the faces counts unread messages and games that wait for you.

When the GM shows something while you are on another screen, a card offers it. **Look** opens it and **Not now** puts it away. When it is your turn, **You’re up** fills the screen. While you are typing it is a line at the top, so nothing moves under your fingers.

When the GM asks you to roll, a card comes up below the tabs. While you are typing it waits until the keyboard is gone. See [Rolls the GM asks for](#rolls-the-gm-asks-for).

Android’s Back goes one step at a time, from a page to its tab and then to Home. On Home it leaves the app.

Tablets have the same player view as the desktop app. There, use **Join your GM’s table** on the welcome page.

**Keep the screen on.** A phone that has gone to sleep can't show you a turn or a roll request. To keep it awake while you sit at a table, switch on **Keep the screen on at the table** in the Android app. On a phone, tap the faces at the top and scroll down to it. On a tablet, it is under the gear beside **Leave table**. It is off until you do, because it uses more battery over a long evening; the phone remembers your choice. Even when it is on, the screen may sleep once you leave, while another app is in front, or when the GM's table has been out of reach for five minutes. A web page can't do this: in a phone's browser, set a longer screen timeout in the phone's own settings, or use the Android app.

To install the app, open the [download page](https://serwidlick.github.io/campaign-forge/), download the arm64 APK and open it on a compatible device. Allow installation from that source and local network access when Android asks. To update, install the new APK over the existing app.

For anyone without the app, the hosting panel also shows a QR code and a web address. Anyone on the same Wi-Fi can scan it or type it into a browser and join with their name and the code, with nothing installed. The page makes itself a key like the app does, so you can pair the browser with a player; after that it joins with the name alone, receives that player's private pages, and shows as them in the hosting panel. The table keeps the same port from one evening to the next so the browser is recognised again. The page shows the shared elements with their pictures, opens maps with their shared pins, opens PDFs, follows Show to players, and leaves when the GM ends the table. Everything on it is read-only except your own notes and your own character. Notes work as in the app: **＋ Note** above the list asks for a title, and your own notes open with an editable title and body, a sharing switch and a Delete button. For your character, once the GM has paired the browser with you and handed you a character, opening it shows your [character sheet and play controls](#your-own-character). Open a character the GM has not handed to you and it stays a read-only summary.

On the web page, when it is your character's turn in a shared encounter, or nearly, a [banner](encounters.md#turn-alerts) says so on every page and the phone buzzes. The bell at the top opens **Turn alerts**, where you can turn off the alerts, or all buzzing, on that device. A phone that has gone to sleep shows and buzzes nothing until you wake it. Android buzzes after your first touch on the page. iPhone browsers cannot buzz, so they show the banner only.

## Running the table from a second machine

The files can live on one machine while you run the session from another: a desktop upstairs holds the campaign and hosts, and you sit downstairs with a laptop that has the whole GM view, not the player one. Nothing is copied; the laptop reads and writes the desktop's files over the table, and the desktop's own window follows every change within a second, the same way it follows a player editing their sheet.

1. Host on the machine that has the files and keep it hosting.
2. Join from the laptop like a player: find the table, give your name and the code, **Sit down**.
3. On the hosting machine, pair the laptop's row with **Pair as new player** (yourself, under your own name).
4. In the **Players** section, press **Make GM** on that player. It isn’t offered while the phone app is all they have paired. If they also have a phone in the app, it stays in the player view.

The laptop switches to the GM view on the spot, with a strip across the top naming the hosting machine. From then on it joins straight into the GM view with no code. Everything works as it does on the host: editing, creating and deleting elements, sharing and audiences, Show to players, pairing devices, the assistant with its saved conversations, importing pictures and PDFs from the laptop's own disk, the player preview. Opening or creating a campaign, starting and stopping the table and making a [ZIP backup](your-files.md#backups-and-cloud-drives) stay on the hosting machine. **Leave table** at the top of the sidebar takes the laptop back to its own campaigns.

**Revoke GM** drops the laptop back to the player view immediately, connected or not. If the hosting machine stops hosting or goes to sleep, the laptop's strip says the connection was lost and edits wait until it is back; the usual version check keeps a late save from overwriting a newer one.

[Captured lines](sessions-and-journals.md#capture-a-line-during-play) wait too, in the laptop's memory: the **Capture** button shows how many are **waiting for the host**, and they are sent in order when it is back. If the table closes or your GM access ends first, they stay at the bottom of the window with **Copy all**, and are sent only if you rejoin the same campaign as a GM. If the hosting computer runs an older version, the app asks you to update it.

### From a browser, with nothing installed

The laptop does not need the app. The hosting panel's **Phones and tablets** section shows the table's web address. First pair the laptop's browser like any phone: open that address, give your name and the code, **Sit down**, and on the hosting machine pair its row and press **Make GM**. Then add `gm` to the address (for example `http://forge.local/gm`) and open it in the same browser. It is the same GM view as the app, served by the hosting machine, and it connects on its own: the browser's key is the proof, so there is no name or code to type.

Nobody else gets in. The GM page seats only a browser that is paired with a player marked GM; any other device, code or not, is turned away with a note saying what the GM would have to do. Players use the main page, which is the player view. If you press **Revoke GM** while the laptop is on the GM page, it is sent back to that note at once.

The browser is one device, whichever of the two pages it opens: pairing it on the phone page pairs it for the GM page too, and it stays paired as long as the site's storage is kept (a private window or cleared site data counts as a new device). Two things differ from the app. The assistant's API key is kept by that browser tab only, not in the operating system's credential store: closing the tab forgets it, and you enter it again next time. Use a browser you control on a trusted network and check the [connection settings](#secure-table-connections) before entering a key. And building elements from a book with the PDF import runs in the app on the hosting machine; attaching a PDF to a document, pictures and map images from the laptop's disk all work from the browser.

A GM device sees and changes everything, like your own window, so only make players you trust with the whole campaign a GM. The same six-digit code and same-network rules apply as for everyone else.

## Showing something to everyone

While hosting, choose **Show to players** on an element. Players who can see it get a prompt with **Look** and **Not now**. On a private page, check the recipients before pressing **Share and show**. This also shares the page.

The active page is marked **Showing**. Choose **Stop showing** in the hosting panel to end the offer. Players who join while the offer is active can see it if they are in the audience. Showing the same page again renews the offer.

## Across devices

Windows, macOS and Linux can share a table. Use the [address shown by the host](#secure-table-connections). Allow local-network access when prompted on the devices involved.

If discovery fails, try the address directly. Guest or corporate Wi-Fi with client isolation can prevent devices reaching each other even with the correct address.
