//! GM-only feedback. A check never grants approval, updates a display or
//! returns the public image, a private row or any part of a campaign page.
use super::*;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ItemIssue {
    item_id: String,
    code: &'static str,
    message: String,
}

impl ItemIssue {
    pub(super) fn new(item: &SceneItem, code: &'static str, message: impl Into<String>) -> Self {
        Self {
            item_id: item.id.clone(),
            code,
            message: message.into(),
        }
    }
}

impl From<ItemIssue> for String {
    fn from(issue: ItemIssue) -> Self {
        issue.message
    }
}

/// Only an error at a known content or geometry check can be recovered in
/// Edit live. Permission, storage and render failures retain the stop path.
#[derive(Debug)]
pub(crate) enum RenderError {
    Rejected(ItemIssue),
    Failed(String),
}

impl RenderError {
    pub(super) fn reject(item: &SceneItem, code: &'static str, message: impl Into<String>) -> Self {
        Self::Rejected(ItemIssue::new(item, code, message))
    }
}

impl From<String> for RenderError {
    fn from(message: String) -> Self {
        Self::Failed(message)
    }
}

impl From<&str> for RenderError {
    fn from(message: &str) -> Self {
        Self::Failed(message.to_owned())
    }
}

impl From<RenderError> for String {
    fn from(error: RenderError) -> Self {
        match error {
            RenderError::Rejected(issue) => issue.into(),
            RenderError::Failed(message) => message,
        }
    }
}

pub(super) fn caption(item: &SceneItem) -> Result<&str, ItemIssue> {
    let message = item.text.as_deref().unwrap_or_default();
    if message.trim().is_empty() {
        return Err(ItemIssue::new(
            item,
            "text",
            "Add a caption, hide this layer or remove it.",
        ));
    }
    if !handout::plain(message) {
        return Err(ItemIssue::new(
            item,
            "text",
            "Use plain text without file paths or links in the scene.",
        ));
    }
    Ok(message)
}

// Preserve the minimum readable clock size in both the scene and its saved
// thumbnail. A countdown has no paged fallback.
pub(super) fn countdown(canvas: [u32; 2], item: &SceneItem) -> Result<&str, ItemIssue> {
    text::check_fit(
        raster::frame_size(canvas, item),
        "00:00",
        item.style.as_ref(),
    )
    .map_err(|_| ItemIssue::new(item, "layout", "Enlarge the frame to fit the countdown."))
}

pub(crate) fn check_scene(state: &AppState, scene: &Scene) -> Result<Value, String> {
    // Establish the layer count, canvas, ID and text bounds before any
    // source lookup or allocation. A draft may still have unfinished cues.
    scenes::validate_layout(scene)?;
    let sources = scene_sources(state, scene, None)?;
    let mut reads = FrameReads::default();
    let mut issues = Vec::new();
    let mut layouts = Vec::new();
    for item in scene.items.iter().filter(|item| !item.hidden) {
        let mut layout = json!({"itemId":item.id});
        if let Err(issue) = sources.check_item(state, scene.canvas, item, &mut reads, &mut layout) {
            issues.push(issue);
        }
        layouts.push(layout);
    }
    if state.version() != sources.epoch {
        return Err("The campaign changed while checking the scene. Try again.".into());
    }
    Ok(json!({"issues":issues, "layouts":layouts}))
}

impl Sources {
    fn check_item(
        &self,
        state: &AppState,
        canvas: [u32; 2],
        item: &SceneItem,
        reads: &mut FrameReads,
        layout: &mut Value,
    ) -> Result<(), ItemIssue> {
        let frame = raster::frame_size(canvas, item);
        if frame.contains(&0) {
            return Err(ItemIssue::new(
                item,
                "layout",
                "Enlarge the frame before presenting it.",
            ));
        }
        let mut hash = Sha256::new();
        let id = item.source_id.as_deref().unwrap_or_default();
        let source = |message| ItemIssue::new(item, "source", message);
        let fit = |message: &str| text::check_fit(frame, message, item.style.as_ref());
        match item.kind.as_str() {
            "countdown" => layout["align"] = json!(countdown(canvas, item)?),
            "text" => {
                let message = caption(item)?;
                layout["align"] = json!(fit(message).map_err(|e| ItemIssue::new(item, "text", e))?);
            }
            "handout" => {
                let page = self.handout(id).map_err(source)?;
                layout["wholeBody"] = json!(page.whole_body);
                let message = format!("{}\n\n{}", page.title, page.text);
                layout["align"] =
                    json!(fit(&message).map_err(|e| ItemIssue::new(item, "layout", e))?);
            }
            "date" | "progress" | "dice" => {
                let message = self.counter(item).map_err(source)?;
                layout["align"] =
                    json!(fit(&message).map_err(|e| ItemIssue::new(item, "layout", e))?);
                layout["displayText"] = json!(message);
            }
            "initiative" => {
                self.initiative(id, &mut hash, TurnOrder::RequireNames)
                    .map_err(|e| ItemIssue::new(item, "roster", e))?;
            }
            "battle" => {
                let (map, board) = self.battle(state, item, &mut hash, false, reads)?;
                layout["blankTokens"] = json!(board.blank());
                let picture = self
                    .artwork(
                        state,
                        "map",
                        map,
                        MapAnnotations::default(),
                        &mut hash,
                        reads,
                    )
                    .map_err(source)?;
                let pixels = picture.decode(self, state).map_err(source)?;
                board.check_image(&pixels).map_err(source)?;
                let cell = board.cell_px(canvas, item);
                layout["cellPx"] = json!(cell);
                battle::check_size(cell).map_err(|e| ItemIssue::new(item, "grid", e))?;
            }
            "map" | "portrait" | "image" => {
                let picture = self
                    .picture(state, item, &mut hash, reads)
                    .map_err(source)?;
                picture.decode(self, state).map_err(source)?;
                picture.annotations.map_err(source)?;
            }
            _ => return Err(ItemIssue::new(item, "source", "Choose a supported item.")),
        }
        Ok(())
    }
}
