use std::fs;

use serde_json::{Value, json};

use super::super::{AppState, Element, SaveElementInput, screen_handout};
use super::render;

fn campaign() -> (tempfile::TempDir, AppState) {
    let folder = tempfile::tempdir().unwrap();
    let state = AppState::default();
    state
        .create_campaign(folder.path().to_str().unwrap().into(), "Table".into(), None)
        .unwrap();
    (folder, state)
}

fn page(state: &AppState, name: &str, body: &str, fields: Value) -> Element {
    let page = state.create_element("note", name, None).unwrap();
    state
        .save_element(SaveElementInput {
            id: page.meta.id,
            name: name.into(),
            tags: vec![],
            body: body.into(),
            extra: Some(serde_json::from_value(fields).unwrap()),
            base_version: Some(page.version),
        })
        .unwrap()
}

#[test]
fn boundaries_use_markdown_and_preserve_an_explicit_empty_section() {
    let body = "Secret\n\n~~~md\n## Players know\nDecoy\n~~~\nSecret too\n\n  ## What the players know: ##\nA **bell**.\n### Rumours\nTwice.\n   ## GM\nHidden";
    assert_eq!(
        render(body, |_| Ok(false)).unwrap(),
        ("A bell.\nRumours\nTwice.".into(), false)
    );
    for body in [
        "Secret\r\n## Players know\r\n## GM\r\nSecret",
        "Players know\n------------\n\nGM\n==\nSecret",
        "# Player-facing\n",
    ] {
        assert_eq!(render(body, |_| Ok(false)).unwrap(), (String::new(), false));
    }
    assert_eq!(
        render("A clue.", |_| Ok(false)).unwrap(),
        ("A clue.".into(), true)
    );
    assert_eq!(
        render("Pay 1/2 now, 1/2 later.", |_| Ok(false)).unwrap().0,
        "Pay 1/2 now, 1/2 later."
    );
}

#[test]
fn multiline_setext_markers_keep_both_sides_of_the_handout_private() {
    for marker in [
        "Players\nknow",
        "What the\r\n**players**\r\nknow:",
        "Player  \nfacing",
    ] {
        let body = format!("Secret\n\n{marker}\n------------\n\nA bell.\n\n## GM\nPrivate");
        assert_eq!(
            render(&body, |_| Ok(false)).unwrap(),
            ("A bell.".into(), false),
            "{marker}"
        );
    }
    let empty = "Secret\n\nPlayers\nknow\n===\n\n# GM\nPrivate";
    assert_eq!(
        render(empty, |_| Ok(false)).unwrap(),
        (String::new(), false)
    );
}

#[test]
fn examples_cannot_authorize_sharing_a_whole_page() {
    for example in [
        "~~~md\nPlayers know\n------------\n~~~",
        "    Players know\n    ------------",
        "```md\n## Players **know**\n```",
        "    ## Players **know**",
        "~~~\n## Players know&colon;\n~~~",
        "~~~\n## Players know&#58;\n~~~",
        "~~~\nPlayers&nbsp;know&#x3a;\n---\n~~~",
        "    ##\tPlayers  \tKNOW: ##",
        "~~~\r\nWhat\r\nthe\r\n**players**\r\nknow:\r\n====\r\n~~~",
        "~~~md\n# __Player__-facing\n~~~",
        "    Player\u{a0} facing\n    ===",
    ] {
        let body = format!("Private\n\n{example}\n\nSecret");
        assert!(render(&body, |_| Ok(false)).is_err(), "{example}");
        assert!(super::super::player_body(&body).0.is_empty(), "{example}");

        let body = format!("{body}\n\n## Players **know**\nA bell.\n   ## GM\nSecret");
        assert_eq!(
            render(&body, |_| Ok(false)).unwrap(),
            ("A bell.".into(), false),
            "{example}"
        );
        assert_eq!(
            super::super::player_body(&body),
            ("A bell.".into(), true),
            "{example}"
        );
    }
    for body in [
        "Players know the route.",
        "## Players knowledge\nx",
        "# What the players know so far",
        "~~~\nPlayers know\n~~~",
        "An ordinary heading\n----\nA bell.",
    ] {
        assert_eq!(super::super::player_body(body), (body.into(), false));
        assert!(render(body, |_| Ok(false)).unwrap().1);
    }
}

#[test]
fn metadata_cannot_swallow_the_end_of_a_public_section() {
    for rule in ["---", "+++"] {
        let body = format!("## Players know\n\n{rule}\nx\n## GM\nSecret\n{rule}");
        assert!(super::super::player_body(&body).0.is_empty());
        assert!(render(&body, |_| Ok(false)).is_err());
    }
}

#[test]
fn ambiguous_or_unsafe_content_cannot_fall_back_to_a_whole_page() {
    for body in [
        "## Players know\nPublic\n## Player facing\nPrivate",
        "## Players know\nPublic\n\nPlayer\nfacing\n---\nPrivate",
        "Players\n`know`\n---\nPrivate",
        "Secret\nPlayers know\n---\nPrivate",
        "Player-\nfacing\n---\nPrivate",
        "> ## Players know\n\nPrivate",
        "##Players know\nPrivate",
        "    ## Players know\n\nPrivate",
        "## Players `know`\nPrivate",
        "## Players know\nPublic\n\n    ## GM\n\nPrivate",
        "## Players know\nPublic\n\n<div>\n## GM\n</div>\n\nPrivate",
        "```\n## Players know\n```\nPrivate",
        "\r## Players know\nPrivate",
        "See <a href='cf://element/unknown'>Private</a>",
        "See https:&#47;&#47;hidden.example",
        "See C:\\notes\\private.md",
        "See assets/maps/secret.png",
        "See [hidden](cf://element/unfinished",
    ] {
        assert!(render(body, |_| Ok(false)).is_err(), "{body}");
    }
    assert!(render(&"x".repeat(256 * 1024 + 1), |_| Ok(false)).is_err());
}

#[test]
fn title_only_handouts_have_a_character_limit_and_keep_the_empty_section() {
    let (folder, state) = campaign();
    let card = page(
        &state,
        "Card",
        "Private\n## Players know\n## GM\nPrivate",
        json!({"shared": true}),
    );
    let path = folder.path().join(card.meta.path);
    let original = fs::read_to_string(&path).unwrap();
    let title = "é".repeat(160);
    fs::write(&path, original.replace("Card", &title)).unwrap();
    let result = screen_handout(&state, &card.meta.id).unwrap();
    assert_eq!(result.title, title);
    assert!(result.text.is_empty());
    assert!(!result.whole_body);
    fs::write(&path, original.replace("Card", &"é".repeat(161))).unwrap();
    assert!(screen_handout(&state, &card.meta.id).is_err());
}

#[test]
fn offline_handouts_withhold_restricted_labels_and_all_resources() {
    let (_folder, state) = campaign();
    let mut body = String::from("## Players know\nMeet ");
    for fields in [
        json!({"author": "Alice"}),
        json!({"shared": true, "audience": ["Alice"]}),
        json!({"shared": true, "audience": "Alice"}),
        json!({"shared": true, "audience": [null]}),
    ] {
        let hidden = page(&state, "Private", "Secret", fields);
        // An explicit handout still requires whole-page review. Mentioning
        // that private page from another handout never grants its label.
        let direct = screen_handout(&state, &hidden.meta.id).unwrap();
        assert!(direct.whole_body);
        assert_eq!(direct.text, "Secret");
        body.push_str(&format!("[**Secret**](cf://element/{}) ", hidden.meta.id));
    }
    let inn = page(&state, "The inn", "Secret", json!({"shared": true}));
    body.push_str(&format!(
        "[Secret](cf://element/11111111-2222-3333-4444-555555555555) [Secret][missing] at [the inn][place].\n\n\
         [Directions](https://secret.example) <https://secret.example> [https://secret.example](https://secret.example)\n\n\
         ![Secret](assets/secret.png)\n\n<script>Secret</script>\n\n## GM\nSecret\n\n[place]: cf://element/{}",
        inn.meta.id
    ));
    let source = page(
        &state,
        "Invitation",
        &body,
        json!({"shared": true, "audience": [], "portrait": "assets/secret.png"}),
    );
    let result = screen_handout(&state, &source.meta.id).unwrap();
    assert_eq!(result.title, "Invitation");
    assert!(!result.whole_body);
    assert_eq!(
        result.text,
        "Meet (hidden) (hidden) (hidden) (hidden) (hidden) (hidden) at the inn.\nDirections (hidden) (hidden)"
    );
}

#[test]
fn approval_tracks_only_the_source_and_relevant_dependencies_without_a_watcher() {
    let (folder, state) = campaign();
    let fields = json!({"shared": true});
    let inn = page(&state, "Inn", "Open", fields.clone());
    let source = page(
        &state,
        "Invite",
        &format!("[Inn](cf://element/{})", inn.meta.id),
        fields.clone(),
    );
    let read = || screen_handout(&state, &source.meta.id).unwrap();
    let first = read();
    assert_eq!(first.text, "Inn");
    assert!(first.whole_body);
    page(&state, "Other", "Unrelated", fields);
    assert_eq!(read().fingerprint, first.fingerprint);

    let path = folder.path().join(inn.meta.path);
    let changed = fs::read_to_string(&path).unwrap().replace("Open", "Closed");
    fs::write(&path, &changed).unwrap();
    let second = read();
    assert_eq!(second.text, first.text);
    assert_ne!(second.fingerprint, first.fingerprint);
    fs::write(&path, changed.replace("shared: true", "shared: false")).unwrap();
    let third = read();
    assert_eq!(third.text, "(hidden)");
    assert_ne!(third.fingerprint, second.fingerprint);
    fs::write(
        &path,
        changed.replace("shared: true", "shared: true\naudience: [mira]"),
    )
    .unwrap();
    assert_eq!(read().fingerprint, third.fingerprint);
    let path = folder.path().join(source.meta.path);
    let changed = fs::read_to_string(&path)
        .unwrap()
        .replace("Invite", "Letter");
    fs::write(&path, changed).unwrap();
    assert_ne!(read().fingerprint, third.fingerprint);
}

#[test]
fn handout_approval_survives_a_sharing_save_on_hand_edited_markdown() {
    let (folder, state) = campaign();
    let source = page(&state, "Invite", "Meet at dawn", json!({"shared": true}));
    let path = folder.path().join(&source.meta.path);
    let original = fs::read_to_string(&path).unwrap();
    let edited = original.replace("\n\nMeet at dawn\n", "\n\r\n\r\nMeet at dawn");
    assert_ne!(edited, original);
    fs::write(&path, edited).unwrap();
    let first = screen_handout(&state, &source.meta.id).unwrap();
    let current = state.read_element(&source.meta.id).unwrap();
    state
        .save_element(SaveElementInput {
            id: current.meta.id,
            name: current.meta.name,
            tags: current.meta.tags,
            body: current.body,
            extra: Some(serde_json::from_value(json!({"shared":false})).unwrap()),
            base_version: Some(current.version),
        })
        .unwrap();
    let second = screen_handout(&state, &source.meta.id).unwrap();
    assert_eq!(second.text, "Meet at dawn");
    assert_eq!(second.fingerprint, first.fingerprint);
}

#[test]
fn duplicate_ids_block_the_source_and_references_before_index_selection() {
    let (folder, state) = campaign();
    let fields = json!({"shared": true});
    let inn = page(&state, "Inn", "Open", fields.clone());
    let source = page(
        &state,
        "Invite",
        &format!("[Inn](cf://element/{})", inn.meta.id),
        fields.clone(),
    );
    let huge = page(&state, "Long", &"x".repeat(64 * 1024), fields);
    assert!(screen_handout(&state, &huge.meta.id).is_err());
    let path = folder.path().join(inn.meta.path);
    let private = fs::read_to_string(&path)
        .unwrap()
        .replace("shared: true", "shared: false");
    fs::write(path.with_file_name("inn-conflict.md"), private).unwrap();
    assert!(screen_handout(&state, &inn.meta.id).is_err());
    assert!(screen_handout(&state, &source.meta.id).is_err());
}
