//! Pig: two to six players and one die. On your turn, roll as often as you
//! like, adding each roll to the turn's total; hold to bank it. A 1 loses
//! the turn's total and ends the turn. The first to the target wins.
//! A move is `{ "act": "roll" }` or `{ "act": "hold" }`.

use serde_json::{Value, json};

use super::{Game, Outcome, Random};

pub const TARGET: u64 = 50;

pub struct Pig {
    players: usize,
    scores: Vec<u64>,
    turn: usize,
    turn_total: u64,
    /// This turn's rolls so far, for the table to see.
    rolls: Vec<u64>,
    /// The roll that ended the previous turn, if it was a 1.
    bust: Option<usize>,
    outcome: Option<Outcome>,
}

impl Pig {
    pub fn new(players: usize) -> Self {
        let players = players.max(2);
        Self {
            players,
            scores: vec![0; players],
            turn: 0,
            turn_total: 0,
            rolls: Vec::new(),
            bust: None,
            outcome: None,
        }
    }

    fn next_turn(&mut self) {
        self.turn = (self.turn + 1) % self.players;
        self.turn_total = 0;
        self.rolls.clear();
    }
}

impl Game for Pig {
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
            Some("roll") => {
                let roll = random.below(6) + 1;
                self.rolls.push(roll);
                if roll == 1 {
                    self.bust = Some(seat);
                    self.next_turn();
                } else {
                    self.bust = None;
                    self.turn_total += roll;
                }
                Ok(())
            }
            Some("hold") => {
                if self.rolls.is_empty() {
                    return Err("roll at least once before holding");
                }
                self.scores[seat] += self.turn_total;
                self.bust = None;
                if self.scores[seat] >= TARGET {
                    self.outcome = Some(Outcome::Win { seat });
                } else {
                    self.next_turn();
                }
                Ok(())
            }
            _ => Err("roll or hold"),
        }
    }

    fn outcome(&self) -> Option<Outcome> {
        self.outcome.clone()
    }

    fn view(&self) -> Value {
        json!({
            "target": TARGET,
            "scores": self.scores,
            "turnTotal": self.turn_total,
            "rolls": self.rolls,
            "bust": self.bust,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::table::server::games::tests::Fixed;

    fn fixed(rolls: &[u64]) -> Fixed {
        // `below(6)` is the roll minus one.
        Fixed(rolls.iter().map(|r| r - 1).collect())
    }

    #[test]
    fn rolls_add_up_holding_banks_and_a_one_busts() {
        let mut game = Pig::new(2);
        let mut dice = fixed(&[4, 5, 1]);
        game.apply(0, &json!({ "act": "roll" }), &mut dice).unwrap();
        game.apply(0, &json!({ "act": "roll" }), &mut dice).unwrap();
        assert_eq!(game.view()["turnTotal"], json!(9));
        assert_eq!(game.turn(), Some(0));
        game.apply(0, &json!({ "act": "hold" }), &mut dice).unwrap();
        assert_eq!(game.scores, vec![9, 0]);
        assert_eq!(game.turn(), Some(1));
        game.apply(1, &json!({ "act": "roll" }), &mut dice).unwrap();
        assert_eq!(game.scores, vec![9, 0]);
        assert_eq!(game.turn(), Some(0), "a 1 ends the turn with nothing");
        assert_eq!(game.view()["bust"], json!(1));
        assert_eq!(game.view()["rolls"], json!([]));
    }

    #[test]
    fn holding_before_rolling_and_nonsense_are_refused() {
        let mut game = Pig::new(3);
        let mut dice = fixed(&[]);
        assert_eq!(
            game.apply(0, &json!({ "act": "hold" }), &mut dice),
            Err("roll at least once before holding")
        );
        assert_eq!(
            game.apply(0, &json!({ "act": "dance" }), &mut dice),
            Err("roll or hold")
        );
    }

    #[test]
    fn reaching_the_target_wins() {
        let mut game = Pig::new(2);
        game.scores[1] = TARGET - 5;
        game.turn = 1;
        let mut dice = fixed(&[6]);
        game.apply(1, &json!({ "act": "roll" }), &mut dice).unwrap();
        game.apply(1, &json!({ "act": "hold" }), &mut dice).unwrap();
        assert_eq!(game.outcome(), Some(Outcome::Win { seat: 1 }));
        assert_eq!(game.turn(), None);
    }
}
