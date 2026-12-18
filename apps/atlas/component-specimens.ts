export type ComponentSpecimen = {
  id: string; title: string; when: string; state: string; selector: string;
  click?: string; width?: number; height?: number; viewportHeight?: number;
};
export type ComponentGroup = { id: string; title: string; items: ComponentSpecimen[] };

// References into the running production webview, never markup or class-name replicas.
// A fixture owns the example data; its selector identifies the surface being reviewed.
const item = (id: string, title: string, when: string, state: string, selector: string,
  options: Pick<ComponentSpecimen, 'click' | 'width' | 'height' | 'viewportHeight'> = {}): ComponentSpecimen =>
  ({ id, title, when, state, selector, ...options });
const recovery = (id: string, title: string, when: string, selector = '.setup-card.is-upstream') =>
  item(id, title, when, 'catalog-recovery-' + id, selector);
const tool = (id: string, title: string, when: string) =>
  item('tool-' + id, title, when, 'catalog-execution', '[data-tool-id="atlas-tool-' + id + '"]');
const block = (id: string, title: string, when: string, state = 'genui') =>
  item('block-' + id, title, when, state, '.cui-type-' + id);
const chart = (id: string, title: string, when: string) =>
  item('chart-' + id, title, when, 'catalog-blocks', '.cui-variant-' + id);
const task = (id: string, title: string, when: string) =>
  item('dot-' + id, title, when, 'catalog-people', '[data-msg-id="atlas-task-' + id + '"] .pp-job-card', { width: 690 });
const note = (id: string, title: string, when: string, selector: string) =>
  item(id, title, when, 'catalog-notices', selector);
const decision = (id: string, title: string, when: string) =>
  item(id, title, when, 'catalog-decisions', '[data-action-id="atlas-' + id + '"]');

export const COMPONENT_GROUPS: ComponentGroup[] = [
  { id: 'recovery', title: 'Errors and recovery', items: [
    item('quota-antigravity', 'Antigravity usage limit', 'The selected provider has exhausted its usage and supplied a reset time. Retry stays manual.', 'quota-antigravity', '.setup-card.is-upstream'),
    item('quota-details', 'Usage limit · error details', 'The same quota notice with its underlying provider message disclosed.', 'quota-antigravity', '.setup-card.is-upstream', { click: '.setup-paths summary' }),
    item('retry-countdown', 'Network retry · initial burst', 'A connection attempt failed. The host schedules another attempt and offers cancellation.', 'retry', '.setup-card.is-upstream'),
    recovery('poll', 'Network retry · polling', 'Initial retries have been exhausted. The host checks periodically.'),
    recovery('paused', 'Network retry · paused', 'The user cancelled automatic reconnection; Retry remains available.'),
    recovery('retrying', 'Network retry · now', 'The host has accepted a retry and is reconnecting.'),
    recovery('offline', 'Offline', 'The device reports no internet connection.', '.setup-card.is-offline'),
    recovery('restored', 'Back online', 'A network-available event arrives after an offline failure.', '.setup-card.is-back-online'),
    recovery('capacity', 'Model at capacity', 'The provider exists but cannot accept more work for this model.'),
    recovery('service', 'Provider unavailable', 'A temporary service failure is not classified as offline, quota, or verification.'),
    recovery('verify', 'Account verification', 'The provider requires verification before any prompt can proceed.', '.setup-card.is-verify'),
    recovery('missing', 'Agent binary missing', 'The requested CLI is missing from the checked locations.', '.setup-card[data-agent="codex"]'),
    recovery('located', 'Agent binary found', 'A subsequent location check found the CLI.', '.setup-card.resolved'),
    item('auth-hold', 'Sign-in expired', 'Authentication expired while a turn was waiting.', 'auth-hold', '.auth-hold'),
    recovery('budget', 'Per-key budget reached', 'A turn hit its configured spend cap; a backup key still has budget.', '.cap-hold'),
    recovery('provider-budget', 'Provider spending limit', 'The external provider rejected usage below the local cap.', '.cap-hold'),
    recovery('keys-exhausted', 'All keys at cap', 'There is no other API key with available budget.', '.cap-hold'),
  ] },
  { id: 'decisions', title: 'Permissions and questions', items: [
    decision('approval-pending', 'Permission request', 'The provider asks before using a tool.'),
    decision('approval-allowed', 'Permission granted', 'A permission response allows the tool.'),
    decision('approval-denied', 'Permission denied', 'A permission response denies the tool.'),
    decision('question-one', 'Choose one answer', 'The provider needs one selection or a written answer.'),
    decision('question-many', 'Choose several answers', 'The provider permits multiple answers.'),
    decision('question-done', 'Answered question', 'A question has a saved answer and folds into a summary.'),
  ] },
  { id: 'messages', title: 'Messages and composition', items: [
    item('user-message', 'Sent message', 'A user prompt has been added to the conversation.', 'composer', '.msg-user'),
    item('assistant-message', 'Agent response', 'An agent returns body text in a turn.', 'composer', '.msg-assistant'),
    item('quoted-message', 'Quoted reply', 'The prompt references an earlier response.', 'composer', '.msg-user:has(blockquote)'),
    item('long-message', 'Long prompt', 'A multi-paragraph prompt folds behind the in-flow disclosure.', 'catalog-prose', '.msg-user:has(.msg-clamp-toggle)'),
    item('markdown-table', 'Markdown table', 'An agent returns a comparison in structured Markdown.', 'catalog-prose', '.msg-assistant table'),
    item('code-block', 'Code sample', 'A fenced code fragment is rendered inside an assistant message.', 'catalog-prose', '.msg-assistant pre'),
    item('composer-empty', 'Empty composer', 'An empty chat is ready for its first prompt.', 'empty', '.composer'),
    item('composer-draft', 'Composer with attachment', 'An in-progress draft includes a marked-up image and pinned controls.', 'composer', '.composer'),
    item('composer-attachment', 'Draft attachment', 'A captured artifact is attached before sending.', 'composer', '.composer-attachments .attachment-chip'),
    item('composer-menu', 'Tools and attachments menu', 'The user opens the composer tool menu.', 'composer', '#plusMenu', { click: '#attachBtn' }),
    item('transcript-search', 'Find in conversation', 'Text search has matches in the transcript.', 'find', '.chat-find:not([hidden])'),
    item('voice-listening', 'Voice recording', 'The microphone reports active input with reduced effects.', 'voice-reduced', '.voice-status[data-signal]'),
  ] },
  { id: 'execution', title: 'Tools, work and queue', items: [
    item('queued-turn', 'Queued prompt', 'The user submits more work while the active turn is running.', 'queue', '.turn-queue-item'),
    item('paused-queue', 'Paused queue', 'Several turns are waiting while the queue is paused.', 'queue', '.turn-queue-strip'),
    item('pending-turn', 'Thinking status', 'The routed model is working and has not completed this turn.', 'running', '#transcript .msg-pending'),
    item('running-tool', 'Command in progress', 'A command has started but no result has arrived.', 'running', '[data-tool-id="atlas-cmd"]'),
    tool('read', 'Read file', 'The tool returns file contents and line counts.'),
    tool('edit', 'Edit file', 'An edit operation finishes and the transcript retains its target.'),
    tool('search', 'Search results', 'A workspace search returns matches.'),
    tool('web', 'Web search', 'A provider returns a reference for a web search.'),
    tool('message', 'Message handoff', 'A tool reports delivery to another agent.'),
    tool('worktree', 'Worktree change', 'An agent enters an isolated checkout.'),
    tool('schedule', 'Scheduled action', 'An agent proposes a later task.'),
    tool('monitor', 'Task output', 'A background task reports progress.'),
    tool('stop', 'Stop task', 'A running task is stopped.'),
    tool('plan', 'Plan mode', 'A provider enters its planning mode.'),
    tool('other', 'Other tool', 'A provider calls a tool with no dedicated classification.'),
    tool('success', 'Command completed', 'The tool returned output without an error.'),
    tool('failure', 'Command failed', 'A command returns a failure and the renderer retains the diagnostic.'),
    item('steps-outline', 'Step checklist', 'An agent reports progress against the current plan.', 'detail-5', '.tool-card.tool-todo:has(.todo-steps)'),
    item('activity-summary', 'Work summary', 'Earlier tool activity folds into a compact summary.', 'detail-5', '.work-summary:not(.is-empty)'),
    item('activity-fold', 'Thinking disclosure', 'An agent has provided a visible reasoning summary.', 'detail-5', '.thought-fold'),
    item('agent-lanes', 'Parallel worktrees', 'A routine splits into independent lanes and shows their completion states.', 'routine', '.rtn-parallel-stage'),
    item('agent-panel', 'Agent activity panel', 'The thread contains active and completed child agents.', 'agents', '#agentsModal:not([hidden]) .fs-modal-sheet', { width: 740 }),
  ] },
  { id: 'notices', title: 'Transcript notices', items: [
    item('model-handoff', 'Model handoff', 'A change of model continues the same conversation.', 'catalog-handoff', '.model-handoff-divider'),
    item('billing-switch', 'Billing source switch', 'A turn changes from a subscription to API-key billing.', 'catalog-handoff', '.billing-switch-divider'),
    note('notice-memory', 'Memory limit', 'The host reports a memory limit while retaining the transcript.', '.chat-notice.is-memory'),
    note('notice-schedule', 'Scheduled continuation', 'A next prompt waits for the usage reset.', '.chat-notice.is-schedule'),
    note('notice-interrupt', 'Interrupted turn', 'The provider reports an interruption.', '.chat-notice.is-interrupted'),
    note('notice-reconnect', 'Reconnecting', 'A provider reports reconnection without starting another turn.', '.chat-notice.is-reconnecting'),
    note('notice-provider', 'Provider warning', 'A provider supplies an advisory that should remain visible.', '.chat-notice.is-provider-warning'),
    note('notice-queue-usage', 'Queued turn at limit', 'A queued prompt targets a provider without available usage.', '.queue-usage-warning'),
    note('notice-daemon', 'Background process stalled', 'The background process did not start the agent.', '.chat-notice.is-daemon-stalled'),
    note('notice-context', 'Context reset', 'A fresh context starts within the same conversation.', '.compact-divider'),
    note('notice-unsupported', 'Unrendered event', 'An incoming provider event does not match a known renderer.', '.unrendered-flag'),
  ] },
  { id: 'controls', title: 'Controls and settings', items: [
    item('button-primary', 'Primary action', 'An account row offers sign-in as its next action.', 'settings', '[data-role="providers"] .cs-btn.is-primary'),
    item('button-secondary', 'Secondary action', 'Account setup is available without overriding the main action.', 'settings', '[data-role="connectAllClis"]'),
    item('button-quiet', 'Quiet action', 'The user can recheck provider connections.', 'settings', '[data-role="checkCliConnections"]'),
    item('button-danger', 'Destructive action', 'Reset is distinguished from Repair in developer settings.', 'settings-developer', '[data-role="resetClanker"]'),
    item('switch', 'Preference switch', 'An optional developer diagnostic can be toggled.', 'settings-developer', '[data-role="flagUnrenderedEvents"]'),
    item('model-picker', 'Model picker', 'The composer names the currently selected model.', 'composer', '#modelPill'),
    item('skill-pin', 'Pinned skill', 'A frequently used skill is pinned in the composer.', 'composer', '.composer-skill'),
    item('schedule-toggle', 'Schedule', 'A prompt may be sent later instead of immediately.', 'composer', '#scheduleBtn'),
    item('detail-control', 'Detail level', 'The view exposes the current transcript information density.', 'detail-5', '#detailSlider'),
    item('send-control', 'Send prompt', 'A draft is ready to send.', 'composer', '#sendBtn'),
    item('voice-control', 'Microphone', 'Voice input can be started from the composer.', 'composer', '#micBtn'),
    item('apps-connected-row', 'Connected integration', 'A configured connector appears in the available apps.', 'apps', '.ah-card[data-open="github"]'),
    item('apps-discovery-row', 'Available integration', 'A catalog connector has not yet been connected.', 'apps', '.ah-card[data-open="linear"]'),
  ] },
  { id: 'media', title: 'Files and previews', items: [
    item('file-image', 'Image', 'A linked image is shown edge to edge in its native card.', 'catalog-image', '.chat-image-card.is-ready[data-path="out/after-preview.png"]', { width: 390 }),
    item('file-image-open', 'Image · expanded', 'The full image viewer shows the filename, navigation, markup, download and open controls.', 'catalog-image', '.image-lightbox.is-open:has(img[src^="data:image/png"])', {
      click: '.chat-image-card.is-ready[data-path="out/after-preview.png"] .chat-image-stage',
      width: 390,
      viewportHeight: 330,
    }),
    item('file-video', 'Video clip', 'The assistant links a clip; the embedded player shows its playback and timeline controls.', 'catalog-video', '.chat-media-card.is-ready[data-media-kind="video"][data-path="out/interface-demo.webm"]', { width: 560 }),
    item('file-pdf', 'PDF document', 'A linked PDF can render its page preview.', 'media', '.chat-media-card[data-path*="release-brief.pdf"]'),
    item('file-audio', 'Audio clip', 'The response includes an audio output with playback controls.', 'media', '.chat-media-card[data-path*="voiceover-intro.wav"]'),
    item('file-table', 'CSV table', 'A generated table opens an inline data preview.', 'media', '.chat-media-card[data-path*="benchmarks.csv"]'),
    item('file-cad', 'CAD model', 'A CAD artifact is attached to a design response.', 'radio', '.chat-media-card[data-path*="enclosure-rev2.step"]', { width: 600 }),
  ] },
  { id: 'people', title: 'People and Dot', items: [
    item('people-in', 'Incoming message', 'A person or paired agent sends a message.', 'people', '[data-msg-id="atlas-people-in"]', { width: 690 }),
    item('people-out', 'Outgoing message', 'A sent message carries delivery/read state.', 'people', '[data-msg-id="atlas-people-out"]', { width: 690 }),
    item('job-request', 'Request for approval', 'A paired agent requests permission for a bounded job.', 'people', '[data-msg-id="atlas-people-job"] .pp-job-card', { width: 690 }),
    task('queued', 'Queued Dot task', 'The task is staged for a paired agent.'),
    task('working', 'Active Dot task', 'The paired agent is working on the request.'),
    task('blocked', 'Blocked Dot task', 'A missing input prevents further work.'),
    task('ready', 'Patch ready for review', 'A result is available in a review worktree with checks and attachments.'),
    task('applied', 'Patch applied', 'The result was applied locally after approval.'),
    task('failed', 'Task failed', 'Execution ended without a usable result.'),
    task('cancelled', 'Task cancelled', 'The request was cancelled before completion.'),
  ] },
  { id: 'genui', title: 'Inline data and diagrams', items: [
    block('metric', 'Metric', 'A report highlights measurements or trends.'),
    block('chart', 'Bar chart', 'Quantities are compared by category.'),
    chart('hbar', 'Horizontal bars', 'Category labels need horizontal reading space.'),
    chart('line', 'Line chart', 'A sequence of samples shows change over time.'),
    chart('area', 'Area chart', 'The chart emphasizes magnitude across a sequence.'),
    chart('donut', 'Donut chart', 'The report compares contributions to a whole.'),
    chart('stacked', 'Stacked bars', 'Several series contribute to each category total.'),
    chart('waterfall', 'Waterfall', 'Sequential changes reconcile a starting and ending total.'),
    chart('dumbbell', 'Before and after', 'Two observations are paired for each category.'),
    block('calc', 'Calculator', 'Named inputs feed a reproducible expression.'),
    block('plot', 'Function plot', 'A function is evaluated over a bounded domain.'),
    block('compare', 'Comparison', 'Alternatives share the same list of features.'),
    block('map', 'Map', 'A report locates several points and a route.'),
    block('group', 'Tabbed group', 'Related inline blocks belong together under tabs.'),
    block('flowchart', 'Flowchart', 'A decision or workflow is expressed as connected steps.', 'catalog-blocks'),
    block('timeline', 'Timeline', 'A plan includes start and end points on a shared axis.', 'catalog-blocks'),
    block('diff', 'Diff', 'An agent explains a before-and-after text change.', 'catalog-blocks'),
    block('checklist', 'Checklist', 'A sequence of verifiable items is tracked inline.', 'catalog-blocks'),
    block('secure', 'Secure text transfer', 'The assistant offers a private entry surface. This specimen contains no secrets.', 'catalog-blocks'),
  ] },
];
