// Charts with awkward data: labels never collide, nothing leaves the drawing, and no value is hidden or invented.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const many = Array.from({ length: 30 }, (_, i) => `Category number ${i + 1}`);
const long = ['A very long label that keeps going well past the axis', 'Another very long label that keeps going well past the axis'];
const chart = (variant: string, labels: string[], ...rows: number[][]) => ({
  type: 'chart', title: variant, variant, labels, series: rows.map((values, i) => ({ name: `Series ${i + 1}`, values })),
});
const a = many.map((_, i) => (i * 3) % 17);
const b = many.map((_, i) => (i * 5) % 13);
const specs = [
  ...['bar', 'line', 'area', 'stacked'].flatMap(v => [chart(v, many, a, b), chart(v, long, [4, 9])]),
  { type: 'chart', title: 'waterfall', variant: 'waterfall', data: many.map((label, i) => ({ label, value: i % 3 ? -i : i * 2 })) },
  chart('donut', ['x', 'y'], [0, 0]),
  chart('stacked', ['x', 'y'], [-5, 3], [2, 4]),
];

const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const width of [320, 760]) {
    const { page, problems } = await openChat(browser, { width, height: 900 });
    const send = (data: Record<string, unknown>) => page.evaluate(msg => { window.dispatchEvent(new MessageEvent('message', { data: msg })); }, data);
    await send({ type: 'userMessage', text: 'Charts.' });
    await send({ type: 'routing', agentId: 'claude', modelLabel: 'Claude' });
    await send({ type: 'delta', text: specs.map(spec => '```clanker-ui\n' + JSON.stringify(spec) + '\n```').join('\n\n') });
    await send({ type: 'turn_complete' });
    await page.clock.runFor(2500);
    const cards = page.locator('.cui-card');
    assert.equal(await cards.count(), specs.length);
    const faults = await cards.evaluateAll(els => els.flatMap((card, i) => {
      const out: string[] = /NaN|undefined|Infinity/.test(card.innerHTML) ? [`${i}: bad number`] : [];
      for (const svg of card.querySelectorAll('svg.cui-svg')) {
        const box = svg.getBoundingClientRect();
        const texts = [...svg.querySelectorAll('text')].map(node => ({ text: node.textContent, r: node.getBoundingClientRect() }));
        texts.forEach((p, n) => {
          if (p.r.left < box.left - 3 || p.r.right > box.right + 3) out.push(`${i}: "${p.text}" leaves the chart`);
          for (const q of texts.slice(n + 1)) {
            const x = Math.min(p.r.right, q.r.right) - Math.max(p.r.left, q.r.left);
            const y = Math.min(p.r.bottom, q.r.bottom) - Math.max(p.r.top, q.r.top);
            if (x > 3 && y > 6) out.push(`${i}: "${p.text}" covers "${q.text}"`);
          }
        });
      }
      return out;
    }));
    assert.deepEqual(faults, [], `${width}px`);
    assert.equal(await cards.nth(specs.length - 2).locator('.cui-donut-total').textContent(), '0');
    assert.match(await cards.nth(specs.length - 1).textContent() || '', /-5/, 'a negative value in a stack stays visible');
    assert.deepEqual(problems, []);
    await page.close();
  }
  console.log('chart stress UI passed');
} finally { await browser.close(); }
