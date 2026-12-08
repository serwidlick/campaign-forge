//! Minesweeper for one: a 9×9 field with ten mines. The mines are laid
//! after the first reveal, away from it, so the first step is always safe.
//! A move is `{ "act": "reveal", "cell": n }` or `{ "act": "flag", "cell": n }`
//! (flagging again unflags). Revealing a mine loses; revealing every safe
//! cell wins. Watchers see what the player sees: counts, flags and, once
//! it is over, the mines.

use serde_json::{Value, json};

use super::{Game, Outcome, Random};

pub const SIZE: usize = 9;
pub const MINES: usize = 10;
const CELLS: usize = SIZE * SIZE;

/// What a cell shows: hidden, flagged, a count, or (over) a mine.
const HIDDEN: i64 = -1;
const FLAGGED: i64 = -2;
const MINE: i64 = 9;

pub struct Mines {
    mines: Vec<bool>,
    revealed: Vec<bool>,
    flagged: Vec<bool>,
    placed: bool,
    exploded: Option<usize>,
    outcome: Option<Outcome>,
}

fn neighbours(cell: usize) -> impl Iterator<Item = usize> {
    let (row, col) = ((cell / SIZE) as isize, (cell % SIZE) as isize);
    (-1isize..=1).flat_map(move |dr| {
        (-1isize..=1).filter_map(move |dc| {
            if dr == 0 && dc == 0 {
                return None;
            }
            let (r, c) = (row + dr, col + dc);
            (r >= 0 && c >= 0 && r < SIZE as isize && c < SIZE as isize)
                .then(|| r as usize * SIZE + c as usize)
        })
    })
}

impl Mines {
    pub fn new(_random: &mut dyn Random) -> Self {
        Self {
            mines: vec![false; CELLS],
            revealed: vec![false; CELLS],
            flagged: vec![false; CELLS],
            placed: false,
            exploded: None,
            outcome: None,
        }
    }

    /// Lays the mines anywhere but `safe` and its neighbours.
    fn place(&mut self, safe: usize, random: &mut dyn Random) {
        let keep: Vec<usize> = std::iter::once(safe).chain(neighbours(safe)).collect();
        let mut open: Vec<usize> = (0..CELLS).filter(|c| !keep.contains(c)).collect();
        for _ in 0..MINES.min(open.len()) {
            let pick = random.below(open.len() as u64) as usize;
            self.mines[open.swap_remove(pick)] = true;
        }
        self.placed = true;
    }

    fn count(&self, cell: usize) -> i64 {
        neighbours(cell).filter(|&n| self.mines[n]).count() as i64
    }

    fn reveal(&mut self, cell: usize) {
        if self.revealed[cell] || self.flagged[cell] {
            return;
        }
        let mut stack = vec![cell];
        while let Some(c) = stack.pop() {
            if self.revealed[c] || self.flagged[c] {
                continue;
            }
            self.revealed[c] = true;
            if !self.mines[c] && self.count(c) == 0 {
                stack.extend(neighbours(c).filter(|&n| !self.revealed[n] && !self.mines[n]));
            }
        }
    }

    fn cleared(&self) -> bool {
        (0..CELLS).all(|c| self.mines[c] || self.revealed[c])
    }
}

impl Game for Mines {
    fn turn(&self) -> Option<usize> {
        self.outcome.is_none().then_some(0)
    }

    fn apply(
        &mut self,
        _seat: usize,
        action: &Value,
        random: &mut dyn Random,
    ) -> Result<(), &'static str> {
        let cell = action
            .get("cell")
            .and_then(Value::as_u64)
            .filter(|c| (*c as usize) < CELLS)
            .ok_or("no such cell")? as usize;
        match action.get("act").and_then(Value::as_str) {
            Some("flag") => {
                if self.revealed[cell] {
                    return Err("that cell is open already");
                }
                self.flagged[cell] = !self.flagged[cell];
                Ok(())
            }
            Some("reveal") => {
                if self.revealed[cell] {
                    return Err("that cell is open already");
                }
                if self.flagged[cell] {
                    return Err("unflag it first");
                }
                if !self.placed {
                    self.place(cell, random);
                }
                if self.mines[cell] {
                    self.revealed[cell] = true;
                    self.exploded = Some(cell);
                    self.outcome = Some(Outcome::Lost);
                } else {
                    self.reveal(cell);
                    if self.cleared() {
                        self.outcome = Some(Outcome::Win { seat: 0 });
                    }
                }
                Ok(())
            }
            _ => Err("reveal or flag"),
        }
    }

    fn outcome(&self) -> Option<Outcome> {
        self.outcome.clone()
    }

    fn view(&self) -> Value {
        let over = self.outcome.is_some();
        let cells: Vec<i64> = (0..CELLS)
            .map(|c| {
                if over && self.mines[c] {
                    MINE
                } else if self.revealed[c] {
                    self.count(c)
                } else if self.flagged[c] {
                    FLAGGED
                } else {
                    HIDDEN
                }
            })
            .collect();
        json!({
            "size": SIZE,
            "mines": MINES,
            "flags": self.flagged.iter().filter(|f| **f).count(),
            "cells": cells,
            "exploded": self.exploded,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::table::server::games::tests::Fixed;

    fn reveal(game: &mut Mines, cell: usize, random: &mut dyn Random) -> Result<(), &'static str> {
        game.apply(0, &json!({ "act": "reveal", "cell": cell }), random)
    }

    /// Picks that scatter the mines when the first step is in the bottom
    /// right corner (cell 80): they land on 1, 9, 10, 20, 30, 40, 50, 60, 75
    /// and 74, so cell 0 is walled in and stays hidden after the flood.
    fn scattered() -> Fixed {
        Fixed([1, 9, 10, 20, 30, 40, 50, 60, 20, 30].into())
    }

    #[test]
    fn the_first_step_is_safe_and_mines_keep_their_distance() {
        let mut game = Mines::new(&mut Fixed(Default::default()));
        let mut random = scattered();
        reveal(&mut game, 80, &mut random).unwrap();
        assert!(game.placed);
        assert_eq!(game.mines.iter().filter(|m| **m).count(), MINES);
        assert!(!game.mines[80]);
        assert!(neighbours(80).all(|n| !game.mines[n]));
        assert!(game.revealed[80]);
        assert_eq!(game.outcome(), None);
        // Hidden cells show as hidden, open ones as counts, never the mines.
        let view = game.view();
        let cells = view["cells"].as_array().unwrap();
        assert_eq!(cells[0], json!(HIDDEN), "walled in by mines 1, 9 and 10");
        assert_eq!(cells[80], json!(0));
        assert!(cells.iter().all(|c| c != &json!(MINE)));
    }

    #[test]
    fn stepping_on_a_mine_loses_and_reveals_them_all() {
        let mut game = Mines::new(&mut Fixed(Default::default()));
        let mut random = scattered();
        reveal(&mut game, 80, &mut random).unwrap();
        assert!(game.mines[1]);
        reveal(&mut game, 1, &mut random).unwrap();
        assert_eq!(game.outcome(), Some(Outcome::Lost));
        let view = game.view();
        assert_eq!(view["exploded"], json!(1));
        assert_eq!(
            view["cells"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|c| **c == json!(MINE))
                .count(),
            MINES
        );
        assert_eq!(
            reveal(&mut game, 80, &mut random),
            Err("that cell is open already")
        );
    }

    #[test]
    fn clearing_every_safe_cell_wins_and_flags_are_respected() {
        let mut game = Mines::new(&mut Fixed(Default::default()));
        let mut random = scattered();
        game.apply(0, &json!({ "act": "flag", "cell": 5 }), &mut random)
            .unwrap();
        assert_eq!(game.view()["cells"][5], json!(FLAGGED));
        assert_eq!(game.view()["flags"], json!(1));
        assert_eq!(reveal(&mut game, 5, &mut random), Err("unflag it first"));
        game.apply(0, &json!({ "act": "flag", "cell": 5 }), &mut random)
            .unwrap();
        reveal(&mut game, 80, &mut random).unwrap();
        assert_eq!(game.outcome(), None);
        for cell in 0..CELLS {
            if !game.mines[cell] && !game.revealed[cell] {
                reveal(&mut game, cell, &mut random).unwrap();
            }
        }
        assert_eq!(game.outcome(), Some(Outcome::Win { seat: 0 }));
        assert_eq!(game.turn(), None);
        assert_eq!(
            game.apply(0, &json!({ "act": "poke", "cell": 1 }), &mut random),
            Err("reveal or flag")
        );
    }
}
