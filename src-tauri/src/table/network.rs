//! Following this computer's address while a table is hosted. The server
//! listens on every adapter, so it goes on working when the GM moves to
//! another network; this keeps the panel, its QR code and the announcement
//! pointing at where it is now.

use std::collections::HashSet;
use std::net::Ipv4Addr;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Manager};
use tokio::sync::watch;

use super::discovery::{self, Announcement, LanAddress};
use super::{Host, TableState};

/// How long the panel goes on saying that the address changed.
const NOTICE: Duration = Duration::from_secs(10 * 60);

/// How often to look at the adapters.
#[derive(Clone, Copy)]
pub(super) struct Pace {
    pub settled: Duration,
    /// After a difference, before the second look that has to agree.
    pub confirm: Duration,
}

pub(super) const PACE: Pace = Pace {
    settled: Duration::from_secs(5),
    confirm: Duration::from_secs(2),
};

/// Announces the table at these addresses, listed or not.
pub(super) type Announce =
    Box<dyn Fn(&[Ipv4Addr], bool) -> Result<Box<dyn Announcement>, String> + Send>;

/// The host's address changed: what the panel says about it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AddressChange {
    /// People connected when the old address went.
    pub people: usize,
    /// People who have connected since.
    pub connected: usize,
}

struct Move {
    /// When the old address was first seen gone.
    since: Instant,
    /// Roster keys of the people connected then.
    people: HashSet<String>,
    /// When a new address took over; `None` while there is none.
    arrived: Option<Instant>,
}

impl Move {
    /// Long enough ago to stop talking about it.
    fn is_over(&self, now: Instant) -> bool {
        self.arrived
            .is_some_and(|at| now.saturating_duration_since(at) >= NOTICE)
    }
}

/// What a host knows of its place on the network.
pub(super) struct Network {
    port: u16,
    /// The certificate's own address, which stays whatever the IPs do.
    origin: Option<String>,
    announce: Announce,
    /// The addresses in use, best first.
    ips: Vec<Ipv4Addr>,
    /// The last ones there were, kept while there are none.
    last: Vec<Ipv4Addr>,
    /// Whether the first of `last` was on a virtual adapter.
    last_is_virtual: bool,
    /// A different list seen once, and when.
    candidate: Option<(Vec<Ipv4Addr>, Instant)>,
    moved: Option<Move>,
}

impl Network {
    pub fn new(
        port: u16,
        origin: Option<String>,
        addresses: Vec<LanAddress>,
        announce: Announce,
    ) -> Network {
        let ips: Vec<_> = addresses.iter().map(|a| a.ip).collect();
        Network {
            port,
            origin,
            announce,
            last: ips.clone(),
            last_is_virtual: addresses.first().is_some_and(|a| a.is_virtual),
            ips,
            candidate: None,
            moved: None,
        }
    }

    pub fn announce(&self, listed: bool) -> Result<Box<dyn Announcement>, String> {
        (self.announce)(&self.ips, listed)
    }

    /// What players type and the QR codes open.
    pub fn addresses(&self) -> Vec<String> {
        match &self.origin {
            Some(origin) => vec![origin.clone()],
            None => self
                .ips
                .iter()
                .map(|ip| format!("{ip}:{}", self.port))
                .collect(),
        }
    }

    /// `forge.local`, unless the certificate names the table.
    pub fn host_name(&self) -> Option<String> {
        self.origin
            .is_none()
            .then(|| discovery::HOST_NAME.to_owned())
    }

    pub fn is_up(&self) -> bool {
        !self.ips.is_empty()
    }

    /// The addresses players could reach: all of them, or none when only
    /// virtual adapters outlived the network. A VPN or a virtual switch can
    /// stay up with nothing behind it. But a computer can also have its real
    /// address on a virtual switch, so where the first address was on one,
    /// any new address is an arrival.
    fn reachable(&mut self, seen: &[LanAddress]) -> Vec<Ipv4Addr> {
        let first = self.last.first();
        let kept = seen.iter().find(|a| Some(&a.ip) == first);
        if let Some(kept) = kept {
            // The same address can move to a switch made while hosting.
            self.last_is_virtual = kept.is_virtual;
        }
        let reachable = first.is_none()
            || kept.is_some()
            || seen
                .iter()
                .any(|a| !a.is_virtual || (self.last_is_virtual && !self.last.contains(&a.ip)));
        if !reachable {
            return Vec::new();
        }
        seen.iter().map(|a| a.ip).collect()
    }

    /// Takes a list only when two looks in a row agree on it, so a Wi-Fi
    /// reconnect does not flash through its half-finished states. Returns
    /// when the new list was first seen.
    fn settle(&mut self, seen: Vec<Ipv4Addr>, now: Instant) -> Option<Instant> {
        if seen == self.ips {
            self.candidate = None;
            return None;
        }
        match self.candidate.take() {
            Some((ips, since)) if ips == seen => {
                self.ips = seen;
                Some(since)
            }
            _ => {
                self.candidate = Some((seen, now));
                None
            }
        }
    }
}

impl Host {
    /// Acts on one look at this computer's addresses. Never touches the
    /// port, the code, the seats or the GM's listing choice.
    pub(super) fn see_addresses(&mut self, seen: &[LanAddress], now: Instant) {
        let reachable = self.network.reachable(seen);
        if let Some(since) = self.network.settle(reachable, now) {
            self.addresses = self.network.addresses();
            self.note_move(since, now);
            if self.network.is_up() {
                self.network.last.clone_from(&self.network.ips);
                self.network.last_is_virtual = seen.first().is_some_and(|a| a.is_virtual);
            }
            // With no address, the last announcement stands: this computer
            // may come back to the same one.
            if self.network.is_up()
                && let Some(registration) = &mut self.registration
            {
                registration.set_addresses(&self.network.ips);
            }
        }
        if let Some(registration) = &mut self.registration {
            registration.renew();
        } else if self.network.is_up() {
            match self.network.announce(self.broadcast) {
                Ok(registration) => {
                    self.registration = Some(registration);
                    self.announce_error = None;
                    self.host_name = self.network.host_name();
                    // One-tap joins depend on being listed, so they wait
                    // for this.
                    self.easy.set(self.broadcast);
                }
                Err(e) => self.announce_error = Some(e),
            }
        }
    }

    /// Remembers who was here when the address players are told first went.
    /// Any other adapter coming or going, such as a VPN, is not a move.
    fn note_move(&mut self, since: Instant, now: Instant) {
        let first_gone = self
            .network
            .last
            .first()
            .is_some_and(|ip| !self.network.ips.contains(ip));
        let up = self.network.is_up();
        if first_gone {
            let people = self.people(|_| true);
            let arrived = up.then_some(now);
            match &mut self.network.moved {
                // Moving again: whoever is still finding the last place
                // counts too.
                Some(moved) if !moved.is_over(now) => {
                    moved.people.extend(people);
                    if up && moved.arrived.is_some() {
                        moved.since = since;
                    }
                    moved.arrived = arrived.or(moved.arrived);
                }
                moved => {
                    *moved = Some(Move {
                        since,
                        people,
                        arrived,
                    });
                }
            }
        } else if self
            .network
            .moved
            .as_ref()
            .is_some_and(|m| m.arrived.is_none())
        {
            // Back at the same address: nobody has to do anything.
            self.network.moved = None;
        }
    }

    /// Roster keys of the people connected now whose seat `counts`.
    fn people(&self, counts: impl Fn(&super::Player) -> bool) -> HashSet<String> {
        self.players
            .lock()
            .map(|seats| {
                seats
                    .values()
                    .filter(|p| p.online && counts(p))
                    .map(super::Player::person_key)
                    .collect()
            })
            .unwrap_or_default()
    }

    pub(super) fn address_change(&self, now: Instant) -> Option<AddressChange> {
        let moved = self.network.moved.as_ref()?;
        if moved.arrived.is_none() || moved.is_over(now) {
            return None;
        }
        // A socket from before the move can look open for a while after it.
        let connected = self.people(|p| p.connected_since(moved.since));
        Some(AddressChange {
            people: moved.people.len(),
            connected: connected.len(),
        })
    }
}

/// Watches the addresses `look` reports until hosting stops. `None` from
/// `look` means they could not be read, which says nothing about them.
pub(super) async fn follow<R: tauri::Runtime>(
    app: AppHandle<R>,
    mut stop: watch::Receiver<bool>,
    pace: Pace,
    look: impl Fn() -> Option<Vec<LanAddress>> + Clone + Send + 'static,
) {
    let mut wait = pace.settled;
    loop {
        tokio::select! {
            _ = stop.changed() => return,
            _ = tokio::time::sleep(wait) => {}
        }
        let Ok(seen) = tauri::async_runtime::spawn_blocking(look.clone()).await else {
            continue;
        };
        let Some(seen) = seen else { continue };
        let table = app.state::<TableState>();
        let Ok(mut guard) = table.host.lock() else {
            return;
        };
        // Checked under the lock: the host there may be the next table's.
        if *stop.borrow() {
            return;
        }
        let Some(host) = guard.as_mut() else { return };
        host.see_addresses(&seen, Instant::now());
        wait = if host.network.candidate.is_some() {
            pace.confirm
        } else {
            pace.settled
        };
    }
}
