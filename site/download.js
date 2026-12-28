// The download card on the landing page. Asks the GitHub API for the latest
// release, offers the installer that suits the visitor's system and lists
// the rest. Without script, or when GitHub cannot be reached, the card's
// links lead to the releases page instead.
(function () {
  var card = document.getElementById("download");
  if (!card) return;
  var REPO = card.getAttribute("data-repo");
  var releasesUrl = "https://github.com/" + REPO + "/releases";
  var primary = document.getElementById("primary");
  var primaryLabel = document.getElementById("primary-label");
  var meta = document.getElementById("meta");
  var platforms = document.getElementById("platforms");
  var list = document.getElementById("platform-list");
  var footerVersion = document.getElementById("footer-version");
  var siteName = footerVersion.getAttribute("data-name");

  var ICONS = {
    windows:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 5.5 11 4.4v7.1H3zm0 13 8 1.1v-7H3zM12 4.2 21 3v8.5h-9zm0 8.3h9V21l-9-1.2z"/></svg>',
    mac: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16.4 12.7c0-2.5 2-3.6 2.1-3.7-1.2-1.7-3-1.9-3.6-2-1.5-.2-3 .9-3.7.9-.8 0-2-.9-3.2-.9-1.7 0-3.2 1-4.1 2.5-1.8 3.1-.5 7.6 1.3 10.1.9 1.2 1.9 2.6 3.2 2.6 1.3-.1 1.8-.8 3.3-.8s2 .8 3.3.8c1.4 0 2.2-1.3 3.1-2.5 1-1.4 1.4-2.8 1.4-2.9-.1 0-2.7-1-3.1-4.1zM14 5.4c.7-.8 1.1-2 1-3.1-1 0-2.2.7-2.9 1.5-.6.7-1.2 1.9-1 3 1.1.1 2.2-.6 2.9-1.4z"/></svg>',
    android:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17.5 8.6 19 6a.4.4 0 0 0-.7-.4l-1.6 2.7A9.6 9.6 0 0 0 12 7.4a9.6 9.6 0 0 0-4.7.9L5.7 5.6a.4.4 0 0 0-.7.4l1.5 2.6A8 8 0 0 0 2.5 15h19a8 8 0 0 0-4-6.4zM8.2 12.7a.8.8 0 1 1 0-1.6.8.8 0 0 1 0 1.6zm7.6 0a.8.8 0 1 1 0-1.6.8.8 0 0 1 0 1.6z"/></svg>',
    linux:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2c-2.4 0-4 1.9-4 4.6 0 1.4.3 2.3-.3 3.4C6.6 12 4.8 14 4.8 16.5c0 .6.1 1.1.3 1.6-.7.3-1.3.8-1.3 1.5 0 .9 1.1 1.4 2.4 1.4 1 0 1.8-.3 2.4-.8.9.5 2.1.8 3.4.8s2.5-.3 3.4-.8c.6.5 1.4.8 2.4.8 1.3 0 2.4-.5 2.4-1.4 0-.7-.6-1.2-1.3-1.5.2-.5.3-1 .3-1.6 0-2.5-1.8-4.5-2.9-6.5-.6-1.1-.3-2-.3-3.4C16 3.9 14.4 2 12 2zm-1.5 4.5c.4 0 .7.5.7 1.1s-.3 1.1-.7 1.1-.7-.5-.7-1.1.3-1.1.7-1.1zm3 0c.4 0 .7.5.7 1.1s-.3 1.1-.7 1.1-.7-.5-.7-1.1.3-1.1.7-1.1zM12 9.5c.9 0 2 .5 2 1s-1.1 1.2-2 1.2-2-.7-2-1.2 1.1-1 2-1z"/></svg>',
  };

  // Which asset suits which machine. Names come from the release
  // workflow; GitHub swaps spaces for dots.
  var KINDS = [
    {
      id: "windows",
      label: "Windows",
      hint: "64-bit installer",
      icon: ICONS.windows,
      test: /-setup\.exe$/i,
    },
    {
      id: "mac",
      label: "macOS",
      hint: "Apple Silicon",
      icon: ICONS.mac,
      test: /aarch64\.dmg$/i,
    },
    {
      id: "linux-appimage",
      label: "Linux",
      hint: "AppImage",
      icon: ICONS.linux,
      test: /\.AppImage$/i,
    },
    {
      id: "linux-deb",
      label: "Linux",
      hint: "Debian / Ubuntu .deb",
      icon: ICONS.linux,
      test: /\.deb$/i,
    },
    {
      id: "android",
      label: "Android",
      hint: "Players and screens · arm64 APK",
      icon: ICONS.android,
      test: /\.apk$/i,
    },
  ];

  function detect() {
    var ua = navigator.userAgent;
    var plat =
      (navigator.userAgentData && navigator.userAgentData.platform) ||
      navigator.platform ||
      "";
    // Android first: its user agent also says Linux, and a desktop-mode
    // phone browser can still claim a desktop platform.
    if (/Android/i.test(ua) || /Android/i.test(plat)) return "android";
    if (/Windows/i.test(ua) || /Win/i.test(plat)) return "windows";
    if (/Mac/i.test(plat) || /Macintosh/i.test(ua)) return "mac";
    if (/Linux/i.test(plat) || /Linux/i.test(ua)) return "linux-appimage";
    return null;
  }

  function sizeOf(bytes) {
    return (bytes / 1048576).toFixed(1) + " MB";
  }

  function dateOf(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    if (isNaN(d)) return "";
    return d.toLocaleDateString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  }

  function showNote(kind) {
    var id =
      kind === "windows"
        ? "note-windows"
        : kind === "mac"
          ? "note-mac"
          : kind === "android"
            ? "note-android"
            : kind
              ? "note-linux"
              : null;
    ["note-windows", "note-mac", "note-linux", "note-android"].forEach(
      function (n) {
        document.getElementById(n).classList.toggle("hidden", n !== id);
      },
    );
  }

  function fallback(message) {
    primary.href = releasesUrl;
    primaryLabel.textContent = "See all downloads";
    meta.textContent = message;
  }

  function render(release, kind) {
    var assets = release.assets || [];
    var byKind = {};
    KINDS.forEach(function (k) {
      var a = assets.filter(function (x) {
        return k.test.test(x.name);
      })[0];
      if (a) byKind[k.id] = a;
    });
    var version = release.tag_name || release.name || "";
    var when = dateOf(release.published_at);
    var chosen = kind && byKind[kind];

    footerVersion.textContent =
      siteName + " " + version + (when ? " · released " + when : "");

    meta.innerHTML = "";
    if (chosen) {
      var k = KINDS.filter(function (x) {
        return x.id === kind;
      })[0];
      primary.href = chosen.browser_download_url;
      primaryLabel.textContent = "Download for " + k.label;
      var line1 = document.createElement("div");
      var b = document.createElement("b");
      b.textContent = version;
      line1.appendChild(b);
      line1.appendChild(
        document.createTextNode(" · " + k.hint + " · " + sizeOf(chosen.size)),
      );
      var line2 = document.createElement("div");
      var code = document.createElement("code");
      code.textContent = chosen.name;
      line2.appendChild(code);
      meta.appendChild(line1);
      meta.appendChild(line2);
      showNote(kind);
    } else {
      primary.href = release.html_url || releasesUrl;
      primaryLabel.textContent = "Download " + version;
      meta.textContent = kind
        ? "No build for your system in this release yet. Pick one below."
        : "Pick the download for your system below.";
      showNote(null);
    }

    list.innerHTML = "";
    KINDS.forEach(function (k) {
      var a = byKind[k.id];
      if (!a) return;
      var li = document.createElement("li");
      var link = document.createElement("a");
      link.href = a.browser_download_url;
      if (k.id === kind) link.className = "current";
      link.innerHTML = k.icon;
      var name = document.createElement("span");
      name.className = "name";
      var label = document.createElement("span");
      label.textContent = k.label;
      var hint = document.createElement("small");
      hint.textContent = k.hint;
      name.appendChild(label);
      name.appendChild(hint);
      var size = document.createElement("span");
      size.className = "size";
      size.textContent = sizeOf(a.size);
      link.appendChild(name);
      link.appendChild(size);
      li.appendChild(link);
      list.appendChild(li);
    });
    platforms.classList.toggle("hidden", !list.children.length);
  }

  fetch("https://api.github.com/repos/" + REPO + "/releases/latest", {
    headers: { Accept: "application/vnd.github+json" },
  })
    .then(function (r) {
      if (!r.ok) throw new Error(String(r.status));
      return r.json();
    })
    .then(function (release) {
      render(release, detect());
    })
    .catch(function (err) {
      fallback(
        err && err.message === "404"
          ? "No release has been published yet. Check back soon."
          : "Could not reach GitHub to find the latest version.",
      );
    });
})();
