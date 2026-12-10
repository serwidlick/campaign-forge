//! Connect Four: two players drop discs into seven columns of six; four in
//! a line any way wins. Seat 0 plays first. A move is `{ "col": 0..7 }`.
//! The board is listed row by row from the top, so `row * 7 + col`.

use serde_json::{Value, json};

use super::{Game, Outcome, Random};

pub const COLS: usize = 7;
pub const ROWS: usize = 6;

pub struct Connect {
    board: Vec<Option<usize>>,
    turn: usize,
    outcome: Option<Outcome>,
    last: Option<usize>,
    line: Option<[usize; 4]>,
}

impl Connect {
    pub fn new() -> Self {
        Self {
            board: vec![None; COLS * ROWS],
            turn: 0,
            outcome: None,
            last: None,
            line: None,
        }
    }

    fn at(&self, row: isize, col: isize) -> Option<usize> {
        if row < 0 || col < 0 || row >= ROWS as isize || col >= COLS as isize {
            return None;
        }
        self.board[row as usize * COLS + col as usize]
    }

    /// The four cells through `(row, col)` in one colour, if any.
    fn line_through(&self, row: usize, col: usize) -> Option<[usize; 4]> {
        let who = self.board[row * COLS + col]?;
        for (dr, dc) in [(0isize, 1isize), (1, 0), (1, 1), (1, -1)] {
            // Walk back to the start of the run, then count forward.
            let (mut r, mut c) = (row as isize, col as isize);
            while self.at(r - dr, c - dc) == Some(who) {
                r -= dr;
                c -= dc;
            }
            let mut cells = Vec::new();
            while self.at(r, c) == Some(who) {
                cells.push(r as usize * COLS + c as usize);
                r += dr;
                c += dc;
            }
            if cells.len() >= 4 {
                return Some([cells[0], cells[1], cells[2], cells[3]]);
            }
        }
        None
    }
}

impl Game for Connect {
    fn turn(&self) -> Option<usize> {
        self.outcome.is_none().then_some(self.turn)
    }

    fn apply(
        &mut self,
        seat: usize,
        action: &Value,
        _random: &mut dyn Random,
    ) -> Result<(), &'static str> {
        let col = action
            .get("col")
            .and_then(Value::as_u64)
            .filter(|c| (*c as usize) < COLS)
            .ok_or("no such column")? as usize;
        let row = (0..ROWS)
            .rev()
            .find(|row| self.board[row * COLS + col].is_none())
            .ok_or("that column is full")?;
        let cell = row * COLS + col;
        self.board[cell] = Some(seat);
        self.last = Some(cell);
        if let Some(line) = self.line_through(row, col) {
            self.line = Some(line);
            self.outcome = Some(Outcome::Win { seat });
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
            "cols": COLS,
            "rows": ROWS,
            "board": self.board,
            "last": self.last,
            "line": self.line,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::table::server::games::Entropy;

    fn drop(game: &mut Connect, seat: usize, col: usize) -> Result<(), &'static str> {
        game.apply(seat, &json!({ "col": col }), &mut Entropy)
    }

    #[test]
    fn discs_fall_to_the_bottom_and_a_full_column_refuses() {
        let mut game = Connect::new();
        drop(&mut game, 0, 3).unwrap();
        assert_eq!(game.view()["board"][5 * COLS + 3], json!(0));
        drop(&mut game, 1, 3).unwrap();
        assert_eq!(game.view()["board"][4 * COLS + 3], json!(1));
        for seat in [0, 1, 0, 1] {
            drop(&mut game, seat, 3).unwrap();
        }
        assert_eq!(drop(&mut game, 0, 3), Err("that column is full"));
        assert_eq!(drop(&mut game, 0, 7), Err("no such column"));
    }

    #[test]
    fn four_in_a_diagonal_wins() {
        let mut game = Connect::new();
        // Seat 0 builds a rising diagonal from column 0; seat 1 stacks under.
        let moves = [
            (0, 0),
            (1, 1),
            (0, 1),
            (1, 2),
            (0, 2),
            (1, 3),
            (0, 2),
            (1, 3),
            (0, 3),
            (1, 6),
            (0, 3),
        ];
        for (seat, col) in moves {
            drop(&mut game, seat, col).unwrap();
        }
        assert_eq!(game.outcome(), Some(Outcome::Win { seat: 0 }));
        let line = game.view()["line"].clone();
        assert_eq!(line.as_array().unwrap().len(), 4);
        assert_eq!(game.turn(), None);
    }

    #[test]
    fn a_full_board_with_no_line_is_a_draw() {
        let mut game = Connect::new();
        // Colour by row and column group of three: runs never reach four.
        for row in (0..ROWS).rev() {
            for col in 0..COLS {
                let seat = (row + col / 3) % 2;
                drop(&mut game, seat, col).unwrap();
                if row > 0 || col + 1 < COLS {
                    assert_eq!(game.outcome(), None, "ended early at {row},{col}");
                }
            }
        }
        assert_eq!(game.outcome(), Some(Outcome::Draw));
        assert_eq!(drop(&mut game, 0, 0), Err("that column is full"));
    }
}
