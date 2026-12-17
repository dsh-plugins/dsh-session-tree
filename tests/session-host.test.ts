import assert from 'node:assert/strict';
import test from 'node:test';
import { createSessionHost, type HostContext } from '../src/session-host.js';

test('createSessionHost initializes with 0.3.0-rc.3 modules, returns undefined on agent/created, and disposes cleanly', async () => {
  const listeners = new Map<string, (...args: any[]) => unknown>();
  const appended: Array<{ session: unknown; type: string; data: Record<string, unknown> }> = [];
  const cleanups: Array<() => unknown> = [];

  class AgentRegistry {
    get() { return undefined; }
    list() { return []; }
    async create() { throw new Error('unused'); }
    async resume() { throw new Error('unused'); }
  }
  class SessionController {
    async resolveAgent() { return { error: new Error('missing') }; }
    async prompt() { return {}; }
  }
  class EventsService {
    emit() {}
  }
  class LlmRuntime {
    async prepareCall() { return { stream: async function* () {} }; }
    async *stream() {}
  }

  const fakeSession = {
    id: 'sess_1',
    header: { id: 'sess_1', version: 4 },
    inheritedEventCount: 0,
    snapshotEvents: () => [],
    eventAt: (seq: number) => ({ seq, type: 'plugin:dsh-session-tree/recall', data: {} }),
    append(_type: string, data: Record<string, unknown>) { return { seq: 0, data }; },
  };
  const fakeAgent = {
    id: 'sess_1',
    session: fakeSession,
    status: 'idle' as const,
    options: {},
    model: { current: () => undefined, select: () => {} },
    inbox: {
      nextTurn: [],
      nextStep: [],
      clear() {},
      append() {},
      prepend() {},
      replace: () => false,
      remove: () => false,
      splice: () => [],
    },
    send() {},
    followup() {},
    steer() {},
    inject() {},
    async runMaintenance<T>(task: (signal: AbortSignal) => Promise<T>) { return task(new AbortController().signal); },
  };

  const ctx: HostContext = {
    get(service: string) {
      if (service === 'agents') return new AgentRegistry();
      if (service === 'sessionPersistence') return { open: async () => ({}), stat: async () => undefined };
      if (service === 'sessionController') return new SessionController();
      if (service === 'sessions') return { flush: async () => {} };
      return undefined;
    },
    on(event: string, listener: (...args: any[]) => unknown) {
      listeners.set(event, listener);
      return () => { listeners.delete(event); };
    },
    effect(fn) {
      const dispose = fn();
      if (typeof dispose === 'function') cleanups.push(dispose);
      return () => {};
    },
  };

  const host = createSessionHost(ctx, {
    version: '0.3.0-rc.3',
    modules: {
      agent: { AgentRegistry },
      llm: {
        LlmRuntime,
        createUserMessage: (input: { content: unknown[]; source: Record<string, unknown> }) => ({ id: 'm1', role: 'user', ...input }),
        freezeMessage: (m: unknown) => m,
        markAgentLoopRequest: (r: unknown) => r,
        isAgentLoopRequest: () => false,
      },
      session: { buildForkSeed: () => [] },
      sessionStore: {
        appendPluginRecord(session: unknown, type: string, data: Record<string, unknown>) {
          appended.push({ session, type, data });
          return 0;
        },
      },
      catalog: {
        sessionFormatCatalog: {
          currentVersion: 4,
          encodeCurrentHeader: (h: unknown) => h,
          encodeCurrentEvent: (e: unknown) => e,
          createRestore: () => ({ decodeRow() {}, finish: () => ({ inheritedEventCount: 0 }) }),
        },
      },
      controller: { SessionController },
      cordis: { EventsService },
    },
  });

  await host.ready;
  const createdHandler = listeners.get('agent/created');
  assert.ok(createdHandler);
  assert.equal(createdHandler({ agent: fakeAgent }), undefined);

  host.dispose();
  assert.equal(listeners.size, 0);
  for (const cleanup of cleanups.reverse()) cleanup();
});
