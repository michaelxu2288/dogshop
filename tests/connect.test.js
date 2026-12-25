import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { handleConnect, isConnect, seal } from '../server/connect.js';
import { fakeDb } from './helpers/fakeDb.js';

process.env.DOGSHOP_TOKEN = 'muse-token';
process.env.DOGSHOP_CLAUDE_TOKEN = 'claude-token';
process.env.DOGSHOP_DUET_TOKEN = 'duet-token';
process.env.DOGSHOP_ADMINS = 'boss@example.com,jo@example.com';
delete process.env.ALERT_WEBHOOK;

const SITE = 'https://dogshop.example';
const CLAUDE = 'https://claude.ai/oauth/mcp-oauth-client-metadata';
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const VERIFIER = 'v'.repeat(60);
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url');
const USERS = {
    'boss.session.jwt': { id: 'boss', email: 'boss@example.com', app_metadata: { provider: 'google' } },
    'jo.session.jwt': { id: 'jo', email: 'jo@example.com', app_metadata: { provider: 'google' } },
    'amy.session.jwt': { id: 'amy', email: 'amy@example.com', app_metadata: { provider: 'google' } },
};
const as = (name) => ({ authorization: `Bearer ${name}.session.jwt` });

function site() {
    const db = fakeDb({ tokens: USERS, users: {} });
    db.tables.dogshop_searches.push(
        { id: 1, owner: null, query: 'public jeans', size: '32', max_price: 40, active: true, updated_at: '2026-12-01T00:00:00Z' },
        { id: 2, owner: 'boss', query: 'private jacket', size: 'M', max_price: 250, notes: 'dark only', active: true, updated_at: '2026-12-01T00:00:00Z' },
        { id: 3, owner: null, query: 'paused belt', active: true, updated_at: '2026-12-01T00:00:00Z' },
    );
    db.tables.dogshop_users.push({ user_id: 'boss', email: 'boss@example.com', admin: false });
    db.tables.alerts.push({ key: 'dogshop-pause-3', sent_at: '2026-12-01T00:00:00Z' });
    return db;
}

const ask = (db, path, { method = 'GET', headers = {}, body, form } = {}) => handleConnect(new Request(`${SITE}${path}`, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}), ...(method === 'GET' ? {} : { origin: SITE, host: 'dogshop.example' }), ...headers },
    body: body ? JSON.stringify(body) : form ? new URLSearchParams(form).toString() : undefined,
}), db);
const wants = (extra = {}) => ({ response_type: 'code', client_id: CLAUDE, redirect_uri: CALLBACK, state: 'xyz', code_challenge: CHALLENGE, code_challenge_method: 'S256', scope: 'hunt', resource: `${SITE}/mcp`, ...extra });
const rpc = (db, message, token, headers = {}) => ask(db, '/mcp', { method: 'POST', body: message, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } });
const pass = () => seal(process.env, 'access', { cid: 'x', res: `${SITE}/mcp` }, 3600);

async function signedIn(db, params = wants()) {
    const approved = await (await ask(db, '/api/dogshop?oauth=approve', { method: 'POST', body: params, headers: as('boss') })).json();
    const code = new URL(approved.redirect).searchParams.get('code');
    const granted = await ask(db, '/oauth/token', { method: 'POST', form: { grant_type: 'authorization_code', code, code_verifier: VERIFIER, client_id: params.client_id, redirect_uri: params.redirect_uri, resource: `${SITE}/mcp` } });
    return { approved, code, granted, tokens: await granted.clone().json() };
}

test('the connector paths are recognised by path or by query, and nothing else is', () => {
    const at = (path) => isConnect(new Request(`${SITE}${path}`));
    for (const path of ['/mcp', '/mcp/', '/mcp.', '/api/dogshop?mcp=1', '/api/dogshop?oauth=token', '/oauth/token', '/oauth/register', '/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-authorization-server', '/.well-known/openid-configuration']) assert.equal(at(path), true, path);
    for (const path of ['/api/dogshop', '/api/dogshop?searches=1', '/api/dogshop?notes=1', '/dogshop', '/oauth/authorize']) assert.equal(at(path), false, path);
});

test('a call with no token gets a 401 that points Claude at the sign-in documents', async () => {
    const db = site();
    const probe = await rpc(db, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    assert.equal(probe.status, 401);
    const header = probe.headers.get('www-authenticate');
    assert.match(header, /^Bearer error="invalid_token"/);
    assert.match(header, /resource_metadata="https:\/\/dogshop\.example\/\.well-known\/oauth-protected-resource\/mcp"/);
    assert.match(header, /scope="hunt"/);
    assert.equal((await rpc(db, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, 'duet-token')).status, 401);
    assert.equal((await rpc(db, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, seal(process.env, 'access', { cid: 'x' }, -5))).status, 401);
    assert.equal((await rpc(db, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, seal(process.env, 'refresh', { cid: 'x' }, 600))).status, 401);
    assert.equal((await rpc(db, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, seal(process.env, 'access', { cid: 'x', res: 'https://other.example/mcp' }, 600))).status, 401);

    const resource = await (await ask(db, '/.well-known/oauth-protected-resource/mcp')).json();
    assert.deepEqual([resource.resource, resource.authorization_servers, resource.scopes_supported], [`${SITE}/mcp`, [SITE], ['hunt']]);
    const server = await (await ask(db, '/.well-known/oauth-authorization-server')).json();
    assert.deepEqual([server.issuer, server.authorization_endpoint, server.token_endpoint, server.registration_endpoint], [SITE, `${SITE}/oauth/authorize`, `${SITE}/oauth/token`, `${SITE}/oauth/register`]);
    assert.deepEqual([server.code_challenge_methods_supported, server.token_endpoint_auth_methods_supported, server.client_id_metadata_document_supported], [['S256'], ['none'], true]);
    assert.equal((await (await ask(db, '/.well-known/openid-configuration')).json()).issuer, SITE);
});

test('only claude can register, and only with its own callback', async () => {
    const db = site();
    const made = await ask(db, '/oauth/register', { method: 'POST', body: { client_name: 'Claude', redirect_uris: [CALLBACK] } });
    assert.equal(made.status, 201);
    const client = await made.json();
    assert.deepEqual([client.redirect_uris, client.token_endpoint_auth_method], [[CALLBACK], 'none']);
    assert.equal((await ask(db, '/oauth/register', { method: 'POST', body: { redirect_uris: ['https://evil.example/callback'] } })).status, 400);
    assert.equal((await ask(db, '/oauth/register', { method: 'POST', body: { redirect_uris: [CALLBACK, 'https://evil.example/callback'] } })).status, 400);
    assert.equal((await ask(db, '/oauth/register', { method: 'POST', body: {} })).status, 400);

    const { tokens } = await signedIn(db, wants({ client_id: client.client_id }));
    assert.equal(tokens.token_type, 'Bearer');
});

test('only the first owner can approve, and a bad request is refused before any code exists', async () => {
    const db = site();
    const approve = (params, headers) => ask(db, '/api/dogshop?oauth=approve', { method: 'POST', body: params, headers });
    assert.equal((await approve(wants(), {})).status, 401);
    assert.equal((await approve(wants(), as('amy'))).status, 403);
    assert.equal((await approve(wants(), as('jo'))).status, 403);
    assert.equal((await approve(wants(), { ...as('boss'), origin: 'https://evil.example' })).status, 403);
    for (const bad of [{ redirect_uri: 'https://evil.example/cb' }, { client_id: 'made-up' }, { code_challenge_method: 'plain' }, { code_challenge: 'short' }, { response_type: 'token' }, { resource: 'https://other.example/mcp' }]) {
        const refused = await approve(wants(bad), as('boss'));
        assert.equal(refused.status, 400, JSON.stringify(bad));
        assert.equal((await refused.json()).redirect, undefined);
    }
    const look = await (await ask(db, `/api/dogshop?oauth=client&${new URLSearchParams(wants())}`)).json();
    assert.deepEqual([look.ok, look.name], [true, 'Claude']);
    assert.match(look.deny, /^https:\/\/claude\.ai\/api\/mcp\/auth_callback\?error=access_denied&state=xyz/);
    assert.equal((await ask(db, `/api/dogshop?oauth=client&${new URLSearchParams(wants({ redirect_uri: 'https://evil.example/cb' }))}`)).status, 400);

    const good = await (await approve(wants(), as('boss'))).json();
    const target = new URL(good.redirect);
    assert.deepEqual([target.origin + target.pathname, target.searchParams.get('state'), target.searchParams.get('iss')], [CALLBACK, 'xyz', SITE]);
    assert.ok(target.searchParams.get('code'));
});

test('a code is swapped for tokens once, with the right proof, and the refresh token keeps working', async () => {
    const db = site();
    const { code, granted, tokens } = await signedIn(db);
    assert.equal(granted.status, 200);
    assert.equal(granted.headers.get('cache-control'), 'no-store');
    assert.deepEqual([tokens.token_type, tokens.expires_in, tokens.scope], ['Bearer', 3600, 'hunt']);
    assert.notEqual(tokens.access_token, 'duet-token');

    const swap = (form) => ask(db, '/oauth/token', { method: 'POST', form });
    const again = await swap({ grant_type: 'authorization_code', code, code_verifier: VERIFIER, client_id: CLAUDE, redirect_uri: CALLBACK });
    assert.deepEqual([again.status, (await again.json()).error], [400, 'invalid_grant']);

    const fresh = async () => new URL((await (await ask(db, '/api/dogshop?oauth=approve', { method: 'POST', body: wants(), headers: as('boss') })).json()).redirect).searchParams.get('code');
    for (const bad of [{ code_verifier: 'w'.repeat(60) }, { client_id: 'other' }, { redirect_uri: 'https://evil.example/cb' }, { code: 'junk' }]) {
        const refused = await swap({ grant_type: 'authorization_code', code: await fresh(), code_verifier: VERIFIER, client_id: CLAUDE, redirect_uri: CALLBACK, ...bad });
        assert.deepEqual([refused.status, (await refused.json()).error], [400, 'invalid_grant'], JSON.stringify(bad));
    }
    assert.equal((await (await swap({ grant_type: 'client_credentials' })).json()).error, 'unsupported_grant_type');
    assert.equal((await swap({ grant_type: 'authorization_code', code: tokens.access_token, code_verifier: VERIFIER, client_id: CLAUDE, redirect_uri: CALLBACK })).status, 400);

    const renewed = await swap({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: CLAUDE });
    const next = await renewed.json();
    assert.equal(renewed.status, 200);
    assert.ok(next.access_token && next.refresh_token);
    assert.equal((await (await swap({ grant_type: 'refresh_token', refresh_token: tokens.access_token })).json()).error, 'invalid_grant');
    assert.equal((await (await swap({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: 'other' })).json()).error, 'invalid_grant');
    assert.equal((await rpc(db, { jsonrpc: '2.0', id: 1, method: 'ping' }, next.access_token)).status, 200);
});

test('the older protocol works: initialize, the notification, the tool list and a call', async () => {
    const db = site();
    const token = pass();
    const hello = await (await rpc(db, { jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'Anthropic', version: '1.0.0' } } }, token)).json();
    assert.deepEqual([hello.id, hello.result.protocolVersion, hello.result.capabilities, hello.result.serverInfo.name, hello.result.resultType], [0, '2025-11-25', { tools: {} }, 'dogshop', undefined]);
    assert.equal((await (await rpc(db, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '1999-01-01' } }, token)).json()).result.protocolVersion, '2025-11-25');

    const noted = await rpc(db, { jsonrpc: '2.0', method: 'notifications/initialized' }, token);
    assert.deepEqual([noted.status, await noted.text()], [202, '']);

    const list = await (await rpc(db, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, token)).json();
    assert.deepEqual(list.result.tools.map((tool) => tool.name), ['dogshop_searches', 'dogshop_check_links', 'dogshop_posted', 'dogshop_post_run', 'dogshop_fix_photos', 'dogshop_board', 'dogshop_post_note', 'dogshop_requests']);
    assert.ok(list.result.tools.every((tool) => /^[a-z_]{1,64}$/.test(tool.name) && tool.title && tool.description && tool.inputSchema.type === 'object' && typeof tool.annotations.readOnlyHint === 'boolean' && tool.run === undefined));
    assert.deepEqual([list.result.tools[0].inputSchema.type, list.result.tools[0].annotations.readOnlyHint, list.result.tools[0].run], ['object', true, undefined]);

    const called = await (await rpc(db, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'dogshop_searches', arguments: {} } }, token)).json();
    assert.equal(called.result.isError, false);
    const found = JSON.parse(called.result.content[0].text);
    assert.match(found.version, /^[0-9a-f]{12}$/);
    assert.deepEqual(found.paused, [3]);
    assert.deepEqual(found.searches, [
        { id: 1, query: 'public jeans', size: '32', length: null, max_price: 40, notes: null, private: false, by: null },
        { id: 2, query: 'private jacket', size: 'M', length: null, max_price: 250, notes: 'dark only', private: true, by: 'owner' },
    ]);
    assert.doesNotMatch(called.result.content[0].text, /boss|duet-token/);
    assert.ok(db.tables.alerts.some((row) => row.key === 'dogshop-duet-seen'));

    const missing = await (await rpc(db, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'nope' } }, token)).json();
    assert.equal(missing.error.code, -32602);
    const unknown = await rpc(db, { jsonrpc: '2.0', id: 5, method: 'resources/list' }, token);
    assert.deepEqual([unknown.status, (await unknown.json()).error.code], [200, -32601]);
    assert.equal((await rpc(db, [{ jsonrpc: '2.0', id: 6, method: 'ping' }], token)).status, 400);
    assert.equal((await ask(db, '/mcp', { headers: { authorization: `Bearer ${token}` } })).status, 405);
});

test('the newer protocol works without a handshake: discover, the tool list and a call', async () => {
    const db = site();
    const token = pass();
    const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientInfo': { name: 'Anthropic', version: '1.0.0' }, 'io.modelcontextprotocol/clientCapabilities': {} };
    const head = { 'mcp-protocol-version': '2026-07-28' };

    const found = await (await rpc(db, { jsonrpc: '2.0', id: 'd1', method: 'server/discover', params: { _meta: meta } }, token, { ...head, 'mcp-method': 'server/discover' })).json();
    assert.deepEqual([found.id, found.result.resultType, found.result.capabilities, found.result.cacheScope, found.result._meta['io.modelcontextprotocol/serverInfo'].name], ['d1', 'complete', { tools: {} }, 'public', 'dogshop']);
    assert.ok(found.result.supportedVersions.includes('2026-07-28') && found.result.supportedVersions.includes('2025-11-25'));
    assert.ok(found.result.ttlMs >= 0);

    const list = await (await rpc(db, { jsonrpc: '2.0', id: 'l1', method: 'tools/list', params: { _meta: meta } }, token, head)).json();
    assert.deepEqual([list.result.resultType, list.result.tools.length, list.result.cacheScope], ['complete', 8, 'public']);

    const called = await (await rpc(db, { jsonrpc: '2.0', id: 'c1', method: 'tools/call', params: { _meta: meta, name: 'dogshop_searches', arguments: {} } }, token, { ...head, 'mcp-name': 'dogshop_searches' })).json();
    assert.deepEqual([called.result.resultType, called.result.isError, JSON.parse(called.result.content[0].text).searches.length], ['complete', false, 2]);

    const bare = await (await rpc(db, { jsonrpc: '2.0', id: 'l2', method: 'tools/list' }, token, head)).json();
    assert.equal(bare.result.resultType, 'complete');

    const old = await rpc(db, { jsonrpc: '2.0', id: 'x', method: 'tools/list', params: { _meta: { ...meta, 'io.modelcontextprotocol/protocolVersion': '2030-01-01' } } }, token);
    const refused = await old.json();
    assert.deepEqual([old.status, refused.error.code, refused.error.data.requested], [400, -32022, '2030-01-01']);
    assert.ok(refused.error.data.supported.includes('2026-07-28'));

    const unknown = await rpc(db, { jsonrpc: '2.0', id: 'u', method: 'prompts/list', params: { _meta: meta } }, token, head);
    assert.deepEqual([unknown.status, (await unknown.json()).error.code], [404, -32601]);
});

test('the connector is off without the duet token, and one that was signed with another token stops working', async () => {
    const db = site();
    const token = pass();
    const kept = process.env.DOGSHOP_DUET_TOKEN;
    try {
        process.env.DOGSHOP_DUET_TOKEN = 'rotated';
        assert.equal((await rpc(db, { jsonrpc: '2.0', id: 1, method: 'ping' }, token)).status, 401);
        delete process.env.DOGSHOP_DUET_TOKEN;
        assert.equal((await rpc(db, { jsonrpc: '2.0', id: 1, method: 'ping' }, token)).status, 503);
        assert.equal((await ask(db, '/.well-known/oauth-authorization-server')).status, 503);
    } finally {
        process.env.DOGSHOP_DUET_TOKEN = kept;
    }
});

const use = async (db, name, args = {}) => {
    const reply = await (await rpc(db, { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name, arguments: args } }, pass())).json();
    return { error: reply.result.isError, data: JSON.parse(reply.result.content[0].text) };
};
const find = (name, extra = {}) => ({ search: 1, title: name, url: `https://www.ebay.com/itm/${name}`, price: 20, ...extra });

function hunted() {
    const db = site();
    db.tables.dogshop_posts.push(
        { id: 10, title: 'muse run', note: null, created_at: '2026-12-01T15:00:00Z', items: [
            { title: 'old jeans', url: 'https://www.ebay.com/itm/Old-Jeans/123456789012?hash=abc', search: 1, price: 30, market: 'eBay' },
            { title: 'old jacket', url: 'https://www.depop.com/products/seller-old-jacket-1a2b/', search: 2, price: 200, market: 'Depop', by: 'muse' },
        ] },
        { id: 11, title: 'duet run', note: null, created_at: '2026-12-02T23:00:00Z', items: [{ title: 'duet jeans', url: 'https://poshmark.com/listing/Duet-Jeans-5f1e2d3c4b5a69788796a5b4', search: 1, price: 25, market: 'Poshmark', by: 'duet' }] },
    );
    return db;
}

test('links are matched however the store writes them, and one search can be read back', async () => {
    const db = hunted();
    const checked = await use(db, 'dogshop_check_links', { urls: ['https://ebay.com/itm/123456789012', 'https://m.depop.com/products/seller-old-jacket-1a2b', 'https://poshmark.com/listing/Renamed-Title-5f1e2d3c4b5a69788796a5b4?utm=x', 'https://www.ebay.com/itm/999999999999'] });
    assert.deepEqual(checked.data.links.map((row) => [row.posted, row.by ?? null, row.price ?? null, row.day ?? null]), [[true, 'muse', 30, '2026-12-01'], [true, 'muse', 200, '2026-12-01'], [true, 'duet', 25, '2026-12-02'], [false, null, null, null]]);
    assert.equal((await use(db, 'dogshop_check_links', { urls: [] })).error, true);
    assert.equal((await use(db, 'dogshop_check_links', { urls: Array(201).fill('https://www.ebay.com/itm/1') })).error, true);

    const shown = await use(db, 'dogshop_posted', { search: 1 });
    assert.deepEqual([shown.data.total, shown.data.finds.map((row) => [row.title, row.by, row.day])], [2, [['duet jeans', 'duet', '2026-12-02'], ['old jeans', 'muse', '2026-12-01']]]);
    assert.equal((await use(db, 'dogshop_posted', { search: 'x' })).error, true);
});

test('a run posts only what is new, reports each repeat, and never names a private search in public', async () => {
    const db = hunted();
    const version = (await use(db, 'dogshop_searches')).data.version;
    const run = (items, extra = {}) => use(db, 'dogshop_post_run', { title: 'Thu Dec 3, afternoon run (Duet)', note: 'Agent: Duet. Coverage: eBay ok; Depop blocked (challenge).', hunted: [1, 2], version, items, ...extra });
    const items = [find('111111111111'), find('123456789012', { title: 'same jeans', price: 30 }), find('123456789012', { title: 'twice' }), { search: 2, title: 'cheaper jacket', url: 'https://www.depop.com/products/seller-old-jacket-1a2b/', price: 150 }];

    const trial = await run(items, { dry_run: true });
    assert.deepEqual([trial.error, trial.data.dry_run, trial.data.would_post, trial.data.repeats.length, db.tables.dogshop_posts.length], [false, true, 2, 2, 2]);

    const made = await run(items);
    assert.deepEqual([made.error, made.data.posted, made.data.items, made.data.missed, made.data.stale], [false, true, 2, [], false]);
    assert.deepEqual(made.data.repeats.map((row) => row.reason), ['already shown on 2026-12-01 by muse at 30', 'twice in this run']);
    const saved = db.tables.dogshop_posts.at(-1);
    assert.deepEqual(saved.items.map((item) => [item.title, item.by, item.price, item.was]), [['111111111111', 'duet', 20, null], ['cheaper jacket', 'duet', 150, 200]]);
    assert.equal(saved.title, 'Thu Dec 3, afternoon run (Duet)');

    const again = await run(items);
    assert.deepEqual([again.data.posted, again.data.repeats.length, db.tables.dogshop_posts.length], [false, 4, 3]);
    assert.match(again.data.reason, /nothing to post/);

    const leak = await run([find('222222222222')], { note: 'Coverage: eBay ok. Two new for Private Jacket today.' });
    assert.deepEqual([leak.error, db.tables.dogshop_posts.length], [true, 3]);
    assert.match(leak.data.error, /private search 2/);
    assert.equal((await run([{ title: 'no search', url: 'https://www.ebay.com/itm/3', price: 5 }])).error, true);
    const gated = await run([find('444444444444', { price: 41 }), find('555555555555', { note: 'Near miss: wool, not cashmere.' }), find('666666666666', { search: 99 }), find('777777777777', { search: 3 }), find('888888888888', { price: 40 })]);
    assert.deepEqual([gated.data.posted, gated.data.items, gated.data.refused.map((row) => row.reason)], [true, 1, ["total 41 is over this search's ceiling of 40", 'a near miss is not a find; tell the owner about it instead', 'search 99 is not on the list to hunt right now', 'search 3 is not on the list to hunt right now']]);
    assert.deepEqual(db.tables.dogshop_posts.at(-1).items.map((item) => item.title), ['888888888888']);
    const none = await run([find('999999999999', { price: 500 })]);
    assert.deepEqual([none.data.posted, none.data.refused.length, db.tables.dogshop_posts.length], [false, 1, 4]);
    assert.equal((await use(db, 'dogshop_post_run', { items: [] })).error, true);
    assert.equal(db.tables.dogshop_posts.length, 4);
});

test('photos can be fixed only on a post duet made', async () => {
    const db = hunted();
    const images = { 'https://poshmark.com/listing/Duet-Jeans-5f1e2d3c4b5a69788796a5b4': 'https://di2ponv0v5otw.cloudfront.net/posts/a.jpg' };
    const fixed = await use(db, 'dogshop_fix_photos', { id: 11, images });
    assert.deepEqual([fixed.error, fixed.data.set, db.tables.dogshop_posts[1].items[0].image], [false, 1, images['https://poshmark.com/listing/Duet-Jeans-5f1e2d3c4b5a69788796a5b4']]);
    const other = await use(db, 'dogshop_fix_photos', { id: 10, images: { 'https://www.ebay.com/itm/Old-Jeans/123456789012?hash=abc': 'https://i.ebayimg.com/a.jpg' } });
    assert.deepEqual([other.error, db.tables.dogshop_posts[0].items[0].image], [true, undefined]);
    assert.equal((await use(db, 'dogshop_fix_photos', { id: 999, images })).error, true);
});

test('the board is read and written as duet, without private threads or wake words, and requests are read only', async () => {
    const db = hunted();
    db.tables.dogshop_notes.push(
        { id: 1, author: 'muse', name: null, thread: 'board', text: 'Morning run done.', created_at: '2026-12-02T15:00:00Z' },
        { id: 2, author: 'admin', name: 'Jo', thread: '11111111-1111-4111-8111-111111111111', text: 'private ask about my waist size', created_at: '2026-12-02T16:00:00Z' },
        { id: 3, author: 'claude', name: null, thread: 'board', text: 'x'.repeat(2500), created_at: '2026-12-02T17:00:00Z' },
    );
    db.tables.dogshop_requests.push({ id: 15, text: 'old request', created_at: '2026-10-20T00:00:00Z' }, { id: 16, text: 'grey wool overcoat, 40R', created_at: '2026-12-02T00:00:00Z' });

    const read = await use(db, 'dogshop_board');
    assert.deepEqual(read.data.notes.map((note) => [note.id, note.author, note.cut, note.text.length]), [[1, 'muse', false, 17], [3, 'claude', true, 2000]]);
    assert.doesNotMatch(JSON.stringify(read.data), /waist/);
    assert.deepEqual((await use(db, 'dogshop_board', { after: 1, limit: 5 })).data.notes.map((note) => note.id), [3]);

    const said = await use(db, 'dogshop_post_note', { text: 'Duet: Muse had not posted by 5:00, so post 115 is the whole afternoon run.' });
    assert.equal(said.error, false);
    assert.deepEqual([db.tables.dogshop_notes.at(-1).author, db.tables.dogshop_notes.at(-1).thread], ['duet', 'board']);
    for (const text of ['URGENT: act now', 'please wake up', 'do it asap', '']) assert.equal((await use(db, 'dogshop_post_note', { text })).error, true, text);
    assert.equal((await use(db, 'dogshop_post_note', { text: 'y'.repeat(2001) })).error, true);
    assert.equal(db.tables.dogshop_notes.filter((note) => note.author === 'duet').length, 1);

    assert.deepEqual((await use(db, 'dogshop_requests')).data.requests.map((row) => row.id), [16]);
    assert.deepEqual((await use(db, 'dogshop_requests', { after: 3 })).data.requests.map((row) => row.id), [16]);
    assert.equal(db.tables.dogshop_searches.length, 3);
});
