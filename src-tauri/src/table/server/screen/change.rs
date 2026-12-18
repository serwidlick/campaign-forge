//! Verify the complete, confirmed layout for each Now playing operation.
//! A changed field must be accounted for by one action. Never treat a
//! mixed camera and content edit as motion, even when all IDs match.
use super::*;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Change {
    Camera,
    MapLink,
    Value,
    Review,
}

pub(super) fn classify(old: &Scene, next: &Scene) -> Option<Change> {
    if old.items.len() != next.items.len() {
        return None;
    }
    let mut expected = old.clone();
    let mut action = None;
    let mut camera = false;
    let (mut revealed, mut hidden) = (false, false);
    for (before, after) in expected.items.iter_mut().zip(&next.items) {
        let movable =
            !before.locked && !before.hidden && matches!(before.kind.as_str(), "map" | "battle");
        camera |= movable;
        if before == after {
            continue;
        }
        if before.locked || before.id != after.id {
            return None;
        }
        if before.hidden != after.hidden {
            // At most one reveal and one hide form an atomic swap.
            if action.is_some() || (after.hidden && hidden) || (!after.hidden && revealed) {
                return None;
            }
            hidden |= after.hidden;
            revealed |= !after.hidden;
            before.hidden = after.hidden;
            continue;
        }
        if before.hidden || revealed || hidden {
            return None;
        }
        let change = match before.kind.as_str() {
            "map" | "battle" if movable => {
                before.view.clone_from(&after.view);
                before.fit.clone_from(&after.fit);
                if before.kind == "map" && before.source_id != after.source_id {
                    before.source_id.clone_from(&after.source_id);
                    Change::MapLink
                } else {
                    Change::Camera
                }
            }
            "progress" => {
                let total = before.progress.as_ref().map_or(6, |p| p.total);
                let new = after.progress.as_ref()?;
                if total != new.total || new.value > total {
                    return None;
                }
                before.progress.clone_from(&after.progress);
                Change::Value
            }
            "dice" => {
                before.dice.clone_from(&after.dice);
                Change::Value
            }
            "text" => {
                before.text.clone_from(&after.text);
                Change::Review
            }
            "date" => {
                before.source_id.clone_from(&after.source_id);
                Change::Review
            }
            _ => return None,
        };
        if action.is_some() && !(action == Some(Change::Camera) && change == Change::Camera) {
            return None;
        }
        action = Some(change);
    }
    if expected != *next {
        return None;
    }
    if revealed || hidden {
        if next.items.iter().all(|i| i.hidden) && !next.has_media() {
            return None;
        }
        Some(Change::Review)
    } else {
        // A final pan can resend its last sampled position at full resolution.
        action.or(camera.then_some(Change::Camera))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn layout() -> Scene {
        let mut scene = super::super::tests::picture_fixture()
            .picture
            .as_ref()
            .unwrap()
            .scene
            .clone();
        for kind in ["map", "progress", "dice", "date", "text", "battle"] {
            scene.items.push(
                serde_json::from_value(json!({
                    "id":kind,"kind":kind,"fit":"contain","rect":[0,0,1,1],
                    "annotations": scenes::MapAnnotations::default()
                }))
                .unwrap(),
            );
        }
        scene.items[1].frame_locked = true;
        scene.items[4].hidden = true;
        scene
    }

    #[test]
    fn a_value_edit_cannot_change_any_other_layer_or_metadata() {
        let mut old = layout();
        let mut value = old.clone();
        value.items[1].progress = Some(scenes::Progress { value: 4, total: 6 });
        assert_eq!(classify(&old, &value), Some(Change::Value));
        for mutate in [
            |s: &mut Scene| s.items[0].fit = "cover".into(),
            |s: &mut Scene| s.items[1].progress.as_mut().unwrap().total = 7,
            |s: &mut Scene| s.items[1].progress.as_mut().unwrap().value = 8,
            |s: &mut Scene| s.items[1].id = "other".into(),
            |s: &mut Scene| s.items[1].rect[0] = 0.25,
            |s: &mut Scene| s.items[1].text = Some("new name".into()),
            |s: &mut Scene| s.items[4].text = Some("hidden".into()),
            |s: &mut Scene| s.items.swap(0, 2),
            |s: &mut Scene| s.notes = "GM draft".into(),
            |s: &mut Scene| s.master = Some(0.5),
        ] {
            let mut mixed = value.clone();
            mutate(&mut mixed);
            assert_eq!(classify(&old, &mixed), None);
        }
        old.items[1].locked = true;
        value.items[1].locked = true;
        assert_eq!(classify(&old, &value), None);
    }

    #[test]
    fn camera_links_dice_and_reviewed_changes_are_distinct() {
        let old = layout();
        let mut next = old.clone();
        next.items[2].dice = Some(scenes::DiceResult {
            sides: 6,
            values: vec![1, 4],
        });
        assert_eq!(classify(&old, &next), Some(Change::Value));
        assert_eq!(classify(&next, &old), Some(Change::Value));
        let mut next = old.clone();
        next.items[5].fit = "cover".into();
        assert_eq!(classify(&old, &next), Some(Change::Camera));
        next.items[5].source_id = Some("new encounter".into());
        assert_eq!(classify(&old, &next), None);
        let mut next = old.clone();
        next.items[0].source_id = Some("map".into());
        assert_eq!(classify(&old, &next), Some(Change::MapLink));
        let mut next = old.clone();
        next.items[3].source_id = Some("event".into());
        assert_eq!(classify(&old, &next), Some(Change::Review));
        let mut next = old.clone();
        next.items[4].hidden = false;
        next.items[2].hidden = true;
        assert_eq!(classify(&old, &next), Some(Change::Review));
        next.items[0].hidden = true;
        assert_eq!(classify(&old, &next), None);
        let mut next = old.clone();
        next.items[4].text = Some("hidden caption".into());
        assert_eq!(classify(&old, &next), None);
        let mut only = old;
        only.items.truncate(1);
        let mut empty = only.clone();
        empty.items[0].hidden = true;
        assert_eq!(classify(&only, &empty), None);
    }
}
