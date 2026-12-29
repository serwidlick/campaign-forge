### Improved

- The phone app always shows the player view. **Make GM** is no longer offered for someone who only uses the app, and a GM's phone no longer flashes a notice when it joins. To run the table from a second device, use a computer or a browser. Update the host and the phone app together.

### Fixed

- **Make GM** and other changes to the player list no longer fail the first time with “players changed elsewhere” after a player sits down.
- A phone or app paired at the table shows the right player's name on their character at once, not “another player”.

### For developers

- A join's `device` can say `playerApp`. The host stores it on the paired device in `campaign.json` and never gives that seat GM rights, also when the device returns after a restart. `patch_campaign` ignores `lastSeen` and `playerApp` when it checks whether `players` changed. (#223)
