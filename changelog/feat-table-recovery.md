### New

- **Resume table** brings a table back after the app or the computer crashed, with the same join code. Players who were seated sit back down by themselves, with their page and their unsaved typing. Chat, minigames and an active pause do not come back. If the computer's credential store can't be used, the app says that players have to join again by hand.
- If you start a new table instead, paired devices still come back to it without anyone pressing Join.
- A device that you took off the table, or unpaired from its player, does not come back by itself. It says that you removed it, and can join again by hand.

### Fixed

- A player's open note or character sheet no longer closes, taking unsaved typing with it, when the app loses the GM.

### For developers

- `GET /api/table` has two new optional fields, `run` and `table`. `GET /api/host-proof` returns them signed by a new host key, kept beside the device key. `JoinRequest` takes `rejoin` and `paired` (#190).
- While hosting, the app keeps `table-session.json` in its data directory. It is deleted when hosting stops or the app quits. Devices removed from the table then move to `table-removed.json` (#190).
