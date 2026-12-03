//! Finding tables on the local network with mDNS / DNS-SD, the same
//! mechanism printers and AirPlay use. A hosting GM registers
//! `_campaignforge._tcp.local.`; a player browses for it. Networks with
//! client isolation (guest and corporate Wi-Fi) block this, which is why the
//! join screen also takes a typed address.

use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr};
use std::sync::{Arc, Mutex};

use mdns_sd::{ServiceDaemon, ServiceEvent, ServiceInfo};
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
}

/// A service type nobody browses for, registered while the GM has the
/// table off the network's lists: the daemon answers [`HOST_NAME`] only for
/// the host of a registered service, and seated phones reach the table (and
/// keep their device key, which is per origin) by that name.
const HOST_ONLY_TYPE: &str = "_forgehost._tcp.local.";

/// What a table announces, kept so it can announce again.
struct Advert {
    campaign: String,
    system: Option<String>,
    ips: Vec<Ipv4Addr>,
    port: u16,
    origin: Option<String>,
}

impl Advert {
    /// The table's own service when `listed`, else the bare host name.
    fn service_info(&self, listed: bool) -> Result<ServiceInfo, String> {
        let host = format!("{HOST_NAME}.");
        let addrs: Vec<IpAddr> = self.ips.iter().copied().map(IpAddr::V4).collect();
        let info = if listed {
            let instance = self
                .campaign
                .chars()
                .map(|c| if c == '.' { ' ' } else { c })
                .collect::<String>();
            let instance = instance.trim();
            let instance = if instance.is_empty() {
                "Campaign Forge"
            } else {
                instance
            };
            let mut props: Vec<(&str, String)> = vec![("campaign", self.campaign.clone())];
            if let Some(origin) = &self.origin {
                props.push(("https", origin.clone()));
            }
            if let Some(system) = &self.system {
                props.push(("system", system.clone()));
            }
            ServiceInfo::new(
                SERVICE_TYPE,
                instance,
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

/// A hosted table's registration. Unregisters on drop.
pub struct Registration {
    daemon: ServiceDaemon,
    advert: Advert,
    listed: bool,
    /// The full name registered now: the table's, or the bare host's.
    fullname: String,
}

impl Registration {
    /// Lists the table on the network, or takes it off the lists while
    /// keeping [`HOST_NAME`] answering. The new service is registered, the
    /// old withdrawn, then the new announced once more: withdrawing a
    /// service sends a goodbye for its host's address too, and the second
    /// announcement puts `forge.local` straight back in everyone's cache.
    pub fn set_listed(&mut self, listed: bool) -> Result<(), String> {
        if listed == self.listed {
            return Ok(());
        }
        let register = |info| {
            self.daemon
                .register(info)
                .map_err(|e| format!("mDNS registration failed: {e}"))
        };
        let info = self.advert.service_info(listed)?;
        let fullname = info.get_fullname().to_owned();
        register(info)?;
        let _ = self.daemon.unregister(&self.fullname);
        register(self.advert.service_info(listed)?)?;
        self.fullname = fullname;
        self.listed = listed;
        Ok(())
    }
}

impl Drop for Registration {
    fn drop(&mut self) {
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
    let daemon = ServiceDaemon::new().map_err(|e| format!("mDNS unavailable: {e}"))?;
    let advert = Advert {
        campaign: campaign.to_owned(),
        system: system.map(str::to_owned),
        ips: ips.to_vec(),
        port,
        origin: origin.map(str::to_owned),
    };
    let info = advert.service_info(listed)?;
    let fullname = info.get_fullname().to_owned();
    daemon
        .register(info)
        .map_err(|e| format!("mDNS registration failed: {e}"))?;
    Ok(Registration {
        daemon,
        advert,
        listed,
        fullname,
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
                        let port = info.get_port();
                        let mut endpoints: Vec<_> = info
                            .get_addresses_v4()
                            .into_iter()
                            .filter(|ip| ip.is_private() || ip.is_link_local())
                            .map(|ip| std::net::SocketAddr::from((ip, port)))
                            .collect();
                        endpoints.sort();
                        let addresses =
                            discovered_addresses(info.get_property_val_str("https"), &endpoints);
                        let fullname = info.get_fullname().to_owned();
                        let name = info
                            .get_property_val_str("campaign")
                            .map(str::to_owned)
                            .unwrap_or_else(|| instance_of(&fullname));
                        let system = info.get_property_val_str("system").map(str::to_owned);
                        if let Ok(mut map) = sink.lock() {
                            map.insert(
                                fullname.clone(),
                                FoundTable {
                                    id: fullname,
                                    name,
                                    system,
                                    addresses,
                                    endpoints,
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

fn instance_of(fullname: &str) -> String {
    fullname
        .strip_suffix(SERVICE_TYPE)
        .map(|s| s.trim_end_matches('.'))
        .unwrap_or(fullname)
        .to_owned()
}

/// A DNS-safe label for this machine.
/// This machine's LAN IPv4 addresses, most useful first: home-network
/// ranges on physical adapters before VPN tunnels and virtual switches, so
/// the address players are told (and the QR code) points at the Wi-Fi
/// rather than at a VPN.
pub fn lan_ipv4_addresses() -> Vec<Ipv4Addr> {
    let mut found: Vec<(u8, Ipv4Addr)> = local_ip_address::list_afinet_netifas()
        .map(|ifs| {
            ifs.into_iter()
                .filter_map(|(name, ip)| match ip {
                    IpAddr::V4(v4) if !v4.is_loopback() && !v4.is_link_local() => {
                        Some((address_rank(&name, v4), v4))
                    }
                    _ => None,
                })
                .collect()
        })
        .unwrap_or_default();
    found.sort();
    let mut out: Vec<Ipv4Addr> = Vec::new();
    for (_, ip) in found {
        if !out.contains(&ip) {
            out.push(ip);
        }
    }
    out
}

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
    if is_virtual { 10 + range } else { range }
}

#[cfg(test)]
mod discovery_tests {
    use super::*;

    #[test]
    fn an_unlisted_table_keeps_its_host_name_but_not_its_campaign() {
        let advert = Advert {
            campaign: "Vault".to_owned(),
            system: Some("5e".to_owned()),
            ips: vec![Ipv4Addr::new(192, 168, 1, 20)],
            port: 47530,
            origin: None,
        };
        let listed = advert.service_info(true).unwrap();
        assert!(listed.get_fullname().ends_with(SERVICE_TYPE));
        assert_eq!(listed.get_property_val_str("campaign"), Some("Vault"));
        let unlisted = advert.service_info(false).unwrap();
        assert!(unlisted.get_fullname().ends_with(HOST_ONLY_TYPE));
        assert_eq!(unlisted.get_hostname(), format!("{HOST_NAME}."));
        assert!(unlisted.get_property_val_str("campaign").is_none());
        assert!(!unlisted.get_fullname().contains("Vault"));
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
