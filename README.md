# Racky

A small web GUI for documenting a rack: which devices are where, what's on each patch panel, and where every cable goes.

## Run

There is no server or install step. Racky is just static files: open `index.html` in your browser (double-click it).

To reach it from other machines, put the folder on any static host (GitHub Pages, Netlify, any web server).

## Self-host with Docker

```sh
docker compose up -d
```

Then open http://localhost:8080. This serves the app files (`index.html`, `changelog.html`, `app.js`, `style.css`) with nginx. To use another port, change `"8080:80"` in `docker-compose.yml`. The container stores no data, because everything lives in each visitor's browser. To update, replace the files; nginx serves the new ones on the next page load.

## Versions and updates

The version is set in `index.html` (`<meta name="app-version" content="1.0.0">`) and shows in the footer. `index.html` loads each file with the version in its URL (`app.js?v=1.0.0`, `style.css?v=1.0.0`…), so after an update browsers fetch the new files instead of cached ones. Racky stays plain static files: there is no build step and nothing to install.

- **Automatic:** a git pre-commit hook in `.githooks/` (plain shell) bumps the patch version (1.0.0 → 1.0.1) and updates every `?v=` whenever a commit changes app files. Turn it on once per clone with `git config core.hooksPath .githooks`. Commits that only touch the README or Docker files don't bump.
- **By hand:** edit the `app-version` meta tag in `index.html` (e.g. to `1.1.0`) and commit. The hook keeps your number and updates every `?v=` to match.
- New `<script src>` or `<link href>` files in any top-level `.html` page get the `?v=` automatically.
- **Changelog:** `changelog.html` (linked from the version in the footer). Write new changes under its *Unreleased* heading. When a commit changes the version, the hook renames that heading to the version and date. Then add a fresh *Unreleased* section for the next round.

## Where your data lives

Everything is saved automatically in **this browser's local storage**. That means:

- Each browser (and each address you open it from) has its own copy. Opening it in Safari won't show what you entered in Chrome.
- Clearing your browser's site data erases it. Use **Export** now and then to keep a JSON backup.
- To move your data to another browser or machine, **Export** there and **Import** here.

**Export** saves everything in one JSON file: racks, shelves, devices, cables and your custom device models. Built-in models your devices use are listed in it too, for reference. **Import** of a save replaces your racks, devices and cables. For models it adds the ones in the file and keeps any of yours the file doesn't have.

## Features

- **Rack elevation**: visual front view with U numbers. Click an empty `+` slot to add a device there, or drag devices to move them. A green or red ghost shows whether a spot fits.
- **Front and rear views**: switch the rack between **Front**, **Rear** and **Both** (side by side) to plan each face. Seen from the rear, left and right are swapped, as when you stand behind the rack. Each device has a *Mounting*: full depth, which shows on both faces, or half depth on the front or rear rails. A front device and a rear device can share the same U, and a faint outline shows what sits on the other face. Each port is on the front or the rear of its device (set it for all ports in the device dialog, or per port under *Port hardware*). Each view shows only the ports facing you: a server's NICs and power appear on the rear view. A patch panel shows its front cables on the front view and its rear cables on the rear view, numbered right to left from behind. Dragging a half-depth device onto the other face moves it to those rails.
- **Shelves beside the rack**: click **+ Shelf** under the rack to add a free-standing shelf with 1–12 levels. Computers and other gear sit on its levels, drawn as towers left to right with numbered spots. Drag them to change level or order. A device's location reads like "Wire shelf · level 2 · spot 3". You can also pick a shelf as the *Location* in the device dialog.
- **0U / off-rack areas**: side-mounted PDUs, plus wall jacks, desks and APs elsewhere in the building, so cable runs can end outside the rack.
- **Device model library** with real port layouts: Firewalla Gold Plus SFP, Firewalla Gold Plus (each also in the Firewalla Gold Rack Mount: 8 keystones, the Firewalla, 8 more keystones), UniFi Dream Machine SE, UniFi Cloud Key Gen2 Plus, UniFi Cable Internet (UCI) modem, UniFi USW Pro Max 16, plus generic PC towers (1G, 2.5G, onboard + add-in NIC) and 24/48-port patch panels. Pick one in the *Device model* dropdown when adding a device. Rack faceplates show each port group with its connector shape: RJ45, SFP+, coax. Use **Save as model** on any device to add your own gear to the library.
- **Per-port hardware**: name, connector, speed, PoE and role (WAN/LAN). Edit it under *Port hardware* on any port. Cable type is suggested from the connectors, e.g. Coax for the modem and DAC for SFP+ to SFP+.
- **Ports**: per-device port count, name prefix (`eth`, `Gi1/0/`, `Outlet `…) and per-port labels ("Office 101").
- **Patch panels** have a **front** and a **rear** on every port. Path trace follows a connection through any number of panels, for example wall jack → panel rear → panel front → switch.
- **Cables**: label (auto-numbered `C-001`…), type, color, length and notes. Ports already in use are blocked.
- **IP addresses**: give each device an IP or hostname. Type it right in the device panel (Enter to save) or in the device dialog. IPs show on the rack faceplates, shelves and chips. The Devices table can sort by IP (numeric, so `.2` comes before `.10`), and duplicate IPs are flagged.
- **Multiple racks**, with cables that cross between them.
- Device and cable tables with filtering and CSV export, JSON export/import, and undo/redo (Ctrl/Cmd+Z).
- **Keyboard**: select a device and press **Backspace** or **Delete** to remove it. Confirmations come up as dialogs (via the bundled [SweetAlert2](https://sweetalert2.github.io/), in `vendor/`): **Enter** confirms, **Escape** cancels, and Undo brings it back.

## Custom device models (JSON)

Click **Models** in the header to import device models from a JSON file, paste JSON directly, download a template, or export your own models to share. A full Racky export, or a models file picked with the main **Import** button, works too.

A file can be one model, a list of models, or `{ "models": [ ... ] }`:

```json
{
  "models": [
    {
      "vendor": "Synology",
      "model": "DS920+",
      "short": "NAS",
      "type": "storage",
      "height": 1,
      "face": "dark",
      "notes": "4-bay NAS",
      "ports": [
        { "count": 2, "name": "LAN {n}", "kind": "rj45", "speed": "1G" },
        { "name": "eSATA", "kind": "other" }
      ]
    }
  ]
}
```

| Field | Required | Meaning |
| --- | --- | --- |
| `model` | yes | Model name shown in the picker |
| `vendor` | no | Shown before the model name. Default `Custom` |
| `short` | no | Default name for new devices made from it |
| `type` | no | `server`, `desktop` (or `pc`), `switch`, `router`, `modem`, `firewall`, `patch-panel`, `storage` (or `nas`), `pdu`, `ups`, `wall-jack`, `other`… Default `other` |
| `height` | no | Rack units, 1–60. Default 1 |
| `face` | no | `dark` or `silver` faceplate |
| `color`, `notes` | no | `#rrggbb` accent colour; free text |
| `id` | no | Stable id. Re-importing the same id (or the same vendor + model) updates instead of duplicating |
| `ports[]` | no | One entry per port, or `count` identical ports in a row |

Port entries take `name` (`{n}` becomes the port number, which starts at `start` or follows on from the previous ports), `kind` (`rj45`, `sfp`/`sfp+`, `coax`, `console`, `usb`, `hdmi`, `power`, `other`), `speed`, `poe`, `role`, `side` (`front`, the default, or `rear` for ports on the back of the device) and `through` (`true` for a keystone or other pass-through port that has a front and a rear, like a patch panel port). Each entry is its own block on the faceplate unless you set `group` numbers yourself. `rows` sets how many rows of ports that block has.

Models that have mistakes are skipped with a reason. The rest still import.
