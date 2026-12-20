//! Shapes a GM draws on a map: walls, freehand strokes, rooms and terrain.
//!
//! A drawing is part of the map's picture, so players who may see the map
//! see its drawings, except the ones the GM marked `hidden`. A player is
//! never sent a row from disk. Each public shape is rebuilt from the fields
//! a client can draw, with every coordinate parsed as a number first.
//!
//! On disk (`drawing-model.ts` writes the same rows):
//!
//!   drawings:
//!     - id: k3f9
//!       kind: wall            (wall, stroke, rect, ellipse or area)
//!       points: "70,70 350,70 350,280"     (image pixels, top-left origin)
//!       color: "#2b2b2b"
//!       width: 8              (image pixels)
//!       fill: true            (rect, ellipse and area only)
//!       hidden: true          (GM only)

use serde::Serialize;
use serde_json::{Value, json};

use crate::storage::{
    Extra,
    fog::{Mask, Point},
};

pub(super) const KEY: &str = "drawings";
/// A map with more than this is not drawn by hand. The rest is left out.
const MAX_SHAPES: usize = 2000;
const MAX_POINTS: usize = 40_000;
const MAX_COORDINATE: f64 = 1_000_000.0;
const DEFAULT_COLOR: u32 = 0x2b_2b_2b;
const DEFAULT_WIDTH: f64 = 4.0;
const MAX_WIDTH: f64 = 400.0;
/// How solid a filled shape is, out of 255 (`FILL_OPACITY` in
/// drawing-model.ts).
pub(super) const FILL_ALPHA: u8 = 89;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Kind {
    Wall,
    Stroke,
    Rect,
    Ellipse,
    Area,
}

impl Kind {
    fn read(name: &str) -> Option<Self> {
        Some(match name {
            "wall" => Self::Wall,
            "stroke" => Self::Stroke,
            "rect" => Self::Rect,
            "ellipse" => Self::Ellipse,
            "area" => Self::Area,
            _ => return None,
        })
    }

    fn name(self) -> &'static str {
        match self {
            Self::Wall => "wall",
            Self::Stroke => "stroke",
            Self::Rect => "rect",
            Self::Ellipse => "ellipse",
            Self::Area => "area",
        }
    }

    /// Lines have no inside to fill.
    fn closed(self) -> bool {
        !matches!(self, Self::Wall | Self::Stroke)
    }
}

/// One public shape, in image pixels.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub(super) struct Shape {
    pub id: Option<String>,
    pub kind: Kind,
    pub points: Vec<Point>,
    pub color: u32,
    pub width: f64,
    pub fill: bool,
}

fn points(text: &str) -> Option<Vec<Point>> {
    text.split_ascii_whitespace()
        .map(|pair| {
            let (x, y) = pair.split_once(',')?;
            let read = |n: &str| {
                n.parse::<f64>()
                    .ok()
                    .filter(|n| n.is_finite() && n.abs() <= MAX_COORDINATE)
            };
            Some([read(x)?, read(y)?])
        })
        .collect()
}

fn color(value: Option<&Value>) -> u32 {
    value
        .and_then(Value::as_str)
        .and_then(|text| text.strip_prefix('#'))
        .filter(|hex| hex.len() == 6 && hex.bytes().all(|b| b.is_ascii_hexdigit()))
        .and_then(|hex| u32::from_str_radix(hex, 16).ok())
        .unwrap_or(DEFAULT_COLOR)
}

impl Shape {
    /// The shape a row describes, or `None` for a hidden or unusable row.
    /// Anything but an absent or false `hidden` keeps the row with the GM.
    fn read(row: &Value) -> Option<Self> {
        let fields = row.as_object()?;
        if !matches!(fields.get("hidden"), None | Some(Value::Bool(false))) {
            return None;
        }
        let kind = Kind::read(fields.get("kind")?.as_str()?)?;
        let points = points(fields.get("points")?.as_str()?)?;
        let enough = match kind {
            Kind::Wall | Kind::Stroke => points.len() >= 2,
            Kind::Rect | Kind::Ellipse => points.len() == 2,
            Kind::Area => points.len() >= 3,
        };
        if !enough {
            return None;
        }
        // An id is a short token. Anything else could be a note.
        let id = fields
            .get("id")
            .and_then(Value::as_str)
            .filter(|id| {
                (1..=64).contains(&id.len())
                    && id
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
            })
            .map(str::to_owned);
        Some(Self {
            id,
            kind,
            points,
            color: color(fields.get("color")),
            width: fields
                .get("width")
                .and_then(Value::as_f64)
                .filter(|w| w.is_finite())
                .map_or(DEFAULT_WIDTH, |w| w.clamp(1.0, MAX_WIDTH)),
            fill: kind.closed() && fields.get("fill") == Some(&Value::Bool(true)),
        })
    }

    /// The corners that bound the shape, for a fog check. An ellipse is
    /// tested by its box, which is never smaller than the ellipse.
    fn outline(&self) -> Vec<Point> {
        match self.kind {
            Kind::Rect | Kind::Ellipse => {
                let ([x0, y0], [x1, y1]) = (self.points[0], self.points[1]);
                vec![[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
            }
            _ => self.points.clone(),
        }
    }

    /// The shape as a path in image pixels, for the screen renderer.
    pub fn path(&self) -> Option<tiny_skia::Path> {
        let at = |[x, y]: Point| (x as f32, y as f32);
        let ((x0, y0), (x1, y1)) = (at(self.points[0]), at(self.points[1]));
        match self.kind {
            Kind::Rect => {
                tiny_skia::Rect::from_ltrb(x0.min(x1), y0.min(y1), x0.max(x1), y0.max(y1))
                    .map(tiny_skia::PathBuilder::from_rect)
            }
            Kind::Ellipse => {
                tiny_skia::Rect::from_ltrb(x0.min(x1), y0.min(y1), x0.max(x1), y0.max(y1))
                    .and_then(tiny_skia::PathBuilder::from_oval)
            }
            _ => {
                let mut builder = tiny_skia::PathBuilder::new();
                builder.move_to(x0, y0);
                for point in &self.points[1..] {
                    let (x, y) = at(*point);
                    builder.line_to(x, y);
                }
                if self.kind.closed() {
                    builder.close();
                }
                builder.finish()
            }
        }
    }

    pub fn value(&self) -> Value {
        let points: Vec<_> = self
            .points
            .iter()
            .map(|[x, y]| format!("{x},{y}"))
            .collect();
        let mut row = json!({
            "kind": self.kind.name(),
            "points": points.join(" "),
            "color": format!("#{:06x}", self.color),
            "width": self.width,
        });
        if let Some(id) = &self.id {
            row["id"] = json!(id);
        }
        if self.fill {
            row["fill"] = json!(true);
        }
        row
    }
}

/// The drawings of a map that its viewers may see. Behind a fog mask, only a
/// shape that lies entirely in the revealed part: a wall running into the
/// dark would give the hidden room away.
pub(super) fn public(map: &Extra, mask: Option<&Mask>) -> Vec<Shape> {
    let Some(rows) = map.get(KEY).and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut remaining = MAX_POINTS;
    let mut shapes = Vec::new();
    for shape in rows.iter().filter_map(Shape::read) {
        if shapes.len() == MAX_SHAPES || shape.points.len() > remaining {
            break;
        }
        if mask.is_some_and(|mask| !mask.covers(&shape.outline(), shape.kind.closed())) {
            continue;
        }
        remaining -= shape.points.len();
        shapes.push(shape);
    }
    shapes
}

pub(super) fn values(shapes: &[Shape]) -> Value {
    Value::Array(shapes.iter().map(Shape::value).collect())
}

/// Replaces a map's drawings with the public ones.
pub(super) fn sanitize(map: &mut Extra, mask: Option<&Mask>) {
    if map.contains_key(KEY) {
        let shapes = public(map, mask);
        map.insert(KEY.into(), values(&shapes));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn map(drawings: Value) -> Extra {
        serde_json::from_value(json!({ "drawings": drawings })).unwrap()
    }

    #[test]
    fn a_public_drawing_is_rebuilt_from_what_a_client_can_draw() {
        let mut extra = map(json!([
            { "id": "w1", "kind": "wall", "points": "70,70 350,70.5", "color": "#AA3311",
              "width": 8, "note": "secret door behind this", "fill": true },
            { "id": "r1", "kind": "rect", "points": "0,0 140,70", "fill": true },
        ]));
        sanitize(&mut extra, None);
        assert_eq!(
            extra[KEY],
            json!([
                { "id": "w1", "kind": "wall", "points": "70,70 350,70.5",
                  "color": "#aa3311", "width": 8.0 },
                { "id": "r1", "kind": "rect", "points": "0,0 140,70",
                  "color": "#2b2b2b", "width": 4.0, "fill": true },
            ])
        );
    }

    #[test]
    fn hidden_and_unusable_rows_stay_with_the_gm() {
        let extra = map(json!([
            { "kind": "wall", "points": "0,0 10,10", "hidden": true },
            { "kind": "wall", "points": "0,0 10,10", "hidden": "no" },
            { "kind": "wall", "points": "0,0" },
            { "kind": "wall", "points": "0,0 the vault is here" },
            { "kind": "wall", "points": [{ "x": 0, "y": 0 }, { "x": 1, "y": 1 }] },
            { "kind": "rect", "points": "0,0 10,10 20,20" },
            { "kind": "area", "points": "0,0 10,10" },
            { "kind": "trap", "points": "0,0 10,10" },
            { "kind": "stroke", "points": "0,0 NaN,10" },
            { "kind": "stroke", "points": "0,0 1e9,10" },
            "a note",
            { "kind": "ellipse", "points": "0,0 10,10", "hidden": false,
              "id": "not an id: the cult meets here", "width": 9000, "color": "red" },
        ]));
        let shapes = public(&extra, None);
        assert_eq!(shapes.len(), 1);
        let text = values(&shapes).to_string();
        assert!(!text.contains("cult") && !text.contains("vault"));
        assert_eq!(shapes[0].width, MAX_WIDTH);
        assert_eq!(shapes[0].color, DEFAULT_COLOR);
        assert_eq!(shapes[0].id, None);
    }

    #[test]
    fn a_map_without_drawings_gains_none_and_other_shapes_are_dropped() {
        let mut none = Extra::new();
        sanitize(&mut none, None);
        assert!(!none.contains_key(KEY));
        let mut wrong = map(json!("draw the vault"));
        sanitize(&mut wrong, None);
        assert_eq!(wrong[KEY], json!([]));
    }

    #[test]
    fn only_drawings_inside_the_revealed_part_of_a_fogged_map_are_public() {
        let fogged: Extra = serde_json::from_value(json!({
            "width": 200, "height": 100, "shared": false,
            "fog": {
                "version": 1, "published": true, "imageDigest": "0".repeat(64),
                "revealed": [{ "outer": [[0, 0], [100, 0], [100, 100], [0, 100]] }],
            },
            "drawings": [
                { "id": "in", "kind": "wall", "points": "10,10 90,10" },
                { "id": "out", "kind": "wall", "points": "120,10 190,10" },
                { "id": "across", "kind": "wall", "points": "50,50 150,50" },
                { "id": "room", "kind": "rect", "points": "20,20 80,80", "fill": true },
                { "id": "pool", "kind": "ellipse", "points": "60,60 140,90" },
            ],
        }))
        .unwrap();
        let mask = Mask::read(&fogged).unwrap();
        let ids: Vec<_> = public(&fogged, Some(&mask))
            .into_iter()
            .filter_map(|shape| shape.id)
            .collect();
        assert_eq!(ids, ["in", "room"]);
    }

    #[test]
    fn a_map_is_never_made_to_send_more_than_the_limit() {
        let rows: Vec<_> = (0..MAX_SHAPES + 5)
            .map(|_| json!({ "kind": "wall", "points": "0,0 1,1" }))
            .collect();
        assert_eq!(public(&map(json!(rows)), None).len(), MAX_SHAPES);
        let long = vec!["1,1"; MAX_POINTS + 1].join(" ");
        assert!(public(&map(json!([{ "kind": "stroke", "points": long }])), None).is_empty());
    }
}
