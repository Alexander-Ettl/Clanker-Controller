// The presentation uses the same evidence and verdicts at /presentation/#slide-04.
type Peer = [name: string, role: string, url: string, finding: string];
interface Task {
  job: string;
  verdict: string;
  clanker: string;
  why: string;
  detail: string;
  guide: string;
  peers: Peer[];
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text: string) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function source(name: string, url: string) {
  const link = element('a', name + ' ↗');
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

async function setupLandscape() {
  const response = await fetch('/landscape.json');
  if (!response.ok) throw Error('Missing comparison');
  const { reviewed, rows }: { reviewed: string; rows: Task[] } = await response.json();
  const filter = document.querySelector<HTMLSelectElement>('#marketFilter')!;
  const products = new Map(rows.flatMap(row => row.peers.map(([name, role]) => [name, role] as const)));
  document.getElementById('marketReview')!.textContent = 'Reviewed ' + reviewed;
  filter.add(new Option('All products (' + products.size + ')', ''));
  for (const role of ['Orchestrator', 'Workspace', 'Harness']) {
    const group = document.createElement('optgroup');
    group.label = role === 'Harness' ? 'Harnesses' : role + 's';
    for (const [name, kind] of [...products].sort()) {
      if (role === kind) group.append(new Option(name, name));
    }
    filter.append(group);
  }

  function showTasks() {
    const list = document.getElementById('marketTasks')!;
    list.replaceChildren();
    for (const row of rows) {
      const peers = row.peers.filter(([name]) => !filter.value || filter.value === name);
      if (!peers.length) continue;
      const task = document.createElement('details');
      const heading = document.createElement('summary');
      const verdict = element('span', row.verdict);
      verdict.dataset.fit = row.verdict;
      heading.append(verdict, element('b', row.job), element('span', row.clanker));
      const body = element('div', '');
      body.append(element('h3', 'Clanker Controller'), element('p', row.detail), source('Workflow guide', '/atlas/wiki/' + row.guide + '/'));
      const findings = element('div', '');
      findings.append(element('h3', 'Product documentation'));
      for (const [name, role, url, finding] of peers) {
        const note = element('p', '');
        note.append(source(name, url), ' · ' + role + ' · ' + finding);
        findings.append(note);
      }
      const check = element('div', '');
      check.append(element('h3', 'What to test'), element('p', row.why));
      const panel = element('div', '');
      panel.append(body, findings, check);
      task.append(heading, panel);
      task.open = !!filter.value;
      list.append(task);
    }
  }
  filter.addEventListener('change', showTasks);
  showTasks();
}

setupLandscape().catch(() => {
  document.getElementById('marketTasks')!.textContent = 'Market evidence unavailable. The integration table below remains available.';
});

// Sidebar filters apply to the integrations below the landscape.
document.getElementById('compareList')?.addEventListener('click', event => {
  if (event.target instanceof Element && event.target.closest('button')) {
    document.getElementById('compareKpis')?.scrollIntoView({ block: 'start' });
  }
});
