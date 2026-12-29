### New

- **Three more minigames** for players while the GM sets up: **Battleships** (two players, each with a hidden fleet), **Pairs** (two to four, turn cards to find matches) and **Liar’s Dice** (two to six, bid on the dice under every cup or call the bluff). They are offered as soon as **Minigames** is on; untick any you do not want.

### For developers

- `tableGames` in `campaign.json` also lists the games the app knew when the switches were saved (`known`), so a game added later is offered instead of loading switched off. A game says how its board looks to each seat (`view_for`) and which seats are out of it (`out`) (#196).
