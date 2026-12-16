//! Only these drawing primitives can leave the campaign. The enclosing
//! layer owns the private editor identity, visibility and extensions.
use super::*;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EffectRecipe {
    pub version: u8,
    pub layers: Vec<Layer>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Layer {
    pub id: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub hidden: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(flatten)]
    pub drawing: Drawing,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "renderer", rename_all = "lowercase", deny_unknown_fields)]
pub enum Drawing {
    Particles {
        shape: String,
        motion: String,
        density: u8,
        speed: u8,
        size: u8,
        drift: i16,
    },
    Mist {
        opacity: u8,
    },
    Vignette {
        opacity: u8,
    },
    Artwork {
        opacity: u8,
    },
}

impl EffectRecipe {
    pub(crate) fn scene_version(&self) -> u32 {
        8 + u32::from(self.version)
    }

    pub(crate) fn has_artwork(&self) -> bool {
        self.layers
            .iter()
            .any(|layer| matches!(layer.drawing, Drawing::Artwork { .. }))
    }

    pub(crate) fn shows_artwork(&self) -> bool {
        self.layers
            .iter()
            .any(|layer| !layer.hidden && matches!(layer.drawing, Drawing::Artwork { .. }))
    }

    /// Static gallery samples need only a symbol and tint per visible layer.
    /// Keep motion settings, IDs and artwork out of the library index.
    pub(crate) fn swatches<'a>(&'a self, main: &'a str) -> Vec<(&'a str, &'a str)> {
        self.layers
            .iter()
            .filter(|layer| !layer.hidden)
            .map(|layer| {
                let symbol = match &layer.drawing {
                    Drawing::Particles { shape, .. } => shape.as_str(),
                    Drawing::Mist { .. } => "mist",
                    Drawing::Vignette { .. } => "vignette",
                    Drawing::Artwork { .. } => "artwork",
                };
                (symbol, layer.color.as_deref().unwrap_or(main))
            })
            .collect()
    }

    pub(crate) fn validate(&self) -> Result<(), String> {
        let limits = &CATALOGUE.settings.recipe;
        if !(1..=limits.levels).contains(&self.version)
            || self.layers.len() > limits.max_layers
            || self.layers.iter().all(|l| l.hidden)
            || serde_json::to_vec(self).map_err(error)?.len() > limits.max_bytes
        {
            return Err("Use a supported recipe with one to three layers, at least one visible and at most 4 KiB.".into());
        }
        let mut ids = HashSet::new();
        let mut artwork = false;
        let mut required = if self.layers.len() > 1 { 2 } else { 1 };
        let percent = |n| CATALOGUE.settings.strength.contains(n);
        for layer in &self.layers {
            check_id(&layer.id)?;
            if !ids.insert(&layer.id)
                || layer
                    .color
                    .as_deref()
                    .is_some_and(|color| !valid_color(color))
            {
                return Err("Give each layer a unique ID and a six-digit hex colour.".into());
            }
            let valid = match &layer.drawing {
                Drawing::Particles {
                    shape,
                    motion,
                    density,
                    size,
                    speed,
                    drift,
                } => {
                    limits.shapes.contains(shape)
                        && limits.motions.contains(motion)
                        && [*density, *size, *speed].into_iter().all(percent)
                        && limits.drift.contains(*drift)
                }
                Drawing::Mist { opacity } | Drawing::Vignette { opacity } => {
                    required = required.max(2);
                    percent(*opacity)
                }
                Drawing::Artwork { opacity } => {
                    if artwork || layer.color.is_some() {
                        return Err("Use one untinted transparent artwork layer.".into());
                    }
                    artwork = true;
                    required = 3;
                    percent(*opacity)
                }
            };
            if !valid {
                return Err("Check the effect's shape, motion and slider ranges.".into());
            }
        }
        if self.version < required || (self.version == 3 && !artwork) {
            return Err("The recipe version does not match its layers.".into());
        }
        Ok(())
    }

    /// No private identifiers, hidden settings or media references.
    pub(crate) fn project(&self) -> Option<Value> {
        self.validate().ok()?;
        let layers: Vec<_> = self
            .layers
            .iter()
            .filter(|layer| !layer.hidden)
            .map(|layer| {
                let mut drawing = json!(layer.drawing);
                if let Some(color) = &layer.color {
                    drawing["color"] = json!(color);
                }
                drawing
            })
            .collect();
        Some(json!({"version":self.version, "layers":layers}))
    }
}

// Only explicitly private extensions are ignored. Unrecognised drawing
// fields (including nested recipes) must fail closed. Store the original
// YAML outside the editable model and match it by layer ID on save.
pub(crate) fn strip_extensions(recipe: &mut yaml::Value) -> Result<(), String> {
    if serde_json::to_vec(&recipe).map_err(error)?.len() > CATALOGUE.settings.recipe.max_bytes {
        return Err("The effect recipe exceeds 4 KiB.".into());
    }
    let strip = |value: &mut yaml::Value| {
        if let Some(fields) = value.as_mapping_mut() {
            fields.retain(|k, _| !k.as_str().is_some_and(private));
        }
    };
    strip(recipe);
    if let Some(layers) = recipe
        .get_mut("layers")
        .and_then(yaml::Value::as_sequence_mut)
    {
        for layer in layers {
            strip(layer);
        }
    }
    Ok(())
}

fn private(key: &str) -> bool {
    key == "metadata" || key.starts_with("x-")
}

pub(crate) fn preserve_extensions(
    current: &mut yaml::Value,
    old: &yaml::Value,
) -> Result<(), String> {
    let Some(recipe) = current.get_mut("recipe") else {
        return Ok(());
    };
    let previous = &old["recipe"];
    let copy = |to: &mut yaml::Value, from: &yaml::Value| {
        if let (Some(to), Some(from)) = (to.as_mapping_mut(), from.as_mapping()) {
            for (key, value) in from {
                if key.as_str().is_some_and(private) {
                    to.insert(key.clone(), value.clone());
                }
            }
        }
    };
    copy(recipe, previous);
    if let (Some(layers), Some(original)) = (
        recipe["layers"].as_sequence_mut(),
        previous["layers"].as_sequence(),
    ) {
        for layer in layers {
            if let Some(prior) = original.iter().find(|prior| prior["id"] == layer["id"]) {
                copy(layer, prior);
            }
        }
    }
    if serde_json::to_vec(&recipe).map_err(error)?.len() > CATALOGUE.settings.recipe.max_bytes {
        return Err("The effect recipe including private extensions exceeds 4 KiB.".into());
    }
    Ok(())
}
