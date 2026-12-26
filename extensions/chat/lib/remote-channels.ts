'use strict';

// Setting up Slack and Teams for the chats of another computer, with the editor's own lists and input lines. The secrets
// go over the SSH link to that computer and are kept only there.

type Json = Record<string, any>;

interface Tools {
  choose(items: Json[], title: string, hint: string): Promise<Json | undefined>;
  input(title: string, hint: string, options?: { password?: boolean }): Promise<string | undefined>;
  tell(text: string, detail: string, ...choices: string[]): Promise<string | undefined>;
  copy(text: string): Promise<void>;
  openPage(url: string): Promise<void>;
}

/** An app of one's own workspace. It asks Slack itself, so it needs no address on the internet. */
const SLACK_APP = {
  display_information: { name: 'Clanker', description: 'Drafts tasks for your agents and tells when they are done' },
  features: { bot_user: { display_name: 'Clanker', always_online: false } },
  oauth_config: { scopes: { bot: ['chat:write', 'channels:history', 'groups:history', 'users:read'] } },
  settings: { org_deploy_enabled: false, socket_mode_enabled: false, token_rotation_enabled: false },
};
const slackAppPage = (): string => `https://api.slack.com/apps?new_app=1&manifest_json=${encodeURIComponent(JSON.stringify(SLACK_APP))}`;

const WAYS: Json[] = [
  { label: '$(add) Slack: take tasks and answer there', description: 'your own Slack app', way: 'slackApp', detail: 'Mention @Clanker in a channel. The task waits here as a draft until you send it.' },
  { label: '$(add) Slack: only tell me when a chat is done', description: 'a webhook', way: 'slackNews', detail: 'Also tells when a chat waits for your answer.' },
  { label: '$(add) Teams: only tell me when a chat is done', description: 'a workflow', way: 'teamsNews', detail: 'Also tells when a chat waits for your answer.' },
  { label: '$(add) Teams: take tasks', description: 'an outgoing webhook', way: 'teamsTasks', detail: 'Needs an https address under which Teams reaches that computer.' },
];

const about = (channel: Json): string => [
  channel.kind === 'slack' ? 'Slack' : 'Teams',
  channel.reads ? `takes tasks${channel.projectName ? ` for ${channel.projectName}` : ''}` : '',
  channel.posts ? (channel.all ? 'tells about every chat' : 'tells about its own chats') : '',
].filter(Boolean).join(' · ');

class Setup {
  link: any;
  label: string;
  tools: Tools;
  constructor(link: any, label: string, tools: Tools) { this.link = link; this.label = label; this.tools = tools; }

  ask(params: Json): Promise<Json> { return this.link.call('clanker/hub.channels', params); }

  async open(): Promise<void> {
    const { channels } = await this.ask({ action: 'status' });
    const picked = await this.tools.choose([
      ...channels.map((channel: Json) => ({ label: channel.name, description: about(channel), ...(channel.problem ? { detail: `$(warning) ${channel.problem}` } : {}), channel })),
      ...WAYS,
    ], `Slack and Teams on ${this.label}`, 'A task from a channel is a draft. Only you start it.');
    if (picked?.channel) await this.edit(picked.channel);
    else if (picked?.way) await (this as Json)[picked.way]();
  }

  /** The project that tasks are about. Undefined: the person stopped. */
  async project(projects: Json[]): Promise<string | undefined> {
    if (!projects.length) return '';
    const picked = await this.tools.choose([...projects.map((one) => ({ label: one.name || 'Project', project: one.project })), { label: 'No project', project: '', description: 'questions and texts' }], 'Which project are the tasks about?', 'Each task gets its own copy of it.');
    return picked?.project;
  }

  /** Says how much of an answer a channel gets to see. Undefined: the person stopped. */
  async answers(): Promise<boolean | undefined> {
    const picked = await this.tools.choose([
      { label: 'Only that a chat is done', answers: false },
      { label: 'Also what the agent answered', answers: true, description: 'everybody in the channel can read it' },
    ], 'What does the channel get to see?', 'The title of the chat is always shown.');
    return picked?.answers;
  }

  async tried(id: string): Promise<void> {
    await this.ask({ action: 'test', id });
    await this.tools.tell('Clanker wrote a line into the channel.', 'Everything is set up.');
  }

  async slackApp(): Promise<void> {
    const start = 'Open Slack';
    if (await this.tools.tell('Create a Slack app of your own. It takes about two minutes.', 'Slack opens with everything filled in.\n\n1. Choose your workspace and press Create.\n2. Press “Install to workspace”.\n3. Copy the token under “OAuth & Permissions”. It begins with xoxb-.\n4. In your channel, write /invite @Clanker.', start) !== start) return;
    await this.tools.openPage(slackAppPage());
    const token = await this.tools.input('Bot token of the Slack app', 'xoxb-…', { password: true });
    if (!token?.trim()) return;
    const channel = await this.tools.input('Link of the channel', 'In Slack: right-click the channel, Copy, Copy link');
    if (!channel?.trim()) return;
    const name = await this.tools.input('Name for this channel', '#web');
    if (name === undefined) return;
    const { projects } = await this.ask({ action: 'status' });
    const project = await this.project(projects);
    if (project === undefined) return;
    const answers = await this.answers();
    if (answers === undefined) return;
    const { added } = await this.ask({ action: 'add', kind: 'slack', name, token, channel, project, answers });
    await this.tried(added);
  }

  async news(kind: string, title: string, steps: string, hint: string, page: string): Promise<void> {
    const start = page ? 'Open the page' : 'Continue';
    if (await this.tools.tell(title, steps, start) !== start) return;
    if (page) await this.tools.openPage(page);
    const webhook = await this.tools.input('Address of the webhook', hint, { password: true });
    if (!webhook?.trim()) return;
    const answers = await this.answers();
    if (answers === undefined) return;
    const { added } = await this.ask({ action: 'add', kind, name: kind === 'slack' ? 'Slack news' : 'Teams news', webhook, all: true, answers });
    await this.tried(added);
  }

  slackNews(): Promise<void> {
    return this.news('slack', 'Slack gives a channel an address that Clanker writes to.', '1. Create an app “from scratch” and choose your workspace.\n2. Turn on “Incoming Webhooks” and add one for the channel you want, best your own.\n3. Copy its address.', 'https://hooks.slack.com/services/…', 'https://api.slack.com/apps?new_app=1');
  }

  teamsNews(): Promise<void> {
    return this.news('teams', 'A Teams workflow gives a channel or chat an address that Clanker writes to.', '1. In Teams, choose “…” next to the channel, then Workflows.\n2. Choose “Send webhook alerts to a channel” and save it.\n3. Copy the address it shows.', 'https://….powerplatform.com/…', '');
  }

  async teamsTasks(): Promise<void> {
    const { projects } = await this.ask({ action: 'status' });
    const name = (await this.tools.input('Name of the channel or team', 'Web team'))?.trim();
    if (!name) return;
    const project = await this.project(projects);
    if (project === undefined) return;
    const { added, channels } = await this.ask({ action: 'add', kind: 'teams', name, project });
    await this.teamsKey(channels.find((channel: Json) => channel.id === added));
  }

  async teamsKey(channel: Json): Promise<void> {
    const copy = 'Copy the address';
    const where = channel.address || `https://<your address>${channel.path}`;
    const more = channel.address ? '' : `\n\n${this.label} has no https address yet. Enter one under “Phone and browser”, for example of a Cloudflare tunnel. Only paths that begin with /in/ have to be reachable from the internet.`;
    if (await this.tools.tell('Create an outgoing webhook in Teams.', `1. In Teams, choose “…” next to the team, Manage team, Apps, “Create an outgoing webhook”.\n2. Name it Clanker and enter this as Callback URL:\n${where}\n3. Teams shows a security token once. Copy it.${more}`, copy) !== copy) return;
    await this.tools.copy(where);
    const key = await this.tools.input('Security token from Teams', 'Teams shows it after “Create”', { password: true });
    if (!key?.trim()) return;
    await this.ask({ action: 'change', id: channel.id, key });
    await this.tools.tell('Mention @Clanker in a channel of this team to try it.', 'The task then waits here as a draft.');
  }

  async edit(channel: Json): Promise<void> {
    const { id } = channel;
    const picked = await this.tools.choose([
      ...(channel.posts ? [{ label: 'Write a test line', act: 'test' }] : []),
      ...(channel.kind === 'teams' && channel.path && !channel.posts ? [{ label: channel.reads ? 'Show the address, or enter a new token' : 'Finish the setup', act: 'key' }] : []),
      ...(channel.reads ? [{ label: 'Choose the project', description: channel.projectName || 'none', act: 'project' }] : []),
      ...(channel.posts ? [{ label: channel.answers ? 'Stop showing answers in the channel' : 'Show answers in the channel', act: 'answers' }] : []),
      { label: 'Remove', act: 'remove', description: 'its secrets are deleted there; its chats stay' },
    ], channel.name, about(channel));
    if (picked?.act === 'test') await this.tried(id);
    else if (picked?.act === 'key') await this.teamsKey(channel);
    else if (picked?.act === 'answers') await this.ask({ action: 'change', id, answers: !channel.answers });
    else if (picked?.act === 'remove') await this.ask({ action: 'remove', id });
    else if (picked?.act === 'project') {
      const project = await this.project((await this.ask({ action: 'status' })).projects);
      if (project !== undefined) await this.ask({ action: 'change', id, project });
    }
  }
}

async function manageChannels(link: any, label: string, tools: Tools): Promise<void> {
  try { await new Setup(link, label, tools).open(); } catch (error) {
    const old = (error as Json)?.code === 'UNKNOWN_METHOD';
    await tools.tell(old ? `Clanker on ${label} is too old for this.` : 'This did not work.', old ? 'Update it there first, with the button in this list.' : String((error as Error)?.message || error).split('\n')[0]);
  }
}

module.exports = { manageChannels, slackAppPage, SLACK_APP };
