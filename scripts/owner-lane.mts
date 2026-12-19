// Decides whether a pull request is in the auto lane or the owner lane (docs/agent-rules.md R5–R7).
// The workflow prevents accidental auto-merges on the shared GitHub account.
// Direct release instructions under R6–R7 authorize a checked merge and leave the auto-merge policy unchanged.
// Run by .github/workflows/owner-lane.yml from the base branch; it never executes code from the pull request.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const MAX_CHANGED_LINES = 1500;
export const MAX_CHANGED_FILES = 60;
export const OWNER_APPROVED = 'owner-approved';
const MARKER = '<!-- owner-lane -->';

/** CODEOWNERS patterns (the subset we use: anchored paths, trailing-slash directories, `*` within a segment). */
export function ownerPatterns(codeowners: string): RegExp[] {
  return codeowners.split(/\r?\n/)
    .map((line) => line.replace(/#.*/, '').trim().split(/\s+/)[0])
    .filter(Boolean)
    .map((pattern) => {
      const anchored = pattern.startsWith('/');
      const body = pattern.replace(/^\//, '');
      const dir = body.endsWith('/');
      const source = body.replace(/\/$/, '').split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*');
      return new RegExp(`${anchored ? '^' : '(^|/)'}${source}${dir ? '/' : '(/|$)'}`);
    });
}

/** Matches the current compact callout and the earlier "Posted by **Model** on behalf of" line. */
export function isAiAuthored(body: string | null | undefined): boolean {
  const text = String(body || '').replace(/<details\b[\s\S]*?<\/details>/gi, '');
  return /🤖 \*\*[^*\n]+\*\* for @Alexander-Ettl/.test(text) || /Posted by \*\*[^*\n]+\*\* on behalf of @Alexander-Ettl/i.test(text);
}

export function classify({ files, additions, deletions, codeowners }: { files: string[]; additions: number; deletions: number; codeowners: string }) {
  const patterns = ownerPatterns(codeowners);
  const ownerFiles = files.filter((file) => patterns.some((re) => re.test(file)));
  const lines = (additions || 0) + (deletions || 0);
  const reasons: string[] = [];
  if (ownerFiles.length) reasons.push(`touches owner paths: ${ownerFiles.slice(0, 5).map((f) => `\`${f}\``).join(', ')}${ownerFiles.length > 5 ? ` and ${ownerFiles.length - 5} more` : ''}`);
  if (lines > MAX_CHANGED_LINES || files.length > MAX_CHANGED_FILES) reasons.push(`is large: ${lines} changed lines in ${files.length} files (auto lane: up to ${MAX_CHANGED_LINES} lines and ${MAX_CHANGED_FILES} files)`);
  return { ownerLane: reasons.length > 0, reasons, ownerFiles };
}

const gh = (args: string[], input?: string) => execFileSync('gh', args, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'inherit'] });

function main() {
  const event = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH || '', 'utf8'));
  const pr = event.pull_request;
  const repo = process.env.GITHUB_REPOSITORY || '';
  const number = String(pr.number);
  const files: string[] = JSON.parse(gh(['api', '--paginate', `repos/${repo}/pulls/${number}/files`, '--jq', '[.[].filename]']).replace(/\]\s*\[/g, ','));
  const codeowners = fs.existsSync('.github/CODEOWNERS') ? fs.readFileSync('.github/CODEOWNERS', 'utf8') : '';
  const lane = classify({ files, additions: pr.additions, deletions: pr.deletions, codeowners });
  const labels: string[] = (pr.labels || []).map((label: { name: string }) => label.name);
  const setLabel = (name: string, on: boolean, color: string, description: string) => {
    if (on === labels.includes(name)) return;
    if (on) gh(['label', 'create', name, '--repo', repo, '--color', color, '--description', description, '--force']);
    gh(['pr', 'edit', number, '--repo', repo, on ? '--add-label' : '--remove-label', name]);
  };
  setLabel('owner-lane', lane.ownerLane, 'D93F0B', 'Owner approval or explicit release instruction required (docs/agent-rules.md R6–R7)');
  setLabel('ai-authored', isAiAuthored(pr.body), '8250DF', 'Written by an AI agent on behalf of @Alexander-Ettl');
  console.log(lane.ownerLane ? `Owner lane: ${lane.reasons.join('; ')}` : 'Auto lane.');

  if (!lane.ownerLane || !pr.auto_merge || labels.includes(OWNER_APPROVED)) return;
  gh(['pr', 'merge', number, '--repo', repo, '--disable-auto']);
  const text = `${MARKER}\nAuto-merge was switched off because this pull request ${lane.reasons.join(' and ')}. Alexander can merge after CI Gate passes or add \`${OWNER_APPROVED}\` for auto-merge. An agent may merge a green, up-to-date release PR when Alexander explicitly requests that release (docs/agent-rules.md R5–R7).`;
  const existing = gh(['api', `repos/${repo}/issues/${number}/comments`, '--jq', `[.[] | select(.body | startswith("${MARKER}")) | .id][0] // empty`]).trim();
  if (existing) gh(['api', '-X', 'PATCH', `repos/${repo}/issues/comments/${existing}`, '-f', `body=${text}`]);
  else gh(['pr', 'comment', number, '--repo', repo, '--body-file', '-'], text);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) main();
