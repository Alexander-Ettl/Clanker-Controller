import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from '../extensions/chat/test/ui-tester/boot.mts';

interface CliOptions {
  inputPath: string;
  widths: number[];
  themes: Array<'dark' | 'light'>;
  outDir: string;
}

function parseArgs(argv: string[]): CliOptions {
  let inputPath = '';
  let widths = [440, 920];
  let themes: Array<'dark' | 'light'> = ['dark'];
  let outDir = '';

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/preview-clanker-ui.mts <file.json|file.html|file.md|-> [--widths 440,920] [--theme dark|light|both] [--out <dir>]');
      process.exit(0);
    } else if (arg === '--widths' && argv[i + 1]) {
      widths = argv[++i].split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n >= 260 && n <= 2400);
      if (!widths.length) widths = [440, 920];
    } else if (arg === '--theme' && argv[i + 1]) {
      const t = argv[++i].trim().toLowerCase();
      themes = t === 'both' ? ['dark', 'light'] : (t === 'light' ? ['light'] : ['dark']);
    } else if (arg === '--out' && argv[i + 1]) {
      outDir = path.resolve(argv[++i]);
    } else if (!arg.startsWith('--') && !inputPath) {
      inputPath = arg;
    }
  }

  if (!inputPath) {
    console.error('Error: provide an input file path or "-" for stdin. Use --help for usage.');
    process.exit(2);
  }
  return { inputPath, widths, themes, outDir };
}

function readInput(inputPath: string): { markdown: string; stem: string } {
  const raw = inputPath === '-'
    ? fs.readFileSync(0, 'utf8').trim()
    : fs.readFileSync(path.resolve(inputPath), 'utf8').trim();
  const stem = inputPath === '-'
    ? 'preview'
    : path.basename(inputPath, path.extname(inputPath)).replace(/[^a-zA-Z0-9._-]+/g, '-');

  if (/```(?:clanker-ui|clanker-widget)\b/.test(raw)) {
    return { markdown: raw, stem };
  }
  if (raw.startsWith('{')) {
    return { markdown: `\`\`\`clanker-ui\n${raw}\n\`\`\``, stem };
  }
  return { markdown: `\`\`\`clanker-widget\n${raw}\n\`\`\``, stem };
}

const opts = parseArgs(process.argv.slice(2));
const { markdown, stem } = readInput(opts.inputPath);
if (opts.outDir) fs.mkdirSync(opts.outDir, { recursive: true });

const browser = await chromium.launch({
  headless: true,
  channel: process.platform === 'win32' ? 'msedge' : undefined,
});

const results: Array<{
  width: number;
  theme: 'dark' | 'light';
  type: string;
  cardWidth: number;
  cardHeight: number;
  issues: string[];
  hasFixButton: boolean;
  pageErrors: string[];
  screenshot?: string;
}> = [];

try {
  for (const theme of opts.themes) {
    for (const width of opts.widths) {
      const height = 1100;
      const { page, problems } = await openChat(browser, {
        width,
        height,
        sidebar: width < 520,
        realTime: true,
        scale: 2,
      });
      await page.evaluate((t) => {
        document.body.classList.remove('vscode-light', 'vscode-dark');
        document.body.classList.add(`vscode-${t}`);
      }, theme);

      await page.evaluate((text) => {
        window.dispatchEvent(new MessageEvent('message', {
          data: {
            type: 'chatLoaded',
            chat: {
              id: 'preview-ui',
              title: 'Clanker UI Preview',
              messages: [
                { role: 'user', text: 'Preview block' },
                { role: 'assistant', agent: 'gemini', modelLabel: 'Preview', text },
              ],
            },
          },
        }));
      }, markdown);

      const card = page.locator('.cui-card').first();
      await card.waitFor({ state: 'visible', timeout: 5000 });
      // Allow ResizeObserver, widget iframe load, and DOM auto-audit to settle.
      await page.waitForTimeout(750);

      const report = await card.evaluate((el) => {
        const htmlEl = el as HTMLElement;
        const rect = htmlEl.getBoundingClientRect();
        const api = (window as any).ClankerUiBlocks;
        const issues: string[] = typeof api?.auditCard === 'function' ? api.auditCard(htmlEl) : [];
        return {
          type: htmlEl.dataset.cuiType || 'unknown',
          cardWidth: Math.round(rect.width),
          cardHeight: Math.round(rect.height),
          issues,
          hasFixButton: Boolean(htmlEl.querySelector('.cui-audit-fix')),
        };
      });

      let screenshotPath: string | undefined;
      if (opts.outDir) {
        screenshotPath = path.join(opts.outDir, `${stem}-${theme}-${width}w.png`);
        await card.screenshot({ path: screenshotPath, animations: 'disabled' });
      }

      const pageErrors = problems.filter((p) => p.kind === 'page-error').map((p) => p.message);
      results.push({
        width,
        theme,
        ...report,
        pageErrors,
        ...(screenshotPath ? { screenshot: screenshotPath } : {}),
      });
      await page.close();
    }
  }
} finally {
  await browser.close();
}

const ok = results.every((r) => r.issues.length === 0 && r.pageErrors.length === 0);
console.log(JSON.stringify({ ok, results }, null, 2));
if (!ok) process.exit(1);
