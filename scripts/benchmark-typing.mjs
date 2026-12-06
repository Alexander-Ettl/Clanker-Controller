import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';

const require = createRequire(import.meta.url);
const { LocalDecisionManager, LOCAL_TYPING_MODELS } = require('../ai-chat-panel/lib/local-decision');
const manager = new LocalDecisionManager({ role: 'typing' });
const requested = process.argv.slice(2);
const models = LOCAL_TYPING_MODELS.filter(({ id }) => !requested.length || requested.includes(id));
if (!models.length) throw new Error('Choose qwen3-0.6b or qwen3-1.7b.');
try {
  for (const { id } of models) {
    if (!manager.isModelInstalled(id)) {
      console.log(`Install ${id} in Dictionary settings before benchmarking.`);
      continue;
    }
    const start = performance.now();
    const { baseUrl } = await manager.ensureServer(id);
    console.log(`${id} CPU model load: ${Math.round(performance.now() - start)} ms`);
    for (const [index, draft] of ['Please update the', 'Please update the typing', 'Please update the typing assistance'].entries()) {
      const start = performance.now();
      const response = await fetch(`${baseUrl}/completion`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: `Project: Clanker Controller\nVocabulary: composer, dictionary, grammar, scheduler\n\n${draft}`,
          n_predict: 1, temperature: 0, cache_prompt: true, stream: true }),
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok || !response.body) throw new Error(`Benchmark request failed with HTTP ${response.status}.`);
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let output = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) throw new Error('The model produced no token.');
        output += decoder.decode(value, { stream: true });
        if (/"content"\s*:\s*"[^"]+/.test(output)) break;
      }
      console.log(`${id} ${index ? 'warm' : 'first'} token: ${Math.round(performance.now() - start)} ms`);
      await reader.cancel();
    }
    manager.stop();
  }
} finally {
  manager.stop();
}
