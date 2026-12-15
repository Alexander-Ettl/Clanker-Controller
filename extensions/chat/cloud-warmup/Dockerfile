FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git && rm -rf /var/lib/apt/lists/*
ARG CODEX_VERSION
RUN test -n "$CODEX_VERSION" && npm install -g "@openai/codex@$CODEX_VERSION"
WORKDIR /app
COPY cloud-warmup-plan.ts ./lib/cloud-warmup-plan.ts
COPY runner.ts ./cloud-warmup/runner.ts
USER node
CMD ["node", "cloud-warmup/runner.ts"]
