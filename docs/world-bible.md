# The world bible

Everything in a campaign is an **element**: one Markdown file with a name, tags, a kind, a few kind-specific fields and a body you write freely.

## Kinds

| Family   | Kinds                                                      |
| -------- | ---------------------------------------------------------- |
| Play     | Arc, Session, Journal entry, Encounter, Note, Random table |
| People   | Character, Creature                                        |
| Factions | Faction                                                    |
| Places   | Location, Map                                              |
| Things   | Item, Document                                             |
| Story    | Quest, Event, Lore, Secret                                 |

Most kinds are just a body. A [random table](#random-tables) adds a **Roll** panel. Sessions, arcs, encounters, maps, events, journal entries and documents add a panel of fields above the body; those are covered on their own pages. A **note** is the plainest kind of all: a title and a body, for anything that does not belong anywhere else. Players at the table can write notes too; those land in your folder like any other element, marked with who wrote them (see [Playing at the table](playing-at-the-table.md#notes)).

If your players keep a [theory board](playing-at-the-table.md#theories), it appears under Play as **Theories**. Only players can start one, so it is not among the kinds you can create.

## Creating, naming, tagging, deleting

- **New** in the list column creates an element of the kind you are looking at. On the Everything view it asks which kind first.
- The name is the big title at the top of the editor. Change it any time; links keep working because they point at the element's id, not its name.
- Tags are a comma-separated line under the name. [Search](#finding-things) covers names, tags and notes.
- The small kind label above the name is a dropdown: pick another kind and the element becomes one, keeping its id, name, tags, body and every field. On disk the file's `type` is rewritten and the file moves to that kind's folder, so links to it keep working. Moving a file between folders by hand does not do this; the app reads the kind from the `type` line, not the folder.
- The red bin button in the header deletes the element: click it once and it asks in place, click **Delete** to confirm or anywhere else to keep it. The file is not destroyed: it moves to a `.trash` folder inside the campaign, and **Recently deleted** at the bottom of the kinds column lists everything there for 30 days. **Restore** puts an element back exactly as it was, with the same id, so sessions and other elements that linked to it find it again; the bin beside it removes the file for good. Anything older than 30 days is removed the next time the campaign opens.

Everything saves itself a moment after you stop typing. The small word next to the bin says Saved, Unsaved or Saving.

## Writing

The body is a rich-text editor that reads and writes Markdown. Headings, lists, bold, italics, quotes, code and links all round-trip to the file, so you can also edit the file in any text editor and the app picks the change up.

Pages containing Markdown tables, images, task lists, reference definitions or HTML open as **Markdown source**, and so does **Edit as text** on a random table. Links with spaces in the destination and code blocks containing nested fences also use this mode. Edit the text directly to keep those parts intact.

Source mode also preserves escapes such as `\- combat` and `\## Players know`, character references such as `&#35;` and `&num;`, and indented, tab-separated or underlined headings. This keeps a literal example from turning into a sharing heading when you edit another paragraph.

To link a page in source mode, put the caret where the link should go and press **Insert page link** above the text. Type part of the name, pick the page with the arrow keys and press Enter. Ctrl+Z takes the link out again. If a link at the caret would break a heading, a table or a code block, it goes to the nearest place that keeps the page intact. A link added from the GM’s part never lands in the players’ section.

The following shortcuts apply to the rich editor.

- Type **@** and start typing a name to link another element. The link is stored as `[Name](cf://element/<id>)`.
- Ctrl+click a link to open it beside the current element, Alt+click to open it here.
- Under the body, **Links to** lists what this element mentions and **Linked from** lists what mentions it. Both update as you type.

### Relations

Under the text, **Relations** says how two pages are connected: _sister of_, _owes money to_, _secretly serves_. Every kind of page has it, and it works in any game system.

1. Choose **Add relation**.
2. Pick a suggested relation or type your own, then choose the page.
3. Say how it reads from the other page, or leave that empty. Ivel is the _sister of_ Dara; Dara is the _brother of_ Ivel. The form shows both sentences.
4. Choose **Save**.

You write a relation once and both pages show it. On the other page it says which page it comes from, with **Edit there** to change it. Labels are one line of up to 80 characters.

A new relation is private. **Players can see this** shares both wordings with players who can already open both pages; it never shares a page. If something holds a shared relation back, such as a private page at the other end, the row says so. Changing the page or the wording makes the relation private again until you tick the box for the new words. [What players see](playing-at-the-table.md#shared-relations) has the details.

Relations follow a page's id, so renaming a page or changing its kind keeps them. When a page is in **Recently deleted**, its relations stay and work again if you restore it. Once it is gone for good they read **Missing page** until you remove them.

**Before you add the first one, update every computer that hosts this campaign, and do so before you host again. Older versions can send private relations to players.** If you run the table from a second machine, the hosting machine needs the update before you can add relations.

If you and another GM change the same page at once, **Keep mine** keeps the relations you both added.

### Players know

A recognised `## Players know` heading limits how much of the **body** goes to players. Without one, the whole body can be shared. Check the [sharing rules](playing-at-the-table.md#players-know) and preview the page, including any picture, map or PDF.

## Templates

A new element starts from a template for its kind: a body skeleton of headings such as Appearance, Personality and Backstory for a character, or Hook, Objectives, Complications and Rewards for a quest. If the template includes a **Players know** section, put the text for the party there. Removing that heading can expose the rest of the body when you share.

## Random tables

Use a **Random table**, under Play, for rumours, encounters, names or loot. Fill in the rows, or write a Markdown table on the page, and press **Roll** above it. The panel shows what came up, marks the row and keeps your last ten results until you leave the page. **Copy** puts the latest result on the clipboard as Markdown, ready to paste into your notes. Rolling uses the text on screen, never changes the page and needs no network.

```markdown
| d6  | Rumour                                                       |
| --- | ------------------------------------------------------------ |
| 1-3 | Boats come back with `2d6` fewer crates than they left with. |
| 4-5 | The harbourmaster is paying for silence.                     |
| 6   | [Dockside encounters](cf://element/<id>)                     |
```

The heading of the first column says how to roll.

| First heading       | First column                   | How a row is chosen                  |
| ------------------- | ------------------------------ | ------------------------------------ |
| Dice: `d6`, `2d6+1` | A number or range: `4`, `4-5`  | The row covering the total           |
| `Weight`            | A whole number from 0 to 1,000 | In proportion to weight, never for 0 |
| Anything else       | Part of the result             | Every row is equally likely          |

- Roll 1 to 20 dice with 2 to 1,000 sides, plus or minus a number. On a `d100`, `00` means 100. `d66` tables are not supported yet.
- The other columns are the result. Dice between backticks, such as `2d6` in the example, are rolled too.
- A link to another random table always rolls on that table as well, and the panel shows both steps. Links to other kinds of page are just links. One press stops after five levels or 20 rolls, so a table can safely lead back to itself.
- Only the first table on the page is rolled. Tables inside lists and quotes do not count.
- **Check this table** lists rows that cannot be read, numbers no row covers and rows that overlap. If a number without a row comes up, the panel says so. Write `\|` for a vertical line inside a cell.

### Editing the rows

A random table opens with its rows in a grid. Type in a cell, add a row at the end, or use the buttons beside a row to move or remove it. **Undo** takes back the last change made in the grid. A roll marks its row here, and the mark follows the row when you move it.

- **Fill ranges evenly** shares the totals of the dice between the rows in order. Rows at the top take any left over. With several dice, equal ranges are not equally likely: totals in the middle come up more often.
- Cells hold Markdown, so `**bold**`, links and dice between backticks work. Type `|` as it is; the app writes `\|` in the file. **Insert page link** links a page from the cell you were last in.
- Only the rows you change are rewritten. Notes, other tables and the **Players know** section stay as they are.
- **Edit as text** shows the whole page as Markdown. Use it for the headings, such as changing `d6` to `d8`, for the rest of the page, and for a row with too many cells. If the app cannot match a table to its lines exactly, only the text is offered.

### Rolling from another page

Once a campaign has a random table, every other kind of page has **Roll on…** at the bottom. Choose a table and press **Roll** to see the result without leaving the page. It rolls the table as last saved. Nothing is written until you press **Insert into page**, which adds the result as a list item below the paragraph, list or table the caret is in. If you have not clicked in the text yet, it goes at the end of your own notes, above **Players know**. With the caret under **Players know**, the result goes there and the app says so. **Copy** puts it on the clipboard instead. A result with a picture cannot be inserted into a page that opens in the rich editor, so copy it.

### Sharing a random table

A new random table has an empty **Players know** section, so sharing the page shows players its name and tags but none of its rows. Players have no **Roll** button.

## Improvising an NPC

When the players talk to someone you never planned, press **Improvise NPC** beside **Preview**. A small panel rolls a name, a want and a quirk over whatever page is open. It needs no network and no assistant, and players never see it.

- Reroll or edit any line on its own. **New NPC** rolls all three again, and **Previous** steps back through the last ten.
- Nothing is saved until you press **Keep**, which writes an ordinary private NPC page with the want and quirk under **At a glance**. The page you were on stays open. Use **Open** or **Open beside** to go to the new one.
- **Add to session** puts a link to the kept NPC at the end of the session’s **Notes**. It suggests the session on screen, or else the one with the highest number, and you can pick another.
- Closing the panel keeps its NPCs until you close the campaign. Ones you did not keep are then gone.

If saving is interrupted, the panel keeps the text and offers **Retry saving**, which finishes the same page. Do this before closing the campaign.

The words come from short lists built into the app. To use your own, open **Choose tables…** and pick a [random table](#random-tables) for each line, or press **Copy the starter lists into this campaign** to get three tables you can edit. For a first and family name, make a table whose row links to two others. If a chosen table is missing or has nothing to roll, the panel says so and uses the built-in list until the table is back.

## Creating a character

In a D&D 5e campaign, naming a new character offers three ways to start:

- **NPC** makes a person in the world with a light sheet, for someone the players meet rather than play.
- **Character sheet** makes a blank player sheet to fill in by hand.
- **Charactermancer** builds a player character step by step: species, class and level (with the subclass once the class would have one, and any other classes a character already multiclassed into, each with its own level and subclass), background, ability scores (standard array, point buy, 4d6-drop-lowest rolls, or typed in, with species bonuses added and any flexible bonus points placed), skills (what species and background grant is already ticked; you pick the class's choices, any the background leaves open, and expertise for rogues and bards), then name, alignment, hit points (the book's maximum, editable) and personality. The review page shows the finished sheet and lists anything still to choose; nothing is written to disk until you press **Create character**. Saving throws, speed, senses, languages, species traits and spell slots are filled in from the picks. Equipment, class features and spells known are left for the sheet.

In another game's campaign, a new character is just named and opened.

## Character sheets

In a D&D 5e campaign, each character has a sheet above its notes. Set the role to player character or NPC. For a PC, choose the [player who can edit it at the table](playing-at-the-table.md#your-own-character).

Enter the starting class, level and subclass first. Use **Add a class** to multiclass. Each class has its own level and subclass. Raise the level of the class that advances. For example, Druid 2 (Circle of the Moon) / Barbarian 1 is level 3 for proficiency, with two levels of Druid spellcasting.

You can use the class, species and background suggestions or type a homebrew choice. The sheet shows what each pick grants. Choosing a starting class suggests saving throws. Species and background choices can add skills. Class skill choices have a dot next to them. Click a skill once for proficiency, twice for expertise. The sheet calculates modifiers, initiative, proficiency and passive Perception from the entered scores and choices.

For a new build, choosing a species applies fixed bonuses. Use the plus and minus controls to allocate any remaining points. **Imported final scores** already include bonuses. Changing species leaves those scores alone. If you entered unadjusted scores, choose **Use as base scores** to enable species adjustments again.

Record current, maximum and temporary hit points separately. A blank current value stays unknown on the sheet, Home and in a new encounter. Enter a starting value before applying healing or damage in an encounter. Zero counts as a known value.

Below the stats, expand the parts of the sheet you need.

- **Proficiencies** records armour and shields, weapons and tools separately. Enter one per line. Equipment belongs in **Inventory and coin**.
- **Resources** shows remaining uses over the maximum. Choose **Spend** or **Restore** to change one use. New trackers use manual recovery. Choose a recovery rule on each tracker before using the rest buttons. A long rest restores both short-rest and long-rest resources. Restoring resources leaves spell slots alone.
- **Features and traits** holds abilities and their sources. **Personality** holds traits, ideals, bonds and flaws. Track inspiration, death saves, hit dice, exhaustion and conditions on the sheet too.
- **Spellcasting** has a spell list even for a character with no slots. Preparation can be yes, no or unknown. Choose a casting ability to calculate spell attacks and save DCs. The shared slot pool follows casting classes, while Pact Magic has its own pool. A dash means a slot level was unreported. A zero is an explicit count. Changing a maximum by hand switches to manual slots. If a class edit would erase spent slots, the sheet keeps the old pool. Review the used counts before choosing **Recalculate from classes**.

### What to roll

Expand **What to roll** for ability checks, saving throws, initiative, death saves, skills and attacks. Each line gives a physical dice instruction, such as `1d20 + 2 (prof) + 3 (dex)` for Stealth. The guide opens automatically for players.

**Attacks** separates generic examples from named attacks. Choose **Total** to use a written to-hit bonus exactly. Choose **Extra** to add a bonus to proficiency and the selected kind’s ability. For example, a crossbow with a written +3 uses +3 even if the generic ranged example gives +4. Damage stays as entered. Link a spell or item to an attack to keep track of its source. For Shillelagh, choose a casting ability and a staff or club from inventory, then add a separate attack. If the casting modifier later changes, check the damage text.

Use **Actions and spells** for a target save, direct effect or information. For a saving throw, choose the target’s ability and enter the DC or leave it blank to use the spell save DC. For direct healing, enter a formula such as `1d4+3`. **Roll healing** shows a private result without changing HP or slots. You can always read the formula and roll physical dice. To repair an old attack, choose **Convert to action**, review the proposed fields, then select **Replace attack** or **Cancel**.

The `sheet` field lives in the character file’s frontmatter. For a PDF, choose **PDF or text** from the **Import** menu, then **5e character sheet** to review the character before saving.

## Creature stat blocks

In a D&D 5e campaign every creature has a stat block above its body: size, type, alignment and challenge rating (XP and proficiency bonus follow), armour class and hit points with their notes and formula, speed, the six ability scores with modifiers, then saving throws, skills, damage vulnerabilities, resistances and immunities, condition immunities, senses and languages as text lines, and lists of traits, actions, bonus actions, reactions and legendary actions, each a name and a sentence or two. Players who are shown a shared creature see it laid out like a printed stat block.

## Secrets

A **secret** is something the party can find out. The page has your own name and notes, the pages it can be learned from, and a record of who has learned it. Players see nothing of it until you record that they did.

**Update every computer that hosts this campaign before you use secrets. On an older version, sharing a secret page reveals everything in it.**

### Writing one

- The page's name is for you, so it can say what is true: “Ivel forged the tide ledger”. Players get the **Title for players** instead.
- Write what they will read under the **Players know** heading. A secret never falls back to its whole body: without a title and text for players, nothing is sent.
- Under **Ways to find it**, add the page of each witness, object or place that can give it away, with a private note if you like. Tick **Closed** when that way is gone.
- A secret has no Share button. Its name, tags, notes and ways to find it never leave your screen. A link to a secret on a shared page reads **(hidden)**, even for players who learned it. A TV cannot show it either; use a **Text** item for the words you want there.

### Recording who learned it

Press **Learned** on the secret, on a page that can reveal it (under **Can reveal**), on a [session](sessions-and-journals.md#sessions) or in an [encounter](encounters.md#secrets-they-can-reveal). Choose who learned it, in which session and how. **Everyone at the table** includes guests and players who join later. For somebody who has never joined with a device, choose **Add a player by name**; when they do join, pair their device with that player.

The dialog shows exactly what those players will get. **Record and show** sends it. Untick **Show it on their devices** to keep the record to yourself; you can send it later with **Review and send**.

Once somebody has the page, changes to its title for players and its **Players know** section reach them as you type. To take a page back, remove the entry under **Learned**. They may already have read it.

### The Secrets view

**Secrets** in the sidebar shows them together:

- **Not known yet**: what a player has not learned, or what nobody has.
- **Fragile**: secrets nobody has learned, with one open way to find them or none.
- **Learned**: what came out in each session, who learned it and how.

If you change a secret into another kind, the page keeps its record and stays private. Change it back to manage it.

## Pictures

The square tile at the left of every element header is its picture. Click it to choose an image; it is copied into the campaign folder under `assets/images/` and shown on list rows, on map pin labels and in the player view. Hover the tile for a small bin to remove it. Elements without a picture show their initial on the colour of their kind.

## Documents

A **Document** is an element that carries a PDF: a rulebook, a handout, a letter. Create one under Things, press **Choose a PDF**, and the file is copied into `assets/docs/`. It shows inline above the notes using the built-in viewer, with paging, zoom and search.

Because it is an element you can @-mention it, open it beside a session with Ctrl+click, and share it with players as a handout.

To build elements out of a PDF rather than just keep it, see [Importing a PDF](importing-a-pdf.md). Notes you already keep as Markdown can come in with their links: see [Importing an Obsidian vault](importing-a-vault.md). An adventure from another GM arrives as an [adventure pack](adventure-packs.md).

## Finding things

- The search box above the list filters by name and tag within the current kind, or across everything on the Everything view.
- Pause after typing to see **In notes** below the list. It shows excerpts from matching bodies within the same filter, skipping pages already listed by name or tag. This works offline without the assistant.
- The **Everything** view with nothing selected shows the **wheel**: the party at the centre, six spokes for the families, every element a click away. Clicking a spoke filters.
- **Graph** shows every element as a node and every [relation](#relations), link, arc membership, map pin and territory as a line. Drag nodes, zoom, search, filter by family, show or hide elements with no connections, and click a node to open it. Relations have the strongest lines, with an arrow when they read differently from each end. The words appear on the lines of the page you point at, and resting on a line lists everything it stands for. **Relations only** hides the rest. The graph is for the GM; players never see it.
- With the keyboard, move into the graph with Tab. Arrow keys go from page to page, Enter opens one (Ctrl+Enter beside), Escape lets go, and + - 0 zoom and fit. A card lists the connections of the page you are on. In a large campaign, type a name in **Highlight** and press Enter to jump to it. On a touch screen, tap a page for its card and pinch to zoom.

The [command palette plan](plans/command-palette.md) proposes a keyboard shortcut for finding pages and running GM commands.

## Split screen

Ctrl+click opens an element in a column beside the current one, up to three. Each side column has buttons to swap it with the main column or close it. Side columns are remembered per campaign, so you can keep a rulebook document open next to your session plan.
