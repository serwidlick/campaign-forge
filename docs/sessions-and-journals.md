# Arcs, sessions and journals

Play is organised in three levels: the **campaign** contains **arcs**, arcs contain **sessions**, and **journal** entries can hang off any of the three.

## Arcs

An arc is a chapter of the campaign: the thing the party is caught up in for a stretch of sessions. It has a status, active or complete, a body for the plan, and a list of its sessions. At the bottom, a **Journal** section lists the entries written about the arc, with a button to write a new one.

## Sessions

A session is one evening at the table. Its panel holds:

- **Arc**: which arc it belongs to.
- **Number**: the session's number in the campaign. New sessions take the next free number.
- **Date**: the real-world day you play.
- **Status**: planned or played.
- **In-world date**: when it happens in your calendar, so it appears on the timeline.
- **Beats**: the ordered plan for the evening. Add beats, reorder them, mark one as the **main encounter** and one as the **cliffhanger**, tick them off as they happen. Create an [encounter](encounters.md) first, then pick it in the beat’s **No linked encounter** menu. Choose **Open encounter** to run it, or Ctrl+click to open it beside the session. The link follows renames and is independent of the main encounter marker.

The body is for anything else: the recap you read out, notes, loot, what changed. After you keep an [improvised NPC](world-bible.md#improvising-an-npc), **Add to session** links them under **Notes** here.

If the campaign has [secrets](world-bible.md#secrets), the panel ends with **Secrets learned**: what came out in this session, and a menu to record another discovery in it.

In [Scenes → Queue](playing-at-the-table.md#run-a-session), link a playlist cue to a session and an optional beat. If an older session needs permanent links, choose **Save missing beat IDs** before selecting a beat. A failed save leaves the cue unlinked. Deleting a linked beat leaves the cue available to repair.

Beats stay private when a session is shared. Players can see the session number, date, status and [player-facing part of the body](playing-at-the-table.md#players-know).

## Journals

A journal entry is a dated note. It belongs to the campaign as a whole, to an arc, or to one session; pick which in its **Belongs to** dropdown. It can also carry an in-world date, in which case it appears on the timeline.

Ways to write one:

- **Journal** in the sidebar lists every entry newest first, grouped by month, with filters for campaign, arc and session entries. **Entry** writes a new one for today.
- Every arc and session ends with a Journal section and a **New entry** button that attaches the entry there.

Entries are ordinary elements, so they take @-links, pictures and sharing like anything else. You can share an entry with the group as a recap. The [export plan](plans/campaign-and-handout-exports.md) covers proposed printable recaps and arc collections.

## Capture a line during play

When something comes up at the table, press **Ctrl+J** (Cmd+J on a Mac), type one line and press **Enter**. The box opens over whatever you are doing, so the map or page behind it stays as it was. It stays open for the next line. **Escape** closes it and puts you back where you were typing; a line you had not entered is there the next time. The **Capture** button at the bottom of the window does the same, and **Now playing** has one of its own. Use the button when the shortcut does nothing, for instance after clicking inside a PDF. Other dialogs have to be closed first.

A line can hold 2,000 characters. Pasted text becomes one line. The box says **Saved** once the line is in the campaign's [captures folder](your-files.md#captures).

If a line cannot be saved, it is listed in the box under **Not saved yet**, and the number stays next to the button. Those lines exist only in that window. **Retry** tries again and **Copy all** puts them on the clipboard. The app asks before you close the window or the campaign, or install an update, while any are left, but a crash loses them. A GM [working from a second machine](playing-at-the-table.md#running-the-table-from-a-second-machine) can keep capturing while the host is out of reach; the lines are sent when it is back.

Players never see captures. The box is not there in the player preview, on players' devices, on a TV or in the Android app.

### Sort captured lines

**Captures** in the sidebar lists the lines still waiting, oldest first, with their number on the button. For each one:

- **Add to page** puts it under a **Captured** heading on a page you pick. The session you played that day is suggested first.
- **New page** makes a page of any kind and puts the line on it.
- **Add to journal** starts a journal entry for that day's session, or for the campaign. Tick several lines to put them in one entry together.
- **Edit** changes the text, **Discard** settles the line without putting it anywhere, and **Copy** copies it.

A line goes above the page's **Players know** section, never into it. If a page has no such section and is shared, or is a player's own note, its readers would see the line. The app then names them and adds the line only if you agree. If it cannot tell where the player section begins, it asks you to edit the page yourself.

Sorted lines move to the **Sorted** list at the bottom and stay in the file. **Put back** makes one wait again; the page it went to keeps its copy. While the hosting computer is out of reach you can read the list but not sort it.

## Playing solo

If you play without a group, open **Journal** and turn on **Solo play** at the top of the list. The switch belongs to the campaign, which from then on opens on its journal with the newest entry in view. **Continue & host** still opens the table. If you have not written today, **Start today’s entry** makes the page; opening the campaign never does. Turn the switch off at any time. Your pages stay as they are.

An **Oracle** panel sits beside the entry while the Journal is open. Hide or show it with **Oracle** beside **Improvise NPC**.

- **Ask** answers yes or no. Type a question if you like, choose **Unlikely**, **Even** or **Likely**, and press Enter. With the built-in tables some kind of yes comes up 40%, 50% or 60% of the time.
- **Prompt me** rolls two words, such as “Conceal · Debt”, for when a yes or no is not enough.
- **Roll a table** rolls any [random table](world-bible.md#random-tables) in the campaign, with the ones you used last at the top.
- **Improvise NPC** opens the [same panel](world-bible.md#improvising-an-npc) as elsewhere, under the Oracle so you can see both. Once you keep someone, the Oracle offers a link to their page.

Nothing is written until you press **Add to entry**, so you decide which answers count. The panel remembers the last ten until you close the campaign; press one under **Earlier** to bring it back.

**Add to entry** puts the answer in the entry on screen as a quote, below the paragraph your cursor was last in, or at the end. It counts as typing: it is saved along with your text, and one undo removes it. If the cursor is under **Players know**, the answer goes above that heading instead. If the app cannot tell which part of the entry players can read, it adds nothing, so use **Copy** and check the headings in Preview. An entry without a **Players know** section is shared whole, answers included; the panel says when the open entry is shared.

To change the odds or the words, open **Choose oracle tables…** and pick a table for each part, or press **Copy the starter oracles into this campaign** to get five tables you can edit. If a chosen table is missing or has nothing to roll, the panel says so and uses the built-in one. The Oracle needs no network and no assistant.

## Prep next session

**Prep next session** gathers what you need for the next evening on one page. Open it from the top of the **Everything** view, or from a planned session's panel, which picks that session as the next one. The page follows fixed rules over your own files and does not use the assistant. It changes nothing unless you carry a beat over, set a quest's status or add a session.

At the top are the two sessions it is about. The **last session** is the played one with the highest number, or the latest date if none has a number. The **next session** is the planned one with the lowest number above that, or else the earliest date from today onwards. Pick another in either menu; your choice lasts until you close the page.

- **Last time** shows every journal entry that belongs to the last session, newest first and in full. Without one, it shows the session's own page. Pictures are marked, not shown; open the entry to see how it is written.
- **Waiting captures** are the lines you [captured](#capture-a-line-during-play) and have not sorted yet, from any day.
- **Unfinished beats** are the last session's beats you have not ticked off. [Carry them over](#carry-a-beat-over) from here.
- **Open quests** are all quests that are not complete or dropped. Those linked from either session, their journal entries or their arcs come first, with the pages that link to them. [Set a quest's status](#quest-status) from here.
- **Characters likely** lists NPCs with the reasons they may appear: they are in an encounter on an unfinished beat of either session, or linked from the next session, the last session, its journal entries, an open quest that recent play links to, or the next session's arc.
- **Planned for next time** shows the next session's beats. With no session planned, **New session** adds one to the last session's arc and opens it. Choose **Prep next session** in its panel to come back.

Only links and encounters count. A name typed into a beat finds nobody, so type **@** in the next session's notes to link the people you expect.

Click the name of a session, journal entry, encounter, quest or character to open it in place of the page, or Ctrl+click to open it beside the page and keep both in view. Beats have no page of their own; open their session to change them. Players never see this page.

### Carry a beat over

Choose **Carry over** beside an unfinished beat to add a copy to the end of the next session's beats, with its title, notes and encounter. The original stays in the last session, still unfinished, so scene cues linked to it keep working. A session has one main encounter and one cliffhanger; if the next one already has them, the copy becomes an ordinary beat.

The copy is of the beat as it is now, including anything you have just typed. The sessions can be open beside the page while you do this. If someone else changed the next session, the copy is added to their version.

Once the next session has a beat with the same title and encounter, the button is replaced by **Already in #13**. Notes count too if the beat has no title, or if the last session has another beat with that title and encounter. If you rename the copy, you can carry the beat over again. If the app could not confirm that a copy was saved, try again: it checks first and never adds the same copy twice.

A beat is not carried over if it has been ticked off or deleted in the meantime, if the next session has been played or deleted, or if either session has changes that could not be saved. The page says which. A GM who joined from another computer can carry beats over while connected to the host.

Beats are never sent to players. Carrying one over to a shared session shows them nothing new, and the session is not marked as changed for them.

## Quest status

A quest can be **Active**, **Complete** or **Dropped**. Use Dropped for one the party abandoned or failed. Set it at the top of the quest's page or beside the quest under **Open quests** on the [prep page](#prep-next-session). **Not set** removes the status, and counts as open like Active.

If the file holds another word, such as `played` from a session you turned into a quest, the page shows it as written. The quest counts as open and the word stays until you choose a status.

The rest of the quest is left as it is, including anything you are typing on its page. If another GM set a different status first, yours is not saved; the page shows theirs, and you can choose again.

Players never receive the status, even when the quest is shared, and setting it does not mark the page as changed for them or alter a screen. An arc has its own public status with two of the same words: a quest marked active or complete that you turn into an arc shows players that word once the page is shared.

**Update every computer that hosts this campaign before you host again. Older versions can send quest status to players.** The app says so the first time you set a status in a campaign. If you joined as a GM from another computer, the buttons appear only when the host is new enough to keep the status private, and work only while you are connected to it.

## Loose ends

**Loose ends** lists pages that play may have left behind: quests nobody has touched lately, NPCs who turned up once, and pages nothing points to. Open it from the top of the **Everything** view. It follows fixed rules over your own files, does not use the assistant, and never changes or deletes a page.

Only links count. A page is mentioned in a session when it is linked with **@**, in either direction, with something that records that session:

- the session's own page
- a journal entry that belongs to the session
- a campaign or arc journal entry with a date, which goes to the latest session played on or before that date
- an encounter on one of its beats, once the beat is ticked off or the fight is running or done. Everyone in that fight is mentioned too.

A name typed as plain text is missed. So is a link in a session you have not marked **Played**.

The page counts sessions, not days, so a group that meets monthly does not see everything go stale. The last 3 played sessions are recent. Choose any number from 1 to 10 at the top of the page.

- **Quiet quests** are quests no recent session mentions. Quests marked [complete or dropped](#quest-status), and quests made on or after the date of the oldest recent session, are left out.
- **Seen once** lists NPCs mentioned in exactly one session, before the recent ones. Player characters, factions and locations are not checked.
- **Nothing links here** lists pages that no other page links to or names in its [relations](your-files.md#relations), and that no arc, journal, beat, encounter, map pin, territory, [faction clock](timeline-and-calendar.md#moving-the-date), [scene](playing-at-the-table.md#prepare-and-switch-scenes) or [party stash](playing-at-the-table.md#party-stash) uses, and that is not a way to find a [secret](world-bible.md#secrets). The stash counts only while its plugin is on. Arcs, sessions, journal entries, notes, random tables, secrets, the theory board, player characters and events with an in-world date are left out. If the page says scenes are not checked, the computer hosting your campaign needs a newer version of the app.

The first two lists start once you have played as many sessions as you chose. Sessions are ordered by number. One without a number goes by its date, and one with neither is left out; the page tells you how many.

Under a quiet quest or an NPC seen once, **Search notes for this name** finds pages that have the name in their text without a link. Open one and link the name to have it counted. The search does not read beats.

**Dismiss** takes a result off its list, with **Undo** beside it. Everything you dismiss is kept under **Dismissed** at the bottom, where **Restore** brings it back. A quest or NPC also comes back by itself if a later session mentions it and it then meets the rule again. A page nothing links to stays dismissed until you restore it.

Click a name to open the page in place of the list, or Ctrl+click to open it beside the list and keep both in view. Players never see this page or what you dismiss. Your choices are saved in [`campaign.json`](your-files.md#campaign-settings).

## Showing play on the timeline

Sessions and journal entries with an in-world date, and events, all appear on the [timeline](timeline-and-calendar.md).
