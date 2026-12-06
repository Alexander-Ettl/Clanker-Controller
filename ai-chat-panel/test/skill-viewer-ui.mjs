import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const require = createRequire(import.meta.url);
const { readSkillEntry } = require('../lib/skill-files.js');
const outDir = path.resolve('out/ui-review/skill-viewer');
fs.mkdirSync(outDir, { recursive: true });

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-skill-viewer-'));
const folder = path.join(tmp, 'brand-guidelines');
const flat = path.join(tmp, 'ponytail');
for (const dir of [path.join(folder, 'references'), path.join(folder, 'scripts'), path.join(folder, 'assets'), flat]) fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(folder, 'SKILL.md'), `---
name: brand-guidelines
description: Apply the brand's colors and type to any artifact.
---

# Brand guidelines

Use the **palette** below, and read \`references/colors.md\` first.

| Token | Value |
| --- | --- |
| ink | #111827 |
| accent | #7c3aed |

\`\`\`bash
python scripts/check_contrast.py --foreground ink --background accent
\`\`\`
`);
fs.writeFileSync(path.join(folder, 'references', 'colors.md'), '# Colors\n\nInk on paper.\n');
fs.writeFileSync(path.join(folder, 'references', 'typography-and-a-very-long-file-name-for-wrapping.md'), '# Type\n');
fs.writeFileSync(path.join(folder, 'scripts', 'check_contrast.py'), 'def ratio(a, b):\n    return (a + 0.05) / (b + 0.05)\n');
fs.writeFileSync(path.join(folder, 'assets', 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="26" fill="#7c3aed"/></svg>');
fs.writeFileSync(path.join(folder, 'assets', 'font.woff2'), Buffer.from([0, 1, 0, 2]));
fs.writeFileSync(path.join(flat, 'SKILL.md'), '---\nname: ponytail\n---\n# Ponytail\n\nSmallest change that works.\n');

const skills = [
  { name: 'brand-guidelines', description: "Apply the brand's colors and type to any artifact.", scope: 'global', origin: 'user', providers: ['claude'], calls: [], file: path.join(folder, 'SKILL.md'), favorite: false, iconSvg: '' },
  { name: 'ponytail', description: 'Lazy senior dev mode.', scope: 'global', origin: 'user', providers: ['claude'], calls: [], file: path.join(flat, 'SKILL.md'), favorite: false, iconSvg: '' },
];

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const [width, theme] of [[900, 'dark'], [420, 'light'], [320, 'dark']]) {
    const { page, problems } = await openChat(browser, { width, height: 900, theme });
    const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    // The page's outgoing readSkillEntry requests are answered by the real backend reader.
    await page.exposeFunction('readEntry', (message) => {
      const skill = skills.find((s) => s.name === message.name);
      return { type: 'skillEntry', requestId: message.requestId, name: message.name, rel: message.rel, ...readSkillEntry(skill.file, message.rel) };
    });
    await page.evaluate(() => {
      const post = window.sent.push.bind(window.sent);
      window.sent.push = (...items) => {
        for (const item of items) if (item?.type === 'readSkillEntry') window.readEntry(item).then((reply) => window.dispatchEvent(new MessageEvent('message', { data: reply })));
        return post(...items);
      };
    });
    await page.evaluate((t) => { document.body.classList.toggle('vscode-light', t === 'light'); document.body.classList.toggle('vscode-dark', t === 'dark'); }, theme);
    await send({ type: 'openSettings', tab: 'skills' });
    await send({ type: 'skills', skills, favorites: [], summary: { global: 2 }, extensions: { mcps: [], plugins: [] }, presets: [] });
    const viewer = page.locator('[data-role="skillViewer"]');

    // A folder skill opens as a grid; SKILL.md comes first.
    await page.locator('.cs-skill-row[data-skill="brand-guidelines"] .cs-skill-name').click();
    await viewer.locator('.cs-sv-grid').waitFor();
    assert.deepEqual(await viewer.locator('.cs-sv-tile-name').allInnerTexts(), ['SKILL.md', 'assets', 'references', 'scripts']);
    assert.match(await viewer.locator('.cs-sv-lead').innerText(), /brand's colors/);
    assert.equal(await page.locator('[data-role="skillsCard"]').isHidden(), true);
    await viewer.screenshot({ path: path.join(outDir, `grid-${theme}-${width}.png`) });

    // SKILL.md renders as markdown (table, code), the frontmatter is folded away, Source shows the raw text.
    await viewer.locator('.cs-sv-tile', { hasText: 'SKILL.md' }).click();
    await viewer.locator('.cs-sv-md').waitFor();
    assert.equal(await viewer.locator('.cs-sv-md h1').innerText(), 'Brand guidelines');
    // A relative link in the markdown walks into the skill's own files.
    const openedBefore = await page.evaluate(() => window.sent.filter((m) => m.type === 'openFile' || m.type === 'openPath').length);
    await viewer.locator('.cs-sv-md .file-badge').click();
    await viewer.locator('.cs-sv-md h1', { hasText: 'Colors' }).waitFor();
    assert.equal(await viewer.locator('.cs-sv-crumb.is-current').innerText(), 'colors.md');
    assert.equal(await page.evaluate(() => window.sent.filter((m) => m.type === 'openFile' || m.type === 'openPath').length), openedBefore, 'the editor is not opened');
    await viewer.locator('.cs-sv-crumb', { hasText: 'brand-guidelines' }).click();
    await viewer.locator('.cs-sv-tile', { hasText: 'SKILL.md' }).click();
    await viewer.locator('.cs-sv-md').waitFor();
    assert.equal(await viewer.locator('.cs-sv-md table').count(), 1);
    assert.equal(await viewer.locator('.cs-sv-fm').count(), 1);
    await viewer.screenshot({ path: path.join(outDir, `skillmd-${theme}-${width}.png`) });
    await viewer.locator('.doc-md-btn[data-mode="source"]').click();
    assert.match(await viewer.locator('.cs-sv-code').last().innerText(), /^---\nname: brand-guidelines/);

    // Breadcrumbs and back walk up and down the tree.
    await viewer.locator('.cs-sv-crumb', { hasText: 'brand-guidelines' }).click();
    await viewer.locator('.cs-sv-tile', { hasText: 'references' }).click();
    await viewer.locator('.cs-sv-tile', { hasText: 'colors.md' }).waitFor();
    await viewer.locator('.cs-sv-tile', { hasText: 'colors.md' }).click();
    await viewer.locator('.cs-sv-md').waitFor();
    assert.deepEqual(await viewer.locator('.cs-sv-crumbs > *').allInnerTexts(), ['brand-guidelines', '/', 'references', '/', 'colors.md']);
    await viewer.locator('.cs-sv-back').click();
    await viewer.locator('.cs-sv-grid').waitFor();
    assert.equal(await viewer.locator('.cs-sv-crumb.is-current').innerText(), 'references');

    // Code, image and binary files.
    await viewer.locator('.cs-sv-crumb', { hasText: 'brand-guidelines' }).click();
    await viewer.locator('.cs-sv-tile', { hasText: 'scripts' }).click();
    await viewer.locator('.cs-sv-tile', { hasText: 'check_contrast.py' }).click();
    assert.match(await viewer.locator('.cs-sv-code').innerText(), /def ratio/);
    await viewer.locator('.cs-sv-crumb', { hasText: 'brand-guidelines' }).click();
    await viewer.locator('.cs-sv-tile', { hasText: 'assets' }).click();
    await viewer.locator('.cs-sv-tile', { hasText: 'logo.svg' }).click();
    await viewer.locator('img.cs-sv-image').waitFor();
    assert.ok(await viewer.locator('img.cs-sv-image').evaluate((img) => img.complete && img.naturalWidth > 0), 'svg renders');
    await viewer.locator('.cs-sv-back').click();
    await viewer.locator('.cs-sv-tile', { hasText: 'font.woff2' }).click();
    assert.match(await viewer.locator('.cs-sv-content').innerText(), /can’t be shown as text/);
    await viewer.screenshot({ path: path.join(outDir, `binary-${theme}-${width}.png`) });

    // Escape and Back return to the skill list.
    await viewer.locator('.cs-sv-crumb', { hasText: 'brand-guidelines' }).click();
    await viewer.locator('.cs-sv-back').click();
    assert.equal(await viewer.isHidden(), true);
    assert.equal(await page.locator('[data-role="skillsCard"]').isVisible(), true);

    // A skill that is just SKILL.md opens the file directly; Back leaves the viewer.
    await page.locator('.cs-skill-row[data-skill="ponytail"] .cs-icon-btn[aria-label^="Read"]').click();
    await viewer.locator('.cs-sv-md').waitFor();
    assert.equal(await viewer.locator('.cs-sv-md h1').innerText(), 'Ponytail');
    await viewer.locator('.cs-sv-back').click();
    assert.equal(await viewer.isHidden(), true);

    // The skill chip in the composer opens the same viewer.
    await page.locator('#settingsModal').getByRole('button', { name: 'Close', exact: true }).click();
    await page.locator('#settingsModal').waitFor({ state: 'hidden' });
    await send({ type: 'attachSkill', name: 'brand-guidelines' });
    await page.locator('.skill-chip .attachment-label').first().click();
    await viewer.locator('.cs-sv-grid').waitFor();
    assert.match(await viewer.locator('.cs-sv-crumb.is-current').innerText(), /brand-guidelines/);

    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, `no horizontal overflow at ${width}`);
    assert.deepEqual(problems.filter((p) => !/favicon/i.test(String(p))), [], 'no console errors');
    await page.close();
  }
  console.log('skill-viewer-ui ok');
} finally {
  await browser.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
