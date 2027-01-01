import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  HEADERS,
  configureStubProvider,
  createDocument,
  createProject,
  makeTestApp,
  registerUser,
  type TestAgent,
  type TestApp,
} from './helpers/test-app.js';
import {
  createStubAiServer,
  defaultStubHandler,
  type StubAiServer,
  type StubRequestBody,
} from './helpers/stub-ai-server.js';

interface Ctx {
  t: TestApp;
  stub: StubAiServer;
  agent: TestAgent;
  otherAgent: TestAgent;
  projectId: string;
  docId: string;
  brief: Record<string, any>;
  doc: Record<string, any>;
}

const ctx = {} as Ctx;

function firstUserText(body: StubRequestBody): string {
  const users = (body.messages ?? []).filter((m) => m.role === 'user');
  return String(users[0]?.content ?? '');
}

function lastUserText(body: StubRequestBody): string {
  const users = (body.messages ?? []).filter((m) => m.role === 'user');
  return String(users[users.length - 1]?.content ?? '');
}

function lastChat(): { body: StubRequestBody; firstUser: string; lastUser: string; headers: Record<string, unknown> } {
  const requests = ctx.stub.chatRequests();
  const record = requests[requests.length - 1];
  const body = record.body as StubRequestBody;
  return { body, firstUser: firstUserText(body), lastUser: lastUserText(body), headers: record.headers };
}

async function getDoc(agent: TestAgent, id = ctx.docId) {
  return agent.get(`/api/documents/${id}`);
}

describe('MVP content workflow with an OpenAI-compatible provider', () => {
  beforeAll(async () => {
    ctx.t = makeTestApp();
    ctx.stub = await createStubAiServer();
    const a = await registerUser(ctx.t.app, 'content@example.com', 'Content Writer');
    const b = await registerUser(ctx.t.app, 'other@example.com', 'Other User');
    ctx.agent = a.agent;
    ctx.otherAgent = b.agent;
    const project = await createProject(ctx.agent, 'Acme Dental Studio', { domain: 'acme-dental.example' });
    ctx.projectId = project.id;

    // Knowledge base (one entry with a source URL used for link allowlisting).
    const kb1 = await ctx.agent.post(`/api/projects/${ctx.projectId}/knowledge`).set(HEADERS).send({
      category: 'Offer / Pricing',
      title: 'New patient exam',
      content: 'The new patient exam includes X-rays, a cleaning and a written treatment plan for one flat fee.',
      source_url: 'https://acme-dental.example/pricing',
    });
    expect(kb1.status).toBe(201);
    const kb2 = await ctx.agent.post(`/api/projects/${ctx.projectId}/knowledge`).set(HEADERS).send({
      category: 'Differentiator',
      title: 'Same-week appointments',
      content: 'The clinic keeps same-week appointment slots for urgent tooth pain.',
    });
    expect(kb2.status).toBe(201);
    // A disabled entry must never be sent to the model.
    const kb3 = await ctx.agent.post(`/api/projects/${ctx.projectId}/knowledge`).set(HEADERS).send({
      category: 'Brand',
      title: 'Hidden fact',
      content: 'SECRETDRAFTFACT should never reach the model.',
      enabled: false,
    });
    expect(kb3.status).toBe(201);

    const rule = await ctx.agent.post(`/api/projects/${ctx.projectId}/rules`).set(HEADERS).send({
      title: 'Use metric measurements',
      instruction: 'Express all measurements in metric units.',
      category: 'Style',
    });
    expect(rule.status).toBe(201);
    const banned = await ctx.agent.post(`/api/projects/${ctx.projectId}/banned-words`).set(HEADERS).send({
      term: 'tooth taxi',
      suggestion: 'mobile dental clinic',
      severity: 'error',
    });
    expect(banned.status).toBe(201);

    ctx.doc = await createDocument(ctx.agent, ctx.projectId);
    ctx.docId = ctx.doc.id;
  });

  afterAll(async () => {
    await ctx.stub.close();
    ctx.t.close();
  });

  it('refuses to generate without a configured provider and does not simulate content', async () => {
    const res = await ctx.agent.post(`/api/documents/${ctx.docId}/brief/generate`).set(HEADERS).send({});
    expect(res.status).toBe(412);
    expect(res.body.error.code).toBe('AI_NOT_CONFIGURED');
    const doc = await getDoc(ctx.agent);
    expect(doc.body.document.brief).toBeNull();
    expect(doc.body.document.sections).toHaveLength(0);
    expect(doc.body.document.stage).toBe('setup');
    expect(doc.body.document.has_provider).toBe(false);
    expect(ctx.stub.chatRequests()).toHaveLength(0);
  });

  it('configures a provider, verifies the real connection, lists models and encrypts the key', async () => {
    const provider = await configureStubProvider(ctx.agent, ctx.stub.url, { name: 'Stub Provider' });
    expect(provider).toMatchObject({ name: 'Stub Provider', kind: 'openai', is_default: true, has_key: true, api_key_masked: '••••••••1234' });
    expect(JSON.stringify(provider)).not.toContain('sk-test-secret-key');

    const row = ctx.t.instance.db.prepare('SELECT * FROM ai_providers WHERE id = ?').get(provider.id) as Record<string, string>;
    expect(row.api_key_enc).not.toContain('sk-test-secret-key');
    expect(row.api_key_enc.startsWith('v1:')).toBe(true);

    const test = await ctx.agent.post(`/api/ai/providers/${provider.id}/test`).set(HEADERS).send({});
    expect(test.status).toBe(200);
    expect(test.body.ok).toBe(true);
    expect(test.body.model).toBe('stub-model-a');
    const testRequest = ctx.stub.chatRequests().at(-1)!;
    expect((testRequest.headers as Record<string, string>).authorization).toBe('Bearer sk-test-secret-key-1234');

    const models = await ctx.agent.get(`/api/ai/providers/${provider.id}/models`);
    expect(models.status).toBe(200);
    expect(models.body.models.map((m: { id: string }) => m.id)).toEqual(['stub-model-a', 'stub-model-b']);

    const doc = await getDoc(ctx.agent);
    expect(doc.body.document.has_provider).toBe(true);
    const project = await ctx.agent.get(`/api/projects/${ctx.projectId}`);
    expect(project.body.project.knowledge_count).toBe(3);
  });

  it('generates a validated brief grounded in knowledge, rules and banned words', async () => {
    ctx.stub.requests.length = 0;
    const res = await ctx.agent.post(`/api/documents/${ctx.docId}/brief/generate`).set(HEADERS).send({});
    expect(res.status).toBe(200);
    const document = res.body.document;
    ctx.brief = document.brief;
    expect(document.stage).toBe('outline');
    expect(document.brief_provider).toBe('Stub Provider');
    expect(document.brief_model).toBe('stub-model-a');
    expect(typeof document.brief_generated_at).toBe('string');
    expect(ctx.brief.recommended_title).toContain('How to Choose a Family Dentist');
    expect(ctx.brief.meta_title.length).toBeLessThanOrEqual(70);
    expect(ctx.brief.meta_description.length).toBeLessThanOrEqual(170);
    expect(ctx.brief.outline).toHaveLength(3);
    expect(ctx.brief.research_notes[0]).toContain('Verify any pricing details');
    expect(document.sections).toHaveLength(3);
    expect(document.sections.map((s: { heading: string }) => s.heading)).toEqual(ctx.brief.outline.map((o: { heading: string }) => o.heading));
    const totalTargets = document.sections.reduce((sum: number, s: { target_words: number }) => sum + s.target_words, 0);
    expect(totalTargets).toBe(1500);
    expect(document.sections.every((s: { status: string; content_html: string }) => s.status === 'empty' && s.content_html === '')).toBe(true);
    expect(res.body.sections_created).toBe(3);
    expect(typeof res.body.duration_ms).toBe('number');

    // The prompt was grounded in the project's configuration.
    expect(ctx.stub.chatRequests()).toHaveLength(1);
    const { body, firstUser, headers } = lastChat();
    expect(firstUser).toContain('Create a complete content brief');
    expect(firstUser).toContain('The new patient exam includes X-rays');
    expect(firstUser).toContain('The clinic keeps same-week appointment slots for urgent tooth pain.');
    expect(firstUser).toContain('https://acme-dental.example/pricing');
    expect(firstUser).toContain('Express all measurements in metric units.');
    expect(firstUser).toContain('"tooth taxi"');
    expect(firstUser).toContain('mobile dental clinic');
    expect(firstUser).toContain('Acme Dental Studio');
    expect(firstUser).toContain('How to Choose a Family Dentist');
    expect(firstUser).not.toContain('SECRETDRAFTFACT');
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(headers.authorization).toBe('Bearer sk-test-secret-key-1234');
    const system = String((body.messages ?? []).find((m) => m.role === 'system')?.content ?? '');
    expect(system).toContain('Never invent statistics');
  });

  it('lets the writer edit the brief without touching outline sections', async () => {
    const edited = {
      ...ctx.brief,
      recommended_title: 'Choosing a Family Dentist: The Complete Checklist',
      meta_title: 'Choosing a Family Dentist: The Complete Checklist for Busy Parents',
      meta_description:
        'A long description that runs past the recommended length so the server has to trim it cleanly at a word boundary rather than in the middle of a word or sentence. Parents can also use it when comparing local clinics and checking what each visit includes.',
      slug: 'Choose a Family Dentist Now!',
      angle: 'A checklist-first guide for busy parents.',
      secondary_keywords: ['family dentist', 'Preventive dental care'],
      research_notes: ['Confirm the fee schedule with the clinic.'],
    };
    const before = (await getDoc(ctx.agent)).body.document;
    const res = await ctx.agent.put(`/api/documents/${ctx.docId}/brief`).set(HEADERS).send(edited);
    expect(res.status).toBe(200);
    const brief = res.body.document.brief;
    expect(brief.recommended_title).toBe('Choosing a Family Dentist: The Complete Checklist');
    expect(brief.meta_title.length).toBeLessThanOrEqual(70);
    expect(brief.meta_description.length).toBeLessThanOrEqual(170);
    expect(brief.meta_description.endsWith('…')).toBe(true);
    expect(brief.slug).toBe('choose-a-family-dentist-now');
    expect(brief.secondary_keywords).toEqual(['family dentist', 'Preventive dental care']);
    expect(brief.angle).toBe('A checklist-first guide for busy parents.');
    expect(res.body.document.sections).toHaveLength(3);
    expect(res.body.document.sections.map((s: { id: string }) => s.id)).toEqual(before.sections.map((s: { id: string }) => s.id));
    // Editing the brief does not erase AI provenance.
    expect(res.body.document.brief_generated_at).toBe(before.brief_generated_at);
    ctx.brief = brief;

    const invalid = await ctx.agent.put(`/api/documents/${ctx.docId}/brief`).set(HEADERS).send({ ...edited, recommended_title: '' });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('supports manual outline editing: add, insert, update, reorder, delete', async () => {
    let doc = (await getDoc(ctx.agent)).body.document;
    const [s1, s2, s3] = doc.sections;

    // Insert a new section at index 1.
    const added = await ctx.agent.post(`/api/documents/${ctx.docId}/sections`).set(HEADERS).send({
      heading: 'Questions to Ask Before You Book',
      level: 2,
      summary: 'Practical questions for the first call.',
      key_points: ['Ask about emergency cover', 'Ask who does the treatment'],
      keywords: ['questions to ask', 'family dentist'],
      target_words: 300,
      position: 1,
    });
    expect(added.status).toBe(201);
    const s4 = added.body.section;
    expect(s4.position).toBe(1);
    expect(added.body.sections.map((s: { id: string }) => s.id)).toEqual([s1.id, s4.id, s2.id, s3.id]);

    // Update section fields.
    const patched = await ctx.agent.patch(`/api/sections/${s4.id}`).set(HEADERS).send({
      heading: 'Questions to Ask Before Booking',
      level: 3,
      summary: 'Updated summary.',
      key_points: ['One', 'Two', 'one '],
      keywords: ['questions to ask', 'questions to ask'],
      target_words: 280,
    });
    expect(patched.status).toBe(200);
    expect(patched.body.section).toMatchObject({ heading: 'Questions to Ask Before Booking', level: 3, summary: 'Updated summary.', target_words: 280 });
    expect(patched.body.section.key_points).toEqual(['One', 'Two']);
    expect(patched.body.section.keywords).toEqual(['questions to ask']);

    // Validation errors.
    expect((await ctx.agent.patch(`/api/sections/${s4.id}`).set(HEADERS).send({ heading: '' })).status).toBe(400);
    expect((await ctx.agent.patch(`/api/sections/${s4.id}`).set(HEADERS).send({ level: 5 })).status).toBe(400);
    expect((await ctx.agent.post(`/api/documents/${ctx.docId}/sections`).set(HEADERS).send({ heading: '' })).status).toBe(400);

    // Reorder: move the new section to the end.
    const order = [s1.id, s2.id, s3.id, s4.id];
    const reordered = await ctx.agent.post(`/api/documents/${ctx.docId}/sections/reorder`).set(HEADERS).send({ ids: order });
    expect(reordered.status).toBe(200);
    expect(reordered.body.sections.map((s: { id: string; position: number }) => [s.id, s.position])).toEqual(order.map((id, index) => [id, index]));

    // Invalid reorders are rejected.
    expect((await ctx.agent.post(`/api/documents/${ctx.docId}/sections/reorder`).set(HEADERS).send({ ids: [s1.id, s2.id] })).status).toBe(400);
    expect((await ctx.agent.post(`/api/documents/${ctx.docId}/sections/reorder`).set(HEADERS).send({ ids: [s1.id, s1.id, s2.id, s3.id] })).status).toBe(400);

    // Add a throwaway section then delete it; positions are compacted.
    const temp = await ctx.agent.post(`/api/documents/${ctx.docId}/sections`).set(HEADERS).send({ heading: 'Temporary section' });
    expect(temp.status).toBe(201);
    expect(temp.body.section.level).toBe(2);
    expect(temp.body.section.target_words).toBe(300);
    const removed = await ctx.agent.delete(`/api/sections/${temp.body.section.id}`).set(HEADERS);
    expect(removed.status).toBe(200);
    doc = (await getDoc(ctx.agent)).body.document;
    expect(doc.sections.map((s: { id: string; position: number }) => [s.id, s.position])).toEqual(order.map((id, index) => [id, index]));
  });

  it('generates a section through the real provider call and saves sanitized HTML with a word count', async () => {
    ctx.stub.requests.length = 0;
    const doc = (await getDoc(ctx.agent)).body.document;
    const first = doc.sections[0];
    const res = await ctx.agent.post(`/api/sections/${first.id}/generate`).set(HEADERS).send({ mode: 'generate' });
    expect(res.status).toBe(200);
    expect(res.body.provider).toBe('Stub Provider');
    expect(res.body.model).toBe('stub-model-a');
    expect(res.body.retried_for_banned_words).toBe(false);
    expect(res.body.issues.filter((i: { type: string }) => i.type === 'banned_word')).toHaveLength(0);
    const section = res.body.section;
    expect(section.status).toBe('generated');
    expect(section.generation_mode).toBe('generate');
    expect(section.generated_model).toBe('stub-model-a');
    expect(section.content_html).toContain('<p>');
    expect(section.content_html).toContain('<h3>Practical steps</h3>');
    expect(section.content_html).toContain('<ul>');
    expect(section.content_html).not.toContain('<script');
    expect(section.word_count).toBeGreaterThan(80);
    expect(Math.abs(section.word_count - first.target_words) / first.target_words).toBeLessThan(0.3);

    expect(ctx.stub.chatRequests()).toHaveLength(1);
    const { firstUser, body } = lastChat();
    expect(firstUser).toContain('Write the body copy for the current section');
    expect(firstUser).toContain(`Heading: ${first.heading}`);
    expect(firstUser).toContain('>>> CURRENT SECTION <<<');
    expect(firstUser).toContain('The new patient exam includes X-rays');
    expect(firstUser).toContain('Express all measurements in metric units.');
    expect(firstUser).toContain('"tooth taxi"');
    expect(firstUser).toContain('A checklist-first guide for busy parents.');
    expect(firstUser).not.toContain('SECRETDRAFTFACT');
    expect(body.response_format).toBeUndefined();

    // Persisted.
    const fresh = (await getDoc(ctx.agent)).body.document;
    const saved = fresh.sections.find((s: { id: string }) => s.id === first.id);
    expect(saved.content_html).toBe(section.content_html);
    expect(saved.word_count).toBe(section.word_count);
    expect(fresh.sections_with_content).toBe(1);
    expect(fresh.stage).toBe('writing');
    expect(fresh.total_words).toBe(section.word_count);
  });

  it('feeds the previous section text and writer instructions into the next section prompt', async () => {
    const doc = (await getDoc(ctx.agent)).body.document;
    const second = doc.sections[1];
    ctx.stub.requests.length = 0;
    const res = await ctx.agent
      .post(`/api/sections/${second.id}/generate`)
      .set(HEADERS)
      .send({ mode: 'generate', instructions: 'Mention the new patient exam offer once.' });
    expect(res.status).toBe(200);
    const { firstUser } = lastChat();
    expect(firstUser).toContain('End of the previous section');
    expect(firstUser).toContain('A clear plan helps the team focus');
    expect(firstUser).toContain('Mention the new patient exam offer once.');
    expect(firstUser).toContain(`Heading: ${second.heading}`);
    expect(res.body.section.content_html).toContain('This section covers how to plan your family dentist work');
  });

  it('retries once when banned words appear and reports any that remain', async () => {
    const doc = (await getDoc(ctx.agent)).body.document;
    const third = doc.sections[2];

    // Case 1: first draft uses "unlock"; the corrective retry produces a clean draft.
    ctx.stub.handler = (reqCtx) => {
      const lastUser = lastUserText(reqCtx.body);
      if (/Write the body copy for the current section/i.test(lastUser) && !/banned words or phrases:/i.test(lastUser)) {
        const normal = defaultStubHandler(reqCtx);
        const body = normal.body as { choices: { message: { content: string } }[] };
        body.choices[0].message.content = `<p>Unlock better dental visits with a simple plan.</p>${body.choices[0].message.content}`;
        return normal;
      }
      return defaultStubHandler(reqCtx);
    };
    ctx.stub.requests.length = 0;
    const res = await ctx.agent.post(`/api/sections/${third.id}/generate`).set(HEADERS).send({ mode: 'generate' });
    expect(res.status).toBe(200);
    expect(res.body.retried_for_banned_words).toBe(true);
    expect(ctx.stub.chatRequests()).toHaveLength(2);
    const retryBody = ctx.stub.chatRequests()[1].body as StubRequestBody;
    expect(retryBody.messages?.some((m) => m.role === 'assistant')).toBe(true);
    expect(lastUserText(retryBody)).toContain('banned words or phrases');
    expect(lastUserText(retryBody)).toContain('unlock');
    expect(res.body.section.content_html).not.toMatch(/unlock/i);
    expect(res.body.section.content_html).toContain('This corrected draft follows every rule');
    expect(res.body.issues.filter((i: { type: string }) => i.type === 'banned_word')).toHaveLength(0);

    // Case 2: the model keeps using banned words; the section is saved and the issues are reported honestly.
    ctx.stub.handler = (reqCtx) => {
      if (/Write the body copy for the current section/i.test(firstUserText(reqCtx.body))) {
        return {
          status: 200,
          body: {
            model: 'stubborn-model',
            choices: [{ message: { role: 'assistant', content: '<p>We unlock seamless growth for every clinic.</p>' }, finish_reason: 'stop' }],
            usage: {},
          },
        };
      }
      return defaultStubHandler(reqCtx);
    };
    ctx.stub.requests.length = 0;
    const res2 = await ctx.agent.post(`/api/sections/${third.id}/generate`).set(HEADERS).send({ mode: 'generate' });
    expect(res2.status).toBe(200);
    expect(res2.body.retried_for_banned_words).toBe(true);
    expect(ctx.stub.chatRequests()).toHaveLength(2);
    expect(res2.body.model).toBe('stubborn-model');
    const bannedIssues = res2.body.issues.filter((i: { type: string }) => i.type === 'banned_word');
    expect(bannedIssues.map((i: { term: string }) => i.term).sort()).toEqual(['seamless', 'unlock']);
    expect(bannedIssues.every((i: { message: string }) => i.message.includes('Try instead'))).toBe(true);
    expect(res2.body.section.content_html).toContain('unlock seamless growth');
    ctx.stub.handler = defaultStubHandler;
  });

  it('rewrites using the current editor HTML plus instructions, and rejects rewriting an empty section', async () => {
    const doc = (await getDoc(ctx.agent)).body.document;
    const first = doc.sections[0];
    ctx.stub.requests.length = 0;
    const res = await ctx.agent.post(`/api/sections/${first.id}/generate`).set(HEADERS).send({
      mode: 'rewrite',
      current_html: '<p>Draft with a <strong>local edit marker</strong> that was never saved.</p>',
      instructions: 'Tighten the opening paragraph.',
    });
    expect(res.status).toBe(200);
    expect(res.body.section.generation_mode).toBe('rewrite');
    expect(res.body.section.status).toBe('generated');
    expect(res.body.section.content_html).toContain('This rewritten draft keeps the accurate points');
    const { firstUser } = lastChat();
    expect(firstUser).toContain('## Existing draft of this section');
    expect(firstUser).toContain('local edit marker');
    expect(firstUser).toContain('Tighten the opening paragraph.');
    // The stored section text is not used for a rewrite; only the draft sent by the editor is.
    expect(firstUser).not.toContain('This section covers');
    expect(firstUser).not.toContain('Practical steps');

    // An empty section cannot be rewritten.
    const empty = await ctx.agent.post(`/api/documents/${ctx.docId}/sections`).set(HEADERS).send({ heading: 'Empty section for rewrite check' });
    ctx.stub.requests.length = 0;
    const rewriteEmpty = await ctx.agent.post(`/api/sections/${empty.body.section.id}/generate`).set(HEADERS).send({ mode: 'rewrite' });
    expect(rewriteEmpty.status).toBe(409);
    expect(rewriteEmpty.body.error.code).toBe('NOTHING_TO_REWRITE');
    expect(ctx.stub.chatRequests()).toHaveLength(0);
    await ctx.agent.delete(`/api/sections/${empty.body.section.id}`).set(HEADERS);
  });

  it('strips fabricated links from generated content but keeps knowledge-base and project links', async () => {
    const doc = (await getDoc(ctx.agent)).body.document;
    const first = doc.sections[0];
    ctx.stub.handler = (reqCtx) => {
      if (/Write the body copy for the current section/i.test(lastUserText(reqCtx.body))) {
        return {
          status: 200,
          body: {
            model: 'stub-model-a',
            choices: [
              {
                message: {
                  role: 'assistant',
                  content:
                    '<p>See <a href="https://fake-research.example/study">this study</a> and our <a href="https://acme-dental.example/pricing">pricing page</a>. Also read https://another-fake.example/article and <a href="https://acme-dental.example/team">meet the team</a>.</p>',
                },
                finish_reason: 'stop',
              },
            ],
            usage: {},
          },
        };
      }
      return defaultStubHandler(reqCtx);
    };
    const res = await ctx.agent.post(`/api/sections/${first.id}/generate`).set(HEADERS).send({ mode: 'generate' });
    expect(res.status).toBe(200);
    const html = res.body.section.content_html as string;
    expect(html).not.toContain('fake-research.example');
    expect(html).not.toContain('another-fake.example');
    expect(html).toContain('this study');
    expect(html).toContain('[unverified link removed]');
    expect(html).toContain('href="https://acme-dental.example/pricing"');
    expect(html).toContain('href="https://acme-dental.example/team"');
    expect(html).toContain('rel="noopener noreferrer nofollow"');
    ctx.stub.handler = defaultStubHandler;
  });

  it('autosaves section content, sanitizes unsafe HTML and recomputes word count', async () => {
    const doc = (await getDoc(ctx.agent)).body.document;
    const second = doc.sections[1];
    const third = doc.sections[2];
    const thirdBefore = third.updated_at;

    const patched = await ctx.agent.patch(`/api/sections/${second.id}`).set(HEADERS).send({
      content_html: '<p>Hello <strong>world</strong> from the <em>editor</em>.</p><script>alert("xss")</script><a href="javascript:alert(1)">bad link</a><p onclick="steal()">Second paragraph &amp; more.</p>',
      content_json: { type: 'doc', content: [{ type: 'paragraph' }] },
    });
    expect(patched.status).toBe(200);
    const updated = patched.body.section;
    expect(updated.content_html).not.toMatch(/script|onclick|javascript/i);
    expect(updated.content_html).toContain('<strong>world</strong>');
    expect(updated.content_html).toContain('Second paragraph &amp; more.');
    // Hello world from the editor. bad link + Second paragraph & more. = 10 words
    expect(updated.word_count).toBe(10);
    expect(updated.status).toBe('edited');
    expect(updated.content_json).toEqual({ type: 'doc', content: [{ type: 'paragraph' }] });

    // Other sections are untouched by the autosave.
    const after = (await getDoc(ctx.agent)).body.document;
    expect(after.sections[2].updated_at).toBe(thirdBefore); // unaffected by the save on section 2
    expect(after.sections[2].content_html).toBe(third.content_html);

    // Clearing content marks it as empty again.
    const cleared = await ctx.agent.patch(`/api/sections/${second.id}`).set(HEADERS).send({ content_html: '<p></p>', content_json: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body.section).toMatchObject({ status: 'empty', word_count: 0, content_html: '', content_json: null });

    // Restore meaningful content for later steps.
    const restored = await ctx.agent.patch(`/api/sections/${second.id}`).set(HEADERS).send({
      content_html: '<p>Restored paragraph with a <a href="https://acme-dental.example/team">team page link</a> and enough words to count.</p>',
      content_json: { type: 'doc', content: [] },
    });
    expect(restored.body.section.word_count).toBe(12);
    expect(restored.body.section.status).toBe('edited');
  });

  it('exports the saved document as Markdown and HTML', async () => {
    const mdRes = await ctx.agent.get(`/api/documents/${ctx.docId}/export?format=md`);
    expect(mdRes.status).toBe(200);
    expect(mdRes.headers['content-type']).toContain('text/markdown');
    expect(mdRes.headers['content-disposition']).toContain('attachment; filename="choose-a-family-dentist-now.md"');
    const md = mdRes.text;
    expect(md.startsWith('---\n')).toBe(true);
    expect(md).toContain('title: "Choosing a Family Dentist: The Complete Checklist"');
    expect(md).toContain('slug: "choose-a-family-dentist-now"');
    expect(md).toContain('primary_keyword: "family dentist"');
    expect(md).toContain('# Choosing a Family Dentist: The Complete Checklist');
    expect(md).toContain('## What family dentist Means in Practice');
    expect(md).toContain('See this study and our [pricing page](https://acme-dental.example/pricing).');
    expect(md).toContain('unverified link removed');
    expect(md).toContain('## How to Plan Your family dentist Work');
    expect(md).toContain('Restored paragraph with a');
    expect(md).toContain('## A Reusable Review Checklist');
    // Still-empty sections and disabled knowledge are not part of the export.
    expect(md).not.toContain('Questions to Ask Before Booking');
    expect(md).not.toContain('SECRETDRAFTFACT');

    const htmlRes = await ctx.agent.get(`/api/documents/${ctx.docId}/export?format=html`);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers['content-type']).toContain('text/html');
    expect(htmlRes.headers['content-disposition']).toContain('attachment; filename="choose-a-family-dentist-now.html"');
    const html = htmlRes.text;
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain('<title>Choosing a Family Dentist: The Complete Checklist for Busy Parents</title>');
    expect(html).toContain('<h1>Choosing a Family Dentist: The Complete Checklist</h1>');
    expect(html).toContain('<h2>What family dentist Means in Practice</h2>');
    expect(html).toContain('<h2>How to Plan Your family dentist Work</h2>');
    expect(html).toContain('<h2>A Reusable Review Checklist</h2>');
    expect(html).not.toContain('Questions to Ask Before Booking');
    expect(html).not.toContain('<script');

    expect((await ctx.agent.get(`/api/documents/${ctx.docId}/export?format=pdf`)).status).toBe(400);
    expect((await ctx.otherAgent.get(`/api/documents/${ctx.docId}/export?format=md`)).status).toBe(404);
  });

  it('omits empty sections from exports and refuses to export a document with no content', async () => {
    const doc = (await getDoc(ctx.agent)).body.document;
    const fourth = doc.sections[3];
    const md = await ctx.agent.get(`/api/documents/${ctx.docId}/export?format=md`);
    expect(md.status).toBe(200);
    expect(md.text).not.toContain('## Questions to Ask Before You Book');
    await ctx.agent.patch(`/api/sections/${fourth.id}`).set(HEADERS).send({ content_html: '<p>Now written.</p>' });
    const md2 = await ctx.agent.get(`/api/documents/${ctx.docId}/export?format=md`);
    expect(md2.text).toContain('## Questions to Ask Before Booking');
    await ctx.agent.patch(`/api/sections/${fourth.id}`).set(HEADERS).send({ content_html: '<p></p>' });

    const fresh = await createDocument(ctx.agent, ctx.projectId, { title: 'Empty document', primary_keyword: 'empty keyword' });
    const res = await ctx.agent.get(`/api/documents/${fresh.id}/export?format=md`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('NOTHING_TO_EXPORT');
  });

  it('regenerates an outline with AI, refusing to wipe existing content without confirmation', async () => {
    ctx.stub.requests.length = 0;
    const blocked = await ctx.agent.post(`/api/documents/${ctx.docId}/sections/generate`).set(HEADERS).send({});
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('OUTLINE_HAS_CONTENT');
    expect(ctx.stub.chatRequests()).toHaveLength(0);

    const res = await ctx.agent.post(`/api/documents/${ctx.docId}/sections/generate`).set(HEADERS).send({ force: true });
    expect(res.status).toBe(200);
    expect(res.body.provider).toBe('Stub Provider');
    expect(res.body.model).toBe('stub-model-a');
    expect(res.body.replaced).toBe(4);
    expect(res.body.sections).toHaveLength(3);
    expect(res.body.sections.map((s: { heading: string }) => s.heading)).toEqual([
      'Start With the Reader’s Question',
      'Build the Plan Before the Draft',
      'Checklist for the Final Review',
    ]);
    expect(res.body.sections.map((s: { level: number }) => s.level)).toEqual([2, 2, 3]);
    expect(res.body.sections.every((s: { content_html: string; status: string }) => s.content_html === '' && s.status === 'empty')).toBe(true);
    expect(res.body.sections.reduce((sum: number, s: { target_words: number }) => sum + s.target_words, 0)).toBe(1500);

    const { firstUser } = lastChat();
    expect(firstUser).toContain('Design the section-by-section outline');
    expect(firstUser).toContain('A checklist-first guide for busy parents.');
    expect(firstUser).toContain('The new patient exam includes X-rays');
    expect(firstUser).toContain('Express all measurements in metric units.');

    const doc = (await getDoc(ctx.agent)).body.document;
    expect(doc.sections).toHaveLength(3);
    expect(doc.stage).toBe('outline');
    expect(doc.sections_with_content).toBe(0);
    expect((await ctx.agent.get(`/api/documents/${ctx.docId}/export?format=md`)).status).toBe(409);
  });

  it('restores the proposed outline from the brief, protecting existing content', async () => {
    const doc = (await getDoc(ctx.agent)).body.document;
    const first = doc.sections[0];
    expect((await ctx.agent.post(`/api/sections/${first.id}/generate`).set(HEADERS).send({})).status).toBe(200);

    const blocked = await ctx.agent.post(`/api/documents/${ctx.docId}/sections/from-brief`).set(HEADERS).send({});
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('OUTLINE_HAS_CONTENT');

    const restored = await ctx.agent.post(`/api/documents/${ctx.docId}/sections/from-brief`).set(HEADERS).send({ force: true });
    expect(restored.status).toBe(200);
    expect(restored.body.document.sections.map((s: { heading: string }) => s.heading)).toEqual([
      'What family dentist Means in Practice',
      'How to Plan Your family dentist Work',
      'A Reusable Review Checklist',
    ]);
    expect(restored.body.document.sections.every((s: { status: string }) => s.status === 'empty')).toBe(true);
  });

  it('reports provider failures honestly, preserves existing content and never fabricates success', async () => {
    const doc = (await getDoc(ctx.agent)).body.document;
    const section = doc.sections[0];
    // First write real content through the provider.
    expect((await ctx.agent.post(`/api/sections/${section.id}/generate`).set(HEADERS).send({})).status).toBe(200);
    const before = (await getDoc(ctx.agent)).body.document.sections[0];

    ctx.stub.handler = () => ({ status: 401, body: { error: { message: 'Incorrect API key provided: sk-***abcd' } } });
    ctx.stub.requests.length = 0;
    const failed = await ctx.agent.post(`/api/sections/${section.id}/generate`).set(HEADERS).send({});
    expect(failed.status).toBe(502);
    expect(failed.body.error.code).toBe('AI_AUTH_FAILED');
    expect(failed.body.error.message).toContain('rejected the API key');
    expect(failed.body.error.message).not.toContain('sk-test-secret-key');
    expect(ctx.stub.chatRequests()).toHaveLength(1); // auth errors are not retried

    const after = (await getDoc(ctx.agent)).body.document.sections[0];
    expect(after.content_html).toBe(before.content_html);
    expect(after.updated_at).toBe(before.updated_at);
    expect(after.status).toBe('generated');

    // Rate limit, server error and a reasoning-only reply are all surfaced, not hidden.
    for (const [status, code, expectedCode] of [
      [429, 'AI_RATE_LIMITED', 502],
      [500, 'AI_PROVIDER_ERROR', 502],
    ] as const) {
      ctx.stub.handler = () => ({ status, body: { error: { message: 'upstream problem' } } });
      const res = await ctx.agent.post(`/api/sections/${section.id}/generate`).set(HEADERS).send({});
      expect(res.status).toBe(expectedCode);
      expect(res.body.error.code).toBe(code);
    }
    ctx.stub.handler = () => ({
      status: 200,
      body: { model: 'reasoner', choices: [{ message: { role: 'assistant', content: '', reasoning_content: 'internal thoughts only' }, finish_reason: 'stop' }] },
    });
    const reasoningOnly = await ctx.agent.post(`/api/sections/${section.id}/generate`).set(HEADERS).send({});
    expect(reasoningOnly.status).toBe(502);
    expect(reasoningOnly.body.error.code).toBe('AI_EMPTY_RESPONSE');
    expect(reasoningOnly.body.error.message).toContain('internal reasoning');

    ctx.stub.handler = () => ({
      status: 200,
      body: { model: 'stub-model-a', choices: [{ message: { role: 'assistant', content: '<script>alert(1)</script>   ' }, finish_reason: 'stop' }] },
    });
    const unusable = await ctx.agent.post(`/api/sections/${section.id}/generate`).set(HEADERS).send({});
    expect(unusable.status).toBe(502);
    expect(unusable.body.error.code).toBe('AI_EMPTY_RESPONSE');

    // Existing content is still intact after every failure.
    const finalSection = (await getDoc(ctx.agent)).body.document.sections[0];
    expect(finalSection.content_html).toBe(before.content_html);
    ctx.stub.handler = defaultStubHandler;
  });

  it('fails honestly when the model returns invalid brief JSON twice, keeping the old brief', async () => {
    const docBefore = (await getDoc(ctx.agent)).body.document;
    ctx.stub.handler = (reqCtx) => {
      if (/content brief/i.test(firstUserText(reqCtx.body))) {
        return {
          status: 200,
          body: { model: 'stub-model-a', choices: [{ message: { role: 'assistant', content: 'Sorry, I cannot produce JSON today.' }, finish_reason: 'stop' }] },
        };
      }
      return defaultStubHandler(reqCtx);
    };
    ctx.stub.requests.length = 0;
    const res = await ctx.agent.post(`/api/documents/${ctx.docId}/brief/generate`).set(HEADERS).send({});
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('AI_INVALID_RESPONSE');
    expect(ctx.stub.chatRequests()).toHaveLength(2);
    const second = ctx.stub.chatRequests()[1].body as StubRequestBody;
    expect(second.messages?.some((m) => m.role === 'assistant')).toBe(true);
    expect(lastUserText(second)).toContain('not valid JSON');

    const docAfter = (await getDoc(ctx.agent)).body.document;
    expect(docAfter.brief).toEqual(docBefore.brief);
    expect(docAfter.sections.map((s: { id: string }) => s.id)).toEqual(docBefore.sections.map((s: { id: string }) => s.id));
    ctx.stub.handler = defaultStubHandler;
  });

  it('repairs a brief that fails schema validation on the first attempt', async () => {
    const fresh = await createDocument(ctx.agent, ctx.projectId, { title: 'Repair check article', primary_keyword: 'dental checkup' });
    let calls = 0;
    ctx.stub.handler = (reqCtx) => {
      if (/content brief/i.test(firstUserText(reqCtx.body))) {
        calls += 1;
        const normal = defaultStubHandler(reqCtx);
        if (calls === 1) {
          const body = normal.body as { choices: { message: { content: string } }[] };
          const parsed = JSON.parse(body.choices[0].message.content);
          parsed.outline = parsed.outline.slice(0, 1); // too few sections → schema failure
          delete parsed.angle;
          body.choices[0].message.content = JSON.stringify(parsed);
        }
        return normal;
      }
      return defaultStubHandler(reqCtx);
    };
    ctx.stub.requests.length = 0;
    const res = await ctx.agent.post(`/api/documents/${fresh.id}/brief/generate`).set(HEADERS).send({});
    expect(res.status).toBe(200);
    expect(calls).toBe(2);
    const second = ctx.stub.chatRequests()[1].body as StubRequestBody;
    expect(lastUserText(second)).toContain('did not match the required JSON structure');
    expect(res.body.document.brief.outline).toHaveLength(3);
    expect(res.body.document.sections).toHaveLength(3);
    ctx.stub.handler = defaultStubHandler;
  });

  it('isolates documents, sections and generations between users', async () => {
    const doc = (await getDoc(ctx.agent)).body.document;
    const sectionId = doc.sections[0].id;
    const other = ctx.otherAgent;

    expect((await other.get(`/api/documents/${ctx.docId}`)).status).toBe(404);
    expect((await other.patch(`/api/documents/${ctx.docId}`).set(HEADERS).send({ title: 'Hijacked' })).status).toBe(404);
    expect((await other.delete(`/api/documents/${ctx.docId}`).set(HEADERS)).status).toBe(404);
    expect((await other.post(`/api/documents/${ctx.docId}/brief/generate`).set(HEADERS).send({})).status).toBe(404);
    expect((await other.put(`/api/documents/${ctx.docId}/brief`).set(HEADERS).send({ ...ctx.brief })).status).toBe(404);
    expect((await other.post(`/api/documents/${ctx.docId}/sections`).set(HEADERS).send({ heading: 'Injected' })).status).toBe(404);
    expect((await other.post(`/api/documents/${ctx.docId}/sections/reorder`).set(HEADERS).send({ ids: [sectionId] })).status).toBe(404);
    expect((await other.post(`/api/documents/${ctx.docId}/sections/generate`).set(HEADERS).send({ force: true })).status).toBe(404);
    expect((await other.post(`/api/projects/${ctx.projectId}/documents`).set(HEADERS).send({ title: 'x', primary_keyword: 'y' })).status).toBe(404);
    expect((await other.get(`/api/documents/${ctx.docId}/export?format=md`)).status).toBe(404);
    expect((await other.patch(`/api/sections/${sectionId}`).set(HEADERS).send({ heading: 'Hijacked' })).status).toBe(404);
    expect((await other.delete(`/api/sections/${sectionId}`).set(HEADERS)).status).toBe(404);

    const before = (await getDoc(ctx.agent)).body.document;
    ctx.stub.requests.length = 0;
    expect((await other.post(`/api/sections/${sectionId}/generate`).set(HEADERS).send({})).status).toBe(404);
    expect(ctx.stub.chatRequests()).toHaveLength(0);
    const after = (await getDoc(ctx.agent)).body.document;
    expect(after.sections[0].heading).toBe(before.sections[0].heading);
    expect(after.sections[0].content_html).toBe(before.sections[0].content_html);
  });

  it('validates document setup fields and deletes documents with their sections', async () => {
    const invalid = await ctx.agent.post(`/api/projects/${ctx.projectId}/documents`).set(HEADERS).send({ title: '', primary_keyword: 'x' });
    expect(invalid.status).toBe(400);
    const invalidWords = await ctx.agent.post(`/api/projects/${ctx.projectId}/documents`).set(HEADERS).send({ title: 'x', primary_keyword: 'y', target_words: 50 });
    expect(invalidWords.status).toBe(400);

    const list = await ctx.agent.get(`/api/projects/${ctx.projectId}/documents`);
    expect(list.status).toBe(200);
    expect(list.body.documents.length).toBeGreaterThanOrEqual(2);
    const summary = list.body.documents.find((d: { id: string }) => d.id === ctx.docId);
    expect(summary).toMatchObject({ id: ctx.docId, has_brief: true, section_count: 3 });
    expect(summary.stage).toBeDefined();

    const updated = await ctx.agent.patch(`/api/documents/${ctx.docId}`).set(HEADERS).send({ title: 'Choosing a Family Dentist (Updated)', secondary_keywords: 'one, two, two' });
    expect(updated.status).toBe(200);
    expect(updated.body.document.title).toBe('Choosing a Family Dentist (Updated)');
    expect(updated.body.document.secondary_keywords).toEqual(['one', 'two']);

    const sectionCount = ctx.t.instance.db.prepare('SELECT COUNT(*) AS c FROM sections WHERE document_id = ?').get(ctx.docId) as { c: number };
    expect(sectionCount.c).toBe(3);
    const removed = await ctx.agent.delete(`/api/documents/${ctx.docId}`).set(HEADERS);
    expect(removed.status).toBe(200);
    expect((await ctx.agent.get(`/api/documents/${ctx.docId}`)).status).toBe(404);
    const remaining = ctx.t.instance.db.prepare('SELECT COUNT(*) AS c FROM sections WHERE document_id = ?').get(ctx.docId) as { c: number };
    expect(remaining.c).toBe(0);
  });
});
