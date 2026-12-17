(() => {
  'use strict';
  const IMAGE = /\.(?:a?png|jpe?g|gif|webp|bmp|avif|svg|ico)$/i;
  const AUDIO = /\.(?:mp3|wav|ogg|oga|opus|m4a|aac|flac)$/i;
  const VIDEO = /\.(?:mp4|m4v|webm|mov|ogv)$/i;
  const PATH_START = /^(?:[a-zA-Z]:[\\/]|[\\/]|\.\.?[\\/]|[\w.-]+[\\/])/;
  const KNOWN_FILE = /(?:^|[\\/])(?:\.[\w.-]+|Makefile|GNUmakefile|Dockerfile|Containerfile|Justfile|Jenkinsfile|Vagrantfile|Gemfile|Rakefile|Brewfile|Procfile|Caddyfile|LICENSE|LICENCE|README|CHANGELOG|AUTHORS|NOTICE|COPYING|BUILD|WORKSPACE|CODEOWNERS)$/i;
  const MAX_RESULT_LINES = 400;

  function pathIn(command: unknown): string | null {
    const text = String(command || '').trim().replace(/^["']|["']$/g, '');
    if (!text || text.includes('\n') || /^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return null;
    if (/^[^\s"]+$/.test(text) || PATH_START.test(text)) return text.length < 520 ? text : null;
    return null;
  }

  function cardTarget(kind: string, command: unknown): ClankerToolTarget | null {
    let text = String(command || '').trim();
    if (kind === 'move' && text.includes(' → ')) {
      text = text.split(' → ').pop().trim();
    }
    const url = text.match(/^https?:\/\/[^\s"']+/i);
    if (url && (kind === 'web' || kind === 'other' || kind === 'read' || text === url[0])) return { type: 'url', value: url[0] };
    const file = pathIn(text);
    if (!file) return null;
    if (IMAGE.test(file)) return { type: 'image', value: file };
    if (AUDIO.test(file)) return { type: 'audio', value: file };
    if (VIDEO.test(file)) return { type: 'video', value: file };
    if ((kind === 'read' || kind === 'edit' || kind === 'delete' || kind === 'move' || kind === 'lsp') && (/[\\/]|\.[A-Za-z0-9_+-]{1,16}$/.test(file) || KNOWN_FILE.test(file))) return { type: 'file', value: file };
    return null;
  }

  function lineTarget(line: unknown): ClankerToolTarget | null {
    const raw = String(line || '').trim();
    if (!raw || raw.length > 520 || /[*?"<>|]/.test(raw)) return null;
    const match = raw.match(/^((?:[a-zA-Z]:)?[^\s:*?"<>|]+\.[A-Za-z0-9_+-]{1,16})(?::(\d+))?(?::|$)/)
      || raw.match(/^((?:[a-zA-Z]:[\\/]|[\\/])[^:*?"<>|\r\n]+?\.[A-Za-z0-9_+-]{1,16})(?::(\d+))?(?::|$)/)
      || raw.match(/^((?:[a-zA-Z]:[\\/]|[\\/]|\.\.?[\\/]|[\w .@-]+[\\/])*?(?:\.[\w.-]+|Makefile|GNUmakefile|Dockerfile|Containerfile|Justfile|Jenkinsfile|Vagrantfile|Gemfile|Rakefile|Brewfile|Procfile|Caddyfile|LICENSE|LICENCE|README|CHANGELOG|BUILD|WORKSPACE))(?::(\d+))?(?::|$)/i);
    if (!match) return null;
    const file = match[1].trim();
    if (IMAGE.test(file)) return { type: 'image', value: file };
    if (AUDIO.test(file)) return { type: 'audio', value: file };
    if (VIDEO.test(file)) return { type: 'video', value: file };
    return { type: 'file', value: file, line: match[2] ? Number(match[2]) : undefined };
  }

  function resultTargets(text: unknown): Array<ClankerToolTarget | null> {
    return String(text || '').split('\n').slice(0, MAX_RESULT_LINES).map(lineTarget);
  }

  const api: ClankerToolTargetsApi = { cardTarget, lineTarget, resultTargets, MAX_RESULT_LINES };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.toolTargets = api;
})();
