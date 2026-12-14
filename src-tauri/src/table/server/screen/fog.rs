//! GM-only commands. The host owns the image digest, publication state,
//! audience and editing lease. A preview or draft never changes a display.
mod renewal;
use super::*;
use crate::storage::{
    Element, Extra, SaveElementInput,
    fog::{INVALID, Mask, Region, dimensions},
};
use base64::prelude::*;
use renewal::{MapChange, Renewal};
use sha2::{Digest, Sha256};

const CHANGED: &str = "conflict: the map or its artwork changed. Reopen the latest version.";
const UNSUPPORTED: &str =
    "This map uses an unknown fog format. Open it in a compatible version of Campaign Forge.";

#[derive(Deserialize, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "camelCase")]
enum Operation {
    Begin,
    Keep,
    Discard,
    Preview,
    Apply,
    Disable,
    Replace,
    Reset,
    Private,
    Publish,
    Audience,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    id: String,
    operation: Operation,
    base_version: String,
    token: Option<String>,
    image_digest: Option<String>,
    image: Option<String>,
    revealed: Option<Vec<Region>>,
    audience: Option<Vec<String>>,
}

fn read(state: &AppState, req: &Request) -> Result<Element, String> {
    let page = state.read_element(&req.id).map_err(|e| e.to_string())?;
    if page.meta.id != req.id || page.meta.kind != "map" || page.version != req.base_version {
        return Err(CHANGED.into());
    }
    if let Some(mask) = page.meta.extra.get("fog")
        && mask.get("version").and_then(Value::as_u64) != Some(1)
    {
        return Err(UNSUPPORTED.into());
    }
    Ok(page)
}

fn set_audience(fields: &mut Extra, req: &Request) -> Result<(), String> {
    let ids = req.audience.as_ref().ok_or("Choose an audience.")?;
    if ids.iter().any(|id| {
        id.is_empty() || id.contains(char::is_control) || id.contains(char::is_whitespace)
    }) {
        return Err("Check the sharing audience first.".into());
    }
    fields.insert("audience".into(), json!(ids));
    Ok(())
}

// A normal map save can also contain private notes, changes to the source
// image or a different audience. Only a version-checked edit confined to
// the three mark lists can update an already-approved picture in place.
fn details_only(old: &Element, saved: &Element) -> bool {
    let a = &old.meta;
    let b = &saved.meta;
    a.kind == "map"
        && b.kind == "map"
        && a.id == b.id
        && a.name == b.name
        && a.tags == b.tags
        && old.body == saved.body
        && a.extra.keys().chain(b.extra.keys()).all(|key| {
            matches!(key.as_str(), "pins" | "routes" | "territories")
                || a.extra.get(key) == b.extra.get(key)
        })
}

pub(in crate::table) fn save_map(
    state: &AppState,
    hub: &ScreenHub,
    owner: Option<&Controller>,
    input: SaveElementInput,
) -> Result<Element, String> {
    hub.check_campaign(state)?;
    // A busy display must not block an ordinary autosave. Without a
    // reservation the existing source checks still withdraw changed frames.
    let mut renewal = Renewal::reserve(hub, &input.id, MapChange::Details).ok();
    let previous =
        if renewal.as_ref().is_some_and(|r| !r.is_empty()) && input.base_version.is_some() {
            let page = state.read_element(&input.id).map_err(|e| e.to_string())?;
            (Some(&page.version) == input.base_version.as_ref()).then_some(page)
        } else {
            None
        };
    let saved = {
        let _seat = owner
            .map(|o| o.authorise(state, &hub.campaign))
            .transpose()?;
        hub.check_campaign(state)?;
        if owner.is_some() {
            hub.change(|displays, _| {
                if displays.stopped {
                    Err(ENDED.into())
                } else {
                    Ok(())
                }
            })?;
        }
        state.save_element(input).map_err(|e| e.to_string())?
    };
    if let Some(renewal) = &mut renewal {
        renewal.committed = true;
        // Storage returns the editor's text, while the file writer normalises
        // the blank lines around the Markdown. Compare disk versions directly.
        if let Some(previous) = previous
            && let Ok(current) = state.read_element(&saved.meta.id)
            && current.version == saved.version
            && details_only(&previous, &current)
        {
            renewal.refresh(state, &previous, &current, owner);
        }
    }
    Ok(saved)
}

pub(super) fn command<G>(
    state: &AppState,
    hub: Option<&ScreenHub>,
    owner: Option<&Controller>,
    input: Value,
    check: impl Fn() -> Result<G, String>,
) -> Result<Value, String> {
    use Operation::*;
    let req: Request = serde_json::from_value(input).map_err(|_| "Invalid fog command.")?;
    let id = &req.id;
    let op = req.operation;
    let actor = owner.map_or_else(
        || "desktop".into(),
        |o| format!("{:x}:{}", Sha256::digest(&o.token), o.epoch),
    );
    let token = req.token.as_deref();
    let editing = matches!(op, Keep | Discard | Preview | Apply | Disable | Reset);
    if editing {
        state.edit_fog(
            id,
            &actor,
            Some(token.ok_or("Open Fog of war first.")?),
            op == Discard,
        )?;
        if op == Discard {
            return Ok(json!({}));
        }
    }
    let page = read(state, &req)?;
    let mut fields = page.meta.extra.clone();
    let covered = fields.contains_key("fog");
    if op == Keep {
        let path = fields.get("image").and_then(Value::as_str).ok_or(INVALID)?;
        let hash = scenes::asset_digest(state, path, &[])?.ok_or(INVALID)?;
        if req.image_digest.as_deref() != Some(&scenes::hex_digest(&hash)) {
            return Err(CHANGED.into());
        }
        return Ok(json!({}));
    }
    if matches!(op, Replace | Publish | Disable | Audience) && !covered {
        return Err("Enable fog on this map first.".into());
    }
    let epoch = state.version();
    if op == Disable {
        fields.remove("fog");
    } else if op == Private {
        if let Some(mask) = fields.get_mut("fog").and_then(Value::as_object_mut) {
            mask.insert("published".into(), json!(false));
        }
    } else {
        let _permit = state
            .scene_renders
            .try_acquire()
            .map_err(|_| "The host is busy preparing pictures. Try again.")?;
        let path = if op == Replace {
            req.image
                .as_deref()
                .filter(|p| p.starts_with("assets/maps/"))
        } else {
            fields.get("image").and_then(Value::as_str)
        }
        .ok_or(INVALID)?
        .to_owned();
        let bytes = scenes::read_source(state, &path)?;
        let digest = format!("{:x}", Sha256::digest(&bytes));
        let size = if matches!(op, Preview | Apply | Reset) {
            if req.image_digest.as_ref() != Some(&digest) {
                return Err(CHANGED.into());
            }
            if op != Reset {
                dimensions(&fields)?
            } else {
                image_size(&bytes)?
            }
        } else {
            image_size(&bytes)?
        };
        let saved = Mask::read(&fields).ok();
        let mismatch = dimensions(&fields).ok() != Some(size)
            || covered && saved.as_ref().is_none_or(|m| m.image_digest != digest);
        if op == Begin {
            let _seat = check()?;
            if epoch != state.version() {
                return Err(CHANGED.into());
            }
            let lease = state.edit_fog(id, &actor, None, false)?;
            let mime = if bytes.starts_with(b"\x89PNG") {
                "image/png"
            } else {
                "image/jpeg"
            };
            return Ok(
                json!({"token":lease,"imageDigest":digest,"width":size[0],"height":size[1],
                "mime":mime,"data":BASE64_STANDARD.encode(&bytes),"needsReset":mismatch,
                "revealed":saved.filter(|_|!mismatch).map(|mask|mask.revealed).unwrap_or_default()}),
            );
        }
        if mismatch && !matches!(op, Reset | Replace) {
            return Err(INVALID.into());
        }
        let published = if covered {
            saved.as_ref().is_some_and(|m| m.published)
        } else {
            share::is_shared(&fields)
        };
        let mut mask = Mask {
            version: 1,
            published,
            image_digest: digest,
            revealed: Vec::new(),
        };
        match op {
            Reset | Replace => {
                fields.insert("image".into(), json!(path));
                fields.insert("width".into(), json!(size[0]));
                fields.insert("height".into(), json!(size[1]));
            }
            Apply | Preview => {
                mask.revealed = req.revealed.ok_or(INVALID)?;
                mask.validate(size)?;
                if op == Preview {
                    let png = share::fog::png(&mask, size, &bytes)?;
                    let visible = share::shared_summaries(state, None)
                        .map_err(|e| e.to_string())?
                        .into_iter()
                        .map(|s| s.meta.id)
                        .collect();
                    let annotations = share::fog::overlay(&fields, &mask, &visible);
                    if state.version() != epoch {
                        return Err(CHANGED.into());
                    }
                    return Ok(
                        json!({"data":BASE64_STANDARD.encode(png),"annotations":annotations}),
                    );
                }
                // Never commit an outline against a different image orientation.
                if image_size(&bytes)? != size {
                    return Err(CHANGED.into());
                }
            }
            Publish | Audience => {
                mask = saved.ok_or(INVALID)?;
                if op == Publish {
                    mask.published = true;
                }
                set_audience(&mut fields, &req)?;
            }
            _ => return Err(INVALID.into()),
        }
        share::fog::can_protect(state, id, &bytes)?;
        fields.insert("fog".into(), json!(mask));
    }
    fields.insert("shared".into(), json!(false));
    let mut renewal = hub
        .map(|hub| Renewal::reserve(hub, id, MapChange::Fog))
        .transpose()?;
    let saved = {
        let _seat = check()?;
        let session = if editing {
            Some((actor.as_str(), token.ok_or(INVALID)?))
        } else {
            None
        };
        state.save_fog(&page, fields, epoch, session, op == Private)?
    };
    let mut updated = 0;
    if let Some(renewal) = &mut renewal {
        renewal.committed = true;
        if op == Apply {
            updated = renewal.refresh(state, &page, &saved, owner);
        }
    }
    Ok(json!({"element":saved,"updated":updated}))
}

fn image_size(bytes: &[u8]) -> Result<[u32; 2], String> {
    let image = scenes::decode(bytes)?;
    Ok([image.width(), image.height()])
}
