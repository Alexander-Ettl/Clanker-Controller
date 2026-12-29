# Self-hosted OpenAI-compatible NVIDIA Parakeet voice server for Clanker Controller.
# Zero npm install required — runs directly on Node 22 with native TypeScript stripping,
# downloads & verifies sherpa-onnx + Parakeet on first boot into /data (persistent volume).
#
# Build from the repo root:
#   docker build -f deploy/voice-server/Dockerfile -t clanker-voice-server .
FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates ffmpeg \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY scripts/voice-server.mts ./scripts/voice-server.mts
COPY extensions/chat/lib/local-stt.ts \
     extensions/chat/lib/parakeet.ts \
     extensions/chat/lib/parakeet-worker.ts \
     extensions/chat/lib/paths.ts \
     extensions/chat/lib/vendor-asset-cache.ts \
     extensions/chat/lib/voice-server.ts \
     ./extensions/chat/lib/

ENV CLANKER_VOICE_HOST=0.0.0.0 \
    CLANKER_VOICE_PORT=8378 \
    CLANKER_VOICE_MODEL=parakeet-tdt-0.6b-v3 \
    CLANKER_VOICE_DATA_DIR=/data

VOLUME ["/data"]
EXPOSE 8378

HEALTHCHECK --interval=30s --timeout=5s --start-period=180s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.CLANKER_VOICE_PORT || 8378) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "scripts/voice-server.mts"]
