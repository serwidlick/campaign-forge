# Maps

A **Map** element is an image with things placed on it. The image lives in the campaign folder under `assets/maps/`; pins, routes, territories and the scale live in the map's frontmatter.

## Getting an image in

Create a Map under Places, then either press **Import image** and pick a file, or drag an image onto the map area from Explorer, Finder or a browser. PNG, JPEG, WebP and GIF work, up to 100 MB.

**Replace image** swaps the picture and keeps everything placed on it. Pins keep their pixel positions, so a replacement should be the same size.

### Draw a map from scratch

A map with no image yet has a **Blank map** button. Use it to make a battle map without any artwork.

1. Press **Blank map** and enter **Squares across**, **Squares down** and **Square size (px)**. A new sheet starts at 30 by 20 squares of 70 pixels. The longest side can be 8,192 pixels, and the whole sheet about 16.7 million.
2. Pick a **Paper** colour and press **Create blank map**. The sheet is saved in `assets/maps/` with a grid to match.
3. Draw on it with the [drawing tools](#drawing).

## Moving around

- Scroll to zoom, drag to pan.
- The **Fit** dropdown chooses how the image is framed when the map opens: fit the whole image, fill the view, fit width, fit height, or actual size.
- The **lock** keeps the image inside the frame. Locked, you can still zoom, and pan only as far as the image's edges. Unlocked, there is slack around the image.

## Tools

The toolbar on the left of the map header holds the tools. One is active at a time; Escape returns to panning.

| Tool           | What it does                                                                                                                                        |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pan            | Default. Click a pin, route or territory to select it.                                                                                              |
| Add pin        | Click the map to place a pin, then fill in its label and link below the map.                                                                        |
| Draw route     | Click to add points along a road, river or voyage. Enter or **Finish route** when done, then name it.                                               |
| Draw territory | Click around an area. Enter or **Finish territory** when done, then name it and say whose it is.                                                    |
| Measure        | Click two points for the straight-line distance. Switch to **Along a route** and click two points near a route for the distance travelled along it. |
| Set scale      | Click two points a known distance apart and type the distance and unit. Everything else uses this.                                                  |
| Grid           | Draw a square grid over the image for a battle map. See [Grid](#grid).                                                                              |
| Draw           | Walls, rooms and terrain. See [Drawing](#drawing).                                                                                                  |

## Pins

A pin marks a place or a person. Select one to edit it below the map:

- **Label** is what the map shows. Leave it empty to use the linked element's name.
- **Linked element** connects the pin to a location, a character, another map, anything. The dropdown lists locations first, then maps, then the rest. Click the pin's **Open** button, or double-click the pin, to go there.
- **Colour** and **icon**: nine colours and twenty icons such as town, castle, inn, port, danger and quest. Dot is the plain marker.
- **Shared** decides whether players see the pin when the map is shared.
- Drag a pin to move it. The bin removes it.

A pin with no link has a **New sub-map** button that creates a new map named after the pin and links the pin to it. See [Nested maps](#nested-maps).

## Routes

A route is a line with a name and a colour. Select it to rename or recolour, see its length and travel times, or delete it. The **Routes** list under the map shows every route with its length and the time at each travel pace; clicking a row zooms to it, the ruler icon measures along it.

## Territories

A territory is a filled area with a name, a colour and an owner, usually a faction or a realm. Its label sits in the middle of the area. Select it to change the name, owner or colour, see its area in square map units, or delete it. The **Territories** list under the map shows them all with their owner and area.

Double-clicking a territory linked to an element opens that element.

On a map with a scale, **Add arrival event** puts a journey along the selected route on the timeline. Enter who is travelling, a pace and the day they leave. The app counts whole days from the route's length and creates a private event on the day they arrive. It comes up in the [world review](timeline-and-calendar.md#moving-the-date) when the campaign reaches that date. Changing the route or the pace later does not move the event.

## Scale, distance and travel time

Set the scale once with the Set scale tool. From then on routes show their length and measurements show distance in your unit, and both show how long the journey takes at each **travel pace**.

Paces are a campaign setting: press **Paces** in the map toolbar to edit them. The defaults are on foot 24, on horseback 40 and by wagon 16 per day, with eight hours on the move. Add, rename, retune or remove paces; every map in the campaign uses the same list. Distances per day are in whatever unit your maps use.

## Grid

A battle map needs squares. Press **Grid** in the toolbar and set:

- **Cell size** is the side of one square in image pixels. Many battle maps are drawn at 70 or 100 pixels per square.
- **Offset right** and **Offset down** shift the grid so its lines sit on the walls and doorways of your art.
- **Line colour**: black, white, or an accent for dark maps.

The map redraws as you type, so you can line the grid up by eye. Nothing is written until you press **Save grid**. **Remove grid** takes it off again. The grid lives in the map's frontmatter as `grid`. Players using the Campaign Forge app see it on a shared map. To show the grid and tokens on a TV, use an encounter’s [Battle map](encounters.md#battle-map-on-a-tv) layer.

On a map with a grid, **Measure** also counts squares in a straight line. A diagonal step counts as one square.

## Drawing

**Draw** in the toolbar opens a second bar with the drawing tools. They work on a blank sheet and on imported artwork.

- **Wall** and **Area** go corner by corner. Double-click or press Enter to finish. Backspace takes back the last corner.
- **Freehand**, **Rectangle** and **Ellipse** are dragged, with a mouse, a pen or a finger.
- **Erase** removes the drawing you click. **Clear** removes every drawing on the map.
- Choose a colour and **Thin**, **Medium** or **Thick**. **Fill** colours in closed shapes. **Snap to grid** puts corners on the grid's corners, edges and square centres.
- **Undo** takes back what you drew, erased or cleared since opening the map. To change a drawing, erase it and draw it again.

**Players see drawings unless you say otherwise.** A drawing counts as part of the map's picture, so anyone who can see the map, or an encounter fought on it, gets each shape as soon as you finish it. The phone browser page is the exception: unless the map has fog, it shows the picture and grid without your drawings, so players there need the app to see them. Tick **GM only** before drawing something for yourself. The app remembers that choice for the map, and the bar says who gets the next shape.

On a map with [fog](#fog-of-war), players see a drawing only as far as the map is revealed. TVs show drawings when they show an encounter's [battle map](encounters.md#battle-map-on-a-tv); a scene layer that shows a plain map leaves them out. The table sends players at most 2,000 drawings or 40,000 points for one map, and the bar tells you when a map has more.

Drawings are saved in the map's frontmatter as `drawings`.

## Nested maps

Link a pin or a territory to another Map element and that map becomes a sub-map: a city on a continent, a dungeon under a city. Double-click the pin to open it. A strip above the toolbar shows **Within** (the maps this one is pinned on) and **Maps inside** (the maps reachable from here), each a click away.

Nothing extra is stored for nesting; it is derived from the links, so removing the pin removes the relationship.

## Sharing a map

Without fog, sharing sends the **whole base image**. Hiding a pin will not hide a label drawn into that image. Set up fog while the map is private, before sharing the first time.

New pins, routes and territories start private. Select a detail and tick **Shared** to make it available to players who can see the map. On maps without fog, a shared pin or territory linked to a private element can still show its label without the link in [player preview](playing-at-the-table.md#preview-as-a-player).

[Scenes](playing-at-the-table.md#explore-a-map-in-a-scene) can show a map without fog even if the map is private or shared with selected players. Only details shared with everyone appear. The TV hides the whole detail if its link is private, restricted or missing. Select the scene’s map layer and check **Pins**, **Routes** and **Territories** under **Shared map details**. Expand **hidden map details** in the Inspector to find out why a detail in an enabled category is missing.

**When a TV is showing this map**, saving a pin, route or territory in Maps updates every confirmed view of the map. Each screen keeps its own zoom, position, selected categories and saved fog. If you edit again while a TV is drawing the map, it catches up to the latest saved view. A new private pin stays hidden. Ticking **Shared** can put it on the TV immediately. To prepare a change privately, blank the affected screens first. Preview again after replacing artwork or editing the source file outside the app.

On a map without fog, a route or territory can extend beyond the image. Scenes show the part on the artwork. A road that leaves the image and returns keeps both sections separate. Editing the scene leaves the original points and distance measurements intact.

## Fog of war

1. Open a map and choose **Fog of war**. The GM sees the original underneath the cover. A new reveal starts fully covered. Only one GM can edit a reveal at a time.
2. Use **Reveal** with the **Brush** to paint a path or **Polygon** to mark a room. Change **Radius** for a narrower brush. With a polygon, place at least three corners, then choose **Finish polygon** or press Enter. Escape cancels the shape. **Pan** moves the view.
3. Use **Cover** to hide a mistake, undo or redo a stroke, or choose **Cover all** to start again. With the map focused, use the arrow keys to move, Space to draw and the bracket keys to adjust the brush.
4. Choose **Preview draft** to inspect the view for everyone. **Back to edit** resumes drawing. **Discard** leaves the saved reveal alone. Until you apply, players keep the last shared view, including the entire image if you started with a shared map without fog.
5. Choose **Apply to map**. A private map stays private. Set **Share with** and share it when ready. For a shared map, eligible players receive the saved view. Each [scene on a TV](playing-at-the-table.md#explore-a-map-in-a-scene) keeps its own framing if the host can renew the picture safely. If a TV clears, check the source, preview again and choose **Show**.

The host covers the artwork before sending it. An annotation must be shared, wholly inside the reveal and linked only to pages the viewer may see. A route crossing a covered room disappears in full. Check the actual player's preview for restricted audiences. Players on an older app may need to update and reconnect. **Use an updated GM app for edits.** An older GM editor can expose the full image if someone shares the original there. A TV needs a valid saved reveal shared with **Everyone at the table**.

To look behind the fog while [preparing a scene](playing-at-the-table.md#explore-a-map-in-a-scene), select the map layer and choose **Grey fog** or **No fog** under **GM map view**. These views leave the saved reveal and connected screens unchanged.

Before you apply fog for the first time, **Make private** only stops player access. Use **Blank** to clear a TV showing the map. Once fog is on, **Make private** withdraws the saved reveal from players and TVs.

**Turn off fog** makes the map private to players. Showing it in a scene can now expose the whole image. Check existing scenes before using them again. Covering or withdrawing a map cannot recall pictures someone has already seen or saved. Keep the original out of other shared pages and screen pictures, including identical copies.

If another GM saves or you lose the connection, use **Recheck map** after reconnecting. A replaced image starts covered. If the image was changed outside the app, restore the original or choose **Reset and cover all**. Use a static PNG or JPEG up to 16 MiB, 8,192 pixels on either side and 16,777,216 pixels in total. Simplify very detailed outlines if the app reports too many regions or corners.
