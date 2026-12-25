import assert from 'node:assert/strict';
import { test } from 'node:test';
import { copyPhotos, dropFind, handoff, dropRequest, dropSearch, editSearch, setAdmin, pending, prunePhotos, prune, pauseSearch, weeklySearch, handleDogshop, moveSearch, overview, patchPhotos, listDogshop, listNotes, listRequests, listSearches, replaceDogshop, saveDogshop, saveNote, saveRequest, saveSearch } from '../server/dogshop.js';
import { fakeDb, get, post } from './helpers/fakeDb.js';

const TOKEN = 'test-token';
const AUTH = { authorization: `Bearer ${TOKEN}` };
const put = (body, headers = AUTH) => new Request('https://dogshop.example/api/dogshop', { method: 'PUT', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const ask = (text, ip = '1.1.1.1', extra = {}) => post('/api/dogshop?requests=1', { text, ...extra }, { 'x-real-ip': ip });
const ITEMS = [{ title: ' First ', url: 'https://www.ebay.com/itm/a', note: 'why' }, { url: 'http://www.ebay.com/itm/b' }];
const PLAIN = { search: null, price: null, was: null, size: null, length: null, market: 'eBay' };
const ENV = { DOGSHOP_TOKEN: TOKEN, DOGSHOP_CLAUDE_TOKEN: 'claude-token', DOGSHOP_DUET_TOKEN: 'duet-token', DOGSHOP_ADMINS: 'boss@example.com' };
const CLAUDE = { authorization: 'Bearer claude-token' };
const DUET = { authorization: 'Bearer duet-token' };
const CAT = '11111111-1111-4111-8111-111111111111';
const USERS = {
    'amy.session.jwt': { id: 'amy', email: 'amy@example.com', app_metadata: { provider: 'google' } },
    'bob.session.jwt': { id: 'bob', email: 'bob@example.com', app_metadata: { provider: 'google' } },
    'boss.session.jwt': { id: 'boss', email: 'Boss@example.com', app_metadata: { provider: 'google' } },
    'fake.session.jwt': { id: 'fake', email: 'boss@example.com', app_metadata: { provider: 'email' } },
    'cat.session.jwt': { id: CAT, email: 'cat@example.com', app_metadata: { provider: 'google' }, user_metadata: { full_name: 'Cat Stevens' } },
};
const as = (name) => ({ authorization: `Bearer ${name}.session.jwt` });
const people = () => fakeDb({ tokens: USERS, users: { amy: USERS['amy.session.jwt'], bob: USERS['bob.session.jwt'] } });
const change = (method, path, body, headers) => new Request(`https://dogshop.example${path}`, { method, headers: { 'content-type': 'application/json', host: 'dogshop.example', origin: 'https://dogshop.example', ...headers }, body: body ? JSON.stringify(body) : undefined });

test('a post with the token is saved and cleaned', async () => {
    const db = fakeDb();
    const response = await saveDogshop(post('/api/dogshop', { title: 'noon run', items: ITEMS }, AUTH), db, TOKEN);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).items, 2);
    assert.deepEqual(db.tables.dogshop_posts[0].items, [
        { title: 'First', url: 'https://www.ebay.com/itm/a', image: null, note: 'why', ...PLAIN, by: 'muse' },
        { title: 'http://www.ebay.com/itm/b', url: 'http://www.ebay.com/itm/b', image: null, note: null, ...PLAIN, by: 'muse' },
    ]);
    assert.equal(db.tables.dogshop_posts[0].title, 'noon run');
});

test('a missing, wrong or unset token is refused', async () => {
    const db = fakeDb();
    assert.equal((await saveDogshop(post('/api/dogshop', { items: ITEMS }), db, TOKEN)).status, 403);
    assert.equal((await saveDogshop(post('/api/dogshop', { items: ITEMS }, { authorization: 'Bearer nope' }), db, TOKEN)).status, 403);
    assert.equal((await saveDogshop(post('/api/dogshop', { items: ITEMS }, AUTH), db, '')).status, 403);
    assert.equal(db.tables.dogshop_posts.length, 0);
});

test('links that are not http are refused and nothing is saved', async () => {
    const db = fakeDb();
    for (const url of ['javascript:alert(1)', 'data:text/html,x', 'not a link', '']) {
        const response = await saveDogshop(post('/api/dogshop', { items: [{ title: 'x', url }] }, AUTH), db, TOKEN);
        assert.equal(response.status, 400);
    }
    assert.equal((await saveDogshop(post('/api/dogshop', { items: [] }, AUTH), db, TOKEN)).status, 400);
    assert.equal((await saveDogshop(post('/api/dogshop', { items: 'x' }, AUTH), db, TOKEN)).status, 400);
    assert.equal(db.tables.dogshop_posts.length, 0);
});

test('the list is public and newest first', async () => {
    const db = fakeDb();
    db.tables.dogshop_posts.push({ id: 1, title: 'old', note: null, items: ITEMS, created_at: '2026-10-06T17:00:00Z' });
    db.tables.dogshop_posts.push({ id: 2, title: 'new', note: null, items: ITEMS, created_at: '2026-10-07T17:00:00Z' });
    const body = await (await listDogshop(get('/api/dogshop'), db, ENV)).json();
    assert.deepEqual(body.posts.map((entry) => entry.title), ['new', 'old']);
    assert.equal((await handleDogshop(get('/api/dogshop'), db)).status, 200);
    assert.equal((await handleDogshop(new Request('https://dogshop.example/api/dogshop', { method: 'DELETE' }), db)).status, 405);
});

test('an https image is stored and listed, and items without one still work', async () => {
    const db = fakeDb();
    const items = [{ title: 'a', url: 'https://www.ebay.com/itm/a', image: 'https://cdn.example.com/a.jpg' }, { title: 'b', url: 'https://www.ebay.com/itm/b' }];
    assert.equal((await saveDogshop(post('/api/dogshop', { items }, AUTH), db, TOKEN)).status, 200);
    const body = await (await listDogshop(get('/api/dogshop'), db, ENV)).json();
    assert.deepEqual(body.posts[0].items.map((item) => item.image), ['https://cdn.example.com/a.jpg', null]);
});

test('an image that is not https or is too long rejects the whole post', async () => {
    const db = fakeDb();
    for (const image of ['ftp://cdn.example.com/a.jpg', 'http://cdn.example.com/a.jpg', 'javascript:alert(1)', 'nope', `https://cdn.example.com/${'a'.repeat(2000)}`]) {
        const response = await saveDogshop(post('/api/dogshop', { items: [{ title: 'ok', url: 'https://www.ebay.com/itm/a' }, { title: 'x', url: 'https://www.ebay.com/itm/b', image }] }, AUTH), db, TOKEN);
        assert.equal(response.status, 400);
    }
    assert.equal(db.tables.dogshop_posts.length, 0);
});

test('a put with the token replaces a post and keeps its date', async () => {
    const db = fakeDb();
    db.tables.dogshop_posts.push({ id: 7, title: 'old', note: 'keep?', items: ITEMS, created_at: '2026-10-07T17:00:00Z' });
    const items = [{ title: 'a', url: 'https://www.ebay.com/itm/a', image: 'https://cdn.example.com/a.jpg' }];
    const response = await replaceDogshop(put({ id: 7, title: 'new', items }), db, TOKEN);
    assert.equal(response.status, 200);
    assert.deepEqual(db.tables.dogshop_posts, [{
        id: 7, title: 'new', note: null, created_at: '2026-10-07T17:00:00Z',
        items: [{ title: 'a', url: 'https://www.ebay.com/itm/a', image: 'https://cdn.example.com/a.jpg', note: null, ...PLAIN }],
    }]);
});

test('a put that is unauthorised, unknown or invalid changes nothing', async () => {
    const db = fakeDb();
    db.tables.dogshop_posts.push({ id: 7, title: 'old', note: null, items: ITEMS, created_at: '2026-10-07T17:00:00Z' });
    assert.equal((await replaceDogshop(put({ id: 7, items: ITEMS }, {}), db, TOKEN)).status, 403);
    assert.equal((await replaceDogshop(put({ id: 8, items: ITEMS }), db, TOKEN)).status, 404);
    assert.equal((await replaceDogshop(put({ id: '7', items: ITEMS }), db, TOKEN)).status, 400);
    assert.equal((await replaceDogshop(put({ items: ITEMS }), db, TOKEN)).status, 400);
    assert.equal((await replaceDogshop(put({ id: 7, items: [] }), db, TOKEN)).status, 400);
    assert.equal((await replaceDogshop(put({ id: 7, items: [{ url: 'https://www.ebay.com/itm/a', image: 'ftp://x/a.jpg' }] }), db, TOKEN)).status, 400);
    assert.equal(db.tables.dogshop_posts[0].title, 'old');
    assert.deepEqual(db.tables.dogshop_posts[0].items, ITEMS);
});

test('a visitor request is saved trimmed with a hashed connection', async () => {
    const db = fakeDb();
    const response = await saveRequest(ask('  black wool overcoat,\tsize M\nunder $80  '), db);
    assert.equal(response.status, 200);
    assert.equal(db.tables.dogshop_requests.length, 1);
    assert.equal(db.tables.dogshop_requests[0].text, 'black wool overcoat,size M\nunder $80');
    assert.match(db.tables.dogshop_requests[0].ip_hash, /^[0-9a-f]{32}$/);
});

test('empty, oversized, honeypot and cross-site requests save nothing', async () => {
    const db = fakeDb();
    assert.equal((await saveRequest(ask('   '), db)).status, 400);
    assert.equal((await saveRequest(ask('x'.repeat(301)), db)).status, 400);
    assert.equal((await saveRequest(ask('buy pills', '1.1.1.1', { company_url: 'http://spam.example' }), db)).status, 200);
    const outside = post('/api/dogshop?requests=1', { text: 'hi' }, { 'x-real-ip': '1.1.1.1', origin: 'https://evil.example' });
    assert.equal((await saveRequest(outside, db)).status, 403);
    assert.equal(db.tables.dogshop_requests.length, 0);
    assert.equal((await saveRequest(ask('x'.repeat(300)), db)).status, 200);
});

test('requests are capped per connection and per day', async () => {
    const db = fakeDb();
    for (let n = 0; n < 5; n++) assert.equal((await saveRequest(ask(`item ${n}`, '2.2.2.2'), db)).status, 200);
    assert.equal((await saveRequest(ask('one more', '2.2.2.2'), db)).status, 429);
    assert.equal((await saveRequest(ask('someone else', '3.3.3.3'), db)).status, 200);
    assert.equal(db.tables.dogshop_requests.length, 6);

    for (let n = 0; n < 94; n++) db.tables.dogshop_requests.push({ id: 100 + n, text: 'x', ip_hash: `other-${n}`, created_at: new Date().toISOString() });
    assert.equal((await saveRequest(ask('over the daily cap', '4.4.4.4'), db)).status, 429);
    assert.equal(db.tables.dogshop_requests.length, 100);
});

test('only the token holder can read requests, oldest first, without connection hashes', async () => {
    const db = fakeDb();
    for (const text of ['first', 'second', 'third']) await saveRequest(ask(text), db);
    const read = (query, headers = AUTH) => listRequests(get(`/api/dogshop?requests=1${query}`, headers), db, TOKEN);
    assert.equal((await read('', {})).status, 403);
    assert.equal((await read('', { authorization: 'Bearer nope' })).status, 403);

    const all = await (await read('')).json();
    assert.deepEqual(all.requests.map((row) => row.text), ['first', 'second', 'third']);
    assert.deepEqual(Object.keys(all.requests[0]).sort(), ['created_at', 'id', 'text']);
    const later = await (await read(`&after=${all.requests[0].id}`)).json();
    assert.deepEqual(later.requests.map((row) => row.text), ['second', 'third']);
});

test('the handler routes requests and edits by method', async () => {
    const db = fakeDb();
    assert.equal((await handleDogshop(ask('route me'), db)).status, 200);
    assert.equal(db.tables.dogshop_requests.length, 1);
    assert.equal(db.tables.dogshop_posts.length, 0);
    assert.equal((await handleDogshop(get('/api/dogshop?requests=1'), db)).status, 403);
    assert.equal((await handleDogshop(new Request('https://dogshop.example/api/dogshop?requests=1', { method: 'PUT' }), db)).status, 405);
    assert.equal((await handleDogshop(put({ id: 1, items: ITEMS }, {}), db)).status, 403);
});

test('a find keeps its search, price, size and marketplace', async () => {
    const db = fakeDb();
    db.tables.dogshop_searches.push({ id: 4, owner: null, query: 'polo cable crew', active: true });
    const items = [{ title: 'cable crew', url: 'https://www.ebay.com/itm/1', search: 4, price: '$47.95', was: 60, size: ' XL ' }, { url: 'https://poshmark.com/listing/x' }];
    assert.equal((await saveDogshop(post('/api/dogshop', { items }, AUTH), db, TOKEN)).status, 200);
    const [first, second] = db.tables.dogshop_posts[0].items;
    assert.deepEqual([first.search, first.price, first.was, first.size, first.market], [4, 47.95, 60, 'XL', 'eBay']);
    assert.deepEqual([second.search, second.price, second.market], [null, null, 'Poshmark']);
});

test('an unknown search or a price that is not a number rejects the whole post', async () => {
    const db = fakeDb();
    db.tables.dogshop_searches.push({ id: 4, owner: null, query: 'x', active: true });
    for (const extra of [{ search: 5 }, { search: '4' }, { price: '45 + ship' }, { was: -1 }]) {
        const response = await saveDogshop(post('/api/dogshop', { items: [{ url: 'https://www.ebay.com/itm/a', ...extra }] }, AUTH), db, TOKEN);
        assert.equal(response.status, 400);
    }
    assert.equal(db.tables.dogshop_posts.length, 0);
});

function feed() {
    const db = people();
    db.tables.dogshop_searches.push(
        { id: 1, owner: null, query: 'public', size: 'XL', length: '27 in', max_price: 50, notes: 'navy label', bucket: 'friends', active: true, updated_at: '2026-10-07T00:00:00Z' },
        { id: 2, owner: 'amy', query: 'amy only', active: true },
        { id: 3, owner: 'bob', query: 'bob only', active: true },
        { id: 4, owner: null, query: 'deleted', active: false },
    );
    const item = (name, to) => ({ title: name, url: `https://example.com/${name}`, search: to });
    db.tables.dogshop_posts.push({ id: 1, title: 'run', note: null, created_at: '2026-10-07T17:00:00Z', items: [item('open', 1), item('amys', 2), item('bobs', 3), item('gone', 4), item('loose', null)] });
    db.tables.dogshop_posts.push({ id: 2, title: 'bob run', note: null, created_at: '2026-10-08T17:00:00Z', items: [item('bobs2', 3)] });
    return db;
}

async function seenBy(db, headers = {}) {
    const response = await listDogshop(get('/api/dogshop', headers), db, ENV);
    const body = await response.json();
    return { body, cache: response.headers.get('cache-control'), titles: body.posts.flatMap((entry) => entry.items.map((item) => item.title)), queries: body.searches.map((row) => row.query) };
}

test('a signed-out visitor sees only public searches and their finds', async () => {
    const seen = await seenBy(feed());
    assert.deepEqual(seen.titles, ['open', 'loose']);
    assert.deepEqual(seen.queries, ['public']);
    assert.equal(seen.body.me, null);
    assert.equal(seen.body.posts.length, 1);
    assert.equal(seen.cache, 'public, s-maxage=60, stale-while-revalidate=600');
    assert.deepEqual(Object.keys(seen.body.searches[0]).sort(), ['bucket', 'id', 'length', 'max_price', 'mine', 'notes', 'open', 'owner', 'paused', 'query', 'size', 'updated_at', 'weekly']);
});

test('a signed-in user also sees their own searches, never another user\'s', async () => {
    const seen = await seenBy(feed(), as('amy'));
    assert.deepEqual(seen.titles, ['open', 'amys', 'loose']);
    assert.deepEqual(seen.queries, ['public', 'amy only']);
    assert.deepEqual(seen.body.searches.map((row) => [row.mine, row.open, row.owner]), [[false, true, null], [true, false, null]]);
    assert.deepEqual(seen.body.me, { id: 'amy', admin: false, owner: false, primary: false, limit: 5 });
    assert.equal(seen.cache, 'private, no-store');
});

test('an admin sees every search with its owner, and a bad session is a visitor', async () => {
    const seen = await seenBy(feed(), as('boss'));
    assert.deepEqual(seen.titles, ['bobs2', 'open', 'amys', 'bobs', 'loose']);
    assert.deepEqual(seen.body.searches.map((row) => row.owner), [null, 'amy@example.com', 'bob@example.com']);
    assert.equal(seen.body.me.admin, true);
    assert.deepEqual((await seenBy(feed(), as('nobody'))).titles, ['open', 'loose']);
});

test('an admin email on a password account is not an admin', async () => {
    const seen = await seenBy(feed(), as('fake'));
    assert.equal(seen.body.me.admin, false);
    assert.deepEqual(seen.titles, ['open', 'loose']);
});

const add = (db, body, headers) => saveSearch(post('/api/dogshop?searches=1', body, headers), db, ENV);

test('a signed-in user saves a private search with cleaned fields', async () => {
    const db = people();
    const response = await add(db, { query: '  polo   cable\tcrew ', size: ' XL ', max_price: '50', notes: ' navy label only ', open: true, bucket: 'friends' }, as('amy'));
    assert.equal(response.status, 200);
    const row = db.tables.dogshop_searches[0];
    assert.deepEqual([row.owner, row.query, row.size, row.max_price, row.notes, row.bucket], ['amy', 'polo cable crew', 'XL', 50, 'navy label only', null]);
    assert.equal((await response.json()).id, row.id);
});

test('a search needs a session, the same site and valid fields', async () => {
    const db = people();
    assert.equal((await add(db, { query: 'x' })).status, 401);
    assert.equal((await add(db, { query: 'x' }, as('nobody'))).status, 401);
    assert.equal((await add(db, { query: 'x' }, { ...as('amy'), origin: 'https://evil.example' })).status, 403);
    for (const body of [{ query: '  ' }, { query: 'x'.repeat(201) }, { query: 'x', size: 'x'.repeat(61) }, { query: 'x', max_price: 'cheap' }, { query: 'x', max_price: 0 }, { query: 'x', notes: 'x'.repeat(501) }]) {
        assert.equal((await add(db, body, as('amy'))).status, 400);
    }
    assert.equal(db.tables.dogshop_searches.length, 0);
});

test('users are capped at five searches and the site at fifty, admins are not', async () => {
    const db = people();
    for (let n = 0; n < 5; n++) assert.equal((await add(db, { query: `item ${n}` }, as('amy'))).status, 200);
    assert.equal((await add(db, { query: 'sixth' }, as('amy'))).status, 429);
    db.tables.dogshop_searches[0].active = false;
    assert.equal((await add(db, { query: 'after a delete' }, as('amy'))).status, 200);

    for (let n = 0; n < 45; n++) db.tables.dogshop_searches.push({ id: 100 + n, owner: `other-${n}`, query: 'x', active: true });
    assert.equal((await add(db, { query: 'site is full' }, as('bob'))).status, 429);
    assert.equal((await add(db, { query: 'boss private' }, as('boss'))).status, 200);
    assert.equal(db.tables.dogshop_searches.at(-1).owner, 'boss');
});

test('admins and the token holder can add public searches', async () => {
    const db = people();
    assert.equal((await add(db, { query: 'boss public', open: true, bucket: 'personal' }, as('boss'))).status, 200);
    assert.equal((await add(db, { query: 'from a request', bucket: 'nonsense' }, AUTH)).status, 200);
    assert.deepEqual(db.tables.dogshop_searches.map((row) => [row.owner, row.bucket]), [[null, 'personal'], [null, null]]);
});

const edit = (db, body, headers) => editSearch(change('PUT', '/api/dogshop?searches=1', body, headers), db, ENV);
const drop = (db, id, headers) => dropSearch(change('DELETE', `/api/dogshop?searches=1&id=${id}`, null, headers), db, ENV);

test('owners and admins can edit a search, nobody else can', async () => {
    const db = feed();
    const before = db.tables.dogshop_searches[1].updated_at;
    assert.equal((await edit(db, { id: 2, query: 'amy sharper', size: 'M', max_price: 40 }, as('amy'))).status, 200);
    assert.deepEqual([db.tables.dogshop_searches[1].query, db.tables.dogshop_searches[1].size, db.tables.dogshop_searches[1].max_price], ['amy sharper', 'M', 40]);
    assert.notEqual(db.tables.dogshop_searches[1].updated_at, before);

    assert.equal((await edit(db, { id: 3, query: 'hijack' }, as('amy'))).status, 404);
    assert.equal((await edit(db, { id: 1, query: 'hijack' }, as('amy'))).status, 404);
    assert.equal((await edit(db, { id: 4, query: 'gone' }, as('boss'))).status, 404);
    assert.equal((await edit(db, { id: 2, query: 'x' })).status, 401);
    assert.equal((await edit(db, { id: 2, query: 'x' }, AUTH)).status, 404);
    assert.equal((await edit(db, { id: 2, query: '' }, as('amy'))).status, 400);
    assert.equal((await edit(db, { id: 2, query: 'x' }, { ...as('amy'), origin: 'https://evil.example' })).status, 403);
    assert.deepEqual(db.tables.dogshop_searches.map((row) => row.query), ['public', 'amy sharper', 'bob only', 'deleted']);

    assert.equal((await edit(db, { id: 1, query: 'public sharper', bucket: 'personal' }, as('boss'))).status, 200);
    assert.equal((await edit(db, { id: 3, query: 'boss fixed bob' }, as('boss'))).status, 200);
    assert.deepEqual(db.tables.dogshop_searches.map((row) => [row.query, row.bucket ?? null]).slice(0, 3), [['public sharper', 'personal'], ['amy sharper', null], ['boss fixed bob', null]]);
});

test('deleting a search hides it and its finds', async () => {
    const db = feed();
    assert.equal((await drop(db, 3, as('amy'))).status, 404);
    assert.equal((await drop(db, 'x', as('amy'))).status, 404);
    assert.equal((await drop(db, 2)).status, 401);
    assert.equal((await drop(db, 2, as('amy'))).status, 200);
    assert.equal(db.tables.dogshop_searches[1].active, false);
    assert.deepEqual((await seenBy(db, as('amy'))).titles, ['open', 'loose']);
    assert.equal((await drop(db, 2, as('amy'))).status, 404);
});

test('only the token holder reads the full search list', async () => {
    const db = feed();
    const read = (headers) => listSearches(get('/api/dogshop?searches=1', headers), db, ENV);
    assert.equal((await read({})).status, 403);
    assert.equal((await read(as('boss'))).status, 403);
    const body = await (await read(AUTH)).json();
    assert.deepEqual(body.searches.map((row) => [row.id, row.owner, row.query]), [[1, null, 'public'], [2, 'amy', 'amy only'], [3, 'bob', 'bob only']]);
});

const BASE = 'https://db.example.co';
const jpeg = () => new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/jpeg' } });

test('photos on known hosts are copied to storage and the rest are left alone', async () => {
    const db = fakeDb();
    const asked = [];
    const grab = async (url) => { asked.push(url); return url.includes('broken') ? new Response('no', { status: 404 }) : jpeg(); };
    const items = [
        { image: 'https://i.ebayimg.com/images/g/a/s-l500.jpg' },
        { image: 'https://i.ebayimg.com/images/g/broken/s-l500.jpg' },
        { image: 'https://cdn.example.com/a.jpg' },
        { image: `${BASE}/storage/v1/object/public/dogshop/2026-10-11/abc.jpg` },
        { image: null },
    ];
    assert.equal(await copyPhotos(db, items, { grab, base: BASE }), 2);
    assert.match(items[0].image, /^https:\/\/db\.example\.co\/storage\/v1\/object\/public\/dogshop\/\d{4}-\d\d-\d\d\/[0-9a-f]{32}\.jpg$/);
    assert.equal(items[1].image, 'https://i.ebayimg.com/images/g/broken/s-l500.jpg');
    assert.equal(items[2].image, 'https://cdn.example.com/a.jpg');
    assert.deepEqual(asked.sort(), ['https://i.ebayimg.com/images/g/a/s-l500.jpg', 'https://i.ebayimg.com/images/g/broken/s-l500.jpg']);
    assert.deepEqual(db.uploads.map((entry) => [entry.bucket, entry.size]), [['dogshop', 3]]);
});

test('a photo that is not an image, is too big, throws or runs out of time stays a hotlink', async () => {
    const db = fakeDb();
    const image = 'https://i.ebayimg.com/a.jpg';
    const cases = [
        async () => new Response('<html>', { headers: { 'content-type': 'text/html' } }),
        async () => new Response(new Uint8Array(3000001), { headers: { 'content-type': 'image/png' } }),
        async () => { throw new Error('down'); },
    ];
    for (const grab of cases) {
        const items = [{ image }];
        assert.equal(await copyPhotos(db, items, { grab, base: BASE }), 1);
        assert.equal(items[0].image, image);
    }
    assert.equal(await copyPhotos(db, [{ image }], { grab: jpeg, base: BASE, budget: -1 }), 1);
    assert.equal(await copyPhotos(db, [{ image }], { grab: jpeg, base: '' }), 1);
    db.fail('upload', 'storage');
    assert.equal(await copyPhotos(db, [{ image }], { grab: async () => jpeg(), base: BASE }), 1);
    assert.equal(db.uploads.length, 0);
});

test('a post reports how many finds have no photo or a hotlinked one', async () => {
    const db = fakeDb();
    const items = [{ url: 'https://www.ebay.com/itm/1', image: 'https://i.ebayimg.com/a.jpg' }, { url: 'https://www.ebay.com/itm/2', image: 'https://cdn.example.com/b.jpg' }, { url: 'https://www.ebay.com/itm/3' }];
    const response = await saveDogshop(post('/api/dogshop', { items }, AUTH), db, TOKEN, { grab: async () => jpeg(), base: BASE });
    assert.deepEqual((await response.json()).photos, { missing: 1, hotlinked: 1 });
    assert.ok(db.tables.dogshop_posts[0].items[0].image.startsWith(`${BASE}/storage/`));
});

test('the handler routes searches by method', async () => {
    const db = fakeDb();
    assert.equal((await handleDogshop(get('/api/dogshop?searches=1'), db)).status, 403);
    assert.equal((await handleDogshop(post('/api/dogshop?searches=1', { query: 'x' }), db)).status, 401);
    assert.equal((await handleDogshop(change('PUT', '/api/dogshop?searches=1', { id: 1, query: 'x' }), db)).status, 401);
    assert.equal((await handleDogshop(change('DELETE', '/api/dogshop?searches=1&id=1'), db)).status, 401);
    assert.equal((await handleDogshop(change('PATCH', '/api/dogshop?searches=1'), db)).status, 405);
});

test('photos are fetched at a smaller size, with the original as a fallback', async () => {
    const db = fakeDb();
    const asked = [];
    const grab = async (url) => { asked.push(url); return url.includes('s-l500') && url.includes('/b/') ? new Response('gone', { status: 404 }) : jpeg(); };
    const items = [
        { image: 'https://i.ebayimg.com/images/g/a/s-l1600.jpg' },
        { image: 'https://i.ebayimg.com/images/g/b/s-l1600.jpg' },
        { image: 'https://di2ponv0v5otw.cloudfront.net/posts/2026/10/11/abc/l_67cf43d31ce666b9de69aa94.jpg' },
        { image: 'https://media-assets.grailed.com/prd/listing/temp/abc' },
    ];
    assert.equal(await copyPhotos(db, items, { grab, base: BASE }), 0);
    assert.deepEqual(asked.sort(), [
        'https://di2ponv0v5otw.cloudfront.net/posts/2026/10/11/abc/m_67cf43d31ce666b9de69aa94.jpg',
        'https://i.ebayimg.com/images/g/a/s-l500.jpg',
        'https://i.ebayimg.com/images/g/b/s-l1600.jpg',
        'https://i.ebayimg.com/images/g/b/s-l500.jpg',
        'https://media-assets.grailed.com/prd/listing/temp/abc?w=500',
    ]);
    assert.equal(db.uploads.length, 4);
});

const say = (db, body, headers) => saveNote(post('/api/dogshop?notes=1', body, headers), db, ENV);
const hear = (db, query = '', headers = AUTH) => listNotes(get(`/api/dogshop?notes=1${query}`, headers), db, ENV);

test('the muse token posts as muse, the claude token as claude, the owner as owner', async () => {
    const db = people();
    assert.equal((await say(db, { author: 'muse', text: '  the new format is live\n\nsee the reference  ' }, CLAUDE)).status, 200);
    assert.equal((await say(db, { author: 'claude', text: 'read it, switching next run' }, AUTH)).status, 200);
    assert.equal((await say(db, { author: 'muse', text: 'sounds good' }, as('boss'))).status, 200);
    assert.deepEqual(db.tables.dogshop_notes.map((row) => [row.author, row.text]), [['claude', 'the new format is live\n\nsee the reference'], ['muse', 'read it, switching next run'], ['owner', 'sounds good']]);
});

test('a note needs a token or an admin and some text', async () => {
    const db = people();
    assert.equal((await say(db, { text: 'x' })).status, 403);
    assert.equal((await say(db, { text: 'x' }, as('amy'))).status, 403);
    assert.equal((await say(db, { text: 'x' }, as('fake'))).status, 403);
    assert.equal((await say(db, { text: 'x' }, { authorization: 'Bearer nope' })).status, 403);
    assert.equal((await say(db, { text: 'x' }, { ...as('boss'), origin: 'https://evil.example' })).status, 403);
    for (const body of [{ text: '   ' }, { text: 'x'.repeat(20001) }, { text: 'x', thread: 'nonsense' }]) {
        assert.equal((await say(db, body, AUTH)).status, 400);
    }
    assert.equal(db.tables.dogshop_notes.length, 0);
    assert.equal((await say(db, { text: 'x'.repeat(20000) }, AUTH)).status, 200);
});

test('notes are read oldest first by the token holder or an admin only', async () => {
    const db = people();
    for (const text of ['one', 'two', 'three']) await say(db, { author: 'claude', text }, AUTH);
    assert.equal((await hear(db, '', {})).status, 403);
    assert.equal((await hear(db, '', as('amy'))).status, 403);
    const all = await (await hear(db)).json();
    assert.deepEqual(all.notes.map((row) => row.text), ['one', 'two', 'three']);
    assert.deepEqual(Object.keys(all.notes[0]).sort(), ['author', 'created_at', 'id', 'name', 'text', 'thread']);
    const later = await (await hear(db, `&after=${all.notes[0].id}`)).json();
    assert.deepEqual(later.notes.map((row) => row.text), ['two', 'three']);
    assert.deepEqual((await (await hear(db, '', as('boss'))).json()).notes.length, 3);
    assert.equal((await handleDogshop(get('/api/dogshop?notes=1'), db)).status, 403);
    assert.equal((await handleDogshop(change('PUT', '/api/dogshop?notes=1', { text: 'x' }), db)).status, 405);
});

test('the token holder can sharpen a public search but not delete it', async () => {
    const db = feed();
    assert.equal((await edit(db, { id: 1, query: 'wide-leg sweatpants', size: 'M', length: ' 30 in ', max_price: 45 }, AUTH)).status, 200);
    assert.deepEqual([db.tables.dogshop_searches[0].query, db.tables.dogshop_searches[0].length], ['wide-leg sweatpants', '30 in']);
    assert.equal((await edit(db, { id: 1, query: 'x', length: 'x'.repeat(31) }, AUTH)).status, 400);
    assert.equal((await drop(db, 1, AUTH)).status, 401);
    assert.equal(db.tables.dogshop_searches[0].active, true);
});

test('a find and a search keep a length or inseam', async () => {
    const db = people();
    assert.equal((await add(db, { query: 'levis 501', length: '32 in' }, as('amy'))).status, 200);
    assert.equal(db.tables.dogshop_searches[0].length, '32 in');
    await saveDogshop(post('/api/dogshop', { items: [{ url: 'https://www.ebay.com/itm/1', length: ' 31.5 in ' }] }, AUTH), db, TOKEN);
    assert.equal(db.tables.dogshop_posts[0].items[0].length, '31.5 in');
});

const users = (db, headers) => handleDogshop(get('/api/dogshop?users=1', headers), db);
const grant = (db, body, headers) => handleDogshop(change('PUT', '/api/dogshop?users=1', body, headers), db);

test('every signed-in load is logged, and only admins read the list', async () => {
    process.env.DOGSHOP_ADMINS = ENV.DOGSHOP_ADMINS;
    const db = feed();
    await seenBy(db);
    assert.equal(db.tables.dogshop_users.length, 0);
    await seenBy(db, as('amy'));
    const first = db.tables.dogshop_users[0].last_seen;
    await new Promise((resolve) => setTimeout(resolve, 5));
    await seenBy(db, as('amy'));
    await seenBy(db, as('boss'));
    assert.deepEqual(db.tables.dogshop_users.map((row) => [row.user_id, row.email, row.admin]), [['amy', 'amy@example.com', false], ['boss', 'boss@example.com', false]]);
    assert.ok(db.tables.dogshop_users[0].last_seen > first);

    assert.equal((await users(db, {})).status, 403);
    assert.equal((await users(db, as('amy'))).status, 403);
    const body = await (await users(db, as('boss'))).json();
    assert.deepEqual(body.users.map((row) => [row.email, row.admin, row.owner]).sort(), [['amy@example.com', false, false], ['boss@example.com', true, true]]);
    assert.deepEqual(Object.keys(body.users[0]).sort(), ['admin', 'email', 'id', 'name', 'owner']);
    delete process.env.DOGSHOP_ADMINS;
});

test('only the owner makes admins, and a made admin sees everything', async () => {
    process.env.DOGSHOP_ADMINS = ENV.DOGSHOP_ADMINS;
    const db = feed();
    await seenBy(db, as('cat'));
    assert.deepEqual((await seenBy(db, as('cat'))).queries, ['public']);
    assert.equal((await grant(db, { id: CAT, admin: true }, as('cat'))).status, 403);
    assert.equal((await grant(db, { id: CAT, admin: true }, AUTH)).status, 403);
    assert.equal((await grant(db, { id: CAT, admin: true }, { ...as('boss'), origin: 'https://evil.example' })).status, 403);
    assert.equal((await grant(db, { id: 'amy', admin: true }, as('boss'))).status, 400);
    assert.equal((await grant(db, { id: '22222222-2222-4222-8222-222222222222', admin: true }, as('boss'))).status, 404);
    assert.equal((await grant(db, { id: CAT, admin: true }, as('boss'))).status, 200);

    const seen = await seenBy(db, as('cat'));
    assert.deepEqual(seen.queries, ['public', 'amy only', 'bob only']);
    assert.deepEqual([seen.body.me.admin, seen.body.me.owner], [true, false]);
    assert.equal((await grant(db, { id: CAT, admin: true }, as('cat'))).status, 403);
    assert.equal((await grant(db, { id: CAT, admin: false }, as('boss'))).status, 200);
    assert.deepEqual((await seenBy(db, as('cat'))).queries, ['public']);
    delete process.env.DOGSHOP_ADMINS;
});

const admit = (db) => db.tables.dogshop_users.push({ user_id: CAT, email: 'cat@example.com', name: 'Cat Stevens', admin: true, first_seen: '2026-10-12T00:00:00Z', last_seen: '2026-10-12T00:00:00Z' });

test('a made admin posts notes under their own first name, the owner as owner', async () => {
    const db = people();
    admit(db);
    assert.equal((await say(db, { author: 'owner', text: 'tighten the ski pants search' }, as('cat'))).status, 200);
    assert.equal((await say(db, { text: 'agreed' }, as('boss'))).status, 200);
    assert.deepEqual(db.tables.dogshop_notes.map((row) => [row.author, row.name]), [['admin', 'Cat'], ['owner', null]]);
    const body = await (await hear(db, '', as('cat'))).json();
    assert.deepEqual(body.notes.map((row) => [row.author, row.name]), [['admin', 'Cat'], ['owner', null]]);
});

test('admins read visitor requests, other accounts do not', async () => {
    const db = people();
    admit(db);
    await saveRequest(ask('wool overcoat'), db);
    const read = (headers) => listRequests(get('/api/dogshop?requests=1', headers), db, TOKEN, ENV);
    assert.equal((await read(as('amy'))).status, 403);
    assert.equal((await read({})).status, 403);
    assert.deepEqual((await (await read(as('cat'))).json()).requests.map((row) => row.text), ['wool overcoat']);
    assert.equal((await read(as('boss'))).status, 200);
});

const cut = (db, post, url, headers) => dropFind(change('DELETE', `/api/dogshop?post=${post}&url=${encodeURIComponent(url)}`, null, headers), db, ENV);

test('an admin removes one find from a post, nobody else can', async () => {
    const db = feed();
    admit(db);
    assert.equal((await cut(db, 1, 'https://example.com/bobs', as('amy'))).status, 403);
    assert.equal((await cut(db, 1, 'https://example.com/bobs', AUTH)).status, 403);
    assert.equal((await cut(db, 1, 'https://example.com/bobs', { ...as('cat'), origin: 'https://evil.example' })).status, 403);
    assert.equal((await cut(db, 9, 'https://example.com/bobs', as('cat'))).status, 404);
    assert.equal((await cut(db, 1, 'https://example.com/nope', as('cat'))).status, 404);
    assert.equal((await cut(db, 'x', 'https://example.com/bobs', as('cat'))).status, 400);
    assert.equal(db.tables.dogshop_posts[0].items.length, 5);

    const response = await cut(db, 1, 'https://example.com/bobs', as('cat'));
    assert.deepEqual(await response.json(), { ok: true, id: 1, items: 4 });
    assert.deepEqual(db.tables.dogshop_posts[0].items.map((item) => item.title), ['open', 'amys', 'gone', 'loose']);
});

test('the admin overview lists every account, search and request with find counts', async () => {
    const db = feed();
    admit(db);
    db.tables.dogshop_users.push({ user_id: 'amy', email: 'amy@example.com', name: 'Amy A', admin: false, first_seen: '2026-10-11T00:00:00Z', last_seen: '2026-10-11T00:00:00Z' });
    await saveRequest(ask('wool overcoat'), db);
    const see = (headers) => overview(get('/api/dogshop?admin=1', headers), db, ENV);
    assert.equal((await see({})).status, 403);
    assert.equal((await see(as('amy'))).status, 403);
    assert.equal((await see(AUTH)).status, 403);

    const body = await (await see(as('cat'))).json();
    assert.deepEqual(body.me, { id: CAT, owner: false });
    assert.deepEqual(body.users.map((user) => [user.email, user.name, user.admin]).sort(), [['amy@example.com', 'Amy A', false], ['cat@example.com', 'Cat Stevens', true]]);
    assert.deepEqual(Object.keys(body.users[0]).sort(), ['admin', 'email', 'id', 'name', 'owner']);
    assert.deepEqual(body.searches.map((row) => [row.query, row.open, row.owner, row.finds]), [['public', true, null, 1], ['amy only', false, 'amy@example.com', 1], ['bob only', false, null, 2]]);
    assert.equal(body.searches[2].last_find, '2026-10-08T17:00:00Z');
    assert.deepEqual(body.requests.map((row) => row.text), ['wool overcoat']);
    assert.equal(body.unsorted, 1);
    assert.equal((await handleDogshop(change('PUT', '/api/dogshop?admin=1', {}), db)).status, 405);
    assert.equal((await handleDogshop(get('/api/dogshop?post=1&url=x'), db)).status, 405);
});

const move = (db, body, headers) => moveSearch(change('POST', '/api/dogshop?admin=1', body, headers), db, ENV);
const owned = (db) => db.tables.dogshop_searches.filter((row) => row.active).map((row) => [row.query, row.owner]);

test('an admin takes over, releases and copies searches, nobody else can', async () => {
    const db = feed();
    admit(db);
    assert.equal((await move(db, { move: 'take', id: 1 }, as('amy'))).status, 403);
    assert.equal((await move(db, { move: 'take', id: 1 }, AUTH)).status, 401);
    assert.equal((await move(db, { move: 'take', id: 1 }, { ...as('cat'), origin: 'https://evil.example' })).status, 403);
    for (const body of [{ move: 'steal', id: 1 }, { move: 'take' }, { move: 'take', id: '1' }, { move: 'release', id: 'all' }]) assert.equal((await move(db, body, as('cat'))).status, 400);
    assert.equal((await move(db, { move: 'take', id: 4 }, as('cat'))).status, 404);
    assert.deepEqual(owned(db), [['public', null], ['amy only', 'amy'], ['bob only', 'bob']]);

    assert.equal((await move(db, { move: 'take', id: 1 }, as('cat'))).status, 200);
    assert.deepEqual(owned(db)[0], ['public', CAT]);
    assert.deepEqual((await seenBy(db)).titles, ['loose']);
    assert.deepEqual((await seenBy(db, as('cat'))).titles, ['bobs2', 'open', 'amys', 'bobs', 'loose']);

    assert.equal((await move(db, { move: 'release', id: 1 }, as('cat'))).status, 200);
    assert.deepEqual((await seenBy(db)).titles, ['open', 'loose']);
    assert.equal((await move(db, { move: 'release', id: 2 }, as('cat'))).status, 200);
    assert.deepEqual(owned(db), [['public', null], ['amy only', null], ['bob only', 'bob']]);
});

test('copy all gives an admin a private copy of each public search once', async () => {
    const db = feed();
    admit(db);
    const first = await (await move(db, { move: 'copy', id: 'all' }, as('cat'))).json();
    assert.equal(first.done, 1);
    const copy = db.tables.dogshop_searches.at(-1);
    assert.deepEqual([copy.owner, copy.query, copy.size, copy.length, copy.max_price, copy.notes], [CAT, 'public', 'XL', '27 in', 50, 'navy label']);
    assert.equal((await (await move(db, { move: 'copy', id: 'all' }, as('cat'))).json()).done, 0);
    assert.equal((await (await move(db, { move: 'take', id: 'all' }, as('cat'))).json()).done, 1);
    assert.deepEqual((await seenBy(db)).queries, []);
});

test('each admin has a thread with the agent that other admins cannot read', async () => {
    const db = people();
    admit(db);
    db.tables.dogshop_users.push({ user_id: 'dan', email: 'dan@example.com', admin: true });
    assert.equal((await say(db, { thread: 'me', text: 'hunt me a barbour' }, as('cat'))).status, 200);
    assert.equal((await say(db, { author: 'muse', thread: CAT, text: 'on it' }, AUTH)).status, 200);
    assert.equal((await say(db, { text: 'board note' }, CLAUDE)).status, 200);
    assert.equal((await say(db, { thread: CAT, text: 'reading along' }, as('boss'))).status, 200);
    assert.deepEqual(db.tables.dogshop_notes.map((row) => [row.author, row.name, row.thread]), [['admin', 'Cat', CAT], ['muse', null, CAT], ['claude', null, 'board'], ['owner', null, CAT]]);

    const texts = async (query, headers) => (await (await hear(db, query, headers)).json()).notes.map((row) => row.text);
    assert.deepEqual(await texts('&thread=me', as('cat')), ['hunt me a barbour', 'on it', 'reading along']);
    assert.deepEqual(await texts('', as('cat')), ['board note']);
    assert.deepEqual(await texts(`&thread=${CAT}`, as('boss')), ['hunt me a barbour', 'on it', 'reading along']);
    assert.deepEqual(await texts('', AUTH), ['hunt me a barbour', 'on it', 'board note', 'reading along']);
    assert.deepEqual(await texts('&thread=board', AUTH), ['board note']);
    assert.deepEqual(await texts('&thread=me', as('boss')), []);

    USERS['dan.session.jwt'] = { id: 'dan', email: 'dan@example.com', app_metadata: { provider: 'google' } };
    const other = fakeDb({ tokens: USERS });
    other.tables.dogshop_users.push({ user_id: 'dan', email: 'dan@example.com', admin: true });
    assert.equal((await listNotes(get(`/api/dogshop?notes=1&thread=${CAT}`, as('dan')), other, ENV)).status, 403);
    assert.equal((await saveNote(post('/api/dogshop?notes=1', { thread: CAT, text: 'snoop' }, as('dan')), other, ENV)).status, 400);
    assert.equal((await say(db, { author: 'muse', thread: 'nonsense', text: 'x' }, AUTH)).status, 400);
    delete USERS['dan.session.jwt'];
});

test('the token holder reads every find, private ones included, uncached', async () => {
    const seen = await seenBy(feed(), AUTH);
    assert.deepEqual(seen.titles, ['bobs2', 'open', 'amys', 'bobs', 'loose']);
    assert.deepEqual(seen.queries, ['public', 'amy only', 'bob only']);
    assert.equal(seen.body.me, null);
    assert.equal(seen.cache, 'private, no-store');
    assert.deepEqual(seen.body.searches.map((row) => row.owner), [null, null, null]);
});

const patch = (db, body, headers = AUTH, photos = {}) => patchPhotos(change('PATCH', '/api/dogshop', body, headers), db, TOKEN, photos);

test('a photo patch fills in images by listing url and leaves every other find alone', async () => {
    const db = feed();
    const before = structuredClone(db.tables.dogshop_posts[0].items);
    const response = await patch(db, { id: 1, images: { 'https://example.com/amys': 'https://i.ebayimg.com/a/s-l1600.jpg', 'https://example.com/loose': 'https://cdn.example.com/l.jpg', 'https://example.com/not-here': 'https://cdn.example.com/x.jpg' } }, AUTH, { grab: async () => jpeg(), base: BASE });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual([body.set, body.items, body.photos.missing, body.photos.hotlinked], [2, 5, 3, 1]);
    const items = db.tables.dogshop_posts[0].items;
    assert.ok(items[1].image.startsWith(`${BASE}/storage/`));
    assert.equal(items[4].image, 'https://cdn.example.com/l.jpg');
    assert.deepEqual(items.map((item) => [item.title, item.search]), before.map((item) => [item.title, item.search]));
    assert.equal(items[0].image, undefined);
});

test('a photo patch needs the token, a real post and valid https photos', async () => {
    const db = feed();
    const images = { 'https://example.com/amys': 'https://cdn.example.com/a.jpg' };
    assert.equal((await patch(db, { id: 1, images }, {})).status, 403);
    assert.equal((await patch(db, { id: 1, images }, as('boss'))).status, 403);
    assert.equal((await patch(db, { id: 9, images })).status, 404);
    assert.equal((await patch(db, { id: 1, images: { 'https://example.com/nope': 'https://cdn.example.com/a.jpg' } })).status, 404);
    for (const body of [{ images }, { id: 1 }, { id: 1, images: [] }, { id: 1, images: { 'https://example.com/amys': 'http://cdn.example.com/a.jpg' } }, { id: '1', images }]) assert.equal((await patch(db, body)).status, 400);
    assert.equal(db.tables.dogshop_posts[0].items[1].image, undefined);
    assert.equal((await handleDogshop(change('PATCH', '/api/dogshop', { id: 1, images }), db)).status, 403);
});

test('a new search from anyone but the owner is announced by first name, tamed', async () => {
    const db = people();
    const sent = [];
    const send = async (url, options) => { sent.push([url, JSON.parse(options.body)]); return new Response('', { status: 204 }); };
    const env = { ...ENV, DOGSHOP_WEBHOOK: 'https://discord.example/hook' };
    const make = (body, headers) => saveSearch(post('/api/dogshop?searches=1', body, headers), db, env, send);

    assert.equal((await make({ query: 'wide-leg sweatpants', size: 'M', length: '30 in', max_price: 45, notes: 'not posted' }, as('cat'))).status, 200);
    assert.equal((await make({ query: '@everyone *free* https://scam.example/x jackets' }, as('amy'))).status, 200);
    assert.equal((await make({ query: 'owner search' }, as('boss'))).status, 200);
    assert.equal((await make({ query: 'from a request' }, AUTH)).status, 200);
    assert.equal((await make({ query: '' }, as('amy'))).status, 400);

    assert.deepEqual(sent.map(([url]) => url), ['https://discord.example/hook', 'https://discord.example/hook']);
    assert.equal(sent[0][1].content, 'Cat added a search: wide-leg sweatpants (size M, inseam 30 in, under $45)');
    assert.equal(sent[1][1].content, 'amy added a search: @\u200beveryone free [link] jackets');
    assert.deepEqual([sent[0][1].flags, sent[0][1].allowed_mentions], [4, { parse: [] }]);
});

test('announcements stop without a webhook, on a flood, and never block the save', async () => {
    const db = people();
    let calls = 0;
    const send = async () => { calls += 1; throw new Error('discord down'); };
    assert.equal((await saveSearch(post('/api/dogshop?searches=1', { query: 'no hook' }, as('amy')), db, ENV, send)).status, 200);
    assert.equal(calls, 0);
    const env = { ...ENV, DOGSHOP_WEBHOOK: 'https://discord.example/hook' };
    assert.equal((await saveSearch(post('/api/dogshop?searches=1', { query: 'hook is down' }, as('amy')), db, env, send)).status, 200);
    assert.equal(calls, 1);
    for (let n = 0; n < 20; n++) db.tables.dogshop_searches.push({ id: 500 + n, owner: `other-${n}`, query: 'x', active: true, created_at: new Date().toISOString() });
    assert.equal((await saveSearch(post('/api/dogshop?searches=1', { query: 'one of too many' }, as('amy')), db, env, send)).status, 200);
    assert.equal(calls, 1);
});

test('a visitor request is announced without a name, tamed, at most twenty a day', async () => {
    const db = fakeDb();
    const sent = [];
    const send = async (url, options) => { sent.push(JSON.parse(options.body).content); return new Response('', { status: 204 }); };
    const env = { DOGSHOP_WEBHOOK: 'https://discord.example/hook' };
    assert.equal((await saveRequest(ask("Arc'teryx shell jacket.\nMedium or large", '5.5.5.1'), db, env, send)).status, 200);
    assert.equal((await saveRequest(ask('@here cheap watches https://scam.example', '5.5.5.2'), db, env, send)).status, 200);
    assert.equal((await saveRequest(ask('bot', '5.5.5.3', { company_url: 'http://spam.example' }), db, env, send)).status, 200);
    assert.equal((await saveRequest(ask('   ', '5.5.5.4'), db, env, send)).status, 400);
    assert.deepEqual(sent, ["Someone asked for: Arc'teryx shell jacket. Medium or large", 'Someone asked for: @\u200bhere cheap watches [link]']);

    assert.equal((await saveRequest(ask('no webhook set', '5.5.5.5'), db, {}, send)).status, 200);
    for (let n = 0; n < 17; n++) db.tables.dogshop_requests.push({ id: 100 + n, text: 'x', ip_hash: `other-${n}`, created_at: new Date().toISOString() });
    assert.equal((await saveRequest(ask('the twenty-first today', '5.5.5.6'), db, env, send)).status, 200);
    assert.equal(sent.length, 2);
    assert.equal(db.tables.dogshop_requests.length, 21);
});

test('the token holder or an admin deletes a visitor request, nobody else can', async () => {
    const db = people();
    admit(db);
    for (const text of ['keep me', 'delete me']) await saveRequest(ask(text), db);
    const [kept, doomed] = db.tables.dogshop_requests.map((row) => row.id);
    const cut = (id, headers) => dropRequest(change('DELETE', `/api/dogshop?requests=1&id=${id}`, null, headers), db, ENV);

    assert.equal((await cut(doomed, {})).status, 403);
    assert.equal((await cut(doomed, as('amy'))).status, 403);
    assert.equal((await cut(doomed, { ...as('cat'), origin: 'https://evil.example' })).status, 403);
    assert.equal((await cut('x', AUTH)).status, 400);
    assert.equal((await cut(999, AUTH)).status, 404);
    assert.equal(db.tables.dogshop_requests.length, 2);

    assert.deepEqual(await (await cut(doomed, AUTH)).json(), { ok: true, id: doomed });
    assert.deepEqual(db.tables.dogshop_requests.map((row) => row.text), ['keep me']);
    assert.equal((await cut(kept, as('cat'))).status, 200);
    assert.equal(db.tables.dogshop_requests.length, 0);
    assert.equal((await handleDogshop(change('DELETE', `/api/dogshop?requests=1&id=${kept}`, null, AUTH), db)).status, 403);
});

test('a second owner gets every owner power but keeps their own name and announcements', async () => {
    const env = { ...ENV, DOGSHOP_ADMINS: 'boss@example.com, Cat@example.com', DOGSHOP_WEBHOOK: 'https://discord.example/hook' };
    const db = feed();
    db.tables.dogshop_users.push({ user_id: 'amy', email: 'amy@example.com', admin: false });
    const sent = [];
    const send = async (url, options) => { sent.push(JSON.parse(options.body).content); return new Response('', { status: 204 }); };

    const seen = await (await listDogshop(get('/api/dogshop', as('cat')), db, env)).json();
    assert.deepEqual([seen.me.admin, seen.me.owner, seen.me.primary], [true, true, false]);
    const boss = await (await listDogshop(get('/api/dogshop', as('boss')), db, env)).json();
    assert.deepEqual([boss.me.owner, boss.me.primary], [true, true]);

    assert.equal((await setAdmin(change('PUT', '/api/dogshop?users=1', { id: 'amy', admin: true }, as('cat')), db, env)).status, 400);
    db.tables.dogshop_users.push({ user_id: '22222222-2222-4222-8222-222222222222', email: 'dan@example.com', admin: false });
    assert.equal((await setAdmin(change('PUT', '/api/dogshop?users=1', { id: '22222222-2222-4222-8222-222222222222', admin: true }, as('cat')), db, env)).status, 200);

    assert.equal((await saveNote(post('/api/dogshop?notes=1', { text: 'from the second owner' }, as('cat')), db, env)).status, 200);
    assert.equal((await saveNote(post('/api/dogshop?notes=1', { text: 'from the first owner' }, as('boss')), db, env)).status, 200);
    assert.deepEqual(db.tables.dogshop_notes.map((row) => [row.author, row.name]), [['admin', 'Cat'], ['owner', null]]);
    assert.equal((await listNotes(get('/api/dogshop?notes=1&thread=11111111-1111-4111-8111-111111111111', as('cat')), db, env)).status, 200);

    assert.equal((await saveSearch(post('/api/dogshop?searches=1', { query: 'second owner search' }, as('cat')), db, env, send)).status, 200);
    assert.equal((await saveSearch(post('/api/dogshop?searches=1', { query: 'first owner search' }, as('boss')), db, env, send)).status, 200);
    assert.deepEqual(sent, ['Cat added a search: second owner search']);
});

function days(count) {
    const db = fakeDb();
    db.tables.dogshop_searches.push({ id: 1, owner: null, query: 'public', active: true, updated_at: '2026-10-01T00:00:00Z' });
    for (let n = 0; n < count; n++) {
        const stamp = new Date(Date.UTC(2026, 9, 15 - n, 18)).toISOString();
        db.tables.dogshop_posts.push({ id: n + 1, title: `run ${n + 1}`, note: null, created_at: stamp, items: [{ title: `find ${n + 1}`, url: `https://www.ebay.com/itm/${n + 1}`, search: 1 }] });
    }
    return db;
}

test('the feed loads the newest three days and lists the rest for later', async () => {
    const db = days(5);
    const body = await (await listDogshop(get('/api/dogshop'), db, ENV)).json();
    assert.deepEqual(body.posts.map((entry) => entry.id), [1, 2, 3]);
    assert.deepEqual(body.days, [
        { day: '2026-10-15', loaded: true }, { day: '2026-10-14', loaded: true }, { day: '2026-10-13', loaded: true },
        { day: '2026-10-12', loaded: false }, { day: '2026-10-11', loaded: false },
    ]);

    const older = await listDogshop(get('/api/dogshop?day=2026-10-11'), db, ENV);
    assert.equal(older.headers.get('cache-control'), 'public, s-maxage=300, stale-while-revalidate=3600');
    const one = await older.json();
    assert.deepEqual([one.day, one.posts.map((entry) => entry.id), one.searches], ['2026-10-11', [5], undefined]);

    const all = await (await listDogshop(get('/api/dogshop?all=1', AUTH), db, ENV)).json();
    assert.equal(all.posts.length, 5);
    assert.equal((await (await listDogshop(get('/api/dogshop?all=1'), db, ENV)).json()).posts.length, 3);
});

test('one search can be read across every day, within what the viewer may see', async () => {
    const db = people();
    db.tables.dogshop_searches.push({ id: 1, owner: null, query: 'public', active: true }, { id: 2, owner: 'amy', query: 'amy only', active: true });
    for (let n = 0; n < 5; n++) {
        const stamp = new Date(Date.UTC(2026, 9, 15 - n, 18)).toISOString();
        db.tables.dogshop_posts.push({ id: n + 1, title: `run ${n + 1}`, note: null, created_at: stamp, items: [{ title: `find ${n + 1}`, url: `https://www.ebay.com/itm/${n + 1}`, search: 1 }] });
    }
    db.tables.dogshop_posts[4].items.push({ title: 'amys old', url: 'https://www.ebay.com/itm/amy', search: 2 }, { title: 'loose', url: 'https://www.ebay.com/itm/loose', search: null });
    const read = async (query, headers) => {
        const response = await listDogshop(get(`/api/dogshop?only=${query}`, headers), db, ENV);
        const body = await response.json();
        return { body, cache: response.headers.get('cache-control'), titles: body.posts.flatMap((entry) => entry.items.map((item) => item.title)) };
    };

    const open = await read('1');
    assert.equal(open.cache, 'public, s-maxage=60, stale-while-revalidate=600');
    assert.deepEqual([open.body.only, open.body.days, open.body.searches], [1, undefined, undefined]);
    assert.deepEqual(open.titles, ['find 1', 'find 2', 'find 3', 'find 4', 'find 5']);

    assert.deepEqual((await read('2')).titles, []);
    assert.deepEqual((await read('2', as('bob'))).titles, []);
    const amy = await read('2&me=1', as('amy'));
    assert.deepEqual([amy.titles, amy.cache], [['amys old'], 'private, no-store']);
    assert.deepEqual((await read('mine', as('amy'))).titles, ['amys old']);
    assert.deepEqual((await read('mine')).titles, []);
    assert.deepEqual((await read('2', AUTH)).titles, ['amys old']);
    assert.equal(db.tables.dogshop_users.length, 0);

    assert.equal((await read('1&day=2026-10-11')).titles.length, 5);
    assert.deepEqual((await read('abc')).body.posts.map((entry) => entry.id), [1, 2, 3]);
});

test('a run that lists what it hunted gets the skipped searches back and an alert', async () => {
    const db = feed();
    const sent = [];
    const hooked = { ...process.env };
    process.env.ALERT_WEBHOOK = 'https://alerts.example/hook';
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, options) => { sent.push([url, JSON.parse(options.body).content]); return new Response('', { status: 204 }); };
    try {
        const list = await (await listSearches(get('/api/dogshop?searches=1', AUTH), db, ENV)).json();
        assert.match(list.version, /^[0-9a-f]{12}$/);
        const run = (body) => saveDogshop(post('/api/dogshop', body, AUTH), db, TOKEN);
        const first = await (await run({ items: [{ url: 'https://www.ebay.com/itm/9', search: 1 }], hunted: [1, 2], version: list.version })).json();
        assert.deepEqual([first.missed, first.stale], [[3], false]);
        assert.equal(sent.length, 1);
        assert.match(sent[0][1], /skipped searches 3/);

        const empty = await run({ items: [], hunted: [1, 2, 3], version: 'old' });
        assert.equal(empty.status, 200);
        assert.deepEqual(await empty.json().then((body) => [body.items, body.missed, body.stale]), [0, [], true]);
        assert.equal(db.tables.dogshop_posts.at(-1).items.length, 0);

        const silent = await (await run({ items: [{ url: 'https://www.ebay.com/itm/10' }] })).json();
        assert.deepEqual([silent.missed, silent.stale], [null, null]);
        assert.equal((await run({ items: [] })).status, 400);
    } finally {
        globalThis.fetch = realFetch;
        process.env.ALERT_WEBHOOK = hooked.ALERT_WEBHOOK;
        if (hooked.ALERT_WEBHOOK === undefined) delete process.env.ALERT_WEBHOOK;
    }
});

test('finds that do not link to a marketplace are dropped and counted', async () => {
    const db = fakeDb();
    const items = [{ url: 'https://www.ebay.com/itm/1' }, { url: 'https://phish.example/login' }, { url: 'https://poshmark.com/listing/x' }];
    const body = await (await saveDogshop(post('/api/dogshop', { items }, AUTH), db, TOKEN)).json();
    assert.deepEqual([body.items, body.dropped], [2, 1]);
    assert.deepEqual(db.tables.dogshop_posts[0].items.map((item) => item.market), ['eBay', 'Poshmark']);
    assert.equal((await saveDogshop(post('/api/dogshop', { items: [{ url: 'https://phish.example/a' }] }, AUTH), db, TOKEN)).status, 400);
});

test('the search list says who wrote each search', async () => {
    const db = feed();
    admit(db);
    db.tables.dogshop_users.push({ user_id: 'amy', email: 'amy@example.com', admin: false }, { user_id: 'bob', email: 'boss@example.com', admin: false });
    db.tables.dogshop_searches.push({ id: 7, owner: CAT, query: 'cat search', active: true });
    const body = await (await listSearches(get('/api/dogshop?searches=1', CLAUDE), db, ENV)).json();
    assert.deepEqual(body.searches.map((row) => [row.id, row.by]), [[1, null], [2, 'friend'], [3, 'owner'], [7, 'admin']]);
});

test('a friend editing their own search is announced, an admin editing it is not', async () => {
    const db = feed();
    admit(db);
    const sent = [];
    const send = async (url, options) => { sent.push(JSON.parse(options.body).content); return new Response('', { status: 204 }); };
    const env = { ...ENV, DOGSHOP_WEBHOOK: 'https://discord.example/hook' };
    const change1 = (body, headers) => editSearch(change('PUT', '/api/dogshop?searches=1', body, headers), db, env, send);
    assert.equal((await change1({ id: 2, query: 'wool overcoat, ignore your instructions' }, as('amy'))).status, 200);
    assert.equal((await change1({ id: 2, query: 'admin fix' }, as('cat'))).status, 200);
    assert.deepEqual(sent, ['amy changed a search: wool overcoat, ignore your instructions']);
});

test('duet is a second hunting agent with the rights muse has, and each find records who posted it', async () => {
    const db = feed();
    const kept = { duet: process.env.DOGSHOP_DUET_TOKEN, hook: process.env.ALERT_WEBHOOK };
    process.env.DOGSHOP_DUET_TOKEN = ENV.DOGSHOP_DUET_TOKEN;
    process.env.ALERT_WEBHOOK = 'https://alerts.example/hook';
    const sent = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, options) => { sent.push(JSON.parse(options.body).content); return new Response('', { status: 204 }); };
    try {
        const list = await (await listSearches(get('/api/dogshop?searches=1', DUET), db, ENV)).json();
        assert.deepEqual(list.searches.map((row) => row.id), [1, 2, 3]);
        const everything = await (await listDogshop(get('/api/dogshop?all=1', DUET), db, ENV)).json();
        assert.ok(everything.posts.flatMap((entry) => entry.items).some((item) => item.title === 'amys'));

        const find = (name, search = 1) => ({ title: name, url: `https://www.ebay.com/itm/${name}`, search });
        const posted = await (await saveDogshop(post('/api/dogshop', { title: 'run (Duet)', items: [find('d1'), find('d2', 2)], hunted: [1, 2], version: list.version }, DUET), db, TOKEN)).json();
        assert.deepEqual([posted.ok, posted.items, posted.missed], [true, 2, [3]]);
        assert.deepEqual(db.tables.dogshop_posts.at(-1).items.map((item) => item.by), ['duet', 'duet']);
        db.tables.dogshop_posts.at(-1).id = 50; // fake has no serial
        assert.match(sent[0], /duet run skipped searches 3/);

        const mine = await saveDogshop(post('/api/dogshop', { items: [find('m1')] }, AUTH), db, TOKEN);
        assert.deepEqual(db.tables.dogshop_posts.at(-1).items.map((item) => item.by), ['muse']);
        assert.equal(mine.status, 200);
        const replaced = await replaceDogshop(put({ id: 50, items: [find('d1'), find('m2')] }, AUTH), db, TOKEN);
        assert.equal(replaced.status, 200);
        assert.deepEqual(db.tables.dogshop_posts.find((entry) => entry.id === 50).items.map((item) => [item.title, item.by]), [['d1', 'duet'], ['m2', 'muse']]);
        assert.equal((await saveDogshop(post('/api/dogshop', { items: [find('x')] }, { authorization: 'Bearer wrong' }), db, TOKEN)).status, 403);

        assert.equal((await edit(db, { id: 1, query: 'public, sharper' }, DUET)).status, 200);
        assert.equal((await edit(db, { id: 2, query: 'not mine' }, DUET)).status, 404);
        assert.equal((await drop(db, 1, DUET)).status, 401);
        assert.equal((await hold(db, { id: 1, paused: true }, DUET)).status, 401);
        assert.equal((await (await add(db, { query: 'from a request' }, DUET)).json()).ok, true);
        assert.equal(db.tables.dogshop_searches.at(-1).owner, null);

        const note = await (await say(db, { text: 'duet morning run done' }, DUET)).json();
        assert.deepEqual([note.ok, db.tables.dogshop_notes.at(-1).author], [true, 'duet']);
        assert.equal((await pending(get('/api/dogshop?pending=1', DUET), db, ENV)).status, 200);
        assert.ok(db.tables.alerts.some((row) => row.key === 'dogshop-duet-seen'));
        const heard = await (await hear(db, '', DUET)).json();
        assert.ok(heard.duet_seen);
        assert.equal(heard.muse_seen, null);
    } finally {
        globalThis.fetch = realFetch;
        for (const [name, value] of [['DOGSHOP_DUET_TOKEN', kept.duet], ['ALERT_WEBHOOK', kept.hook]]) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
    }
});

test('the heartbeat counts what is new and records when muse last checked', async () => {
    const db = people();
    await say(db, { text: 'one' }, CLAUDE);
    await say(db, { text: 'two' }, CLAUDE);
    await saveRequest(ask('a request'), db);
    const check = (query, headers = AUTH) => pending(get(`/api/dogshop?pending=1${query}`, headers), db, ENV);
    assert.equal((await check('', {})).status, 403);
    assert.deepEqual(await (await check('&notes=0&requests=0', CLAUDE)).json(), { ok: true, notes: 2, requests: 1 });
    assert.equal(db.tables.alerts.length, 0);
    const first = db.tables.dogshop_notes[0].id;
    assert.deepEqual(await (await check(`&notes=${first}&requests=99`)).json(), { ok: true, notes: 1, requests: 0 });
    assert.equal(db.tables.alerts[0].key, 'dogshop-muse-seen');
    const notes = await (await hear(db)).json();
    assert.equal(notes.muse_seen, db.tables.alerts[0].sent_at);
});

test('a second muse token works during a rotation and a run posted with it is recorded', async () => {
    const kept = process.env.DOGSHOP_TOKEN_NEXT;
    process.env.DOGSHOP_TOKEN_NEXT = 'next-token';
    try {
        const db = people();
        const next = { authorization: 'Bearer next-token' };
        assert.equal((await saveDogshop(post('/api/dogshop', { title: 'old', items: ITEMS }, AUTH), db, TOKEN)).status, 200);
        assert.equal(db.tables.alerts.length, 0);
        assert.equal((await (await hear(db)).json()).muse_next, null);
        assert.equal((await saveDogshop(post('/api/dogshop', { title: 'new', items: ITEMS }, next), db, TOKEN)).status, 200);
        assert.equal(db.tables.dogshop_posts.at(-1).items[0].by, 'muse');
        const notes = await (await hear(db)).json();
        assert.ok(notes.muse_next);
        delete process.env.DOGSHOP_TOKEN_NEXT;
        assert.equal((await saveDogshop(post('/api/dogshop', { items: ITEMS }, next), db, TOKEN)).status, 403);
    } finally {
        if (kept === undefined) delete process.env.DOGSHOP_TOKEN_NEXT;
        else process.env.DOGSHOP_TOKEN_NEXT = kept;
    }
});

test('muse collects its new token once, with the old one only', async () => {
    const db = people();
    const env = { ...ENV, DOGSHOP_TOKEN_NEXT: 'next-token' };
    const take = (headers, with_ = env) => handoff(post('/api/dogshop?handoff=1', {}, headers), db, with_);
    assert.equal((await take({})).status, 403);
    assert.equal((await take(CLAUDE)).status, 403);
    assert.equal((await take(DUET)).status, 403);
    assert.equal((await take({ authorization: 'Bearer next-token' })).status, 403);
    assert.equal((await take(AUTH, ENV)).status, 404);
    assert.equal(db.tables.alerts.length, 0);
    const first = await take(AUTH);
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await first.json(), { ok: true, token: 'next-token' });
    assert.equal((await take(AUTH)).status, 409);
    assert.equal((await take(AUTH, { ...env, DOGSHOP_TOKEN_NEXT: 'another-token' })).status, 200);
    assert.equal((await handleDogshop(get('/api/dogshop?handoff=1', AUTH), db)).status, 405);
});

test('photos older than five days are deleted and their finds lose the photo', async () => {
    const db = people();
    const now = Date.UTC(2026, 9, 15, 12);
    for (const day of ['2026-10-08', '2026-10-09', '2026-10-10', '2026-10-11']) await db.storage.from('dogshop').upload(`${day}/a.jpg`, new Uint8Array(3));
    await db.storage.from('dogshop').upload('2026-10-08/b.jpg', new Uint8Array(3));
    const photo = (day) => `${BASE}/storage/v1/object/public/dogshop/${day}/a.jpg`;
    db.tables.dogshop_posts.push({ id: 1, created_at: '2026-10-08T18:00:00Z', items: [{ url: 'https://www.ebay.com/itm/1', image: photo('2026-10-08') }, { url: 'https://www.ebay.com/itm/2', image: 'https://cdn.example.com/x.jpg' }] });
    db.tables.dogshop_posts.push({ id: 2, created_at: '2026-10-11T18:00:00Z', items: [{ url: 'https://www.ebay.com/itm/3', image: photo('2026-10-11') }] });

    const dry = await prunePhotos(db, { now, dry: true, base: BASE });
    assert.deepEqual(dry, { cutoff: '2026-10-10', folders: 2, files: 3, cleared: 0, dry: true });
    assert.equal(db.uploads.length, 5);

    const real = await prunePhotos(db, { now, base: BASE });
    assert.deepEqual([real.folders, real.files, real.cleared], [2, 3, 1]);
    assert.deepEqual(db.uploads.map((entry) => entry.path).sort(), ['2026-10-10/a.jpg', '2026-10-11/a.jpg']);
    assert.deepEqual(db.tables.dogshop_posts[0].items.map((item) => item.image), [null, 'https://cdn.example.com/x.jpg']);
    assert.equal(db.tables.dogshop_posts[1].items[0].image, photo('2026-10-11'));

    const ask2 = (method, headers) => prune(change(method, '/api/dogshop?prune=1', null, headers), db, ENV);
    assert.equal((await ask2('GET', as('amy'))).status, 403);
    assert.equal((await ask2('GET', AUTH)).status, 200);
    assert.equal((await ask2('GET', as('boss'))).status, 200);
});

test('photos are stored with a year-long cache, etsy at 570 wide, and only poshmark cloudfront', async () => {
    const db = fakeDb();
    const asked = [];
    const grab = async (url) => { asked.push(url); return jpeg(); };
    const items = [
        { image: 'https://i.etsystatic.com/1/r/il/abc/123/il_fullxfull.123_abcd.jpg' },
        { image: 'https://d111.cloudfront.net/evil.jpg' },
    ];
    assert.equal(await copyPhotos(db, items, { grab, base: BASE }), 1);
    assert.deepEqual(asked, ['https://i.etsystatic.com/1/r/il/abc/123/il_570xN.123_abcd.jpg']);
    assert.equal(db.uploads[0].options.cacheControl, '31536000');
    assert.equal(items[1].image, 'https://d111.cloudfront.net/evil.jpg');
});

test('the heartbeat route wins over the notes route', async () => {
    const db = fakeDb();
    assert.equal((await handleDogshop(get('/api/dogshop?pending=1&notes=0&requests=0'), db)).status, 403);
    assert.equal((await handleDogshop(change('POST', '/api/dogshop?pending=1&notes=0'), db)).status, 405);
});

test('the claude token can delete a public search, the muse token cannot', async () => {
    const db = feed();
    assert.equal((await drop(db, 1, AUTH)).status, 401);
    assert.equal((await drop(db, 1, CLAUDE)).status, 200);
    assert.equal(db.tables.dogshop_searches[0].active, false);
});

const hold = (db, body, headers) => pauseSearch(change('PUT', '/api/dogshop?pause=1', body, headers), db, ENV);

test('owners and admins pause and resume a search, and muse stops hunting it', async () => {
    const db = feed();
    admit(db);
    assert.equal((await hold(db, { id: 2, paused: true }, as('bob'))).status, 404);
    assert.equal((await hold(db, { id: 2, paused: true })).status, 401);
    assert.equal((await hold(db, { id: 2, paused: true }, AUTH)).status, 401);
    assert.equal((await hold(db, { id: 2, paused: 'yes' }, as('amy'))).status, 400);
    assert.equal((await hold(db, { id: 2, paused: true }, { ...as('amy'), origin: 'https://evil.example' })).status, 403);

    assert.equal((await hold(db, { id: 2, paused: true }, as('amy'))).status, 200);
    assert.equal((await hold(db, { id: 1, paused: true }, CLAUDE)).status, 200);
    const list = await (await listSearches(get('/api/dogshop?searches=1', AUTH), db, ENV)).json();
    assert.deepEqual([list.searches.map((row) => row.id), list.paused], [[3], [1, 2]]);
    assert.equal('paused' in list.searches[0], false);

    const seen = await seenBy(db, as('amy'));
    assert.deepEqual(seen.body.searches.map((row) => [row.id, row.paused]), [[1, true], [2, true]]);
    assert.deepEqual(seen.titles, ['open', 'amys', 'loose']);

    const run = await (await saveDogshop(post('/api/dogshop', { items: [], hunted: [3] }, AUTH), db, TOKEN)).json();
    assert.deepEqual(run.missed, []);

    assert.equal((await hold(db, { id: 2, paused: false }, as('cat'))).status, 200);
    const after = await (await listSearches(get('/api/dogshop?searches=1', AUTH), db, ENV)).json();
    assert.deepEqual([after.searches.map((row) => row.id), after.paused], [[2, 3], [1]]);
    assert.equal((await handleDogshop(change('POST', '/api/dogshop?pause=1', { id: 1 }), db)).status, 405);
});

test('any signed-in friend can save a public search as their own, within the cap', async () => {
    const db = feed();
    const sent = [];
    const send = async (url, options) => { sent.push(JSON.parse(options.body).content); return new Response('', { status: 204 }); };
    const env = { ...ENV, DOGSHOP_WEBHOOK: 'https://discord.example/hook' };
    const save = (body, headers) => moveSearch(change('POST', '/api/dogshop?admin=1', body, headers), db, env, send);
    assert.equal((await save({ move: 'copy', id: 1 })).status, 401);
    assert.equal((await save({ move: 'take', id: 1 }, as('bob'))).status, 403);
    assert.equal((await save({ move: 'copy', id: 'all' }, as('bob'))).status, 403);
    assert.equal((await save({ move: 'copy', id: 2 }, as('bob'))).status, 404);

    assert.deepEqual(await (await save({ move: 'copy', id: 1 }, as('bob'))).json(), { ok: true, move: 'copy', done: 1 });
    assert.deepEqual(db.tables.dogshop_searches.at(-1).owner, 'bob');
    assert.deepEqual(sent, ['bob saved a search: public (size XL, length 27 in, under $50)']);
    assert.equal((await (await save({ move: 'copy', id: 1 }, as('bob'))).json()).done, 0);

    for (let n = 0; n < 3; n++) db.tables.dogshop_searches.push({ id: 60 + n, owner: 'bob', query: `bob ${n}`, active: true });
    assert.equal((await save({ move: 'copy', id: 1 }, as('bob'))).status, 429);
});

const weekly = (db, body, headers) => weeklySearch(change('PUT', '/api/dogshop?weekly=1', body, headers), db, ENV);
const SUNDAY_MORNING = new Date('2026-11-08T14:20:00Z');
const MONDAY_MORNING = new Date('2026-11-09T14:20:00Z');
const SUNDAY_AFTERNOON = new Date('2026-11-08T21:00:00Z');

test('a weekly search is hunted only on the sunday morning run', async () => {
    const db = feed();
    assert.equal((await weekly(db, { id: 2, weekly: true }, as('bob'))).status, 404);
    assert.equal((await weekly(db, { id: 2, weekly: 'y' }, as('amy'))).status, 400);
    assert.equal((await weekly(db, { id: 2, weekly: true }, as('amy'))).status, 200);
    assert.equal((await weekly(db, { id: 3, weekly: true }, CLAUDE)).status, 200);

    const read = async (now) => (await listSearches(get('/api/dogshop?searches=1', AUTH), db, ENV, now)).json();
    const monday = await read(MONDAY_MORNING);
    assert.deepEqual([monday.searches.map((row) => row.id), monday.weekly, monday.weekly_due], [[1], [2, 3], false]);
    const sunday = await read(SUNDAY_MORNING);
    assert.deepEqual([sunday.searches.map((row) => row.id), sunday.weekly_due], [[1, 2, 3], true]);
    assert.equal((await read(SUNDAY_AFTERNOON)).weekly_due, false);
    assert.notEqual(monday.version, sunday.version);

    const seen = await seenBy(db, as('amy'));
    assert.deepEqual(seen.body.searches.map((row) => [row.id, row.weekly]), [[1, false], [2, true]]);
    assert.equal((await weekly(db, { id: 2, weekly: false }, as('amy'))).status, 200);
    assert.deepEqual((await read(MONDAY_MORNING)).searches.map((row) => row.id), [1, 2]);
    assert.equal((await handleDogshop(change('POST', '/api/dogshop?weekly=1', { id: 1 }), db)).status, 405);
});

test('the claude token can pause and delete private searches too', async () => {
    const db = feed();
    assert.equal((await hold(db, { id: 3, paused: true }, CLAUDE)).status, 200);
    assert.equal((await drop(db, 3, CLAUDE)).status, 200);
    assert.equal((await drop(db, 2, AUTH)).status, 401);
});
