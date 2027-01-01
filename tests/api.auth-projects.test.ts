import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { HEADERS, makeTestApp, registerUser, type TestApp } from './helpers/test-app.js';

describe('authentication', () => {
  let t: TestApp;

  beforeAll(() => {
    t = makeTestApp();
  });
  afterAll(() => t.close());

  it('rejects invalid registration input with field-level details', async () => {
    const short = await request(t.app).post('/api/auth/register').set(HEADERS).send({ name: 'A', email: 'a@example.com', password: 'short' });
    expect(short.status).toBe(400);
    expect(short.body.error.code).toBe('VALIDATION_ERROR');
    expect(short.body.error.details.some((d: { path: string }) => d.path === 'password')).toBe(true);

    const badEmail = await request(t.app).post('/api/auth/register').set(HEADERS).send({ name: 'A', email: 'not-an-email', password: 'Password123!' });
    expect(badEmail.status).toBe(400);

    const noName = await request(t.app).post('/api/auth/register').set(HEADERS).send({ email: 'b@example.com', password: 'Password123!' });
    expect(noName.status).toBe(400);
  });

  it('requires the CSRF header on state-changing requests', async () => {
    const res = await request(t.app).post('/api/auth/register').send({ name: 'A', email: 'csrf@example.com', password: 'Password123!' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('CSRF_GUARD');
  });

  it('registers a user, sets a hardened session cookie and returns a safe user object', async () => {
    const agent = request.agent(t.app);
    const res = await agent
      .post('/api/auth/register')
      .set(HEADERS)
      .send({ name: '  Ada Writer ', email: '  Ada@Example.com ', password: 'Password123!' });
    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({ name: 'Ada Writer', email: 'ada@example.com' });
    expect(res.body.user).not.toHaveProperty('password_hash');
    expect(res.body.user).not.toHaveProperty('password');
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toContain('writer_session=');
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Path=/');

    const me = await agent.get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe('ada@example.com');

    // Password is stored hashed, never in plaintext.
    const row = t.instance.db.prepare('SELECT password_hash FROM users WHERE email = ?').get('ada@example.com') as { password_hash: string };
    expect(row.password_hash).not.toContain('Password123!');
    expect(row.password_hash.startsWith('scrypt$')).toBe(true);
  });

  it('rejects duplicate emails (case-insensitive)', async () => {
    const res = await request(t.app)
      .post('/api/auth/register')
      .set(HEADERS)
      .send({ name: 'Other', email: 'ADA@example.com', password: 'Password123!' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EMAIL_TAKEN');
  });

  it('logs in with correct credentials only and logs out server-side', async () => {
    const wrong = await request(t.app).post('/api/auth/login').set(HEADERS).send({ email: 'ada@example.com', password: 'WrongPassword!' });
    expect(wrong.status).toBe(401);
    expect(wrong.body.error.code).toBe('INVALID_CREDENTIALS');

    const agent = request.agent(t.app);
    const login = await agent.post('/api/auth/login').set(HEADERS).send({ email: 'ada@example.com', password: 'Password123!' });
    expect(login.status).toBe(200);
    const sessionCookie = String(login.headers['set-cookie']).split(';')[0];

    const out = await agent.post('/api/auth/logout').set(HEADERS).send({});
    expect(out.status).toBe(200);
    expect((await agent.get('/api/auth/me')).status).toBe(401);

    // Reusing the old cookie after logout must fail – the session is gone server-side.
    const reused = await request(t.app).get('/api/auth/me').set('Cookie', sessionCookie);
    expect(reused.status).toBe(401);
  });

  it('protects API routes and validates malformed JSON', async () => {
    expect((await request(t.app).get('/api/projects')).status).toBe(401);
    const agent = request.agent(t.app);
    await agent.post('/api/auth/login').set(HEADERS).send({ email: 'ada@example.com', password: 'Password123!' });
    const bad = await agent.post('/api/projects').set(HEADERS).set('Content-Type', 'application/json').send('{"name": ');
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('INVALID_JSON');
  });

  it('keeps sessions valid across a server restart', async () => {
    const login = await request(t.app).post('/api/auth/login').set(HEADERS).send({ email: 'ada@example.com', password: 'Password123!' });
    expect(login.status).toBe(200);
    const cookie = String(login.headers['set-cookie']).split(';')[0];
    expect((await request(t.app).get('/api/auth/me').set('Cookie', cookie)).status).toBe(200);

    // Simulate a full process restart: the agent is bound to the old app, so use the raw cookie.
    t.reopen();
    const me = await request(t.app).get('/api/auth/me').set('Cookie', cookie);
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe('ada@example.com');
  });
});

describe('projects, knowledge, rules and isolation', () => {
  let t: TestApp;
  let agentA: Awaited<ReturnType<typeof registerUser>>['agent'];
  let agentB: Awaited<ReturnType<typeof registerUser>>['agent'];
  let project: Record<string, unknown> & { id: string };

  beforeAll(async () => {
    t = makeTestApp();
    const a = await registerUser(t.app, 'alice@example.com', 'Alice');
    const b = await registerUser(t.app, 'bob@example.com', 'Bob');
    agentA = a.agent;
    agentB = b.agent;
  });
  afterAll(() => t.close());

  it('creates a project with seeded default rules and banned words', async () => {
    const res = await agentA
      .post('/api/projects')
      .set(HEADERS)
      .send({ name: 'Acme Dental', domain: 'acme-dental.example', industry: 'Dental care', description: 'Family clinic', audience: 'Parents', tone: 'Warm' });
    expect(res.status).toBe(201);
    project = res.body.project;
    expect(project).toMatchObject({ name: 'Acme Dental', language: 'English', document_count: 0, knowledge_count: 0 });
    expect(project.rule_count).toBe(10);
    expect(project.banned_count).toBe(12);

    const rules = await agentA.get(`/api/projects/${project.id}/rules`);
    expect(rules.body.rules).toHaveLength(10);
    expect(rules.body.rules[0]).toMatchObject({ enabled: true, position: 0 });
    const banned = await agentA.get(`/api/projects/${project.id}/banned-words`);
    expect(banned.body.banned_words).toHaveLength(12);
    expect(banned.body.banned_words.map((b: { term: string }) => b.term)).toContain('delve');
  });

  it('validates and lists projects', async () => {
    const invalid = await agentA.post('/api/projects').set(HEADERS).send({ name: '   ' });
    expect(invalid.status).toBe(400);
    const list = await agentA.get('/api/projects');
    expect(list.status).toBe(200);
    expect(list.body.projects).toHaveLength(1);
    expect(list.body.projects[0].name).toBe('Acme Dental');
    const one = await agentA.get(`/api/projects/${project.id}`);
    expect(one.status).toBe(200);
    expect(one.body.project.industry).toBe('Dental care');
  });

  it('updates a project and supports clearing optional fields', async () => {
    const patch = await agentA.patch(`/api/projects/${project.id}`).set(HEADERS).send({ name: 'Acme Dental Studio', notes: 'Prefers plain English.', industry: '' });
    expect(patch.status).toBe(200);
    expect(patch.body.project.name).toBe('Acme Dental Studio');
    expect(patch.body.project.notes).toBe('Prefers plain English.');
    expect(patch.body.project.industry).toBeNull();
    const empty = await agentA.patch(`/api/projects/${project.id}`).set(HEADERS).send({});
    expect(empty.status).toBe(400);
  });

  it('manages knowledge entries with validation', async () => {
    const created = await agentA
      .post(`/api/projects/${project.id}/knowledge`)
      .set(HEADERS)
      .send({ category: 'Offer / Pricing', title: 'New patient exam', content: 'New patient exams include X-rays and a cleaning for a flat fee confirmed by the clinic.', source_url: 'https://acme-dental.example/pricing' });
    expect(created.status).toBe(201);
    const entry = created.body.entry;
    expect(entry).toMatchObject({ category: 'Offer / Pricing', enabled: true, source_url: 'https://acme-dental.example/pricing' });

    const badUrl = await agentA.post(`/api/projects/${project.id}/knowledge`).set(HEADERS).send({ category: 'Brand', title: 'x', content: 'y', source_url: 'javascript:alert(1)' });
    expect(badUrl.status).toBe(400);
    const badCategory = await agentA.post(`/api/projects/${project.id}/knowledge`).set(HEADERS).send({ category: 'Nonsense', title: 'x', content: 'y' });
    expect(badCategory.status).toBe(400);
    const missing = await agentA.post(`/api/projects/${project.id}/knowledge`).set(HEADERS).send({ category: 'Brand', title: '', content: '' });
    expect(missing.status).toBe(400);

    const created2 = await agentA.post(`/api/projects/${project.id}/knowledge`).set(HEADERS).send({ category: 'Brand', title: 'Clinic name', content: 'Acme Dental Studio.' });
    expect(created2.status).toBe(201);
    const patched = await agentA.patch(`/api/knowledge/${created2.body.entry.id}`).set(HEADERS).send({ enabled: false, title: 'Clinic name (old)' });
    expect(patched.status).toBe(200);
    expect(patched.body.entry.enabled).toBe(false);
    expect(patched.body.entry.title).toBe('Clinic name (old)');

    const list = await agentA.get(`/api/projects/${project.id}/knowledge`);
    expect(list.body.entries).toHaveLength(2);
    const removed = await agentA.delete(`/api/knowledge/${created2.body.entry.id}`).set(HEADERS);
    expect(removed.status).toBe(200);
    expect((await agentA.get(`/api/projects/${project.id}/knowledge`)).body.entries).toHaveLength(1);
  });

  it('manages custom writing rules', async () => {
    const created = await agentA
      .post(`/api/projects/${project.id}/rules`)
      .set(HEADERS)
      .send({ title: 'Use UK spelling', instruction: 'Use British English spelling throughout.', category: 'Style' });
    expect(created.status).toBe(201);
    expect(created.body.rule.position).toBe(10);
    const id = created.body.rule.id;
    const patched = await agentA.patch(`/api/rules/${id}`).set(HEADERS).send({ enabled: false, category: 'Compliance' });
    expect(patched.status).toBe(200);
    expect(patched.body.rule).toMatchObject({ enabled: false, category: 'Compliance' });
    expect((await agentA.patch(`/api/rules/${id}`).set(HEADERS).send({ category: 'Invalid' })).status).toBe(400);
    expect((await agentA.delete(`/api/rules/${id}`).set(HEADERS)).status).toBe(200);
    expect((await agentA.get(`/api/projects/${project.id}/rules`)).body.rules).toHaveLength(10);
  });

  it('manages banned words with duplicate and regex validation', async () => {
    const created = await agentA
      .post(`/api/projects/${project.id}/banned-words`)
      .set(HEADERS)
      .send({ term: 'synergy', suggestion: 'collaboration', severity: 'error' });
    expect(created.status).toBe(201);
    const id = created.body.banned_word.id;
    expect(created.body.banned_word).toMatchObject({ term: 'synergy', severity: 'error', is_regex: false, enabled: true });

    const duplicate = await agentA.post(`/api/projects/${project.id}/banned-words`).set(HEADERS).send({ term: 'SYNERGY' });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe('DUPLICATE_TERM');

    const badRegex = await agentA.post(`/api/projects/${project.id}/banned-words`).set(HEADERS).send({ term: '([a-z', is_regex: true });
    expect(badRegex.status).toBe(400);

    const regex = await agentA.post(`/api/projects/${project.id}/banned-words`).set(HEADERS).send({ term: '\\bvery\\b', is_regex: true, severity: 'warn' });
    expect(regex.status).toBe(201);

    const patched = await agentA.patch(`/api/banned-words/${id}`).set(HEADERS).send({ is_regex: true, term: 'synerg\\w+' });
    expect(patched.status).toBe(200);
    expect(patched.body.banned_word.is_regex).toBe(true);
    expect((await agentA.patch(`/api/banned-words/${id}`).set(HEADERS).send({ term: '([bad' })).status).toBe(400);

    expect((await agentA.delete(`/api/banned-words/${id}`).set(HEADERS)).status).toBe(200);
    expect((await agentA.delete(`/api/banned-words/${regex.body.banned_word.id}`).set(HEADERS)).status).toBe(200);
    expect((await agentA.get(`/api/projects/${project.id}/banned-words`)).body.banned_words).toHaveLength(12);
  });

  it('enforces ownership isolation with 404 for every foreign resource', async () => {
    const aKnowledge = await agentA.post(`/api/projects/${project.id}/knowledge`).set(HEADERS).send({ category: 'Brand', title: 'Private fact', content: 'Only Alice may see this.' });
    const aRule = await agentA.post(`/api/projects/${project.id}/rules`).set(HEADERS).send({ title: 'Private rule', instruction: 'Do not share.' });
    const aBanned = await agentA.post(`/api/projects/${project.id}/banned-words`).set(HEADERS).send({ term: 'privatelybanned' });

    expect((await agentB.get('/api/projects')).body.projects).toHaveLength(0);
    expect((await agentB.get(`/api/projects/${project.id}`)).status).toBe(404);
    expect((await agentB.patch(`/api/projects/${project.id}`).set(HEADERS).send({ name: 'Hijacked' })).status).toBe(404);
    expect((await agentB.delete(`/api/projects/${project.id}`).set(HEADERS)).status).toBe(404);
    expect((await agentB.get(`/api/projects/${project.id}/knowledge`)).status).toBe(404);
    expect((await agentB.get(`/api/projects/${project.id}/rules`)).status).toBe(404);
    expect((await agentB.get(`/api/projects/${project.id}/banned-words`)).status).toBe(404);
    expect((await agentB.patch(`/api/knowledge/${aKnowledge.body.entry.id}`).set(HEADERS).send({ title: 'x' })).status).toBe(404);
    expect((await agentB.delete(`/api/knowledge/${aKnowledge.body.entry.id}`).set(HEADERS)).status).toBe(404);
    expect((await agentB.patch(`/api/rules/${aRule.body.rule.id}`).set(HEADERS).send({ title: 'x' })).status).toBe(404);
    expect((await agentB.delete(`/api/rules/${aRule.body.rule.id}`).set(HEADERS)).status).toBe(404);
    expect((await agentB.patch(`/api/banned-words/${aBanned.body.banned_word.id}`).set(HEADERS).send({ term: 'changed' })).status).toBe(404);
    expect((await agentB.delete(`/api/banned-words/${aBanned.body.banned_word.id}`).set(HEADERS)).status).toBe(404);
    expect((await agentB.post(`/api/projects/${project.id}/knowledge`).set(HEADERS).send({ category: 'Brand', title: 'x', content: 'y' })).status).toBe(404);

    // Alice's data is untouched.
    const list = await agentA.get(`/api/projects/${project.id}/knowledge`);
    expect(list.body.entries.some((e: { title: string }) => e.title === 'Private fact')).toBe(true);
  });

  it('deletes a project with all child records and returns 404 afterwards', async () => {
    expect((await agentA.delete(`/api/projects/${project.id}`).set(HEADERS)).status).toBe(200);
    expect((await agentA.get(`/api/projects/${project.id}`)).status).toBe(404);
    const count = (table: string) =>
      (t.instance.db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c;
    expect(count('knowledge_entries')).toBe(0);
    expect(count('writing_rules')).toBe(0);
    expect(count('banned_words')).toBe(0);
  });
});
