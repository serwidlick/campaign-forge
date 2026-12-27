//! An encounter's battle map on a screen: the map picture with its grid and
//! one token per public combatant.
//!
//! The GM selects the encounter and its map for the screen independently
//! of page sharing. Fogged maps are refused. Only combatants ticked Show on
//! screen have a name tag, and a portrait or a letter on their token.
use std::sync::Arc;

use tiny_skia::{FillRule, Mask, Paint, PathBuilder, Pixmap, Rect, Transform};

use super::super::battle as rules;
use super::super::drawing::{self, Shape};
use super::raster::rgba;
use super::text::{self, Style};
use super::tokens;
use super::*;

/// More tokens than this is a mistake, not a fight.
const MAX_TOKENS: usize = 64;
const PARTY: u32 = 0x5a_a9_e6;
const OTHER: u32 = 0xef_6b_6b;
const TURN: u32 = 0xf2_c1_4e;
const INK: u32 = 0x0e_0f_13;

#[derive(Serialize)]
struct Token {
    #[serde(skip)]
    row: usize,
    /// The linked page of a named token. Host only, to follow its portrait.
    #[serde(skip)]
    page: Option<String>,
    #[serde(skip)]
    portrait: Option<String>,
    #[serde(skip)]
    pixels: Option<Arc<Pixmap>>,
    cell: [i64; 2],
    name: Option<String>,
    /// The exact portrait file. Part of what is verified.
    face: Option<[u8; 32]>,
    party: bool,
    down: bool,
    acting: bool,
}

/// Everything drawn over the map picture, in map pixels.
#[derive(Serialize)]
pub(super) struct Board {
    map: [f64; 2],
    pub(super) size: f64,
    offset: [f64; 2],
    color: u32,
    /// The public shapes the GM drew on the map. Part of what is verified.
    drawings: Vec<Shape>,
    tokens: Vec<Token>,
}

impl Board {
    pub(super) fn show_turn(&mut self, encounter: &Element, turn: usize) {
        if let Some(rows) = encounter
            .meta
            .extra
            .get("combatants")
            .and_then(Value::as_array)
        {
            for token in &mut self.tokens {
                token.acting = rules::shares_turn(rows, turn, token.row);
            }
        }
    }

    /// Tokens the GM has not ticked Show on screen for, or whose name the
    /// screen cannot draw. The editor says why they are plain discs.
    pub(super) fn blank(&self) -> usize {
        self.tokens.iter().filter(|t| t.name.is_none()).count()
    }

    pub(super) fn pages(&self) -> impl Iterator<Item = String> {
        self.tokens.iter().filter_map(|token| token.page.clone())
    }

    pub(super) fn cell_px(&self, canvas: [u32; 2], item: &SceneItem) -> f32 {
        let scale = raster::fit_scale(item, self.map, raster::frame_size(canvas, item));
        (self.size * scale) as f32
    }

    // The grid coordinates and artwork must refer to the same pixel space.
    pub(super) fn check_image(&self, image: &Pixmap) -> Result<(), String> {
        if self.map != [f64::from(image.width()), f64::from(image.height())] {
            return Err("The battle map dimensions no longer match its picture. Check the artwork and grid in Maps.".into());
        }
        Ok(())
    }
}

pub(super) fn check_size(cell: f32) -> Result<(), String> {
    if !cell.is_finite() || cell < 2.0 {
        return Err(
            "Enlarge the battle map frame or zoom in until each grid cell is at least 2 px.".into(),
        );
    }
    Ok(())
}

fn grid_color(board: &Value) -> u32 {
    let hex = board["grid"]["color"]
        .as_str()
        .and_then(|color| color.strip_prefix('#'))
        .unwrap_or_default();
    let wide = match hex.len() {
        6 => hex.to_owned(),
        3 => hex.chars().flat_map(|c| [c, c]).collect(),
        _ => return 0,
    };
    u32::from_str_radix(&wide, 16).unwrap_or(0)
}

/// The map a battle layer is played on, straight from disk. This only says
/// which page to load: `Sources::battle` reads the reference again from the
/// verified encounter and refuses anything that does not match.
pub(super) fn map_hint(state: &AppState, encounter: &str) -> Option<String> {
    let page = state.read_element(encounter).ok()?;
    rules::map_of(&page.meta.kind, &page.meta.extra)
}

impl Sources {
    /// The public board of an encounter: the id of its map, for the caller to
    /// load through the ordinary picture checks, and what is drawn over it.
    pub(super) fn battle(
        &self,
        state: &AppState,
        item: &SceneItem,
        hash: &mut Sha256,
        draw: bool,
    ) -> Result<(&str, Board), ItemIssue> {
        let id = item.source_id.as_deref().unwrap_or_default();
        let (map, mut board) = self
            .battle_sources(id, hash)
            .map_err(|message| ItemIssue::new(item, "source", message))?;
        if board.tokens.len() > MAX_TOKENS {
            return Err(ItemIssue::new(
                item,
                "tokens",
                "Place at most 64 visible tokens on the battle map in Encounters.",
            ));
        }
        let portraits = board
            .tokens
            .iter()
            .filter_map(|token| token.portrait.clone())
            .collect();
        let faces = self
            .faces(state, &portraits, draw)
            .map_err(|message| ItemIssue::new(item, "source", message))?;
        for token in &mut board.tokens {
            if let Some(face) = token.portrait.as_ref().and_then(|path| faces.get(path)) {
                token.face = Some(face.digest);
                token.pixels.clone_from(&face.pixels);
            }
        }
        bind(hash, &board).map_err(|message| ItemIssue::new(item, "source", message))?;
        Ok((map, board))
    }

    fn battle_sources(&self, id: &str, hash: &mut Sha256) -> Result<(&str, Board), String> {
        let element = self.scene_page(id)?;
        if element.meta.kind != "encounter" {
            return Err("Choose an encounter.".into());
        }
        bind(hash, &(id, scene_revision(element)?))?;
        let data = &element.meta.extra;
        let map_id = data
            .get("battle")
            .and_then(|battle| battle.get("map"))
            .and_then(Value::as_str)
            .ok_or("In Encounters, choose a battle map for this encounter.")?;
        let map = self.scene_page(map_id)?;
        if map.meta.kind != "map" {
            return Err("Choose a battle map in Encounters.".into());
        }
        if map.meta.extra.contains_key("fog") {
            return Err("Choose a battle map without fog of war in Encounters.".into());
        }
        if map
            .meta
            .extra
            .get("image")
            .and_then(Value::as_str)
            .is_none_or(str::is_empty)
        {
            return Err("Add artwork to the battle map in Maps.".into());
        }
        let grid = rules::board_of(&map.meta.extra)
            .ok_or("Check the battle map artwork and set a grid of at least 8 pixels in Maps.")?;
        let mut board = Board {
            map: [
                grid["width"].as_f64().unwrap_or_default(),
                grid["height"].as_f64().unwrap_or_default(),
            ],
            size: grid["grid"]["size"].as_f64().unwrap_or_default(),
            offset: [
                grid["grid"]["offsetX"].as_f64().unwrap_or_default(),
                grid["grid"]["offsetY"].as_f64().unwrap_or_default(),
            ],
            color: grid_color(&grid),
            drawings: drawing::public(&map.meta.extra),
            tokens: Vec::new(),
        };
        let rows = data
            .get("combatants")
            .and_then(Value::as_array)
            .map_or(&[][..], Vec::as_slice);
        let running = data.get("status").and_then(Value::as_str) == Some("running");
        let turn = data.get("turn").and_then(Value::as_u64).unwrap_or(0) as usize;
        for (index, row) in rows.iter().enumerate() {
            let Some(cell) = row
                .get("pos")
                .and_then(|pos| serde_json::from_value::<[i64; 2]>(pos.clone()).ok())
                .filter(|cell| rules::on_map(&grid, *cell))
            else {
                continue;
            };
            if !super::super::public_combatant(row) {
                continue;
            }
            let name = initiative::display_name(row)
                .filter(|name| text::valid_caption(name) && name.chars().count() <= 64);
            let mut party = false;
            let mut page = None;
            let mut portrait = None;
            if let Some(link) = row.get("element").filter(|v| !v.is_null()) {
                let link = link.as_str().unwrap_or("");
                let Some(is_character) = self.combatant_link(link)? else {
                    continue;
                };
                // Whether the token appears depends on this link, and so does
                // which side it is drawn on.
                bind(hash, &link)?;
                party = is_character;
                if let Some(name) = name {
                    portrait = self
                        .links
                        .get(&link.to_ascii_lowercase())
                        .and_then(|page| page.likeness.as_ref())
                        .filter(|page| tokens::own_name(name, &page.name))
                        .map(|page| page.path.clone());
                    // Also without a portrait: the GM can add one mid-fight.
                    page = Some(link.to_ascii_lowercase());
                }
            }
            board.tokens.push(Token {
                row: index,
                page,
                portrait,
                pixels: None,
                cell,
                name: name.map(str::to_owned),
                face: None,
                party,
                down: row.get("down") == Some(&Value::Bool(true)),
                acting: running && rules::shares_turn(rows, turn, index),
            });
            // One extra eligible token distinguishes overflow from an exact
            // fit. Hidden, restricted and unplaced rows never use a place.
            if board.tokens.len() > MAX_TOKENS {
                break;
            }
        }
        Ok((map_id, board))
    }
}

fn disc(tile: &mut Pixmap, x: f32, y: f32, radius: f32, paint: &Paint<'_>) {
    if let Some(path) = PathBuilder::from_circle(x, y, radius) {
        tile.fill_path(&path, paint, FillRule::Winding, Transform::identity(), None);
    }
}

/// Draws the grid and tokens over a map picture already painted on `tile`
/// with the transform `[x, y, scale]` from map pixels to tile pixels.
/// Everything scales with the map, so a token always fills one square.
pub(super) fn draw(tile: &mut Pixmap, board: &Board, [left, top, scale]: [f64; 3]) {
    let cell = (board.size * scale) as f32;
    // Lines stay inside the map picture, never over the letterbox, and sit
    // on whole pixels: tiny-skia cannot fill a rectangle thinner than one.
    let edge = |limit: u32, at: f64| at.round().clamp(0.0, f64::from(limit)) as f32;
    let (x0, x1) = (
        edge(tile.width(), left),
        edge(tile.width(), left + board.map[0] * scale),
    );
    let (y0, y1) = (
        edge(tile.height(), top),
        edge(tile.height(), top + board.map[1] * scale),
    );
    let weight = (cell / 40.0).round().clamp(1.0, 4.0);
    let line = rgba(board.color, 140);
    let mut fill = |x: f32, y: f32, w: f32, h: f32| {
        if let Some(rect) = Rect::from_xywh(x, y, w, h) {
            tile.fill_rect(rect, &line, Transform::identity(), None);
        }
    };
    let lines = |offset: f64, length: f64| {
        let first = offset.rem_euclid(board.size);
        (0..)
            .map(move |n| first + f64::from(n) * board.size)
            .take_while(move |at| *at <= length)
    };
    for at in lines(board.offset[0], board.map[0]) {
        let x = ((left + at * scale) as f32 - weight / 2.0).round();
        if x >= x0 && x + weight <= x1 {
            fill(x, y0, weight, y1 - y0);
        }
    }
    for at in lines(board.offset[1], board.map[1]) {
        let y = ((top + at * scale) as f32 - weight / 2.0).round();
        if y >= y0 && y + weight <= y1 {
            fill(x0, y, x1 - x0, weight);
        }
    }
    // Shapes are in map pixels and never spill over the letterbox.
    let place = Transform::from_row(
        scale as f32,
        0.0,
        0.0,
        scale as f32,
        left as f32,
        top as f32,
    );
    let inside = Rect::from_ltrb(x0, y0, x1, y1).and_then(|rect| {
        let mut clip = Mask::new(tile.width(), tile.height())?;
        clip.fill_path(
            &PathBuilder::from_rect(rect),
            FillRule::Winding,
            false,
            Transform::identity(),
        );
        Some(clip)
    });
    drawing::paint(tile, &board.drawings, place, inside.as_ref());
    let centre = |token: &Token| {
        let at = |origin: f64, offset: f64, index: i64| {
            (origin + (offset + (index as f64 + 0.5) * board.size) * scale) as f32
        };
        [
            at(left, board.offset[0], token.cell[0]),
            at(top, board.offset[1], token.cell[1]),
        ]
    };
    for token in &board.tokens {
        let [x, y] = centre(token);
        let radius = cell * 0.42;
        let outside = |at: f32, edge: u32| at + cell < 0.0 || at - cell > edge as f32;
        if outside(x, tile.width()) || outside(y, tile.height()) {
            continue;
        }
        let alpha = if token.down { 115 } else { 255 };
        if token.acting {
            disc(tile, x, y, radius * 1.16, &rgba(TURN, alpha));
        }
        let side = if token.party { PARTY } else { OTHER };
        disc(tile, x, y, radius, &rgba(INK, alpha));
        disc(tile, x, y, radius * 0.92, &rgba(side, alpha));
        if let Some(face) = &token.pixels {
            disc(tile, x, y, radius * 0.84, &rgba(INK, alpha));
            tokens::portrait(tile, face, [x, y], radius * 0.82, alpha);
            continue;
        }
        disc(tile, x, y, radius * 0.76, &rgba(INK, alpha));
        let initial: Option<String> = token
            .name
            .as_ref()
            .and_then(|name| name.chars().find(|c| c.is_alphanumeric()))
            .map(|c| c.to_uppercase().collect());
        if let Some(initial) = &initial {
            let size = radius * 0.95;
            let advance = text::measure(initial, size);
            text::line(
                tile,
                initial,
                size,
                x - advance / 2.0,
                y - size * 0.58,
                Style::Label([232, 230, 225]),
            );
        }
    }
    // Above every token, so a neighbour never covers a name.
    for token in &board.tokens {
        let Some(name) = &token.name else { continue };
        let gap = board
            .tokens
            .iter()
            .filter(|other| other.name.is_some() && other.cell[1] == token.cell[1])
            .map(|other| (other.cell[0] - token.cell[0]).abs())
            .filter(|squares| *squares > 0)
            .min();
        tokens::tag(tile, name, centre(token), cell, gap, token.down);
    }
}
