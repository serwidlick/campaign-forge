//! Private, ordered cue definitions. Only an explicitly projected effect
//! belongs on a receiver. Delivery state is never part of a scene.
use super::*;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VisualCue {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub color: String,
    pub duration_ms: u32,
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
    pub(crate) fn weather(&self) -> bool {
        matches!(self.kind.as_str(), "rain" | "mist" | "thunder")
    }

    pub(crate) fn version(&self) -> u32 {
        match self.kind.as_str() {
            "thunder" => 7,
            _ if self.strength.is_some() => 7,
            "title" | "focus" | "edge" => 5,
            _ => 6,
        }
    }

    pub(crate) fn card(&self) -> bool {
        matches!(self.kind.as_str(), "image" | "portrait")
    }

    fn valid_effect(&self) -> bool {
        let title = self.kind == "title";
        let focus = self.kind == "focus";
        let highlight = self.kind == "highlight";
        let edge = self.kind == "edge";
        let card = self.card();
        // No stale player text, IDs or geometry can survive a preset switch.
        if self.text.is_some() != title
            || (self.flash.is_some() && self.kind != "thunder")
            || self.placement.is_some() != (title || card)
            || self.center.is_some() != focus
            || self.radius.is_some() != (focus || highlight)
            || self.icon.is_some() != edge
            || self.source_id.is_some() != (card || highlight)
            || self.layer_id.is_some() != highlight
            || self.feature_id.is_some() != highlight
            || self.radius.is_some_and(|r| !(0.03..=0.5).contains(&r))
            || ((card || highlight) && self.cue_event.is_some())
        {
            return false;
        }
        match self.kind.as_str() {
            "title" => {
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
            "focus" => self
                .center
                .is_some_and(|p| p.iter().all(|x| (0.0..=1.).contains(x))),
            "edge" => matches!(self.icon.as_deref(), Some("bell" | "alert" | "star")),
            "image" | "portrait" => {
                matches!(self.placement.as_deref(), Some("left" | "middle" | "right"))
            }
            "highlight" => true,
            _ => self.weather(),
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

pub(super) fn validate_cues(scene: &Scene) -> Result<(), String> {
    if scene.visual_cues.is_empty() {
        return Ok(());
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
    for (index, cue) in scene.visual_cues.iter().enumerate() {
        check_id(&cue.id)?;
        check_name(&cue.name)?;
        if !ids.insert(&cue.id) {
            return Err("Each visual cue needs a unique ID.".into());
        }
        if !(1000..=30000).contains(&cue.duration_ms)
            || cue.color.len() != 7
            || !cue
                .color
                .strip_prefix('#')
                .is_some_and(|hex| hex.bytes().all(|c| c.is_ascii_hexdigit()))
        {
            return Err("Use a six-digit hex colour and a visual duration of 1–30 seconds.".into());
        }
        if scene.version < cue.version() {
            return Err(format!(
                "This visual cue needs scene version {}.",
                cue.version()
            ));
        }
        if cue
            .strength
            .is_some_and(|n| !cue.weather() || !(1..=100).contains(&n))
        {
            return Err("Only weather cues support strength. Choose 1–100%.".into());
        }
        if !cue.valid_effect() {
            return Err(
                "Check visual cue settings. Cards and map highlights must be triggered manually."
                    .into(),
            );
        }
        if let Some(id) = &cue.layer_id {
            check_id(id)?;
        }
        if let Some(id) = &cue.source_id
            && cue.kind == "image"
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
) {
    if scene.visual_cues.is_empty() {
        if let Some(map) = header.as_mapping_mut() {
            map.remove("visualCues");
        }
        return;
    }
    for (i, cue) in scene.visual_cues.iter().enumerate() {
        if let Some(j) = previous
            .visual_cues
            .iter()
            .position(|other| other.id == cue.id)
        {
            preserve_unknown_except(
                &mut header["visualCues"][i],
                &old["visualCues"][j],
                &[
                    "text",
                    "placement",
                    "center",
                    "radius",
                    "strength",
                    "flash",
                    "icon",
                    "sourceId",
                    "layerId",
                    "featureId",
                    "trackId",
                    "cueEvent",
                ],
            );
        }
    }
}
