### New

- **Ask for initiative** in an encounter sends each player a card to roll on, or to type the total of a real die. The answers wait beside their rows until you press **Use rolls and sort**.
- **Roll for the rest** rolls initiative for the creatures and one-offs in an encounter, with or without a table.
- **Ask for a roll**, in the Table panel or on a person's card, asks for anything else. Results can be for you and the player, for everyone, or hidden from the player. Update the GM's computer and the players' apps to use it.

### For developers

- Roll requests live in memory in `table/server/rolls.rs`, and `table/share/rolls.rs` decides what each viewer gets. Clients send `rollAnswer` only after a `rolls` frame, and `rollsV1` in the join request tells the GM who can answer (#193).
