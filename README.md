# PC Remote

Use your phone as a TV-style remote for YouTube, Crunchyroll and other video players on your PC.

## Setup (one time)

1. Install Python 3.9 or newer from https://python.org. On Windows, tick **"Add Python to PATH"**.
2. Open a terminal in this folder and run:

   ```
   pip install -r requirements.txt
   ```

### TV-style navigation (browser extension)

The `extension` folder lets the remote move an orange highlight between videos and buttons on
YouTube and Crunchyroll, like a smart TV. Install it in **Chrome** (for YouTube) and in
**Microsoft Edge** (the Crunchyroll app from the Microsoft Store runs inside Edge):

- **Chrome:** go to `chrome://extensions`, turn on **Developer mode** (top right), click **Load unpacked** and pick the `extension` folder.
- **Edge:** go to `edge://extensions`, turn on **Developer mode** (left side), click **Load unpacked** and pick the same `extension` folder.

Keep the folder where it is: the browsers load the extension from there.
The PC Remote window shows **TV navigation on in: Chrome, Edge** once each browser is connected.
Close and reopen the Crunchyroll app after installing so it picks up the extension.

## Use it

1. Start it: double-click `start.bat` on Windows, or run `python server.py`.
   - On Windows, if the firewall asks, allow access on **Private networks**.
2. A **PC Remote** window opens and shows a web address, a QR code and a 6-digit code.
3. Make sure your phone is on the same Wi-Fi as the PC. Scan the QR code or type the address into your phone's browser.
4. Enter the 6-digit code. You're connected.
5. Click once on the YouTube or Crunchyroll window on your PC so it's the window in front. Then use the remote.

Your phone stays paired, so next time you only need to start the program and open the page.
To get an app-like icon, use **Add to Home Screen** in your phone's browser.

## Buttons

With the extension, on YouTube and Crunchyroll:

| Button          | What it does |
|-----------------|--------------|
| ▲ ▼ ◀ ▶         | Move the orange highlight between videos. On a YouTube video page it moves across the player buttons (play, mute, captions, settings, theater, full screen), and keeps going right into the videos on the side. |
| ▲ from the player buttons | Go to the YouTube seek bar. There, ◀ ▶ skip 5 seconds (hold to go faster), OK is play / pause, and ▼ returns to the buttons. |
| OK              | Open the highlighted video, or press the highlighted button |
| Hold OK         | Open the **⋮** menu of the highlighted video (Add to queue, Save, Share…) |
| ◀ in a menu     | Close the menu (or go back one level in YouTube's settings menu) |
| Back (top left) | Close an open menu; otherwise leave full screen; otherwise go to the previous page |
| Display to full screen (bottom right) | Put the video in full screen. If it is in the YouTube mini player, it opens at full size first (and starts playing if it was only queued). Press Back to leave full screen. |
| Vol + / −       | PC volume |

The first press just shows where the highlight is. Hold an arrow to keep moving.
On Crunchyroll's video player, OK is play / pause and ◀ ▶ skip back / ahead; press ▲ or ▼ to leave the player.

Anywhere else (or without the extension), the buttons press keys:

| Button     | Key sent          |
|------------|-------------------|
| OK         | Space             |
| ◀ ▶ ▲ ▼    | Arrow keys        |
| Back       | Esc               |
| Display to full screen | Nothing (needs the extension) |
| Vol + / −  | Media volume keys |

To change a key, edit `BUTTON_KEYS` near the top of `server.py`.

## Security

- The 6-digit code is random. It works **once** and is replaced after each successful pairing.
- After 5 wrong guesses, the code is replaced and pairing pauses for 30 seconds.
- A paired phone gets a long random key. The PC stores only a hash of that key, in `~/.pc_remote_devices.json`.
- The **Forget all phones** button unpairs every phone right away.
- The remote can only press the keys above. It can't type text or run anything.
- Only the extension on this PC can connect to the extension channel; other devices and websites are refused.
- Traffic is plain HTTP on your home network. That's fine on your own Wi-Fi, but don't run this on public or shared Wi-Fi.

## Troubleshooting

- **Phone can't open the page:** check that both devices are on the same Wi-Fi, and allow Python through the firewall. Some guest or mesh networks block devices from reaching each other.
- **Buttons do nothing:** click on the browser or video window on the PC so it has focus.
- **No orange highlight on YouTube / Crunchyroll:** check the PC Remote window says *TV navigation on in …* for that browser. If not, reload the extension on the extensions page, then reload the page.
- **Changed the port?** Also change `8765` at the top of `extension/background.js`, then reload the extension.
- **macOS:** allow your Terminal app under System Settings → Privacy & Security → **Accessibility**, so it can press keys.
- **Linux:** this needs an X11 session. Wayland blocks programs from pressing keys.
- **Port already in use:** run `python server.py --port 9000`.
