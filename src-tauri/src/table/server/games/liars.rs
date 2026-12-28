//! Liar's Dice: two to six players, each with a cup of dice only they can
//! see (five each for two players, four for three, three for more).
//!
//! On your turn, bid how many dice of one face there are under every cup
//! together (`{ "act": "bid", "count": n, "face": 1..=6 }`), or call the
//! bid before you a lie (`{ "act": "call" }`). A bid must raise the one
//! before it: more dice, or as many of a higher face. On a call every cup
//! is lifted: if there are at least as many as bid, the caller loses a die,
//! otherwise the bidder does. Whoever lost starts the next round with
//! fresh rolls (or the next player, when that was their last die). The
//! last player with a die wins. No face is wild.
//!
//! A seat is sent its own dice and only the number under every other cup;
//! the cups lifted by the last call stay on show until the next one.

use serde_json::{Value, json};

use super::{Game, Outcome, Random};

const SIDES: u64 = 6;

/// Dice each player starts with: fewer at a fuller table, so a game stays
/// something to pick up and put down.
pub fn dice_each(players: usize) -> usize {
    match players {
        0..=2 => 5,
        3 => 4,
        _ => 3,
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Bid {
    count: u64,
    face: u64,
    seat: usize,
}

impl Bid {
    fn json(&self) -> Value {
        json!({ "count": self.count, "face": self.face, "seat": self.seat })
    }
}

/// What a call showed.
struct Reveal {
    dice: Vec<Vec<u64>>,
    bid: Bid,
    caller: usize,
    /// How many dice showed the bid's face.
    actual: u64,
    loser: usize,
}

pub struct Liars {
    /// Each seat's dice, lowest first; none left means out of the game.
    dice: Vec<Vec<u64>>,
    turn: usize,
    bid: Option<Bid>,
    reveal: Option<Reveal>,
    outcome: Option<Outcome>,
}

fn roll(count: usize, random: &mut dyn Random) -> Vec<u64> {
    let mut dice: Vec<u64> = (0..count).map(|_| random.below(SIDES) + 1).collect();
    dice.sort_unstable();
    dice
}

impl Liars {
    pub fn new(players: usize, random: &mut dyn Random) -> Self {
        let players = players.max(2);
        let each = dice_each(players);
        Self {
            dice: (0..players).map(|_| roll(each, random)).collect(),
            turn: 0,
            bid: None,
            reveal: None,
            outcome: None,
        }
    }

    fn total(&self) -> u64 {
        self.dice.iter().map(|d| d.len() as u64).sum()
    }

    /// The next seat after `from` that still has a die.
    fn next_in(&self, from: usize) -> usize {
        let seats = self.dice.len();
        (1..=seats)
            .map(|step| (from + step) % seats)
            .find(|&s| !self.dice[s].is_empty())
            .unwrap_or(from)
    }
}

impl Game for Liars {
    fn turn(&self) -> Option<usize> {
        self.outcome.is_none().then_some(self.turn)
    }

    fn apply(
        &mut self,
        seat: usize,
        action: &Value,
        random: &mut dyn Random,
    ) -> Result<(), &'static str> {
        match action.get("act").and_then(Value::as_str) {
            Some("bid") => {
                let number = |key: &str| action.get(key).and_then(Value::as_u64);
                let (Some(count), Some(face)) = (number("count"), number("face")) else {
                    return Err("bid a number of dice and a face");
                };
                if !(1..=SIDES).contains(&face) {
                    return Err("no such face");
                }
                if count < 1 || count > self.total() {
                    return Err("there are not that many dice");
                }
                // More dice, or as many of a higher face: in that order.
                if let Some(before) = self.bid
                    && (count, face) <= (before.count, before.face)
                {
                    return Err("bid more dice, or as many of a higher face");
                }
                self.bid = Some(Bid { count, face, seat });
                self.turn = self.next_in(seat);
                Ok(())
            }
            Some("call") => {
                let bid = self.bid.take().ok_or("nobody has bid yet")?;
                let actual = self
                    .dice
                    .iter()
                    .flatten()
                    .filter(|d| **d == bid.face)
                    .count() as u64;
                let loser = if actual >= bid.count { seat } else { bid.seat };
                self.reveal = Some(Reveal {
                    dice: self.dice.clone(),
                    bid,
                    caller: seat,
                    actual,
                    loser,
                });
                self.dice[loser].pop();
                let left: Vec<usize> = (0..self.dice.len())
                    .filter(|&s| !self.dice[s].is_empty())
                    .collect();
                if let [winner] = left.as_slice() {
                    self.outcome = Some(Outcome::Win { seat: *winner });
                    return Ok(());
                }
                for cup in &mut self.dice {
                    *cup = roll(cup.len(), random);
                }
                self.turn = if self.dice[loser].is_empty() {
                    self.next_in(loser)
                } else {
                    loser
                };
                Ok(())
            }
            _ => Err("bid or call"),
        }
    }

    fn outcome(&self) -> Option<Outcome> {
        self.outcome.clone()
    }

    fn view(&self) -> Value {
        self.view_for(None)
    }

    fn out(&self, seat: usize) -> bool {
        self.outcome.is_none() && self.dice.get(seat).is_some_and(Vec::is_empty)
    }

    fn view_for(&self, viewer: Option<usize>) -> Value {
        let over = self.outcome.is_some();
        let dice: Vec<Option<&Vec<u64>>> = self
            .dice
            .iter()
            .enumerate()
            .map(|(seat, cup)| (over || viewer == Some(seat)).then_some(cup))
            .collect();
        json!({
            "sides": SIDES,
            "counts": self.dice.iter().map(Vec::len).collect::<Vec<_>>(),
            "dice": dice,
            "bid": self.bid.map(|b| b.json()),
            "reveal": self.reveal.as_ref().map(|r| json!({
                "dice": r.dice,
                "bid": r.bid.json(),
                "caller": r.caller,
                "actual": r.actual,
                "loser": r.loser,
            })),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::table::server::games::tests::Fixed;

    /// Every die a 1.
    fn ones() -> Fixed {
        Fixed(Default::default())
    }

    fn bid(game: &mut Liars, seat: usize, count: u64, face: u64) -> Result<(), &'static str> {
        game.apply(
            seat,
            &json!({ "act": "bid", "count": count, "face": face }),
            &mut ones(),
        )
    }

    fn call(game: &mut Liars, seat: usize) -> Result<(), &'static str> {
        game.apply(seat, &json!({ "act": "call" }), &mut ones())
    }

    #[test]
    fn a_fuller_table_has_fewer_dice_each_and_cups_are_private() {
        assert_eq!(Liars::new(2, &mut ones()).total(), 10);
        assert_eq!(Liars::new(3, &mut ones()).total(), 12);
        assert_eq!(Liars::new(6, &mut ones()).total(), 18);
        let game = Liars::new(2, &mut Fixed([5, 0, 3, 3, 1].into()));
        assert_eq!(game.dice[0], vec![1, 2, 4, 4, 6], "sorted");
        let mine = game.view_for(Some(0));
        assert_eq!(mine["dice"][0], json!([1, 2, 4, 4, 6]));
        assert!(mine["dice"][1].is_null());
        assert_eq!(mine["counts"], json!([5, 5]));
        let watcher = game.view();
        assert!(watcher["dice"][0].is_null() && watcher["dice"][1].is_null());
        assert!(watcher["reveal"].is_null());
    }

    #[test]
    fn a_bid_must_raise_the_one_before() {
        let mut game = Liars::new(2, &mut ones());
        assert_eq!(call(&mut game, 0), Err("nobody has bid yet"));
        assert_eq!(bid(&mut game, 0, 0, 3), Err("there are not that many dice"));
        assert_eq!(
            bid(&mut game, 0, 11, 3),
            Err("there are not that many dice")
        );
        assert_eq!(bid(&mut game, 0, 2, 7), Err("no such face"));
        assert_eq!(
            game.apply(0, &json!({ "act": "bid" }), &mut ones()),
            Err("bid a number of dice and a face")
        );
        bid(&mut game, 0, 2, 3).unwrap();
        assert_eq!(game.turn(), Some(1));
        let low = Err("bid more dice, or as many of a higher face");
        assert_eq!(bid(&mut game, 1, 2, 3), low);
        assert_eq!(bid(&mut game, 1, 2, 2), low);
        assert_eq!(bid(&mut game, 1, 1, 6), low);
        bid(&mut game, 1, 2, 4).unwrap();
        // More dice of a lower face is a raise too.
        bid(&mut game, 0, 3, 1).unwrap();
        assert_eq!(
            game.view()["bid"],
            json!({ "count": 3, "face": 1, "seat": 0 })
        );
        assert_eq!(
            game.apply(1, &json!({ "act": "fold" }), &mut ones()),
            Err("bid or call")
        );
    }

    #[test]
    fn a_call_lifts_every_cup_and_costs_the_one_who_was_wrong_a_die() {
        let mut game = Liars::new(2, &mut ones());
        // Ten ones: true, so the caller pays and starts the next round.
        bid(&mut game, 0, 10, 1).unwrap();
        call(&mut game, 1).unwrap();
        assert_eq!(game.dice[0].len(), 5);
        assert_eq!(game.dice[1].len(), 4);
        assert_eq!(game.turn(), Some(1));
        let view = game.view();
        assert!(view["bid"].is_null());
        assert_eq!(view["reveal"]["actual"], json!(10));
        assert_eq!(view["reveal"]["caller"], json!(1));
        assert_eq!(view["reveal"]["loser"], json!(1));
        assert_eq!(view["reveal"]["dice"][1], json!([1, 1, 1, 1, 1]));
        // The new round's cups are still private.
        assert!(view["dice"][0].is_null());
        // One six: a lie, so the bidder pays.
        bid(&mut game, 1, 1, 6).unwrap();
        call(&mut game, 0).unwrap();
        assert_eq!(game.dice[1].len(), 3);
        assert_eq!(game.view()["reveal"]["loser"], json!(1));
        assert_eq!(game.view()["reveal"]["actual"], json!(0));
        assert_eq!(game.turn(), Some(1));
    }

    #[test]
    fn players_without_dice_are_skipped_and_the_last_one_with_a_die_wins() {
        let mut game = Liars::new(3, &mut ones());
        // Whoever has the turn lies and is called: they lose die after die.
        while game.outcome().is_none() {
            let liar = game.turn().unwrap();
            assert!(!game.dice[liar].is_empty(), "seat {liar} is out");
            bid(&mut game, liar, 1, 6).unwrap();
            let caller = game.turn().unwrap();
            assert!(!game.dice[caller].is_empty(), "seat {caller} is out");
            assert_ne!(caller, liar);
            call(&mut game, caller).unwrap();
        }
        assert_eq!(game.outcome(), Some(Outcome::Win { seat: 2 }));
        assert_eq!(game.turn(), None);
        let view = game.view();
        assert_eq!(view["counts"], json!([0, 0, 4]));
        // Over: nothing left to hide.
        assert_eq!(view["dice"][2], json!([1, 1, 1, 1]));
    }
}
