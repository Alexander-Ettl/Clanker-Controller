# Clanker Voice Server (Unraid / Docker / Home Server)

Run NVIDIA Parakeet (`parakeet-tdt-0.6b-v3`, 25 European languages, or `parakeet-unified-en-0.6b`) **once** on your Unraid server or always-on PC, and stream live dictation to it from every device (desktop, laptop, phone) with zero per-device model downloads.

## Option 1: Docker Compose (Unraid / Linux)

From the Clanker Controller repo root:

```bash
docker compose -f deploy/voice-server/docker-compose.yml up -d --build
```

- First boot downloads & SHA-256 verifies `sherpa-onnx` + `parakeet-tdt-0.6b-v3` (~672 MB) into `/data`.
- Subsequent restarts boot in ~2 seconds and keep the model permanently warm in RAM (~1.3 GB) for ~100–250 ms live transcription chunks.

### Unraid Docker template values

| Field | Value |
|---|---|
| **Port** | `8378` → `8378` (or bind to your Tailscale IP `100.x.x.x:8378:8378`) |
| **Path `/data`** | `/mnt/user/appdata/clanker-voice` |
| **Env `CLANKER_VOICE_MODEL`** | `parakeet-tdt-0.6b-v3` (or `parakeet-unified-en-0.6b`) |
| **Env `CLANKER_VOICE_TOKEN`** | *(Optional)* Any shared secret; paste into **Settings > Voice > Server > API key** |

## Option 2: Direct Node 22+ (no Docker, e.g. Debian container on Unraid)

```bash
npm run voice:server -- --port 8378 --data-dir /mnt/user/appdata/clanker-voice
```

## Connect every Clanker Controller device

1. Open **Settings > Voice > Transcription engine > Server**.
2. Paste `http://<your-unraid-or-tailscale-ip>:8378/v1` (or just `http://<ip>:8378` — Clanker auto-adds `/v1`).
3. Click **Test connection** (auto-detects `parakeet-tdt-0.6b-v3` and shows latency), then **Save**.
4. Your API key and server URL sync across your devices, and live mode automatically uses fast streaming timing + Clanker's zero-LLM live formatter.
