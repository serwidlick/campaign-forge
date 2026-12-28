import { createDisplay } from "./screen-display.js";
import { playbackRevision } from "./playback-revision.js";
import { createSoundTest } from "./screen-sound.js";

const notOpen =
  "The GM isn’t connecting a screen right now. Ask them to choose Connect a screen.";

// The browser and installed app share pairing, screen leases and paint receipts.
// In the app, use only the local display document and the native screen transport.
// `ask` is for a table already chosen in the app: ask to join it at once.
export function startScreen(window, send, onView, ask = false) {
  const { document, navigator, performance, Image, URL, AbortController } =
    window;
  const lifetime = new AbortController();
  function listen(target, type, handler) {
    target.addEventListener(type, handler, { signal: lifetime.signal });
  }
  const byId = (id) => document.getElementById(id);
  const code = byId("code");
  const joinButton = byId("ask");
  let leaseUntil = 0;
  const display = createDisplay(
    window,
    post,
    () => performance.now() < leaseUntil,
    undefined,
    readVisualImage,
  );
  const { playback, visuals, marks, canAnimate, supportsFade } = display;
  const requestLimit = 7000;
  const displayLimit = 15000;
  const sound = createSoundTest(window, post);
  let redraw = null;
  let session = null;
  let request = null;
  let timeout, lease, receiptFrame;
  let currentView;
  let lookup = null;
  let nextLookup;

  function show(view) {
    // Live frames only change the pixels. Leave the surrounding UI alone.
    if (view === currentView) return;
    currentView = view;
    if (!lifetime.signal.aborted) onView?.(view);
    byId("lobby").hidden = view !== "join" && view !== "status";
    for (const id of ["join", "status", "idle"]) byId(id).hidden = view !== id;
    display.show(view);
    if (view !== "picture") endRedraw();
    if (view !== "picture" && view !== "display") {
      leaseUntil = 0;
      window.clearTimeout(lease);
    }
    byId("screenName").textContent =
      view === "idle" ? session.label + " connected" : "";
    lookForGm();
  }

  function offerJoin(open) {
    if (joinButton.hidden === !open) return;
    const active = document.activeElement;
    byId("joinHint").textContent = open
      ? "The GM is ready to connect a screen. Press Join, or enter the room code."
      : "Ask the GM to open screen pairing at the table.";
    joinButton.hidden = !open;
    if (currentView !== undefined && currentView !== "join") return;
    // One press of select should be enough on a TV. Leave a code that
    // somebody has started typing alone.
    if (!open && active === joinButton) code.focus();
    else if (
      open &&
      !code.value &&
      (!active || active === code || active === document.body)
    )
      joinButton.focus();
  }

  // While the GM has the connection open, this screen can join without the
  // code. The GM still compares its phrase before anything is shown here.
  async function lookForGm() {
    window.clearTimeout(nextLookup);
    lookup?.abort();
    lookup = null;
    if (currentView !== undefined && currentView !== "join") {
      offerJoin(false);
      return;
    }
    if (lifetime.signal.aborted || document.hidden) return;
    const check = (lookup = new AbortController());
    nextLookup = window.setTimeout(() => check.abort(), requestLimit);
    let open = false;
    try {
      const response = await post("preflight", {}, check.signal);
      const data = response.ok ? await response.json() : {};
      open =
        data.joinable === true && data.playbackRevision === playbackRevision;
    } catch {
      // Out of reach for now. The code form says so when it is used.
    }
    if (lookup !== check) return;
    window.clearTimeout(nextLookup);
    lookup = null;
    offerJoin(open);
    nextLookup = window.setTimeout(lookForGm, 2000);
  }

  function showStatus(heading, hint, phrase = "", retry = false) {
    show("status");
    byId("heading").textContent = heading;
    byId("hint").textContent = hint;
    byId("phrase").textContent = phrase;
    byId("phrase").hidden = !phrase;
    byId("back").hidden = !retry;
  }

  function cancel() {
    window.clearTimeout(timeout);
    if (receiptFrame != null) window.cancelAnimationFrame(receiptFrame);
    receiptFrame = null;
    request?.abort();
    request = null;
    display.cancel();
  }

  function reset(message = "") {
    cancel();
    visuals.reset();
    sound.reset();
    playback.reset();
    session = null;
    show("join");
    code.value = "";
    byId("heading").textContent = "";
    byId("phrase").textContent = "";
    byId("error").hidden = !message;
    byId("error").textContent = message;
    if (!lifetime.signal.aborted) code.focus();
  }

  function interrupted() {
    cancel();
    visuals.clear();
    sound.interrupt();
    playback.interrupt();
    if (!session) return reset("Could not reach the table. Try again.");
    session.background = false;
    session.retryPaint = null;
    session.ack = null;
    showStatus(
      "Reconnecting…",
      "Check that this screen is on the same network as the GM.",
      "",
      true,
    );
    // A TV on a LAN without internet may report offline while native I/O works.
    if ((send || navigator.onLine) && !document.hidden)
      timeout = window.setTimeout(poll, 2000);
  }

  // This timer belongs to the visible picture, not any one request.
  // Further superseded frames must not restart it or extend the lease.
  function endRedraw() {
    if (redraw) window.clearTimeout(redraw.timer);
    redraw = null;
  }

  async function superseded(response, attempt, started) {
    // A redraw can briefly hold only the previous approved picture.
    visuals.clear();
    sound.interrupt();
    const painted = display.image
      ? (redraw?.revision ?? session.ack)
      : session.retryPaint;
    let keep = false;
    if (Number.isSafeInteger(painted)) {
      // Only a matching last-paint revision allows an image to stay on
      // screen during a redraw.
      try {
        const data = await response.json();
        keep = data.retryPicture === painted;
      } catch {
        // An unknown response cannot authorise a hold.
      }
      if (request !== attempt) return;
    }
    if (expired(started)) return interrupted();
    cancel();
    session.ack = null;
    if (keep && !display.image) {
      // The overlay was already removed while hidden or catching up.
      // A retry never renews the independent playback deadline.
      timeout = window.setTimeout(poll, 50);
      return;
    }
    if (keep && display.image) {
      if (redraw) {
        // Avoid a tight loop during a burst of edits.
        timeout = window.setTimeout(poll, 50);
      } else {
        redraw = {
          revision: painted,
          timer: window.setTimeout(() => {
            session.retryPaint = painted;
            playback.expirePicture();
            show("idle");
          }, display.redrawLimit),
        };
        poll();
      }
      return;
    }
    session.retryPaint = null;
    playback.interrupt();
    show("idle");
    if (session.refreshing) timeout = window.setTimeout(poll, 2000);
    else {
      session.refreshing = true;
      poll();
    }
  }

  async function readVisualImage(visualSeq, signal, frame) {
    const { token } = session;
    const response = await post(
      "frame",
      { ...frame, visualSeq },
      signal,
      token,
    );
    if (!signal.aborted && token === session?.token) {
      if (response.status === 409) return undefined;
      if (
        response.ok &&
        response.headers?.get("Content-Type") === "image/png"
      ) {
        const data = new Uint8Array(await response.arrayBuffer());
        if (!signal.aborted && token === session?.token) return data;
      }
    }
    throw Error("This visual image is unavailable.");
  }

  function post(action, body, signal, token) {
    if (send) return send(action, body, signal, token);
    const headers = { "Content-Type": "application/json" };
    if (token) headers.Authorization = "Bearer " + token;
    return window.fetch(`/api/screen/v${playbackRevision}/${action}`, {
      method: "POST",
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "same-origin",
      redirect: "error",
      mode: "same-origin",
      headers,
      signal,
      body: JSON.stringify(body),
    });
  }

  // A suspended browser can deliver the response before its timeout
  // callback. Check the original request clock again before drawing.
  function expired(started) {
    const now = performance.now();
    return (
      (document.hidden && !session?.background) ||
      now - started >= requestLimit ||
      (leaseUntil !== 0 && now >= leaseUntil)
    );
  }

  function begin() {
    cancel();
    request = new AbortController();
    timeout = window.setTimeout(interrupted, requestLimit);
    return request;
  }

  listen(document.querySelector("form"), "submit", (event) => {
    event.preventDefault();
    if (/^[0-9]{6}$/.test(code.value)) void connect({ code: code.value });
  });
  listen(joinButton, "click", () => void connect({}));

  async function connect(body, closedHint = notOpen) {
    if (request || session) return;
    playback.unlock();
    const attempt = begin();
    const started = performance.now();
    code.value = "";
    showStatus(
      "Connecting…",
      body.code ? "Checking the room code." : "Asking the GM.",
    );
    try {
      // Never put a code in a request until the host confirms this protocol.
      const check = await post("preflight", {}, attempt.signal);
      const host = check.ok ? await check.json() : {};
      if (request !== attempt) return;
      if (expired(started)) return interrupted();
      if (host.playbackRevision !== playbackRevision)
        return reset("Update the host and display, then reload this screen.");
      if (!body.code && host.joinable !== true) return reset(closedHint);
      const response = await post("pair", body, attempt.signal);
      const data = await response.json();
      if (request !== attempt || expired(started)) {
        // A native pair can complete after the user has already left.
        if (response.ok) release(data.token);
        if (request === attempt) interrupted();
        return;
      }
      if (!response.ok)
        return reset(
          data.error || "Pairing is closed. Ask the GM to try again.",
        );
      if (
        !data.token ||
        !data.phrase ||
        !Number.isSafeInteger(data.target) ||
        data.target < 1
      ) {
        release(data.token);
        return reset(
          "Could not identify this screen. Ask the GM to pair again.",
        );
      }
      session = {
        token: data.token,
        phrase: data.phrase,
        label: "Screen " + data.target,
        ack: null,
        pages: 1,
        revision: -1,
      };
      waiting();
      poll();
    } catch {
      if (request === attempt) interrupted();
    }
  }

  function waiting() {
    showStatus(
      session.label,
      "Waiting for the GM to check this phrase and allow this screen.",
      session.phrase,
    );
  }

  function renew(started) {
    window.clearTimeout(lease);
    leaseUntil = started + displayLimit;
    lease = window.setTimeout(interrupted, leaseUntil - performance.now());
  }

  // Leave the previous frame on its original lease until the entire
  // replacement has decoded and the host confirms it is still current.
  async function renderPicture(data, started, attempt, inline) {
    const { frame, revision } = data;
    const { token } = session;
    const response =
      inline ??
      (await post(
        "frame",
        { frame, revision, pieces: display.pieces !== undefined || undefined },
        attempt.signal,
        token,
      ));
    if (request !== attempt) return;
    if (response.status === 409) return superseded(response, attempt, started);
    if (!response.ok) throw new Error("Picture unavailable");
    const blob = await response.blob();
    if (request !== attempt) return;
    if (expired(started)) return interrupted();
    let image;
    // A failed receipt retires the scene on the host. Only send one for
    // an unusable picture. Transport errors retry from a fresh poll.
    try {
      image = await display.decode(blob);
    } catch (error) {
      if (request === attempt && !expired(started) && !error.retry)
        session.failed = revision;
      throw error;
    }
    if (request !== attempt) return;
    if (expired(started)) return interrupted();
    // A coordinated Show can still be cancelled while waiting for the
    // clock. Confirm the layout after that wait, immediately before paint.
    await playback.beforePaint(attempt.signal);
    if (request !== attempt) return;
    if (expired(started)) return interrupted();
    const current = await post(
      "frame",
      { frame, revision, confirm: true },
      attempt.signal,
      token,
    );
    if (request !== attempt) return;
    if (current.status === 409) return superseded(current, attempt, started);
    if (!current.ok || expired(started)) return interrupted();
    endRedraw();
    session.retryPaint = null;
    display.paint(image, data, session.ack);
    session.frame = { frame, revision };
    session.pages = 1;
    show("picture");
    renew(started);
  }

  function dimensions() {
    if (
      typeof Image === "undefined" ||
      typeof Image.prototype.decode !== "function" ||
      typeof URL === "undefined" ||
      !URL.createObjectURL
    )
      return undefined;
    return [window.innerWidth, window.innerHeight];
  }

  function render(data, started) {
    if (data.state === "pending") {
      session.pages = 1;
      waiting();
      return;
    }
    session.phrase = "";
    byId("phrase").textContent = "";
    if (data.state === "blank") {
      session.pages = 1;
      show("idle");
      return;
    }
    if (data.state !== "present" || typeof data.text !== "string") {
      throw new Error("Unknown screen state");
    }
    renew(started);
    show("display");
    session.pages = display.text(data);
  }

  // Allow a browser paint of the new frame before reporting it. During
  // a move we may first need to finish drawing its predecessor.
  function acknowledgeAfterPaint(attempt, started, revision) {
    let painted = false;
    function check() {
      if (request !== attempt) return;
      if (expired(started)) return interrupted();
      if (!painted) {
        painted = display.painted;
        receiptFrame = window.requestAnimationFrame(check);
        return;
      }
      receiptFrame = null;
      session.refreshing = false;
      session.ack = revision;
      poll();
    }
    receiptFrame = window.requestAnimationFrame(check);
  }

  async function poll() {
    if (!session || (document.hidden && !session.background)) return;
    const attempt = begin();
    const started = performance.now();
    try {
      const { token, ack, pages, background } = session;
      // Minimized WebViews can report a zero-sized viewport. Keep the
      // last visible dimensions until the display can measure itself again.
      if (!background) {
        const measured = dimensions();
        if (measured?.every((side) => side > 0)) session.size = measured;
      }
      const size = session.size;
      const response = await post(
        "poll",
        {
          ack,
          pages,
          background: background || undefined,
          dimensions: size,
          failed: session.failed,
          inlineFrame: size && !background ? true : undefined,
          motion: size && canAnimate() ? true : undefined,
          pointerSeq: size && !background ? marks.seq : undefined,
          pieces: size && !background ? display.pieces : undefined,
          still: size && !background ? display.still : undefined,
          countdownSeq: size ? display.countdowns.seq : undefined,
          ...(size ? visuals.report() : {}),
          tableMarks: size ? true : undefined,
          fades: size && supportsFade() ? true : undefined,
          soundTest: sound.report(),
          playback: size ? playback.report() : undefined,
        },
        attempt.signal,
        token,
      );
      if (request !== attempt) return;
      if (response.status === 410)
        return reset("Hosting ended. Ask the GM to connect again.");
      if (response.status === 401)
        return reset("Pairing expired. Ask the GM to connect again.");
      if (response.status === 409)
        return superseded(response, attempt, started);
      if (!response.ok) return interrupted();
      // A poll can carry an approved PNG. Renewals and larger manifests
      // use JSON and a separate image request.
      const metadata = response.headers?.get("X-Screen-Frame");
      const data = metadata ? JSON.parse(metadata) : await response.json();
      if (
        metadata &&
        (data.state !== "present" || typeof data.frame !== "string")
      )
        return interrupted();
      if (request !== attempt) return;
      const revision = data.revision;
      // Hosting can end during a long poll with no outstanding receipt.
      if (data.state === "closed" && revision === null)
        return reset(data.reason || "Hosting ended.");
      if (
        expired(started) ||
        !Number.isSafeInteger(revision) ||
        revision < session.revision
      ) {
        return interrupted();
      }
      if (background && data.state !== "closed" && data.background !== true)
        return interrupted();
      const receivedAt = performance.now();
      const visible = !background && revision === ack && display.image;
      // Sending a paint receipt is insufficient. Wait for a successful poll
      // on that same frame before fetching any of its overlay images.
      if (visible) visuals.approveFrame(session.frame);
      // A turn or a move on the picture this screen already shows. It never
      // extends the lease or acknowledges a paint either.
      if (visible && data.pieces) {
        const drawn = await display.receivePieces(data.pieces);
        if (request !== attempt) return;
        if (expired(started)) return interrupted();
        if (!drawn) {
          session.ack = null;
          poll();
          return;
        }
      }
      if (data.state === "pieces") {
        if (!visible) return interrupted();
        poll();
        return;
      }
      if (data.state === "visual") {
        // A visual-only poll has no playback manifest and grants no lease.
        if (visible) visuals.receive(data.visual, receivedAt, true);
        poll();
        return;
      }
      const isPicture =
        data.state === "present" && typeof data.frame === "string";
      const camera =
        isPicture &&
        data.keepVisuals === true &&
        !background &&
        display.image &&
        ack != null &&
        revision > ack;
      if (camera) {
        visuals.retain(data.visual);
        marks.retainTimer(data.pointer, receivedAt);
      } else if (data.state !== "pointer")
        visuals.receive(data.visual, receivedAt, isPicture && visible);
      // Stop before any replacement picture fetch or paint. A segment
      // download never blocks the next poll or extends this deadline.
      if (!background) sound.sync(data, token, started + displayLimit);
      playback.sync(data, token, started + displayLimit);
      if (data.state === "pointer") {
        if (revision !== ack || !display.image) return interrupted();
        marks.receive(data, receivedAt);
        // Pointer traffic never extends the lease or acknowledges a paint.
        poll();
        return;
      }
      session.revision = revision;
      session.failed = undefined;
      if (data.state !== "present" || typeof data.frame !== "string")
        session.retryPaint = null;
      if (data.state === "closed") {
        reset(data.reason || "Screen disconnected.");
        // The display is already empty. Don't block pairing on this receipt.
        const receipt = new AbortController();
        const stop = window.setTimeout(() => receipt.abort(), requestLimit);
        post("poll", { ack: revision, pages: 1 }, receipt.signal, token)
          .catch(() => {})
          .finally(() => window.clearTimeout(stop));
        return;
      }
      if (background) {
        // Animation frames can stop in a hidden tab. Keep polling for
        // playback and Blank without downloading or claiming a new paint.
        if (data.state !== "present" && data.state !== "blank")
          return interrupted();
        session.ack = data.state === "blank" ? revision : null;
        cancel();
        poll();
        return;
      }
      // A source check can renew the already painted revision. Listen for
      // the next change immediately, including a GM pointer on this frame.
      if (data.state === "present" && revision === ack) {
        if (isPicture) {
          if (!display.image) return interrupted();
          await playback.beforePaint(attempt.signal);
          if (request !== attempt) return;
          if (expired(started)) return interrupted();
          playback.paint(display.image);
          display.countdowns.receive(data, data.countdowns?.nowMs, receivedAt);
          marks.receive(data.pointer, receivedAt);
        } else if (!display.displayingText || typeof data.text !== "string")
          return interrupted();
        renew(started);
        poll();
        return;
      }
      if (isPicture) {
        await renderPicture(data, started, attempt, metadata ? response : null);
        if (request !== attempt) return;
        // Use the original clock sample even when decode and confirmation
        // took most of the remaining lifetime of a newly delivered cue.
        display.countdowns.receive(data, data.countdowns?.nowMs, receivedAt);
        if (camera) visuals.receive(data.visual, receivedAt, true);
        marks.receive(data.pointer, receivedAt);
      } else render(data, started);
      acknowledgeAfterPaint(attempt, started, revision);
    } catch {
      if (request === attempt) interrupted();
    }
  }

  function leave() {
    const token = session?.token;
    reset();
    release(token);
  }

  function release(token) {
    if (send && token) {
      // Clear locally first. This display's slot can be reused immediately
      // when the host is reachable. Otherwise the host expires it as usual.
      send(
        "poll",
        { pages: 1, leave: true },
        new AbortController().signal,
        token,
      ).catch(() => {});
    }
  }
  listen(byId("back"), "click", leave);
  const expand = byId("expand");
  if (!send) {
    // WebView connectivity can reflect internet access even when the GM
    // is reachable over the LAN. Native requests use their own deadlines.
    listen(window, "offline", interrupted);
    listen(window, "online", poll);
    expand.hidden = !document.fullscreenEnabled;
    listen(expand, "click", async () => {
      try {
        await document.documentElement.requestFullscreen();
      } catch {
        expand.hidden = true;
      }
    });
    listen(document, "fullscreenchange", () => {
      expand.hidden = !!document.fullscreenElement;
    });
  }
  listen(window, "resize", () => {
    if (!display.displayingText) {
      display.resize();
      return;
    }
    cancel();
    session.ack = null;
    try {
      session.pages = display.resize();
      timeout = window.setTimeout(poll, 120);
    } catch {
      interrupted();
    }
  });
  listen(window, "pagehide", leave);
  listen(document, "freeze", () => {
    if (session || request) interrupted();
  });
  listen(document, "visibilitychange", () => {
    if (!session && !request) return void lookForGm();
    if (document.hidden) {
      if (!session || currentView === "status") return interrupted();
      cancel();
      sound.interrupt();
      playback.background();
      session.background = true;
      if (display.image) session.retryPaint = redraw?.revision ?? session.ack;
      session.ack = null;
      show("idle");
    } else if (session) {
      session.background = false;
      session.ack = null;
    }
    poll();
  });
  code.focus();
  // The app's list also takes a table that is not connecting a screen yet.
  // Its page then waits for the GM, and nothing has gone wrong.
  if (ask) void connect({}, "");
  else void lookForGm();
  return () => {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    void lookForGm();
    leave();
    display.dispose();
  };
}
