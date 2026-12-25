import assert from 'node:assert/strict';
import { test } from 'node:test';
import { alert, ipHash } from '../server/guard.js';
import { fakeDb, get } from './helpers/fakeDb.js';

const env = { ALERT_WEBHOOK: 'https://discord.example/webhook', IP_SALT: 's' };

test('an alert posts to the webhook once an hour per key', async (t) => {
    const calls = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 204 }));
    const db = fakeDb();
    assert.equal(await alert(db, 'apply-day', 'cap hit', env), true);
    assert.equal(await alert(db, 'apply-day', 'cap hit again', env), false);
    assert.equal(await alert(db, 'other-key', 'different thing', env), true);
    assert.equal(calls.mock.callCount(), 2);
    const [target, options] = calls.mock.calls[0].arguments;
    assert.equal(target, env.ALERT_WEBHOOK);
    assert.deepEqual(JSON.parse(options.body), { content: 'dogshop: cap hit' });
    db.tables.alerts[0].sent_at = new Date(Date.now() - 2 * 3600000).toISOString();
    assert.equal(await alert(db, 'apply-day', 'an hour later', env), true);
});

test('no webhook configured means no alert and no record', async (t) => {
    const calls = t.mock.method(globalThis, 'fetch', async () => new Response(''));
    const db = fakeDb();
    assert.equal(await alert(db, 'k', 'x', {}), false);
    assert.equal(calls.mock.callCount(), 0);
    assert.equal(db.tables.alerts.length, 0);
});

test('a webhook outage does not break the request', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => { throw new Error('down'); });
    assert.equal(await alert(fakeDb(), 'k', 'x', env), false);
});

test('an address is stored only as a short salted hash', () => {
    const from = (ip) => get('/', { 'x-real-ip': ip });
    const one = ipHash(from('203.0.113.9'), 'salt');
    assert.match(one, /^[0-9a-f]{32}$/);
    assert.equal(ipHash(from('203.0.113.9'), 'salt'), one);
    assert.notEqual(ipHash(from('203.0.113.9'), 'other'), one);
    assert.equal(ipHash(get('/'), 'salt'), null);
});
