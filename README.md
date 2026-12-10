# Kanvas

Kanvas is a card board for small teams that would rather run their own. Put it on a machine in your tailnet and Tailscale signs everyone in, so each card records who added it, who edited it, and who moved it. Or unzip it onto a USB drive: it carries its own copy of Node and starts with a double-click on Windows, macOS, or Linux.

Cards have labels, a checklist, a priority, start and due dates, an assignee, and a cover color. Changes show up in every open tab as they happen. Deleted cards, lists, and boards go to a trash you can restore from, and a board can only be deleted after you type its name. Everything lives in one JSON file that you back up by copying it.

## What it does

- Boards, each with lists you can rename, recolor (7 colors), reorder, and delete.
- Cards with a title, notes in Markdown (links, lists, headings, code, pictures), labels, a checklist, priority (low to urgent), start and due dates, an assignee, and a cover color. Past-due cards are marked "Overdue".
- Add a card in one line, or press "Add details" to fill everything in before it lands on the board.
- Labels belong to a board: make them from any card, pick a color, and delete them under "Edit labels".
- Drag cards between lists with a mouse. On a phone or keyboard, open a card and pick its list and position.
- Filter a board by text, label, person, or due date. Press `/` to jump to the filter.
- Live: changes from anyone appear in every open tab as they happen. If two people edit the same card, each keeps the fields they changed.
- Who did what: through `tailscale serve`, each change records the person's Tailscale login.
- A trash for deleted cards, lists, and boards, so nothing is gone until someone deletes it forever.
- Light and dark themes, following your system until you pick one.

Data is a single JSON file (`data/board.json`), written atomically. Back it up by copying it.

## Download

Every release on the Releases page has two kinds of download:

| You want to… | Download | Then |
| --- | --- | --- |
| Run it on your own computer or from a USB drive, nothing to install | `kanvas-<version>-portable-<system>.zip` for Windows, macOS (Apple silicon or Intel), or Linux (x64 or ARM) | Unzip it anywhere and double-click the launcher inside. See [Portable](#portable-run-it-from-a-usb-drive-or-any-folder). |
| Host it on a server for your team | `kanvas-<version>-selfhost.tar.gz` (or `.zip`) | Run it with [Docker](#self-host-with-docker-and-tailscale), [systemd](#self-host-on-a-linux-server-with-systemd), or [plain Node](#run-it-directly-with-node). |

`SHA256SUMS.txt` lists a checksum for each file. Check a download with `sha256sum -c SHA256SUMS.txt --ignore-missing` (on macOS, `shasum -a 256 -c`).

## Portable: run it from a USB drive or any folder

The portable zips carry their own copy of Node, so the computer needs nothing installed. To put Kanvas on a USB drive, unzip one there, or build a single folder that works on every kind of computer:

```bash
node scripts/build-usb.mjs --out /path/to/your/usb/Kanvas
```

That downloads the newest Node LTS for Windows (x64), macOS (Apple silicon and Intel), and Linux (x64 and ARM) from nodejs.org, checks each against its published SHA-256 sum, and lays out:

```
Kanvas/
  Start Kanvas (Windows).bat
  Start Kanvas (Mac).command
  Start Kanvas (Linux).sh
  README.txt          how to start, stop, and back up
  app/                the program
  runtime/            Node for each platform (about 80 to 120 MB each)
  data/               your boards, created on first run
```

Double-click the launcher for the computer you're on. It starts Kanvas on the first free port from 3000 and opens your browser. Stop it with Ctrl+C and wait for "All changes are saved" before unplugging. Every save is flushed to the drive before it replaces the old file, so pulling the drive mid-save leaves the previous version, not a broken one.

To make it smaller, pick platforms: `--platforms win-x64,darwin-arm64`. To update a drive, run the build again with the same `--out`; it replaces `app/` and `runtime/` and leaves `data/` alone. `--local` skips downloads and copies only the Node you're running, for this kind of computer.

To share a USB copy with your tailnet, start it with `--tailscale` on a computer that has Tailscale installed and signed in. Kanvas runs `tailscale serve` for you, prints the `https://….ts.net` address, and turns it off again when you stop.

On a Mac, a launcher downloaded from the internet is blocked the first time: right-click it, choose **Open**, then **Open** again.

## Self-host with Docker and Tailscale

The app container has no ports of its own. It shares the network of a Tailscale container, so the only way in is `https://kanvas.<your-tailnet>.ts.net` from devices on your tailnet.

1. In the Tailscale admin console, turn on **MagicDNS** and **HTTPS certificates** (DNS page).
2. Create an auth key under **Settings > Keys**.
3. Copy `.env.example` to `.env` and paste the key after `TS_AUTHKEY=`.
4. Start it:

   ```bash
   docker compose up -d --build
   ```

5. Open `https://kanvas.<your-tailnet>.ts.net`. The first visit can take a few seconds while Tailscale gets the certificate.

To use a different machine name, change `hostname:` in `docker-compose.yml`.

Each release also publishes a ready-built image for x64 and ARM at `ghcr.io/<owner>/kanvas`. To use it instead of building, replace `build: .` in `docker-compose.yml` with `image: ghcr.io/<owner>/kanvas:latest`.

## Self-host on a Linux server with systemd

The self-host download includes `deploy/kanvas.service`. It runs Kanvas as a locked-down throwaway user, restarts it if it stops, and keeps boards in `/var/lib/kanvas`. Needs Node 20 or newer installed on the server.

```bash
tar -xzf kanvas-<version>-selfhost.tar.gz
sudo mv kanvas-<version> /opt/kanvas
sudo cp /opt/kanvas/deploy/kanvas.service /etc/systemd/system/
sudo systemctl enable --now kanvas
sudo tailscale serve --bg 3000
```

`tailscale serve --bg` survives reboots, so this is a one-time setup. If `which node` isn't `/usr/bin/node`, change `ExecStart` in the service file first. Logs: `journalctl -u kanvas`. To update, replace `/opt/kanvas` with the new release and run `sudo systemctl restart kanvas`; boards in `/var/lib/kanvas` are untouched.

## Run it directly with Node

Needs Node 20 or newer.

```bash
npm start                       # http://127.0.0.1:3000, or the next free port
npm start -- --open --tailscale # also open the browser and share it on your tailnet
```

`--tailscale` runs `tailscale serve --bg <port>` for you. To manage it yourself instead, run `tailscale serve --bg 3000`; `tailscale serve status` shows the address. Opening the local address on the machine itself also works; those changes are recorded without a name.

## Settings

| Variable or flag | Default | What it does |
| --- | --- | --- |
| `PORT` | first free from 3000 | Port to listen on. If set and taken, Kanvas says so and stops |
| `HOST` | `127.0.0.1` | Address to listen on. Leave it on loopback when using Tailscale |
| `DATA_DIR` | `./data` | Where `board.json` lives |
| `ALLOWED_HOSTS` | none | Extra names Kanvas answers to, separated by commas, for when you put it behind your own domain |
| `FILES_DIR` | `files` inside the data folder, if it exists | A folder of pictures that notes can show. Kanvas only reads from it |
| `IMAGE_HOSTS` | none | Other servers notes may show pictures from, separated by commas, such as `photos.example.com` or `*.example.com` |
| `TRUST_TAILSCALE_HEADERS` | `true` | Set to `false` to ignore Tailscale identity |
| `--open` or `OPEN_BROWSER=1` | off | Open the board in the default browser on start |
| `--tailscale` or `TAILSCALE_SERVE=1` | off | Share it on your tailnet with `tailscale serve` while it runs |

## How sign-in works

`tailscale serve` forwards each request from loopback and adds `Tailscale-User-Login` and `Tailscale-User-Name` headers for the person on the other end. Kanvas reads those headers only on loopback connections, so someone who reaches the port another way can't pretend to be someone else. Requests from tagged devices (servers, not people) carry no identity and show as "someone off Tailscale".

Kanvas only answers requests addressed to `localhost`, an IP address, or a `.ts.net` name, so a web page can't point its own domain at your machine and reach the board through your browser. If you serve it under another name, list that name in `ALLOWED_HOSTS`.

Everyone on the tailnet who can reach the machine can edit every board. To limit who can open it, use a Tailscale access rule (ACL or grant) for the `kanvas` machine.

## Pictures in notes

Kanvas doesn't store pictures. A note points at one with `![description](address)`, and the picture lives in one of two places you control:

- **A folder on the machine running Kanvas.** Make a folder called `files` inside the data folder (or set `FILES_DIR` to any folder), put pictures in it, and write `![Draft](/files/draft.png)`. Subfolders work, and so do names with spaces or brackets, such as `![Draft](/files/draft (1).png)`. Kanvas only reads from this folder and serves PNG, JPEG, GIF, and WebP files, nothing else. Restart Kanvas after creating the folder.
- **Another server.** List its host in `IMAGE_HOSTS`, for example `IMAGE_HOSTS=photos.example.com`, and write `![Draft](https://photos.example.com/draft.png)`. Opening a card with such a picture contacts that server, which is why none are allowed until you list them. Hosts are `https` unless you write `http://` in front, and a board opened over `https` won't load `http` pictures.

A picture from anywhere else shows as a link. If a picture is moved or deleted, the note shows its description and address instead. To back up pictures in the `files` folder, copy the whole data folder.

With Docker, put pictures in the `kanvas-data` volume under `files`, or mount a folder there. With the systemd service, use `/var/lib/kanvas/files`; the service can't read folders under `/home`.

## Trash

Deleting a card, list, or board moves it to the **Trash** (top bar), along with everything in it. From there anyone can:

- **Restore** it to where it was. A card whose list is gone goes to the board's first list; a card or list whose board is still in the trash asks you to restore the board first.
- **Delete forever**, one item at a time or with **Empty trash**. Both ask first, and this is the only way anything is truly deleted.

Deleting a board also asks you to type its name first, and the server refuses the delete without it.

The trash lives in `data/board.json` with everything else and is kept until someone empties it.

## Not included

Comments, uploading files through the browser, per-board permissions, and undo for edits.

## How it's built

One Node file (`server.js`) with no dependencies, and a plain HTML, CSS, and JavaScript front end in `public/`. The server keeps the whole state in memory, applies one change at a time from `POST /api/op`, writes `data/board.json`, and pushes the new state to every open tab over server-sent events (`/api/events`). There's no build step: edit a file and restart.

## Making a release

1. Bump `version` in `package.json`.
2. Tag it and push the tag: `git tag v1.2.0 && git push origin v1.2.0`.

The release workflow (`.github/workflows/release.yml`) builds every portable zip, the self-host packages, and `SHA256SUMS.txt`, then attaches them to a GitHub release for that tag. To build the same files locally, run `node scripts/release.mjs`; they land in `dist/release/`.

## Contributing

Issues and pull requests are welcome. Please keep it dependency-free and small enough to read in one sitting. Before opening a pull request, run it, try your change in a light and a dark theme and at phone width, and check that it still works by keyboard alone.

## License

MIT. See [LICENSE](LICENSE).
