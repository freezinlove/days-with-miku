import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const relayIds = ['codex-auto-review', 'fixture-auto', 'fixture-agree', 'fixture-conflict', 'fixture-alias',
  'fixture-other-api', 'fixture-07', 'fixture-08', 'fixture-09', 'fixture-10'];

export function seedPiCatalog(dir) {
  const model = (id, reasoning = true) => ({ id, input: ['text'], reasoning, contextWindow: 65_536, maxTokens: 2_048 });
  const provider = (models, api = 'openai-responses') => ({
    api, baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'unused-local-fixture', models,
  });
  mkdirSync(join(dir, 'pi'), { recursive: true });
  writeFileSync(join(dir, 'pi', 'models.json'), JSON.stringify({ providers: {
    'desk-base-a': provider([model('fixture-auto'), model('fixture-agree'), model('fixture-conflict')]),
    'desk-base-b': provider([model('fixture-agree'), model('fixture-conflict', false)]),
    'desk-base-other': provider([model('fixture-other-api')], 'openai-completions'),
  } }));
}
