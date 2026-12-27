# Importing a Roll20 game

Bring a game you run on Roll20 into a campaign: its handouts, characters and pages become ordinary elements, with their pictures and the links between them. The import reads a ZIP on your computer. It uses no assistant, no API key and no network.

## Getting the export

Roll20 has no download button for a whole game. The import reads the ZIP saved by the **R20Exporter** browser extension, which walks a game you can open as GM and saves its journal, pages and artwork. Export only games and modules you have the right to copy, and keep the ZIP private: it includes your game's chat log and your Roll20 account number, neither of which the import uses.

## Steps

1. Open or create the campaign the game should land in.
2. Press the **Import a Roll20 game** button (the open-box icon) next to **New** above the element list. It is on the desktop app that holds the campaign.
3. **Choose a ZIP.** The app reads the file list and shows the game's title and how many handouts, characters, pages and cards it holds. Nothing is written yet.
4. Tick **what to bring in**, then press **Import**. A large module copies over a gigabyte of pictures, so give it a minute. You can leave the panel while it runs.
5. The summary says what was created and what was left out.

## What you get

| In Roll20  | In the campaign                                                                                                                                                                                                                                                                                                  |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Handouts   | A **Lore** page each, or an **Item** when it is filed under a treasure or items folder. The GM notes are the body. The text players could read in Roll20 goes under `## Players know`. The handout's picture becomes the element's picture.                                                                      |
| Characters | NPC sheets from the D&D 5e by Roll20 sheet become **Creatures** with a [stat block](world-bible.md#creature-stat-blocks): type, armour, hit points, abilities, saves, skills, senses, traits, actions and legendary actions. The bio is the body and GM notes follow it. Other characters become **Characters**. |
| Pages      | A **Map** each, using the largest picture on the page's map layer. A shown square grid and the page's scale carry over. Named tokens and text labels become pins; a token that stands for an imported character links to it.                                                                                     |
| Cards      | Off unless ticked. Each card face becomes an **Item** with its picture, tagged `card` and with its deck's name.                                                                                                                                                                                                  |

Everything arrives **private**. Nothing is shared and every pin is hidden from players until you say otherwise, so check a page in [player preview](playing-at-the-table.md#preview-as-a-player) before sharing it. A character's `## Players know` section starts empty.

Every element is tagged `roll20`, plus the journal folders it was filed under (for example `chapter 4 - castle ravenloft`), so a chapter can be found by tag.

Links between handouts and characters become links by id, so renaming an element never breaks them. A link to something you did not bring in keeps its text and loses the link. Links to Roll20's compendium stay as web links.

## Importing again

Each element remembers the Roll20 id it came from in a `roll20Id` field. Importing the same export again skips whatever is already in the campaign and adds only what is missing, and new elements link to the ones an earlier run made. That also means you can bring in handouts first and characters later.

The import never changes or replaces an element. To take a fresh copy of one, delete it and import again.

## What is not brought in

- Walls, doors, windows and dynamic lighting. Use [fog of war](maps.md#fog-of-war) instead.
- Rollable tables, token art for multi-sided tokens, audio, macros and the chat log.
- Roll20's own help handouts (anything under a folder with Roll20 in its name).
- Pages with no picture on the map layer, and pictures in formats the app cannot show, such as SVG.
- Pictures placed inside a handout's text; they stay as web links. The handout's own picture is kept.

A map picture larger than a scene can show (16,777,216 pixels in total, or 8,192 on a side) is scaled down to fit, and its grid, scale and pins are scaled with it. A page built from several map tiles uses only its largest tile. Tables in a handout arrive as Markdown tables, which the editor shows as source.
