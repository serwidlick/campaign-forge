//! Shared selection for map details in a scene, a fog preview and a
//! protected player map. A regular player map may also keep a public
//! label with its private link stripped. Screens never do that.
mod style;
pub(super) use style::STYLES;

use std::collections::{BTreeMap, HashSet};

use serde::Serialize;
use serde_json::{Value, json};

use super::{is_shared, visible_to};
use crate::storage::{
    Extra,
    fog::{Mask, Point},
    scenes::MapAnnotations,
};

#[derive(Clone, Copy, Eq, PartialEq, Ord, PartialOrd, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Kind {
    Pin,
    Route,
    Territory,
}

impl Kind {
    pub const ALL: [Self; 3] = [Self::Pin, Self::Route, Self::Territory];

    fn enabled(self, settings: MapAnnotations) -> bool {
        match settings {
            MapAnnotations::All(value) => value,
            MapAnnotations::Selected {
                pins,
                routes,
                territories,
            } => match self {
                Self::Pin => pins,
                Self::Route => routes,
                Self::Territory => territories,
            },
        }
    }

    pub fn key(self) -> &'static str {
        match self {
            Self::Pin => "pins",
            Self::Route => "routes",
            Self::Territory => "territories",
        }
    }
}

#[derive(Eq, PartialEq, Ord, PartialOrd, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Reason {
    Unshared,
    Restricted,
    Link,
    Fog,
    Invalid,
    Outside,
}

// Counts only, returned through the GM's layer command. Never include
// skipped names, IDs, geometry or counts in a display or player response.
#[derive(Default, Serialize)]
pub(super) struct Hidden(BTreeMap<Reason, BTreeMap<Kind, usize>>);
impl Hidden {
    pub fn add(&mut self, reason: Reason, kind: Kind) {
        *self.0.entry(reason).or_default().entry(kind).or_default() += 1;
    }
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

pub(super) struct Mark<'a> {
    pub kind: Kind,
    pub color: u32,
    pub source: &'a Value,
    pub link: Option<&'a str>,
    pub points: Vec<Point>,
}

#[derive(Default)]
pub(super) struct Selection<'a> {
    pub marks: Vec<Mark<'a>>,
    pub hidden: Hidden,
    pub limited: bool,
}

fn point(item: &Value) -> Option<Point> {
    Some([item.get("x")?.as_f64()?, item.get("y")?.as_f64()?])
}

fn geometry(kind: Kind, item: &Value, protected: bool) -> Option<Vec<Point>> {
    if kind == Kind::Pin {
        return Some(vec![point(item)?]);
    }
    let raw = item.get("points")?.as_array()?;
    // Match readMap on ordinary maps. Never repair an incomplete path
    // before checking its entire original geometry against a fog mask.
    let points: Vec<_> = raw.iter().filter_map(point).collect();
    if protected && raw.len() != points.len() {
        return None;
    }
    let minimum = if kind == Kind::Territory { 3 } else { 2 };
    (points.len() >= minimum).then_some(points)
}

pub(super) fn select<'a, E>(
    map: &'a Extra,
    mask: Option<&Mask>,
    settings: MapAnnotations,
    mut visible: impl FnMut(&str) -> Result<bool, E>,
) -> Result<Selection<'a>, E> {
    let mut result = Selection::default();
    let mut remaining = 4096;
    for kind in Kind::ALL {
        if !kind.enabled(settings) {
            continue;
        }
        let Some(items) = map.get(kind.key()).and_then(Value::as_array) else {
            continue;
        };
        let start = result.marks.len();
        for (index, source) in items.iter().enumerate() {
            let Some(fields) = source.as_object() else {
                result.hidden.add(Reason::Invalid, kind);
                continue;
            };
            if !visible_to(fields, None) {
                result.hidden.add(
                    if is_shared(fields) {
                        Reason::Restricted
                    } else {
                        Reason::Unshared
                    },
                    kind,
                );
                continue;
            }
            let cost = match kind {
                Kind::Pin => 1,
                _ => {
                    1 + fields
                        .get("points")
                        .and_then(Value::as_array)
                        .map_or(0, Vec::len)
                }
            };
            if cost > remaining {
                result.limited = true;
                break;
            }
            remaining -= cost;
            let Some(points) = geometry(kind, source, mask.is_some()) else {
                result.hidden.add(Reason::Invalid, kind);
                continue;
            };
            if mask.is_some_and(|mask| !mask.covers(&points, kind == Kind::Territory)) {
                result.hidden.add(Reason::Fog, kind);
                continue;
            }
            let link = match fields.get("element") {
                None | Some(Value::Null) => None,
                Some(Value::String(id)) if !id.is_empty() && visible(id)? => Some(id.as_str()),
                _ => {
                    result.hidden.add(Reason::Link, kind);
                    continue;
                }
            };
            if result.marks.len() - start >= 256 {
                result.limited = true;
                break;
            }
            result.marks.push(Mark {
                kind,
                color: kind.color(source, index),
                source,
                points,
                link,
            });
        }
    }
    Ok(result)
}

// Only serialize fields the client can display. In particular, a string
// in a numeric coordinate may contain GM notes and is never a point.
pub(super) fn display_fields(value: &Value, text: &[&str], numbers: &[&str]) -> Extra {
    let mut output = Extra::new();
    for &key in text {
        if let Some(field) = value.get(key).filter(|field| field.is_string()) {
            output.insert(key.into(), field.clone());
        }
    }
    for &key in numbers {
        if let Some(field) = value.get(key).filter(|field| field.is_number()) {
            output.insert(key.into(), field.clone());
        }
    }
    output
}

// Rebuild a display mark from known fields. Never return arbitrary
// frontmatter, extension data, or notes alongside a public shape.
pub(super) fn player_mark(kind: Kind, source: &Value, color: u32, link: Option<&str>) -> Value {
    let mut clean = if kind == Kind::Pin {
        display_fields(source, &["id", "icon", "label"], &["x", "y"])
    } else {
        display_fields(source, &["id", "name"], &[])
    };
    clean.insert("shared".into(), json!(true));
    clean.insert("color".into(), json!(format!("#{color:06x}")));
    if let Some(id) = link {
        clean.insert("element".into(), json!(id));
    }
    if kind != Kind::Pin {
        let points = source["points"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|p| point(p).is_some())
            .map(|p| Value::Object(display_fields(p, &[], &["x", "y"])))
            .collect();
        clean.insert("points".into(), Value::Array(points));
    }
    Value::Object(clean)
}

pub(super) fn sanitize(extra: &mut Extra, visible: &HashSet<String>) {
    for kind in Kind::ALL {
        let Some(Value::Array(items)) = extra.remove(kind.key()) else {
            continue;
        };
        let public = items
            .iter()
            .enumerate()
            .filter_map(|(index, item)| {
                if !visible_to(item.as_object()?, None) {
                    return None;
                }
                // Ordinary player maps retain an explicitly shared caption
                // even if the page behind it is not available to this player.
                let link = item
                    .get("element")
                    .and_then(Value::as_str)
                    .filter(|id| visible.contains(*id));
                Some(player_mark(kind, item, kind.color(item, index), link))
            })
            .collect();
        extra.insert(kind.key().into(), Value::Array(public));
    }
}
