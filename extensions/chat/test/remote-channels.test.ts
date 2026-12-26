'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { manageChannels, slackAppPage, SLACK_APP } = require('../lib/remote-channels.ts');

/** A person who answers each question from a list, and a computer that remembers what it was asked. */
function setup(answers, { channels = [], fail = null } = {}) {
  const said = [], asked = [], calls = [], secret = [];
  const next = () => { assert.ok(answers.length, 'one more question than expected'); return answers.shift(); };
  const link = { async call(method, params) {
    assert.equal(method, 'clanker/hub.channels');
    calls.push(params);
    if (fail) throw fail;
    if (params.action === 'add') return { added: 'c1', channels: [{ id: 'c1', kind: params.kind, name: params.name, path: '/in/teams/c1' }], projects: [] };
    return { channels, projects: [{ project: 'p1', name: 'Shop' }] };
  } };
  const tools = {
    choose: async (items, title) => { asked.push(title); const want = next(); return items.find((item) => item.label.includes(want)); },
    input: async (title, _hint, { password = false } = {}) => { asked.push(title); if (password) secret.push(title); return next(); },
    tell: async (text, detail, ...choices) => { said.push(`${text}\n${detail}`); return choices[0]; },
    copy: async (text) => { said.push(`copied ${text}`); }, openPage: async (url) => { said.push(`page ${url}`); },
  };
  return { run: () => manageChannels(link, 'Home server', tools), said, asked, calls, secret, left: answers };
}

test('a Slack app is set up in one go and writes a test line', async () => {
  const world = setup(['take tasks and answer', 'xoxb-1', 'https://x.slack.com/archives/C1', '#web', 'Shop', 'Only that']);
  await world.run();
  assert.deepEqual(world.calls.at(-2), { action: 'add', kind: 'slack', name: '#web', token: 'xoxb-1', channel: 'https://x.slack.com/archives/C1', project: 'p1', answers: false });
  assert.deepEqual(world.calls.at(-1), { action: 'test', id: 'c1' });
  assert.deepEqual(world.secret, ['Bot token of the Slack app'], 'the token is not shown while it is typed');
  assert.ok(world.said.some((text) => text.startsWith('page https://api.slack.com/apps?new_app=1&manifest_json=')));
  assert.deepEqual(world.left, []);
});

test('the Slack app may read and write channels, and nothing else', () => {
  assert.deepEqual(SLACK_APP.oauth_config.scopes, { bot: ['chat:write', 'channels:history', 'groups:history', 'users:read'] });
  assert.deepEqual(JSON.parse(new URL(slackAppPage()).searchParams.get('manifest_json')), SLACK_APP);
});

test('stopping half-way sets nothing up', async () => {
  for (const answers of [['take tasks and answer', undefined], ['take tasks and answer', 'xoxb-1', ''], ['Slack: only tell', 'https://hooks.slack.com/x', 'nothing fits']]) {
    const world = setup([...answers]);
    await world.run();
    assert.equal(world.calls.some((call) => call.action === 'add'), false);
  }
});

test('Teams gives its token after it knows the address', async () => {
  const world = setup(['Teams: take tasks', 'Web team', 'No project', 'c2VjcmV0']);
  await world.run();
  assert.deepEqual(world.calls.slice(-2), [{ action: 'add', kind: 'teams', name: 'Web team', project: '' }, { action: 'change', id: 'c1', key: 'c2VjcmV0' }]);
  assert.ok(world.said.some((text) => text.includes('no https address yet') && text.includes('/in/')));
});

test('a channel can be changed and removed, and a problem is said in words', async () => {
  const channels = [{ id: 'c7', kind: 'slack', name: '#web', posts: true, reads: true, answers: false, projectName: 'Shop', problem: 'Slack does not accept the token any more.' }];
  let world = setup(['#web', 'Show answers'], { channels });
  await world.run();
  assert.deepEqual(world.calls.at(-1), { action: 'change', id: 'c7', answers: true });
  world = setup(['#web', 'Remove'], { channels });
  await world.run();
  assert.deepEqual(world.calls.at(-1), { action: 'remove', id: 'c7' });
  world = setup([], { fail: Object.assign(new Error('unknown method'), { code: 'UNKNOWN_METHOD' }) });
  await world.run();
  assert.match(world.said[0], /too old/);
});
