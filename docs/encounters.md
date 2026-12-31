# Encounters

An **encounter** is a fight (or any scene that runs in turns) you plan ahead and then run at the table. Encounters live under **Play** in the sidebar, next to arcs and sessions. Like everything else, each one is a Markdown file: the turn order sits in its frontmatter and your prep in the body.

## Creating one

Open **Encounters** in the sidebar and press **New**. The body starts with headings for Setup, Tactics, Terrain and complications, and Aftermath; write as much or as little as you like. Rename, tag, delete and link it like any element.

## Building the turn order

Above the body sits the encounter panel.

- **Add a combatant** by typing in the search box. It matches names and tags of everything in the **People** family: player characters, NPCs, creatures and factions. Pick one with the arrow keys and Enter, or click it. Add the same creature as many times as you need; the second goblin becomes "Goblin 2".
- A name that matches nothing can still be added **as a one-off**: a nameless guard, a swarm, a trap that acts on its own initiative. One-offs are not in the bible and have no link.
- Each combatant row has an **initiative**, **HP** (current and maximum), **AC**, a set of **conditions**, a line of **notes**, and a skull button that marks it **out of the fight**.
- Drag a row by its grip to reorder, or use the arrows. **Sort by initiative** puts the highest first, breaks ties on the better bonus, and leaves blanks at the end.

In a D&D 5e campaign, adding a character copies its hit points and AC from the sheet, adding a creature copies them from the stat block, and the small number under the initiative box is its Dexterity modifier, so you know what to add to the roll. Type the initiative for each combatant, or let the app collect it.

Hit points are tracked in the encounter, not on the sheet. The sheet is never rewritten by a fight, so a character's HP in the bible stays whatever the player last set. To damage or heal quickly, type `-7` or `+5` into the HP box and press Enter; typing a plain number sets it.

### Rolling initiative

- **Roll for the rest** rolls a d20, plus the number under the box, for every creature, NPC and one-off that has no initiative yet. Player characters and rows with a value are left alone. It works without a table.
- **Ask for initiative** sends a card to each player at the table whose character is in the fight and shared with them. It appears while you host. Untick anyone you don't want to ask. Characters who already have a value, or who were asked and whose roll you haven't used, start unticked. Ticking one of those replaces their card and any answer.

Players [answer on their own device](playing-at-the-table.md#rolls-the-gm-asks-for). They let the app roll or type the total of a real die. The card names only their own character, never the encounter or who else is in it, so the encounter can stay private.

Each answer waits beside its row, marked **rolled in the app** or **typed**. Nothing changes until you press **Use rolls and sort**, and if the encounter can't be saved then, the answers keep waiting. If you typed a value after asking, yours stays and the roll is shown beside it. **Use** takes that one roll instead, and **Ask again** throws it away and sends a new card.

Once the fight is running, late answers go in one at a time with **Use**, and the order stays until you sort it. **Close** stops asking and forgets the rolls you haven't used. If hosting stops or the app crashes, unused rolls are lost and you need to ask again, also after **Resume table**.

Click a combatant's name to open its sheet or stat block, Ctrl+click to open it beside the encounter.

## Running it

Press **Start encounter**. The status turns to Running, the round counter reads 1 and the first combatant is highlighted.

- **Next turn** moves the highlight down the list, skipping anyone marked out of the fight. Past the last combatant it starts a new round.
- **Back** goes the other way, and never before the start of round one.
- Adding, removing or reordering combatants mid-fight keeps the highlight on whoever's turn it was.
- **End** marks the encounter finished. **Reset** takes a finished encounter back to planned, with its combatants and their hit points as they were, so you can run it again or tidy it up as a record.

Everything saves as you go, so closing the app mid-fight loses nothing: reopen the encounter and it is still round 3, the ogre's turn.

If you press **Next turn** or **Back** several times quickly, the editor counts every click. A TV catching up can skip intermediate turns and their sound cues while the scene’s music and video keep playing.

## Battle map

An encounter can be played on a grid. Under **Battle map** in the encounter panel, pick one of your [Map](maps.md) elements. The map needs an image and a [grid](maps.md#grid); the list marks maps that have no grid yet, and **Open map** takes you there to set one.

- Every combatant appears as a chip under the board. Drag a chip onto a square, or click it to place the token near the middle of the map.
- Drag a token to move it. It snaps to the square you drop it on and cannot leave the image.
- A token shows the combatant's portrait, or its initial. Characters have a blue ring, creatures and other pages a red one, one-offs a grey one. A gold ring marks whose turn it is; combatants tied on initiative share the turn. Tokens of combatants that are down are faded.
- The cross on a placed chip takes that token off the map without removing the combatant.

Positions save with the encounter, in each combatant's `pos` (column and row). Choosing a different map takes every token off the board, because squares on one map mean nothing on another.

### Players on the board

Share the encounter and seated players see the board above the turn order, live. The map itself does not need to be shared: players get its picture and grid through the encounter, and none of its pins, routes or territories.

- A player can drag the token of their own character, the one whose sheet names them as owner, while the encounter is running and it is their turn. Characters tied on initiative with whoever's turn it is can move too.
- Their table refuses anything else, and the token snaps back with the reason: not their token, not their turn, or a square off the map.
- You can move any token at any time, including while the encounter is still planned.
- Tokens of hidden combatants are never sent to players.
- A map with fog of war cannot be a battle map for players yet; they see the turn order only.

This works the same in the Campaign Forge app, on desktop or Android, and for players who joined from a web browser on a phone, tablet or computer. To put the board on a TV, see [Battle map on a TV](#battle-map-on-a-tv).

## Secrets they can reveal

When somebody in the turn order is one of the ways to find a [secret](world-bible.md#secrets), **Can reveal** lists it above the combatants with who already knows. Press **Learned** if it comes out during the fight. Only you see this list.

## What players see

An encounter is private until you share it. Seated players can then see the names, initiative, conditions, down status and current turn of public combatants, and their tokens on the [battle map](#battle-map) if it has one. A combatant linked to a private page still has a name in that list, with no link. Hit points, AC and per-combatant notes stay private. Players see the turn order in the app and in a phone browser. The usual `## Players know` rule applies to the body.

### Turn alerts

While a shared encounter is running, each player's own device tells them when to act. A banner at the top of every page says **You’re up, Bram** when their character acts and **You’re next, Bram** when it is next. Characters tied on initiative are all up together. Tap the banner to open the encounter, or its cross to hide it until the next change.

A phone buzzes twice for "you're up" and once, lightly, for "you're next". It waits until the turn has settled, so pressing **Next turn** several times gives one buzz. Nobody is buzzed for sitting down or reconnecting in the middle of a fight, and a [safety pause](playing-at-the-table.md#safety) hides the banner and keeps every device quiet.

- **Only shared encounters alert anyone.** While an encounter is private, its panel says "Players get turn alerts when you share this encounter."
- **Hidden combatants stay hidden.** Alerts follow the order players can see. While a hidden combatant acts nobody is up, and whoever was next still is.
- **Ownership decides who is told.** The combatant must be linked to a shared character whose sheet names that player as owner.
- **The device must be awake**, and not every device can buzz. See [Phones and tablets](playing-at-the-table.md#phones-and-tablets).

## Turn order on a TV

1. Open **Play → Encounters** and choose the encounter. Under **Turn order**, enter an optional **Display name** such as “Masked rider” before ticking **Show on screen**. Leave it blank to use the combatant’s usual name. New combatants start unchecked.
2. Tick **Show on screen** to save the alias and include the name on TV in one step. While unchecked, a typed alias stays in the editor until you leave the encounter. An alias alone never selects a combatant.
3. In [Scenes](playing-at-the-table.md#run-a-session), choose **Add item → Turn order** and select the encounter. Preview the names before showing the scene. Once the screen confirms the scene, saved changes to the turn order update it automatically.

The encounter and linked pages can stay **Private** or have a limited audience. The TV uses the names and aliases you chose in the encounter. Switching a character sheet between **Shared** and **Private** leaves the turn order and battle map on screen. Hidden or restricted combatants and rows with missing links stay off the TV.

The board fits the available frame. Its numbers count only the displayed names. **NOW** marks the current turn in gold. When an unlisted combatant acts, the names stay in place with no highlight. The round, initiative values, conditions and GM controls stay off the TV.

Use **Now playing → Scene controls** to **Start encounter**, move to the **Next turn** or go back one turn for this Show. Switching scenes clears the temporary turn. To save the turn and update all linked screens, use **Encounters**. Turn controls follow the full order and skip downed combatants. On a battle map you can advance even when all tokens are anonymous. **No public turn** means there is no current name to display. In **Scenes** the inspector previews the public turn. Undo affects the layout only.

Changing HP or notes leaves the picture alone. Ticking **Show on screen** or editing a selected name can make it visible immediately. Clearing a selected alias restores the usual name. Untick **Show on screen** to hide the name and clear the saved alias. Tick it again before leaving the encounter to restore the alias.

If you untick the last name, the TV keeps the **Turn order** heading and the rest of the scene. Select a name again to bring the list back. You need at least one eligible name to start a new presentation.

The TV shows up to 24 names of up to 64 characters each. **Now** marks the active combatant when the encounter is running and that row is visible. TV settings only affect the scene. Seated players can still see the usual names, initiative and conditions on the shared encounter page. If an encounter save takes an existing board above 24 eligible names, the first 24 stay visible. There is no highlight for a turn outside the displayed list. Untick another name to bring the current one back into view.

## Battle map on a TV

The board can be a scene item, next to or instead of the turn order. Choose **New scene → Encounter** to build both layers from one encounter. Select **Both**, **Battle map** or **Turn order**, then choose **Prepare scene**.

**Before presenting an older encounter**, review placed tokens, especially those linked to private pages. They can now appear on TV even with **Show on screen** unticked, and a ticked one brings its name and portrait. Use the **×** below the map to remove any tokens you want to keep hidden.

1. Give the encounter a [battle map](#battle-map) without fog of war and place the tokens. You can keep the map, encounter and character sheets private.
2. In [Scenes](playing-at-the-table.md#run-a-session), choose **Add item → Battle map** and select the encounter. Preview it before showing the scene.

Use **Fit** to see the whole map or **Fill** to crop it. Choose **Interact** to pan and zoom. **Reset** restores the full view. To move tokens, return to Encounters. If a cell would be smaller than two pixels in the scene, choose **Enlarge board** or resize the frame before showing it.

Place up to 64 eligible tokens on a battle map. If an encounter save puts more on the board, the save succeeds and affected displays clear. Reduce the number of placed tokens, then **Preview** and **Show** the scene again.

The TV shows the framed map with its grid and one token per eligible combatant placed on the board. Characters are blue and everyone else red. A gold ring marks whoever acts now and a downed combatant is faded. Pins, routes and territories stay off the board. Hidden or restricted combatants and rows with missing links have no token.

**Show on screen** puts the displayed name or alias under the token and the portrait of the linked page in it, even when that page is private. A page without a portrait gives the initial. **Show all on screen**, above the turn order, ticks everyone who is not hidden. Untick a combatant to hide both and leave a plain disc. In **Scenes**, **Battle map controls** counts the plain discs.

An alias that is not the page’s own name keeps the portrait off, so a disguise holds: "Kit" shows Kit Vale’s portrait, "Hooded figure" shows an H. The encounter tells you when a portrait is held back for this reason. A portrait that also belongs to a protected map or an unapproved import stays off too.

To remove the token too, use the **×** on its chip below the board. The combatant keeps its place in the encounter.

The TV follows whenever a token is dropped, by you or by a player, when the turn moves on and when a linked page gets a new portrait. Tokens slide to their new square, unless the TV asks for reduced motion. Nothing is sent while a token is being dragged. Choosing a different battle map or changing its artwork or grid takes the board off the screen until you show the scene again.

A turn or a move is quick because the TV keeps the map and the tokens and is only told where they go. TV apps and browser pages from an older version get a whole new picture each time, which is slower. Update the app, or reload the page.
