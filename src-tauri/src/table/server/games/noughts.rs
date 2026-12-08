//! Noughts and crosses: two players, a 3×3 board, three in a row wins.
//! Seat 0 plays first. A move is `{ "cell": 0..9 }`, row by row.

use serde_json::{Value, json};

use super::{Game, Outcome, Random};

const LINES: [[usize; 3]; 8] = [
    [0, 1, 2],
    [3, 4, 5],
    [6, 7, 8],
    [0, 3, 6],
    [1, 4, 7],
    [2, 5, 8],
    [0, 4, 8],
    [2, 4, 6],
];

pub struct Noughts {
    board: [Option<usize>; 9],
    turn: usize,
    outcome: Option<Outcome>,
    last: Option<usize>,
}

impl Noughts {
    pub fn new() -> Self {
        Self {
            board: [None; 9],
            turn: 0,
            outcome: None,
            last: None,
        }
    }

    fn winner(&self) -> Option<usize> {
        LINES.iter().find_map(|line| {
            let first = self.board[line[0]]?;
            line.iter()
                .all(|&c| self.board[c] == Some(first))
                .then_some(first)
        })
    }
}

impl Game for Noughts {
    fn turn(&self) -> Option<usize> {
        self.outcome.is_none().then_some(self.turn)
    }

    fn apply(
        &mut self,
        seat: usize,
        action: &Value,
        _random: &mut dyn Random,
    ) -> Result<(), &'static str> {
        let cell = action
            .get("cell")
            .and_then(Value::as_u64)
            .filter(|c| *c < 9)
            .ok_or("no such square")? as usize;
        if self.board[cell].is_some() {
            return Err("that square is taken");
        }
        self.board[cell] = Some(seat);
        self.last = Some(cell);
        if let Some(winner) = self.winner() {
            self.outcome = Some(Outcome::Win { seat: winner });
        } else if self.board.iter().all(Option::is_some) {
            self.outcome = Some(Outcome::Draw);
        } else {
            self.turn = 1 - seat;
        }
        Ok(())
    }

    fn outcome(&self) -> Option<Outcome> {
        self.outcome.clone()
    }

    fn view(&self) -> Value {
        json!({
            "board": self.board,
            "last": self.last,
            "line": self.winner().and_then(|w| {
                LINES.iter().find(|line| line.iter().all(|&c| self.board[c] == Some(w)))
            }),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::table::server::games::Entropy;

    fn play(game: &mut Noughts, moves: &[(usize, usize)]) {
        for &(seat, cell) in moves {
            game.apply(seat, &json!({ "cell": cell }), &mut Entropy)
                .unwrap();
        }
    }

    #[test]
    fn three_in_a_row_wins_and_the_line_is_reported() {
        let mut game = Noughts::new();
        play(&mut game, &[(0, 4), (1, 0), (0, 2), (1, 8), (0, 6)]);
        assert_eq!(game.outcome(), Some(Outcome::Win { seat: 0 }));
        assert_eq!(game.turn(), None);
        assert_eq!(game.view()["line"], json!([2, 4, 6]));
    }

    #[test]
    fn a_full_board_with_no_line_is_a_draw() {
        let mut game = Noughts::new();
        play(
            &mut game,
            &[
                (0, 0),
                (1, 1),
                (0, 2),
                (1, 4),
                (0, 3),
                (1, 5),
                (0, 7),
                (1, 6),
                (0, 8),
            ],
        );
        assert_eq!(game.outcome(), Some(Outcome::Draw));
    }

    #[test]
    fn bad_squares_are_refused() {
        let mut game = Noughts::new();
        assert_eq!(
            game.apply(0, &json!({ "cell": 9 }), &mut Entropy),
            Err("no such square")
        );
        assert_eq!(
            game.apply(0, &json!({}), &mut Entropy),
            Err("no such square")
        );
        play(&mut game, &[(0, 4)]);
        assert_eq!(
            game.apply(1, &json!({ "cell": 4 }), &mut Entropy),
            Err("that square is taken")
        );
        assert_eq!(game.turn(), Some(1));
    }
}
