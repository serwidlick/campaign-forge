//! The map editor, player map, scene SVG and TV raster use one style sheet.
use std::sync::LazyLock;

use super::Kind;
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Style {
    colors: Vec<String>,
    pub weight: f32,
    pub opacity: f32,
    pub fill_opacity: f32,
}

#[derive(Deserialize)]
pub struct Styles {
    pub pin: String,
    pub route: Style,
    pub territory: Style,
}

pub static STYLES: LazyLock<Styles> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../map-style.json")).expect("bundled map styles")
});

fn color(value: Option<&str>, fallback: &str) -> u32 {
    let hex = value
        .and_then(|s| s.strip_prefix('#'))
        .filter(|s| s.bytes().all(|b| b.is_ascii_hexdigit()));
    match hex {
        Some(s) if s.len() == 6 => u32::from_str_radix(s, 16).unwrap(),
        Some(s) if s.len() == 3 => s.bytes().fold(0, |rgb, b| {
            (rgb << 8) | ((b as char).to_digit(16).unwrap() * 17)
        }),
        _ => u32::from_str_radix(&fallback[1..], 16).expect("bundled map colour"),
    }
}

impl Kind {
    // The palette index belongs to the saved list, before audience filtering.
    pub(super) fn color(self, item: &Value, index: usize) -> u32 {
        let fallback = match self {
            Self::Pin => &STYLES.pin,
            Self::Route => STYLES.route.fallback(index),
            Self::Territory => STYLES.territory.fallback(index),
        };
        color(item.get("color").and_then(Value::as_str), fallback)
    }
}

impl Style {
    fn fallback(&self, index: usize) -> &str {
        &self.colors[index % self.colors.len()]
    }
}
