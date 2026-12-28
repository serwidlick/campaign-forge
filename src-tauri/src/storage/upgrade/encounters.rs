//! Preserve old turn-order opt-ins only in the offline copy. Neither a
//! missing checkbox nor the presence of a private name opts a new row in.
use super::{BTreeMap, File, HashSet, Path, PathBuf, Read, Sha256, WalkDir, error};
use crate::storage::{ElementMeta, campaign::ELEMENTS_DIR, frontmatter, trash::TRASH_DIR};
use serde_yaml_ng::{self as yaml, Value};
use sha2::Digest;
use std::io::{BufRead, BufReader};

type Changes = BTreeMap<PathBuf, Vec<u8>>;

pub(super) fn needs_upgrade(root: &Path) -> Result<bool, String> {
    scan(root, None)
}

pub(super) fn inspect(root: &Path) -> Result<Changes, String> {
    let mut changes = Changes::new();
    scan(root, Some(&mut changes))?;
    Ok(changes)
}

fn scan(root: &Path, mut changes: Option<&mut Changes>) -> Result<bool, String> {
    // Match the live and trash indexes. A moved element still has its
    // original type in frontmatter, independent of its folder name.
    for dir in [ELEMENTS_DIR, TRASH_DIR] {
        let dir = root.join(dir);
        if !dir.is_dir() {
            continue;
        }
        for entry in WalkDir::new(dir)
            .follow_root_links(false)
            .min_depth(2)
            .max_depth(2)
        {
            // An ordinary open leaves out a page that cannot be read, and
            // the element scan lists it for the GM. The offline upgrade
            // converts files, so it still has to account for every one.
            let entry = match entry {
                Ok(entry) => entry,
                Err(_) if changes.is_none() => continue,
                Err(e) => return Err(error(e)),
            };
            let path = entry.path();
            if !entry.file_type().is_file() || path.extension().is_none_or(|ext| ext != "md") {
                continue;
            }
            let relative = path.strip_prefix(root).map_err(error)?;
            match check(path, relative, changes.as_deref_mut()) {
                Ok(true) => return Ok(true),
                Ok(false) => {}
                Err(_) if changes.is_none() => {}
                Err(e) => return Err(format!("{}: {e}", relative.display())),
            }
        }
    }
    Ok(false)
}

fn check(path: &Path, relative: &Path, changes: Option<&mut Changes>) -> Result<bool, String> {
    // Avoid reading bodies or parsing ordinary notes on campaign open.
    let mut file = BufReader::new(File::open(path).map_err(error)?);
    let mut bytes = Vec::new();
    loop {
        let start = bytes.len();
        if file.read_until(b'\n', &mut bytes).map_err(error)? == 0 {
            return Ok(false);
        }
        let marker = matches!(&bytes[start..], b"---\n" | b"---\r\n" | b"---");
        if start == 0 && !marker {
            return Ok(false);
        }
        if start != 0 && marker {
            break;
        }
    }
    let Some((head, _)) = std::str::from_utf8(&bytes)
        .ok()
        .and_then(frontmatter::split)
    else {
        return Ok(false);
    };
    if !head.contains("combatants") && !head.contains('\\') {
        return Ok(false);
    }
    let Ok(meta) = yaml::from_str::<ElementMeta>(head) else {
        return Ok(false);
    };
    if meta.kind != "encounter" || meta.id.trim().is_empty() {
        return Ok(false);
    }
    let Ok(mut header) = yaml::from_str::<Value>(head) else {
        return Ok(false);
    };
    let Some(rows) = header
        .get_mut("combatants")
        .and_then(Value::as_sequence_mut)
    else {
        return Ok(false);
    };
    if !rows.iter().any(needs_conversion) {
        return Ok(false);
    }
    let mut body = Vec::new();
    file.read_to_end(&mut body).map_err(error)?;
    let Ok(body) = std::str::from_utf8(&body) else {
        return Ok(false);
    };
    let Some(changes) = changes else {
        return Ok(true);
    };
    let mut ids: HashSet<_> = rows
        .iter()
        .filter_map(|r| r.get("id")?.as_str().map(str::to_owned))
        .collect();
    for (index, row) in rows.iter_mut().enumerate() {
        // A hand-edited sibling cannot cancel another row's saved opt-in.
        if !needs_conversion(row) {
            continue;
        }
        if missing_id(row) {
            row["id"] = row_id(&meta.id, index, &mut ids).into();
        }
        if alias_opt_in(row) {
            row["showOnScreen"] = true.into();
        }
    }
    // Keep every other YAML field and the exact Markdown, including leading
    // blank lines, mixed line endings and a missing final newline.
    let text = format!(
        "---\n{}---\n{body}",
        yaml::to_string(&header).map_err(error)?
    );
    let (saved, notes) = frontmatter::split(&text).ok_or("Invalid converted encounter.")?;
    if notes != body || yaml::from_str::<Value>(saved).map_err(error)? != header {
        return Err("The converted encounter did not round-trip.".into());
    }
    changes.insert(relative.to_owned(), text.into_bytes());
    Ok(false)
}

fn needs_conversion(row: &Value) -> bool {
    row.is_mapping()
        && row
            .get("id")
            .is_none_or(|id| id.is_null() || id.is_string())
        && row.get("showOnScreen").is_none_or(Value::is_bool)
        && row.get("screenName").is_none_or(Value::is_string)
        && (missing_id(row) || alias_opt_in(row))
}

fn missing_id(row: &Value) -> bool {
    row["id"].as_str().is_none_or(|id| id.trim().is_empty())
}

fn alias_opt_in(row: &Value) -> bool {
    row.get("showOnScreen").is_none()
        && row["screenName"]
            .as_str()
            .is_some_and(|name| !name.trim().is_empty())
}

// Same eight hex digits as rowId(). Reserve even the IDs of later rows
// before deriving any new ones so repeated upgrades produce identical IDs.
fn row_id(encounter: &str, index: usize, used: &mut HashSet<String>) -> String {
    for attempt in 0u64.. {
        let digest = Sha256::digest(format!("combatant:{encounter}:{index}:{attempt}"));
        let id = format!("{digest:x}")[..8].to_owned();
        if used.insert(id.clone()) {
            return id;
        }
    }
    unreachable!()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn encounter(rows: &str) -> String {
        format!(
            "---\nid: night\ntype: encounter\nname: Night\ncreatedAt: x\nupdatedAt: y\nextra: [keep]\ncombatants: {rows}\n---\r\n\r\n\n# Private\r\nNo newline"
        )
    }

    #[test]
    fn preserved_aliases_and_ids_are_stable_and_private_rows_stay_private() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let reserved = row_id("night", 0, &mut HashSet::new());
        let raw = encounter(&format!(
            "[{{name: Secret, screenName: Guide, notes: keep}}, {{id: '{reserved}', screenName: Hidden, showOnScreen: false}}, {{id: ' ', screenName: '  '}}, {{name: Private}}]"
        ));
        for path in ["elements/moved/night.md", ".trash/encounter/night.md"] {
            let path = root.join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, &raw).unwrap();
        }
        assert!(needs_upgrade(root).unwrap());
        let converted = inspect(root).unwrap();
        assert_eq!(converted.len(), 2);
        assert_eq!(converted, inspect(root).unwrap());
        for (path, bytes) in converted {
            assert_eq!(fs::read_to_string(root.join(&path)).unwrap(), raw);
            let (head, body) = frontmatter::split(std::str::from_utf8(&bytes).unwrap()).unwrap();
            assert_eq!(body, frontmatter::split(&raw).unwrap().1);
            let header: Value = yaml::from_str(head).unwrap();
            assert_eq!(header["extra"][0], "keep");
            let rows = header["combatants"].as_sequence().unwrap();
            let ids: HashSet<_> = rows.iter().map(|r| r["id"].as_str().unwrap()).collect();
            assert_eq!(ids.len(), 4);
            assert!(ids.iter().all(|id| id.len() == 8));
            assert_eq!(rows[0]["notes"], "keep");
            assert_eq!(rows[0]["showOnScreen"], true);
            assert_eq!(rows[0]["screenName"], "Guide");
            assert_eq!(rows[1]["id"], reserved);
            assert_eq!(rows[1]["showOnScreen"], false);
            assert!(rows[2..].iter().all(|r| r.get("showOnScreen").is_none()));
            fs::write(root.join(path), bytes).unwrap();
        }
        assert!(!needs_upgrade(root).unwrap());
        assert!(inspect(root).unwrap().is_empty());
    }

    #[test]
    fn mixed_rows_keep_malformed_preferences_verbatim_and_upgrade_valid_aliases() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let path = Path::new("elements/encounter/night.md");
        fs::create_dir_all(root.join(path).parent().unwrap()).unwrap();
        let raw = encounter(
            "[{screenName: Guide}, {id: b, screenName: null}, broken, {screenName: Hidden, showOnScreen: 'true'}]",
        );
        fs::write(root.join(path), &raw).unwrap();
        assert!(needs_upgrade(root).unwrap());
        let converted = inspect(root).unwrap();
        let parse =
            |text: &str| yaml::from_str::<Value>(frontmatter::split(text).unwrap().0).unwrap();
        let original = parse(&raw);
        let current = parse(std::str::from_utf8(&converted[path]).unwrap());
        let rows = current["combatants"].as_sequence().unwrap();
        assert!(rows[0]["id"].is_string());
        assert_eq!(rows[0]["showOnScreen"], true);
        assert_eq!(
            &rows[1..],
            &original["combatants"].as_sequence().unwrap()[1..]
        );
        fs::write(root.join(path), &converted[path]).unwrap();
        assert!(!needs_upgrade(root).unwrap());
    }

    #[test]
    fn ordinary_rows_other_kinds_and_invalid_files_are_untouched() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        fs::create_dir_all(root.join("elements/encounter")).unwrap();
        for raw in [
            encounter("[{id: a}, {id: b, showOnScreen: true, screenName: Scout}]"),
            encounter("[{screenName: Hidden, showOnScreen: 'true'}]"),
            encounter("[{id: settled, showOnScreen: false}, broken]"),
            encounter("[{screenName: Hidden}]").replace("type: encounter", "type: journal"),
            "---\ncombatants: [{name: Invalid}]\n---".into(),
        ] {
            fs::write(root.join("elements/encounter/night.md"), raw).unwrap();
            assert!(!needs_upgrade(root).unwrap());
            assert!(inspect(root).unwrap().is_empty());
        }
    }
}
