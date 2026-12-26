use super::*;

const SECRET: &str = "- 20:14 the ledger is forged";

fn place(body: &str) -> Result<String, String> {
    let placed = place_captured(body, &[SECRET.to_owned()])?;
    assert_eq!(placed.body.matches(SECRET).count(), 1);
    if !placed.whole_body {
        assert_eq!(project(body, None), project(&placed.body, None));
        assert!(!project(&placed.body, None).0.contains("ledger"));
    }
    // Nothing that was there is lost or reordered.
    let mut rest = placed.body.as_str();
    for line in body.lines() {
        let at = rest
            .find(line)
            .expect("every line is still there, in order");
        rest = &rest[at + line.len()..];
    }
    Ok(placed.body)
}

#[test]
fn a_captured_line_goes_before_the_player_section() {
    for (body, expected) in [
        (
            "\nNotes\n\n## Players know\n\nDocks\n",
            "\nNotes\n\n## Captured\n\n@\n\n## Players know\n\nDocks\n",
        ),
        // An empty section, and one with nothing before it.
        ("## Players know", "## Captured\n\n@\n\n## Players know"),
        (
            "Notes\n## Players know\n\n## Loot\nGold",
            "Notes\n\n## Captured\n\n@\n\n## Players know\n\n## Loot\nGold",
        ),
        // A nested one keeps its parent; under a title it cannot.
        (
            "## People\n\nIvel\n\n### Players know\n\nDocks",
            "## Captured\n\n@\n\n## People\n\nIvel\n\n### Players know\n\nDocks",
        ),
        (
            "# Title\n\n### Players know\nDocks",
            "# Title\n\n## Captured\n\n@\n\n### Players know\nDocks",
        ),
        // Underlined, and with Windows line endings.
        (
            "Notes\n\nPlayers know\n---\nDocks",
            "Notes\n\n## Captured\n\n@\n\nPlayers know\n---\nDocks",
        ),
        (
            "Notes\r\n\r\n## Players know\r\nDocks\r\n",
            "Notes\r\n\r\n## Captured\r\n\r\n@\r\n\r\n## Players know\r\nDocks\r\n",
        ),
    ] {
        assert_eq!(place(body).unwrap(), expected.replace('@', SECRET));
    }
}

#[test]
fn an_existing_captured_section_is_continued_unless_players_read_it() {
    for (body, expected) in [
        (
            "## Captured\n\n- 19:00 old\n\n## Players know\n\nDocks",
            "## Captured\n\n- 19:00 old\n@\n\n## Players know\n\nDocks",
        ),
        (
            "## Captured\n\nprose\n## Notes\n",
            "## Captured\n\nprose\n\n@\n\n## Notes\n",
        ),
        ("## Captured\n", "## Captured\n\n@\n"),
        ("## Captured\n\n- a", "## Captured\n\n- a\n@\n"),
        (
            "## Players know\n\nDocks\n\n## Captured\n\n- a\n",
            "## Players know\n\nDocks\n\n## Captured\n\n- a\n@\n",
        ),
        // This one is part of what players know.
        (
            "# Players know\n\nDocks\n\n## Captured\n\n- a\n",
            "## Captured\n\n@\n\n# Players know\n\nDocks\n\n## Captured\n\n- a\n",
        ),
    ] {
        assert_eq!(place(body).unwrap(), expected.replace('@', SECRET));
    }
}

#[test]
fn a_page_without_a_player_section_is_reported_as_whole() {
    for body in ["", "\n", "Notes\n", "Notes", "```\ncode\n```\n"] {
        let placed = place_captured(body, &[SECRET.to_owned()]).unwrap();
        assert!(placed.whole_body);
        assert!(placed.body.ends_with(&format!("## Captured\n\n{SECRET}\n")));
        place(body).unwrap();
    }
    let real = "```\n## Players know\n```\n\n## Players know\n\nDocks";
    assert!(
        place(real)
            .unwrap()
            .starts_with("```\n## Players know\n```\n\n## Captured")
    );
}

#[test]
fn an_unclear_player_section_or_unsafe_place_is_refused() {
    for body in [
        "```\n## Players know\n```\nDocks",
        "## Players know\na\n\n## Players know\nb",
        "> ## Players know\n> Docks",
        "- ## Players know\n  Docks",
        "Notes\r## Players know\nDocks",
        // The page ends inside a code block, which would swallow the line.
        "Notes\n\n```\nunfinished",
        "Notes\n\n<!-- unfinished",
    ] {
        assert!(place(body).is_err(), "{body:?} was accepted");
    }
}

#[test]
fn text_that_looks_like_markdown_stays_one_list_item() {
    for text in [
        "## Players know",
        "players know",
        "`unclosed",
        "[x]: cf://element/1",
        "- nested",
        "**bold",
    ] {
        let item = format!("- 20:14 {text}");
        for body in ["a\n\n## Players know\n\nb `c`\n", "a"] {
            let placed = place_captured(body, std::slice::from_ref(&item)).unwrap();
            assert!(placed.body.contains(&item));
            assert_eq!(project(body, None).1, project(&placed.body, None).1);
        }
    }
}
