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

## Showing play on the timeline

Sessions and journal entries with an in-world date, and events, all appear on the [timeline](timeline-and-calendar.md).
