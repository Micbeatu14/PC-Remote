"""
PC Remote - control YouTube / Crunchyroll on your PC from your phone.

Run:   python server.py
Then open the address shown in the window on your phone (same Wi-Fi)
and type the 6-digit code that appears on the PC screen.

Options:
  --port 8765        port to listen on
  --no-window        don't open the pairing window (code is printed in the console)
  --dry-run          don't press real keys, just print them (for testing)
"""

import argparse
import asyncio
import hashlib
import hmac
import json
import os
import secrets
import socket
import sys
import threading
import time
from pathlib import Path

from aiohttp import web, WSMsgType

HERE = Path(__file__).resolve().parent
STATIC = HERE / "static"
TOKEN_FILE = Path.home() / ".pc_remote_devices.json"

# ---------------------------------------------------------------------------
# Which key each remote button presses. Change these if you like.
#   OK = space  -> play / pause on YouTube and Crunchyroll
#   (use "enter" instead if you'd rather OK "click" the focused item)
#   Left / right seek, up / down change the player volume.
#   Vol +/- on the side change the Windows / Mac / Linux system volume.
# ---------------------------------------------------------------------------
BUTTON_KEYS = {
    "up": "up",
    "down": "down",
    "left": "left",
    "right": "right",
    "ok": "space",
    "ok_hold": "space",
    "back": "esc",
    "vol_up": "media_volume_up",
    "vol_down": "media_volume_down",
}

# On YouTube / Crunchyroll the browser extension (extension folder) handles these
# buttons instead, moving a highlight between videos like a TV. Anywhere else, or
# if the extension isn't installed, they press the keys above.
NAV_BUTTONS = {"up", "down", "left", "right", "ok", "ok_hold", "back", "fullscreen"}

# These only do something through the extension; they never press a key on their own.
EXT_ONLY_BUTTONS = {"fullscreen"}

# Extra keys the extension may ask for (e.g. Esc to close a menu).
EXTRA_KEYS = {"esc": "esc", "space": "space", "enter": "enter",
              "left": "left", "right": "right", "up": "up", "down": "down",
              "f": "f"}      # full screen shortcut in the video players
EXT_REPLY_TIMEOUT = 0.5      # seconds to wait for the extension before pressing keys instead
EXT_SLOW_TIMEOUT = 6.0       # full screen may first have to open the mini player

CODE_LENGTH = 6
MAX_FAILED_ATTEMPTS = 5      # wrong codes before the code is replaced
LOCKOUT_SECONDS = 30         # pairing pauses this long after too many wrong codes


# ---------------------------------------------------------------------------
# Keyboard
# ---------------------------------------------------------------------------
class KeyPresser:
    def __init__(self, dry_run: bool):
        self.dry_run = dry_run
        self.kb = None
        if not dry_run:
            from pynput.keyboard import Controller, Key  # imported here so --dry-run works anywhere
            self.kb = Controller()
            self.keys = {name: getattr(Key, key) for name, key in BUTTON_KEYS.items()}
            self.extra = {name: getattr(Key, key, key) for name, key in EXTRA_KEYS.items()}

    def press(self, button: str) -> bool:
        if button not in BUTTON_KEYS:
            return False
        if self.dry_run:
            print(f"[dry-run] {button} -> {BUTTON_KEYS[button]}")
            return True
        key = self.keys[button]
        self.kb.press(key)
        self.kb.release(key)
        return True

    def press_extra(self, name: str) -> bool:
        if name not in EXTRA_KEYS:
            return False
        if self.dry_run:
            print(f"[dry-run] extension asked for {name}")
            return True
        key = self.extra[name]
        self.kb.press(key)
        self.kb.release(key)
        return True


# ---------------------------------------------------------------------------
# Pairing state: one-time code + remembered devices
# ---------------------------------------------------------------------------
def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


class Pairing:
    def __init__(self):
        self.lock = threading.Lock()
        self.code = ""
        self.failed = 0
        self.locked_until = 0.0
        self.devices = self._load()          # {token_hash: {"name":..., "paired":...}}
        self.connected = 0
        self.browsers = []                   # browsers with the extension connected
        self.version = 0                     # bumps whenever the window should refresh
        self.new_code()

    # --- storage ---
    def _load(self):
        try:
            return json.loads(TOKEN_FILE.read_text())
        except Exception:
            return {}

    def _save(self):
        try:
            TOKEN_FILE.write_text(json.dumps(self.devices, indent=2))
            if os.name != "nt":
                os.chmod(TOKEN_FILE, 0o600)
        except Exception as e:
            print("Could not save paired devices:", e)

    # --- code ---
    def new_code(self):
        with self.lock:
            self.code = "".join(secrets.choice("0123456789") for _ in range(CODE_LENGTH))
            self.failed = 0
            self.version += 1
        print(f"\n  Pairing code: {self.code}\n")

    def try_pair(self, code: str, device_name: str):
        """Returns (token, error)."""
        with self.lock:
            now = time.time()
            if now < self.locked_until:
                return None, f"Too many wrong codes. Try again in {int(self.locked_until - now) + 1}s."
            if not hmac.compare_digest(code.strip(), self.code):
                self.failed += 1
                if self.failed >= MAX_FAILED_ATTEMPTS:
                    self.locked_until = now + LOCKOUT_SECONDS
                    rotate = True
                else:
                    rotate = False
                    left = MAX_FAILED_ATTEMPTS - self.failed
            else:
                token = secrets.token_urlsafe(32)
                self.devices[_hash(token)] = {
                    "name": device_name[:60] or "Phone",
                    "paired": time.strftime("%Y-%m-%d %H:%M"),
                }
                self._save()
                rotate = None
        if rotate is None:
            self.new_code()  # a code only works once
            return token, None
        if rotate:
            self.new_code()
            return None, f"Too many wrong codes. A new code is on the PC screen; wait {LOCKOUT_SECONDS}s."
        return None, f"Wrong code. {left} tries left."

    def valid(self, token: str) -> bool:
        if not token:
            return False
        with self.lock:
            return _hash(token) in self.devices

    def forget_all(self):
        with self.lock:
            self.devices = {}
            self._save()
        self.new_code()


# ---------------------------------------------------------------------------
# Web server
# ---------------------------------------------------------------------------
def build_app(pairing: Pairing, keys: KeyPresser) -> web.Application:
    app = web.Application(client_max_size=4096)
    sockets = set()
    app["sockets"] = sockets
    ext_sockets = {}                         # websocket -> browser name
    pending = {}                             # request id -> {"left": n, "fut": Future}
    counter = {"n": 0}

    async def ask_extensions(button):
        """Offer a button to the browser extension(s). Returns its reply, or None."""
        if not ext_sockets:
            return None
        counter["n"] += 1
        rid = counter["n"]
        waiter = {"left": len(ext_sockets), "fut": asyncio.get_running_loop().create_future()}
        pending[rid] = waiter
        try:
            for s in list(ext_sockets):
                try:
                    await s.send_json({"id": rid, "btn": button})
                except Exception:
                    waiter["left"] -= 1
            if waiter["left"] <= 0:
                return None
            return await asyncio.wait_for(
                waiter["fut"], EXT_SLOW_TIMEOUT if button in EXT_ONLY_BUTTONS else EXT_REPLY_TIMEOUT)
        except asyncio.TimeoutError:
            return None
        finally:
            pending.pop(rid, None)

    def update_browsers():
        pairing.browsers = sorted(set(ext_sockets.values()))
        pairing.version += 1

    @web.middleware
    async def headers(request, handler):
        resp = await handler(request)
        resp.headers["Cache-Control"] = "no-store"
        resp.headers["X-Content-Type-Options"] = "nosniff"
        resp.headers["X-Frame-Options"] = "DENY"
        resp.headers["Referrer-Policy"] = "no-referrer"
        return resp

    app.middlewares.append(headers)

    async def index(request):
        return web.FileResponse(STATIC / "remote.html")

    async def manifest(request):
        return web.FileResponse(STATIC / "manifest.json")

    async def pair(request):
        try:
            data = await request.json()
            code = str(data.get("code", ""))
            name = str(data.get("name", "Phone"))
        except Exception:
            return web.json_response({"ok": False, "error": "Bad request"}, status=400)
        token, err = pairing.try_pair(code, name)
        if err:
            return web.json_response({"ok": False, "error": err}, status=403)
        return web.json_response({"ok": True, "token": token})

    async def ws_handler(request):
        ws = web.WebSocketResponse(heartbeat=20, max_msg_size=1024)
        await ws.prepare(request)

        # first message must be {"auth": token}
        try:
            msg = await ws.receive(timeout=10)
            token = json.loads(msg.data).get("auth", "") if msg.type == WSMsgType.TEXT else ""
        except Exception:
            token = ""
        if not pairing.valid(token):
            await ws.send_json({"type": "unauthorized"})
            await ws.close()
            return ws

        try:  # lets an open phone page notice the remote was updated, and reload itself
            page_version = str(int((STATIC / "remote.html").stat().st_mtime))
        except OSError:
            page_version = ""
        await ws.send_json({"type": "ready", "pc": socket.gethostname(), "page": page_version})
        sockets.add(ws)
        pairing.connected = len(sockets)
        pairing.version += 1
        try:
            async for msg in ws:
                if msg.type != WSMsgType.TEXT:
                    continue
                try:
                    button = json.loads(msg.data).get("btn", "")
                except Exception:
                    continue
                if not pairing.valid(token):  # devices were forgotten while connected
                    await ws.send_json({"type": "unauthorized"})
                    break
                if button not in BUTTON_KEYS and button not in EXT_ONLY_BUTTONS:
                    continue
                loop = asyncio.get_running_loop()
                reply = await ask_extensions(button) if button in NAV_BUTTONS else None
                if reply:
                    extra = reply.get("press")
                    if extra:
                        await loop.run_in_executor(None, keys.press_extra, str(extra))
                elif button in BUTTON_KEYS:
                    await loop.run_in_executor(None, keys.press, button)
        finally:
            sockets.discard(ws)
            pairing.connected = len(sockets)
            pairing.version += 1
        return ws

    async def ext_handler(request):
        # Only the browser extension on this same PC may connect here.
        origin = request.headers.get("Origin", "")
        if request.remote not in ("127.0.0.1", "::1") or not origin.startswith(("chrome-extension://", "extension://")):
            return web.Response(status=403, text="Forbidden")
        ws = web.WebSocketResponse(heartbeat=20, max_msg_size=4096)
        await ws.prepare(request)
        ext_sockets[ws] = "Browser"
        update_browsers()
        try:
            async for msg in ws:
                if msg.type != WSMsgType.TEXT:
                    continue
                try:
                    data = json.loads(msg.data)
                except Exception:
                    continue
                if "hello" in data:
                    ext_sockets[ws] = str(data["hello"])[:20]
                    update_browsers()
                    continue
                waiter = pending.get(data.get("id"))
                if not waiter or waiter["fut"].done():
                    continue
                if data.get("handled"):
                    waiter["fut"].set_result(data)
                else:
                    waiter["left"] -= 1
                    if waiter["left"] <= 0:
                        waiter["fut"].set_result(None)
        finally:
            ext_sockets.pop(ws, None)
            update_browsers()
        return ws

    app.router.add_get("/", index)
    app.router.add_get("/manifest.json", manifest)
    app.router.add_post("/api/pair", pair)
    app.router.add_get("/ws", ws_handler)
    app.router.add_get("/ext", ext_handler)
    return app


def lan_ip() -> str:
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))  # no packets are sent
        return s.getsockname()[0]
    except Exception:
        return "127.0.0.1"
    finally:
        s.close()


def run_server(app, port, ready: threading.Event, holder: dict):
    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)
    runner = web.AppRunner(app)
    loop.run_until_complete(runner.setup())
    site = web.TCPSite(runner, "0.0.0.0", port)
    loop.run_until_complete(site.start())
    holder["loop"] = loop
    ready.set()
    loop.run_forever()


# ---------------------------------------------------------------------------
# Pairing window (shows the code on the PC screen)
# ---------------------------------------------------------------------------
def show_window(pairing: Pairing, url: str):
    import tkinter as tk

    BG, FG, DIM, ACCENT = "#101418", "#f2f4f7", "#8a94a3", "#ff5a36"

    root = tk.Tk()
    root.title("PC Remote")
    root.configure(bg=BG)
    root.resizable(False, False)
    root.attributes("-topmost", True)

    tk.Label(root, text="PC Remote", bg=BG, fg=FG, font=("Segoe UI", 18, "bold")).pack(pady=(18, 2))
    tk.Label(root, text="On your phone, open:", bg=BG, fg=DIM, font=("Segoe UI", 11)).pack()
    tk.Label(root, text=url, bg=BG, fg=FG, font=("Consolas", 14, "bold")).pack(pady=(2, 8))

    # QR code of the URL (the code is NOT in the QR — you type it)
    try:
        import qrcode
        qr = qrcode.QRCode(border=2)
        qr.add_data(url)
        qr.make(fit=True)
        matrix = qr.get_matrix()
        cell = max(4, 200 // len(matrix))
        size = cell * len(matrix)
        c = tk.Canvas(root, width=size, height=size, bg="white", highlightthickness=0)
        for y, row in enumerate(matrix):
            for x, on in enumerate(row):
                if on:
                    c.create_rectangle(x * cell, y * cell, (x + 1) * cell, (y + 1) * cell,
                                       fill="black", outline="")
        c.pack(pady=4)
    except ImportError:
        pass

    tk.Label(root, text="Then enter this code:", bg=BG, fg=DIM, font=("Segoe UI", 11)).pack(pady=(10, 0))
    code_lbl = tk.Label(root, text="", bg=BG, fg=ACCENT, font=("Consolas", 40, "bold"))
    code_lbl.pack(padx=40)
    status = tk.Label(root, text="", bg=BG, fg=DIM, font=("Segoe UI", 10))
    status.pack(pady=(4, 6))

    btns = tk.Frame(root, bg=BG)
    btns.pack(pady=(4, 16))

    def forget():
        pairing.forget_all()

    tk.Button(btns, text="New code", command=pairing.new_code, relief="flat",
              bg="#232a33", fg=FG, activebackground="#2e3744", activeforeground=FG,
              padx=12, pady=4).pack(side="left", padx=4)
    tk.Button(btns, text="Forget all phones", command=forget, relief="flat",
              bg="#232a33", fg=FG, activebackground="#2e3744", activeforeground=FG,
              padx=12, pady=4).pack(side="left", padx=4)

    last = {"v": -1}

    def refresh():
        if pairing.version != last["v"]:
            last["v"] = pairing.version
            code = pairing.code
            code_lbl.config(text=f"{code[:3]} {code[3:]}")
            n = pairing.connected
            p = len(pairing.devices)
            status.config(text=(f"{n} phone connected" if n == 1 else f"{n} phones connected")
                          + f"  ·  {p} paired\n"
                          + ("TV navigation on in: " + ", ".join(pairing.browsers) if pairing.browsers
                             else "Browser extension not connected (see README)"))
        root.after(300, refresh)

    refresh()
    root.mainloop()


# ---------------------------------------------------------------------------
def main():
    ap = argparse.ArgumentParser(description="Phone remote for your PC")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--no-window", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    try:
        keys = KeyPresser(args.dry_run)
    except Exception as e:
        print("Could not set up keyboard control:", e)
        print("Install it with:  pip install -r requirements.txt")
        sys.exit(1)

    pairing = Pairing()
    app = build_app(pairing, keys)
    url = f"http://{lan_ip()}:{args.port}"

    ready, holder = threading.Event(), {}
    t = threading.Thread(target=run_server, args=(app, args.port, ready, holder), daemon=True)
    t.start()
    if not ready.wait(10):
        print("Server failed to start.")
        sys.exit(1)

    print(f"PC Remote running. On your phone open  {url}")

    if args.no_window:
        try:
            while True:
                time.sleep(3600)
        except KeyboardInterrupt:
            pass
    else:
        try:
            show_window(pairing, url)
        except Exception as e:
            print("Couldn't open the window (", e, ") - running in console mode. Ctrl+C to quit.")
            try:
                while True:
                    time.sleep(3600)
            except KeyboardInterrupt:
                pass


if __name__ == "__main__":
    main()
