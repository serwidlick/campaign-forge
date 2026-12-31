### Fixed

- On the page players open in their phone's browser, “Lost the GM. Trying again…” no longer stays up after you leave and join again.
- In the Android app, a note you are writing fits above the keyboard, also with the device held sideways. Before, the page slid up under the clock. On a tablet, the tabs and player bubbles make way for the text.
- With the tabs along the bottom, as on a tablet held upright or in a narrow window, the player bubbles stay above them, and the end of a long page is no longer hidden behind either.
- In a low window, the list of areas on the left of the player view scrolls, so **My notes** and **Theories** can be reached.
- With a phone held sideways and the keyboard open, you can scroll to the buttons and choices in the **Theories** dialogs.

### For developers

- While the Android keyboard is up, `MainActivity.kt` makes the WebView shorter, so `innerHeight` and `dvh` leave the keyboard out, and marks `<html>` with `data-keyboard`. The phone's screens still measure the keyboard themselves. A page with a bar along the bottom keeps the player bubbles off it with `--table-presence-inset-bottom` (#228).
