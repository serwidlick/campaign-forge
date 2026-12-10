//! Dots and boxes: two to four players take turns drawing one side of a
//! box on a grid of dots. Closing the fourth side of a box claims it and
//! earns another turn. When every box is claimed, the most boxes wins.
//!
//! The grid has `SIZE` boxes a side. Edges are numbered: horizontal edges
//! first, `row * SIZE + col` for `row` in `0..=SIZE`, then vertical edges,
//! `SIZE * (SIZE + 1) + row * (SIZE + 1) + col` for `col` in `0..=SIZE`.
//! A move is `{ "edge": n }`.

use serde_json::{Value, json};

use super::{Game, Outcome, Random};

pub const SIZE: usize = 4;
const HORIZONTAL: usize = (SIZE + 1) * SIZE;
const EDGES: usize = 2 * HORIZONTAL;

pub struct Boxes {
    players: usize,
    edges: Vec<Option<usize>>,
    boxes: Vec<Option<usize>>,
    turn: usize,
    outcome: Option<Outcome>,
    last: Option<usize>,
}

fn horizontal(row: usize, col: usize) -> usize {
    row * SIZE + col
}

fn vertical(row: usize, col: usize) -> usize {
    HORIZONTAL + row * (SIZE + 1) + col
}

/// The four edges around box `(row, col)`.
fn sides(row: usize, col: usize) -> [usize; 4] {
    [
        horizontal(row, col),
        horizontal(row + 1, col),
        vertical(row, col),
        vertical(row, col + 1),
    ]
}

impl Boxes {
    pub fn new(players: usize) -> Self {
        Self {
            players: players.max(2),
            edges: vec![None; EDGES],
            boxes: vec![None; SIZE * SIZE],
            turn: 0,
            outcome: None,
            last: None,
        }
    }

    fn scores(&self) -> Vec<usize> {
        let mut scores = vec![0; self.players];
        for owner in self.boxes.iter().flatten() {
            scores[*owner] += 1;
        }
        scores
    }
}

impl Game for Boxes {
    fn turn(&self) -> Option<usize> {
        self.outcome.is_none().then_some(self.turn)
    }

    fn apply(
        &mut self,
        seat: usize,
        action: &Value,
        _random: &mut dyn Random,
    ) -> Result<(), &'static str> {
        let edge = action
            .get("edge")
            .and_then(Value::as_u64)
            .filter(|e| (*e as usize) < EDGES)
            .ok_or("no such side")? as usize;
        if self.edges[edge].is_some() {
            return Err("that side is drawn already");
        }
        self.edges[edge] = Some(seat);
        self.last = Some(edge);
        let mut claimed = false;
        for row in 0..SIZE {
            for col in 0..SIZE {
                let index = row * SIZE + col;
                if self.boxes[index].is_none()
                    && sides(row, col).iter().all(|&e| self.edges[e].is_some())
                {
                    self.boxes[index] = Some(seat);
                    claimed = true;
                }
            }
        }
        if self.boxes.iter().all(Option::is_some) {
            let scores = self.scores();
            let best = *scores.iter().max().unwrap_or(&0);
            let winners: Vec<usize> = (0..self.players).filter(|&s| scores[s] == best).collect();
            self.outcome = Some(match winners.as_slice() {
                [one] => Outcome::Win { seat: *one },
                _ => Outcome::Draw,
            });
        } else if !claimed {
            self.turn = (seat + 1) % self.players;
        }
        Ok(())
    }

    fn outcome(&self) -> Option<Outcome> {
        self.outcome.clone()
    }

    fn view(&self) -> Value {
        json!({
            "size": SIZE,
            "edges": self.edges,
            "boxes": self.boxes,
            "scores": self.scores(),
            "last": self.last,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::table::server::games::Entropy;

    fn draw(game: &mut Boxes, seat: usize, edge: usize) -> Result<(), &'static str> {
        game.apply(seat, &json!({ "edge": edge }), &mut Entropy)
    }

    #[test]
    fn closing_a_box_claims_it_and_keeps_the_turn() {
        let mut game = Boxes::new(2);
        let [top, bottom, left, right] = sides(0, 0);
        draw(&mut game, 0, top).unwrap();
        assert_eq!(game.turn(), Some(1));
        draw(&mut game, 1, bottom).unwrap();
        draw(&mut game, 0, left).unwrap();
        assert_eq!(game.turn(), Some(1));
        draw(&mut game, 1, right).unwrap();
        assert_eq!(game.boxes[0], Some(1));
        assert_eq!(game.turn(), Some(1), "closing a box earns another go");
        assert_eq!(game.scores(), vec![0, 1]);
        assert_eq!(draw(&mut game, 1, right), Err("that side is drawn already"));
        assert_eq!(draw(&mut game, 1, EDGES), Err("no such side"));
    }

    #[test]
    fn the_most_boxes_wins_when_all_are_claimed() {
        let mut game = Boxes::new(3);
        // Seat 2 draws every edge in turn; the hub, not the game, enforces
        // turns, so the test can hand it the pen each time.
        for edge in 0..EDGES {
            draw(&mut game, 2, edge).unwrap();
        }
        assert_eq!(game.scores(), vec![0, 0, SIZE * SIZE]);
        assert_eq!(game.outcome(), Some(Outcome::Win { seat: 2 }));
    }

    #[test]
    fn an_even_split_is_a_draw() {
        let mut game = Boxes::new(2);
        // Left two columns of boxes to seat 0, right two to seat 1: each
        // box's closing edge is drawn by its owner, in column order so the
        // shared vertical edges are drawn last by the right owner only
        // where they close a right-hand box.
        for col in 0..SIZE {
            let owner = if col < SIZE / 2 { 0 } else { 1 };
            for row in 0..SIZE {
                for edge in sides(row, col) {
                    if game.edges[edge].is_none() {
                        draw(&mut game, owner, edge).unwrap();
                    }
                }
            }
        }
        assert_eq!(game.scores(), vec![8, 8]);
        assert_eq!(game.outcome(), Some(Outcome::Draw));
    }
}
