# Smart Home Dashboard

Control WiZ lights and a Tuya plug and monitor electricity use from a browser on your home network.

## Run with Docker

Use Docker with Linux containers on a computer that can reach your devices. Compose mounts `config/config.json` read-only and stores energy history in the project's `data/` folder.

If you already run the Python server, stop it first. Its existing settings and history are ready to use. On a fresh checkout, create `data/`, copy `config/config.example.json` to `config/config.json`, and enter your device settings.

To build from this checkout and start the dashboard, run the following from the project folder.

```sh
docker compose up -d --build
```

Open [the dashboard](http://localhost:9001) on that computer. On a phone connected to the same Wi-Fi, open the computer's LAN address on port `9001`.

Compose accepts these optional settings in a `.env` file in the project folder.

| Setting | When to set it |
| --- | --- |
| `SMARTHOME_PORT` | Sets the container side of the port mapping. If your device config uses a custom server port, enter that number here. The default is `8080`. |
| `TZ` | Set your IANA time zone for daily and hourly energy totals. The default is `Asia/Kolkata`. |
| `SMARTHOME_USER` | On Linux, set this to the numeric `UID:GID` that can read the config and write to `data/` if it differs from `1000:1000`. |

## Publish to Docker Hub

1. Create a `smart-home-dashboard` repository under your Docker Hub username with your preferred visibility. Create a personal access token with **Read & Write** permission. [Docker Hub token guide](https://docs.docker.com/security/access-tokens/personal-access-tokens/)
2. In the GitHub repository's **Settings → Secrets and variables → Actions**, add `DOCKERHUB_USERNAME` as a repository **variable** and `DOCKERHUB_TOKEN` as a repository **secret**.
3. Push to `main`. The **Publish to Docker Hub** workflow starts the dashboard, checks its API and saved history, then publishes Linux AMD64 and ARM64 images under `<dockerhub-username>/smart-home-dashboard` with the `latest` and `sha-<commit>` tags.

To run the published image, set `SMARTHOME_IMAGE=your-dockerhub-username/smart-home-dashboard:latest` in the project's `.env` file, substituting your username. The same config and history mounts apply.

```sh
docker compose up -d --no-build --pull always
```
