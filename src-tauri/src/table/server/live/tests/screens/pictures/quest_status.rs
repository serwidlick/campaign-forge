//! A remote GM sets a quest's status while the quest is on one TV and a page
//! linking to it is on another: no device but the GM's may notice.
use super::*;

#[tokio::test]
async fn a_quest_status_reaches_no_player_and_moves_no_screen() {
    let table = plain_table().await;
    let host = &table.served;
    let (first, second) = two_displays(&table).await;
    let gm = table.seat("Second GM").await;
    // What a remote GM's app checks before it offers the control.
    assert!(gm.info.quest_status_v1);
    table.pair(&gm.token, "Second GM", true);
    let campaign = table.app.state::<AppState>();
    let page = |kind, name| {
        let shared = serde_json::from_value(json!({"shared":true})).unwrap();
        campaign.create_element(kind, name, Some(shared)).unwrap()
    };
    let quest = page("quest", "The ledger");
    let mut notice = page("lore", "Notice");
    let id = quest.meta.id.clone();
    notice.body = format!("Ask about [The ledger](cf://element/{id}).");
    let notice = encounter_save::save(&table, &gm.token, notice).await;

    // The quest itself as a scene, and a plain handout that links to it.
    poll_media(&table, &first, None).await;
    let mut scene = sample();
    scene["items"][0]["kind"] = json!("handout");
    scene["items"][0]["text"] = Value::Null;
    scene["items"][0]["sourceId"] = json!(id);
    present(&table, &scene, 1).await;
    let picture = paint(&table, 1, &first).await;
    let input = |action: &str| json!({"action":action,"target":2,"id":notice.meta.id});
    let preview = command(host, input("preview")).await.unwrap();
    let mut show = input("show");
    show["proof"] = preview["preview"]["proof"].clone();
    show["epoch"] = preview["epoch"].clone();
    show["revision"] = preview["revision"].clone();
    command(host, show).await.unwrap();
    let text = tv_frame(&table, &second).await;
    assert_eq!(text["text"], "Ask about The ledger.");

    let player = table.seat("Mira").await;
    let get = async |path: &str| {
        let url = format!("{}/api/elements{path}", table.origin);
        let request = table.http.get(url).bearer_auth(&player.token);
        let response = request.send().await.unwrap().error_for_status().unwrap();
        response.text().await.unwrap()
    };
    let one = format!("/{id}");
    let before = (get("").await, get(&one).await);
    let (mut socket, _) = table
        .watch(&player.token, true, |roster| here(roster, "Mira"))
        .await;

    let mut current = campaign.read_element(&id).unwrap();
    for status in ["active", "complete", "dropped"] {
        current.meta.extra.insert("status".into(), json!(status));
        current = encounter_save::save(&table, &gm.token, current).await;
        assert_eq!(current.meta.extra["status"], status);
        assert_eq!((get("").await, get(&one).await), before);
        assert_eq!(tv_frame(&table, &second).await, text);
        let showing = command(host, json!({"action":"status","target":1}))
            .await
            .unwrap();
        assert_eq!(showing["revision"], picture["revision"]);
        assert_eq!(showing["display"], "showing");
        assert!(frame(&table, &first, &picture).await.status().is_success());
    }
    let quiet = tokio::time::timeout(Duration::from_millis(400), socket.next()).await;
    assert!(quiet.is_err(), "a player was told of it: {quiet:?}");

    // As lore the page moves for players, still without the status.
    let version = current.version;
    campaign.change_element_kind(&id, "lore", &version).unwrap();
    let live = tokio::time::timeout(Duration::from_secs(5), socket.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let live = live.to_text().unwrap().to_owned();
    assert!(live.contains(&id), "{live}");
    for raw in [live, get("").await, get(&one).await] {
        assert!(!raw.contains("dropped"), "{raw}");
        assert!(!raw.contains("\"status\""), "{raw}");
    }
    table.close().await;
}
