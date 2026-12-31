### For developers

- `<html>` carries `data-low` while the keyboard leaves a phone's screen less than 240 pixels, as it does sideways (`use-phone-look.ts`). The layout for that is in `mobile.css`: what is typed has the room, with its buttons beside it, or below it in a window narrower than 480 pixels. A new phone screen with a field goes into `sideways()` in `tests/browser/mobile-player.mjs` (#232).
