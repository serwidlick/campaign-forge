# Timeline and calendar

## Your own calendar

Most settings do not run on the Gregorian calendar, so Campaign Forge lets you define one. Open **Timeline** in the sidebar and press the calendar button to edit it:

- **Months**, each with a name and a number of days. Add, remove and reorder them.
- **Weekdays**, any number, and which weekday the first day of year one falls on.
- **Eras**, each with a name, an abbreviation shown after the year, and the year it starts.
- **Today in the world**: the current in-world date. The timeline marks it and says how far away everything else is. Move it forward as the campaign advances, here or with [Move date](#moving-the-date). **Advance day** in **Now playing** changes only the running Show.

Every year has the same length. There are no leap years, which keeps date arithmetic exact and matches how most fantasy calendars are written.

If a change would invalidate an event start or end date, a session or a journal date, the editor pauses saving and lists the affected entries. Adjust the month, choose **Cancel edit**, or open a listed entry to discard the pending change and correct its date before trying again.

The calendar is stored in `campaign.json`, so it travels with the folder.

## In-world dates

Events, sessions and journal entries each have a date picker that uses your months and eras. An event can also have an end date, which the timeline shows as a span.

## The timeline

**Timeline** in the sidebar lists everything with an in-world date, grouped by month, with a marker at today. Click anything to open it. Ctrl+click opens it beside the current element, like everywhere else.

## Moving the date

Press **Move date** at the top of the timeline when time passes. Choose **1 day**, **7 days**, another number of days or a date. The dialog shows the new date and how many faction clocks and events it will bring up.

Moving the date changes only the date. Everything it brings up waits in the **World review**, which opens beside the timeline, and nothing happens until you decide:

- **A clock** proposes the segments that fell due. **Approve** fills them and adds one private event to the timeline. Choose **Edit first** to change the number of segments or the event's name, date or text. **Skip** lets the days pass without progress.
- **An event** that began since the last review is already on the timeline. **Keep** leaves it as written, **Open** shows its page and **Reschedule** moves it. An end date moves with the start.
- **Tick by hand** lists clocks without an interval, in case you want to move one along too.

Close the review whenever you like. The timeline shows **Review 4 changes** until the last one is decided, also after a restart and when you changed the date in the calendar settings instead. The first **Move date** starts from the date you leave, so old events in an existing campaign do not come up. An event without a whole, valid date never does.

If you go back in time, only the date changes. A clock already counted through a later date waits until the campaign passes that date again, so no week counts twice.

If the app stops while an approval is being saved, the review offers **Finish recording**. This writes the missing event without filling the clock again. If another GM or program changed the same clock first, nothing is applied and the review shows its latest state.

Players at an open table see the new date at once, before you finish the review. They never see clocks or the review. A GM who [joins from another computer](playing-at-the-table.md) can use both when the host runs a version that has them.

## Faction clocks

A clock tracks what a faction is working towards. Open a faction and choose **Add clock** above its notes. Give it a name and 4, 6, 8, 12 or your own number of segments, up to 99.

- **Every … days** makes the clock propose a segment each time that many days pass. It starts counting from the campaign date, so set one first. Leave it empty to tick the clock by hand.
- **When it fills** is the outcome. It becomes the name of the event that records it.
- **−** and **+** correct the clock at once and add nothing to the timeline. When **+** fills it, you can choose **Record on timeline**.
- **Count again from today** forgets the days counted so far. Use it after moving the date back on purpose.

A full clock stops until you choose **Reset**. It never changes another page or clock, and earlier events stay. If you delete the faction, its clocks wait in case you restore it. After you delete it for good, the review lists them under **Missing faction**, where you can remove them.

Events from clocks are ordinary private events. If you share one, players see its name and date, so check that the name gives nothing away. What happened stays private because the page has an empty [Players know](your-files.md#players-know) section.

## Events

An **Event** is something that happened or will happen in the world: a battle, a coronation, an eclipse. It has a start date, an optional end date and a body. Share one and players see it with its dates.

Select a dated event in a scene’s [World date](playing-at-the-table.md#track-progress-dates-and-dice) layer to show its name and the days remaining or elapsed. The event page can stay private. Check the name for spoilers before showing the scene.
