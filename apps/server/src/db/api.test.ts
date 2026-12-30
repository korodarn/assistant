import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { Conversation, Message, RoleCard, TruncateMessagesResult } from '@assistant/shared';
import { createApp } from '../app.ts';
import { loadConfig } from '../config.ts';
import { createDatabase, type DatabaseContext } from './client.ts';
import { DEFAULT_ROLE_IDS, seedDefaultRoles } from './seed.ts';

let ctx: DatabaseContext;
let app: ReturnType<typeof createApp>;

async function request(path: string, init?: RequestInit): Promise<Response> {
  return app.fetch(new Request(`http://localhost${path}`, init));
}

async function json<T>(path: string, init?: RequestInit): Promise<{ status: number; data: T }> {
  const res = await request(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

beforeEach(() => {
  ctx = createDatabase(':memory:');
  seedDefaultRoles(ctx.db);
  app = createApp({ config: loadConfig({}), db: ctx.db });
});

afterEach(() => {
  ctx.close();
});

describe('Seeding & Health', () => {
  test('GET /health returns ok', async () => {
    const { status, data } = await json<{ status: string; service: string }>('/health');
    expect(status).toBe(200);
    expect(data).toEqual({ status: 'ok', service: 'server' });
  });

  test('seeds 3 default roles idempotently', async () => {
    seedDefaultRoles(ctx.db);
    const { status, data } = await json<RoleCard[]>('/api/roles');
    expect(status).toBe(200);
    expect(data.length).toBe(3);
    expect(data.map((r) => r.id)).toEqual([
      DEFAULT_ROLE_IDS.CONCISE_ASSISTANT,
      DEFAULT_ROLE_IDS.OPEN_RP,
      DEFAULT_ROLE_IDS.ZHUANG_FANGYI,
    ]);
    expect(data[0]?.mode).toBe('assistant');
    expect(data[0]?.brevityLevel).toBe('concise');
    expect(data[1]?.mode).toBe('rp');
    expect(data[1]?.brevityLevel).toBe('unrestricted');
    expect(data[2]?.name).toBe('Zhuang Fangyi');
    expect(data[2]?.voiceId).toBe('zhuang_fangyi/honorary_medal.wav');
    expect(data[2]?.avatarConfigJson).toContain('ake:zhuang-fangyi');
  });
});

describe('Roles CRUD', () => {
  test('creates, reads, updates, and deletes a role', async () => {
    const created = await json<RoleCard>('/api/roles', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Research Helper',
        mode: 'assistant',
        systemPrompt: 'Summarize clearly.',
        brevityLevel: 'balanced',
        voiceId: 'voice-1',
      }),
    });
    expect(created.status).toBe(201);
    expect(created.data.name).toBe('Research Helper');
    expect(created.data.voiceId).toBe('voice-1');

    const fetched = await json<RoleCard>(`/api/roles/${created.data.id}`);
    expect(fetched.status).toBe(200);
    expect(fetched.data.id).toBe(created.data.id);

    const updated = await json<RoleCard>(`/api/roles/${created.data.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ name: 'Deep Researcher', voiceId: null }),
    });
    expect(updated.status).toBe(200);
    expect(updated.data.name).toBe('Deep Researcher');
    expect(updated.data.voiceId).toBeNull();

    const deleted = await request(`/api/roles/${created.data.id}`, { method: 'DELETE' });
    expect(deleted.status).toBe(204);

    const missing = await request(`/api/roles/${created.data.id}`);
    expect(missing.status).toBe(404);
  });

  test('returns 409 when deleting a role in use by a conversation', async () => {
    const conv = await json<Conversation>('/api/conversations', {
      method: 'POST',
      body: JSON.stringify({ roleId: DEFAULT_ROLE_IDS.CONCISE_ASSISTANT }),
    });
    expect(conv.status).toBe(201);

    const del = await json<{ code: string }>(`/api/roles/${DEFAULT_ROLE_IDS.CONCISE_ASSISTANT}`, {
      method: 'DELETE',
    });
    expect(del.status).toBe(409);
    expect(del.data.code).toBe('ROLE_IN_USE');
  });
});

describe('Conversations & Messages CRUD', () => {
  test('creates conversation, appends messages, edits message, and cascades delete', async () => {
    const conv = await json<Conversation>('/api/conversations', {
      method: 'POST',
      body: JSON.stringify({
        roleId: DEFAULT_ROLE_IDS.OPEN_RP,
        title: 'Tavern Scene',
      }),
    });
    expect(conv.status).toBe(201);
    expect(conv.data.title).toBe('Tavern Scene');

    const m1 = await json<Message>(`/api/conversations/${conv.data.id}/messages`, {
      method: 'POST',
      body: JSON.stringify({ sender: 'user', content: 'Hello there!' }),
    });
    const m2 = await json<Message>(`/api/conversations/${conv.data.id}/messages`, {
      method: 'POST',
      body: JSON.stringify({ sender: 'assistant', content: 'Welcome, traveler.' }),
    });
    expect(m1.status).toBe(201);
    expect(m2.status).toBe(201);
    expect(m1.data.isEdited).toBe(false);

    const edited = await json<Message>(`/api/messages/${m1.data.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ content: 'Hello there, innkeeper!' }),
    });
    expect(edited.status).toBe(200);
    expect(edited.data.content).toBe('Hello there, innkeeper!');
    expect(edited.data.isEdited).toBe(true);

    const list = await json<Message[]>(`/api/conversations/${conv.data.id}/messages`);
    expect(list.status).toBe(200);
    expect(list.data.map((m) => m.id)).toEqual([m1.data.id, m2.data.id]);

    const delConv = await request(`/api/conversations/${conv.data.id}`, { method: 'DELETE' });
    expect(delConv.status).toBe(204);

    const afterDelete = await request(`/api/conversations/${conv.data.id}/messages`);
    expect(afterDelete.status).toBe(404);
  });

  test('truncate-after supports exclusive and inclusive modes', async () => {
    const conv = await json<Conversation>('/api/conversations', {
      method: 'POST',
      body: JSON.stringify({ roleId: DEFAULT_ROLE_IDS.CONCISE_ASSISTANT }),
    });

    const ids: string[] = [];
    for (const text of ['turn 1', 'turn 2', 'turn 3', 'turn 4']) {
      const m = await json<Message>(`/api/conversations/${conv.data.id}/messages`, {
        method: 'POST',
        body: JSON.stringify({ sender: 'user', content: text }),
      });
      ids.push(m.data.id);
    }

    // Exclusive truncate after turn 2 -> keeps turn 1 & turn 2, deletes turn 3 & turn 4
    const excl = await json<TruncateMessagesResult>(`/api/messages/${ids[1]}/truncate-after`, {
      method: 'POST',
    });
    expect(excl.status).toBe(200);
    expect(excl.data.deletedCount).toBe(2);

    const afterExcl = await json<Message[]>(`/api/conversations/${conv.data.id}/messages`);
    expect(afterExcl.data.map((m) => m.content)).toEqual(['turn 1', 'turn 2']);

    // Inclusive truncate at turn 2 -> deletes turn 2, keeps turn 1
    const incl = await json<TruncateMessagesResult>(
      `/api/messages/${ids[1]}/truncate-after?inclusive=true`,
      { method: 'POST' },
    );
    expect(incl.status).toBe(200);
    expect(incl.data.deletedCount).toBe(1);

    const afterIncl = await json<Message[]>(`/api/conversations/${conv.data.id}/messages`);
    expect(afterIncl.data.map((m) => m.content)).toEqual(['turn 1']);
  });

  test('validates bad payloads with 400', async () => {
    const badJson = await request('/api/roles', {
      method: 'POST',
      body: '{not-json',
    });
    expect(badJson.status).toBe(400);

    const badRole = await json<{ code: string }>('/api/roles', {
      method: 'POST',
      body: JSON.stringify({ name: '', mode: 'invalid' }),
    });
    expect(badRole.status).toBe(400);
    expect(badRole.data.code).toBe('VALIDATION_ERROR');
  });
});

describe('CORS', () => {
  test('allows loopback origins on alternate ports when CORS_ORIGIN is unset', async () => {
    const res = await request('/api/roles', {
      headers: { Origin: 'http://127.0.0.1:5174' },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('http://127.0.0.1:5174');

    const preflight = await request('/api/conversations', {
      method: 'OPTIONS',
      headers: { Origin: 'http://localhost:5174' },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:5174');
  });

  test('does not echo non-loopback origins by default', async () => {
    const res = await request('/health', {
      headers: { Origin: 'https://evil.example' },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('http://127.0.0.1:5173');
  });

  test('respects explicit comma-separated CORS_ORIGIN', async () => {
    const customApp = createApp({
      config: loadConfig({ CORS_ORIGIN: 'http://127.0.0.1:5173, http://127.0.0.1:5174' }),
      db: ctx.db,
    });
    const allowed = await customApp.fetch(
      new Request('http://localhost/health', {
        headers: { Origin: 'http://127.0.0.1:5174' },
      }),
    );
    expect(allowed.headers.get('Access-Control-Allow-Origin')).toBe('http://127.0.0.1:5174');

    const disallowed = await customApp.fetch(
      new Request('http://localhost/health', {
        headers: { Origin: 'http://localhost:5174' },
      }),
    );
    expect(disallowed.headers.get('Access-Control-Allow-Origin')).toBe('http://127.0.0.1:5173');
  });
});
