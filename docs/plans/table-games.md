# Minigames at the table

**Decision, 8 December 2026.** Players at a table can play small games with each other while the GM gets situated: sorting notes, setting up a scene, pairing a late device. The GM switches the games on and off and picks which are offered. Every game lists how many players it takes, anyone at the table can watch a game they are not in, and every game can be dropped the moment the GM is ready.

This builds on the live socket (`docs/plans/table-communication.md`), the roster (`table-roster.md`) and the message hub (`table-messages.md`), and follows the same shape as messages: a hub in the host's memory, commands over the socket, the whole picture in `TableChange` frames, and one framework-free component served to phones and used by the app.

## What the GM controls

- **One switch for all of it**, in the host panel's **Minigames** section. Off (the default), players see nothing: no button, no lobby. On, every player's banner (and the phone page's header) grows a **Games** button.
- **One switch per game.** The panel lists every game the host knows with its player count and a line about it. Unticking a game closes its open rooms at once.
- **Rooms in view.** The panel lists every open room (game, who is seated, waiting / being played / over, how many are watching) with a **Close** button. The GM may close any room at any time.
- **Saved with the campaign.** The switches live in `campaign.json` under `tableGames` (`{ enabled, games }`) so the next evening starts where the last left off. Games added in a later version are offered by default: a campaign saved before a game existed does not have to opt in. To tell such a game from one the GM switched off, the save also lists every game the app knew at the time (`known`); a save without it knew the first six.

## Pick up and drop

- Rooms are **in memory for the session only**. Nothing is written to the folder; stopping the table forgets everything.
- **Leaving is one tap.** Back takes a player to the table view with its state intact: the games lie over the player view, they do not replace it. A room left mid-game ends for everyone in it ("Bo left"); a waiting room frees the seat. Someone who leaves the table (their roster entry goes) is stood up from every room the same way.
- **The room outlives its opener.** Seats are in order of arrival, so when the opener leaves, the room passes to whoever has been seated longest: they get Start now, and the room closes only when the last person leaves it. A player cannot close a waiting room over others' heads (a `gameClose` while waiting is treated as a leave); only the GM closes rooms outright. A finished room is cleared by anyone who was in it, or expires on its own.
- **The GM's spotlight wins.** Showing something to a player takes them back to the table and opens it; the phone page does the same.
- **Rooms expire on their own**: a waiting room after 10 minutes untouched, a game under way after 30 minutes without a move, a finished one two minutes after it ended. At most 12 rooms are open at once.
- **One game at a time.** A person seated in a room still going cannot open or join another; they can watch any. A seat that is out of a game which goes on without it (no dice left in Liar's Dice; the room lists it in `out`) no longer counts: that person may play something else, and their leaving, or dropping off the roster, does not end the game for the rest.

## The games

| id            | Game              | Players | Notes                                                                                                |
| ------------- | ----------------- | ------- | ---------------------------------------------------------------------------------------------------- |
| `noughts`     | Noughts & Crosses | 2       | Over in a minute.                                                                                    |
| `connect`     | Connect Four      | 2       | Press a column to drop a disc.                                                                       |
| `reversi`     | Reversi           | 2       | Legal squares are marked; passes are forced and announced.                                           |
| `battleships` | Battleships       | 2       | 8×8 seas, four ships laid by the host; shuffle, then Ready. Each seat sees only its own fleet.       |
| `boxes`       | Dots & Boxes      | 2–4     | 4×4 boxes; closing one earns another turn.                                                           |
| `pairs`       | Pairs             | 2–4     | Twenty cards, ten pictures twice; a pair earns another go. A miss stays face up until the next card. |
| `pig`         | Pig               | 2–6     | One die; first to 50.                                                                                |
| `liars`       | Liar's Dice       | 2–6     | Five, four or three dice each by table size; bid or call. Each seat sees only its own cup.           |
| `mines`       | Minesweeper       | 1       | 9×9, ten mines laid after the first (always safe) reveal.                                            |

A game is a Rust `Game` (`src-tauri/src/table/server/games/<id>.rs`): whose turn it is, what a move does, how the board looks to everyone, and when it is over. It never sees people, only seats. A game that hides something from the other side (Battleships' fleets, the cups in Liar's Dice) also says how the board looks to each seat (`view_for`): the hub then sends every person the rooms as they may see them, and watchers and the GM's host panel the view with nothing hidden in it. A game with moves outside turns (both sides setting up at once) reports no turn until it has one, names the seats it waits for meanwhile (`awaits`, which the badge, the buzz and the room's status treat like a turn), and refuses what does not fit itself; the renderer's `ctx.canAct` says whether this seat may send anything. The hub owns everything else: seating, the opener's right to start early, turn checks, the outcome's effect on the room, expiry and the move-rate limit (20 moves per two seconds per person). The client has one renderer per id (`src/lib/games/<id>.js`); a game from a newer host without one shows its state as text rather than failing.

Randomness (the dice, the mines, the fleets, the shuffled cards) comes from UUID v4 bytes, which the host already depends on; tests pass a fixed sequence.

## Invitations

An invitation is a table message with a room in it, so it rides the message hub (`table-messages.md`) and follows its rules: who may message whom, rate limits, the conversation it lands in, unread counts and the buzz.

- **Sending.** A person's card (`presence/card-sections.js`) gets an **Invite to your game** header action (`src/lib/games/card.js`) while you sit in a waiting room with a seat to spare and they are a player not yet in it, and the board of such a room has an **Invite** button that lists everyone who can be asked (`invitable` in `lobby.js`: players and guests not in it, never you or the GM) with the answer beside each name. Both send `invite {to, room, clientId}`; the host checks the room (yours, waiting, space) and writes the words ("Come and play Dots & Boxes") so a client never does, then posts the message with `invite: { room, game }` on it. The ack comes back among the chat's `acks` and is shown on the card ("Invited.", or why not).
- **Receiving.** `ChatMessage.invite` makes the message a card with a **Join the game** button (`presence/messages.js`), which emits `table-presence:game-join`; the games controller joins the room and, once the host agrees, tells the page to bring the games up (`onShow`). A room that has since filled or closed answers with the usual refusal.
- **Play again** (`TableGames.again`) clears the finished room, opens a fresh one of the same game and, on the host's ack, invites everyone who sat in the old one and is still at the table.

## Over the socket

- **Device to host**, with the seat's identity epoch like every command: `gameCreate {game}`, `gameJoin {room}`, `gameStart {room}`, `gameLeave {room}`, `gameClose {room}`, `gameMove {room, move}` (each with a `clientId` the host answers) and `gameWatch {room | null}` (what this socket is looking at; not answered).
- **Host to players**: `games: { rules, catalogue, rooms }`, the whole picture whenever any of it changed (a dozen rooms at most, so no deltas), and `gameAcks: [{ clientId, room?, error? }]` on the socket that sent a command. A refusal is a sentence the player sees ("not your turn", "that game is full"). GM sockets get neither: the hosting window reads the same picture from `HostStatus` (`gameRules`, `gameCatalogue`, `gameRooms`).
- **Watching** is counted per socket, so "3 watching" is honest about devices and never names anyone. A socket that closes stops watching; a room that closes clears its watchers.
- **Who is seated** is a roster key, so names come from the roster the device already has, and a re-paired device cannot keep playing as who it was: its epoch is stale and the command is refused with "identity changed".

## Clients

- `src/lib/table-games.js` is the entry; `src/lib/games/controller.js` (`TableGames`) lives with the connection, like `TableChat`: it is fed every frame, told when the socket drops and returns, and sends commands. It keeps the room being looked at and tells the host (`gameWatch`) on every change and after a reconnect. `attention` (`{ turns, open }`) is what a page's Games button shows.
- `src/lib/games/element.js` is `<table-games>`: the lobby (open rooms with Join / Watch / Open / Close; the catalogue with player counts and New game) and the board (seats with the current one marked, the status line, the board, Start now / Invite / Give up / Leave / Done / Play again). It redraws the board only when the room's `seq`, the player's right to move or the names change, so a frame about someone else's room leaves a board alone.
- **The app** mounts the element in `TableGamesPanel` over `PlayerScreen`; the store (`table-store.ts`) owns the controller and mirrors `enabled` and `turns` into state for the button. **The phone page** loads `/table-games.js` the first time a frame says the games are on, keeps a backlog of frames until then, and shows the view in place of the list with its own back bar.
- The host panel's `MinigamesSection` calls `table_game_rules` and `table_game_close`, hosting window only, like the message switch.

## Tests

- `games.rs`: rules defaults and cleaning, refusals (not offered, one room per person, full, not your turn, not the opener, too fast), auto-start and the opener's early start, outcomes ending rooms, abandoning, roster departures, GM closes and rule changes closing rooms, expiry per phase, watcher counts, `frame_since`, the serialized shape. Each game has unit tests for its rules; a hidden fleet reaches only its own seat.
- `live/tests.rs`: a `gameCreate` reaches every player's picture and answers the sender; a join starts the game; a move out of turn and a stale epoch are refused with the right words.
- `tests/table-games.test.mjs`: the lobby's pure helpers (counts, statuses, outcomes, actions, ordering) and the controller (epochs and client ids, following acks, watching after a reconnect, offline refusals, listeners, the switch going off).
