use super::{BTreeMap, Deserialize, VisualCue};
use std::sync::LazyLock;

/// The editor and host read the same built-in catalogue. Campaign files
/// select a preset by ID and cannot define fields or projection rules.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
pub(crate) enum VisualFamily {
    Focus,
    Title,
    Edge,
    Highlight,
    Card,
    Weather,
}

impl VisualFamily {
    pub(super) fn uses_source(self) -> bool {
        matches!(self, Self::Card | Self::Highlight)
    }
}

#[derive(Deserialize)]
pub(super) struct Bounds<T> {
    pub(super) default: T,
    min: T,
    max: T,
}

impl<T: PartialOrd> Bounds<T> {
    pub(super) fn contains(&self, n: T) -> bool {
        n >= self.min && n <= self.max
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Settings {
    pub(super) duration_ms: Bounds<u32>,
    pub(super) radius: Bounds<f64>,
    pub(super) strength: Bounds<u8>,
    weather_settings_version: u32,
    pub(super) recipe: RecipeSettings,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RecipeSettings {
    pub(super) levels: u8,
    pub(super) max_layers: usize,
    pub(super) max_bytes: usize,
    pub(super) drift: Bounds<i16>,
    pub(super) shapes: Vec<String>,
    pub(super) motions: Vec<String>,
}

pub(super) struct Preset {
    pub(super) family: VisualFamily,
    pub(super) version: u32,
    pub(super) flash: bool,
}

pub(super) struct Catalogue {
    pub(super) settings: Settings,
    pub(super) presets: BTreeMap<String, Preset>,
    pub(super) variations: Vec<String>,
}

// Group by family in the shared file. Index by stable preset ID once so
// loading a scene and checking a display never scan unrelated presets.
pub(super) static CATALOGUE: LazyLock<Catalogue> = LazyLock::new(|| {
    #[derive(Deserialize)]
    struct Entry {
        version: u32,
        #[serde(default)]
        flash: bool,
    }

    #[derive(Deserialize)]
    struct Variation {
        id: String,
    }

    #[derive(Deserialize)]
    struct File {
        settings: Settings,
        families: BTreeMap<VisualFamily, BTreeMap<String, Entry>>,
        variations: Vec<Variation>,
    }

    let file: File = serde_json::from_str(include_str!("../../../../visual-presets.json"))
        .expect("invalid built-in visual preset catalogue");
    let mut presets = BTreeMap::new();
    for (family, entries) in file.families {
        for (kind, Entry { version, flash }) in entries {
            let preset = Preset {
                family,
                version,
                flash,
            };
            assert!(
                presets.insert(kind, preset).is_none(),
                "duplicate built-in preset ID"
            );
        }
    }
    Catalogue {
        settings: file.settings,
        presets,
        variations: file.variations.into_iter().map(|v| v.id).collect(),
    }
});

impl Preset {
    pub(super) fn required_version(&self, cue: &VisualCue) -> u32 {
        if let Some(recipe) = &cue.recipe {
            return recipe.scene_version();
        }
        // Untouched v6 weather keeps its original defaults and compatibility.
        if cue.strength.is_some() || cue.flash.is_some() {
            self.version
                .max(CATALOGUE.settings.weather_settings_version)
        } else {
            self.version
        }
    }
}
