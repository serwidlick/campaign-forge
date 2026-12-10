//! Watches the open campaign's folder for edits made outside this window.
//!
//! A campaign folder can live inside OneDrive, Google Drive, Dropbox or
//! iCloud, whose sync clients rewrite files when another device changes
//! them. The user may also edit the Markdown in any other program. The
//! watcher hands each batch of changed paths to
//! [`AppState::apply_disk_changes`], which skips the app's own writes, and
//! emits [`FILES_CHANGED_EVENT`] so the window can reload what it shows.
//!
//! The OS's native change notifications (`ReadDirectoryChangesW`, FSEvents,
//! inotify) only report edits made through the same kernel. A folder on a
//! network share or a removable drive is written to by other machines, so
//! for those the watcher polls the tree instead: slower to notice, but it
//! sees everything. Polling is also the fallback when the native watcher
//! refuses to start.

use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;

use notify_debouncer_mini::notify::{
    self, PollWatcher, RecommendedWatcher, RecursiveMode, Watcher,
};
use notify_debouncer_mini::{
    Config, DebounceEventHandler, DebounceEventResult, Debouncer, new_debouncer_opt,
};
use tauri::{AppHandle, Emitter, Manager};

use crate::storage::AppState;

/// Payload: [`crate::storage::DiskChanges`].
pub const FILES_CHANGED_EVENT: &str = "campaign-files-changed";

/// Sync clients often write a file in several steps; wait for them to settle.
const DEBOUNCE: Duration = Duration::from_millis(400);

/// How often the polling watcher scans the tree. Each scan stats every file
/// in the campaign, which over a network share is a round trip per file, so
/// this stays in whole seconds.
const POLL_INTERVAL: Duration = Duration::from_secs(3);

/// Either backend, so one slot can hold whichever was chosen for the folder.
/// The debouncer is kept only so that dropping it stops the watch.
#[allow(dead_code)]
enum Backend {
    Native(Debouncer<RecommendedWatcher>),
    Polling(Debouncer<PollWatcher>),
}

/// The watcher for the open campaign. Replacing it stops the old one.
#[derive(Default)]
pub struct FolderWatch(Mutex<Option<Backend>>);

impl FolderWatch {
    /// Starts watching `root`, replacing any earlier watcher. A failure is
    /// logged and otherwise ignored: the app still works without live reload.
    pub fn start(&self, app: &AppHandle, root: &Path) {
        let handle = app.clone();
        let on_change = move |result: DebounceEventResult| {
            let events = match result {
                Ok(events) => events,
                Err(err) => {
                    eprintln!("folder watcher: {err}");
                    return;
                }
            };
            let paths: Vec<_> = events.into_iter().map(|e| e.path).collect();
            let state = handle.state::<AppState>();
            match state.apply_disk_changes(&paths) {
                Ok(changes) if !changes.is_empty() => {
                    let _ = handle.emit(FILES_CHANGED_EVENT, changes);
                }
                Ok(_) => {}
                Err(err) => eprintln!("folder watcher: {err}"),
            }
        };

        let backend = if is_remote_or_removable(root) {
            eprintln!(
                "folder watcher: {} is on a network or removable volume, polling",
                root.display()
            );
            start_polling(root, on_change)
        } else {
            match start_backend::<RecommendedWatcher, _>(root, Config::default(), on_change.clone())
            {
                Ok(d) => Ok(Backend::Native(d)),
                Err(err) => {
                    eprintln!("folder watcher: native watcher failed ({err}), polling instead");
                    start_polling(root, on_change)
                }
            }
        };

        match backend {
            Ok(backend) => {
                if let Ok(mut slot) = self.0.lock() {
                    *slot = Some(backend);
                }
            }
            Err(err) => eprintln!("folder watcher: could not watch {}: {err}", root.display()),
        }
    }
}

fn start_polling<F: DebounceEventHandler>(
    root: &Path,
    on_change: F,
) -> Result<Backend, notify::Error> {
    let config = Config::default()
        .with_notify_config(notify::Config::default().with_poll_interval(POLL_INTERVAL));
    start_backend::<PollWatcher, _>(root, config, on_change).map(Backend::Polling)
}

fn start_backend<T: Watcher, F: DebounceEventHandler>(
    root: &Path,
    config: Config,
    on_change: F,
) -> Result<Debouncer<T>, notify::Error> {
    let mut debouncer = new_debouncer_opt::<F, T>(config.with_timeout(DEBOUNCE), on_change)?;
    debouncer.watcher().watch(root, RecursiveMode::Recursive)?;
    Ok(debouncer)
}

/// Whether `path` lives on a volume whose files other machines may write to
/// behind this kernel's back: a network share or a removable drive. Local
/// fixed disks (and anything the OS cannot classify) answer `false`, so the
/// cheaper native watcher stays the default.
fn is_remote_or_removable(path: &Path) -> bool {
    platform::is_remote_or_removable(path)
}

#[cfg(windows)]
mod platform {
    use std::os::windows::ffi::OsStrExt;
    use std::path::{Component, Path, Prefix};

    use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;

    const DRIVE_REMOVABLE: u32 = 2;
    const DRIVE_REMOTE: u32 = 4;

    pub fn is_remote_or_removable(path: &Path) -> bool {
        let Some(Component::Prefix(prefix)) = path.components().next() else {
            return false;
        };
        let root = match prefix.kind() {
            Prefix::UNC(..) | Prefix::VerbatimUNC(..) => return true,
            Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) => format!("{}:\\", letter as char),
            Prefix::Verbatim(_) | Prefix::DeviceNS(_) => return false,
        };
        let wide: Vec<u16> = std::ffi::OsStr::new(&root)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        // SAFETY: `wide` is a NUL-terminated UTF-16 string that outlives the call.
        let kind = unsafe { GetDriveTypeW(wide.as_ptr()) };
        matches!(kind, DRIVE_REMOVABLE | DRIVE_REMOTE)
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use std::ffi::CStr;
    use std::path::Path;

    /// `f_fstypename` values of the network filesystems macOS mounts.
    const NETWORK_FS: &[&str] = &["smbfs", "afpfs", "nfs", "webdav", "cifs", "ftp"];

    pub fn is_remote_or_removable(path: &Path) -> bool {
        // Everything that is not the boot volume, network or removable, is
        // mounted here. External SSDs land here too and poll for nothing,
        // which costs little compared with missing edits on a share.
        if path.starts_with("/Volumes") {
            return true;
        }
        fs_type_name(path)
            .map(|name| NETWORK_FS.contains(&name.as_str()))
            .unwrap_or(false)
    }

    fn fs_type_name(path: &Path) -> Option<String> {
        use std::os::unix::ffi::OsStrExt;
        let c_path = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
        let mut buf: libc::statfs = unsafe { std::mem::zeroed() };
        // SAFETY: `c_path` is NUL-terminated and `buf` is a valid out-pointer.
        if unsafe { libc::statfs(c_path.as_ptr(), &mut buf) } != 0 {
            return None;
        }
        // SAFETY: statfs NUL-terminates `f_fstypename` within its 16 bytes.
        let name = unsafe { CStr::from_ptr(buf.f_fstypename.as_ptr()) };
        Some(name.to_string_lossy().into_owned())
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use std::path::Path;

    /// `f_type` magic numbers of network filesystems, from `statfs(2)`.
    /// FUSE covers sshfs and the GNOME/KDE mounts of SMB and WebDAV shares.
    const NETWORK_FS: &[u32] = &[
        0x6969,      // NFS
        0xFF53_4D42, // CIFS
        0xFE53_4D42, // SMB2
        0x517B,      // SMB
        0x6573_5546, // FUSE
        0x564C,      // NCP
        0x7375_7245, // Coda
        0x5346_414F, // AFS
        0x00C3_6400, // Ceph
        0x0102_1997, // 9P
    ];

    pub fn is_remote_or_removable(path: &Path) -> bool {
        // udisks mounts removable media under these roots.
        if ["/media", "/run/media", "/mnt"]
            .iter()
            .any(|root| path.starts_with(root))
        {
            return true;
        }
        fs_type(path)
            .map(|magic| NETWORK_FS.contains(&magic))
            .unwrap_or(false)
    }

    fn fs_type(path: &Path) -> Option<u32> {
        use std::os::unix::ffi::OsStrExt;
        let c_path = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
        let mut buf: libc::statfs = unsafe { std::mem::zeroed() };
        // SAFETY: `c_path` is NUL-terminated and `buf` is a valid out-pointer.
        if unsafe { libc::statfs(c_path.as_ptr(), &mut buf) } != 0 {
            return None;
        }
        Some(buf.f_type as u32)
    }
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
mod platform {
    use std::path::Path;

    pub fn is_remote_or_removable(_path: &Path) -> bool {
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_temp_folder_on_the_local_disk_is_not_remote() {
        let dir = std::env::temp_dir();
        assert!(!is_remote_or_removable(&dir), "{}", dir.display());
    }

    #[cfg(windows)]
    #[test]
    fn unc_paths_are_remote() {
        assert!(is_remote_or_removable(Path::new(r"\\pc\Campaigns\Mine")));
        assert!(is_remote_or_removable(Path::new(
            r"\\?\UNC\pc\Campaigns\Mine"
        )));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn mounted_volumes_are_remote() {
        assert!(is_remote_or_removable(Path::new("/Volumes/Campaigns/Mine")));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn media_mounts_are_remote() {
        assert!(is_remote_or_removable(Path::new("/media/me/USB/Mine")));
        assert!(is_remote_or_removable(Path::new("/run/media/me/USB/Mine")));
    }
}
