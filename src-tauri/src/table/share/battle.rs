//! The battle board of an encounter: what players are told about the map a
//! fight is played on, and whether a player may move a token.
//!
//! An encounter names its map privately (`battle.map`). Players never get
//! that reference or the map page. They get a `board`: the picture, its size,
//! its grid and the public shapes drawn on it (`drawing.rs`), which is all a
//! fight needs. Pins, routes, territories and everything else on the map
//! stay with the GM unless the map is shared in its own right.

use std::collections::HashMap;

use serde_json::{Value, json};

use super::drawing;

use crate::storage::{Extra, TableEntry};

/// The key players read the board from. Never trusted from disk.
pub(super) const BOARD: &str = "board";
/// The smallest cell the editor accepts (`MIN_GRID_SIZE` in map-model.ts).
const MIN_CELL: f64 = 8.0;
/// No battle map has this many squares along a side.
const MAX_CELL_INDEX: i64 = 100_000;

/// Why a player's move was turned down, in words for that player.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    NotShared,
    NotRunning,
    NotYours,
    NotYourTurn,
    NoBoard,
    OffMap,
}

impl Refusal {
    pub fn message(self) -> &'static str {
        match self {
            Self::NotShared => "This encounter is not shared with you.",
            Self::NotRunning => "Tokens can be moved once the encounter is running.",
            Self::NotYours => "This token is not yours to move.",
            Self::NotYourTurn => "Wait for your turn to move.",
            Self::NoBoard => "This encounter has no battle map to move on.",
            Self::OffMap => "That square is not on the map.",
        }
    }
}

fn number(value: Option<&Value>) -> Option<f64> {
    value.and_then(Value::as_f64).filter(|n| n.is_finite())
}

/// The board a map makes, or `None` when it cannot be one: no picture, no
/// size, no usable grid, a fogged map (its picture is protected) or a picture
/// kept for screens only.
pub(super) fn board_of(map: &Extra) -> Option<Value> {
    if map.contains_key("fog") {
        return None;
    }
    let image = map.get("image").and_then(Value::as_str)?;
    if image.is_empty()
        || image
            .replace('\\', "/")
            .to_ascii_lowercase()
            .starts_with("assets/screen/")
    {
        return None;
    }
    let width = number(map.get("width")).filter(|n| *n > 0.0)?;
    let height = number(map.get("height")).filter(|n| *n > 0.0)?;
    let grid = map.get("grid").and_then(Value::as_object)?;
    let size = number(grid.get("size")).filter(|n| *n >= MIN_CELL)?;
    let offset = |key| number(grid.get(key)).unwrap_or(0.0).rem_euclid(size);
    let mut lines = json!({
        "size": size,
        "offsetX": offset("offsetX"),
        "offsetY": offset("offsetY"),
    });
    if let Some(color) = grid.get("color").and_then(Value::as_str) {
        lines["color"] = json!(color);
    }
    let mut board = json!({ "image": image, "width": width, "height": height, "grid": lines });
    // What the GM drew on the map is part of its picture.
    let drawings = drawing::public(map, None);
    if !drawings.is_empty() {
        board[drawing::KEY] = drawing::values(&drawings);
    }
    Some(board)
}

/// Every map that can be a board, by id. A map with conflict copies is not
/// one: there is no telling which copy the GM means.
pub(super) fn boards(entries: &[TableEntry]) -> HashMap<String, Value> {
    let mut out = HashMap::new();
    for entry in entries {
        let meta = &entry.summary.meta;
        if meta.kind != "map" {
            continue;
        }
        if entry.duplicate {
            out.insert(meta.id.clone(), None);
        } else {
            out.entry(meta.id.clone())
                .or_insert_with(|| board_of(&meta.extra));
        }
    }
    out.into_iter()
        .filter_map(|(id, board)| Some((id, board?)))
        .collect()
}

/// The map an encounter is played on, read before the reference is removed.
pub(super) fn map_of(kind: &str, extra: &Extra) -> Option<String> {
    if kind != "encounter" {
        return None;
    }
    extra
        .get("battle")
        .and_then(Value::as_object)
        .and_then(|battle| battle.get("map"))
        .and_then(Value::as_str)
        .map(str::to_owned)
}

/// Replaces whatever a page says its board is with the real one, if any.
pub(super) fn project(extra: &mut Extra, map: Option<&str>, boards: &HashMap<String, Value>) {
    extra.remove(BOARD);
    if let Some(board) = map.and_then(|id| boards.get(id)) {
        extra.insert(BOARD.to_owned(), board.clone());
    }
}

/// The picture of the board on a player's copy of an encounter.
pub(super) fn image<'a>(kind: &str, extra: &'a Extra) -> Option<&'a str> {
    if kind != "encounter" {
        return None;
    }
    extra.get(BOARD)?.get("image")?.as_str()
}

/// A token may stand on any cell whose centre is on the picture.
pub(super) fn on_map(board: &Value, [col, row]: [i64; 2]) -> bool {
    let Some(grid) = board.get("grid") else {
        return false;
    };
    let (Some(size), Some(width), Some(height)) = (
        number(grid.get("size")),
        number(board.get("width")),
        number(board.get("height")),
    ) else {
        return false;
    };
    if col.abs() > MAX_CELL_INDEX || row.abs() > MAX_CELL_INDEX {
        return false;
    }
    let centre =
        |offset: Option<f64>, index: i64| offset.unwrap_or(0.0) + (index as f64 + 0.5) * size;
    let x = centre(number(grid.get("offsetX")), col);
    let y = centre(number(grid.get("offsetY")), row);
    (0.0..=width).contains(&x) && (0.0..=height).contains(&y)
}

/// Initiative as the editor reads it: a number or numeric text, rounded.
fn initiative(row: &Value) -> Option<i64> {
    let value = row.get("initiative")?;
    let number = match value {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.trim().parse::<f64>().ok(),
        _ => None,
    };
    number.filter(|n| n.is_finite()).map(|n| n.round() as i64)
}

fn down(row: &Value) -> bool {
    row.get("down") == Some(&Value::Bool(true))
}

/// Whether the combatant at `index` acts now: it is their turn, or they are
/// standing and tied on initiative with whoever's turn it is.
pub(super) fn shares_turn(rows: &[Value], turn: usize, index: usize) -> bool {
    let Some(row) = rows.get(index) else {
        return false;
    };
    index == turn
        || rows.get(turn).is_some_and(|current| {
            !down(row) && initiative(current).is_some() && initiative(current) == initiative(row)
        })
}

/// Decides a player's move. `encounter` is the GM's copy, `board` the one
/// that player is served, and `owns` says whether a character page is theirs.
/// Returns the index of the combatant to move.
///
/// A player moves their own character's token, on a running encounter, on
/// their turn. Combatants tied on initiative with the one whose turn it is
/// share that turn.
pub(super) fn check_move(
    encounter: &Extra,
    board: Option<&Value>,
    combatant: &str,
    cell: [i64; 2],
    owns: impl Fn(&str) -> bool,
) -> Result<usize, Refusal> {
    if encounter.get("status").and_then(Value::as_str) != Some("running") {
        return Err(Refusal::NotRunning);
    }
    let rows = encounter
        .get("combatants")
        .and_then(Value::as_array)
        .ok_or(Refusal::NotYours)?;
    let mut matches = rows
        .iter()
        .enumerate()
        .filter(|(_, row)| row.get("id").and_then(Value::as_str) == Some(combatant));
    // An ambiguous id cannot be moved safely.
    let (Some((index, row)), None) = (matches.next(), matches.next()) else {
        return Err(Refusal::NotYours);
    };
    let theirs = super::public_combatant(row)
        && row.get("element").and_then(Value::as_str).is_some_and(owns);
    if !theirs {
        return Err(Refusal::NotYours);
    }
    let turn = encounter.get("turn").and_then(Value::as_u64).unwrap_or(0) as usize;
    if !shares_turn(rows, turn, index) {
        return Err(Refusal::NotYourTurn);
    }
    let board = board.ok_or(Refusal::NoBoard)?;
    if !on_map(board, cell) {
        return Err(Refusal::OffMap);
    }
    Ok(index)
}

#[cfg(test)]
mod tests {
    use super::super::{Viewer, shared_asset_paths, shared_summaries, token_move};
    use super::*;
    use crate::storage::{AppState, SaveElementInput};

    fn extra(value: Value) -> Extra {
        serde_json::from_value(value).unwrap()
    }

    fn map() -> Extra {
        extra(json!({
            "image": "assets/maps/cellar.png",
            "width": 200,
            "height": 100,
            "grid": { "size": 50, "offsetX": 120, "offsetY": -10, "color": "#ffffff" },
            "pins": [{ "id": "p", "x": 1, "y": 1, "label": "Trapdoor" }],
        }))
    }

    fn fight() -> Extra {
        extra(json!({
            "status": "running",
            "turn": 0,
            "combatants": [
                { "id": "a", "element": "ayla", "initiative": 15 },
                { "id": "b", "element": "bram", "initiative": "15" },
                { "id": "c", "element": "cato", "initiative": 9 },
                { "id": "g", "element": "goblin", "initiative": 15 },
                { "id": "h", "element": "ayla", "initiative": 15, "hidden": true },
            ],
        }))
    }

    #[test]
    fn a_board_carries_the_picture_and_grid_and_nothing_else_from_the_map() {
        let board = board_of(&map()).unwrap();
        assert_eq!(
            board,
            json!({
                "image": "assets/maps/cellar.png",
                "width": 200.0,
                "height": 100.0,
                "grid": { "size": 50.0, "offsetX": 20.0, "offsetY": 40.0, "color": "#ffffff" },
            })
        );
    }

    #[test]
    fn drawings_survive_a_save_and_players_get_the_public_ones_with_the_board() {
        let (folder, state, fight, cellar) = table();
        let drawings = json!([
            { "id": "w1", "kind": "wall", "points": "0,0 100,0 100,50", "color": "#2b2b2b",
              "width": 6 },
            { "id": "t1", "kind": "area", "points": "0,0 50,0 50,50", "color": "#3f7a4f",
              "width": 2, "fill": true },
            { "id": "s1", "kind": "wall", "points": "150,0 150,50", "color": "#aa3311",
              "width": 6, "hidden": true, "note": "secret door" },
        ]);
        let mut page = state.read_element(&cellar).unwrap();
        page.meta.extra.insert("drawings".into(), drawings.clone());
        state
            .save_element(SaveElementInput {
                id: page.meta.id,
                name: page.meta.name,
                tags: page.meta.tags,
                body: page.body,
                extra: Some(page.meta.extra),
                base_version: Some(page.version),
            })
            .unwrap();

        // The campaign folder holds every row exactly as the GM drew it.
        assert_eq!(
            state.read_element(&cellar).unwrap().meta.extra["drawings"],
            drawings
        );
        let file = std::fs::read_dir(folder.path().join("elements/map"))
            .unwrap()
            .next()
            .unwrap()
            .unwrap();
        let text = std::fs::read_to_string(file.path()).unwrap();
        assert!(text.contains("0,0 100,0 100,50"), "{text}");

        let shared = shared_summaries(&state, Some(&MIRA)).unwrap();
        let board = &shared
            .iter()
            .find(|p| p.meta.id == fight)
            .unwrap()
            .meta
            .extra[BOARD];
        assert_eq!(
            board["drawings"],
            json!([
                { "id": "w1", "kind": "wall", "points": "0,0 100,0 100,50",
                  "color": "#2b2b2b", "width": 6.0 },
                { "id": "t1", "kind": "area", "points": "0,0 50,0 50,50",
                  "color": "#3f7a4f", "width": 2.0, "fill": true },
            ])
        );
        assert!(!board.to_string().contains("secret"));
    }

    #[test]
    fn a_map_without_a_grid_or_with_a_protected_picture_is_not_a_board() {
        for (key, value) in [
            ("grid", json!(null)),
            ("grid", json!({ "size": 2 })),
            ("width", json!(0)),
            ("image", json!("assets/screen/secret.png")),
            ("image", json!("")),
            ("fog", json!({ "version": 1 })),
        ] {
            let mut map = map();
            map.insert(key.to_owned(), value);
            assert!(board_of(&map).is_none(), "{key}");
        }
    }

    #[test]
    fn players_get_the_real_board_and_never_one_written_into_the_page() {
        let boards = HashMap::from([("cellar".to_owned(), board_of(&map()).unwrap())]);
        let mut page = extra(json!({ "board": { "image": "assets/maps/private.png" } }));
        project(&mut page, None, &boards);
        assert!(!page.contains_key(BOARD));
        project(&mut page, Some("gone"), &boards);
        assert!(!page.contains_key(BOARD));
        project(&mut page, Some("cellar"), &boards);
        assert_eq!(image("encounter", &page), Some("assets/maps/cellar.png"));
        assert_eq!(image("character", &page), None);

        let battle = extra(json!({ "battle": { "map": "cellar" } }));
        assert_eq!(map_of("encounter", &battle).as_deref(), Some("cellar"));
        assert_eq!(map_of("character", &battle), None);
    }

    #[test]
    fn a_player_moves_their_own_token_on_their_turn() {
        let board = board_of(&map());
        let owns = |page: &str| page == "ayla";
        assert_eq!(
            check_move(&fight(), board.as_ref(), "a", [1, 0], owns),
            Ok(0)
        );
        assert_eq!(
            check_move(&fight(), board.as_ref(), "c", [1, 0], |p| p == "cato"),
            Err(Refusal::NotYourTurn)
        );
        assert_eq!(
            check_move(&fight(), board.as_ref(), "g", [1, 0], owns),
            Err(Refusal::NotYours)
        );
        // A hidden combatant is never a player's, even on their own page.
        assert_eq!(
            check_move(&fight(), board.as_ref(), "h", [1, 0], owns),
            Err(Refusal::NotYours)
        );
        assert_eq!(
            check_move(&fight(), board.as_ref(), "missing", [1, 0], owns),
            Err(Refusal::NotYours)
        );
    }

    #[test]
    fn combatants_tied_on_initiative_share_the_turn_unless_down() {
        let board = board_of(&map());
        let owns = |page: &str| page == "bram";
        assert_eq!(
            check_move(&fight(), board.as_ref(), "b", [0, 0], owns),
            Ok(1)
        );
        let mut fallen = fight();
        fallen["combatants"][1]["down"] = json!(true);
        assert_eq!(
            check_move(&fallen, board.as_ref(), "b", [0, 0], owns),
            Err(Refusal::NotYourTurn)
        );
        // Blank initiatives are not a tie.
        let mut blank = fight();
        blank["combatants"][0]["initiative"] = json!(null);
        blank["combatants"][1]["initiative"] = json!(null);
        assert_eq!(
            check_move(&blank, board.as_ref(), "b", [0, 0], owns),
            Err(Refusal::NotYourTurn)
        );
    }

    #[test]
    fn a_move_needs_a_running_fight_a_board_and_a_square_on_the_picture() {
        let board = board_of(&map());
        let owns = |page: &str| page == "ayla";
        let mut planned = fight();
        planned.insert("status".to_owned(), json!("planned"));
        assert_eq!(
            check_move(&planned, board.as_ref(), "a", [0, 0], owns),
            Err(Refusal::NotRunning)
        );
        assert_eq!(
            check_move(&fight(), None, "a", [0, 0], owns),
            Err(Refusal::NoBoard)
        );
        // Offsets 20 and 40: column 3 is centred at 195, column 4 at 245.
        assert_eq!(
            check_move(&fight(), board.as_ref(), "a", [3, 0], owns),
            Ok(0)
        );
        for cell in [[4, 0], [0, 2], [-2, 0], [0, -2], [i64::MAX, 0]] {
            assert_eq!(
                check_move(&fight(), board.as_ref(), "a", cell, owns),
                Err(Refusal::OffMap),
                "{cell:?}"
            );
        }
    }

    /// A campaign on disk with a private battle map, Mira's character, a
    /// goblin, and a shared, running encounter with both on the board.
    fn table() -> (tempfile::TempDir, AppState, String, String) {
        let folder = tempfile::tempdir().unwrap();
        let state = AppState::default();
        state
            .create_campaign(
                folder.path().to_str().unwrap().to_owned(),
                "test".into(),
                None,
            )
            .unwrap();
        let mut cellar = map();
        cellar.insert("image".to_owned(), json!("assets/maps/cellar.png"));
        let cellar = state.create_element("map", "Cellar", Some(cellar)).unwrap();
        let scout = state
            .create_element(
                "character",
                "Scout",
                Some(extra(
                    json!({ "shared": true, "sheet": { "owner": "Mira" } }),
                )),
            )
            .unwrap();
        let goblin = state.create_element("creature", "Goblin", None).unwrap();
        let fight = state
            .create_element(
                "encounter",
                "Cellar fight",
                Some(extra(json!({
                    "shared": true,
                    "status": "running",
                    "round": 1,
                    "turn": 0,
                    "battle": { "map": cellar.meta.id },
                    "combatants": [
                        { "id": "a", "name": "Scout", "element": scout.meta.id,
                          "initiative": 15, "hp": 9, "pos": [0, 0] },
                        { "id": "g", "name": "Goblin", "element": goblin.meta.id,
                          "initiative": 9, "hp": 7, "pos": [1, 0] },
                        { "id": "h", "name": "Lurker", "initiative": 3,
                          "hidden": true, "pos": [2, 0] },
                    ],
                }))),
            )
            .unwrap();
        (folder, state, fight.meta.id, cellar.meta.id)
    }

    /// A player's move as the table applies it: checked, then saved.
    fn move_token(
        state: &AppState,
        encounter: &str,
        viewer: &Viewer<'_>,
        combatant: &str,
        cell: [i64; 2],
    ) -> Result<Result<(), Refusal>, crate::storage::StorageError> {
        Ok(
            match token_move(state, encounter, viewer, combatant, cell)? {
                Ok(input) => state.save_element(input).map(|_| Ok(()))?,
                Err(refusal) => Err(refusal),
            },
        )
    }

    const MIRA: Viewer<'static> = Viewer {
        name: "Mira",
        player_id: None,
    };

    #[test]
    fn a_shared_encounter_brings_its_board_but_not_the_map_or_hidden_tokens() {
        let (_folder, state, fight, cellar) = table();
        let shared = shared_summaries(&state, Some(&MIRA)).unwrap();
        assert!(shared.iter().all(|page| page.meta.id != cellar));
        let page = shared.iter().find(|page| page.meta.id == fight).unwrap();
        let text = serde_json::to_string(&page.meta.extra).unwrap();
        assert!(!text.contains(&cellar), "the map reference stays private");
        assert!(!text.contains("Trapdoor") && !text.contains("Lurker"));
        assert_eq!(
            image("encounter", &page.meta.extra),
            Some("assets/maps/cellar.png")
        );
        assert_eq!(page.meta.extra["combatants"][1]["pos"], json!([1, 0]));
        assert!(page.meta.extra["combatants"][1].get("hp").is_none());
        assert!(
            shared_asset_paths(&state, Some(&MIRA))
                .unwrap()
                .contains("assets/maps/cellar.png")
        );
    }

    #[test]
    fn a_players_move_changes_only_their_tokens_place() {
        let (_folder, state, fight, _) = table();
        assert_eq!(
            move_token(&state, &fight, &MIRA, "a", [3, 0]).unwrap(),
            Ok(())
        );
        let saved = state.read_element(&fight).unwrap();
        let rows = &saved.meta.extra["combatants"];
        assert_eq!(rows[0]["pos"], json!([3, 0]));
        assert_eq!(rows[0]["hp"], json!(9));
        assert_eq!(
            rows[1],
            json!({ "id": "g", "name": "Goblin",
            "element": rows[1]["element"], "initiative": 9, "hp": 7, "pos": [1, 0] })
        );
        assert_eq!(rows[2]["pos"], json!([2, 0]));
        assert!(saved.meta.extra["battle"]["map"].is_string());
    }

    #[test]
    fn the_table_refuses_moves_a_player_is_not_entitled_to() {
        let (_folder, state, fight, _) = table();
        let nia = Viewer {
            name: "Nia",
            player_id: None,
        };
        for (viewer, token, cell, refusal) in [
            (&MIRA, "g", [3, 0], Refusal::NotYours),
            (&MIRA, "h", [3, 0], Refusal::NotYours),
            (&nia, "a", [3, 0], Refusal::NotYours),
            (&MIRA, "a", [9, 9], Refusal::OffMap),
        ] {
            assert_eq!(
                move_token(&state, &fight, viewer, token, cell).unwrap(),
                Err(refusal),
                "{token} {cell:?}"
            );
        }
        assert_eq!(
            move_token(&state, "no-such-encounter", &MIRA, "a", [0, 0]).unwrap(),
            Err(Refusal::NotShared)
        );

        // The goblin's turn: Mira waits.
        let mut page = state.read_element(&fight).unwrap();
        page.meta.extra.insert("turn".to_owned(), json!(1));
        let page = state
            .save_element(SaveElementInput {
                id: page.meta.id,
                name: page.meta.name,
                tags: page.meta.tags,
                body: page.body,
                extra: Some(page.meta.extra),
                base_version: Some(page.version),
            })
            .unwrap();
        assert_eq!(
            move_token(&state, &fight, &MIRA, "a", [3, 0]).unwrap(),
            Err(Refusal::NotYourTurn)
        );

        // No longer shared: nothing about the encounter answers.
        let mut extra = page.meta.extra;
        extra.insert("turn".to_owned(), json!(0));
        extra.insert("shared".to_owned(), json!(false));
        state
            .save_element(SaveElementInput {
                id: page.meta.id,
                name: page.meta.name,
                tags: page.meta.tags,
                body: page.body,
                extra: Some(extra),
                base_version: Some(page.version),
            })
            .unwrap();
        assert_eq!(
            move_token(&state, &fight, &MIRA, "a", [3, 0]).unwrap(),
            Err(Refusal::NotShared)
        );
        let rows = state.read_element(&fight).unwrap().meta.extra["combatants"].clone();
        assert_eq!(rows[0]["pos"], json!([0, 0]));
    }
}
