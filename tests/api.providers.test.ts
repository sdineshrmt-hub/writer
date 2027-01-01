import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { HEADERS, makeTestApp, registerUser, type TestAgent, type TestApp } from './helpers/test-app.js';
import { createStubAiServer, type StubAiServer } from './helpers/stub-ai-server.js';

interface Recorded {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: any;
}

/** Tiny multi-provider stub for Anthropic + Gemini request/response shapes. */
async function createMultiProviderStub(): Promise<{
  url: string;
  requests: Recorded[];
  failNext: { status: number; body: unknown } | null;
  close: () => Promise<void>;
}> {
  const state = {
    url: '',
    requests: [] as Recorded[],
    failNext: null as { status: number; body: unknown } | null,
    close: async () => {},
  };
  const server: Server = createServer((req: IncomingMessage, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body: any = null;
      try {
        body = raw ? JSON.parse(raw) : null;
      } catch {
        body = raw;
      }
      state.requests.push({ method: req.method ?? 'GET', path: req.url ?? '/', headers: req.headers, body });
      const send = (status: number, payload: unknown) => {
        res.statusCode = status;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(payload));
      };
      if (state.failNext) {
        send(state.failNext.status, state.failNext.body);
        state.failNext = null;
        return;
      }
      const path = req.url ?? '';
      if (path.startsWith('/anthropic/v1/messages')) {
        send(200, {
          id: 'msg_1',
          type: 'message',
          role: 'assistant',
          model: body?.model ?? 'claude-test',
          content: [{ type: 'text', text: '{"ok":true,"source":"anthropic"}' }],
          stop_reason: 'end_turn',
          usage: { input_tokens: 12, output_tokens: 8 },
        });
        return;
      }
      if (path.startsWith('/anthropic/v1/models')) {
        send(200, { data: [{ id: 'claude-test-b' }, { id: 'claude-test-a' }], has_more: false });
        return;
      }
      if (/^\/gemini\/v1beta\/models\/[^:]+:generateContent/.test(path)) {
        if (body?.generationConfig?.thinkingConfig) {
          // Pretend the endpoint rejects the thinkingConfig flag once to test the retry.
          send(400, { error: { message: 'Invalid JSON payload: Unknown name "thinkingConfig".' } });
          return;
        }
        send(200, {
          candidates: [
            {
              content: { role: 'model', parts: [{ text: 'thought', thought: true }, { text: '{"ok":true,"source":"gemini"}' }] },
              finishReason: 'STOP',
            },
          ],
          modelVersion: 'gemini-test-model',
          usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
        });
        return;
      }
      if (path.startsWith('/gemini/v1beta/models')) {
        send(200, { models: [{ name: 'models/gemini-test-pro', displayName: 'Gemini Test Pro' }, { name: 'models/gemini-test-flash' }] });
        return;
      }
      send(404, { error: { message: `No stub for ${req.method} ${path}` } });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  state.url = `http://127.0.0.1:${port}`;
  state.close = () =>
    new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  return state;
}

describe('AI provider settings', () => {
  let t: TestApp;
  let stub: StubAiServer;
  let agent: TestAgent;
  let other: TestAgent;

  beforeAll(async () => {
    t = makeTestApp();
    stub = await createStubAiServer();
    const a = await registerUser(t.app, 'providers@example.com', 'Provider Tester');
    const b = await registerUser(t.app, 'intruder@example.com', 'Intruder');
    agent = a.agent;
    other = b.agent;
  });

  afterAll(async () => {
    await stub.close();
    t.close();
  });

  it('rejects hosted providers without a key and unsafe base URLs', async () => {
    const noKey = await agent
      .post('/api/ai/providers')
      .set(HEADERS)
      .send({ name: 'OpenAI', kind: 'openai', base_url: 'https://api.openai.com/v1', model: 'gpt-4o-mini' });
    expect(noKey.status).toBe(400);
    expect(noKey.body.error.message).toMatch(/API key is required/i);

    for (const base_url of ['http://api.openai.com/v1', 'ftp://example.com/v1', 'javascript:alert(1)', 'not a url']) {
      const res = await agent
        .post('/api/ai/providers')
        .set(HEADERS)
        .send({ name: 'Bad', kind: 'openai', base_url, api_key: 'sk-test', model: 'm' });
      expect(res.status, base_url).toBe(400);
    }

    const badKind = await agent
      .post('/api/ai/providers')
      .set(HEADERS)
      .send({ name: 'Bad', kind: 'cohere', base_url: 'https://example.com', api_key: 'k', model: 'm' });
    expect(badKind.status).toBe(400);

    const badTokens = await agent
      .post('/api/ai/providers')
      .set(HEADERS)
      .send({ name: 'Bad', kind: 'openai', base_url: 'https://example.com', api_key: 'k', model: 'm', max_tokens: 5 });
    expect(badTokens.status).toBe(400);
    expect((await agent.get('/api/ai/providers')).body.providers).toHaveLength(0);
  });

  it('allows loopback providers without an API key (e.g. a local model server)', async () => {
    const local = await agent
      .post('/api/ai/providers')
      .set(HEADERS)
      .send({ name: 'Local model', kind: 'openai', base_url: 'http://127.0.0.1:11434/v1', model: 'llama3' });
    expect(local.status).toBe(201);
    expect(local.body.provider).toMatchObject({ has_key: false, api_key_masked: null, is_default: true });
    // No key was saved and the request never reached a provider, so the test fails honestly.
    const testResult = await agent.post(`/api/ai/providers/${local.body.provider.id}/test`).set(HEADERS).send({});
    expect(testResult.status).toBe(200);
    expect(testResult.body.ok).toBe(false);
    expect(testResult.body.error.code).toBe('AI_PROVIDER_UNREACHABLE');
    expect((await agent.delete(`/api/ai/providers/${local.body.provider.id}`).set(HEADERS)).status).toBe(200);
  });

  it('creates providers with encrypted keys, masked responses and a single default', async () => {
    const first = await agent.post('/api/ai/providers').set(HEADERS).send({
      name: 'Stub OpenAI',
      kind: 'openai',
      base_url: stub.url,
      api_key: 'sk-live-supersecret-9876',
      model: 'stub-model-a',
      temperature: 0.3,
      max_tokens: 2400,
    });
    expect(first.status).toBe(201);
    const p1 = first.body.provider;
    expect(p1).toMatchObject({
      name: 'Stub OpenAI',
      kind: 'openai',
      base_url: stub.url,
      api_key_masked: '••••••••9876',
      has_key: true,
      model: 'stub-model-a',
      temperature: 0.3,
      max_tokens: 2400,
      is_default: true,
    });
    expect(JSON.stringify(first.body)).not.toContain('sk-live-supersecret');
    expect(p1).not.toHaveProperty('api_key_enc');
    expect(p1).not.toHaveProperty('api_key');

    const raw = t.instance.db.prepare('SELECT api_key_enc, api_key_last4 FROM ai_providers WHERE id = ?').get(p1.id) as {
      api_key_enc: string;
      api_key_last4: string;
    };
    expect(raw.api_key_enc.startsWith('v1:')).toBe(true);
    expect(raw.api_key_enc).not.toContain('sk-live-supersecret');
    expect(raw.api_key_last4).toBe('9876');

    const second = await agent.post('/api/ai/providers').set(HEADERS).send({
      name: 'Second',
      kind: 'openai',
      base_url: stub.url,
      api_key: 'sk-second-key-5555',
      model: 'stub-model-b',
    });
    expect(second.status).toBe(201);
    expect(second.body.provider.is_default).toBe(false);
    expect((await agent.get('/api/ai/providers')).body.providers.filter((p: { is_default: boolean }) => p.is_default)).toHaveLength(1);

    // Listing never exposes key material.
    const list = await agent.get('/api/ai/providers');
    expect(list.text).not.toContain('sk-live-supersecret');
    expect(list.text).not.toContain('sk-second-key');
    expect(list.text).not.toContain('api_key_enc');

    // Promote the second provider to default.
    const promoted = await agent.post(`/api/ai/providers/${second.body.provider.id}/default`).set(HEADERS).send({});
    expect(promoted.status).toBe(200);
    expect(promoted.body.provider.is_default).toBe(true);
    const list2 = await agent.get('/api/ai/providers');
    expect(list2.body.providers.filter((p: { is_default: boolean }) => p.is_default).map((p: { id: string }) => p.id)).toEqual([second.body.provider.id]);

    // Deleting the default promotes the remaining provider.
    expect((await agent.delete(`/api/ai/providers/${second.body.provider.id}`).set(HEADERS)).status).toBe(200);
    const list3 = await agent.get('/api/ai/providers');
    expect(list3.body.providers).toHaveLength(1);
    expect(list3.body.providers[0]).toMatchObject({ id: p1.id, is_default: true });
  });

  it('keeps the saved key when the key field is left blank, and can clear it explicitly', async () => {
    const providers = (await agent.get('/api/ai/providers')).body.providers;
    const p = providers[0];

    const renamed = await agent.patch(`/api/ai/providers/${p.id}`).set(HEADERS).send({ name: 'Renamed', api_key: '   ', temperature: 0.9 });
    expect(renamed.status).toBe(200);
    expect(renamed.body.provider).toMatchObject({ name: 'Renamed', temperature: 0.9, has_key: true, api_key_masked: '••••••••9876' });

    // The stored key still works for a live test against the stub.
    stub.requests.length = 0;
    const ok = await agent.post(`/api/ai/providers/${p.id}/test`).set(HEADERS).send({});
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ ok: true, model: 'stub-model-a', reply: 'OK' });
    expect(typeof ok.body.latency_ms).toBe('number');
    expect((stub.chatRequests()[0].headers as Record<string, string>).authorization).toBe('Bearer sk-live-supersecret-9876');

    // Replacing the key swaps the ciphertext and the mask.
    const replaced = await agent.patch(`/api/ai/providers/${p.id}`).set(HEADERS).send({ api_key: 'sk-new-key-4444' });
    expect(replaced.body.provider.api_key_masked).toBe('••••••••4444');
    stub.requests.length = 0;
    await agent.post(`/api/ai/providers/${p.id}/test`).set(HEADERS).send({});
    expect((stub.chatRequests()[0].headers as Record<string, string>).authorization).toBe('Bearer sk-new-key-4444');

    // A loopback provider may clear its key; a hosted provider may not.
    const clearedLocal = await agent.patch(`/api/ai/providers/${p.id}`).set(HEADERS).send({ clear_api_key: true });
    expect(clearedLocal.status).toBe(200);
    expect(clearedLocal.body.provider).toMatchObject({ has_key: false, api_key_masked: null });

    // Moving to a hosted base URL while saving a key works; clearing the key there is refused.
    const moved = await agent
      .patch(`/api/ai/providers/${p.id}`)
      .set(HEADERS)
      .send({ base_url: 'https://api.example.invalid/v1', api_key: 'sk-new-key-4444' });
    expect(moved.status).toBe(200);
    expect(moved.body.provider).toMatchObject({ base_url: 'https://api.example.invalid/v1', has_key: true, model: 'stub-model-a' });
    const clearedHosted = await agent.patch(`/api/ai/providers/${p.id}`).set(HEADERS).send({ clear_api_key: true });
    expect(clearedHosted.status).toBe(400);
    expect(clearedHosted.body.error.message).toMatch(/API key is required/i);
    await agent.patch(`/api/ai/providers/${p.id}`).set(HEADERS).send({ base_url: stub.url });
  });

  it('reports connection-test failures as structured results without leaking the key', async () => {
    const providers = (await agent.get('/api/ai/providers')).body.providers;
    const p = providers[0];

    stub.handler = () => ({
      status: 401,
      body: { error: { message: 'Incorrect API key provided: sk-new-key-4444. Check your account.' } },
    });
    const res = await agent.post(`/api/ai/providers/${p.id}/test`).set(HEADERS).send({});
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(false);
    expect(res.body.error.code).toBe('AI_AUTH_FAILED');
    expect(res.body.error.message).toContain('rejected the API key');
    expect(res.body.error.message).toContain('[redacted]');
    expect(res.body.error.message).not.toContain('sk-new-key-4444');

    stub.handler = () => ({ status: 429, body: { error: { message: 'Rate limit reached' } } });
    const limited = await agent.post(`/api/ai/providers/${p.id}/test`).set(HEADERS).send({});
    expect(limited.body).toMatchObject({ ok: false, error: { code: 'AI_RATE_LIMITED' } });

    // /models returns a normal API error instead of a 200 envelope.
    const modelsFail = await agent.get(`/api/ai/providers/${p.id}/models`);
    expect(modelsFail.status).toBe(502);
    expect(modelsFail.body.error.code).toBe('AI_RATE_LIMITED');

    stub.reset();
    const models = await agent.get(`/api/ai/providers/${p.id}/models`);
    expect(models.status).toBe(200);
    expect(models.body.models).toEqual([{ id: 'stub-model-a' }, { id: 'stub-model-b' }]);
  });

  it('hides other users’ providers behind 404 and never returns their key', async () => {
    const p = (await agent.get('/api/ai/providers')).body.providers[0];
    expect((await other.get('/api/ai/providers')).body.providers).toHaveLength(0);
    expect((await other.patch(`/api/ai/providers/${p.id}`).set(HEADERS).send({ name: 'Stolen' })).status).toBe(404);
    expect((await other.delete(`/api/ai/providers/${p.id}`).set(HEADERS)).status).toBe(404);
    expect((await other.post(`/api/ai/providers/${p.id}/default`).set(HEADERS).send({})).status).toBe(404);
    expect((await other.post(`/api/ai/providers/${p.id}/test`).set(HEADERS).send({})).status).toBe(404);
    expect((await other.get(`/api/ai/providers/${p.id}/models`)).status).toBe(404);
    expect((await agent.get('/api/ai/providers')).body.providers[0].name).toBe('Renamed');
  });
});

describe('Anthropic and Gemini adapters over real HTTP', () => {
  let t: TestApp;
  let stub: Awaited<ReturnType<typeof createMultiProviderStub>>;
  let agent: TestAgent;

  beforeAll(async () => {
    t = makeTestApp();
    stub = await createMultiProviderStub();
    agent = (await registerUser(t.app, 'adapters@example.com', 'Adapter Tester')).agent;
  });

  afterAll(async () => {
    await stub.close();
    t.close();
  });

  it('talks to an Anthropic-compatible endpoint (headers, body shape, models)', async () => {
    const created = await agent.post('/api/ai/providers').set(HEADERS).send({
      name: 'Anthropic stub',
      kind: 'anthropic',
      base_url: `${stub.url}/anthropic/v1`,
      api_key: 'sk-ant-test-0001',
      model: 'claude-test',
      max_tokens: 1024,
    });
    expect(created.status).toBe(201);
    const id = created.body.provider.id;

    const test = await agent.post(`/api/ai/providers/${id}/test`).set(HEADERS).send({});
    expect(test.status).toBe(200);
    expect(test.body.ok).toBe(true);
    expect(test.body.reply).toBe('{"ok":true,"source":"anthropic"}');
    const call = stub.requests.at(-1)!;
    expect(call.path).toBe('/anthropic/v1/messages');
    expect(call.headers['x-api-key']).toBe('sk-ant-test-0001');
    expect(call.headers['anthropic-version']).toBe('2023-06-01');
    expect(call.body.model).toBe('claude-test');
    expect(typeof call.body.system).toBe('string');
    expect(call.body.messages).toEqual([{ role: 'user', content: 'Reply with the single word OK.' }]);
    expect(call.body.max_tokens).toBe(32);
    expect(JSON.stringify(call.body)).not.toContain('sk-ant-test-0001');

    const models = await agent.get(`/api/ai/providers/${id}/models`);
    expect(models.status).toBe(200);
    expect(models.body.models).toEqual([{ id: 'claude-test-a' }, { id: 'claude-test-b' }]);
    expect(stub.requests.at(-1)!.headers['x-api-key']).toBe('sk-ant-test-0001');
  });

  it('talks to a Gemini-compatible endpoint, including the thinkingConfig compatibility retry', async () => {
    const created = await agent.post('/api/ai/providers').set(HEADERS).send({
      name: 'Gemini stub',
      kind: 'gemini',
      base_url: `${stub.url}/gemini/v1beta`,
      api_key: 'AIza-test-key-0002',
      model: 'gemini-test-model',
      max_tokens: 512,
    });
    expect(created.status).toBe(201);
    const id = created.body.provider.id;

    stub.requests.length = 0;
    const test = await agent.post(`/api/ai/providers/${id}/test`).set(HEADERS).send({});
    expect(test.status).toBe(200);
    expect(test.body.ok).toBe(true);
    expect(test.body.model).toBe('gemini-test-model');
    // The stub rejects thinkingConfig; the adapter retries once without it and drops "thought" parts.
    expect(test.body.reply).toBe('{"ok":true,"source":"gemini"}');
    const geminiCalls = stub.requests.filter((r) => r.path.includes(':generateContent'));
    expect(geminiCalls).toHaveLength(2);
    expect(geminiCalls[0].body.generationConfig.thinkingConfig).toEqual({ thinkingBudget: 0 });
    expect(geminiCalls[1].body.generationConfig.thinkingConfig).toBeUndefined();
    expect(geminiCalls[0].headers['x-goog-api-key']).toBe('AIza-test-key-0002');
    expect(geminiCalls[0].path).toBe('/gemini/v1beta/models/gemini-test-model:generateContent');
    expect(geminiCalls[0].body.systemInstruction.parts[0].text).toBeTruthy();

    const models = await agent.get(`/api/ai/providers/${id}/models`);
    expect(models.status).toBe(200);
    expect(models.body.models).toEqual([{ id: 'gemini-test-flash' }, { id: 'gemini-test-pro' }]);
  });

  it('redacts echoed keys on adapter failures and surfaces content blocks', async () => {
    const gemini = (await agent.get('/api/ai/providers')).body.providers.find((p: { kind: string }) => p.kind === 'gemini');
    stub.failNext = { status: 401, body: { error: { message: 'API key not valid: AIza-test-key-0002' } } };
    const failed = await agent.post(`/api/ai/providers/${gemini.id}/test`).set(HEADERS).send({});
    expect(failed.status).toBe(200);
    expect(failed.body.ok).toBe(false);
    expect(failed.body.error.code).toBe('AI_AUTH_FAILED');
    expect(failed.body.error.message).not.toContain('AIza-test-key-0002');
    expect(failed.body.error.message).toContain('[redacted]');
  });
});
