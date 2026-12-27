//! A Roll20 page becomes a Map element: its largest map-layer picture is
//! the image, and the grid, scale, tokens and text labels are rewritten from
//! Roll20's page coordinates into that picture's pixels.

use serde_json::{Map, Value, json};

/// Roll20 measures a page in units of this many pixels.
const UNIT: f64 = 70.0;
/// The map editor refuses smaller cells.
const MIN_GRID_SIZE: f64 = 8.0;
/// A page of hundreds of tokens is a token library, not a map to pin.
const MAX_PINS: usize = 400;
const MAX_LABEL: usize = 80;

const TOKEN_COLOR: &str = "#e69a57";
const LABEL_COLOR: &str = "#cfd4df";

fn number(value: &Value) -> Option<f64> {
    match value {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.trim().parse().ok(),
        _ => None,
    }
    .filter(|n| n.is_finite())
}

fn string<'a>(row: &'a Value, key: &str) -> &'a str {
    row.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn rows<'a>(page: &'a Value, key: &str) -> impl Iterator<Item = &'a Value> {
    page.get(key)
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
}

/// Ids of the pictures on the map layer, largest first. The first one that
/// has a usable file in the export becomes the map's image.
pub(super) fn base_candidates(page: &Value) -> Vec<String> {
    let mut found: Vec<(f64, String)> = rows(page, "graphics")
        .filter(|g| string(g, "layer") == "map")
        .filter_map(|g| {
            let area = number(g.get("width")?)? * number(g.get("height")?)?;
            let id = string(g, "id");
            (area > 0.0 && !id.is_empty()).then(|| (area, id.to_owned()))
        })
        .collect();
    found.sort_by(|a, b| b.0.total_cmp(&a.0));
    found.into_iter().map(|(_, id)| id).collect()
}

/// Where the chosen picture sits on the page, and its real size.
pub(super) struct Base<'a> {
    pub graphic: &'a str,
    /// Campaign-relative path of the imported image.
    pub image: &'a str,
    pub width: u32,
    pub height: u32,
}

/// Page coordinates to image pixels.
struct Frame {
    left: f64,
    top: f64,
    scale_x: f64,
    scale_y: f64,
    width: f64,
    height: f64,
}

impl Frame {
    fn of(page: &Value, base: &Base<'_>) -> Option<Self> {
        let graphic = rows(page, "graphics").find(|g| string(g, "id") == base.graphic)?;
        let width = number(graphic.get("width")?)?;
        let height = number(graphic.get("height")?)?;
        if width <= 0.0 || height <= 0.0 {
            return None;
        }
        // Roll20 positions a graphic by its centre.
        Some(Self {
            left: number(graphic.get("left")?)? - width / 2.0,
            top: number(graphic.get("top")?)? - height / 2.0,
            scale_x: f64::from(base.width) / width,
            scale_y: f64::from(base.height) / height,
            width: f64::from(base.width),
            height: f64::from(base.height),
        })
    }

    fn point(&self, row: &Value) -> Option<(f64, f64)> {
        let x = (number(row.get("left")?)? - self.left) * self.scale_x;
        let y = (number(row.get("top")?)? - self.top) * self.scale_y;
        let inside = (0.0..=self.width).contains(&x) && (0.0..=self.height).contains(&y);
        inside.then(|| (round(x), round(y)))
    }
}

fn round(n: f64) -> f64 {
    (n * 10.0).round() / 10.0
}

fn label(text: &str) -> String {
    let line = text.lines().map(str::trim).find(|l| !l.is_empty());
    let line = line.unwrap_or_default();
    if line.chars().count() > MAX_LABEL {
        let cut: String = line.chars().take(MAX_LABEL - 1).collect();
        format!("{}…", cut.trim_end())
    } else {
        line.to_owned()
    }
}

/// The map's frontmatter fields. `element_of` gives the campaign element a
/// Roll20 character id was imported as; `new_id` names each pin.
pub(super) fn map_fields(
    page: &Value,
    base: &Base<'_>,
    element_of: &dyn Fn(&str) -> Option<String>,
    new_id: &mut dyn FnMut() -> String,
) -> Map<String, Value> {
    let mut fields = Map::new();
    fields.insert("image".into(), json!(base.image));
    fields.insert("width".into(), json!(base.width));
    fields.insert("height".into(), json!(base.height));
    fields.insert("fit".into(), json!("contain"));
    let Some(frame) = Frame::of(page, base) else {
        return fields;
    };

    let unit = UNIT * frame.scale_x;
    let distance = page.get("scale_number").and_then(number).unwrap_or(0.0);
    let unit_name = string(page, "scale_units").trim();
    if distance > 0.0 && unit > 0.0 && !unit_name.is_empty() {
        fields.insert(
            "scale".into(),
            json!({ "pixels": round(unit), "distance": distance, "unit": unit_name }),
        );
    }

    let cell = unit
        * page
            .get("snapping_increment")
            .and_then(number)
            .unwrap_or(0.0);
    let shown = page
        .get("showgrid")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    if shown && string(page, "grid_type") == "square" && cell >= MIN_GRID_SIZE {
        // The page grid starts at the page's corner, not the picture's.
        let offset = |origin: f64, scale: f64| {
            let shift = round((-origin * scale).rem_euclid(cell));
            // A whole cell is no shift at all.
            if shift >= round(cell) {
                0.0
            } else {
                shift.abs()
            }
        };
        let color = string(page, "gridcolor");
        let hex = color.len() == 7
            && color.starts_with('#')
            && color[1..].chars().all(|c| c.is_ascii_hexdigit());
        fields.insert(
            "grid".into(),
            json!({
                "size": round(cell),
                "offsetX": offset(frame.left, frame.scale_x),
                "offsetY": offset(frame.top, frame.scale_y),
                "color": if hex { color } else { "#000000" },
            }),
        );
    }

    let mut pins = Vec::new();
    for token in rows(page, "graphics") {
        if pins.len() >= MAX_PINS {
            break;
        }
        // The map layer is scenery and the walls layer is lighting.
        if !matches!(string(token, "layer"), "objects" | "gmlayer") {
            continue;
        }
        let name = label(string(token, "name"));
        let element = Some(string(token, "represents"))
            .filter(|id| !id.is_empty())
            .and_then(element_of);
        if name.is_empty() && element.is_none() {
            continue;
        }
        let Some((x, y)) = frame.point(token) else {
            continue;
        };
        pins.push(json!({
            "id": new_id(),
            "x": x,
            "y": y,
            "label": name,
            "element": element,
            "shared": false,
            "icon": "dot",
            "color": TOKEN_COLOR,
        }));
    }
    for text in rows(page, "texts") {
        if pins.len() >= MAX_PINS {
            break;
        }
        let name = label(string(text, "text"));
        if name.is_empty() || string(text, "layer") == "walls" {
            continue;
        }
        let Some((x, y)) = frame.point(text) else {
            continue;
        };
        pins.push(json!({
            "id": new_id(),
            "x": x,
            "y": y,
            "label": name,
            "element": null,
            "shared": false,
            "icon": "dot",
            "color": LABEL_COLOR,
        }));
    }
    if !pins.is_empty() {
        fields.insert("pins".into(), Value::Array(pins));
    }
    fields
}

#[cfg(test)]
mod tests {
    use super::{Base, base_candidates, map_fields};
    use serde_json::json;

    fn page() -> serde_json::Value {
        json!({
            "showgrid": true,
            "grid_type": "square",
            "gridcolor": "#434343",
            "snapping_increment": "0.5",
            "scale_number": 20,
            "scale_units": "ft",
            "graphics": [
                { "id": "small", "layer": "map", "left": 10, "top": 10, "width": 20, "height": 20 },
                // 700x1400 page pixels with its corner at (70, 0).
                { "id": "base", "layer": "map", "left": 420, "top": 700, "width": 700, "height": 1400 },
                { "id": "t1", "layer": "gmlayer", "left": 420, "top": 700, "width": 70, "height": 70,
                  "name": "Guard", "represents": "char-1" },
                { "id": "t2", "layer": "objects", "left": "770", "top": "1400", "name": "", "represents": "" },
                { "id": "t3", "layer": "objects", "left": 5000, "top": 10, "name": "Off the map" },
                { "id": "t4", "layer": "walls", "left": 100, "top": 100, "name": "Light" },
            ],
            "texts": [
                { "layer": "gmlayer", "left": 70, "top": 0, "text": "Occupants\nof houses" },
            ],
        })
    }

    #[test]
    fn the_largest_map_picture_is_tried_first() {
        assert_eq!(base_candidates(&page()), ["base", "small"]);
    }

    #[test]
    fn grid_scale_and_pins_use_image_pixels() {
        // The picture is twice the resolution it is shown at.
        let base = Base {
            graphic: "base",
            image: "assets/maps/village.jpg",
            width: 1400,
            height: 2800,
        };
        let mut n = 0;
        let fields = map_fields(
            &page(),
            &base,
            &|id| (id == "char-1").then(|| "element-1".to_owned()),
            &mut || {
                n += 1;
                format!("p{n}")
            },
        );
        assert_eq!(fields["image"], "assets/maps/village.jpg");
        assert_eq!(fields["width"], 1400);
        assert_eq!(
            fields["scale"],
            json!({ "pixels": 140.0, "distance": 20.0, "unit": "ft" })
        );
        // Half-unit cells, shifted by the picture's 70px inset.
        assert_eq!(
            fields["grid"],
            json!({ "size": 70.0, "offsetX": 0.0, "offsetY": 0.0, "color": "#434343" })
        );
        assert_eq!(
            fields["pins"],
            json!([
                { "id": "p1", "x": 700.0, "y": 1400.0, "label": "Guard", "element": "element-1",
                  "shared": false, "icon": "dot", "color": "#e69a57" },
                { "id": "p2", "x": 0.0, "y": 0.0, "label": "Occupants", "element": null,
                  "shared": false, "icon": "dot", "color": "#cfd4df" },
            ])
        );
    }

    #[test]
    fn a_hidden_grid_is_left_out() {
        let mut page = page();
        page["showgrid"] = json!(false);
        let base = Base {
            graphic: "base",
            image: "a.png",
            width: 700,
            height: 1400,
        };
        let fields = map_fields(&page, &base, &|_| None, &mut String::new);
        assert!(!fields.contains_key("grid"));
        assert_eq!(fields["scale"]["pixels"], 70.0);
    }
}
