//! The hosted table owns the request to stay awake, so every way a table can
//! end gives it back.
use super::*;
use crate::awake::{AwakeState, KeepAwake, fake::System};
use crate::table::{Host, HostStatus, TableState};

impl Table {
    /// The host as `table_start_hosting` builds it, not opened yet.
    fn host_with(&self, awake: KeepAwake) -> Host {
        self.host();
        let state = self.app.state::<TableState>();
        let mut host = state.host.lock().unwrap().take().unwrap();
        host.awake = awake;
        host
    }

    fn start(&self, awake: KeepAwake) -> Result<HostStatus, String> {
        let host = self.host_with(awake);
        self.app.state::<TableState>().open(host)
    }
}

#[tokio::test]
async fn a_table_holds_one_request_until_it_ends() {
    let table = plain_table().await;
    let state = table.app.state::<TableState>();
    let system = System::default();

    let status = table.start(system.keep_awake(true)).unwrap();
    assert_eq!(status.awake.state, AwakeState::On);
    assert_eq!(system.held(), 1);
    // Two starts at once: the table that opens last replaces the other.
    table.start(system.keep_awake(true)).unwrap();
    assert_eq!(system.held(), 1);

    // Stop hosting, and quitting the app.
    crate::table::table_stop_hosting(table.app.state()).unwrap();
    assert_eq!(system.held(), 0);
    table.start(system.keep_awake(true)).unwrap();
    state.shutdown();
    assert_eq!(system.held(), 0);
    table.close().await;
}

#[tokio::test]
async fn a_failed_start_gives_the_request_back() {
    let table = plain_table().await;
    let system = System::default();
    let host = table.host_with(system.keep_awake(true));
    let state = table.app.state::<TableState>();
    std::thread::scope(|scope| {
        let holder = scope.spawn(|| {
            let _guard = state.host.lock().unwrap();
            panic!("poisons the lock, which fails the start");
        });
        assert!(holder.join().is_err());
    });
    assert_eq!(system.held(), 1);
    assert!(state.open(host).is_err());
    assert_eq!(system.held(), 0);
    table.close().await;
}

#[tokio::test]
async fn a_refusal_leaves_the_table_open_and_says_so() {
    let table = plain_table().await;
    table.start(System::default().refuse()).unwrap();
    let status = table.app.state::<TableState>().host_status();
    let status = status.unwrap().expect("still hosting");
    assert_eq!(status.awake.state, AwakeState::Unavailable);
    let sent = serde_json::to_value(&status).unwrap();
    assert_eq!(sent["awake"]["state"], "unavailable");
    assert!(sent["awake"]["onBattery"].is_boolean());
    table.close().await;
}
