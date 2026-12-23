export type ComposerFeatureTuple = readonly [id: string, title: string, description: string];

declare global {
  interface Window {
    COMPOSER_FEATURES?: readonly ComposerFeatureTuple[];
  }
}

interface CompareStreamMessage {
  type: string;
  text: string;
}

const FEATURE_DESCRIPTIONS: Readonly<Record<string, string>> = {
  model: 'Choose an exact model and effort, or let Auto pick an eligible favorite for each turn.',
  perm: 'Open access modes for this model. Supported approvals appear in the paired chat.',
  plan: 'Toggle Plan Mode. Claude uses native plan permissions. Other CLIs use planning instructions.',
  schedule: 'Open the clock-time and usage-reset options for the current draft.',
  polish: 'Format the draft with the configured model. Review or undo the result in the composer.',
  mic: 'Start or finish dictation with the configured Groq or local transcriber.',
  files: 'Open the file picker. In Clanker, you can also paste or drop files.',
  extensions: 'Open provider configuration and Claude runtime, authentication and plugin tools.',
  manageSkills: 'Open Skills settings to pin favorites, choose icons or show skill names.',
  plus: 'Open the + menu. Pin actions and skills, then drag or use Alt+arrows to arrange either end.',
  draft: 'Focus the current draft. Unsent drafts are restored when you return to the chat.',
  skills: 'Open the + menu to choose skills. A named skill in this catalog attaches directly.',
  preview: 'Open the first attached file. Preview or markup tools depend on the file type.',
  quote: 'Start a reply to the latest message with an Answer action. Sent quotes jump back to the source.',
  queue: 'Open the queue to edit text, quotes, attachments or model, or change the order and timing.',
  stop: 'Interrupt the current turn and pause any pending prompts.',
  verify: 'Stage /verify to toggle Auto-Verify or specify a check for the model to run.',
  architect: 'Stage /architect and add a task to plan with one model and build with another.',
  review: 'Stage /review for ranked findings on a local Git diff.',
  hooks: 'Stage /hooks to inspect or configure editor PrePrompt and PostTurn hooks.',
  memory: 'Stage /memory to inspect or sync project rule files.',
  init: 'Stage /init to open or scaffold AGENTS.md.',
  agent: 'Stage /agent to select or create a chat profile.',
  tasks: 'Stage /tasks to find a shell command restarted in an editor terminal.',
  trust: 'Stage /trust to see or change trust for Clanker project command hooks.',
  loop: 'Stage /loop, then add an interval and prompt or enter stop.',
  undo: 'Stage /undo to review and restore changes from the last eligible turn.',
  'remote-control': 'Stage /remote-control for a Claude conversation.',
};

export function setupCompareComposer(): void {
  const list = document.getElementById('composerFeatures');
  const search = document.getElementById('composerFilter') as HTMLInputElement | null;
  const status = document.getElementById('composerConnection');
  const button = document.getElementById('composerConnect') as HTMLButtonElement | null;
  const feed = document.getElementById('composerFeed');
  const count = document.getElementById('composerCount');
  const code = document.getElementById('composerCode') as HTMLInputElement | null;
  if (!list || !search || !status || !button || !feed || !count || !code) return;

  const baseFeatures = (): readonly ComposerFeatureTuple[] => window.COMPOSER_FEATURES ?? [];
  let features: readonly ComposerFeatureTuple[] = baseFeatures();
  let incoming: ComposerFeatureTuple[] = [];
  let events: EventSource | null = null;
  let endpoint = '';
  let connected = false;

  const render = (): void => {
    const query = search.value.trim().toLowerCase();
    const rows = features
      .map(([id, title, description]): ComposerFeatureTuple => {
        const key = id.startsWith('cmd:') && description.startsWith('Clanker · ') ? title.slice(1) : id;
        return [id, title, FEATURE_DESCRIPTIONS[key] ?? description];
      })
      .filter((row) => row.join(' ').toLowerCase().includes(query));
    count.textContent = `${rows.length} features`;
    list.replaceChildren(
      ...rows.map(([id, title, description]) => {
        const row = document.createElement('button');
        row.type = 'button';
        row.dataset.feature = id;
        row.disabled = !connected;
        const name = document.createElement('strong');
        name.textContent = title;
        const detail = document.createElement('span');
        detail.textContent = description;
        row.append(name, detail);
        return row;
      }),
    );
  };

  const disconnect = (message: string): void => {
    events?.close();
    events = null;
    connected = false;
    features = baseFeatures();
    incoming = [];
    status.textContent = message;
    button.textContent = 'Connect chat';
    code.hidden = true;
    render();
  };

  button.onclick = () => {
    if (events) {
      disconnect('Disconnected');
      return;
    }
    if (location.hostname !== '127.0.0.1' && location.hostname !== 'localhost') {
      status.textContent = 'Live pairing requires the local Atlas server (npm run ui:atlas).';
      return;
    }
    const key = crypto.randomUUID().replaceAll('-', '');
    endpoint = '/compare-live/' + key;
    events = new EventSource(endpoint);
    feed.textContent = '';
    feed.hidden = true;
    button.textContent = 'Disconnect';
    events.addEventListener('ready', () => {
      status.textContent = 'In the editor, run “Clanker: Connect this chat to Atlas Compare” and paste this code.';
      code.value = (location.port || (location.protocol === 'https:' ? '443' : '80')) + '-' + key;
      code.hidden = false;
      code.select();
    });
    events.addEventListener('connected', () => {
      status.textContent = 'Connected · Loading controls from the paired chat';
      code.hidden = true;
    });
    events.onmessage = (event: MessageEvent<string>) => {
      const { type, text } = JSON.parse(event.data) as CompareStreamMessage;
      if (type === 'catalogStart') {
        incoming = [];
        return;
      }
      if (type === 'catalog') {
        incoming.push(...(JSON.parse(text) as ComposerFeatureTuple[]));
        return;
      }
      if (type === 'catalogEnd') {
        features = incoming;
        connected = true;
        status.textContent = 'Connected · Actions open in the paired Clanker chat';
        render();
        return;
      }
      feed.hidden = false;
      feed.textContent = ((feed.textContent ?? '') + (type === 'delta' ? text : '\n' + text + '\n')).slice(-60000);
      feed.scrollTop = feed.scrollHeight;
    };
    events.addEventListener('disconnected', () => disconnect('The chat disconnected.'));
    events.onerror = () => disconnect('Connection closed. Connect again to resume.');
  };

  list.onclick = async (event: MouseEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    const row = target?.closest<HTMLElement>('[data-feature]');
    if (!row?.dataset.feature || !connected) return;
    try {
      const response = await fetch(endpoint + '/action', {
        method: 'POST',
        headers: { 'X-Composer-Feature': encodeURIComponent(row.dataset.feature) },
      });
      if (!response.ok) throw new Error('Request failed');
    } catch {
      status.textContent = 'Could not open this control. Reconnect the chat and try again.';
    }
  };

  search.oninput = render;
  render();
}
