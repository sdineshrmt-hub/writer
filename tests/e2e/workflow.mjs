/**
 * Playwright end-to-end verification of the complete RankMeTop Writer MVP workflow.
 *
 * Runs against a production build (`dist/server/index.js` + `dist/client`) with a temporary
 * SQLite database and the TEST-ONLY local AI stub server (tests/e2e/stub-server.ts). No real
 * provider credentials are used; the app really calls the stub over HTTP through the same
 * OpenAI-compatible adapter it uses in production.
 *
 * Usage: npm run build && npm run test:e2e
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const here = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(here, '../..');
const artifactsDir = path.join(here, '.artifacts');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const runDir = path.join(artifactsDir, stamp);
mkdirSync(runDir, { recursive: true });

const serverEntry = path.join(rootDir, 'dist', 'server', 'index.js');
if (!existsSync(serverEntry)) {
  console.error('dist/server/index.js is missing. Run `npm run build` (or `npm run verify`) first.');
  process.exit(1);
}
const clientEntry = path.join(rootDir, 'dist', 'client', 'index.html');
if (!existsSync(clientEntry)) {
  console.error('dist/client/index.html is missing. Run `npm run build` (or `npm run verify`) first.');
  process.exit(1);
}

const email = `e2e-${Date.now()}@example.com`;
const password = 'WriterPass!2027';
const projectName = 'Acme Dental Studio';
const docTitle = 'New patient dental exam cost';
const stubBase = 'http://127.0.0.1';

const shots = [];
const downloads = [];
const steps = [];
const pageErrors = [];
const consoleErrors = [];
const children = new Set();
let browser = null;
let serverLog = '';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function assert(condition, message) {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHttp(url, timeoutMs = 25000) {
  const started = Date.now();
  let lastError = null;
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
      lastError = new Error(`HTTP ${res.status}`);
    } catch (error) {
      lastError = error;
    }
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${url}: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
}

function spawnChild(command, args, options = {}) {
  const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], ...options });
  children.add(child);
  child.on('exit', () => children.delete(child));
  return child;
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  const timer = setTimeout(() => {
    try {
      child.kill('SIGKILL');
    } catch {
      // ignore
    }
  }, 4000);
  try {
    await once(child, 'exit');
  } catch {
    // ignore
  }
  clearTimeout(timer);
}

async function startStub() {
  const port = await freePort();
  const child = spawnChild(process.execPath, ['--import', 'tsx', path.join(here, 'stub-server.ts'), String(port)], {
    cwd: rootDir,
    env: { ...process.env },
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += String(chunk);
  });
  const ready = await new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => reject(new Error(`Stub AI server did not start in time.\n${stderr}`)), 20000);
    child.stdout.on('data', (chunk) => {
      buffer += String(chunk);
      const match = /STUB_READY (\S+)/.exec(buffer);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Stub AI server exited early (code ${code}).\n${stderr}`));
    });
  });
  return { child, url: ready, port };
}

async function startServer(port, dataDir) {
  const child = spawnChild(process.execPath, [serverEntry], {
    cwd: rootDir,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      WRITER_DATA_DIR: dataDir,
      WRITER_DB_PATH: path.join(dataDir, 'writer.db'),
      WRITER_ENCRYPTION_KEY: 'e2e-test-encryption-key-not-a-real-secret',
      WRITER_AI_TIMEOUT_MS: '20000',
    },
  });
  child.stdout.on('data', (chunk) => {
    serverLog += String(chunk);
  });
  child.stderr.on('data', (chunk) => {
    serverLog += String(chunk);
  });
  await waitForHttp(`http://127.0.0.1:${port}/api/health`);
  return child;
}

async function stubControl(base, payload) {
  const res = await fetch(`${base}/__control`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`Stub control failed: ${res.status}`);
  return res.json();
}

async function runStep(label, fn) {
  const started = Date.now();
  process.stdout.write(`• ${label} … `);
  try {
    await fn();
  } catch (error) {
    console.log('FAILED');
    if (page) {
      try {
        const target = path.join(runDir, 'failure.png');
        await page.screenshot({ path: target, fullPage: false });
        console.log(`  Failure screenshot: ${path.relative(rootDir, target)}`);
        const alerts = await page.locator('[role="alert"]').allInnerTexts().catch(() => []);
        if (alerts.length) console.log(`  Visible alerts: ${JSON.stringify(alerts)}`);
        const dialogs = await page.locator('[role="dialog"]').allInnerTexts().catch(() => []);
        if (dialogs.length) console.log(`  Open dialogs: ${JSON.stringify(dialogs.slice(0, 2))}`);
      } catch {
        // ignore screenshot diagnostics
      }
    }
    throw error;
  }
  const ms = Date.now() - started;
  steps.push({ label, ms });
  console.log(`ok (${(ms / 1000).toFixed(1)}s)`);
}

let page = null;

async function shot(name, fullPage = false) {
  const target = path.join(runDir, name);
  // Let entry animations (modals, toasts, alerts) settle so the evidence shows the real UI.
  await sleep(350);
  if (fullPage) await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: target, fullPage });
  shots.push(path.relative(rootDir, target));
}

async function saveDownload(download, name) {
  const target = path.join(runDir, name);
  await download.saveAs(target);
  downloads.push({ name, suggested: download.suggestedFilename(), path: target });
  return readFileSync(target, 'utf8');
}

async function waitSaved(timeout = 8000) {
  await page.locator('.write-footer').getByText('All changes saved').waitFor({ timeout });
}

async function main() {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'writer-e2e-'));
  const stub = await startStub();
  let serverPort = await freePort();
  let baseUrl = `http://127.0.0.1:${serverPort}`;
  let server = await startServer(serverPort, dataDir);

  browser = await chromium.launch({ channel: 'chrome', headless: true }).catch(() =>
    chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true }),
  );
  const context = await browser.newContext({
    viewport: { width: 1440, height: 960 },
    acceptDownloads: true,
  });
  page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on('pageerror', (error) => pageErrors.push(String(error)));
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    // Expected 4xx responses (deliberate failure checks) are logged by Chrome as resource errors.
    if (/Failed to load resource/.test(text)) return;
    consoleErrors.push(text);
  });
  page.on('dialog', (dialog) => dialog.accept());

  try {
    await runStep('Register a new account', async () => {
      await page.goto(`${baseUrl}/register`);
      await page.getByLabel('Name', { exact: true }).fill('Ada Writer');
      await page.getByLabel('Email', { exact: true }).fill(email);
      await page.getByLabel('Password', { exact: true }).fill(password);
      await page.getByLabel('Confirm password', { exact: true }).fill(password);
      await page.getByRole('button', { name: /Create account/ }).click();
      await page.waitForURL(`${baseUrl}/`);
      await page.getByRole('heading', { name: 'Projects', level: 1 }).waitFor();
      await page.getByText('Start with your first client project').waitFor();
      await shot('01-projects-empty.png');
    });

    let projectId = '';
    await runStep('Create a client project', async () => {
      await page.getByRole('button', { name: 'New project' }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel(/Project name/).fill(projectName);
      await dialog.getByLabel(/Website domain/).fill('acme-dental.example');
      await dialog.getByLabel(/Industry/).fill('Dental care');
      await dialog.getByLabel(/What the business does/).fill('A family dental clinic offering preventive and cosmetic care.');
      await dialog.getByLabel(/Default audience/).fill('Adults comparing dentists');
      await dialog.getByLabel(/Default tone of voice/).fill('Warm and plain-spoken');
      await sleep(100);
      await dialog.getByRole('button', { name: 'Create project' }).click();
      await page.waitForURL(/\/projects\/[0-9a-f-]+$/);
      projectId = page.url().split('/').pop();
      await page.getByRole('heading', { name: projectName, level: 1 }).waitFor();
      await page.getByRole('heading', { name: 'Content', level: 2 }).waitFor();
      await shot('02-project-overview.png');
    });

    await runStep('Add knowledge entries (and verify defaults are seeded)', async () => {
      await page.getByRole('link', { name: 'Knowledge', exact: true }).click();
      await page.getByRole('heading', { name: 'Knowledge base' }).waitFor();
      await page.getByRole('button', { name: 'Add knowledge' }).click();
      let dialog = page.getByRole('dialog');
      await dialog.getByLabel('Category').selectOption('Offer / Pricing');
      await dialog.getByLabel('Title', { exact: true }).fill('New patient exam');
      await dialog
        .getByLabel(/Fact/)
        .fill('The new patient exam includes X-rays, a cleaning and a written treatment plan for one flat fee.');
      await dialog.getByLabel(/Source URL/).fill('https://acme-dental.example/pricing');
      await sleep(100);
      await dialog.getByRole('button', { name: 'Add entry' }).click();
      await page.getByRole('heading', { name: 'New patient exam', level: 3 }).waitFor();

      await page.getByRole('button', { name: 'Add knowledge' }).click();
      dialog = page.getByRole('dialog');
      await dialog.getByLabel('Category').selectOption('Differentiator');
      await dialog.getByLabel('Title', { exact: true }).fill('Same-week appointments');
      await dialog.getByLabel(/Fact/).fill('The clinic keeps same-week appointment slots for urgent tooth pain.');
      await sleep(100);
      await dialog.getByRole('button', { name: 'Add entry' }).click();
      await page.getByRole('heading', { name: 'Same-week appointments', level: 3 }).waitFor();
      await page.getByText('2 of 2 entries are enabled').waitFor();
      await shot('03-knowledge.png', true);
    });

    await runStep('Review seeded rules/banned words and add one of each', async () => {
      await page.getByRole('link', { name: 'Rules & banned words', exact: true }).click();
      await page.getByRole('heading', { name: 'Writing rules & banned words' }).waitFor();
      // Default writing rules are seeded for every new project.
      await page.getByText('Clear, direct sentences').first().waitFor();

      await page.getByRole('button', { name: 'Add rule' }).click();
      let dialog = page.getByRole('dialog');
      await dialog.getByLabel('Title', { exact: true }).fill('Use metric units');
      await dialog.getByLabel('Category').selectOption('Compliance');
      await dialog.getByLabel(/Instruction/).fill('Express all measurements in metric units.');
      await sleep(100);
      await dialog.getByRole('button', { name: 'Add rule' }).click();
      await page.getByRole('heading', { name: 'Use metric units', level: 3 }).waitFor();

      await page.getByRole('tab', { name: 'Banned words' }).click();
      await page.locator('.data-table code', { hasText: 'delve' }).waitFor();
      await page.getByRole('button', { name: 'Add banned word' }).click();
      dialog = page.getByRole('dialog');
      await dialog.getByLabel(/Word or phrase/).fill('synergy');
      await dialog.getByLabel(/Replacement hint/).fill('collaboration');
      await dialog.getByLabel('Severity').selectOption('warn');
      await sleep(100);
      await dialog.getByRole('button', { name: 'Add to banned list' }).click();
      await page.locator('.data-table code', { hasText: 'synergy' }).waitFor();
      await shot('04-rules-banned.png', true);
    });

    await runStep('Configure the local OpenAI-compatible test provider, test connection, load models', async () => {
      await page.getByRole('link', { name: 'AI settings', exact: true }).click();
      await page.getByRole('heading', { name: 'AI providers', level: 1 }).waitFor();
      await page.getByRole('button', { name: 'Add provider' }).click();
      let dialog = page.getByRole('dialog');
      await dialog.getByLabel('Preset').selectOption('custom');
      // Let the preset's state update (base URL / model reset) commit before typing into the fields.
      await page.waitForFunction(
        (selector) => document.querySelector(selector)?.value === 'http://localhost:11434/v1',
        `#${await dialog.getByLabel(/Base URL/).getAttribute('id')}`,
      );
      await dialog.getByLabel(/Display name/).fill('Stub AI');
      await dialog.getByLabel(/Base URL/).fill(stub.url);
      await dialog.getByLabel('Model', { exact: true }).fill('stub-model-a');
      assert((await dialog.getByLabel(/Display name/).inputValue()) === 'Stub AI', 'provider display name should be filled correctly');
      assert((await dialog.getByLabel(/Base URL/).inputValue()) === stub.url, 'provider base URL should point at the stub server');
      assert((await dialog.getByLabel('Model', { exact: true }).inputValue()) === 'stub-model-a', 'provider model should be filled correctly');
      await sleep(100);
      await dialog.getByRole('button', { name: 'Add provider' }).click();
      await page.getByRole('heading', { name: 'Stub AI', level: 2 }).waitFor();
      const card = page.locator('.provider-card', { hasText: 'Stub AI' });
      await card.getByText('Default').waitFor();
      await card.getByRole('button', { name: 'Test connection' }).click();
      await card.locator('.test-result--ok').waitFor();
      const testText = await card.locator('.test-result').innerText();
      assert(/Connected in \d+ ms/.test(testText), `test connection result should show latency, got: ${testText}`);

      await card.getByRole('button', { name: 'Edit', exact: true }).click();
      dialog = page.getByRole('dialog');
      await dialog.getByRole('button', { name: /Load models/ }).click();
      await dialog.getByText('2 models loaded').waitFor();
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await shot('05-ai-provider.png', true);
    });

    let docId = '';
    await runStep('Create a document and edit its setup', async () => {
      await page.goto(`${baseUrl}/projects/${projectId}`);
      await page.getByRole('heading', { name: projectName, level: 1 }).waitFor();
      await page.getByRole('button', { name: /Create your first piece|New content/ }).first().click();
      await page.waitForURL(/\/projects\/[0-9a-f-]+\/documents\/new$/);
      await page.getByRole('heading', { name: 'Plan a new piece' }).waitFor();
      await page.getByLabel('Working title').fill(docTitle);
      await page.getByLabel('Primary keyword').fill('new patient dental exam cost');
      await page.getByLabel('Secondary keywords').fill('dental exam price, first dental visit cost');
      await page.getByLabel('Search intent').selectOption('informational');
      await page.getByLabel('Audience').fill('Adults comparing dentists');
      await page.getByLabel('Tone of voice').fill('Warm and plain-spoken');
      await page.getByLabel('Target word count').fill('900');
      await page.getByLabel('Call to action').fill('Book a new patient exam');
      await page.getByLabel('Notes for the AI').fill('Mention that the exam fee is credited toward treatment.');
      await sleep(100);
      await page.getByRole('button', { name: /Create content/ }).click();
      await page.waitForURL(/\/documents\/[0-9a-f-]+\/brief$/);
      docId = page.url().match(/\/documents\/([0-9a-f-]+)\//)[1];

      // The Setup tab stays editable after creation.
      await page.getByRole('link', { name: 'Setup', exact: true }).click();
      await page.waitForURL(/\/documents\/[0-9a-f-]+\/setup$/);
      await page.getByRole('heading', { name: 'Content setup' }).waitFor();
      await page.getByLabel('Call to action').fill('Book a new patient exam today');
      await sleep(100);
      await page.getByRole('button', { name: /Save setup/ }).click();
      await page.locator('.toast', { hasText: 'Setup saved.' }).waitFor();
      await shot('06-setup.png', true);
    });

    await runStep('Generate the content brief with AI and verify the research-notes label', async () => {
      await page.getByRole('link', { name: 'Brief', exact: true }).click();
      await page.getByRole('heading', { name: 'Generate the content brief' }).waitFor();
      await page.getByRole('button', { name: /Generate brief with AI/ }).click();
      // The brief form appears once the provider returns valid JSON.
      await page.getByLabel(/Recommended title/).waitFor({ timeout: 40000 });
      const recommended = await page.getByLabel(/Recommended title/).inputValue();
      assert(recommended.includes('Practical Guide'), `unexpected recommended title: ${recommended}`);
      await page.getByText('to verify, not live research', { exact: false }).first().waitFor();
      await page.getByLabel(/Items to verify/).waitFor();
      await page.locator('.proposed-outline__item').first().waitFor();
      const proposedCount = await page.locator('.proposed-outline__item').count();
      assert(proposedCount === 3, `expected 3 proposed outline items, got ${proposedCount}`);
      await page.getByText('Approximate appearance only').waitFor();
      await shot('07-brief-generated.png', true);
    });

    await runStep('Edit and save the brief; reload to confirm persistence', async () => {
      const angle = page.getByLabel(/Angle/);
      const newAngle = 'A step-by-step, example-led explanation that avoids hype and shows the fee clearly.';
      await angle.fill(newAngle);
      await sleep(100);
      await page.getByRole('button', { name: /Save brief/ }).click();
      await page.locator('.toast', { hasText: 'Brief saved.' }).waitFor();
      await page.locator('.brief-savebar').getByText('All changes saved').waitFor();
      await shot('08-brief-saved.png', true);
      await page.reload();
      await page.getByLabel(/Angle/).waitFor();
      assert((await page.getByLabel(/Angle/).inputValue()) === newAngle, 'saved brief angle should persist after reload');
      assert((await page.getByLabel(/Recommended title/).inputValue()) === 'New patient dental exam cost: A Practical Guide', 'recommended title should persist');
    });

    await runStep('Outline: edit, reorder, save, generate a section, and guard destructive regeneration', async () => {
      await page.getByRole('link', { name: 'Outline', exact: true }).click();
      await page.getByRole('heading', { name: 'Outline builder' }).waitFor();
      const cards = page.locator('.outline-card');
      await cards.first().waitFor();
      // The brief generation created 3 sections from the brief's proposed outline.
      assert((await cards.count()) === 3, `expected 3 outline sections from brief, got ${await cards.count()}`);

      const first = cards.nth(0);
      const firstHeading = first.getByLabel('Heading', { exact: true });
      await firstHeading.fill('What new patient dental exam cost Means in Practice — Updated');
      await page.locator('.outline-card--dirty').first().waitFor();
      await sleep(100);
      await page.getByRole('button', { name: /Save 1 change/ }).click();
      await page.locator('.toast', { hasText: '1 section saved.' }).first().waitFor();

      // Add a manual section.
      await page.locator('.outline-toolbar').getByRole('button', { name: /Add section/ }).click();
      let dialog = page.getByRole('dialog');
      await dialog.getByLabel('Heading', { exact: true }).fill('Costs and What Is Included');
      await dialog.getByLabel('Target words').fill('150');
      await dialog.getByLabel(/Summary/).fill('Explain what the fee covers and how payment works.');
      await sleep(100);
      await dialog.getByRole('button', { name: 'Add section' }).click();
      await page.locator('.toast', { hasText: 'Costs and What Is Included' }).waitFor();
      assert((await cards.count()) === 4, `expected 4 outline sections after add, got ${await cards.count()}`);

      // Reorder the new section up one place; the API persists the order immediately.
      await page.getByRole('button', { name: 'Move Costs and What Is Included up' }).click();
      await sleep(500);
      const headings = await page.locator('.outline-card input.input--heading').evaluateAll((els) => els.map((el) => el.value));
      assert(headings.length === 4, 'expected 4 headings after reorder');
      assert(headings[2] === 'Costs and What Is Included', `expected moved section at index 2, got ${JSON.stringify(headings)}`);
      await shot('09-outline-edited.png', true);

      // Generate one section directly from its card.
      await cards.nth(0).getByRole('button', { name: /^Generate$/ }).click();
      await cards.nth(0).locator('.status-pill', { hasText: 'Generated' }).waitFor({ timeout: 30000 });
      await cards.nth(0).locator('.outline-card__excerpt').waitFor();
      await page.locator('.toast', { hasText: /generated/ }).first().waitFor();

      // Regenerating the whole outline is blocked until confirmed because a section has content.
      await page.getByRole('button', { name: /Generate outline with AI/ }).click();
      const confirmDialog = page.getByRole('dialog');
      await confirmDialog.getByRole('heading', { name: 'Replace the outline and delete written text?' }).waitFor();
      await confirmDialog.getByRole('button', { name: 'Cancel' }).click();
      await confirmDialog.waitFor({ state: 'hidden' });
      assert((await cards.count()) === 4, 'cancelling outline regeneration must keep the outline');
      await cards.nth(0).locator('.status-pill', { hasText: 'Generated' }).waitFor();

      // Leave an unsaved outline edit, then open the first section in the editor (saves pending changes first).
      await cards.nth(1).getByLabel('Heading', { exact: true }).fill('Build the Plan Before the Draft (draft)');
      await cards.nth(0).getByRole('button', { name: 'Open in editor' }).click();
      await page.waitForURL(/\/documents\/[0-9a-f-]+\/write\?section=[0-9a-f-]+/);
      await page.locator('.write-grid').waitFor();
      await page.locator('.toast', { hasText: '1 section saved.' }).first().waitFor();
      await shot('10-write-opened.png');
    });

    await runStep('Write: generate sections, generate all empty sections sequentially', async () => {
      // The first section was generated from the outline builder.
      await page.locator('.write-center__title').filter({ hasText: 'Updated' }).waitFor();
      await page.locator('.ProseMirror').filter({ hasText: 'This section covers' }).waitFor();
      await page.locator('.write-nav').getByText('Build the Plan Before the Draft (draft)').waitFor();

      // Second section: empty and generated from the editor hint.
      await page.locator('.nav-section', { hasText: '(draft)' }).click();
      await page.locator('.write-center__title').filter({ hasText: '(draft)' }).waitFor();
      await page.getByRole('button', { name: 'Generate this section' }).click();
      await page.locator('.ProseMirror').filter({ hasText: 'This section covers' }).waitFor({ timeout: 30000 });
      await page.locator('.gen-meta').getByText('Generated with').waitFor();
      await page.getByText('2/4 written').waitFor();

      // Batch-generate the remaining 2 empty sections sequentially.
      await page.getByRole('button', { name: /Generate 2 empty sections/ }).click();
      await page.locator('.toast', { hasText: 'Generated 2 sections with AI.' }).waitFor({ timeout: 60000 });
      await page.locator('.write-nav').getByText('4/4 written').waitFor();
      assert((await page.locator('.write-nav__list .dot--empty').count()) === 0, 'no empty sections should remain');
      await page.locator('.toast', { hasText: '4/4 written' }).waitFor({ state: 'detached', timeout: 1000 }).catch(() => {});
      await shot('11-write-all-generated.png');
    });

    await runStep('Checks panel flags a banned word typed live in the editor', async () => {
      await page.getByRole('tab', { name: /^Checks/ }).click();
      await page.getByRole('heading', { name: 'Banned words' }).waitFor();
      await page.getByText('No banned words in the current text.').waitFor();
      const ruleItems = await page.locator('.rule-checklist li').count();
      assert(ruleItems >= 5, `expected seeded writing rules in Checks, got ${ruleItems}`);
      await page.getByText('Use metric units').waitFor();
      await page.locator('.word-meter__count').waitFor();

      // Type a banned word without saving; the check runs live on unsaved editor text.
      await page.getByRole('tab', { name: 'Assist' }).click();
      const editor = page.locator('.ProseMirror');
      await editor.click();
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
      await page.keyboard.type(' synergy');
      await page.locator('.write-footer').getByText('Unsaved changes').waitFor();
      await page.getByRole('tab', { name: /^Checks/ }).click();
      const matches = page.locator('.match-item');
      await matches.first().waitFor();
      const text = await matches.first().innerText();
      assert(/synergy/i.test(text), `expected "synergy" to be flagged, got: ${text}`);
      assert(/collaboration/.test(text), `expected the replacement hint to be shown, got: ${text}`);
      await page.locator('.match-list').getByText('synergy', { exact: true }).first().waitFor();
      await shot('12-checks-banned-word.png');
    });

    await runStep('Failed rewrite shows an honest error and leaves the text unchanged', async () => {
      await page.getByRole('tab', { name: 'Assist' }).click();
      const editor = page.locator('.ProseMirror');
      const beforeText = (await editor.innerText()).trim();
      const stateBefore = await stubControl(stub.url.replace(/\/v1$/, ''), { fail: true });
      assert(stateBefore.fail === true, 'stub failure mode should be enabled');
      try {
        await page.getByRole('button', { name: 'Rewrite with AI' }).click();
        const alert = page.locator('.write-assist [role="alert"]');
        await alert.waitFor();
        const alertText = await alert.innerText();
        assert(/Generation failed/.test(alertText), `expected generation failure heading, got: ${alertText}`);
        assert(/AI_PROVIDER_ERROR/.test(alertText), `expected AI_PROVIDER_ERROR code, got: ${alertText}`);
        assert(/Your section text was not changed/.test(alertText), 'failure should reassure that text is unchanged');
        const afterText = (await editor.innerText()).trim();
        assert(afterText === beforeText, 'failed rewrite must not alter editor content');
        await shot('13-rewrite-failure.png');
      } finally {
        await stubControl(stub.url.replace(/\/v1$/, ''), { fail: false });
      }
    });

    await runStep('Rewrite with extra instructions succeeds and reports provenance', async () => {
      await page.getByLabel(/Extra instructions/).fill('Emphasise what happens at the first visit.');
      await sleep(100);
      await page.getByRole('button', { name: 'Rewrite with AI' }).click();
      await page.locator('.ProseMirror').filter({ hasText: 'This rewritten draft' }).waitFor({ timeout: 30000 });
      await page.locator('.gen-meta').getByText('Rewritten with').waitFor();
      await page.locator('.gen-meta').getByText('Stub AI').waitFor();
      await page.locator('.gen-meta').getByText('stub-model-a').waitFor();
      await waitSaved();
      await shot('14-write-rewritten.png');
    });

    await runStep('Autosave, flush-before-export, preview and Markdown/HTML downloads', async () => {
      const editor = page.locator('.ProseMirror');
      await editor.click();
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
      await page.keyboard.type(' E2E-LIVE-EDIT');
      await page.locator('.write-footer').getByText('Unsaved changes').waitFor();

      // Immediately export Markdown: the header must flush pending edits before downloading.
      const [mdDownload] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('button', { name: 'Export Markdown' }).click(),
      ]);
      const markdown = await saveDownload(mdDownload, 'export.md');
      assert(/\.md$/.test(mdDownload.suggestedFilename()), `expected .md filename, got ${mdDownload.suggestedFilename()}`);
      assert(markdown.includes('E2E-LIVE-EDIT'), 'exported Markdown must include the just-typed unsaved edit (flush before export)');
      assert(markdown.includes('New patient dental exam cost: A Practical Guide'), 'Markdown export should use the recommended title as H1/front-matter');
      assert(markdown.includes('Use metric units') === false, 'sanity: rules are not exported');
      assert(markdown.includes('## '), 'Markdown export should include section headings');
      await waitSaved();
      await page.locator('.toast', { hasText: 'Downloaded' }).first().waitFor();

      // Preview shows the title and written sections.
      await page.getByRole('button', { name: 'Preview document' }).click();
      const preview = page.getByRole('dialog');
      await preview.getByRole('heading', { name: 'Preview document' }).waitFor();
      await preview.getByRole('heading', { name: 'New patient dental exam cost: A Practical Guide' }).waitFor();
      await preview.locator('.prose').first().waitFor();
      const previewText = await preview.innerText();
      assert(previewText.includes('E2E-LIVE-EDIT'), 'preview should include the latest saved text');
      await shot('15-preview.png');
      await preview.getByRole('button', { name: 'Close preview' }).click();
      await preview.waitFor({ state: 'hidden' });

      // Export HTML.
      const [htmlDownload] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('button', { name: 'Export HTML' }).click(),
      ]);
      const html = await saveDownload(htmlDownload, 'export.html');
      assert(/\.html$/.test(htmlDownload.suggestedFilename()), `expected .html filename, got ${htmlDownload.suggestedFilename()}`);
      assert(/<!doctype html>/i.test(html), 'HTML export should be a complete HTML document');
      assert(html.includes('E2E-LIVE-EDIT'), 'HTML export must include the saved edit');
      assert(html.includes('<title>'), 'HTML export should include a title element');
    });

    await runStep('Switching sections flushes unsaved edits to the section being left', async () => {
      // Currently on the second section; switch to the third and type, then immediately leave it.
      const third = page.locator('.nav-section', { hasText: 'Checklist' });
      const first = page.locator('.nav-section', { hasText: 'Updated' });
      const second = page.locator('.nav-section', { hasText: 'Build the Plan' });
      await third.click();
      await page.locator('.write-center__title').filter({ hasText: 'Checklist' }).waitFor();
      const editor = page.locator('.ProseMirror');
      await editor.click();
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
      await page.keyboard.type(' SWITCH-EDIT');
      await page.locator('.write-footer').getByText('Unsaved changes').waitFor();
      // Immediately navigate away; the write page must flush the pending edit of the section being left.
      await first.click();
      await page.locator('.write-center__title').filter({ hasText: 'Updated' }).waitFor();
      await page.locator('.ProseMirror').filter({ hasText: 'This section covers' }).waitFor();
      await page.locator('.read-only-note').waitFor({ state: 'detached', timeout: 500 }).catch(() => {});
      await second.click();
      await page.locator('.write-center__title').filter({ hasText: 'Build the Plan' }).waitFor();
      await page.locator('.ProseMirror').filter({ hasText: 'E2E-LIVE-EDIT' }).waitFor({ timeout: 10000 });
      await third.click();
      await page.locator('.write-center__title').filter({ hasText: 'Checklist' }).waitFor();
      await page.locator('.ProseMirror').filter({ hasText: 'SWITCH-EDIT' }).waitFor({ timeout: 10000 });
      await waitSaved();
    });

    await runStep('Reload the workspace and confirm editor content persists', async () => {
      await page.locator('.nav-section', { hasText: 'Build the Plan' }).click();
      await page.locator('.ProseMirror').filter({ hasText: 'E2E-LIVE-EDIT' }).waitFor();
      await page.reload();
      await page.locator('.write-grid').waitFor();
      await page.locator('.nav-section', { hasText: 'Build the Plan' }).click();
      await page.locator('.ProseMirror').filter({ hasText: 'E2E-LIVE-EDIT' }).waitFor();
      await page.locator('.ProseMirror').filter({ hasText: 'This rewritten draft' }).waitFor();
      await waitSaved();
      await shot('16-write-reloaded.png');
    });

    await runStep('Empty document export returns a helpful 409 error in the UI', async () => {
      await page.locator('.doc-header .breadcrumb__link', { hasText: projectName }).click();
      await page.getByRole('heading', { name: 'Content', level: 2 }).waitFor();
      await page.getByRole('button', { name: 'New content' }).click();
      await page.waitForURL(/\/documents\/new$/);
      await page.getByLabel('Working title').fill('Empty draft for export check');
      await page.getByLabel('Primary keyword').fill('empty draft');
      await page.getByLabel('Target word count').fill('600');
      await sleep(100);
      await page.getByRole('button', { name: /Create content/ }).click();
      await page.waitForURL(/\/documents\/[0-9a-f-]+\/brief$/);
      await page.getByRole('button', { name: 'Export Markdown' }).click();
      const toast = page.locator('.toast--error', { hasText: /no written content to export/i });
      await toast.waitFor();
      const toastText = await toast.innerText();
      assert(/Generate or write at least one section first/i.test(toastText), `expected helpful export error, got: ${toastText}`);
      await shot('17-export-409.png');
    });

    await runStep('Restart the server: data, provider and saved content survive; log in again', async () => {
      await context.close();
      await stopChild(server);
      serverPort = await freePort();
      baseUrl = `http://127.0.0.1:${serverPort}`;
      server = await startServer(serverPort, dataDir);
      assert(existsSync(path.join(dataDir, 'writer.db')), 'SQLite database file should exist in the data directory');
      assert(statSync(path.join(dataDir, 'writer.db')).size > 0, 'SQLite database file should not be empty');

      const context2 = await browser.newContext({ viewport: { width: 1440, height: 960 }, acceptDownloads: true });
      page = await context2.newPage();
      page.setDefaultTimeout(20000);
      page.on('pageerror', (error) => pageErrors.push(String(error)));
      page.on('console', (msg) => {
        if (msg.type() !== 'error') return;
        if (/Failed to load resource/.test(msg.text())) return;
        consoleErrors.push(msg.text());
      });
      await page.goto(`${baseUrl}/login`);
      await page.getByLabel('Email', { exact: true }).fill(email);
      await page.getByLabel('Password', { exact: true }).fill(password);
      await sleep(100);
      await page.getByRole('button', { name: /Sign in/ }).click();
      await page.waitForURL(`${baseUrl}/`);
      const projectCard = page.locator('.project-card', { hasText: projectName });
      await projectCard.waitFor();
      await projectCard.locator('.stretched-link').click();
      await page.getByRole('heading', { name: projectName, level: 1 }).waitFor();
      const docRow = page.locator('.doc-row', { hasText: docTitle });
      await docRow.waitFor();
      const rowText = await docRow.innerText();
      assert(/\d[\d,]*/.test(rowText), 'document row should show word counts after restart');
      await docRow.locator('.stretched-link').click();
      await page.waitForURL(/\/documents\/[0-9a-f-]+\/(setup|brief|outline|write)/);
      // The app opens the workspace at the furthest available stage; go explicitly to Write.
      await page.getByRole('link', { name: 'Write', exact: true }).click();
      await page.waitForURL(/\/write\?section=/);
      await page.locator('.write-grid').waitFor();
      // Open the section that holds our edited/rewritten text and confirm it survived the restart.
      await page.locator('.nav-section', { hasText: 'Build the Plan' }).click();
      await page.locator('.ProseMirror').filter({ hasText: 'This rewritten draft' }).waitFor();
      await page.locator('.ProseMirror').filter({ hasText: 'E2E-LIVE-EDIT' }).waitFor();
      // The other sections persisted too.
      await page.locator('.nav-section', { hasText: 'Checklist' }).click();
      await page.locator('.ProseMirror').filter({ hasText: 'SWITCH-EDIT' }).waitFor();

      await page.getByRole('link', { name: 'AI settings', exact: true }).click();
      const card = page.locator('.provider-card', { hasText: 'Stub AI' });
      await card.waitFor();
      await card.getByRole('button', { name: 'Test connection' }).click();
      await card.locator('.test-result--ok').waitFor();
      await shot('18-restart-persistence.png', true);
    });

    await runStep('No uncaught page errors occurred during the workflow', async () => {
      assert(pageErrors.length === 0, `Uncaught page errors:\n${pageErrors.join('\n')}`);
    });

    console.log(`\nE2E workflow passed: ${steps.length} steps.`);
    console.log(`Screenshots: ${shots.length} saved in ${path.relative(rootDir, runDir)}`);
    console.log(`Downloads verified: ${downloads.map((d) => `${d.name} (${d.suggested})`).join(', ')}`);
    if (consoleErrors.length > 0) {
      console.log(`Console errors observed (non-resource): ${consoleErrors.length}`);
      for (const err of consoleErrors) console.log(`  - ${err}`);
    }
    console.log(`Stub AI chat requests observed: ${(await (await fetch(`${stubBase}:${stub.port}/__state`)).json()).chat_requests}`);
    await context.close().catch(() => {});
  } finally {
    if (browser) await browser.close().catch(() => {});
    await stopChild(server);
    await stopChild(stub.child);
    if (pageErrors.length > 0 && !process.exitCode) {
      console.error(`\nPage errors recorded:\n${pageErrors.join('\n')}`);
    }
    // Keep the artifacts directory (screenshots/downloads) but remove the temporary database.
    try {
      rmSync(dataDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
    if (process.env.WRITER_E2E_DEBUG === '1') {
      console.log('--- server log ---');
      console.log(serverLog);
    }
  }
}

main().catch(async (error) => {
  console.error('\nE2E WORKFLOW FAILED');
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  if (serverLog) {
    console.error('\n--- server log tail ---');
    console.error(serverLog.split('\n').slice(-30).join('\n'));
  }
  if (page) {
    try {
      const target = path.join(runDir, 'failure.png');
      await page.screenshot({ path: target, fullPage: false });
      console.error(`Failure screenshot: ${path.relative(rootDir, target)}`);
      const alerts = await page.locator('[role="alert"]').allInnerTexts().catch(() => []);
      if (alerts.length) console.error(`Visible alerts: ${JSON.stringify(alerts)}`);
      const dialog = await page.locator('[role="dialog"]').allInnerTexts().catch(() => []);
      if (dialog.length) console.error(`Open dialog text: ${JSON.stringify(dialog.slice(0, 2))}`);
    } catch {
      // ignore
    }
  }
  process.exitCode = 1;
});
