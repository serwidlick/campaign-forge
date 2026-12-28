//! Finding tables on the local network with mDNS / DNS-SD, the same
//! mechanism printers and AirPlay use. A hosting GM registers
//! `_campaignforge._tcp.local.`; a player browses for it. Networks with
//! client isolation (guest and corporate Wi-Fi) block this, which is why the
//! join screen also takes a typed address.

use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr};
use std::sync::{Arc, LazyLock, Mutex};

use mdns_sd::{DaemonEvent, Receiver, ServiceDaemon, ServiceEvent, ServiceInfo};
use serde::Serialize;

pub const SERVICE_TYPE: &str = "_campaignforge._tcp.local.";

/// The name a hosting machine answers to on the LAN, the same for every GM
/// so the phone address is always `http://forge.local/`. The daemon answers
/// A queries for it (RFC 6762 host records) and probes before announcing;
/// if another GM on the same network already holds it, mDNS renames ours
/// and players fall back to the IP addresses, which are always shown too.
pub const HOST_NAME: &str = "forge.local";

/// A table seen on the network.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FoundTable {
    /// mDNS full name; stable while the table is up.
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub system: Option<String>,
    /// `ip:port` candidates, IPv4 only, sorted.
    pub addresses: Vec<String>,
    /// Resolved service endpoints used to dial a discovered TLS name.
    pub endpoints: Vec<std::net::SocketAddr>,
    /// An unlisted table whose GM is connecting a screen: see
    /// [`Announcement::show_to_screens`]. Not for players' lists.
    pub screens_only: bool,
}

/// A service type nobody browses for, registered while the GM has the
/// table off the network's lists: the daemon answers [`HOST_NAME`] only for
/// the host of a registered service, and seated phones reach the table (and
/// keep their device key, which is per origin) by that name.
const HOST_ONLY_TYPE: &str = "_forgehost._tcp.local.";

/// The TXT key carrying a listed table's own IPv4 addresses, best first,
/// comma separated. Browsers dial these rather than whatever the SRV host
/// name resolves to: every GM's host name starts as [`HOST_NAME`], and once
/// mDNS has renamed one of them its answers can still name the old host,
/// so the name alone may point two tables at one machine.
const IPS_KEY: &str = "ips";

/// The TXT key on a table shown to screens only.
const SCREENS_KEY: &str = "screens";

/// The longest TXT entry mDNS takes, key and `=` included.
const TXT_MAX: usize = 255;

/// The longest instance label mDNS allows is 63 bytes; this leaves room
/// for the tag.
const INSTANCE_MAX: usize = 50;

/// Ends every instance label this app run announces, so its own table can
/// be told apart in the rooms list whatever addresses others share, and
/// two tables never share a label (which mDNS would rename).
static HOST_TAG: LazyLock<String> =
    LazyLock::new(|| uuid::Uuid::new_v4().simple().to_string()[..6].to_owned());

/// Who can find the table on the network.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Audience {
    Everyone,
    /// Screens, while the GM is connecting one.
    Screens,
    /// Nobody: only the host name answers.
    Nobody,
}

impl From<bool> for Audience {
    fn from(listed: bool) -> Self {
        if listed { Self::Everyone } else { Self::Nobody }
    }
}

/// What a table announces, kept so it can announce again.
struct Advert {
    campaign: String,
    /// The listed service's instance label: see [`instance_label`].
    instance: String,
    system: Option<String>,
    ips: Vec<Ipv4Addr>,
    /// The [`IPS_KEY`] value: see [`listed_ips`].
    listed_ips: Option<String>,
    port: u16,
    origin: Option<String>,
}

impl Advert {
    fn set_ips(&mut self, ips: &[Ipv4Addr]) {
        self.ips = ips.to_vec();
        self.listed_ips = listed_ips(ips);
    }

    /// The table's own service, or with nobody to find it, the bare host
    /// name. For screens it has a label and a host name of its own, so
    /// withdrawing it leaves [`HOST_NAME`] in everyone's caches.
    fn service_info(&self, audience: Audience) -> Result<ServiceInfo, String> {
        let screens = audience == Audience::Screens;
        let (host, instance) = if screens {
            (
                format!("forge-{}.local.", *HOST_TAG),
                format!("tv {}", self.instance),
            )
        } else {
            (format!("{HOST_NAME}."), self.instance.clone())
        };
        let addrs: Vec<IpAddr> = self.ips.iter().copied().map(IpAddr::V4).collect();
        let info = if audience != Audience::Nobody {
            let mut props: Vec<(&str, String)> = vec![("campaign", self.campaign.clone())];
            if let Some(ips) = &self.listed_ips {
                props.push((IPS_KEY, ips.clone()));
            }
            if let Some(origin) = &self.origin {
                props.push(("https", origin.clone()));
            }
            if let Some(system) = &self.system {
                props.push(("system", system.clone()));
            }
            if screens {
                props.push((SCREENS_KEY, "only".to_owned()));
            }
            ServiceInfo::new(
                SERVICE_TYPE,
                &instance,
                &host,
                &addrs[..],
                self.port,
                &props[..],
            )
        } else {
            let none: &[(&str, &str)] = &[];
            ServiceInfo::new(HOST_ONLY_TYPE, "forge", &host, &addrs[..], self.port, none)
        }
        .map_err(|e| format!("mDNS registration failed: {e}"))?;
        Ok(if addrs.is_empty() {
            info.enable_addr_auto()
        } else {
            info
        })
    }
}

/// The [`IPS_KEY`] value for a host announcing `ips` (best first): its LAN
/// addresses in that order, cut to fit one TXT entry; none when it has none.
fn listed_ips(ips: &[Ipv4Addr]) -> Option<String> {
    let room = TXT_MAX - IPS_KEY.len() - 1;
    let mut out = String::new();
    for ip in ips
        .iter()
        .filter(|ip| ip.is_private() || ip.is_link_local())
    {
        let ip = ip.to_string();
        let comma = usize::from(!out.is_empty());
        if out.len() + comma + ip.len() > room {
            break;
        }
        if comma == 1 {
            out.push(',');
        }
        out.push_str(&ip);
    }
    (!out.is_empty()).then_some(out)
}

/// The instance label for a listed table: its campaign name, lower case,
/// without dots, cut to fit, and ending in `tag` so it is unique on the
/// network. Players see the campaign from TXT, not this.
fn instance_label(campaign: &str, tag: &str) -> String {
    let name: String = campaign
        .chars()
        .map(|c| if c == '.' { ' ' } else { c })
        .flat_map(char::to_lowercase)
        .collect();
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut cut = name.len().min(INSTANCE_MAX);
    while !name.is_char_boundary(cut) {
        cut -= 1;
    }
    let name = name[..cut].trim_end();
    let name = if name.is_empty() {
        "campaign forge"
    } else {
        name
    };
    format!("{name} {tag}")
}

/// Whether the table found under `fullname` was announced by an app run
/// whose tag is `tag`.
fn announced_by(fullname: &str, tag: &str) -> bool {
    instance_of(fullname)
        .strip_suffix(tag)
        .is_some_and(|name| name.ends_with(' '))
}

/// A table's announcement while it is up. Dropping it withdraws it.
pub trait Announcement: Send {
    /// Lists the table on the network, or takes it off the lists while
    /// keeping [`HOST_NAME`] answering.
    fn set_listed(&mut self, listed: bool) -> Result<(), String>;

    /// While the GM connects a screen, a TV finds the table in its list even
    /// if the GM keeps it off the players' lists.
    fn show_to_screens(&mut self, connecting: bool) -> Result<(), String>;

    /// Announces the table at these addresses instead, under the same name
    /// and the same listing choice, from the next [`Self::renew`].
    fn set_addresses(&mut self, ips: &[Ipv4Addr]);

    /// Called every few seconds: announces again where that is needed.
    fn renew(&mut self);
}

/// A hosted table's registration. Unregisters on drop.
pub struct Registration {
    daemon: ServiceDaemon,
    advert: Advert,
    listed: bool,
    /// The full name registered now: the table's, or the bare host's.
    fullname: String,
    /// What the daemon says it noticed, for [`Announcement::renew`].
    events: Option<Receiver<DaemonEvent>>,
    /// The daemon has yet to be told, or told again, about this advert.
    stale: bool,
    /// The full name shown to screens as well, while the GM connects one.
    screens: Option<String>,
}

impl Announcement for Registration {
    /// The new service is registered before
    /// the old is withdrawn. The withdrawal's goodbye covers the host's
    /// address too, so `forge.local` drops out of caches briefly, until
    /// mdns-sd re-announces the new service about a second later.
    fn set_listed(&mut self, listed: bool) -> Result<(), String> {
        if listed == self.listed {
            return Ok(());
        }
        let info = self.advert.service_info(listed.into())?;
        let fullname = info.get_fullname().to_owned();
        self.daemon
            .register(info)
            .map_err(|e| format!("mDNS registration failed: {e}"))?;
        let old = std::mem::replace(&mut self.fullname, fullname);
        self.listed = listed;
        let _ = self.daemon.unregister(&old);
        if listed {
            self.show_to_screens(false)?;
        }
        Ok(())
    }

    fn show_to_screens(&mut self, connecting: bool) -> Result<(), String> {
        let show = connecting && !self.listed;
        if show == self.screens.is_some() {
            return Ok(());
        }
        if let Some(old) = self.screens.take() {
            let _ = self.daemon.unregister(&old);
            return Ok(());
        }
        let info = self.advert.service_info(Audience::Screens)?;
        let fullname = info.get_fullname().to_owned();
        self.daemon
            .register(info)
            .map_err(|e| format!("mDNS registration failed: {e}"))?;
        self.screens = Some(fullname);
        Ok(())
    }

    fn set_addresses(&mut self, ips: &[Ipv4Addr]) {
        self.advert.set_ips(ips);
        self.stale = true;
    }

    /// The daemon looks for new adapters on a timer of its own, and does not
    /// announce a service with fixed addresses on one it finds. So a table
    /// registered at its new address too early for the daemon, or whose
    /// adapter went and came back unchanged, has to be registered again once
    /// the daemon reports the address.
    fn renew(&mut self) {
        for event in self.events.iter().flat_map(Receiver::try_iter) {
            if let DaemonEvent::IpAdd(IpAddr::V4(ip)) = event {
                self.stale |= self.advert.ips.contains(&ip);
            }
        }
        if self.stale {
            let screens = self.screens.as_ref().map(|_| Audience::Screens);
            // Left stale when the daemon is too busy to take them all.
            self.stale = ![Some(self.listed.into()), screens]
                .into_iter()
                .flatten()
                .all(|audience| {
                    self.advert
                        .service_info(audience)
                        .is_ok_and(|info| self.daemon.register(info).is_ok())
                });
        }
    }
}

impl Drop for Registration {
    fn drop(&mut self) {
        let _ = self.show_to_screens(false);
        let _ = self.daemon.unregister(&self.fullname);
        let _ = self.daemon.shutdown();
    }
}

/// Announces a table: listed, or (`listed` false) only its host name, so
/// the campaign's name never goes out. `ips` are the host's LAN addresses;
/// with none given, mDNS picks them up itself.
pub fn register(
    campaign: &str,
    system: Option<&str>,
    ips: &[Ipv4Addr],
    port: u16,
    origin: Option<&str>,
    listed: bool,
) -> Result<Registration, String> {
    let advert = Advert {
        campaign: campaign.to_owned(),
        instance: instance_label(campaign, &HOST_TAG),
        system: system.map(str::to_owned),
        ips: ips.to_vec(),
        listed_ips: listed_ips(ips),
        port,
        origin: origin.map(str::to_owned),
    };
    let info = advert.service_info(listed.into())?;
    let fullname = info.get_fullname().to_owned();
    let daemon = ServiceDaemon::new().map_err(|e| format!("mDNS unavailable: {e}"))?;
    let events = daemon.monitor().ok();
    if let Err(e) = daemon.register(info) {
        // A failed announcement is tried again, so leave no daemon behind.
        let _ = daemon.shutdown();
        return Err(format!("mDNS registration failed: {e}"));
    }
    Ok(Registration {
        daemon,
        advert,
        listed,
        fullname,
        events,
        stale: false,
        screens: None,
    })
}

/// A browse in progress. Results accumulate until stopped.
pub struct Browser {
    daemon: ServiceDaemon,
    found: Arc<Mutex<HashMap<String, FoundTable>>>,
}

impl Browser {
    pub fn start() -> Result<Browser, String> {
        let daemon = ServiceDaemon::new().map_err(|e| format!("mDNS unavailable: {e}"))?;
        let receiver = daemon
            .browse(SERVICE_TYPE)
            .map_err(|e| format!("mDNS browse failed: {e}"))?;
        let found: Arc<Mutex<HashMap<String, FoundTable>>> = Arc::default();
        let sink = found.clone();
        std::thread::spawn(move || {
            while let Ok(event) = receiver.recv() {
                match event {
                    ServiceEvent::ServiceResolved(info) => {
                        let endpoints = endpoints_of(
                            info.get_property_val_str(IPS_KEY),
                            info.get_addresses_v4(),
                            info.get_port(),
                        );
                        let addresses =
                            discovered_addresses(info.get_property_val_str("https"), &endpoints);
                        let fullname = info.get_fullname().to_owned();
                        let name = info
                            .get_property_val_str("campaign")
                            .map(str::to_owned)
                            .unwrap_or_else(|| instance_of(&fullname));
                        let system = info.get_property_val_str("system").map(str::to_owned);
                        let screens_only = info.get_property(SCREENS_KEY).is_some();
                        if let Ok(mut map) = sink.lock() {
                            map.insert(
                                fullname.clone(),
                                FoundTable {
                                    id: fullname,
                                    name,
                                    system,
                                    addresses,
                                    endpoints,
                                    screens_only,
                                },
                            );
                        }
                    }
                    ServiceEvent::ServiceRemoved(_, fullname) => {
                        if let Ok(mut map) = sink.lock() {
                            map.remove(&fullname);
                        }
                    }
                    _ => {}
                }
            }
        });
        Ok(Browser { daemon, found })
    }

    pub fn tables(&self) -> Vec<FoundTable> {
        let mut out: Vec<FoundTable> = self
            .found
            .lock()
            .map(|m| m.values().cloned().collect())
            .unwrap_or_default();
        out.sort_by(|a, b| a.name.cmp(&b.name));
        out
    }
}

impl FoundTable {
    /// Whether this app run announced it: this machine's own table.
    pub fn is_ours(&self) -> bool {
        announced_by(&self.id, &HOST_TAG)
    }
}

impl Drop for Browser {
    fn drop(&mut self) {
        let _ = self.daemon.stop_browse(SERVICE_TYPE);
        let _ = self.daemon.shutdown();
    }
}

/// The TXT name selects a certificate identity. The connection itself always
/// goes to an IP from the service record, including on WebSocket reconnect.
fn discovered_addresses(secure: Option<&str>, endpoints: &[std::net::SocketAddr]) -> Vec<String> {
    let Some(first) = endpoints.first() else {
        return Vec::new();
    };
    let Some(raw) = secure else {
        return endpoints.iter().map(ToString::to_string).collect();
    };
    let origin = reqwest::Url::parse(raw.trim()).ok().filter(|url| {
        url.scheme() == "https"
            && url.port_or_known_default() == Some(first.port())
            && url.username().is_empty()
            && url.password().is_none()
            && url.path() == "/"
            && url.query().is_none()
            && url.fragment().is_none()
            && url
                .host_str()
                .is_some_and(|host| match host.parse::<IpAddr>() {
                    Ok(ip) => endpoints.iter().any(|addr| addr.ip() == ip),
                    Err(_) => !host.starts_with('['),
                })
    });
    origin.map_or_else(
        || {
            endpoints
                .iter()
                .map(|addr| format!("https://{addr}"))
                .collect()
        },
        |url| vec![url.origin().ascii_serialization()],
    )
}

/// Where a found table answers, LAN addresses only. A table that lists its
/// own addresses is dialled at those, keeping its order but putting first
/// the ones its host name also resolved to here, then any on the same /24
/// as one that did: mDNS answers only with addresses on the asker's own
/// subnet, even when the name it was asked belongs to another machine.
/// With none listed (older versions), the resolved addresses, sorted.
fn endpoints_of(
    listed: Option<&str>,
    resolved: impl IntoIterator<Item = Ipv4Addr>,
    port: u16,
) -> Vec<std::net::SocketAddr> {
    let lan = |ip: &Ipv4Addr| ip.is_private() || ip.is_link_local();
    let mut resolved: Vec<Ipv4Addr> = resolved.into_iter().filter(lan).collect();
    let mut own: Vec<Ipv4Addr> = Vec::new();
    for ip in listed
        .into_iter()
        .flat_map(|ips| ips.split(','))
        .filter_map(|ip| ip.trim().parse().ok())
        .filter(lan)
    {
        if !own.contains(&ip) {
            own.push(ip);
        }
    }
    let ips = if own.is_empty() {
        resolved.sort();
        resolved.dedup();
        resolved
    } else {
        let net = |ip: &Ipv4Addr| u32::from(*ip) >> 8;
        // Stable: within each group the table's own order stands.
        own.sort_by_key(|ip| {
            (
                !resolved.contains(ip),
                !resolved.iter().any(|r| net(r) == net(ip)),
            )
        });
        own
    };
    ips.into_iter()
        .map(|ip| std::net::SocketAddr::from((ip, port)))
        .collect()
}

fn instance_of(fullname: &str) -> String {
    fullname
        .strip_suffix(SERVICE_TYPE)
        .map(|s| s.trim_end_matches('.'))
        .unwrap_or(fullname)
        .to_owned()
}

/// One of this machine's addresses.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LanAddress {
    pub ip: Ipv4Addr,
    /// On an adapter that looks like a VPN or a virtual switch, which can
    /// stay up with no network behind it.
    pub is_virtual: bool,
}

/// This machine's LAN IPv4 addresses, most useful first: home-network
/// ranges on physical adapters before VPN tunnels and virtual switches, so
/// the address players are told (and the QR code) points at the Wi-Fi
/// rather than at a VPN. `None` when the adapters could not be read.
pub fn lan_ipv4_addresses() -> Option<Vec<LanAddress>> {
    let adapters = if_addrs::get_if_addrs().ok()?;
    Some(usable_addresses(adapters.iter().filter_map(
        |adapter| match adapter.ip() {
            IpAddr::V4(ip) => Some((adapter.name.as_str(), ip, adapter.is_oper_up())),
            IpAddr::V6(_) => None,
        },
    )))
}

/// Orders `(adapter, address, up)` candidates best first. An adapter that
/// is down can keep its last address: Windows leaves a disconnected Wi-Fi
/// card its old lease. Nothing answers there, and a player told to dial it
/// only times out, so those are dropped, unless nothing reports up at all,
/// not even loopback: then the system does not say, and a guess is better.
fn usable_addresses<'a>(
    adapters: impl IntoIterator<Item = (&'a str, Ipv4Addr, bool)>,
) -> Vec<LanAddress> {
    let mut adapters: Vec<_> = adapters.into_iter().collect();
    if adapters.iter().any(|(_, _, up)| *up) {
        adapters.retain(|(_, _, up)| *up);
    }
    let mut found: Vec<(u8, Ipv4Addr)> = adapters
        .into_iter()
        .filter(|(_, ip, _)| !ip.is_loopback() && !ip.is_link_local())
        .map(|(name, ip, _)| (address_rank(name, ip), ip))
        .collect();
    found.sort();
    let mut out: Vec<LanAddress> = Vec::new();
    for (rank, ip) in found {
        if out.iter().all(|known| known.ip != ip) {
            out.push(LanAddress {
                ip,
                is_virtual: rank >= VIRTUAL_RANK,
            });
        }
    }
    out
}

/// Added to the rank of a virtual adapter: see [`address_rank`].
const VIRTUAL_RANK: u8 = 10;

/// Lower is better. Adapter names that smell of VPNs or virtual machines go
/// after everything else; within a group, 192.168.x.x beats 172.16-31.x.x
/// beats 10.x.x.x beats anything public.
fn address_rank(adapter: &str, ip: Ipv4Addr) -> u8 {
    const VIRTUAL: [&str; 17] = [
        "vpn",
        "proton",
        "wireguard",
        "wintun",
        "tap-",
        "tun",
        "tailscale",
        "zerotier",
        "hamachi",
        "vethernet",
        "virtualbox",
        "vmware",
        "hyper-v",
        "docker",
        "wsl",
        "npcap",
        "loopback",
    ];
    let name = adapter.to_ascii_lowercase();
    let is_virtual = VIRTUAL.iter().any(|k| name.contains(k));
    let o = ip.octets();
    let range = if o[0] == 192 && o[1] == 168 {
        0
    } else if o[0] == 172 && (16..=31).contains(&o[1]) {
        1
    } else if o[0] == 10 {
        2
    } else {
        3
    };
    if is_virtual {
        VIRTUAL_RANK + range
    } else {
        range
    }
}

#[cfg(test)]
mod discovery_tests {
    use super::*;

    #[test]
    fn an_unlisted_table_keeps_its_host_name_but_not_its_campaign() {
        let advert = Advert {
            campaign: "Vault".to_owned(),
            instance: instance_label("Vault", "a1b2c3"),
            system: Some("5e".to_owned()),
            ips: vec![Ipv4Addr::new(192, 168, 1, 20)],
            listed_ips: listed_ips(&[Ipv4Addr::new(192, 168, 1, 20)]),
            port: 47530,
            origin: None,
        };
        let listed = advert.service_info(Audience::Everyone).unwrap();
        assert!(listed.get_fullname().ends_with(SERVICE_TYPE));
        assert_eq!(listed.get_property_val_str("campaign"), Some("Vault"));
        assert_eq!(listed.get_property_val_str(IPS_KEY), Some("192.168.1.20"));
        assert!(announced_by(listed.get_fullname(), "a1b2c3"));
        assert!(!announced_by(listed.get_fullname(), "b2c3"));
        assert!(listed.get_property(SCREENS_KEY).is_none());
        let unlisted = advert.service_info(Audience::Nobody).unwrap();
        assert!(unlisted.get_fullname().ends_with(HOST_ONLY_TYPE));
        assert_eq!(unlisted.get_hostname(), format!("{HOST_NAME}."));
        assert!(unlisted.get_property_val_str("campaign").is_none());
        assert!(!unlisted.get_fullname().contains("Vault"));
        // While a screen connects, both are up. Taking the second one down
        // must not take the host name with it.
        let screens = advert.service_info(Audience::Screens).unwrap();
        assert!(screens.get_fullname().ends_with(SERVICE_TYPE));
        assert_eq!(screens.get_property_val_str("campaign"), Some("Vault"));
        assert_eq!(screens.get_property_val_str(IPS_KEY), Some("192.168.1.20"));
        assert!(screens.get_property(SCREENS_KEY).is_some());
        assert!(announced_by(screens.get_fullname(), "a1b2c3"));
        assert_ne!(screens.get_fullname(), listed.get_fullname());
        assert_ne!(screens.get_hostname(), unlisted.get_hostname());
    }

    /// Uses the real network, so it is run by hand.
    #[test]
    #[ignore = "announces a table on this network"]
    fn a_screen_finds_an_unlisted_table_only_while_it_connects() {
        let browser = Browser::start().unwrap();
        let find = |shown: bool| {
            let start = std::time::Instant::now();
            while start.elapsed() < std::time::Duration::from_secs(10) {
                let found = browser.tables().into_iter().find(FoundTable::is_ours);
                if found.is_some() == shown {
                    println!("shown {shown} after {:?}", start.elapsed());
                    return found;
                }
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            panic!("still not shown {shown}");
        };
        let found = lan_ipv4_addresses().unwrap();
        let ips: Vec<_> = found.iter().map(|a| a.ip).collect();
        let mut table = register("Probe", None, &ips, 47999, None, false).unwrap();
        std::thread::sleep(std::time::Duration::from_secs(2));
        assert!(!browser.tables().iter().any(FoundTable::is_ours));
        for _ in 0..2 {
            table.show_to_screens(true).unwrap();
            let found = find(true).unwrap();
            assert!(found.screens_only);
            assert_eq!(found.name, "Probe");
            assert_eq!(found.endpoints[0].port(), 47999);
            table.show_to_screens(false).unwrap();
            find(false);
        }
        // Listed for everyone while a screen connects: one row, not two.
        table.show_to_screens(true).unwrap();
        find(true);
        table.set_listed(true).unwrap();
        std::thread::sleep(std::time::Duration::from_secs(3));
        let ours: Vec<_> = browser.tables();
        let ours: Vec<_> = ours.iter().filter(|t| t.is_ours()).collect();
        assert_eq!(ours.len(), 1);
        assert!(!ours[0].screens_only);
    }

    #[test]
    fn an_advert_that_moves_keeps_its_name_and_port() {
        let home = Ipv4Addr::new(192, 168, 1, 20);
        let hotspot = Ipv4Addr::new(172, 20, 10, 2);
        let mut advert = Advert {
            campaign: "Vault".to_owned(),
            instance: instance_label("Vault", "a1b2c3"),
            system: None,
            ips: Vec::new(),
            listed_ips: None,
            port: 47530,
            origin: None,
        };
        for audience in [Audience::Everyone, Audience::Screens, Audience::Nobody] {
            advert.set_ips(&[home]);
            let before = advert.service_info(audience).unwrap();
            advert.set_ips(&[hotspot]);
            let after = advert.service_info(audience).unwrap();
            assert_eq!(after.get_fullname(), before.get_fullname());
            assert_eq!(after.get_port(), before.get_port());
            assert!(after.get_addresses_v4().into_iter().eq([&hotspot]));
            let ips = after.get_property_val_str(IPS_KEY);
            let named = audience != Audience::Nobody;
            assert_eq!(ips, named.then_some("172.20.10.2"));
        }
    }

    #[test]
    fn tables_with_one_campaign_name_get_their_own_lower_case_labels() {
        assert_eq!(instance_label("The Vault", "a1"), "the vault a1");
        assert_eq!(instance_label("The Vault", "b2"), "the vault b2");
        assert_eq!(instance_label(" St. Ives ", "c3"), "st ives c3");
        assert_eq!(instance_label("...", "d4"), "campaign forge d4");
        let long = instance_label(&"\u{e9}".repeat(40), "e5f6a7");
        assert!(long.len() <= 63, "{} bytes", long.len());
        assert!(long.ends_with(" e5f6a7"));
        assert!(format!("tv {long}").len() <= 63);
        assert_eq!(HOST_TAG.len(), 6);
    }

    #[test]
    fn a_host_lists_its_lan_addresses_best_first_within_one_txt_entry() {
        let ip = |s: &str| s.parse::<Ipv4Addr>().unwrap();
        assert_eq!(
            listed_ips(&[ip("192.168.1.20"), ip("8.8.8.8"), ip("172.24.16.1")]).as_deref(),
            Some("192.168.1.20,172.24.16.1")
        );
        assert_eq!(listed_ips(&[ip("8.8.8.8")]), None);
        assert_eq!(listed_ips(&[]), None);
        let many: Vec<Ipv4Addr> = (0..40).map(|i| Ipv4Addr::new(192, 168, i, 200)).collect();
        let value = listed_ips(&many).unwrap();
        assert!(IPS_KEY.len() + 1 + value.len() <= TXT_MAX);
        assert!(value.starts_with("192.168.0.200,192.168.1.200,"));
        assert!(!value.ends_with(','));
    }

    #[test]
    fn a_host_never_offers_the_address_of_an_adapter_that_is_down() {
        let ip = |s: &str| s.parse::<Ipv4Addr>().unwrap();
        let at = |s: &str, is_virtual| LanAddress {
            ip: ip(s),
            is_virtual,
        };
        // A disconnected Wi-Fi card keeps a lease that sorts before the
        // wired address players can actually reach.
        assert_eq!(
            usable_addresses([
                ("WiFi", ip("192.168.0.132"), false),
                ("Ethernet 2", ip("192.168.0.147"), true),
                ("Tailscale", ip("100.120.185.45"), true),
                ("Loopback", ip("127.0.0.1"), true),
            ]),
            [at("192.168.0.147", false), at("100.120.185.45", true)]
        );
        // Off the network altogether, the old lease is not an address.
        assert!(
            usable_addresses([
                ("WiFi", ip("192.168.0.132"), false),
                ("Ethernet 2", ip("169.254.10.9"), true),
                ("Loopback", ip("127.0.0.1"), true),
            ])
            .is_empty()
        );
        // With nothing at all reporting up, guessing beats offering nothing.
        assert_eq!(
            usable_addresses([("WiFi", ip("192.168.0.132"), false)]),
            [at("192.168.0.132", false)]
        );
    }

    #[test]
    fn a_found_table_is_dialled_at_the_addresses_it_lists_for_itself() {
        let ip = |s: &str| s.parse::<Ipv4Addr>().unwrap();
        let at = |s: &str| s.parse::<std::net::SocketAddr>().unwrap();
        // Resolved here: its own on-subnet address goes first, the rest
        // keep the table's order.
        assert_eq!(
            endpoints_of(
                Some("192.168.56.1,192.168.1.30,10.0.0.9"),
                [ip("192.168.1.30")],
                80
            ),
            [
                at("192.168.1.30:80"),
                at("192.168.56.1:80"),
                at("10.0.0.9:80")
            ]
        );
        // Its host name resolved to another GM's machine: the table's own
        // address on that subnet first, LAN addresses only.
        assert_eq!(
            endpoints_of(
                Some("192.168.56.1,10.0.0.9,192.168.1.30, 8.8.8.8,junk"),
                [ip("192.168.1.20")],
                80
            ),
            [
                at("192.168.1.30:80"),
                at("192.168.56.1:80"),
                at("10.0.0.9:80")
            ]
        );
        // Older tables list none: the resolved addresses, LAN only, sorted.
        assert_eq!(
            endpoints_of(
                None,
                [ip("192.168.1.21"), ip("10.0.0.3"), ip("8.8.4.4")],
                80
            ),
            [at("10.0.0.3:80"), at("192.168.1.21:80")]
        );
        // A list with nothing usable falls back too.
        assert_eq!(
            endpoints_of(Some("8.8.8.8"), [ip("10.0.0.2")], 80),
            [at("10.0.0.2:80")]
        );
    }

    #[test]
    fn secure_discovery_preserves_tls_and_service_port() {
        let endpoints = ["192.168.2.5:443".parse().unwrap()];
        assert_eq!(
            discovered_addresses(Some(" https://gm.lan/ "), &endpoints),
            ["https://gm.lan"]
        );
        for invalid in [
            "broken",
            "http://gm.lan",
            "https://gm.lan:444",
            "https://8.8.8.8",
        ] {
            assert_eq!(
                discovered_addresses(Some(invalid), &endpoints),
                ["https://192.168.2.5:443"]
            );
        }
        assert!(discovered_addresses(Some("https://gm.lan"), &[]).is_empty());
    }
}
