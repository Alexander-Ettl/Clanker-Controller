/**
 * Chat Settings popup (opened from the launcher's gear). Ordered from daily essentials to advanced tools:
 * Accounts, Models, Auto-Routing, Skills, Knowledge, Appearance, Sidebar, Chats, Sound, Typing, Voice, Usage & Limits, Usage History, Safety & Privacy, Sync, Remote, Developer.
 */
(function () {
  'use strict';

  // Providers are the extension's registry (lib/providers), injected as window.PROVIDERS; this fallback is for a bare page.
  const REGISTRY = window.PROVIDERS || [
    { id: 'claude', name: 'Claude Code', cli: 'claude', company: 'Anthropic' },
    { id: 'codex', name: 'Codex', cli: 'codex', company: 'OpenAI' },
    { id: 'gemini', name: 'Antigravity', accountName: 'Gemini / Antigravity', cli: 'agy', company: 'Google' },
    { id: 'copilot', name: 'GitHub Copilot', cli: 'copilot', company: 'GitHub', optional: true },
    { id: 'grok', name: 'Grok', accountName: 'Grok Build', cli: 'grok', company: 'xAI', optional: true },
  ];
  const CLI_NAMES = Object.fromEntries(REGISTRY.map((provider) => [provider.id, provider.cli]));
  const PROVIDERS = REGISTRY.filter((provider) => !provider.isAcp).map((provider) => provider.id); // built-in CLIs shown under Your CLIs; custom ACP agents live in ACP v1 Agents below

  // Monochrome 3-facet prism for Settings, matching the stroke weight of ICON.* while keeping the Auto triangle silhouette.
  const autoGlyph = () => ICON.autoPrism;
  const svg = (paths) => `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
  const ICON = {
    sidebar: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2.5" width="12" height="11" rx="2.2"/><path d="M10 2.5v11m2-7.5h.2M12 8h.2m-.2 2h.2"/></svg>',
    globe: svg('<circle cx="8" cy="8" r="5.5"/><path d="M2.5 8h11M8 2.5c1.7 1.6 2.5 3.4 2.5 5.5S9.7 11.9 8 13.5M8 2.5C6.3 4.1 5.5 5.9 5.5 8s.8 3.9 2.5 5.5"/>'),
    folder: svg('<path d="M2 5.2A1.7 1.7 0 0 1 3.7 3.5h2.2l1.4 1.6h5A1.7 1.7 0 0 1 14 6.8v4.5a1.7 1.7 0 0 1-1.7 1.7H3.7A1.7 1.7 0 0 1 2 11.3z"/>'),
    openBook: svg('<path d="M8 4.2C6.6 3.1 4.7 2.8 2.5 3.4v9.3c2.2-.6 4.1-.3 5.5.8 1.4-1.1 3.3-1.4 5.5-.8V3.4c-2.2-.6-4.1-.3-5.5.8zM8 4.2v9.3"/>'),
    loop: svg('<path d="M3 7.5V7a2.5 2.5 0 0 1 2.5-2.5H13M10.5 2l2.5 2.5-2.5 2.5M13 8.5V9a2.5 2.5 0 0 1-2.5 2.5H3M5.5 9 3 11.5 5.5 14"/>'),
    clock: svg('<circle cx="8" cy="8" r="5.5"/><path d="M8 5v3.2l2.1 1.3"/>'),
    terminal: svg('<path d="M3 4.5 6.5 8 3 11.5M8 11.5h5"/>'),
    telegram: svg('<path d="M14 2 2 6.8l4.6 2 2 4.6z"/><path d="M6.6 8.8 14 2"/>'),
    tunnel: svg('<path d="M4.5 12.5a3 3 0 0 1-.3-6 4 4 0 0 1 7.6 1 2.6 2.6 0 0 1-.3 5z"/>'),
    refresh: svg('<path d="M13 8a5 5 0 1 1-1.6-3.7M13 2.5v3h-3"/>'),
    server: svg('<rect x="2.5" y="3" width="11" height="4" rx="1.2"/><rect x="2.5" y="9" width="11" height="4" rx="1.2"/><path d="M5 5h.01M5 11h.01"/>'),
    shield: svg('<path d="M8 2.2 3 4.2v4.3c0 3.3 2.1 6.3 5 7.3 2.9-1 5-4 5-7.3V4.2z"/>'),
    chat: svg('<path d="M3 4.2A1.7 1.7 0 0 1 4.7 2.5h6.6A1.7 1.7 0 0 1 13 4.2v5.1A1.7 1.7 0 0 1 11.3 11H6.5L3.6 13.4c-.3.25-.6.05-.6-.35z"/>'),
    note: svg('<path d="M3 4.5h10M3 8h10M3 11.5h6"/>'),
    heart: svg('<path d="M8 13.6S2.2 10.2 2.2 6.3A3.1 3.1 0 0 1 8 4.8a3.1 3.1 0 0 1 5.8 1.5c0 3.9-5.8 7.3-5.8 7.3z"/>'),
    search: svg('<circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/>'),
    star: svg('<path d="m8 2 1.8 3.8 4.2.5-3.1 2.9.8 4.1L8 11.3 4.3 13.3l.8-4.1L2 6.3l4.2-.5z"/>'),
    close: svg('<path d="m4.5 4.5 7 7m0-7-7 7"/>'),
    keyboard: svg('<rect x="1.8" y="4" width="12.4" height="8" rx="1.8"/><path d="M4.5 6.6h.01M6.8 6.6h.01M9.2 6.6h.01M11.5 6.6h.01M5.5 9.4h5"/>'),
    mic: svg('<rect x="6" y="2" width="4" height="7" rx="2"/><path d="M3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2"/>'),
    key: svg('<circle cx="5.5" cy="10.5" r="2.5"/><path d="m7.3 8.7 6.2-6.2M11 5l1.8 1.8M9.5 6.5l1.5 1.5"/>'),
    chart: svg('<path d="M3 13V8M8 13V3M13 13V6"/>'),
    sound: svg('<path d="M3 6.5h2L8 4v8L5 9.5H3zM10.5 6a3 3 0 0 1 0 4M12 4.5a5.5 5.5 0 0 1 0 7"/>'),
    hold: svg('<path d="M8 2.5v6M5.5 6 8 8.5 10.5 6M3.5 11.5h9"/>'),
    trash: svg('<path d="M2.75 4.25h10.5M6.25 4.25V2.75h3.5v1.5M4.25 4.25l.6 8.4a1 1 0 0 0 1 .93h4.3a1 1 0 0 0 1-.93l.6-8.4M6.75 7v4M9.25 7v4"/>'),
    up: svg('<path d="M8 13V3M4 7l4-4 4 4"/>'),
    plug: svg('<path d="M6 2.5v3M10 2.5v3M4.5 5.5h7v2.2a3.5 3.5 0 0 1-7 0zM8 11.2v2.3"/>'),
    sliders: svg('<path d="M3 5h6M12 5h1M3 11h1M7 11h6"/><circle cx="10.5" cy="5" r="1.5"/><circle cx="5.5" cy="11" r="1.5"/>'),
    reset: svg('<path d="M3 8a5 5 0 1 0 1.6-3.7M3 2.8v2.6h2.6"/>'),
    cube: svg('<path d="M8 1.8 13.5 5v6L8 14.2 2.5 11V5zM2.7 5.1 8 8.2l5.3-3.1M8 8.2v6"/>'),
    check: svg('<path d="m3.5 8.5 3 3 6-7"/>'),
    route: svg('<circle cx="4" cy="4" r="1.6"/><circle cx="12" cy="12" r="1.6"/><path d="M5.6 4h3.4a2.5 2.5 0 0 1 0 5H7a2.5 2.5 0 0 0 0 5h3.4"/>'),
    autoPrism: svg('<path d="M3 2 13.6 8 3 14Z"/><path d="M6.55 8 3 2M6.55 8h7.05M6.55 8 3 14" stroke-width="1.15" opacity=".88"/>'),
    bolt: svg('<path d="M9 1.8 3.5 9H8l-1 5.2L12.5 7H8z"/>'),
    ext: svg('<path d="M9 3h4v4M13 3 7.5 8.5M11 9v3.5a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1H7"/>'),
    lock: svg('<rect x="3.5" y="7" width="9" height="6.5" rx="1.6"/><path d="M5.5 7V5.2a2.5 2.5 0 0 1 5 0V7"/>'),
    image: svg('<rect x="2.5" y="3" width="11" height="10" rx="2"/><circle cx="6" cy="6.5" r="1.1"/><path d="m3 12 3.5-3.2 2.5 2.2 1.5-1.4 3 2.4"/>'),
    layers: svg('<path d="m8 2.5 5.5 3L8 8.5l-5.5-3zM2.5 8.2 8 11.2l5.5-3M2.5 10.8 8 13.8l5.5-3"/>'),
    gauge: svg('<path d="M2.5 11.5a5.5 5.5 0 1 1 11 0M8 11 10.5 6.5"/>'),
    chevron: svg('<path d="m4 6 4 4 4-4"/>'),
    down: svg('<path d="M8 3v10M4 9l4 4 4-4"/>'),
    spark: svg('<path d="M8 1.8 9.4 6.6 14.2 8l-4.8 1.4L8 14.2 6.6 9.4 1.8 8l4.8-1.4zM12.6 1.8v2.6M11.3 3.1h2.6"/>'),
    book: svg('<path d="M3.5 3.2h6.3a2 2 0 0 1 2 2v8.1H5.5a2 2 0 0 1-2-2zM3.5 11.3a2 2 0 0 1 2-2h6.3"/>'),
    plus: svg('<path d="M8 3.5v9M3.5 8h9"/>'),
    pencil: svg('<path d="m10.2 3.3 2.5 2.5M3 13l.6-2.8 7-7 2.2 2.2-7 7z"/>'),
    signOut: svg('<path d="M9.5 3.5h2a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 1-1.5 1.5h-2M6.5 5.2 3.7 8l2.8 2.8M3.8 8h6.7"/>'),
    signIn: svg('<path d="M9.5 3.5h2a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 1-1.5 1.5h-2M6.8 5.2 9.6 8l-2.8 2.8M2.8 8h6.7"/>'),
    swap: svg('<path d="M3 5.5h9.5M10 3l2.5 2.5L10 8M13 10.5H3.5M6 8l-2.5 2.5L6 13"/>'),
    copy: svg('<rect x="5.5" y="5.5" width="8" height="8" rx="2"/><path d="M10.5 5.5v-1a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v4a2 2 0 0 0 2 2h1"/>'),
    groq: '<svg viewBox="0 0 33 33" fill="none" class="agent-logo" focusable="false" aria-hidden="true"><path fill="#F43E01" d="M.54.39h32v32h-32z"/><path fill="#fff" d="m18.445 4.406-9.468 13.74 7.341.665-1.69 9.578 9.469-13.74-7.342-.664 1.69-9.579Z"/></svg>',
    cloudflare: '<svg viewBox="0 0 66 30" fill="none" class="agent-logo" focusable="false" aria-hidden="true"><path fill="#ff9910" d="M53.12 13.125c6.997 0 12.668 5.708 12.668 12.75 0 1.255-.18 2.468-.516 3.614a.72.72 0 0 1-.694.511H46.953a.375.375 0 0 1-.348-.51l.337-.882c1.076-2.833 4.146-5.154 6.987-5.29l5.384-.277a.543.543 0 0 0 .514-.544.543.543 0 0 0-.51-.544l-5.056-.299c-2.718-.14-4.046-2.56-3.315-5.081l.842-2.902a.72.72 0 0 1 .646-.527q.34-.02.686-.019"/><path fill="#ff5f08" d="M35.609 0c7.295 0 13.424 5.025 15.157 11.824.073.285.05.586-.054.862l-1.388 3.677c-1.076 2.833-3.842 5.29-6.97 5.29l-24.105.278a.533.533 0 0 0-.525.535c0 .293.234.531.524.535l23.765.316c2.724 0 4.046 2.56 3.316 5.081l-.307 1.061a.75.75 0 0 1-.716.541H.964a.71.71 0 0 1-.718-.646 11 11 0 0 1-.034-.854c0-5.476 4.166-9.973 9.482-10.456a7.2 7.2 0 0 1-.167-1.544c0-3.935 3.17-7.125 7.08-7.125 1.555 0 2.994.506 4.162 1.362C22.849 4.497 28.707 0 35.609 0"/></svg>',
  };

  // A provider's logo (agent-icons.js) for headings and labels; '' for one without.
  const LOGO: Record<string, string> = new Proxy({} as Record<string, string>, { get: (_, agent: string) => window.AGENT_ICONS?.[agent] || '' });
  const CLI_LABELS = Object.fromEntries(REGISTRY.map((provider) => [provider.id, provider.accountName || provider.name]));
  const COMPANIES = Object.fromEntries(REGISTRY.map((provider) => [provider.id, provider.company]));
  function connectionDetails(connection: ClankerProviderConnection = {}) {
    const ready = ['connected', 'ready'].includes(connection.auth);
    return {
      ready,
      tag: !connection.enabled ? 'Not added' : ready ? connection.auth === 'ready' ? 'Ready' : 'Connected' : connection.settingUp ? 'Setting up' : !connection.installed ? 'Not installed' : connection.auth === 'broken' ? 'Broken' : 'Sign in',
      action: connection.settingUp && !ready ? 'Open setup' : !connection.installed ? 'Install & sign in' : connection.auth === 'broken' ? 'Repair & sign in' : ready ? 'Add CLI' : 'Sign in / Sign up',
      description: connection.note || (connection.auth === 'ready' ? 'CLI is ready. Complete Google sign-in if prompted.' : ready ? 'Account connected on this computer.' : ''),
    };
  }
  // A browser sign-in that needs its code pasted (CliAccounts.pasteSignIn): the field sits on the provider's own card, under
  // its name, so it is found where the sign-in was started. A re-render keeps the draft and the focus.
  const loginDraft = {}, loginFocused = {};
  function loginPanel(agent, connection, vscode) {
    const login = connection?.login;
    if (!login) return null;
    const panel = document.createElement('form');
    panel.className = `cs-login is-${login.stage}`;
    panel.dataset.agent = agent;
    const busy = login.stage === 'starting' || login.stage === 'verifying';
    const bgLabel = login.background && login.accountLabel ? login.accountLabel : '';
    const text = {
      starting: bgLabel ? `Opening Google sign-in for ${bgLabel} (active account stays unchanged)…` : 'Opening Google sign-in in your browser…',
      waiting: bgLabel
        ? `Sign in ${bgLabel} in your browser (active account stays unchanged), then paste the code Google shows (or the address of the page you land on).`
        : 'Sign in in your browser, then paste the code Google shows (or the address of the page you land on).',
      verifying: bgLabel ? `Checking the code for ${bgLabel}…` : 'Checking the code…',
      failed: login.error || 'The sign-in did not finish.',
    }[login.stage] || '';
    panel.innerHTML = `<p class="cs-login-text${busy ? ' is-busy' : ''}">${busy ? '<dot-matrix></dot-matrix>' : ''}</p>`;
    panel.querySelector('.cs-login-text').append(text);
    const button = (label: string, className: string, onClick?: (ev: MouseEvent) => void, type: 'button' | 'submit' | 'reset' = 'button') => {
      const el = document.createElement('button');
      el.type = type; el.className = className; el.textContent = label;
      if (onClick) el.addEventListener('click', onClick);
      return el;
    };
    if (login.stage === 'waiting' || login.stage === 'verifying') {
      const row = document.createElement('div');
      row.className = 'cs-login-row';
      const input = document.createElement('input');
      Object.assign(input, { className: 'cs-field cs-login-code', type: 'text', placeholder: 'Paste the code here', autocomplete: 'off', spellcheck: false, value: loginDraft[agent] || '' });
      input.setAttribute('aria-label', 'Google sign-in code');
      input.disabled = login.stage === 'verifying';
      input.addEventListener('input', () => { loginDraft[agent] = input.value; submit.disabled = !input.value.trim(); });
      input.addEventListener('focus', () => { loginFocused[agent] = true; });
      input.addEventListener('blur', () => { if (input.isConnected) loginFocused[agent] = false; });
      input.addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.stopPropagation(); input.blur(); } });
      const submit = button(login.stage === 'verifying' ? 'Signing in…' : 'Sign in', 'cs-btn is-small is-primary', null, 'submit');
      submit.disabled = login.stage === 'verifying' || !input.value.trim();
      row.append(input, submit);
      panel.append(row);
      if (loginFocused[agent] && !input.disabled) requestAnimationFrame(() => input.focus({ preventScroll: true }));
      panel.addEventListener('submit', (event) => {
        event.preventDefault();
        if (!input.value.trim()) return;
        vscode.postMessage({ type: 'submitLoginCode', agent, code: input.value.trim() });
        loginDraft[agent] = '';
      });
    }
    const links = document.createElement('div');
    links.className = 'cs-login-links';
    if (login.url && login.stage === 'waiting') {
      links.append(button('Open the page again', 'cs-link', () => vscode.postMessage({ type: 'openLoginLink', agent })));
      links.append(button('Copy link', 'cs-link', (event) => { vscode.postMessage({ type: 'copyLoginLink', agent }); (event.currentTarget as HTMLElement).textContent = 'Copied'; }));
    }
    if (login.stage === 'failed') {
      const retry = () => {
        if (login.background && login.accountId) {
          vscode.postMessage(agent === 'gemini'
            ? { type: 'geminiAccount', op: 'signIn', id: login.accountId }
            : { type: 'providerAccount', agent, op: 'signIn', id: login.accountId });
        } else vscode.postMessage({ type: 'connectCli', agent });
      };
      links.append(button('Try again', 'cs-btn is-small is-primary', retry));
    }
    if (login.stage !== 'verifying') links.append(button(login.stage === 'failed' ? 'Dismiss' : 'Cancel', 'cs-link', () => { loginDraft[agent] = ''; vscode.postMessage({ type: 'cancelLogin', agent }); }));
    panel.append(links);
    return panel;
  }
  function connectionActions(agent, connection, vscode) {
    const details = connectionDetails(connection);
    const actions = document.createElement('div');
    actions.className = 'cs-actions cs-connection-actions';
    const button = (label, type, className = '') => {
      const el = document.createElement('button');
      el.type = 'button'; el.className = `cs-btn ${className}`; el.textContent = label;
      el.addEventListener('click', () => vscode.postMessage({ type, agent }));
      actions.append(el);
    };
    if ((!connection.enabled || !details.ready) && !connection.login) button(details.action, 'connectCli', 'is-primary');
    if (connection.enabled) button('Remove', 'removeCli', 'is-quiet');
    return actions;
  }

  const WORKSPACE_SYNC = ['syncWorkspaceFolders', 'setWorkspaceSync', 'Sync projects with Explorer', 'Open every project as a workspace folder in this window. Not needed for the Clanker Projects section in Explorer, and slow with many projects.'];
  const EDITOR_SHORTCUTS = ['enableEditorShortcuts', 'setEditorShortcuts', 'Enable built-in editor shortcuts', 'Use F9 for dictation outside text editors and Ctrl+Alt+Shift+L to add a selection to chat.'];
  const EDITOR_OPTIONS = [
    WORKSPACE_SYNC,
    EDITOR_SHORTCUTS,
    ['openChatOnStartup', 'setOpenChatOnStartup', 'Open chat on startup', 'Show Clanker in the secondary sidebar when the editor starts.'],
    ['oomGuard', 'setOomGuard', 'Protect against low memory', 'Limit runaway processes. On Linux this writes systemd memory limits and can change which apps the OS closes first.'],
  ];
  // Explorer sync stays a setting, but is neither recommended nor offered during setup.
  const SETUP_OPTIONS = [
    ...EDITOR_OPTIONS.filter((option) => option !== WORKSPACE_SYNC),
    ['autoUpdateClis', 'setAutoUpdateClis', 'Automatically update idle CLIs', 'Update connected CLIs while they are idle.'],
    ['sessionWarmup', 'setSessionWarmup', 'Start usage windows early', 'Send a tiny background prompt to start eligible subscription windows.'],
  ];
  // What each onboarding option changes outside Clanker, for the setup-style step and the opt-out list.
  const SETUP_IMPACT = {
    enableEditorShortcuts: ['VS Code', 'Adds the F9 and Ctrl+Alt+Shift+L keybindings.'],
    openChatOnStartup: ['VS Code', 'Opens the secondary sidebar when the editor starts.'],
    oomGuard: ['System', 'Caps runaway processes. On Linux, writes systemd memory limits.'],
    autoUpdateClis: ['CLIs', 'Installs CLI updates in the background while they are idle.'],
    sessionWarmup: ['Usage', 'Sends a tiny prompt to start eligible subscription windows.'],
  };
  const SETUP_MODES = {
    recommended: {
      title: 'Recommended settings are on', lead: 'Turn off anything you don’t want. Every option stays in Settings.',
      next: 'Continue with Recommended',
      note: '<strong>This changes VS Code and your system.</strong> Recommended edits your keybindings and startup layout, updates CLIs on its own, and on Linux writes systemd memory limits. Turning an option off later stops it, but limits it wrote stay until you remove them.',
    },
    custom: {
      title: 'Choose what runs automatically', lead: 'Everything starts off. Turn on only what you want.',
      next: 'Continue with Custom',
      note: '<strong>Nothing outside Clanker changes.</strong> Your VS Code settings, keybindings and system stay as they are until you switch an option on.',
    },
  };
  const impactRow = ([key, , title]) => `<div class="cs-row cs-impact-row" data-impact="${key}"><span class="cs-impact-scope" data-scope="${SETUP_IMPACT[key][0].toLowerCase().replace(/\W/g, '')}">${SETUP_IMPACT[key][0]}</span><div class="cs-info"><span class="cs-title">${title}</span><span class="cs-desc">${SETUP_IMPACT[key][1]}</span></div><span class="cs-impact-state" aria-hidden="true"><i></i><span>On</span></span></div>`;
  const optionRow = ([key, , title, description]: readonly string[]) => `<div class="cs-row"><div class="cs-info"><span class="cs-title">${title}</span><span class="cs-desc">${description}</span></div><button class="cs-switch" data-role="${key}" role="switch" aria-checked="false" aria-label="${title}" type="button"></button></div>`;
  function bindOption(control, type, vscode) {
    control.addEventListener('click', () => {
      const enabled = control.getAttribute('aria-checked') !== 'true';
      control.setAttribute('aria-checked', String(enabled));
      vscode.postMessage({ type, enabled });
    });
  }

  window.initCliSetup = function ({ vscode, body, onClose, onOpenSettings, onStartOnboardingChat, onModelsStep, onServicesStep, renderMessage, renderExampleEdit }) {
    body.classList.add('cs', 'cs-setup');
    body.innerHTML = `<section class="cs-setup-step cs-guide" data-role="setupWelcome">
        <div class="cs-guide-intro">
          <div class="cs-guide-mascot" aria-hidden="true"><div class="empty-mark"><img src="${window.CLANKER_MARK || ''}" alt="" /></div></div>
          <div>
            <h2>Hey, I’m Clanker.</h2>
            <p>Here’s a local example of how we’ll work together.</p>
          </div>
        </div>
        <div class="cs-guide-user"><span>You</span><p>Make the welcome message a little friendlier.</p></div>
        <div class="cs-guide-message">
          <div class="cs-guide-message-content">
            <div class="cs-guide-byline">Clanker Controller</div>
            <h2>Here’s what I changed.</h2>
            <div class="cs-guide-copy" data-role="setupDemoCopy"></div>
            <div class="cs-guide-tool" data-role="setupExampleEdit"></div>
            <div class="cs-guide-demo-actions">
              <button class="cs-btn" data-role="setupUndoDemo" type="button">Undo example edit</button>
              <p role="status" data-role="setupDemoStatus"></p>
            </div>
          </div>
        </div>
        <div class="cs-setup-footer">
          <button class="cs-btn is-quiet" data-role="setupWelcomeLater" type="button">Set up later</button>
          <button class="cs-btn is-primary" data-role="setupDemoNext" type="button">Go to setup <span aria-hidden="true">→</span></button>
        </div>
      </section>
      <div class="cs-setup-step cs-setup-style" data-role="setupStyle" data-mode="recommended" hidden>
        <p class="cs-note">1 of 5 · Preferences</p>
        <div class="cs-setup-hero"><h2>How would you like to start?</h2><p>Choose which optional integrations Clanker turns on.</p></div>
        <div class="cs-setup-mode pill-track" role="radiogroup" aria-label="Setup style" data-role="setupMode">
          <button type="button" role="radio" aria-checked="true" tabindex="0" data-mode="recommended"><span class="cs-mode-icon">${ICON.spark}</span><span class="cs-mode-copy"><span class="cs-mode-name">Recommended</span><span class="cs-mode-desc">On by default, opt out</span></span></button>
          <button type="button" role="radio" aria-checked="false" tabindex="-1" data-mode="custom"><span class="cs-mode-icon">${ICON.sliders}</span><span class="cs-mode-copy"><span class="cs-mode-name">Custom</span><span class="cs-mode-desc">Off by default, opt in</span></span></button>
        </div>
        <details class="cs-guide-details">
          <summary>Review the six integrations</summary>
          <section class="cs-setup-impact">${SETUP_OPTIONS.map(impactRow).join('')}</section>
        </details>
        <div class="cs-setup-disclaimer" role="note" data-role="setupDisclaimer"><span class="cs-disclaimer-icon">${ICON.shield}</span><p data-role="setupDisclaimerText">${SETUP_MODES.recommended.note}</p></div>
        <div class="cs-setup-footer"><button class="cs-btn is-quiet" data-role="setupStyleBack" type="button">Back</button><button class="cs-btn is-primary" data-role="setupStyleNext" type="button">${SETUP_MODES.recommended.next}</button></div>
      </div>
      <div class="cs-setup-step" data-role="setupConnections" hidden>
      <p class="cs-note">2 of 5 · Accounts</p>
      <div class="cs-setup-hero"><h2>Which assistant do you use?</h2><p>Connect an account you already use. One is enough to start.</p></div>
      <div class="cs-setup-providers" data-role="setupProviders"></div>
      <div class="cs-setup-acp" data-role="setupAcpSection">
        <div class="cs-setup-acp-head">
          <span class="cs-title">Or connect an ACP v1 agent</span>
          <label class="cs-model-search cs-setup-acp-search">${ICON.search}<input data-role="setupAcpSearch" type="search" placeholder="Search OpenCode, Goose, Kimi, 30+ ACP…" aria-label="Search ACP providers" autocomplete="off" spellcheck="false"></label>
        </div>
        <div class="cs-up-list" data-role="setupAcpList"></div>
      </div>
      <div class="cs-setup-tools"><p class="cs-note cs-setup-note" role="status" data-role="setupProgress">Choose a provider to get started.</p><button class="cs-btn is-quiet" data-role="checkConnections" type="button">${ICON.refresh}<span>Check connections</span></button></div>
      <details class="cs-guide-details" data-role="setupExtras">
        <summary>More setup options</summary>
        <div class="cs-setup-tools"><button class="cs-btn" data-role="connectAll" type="button">Set up all</button></div>
        <div class="cs-row">
          <span class="cs-icon">${ICON.mic}</span>
          <div class="cs-info"><span class="cs-title">Voice dictation</span><span class="cs-desc">Set up transcription and your personal dictionary.</span></div>
          <button class="cs-btn is-small" data-role="setupOpenVoice" type="button">Voice</button>
        </div>
        <div class="cs-row">
          <span class="cs-icon cs-icon-auto">${autoGlyph()}</span>
          <div class="cs-info"><span class="cs-title">Auto-Routing</span><span class="cs-desc">Only used when you pick Auto. It then chooses from your favorite models.</span></div>
          <button class="cs-btn is-small" data-role="setupOpenRouting" type="button">Auto-Routing</button>
        </div>
        <div class="cs-row">
          <span class="cs-icon">${ICON.bolt}</span>
          <div class="cs-info"><span class="cs-title">Guided setup</span><span class="cs-desc">Open a draft that asks your agent to walk through setup with you.</span></div>
          <button class="cs-btn is-small is-primary" data-role="setupWithAi" type="button">Set up with AI</button>
        </div>
      </details>
      <div class="cs-setup-footer"><button class="cs-btn" data-role="setupConnectionsBack" type="button">Back</button><span class="cs-setup-footer-end"><button class="cs-btn is-quiet" data-role="setupLater" type="button">Set up later</button><button class="cs-btn is-primary" data-role="setupContinue" type="button" disabled>Next: favorite models</button></span></div></div>
      <div class="cs-setup-step cs-setup-models" data-role="setupModels" hidden>
        <p class="cs-note">3 of 5 · Favorite models</p><h2>Choose your favorite models</h2>
        <p class="cs-note">Use the hearts to choose the models you want in your chat picker. You can change them later in Settings.</p>
        <div data-role="setupModelPicker"></div>
        <div class="cs-setup-footer"><button class="cs-btn" data-role="setupBack" type="button">Back</button><button class="cs-btn is-primary" data-role="setupNext" type="button">Next: optional settings</button></div>
      </div>
      <div class="cs-setup-step" data-role="setupOptions" hidden>
        <p class="cs-note">4 of 5 · Optional settings</p>
        <div class="cs-setup-hero"><h2 data-role="setupOptionsTitle">${SETUP_MODES.recommended.title}</h2><p data-role="setupOptionsLead">${SETUP_MODES.recommended.lead}</p></div>
        <div data-role="setupAuxiliaryModels"></div>
        <section class="cs-card cs-setup-options">${SETUP_OPTIONS.map(option => optionRow(option).replace('<span class="cs-title">', `<span class="cs-title"><span class="cs-impact-scope" data-scope="${SETUP_IMPACT[option[0]][0].toLowerCase().replace(/\W/g, '')}">${SETUP_IMPACT[option[0]][0]}</span>`)).join('')}</section>
        <div class="cs-setup-footer"><button class="cs-btn" data-role="setupOptionsBack" type="button">Back</button><button class="cs-btn is-primary" data-role="setupOptionsNext" type="button">Next: project folder</button></div>
      </div>
      <div class="cs-setup-step cs-setup-project" data-role="setupProject" hidden>
        <p class="cs-note">5 of 5 · Project folder</p>
        <div class="cs-setup-hero">
          <h2>Where should Clanker work?</h2>
          <p>Agents need a project folder to read and save files. Type a name and Clanker creates one for you, or pick an existing folder on your computer.</p>
        </div>
        <section class="cs-card cs-setup-project-ready" data-role="setupProjectReady" hidden>
          <div class="cs-row">
            <div class="cs-info">
              <span class="cs-title" data-role="setupProjectReadyName">Project ready</span>
              <span class="cs-desc" data-role="setupProjectReadyPath"></span>
            </div>
            <span class="cs-tag is-ok">Ready</span>
          </div>
        </section>
        <section class="cs-card cs-setup-project-card" data-role="setupProjectForm">
          <form class="ap-form" data-role="setupProjectCreateForm">
            <label class="ap-field-label" for="cs-setup-project-name">Project name</label>
            <div class="ap-input-row">
              <input id="cs-setup-project-name" class="cs-field ap-name-input" type="text" maxlength="120" autocomplete="off" spellcheck="false" placeholder="e.g. App mockups, Website, Research…" data-role="setupProjectName">
              <button class="cs-btn is-primary" type="submit" data-role="setupProjectCreate" disabled>Create</button>
            </div>
            <p class="ap-path-hint" data-role="setupProjectHint">Saved in Clanker Projects</p>
          </form>
          <div class="ap-divider"><span>or</span></div>
          <button class="ap-folder-btn" type="button" data-role="setupProjectFolder">
            <span class="ap-folder-ico" aria-hidden="true">${ICON.folder || '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2 4.2A1.2 1.2 0 0 1 3.2 3h3l1.4 1.5h5.2A1.2 1.2 0 0 1 14 5.7v6.1a1.2 1.2 0 0 1-1.2 1.2H3.2A1.2 1.2 0 0 1 2 11.8Z"/></svg>'}</span>
            <span class="ap-folder-copy">
              <span class="ap-folder-title">Choose existing folder…</span>
              <span class="ap-folder-desc">Uses the folder’s name — rename anytime later</span>
            </span>
          </button>
          <p class="cs-status cs-status-flush" role="status" data-role="setupProjectStatus"></p>
        </section>
        <div class="cs-setup-footer">
          <button class="cs-btn" data-role="setupProjectBack" type="button">Back</button>
          <span class="cs-setup-footer-end">
            <button class="cs-btn is-quiet" data-role="setupProjectSkip" type="button">Skip for now</button>
            <button class="cs-btn is-primary" data-role="setupFinish" type="button">Start chatting</button>
          </span>
        </div>
      </div>`;
    const $ = role => body.querySelector(`[data-role="${role}"]`);
    $('connectAll').addEventListener('click', () => vscode.postMessage({ type: 'connectAllClis' }));
    $('checkConnections').addEventListener('click', () => vscode.postMessage({ type: 'checkCliConnections' }));
    $('setupOpenVoice').addEventListener('click', () => {
      if (onOpenSettings) onOpenSettings('voice');
      else vscode.postMessage({ type: 'openSettings', tab: 'voice' });
    });
    $('setupOpenRouting').addEventListener('click', () => {
      if (onOpenSettings) onOpenSettings('routing');
      else vscode.postMessage({ type: 'openSettings', tab: 'routing' });
    });
    $('setupWithAi').addEventListener('click', () => {
      if (onStartOnboardingChat) onStartOnboardingChat();
      else vscode.postMessage({ type: 'startOnboardingChat' });
    });
    $('setupLater').addEventListener('click', onClose);
    $('setupWelcomeLater').addEventListener('click', onClose);
    window.createClankerMascot?.({ root: body.querySelector('.cs-guide-mascot') });
    function resetExample(undone) {
      $('setupExampleEdit').hidden = undone;
      $('setupDemoCopy').replaceChildren(renderMessage(undone
        ? 'The original line is back: **Your project starts here.**'
        : 'I changed **one line** in the sample document. You can see the before and after below.'));
      $('setupUndoDemo').textContent = undone ? 'Show edit again' : 'Undo example edit';
      $('setupDemoStatus').textContent = undone ? 'Example edit undone.' : '';
    }
    function showExample() {
      if (!$('setupExampleEdit').hasChildNodes()) renderExampleEdit($('setupExampleEdit'));
      $('setupExampleEdit').querySelector('details').open = true;
      resetExample(false);
      showStep('setupWelcome');
    }
    $('setupUndoDemo').addEventListener('click', () => resetExample(!$('setupExampleEdit').hidden));
    $('setupDemoNext').addEventListener('click', () => showStep('setupStyle'));
    $('setupStyleBack').addEventListener('click', showExample);

    // Step 1: Recommended switches the options on (opt out in step 4) and sets detail level 2 (Clean); Custom leaves them as they are (opt in).
    // Only what this onboarding switched on is switched back off when someone returns and picks Custom.
    let mode = 'recommended';
    const appliedByRecommended = new Set();
    let detailAppliedByRecommended = false;
    let detailBeforeRecommended = null;
    const setOption = (key, type, enabled) => {
      $(key).setAttribute('aria-checked', String(enabled));
      vscode.postMessage({ type, enabled });
    };
    const setDetail = (level) => {
      if (typeof window.setClankerDetailLevel === 'function') window.setClankerDetailLevel(level, { persist: true });
      else vscode.postMessage({ type: 'setDetailLevel', level });
    };
    function renderMode() {
      const copy = SETUP_MODES[mode];
      $('setupStyle').dataset.mode = mode;
      for (const radio of $('setupMode').querySelectorAll('[role="radio"]')) {
        const on = radio.dataset.mode === mode;
        radio.setAttribute('aria-checked', String(on));
        radio.tabIndex = on ? 0 : -1;
      }
      for (const row of body.querySelectorAll('.cs-impact-row')) {
        const on = mode === 'recommended' || $(row.dataset.impact).getAttribute('aria-checked') === 'true';
        row.classList.toggle('is-on', on);
        row.querySelector('.cs-impact-state span').textContent = on ? 'On' : 'Off';
      }
      $('setupDisclaimerText').innerHTML = copy.note;
      $('setupStyleNext').textContent = copy.next;
      $('setupOptionsTitle').textContent = copy.title;
      $('setupOptionsLead').textContent = copy.lead;
    }
    function chooseMode(next, focus = false) {
      if (!SETUP_MODES[next]) return;
      mode = next;
      renderMode();
      if (focus) $('setupMode').querySelector(`[data-mode="${next}"]`).focus();
    }
    for (const radio of $('setupMode').querySelectorAll('[role="radio"]')) radio.addEventListener('click', () => chooseMode(radio.dataset.mode));
    $('setupMode').addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      chooseMode(event.key === 'Home' ? 'recommended' : event.key === 'End' ? 'custom' : mode === 'recommended' ? 'custom' : 'recommended', true);
    });
    $('setupStyleNext').addEventListener('click', () => {
      for (const [key, type] of SETUP_OPTIONS) {
        const on = $(key).getAttribute('aria-checked') === 'true';
        if (mode === 'recommended' && !on) { setOption(key, type, true); appliedByRecommended.add(key); }
        if (mode === 'custom' && appliedByRecommended.has(key)) { if (on) setOption(key, type, false); appliedByRecommended.delete(key); }
      }
      if (mode === 'recommended' && !detailAppliedByRecommended) {
        const cur = Math.min(5, Math.max(1, Math.round(Number(document.body.dataset.detailLevel || window.DETAIL_LEVEL) || 2)));
        if (cur !== 2) {
          detailBeforeRecommended = cur;
          setDetail(2);
          detailAppliedByRecommended = true;
        }
      } else if (mode === 'custom' && detailAppliedByRecommended) {
        if (detailBeforeRecommended != null) setDetail(detailBeforeRecommended);
        detailAppliedByRecommended = false;
        detailBeforeRecommended = null;
      }
      showStep('setupConnections');
    });
    const steps = ['setupWelcome', 'setupStyle', 'setupConnections', 'setupModels', 'setupOptions', 'setupProject'];
    function showStep(step) {
      for (const role of steps) $(role).hidden = role !== step;
      onModelsStep?.(step === 'setupModels' ? $('setupModelPicker') : null);
      onServicesStep?.(step === 'setupOptions' ? $('setupAuxiliaryModels') : null);
      body.scrollTop = 0;
      const heading = $(step).querySelector('h2');
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
      if (step === 'setupOptions' || step === 'setupStyle') vscode.postMessage({ type: 'requestFleet' });
      if (step === 'setupConnections') vscode.postMessage({ type: 'requestAcpAgents' });
      if (step === 'setupProject') {
        vscode.postMessage({ type: 'requestProject' });
        if (!setupActiveProject) setTimeout(() => $('setupProjectName')?.focus(), 40);
      }
    }
    $('setupConnectionsBack').addEventListener('click', () => showStep('setupStyle'));
    $('setupContinue').addEventListener('click', () => showStep('setupModels'));
    $('setupBack').addEventListener('click', () => showStep('setupConnections'));
    $('setupNext').addEventListener('click', () => showStep('setupOptions'));
    $('setupOptionsBack').addEventListener('click', () => showStep('setupModels'));
    $('setupOptionsNext').addEventListener('click', () => showStep('setupProject'));
    $('setupProjectBack').addEventListener('click', () => showStep('setupOptions'));
    $('setupProjectSkip').addEventListener('click', onClose);
    $('setupFinish').addEventListener('click', onClose);

    // Step 5: Project folder setup (1-step managed project by name, or 1-click existing folder).
    let setupActiveProject = null;
    let setupManagedRoot = 'Clanker Projects';
    const setupProjInput = $('setupProjectName');
    const setupProjCreate = $('setupProjectCreate');
    const setupProjHint = $('setupProjectHint');
    const setupProjFolder = $('setupProjectFolder');
    const setupProjStatus = $('setupProjectStatus');
    const updateSetupProjectHint = () => {
      const raw = String(setupProjInput?.value || '').trim();
      if (setupProjCreate) setupProjCreate.disabled = !raw;
      if (setupProjHint) {
        const clean = raw.replace(/[\x00-\x1f<>:"/\\|?*]+/g, ' ').replace(/\s+/g, ' ').trim();
        setupProjHint.textContent = clean ? `Creates ${setupManagedRoot} / ${clean}` : `Creates a folder inside ${setupManagedRoot}`;
      }
    };
    setupProjInput?.addEventListener('input', () => {
      if (setupProjStatus) { setupProjStatus.textContent = ''; setupProjStatus.classList.remove('is-error'); }
      updateSetupProjectHint();
    });
    $('setupProjectCreateForm')?.addEventListener('submit', (event) => {
      event.preventDefault();
      const name = String(setupProjInput?.value || '').trim();
      if (!name) return;
      setupProjCreate.disabled = true;
      setupProjFolder.disabled = true;
      if (setupProjStatus) { setupProjStatus.textContent = 'Creating project…'; setupProjStatus.classList.remove('is-error'); }
      vscode.postMessage({ type: 'createManagedProject', name });
    });
    setupProjFolder?.addEventListener('click', () => {
      setupProjCreate.disabled = true;
      setupProjFolder.disabled = true;
      if (setupProjStatus) { setupProjStatus.textContent = 'Choose a folder…'; setupProjStatus.classList.remove('is-error'); }
      vscode.postMessage({ type: 'addProject' });
    });
    const renderSetupProject = (projects = [], activeId = null, managedRoot = '') => {
      if (managedRoot) setupManagedRoot = managedRoot;
      const active = (projects || []).find((p) => p.id === activeId) || (projects || [])[0] || null;
      setupActiveProject = active;
      const readyCard = $('setupProjectReady');
      if (readyCard) {
        readyCard.hidden = !active;
        if (active) {
          $('setupProjectReadyName').textContent = active.name;
          $('setupProjectReadyPath').textContent = active.root || 'Managed project folder';
        }
      }
      const skipBtn = $('setupProjectSkip');
      if (skipBtn) skipBtn.hidden = Boolean(active);
      updateSetupProjectHint();
    };
    const onSetupProjectResult = (result) => {
      if (setupProjFolder) setupProjFolder.disabled = false;
      updateSetupProjectHint();
      if (!result) return;
      if (result.ok) {
        if (setupProjInput) setupProjInput.value = '';
        updateSetupProjectHint();
        if (setupProjStatus) { setupProjStatus.textContent = ''; setupProjStatus.classList.remove('is-error'); }
      } else if (result.cancelled) {
        if (setupProjStatus) { setupProjStatus.textContent = ''; setupProjStatus.classList.remove('is-error'); }
      } else if (result.error && setupProjStatus) {
        setupProjStatus.textContent = result.error;
        setupProjStatus.classList.add('is-error');
      }
    };
    updateSetupProjectHint();
    for (const [key, type] of SETUP_OPTIONS) {
      bindOption($(key), type, vscode);
      // Switching one off in step 4 is the user's call: a later trip back to Custom must not touch it again.
      $(key).addEventListener('click', () => { appliedByRecommended.delete(key); renderMode(); });
    }
    let setupLastSnapshot = null;
    let setupAcpCatalog = [];
    let setupAcpQuery = '';
    const setupAcpProbes = new Map();
    const renderSetupAcp = () => {
      const listEl = $('setupAcpList');
      if (!listEl) return;
      const q = setupAcpQuery.trim().toLowerCase();
      const acpItems = setupAcpCatalog.filter((entry) => entry.kind === 'acp' && entry.id !== 'custom-acp');
      const matched = q
        ? acpItems.filter((e) => `${e.name} ${e.id} ${e.vendor || ''} ${e.command || ''} ${e.description || ''} ${(e.tags || []).join(' ')}`.toLowerCase().includes(q))
        : acpItems.filter((e) => e.configured || e.flagship || e.installed || ['opencode', 'goose', 'kimi', 'cline'].includes(e.id)).slice(0, 5);
      if (!matched.length) {
        const empty = document.createElement('p');
        empty.className = 'cs-note';
        empty.textContent = q ? `No providers match "${setupAcpQuery.trim()}".` : 'Search above to find OpenCode or 30+ ACP v1 agents.';
        listEl.replaceChildren(empty);
        return;
      }
      listEl.replaceChildren(...matched.map((entry) => {
        const probe = setupAcpProbes.get(entry.id);
        const verified = Boolean(probe?.ok || entry.verified);
        const row = document.createElement('div');
        row.className = 'cs-up-row';
        row.dataset.providerId = entry.id;
        row.innerHTML = `<span class="cs-up-logo" style="--acp-accent:${entry.color || '#14b8a6'}">${entry.icon || ICON.plug}</span><div class="cs-up-main"><div class="cs-up-top"><span class="cs-up-name"></span>${entry.flagship ? '<span class="cs-up-badge is-flagship">Recommended</span>' : ''}<span class="cs-up-tag"></span></div><div class="cs-up-desc"></div></div><div class="cs-actions"></div>`;
        row.querySelector('.cs-up-name').textContent = entry.name;
        const tag = row.querySelector('.cs-up-tag');
        if (probe?.testing) { tag.textContent = 'Verifying…'; tag.classList.add('is-testing'); }
        else if (verified) { tag.textContent = entry.modelCount ? `Connected · ${entry.modelCount} models` : 'Connected'; tag.classList.add('is-ok'); }
        else if (probe && probe.ok === false) { tag.textContent = 'Verify failed'; tag.classList.add('is-err'); }
        else if (entry.configured) { tag.textContent = entry.installed ? 'Added' : 'Not installed'; tag.classList.toggle('is-installed', entry.installed); }
        else if (entry.installed) { tag.textContent = 'Installed'; tag.classList.add('is-installed'); }
        else { tag.textContent = 'Not installed'; tag.classList.add('is-missing'); }
        row.querySelector('.cs-up-desc').textContent = entry.description || '';
        const acts = row.querySelector('.cs-actions');
        if (!entry.installed) {
          const instBtn = document.createElement('button');
          instBtn.type = 'button'; instBtn.className = 'cs-btn is-small';
          instBtn.textContent = 'Install';
          instBtn.addEventListener('click', () => vscode.postMessage({ type: 'installAcpAgent', id: entry.id, label: entry.name, installHint: entry.installHint, docsUrl: entry.docsUrl }));
          const detBtn = document.createElement('button');
          detBtn.type = 'button'; detBtn.className = 'cs-btn is-small is-quiet';
          detBtn.textContent = 'Detect';
          detBtn.addEventListener('click', () => vscode.postMessage({ type: 'detectAcpProviders' }));
          acts.append(instBtn, detBtn);
        } else if (!entry.configured) {
          const addBtn = document.createElement('button');
          addBtn.type = 'button'; addBtn.className = 'cs-btn is-small is-primary';
          addBtn.textContent = 'Add & verify';
          addBtn.addEventListener('click', () => {
            setupAcpProbes.set(entry.id, { testing: true });
            renderSetupAcp();
            vscode.postMessage({ type: 'quickAddAcpAgent', id: entry.id, label: entry.name, command: entry.command, args: entry.args, color: entry.color });
          });
          acts.append(addBtn);
        } else {
          if (entry.authCommand?.length) {
            const signBtn = document.createElement('button');
            signBtn.type = 'button'; signBtn.className = 'cs-btn is-small is-quiet';
            signBtn.textContent = 'Sign in';
            signBtn.addEventListener('click', () => vscode.postMessage({ type: 'signInAcpAgent', id: entry.id }));
            acts.append(signBtn);
          }
          const verBtn = document.createElement('button');
          verBtn.type = 'button'; verBtn.className = 'cs-btn is-small';
          verBtn.textContent = probe?.testing ? 'Verifying…' : 'Verify';
          verBtn.disabled = Boolean(probe?.testing);
          verBtn.addEventListener('click', () => {
            setupAcpProbes.set(entry.id, { testing: true });
            renderSetupAcp();
            vscode.postMessage({ type: 'testAcpAgent', id: entry.id, command: entry.command, args: entry.args });
          });
          acts.append(verBtn);
        }
        return row;
      }));
    };
    const syncSetupReady = () => {
      const snapshot = setupLastSnapshot || { providers: {}, checking: false };
      const providers = snapshot.providers || {};
      const readyBuiltin = PROVIDERS.filter(agent => providers[agent]?.enabled && connectionDetails(providers[agent]).ready).length;
      const readyAcp = setupAcpCatalog.filter(entry => entry.kind === 'acp' && entry.configured && (entry.installed || entry.verified || setupAcpProbes.get(entry.id)?.ok)).length;
      const ready = readyBuiltin + readyAcp;
      const total = PROVIDERS.length + setupAcpCatalog.filter(e => e.kind === 'acp' && e.configured).length;
      $('setupContinue').disabled = ready === 0 || Boolean(snapshot.checking);
      $('connectAll').disabled = readyBuiltin === PROVIDERS.length || Boolean(snapshot.checking);
      $('checkConnections').disabled = Boolean(snapshot.checking);
      $('checkConnections').querySelector('span').textContent = snapshot.checking ? 'Checking…' : 'Check connections';
      $('setupProgress').textContent = snapshot.checking ? 'Checking your connections…' : ready ? `${ready} of ${total} assistants ready` : 'After signing in or verifying an agent, check your connection.';
    };
    $('setupAcpSearch')?.addEventListener('input', (event) => {
      setupAcpQuery = event.target.value || '';
      renderSetupAcp();
    });
    renderMode();
    return {
      show: showExample,
      preferences(services) {
        for (const [key] of SETUP_OPTIONS) {
          const enabled = key === 'sessionWarmup' ? services?.sessionWarmup?.enabled : services?.[key];
          $(key).setAttribute('aria-checked', String(enabled === true));
        }
        renderMode();
      },
      acpAgents(payload: Record<string, any> = {}) {
        if (Array.isArray(payload.catalog)) {
          setupAcpCatalog = payload.catalog;
        } else if (Array.isArray(payload.presets)) {
          const byId = new Map<string, any>((payload.agents || []).map((a: any) => [a.id, a]));
          setupAcpCatalog = payload.presets.map((p: any) => {
            const cfg = byId.get(p.id);
            return { ...p, kind: 'acp', name: cfg?.label || p.label, flagship: p.id === 'opencode', configured: Boolean(cfg), installed: Boolean(cfg?.installed), verified: false, modelCount: 0, authCommand: p.id === 'opencode' ? ['auth', 'login'] : null };
          });
        }
        renderSetupAcp();
        syncSetupReady();
      },
      acpProbeResult(payload: Record<string, any> = {}) {
        const id = String(payload.id || '').trim().toLowerCase();
        if (id) setupAcpProbes.set(id, { testing: false, ...payload });
        renderSetupAcp();
        syncSetupReady();
      },
      projects: renderSetupProject,
      addProjectResult: onSetupProjectResult,
      update(snapshot) {
        setupLastSnapshot = snapshot;
        const providers = snapshot.providers || {};
        syncSetupReady();
        $('setupProviders').replaceChildren(...PROVIDERS.map(agent => {
          const connection = providers[agent] || {};
          const details = connectionDetails(connection);
          const card = document.createElement('section');
          card.className = 'cs-provider'; card.dataset.agent = agent;
          card.innerHTML = `<div class="cs-row"><span class="cs-icon">${window.AGENT_ICONS?.[agent] || ICON.terminal}</span><div class="cs-info"><span class="cs-title">${CLI_LABELS[agent]}</span><span class="cs-desc">${COMPANIES[agent]}</span></div><span class="cs-tag"></span></div><p class="cs-connection-note"></p>`;
          const tag = card.querySelector('.cs-tag');
          tag.textContent = details.tag;
          tag.classList.toggle('is-ok', connection.enabled === true && details.ready);
          const noteEl = card.querySelector<HTMLElement>('.cs-connection-note');
          noteEl.textContent = details.description;
          noteEl.hidden = !details.description;
          card.querySelector('.cs-row').append(connectionActions(agent, connection, vscode));
          const login = loginPanel(agent, connection, vscode);
          if (login) card.append(login);
          return card;
        }));
      },
    };
  };

  const MARKUP = `
    <div class="cs-settings-search" data-role="settingsSearchBox">
      <div class="cs-settings-search-field">${ICON.search}<input data-role="settingsSearch" type="search" role="combobox" aria-label="Search settings" aria-autocomplete="list" aria-expanded="false" aria-controls="cs-settings-search-results" placeholder="Search settings" autocomplete="off" spellcheck="false"><button class="cs-icon-btn" data-role="settingsSearchClear" type="button" aria-label="Clear settings search" hidden>${ICON.close}</button></div>
      <div class="cs-settings-search-popup" hidden>
      <div class="cs-settings-search-results" id="cs-settings-search-results" data-role="settingsSearchResults" role="listbox" aria-label="Matching settings" hidden></div>
      <p class="cs-settings-search-status" data-role="settingsSearchStatus" role="status" hidden></p>
      </div>
    </div>
    <div class="cs-tabs" role="tablist" aria-label="Clanker Controller settings">
      <button class="cs-tab" role="tab" data-tab="accounts" aria-selected="true" aria-label="Accounts" title="Accounts" type="button"><span class="cs-tab-icon" data-tint="accounts">${ICON.plug}</span><span class="cs-tab-copy"><span class="cs-tab-name">Accounts</span><span class="cs-tab-meta" data-role="tabMetaAccounts"></span></span></button>
      <button class="cs-tab" role="tab" data-tab="models" aria-selected="false" aria-label="Models" title="Models" type="button"><span class="cs-tab-icon" data-tint="models">${ICON.cube}</span><span class="cs-tab-copy"><span class="cs-tab-name">Models</span><span class="cs-tab-meta" data-role="tabMetaModels"></span></span></button>
      <button class="cs-tab" role="tab" data-tab="routing" aria-selected="false" aria-label="Auto-Routing" title="Auto-Routing" type="button"><span class="cs-tab-icon" data-tint="routing">${autoGlyph()}</span><span class="cs-tab-copy"><span class="cs-tab-name">Auto-Routing</span><span class="cs-tab-meta" data-role="tabMetaRouting"></span></span></button>
      <button class="cs-tab" role="tab" data-tab="skills" aria-selected="false" aria-label="Skills" title="Skills" type="button"><span class="cs-tab-icon" data-tint="skills">${ICON.spark}</span><span class="cs-tab-copy"><span class="cs-tab-name">Skills</span><span class="cs-tab-meta" data-role="tabMetaSkills"></span></span></button>
      <button class="cs-tab" role="tab" data-tab="knowledge" aria-selected="false" aria-label="Knowledge" title="Knowledge" type="button"><span class="cs-tab-icon" data-tint="knowledge">${ICON.openBook}</span><span class="cs-tab-copy"><span class="cs-tab-name">Knowledge</span><span class="cs-tab-meta" data-role="tabMetaKnowledge"></span></span></button>
      <button class="cs-tab" role="tab" data-tab="look" aria-selected="false" aria-label="Appearance" title="Appearance" type="button"><span class="cs-tab-icon" data-tint="look">${ICON.layers}</span><span class="cs-tab-copy"><span class="cs-tab-name">Appearance</span><span class="cs-tab-meta" data-role="tabMetaLook"></span></span></button>
      <button class="cs-tab" role="tab" data-tab="sidebar" aria-selected="false" aria-label="Sidebar" title="Sidebar" type="button"><span class="cs-tab-icon" data-tint="sidebar">${ICON.sidebar}</span><span class="cs-tab-copy"><span class="cs-tab-name">Sidebar</span></span></button>
      <button class="cs-tab" role="tab" data-tab="chats" aria-selected="false" aria-label="Chats" title="Chats" type="button"><span class="cs-tab-icon" data-tint="chats">${ICON.chat}</span><span class="cs-tab-copy"><span class="cs-tab-name">Chats</span><span class="cs-tab-meta" data-role="tabMetaChats"></span></span></button>
      <button class="cs-tab" role="tab" data-tab="sound" aria-selected="false" aria-label="Sound" title="Sound" type="button"><span class="cs-tab-icon" data-tint="sound">${ICON.sound}</span><span class="cs-tab-copy"><span class="cs-tab-name">Sound</span><span class="cs-tab-meta" data-role="tabMetaSound"></span></span></button>
      <button class="cs-tab" role="tab" data-tab="typing" aria-selected="false" aria-label="Typing" title="Typing" type="button"><span class="cs-tab-icon" data-tint="typing">${ICON.keyboard}</span><span class="cs-tab-copy"><span class="cs-tab-name">Typing</span><span class="cs-tab-meta" data-role="tabMetaTyping"></span></span></button>
      <button class="cs-tab" role="tab" data-tab="voice" aria-selected="false" aria-label="Voice" title="Voice" type="button"><span class="cs-tab-icon" data-tint="voice">${ICON.mic}</span><span class="cs-tab-copy"><span class="cs-tab-name">Voice</span><span class="cs-tab-meta" data-role="tabMetaVoice"></span></span></button>
      <button class="cs-tab" role="tab" data-tab="usage" aria-selected="false" aria-label="Usage &amp; Limits" title="Usage &amp; Limits" type="button"><span class="cs-tab-icon" data-tint="usage">${ICON.gauge}</span><span class="cs-tab-copy"><span class="cs-tab-name">Usage &amp; Limits</span><span class="cs-tab-meta" data-role="tabMetaUsage"></span></span></button>
      <button class="cs-tab" role="tab" data-tab="usageHistory" aria-selected="false" aria-label="Usage History" title="Usage History" type="button"><span class="cs-tab-icon" data-tint="usageHistory">${ICON.chart}</span><span class="cs-tab-copy"><span class="cs-tab-name">Usage History</span><span class="cs-tab-meta" data-role="tabMetaUsageHistory"></span></span></button>
      <button class="cs-tab" role="tab" data-tab="safety" aria-selected="false" aria-label="Safety &amp; Privacy" title="Safety &amp; Privacy" type="button"><span class="cs-tab-icon" data-tint="safety">${ICON.shield}</span><span class="cs-tab-copy"><span class="cs-tab-name">Safety &amp; Privacy</span><span class="cs-tab-meta" data-role="tabMetaSafety"></span></span></button>
      <button class="cs-tab" role="tab" data-tab="sync" aria-selected="false" aria-label="Sync" title="Sync" type="button"><span class="cs-tab-icon" data-tint="sync">${ICON.loop}</span><span class="cs-tab-copy"><span class="cs-tab-name">Sync</span><span class="cs-tab-meta" data-role="tabMetaSync"></span></span></button>
      <button class="cs-tab" role="tab" data-tab="remote" aria-selected="false" aria-label="Remote" title="Remote" type="button"><span class="cs-tab-icon" data-tint="remote">${ICON.tunnel}</span><span class="cs-tab-copy"><span class="cs-tab-name">Remote</span><span class="cs-tab-meta" data-role="tabMetaRemote"></span></span></button>
      <button class="cs-tab" role="tab" data-tab="developer" aria-selected="false" aria-label="Developer" title="Developer" type="button"><span class="cs-tab-icon" data-tint="developer">${ICON.terminal}</span><span class="cs-tab-copy"><span class="cs-tab-name">Developer</span><span class="cs-tab-meta" data-role="tabMetaDeveloper"></span></span></button>
    </div>

    <div class="cs-pane" data-pane="accounts" role="tabpanel">
      <div class="cs-pane-head"><h3 class="cs-pane-title">Accounts</h3></div>
      <div class="cs-grp-slot" data-role="generalAccountsSlot"></div>
      <div class="cs-grp">
        <div class="cs-grp-head"><span class="cs-grp-title">Editor integration</span></div>
        <section class="cs-card">${EDITOR_OPTIONS.filter((option) => option !== WORKSPACE_SYNC).map(optionRow).join('')}</section>
      </div>
      <div class="cs-grp" data-role="accountsUpdatesGrp">
        <div class="cs-grp-head"><span class="cs-grp-title">Automatic Updates</span></div>
        <section class="cs-card">
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Automatically update idle CLIs</span><span class="cs-desc">Update connected providers silently when they have no active work and you have not typed with them for 30 seconds. Other providers can update while you chat. Turn off to update manually.</span></div>
            <button class="cs-switch" data-role="autoUpdateClis" role="switch" aria-checked="false" aria-label="Automatically update idle CLIs" type="button"></button>
          </div>
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Automatically update desktop apps</span><span class="cs-desc">Also update the ChatGPT app and Claude Desktop when they are installed from an apt repository and idle. Each update asks for your system password, so this is off by default. Without it, the provider row shows an Update button.</span></div>
            <button class="cs-switch" data-role="autoUpdateApps" role="switch" aria-checked="false" aria-label="Automatically update desktop apps" type="button"></button>
          </div>
        </section>
      </div>
    </div>

    <div class="cs-pane" data-pane="look" role="tabpanel" hidden>
      <div class="cs-pane-head"><h3 class="cs-pane-title">Appearance</h3><p class="cs-pane-sub">Detail level and project icons.</p></div>
      <div class="cs-grp">
        <div class="cs-grp-head"><span class="cs-grp-title">Interface</span></div>
        <section class="cs-card">
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Reduce visual effects</span><span class="cs-desc">Use solid surfaces and less motion in all chats. Helps on slower graphics hardware.</span></div>
            <button type="button" class="cs-switch" data-role="reducedEffects" role="switch" aria-label="Reduce visual effects" aria-checked="false"></button>
          </div>
          <div class="cs-row cs-row-wrap status-wording-row" data-role="statusWordingRow" data-level="0">
            <div class="cs-info">
              <span class="cs-title">Running status wording</span>
              <span class="cs-desc" data-role="statusWordingDesc">Live dot-matrix glyphs that adapt to what the agent is doing, with calm status wording.</span>
            </div>
            <div class="status-wording-slider" data-role="statusWordingPills" data-level="0">
              <div class="status-wording-track-wrap">
                <div class="status-wording-track" aria-hidden="true">
                  <span class="status-wording-fill"></span>
                  <span class="status-wording-ticks"><i></i><i></i><i></i><i></i></span>
                </div>
                <input type="range" class="status-wording-range" data-role="statusWordingRange" min="0" max="3" step="1" value="0" aria-label="Running status wording">
              </div>
              <div class="status-wording-stops" role="radiogroup" aria-label="Running status wording presets">
                <button type="button" class="status-wording-stop active" data-status-wording="expressive" data-idx="0" role="radio" aria-checked="true">Expressive</button>
                <button type="button" class="status-wording-stop" data-status-wording="emote" data-idx="1" role="radio" aria-checked="false">Emote</button>
                <button type="button" class="status-wording-stop" data-status-wording="silly" data-idx="2" role="radio" aria-checked="false">Silly</button>
                <button type="button" class="status-wording-stop" data-status-wording="unhinged" data-idx="3" role="radio" aria-checked="false">Unhinged</button>
              </div>
            </div>
          </div>
          <div class="cs-row cs-row-wrap">
            <div class="cs-info"><span class="cs-title">Content detail level</span><span class="cs-desc" data-role="detailLevelDesc">Level 2 (Clean) — default view with Update To-Dos checklists, the latest thought once it is newer than the last to-do update, and collapsed step summaries. Also draggable live on the right sidebar.</span></div>
            <div class="time-format-picker pill-track" data-role="detailLevelPills" role="radiogroup" aria-label="Content detail level">
              <button type="button" class="format-pill" data-detail="1" title="Minimal: answers, media & approvals only">1</button>
              <button type="button" class="format-pill active" data-detail="2" title="Clean (default): + checklists, latest thought & step summaries">2</button>
              <button type="button" class="format-pill" data-detail="3" title="Balanced: + thoughts & current steps">3</button>
              <button type="button" class="format-pill" data-detail="4" title="Detailed: + unfolded steps & full metadata">4</button>
              <button type="button" class="format-pill" data-detail="5" title="Everything: + diagnostic & raw harness events">5</button>
            </div>
          </div>
          <div class="cs-row cs-row-wrap">
            <div class="cs-info"><span class="cs-title">Ctrl+Enter while running</span><span class="cs-desc" data-role="ctrlEnterDesc">Sends without interrupting — the AI answers questions inline, or silently pauses and pivots if you ask for a change. Ctrl+Shift+Enter always interrupts.</span></div>
            <div class="time-format-picker pill-track" data-role="ctrlEnterPills" role="radiogroup" aria-label="Ctrl+Enter while running">
              <button type="button" class="format-pill active" data-ctrl-enter="steer" role="radio" aria-checked="true" title="Send without interrupting; the AI answers questions inline or silently pivots on change requests">Keep running</button>
              <button type="button" class="format-pill" data-ctrl-enter="interrupt" role="radio" aria-checked="false" title="Always stop the running turn first and start the new prompt immediately">Interrupt</button>
            </div>
          </div>
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Time format</span><span class="cs-desc">Timestamps in chats and the queue.</span></div>
            <div class="time-format-picker pill-track" role="radiogroup" aria-label="Time format">
              <button class="format-pill" data-format="24h" type="button">24h</button>
              <button class="format-pill" data-format="12h" type="button">12h</button>
              <button class="format-pill" data-format="auto" type="button">Auto</button>
            </div>
          </div>
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">3D viewer height axis</span><span class="cs-desc">Fallback vertical axis when no per-program orientation or geometry cue applies (Z for mechanical CAD, Y for SolidWorks/OBJ).</span></div>
            <div class="cad-axis-picker pill-track" role="radiogroup" aria-label="3D viewer height axis">
              <button class="cad-up-pill" data-axis="x" type="button" role="radio" aria-checked="false" title="X axis points up">X</button>
              <button class="cad-up-pill" data-axis="y" type="button" role="radio" aria-checked="false" title="Y axis points up (OBJ, SolidWorks, Maya)">Y</button>
              <button class="cad-up-pill active" data-axis="z" type="button" role="radio" aria-checked="true" title="Z axis points up (STEP, Blender, SolidCraft, Fusion, FreeCAD)">Z</button>
            </div>
          </div>
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Auto-orient 3D previews</span><span class="cs-desc">Detect the vertical axis and hero angle from geometry whenever a file’s program has no saved orientation.</span></div>
            <button class="cs-switch" id="cadAutoOrientSwitch" data-role="cadAutoOrientSwitch" type="button" role="switch" aria-checked="true" aria-label="Auto-orient 3D previews"></button>
          </div>
          <div class="cs-row cs-cad-progs-row">
            <div class="cs-info"><span class="cs-title">Per-program 3D orientations</span><span class="cs-desc">Defaults automatically to each program’s documented standard axis across 77 CAD &amp; 3D tools (e.g. Blender, SolidCraft, SOLIDWORKS, Maya). Override any program below.</span></div>
            <div class="cad-prog-list" data-role="cadProgramOrientations"></div>
            <div class="cad-prog-add">
              <select class="cs-select cad-prog-select" id="cadProgAddSelect" data-role="cadProgAddSelect" aria-label="Override program orientation">
                <option value="">Override program…</option>
              </select>
              <div class="pill-track cad-prog-add-axes" role="group" aria-label="Axis for selected program">
                <button class="cad-prog-add-axis" data-axis="x" type="button">X</button>
                <button class="cad-prog-add-axis" data-axis="y" type="button">Y</button>
                <button class="cad-prog-add-axis active" data-axis="z" type="button">Z</button>
              </div>
              <button class="cs-btn cad-prog-add-btn" id="cadProgAddBtn" data-role="cadProgAddBtn" type="button">Save</button>
            </div>
            <details class="cad-prog-library" id="cadProgLibrary" data-role="cadProgLibrary">
              <summary id="cadProgLibrarySummary" data-role="cadProgLibrarySummary">Browse built-in defaults</summary>
              <div class="cad-prog-lib-body">
                <input class="cad-prog-lib-filter" id="cadProgLibFilter" data-role="cadProgLibFilter" type="search" placeholder="Filter programs (e.g. SolidWorks, Maya, KiCad)…" aria-label="Filter built-in 3D program defaults">
                <div class="cad-prog-lib-grid" id="cadProgLibGrid" data-role="cadProgLibGrid"></div>
              </div>
            </details>
          </div>
        </section>
      </div>
      <div class="cs-grp">
        <details class="cs-card cs-group cs-project-icons">
          <summary class="cs-row">
            <span class="cs-icon">${ICON.image}</span>
            <div class="cs-info"><span class="cs-title">Project icons</span><span class="cs-desc">Customize the icons in your project rail.</span></div>
            <span class="cs-tag" data-role="projectIconCount"></span>
            ${ICON.chevron}
          </summary>
          <div class="cs-project-list" data-role="projectIcons"><p class="cs-project-empty" role="status">Loading projects…</p></div>
        </details>
      </div>
    </div>

    <div class="cs-pane" data-pane="sidebar" role="tabpanel" hidden>
      <div class="cs-pane-head">
        <h3 class="cs-pane-title">Sidebar</h3>
        <p class="cs-pane-sub">Pin everyday actions. Other actions stay in More, and status shortcuts appear when needed.</p>
      </div>
      <div class="cs-grp">
        <div class="cs-grp-head"><span class="cs-grp-title">Pinned actions</span></div>
        <section class="cs-card" data-role="sidebarActions"></section>
      </div>
      <div class="cs-grp">
        <div class="cs-grp-head"><span class="cs-grp-title">Detail &amp; usage</span></div>
        <section class="cs-card" data-role="sidebarInfo"></section>
      </div>
      <div class="cs-grp">
        <div class="cs-grp-head"><span class="cs-grp-title">Projects &amp; chats</span></div>
        <section class="cs-card">
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Show project folders</span><span class="cs-desc">Turn off for a flat sidebar list. Folders stay available in All projects.</span></div>
            <button class="cs-switch" data-role="railProjectFolders" role="switch" aria-checked="true" aria-label="Show project folders in the sidebar" type="button"></button>
          </div>
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Projects in the sidebar</span><span class="cs-desc">Top-level projects and project folders shown in the rail. Pinned, current, and running items always stay visible.</span></div>
            <select class="cs-select" data-role="railProjects" aria-label="Projects in the sidebar"><option value="1">1</option><option value="2">2</option><option value="3" selected>3 (default)</option><option value="4">4</option><option value="5">5</option><option value="6">6</option><option value="8">8</option><option value="10">10</option><option value="0">All</option></select>
          </div>
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Chats per project in the sidebar</span><span class="cs-desc">How many chats show inside each expanded project dropdown. Pinned, active, and running chats always stay visible.</span></div>
            <select class="cs-select" data-role="railChats" aria-label="Chats per project in the sidebar"><option value="3" selected>3 (default)</option><option value="5">5</option><option value="8">8</option><option value="10">10</option><option value="15">15</option><option value="20">20</option><option value="0">All</option></select>
          </div>
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Chat icon</span><span class="cs-desc">Show the agent logo or a Clef topic symbol on sidebar chats. Topic symbols use your configured routing service; unclassified chats show the agent.</span></div>
            <div class="chat-icon-picker pill-track" data-role="workContextIcons" role="radiogroup" aria-label="Sidebar chat icon">
              <button class="chat-icon-pill active" data-chat-icon="agent" type="button" role="radio" aria-checked="true" title="Show each chat’s agent vendor logo">Agent</button>
              <button class="chat-icon-pill" data-chat-icon="context" type="button" role="radio" aria-checked="false" title="Classify prompts and show the topic symbol instead of the agent logo">Topic symbol</button>
            </div>
          </div>
        </section>
      </div>
    </div>

    <div class="cs-pane" data-pane="chats" role="tabpanel" hidden>
      <div class="cs-pane-head"><h3 class="cs-pane-title">Chats</h3><p class="cs-pane-sub">Chat naming, step display, folders, and post-turn checks.</p></div>
      <div class="cs-grp">
        <div class="cs-grp-head"><span class="cs-grp-title">Chat Behavior</span></div>
        <section class="cs-card">
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Keyboard shortcuts</span><span class="cs-desc">Navigate chats, queues, and menus with the keyboard. Press Alt+Shift+/ from chat to open the shortcut list.</span></div>
            <button type="button" class="cs-btn" data-role="openShortcuts">View shortcuts</button>
          </div>
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Chat names</span><span class="cs-desc">If the agent has no title (or while prompts wait in the queue), the fallback uses Ollama when configured, or Groq when connected.</span></div>
            <div class="chat-names-picker pill-track" role="group" aria-label="Chat names">
              <button class="names-pill" data-names="agent" type="button" aria-pressed="false" title="Use the agent’s title or the first words">Agent</button>
              <button class="names-pill active" data-names="groq" type="button" aria-pressed="true" title="Use the configured text model if the agent has no title">Model fallback</button>
              <button class="names-pill" data-names="local" type="button" aria-pressed="false" title="Name chats locally from their first words">First words</button>
            </div>
          </div>
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Open failed steps</span><span class="cs-desc">Unfold a tool step by itself when it fails, so its error is on screen. Off: a failed step stays folded, red and marked Failed, and opens when you click it.</span></div>
            <button class="cs-switch" data-role="openFailedToolCards" role="switch" aria-checked="false" aria-label="Open failed steps" type="button"></button>
          </div>
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Suggest open file</span><span class="cs-desc">Recommend attaching the file currently open in VS Code above the composer. Click the chip to attach it.</span></div>
            <button class="cs-switch" data-role="suggestActiveFile" role="switch" aria-checked="true" aria-label="Suggest open file" type="button"></button>
          </div>
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Website icons in links</span><span class="cs-desc">Show a site's own icon beside its link while you write. Each site is asked once, by name only. Off: links show a globe.</span></div>
            <button class="cs-switch" data-role="linkIcons" role="switch" aria-checked="true" aria-label="Website icons in links" type="button"></button>
          </div>
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Chat folders</span><span class="cs-desc">Group chats into folders in Manage Chats. Turn off to hide chat folder controls and list chats flat.</span></div>
            <button class="cs-switch" data-role="chatFolders" role="switch" aria-checked="true" aria-label="Chat folders" type="button"></button>
          </div>
          <div class="cs-row cs-row-wrap">
            <div class="cs-info"><span class="cs-title">Early compaction threshold</span><span class="cs-desc">Automatically create a clean checkpoint once context reaches this share of the window (50–95%, default 90%). You can also run <code>/compact</code> anytime.</span></div>
            <div class="cs-slider"><input type="range" data-role="autoCompactThreshold" min="50" max="95" step="5" value="90" aria-label="Early compaction threshold"><output data-role="autoCompactThresholdOut">90%</output></div>
          </div>
        </section>
      </div>
      <div class="cs-grp" data-role="postTurnGroup">
        <div class="cs-grp-head"><span class="cs-grp-title">Post-Turn Checks</span></div>
        <section class="cs-card" data-role="postTurnCard">
          <div class="cs-row cs-row-wrap">
            <div class="cs-info"><span class="cs-title">Project</span><span class="cs-desc">Runs automatically after substantive turns in this project. Off by default.</span></div>
            <select class="cs-select" data-role="postTurnProject" aria-label="Project for post-turn checks"></select>
          </div>
          <div class="cs-row cs-row-wrap">
            <div class="cs-info"><span class="cs-title">Check mode</span><span class="cs-desc">Run a shell command with optional auto-fix retries, or invoke a review skill once.</span></div>
            <div class="pill-track" role="radiogroup" aria-label="Post-turn check mode" data-role="postTurnMode">
              <button class="mode-pill active" data-pt-mode="off" type="button" role="radio" aria-checked="true">Off</button>
              <button class="mode-pill" data-pt-mode="command" type="button" role="radio" aria-checked="false">Command</button>
              <button class="mode-pill" data-pt-mode="skill" type="button" role="radio" aria-checked="false">Skill</button>
            </div>
          </div>
          <div class="cs-row cs-row-wrap" data-role="postTurnCommandRow" hidden>
            <div class="cs-info"><span class="cs-title">Command</span><span class="cs-desc">Shell command executed in the project folder after substantive turns.</span></div>
            <input class="cs-field" data-role="postTurnCommand" type="text" placeholder="e.g. npm test" maxlength="400" autocomplete="off" spellcheck="false" aria-label="Post-turn command">
          </div>
          <div class="cs-row cs-row-wrap" data-role="postTurnAutoFixRow" hidden>
            <div class="cs-info"><span class="cs-title">Auto-fix on failure</span><span class="cs-desc">Bounce failing command output back to the agent with a bounded retry cap.</span></div>
            <div class="cs-ractions">
              <select class="cs-select" data-role="postTurnMaxBounces" aria-label="Max auto-fix retries" hidden>
                <option value="0">0 retries</option>
                <option value="1" selected>1 retry</option>
                <option value="2">2 retries</option>
                <option value="3">3 retries</option>
              </select>
              <button class="cs-switch" data-role="postTurnAutoFix" role="switch" aria-checked="false" aria-label="Auto-fix on failure" type="button"></button>
            </div>
          </div>
          <div class="cs-row cs-row-wrap" data-role="postTurnSkillRow" hidden>
            <div class="cs-info"><span class="cs-title">Skill</span><span class="cs-desc">Skill invoked once after substantive turns (never recurses on its own reply).</span></div>
            <input class="cs-field" data-role="postTurnSkill" list="cs-postturn-skills" type="text" placeholder="e.g. ship-check" maxlength="120" autocomplete="off" spellcheck="false" aria-label="Post-turn skill">
            <datalist id="cs-postturn-skills" data-role="postTurnSkillList"></datalist>
          </div>
          <div class="cs-row" data-role="postTurnSubstantiveRow" hidden>
            <div class="cs-info"><span class="cs-title">Only substantive turns</span><span class="cs-desc">Skip short Q&amp;A replies with no file edits or tool calls.</span></div>
            <button class="cs-switch" data-role="postTurnSubstantive" role="switch" aria-checked="true" aria-label="Only substantive turns" type="button"></button>
          </div>
          <p class="cs-note" data-role="postTurnLockNote" hidden></p>
          <p class="cs-status cs-status-flush" data-role="postTurnStatus" role="status" aria-live="polite"></p>
        </section>
      </div>
    </div>

    <div class="cs-pane" data-pane="sound" role="tabpanel" hidden>
      <div class="cs-pane-head"><h3 class="cs-pane-title">Sound</h3><p class="cs-pane-sub">Output volume, completion chimes, droid voice, and recording cues.</p></div>
      <div class="cs-grp">
        <div class="cs-grp-head"><span class="cs-grp-title">Volume &amp; Playback</span></div>
        <section class="cs-card">
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Master volume</span><span class="cs-desc">Overall volume for Clanker audio players, chimes, and cues. Linked to the hover volume slider on every audio player.</span></div>
            <div class="cs-slider"><input type="range" data-role="mediaVolume" min="0" max="100" step="1" value="100" aria-label="Master volume"><output data-role="mediaVolumeOut">100%</output></div>
          </div>
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Pause background media</span><span class="cs-desc">Pause music and videos while dictating, then resume when recording ends. Works with Windows media controls and Linux MPRIS players.</span></div>
            <button class="cs-switch" data-role="soundPauseMedia" role="switch" aria-checked="true" aria-label="Pause background media" type="button"></button>
          </div>
        </section>
      </div>
      <div class="cs-grp">
        <div class="cs-grp-head"><span class="cs-grp-title">Cues &amp; Chimes</span></div>
        <section class="cs-card">
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Completion sound</span><span class="cs-desc">Play a chime when a reply finishes and the queue is empty. Background IDE notices stay on.</span></div>
            <button class="cs-switch" data-role="completionSound" role="switch" aria-checked="true" aria-label="Completion sound" type="button"></button>
          </div>
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Droid sounds</span><span class="cs-desc">Synthesized rising chirp when a turn ends, low falling warble on error. Generated in-window without audio files.</span></div>
            <div class="cs-ractions">
              <button class="cs-btn is-small is-quiet" data-role="testDroidSound" type="button">Test</button>
              <button class="cs-switch" data-role="droidSounds" role="switch" aria-checked="false" aria-label="Droid sounds" type="button"></button>
            </div>
          </div>
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Recording sounds</span><span class="cs-desc">Short rising tone when the microphone goes live and a falling tone when it stops.</span></div>
            <div class="cs-ractions">
              <button class="cs-btn is-small is-quiet" data-role="testVoiceSound" type="button">Test</button>
              <button class="cs-switch" data-role="soundVoiceSounds" role="switch" aria-checked="true" aria-label="Recording sounds" type="button"></button>
            </div>
          </div>
        </section>
      </div>
    </div>

    <div class="cs-pane" data-pane="usage" role="tabpanel" hidden>
      <div class="cs-pane-head"><h3 class="cs-pane-title">Usage &amp; Limits</h3><p class="cs-pane-sub">Usage resets, quota rings, background warm-ups, and API value.</p></div>
      <div class="cs-grp">
        <div class="cs-grp-head"><span class="cs-grp-title">Usage Resets</span></div>
        <section class="cs-card cs-resets" data-role="resetsCard">
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Tracked resets</span><span class="cs-desc">Resets you hold at your providers, soonest expiry first. Codex and Antigravity fill this in by themselves; add the others by hand.</span></div>
            <span class="cs-tag" data-role="resetCount">None</span>
          </div>
          <div class="cs-reset-list" data-role="resetList"></div>
          <div class="cs-actions cs-reset-form">
            <select class="cs-field cs-reset-provider" data-role="resetProvider" aria-label="Reset provider">
              <option value="claude">Claude</option><option value="groq">Groq</option><option value="grok">Grok</option><option value="antigravity">Antigravity</option><option value="gemini">Gemini</option><option value="copilot">Copilot</option><option value="codex">Codex</option><option value="other">Other</option>
            </select>
            <input class="cs-field" data-role="resetTitle" type="text" maxlength="80" placeholder="Label (optional)" aria-label="Reset label" autocomplete="off">
            <input class="cs-field cs-reset-date" data-role="resetExpiry" type="date" aria-label="Reset expiry date (optional)" title="Expiry date, optional">
            <button class="cs-btn is-small" data-role="resetAdd" type="button">Add</button>
          </div>
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Reset reminders</span><span class="cs-desc" id="cs-reset-notify-desc">One notice when a reset is 2 days from expiring, and one when a week is nearly spent with 3 or more days left. Each shows once.</span></div>
            <button class="cs-switch" data-role="resetNotifications" role="switch" aria-checked="true" aria-label="Reset reminders" aria-describedby="cs-reset-notify-desc" type="button"></button>
          </div>
        </section>
      </div>
      <div class="cs-grp">
        <div class="cs-grp-head"><span class="cs-grp-title">Quotas &amp; Warm-ups</span></div>
        <section class="cs-card">
          <div class="cs-row cs-row-wrap">
            <div class="cs-info"><span class="cs-title">Antigravity usage circle</span><span class="cs-desc">What the Gemini circle in the launcher draws. Hovering it still lists every group.</span></div>
            <div class="ring-source-picker pill-track" role="radiogroup" aria-label="Antigravity usage circle">
              <button class="ring-source-pill" data-ring="split" type="button" title="Two half circles: Gemini models and Gemini 4 Argon">Split</button>
              <button class="ring-source-pill" data-ring="argon" type="button" title="Gemini 4 Argon, 7-day window">Argon 7d</button>
              <button class="ring-source-pill" data-ring="gemini" type="button" title="Gemini models, 5h and 7d">Gemini</button>
              <button class="ring-source-pill" data-ring="claude-gpt" type="button" title="Claude and GPT models, 5h and 7d">Claude</button>
            </div>
          </div>
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Automatically continue after usage resets</span><span class="cs-desc">When a task hits its usage limit, schedule Continue in the same chat and model for the reset, ahead of later prompts.</span></div>
            <button class="cs-switch" data-role="autoContinueOnLimit" role="switch" aria-checked="true" aria-label="Automatically continue after usage resets" type="button"></button>
          </div>
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Start usage windows early</span><span class="cs-desc" data-role="sessionWarmupDesc">Every 5 hours, sends "respond with 1" to the cheapest model of each connected CLI in the background, so a 5-hour window is nearly always already under way when you start. Subscription sign-ins only: a CLI billed per token through an API key is skipped.</span></div>
            <button class="cs-switch" data-role="sessionWarmup" role="switch" aria-checked="false" aria-label="Start usage windows early" type="button"></button>
          </div>
          <div class="cs-row cs-warmup-status" data-role="sessionWarmupStatusRow" hidden>
            <div class="cs-info"><span class="cs-desc" data-role="sessionWarmupStatus"></span></div>
          </div>
          <div class="cs-cloud-warmup" data-role="cloudWarmupPanel" hidden>
            <span class="cs-title">Cloud warm-up in Google Cloud</span>
            <p class="cs-desc">Clanker no longer offers this, because it keeps a provider sign-in in your Google Cloud project. Remove it to delete that sign-in and everything that was set up for it.</p>
            <p class="cs-desc" role="status" aria-live="polite" data-role="cloudWarmupStatus"></p>
            <div class="cs-actions cs-cloud-actions">
              <button class="cs-btn is-primary" data-role="cloudWarmupRemove" type="button">Remove</button>
              <button class="cs-btn" data-role="cloudWarmupPause" type="button">Pause</button>
              <button class="cs-btn is-quiet" data-role="cloudWarmupRefresh" type="button">Refresh</button>
              <button class="cs-btn is-quiet" data-role="cloudWarmupConsole" type="button">Open Google console</button>
            </div>
          </div>
        </section>

        <details class="cs-card cs-group cs-api-value">
          <summary class="cs-row">
            <span class="cs-icon">${ICON.clock}</span>
            <div class="cs-info"><span class="cs-title">API value</span><span class="cs-desc">Estimated value of your work at pay-per-token prices.</span></div>
            ${ICON.chevron}
          </summary>
          <div class="cs-api-value-body">
            <div class="cs-api-value-grid">
              <div class="cs-api-stat">
                <span class="cs-api-stat-label">Subscription value</span>
                <div class="cs-api-value-total" data-role="apiValueTotal">Loading estimate…</div>
                <div class="cs-desc" data-role="apiValueRange"></div>
              </div>
              <div class="cs-api-stat is-paid" data-role="apiPaidStat">
                <span class="cs-api-stat-label">Paid API keys</span>
                <div class="cs-api-value-total is-paid" data-role="apiPaidTotal">$0</div>
                <div class="cs-desc" data-role="apiPaidSub">No paid API key spend yet</div>
                <div class="cs-apikey-bar cs-api-paid-bar" data-role="apiPaidBar" hidden><i></i></div>
              </div>
            </div>
            <div class="cs-desc" data-role="apiValueChat">Current chat ≈ $0</div>
            <p class="cs-note">Subscription value is an estimate of what your flat-rate plans covered at API prices, not a charge. Paid API keys count token usage at Neon rates; Google’s bill is final.</p>
            <div class="cs-api-value-rows" data-role="apiValueRows"></div>
            <p class="cs-note" data-role="apiValueFoot"></p>
          </div>
        </details>
      </div>
    </div>

    <div class="cs-pane" data-pane="usageHistory" role="tabpanel" hidden>
      <div class="cs-pane-head cs-uh-pane-head">
        <div class="cs-uh-head-copy">
          <h3 class="cs-pane-title">Usage History</h3>
          <p class="cs-pane-sub">Tokens and equivalent API value across time, projects, models, and providers.</p>
        </div>
        <div class="cs-uh-head-tools">
          <div class="cs-uh-seg" role="group" aria-label="Time range" data-role="uhRangeGroup">
            <button type="button" class="cs-uh-seg-btn" data-uh-range="7d" aria-pressed="false">7D</button>
            <button type="button" class="cs-uh-seg-btn" data-uh-range="30d" aria-pressed="true">30D</button>
            <button type="button" class="cs-uh-seg-btn" data-uh-range="all" aria-pressed="false">All</button>
          </div>
          <button type="button" class="cs-btn is-quiet cs-uh-refresh" data-role="uhRefresh" title="Refresh usage history" aria-label="Refresh usage history">${ICON.refresh}</button>
        </div>
      </div>

      <div class="cs-uh-kpis" data-role="uhKpis">
        <div class="cs-uh-kpi">
          <span class="cs-uh-kpi-label">Total tokens</span>
          <div class="cs-uh-kpi-val" data-role="uhTotalTokens">—</div>
          <div class="cs-uh-kpi-sub" data-role="uhTotalTurns">Loading history…</div>
        </div>
        <div class="cs-uh-kpi">
          <span class="cs-uh-kpi-label">Cache efficiency</span>
          <div class="cs-uh-kpi-val" data-role="uhCacheHit">—</div>
          <div class="cs-uh-split-bar" data-role="uhSplitBar" aria-hidden="true"></div>
          <div class="cs-uh-kpi-sub" data-role="uhSplitText">—</div>
        </div>
        <div class="cs-uh-kpi">
          <span class="cs-uh-kpi-label">Equivalent API cost</span>
          <div class="cs-uh-kpi-val" data-role="uhTotalUsd">—</div>
          <div class="cs-uh-kpi-sub" data-role="uhUsdSub">At pay-per-token API rates</div>
        </div>
        <div class="cs-uh-kpi">
          <span class="cs-uh-kpi-label">Cache savings</span>
          <div class="cs-uh-kpi-val is-savings" data-role="uhCacheSavings">—</div>
          <div class="cs-uh-kpi-sub" data-role="uhCacheRate">Saved vs. uncached input</div>
        </div>
        <section class="cs-uh-kpi cs-uh-turns" data-role="uhTurns" aria-label="Token use per turn">
          <div class="cs-uh-turn-metrics">
            <div>
              <span class="cs-uh-kpi-label">Average tokens per turn</span>
              <div class="cs-uh-kpi-val" data-role="uhAverage">—</div>
              <div class="cs-uh-kpi-sub" data-role="uhAverageSub"></div>
            </div>
            <div>
              <span class="cs-uh-kpi-label">Most tokens in one turn</span>
              <div class="cs-uh-kpi-val" data-role="uhPeak">—</div>
              <div class="cs-uh-kpi-sub" data-role="uhPeakSub"></div>
            </div>
          </div>
          <div class="cs-uh-peak" data-role="uhPeakDetail" hidden>
            <div class="cs-uh-peak-meta"><strong>Highest-usage prompt</strong><span data-role="uhPeakMeta"></span></div>
            <div class="cs-uh-prompt" data-role="uhPeakPrompt" dir="auto"></div>
            <div class="cs-uh-peak-split" data-role="uhPeakSplit"></div>
          </div>
        </section>
      </div>

      <div class="cs-grp">
        <section class="cs-card cs-uh-overhead-card" data-role="uhOverheadCard">
          <div class="cs-uh-card-head">
            <div class="cs-uh-card-title-wrap">
              <span class="cs-uh-card-title">Clanker Controller overhead</span>
              <span class="cs-uh-readout" data-role="uhOverheadSub">Exact tokens spent on Clanker guidance &amp; MCP tools</span>
            </div>
            <div class="cs-uh-card-controls">
              <span class="cs-uh-overhead-pill" data-role="uhOverheadPill"></span>
              <button type="button" class="cs-btn is-small is-quiet" data-role="uhOverheadConfigure">Configure Agent Guidance</button>
            </div>
          </div>
          <div class="cs-uh-overhead-kpis" data-role="uhOverheadKpis">
            <div class="cs-uh-overhead-stat">
              <span class="cs-uh-overhead-val" data-role="uhOvTotal">—</span>
              <span class="cs-uh-overhead-lbl" data-role="uhOvTotalSub">Total Clanker tokens</span>
            </div>
            <div class="cs-uh-overhead-stat">
              <span class="cs-uh-overhead-val" data-role="uhOvText">—</span>
              <span class="cs-uh-overhead-lbl" data-role="uhOvTextSub">Text guidance</span>
            </div>
            <div class="cs-uh-overhead-stat">
              <span class="cs-uh-overhead-val" data-role="uhOvMcp">—</span>
              <span class="cs-uh-overhead-lbl" data-role="uhOvMcpSub">MCP tool schemas</span>
            </div>
            <div class="cs-uh-overhead-stat">
              <span class="cs-uh-overhead-val" data-role="uhOvUsd">—</span>
              <span class="cs-uh-overhead-lbl" data-role="uhOvUsdSub">Equivalent API cost</span>
            </div>
          </div>
          <div class="cs-uh-overhead-body" data-role="uhOverheadBody"></div>
          <div class="cs-uh-overhead-foot" data-role="uhOverheadFoot"></div>
        </section>
      </div>

      <div class="cs-grp">
        <section class="cs-card cs-uh-chart-card">
          <div class="cs-uh-card-head">
            <div class="cs-uh-card-title-wrap">
              <span class="cs-uh-card-title" data-role="uhChartTitle">Token usage over time</span>
              <span class="cs-uh-readout" data-role="uhReadout"></span>
            </div>
            <div class="cs-uh-card-controls">
              <div class="cs-uh-seg" role="group" aria-label="Chart metric" data-role="uhMetricGroup">
                <button type="button" class="cs-uh-seg-btn" data-uh-metric="tokens" aria-pressed="true">Tokens</button>
                <button type="button" class="cs-uh-seg-btn" data-uh-metric="cost" aria-pressed="false">Cost</button>
              </div>
              <div class="cs-uh-seg" role="group" aria-label="Chart stacking" data-role="uhStackGroup">
                <button type="button" class="cs-uh-seg-btn" data-uh-stack="provider" aria-pressed="true">Provider</button>
                <button type="button" class="cs-uh-seg-btn" data-uh-stack="type" aria-pressed="false">In/Out/Cache</button>
              </div>
            </div>
          </div>
          <div class="cs-uh-chart-wrap" data-role="uhChartWrap"></div>
          <div class="cs-uh-legend" data-role="uhLegend"></div>
        </section>
      </div>

      <div class="cs-grp">
        <section class="cs-card cs-uh-table-card cs-uh-machines-card" data-role="uhMachinesCard">
          <div class="cs-uh-card-head">
            <div class="cs-uh-card-title-wrap">
              <span class="cs-uh-card-title" data-role="uhMachinesTitle">Token usage by machine</span>
              <span class="cs-uh-readout" data-role="uhMachinesSub"></span>
            </div>
          </div>
          <div class="cs-uh-table cs-uh-machines-table" data-role="uhMachinesTable"></div>
        </section>
      </div>

      <div class="cs-grp">
        <div class="cs-uh-proj-charts">
          <section class="cs-card cs-uh-mini-card">
            <div class="cs-uh-card-head">
              <div class="cs-uh-card-title-wrap">
                <span class="cs-uh-card-title">Project token share</span>
                <span class="cs-uh-readout" data-role="uhDonutSub">Top projects vs. rest</span>
              </div>
            </div>
            <div class="cs-uh-donut-body" data-role="uhDonutWrap"></div>
          </section>
          <section class="cs-card cs-uh-mini-card">
            <div class="cs-uh-card-head">
              <div class="cs-uh-card-title-wrap">
                <span class="cs-uh-card-title" data-role="uhDistTitle">Distribution across projects</span>
                <span class="cs-uh-readout" data-role="uhDistReadout">Ranked from highest to lowest</span>
              </div>
              <div class="cs-uh-seg" role="group" aria-label="Distribution scale" data-role="uhScaleGroup">
                <button type="button" class="cs-uh-seg-btn" data-uh-scale="linear" aria-pressed="false">Lin</button>
                <button type="button" class="cs-uh-seg-btn" data-uh-scale="log" aria-pressed="true">Log</button>
              </div>
            </div>
            <div class="cs-uh-dist-wrap" data-role="uhDistWrap"></div>
            <div class="cs-uh-extremes" data-role="uhExtremes"></div>
          </section>
        </div>
      </div>

      <div class="cs-grp">
        <section class="cs-card cs-uh-table-card cs-uh-projects-card">
          <div class="cs-uh-card-head">
            <div class="cs-uh-card-title-wrap">
              <span class="cs-uh-card-title" data-role="uhProjectsTitle">Token usage by project</span>
              <span class="cs-uh-readout" data-role="uhProjectsSub"></span>
            </div>
            <div class="cs-uh-card-controls">
              <input type="search" class="cs-uh-search" data-role="uhProjectFilter" placeholder="Filter projects…" aria-label="Filter projects">
              <div class="cs-uh-seg" role="group" aria-label="Sort projects" data-role="uhProjectSort">
                <button type="button" class="cs-uh-seg-btn" data-uh-psort="most" aria-pressed="true">Most</button>
                <button type="button" class="cs-uh-seg-btn" data-uh-psort="least" aria-pressed="false">Least</button>
                <button type="button" class="cs-uh-seg-btn" data-uh-psort="name" aria-pressed="false">A–Z</button>
              </div>
            </div>
          </div>
          <div class="cs-uh-table cs-uh-projects-table" data-role="uhProjectsTable"></div>
          <div class="cs-uh-projects-foot" data-role="uhProjectsFoot"></div>
        </section>
      </div>

      <div class="cs-grp">
        <section class="cs-card cs-uh-table-card">
          <div class="cs-uh-card-head">
            <span class="cs-uh-card-title">Breakdown by model &amp; provider</span>
            <div class="cs-uh-seg" role="group" aria-label="Breakdown grouping" data-role="uhGroupBy">
              <button type="button" class="cs-uh-seg-btn" data-uh-group="model" aria-pressed="true">Models</button>
              <button type="button" class="cs-uh-seg-btn" data-uh-group="provider" aria-pressed="false">Providers</button>
            </div>
          </div>
          <div class="cs-uh-table" data-role="uhTable"></div>
        </section>
      </div>

      <div class="cs-grp">
        <details class="cs-card cs-group cs-uh-comp-card" data-role="uhCompDetails">
          <summary class="cs-row">
            <span class="cs-icon">${ICON.layers}</span>
            <div class="cs-info">
              <span class="cs-title">By work component</span>
              <span class="cs-desc" data-role="uhCompSub">Categorized by chat work context (Interface, Backend, Research, Testing, CAD…).</span>
            </div>
            ${ICON.chevron}
          </summary>
          <div class="cs-uh-comp-body" data-role="uhCompTable"></div>
        </details>
      </div>

      <p class="cs-note cs-uh-foot" data-role="uhFoot"></p>
    </div>

    <div class="cs-pane" data-pane="safety" role="tabpanel" hidden>
      <div class="cs-pane-head"><h3 class="cs-pane-title">Safety &amp; Privacy</h3><p class="cs-pane-sub">Execution permissions, Secure Text Transfer keys, loop compliance, and telemetry.</p></div>
      <div class="cs-grp">
        <div class="cs-grp-head"><span class="cs-grp-title">Permissions</span></div>
        <section class="cs-card">
          <div class="cs-row cs-row-wrap">
            <div class="cs-info">
              <span class="cs-title">Execution mode</span>
              <span class="cs-desc" data-role="permissionDesc">Execution permissions for every agent: CLIs, ACP agents, and Dots.</span>
            </div>
            <div class="permission-mode-picker pill-track" role="radiogroup" aria-label="Permission mode">
              <button class="permission-pill" data-mode="ask" type="button" title="Ask when the provider can show approval prompts; headless Gemini skips blocked actions">Ask</button>
              <button class="permission-pill" data-mode="auto" type="button" title="Claude and Codex review each action automatically. Copilot and Grok approve everything, like Full Access.">Auto</button>
              <button class="permission-pill" data-mode="fullAccess" type="button" title="Full execution access without confirmation prompts">Full Access</button>
            </div>
          </div>
          <div class="cs-permission-support" data-role="permissionSupport">
            <div class="cs-support-item">
              <span class="cs-support-name" data-agent="claude">${LOGO.claude}Claude Code</span>
              <span class="cs-support-status is-ok" data-role="claudePerm">Supported</span>
            </div>
            <div class="cs-support-item">
              <span class="cs-support-name" data-agent="codex">${LOGO.codex}Codex</span>
              <span class="cs-support-status is-ok" data-role="codexPerm">Supported</span>
            </div>
            <div class="cs-support-item">
              <span class="cs-support-name" data-agent="gemini">${LOGO.gemini}Gemini (Antigravity)</span>
              <span class="cs-support-status is-ok" data-role="geminiPerm">Supported</span>
            </div>
            <div class="cs-support-item">
              <span class="cs-support-name" data-agent="copilot">${LOGO.copilot || ICON.cube}GitHub Copilot</span>
              <span class="cs-support-status is-ok" data-role="copilotPerm">Supported</span>
            </div>
            <div class="cs-support-item">
              <span class="cs-support-name" data-agent="grok">${LOGO.grok}Grok</span>
              <span class="cs-support-status is-ok" data-role="grokPerm">Supported</span>
            </div>
            <div class="cs-support-item">
              <span class="cs-support-name" data-agent="acp">${ICON.plug}ACP agents</span>
              <span class="cs-support-status is-ok" data-role="acpPerm">Supported</span>
            </div>
            <div class="cs-support-item">
              <span class="cs-support-name" data-agent="dots">${LOGO.dots}Dots</span>
              <span class="cs-support-status is-ok" data-role="dotsPerm">Supported</span>
            </div>
          </div>
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Confirm external links</span><span class="cs-desc" id="cs-confirm-links-desc">Ask before opening links from chat. When off, links open directly.</span></div>
            <button class="cs-switch" data-role="confirmExternalLinks" role="switch" aria-checked="false" aria-label="Confirm external links" aria-describedby="cs-confirm-links-desc" type="button"></button>
          </div>
        </section>
      </div>
      <div class="cs-grp">
        <div class="cs-grp-head"><span class="cs-grp-title">Policy Verification</span></div>
        <section class="cs-card">
          <div class="cs-row">
            <div class="cs-info">
              <span class="cs-title">Verify prompts with a policy script</span>
              <span class="cs-desc">Run a company script before every prompt leaves this editor (works across Claude, Codex, Gemini, Copilot, and ACP). Pairs with Open Knowledge Format (OKF) repos linked in Knowledge.</span>
            </div>
            <button class="cs-switch" data-role="policyHookEnabled" role="switch" aria-checked="false" aria-label="Verify prompts with a policy script" type="button"></button>
          </div>
          <div class="cs-row cs-policy-hook-row" data-role="policyHookConfig" hidden>
            <div class="cs-info">
              <span class="cs-title">Policy script command</span>
              <span class="cs-desc">Receives prompt JSON on stdin (<code>prompt</code>, <code>agent</code>, <code>workspace</code>, <code>knowledgeDirs</code>). Exit <code>0</code> allows (optional JSON <code>{"context":"…"}</code> injects policy context); non-zero blocks with <code>stderr</code>.</span>
            </div>
            <div class="cs-policy-hook-controls">
              <input class="cs-apikeys-input cs-policy-hook-input" data-role="policyHookCommand" type="text" placeholder="./scripts/check-policy.sh" aria-label="Policy verification script command" autocomplete="off" spellcheck="false">
              <button class="cs-btn is-small" data-role="policyHookBrowse" type="button">Browse…</button>
              <button class="cs-btn is-small is-primary" data-role="policyHookSave" type="button">Save</button>
            </div>
          </div>
        </section>
      </div>
      <div class="cs-grp">
        <div class="cs-grp-head"><span class="cs-grp-title">Loops &amp; Data Privacy</span></div>
        <section class="cs-card">
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">EU compliance check in loops</span><span class="cs-desc">One more scout and free text checks look for GDPR and TDDDG indicators: remote fonts, trackers, CDNs, embeds, a missing imprint or privacy page, forms without a notice, personal data in logs. They are listed for you to judge and never fixed automatically.</span></div>
            <button class="cs-switch" data-role="complianceScout" role="switch" aria-checked="true" aria-label="EU compliance check in loops" type="button"></button>
          </div>
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Hide personal data from cloud models</span><span class="cs-desc">Before a loop sends project text to a cloud model, real-looking e-mail addresses, IBANs and phone numbers are replaced with placeholders. Your files and the loop's private copy keep the real values.</span></div>
            <button class="cs-switch" data-role="complianceRedact" role="switch" aria-checked="true" aria-label="Hide personal data from cloud models" type="button"></button>
          </div>
        </section>
        <p class="cs-note">The EU check lists indicators for you to judge. It is technical guidance, not legal advice.</p>
      </div>
      <div class="cs-grp" data-role="secureTransferGroup">
        <div class="cs-grp-head"><span class="cs-grp-title">Secure Text Transfer</span></div>
        <section class="cs-card cs-st-card" data-role="secureTransferCard">
          <div class="cs-row cs-row-wrap">
            <div class="cs-info">
              <span class="cs-title">Keys &amp; encrypted files</span>
              <span class="cs-desc">Generate an age X25519 key pair or decrypt a .age file strictly in memory. Clanker never stores your private key or decrypted text.</span>
            </div>
            <div class="cs-ractions cs-st-actions">
              <button class="cs-btn is-small" data-role="stCreateKeyBtn" type="button">${ICON.key}<span>Create my key pair</span></button>
              <button class="cs-btn is-small" data-role="stOpenFileBtn" type="button">${ICON.lock}<span>Open an encrypted file</span></button>
            </div>
          </div>
          <div class="cs-row cs-st-recipients-block">
            <div class="cs-st-recipients-head">
              <div class="cs-info">
                <span class="cs-title">Recipients</span>
                <span class="cs-desc">Saved public keys (age1…) appear in the Secure Text Transfer dropdown.</span>
              </div>
              <span class="cs-st-count" data-role="stRecipientCount"></span>
            </div>
            <div class="cs-st-list" data-role="stRecipientsList" role="list"></div>
            <form class="cs-st-add-form" data-role="stAddForm" autocomplete="off" novalidate>
              <input class="cs-apikeys-input cs-st-name-input" data-role="stAddName" type="text" maxlength="60" placeholder="Name (e.g. Sam)" aria-label="Recipient name" autocomplete="off" spellcheck="false">
              <input class="cs-apikeys-input cs-st-key-input" data-role="stAddKey" type="text" placeholder="age1… public key" aria-label="Recipient age public key" autocomplete="off" spellcheck="false" autocapitalize="off">
              <button class="cs-btn is-small is-primary" data-role="stAddBtn" type="submit" disabled>Add</button>
            </form>
            <p class="cs-st-status" data-role="stAddStatus" role="status" aria-live="polite"></p>
          </div>
        </section>
        <p class="cs-note">Only public keys (age1…) are stored locally. Keep private keys (AGE-SECRET-KEY-1…) in your password manager.</p>
      </div>
      <div class="cs-grp" data-role="secretDropGroup">
        <div class="cs-grp-head"><span class="cs-grp-title">Secret Drop</span></div>
        <section class="cs-card cs-sd-card" data-role="secretDropCard">
          <div class="cs-row cs-row-wrap">
            <div class="cs-info">
              <span class="cs-title">Agent secrets (OS keychain)</span>
              <span class="cs-desc">Values stay in VS Code SecretStorage and never enter chat. Agents only see the name and must ask your approval before every run.</span>
            </div>
            <div class="cs-ractions cs-sd-actions">
              <button class="cs-btn is-small is-primary" data-role="sdAddBtn" type="button">${ICON.plus}<span>Add secret…</span></button>
            </div>
          </div>
          <div class="cs-row cs-sd-list-block">
            <div class="cs-sd-subhead">
              <div class="cs-info">
                <span class="cs-title">Stored secrets</span>
                <span class="cs-desc">Invoke from any agent turn with <code>clanker-secret run NAME -- &lt;command&gt;</code>.</span>
              </div>
              <span class="cs-sd-count" data-role="sdSecretCount"></span>
            </div>
            <div class="cs-sd-list" data-role="sdSecretsList" role="list"></div>
            <p class="cs-sd-status" data-role="sdStatus" role="status" aria-live="polite"></p>
          </div>
          <div class="cs-row cs-sd-audit-block">
            <details class="cs-sd-audit" data-role="sdAuditDetails">
              <summary class="cs-sd-audit-summary">
                <span class="cs-sd-audit-title">${ICON.chevron}<span>Recent audit log</span></span>
                <span class="cs-sd-count" data-role="sdAuditCount"></span>
              </summary>
              <div class="cs-sd-audit-list" data-role="sdAuditList" role="list"></div>
            </details>
          </div>
        </section>
        <p class="cs-note">An approved run receives the secret only in that child process’s environment and output is scrubbed. A command you approve could still send it externally.</p>
      </div>
      <div class="cs-grp">
        <div class="cs-grp-head"><span class="cs-grp-title">Telemetry</span></div>
        <section class="cs-card">
          <div class="cs-row cs-row-wrap">
            <div class="cs-info"><span class="cs-title">CLI telemetry</span><span class="cs-desc" id="cs-cli-telemetry-desc">On (default) respects each CLI's own settings. Turn off to block Codex, Claude Code, GitHub Copilot, Grok, cloudflared, and Agy survey telemetry. Reload the editor to apply changes to running sessions. Agy's account-level telemetry has no CLI override in headless mode: toggle Enable Telemetry in agy /config.</span></div>
            <div class="cs-ractions">
              <button class="cs-btn is-small" data-role="openAgyConfig" type="button" title="Open agy in a VS Code terminal so you can type /config and toggle Enable Telemetry">Open Agy /config</button>
              <button class="cs-switch" data-role="cliTelemetry" role="switch" aria-checked="true" aria-label="CLI telemetry" aria-describedby="cs-cli-telemetry-desc" type="button"></button>
            </div>
          </div>
        </section>
      </div>
    </div>

    <div class="cs-pane" data-pane="developer" role="tabpanel" hidden>
      <div class="cs-pane-head"><h3 class="cs-pane-title">Developer</h3><p class="cs-pane-sub">Generative UI experiments, event diagnostics, raw agent logs, and recovery.</p></div>
      <div class="cs-grp">
        <div class="cs-grp-head"><span class="cs-grp-title">Experimental</span></div>
        <section class="cs-card">
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Let AI invent generative UI</span><span class="cs-desc">Encourages agents to design and render bespoke inline visuals from scratch inside Clanker’s zero-network sandbox (<code>clanker-widget</code>) instead of sticking to preset JSON blocks. Click <b>Promote</b> on any invention you love to turn it into a permanent Clanker block.</span></div>
            <button class="cs-switch" data-role="experimentalFreeformUi" role="switch" aria-checked="false" aria-label="Let AI invent generative UI" type="button"></button>
          </div>
        </section>
      </div>
      <div class="cs-grp">
        <div class="cs-grp-head"><span class="cs-grp-title">Diagnostics</span></div>
        <section class="cs-card">
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Flag unrendered provider events</span><span class="cs-desc">Mark events, content blocks, or tool shapes a CLI sends that Clanker does not render yet right inside the chat. Unique schemas (keys and types only, never file contents) are always recorded locally in unrendered-events.json.</span></div>
            <button class="cs-switch" data-role="flagUnrenderedEvents" role="switch" aria-checked="false" aria-label="Flag unrendered provider events" type="button"></button>
          </div>
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Formatting log</span><span class="cs-desc">Save formatter input and output for dictation and Polish on this computer.</span></div>
            <div class="cs-ractions">
              <button class="cs-btn is-small" data-role="openFormattingLog" type="button">Open log</button>
              <button class="cs-switch" data-role="formattingLog" role="switch" aria-checked="false" aria-label="Record formatting samples" type="button"></button>
            </div>
          </div>
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Agent terminal</span><span class="cs-desc">Raw session output, for debugging.</span></div>
            <button class="cs-btn" data-role="openTerminal" type="button">Open</button>
          </div>
        </section>
      </div>
      <div class="cs-grp">
        <div class="cs-grp-head"><span class="cs-grp-title">Configuration &amp; Recovery</span></div>
        <section class="cs-card">
          <div class="cs-row cs-row-wrap">
            <div class="cs-info"><span class="cs-title">External CLI sessions</span><span class="cs-desc">Scan and import chats started outside Clanker in Claude Code, Codex, Antigravity, GitHub Copilot CLI, or OpenCode. Strictly read-only — continues with native session resume.</span></div>
            <button class="cs-btn is-small" data-role="openExternalSessions" type="button">Scan &amp; import…</button>
          </div>
          <div class="cs-row cs-row-wrap">
            <div class="cs-info"><span class="cs-title">Recommended settings</span><span class="cs-desc">Apply recommendations to settings you haven’t set. This can enable editor shortcuts, open Clanker on startup, apply Linux memory limits, update idle CLIs, warm usage windows, set Clean detail level (2), and use Groq for missing chat titles when connected.</span></div>
            <button class="cs-btn is-small" data-role="applyRecommendedSettings" type="button">Apply recommendations</button>
          </div>
          <p class="cs-status cs-status-flush" data-role="recommendedSettingsStatus" role="status" aria-live="polite"></p>
          <div class="cs-row cs-row-wrap">
            <div class="cs-info"><span class="cs-title">Settings file</span><span class="cs-desc">All Clanker settings as one JSON file. Saving it applies the change at once, and agents can edit it to fix a setting for you.</span></div>
            <div class="cs-ractions">
              <button class="cs-btn is-small" data-role="settingsFileExport" type="button">Export</button>
              <button class="cs-btn is-small" data-role="settingsFileEdit" type="button">Edit</button>
              <button class="cs-btn is-small" data-role="settingsFileImport" type="button">Import</button>
            </div>
          </div>
          <p class="cs-status cs-status-flush" data-role="settingsFileStatus" role="status" aria-live="polite"></p>
          <div class="cs-row cs-row-wrap">
            <div class="cs-info"><span class="cs-title">Reset &amp; repair</span><span class="cs-desc">Something broken? <b>Repair</b> clears leftovers of a crash, sets damaged files aside and looks up your CLIs again. <b>Reset</b> puts every setting back to its default and saves the old ones first. Neither touches your chats, projects or accounts.</span></div>
            <div class="cs-ractions">
              <button class="cs-btn is-small" data-role="repairClanker" type="button">${ICON.reset}<span>Repair</span></button>
              <button class="cs-btn is-small is-danger" data-role="resetClanker" type="button">${ICON.trash}<span>Reset…</span></button>
            </div>
          </div>
          <p class="cs-status cs-status-flush" data-role="repairStatus" role="status" aria-live="polite"></p>
        </section>
      </div>
    </div>

    <div class="cs-pane" data-pane="typing" role="tabpanel" hidden>
      <div class="cs-pane-head"><h3 class="cs-pane-title">Typing</h3><p class="cs-pane-sub">Suggestions, spelling, and grammar while you write a prompt.</p></div>
      <div class="cs-grp">
        <div class="cs-grp-head"><span class="cs-grp-title">Suggestions</span></div>
        <section class="cs-card cs-typing">
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Typing suggestions</span><span class="cs-desc">Master switch for all typing suggestions. Your style, local model, and cloud fallback stay saved when turned off.</span></div>
            <button class="cs-switch" data-role="typingSuggestions" role="switch" aria-checked="false" aria-label="Typing suggestions" type="button"></button>
          </div>
          <div class="cs-row cs-row-wrap" data-typing-sub>
            <div class="cs-info"><span class="cs-title">Suggestion style</span><span class="cs-desc">Instant local word completions use your dictionary, open file identifiers, and recent prompts — even with models off. Tab accepts the first suggestion.</span></div>
            <select class="cs-select" data-role="typingPrediction" aria-label="Suggestion style"><option value="ghost">Ghost text</option><option value="pills">Pills</option><option value="both">Both</option></select>
          </div>
          <div class="cs-row cs-row-wrap cs-phrase-row" data-typing-sub>
            <div class="cs-phrase-choice">
              <label class="cs-title" for="cs-phrase-model">Local phrase model</label>
              <select id="cs-phrase-model" class="cs-select" data-role="typingModel" aria-describedby="cs-phrase-hint"><option value="off">Off</option></select>
            </div>
            <span id="cs-phrase-hint" class="cs-desc" data-role="typingModelHint">Suggest longer phrases on this device.</span>
            <span class="cs-typing-model" data-role="typingModelActions" hidden>
              <span class="cs-tag" data-role="typingModelStatus" role="status"></span>
              <button type="button" class="cs-btn is-small" data-role="typingInstall">Download</button>
            </span>
          </div>
          <div class="cs-row cs-row-wrap" data-typing-sub>
            <div class="cs-info"><span class="cs-title">Cloud fallback</span><span class="cs-desc">Sends the end of your draft when the local model has no phrase. Private projects stay local.</span></div>
            <select class="cs-select" data-role="typingFallback" aria-label="Cloud fallback"><option value="off">Off</option><option value="groq">Groq</option><option value="cloudflare-chat">Workers AI</option></select>
          </div>
        </section>
      </div>
      <div class="cs-grp">
        <div class="cs-grp-head"><span class="cs-grp-title">Checks</span></div>
        <section class="cs-card cs-typing">
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Spelling</span><span class="cs-desc">Checks English and German locally. Dictionaries download on first use. Words in your dictionary are never flagged.</span></div>
            <button class="cs-switch" data-role="typingSpelling" role="switch" aria-checked="false" aria-label="Spelling" type="button"></button>
          </div>
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Grammar</span><span class="cs-desc">Checks finished sentences with your local LanguageTool server on port 8081.</span></div>
            <button class="cs-switch" data-role="typingGrammar" role="switch" aria-checked="false" aria-label="Grammar" type="button"></button>
          </div>
          <div class="cs-row cs-row-wrap" data-role="typingLanguageRow" hidden>
            <div class="cs-info"><span class="cs-title">Grammar language</span></div>
            <select class="cs-select" data-role="typingGrammarLanguage" aria-label="Grammar language"><option value="auto">Detect automatically</option><option value="en-US">English</option><option value="de-DE">German</option></select>
          </div>
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Dictionary</span><span class="cs-desc">Shared with dictation. Add names and project terms in Voice.</span></div>
            <button class="cs-btn is-small" data-role="typingOpenDictionary" type="button">Open</button>
          </div>
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Formatting prompt</span><span class="cs-desc">Customize how Polish and voice dictation clean up your drafts.</span></div>
            <button class="cs-btn is-small" data-role="typingOpenFormattingPrompt" type="button">Edit in Voice</button>
          </div>
        </section>
      </div>
    </div>

    <div class="cs-pane" data-pane="voice" role="tabpanel" hidden>
      <div class="cs-pane-head"><h3 class="cs-pane-title">Voice</h3><p class="cs-pane-sub">Dictation hotkey, microphone, transcription, and dictionary.</p></div>
      <div class="cs-pane-body">
      <div class="cs-grp">
        <div class="cs-grp-head"><span class="cs-grp-title">Hotkey</span></div>
        <section class="cs-card cs-hotkey-card">
          <div class="cs-row cs-row-wrap cs-hotkey-row">
            <div class="cs-info">
              <span class="cs-title-line"><span class="cs-title">Dictation hotkey</span><span class="cs-hotkey-layer" data-role="hotkeyLayer"></span></span>
              <span class="cs-desc" data-role="hotkeyDesc">Dictate from anywhere, without the mic button.</span>
              <span class="cs-hotkey-status" data-role="hotkeyStatus" role="status" aria-live="polite" hidden></span>
            </div>
            <div class="cs-ractions cs-hotkey-actions">
              <button class="cs-btn cs-keycap" data-role="hotkeyBtn" type="button">Set hotkey</button>
              <button class="cs-btn is-small" data-role="hotkeyTest" type="button">Test</button>
              <button class="cs-btn is-quiet is-small" data-role="hotkeyClear" type="button" hidden>Clear</button>
            </div>
          </div>
          <div class="cs-hotkey-diag" data-role="hotkeyDiag">
            <div class="cs-hotkey-probe" data-role="hotkeyProbe" hidden></div>
            <div class="cs-hotkey-conflicts" data-role="hotkeyConflicts" hidden></div>
          </div>
          <div class="cs-hotkey-linux" data-role="hotkeyLinux" hidden>
            <div class="cs-info">
              <span class="cs-title">Global shortcut</span>
              <span class="cs-desc" data-role="hotkeyLinuxText"></span>
            </div>
            <div class="cs-hotkey-linux-actions">
              <button class="cs-btn is-small is-primary" data-role="hotkeyPortalSetup" type="button" hidden>Set up global shortcut</button>
              <button class="cs-btn is-small" data-role="hotkeyPortalChange" type="button" hidden>Change…</button>
              <button class="cs-btn is-small" data-role="hotkeyCopyScript" type="button">Copy script path</button>
              <button class="cs-btn is-small is-quiet" data-role="hotkeyEditorLink" type="button">Editor shortcut…</button>
            </div>
            <details class="cs-hotkey-steps" data-role="hotkeyLinuxSteps">
              <summary>${ICON.chevron}<span>Set it up by hand in KDE or GNOME</span></summary>
              <p class="cs-desc" data-role="hotkeyLinuxStepsText"></p>
            </details>
          </div>
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Hotkey behavior</span><span class="cs-desc" data-role="modeDesc"></span></div>
            <div class="voice-mode-picker pill-track" role="radiogroup" aria-label="Hotkey behavior">
              <button class="mode-pill" data-mode="toggle" type="button">Press to talk</button>
              <button class="mode-pill" data-mode="hold" type="button">Hold to talk</button>
            </div>
          </div>
        </section>
      </div>

      <div class="cs-grp">
        <div class="cs-grp-head"><span class="cs-grp-title">Recording</span></div>
        <section class="cs-card">
          <div class="cs-row cs-row-wrap cs-mic-row">
            <div class="cs-info"><span class="cs-title">Microphone</span><span class="cs-desc" data-role="micDesc">Used for dictation. A change applies to the next recording.</span></div>
            <div class="cs-mic-controls">
              <div class="cs-dd" data-role="micSelect">
                <button class="cs-dd-trigger" type="button" aria-haspopup="listbox" aria-expanded="false" aria-label="Microphone"><span class="cs-dd-value"></span>${ICON.chevron}</button>
                <div class="cs-dd-menu" role="listbox" aria-label="Microphone" hidden></div>
              </div>
              <button class="cs-btn is-small cs-mic-test-btn" data-role="micTestBtn" type="button" aria-pressed="false">Test mic</button>
            </div>
            <div class="cs-mic-test-panel" data-role="micTestPanel" hidden>
              <div class="cs-mic-meter" data-role="micTestMeterTrack" aria-hidden="true"><i class="cs-mic-meter-fill" data-role="micTestMeter"></i></div>
              <span class="cs-mic-test-status" data-role="micTestStatus" role="status"></span>
            </div>
          </div>
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Recording sounds</span><span class="cs-desc">A short tone when the microphone goes live and when it stops.</span></div>
            <button class="cs-switch" data-role="voiceSounds" role="switch" aria-checked="true" aria-label="Recording sounds" type="button"></button>
          </div>
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Pause background media</span><span class="cs-desc">Pause music and videos while you talk, then resume when recording ends. Works with Windows media controls and Linux MPRIS players.</span></div>
            <button class="cs-switch" data-role="voicePauseMedia" role="switch" aria-checked="true" aria-label="Pause background media" type="button"></button>
          </div>
        </section>
      </div>

      <div class="cs-grp">
        <div class="cs-grp-head"><span class="cs-grp-title">Transcription</span></div>
        <section class="cs-card cs-voice-engine" data-role="voiceEngine">
          <div class="cs-row cs-row-wrap">
            <div class="cs-info"><span class="cs-title">Dictation mode</span><span class="cs-desc" data-role="voiceDeliveryDesc">Records your full prompt, then cleans and formats it through the LLM layer.</span></div>
            <div class="voice-delivery-picker pill-track" role="radiogroup" aria-label="Dictation mode">
              <button class="delivery-pill active" data-delivery="formatted" type="button">Format with LLM</button>
              <button class="delivery-pill" data-delivery="live" type="button">Live transcription</button>
            </div>
          </div>
          <div class="cs-row cs-row-wrap">
            <div class="cs-info"><span class="cs-title">Transcription engine</span><span class="cs-desc" data-role="voiceProviderDesc">Fast cloud transcription via Groq.</span></div>
            <div class="voice-provider-picker pill-track" role="radiogroup" aria-label="Transcription backend">
              <button class="provider-pill active" data-provider="groq" type="button">Groq</button>
              <button class="provider-pill" data-provider="cloudflare" type="button">Cloudflare</button>
              <button class="provider-pill" data-provider="custom" type="button">Server</button>
              <button class="provider-pill" data-provider="local" type="button">Local</button>
            </div>
          </div>
          <div class="cs-row cs-row-wrap" data-role="voiceGroqModelRow">
            <div class="cs-info"><span class="cs-title">Groq Whisper model</span><span class="cs-desc">Large v3 Turbo is fastest; Large v3 offers slightly higher accuracy. Automatically falls back to Cloudflare or Custom if Groq hits its daily cap.</span></div>
            <select class="cs-select cs-voice-select" data-role="voiceGroqModel" aria-label="Groq Whisper model">
              <option value="whisper-large-v3-turbo">Large v3 Turbo · Fast</option>
              <option value="whisper-large-v3">Large v3 · Accurate</option>
            </select>
          </div>
          <div class="cs-row cs-row-wrap" data-role="voiceCloudflarePanel" hidden>
            <div class="cs-info">
              <div class="cs-title-line"><span class="cs-title">Cloudflare Workers AI model</span><span class="cs-tag" data-role="voiceCfTag">Not connected</span></div>
              <span class="cs-desc">Uses your Cloudflare Account ID &amp; API token from Auto-Routing. Deepgram Nova-3 supports native WebSocket live streaming with punctuation.</span>
            </div>
            <select class="cs-select cs-voice-select" data-role="voiceCloudflareModel" aria-label="Cloudflare speech model">
              <option value="@cf/openai/whisper-large-v3-turbo">Whisper Large v3 Turbo</option>
              <option value="@cf/deepgram/nova-3">Deepgram Nova-3 · Live</option>
            </select>
          </div>
          <div class="cs-voice-custom" data-role="voiceCustomPanel" hidden>
            <div class="cs-row cs-row-wrap">
              <div class="cs-info">
                <div class="cs-title-line"><span class="cs-title">Voice server</span><span class="cs-tag" data-role="customProviderTag">Not configured</span></div>
                <span class="cs-desc">Paste an IP, host:port, or URL — port <code>8378</code>, <code>/v1</code>, and model are detected automatically.</span>
              </div>
              <div class="cs-actions cs-voice-connect-bar">
                <input class="cs-field cs-voice-url-field" data-role="customProviderUrl" type="text" inputmode="url" placeholder="100.x.x.x:8378 or https://…" autocomplete="off" spellcheck="false" aria-label="Voice server address or URL">
                <button class="cs-btn is-quiet is-small" data-role="customProviderScan" type="button" title="Scan this computer and paired Tailscale/LAN peers for a running voice server">Scan</button>
                <button class="cs-btn is-primary is-small" data-role="customProviderConnect" type="button">Connect</button>
              </div>
            </div>
            <div class="cs-voice-discovered" data-role="voiceServerDiscovered" hidden></div>
            <p class="cs-status" data-role="customProviderStatus" role="status"></p>
            <details class="cs-voice-advanced" data-role="voiceServerAdvanced">
              <summary class="cs-voice-host-summary">Auth &amp; model overrides</summary>
              <div class="cs-voice-advanced-body">
                <div class="cs-row cs-row-wrap">
                  <div class="cs-info"><span class="cs-title">Bearer token / API key</span><span class="cs-desc" data-role="customProviderKeyDesc">Optional on Tailscale/LAN. Stored in SecretStorage and synced to your devices.</span></div>
                  <div class="cs-actions">
                    <input class="cs-field" data-role="customProviderKey" type="password" placeholder="Optional token or API key…" autocomplete="new-password" data-1p-ignore data-lpignore="true" spellcheck="false" aria-label="Custom provider API key">
                    <button class="cs-btn is-quiet is-small" data-role="customProviderClearKey" type="button" hidden>Remove key</button>
                  </div>
                </div>
                <div class="cs-row cs-row-wrap">
                  <div class="cs-info"><span class="cs-title">Model overrides</span><span class="cs-desc">Auto-detected on Connect. Override only if your server hosts multiple models.</span></div>
                  <div class="cs-actions">
                    <input class="cs-field" data-role="customProviderWhisper" type="text" placeholder="parakeet-tdt-0.6b-v3" autocomplete="off" spellcheck="false" aria-label="Custom transcription model">
                    <input class="cs-field" data-role="customProviderChat" type="text" placeholder="Optional chat model" autocomplete="off" spellcheck="false" aria-label="Custom chat model">
                    <button class="cs-btn is-quiet is-small" data-role="customProviderSave" type="button">Save overrides</button>
                  </div>
                </div>
              </div>
            </details>
            <details class="cs-voice-host-guide">
              <summary class="cs-voice-host-summary">Don&rsquo;t have a server yet? Host Parakeet on Unraid / Docker</summary>
              <div class="cs-voice-host-body">
                <p class="cs-voice-host-note">Runs <code>parakeet-tdt-0.6b-v3</code> once on port <code>8378</code> and caches the ~672 MB model in <code>/data</code> (map to <code>/mnt/user/appdata/clanker-voice</code> on Unraid). Bind to your Tailscale IP to keep it private.</p>
                <div class="cs-voice-host-cmd">
                  <code data-role="voiceServerDockerCmd">docker compose -f deploy/voice-server/docker-compose.yml up -d --build</code>
                  <button class="cs-btn is-quiet is-small" data-role="voiceServerCopyDocker" type="button">Copy</button>
                </div>
                <div class="cs-voice-host-cmd">
                  <code data-role="voiceServerNodeCmd">npm run voice:server -- --port 8378</code>
                  <button class="cs-btn is-quiet is-small" data-role="voiceServerCopyNode" type="button">Copy</button>
                </div>
              </div>
            </details>
          </div>
          <div class="cs-voice-local" data-role="voiceLocalPanel" hidden>
            <div class="cs-row">
              <div class="cs-info">
                <div class="cs-title-line"><span class="cs-title">Local model</span><span class="cs-tag" data-role="voiceLocalTag">Not installed</span></div>
                <span class="cs-desc" data-role="voiceLocalDesc">Nothing is bundled by default. Pick a model below and install on demand.</span>
              </div>
            </div>
            <div class="cs-vm-table" data-role="voiceLocalModel" role="radiogroup" aria-label="Local speech model"></div>
            <div class="cs-actions cs-voice-local-controls">
              <button class="cs-btn is-primary" data-role="voiceLocalInstall" type="button">Install &amp; download</button>
              <button class="cs-btn is-quiet" data-role="voiceLocalRemove" type="button" hidden>Remove model</button>
            </div>
            <div class="cs-progress cs-voice-local-progress" data-role="voiceLocalProgress" hidden>
              <div class="cs-progress-track"><i class="cs-progress-bar" data-role="voiceLocalBar"></i></div>
              <span class="cs-progress-line" data-role="voiceLocalProgressLine"></span>
            </div>
            <p class="cs-status" data-role="voiceLocalStatus" role="status"></p>
            <p class="cs-provider-note" data-role="voiceLocalNote">Downloads the speech engine and the model outside this workspace. Configure Ollama in Accounts to format dictation locally too.</p>
          </div>
        </section>
      </div>

      <div class="cs-grp">
        <div class="cs-grp-head"><span class="cs-grp-title">Text Formatting</span></div>
        <section class="cs-card cs-sysprompt" data-role="formattingPromptCard">
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Formatting prompt</span><span class="cs-desc">Cleans errors in voice dictation and composer Polish without executing instructions meant for the final LLM.</span></div>
          </div>
          <div class="cs-sysprompt-body" data-role="formattingPromptBody">
            <textarea class="cs-prompt-text" data-role="formattingPromptText" rows="6" maxlength="4000" aria-label="Text formatting prompt for dictation and Polish"></textarea>
            <div class="cs-prompt-actions cs-sysprompt-actions">
              <button class="cs-btn is-primary" data-role="formattingPromptSave" type="button" disabled>${ICON.check}<span>Save</span></button>
              <button class="cs-btn is-quiet" data-role="formattingPromptReset" type="button" hidden>${ICON.reset}<span>Reset default</span></button>
              <span class="cs-desc cs-sysprompt-state" data-role="formattingPromptState">Default formatting prompt active.</span>
            </div>
          </div>
        </section>
      </div>

      <div class="cs-grp">
        <div class="cs-grp-head"><span class="cs-grp-title">Dictionary</span></div>
        <section class="cs-card cs-dict" data-role="dictionary">
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Dictionary</span><span class="cs-desc" data-role="dictDesc">Shared by dictation and typing. Add words for one project or for all projects.</span></div>
            <span class="cs-tag" data-role="dictTag">0 words</span>
          </div>
          <div class="cs-dict-tools">
            <select class="cs-select cs-dict-scope" data-role="dictScope" aria-label="Whose words to show"></select>
            <label class="cs-model-search">${ICON.search}<input data-role="dictSearch" type="search" placeholder="Search words" aria-label="Search the dictionary" autocomplete="off" spellcheck="false"></label>
            <div class="cs-dict-add">
              <input class="cs-field" data-role="dictNew" type="text" maxlength="60" placeholder="Add a word or name…" aria-label="New dictionary word" autocomplete="off" spellcheck="false">
              <button class="cs-btn is-primary is-small" data-role="dictAdd" type="button">${ICON.plus}<span>Add</span></button>
            </div>
          </div>
          <div class="cs-dict-suggest" data-role="dictSuggest" hidden></div>
          <div class="cs-dict-list" data-role="dictList" role="list" aria-label="Dictionary words"></div>
          <p class="cs-status" data-role="dictStatus" role="status"></p>
          <div class="cs-row cs-dict-scan">
            <div class="cs-info"><span class="cs-title">Auto-scan projects</span><span class="cs-desc" id="cs-dict-autoscan-desc">Refresh project vocabulary locally. Recurring words from chat are suggestions you can review.</span></div>
            <button class="cs-switch" data-role="dictAutoScan" role="switch" aria-checked="false" aria-label="Auto-scan projects" aria-describedby="cs-dict-autoscan-desc" type="button"></button>
          </div>
          <div class="cs-dict-scanall"><button class="cs-btn is-primary is-small" data-role="dictScanAll" type="button">${ICON.search}<span>Scan all projects</span></button></div>
          <div class="cs-dict-projects" data-role="dictProjects" aria-label="Scan one project again"></div>
          <div class="cs-dict-report" data-role="dictReport" role="list" aria-label="What the last scan found" hidden></div>
          <div class="cs-actions cs-dict-actions">
            <button class="cs-btn is-small" data-role="dictAI" type="button" title="Have a chat model edit the dictionary file for you">${ICON.bolt}<span>Edit with AI</span></button>
            <button class="cs-btn is-small is-quiet" data-role="dictClearScanned" type="button" hidden>Remove scanned words</button>
          </div>
        </section>
      </div>

      <details class="cs-provider cs-api" data-role="groqAccount" data-service="groq" open>
        <summary class="cs-row">
          <span class="cs-icon">${ICON.groq}<i class="cs-dot" data-role="groqDot"></i></span>
          <div class="cs-info"><span class="cs-title-line"><span class="cs-title">Groq</span><code class="cs-ver">API</code></span><span class="cs-models" data-role="groqSub">Dictation · Titles · Fallback — add free API key</span></div>
          <span class="cs-state" data-role="groqTag">No key</span>${ICON.chevron}
        </summary>
        <p class="cs-provider-note" data-role="groqDesc">Paste an API key to connect your account.</p>
        <div class="cs-actions">
          <input class="cs-field" data-role="groqKey" type="password" placeholder="gsk_…" aria-label="Groq API key" autocomplete="off" spellcheck="false">
          <button class="cs-btn is-primary" data-role="groqSave" type="button">Save and verify</button>
        </div>
        <p class="cs-status" data-role="groqStatus" role="status"></p>
        <div class="cs-actions">
          <button class="cs-btn" data-role="groqGetKey" type="button">Get a key</button>
          <button class="cs-btn is-danger" data-role="groqRemove" type="button" hidden>Remove key</button>
        </div>
        <div class="cs-row cs-api-usage">
          <span class="cs-icon">${ICON.chart}</span>
          <div class="cs-info"><span class="cs-title">Today's usage</span><span class="cs-desc" data-role="usageDesc"></span></div>
          <button class="cs-btn is-small" data-role="groqCheck" type="button">${ICON.refresh}<span>Check now</span></button>
        </div>
        <div class="cs-usage" data-role="usageList"></div>
        <div class="cs-actions"><button class="cs-btn is-quiet" data-role="groqUsagePage" type="button">Open Groq's usage page</button></div>
      </details>
      </div>
    </div>


    <div class="cs-pane" data-pane="sync" role="tabpanel" hidden>
      <div class="cs-pane-head"><h3 class="cs-pane-title">Sync</h3><p class="cs-pane-sub">Keep chats, settings, projects, and encrypted API keys synchronized across computers.</p></div>
      <div class="cs-grp" data-role="syncHubGroup"></div>
      <div class="cs-grp">
        <div class="cs-grp-head"><span class="cs-grp-title">What Syncs</span></div>
        <section class="cs-card" data-role="syncCategoriesCard">
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Real-time settings &amp; workspace state</span><span class="cs-desc">Push and pull changes within seconds over your sync hub. Turn off on this computer to sync chats only.</span></div>
            <button class="cs-switch" data-role="syncSettings" role="switch" aria-checked="true" aria-label="Real-time settings and workspace state" type="button"></button>
          </div>
          <div class="cs-row cs-row-sub" data-role="syncCatRowPreferences">
            <div class="cs-info"><span class="cs-title">Preferences &amp; appearance</span><span class="cs-desc">Detail level, sound, appearance, sidebar, chat behavior, and 3D orientations.</span></div>
            <button class="cs-switch" data-role="syncCatPreferences" data-sync-cat="preferences" role="switch" aria-checked="true" aria-label="Sync preferences and appearance" type="button"></button>
          </div>
          <div class="cs-row cs-row-sub" data-role="syncCatRowProjects">
            <div class="cs-info"><span class="cs-title">Projects, folders &amp; pins</span><span class="cs-desc">Portable project list, project folders, chat folders, and pinned items.</span></div>
            <button class="cs-switch" data-role="syncCatProjects" data-sync-cat="projects" role="switch" aria-checked="true" aria-label="Sync projects, folders and pins" type="button"></button>
          </div>
          <div class="cs-row cs-row-sub" data-role="syncCatRowComposer">
            <div class="cs-info"><span class="cs-title">Composer, skills &amp; models</span><span class="cs-desc">Favorite models, per-model prompts, pinned skills, and composer layout.</span></div>
            <button class="cs-switch" data-role="syncCatComposer" data-sync-cat="composer" role="switch" aria-checked="true" aria-label="Sync composer, skills and models" type="button"></button>
          </div>
          <div class="cs-row cs-row-sub" data-role="syncCatRowVoiceAndRefs">
            <div class="cs-info"><span class="cs-title">Voice dictionary, routing &amp; references</span><span class="cs-desc">Custom dictation words, auto-routing rules, contacts, and knowledge links.</span></div>
            <button class="cs-switch" data-role="syncCatVoiceAndRefs" data-sync-cat="voiceAndRefs" role="switch" aria-checked="true" aria-label="Sync voice dictionary, routing and references" type="button"></button>
          </div>
        </section>
      </div>
      <div class="cs-grp">
        <div class="cs-grp-head"><span class="cs-grp-title">Code &amp; Usage</span></div>
        <section class="cs-card">
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Auto-apply clean uncommitted edits</span><span class="cs-desc">Automatically apply synced WIP edits when switching computers on a clean folder matching the same commit (with one-click Undo). Otherwise shows Apply and Worktree actions.</span></div>
            <button class="cs-switch" data-role="autoSyncCleanWip" role="switch" aria-checked="true" aria-label="Auto-apply clean uncommitted edits" type="button"></button>
          </div>
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Usage history across machines</span><span class="cs-desc">Share compact 7d, 30d, and all-time token and spend totals per machine in Usage History.</span></div>
            <button class="cs-switch" data-role="syncUsageHistory" role="switch" aria-checked="true" aria-label="Usage history across machines" type="button"></button>
          </div>
        </section>
      </div>
      <div class="cs-grp">
        <div class="cs-grp-head"><span class="cs-grp-title">Local Workspace</span></div>
        <section class="cs-card">${optionRow(WORKSPACE_SYNC)}</section>
      </div>
      <p class="cs-sync-boundary">Always local: provider sign-ins, SSH keys, Telegram tokens, private projects, microphone device, permission mode, verify command, and policy hooks never leave this computer.</p>
    </div>

    <div class="cs-pane" data-pane="remote" role="tabpanel" hidden>
      <div class="cs-pane-head"><h3 class="cs-pane-title">Remote</h3><p class="cs-pane-sub">Run chats on your other computers, and reach your chats from your phone.</p></div>
      <div class="cs-grp" data-role="computersGroup"></div>
      <div class="cs-grp" data-role="remoteGatewayGroup">
        <div class="cs-grp-head"><span class="cs-grp-title">Mobile Continuity</span></div>
        <section class="cs-card" data-role="remoteGatewayCard">
          <div class="cs-row">
            <div class="cs-info">
              <span class="cs-title">Local web companion</span>
              <span class="cs-desc" data-role="rgDesc">Opt-in authenticated web UI for iPhone &amp; tablet. Off by default; private projects stay hidden.</span>
            </div>
            <span class="cs-tag" data-role="rgTag">Off</span>
          </div>
          <div class="cs-row cs-row-wrap">
            <div class="cs-info"><span class="cs-title">Bind interface</span><span class="cs-desc">Defaults to loopback only (127.0.0.1). Pick Tailscale or LAN explicitly for phone access.</span></div>
            <div class="pill-track" role="radiogroup" aria-label="Gateway bind interface" data-role="rgScope">
              <button class="mode-pill active" data-rg-scope="loopback" type="button" role="radio" aria-checked="true">Loopback</button>
              <button class="mode-pill" data-rg-scope="tailscale" type="button" role="radio" aria-checked="false">Tailscale</button>
              <button class="mode-pill" data-rg-scope="lan" type="button" role="radio" aria-checked="false">LAN</button>
            </div>
          </div>
          <div class="cs-actions">
            <button class="cs-btn is-primary" data-role="rgToggle" type="button">Start gateway</button>
            <button class="cs-btn" data-role="rgRotateQr" type="button" hidden>New QR code</button>
            <button class="cs-btn is-danger" data-role="rgRevokeAll" type="button" hidden>Revoke all</button>
          </div>
          <div class="cs-rg-qr" data-role="rgQrPanel" hidden>
            <div class="cs-rg-qr-box" data-role="rgQrBox" aria-label="Mobile pairing QR code"></div>
            <div class="cs-rg-qr-meta">
              <span class="cs-title" data-role="rgUrlTitle">Scan with your phone camera</span>
              <span class="cs-desc" data-role="rgMetaDesc">Single-use pairing link · expires in 5 minutes · 0 paired devices.</span>
              <div class="cs-actions cs-rg-qr-actions">
                <button class="cs-btn is-small" data-role="rgCopyUrl" type="button">Copy pairing link</button>
              </div>
            </div>
          </div>
          <p class="cs-status cs-status-flush" data-role="rgStatus" role="status" aria-live="polite"></p>
        </section>
      </div>
      <div class="cs-grp">
        <div class="cs-grp-head"><span class="cs-grp-title">Mobile &amp; Webhooks</span></div>
        <section class="cs-card">
          <div class="cs-row">
            <span class="cs-icon">${ICON.telegram}</span>
            <div class="cs-info"><span class="cs-title">Telegram</span><span class="cs-desc" data-role="telegramDesc">Approve tasks and get alerts on your phone.</span></div>
            <span class="cs-tag" data-role="telegramTag">Off</span>
          </div>
          <div class="cs-actions">
            <button class="cs-btn is-primary" data-role="configureTelegram" type="button">Set up</button>
            <button class="cs-btn" data-role="testTelegram" type="button" hidden>Send test</button>
            <button class="cs-btn is-danger" data-role="disconnectTelegram" type="button" hidden>Disconnect</button>
          </div>
          <div class="cs-row">
            <span class="cs-icon">${ICON.tunnel}</span>
            <div class="cs-info"><span class="cs-title">Cloudflare tunnel</span><span class="cs-desc" data-role="tunnelDesc">Live webhooks without port forwarding.</span></div>
            <span class="cs-tag" data-role="tunnelTag">Off</span>
          </div>
          <div class="cs-actions">
            <button class="cs-btn is-primary" data-role="toggleTunnel" type="button">Start tunnel</button>
          </div>
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Status bar item</span><span class="cs-desc">Show the tunnel state at the bottom of the window.</span></div>
            <button class="cs-switch" data-role="statusBar" role="switch" aria-checked="false" aria-label="Status bar item" type="button"></button>
          </div>
        </section>
      </div>
    </div>

    <div class="cs-pane" data-pane="knowledge" role="tabpanel" hidden>
      <div class="cs-pane-head"><h3 class="cs-pane-title">Knowledge</h3><p class="cs-pane-sub">GitHub repos your agents read for reference, such as specs, skills and Markdown docs. They are kept on this computer, so they work offline.</p></div>
      <div class="cs-grp">
        <div class="cs-grp-head"><span class="cs-grp-title">Add a GitHub repo</span></div>
        <section class="cs-card">
          <form class="cs-kb-add" data-role="kbAddForm" novalidate>
            <div class="cs-kb-fields">
              <input class="cs-field" data-role="kbUrl" aria-label="GitHub repo" placeholder="owner/name or repo address" maxlength="400" autocomplete="off" spellcheck="false">
              <input class="cs-field cs-kb-branch" data-role="kbBranch" aria-label="Branch, optional" placeholder="Branch (optional)" maxlength="200" autocomplete="off" spellcheck="false">
            </div>
            <div class="cs-kb-scope">
              <span class="cs-kb-label" id="kb-add-scope">Use in</span>
              <div class="time-format-picker pill-track" role="radiogroup" aria-labelledby="kb-add-scope" data-role="kbAddScope">
                <button class="format-pill active" type="button" role="radio" aria-checked="true" data-scope="all">All projects</button>
                <button class="format-pill" type="button" role="radio" aria-checked="false" data-scope="projects">Chosen projects</button>
              </div>
            </div>
            <div class="cs-kb-chips" role="group" aria-label="Projects for this repo" data-role="kbAddProjects" hidden></div>
            <div class="cs-kb-foot">
              <p class="cs-note">Uses your GitHub CLI sign-in. For GitHub Enterprise, sign in once with <code>gh auth login --hostname your.host</code>.</p>
              <button class="cs-btn is-primary" type="submit">Add</button>
            </div>
            <p class="cs-kb-error" role="alert" data-role="kbAddError" hidden></p>
          </form>
        </section>
      </div>
      <div class="cs-grp">
        <div class="cs-grp-head"><span class="cs-grp-title">Linked repos</span><button class="cs-btn is-small is-quiet" data-role="kbSyncAll" type="button" hidden>${ICON.refresh}<span>Sync all</span></button></div>
        <section class="cs-card" data-role="kbList"></section>
      </div>
      <div class="cs-grp">
        <div class="cs-grp-head"><span class="cs-grp-title">Updates</span></div>
        <section class="cs-card">
          <div class="cs-row cs-row-wrap">
            <div class="cs-info"><span class="cs-title">Check for updates</span><span class="cs-desc">Only repos that changed download again. A download waits while an agent works in a linked project.</span></div>
            <div class="time-format-picker pill-track" role="radiogroup" aria-label="Check for updates" data-role="kbInterval">
              <button class="format-pill" type="button" role="radio" data-minutes="15">15 min</button>
              <button class="format-pill" type="button" role="radio" data-minutes="30">30 min</button>
              <button class="format-pill" type="button" role="radio" data-minutes="60">1 h</button>
              <button class="format-pill" type="button" role="radio" data-minutes="240">4 h</button>
              <button class="format-pill" type="button" role="radio" data-minutes="0">Manual</button>
            </div>
          </div>
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Stored in</span><span class="cs-desc cs-kb-path" data-role="kbRoot"></span></div>
          </div>
        </section>
      </div>
    </div>

    <div class="cs-pane" data-pane="skills" role="tabpanel" hidden>
      <div class="cs-pane-head">
        <h3 class="cs-pane-title">Skills</h3>
        <p class="cs-pane-sub">Install, browse, and auto-match reusable agent skills.</p>
      </div>
      <div class="cs-skill-nav" role="group" aria-label="Skills Browser view">
        <div class="cs-skill-tabs pill-track">
          <button class="cs-skill-chip" type="button" data-role="skillsInstalledTab" aria-pressed="true">Installed</button>
          <button class="cs-skill-chip" type="button" data-role="skillsDiscoverTab" aria-pressed="false">Discover</button>
          <button class="cs-skill-chip" type="button" data-role="skillsVideoTab" aria-pressed="false">Video Harness</button>
        </div>
        <button class="cs-btn is-small is-quiet" data-role="refreshSkills" type="button">${ICON.refresh}<span>Refresh</span></button>
      </div>
      <div class="cs-grp" data-role="modulesGroup" hidden>
        <div class="cs-grp-head"><span class="cs-grp-title">Modules</span></div>
        <section class="cs-card" data-role="modulesList" aria-label="Modules"></section>
        <p class="cs-note">Extra tools for agents. An agent can ask for one in a chat; with full access it installs it by itself and tells you.</p>
      </div>
      <div class="cs-grp">
        <div class="cs-grp-head"><span class="cs-grp-title" id="skill-import-title">Import Skill</span></div>
        <section class="cs-card cs-skill-import" aria-labelledby="skill-import-title">
          <form data-role="skillImportForm">
            <input class="cs-field" data-role="skillImportInput" aria-label="Skill link or install command" placeholder="GitHub link, skills.sh link, or install command" maxlength="1200" required>
            <button class="cs-btn is-primary" data-role="skillReviewButton" type="submit">Review</button>
          </form>
          <p class="cs-note" role="status" data-role="skillImportStatus" hidden></p>
          <div data-role="skillImportReview" hidden></div>
        </section>
      </div>
      <section class="cs-skill-discover" aria-label="Discover skills" data-role="skillsDiscover" hidden>
        <form data-role="skillDiscoverForm">
          <label class="cs-model-search">${ICON.search}<input data-role="skillDiscoverQuery" type="search" placeholder="Search skills.sh…" aria-label="Search skills.sh" maxlength="100" required></label>
          <button class="cs-btn" type="submit">Search</button>
        </form>
        <div class="cs-skill-toolbar" data-role="skillDiscoverTools">
          <div class="cs-company-filters" role="group" aria-label="Browse skills.sh rankings" data-role="skillRankings">
            <button class="cs-skill-chip" type="button" data-list="all-time" aria-pressed="true">All time</button>
            <button class="cs-skill-chip" type="button" data-list="trending" aria-pressed="false">Trending today</button>
          </div>
          <label class="cs-skill-pick">Sort<select class="cs-select" data-role="skillSort" aria-label="Sort skills">
            <option value="installs">Most installs</option>
            <option value="stars">Most GitHub stars</option>
            <option value="rising">Rising this week</option>
            <option value="updated">Recently updated</option>
            <option value="match">Best match</option>
            <option value="name">Name A–Z</option>
          </select></label>
          <label class="cs-skill-pick">At least<select class="cs-select" data-role="skillMinInstalls" aria-label="Minimum installs">
            <option value="0" selected>any installs</option>
            <option value="1000">1K installs</option>
            <option value="10000">10K installs</option>
            <option value="100000">100K installs</option>
            <option value="1000000">1M installs</option>
          </select></label>
          <button class="cs-skill-chip" type="button" data-role="skillOfficialOnly" aria-pressed="false">${ICON.check}<span>Official only</span></button>
        </div>
        <p class="cs-note" role="status" data-role="skillDiscoverStatus"></p>
        <div class="cs-skill-list" data-role="skillDiscoverResults"></div>
        <button class="cs-btn" type="button" data-role="skillDiscoverMore" hidden>Show more</button>
      </section>
      <section class="cs-video-harness" aria-label="Video & Content Harness" data-role="skillsVideoHarness" hidden>
        <p class="cs-note">Loading video toolchain &amp; harness presets…</p>
      </section>
      <section class="cs-skills" data-role="skillsCard">
        <div class="cs-grp">
          <div class="cs-grp-head"><span class="cs-grp-title">Behavior</span></div>
          <section class="cs-card">
            <div class="cs-row">
              <div class="cs-info">
                <span class="cs-title">Auto Skill Matcher</span>
                <span class="cs-desc" data-role="autoSkillMatchDesc">Attach at most one matching skill on send using your decision model.</span>
              </div>
              <button class="cs-switch" data-role="autoSkillMatch" role="switch" aria-checked="false" aria-label="Auto Skill Matcher" type="button"></button>
            </div>
            <div class="cs-row">
              <div class="cs-info"><span class="cs-title">Show skill names in composer</span></div>
              <button class="cs-switch" data-role="showSkillNames" role="switch" aria-checked="false" aria-label="Show skill names in composer" type="button"></button>
            </div>
          </section>
        </div>
        <div class="cs-grp">
          <div class="cs-grp-head">
            <span class="cs-grp-title">Installed Skills</span>
            <span class="cs-model-count" data-role="skillCount" role="status"></span>
          </div>
          <section class="cs-card cs-skills-browser">
            <div class="cs-model-tools cs-skill-tools">
              <label class="cs-model-search">${ICON.search}<input data-role="skillSearch" type="search" placeholder="Search skills…" aria-label="Search available skills" autocomplete="off" spellcheck="false"></label>
              <div class="cs-company-filters" role="group" aria-label="Filter skills by scope" data-role="skillFilters"></div>
            </div>
            <div class="cs-skill-list" data-role="skillList"></div>
          </section>
        </div>
      </section>
      <section class="cs-skills cs-sv" data-role="skillViewer" aria-label="Skill files" hidden></section>
    </div>
    <div class="cs-pane" data-pane="models" role="tabpanel" hidden>
      <div class="cs-pane-head"><h3 class="cs-pane-title">Models</h3><p class="cs-pane-sub">Browse available models, manage favorites, and edit the shared system prompt.</p></div>
      <div class="cs-cli-heading"><div class="cs-info"><span class="cs-title">Providers</span><span class="cs-desc">Removing one only disconnects it from Clanker.</span></div><div class="cs-actions"><button class="cs-btn is-small" data-role="connectAllClis" type="button">${ICON.plug}<span>Set up all</span></button><button class="cs-btn is-small is-quiet" data-role="checkCliConnections" type="button">${ICON.refresh}<span>Check</span></button></div></div>
      <div class="cs-providers" data-role="providers"></div>
      <div class="cs-pane-body" data-role="modelsBody">
      <div class="cs-grp" data-role="acpAgentsGroup">
        <div class="cs-grp-head"><span class="cs-grp-title">ACP v1 Agents</span><span class="cs-acp-proto">JSON-RPC stdio</span></div>
        <section class="cs-card cs-acp-card" data-role="acpAgentsCard">
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Custom ACP agents</span><span class="cs-desc">Add any ACP v1 stdio agent directly to the chat model picker.</span></div>
            <button class="cs-btn is-small" data-role="acpAddBtn" type="button">+ Add agent</button>
          </div>
          <div class="cs-acp-presets" data-role="acpPresets" role="group" aria-label="ACP starter presets"></div>
          <div class="cs-acp-more-wrap" data-role="acpMoreWrap" hidden>
            <input class="cs-field cs-acp-search" data-role="acpSearch" type="search" placeholder="Filter 30+ ACP registry agents…" aria-label="Filter ACP agents" autocomplete="off" spellcheck="false">
            <div class="cs-acp-presets is-more" data-role="acpMorePresets" role="group" aria-label="More ACP agents"></div>
          </div>
          <div class="cs-acp-list" data-role="acpList"></div>
          <form class="cs-acp-form" data-role="acpForm" hidden>
            <div class="cs-acp-install-hint" data-role="acpInstallHint" hidden></div>
            <div class="cs-acp-grid">
              <label class="cs-acp-field"><span>Agent ID</span><input class="cs-field" data-role="acpIdInput" type="text" placeholder="opencode" autocomplete="off" spellcheck="false" required></label>
              <label class="cs-acp-field"><span>Display name</span><input class="cs-field" data-role="acpLabelInput" type="text" placeholder="OpenCode" autocomplete="off" spellcheck="false"></label>
              <label class="cs-acp-field"><span>Command</span><input class="cs-field" data-role="acpCmdInput" type="text" placeholder="opencode" autocomplete="off" spellcheck="false" required></label>
              <label class="cs-acp-field"><span>Arguments</span><input class="cs-field" data-role="acpArgsInput" type="text" placeholder="acp" autocomplete="off" spellcheck="false"></label>
              <label class="cs-acp-field"><span>Model <em class="cs-acp-opt">(optional)</em></span><input class="cs-field" data-role="acpModelInput" type="text" placeholder="Default agent model" autocomplete="off" spellcheck="false"></label>
              <label class="cs-acp-field"><span>Mode <em class="cs-acp-opt">(optional)</em></span><input class="cs-field" data-role="acpModeInput" type="text" placeholder="e.g. code" autocomplete="off" spellcheck="false"></label>
            </div>
            <div class="cs-acp-form-foot">
              <span class="cs-status cs-acp-status" data-role="acpStatus" role="status"></span>
              <div class="cs-actions">
                <button class="cs-btn is-quiet is-small" data-role="acpTestFormBtn" type="button">Test</button>
                <button class="cs-btn is-quiet is-small" data-role="acpCancelBtn" type="button">Cancel</button>
                <button class="cs-btn is-primary is-small" data-role="acpSaveBtn" type="submit">${ICON.check}<span>Save to Model Picker</span></button>
              </div>
            </div>
          </form>
        </section>
      </div>
      <div class="cs-grp">
        <div class="cs-grp-head">
          <span class="cs-grp-title">Agent Guidance</span>
          <span class="cs-inj-summary" data-role="promptInjectionsSummary"></span>
        </div>
        <section class="cs-card cs-sysprompt cs-inj-card" data-role="systemPromptCard">
          <div class="cs-inj-budget" data-role="injBudgetBanner">
            <div class="cs-inj-budget-head">
              <div class="cs-inj-budget-title-wrap">
                <span class="cs-inj-budget-icon" aria-hidden="true">${ICON.gauge}</span>
                <span class="cs-inj-budget-title" data-role="injBudgetTitle">Estimated Clanker token cost</span>
              </div>
              <span class="cs-inj-budget-pill" data-role="injBudgetPill"></span>
            </div>
            <div class="cs-inj-budget-metrics">
              <div class="cs-inj-metric">
                <span class="cs-inj-metric-val" data-role="injMetricFresh"></span>
                <span class="cs-inj-metric-lbl">Turn 1</span>
              </div>
              <div class="cs-inj-metric">
                <span class="cs-inj-metric-val" data-role="injMetricResumed"></span>
                <span class="cs-inj-metric-lbl">Per resumed turn</span>
              </div>
              <div class="cs-inj-metric">
                <span class="cs-inj-metric-val" data-role="injMetricSession"></span>
                <span class="cs-inj-metric-lbl">20-turn chat est.</span>
              </div>
            </div>
            <p class="cs-inj-budget-copy" data-role="injBudgetCopy"></p>
          </div>
          <div class="cs-row cs-inj-master">
            <div class="cs-info">
              <span class="cs-title">Use pure agent defaults</span>
              <span class="cs-desc">Disable all Clanker agent guidance, visual cues, and Clanker MCP tools so agents receive only what you type (cross-vendor handoff still applies when switching models mid-chat).</span>
            </div>
            <button class="cs-switch" data-role="pureAgentDefaults" role="switch" aria-checked="false" aria-label="Use pure agent defaults" type="button"></button>
          </div>
          <div class="cs-inj-list" data-role="promptInjectionsList">
            <details class="cs-inj-row" data-inj="systemPrompt" open>
              <summary class="cs-inj-head">
                <span class="cs-inj-chev" aria-hidden="true">${ICON.chevron}</span>
                <div class="cs-inj-meta">
                  <div class="cs-inj-title-line">
                    <span class="cs-title">Shared System Prompt</span>
                    <span class="cs-inj-scope" data-role="injScopeSystemPrompt">Every turn</span>
                    <span class="cs-inj-badge" data-role="injBadgeSystemPrompt" hidden>Custom</span>
                  </div>
                  <span class="cs-desc">Shared guidance sent to every model for screenshots, file links, and concise replies.</span>
                </div>
                <button class="cs-switch" data-role="systemPromptEnabled" role="switch" aria-checked="true" aria-label="Shared System Prompt" type="button"></button>
              </summary>
              <div class="cs-sysprompt-body cs-inj-body" data-role="systemPromptBody">
                <textarea class="cs-prompt-text" data-role="systemPromptText" rows="3" maxlength="4000" aria-label="Shared system prompt for all models"></textarea>
                <div class="cs-prompt-actions cs-sysprompt-actions">
                  <button class="cs-btn is-primary" data-role="systemPromptSave" type="button" disabled>${ICON.check}<span>Save</span></button>
                  <button class="cs-btn is-quiet" data-role="systemPromptReset" type="button" hidden>${ICON.reset}<span>Reset default</span></button>
                  <span class="cs-desc cs-sysprompt-state" data-role="systemPromptState">Default prompt active for every model.</span>
                </div>
              </div>
            </details>

            <details class="cs-inj-row" data-inj="generativeUi">
              <summary class="cs-inj-head">
                <span class="cs-inj-chev" aria-hidden="true">${ICON.chevron}</span>
                <div class="cs-inj-meta">
                  <div class="cs-inj-title-line">
                    <span class="cs-title">Generative UI &amp; Visual Reply Cue</span>
                    <span class="cs-inj-scope" data-role="injScopeGenerativeUi">Fresh + turns</span>
                    <span class="cs-inj-badge" data-role="injBadgeGenerativeUi" hidden>Custom</span>
                  </div>
                  <span class="cs-desc">Clanker capabilities index, Visual reply cue, JSON block formats, and targeted clanker-ui hints.</span>
                </div>
                <button class="cs-switch" data-role="injGenerativeUiEnabled" role="switch" aria-checked="true" aria-label="Generative UI and Visual Reply Cue" type="button"></button>
              </summary>
              <div class="cs-inj-body" data-role="injGenerativeUiBody">
                <textarea class="cs-prompt-text" data-role="injGenerativeUiText" rows="4" maxlength="4000" aria-label="Generative UI and Visual Reply Cue text"></textarea>
                <div class="cs-prompt-actions cs-sysprompt-actions">
                  <button class="cs-btn is-primary" data-role="injGenerativeUiSave" type="button" disabled>${ICON.check}<span>Save</span></button>
                  <button class="cs-btn is-quiet" data-role="injGenerativeUiReset" type="button" hidden>${ICON.reset}<span>Reset default</span></button>
                  <span class="cs-desc cs-sysprompt-state" data-role="injGenerativeUiState">Default capabilities index + visual reply cue active.</span>
                </div>
              </div>
            </details>

            <details class="cs-inj-row" data-inj="settingsHint">
              <summary class="cs-inj-head">
                <span class="cs-inj-chev" aria-hidden="true">${ICON.chevron}</span>
                <div class="cs-inj-meta">
                  <div class="cs-inj-title-line">
                    <span class="cs-title">Clanker Settings Self-Edit Hint</span>
                    <span class="cs-inj-scope" data-role="injScopeSettingsHint">Every turn</span>
                    <span class="cs-inj-badge" data-role="injBadgeSettingsHint" hidden>Custom</span>
                  </div>
                  <span class="cs-desc">Tells agents where clanker-settings.json lives so they can adjust settings when you ask.</span>
                </div>
                <button class="cs-switch" data-role="injSettingsHintEnabled" role="switch" aria-checked="true" aria-label="Clanker Settings Self-Edit Hint" type="button"></button>
              </summary>
              <div class="cs-inj-body" data-role="injSettingsHintBody">
                <textarea class="cs-prompt-text" data-role="injSettingsHintText" rows="3" maxlength="4000" aria-label="Clanker Settings Self-Edit Hint text"></textarea>
                <div class="cs-prompt-actions cs-sysprompt-actions">
                  <button class="cs-btn is-primary" data-role="injSettingsHintSave" type="button" disabled>${ICON.check}<span>Save</span></button>
                  <button class="cs-btn is-quiet" data-role="injSettingsHintReset" type="button" hidden>${ICON.reset}<span>Reset default</span></button>
                  <span class="cs-desc cs-sysprompt-state" data-role="injSettingsHintState">Default clanker-settings.json hint active.</span>
                </div>
              </div>
            </details>

            <details class="cs-inj-row" data-inj="previewHint">
              <summary class="cs-inj-head">
                <span class="cs-inj-chev" aria-hidden="true">${ICON.chevron}</span>
                <div class="cs-inj-meta">
                  <div class="cs-inj-title-line">
                    <span class="cs-title">2D/3D Preview CLI Hint</span>
                    <span class="cs-inj-scope" data-role="injScopePreviewHint">Every turn</span>
                    <span class="cs-inj-badge" data-role="injBadgePreviewHint" hidden>Custom</span>
                  </div>
                  <span class="cs-desc">Tells agents how to run clanker-preview for CAD, scenes, drawings, and FEA.</span>
                </div>
                <button class="cs-switch" data-role="injPreviewHintEnabled" role="switch" aria-checked="true" aria-label="2D/3D Preview CLI Hint" type="button"></button>
              </summary>
              <div class="cs-inj-body" data-role="injPreviewHintBody">
                <textarea class="cs-prompt-text" data-role="injPreviewHintText" rows="3" maxlength="4000" aria-label="2D/3D Preview CLI Hint text"></textarea>
                <div class="cs-prompt-actions cs-sysprompt-actions">
                  <button class="cs-btn is-primary" data-role="injPreviewHintSave" type="button" disabled>${ICON.check}<span>Save</span></button>
                  <button class="cs-btn is-quiet" data-role="injPreviewHintReset" type="button" hidden>${ICON.reset}<span>Reset default</span></button>
                  <span class="cs-desc cs-sysprompt-state" data-role="injPreviewHintState">Default clanker-preview hint active.</span>
                </div>
              </div>
            </details>

            <details class="cs-inj-row" data-inj="reactions">
              <summary class="cs-inj-head">
                <span class="cs-inj-chev" aria-hidden="true">${ICON.chevron}</span>
                <div class="cs-inj-meta">
                  <div class="cs-inj-title-line">
                    <span class="cs-title">Emoji Reactions</span>
                    <span class="cs-inj-scope" data-role="injScopeReactions">Reactions</span>
                    <span class="cs-inj-badge" data-role="injBadgeReactions" hidden>Custom</span>
                  </div>
                  <span class="cs-desc">Gives agents the react tool and appends your emoji reactions as reply context. The other Clanker tools stay available.</span>
                </div>
                <button class="cs-switch" data-role="injReactionsEnabled" role="switch" aria-checked="true" aria-label="Emoji Reactions" type="button"></button>
              </summary>
              <div class="cs-inj-body" data-role="injReactionsBody">
                <textarea class="cs-prompt-text" data-role="injReactionsText" rows="3" maxlength="4000" aria-label="Reply reaction context guidance text"></textarea>
                <div class="cs-prompt-actions cs-sysprompt-actions">
                  <button class="cs-btn is-primary" data-role="injReactionsSave" type="button" disabled>${ICON.check}<span>Save</span></button>
                  <button class="cs-btn is-quiet" data-role="injReactionsReset" type="button" hidden>${ICON.reset}<span>Reset default</span></button>
                  <span class="cs-desc cs-sysprompt-state" data-role="injReactionsState">React tool on; default reaction guidance active.</span>
                </div>
              </div>
            </details>
          </div>

          <div class="cs-inj-preview" data-role="injPreviewBox">
            <div class="cs-inj-preview-head">
              <div class="cs-inj-preview-title-wrap">
                <span class="cs-inj-preview-title">Exact text sent to agents</span>
                <span class="cs-inj-preview-tokens" data-role="injPreviewTokens"></span>
              </div>
              <div class="cs-inj-preview-controls">
                <div class="cs-seg cs-inj-seg" role="tablist" aria-label="Turn type preview">
                  <button class="cs-seg-btn active" data-role="injPreviewFresh" type="button" role="tab" aria-selected="true">Fresh turn</button>
                  <button class="cs-seg-btn" data-role="injPreviewResumed" type="button" role="tab" aria-selected="false">Resumed turn</button>
                </div>
                <button class="cs-btn is-quiet is-small" data-role="injPreviewCopy" type="button">${ICON.copy}<span>Copy</span></button>
              </div>
            </div>
            <div class="cs-inj-preview-mcp" data-role="injPreviewMcp"></div>
            <pre class="cs-inj-preview-code" data-role="injPreviewCode"></pre>
          </div>
        </section>
      </div>
      <div class="cs-grp">
        <div class="cs-grp-head"><span class="cs-grp-title">Favorite Models</span></div>
        <section class="cs-card">
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Per-model overrides</span><span class="cs-desc">Set instructions, permissions, and reasoning for each favorite.</span></div>
          </div>
          <div class="cs-prompt-list" data-role="promptList"></div>
          <div class="cs-retired" data-role="retired" hidden>
            <div class="cs-model-head">Earlier models</div>
            <p class="cs-note">Saved prompts outside your favorites. Add the model again in Available Models or copy its prompt into a favorite.</p>
            <div class="cs-prompt-list" data-role="retiredList"></div>
          </div>
        </section>
      </div>
      <div class="cs-grp">
        <div class="cs-grp-head">
          <span class="cs-grp-title">Available Models</span>
          <button class="cs-btn is-small is-quiet" data-role="refreshModels" type="button">${ICON.refresh}<span>Refresh</span></button>
        </div>
        <section class="cs-card">
          <div class="cs-row">
            <div class="cs-info"><span class="cs-title">Catalog</span><span class="cs-desc" data-role="availableDesc">Favorite a model to add it to the chat's model picker.</span></div>
            <span class="cs-model-count" data-role="modelCount" role="status"></span>
          </div>
          <div class="cs-model-tools">
            <label class="cs-model-search">${ICON.search}<input data-role="modelSearch" type="search" placeholder="Search models…" aria-label="Search available models" autocomplete="off" spellcheck="false"></label>
            <div class="cs-company-filters" role="group" aria-label="Filter models by CLI" data-role="companyFilters"></div>
          </div>
          <div class="cs-model-list" data-role="modelList"></div>
        </section>
      </div>
      </div>
      <div class="cs-footer">
        <button class="cs-btn" data-role="pingClis" type="button">${ICON.refresh}<span>Check CLIs</span></button>
        <button class="cs-btn is-quiet" data-role="openSetupGuide" type="button">${ICON.book}<span>Setup guide</span></button>
        <button class="cs-btn is-quiet" data-role="openLogs" type="button" title="Errors and messages from Clanker Controller, for when something does not work">${ICON.note}<span>Logs</span></button>
        <button class="cs-btn is-quiet" data-role="modelSettings" type="button">${ICON.sliders}<span>Advanced settings</span></button>
        <button class="cs-btn is-quiet" data-role="resetCache" type="button" title="Forget resolved CLI paths and look them up again">${ICON.reset}<span>Reset CLI cache</span></button>
      </div>
    </div>`;

  window.initChatSettings = function initChatSettings({ vscode, body, initialTab = 'accounts', onOpenSetupGuide, onOpenLogs, onOpenShortcuts, onSidebarTab, onSidebarControl }) {
    body.classList.add('cs');
    // Build & wire the entire Settings tree off-DOM in a detached staging container so the live
    // modal never pays style/layout costs for 14+ inactive tabs. Inactive .cs-pane elements stay
    // detached in paneMap and swap into `body` on demand inside showTab().
    const stage: any = document.createElement('div');
    stage.innerHTML = MARKUP;
    const roleIndex = new Map<string, HTMLElement>();
    const indexRoles = (root: ParentNode | null) => {
      if (!root) return;
      for (const node of root.querySelectorAll<HTMLElement>('[data-role]')) {
        const role = node.dataset.role;
        if (role && !roleIndex.has(role)) roleIndex.set(role, node);
      }
    };
    indexRoles(stage);
    stage.querySelector('[data-role="openShortcuts"]').addEventListener('click', () => onOpenShortcuts?.());
    const routingPane = document.createElement('div');
    routingPane.className = 'cs-pane'; routingPane.dataset.pane = 'routing'; routingPane.hidden = true; routingPane.setAttribute('role', 'tabpanel');
    stage.append(routingPane);
    let activePaneName = '';
    let mountedPane: HTMLElement | null = null;
    const paneMap = new Map<string, HTMLElement>();
    const pendingPaneRenders = new Map<string, Map<string, () => void>>();
    const deferPaneRender = (pane: string, key: string, fn: () => void) => {
      if (activePaneName === pane) { fn(); return; }
      let map = pendingPaneRenders.get(pane);
      if (!map) { map = new Map(); pendingPaneRenders.set(pane, map); }
      map.set(key, fn);
    };
    const flushPaneRenders = (pane: string) => {
      const map = pendingPaneRenders.get(pane);
      if (!map?.size) return;
      pendingPaneRenders.delete(pane);
      for (const fn of map.values()) fn();
    };
    const flushAllPaneRenders = () => {
      for (const pane of [...pendingPaneRenders.keys()]) flushPaneRenders(pane);
    };
    let routingSig = '', routingPending = null, routingAction = null;
    const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, html?: string | null): HTMLElementTagNameMap[K] => { const node = document.createElement(tag); if (className) node.className = className; if (html != null) node.innerHTML = html; return node; };
    const routingStatus = el('p', 'cs-status cs-route-status'); routingStatus.setAttribute('role', 'status');
    const cloudflareStatus = el('p', 'cs-status'); cloudflareStatus.setAttribute('role', 'status');
    const setStatus = (node: HTMLElement | null, text: string, state?: string) => {
      node.classList.toggle('is-error', state === 'error');
      node.classList.toggle('is-ok', state === 'ok');
      node.textContent = text;
    };
    const setRoutingStatus = (text: string, state?: string) => setStatus(routingStatus, text, state);
    const setCloudflareStatus = (text: string, state?: string) => setStatus(cloudflareStatus, text, state);
    const credField = (placeholder, label) => { const input = el('input', 'cs-field'); input.type = 'password'; input.placeholder = placeholder; input.autocomplete = 'off'; input.spellcheck = false; input.setAttribute('aria-label', label); return input; };
    // Credential inputs outlive every re-render, so a half-typed key survives a refresh of the page.
    const creds = { cloudflareAccount: credField('Account ID (32 characters)', 'Cloudflare Account ID'), cloudflareKey: credField('API token', 'Cloudflare API token') };

    const MODE_NAMES = { manual: 'Manual', auto: 'Auto' };
    const SERVICES = {
      cloudflare: {
        name: 'Cloudflare Workers AI', icon: ICON.cloudflare, tint: '#f38020', badge: 'Free tier',
        summaryConnected: 'Auto routing · Free fallback · 10k Neurons/day',
        summaryDisconnected: 'Auto routing · Free fallback — add token',
        blurb: 'Reads your message (and screenshots) and picks the model. Also takes over Groq\'s text work (GPT OSS 120B) when Groq is nearly used up.',
        note: 'Stay on the Workers Free plan (10,000 Neurons a day, no card needed) so overage can never be billed. Cloudflare does not train on your prompts or share them with other customers.',
        steps: [
          ['Create a free Cloudflare account, or sign in.', ['Sign up', 'cfSignup']],
          ['Open <b>Workers AI</b>, press <b>Use REST API</b> and copy your <b>Account ID</b>.', ['Open Workers AI', 'cfAi']],
          ['Press <b>Create a Workers AI API Token</b>, then <b>Create API Token</b>. Copy it now; Cloudflare shows it once.'],
          ['Paste both below and press <b>Save and test</b>.'],
        ],
      },
      groq: {
        name: 'Groq', icon: ICON.groq, tint: '#f55036', badge: 'API',
        summaryConnected: 'Dictation · Titles · Fallback',
        summaryDisconnected: 'Dictation · Titles · Fallback — add free API key',
        blurb: 'The fallback router, and the free model for simple text tasks. Uses your single Groq sign-in in Accounts.',
        note: 'Free-tier limits differ by account. Check yours on the limits page and match them under Free-tier limits below.',
        steps: [],
      },
      'local-decision': {
        name: 'Local decision model', icon: ICON.cube, tint: 'var(--accent)', badge: 'Local',
        summaryConnected: 'Offline decision model · llama.cpp',
        summaryDisconnected: 'Offline decision model — install on demand',
        blurb: 'Runs a System-One decision model locally via llama.cpp.',
        note: '',
        steps: [],
      },
    };
    const FALLBACK_DECISION_MODELS = [
      { id: 'h2o-lightning-4b', label: 'H2O-Lightning 4B · Recommended', sizeMb: 3380, ramGb: 4.5, vision: true, description: 'Best local alternative to Cloudflare Clef: beats Clef-Flash on JevBench and reads screenshots.' },
      { id: 'h2o-lightning-4b-q8', label: 'H2O-Lightning 4B · Q8 Accurate', sizeMb: 5150, ramGb: 6.5, vision: true, description: '8-bit H2O-Lightning 4B (99.9% parity with full precision) with screenshot support.' },
      { id: 'd1-2b', label: 'Liquid d1-2B · Fast & Light', sizeMb: 1300, ramGb: 2.2, vision: true, description: 'Compact 2B decision model (~1.3 GB total); fastest on laptops and CPU-only machines.' },
      { id: 'clef-flash', label: 'Clef-Flash 9B · Local Clef', sizeMb: 7350, ramGb: 9, vision: true, description: 'Cloudflare’s open-weight Clef-Flash 9B running locally; needs ~9 GB free RAM or VRAM.' },
    ];
    const DECISION_BACKEND_TEXT = {
      cloudflare: 'Cloudflare Clef runs on Workers AI (free tier, 10k Neurons/day). Switch to Local to run 100% offline.',
      local: 'Runs a System-One decision model locally via llama.cpp for Auto-Routing and chat icons. Zero cloud calls.',
    };
    let decisionState: ClankerDecisionEngineState = { decisionBackend: 'cloudflare', localDecision: null };
    const decisionCard = el('section', 'cs-card cs-decision-engine', `
      <div class="cs-row cs-row-wrap">
        <div class="cs-info"><span class="cs-title">Decision model</span><span class="cs-desc" data-role="decisionBackendDesc"></span></div>
        <div class="decision-backend-picker pill-track" role="radiogroup" aria-label="Decision model backend">
          <button class="provider-pill active" data-backend="cloudflare" type="button">Cloudflare Clef</button>
          <button class="provider-pill" data-backend="local" type="button">Local</button>
        </div>
      </div>
      <div class="cs-voice-local" data-role="decisionLocalPanel" hidden>
        <div class="cs-row">
          <div class="cs-info">
            <div class="cs-title-line"><span class="cs-title">Local model</span><span class="cs-tag" data-role="decisionLocalTag">Not installed</span></div>
            <span class="cs-desc" data-role="decisionLocalDesc"></span>
          </div>
        </div>
        <div class="cs-actions cs-voice-local-controls">
          <select class="cs-select cs-decision-select" data-role="decisionLocalModel" aria-label="Local decision model"></select>
          <button class="cs-btn is-primary" data-role="decisionLocalInstall" type="button">Install &amp; download</button>
          <button class="cs-btn" data-role="decisionLocalTest" type="button" hidden>Test</button>
          <button class="cs-btn is-quiet" data-role="decisionLocalStop" type="button" hidden>Unload</button>
          <button class="cs-btn is-quiet" data-role="decisionLocalRemove" type="button" hidden>Remove</button>
        </div>
        <div class="cs-progress cs-decision-progress" data-role="decisionLocalProgress" hidden>
          <div class="cs-progress-track"><i class="cs-progress-bar" data-role="decisionLocalBar"></i></div>
          <span class="cs-progress-line" data-role="decisionLocalProgressLine"></span>
        </div>
        <p class="cs-status cs-status-flush" data-role="decisionLocalStatus" role="status"></p>
        <p class="cs-auxiliary-note">Downloads llama.cpp and GGUF weights outside this workspace. Pair with Ollama (Accounts) and local Whisper (Voice) for a 100% offline setup.</p>
      </div>`);
    const decisionEl = (role: string) => decisionCard.querySelector<any>(`[data-role="${role}"]`);
    const decisionPills = [...decisionCard.querySelectorAll<HTMLElement>('.decision-backend-picker .provider-pill')];
    const formatSizeGb = (mb) => (mb >= 1000 ? `${(mb / 1000).toFixed(1)} GB` : `${mb} MB`);
    function renderDecisionEngine(state: ClankerDecisionEngineState = decisionState) {
      decisionState = { ...decisionState, ...state };
      const backend = decisionState.decisionBackend === 'local' ? 'local' : 'cloudflare';
      for (const pill of decisionPills) pill.classList.toggle('active', pill.dataset.backend === backend);
      decisionEl('decisionBackendDesc').textContent = DECISION_BACKEND_TEXT[backend];
      decisionEl('decisionLocalPanel').hidden = backend !== 'local';

      const local = decisionState.localDecision || {};
      const models = Array.isArray(local.models) && local.models.length ? local.models : FALLBACK_DECISION_MODELS;
      const selectedId = local.selectedModel || 'h2o-lightning-4b';
      const select = decisionEl('decisionLocalModel');
      const sig = JSON.stringify(models.map((m) => [m.id, Boolean(m.installed)]));
      if (select.dataset.sig !== sig) {
        select.dataset.sig = sig;
        select.replaceChildren(...models.map((entry) => {
          const option = document.createElement('option');
          option.value = entry.id;
          option.textContent = `${entry.label} (${formatSizeGb(entry.sizeMb)})${entry.installed ? ' · Installed' : ''}`;
          return option;
        }));
      }
      select.value = selectedId;
      select.disabled = Boolean(local.busy);

      const chosen = models.find((entry) => entry.id === selectedId) || models[0];
      const runtimeReady = Boolean(local.runtime?.installed);
      const externalUrl = String(local.externalUrl || '');
      const modelReady = Boolean(chosen?.installed);
      const ready = Boolean(externalUrl || (runtimeReady && modelReady));
      const running = Boolean(local.running);
      const busy = Boolean(local.busy);

      setTag(decisionEl('decisionLocalTag'), busy ? '' : ready ? 'ok' : '', busy ? 'Installing…' : running ? 'Running' : ready ? 'Ready' : runtimeReady ? 'Model needed' : 'Not installed');
      decisionEl('decisionLocalDesc').textContent = chosen
        ? `${chosen.description} (~${formatSizeGb(chosen.sizeMb)} disk, ~${chosen.ramGb} GB RAM).`
        : 'Pick a local System-One decision model and install on demand.';

      const installBtn = decisionEl('decisionLocalInstall');
      installBtn.hidden = ready && !busy;
      installBtn.disabled = busy;
      installBtn.textContent = busy ? 'Installing…' : runtimeReady ? 'Download model' : 'Install & download';

      const testBtn = decisionEl('decisionLocalTest');
      testBtn.hidden = !ready || busy;
      testBtn.disabled = busy;

      const stopBtn = decisionEl('decisionLocalStop');
      stopBtn.hidden = !running || busy;
      stopBtn.disabled = busy;

      const removeBtn = decisionEl('decisionLocalRemove');
      removeBtn.hidden = !modelReady || busy;
      removeBtn.disabled = busy;

      const progressWrap = decisionEl('decisionLocalProgress');
      progressWrap.hidden = !busy || !local.progress;
      if (busy && local.progress) {
        const bar = decisionEl('decisionLocalBar');
        const determinate = typeof local.progress.percent === 'number' && Number.isFinite(local.progress.percent);
        bar.classList.toggle('is-indeterminate', !determinate);
        bar.style.width = determinate ? `${Math.max(2, Math.min(100, local.progress.percent))}%` : '';
        decisionEl('decisionLocalProgressLine').textContent = local.progress.message || 'Installing…';
      }

      const status = decisionEl('decisionLocalStatus');
      if (local.error) {
        setStatus(status, local.error, 'error');
      } else if (externalUrl && !busy) {
        setStatus(status, `Using local server at ${externalUrl}.`, 'ok');
      } else if (ready && !busy) {
        const src = local.runtime?.source === 'path' ? 'system llama-server' : local.runtime?.source === 'env' ? 'custom llama-server' : 'managed llama-server';
        setStatus(status, `Ready on this computer (${src}${running ? ' · loaded' : ' · starts on demand'}).`, 'ok');
      } else if (!status.dataset.transient) {
        setStatus(status, '');
      }
    }
    for (const pill of decisionPills) {
      pill.addEventListener('click', () => {
        const backend = pill.dataset.backend === 'local' ? 'local' : 'cloudflare';
        renderDecisionEngine({ decisionBackend: backend });
        vscode.postMessage({ type: 'setDecisionBackend', backend });
      });
    }
    decisionEl('decisionLocalModel').addEventListener('change', (event) => {
      const model = event.target.value;
      if (decisionState.localDecision) decisionState.localDecision = { ...decisionState.localDecision, selectedModel: model };
      deferPaneRender('routing', 'decisionEngine', () => renderDecisionEngine());
      vscode.postMessage({ type: 'setLocalDecisionModel', model });
    });
    decisionEl('decisionLocalInstall').addEventListener('click', () => {
      vscode.postMessage({ type: 'installLocalDecision', model: decisionEl('decisionLocalModel').value });
    });
    decisionEl('decisionLocalTest').addEventListener('click', () => {
      const status = decisionEl('decisionLocalStatus');
      status.dataset.transient = '1';
      setStatus(status, 'Loading model and testing /v1/systemone…');
      routingAction = { kind: 'test', provider: 'local-decision' };
      vscode.postMessage({ type: 'routingTest', provider: 'local-decision' });
    });
    decisionEl('decisionLocalStop').addEventListener('click', () => {
      vscode.postMessage({ type: 'stopLocalDecision' });
    });
    decisionEl('decisionLocalRemove').addEventListener('click', () => {
      vscode.postMessage({ type: 'removeLocalDecisionModel', model: decisionEl('decisionLocalModel').value });
    });
    deferPaneRender('routing', 'decisionEngine', () => renderDecisionEngine());
    const TIERS = ['cloudflare', 'groq'];
    const TIER_CAPS = { image_width: 1024, image_bytes: 190000, timeout_ms: 5000, retention_days: 365, cloudflare_neurons: 10000, groq_rpm: 30, groq_rpd: 1000, groq_tpm: 8000, groq_tpd: 200000 };

    function routing(snapshot) {
      if (!snapshot) return;
      if (snapshot.decisionBackend !== undefined || snapshot.localDecision !== undefined) {
        renderDecisionEngine({
          ...(snapshot.decisionBackend !== undefined ? { decisionBackend: snapshot.decisionBackend } : {}),
          ...(snapshot.localDecision !== undefined ? { localDecision: snapshot.localDecision } : {}),
        });
      }
      const sig = JSON.stringify({ ...snapshot, localDecision: undefined });
      if (sig === routingSig) return;
      // Re-rendering under someone's cursor would drop the field they are typing in; wait until they leave it.
      if ((routingPane.contains(document.activeElement) || cloudflareSlot.contains(document.activeElement)) && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) { routingPending = snapshot; return; }
      routingSig = sig; routingPending = null;
      renderRouting(snapshot);
    }
    const flushRouting = () => setTimeout(() => { if (routingPending) routing(routingPending); }, 0);
    routingPane.addEventListener('focusout', flushRouting);

    function renderRouting(snapshot: Record<string, any>) {
      const before = new Map([...routingPane.querySelectorAll<HTMLDetailsElement>('details[data-key]')].map((node) => [node.dataset.key, node.open]));
      const cfg = snapshot.config;
      const connected = snapshot.connected || {};
      if(snapshot.configError)setRoutingStatus(snapshot.configError,'error');
      const save = (change) => { change(cfg); vscode.postMessage({ type: 'routingSave', config: cfg }); routingAction = { kind: 'save' }; setRoutingStatus('Saving…'); };
      const labelled = (title, hint) => el('div', 'cs-section', `<span class="cs-section-title">${title}</span><span class="cs-section-hint">${hint}</span>`);
      const button = (label, onClick, className = '', icon = '') => { const node = el('button', `cs-btn ${className}`, `${icon}<span></span>`); node.type = 'button'; node.querySelector('span').textContent = label; node.addEventListener('click', onClick); return node; };
      const link = (label, key) => button(label, () => vscode.postMessage({ type: 'openRoutingLink', key }), 'is-small is-quiet', ICON.ext);

      // Controls. Each one saves itself the moment it changes.
      const sw = (value, onChange, label) => { const node = el('button', 'cs-switch'); node.type = 'button'; node.setAttribute('role', 'switch'); node.setAttribute('aria-checked', String(!!value)); node.setAttribute('aria-label', label); node.addEventListener('click', () => { const next = node.getAttribute('aria-checked') !== 'true'; node.setAttribute('aria-checked', String(next)); onChange(next); }); return node; };
      const num = (value, name, onChange) => { const node = el('input', 'cs-num'); node.type = 'number'; node.min = '1'; if (TIER_CAPS[name]) node.max = String(TIER_CAPS[name]); node.value = value; node.addEventListener('change', () => onChange(Number(node.value))); return node; };
      const percent = (value, onChange) => {
        const wrap = el('div', 'cs-slider'); const range = el('input'); range.type = 'range'; range.min = '0'; range.max = '100'; range.step = '1'; range.value = String(Math.round(value * 100));
        const out = el('output', '', `${range.value}%`); range.addEventListener('input', () => { out.textContent = `${range.value}%`; }); range.addEventListener('change', () => onChange(Number(range.value) / 100)); wrap.append(range, out); return wrap;
      };
      const pick = (choices, value, onChange, label) => { const node = el('select', 'cs-select'); node.setAttribute('aria-label', label); for (const [id, text] of choices) { const option = el('option'); option.value = id; option.textContent = text; node.append(option); } node.value = value; node.addEventListener('change', () => onChange(node.value)); return node; };
      const setting = (title, desc, control, stacked = false) => { const node = el('div', `cs-set${stacked ? ' is-stack' : ''}`, '<div class="cs-info"><span class="cs-title"></span><span class="cs-desc"></span></div>'); node.querySelector('.cs-title').textContent = title; node.querySelector('.cs-desc').textContent = desc; node.append(control); return node; };
      const group = (key, icon, title, summary, rows) => {
        const node = el('details', 'cs-card cs-group'); node.dataset.key = key; node.open = before.get(key) ?? false;
        const head = el('summary', 'cs-row', `<span class="cs-icon">${icon}</span><div class="cs-info"><span class="cs-title"></span><span class="cs-desc"></span></div>${ICON.chevron}`);
        head.querySelector('.cs-title').textContent = title; head.querySelector('.cs-desc').textContent = summary;
        const list = el('div', 'cs-set-list'); list.append(...rows); node.append(head, list); return node;
      };

      // 1. Today's usage, in the bars the Voice tab uses. Compact: it is the part worth glancing at.
      const usage = snapshot.usage || {};
      const bar = (name, used, cap) => {
        const pct = Math.min(100, Math.round((used / cap) * 100));
        const row = el('div', 'cs-usage-row', `<div class="cs-usage-head"><span></span><span></span></div><div class="cs-usage-bar${pct >= 80 ? ' is-high' : ''}"><b style="--used:${pct}"></b></div>`);
        const [a, b] = row.querySelectorAll('.cs-usage-head span'); a.textContent = name; b.textContent = `${Math.round(used).toLocaleString()} of ${cap.toLocaleString()}`; return row;
      };
      const usageCard = el('section', 'cs-card cs-route-usage', `<div class="cs-usage-title"><span class="cs-title">Used today</span><span class="cs-desc"></span></div>`);
      usageCard.querySelector('.cs-desc').textContent = snapshot.reset
        ? `Counted on this computer. Resets at ${window.chatTime.clockTime(snapshot.reset)}` : 'Counted on this computer.';
      const groqRpdCap = usage.groq_rpd_limit > 0 ? Math.min(cfg.groq_rpd, usage.groq_rpd_limit) : cfg.groq_rpd;
      const bars = el('div', 'cs-usage'); bars.append(bar('Cloudflare Neurons', usage.neurons || 0, cfg.cloudflare_neurons), bar('Groq requests', usage.groq_requests || 0, groqRpdCap), bar('Groq tokens', usage.groq_tokens || 0, cfg.groq_tpd));
      usageCard.append(bars);
      const counts = usage.destination_turns || {};
      const distribution = el('p', 'cs-usage-foot');
      distribution.textContent = `CLI tasks today: Claude ${counts.claude || 0} · Codex ${counts.codex || 0} · Gemini ${counts.gemini || 0}`;
      distribution.title = 'Counts include manual sends; router benchmarks are excluded. Task counts are not token usage.';
      usageCard.append(distribution);

      const serviceRow = (name, account = false) => {
        const info = SERVICES[name], ok = !!connected[name];
        const row = el('details', account ? 'cs-provider cs-api cs-svc cs-svc-account' : 'cs-svc');
        row.dataset.key = `svc:${name}`; row.dataset.service = name; row.open = before.get(row.dataset.key) ?? !ok;
        row.style.setProperty('--tint', info.tint);
        const dotClass = ok ? ' is-ok' : ' is-warn';
        const stateClass = ok ? ' is-ok' : ' is-warn';
        const stateText = ok ? 'Connected' : 'Not connected';
        const neuronsUsed = Math.round(Number(usage?.neurons) || 0);
        const summaryLine = account
          ? (ok
              ? (name === 'cloudflare' && neuronsUsed > 0 ? `Auto routing · ${neuronsUsed.toLocaleString()} / ${Math.round(cfg.cloudflare_neurons || 10000).toLocaleString()} Neurons today` : info.summaryConnected)
              : info.summaryDisconnected)
          : '';
        const head = account
          ? el('summary', 'cs-row', `<span class="cs-icon">${info.icon}<i class="cs-dot${dotClass}"></i></span><div class="cs-info"><span class="cs-title-line"><span class="cs-title"></span><code class="cs-ver"></code></span><span class="cs-models"></span></div><span class="cs-state${stateClass}">${stateText}</span>${ICON.chevron}`)
          : el('summary', '', `<span class="cs-icon">${info.icon}<i class="cs-dot${dotClass}"></i></span><span class="cs-title"></span><span class="cs-state${stateClass}">${stateText}</span>${ICON.chevron}`);
        head.querySelector('.cs-title').textContent = info.name;
        if (account) {
          head.querySelector('.cs-ver').textContent = info.badge || 'API';
          head.querySelector('.cs-models').textContent = summaryLine;
        }
        const inner = el('div', 'cs-svc-body');
        const blurb = el('p', 'cs-guide-note'); blurb.textContent = info.blurb;
        const note = el('p', 'cs-guide-note'); note.textContent = info.note;
        if (!account) {
          const fields = el('div', 'cs-cred');
          const actions = el('div', 'cs-cred-actions');
          actions.append(button(ok ? 'Manage in Accounts' : 'Connect in Accounts', () => {
            showTab('accounts');
            const card = $(`${name}Account`);
            card.open = true;
            card.scrollIntoView({ block: 'center' });
            $(`${name}Key`).focus({ preventScroll: true });
          }, ok ? '' : 'is-primary'));
          if (name === 'groq') {
            const test = button('Test', () => {
              routingAction = { kind: 'test', provider: name };
              setRoutingStatus('Testing the connection…');
              vscode.postMessage({ type: 'routingTest', provider: name });
            });
            test.disabled = !ok;
            actions.append(test, link('Limits', 'groqLimits'));
          }
          fields.append(actions);
          inner.append(blurb);
          if (name === 'groq') inner.append(note);
          inner.append(fields);
        } else {
          const steps = el('ol', 'cs-steps');
          for (const [html, action] of info.steps) { const li = el('li', '', `<span>${html}</span>`); if (action) li.append(link(action[0], action[1])); steps.append(li); }
          const keyField = creds.cloudflareKey;
          creds.cloudflareAccount.placeholder = ok ? 'Saved. Paste again to replace' : 'Account ID (32 characters)';
          keyField.placeholder = ok ? 'Saved. Paste again to replace' : 'API token';
          const fields = el('div', 'cs-cred');
          const actions = el('div', 'cs-cred-actions');
          const test = button('Test', () => {
            routingAction = { kind: 'test', provider: name };
            setCloudflareStatus('Testing the connection…');
            vscode.postMessage({ type: 'routingTest', provider: name });
          });
          test.disabled = !ok;
          actions.append(button('Save and test', () => {
            const account = creds.cloudflareAccount.value.trim(), key = keyField.value.trim();
            if (!/^[a-f0-9]{32}$/i.test(account)) return setCloudflareStatus('Enter the 32-character hexadecimal Account ID from the Workers AI page.', 'error');
            if (!key) return setCloudflareStatus('Paste your API token first.', 'error');
            routingAction = { kind: 'connect', provider: name }; setCloudflareStatus('Saving…');
            vscode.postMessage({ type: 'routingConnect', provider: name, account, key });
          }, 'is-primary'), test);
          fields.append(creds.cloudflareAccount, keyField, actions, cloudflareStatus);
          inner.append(blurb, steps, note, fields);
        }
        row.append(head, inner);
        return row;
      };
      const anyConnected = connected.local || connected.localDecision || TIERS.some((name) => connected[name]);
      const routeCard = el('details', 'cs-card cs-route-hero'); routeCard.dataset.key = 'route'; routeCard.open = before.get('route') ?? !anyConnected;
      const routeHead = el('summary', 'cs-row', `<span class="cs-icon cs-icon-auto">${autoGlyph()}</span><div class="cs-info"><span class="cs-title">Auto-Routing</span><span class="cs-desc"></span></div><span class="cs-dots">${TIERS.map((name) => `<i class="${connected[name] ? 'is-ok' : ''}" title="${SERVICES[name].name} ${connected[name] ? 'connected' : 'not connected'}"></i>`).join('')}</span>${ICON.chevron}`);
      routeHead.querySelector('.cs-desc').textContent = connected.localDecision
        ? 'Auto uses your local decision model (llama.cpp). If unavailable, Clanker falls back to built-in rules.'
        : connected.local
          ? 'Auto uses Ollama to choose an assistant. If Ollama is unavailable, Clanker uses its built-in rules.'
          : `Applies only when you choose Auto in the model picker: a free AI then picks the model for each message. Mode: ${MODE_NAMES[cfg.router_mode]}.`;
      const serviceList = el('div', 'cs-svc-list'); serviceList.append(serviceRow('cloudflare'), serviceRow('groq'));
      routeCard.append(routeHead, serviceList);
      const cloudflareCard = cloudflareSlot.firstElementChild as HTMLDetailsElement | null;
      const cloudflareConnected = String(Boolean(connected.cloudflare));
      const cloudflareSig = `${cloudflareConnected}:${Math.round(Number(usage?.neurons) || 0)}`;
      if (cloudflareCard?.dataset.sig !== cloudflareSig) {
        const card = serviceRow('cloudflare', true);
        card.dataset.role = 'cloudflareAccount';
        card.dataset.connected = cloudflareConnected;
        card.dataset.sig = cloudflareSig;
        card.open = cloudflareCard && cloudflareCard.dataset.connected === cloudflareConnected ? cloudflareCard.open : !inModelSetup() && !connected.cloudflare;
        cloudflareSlot.replaceChildren(card);
      }

      // 4. Which service is asked first. The order is the primary tier, then the rest; the local fallback is always last.
      const order = cfg.tiers.includes(cfg.primary) ? [cfg.primary, ...cfg.tiers.filter((t) => t !== cfg.primary && t !== 'deterministic')] : [];
      const rows = [...order, ...TIERS.filter((t) => !order.includes(t))];
      const setOrder = (list) => save((c) => { c.tiers = [...list, 'deterministic']; c.primary = list[0] || 'deterministic'; });
      const orderCard = el('section', 'cs-card cs-order');
      rows.forEach((tier, index) => {
        const on = order.includes(tier);
        const item = el('div', `cs-order-row${on ? '' : ' is-off'}`, `<span class="cs-order-no">${on ? index + 1 : ''}</span><span class="cs-icon">${SERVICES[tier].icon}</span><div class="cs-info"><span class="cs-title"></span><span class="cs-desc"></span></div>`);
        item.querySelector('.cs-title').textContent = SERVICES[tier].name;
        const desc = item.querySelector('.cs-desc');
        desc.textContent = !on ? 'Skipped' : !connected[tier] ? 'On, but not connected yet' : index === 0 ? 'Asked first' : 'Asked if the first one fails';
        desc.classList.toggle('is-warn', on && !connected[tier]);
        const move = (delta) => { const list = [...order]; [list[index], list[index + delta]] = [list[index + delta], list[index]]; setOrder(list); };
        const arrows = el('div', 'cs-order-move');
        const up = el('button', 'cs-icon-btn', ICON.up); up.type = 'button'; up.setAttribute('aria-label', `Move ${SERVICES[tier].name} up`); up.disabled = !on || index === 0; up.addEventListener('click', () => move(-1));
        const down = el('button', 'cs-icon-btn', ICON.down); down.type = 'button'; down.setAttribute('aria-label', `Move ${SERVICES[tier].name} down`); down.disabled = !on || index >= order.length - 1; down.addEventListener('click', () => move(1));
        arrows.append(up, down);
        item.append(arrows, sw(on, (next) => setOrder(next ? [...order, tier] : order.filter((t) => t !== tier)), `Use ${SERVICES[tier].name}`));
        orderCard.append(item);
      });
      orderCard.append(el('div', 'cs-order-row is-fixed', `<span class="cs-order-no">•</span><span class="cs-icon">${ICON.cube}</span><div class="cs-info"><span class="cs-title">Simple local rules</span><span class="cs-desc">Always last. Works offline and never leaves this computer.</span></div>`));

      // 5. The fine print, in collapsed groups with a one-line summary each.
      const pct = (v) => `${Math.round(v * 100)}%`;
      const privateArea = el('textarea', 'cs-area'); privateArea.rows = 3; privateArea.value = cfg.never_send.join('\n'); privateArea.placeholder = 'One project ID or path per line'; privateArea.setAttribute('aria-label', 'Private projects');
      privateArea.addEventListener('change', () => save((c) => { c.never_send = privateArea.value.split('\n').map((x) => x.trim()).filter(Boolean); }));
      const textField=(value,label,change)=>{const node=el('input','cs-field');node.value=value;node.setAttribute('aria-label',label);node.addEventListener('change',()=>change(node.value));return node;};
      const groups = [
        group('g:decide', ICON.sliders, 'How it decides', `Confidence ${pct(cfg.confidence)} · ${cfg.retry ? 'retries' : 'no retry'} · ${cfg.switching ? 'may switch models' : 'keeps the model'}`, [
          setting('Spread usage across providers', 'Aim for an even share of tasks when models fit similarly. Manual choices still win.', sw(cfg.balance_providers, (v) => save((c) => { c.balance_providers = v; }), 'Balance provider usage')),
          setting('Confidence needed', 'Below this, the router uses your editable fallback policy or eligible default.', percent(cfg.confidence, (v) => save((c) => { c.confidence = v; }))),
          setting('Retry with the stronger Cloudflare model', 'When the quick answer is not confident enough.', sw(cfg.retry, (v) => save((c) => { c.retry = v; }), 'Retry low confidence')),
          setting('Default model', 'Used when the router is unsure.', pick([['', 'Follow fallback policy'], ...snapshot.models.map((m) => [m.id, m.label || m.id])], cfg.default_model, (v) => save((c) => { c.default_model = v; }), 'Default model')),
          setting('Switch models within a provider', 'Lets the router move between models of the same CLI mid-chat.', sw(cfg.switching, (v) => save((c) => { c.switching = v; }), 'Allow switching')),
          setting('Switching threshold', 'How much better (by benchmarks or the router’s own scores) a model on another CLI must be before a chat leaves its CLI. Models of the same CLI are re-picked every turn.', percent(cfg.hysteresis, (v) => save((c) => { c.hysteresis = v; }))),
        ]),
        group('g:session', ICON.layers, 'Chat sessions', cfg.session_mode === 'always_new' ? 'Always new' : 'Continues when possible', [
          setting('Sessions', 'Continuing keeps the CLI\'s cache warm.', pick([['continue_when_possible', 'Continue when possible'], ['always_new', 'Always start new']], cfg.session_mode, (v) => save((c) => { c.session_mode = v; }), 'Session mode')),
          setting('Start a new session at', 'Applies to harnesses without native auto-compaction.', percent(cfg.context_threshold, (v) => save((c) => { c.context_threshold = v; }))),
          setting('Prepare a summary at', 'Must be lower than the value above.', percent(cfg.summary_start, (v) => save((c) => { c.summary_start = v; }))),
        ]),
        group('g:image', ICON.image, 'Screenshots', cfg.screenshot ? `Sent downscaled, up to ${cfg.image_width}px` : 'Never sent to the router', [
          setting('Send a screenshot copy', 'Pixels may contain secrets. The original goes to your CLI either way.', sw(cfg.screenshot, (v) => save((c) => { c.screenshot = v; }), 'Send screenshot copy')),
          setting('Maximum width', `Pixels, up to ${TIER_CAPS.image_width}.`, num(cfg.image_width, 'image_width', (v) => save((c) => { c.image_width = v; }))),
          setting('Maximum size', `Bytes, up to ${TIER_CAPS.image_bytes.toLocaleString()}.`, num(cfg.image_bytes, 'image_bytes', (v) => save((c) => { c.image_bytes = v; }))),
        ]),
        group('g:privacy', ICON.lock, 'Privacy and logs', `${cfg.redaction ? 'Redacts secrets' : 'No redaction'} · ${cfg.never_send.length} private project${cfg.never_send.length === 1 ? '' : 's'} · ${cfg.logging ? `logs ${cfg.retention_days} days` : 'no log'}`, [
          setting('Redact secrets', 'Strips keys and tokens before anything leaves this computer.', sw(cfg.redaction, (v) => save((c) => { c.redaction = v; }), 'Redact external routing input')),
          setting('Private projects', 'Never sent to Cloudflare or Groq. Chats there use the local rules.', privateArea, true),
          setting('Log routing decisions', 'Kept in this extension\'s storage on your computer.', sw(cfg.logging, (v) => save((c) => { c.logging = v; }), 'Log routing decisions')),
          setting('Keep logs for', `Days, up to ${TIER_CAPS.retention_days}.`, num(cfg.retention_days, 'retention_days', (v) => save((c) => { c.retention_days = v; }))),
        ]),
        group('g:limits', ICON.gauge, 'Free-tier limits', `${cfg.cloudflare_neurons.toLocaleString()} Neurons · ${cfg.groq_rpd.toLocaleString()} Groq requests a day`, [
          setting('Cloudflare Neurons a day', `Up to ${TIER_CAPS.cloudflare_neurons.toLocaleString()}, the free allowance.`, num(cfg.cloudflare_neurons, 'cloudflare_neurons', (v) => save((c) => { c.cloudflare_neurons = v; }))),
          setting('Groq requests a minute', `Up to ${TIER_CAPS.groq_rpm}.`, num(cfg.groq_rpm, 'groq_rpm', (v) => save((c) => { c.groq_rpm = v; }))),
          setting('Groq requests a day', `Up to ${TIER_CAPS.groq_rpd.toLocaleString()}.`, num(cfg.groq_rpd, 'groq_rpd', (v) => save((c) => { c.groq_rpd = v; }))),
          setting('Groq tokens a minute', `Up to ${TIER_CAPS.groq_tpm.toLocaleString()}. Match your account's limit.`, num(cfg.groq_tpm, 'groq_tpm', (v) => save((c) => { c.groq_tpm = v; }))),
          setting('Groq tokens a day', `Up to ${TIER_CAPS.groq_tpd.toLocaleString()}.`, num(cfg.groq_tpd, 'groq_tpd', (v) => save((c) => { c.groq_tpd = v; }))),
          setting('Move Groq work to Cloudflare at', 'Past this share of any Groq limit, text work (cleanup, titles, summaries, routing) goes to Cloudflare GPT OSS 120B, which also takes over whenever Groq refuses. It draws on the Neurons above.', percent(cfg.groq_spill, (v) => save((c) => { c.groq_spill = v; }))),
          setting('Answer simple tasks with the text model', 'When every CLI model is out of usage, the configured text model can answer short text-only tasks.', sw(cfg.groq_destination, (v) => save((c) => { c.groq_destination = v; }), 'Text model as destination')),
          setting('Give up after', `Milliseconds, up to ${TIER_CAPS.timeout_ms.toLocaleString()}.`, num(cfg.timeout_ms, 'timeout_ms', (v) => save((c) => { c.timeout_ms = v; }))),
        ]),
      ];

      const profiles: Record<string, any> = cfg.task_profiles || {};
      const profileRows: HTMLElement[] = Object.entries<any>(profiles).map(([id, p]) => {
        const patch=(key,value)=>save(c=>{c.task_profiles[id]={...c.task_profiles[id],[key]:value};});
        const rows=[
          setting('Name','Shown to the classifier.',textField(p.label,'Profile name '+id,v=>patch('label',v))),
          setting('Keywords','Comma-separated phrases that suggest this task.',textField(p.keywords.join(', '),'Keywords '+id,v=>patch('keywords',v.split(',').map(x=>x.trim()).filter(Boolean))),true),
          setting('Excluded keywords','A match suppresses this profile.',textField(p.exclude_keywords.join(', '),'Excluded keywords '+id,v=>patch('exclude_keywords',v.split(',').map(x=>x.trim()).filter(Boolean))),true),
          setting('Priority','Higher wins when several profiles match.',textField(p.priority,'Priority '+id,v=>patch('priority',Number(v)))),
          setting('Complexity','Used by the local fallback.',percent(p.complexity,v=>patch('complexity',v))),
          button('Remove profile',()=>save(c=>{delete c.task_profiles[id];for(const model of Object.values(c.models))for(const key of ['tasks','avoid_tasks'])if(model[key])model[key]=model[key].filter(x=>x!==id);}), 'is-quiet')
        ];
        return group('profile:'+id,ICON.sliders,p.label,id,rows);
      });
      profileRows.push(button('Add task profile',()=>{let id='custom';let n=1;while(profiles[id])id='custom_'+n++;save(c=>{c.task_profiles[id]={label:'Custom task',keywords:[],exclude_keywords:[],priority:0,complexity:.5};});}));
      groups.push(group('g:profiles',ICON.sliders,'Task profiles','Editable hints and fallback assignments',profileRows));
      const policyRows=Object.entries(cfg.policy||{}).map(([key,value])=>setting(key.replaceAll('_',' '),'Applied to routing decisions and request preparation.',textField(value,key,v=>save(c=>{c.policy[key]=Number(v);})))) ;
      for (const agent of [...new Set<string>(snapshot.models.map((m: any) => m.agent))]) policyRows.push(setting(agent + ' share weight', '1 for each provider gives equal targets; 2 gives twice the target share.', textField(cfg.provider_weights?.[agent] || 1, agent + ' share weight', (v: any) => save((c: any) => { c.provider_weights = { ...c.provider_weights, [agent]: Number(v) }; }))));
      policyRows.push(setting('Fallback order','Comma-separated: profiles, probabilities, capacity.',textField(cfg.fallback_order.join(', '),'Fallback order',v=>save(c=>{c.fallback_order=v.split(',').map(x=>x.trim()).filter(Boolean);})),true));
      groups.push(group('g:policy',ICON.gauge,'Routing policy','Balance margins, quota cutoff and input limits',policyRows));
      const json=el('textarea','cs-area');json.rows=12;json.value=JSON.stringify(cfg,null,2);json.setAttribute('aria-label','Routing configuration JSON');
      groups.push(group('g:json',ICON.cube,'Full configuration','The same JSON used by the router',[json,button('Apply JSON',()=>{try{const next=JSON.parse(json.value);save(c=>{for(const key of Object.keys(c))delete c[key];Object.assign(c,next);});}catch(e){setRoutingStatus(e.message,'error');}})]));

      // Per-model capabilities, grouped by CLI.
      const modelRows = [];
      const byAgent: Record<string, any[]> = {};
      for (const model of snapshot.models) (byAgent[model.agent || 'other'] ||= []).push(model);
      for (const [agent, list] of Object.entries<any[]>(byAgent)) {
        const head = el('div', 'cs-model-head', `<span class="cs-head-icon">${LOGO[agent] || ICON.cube}</span><span class="cs-head-name"></span><span class="cs-head-count">${list.length}</span>`);
        head.dataset.agent = agent; head.querySelector('.cs-head-name').textContent = CLI_LABELS[agent] || agent; modelRows.push(head);
        for (const model of list) {
          const own = cfg.models[model.id] || {};
          const patch = (field, value) => save((c) => { c.models[model.id] = { ...c.models[model.id], [field]: value }; });
          const node = el('details', 'cs-model-card'); node.dataset.key = `model:${model.id}`; node.open = before.get(node.dataset.key) ?? false;
          const summary = el('summary', '', `<span class="cs-model-label"></span>${own.enabled === false ? '<span class="cs-tag">Off</span>' : ''}${ICON.chevron}`); summary.querySelector('.cs-model-label').textContent = model.label || model.id;
          const text = el('input', 'cs-field'); text.value = own.description || model.description || ''; text.placeholder = 'Strengths, speed and cost'; text.addEventListener('change', () => patch('description', text.value));
          const ctx = el('input', 'cs-num'); ctx.type = 'number'; ctx.min = '1024'; ctx.value = own.context || model.context || model.contextWindow || cfg.policy?.default_context || 128000; ctx.addEventListener('change', () => patch('context', Number(ctx.value)));
          const assigned=el('div');
          for (const [id, p] of Object.entries<any>(profiles)) { const label = el('label', 'cs-set'); const check = el('input'); check.type = 'checkbox'; check.checked = (own.tasks || []).includes(id); check.addEventListener('change', () => patch('tasks', check.checked ? [...new Set([...(own.tasks || []), id])] : (own.tasks || []).filter((x: any) => x !== id))); label.append(check, document.createTextNode(p.label)); assigned.append(label); }
          node.append(summary,
            setting('Preferred tasks','Breaks ties between equally priced good-enough models in Auto, and guides the offline fallback. No assignments means general capacity ranking.',assigned,true),
            setting('Avoid tasks','Comma-separated profile IDs.',textField((own.avoid_tasks||[]).join(', '),'Avoid tasks '+model.id,v=>patch('avoid_tasks',v.split(',').map(x=>x.trim()).filter(Boolean))),true),
            setting('Use this model', 'Off keeps the router from choosing it.', sw(own.enabled !== false, (v) => patch('enabled', v), 'Enabled')),
            setting('Use in Auto', 'Off keeps this model available for manual selection only.', sw(own.auto_enabled !== false, (v) => patch('auto_enabled', v), 'Use in Auto')),
            setting('Understands images', 'Needed for screenshots.', sw(own.vision ?? model.vision ?? false, (v) => patch('vision', v), 'Vision supported')),
            setting('Context window', 'Tokens.', ctx),
            setting('Capability', 'How hard a task it should be given.', percent(own.complexity ?? .5, (v) => patch('complexity', v))),
            setting('Description', 'Helps the router choose.', text, true));
          modelRows.push(node);
        }
      }
      const modelGroup = group('g:models', ICON.cube, 'Models', `${snapshot.models.length} models the router can choose from`, modelRows);

      // Reset, export and import: rarely needed, so quiet and last.
      const footer = el('div', 'cs-footer');
      footer.append(
        button('Open config',()=>vscode.postMessage({type:'openRoutingConfig'}),'is-quiet'),
        button('Edit with AI',()=>vscode.postMessage({type:'editRoutingConfigWithAI'}),'is-quiet'),
        button('Reset to defaults', () => { routingAction = { kind: 'save' }; vscode.postMessage({ type: 'routingReset' }); }, 'is-quiet', ICON.reset),
        button('Export', () => { const a = document.createElement('a'); const url = URL.createObjectURL(new Blob([JSON.stringify(cfg, null, 2)], { type: 'application/json' })); a.href = url; a.download = 'routing-config.json'; a.click(); URL.revokeObjectURL(url); }, 'is-quiet', ICON.up),
        button('Import', () => { const file = document.createElement('input'); file.type = 'file'; file.accept = '.json'; file.onchange = async () => { try { routingAction = { kind: 'save' }; vscode.postMessage({ type: 'routingSave', config: JSON.parse(await file.files[0].text()) }); } catch { setRoutingStatus('That file is not valid JSON.', 'error'); } }; file.click(); }, 'is-quiet', ICON.down),
      );

      const routingHead = el('div', 'cs-pane-head', '<h3 class="cs-pane-title">Auto-Routing</h3><p class="cs-pane-sub">Used only when you choose Auto in the model picker. Other models run exactly as picked.</p>');
      const routingBody = el('div', 'cs-pane-body');
      routingBody.append(
        routingStatus, decisionCard, usageCard, routeCard,
        labelled('Order', 'Who is asked first'), orderCard,
        labelled('Fine-tune', 'The defaults are fine'), ...groups, modelGroup, footer,
      );
      routingPane.replaceChildren(routingHead, routingBody);
      setTabMeta('tabMetaRouting', connected.localDecision ? 'Local' : (MODE_NAMES[cfg.router_mode] || 'Manual'));
    }
    function routingResult(result) {
      const action = routingAction || {};
      routingAction = null;
      const localDecisionStatus = decisionEl('decisionLocalStatus');
      const setResultStatus = action.provider === 'cloudflare'
        ? setCloudflareStatus
        : action.provider === 'local-decision'
          ? (text: string, state?: string) => { delete localDecisionStatus.dataset.transient; setStatus(localDecisionStatus, text, state); }
          : setRoutingStatus;
      if (!result.ok) { setResultStatus(result.error, 'error'); routingSig = ''; vscode.postMessage({ type: 'requestFleet' }); return; }
      if (action.kind === 'connect') {
        creds.cloudflareAccount.value = ''; creds.cloudflareKey.value = '';
        routingAction = { kind: 'test', provider: action.provider }; setResultStatus('Saved. Testing the connection…');
        vscode.postMessage({ type: 'routingTest', provider: action.provider });
      } else if (action.kind === 'test') setResultStatus(`${SERVICES[action.provider]?.name || 'Service'} is working.`, 'ok');
      else setResultStatus('Saved.', 'ok');
    }
    // The same live picker visits onboarding Step 2, keeping its listeners, state and host updates intact.
    const modelPickerCard = (roleIndex.get('modelList') || stage.querySelector('[data-role="modelList"]')).closest('.cs-grp') || (roleIndex.get('modelList') || stage.querySelector('[data-role="modelList"]')).closest('.cs-card');
    // A number typed into settings.json that the list lacks (say 7) still shows up as itself.
    const setRailSelect = (select, value) => {
      if (!select || !Number.isInteger(value)) return;
      if (![...select.options].some(option => Number(option.value) === value)) {
        const option = new Option(String(value), String(value));
        select.insertBefore(option, [...select.options].find(item => Number(item.value) > value || Number(item.value) === 0) || null);
      }
      select.value = String(value);
    };
    let setupApiGroup;
    const $ = (role) => {
      const hit = roleIndex.get(role);
      if (hit) return hit;
      const found = body.querySelector(`[data-role="${role}"]`) || stage.querySelector(`[data-role="${role}"]`) || modelPickerCard?.querySelector(`[data-role="${role}"]`) || setupApiGroup?.querySelector(`[data-role="${role}"]`);
      if (found) roleIndex.set(role, found as HTMLElement);
      return found;
    };
    const setTabMeta = (role, text) => { const node = $(role); if (node) node.textContent = text || ''; };
    const sidebarSwitches = new Map();
    for (const { id, label, description } of window.SIDEBAR_CONTROLS || []) {
      const row = el('div', 'cs-row cs-sidebar-control');
      const info = el('div', 'cs-info');
      const title = el('span', 'cs-title'); title.textContent = label;
      const desc = el('span', 'cs-desc'); desc.textContent = description;
      desc.id = `sidebar-description-${id}`;
      const toggle = el('button', 'cs-switch');
      toggle.type = 'button';
      toggle.setAttribute('role', 'switch');
      toggle.setAttribute('aria-label', label);
      toggle.setAttribute('aria-describedby', desc.id);
      toggle.addEventListener('click', () => onSidebarControl?.(id, toggle.getAttribute('aria-checked') !== 'true'));
      info.append(title, desc);
      row.append(info, toggle);
      $(id === 'detail' || id === 'usage' ? 'sidebarInfo' : 'sidebarActions').append(row);
      sidebarSwitches.set(id, toggle);
    }
    function syncSidebarControls(enabled) {
      for (const [id, toggle] of sidebarSwitches) toggle.setAttribute('aria-checked', String(enabled.includes(id)));
    }
    syncSidebarControls(window.SIDEBAR_ENABLED || []);
    const accountsPane = stage.querySelector('[data-pane="accounts"]');
    const accountsSlot = $('generalAccountsSlot');
    const cloudflareSlot = el('div', 'cs-slot-contents');
    cloudflareSlot.addEventListener('focusout', flushRouting);
    creds.cloudflareKey.dataset.role = 'cloudflareKey';
    const cliHeading = $('providers').previousElementSibling;
    accountsPane.querySelector('.cs-pane-head').append(cliHeading);
    const apiProviders = el('div', 'cs-providers cs-api-providers');
    const apiGroup = el('div', 'cs-grp cs-auxiliary', '<div class="cs-grp-head"><span class="cs-grp-title">Text &amp; speech models</span></div>');
    setupApiGroup = apiGroup;
    const localCard = el('details', 'cs-provider cs-api', `
      <summary class="cs-row"><span class="cs-icon">${ICON.cube}</span><div class="cs-info"><span class="cs-title">Local models</span><span class="cs-desc" data-role="localModelsLabel">Use Ollama for text and Whisper for dictation</span></div>${ICON.chevron}</summary>
      <div class="cs-row cs-row-wrap">
        <label class="cs-info" for="cs-local-text-model"><span class="cs-title">Ollama model</span><span class="cs-desc">Used for formatting, chat titles and routing. CLI chats use their own accounts.</span></label>
        <select id="cs-local-text-model" class="cs-select" data-role="localTextModel">
          <option value="">Use connected cloud services</option>
          <option value="qwen3.5:9b">Qwen 3.5 9B · 6.6 GB</option>
          <option value="gpt-oss:20b">GPT-OSS 20B · 14 GB</option>
          <option value="qwen3.8:27b">Qwen 3.8 27B · 18 GB</option>
          <option value="gpt-oss:120b">GPT-OSS 120B · 65 GB</option>
        </select>
      </div>
      <p class="cs-auxiliary-note">Install Ollama with cloud access disabled, then run <code data-role="localModelCommand"></code>. Allow extra RAM or VRAM beyond the download size. For offline Auto-Routing without Ollama, install a local decision model under Auto-Routing.</p>
      <div class="cs-actions cs-auxiliary-actions">
        <button class="cs-btn is-small" type="button" data-role="applyLocalText">Apply</button>
        <button class="cs-btn is-small is-primary" type="button" data-role="applyLocalAll">Use local text and voice</button>
        <button class="cs-btn is-small" type="button" data-role="setupWhisper" hidden>Install speech model</button>
      </div>
      <p class="cs-status cs-status-flush" role="status" data-role="localTextStatus"></p>`);
    const hostedModel = el('div', 'cs-row cs-row-wrap cs-api-hosted-row', `
      <label class="cs-info" for="cs-groq-text-model"><span class="cs-title">Groq text model</span><span class="cs-desc">Used when connected and local text is off.</span></label>
      <select id="cs-groq-text-model" class="cs-select" data-role="groqTextModel">
        <option value="openai/gpt-oss-120b">GPT-OSS 120B</option>
        <option value="qwen/qwen3.8-27b">Qwen 3.8 27B · Preview</option>
        <option value="openai/gpt-oss-20b">GPT-OSS 20B</option>
      </select>`);
    const COLAB_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4.54 9.46L2.19 7.1a6.93 6.93 0 0 0 0 9.79l2.36-2.36A3.59 3.59 0 0 1 4.54 9.46z" fill="#E8710A"/><path d="M2.19 7.1L4.54 9.46a3.59 3.59 0 0 1 5.08 0l1.71-2.93h.01l-.1-.08A6.93 6.93 0 0 0 2.19 7.1z" fill="#F9AB00"/><path d="M11.34 17.46l-1.72-2.93a3.59 3.59 0 0 1-5.08 0L2.19 16.9a6.93 6.93 0 0 0 9.05.64l.1-.08z" fill="#F9AB00"/><path d="M12 7.1a6.93 6.93 0 0 0 0 9.79l2.36-2.36a3.59 3.59 0 1 1 5.08-5.08L21.8 7.1A6.93 6.93 0 0 0 12 7.1z" fill="#F9AB00"/><path d="M21.81 7.1l-2.36 2.36a3.59 3.59 0 0 1-5.08 5.08L12 16.89a6.93 6.93 0 0 0 9.81-9.79z" fill="#E8710A"/></svg>';
    const colabCard = el('details', 'cs-provider cs-api cs-colab', `
      <summary class="cs-row">
        <span class="cs-icon">${COLAB_ICON}<i class="cs-dot" data-role="colabDot"></i></span>
        <div class="cs-info"><span class="cs-title-line"><span class="cs-title">Google Colab</span><code class="cs-ver">GPU</code></span><span class="cs-models" data-role="colabSub">Cloud GPUs · Parallel Blender rendering — sign in with Google</span></div>
        <span class="cs-state" data-role="colabTag">Not signed in</span>${ICON.chevron}
      </summary>
      <p class="cs-provider-note" data-role="colabDesc">Sign in with one or more Google accounts to render Blender scenes in parallel on Colab GPUs. Credentials stay isolated per account — no terminal needed.</p>
      <div class="cs-colab-list" data-role="colabList" hidden></div>
      <div class="cs-actions cs-colab-actions">
        <button class="cs-btn is-primary" data-role="colabSignIn" type="button">Sign in with Google</button>
        <button class="cs-btn is-small" data-role="colabCheckUsage" type="button" hidden>${ICON.refresh}<span>Check usage</span></button>
        <button class="cs-btn is-small" data-role="colabOpenUrl" type="button" hidden>Open browser again</button>
        <button class="cs-btn is-small is-quiet" data-role="colabCopyUrl" type="button" hidden>Copy link</button>
        <button class="cs-btn is-small is-quiet" data-role="colabCancel" type="button" hidden>Cancel</button>
      </div>
      <p class="cs-status" data-role="colabStatus" role="status"></p>`);
    apiProviders.append(localCard, $('groqAccount'), cloudflareSlot, colabCard, hostedModel);
    apiGroup.append(apiProviders);
    const unifiedProvidersGroup = el('div', 'cs-grp cs-unified-providers', `
      <div class="cs-grp-head">
        <span class="cs-grp-title">Add &amp; manage providers</span>
        <div class="cs-actions">
          <button class="cs-btn is-small is-quiet" data-role="unifiedDetectBtn" type="button">${ICON.refresh}<span>Re-detect</span></button>
        </div>
      </div>
      <section class="cs-card cs-up-card" data-role="unifiedProvidersCard">
        <div class="cs-up-toolbar">
          <label class="cs-model-search cs-up-search">${ICON.search}<input data-role="unifiedProviderSearch" type="search" placeholder="Search providers" aria-label="Search providers" autocomplete="off" spellcheck="false"></label>
          <div class="cs-up-filters" role="group" aria-label="Filter providers" data-role="unifiedProviderFilters">
            <button class="cs-skill-chip" type="button" data-up-filter="all" aria-pressed="true">All</button>
            <button class="cs-skill-chip" type="button" data-up-filter="configured" aria-pressed="false">Configured</button>
            <button class="cs-skill-chip" type="button" data-up-filter="installed" aria-pressed="false">Installed</button>
            <button class="cs-skill-chip" type="button" data-up-filter="acp" aria-pressed="false">ACP</button>
          </div>
        </div>
        <div class="cs-up-list" data-role="unifiedProviderList"></div>
        <div class="cs-up-more-row" data-role="unifiedMoreRow" hidden>
          <button class="cs-btn is-small is-quiet" data-role="unifiedShowAllBtn" type="button">Show all providers</button>
        </div>
        <details class="cs-up-advanced" data-role="acpAdvancedDetails">
          <summary>Advanced · Custom ACP transport, command &amp; args</summary>
          <div class="cs-up-adv-body">
            <p class="cs-note">Existing <code>aiChatPanel.acpAgents</code> entries are preserved automatically. Edit any transport command, flags, default model, or mode here.</p>
            <form class="cs-acp-form cs-up-adv-form" data-role="unifiedAcpAdvForm">
              <div class="cs-acp-grid">
                <label class="cs-acp-field"><span>Agent ID</span><input class="cs-field" data-role="upAdvId" type="text" placeholder="opencode" autocomplete="off" spellcheck="false" required></label>
                <label class="cs-acp-field"><span>Display name</span><input class="cs-field" data-role="upAdvLabel" type="text" placeholder="OpenCode" autocomplete="off" spellcheck="false"></label>
                <label class="cs-acp-field"><span>Command</span><input class="cs-field" data-role="upAdvCmd" type="text" placeholder="opencode" autocomplete="off" spellcheck="false" required></label>
                <label class="cs-acp-field"><span>Arguments</span><input class="cs-field" data-role="upAdvArgs" type="text" placeholder="acp" autocomplete="off" spellcheck="false"></label>
                <label class="cs-acp-field"><span>Model <em class="cs-acp-opt">(optional)</em></span><input class="cs-field" data-role="upAdvModel" type="text" placeholder="Auto-discovered when empty" autocomplete="off" spellcheck="false"></label>
                <label class="cs-acp-field"><span>Mode <em class="cs-acp-opt">(optional)</em></span><input class="cs-field" data-role="upAdvMode" type="text" placeholder="e.g. code" autocomplete="off" spellcheck="false"></label>
              </div>
              <div class="cs-acp-form-foot">
                <span class="cs-status cs-acp-status" data-role="upAdvStatus" role="status"></span>
                <div class="cs-actions">
                  <button class="cs-btn is-quiet is-small" data-role="upAdvTestBtn" type="button">Verify</button>
                  <button class="cs-btn is-primary is-small" data-role="upAdvSaveBtn" type="submit">${ICON.check}<span>Save provider</span></button>
                </div>
              </div>
            </form>
          </div>
        </details>
      </section>
    `);
    unifiedProvidersGroup.dataset.role = 'unifiedProvidersGroup';
    indexRoles(apiGroup);
    indexRoles(unifiedProvidersGroup);
    roleIndex.set('unifiedProvidersGroup', unifiedProvidersGroup);
    const inspector = el('div', 'cs-inspector');
    const choices = el('div', 'cs-provider-choices');
    choices.setAttribute('role', 'group');
    choices.setAttribute('aria-label', 'CLI providers');
    inspector.append(choices, $('providers'));
    accountsSlot.append(inspector, unifiedProvidersGroup, apiGroup, $('accountsUpdatesGrp'), stage.querySelector('.cs-footer'));
    const apiHome = document.createComment('text and speech models');
    apiGroup.before(apiHome);
    const inModelSetup = () => apiGroup.parentElement?.dataset.role === 'setupAuxiliaryModels';
    const localSelect = $('localTextModel');
    const hostedSelect = $('groqTextModel');
    const applyLocalText = $('applyLocalText');
    const applyLocalAll = $('applyLocalAll');
    const whisperInstall = $('setupWhisper');
    const localStatus = $('localTextStatus');
    const localCommand = $('localModelCommand');
    let activeLocalModel = '', localModelPending = false, localVoiceActive = false;
    function renderLocalActions() {
      const model = localSelect.value;
      applyLocalText.disabled = localModelPending || model === activeLocalModel;
      applyLocalText.textContent = model ? 'Use for text' : 'Use hosted text';
      applyLocalAll.disabled = localModelPending || !model || (model === activeLocalModel && localVoiceActive);
      localSelect.disabled = localModelPending;
      hostedSelect.disabled = Boolean(activeLocalModel);
      const command = `ollama pull ${model || 'qwen3.5:9b'}`;
      if (localCommand.textContent !== command) localCommand.textContent = command;
    }
    function applyLocal(localVoice) {
      localModelPending = true;
      renderLocalActions();
      setStatus(localStatus, localSelect.value ? 'Checking Ollama…' : 'Saving…');
      vscode.postMessage({ type: 'setLocalTextModel', model: localSelect.value, localVoice });
    }
    localSelect.addEventListener('change', renderLocalActions);
    applyLocalText.addEventListener('click', () => applyLocal(false));
    applyLocalAll.addEventListener('click', () => applyLocal(true));
    hostedSelect.addEventListener('change', () => vscode.postMessage({ type: 'setGroqTextModel', model: hostedSelect.value }));
    whisperInstall.addEventListener('click', () => vscode.postMessage({ type: 'installLocalStt', model: voiceState?.localModel }));
    renderLocalActions();
    const updateAll = document.createElement('button');
    updateAll.type = 'button';
    updateAll.className = 'cs-btn is-small is-primary';
    updateAll.textContent = 'Update all';
    updateAll.hidden = true;
    updateAll.addEventListener('click', () => vscode.postMessage({ type: 'updateAllClis' }));
    $('checkCliConnections').before(updateAll);
    const modelsBody = $('modelsBody');
    modelsBody.prepend(modelPickerCard);
    const modelPickerHome = document.createComment('available models');
    modelPickerCard.before(modelPickerHome);
    const ICONS = window.AGENT_ICONS || {};
    const MP = window.modelPrompts;
    const names = window.AGENT_NAMES || { claude: 'Claude Code', codex: 'Codex', gemini: 'Antigravity' };
    const tabs = stage.querySelectorAll('.cs-tab');
    const panes: HTMLElement[] = [...stage.querySelectorAll('.cs-pane')];
    for (const pane of panes) {
      const id = pane.dataset.pane;
      if (id) paneMap.set(id, pane);
    }
    // A11Y-01: Link every tab <-> tabpanel via aria-controls / aria-labelledby and wire WAI-ARIA radiogroup arrow keys.
    tabs.forEach((tab) => {
      const id = tab.dataset.tab;
      if (!id) return;
      tab.id ||= `cs-tab-${id}`;
      tab.setAttribute('aria-controls', `cs-pane-${id}`);
    });
    panes.forEach((pane) => {
      const id = pane.dataset.pane;
      if (!id) return;
      pane.id ||= `cs-pane-${id}`;
      pane.setAttribute('aria-labelledby', `cs-tab-${id}`);
    });
    const syncRadioTabIndexes = (group) => {
      const radios = [...group.querySelectorAll('[role="radio"], .mode-pill, .provider-pill, .format-pill')];
      if (!radios.length) return;
      const checked = radios.find((r) => r.getAttribute('aria-checked') === 'true' || r.classList.contains('active')) || radios.find((r) => !r.disabled) || radios[0];
      radios.forEach((r) => { r.tabIndex = r === checked ? 0 : -1; });
    };
    stage.querySelectorAll('[role="radiogroup"]').forEach((group) => {
      syncRadioTabIndexes(group);
      group.addEventListener('click', () => requestAnimationFrame(() => syncRadioTabIndexes(group)));
      group.addEventListener('keydown', (event) => {
        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
        const radios = [...group.querySelectorAll('[role="radio"], .mode-pill, .provider-pill, .format-pill')].filter((r) => !r.disabled && !r.hidden);
        if (radios.length < 2) return;
        const cur = radios.indexOf(event.target.closest('button'));
        if (cur < 0) return;
        event.preventDefault();
        const nextIdx = event.key === 'Home' ? 0
          : event.key === 'End' ? radios.length - 1
            : (event.key === 'ArrowRight' || event.key === 'ArrowDown')
              ? (cur + 1) % radios.length
              : (cur - 1 + radios.length) % radios.length;
        const next = radios[nextIdx];
        radios.forEach((r) => { r.tabIndex = r === next ? 0 : -1; });
        next.focus();
        next.click();
      });
    });
    const TAB_ALIASES = { general: 'accounts', loops: 'safety', compliance: 'safety' };
    const pingLabel = $('pingClis').querySelector('span');
    const formatPills = stage.querySelectorAll('.format-pill');
    const statusWordingRow = $('statusWordingRow');
    const statusWordingSlider = $('statusWordingPills');
    const statusWordingRange = $('statusWordingRange');
    const statusWordingDesc = $('statusWordingDesc');
    const statusWordingStops = stage.querySelectorAll('.status-wording-stop');
    const STATUS_WORDING_MODES = ['expressive', 'emote', 'silly', 'unhinged'];
    const normalizeWordingMode = (mode) => (mode === 'plain' ? 'expressive' : (STATUS_WORDING_MODES.includes(mode) ? mode : 'expressive'));
    const STATUS_WORDING_META = {
      expressive: { desc: 'Live dot-matrix glyphs that adapt to what the agent is doing, with calm status wording.' },
      emote: { desc: 'DOTS-style living emoji bubble that reflects what the AI is thinking and doing.' },
      silly: { desc: 'Modern nonsense, zero corporate dignity. Still safe if your boss walks by.' },
      unhinged: { desc: 'Skibidi rizzing, Mining Bitcoin, and shameless lies. Real tool labels still stay honest.' },
    };
    const renderStatusWordingUi = (mode) => {
      const clean = normalizeWordingMode(mode);
      const idx = STATUS_WORDING_MODES.indexOf(clean);
      const level = String(idx);
      statusWordingRow.dataset.level = level;
      statusWordingSlider.dataset.level = level;
      statusWordingSlider.style.setProperty('--sw-pct', `${(idx / (STATUS_WORDING_MODES.length - 1)) * 100}%`);
      statusWordingRange.value = level;
      statusWordingRange.setAttribute('aria-valuetext', `${clean[0].toUpperCase()}${clean.slice(1)}`);
      statusWordingDesc.textContent = STATUS_WORDING_META[clean].desc;
      for (const btn of statusWordingStops) {
        const selected = btn.dataset.statusWording === clean;
        btn.classList.toggle('active', selected);
        btn.setAttribute('aria-checked', String(selected));
      }
    };
    const ringPills = stage.querySelectorAll('.ring-source-pill');
    const namesPills = stage.querySelectorAll('.names-pill');
    const cadUpPills = stage.querySelectorAll('.cad-up-pill');
    const chatIconPills = stage.querySelectorAll('.chat-icon-pill');
    const showChatIconMode = (mode) => {
      const value = mode === 'context' || mode === true ? 'context' : 'agent';
      for (const pill of chatIconPills) {
        const on = pill.dataset.chatIcon === value;
        pill.classList.toggle('active', on);
        pill.setAttribute('aria-checked', String(on));
      }
    };
    showChatIconMode(window.RAIL_LIMITS?.chatIcon);
    const showCadUpAxis = (axis) => {
      const value = axis === 'x' || axis === 'y' || axis === 'z' ? axis : 'z';
      for (const pill of cadUpPills) {
        const on = pill.dataset.axis === value;
        pill.classList.toggle('active', on);
        pill.setAttribute('aria-checked', String(on));
      }
    };
    showCadUpAxis(window.CAD_UP_AXIS);
    const cadAutoOrientBtn = $('cadAutoOrientSwitch');
    const showCadAutoOrient = (enabled) => {
      if (cadAutoOrientBtn) cadAutoOrientBtn.setAttribute('aria-checked', String(enabled !== false));
    };
    showCadAutoOrient(window.CAD_AUTO_ORIENT);
    const cadProgListEl = $('cadProgramOrientations');
    const cadProgAddSelect = $('cadProgAddSelect');
    const cadProgAddBtn = $('cadProgAddBtn');
    const cadProgAddAxisBtns = stage.querySelectorAll('.cad-prog-add-axis');
    const cadProgLibraryEl = $('cadProgLibrary');
    const cadProgLibrarySummary = $('cadProgLibrarySummary');
    const cadProgLibFilter = $('cadProgLibFilter');
    const cadProgLibGrid = $('cadProgLibGrid');
    const getCadProgramLibrary = () => {
      const list = window.cadParsers?.listCadProgramDefaults?.() || window.CAD_PROGRAM_LIBRARY;
      return Array.isArray(list) ? list : [];
    };
    const getCadProgramById = (id) => getCadProgramLibrary().find((p) => p.id === id) || null;
    let cadProgAddAxis = 'z';
    const setCadProgAddAxis = (axis) => {
      cadProgAddAxis = axis === 'x' || axis === 'y' || axis === 'z' ? axis : 'z';
      for (const b of cadProgAddAxisBtns) b.classList.toggle('active', b.dataset.axis === cadProgAddAxis);
    };
    const populateCadProgramSelect = () => {
      if (!cadProgAddSelect) return;
      const lib = getCadProgramLibrary();
      const prev = cadProgAddSelect.value;
      cadProgAddSelect.innerHTML = '';
      const placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.textContent = 'Override program…';
      cadProgAddSelect.append(placeholder);
      const byCategory = new Map();
      for (const item of lib) {
        const cat = item.category || 'Other';
        if (!byCategory.has(cat)) byCategory.set(cat, []);
        byCategory.get(cat).push(item);
      }
      for (const [cat, items] of byCategory.entries()) {
        const group = document.createElement('optgroup');
        group.label = cat;
        for (const item of items) {
          const opt = document.createElement('option');
          opt.value = item.id;
          opt.dataset.label = item.label;
          opt.textContent = `${item.label} (${String(item.defaultUpAxis || 'z').toUpperCase()}-up)`;
          group.append(opt);
        }
        cadProgAddSelect.append(group);
      }
      if (prev) cadProgAddSelect.value = prev;
      if (cadProgLibrarySummary && lib.length) {
        cadProgLibrarySummary.textContent = `Browse ${lib.length} built-in defaults`;
      }
    };
    deferPaneRender('look', 'cadProgSelect', populateCadProgramSelect);
    const saveCadProgramOverride = (id: string, label: string, upAxis: string, extra: ClankerCadOrientationExtra = {}) => {
      const next = {
        ...(window.CAD_PROGRAM_ORIENTATIONS || {}),
        [id]: {
          upAxis,
          label,
          ...(Number.isFinite(extra.yaw) ? { yaw: extra.yaw } : {}),
          ...(Number.isFinite(extra.pitch) ? { pitch: extra.pitch } : {}),
        },
      };
      window.CAD_PROGRAM_ORIENTATIONS = next;
      window.cadViewer?.setProgramOrientations?.(next);
      renderCadProgramOrientations(next);
      vscode.postMessage({
        type: 'setCadProgramOrientation',
        programId: id,
        label,
        upAxis,
        ...(Number.isFinite(extra.yaw) ? { yaw: extra.yaw } : {}),
        ...(Number.isFinite(extra.pitch) ? { pitch: extra.pitch } : {}),
      });
    };
    const deleteCadProgramOverride = (id) => {
      const next = { ...(window.CAD_PROGRAM_ORIENTATIONS || {}) };
      delete next[id];
      window.CAD_PROGRAM_ORIENTATIONS = next;
      window.cadViewer?.setProgramOrientations?.(next);
      renderCadProgramOrientations(next);
      vscode.postMessage({ type: 'deleteCadProgramOrientation', programId: id });
    };
    const renderCadProgramLibrary = (map) => {
      if (!cadProgLibGrid) return;
      const savedMap = map && typeof map === 'object' ? map : {};
      const query = String(cadProgLibFilter?.value || '').trim().toLowerCase();
      const lib = getCadProgramLibrary();
      const filtered = query
        ? lib.filter((p) => p.label.toLowerCase().includes(query) || p.id.includes(query) || String(p.category || '').toLowerCase().includes(query))
        : lib;
      cadProgLibGrid.innerHTML = '';
      for (const item of filtered) {
        const saved = savedMap[item.id];
        const activeAxis = saved?.upAxis || item.defaultUpAxis;
        const row = document.createElement('div');
        row.className = `cad-prog-lib-item${saved ? ' is-custom' : ''}`;
        row.title = item.note ? `${item.label}: ${item.note}` : item.label;
        const lbl = document.createElement('span');
        lbl.className = 'cad-prog-lib-label';
        lbl.textContent = item.label;
        const axes = document.createElement('span');
        axes.className = 'cad-prog-axes';
        for (const ax of ['x', 'y', 'z']) {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = `cad-prog-ax${activeAxis === ax ? ' active' : ''}`;
          b.textContent = ax.toUpperCase();
          b.title = ax === item.defaultUpAxis && saved
            ? `Reset ${item.label} to standard ${ax.toUpperCase()}-up`
            : `Set ${item.label} height axis to ${ax.toUpperCase()}`;
          b.addEventListener('click', () => {
            if (ax === item.defaultUpAxis && saved && !Number.isFinite(saved.yaw)) {
              deleteCadProgramOverride(item.id);
            } else {
              saveCadProgramOverride(item.id, item.label, ax, saved || {});
            }
          });
          axes.append(b);
        }
        row.append(lbl, axes);
        cadProgLibGrid.append(row);
      }
    };
    const renderCadProgramOrientations = (map) => {
      if (!cadProgListEl) return;
      if (cadProgAddSelect && cadProgAddSelect.options.length <= 1) populateCadProgramSelect();
      const savedMap = map && typeof map === 'object' ? map : {};
      const savedEntries = Object.entries<any>(savedMap)
        .filter(([, v]) => v && (v.upAxis === 'x' || v.upAxis === 'y' || v.upAxis === 'z'))
        .sort((a, b) => (a[1].label || a[0]).localeCompare(b[1].label || b[0]));
      const detected = Array.isArray(window.CAD_DETECTED_PROGRAMS) ? window.CAD_DETECTED_PROGRAMS : [];
      const installedDefaults = detected.filter((p) => p?.id && !Object.hasOwn(savedMap, p.id));
      cadProgListEl.innerHTML = '';
      const appendChip = ({ id, label, upAxis, isDefault, note, yaw, pitch }: { id: string; label: string; upAxis: string; isDefault: boolean; note?: string; yaw?: number; pitch?: number }) => {
        const chip = document.createElement('div');
        chip.className = `cad-prog-chip${isDefault ? ' is-default' : ''}`;
        chip.dataset.programId = id;
        if (note) chip.title = `${label} — ${note}`;
        const nameEl = document.createElement('span');
        nameEl.className = 'cad-prog-name';
        nameEl.textContent = label || id;
        const axes = document.createElement('span');
        axes.className = 'cad-prog-axes';
        for (const ax of ['x', 'y', 'z']) {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = `cad-prog-ax${upAxis === ax ? ' active' : ''}`;
          b.textContent = ax.toUpperCase();
          b.title = `Set ${label || id} height axis to ${ax.toUpperCase()}`;
          b.addEventListener('click', () => {
            saveCadProgramOverride(id, label || id, ax, { yaw, pitch });
          });
          axes.append(b);
        }
        chip.append(nameEl, axes);
        if (isDefault) {
          const tag = document.createElement('span');
          tag.className = 'cad-prog-badge';
          tag.textContent = 'installed';
          tag.title = `Detected locally · using documented ${upAxis.toUpperCase()}-up default`;
          chip.append(tag);
        } else {
          if (Number.isFinite(yaw) && Number.isFinite(pitch)) {
            const ang = document.createElement('span');
            ang.className = 'cad-prog-angle';
            ang.textContent = 'view';
            ang.title = 'Includes saved camera angle';
            chip.append(ang);
          }
          const std = getCadProgramById(id);
          const rm = document.createElement('button');
          rm.type = 'button';
          rm.className = 'cad-prog-rm';
          rm.textContent = '×';
          rm.title = std ? `Reset ${label || id} to built-in ${std.defaultUpAxis.toUpperCase()}-up default` : `Remove saved orientation for ${label || id}`;
          rm.setAttribute('aria-label', std ? `Reset ${label || id} to default` : `Remove ${label || id}`);
          rm.addEventListener('click', () => deleteCadProgramOverride(id));
          chip.append(rm);
        }
        cadProgListEl.append(chip);
      };
      for (const [id, entry] of savedEntries) {
        const std = getCadProgramById(id);
        appendChip({
          id,
          label: entry.label || std?.label || id,
          upAxis: entry.upAxis,
          isDefault: false,
          note: std?.note || '',
          yaw: entry.yaw,
          pitch: entry.pitch,
        });
      }
      for (const prog of installedDefaults) {
        appendChip({
          id: prog.id,
          label: prog.label || prog.id,
          upAxis: prog.defaultUpAxis || 'z',
          isDefault: true,
          note: prog.note || '',
        });
      }
      if (!savedEntries.length && !installedDefaults.length) {
        const count = getCadProgramLibrary().length;
        const empty = document.createElement('span');
        empty.className = 'cad-prog-empty';
        empty.textContent = count
          ? `Using built-in defaults for ${count} CAD/3D programs — auto-orient handles unknown files.`
          : 'None saved yet — auto-orient handles models until you save one.';
        cadProgListEl.append(empty);
      }
      if (cadProgLibraryEl?.open) renderCadProgramLibrary(savedMap);
    };
    deferPaneRender('look', 'cadOrientations', () => renderCadProgramOrientations(window.CAD_PROGRAM_ORIENTATIONS));
    cadProgLibraryEl?.addEventListener('toggle', () => {
      if (cadProgLibraryEl.open) renderCadProgramLibrary(window.CAD_PROGRAM_ORIENTATIONS || {});
    });
    cadProgLibFilter?.addEventListener('input', () => renderCadProgramLibrary(window.CAD_PROGRAM_ORIENTATIONS || {}));
    let currentDetail = Math.min(5, Math.max(1, Math.round(Number(window.DETAIL_LEVEL) || 2)));
    const updateLookMeta = () => setTabMeta('tabMetaLook', `L${currentDetail}`);
    const permissionPills = stage.querySelectorAll('.permission-pill');
    const PERM_LABELS = { ask: 'Ask', auto: 'Auto', fullAccess: 'Full Access' };

    // [status class, text] per agent and mode. Keep in sync with each provider's commandFor() and the ACP approval path.
    const PERM_SUPPORT: Record<string, Record<string, [string, string]>> = {
      ask: {
        claude: ['is-ok', 'Supported (prompt on action)'],
        codex: ['is-ok', 'Supported (on-request approval)'],
        gemini: ['is-warn', 'No headless prompts — blocked actions skipped'],
        copilot: ['is-warn', 'No headless prompts — tools not pre-approved'],
        grok: ['is-ok', 'Supported (accept edits)'],
        acp: ['is-ok', 'Supported (prompt on action)'],
        dots: ['is-ok', 'Supported (review results in People)'],
      },
      auto: {
        claude: ['is-ok', 'Supported (auto classifier)'],
        codex: ['is-ok', 'Supported (auto-review sandbox)'],
        gemini: ['is-warn', 'No auto review — blocked actions skipped'],
        copilot: ['is-warn', 'Same as Full Access — every tool is approved'],
        grok: ['is-warn', 'Same as Full Access — every tool is approved'],
        acp: ['is-ok', 'Supported (prompt on action)'],
        dots: ['is-ok', 'Supported (review results in People)'],
      },
      fullAccess: {
        claude: ['is-ok', 'Supported (bypass permissions)'],
        codex: ['is-ok', 'Supported (danger-full-access)'],
        gemini: ['is-ok', 'Supported (auto-approve all)'],
        copilot: ['is-ok', 'Supported (allow all tools)'],
        grok: ['is-ok', 'Supported (always approve)'],
        acp: ['is-ok', 'Supported (auto-approve requests)'],
        dots: ['is-ok', 'Supported (clean patches auto-apply)'],
      },
    };
    const PERM_DESC: Record<string, string> = {
      ask: 'Ask when an agent needs approval. Headless Gemini and Copilot skip blocked actions.',
      auto: 'Claude and Codex review each action automatically. Copilot and Grok have no review: there, Auto means Full Access.',
      fullAccess: 'Full execution access for every agent without confirmation prompts. Dots apply clean patches automatically.',
    };

    function renderPermissionSupport(mode = 'fullAccess') {
      const key = PERM_SUPPORT[mode] ? mode : 'fullAccess';
      setTabMeta('tabMetaSafety', PERM_LABELS[key] || 'Full Access');
      const desc = $('permissionDesc');
      if (desc) desc.textContent = PERM_DESC[key];
      for (const [agent, [cls, text]] of Object.entries(PERM_SUPPORT[key])) {
        const node = $(`${agent}Perm`);
        if (node) { node.className = `cs-support-status ${cls}`; node.textContent = text; }
      }
    }

    let lastFleet = null; // until the first fleet message the provider cards would all read "Missing"
    let status: ClankerCliStatusState = { versions: {}, updating: {}, notes: {}, fetched: [], modelErrors: {}, favorites: [], catalog: [], prompts: {}, modelsBusy: false };
    let modelsRequested = false;
    let connections = null;
    let resetCreditsCount = 0;
    const settingsModal = body.closest('.fs-modal');
    const syncScroll = () => settingsModal?.classList.toggle('is-scrolled', body.scrollTop > 4);
    body.addEventListener('scroll', syncScroll, { passive: true });
    function showTab(name) {
      const target = TAB_ALIASES[name] || name;
      const tabList = [...tabs];
      const prevIndex = tabList.findIndex((tab) => tab.getAttribute('aria-selected') === 'true');
      const nextIndex = tabList.findIndex((tab) => tab.dataset.tab === target);
      const changed = nextIndex >= 0 && nextIndex !== prevIndex;
      if (changed && body.scrollTop !== 0) body.scrollTop = 0;
      activePaneName = target;
      let activeTab = null;
      tabs.forEach((tab) => {
        const selected = tab.dataset.tab === target;
        tab.setAttribute('aria-selected', String(selected));
        tab.tabIndex = selected ? 0 : -1;
        if (selected) activeTab = tab;
      });
      const activePane = paneMap.get(target) || null;
      if (activePane) {
        // Flush deferred renders for this tab BEFORE attaching it to the live DOM so all builds stay off-DOM.
        flushPaneRenders(target);
      }
      if (mountedPane && mountedPane !== activePane) {
        mountedPane.classList.remove('is-tab-entering');
        mountedPane.hidden = true;
      }
      if (activePane) {
        activePane.hidden = false;
        if (activePane.parentNode !== body) body.appendChild(activePane);
        mountedPane = activePane;
      } else {
        mountedPane = null;
      }
      if (changed) {
        settingsModal?.classList.remove('is-scrolled');
        if (activePane && prevIndex >= 0 && settingsModal && !settingsModal.hidden) {
          activePane.style.setProperty('--tab-dir', nextIndex > prevIndex ? '1' : '-1');
          activePane.classList.add('is-tab-entering');
          activePane.addEventListener('animationend', () => activePane.classList.remove('is-tab-entering'), { once: true });
        }
      }
      if (tabsOverflow && activeTab?.scrollIntoView) {
        requestAnimationFrame(() => activeTab.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
      }
      if ((target === 'accounts' || target === 'models') && !modelsRequested) { modelsRequested = true; vscode.postMessage({ type: 'refreshModels' }); }
      if (target === 'models' || target === 'accounts') vscode.postMessage({ type: 'requestAcpAgents' });
      if (target === 'accounts') { vscode.postMessage({ type: 'requestCliConnections' }); vscode.postMessage({ type: 'requestColabAccounts' }); }
      if (target === 'skills') vscode.postMessage({ type: 'modulesList' });
      if (target === 'safety') {
        vscode.postMessage({ type: 'secureRecipientsList' });
        vscode.postMessage({ type: 'secretDropList' });
      }
      else clearSecureDialogs();
      settingsModal?.classList.toggle('is-sidebar-settings', target === 'sidebar');
      onSidebarTab?.(target === 'sidebar' && !settingsModal?.hidden);
      if (target === 'look') vscode.postMessage({ type: 'requestProjectIcons' });
      if (target === 'chats') vscode.postMessage({ type: 'requestPostTurnSettings' });
      if (target === 'usage') vscode.postMessage({ type: 'requestResets' });
      if (target === 'usageHistory') {
        setUhLoading(true, { skeleton: !uhState.data });
        vscode.postMessage({ type: 'requestUsageHistory', range: uhState.range });
      }
      if (target === 'skills') vscode.postMessage({ type: 'requestSkills' });
      if (target === 'knowledge') vscode.postMessage({ type: 'requestKnowledge' });
      if (target === 'remote') vscode.postMessage({ type: 'requestRemoteGateway' });
      if (target !== 'voice') stopMicTest();
      if (target === 'voice') { // devices come and go and an AI may have edited the dictionary, so look each time the tab opens
        vscode.postMessage({ type: 'requestMicDevices' });
        vscode.postMessage({ type: 'requestVoiceDictionary' });
        vscode.postMessage({ type: 'requestProjectIcons' }); // the project list the scan buttons are made from
      }
    }
    // Floating hover/focus tooltip for narrow icon-rail tabs (lives on the modal sheet so rail scroll never clips it).
    const tabsEl = stage.querySelector('.cs-tabs');
    let tabsOverflow = false;
    if (tabsEl && typeof ResizeObserver === 'function') {
      new ResizeObserver(() => {
        tabsOverflow = tabsEl.scrollWidth > tabsEl.clientWidth + 1 || tabsEl.scrollHeight > tabsEl.clientHeight + 1;
      }).observe(tabsEl);
    }
    const tabTip = document.createElement('div');
    tabTip.className = 'cs-tab-tip';
    tabTip.setAttribute('role', 'tooltip');
    tabTip.hidden = true;
    tabTip.innerHTML = '<span class="cs-tab-tip-name"></span><span class="cs-tab-tip-meta"></span>';
    const tabTipName = tabTip.querySelector('.cs-tab-tip-name');
    const tabTipMeta = tabTip.querySelector('.cs-tab-tip-meta');
    const modalRoot = body.closest?.('.fs-modal') || document.body;
    modalRoot.appendChild(tabTip);
    let tipTab = null;
    const isIconRail = (tab) => {
      const copy = tab?.querySelector('.cs-tab-copy');
      return Boolean(copy && getComputedStyle(copy).display === 'none');
    };
    function hideTabTip() {
      if (tipTab && tipTab.dataset.savedTitle !== undefined) {
        tipTab.title = tipTab.dataset.savedTitle;
        delete tipTab.dataset.savedTitle;
      }
      tipTab = null;
      tabTip.hidden = true;
    }
    function showTabTip(tab) {
      if (!tab?.isConnected || !isIconRail(tab)) { hideTabTip(); return; }
      if (tipTab && tipTab !== tab && tipTab.dataset.savedTitle !== undefined) {
        tipTab.title = tipTab.dataset.savedTitle;
        delete tipTab.dataset.savedTitle;
      }
      tipTab = tab;
      if (tab.title) {
        tab.dataset.savedTitle = tab.title;
        tab.removeAttribute('title');
      }
      tabTipName.textContent = tab.querySelector('.cs-tab-name')?.textContent?.trim() || tab.getAttribute('aria-label') || '';
      tabTipMeta.textContent = tab.querySelector('.cs-tab-meta')?.textContent?.trim() || '';
      tabTip.hidden = false;
      const rect = tab.getBoundingClientRect();
      const tipH = tabTip.offsetHeight || 28;
      const top = Math.max(tipH / 2 + 8, Math.min(window.innerHeight - tipH / 2 - 8, rect.top + rect.height / 2));
      const left = Math.min(window.innerWidth - (tabTip.offsetWidth || 120) - 8, rect.right + 10);
      tabTip.style.top = `${Math.round(top)}px`;
      tabTip.style.left = `${Math.round(Math.max(8, left))}px`;
    }
    tabsEl?.addEventListener('scroll', hideTabTip, { passive: true });
    tabsEl?.addEventListener('pointerleave', hideTabTip);
    body.parentElement?.addEventListener('scroll', hideTabTip, { passive: true });
    window.addEventListener('resize', hideTabTip, { passive: true });

    tabs.forEach((tab, index) => {
      const pane = [...panes].find(pane => pane.dataset.pane === tab.dataset.tab);
      tab.id = `cs-tab-${tab.dataset.tab}`;
      pane.id = `cs-pane-${tab.dataset.tab}`;
      tab.setAttribute('aria-controls', pane.id);
      pane.setAttribute('aria-labelledby', tab.id);
      tab.tabIndex = tab.getAttribute('aria-selected') === 'true' ? 0 : -1;
      tab.addEventListener('pointerenter', () => showTabTip(tab));
      tab.addEventListener('pointerleave', () => { if (tipTab === tab) hideTabTip(); });
      tab.addEventListener('focus', () => showTabTip(tab));
      tab.addEventListener('blur', () => { if (tipTab === tab) hideTabTip(); });
      tab.addEventListener('click', () => { hideTabTip(); showTab(tab.dataset.tab); });
      tab.addEventListener('keydown', event => {
        let next;
        if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = tabs.length - 1;
        else if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = (index + 1) % tabs.length;
        else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
        else return;
        event.preventDefault();
        tabs[next].click();
        tabs[next].focus({ preventScroll: true });
      });
    });

    // Read the actual labels on each search, so newly loaded models and routing controls are searchable too.
    const searchInput = $('settingsSearch'), searchResults = $('settingsSearchResults'), searchPopup = searchResults.parentElement;
    let searchMatches = [], searchActive = 0, searchHighlight = null, searchHighlightTimer;
    const searchText = text => text.toLocaleLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    function closeSettingsSearch() {
      searchPopup.hidden = true;
      searchResults.hidden = true; $('settingsSearchStatus').hidden = true;
      searchInput.setAttribute('aria-expanded', 'false'); searchInput.removeAttribute('aria-activedescendant');
    }
    function selectSearchResult(index) {
      const match = searchMatches[index];
      if (!match || !paneMap.get(match.tab)?.contains(match.target)) { renderSettingsSearch(); return; }
      showTab(match.tab);
      const provider = match.target.closest('.cs-provider[data-agent]');
      if (provider) inspectProvider(provider.dataset.agent);
      if (match.target.matches('.cs-prompt-head')) {
        const det = match.target.closest('details.cs-prompt-row');
        if (det) det.open = true;
      }
      for (let node = match.target; node && node !== body; node = node.parentElement) {
        if (node.tagName === 'DETAILS') node.open = true;
      }
      searchInput.value = ''; $('settingsSearchClear').hidden = true; closeSettingsSearch();
      if (searchHighlight) searchHighlight.classList.remove('cs-search-target');
      clearTimeout(searchHighlightTimer);
      searchHighlight = match.target; searchHighlight.classList.add('cs-search-target');
      searchHighlightTimer = setTimeout(() => searchHighlight?.classList.remove('cs-search-target'), 2200);
      const control = match.target.matches('button, input, select, textarea, summary') ? match.target : match.target.querySelector('input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), summary');
      const focus = control || match.target;
      if (!control) focus.setAttribute('tabindex', '-1');
      focus.focus({ preventScroll: true });
      match.target.scrollIntoView({ block: 'center', behavior: (window.ClankerEffects?.motion ?? window.matchMedia('(prefers-reduced-motion: reduce)')).matches ? 'instant' : 'smooth' });
    }
    function activateSearchResult(index) {
      searchActive = index;
      [...searchResults.children].forEach((option, i) => option.setAttribute('aria-selected', String(i === index)));
      const option = searchResults.children[index];
      if (option) { searchInput.setAttribute('aria-activedescendant', option.id); option.scrollIntoView({ block: 'nearest' }); }
      else searchInput.removeAttribute('aria-activedescendant');
    }
    function renderSettingsSearch() {
      const query = searchText(searchInput.value), words = query.split(' ');
      $('settingsSearchClear').hidden = !searchInput.value;
      if (!query) { closeSettingsSearch(); return; }
      flushAllPaneRenders();
      const matches = [], seen = new Set();
      const searchSelector = '.cs-title, .cs-section-title, .cs-model-label, .cs-skill-name, label.cs-set, button[aria-label], input[aria-label], select[aria-label], textarea[aria-label], .cs-footer .cs-btn';
      for (const pane of panes) {
        for (const label of pane.querySelectorAll<HTMLElement>(searchSelector)) {
          const target = label.closest('.cs-set, .cs-row, .cs-skill-row, summary, .cs-prompt-head, .cs-section, .cs-cli-heading, .cs-usage-title') || label;
          let unavailable = label.hidden;
          for (let n = label.parentElement; n && n !== pane; n = n.parentElement) if (n.hidden && !n.matches('.cs-prompt-editor, .cs-provider[data-agent]')) unavailable = true;
          if (seen.has(target) || unavailable) continue;
          const name = (label.matches('[aria-label]') ? label.getAttribute('aria-label') : label.textContent).trim();
          if (!name) continue;
          seen.add(target);
          const tab = pane.dataset.pane;
          const path = [body.querySelector(`.cs-tab[data-tab="${tab}"]`)?.getAttribute('aria-label') || tab];
          const providerName = target.closest('.cs-provider[data-agent]')?.querySelector('.cs-title')?.textContent;
          if (providerName && providerName !== name) path.push(providerName);
          const modelName = target.closest('.cs-prompt-row')?.querySelector('.cs-model-label')?.textContent.trim();
          if (modelName && modelName !== name) path.push(modelName);
          for (let n = target.parentElement; n && n !== pane; n = n.parentElement) {
            if (n.tagName === 'DETAILS') { const head = n.querySelector(':scope > summary'); const title = head?.querySelector('.cs-title, .cs-model-label'); if (title) path.splice(1, 0, title.textContent.trim()); }
          }
          const haystack = searchText(`${name} ${path.join(' ')} ${target.querySelector('.cs-desc, .cs-skill-desc')?.textContent || ''} ${target.querySelector('.cs-skill-author')?.textContent || ''}`);
          if (words.every(word => haystack.includes(word))) matches.push({ name, target, tab, path: path.join(' › '), rank: searchText(name) === query ? 0 : searchText(name).startsWith(query) ? 1 : 2 });
        }
      }
      matches.sort((a, b) => a.rank - b.rank);
      searchMatches = matches.slice(0, 12);
      searchResults.replaceChildren(...searchMatches.map((match, i) => {
        const option = document.createElement('div'); option.className = 'cs-settings-search-option'; option.id = `cs-settings-search-option-${i}`; option.setAttribute('role', 'option'); option.setAttribute('aria-selected', String(i === 0));
        const name = document.createElement('span'); name.className = 'cs-title'; name.textContent = match.name;
        const path = document.createElement('span'); path.className = 'cs-desc'; path.textContent = match.path;
        option.append(name, path); option.addEventListener('mousedown', event => event.preventDefault()); option.addEventListener('click', () => selectSearchResult(i)); return option;
      }));
      searchResults.hidden = !searchMatches.length;
      searchPopup.hidden = false;
      $('settingsSearchStatus').hidden = false;
      $('settingsSearchStatus').textContent = matches.length ? `${matches.length} ${matches.length === 1 ? 'setting' : 'settings'} found${matches.length > 12 ? ' · showing the first 12' : ''}. Use ↑ ↓ and Enter to jump.` : 'No settings found. Try another name or keyword.';
      searchInput.setAttribute('aria-expanded', String(Boolean(searchMatches.length)));
      activateSearchResult(0);
    }
    searchInput.addEventListener('input', renderSettingsSearch);
    searchInput.addEventListener('focus', renderSettingsSearch);
    searchInput.addEventListener('keydown', event => {
      if (event.isComposing) return;
      if (event.key === 'Escape' && searchInput.value) { event.preventDefault(); event.stopPropagation(); searchInput.value = ''; renderSettingsSearch(); }
      else if (event.key === 'Enter' && !searchResults.hidden) { event.preventDefault(); selectSearchResult(searchActive); }
      else if (['ArrowDown', 'ArrowUp'].includes(event.key) && searchMatches.length && !searchResults.hidden) { event.preventDefault(); activateSearchResult((searchActive + (event.key === 'ArrowDown' ? 1 : -1) + searchMatches.length) % searchMatches.length); }
    });
    $('settingsSearchClear').addEventListener('click', () => { searchInput.value = ''; renderSettingsSearch(); searchInput.focus(); });
    $('settingsSearchBox').addEventListener('focusout', event => { if (!$('settingsSearchBox').contains(event.relatedTarget)) closeSettingsSearch(); });
    (settingsModal || body).addEventListener('click', event => { if (!$('settingsSearchBox').contains(event.target)) closeSettingsSearch(); });
    new MutationObserver(changes => {
      if (document.activeElement === searchInput && searchInput.value && changes.some(change => change.target.parentElement?.closest('.cs-pane'))) renderSettingsSearch();
    }).observe(body, { childList: true, subtree: true, characterData: true });

    function setTag(el, state, text) {
      el.className = `cs-tag${state ? ` is-${state}` : ''}`; // ok | warn | (none = off)
      el.textContent = text;
    }

    // One compact card per provider: logo with a status dot, name and version, what it will run, and icon actions.
    // Removing asks first, in a panel over the card (confirming holds the agent whose panel is open across re-renders).
    let confirming = null;
    const iconButton = (icon, label, className = '') => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `cs-icon-btn ${className}`;
      button.title = label;
      button.setAttribute('aria-label', label);
      button.innerHTML = icon;
      return button;
    };

    function removePanel(card, agent) {
      const panel = document.createElement('div');
      panel.className = 'cs-confirm';
      panel.setAttribute('role', 'alertdialog');
      panel.innerHTML = `<span class="cs-confirm-icon">${ICON.trash}</span><div class="cs-confirm-text"><b></b><span>Disconnects it here; its install and account stay.</span></div><div class="cs-confirm-actions"><button class="cs-btn is-small" data-act="cancel" type="button">Cancel</button><button class="cs-btn is-small is-danger" data-act="remove" type="button">${ICON.trash}<span>Remove</span></button></div>`;
      panel.querySelector('b').textContent = `Remove ${names[agent] || agent}?`;
      const close = () => { confirming = null; panel.remove(); };
      panel.querySelector('[data-act="cancel"]').addEventListener('click', close);
      panel.querySelector('[data-act="remove"]').addEventListener('click', () => { confirming = null; vscode.postMessage({ type: 'removeCli', agent }); });
      panel.addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.stopPropagation(); close(); } });
      card.append(panel);
      panel.querySelector<HTMLElement>('[data-act="cancel"]').focus({ preventScroll: true });
    }

    // "Show usage" on an account: a small glass popover under the pill. It asks the extension (lib/account-usage.js), which
    // reads that one account without switching to it, and shows each window's share left and when it resets.
    const USAGE_AGENTS = new Set(['gemini', 'codex', 'copilot', 'grok']);
    let usagePop = null; // { agent, id, el, close }
    const resetText = (seconds) => {
      if (!seconds) return 'Not used yet';
      const minutes = Math.max(0, Math.round((seconds * 1000 - Date.now()) / 60000));
      if (minutes < 60) return `Resets in ${minutes} min`;
      if (minutes < 24 * 60) return `Resets in ${Math.floor(minutes / 60)} h ${minutes % 60} min`;
      return `Resets ${window.chatTime.clockTime(seconds * 1000, { weekday: 'short' })}`;
    };
    function closeAccountUsage() { usagePop?.close(); }
    function showAccountUsage(agent, account, anchor, isActive) {
      closeAccountUsage();
      const el = document.createElement('div');
      el.className = 'cs-acct-usage';
      el.setAttribute('role', 'dialog');
      el.setAttribute('aria-label', `Usage for ${account.label}`);
      el.innerHTML = `<div class="cs-acct-usage-head"><div><b></b><span></span></div><button class="cs-icon-btn" type="button" aria-label="Close">${ICON.close}</button></div><div class="cs-acct-usage-body" aria-live="polite"><p class="cs-state is-busy"><dot-matrix></dot-matrix>Reading usage…</p><p class="cs-acct-usage-hint"></p></div>`;
      el.querySelector('b').textContent = account.label;
      const identity = account.identityVerified === false ? '' : account.signedInAs;
      el.querySelector('.cs-acct-usage-head span').textContent = [identity, isActive ? 'In use' : ''].filter(Boolean).join(' · ') || names[agent] || agent;
      el.querySelector('.cs-acct-usage-hint').textContent = isActive ? '' : 'Checked under this account on its own; the account in use stays selected.';
      document.body.append(el);
      const opened = anchor.getBoundingClientRect(); // the strip may redraw while it loads; the pill it came from is then gone
      const place = () => {
        const at = document.contains(anchor) ? anchor.getBoundingClientRect() : opened, box = el.getBoundingClientRect();
        el.style.left = `${Math.max(8, Math.min(at.left, window.innerWidth - box.width - 8))}px`;
        const below = at.bottom + 6;
        el.style.top = `${below + box.height > window.innerHeight - 8 ? Math.max(8, at.top - box.height - 6) : below}px`;
      };
      place();
      const onDown = (event) => { if (!el.contains(event.target)) close(); };
      const onKey = (event) => { if (event.key === 'Escape') { event.stopPropagation(); close(); } };
      const close = () => {
        if (usagePop?.el !== el) return;
        usagePop = null;
        document.removeEventListener('pointerdown', onDown, true);
        document.removeEventListener('keydown', onKey, true);
        window.removeEventListener('resize', close);
        el.remove();
        if (document.contains(anchor)) anchor.focus({ preventScroll: true });
      };
      el.querySelector('button').addEventListener('click', close);
      document.addEventListener('pointerdown', onDown, true);
      document.addEventListener('keydown', onKey, true);
      window.addEventListener('resize', close);
      usagePop = { agent, id: account.id, el, close, place };
      el.querySelector('button').focus({ preventScroll: true });
      vscode.postMessage({ type: 'accountUsage', agent, id: account.id });
    }
    // Settings > Knowledge (lib/knowledge.js): GitHub repos agents read, cloned on this computer and kept up to date.
    const knowledgeUi = (() => {
      let state: ClankerKnowledgeState = { sources: [], projects: [], syncMinutes: 30, root: '', currentProjectId: null };
      let addScope = 'all';
      let addProjects = new Set<string>();
      const send = (payload: Record<string, any>) => vscode.postMessage({ type: 'knowledge', ...payload });
      const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string | null): HTMLElementTagNameMap[K] => { const node = document.createElement(tag); if (className) node.className = className; if (text != null) node.textContent = text; return node; };
      const bytes = (n) => (n == null ? '' : n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(n < 10 * 1024 ** 2 ? 1 : 0)} MB` : `${(n / 1024 ** 3).toFixed(1)} GB`);
      const ago = (iso) => {
        if (!iso) return '';
        const minutes = Math.round((Date.now() - Date.parse(iso)) / 60000);
        if (minutes < 1) return 'just now';
        if (minutes < 60) return `${minutes} min ago`;
        const hours = Math.round(minutes / 60);
        if (hours < 24) return `${hours} h ago`;
        const days = Math.round(hours / 24);
        return `${days} day${days === 1 ? '' : 's'} ago`;
      };
      const projectName = (id) => state.projects.find((p) => p.id === id)?.name || 'Removed project';
      const STATUS = {
        pending: ['waiting', 'Waiting to download.'],
        offline: ['warn', ''], 'local-changes': ['warn', ''], auth: ['error', ''], missing: ['error', ''], error: ['error', ''],
      };
      function chip(label: string, pressed: boolean, onClick: (ev: MouseEvent) => void, aria?: string) {
        const button = el('button', 'cs-skill-chip', label);
        button.type = 'button';
        button.setAttribute('aria-pressed', String(Boolean(pressed)));
        if (aria) button.setAttribute('aria-label', aria);
        button.addEventListener('click', onClick);
        return button;
      }
      function iconButton(icon, label, onClick) {
        const button = el('button', 'cs-btn is-quiet cs-kb-icon-btn');
        button.type = 'button';
        button.innerHTML = icon;
        button.title = label;
        button.setAttribute('aria-label', label);
        button.addEventListener('click', onClick);
        return button;
      }
      function statusLine(source) {
        if (source.syncing) return ['busy', source.commit ? 'Checking for updates…' : 'Downloading…'];
        if (source.deferred) return ['waiting', 'Waits until the running turn in a linked project finishes.'];
        const known = STATUS[source.status];
        if (!known) return null;
        return [known[0], source.message || known[1]];
      }
      function renderMessage(target, text) {
        // `code` spans in host messages (the gh sign-in command) render as code.
        for (const [i, part] of String(text).split('`').entries()) target.append(i % 2 ? el('code', '', part) : document.createTextNode(part));
      }
      function linksFor(source) {
        const wrap = el('div', 'cs-kb-chips');
        wrap.setAttribute('role', 'group');
        wrap.setAttribute('aria-label', `Projects that use ${source.owner}/${source.repo}`);
        wrap.append(el('span', 'cs-kb-label', 'Used in'));
        const all = source.scope === 'all';
        wrap.append(chip('All projects', all, () => {
          if (all) send({ action: 'links', id: source.id, scope: 'projects', projects: state.currentProjectId ? [state.currentProjectId] : [] });
          else send({ action: 'links', id: source.id, scope: 'all' });
        }));
        if (!all) {
          const linked = new Set(source.projects);
          for (const project of state.projects) {
            wrap.append(chip(project.name, linked.has(project.id), () => {
              const next = new Set(linked);
              if (next.has(project.id)) next.delete(project.id); else next.add(project.id);
              send({ action: 'links', id: source.id, scope: 'projects', projects: [...next] });
            }));
          }
          if (!source.projects.length) wrap.append(el('span', 'cs-kb-hint', 'Not used in any project yet.'));
        }
        return wrap;
      }
      function row(source) {
        const item = el('div', 'cs-row cs-kb-row');
        item.dataset.id = source.id;
        const icon = el('span', 'cs-icon cs-kb-icon');
        icon.innerHTML = ICON.openBook;
        const info = el('div', 'cs-info');
        const title = el('span', 'cs-title cs-kb-title', `${source.owner}/${source.repo}`);
        if (source.host !== 'github.com') title.append(el('span', 'cs-kb-host', source.host));
        const branch = source.resolvedBranch || source.branch;
        const facts = [branch, source.commit, source.lastSync ? `synced ${ago(source.lastSync)}` : '', source.sizeBytes != null ? `${source.sizeApproximate ? 'over ' : ''}${bytes(source.sizeBytes)}` : ''].filter(Boolean);
        const desc = el('span', 'cs-desc', facts.length ? facts.join(' · ') : 'Not downloaded yet');
        if (source.subject) desc.title = `Latest commit: ${source.subject}`;
        info.append(title, desc);
        const status = statusLine(source);
        if (status) {
          const line = el('span', 'cs-kb-status');
          line.dataset.state = status[0];
          renderMessage(line, status[1]);
          info.append(line);
        }
        if (source.lfsMissing) {
          const lfs = el('span', 'cs-kb-status');
          lfs.dataset.state = 'warn';
          renderMessage(lfs, 'Large files stored with Git LFS were not downloaded. Install `git-lfs`, then sync again.');
          info.append(lfs);
        }
        if (source.status === 'local-changes') {
          const discard = el('button', 'cs-btn is-small is-danger cs-kb-discard', 'Discard changes…');
          discard.type = 'button';
          discard.addEventListener('click', () => send({ action: 'discard', id: source.id }));
          info.append(discard);
        }
        info.append(linksFor(source));
        if (source.commit && source.skillsTrust) {
          const controls = el('div', 'cs-kb-team');
          const header = el('span', 'cs-kb-team-meta');
          header.append(el('span', 'cs-kb-label', 'Team skills'));
          const trusted = source.skillsTrust === 'trusted';
          const changed = source.skillsTrust === 'changed';
          if (trusted || changed) {
            const badge = el('span', 'cs-kb-trust-state', trusted ? 'Trusted' : 'Review required');
            badge.dataset.state = trusted ? 'trusted' : 'warn';
            header.append(badge);
          }
          const btnGroup = el('span', 'cs-kb-team-actions');
          const trust = el('button', 'cs-btn is-small', trusted ? 'Revoke trust' : 'Review skills…');
          trust.type = 'button';
          trust.disabled = source.syncing;
          trust.addEventListener('click', () => {
            state.actionError = null;
            send({ action: trusted ? 'revokeTeamSkills' : 'reviewTeamSkills', id: source.id });
          });
          btnGroup.append(trust);
          if (changed) {
            const revoke = el('button', 'cs-btn is-small is-quiet cs-kb-clear-trust', 'Clear trust');
            revoke.type = 'button';
            revoke.addEventListener('click', () => send({ action: 'revokeTeamSkills', id: source.id }));
            btnGroup.append(revoke);
          }
          controls.append(header, btnGroup);
          info.append(controls);
          if (state.actionError?.id === source.id) {
            const error = el('p', 'cs-kb-error', state.actionError.text);
            error.setAttribute('role', 'alert');
            info.append(error);
          }
        }

        const actions = el('div', 'cs-kb-actions');
        const sync = iconButton(ICON.refresh, `Sync ${source.owner}/${source.repo} now`, () => send({ action: 'sync', id: source.id }));
        sync.disabled = source.syncing;
        sync.classList.toggle('is-spinning', Boolean(source.syncing));
        const reveal = iconButton(ICON.folder, 'Show the local copy', () => send({ action: 'reveal', id: source.id }));
        reveal.disabled = !source.commit;
        actions.append(sync, reveal, iconButton(ICON.trash, `Remove ${source.owner}/${source.repo}`, () => send({ action: 'remove', id: source.id })));
        item.append(icon, info, actions);
        return item;
      }
      function renderAddProjects() {
        const box = $('kbAddProjects');
        box.hidden = addScope !== 'projects';
        box.replaceChildren();
        if (!state.projects.length) { box.append(el('span', 'cs-kb-hint', 'Add a project first, or use All projects.')); return; }
        for (const project of state.projects) {
          box.append(chip(project.name, addProjects.has(project.id), () => {
            if (addProjects.has(project.id)) addProjects.delete(project.id); else addProjects.add(project.id);
            renderAddProjects();
          }));
        }
      }
      function setAddScope(scope) {
        addScope = scope;
        for (const pill of $('kbAddScope').querySelectorAll('[data-scope]')) {
          const on = pill.dataset.scope === scope;
          pill.classList.toggle('active', on);
          pill.setAttribute('aria-checked', String(on));
        }
        if (scope === 'projects' && !addProjects.size && state.currentProjectId) addProjects.add(state.currentProjectId);
        renderAddProjects();
      }
      function render() {
        const list = $('kbList');
        list.replaceChildren();
        if (!state.sources.length) {
          const empty = el('div', 'cs-row cs-kb-empty');
          const info = el('div', 'cs-info');
          info.append(el('span', 'cs-title', 'No repos yet'), el('span', 'cs-desc', 'Add one above. It downloads in the background and is ready for the next prompt.'));
          empty.append(info);
          list.append(empty);
        } else for (const source of state.sources) list.append(row(source));
        $('kbSyncAll').hidden = state.sources.length < 2;
        for (const pill of $('kbInterval').querySelectorAll('[data-minutes]')) {
          const on = Number(pill.dataset.minutes) === state.syncMinutes;
          pill.classList.toggle('active', on);
          pill.setAttribute('aria-checked', String(on));
        }
        $('kbRoot').textContent = state.root;
        const problems = state.sources.filter((s) => ['auth', 'missing', 'error'].includes(s.status)).length;
        $('tabMetaKnowledge').textContent = state.sources.length ? `${state.sources.length} repo${state.sources.length === 1 ? '' : 's'}${problems ? ` · ${problems} need${problems === 1 ? 's' : ''} attention` : ''}` : '';
        renderAddProjects();
      }
      $('kbAddScope').addEventListener('click', (event) => { const pill = event.target.closest('[data-scope]'); if (pill) setAddScope(pill.dataset.scope); });
      $('kbInterval').addEventListener('click', (event) => { const pill = event.target.closest('[data-minutes]'); if (pill) send({ action: 'interval', minutes: Number(pill.dataset.minutes) }); });
      $('kbSyncAll').addEventListener('click', () => send({ action: 'sync' }));
      $('kbAddForm').addEventListener('submit', (event) => {
        event.preventDefault();
        const url = $('kbUrl').value.trim();
        const error = $('kbAddError');
        if (!url) { error.textContent = 'Enter a repo, for example acme/ai-context.'; error.hidden = false; $('kbUrl').focus(); return; }
        if (addScope === 'projects' && !addProjects.size) { error.textContent = 'Choose at least one project, or use All projects.'; error.hidden = false; return; }
        error.hidden = true;
        send({ action: 'add', url, branch: $('kbBranch').value.trim(), scope: addScope, projects: [...addProjects] });
        $('kbUrl').value = ''; $('kbBranch').value = '';
      });
      window.addEventListener('message', (event) => {
        const message = event.data;
        if (message?.type === 'knowledge') { state = { ...state, ...message }; render(); }
        else if (message?.type === 'knowledgeError') {
          if (['reviewTeamSkills', 'revokeTeamSkills'].includes(message.action)) { state.actionError = message; render(); }
          else { const error = $('kbAddError'); error.textContent = message.text; error.hidden = false; }
        }
      });
      render();
      return { render };
    })();
    void knowledgeUi;
    window.addEventListener('message', (event) => {
      const message = event.data;
      if (message?.type !== 'accountUsage' || !usagePop || usagePop.agent !== message.agent || usagePop.id !== message.id) return;
      const body = usagePop.el.querySelector('.cs-acct-usage-body');
      body.replaceChildren();
      if (message.unlimited) {
        const status = document.createElement('p');
        status.className = 'cs-acct-usage-unlimited';
        status.textContent = 'Unlimited';
        const note = document.createElement('p');
        note.className = 'cs-acct-usage-hint';
        note.textContent = 'Unlimited usage on this plan — no usage ring is shown.';
        body.append(status, note);
      } else if (message.error || !message.windows?.length) {
        const error = document.createElement('p');
        error.className = 'cs-acct-usage-error';
        error.textContent = message.error || 'No usage was reported for this account.';
        body.append(error);
      }
      let group = '';
      for (const window of message.windows || []) {
        if (window.group !== group) {
          group = window.group;
          const title = document.createElement('h4');
          title.textContent = group;
          body.append(title);
        }
        const left = Math.max(0, Math.min(100, Math.round(window.remaining)));
        const item = document.createElement('div');
        item.className = 'cs-usage-row';
        item.innerHTML = '<div class="cs-usage-head"><span></span><span></span></div><div class="cs-usage-bar" role="meter" aria-valuemin="0" aria-valuemax="100"><b></b></div><small></small>';
        const [label, value] = item.querySelectorAll('.cs-usage-head span');
        label.textContent = window.span;
        value.textContent = `${left}% left`;
        const bar = item.querySelector<HTMLElement>('.cs-usage-bar');
        bar.setAttribute('aria-valuenow', String(left));
        bar.setAttribute('aria-label', `${group} ${window.span}: ${left}% left`);
        bar.classList.add(left <= 15 ? 'is-low' : left <= 40 ? 'is-mid' : 'is-ok');
        bar.style.setProperty('--left', String(left));
        item.querySelector('small').textContent = resetText(window.resetsAt);
        body.append(item);
      }
      if (message.plan) {
        const plan = document.createElement('p');
        plan.className = 'cs-acct-usage-hint';
        plan.textContent = `Plan: ${message.plan}`;
        body.append(plan);
      }
      usagePop.place();
    });

    const accountUi = new Map();
    const uiFor = (agent) => {
      if (!accountUi.has(agent)) accountUi.set(agent, { adding: false, renaming: null, draft: '', selectDraft: false, removeArmed: null, shown: 'default' });
      return accountUi.get(agent);
    };
    // Gemini 4 Neon on the user's own Google AI Studio API keys: each key has its own cap per week (or month); the host
    // picks the key with the most room left for every turn (lib/gemini-api-keys.js). A key is never shown again after adding.
    const apiUi = {
      key: '', accountId: null, cap: null, error: '', focus: null,
      adding: false, advanced: false,
      calibratingKeyId: null, calInput: '',
      removingKeyId: null, removingTimer: null,
      refreshing: false, refreshStartedAt: 0, refreshBeforeKey: '',
      refreshOutcome: '', checkedAt: 0, fresh: false,
      refreshFinishTimer: null, refreshFallbackTimer: null, freshTimer: null,
    };
    const disarmKeyRemoval = () => {
      clearTimeout(apiUi.removingTimer);
      apiUi.removingKeyId = null;
      const trash: HTMLElement | null = $('providers').querySelector('.cs-apikey-rm[data-armed]');
      if (trash) { delete trash.dataset.armed; trash.title = trash.getAttribute('aria-label'); }
    };
    let lastGeminiApi = null;
    let lastApiValue = null;
    const money = (n) => `$${n >= 100 ? Math.round(n) : (Math.round(n * 100) / 100).toFixed(2).replace(/\.00$/, '')}`;
    const parseCalDecimal = (raw) => {
      if (typeof raw === 'number') return raw;
      const cleaned = String(raw || '').trim().replace(/[€$£¥\s]/g, '');
      if (!cleaned) return NaN;
      if (cleaned.includes(',') && cleaned.includes('.')) {
        return Number(cleaned.lastIndexOf(',') > cleaned.lastIndexOf('.') ? cleaned.replace(/\./g, '').replace(',', '.') : cleaned.replace(/,/g, ''));
      }
      return Number(cleaned.replace(',', '.'));
    };
    const parseCalEntry = (raw) => {
      const text = String(raw || '').trim();
      if (!text) return null;
      const pair = text.match(/^([€$£]?\s*\d+(?:[.,]\d+)?)\s*(?:€|\$|£)?\s*(?:\/|\bof\b|\bvon\b|\bout of\b)\s*([€$£]?\s*\d+(?:[.,]\d+)?)\s*(€|\$|£)?(?:\s*=\s*\$?\s*(\d+(?:[.,]\d+)?))?$/i);
      if (pair) {
        const remainingAmount = parseCalDecimal(pair[1]);
        const creditTotal = parseCalDecimal(pair[2]);
        const explicitUsd = pair[4] ? parseCalDecimal(pair[4]) : NaN;
        if (Number.isFinite(remainingAmount) && Number.isFinite(creditTotal) && creditTotal > 0 && remainingAmount >= 0 && remainingAmount <= creditTotal) {
          const isUsd = /\$/.test(pair[0]) && !/€|£/.test(pair[0]);
          const creditTotalUsd = Number.isFinite(explicitUsd) && explicitUsd > 0 ? explicitUsd : (isUsd ? creditTotal : 10);
          const spentUsd = Math.round((((creditTotal - remainingAmount) / creditTotal) * creditTotalUsd) * 10000) / 10000;
          return { mode: 'credit', remainingAmount, creditTotal, creditTotalUsd, spentUsd };
        }
        return null;
      }
      const single = text.match(/^[€$£]?\s*(\d+(?:[.,]\d+)?)\s*[€$£]?$/);
      if (single) {
        const spentUsd = parseCalDecimal(single[1]);
        if (Number.isFinite(spentUsd) && spentUsd >= 0) return { mode: 'spent', spentUsd: Math.round(spentUsd * 10000) / 10000 };
      }
      return null;
    };
    const apiSpendKey = (api) => (api ? `${api.spentUsd}|${api.remainingUsd}|${(api.keys || []).map((k) => `${k.id}:${k.spentUsd}:${k.state}:${k.inflightUsd || 0}`).join(',')}` : '');
    const formatCheckTime = (ts) => {
      if (!ts) return '';
      try { return window.chatTime.clockTime(ts); }
      catch { return ''; }
    };
    const settleApiRefresh = ({ checkedAt = Date.now() } = {}) => {
      clearTimeout(apiUi.refreshFallbackTimer);
      apiUi.refreshFallbackTimer = null;
      if (!apiUi.refreshing) {
        if (checkedAt) { apiUi.checkedAt = checkedAt; renderProviders(); }
        return;
      }
      clearTimeout(apiUi.refreshFinishTimer);
      const wait = Math.max(0, 420 - (Date.now() - apiUi.refreshStartedAt));
      apiUi.refreshFinishTimer = setTimeout(() => {
        apiUi.refreshFinishTimer = null;
        apiUi.refreshing = false;
        const afterKey = apiSpendKey(lastGeminiApi);
        apiUi.refreshOutcome = apiUi.refreshBeforeKey && afterKey && afterKey !== apiUi.refreshBeforeKey ? 'Updated' : 'Up to date';
        apiUi.checkedAt = checkedAt || Date.now();
        apiUi.fresh = true;
        clearTimeout(apiUi.freshTimer);
        apiUi.freshTimer = setTimeout(() => {
          apiUi.freshTimer = null;
          apiUi.fresh = false;
          renderProviders();
        }, 2400);
        renderProviders();
      }, wait);
    };
    function apiCreditPanel(api, profile = null) {
      lastGeminiApi = api;
      if (api.checkedAt && api.checkedAt > apiUi.checkedAt) apiUi.checkedAt = api.checkedAt;
      const send = (message) => vscode.postMessage({ type: 'geminiApiKey', ...message });
      const box = document.createElement('div');
      box.className = `cs-apikeys${api.keys.length && !api.enabled ? ' is-off' : ''}`;
      box.setAttribute('role', 'group');
      box.setAttribute('aria-label', 'Gemini API keys');
      const period = api.period === 'week' ? 'week' : 'month';
      const resets = new Date(api.resetsAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
      const left = Number.isFinite(api.remainingUsd) ? api.remainingUsd : Math.max(0, (api.budgetUsd || 0) - (api.spentUsd || 0));

      // 1. Quiet header: title, concise budget summary, refresh icon, and master switch.
      const head = document.createElement('div');
      head.className = 'cs-apikeys-head';
      head.innerHTML = `<div class="cs-apikeys-head-info"><span class="cs-apikeys-title">Gemini 4 Neon API keys</span><span class="cs-apikeys-sum"></span></div><div class="cs-apikeys-head-actions"><button type="button" class="cs-icon-btn cs-apikeys-refresh" aria-label="Recalculate API spend" hidden>${ICON.refresh}</button><button type="button" class="cs-switch is-small" role="switch" aria-label="Use API keys for Gemini 4 Neon"></button></div>`;
      const toggle = head.querySelector<HTMLButtonElement>('.cs-switch');
      toggle.setAttribute('aria-checked', String(Boolean(api.enabled)));
      toggle.disabled = !api.keys.length;
      const flipEnabled = () => {
        if (toggle.disabled) return;
        const next = toggle.getAttribute('aria-checked') !== 'true';
        toggle.setAttribute('aria-checked', String(next));
        send({ op: 'enable', on: next });
      };
      toggle.addEventListener('click', flipEnabled);
      head.querySelector('.cs-apikeys-head-info').addEventListener('click', flipEnabled);
      const refreshBtn = head.querySelector<HTMLButtonElement>('.cs-apikeys-refresh');
      if (api.keys.length) {
        refreshBtn.hidden = false;
        const checkedTime = formatCheckTime(apiUi.checkedAt);
        refreshBtn.classList.toggle('is-spinning', apiUi.refreshing);
        refreshBtn.classList.toggle('is-fresh', !apiUi.refreshing && apiUi.fresh);
        refreshBtn.innerHTML = !apiUi.refreshing && apiUi.fresh ? ICON.check : ICON.refresh;
        refreshBtn.disabled = apiUi.refreshing;
        if (apiUi.refreshing) refreshBtn.setAttribute('aria-busy', 'true');
        else refreshBtn.removeAttribute('aria-busy');
        refreshBtn.title = apiUi.refreshing
          ? 'Recalculating API spend…'
          : checkedTime ? `Recalculate API spend · last checked ${checkedTime}` : 'Recalculate API spend';
        refreshBtn.addEventListener('click', () => {
          if (apiUi.refreshing) return;
          clearTimeout(apiUi.refreshFinishTimer);
          clearTimeout(apiUi.refreshFallbackTimer);
          clearTimeout(apiUi.freshTimer);
          apiUi.refreshing = true;
          apiUi.fresh = false;
          apiUi.refreshOutcome = '';
          apiUi.refreshStartedAt = Date.now();
          apiUi.refreshBeforeKey = apiSpendKey(api);
          renderProviders();
          send({ op: 'refresh' });
          apiUi.refreshFallbackTimer = setTimeout(() => settleApiRefresh({ checkedAt: Date.now() }), 6000);
        });
      }
      const sumEl = head.querySelector('.cs-apikeys-sum');
      if (api.keys.length) {
        const leftSpan = document.createElement('strong');
        leftSpan.className = `cs-apikeys-left${left <= 0 ? ' is-capped' : ''}`;
        leftSpan.textContent = left <= 0 ? 'Cap reached' : `${money(left)} left`;
        sumEl.append(leftSpan, ` · ${money(api.spentUsd)} of ${money(api.budgetUsd)} this ${period} · resets ${resets}`);
        const statusText = apiUi.refreshing
          ? 'checking…'
          : apiUi.fresh && apiUi.refreshOutcome
            ? apiUi.refreshOutcome
            : apiUi.checkedAt ? `checked ${formatCheckTime(apiUi.checkedAt)}` : '';
        if (statusText) {
          const checkedEl = document.createElement('span');
          checkedEl.className = `cs-apikeys-checked${!apiUi.refreshing && apiUi.fresh ? ' is-fresh' : ''}`;
          checkedEl.setAttribute('role', 'status');
          checkedEl.setAttribute('aria-live', 'polite');
          checkedEl.textContent = ` · ${statusText}`;
          sumEl.append(checkedEl);
        }
      } else {
        sumEl.textContent = 'Optional fallback keys when subscription quota runs out';
      }
      box.append(head);

      // 2. Primary Spend Cap bar at the VERY TOP — Google enforces real spending limits directly;
      // Clanker's local cap is an estimate fallback only.
      const googleBar = document.createElement('div');
      googleBar.className = 'cs-apikeys-google';
      googleBar.innerHTML = `<div class="cs-apikeys-google-copy"><span class="cs-apikeys-google-title">Set your real spending cap on Google</span><span class="cs-apikeys-google-sub">Google enforces hard caps directly. Clanker’s local limit is only a fallback estimate.</span></div><div class="cs-apikeys-google-links"><button type="button" class="cs-apikeys-link" data-gcap="aistudio">AI Studio Spend ↗</button><button type="button" class="cs-apikeys-link" data-gcap="gcp">GCP Budgets ↗</button></div>`;
      googleBar.querySelector('[data-gcap="aistudio"]').addEventListener('click', () => send({ op: 'openGoogleSpendCap', target: 'aistudio' }));
      googleBar.querySelector('[data-gcap="gcp"]').addEventListener('click', () => send({ op: 'openGoogleSpendCap', target: 'gcp' }));
      box.append(googleBar);

      const accounts = Array.isArray(profile?.accounts) ? profile.accounts : [];
      const acctLabel = (id) => accounts.find((a) => a.id === id)?.label || '';

      // 3. Minimal key rows: name, hint, quiet hairline bar, plain clickable spend, quiet hover delete.
      if (api.keys.length) {
        const list = document.createElement('div');
        list.className = 'cs-apikeys-list';
        for (const key of api.keys) {
          const row = document.createElement('div');
          row.className = `cs-apikey is-${key.state}`;
          const pct = Math.min(100, Math.round(key.spentUsd / key.capUsd * 100));
          row.innerHTML = '<span class="cs-apikey-name"></span><span class="cs-apikey-hint"></span><span class="cs-apikey-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100"><i></i></span><button type="button" class="cs-apikey-spent"></button>';
          const linkedName = key.accountId ? acctLabel(key.accountId) : '';
          const displayName = linkedName || 'Any account';
          const rowLabel = key.hint ? `${displayName} (…${key.hint})` : displayName;
          const nameEl = row.querySelector<HTMLElement>('.cs-apikey-name');
          nameEl.textContent = displayName;
          if (!linkedName) { nameEl.classList.add('is-unlinked'); nameEl.title = 'Not linked to a specific profile'; }
          else nameEl.title = linkedName;
          row.querySelector('.cs-apikey-hint').textContent = key.hint ? `…${key.hint}` : '';
          const bar = row.querySelector('.cs-apikey-bar');
          bar.setAttribute('aria-valuenow', String(pct));
          bar.setAttribute('aria-label', `${rowLabel}: ${pct}% of fallback cap used`);
          (bar.firstElementChild as HTMLElement).style.width = `${pct}%`;
          const spentBtn = row.querySelector<HTMLButtonElement>('.cs-apikey-spent');
          const capTag = key.state === 'capped' ? (key.capSource === 'google' ? ' · Google cap' : ' · capped') : '';
          spentBtn.textContent = `${money(key.spentUsd)} / ${money(key.capUsd)}${capTag}${key.inflightUsd > 0 ? ' · live' : ''}${key.estimated ? ' · est.' : ''}`;
          spentBtn.classList.toggle('is-open', apiUi.calibratingKeyId === key.id);
          const syncedAtText = key.calibratedAt ? `Synced at ${formatCheckTime(key.calibratedAt)} · ` : '';
          spentBtn.title = `${syncedAtText}Click to match Google AI Studio spend`;
          if (key.state === 'unreadable') {
            spentBtn.textContent = 'Not readable';
            spentBtn.title = 'The system keychain does not return this key, so it is not used. Unlock the keychain, or enter the same key again below.';
          }
          spentBtn.setAttribute('aria-label', `Sync spend for ${rowLabel} (${spentBtn.textContent})`);
          spentBtn.setAttribute('aria-expanded', String(apiUi.calibratingKeyId === key.id));
          spentBtn.addEventListener('click', () => {
            if (apiUi.calibratingKeyId === key.id) {
              apiUi.calibratingKeyId = null;
            } else {
              apiUi.calibratingKeyId = key.id;
              apiUi.calInput = key.spentUsd > 0 ? String(Math.round(key.spentUsd * 100) / 100) : '';
            }
            renderProviders();
          });
          // Two clicks: the first arms the button for a few seconds, the second takes the key off the pool.
          const trash = document.createElement('button');
          trash.type = 'button'; trash.className = 'cs-icon-btn is-danger cs-apikey-rm'; trash.innerHTML = ICON.trash;
          trash.title = `Remove ${rowLabel}`; trash.setAttribute('aria-label', `Remove ${rowLabel}`);
          // Kept outside the button, which is made anew whenever the list is drawn.
          if (apiUi.removingKeyId === key.id) { trash.dataset.armed = '1'; trash.title = 'Click again to remove'; }
          trash.addEventListener('click', () => {
            const again = apiUi.removingKeyId === key.id;
            disarmKeyRemoval();
            if (again) { send({ op: 'remove', id: key.id }); return; }
            apiUi.removingKeyId = key.id;
            trash.dataset.armed = '1'; trash.title = 'Click again to remove';
            apiUi.removingTimer = setTimeout(disarmKeyRemoval, 4000);
          });
          row.append(trash);
          list.append(row);

          if (apiUi.calibratingKeyId === key.id) {
            const cal = document.createElement('form');
            cal.className = 'cs-apikey-cal';
            cal.innerHTML = `
              <div class="cs-apikey-cal-row">
                <input type="text" inputmode="decimal" class="cs-apikeys-input cs-apikey-cal-input" data-cal="expr" placeholder="Spent ($5.35) or credit left (4,74 / 9,11)" aria-label="Google AI Studio spend or remaining credit" autocomplete="off" spellcheck="false">
                <button type="submit" class="cs-btn is-small is-primary">Sync</button>
              </div>
              <div class="cs-apikey-cal-preview" aria-live="polite"></div>
            `;
            const exprIn = cal.querySelector<HTMLInputElement>('[data-cal="expr"]');
            const previewEl = cal.querySelector('.cs-apikey-cal-preview');
            const submitBtn = cal.querySelector<HTMLButtonElement>('button[type="submit"]');
            exprIn.value = apiUi.calInput;
            const updatePreview = () => {
              const parsed = parseCalEntry(apiUi.calInput);
              if (!parsed) {
                previewEl.textContent = 'Enter USD spent (5.35) or remaining / total credit (4,74 / 9,11).';
                previewEl.classList.remove('is-ready');
                submitBtn.disabled = true;
                return;
              }
              const remAfter = Math.max(0, Math.round((key.capUsd - parsed.spentUsd) * 100) / 100);
              const ratioNote = parsed.mode === 'credit' ? ` (from ${money(parsed.creditTotalUsd)} credit)` : '';
              previewEl.textContent = remAfter > 0
                ? `${money(parsed.spentUsd)} spent · ${money(remAfter)} left of ${money(key.capUsd)} fallback cap${ratioNote}`
                : `${money(parsed.spentUsd)} spent · fallback cap reached${ratioNote}`;
              previewEl.classList.add('is-ready');
              submitBtn.disabled = false;
            };
            exprIn.addEventListener('input', () => { apiUi.calInput = exprIn.value; updatePreview(); });
            updatePreview();
            cal.addEventListener('submit', (event) => {
              event.preventDefault();
              const parsed = parseCalEntry(apiUi.calInput);
              if (!parsed) return;
              if (parsed.mode === 'credit') {
                send({ op: 'calibrate', id: key.id, remainingAmount: parsed.remainingAmount, creditTotal: parsed.creditTotal, creditTotalUsd: parsed.creditTotalUsd });
              } else {
                send({ op: 'calibrate', id: key.id, spentUsd: parsed.spentUsd });
              }
              apiUi.calibratingKeyId = null;
              apiUi.calInput = '';
              renderProviders();
            });
            list.append(cal);
          }
        }
        box.append(list);
      }

      // 4. Single quiet footer bar (progressive disclosure: Add key form + Fallback cap & routing).
      const showAdd = !api.keys.length || apiUi.adding;
      const priorityShort = api.priority === 'api-first' ? 'API first' : api.priority === 'subscription-first' ? 'Sub first' : 'Auto';
      const periodShort = period === 'month' ? 'mo' : 'wk';
      if (api.keys.length) {
        const footer = document.createElement('div');
        footer.className = 'cs-apikeys-footer';
        footer.innerHTML = `<button type="button" class="cs-apikeys-ghost" data-apikey-action="add" aria-expanded="${showAdd}">${showAdd ? 'Cancel' : '+ Add key'}</button><button type="button" class="cs-apikeys-ghost cs-apikeys-disclosure${apiUi.advanced ? ' is-open' : ''}" data-apikey-action="advanced" aria-expanded="${Boolean(apiUi.advanced)}"><span>Fallback &amp; routing</span><span class="cs-apikeys-disclosure-meta">${money(api.capUsd)}/${periodShort} · ${priorityShort}</span><svg class="cs-apikeys-chev" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 6.25 8 9.75l3.5-3.5"/></svg></button>`;
        footer.querySelector('[data-apikey-action="add"]').addEventListener('click', () => {
          apiUi.adding = !apiUi.adding;
          if (apiUi.adding) apiUi.focus = 'key';
          else { apiUi.focus = null; apiUi.error = ''; }
          renderProviders();
        });
        footer.querySelector('[data-apikey-action="advanced"]').addEventListener('click', () => {
          apiUi.advanced = !apiUi.advanced;
          renderProviders();
        });
        box.append(footer);
      }

      if (showAdd || apiUi.error) {
        const addWrap = document.createElement('div');
        addWrap.className = 'cs-apikeys-drawer';
        if (showAdd) {
          const form = document.createElement('form');
          form.className = 'cs-account-form cs-apikeys-add';
          form.innerHTML = '<input class="cs-apikeys-input" data-field="key" type="password" placeholder="Paste Google AI Studio key" aria-label="Google AI Studio API key" autocomplete="off" spellcheck="false"><button class="cs-btn is-small is-primary" type="submit">Add key</button>';
          if (accounts.length) {
            const acctSelect = document.createElement('select');
            acctSelect.className = 'cs-apikeys-select cs-apikeys-acct';
            acctSelect.setAttribute('aria-label', 'Linked Google account');
            for (const acc of accounts) {
              const opt = document.createElement('option');
              opt.value = acc.id; opt.textContent = acc.label;
              acctSelect.append(opt);
            }
            const noneOpt = document.createElement('option');
            noneOpt.value = ''; noneOpt.textContent = 'Any account';
            acctSelect.append(noneOpt);
            const chosen = apiUi.accountId !== null ? apiUi.accountId : (profile?.active || '');
            acctSelect.value = accounts.some((a) => a.id === chosen) ? chosen : '';
            acctSelect.addEventListener('change', () => { apiUi.accountId = acctSelect.value; });
            form.insertBefore(acctSelect, form.lastElementChild);
          }
          const keyInput = form.querySelector<HTMLInputElement>('[data-field="key"]');
          keyInput.value = apiUi.key;
          keyInput.addEventListener('input', () => { apiUi.key = keyInput.value; apiUi.error = ''; });
          keyInput.addEventListener('focus', () => { apiUi.focus = 'key'; });
          keyInput.addEventListener('blur', () => { if (apiUi.focus === 'key') apiUi.focus = null; });
          form.addEventListener('submit', (event) => {
            event.preventDefault();
            if (!apiUi.key.trim()) return;
            const accountId = form.querySelector<HTMLSelectElement>('.cs-apikeys-acct')?.value || '';
            const label = accountId ? acctLabel(accountId) : '';
            send({ op: 'add', label, key: apiUi.key, ...(accountId ? { accountId } : {}) });
            apiUi.key = ''; apiUi.focus = null; apiUi.adding = false;
            keyInput.value = '';
            renderProviders();
          });
          addWrap.append(form);
        }
        if (apiUi.error) {
          const error = document.createElement('p');
          error.className = 'cs-account-notice'; error.setAttribute('role', 'alert');
          error.textContent = apiUi.error;
          addWrap.append(error);
        }
        box.append(addWrap);
      }

      // 5. Collapsible secondary controls: Local fallback cap + Routing priority + Switches.
      if (api.keys.length && apiUi.advanced) {
        const adv = document.createElement('div');
        adv.className = 'cs-apikeys-drawer cs-apikeys-advanced';

        const limits = document.createElement('div');
        limits.className = 'cs-apikeys-limits';
        limits.innerHTML = '<div class="cs-apikeys-limits-copy"><span class="cs-apikeys-limits-label">Local fallback cap</span><span class="cs-apikeys-limits-sub">Estimate only — always set your hard limit on Google above.</span></div><div class="cs-apikeys-limits-group"><label class="cs-apikeys-usd"><span aria-hidden="true">$</span><input type="number" min="1" step="0.5" inputmode="decimal" aria-label="Fallback cap per key in dollars"></label><span class="cs-apikeys-per">per</span><select class="cs-apikeys-select cs-apikeys-period" aria-label="Cap period"><option value="month">month</option><option value="week">week</option></select></div>';
        const cap = limits.querySelector('input');
        cap.value = apiUi.cap ?? api.capUsd;
        cap.addEventListener('input', () => { apiUi.cap = cap.value; });
        cap.addEventListener('change', () => { apiUi.cap = null; send({ op: 'cap', usd: cap.value }); });
        const select = limits.querySelector('select');
        select.value = period;
        select.addEventListener('change', () => send({ op: 'period', period: select.value }));
        adv.append(limits);

        const priorityRow = document.createElement('div');
        priorityRow.className = `cs-apikeys-limits cs-apikeys-priority${api.keys.length && !api.enabled ? ' is-disabled' : ''}`;
        priorityRow.innerHTML = '<span class="cs-apikeys-limits-label">Billing priority</span><select class="cs-apikeys-select cs-apikeys-priority-select" aria-label="Billing priority"><option value="auto">Auto (save API budget)</option><option value="api-first">API first, then subscription</option><option value="subscription-first">Subscription first, then API</option></select>';
        const prioritySelect = priorityRow.querySelector('select');
        prioritySelect.value = ['auto', 'api-first', 'subscription-first'].includes(api.priority) ? api.priority : 'auto';
        prioritySelect.disabled = api.keys.length > 0 && !api.enabled;
        prioritySelect.addEventListener('change', () => send({ op: 'priority', priority: prioritySelect.value }));
        adv.append(priorityRow);

        const makeSwitchRow = (labelText, checked, op, extraClass = '') => {
          const row = document.createElement('div');
          row.className = `cs-apikeys-auto${extraClass ? ` ${extraClass}` : ''}${api.enabled ? '' : ' is-disabled'}`;
          row.innerHTML = `<span class="cs-apikeys-auto-label"></span><button type="button" class="cs-switch is-small" role="switch"></button>`;
          row.querySelector('.cs-apikeys-auto-label').textContent = labelText;
          const sw = row.querySelector<HTMLButtonElement>('.cs-switch');
          sw.setAttribute('aria-label', labelText);
          sw.setAttribute('aria-checked', String(Boolean(checked)));
          sw.disabled = !api.enabled;
          const flip = () => {
            if (sw.disabled) return;
            const next = sw.getAttribute('aria-checked') !== 'true';
            sw.setAttribute('aria-checked', String(next));
            send({ op, on: next });
          };
          sw.addEventListener('click', flip);
          row.querySelector('.cs-apikeys-auto-label').addEventListener('click', flip);
          return row;
        };
        adv.append(makeSwitchRow('Switch automatically when capped or limited', api.autoSwitch !== false, 'autoSwitch', 'cs-apikeys-autoswitch'));
        adv.append(makeSwitchRow('Also use API keys for Auto, queued, and scheduled turns', Boolean(api.allowAutomation), 'allowAutomation', 'cs-apikeys-automation'));
        box.append(adv);
      }

      if (lastApiValue) apiValue(lastApiValue);
      return box;
    }

    // One pill per account. Rename, Sign out / Sign in and Remove act on the chosen one; right-click any pill for the same on it.
    function accountStrip(agent: string, { active, accounts, notice = '' }: any, connection: ClankerProviderConnection = {}, geminiApi: any = null) {
      const ui = uiFor(agent);
      if (ui.shown !== active) { ui.removeArmed = null; ui.renaming = null; ui.shown = active; }
      const signedIn = ['connected', 'ready'].includes(connection.auth);
      const signedOutId = connection.auth === 'signin' ? active : null;
      const signingIn = Boolean(connection.login) || Boolean(connection.settingUp);
      const removable = accounts.length > 1;
      const providerName = names[agent] || agent;
      const strip = document.createElement('div');
      strip.className = 'cs-accounts';
      strip.setAttribute('role', 'group');
      strip.setAttribute('aria-label', `${providerName} accounts`);
      const send = (message) => vscode.postMessage(agent === 'gemini' ? { type: 'geminiAccount', ...message } : { type: 'providerAccount', agent, ...message });
      const pill = (label, className = 'cs-company') => {
        const button = document.createElement('button');
        button.type = 'button'; button.className = className; button.textContent = label;
        return button;
      };
      const nameForm = (submitLabel, onSubmit) => {
        const form = document.createElement('form');
        form.className = 'cs-account-form';
        form.innerHTML = `<input class="cs-field" type="text" maxlength="40" placeholder="Name, e.g. Work" aria-label="Account name"><button class="cs-btn is-small is-primary" type="submit">${submitLabel}</button>`;
        const input = form.querySelector('input');
        input.value = ui.draft;
        input.addEventListener('input', () => { ui.draft = input.value; });
        input.addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.stopPropagation(); ui.adding = false; ui.renaming = null; ui.draft = ''; draw(); } });
        form.addEventListener('submit', (event) => { event.preventDefault(); const label = input.value; ui.adding = false; ui.renaming = null; ui.draft = ''; onSubmit(label); draw(); });
        const select = ui.selectDraft;
        ui.selectDraft = false;
        requestAnimationFrame(() => { input.focus({ preventScroll: true }); if (select) input.select(); });
        return form;
      };
      const rename = (account) => { ui.renaming = account.id; ui.adding = false; ui.removeArmed = null; ui.draft = account.label; ui.selectDraft = true; draw(); };
      const armRemove = (account) => { ui.removeArmed = account.id; ui.adding = false; ui.renaming = null; draw(); };
      const signOut = (account) => { ui.removeArmed = null; send({ op: 'signOut', id: account.id }); };
      const signIn = (account = null) => {
        ui.removeArmed = null;
        send(account && account.id !== active ? { op: 'signIn', id: account.id } : { op: 'signIn' });
      };
      const menu = (account, event) => {
        if (typeof window.showClankerContextMenu !== 'function') return;
        event.preventDefault();
        event.stopPropagation();
        const isActive = account.id === active;
        const entries = [];
        if (!isActive) entries.push({ icon: ICON.swap, text: 'Use this account', action: 'use', run: () => { active = account.id; ui.shown = active; draw(); send({ op: 'use', id: account.id }); } });
        const pill = event.currentTarget;
        if (USAGE_AGENTS.has(agent)) entries.push({ icon: ICON.gauge, text: 'Show usage', action: 'usage', run: () => showAccountUsage(agent, account, pill, isActive) });
        if (!isActive) {
          entries.push({
            icon: ICON.signIn,
            text: 'Sign in without switching',
            action: 'signIn',
            disabled: signingIn,
            title: `Sign ${account.label} in without switching the active account or interrupting running prompts`,
            run: () => signIn(account),
          });
        }
        entries.push({ icon: ICON.pencil, text: 'Rename', action: 'rename', run: () => rename(account) });
        if (isActive && !signedIn) entries.push({ icon: ICON.signIn, text: 'Sign in', action: 'signIn', disabled: signingIn, run: () => signIn() });
        else entries.push({ icon: ICON.signOut, text: 'Sign out', action: 'signOut', run: () => signOut(account) });
        if (removable) entries.push({ icon: ICON.trash, text: 'Remove', action: 'remove', danger: true, run: () => armRemove(account) });
        window.showClankerContextMenu(event.clientX, event.clientY, `${account.label} account`, entries);
      };
      const draw = () => {
        strip.replaceChildren();
        const shownIdentity = account => account.id === signedOutId ? '' : account.signedInAs;
        const verifiedIdentity = account => account.identityVerified === false ? '' : shownIdentity(account)?.toLowerCase();
        for (const account of accounts) {
          if (ui.renaming === account.id) { strip.append(nameForm('Save', (label) => send({ op: 'rename', id: account.id, label }))); continue; }
          const button = pill(account.label);
          const words = account.label.trim().split(/[\s._@-]+/u).filter(Boolean);
          const initials = words.length > 1 ? words.slice(0, 2).map(word => Array.from(word)[0]) : Array.from(account.label).slice(0, 2);
          button.dataset.initials = initials.join('').toUpperCase();
          button.setAttribute('aria-pressed', String(account.id === active));
          button.title = `${account.id === 'default' ? `The ${providerName} sign-in already on this computer` : `Use ${account.label}`}. Double-click to rename.`;
          const shownAs = shownIdentity(account);
          const identity = verifiedIdentity(account);
          const twins = identity ? accounts.filter(peer => peer.id !== account.id && verifiedIdentity(peer) === identity) : [];
          const who = shownAs ? (identity ? `Signed in as ${shownAs}` : `Last recorded sign-in: ${shownAs}\nCurrent identity could not be verified.`)
            : 'Not signed in, or the account is not known yet';
          button.title = [who, twins.length ? `Same account as ${twins.map(peer => peer.label).join(', ')}` : '',
            button.title, 'Right-click for more.'].filter(Boolean).join('\n');
          if (twins.length) button.classList.add('is-duplicate');
          if (agent === 'gemini' && geminiApi?.enabled && geminiApi.byAccount?.[account.id]) {
            const credit = geminiApi.byAccount[account.id];
            const chip = document.createElement('span');
            chip.className = `cs-pill-credit is-${credit.state}`;
            chip.textContent = credit.state === 'capped' ? 'capped' : money(credit.remainingUsd);
            chip.setAttribute('aria-label', `Clanker API key cap remaining: ${credit.state === 'capped' ? 'capped' : money(credit.remainingUsd)}`);
            button.append(chip);
          }
          button.addEventListener('click', () => { ui.removeArmed = null; if (account.id !== active) { active = account.id; ui.shown = active; draw(); send({ op: 'use', id: account.id }); } });
          button.addEventListener('dblclick', () => rename(account));
          button.addEventListener('contextmenu', (event) => menu(account, event));
          strip.append(button);
        }
        if (agent === 'gemini' && geminiApi?.enabled && geminiApi.keys?.some((k) => !k.accountId)) {
          const unlinked = Number(geminiApi.unlinkedRemainingUsd || 0);
          const poolChip = pill(`API ${unlinked <= 0 ? 'capped' : `${money(unlinked)} left`}`, `cs-company cs-pill-pool-credit is-${unlinked <= 0 ? 'capped' : 'ok'}`);
          poolChip.title = 'Remaining cap across unlinked Gemini API keys';
          poolChip.addEventListener('click', () => strip.parentElement?.querySelector('.cs-apikeys')?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' }));
          strip.append(poolChip);
        }
        if (ui.adding) strip.append(nameForm('Add & sign in', (label) => send({ op: 'add', label })));
        else if (!ui.renaming) {
          const add = pill('+ Add account');
          add.classList.add('is-add');
          add.addEventListener('click', () => { ui.adding = true; ui.renaming = null; ui.removeArmed = null; ui.draft = ''; draw(); });
          strip.append(add);
        }
        if (ui.adding || ui.renaming) return;
        const tools = document.createElement('span');
        tools.className = 'cs-account-tools';
        const armed = accounts.find((a) => a.id === ui.removeArmed);
        if (armed) {
          // Removing asks once, in place: the default only leaves the list, an added account takes its sign-in with it.
          const text = document.createElement('span');
          text.className = 'cs-account-confirm';
          text.textContent = armed.id === 'default' ? `Remove ${armed.label}? Its sign-in stays on this computer.` : `Remove ${armed.label} and its sign-in?`;
          const cancel = pill('Cancel', 'cs-btn is-small is-quiet');
          cancel.addEventListener('click', () => { ui.removeArmed = null; draw(); });
          const drop = pill('Remove', 'cs-btn is-small is-danger');
          drop.addEventListener('click', () => { ui.removeArmed = null; send({ op: 'remove', id: armed.id }); draw(); });
          tools.append(text, cancel, drop);
          strip.append(tools);
          requestAnimationFrame(() => cancel.focus({ preventScroll: true }));
          return;
        }
        const current = accounts.find((a) => a.id === active);
        if (current) {
          const edit = pill('Rename', 'cs-btn is-small is-quiet');
          edit.addEventListener('click', () => rename(current));
          tools.append(edit);
          if (signedIn) {
            const out = pill('Sign out', 'cs-btn is-small is-quiet');
            out.title = current.id === 'default' ? `Sign ${current.label} out of the ${providerName} CLI on this computer` : `Sign ${current.label} out; sign in again with any account`;
            out.addEventListener('click', () => signOut(current));
            tools.append(out);
          } else if (!signingIn && connection.installed !== false) {
            const login = pill('Sign in', 'cs-btn is-small is-quiet');
            login.addEventListener('click', signIn);
            tools.append(login);
          }
          if (removable) {
            const drop = pill('Remove', 'cs-btn is-small is-quiet');
            drop.addEventListener('click', () => armRemove(current));
            tools.append(drop);
          }
        }
        strip.append(tools);
        if (notice) {
          const note = document.createElement('p');
          note.className = 'cs-account-notice';
          note.setAttribute('role', 'status');
          note.textContent = notice;
          strip.append(note);
        }
      };
      draw();
      return strip;
    }

    function providerCard(agent: string, models: any[], cli: Record<string, any> = {}, pinged?: boolean, currentPermMode = 'fullAccess') {
      const card = document.createElement('section');
      card.className = 'cs-card cs-provider';
      card.dataset.agent = agent;
      if (cli.path) card.title = cli.path;

      const connection = connections?.providers?.[agent] || (connections ? { enabled: false, installed: Boolean(cli.path), auth: 'missing' } : null);
      const details = connection && connectionDetails(connection);
      const connected = !connection || (connection.enabled && details.ready);
      const unavailable = connection?.enabled ? connection.unavailable : null; // added, but the plan ended, credits ran out or the sign-in broke
      const info = status.versions[agent] || {};
      const updating = status.updating[agent];
      const version = info.version || cli.version;
      const note = status.notes[agent];
      const app = status.apps?.[agent];
      const appUpdating = status.appUpdating?.[agent];
      const appNote = status.appNotes?.[agent];
      const viaApp = Boolean(app && status.bundled?.includes(agent)); // the copy in use is inside the app: one button updates both

      // [dot / text colour, text]: the one thing that most needs your attention comes first.
      const switching = Boolean(connection?.enabled && connections.profiles?.[agent]?.switching);
      const [tone, text] = !cli.path ? ['', 'Not installed']
        : connection?.login?.stage === 'waiting' ? ['busy', connection.login.background && connection.login.accountLabel ? `Waiting for ${connection.login.accountLabel} code` : 'Waiting for the code']
        : connection?.login?.stage === 'failed' ? ['warn', 'Sign-in failed']
        : connection?.login ? ['busy', connection.login.background && connection.login.accountLabel ? `Signing in ${connection.login.accountLabel}…` : 'Signing in…']
        : switching ? ['busy', 'Checking account…']
        : connection?.usagePending ? ['busy', 'Loading usage…']
        : unavailable ? ['warn', 'Not available']
        : !connected ? ['warn', details.tag]
          : updating || (appUpdating && !appUpdating.queued) ? ['warn', 'Updating…']
            : appUpdating?.queued ? ['warn', 'Queued…']
              : info.outdated || app?.outdated ? ['warn', 'Update available']
                : pinged && cli.version === null && !version ? ['warn', 'Version check failed']
                  : !version ? [status.checking ? '' : 'warn', status.checking ? 'Checking…' : 'Version unknown']
                    : status.checking ? ['', 'Checking for updates…']
                      : info.latest ? ['ok', 'Up to date'] : ['', 'Update check unavailable'];

      const provider = REGISTRY.find((entry) => entry.id === agent);
      const permission = provider?.autoApprovesAll && currentPermMode === 'auto' ? 'Auto = Full Access'
        : provider?.headlessApprovals === false && currentPermMode !== 'fullAccess' ? 'Restricted (no prompts)'
        : currentPermMode === 'fullAccess' ? 'Full Access' : currentPermMode === 'auto' ? 'Auto' : 'Ask';
      const labels = unavailable ? [unavailable.reason] : [permission, ...models.map((model) => model.label.replace(/^Claude /, ''))];

      const row = document.createElement('div');
      row.className = 'cs-row';
      row.innerHTML = `<span class="cs-icon">${ICONS[agent] || ''}<i class="cs-dot${tone ? ` is-${tone}` : ''}"></i></span><div class="cs-info"><span class="cs-title-line"><span class="cs-title"></span><code class="cs-ver"></code></span><span class="cs-models"></span></div><span class="cs-state${tone ? ` is-${tone}` : ''}"></span><div class="cs-ractions"></div>`;
      row.querySelector('.cs-title').textContent = names[agent] || agent;
      const ver = row.querySelector<HTMLElement>('.cs-ver');
      ver.textContent = version ? `v${version}` : '';
      ver.hidden = !version;
      const stateEl = row.querySelector<HTMLElement>('.cs-state');
      stateEl.textContent = text === 'Update available' ? '' : text; // the update button says it already
      stateEl.title = info.error || '';
      const modelLine = row.querySelector<HTMLElement>('.cs-models');
      modelLine.textContent = labels.join(' · ');
      modelLine.title = unavailable?.detail ? `${unavailable.reason}\n${unavailable.detail}` : labels.join('\n');
      card.append(row);

      const actions = row.querySelector('.cs-ractions');
      const pill = (icon, label, primary, onClick, disabled = false) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = `cs-btn is-small${primary ? ' is-primary' : ''}`;
        button.disabled = disabled;
        button.innerHTML = `${icon}<span></span>`;
        button.querySelector('span').textContent = label;
        button.addEventListener('click', onClick);
        actions.append(button);
      };
      if (unavailable?.kind === 'verify') {
        pill(ICON.shield, 'Verify at Google', true, () => vscode.postMessage({ type: 'verifyAccount', agent }));
        (actions.lastElementChild as HTMLElement).title = 'Opens Google\'s verification page for this account. Clanker checks again a minute later.';
      } else if (unavailable) pill(ICON.refresh, 'Try again', true, () => vscode.postMessage({ type: 'restoreCli', agent }));
      else if (connection && !connected && !connection.login) pill(ICON.plug, details.action, true, () => vscode.postMessage({ type: 'connectCli', agent }));
      else if (cli.path && (info.outdated || updating) && !(viaApp && (app.outdated || appUpdating))) pill(ICON.up, updating ? 'Updating…' : info.latest, !updating, () => vscode.postMessage({ type: 'updateCli', agent }), Boolean(updating));
      if (app && !unavailable && (app.outdated || appUpdating)) {
        pill(ICON.up, appUpdating?.queued ? 'Queued…' : appUpdating ? `Updating ${app.name}…` : `${app.name} ${app.latest}`, !appUpdating, () => vscode.postMessage({ type: 'updateApp', agent }), Boolean(appUpdating));
        (actions.lastElementChild as HTMLElement).title = `${app.name} ${app.version} → ${app.latest}. Asks for your system password; ${app.name} must be restarted afterwards.`;
      }
      if (connection?.enabled) {
        const trash = iconButton(ICON.trash, `Remove ${names[agent] || agent}`, 'is-danger');
        trash.addEventListener('click', () => { confirming = agent; removePanel(card, agent); });
        actions.append(trash);
      }

      if (cli.path && updating) {
        // No CLI reports its progress, so the bar paces itself on the last update's duration and stops short of full
        // (negative delay = where it should be now, so a re-render does not restart it); the CLI's own last line sits under it.
        const progress = document.createElement('div');
        progress.className = 'cs-progress';
        progress.innerHTML = '<div class="cs-progress-track"><i class="cs-progress-bar"></i></div><span class="cs-progress-time"></span><span class="cs-progress-line"></span>';
        progress.dataset.startedAt = updating.startedAt;
        progress.dataset.estimateMs = updating.estimateMs;
        progress.querySelector<HTMLElement>('.cs-progress-bar').style.animation = `cs-progress ${updating.estimateMs}ms cubic-bezier(0.1, 0.6, 0.3, 1) ${-(Date.now() - updating.startedAt)}ms forwards`;
        progress.querySelector('.cs-progress-line').textContent = updating.line || 'Starting…';
        card.append(progress);
      } else if (cli.path && note && (!note.ok || Date.now() - note.completedAt < 5000)) {
        const outcome = document.createElement('p');
        outcome.className = `cs-update-note ${note.ok ? 'is-ok' : 'is-error'} cs-provider-note`;
        outcome.textContent = note.ok && agent !== 'grok' ? 'Update complete.' : note.text;
        card.append(outcome);
      }
      if (appUpdating) {
        const progress = document.createElement('div');
        progress.className = 'cs-progress';
        progress.innerHTML = '<div class="cs-progress-track"><i class="cs-progress-bar"></i></div><span class="cs-progress-time"></span><span class="cs-progress-line"></span>';
        progress.dataset.startedAt = appUpdating.startedAt;
        progress.dataset.estimateMs = appUpdating.estimateMs;
        const bar = progress.querySelector<HTMLElement>('.cs-progress-bar');
        if (appUpdating.queued) {
          progress.dataset.queued = '1';
          bar.style.animation = 'none';
          bar.style.transform = 'scaleX(0)';
        } else if (typeof appUpdating.progress === 'number') {
          const clamped = Math.max(0, Math.min(1, appUpdating.progress));
          progress.dataset.pct = String(Math.round(clamped * 100));
          bar.style.animation = 'none';
          bar.style.transform = `scaleX(${clamped.toFixed(3)})`;
        } else {
          bar.style.animation = `cs-progress ${appUpdating.estimateMs}ms cubic-bezier(0.1, 0.6, 0.3, 1) ${-(Date.now() - appUpdating.startedAt)}ms forwards`;
        }
        progress.querySelector('.cs-progress-line').textContent = appUpdating.line || `Waiting for the system password for ${app?.name || 'the app'}…`;
        card.append(progress);
      } else if (appNote && (!appNote.ok || Date.now() - appNote.completedAt < 15000)) {
        const outcome = document.createElement('p');
        outcome.className = `cs-update-note ${appNote.ok ? 'is-ok' : 'is-error'} cs-provider-note`;
        outcome.textContent = appNote.text;
        card.append(outcome);
      }
      if (unavailable?.detail && !switching) {
        const problem = document.createElement('p');
        problem.className = 'cs-provider-note is-error';
        problem.textContent = unavailable.detail;
        card.append(problem);
      }
      const login = loginPanel(agent, connection, vscode);
      if (login) card.append(login);
      if (connection && !connected && details.description && !login) {
        const hint = document.createElement('p');
        hint.className = 'cs-provider-note';
        hint.textContent = details.description;
        card.append(hint);
      }
      if (connection?.enabled && connections.profiles?.[agent]) card.append(accountStrip(agent, connections.profiles[agent], connection, agent === 'gemini' ? connections.geminiApi : null));
      if (agent === 'gemini' && connection?.enabled && connections.geminiApi) card.append(apiCreditPanel(connections.geminiApi, connections.profiles?.gemini));
      if (confirming === agent) removePanel(card, agent);
      return card;
    }

    let company = 'all';
    let availableSignature = '';
    const allProviderList = () => {
      const base = [...REGISTRY];
      const seen = new Set(base.map((p) => p.id));
      for (const p of window.PROVIDERS || []) {
        if (p?.id && !seen.has(p.id)) { seen.add(p.id); base.push(p); }
      }
      for (const entry of status.fetched || []) {
        if (entry?.agent && !seen.has(entry.agent)) {
          seen.add(entry.agent);
          base.push({ id: entry.agent, name: entry.harness || window.AGENT_NAMES?.[entry.agent] || entry.agent, isAcp: Boolean(entry.isAcp) });
        }
      }
      return base;
    };
    const renderCompanyFilters = () => {
      const list = allProviderList();
      $('companyFilters').replaceChildren(...[{ id: 'all', label: 'All' }, ...list.map((provider) => ({ id: provider.id, label: provider.id === 'gemini' ? 'Antigravity CLI' : provider.name }))].map(({ id, label }) => {
        const button = document.createElement('button');
        button.type = 'button'; button.className = 'cs-company'; button.dataset.company = id;
        if (id !== 'all') button.dataset.agent = id;
        button.innerHTML = `${id === 'all' ? '' : LOGO[id]}<span></span>`;
        button.querySelector('span').textContent = label;
        button.setAttribute('aria-pressed', String(id === company));
        button.addEventListener('click', () => {
          company = id;
          $('companyFilters').querySelectorAll('.cs-company').forEach((btn) => btn.setAttribute('aria-pressed', String(btn.dataset.company === company)));
          renderAvailable();
          $('modelList').scrollTop = 0;
        });
        return button;
      }));
    };
    deferPaneRender('models', 'companyFilters', renderCompanyFilters);
    $('modelSearch').addEventListener('input', () => { renderAvailable(); $('modelList').scrollTop = 0; });

    // Keep existing rows on favorite updates: scroll, focus and the heart's motion survive host replies.
    // A provider's group heading in the model lists: its logo in its colour, its name, and how many models follow.
    function providerHead(agent, count) {
      const head = document.createElement('div');
      head.className = 'cs-model-head';
      head.dataset.agent = agent;
      head.innerHTML = `<span class="cs-head-icon">${LOGO[agent]}</span><span class="cs-head-name"></span><span class="cs-head-count"></span>`;
      head.querySelector('.cs-head-name').textContent = window.AGENT_NAMES?.[agent] || names[agent] || agent;
      head.querySelector('.cs-head-count').textContent = count;
      return head;
    }

    const MODEL_EFFORT_ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
    function modelEffortRank(entry) {
      const raw = String(entry?.effort || /-(none|minimal|low|medium|high|xhigh|max|ultra)$/i.exec(String(entry?.model || ''))?.[1] || '').toLowerCase();
      return MODEL_EFFORT_ORDER.indexOf(raw);
    }
    function modelNewestKey(entry) {
      const base = String(entry?.label || entry?.model || '').replace(/[-_]+/g, ' ').replace(/\s+(none|minimal|low|medium|high|xhigh|max|ultra)$/i, '').replace(/\s+/g, ' ').trim();
      const cleaned = base.replace(/\b20\d{6}\b/g, '').replace(/\b\d+[bB]\b/g, '');
      const ver = /(?:^|\s)(\d{1,2})(?:[.\s](\d{1,2}))?(?=\s|$)/.exec(cleaned);
      return {
        base,
        brand: (base.split(/\s+/)[0] || '').toLowerCase(),
        major: ver ? Number(ver[1]) : -1,
        minor: ver && ver[2] != null ? Number(ver[2]) : (ver ? 0 : -1),
      };
    }
    function sortAvailableGroup(entries, agent) {
      const providerCompany = allProviderList().find((p) => p.id === agent)?.company;
      return [...entries].sort((a, b) => {
        const nativeDiff = (providerCompany && a.company === providerCompany ? 0 : 1) - (providerCompany && b.company === providerCompany ? 0 : 1);
        if (nativeDiff) return nativeDiff;
        const ka = modelNewestKey(a);
        const kb = modelNewestKey(b);
        return ka.brand.localeCompare(kb.brand, 'en')
          || (kb.major - ka.major)
          || (kb.minor - ka.minor)
          || kb.base.localeCompare(ka.base, 'en', { numeric: true })
          || (modelEffortRank(a) - modelEffortRank(b));
      });
    }

    function renderAvailable() {
      const starred = new Set(status.favorites);
      setTabMeta('tabMetaModels', starred.size ? `${starred.size} fav${starred.size === 1 ? '' : 's'}` : '');
      if (activePaneName !== 'models' && !modelPickerCard.isConnected) {
        deferPaneRender('models', 'available', renderAvailable);
        return;
      }
      renderCompanyFilters();
      const all = status.fetched;
      const query = $('modelSearch').value.trim().toLowerCase();
      const visible = all.filter((entry) => (company === 'all' || entry.agent === company)
        && `${entry.label} ${entry.model} ${entry.effort || ''} ${entry.harness || ''} ${entry.company || ''}`.toLowerCase().includes(query));
      const list = $('modelList');
      const errors = status.modelErrors || {};
      const providerIds = allProviderList().map((p) => p.id);
      const signature = JSON.stringify([visible, errors, company, providerIds]);
      $('modelCount').textContent = `${visible.length} of ${all.length} models`;
      $('refreshModels').disabled = status.modelsBusy;
      $('availableDesc').textContent = status.modelsBusy ? 'Asking the installed CLIs…' : all.length ? 'Favorite a model to add it to the chat\'s model picker.' : 'No model list yet. Refresh to ask the CLIs.';
      if (signature !== availableSignature) {
        availableSignature = signature;
        const scrollTop = list.scrollTop;
        list.replaceChildren(...providerIds.flatMap((agent) => {
          const entries = sortAvailableGroup(visible.filter((entry) => entry.agent === agent), agent);
          if (errors[agent] && (company === 'all' || company === agent)) {
            const note = document.createElement('p');
            note.className = 'cs-note is-error';
            note.setAttribute('role', 'alert');
            note.textContent = errors[agent];
            return [providerHead(agent, 0), note];
          }
          if (!entries.length) return [];
          return [providerHead(agent, entries.length), ...entries.map((entry) => {
            const row = document.createElement('div');
            row.className = 'cs-model-row';
            const label = document.createElement('span');
            label.className = 'cs-model-label';
            label.textContent = entry.label;
            label.title = [entry.model, entry.effort, entry.harness ? `via ${entry.harness}` : ''].filter(Boolean).join(' · ');
            if (entry.isAcp && entry.harness && entry.harness.toLowerCase() !== String(entry.label || '').toLowerCase()) {
              const sub = document.createElement('span');
              sub.className = 'cs-model-harness';
              sub.textContent = `via ${entry.harness}`;
              label.append(sub);
            }
            const heart = document.createElement('button');
            heart.type = 'button';
            heart.className = 'cs-heart';
            heart.dataset.modelId = entry.id;
            heart.innerHTML = ICON.heart;
            heart.setAttribute('aria-pressed', String(starred.has(entry.id)));
            heart.setAttribute('aria-label', `Favorite ${entry.label}`);
            heart.title = starred.has(entry.id) ? 'Remove from the picker' : 'Add to the picker';
            heart.addEventListener('animationend', () => heart.classList.remove('is-popping'));
            heart.addEventListener('click', () => {
              const pressed = heart.getAttribute('aria-pressed') !== 'true';
              heart.setAttribute('aria-pressed', String(pressed));
              heart.title = pressed ? 'Remove from the picker' : 'Add to the picker';
              heart.classList.remove('is-popping');
              requestAnimationFrame(() => heart.classList.add('is-popping'));
              vscode.postMessage({ type: 'toggleFavoriteModel', id: entry.id });
            });
            row.append(label, heart);
            return row;
          })];
        }));
        if (!visible.length && !list.querySelector('.cs-note.is-error')) {
          const empty = document.createElement('p');
          empty.className = 'cs-note';
          empty.textContent = all.length ? 'No models match your search and company filter.' : 'Refresh to discover available models.';
          list.append(empty);
        }
        list.scrollTop = scrollTop;
      }
      list.querySelectorAll('.cs-heart').forEach((heart) => {
        const pressed = starred.has(heart.dataset.modelId);
        heart.setAttribute('aria-pressed', String(pressed));
        heart.title = pressed ? 'Remove from the picker' : 'Add to the picker';
      });
    }

    // ---- Model prompts: rendered by webview-src/islands/settings-model-prompts.tsx (Preact + signals).
    let promptSignature = '';
    function renderPrompts() {
      if (activePaneName !== 'models') {
        deferPaneRender('models', 'prompts', renderPrompts);
        return;
      }
      const prompts = status.prompts || {};
      const catalog = status.catalog || [];
      const signature = JSON.stringify([catalog, prompts, status.modelSettings, status.fetched.map((entry) => entry.id)]);
      if (signature === promptSignature) return;
      promptSignature = signature;
      const focused = $('promptList').contains(document.activeElement) ? document.activeElement.getAttribute('aria-label') : null;
      const rows = catalog;
      const retired = MP.retiredPrompts(prompts, catalog);
      $('retired').hidden = !retired.length;
      if (window.ClankerUi?.settingsPrompts?.mount) {
        const providerMeta = Object.fromEntries(PROVIDERS.map((agent) => [agent, { name: names[agent] || agent, iconHtml: LOGO[agent] || '' }]));
        window.ClankerUi.settingsPrompts.mount($('promptList'), $('retiredList'), {
          providers: PROVIDERS,
          providerMeta,
          catalog: rows,
          fetched: status.fetched || [],
          prompts,
          modelSettings: status.modelSettings || {},
          retired,
          maxPromptLength: MP.MAX_PROMPT,
          icons: {
            sliders: ICON.sliders,
            shield: ICON.shield,
            check: ICON.check,
            reset: ICON.reset,
            heart: ICON.heart,
            copy: ICON.copy,
            trash: ICON.trash,
          },
          promptFor: (row) => MP.promptFor(prompts, row),
          postMessage: (msg) => vscode.postMessage(msg),
        });
      }
      if (focused) [...$('promptList').querySelectorAll('[aria-label]')].find((element) => element.getAttribute('aria-label') === focused)?.focus({ preventScroll: true });
    }

    let updateTimesTick = 0;
    function syncUpdateTimesTick(active) {
      if (active && !updateTimesTick) updateTimesTick = setInterval(renderUpdateTimes, 1000);
      else if (!active && updateTimesTick) { clearInterval(updateTimesTick); updateTimesTick = 0; }
    }
    function renderUpdateTimes() {
      const nodes = $('providers').querySelectorAll('.cs-progress');
      if (!nodes.length) { syncUpdateTimesTick(false); return; }
      for (const progress of nodes) {
        if (progress.dataset.queued === '1') {
          progress.querySelector('.cs-progress-time').textContent = 'Queued';
          continue;
        }
        const elapsed = Math.max(0, Date.now() - Number(progress.dataset.startedAt));
        const seconds = Math.floor(elapsed / 1000);
        const elapsedText = `${Math.floor(seconds / 60)}m ${seconds % 60}s elapsed`;
        if (progress.dataset.pct !== undefined) {
          progress.querySelector('.cs-progress-time').textContent = `${elapsedText} · ${progress.dataset.pct}%`;
          continue;
        }
        const estimate = Number(progress.dataset.estimateMs);
        progress.querySelector('.cs-progress-time').textContent = `${elapsedText} · ${elapsed < estimate ? `about ${Math.ceil((estimate - elapsed) / 1000)}s remaining` : 'finishing…'} (estimate)`;
      }
    }

    function syncCheckButton() {
      const busy = Boolean(connections?.checking || status.checking);
      $('checkCliConnections').disabled = busy;
      $('checkCliConnections').querySelector('span').textContent = busy ? 'Checking…' : 'Check';
    }

    let updateNoteTimer;
    function cliStatus(next) {
      status = next;
      clearTimeout(updateNoteTimer);
      const remaining = [...Object.values(status.notes), ...Object.values(status.appNotes || {})].filter(note => note?.ok && note.completedAt)
        .map(note => note.completedAt + 5000 - Date.now()).filter(ms => ms > 0);
      if (remaining.length) updateNoteTimer = setTimeout(() => cliStatus(status), Math.min(...remaining));
      const active = Object.keys(status.updating).length + Object.keys(status.appUpdating || {}).length;
      syncUpdateTimesTick(active > 0);
      const due = (status.updates || []).reduce((count, agent) => count
        + Number(Boolean(status.versions[agent]?.outdated && !status.bundled?.includes(agent)))
        + Number(Boolean(status.apps?.[agent]?.outdated)), 0);
      updateAll.hidden = !due && !active;
      updateAll.disabled = active > 0;
      updateAll.textContent = active ? 'Updating…' : 'Update all';
      cliHeading.querySelector('.cs-desc').textContent = active
        ? `${active} update${active === 1 ? '' : 's'} in progress.`
        : due ? `${due} update${due === 1 ? '' : 's'} available. Update all with one click.` : 'Removing one only disconnects it from Clanker.';
      syncCheckButton();
      renderProviders();
      renderUpdateTimes();
      renderPrompts();
      renderAvailable();
    }

    // Keep the controls mounted so switching providers preserves drafts and search can
    // still find a setting in an inactive provider. Fleet updates refresh the details only.
    let inspectedAgent = '';
    function inspectProvider(agent: string) {
      if (!PROVIDERS.includes(agent)) return;
      inspectedAgent = agent;
      for (const button of choices.querySelectorAll('button')) {
        button.setAttribute('aria-pressed', String(button.dataset.inspect === agent));
      }
      for (const card of $('providers').children) card.hidden = card.dataset.agent !== agent;
    }

    const providerButtons = PROVIDERS.map((agent) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.inspect = agent;
      button.innerHTML = `<span aria-hidden="true">${ICONS[agent] || ICON.plug}</span><b></b><small></small>`;
      button.querySelector('b').textContent = names[agent] || agent;
      button.addEventListener('click', () => inspectProvider(agent));
      choices.append(button);
      return button;
    });

    function renderProviders() {
      if (!lastFleet) return;
      $('providers').replaceChildren(...PROVIDERS.map((agent, index) => {
        const cli = lastFleet.clis[agent];
        const card = providerCard(agent, lastFleet.models.filter((m) => m.agent === agent), cli, lastFleet.pinged, lastFleet.permission);
        const connection = connections?.providers?.[agent];
        const details = connection && connectionDetails(connection);
        const button = providerButtons[index];
        const state = card.querySelector('.cs-state');
        const attention = Boolean(state?.matches('.is-warn, .is-busy'));
        button.querySelector('small').textContent = attention ? state?.textContent || 'Update available'
          : !cli?.path ? 'Not installed' : details?.tag || 'Installed';
        button.classList.toggle('is-ready', Boolean(connection?.enabled && details?.ready && !attention));
        button.classList.toggle('is-warn', Boolean(state?.matches('.is-warn') && connection?.enabled));
        return card;
      }));
      const preferred = PROVIDERS.find(agent => connections?.providers?.[agent]?.enabled);
      inspectProvider(inspectedAgent || preferred || PROVIDERS[0]);
    }

    // --- Custom ACP v1 Agents (Settings > Models) ---
    const DEFAULT_ACP_PRESETS = [
      { id: 'opencode', label: 'OpenCode', command: 'opencode', args: ['acp'], featured: true, description: 'OpenCode CLI over ACP v1 stdio' },
      { id: 'goose', label: 'Goose', command: 'goose', args: ['acp'], featured: true, description: 'Block Goose agent over ACP v1 stdio' },
      { id: 'kimi', label: 'Kimi Code', command: 'kimi', args: ['acp'], featured: true, description: 'Kimi Code over ACP v1 stdio' },
      { id: 'custom-acp', label: 'Custom ACP Agent', command: '', args: ['acp'], featured: true, description: 'Any ACP v1 JSON-RPC 2.0 stdio agent' },
    ];
    let acpAgentsState = Array.isArray(window.ACP_AGENTS) ? [...window.ACP_AGENTS] : [];
    let acpPresetsState = Array.isArray(window.ACP_PRESETS) && window.ACP_PRESETS.length ? [...window.ACP_PRESETS] : DEFAULT_ACP_PRESETS;
    let acpEditingId = null;
    let acpEditingColor = '';
    let acpMoreOpen = false;
    let acpFilterText = '';
    let acpSvgSeq = 0;
    const acpProbeState = new Map(); // id -> { testing, ok, version, name, latencyMs, error, commandFound }
    const uniqueAcpSvg = (svg) => {
      if (typeof svg !== 'string' || !svg.trim()) return '';
      const n = ++acpSvgSeq;
      return svg
        .replace(/\bid="([^"]+)"/g, `id="$1-cs${n}"`)
        .replace(/url\(#([^)]+)\)/g, `url(#$1-cs${n})`)
        .replace(/href="#([^"]+)"/g, `href="#$1-cs${n}"`);
    };
    const acpIconFor = (entry) => {
      if (entry?.icon) return uniqueAcpSvg(entry.icon);
      const fromPreset = acpPresetsState.find((p) => p.id === entry?.id)?.icon;
      if (fromPreset) return uniqueAcpSvg(fromPreset);
      if (entry?.id && window.AGENT_ICONS?.[entry.id]) return window.AGENT_ICONS[entry.id];
      return ICON.plug;
    };

    function openAcpForm(entry = null, { isEdit = false } = {}) {
      const form = $('acpForm');
      if (!form) return;
      acpEditingId = isEdit && entry?.id ? entry.id : null;
      acpEditingColor = entry?.color || '';
      $('acpIdInput').value = entry?.id || '';
      $('acpLabelInput').value = entry?.label || '';
      $('acpCmdInput').value = entry?.command || '';
      $('acpArgsInput').value = entry?.argsText != null ? entry.argsText : (Array.isArray(entry?.args) ? entry.args.join(' ') : '');
      $('acpModelInput').value = entry?.model || entry?.defaultModel || '';
      $('acpModeInput').value = entry?.mode || entry?.defaultMode || '';
      const hint = $('acpInstallHint');
      const preset = entry?.id ? acpPresetsState.find((p) => p.id === entry.id) : null;
      const installHint = entry?.installHint || preset?.installHint || '';
      if (hint) {
        if (installHint) {
          hint.replaceChildren();
          const lbl = el('span', 'cs-acp-hint-lbl');
          lbl.textContent = 'Install';
          const code = el('code', 'cs-acp-hint-cmd');
          code.textContent = installHint;
          hint.append(lbl, code);
          hint.hidden = false;
        } else {
          hint.hidden = true;
          hint.replaceChildren();
        }
      }
      setStatus($('acpStatus'), '', '');
      form.hidden = false;
      const focusTarget = !entry?.command ? $('acpCmdInput') : (!entry?.id ? $('acpIdInput') : $('acpSaveBtn'));
      requestAnimationFrame(() => focusTarget?.focus());
    }

    function closeAcpForm() {
      const form = $('acpForm');
      if (!form) return;
      form.hidden = true;
      acpEditingId = null;
      acpEditingColor = '';
      setStatus($('acpStatus'), '', '');
    }

    function triggerAcpProbe({ id, command, args }) {
      const key = String(id || 'acp').trim().toLowerCase() || 'acp';
      acpProbeState.set(key, { testing: true });
      deferPaneRender('models', 'acpAgents', renderAcpAgents);
      vscode.postMessage({ type: 'testAcpAgent', id: key, command, args });
    }

    function makePresetChip(preset, existingIds) {
      const added = existingIds.has(preset.id);
      const chip = el('button', `cs-acp-chip${added ? ' is-added' : ''}`);
      chip.type = 'button';
      chip.dataset.acpPreset = preset.id;
      chip.title = [preset.description || preset.label, preset.installHint ? `Install: ${preset.installHint}` : ''].filter(Boolean).join('\n');
      const iconWrap = el('span', 'cs-acp-chip-icon');
      iconWrap.innerHTML = acpIconFor(preset);
      const lbl = el('span', 'cs-acp-chip-label');
      lbl.textContent = preset.label;
      chip.append(iconWrap, lbl);
      if (added) {
        const tick = el('span', 'cs-acp-chip-tick');
        tick.textContent = '✓';
        chip.append(tick);
      }
      chip.addEventListener('click', () => {
        const existing = acpAgentsState.find((a) => a.id === preset.id);
        if (existing) openAcpForm(existing, { isEdit: true });
        else openAcpForm(preset, { isEdit: false });
      });
      return chip;
    }

    function renderAcpAgents() {
      const presetsWrap = $('acpPresets');
      const moreWrap = $('acpMoreWrap');
      const moreWrapList = $('acpMorePresets');
      const listWrap = $('acpList');
      if (!presetsWrap || !listWrap) return;

      const existingIds = new Set(acpAgentsState.map((item) => item.id));
      const hasFeaturedFlag = acpPresetsState.some((p) => p.featured === false);
      const featured = hasFeaturedFlag
        ? acpPresetsState.filter((p) => p.featured !== false && p.id !== 'custom-acp')
        : acpPresetsState.filter((p) => p.id !== 'custom-acp');
      const extra = hasFeaturedFlag
        ? acpPresetsState.filter((p) => p.featured === false)
        : [];
      const customPreset = acpPresetsState.find((p) => p.id === 'custom-acp');

      const primaryChips = featured.map((preset) => makePresetChip(preset, existingIds));
      if (customPreset) primaryChips.push(makePresetChip(customPreset, existingIds));
      if (extra.length) {
        const toggle = el('button', `cs-acp-chip is-more-toggle${acpMoreOpen ? ' is-open' : ''}`);
        toggle.type = 'button';
        toggle.dataset.role = 'acpMoreToggle';
        toggle.setAttribute('aria-expanded', String(acpMoreOpen));
        toggle.textContent = acpMoreOpen ? 'Hide catalog' : `+ ${extra.length} more`;
        toggle.addEventListener('click', () => {
          acpMoreOpen = !acpMoreOpen;
          deferPaneRender('models', 'acpAgents', renderAcpAgents);
          if (acpMoreOpen) requestAnimationFrame(() => $('acpSearch')?.focus());
        });
        primaryChips.push(toggle);
      }
      presetsWrap.replaceChildren(...primaryChips);

      if (moreWrap && moreWrapList) {
        moreWrap.hidden = !acpMoreOpen || !extra.length;
        if (acpMoreOpen && extra.length) {
          const q = acpFilterText.trim().toLowerCase();
          const filtered = q
            ? extra.filter((p) => `${p.label} ${p.id} ${p.vendor || ''} ${p.command} ${p.description || ''}`.toLowerCase().includes(q))
            : extra;
          if (filtered.length) {
            moreWrapList.replaceChildren(...filtered.map((preset) => makePresetChip(preset, existingIds)));
          } else {
            const none = el('span', 'cs-acp-filter-empty');
            none.textContent = `No ACP presets match "${acpFilterText.trim()}".`;
            moreWrapList.replaceChildren(none);
          }
        }
      }

      if (!acpAgentsState.length) {
        const empty = el('p', 'cs-acp-empty');
        empty.textContent = 'No custom ACP agents configured yet. Pick a preset above or click Add agent.';
        listWrap.replaceChildren(empty);
        return;
      }

      listWrap.replaceChildren(
        ...acpAgentsState.map((agent) => {
          const row = el('div', 'cs-acp-item');
          row.dataset.acpId = agent.id;

          const badge = el('span', 'cs-acp-logo');
          badge.style.setProperty('--acp-accent', agent.color || '#14b8a6');
          badge.innerHTML = acpIconFor(agent);

          const main = el('div', 'cs-acp-item-main');
          const top = el('div', 'cs-acp-item-top');
          const name = el('span', 'cs-acp-name');
          name.textContent = agent.label || agent.id;
          const slug = el('code', 'cs-acp-slug');
          slug.textContent = `acp:${agent.id}`;
          top.append(name, slug);

          const probe = acpProbeState.get(agent.id);
          if (probe?.testing) {
            const st = el('span', 'cs-acp-state is-testing');
            st.textContent = 'Testing handshake…';
            top.append(st);
          } else if (probe?.ok) {
            const st = el('span', 'cs-acp-state is-ok');
            const ver = probe.agentInfo?.version ? `v${String(probe.agentInfo.version).replace(/^v/i, '')}` : 'ACP v1';
            const ms = Number.isFinite(probe.latencyMs) ? ` · ${probe.latencyMs}ms` : '';
            st.textContent = `Connected · ${ver}${ms}`;
            if (probe.resolvedPath) st.title = probe.resolvedPath;
            top.append(st);
          } else if (probe && !probe.ok) {
            const st = el('span', 'cs-acp-state is-err');
            st.textContent = probe.commandFound === false ? 'Not found on PATH' : 'Handshake failed';
            if (probe.error) st.title = probe.error;
            top.append(st);
          } else if (agent.installed === true) {
            const st = el('span', 'cs-acp-state is-installed');
            st.textContent = 'Installed';
            if (agent.resolvedPath) st.title = agent.resolvedPath;
            top.append(st);
          } else if (agent.installed === false) {
            const st = el('span', 'cs-acp-state is-missing');
            st.textContent = 'Not on PATH';
            if (agent.installHint) st.title = `Install: ${agent.installHint}`;
            top.append(st);
          }

          const meta = el('div', 'cs-acp-item-meta');
          const cmd = el('code', 'cs-acp-cmd');
          cmd.textContent = [agent.command, agent.argsText || (agent.args || []).join(' ')].filter(Boolean).join(' ');
          meta.append(cmd);
          if (agent.model) {
            const tag = el('span', 'cs-acp-tag');
            tag.textContent = `model: ${agent.model}`;
            meta.append(tag);
          }
          if (agent.mode) {
            const tag = el('span', 'cs-acp-tag');
            tag.textContent = `mode: ${agent.mode}`;
            meta.append(tag);
          }
          if (probe && !probe.ok && probe.error) {
            const errNote = el('span', 'cs-acp-probe-err');
            errNote.textContent = probe.error;
            meta.append(errNote);
          }
          main.append(top, meta);

          const actions = el('div', 'cs-actions');
          const testBtn = el('button', 'cs-btn is-quiet is-small');
          testBtn.type = 'button';
          testBtn.textContent = probe?.testing ? 'Testing…' : 'Test';
          testBtn.disabled = Boolean(probe?.testing);
          testBtn.title = 'Run live ACP v1 initialize handshake';
          testBtn.addEventListener('click', () => triggerAcpProbe({ id: agent.id, command: agent.command, args: agent.argsText || agent.args }));

          const editBtn = el('button', 'cs-btn is-quiet is-small');
          editBtn.type = 'button';
          editBtn.textContent = 'Edit';
          editBtn.addEventListener('click', () => openAcpForm(agent, { isEdit: true }));

          const delBtn = el('button', 'cs-btn is-quiet is-small');
          delBtn.type = 'button';
          delBtn.textContent = 'Remove';
          delBtn.addEventListener('click', () => {
            acpProbeState.delete(agent.id);
            vscode.postMessage({ type: 'deleteAcpAgent', id: agent.id });
          });
          actions.append(testBtn, editBtn, delBtn);

          row.append(badge, main, actions);
          return row;
        }),
      );
    }

    // --- Unified Searchable Provider Catalog (Settings > Accounts, ACP-02..04) ---
    let unifiedCatalogState = [];
    let unifiedQuery = '';
    let unifiedFilter = 'all';
    let unifiedShowAll = false;
    let latestQuotas = {};

    function fallbackUnifiedCatalog() {
      const configuredMap = new Map(acpAgentsState.map((a) => [a.id, a]));
      const modelCounts = new Map();
      for (const m of status.fetched || []) {
        if (m?.agent) modelCounts.set(m.agent, (modelCounts.get(m.agent) || 0) + 1);
      }
      const builtins = REGISTRY.filter((p) => !p.isAcp).map((p) => {
        const conn = connections?.providers?.[p.id] || {};
        return {
          id: p.id,
          kind: 'builtin',
          name: p.accountName || p.name,
          vendor: p.company || '',
          description: `Built-in ${p.company || ''} CLI (${p.cli || p.id})`.trim(),
          tags: ['built-in', 'cli', p.id, (p.company || '').toLowerCase()],
          featured: true,
          flagship: true,
          icon: window.AGENT_ICONS?.[p.id] || '',
          color: p.color || '#14b8a6',
          command: p.cli || p.id,
          args: [],
          configured: Boolean(conn.enabled),
          installed: Boolean(conn.installed),
          verified: Boolean(conn.enabled && ['connected', 'ready'].includes(conn.auth)),
          modelCount: modelCounts.get(p.id) || 0,
        };
      });
      const acpList = acpPresetsState.filter((p) => p.id !== 'custom-acp').map((p) => {
        const cfg = configuredMap.get(p.id);
        return {
          id: p.id,
          kind: 'acp',
          name: cfg?.label || p.label,
          vendor: p.vendor || 'ACP',
          description: p.description || 'ACP v1 stdio coding agent',
          tags: ['acp', p.id, (p.vendor || '').toLowerCase(), (p.command || '').toLowerCase()],
          featured: Boolean(p.featured || cfg),
          flagship: p.id === 'opencode',
          icon: cfg?.icon || p.icon || '',
          color: cfg?.color || p.color || '#14b8a6',
          command: cfg?.command || p.command || '',
          args: cfg?.args || p.args || [],
          argsText: cfg?.argsText || (p.args || []).join(' '),
          installHint: cfg?.installHint || p.installHint || '',
          docsUrl: cfg?.docsUrl || p.docsUrl || '',
          authCommand: p.id === 'opencode' ? ['auth', 'login'] : null,
          configured: Boolean(cfg),
          installed: Boolean(cfg?.installed),
          verified: Boolean(acpProbeState.get(p.id)?.ok),
          modelCount: modelCounts.get(p.id) || 0,
          advanced: {
            command: cfg?.command || p.command || '',
            argsText: cfg?.argsText || (p.args || []).join(' '),
            model: cfg?.model || '',
            mode: cfg?.mode || '',
          },
        };
      });
      return [...builtins, ...acpList];
    }

    function openUnifiedAdvancedForm(entry) {
      const details = $('acpAdvancedDetails');
      if (details) details.open = true;
      if ($('upAdvId')) $('upAdvId').value = entry?.id || '';
      if ($('upAdvLabel')) $('upAdvLabel').value = entry?.name || entry?.label || '';
      if ($('upAdvCmd')) $('upAdvCmd').value = entry?.advanced?.command || entry?.command || '';
      if ($('upAdvArgs')) $('upAdvArgs').value = entry?.advanced?.argsText ?? entry?.argsText ?? (Array.isArray(entry?.args) ? entry.args.join(' ') : '');
      if ($('upAdvModel')) $('upAdvModel').value = entry?.advanced?.model || entry?.model || '';
      if ($('upAdvMode')) $('upAdvMode').value = entry?.advanced?.mode || entry?.mode || '';
      setStatus($('upAdvStatus'), '', '');
      requestAnimationFrame(() => $('upAdvCmd')?.focus());
    }

    function formatAcpQuotaLine(agentId) {
      const q = latestQuotas?.[agentId];
      if (!q || !q.isAcp) return null;
      const parts = [];
      let isUnavailable = false;
      let isLimited = Boolean(q.rateLimited);
      if (q.available && typeof q.remaining === 'number') {
        parts.push(`${Math.round(q.remaining)}% quota left`);
      } else {
        isUnavailable = true;
        parts.push('Quota unavailable');
      }
      if (q.context && Number.isFinite(q.context.used)) {
        const kTok = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : `${Math.max(1, Math.round(n / 1000))}k`);
        parts.push(`${kTok(q.context.used)}${q.context.size ? `/${kTok(q.context.size)}` : ''} ctx`);
      }
      if (q.sessionCost?.formatted) parts.push(q.sessionCost.formatted);
      if (isLimited) parts.push('Rate limited');
      const tip = [
        q.available && typeof q.remaining === 'number'
          ? `Quota: ${Math.round(q.remaining)}% remaining${q.windowLabel ? ` (${q.windowLabel})` : ''}`
          : `Quota unavailable — ${q.reason || 'Quota not reported by provider'}`,
        q.context && Number.isFinite(q.context.used) ? `Context: ${q.context.used.toLocaleString()} tokens${q.context.size ? ` / ${q.context.size.toLocaleString()}` : ''}` : '',
        q.sessionCost?.formatted ? `Session cost: ${q.sessionCost.formatted}` : '',
        isLimited ? `Rate limited: ${q.rateLimitDetail || 'Provider rate limit active'}` : '',
      ].filter(Boolean).join('\n');
      return { text: parts.join(' · '), tip, isUnavailable, isLimited };
    }

    function renderUnifiedProviders() {
      const listEl = $('unifiedProviderList');
      const moreRow = $('unifiedMoreRow');
      const moreBtn = $('unifiedShowAllBtn');
      if (!listEl) return;

      const source = unifiedCatalogState.length ? unifiedCatalogState : fallbackUnifiedCatalog();
      const q = unifiedQuery.trim().toLowerCase();
      const tokens = q ? q.split(/\s+/).filter(Boolean) : [];

      let items = source.filter((entry) => entry.id !== 'custom-acp');
      if (unifiedFilter === 'configured') items = items.filter((e) => e.configured);
      else if (unifiedFilter === 'installed') items = items.filter((e) => e.installed);
      else if (unifiedFilter === 'acp') items = items.filter((e) => e.kind === 'acp');
      else if (!tokens.length) {
        // Default Accounts view shows ACP providers below the built-in CLI cards so built-ins aren't duplicated;
        // searching searches across BOTH built-in CLIs and all 32 ACP presets!
        items = items.filter((e) => e.kind === 'acp');
      }

      if (tokens.length) {
        items = items.filter((e) => {
          const hay = `${e.id} ${e.name} ${e.vendor || ''} ${e.description || ''} ${e.command || ''} ${e.kind} ${(e.tags || []).join(' ')}`.toLowerCase();
          return tokens.every((t) => hay.includes(t));
        });
      }

      // Sort: configured first, then flagship (OpenCode), then installed, then featured
      items = [...items].sort((a, b) => {
        const rank = (e) => (e.configured ? 100 : 0) + (e.flagship ? 40 : 0) + (e.installed ? 20 : 0) + (e.featured ? 10 : 0);
        return rank(b) - rank(a);
      });

      const collapsedLimit = 6;
      const shouldTruncate = !tokens.length && !unifiedShowAll && items.length > collapsedLimit;
      const visible = shouldTruncate ? items.slice(0, collapsedLimit) : items;

      if (moreRow && moreBtn) {
        moreRow.hidden = Boolean(tokens.length) || items.length <= collapsedLimit;
        moreBtn.textContent = unifiedShowAll ? 'Show fewer providers' : `Show all ${items.length} providers`;
      }

      if (!visible.length) {
        const empty = el('p', 'cs-acp-empty');
        empty.textContent = tokens.length
          ? `No providers match "${unifiedQuery.trim()}". Use Advanced below to add a custom ACP agent.`
          : 'No providers in this filter yet.';
        listEl.replaceChildren(empty);
        return;
      }

      listEl.replaceChildren(...visible.map((entry) => {
        const probe = acpProbeState.get(entry.id);
        const verified = Boolean(probe?.ok || entry.verified);
        const row = el('div', `cs-up-row${entry.configured ? ' is-configured' : ''}${entry.flagship ? ' is-flagship' : ''}`);
        row.dataset.providerId = entry.id;
        row.dataset.providerKind = entry.kind;

        const logo = el('span', 'cs-up-logo');
        logo.style.setProperty('--acp-accent', entry.color || '#14b8a6');
        logo.innerHTML = entry.icon ? uniqueAcpSvg(entry.icon) : acpIconFor(entry);

        const main = el('div', 'cs-up-main');
        const top = el('div', 'cs-up-top');
        const name = el('span', 'cs-up-name');
        name.textContent = entry.name;
        top.append(name);

        if (entry.kind === 'builtin') {
          const b = el('span', 'cs-up-badge');
          b.textContent = 'Built-in';
          top.append(b);
        } else if (entry.flagship) {
          const b = el('span', 'cs-up-badge is-flagship');
          b.textContent = 'Recommended';
          top.append(b);
        } else {
          const b = el('span', 'cs-up-badge');
          b.textContent = 'ACP';
          top.append(b);
        }

        const stateTag = el('span', 'cs-up-tag');
        if (probe?.testing) {
          stateTag.textContent = 'Verifying…';
          stateTag.classList.add('is-testing');
        } else if (verified) {
          const ver = probe?.agentInfo?.version ? ` v${String(probe.agentInfo.version).replace(/^v/i, '')}` : '';
          stateTag.textContent = `Connected${ver}`;
          stateTag.classList.add('is-ok');
        } else if (probe && probe.ok === false) {
          stateTag.textContent = probe.commandFound === false ? 'Not on PATH' : 'Verify failed';
          stateTag.classList.add('is-err');
          if (probe.error) stateTag.title = probe.error;
        } else if (entry.configured && entry.installed) {
          stateTag.textContent = entry.authState === 'ready' ? 'Ready' : 'Configured';
          stateTag.classList.add('is-installed');
        } else if (entry.installed) {
          stateTag.textContent = 'Installed';
          stateTag.classList.add('is-installed');
          if (entry.resolvedPath) stateTag.title = entry.resolvedPath;
        } else {
          stateTag.textContent = 'Not installed';
          stateTag.classList.add('is-missing');
          if (entry.installHint) stateTag.title = `Install: ${entry.installHint}`;
        }
        top.append(stateTag);

        const fetchedCount = (status.fetched || []).filter((m) => m.agent === entry.id).length || entry.modelCount || 0;
        if (entry.configured && fetchedCount > 0) {
          const mc = el('span', 'cs-up-models');
          mc.textContent = `${fetchedCount} model${fetchedCount === 1 ? '' : 's'}`;
          top.append(mc);
        }

        const desc = el('div', 'cs-up-desc');
        desc.textContent = entry.description || `${entry.vendor || 'ACP'} coding agent`;

        const meta = el('div', 'cs-up-meta');
        if (entry.vendor) {
          const v = el('span', 'cs-up-meta-item');
          v.textContent = entry.vendor;
          meta.append(v);
        }
        const quotaInfo = entry.kind === 'acp' && entry.configured ? formatAcpQuotaLine(entry.id) : null;
        if (quotaInfo) {
          const qSpan = el('span', `cs-up-quota${quotaInfo.isUnavailable ? ' is-unavailable' : ''}${quotaInfo.isLimited ? ' is-limited' : ''}`);
          qSpan.textContent = quotaInfo.text;
          qSpan.title = quotaInfo.tip;
          meta.append(qSpan);
        } else if (entry.kind === 'acp' && entry.configured) {
          const qSpan = el('span', 'cs-up-quota is-unavailable');
          qSpan.textContent = 'Quota unavailable';
          qSpan.title = 'Quota not reported by provider';
          meta.append(qSpan);
        }
        if (probe && probe.ok === false && probe.error) {
          const err = el('span', 'cs-acp-probe-err');
          err.textContent = probe.error;
          meta.append(err);
        }
        main.append(top, desc, meta);

        const actions = el('div', 'cs-actions');
        if (entry.kind === 'builtin') {
          const jumpBtn = el('button', 'cs-btn is-small is-quiet');
          jumpBtn.type = 'button';
          jumpBtn.textContent = entry.configured ? 'Manage above' : 'Connect';
          jumpBtn.addEventListener('click', () => {
            if (!entry.configured) vscode.postMessage({ type: 'connectCli', agent: entry.id });
            inspectProvider(entry.id);
            inspector.scrollIntoView({ block: 'nearest' });
          });
          actions.append(jumpBtn);
        } else if (!entry.installed && !entry.configured) {
          const instBtn = el('button', 'cs-btn is-small');
          instBtn.type = 'button';
          instBtn.textContent = 'Install';
          instBtn.title = entry.installHint || `Install ${entry.name}`;
          instBtn.addEventListener('click', () => vscode.postMessage({
            type: 'installAcpAgent',
            id: entry.id,
            label: entry.name,
            installHint: entry.installHint,
            docsUrl: entry.docsUrl,
          }));
          const advBtn = el('button', 'cs-btn is-small is-quiet');
          advBtn.type = 'button';
          advBtn.textContent = 'Custom…';
          advBtn.addEventListener('click', () => openUnifiedAdvancedForm(entry));
          actions.append(instBtn, advBtn);
        } else if (!entry.configured) {
          const addBtn = el('button', 'cs-btn is-small is-primary');
          addBtn.type = 'button';
          addBtn.textContent = 'Add & verify';
          addBtn.addEventListener('click', () => {
            acpProbeState.set(entry.id, { testing: true });
            renderUnifiedProviders();
            vscode.postMessage({
              type: 'quickAddAcpAgent',
              id: entry.id,
              label: entry.name,
              command: entry.command,
              args: entry.args,
              color: entry.color,
            });
          });
          actions.append(addBtn);
        } else {
          if (entry.authCommand?.length) {
            const signBtn = el('button', 'cs-btn is-small is-quiet');
            signBtn.type = 'button';
            signBtn.textContent = 'Sign in';
            signBtn.title = entry.authHint || entry.authLabel || 'Sign in';
            signBtn.addEventListener('click', () => vscode.postMessage({ type: 'signInAcpAgent', id: entry.id }));
            actions.append(signBtn);
          }
          const verifyBtn = el('button', 'cs-btn is-small is-quiet');
          verifyBtn.type = 'button';
          verifyBtn.textContent = probe?.testing ? 'Verifying…' : 'Verify';
          verifyBtn.disabled = Boolean(probe?.testing);
          verifyBtn.title = 'Verify ACP handshake & discover models';
          verifyBtn.addEventListener('click', () => triggerAcpProbe({ id: entry.id, command: entry.command, args: entry.argsText || entry.args }));

          const modelsBtn = el('button', 'cs-btn is-small is-quiet');
          modelsBtn.type = 'button';
          modelsBtn.textContent = 'Models';
          modelsBtn.title = `Choose ${entry.name} models`;
          modelsBtn.addEventListener('click', () => {
            company = entry.id;
            showTab('models');
            renderAvailable();
          });

          const rmBtn = el('button', 'cs-btn is-small is-quiet');
          rmBtn.type = 'button';
          rmBtn.textContent = 'Remove';
          rmBtn.addEventListener('click', () => {
            acpProbeState.delete(entry.id);
            vscode.postMessage({ type: 'deleteAcpAgent', id: entry.id });
          });
          actions.append(verifyBtn, modelsBtn, rmBtn);
        }

        row.append(logo, main, actions);
        return row;
      }));
    }

    $('unifiedProviderSearch')?.addEventListener('input', (event) => {
      unifiedQuery = event.target.value || '';
      renderUnifiedProviders();
    });
    $('unifiedProviderFilters')?.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-up-filter]');
      if (!btn) return;
      unifiedFilter = btn.dataset.upFilter || 'all';
      $('unifiedProviderFilters').querySelectorAll('[data-up-filter]').forEach((b) => {
        b.setAttribute('aria-pressed', String(b === btn));
      });
      renderUnifiedProviders();
    });
    $('unifiedShowAllBtn')?.addEventListener('click', () => {
      unifiedShowAll = !unifiedShowAll;
      renderUnifiedProviders();
    });
    $('unifiedDetectBtn')?.addEventListener('click', () => {
      vscode.postMessage({ type: 'detectAcpProviders' });
    });
    $('upAdvTestBtn')?.addEventListener('click', () => {
      const id = ($('upAdvId')?.value || '').trim().toLowerCase() || 'acp';
      const command = ($('upAdvCmd')?.value || '').trim();
      const args = ($('upAdvArgs')?.value || '').trim();
      if (!command) {
        setStatus($('upAdvStatus'), 'Enter a CLI command to verify.', 'error');
        $('upAdvCmd')?.focus();
        return;
      }
      setStatus($('upAdvStatus'), 'Verifying ACP v1 handshake…', '');
      triggerAcpProbe({ id, command, args });
    });
    $('unifiedAcpAdvForm')?.addEventListener('submit', (event) => {
      event.preventDefault();
      const id = ($('upAdvId')?.value || '').trim().toLowerCase();
      const label = ($('upAdvLabel')?.value || '').trim();
      const command = ($('upAdvCmd')?.value || '').trim();
      const args = ($('upAdvArgs')?.value || '').trim();
      const model = ($('upAdvModel')?.value || '').trim();
      const mode = ($('upAdvMode')?.value || '').trim();
      if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(id)) {
        setStatus($('upAdvStatus'), 'Agent ID must be lowercase letters, digits, or hyphens.', 'error');
        $('upAdvId')?.focus();
        return;
      }
      if (!command) {
        setStatus($('upAdvStatus'), 'Enter the CLI command to launch this ACP agent.', 'error');
        $('upAdvCmd')?.focus();
        return;
      }
      setStatus($('upAdvStatus'), 'Saving…', '');
      vscode.postMessage({ type: 'saveAcpAgent', id, label, command, args, model, mode });
    });

    function quotas(next) {
      latestQuotas = next || {};
      renderUnifiedProviders();
    }

    function acpAgents(payload: Record<string, any> = {}) {
      if (Array.isArray(payload.agents)) acpAgentsState = payload.agents;
      if (Array.isArray(payload.presets) && payload.presets.length) acpPresetsState = payload.presets;
      if (Array.isArray(payload.catalog)) unifiedCatalogState = payload.catalog;
      deferPaneRender('models', 'acpAgents', renderAcpAgents);
      renderUnifiedProviders();
      renderAvailable();
      if (payload.error) {
        if ($('acpForm')?.hidden) $('acpForm').hidden = false;
        setStatus($('acpStatus'), payload.error, 'error');
        setStatus($('upAdvStatus'), payload.error, 'error');
      } else if (payload.savedId) {
        closeAcpForm();
        setStatus($('upAdvStatus'), `Saved ${payload.savedId}.`, 'ok');
      }
    }

    function acpProbeResult(payload: Record<string, any> = {}) {
      const id = String(payload.id || '').trim().toLowerCase();
      if (id) acpProbeState.set(id, { testing: false, ...payload });
      deferPaneRender('models', 'acpAgents', renderAcpAgents);
      renderUnifiedProviders();
      const advId = ($('upAdvId')?.value || '').trim().toLowerCase();
      if (advId && (!id || advId === id)) {
        if (payload.ok) {
          const who = payload.agentInfo?.name || id || 'Agent';
          const ver = payload.agentInfo?.version ? ` v${String(payload.agentInfo.version).replace(/^v/i, '')}` : '';
          const ms = Number.isFinite(payload.latencyMs) ? ` (${payload.latencyMs}ms)` : '';
          setStatus($('upAdvStatus'), `Connected to ${who}${ver}${ms}`, 'ok');
        } else {
          setStatus($('upAdvStatus'), payload.error || 'ACP handshake failed.', 'error');
        }
      }
      const form = $('acpForm');
      if (form && !form.hidden) {
        const formId = ($('acpIdInput')?.value || '').trim().toLowerCase();
        if (!id || formId === id) {
          if (payload.ok) {
            const who = payload.agentInfo?.name || id || 'Agent';
            const ver = payload.agentInfo?.version ? ` v${String(payload.agentInfo.version).replace(/^v/i, '')}` : '';
            const ms = Number.isFinite(payload.latencyMs) ? ` (${payload.latencyMs}ms)` : '';
            setStatus($('acpStatus'), `Connected to ${who}${ver}${ms}`, 'ok');
          } else {
            setStatus($('acpStatus'), payload.error || 'ACP handshake failed.', 'error');
          }
        }
      }
    }

    $('acpSearch')?.addEventListener('input', (event) => {
      acpFilterText = event.target.value || '';
      deferPaneRender('models', 'acpAgents', renderAcpAgents);
    });
    $('acpAddBtn')?.addEventListener('click', () => openAcpForm({ id: '', label: '', command: '', args: ['acp'] }, { isEdit: false }));
    $('acpCancelBtn')?.addEventListener('click', () => closeAcpForm());
    $('acpTestFormBtn')?.addEventListener('click', () => {
      const id = ($('acpIdInput')?.value || '').trim().toLowerCase() || 'acp';
      const command = ($('acpCmdInput')?.value || '').trim();
      const args = ($('acpArgsInput')?.value || '').trim();
      if (!command) {
        setStatus($('acpStatus'), 'Enter the CLI command to test.', 'error');
        $('acpCmdInput')?.focus();
        return;
      }
      setStatus($('acpStatus'), 'Running ACP v1 initialize handshake…', '');
      triggerAcpProbe({ id, command, args });
    });
    $('acpForm')?.addEventListener('submit', (event) => {
      event.preventDefault();
      const id = ($('acpIdInput')?.value || '').trim().toLowerCase();
      const label = ($('acpLabelInput')?.value || '').trim();
      const command = ($('acpCmdInput')?.value || '').trim();
      const args = ($('acpArgsInput')?.value || '').trim();
      const model = ($('acpModelInput')?.value || '').trim();
      const mode = ($('acpModeInput')?.value || '').trim();
      if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(id)) {
        setStatus($('acpStatus'), 'Agent ID must be lowercase letters, digits, or hyphens.', 'error');
        $('acpIdInput')?.focus();
        return;
      }
      if (!command) {
        setStatus($('acpStatus'), 'Enter the CLI command to launch this ACP agent.', 'error');
        $('acpCmdInput')?.focus();
        return;
      }
      setStatus($('acpStatus'), 'Saving…', '');
      vscode.postMessage({
        type: 'saveAcpAgent',
        id,
        previousId: acpEditingId,
        label,
        command,
        args,
        model,
        mode,
        ...(acpEditingColor ? { color: acpEditingColor } : {}),
      });
    });
    deferPaneRender('models', 'acpAgents', renderAcpAgents);

    function cliConnections(next) {
      // A sign-in started outside Settings must reveal the code field as soon as it arrives.
      const waiting = PROVIDERS.find(agent => next.providers?.[agent]?.login?.stage === 'waiting'
        && connections?.providers?.[agent]?.login?.stage !== 'waiting');
      if (waiting) inspectedAgent = waiting;
      connections = next;
      syncCheckButton();
      $('connectAllClis').disabled = next.checking;
      const readyCount = PROVIDERS.filter((agent) => next.providers?.[agent]?.enabled && connectionDetails(next.providers[agent]).ready).length;
      setTabMeta('tabMetaAccounts', readyCount ? `${readyCount} CLI${readyCount === 1 ? '' : 's'}` : '');
      renderProviders();
      if (apiUi.focus) requestAnimationFrame(() => { const input = $('providers').querySelector(`.cs-apikeys-add [data-field="${apiUi.focus}"]`); if (input && document.activeElement !== input) input.focus({ preventScroll: true }); });
    }
    function geminiApiKeyError(text) { apiUi.error = text || ''; renderProviders(); }
    function geminiApiKeyRefreshed(message = {}) { settleApiRefresh(message); }
    $('connectAllClis').addEventListener('click', () => vscode.postMessage({ type: 'connectAllClis' }));
    $('checkCliConnections').addEventListener('click', () => vscode.postMessage({ type: 'checkCliConnections' }));

    const devPaneEl = stage.querySelector('[data-pane="developer"]');
    const useDevIsland = Boolean(devPaneEl && window.ClankerUi?.settingsDeveloper?.mount);
    let devIslandMounted = false;
    let pendingDevFlags: { flagUnrenderedEvents: boolean; formattingLog: boolean; experimentalFreeformUi: boolean } | null = null;
    let pendingDevSettingsFileResult: any = null;
    let pendingDevRepairResult: any = null;
    const ensureDevIsland = () => {
      if (!useDevIsland || devIslandMounted) return;
      devIslandMounted = true;
      let devFlagOn = false;
      let devFreeformOn = false;
      const syncDevTabMeta = () => setTabMeta('tabMetaDeveloper', [devFreeformOn ? 'Freeform UI' : '', devFlagOn ? 'Flagging on' : ''].filter(Boolean).join(' · '));
      window.ClankerUi.settingsDeveloper.mount(devPaneEl, {
        postMessage: (msg) => vscode.postMessage(msg),
        onFlagUnrenderedChange: (enabled) => { devFlagOn = enabled; syncDevTabMeta(); },
        onFreeformUiChange: (enabled) => { devFreeformOn = enabled; (window as any).CLANKER_FREEFORM_UI = enabled; syncDevTabMeta(); },
        resetIconHtml: ICON.reset,
        trashIconHtml: ICON.trash,
      });
      if (pendingDevFlags) {
        window.ClankerUi.settingsDeveloper.setFlags(pendingDevFlags);
        pendingDevFlags = null;
      }
      if (pendingDevSettingsFileResult) {
        window.ClankerUi.settingsDeveloper.setSettingsFileResult(pendingDevSettingsFileResult);
        pendingDevSettingsFileResult = null;
      }
      if (pendingDevRepairResult) {
        window.ClankerUi.settingsDeveloper.setRepairResult(pendingDevRepairResult);
        pendingDevRepairResult = null;
      }
    };
    if (useDevIsland) deferPaneRender('developer', 'mountIsland', ensureDevIsland);

    function fleet({ models = [], clis = {}, services = {}, pinged = false }: { models?: any[]; clis?: Record<string, any>; services?: Record<string, any>; pinged?: boolean }) {
      routing(services.routing);
      if (services.localTextModel !== undefined && services.localTextModel !== activeLocalModel) {
        activeLocalModel = services.localTextModel;
        if (!localModelPending) localSelect.value = activeLocalModel;
        $('localModelsLabel').textContent = activeLocalModel ? `${activeLocalModel} · Local text active` : 'Use Ollama for text and Whisper for dictation';
      }
      if (services.groqTextModel) hostedSelect.value = services.groqTextModel;
      localSpeech(voiceState);
      const currentPermMode = services.permissionMode || 'fullAccess';
      lastFleet = { models, clis, pinged, permission: currentPermMode };
      renderProviders();

      const tg = services.telegram || {};
      const configured = typeof tg === 'boolean' ? tg : tg.configured;
      if (configured) {
        setTag($('telegramTag'), 'ok', 'Connected');
        $('telegramDesc').textContent = `Chat ${tg.maskedChatId || 'linked'} · ${tg.mode === 'webhook' ? 'live webhook' : 'long-polling'}`;
        $('configureTelegram').textContent = 'Edit';
        $('configureTelegram').classList.remove('is-primary');
      } else {
        setTag($('telegramTag'), '', 'Off');
        $('telegramDesc').textContent = 'Approve tasks and get alerts on your phone.';
        $('configureTelegram').textContent = 'Set up';
        $('configureTelegram').classList.add('is-primary');
      }
      $('testTelegram').hidden = !configured;
      $('disconnectTelegram').hidden = !configured;

      const tn = typeof services.tunnel === 'string' ? { status: services.tunnel, url: services.tunnelUrl } : (services.tunnel || {});
      const live = tn.status === 'live';
      const connecting = tn.status === 'connecting';
      setTag($('tunnelTag'), live ? 'ok' : connecting ? 'warn' : '', live ? 'Live' : connecting ? 'Connecting' : 'Off');
      $('tunnelDesc').textContent = live ? tn.url : 'Live webhooks without port forwarding.';
      $('toggleTunnel').textContent = live ? 'Stop tunnel' : connecting ? 'Connecting…' : 'Start tunnel';
      $('toggleTunnel').classList.toggle('is-primary', !live);
      $('toggleTunnel').disabled = connecting;
      setTabMeta('tabMetaRemote', configured || live ? (live ? 'Tunnel live' : 'Connected') : 'Off');
      $('completionSound').setAttribute('aria-checked', String(services.completionSound !== false));
      $('droidSounds').setAttribute('aria-checked', String(services.droidSounds === true));
      syncMediaVolumeSetting(services.mediaVolume ?? window.CLANKER_VOLUME ?? 100);
      if (services.voice) voice(services.voice);
      updateSoundTabMeta();
      $('syncSettings').setAttribute('aria-checked', String(services.syncSettings !== false));
      applySyncCategories(services.syncCategories, services.syncSettings !== false);
      $('autoSyncCleanWip').setAttribute('aria-checked', String(services.autoSyncCleanWip !== false));
      $('syncUsageHistory').setAttribute('aria-checked', String(services.syncUsageHistory !== false));
      if (typeof services.syncChatsThrough === 'string') {
        lastSyncThrough = services.syncChatsThrough;
        updateSyncTabMeta();
      }
      setTabMeta('tabMetaChats', services.chatFolders === false ? 'Folders off' : '');
      setTabMeta('tabMetaUsage', resetCreditsCount ? `${resetCreditsCount} reset${resetCreditsCount === 1 ? '' : 's'}` : (services.autoContinueOnLimit !== false ? 'Auto-continue' : 'Manual'));
      const devMetaParts = [
        services.experimentalFreeformUi === true ? 'Freeform UI' : '',
        services.flagUnrenderedEvents === true ? 'Flagging on' : '',
      ].filter(Boolean);
      setTabMeta('tabMetaDeveloper', devMetaParts.join(' · '));
      (window as any).CLANKER_FREEFORM_UI = services.experimentalFreeformUi === true;

      $('statusBar').setAttribute('aria-checked', String(Boolean(services.statusBar)));
      $('autoContinueOnLimit').setAttribute('aria-checked', String(services.autoContinueOnLimit !== false));
      for (const [key] of EDITOR_OPTIONS) $(key).setAttribute('aria-checked', String(services[key] === true));
      $('autoUpdateClis').setAttribute('aria-checked', String(services.autoUpdateClis === true));
      $('autoUpdateApps').setAttribute('aria-checked', String(services.autoUpdateApps === true));
      $('cliTelemetry').setAttribute('aria-checked', String(services.cliTelemetry !== false));
      $('confirmExternalLinks').setAttribute('aria-checked', String(services.confirmExternalLinks === true));
      syncAutoCompactThreshold(services.autoCompactThresholdPercent ?? 90);
      $('resetNotifications').setAttribute('aria-checked', String(services.resetNotifications !== false));
      showChatIconMode(services.workContextIcons === true);
      $('chatFolders').setAttribute('aria-checked', String(services.chatFolders !== false));
      $('openFailedToolCards').setAttribute('aria-checked', String(services.openFailedToolCards === true));
      $('suggestActiveFile').setAttribute('aria-checked', String(services.suggestActiveFile !== false));
      $('linkIcons').setAttribute('aria-checked', String(services.linkIcons !== false));
      if (useDevIsland) {
        const nextFlags = {
          flagUnrenderedEvents: services.flagUnrenderedEvents === true,
          formattingLog: services.formattingLog === true,
          experimentalFreeformUi: services.experimentalFreeformUi === true,
        };
        if (devIslandMounted) window.ClankerUi.settingsDeveloper.setFlags(nextFlags);
        else pendingDevFlags = nextFlags;
      } else {
        $('flagUnrenderedEvents').setAttribute('aria-checked', String(services.flagUnrenderedEvents === true));
        $('formattingLog').setAttribute('aria-checked', String(services.formattingLog === true));
        $('experimentalFreeformUi')?.setAttribute('aria-checked', String(services.experimentalFreeformUi === true));
      }
      renderSystemPrompt(services.systemPrompt);
      renderPromptInjections(services.promptInjections, services.systemPrompt);
      renderFormattingPrompt(services.formattingPrompt);
      syncDetailSetting(services.detailLevel ?? window.DETAIL_LEVEL ?? 2);
      $('railProjectFolders').setAttribute('aria-checked', String((services.rail ?? window.RAIL_LIMITS)?.projectFolders !== false));
      if (services.rail) for (const [key, value] of [['railProjects', services.rail.projects], ['railChats', services.rail.chats]]) setRailSelect($(key), value);
      renderWarmup(services.sessionWarmup);
      renderCloudWarmup(services.cloudWarmup);
      renderLoops(services.compliance);
      renderPolicyHook(services.policyHook);
      const currentFormat = services.timeFormat || '24h';
      for (const pill of formatPills) pill.classList.toggle('active', pill.dataset.format === currentFormat);
      renderStatusWordingUi(services.statusWording || 'expressive');
      syncCtrlEnterSetting(services.ctrlEnterBehavior || window.CTRL_ENTER_BEHAVIOR || 'steer');
      for (const pill of namesPills) {
        const selected = pill.dataset.names === (services.chatNames || 'groq');
        pill.classList.toggle('active', selected);
        pill.setAttribute('aria-pressed', String(selected));
      }
      showCadUpAxis(services.cadUpAxis || window.CAD_UP_AXIS || 'z');
      showCadAutoOrient(services.cadAutoOrient ?? window.CAD_AUTO_ORIENT);
      if (Array.isArray(services.cadDetectedPrograms)) window.CAD_DETECTED_PROGRAMS = services.cadDetectedPrograms;
      renderCadProgramOrientations(services.cadProgramOrientations || window.CAD_PROGRAM_ORIENTATIONS || {});
      for (const pill of ringPills) pill.classList.toggle('active', pill.dataset.ring === (services.antigravityRing || 'split'));
      for (const pill of permissionPills) pill.classList.toggle('active', pill.dataset.mode === currentPermMode);
      renderPermissionSupport(currentPermMode);

      $('pingClis').disabled = false;
      pingLabel.textContent = 'Check CLIs';
    }

    $('pingClis').addEventListener('click', () => { $('pingClis').disabled = true; pingLabel.textContent = 'Checking…'; vscode.postMessage({ type: 'pingClis' }); });
    $('openLogs').addEventListener('click', () => {
      if (onOpenLogs) onOpenLogs();
      else vscode.postMessage({ type: 'openLogs' });
    });
    $('openSetupGuide').addEventListener('click', () => {
      if (onOpenSetupGuide) onOpenSetupGuide();
      else vscode.postMessage({ type: 'openSetupGuide' });
    });
    $('refreshModels').addEventListener('click', () => vscode.postMessage({ type: 'refreshModels' }));
    $('modelSettings').addEventListener('click', () => vscode.postMessage({ type: 'openModelSettings' }));
    $('resetCache').addEventListener('click', () => vscode.postMessage({ type: 'resetCliCache' }));
    $('configureTelegram').addEventListener('click', () => vscode.postMessage({ type: 'configureTelegram' }));
    $('testTelegram').addEventListener('click', () => vscode.postMessage({ type: 'testTelegram' }));
    $('disconnectTelegram').addEventListener('click', () => vscode.postMessage({ type: 'disconnectTelegram' }));
    $('toggleTunnel').addEventListener('click', () => vscode.postMessage({ type: $('toggleTunnel').textContent.startsWith('Stop') ? 'stopTunnel' : 'startTunnel' }));
    const effectsSwitch = $('reducedEffects');
    const syncEffects = () => effectsSwitch.setAttribute('aria-checked', String((window.ClankerEffects?.enabled() ?? false)));
    syncEffects();
    document.addEventListener('clanker-effects', syncEffects);
    effectsSwitch.addEventListener('click', () => {
      vscode.postMessage({ type: 'setReducedEffects', enabled: !(window.ClankerEffects?.enabled() ?? false) });
    });
    const initialWording = normalizeWordingMode(window.STATUS_WORDING);
    renderStatusWordingUi(initialWording);
    const commitStatusWording = (mode) => {
      const clean = normalizeWordingMode(mode);
      renderStatusWordingUi(clean);
      vscode.postMessage({ type: 'setStatusWording', mode: clean });
    };
    statusWordingRange.addEventListener('input', () => {
      commitStatusWording(STATUS_WORDING_MODES[Number(statusWordingRange.value)] || 'expressive');
    });
    for (const stopBtn of statusWordingStops) {
      stopBtn.addEventListener('click', () => commitStatusWording(stopBtn.dataset.statusWording));
    }
    for (const pill of formatPills) {
      pill.addEventListener('click', () => {
        for (const p of formatPills) p.classList.remove('active');
        pill.classList.add('active');
        vscode.postMessage({ type: 'setTimeFormat', format: pill.dataset.format });
      });
    }
    for (const pill of namesPills) {
      pill.addEventListener('click', () => {
        for (const p of namesPills) {
          p.classList.toggle('active', p === pill);
          p.setAttribute('aria-pressed', String(p === pill));
        }
        vscode.postMessage({ type: 'setChatNames', value: pill.dataset.names });
      });
    }
    for (const pill of cadUpPills) {
      pill.addEventListener('click', () => {
        const axis = pill.dataset.axis;
        showCadUpAxis(axis);
        window.CAD_UP_AXIS = axis;
        window.cadViewer?.setDefaultUpAxis?.(axis);
        vscode.postMessage({ type: 'setCadUpAxis', axis });
      });
    }
    window.addEventListener('cad-up-axis-changed', (ev) => showCadUpAxis(ev.detail?.axis));
    cadAutoOrientBtn?.addEventListener('click', () => {
      const enabled = cadAutoOrientBtn.getAttribute('aria-checked') !== 'true';
      showCadAutoOrient(enabled);
      window.CAD_AUTO_ORIENT = enabled;
      window.cadViewer?.setAutoOrient?.(enabled);
      vscode.postMessage({ type: 'setCadAutoOrient', enabled });
    });
    window.addEventListener('cad-auto-orient-changed', (ev) => showCadAutoOrient(ev.detail?.enabled));
    window.addEventListener('cad-program-orientations-changed', (ev) => renderCadProgramOrientations(ev.detail?.orientations));
    for (const btn of cadProgAddAxisBtns) {
      btn.addEventListener('click', () => setCadProgAddAxis(btn.dataset.axis || 'z'));
    }
    cadProgAddSelect?.addEventListener('change', () => {
      const id = cadProgAddSelect.value;
      if (!id) return;
      const saved = (window.CAD_PROGRAM_ORIENTATIONS || {})[id];
      const std = getCadProgramById(id);
      setCadProgAddAxis(saved?.upAxis || std?.defaultUpAxis || 'z');
    });
    cadProgAddBtn?.addEventListener('click', () => {
      const id = cadProgAddSelect?.value || '';
      if (!id) return;
      const opt = cadProgAddSelect.options[cadProgAddSelect.selectedIndex];
      const std = getCadProgramById(id);
      const label = opt?.dataset?.label || std?.label || opt?.textContent || id;
      saveCadProgramOverride(id, label, cadProgAddAxis);
      cadProgAddSelect.value = '';
    });
    for (const pill of ringPills) {
      pill.addEventListener('click', () => {
        for (const p of ringPills) p.classList.remove('active');
        pill.classList.add('active');
        vscode.postMessage({ type: 'setAntigravityRing', value: pill.dataset.ring });
      });
    }
    for (const pill of permissionPills) {
      pill.addEventListener('click', () => {
        for (const p of permissionPills) p.classList.remove('active');
        pill.classList.add('active');
        renderPermissionSupport(pill.dataset.mode);
        vscode.postMessage({ type: 'setPermissionMode', mode: pill.dataset.mode });
      });
    }
    $('statusBar').addEventListener('click', () => {
      const on = $('statusBar').getAttribute('aria-checked') !== 'true';
      $('statusBar').setAttribute('aria-checked', String(on));
      vscode.postMessage({ type: 'setStatusBar', enabled: on });
    });
    $('autoSkillMatch').addEventListener('click', () => {
      const enabled = $('autoSkillMatch').getAttribute('aria-checked') !== 'true';
      $('autoSkillMatch').setAttribute('aria-checked', String(enabled));
      if (skillsData) skillsData.autoSkillMatch = enabled;
      vscode.postMessage({ type: 'setAutoSkillMatch', enabled });
    });
    $('showSkillNames').addEventListener('click', () => {
      const enabled = $('showSkillNames').getAttribute('aria-checked') !== 'true';
      $('showSkillNames').setAttribute('aria-checked', String(enabled));
      vscode.postMessage({ type: 'setComposerLayout', layout: { showSkillNames: enabled } });
    });
    $('autoContinueOnLimit').addEventListener('click', () => {
      const enabled = $('autoContinueOnLimit').getAttribute('aria-checked') !== 'true';
      $('autoContinueOnLimit').setAttribute('aria-checked', String(enabled));
      setTabMeta('tabMetaUsage', resetCreditsCount ? `${resetCreditsCount} reset${resetCreditsCount === 1 ? '' : 's'}` : (enabled ? 'Auto-continue' : 'Manual'));
      vscode.postMessage({ type: 'setAutoContinueOnLimit', enabled });
    });
    for (const [key, type] of EDITOR_OPTIONS) bindOption($(key), type, vscode);
    $('autoUpdateClis').addEventListener('click', () => {
      const enabled = $('autoUpdateClis').getAttribute('aria-checked') !== 'true';
      $('autoUpdateClis').setAttribute('aria-checked', String(enabled));
      vscode.postMessage({ type: 'setAutoUpdateClis', enabled });
    });
    $('autoUpdateApps').addEventListener('click', () => {
      const enabled = $('autoUpdateApps').getAttribute('aria-checked') !== 'true';
      $('autoUpdateApps').setAttribute('aria-checked', String(enabled));
      vscode.postMessage({ type: 'setAutoUpdateApps', enabled });
    });
    $('openAgyConfig').addEventListener('click', () => vscode.postMessage({ type: 'openAgyConfig' }));
    $('cliTelemetry').addEventListener('click', () => {
      const enabled = $('cliTelemetry').getAttribute('aria-checked') !== 'true';
      $('cliTelemetry').setAttribute('aria-checked', String(enabled));
      vscode.postMessage({ type: 'setCliTelemetry', enabled });
    });
    $('confirmExternalLinks').addEventListener('click', () => {
      const enabled = $('confirmExternalLinks').getAttribute('aria-checked') !== 'true';
      $('confirmExternalLinks').setAttribute('aria-checked', String(enabled));
      vscode.postMessage({ type: 'setConfirmExternalLinks', enabled });
    });
    const mediaVolInput = $('mediaVolume');
    const mediaVolOut = $('mediaVolumeOut');
    let lastSyncThrough = '';
    function updateSoundTabMeta() {
      const vol = Number(mediaVolInput?.value ?? window.CLANKER_VOLUME ?? 100);
      const anyOn = $('completionSound')?.getAttribute('aria-checked') !== 'false'
        || $('droidSounds')?.getAttribute('aria-checked') === 'true'
        || $('soundVoiceSounds')?.getAttribute('aria-checked') !== 'false';
      setTabMeta('tabMetaSound', vol <= 0 || !anyOn ? 'Muted' : `${Math.round(vol)}%`);
    }
    function auditionSound(kind) {
      const vol = Math.max(0, Math.min(100, Number(mediaVolInput?.value ?? window.CLANKER_VOLUME ?? 100)));
      if (vol <= 0) return;
      if (kind === 'droid' && typeof window.playDroid === 'function') { window.playDroid('done'); return; }
      if (kind === 'voice' && typeof window.playMicCue === 'function') { window.playMicCue('start'); return; }
      try {
        const ctx = new AudioContext();
        const now = ctx.currentTime;
        const notes = kind === 'droid'
          ? [[900, 1300, 0, 0.09, 'triangle', 0.07], [1200, 1800, 0.1, 0.09, 'triangle', 0.07], [1700, 2400, 0.2, 0.16, 'triangle', 0.07]]
          : [[660, 660, 0, 0.08, 'sine', 0.12], [990, 990, 0.09, 0.11, 'sine', 0.12]];
        for (const [from, to, start, len, type, peak] of notes) {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = type as OscillatorType;
          osc.frequency.setValueAtTime(from as number, now + (start as number));
          if (to !== from) osc.frequency.exponentialRampToValueAtTime(to as number, now + (start as number) + (len as number));
          gain.gain.setValueAtTime(0.0001, now + (start as number));
          gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, (peak as number) * (vol / 100)), now + (start as number) + 0.012);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + (start as number) + (len as number));
          osc.connect(gain).connect(ctx.destination);
          osc.start(now + (start as number));
          osc.stop(now + (start as number) + (len as number) + 0.02);
        }
        setTimeout(() => void ctx.close().catch(() => {}), 550);
      } catch { /* no audio device */ }
    }
    $('completionSound').addEventListener('click', () => {
      const enabled = $('completionSound').getAttribute('aria-checked') !== 'true';
      $('completionSound').setAttribute('aria-checked', String(enabled));
      updateSoundTabMeta();
      vscode.postMessage({ type: 'setCompletionSound', enabled });
    });
    $('droidSounds').addEventListener('click', () => {
      const enabled = $('droidSounds').getAttribute('aria-checked') !== 'true';
      $('droidSounds').setAttribute('aria-checked', String(enabled));
      updateSoundTabMeta();
      vscode.postMessage({ type: 'setDroidSounds', enabled });
      if (enabled) auditionSound('droid');
    });
    $('testDroidSound').addEventListener('click', () => auditionSound('droid'));
    $('testVoiceSound').addEventListener('click', () => auditionSound('voice'));
    $('soundVoiceSounds').addEventListener('click', () => {
      const on = $('soundVoiceSounds').getAttribute('aria-checked') !== 'true';
      $('soundVoiceSounds').setAttribute('aria-checked', String(on));
      $('voiceSounds').setAttribute('aria-checked', String(on));
      updateSoundTabMeta();
      vscode.postMessage({ type: 'setVoiceSounds', enabled: on });
    });
    $('soundPauseMedia').addEventListener('click', () => {
      const on = $('soundPauseMedia').getAttribute('aria-checked') !== 'true';
      $('soundPauseMedia').setAttribute('aria-checked', String(on));
      $('voicePauseMedia').setAttribute('aria-checked', String(on));
      voiceState = { ...voiceState, pauseMedia: on };
      vscode.postMessage({ type: 'setVoicePauseMedia', enabled: on });
    });
    const SYNC_CAT_PAIRS: [string, string, string][] = [
      ['preferences', 'syncCatPreferences', 'syncCatRowPreferences'],
      ['projects', 'syncCatProjects', 'syncCatRowProjects'],
      ['composer', 'syncCatComposer', 'syncCatRowComposer'],
      ['voiceAndRefs', 'syncCatVoiceAndRefs', 'syncCatRowVoiceAndRefs'],
    ];
    function applySyncCategories(cats, masterOn) {
      const src = (cats && typeof cats === 'object') ? cats : {};
      for (const [cat, swRole, rowRole] of SYNC_CAT_PAIRS) {
        const sw = $(swRole);
        const row = $(rowRole);
        if (sw) {
          sw.setAttribute('aria-checked', String(src[cat] !== false));
          sw.disabled = !masterOn;
        }
        if (row) row.classList.toggle('is-muted', !masterOn);
      }
    }
    $('syncSettings').addEventListener('click', () => {
      const enabled = $('syncSettings').getAttribute('aria-checked') !== 'true';
      $('syncSettings').setAttribute('aria-checked', String(enabled));
      const cur: Record<string, boolean> = {};
      for (const [cat, swRole] of SYNC_CAT_PAIRS) cur[cat] = $(swRole)?.getAttribute('aria-checked') !== 'false';
      applySyncCategories(cur, enabled);
      vscode.postMessage({ type: 'setSyncSettings', enabled });
    });
    for (const [cat, swRole] of SYNC_CAT_PAIRS) {
      $(swRole).addEventListener('click', () => {
        if ($('syncSettings').getAttribute('aria-checked') !== 'true') return;
        const enabled = $(swRole).getAttribute('aria-checked') !== 'true';
        $(swRole).setAttribute('aria-checked', String(enabled));
        vscode.postMessage({ type: 'setSyncCategory', category: cat, enabled });
      });
    }
    $('autoSyncCleanWip').addEventListener('click', () => {
      const enabled = $('autoSyncCleanWip').getAttribute('aria-checked') !== 'true';
      $('autoSyncCleanWip').setAttribute('aria-checked', String(enabled));
      vscode.postMessage({ type: 'setAutoSyncCleanWip', enabled });
    });
    $('syncUsageHistory').addEventListener('click', () => {
      const enabled = $('syncUsageHistory').getAttribute('aria-checked') !== 'true';
      $('syncUsageHistory').setAttribute('aria-checked', String(enabled));
      vscode.postMessage({ type: 'setSyncUsageHistory', enabled });
    });
    function syncMediaVolumeSetting(vol) {
      const n = Number(vol);
      const next = Number.isFinite(n) ? Math.min(100, Math.max(0, Math.round(n))) : 100;
      if (mediaVolInput) mediaVolInput.value = String(next);
      if (mediaVolOut) mediaVolOut.textContent = `${next}%`;
      updateSoundTabMeta();
    }
    mediaVolInput?.addEventListener('input', () => {
      const v = Number(mediaVolInput.value);
      if (mediaVolOut) mediaVolOut.textContent = `${v}%`;
      window.setClankerVolume?.(v, { persist: false });
    });
    mediaVolInput?.addEventListener('change', () => {
      const v = Number(mediaVolInput.value);
      if (mediaVolOut) mediaVolOut.textContent = `${v}%`;
      if (typeof window.setClankerVolume === 'function') window.setClankerVolume(v, { persist: true });
      else vscode.postMessage({ type: 'setMediaVolume', volume: v });
    });
    window.addEventListener('clanker-volume-changed', (ev) => syncMediaVolumeSetting(ev.detail?.volume));
    syncMediaVolumeSetting(window.CLANKER_VOLUME ?? 100);
    const compactThresholdInput = $('autoCompactThreshold');
    const compactThresholdOut = $('autoCompactThresholdOut');
    function syncAutoCompactThreshold(pct) {
      const n = Number(pct);
      const next = Number.isFinite(n) ? Math.min(95, Math.max(50, Math.round(n))) : 90;
      if (compactThresholdInput) compactThresholdInput.value = String(next);
      if (compactThresholdOut) compactThresholdOut.textContent = `${next}%`;
    }
    compactThresholdInput?.addEventListener('input', () => {
      if (compactThresholdOut) compactThresholdOut.textContent = `${compactThresholdInput.value}%`;
    });
    compactThresholdInput?.addEventListener('change', () => {
      const v = Number(compactThresholdInput.value);
      syncAutoCompactThreshold(v);
      vscode.postMessage({ type: 'setAutoCompactThreshold', percent: v });
    });
    $('resetNotifications').addEventListener('click', () => {
      const enabled = $('resetNotifications').getAttribute('aria-checked') !== 'true';
      $('resetNotifications').setAttribute('aria-checked', String(enabled));
      vscode.postMessage({ type: 'setResetNotifications', enabled });
    });
    // ---------- Usage resets: every reset held across providers (lib/reset-credits.js) ----------
    const RESET_PROVIDERS = { codex: 'Codex', claude: 'Claude', groq: 'Groq', grok: 'Grok', antigravity: 'Antigravity', gemini: 'Gemini', copilot: 'Copilot', other: 'Other' };
    function resetExpiry(expiresAt) {
      if (expiresAt == null) return { text: 'No expiry date', soon: false };
      const left = expiresAt * 1000 - Date.now();
      const date = new Date(expiresAt * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
      const days = Math.floor(left / 86400000);
      const rest = left < 86400000 ? `${Math.max(1, Math.round(left / 3600000))} h` : `${days} day${days === 1 ? '' : 's'}`;
      return { text: `Expires ${date} (in ${rest})`, soon: left <= 2 * 86400000 };
    }
    function resets({ credits = [] } = {}) {
      resetCreditsCount = credits.length;
      const list = $('resetList');
      list.replaceChildren();
      $('resetCount').textContent = credits.length ? String(credits.length) : 'None';
      setTabMeta('tabMetaUsage', credits.length ? `${credits.length} reset${credits.length === 1 ? '' : 's'}` : ($('autoContinueOnLimit')?.getAttribute('aria-checked') !== 'false' ? 'Auto-continue' : 'Manual'));
      for (const credit of credits) {
        const { text, soon } = resetExpiry(credit.expiresAt);
        const row = document.createElement('div');
        row.className = 'cs-reset-row';
        const name = document.createElement('span');
        name.className = 'cs-reset-name';
        name.textContent = `${RESET_PROVIDERS[credit.provider] || 'Other'} · ${credit.title}`;
        if (credit.description) name.title = credit.description;
        const when = document.createElement('span');
        when.className = `cs-tag${soon ? ' is-warn' : ''}`;
        when.textContent = text;
        row.append(name, when);
        if (credit.source === 'manual') {
          const remove = document.createElement('button');
          remove.type = 'button';
          remove.className = 'cs-btn is-small is-quiet';
          remove.textContent = 'Remove';
          remove.setAttribute('aria-label', `Remove ${name.textContent}`);
          remove.addEventListener('click', () => vscode.postMessage({ type: 'removeReset', id: credit.id }));
          row.append(remove);
        }
        list.append(row);
      }
    }
    $('resetAdd').addEventListener('click', () => {
      const day = $('resetExpiry').value; // yyyy-mm-dd: the reset lapses at the end of that local day
      const expiresAt = day ? new Date(`${day}T23:59:59`).getTime() / 1000 : null;
      vscode.postMessage({ type: 'addReset', provider: $('resetProvider').value, title: $('resetTitle').value, expiresAt });
      $('resetTitle').value = '';
      $('resetExpiry').value = '';
    });
    vscode.postMessage({ type: 'requestResets' });
    for (const key of ['railProjects', 'railChats']) $(key).addEventListener('change', () => vscode.postMessage({ type: 'setRailLimit', key, value: Number($(key).value) }));
    $('railProjectFolders').addEventListener('click', () => {
      const enabled = $('railProjectFolders').getAttribute('aria-checked') !== 'true';
      $('railProjectFolders').setAttribute('aria-checked', String(enabled));
      vscode.postMessage({ type: 'setRailProjectFolders', enabled });
    });
    const DETAIL_DESC = {
      1: 'Level 1 (Minimal) — answers, current Update To-Dos progress, media, and approvals only.',
      2: 'Level 2 (Clean) — default view with Update To-Dos checklists, the latest thought once it is newer than the last to-do update, and collapsed step summaries.',
      3: 'Level 3 (Balanced) — + current thought and active steps; earlier thoughts and steps roll into a single collapsed step count.',
      4: 'Level 4 (Detailed) — unfolds step bundles and shows full durations, token context, counts, and model chips.',
      5: 'Level 5 (Everything) — unfiltered diagnostic view including raw/flagged provider events.',
    };
    const detailPills = [...stage.querySelectorAll('[data-detail]')];
    function syncDetailSetting(level) {
      const lvl = Math.min(5, Math.max(1, Math.round(Number(level) || 2)));
      currentDetail = lvl;
      updateLookMeta();
      for (const pill of detailPills) {
        const active = Number(pill.dataset.detail) === lvl;
        pill.classList.toggle('active', active);
        pill.setAttribute('aria-checked', String(active));
      }
      const desc = $('detailLevelDesc');
      if (desc) desc.textContent = DETAIL_DESC[lvl] || DETAIL_DESC[2];
    }
    for (const pill of detailPills) {
      pill.addEventListener('click', () => {
        const lvl = Number(pill.dataset.detail);
        syncDetailSetting(lvl);
        window.setClankerDetailLevel?.(lvl, { persist: true });
      });
    }
    window.addEventListener('clanker-detail-changed', (ev) => syncDetailSetting(ev.detail?.level));
    syncDetailSetting(window.DETAIL_LEVEL ?? 2);
    const CTRL_ENTER_DESC = {
      steer: 'Sends without interrupting — the AI answers questions inline, or silently pauses and pivots if you ask for a change. Ctrl+Shift+Enter always interrupts.',
      interrupt: 'Always stops the running turn first and starts your new prompt immediately. Ctrl+Shift+Enter keeps it running.',
    };
    const ctrlEnterPills = [...stage.querySelectorAll('[data-ctrl-enter]')];
    function syncCtrlEnterSetting(mode) {
      const clean = mode === 'interrupt' ? 'interrupt' : 'steer';
      for (const pill of ctrlEnterPills) {
        const active = pill.dataset.ctrlEnter === clean;
        pill.classList.toggle('active', active);
        pill.setAttribute('aria-checked', String(active));
      }
      const desc = $('ctrlEnterDesc');
      if (desc) desc.textContent = CTRL_ENTER_DESC[clean];
    }
    for (const pill of ctrlEnterPills) {
      pill.addEventListener('click', () => {
        const next = pill.dataset.ctrlEnter === 'interrupt' ? 'interrupt' : 'steer';
        syncCtrlEnterSetting(next);
        window.CTRL_ENTER_BEHAVIOR = next;
        window.dispatchEvent(new CustomEvent('clanker-ctrl-enter-changed', { detail: { mode: next } }));
        vscode.postMessage({ type: 'setCtrlEnterBehavior', mode: next });
      });
    }
    window.addEventListener('clanker-ctrl-enter-changed', (ev) => syncCtrlEnterSetting(ev.detail?.mode));
    syncCtrlEnterSetting(window.CTRL_ENTER_BEHAVIOR || 'steer');
    $('openFailedToolCards').addEventListener('click', () => {
      const enabled = $('openFailedToolCards').getAttribute('aria-checked') !== 'true';
      $('openFailedToolCards').setAttribute('aria-checked', String(enabled));
      vscode.postMessage({ type: 'setOpenFailedToolCards', enabled });
    });
    $('linkIcons').addEventListener('click', () => {
      const enabled = $('linkIcons').getAttribute('aria-checked') !== 'true';
      $('linkIcons').setAttribute('aria-checked', String(enabled));
      vscode.postMessage({ type: 'setLinkIcons', enabled });
    });
    $('suggestActiveFile').addEventListener('click', () => {
      const enabled = $('suggestActiveFile').getAttribute('aria-checked') !== 'true';
      $('suggestActiveFile').setAttribute('aria-checked', String(enabled));
      vscode.postMessage({ type: 'setSuggestActiveFile', enabled });
    });
    if (!useDevIsland) {
      $('formattingLog').addEventListener('click', () => {
        const enabled = $('formattingLog').getAttribute('aria-checked') !== 'true';
        $('formattingLog').setAttribute('aria-checked', String(enabled));
        vscode.postMessage({ type: 'setFormattingLog', enabled });
      });
      $('openFormattingLog').addEventListener('click', () => vscode.postMessage({ type: 'openFormattingLog' }));
      $('flagUnrenderedEvents').addEventListener('click', () => {
        const enabled = $('flagUnrenderedEvents').getAttribute('aria-checked') !== 'true';
        $('flagUnrenderedEvents').setAttribute('aria-checked', String(enabled));
        const freeformOn = $('experimentalFreeformUi')?.getAttribute('aria-checked') === 'true';
        setTabMeta('tabMetaDeveloper', [freeformOn ? 'Freeform UI' : '', enabled ? 'Flagging on' : ''].filter(Boolean).join(' · '));
        vscode.postMessage({ type: 'setFlagUnrenderedEvents', enabled });
      });
      $('experimentalFreeformUi')?.addEventListener('click', () => {
        const enabled = $('experimentalFreeformUi').getAttribute('aria-checked') !== 'true';
        $('experimentalFreeformUi').setAttribute('aria-checked', String(enabled));
        (window as any).CLANKER_FREEFORM_UI = enabled;
        const flagOn = $('flagUnrenderedEvents').getAttribute('aria-checked') === 'true';
        setTabMeta('tabMetaDeveloper', [enabled ? 'Freeform UI' : '', flagOn ? 'Flagging on' : ''].filter(Boolean).join(' · '));
        vscode.postMessage({ type: 'setExperimentalFreeformUi', enabled });
      });
    }
    for (const pill of chatIconPills) {
      pill.addEventListener('click', () => {
        const mode = pill.dataset.chatIcon === 'context' ? 'context' : 'agent';
        const enabled = mode === 'context';
        showChatIconMode(mode);
        window.RAIL_LIMITS = { ...(window.RAIL_LIMITS || {}), chatIcon: mode };
        window.dispatchEvent(new Event('rail-chat-icon-changed'));
        vscode.postMessage({ type: 'setWorkContextIcons', enabled });
      });
    }
    window.addEventListener('rail-limits', () => showChatIconMode(window.RAIL_LIMITS?.chatIcon));
    $('chatFolders').addEventListener('click', () => {
      const enabled = $('chatFolders').getAttribute('aria-checked') !== 'true';
      $('chatFolders').setAttribute('aria-checked', String(enabled));
      setTabMeta('tabMetaChats', enabled ? '' : 'Folders off');
      vscode.postMessage({ type: 'setChatFolders', enabled });
    });
    $('sessionWarmup').addEventListener('click', () => {
      const enabled = $('sessionWarmup').getAttribute('aria-checked') !== 'true';
      $('sessionWarmup').setAttribute('aria-checked', String(enabled));
      if (!enabled) $('sessionWarmupStatusRow').hidden = true;
      vscode.postMessage({ type: 'setSessionWarmup', enabled });
    });
    // What the last pings did, one clause per CLI: "Claude Haiku 5.5 Low 06:30, 21 tokens".
    for (const role of ['Remove', 'Pause', 'Refresh', 'Console']) $('cloudWarmup' + role).addEventListener('click', () => vscode.postMessage({ type: 'cloudWarmup', action: role.toLowerCase() }));
    function renderCloudWarmup(snapshot) {
      $('cloudWarmupPanel').hidden = !snapshot;
      if (!snapshot) return;
      const ends = snapshot.enabled && snapshot.expiresAt > Date.now() ? ` It stops by itself on ${new Date(snapshot.expiresAt).toLocaleDateString()}.` : '';
      $('cloudWarmupStatus').textContent = `Project ${snapshot.project}: ${snapshot.status}${ends}`;
      for (const button of $('cloudWarmupPanel').querySelectorAll('button')) button.disabled = Boolean(snapshot.busy);
      $('cloudWarmupPause').hidden = !snapshot.enabled;
      $('cloudWarmupRefresh').hidden = !snapshot.deployed;
    }
    function renderWarmup(warmup) {
      const on = Boolean(warmup?.enabled);
      $('sessionWarmup').setAttribute('aria-checked', String(on));
      if (!warmup) return;
      const clock = at => window.chatTime.clockTime(at);
      const parts = Object.values<any>(warmup.last || {}).filter(item => item?.at && Date.now() - item.at < 12 * 3600000).map(item => item.status === 'running' ? `${item.label}: window already running`
        : item.status === 'failed' ? `${item.label}: failed, ${item.error || 'no answer'}` : `${item.label} ${clock(item.at)}${item.tokens != null ? `, ${item.tokens.toLocaleString()} tokens` : ''}`);
      $('sessionWarmupStatus').textContent = parts.join(' · ');
      $('sessionWarmupStatusRow').hidden = !on || !parts.length;
    }
    if (!useDevIsland) {
      $('openTerminal').addEventListener('click', () => vscode.postMessage({ type: 'openTerminal' }));
      $('openExternalSessions')?.addEventListener('click', () => vscode.postMessage({ type: 'openExternalSessions' }));
      for (const action of ['Export', 'Edit', 'Import']) $(`settingsFile${action}`).addEventListener('click', () => vscode.postMessage({ type: `settingsFile${action}` }));
    }

    // ---------- Loops: the two switches that change what a loop does with your project ----------
    function renderLoops(state: { scout?: boolean; redact?: boolean } = {}) {
      $('complianceScout').setAttribute('aria-checked', String(state.scout !== false));
      $('complianceRedact').setAttribute('aria-checked', String(state.redact !== false));
    }
    for (const [role, key] of [['complianceScout', 'scout'], ['complianceRedact', 'redact']]) {
      $(role).addEventListener('click', () => {
        const on = $(role).getAttribute('aria-checked') !== 'true';
        $(role).setAttribute('aria-checked', String(on));
        vscode.postMessage({ type: 'setCompliance', key, value: on });
      });
    }
    deferPaneRender('safety', 'loops', renderLoops);

    function renderPolicyHook(state: { enabled?: boolean; command?: string } = {}) {
      const enabled = state.enabled === true;
      const command = typeof state.command === 'string' ? state.command : '';
      const toggle = $('policyHookEnabled');
      const configRow = $('policyHookConfig');
      const input = $('policyHookCommand');
      if (toggle) toggle.setAttribute('aria-checked', String(enabled));
      if (configRow) configRow.hidden = !enabled;
      if (input && document.activeElement !== input) input.value = command;
    }
    $('policyHookEnabled')?.addEventListener('click', () => {
      const enabled = $('policyHookEnabled').getAttribute('aria-checked') !== 'true';
      $('policyHookEnabled').setAttribute('aria-checked', String(enabled));
      const configRow = $('policyHookConfig');
      if (configRow) configRow.hidden = !enabled;
      vscode.postMessage({ type: 'setPolicyHook', enabled, command: $('policyHookCommand')?.value || '' });
    });
    const savePolicyHookCommand = () => {
      const command = String($('policyHookCommand')?.value || '').trim();
      const enabled = $('policyHookEnabled')?.getAttribute('aria-checked') === 'true';
      vscode.postMessage({ type: 'setPolicyHook', enabled, command });
      const btn = $('policyHookSave');
      if (btn) {
        const prev = btn.textContent;
        btn.textContent = 'Saved';
        setTimeout(() => { btn.textContent = prev || 'Save'; }, 1200);
      }
    };
    $('policyHookSave')?.addEventListener('click', savePolicyHookCommand);
    $('policyHookCommand')?.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); savePolicyHookCommand(); }
    });
    $('policyHookBrowse')?.addEventListener('click', () => {
      vscode.postMessage({ type: 'pickPolicyHookScript' });
    });
    deferPaneRender('safety', 'policyHook', renderPolicyHook);

    // ---------- Voice: the hotkey, how it behaves, the sounds, transcription backend, the Groq key and today's usage ----------
    const modePills = stage.querySelectorAll('.mode-pill');
    const deliveryPills = stage.querySelectorAll('.delivery-pill');
    const providerPills = stage.querySelectorAll('.provider-pill');
    const hotkeyBtn = $('hotkeyBtn');
    const MODE_TEXT = {
      toggle: 'Press once to start, press again to send.',
      hold: 'Hold while you speak, release to send.',
    };
    const DELIVERY_TEXT = {
      formatted: 'Records your full prompt, then cleans and formats it through the second LLM layer.',
      live: 'Streams words straight into the composer as you speak, committing punctuation on short pauses with no LLM wait. Polish stays available.',
    };
    const PROVIDER_TEXT = {
      groq: 'Fast cloud transcription via Groq (spills to Cloudflare or Custom if rate-limited).',
      cloudflare: 'Cloud transcription via Cloudflare Workers AI (Whisper Turbo or Deepgram Nova-3), reusing your Cloudflare credentials.',
      custom: 'Stream audio to your own self-hosted Parakeet server (Unraid / Docker / home PC) or any OpenAI-compatible endpoint.',
      local: 'Private on-device transcription with Whisper or NVIDIA Parakeet. With Parakeet, text appears while you speak, unless you choose Format with LLM.',
    };
    const DEFAULT_LOCAL_MODEL_ID = 'parakeet-tdt-0.6b-v3';
    const FALLBACK_LOCAL_MODELS = [
      { id: 'parakeet-tdt-0.6b-v3', label: 'NVIDIA Parakeet v3', group: 'multilingual', languages: '25 European', engine: 'sherpa', recommended: true, quality: 5, speed: 5, footprint: 3, sizeMb: 672, ramGb: 1.3, description: 'Recommended default: fast live dictation across 25 European languages with punctuation and live dictionary correction.' },
      { id: 'parakeet-unified-en-0.6b', label: 'NVIDIA Parakeet EN', group: 'english', languages: 'English only', engine: 'sherpa', quality: 5, speed: 5, footprint: 3, sizeMb: 663, ramGb: 1.3, description: 'NVIDIA’s English-only model with punctuation, live dictation, and live dictionary correction.' },
      { id: 'large-v3-turbo', label: 'Whisper Large v3 Turbo', group: 'multilingual', languages: '99+ global', quality: 4, speed: 3, footprint: 4, sizeMb: 574, ramGb: 1.6, description: 'Broadest language coverage (99+ languages) with custom voice dictionary prompting.' },
      { id: 'small', label: 'Whisper Small', group: 'multilingual', languages: '99+ global', quality: 3, speed: 4, footprint: 1, sizeMb: 190, ramGb: 0.5, description: 'Lightweight multilingual fallback for low-RAM machines (~0.5 GB free RAM).' },
    ];
    const STAR_SVG = '<svg viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d="M6 1.1l1.48 3 3.31.48-2.4 2.34.57 3.3L6 8.66l-2.96 1.56.57-3.3-2.4-2.34 3.31-.48L6 1.1z"/></svg>';
    const renderStars = (score: number, label: string) => {
      const n = Math.max(1, Math.min(5, Math.round(Number(score) || 3)));
      let out = `<span class="cs-vm-stars" title="${label}: ${n}/5" aria-label="${label} ${n} of 5">`;
      for (let i = 1; i <= 5; i++) out += `<i class="cs-vm-star${i <= n ? ' is-on' : ''}">${STAR_SVG}</i>`;
      return `${out}</span>`;
    };
    const renderFootprint = (footprint: number, sizeMb: number, ramGb: number) => {
      const n = Math.max(1, Math.min(5, Math.round(Number(footprint) || (ramGb >= 1.5 ? 4 : ramGb >= 1.0 ? 3 : ramGb >= 0.5 ? 2 : 1))));
      const level = n <= 1 ? 'Light' : n <= 2 ? 'Low' : n <= 3 ? 'Moderate' : 'Higher';
      let dots = `<span class="cs-vm-dots is-lvl-${n}" title="Resource usage: ${level} (~${sizeMb} MB disk, ~${ramGb} GB RAM)" aria-hidden="true">`;
      for (let i = 1; i <= 5; i++) dots += `<i class="${i <= n ? 'is-on' : ''}"></i>`;
      dots += '</span>';
      return `${dots}<span class="cs-vm-size-meta">${sizeMb} MB · ${ramGb} GB</span>`;
    };
    const HOTKEY_HINT = 'Press the keys. Esc cancels, Backspace clears.';
    const GROQ_INTRO = 'Paste an API key to connect your account.';
    let voiceState = null;
    let capturing = false;
    let captureEndedAt = 0;

    const untilReset = (at) => {
      const minutes = Math.max(1, Math.round((at - Date.now()) / 60000));
      return minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes}m`;
    };

    let groqConnected = null;
    function renderGroq(groq) {
      const ok = Boolean(groq.source);
      const tag = $('groqTag');
      tag.textContent = ok ? 'Connected' : 'No key';
      tag.className = `cs-state ${ok ? 'is-ok' : 'is-warn'}`;
      const dot = $('groqDot');
      if (dot) dot.className = `cs-dot ${ok ? 'is-ok' : 'is-warn'}`;
      const sub = $('groqSub');
      if (sub) {
        sub.textContent = ok
          ? `${groq.masked ? `${groq.masked} · ` : ''}Dictation · Titles · Fallback`
          : 'Dictation · Titles · Fallback — add free API key';
      }
      // Open until a key is connected, then folded away; only a change of state moves it, so a manual toggle sticks.
      if (groqConnected !== ok) { groqConnected = ok; $('groqAccount').open = !inModelSetup() && !groqConnected; }
      $('groqDesc').textContent = !ok ? GROQ_INTRO
        : groq.source === 'env' ? `Connected with ${groq.masked}, from voice-router/.env. Paste a key below to use your own account instead.`
          : `Connected with ${groq.masked}.`;
      $('groqRemove').hidden = groq.source !== 'account';
      const limits = groq.limits || {};
      const todayCalls = groq.today?.calls || 0;
      const kinds = [['chat', 'Background tasks'], ['transcription', 'Transcription']].filter(([kind]) => limits[kind]);
      $('usageDesc').textContent = `${todayCalls} request${todayCalls === 1 ? '' : 's'} from here today (UTC)${kinds.length ? '' : '. Press Check now to see the daily limit.'}`;
      $('usageList').replaceChildren(...kinds.map(([kind, label]) => {
        const seen = limits[kind];
        const used = Math.max(0, seen.limit - seen.remaining);
        const row = document.createElement('div');
        row.className = 'cs-usage-row';
        row.innerHTML = '<div class="cs-usage-head"><span></span><span></span></div><div class="cs-usage-bar"><b></b></div>';
        const [name, left] = row.querySelectorAll('.cs-usage-head span');
        name.textContent = `${label} · ${used} / ${seen.limit}`;
        left.textContent = `${seen.remaining} left${seen.resetsAt ? ` · resets ${untilReset(seen.resetsAt)}` : ''}`;
        const bar = row.querySelector<HTMLElement>('.cs-usage-bar');
        bar.style.setProperty('--used', seen.limit ? Math.min(100, (used / seen.limit) * 100).toFixed(1) : '0');
        bar.classList.toggle('is-high', seen.limit > 0 && used / seen.limit >= 0.8);
        return row;
      }));
    }

    // The microphone list comes from the host (ffmpeg's view of the Windows capture devices); the saved choice
    // stays selectable, marked, when its device is unplugged, so opening Settings never silently changes it.
    let micList = null;
    let micAuto = ''; // the microphone Automatic resolves to (Windows' default input), shown beside the word
    const micRoot = $('micSelect');
    const micTrigger = micRoot.querySelector('.cs-dd-trigger');
    const micMenu = micRoot.querySelector('.cs-dd-menu');
    const micTestBtn = $('micTestBtn');
    const micTestPanel = $('micTestPanel');
    const micTestMeterTrack = $('micTestMeterTrack');
    const micTestMeter = $('micTestMeter');
    const micTestStatus = $('micTestStatus');
    let micTestMode = 'idle'; // 'idle' | 'starting' | 'running' | 'error'
    let micTestDevice = '';
    let micTestError = '';
    let micTestNotice = '';
    let micTestLevel = 0;
    let micTestAudio = null;
    let micTestGain = null;
    let micTestNextAt = 0;
    const micTestSources = new Set<AudioBufferSourceNode>();

    function currentMicTestGain() {
      const n = Number(mediaVolInput ? mediaVolInput.value : (window.CLANKER_VOLUME ?? 100));
      return Number.isFinite(n) ? Math.min(1, Math.max(0, n / 100)) : 1;
    }
    function syncMicTestGain(vol) {
      if (!micTestGain) return;
      const n = Number(vol);
      micTestGain.gain.value = Number.isFinite(n) ? Math.min(1, Math.max(0, n / 100)) : 1;
      if (micTestMode === 'running') renderMicTest();
    }
    mediaVolInput?.addEventListener('input', () => syncMicTestGain(mediaVolInput.value));
    window.addEventListener('clanker-volume-changed', (ev) => syncMicTestGain(ev.detail?.volume));
    function ensureMicTestAudio() {
      try {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return null;
        if (!micTestAudio) {
          micTestAudio = new Ctx();
          micTestGain = micTestAudio.createGain();
          micTestGain.gain.value = currentMicTestGain();
          micTestGain.connect(micTestAudio.destination);
        }
        if (micTestAudio.state === 'suspended') void micTestAudio.resume();
        return micTestAudio;
      } catch { return null; }
    }
    function silenceMicTestPlayback() {
      for (const src of micTestSources) {
        try { src.stop(); } catch {}
      }
      micTestSources.clear();
      micTestNextAt = 0;
      micTestLevel = 0;
      if (micTestAudio && micTestAudio.state === 'running' && typeof micTestAudio.suspend === 'function') {
        void Promise.resolve(micTestAudio.suspend()).catch(() => {});
      }
      if (micTestMeter) {
        micTestMeter.style.transform = 'scaleX(0)';
        micTestMeter.classList.remove('is-peak');
      }
    }
    function renderMicTest() {
      const noMics = Array.isArray(micList) && !micList.length;
      const running = micTestMode === 'running';
      const starting = micTestMode === 'starting';
      micTestBtn.disabled = starting || (noMics && !running);
      micTestBtn.classList.toggle('is-testing', running);
      micTestBtn.setAttribute('aria-pressed', String(running || starting));
      micTestBtn.innerHTML = running
        ? '<span class="cs-mic-live-dot" aria-hidden="true"></span>Stop test'
        : starting ? 'Starting…' : 'Test mic';
      const muted = currentMicTestGain() <= 0;
      const showPanel = running || (micTestMode === 'error' && Boolean(micTestError)) || Boolean(micTestNotice);
      micTestPanel.hidden = !showPanel;
      micTestMeterTrack.hidden = !running;
      micTestStatus.classList.toggle('is-error', micTestMode === 'error');
      if (running) {
        const label = micTestDevice && micTestDevice !== 'default' ? micTestDevice : (micAuto || 'default microphone');
        micTestStatus.textContent = muted
          ? `Listening on ${label} — Clanker volume is muted (0%).`
          : `Listening on ${label} — speak to hear yourself.`;
      } else if (micTestMode === 'error') {
        micTestStatus.textContent = micTestError;
      } else {
        micTestStatus.textContent = micTestNotice;
      }
    }
    function startMicTest(device = voiceState?.micDevice || '') {
      ensureMicTestAudio();
      silenceMicTestPlayback();
      micTestMode = 'starting';
      micTestError = '';
      micTestNotice = '';
      renderMicTest();
      vscode.postMessage({ type: 'startMicTest', device });
    }
    function stopMicTest({ notify = true } = {}) {
      const wasActive = micTestMode === 'running' || micTestMode === 'starting';
      silenceMicTestPlayback();
      micTestMode = 'idle';
      micTestDevice = '';
      micTestError = '';
      micTestNotice = '';
      renderMicTest();
      if (notify && wasActive) vscode.postMessage({ type: 'stopMicTest' });
    }
    function micTestState(message) {
      if (!message) return;
      if (message.state === 'starting') {
        micTestMode = 'starting';
        micTestError = '';
        micTestNotice = '';
      } else if (message.state === 'running') {
        micTestMode = 'running';
        micTestDevice = String(message.device || '');
        micTestError = '';
        micTestNotice = '';
      } else if (message.state === 'error') {
        silenceMicTestPlayback();
        micTestMode = 'error';
        micTestDevice = '';
        micTestError = String(message.error || 'Microphone test failed.');
        micTestNotice = '';
      } else {
        silenceMicTestPlayback();
        micTestMode = 'idle';
        micTestDevice = '';
        micTestError = '';
        micTestNotice = message.reason === 'timeout' ? 'Microphone test stopped after 60 s.' : '';
      }
      renderMicTest();
    }
    function micTestChunk(message) {
      if (micTestMode !== 'running' || !message) return;
      const rawLevel = Math.max(0, Math.min(1, Number(message.level) || 0));
      micTestLevel = rawLevel > micTestLevel ? rawLevel : micTestLevel * 0.65 + rawLevel * 0.35;
      if (micTestMeter) {
        micTestMeter.style.transform = `scaleX(${micTestLevel.toFixed(3)})`;
        micTestMeter.classList.toggle('is-peak', micTestLevel >= 0.82);
      }
      if (!message.pcm) return;
      const ctx = ensureMicTestAudio();
      if (!ctx || !micTestGain) return;
      try {
        const bin = atob(message.pcm);
        const samples = Math.floor(bin.length / 2);
        if (!samples) return;
        const bytes = new Uint8Array(samples * 2);
        for (let i = 0; i < bytes.length; i++) bytes[i] = bin.charCodeAt(i);
        const view = new DataView(bytes.buffer);
        const sr = Number(message.sampleRate) > 0 ? Number(message.sampleRate) : 16000;
        const buf = ctx.createBuffer(1, samples, sr);
        const ch = buf.getChannelData(0);
        for (let i = 0; i < samples; i++) ch[i] = view.getInt16(i * 2, true) / 32768;
        const now = ctx.currentTime;
        if (micTestNextAt < now + 0.015 || micTestNextAt > now + 0.35) micTestNextAt = now + 0.055;
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.connect(micTestGain);
        micTestSources.add(src);
        src.onended = () => micTestSources.delete(src);
        src.start(micTestNextAt);
        micTestNextAt += buf.duration;
      } catch { /* audio playback unavailable */ }
    }
    micTestBtn.addEventListener('click', () => {
      if (micTestMode === 'running' || micTestMode === 'starting') stopMicTest();
      else startMicTest();
    });
    function renderMics() {
      const chosen = voiceState?.micDevice || '';
      const missing = micList && chosen && !micList.includes(chosen);
      const options = [['', micAuto ? `Automatic (${micAuto})` : 'Automatic'], ...(micList || (chosen ? [chosen] : [])).map((name) => [name, name]), ...(missing ? [[chosen, `${chosen} (not connected)`]] : [])];
      micMenu.replaceChildren(...options.map(([value, text]) => {
        const option = document.createElement('button');
        option.type = 'button'; option.className = 'cs-dd-option'; option.setAttribute('role', 'option');
        option.innerHTML = `<span class="cs-dd-text"></span>${ICON.check}`;
        option.querySelector('.cs-dd-text').textContent = text;
        option.dataset.value = value; option.title = text;
        option.setAttribute('aria-selected', String(value === chosen));
        option.classList.toggle('is-selected', value === chosen);
        return option;
      }));
      const label = (options.find(([value]) => value === chosen) || options[0])[1];
      micTrigger.querySelector('.cs-dd-value').textContent = label;
      micTrigger.title = label;
      $('micDesc').textContent = micList && !micList.length ? 'No microphone found. Plug one in and reopen this tab.'
        : missing ? 'This microphone is not connected, so dictation uses the first one available.'
          : 'Used for dictation. A change applies to the next recording.';
      renderMicTest();
    }
    function setMicOpen(open) {
      micRoot.classList.toggle('is-open', open);
      micTrigger.setAttribute('aria-expanded', String(open));
      micMenu.hidden = !open;
      if (open) (micMenu.querySelector('.is-selected') || micMenu.firstElementChild)?.focus();
    }
    function pickMic(value) {
      const wasTesting = micTestMode === 'running' || micTestMode === 'starting';
      voiceState = { ...voiceState, micDevice: value };
      renderMics();
      setMicOpen(false);
      micTrigger.focus();
      vscode.postMessage({ type: 'setVoiceMic', device: value });
      if (wasTesting) startMicTest(value);
    }
    micTrigger.addEventListener('click', () => setMicOpen(micMenu.hidden));
    micTrigger.addEventListener('keydown', (event) => { if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setMicOpen(true); } });
    micMenu.addEventListener('click', (event) => { const option = event.target.closest('.cs-dd-option'); if (option) pickMic(option.dataset.value); });
    micMenu.addEventListener('keydown', (event) => {
      const items = [...micMenu.children];
      const at = items.indexOf(document.activeElement);
      const move = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[event.key];
      if (move != null) { event.preventDefault(); items[(move + items.length) % items.length]?.focus(); }
      else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setMicOpen(false); micTrigger.focus(); }
      else if (event.key === 'Tab') setMicOpen(false);
    });
    document.addEventListener('pointerdown', (event) => { if (!micMenu.hidden && !micRoot.contains(event.target)) setMicOpen(false); });

    function renderVoiceEngine(state) {
      const delivery = state.transcriptionMode === 'live' ? 'live' : 'formatted';
      for (const pill of deliveryPills) pill.classList.toggle('active', pill.dataset.delivery === delivery);
      if ($('voiceDeliveryDesc')) $('voiceDeliveryDesc').textContent = DELIVERY_TEXT[delivery];
      const provider = ['groq', 'cloudflare', 'custom', 'local'].includes(state.provider) ? state.provider : 'groq';
      for (const pill of providerPills) pill.classList.toggle('active', pill.dataset.provider === provider);
      $('voiceProviderDesc').textContent = PROVIDER_TEXT[provider];
      $('voiceGroqModelRow').hidden = provider !== 'groq';
      $('voiceCloudflarePanel').hidden = provider !== 'cloudflare';
      $('voiceCustomPanel').hidden = provider !== 'custom';
      $('voiceLocalPanel').hidden = provider !== 'local';
      setTag($('voiceCfTag'), state.cloudflareConnected ? 'ok' : '', state.cloudflareConnected ? 'Connected' : 'Configure in Auto-Routing');
      if ($('voiceCloudflareModel')) {
        $('voiceCloudflareModel').value = state.cloudflareModel === '@cf/deepgram/nova-3' ? '@cf/deepgram/nova-3' : '@cf/openai/whisper-large-v3-turbo';
      }
      const cp = state.customProvider || {};
      if (document.activeElement !== $('customProviderUrl')) $('customProviderUrl').value = cp.baseUrl || '';
      if (document.activeElement !== $('customProviderWhisper')) $('customProviderWhisper').value = cp.whisperModel || '';
      if (document.activeElement !== $('customProviderChat')) $('customProviderChat').value = cp.chatModel || '';
      $('customProviderClearKey').hidden = !cp.hasKey;
      $('customProviderKeyDesc').textContent = cp.hasKey
        ? `Saved in SecretStorage (${cp.maskedKey}). Leave blank to keep the saved key.`
        : 'Optional on Tailscale/LAN. Stored in SecretStorage and synced to your devices.';
      if ($('customProviderTag') && !$('customProviderTag').dataset.tested) {
        const isParakeet = String(cp.whisperModel || '').toLowerCase().startsWith('parakeet');
        setTag($('customProviderTag'), cp.baseUrl ? 'ok' : '', cp.baseUrl ? (isParakeet ? 'Parakeet server' : 'Configured') : 'Not configured');
      }
      if (provider === 'custom' && !voiceServerScannedOnce) {
        voiceServerScannedOnce = true;
        vscode.postMessage({ type: 'discoverCustomProviders' });
      }
      if (lastDiscoveredVoiceServers.length) renderDiscoveredVoiceServers(lastDiscoveredVoiceServers);
      $('voiceGroqModel').value = state.groqModel === 'whisper-large-v3' ? 'whisper-large-v3' : 'whisper-large-v3-turbo';

      const local = state.localStt || {};
      const models = Array.isArray(local.models) && local.models.length ? local.models : FALLBACK_LOCAL_MODELS;
      const requestedId = state.localModel || local.selectedModel || DEFAULT_LOCAL_MODEL_ID;
      const chosen = models.find((entry) => entry.id === requestedId) || models[0];
      const selectedId = chosen?.id || DEFAULT_LOCAL_MODEL_ID;
      const table = $('voiceLocalModel');
      const busy = Boolean(local.busy);
      const sig = JSON.stringify([selectedId, busy, models.map((m) => [m.id, m.label, Boolean(m.installed), Boolean(m.recommended), m.quality, m.speed, m.footprint, m.sizeMb, m.ramGb])]);
      table.dataset.selected = selectedId;
      if (table.dataset.sig !== sig) {
        table.dataset.sig = sig;
        const head = document.createElement('div');
        head.className = 'cs-vm-head';
        head.setAttribute('aria-hidden', 'true');
        head.innerHTML = '<span>Model</span><span>Quality</span><span>Speed</span><span class="cs-vm-col-right">Size &amp; RAM</span>';
        const rows = models.map((entry) => {
          const fallbackMeta = FALLBACK_LOCAL_MODELS.find((m) => m.id === entry.id);
          const quality = entry.quality ?? fallbackMeta?.quality ?? 3;
          const speed = entry.speed ?? fallbackMeta?.speed ?? 3;
          const footprint = entry.footprint ?? fallbackMeta?.footprint ?? (entry.ramGb >= 1.5 ? 4 : entry.ramGb >= 1.0 ? 3 : 1);
          const langs = entry.languages || fallbackMeta?.languages || (entry.group === 'english' ? 'English only' : 'Multilingual');
          const modeNote = (entry.engine || fallbackMeta?.engine) === 'sherpa' ? 'Live' : entry.id === 'small' ? 'Light' : 'Dictionary';
          const isSelected = entry.id === selectedId;
          const row = document.createElement('button');
          row.type = 'button';
          row.className = `cs-vm-row${isSelected ? ' is-selected' : ''}${entry.installed ? ' is-installed' : ''}`;
          row.setAttribute('role', 'radio');
          row.setAttribute('aria-checked', isSelected ? 'true' : 'false');
          row.dataset.modelId = entry.id;
          row.tabIndex = isSelected ? 0 : -1;
          row.disabled = busy;
          const badges = [
            entry.recommended || fallbackMeta?.recommended ? '<span class="cs-vm-badge is-rec">Default</span>' : '',
            entry.installed ? '<span class="cs-vm-badge is-inst">Installed</span>' : '',
          ].filter(Boolean).join('');
          row.innerHTML =
            `<span class="cs-vm-name-cell">` +
              `<span class="cs-vm-radio" aria-hidden="true"></span>` +
              `<span class="cs-vm-name-body">` +
                `<span class="cs-vm-title-row"><span class="cs-vm-name"></span>${badges}</span>` +
                `<span class="cs-vm-sub"></span>` +
              `</span>` +
            `</span>` +
            `<span class="cs-vm-meter-cell">${renderStars(quality, 'Quality')}</span>` +
            `<span class="cs-vm-meter-cell">${renderStars(speed, 'Speed')}</span>` +
            `<span class="cs-vm-size-cell">${renderFootprint(footprint, entry.sizeMb, entry.ramGb)}</span>`;
          row.querySelector('.cs-vm-name')!.textContent = entry.label;
          row.querySelector('.cs-vm-sub')!.textContent = `${langs} · ${modeNote}`;
          return row;
        });
        table.replaceChildren(head, ...rows);
      }

      const runtimeReady = Boolean(local.runtime?.installed);
      const modelReady = Boolean(chosen?.installed);
      const ready = runtimeReady && modelReady;

      setTag($('voiceLocalTag'), busy ? '' : ready ? 'ok' : '', busy ? 'Installing…' : ready ? 'Ready' : runtimeReady ? 'Model needed' : 'Not installed');
      $('voiceLocalDesc').textContent = chosen
        ? chosen.description
        : 'Pick a local speech model and install on demand.';

      const installBtn = $('voiceLocalInstall');
      installBtn.hidden = ready && !busy;
      installBtn.disabled = busy;
      installBtn.textContent = busy ? 'Installing…' : runtimeReady ? 'Download model' : 'Install & download';

      const removeBtn = $('voiceLocalRemove');
      removeBtn.hidden = !modelReady || busy;
      removeBtn.disabled = busy;

      const progressWrap = $('voiceLocalProgress');
      progressWrap.hidden = !busy || !local.progress;
      if (busy && local.progress) {
        const bar = $('voiceLocalBar');
        const determinate = typeof local.progress.percent === 'number' && Number.isFinite(local.progress.percent);
        bar.classList.toggle('is-indeterminate', !determinate);
        bar.style.width = determinate ? `${Math.max(2, Math.min(100, local.progress.percent))}%` : '';
        $('voiceLocalProgressLine').textContent = local.progress.message || 'Installing…';
      }

      const status = $('voiceLocalStatus');
      if (local.error) {
        status.className = 'cs-status is-error';
        status.textContent = local.error;
      } else if (ready && !busy) {
        status.className = 'cs-status is-ok';
        status.textContent = `Ready on this computer (${local.runtime.source === 'path' ? 'system' : 'managed'} ${local.runtime.name || 'whisper-cli'}).`;
      } else {
        status.className = 'cs-status';
        status.textContent = '';
      }
    }

    let hotkeyCaptureMsg = null; // { ok, message, altGr }
    let hotkeyConflictsState = null;
    let conflictsExpanded = false;
    let probeState = null; // { active, deadline, timer, hits: Map<source, { down, up, at }>, sawKey: boolean, error: '' }

    function clearProbeUi({ notifyHost = false } = {}) {
      if (probeState?.timer) clearInterval(probeState.timer);
      const wasActive = Boolean(probeState?.active);
      probeState = null;
      if (notifyHost && wasActive) vscode.postMessage({ type: 'hotkeyProbeStop' });
      renderVoice();
    }

    function renderHotkeyConflicts() {
      const box = $('hotkeyConflicts');
      const data = hotkeyConflictsState || voiceState?.conflicts;
      if (!box) return;
      const list = Array.isArray(data?.conflicts) ? data.conflicts : [];
      const unchecked = Array.isArray(data?.uncheckedSources) ? data.uncheckedSources : [];
      if (!list.length && !unchecked.length) { box.hidden = true; box.replaceChildren(); return; }
      box.hidden = false;
      const shown = conflictsExpanded ? list : list.slice(0, 3);
      const rows = shown.map((item) => {
        const row = document.createElement('div');
        row.className = `cs-conflict-row is-${item.severity || 'info'}`;
        const mark = document.createElement('span');
        mark.className = 'cs-conflict-icon';
        mark.textContent = item.severity === 'warn' ? '▲' : 'ⓘ';
        mark.setAttribute('aria-hidden', 'true');
        const main = document.createElement('span');
        main.className = 'cs-conflict-main';
        const label = document.createElement('strong');
        label.textContent = item.label;
        const scope = document.createElement('span');
        scope.className = 'cs-conflict-scope';
        scope.textContent = item.scope ? ` · ${item.scope}` : '';
        main.append(label, scope);
        const tag = document.createElement('span');
        tag.className = 'cs-conflict-src';
        tag.textContent = item.source || '';
        row.append(mark, main, tag);
        return row;
      });
      if (list.length > 3) {
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'cs-btn is-quiet cs-conflict-more';
        more.textContent = conflictsExpanded ? 'Show fewer' : `Show ${list.length - 3} more`;
        more.addEventListener('click', () => { conflictsExpanded = !conflictsExpanded; renderHotkeyConflicts(); });
        rows.push(more);
      }
      if (unchecked.length) {
        const foot = document.createElement('span');
        foot.className = 'cs-conflict-note';
        foot.textContent = unchecked.join(' ');
        rows.push(foot);
      }
      box.replaceChildren(...rows);
    }

    function renderProbeUi() {
      const box = $('hotkeyProbe');
      const testBtn = $('hotkeyTest');
      if (!box || !testBtn) return;
      if (!probeState) {
        testBtn.textContent = 'Test';
        testBtn.classList.remove('is-active');
        box.hidden = true;
        box.replaceChildren();
        return;
      }
      const left = Math.max(0, Math.ceil((probeState.deadline - Date.now()) / 1000));
      testBtn.textContent = probeState.active ? `Stop (${left}s)` : 'Test again';
      testBtn.classList.toggle('is-active', Boolean(probeState.active));
      box.hidden = false;
      const parts = [];
      if (probeState.error) {
        const err = document.createElement('span');
        err.className = 'cs-probe-chip is-warn';
        err.textContent = probeState.error;
        parts.push(err);
      } else if (probeState.hits.size) {
        const labels = { editor: 'In editor', windows: 'Windows global', portal: 'Desktop portal', socket: 'Desktop script' };
        for (const [src, info] of probeState.hits) {
          const chip = document.createElement('span');
          chip.className = 'cs-probe-chip is-ok';
          const holdText = info.up ? ' (hold works)' : '';
          chip.textContent = `${labels[src] || src} ✓${holdText}`;
          parts.push(chip);
        }
      } else if (probeState.active) {
        const wait = document.createElement('span');
        wait.className = 'cs-probe-prompt';
        wait.textContent = 'Press your dictation hotkey now (microphone stays off during test)…';
        parts.push(wait);
      } else {
        const none = document.createElement('span');
        none.className = 'cs-probe-chip is-warn';
        if (probeState.sawKey && voiceState?.layers?.editor && !voiceState.layers.editor.enabled) {
          none.textContent = 'Key reached window, but built-in editor shortcuts are off.';
          const enableBtn = document.createElement('button');
          enableBtn.type = 'button';
          enableBtn.className = 'cs-btn is-small is-primary';
          enableBtn.textContent = 'Turn on';
          enableBtn.addEventListener('click', () => vscode.postMessage({ type: 'enableEditorShortcuts' }));
          parts.push(none, enableBtn);
        } else {
          none.textContent = 'No hotkey received. Check your desktop or editor shortcut binding.';
          parts.push(none);
        }
      }
      box.replaceChildren(...parts);
    }

    function renderVoice() {
      const state = voiceState;
      if (!state) return;
      const platform = state.platform || (state.supported ? 'win32' : 'linux');
      const layers = state.layers || {};
      const portal = layers.portal || {};
      const portalActive = portal.state === 'active';
      const isLinux = platform === 'linux';
      const isWin = platform === 'win32';

      hotkeyBtn.hidden = false;
      hotkeyBtn.textContent = capturing ? 'Press keys…' : (portalActive && portal.trigger ? portal.trigger : state.hotkey || 'Set hotkey');
      $('hotkeyClear').hidden = !state.hotkey || capturing;

      // Layer badge
      const layerEl = $('hotkeyLayer');
      if (layerEl) {
        const layerLabel = isWin ? (state.hotkeyActive ? 'Windows global' : 'Windows')
          : isLinux ? (portalActive ? 'Global' : layers.socket?.listening ? 'Editor + script' : 'Editor only')
            : 'In-editor';
        layerEl.textContent = layerLabel;
        layerEl.title = isLinux && !portalActive ? (layers.socket?.listening ? 'Works in the editor, and through a KDE/GNOME shortcut that runs the dictate script' : 'Works while the editor has focus') : '';
        layerEl.className = `cs-hotkey-layer${(isWin && state.hotkeyActive) || portalActive ? ' is-global' : ''}`;
      }

      $('hotkeyDesc').textContent = capturing ? HOTKEY_HINT
        : isWin ? (!state.hotkey ? 'Start and stop dictation from anywhere, without the mic button.'
          : state.hotkeyActive ? 'Works in any app. Pick keys the app in front does not use.'
            : 'Saved, but not listening. Reload the window to retry.')
          : isLinux ? (portalActive
            ? `Works with VS Code unfocused via desktop portal${portal.trigger ? ` (${portal.trigger})` : ''}.`
            : 'Works while VS Code has focus. Click the key to change it.')
            : 'Bind “Clanker Controller: Dictate” in Keyboard Shortcuts to dictate inside the editor.';

      // Status line (usability / capture feedback)
      const statusEl = $('hotkeyStatus');
      if (statusEl) {
        if (hotkeyCaptureMsg) {
          statusEl.hidden = false;
          statusEl.className = `cs-hotkey-status is-${hotkeyCaptureMsg.ok ? (hotkeyCaptureMsg.altGr ? 'warn' : 'ok') : 'error'}`;
          statusEl.textContent = hotkeyCaptureMsg.ok
            ? (hotkeyCaptureMsg.altGr ? `Usable · Ctrl+Alt combinations can type AltGr characters on some layouts` : `Usable`)
            : hotkeyCaptureMsg.message;
        } else if (state.hotkey) {
          const warnCount = (hotkeyConflictsState || state.conflicts)?.conflicts?.filter((c) => c.severity === 'warn').length || 0;
          statusEl.hidden = false;
          statusEl.className = `cs-hotkey-status is-${warnCount ? 'warn' : 'ok'}`;
          statusEl.textContent = warnCount
            ? `${warnCount} possible conflict${warnCount === 1 ? '' : 's'} below · the hotkey still works`
            : 'Usable · no conflicts found';
        } else {
          statusEl.hidden = true;
          statusEl.textContent = '';
        }
      }

      // Linux portal + script fallback controls
      const linuxBox = $('hotkeyLinux');
      if (linuxBox) {
        linuxBox.hidden = !isLinux;
        if (isLinux) {
          const scriptPath = layers.socket?.scriptPath || '~/.clanker/clanker-dictate';
          const portalReasons = {
            cancelled: 'You declined the desktop shortcut dialog. Click below to try again, or use the script fallback.',
            'no-interface': 'This desktop does not expose the GlobalShortcuts portal. Bind a shortcut to the script instead.',
            'no-portal': 'No desktop portal found. Bind a shortcut to the script instead.',
            'python-gi-missing': 'python3-gi is missing for the portal helper. Bind a shortcut to the script instead.',
            'desktop-entry-missing': 'The desktop did not accept Clanker’s app ID. Click Set up to rewrite the desktop entry.',
            'app-id-rejected': 'The desktop rejected the portal app ID. Use the script shortcut below.',
            unbound: 'Portal connected, but no key is assigned yet.',
          };
          $('hotkeyLinuxText').textContent = portalActive
            ? `Desktop portal active (${portal.trigger || 'bound'}).${portal.release === 'unsupported' ? ' Press to talk only in background.' : ' Hold to talk supported.'}`
            : portal.state === 'binding' ? 'Waiting for desktop shortcut dialog…'
              : portalReasons[portal.reason] || 'Dictate while VS Code is in the background. Let the desktop portal assign the key, or bind a KDE or GNOME shortcut to the dictate script.';
          $('hotkeyPortalSetup').hidden = portalActive || portal.reason === 'no-interface' || portal.reason === 'no-portal' || portal.reason === 'python-gi-missing';
          $('hotkeyPortalSetup').textContent = portal.reason === 'cancelled' ? 'Ask desktop again' : 'Set up global shortcut';
          $('hotkeyPortalChange').hidden = !(portalActive || portal.state === 'unbound') || !(portal.portalVersion >= 2);
          $('hotkeyLinuxSteps').hidden = portalActive;
          $('hotkeyLinuxStepsText').textContent = `KDE Plasma: System Settings → Keyboard → Shortcuts → Add New → Command → ${scriptPath}. GNOME: Settings → Keyboard → Custom Shortcuts → Command: ${scriptPath}.`;
        }
      }

      // Hold mode works in the Clanker window on every platform (via keydown/keyup), and globally on Windows
      // or Linux with the Desktop GlobalShortcuts portal active.
      const globalHold = isWin || (portalActive && portal.release !== 'unsupported');
      for (const pill of modePills) {
        pill.classList.toggle('active', pill.dataset.mode === state.mode);
        if (pill.dataset.mode === 'hold') pill.disabled = false;
      }
      $('modeDesc').textContent = state.mode === 'hold'
        ? (globalHold
          ? 'Hold the key while speaking, release to send. Works globally and while Clanker has focus.'
          : 'Hold the key while speaking, release to send. Works while Clanker has focus; set up the global shortcut above for background use.')
        : MODE_TEXT.toggle;

      renderHotkeyConflicts();
      renderProbeUi();
      $('voiceSounds').setAttribute('aria-checked', String(state.sounds));
      $('soundVoiceSounds').setAttribute('aria-checked', String(state.sounds));
      $('voicePauseMedia').setAttribute('aria-checked', String(state.pauseMedia !== false));
      $('soundPauseMedia').setAttribute('aria-checked', String(state.pauseMedia !== false));
      updateSoundTabMeta();
      renderMics();
      renderVoiceEngine(state);
      renderGroq(state.groq);
    }

    function stopCapture() {
      capturing = false;
      captureEndedAt = Date.now();
      hotkeyBtn.classList.remove('is-listening');
      renderVoice();
    }
    // Captured before anything else hears the keys (the popup's own Esc included), while the button is listening.
    // In Test mode, observe WITHOUT preventDefault so VS Code's own keybinding can fire!
    window.addEventListener('keydown', (event) => {
      if (probeState?.active && !capturing) {
        if (event.key === 'Escape') { clearProbeUi({ notifyHost: true }); return; }
        probeState.sawKey = true;
        return;
      }
      if (!capturing) return;
      if (event.repeat || event.isComposing) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key === 'Escape') { hotkeyCaptureMsg = null; stopCapture(); return; }
      if (event.key === 'Backspace' || event.key === 'Delete') {
        hotkeyCaptureMsg = null;
        hotkeyConflictsState = null;
        vscode.postMessage({ type: 'setVoiceHotkey', hotkey: '' });
        stopCapture();
        return;
      }
      const res = window.voiceHotkey.classify ? window.voiceHotkey.classify(event) : { ok: Boolean(window.voiceHotkey.fromKeyEvent(event)), combo: window.voiceHotkey.fromKeyEvent(event), message: 'Add Ctrl, Alt or Win (an F key works alone).' };
      if (res.reason === 'modifier-only') {
        hotkeyBtn.textContent = `${res.mods.join(' + ')} + …`;
        return;
      }
      hotkeyCaptureMsg = res;
      if (res.ok && res.combo) {
        conflictsExpanded = false;
        vscode.postMessage({ type: 'setVoiceHotkey', hotkey: res.combo });
        vscode.postMessage({ type: 'checkHotkeyConflicts', hotkey: res.combo });
        stopCapture();
      } else {
        renderVoice();
      }
    }, true);
    hotkeyBtn.addEventListener('click', () => {
      if (Date.now() - captureEndedAt < 400) return; // the key that ended the capture, released on the button
      if (probeState?.active) clearProbeUi({ notifyHost: true });
      capturing = !capturing;
      hotkeyCaptureMsg = null;
      hotkeyBtn.classList.toggle('is-listening', capturing);
      renderVoice();
    });
    hotkeyBtn.addEventListener('blur', () => { if (capturing) stopCapture(); });
    $('hotkeyClear').addEventListener('click', () => { hotkeyCaptureMsg = null; hotkeyConflictsState = null; vscode.postMessage({ type: 'setVoiceHotkey', hotkey: '' }); });
    $('hotkeyTest')?.addEventListener('click', () => {
      if (probeState?.active) { clearProbeUi({ notifyHost: true }); return; }
      if (capturing) stopCapture();
      probeState = {
        active: true,
        deadline: Date.now() + 15000,
        hits: new Map(),
        sawKey: false,
        error: '',
        timer: setInterval(() => {
          if (!probeState) return;
          if (Date.now() >= probeState.deadline) {
            clearInterval(probeState.timer);
            probeState.timer = null;
            probeState.active = false;
          }
          renderProbeUi();
        }, 500),
      };
      vscode.postMessage({ type: 'hotkeyProbeStart' });
      renderProbeUi();
    });
    $('hotkeyPortalSetup')?.addEventListener('click', () => vscode.postMessage({ type: 'setupLinuxPortal', hotkey: voiceState?.hotkey || '', configure: false }));
    $('hotkeyPortalChange')?.addEventListener('click', () => vscode.postMessage({ type: 'setupLinuxPortal', hotkey: voiceState?.hotkey || '', configure: true }));
    $('hotkeyCopyScript')?.addEventListener('click', () => {
      const p = voiceState?.layers?.socket?.scriptPath || '~/.clanker/clanker-dictate';
      copyText(p, () => {
        const btn = $('hotkeyCopyScript');
        const prev = btn.textContent;
        btn.textContent = 'Copied';
        setTimeout(() => { btn.textContent = prev; }, 1400);
      });
    });
    $('hotkeyEditorLink')?.addEventListener('click', () => vscode.postMessage({ type: 'openKeybindings', query: 'aiChatPanel.dictateToggle' }));
    for (const pill of modePills) {
      pill.addEventListener('click', () => {
        for (const p of modePills) p.classList.toggle('active', p === pill);
        $('modeDesc').textContent = MODE_TEXT[pill.dataset.mode];
        vscode.postMessage({ type: 'setVoiceMode', mode: pill.dataset.mode });
      });
    }
    $('voiceSounds').addEventListener('click', () => {
      const on = $('voiceSounds').getAttribute('aria-checked') !== 'true';
      $('voiceSounds').setAttribute('aria-checked', String(on));
      $('soundVoiceSounds').setAttribute('aria-checked', String(on));
      updateSoundTabMeta();
      vscode.postMessage({ type: 'setVoiceSounds', enabled: on });
    });
    $('voicePauseMedia').addEventListener('click', () => {
      const on = $('voicePauseMedia').getAttribute('aria-checked') !== 'true';
      $('voicePauseMedia').setAttribute('aria-checked', String(on));
      $('soundPauseMedia').setAttribute('aria-checked', String(on));
      voiceState = { ...voiceState, pauseMedia: on };
      vscode.postMessage({ type: 'setVoicePauseMedia', enabled: on });
    });
    for (const pill of deliveryPills) {
      pill.addEventListener('click', () => {
        const mode = pill.dataset.delivery === 'live' ? 'live' : 'formatted';
        voiceState = { ...(voiceState || {}), transcriptionMode: mode };
        renderVoiceEngine(voiceState);
        vscode.postMessage({ type: 'setVoiceTranscriptionMode', mode });
      });
    }
    for (const pill of providerPills) {
      pill.addEventListener('click', () => {
        const raw = pill.dataset.provider;
        const provider = ['groq', 'cloudflare', 'custom', 'local'].includes(raw) ? raw : 'groq';
        voiceState = { ...(voiceState || {}), provider };
        renderVoiceEngine(voiceState);
        vscode.postMessage({ type: 'setVoiceProvider', provider });
      });
    }
    let voiceServerScannedOnce = false;
    let lastDiscoveredVoiceServers = [];
    const renderDiscoveredVoiceServers = (servers) => {
      lastDiscoveredVoiceServers = Array.isArray(servers) ? servers : [];
      const box = $('voiceServerDiscovered');
      if (!box) return;
      if (!lastDiscoveredVoiceServers.length) {
        box.hidden = true;
        box.replaceChildren();
        return;
      }
      const activeUrl = ($('customProviderUrl')?.value || voiceState?.customProvider?.baseUrl || '').trim().replace(/\/+$/, '');
      const nodes = lastDiscoveredVoiceServers.map((srv) => {
        const row = document.createElement('div');
        const isCurrent = Boolean(activeUrl && srv.baseUrl.replace(/\/+$/, '') === activeUrl);
        row.className = `cs-voice-found-row${isCurrent ? ' is-current' : ''}`;
        const hostAddr = srv.baseUrl.replace(/^https?:\/\//, '').replace(/\/v1$/, '');
        const info = document.createElement('div');
        info.className = 'cs-voice-found-info';
        const dot = document.createElement('span');
        dot.className = `cs-voice-found-dot${srv.ready ? ' is-ready' : ''}`;
        const text = document.createElement('div');
        text.className = 'cs-voice-found-text';
        const top = document.createElement('div');
        top.className = 'cs-voice-found-top';
        const name = document.createElement('span');
        name.className = 'cs-voice-found-name';
        name.textContent = srv.hostLabel || hostAddr;
        const model = document.createElement('span');
        model.className = 'cs-voice-found-model';
        model.textContent = srv.label || 'Voice Server';
        top.append(name, model);
        const sub = document.createElement('span');
        sub.className = 'cs-voice-found-meta';
        sub.textContent = hostAddr;
        text.append(top, sub);
        info.append(dot, text);
        const right = document.createElement('div');
        right.className = 'cs-voice-found-right';
        if (typeof srv.latencyMs === 'number') {
          const ping = document.createElement('span');
          ping.className = 'cs-voice-found-ping';
          ping.textContent = `${srv.latencyMs} ms`;
          right.append(ping);
        }
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = isCurrent ? 'cs-btn is-quiet is-small cs-voice-found-active' : 'cs-btn is-primary is-small';
        btn.textContent = isCurrent ? 'Connected' : 'Use';
        btn.disabled = isCurrent;
        btn.addEventListener('click', () => {
          $('customProviderUrl').value = srv.baseUrl;
          if (srv.model) $('customProviderWhisper').value = srv.model;
          connectCustomProvider(srv.baseUrl);
        });
        right.append(btn);
        row.append(info, right);
        return row;
      });
      box.replaceChildren(...nodes);
      box.hidden = false;
    };
    const saveCustomProvider = () => {
      $('customProviderSave').disabled = true;
      $('customProviderStatus').className = 'cs-status';
      $('customProviderStatus').textContent = 'Saving overrides…';
      vscode.postMessage({
        type: 'saveCustomProvider',
        baseUrl: $('customProviderUrl').value,
        apiKey: $('customProviderKey').value,
        whisperModel: $('customProviderWhisper').value,
        chatModel: $('customProviderChat').value,
      });
    };
    const connectCustomProvider = (overrideUrl?: string) => {
      const url = typeof overrideUrl === 'string' ? overrideUrl : $('customProviderUrl').value;
      if ($('customProviderConnect')) $('customProviderConnect').disabled = true;
      if ($('customProviderSave')) $('customProviderSave').disabled = true;
      $('customProviderStatus').className = 'cs-status';
      $('customProviderStatus').textContent = 'Connecting to voice server…';
      vscode.postMessage({
        type: 'testCustomProvider',
        baseUrl: url,
        apiKey: $('customProviderKey').value,
        whisperModel: $('customProviderWhisper').value,
        chatModel: $('customProviderChat').value,
        autoSave: true,
      });
    };
    const scanVoiceServers = () => {
      const btn = $('customProviderScan');
      if (btn) { btn.disabled = true; btn.textContent = 'Scanning…'; }
      $('customProviderStatus').className = 'cs-status';
      $('customProviderStatus').textContent = 'Scanning this computer and paired devices on port 8378…';
      vscode.postMessage({ type: 'discoverCustomProviders' });
    };
    $('customProviderSave').addEventListener('click', saveCustomProvider);
    $('customProviderConnect')?.addEventListener('click', () => connectCustomProvider());
    $('customProviderScan')?.addEventListener('click', scanVoiceServers);
    $('customProviderUrl')?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        connectCustomProvider();
      }
    });
    $('customProviderKey')?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        connectCustomProvider();
      }
    });
    $('customProviderClearKey').addEventListener('click', () => {
      vscode.postMessage({ type: 'clearCustomProviderKey' });
    });
    const wireCopyCmd = (btnRole: string, codeRole: string) => {
      const btn = $(btnRole);
      const code = $(codeRole);
      if (!btn || !code) return;
      btn.addEventListener('click', () => {
        const text = code.textContent || '';
        if (navigator.clipboard?.writeText) void navigator.clipboard.writeText(text).catch(() => {});
        const prev = btn.textContent;
        btn.textContent = 'Copied';
        setTimeout(() => { btn.textContent = prev; }, 1400);
      });
    };
    wireCopyCmd('voiceServerCopyDocker', 'voiceServerDockerCmd');
    wireCopyCmd('voiceServerCopyNode', 'voiceServerNodeCmd');
    $('voiceGroqModel').addEventListener('change', () => {
      const model = $('voiceGroqModel').value;
      voiceState = { ...(voiceState || {}), groqModel: model };
      vscode.postMessage({ type: 'setVoiceGroqModel', model });
    });
    $('voiceCloudflareModel')?.addEventListener('change', () => {
      const model = $('voiceCloudflareModel').value;
      voiceState = { ...(voiceState || {}), cloudflareModel: model };
      vscode.postMessage({ type: 'setVoiceCloudflareModel', model });
    });
    const selectLocalModel = (model: string) => {
      if (!model || voiceState?.localStt?.busy) return;
      voiceState = { ...(voiceState || {}), localModel: model };
      renderVoiceEngine(voiceState);
      vscode.postMessage({ type: 'setVoiceLocalModel', model });
    };
    $('voiceLocalModel').addEventListener('click', (event) => {
      const row = (event.target as HTMLElement)?.closest?.('.cs-vm-row') as HTMLElement | null;
      if (row?.dataset.modelId) selectLocalModel(row.dataset.modelId);
    });
    $('voiceLocalModel').addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return;
      const rows: HTMLButtonElement[] = [...$('voiceLocalModel').querySelectorAll('.cs-vm-row:not(:disabled)')];
      if (!rows.length) return;
      const current = rows.findIndex((row) => row.dataset.modelId === $('voiceLocalModel').dataset.selected);
      const nextIndex = event.key === 'Home' ? 0
        : event.key === 'End' ? rows.length - 1
          : (current + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
      event.preventDefault();
      const target = rows[nextIndex];
      if (target?.dataset.modelId) {
        selectLocalModel(target.dataset.modelId);
        ($('voiceLocalModel').querySelector(`.cs-vm-row[data-model-id="${CSS.escape(target.dataset.modelId)}"]`) as HTMLElement | null)?.focus();
      }
    });
    $('voiceLocalInstall').addEventListener('click', () => {
      const model = $('voiceLocalModel').dataset.selected || DEFAULT_LOCAL_MODEL_ID;
      vscode.postMessage({ type: 'installLocalStt', model });
    });
    $('voiceLocalRemove').addEventListener('click', () => {
      const model = $('voiceLocalModel').dataset.selected || DEFAULT_LOCAL_MODEL_ID;
      vscode.postMessage({ type: 'removeLocalSttModel', model });
    });

    const groqStatus = (text, state = '') => { $('groqStatus').className = `cs-status${state ? ` is-${state}` : ''}`; $('groqStatus').textContent = text; };
    function saveGroqKey() {
      if (!$('groqKey').value.trim()) { groqStatus('Paste a key first.', 'error'); return; }
      $('groqSave').disabled = true;
      groqStatus('Checking the key with Groq…');
      vscode.postMessage({ type: 'saveGroqKey', key: $('groqKey').value });
    }
    $('groqSave').addEventListener('click', saveGroqKey);
    $('groqKey').addEventListener('keydown', (event) => { if (event.key === 'Enter') saveGroqKey(); });
    $('groqRemove').addEventListener('click', () => { groqStatus('Key removed.'); vscode.postMessage({ type: 'clearGroqKey' }); });
    $('groqGetKey').addEventListener('click', () => vscode.postMessage({ type: 'openGroqConsole' }));
    $('groqUsagePage').addEventListener('click', () => vscode.postMessage({ type: 'openGroqConsole', page: 'usage' }));
    $('groqCheck').addEventListener('click', () => {
      $('groqCheck').disabled = true;
      $('groqCheck').querySelector('span').textContent = 'Checking…';
      vscode.postMessage({ type: 'checkGroqUsage' });
    });
    // The settings file's outcome, in the status line under its row: what changed, what was held back, or what is wrong.
    function settingsFileResult(payload) {
      if (useDevIsland) {
        if (devIslandMounted) window.ClankerUi.settingsDeveloper.setSettingsFileResult(payload);
        else pendingDevSettingsFileResult = payload;
        return;
      }
      const { action, ok, applied = [], skipped = [], errors = [], path } = payload;
      if (action === 'recommend') {
        const button = $('applyRecommendedSettings');
        button.disabled = false;
        const status = $('recommendedSettingsStatus');
        const text = applied.length ? `Applied ${applied.length} ${applied.length === 1 ? 'recommendation' : 'recommendations'}.`
          : ok ? 'Recommended settings are up to date.' : 'Could not apply recommendations.';
        status.textContent = [text, skipped.length ? 'Your configured settings were kept.' : '', ...errors].filter(Boolean).join(' ');
        status.classList.toggle('is-error', !ok);
        status.classList.toggle('is-ok', ok);
        return;
      }
      const el = $('settingsFileStatus');
      const name = (key) => key.replace('aiChatPanel.', '');
      const base = (path || '').split(/[\\/]/).pop();
      const lines = [];
      if (!ok) lines.push(action === 'export' || action === 'edit' ? errors[0] : `${action === 'import' ? 'Import' : 'The settings file'} changed nothing${errors.length ? ':' : '.'}`, ...(action === 'export' || action === 'edit' ? [] : errors.slice(0, 3)));
      else if (action === 'export') lines.push(`Exported to ${base}.`);
      else if (action === 'edit') lines.push('Opened. Save the file to apply your changes.');
      else lines.push(applied.length ? `${action === 'import' ? 'Imported' : 'Applied from the file'}: ${applied.map(name).join(', ')}.` : 'No changes: every value already matches.');
      if (!ok && skipped.length) lines.push(`Held back: ${skipped.map(name).join(', ')}.`);
      if (ok && skipped.length) lines.push(`Held back (use Import to change): ${skipped.map(name).join(', ')}.`);
      if (!ok && errors.length > 3) lines.push(`…and ${errors.length - 3} more.`);
      el.textContent = lines.join(' ');
      el.classList.toggle('is-ok', ok && !skipped.length);
      el.classList.toggle('is-error', !ok);
    }
    // Reset & repair: Repair runs at once (it only fixes); Reset asks first, in place, and says where the old settings went.
    const repairBusy = (busy) => {
      $('repairClanker').disabled = busy; $('resetClanker').disabled = busy;
      $('repairClanker').querySelector('span').textContent = busy ? 'Working…' : 'Repair';
    };
    function repairResult(payload) {
      if (useDevIsland) {
        if (devIslandMounted) window.ClankerUi.settingsDeveloper.setRepairResult(payload);
        else pendingDevRepairResult = payload;
        return;
      }
      const { action, ok, fixed = [], errors = [], backup } = payload;
      repairBusy(false);
      const el = $('repairStatus');
      const lines = [];
      if (action === 'reset') lines.push(ok ? `Reset: ${fixed[0]}.${backup ? ` Your old settings are saved as ${backup} (Import restores them).` : ''}` : `Reset did not finish: ${errors[0] || 'unknown error'}.`);
      else if (!ok) lines.push(`Repair hit a problem: ${errors.join('; ')}.`, ...(fixed.length ? [`Fixed so far: ${fixed.join('; ')}.`] : []));
      else lines.push(fixed.length ? `Repaired: ${fixed.join('; ')}. CLI paths and models are being looked up again.` : 'Nothing was broken. CLI paths and models are being looked up again.');
      el.textContent = lines.join(' ');
      el.classList.toggle('is-ok', ok);
      el.classList.toggle('is-error', !ok);
    }
    if (!useDevIsland) {
      $('applyRecommendedSettings').addEventListener('click', () => {
        $('applyRecommendedSettings').disabled = true;
        $('recommendedSettingsStatus').textContent = 'Applying recommendations…';
        vscode.postMessage({ type: 'applyRecommendedSettings' });
      });
      $('repairClanker').addEventListener('click', () => {
        repairBusy(true);
        $('repairStatus').textContent = ''; $('repairStatus').classList.remove('is-ok', 'is-error');
        vscode.postMessage({ type: 'repairClanker' });
      });
      $('resetClanker').addEventListener('click', () => {
        const row = $('resetClanker').closest('.cs-card');
        if (row.querySelector('.cs-confirm[data-for="reset"]')) return;
        const panel = document.createElement('div');
        panel.className = 'cs-confirm'; panel.dataset.for = 'reset'; panel.setAttribute('role', 'alertdialog');
        panel.innerHTML = `<span class="cs-confirm-icon">${ICON.reset}</span><div class="cs-confirm-text"><b>Reset every Clanker setting?</b><span>Models, hotkeys, paths, composer pins and queue height return to their defaults. Chats, projects and accounts stay. The old settings are saved to a file first.</span></div><div class="cs-confirm-actions"><button class="cs-btn is-small" data-act="cancel" type="button">Cancel</button><button class="cs-btn is-small is-danger" data-act="reset" type="button">Reset</button></div>`;
        const close = () => { panel.remove(); $('resetClanker').focus({ preventScroll: true }); };
        panel.querySelector('[data-act="cancel"]').addEventListener('click', close);
        panel.querySelector('[data-act="reset"]').addEventListener('click', () => {
          panel.remove(); repairBusy(true);
          $('repairStatus').textContent = 'Resetting…'; $('repairStatus').classList.remove('is-ok', 'is-error');
          vscode.postMessage({ type: 'resetClanker' });
        });
        panel.addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.stopPropagation(); close(); } });
        row.append(panel);
        panel.querySelector<HTMLElement>('[data-act="cancel"]').focus({ preventScroll: true });
      });
    }
    let colabState: any = null;
    function renderColab(data: any) {
      if (!data) return;
      colabState = data;
      const accounts = Array.isArray(data.accounts) ? data.accounts : [];
      const count = accounts.length;
      const signingIn = Boolean(data.signingIn);
      const installing = Boolean(data.installing);
      const checking = Boolean(data.checking);
      const busyNow = signingIn || installing;
      const totalCcu = accounts.reduce((sum: number, a: any) => sum + (typeof a.usage?.balance === 'number' ? a.usage.balance : 0), 0);
      const hasBalance = accounts.some((a: any) => typeof a.usage?.balance === 'number');

      const tag = $('colabTag');
      if (installing) { tag.textContent = 'Installing…'; tag.className = 'cs-state'; }
      else if (signingIn) { tag.textContent = 'Signing in…'; tag.className = 'cs-state'; }
      else if (count > 0) { tag.textContent = `${count} account${count === 1 ? '' : 's'}`; tag.className = 'cs-state is-ok'; }
      else { tag.textContent = 'Not signed in'; tag.className = 'cs-state is-warn'; }

      const dot = $('colabDot');
      if (dot) dot.className = `cs-dot ${count > 0 ? 'is-ok' : 'is-warn'}`;

      const sub = $('colabSub');
      if (sub) {
        sub.textContent = count > 0
          ? `${count} Google account${count === 1 ? '' : 's'}${hasBalance ? ` · ${totalCcu.toFixed(1).replace(/\.0$/, '')} CCU` : ''} · Parallel GPU rendering`
          : 'Cloud GPUs · Parallel Blender rendering — sign in with Google';
      }

      const listEl = $('colabList');
      listEl.hidden = count === 0;
      if (count > 0) {
        listEl.replaceChildren(...accounts.map((acct: any) => {
          const row = document.createElement('div');
          row.className = 'cs-colab-row';
          row.dataset.account = acct.name;
          const info = document.createElement('div');
          info.className = 'cs-colab-info';
          const primary = document.createElement('span');
          primary.className = 'cs-colab-email';
          primary.textContent = acct.email || acct.name;
          info.append(primary);
          if (acct.email && acct.name && acct.email !== acct.name) {
            const slug = document.createElement('span');
            slug.className = 'cs-colab-slug';
            slug.textContent = acct.name;
            info.append(slug);
          }
          const meta = document.createElement('div');
          meta.className = 'cs-colab-meta';
          if (acct.usage && (typeof acct.usage.balance === 'number' || typeof acct.usage.activeAssignments === 'number')) {
            const pill = document.createElement('span');
            pill.className = `cs-colab-usage${acct.usage.activeAssignments ? ' is-active' : ''}`;
            const parts: string[] = [];
            if (typeof acct.usage.balance === 'number') parts.push(`${acct.usage.balance.toFixed(1).replace(/\.0$/, '')} CCU`);
            if (typeof acct.usage.activeAssignments === 'number') {
              parts.push(acct.usage.activeAssignments > 0 ? `${acct.usage.activeAssignments} GPU active` : 'Idle');
            }
            pill.textContent = parts.join(' · ');
            meta.append(pill);
          }
          const reauthBtn = document.createElement('button');
          reauthBtn.type = 'button';
          reauthBtn.className = 'cs-btn is-small is-quiet';
          reauthBtn.textContent = 'Re-sign in';
          reauthBtn.disabled = busyNow;
          reauthBtn.addEventListener('click', () => vscode.postMessage({ type: 'colabSignIn', name: acct.name }));
          const rmBtn = document.createElement('button');
          rmBtn.type = 'button';
          rmBtn.className = 'cs-btn is-small is-quiet is-danger';
          rmBtn.textContent = 'Remove';
          rmBtn.disabled = busyNow;
          rmBtn.addEventListener('click', () => vscode.postMessage({ type: 'colabRemoveAccount', name: acct.name }));
          meta.append(reauthBtn, rmBtn);
          row.append(info, meta);
          return row;
        }));
      } else {
        listEl.replaceChildren();
      }

      const signInBtn = $('colabSignIn');
      signInBtn.disabled = busyNow;
      signInBtn.textContent = installing
        ? 'Installing Colab CLI…'
        : signingIn
          ? 'Waiting for Google…'
          : count > 0
            ? 'Add Google account'
            : 'Sign in with Google';

      const checkBtn = $('colabCheckUsage');
      checkBtn.hidden = count === 0 || busyNow;
      checkBtn.disabled = checking || busyNow;
      checkBtn.querySelector('span').textContent = checking ? 'Checking…' : 'Check usage';

      $('colabOpenUrl').hidden = !signingIn || !data.authUrl;
      $('colabCopyUrl').hidden = !signingIn || !data.authUrl;
      $('colabCancel').hidden = !signingIn;

      const status = $('colabStatus');
      if (data.error) {
        status.className = 'cs-status is-error';
        status.textContent = data.error;
      } else if (data.status) {
        status.className = `cs-status${!busyNow && count > 0 ? ' is-ok' : ''}`;
        status.textContent = data.status;
      } else {
        status.className = 'cs-status';
        status.textContent = '';
      }
    }
    $('colabSignIn').addEventListener('click', () => vscode.postMessage({ type: 'colabSignIn' }));
    $('colabCancel').addEventListener('click', () => vscode.postMessage({ type: 'colabCancelSignIn' }));
    $('colabOpenUrl').addEventListener('click', () => vscode.postMessage({ type: 'colabOpenAuthUrl' }));
    $('colabCopyUrl').addEventListener('click', () => {
      vscode.postMessage({ type: 'colabCopyAuthUrl' });
      const status = $('colabStatus');
      status.className = 'cs-status is-ok';
      status.textContent = 'Sign-in link copied to clipboard.';
    });
    $('colabCheckUsage').addEventListener('click', () => {
      if (colabState) renderColab({ ...colabState, checking: true });
      vscode.postMessage({ type: 'colabCheckUsage' });
    });

    function groqResult({ action, ok, error }) {
      if (action === 'save') {
        $('groqSave').disabled = false;
        groqStatus(ok ? 'Key saved. Background tasks now use your account.' : error, ok ? 'ok' : 'error');
        if (ok) $('groqKey').value = '';
      } else {
        $('groqCheck').disabled = false;
        $('groqCheck').querySelector('span').textContent = 'Check now';
        groqStatus(ok ? '' : `Could not check: ${error}`, ok ? '' : 'error');
      }
    }
    function customProviderDiscovered({ servers }) {
      const btn = $('customProviderScan');
      const wasManual = Boolean(btn?.disabled);
      if (btn) { btn.disabled = false; btn.textContent = 'Scan'; }
      renderDiscoveredVoiceServers(servers);
      if (wasManual) {
        const el = $('customProviderStatus');
        if (Array.isArray(servers) && servers.length) {
          el.className = 'cs-status is-ok';
          el.textContent = `Found ${servers.length} running voice server${servers.length === 1 ? '' : 's'}. Click Use to connect.`;
        } else {
          el.className = 'cs-status';
          el.textContent = 'No voice server responded on localhost or paired peers (port 8378). Paste its address above.';
        }
      }
    }
    function customProviderResult({ action, ok, error, latencyMs, model, label, normalizedBaseUrl, engine, needsAuth, saved }) {
      if ($('customProviderSave')) $('customProviderSave').disabled = false;
      if ($('customProviderConnect')) $('customProviderConnect').disabled = false;
      const el = $('customProviderStatus');
      const tag = $('customProviderTag');
      if (action === 'clear') {
        el.className = 'cs-status is-ok';
        el.textContent = 'Saved API key removed.';
        return;
      }
      if (action === 'connect' || action === 'test') {
        if (tag) tag.dataset.tested = '1';
        if (ok) {
          if (normalizedBaseUrl && $('customProviderUrl')) $('customProviderUrl').value = normalizedBaseUrl;
          const whisperInput = $('customProviderWhisper');
          if (model && whisperInput && (!whisperInput.value.trim() || whisperInput.value.trim() === 'whisper-1')) {
            whisperInput.value = model;
          }
          if (saved) $('customProviderKey').value = '';
          const detail = [label || model || 'Connected', typeof latencyMs === 'number' ? `${latencyMs} ms` : ''].filter(Boolean).join(' · ');
          if (tag) setTag(tag, 'ok', engine === 'parakeet' ? `Connected · ${label || 'Parakeet'}` : 'Connected');
          el.className = 'cs-status is-ok';
          el.textContent = saved ? `Connected & saved (${detail}).` : `Connected (${detail}).`;
          if (lastDiscoveredVoiceServers.length) renderDiscoveredVoiceServers(lastDiscoveredVoiceServers);
        } else {
          if (tag) setTag(tag, 'err', needsAuth ? 'Auth required' : 'Unreachable');
          el.className = 'cs-status is-error';
          el.textContent = error || 'Could not reach voice server.';
          if (needsAuth) {
            const adv = $('voiceServerAdvanced') as HTMLDetailsElement | null;
            if (adv) adv.open = true;
            $('customProviderKey')?.focus();
          }
        }
        return;
      }
      el.className = `cs-status${ok ? ' is-ok' : ' is-error'}`;
      el.textContent = ok ? 'Voice server overrides saved.' : (error || 'Could not save server settings.');
      if (ok) {
        if (normalizedBaseUrl && $('customProviderUrl')) $('customProviderUrl').value = normalizedBaseUrl;
        $('customProviderKey').value = '';
        if (tag) delete tag.dataset.tested;
      }
    }
    function localSpeech(state) {
      const stt = state?.localStt;
      localVoiceActive = state?.provider === 'local';
      whisperInstall.hidden = !localVoiceActive || stt?.ready === true;
      whisperInstall.disabled = Boolean(stt?.busy);
      whisperInstall.classList.toggle('is-primary', activeLocalModel !== '');
      whisperInstall.textContent = stt?.busy ? 'Installing speech model…' : stt?.error ? 'Retry speech model install' : 'Install speech model';
      whisperInstall.title = stt?.error || '';
      renderLocalActions();
    }
    function voice(state) {
      voiceState = state;
      localSpeech(state);
      const prov = state?.provider === 'local' ? 'Local' : 'Groq';
      setTabMeta('tabMetaVoice', state?.hotkey ? `${prov} · ${state.hotkey}` : prov);
      renderVoice();
    }
    function micDevices(devices, automatic = '') { micList = devices; micAuto = automatic; renderMics(); }

    // Dictionary: every project has its own words and a few shared ones work in all of them. The list shows one dictionary
    // at a time (or all), searchable. The host owns the file and answers every action with the whole list, so what an AI
    // wrote into it shows up the same way. The limits and the project list arrive with the data.
    const dictStatus = (text, state = '') => { $('dictStatus').className = `cs-status${state ? ` is-${state}` : ''}`; $('dictStatus').textContent = text; };
    const SCOPE_ALL = '*';
    let dictEntries = [];
    let dictUsage = null;
    let dictProjects = [];        // the project list (projectIcons)
    let dictKnown = [];           // the dictionary's own view of it: { id, name, hasFolder }
    let dictCurrent = '';         // the project of the chat window in front
    let dictScope = null;         // SCOPE_ALL, '' (the shared words) or a project id; chosen when the first list arrives
    let dictSuggestions = { add: [], share: [] };
    let dictAutoScan = false;
    let dictReport = [];
    let dictEditing = null;
    let dictReveal = '';
    let dictScanning = false;
    const DICT_ROWS = 300; // a long dictionary is searched, not scrolled: drawing thousands of rows would only slow the window

    const dictProjectList = () => (dictKnown.length ? dictKnown : dictProjects.map((project) => ({ id: project.id, name: project.name, hasFolder: Boolean(project.root) })));
    const dictName = (id) => (id ? dictProjectList().find((project) => project.id === id)?.name || 'Removed project' : 'Shared');
    const dictEditKey = (entry) => `${entry.projectId || ''}|${entry.term}`;
    const dictInScope = (entry) => dictScope === SCOPE_ALL || (entry.projectId || '') === dictScope;
    /** Where a new word goes: the dictionary on show, or, when showing everything, the project in front. */
    const dictTarget = () => (dictScope === SCOPE_ALL ? (dictProjectList().some((project) => project.id === dictCurrent) ? dictCurrent : '') : dictScope);

    function dictRow(entry, showScope) {
      const row = document.createElement('div');
      row.className = 'cs-dict-row';
      row.setAttribute('role', 'listitem');
      row.classList.toggle('is-off', !entry.enabled);
      const owner = entry.projectId || '';
      const startEdit = () => { dictEditing = dictEditKey(entry); renderDictionary(); };
      let label;
      if (dictEditing === dictEditKey(entry)) {
        label = document.createElement('input');
        label.className = 'cs-field cs-dict-edit'; label.type = 'text'; label.maxLength = 60; label.value = entry.term;
        label.spellcheck = false; label.setAttribute('aria-label', `Rename ${entry.term}`);
        const finish = (save) => {
          if (dictEditing !== dictEditKey(entry)) return;
          dictEditing = null;
          const next = label.value.trim();
          if (save && next && next !== entry.term) vscode.postMessage({ type: 'voiceDictionaryEdit', term: entry.term, projectId: owner, next });
          else renderDictionary();
        };
        label.addEventListener('keydown', (event) => {
          if (event.key === 'Enter') { event.preventDefault(); finish(true); }
          else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(false); }
        });
        label.addEventListener('blur', () => finish(true));
        queueMicrotask(() => { label.focus(); label.select(); });
      } else {
        label = document.createElement('span');
        label.className = 'cs-dict-term'; label.textContent = entry.term; label.title = entry.term;
        label.addEventListener('dblclick', startEdit);
      }
      const main = document.createElement('div');
      main.className = 'cs-dict-main';
      const tags = document.createElement('div');
      tags.className = 'cs-dict-tags';
      main.append(label, tags);
      row.append(main);
      const tag = (text, title, className = '') => {
        const node = document.createElement('span');
        node.className = `cs-dict-source${className ? ` ${className}` : ''}`; node.textContent = text; node.title = title;
        tags.append(node);
      };
      if (showScope) tag(owner ? dictName(owner) : 'Shared', owner ? `Only used when dictating in ${dictName(owner)}` : 'Used in every project', owner ? 'is-project' : 'is-shared');
      if (entry.source === 'scan') tag('scan', `Found by scanning ${entry.project || 'a project'}`);
      else if (entry.source === 'ai') tag('AI', 'Added by an AI');
      tags.hidden = !tags.children.length;
      const toggle = document.createElement('button');
      toggle.type = 'button'; toggle.className = 'cs-switch is-small'; toggle.setAttribute('role', 'switch');
      toggle.setAttribute('aria-checked', String(entry.enabled)); toggle.setAttribute('aria-label', `Use ${entry.term} in dictation`);
      toggle.title = entry.enabled ? 'On: used in dictation' : 'Off: kept, but not used';
      toggle.addEventListener('click', () => vscode.postMessage({ type: 'voiceDictionaryEdit', term: entry.term, projectId: owner, enabled: !entry.enabled }));
      const iconButton = (icon, title, className, onClick) => {
        const button = document.createElement('button');
        button.type = 'button'; button.className = `cs-icon-btn ${className}`; button.innerHTML = icon; button.title = title;
        button.setAttribute('aria-label', `${title} ${entry.term}`);
        button.addEventListener('click', onClick);
        return button;
      };
      const buttons = [];
      const home = owner ? '' : (dictScope !== SCOPE_ALL && dictScope ? dictScope : dictProjectList().some((project) => project.id === dictCurrent) ? dictCurrent : '');
      if (owner) buttons.push(iconButton(ICON.globe, 'Share with every project:', '', () => vscode.postMessage({ type: 'voiceDictionaryMove', term: entry.term, projectId: owner, to: '' })));
      else if (home) buttons.push(iconButton(ICON.folder, `Use only in ${dictName(home)}:`, '', () => vscode.postMessage({ type: 'voiceDictionaryMove', term: entry.term, projectId: '', to: home })));
      const acts = document.createElement('div');
      acts.className = 'cs-dict-acts';
      acts.append(...buttons, iconButton(ICON.pencil, 'Rename', '', startEdit),
        iconButton(ICON.trash, 'Delete', 'is-danger', () => vscode.postMessage({ type: 'voiceDictionaryRemove', term: entry.term, projectId: owner })));
      row.append(toggle, acts);
      if (entry.term === dictReveal) { dictReveal = ''; queueMicrotask(() => row.scrollIntoView({ block: 'nearest' })); }
      return row;
    }

    function renderDictScope() {
      const select = $('dictScope');
      const counts = dictUsage?.byProject || {};
      const shared = dictUsage?.shared ?? dictEntries.filter((entry) => !entry.projectId).length;
      const options = [[SCOPE_ALL, `All words (${dictEntries.length.toLocaleString('en')})`], ['', `Shared by every project (${shared.toLocaleString('en')})`],
        ...dictProjectList().map((project) => [project.id, `${project.name} (${(counts[project.id] || 0).toLocaleString('en')})`])];
      select.replaceChildren(...options.map(([value, text]) => { const option = document.createElement('option'); option.value = value; option.textContent = text; return option; }));
      select.value = dictScope === null ? SCOPE_ALL : dictScope;
    }

    function renderDictSuggestions() {
      const box = $('dictSuggest');
      const items = [...dictSuggestions.share.map((item) => ({ ...item, kind: 'share' })), ...dictSuggestions.add.map((item) => ({ ...item, kind: 'add' }))];
      box.hidden = !items.length;
      if (!items.length) { box.replaceChildren(); return; }
      const head = document.createElement('span');
      head.className = 'cs-dict-suggest-head'; head.textContent = 'Suggested';
      const rows = items.map((item) => {
        const line = document.createElement('div');
        line.className = 'cs-dict-hint'; line.setAttribute('role', 'listitem');
        const text = document.createElement('span');
        text.className = 'cs-dict-hint-text';
        const word = document.createElement('b'); word.textContent = item.term;
        text.append(word, item.kind === 'share' ? ` was used in ${item.projects} projects. Share it with all of them?` : ` came up in ${item.count} of your messages in ${dictName(item.projectId)}. Add it there?`);
        const act = (accept) => vscode.postMessage({ type: 'voiceDictionarySuggestion', kind: item.kind, term: item.term, projectId: item.projectId, accept });
        const yes = document.createElement('button');
        yes.type = 'button'; yes.className = 'cs-btn is-small'; yes.textContent = item.kind === 'share' ? 'Share' : 'Add';
        yes.setAttribute('aria-label', `${yes.textContent} ${item.term}`);
        yes.addEventListener('click', () => act(true));
        const no = document.createElement('button');
        no.type = 'button'; no.className = 'cs-icon-btn'; no.innerHTML = ICON.close; no.title = 'Dismiss'; no.setAttribute('aria-label', `Dismiss ${item.term}`);
        no.addEventListener('click', () => act(false));
        line.append(text, yes, no);
        return line;
      });
      box.replaceChildren(head, ...rows);
    }

    function renderDictionary() {
      const limits = dictUsage?.limits || {};
      const query = $('dictSearch').value.trim().toLowerCase();
      renderDictScope();
      const scoped = dictEntries.filter(dictInScope);
      const shown = scoped.filter((entry) => !query || entry.term.toLowerCase().includes(query));
      const nearFull = limits.entries && dictEntries.length >= limits.entries * 0.95; // the count is only worth a number when the file is about to refuse words
      setTag($('dictTag'), nearFull ? 'warn' : '', nearFull ? `${dictEntries.length.toLocaleString('en')} / ${limits.entries.toLocaleString('en')}` : `${scoped.length.toLocaleString('en')} words`);
      const target = dictTarget();
      $('dictNew').placeholder = target ? `Add a word for ${dictName(target)}…` : 'Add a shared word or name…';
      $('dictDesc').textContent = dictScope === SCOPE_ALL ? 'Every project has its own words, plus a few shared ones.'
        : dictScope ? `Used only when dictating in ${dictName(dictScope)}, with a few shared words.` : 'Used in every project, but only a few fit each recording.';
      if (shown.length) {
        const visible = shown.slice(0, DICT_ROWS);
        const fresh = shown.find((entry) => entry.term === dictReveal);
        if (fresh && !visible.includes(fresh)) visible.push(fresh); // a word just added always shows
        const rows = visible.map((entry) => dictRow(entry, dictScope === SCOPE_ALL));
        if (shown.length > visible.length) {
          const more = document.createElement('p');
          more.className = 'cs-dict-empty';
          more.textContent = `${(shown.length - visible.length).toLocaleString('en')} more. Search to find a word.`;
          rows.push(more);
        }
        $('dictList').replaceChildren(...rows);
      }
      else {
        const empty = document.createElement('p');
        empty.className = 'cs-dict-empty';
        empty.textContent = query ? `No word matches “${$('dictSearch').value.trim()}”.`
          : dictScope && dictScope !== SCOPE_ALL ? `No words for ${dictName(dictScope)} yet. Scan the project, add one above, or correct a dictated word in its chat.`
            : 'No words yet. Add one above, scan your projects, or correct a dictated word in the composer and Clanker offers to keep it.';
        $('dictList').replaceChildren(empty);
      }
      const scanned = scoped.filter((entry) => entry.source === 'scan').length;
      $('dictClearScanned').hidden = !scanned;
      $('dictClearScanned').textContent = `Remove ${scanned} scanned word${scanned === 1 ? '' : 's'}`;
      $('dictAutoScan').setAttribute('aria-checked', String(dictAutoScan));
      renderDictSuggestions();
      renderDictProjects();
      renderDictReport();
    }

    function renderDictProjects() {
      $('dictScanAll').disabled = dictScanning;
      const withFolder = dictProjectList().filter((project) => project.hasFolder);
      $('dictProjects').hidden = !withFolder.length;
      $('dictProjects').replaceChildren(...withFolder.map((project) => {
        const button = document.createElement('button');
        button.type = 'button'; button.className = 'cs-btn is-small'; button.textContent = project.name; button.title = `Scan ${project.name} again`; button.disabled = dictScanning;
        button.addEventListener('click', () => {
          dictScanning = true;
          renderDictProjects();
          dictStatus(`Scanning ${project.name}…`);
          vscode.postMessage({ type: 'voiceDictionaryScan', id: project.id });
        });
        return button;
      }));
    }

    function renderDictReport() {
      const box = $('dictReport');
      box.hidden = !dictReport.length;
      box.replaceChildren(...dictReport.map((item) => {
        const row = document.createElement('div');
        row.className = 'cs-dict-report-row'; row.setAttribute('role', 'listitem');
        const name = document.createElement('span'); name.className = 'cs-dict-report-name'; name.textContent = item.name;
        const result = document.createElement('span'); result.className = 'cs-dict-report-result';
        result.textContent = item.status === 'no-folder' ? 'no folder' : item.status === 'error' ? 'could not read'
          : `${item.added} new · ${item.updated} refreshed${item.removed ? ` · ${item.removed} dropped` : ''}`;
        row.append(name, result);
        return row;
      }));
    }

    function voiceDictionary({ entries = [], usage = null, error = '', notice = '', progress = '', scanning, projects, current, suggestions, report, autoScan }) {
      dictEntries = entries; dictUsage = usage;
      if (Array.isArray(projects)) dictKnown = projects;
      if (typeof current === 'string') dictCurrent = current;
      if (suggestions) dictSuggestions = { add: suggestions.add || [], share: suggestions.share || [] };
      if (Array.isArray(report)) dictReport = report;
      if (typeof scanning === 'boolean') dictScanning = scanning;
      if (typeof autoScan === 'boolean') dictAutoScan = autoScan;
      if (error) dictStatus(error, 'error'); else if (progress) dictStatus(progress); else if (notice) dictStatus(notice, 'ok');
      const known = dictProjectList();
      if (dictScope === null) dictScope = known.some((project) => project.id === dictCurrent) ? dictCurrent : SCOPE_ALL; // open on the project you are working in
      else if (dictScope && dictScope !== SCOPE_ALL && !known.some((project) => project.id === dictScope)) dictScope = SCOPE_ALL;
      if (dictEditing && !entries.some((entry) => dictEditKey(entry) === dictEditing)) dictEditing = null;
      renderDictionary();
    }
    function addDictWord() {
      const term = $('dictNew').value.trim();
      if (!term) { dictStatus('Type a word first.', 'error'); return; }
      dictStatus('');
      dictReveal = term;
      $('dictSearch').value = '';
      $('dictNew').value = '';
      vscode.postMessage({ type: 'voiceDictionaryAdd', term, projectId: dictTarget() });
    }
    $('dictAdd').addEventListener('click', addDictWord);
    $('dictNew').addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); addDictWord(); } });
    $('dictSearch').addEventListener('input', renderDictionary);
    $('dictScope').addEventListener('change', () => { dictScope = $('dictScope').value; dictEditing = null; renderDictionary(); });
    $('dictAutoScan').addEventListener('click', () => {
      dictAutoScan = !dictAutoScan;
      $('dictAutoScan').setAttribute('aria-checked', String(dictAutoScan));
      vscode.postMessage({ type: 'voiceDictionarySetAutoScan', enabled: dictAutoScan });
    });
    $('dictScanAll').addEventListener('click', () => {
      dictScanning = true;
      dictReport = [];
      renderDictionary();
      dictStatus('Scanning all projects…');
      vscode.postMessage({ type: 'voiceDictionaryScan', all: true });
    });
    const typingControls = { spelling: 'typingSpelling', suggestions: 'typingSuggestions', prediction: 'typingPrediction', model: 'typingModel',
      fallback: 'typingFallback', grammar: 'typingGrammar', grammarLanguage: 'typingGrammarLanguage' };
    const typingSubRows = [...stage.querySelectorAll('[data-typing-sub]')];
    const phraseModel = $('typingModel');
    let phraseModels = [];
    function showPhraseModel(id) {
      const model = phraseModels.find(item => item.id === id);
      $('typingModelActions').hidden = !model;
      $('typingModelHint').textContent = model
        ? `Needs ${model.ramGb} GB of free RAM. ${model.description}`
        : 'Suggest longer phrases on this device.';
    }
    const syncTypingSubState = (on) => {
      for (const row of typingSubRows) row.classList.toggle('is-muted', !on);
    };
    const isSwitch = input => input.getAttribute('role') === 'switch';
    for (const [key, role] of Object.entries(typingControls)) {
      const input = $(role);
      if (isSwitch(input)) input.addEventListener('click', () => {
        const on = input.getAttribute('aria-checked') !== 'true';
        input.setAttribute('aria-checked', String(on));
        if (key === 'grammar') $('typingLanguageRow').hidden = !on;
        if (key === 'suggestions') syncTypingSubState(on);
        vscode.postMessage({ type: 'typingPreference', key, value: on });
      });
      else input.addEventListener('change', () => {
        if (key === 'model') showPhraseModel(input.value);
        vscode.postMessage({ type: 'typingPreference', key, value: input.value });
      });
    }
    $('typingOpenDictionary').addEventListener('click', () => showTab('voice'));
    $('typingOpenFormattingPrompt').addEventListener('click', () => {
      showTab('voice');
      $('formattingPromptCard')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      $('formattingPromptText')?.focus({ preventScroll: true });
    });
    $('typingInstall').addEventListener('click', () => vscode.postMessage({ type: 'typingInstall' }));
    function typingPrefs({ prefs, local }) {
      if (local?.models?.length && !phraseModels.length) {
        phraseModels = local.models;
        for (const model of phraseModels) {
          const mb = model.sizeMb * 1024 ** 2 / 1e6;
          const size = mb < 1000 ? Math.round(mb) + ' MB' : (mb / 1000).toFixed(1) + ' GB';
          phraseModel.add(new Option(model.label.replace(/ Base$/, '') + ' · ' + size, model.id));
        }
      }
      const suggestionsOn = typeof prefs.suggestions === 'boolean'
        ? prefs.suggestions && prefs.prediction !== 'off'
        : Boolean(prefs.prediction && prefs.prediction !== 'off');
      for (const [key, role] of Object.entries(typingControls)) {
        const input = $(role);
        if (key === 'suggestions') input.setAttribute('aria-checked', String(suggestionsOn));
        else if (key === 'prediction') input.value = prefs.prediction && prefs.prediction !== 'off' ? prefs.prediction : 'ghost';
        else if (isSwitch(input)) input.setAttribute('aria-checked', String(Boolean(prefs[key])));
        else input.value = prefs[key];
      }
      syncTypingSubState(suggestionsOn);
      $('typingLanguageRow').hidden = !prefs.grammar;
      showPhraseModel(prefs.model);
      const ready = Boolean(local?.ready);
      phraseModel.disabled = Boolean(local?.busy);
      $('typingInstall').disabled = Boolean(local?.busy);
      $('typingInstall').hidden = ready;
      $('typingModelStatus').textContent = local?.error || (local?.busy ? local.progress?.message || 'Downloading…' : ready ? 'Installed' : 'Not downloaded');
      $('typingModelStatus').className = `cs-tag${local?.error ? ' is-warn' : ready ? ' is-ok' : ''}`;
      setTabMeta('tabMetaTyping', suggestionsOn ? (prefs.spelling ? 'Suggestions · spelling' : 'Suggestions') : (prefs.spelling ? 'Spelling only' : 'Suggestions off'));
    }
    $('dictAI').addEventListener('click', () => vscode.postMessage({ type: 'voiceDictionaryWithAI' }));
    $('dictClearScanned').addEventListener('click', () => vscode.postMessage({ type: 'voiceDictionaryClearScanned', ...(dictScope === SCOPE_ALL ? {} : { projectId: dictScope }) }));

    // ---------- Computers a chat can run on & Sync hub ----------
    let computersMounted = false;
    let syncMounted = false;
    let computersPayload = null;
    function updateSyncTabMeta() {
      const through = computersPayload?.chats?.through ?? lastSyncThrough ?? '';
      if (!through) { setTabMeta('tabMetaSync', 'Off'); return; }
      if (through === 'local') { setTabMeta('tabMetaSync', 'This computer'); return; }
      const node = computersPayload?.nodes?.find((n) => n.id === through);
      setTabMeta('tabMetaSync', node?.label || 'Hub on');
    }
    deferPaneRender('remote', 'mountComputers', () => {
      if (computersMounted || !window.ClankerSettingsComputers) return;
      computersMounted = true;
      if (computersPayload) window.ClankerSettingsComputers.updateSettingsComputers(computersPayload);
      window.ClankerSettingsComputers.mountSettingsComputers($('computersGroup'), { postMessage: (msg) => vscode.postMessage(msg), openTab: showTab });
    });
    deferPaneRender('sync', 'mountSync', () => {
      if (syncMounted || !window.ClankerSettingsComputers?.mountSettingsSync) return;
      syncMounted = true;
      if (computersPayload) window.ClankerSettingsComputers.updateSettingsComputers(computersPayload);
      window.ClankerSettingsComputers.mountSettingsSync($('syncHubGroup'), { postMessage: (msg) => vscode.postMessage(msg), openTab: showTab });
    });
    function remoteNodes(payload) {
      computersPayload = payload;
      updateSyncTabMeta();
      if (computersMounted || syncMounted) window.ClankerSettingsComputers.updateSettingsComputers(payload);
    }

    // ---------- Mobile Continuity Local Gateway (SERVER-01) ----------
    const rgGroupEl = $('remoteGatewayGroup');
    const useRemoteIsland = Boolean(rgGroupEl && window.ClankerUi?.settingsRemote?.mount);
    let remoteIslandMounted = false;
    const pendingRemoteUpdates: any[] = [];
    const ensureRemoteIsland = () => {
      if (!useRemoteIsland || remoteIslandMounted) return;
      remoteIslandMounted = true;
      window.ClankerUi.settingsRemote.mount(rgGroupEl, {
        postMessage: (msg) => vscode.postMessage(msg),
      });
      for (const payload of pendingRemoteUpdates.splice(0, pendingRemoteUpdates.length)) {
        window.ClankerUi.settingsRemote.update(payload);
      }
    };
    if (useRemoteIsland) deferPaneRender('remote', 'mountIsland', ensureRemoteIsland);
    let rgSelectedScope = 'loopback';
    let rgLastStatus: ClankerRemoteGatewayStatus = { running: false, scope: 'loopback', pairUrl: null, qrSvg: null, activeSessions: 0, expiresAt: null, url: null };
    let rgTargets = null;
    const rgTag = $('rgTag');
    const rgDesc = $('rgDesc');
    const rgScopeGroup = $('rgScope');
    const rgToggle = $('rgToggle');
    const rgRotateQr = $('rgRotateQr');
    const rgRevokeAll = $('rgRevokeAll');
    const rgQrPanel = $('rgQrPanel');
    const rgQrBox = $('rgQrBox');
    const rgMetaDesc = $('rgMetaDesc');
    const rgCopyUrl = $('rgCopyUrl');
    const rgStatus = $('rgStatus');

    function renderRemoteGateway() {
      const st: ClankerRemoteGatewayStatus = rgLastStatus || { running: false };
      const running = Boolean(st.running);
      const scope = running ? (st.scope || 'loopback') : rgSelectedScope;
      rgTag.textContent = running ? (scope === 'tailscale' ? 'Tailscale' : scope === 'lan' ? 'LAN' : 'Loopback') : 'Off';
      rgTag.classList.toggle('is-ok', running);
      rgDesc.textContent = running && st.url
        ? `Listening on ${st.url} · ${st.activeSessions || 0} paired ${st.activeSessions === 1 ? 'device' : 'devices'}. Private projects stay hidden.`
        : 'Opt-in authenticated web UI for iPhone & tablet. Off by default; private projects stay hidden.';
      rgScopeGroup.querySelectorAll('.mode-pill').forEach((btn) => {
        const s = btn.dataset.rgScope;
        const active = s === scope;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-checked', String(active));
        const targetInfo = rgTargets?.[s];
        const unavailable = Boolean(rgTargets && s !== 'loopback' && !targetInfo?.available);
        btn.disabled = running || unavailable;
        btn.title = targetInfo?.host ? `${s}: ${targetInfo.host}${targetInfo.interfaceName ? ` (${targetInfo.interfaceName})` : ''}` : (unavailable ? `No ${s} interface detected` : '');
      });
      rgToggle.textContent = running ? 'Stop gateway' : 'Start gateway';
      rgToggle.classList.toggle('is-primary', !running);
      rgRotateQr.hidden = !running;
      rgRevokeAll.hidden = !running;
      rgQrPanel.hidden = !running;
      if (running) {
        rgQrBox.replaceChildren();
        if (st.qrSvg && typeof DOMParser === 'function') {
          try {
            const doc = new DOMParser().parseFromString(st.qrSvg, 'image/svg+xml');
            const svg = doc.documentElement;
            if (svg && svg.nodeName.toLowerCase() === 'svg') rgQrBox.append(document.importNode(svg, true));
          } catch {}
        }
        const remMin = st.expiresAt ? Math.max(1, Math.ceil((st.expiresAt - Date.now()) / 60000)) : 0;
        rgMetaDesc.textContent = st.pairUrl
          ? `Single-use QR link · expires in ~${remMin} min · ${st.activeSessions || 0} paired ${st.activeSessions === 1 ? 'device' : 'devices'}.`
          : `Pairing code used or expired · ${st.activeSessions || 0} paired ${st.activeSessions === 1 ? 'device' : 'devices'}. Click "New QR code" to pair another device.`;
        rgCopyUrl.hidden = !st.pairUrl;
      }
    }

    if (!useRemoteIsland) {
      rgScopeGroup.addEventListener('click', (event) => {
        const btn = event.target.closest('.mode-pill');
        if (!btn || btn.disabled) return;
        rgSelectedScope = btn.dataset.rgScope || 'loopback';
        renderRemoteGateway();
      });
      rgToggle.addEventListener('click', () => {
        setStatus(rgStatus, '');
        if (rgLastStatus?.running) vscode.postMessage({ type: 'stopRemoteGateway' });
        else vscode.postMessage({ type: 'startRemoteGateway', scope: rgSelectedScope });
      });
      rgRotateQr.addEventListener('click', () => vscode.postMessage({ type: 'rotateRemoteGatewayQr' }));
      rgRevokeAll.addEventListener('click', () => vscode.postMessage({ type: 'revokeRemoteGatewaySessions' }));
      rgCopyUrl.addEventListener('click', () => {
        if (rgLastStatus?.pairUrl) vscode.postMessage({ type: 'copyRemoteGatewayUrl', url: rgLastStatus.pairUrl });
      });
    }

    function remoteGateway(payload) {
      if (!payload) return;
      if (useRemoteIsland) {
        if (remoteIslandMounted) window.ClankerUi.settingsRemote.update(payload);
        else pendingRemoteUpdates.push(payload);
        return;
      }
      if (payload.targets) rgTargets = payload.targets;
      if (payload.status) {
        rgLastStatus = payload.status;
        if (payload.status.running && payload.status.scope) rgSelectedScope = payload.status.scope;
      }
      renderRemoteGateway();
      if (payload.error) setStatus(rgStatus, payload.error, 'error');
      else if (payload.notice) setStatus(rgStatus, payload.notice, 'ok');
    }

    // ---------- Per-project Post-Turn Checks (POSTTURN-01) ----------
    let ptState = { projects: [], activeProjectId: 'default', configs: {}, skills: [] };
    let ptSelectedId = 'default';
    let ptSaveTimer = null;
    const ptProjectSel = $('postTurnProject');
    const ptModeGroup = $('postTurnMode');
    const ptCommandRow = $('postTurnCommandRow');
    const ptCommandInput = $('postTurnCommand');
    const ptAutoFixRow = $('postTurnAutoFixRow');
    const ptAutoFixSwitch = $('postTurnAutoFix');
    const ptMaxBouncesSel = $('postTurnMaxBounces');
    const ptSkillRow = $('postTurnSkillRow');
    const ptSkillInput = $('postTurnSkill');
    const ptSkillList = $('postTurnSkillList');
    const ptSubstantiveRow = $('postTurnSubstantiveRow');
    const ptSubstantiveSwitch = $('postTurnSubstantive');
    const ptLockNote = $('postTurnLockNote');
    const ptStatus = $('postTurnStatus');

    function currentPostTurnDraft() {
      const activePill = ptModeGroup.querySelector('.mode-pill.active');
      const mode = activePill?.dataset.ptMode || 'off';
      return {
        mode,
        command: ptCommandInput.value.trim(),
        autoFix: ptAutoFixSwitch.getAttribute('aria-checked') === 'true',
        maxBounces: Number(ptMaxBouncesSel.value) || 0,
        skill: ptSkillInput.value.trim(),
        onlySubstantive: ptSubstantiveSwitch.getAttribute('aria-checked') !== 'false',
      };
    }

    function renderPostTurnForm() {
      const cfg = ptState.configs[ptSelectedId] || { mode: 'off', command: '', autoFix: false, maxBounces: 1, skill: '', onlySubstantive: true, locked: false };
      const mode = cfg.mode === 'command' || cfg.mode === 'skill' ? cfg.mode : 'off';
      const locked = Boolean(cfg.locked);
      ptModeGroup.querySelectorAll('.mode-pill').forEach((btn) => {
        const active = btn.dataset.ptMode === mode;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-checked', String(active));
        btn.disabled = locked;
      });
      if (document.activeElement !== ptCommandInput) ptCommandInput.value = cfg.command || '';
      if (document.activeElement !== ptSkillInput) ptSkillInput.value = cfg.skill || '';
      ptCommandInput.disabled = locked;
      ptSkillInput.disabled = locked;
      const autoFixOn = Boolean(cfg.autoFix);
      ptAutoFixSwitch.setAttribute('aria-checked', String(autoFixOn));
      ptAutoFixSwitch.disabled = locked;
      ptMaxBouncesSel.value = String(Math.max(0, Math.min(3, Number(cfg.maxBounces ?? 1))));
      ptMaxBouncesSel.disabled = locked;
      ptMaxBouncesSel.hidden = !autoFixOn;
      ptSubstantiveSwitch.setAttribute('aria-checked', String(cfg.onlySubstantive !== false));
      ptSubstantiveSwitch.disabled = locked;

      ptCommandRow.hidden = mode !== 'command';
      ptAutoFixRow.hidden = mode !== 'command';
      ptSkillRow.hidden = mode !== 'skill';
      ptSubstantiveRow.hidden = mode === 'off';
      if (locked) {
        ptLockNote.textContent = cfg.lockReason ? `Enforced by organization policy: ${cfg.lockReason}` : 'Enforced by organization policy.';
        ptLockNote.hidden = false;
      } else {
        ptLockNote.hidden = true;
      }
    }

    function savePostTurnNow(immediate = true) {
      if (ptSaveTimer) { clearTimeout(ptSaveTimer); ptSaveTimer = null; }
      const draft = currentPostTurnDraft();
      ptState.configs[ptSelectedId] = { ...(ptState.configs[ptSelectedId] || {}), ...draft };
      const send = () => {
        vscode.postMessage({ type: 'savePostTurnConfig', projectId: ptSelectedId, config: draft });
        setStatus(ptStatus, draft.mode === 'off' ? 'Post-turn checks turned off for this project.' : 'Saved.', 'ok');
      };
      if (immediate) send();
      else ptSaveTimer = setTimeout(send, 350);
    }

    ptProjectSel.addEventListener('change', () => {
      ptSelectedId = ptProjectSel.value || 'default';
      ptStatus.textContent = '';
      renderPostTurnForm();
    });
    ptModeGroup.addEventListener('click', (event) => {
      const btn = event.target.closest('.mode-pill');
      if (!btn || btn.disabled) return;
      const mode = btn.dataset.ptMode || 'off';
      ptModeGroup.querySelectorAll('.mode-pill').forEach((b) => {
        const active = b === btn;
        b.classList.toggle('active', active);
        b.setAttribute('aria-checked', String(active));
      });
      ptState.configs[ptSelectedId] = { ...(ptState.configs[ptSelectedId] || {}), mode };
      renderPostTurnForm();
      savePostTurnNow(true);
    });
    ptCommandInput.addEventListener('input', () => savePostTurnNow(false));
    ptCommandInput.addEventListener('change', () => savePostTurnNow(true));
    ptSkillInput.addEventListener('input', () => savePostTurnNow(false));
    ptSkillInput.addEventListener('change', () => savePostTurnNow(true));
    ptAutoFixSwitch.addEventListener('click', () => {
      if (ptAutoFixSwitch.disabled) return;
      const next = ptAutoFixSwitch.getAttribute('aria-checked') !== 'true';
      ptAutoFixSwitch.setAttribute('aria-checked', String(next));
      ptMaxBouncesSel.hidden = !next;
      savePostTurnNow(true);
    });
    ptMaxBouncesSel.addEventListener('change', () => savePostTurnNow(true));
    ptSubstantiveSwitch.addEventListener('click', () => {
      if (ptSubstantiveSwitch.disabled) return;
      const next = ptSubstantiveSwitch.getAttribute('aria-checked') !== 'true';
      ptSubstantiveSwitch.setAttribute('aria-checked', String(next));
      savePostTurnNow(true);
    });

    function postTurnSettings(payload) {
      if (!payload) return;
      ptState = {
        projects: Array.isArray(payload.projects) && payload.projects.length ? payload.projects : [{ id: 'default', name: 'Current workspace' }],
        activeProjectId: payload.activeProjectId || 'default',
        configs: payload.configs && typeof payload.configs === 'object' ? { ...payload.configs } : {},
        skills: Array.isArray(payload.skills) ? payload.skills : [],
      };
      const ids = new Set(ptState.projects.map((p) => p.id));
      if (!ids.has(ptSelectedId)) ptSelectedId = ids.has(ptState.activeProjectId) ? ptState.activeProjectId : ptState.projects[0].id;
      ptProjectSel.replaceChildren(...ptState.projects.map((p) => {
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.textContent = p.name || p.id;
        return opt;
      }));
      ptProjectSel.value = ptSelectedId;
      ptSkillList.replaceChildren(...ptState.skills.map((s) => {
        const opt = document.createElement('option');
        opt.value = s.name;
        if (s.description) opt.label = s.description;
        return opt;
      }));
      renderPostTurnForm();
    }

    function focusPostTurn(projectId) {
      if (projectId) ptSelectedId = projectId;
      showTab('chats');
      vscode.postMessage({ type: 'requestPostTurnSettings', projectId: ptSelectedId });
      requestAnimationFrame(() => $('postTurnCard')?.scrollIntoView?.({ behavior: 'smooth', block: 'center' }));
    }

    // Project icons: one row per registered project. The extension owns the storage (projects.json) and answers every
    // action with a fresh 'projectIcons' list, so a favicon an AI wrote into the file appears here too.
    const monogram = (name) => {
      const words = String(name || '?').split(/[\s\-_.]+/).filter(Boolean);
      return (words.length > 1 ? words[0][0] + words[1][0] : (words[0] || '?').slice(0, 2)).replace(/^./, (c) => c.toUpperCase());
    };
    function projectIcons(projects) {
      dictProjects = projects;
      renderDictionary();
      if (uhState.data) renderUsageHistory();
      $('projectIconCount').textContent = `${projects.length}`;
      $('projectIconCount').setAttribute('aria-label', `${projects.length} ${projects.length === 1 ? 'project' : 'projects'}`);
      if (!projects.length) {
        const empty = document.createElement('p');
        empty.className = 'cs-project-empty'; empty.textContent = 'Add a project from the rail to customize its icon.';
        $('projectIcons').replaceChildren(empty);
        return;
      }
      $('projectIcons').replaceChildren(...projects.map((project) => {
        const row = document.createElement('div');
        row.className = 'cs-row cs-project';
        const tile = document.createElement('span');
        tile.className = 'cs-project-tile';
        tile.textContent = monogram(project.name);
        if (project.iconUri) { // the initials stay until the image has loaded, and if it never does
          const img = document.createElement('img');
          img.alt = '';
          img.addEventListener('load', () => { img.classList.toggle('is-dark', Boolean(window.isDarkIcon?.(img))); tile.replaceChildren(img); });
          img.src = project.iconUri;
        }
        const info = document.createElement('div');
        info.className = 'cs-info';
        const title = document.createElement('span');
        title.className = 'cs-title'; title.textContent = project.name; title.title = project.name;
        const desc = document.createElement('span');
        desc.className = 'cs-desc';
        desc.textContent = project.icon ? (project.iconUri ? project.icon : 'Image unavailable · using initials') : 'Using initials';
        desc.title = project.icon || 'Choose an image, or detect one in the project folder.';
        desc.classList.toggle('is-warn', Boolean(project.icon && !project.iconUri));
        const actions = document.createElement('div');
        actions.className = 'cs-project-actions';
        const action = (label, title, type, hidden = false) => {
          const button = document.createElement('button');
          button.type = 'button'; button.className = 'cs-btn is-small'; button.textContent = label; button.title = title; button.hidden = hidden;
          button.setAttribute('aria-label', `${label.replace('…', '')} icon for ${project.name}`);
          button.addEventListener('click', () => vscode.postMessage({ type, id: project.id }));
          return button;
        };
        actions.append(
          action('Choose…', 'Pick an image file', 'pickProjectIcon'),
          action('Detect', 'Look for a favicon or logo in the project folder', 'detectProjectIcon', !project.root),
          action('Ask AI', 'Have the chat find it and save it for you', 'projectIconWithAI', !project.root),
          action('Clear', 'Back to the initials', 'clearProjectIcon', !project.icon),
        );
        info.append(title, desc);
        row.append(tile, info, actions);
        return row;
      }));
    }

    function apiValue(value) {
      lastApiValue = value;
      const fmt = window.apiValue.formatUsd;
      const subTotal = Number.isFinite(value.subscriptionUsd) ? value.subscriptionUsd : (value.totalUsd || 0);
      const subMonth = Number.isFinite(value.subscriptionMonthUsd) ? value.subscriptionMonthUsd : (value.monthUsd || 0);
      const paidTotal = Number.isFinite(value.apiKeyUsd) ? value.apiKeyUsd : 0;
      const paidMonth = Number.isFinite(value.apiKeyMonthUsd) ? value.apiKeyMonthUsd : 0;
      $('apiValueTotal').textContent = `≈ ${fmt(subTotal)}`;
      $('apiValueRange').textContent = `${window.apiValue.formatRange(subTotal)} · ±20%`;
      $('apiPaidTotal').textContent = money(paidTotal);
      const bar = $('apiPaidBar');
      if (lastGeminiApi?.keys?.length) {
        const period = lastGeminiApi.period === 'week' ? 'week' : 'month';
        const pct = lastGeminiApi.budgetUsd > 0 ? Math.min(100, Math.round(lastGeminiApi.spentUsd / lastGeminiApi.budgetUsd * 100)) : 0;
        const state = pct >= 100 ? 'capped' : pct >= 70 ? 'warn' : 'ok';
        $('apiPaidSub').textContent = `This ${period} ${money(lastGeminiApi.spentUsd)} of ${money(lastGeminiApi.budgetUsd)} · ${money(lastGeminiApi.remainingUsd)} left`;
        bar.hidden = false;
        bar.className = `cs-apikey-bar cs-api-paid-bar is-${state}`;
        bar.firstElementChild.style.width = `${pct}%`;
      } else {
        $('apiPaidSub').textContent = paidTotal > 0 ? `This month ${money(paidMonth)}` : 'No API keys configured';
        bar.hidden = true;
      }
      $('apiValueRows').replaceChildren(...REGISTRY.map(provider => {
        const row = document.createElement('div');
        row.className = 'cs-row';
        const mark = document.createElement('span');
        mark.className = 'cs-icon'; mark.innerHTML = ICONS[provider.id] || '';
        const name = document.createElement('span');
        name.className = 'cs-info cs-title'; name.textContent = provider.name;
        const amountWrap = document.createElement('span');
        amountWrap.className = 'cs-api-value-amount-wrap';
        const amount = document.createElement('span');
        amount.className = 'cs-api-value-amount';
        const subAmt = value.byAgentSubscription ? value.byAgentSubscription[provider.id] : value.byAgent?.[provider.id];
        amount.textContent = fmt(subAmt);
        amountWrap.append(amount);
        const paidAmt = value.byAgentApiKey?.[provider.id] || 0;
        if (paidAmt > 0) {
          const paidLine = document.createElement('span');
          paidLine.className = 'cs-api-value-paid-sub';
          paidLine.textContent = `+ ${money(paidAmt)} API key`;
          amountWrap.append(paidLine);
        }
        row.append(mark, name, amountWrap);
        return row;
      }));
      const day = iso => iso ? new Date(iso).toLocaleDateString(window.TIME_PREFS?.locale, { month: 'short', day: 'numeric', year: 'numeric' }) : '';
      const prices = value.prices?.liveAt ? `prices updated ${day(value.prices.liveAt)}` : value.prices?.verified ? `prices as of ${day(value.prices.verified)}` : '';
      $('apiValueFoot').textContent = [`This month ≈ ${fmt(subMonth)}${paidMonth > 0 ? ` · Paid API ${money(paidMonth)}` : ''}`, value.since ? `since ${day(value.since)}` : '', prices, value.unpriced ? `${value.unpriced} turn${value.unpriced === 1 ? '' : 's'} of unlisted models not counted` : ''].filter(Boolean).join(' · ');
    }

    // ---------- Usage History tab (tokens by provider/model/component + equivalent API cost) ----------
    const UH_PROVIDER_COLORS = {
      claude: 'var(--claude-color, #f97316)',
      codex: 'var(--codex-color, #8b5cf6)',
      gemini: 'var(--gemini-color, #0ea5e9)',
      copilot: '#10b981',
      grok: '#f59e0b',
    };
    const UH_PROVIDER_NAMES = {
      claude: 'Claude Code',
      codex: 'Codex',
      gemini: 'Antigravity',
      copilot: 'Copilot',
      grok: 'Grok',
    };
    const UH_TYPE_COLORS = {
      input: '#0ea5e9',
      output: '#f97316',
      cache: '#8b5cf6',
    };
    const uhState = {
      range: '30d',
      metric: 'tokens', // 'tokens' | 'cost'
      stack: 'provider', // 'provider' | 'type'
      groupBy: 'model', // 'model' | 'provider'
      projSort: 'most', // 'most' | 'least' | 'name'
      projFilter: '',
      distScale: 'auto', // 'auto' | 'linear' | 'log'
      data: null,
      loading: false,
      showingSkeleton: false,
    };
    const UH_PROJECT_PALETTE = ['#d97742', '#7c6ff5', '#22a6c9', '#34c38f', '#e5a93c', '#94a3b8'];

    function fmtTokens(n) {
      const v = Number(n) || 0;
      if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
      if (v >= 1e6) return `${(v / 1e6).toFixed(v >= 1e8 ? 0 : 1)}M`;
      if (v >= 1e3) return `${(v / 1e3).toFixed(v >= 1e5 ? 0 : 1)}k`;
      return String(Math.round(v));
    }
    function fmtShare(ratio) {
      const pct = (Number(ratio) || 0) * 100;
      if (pct <= 0) return '0%';
      if (pct < 0.1) return '<0.1%';
      if (pct < 10) return `${pct.toFixed(1)}%`;
      return `${Math.round(pct)}%`;
    }
    function fmtCost(usd) {
      const v = Number(usd) || 0;
      if (v === 0) return '$0';
      if (v < 0.01) return '<$0.01';
      if (v < 100) return `$${v.toFixed(2)}`;
      return `$${Math.round(v).toLocaleString()}`;
    }

    function effectiveDistScale(projects) {
      if (uhState.distScale === 'linear' || uhState.distScale === 'log') return uhState.distScale;
      if (!projects || projects.length < 10) return 'linear';
      const maxT = projects[0]?.total || 1;
      const minT = Math.max(1, projects[projects.length - 1]?.total || 1);
      return maxT / minT >= 20 ? 'log' : 'linear';
    }

    const uhRangeBtns: HTMLElement[] = [...stage.querySelectorAll('[data-uh-range]')];
    const uhMetricBtns: HTMLElement[] = [...stage.querySelectorAll('[data-uh-metric]')];
    const uhStackBtns: HTMLButtonElement[] = [...stage.querySelectorAll('[data-uh-stack]')];
    const uhGroupBtns: HTMLElement[] = [...stage.querySelectorAll('[data-uh-group]')];
    const uhPsortBtns: HTMLElement[] = [...stage.querySelectorAll('[data-uh-psort]')];
    const uhScaleBtns: HTMLElement[] = [...stage.querySelectorAll('[data-uh-scale]')];

    function syncUhButtons() {
      uhRangeBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.uhRange === uhState.range)));
      uhMetricBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.uhMetric === uhState.metric)));
      uhStackBtns.forEach((b) => {
        b.setAttribute('aria-pressed', String(b.dataset.uhStack === uhState.stack));
        b.disabled = uhState.metric === 'cost' && b.dataset.uhStack === 'type';
      });
      uhGroupBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.uhGroup === uhState.groupBy)));
      uhPsortBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.uhPsort === uhState.projSort)));
      const activeScale = effectiveDistScale(uhState.data?.byProject || []);
      uhScaleBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.uhScale === activeScale)));
    }

    function renderUhChart(data) {
      const wrap = $('uhChartWrap');
      const legend = $('uhLegend');
      const readout = $('uhReadout');
      const title = $('uhChartTitle');
      wrap.replaceChildren();
      legend.replaceChildren();

      const series = data?.series || [];
      const isCost = uhState.metric === 'cost';
      const byType = !isCost && uhState.stack === 'type';
      title.textContent = isCost ? 'Equivalent API cost over time' : 'Token usage over time';

      if (!series.length || series.every((b) => (isCost ? b.usd : b.total) <= 0)) {
        const empty = document.createElement('div');
        empty.className = 'cs-uh-empty';
        empty.textContent = 'No token usage recorded in this period yet.';
        wrap.append(empty);
        readout.textContent = '';
        return;
      }

      const activeProviders = [...new Set<string>(series.flatMap((b: any) => Object.keys(b.byProvider || {})))]
        .filter((p) => series.some((b: any) => (isCost ? b.byProvider?.[p]?.usd : b.byProvider?.[p]?.total) > 0));
      const keys = byType ? ['cache', 'input', 'output'] : activeProviders;

      const maxVal = Math.max(...series.map((b) => (isCost ? b.usd : b.total)), 1e-6);
      const W = 560;
      const H = 166;
      const padL = 44;
      const padR = 10;
      const padT = 10;
      const padB = 24;
      const plotW = W - padL - padR;
      const plotH = H - padT - padB;
      const NS = 'http://www.w3.org/2000/svg';
      const el = (tag, attrs = {}) => {
        const node = document.createElementNS(NS, tag);
        for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
        return node;
      };

      const chartSvg = el('svg', { class: 'cs-uh-svg', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': title.textContent });

      // Horizontal gridlines & Y ticks (0, 50%, 100%)
      for (const frac of [0, 0.5, 1]) {
        const y = padT + plotH * (1 - frac);
        chartSvg.append(el('line', { class: 'cs-uh-grid', x1: padL, x2: W - padR, y1: y.toFixed(1), y2: y.toFixed(1) }));
        const lbl = el('text', { class: 'cs-uh-axis', x: padL - 6, y: (y + 3.5).toFixed(1), 'text-anchor': 'end' });
        lbl.textContent = frac === 0 ? '0' : (isCost ? fmtCost(maxVal * frac) : fmtTokens(maxVal * frac));
        chartSvg.append(lbl);
      }

      const step = plotW / series.length;
      const barW = Math.max(4, Math.min(28, step * 0.68));
      const labelEvery = series.length <= 8 ? 1 : series.length <= 16 ? 2 : Math.ceil(series.length / 7);

      const describeBucket = (b) => {
        const base = `${b.label} · ${fmtTokens(b.total)} tokens (In ${fmtTokens(b.input)} · Out ${fmtTokens(b.output)} · Cache ${fmtTokens(b.cache)})`;
        return b.usd > 0 ? `${base} · ≈ ${fmtCost(b.usd)}` : base;
      };

      const peakBucket = series.reduce((best, cur) => ((isCost ? cur.usd : cur.total) > (isCost ? best.usd : best.total) ? cur : best), series[0]);
      readout.textContent = peakBucket ? `Peak: ${describeBucket(peakBucket)}` : '';

      series.forEach((bucket, idx) => {
        const cx = padL + idx * step + step / 2;
        const bx = cx - barW / 2;
        const g = el('g', { class: 'cs-uh-bar-col', tabindex: '0' });
        const hit = el('rect', { class: 'cs-uh-hit', x: (padL + idx * step).toFixed(1), y: padT, width: step.toFixed(1), height: plotH });
        g.append(hit);

        let yCursor = padT + plotH;
        const segs = keys.map((k) => {
          const val = byType
            ? (k === 'input' ? bucket.input : k === 'output' ? bucket.output : bucket.cache)
            : (isCost ? (bucket.byProvider?.[k]?.usd || 0) : (bucket.byProvider?.[k]?.total || 0));
          return { k, val };
        }).filter((s) => s.val > 0);

        segs.forEach((seg, sIdx) => {
          const segH = Math.max(1.5, (seg.val / maxVal) * plotH);
          const y = Math.max(padT, yCursor - segH);
          const drawH = Math.max(1, yCursor - y);
          const rect = el('rect', {
            class: 'cs-uh-bar-seg',
            x: bx.toFixed(1),
            y: y.toFixed(1),
            width: barW.toFixed(1),
            height: drawH.toFixed(1),
            rx: sIdx === segs.length - 1 ? 2.5 : 0,
            fill: byType ? UH_TYPE_COLORS[seg.k] : (UH_PROVIDER_COLORS[seg.k] || 'var(--accent)'),
          });
          g.append(rect);
          yCursor = y;
        });

        const showTip = () => { readout.textContent = describeBucket(bucket); };
        g.addEventListener('mouseenter', showTip);
        g.addEventListener('focus', showTip);
        chartSvg.append(g);

        if (idx % labelEvery === 0 || idx === series.length - 1) {
          const xLbl = el('text', { class: 'cs-uh-axis', x: cx.toFixed(1), y: H - 6, 'text-anchor': 'middle' });
          xLbl.textContent = bucket.label;
          chartSvg.append(xLbl);
        }
      });

      wrap.append(chartSvg);

      // Legend items
      const legendItems = byType
        ? [
            { label: 'Input', color: UH_TYPE_COLORS.input },
            { label: 'Output', color: UH_TYPE_COLORS.output },
            { label: 'Cache', color: UH_TYPE_COLORS.cache },
          ]
        : keys.map((p) => ({ label: UH_PROVIDER_NAMES[p] || p, color: UH_PROVIDER_COLORS[p] || 'var(--accent)' }));
      for (const item of legendItems) {
        const chip = document.createElement('span');
        chip.className = 'cs-uh-leg-item';
        const dot = document.createElement('i');
        dot.style.background = item.color;
        chip.append(dot, document.createTextNode(item.label));
        legend.append(chip);
      }
    }

    function renderUhRows(container: HTMLElement, rows: any[], { emptyText, showProviderDot = true, showChats = false }: { emptyText?: string; showProviderDot?: boolean; showChats?: boolean } = {}) {
      container.replaceChildren();
      if (!rows?.length) {
        const empty = document.createElement('div');
        empty.className = 'cs-uh-empty';
        empty.textContent = emptyText || 'No usage recorded yet.';
        container.append(empty);
        return;
      }
      const maxTotal = Math.max(...rows.map((r) => r.total || 0), 1);

      const header = document.createElement('div');
      header.className = 'cs-uh-row is-head';
      header.innerHTML = '<span>Name</span><span class="is-num">Input</span><span class="is-num">Output</span><span class="is-num">Cache</span><span class="is-num">Total</span><span class="is-num">API cost</span>';
      container.append(header);

      for (const item of rows) {
        const row = document.createElement('div');
        row.className = 'cs-uh-row';

        const nameCol = document.createElement('div');
        nameCol.className = 'cs-uh-name-col';
        const nameTop = document.createElement('div');
        nameTop.className = 'cs-uh-name-top';
        if (showProviderDot) {
          const dot = document.createElement('i');
          dot.className = 'cs-uh-dot';
          dot.style.background = UH_PROVIDER_COLORS[item.provider] || 'var(--accent)';
          nameTop.append(dot);
        }
        const lbl = document.createElement('span');
        lbl.className = 'cs-uh-name';
        lbl.textContent = item.label || item.id;
        lbl.title = lbl.textContent;
        nameTop.append(lbl);
        if (showChats && item.chats) {
          const meta = document.createElement('span');
          meta.className = 'cs-uh-sub';
          meta.textContent = `${item.chats} chat${item.chats === 1 ? '' : 's'}`;
          nameTop.append(meta);
        } else if (item.turns) {
          const meta = document.createElement('span');
          meta.className = 'cs-uh-sub';
          meta.textContent = `${item.turns}t`;
          nameTop.append(meta);
        }

        const barTrack = document.createElement('div');
        barTrack.className = 'cs-uh-micro-bar';
        const widthPct = Math.max(2, (item.total / maxTotal) * 100);
        const total = Math.max(1, item.total);
        const inPct = (item.input / total) * widthPct;
        const outPct = (item.output / total) * widthPct;
        const cachePct = (item.cache / total) * widthPct;
        const barSegments: Array<[number, string]> = [[inPct, UH_TYPE_COLORS.input], [outPct, UH_TYPE_COLORS.output], [cachePct, UH_TYPE_COLORS.cache]];
        for (const [pct, color] of barSegments) {
          if (pct <= 0) continue;
          const seg = document.createElement('span');
          seg.style.width = `${pct.toFixed(2)}%`;
          seg.style.background = color;
          barTrack.append(seg);
        }
        nameCol.append(nameTop, barTrack);

        const cell = (txt, extra = '') => {
          const s = document.createElement('span');
          s.className = `is-num${extra ? ` ${extra}` : ''}`;
          s.textContent = txt;
          return s;
        };

        row.append(
          nameCol,
          cell(fmtTokens(item.input), 'is-in'),
          cell(fmtTokens(item.output), 'is-out'),
          cell(fmtTokens(item.cache), 'is-cache'),
          cell(fmtTokens(item.total), 'is-total'),
          cell(item.usd > 0 ? `≈ ${fmtCost(item.usd)}` : '—', 'is-cost'),
        );
        container.append(row);
      }
    }

    const UH_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const UH_TILE_TONES = [
      { bg: 'rgba(217, 119, 66, 0.16)', fg: '#e68c57', lightFg: '#b45309' },
      { bg: 'rgba(124, 111, 245, 0.16)', fg: '#a59bf9', lightFg: '#5b4cd4' },
      { bg: 'rgba(56, 189, 248, 0.16)', fg: '#56c2f5', lightFg: '#0369a1' },
      { bg: 'rgba(52, 195, 143, 0.16)', fg: '#34c38f', lightFg: '#0f766e' },
      { bg: 'rgba(245, 158, 11, 0.16)', fg: '#f0b144', lightFg: '#b45309' },
      { bg: 'rgba(236, 72, 153, 0.15)', fg: '#ec7ab1', lightFg: '#be185d' },
    ];
    function buildUhProjectLookup() {
      const map = new Map();
      for (const p of dictProjects || []) {
        if (p?.id) map.set(String(p.id), p);
      }
      return map;
    }
    function resolveUhProjectMeta(item, lookup) {
      const reg = item?.id ? lookup.get(String(item.id)) : null;
      const rawLabel = String(item?.label || '').trim();
      const label = (rawLabel && (!UH_UUID_RE.test(rawLabel) || !reg?.name))
        ? rawLabel
        : (reg?.name || rawLabel || item?.id || 'Unassigned');
      const iconUri = item?.iconUri || reg?.iconUri || null;
      return { label, iconUri };
    }
    function uhProjectToneIndex(seed) {
      let h = 0;
      const s = String(seed || '');
      for (let i = 0; i < s.length; i++) h = ((h * 31) + s.charCodeAt(i)) >>> 0;
      return h % UH_TILE_TONES.length;
    }
    function makeUhProjectTile(item, lookup, size = 'md') {
      const { label, iconUri } = resolveUhProjectMeta(item, lookup);
      const tile = document.createElement('span');
      tile.className = `cs-uh-proj-icon is-${size}`;
      tile.setAttribute('aria-hidden', 'true');
      tile.textContent = monogram(label);
      if (item?.id && item.id !== 'unassigned') {
        const tone = UH_TILE_TONES[uhProjectToneIndex(item.id || label)];
        tile.style.setProperty('--uh-tile-bg', tone.bg);
        tile.style.setProperty('--uh-tile-fg', tone.fg);
        tile.style.setProperty('--uh-tile-fg-light', tone.lightFg);
        tile.classList.add('is-tinted');
      }
      if (iconUri) {
        const img = document.createElement('img');
        img.alt = '';
        img.draggable = false;
        img.addEventListener('load', () => {
          img.classList.toggle('is-dark', Boolean(window.isDarkIcon?.(img)));
          tile.classList.remove('is-tinted');
          tile.classList.add('has-img');
          tile.replaceChildren(img);
        });
        img.src = iconUri;
      }
      return tile;
    }

    function renderUhProjectCharts(data) {
      const donutWrap = $('uhDonutWrap');
      const donutSub = $('uhDonutSub');
      const distWrap = $('uhDistWrap');
      const distTitle = $('uhDistTitle');
      const distReadout = $('uhDistReadout');
      const extremesEl = $('uhExtremes');
      donutWrap.replaceChildren();
      distWrap.replaceChildren();
      extremesEl.replaceChildren();

      const lookup = buildUhProjectLookup();
      const projects = (data?.byProject || []).filter((p) => (p.total || 0) > 0);
      const stats = data?.projectStats || {};
      const grand = Math.max(1, data?.totals?.total || projects.reduce((s, p) => s + (p.total || 0), 0));

      if (!projects.length) {
        const e1 = document.createElement('div');
        e1.className = 'cs-uh-empty';
        e1.textContent = 'No project usage in this period yet.';
        donutWrap.append(e1);
        const e2 = document.createElement('div');
        e2.className = 'cs-uh-empty';
        e2.textContent = 'Project distribution appears once chats run.';
        distWrap.append(e2);
        donutSub.textContent = 'Top projects vs. rest';
        distTitle.textContent = 'Distribution across projects';
        distReadout.textContent = '';
        return;
      }

      // --- Mini Chart A: Project Share Donut ---
      const TOP_SLICES = 5;
      const top = projects.slice(0, TOP_SLICES);
      const rest = projects.slice(TOP_SLICES);
      const restTotal = rest.reduce((sum, p) => sum + (p.total || 0), 0);
      const slices = top.map((p, i) => {
        const meta = resolveUhProjectMeta(p, lookup);
        return {
          id: p.id,
          label: meta.label,
          iconUri: meta.iconUri,
          total: p.total,
          share: p.total / grand,
          color: UH_PROJECT_PALETTE[i % (UH_PROJECT_PALETTE.length - 1)],
        };
      });
      if (restTotal > 0) {
        slices.push({
          label: `Other ${rest.length} project${rest.length === 1 ? '' : 's'}`,
          total: restTotal,
          share: restTotal / grand,
          color: UH_PROJECT_PALETTE[UH_PROJECT_PALETTE.length - 1],
          isOther: true,
        });
      }

      const top3Pct = Math.round((stats.top3Share ?? (projects.slice(0, 3).reduce((s, p) => s + p.total, 0) / grand)) * 100);
      donutSub.textContent = projects.length >= 3
        ? `Top 3 projects account for ${top3Pct}% of tokens`
        : `${projects.length} active project${projects.length === 1 ? '' : 's'}`;

      const NS = 'http://www.w3.org/2000/svg';
      const svgEl = (tag, attrs = {}) => {
        const node = document.createElementNS(NS, tag);
        for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
        return node;
      };
      const R = 36;
      const C = 2 * Math.PI * R;
      const donutSvg = svgEl('svg', { class: 'cs-uh-donut-svg', viewBox: '0 0 96 96', role: 'img', 'aria-label': 'Project token share' });
      donutSvg.append(svgEl('circle', { class: 'cs-uh-donut-track', cx: 48, cy: 48, r: R }));
      const centerVal = svgEl('text', { class: 'cs-uh-donut-val', x: 48, y: 45, 'text-anchor': 'middle' });
      const centerLbl = svgEl('text', { class: 'cs-uh-donut-lbl', x: 48, y: 58, 'text-anchor': 'middle' });
      const resetCenter = () => {
        centerVal.textContent = projects.length >= 3 ? `${top3Pct}%` : fmtShare(slices[0]?.share || 0);
        centerLbl.textContent = projects.length >= 3 ? 'top 3' : 'top 1';
      };
      resetCenter();

      let offset = 0;
      const arcNodes = [];
      const legList = document.createElement('div');
      legList.className = 'cs-uh-donut-legend';

      slices.forEach((slice, idx) => {
        const segLen = Math.max(1.2, slice.share * C);
        const gap = slices.length > 1 ? Math.min(1.8, segLen * 0.25) : 0;
        const arc = svgEl('circle', {
          class: 'cs-uh-donut-arc',
          cx: 48,
          cy: 48,
          r: R,
          stroke: slice.color,
          'stroke-dasharray': `${Math.max(0.8, segLen - gap).toFixed(2)} ${C.toFixed(2)}`,
          'stroke-dashoffset': (-offset).toFixed(2),
          transform: 'rotate(-90 48 48)',
        });
        offset += segLen;
        arcNodes.push(arc);
        donutSvg.append(arc);

        const row = document.createElement('button');
        row.type = 'button';
        row.className = `cs-uh-donut-row${slice.isOther ? ' is-other' : ''}`;
        const swatch = document.createElement('i');
        swatch.className = 'cs-uh-donut-swatch';
        swatch.style.background = slice.color;
        const nameSpan = document.createElement('span');
        nameSpan.className = 'cs-uh-donut-name';
        nameSpan.textContent = slice.label;
        const pctSpan = document.createElement('span');
        pctSpan.className = 'cs-uh-donut-pct';
        pctSpan.textContent = fmtShare(slice.share);
        if (slice.isOther) {
          row.append(swatch, nameSpan, pctSpan);
        } else {
          row.append(swatch, makeUhProjectTile(slice, lookup, 'sm'), nameSpan, pctSpan);
        }
        row.title = `${slice.label}: ${fmtTokens(slice.total)} tokens (${fmtShare(slice.share)})`;
        const focusSlice = () => {
          arcNodes.forEach((a, j) => a.classList.toggle('is-dim', j !== idx));
          centerVal.textContent = fmtShare(slice.share);
          centerLbl.textContent = fmtTokens(slice.total);
        };
        const blurSlice = () => {
          arcNodes.forEach((a) => a.classList.remove('is-dim'));
          resetCenter();
        };
        arc.addEventListener('mouseenter', focusSlice);
        arc.addEventListener('mouseleave', blurSlice);
        row.addEventListener('mouseenter', focusSlice);
        row.addEventListener('mouseleave', blurSlice);
        row.addEventListener('focus', focusSlice);
        row.addEventListener('blur', blurSlice);
        legList.append(row);
      });
      donutSvg.append(centerVal, centerLbl);
      donutWrap.append(donutSvg, legList);

      // --- Mini Chart B: Ranked Distribution Across ALL Projects (Most -> Least) ---
      const scale = effectiveDistScale(projects);
      distTitle.textContent = `All ${projects.length} project${projects.length === 1 ? '' : 's'}`;
      const defaultReadout = `Median ${fmtTokens(stats.medianTokens || 0)} · ${scale === 'log' ? 'log scale' : 'linear scale'}`;
      distReadout.textContent = defaultReadout;

      const W = 280;
      const H = 98;
      const padL = 6;
      const padR = 6;
      const padT = 8;
      const padB = 16;
      const plotW = W - padL - padR;
      const plotH = H - padT - padB;
      const maxT = Math.max(1, projects[0].total);
      const minPos = Math.max(1, projects[projects.length - 1].total);
      const logMin = Math.log10(Math.max(1, minPos * 0.5));
      const logMax = Math.log10(Math.max(10, maxT));
      const logSpan = Math.max(0.5, logMax - logMin);
      const yFrac = (v) => {
        if (v <= 0) return 0;
        if (scale === 'log') return Math.max(0.06, Math.min(1, (Math.log10(Math.max(1, v)) - logMin) / logSpan));
        return Math.max(0.03, Math.min(1, v / maxT));
      };

      const distSvg = svgEl('svg', { class: 'cs-uh-dist-svg', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Token distribution across ${projects.length} projects` });
      // Baseline
      distSvg.append(svgEl('line', { class: 'cs-uh-grid', x1: padL, x2: W - padR, y1: padT + plotH, y2: padT + plotH }));

      // Median dashed guide
      if (stats.medianTokens > 0 && projects.length >= 3) {
        const my = padT + plotH * (1 - yFrac(stats.medianTokens));
        distSvg.append(svgEl('line', { class: 'cs-uh-median-line', x1: padL, x2: W - padR, y1: my.toFixed(1), y2: my.toFixed(1) }));
      }

      const step = plotW / projects.length;
      const barW = Math.max(1.8, Math.min(16, step * 0.74));
      const n = projects.length;

      projects.forEach((p, idx) => {
        const pMeta = resolveUhProjectMeta(p, lookup);
        const h = Math.max(2, yFrac(p.total) * plotH);
        const cx = padL + idx * step + step / 2;
        const bx = cx - barW / 2;
        const by = padT + plotH - h;
        const isMost = idx === 0;
        const isLeast = idx === n - 1 && n > 1;
        const fill = isMost
          ? UH_PROJECT_PALETTE[0]
          : isLeast
            ? '#34c38f'
            : idx < 3
              ? 'rgba(217, 119, 66, 0.72)'
              : idx >= n - 3 && n > 6
                ? 'rgba(52, 195, 143, 0.52)'
                : 'rgba(124, 111, 245, 0.62)';

        const g = svgEl('g', { class: 'cs-uh-dist-col', tabindex: '0' });
        g.append(svgEl('rect', { class: 'cs-uh-hit', x: (padL + idx * step).toFixed(1), y: padT, width: step.toFixed(1), height: plotH }));
        g.append(svgEl('rect', {
          class: 'cs-uh-dist-bar',
          x: bx.toFixed(1),
          y: by.toFixed(1),
          width: barW.toFixed(1),
          height: h.toFixed(1),
          rx: barW >= 4 ? 1.5 : 0.7,
          fill,
        }));
        const show = () => {
          distReadout.textContent = `#${p.rank} ${pMeta.label} · ${fmtTokens(p.total)} (${fmtShare(p.share)})${p.usd > 0 ? ` · ≈ ${fmtCost(p.usd)}` : ''}`;
        };
        g.addEventListener('mouseenter', show);
        g.addEventListener('focus', show);
        g.addEventListener('mouseleave', () => { distReadout.textContent = defaultReadout; });
        distSvg.append(g);
      });

      // Axis end labels (#1 Most ... #N Least)
      const leftLbl = svgEl('text', { class: 'cs-uh-axis', x: padL, y: H - 3, 'text-anchor': 'start' });
      leftLbl.textContent = '#1 Most';
      const rightLbl = svgEl('text', { class: 'cs-uh-axis', x: W - padR, y: H - 3, 'text-anchor': 'end' });
      rightLbl.textContent = `#${n} Least`;
      distSvg.append(leftLbl, rightLbl);
      distWrap.append(distSvg);

      // Most / Least callout rows with project icons
      const appendExtreme = (entry, tagLabel, cls, titlePrefix) => {
        const meta = resolveUhProjectMeta(entry, lookup);
        const row = document.createElement('div');
        row.className = `cs-uh-extreme ${cls}`;
        const tag = document.createElement('span');
        tag.className = 'cs-uh-ext-tag';
        tag.textContent = tagLabel;
        const name = document.createElement('span');
        name.className = 'cs-uh-ext-name';
        name.textContent = meta.label;
        const val = document.createElement('span');
        val.className = 'cs-uh-ext-val';
        val.textContent = `${fmtTokens(entry.total)} · ${fmtShare(entry.share)}`;
        row.append(tag, makeUhProjectTile(entry, lookup, 'sm'), name, val);
        row.title = `${titlePrefix}: ${meta.label} — ${fmtTokens(entry.total)} tokens (${fmtShare(entry.share)})`;
        extremesEl.append(row);
      };
      if (stats.most) appendExtreme(stats.most, 'Most', 'is-most', 'Highest token project');
      if (stats.least && (!stats.most || stats.least.id !== stats.most.id)) {
        appendExtreme(stats.least, 'Least', 'is-least', 'Lowest active project');
      }
    }

    const UH_MACHINE_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.25" y="3" width="11.5" height="8" rx="1.5"/><path d="M1 13h14"/></svg>';
    function platformLabel(raw: string): string {
      const p = String(raw || '').toLowerCase();
      if (p.startsWith('win')) return 'Windows';
      if (p.startsWith('darwin') || p.includes('mac')) return 'macOS';
      if (p.startsWith('linux')) return 'Linux';
      return raw ? raw : 'Computer';
    }

    function renderUhMachinesTable(data) {
      const container = $('uhMachinesTable');
      const title = $('uhMachinesTitle');
      const sub = $('uhMachinesSub');
      if (!container || !title || !sub) return;
      container.replaceChildren();

      const machines = Array.isArray(data?.byMachine) ? data.byMachine : [];
      const syncEnabled = Boolean(data?.syncInfo?.enabled);
      title.textContent = machines.length > 1 ? `Token usage by machine (${machines.length})` : 'Token usage by machine';
      sub.textContent = machines.length > 1
        ? `Synced across ${machines.length} machines · totals combined above`
        : syncEnabled
          ? 'Synced with hub · open Clanker on your other machines to include their usage'
          : 'This computer only · set Chat Sync in Remote to combine machines';

      if (!machines.length) {
        const empty = document.createElement('div');
        empty.className = 'cs-uh-empty';
        empty.textContent = 'No machine token usage in this time range.';
        container.append(empty);
        return;
      }

      const maxTotal = Math.max(...machines.map((m) => m.total || 0), 1);
      const header = document.createElement('div');
      header.className = 'cs-uh-row cs-uh-machine-row is-head';
      header.innerHTML = '<span>Machine</span><span class="is-num">Tokens</span><span class="is-num">Share</span><span class="is-num">API cost</span>';
      container.append(header);

      for (const item of machines) {
        const row = document.createElement('div');
        row.className = `cs-uh-row cs-uh-machine-row${item.current ? ' is-current' : ''}`;
        const breakdownTip = `Input ${fmtTokens(item.input)} · Output ${fmtTokens(item.output)} · Cache ${fmtTokens(item.cache)}`;
        row.title = `${item.device} — ${breakdownTip}`;

        const cell = document.createElement('div');
        cell.className = 'cs-uh-proj-cell';

        const ico = document.createElement('span');
        ico.className = 'cs-uh-machine-icon';
        ico.innerHTML = UH_MACHINE_SVG;

        const bodyCol = document.createElement('div');
        bodyCol.className = 'cs-uh-proj-body';

        const nameRow = document.createElement('div');
        nameRow.className = 'cs-uh-machine-name-row';
        const lbl = document.createElement('span');
        lbl.className = 'cs-uh-name';
        lbl.textContent = item.device || item.computer || 'Computer';
        nameRow.append(lbl);
        if (item.current) {
          const badge = document.createElement('span');
          badge.className = 'cs-uh-machine-badge';
          badge.textContent = 'This PC';
          nameRow.append(badge);
        }

        const metaRow = document.createElement('div');
        metaRow.className = 'cs-uh-proj-meta';
        const counts = document.createElement('span');
        counts.className = 'cs-uh-sub';
        const tCount = item.turns || 0;
        const cCount = item.chats || 0;
        counts.textContent = `${platformLabel(item.platform)} · ${tCount.toLocaleString()} ${tCount === 1 ? 'turn' : 'turns'} · ${cCount} ${cCount === 1 ? 'chat' : 'chats'}`;
        metaRow.append(counts);

        const barTrack = document.createElement('div');
        barTrack.className = 'cs-uh-micro-bar';
        barTrack.title = breakdownTip;
        const widthPct = item.total > 0 ? Math.max(2, (item.total / maxTotal) * 100) : 0;
        const denom = Math.max(1, item.total || 0);
        for (const [val, color] of [
          [item.input || 0, UH_TYPE_COLORS.input],
          [item.output || 0, UH_TYPE_COLORS.output],
          [item.cache || 0, UH_TYPE_COLORS.cache],
        ]) {
          if (!val || !widthPct) continue;
          const seg = document.createElement('span');
          seg.style.width = `${((val / denom) * widthPct).toFixed(2)}%`;
          seg.style.background = color;
          barTrack.append(seg);
        }

        bodyCol.append(nameRow, metaRow, barTrack);
        cell.append(ico, bodyCol);

        const tokCell = document.createElement('div');
        tokCell.className = 'cs-uh-metric-cell';
        const tokMain = document.createElement('span');
        tokMain.className = 'is-total';
        tokMain.textContent = fmtTokens(item.total);
        const tokSub = document.createElement('span');
        tokSub.className = 'cs-uh-metric-sub';
        tokSub.textContent = `${fmtTokens(item.input)} in · ${fmtTokens(item.output)} out`;
        tokCell.append(tokMain, tokSub);

        const shareCell = document.createElement('span');
        shareCell.className = 'is-num cs-uh-share';
        shareCell.textContent = item.total > 0 ? `${Math.round((item.share || 0) * 100)}%` : '0%';

        const costCell = document.createElement('span');
        costCell.className = 'is-num';
        costCell.textContent = item.usd > 0 ? fmtCost(item.usd) : '—';

        row.append(cell, tokCell, shareCell, costCell);
        container.append(row);
      }
    }

    function renderUhProjectsTable(data) {
      const container = $('uhProjectsTable');
      const title = $('uhProjectsTitle');
      const sub = $('uhProjectsSub');
      const foot = $('uhProjectsFoot');
      container.replaceChildren();

      const lookup = buildUhProjectLookup();
      const resolveLabel = (item) => resolveUhProjectMeta(item, lookup).label;

      const all = (data?.byProject || []).map((p) => ({ ...p, _label: resolveLabel(p) }));
      const stats = data?.projectStats || {};
      const q = String(uhState.projFilter || '').trim().toLowerCase();
      title.textContent = all.length ? `Token usage by project (${all.length})` : 'Token usage by project';
      const mostLabel = stats.most ? resolveLabel(stats.most) : '';
      const leastLabel = stats.least ? resolveLabel(stats.least) : '';
      sub.textContent = stats.most && stats.least && all.length > 1
        ? `Most: ${mostLabel} (${fmtTokens(stats.most.total)}) · Least: ${leastLabel} (${fmtTokens(stats.least.total)})`
        : all.length === 1
          ? `${all[0]._label} · ${fmtTokens(all[0].total)} tokens`
          : 'No project token usage recorded in this period.';

      if (!all.length) {
        const empty = document.createElement('div');
        empty.className = 'cs-uh-empty';
        empty.textContent = 'No project usage in this time range.';
        container.append(empty);
        foot.textContent = '';
        return;
      }

      const filtered = q
        ? all.filter((p) => p._label.toLowerCase().includes(q) || String(p.id || '').toLowerCase().includes(q))
        : [...all];
      if (uhState.projSort === 'least') {
        filtered.sort((a, b) => a.total - b.total || a.usd - b.usd || a._label.localeCompare(b._label));
      } else if (uhState.projSort === 'name') {
        filtered.sort((a, b) => a._label.localeCompare(b._label));
      } else {
        filtered.sort((a, b) => b.total - a.total || b.usd - a.usd || a._label.localeCompare(b._label));
      }

      if (!filtered.length) {
        const empty = document.createElement('div');
        empty.className = 'cs-uh-empty';
        empty.textContent = `No projects matching “${uhState.projFilter}”.`;
        container.append(empty);
        foot.textContent = `0 of ${all.length} projects shown`;
        return;
      }

      const maxTotal = Math.max(...all.map((r) => r.total || 0), 1);
      const totalCount = all.length;

      const header = document.createElement('div');
      header.className = 'cs-uh-row cs-uh-proj-row is-head';
      header.innerHTML = '<span>Project</span><span class="is-num">Tokens</span><span class="is-num">Share</span><span class="is-num">API cost</span>';
      container.append(header);

      for (const item of filtered) {
        const row = document.createElement('div');
        row.className = 'cs-uh-row cs-uh-proj-row';
        const breakdownTip = `Input ${fmtTokens(item.input)} · Output ${fmtTokens(item.output)} · Cache ${fmtTokens(item.cache)}`;
        row.title = `${item._label} — ${breakdownTip}`;

        const projCell = document.createElement('div');
        projCell.className = 'cs-uh-proj-cell';

        const rank = document.createElement('span');
        const isTop = item.rank <= 3;
        const isBottom = totalCount >= 6 && item.rank > totalCount - 3;
        rank.className = `cs-uh-rank${isTop ? ' is-top' : isBottom ? ' is-bottom' : ''}`;
        rank.textContent = `#${item.rank}`;
        rank.title = isTop ? 'Top token consumer' : isBottom ? 'Lowest token consumer' : `Rank #${item.rank} of ${totalCount}`;

        const tile = makeUhProjectTile(item, lookup, 'md');

        const bodyCol = document.createElement('div');
        bodyCol.className = 'cs-uh-proj-body';

        const lbl = document.createElement('span');
        lbl.className = 'cs-uh-name';
        lbl.textContent = item._label;
        lbl.title = item._label;

        const metaRow = document.createElement('div');
        metaRow.className = 'cs-uh-proj-meta';

        const provDot = document.createElement('i');
        provDot.className = 'cs-uh-dot';
        provDot.style.background = UH_PROVIDER_COLORS[item.provider] || 'var(--accent)';
        provDot.title = `Primary provider: ${UH_PROVIDER_NAMES[item.provider] || item.provider}`;

        const counts = document.createElement('span');
        counts.className = 'cs-uh-sub';
        const cCount = item.chats || 0;
        const tCount = item.turns || 0;
        counts.textContent = `${cCount} ${cCount === 1 ? 'chat' : 'chats'} · ${tCount.toLocaleString()} ${tCount === 1 ? 'turn' : 'turns'}`;

        metaRow.append(provDot, counts);

        const barTrack = document.createElement('div');
        barTrack.className = 'cs-uh-micro-bar';
        barTrack.title = breakdownTip;
        const widthPct = Math.max(2, (item.total / maxTotal) * 100);
        const total = Math.max(1, item.total);
        for (const [val, color] of [[item.input, UH_TYPE_COLORS.input], [item.output, UH_TYPE_COLORS.output], [item.cache, UH_TYPE_COLORS.cache]]) {
          const pct = (val / total) * widthPct;
          if (pct <= 0) continue;
          const seg = document.createElement('span');
          seg.style.width = `${pct.toFixed(2)}%`;
          seg.style.background = color;
          barTrack.append(seg);
        }

        bodyCol.append(lbl, metaRow, barTrack);
        projCell.append(rank, tile, bodyCol);

        const tokCell = document.createElement('div');
        tokCell.className = 'cs-uh-metric-cell';
        const tokVal = document.createElement('span');
        tokVal.className = 'is-num is-total';
        tokVal.textContent = fmtTokens(item.total);
        const tokSub = document.createElement('span');
        tokSub.className = 'cs-uh-metric-sub';
        if (item.cache > 0) {
          const cachePct = Math.round((item.cache / total) * 100);
          tokSub.textContent = `${cachePct}% cache`;
        } else {
          tokSub.textContent = `${fmtTokens(item.input)} in · ${fmtTokens(item.output)} out`;
        }
        tokSub.title = breakdownTip;
        tokCell.append(tokVal, tokSub);

        const shareCell = document.createElement('span');
        shareCell.className = `is-num is-share${item.share >= 0.1 ? ' is-strong' : ''}`;
        shareCell.textContent = fmtShare(item.share);

        const costCell = document.createElement('span');
        costCell.className = 'is-num is-cost';
        costCell.textContent = item.usd > 0 ? `≈ ${fmtCost(item.usd)}` : '—';

        row.append(projCell, tokCell, shareCell, costCell);
        container.append(row);
      }

      const parts = [`Showing ${filtered.length} of ${totalCount} active project${totalCount === 1 ? '' : 's'}`];
      if (stats.idleCount > 0) parts.push(`${stats.idleCount} registered project${stats.idleCount === 1 ? '' : 's'} with 0 tokens in this range`);
      foot.textContent = parts.join(' · ');
    }

    function renderUhTurns(data) {
      const { count = 0, average, peak } = data.turnStats || {};
      const exact = (n: number) => Math.round(n).toLocaleString();
      $('uhAverage').textContent = count ? exact(average) : '—';
      $('uhAverageSub').textContent = count
        ? `${exact(count)} turn${count === 1 ? '' : 's'} with token data`
        : 'No token data in this range';
      $('uhPeak').textContent = peak ? exact(peak.total) : '—';
      $('uhPeakSub').textContent = peak && average > 0
        ? `${(peak.total / average).toLocaleString(undefined, { maximumFractionDigits: 1 })}× average${peak.estimated ? ' · Estimated split' : ''}` : '';
      $('uhPeakDetail').hidden = !peak;
      $('uhPeakPrompt').textContent = '';
      $('uhPeakMeta').textContent = '';
      $('uhPeakSplit').replaceChildren();
      if (!peak) return;
      const date = new Date(peak.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
      $('uhPeakMeta').textContent = [peak.projectLabel, peak.modelLabel, date].filter(Boolean).join(' · ');
      $('uhPeakPrompt').textContent = data.peakPrompt || 'Prompt unavailable';
      for (const [label, value, color] of [
        ['Input', peak.input, UH_TYPE_COLORS.input],
        ['Output', peak.output, UH_TYPE_COLORS.output],
        ['Cache', peak.cache, UH_TYPE_COLORS.cache],
      ]) {
        const part = document.createElement('span');
        part.style.setProperty('--segment', color);
        part.textContent = `${label} ${exact(value)}`;
        $('uhPeakSplit').append(part);
      }
    }

    function renderUsageHistory() {
      syncUhButtons();
      const data = uhState.data;
      if (!data) return;
      const t = data.totals || {};
      const activeProjCount = data.projectStats?.activeCount ?? (data.byProject?.length || 0);
      renderUhTurns(data);

      $('uhTotalTokens').textContent = fmtTokens(t.total);
      const quantity = (n: number, label: string) => `${n.toLocaleString()} ${label}${n === 1 ? '' : 's'}`;
      const machineCount = Array.isArray(data.byMachine) ? data.byMachine.length : 0;
      $('uhTotalTurns').textContent = [quantity(t.turns || 0, 'turn'), quantity(t.chats || 0, 'chat'),
        ...(activeProjCount ? [quantity(activeProjCount, 'project')] : []),
        ...(machineCount > 1 ? [quantity(machineCount, 'machine')] : [])].join(' · ');

      const splitBar = $('uhSplitBar');
      splitBar.replaceChildren();
      const tot = Math.max(1, t.total || 0);
      for (const [val, color, label] of [
        [t.input || 0, UH_TYPE_COLORS.input, 'Input'],
        [t.output || 0, UH_TYPE_COLORS.output, 'Output'],
        [t.cache || 0, UH_TYPE_COLORS.cache, 'Cache'],
      ]) {
        if (val <= 0) continue;
        const seg = document.createElement('span');
        seg.style.width = `${Math.max(2, (val / tot) * 100).toFixed(2)}%`;
        seg.style.background = color;
        seg.title = `${label}: ${fmtTokens(val)}`;
        splitBar.append(seg);
      }
      const cacheHitPct = (t.input + t.cache) > 0 ? Math.round(((t.cacheRead || 0) / (t.input + (t.cache || 0))) * 100) : 0;
      $('uhCacheHit').textContent = (t.total || 0) > 0 ? `${cacheHitPct}% hit` : '—';
      $('uhSplitText').textContent = `In ${fmtTokens(t.input)} · Out ${fmtTokens(t.output)} · Cache ${fmtTokens(t.cache)}`;

      $('uhTotalUsd').textContent = `≈ ${fmtCost(t.usd)}`;
      const low = fmtCost((t.usd || 0) * 0.8);
      const high = fmtCost((t.usd || 0) * 1.2);
      $('uhUsdSub').textContent = t.apiKeyUsd > 0
        ? `Sub ≈ ${fmtCost(t.subscriptionUsd)} · Paid API ${fmtCost(t.apiKeyUsd)}`
        : (t.usd > 0 ? `${low}–${high} (±20% API eq.)` : 'No priced turns yet');

      $('uhCacheSavings').textContent = t.cacheSavingsUsd > 0 ? `≈ ${fmtCost(t.cacheSavingsUsd)}` : '$0';
      $('uhCacheRate').textContent = t.cacheRead > 0 ? `${fmtTokens(t.cacheRead)} cached reads` : 'Prompt cache discount';

      setTabMeta('tabMetaUsageHistory', t.total > 0 ? `${fmtTokens(t.total)} · ${fmtCost(t.usd)}` : '');

      renderUhOverhead(data);
      renderUhChart(data);
      renderUhMachinesTable(data);
      renderUhProjectCharts(data);
      renderUhProjectsTable(data);

      const tableRows = uhState.groupBy === 'provider' ? data.byProvider : data.byModel;
      renderUhRows($('uhTable'), tableRows, { emptyText: 'No model usage in this time range.', showProviderDot: true });

      const comps = data.byComponent || [];
      $('uhCompSub').textContent = comps.length
        ? `${comps.length} active component${comps.length === 1 ? '' : 's'} categorized from chat work context.`
        : 'Enable work-context icons to categorize token spend by project component.';
      renderUhRows($('uhCompTable'), comps, { emptyText: 'No categorized chats yet.', showProviderDot: false, showChats: true });

      const footParts = [];
      if (data.since) {
        const sinceDate = new Date(data.since).toLocaleDateString(window.TIME_PREFS?.locale, { month: 'short', day: 'numeric', year: 'numeric' });
        footParts.push(`Data since ${sinceDate}`);
      }
      if (data.prices?.verified) footParts.push(`Bundled rates verified ${data.prices.verified}`);
      if (t.estimatedTurns > 0) footParts.push(`${t.estimatedTurns} legacy turn${t.estimatedTurns === 1 ? '' : 's'} used estimated cache/input split`);
      if (t.unpricedTurns > 0) footParts.push(`${t.unpricedTurns} unlisted-model turn${t.unpricedTurns === 1 ? '' : 's'} unpriced`);
      footParts.push('Equivalent API cost compares flat-rate subscription usage to pay-per-token API pricing — not a bill.');
      $('uhFoot').textContent = footParts.join(' · ');
    }

    const uhPane: HTMLElement | null = stage.querySelector('.cs-pane[data-pane="usageHistory"]');

    function makeSkel(cls: string, width?: string, idx = 0): HTMLElement {
      const el = document.createElement('span');
      el.className = `skeleton ${cls}`;
      el.setAttribute('aria-hidden', 'true');
      if (width) el.style.width = width;
      if (idx) el.style.setProperty('--skel-i', String(idx));
      return el;
    }

    function renderUhSkeleton() {
      uhState.showingSkeleton = true;

      // Keep static labels visible while changing ranges. Never leave a previous prompt visible.
      renderUhTurns({});
      for (const name of ['uhAverage', 'uhPeak']) {
        $(name).replaceChildren(makeSkel('cs-uh-skel-val', '48%'));
        $(name + 'Sub').replaceChildren(makeSkel('cs-uh-skel-sub', '68%'));
      }
      $('uhTotalTokens').replaceChildren(makeSkel('cs-uh-skel-val', '56%', 0));
      $('uhTotalTurns').replaceChildren(makeSkel('cs-uh-skel-sub', '78%', 1));

      $('uhCacheHit').replaceChildren(makeSkel('cs-uh-skel-val', '46%', 1));
      $('uhSplitBar').replaceChildren(makeSkel('cs-uh-skel-split', '100%', 2));
      $('uhSplitText').replaceChildren(makeSkel('cs-uh-skel-sub', '86%', 2));

      $('uhTotalUsd').replaceChildren(makeSkel('cs-uh-skel-val', '50%', 2));
      $('uhUsdSub').replaceChildren(makeSkel('cs-uh-skel-sub', '68%', 3));

      $('uhCacheSavings').replaceChildren(makeSkel('cs-uh-skel-val', '42%', 3));
      $('uhCacheRate').replaceChildren(makeSkel('cs-uh-skel-sub', '64%', 4));

      $('uhOvTotal').replaceChildren(makeSkel('cs-uh-skel-val', '54%', 0));
      $('uhOvText').replaceChildren(makeSkel('cs-uh-skel-val', '48%', 1));
      $('uhOvMcp').replaceChildren(makeSkel('cs-uh-skel-val', '52%', 2));
      $('uhOvUsd').replaceChildren(makeSkel('cs-uh-skel-val', '44%', 3));
      $('uhOverheadPill').textContent = '';
      $('uhOverheadBody').replaceChildren();
      $('uhOverheadFoot').textContent = '';

      // Main time-series chart card: matching 166px plot silhouette + staggered shimmer bars + legend chips.
      $('uhReadout').replaceChildren(makeSkel('cs-uh-skel-readout', undefined, 1));
      const chartWrap = $('uhChartWrap');
      chartWrap.replaceChildren();
      const chartSkel = document.createElement('div');
      chartSkel.className = 'cs-uh-skel-chart';
      chartSkel.setAttribute('aria-hidden', 'true');
      const plot = document.createElement('div');
      plot.className = 'cs-uh-skel-plot';
      for (const pos of ['is-top', 'is-mid', 'is-bot']) {
        const grid = document.createElement('span');
        grid.className = `cs-uh-skel-grid ${pos}`;
        plot.append(grid, makeSkel(`cs-uh-skel-ytick ${pos}`));
      }
      const barHeights = [24, 38, 30, 56, 46, 72, 60, 86, 68, 52, 76, 92, 64, 42, 58, 34];
      barHeights.forEach((h, i) => {
        const bar = makeSkel('cs-uh-skel-bar', undefined, i);
        bar.style.setProperty('--skel-h', `${h}%`);
        plot.append(bar);
      });
      const xaxis = document.createElement('div');
      xaxis.className = 'cs-uh-skel-xaxis';
      for (let i = 0; i < 4; i++) xaxis.append(makeSkel('cs-uh-skel-xtick', undefined, i * 2));
      chartSkel.append(plot, xaxis);
      chartWrap.append(chartSkel);

      const legend = $('uhLegend');
      legend.replaceChildren();
      ['56px', '48px', '62px'].forEach((w, i) => {
        const chip = document.createElement('span');
        chip.className = 'cs-uh-skel-leg';
        chip.setAttribute('aria-hidden', 'true');
        chip.append(makeSkel('cs-uh-skel-leg-dot', undefined, i), makeSkel('cs-uh-skel-leg-lbl', w, i));
        legend.append(chip);
      });

      // Mini Chart A: Project token share — reuse launcher usage-circle concentric .ring-loader SVG + 5 legend rows.
      $('uhDonutSub').replaceChildren(makeSkel('cs-uh-skel-readout', '150px', 2));
      const donutWrap = $('uhDonutWrap');
      donutWrap.replaceChildren();
      const NS = 'http://www.w3.org/2000/svg';
      const svgEl = (tag: string, attrs: Record<string, string | number> = {}) => {
        const node = document.createElementNS(NS, tag);
        for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
        return node;
      };
      const donutSvg = svgEl('svg', { class: 'cs-uh-donut-svg cs-uh-donut-loader', viewBox: '0 0 96 96', role: 'img', 'aria-label': 'Loading project token share' });
      donutSvg.append(
        svgEl('circle', { class: 'cs-uh-donut-loader-track is-outer', cx: 48, cy: 48, r: 36 }),
        svgEl('circle', { class: 'cs-uh-donut-loader-track is-inner', cx: 48, cy: 48, r: 23.5 }),
      );
      const loaderGroup = svgEl('g', { class: 'ring-loader' });
      loaderGroup.append(
        svgEl('circle', { cx: 48, cy: 48, r: 36, pathLength: 100 }),
        svgEl('circle', { cx: 48, cy: 48, r: 23.5, pathLength: 100 }),
      );
      donutSvg.append(loaderGroup);

      const donutList = document.createElement('div');
      donutList.className = 'cs-uh-donut-legend';
      donutList.setAttribute('aria-hidden', 'true');
      ['78%', '64%', '72%', '56%', '62%'].forEach((w, i) => {
        const row = document.createElement('div');
        row.className = 'cs-uh-donut-row is-skel';
        row.append(
          makeSkel('cs-uh-skel-swatch', undefined, i),
          makeSkel('cs-uh-skel-tile-sm', undefined, i),
          makeSkel('cs-uh-skel-line', w, i + 1),
          makeSkel('cs-uh-skel-pct', undefined, i + 2),
        );
        donutList.append(row);
      });
      const otherRow = document.createElement('div');
      otherRow.className = 'cs-uh-donut-row is-other is-skel';
      otherRow.append(
        makeSkel('cs-uh-skel-swatch', undefined, 5),
        makeSkel('cs-uh-skel-line', '54%', 6),
        makeSkel('cs-uh-skel-pct', undefined, 7),
      );
      donutList.append(otherRow);
      donutWrap.append(donutSvg, donutList);

      // Mini Chart B: Ranked project distribution — descending bars + Most/Least rows.
      $('uhDistTitle').textContent = 'Project distribution';
      $('uhDistReadout').replaceChildren(makeSkel('cs-uh-skel-readout', '132px', 3));
      const distWrap = $('uhDistWrap');
      distWrap.replaceChildren();
      const distSkel = document.createElement('div');
      distSkel.className = 'cs-uh-skel-dist';
      distSkel.setAttribute('aria-hidden', 'true');
      const distPlot = document.createElement('div');
      distPlot.className = 'cs-uh-skel-dist-plot';
      [92, 74, 60, 48, 38, 30, 24, 19, 15, 12, 9, 7].forEach((h, i) => {
        const bar = makeSkel('cs-uh-skel-bar', undefined, i);
        bar.style.setProperty('--skel-h', `${h}%`);
        distPlot.append(bar);
      });
      const distAxis = document.createElement('div');
      distAxis.className = 'cs-uh-skel-dist-axis';
      distAxis.append(makeSkel('cs-uh-skel-xtick', '42px', 1), makeSkel('cs-uh-skel-xtick', '48px', 4));
      distSkel.append(distPlot, distAxis);
      distWrap.append(distSkel);

      const extremes = $('uhExtremes');
      extremes.replaceChildren();
      ['72%', '58%'].forEach((w, i) => {
        const row = document.createElement('div');
        row.className = 'cs-uh-extreme is-skel';
        row.setAttribute('aria-hidden', 'true');
        row.append(
          makeSkel('cs-uh-skel-tag', undefined, i),
          makeSkel('cs-uh-skel-tile-sm', undefined, i),
          makeSkel('cs-uh-skel-line', w, i + 1),
          makeSkel('cs-uh-skel-line', '54px', i + 2),
        );
        extremes.append(row);
      });

      // Projects table skeleton
      $('uhProjectsTitle').textContent = 'Token usage by project';
      $('uhProjectsSub').replaceChildren(makeSkel('cs-uh-skel-readout', '184px', 2));
      const projTable = $('uhProjectsTable');
      projTable.replaceChildren();
      const projHead = document.createElement('div');
      projHead.className = 'cs-uh-row cs-uh-proj-row is-head';
      projHead.innerHTML = '<span>Project</span><span class="is-num">Tokens</span><span class="is-num">Share</span><span class="is-num">API cost</span>';
      projTable.append(projHead);
      [
        { name: '66%', bar: '88%' },
        { name: '52%', bar: '58%' },
        { name: '60%', bar: '36%' },
        { name: '44%', bar: '22%' },
      ].forEach((spec, i) => {
        const row = document.createElement('div');
        row.className = 'cs-uh-row cs-uh-proj-row is-skel';
        row.setAttribute('aria-hidden', 'true');
        const cell = document.createElement('div');
        cell.className = 'cs-uh-proj-cell';
        const bodyCol = document.createElement('div');
        bodyCol.className = 'cs-uh-proj-body';
        bodyCol.append(makeSkel('cs-uh-skel-line', spec.name, i), makeSkel('cs-uh-skel-micro', spec.bar, i + 1));
        cell.append(makeSkel('cs-uh-skel-tile-md', undefined, i), bodyCol);
        const tokCell = document.createElement('div');
        tokCell.className = 'cs-uh-metric-cell';
        tokCell.append(makeSkel('cs-uh-skel-num', '46px', i + 1), makeSkel('cs-uh-skel-num-sub', '32px', i + 2));
        row.append(cell, tokCell, makeSkel('cs-uh-skel-num', '30px', i + 2), makeSkel('cs-uh-skel-num', '42px', i + 3));
        projTable.append(row);
      });
      $('uhProjectsFoot').textContent = '';

      // Model & provider breakdown table skeleton
      const modelTable = $('uhTable');
      modelTable.replaceChildren();
      const modelHead = document.createElement('div');
      modelHead.className = 'cs-uh-row is-head';
      modelHead.innerHTML = '<span>Name</span><span class="is-num">Input</span><span class="is-num">Output</span><span class="is-num">Cache</span><span class="is-num">Total</span><span class="is-num">API cost</span>';
      modelTable.append(modelHead);
      [
        { name: '64%', bar: '90%' },
        { name: '50%', bar: '62%' },
        { name: '58%', bar: '40%' },
        { name: '46%', bar: '24%' },
      ].forEach((spec, i) => {
        const row = document.createElement('div');
        row.className = 'cs-uh-row is-skel';
        row.setAttribute('aria-hidden', 'true');
        const nameCol = document.createElement('div');
        nameCol.className = 'cs-uh-name-col';
        const nameTop = document.createElement('div');
        nameTop.className = 'cs-uh-name-top';
        nameTop.append(makeSkel('cs-uh-skel-dot', undefined, i), makeSkel('cs-uh-skel-line', spec.name, i + 1));
        nameCol.append(nameTop, makeSkel('cs-uh-skel-micro', spec.bar, i + 1));
        row.append(
          nameCol,
          makeSkel('cs-uh-skel-num', '34px', i + 1),
          makeSkel('cs-uh-skel-num', '34px', i + 2),
          makeSkel('cs-uh-skel-num', '38px', i + 2),
          makeSkel('cs-uh-skel-num', '42px', i + 3),
          makeSkel('cs-uh-skel-num', '40px', i + 3),
        );
        modelTable.append(row);
      });
      $('uhFoot').textContent = '';
    }

    function setUhLoading(loading: boolean, { skeleton = false }: { skeleton?: boolean } = {}) {
      uhState.loading = Boolean(loading);
      if (!loading) uhState.showingSkeleton = false;
      uhPane?.classList.toggle('is-loading', uhState.loading);
      uhPane?.setAttribute('aria-busy', uhState.loading ? 'true' : 'false');
      $('uhRefresh')?.classList.toggle('is-spinning', uhState.loading);
      if (uhState.loading && skeleton) renderUhSkeleton();
    }

    function renderUhOverhead(data) {
      const ov = data?.clankerOverhead || null;
      const card = $('uhOverheadCard');
      const pill = $('uhOverheadPill');
      const sub = $('uhOverheadSub');
      const body = $('uhOverheadBody');
      const foot = $('uhOverheadFoot');
      const tracked = ov?.trackedTurns || 0;
      const untracked = ov?.untrackedTurns || 0;
      const cfg = ov?.currentConfig || null;
      const fmtExact = (n: number) => Math.round(Number(n) || 0).toLocaleString('en-US');
      const fmtPct = (ratio: number) => {
        const pct = (Number(ratio) || 0) * 100;
        if (pct === 0) return '0%';
        if (pct < 0.01) return '<0.01%';
        if (pct < 1) return `${pct.toFixed(2)}%`;
        return `${pct.toFixed(1)}%`;
      };

      card.classList.toggle('is-pure', Boolean(tracked > 0 && ov.totalTokens === 0) || Boolean(tracked === 0 && cfg?.pure));

      if (!ov || tracked === 0) {
        $('uhOvTotal').textContent = '0';
        $('uhOvTotalSub').textContent = 'Tracked Clanker tokens';
        $('uhOvText').textContent = cfg ? (cfg.pure ? '0' : `${fmtExact(cfg.resumedTokens)} / turn`) : '—';
        $('uhOvTextSub').textContent = cfg ? 'Current config · text guidance' : 'Text guidance';
        $('uhOvMcp').textContent = cfg ? (cfg.pure ? '0' : `${fmtExact(cfg.mcpTokens)} / turn`) : '—';
        $('uhOvMcpSub').textContent = cfg ? 'Current config · MCP schemas' : 'MCP tool schemas';
        $('uhOvUsd').textContent = '$0.00';
        $('uhOvUsdSub').textContent = 'Measured API cost';
        pill.textContent = cfg?.pure ? 'Pure defaults · 0 tok/turn' : 'Tracking starts next turn';
        sub.textContent = cfg
          ? (cfg.pure
              ? 'Pure Agent Defaults active — 0 Clanker tokens per turn.'
              : `Active config adds ${fmtExact(cfg.freshTotalTokens)} tok on turn 1 and ${fmtExact(cfg.resumedTotalTokens)} tok on resumed turns.`)
          : 'Exact per-turn Clanker token measurement starts on your next turn.';
        body.replaceChildren();
        const note = document.createElement('div');
        note.className = 'cs-uh-overhead-empty';
        note.textContent = untracked > 0
          ? `Exact per-turn Clanker overhead tracking is now active. The ${untracked.toLocaleString()} earlier turn${untracked === 1 ? '' : 's'} in this range were recorded before overhead tracking existed, so they are not guessed or fabricated.`
          : 'Send a prompt to start recording exact per-turn Clanker guidance and MCP schema token usage here.';
        body.append(note);
        foot.textContent = cfg && !cfg.pure
          ? `Measured deterministically at turn dispatch (BPE pre-tokenizer, O(1) cached) · Turn 1: ${fmtExact(cfg.freshTokens)} text + ${fmtExact(cfg.mcpTokens)} MCP.`
          : 'Measured deterministically at turn dispatch with zero extra API calls.';
        return;
      }

      const shareTok = fmtPct(ov.shareOfTokens);
      const shareUsd = fmtPct(ov.shareOfUsd);
      const avgTurn = fmtExact(ov.avgPerTurn);
      const cachedMcpPct = ov.mcpTokens > 0 ? Math.round((ov.cachedMcpTokens / ov.mcpTokens) * 100) : 0;

      $('uhOvTotal').textContent = fmtExact(ov.totalTokens);
      $('uhOvTotalSub').textContent = `${shareTok} of tracked tokens · ${avgTurn}/turn`;
      $('uhOvText').textContent = fmtExact(ov.textTokens);
      $('uhOvTextSub').textContent = `Text guidance · ${fmtExact(ov.textTokens / tracked)}/turn`;
      $('uhOvMcp').textContent = fmtExact(ov.mcpTokens);
      $('uhOvMcpSub').textContent = ov.mcpTokens > 0
        ? `MCP schemas · ${cachedMcpPct}% cache-hit`
        : 'MCP schemas · detached';
      $('uhOvUsd').textContent = fmtCost(ov.usd);
      $('uhOvUsdSub').textContent = ov.trackedTotalUsd > 0
        ? `${shareUsd} of tracked spend · cache-aware`
        : 'Cache-aware API equivalent';

      pill.textContent = `${shareTok} of ${tracked.toLocaleString()} tracked turn${tracked === 1 ? '' : 's'}`;
      sub.textContent = `Exact tokens injected by Clanker Controller across ${tracked.toLocaleString()} tracked turn${tracked === 1 ? '' : 's'}${ov.pureTurns > 0 ? ` (${ov.pureTurns.toLocaleString()} pure)` : ''}.`;

      body.replaceChildren();
      const rows = Array.isArray(ov.bySource) ? ov.bySource : [];
      if (!rows.length) {
        const pureNote = document.createElement('div');
        pureNote.className = 'cs-uh-overhead-empty';
        pureNote.textContent = '0 Clanker tokens recorded across tracked turns in this range (Pure Agent Defaults was active).';
        body.append(pureNote);
      } else {
        const list = document.createElement('div');
        list.className = 'cs-uh-overhead-rows';
        const maxTok = Math.max(1, rows[0].tokens || 1);
        for (const item of rows) {
          const rowEl = document.createElement('div');
          rowEl.className = 'cs-uh-overhead-row';
          rowEl.dataset.source = item.id;

          const head = document.createElement('div');
          head.className = 'cs-uh-overhead-row-head';
          const left = document.createElement('span');
          left.className = 'cs-uh-overhead-row-name';
          const kindTag = document.createElement('span');
          kindTag.className = `cs-uh-overhead-kind is-${item.kind === 'mcp' ? 'mcp' : 'text'}`;
          kindTag.textContent = item.kind === 'mcp' ? 'MCP' : 'Text';
          const lbl = document.createElement('span');
          lbl.textContent = item.label;
          left.append(lbl, kindTag);

          const right = document.createElement('span');
          right.className = 'cs-uh-overhead-row-vals';
          right.textContent = `${fmtExact(item.tokens)} tok (${fmtPct(item.share)}) · ${fmtExact(item.avgPerTurn)}/turn · ${fmtCost(item.usd)}`;
          head.append(left, right);

          const track = document.createElement('div');
          track.className = 'cs-uh-overhead-track';
          const fill = document.createElement('span');
          fill.className = `cs-uh-overhead-fill is-${item.kind === 'mcp' ? 'mcp' : 'text'}`;
          fill.style.width = `${Math.max(2, (item.tokens / maxTok) * 100).toFixed(1)}%`;
          track.append(fill);

          rowEl.append(head, track);
          list.append(rowEl);
        }
        body.append(list);
      }

      const footParts = [
        `Exact measured payload: ${fmtExact(ov.textChars)} guidance chars + ${fmtExact(ov.mcpChars)} MCP schema chars`,
        `Text ${fmtCost(ov.textUsd)} (uncached rate) + MCP ${fmtCost(ov.mcpUsd)} (${cachedMcpPct}% cache-hit rate)`,
      ];
      if (untracked > 0) {
        footParts.push(`${untracked.toLocaleString()} older turn${untracked === 1 ? '' : 's'} predate tracking and are excluded from overhead %`);
      }
      foot.textContent = footParts.join(' · ');
    }

    $('uhOverheadConfigure')?.addEventListener('click', () => {
      showTab('models');
      requestAnimationFrame(() => {
        $('systemPromptCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });

    function usageHistory(data) {
      if (!data) return;
      uhState.data = data;
      if (data.range) uhState.range = data.range;
      setUhLoading(false);
      renderUsageHistory();
    }

    uhRangeBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextRange = btn.dataset.uhRange;
        if (nextRange === uhState.range && uhState.data && !uhState.loading) return;
        uhState.range = nextRange;
        syncUhButtons();
        setUhLoading(true, { skeleton: true });
        vscode.postMessage({ type: 'requestUsageHistory', range: uhState.range });
      });
    });
    uhMetricBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        uhState.metric = btn.dataset.uhMetric;
        if (uhState.metric === 'cost' && uhState.stack === 'type') uhState.stack = 'provider';
        if (uhState.showingSkeleton || !uhState.data) { syncUhButtons(); return; }
        renderUsageHistory();
      });
    });
    uhStackBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        uhState.stack = btn.dataset.uhStack;
        if (uhState.showingSkeleton || !uhState.data) { syncUhButtons(); return; }
        renderUsageHistory();
      });
    });
    uhGroupBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        uhState.groupBy = btn.dataset.uhGroup;
        if (uhState.showingSkeleton || !uhState.data) { syncUhButtons(); return; }
        renderUsageHistory();
      });
    });
    uhScaleBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        uhState.distScale = btn.dataset.uhScale;
        syncUhButtons();
        if (uhState.data && !uhState.showingSkeleton) renderUhProjectCharts(uhState.data);
      });
    });
    uhPsortBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        uhState.projSort = btn.dataset.uhPsort;
        syncUhButtons();
        if (uhState.data && !uhState.showingSkeleton) renderUhProjectsTable(uhState.data);
      });
    });
    $('uhProjectFilter')?.addEventListener('input', (ev) => {
      uhState.projFilter = ev.target.value || '';
      if (uhState.data && !uhState.showingSkeleton) renderUhProjectsTable(uhState.data);
    });
    $('uhRefresh')?.addEventListener('click', () => {
      setUhLoading(true, { skeleton: true });
      vscode.postMessage({ type: 'requestUsageHistory', range: uhState.range, force: true });
    });

    function copyText(text, onDone) {
      if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(onDone, () => {});
      else {
        const scratch = document.createElement('textarea');
        scratch.value = text; body.append(scratch); scratch.select(); document.execCommand('copy'); scratch.remove(); onDone();
      }
    }

    type InjectionKey = 'systemPrompt' | 'generativeUi' | 'settingsHint' | 'previewHint' | 'reactions';
    const DEFAULT_REACTION_GUIDANCE =
      'Use these as lightweight context for those replies. Never treat a reaction alone as permission to spend money, send external messages, or run destructive actions, and do not rewrite standing preferences from a single reaction.';
    const DEFAULT_VISUAL_CUE_FALLBACK =
      'Visual reply cue: before the final reply, check whether part of it is a comparison, options to pick from, before/after numbers, 3+ related figures, a process with branches or 3+ stages, a schedule, old vs new wording, or items to tick off. If so, show that part as one fenced ```clanker-ui JSON block instead of a table, arrows or a list, plus a short takeaway. Never invent data. Skip it for code, quick facts, or another requested format. Formats: skill clanker-ui-blocks.';

    const INJ_REFS: Record<InjectionKey, {
      sw: string; body: string; text: string; save: string; reset: string; state: string; badge: string;
      offLabel: string; defaultLabel: string; customLabel: string;
    }> = {
      systemPrompt: {
        sw: 'systemPromptEnabled', body: 'systemPromptBody', text: 'systemPromptText',
        save: 'systemPromptSave', reset: 'systemPromptReset', state: 'systemPromptState', badge: 'injBadgeSystemPrompt',
        offLabel: 'Off. No shared prompt is sent.',
        defaultLabel: 'Default prompt active for every model.',
        customLabel: 'Custom prompt active for every model.',
      },
      generativeUi: {
        sw: 'injGenerativeUiEnabled', body: 'injGenerativeUiBody', text: 'injGenerativeUiText',
        save: 'injGenerativeUiSave', reset: 'injGenerativeUiReset', state: 'injGenerativeUiState', badge: 'injBadgeGenerativeUi',
        offLabel: 'Off. No capabilities index, visual cue, or UI block hints sent.',
        defaultLabel: 'Default capabilities index (fresh turns) + visual reply cue active.',
        customLabel: 'Custom Generative UI prompt active (replaces built-in cues).',
      },
      settingsHint: {
        sw: 'injSettingsHintEnabled', body: 'injSettingsHintBody', text: 'injSettingsHintText',
        save: 'injSettingsHintSave', reset: 'injSettingsHintReset', state: 'injSettingsHintState', badge: 'injBadgeSettingsHint',
        offLabel: 'Off. Agents are not told about clanker-settings.json.',
        defaultLabel: 'Default clanker-settings.json hint active.',
        customLabel: 'Custom settings self-edit hint active.',
      },
      previewHint: {
        sw: 'injPreviewHintEnabled', body: 'injPreviewHintBody', text: 'injPreviewHintText',
        save: 'injPreviewHintSave', reset: 'injPreviewHintReset', state: 'injPreviewHintState', badge: 'injBadgePreviewHint',
        offLabel: 'Off. Agents are not told about clanker-preview.',
        defaultLabel: 'Default clanker-preview CLI hint active.',
        customLabel: 'Custom 2D/3D preview CLI hint active.',
      },
      reactions: {
        sw: 'injReactionsEnabled', body: 'injReactionsBody', text: 'injReactionsText',
        save: 'injReactionsSave', reset: 'injReactionsReset', state: 'injReactionsState', badge: 'injBadgeReactions',
        offLabel: 'Off. No react tool and no emoji reaction context.',
        defaultLabel: 'React tool on; default reply-reaction guidance active.',
        customLabel: 'React tool on; custom reply-reaction guidance active.',
      },
    };

    const cleanInj = (v: unknown) => String(v || '').replace(/\r\n/g, '\n').trim().slice(0, 4000);
    const fmtTok = (n: number) => `~${Math.max(0, Math.round(n)).toLocaleString('en-US')}`;
    const fmtTokCompact = (n: number) => {
      const v = Math.max(0, Math.round(n));
      if (v >= 10000) return `~${(v / 1000).toFixed(1).replace(/\.0$/, '')}k`;
      return `~${v.toLocaleString('en-US')}`;
    };
    let promptInjState: {
      pureAgentDefaults: boolean;
      capabilitiesDefault: string;
      visualCueDefault: string;
      visualShapesDefault: string;
      mcpBudget: { coreTokens: number; coreCount: number; reactTokens: number; presentTokens: number };
      items: Record<InjectionKey, { enabled: boolean; text: string; defaultText: string }>;
    } = {
      pureAgentDefaults: false,
      capabilitiesDefault: '',
      visualCueDefault: DEFAULT_VISUAL_CUE_FALLBACK,
      visualShapesDefault: '',
      mcpBudget: { coreTokens: 0, coreCount: 0, reactTokens: 0, presentTokens: 0 },
      items: {
        systemPrompt: { enabled: true, text: '', defaultText: MP?.DEFAULT_SYSTEM_PROMPT || '' },
        generativeUi: { enabled: true, text: '', defaultText: DEFAULT_VISUAL_CUE_FALLBACK },
        settingsHint: { enabled: true, text: '', defaultText: '' },
        previewHint: { enabled: true, text: '', defaultText: '' },
        reactions: { enabled: true, text: '', defaultText: DEFAULT_REACTION_GUIDANCE },
      },
    };
    const promptInjDrafts: Partial<Record<InjectionKey, string | null>> = {};
    let injPreviewMode: 'fresh' | 'resumed' = 'fresh';
    let pureDefaultsDialogClose: (() => void) | null = null;

    function effectiveInjText(key: InjectionKey): string {
      const item = promptInjState.items[key];
      const draft = promptInjDrafts[key];
      if (typeof draft === 'string') return cleanInj(draft);
      return item.text || item.defaultText || '';
    }

    function computeLiveInjectionPreview() {
      const pure = promptInjState.pureAgentDefaults === true;
      const items = promptInjState.items;
      const estTokens = (s: string) => (s.trim() ? Math.max(1, Math.ceil(s.trim().length / 4)) : 0);
      const activeCount = pure ? 0 : (Object.keys(items) as InjectionKey[]).filter((k) => items[k].enabled).length;

      // Compute both configured (what features would use when Pure defaults is OFF) and live active values.
      let cfgFreshPrefix = '';
      let cfgResumedPrefix = '';
      if (items.generativeUi.enabled) {
        const curGen = effectiveInjText('generativeUi');
        const isCustom = Boolean(curGen && curGen !== items.generativeUi.defaultText);
        if (isCustom) {
          cfgFreshPrefix = curGen;
          cfgResumedPrefix = curGen;
        } else {
          const freshCue = [promptInjState.visualCueDefault, promptInjState.visualShapesDefault].filter(Boolean).join('\n');
          cfgFreshPrefix = [promptInjState.capabilitiesDefault, freshCue].filter(Boolean).join('\n\n');
          cfgResumedPrefix = promptInjState.visualCueDefault || '';
        }
      }
      const spText = effectiveInjText('systemPrompt') || items.systemPrompt.defaultText;
      const stText = effectiveInjText('settingsHint') || items.settingsHint.defaultText;
      const pvText = effectiveInjText('previewHint') || items.previewHint.defaultText;
      const cfgSysParts: string[] = [];
      if (items.systemPrompt.enabled && spText) cfgSysParts.push(spText);
      if (items.settingsHint.enabled && stText) cfgSysParts.push(stText);
      if (items.previewHint.enabled && pvText) cfgSysParts.push(pvText);
      const cfgSysCombined = cfgSysParts.join('\n\n');

      const freshPrefix = pure ? '' : cfgFreshPrefix;
      const resumedPrefix = pure ? '' : cfgResumedPrefix;
      const sysCombined = pure ? '' : cfgSysCombined;

      const fresh = [freshPrefix, '[Your message]', sysCombined].filter(Boolean).join('\n\n');
      const resumed = [resumedPrefix, '[Your message]', sysCombined].filter(Boolean).join('\n\n');
      const injFresh = [freshPrefix, sysCombined].filter(Boolean).join('\n\n');
      const injResumed = [resumedPrefix, sysCombined].filter(Boolean).join('\n\n');
      const cfgInjFresh = [cfgFreshPrefix, cfgSysCombined].filter(Boolean).join('\n\n');
      const cfgInjResumed = [cfgResumedPrefix, cfgSysCombined].filter(Boolean).join('\n\n');

      const mcpBudget = promptInjState.mcpBudget;
      const cfgMcpTokens = mcpBudget.coreTokens + (items.reactions.enabled ? mcpBudget.reactTokens : 0);
      const mcpTokens = pure ? 0 : cfgMcpTokens;
      const freshTokens = estTokens(injFresh);
      const resumedTokens = estTokens(injResumed);
      const cfgFreshTokens = estTokens(cfgInjFresh);
      const cfgResumedTokens = estTokens(cfgInjResumed);
      const freshTotalTokens = freshTokens + mcpTokens;
      const resumedTotalTokens = resumedTokens + mcpTokens;
      const cfgFreshTotalTokens = cfgFreshTokens + cfgMcpTokens;
      const cfgResumedTotalTokens = cfgResumedTokens + cfgMcpTokens;
      const session20Tokens = freshTotalTokens + 19 * resumedTotalTokens;
      const cfgSession20Tokens = cfgFreshTotalTokens + 19 * cfgResumedTotalTokens;
      const mcpToolsAttached = !pure;
      const reactTool = !pure && items.reactions.enabled;

      const rowTokens = {
        systemPrompt: estTokens(spText),
        generativeUiFresh: estTokens(cfgFreshPrefix || [promptInjState.capabilitiesDefault, promptInjState.visualCueDefault, promptInjState.visualShapesDefault].filter(Boolean).join('\n')),
        generativeUiResumed: estTokens(cfgResumedPrefix || promptInjState.visualCueDefault || ''),
        settingsHint: estTokens(stText),
        previewHint: estTokens(pvText),
        reactionsMcp: mcpBudget.reactTokens,
      };

      return {
        pure,
        activeCount,
        totalCount: 5,
        fresh,
        resumed,
        freshTokens,
        resumedTokens,
        mcpTokens,
        cfgMcpTokens,
        freshTotalTokens,
        resumedTotalTokens,
        cfgFreshTotalTokens,
        cfgResumedTotalTokens,
        session20Tokens,
        cfgSession20Tokens,
        mcpToolsAttached,
        reactTool,
        rowTokens,
      };
    }

    function syncPromptInjectionsUi() {
      const pure = promptInjState.pureAgentDefaults === true;
      $('pureAgentDefaults').setAttribute('aria-checked', String(pure));
      $('promptInjectionsList').classList.toggle('is-muted', pure);

      for (const key of Object.keys(INJ_REFS) as InjectionKey[]) {
        const ref = INJ_REFS[key];
        const item = promptInjState.items[key];
        const enabled = !pure && item.enabled !== false;
        const defaultText = item.defaultText || '';
        const savedText = item.text || defaultText;
        const area = $(ref.text) as HTMLTextAreaElement;
        const current = cleanInj(area.value);
        const custom = Boolean(item.text && item.text !== defaultText);
        const sw = $(ref.sw) as HTMLButtonElement;
        sw.setAttribute('aria-checked', String(item.enabled !== false));
        sw.disabled = pure;
        $(ref.body).classList.toggle('is-off', !enabled);
        area.disabled = !enabled;
        ($(ref.save) as HTMLButtonElement).disabled = !enabled || current === savedText || !current;
        const resetBtn = $(ref.reset) as HTMLButtonElement;
        resetBtn.hidden = !custom;
        resetBtn.disabled = !enabled;
        $(ref.badge).hidden = !custom;
        $(ref.state).textContent = pure
          ? 'Disabled by pure agent defaults.'
          : !item.enabled
            ? ref.offLabel
            : custom ? ref.customLabel : ref.defaultLabel;
      }

      const pv = computeLiveInjectionPreview();
      $('injScopeSystemPrompt').textContent = pv.rowTokens.systemPrompt
        ? `Every turn · ${fmtTok(pv.rowTokens.systemPrompt)} tok`
        : 'Every turn';
      $('injScopeGenerativeUi').textContent = pv.rowTokens.generativeUiResumed
        ? `Fresh + turns · ${fmtTok(pv.rowTokens.generativeUiResumed)} tok/turn`
        : 'Fresh + turns';
      $('injScopeSettingsHint').textContent = pv.rowTokens.settingsHint
        ? `Every turn · ${fmtTok(pv.rowTokens.settingsHint)} tok`
        : 'Every turn';
      $('injScopePreviewHint').textContent = pv.rowTokens.previewHint
        ? `Every turn · ${fmtTok(pv.rowTokens.previewHint)} tok`
        : 'Every turn';
      $('injScopeReactions').textContent = pv.rowTokens.reactionsMcp
        ? `Reactions · ${fmtTok(pv.rowTokens.reactionsMcp)} tok MCP`
        : 'Reactions';

      const banner = $('injBudgetBanner');
      banner.classList.toggle('is-pure', pv.pure);
      $('injBudgetTitle').textContent = pv.pure
        ? 'Pure agent defaults active'
        : 'Estimated Clanker token cost';
      $('injBudgetPill').textContent = pv.pure
        ? '0 Clanker tokens · Pure'
        : pv.mcpTokens > 0
          ? `Text ${fmtTok(pv.resumedTokens)} · MCP ${fmtTok(pv.mcpTokens)}`
          : `Text ${fmtTok(pv.resumedTokens)} tok/turn`;
      $('injMetricFresh').textContent = pv.pure ? '0 tok' : `${fmtTok(pv.freshTotalTokens)} tok`;
      $('injMetricResumed').textContent = pv.pure ? '0 tok' : `${fmtTok(pv.resumedTotalTokens)} tok`;
      $('injMetricSession').textContent = pv.pure ? '0 tok' : `${fmtTokCompact(pv.session20Tokens)} tok`;
      $('injBudgetCopy').textContent = pv.pure
        ? `Saving up to ${fmtTok(pv.cfgResumedTotalTokens)} tokens/turn (${fmtTokCompact(pv.cfgSession20Tokens)} over a 20-turn chat, before prompt caching). Agents receive only what you type and do not know about Clanker visual blocks, inline 2D/3D previews, settings self-edit, emoji reactions, or Clanker MCP tools.`
        : `You can potentially save up to ${fmtTok(pv.resumedTotalTokens)} tokens/turn (${fmtTokCompact(pv.session20Tokens)} over a 20-turn chat, before provider prompt caching) by turning on Pure Agent Defaults, but your agents will lose Clanker’s interactive charts & tables, inline 2D/3D previews, settings self-edit, emoji reactions, and Clanker MCP tools.`;

      $('promptInjectionsSummary').textContent = pv.pure
        ? 'Pure defaults · 0 tok'
        : `${pv.activeCount}/${pv.totalCount} active · ${fmtTok(pv.resumedTotalTokens)} tok/turn`;
      const isFresh = injPreviewMode === 'fresh';
      $('injPreviewFresh').classList.toggle('active', isFresh);
      $('injPreviewFresh').setAttribute('aria-selected', String(isFresh));
      $('injPreviewResumed').classList.toggle('active', !isFresh);
      $('injPreviewResumed').setAttribute('aria-selected', String(!isFresh));
      const activeTokens = isFresh ? pv.freshTokens : pv.resumedTokens;
      $('injPreviewTokens').textContent = pv.pure || activeTokens === 0
        ? '0 guidance · Pure'
        : `~${activeTokens} guidance tokens`;
      $('injPreviewTokens').classList.toggle('is-pure', pv.pure || activeTokens === 0);
      $('injPreviewMcp').textContent = pv.mcpToolsAttached
        ? `Clanker MCP tools attached (${fmtTok(pv.mcpTokens)} tok) for agents that support them${pv.reactTool ? ', with react. Your emoji reactions are added to the next prompt.' : ', without react.'}`
        : 'Clanker MCP tools: none (0 tok).';
      $('injPreviewCode').textContent = isFresh ? pv.fresh : pv.resumed;
    }

    function openPureDefaultsConfirmDialog() {
      pureDefaultsDialogClose?.();
      const pv = computeLiveInjectionPreview();
      const sw = $('pureAgentDefaults') as HTMLButtonElement;

      const backdrop = document.createElement('div');
      backdrop.className = 'cs-st-backdrop';
      backdrop.dataset.role = 'pureDefaultsBackdrop';

      const dialog = document.createElement('div');
      dialog.className = 'cs-st-dialog cs-pure-dialog';
      dialog.setAttribute('role', 'alertdialog');
      dialog.setAttribute('aria-modal', 'true');
      dialog.setAttribute('aria-labelledby', 'cs-pure-confirm-title');
      dialog.dataset.role = 'pureDefaultsDialog';
      dialog.innerHTML = `
        <div class="cs-st-dialog-head">
          <div class="cs-st-dialog-title cs-pure-dialog-title">${ICON.shield}<h4 id="cs-pure-confirm-title">Use pure agent defaults?</h4></div>
          <button class="cs-icon-btn" type="button" data-role="pureDefaultsClose" aria-label="Close">${ICON.close}</button>
        </div>
        <div class="cs-st-warning" role="alert">
          <span class="cs-st-warning-icon">${ICON.shield}</span>
          <div class="cs-st-warning-copy">
            <strong>Are you sure you really want to turn this on?</strong>
            <span data-role="pureDefaultsSavings"></span>
          </div>
        </div>
        <div class="cs-pure-loss-wrap">
          <span class="cs-pure-loss-heading">Features you lose (and your agents won’t know about):</span>
          <ul class="cs-pure-loss-list">
            <li><span class="cs-pure-loss-dot" aria-hidden="true">${ICON.close}</span><div><b>Interactive charts, tables &amp; choice buttons</b><span>No inline <code>clanker-ui</code> visuals, calculators, or one-click pick buttons.</span></div></li>
            <li><span class="cs-pure-loss-dot" aria-hidden="true">${ICON.close}</span><div><b>Inline 2D/3D previews &amp; CAD checks</b><span>Agents won’t know how to run <code>clanker-preview</code> or return cropped visual previews.</span></div></li>
            <li><span class="cs-pure-loss-dot" aria-hidden="true">${ICON.close}</span><div><b>Clanker MCP tools</b><span>Detaches Stage, parallel worktrees, routines, module install prompts, and live UI tools.</span></div></li>
            <li><span class="cs-pure-loss-dot" aria-hidden="true">${ICON.close}</span><div><b>Settings self-edit &amp; shared reply rules</b><span>Agents can’t edit <code>clanker-settings.json</code> for you or follow your shared system prompt.</span></div></li>
            <li><span class="cs-pure-loss-dot" aria-hidden="true">${ICON.close}</span><div><b>Emoji reactions</b><span>Removes the <code>react</code> tool and stops forwarding your emoji reactions as context.</span></div></li>
          </ul>
          <p class="cs-st-dialog-note">Cross-vendor handoff still applies when switching models mid-chat. You can turn this off again anytime.</p>
        </div>
        <div class="cs-st-dialog-foot">
          <button class="cs-btn" type="button" data-role="pureDefaultsCancel">Keep Clanker features</button>
          <button class="cs-btn is-danger" type="button" data-role="pureDefaultsConfirm">Use pure defaults</button>
        </div>
      `;

      const savingsEl = dialog.querySelector<HTMLElement>('[data-role="pureDefaultsSavings"]');
      if (savingsEl) {
        savingsEl.textContent = `You can potentially save up to ${fmtTok(pv.cfgResumedTotalTokens)} tokens/turn (${fmtTokCompact(pv.cfgSession20Tokens)} over a 20-turn chat, before prompt caching), but agents will only receive what you type.`;
      }

      const close = (restoreFocus = true) => {
        document.removeEventListener('keydown', onKey, true);
        backdrop.remove();
        if (pureDefaultsDialogClose === close) pureDefaultsDialogClose = null;
        if (restoreFocus) sw.focus({ preventScroll: true });
      };
      const onKey = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          close(true);
        }
      };
      pureDefaultsDialogClose = close;
      document.addEventListener('keydown', onKey, true);
      backdrop.addEventListener('click', (event) => {
        if (event.target === backdrop) close(true);
      });
      dialog.querySelector('[data-role="pureDefaultsClose"]')?.addEventListener('click', () => close(true));
      dialog.querySelector('[data-role="pureDefaultsCancel"]')?.addEventListener('click', () => close(true));
      dialog.querySelector('[data-role="pureDefaultsConfirm"]')?.addEventListener('click', () => {
        close(true);
        promptInjState.pureAgentDefaults = true;
        syncPromptInjectionsUi();
        vscode.postMessage({ type: 'setPureAgentDefaults', enabled: true });
      });

      backdrop.append(dialog);
      (settingsModal || document.body).append(backdrop);
      dialog.querySelector<HTMLElement>('[data-role="pureDefaultsCancel"]')?.focus({ preventScroll: true });
    }

    function renderSystemPrompt(next?: any) {
      if (next && typeof next === 'object') {
        const defaultText = next.defaultText || MP?.DEFAULT_SYSTEM_PROMPT || '';
        const text = MP ? MP.cleanPrompt(next.text || '') : cleanInj(next.text || '');
        promptInjState.items.systemPrompt = {
          enabled: next.enabled !== false,
          text: text === defaultText ? '' : text,
          defaultText,
        };
      }
      if (promptInjDrafts.systemPrompt == null) {
        const sp = promptInjState.items.systemPrompt;
        ($('systemPromptText') as HTMLTextAreaElement).value = sp.text || sp.defaultText;
      }
      syncPromptInjectionsUi();
    }

    function renderPromptInjections(next?: any, legacySystemPrompt?: any) {
      if (next && typeof next === 'object') {
        promptInjState.pureAgentDefaults = next.pureAgentDefaults === true;
        if (typeof next.capabilitiesDefault === 'string') promptInjState.capabilitiesDefault = next.capabilitiesDefault;
        if (typeof next.visualCueDefault === 'string') promptInjState.visualCueDefault = next.visualCueDefault;
        if (typeof next.visualShapesDefault === 'string') promptInjState.visualShapesDefault = next.visualShapesDefault;
        if (next.mcpBudget && typeof next.mcpBudget === 'object') {
          promptInjState.mcpBudget = {
            coreTokens: Math.max(0, Number(next.mcpBudget.coreTokens) || 0),
            coreCount: Math.max(0, Number(next.mcpBudget.coreCount) || 0),
            reactTokens: Math.max(0, Number(next.mcpBudget.reactTokens) || 0),
            presentTokens: Math.max(0, Number(next.mcpBudget.presentTokens) || 0),
          };
        }
        if (next.items && typeof next.items === 'object') {
          for (const key of Object.keys(INJ_REFS) as InjectionKey[]) {
            const incoming = next.items[key];
            if (!incoming || typeof incoming !== 'object') continue;
            const defaultText = typeof incoming.defaultText === 'string' ? incoming.defaultText : promptInjState.items[key].defaultText;
            const cleaned = cleanInj(incoming.text || '');
            promptInjState.items[key] = {
              enabled: incoming.enabled !== false,
              text: cleaned === defaultText ? '' : cleaned,
              defaultText,
            };
            if (promptInjDrafts[key] == null) {
              ($(INJ_REFS[key].text) as HTMLTextAreaElement).value = promptInjState.items[key].text || defaultText;
            }
          }
        }
      } else if (legacySystemPrompt) {
        renderSystemPrompt(legacySystemPrompt);
        return;
      }
      syncPromptInjectionsUi();
    }

    // Seed default text values before first fleet snapshot arrives.
    for (const key of Object.keys(INJ_REFS) as InjectionKey[]) {
      const item = promptInjState.items[key];
      ($(INJ_REFS[key].text) as HTMLTextAreaElement).value = item.text || item.defaultText;
    }
    syncPromptInjectionsUi();

    $('pureAgentDefaults').addEventListener('click', () => {
      const enabled = $('pureAgentDefaults').getAttribute('aria-checked') !== 'true';
      if (enabled) {
        openPureDefaultsConfirmDialog();
        return;
      }
      promptInjState.pureAgentDefaults = false;
      syncPromptInjectionsUi();
      vscode.postMessage({ type: 'setPureAgentDefaults', enabled: false });
    });

    for (const key of Object.keys(INJ_REFS) as InjectionKey[]) {
      const ref = INJ_REFS[key];
      $(ref.sw).addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (promptInjState.pureAgentDefaults) return;
        const enabled = $(ref.sw).getAttribute('aria-checked') !== 'true';
        promptInjState.items[key] = { ...promptInjState.items[key], enabled };
        syncPromptInjectionsUi();
        if (key === 'systemPrompt') vscode.postMessage({ type: 'setSystemPromptEnabled', enabled });
        else vscode.postMessage({ type: 'setPromptInjection', id: key, enabled });
      });
      $(ref.text).addEventListener('input', () => {
        promptInjDrafts[key] = ($(ref.text) as HTMLTextAreaElement).value;
        syncPromptInjectionsUi();
      });
      $(ref.save).addEventListener('click', () => {
        const raw = ($(ref.text) as HTMLTextAreaElement).value;
        const cleaned = key === 'systemPrompt' && MP ? MP.cleanPrompt(raw) : cleanInj(raw);
        promptInjDrafts[key] = null;
        promptInjState.items[key] = {
          ...promptInjState.items[key],
          text: cleaned === promptInjState.items[key].defaultText ? '' : cleaned,
        };
        syncPromptInjectionsUi();
        if (key === 'systemPrompt') vscode.postMessage({ type: 'setSystemPrompt', text: cleaned });
        else vscode.postMessage({ type: 'setPromptInjection', id: key, text: cleaned });
      });
      $(ref.reset).addEventListener('click', () => {
        promptInjDrafts[key] = null;
        promptInjState.items[key] = { ...promptInjState.items[key], text: '' };
        ($(ref.text) as HTMLTextAreaElement).value = promptInjState.items[key].defaultText;
        syncPromptInjectionsUi();
        if (key === 'systemPrompt') vscode.postMessage({ type: 'setSystemPrompt', text: '' });
        else vscode.postMessage({ type: 'setPromptInjection', id: key, text: '' });
      });
    }

    $('injPreviewFresh').addEventListener('click', () => {
      injPreviewMode = 'fresh';
      syncPromptInjectionsUi();
    });
    $('injPreviewResumed').addEventListener('click', () => {
      injPreviewMode = 'resumed';
      syncPromptInjectionsUi();
    });
    $('injPreviewCopy').addEventListener('click', () => {
      const text = $('injPreviewCode').textContent || '';
      const label = $('injPreviewCopy').querySelector('span');
      copyText(text, () => {
        if (!label) return;
        label.textContent = 'Copied';
        setTimeout(() => { label.textContent = 'Copy'; }, 1400);
      });
    });

    let formattingPromptState = { text: '', defaultText: '' };
    let formattingPromptDraft = null;
    function syncFormattingPromptActions() {
      const defaultText = formattingPromptState.defaultText || '';
      const savedText = formattingPromptState.text || defaultText;
      const current = ($('formattingPromptText').value || '').replace(/\r\n/g, '\n').trim();
      const custom = Boolean(formattingPromptState.text && formattingPromptState.text !== defaultText);
      $('formattingPromptSave').disabled = current === savedText || !current;
      $('formattingPromptReset').hidden = !custom;
      $('formattingPromptState').textContent = custom
        ? 'Custom prompt active for dictation and Polish.'
        : 'Default prompt active for dictation and Polish.';
    }
    function renderFormattingPrompt(next?: any) {
      if (next && typeof next === 'object') {
        formattingPromptState = {
          text: String(next.text || '').replace(/\r\n/g, '\n').trim(),
          defaultText: String(next.defaultText || '').replace(/\r\n/g, '\n').trim(),
        };
      }
      if (formattingPromptDraft === null) {
        $('formattingPromptText').value = formattingPromptState.text || formattingPromptState.defaultText;
      }
      syncFormattingPromptActions();
    }
    renderFormattingPrompt();
    $('formattingPromptText').addEventListener('input', () => {
      formattingPromptDraft = $('formattingPromptText').value;
      syncFormattingPromptActions();
    });
    $('formattingPromptSave').addEventListener('click', () => {
      const cleaned = ($('formattingPromptText').value || '').replace(/\r\n/g, '\n').trim().slice(0, 4000);
      formattingPromptDraft = null;
      formattingPromptState = { ...formattingPromptState, text: cleaned === formattingPromptState.defaultText ? '' : cleaned };
      syncFormattingPromptActions();
      vscode.postMessage({ type: 'setFormattingPrompt', text: cleaned });
    });
    $('formattingPromptReset').addEventListener('click', () => {
      formattingPromptDraft = null;
      formattingPromptState = { ...formattingPromptState, text: '' };
      $('formattingPromptText').value = formattingPromptState.defaultText;
      syncFormattingPromptActions();
      vscode.postMessage({ type: 'setFormattingPrompt', text: '' });
    });

    const skillElement = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string): HTMLElementTagNameMap[K] => {
      const element = document.createElement(tag);
      if (text) element.textContent = text;
      if (className) element.className = className;
      return element;
    };
    let skillImportRequest = 0;
    let skillDiscoverRequest = 0;
    let skillInstallToken = '';
    let skillInstalling = false;
    const setImportStatus = text => {
      $('skillImportStatus').textContent = text;
      $('skillImportStatus').hidden = !text;
    };
    function skillBrowserView(mode) {
      const view = mode === true ? 'discover' : mode === false ? 'installed' : String(mode || 'installed');
      if (!$('skillViewer').hidden) { skillView.name = ''; skillView.flat = false; $('skillViewer').hidden = true; $('skillsCard').hidden = false; }
      $('skillsInstalledTab').setAttribute('aria-pressed', String(view === 'installed'));
      $('skillsDiscoverTab').setAttribute('aria-pressed', String(view === 'discover'));
      $('skillsVideoTab').setAttribute('aria-pressed', String(view === 'video'));
      $('skillsCard').hidden = view !== 'installed';
      $('refreshSkills').hidden = view !== 'installed';
      $('skillsDiscover').hidden = view !== 'discover';
      $('skillsVideoHarness').hidden = view !== 'video';
    }
    let videoPresetsData = null;
    function renderVideoHarness() {
      const host = $('skillsVideoHarness');
      if (!host) return;
      if (!videoPresetsData) {
        host.replaceChildren(Object.assign(document.createElement('p'), { className: 'cs-note', textContent: 'Checking local video toolchain & harness presets…' }));
        return;
      }
      const d = videoPresetsData;
      const installedSkills = new Set((skillsData?.skills || []).map((s) => String(s.name || '').toLowerCase()));
      const installedRoutines = new Set(d.installedRoutines || []);
      const frag = document.createDocumentFragment();

      // 1. Toolchain + VIDEO_HARNESS.md starter card
      const toolCard = document.createElement('div');
      toolCard.className = 'cs-vh-card';
      const toolHead = document.createElement('div');
      toolHead.className = 'cs-vh-head';
      const toolTitle = document.createElement('div');
      toolTitle.className = 'cs-vh-title-wrap';
      toolTitle.append(
        Object.assign(document.createElement('h4'), { className: 'cs-vh-title', textContent: 'Local Video Toolchain & Harness' }),
        Object.assign(document.createElement('p'), { className: 'cs-vh-sub', textContent: 'Zero-copy Media Bin, 540p scrub proxies, clanker-preview video CLI, and project VIDEO_HARNESS.md.' }),
      );
      const docBtn = document.createElement('button');
      docBtn.type = 'button';
      docBtn.className = d.hasHarnessDoc ? 'cs-btn is-small' : 'cs-btn is-small is-primary';
      docBtn.textContent = d.hasHarnessDoc ? 'VIDEO_HARNESS.md ready' : 'Create VIDEO_HARNESS.md';
      docBtn.disabled = !d.workspaceReady;
      docBtn.addEventListener('click', () => vscode.postMessage({ type: 'createVideoHarnessDoc' }));
      toolHead.append(toolTitle, docBtn);
      const toolRow = document.createElement('div');
      toolRow.className = 'cs-vh-tools';
      for (const [bin, label] of [['ffmpeg', 'FFmpeg'], ['ffprobe', 'FFprobe'], ['uvx', 'uvx (Python MCP)']]) {
        const ok = Boolean(d.tools?.[bin]?.available || d.tools?.[bin]?.ok);
        const pill = document.createElement('span');
        pill.className = `cs-vh-tool${ok ? ' is-ok' : ''}`;
        pill.textContent = `${label}${ok ? ' · ready' : ' · missing'}`;
        if (d.tools?.[bin]?.version) pill.title = d.tools[bin].version;
        toolRow.append(pill);
      }
      const statusNote = document.createElement('p');
      statusNote.className = 'cs-note cs-vh-status';
      statusNote.hidden = !d.statusText;
      statusNote.textContent = d.statusText || '';
      toolCard.append(toolHead, toolRow, statusNote);
      frag.append(toolCard);

      // 2. Skill Presets
      if (Array.isArray(d.skillPresets) && d.skillPresets.length) {
        const sec = document.createElement('div');
        sec.className = 'cs-vh-section';
        sec.append(Object.assign(document.createElement('h5'), { className: 'cs-vh-sec-title', textContent: 'Video Skill Presets' }));
        const grid = document.createElement('div');
        grid.className = 'cs-vh-grid';
        for (const p of d.skillPresets) {
          const item = document.createElement('div');
          item.className = 'cs-vh-item';
          const top = document.createElement('div');
          top.className = 'cs-vh-item-top';
          top.append(
            Object.assign(document.createElement('span'), { className: 'cs-vh-item-name', textContent: p.name }),
            Object.assign(document.createElement('span'), { className: 'cs-vh-pill', textContent: p.tag || 'Skill' }),
          );
          const desc = Object.assign(document.createElement('p'), { className: 'cs-vh-item-desc', textContent: p.summary || p.description || '' });
          const foot = document.createElement('div');
          foot.className = 'cs-vh-item-foot';
          const cmd = p.command || p.install || p.installSource || '';
          const code = Object.assign(document.createElement('code'), { className: 'cs-vh-cmd', textContent: cmd });
          const isInstalled = installedSkills.has(String(p.id || '').toLowerCase()) || installedSkills.has(String(p.name || '').toLowerCase());
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = isInstalled ? 'cs-btn is-small' : 'cs-btn is-small is-primary';
          btn.textContent = isInstalled ? 'Installed' : 'Review & Install';
          btn.addEventListener('click', () => {
            reviewSkill(p.installSource || cmd);
            $('skillImportInput')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          });
          foot.append(code, btn);
          item.append(top, desc, foot);
          grid.append(item);
        }
        sec.append(grid);
        frag.append(sec);
      }

      // 3. Stateful NLE & Media MCP Presets
      if (Array.isArray(d.mcpPresets) && d.mcpPresets.length) {
        const sec = document.createElement('div');
        sec.className = 'cs-vh-section';
        sec.append(Object.assign(document.createElement('h5'), { className: 'cs-vh-sec-title', textContent: 'NLE & Media MCP Servers' }));
        const grid = document.createElement('div');
        grid.className = 'cs-vh-grid';
        for (const m of d.mcpPresets) {
          const item = document.createElement('div');
          item.className = 'cs-vh-item';
          const top = document.createElement('div');
          top.className = 'cs-vh-item-top';
          top.append(
            Object.assign(document.createElement('span'), { className: 'cs-vh-item-name', textContent: m.name }),
            Object.assign(document.createElement('span'), { className: 'cs-vh-pill', textContent: m.transport || 'stdio' }),
          );
          const desc = Object.assign(document.createElement('p'), { className: 'cs-vh-item-desc', textContent: m.summary || m.description || '' });
          const foot = document.createElement('div');
          foot.className = 'cs-vh-item-foot';
          const cmdText = [m.command, ...(m.args || [])].filter(Boolean).join(' ') || m.endpoint || m.url || '';
          const code = Object.assign(document.createElement('code'), { className: 'cs-vh-cmd', textContent: cmdText });
          const copyBtn = document.createElement('button');
          copyBtn.type = 'button';
          copyBtn.className = 'cs-btn is-small';
          copyBtn.textContent = 'Copy';
          copyBtn.addEventListener('click', () => copyText(cmdText, () => {
            copyBtn.textContent = 'Copied';
            setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1200);
          }));
          foot.append(code, copyBtn);
          item.append(top, desc, foot);
          grid.append(item);
        }
        sec.append(grid);
        frag.append(sec);
      }

      // 4. Multi-Model Video Routines
      if (Array.isArray(d.routineTemplates) && d.routineTemplates.length) {
        const sec = document.createElement('div');
        sec.className = 'cs-vh-section';
        sec.append(Object.assign(document.createElement('h5'), { className: 'cs-vh-sec-title', textContent: 'Multi-Model Video Routines' }));
        const grid = document.createElement('div');
        grid.className = 'cs-vh-grid';
        for (const r of d.routineTemplates) {
          const item = document.createElement('div');
          item.className = 'cs-vh-item';
          const top = document.createElement('div');
          top.className = 'cs-vh-item-top';
          top.append(
            Object.assign(document.createElement('span'), { className: 'cs-vh-item-name', textContent: r.title }),
            Object.assign(document.createElement('span'), { className: 'cs-vh-pill', textContent: r.routing || 'Multi-model' }),
          );
          const desc = Object.assign(document.createElement('p'), { className: 'cs-vh-item-desc', textContent: r.summary || r.description || '' });
          const foot = document.createElement('div');
          foot.className = 'cs-vh-item-foot';
          const fileTag = Object.assign(document.createElement('code'), { className: 'cs-vh-cmd', textContent: `.clanker/routines/${r.filename}` });
          const isAdded = installedRoutines.has(r.id);
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = isAdded ? 'cs-btn is-small' : 'cs-btn is-small is-primary';
          btn.textContent = isAdded ? 'Installed' : 'Install Routine';
          btn.disabled = !d.workspaceReady;
          btn.addEventListener('click', () => vscode.postMessage({ type: 'installVideoRoutineTemplate', id: r.id }));
          foot.append(fileTag, btn);
          item.append(top, desc, foot);
          grid.append(item);
        }
        sec.append(grid);
        frag.append(sec);
      }
      host.replaceChildren(frag);
    }
    function videoPresets(payload) {
      videoPresetsData = { ...(videoPresetsData || {}), ...(payload || {}) };
      renderVideoHarness();
    }
    function videoHarnessDocResult(payload) {
      if (!videoPresetsData) videoPresetsData = {};
      if (payload?.error) videoPresetsData.statusText = payload.error;
      else {
        videoPresetsData.hasHarnessDoc = true;
        videoPresetsData.statusText = payload?.existed ? 'VIDEO_HARNESS.md already exists in this workspace.' : 'Created VIDEO_HARNESS.md in project root.';
      }
      renderVideoHarness();
    }
    function videoRoutineInstalled(payload) {
      if (!videoPresetsData) videoPresetsData = {};
      if (payload?.error) videoPresetsData.statusText = payload.error;
      else {
        const list = new Set(videoPresetsData.installedRoutines || []);
        if (payload?.id) list.add(payload.id);
        videoPresetsData.installedRoutines = [...list];
        videoPresetsData.statusText = `Installed routine template: ${payload?.path || payload?.id}`;
      }
      renderVideoHarness();
    }
    $('skillsInstalledTab').addEventListener('click', () => skillBrowserView('installed'));
    $('skillsDiscoverTab').addEventListener('click', () => {
      skillBrowserView('discover');
      if (!discover.loaded) loadDiscover({ list: discover.list });
      $('skillDiscoverQuery').focus();
    });
    $('skillsVideoTab').addEventListener('click', () => {
      skillBrowserView('video');
      vscode.postMessage({ type: 'requestVideoPresets' });
    });
    // ---- Skill viewer: click a skill to read its files; a folder opens as a grid you click through. ----
    const skillView = { name: '', rel: '', request: 0, flat: false, source: false, current: null };
    const SV_UP = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 3.5 5.5 8l4.5 4.5"/></svg>';
    const svBytes = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 102.4) / 10} KB` : `${Math.round(n / 104857.6) / 10} MB`);
    const svParent = (rel) => rel.split('/').slice(0, -1).join('/');
    const svFileIcon = (entry) => {
      if (entry.kind === 'dir') return ICON.folder;
      if (/^(png|jpe?g|gif|webp|svg|avif)$/.test(entry.ext)) return ICON.image;
      if (/^(js|mjs|cjs|ts|py|sh|bash|ps1|json|ya?ml|toml|html|css|rb|go|rs)$/.test(entry.ext)) return ICON.terminal;
      return ICON.note;
    };
    function skillViewerOpen(name, rel = '') {
      skillBrowserView(false);
      $('skillsCard').hidden = true;
      $('skillViewer').hidden = false;
      if (skillView.name !== name) skillView.flat = false;
      skillView.name = name;
      skillViewerGo(rel);
    }
    function skillViewerGo(rel) {
      skillView.rel = rel;
      skillView.request += 1;
      skillView.current = null;
      skillView.source = false;
      renderSkillViewer();
      vscode.postMessage({ type: 'readSkillEntry', name: skillView.name, rel, requestId: skillView.request });
    }
    function skillViewerClose() {
      skillView.name = '';
      skillView.flat = false;
      $('skillViewer').hidden = true;
      $('skillsCard').hidden = false;
    }
    function skillViewerBack() {
      if (!skillView.rel || (skillView.flat && skillView.rel === 'SKILL.md')) return skillViewerClose();
      skillViewerGo(svParent(skillView.rel));
    }
    function skillEntry(message) {
      if (!skillView.name || message.requestId !== skillView.request) return;
      // A skill that is only a SKILL.md has no folder worth showing: open the file.
      if (message.kind === 'dir' && !message.rel && message.entries?.length === 1 && message.entries[0].name === 'SKILL.md') {
        skillView.flat = true;
        return skillViewerGo('SKILL.md');
      }
      skillView.current = message;
      renderSkillViewer();
    }
    function renderSkillViewer() {
      const root = $('skillViewer');
      if (root.hidden) return;
      const parts = skillView.rel ? skillView.rel.split('/') : [];
      const head = skillElement('div', '', 'cs-sv-head');
      const back = skillElement('button', '', 'cs-btn is-small cs-sv-back');
      back.type = 'button';
      back.innerHTML = `${SV_UP}<span></span>`;
      back.lastChild.textContent = parts.length && !(skillView.flat && parts.length === 1) ? (parts.length > 1 ? parts.at(-2) : skillView.name) : 'Skills';
      back.setAttribute('aria-label', `Back to ${back.lastChild.textContent}`);
      back.addEventListener('click', skillViewerBack);
      const crumbs = skillElement('nav', '', 'cs-sv-crumbs');
      crumbs.setAttribute('aria-label', 'Location in skill');
      const crumb = (label: string, rel: string, last: boolean) => {
        if (crumbs.childNodes.length) crumbs.append(skillElement('span', '/', 'cs-sv-sep'));
        if (last) {
          const node = skillElement('span', label, 'cs-sv-crumb is-current');
          node.setAttribute('aria-current', 'page');
          crumbs.append(node);
        } else {
          const node = skillElement('button', label, 'cs-sv-crumb');
          node.type = 'button';
          node.addEventListener('click', () => (skillView.flat && !rel ? skillViewerClose() : skillViewerGo(rel)));
          crumbs.append(node);
        }
      };
      crumb(skillView.name, '', !parts.length);
      parts.forEach((part, index) => crumb(part, parts.slice(0, index + 1).join('/'), index === parts.length - 1));
      head.append(back, crumbs);
      const skill = skillsData?.skills?.find((item) => item.name === skillView.name);
      const data = skillView.current;
      if (skill?.file && data?.kind === 'file') {
        const open = skillElement('button', '', 'cs-icon-btn');
        open.type = 'button';
        open.innerHTML = ICON.ext;
        open.title = 'Open in editor';
        open.setAttribute('aria-label', 'Open this file in the editor');
        open.addEventListener('click', () => vscode.postMessage({ type: 'openSkillFile', file: `${skill.file.replace(/[\\/][^\\/]*$/, '')}/${skillView.rel}` }));
        head.append(open);
      }
      const body = skillElement('div', '', 'cs-sv-body');
      if (!data) body.append(skillElement('p', 'Reading…', 'cs-note'));
      else if (data.error) body.append(skillElement('p', data.error, 'cs-note'));
      else if (data.kind === 'dir') body.append(...svDirBody(data, skill));
      else body.append(...svFileBody(data));
      root.replaceChildren(head, body);
    }
    function svDirBody(data, skill) {
      const nodes = [];
      if (!skillView.rel && skill?.description) nodes.push(skillElement('p', skill.description, 'cs-sv-lead'));
      const files = data.entries.filter((entry) => entry.kind === 'file').length;
      const dirs = data.entries.length - files;
      const count = [dirs && `${dirs} folder${dirs === 1 ? '' : 's'}`, files && `${files} file${files === 1 ? '' : 's'}`].filter(Boolean).join(' · ');
      nodes.push(skillElement('p', data.entries.length ? `${count}${data.truncated ? ' (first 400 shown)' : ''}` : 'This folder is empty.', 'cs-sv-count'));
      if (!data.entries.length) return nodes;
      const grid = skillElement('div', '', 'cs-sv-grid');
      for (const entry of data.entries) {
        const tile = skillElement('button', '', `cs-sv-tile is-${entry.kind}${entry.name === 'SKILL.md' ? ' is-main' : ''}`);
        tile.type = 'button';
        const icon = skillElement('span', '', 'cs-sv-tile-icon');
        icon.innerHTML = svFileIcon(entry);
        const name = skillElement('span', entry.name, 'cs-sv-tile-name');
        const meta = skillElement('span', entry.kind === 'dir' ? `${entry.count} item${entry.count === 1 ? '' : 's'}` : svBytes(entry.size), 'cs-sv-tile-meta');
        if (entry.name === 'SKILL.md') meta.textContent = `Instructions · ${meta.textContent}`;
        tile.append(icon, name, meta);
        tile.title = entry.name;
        tile.addEventListener('click', () => skillViewerGo(skillView.rel ? `${skillView.rel}/${entry.name}` : entry.name));
        grid.append(tile);
      }
      nodes.push(grid);
      return nodes;
    }
    function svFileBody(data) {
      const file = skillView.rel.split('/').at(-1);
      const isMd = /\.(md|markdown|mdx)$/i.test(file);
      const card = skillElement('div', '', 'cs-sv-file');
      const bar = skillElement('div', '', 'cs-sv-filebar');
      bar.append(skillElement('span', file, 'cs-sv-filename'), skillElement('span', svBytes(data.size || 0), 'cs-sv-filemeta'));
      const content = skillElement('div', '', 'cs-sv-content');
      if (data.mode === 'image') {
        const img = document.createElement('img');
        img.className = 'cs-sv-image';
        img.alt = file;
        img.src = data.dataUri;
        content.append(img);
      } else if (data.mode === 'binary') {
        content.append(skillElement('p', 'This file can’t be shown as text. Use “Open in editor” to look at it.', 'cs-note'));
      } else {
        const text = data.text || '';
        const code = skillElement('pre', '', 'cs-sv-code');
        code.textContent = text;
        let page = null;
        const render = window.attachmentDocs?.renderMarkdown;
        if (isMd && typeof render === 'function') {
          const fm = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
          page = skillElement('div', '', 'cs-sv-md msg-body');
          try {
            if (fm) {
              const details = skillElement('details', '', 'cs-sv-fm');
              details.append(skillElement('summary', 'Frontmatter'), skillElement('pre', fm[1], 'cs-sv-code'));
              page.append(details);
            }
            page.append(render(fm ? text.slice(fm[0].length) : text));
          } catch { page = null; }
        }
        if (page) {
          const toggle = skillElement('div', '', 'doc-md-toggle');
          const show = (source) => {
            skillView.source = source;
            content.replaceChildren(source ? code : page);
            for (const button of toggle.children) button.setAttribute('aria-pressed', String(((button as HTMLElement).dataset.mode === 'source') === source));
          };
          for (const [mode, label] of [['preview', 'Preview'], ['source', 'Source']]) {
            const button = skillElement('button', label, 'doc-md-btn');
            button.type = 'button';
            button.dataset.mode = mode;
            button.addEventListener('click', () => show(mode === 'source'));
            toggle.append(button);
          }
          bar.append(toggle);
          show(skillView.source);
        } else content.append(code);
        if (data.truncated) content.append(skillElement('p', `Showing the first ${svBytes(text.length)} of ${svBytes(data.size)}.`, 'cs-note'));
      }
      card.append(bar, content);
      return [card];
    }
    // A relative path in a skill's markdown (references/colors.md) opens inside the viewer, not in the editor.
    $('skillViewer').addEventListener('click', (event) => {
      const badge = event.target.closest?.('.cs-sv-md .file-badge[data-path]');
      const raw = badge?.dataset.path || '';
      if (!badge || /^(?:[a-zA-Z]:|[\\/~]|file:)/.test(raw)) return;
      event.preventDefault();
      event.stopPropagation();
      const parts = svParent(skillView.rel).split('/').filter(Boolean);
      for (const part of raw.split(/[\\/]/).filter((p) => p && p !== '.')) {
        if (part === '..') parts.pop(); else parts.push(part);
      }
      skillViewerGo(parts.join('/'));
    }, true);
    $('skillViewer').addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); event.stopPropagation(); skillViewerBack(); }
    });
    function openSkill(name) {
      showTab('skills');
      skillViewerOpen(String(name || ''));
    }
    function clearSkillReview() {
      skillInstallToken = '';
      $('skillImportReview').hidden = true;
      $('skillImportReview').replaceChildren();
    }
    function reviewSkill(input) {
      if (skillInstalling || !input.trim()) return;
      $('skillImportInput').value = input;
      clearSkillReview();
      $('skillReviewButton').disabled = true;
      setImportStatus('Reading the source…');
      vscode.postMessage({ type: 'previewSkillImport', input, requestId: ++skillImportRequest });
    }
    function prefillSharedSkill(input) {
      if (skillInstalling || typeof input !== 'string') return;
      skillImportRequest++;
      clearSkillReview();
      $('skillReviewButton').disabled = false;
      $('skillImportInput').value = input;
      setImportStatus('Shared skill. Select Review to inspect the pinned source.');
      $('skillReviewButton').focus();
    }
    $('skillImportInput').addEventListener('input', () => {
      skillImportRequest++;
      clearSkillReview();
      setImportStatus('');
      $('skillReviewButton').disabled = false;
    });
    $('skillImportForm').addEventListener('submit', event => { event.preventDefault(); reviewSkill($('skillImportInput').value); });
    // Discover keeps every result it has loaded and sorts, filters and pages them in the panel, so changing the sort
    // or a filter answers at once. Only the GitHub stars arrive late, in a second message.
    const discover = { list: 'all-time', query: '', items: [], stats: {}, requested: new Set(), hasMore: false, page: 0, shown: 24, loaded: false, loading: false, error: '', limited: false };
    const compactNumber = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
    const exactNumber = new Intl.NumberFormat('en');
    const sinceLabel = iso => {
      const days = Math.floor((Date.now() - Date.parse(iso)) / 86400000);
      if (Number.isNaN(days)) return '';
      if (days < 1) return 'today';
      if (days < 31) return `${days}d ago`;
      return days < 365 ? `${Math.floor(days / 30)}mo ago` : `${Math.floor(days / 365)}y ago`;
    };
    const weeklyChange = item => {
      const weekly = item.weekly;
      if (!weekly || weekly.length < 3 || !(weekly.at(-2) > 0)) return null;
      return weekly.at(-1) / weekly.at(-2) - 1;
    };
    function loadDiscover({ list = discover.list, query = '', page = 0 } = {}) {
      if (page === 0) Object.assign(discover, { items: [], stats: {}, requested: new Set(), shown: 24, hasMore: false, page: 0, error: '', limited: false });
      Object.assign(discover, { list, query, loading: true, loaded: true });
      renderDiscover();
      vscode.postMessage({ type: 'discoverSkills', query, list, page, requestId: ++skillDiscoverRequest });
    }
    function discoverView() {
      const minimum = Number($('skillMinInstalls').value) || 0;
      const official = $('skillOfficialOnly').getAttribute('aria-pressed') === 'true';
      const sort = $('skillSort').value;
      const stat = item => discover.stats[item.repo];
      const shown = discover.items.map((item, index) => ({ item, index })).filter(({ item }) =>
        (item.installs ?? 0) >= minimum && (!official || item.official));
      const keys = {
        installs: ({ item }) => -(item.installs ?? -1),
        stars: ({ item }) => -(stat(item)?.stars ?? -1),
        rising: ({ item }) => -(weeklyChange(item) ?? -Infinity),
        updated: ({ item }) => -(Date.parse(stat(item)?.pushed) || 0),
        match: ({ index }) => index,
      };
      if (sort === 'name') shown.sort((a, b) => a.item.name.localeCompare(b.item.name));
      else shown.sort((a, b) => (keys[sort](a) - keys[sort](b)) || a.index - b.index);
      return shown.map(entry => entry.item);
    }
    function sparkline(weekly) {
      const ns = 'http://www.w3.org/2000/svg';
      const graph = document.createElementNS(ns, 'svg');
      graph.setAttribute('viewBox', '0 0 48 14');
      graph.setAttribute('class', 'cs-skill-spark');
      graph.setAttribute('aria-hidden', 'true');
      const low = Math.min(...weekly), span = Math.max(...weekly) - low || 1;
      const line = document.createElementNS(ns, 'polyline');
      line.setAttribute('points', weekly.map((v, i) => `${(i * 48 / (weekly.length - 1)).toFixed(1)},${(12.5 - (v - low) / span * 11).toFixed(1)}`).join(' '));
      graph.append(line);
      return graph;
    }
    function statChip(icon, text, title, className = '') {
      const chip = skillElement('span', '', `cs-skill-stat ${className}`.trim());
      if (icon) { const holder = skillElement('span', '', 'cs-skill-stat-icon'); holder.innerHTML = icon; chip.append(holder); }
      chip.append(skillElement('span', text));
      if (title) chip.title = title;
      return chip;
    }
    function discoverCard(item, top, installed) {
      const card = skillElement('article', '', 'cs-skill-row cs-skill-find');
      card.dataset.skill = item.name;
      const head = skillElement('div', '', 'cs-skill-top');
      const ident = skillElement('div', '', 'cs-skill-ident');
      ident.append(skillElement('strong', item.name, 'cs-skill-name'));
      if (item.official) {
        const badge = skillElement('span', '', 'cs-skill-badge');
        badge.innerHTML = `${ICON.check}<span>Official</span>`;
        badge.title = 'Published by the tool’s maintainers, as marked by skills.sh';
        ident.append(badge);
      }
      head.append(ident);
      if (installed) head.append(skillElement('span', 'Installed', 'cs-skill-badge is-installed'));
      else {
        const review = skillElement('button', 'Review', 'cs-btn is-small');
        review.type = 'button';
        review.setAttribute('aria-label', `Review ${item.name}`);
        review.addEventListener('click', () => { reviewSkill(item.source); $('skillImportInput').focus(); });
        head.append(review);
      }
      const repo = skillElement('button', item.repo, 'cs-skill-author is-link');
      repo.type = 'button';
      repo.title = `Open github.com/${item.repo}`;
      repo.setAttribute('aria-label', `Open ${item.repo} on GitHub`);
      repo.addEventListener('click', () => vscode.postMessage({ type: 'openUrl', url: `https://github.com/${item.repo}` }));
      const stats = skillElement('div', '', 'cs-skill-stats');
      if (item.installs !== undefined) {
        const label = discover.list === 'trending' && !discover.query ? 'installs / 24h' : 'installs';
        stats.append(statChip(ICON.down, `${compactNumber.format(item.installs)} ${label}`, `${exactNumber.format(item.installs)} installs`, 'is-installs'));
      }
      const info = discover.stats[item.repo];
      if (info?.stars !== undefined) stats.append(statChip(ICON.star, compactNumber.format(info.stars), `${exactNumber.format(info.stars)} stars on the whole ${item.repo} repository`, 'is-stars'));
      else stats.append(statChip(ICON.star, discover.limited || (discover.requested.has(item.repo) && info === null) ? '–' : '…', discover.limited ? 'GitHub stars are unavailable right now (rate limit).' : 'Loading GitHub stars', 'is-stars is-pending'));
      const change = weeklyChange(item);
      if (item.weekly && change !== null) {
        const pct = Math.round(Math.abs(change) * 100);
        const trend = statChip('', `${change >= 0 ? '▲' : '▼'} ${pct}%`, `Installs per week over the last ${item.weekly.length} weeks; ${exactNumber.format(item.weekly.at(-1))} in the latest week`, pct < 5 ? '' : change > 0 ? 'is-up' : 'is-down');
        trend.prepend(sparkline(item.weekly));
        stats.append(trend);
      } else if (item.today) stats.append(statChip('', `+${compactNumber.format(item.today)} today`, '', 'is-up'));
      if (info?.pushed && sinceLabel(info.pushed)) stats.append(statChip(ICON.clock, `Updated ${sinceLabel(info.pushed)}`, `Last push to ${item.repo}: ${info.pushed.slice(0, 10)}${info.license ? ` · ${info.license}` : ''}`));
      if (info?.archived) stats.append(statChip('', 'Archived', 'The repository is archived and no longer maintained.', 'is-down'));
      card.append(head, repo, stats);
      if (item.installs !== undefined && top > 0) {
        const bar = skillElement('span', '', 'cs-skill-bar');
        bar.setAttribute('aria-hidden', 'true');
        bar.style.setProperty('--fill', `${Math.max(2, Math.sqrt(item.installs / top) * 100).toFixed(1)}%`);
        card.append(bar);
      }
      return card;
    }
    function renderDiscover() {
      const holder = $('skillDiscoverResults');
      for (const button of $('skillRankings').children) button.setAttribute('aria-pressed', String(!discover.query && button.dataset.list === discover.list));
      const items = discoverView();
      const visible = items.slice(0, discover.shown);
      const installed = new Set((skillsData?.skills || []).map(skill => skill.name));
      const top = Math.max(0, ...items.map(item => item.installs ?? 0));
      holder.replaceChildren(...visible.map(item => discoverCard(item, top, installed.has(item.name))));
      const hidden = discover.items.length - items.length;
      const moreHere = items.length > visible.length;
      $('skillDiscoverMore').hidden = !(moreHere || (discover.hasMore && !discover.loading));
      $('skillDiscoverMore').textContent = moreHere ? `Show ${Math.min(24, items.length - visible.length)} more` : 'Load more from skills.sh';
      const where = discover.query ? `“${discover.query}”` : discover.list === 'trending' ? 'trending today' : 'all-time ranking';
      $('skillDiscoverStatus').textContent = discover.loading && !discover.items.length ? 'Loading skills.sh…'
        : discover.error || (!discover.items.length ? 'No skills found. Try a different search or paste a link.'
          : `${items.length} of ${discover.items.length} skills · ${where}${hidden ? ` · ${hidden} hidden by filters` : ''}${discover.limited ? ' · GitHub stars unavailable (rate limit)' : ''}`);
      // Stars decide the order only for repositories GitHub has answered for, so ask for the ones about to be shown.
      const missing = [...new Set(visible.map(item => item.repo))].filter(repo => !(repo in discover.stats) && !discover.requested.has(repo));
      if (missing.length && !discover.limited) {
        for (const repo of missing) discover.requested.add(repo);
        vscode.postMessage({ type: 'skillRepoStats', repos: missing, requestId: skillDiscoverRequest });
      }
    }
    for (const control of ['skillSort', 'skillMinInstalls']) $(control).addEventListener('change', () => { discover.shown = 24; renderDiscover(); });
    $('skillOfficialOnly').addEventListener('click', event => {
      event.currentTarget.setAttribute('aria-pressed', String(event.currentTarget.getAttribute('aria-pressed') !== 'true'));
      discover.shown = 24;
      renderDiscover();
    });
    $('skillRankings').addEventListener('click', event => {
      const button = event.target.closest('button[data-list]');
      if (!button) return;
      $('skillDiscoverQuery').value = '';
      loadDiscover({ list: button.dataset.list });
    });
    $('skillDiscoverMore').addEventListener('click', () => {
      if (discoverView().length > discover.shown) { discover.shown += 24; renderDiscover(); }
      else if (discover.hasMore) loadDiscover({ list: discover.list, query: discover.query, page: discover.page + 1 });
    });
    $('skillDiscoverForm').addEventListener('submit', event => {
      event.preventDefault();
      const query = $('skillDiscoverQuery').value.trim();
      if (query) loadDiscover({ query });
    });
    function reviewDetails(label, entries) {
      const details = skillElement('details');
      details.append(skillElement('summary', label));
      const list = skillElement('ul');
      for (const entry of entries) list.append(skillElement('li', entry));
      details.append(list);
      return details;
    }
    function skillImportResult(message) {
      if (message.request === 'discoverSkills') {
        if (message.requestId !== skillDiscoverRequest) return;
        discover.loading = false;
        discover.error = message.error || '';
        discover.hasMore = message.hasMore === true;
        discover.page = Number.isSafeInteger(message.page) ? message.page : 0;
        const known = new Set(discover.items.map(item => item.source));
        discover.items.push(...(message.results || []).filter(item => !known.has(item.source)));
        renderDiscover();
        return;
      }
      if (message.request === 'skillRepoStats') {
        if (message.requestId !== skillDiscoverRequest) return;
        Object.assign(discover.stats, message.stats || {});
        for (const repo of message.asked || []) if (!(repo in discover.stats)) discover.stats[repo] = null;
        discover.limited = message.limited === true;
        renderDiscover();
        return;
      }
      if (message.requestId !== skillImportRequest) return;
      if (message.request === 'copyReviewedSkillLink') {
        const status = $('skillImportReview').querySelector('.cs-skill-share-status');
        if (status) status.textContent = message.error || 'Copied the Clanker link and GitHub source.';
        return;
      }
      $('skillReviewButton').disabled = false;
      $('skillImportInput').disabled = false;
      skillInstalling = false;
      if (message.installed) {
        clearSkillReview();
        $('skillImportInput').value = '';
        skillBrowserView(false);
        setImportStatus(`Installed ${message.installed} and linked it to the agent folders.`);
        $('skillImportInput').focus();
        return;
      }
      if (message.error) {
        clearSkillReview();
        setImportStatus(message.error);
        return;
      }
      setImportStatus('');
      const panel = $('skillImportReview');
      panel.hidden = false;
      if (message.choices) {
        panel.append(skillElement('strong', 'Choose a skill in this repository'));
        for (const choice of message.choices) {
          const button = skillElement('button', choice.name, 'cs-btn is-small');
          button.type = 'button';
          button.addEventListener('click', () => reviewSkill(choice.input));
          panel.append(button);
        }
        panel.querySelector('button')?.focus();
        return;
      }
      const review = message.review;
      if (!review) return;
      skillInstallToken = message.token;
      const title = skillElement('h4', review.name);
      title.tabIndex = -1;
      const source = skillElement('button', 'View pinned source', 'cs-btn is-small');
      source.type = 'button';
      source.title = review.source;
      source.addEventListener('click', () => vscode.postMessage({ type: 'openUrl', url: review.source }));
      const share = skillElement('button', 'Copy share link', 'cs-btn is-small');
      share.type = 'button';
      share.addEventListener('click', () => {
        if (skillInstallToken) vscode.postMessage({ type: 'copyReviewedSkillLink', token: skillInstallToken, requestId: skillImportRequest });
      });
      const actions = skillElement('div', '', 'cs-skill-share-actions');
      actions.append(source, share);
      const shareStatus = skillElement('span', '', 'cs-note cs-skill-share-status');
      shareStatus.setAttribute('role', 'status');
      const instructions = skillElement('details');
      instructions.append(skillElement('summary', 'Read SKILL.md'), skillElement('pre', review.instructions));
      const install = skillElement('button', 'Install for all agents', 'cs-btn is-primary');
      install.type = 'button';
      install.addEventListener('click', () => {
        if (!skillInstallToken) return;
        const token = skillInstallToken;
        clearSkillReview();
        skillInstalling = true;
        $('skillReviewButton').disabled = true;
        $('skillImportInput').disabled = true;
        setImportStatus('Installing skill…');
        vscode.postMessage({ type: 'installReviewedSkill', token, requestId: ++skillImportRequest });
      });
      const destinations = reviewDetails('Install locations', [
        `Shared copy · ${review.canonical}`,
        ...review.destinations.map(item => `${names[item.agent] || item.agent} · ${item.path}`),
      ]);
      destinations.open = true;
      panel.append(title, skillElement('p', review.description, 'cs-note'), actions, shareStatus, destinations,
        reviewDetails(`${review.files.length} files`, review.files), instructions,
        skillElement('p', 'Agents can follow these instructions when the skill is used. Review skills from sources you trust.', 'cs-note'), install);
      title.focus();
    }

    let skillsData = null;
    let skillScope = 'all';
    let skillQuery = '';
    const ORIGIN_LABELS = { team: 'Team', workspace: 'Workspace', user: 'Personal', builtin: 'Built-in', bundled: 'Bundled' };
    function skillGroupHead(iconHtml, title, count, agent = '') {
      const head = document.createElement('div');
      head.className = 'cs-model-head';
      if (agent) head.dataset.agent = agent;
      const badge = document.createElement('span');
      badge.className = 'cs-head-icon';
      badge.innerHTML = iconHtml;
      const label = document.createElement('span');
      label.className = 'cs-head-name';
      label.textContent = title;
      const num = document.createElement('span');
      num.className = 'cs-head-count';
      num.textContent = String(count);
      head.append(badge, label, num);
      return head;
    }
    let iconPickerSkill = null;
    const generatingIcons = new Set();
    const recentGeneratedIcons = new Map();
    // The project gallery's pushpin: pinning a skill puts it in the composer, the same as its pin in the + menu.
    const PIN_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path class="pin-head" d="M9.2 3.5h5.6l-.5 6 3.2 3.6H6.5l3.2-3.6z"/><path d="M12 13.1v7.4"/></svg>';
    const SPARKLE_ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.2 9.4 6.6 13.8 8 9.4 9.4 8 13.8 6.6 9.4 2.2 8 6.6 6.6z"/></svg>';

    function skillRow(skill) {
      const row = document.createElement('div');
      row.className = 'cs-skill-row';
      row.dataset.skill = skill.name;
      const top = document.createElement('div');
      top.className = 'cs-skill-top';
      const ident = document.createElement('div');
      ident.className = 'cs-skill-ident';
      const iconBtn = document.createElement('button');
      iconBtn.type = 'button';
      iconBtn.className = 'cs-skill-icon-btn' + (skill.iconSource === 'custom' ? ' is-custom' : '');
      iconBtn.innerHTML = skill.iconSvg || ICON.book;
      iconBtn.title = `Assign icon for ${skill.name}`;
      iconBtn.setAttribute('aria-label', `Assign icon for ${skill.name}`);
      iconBtn.setAttribute('aria-expanded', String(iconPickerSkill === skill.name));
      iconBtn.addEventListener('click', () => {
        iconPickerSkill = iconPickerSkill === skill.name ? null : skill.name;
        renderSkills();
      });
      const name = document.createElement('button');
      name.type = 'button';
      name.className = 'cs-skill-name is-link';
      name.textContent = skill.name;
      name.title = `Read ${skill.name}`;
      name.setAttribute('aria-label', `Read the files of ${skill.name}`);
      name.addEventListener('click', () => skillViewerOpen(skill.name));
      ident.append(iconBtn, name);
      if (skill.author) {
        if (skill.authorUrl) {
          const authorBtn = document.createElement('button');
          authorBtn.type = 'button';
          authorBtn.className = 'cs-skill-author is-link';
          authorBtn.textContent = `by ${skill.author}`;
          authorBtn.title = `Source: ${skill.authorUrl}`;
          authorBtn.setAttribute('aria-label', `Open ${skill.name} source by ${skill.author}`);
          authorBtn.addEventListener('click', (event) => {
            event.stopPropagation();
            vscode.postMessage({ type: 'openUrl', url: skill.authorUrl });
          });
          ident.append(authorBtn);
        } else {
          const authorSpan = document.createElement('span');
          authorSpan.className = 'cs-skill-author';
          authorSpan.textContent = `by ${skill.author}`;
          authorSpan.title = `Author: ${skill.author}`;
          ident.append(authorSpan);
        }
      }
      const metaParts = [];
      if (ORIGIN_LABELS[skill.origin]) metaParts.push(ORIGIN_LABELS[skill.origin]);
      if (skill.scope === 'model' && skill.models?.length) metaParts.push(skill.models.join(', '));

      if (metaParts.length) {
        const meta = document.createElement('span');
        meta.className = 'cs-skill-meta';
        meta.textContent = metaParts.join(' · ');
        ident.append(meta);
      }
      const acts = document.createElement('div');
      acts.className = 'cs-skill-acts';
      const autoOn = skill.autoMatch !== false;
      const autoBtn = document.createElement('button');
      autoBtn.type = 'button';
      autoBtn.className = 'cs-btn is-small cs-skill-auto' + (autoOn ? ' is-auto-on' : '');
      autoBtn.innerHTML = '<span class="cs-skill-auto-dot" aria-hidden="true"></span><span>Auto</span>';
      autoBtn.setAttribute('aria-pressed', String(autoOn));
      autoBtn.title = autoOn
        ? `Auto Skill Matcher can pick ${skill.name} — click to exclude`
        : skill.autoDefaultExcluded
          ? `${skill.name} is excluded from Auto Skill Matcher by default (system/multi-agent skill) — click to allow`
          : `${skill.name} is excluded from Auto Skill Matcher — click to allow`;
      autoBtn.setAttribute('aria-label', autoOn ? `Exclude ${skill.name} from Auto Skill Matcher` : `Allow ${skill.name} in Auto Skill Matcher`);
      autoBtn.addEventListener('click', () => {
        skill.autoMatch = !autoOn;
        renderSkills();
        vscode.postMessage({ type: 'setSkillAutoMatch', name: skill.name, enabled: skill.autoMatch });
      });
      const favBtn = document.createElement('button');
      favBtn.type = 'button';
      favBtn.className = 'cs-icon-btn cs-skill-fav' + (skill.favorite ? ' is-fav' : '');
      favBtn.innerHTML = PIN_ICON;
      favBtn.setAttribute('aria-pressed', String(Boolean(skill.favorite)));
      favBtn.title = skill.favorite ? `Unpin ${skill.name} from the composer` : `Pin ${skill.name} to the composer`;
      favBtn.setAttribute('aria-label', favBtn.title);
      favBtn.addEventListener('click', () => {
        skill.favorite = !skill.favorite;
        renderSkills();
        vscode.postMessage({ type: 'toggleFavoriteSkill', name: skill.name });
      });
      const useBtn = document.createElement('button');
      useBtn.type = 'button';
      useBtn.className = 'cs-btn is-small';
      useBtn.textContent = 'Use';
      useBtn.title = `Insert ${skill.name} into chat`;
      useBtn.setAttribute('aria-label', `Use ${skill.name} in chat`);
      useBtn.addEventListener('click', () => vscode.postMessage({ type: 'useSkillInChat', name: skill.name }));
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'cs-icon-btn';
      copyBtn.innerHTML = ICON.copy;
      const primaryCall = skill.calls?.[0]?.command || `/${skill.name}`;
      copyBtn.title = `Copy ${primaryCall}`;
      copyBtn.setAttribute('aria-label', `Copy call for ${skill.name}`);
      copyBtn.addEventListener('click', () => copyText(primaryCall, () => {
        copyBtn.innerHTML = ICON.check;
        setTimeout(() => { copyBtn.innerHTML = ICON.copy; }, 1200);
      }));
      acts.append(autoBtn, favBtn, useBtn, copyBtn);
      if (skill.file) {
        const viewBtn = document.createElement('button');
        viewBtn.type = 'button';
        viewBtn.className = 'cs-icon-btn';
        viewBtn.innerHTML = ICON.book;
        viewBtn.title = `Read ${skill.name}`;
        viewBtn.setAttribute('aria-label', `Read the files of ${skill.name}`);
        viewBtn.addEventListener('click', () => skillViewerOpen(skill.name));
        acts.append(viewBtn);
        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'cs-icon-btn';
        openBtn.innerHTML = ICON.ext;
        openBtn.title = `Open ${skill.file}`;
        openBtn.setAttribute('aria-label', `Open ${skill.name} skill file`);
        openBtn.addEventListener('click', () => vscode.postMessage({ type: 'openSkillFile', file: skill.file }));
        acts.append(openBtn);
      }
      top.append(ident);
      row.append(top);
      if (iconPickerSkill === skill.name) {
        const tray = document.createElement('div');
        tray.className = 'cs-skill-icon-tray';
        const trayHead = document.createElement('div');
        trayHead.className = 'cs-skill-icon-head';
        const label = document.createElement('span');
        label.textContent = 'Skill icon';
        const trayActs = document.createElement('div');
        trayActs.className = 'cs-skill-acts';
        const aiBtn = document.createElement('button');
        aiBtn.type = 'button';
        aiBtn.className = 'cs-btn is-small cs-skill-ai-btn';
        const busy = generatingIcons.has(skill.name);
        aiBtn.disabled = busy;
        aiBtn.innerHTML = `${SPARKLE_ICON}<span>${busy ? 'Generating…' : 'AI generate'}</span>`;
        aiBtn.addEventListener('click', () => {
          generatingIcons.add(skill.name);
          const history = recentGeneratedIcons.get(skill.name) || [];
          if (skill.iconSvg && !history.includes(skill.iconSvg)) history.push(skill.iconSvg);
          recentGeneratedIcons.set(skill.name, history.slice(-6));
          renderSkills();
          vscode.postMessage({
            type: 'generateSkillIcon',
            name: skill.name,
            description: skill.description || '',
            previousSvg: skill.iconSvg || '',
            avoidSvgs: recentGeneratedIcons.get(skill.name) || [],
          });
        });
        trayActs.append(aiBtn);
        if (skill.iconSvg) {
          const resetBtn = document.createElement('button');
          resetBtn.type = 'button';
          resetBtn.className = 'cs-btn is-small';
          resetBtn.textContent = 'Clear';
          resetBtn.addEventListener('click', () => {
            skill.icon = null;
            skill.iconSvg = '';
            iconPickerSkill = null;
            renderSkills();
            vscode.postMessage({ type: 'setSkillIcon', name: skill.name, icon: null });
          });
          trayActs.append(resetBtn);
        }
        trayHead.append(label, trayActs);
        const grid = document.createElement('div');
        grid.className = 'cs-skill-icon-grid';
        for (const preset of (skillsData?.presets || [])) {
          if (!preset.svg) continue;
          const pBtn = document.createElement('button');
          pBtn.type = 'button';
          pBtn.className = 'cs-skill-preset-btn';
          pBtn.innerHTML = preset.svg;
          pBtn.title = preset.label;
          pBtn.setAttribute('aria-label', preset.label);
          pBtn.setAttribute('aria-pressed', String(skill.icon?.kind === 'preset' && skill.icon?.id === preset.id));
          pBtn.addEventListener('click', () => {
            skill.icon = { kind: 'preset', id: preset.id };
            skill.iconSvg = preset.svg;
            iconPickerSkill = null;
            renderSkills();
            vscode.postMessage({ type: 'setSkillIcon', name: skill.name, icon: { kind: 'preset', id: preset.id } });
          });
          grid.append(pBtn);
        }
        tray.append(trayHead, grid);
        row.append(tray);
      }
      if (skill.description) {
        const desc = document.createElement('p');
        desc.className = 'cs-skill-desc';
        desc.textContent = skill.description;
        desc.title = skill.description;
        row.append(desc);
      }
      const cardFooter = document.createElement('div');
      cardFooter.className = 'cs-skill-footer';
      const agents = document.createElement('span');
      agents.className = 'cs-skill-meta';
      const providerLabels = (skill.providers || []).map(id => names[id] || id).join(' · ');
      agents.textContent = PROVIDERS.every(id => skill.providers?.includes(id)) ? 'All agents' : providerLabels;
      agents.title = providerLabels;
      cardFooter.append(agents, acts);
      row.append(cardFooter);
      if (skill.calls?.length) {
        const calls = document.createElement('div');
        calls.className = 'cs-skill-calls';
        for (const call of skill.calls) {
          const item = document.createElement('span');
          item.className = 'cs-skill-call';
          const cmd = document.createElement('button');
          cmd.type = 'button';
          cmd.className = 'cs-skill-cmd';
          cmd.textContent = call.command;
          cmd.title = `Copy ${call.command}`;
          cmd.addEventListener('click', () => copyText(call.command, () => {
            cmd.classList.add('is-copied');
            setTimeout(() => cmd.classList.remove('is-copied'), 1000);
          }));
          item.append(cmd);
          if (call.note) {
            const note = document.createElement('span');
            note.className = 'cs-skill-note';
            note.textContent = call.note;
            item.append(note);
          }
          calls.append(item);
        }
        row.append(calls);
      }
      return row;
    }
    function renderSkills() {
      const listEl = $('skillList');
      const filtersEl = $('skillFilters');
      const countEl = $('skillCount');
      if (!skillsData) {
        filtersEl.replaceChildren();
        countEl.textContent = '';
        const loading = document.createElement('p');
        loading.className = 'cs-note';
        loading.textContent = 'Scanning installed skills…';
        listEl.replaceChildren(loading);
        return;
      }
      const all = skillsData.skills || [];
      const summary = skillsData.summary || {};

      const favCount = all.filter((s) => s.favorite).length;
      const autoCount = all.filter((s) => s.autoMatch !== false).length;
      const filterDefs: Array<{ id: string; label: string; agent?: string }> = [{ id: 'all', label: `All (${all.length})` }];
      if (favCount) filterDefs.push({ id: 'favorites', label: `Pinned (${favCount})` });
      if (all.length) filterDefs.push({ id: 'auto', label: `Auto (${autoCount})` });
      if (summary.global) filterDefs.push({ id: 'global', label: `Global (${summary.global})` });
      if (summary.model) filterDefs.push({ id: 'model', label: `Model-specific (${summary.model})` });
      for (const agent of PROVIDERS) {
        const count = summary.byProvider?.[agent] || 0;
        if (count) filterDefs.push({ id: agent, label: `${names[agent] || agent} (${count})`, agent });
      }
      if (!filterDefs.some((f) => f.id === skillScope)) skillScope = 'all';
      filtersEl.replaceChildren(...filterDefs.map((def) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'cs-company';
        if (def.agent) btn.dataset.agent = def.agent;
        btn.setAttribute('aria-pressed', String(skillScope === def.id));
        if (def.agent && ICONS[def.agent]) {
          btn.innerHTML = ICONS[def.agent];
          btn.append(def.label);
        } else {
          btn.textContent = def.label;
        }
        btn.addEventListener('click', () => { skillScope = def.id; renderSkills(); });
        return btn;
      }));

      const terms = skillQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
      const filtered = all.filter((skill) => {
        if (skillScope === 'favorites' && !skill.favorite) return false;
        if (skillScope === 'auto' && skill.autoMatch === false) return false;
        if (skillScope === 'global' && skill.scope !== 'global') return false;
        if (skillScope === 'model' && skill.scope !== 'model') return false;
        if (PROVIDERS.includes(skillScope) && !(skill.scope === 'provider' && skill.providers.includes(skillScope))) return false;
        if (!terms.length) return true;
        const hay = `${skill.name} ${skill.author || ''} ${skill.description || ''} ${(skill.models || []).join(' ')} ${(skill.providers || []).map((id) => names[id] || id).join(' ')} ${(skill.calls || []).map((c) => c.command).join(' ')}`.toLowerCase();
        return terms.every((t) => hay.includes(t));
      });
      countEl.textContent = all.length ? `Showing ${filtered.length} of ${all.length}` : '';
      if (!filtered.length) {
        const empty = document.createElement('p');
        empty.className = 'cs-note';
        empty.textContent = all.length ? 'No skills match your filter.' : 'No skills found in your global, workspace, or provider folders.';
        listEl.replaceChildren(empty);
        return;
      }

      const nodes = [];
      const globals = filtered.filter((s) => s.scope === 'global');
      if (globals.length) {
        nodes.push(skillGroupHead(ICON.globe, 'Global', globals.length));
        nodes.push(...globals.map(skillRow));
      }
      const modelScoped = filtered.filter((s) => s.scope === 'model');
      if (modelScoped.length) {
        nodes.push(skillGroupHead(ICON.cube, 'Reserved for specific models', modelScoped.length));
        nodes.push(...modelScoped.map(skillRow));
      }
      for (const agent of PROVIDERS) {
        const group = filtered.filter((s) => s.scope === 'provider' && (PROVIDERS.includes(skillScope) ? agent === skillScope && s.providers.includes(agent) : s.providers[0] === agent));
        if (!group.length) continue;
        nodes.push(skillGroupHead(ICONS[agent] || ICON.book, names[agent] || agent, group.length, agent));
        nodes.push(...group.map(skillRow));
      }
      listEl.replaceChildren(...nodes);
    }
    const AUTO_SKILL_BACKEND_DESC = {
      local: 'Attach at most one matching skill on send using your local decision model.',
      'local-uninstalled': 'Local decision model is selected but not installed yet — install it in Auto-Routing.',
      ollama: 'Attach at most one matching skill on send using your Ollama text model.',
      cloudflare: 'Attach at most one matching skill on send using Cloudflare Clef.',
      none: 'Connect Cloudflare Clef or install a local decision model in Auto-Routing to match skills.',
    };
    function skills(payload) {
      skillsData = payload && Array.isArray(payload.skills) ? payload : { skills: [], summary: {} };
      if (discover.loaded) renderDiscover();
      for (const s of skillsData.skills) if (s.iconSource === 'custom') generatingIcons.delete(s.name);
      $('autoSkillMatch').setAttribute('aria-checked', String(Boolean(skillsData.autoSkillMatch)));
      $('autoSkillMatchDesc').textContent = AUTO_SKILL_BACKEND_DESC[skillsData.autoSkillBackend] || 'Attach at most one matching skill on send using your decision model.';
      $('showSkillNames').setAttribute('aria-checked', String(skillsData.showSkillNames !== false));
      setTabMeta('tabMetaSkills', skillsData.skills.length ? `${skillsData.skills.length} installed` : '');
      renderSkills();
    }
    function skillIconGenerated(payload) {
      if (payload?.name) {
        generatingIcons.delete(payload.name);
        if (payload.svg) {
          const history = recentGeneratedIcons.get(payload.name) || [];
          if (!history.includes(payload.svg)) history.push(payload.svg);
          recentGeneratedIcons.set(payload.name, history.slice(-6));
          const hit = skillsData?.skills?.find((s) => s.name === payload.name);
          if (hit) {
            hit.icon = { kind: 'svg', svg: payload.svg };
            hit.iconSvg = payload.svg;
            hit.iconSource = 'custom';
          }
        }
      }
      // Keep the icon tray open so the user can click AI generate again immediately for another creative variation.
      renderSkills();
    }
    function focusSkills() {
      showTab('skills');
      skillBrowserView(false);
      const el = $('skillSearch');
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el?.focus({ preventScroll: true });
    }
    $('skillSearch').addEventListener('input', () => { skillQuery = $('skillSearch').value; renderSkills(); });
    $('refreshSkills').addEventListener('click', () => {
      skillsData = null;
      renderSkills();
      vscode.postMessage({ type: 'requestSkills' });
    });

    // Universal Liquid Glass dropdown menu for every <select> in Chat Settings:
    // suppresses the flat native OS popup while keeping the real <select> in the DOM for forms, keyboard, and tests.
    const selectMenu = document.createElement('div');
    selectMenu.className = 'cs-dd-menu cs-select-menu';
    selectMenu.setAttribute('role', 'listbox');
    selectMenu.hidden = true;
    document.body.append(selectMenu);
    let openSelect = null;

    const closeSelectMenu = (refocus = false) => {
      if (!openSelect) return;
      const target = openSelect;
      openSelect = null;
      target.classList.remove('is-dd-open');
      selectMenu.hidden = true;
      selectMenu.classList.remove('is-above');
      selectMenu.replaceChildren();
      if (refocus && target.isConnected) target.focus({ preventScroll: true });
    };

    const openSelectMenu = (select) => {
      if (!select || select.disabled || select.multiple) return;
      if (openSelect === select) { closeSelectMenu(true); return; }
      closeSelectMenu(false);
      openSelect = select;
      select.classList.add('is-dd-open');
      selectMenu.replaceChildren();

      const addOption = (opt) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'cs-dd-option';
        btn.setAttribute('role', 'option');
        const selected = opt.selected;
        btn.classList.toggle('is-selected', selected);
        btn.setAttribute('aria-selected', String(selected));
        btn.disabled = opt.disabled;
        btn.dataset.value = opt.value;
        btn.innerHTML = `<span class="cs-dd-text"></span>${ICON.check}`;
        btn.querySelector('.cs-dd-text').textContent = opt.textContent || opt.label || opt.value;
        btn.addEventListener('click', () => {
          if (opt.disabled) return;
          const changed = select.value !== opt.value;
          select.value = opt.value;
          closeSelectMenu(true);
          if (changed) {
            select.dispatchEvent(new Event('input', { bubbles: true }));
            select.dispatchEvent(new Event('change', { bubbles: true }));
          }
        });
        selectMenu.append(btn);
      };

      for (const child of select.children) {
        if (child.tagName === 'OPTGROUP') {
          if (child.label) {
            const head = document.createElement('div');
            head.className = 'cs-dd-group';
            head.textContent = child.label;
            selectMenu.append(head);
          }
          for (const opt of child.children) if (opt.tagName === 'OPTION') addOption(opt);
        } else if (child.tagName === 'OPTION') {
          addOption(child);
        }
      }

      selectMenu.hidden = false;
      selectMenu.classList.remove('is-above');
      const rect = select.getBoundingClientRect();
      const pad = 8;
      selectMenu.style.minWidth = `${Math.round(rect.width)}px`;
      selectMenu.style.maxWidth = `${Math.min(340, window.innerWidth - pad * 2)}px`;
      const mRect = selectMenu.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom - pad;
      const spaceAbove = rect.top - pad;
      const placeAbove = spaceBelow < Math.min(mRect.height, 260) && spaceAbove > spaceBelow;
      let left = rect.left;
      if (left + mRect.width > window.innerWidth - pad) left = Math.max(pad, rect.right - mRect.width);
      const top = placeAbove ? Math.max(pad, rect.top - Math.min(mRect.height, 260) - 6) : Math.min(window.innerHeight - pad - 40, rect.bottom + 6);
      selectMenu.style.left = `${Math.round(left)}px`;
      selectMenu.style.top = `${Math.round(top)}px`;
      selectMenu.classList.toggle('is-above', placeAbove);
      const active = selectMenu.querySelector<HTMLElement>('.cs-dd-option.is-selected') || selectMenu.querySelector<HTMLElement>('.cs-dd-option:not(:disabled)');
      active?.focus({ preventScroll: true });
      active?.scrollIntoView({ block: 'nearest' });
    };

    body.addEventListener('mousedown', (event) => {
      if (event.button !== 0) return;
      const select = event.target.closest?.('select');
      if (!select || select.disabled || select.multiple) return;
      event.preventDefault();
      select.focus({ preventScroll: true });
      openSelectMenu(select);
    });
    body.addEventListener('keydown', (event) => {
      const select = event.target.closest?.('select');
      if (!select || select.disabled || select.multiple) return;
      if (['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(event.key)) {
        event.preventDefault();
        openSelectMenu(select);
      }
    });
    selectMenu.addEventListener('keydown', (event) => {
      const options = [...selectMenu.querySelectorAll<HTMLElement>('.cs-dd-option:not(:disabled)')];
      if (!options.length) return;
      const idx = options.indexOf(document.activeElement as HTMLElement);
      if (event.key === 'Escape' || event.key === 'Tab') {
        event.preventDefault();
        closeSelectMenu(true);
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        options[(idx + 1 + options.length) % options.length].focus();
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        options[(idx - 1 + options.length) % options.length].focus();
      } else if (event.key === 'Home') {
        event.preventDefault();
        options[0].focus();
      } else if (event.key === 'End') {
        event.preventDefault();
        options[options.length - 1].focus();
      }
    });
    document.addEventListener('mousedown', (event) => {
      if (!openSelect) return;
      if (selectMenu.contains(event.target as Node) || openSelect.contains(event.target as Node)) return;
      closeSelectMenu(false);
    });
    window.addEventListener('resize', () => closeSelectMenu(false));
    window.addEventListener('blur', () => closeSelectMenu(false));
    body.addEventListener('scroll', () => closeSelectMenu(false), true);

    // --- Secure Text Transfer (KEY-01): public-key recipients, one-time keypair generator, in-memory .age decryptor ---
    const ST_CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
    const ST_SECRET_RE = /age-secret-key-/i;
    const isValidAgePublicKey = (raw) => {
      const text = String(raw || '').trim();
      if (!text || text !== text.toLowerCase()) return false;
      const split = text.lastIndexOf('1');
      if (text.slice(0, split) !== 'age' || text.length - split - 1 < 6) return false;
      const data = [...text.slice(split + 1)].map((ch) => ST_CHARSET.indexOf(ch));
      if (data.includes(-1)) return false;
      const gens = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
      const hrp = [...'age'].map((ch) => ch.charCodeAt(0));
      const vals = [...hrp.map((c) => c >> 5), 0, ...hrp.map((c) => c & 31), ...data];
      let chk = 1;
      for (const v of vals) {
        const top = chk >>> 25;
        chk = ((chk & 0x1ffffff) << 5) ^ v;
        for (let i = 0; i < 5; i += 1) if ((top >>> i) & 1) chk ^= gens[i];
      }
      if ((chk >>> 0) !== 1) return false;
      let acc = 0;
      let bits = 0;
      let byteCount = 0;
      for (const v of data.slice(0, -6)) {
        acc = (acc << 5) | v;
        bits += 5;
        if (bits >= 8) { bits -= 8; byteCount += 1; acc &= (1 << bits) - 1; }
      }
      return byteCount === 32 && bits < 5 && acc === 0;
    };
    const truncateAgePublicKey = (key) => {
      const s = String(key || '').trim();
      return s.length > 22 ? `${s.slice(0, 14)}\u2026${s.slice(-8)}` : s;
    };

    let stRecipients = [];
    let stAddBusy = false;
    let stActiveDialog = null; // { kind: 'keygen' | 'decrypt', close: () => void, ... }
    let stClipboardTimer = null;

    const copySecretWithAutoClear = async (value, statusEl) => {
      let copiedValue = String(value || '');
      if (stClipboardTimer) { clearTimeout(stClipboardTimer); stClipboardTimer = null; }
      try {
        await navigator.clipboard.writeText(copiedValue);
        if (statusEl) {
          statusEl.textContent = 'Copied — clipboard will clear in 60s if unchanged.';
          statusEl.className = 'cs-st-dialog-note is-ok';
        }
        const expected = copiedValue;
        copiedValue = '';
        stClipboardTimer = setTimeout(() => {
          stClipboardTimer = null;
          void (async () => {
            try {
              const current = await navigator.clipboard.readText();
              if (current === expected) await navigator.clipboard.writeText('');
            } catch { /* best-effort only when clipboard read is allowed */ }
          })();
        }, 60000);
        return true;
      } catch {
        copiedValue = '';
        if (statusEl) {
          statusEl.textContent = 'Select the text and press Ctrl+C / Cmd+C to copy.';
          statusEl.className = 'cs-st-dialog-note';
        }
        return false;
      }
    };

    const stListEl = $('stRecipientsList');
    const stCountEl = $('stRecipientCount');
    const stAddForm = $('stAddForm');
    const stAddName = $('stAddName');
    const stAddKey = $('stAddKey');
    const stAddBtn = $('stAddBtn');
    const stAddStatus = $('stAddStatus');
    const stCreateKeyBtn = $('stCreateKeyBtn');
    const stOpenFileBtn = $('stOpenFileBtn');

    const setStAddStatus = (text, kind = '') => {
      if (!stAddStatus) return;
      stAddStatus.textContent = text;
      stAddStatus.className = `cs-st-status${kind ? ` is-${kind}` : ''}`;
    };

    const validateStAddForm = ({ showNeutral = false } = {}) => {
      const name = stAddName.value.trim();
      const key = stAddKey.value.trim();
      if (ST_SECRET_RE.test(key) || ST_SECRET_RE.test(name)) {
        stAddBtn.disabled = true;
        setStAddStatus('Never paste a private key (AGE-SECRET-KEY-1\u2026) here. Only save age1\u2026 public keys.', 'error');
        return false;
      }
      if (!key) {
        stAddBtn.disabled = true;
        if (showNeutral) setStAddStatus('', '');
        else setStAddStatus('', '');
        return false;
      }
      if (!isValidAgePublicKey(key)) {
        stAddBtn.disabled = true;
        setStAddStatus('Enter a valid age1\u2026 public key (lowercase, 62 characters).', 'error');
        return false;
      }
      if (!name) {
        stAddBtn.disabled = true;
        setStAddStatus('Valid age1\u2026 public key. Enter a name to save it.', '');
        return false;
      }
      stAddBtn.disabled = stAddBusy;
      setStAddStatus('Valid age1\u2026 public key.', 'ok');
      return true;
    };

    const renderStRecipients = () => {
      if (!stListEl) return;
      stListEl.textContent = '';
      if (stCountEl) {
        stCountEl.textContent = stRecipients.length ? `${stRecipients.length} saved` : '';
      }
      if (!stRecipients.length) {
        const empty = document.createElement('p');
        empty.className = 'cs-st-empty';
        empty.textContent = 'No saved recipients yet. Add a public key below or create your own key pair.';
        stListEl.append(empty);
        return;
      }
      for (const item of stRecipients) {
        const row = document.createElement('div');
        row.className = 'cs-st-item';
        row.setAttribute('role', 'listitem');
        row.dataset.recipientId = item.id;

        const meta = document.createElement('div');
        meta.className = 'cs-st-item-meta';
        const nameEl = document.createElement('span');
        nameEl.className = 'cs-st-item-name';
        nameEl.textContent = item.name;
        const keyEl = document.createElement('code');
        keyEl.className = 'cs-st-item-key';
        keyEl.textContent = truncateAgePublicKey(item.recipient);
        keyEl.title = item.recipient;
        meta.append(nameEl, keyEl);

        const actions = document.createElement('div');
        actions.className = 'cs-st-item-actions';

        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'cs-btn is-small is-quiet';
        copyBtn.innerHTML = `${ICON.copy}<span>Copy</span>`;
        copyBtn.title = `Copy ${item.name}'s public key`;
        copyBtn.addEventListener('click', async () => {
          try { await navigator.clipboard.writeText(item.recipient); } catch { /* ignore */ }
          copyBtn.innerHTML = `${ICON.check}<span>Copied</span>`;
          setTimeout(() => {
            if (copyBtn.isConnected) copyBtn.innerHTML = `${ICON.copy}<span>Copy</span>`;
          }, 1500);
        });

        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'cs-icon-btn cs-st-remove';
        removeBtn.innerHTML = ICON.trash;
        removeBtn.title = `Remove ${item.name}`;
        removeBtn.setAttribute('aria-label', `Remove ${item.name}`);
        removeBtn.addEventListener('click', () => {
          vscode.postMessage({ type: 'secureRecipientsRemove', id: item.id });
        });

        actions.append(copyBtn, removeBtn);
        row.append(meta, actions);
        stListEl.append(row);
      }
    };

    stAddName?.addEventListener('input', () => validateStAddForm());
    stAddKey?.addEventListener('input', () => validateStAddForm());
    stAddForm?.addEventListener('submit', (event) => {
      event.preventDefault();
      if (stAddBusy || !validateStAddForm()) return;
      stAddBusy = true;
      stAddBtn.disabled = true;
      vscode.postMessage({
        type: 'secureRecipientsAdd',
        requestId: 'st-add',
        name: stAddName.value.trim(),
        recipient: stAddKey.value.trim(),
      });
    });

    function clearSecureDialogs() {
      if (stActiveDialog) {
        const dlg = stActiveDialog;
        stActiveDialog = null;
        dlg.close();
      }
    }

    function openStKeypairDialog({ recipient, secretKey, suggestedName = 'Me' }) {
      clearSecureDialogs();
      let currentSecret = String(secretKey || '');
      let currentPublic = String(recipient || '');
      const saveName = String(suggestedName || 'Me');
      let saving = false;

      const backdrop = document.createElement('div');
      backdrop.className = 'cs-st-backdrop';
      backdrop.dataset.role = 'stKeypairBackdrop';

      const dialog = document.createElement('div');
      dialog.className = 'cs-st-dialog';
      dialog.setAttribute('role', 'dialog');
      dialog.setAttribute('aria-modal', 'true');
      dialog.setAttribute('aria-labelledby', 'cs-st-keygen-title');
      dialog.dataset.role = 'stKeypairDialog';
      dialog.innerHTML = `
        <div class="cs-st-dialog-head">
          <div class="cs-st-dialog-title">${ICON.key}<h4 id="cs-st-keygen-title">Create my key pair</h4></div>
          <button class="cs-icon-btn" type="button" data-role="stKeypairClose" aria-label="Close">${ICON.close}</button>
        </div>
        <div class="cs-st-warning" role="alert">
          <span class="cs-st-warning-icon">${ICON.shield}</span>
          <div class="cs-st-warning-copy">
            <strong>Shown once — save this private key now.</strong>
            <span>Clanker never stores this private key in settings, keychain, logs, or chat history. If you lose it, files encrypted to your public key are permanently unrecoverable.</span>
          </div>
        </div>
        <div class="cs-st-field">
          <span class="cs-st-field-label">Private key (store in your password manager)</span>
          <div class="cs-st-secret-row">
            <code class="cs-st-secret-value" data-role="stKeypairSecret"></code>
            <button class="cs-btn is-small" type="button" data-role="stKeypairCopy">${ICON.copy}<span>Copy</span></button>
          </div>
          <p class="cs-st-dialog-note" data-role="stKeypairCopyStatus" role="status" aria-live="polite"></p>
        </div>
        <div class="cs-st-public-row">
          <span>Public key to save:</span>
          <code data-role="stKeypairPublic"></code>
        </div>
        <label class="cs-st-check">
          <input type="checkbox" data-role="stKeypairConfirm">
          <span>I saved this in my password manager</span>
        </label>
        <p class="cs-st-status" data-role="stKeypairStatus" role="status" aria-live="polite"></p>
        <div class="cs-st-dialog-foot">
          <button class="cs-btn" type="button" data-role="stKeypairCancel">Cancel</button>
          <button class="cs-btn is-primary" type="button" data-role="stKeypairSave" disabled></button>
        </div>
      `;

      const secretEl = dialog.querySelector<HTMLElement>('[data-role="stKeypairSecret"]');
      const publicEl = dialog.querySelector<HTMLElement>('[data-role="stKeypairPublic"]');
      const copyBtn = dialog.querySelector<HTMLButtonElement>('[data-role="stKeypairCopy"]');
      const copyStatus = dialog.querySelector<HTMLElement>('[data-role="stKeypairCopyStatus"]');
      const confirmBox = dialog.querySelector<HTMLInputElement>('[data-role="stKeypairConfirm"]');
      const statusEl = dialog.querySelector<HTMLElement>('[data-role="stKeypairStatus"]');
      const saveBtn = dialog.querySelector<HTMLButtonElement>('[data-role="stKeypairSave"]');
      const cancelBtn = dialog.querySelector<HTMLButtonElement>('[data-role="stKeypairCancel"]');
      const closeBtn = dialog.querySelector<HTMLButtonElement>('[data-role="stKeypairClose"]');

      secretEl.textContent = currentSecret;
      publicEl.textContent = truncateAgePublicKey(currentPublic);
      publicEl.title = currentPublic;
      saveBtn.textContent = `Save public key as "${saveName}"`;

      const onKeyDown = (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          clearSecureDialogs();
        }
      };

      const close = () => {
        currentSecret = '';
        currentPublic = '';
        secretEl.textContent = '';
        publicEl.textContent = '';
        confirmBox.checked = false;
        document.removeEventListener('keydown', onKeyDown, true);
        backdrop.remove();
      };

      confirmBox.addEventListener('change', () => {
        saveBtn.disabled = saving || !confirmBox.checked;
      });
      copyBtn.addEventListener('click', async () => {
        const ok = await copySecretWithAutoClear(currentSecret, copyStatus);
        if (ok) {
          copyBtn.innerHTML = `${ICON.check}<span>Copied</span>`;
          setTimeout(() => {
            if (copyBtn.isConnected) copyBtn.innerHTML = `${ICON.copy}<span>Copy</span>`;
          }, 1600);
        }
      });
      saveBtn.addEventListener('click', () => {
        if (saving || !confirmBox.checked || !currentPublic) return;
        saving = true;
        saveBtn.disabled = true;
        statusEl.textContent = '';
        vscode.postMessage({
          type: 'secureRecipientsAdd',
          requestId: 'st-keygen-save',
          name: saveName,
          recipient: currentPublic,
          autoName: true,
        });
      });
      cancelBtn.addEventListener('click', () => clearSecureDialogs());
      closeBtn.addEventListener('click', () => clearSecureDialogs());
      backdrop.addEventListener('mousedown', (event) => {
        if (event.target === backdrop) clearSecureDialogs();
      });
      document.addEventListener('keydown', onKeyDown, true);

      backdrop.append(dialog);
      (settingsModal || document.body).append(backdrop);
      copyBtn.focus({ preventScroll: true });

      stActiveDialog = {
        kind: 'keygen',
        close,
        onSaved: () => clearSecureDialogs(),
        onError: (error) => {
          saving = false;
          saveBtn.disabled = !confirmBox.checked;
          statusEl.textContent = error || 'Could not save public key.';
          statusEl.className = 'cs-st-status is-error';
        },
      };
    }

    function openStDecryptDialog() {
      clearSecureDialogs();
      let activeToken = '';
      let activePlaintext = '';
      let busy = false;

      const backdrop = document.createElement('div');
      backdrop.className = 'cs-st-backdrop';
      backdrop.dataset.role = 'stDecryptBackdrop';

      const dialog = document.createElement('div');
      dialog.className = 'cs-st-dialog';
      dialog.setAttribute('role', 'dialog');
      dialog.setAttribute('aria-modal', 'true');
      dialog.setAttribute('aria-labelledby', 'cs-st-decrypt-title');
      dialog.dataset.role = 'stDecryptDialog';
      dialog.innerHTML = `
        <div class="cs-st-dialog-head">
          <div class="cs-st-dialog-title">${ICON.lock}<h4 id="cs-st-decrypt-title">Open an encrypted file</h4></div>
          <button class="cs-icon-btn" type="button" data-role="stDecryptClose" aria-label="Close">${ICON.close}</button>
        </div>
        <div class="cs-st-field">
          <span class="cs-st-field-label">Encrypted .age file</span>
          <div class="cs-st-file-row">
            <button class="cs-btn is-small" type="button" data-role="stPickFileBtn">${ICON.folder}<span>Choose .age file…</span></button>
            <span class="cs-st-file-name" data-role="stPickedFile">No file chosen</span>
          </div>
        </div>
        <div class="cs-st-field">
          <label class="cs-st-field-label" for="cs-st-decrypt-key">Your private key</label>
          <div class="cs-st-key-row">
            <input id="cs-st-decrypt-key" class="cs-apikeys-input cs-st-decrypt-key" type="password" data-role="stDecryptKeyInput" placeholder="AGE-SECRET-KEY-1…" autocomplete="off" spellcheck="false" autocapitalize="off">
            <button class="cs-btn is-small is-quiet" type="button" data-role="stDecryptReveal">Show</button>
          </div>
          <p class="cs-st-dialog-note">Decrypted strictly in memory. Your key and text are never written to disk or logs, and are cleared when you close this dialog.</p>
        </div>
        <p class="cs-st-status" data-role="stDecryptStatus" role="status" aria-live="polite"></p>
        <div class="cs-st-output-wrap" data-role="stDecryptOutputWrap" hidden>
          <div class="cs-st-output-head">
            <span class="cs-st-field-label">Decrypted text (memory only)</span>
            <button class="cs-btn is-small" type="button" data-role="stDecryptCopy">${ICON.copy}<span>Copy</span></button>
          </div>
          <textarea class="cs-st-decrypt-output" data-role="stDecryptOutput" readonly rows="5" spellcheck="false"></textarea>
          <p class="cs-st-dialog-note" data-role="stDecryptCopyStatus" role="status" aria-live="polite"></p>
        </div>
        <div class="cs-st-dialog-foot">
          <button class="cs-btn" type="button" data-role="stDecryptCancel">Close</button>
          <button class="cs-btn is-primary" type="button" data-role="stDecryptSubmit" disabled>Decrypt</button>
        </div>
      `;

      const pickBtn = dialog.querySelector<HTMLButtonElement>('[data-role="stPickFileBtn"]');
      const pickedFileEl = dialog.querySelector<HTMLElement>('[data-role="stPickedFile"]');
      const keyInput = dialog.querySelector<HTMLInputElement>('[data-role="stDecryptKeyInput"]');
      const revealBtn = dialog.querySelector<HTMLButtonElement>('[data-role="stDecryptReveal"]');
      const statusEl = dialog.querySelector<HTMLElement>('[data-role="stDecryptStatus"]');
      const outputWrap = dialog.querySelector<HTMLElement>('[data-role="stDecryptOutputWrap"]');
      const outputArea = dialog.querySelector<HTMLTextAreaElement>('[data-role="stDecryptOutput"]');
      const copyBtn = dialog.querySelector<HTMLButtonElement>('[data-role="stDecryptCopy"]');
      const copyStatus = dialog.querySelector<HTMLElement>('[data-role="stDecryptCopyStatus"]');
      const submitBtn = dialog.querySelector<HTMLButtonElement>('[data-role="stDecryptSubmit"]');
      const cancelBtn = dialog.querySelector<HTMLButtonElement>('[data-role="stDecryptCancel"]');
      const closeBtn = dialog.querySelector<HTMLButtonElement>('[data-role="stDecryptClose"]');

      const setDecryptStatus = (text, kind = '') => {
        statusEl.textContent = text;
        statusEl.className = `cs-st-status${kind ? ` is-${kind}` : ''}`;
      };
      const syncSubmit = () => {
        submitBtn.disabled = busy || !activeToken || !keyInput.value.trim();
      };

      const onKeyDown = (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          clearSecureDialogs();
        }
      };

      const close = () => {
        const tokenToClear = activeToken;
        activeToken = '';
        activePlaintext = '';
        keyInput.value = '';
        outputArea.value = '';
        outputWrap.hidden = true;
        document.removeEventListener('keydown', onKeyDown, true);
        backdrop.remove();
        if (tokenToClear) vscode.postMessage({ type: 'secureDecryptClose', token: tokenToClear });
      };

      pickBtn.addEventListener('click', () => {
        if (busy) return;
        setDecryptStatus('');
        vscode.postMessage({ type: 'secureDecryptPickFile', requestId: 'st-pick' });
      });
      keyInput.addEventListener('input', () => {
        setDecryptStatus('');
        syncSubmit();
      });
      keyInput.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && !submitBtn.disabled) {
          event.preventDefault();
          submitBtn.click();
        }
      });
      revealBtn.addEventListener('click', () => {
        const masked = keyInput.type === 'password';
        keyInput.type = masked ? 'text' : 'password';
        revealBtn.textContent = masked ? 'Hide' : 'Show';
      });
      submitBtn.addEventListener('click', () => {
        if (busy || !activeToken || !keyInput.value.trim()) return;
        busy = true;
        syncSubmit();
        setDecryptStatus('Decrypting in memory\u2026');
        outputWrap.hidden = true;
        outputArea.value = '';
        activePlaintext = '';
        vscode.postMessage({
          type: 'secureDecryptRun',
          requestId: 'st-decrypt',
          token: activeToken,
          secretKey: keyInput.value.trim(),
        });
      });
      copyBtn.addEventListener('click', async () => {
        const ok = await copySecretWithAutoClear(activePlaintext, copyStatus);
        if (ok) {
          copyBtn.innerHTML = `${ICON.check}<span>Copied</span>`;
          setTimeout(() => {
            if (copyBtn.isConnected) copyBtn.innerHTML = `${ICON.copy}<span>Copy</span>`;
          }, 1600);
        }
      });
      cancelBtn.addEventListener('click', () => clearSecureDialogs());
      closeBtn.addEventListener('click', () => clearSecureDialogs());
      backdrop.addEventListener('mousedown', (event) => {
        if (event.target === backdrop) clearSecureDialogs();
      });
      document.addEventListener('keydown', onKeyDown, true);

      backdrop.append(dialog);
      (settingsModal || document.body).append(backdrop);
      pickBtn.focus({ preventScroll: true });

      stActiveDialog = {
        kind: 'decrypt',
        close,
        onFilePicked: (msg) => {
          if (msg?.cancelled) return;
          if (!msg?.ok) {
            setDecryptStatus(msg?.error || 'Could not read that .age file.', 'error');
            return;
          }
          activeToken = String(msg.token || '');
          pickedFileEl.textContent = msg.fileName || 'Selected .age file';
          pickedFileEl.classList.add('is-picked');
          outputWrap.hidden = true;
          outputArea.value = '';
          activePlaintext = '';
          setDecryptStatus('');
          syncSubmit();
          keyInput.focus({ preventScroll: true });
        },
        onDecryptResult: (msg) => {
          busy = false;
          syncSubmit();
          if (!msg?.ok) {
            outputWrap.hidden = true;
            outputArea.value = '';
            activePlaintext = '';
            setDecryptStatus(msg?.error || 'Could not decrypt this file.', 'error');
            return;
          }
          activePlaintext = String(msg.plaintext ?? '');
          outputArea.value = activePlaintext;
          outputWrap.hidden = false;
          setDecryptStatus('Decrypted in memory.', 'ok');
          copyBtn.focus({ preventScroll: true });
        },
      };
    }

    stCreateKeyBtn?.addEventListener('click', () => {
      stCreateKeyBtn.disabled = true;
      vscode.postMessage({ type: 'secureKeygen', requestId: 'st-keygen' });
    });
    stOpenFileBtn?.addEventListener('click', () => {
      openStDecryptDialog();
    });

    const secureRecipientsList = (msg) => {
      stRecipients = Array.isArray(msg?.recipients) ? msg.recipients : [];
      deferPaneRender('safety', 'stRecipients', renderStRecipients);
      if (msg?.requestId === 'st-add') {
        stAddBusy = false;
        stAddName.value = '';
        stAddKey.value = '';
        stAddBtn.disabled = true;
        setStAddStatus(msg.added ? `Saved recipient "${msg.added.name}".` : 'Saved recipient.', 'ok');
      } else if (msg?.requestId === 'st-keygen-save' && stActiveDialog?.kind === 'keygen') {
        stActiveDialog.onSaved();
        setStAddStatus(msg.added ? `Saved public key as "${msg.added.name}".` : 'Saved public key.', 'ok');
      }
    };
    const secureRecipientsError = (msg) => {
      if (msg?.requestId === 'st-keygen-save' && stActiveDialog?.kind === 'keygen') {
        stActiveDialog.onError(msg.error);
        return;
      }
      stAddBusy = false;
      validateStAddForm();
      setStAddStatus(msg?.error || 'Could not update recipients.', 'error');
    };
    const secureKeygenResult = (msg) => {
      if (stCreateKeyBtn) stCreateKeyBtn.disabled = false;
      if (!msg?.ok || !msg.recipient || !msg.secretKey) {
        setStAddStatus(msg?.error || 'Could not generate a key pair.', 'error');
        return;
      }
      openStKeypairDialog({ recipient: msg.recipient, secretKey: msg.secretKey, suggestedName: msg.suggestedName || 'Me' });
    };
    const secureDecryptFilePicked = (msg) => {
      if (stActiveDialog?.kind === 'decrypt') stActiveDialog.onFilePicked(msg);
    };
    const secureDecryptResult = (msg) => {
      if (stActiveDialog?.kind === 'decrypt') stActiveDialog.onDecryptResult(msg);
    };
    deferPaneRender('safety', 'stRecipients', renderStRecipients);

    // --- Secret Drop (SECRET-01): OS keychain vault metadata & audit log (never values) ---
    let sdSecrets = [];
    let sdAudit = [];
    const sdAddBtn = $('sdAddBtn');
    const sdCountEl = $('sdSecretCount');
    const sdListEl = $('sdSecretsList');
    const sdStatusEl = $('sdStatus');
    const sdAuditCountEl = $('sdAuditCount');
    const sdAuditListEl = $('sdAuditList');

    const setSdStatus = (text, kind = '') => {
      if (!sdStatusEl) return;
      sdStatusEl.textContent = text;
      sdStatusEl.className = `cs-sd-status${kind ? ` is-${kind}` : ''}`;
    };

    const formatSdRelativeTime = (ts) => {
      const n = Number(ts);
      if (!Number.isFinite(n) || n <= 0) return 'Never used';
      const diffSec = Math.max(0, Math.floor((Date.now() - n) / 1000));
      if (diffSec < 60) return 'just now';
      if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
      if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
      const d = new Date(n);
      return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    };

    const formatSdTimestamp = (ts) => {
      const n = Number(ts);
      if (!Number.isFinite(n) || n <= 0) return '';
      const d = new Date(n);
      return window.chatTime.clockTime(d, { month: 'short', day: 'numeric' });
    };

    const renderSdSecrets = () => {
      if (!sdListEl) return;
      sdListEl.textContent = '';
      if (sdCountEl) {
        sdCountEl.textContent = sdSecrets.length ? `${sdSecrets.length} stored` : '';
      }
      if (!sdSecrets.length) {
        const empty = document.createElement('p');
        empty.className = 'cs-sd-empty';
        empty.textContent = 'No secrets stored yet. Click Add secret… or use + → Secret Drop… in the composer.';
        sdListEl.append(empty);
        return;
      }
      for (const item of sdSecrets) {
        const row = document.createElement('div');
        row.className = 'cs-sd-item';
        row.setAttribute('role', 'listitem');
        row.dataset.secretName = item.name;

        const meta = document.createElement('div');
        meta.className = 'cs-sd-item-meta';

        const top = document.createElement('div');
        top.className = 'cs-sd-item-top';
        const nameEl = document.createElement('code');
        nameEl.className = 'cs-sd-item-name';
        nameEl.textContent = item.name;
        top.append(nameEl);
        if (item.description) {
          const descEl = document.createElement('span');
          descEl.className = 'cs-sd-item-desc';
          descEl.textContent = item.description;
          top.append(descEl);
        }

        const sub = document.createElement('span');
        sub.className = 'cs-sd-item-sub';
        const count = Number(item.useCount) || 0;
        const countLabel = count === 1 ? 'Used 1 time' : `Used ${count} times`;
        const lastLabel = item.lastUsedAt ? `Last used ${formatSdRelativeTime(item.lastUsedAt)}` : 'Never used';
        sub.textContent = count > 0 ? `${countLabel} · ${lastLabel}` : lastLabel;

        meta.append(top, sub);

        const actions = document.createElement('div');
        actions.className = 'cs-sd-item-actions';

        const revokeBtn = document.createElement('button');
        revokeBtn.type = 'button';
        revokeBtn.className = 'cs-btn is-small is-danger cs-sd-revoke';
        revokeBtn.dataset.role = 'sdRevokeBtn';
        revokeBtn.dataset.name = item.name;
        revokeBtn.textContent = 'Revoke';
        revokeBtn.title = `Revoke ${item.name} from OS keychain`;
        revokeBtn.addEventListener('click', () => {
          revokeBtn.disabled = true;
          setSdStatus('', '');
          vscode.postMessage({ type: 'secretDropRevoke', name: item.name, requestId: 'sd-revoke' });
        });

        actions.append(revokeBtn);
        row.append(meta, actions);
        sdListEl.append(row);
      }
    };

    const renderSdAudit = () => {
      if (!sdAuditListEl) return;
      sdAuditListEl.textContent = '';
      if (sdAuditCountEl) {
        sdAuditCountEl.textContent = sdAudit.length ? `${sdAudit.length} recent` : 'No events';
      }
      if (!sdAudit.length) {
        const empty = document.createElement('p');
        empty.className = 'cs-sd-empty';
        empty.textContent = 'No Secret Drop activity recorded yet.';
        sdAuditListEl.append(empty);
        return;
      }
      const newestFirst = [...sdAudit].reverse();
      for (const entry of newestFirst) {
        const row = document.createElement('div');
        row.className = 'cs-sd-audit-row';
        row.setAttribute('role', 'listitem');

        const badge = document.createElement('span');
        badge.className = `cs-sd-outcome is-${entry.outcome || 'error'}`;
        badge.textContent = entry.outcome || 'error';

        const body = document.createElement('div');
        body.className = 'cs-sd-audit-body';

        const head = document.createElement('div');
        head.className = 'cs-sd-audit-head';
        const nameEl = document.createElement('code');
        nameEl.className = 'cs-sd-audit-name';
        nameEl.textContent = entry.name || '';
        head.append(nameEl);
        if (entry.outcome === 'approved' && typeof entry.exitCode === 'number') {
          const exitEl = document.createElement('span');
          exitEl.className = 'cs-sd-audit-exit';
          exitEl.textContent = `exit ${entry.exitCode}`;
          head.append(exitEl);
        }
        const timeEl = document.createElement('span');
        timeEl.className = 'cs-sd-audit-time';
        timeEl.textContent = formatSdTimestamp(entry.at);
        head.append(timeEl);
        body.append(head);

        if (entry.command) {
          const cmdEl = document.createElement('code');
          cmdEl.className = 'cs-sd-audit-cmd';
          cmdEl.textContent = entry.command;
          cmdEl.title = entry.command;
          body.append(cmdEl);
        }

        row.append(badge, body);
        sdAuditListEl.append(row);
      }
    };

    sdAddBtn?.addEventListener('click', () => {
      setSdStatus('', '');
      vscode.postMessage({ type: 'openSecretDrop', fromSettings: true });
    });

    const modules = (msg) => {
      const group = (body.querySelector('[data-role="modulesGroup"]') || panes.map((pane) => pane.querySelector('[data-role="modulesGroup"]')).find(Boolean)) as HTMLElement | null;
      if (!group) return;
      group.hidden = !msg.modules?.length;
      (window as any).ClankerModules.settings(group.querySelector('[data-role="modulesList"]'), msg, (message) => vscode.postMessage(message));
    };
    const secretDropState = (msg) => {
      sdSecrets = Array.isArray(msg?.secrets) ? msg.secrets : [];
      sdAudit = Array.isArray(msg?.audit) ? msg.audit : [];
      renderSdSecrets();
      renderSdAudit();
      if (msg?.revokedName) {
        setSdStatus(`Revoked "${msg.revokedName}" from Secret Drop.`, 'ok');
      }
    };
    const secretDropError = (msg) => {
      renderSdSecrets();
      setSdStatus(msg?.error || 'Could not update Secret Drop.', 'error');
    };
    deferPaneRender('safety', 'sdSecrets', renderSdSecrets);
    deferPaneRender('safety', 'sdAudit', renderSdAudit);

    // Detach all inactive .cs-pane elements from the staging tree so cold open only attaches the
    // single active pane into `body`; visited panes stay attached with `hidden = true` after first visit.
    for (const pane of panes) {
      pane.hidden = true;
      pane.remove();
    }
    // Keep global search outside the scrolling pages, beside the dialog title.
    settingsModal?.querySelector('.fs-modal-close')?.before($('settingsSearchBox'));
    body.replaceChildren(...stage.childNodes);
    showTab(initialTab || 'accounts');
    const hotkeyConflicts = (msg) => { hotkeyConflictsState = msg; renderVoice(); };
    const hotkeyProbeHit = (hit) => {
      if (!probeState) return;
      const prev = probeState.hits.get(hit.source) || { down: false, up: false };
      if (hit.phase === 'down') prev.down = true;
      if (hit.phase === 'up') prev.up = true;
      probeState.hits.set(hit.source, prev);
      renderProbeUi();
    };
    const hotkeyProbeEnded = (msg) => {
      if (!probeState) return;
      if (probeState.timer) { clearInterval(probeState.timer); probeState.timer = null; }
      probeState.active = false;
      if (msg?.error) probeState.error = msg.error;
      renderProbeUi();
    };
    return { modules, typingPrefs, fleet, resets, quotas, cliStatus, cliConnections, colab: renderColab, geminiApiKeyError, geminiApiKeyRefreshed, showTab, syncSidebarControls, voice, hotkeyConflicts, hotkeyProbeHit, hotkeyProbeEnded, micDevices, micTestState, micTestChunk, stopMicTest, projectIcons, postTurnSettings, focusPostTurn, remoteGateway, remoteNodes, acpAgents, acpProbeResult, skills, skillEntry, openSkill, skillImportResult, prefillSharedSkill, skillIconGenerated, focusSkills, videoPresets, videoHarnessDocResult, videoRoutineInstalled, voiceDictionary, groqResult, customProviderResult, customProviderDiscovered, settingsFileResult, repairResult, routingResult, apiValue, usageHistory, secureRecipientsList, secureRecipientsError, secureKeygenResult, secureDecryptFilePicked, secureDecryptResult, clearSecureDialogs, secretDropState, secretDropError, policyHook: renderPolicyHook,
      localDecision(payload) {
        if (!payload) return;
        renderDecisionEngine({
          ...(payload.decisionBackend !== undefined ? { decisionBackend: payload.decisionBackend } : {}),
          ...(payload.localDecision !== undefined ? { localDecision: payload.localDecision } : {}),
        });
      },
      localTextModelResult({ model, error }) {
        localModelPending = false;
        if (!error) {
          activeLocalModel = model || '';
          localSelect.value = activeLocalModel;
          $('localModelsLabel').textContent = activeLocalModel ? `${activeLocalModel} · Local text active` : 'Use Ollama for text and Whisper for dictation';
        }
        renderLocalActions();
        setStatus(localStatus, error || (model ? 'Ollama model ready for text.' : 'Hosted text enabled.'), error ? 'error' : 'ok');
      },
      mountAuxiliaryModels(container) {
        if (container) {
          if (apiGroup.parentNode !== container) container.append(apiGroup);
          for (const card of apiProviders.querySelectorAll('details')) card.open = false;
        }
        else if (apiHome.nextSibling !== apiGroup) apiHome.after(apiGroup);
      },
      mountModelPicker(container) {
        if (container) {
          if (modelPickerCard.parentNode !== container) container.append(modelPickerCard);
          vscode.postMessage({ type: 'requestCliStatus' });
          if (!status.fetched.length && !status.modelsBusy) vscode.postMessage({ type: 'refreshModels' });
        } else if (modelPickerHome.nextSibling !== modelPickerCard) {
          modelPickerHome.after(modelPickerCard);
        }
      },
      chatCost: usd => { $('apiValueChat').textContent = `Current chat ≈ ${window.apiValue.formatUsd(usd)}`; },
    };
  };
})();
