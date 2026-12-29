'use strict';

// The rules that keep people's provider accounts safe (docs/plans/multi-machine.md). What a rule needs at run time is tested
// where it happens; this file catches new code that would quietly break one.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../../..');
const SIGN_IN = /auth\.json|\.credentials\.json|oauth[-_]token|oauth_creds|(?:access|refresh|id)_token|OAUTH_TOKEN|['"]auth['"],\s*['"]token['"]/i;

function files(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) { if (!/node_modules|vendor|target|^out$|^dist$/.test(entry.name)) files(rel, out); }
    else if (/\.(ts|mts|rs)$/.test(entry.name)) out.push(rel);
  }
  return out;
}
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf8');
const code = (rel: string): string => read(rel).split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n');

test('only known places touch a sign-in of a provider tool, and none of them sends it anywhere', () => {
  // Each one reads on this computer what the tool itself wrote here. A new entry needs a reason that keeps rules 1 and 2.
  const known: Record<string, string> = {
    'extensions/chat/lib/account-identity.ts': 'shows which account is signed in',
    'extensions/chat/lib/billing-mode.ts': 'tells a subscription from an API key',
    'extensions/chat/lib/clanker-agent.ts': 'checks whether the default home is signed in',
    'extensions/chat/lib/colab-accounts.ts': 'manages local per-account Google Colab ADC credentials for modules/colab',
    'extensions/chat/lib/copilot-usage.ts': 'asks the official gh tool for GitHub usage',
    'extensions/chat/lib/gemini-accounts.ts': "links a second home's own sign-in to the name agy expects",
    'extensions/chat/lib/github-refs.ts': 'loads images of private GitHub repositories',
    'extensions/chat/lib/provider-catalog.ts': 'lists what OpenCode is connected to',
    'extensions/chat/lib/providers/codex.ts': 'shows the name of the plan',
    'extensions/chat/lib/providers/gemini.ts': 'signs out',
  };
  const found = ['extensions/chat/extension.ts', ...files('extensions/chat/lib')].filter((rel) => SIGN_IN.test(code(rel)));
  assert.deepEqual(found.sort(), Object.keys(known).sort());
});

test('what talks to other computers knows no sign-in at all', () => {
  const remote = [...files('extensions/chat/lib').filter((rel) => /\/(remote-|cloud-place)/.test(rel)),
    ...files('core/clankerd/src').filter((rel) => /\/(hub_|remote|cloud|code_sync|node|sign_in|link)/.test(rel)), ...files('apps/hub-web')];
  assert.ok(remote.length > 12, remote.join(', '));
  assert.deepEqual(remote.filter((rel) => SIGN_IN.test(code(rel))), []);
});

test('only a click changes the account of a provider', () => {
  // `use` and `next` change it. Nothing that reacts to a limit may call them.
  const manager = code('extensions/chat/lib/provider-accounts.ts');
  assert.match(manager, /op === 'use'\) await this\.use\(id\)/);
  const callers = ['extensions/chat/extension.ts', ...files('extensions/chat/lib')].filter((rel) => rel !== 'extensions/chat/lib/provider-accounts.ts'
    && /(?:[aA]ccounts?|manager)(?:\([^)]*\))?\.(?:use|next)\(/.test(code(rel)));
  assert.deepEqual(callers, []);
});
