//! The host's proof of which table and which run it is.
use super::*;
use crate::table::proof::{HostProof, new_nonce};

async fn info(table: &Table) -> TableInfo {
    table
        .http
        .get(format!("{}/api/table", table.origin))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap()
}

#[tokio::test]
async fn anyone_can_ask_the_host_to_prove_its_table() {
    let table = plain_table().await;
    let seen = info(&table).await;
    let (nonce, text) = new_nonce();
    let proof: HostProof = table
        .http
        .get(format!("{}/api/host-proof?nonce={text}", table.origin))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(proof.signed(&nonce));
    assert_eq!(seen.run.as_ref(), Some(&proof.run));
    assert_eq!(seen.table.as_ref(), Some(&proof.table));
    // The same table every time it is asked, and what a seat is told too.
    let joined = table.seat("Ava").await;
    assert_eq!(joined.info.run, seen.run);
    assert_eq!(joined.info.table, seen.table);
    // Neither ID gives away the campaign's own.
    let campaign = table.app.state::<AppState>().current_campaign().unwrap();
    assert!(!json!(seen).to_string().contains(&campaign.id));

    for bad in ["", "?nonce=", "?nonce=abc", &format!("?nonce={text}00")] {
        let refused = table
            .http
            .get(format!("{}/api/host-proof{bad}", table.origin))
            .send()
            .await
            .unwrap();
        assert_eq!(refused.status(), StatusCode::BAD_REQUEST, "{bad}");
    }
    table.close().await;
}
