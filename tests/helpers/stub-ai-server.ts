/**
 * TEST-ONLY OpenAI-compatible stub server.
 *
 * It exists solely so automated tests (Vitest API tests and the Playwright E2E run) can
 * verify the real HTTP provider integration end to end without using a paid API key.
 * Application code never imports this file and there is no way to enable it at runtime.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface StubChatMessage {
  role: string;
  content: unknown;
}

export interface StubRequestBody {
  model?: string;
  messages?: StubChatMessage[];
  [key: string]: unknown;
}

export interface StubRequestRecord {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: unknown;
}

export interface StubResult {
  status?: number;
  body?: unknown;
}

export type StubHandler = (ctx: {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: StubRequestBody;
}) => StubResult | Promise<StubResult>;

export interface StubAiServer {
  url: string;
  port: number;
  requests: StubRequestRecord[];
  handler: StubHandler;
  defaultHandler: StubHandler;
  reset(): void;
  chatRequests(): StubRequestRecord[];
  close(): Promise<void>;
}

function messageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string' ? (part as { text: string }).text : ''))
      .join('');
  }
  return '';
}

const BODY_SENTENCES = [
  'A clear plan helps the team focus on the work that moves the project forward.',
  'Start by writing down the goal in one sentence that a new colleague could understand.',
  'Review each draft against the audience question before adding more detail.',
  'Good structure matters more than clever phrasing because readers scan for answers.',
  'Keep each paragraph short and give every list a short lead-in sentence.',
  'When a claim needs a number, confirm the source first and cite it only when it is verified.',
  'Ask a colleague to read the section aloud and mark any sentence that sounds vague.',
];

function buildSectionHtml(heading: string, targetWords: number, variant = ''): string {
  const safeTarget = Math.max(40, Math.min(Number.isFinite(targetWords) ? targetWords : 150, 900));
  const paragraphs: string[] = [];
  const intro = `${variant ? `${variant} ` : ''}This section covers ${heading.toLowerCase()} with practical guidance the reader can apply right away.`;
  const sentences: string[] = [intro];
  let words = intro.split(/\s+/).length;
  let index = 0;
  while (words < safeTarget * 0.92 && index < 60) {
    const sentence = BODY_SENTENCES[index % BODY_SENTENCES.length];
    sentences.push(sentence);
    words += sentence.split(/\s+/).length;
    index += 1;
  }
  paragraphs.push(`<p>${sentences.slice(0, 3).join(' ')}</p>`);
  paragraphs.push('<h3>Practical steps</h3>');
  paragraphs.push(
    '<ul><li>Define the outcome in one clear sentence.</li><li>List the facts you can verify and mark the rest for review.</li><li>Edit each paragraph so the main point comes first.</li></ul>',
  );
  const remaining = sentences.slice(3);
  if (remaining.length > 0) paragraphs.push(`<p>${remaining.join(' ')}</p>`);
  return paragraphs.join('\n');
}

function extractLine(text: string, label: string): string {
  const match = new RegExp(`^${label}:\\s*(.+)$`, 'm').exec(text);
  return match ? match[1].trim() : '';
}

function buildBrief(userText: string): Record<string, unknown> {
  const title = extractLine(userText, 'Working title') || 'Untitled guide';
  const keyword = extractLine(userText, 'Primary keyword') || 'primary topic';
  const targetMatch = /^Target word count:\s*(\d+)/m.exec(userText);
  const target = targetMatch ? Number(targetMatch[1]) : 1500;
  const first = Math.round(target * 0.4);
  const second = Math.round(target * 0.35);
  const third = Math.max(80, target - first - second);
  return {
    recommended_title: `${title}: A Practical Guide`,
    meta_title: `${title} | Practical Guide`.slice(0, 70),
    meta_description: `A practical, example-led guide to ${keyword} for teams who want a clear process they can follow.`.slice(0, 170),
    slug: 'practical-guide',
    search_intent_summary: `The searcher wants a practical explanation of ${keyword} and a process they can follow.`,
    audience_summary: 'Team leads and practitioners who need a clear, reliable process.',
    angle: 'A step-by-step, example-led explanation that avoids hype.',
    hook: 'Most teams skip the planning step, then wonder why the draft drifts.',
    tone_guidance: 'Direct, practical and confident without hype.',
    primary_keyword: keyword,
    secondary_keywords: ['planning checklist', 'review process'],
    entities_or_terms: [keyword, 'content brief', 'editorial review'],
    key_points: [
      `Explain what ${keyword} means in practice.`,
      'Show how to plan the work before drafting.',
      'Describe a review process that catches vague claims.',
      'Give a checklist the reader can reuse.',
    ],
    questions_to_answer: [
      `What does ${keyword} involve?`,
      'How do you plan the work?',
      'Which mistakes should you avoid?',
    ],
    cta_suggestion: 'Book a short call to review your current process.',
    research_notes: ['Verify any pricing details with the client before publishing.'],
    outline: [
      {
        heading: `What ${keyword} Means in Practice`,
        level: 2,
        summary: 'Define the topic and why it matters to the reader.',
        key_points: ['Define the term', 'Explain who it helps'],
        keywords: [keyword],
        target_words: first,
      },
      {
        heading: `How to Plan Your ${keyword} Work`,
        level: 2,
        summary: 'Walk through a planning sequence.',
        key_points: ['Set a single goal', 'Collect verified facts'],
        keywords: ['planning checklist'],
        target_words: second,
      },
      {
        heading: 'A Reusable Review Checklist',
        level: 2,
        summary: 'Give the reader a checklist to reuse.',
        key_points: ['Check clarity', 'Check facts'],
        keywords: ['review process'],
        target_words: third,
      },
    ],
  };
}

function buildOutline(userText: string): Record<string, unknown> {
  const targetMatch = /^Target word count:\s*(\d+)/m.exec(userText);
  const target = targetMatch ? Number(targetMatch[1]) : 1500;
  const first = Math.round(target * 0.3);
  const second = Math.round(target * 0.4);
  const third = Math.max(80, target - first - second);
  return {
    sections: [
      {
        heading: 'Start With the Reader’s Question',
        level: 2,
        summary: 'Open with the specific question the reader is trying to answer.',
        key_points: ['Name the reader’s problem', 'State what the piece will deliver'],
        keywords: ['reader question'],
        target_words: first,
      },
      {
        heading: 'Build the Plan Before the Draft',
        level: 2,
        summary: 'Explain the planning sequence and the facts to collect.',
        key_points: ['Set one clear goal', 'List verified facts'],
        keywords: ['planning checklist'],
        target_words: second,
      },
      {
        heading: 'Checklist for the Final Review',
        level: 3,
        summary: 'Give a short checklist that sits under the planning section.',
        key_points: ['Check clarity', 'Check facts'],
        keywords: ['review process'],
        target_words: third,
      },
    ],
  };
}

function chatCompletion(model: string, content: string): Record<string, unknown> {
  return {
    id: 'chatcmpl-stub',
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content },
        finish_reason: 'stop',
      },
    ],
    usage: { prompt_tokens: 100, completion_tokens: Math.max(1, Math.round(content.length / 4)), total_tokens: 120 },
  };
}

export function defaultStubHandler(ctx: {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: StubRequestBody;
}): StubResult {
  const { method, path, body } = ctx;
  if (method === 'GET' && /\/models\/?$/.test(path)) {
    return { status: 200, body: { object: 'list', data: [{ id: 'stub-model-a' }, { id: 'stub-model-b' }] } };
  }
  if (method === 'POST' && /\/chat\/completions\/?$/.test(path)) {
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const model = typeof body.model === 'string' && body.model ? body.model : 'stub-model-a';
    if (!Array.isArray(body.messages) || !body.model) {
      return { status: 400, body: { error: { message: 'messages and model are required' } } };
    }
    const systemText = messages.filter((m) => m.role === 'system').map((m) => messageText(m.content)).join('\n');
    const userTexts = messages.filter((m) => m.role === 'user').map((m) => messageText(m.content));
    const userText = userTexts[0] ?? '';
    const lastUser = userTexts[userTexts.length - 1] ?? '';
    const all = `${systemText}\n${userText}`;

    if (/banned words or phrases:/i.test(lastUser) && messages.length > 2) {
      return { status: 200, body: chatCompletion(model, '<p>This corrected draft follows every rule and avoids the flagged phrasing while keeping the practical guidance intact.</p>') };
    }
    if (/content brief/i.test(all) && /recommended_title/.test(userText)) {
      return { status: 200, body: chatCompletion(model, JSON.stringify(buildBrief(userText))) };
    }
    if (/Design the section-by-section outline/i.test(userText)) {
      return { status: 200, body: chatCompletion(model, JSON.stringify(buildOutline(userText))) };
    }
    if (/Write the body copy for the current section/i.test(userText)) {
      const heading = extractLine(userText, 'Heading') || 'Section body';
      const targetMatch = /^Target length: about (\d+) words/m.exec(userText);
      const target = targetMatch ? Number(targetMatch[1]) : 200;
      const rewrite = /## Existing draft of this section/.test(userText);
      return { status: 200, body: chatCompletion(model, buildSectionHtml(heading, target, rewrite ? 'This rewritten draft keeps the accurate points and tightens the structure.' : '')) };
    }
    return { status: 200, body: chatCompletion(model, 'OK') };
  }
  return { status: 404, body: { error: { message: `Unknown stub route ${method} ${path}` } } };
}

export async function createStubAiServer(port = 0): Promise<StubAiServer> {
  const requests: StubRequestRecord[] = [];
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let parsed: unknown = null;
      if (raw) {
        try {
          parsed = JSON.parse(raw);
        } catch {
          parsed = raw;
        }
      }
      const record: StubRequestRecord = {
        method: req.method ?? 'GET',
        path: req.url ?? '/',
        headers: req.headers,
        body: parsed,
      };
      requests.push(record);
      Promise.resolve()
        .then(() => stub.handler({ method: record.method, path: record.path, headers: record.headers, body: (parsed ?? {}) as StubRequestBody }))
        .then((result) => {
          const status = result.status ?? 200;
          res.statusCode = status;
          res.setHeader('content-type', 'application/json');
          res.end(result.body === undefined ? '' : typeof result.body === 'string' ? result.body : JSON.stringify(result.body));
        })
        .catch((error: unknown) => {
          res.statusCode = 500;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ error: { message: error instanceof Error ? error.message : 'stub failure' } }));
        });
    });
  });

  const stub: StubAiServer = {
    url: '',
    port: 0,
    requests,
    handler: defaultStubHandler,
    defaultHandler: defaultStubHandler,
    reset() {
      requests.length = 0;
      stub.handler = defaultStubHandler;
    },
    chatRequests() {
      return requests.filter((request) => /\/chat\/completions\/?$/.test(request.path));
    },
    close() {
      return new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };

  await new Promise<void>((resolve) => {
    server.listen(port, '127.0.0.1', () => resolve());
  });
  const address = server.address() as AddressInfo;
  stub.port = address.port;
  stub.url = `http://127.0.0.1:${address.port}/v1`;
  return stub;
}
