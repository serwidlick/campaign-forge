//! A host whose computer changes address, with a fake announcement: nothing
//! here is announced on the real network.

use std::net::Ipv4Addr;
use std::sync::atomic::{AtomicUsize, Ordering};

use super::*;
use crate::table::discovery::{Announcement, LanAddress};
use crate::table::network::{Network, Pace, follow};
use crate::table::{Host, HostStatus, TableState};

const HOME: Ipv4Addr = Ipv4Addr::new(192, 168, 1, 20);
const HOTSPOT: Ipv4Addr = Ipv4Addr::new(172, 20, 10, 2);
const VPN: Ipv4Addr = Ipv4Addr::new(10, 8, 0, 3);
/// Another virtual adapter's address.
const SWITCH: Ipv4Addr = Ipv4Addr::new(172, 28, 0, 1);

fn on_adapters(ips: &[Ipv4Addr]) -> Vec<LanAddress> {
    ips.iter()
        .map(|&ip| LanAddress {
            ip,
            is_virtual: ip == VPN || ip == SWITCH,
        })
        .collect()
}

/// What the fake announcement was told, in order.
type Log = Arc<Mutex<Vec<String>>>;

struct Fake(Log);

impl Announcement for Fake {
    fn set_listed(&mut self, listed: bool) -> Result<(), String> {
        self.0.lock().unwrap().push(format!("listed {listed}"));
        Ok(())
    }
    fn show_to_screens(&mut self, connecting: bool) -> Result<(), String> {
        self.0.lock().unwrap().push(format!("screens {connecting}"));
        Ok(())
    }
    fn set_addresses(&mut self, ips: &[Ipv4Addr]) {
        self.0.lock().unwrap().push(format!("{ips:?}"));
    }
    fn renew(&mut self) {}
}

/// Hosts `table` at `ips`. The first `failures` announcements fail.
fn host_at(
    table: &Table,
    ips: &[Ipv4Addr],
    origin: Option<&str>,
    broadcast: bool,
    failures: usize,
) -> Log {
    table.host();
    let log = Log::default();
    let fake = log.clone();
    let tries = AtomicUsize::new(0);
    let state = table.app.state::<TableState>();
    let mut guard = state.host.lock().unwrap();
    let host = guard.as_mut().unwrap();
    host.port = 47530;
    host.broadcast = broadcast;
    host.network = Network::new(
        47530,
        origin.map(str::to_owned),
        on_adapters(ips),
        Box::new(move |ips, listed| {
            if tries.fetch_add(1, Ordering::Relaxed) < failures {
                return Err("no network".into());
            }
            fake.lock()
                .unwrap()
                .push(format!("new {ips:?} listed {listed}"));
            Ok(Box::new(Fake(fake.clone())))
        }),
    );
    host.addresses = host.network.addresses();
    match host.network.announce(broadcast) {
        Ok(registration) => host.registration = Some(registration),
        Err(e) => host.announce_error = Some(e),
    }
    host.host_name = host
        .registration
        .as_ref()
        .and_then(|_| host.network.host_name());
    host.easy.set(broadcast && host.registration.is_some());
    log.lock().unwrap().clear();
    log
}

fn with_host<T>(table: &Table, act: impl FnOnce(&mut Host) -> T) -> T {
    let state = table.app.state::<TableState>();
    let mut guard = state.host.lock().unwrap();
    act(guard.as_mut().unwrap())
}

/// Two looks that agree.
fn settle(table: &Table, ips: &[Ipv4Addr]) -> HostStatus {
    with_host(table, |host| {
        host.see_addresses(&on_adapters(ips), Instant::now());
        host.see_addresses(&on_adapters(ips), Instant::now());
        host.status()
    })
}

fn told(log: &Log) -> Vec<String> {
    std::mem::take(&mut log.lock().unwrap())
}

#[tokio::test]
async fn a_new_address_reaches_the_panel_and_the_announcement_and_nothing_else() {
    for broadcast in [true, false] {
        let table = plain_table().await;
        let log = host_at(&table, &[HOME], None, broadcast, 0);
        let token = table.seat("Mira").await.token;
        let before = with_host(&table, |host| host.status());
        assert_eq!(before.addresses, ["192.168.1.20:47530"]);
        assert!(before.address_change.is_none());

        let once = with_host(&table, |host| {
            host.see_addresses(&on_adapters(&[HOTSPOT]), Instant::now());
            host.status()
        });
        assert_eq!(once.addresses, before.addresses, "one look is not enough");

        let after = with_host(&table, |host| {
            host.see_addresses(&on_adapters(&[HOTSPOT]), Instant::now());
            host.status()
        });
        assert_eq!(after.addresses, ["172.20.10.2:47530"]);
        assert!(after.on_network && after.address_change.is_some());
        assert_eq!(told(&log), ["[172.20.10.2]"]);

        assert_eq!(after.port, before.port);
        assert_eq!(after.code, before.code);
        assert_eq!(after.host_name.as_deref(), Some("forge.local"));
        assert_eq!(after.broadcast, broadcast);
        assert_eq!(table.served.easy.is_on(), broadcast);
        assert!(authorize(&table.served, &token, false).is_ok());
        table.close().await;
    }
}

#[tokio::test]
async fn a_flicker_changes_nothing() {
    let table = plain_table().await;
    let log = host_at(&table, &[HOME], None, true, 0);
    with_host(&table, |host| {
        for ips in [vec![], vec![HOME], vec![HOTSPOT], vec![], vec![HOME]] {
            host.see_addresses(&on_adapters(&ips), Instant::now());
            assert_eq!(host.status().addresses, ["192.168.1.20:47530"]);
            assert!(host.status().on_network);
        }
    });
    assert!(told(&log).is_empty());
    table.close().await;
}

#[tokio::test]
async fn losing_the_network_keeps_the_table_and_its_last_announcement() {
    let table = plain_table().await;
    let log = host_at(&table, &[HOME], None, true, 0);
    let token = table.seat("Mira").await.token;

    let off = settle(&table, &[]);
    assert!(!off.on_network && off.addresses.is_empty());
    assert!(off.address_change.is_none());
    assert_eq!(off.host_name.as_deref(), Some("forge.local"));
    assert!(told(&log).is_empty());
    assert!(authorize(&table.served, &token, false).is_ok());

    // Back where it was: announced again, but nobody has to do anything.
    let back = settle(&table, &[HOME]);
    assert!(back.on_network && back.address_change.is_none());
    assert_eq!(told(&log), ["[192.168.1.20]"]);

    // By way of no network at all, somewhere else is still a move.
    settle(&table, &[]);
    assert!(settle(&table, &[HOTSPOT]).address_change.is_some());
    table.close().await;
}

#[tokio::test]
async fn a_vpn_joins_the_list_without_being_a_move() {
    let table = plain_table().await;
    let log = host_at(&table, &[HOME], None, true, 0);
    let on = settle(&table, &[HOME, VPN]);
    assert_eq!(on.addresses, ["192.168.1.20:47530", "10.8.0.3:47530"]);
    assert!(on.address_change.is_none());
    assert_eq!(told(&log), ["[192.168.1.20, 10.8.0.3]"]);
    assert!(settle(&table, &[HOME]).address_change.is_none());
    table.close().await;
}

#[tokio::test]
async fn a_vpn_left_behind_is_not_a_network() {
    let table = plain_table().await;
    let log = host_at(&table, &[HOME, VPN], None, true, 0);
    // The Wi-Fi drops and the VPN's adapter stays. Another virtual one may
    // even start meanwhile.
    for left in [&[VPN][..], &[VPN, SWITCH]] {
        let off = settle(&table, left);
        assert!(!off.on_network && off.addresses.is_empty(), "{left:?}");
        assert!(off.address_change.is_none());
        assert!(told(&log).is_empty(), "the last announcement stands");
    }
    let back = settle(&table, &[HOME, VPN]);
    assert!(back.on_network && back.address_change.is_none());

    // The real arrival is the move, however long it took.
    settle(&table, &[VPN]);
    let away = Instant::now() + Duration::from_secs(3600);
    let moved = with_host(&table, |host| {
        host.see_addresses(&on_adapters(&[HOTSPOT, VPN]), away);
        host.see_addresses(&on_adapters(&[HOTSPOT, VPN]), away);
        host.address_change(away)
    });
    assert!(moved.is_some());
    let status = with_host(&table, |host| host.status());
    assert_eq!(status.addresses, ["172.20.10.2:47530", "10.8.0.3:47530"]);
    table.close().await;
}

#[tokio::test]
async fn a_second_real_adapter_takes_over_at_once() {
    let table = plain_table().await;
    host_at(&table, &[HOME, HOTSPOT], None, true, 0);
    // The cable is pulled and the Wi-Fi was on all along.
    let after = settle(&table, &[HOTSPOT]);
    assert!(after.on_network && after.address_change.is_some());
    table.close().await;
}

#[tokio::test]
async fn a_computer_whose_real_address_is_on_a_virtual_switch_is_followed() {
    let table = plain_table().await;
    // Hyper-V moves the network card's address to its external switch.
    let on = host_at(&table, &[SWITCH], None, true, 0);
    assert!(with_host(&table, |host| host.status()).on_network);
    assert!(settle(&table, &[SWITCH, VPN]).on_network);
    assert!(!settle(&table, &[]).on_network);
    let elsewhere = settle(&table, &[VPN]);
    assert!(!elsewhere.on_network, "the VPN was there before");
    assert!(settle(&table, &[SWITCH, VPN]).on_network);
    told(&on);

    // The same address moving to such a switch while hosting is no loss.
    let table2 = plain_table().await;
    host_at(&table2, &[HOME], None, true, 0);
    let bridged = with_host(&table2, |host| {
        let seen = [LanAddress {
            ip: HOME,
            is_virtual: true,
        }];
        host.see_addresses(&seen, Instant::now());
        host.see_addresses(&seen, Instant::now());
        host.status()
    });
    assert!(bridged.on_network && bridged.address_change.is_none());
    let moved = settle(&table2, &[SWITCH]);
    assert!(moved.on_network && moved.address_change.is_some());
    table2.close().await;
    table.close().await;
}

#[tokio::test]
async fn a_late_first_announcement_follows_the_listing_choice() {
    for broadcast in [true, false] {
        let table = plain_table().await;
        // Fails when hosting starts, and once more after the network is up.
        let log = host_at(&table, &[], None, broadcast, 2);
        let off = settle(&table, &[]);
        assert!(off.host_name.is_none() && off.announce_error.is_some());

        with_host(&table, |host| {
            host.see_addresses(&on_adapters(&[HOME]), Instant::now());
            host.see_addresses(&on_adapters(&[HOME]), Instant::now());
        });
        assert!(!table.served.easy.is_on(), "not listed yet");
        with_host(&table, |host| {
            host.see_addresses(&on_adapters(&[HOME]), Instant::now())
        });
        let up = with_host(&table, |host| host.status());
        assert_eq!(
            told(&log),
            [format!("new [192.168.1.20] listed {broadcast}")]
        );
        assert_eq!(up.host_name.as_deref(), Some("forge.local"));
        assert!(up.announce_error.is_none() && up.address_change.is_none());
        assert_eq!(table.served.easy.is_on(), broadcast);
        table.close().await;
    }
}

#[tokio::test]
async fn a_certificate_table_keeps_its_name_and_announces_its_new_address() {
    let table = plain_table().await;
    let log = host_at(&table, &[HOME], Some("https://gm.example"), true, 0);
    let after = settle(&table, &[HOTSPOT]);
    assert_eq!(after.addresses, ["https://gm.example"]);
    assert!(after.host_name.is_none() && after.address_change.is_some());
    assert_eq!(told(&log), ["[172.20.10.2]"]);
    table.close().await;
}

#[tokio::test]
async fn a_move_counts_who_was_here_and_who_has_connected_since() {
    let table = plain_table().await;
    host_at(&table, &[HOME], None, true, 0);
    let mira = table.seat("Mira").await.token;
    let tam = table.seat("Tam").await.token;
    // Their sockets look open to the host for a while after the move.
    let open = async |token: &str| {
        let mut socket = connect(&table.origin, &table.http, None, token, true).await;
        // The first frame comes once the host has counted the socket.
        receive(&mut socket).await;
        socket
    };
    let _old = [open(&mira).await, open(&tam).await];
    let counts = |table: &Table, now| {
        with_host(table, |host| host.address_change(now)).map(|c| (c.people, c.connected))
    };
    settle(&table, &[HOTSPOT]);
    let now = Instant::now();
    assert_eq!(counts(&table, now), Some((2, 0)));
    let _new = open(&mira).await;
    assert_eq!(counts(&table, now), Some((2, 1)));
    assert_eq!(counts(&table, now + Duration::from_secs(601)), None);
    table.close().await;
}

#[tokio::test]
async fn the_addresses_are_followed_until_hosting_stops() {
    let table = plain_table().await;
    host_at(&table, &[HOME], None, true, 0);
    let seen = Arc::new(Mutex::new(Some(on_adapters(&[HOME]))));
    let looks = Arc::new(AtomicUsize::new(0));
    let (source, count) = (seen.clone(), looks.clone());
    let pace = Pace {
        settled: Duration::from_millis(20),
        confirm: Duration::from_millis(5),
    };
    let task = tokio::spawn(follow(
        table.app.handle().clone(),
        table.stop.subscribe(),
        pace,
        move || {
            count.fetch_add(1, Ordering::Relaxed);
            source.lock().unwrap().clone()
        },
    ));
    // Waits until the source has been read `n` more times.
    let looked = async |n: usize| {
        let until = looks.load(Ordering::Relaxed) + n;
        while looks.load(Ordering::Relaxed) < until {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    };
    let following = async {
        // Adapters that cannot be read say nothing about the network.
        *seen.lock().unwrap() = None;
        looked(4).await;
        assert!(with_host(&table, |host| host.status()).on_network);
        *seen.lock().unwrap() = Some(on_adapters(&[HOTSPOT]));
        looked(4).await;
        let status = with_host(&table, |host| host.status());
        assert_eq!(status.addresses, ["172.20.10.2:47530"]);
        table.stop.send_replace(true);
        task.await.unwrap();
    };
    tokio::time::timeout(Duration::from_secs(10), following)
        .await
        .unwrap();
    table.close().await;
}
