//! Keeps this computer from going to sleep on its own while it hosts a table.
//!
//! [`KeepAwake`] holds one request to the operating system and gives it back
//! when dropped, so whatever owns it (the hosted table) needs no clean-up of
//! its own. The request only covers the idle timer: the display may still
//! turn off, and closing the lid or choosing Sleep still puts the computer
//! to sleep.

use serde::Serialize;

/// Shown by the system's own tools (`powercfg /requests`,
/// `pmset -g assertions`, `systemd-inhibit --list`).
#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
const REASON: &str = "Hosting a Campaign Forge table";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum AwakeState {
    On,
    /// The user switched it off.
    Off,
    /// Asked for, but the system refused or has no way to ask.
    Unavailable,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AwakeStatus {
    pub state: AwakeState,
    /// Many laptops stop honouring the request on battery. `false` when the
    /// system does not say.
    pub on_battery: bool,
}

/// The request, held until this is dropped.
pub struct KeepAwake {
    state: AwakeState,
    _request: Option<Box<dyn Send>>,
}

impl KeepAwake {
    /// Asks the system to stay awake, or with `on` false holds nothing. A
    /// refusal is logged and reported by [`Self::status`], never an error:
    /// the table runs either way. May wait for a system service.
    pub fn new(on: bool) -> Self {
        Self::ask(on, platform::request)
    }

    fn ask<R: Send + 'static>(on: bool, request: impl FnOnce() -> Result<R, String>) -> Self {
        let (state, request) = match on.then(request) {
            None => (AwakeState::Off, None),
            Some(Ok(held)) => (AwakeState::On, Some(Box::new(held) as Box<dyn Send>)),
            Some(Err(err)) => {
                eprintln!("keep awake: {err}");
                (AwakeState::Unavailable, None)
            }
        };
        Self {
            state,
            _request: request,
        }
    }

    /// For when asking itself went wrong.
    pub fn unavailable() -> Self {
        Self {
            state: AwakeState::Unavailable,
            _request: None,
        }
    }

    pub fn status(&self) -> AwakeStatus {
        AwakeStatus {
            state: self.state,
            on_battery: platform::on_battery(),
        }
    }
}

#[cfg(windows)]
mod platform {
    use std::ffi::c_void;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::sync::{Mutex, MutexGuard, PoisonError};

    use windows_sys::Win32::Foundation::{ERROR_SUCCESS, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Power::{
        DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS, GetSystemPowerStatus, HPOWERNOTIFY,
        POWERBROADCAST_SETTING, PowerClearRequest, PowerCreateRequest, PowerRequestSystemRequired,
        PowerSetRequest, PowerSettingRegisterNotification, PowerSettingUnregisterNotification,
        SYSTEM_POWER_STATUS,
    };
    use windows_sys::Win32::System::SystemServices::GUID_SESSION_DISPLAY_STATUS;
    use windows_sys::Win32::System::Threading::{
        POWER_REQUEST_CONTEXT_SIMPLE_STRING, REASON_CONTEXT, REASON_CONTEXT_0,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::DEVICE_NOTIFY_CALLBACK;

    /// `POWER_REQUEST_CONTEXT_VERSION`, in a feature not worth enabling for it.
    const CONTEXT_VERSION: u32 = 0;
    const AC_OFFLINE: u8 = 0;
    const DISPLAY_ON: u8 = 1;

    /// What Windows holds for us now. Empty once hosting ends.
    type Slot = Mutex<Option<Held>>;

    /// Windows drops a request when the user puts the computer to sleep, and
    /// on battery some minutes after its own timeout, without telling anyone.
    /// So it is made again whenever the display comes back on: somebody is
    /// there. Not on every wake-up, or a laptop that wakes by itself in a bag
    /// would stay awake.
    pub struct Request {
        slot: &'static Slot,
        display: Option<HPOWERNOTIFY>,
    }

    pub fn request() -> Result<Request, String> {
        // Leaked, a few bytes for each time hosting starts: Windows does not
        // say whether a last notification can still arrive after we stop
        // listening. One that does finds the slot empty.
        let slot: &'static Slot = Box::leak(Box::new(Mutex::new(Some(ask()?))));
        Ok(Request {
            slot,
            display: follow_display(slot),
        })
    }

    impl Drop for Request {
        fn drop(&mut self) {
            if let Some(display) = self.display {
                // SAFETY: registered in `follow_display` and ended once.
                unsafe { PowerSettingUnregisterNotification(display) };
            }
            lock(self.slot).take();
        }
    }

    fn lock(slot: &Slot) -> MutexGuard<'_, Option<Held>> {
        slot.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn follow_display(slot: &'static Slot) -> Option<HPOWERNOTIFY> {
        let recipient = DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS {
            Callback: Some(display_changed),
            Context: std::ptr::from_ref(slot).cast_mut().cast(),
        };
        let mut handle = std::ptr::null_mut();
        // SAFETY: `recipient` and `handle` are valid for the call, and the
        // callback's context lives for ever.
        let error = unsafe {
            PowerSettingRegisterNotification(
                &GUID_SESSION_DISPLAY_STATUS,
                DEVICE_NOTIFY_CALLBACK,
                std::ptr::from_ref(&recipient).cast_mut().cast(),
                &mut handle,
            )
        };
        if error == ERROR_SUCCESS {
            Some(handle as HPOWERNOTIFY)
        } else {
            eprintln!("keep awake: cannot follow the display: error {error}");
            None
        }
    }

    unsafe extern "system" fn display_changed(
        slot: *const c_void,
        _kind: u32,
        setting: *const c_void,
    ) -> u32 {
        // SAFETY: the context given above, and the setting it was asked for,
        // which Windows keeps valid during the call.
        let (slot, setting) = unsafe {
            (
                &*slot.cast::<Slot>(),
                &*setting.cast::<POWERBROADCAST_SETTING>(),
            )
        };
        if setting.Data[0] == DISPLAY_ON {
            renew(slot);
        }
        ERROR_SUCCESS
    }

    /// A new request in place of the old one, which may be gone by now.
    fn renew(slot: &Slot) {
        let mut held = lock(slot);
        if held.is_none() {
            return;
        }
        match ask() {
            Ok(new) => *held = Some(new),
            Err(err) => eprintln!("keep awake: {err}"),
        }
    }

    /// Belongs to the handle, not to the thread that made it.
    struct Held(OwnedHandle);

    fn ask() -> Result<Held, String> {
        let mut reason: Vec<u16> = super::REASON.encode_utf16().chain([0]).collect();
        let context = REASON_CONTEXT {
            Version: CONTEXT_VERSION,
            Flags: POWER_REQUEST_CONTEXT_SIMPLE_STRING,
            Reason: REASON_CONTEXT_0 {
                SimpleReasonString: reason.as_mut_ptr(),
            },
        };
        // SAFETY: `context` and the NUL-terminated string it points to outlive
        // the call, which copies them.
        let handle = unsafe { PowerCreateRequest(&context) };
        if handle.is_null() || handle == INVALID_HANDLE_VALUE {
            return Err(std::io::Error::last_os_error().to_string());
        }
        // SAFETY: a fresh, valid handle that nothing else owns.
        let handle = unsafe { OwnedHandle::from_raw_handle(handle) };
        // SAFETY: `handle` is an open power request.
        if unsafe { PowerSetRequest(handle.as_raw_handle(), PowerRequestSystemRequired) } == 0 {
            return Err(std::io::Error::last_os_error().to_string());
        }
        Ok(Held(handle))
    }

    impl Drop for Held {
        fn drop(&mut self) {
            // SAFETY: the handle is open until the field drops after this.
            unsafe { PowerClearRequest(self.0.as_raw_handle(), PowerRequestSystemRequired) };
        }
    }

    pub fn on_battery() -> bool {
        let mut status = SYSTEM_POWER_STATUS::default();
        // SAFETY: `status` is a valid out-pointer.
        let known = unsafe { GetSystemPowerStatus(&mut status) } != 0;
        known && status.ACLineStatus == AC_OFFLINE
    }

    #[test]
    fn asks_again_when_the_display_comes_on_until_dropped() {
        // Without the real display, which may change during the test.
        let request = Request {
            slot: Box::leak(Box::new(Mutex::new(Some(ask().unwrap())))),
            display: None,
        };
        let slot = request.slot;
        let held = || lock(slot).as_ref().map(|h| h.0.as_raw_handle() as usize);
        let display = |state: u8| {
            let setting = POWERBROADCAST_SETTING {
                PowerSetting: GUID_SESSION_DISPLAY_STATUS,
                DataLength: 4,
                Data: [state],
            };
            // SAFETY: what Windows would pass.
            unsafe {
                display_changed(
                    std::ptr::from_ref(slot).cast(),
                    0,
                    std::ptr::from_ref(&setting).cast(),
                )
            };
        };
        let first = held();
        assert!(first.is_some());
        display(0);
        assert_eq!(held(), first, "nobody is there");
        display(DISPLAY_ON);
        let second = held();
        assert!(second.is_some() && second != first);
        drop(request);
        display(DISPLAY_ON);
        assert_eq!(held(), None, "a late call does not bring it back");
    }

    #[test]
    fn follows_the_real_display() {
        let request = request().unwrap();
        assert!(request.display.is_some());
        assert!(lock(request.slot).is_some());
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use core_foundation::base::{CFRelease, CFTypeRef, TCFType};
    use core_foundation::string::{CFString, CFStringRef};

    // Stable, documented IOKit calls. Too few to be worth a binding crate.
    #[link(name = "IOKit", kind = "framework")]
    unsafe extern "C" {
        fn IOPMAssertionCreateWithName(
            kind: CFStringRef,
            level: u32,
            name: CFStringRef,
            id: *mut u32,
        ) -> i32;
        fn IOPMAssertionRelease(id: u32) -> i32;
        fn IOPSCopyPowerSourcesInfo() -> CFTypeRef;
        fn IOPSGetProvidingPowerSourceType(snapshot: CFTypeRef) -> CFStringRef;
    }

    const LEVEL_ON: u32 = 255;

    pub struct Request(u32);

    pub fn request() -> Result<Request, String> {
        // The computer stays awake; its display may turn off.
        let kind = CFString::from_static_string("PreventUserIdleSystemSleep");
        let name = CFString::from_static_string(super::REASON);
        let mut id = 0;
        // SAFETY: both strings outlive the call and `id` is a valid out-pointer.
        let result = unsafe {
            IOPMAssertionCreateWithName(
                kind.as_concrete_TypeRef(),
                LEVEL_ON,
                name.as_concrete_TypeRef(),
                &mut id,
            )
        };
        if result == 0 {
            Ok(Request(id))
        } else {
            Err(format!("IOKit error {result:#010x}"))
        }
    }

    impl Drop for Request {
        fn drop(&mut self) {
            // SAFETY: the assertion was created above and is released once.
            unsafe { IOPMAssertionRelease(self.0) };
        }
    }

    pub fn on_battery() -> bool {
        // SAFETY: the snapshot is ours to release. The type string is borrowed
        // from it, so it is read before that.
        unsafe {
            let snapshot = IOPSCopyPowerSourcesInfo();
            if snapshot.is_null() {
                return false;
            }
            let source = IOPSGetProvidingPowerSourceType(snapshot);
            let battery =
                !source.is_null() && CFString::wrap_under_get_rule(source) == "Battery Power";
            CFRelease(snapshot);
            battery
        }
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use std::path::Path;

    use zbus::blocking::Connection;
    use zbus::zvariant::OwnedFd;

    /// "Inhibit suspending the session", in the GNOME session manager's flags.
    const GNOME_SUSPEND: u32 = 4;

    /// Either ends when dropped.
    #[allow(dead_code)]
    pub enum Request {
        /// The session manager forgets its inhibitors when the connection
        /// that asked for them closes.
        Session(Connection),
        Logind(OwnedFd),
    }

    /// GNOME and the desktops built on it decide about idle sleep from their
    /// session manager alone and suspend past a logind lock of the same user,
    /// so ask there first. Everywhere else logind holds the lock.
    pub fn request() -> Result<Request, String> {
        if let Ok(session) = gnome_session() {
            return Ok(Request::Session(session));
        }
        logind().map(Request::Logind).map_err(|e| e.to_string())
    }

    fn gnome_session() -> zbus::Result<Connection> {
        let bus = Connection::session()?;
        bus.call_method(
            Some("org.gnome.SessionManager"),
            "/org/gnome/SessionManager",
            Some("org.gnome.SessionManager"),
            "Inhibit",
            &("dev.campaignforge.app", 0u32, super::REASON, GNOME_SUSPEND),
        )?;
        Ok(bus)
    }

    /// Only "sleep": KDE takes an "idle" lock to mean the display stays on.
    fn logind() -> zbus::Result<OwnedFd> {
        let reply = Connection::system()?.call_method(
            Some("org.freedesktop.login1"),
            "/org/freedesktop/login1",
            Some("org.freedesktop.login1.Manager"),
            "Inhibit",
            &("sleep", "Campaign Forge", super::REASON, "block"),
        )?;
        reply.body().deserialize()
    }

    pub fn on_battery() -> bool {
        battery_in(Path::new("/sys/class/power_supply"))
    }

    /// A battery is draining and nothing plugged in is supplying power.
    /// Batteries of mice and headsets (scope `Device`) do not count.
    pub(super) fn battery_in(supplies: &Path) -> bool {
        let Ok(entries) = std::fs::read_dir(supplies) else {
            return false;
        };
        let mut draining = false;
        for supply in entries.flatten() {
            let read = |name: &str| {
                std::fs::read_to_string(supply.path().join(name))
                    .map(|s| s.trim().to_owned())
                    .unwrap_or_default()
            };
            if read("scope") == "Device" {
                continue;
            }
            if read("type") == "Battery" {
                draining |= read("status") == "Discharging";
            } else if read("online") == "1" {
                return false;
            }
        }
        draining
    }
}

/// Phones never host.
#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
mod platform {
    pub fn request() -> Result<(), String> {
        Err("not supported on this system".to_owned())
    }

    pub fn on_battery() -> bool {
        false
    }
}

/// A stand-in for the system that counts the requests it holds.
#[cfg(test)]
pub(crate) mod fake {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::KeepAwake;

    #[derive(Clone, Default)]
    pub struct System(Arc<AtomicUsize>);

    struct Held(System);

    impl Drop for Held {
        fn drop(&mut self) {
            self.0.0.fetch_sub(1, Ordering::SeqCst);
        }
    }

    impl System {
        pub fn held(&self) -> usize {
            self.0.load(Ordering::SeqCst)
        }

        pub fn keep_awake(&self, on: bool) -> KeepAwake {
            KeepAwake::ask(on, || {
                self.0.fetch_add(1, Ordering::SeqCst);
                Ok(Held(self.clone()))
            })
        }

        pub fn refuse(&self) -> KeepAwake {
            KeepAwake::ask(true, || Err::<(), _>("refused".to_owned()))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn holds_one_request_until_dropped_and_none_when_off() {
        let system = fake::System::default();
        let awake = system.keep_awake(true);
        assert_eq!(awake.status().state, AwakeState::On);
        assert_eq!(system.held(), 1);
        drop(awake);
        assert_eq!(system.held(), 0);

        let off = system.keep_awake(false);
        assert_eq!(off.status().state, AwakeState::Off);
        assert_eq!(system.held(), 0);
        assert_eq!(system.refuse().status().state, AwakeState::Unavailable);
    }

    #[cfg(windows)]
    #[test]
    fn windows_grants_the_request() {
        assert_eq!(KeepAwake::new(true).status().state, AwakeState::On);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_grants_the_request() {
        assert_eq!(KeepAwake::new(true).status().state, AwakeState::On);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_reads_the_computers_own_supplies() {
        let dir = tempfile::tempdir().unwrap();
        let supply = |name: &str, files: &[(&str, &str)]| {
            let path = dir.path().join(name);
            std::fs::create_dir_all(&path).unwrap();
            for (file, text) in files {
                std::fs::write(path.join(file), format!("{text}\n")).unwrap();
            }
        };
        let on_battery = || platform::battery_in(dir.path());
        assert!(!on_battery());
        let mouse = [
            ("type", "Battery"),
            ("scope", "Device"),
            ("status", "Discharging"),
        ];
        supply("mouse", &mouse);
        assert!(!on_battery());
        supply("BAT0", &[("type", "Battery"), ("status", "Discharging")]);
        supply("AC", &[("type", "Mains"), ("online", "0")]);
        assert!(on_battery());
        supply("AC", &[("online", "1")]);
        assert!(!on_battery());
    }
}
