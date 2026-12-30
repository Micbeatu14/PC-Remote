// TV-style navigation for YouTube and Crunchyroll, driven by the PC Remote phone app.
//   arrows   move an orange highlight between videos / buttons
//   OK       opens the highlighted video or presses the highlighted button
//   hold OK  opens the "⋮" (more actions) menu of the highlighted video
//   Back     closes a menu / leaves full screen / goes to the previous page
//   Full screen  opens the mini player at full size if needed, then full screen
(() => {
  if (window.__pcRemoteLoaded) return;
  window.__pcRemoteLoaded = true;

  const isYT = /(^|\.)youtube\.com$/.test(location.hostname);

  // ---------------------------------------------------------------- selectors
  const YT_TILES = [
    "ytd-rich-item-renderer", "ytd-video-renderer", "ytd-compact-video-renderer",
    "ytd-grid-video-renderer", "ytd-playlist-renderer", "ytd-compact-playlist-renderer",
    "ytd-radio-renderer", "ytd-compact-radio-renderer", "ytd-channel-renderer",
    "ytd-reel-item-renderer", "yt-lockup-view-model", "ytm-shorts-lockup-view-model",
    "ytm-shorts-lockup-view-model-v2",
  ].join(",");
  const YT_LINK = 'a#thumbnail[href], a.yt-lockup-view-model__content-image[href], a[href*="/watch"], a[href*="/shorts/"], a[href*="/playlist"], a[href]';
  const YT_CONTROLS = ".ytp-left-controls .ytp-button, .ytp-right-controls .ytp-button, .ytp-large-play-button, .ytp-progress-bar-container";
  const POPUP_ROOTS = [
    "tp-yt-iron-dropdown", "ytd-popup-container yt-sheet-view-model", "ytd-popup-container tp-yt-paper-dialog",
    ".ytp-settings-menu", ".ytp-popup", '[role="menu"]', '[role="listbox"]', '[role="dialog"][aria-modal="true"]',
  ].join(",");
  const POPUP_ITEMS = [
    '[role="menuitem"]', '[role="menuitemradio"]', '[role="menuitemcheckbox"]', '[role="option"]',
    "tp-yt-paper-item", "yt-list-item-view-model", "ytd-menu-service-item-renderer",
    "ytd-menu-navigation-item-renderer", ".ytp-menuitem", ".ytp-panel-back-button", "button", "a[href]",
  ].join(",");
  const GENERIC = 'a[href], button, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="option"], input:not([type="hidden"]), select, textarea, [tabindex]:not([tabindex="-1"])';
  const MENU_BTN = 'button[aria-label*="action" i], button[aria-label*="more" i], button[aria-label*="option" i], [role="button"][aria-label*="more" i], [role="button"][aria-label*="option" i], #menu button, yt-icon-button button';

  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  // ---------------------------------------------------------------- geometry
  function rectOf(el) {
    let r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0 && getComputedStyle(el).display === "contents") {
      let L = Infinity, T = Infinity, R = -Infinity, B = -Infinity;
      for (const c of el.children) {
        const q = c.getBoundingClientRect();
        if (!q.width || !q.height) continue;
        L = Math.min(L, q.left); T = Math.min(T, q.top); R = Math.max(R, q.right); B = Math.max(B, q.bottom);
      }
      if (L < R) r = { left: L, top: T, right: R, bottom: B, width: R - L, height: B - T };
    }
    return r;
  }
  const area = (el) => { const r = rectOf(el); return r.width * r.height; };

  function shown(el) {
    if (!el || !el.isConnected) return false;
    const r = rectOf(el);
    if (r.width < 6 || r.height < 6) return false;
    return getComputedStyle(el).visibility !== "hidden";
  }

  // keep only the outermost matches (a tile, not the tile inside it)
  function outermost(list) {
    const set = new Set(list);
    return list.filter(el => {
      for (let p = el.parentElement; p; p = p.parentElement) if (set.has(p)) return false;
      return true;
    });
  }

  // several links to the same place (picture + title) count as one: keep the biggest
  function dedupe(list) {
    const best = new Map(), out = [];
    for (const el of list) {
      const href = el.tagName === "A" ? el.getAttribute("href") : null;
      if (!href || href === "#") { out.push(el); continue; }
      const prev = best.get(href);
      if (!prev) { best.set(href, el); out.push(el); }
      else if (area(el) > area(prev)) { out[out.indexOf(prev)] = el; best.set(href, el); }
    }
    return out;
  }

  // ---------------------------------------------------------------- what can be highlighted
  const isWatch = () => isYT && location.pathname === "/watch";
  const isMedia = (el) => el && (el.tagName === "IFRAME" || el.tagName === "VIDEO");
  const inPlayer = (el) => el && (isMedia(el) || !!(el.closest && el.closest("#movie_player")));

  function openPopup() {
    const roots = $$(POPUP_ROOTS).filter(shown);
    for (let i = roots.length - 1; i >= 0; i--) {
      const list = outermost($$(POPUP_ITEMS, roots[i]).filter(shown));
      if (list.length) return { root: roots[i], items: list };
    }
    return null;
  }

  function items() {
    const popup = openPopup();
    if (popup) return { list: popup.items, popup };
    let list;
    if (isYT) {
      // in full screen YouTube still keeps the suggested videos below the player:
      // skip them, so the arrows always stay on the player buttons
      list = isWatch() && document.fullscreenElement ? [] : outermost($$(YT_TILES).filter(shown));
      if (isWatch()) {
        const p = document.querySelector("#movie_player");
        if (p) list = list.concat($$(YT_CONTROLS, p).filter(shown));
      }
    } else {
      // (carousel "scroll next / previous" arrows are skipped: moving onto a card scrolls it)
      list = dedupe(outermost($$(GENERIC).filter(e => shown(e) &&
        !/^scroll\b|\b(next|previous|prev) (slide|page)\b/i.test(e.getAttribute("aria-label") || ""))));
      // big video players (Crunchyroll's player sits in an iframe)
      list = list.concat($$("iframe, video").filter(e => {
        const r = rectOf(e); return r.width >= 320 && r.height >= 180 && shown(e);
      }));
    }
    const fs = document.fullscreenElement;
    if (fs) list = list.filter(e => fs.contains(e));
    return { list, popup: null };
  }

  // ---------------------------------------------------------------- moving
  function pick(from, dir, list) {
    const a = rectOf(from), acx = (a.left + a.right) / 2, acy = (a.top + a.bottom) / 2;
    // Prefer things in the same row / column. If there are none, only jump to
    // something already on screen (so "right" at the end of a row doesn't fly
    // off to a card far down the page).
    let best = null, bestScore = Infinity, bestAligned = false;
    for (const el of list) {
      if (el === from || el.contains(from) || from.contains(el)) continue;
      const b = rectOf(el), bcx = (b.left + b.right) / 2, bcy = (b.top + b.bottom) / 2;
      let gap, orth, off;
      if (dir === "left" || dir === "right") {
        if ((dir === "right" ? bcx - acx : acx - bcx) < 8) continue;
        gap = Math.max(0, dir === "right" ? b.left - a.right : a.left - b.right);
        orth = Math.max(0, Math.max(a.top, b.top) - Math.min(a.bottom, b.bottom));
        off = Math.abs(bcy - acy);
      } else {
        if ((dir === "down" ? bcy - acy : acy - bcy) < 8) continue;
        gap = Math.max(0, dir === "down" ? b.top - a.bottom : a.top - b.bottom);
        orth = Math.max(0, Math.max(a.left, b.left) - Math.min(a.right, b.right));
        off = Math.abs(bcx - acx);
      }
      const aligned = orth === 0;
      if (!aligned && (b.bottom < 0 || b.top > innerHeight || b.right < 0 || b.left > innerWidth)) continue;
      const score = gap + orth * 4 + off * 0.25;
      if ((aligned && !bestAligned) || (aligned === bestAligned && score < bestScore)) {
        bestScore = score; best = el; bestAligned = aligned;
      }
    }
    return best;
  }

  function initial(list) {
    if (isWatch()) {
      const play = list.find(e => e.matches(".ytp-play-button"));
      if (play) return play;
    }
    const inView = list.filter(e => {
      const r = rectOf(e); return r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
    });
    const pool = (inView.length ? inView : list).slice();
    pool.sort((x, y) => {
      const a = rectOf(x), b = rectOf(y);
      return (Math.round(a.top / 40) - Math.round(b.top / 40)) || (a.left - b.left);
    });
    return pool[0] || null;
  }

  // ---------------------------------------------------------------- highlight
  let current = null, beforePopup = null, lastPress = 0, running = false;
  const box = document.createElement("div");
  box.setAttribute("aria-hidden", "true");
  box.style.cssText = "position:fixed;z-index:2147483647;pointer-events:none;box-sizing:border-box;" +
    "border:4px solid #ff5a36;border-radius:12px;display:none;" +
    "box-shadow:0 0 0 3px rgba(0,0,0,.55),0 0 26px rgba(255,90,54,.65);transition:left .12s,top .12s,width .12s,height .12s";

  function tick() {
    const idle = inPlayer(current) && Date.now() - lastPress > 5000;   // don't sit on top of the video
    if (!current || !shown(current) || idle) { box.style.display = "none"; running = false; return; }
    // keep the player buttons visible for as long as the highlight is on one of them
    if (isWatch() && inPlayer(current) && Date.now() - lastWake > 1000) wakePlayer();
    const host = document.fullscreenElement || document.documentElement;
    if (box.parentNode !== host) host.appendChild(box);
    const r = rectOf(current), pad = 4;
    Object.assign(box.style, {
      display: "block", left: r.left - pad + "px", top: r.top - pad + "px",
      width: r.width + pad * 2 + "px", height: r.height + pad * 2 + "px",
    });
    requestAnimationFrame(tick);
  }
  function start() { if (!running) { running = true; requestAnimationFrame(tick); } }

  // Pretend the mouse moved over the player so its buttons show up. YouTube ignores
  // a "move" to the same spot, so go to a slightly different one each time.
  let lastWake = 0, wobble = 0;
  function wakePlayer() {
    const p = document.querySelector("#movie_player");
    if (!p) return;
    lastWake = Date.now();
    wobble = (wobble + 7) % 70;
    const r = p.getBoundingClientRect();
    p.dispatchEvent(new MouseEvent("mousemove", {
      bubbles: true, clientX: r.left + r.width / 2 + wobble, clientY: r.bottom - 40,
    }));
  }

  function focusEl(el) {
    if (!el) return;
    current = el;
    if (el.closest && el.closest("#movie_player")) wakePlayer();
    const r = rectOf(el), top = isYT ? 64 : 72;   // leave room for the sticky header
    if (!inPlayer(el)) {
      // "nearest" also slides carousels sideways; it does nothing if already in view
      const offY = r.top < top || r.bottom > innerHeight;
      el.scrollIntoView({ block: offY ? "center" : "nearest", inline: "nearest", behavior: "smooth" });
    }
    start();
  }

  // ---------------------------------------------------------------- actions
  function activate(el) {
    if (isYT && el.matches(YT_TILES)) {
      const link = $$(YT_LINK, el).find(shown) || el.querySelector("a[href]");
      (link || el).click();
      return { handled: true };
    }
    if (el.closest("#movie_player")) wakePlayer();
    // browsers only allow full screen after a real key press, so ask the PC for one
    if (el.matches(".ytp-fullscreen-button")) return pressF();
    const target = el.matches("ytd-menu-service-item-renderer, ytd-menu-navigation-item-renderer")
      ? (el.querySelector('tp-yt-paper-item, a, [role="menuitem"]') || el) : el;
    target.click();
    if (el.matches("input, textarea, select")) el.focus();
    setTimeout(start, 300);
    focusPopupSoon(el);
    return { handled: true };
  }

  function more(el) {
    if (inPlayer(el)) return { handled: true };
    el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    const c = rectOf(el), cx = (c.left + c.right) / 2, cy = (c.top + c.bottom) / 2;
    let btn = null;
    for (let p = el, i = 0; p && i < 4 && !btn; p = p.parentElement, i++) {
      const found = $$(MENU_BTN, p).filter(b => rectOf(b).width > 0);
      if (found.length) {
        found.sort((x, y) => {
          const a = rectOf(x), b = rectOf(y);
          return Math.hypot(a.left - cx, a.top - cy) - Math.hypot(b.left - cx, b.top - cy);
        });
        btn = found[0];
      }
    }
    if (!btn) return { handled: true };
    btn.click();
    focusPopupSoon(el);
    return { handled: true };
  }

  // after OK / hold opens a menu, highlight its first option as soon as it shows up
  function focusPopupSoon(owner) {
    let tries = 0;
    const t = setInterval(() => {
      const pop = openPopup();
      if (pop && !pop.root.contains(current)) {
        clearInterval(t);
        if (!beforePopup) beforePopup = owner;
        focusEl(initial(pop.items));
      } else if (++tries > 10) clearInterval(t);
    }, 150);
  }

  function closePopup(popup) {
    const ytp = popup.root.closest(".ytp-popup");      // YouTube player settings / captions menus
    if (ytp) {
      const back = ytp.querySelector(".ytp-panel-back-button");
      if (back && shown(back)) { back.click(); setTimeout(() => focusPopupSoon(beforePopup), 50); return { handled: true }; }
      const settings = document.querySelector("#movie_player .ytp-settings-button");
      if (ytp.matches(".ytp-settings-menu") && settings) { settings.click(); return { handled: true }; }
    }
    return { handled: true, press: "esc" };
  }

  // Back: close an open menu, else leave full screen, else go to the previous page
  function goBack() {
    const pop = openPopup();
    if (pop) return closePopup(pop);
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
      return { handled: true };
    }
    current = null; beforePopup = null;
    history.back();
    return { handled: true };
  }

  // Seek bar: left/right skip 5 seconds. Holding the arrow speeds up.
  const isSeekBar = (el) => !!el && el.matches(".ytp-progress-bar-container");
  let lastControl = null, seekDir = "", seekAt = 0, seekRun = 0;
  function seek(dir) {
    const p = document.querySelector("#movie_player"), v = p && p.querySelector("video");
    if (!v || p.classList.contains("ad-showing") || !v.seekable.length) return;
    const now = Date.now();
    seekRun = dir === seekDir && now - seekAt < 350 ? seekRun + 1 : 0;   // presses this close = held down
    seekDir = dir; seekAt = now;
    const step = seekRun < 5 ? 5 : seekRun < 15 ? 10 : 30;
    const from = v.seekable.start(0), to = v.seekable.end(v.seekable.length - 1);
    // stop just short of the end so holding right doesn't jump to the next video
    const t = v.currentTime + (dir === "right" ? step : -step);
    if (dir === "right" && v.currentTime >= to - 1) return;
    v.currentTime = Math.max(from, Math.min(t, to - 1));
  }

  // "f" is the full screen shortcut on YouTube and in Crunchyroll's player
  function pressF() {
    const a = document.activeElement;
    if (a && a.matches("input, textarea, [contenteditable]")) a.blur();   // don't type an "f"
    return { handled: true, press: "f" };
  }

  const miniOpen = () => !!document.querySelector("ytd-app[miniplayer-is-active]");

  // Full screen button: mini player -> normal video page -> full screen
  let goingFull = false;
  async function goFullscreen() {
    if (goingFull) return { handled: true };
    if (document.fullscreenElement) { if (isWatch()) wakePlayer(); return { handled: true }; }
    if (!isYT) {
      const media = items().list.filter(isMedia).sort((x, y) => area(y) - area(x))[0];
      if (!media) return { handled: true };
      focusEl(media);
      media.focus();
      return { handled: true, press: "f" };
    }
    goingFull = true;
    try {
      if (miniOpen()) {
        const a = document.activeElement;
        if (a && a.matches("input, textarea, [contenteditable]")) a.blur();
        // "i" is YouTube's own shortcut for opening the mini player at full size
        document.body.dispatchEvent(new KeyboardEvent("keydown", {
          key: "i", code: "KeyI", keyCode: 73, which: 73, bubbles: true, cancelable: true,
        }));
        const ready = () => {
          const p = document.querySelector("ytd-watch-flexy #movie_player");
          return isWatch() && !miniOpen() && p && p.getBoundingClientRect().width > 420;
        };
        for (let i = 0; i < 40 && !ready(); i++) await new Promise(r => setTimeout(r, 100));
        if (!ready()) return { handled: true };
        await new Promise(r => setTimeout(r, 300));
      }
      if (!isWatch()) return { handled: true };
      // a video that was only added to the queue hasn't started yet: play it
      const big = document.querySelector("#movie_player.unstarted-mode .ytp-large-play-button");
      if (big && shown(big)) big.click();
      return pressF();
    } finally { goingFull = false; }
  }

  function handle(btn) {
    lastPress = Date.now();
    if (btn === "back") return goBack();
    if (btn === "fullscreen") return goFullscreen();
    if (isWatch()) wakePlayer();       // any press brings the player buttons back
    const { list, popup } = items();

    if (popup && current && !popup.root.contains(current) && !beforePopup) beforePopup = current;
    if (!popup && beforePopup) {
      if (list.includes(beforePopup)) current = beforePopup;
      beforePopup = null;
    }
    if (!list.length) return { handled: false };

    // nothing highlighted yet (or it disappeared): the first press just shows where you are
    if (!current || !list.includes(current)) {
      focusEl(initial(list));
      return { handled: true };
    }

    // Crunchyroll's player: OK = play/pause, left/right = seek, up/down = leave the player
    if (isMedia(current) && (btn === "ok" || btn === "left" || btn === "right")) {
      current.focus();
      start();
      return { handled: true, press: btn === "ok" ? "space" : btn };
    }

    if (isSeekBar(current)) {
      if (btn === "left" || btn === "right") { seek(btn); focusEl(current); return { handled: true }; }
      if (btn === "down" && lastControl && list.includes(lastControl)) { focusEl(lastControl); return { handled: true }; }
      if (btn === "ok") {                                   // play / pause without leaving the bar
        const play = document.querySelector("#movie_player .ytp-play-button");
        if (play) play.click();
        focusEl(current);
        return { handled: true };
      }
    } else if (inPlayer(current)) lastControl = current;     // where "down" from the bar returns to

    switch (btn) {
      case "up": case "down": case "left": case "right": {
        const next = pick(current, btn, list);
        if (next) focusEl(next);
        else if (popup && btn === "left") return closePopup(popup);
        else focusEl(current);
        return { handled: true };
      }
      case "ok": return activate(current);
      case "ok_hold": return more(current);
    }
    return { handled: false };
  }

  // YouTube changes pages without reloading: start fresh on each page
  window.addEventListener("yt-navigate-finish", () => { current = null; beforePopup = null; });

  window.__pcRemoteHandle = handle;   // used for testing

  // ---------------------------------------------------------------- talk to the extension
  const rt = typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.id ? chrome.runtime : null;
  if (rt) {
    rt.onMessage.addListener((msg, _sender, send) => {
      if (!msg || !msg.btn) return;
      (async () => handle(msg.btn))().then(send, (e) => {
        console.warn("PC Remote:", e); send({ handled: false });
      });
      return true;                     // the reply may come a little later
    });
    const ping = () => { try { rt.sendMessage("ping").catch(() => {}); } catch { clearInterval(pinger); } };
    const pinger = setInterval(ping, 20000);
    ping();
  }
})();
