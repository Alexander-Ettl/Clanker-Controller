'use strict';

const { fold, words } = require('../webview-src/scripts/prose-mask.ts');

// Curated modern AI, software, web, platform, hardware, everyday tech, and bilingual EN/DE
// developer vocabulary that older general-prose Hunspell dictionaries omit.
// Kept in one flat, zero-dependency module used by spell-checking, suggestion ranking,
// and the Hunspell worker.
const RAW_GROUPS = [
  // AI, LLMs, agents, and voice/ML
  [
    'ChatGPT', 'OpenAI', 'Anthropic', 'Claude', 'Sonnet', 'Opus', 'Haiku', 'Codex', 'Gemini',
    'Antigravity', 'DeepMind', 'DeepSeek', 'Perplexity', 'Llama', 'Mistral', 'Mixtral', 'Qwen',
    'Grok', 'xAI', 'Copilot', 'Midjourney', 'ElevenLabs', 'Whisper', 'HuggingFace', 'LangChain',
    'LangGraph', 'LlamaIndex', 'Ollama', 'vLLM', 'LMStudio', 'OpenRouter', 'Groq', 'Cerebras',
    'Together', 'Replicate', 'Runway', 'Sora', 'Cursor', 'Windsurf', 'Aider', 'Cline', 'OpenCode',
    'Clanker', 'Visor', 'Silero', 'Parakeet', 'Sherpa', 'Subagent', 'Subagents', 'Multiagent',
    'Prompting', 'Tokenize', 'Tokenized', 'Tokenizer', 'Tokenizers', 'Embeddings', 'Embedding',
    'Finetune', 'Finetuned', 'Finetuning', 'Hallucinate', 'Hallucinated', 'Hallucinating',
    'Hallucination', 'Hallucinations', 'Multimodal', 'Agentic', 'Guardrail', 'Guardrails',
    'Worktree', 'Worktrees', 'Rerank', 'Reranker', 'Reranking', 'Chunking', 'Quantize',
    'Quantized', 'Quantization', 'Inference', 'Benchmarks', 'Benchmarking', 'Evals',
    'LLM', 'LLMs', 'GPT', 'GPTs', 'RAG', 'MCP', 'ACP', 'LoRA', 'ONNX', 'GGUF', 'CUDA', 'ROCm',
    'VRAM', 'TTS', 'STT', 'VAD', 'OCR', 'NLP', 'AGI', 'RLHF',
  ],
  // Languages, runtimes, build tools, and ecosystems
  [
    'JavaScript', 'TypeScript', 'Python', 'Rust', 'Golang', 'Kotlin', 'Swift', 'Dart', 'Elixir',
    'Clojure', 'Haskell', 'OCaml', 'Scala', 'Zig', 'WebAssembly', 'Wasm', 'NodeJS', 'Deno', 'Bun',
    'npm', 'npx', 'pnpm', 'Yarn', 'Cargo', 'Rustup', 'Clippy', 'Rustfmt', 'Rustc', 'PyPI', 'pip',
    'Conda', 'Venv', 'Virtualenv', 'Poetry', 'Pytest', 'Ruff', 'Mypy', 'CMake', 'Ninja', 'LLVM',
    'Clang', 'GCC', 'MSVC', 'Gradle', 'Maven', 'ESLint', 'Prettier', 'Biome', 'Oxlint', 'Vite',
    'Vitest', 'Webpack', 'Rollup', 'Rolldown', 'esbuild', 'Turbopack', 'Turborepo', 'Babel', 'SWC',
    'Shiki', 'KaTeX', 'MathJax', 'Mermaid', 'Regex', 'RegExp', 'Async', 'Await', 'Enum', 'Enums',
    'Struct', 'Structs', 'Tuple', 'Tuples', 'Trait', 'Traits', 'Mutex', 'RwLock', 'Tokio', 'Serde',
    'Rusqlite', 'SQLx', 'Axum', 'Actix', 'Tauri', 'Electron', 'Capacitor', 'Flutter', 'Expo',
    'GraphQL', 'tRPC', 'RESTful', 'OpenAPI', 'Swagger', 'Protobuf', 'gRPC', 'JSONL', 'NDJSON',
    'YAML', 'TOML', 'Markdown', 'MDX', 'LaTeX', 'BibTeX', 'AsciiDoc', 'SimTalk', 'FeatureScript',
  ],
  // Web, UI frameworks, styling, testing, and media formats
  [
    'React', 'Preact', 'Vue', 'Nuxt', 'Svelte', 'SvelteKit', 'Angular', 'SolidJS', 'Qwik', 'Astro',
    'NextJS', 'Remix', 'HTMX', 'AlpineJS', 'Tailwind', 'TailwindCSS', 'PostCSS', 'Sass', 'SCSS',
    'Bootstrap', 'shadcn', 'Radix', 'HeadlessUI', 'Storybook', 'Playwright', 'Puppeteer', 'Cypress',
    'Selenium', 'Jest', 'Mocha', 'Chai', 'Sinon', 'WebSocket', 'WebSockets', 'WebRTC', 'WebGL',
    'WebGPU', 'WebView', 'WebViews', 'WebWorker', 'ServiceWorker', 'IndexedDB', 'LocalStorage',
    'SessionStorage', 'ShadowDOM', 'CustomElements', 'DOM', 'CSS', 'HTML', 'SVG', 'PNG', 'JPEG',
    'JPG', 'WebP', 'AVIF', 'HEIC', 'GIF', 'MP4', 'WebM', 'MKV', 'MOV', 'MP3', 'WAV', 'FLAC', 'OGG',
    'AAC', 'FFmpeg', 'FFprobe', 'PDF', 'DOCX', 'XLSX', 'PPTX', 'CSV', 'TSV', 'JSON', 'XML', 'INI',
    'ASCII', 'Base64', 'UUID', 'ULID', 'JWT', 'OAuth', 'OIDC', 'SAML', 'SSO', 'CORS', 'CSP', 'XSS',
    'CSRF', 'ARIA', 'WCAG', 'BFSG', 'TDDDG', 'GDPR', 'DSGVO',
  ],
  // UI / UX & software engineering terms frequently missing in SCOWL/Hunspell
  [
    'Popover', 'Popovers', 'Tooltip', 'Tooltips', 'Dropdown', 'Dropdowns', 'Combobox', 'Modal',
    'Modals', 'Sidebar', 'Sidebars', 'Toolbar', 'Toolbars', 'Navbar', 'Topbar', 'Bottombar',
    'Statusbar', 'Titlebar', 'Taskbar', 'Menubar', 'Breadcrumb', 'Breadcrumbs', 'Checkbox',
    'Checkboxes', 'Textbox', 'Textarea', 'Textareas', 'Viewport', 'Viewports', 'Breakpoint',
    'Breakpoints', 'Scrollbar', 'Scrollbars', 'Squircle', 'Squircles', 'Glassmorphism', 'Keybind',
    'Keybinds', 'Keybinding', 'Keybindings', 'Hotkey', 'Hotkeys', 'Shortcut', 'Shortcuts',
    'Autosave', 'Autocomplete', 'Autocorrect', 'Autofill', 'Autoformat', 'Autoscroll', 'Automerge',
    'Darkmode', 'Lightmode', 'Fullscreen', 'Widescreen', 'Ultrawide', 'Splitscreen', 'Screensaver',
    'Screenshot', 'Screenshots', 'Screenshotting', 'Screencast', 'Screenshare', 'Livestream',
    'Livestreaming', 'Spellcheck', 'Spellchecker', 'Spellchecking', 'Clickthrough', 'Hoverable',
    'Focusable', 'Clickable', 'Unclickable', 'Draggable', 'Droppable', 'Resizable', 'Scrollable',
    'Zoomable', 'Pannable', 'Croppable', 'Downloadable', 'Uploadable', 'Shareable', 'Exportable',
    'Importable', 'Searchable', 'Filterable', 'Sortable', 'Groupable', 'Pinnable', 'Unpinned',
    'Pinning', 'Unpinning', 'Collapsible', 'Expandable', 'Dismissible', 'Toggleable', 'Configurable',
    'Reversible', 'Undoable', 'Redoable', 'Debuggable', 'Maintainable', 'Testable', 'Reusable',
    'Composable', 'Extensible', 'Pluggable', 'Performant', 'Ergonomic', 'Ergonomics', 'Intuitive',
    'Unintuitive', 'Discoverability', 'Unreadable', 'Unresponsive', 'Unreachable', 'Unverified',
    'Unregistered', 'Unstaged', 'Unmerged', 'Unpushed', 'Uncommitted', 'Unassigned', 'Unselected',
    'Unchecked', 'Unmuted', 'Unmuting', 'Unpaused', 'Unlinked', 'Unmounted', 'Unsubscribe',
    'Unsubscribed', 'Unarchived', 'Unarchiving', 'Reflow', 'Repaint', 'Hydrate', 'Hydrated',
    'Hydration', 'Memoize', 'Memoized', 'Memoization', 'Debounce', 'Debounced', 'Debouncing',
    'Throttle', 'Throttled', 'Throttling', 'Polyfill', 'Polyfills', 'Monorepo', 'Monorepos',
    'Microservice', 'Microservices', 'Serverless', 'Codebase', 'Codebases', 'Lifecycle',
    'Middleware', 'Webhook', 'Webhooks', 'Endpoint', 'Endpoints', 'Payload', 'Payloads', 'Backoff',
    'Idempotent', 'Idempotency', 'Deterministic', 'Nondeterministic', 'Serializable',
    'Serialization', 'Deserialization', 'Deserialize', 'Deserialized', 'Refactor', 'Refactored',
    'Refactoring', 'Linter', 'Linters', 'Linting', 'Formatter', 'Formatters', 'Transpile',
    'Transpiled', 'Transpiler', 'Bundler', 'Bundlers', 'Minifier', 'Minified', 'Minifying',
    'Sourcemap', 'Sourcemaps', 'Changelog', 'Changelogs', 'Lockfile', 'Lockfiles', 'Dotfile',
    'Dotfiles', 'Readme', 'Readmes', 'Todo', 'Todos', 'Submodule', 'Submodules', 'Rebase',
    'Rebased', 'Rebasing', 'Stashed', 'Untracked', 'Upstream', 'Downstream', 'Hotfix', 'Hotfixes',
    'Bugfix', 'Bugfixes', 'Rollout', 'Rollouts', 'Rollback', 'Rollbacks', 'Canary', 'Telemetry',
    'Observability', 'Headless', 'Sandboxed', 'Sandboxing', 'Daemon', 'Daemons', 'Sidecar',
    'Sidecars', 'IPC', 'RPC', 'stdio', 'stdin', 'stdout', 'stderr', 'POSIX', 'Syscall', 'Syscalls',
    'Cgroup', 'Cgroups', 'Symlink', 'Symlinks', 'Symlinked', 'Hardlink', 'Filesystem',
    'Filesystems', 'Subdirectory', 'Subdirectories', 'Subfolder', 'Subfolders', 'Multiline',
    'Singleline', 'Inline', 'Offline', 'Online', 'Realtime', 'Sync', 'Synced', 'Syncing',
    'Unsynced', 'Resync', 'Cache', 'Cached', 'Caching', 'Uncached', 'Preload', 'Preloaded',
    'Preloading', 'Prefetch', 'Prefetched', 'Lazyload', 'Watchdog', 'Heartbeat', 'Keepalive',
    'Timeout', 'Timeouts', 'Retryable', 'Fallback', 'Fallbacks', 'Failover', 'Uptime', 'Downtime',
    'Outage', 'Outages', 'Ratelimit', 'Quota', 'Quotas', 'Paywall', 'Paywalled', 'Freemium',
    'Onboarding', 'Offboarding', 'Workflow', 'Workflows', 'Playbook', 'Playbooks', 'Checklist',
    'Checklists', 'Roadmap', 'Roadmaps', 'Backlog', 'Deliverable', 'Deliverables', 'Takeaway',
    'Takeaways', 'Actionable', 'Frontend', 'Backend', 'Fullstack', 'DevOps', 'DevSecOps', 'MLOps',
    'GitOps', 'Sysadmin', 'Standalone', 'Workaround', 'Workarounds', 'Tradeoff', 'Tradeoffs',
    'Setup', 'Setups', 'Teardown', 'Cleanup', 'Cleanups', 'Handoff', 'Handoffs', 'Followup',
    'Followups', 'Standup', 'Standups', 'Walkthrough', 'Walkthroughs', 'Runbook', 'Runbooks',
    'Quickstart', 'Cheatsheet', 'Cheatsheets', 'Boilerplate', 'Scaffolding', 'Scaffold',
    'Scaffolded', 'Dogfood', 'Dogfooding', 'Shippable', 'Unshipped', 'Blocker', 'Blockers',
    'Nitpick', 'Nitpicks', 'Techstack', 'Username', 'Usernames', 'Passwordless', 'Login', 'Logins',
    'Logout', 'Signup', 'Signups', 'Signin', 'Checkout', 'Checkouts', 'Dashboard', 'Dashboards',
    'Analytics', 'Opensource', 'Selfhosted', 'Appstore', 'Playstore', 'Marketplace', 'Podcast',
    'Podcasts', 'Smartphone', 'Smartphones', 'Smartwatch', 'Touchscreen', 'Trackpad', 'Touchpad',
    'Emoji', 'Emojis', 'Hashtag', 'Hashtags', 'Meme', 'Memes', 'Selfie', 'Selfies',
    'Cryptocurrency', 'Blockchain', 'Bitcoin', 'Ethereum', 'Fintech', 'Startup', 'Startups',
    'Coworking', 'Freelancer', 'Freelancing', 'Crowdfunding', 'Newsletter', 'Newsletters',
    'Clickbait', 'Deepfake', 'Deepfakes', 'Cybersecurity', 'Ransomware', 'Phishing', 'Malware',
    'Passkey', 'Passkeys', 'Biometric', 'Biometrics', 'Geolocation', 'Geofencing', 'Wearable',
    'Wearables', 'Smarthome', 'Rideshare', 'Photorealistic', 'Upscale', 'Upscaled', 'Upscaling',
    'Denoise', 'Denoising', 'Inpainting', 'Outpainting', 'Subreddit', 'Subreddits', 'Playlist',
    'Playlists', 'Audiobook', 'Audiobooks', 'Ebook', 'Ebooks', 'Whitepaper', 'Whitepapers',
    'Upvote', 'Upvoting', 'Downvote', 'Downvoting', 'Repost', 'Reposting', 'Retweet', 'Retweeting',
    'Bookmark', 'Bookmarks', 'Bookmarking', 'Vlog', 'Vlogger', 'Blog', 'Blogger', 'Blogging',
    'SaaS', 'PaaS', 'IaaS', 'B2B', 'B2C', 'MVP', 'KPI', 'KPIs', 'ROI', 'SLA', 'NDA', 'URL', 'URLs',
    'URI', 'URIs', 'CLI', 'CLIs', 'API', 'APIs', 'SDK', 'SDKs', 'IDE', 'IDEs', 'GUI', 'TUI', 'PR',
    'PRs', 'CI', 'CD', 'VCS', 'SSH', 'TLS', 'SSL', 'DNS', 'TCP', 'UDP', 'HTTP', 'HTTPS', 'VPN',
    'LAN', 'WAN', 'NAT', 'VPS', 'CDN', 'VSIX', 'OpenVSX',
  ],
  // Cloud, databases, infra, OS, desktop, CAD & hardware
  [
    'AWS', 'Azure', 'GCP', 'Cloudflare', 'Cloudflared', 'Wrangler', 'Vercel', 'Netlify', 'Railway',
    'Heroku', 'DigitalOcean', 'Hetzner', 'Supabase', 'Firebase', 'PlanetScale', 'Neon', 'Turso',
    'Upstash', 'Stripe', 'Twilio', 'Resend', 'PostHog', 'Sentry', 'Datadog', 'Grafana',
    'Prometheus', 'Docker', 'Dockerfile', 'Podman', 'Kubernetes', 'Helm', 'Terraform', 'Ansible',
    'Nginx', 'Caddy', 'Traefik', 'Tailscale', 'WireGuard', 'OpenVPN', 'PostgreSQL', 'Postgres',
    'MySQL', 'MariaDB', 'SQLite', 'Redis', 'Valkey', 'MongoDB', 'DynamoDB', 'ClickHouse', 'DuckDB',
    'Elasticsearch', 'Meilisearch', 'Prisma', 'Drizzle', 'Linux', 'Ubuntu', 'Kubuntu', 'Debian',
    'Fedora', 'NixOS', 'ArchLinux', 'macOS', 'iOS', 'iPadOS', 'watchOS', 'tvOS', 'visionOS',
    'Windows', 'PowerShell', 'WSL', 'Bash', 'Zsh', 'Fish', 'Wayland', 'PipeWire', 'PulseAudio',
    'ALSA', 'KDE', 'Plasma', 'GNOME', 'Hyprland', 'Systemd', 'Flatpak', 'AppImage', 'Homebrew',
    'Winget', 'Scoop', 'Chocolatey', 'Unraid', 'Proxmox', 'TrueNAS', 'Synology', 'Raspberry',
    'Arduino', 'KiCad', 'Onshape', 'SolidWorks', 'FreeCAD', 'OpenSCAD', 'Blender', 'CadQuery',
    'SolidCraft', 'Tecnomatix', 'Siemens', 'STEP', 'STL', 'IGES', 'DXF', 'DWG', 'Gerber',
    'Excellon', 'CNC', 'PCB', 'PCBs', 'SMT', 'SMD', 'GPIO', 'UART', 'SPI', 'PWM', 'HDMI',
    'DisplayPort', 'Bluetooth', 'WiFi', 'Ethernet', 'NVMe', 'SSD', 'SSDs', 'RAM', 'GPU', 'GPUs',
    'CPU', 'CPUs', 'iGPU', 'NPU', 'Apple', 'MacBook', 'iPhone', 'iPad', 'AirPods', 'NVIDIA',
    'GeForce', 'AMD', 'Ryzen', 'Radeon', 'Intel', 'Qualcomm', 'Snapdragon',
  ],
  // Everyday modern apps, platforms, developer tools & companies
  [
    'GitHub', 'GitLab', 'Bitbucket', 'Forgejo', 'Gitea', 'Jujutsu', 'Jira', 'Confluence', 'Linear',
    'Notion', 'Obsidian', 'Logseq', 'Figma', 'Framer', 'Canva', 'Miro', 'Excalidraw', 'Slack',
    'Discord', 'Telegram', 'WhatsApp', 'Signal', 'Zoom', 'Google', 'Gmail', 'YouTube', 'Chrome',
    'Chromium', 'Firefox', 'Safari', 'Brave', 'VSCode', 'JetBrains', 'IntelliJ', 'WebStorm',
    'PyCharm', 'Neovim', 'Vim', 'Emacs', 'Zed', 'Sublime', 'Xcode', 'Android', 'Spotify',
    'Netflix', 'Twitch', 'Reddit', 'Twitter', 'Bluesky', 'Mastodon', 'Instagram', 'TikTok',
    'LinkedIn', 'Facebook', 'Meta', 'Amazon', 'Shopify', 'PayPal', 'Klarna', 'Nextcloud',
    'OneDrive', 'Dropbox', 'iCloud', 'Anki', 'Overleaf', 'Raycast', 'Alfred', 'Bitwarden',
    'Proton', 'ProtonMail', 'Fastmail', 'Calendly', 'Loom', 'Descript', 'Audacity', 'OBS', 'VLC',
    'MPV', 'GIMP', 'Inkscape', 'Krita', 'Photoshop', 'Illustrator', 'Premiere', 'DaVinci',
    'Unity', 'Unreal', 'Godot', 'Steam', 'OpenWhispr', 'LanguageTool',
  ],
  // Bilingual German tech/dev loanwords & modern German computing terms
  [
    'gepusht', 'gepullt', 'gemergt', 'gemerged', 'gefixt', 'gefixed', 'geclont', 'gecloned',
    'geforkt', 'geforked', 'gecheckt', 'gedebuggt', 'gerendert', 'gecached', 'gecacht', 'gehostet',
    'gemountet', 'geparst', 'gepatcht', 'gepinnt', 'gepromptet', 'geroutet', 'gescraped',
    'gescrapet', 'gesynced', 'gesynct', 'getaggt', 'getrackt', 'getriggert', 'geupdatet',
    'upgedatet', 'geupgradet', 'upgegradet', 'gedowngradet', 'downgeloadet', 'hochgeladen',
    'runtergeladen', 'eingeloggt', 'ausgeloggt', 'eingecheckt', 'ausgecheckt', 'abgedatet',
    'deployed', 'deployt', 'deployen', 'rebasen', 'gerebased', 'committet', 'committen',
    'debuggen', 'refactoren', 'refactored', 'refactort', 'pushen', 'pullen', 'mergen', 'forken',
    'clonen', 'klonen', 'cachen', 'hosten', 'mounten', 'parsen', 'patchen', 'pinnen', 'prompten',
    'rendern', 'routen', 'scrapen', 'syncen', 'taggen', 'tracken', 'triggern', 'updaten',
    'upgraden', 'downgraden', 'downloaden', 'uploaden', 'einloggen', 'ausloggen', 'einchecken',
    'auschecken', 'scrollen', 'gescrollt', 'klicken', 'geklickt', 'anklicken', 'angeklickt',
    'rechtsklicken', 'tappen', 'getappt', 'swipen', 'geswiped', 'draggen', 'droppen', 'chatten',
    'gechattet', 'streamen', 'gestreamt', 'booten', 'gebootet', 'rebooten', 'flashen', 'geflasht',
    'linten', 'gelintet', 'mocken', 'gemockt', 'testen', 'getestet', 'builden', 'gebuildet',
    'bundlen', 'gebundelt', 'profilen', 'geprofilet', 'loggen', 'geloggt', 'muten', 'gemutet',
    'unmuten', 'pitchen', 'gepitcht', 'skalieren', 'skaliert', 'Impressum', 'Datenschutz',
    'Umlaute', 'Rechtschreibung', 'Autokorrektur', 'Diktierfunktion', 'Tastenkombination',
    'Tastenkürzel', 'Seitenleiste', 'Zwischenablage', 'Fehlermeldung', 'Speicherplatz',
    'Arbeitsspeicher', 'Benutzeroberfläche', 'Einstellungen', 'Suchleiste', 'Kontextmenü',
    'Vollbildmodus', 'Dunkelmodus', 'Hellmodus',
  ],
];

const TECH_DICTIONARY = (() => {
  const seen = new Set();
  const list = [];
  for (const group of RAW_GROUPS) {
    for (const term of group) {
      const key = fold(term);
      if (!seen.has(key)) {
        seen.add(key);
        list.push(term);
      }
    }
  }
  return Object.freeze(list);
})();

const TECH_FOLDED = new Set(TECH_DICTIONARY.map(term => fold(term)));

/** Splits an English possessive suffix (`'s` / `’s`) while preserving the original quote character. */
function splitPossessive(word) {
  const match = /^(.{2,})([’']s)$/iu.exec(String(word || ''));
  return match ? { stem: match[1], suffix: match[2] } : { stem: String(word || ''), suffix: '' };
}

/** Builds a normalized lookup set from the built-in tech dictionary plus caller-supplied terms. */
function buildAllowedSet(terms = []) {
  const allowed = new Set(TECH_FOLDED);
  for (const term of terms) {
    allowed.add(fold(term));
    for (const token of words(term)) allowed.add(fold(token.word));
  }
  return allowed;
}

/** True when `word` (or its possessive / simple `-s` plural/genitive stem) is in `allowed`. */
function isKnownWord(word, allowed) {
  const folded = fold(word);
  if (allowed.has(folded)) return true;
  const { stem, suffix } = splitPossessive(word);
  if (suffix && allowed.has(fold(stem))) return true;
  if (folded.length >= 4 && folded.endsWith('s') && allowed.has(folded.slice(0, -1))) return true;
  return false;
}

/** Lightweight bilingual EN/DE phonetic key that maps speech-to-text confusions (e.g. Jet ↔ Chat, Clode ↔ Claude). */
function phoneticKey(value) {
  return fold(value)
    .replace(/ä/g, 'a').replace(/ö/g, 'o').replace(/ü/g, 'u').replace(/ß/g, 's')
    .replace(/igh/g, 'i')
    .replace(/(?:au|aw|ou)/g, 'o')
    .replace(/(?:tsch|tch|ch|dj|dg|dge)/g, 'j')
    .replace(/(?:sch|sh)/g, 's')
    .replace(/ph/g, 'f')
    .replace(/th/g, 't')
    .replace(/ck|qu/g, 'k')
    .replace(/c(?=[eiy])/g, 's')
    .replace(/[cq]/g, 'k')
    .replace(/[vw]/g, 'f')
    .replace(/z/g, 's')
    .replace(/x/g, 'ks')
    .replace(/y/g, 'i')
    .replace(/([a-z])\1+/g, '$1')
    .replace(/^([a-z]{3,})e$/, '$1');
}

function consonantKey(pKey) {
  if (!pKey) return '';
  return pKey[0] + pKey.slice(1).replace(/[aeiou]/g, '');
}

/** Optimal String Alignment (Damerau-Levenshtein) distance with an early cutoff. */
function damerauDistance(a, b, max = 4) {
  const m = a.length, n = b.length;
  if (Math.abs(m - n) > max) return max + 1;
  if (a === b) return 0;
  let prev2 = new Array(n + 1).fill(0);
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  let curr = new Array(n + 1).fill(0);
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    let rowMin = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, prev2[j - 2] + 1);
      }
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > max) return max + 1;
    [prev2, prev, curr] = [prev, curr, prev2];
  }
  return prev[n];
}

function commonSuffixLen(a, b) {
  let k = 0;
  const lim = Math.min(a.length, b.length);
  while (k < lim && a[a.length - 1 - k] === b[b.length - 1 - k]) k++;
  return k;
}

function commonPrefixLen(a, b) {
  let k = 0;
  const lim = Math.min(a.length, b.length);
  while (k < lim && a[k] === b[k]) k++;
  return k;
}

function formatCandidate(candidate, originalStem, suffix) {
  let out = candidate;
  // Preserve canonical mixed/upper casing (ChatGPT, GitHub, macOS); capitalize lowercase entries when the input was capitalized.
  if (candidate === candidate.toLowerCase() && /^\p{Lu}/u.test(originalStem)) {
    out = candidate[0].toUpperCase() + candidate.slice(1);
  }
  return suffix ? out + suffix : out;
}

let precomputedPool = null;
function getPrecomputed() {
  if (!precomputedPool) {
    precomputedPool = TECH_DICTIONARY.map(term => {
      const f = fold(term);
      const p = phoneticKey(f);
      return { term, f, p, c: consonantKey(p), boost: 0 };
    });
  }
  return precomputedPool;
}

/**
 * Ranks spelling suggestions from the built-in tech dictionary plus user/project terms.
 * Handles keyboard typos, phonetic dictation slips (e.g. `JetGPT’s` -> `ChatGPT’s`), and possessives.
 */
function suggestFromVocabulary(word, extraTerms = [], { limit = 5 } = {}) {
  const { stem, suffix } = splitPossessive(word);
  const qFold = fold(stem);
  if (qFold.length < 3) return [];
  const qPhon = phoneticKey(qFold);
  const qCons = consonantKey(qPhon);

  const pool = [...getPrecomputed()];
  const seenFold = new Set(TECH_FOLDED);
  for (const raw of extraTerms) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const f = fold(raw.trim());
    if (f.length < 3 || seenFold.has(f)) continue;
    seenFold.add(f);
    const p = phoneticKey(f);
    pool.push({ term: raw.trim(), f, p, c: consonantKey(p), boost: 0.4 });
  }

  const scored = [];
  for (const entry of pool) {
    if (entry.f === qFold) continue;
    const lenDiff = Math.abs(entry.f.length - qFold.length);
    if (lenDiff > 3) continue;

    const rawDist = damerauDistance(qFold, entry.f, 3);
    const pDist = damerauDistance(qPhon, entry.p, 2);
    const cDist = damerauDistance(qCons, entry.c, 2);

    const minLen = Math.min(qFold.length, entry.f.length);
    const sameHead = qPhon[0] === entry.p[0];
    let accepted = false;
    if (minLen <= 4) {
      accepted = rawDist <= 1 || (pDist === 0 && rawDist <= 2);
    } else if (minLen <= 6) {
      accepted = rawDist <= 1
        || (rawDist <= 2 && (pDist === 0 || (sameHead && pDist <= 1 && cDist === 0)))
        || (sameHead && pDist <= 1 && cDist === 0 && lenDiff <= 2);
    } else {
      accepted = rawDist <= 1
        || (rawDist <= 2 && (sameHead || pDist <= 1))
        || (rawDist <= 3 && sameHead && pDist <= 1)
        || (sameHead && pDist <= 1 && cDist <= 1 && lenDiff <= 2);
    }
    if (!accepted) continue;

    const prefix = commonPrefixLen(qFold, entry.f);
    const tail = commonSuffixLen(qFold, entry.f);
    // Lower score is better.
    const score = (rawDist * 1.4) + (pDist * 1.9) + (cDist * 1.3) + (lenDiff * 0.25)
      - Math.min(prefix, 4) * 0.35 - Math.min(tail, 4) * 0.45 - entry.boost;
    scored.push({ text: formatCandidate(entry.term, stem, suffix), score });
  }

  scored.sort((a, b) => a.score - b.score || a.text.length - b.text.length);
  const out = [];
  const emitted = new Set();
  for (const item of scored) {
    const key = fold(item.text);
    if (emitted.has(key)) continue;
    emitted.add(key);
    out.push(item.text);
    if (out.length >= limit) break;
  }
  return out;
}

module.exports = {
  TECH_DICTIONARY,
  TECH_FOLDED,
  splitPossessive,
  buildAllowedSet,
  isKnownWord,
  phoneticKey,
  suggestFromVocabulary,
};
