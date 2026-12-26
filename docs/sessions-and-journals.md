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

In [Scenes → Queue](playing-at-the-table.md#run-a-session), link a playlist cue to a session and an optional beat. If an older session needs permanent links, choose **Save missing beat IDs** before selecting a beat. A failed save leaves the cue unlinked. Deleting a linked beat leaves the cue available to repair.

Beats stay private when a session is shared. Players can see the session number, date, status and [player-facing part of the body](playing-at-the-table.md#players-know).

## Journals

A journal entry is a dated note. It belongs to the campaign as a whole, to an arc, or to one session; pick which in its **Belongs to** dropdown. It can also carry an in-world date, in which case it appears on the timeline.

Ways to write one:

- **Journal** in the sidebar lists every entry newest first, grouped by month, with filters for campaign, arc and session entries. **Entry** writes a new one for today.
- Every arc and session ends with a Journal section and a **New entry** button that attaches the entry there.

Entries are ordinary elements, so they take @-links, pictures and sharing like anything else. You can share an entry with the group as a recap. The [export plan](plans/campaign-and-handout-exports.md) covers proposed printable recaps and arc collections.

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

## Showing play on the timeline

Sessions and journal entries with an in-world date, and events, all appear on the [timeline](timeline-and-calendar.md).
