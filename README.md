# Smart Home Dashboard

Control WiZ lights, a Voltas Intelligence AC, and Tuya smart sockets (PC Socket and Geyser Socket), and monitor electricity use from a browser on your home network.

## Run with Docker

Use Docker with Linux containers on a computer that can reach your devices. Compose mounts `config/config.json` read-only and stores energy history in the project's `data/` folder.

If you already run the Python server, stop it first. Its existing settings and history are ready to use. On a fresh checkout, create `data/`, copy `config/config.example.json` to `config/config.json`, and enter your device settings.

With internet access, the `tuya_cloud` region, API key and API secret, and a linked device ID for each plug or meter, the dashboard imports the available reports from the previous seven days at startup. The Tuya project must have device log access. Each device imports in the background and resumes from its last completed day. An empty data directory works. Keep it writable and persistent to retain records beyond Tuya's log window.

To build from this checkout and start the dashboard, run the following from the project folder.

```sh
docker compose up -d --build
```

Open [the dashboard](http://localhost:9001) on that computer. On a phone connected to the same Wi-Fi, open the computer's LAN address on port `9001`.

Compose sets `restart: always` when it creates the container. For an existing container started from the image, run `docker update --restart=always CONTAINER_NAME` on the Docker host. Check the policy with `docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' CONTAINER_NAME`. [Docker restart policies](https://docs.docker.com/engine/containers/start-containers-automatically/)

Compose accepts these optional settings in a `.env` file in the project folder.

| Setting | When to set it |
| --- | --- |
| `SMARTHOME_PORT` | Sets the container side of the port mapping. If your device config uses a custom server port, enter that number here. The default is `8080`. |
| `TZ` | Set your IANA time zone for daily and hourly energy totals. The default is `Asia/Kolkata`. |
| `SMARTHOME_USER` | On Linux, set this to the numeric `UID:GID` that can read the config and write to `data/` if it differs from `1000:1000`. |

## Run locally with Python

Create a `.venv` virtual environment and install the merged dependencies (`tinytuya`, `requests`, and `awsiotsdk`) from `backend/requirements.txt`:

```sh
python -m venv .venv
```

On Windows:

```powershell
.venv\Scripts\python.exe -m pip install -r backend/requirements.txt
```

On Linux or macOS:

```sh
.venv/bin/python -m pip install -r backend/requirements.txt
```

Copy `config/config.example.json` to `config/config.json` and fill in your WiZ lights, Tuya sockets/meter, and optional `ac` (Voltas Intelligence AC) settings. Start the dashboard with `start_server.bat` on Windows (which automatically uses `.venv\Scripts\python.exe` when present) or run:

```sh
.venv/bin/python server.py
```

## Publish to Docker Hub

1. Create a `smart-home-dashboard` repository under your Docker Hub username with your preferred visibility. Create a personal access token with **Read & Write** permission. [Docker Hub token guide](https://docs.docker.com/security/access-tokens/personal-access-tokens/)
2. In the GitHub repository's **Settings → Secrets and variables → Actions**, add `DOCKERHUB_USERNAME` as a repository **variable** and `DOCKERHUB_TOKEN` as a repository **secret**.
3. Push to `main`. The **Publish to Docker Hub** workflow starts the dashboard, checks its API and saved history, then publishes Linux AMD64 and ARM64 images under `<dockerhub-username>/smart-home-dashboard` with the `latest` and `sha-<commit>` tags.

To run the published image on another PC, put `compose.yaml`, your private `config/config.json`, and a writable `data/` directory in the same layout as the project. Set `SMARTHOME_IMAGE=your-dockerhub-username/smart-home-dashboard:latest` in a `.env` file next to `compose.yaml`, substituting your Docker Hub username. Start the service from that folder.

```sh
docker compose up -d --no-build --pull always
```

## Windows System Tray

To control SmartHome directly from the bottom-right taskbar (beside Quick Settings) without opening a browser tab:

### Install & launch (recommended)

Double-click **[SmartHome Dashboard.exe](SmartHome%20Dashboard.exe)** in the project root folder.

When opened, it automatically:
- Copies itself and the tray script to `C:\ProgramData\SmartHome Dashboard`
- Registers **SmartHome Dashboard** with its icon in Windows startup (`HKCU\Software\Microsoft\Windows\CurrentVersion\Run`)
- Cleans up legacy install folders (`C:\SmartHomeTray` or old `%LOCALAPPDATA%\SmartHome*` directories)
- Starts the system tray icon immediately

To rebuild `SmartHome Dashboard.exe` after modifying `tray/smarthome_tray.ps1`:

```powershell
powershell -ExecutionPolicy Bypass -File tray\build_tray.ps1
```

### Using the tray icon

1. Click the `^` overflow arrow in the bottom-right taskbar and drag the yellow **SmartHome** house icon onto the visible taskbar next to your Wi-Fi/speaker icons.
2. **Left-click** the icon to open the live SmartHome flyout with pill **On/Off toggles**, **light brightness sliders**, **Voltas AC controls** (On/Off, 16–30 °C temperature knob, and tonnage adjustment), live wattage/status updates every 2 seconds, and an **Open** button for the full app window.
3. **Right-click** the icon to open the full window or exit the tray app.
4. **Geyser reminders**: When **Geyser Socket** turns ON, the tray app shows a Windows notification right away and repeats every 5 minutes until it is turned OFF (clicking the notification opens the tray flyout).

## Geyser Push Notifications (Phone + Windows)

- **Windows PC**: Handled automatically by the tray app every 15 seconds with no extra setup.
- **Phone (ntfy or Telegram)**: Runs 24/7 inside the backend (`backend/notifications.py`). Add a `"notifications"` section in `config/config.json` (see `config/config.example.json`):
  - **ntfy**: Install the free ntfy app on iOS/Android, subscribe to a private topic name, and set `"ntfy_topic": "your-private-topic"`.
  - **Telegram**: Set `"telegram_bot_token"` and `"telegram_chat_id"`.
  - **Repeat interval**: Defaults to `"repeat_minutes": 5` while the geyser remains ON (`"geyser_plug": "Geyser Socket"`).
