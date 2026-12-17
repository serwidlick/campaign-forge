//! Private, ordered cue definitions. Only an explicitly projected effect
//! belongs on a receiver. Delivery state is never part of a scene.
use super::*;
mod presets;
pub(super) mod recipe;
pub(crate) use presets::VisualFamily;
use presets::{CATALOGUE, Preset};
pub(super) use recipe::EffectRecipe;

pub(super) fn built_in(id: &str) -> bool {
    CATALOGUE.presets.contains_key(id) || CATALOGUE.variations.iter().any(|v| v == id)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum VisualCueGroupMode {
    Individual,
    Together,
}

/// Private GM controls. Cue membership lives on each cue, so the order
/// within a group is always the order of the scene's visual cues.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VisualCueGroup {
    pub id: String,
    pub name: String,
    pub mode: VisualCueGroupMode,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VisualCue {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_id: Option<String>,
    pub name: String,
    pub kind: String,
    pub color: String,
    pub duration_ms: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recipe: Option<EffectRecipe>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub placement: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub center: Option<[f64; 2]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub radius: Option<f64>,
    /// Weather intensity in percent. Omit for the original rain and mist.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub strength: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub flash: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layer_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub feature_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub track_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cue_event: Option<CueEvent>,
}

impl VisualCue {
    pub(crate) fn family(&self) -> Option<VisualFamily> {
        CATALOGUE.presets.get(&self.kind).map(|p| p.family)
    }

    pub(crate) fn version(&self) -> Option<u32> {
        CATALOGUE
            .presets
            .get(&self.kind)
            .map(|p| p.required_version(self))
    }

    pub(crate) fn weather(&self) -> bool {
        self.family() == Some(VisualFamily::Weather)
    }

    pub(crate) fn card(&self) -> bool {
        self.family() == Some(VisualFamily::Card)
    }

    pub(crate) fn uses_source(&self) -> bool {
        self.family().is_some_and(VisualFamily::uses_source) || self.has_artwork()
    }

    pub(crate) fn has_artwork(&self) -> bool {
        self.recipe.as_ref().is_some_and(EffectRecipe::has_artwork)
    }

    pub(crate) fn shows_artwork(&self) -> bool {
        self.recipe
            .as_ref()
            .is_some_and(EffectRecipe::shows_artwork)
    }

    pub(crate) fn recipe_level(&self) -> u8 {
        self.recipe.as_ref().map_or(0, |recipe| recipe.version)
    }

    fn valid_effect(&self, preset: &Preset) -> bool {
        use VisualFamily::*;
        let family = preset.family;
        // No stale player text, IDs or geometry can survive a preset switch.
        if self.text.is_some() != (family == Title)
            || (self.flash.is_some() && !preset.flash)
            || self.placement.is_some() != matches!(family, Title | Card)
            || self.center.is_some() != (family == Focus)
            || self.radius.is_some() != matches!(family, Focus | Highlight)
            || self.icon.is_some() != (family == Edge)
            || self.source_id.is_some() != self.uses_source()
            || self.recipe.is_some() != (self.kind == "atmosphere")
            || self.layer_id.is_some() != (family == Highlight)
            || self.feature_id.is_some() != (family == Highlight)
            || self
                .radius
                .is_some_and(|r| !CATALOGUE.settings.radius.contains(r))
            || ((self.uses_source() || self.recipe.is_some()) && self.cue_event.is_some())
        {
            return false;
        }
        match family {
            Title => {
                matches!(self.placement.as_deref(), Some("top" | "middle" | "bottom"))
                    && self.text.as_ref().is_some_and(|s| {
                        !s.trim().is_empty()
                            && s.chars().count() <= 100
                            && s.split('\n').count() <= 2
                            && !s.chars().any(|c| {
                                c != '\n'
                                    && (c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'))
                            })
                    })
            }
            Focus => self
                .center
                .is_some_and(|p| p.iter().all(|x| (0.0..=1.).contains(x))),
            Edge => matches!(self.icon.as_deref(), Some("bell" | "alert" | "star")),
            Card => {
                matches!(self.placement.as_deref(), Some("left" | "middle" | "right"))
            }
            Highlight | Weather => true,
        }
    }
}

// Element IDs and map row IDs may predate UUIDs. Never turn a path, an
// empty ID or a list index into a fallback reference.
pub(crate) fn reference_id(id: &str) -> bool {
    !id.trim().is_empty()
        && id.len() <= 256
        && !id.contains(['/', '\\'])
        && !id.contains(char::is_control)
}

fn valid_color(color: &str) -> bool {
    color.len() == 7
        && color
            .strip_prefix('#')
            .is_some_and(|hex| hex.bytes().all(|c| c.is_ascii_hexdigit()))
}

pub(super) fn default_duration() -> u32 {
    CATALOGUE.settings.duration_ms.default
}

pub(super) fn validate_appearance(cue: &VisualCue, scene_version: u32) -> Result<(), String> {
    if !CATALOGUE.settings.duration_ms.contains(cue.duration_ms) || !valid_color(&cue.color) {
        return Err("Use a six-digit hex colour and a visual duration of 1–30 seconds.".into());
    }
    let preset = CATALOGUE
        .presets
        .get(&cue.kind)
        .ok_or("Unknown visual preset.")?;
    let version = preset.required_version(cue);
    if scene_version < version {
        return Err(format!("This visual cue needs scene version {version}."));
    }
    if cue.strength.is_some_and(|n| {
        preset.family != VisualFamily::Weather || !CATALOGUE.settings.strength.contains(n)
    }) {
        return Err("Only weather cues support strength. Choose 1–100%.".into());
    }
    if let Some(recipe) = &cue.recipe {
        recipe.validate()?;
    }
    if !cue.valid_effect(preset) {
        return Err(
            "Check visual cue settings. Cards, map highlights and atmospheres must be triggered manually."
                .into(),
        );
    }
    if let Some(id) = &cue.layer_id {
        check_id(id)?;
    }
    if let Some(id) = &cue.source_id
        && (cue.kind == "image" || cue.has_artwork())
    {
        check_id(id)?;
    }
    if cue
        .source_id
        .iter()
        .chain(&cue.feature_id)
        .any(|id| !reference_id(id))
    {
        return Err("Choose a campaign source and map feature by ID.".into());
    }
    Ok(())
}

pub(super) fn validate_cues(scene: &Scene) -> Result<(), String> {
    let groups = &scene.visual_cue_groups;
    if scene.visual_cues.is_empty() && groups.is_empty() {
        return Ok(());
    }
    if !groups.is_empty() && (scene.version < 12 || groups.len() > 12) {
        return Err("Use scene version 12 or later and at most 12 visual cue groups.".into());
    }
    if scene.version < 5 || scene.visual_cues.len() > 12 {
        return Err("Use scene version 5 or later and at most 12 visual cues.".into());
    }
    let mut ids: HashSet<_> = scene
        .items
        .iter()
        .map(|item| &item.id)
        .chain(scene.tracks.iter().map(|t| &t.id))
        .chain(scene.audio_groups.iter().map(|g| &g.id))
        .collect();
    let mut names = HashSet::new();
    for group in groups {
        check_id(&group.id)?;
        check_name(&group.name)?;
        if !ids.insert(&group.id) || !names.insert(group.name.trim().to_lowercase()) {
            return Err("Use distinct IDs and names for visual cue groups.".into());
        }
    }
    for (index, cue) in scene.visual_cues.iter().enumerate() {
        match &cue.group_id {
            None if groups.is_empty() => {}
            Some(id) if groups.iter().any(|g| g.id == *id) => {}
            _ => return Err("Assign each visual cue to one visual cue group.".into()),
        }
        check_id(&cue.id)?;
        check_name(&cue.name)?;
        if !ids.insert(&cue.id) {
            return Err("Each visual cue needs a unique ID.".into());
        }
        validate_appearance(cue, scene.version)?;
        if let Some(event) = cue.cue_event
            && (cue.track_id.is_some()
                || scene.visual_cues[..index]
                    .iter()
                    .any(|c| c.cue_event == Some(event)))
        {
            return Err(
                "Use one visual per automatic trigger. Link sounds only to manual visuals.".into(),
            );
        }
        // Retain a missing sound's ID so reordering or renaming a track
        // cannot silently redirect a cue. Check eligibility at trigger time.
        if let Some(id) = &cue.track_id {
            check_id(id)?;
        }
    }
    Ok(())
}

pub(super) fn preserve_cues(
    header: &mut yaml::Value,
    old: &yaml::Value,
    scene: &Scene,
    previous: &Scene,
) -> Result<(), String> {
    if scene.visual_cue_groups.is_empty()
        && let Some(map) = header.as_mapping_mut()
    {
        map.remove("visualCueGroups");
    }
    for (i, group) in scene.visual_cue_groups.iter().enumerate() {
        if let Some(j) = previous
            .visual_cue_groups
            .iter()
            .position(|g| g.id == group.id)
        {
            preserve_unknown(
                &mut header["visualCueGroups"][i],
                &old["visualCueGroups"][j],
            );
        }
    }
    if scene.visual_cues.is_empty() {
        if let Some(map) = header.as_mapping_mut() {
            map.remove("visualCues");
        }
        return Ok(());
    }
    for (i, cue) in scene.visual_cues.iter().enumerate() {
        if let Some((j, prior)) = previous
            .visual_cues
            .iter()
            .enumerate()
            .find(|(_, other)| other.id == cue.id)
        {
            let current = &mut header["visualCues"][i];
            let original = &old["visualCues"][j];
            recipe::preserve_extensions(current, original)?;
            if cue == prior {
                preserve_unknown(current, original);
                continue;
            }
            // A field emitted by the previous typed cue was understood, so
            // its deliberate removal must win. Preserve only extensions.
            let known = yaml::to_value(prior).map_err(error)?;
            let fields: Vec<_> = known
                .as_mapping()
                .ok_or("Invalid visual cue.")?
                .keys()
                .filter_map(yaml::Value::as_str)
                .collect();
            preserve_unknown_except(current, original, &fields);
        }
    }
    Ok(())
}

#[test]
fn all_presets_enforce_their_field_and_version_contracts() {
    use crate::table::share::scene::visual::simple_visual;
    use VisualFamily::*;

    let mut scene: Scene = serde_json::from_value(json!({
        "name":"Test", "version":LATEST_SCENE_VERSION, "canvas":[16,9], "order":1, "items":[]
    }))
    .unwrap();
    let cue = |kind: &str| -> VisualCue {
        serde_json::from_value(json!({
            "id":Uuid::new_v4().to_string(), "name":"Private cue",
            "kind":kind, "durationMs":3000, "color":"#abcdef"
        }))
        .unwrap()
    };
    scene.visual_cues.push(cue("unknown"));
    assert!(validate_cues(&scene).is_err());
    assert!(simple_visual(&scene.visual_cues[0]).is_none());

    for (kind, preset) in CATALOGUE.presets.iter() {
        assert!(
            (5..=LATEST_SCENE_VERSION).contains(&preset.version),
            "{kind}"
        );
        assert!(!preset.flash || preset.family == Weather, "{kind}");
        let mut item = cue(kind);
        match preset.family {
            Focus => {
                item.center = Some([0.4, 0.5]);
                item.radius = Some(0.1);
            }
            Title => {
                item.text = Some("Beacon".into());
                item.placement = Some("bottom".into());
            }
            Edge => item.icon = Some("bell".into()),
            Card => {
                item.source_id = Some(Uuid::new_v4().to_string());
                item.placement = Some("middle".into());
            }
            Highlight => {
                item.source_id = Some("map".into());
                item.layer_id = Some(Uuid::new_v4().to_string());
                item.feature_id = Some("pin".into());
                item.radius = Some(0.1);
            }
            Weather if kind == "atmosphere" => {
                scene.visual_cues[0] = item.clone();
                assert!(validate_cues(&scene).is_err());
                assert!(simple_visual(&item).is_none());
                item.recipe = Some(
                    serde_json::from_value(json!({"version":1,"layers":[{
                        "id":Uuid::new_v4().to_string(),"renderer":"particles","shape":"glow",
                        "motion":"rise","density":55,"size":12,"speed":20,"drift":-10
                    }]}))
                    .unwrap(),
                );
            }
            Weather => {}
        }
        let manual = matches!(preset.family, Card | Highlight);
        assert_eq!(simple_visual(&item).is_none(), manual, "{kind}");
        scene.visual_cues[0] = item;
        scene.version = preset.version - 1;
        assert!(validate_cues(&scene).is_err(), "{kind}");
        scene.version = preset.version;
        assert!(validate_cues(&scene).is_ok(), "{kind}");
        scene.visual_cues[0].cue_event = Some(CueEvent::Show);
        assert_eq!(
            validate_cues(&scene).is_err(),
            manual || kind == "atmosphere",
            "{kind}"
        );
        scene.visual_cues[0].cue_event = None;
        scene.version = LATEST_SCENE_VERSION;
        scene.visual_cues[0].strength = Some(42);
        assert_eq!(
            validate_cues(&scene).is_ok(),
            preset.family == Weather,
            "{kind}"
        );
        if kind == "atmosphere" {
            let projected = simple_visual(&scene.visual_cues[0]).unwrap();
            assert_eq!(projected["recipe"]["layers"][0]["shape"], "glow");
            assert!(projected["recipe"]["layers"][0].get("id").is_none());
        } else if preset.family == Weather {
            assert_eq!(
                simple_visual(&scene.visual_cues[0]),
                Some(json!({
                    "kind":kind,"durationMs":3000,"color":"#abcdef","strength":42
                }))
            );
        }
        scene.visual_cues[0].strength = None;
        scene.visual_cues[0].flash = Some(false);
        assert_eq!(validate_cues(&scene).is_ok(), preset.flash, "{kind}");
    }
}
