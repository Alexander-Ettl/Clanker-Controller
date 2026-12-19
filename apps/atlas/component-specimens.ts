export type ComponentSpecimen = {
  callSign: string; id: string; title: string; when: string; state: string; selector: string;
  click?: string; width?: number; height?: number; viewportHeight?: number;
};
export type ComponentGroup = { id: string; title: string; items: ComponentSpecimen[] };

// References into the running production webview, never markup or class-name replicas.
// A fixture owns the example data; its selector identifies the surface being reviewed.
const item = (callSign: string, id: string, title: string, when: string, state: string, selector: string,
  options: Pick<ComponentSpecimen, 'click' | 'width' | 'height' | 'viewportHeight'> = {}): ComponentSpecimen =>
  ({ callSign, id, title, when, state, selector, ...options });
const recovery = (callSign: string, id: string, title: string, when: string, selector = '.setup-card.is-upstream') =>
  item(callSign, id, title, when, 'catalog-recovery-' + id, selector);
const tool = (callSign: string, id: string, title: string, when: string) =>
  item(callSign, 'tool-' + id, title, when, 'catalog-execution', '[data-tool-id="atlas-tool-' + id + '"]');
const block = (callSign: string, id: string, title: string, when: string, state = 'genui') =>
  item(callSign, 'block-' + id, title, when, state, '.cui-type-' + id);
const chart = (callSign: string, id: string, title: string, when: string) =>
  item(callSign, 'chart-' + id, title, when, 'catalog-blocks', '.cui-variant-' + id);
const task = (callSign: string, id: string, title: string, when: string) =>
  item(callSign, 'dot-' + id, title, when, 'catalog-people', '[data-msg-id="atlas-task-' + id + '"] .pp-job-card', { width: 690 });
const note = (callSign: string, id: string, title: string, when: string, selector: string) =>
  item(callSign, id, title, when, 'catalog-notices', selector);
const decision = (callSign: string, id: string, title: string, when: string) =>
  item(callSign, id, title, when, 'catalog-decisions', '[data-action-id="atlas-' + id + '"]');

// Call signs are permanent references in dictated reviews. Keep them with their IDs when moving cards.
export const COMPONENT_GROUPS: ComponentGroup[] = [
  { id: 'recovery', title: 'Errors and recovery', items: [
    item('Alpha 1', 'quota-antigravity', 'Antigravity usage limit', 'The selected provider has exhausted its usage and supplied a reset time. Retry stays manual.', 'quota-antigravity', '.setup-card.is-upstream'),
    item('Alpha 2', 'quota-details', 'Usage limit · error details', 'The same quota notice with its underlying provider message disclosed.', 'quota-antigravity', '.setup-card.is-upstream', { click: '.setup-paths summary' }),
    item('Alpha 3', 'retry-countdown', 'Network retry · initial burst', 'A connection attempt failed. The host schedules another attempt and offers cancellation.', 'retry', '.setup-card.is-upstream'),
    recovery('Alpha 4', 'poll', 'Network retry · polling', 'Initial retries have been exhausted. The host checks periodically.'),
    recovery('Alpha 5', 'paused', 'Network retry · paused', 'The user cancelled automatic reconnection; Retry remains available.'),
    recovery('Alpha 6', 'retrying', 'Network retry · now', 'The host has accepted a retry and is reconnecting.'),
    recovery('Alpha 7', 'offline', 'Offline', 'The device reports no internet connection.', '.setup-card.is-offline'),
    recovery('Alpha 8', 'restored', 'Back online', 'A network-available event arrives after an offline failure.', '.setup-card.is-back-online'),
    recovery('Bravo 1', 'capacity', 'Model at capacity', 'The provider exists but cannot accept more work for this model.'),
    recovery('Bravo 2', 'service', 'Provider unavailable', 'A temporary service failure is not classified as offline, quota, or verification.'),
    recovery('Bravo 3', 'verify', 'Account verification', 'The provider requires verification before any prompt can proceed.', '.setup-card.is-verify'),
    recovery('Bravo 4', 'missing', 'Agent binary missing', 'The requested CLI is missing from the checked locations.', '.setup-card[data-agent="codex"]'),
    recovery('Bravo 5', 'located', 'Agent binary found', 'A subsequent location check found the CLI.', '.setup-card.resolved'),
    item('Bravo 6', 'auth-hold', 'Sign-in expired', 'Authentication expired while a turn was waiting.', 'auth-hold', '.auth-hold'),
    recovery('Bravo 7', 'budget', 'Per-key budget reached', 'A turn hit its configured spend cap; a backup key still has budget.', '.cap-hold'),
    recovery('Bravo 8', 'provider-budget', 'Provider spending limit', 'The external provider rejected usage below the local cap.', '.cap-hold'),
    recovery('Bravo 9', 'keys-exhausted', 'All keys at cap', 'There is no other API key with available budget.', '.cap-hold'),
  ] },
  { id: 'decisions', title: 'Permissions and questions', items: [
    decision('Charlie 1', 'approval-pending', 'Permission request', 'The provider asks before using a tool.'),
    decision('Charlie 2', 'approval-allowed', 'Permission granted', 'A permission response allows the tool.'),
    decision('Charlie 3', 'approval-denied', 'Permission denied', 'A permission response denies the tool.'),
    decision('Charlie 4', 'question-one', 'Choose one answer', 'The provider needs one selection or a written answer.'),
    decision('Charlie 5', 'question-many', 'Choose several answers', 'The provider permits multiple answers.'),
    decision('Charlie 6', 'question-done', 'Answered question', 'A question has a saved answer and folds into a summary.'),
  ] },
  { id: 'messages', title: 'Messages and composition', items: [
    item('Delta 1', 'user-message', 'Sent message', 'A user prompt has been added to the conversation.', 'composer', '.msg-user'),
    item('Delta 2', 'assistant-message', 'Agent response', 'An agent returns body text in a turn.', 'composer', '.msg-assistant'),
    item('Delta 3', 'quoted-message', 'Quoted reply', 'The prompt references an earlier response.', 'composer', '.msg-user:has(blockquote)'),
    item('Delta 4', 'long-message', 'Long prompt', 'A multi-paragraph prompt folds behind the in-flow disclosure.', 'catalog-prose', '.msg-user:has(.msg-clamp-toggle)'),
    item('Delta 5', 'markdown-table', 'Markdown table', 'An agent returns a comparison in structured Markdown.', 'catalog-prose', '.msg-assistant table'),
    item('Delta 6', 'code-block', 'Code sample', 'A fenced code fragment is rendered inside an assistant message.', 'catalog-prose', '.msg-assistant pre'),
    item('Echo 1', 'composer-empty', 'Empty composer', 'An empty chat is ready for its first prompt.', 'empty', '.composer'),
    item('Echo 2', 'composer-draft', 'Composer with attachment', 'An in-progress draft includes a marked-up image and pinned controls.', 'composer', '.composer'),
    item('Echo 3', 'composer-attachment', 'Draft attachment', 'A captured artifact is attached before sending.', 'composer', '.composer-attachments .attachment-chip'),
    item('Echo 4', 'composer-menu', 'Tools and attachments menu', 'The user opens the composer tool menu.', 'composer', '#plusMenu', { click: '#attachBtn' }),
    item('Echo 5', 'transcript-search', 'Find in conversation', 'Text search has matches in the transcript.', 'find', '.chat-find:not([hidden])'),
    item('Echo 6', 'voice-listening', 'Voice recording', 'The microphone reports active input with reduced effects.', 'voice-reduced', '.voice-status[data-signal]'),
  ] },
  { id: 'execution', title: 'Tools, work and queue', items: [
    item('Foxtrot 1', 'queued-turn', 'Queued prompt', 'The user submits more work while the active turn is running.', 'queue', '.turn-queue-item'),
    item('Foxtrot 2', 'paused-queue', 'Paused queue', 'Several turns are waiting while the queue is paused.', 'queue', '.turn-queue-strip'),
    item('Foxtrot 3', 'pending-turn', 'Thinking status', 'The routed model is working and has not completed this turn.', 'running', '#transcript .msg-pending'),
    item('Foxtrot 4', 'running-tool', 'Command in progress', 'A command has started but no result has arrived.', 'running', '[data-tool-id="atlas-cmd"]'),
    tool('Foxtrot 5', 'read', 'Read file', 'The tool returns file contents and line counts.'),
    tool('Foxtrot 6', 'edit', 'Edit file', 'An edit operation finishes and the transcript retains its target.'),
    tool('Foxtrot 7', 'search', 'Search results', 'A workspace search returns matches.'),
    tool('Foxtrot 8', 'web', 'Web search', 'A provider returns a reference for a web search.'),
    tool('Golf 1', 'message', 'Message handoff', 'A tool reports delivery to another agent.'),
    tool('Golf 2', 'worktree', 'Worktree change', 'An agent enters an isolated checkout.'),
    tool('Golf 3', 'schedule', 'Scheduled action', 'An agent proposes a later task.'),
    tool('Golf 4', 'monitor', 'Task output', 'A background task reports progress.'),
    tool('Golf 5', 'stop', 'Stop task', 'A running task is stopped.'),
    tool('Golf 6', 'plan', 'Plan mode', 'A provider enters its planning mode.'),
    tool('Golf 7', 'other', 'Other tool', 'A provider calls a tool with no dedicated classification.'),
    tool('Golf 8', 'success', 'Command completed', 'The tool returned output without an error.'),
    tool('Hotel 1', 'failure', 'Command failed', 'A command returns a failure and the renderer retains the diagnostic.'),
    item('Hotel 2', 'steps-outline', 'Step checklist', 'An agent reports progress against the current plan.', 'detail-5', '.tool-card.tool-todo:has(.todo-steps)'),
    item('Hotel 3', 'activity-summary', 'Work summary', 'Earlier tool activity folds into a compact summary.', 'detail-5', '.work-summary:not(.is-empty)'),
    item('Hotel 4', 'activity-fold', 'Thinking disclosure', 'An agent has provided a visible reasoning summary.', 'detail-5', '.thought-fold'),
    item('Hotel 5', 'agent-lanes', 'Parallel worktrees', 'A routine splits into independent lanes and shows their completion states.', 'routine', '.rtn-parallel-stage'),
    item('Hotel 6', 'agent-panel', 'Agent activity panel', 'The thread contains active and completed child agents.', 'agents', '#agentsModal:not([hidden]) .fs-modal-sheet', { width: 740 }),
  ] },
  { id: 'notices', title: 'Transcript notices', items: [
    item('India 1', 'model-handoff', 'Model handoff', 'A change of model continues the same conversation.', 'catalog-handoff', '.model-handoff-divider'),
    item('India 2', 'billing-switch', 'Billing source switch', 'A turn changes from a subscription to API-key billing.', 'catalog-handoff', '.billing-switch-divider'),
    note('India 3', 'notice-memory', 'Memory limit', 'The host reports a memory limit while retaining the transcript.', '.chat-notice.is-memory'),
    note('India 4', 'notice-schedule', 'Scheduled continuation', 'A next prompt waits for the usage reset.', '.chat-notice.is-schedule'),
    note('India 5', 'notice-interrupt', 'Interrupted turn', 'The provider reports an interruption.', '.chat-notice.is-interrupted'),
    note('India 6', 'notice-reconnect', 'Reconnecting', 'A provider reports reconnection without starting another turn.', '.chat-notice.is-reconnecting'),
    note('Juliet 1', 'notice-provider', 'Provider warning', 'A provider supplies an advisory that should remain visible.', '.chat-notice.is-provider-warning'),
    note('Juliet 2', 'notice-queue-usage', 'Queued turn at limit', 'A queued prompt targets a provider without available usage.', '.queue-usage-warning'),
    note('Juliet 3', 'notice-daemon', 'Background process stalled', 'The background process did not start the agent.', '.chat-notice.is-daemon-stalled'),
    note('Juliet 4', 'notice-context', 'Context reset', 'A fresh context starts within the same conversation.', '.compact-divider'),
    note('Juliet 5', 'notice-unsupported', 'Unrendered event', 'An incoming provider event does not match a known renderer.', '.unrendered-flag'),
  ] },
  { id: 'controls', title: 'Controls and settings', items: [
    item('Kilo 1', 'button-primary', 'Primary action', 'An account row offers sign-in as its next action.', 'settings', '[data-role="providers"] .cs-btn.is-primary'),
    item('Kilo 2', 'button-secondary', 'Secondary action', 'Account setup is available without overriding the main action.', 'settings', '[data-role="connectAllClis"]'),
    item('Kilo 3', 'button-quiet', 'Quiet action', 'The user can recheck provider connections.', 'settings', '[data-role="checkCliConnections"]'),
    item('Kilo 4', 'button-danger', 'Destructive action', 'Reset is distinguished from Repair in developer settings.', 'settings-developer', '[data-role="resetClanker"]'),
    item('Kilo 5', 'switch', 'Preference switch', 'An optional developer diagnostic can be toggled.', 'settings-developer', '[data-role="flagUnrenderedEvents"]'),
    item('Kilo 6', 'model-picker', 'Model picker', 'The composer names the currently selected model.', 'composer', '#modelPill'),
    item('Lima 1', 'skill-pin', 'Pinned skill', 'A frequently used skill is pinned in the composer.', 'composer', '.composer-skill'),
    item('Lima 2', 'schedule-toggle', 'Schedule', 'A prompt may be sent later instead of immediately.', 'composer', '#scheduleBtn'),
    item('Lima 3', 'detail-control', 'Detail level', 'The view exposes the current transcript information density.', 'detail-5', '#detailSlider'),
    item('Lima 4', 'send-control', 'Send prompt', 'A draft is ready to send.', 'composer', '#sendBtn'),
    item('Lima 5', 'voice-control', 'Microphone', 'Voice input can be started from the composer.', 'composer', '#micBtn'),
    item('Lima 6', 'apps-connected-row', 'Connected integration', 'A configured connector appears in the available apps.', 'apps', '.ah-card[data-open="github"]'),
    item('Lima 7', 'apps-discovery-row', 'Available integration', 'A catalog connector has not yet been connected.', 'apps', '.ah-card[data-open="linear"]'),
  ] },
  { id: 'media', title: 'Files and previews', items: [
    item('Mike 1', 'file-image', 'Image', 'A linked image is shown edge to edge in its native card.', 'catalog-image', '.chat-image-card.is-ready[data-path="out/after-preview.png"]', { width: 390 }),
    item('Mike 2', 'file-image-open', 'Image · expanded', 'The full image viewer shows the filename, navigation, markup, download and open controls.', 'catalog-image', '.image-lightbox.is-open:has(img[src^="data:image/png"])', {
      click: '.chat-image-card.is-ready[data-path="out/after-preview.png"] .chat-image-stage',
      width: 390,
      viewportHeight: 330,
    }),
    item('Mike 3', 'file-video', 'Video clip', 'The assistant links a clip; the embedded player shows its playback and timeline controls.', 'catalog-video', '.chat-media-card.is-ready[data-media-kind="video"][data-path="out/interface-demo.webm"]', { width: 560 }),
    item('Mike 4', 'file-pdf', 'PDF document', 'A linked PDF can render its page preview.', 'media', '.chat-media-card[data-path*="release-brief.pdf"]'),
    item('Mike 5', 'file-audio', 'Audio clip', 'The response includes an audio output with playback controls.', 'media', '.chat-media-card[data-path*="voiceover-intro.wav"]'),
    item('Mike 6', 'file-table', 'CSV table', 'A generated table opens an inline data preview.', 'media', '.chat-media-card[data-path*="benchmarks.csv"]'),
    item('Mike 7', 'file-cad', 'CAD model', 'A CAD artifact is attached to a design response.', 'radio', '.chat-media-card[data-path*="enclosure-rev2.step"]', { width: 600 }),
  ] },
  { id: 'people', title: 'People and Dot', items: [
    item('Oscar 1', 'people-in', 'Incoming message', 'A person or paired agent sends a message.', 'people', '[data-msg-id="atlas-people-in"]', { width: 690 }),
    item('Oscar 2', 'people-out', 'Outgoing message', 'A sent message carries delivery/read state.', 'people', '[data-msg-id="atlas-people-out"]', { width: 690 }),
    item('Oscar 3', 'job-request', 'Request for approval', 'A paired agent requests permission for a bounded job.', 'people', '[data-msg-id="atlas-people-job"] .pp-job-card', { width: 690 }),
    task('Oscar 4', 'queued', 'Queued Dot task', 'The task is staged for a paired agent.'),
    task('Papa 1', 'working', 'Active Dot task', 'The paired agent is working on the request.'),
    task('Papa 2', 'blocked', 'Blocked Dot task', 'A missing input prevents further work.'),
    task('Papa 3', 'ready', 'Patch ready for review', 'A result is available in a review worktree with checks and attachments.'),
    task('Papa 4', 'applied', 'Patch applied', 'The result was applied locally after approval.'),
    task('Papa 5', 'failed', 'Task failed', 'Execution ended without a usable result.'),
    task('Papa 6', 'cancelled', 'Task cancelled', 'The request was cancelled before completion.'),
  ] },
  { id: 'genui', title: 'Inline data and diagrams', items: [
    block('Romeo 1', 'metric', 'Metric', 'A report highlights measurements or trends.'),
    block('Romeo 2', 'chart', 'Bar chart', 'Quantities are compared by category.'),
    chart('Romeo 3', 'hbar', 'Horizontal bars', 'Category labels need horizontal reading space.'),
    chart('Romeo 4', 'line', 'Line chart', 'A sequence of samples shows change over time.'),
    chart('Romeo 5', 'area', 'Area chart', 'The chart emphasizes magnitude across a sequence.'),
    chart('Romeo 6', 'donut', 'Donut chart', 'The report compares contributions to a whole.'),
    chart('Romeo 7', 'stacked', 'Stacked bars', 'Several series contribute to each category total.'),
    chart('Romeo 8', 'waterfall', 'Waterfall', 'Sequential changes reconcile a starting and ending total.'),
    chart('Romeo 9', 'dumbbell', 'Before and after', 'Two observations are paired for each category.'),
    block('Sierra 1', 'calc', 'Calculator', 'Named inputs feed a reproducible expression.'),
    block('Sierra 2', 'plot', 'Function plot', 'A function is evaluated over a bounded domain.'),
    block('Sierra 3', 'compare', 'Comparison', 'Alternatives share the same list of features.'),
    block('Sierra 4', 'map', 'Map', 'A report locates several points and a route.'),
    block('Sierra 5', 'group', 'Tabbed group', 'Related inline blocks belong together under tabs.'),
    block('Tango 1', 'flowchart', 'Flowchart', 'A decision or workflow is expressed as connected steps.', 'catalog-blocks'),
    block('Tango 2', 'timeline', 'Timeline', 'A plan includes start and end points on a shared axis.', 'catalog-blocks'),
    block('Tango 3', 'diff', 'Diff', 'An agent explains a before-and-after text change.', 'catalog-blocks'),
    block('Tango 4', 'checklist', 'Checklist', 'A sequence of verifiable items is tracked inline.', 'catalog-blocks'),
    block('Tango 5', 'secure', 'Secure text transfer', 'The assistant offers a private entry surface. This specimen contains no secrets.', 'catalog-blocks'),
  ] },
];
