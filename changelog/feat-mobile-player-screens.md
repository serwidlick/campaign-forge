### New

- **The Android app has a player view made for phones.** Five tabs sit under your thumb: Home, Character, Map, Known and Notes. Home opens on the picture the GM is showing, with the party and their hit points below it. Tablets, TVs and the desktop app look as they did.
- On a phone, tap your hit points to type damage or healing, and take a short or long rest from the sheet. **Undo** takes back a slip.
- On a phone, everyone at the table, the chat, the games, the party stash and **Leave table** are behind the faces at the top. **Pause** stays beside them on every screen.

### Improved

- On a phone, **You’re up** fills the screen when your turn comes. While you are writing it is only a line at the top.
- The Android app looks for tables on the Wi-Fi as soon as you open it. Tap one to sit down. The first time at a table it asks for the GM’s code, which also shows you the agreed lines and veils. You can skip it.

### For developers

- `src/features/mobile/` holds the phone's screens. `usePhone()` in `src/lib/use-phone.ts` picks them in `App.tsx`, and nothing else loads them. They share the store, the `PlayerSource` and the drafts (`use-sheet-draft.ts`, `use-note-draft.ts`) with the desktop's player view. `node tests/browser/mobile-player.mjs` walks through them (#221).
