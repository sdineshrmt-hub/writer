/**
 * TEST-ONLY E2E helper: runs the shared OpenAI-compatible stub server in its own process so
 * the Playwright script (plain Node, no TypeScript loader for the spec itself) can point a
 * provider at a real local HTTP endpoint. Adds two tiny control routes used to simulate an
 * upstream failure mid-workflow. Never imported by application code.
 */
import { createStubAiServer, defaultStubHandler } from '../helpers/stub-ai-server';

const port = Number(process.argv[2] || 0);
const state = { fail: false, failStatus: 500 };

const stub = await createStubAiServer(Number.isFinite(port) ? port : 0);

stub.handler = (ctx) => {
  if (ctx.method === 'POST' && ctx.path === '/__control') {
    const body = (ctx.body ?? {}) as { fail?: unknown; status?: unknown };
    if (typeof body.fail === 'boolean') state.fail = body.fail;
    if (typeof body.status === 'number') state.failStatus = body.status;
    return { status: 200, body: { ok: true, ...state } };
  }
  if (ctx.method === 'GET' && ctx.path === '/__state') {
    return {
      status: 200,
      body: {
        ...state,
        chat_requests: stub.chatRequests().length,
        total_requests: stub.requests.length,
      },
    };
  }
  if (state.fail && /\/chat\/completions\/?$/.test(ctx.path)) {
    return {
      status: state.failStatus,
      body: { error: { message: 'Simulated upstream failure for the failure-handling check.' } },
    };
  }
  return defaultStubHandler(ctx);
};

console.log(`STUB_READY ${stub.url}`);
console.log(`STUB_PORT ${stub.port}`);

function shutdown(): void {
  void stub.close().then(
    () => process.exit(0),
    () => process.exit(0),
  );
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
