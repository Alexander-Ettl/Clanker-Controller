const query = document.querySelector('#query');
const results = document.querySelector('#results');
const status = document.querySelector('#search-status');
let index;

function clear() {
  query.value = '';
  results.hidden = true;
  status.textContent = '';
}

async function search() {
  const term = query.value.trim().toLowerCase();
  results.hidden = true;
  status.textContent = '';
  if (!term) return;
  try {
    index ??= fetch('/atlas/wiki/search.json').then(response => {
      if (!response.ok) throw Error(response.statusText);
      return response.json();
    });
    const rows = await index;
    if (term !== query.value.trim().toLowerCase()) return;
    const words = term.split(/[^\p{L}\p{N}_]+/u).filter(Boolean);
    const hits = rows.map(row => {
      const heading = row.heading.toLowerCase(), title = row.page.toLowerCase(), body = row.text.toLowerCase();
      const all = [heading, title, body].join(' ');
      if (!words.length || !words.every(word => all.includes(word))) return { score: 0 };
      const score = words.reduce((n, word) => n + (heading.includes(word) ? 6 : title.includes(word) ? 3 : 1), 0)
        + (heading.includes(term) ? 10 : 0) + (body.includes(term) ? 2 : 0);
      return { row, score };
    }).filter(hit => hit.score).sort((a, b) => b.score - a.score);
    results.replaceChildren();
    results.hidden = false;
    status.textContent = hits.length ? `${hits.length} matching sections.` : 'No matching sections.';
    if (!hits.length) results.textContent = 'No matching sections.';
    for (const { row } of hits) {
      const link = document.createElement('a');
      link.href = row.url;
      const title = document.createElement('strong'), snippet = document.createElement('span');
      title.textContent = row.page === row.heading ? row.page : row.page + ' › ' + row.heading;
      const body = row.text.toLowerCase();
      const position = body.includes(term) ? body.indexOf(term) : body.indexOf(words[0]);
      const start = Math.max(0, position - 45);
      snippet.textContent = (start ? '…' : '') + row.text.slice(start, start + 155);
      link.append(title, snippet);
      results.append(link);
    }
  } catch {
    index = undefined;
    if (term !== query.value.trim().toLowerCase()) return;
    results.hidden = false;
    results.textContent = 'Search could not load. Try again.';
    status.textContent = results.textContent;
  }
}
query.addEventListener('input', search);
results.addEventListener('click', event => { if (event.target.closest('a')) clear(); });
results.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  clear();
  query.focus();
});
query.addEventListener('keydown', event => {
  if (event.key === 'Escape') clear();
  if (results.hidden) return;
  if (event.key === 'Enter') results.querySelector('a')?.click();
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    results.querySelector('a')?.focus();
  }
});
