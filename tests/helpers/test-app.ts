import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import type { Express } from 'express';
import { createApp, type AppInstance } from '../../server/app.js';

export const HEADERS = { 'X-Requested-With': 'writer' };

export interface TestApp {
  readonly app: Express;
  readonly instance: AppInstance;
  readonly dir: string;
  readonly dbPath: string;
  readonly dataDir: string;
  close(): void;
  /** Close the DB and open a brand-new app instance against the same files. */
  reopen(): TestApp;
}

export function makeTestApp(overrides: Partial<Parameters<typeof createApp>[0]> = {}): TestApp {
  const dir = mkdtempSync(join(tmpdir(), 'writer-test-'));
  const dbPath = join(dir, 'writer.db');
  const dataDir = join(dir, 'data');
  const baseOptions = {
    dbPath,
    dataDir,
    encryptionKey: 'unit-test-encryption-key',
    aiTimeoutMs: 8000,
    clientDistDir: null as string | null,
    ...overrides,
  };
  let instance = createApp(baseOptions);
  const ctx: TestApp = {
    get app() {
      return instance.app;
    },
    get instance() {
      return instance;
    },
    dir,
    dbPath,
    dataDir,
    close() {
      try {
        instance.close();
      } catch {
        // already closed
      }
      rmSync(dir, { recursive: true, force: true });
    },
    reopen() {
      instance.close();
      instance = createApp(baseOptions);
      return ctx;
    },
  };
  return ctx;
}

export type TestAgent = ReturnType<typeof request.agent>;

export async function registerUser(
  app: Express,
  email = 'writer@example.com',
  name = 'Test Writer',
  password = 'Password123!',
): Promise<{ agent: TestAgent; user: { id: string; email: string; name: string }; password: string }> {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/register').set(HEADERS).send({ name, email, password });
  if (res.status !== 201) {
    throw new Error(`Registration failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return { agent, user: res.body.user, password };
}

/** Create a project with default rules/banned words via the API. */
export async function createProject(agent: TestAgent, name = 'Acme Dental', extra: Record<string, unknown> = {}) {
  const res = await agent
    .post('/api/projects')
    .set(HEADERS)
    .send({
      name,
      domain: 'acme-dental.example',
      industry: 'Dental care',
      description: 'A family dental clinic offering preventive and cosmetic care.',
      audience: 'Adults looking for a family dentist',
      tone: 'Warm and plain-spoken',
      language: 'English',
      ...extra,
    });
  if (res.status !== 201) throw new Error(`Project creation failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.project;
}

/** Configure an OpenAI-compatible provider pointing at the test stub. */
export async function configureStubProvider(
  agent: TestAgent,
  stubUrl: string,
  overrides: Record<string, unknown> = {},
) {
  const res = await agent
    .post('/api/ai/providers')
    .set(HEADERS)
    .send({
      name: 'Stub Provider',
      kind: 'openai',
      base_url: stubUrl,
      api_key: 'sk-test-secret-key-1234',
      model: 'stub-model-a',
      temperature: 0.4,
      max_tokens: 4096,
      ...overrides,
    });
  if (res.status !== 201) throw new Error(`Provider creation failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.provider;
}

/** Create a document through the API. */
export async function createDocument(agent: TestAgent, projectId: string, overrides: Record<string, unknown> = {}) {
  const res = await agent
    .post(`/api/projects/${projectId}/documents`)
    .set(HEADERS)
    .send({
      title: 'How to Choose a Family Dentist',
      content_type: 'how_to_guide',
      primary_keyword: 'family dentist',
      secondary_keywords: ['preventive dental care', 'dental checkup'],
      search_intent: 'informational',
      target_words: 1500,
      cta: 'Book a first appointment',
      notes: 'Keep it friendly and practical.',
      ...overrides,
    });
  if (res.status !== 201) throw new Error(`Document creation failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.document;
}
