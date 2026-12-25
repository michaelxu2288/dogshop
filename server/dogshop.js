import { createHash, timingSafeEqual } from 'node:crypto';
import { alert, countSince, dayAgo, fail, ipHash, isUuid, readJson, sameOrigin, userFrom } from './guard.js';

const MAX_ITEMS = 300;
const MAX_BODY = 200000;
const PAGE = 60;
const MAX_IMAGE = 2000;
const MAX_REQUEST = 300;
const REQUESTS_PER_IP = 5;
const REQUESTS_DAILY = 100;
const REQUESTS_PAGE = 200;
const MAX_QUERY = 200;
const MAX_SIZE = 60;
const MAX_NOTES = 500;
const MAX_LENGTH = 30;
const USERS_PAGE = 500;
const MAX_PRICE = 1000000;
const SEARCHES_PER_USER = 5;
const SEARCHES_ALL = 50;
const SEARCHES_PAGE = 1000;
const BUCKETS = ['personal', 'friends'];
const MARKETS = { 'ebay.com': 'eBay', 'poshmark.com': 'Poshmark', 'grailed.com': 'Grailed', 'etsy.com': 'Etsy', 'depop.com': 'Depop', 'facebook.com': 'Facebook' };
const PHOTO_HOSTS = ['ebayimg.com', 'di2ponv0v5otw.cloudfront.net', 'grailed.com', 'etsystatic.com', 'depop.com', 'fbcdn.net', 'poshmark.com'];
const PHOTO_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const MAX_PHOTO = 3000000;
const PHOTO_WAIT = 4000;
const PHOTO_BUDGET = 45000;
const PHOTO_KEEP_DAYS = 5;
const PHOTO_PAGE = 1000;
const OPEN_DAYS = 3;
const ZONE = 'America/Chicago';
const SEEN = { muse: 'dogshop-muse-seen', duet: 'dogshop-duet-seen', next: 'dogshop-muse-next' };
const PAUSE_KEY = 'dogshop-pause-';
const WEEKLY_KEY = 'dogshop-weekly-';
const WEEKLY_DAY = 'Sun';
const PHOTO_LANES = 8;
const ANNOUNCE_DAILY = 20;
const BOTTOMS = /pant|jean|chino|trouser|cord|short|jogger|denim|khaki/i;
const MAX_NOTE = 20000;
const NOTES_PAGE = 200;
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f]/g;

function digest(value) {
    return createHash('sha256').update(value).digest();
}

function matches(request, token) {
    const given = (request.headers.get('authorization') || '').replace(/^Bearer /, '');
    const wanted = (token || '').trim();
    if (!given || !wanted) return false;
    return timingSafeEqual(digest(given), digest(wanted));
}

function agentOf(request, env = process.env, muse = env.DOGSHOP_TOKEN) {
    if (matches(request, muse) || matches(request, env.DOGSHOP_TOKEN_NEXT)) return 'muse'; // rotation overlap
    if (matches(request, env.DOGSHOP_DUET_TOKEN)) return 'duet';
    if (matches(request, env.DOGSHOP_CLAUDE_TOKEN)) return 'claude';
    return null;
}

function allowed(request, token, env = process.env) {
    return Boolean(agentOf(request, env, token));
}

function dayOf(stamp) {
    return new Date(stamp).toLocaleDateString('en-CA', { timeZone: ZONE });
}

function text(value, limit) {
    return String(value ?? '').trim().slice(0, limit);
}

function link(value, schemes = ['https:', 'http:']) {
    try {
        const url = new URL(String(value ?? '').trim());
        return schemes.includes(url.protocol) ? url.href : null;
    } catch {
        return null;
    }
}

function under(host, ends) {
    return ends.find((end) => host === end || host.endsWith(`.${end}`));
}

function market(url) {
    const host = new URL(url).hostname.replace(/^www\./, '');
    return MARKETS[under(host, Object.keys(MARKETS))] ?? null;
}

function dollars(value) {
    if (value === undefined || value === null || value === '') return null;
    const amount = typeof value === 'number' ? value : Number(String(value).replace(/^\$/, ''));
    if (!Number.isFinite(amount) || amount < 0 || amount > MAX_PRICE) return undefined; // bad
    return Math.round(amount * 100) / 100;
}

function owners(env) {
    return (env.DOGSHOP_ADMINS || '').toLowerCase().split(',').map((entry) => entry.trim()).filter(Boolean);
}

export async function viewer(request, db, env) {
    if ((request.headers.get('authorization') || '').split('.').length !== 3) return null; // not a session
    const user = await userFrom(db, request);
    if (!user) return null;
    const email = (user.email || '').toLowerCase();
    const owner = user.app_metadata?.provider === 'google' && owners(env).includes(email); // email signups cannot claim it
    const known = await db.from('dogshop_users').select('user_id, admin').eq('user_id', user.id);
    const row = known.error ? null : known.data[0];
    const name = text(user.user_metadata?.full_name ?? user.user_metadata?.name, 80) || null;
    const primary = owner && email === owners(env)[0]; // first listed
    return { id: user.id, email, name, owner, primary, admin: owner || Boolean(row?.admin), fresh: !known.error && !row };
}

async function logVisit(db, who, env) {
    const now = new Date().toISOString();
    if (!who.fresh) return db.from('dogshop_users').update({ email: who.email, name: who.name, last_seen: now }).eq('user_id', who.id);
    await db.from('dogshop_users').insert({ user_id: who.id, email: who.email, name: who.name, first_seen: now, last_seen: now });
    return alert(db, `dogshop-user-${who.id}`, `new dogshop sign-in: ${who.email}`, env);
}

async function activeSearches(db) {
    const [found, holds] = await Promise.all([
        db.from('dogshop_searches').select('id, owner, query, size, length, max_price, notes, bucket, updated_at').eq('active', true).order('id', { ascending: true }).limit(SEARCHES_PAGE),
        db.from('alerts').select('key'),
    ]);
    if (found.error) return found;
    const keys = (holds.data ?? []).map((row) => row.key);
    const marked = (prefix) => new Set(keys.filter((key) => key.startsWith(prefix)).map((key) => Number(key.slice(prefix.length))));
    const paused = marked(PAUSE_KEY);
    const weekly = marked(WEEKLY_KEY);
    return { data: found.data.map((row) => ({ ...row, paused: paused.has(row.id), weekly: weekly.has(row.id) })), error: null };
}

function weeklyDue(now = new Date()) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: ZONE, weekday: 'short', hour: 'numeric', hourCycle: 'h23' }).formatToParts(now).map((part) => [part.type, part.value]));
    return parts.weekday === WEEKLY_DAY && Number(parts.hour) < 12; // sunday morning run
}

function huntable(rows, now) {
    const due = weeklyDue(now);
    return rows.filter((row) => !row.paused && (!row.weekly || due));
}

async function emailsFor(db, rows) {
    const ids = [...new Set(rows.map((row) => row.owner).filter(Boolean))];
    const found = await Promise.all(ids.map((id) => db.auth.admin.getUserById(id)));
    return new Map(found.map((entry, index) => [ids[index], entry.data?.user?.email ?? null]));
}

export async function listDogshop(request, db, env = process.env) {
    const params = new URL(request.url).searchParams;
    const agent = allowed(request, env.DOGSHOP_TOKEN, env);
    const who = agent ? null : await viewer(request, db, env);
    const pick = params.get('only') ?? '';
    const only = pick === 'mine' ? 'mine' : /^\d{1,9}$/.test(pick) ? Number(pick) : null; // one search
    const day = only === null && /^\d{4}-\d\d-\d\d$/.test(params.get('day') ?? '') ? params.get('day') : null;
    const [heads, searches] = await Promise.all([
        db.from('dogshop_posts').select('id, created_at').order('created_at', { ascending: false }).limit(PAGE),
        activeSearches(db),
    ]);
    if (heads.error || searches.error) return fail('Could not load.', 500);

    const keys = [...new Set(heads.data.map((head) => dayOf(head.created_at)))];
    const open = (agent && params.has('all')) || only !== null ? keys : day ? [day] : keys.slice(0, OPEN_DAYS);
    const ids = heads.data.filter((head) => open.includes(dayOf(head.created_at))).map((head) => head.id);
    const posts = ids.length ? await db.from('dogshop_posts').select('id, title, note, items, created_at').in('id', ids).order('created_at', { ascending: false }) : { data: [] };
    if (posts.error) return fail('Could not load.', 500);
    if (who && !day && only === null) await logVisit(db, who, env);

    const seen = searches.data.filter((row) => !row.owner || agent || who?.admin || row.owner === who?.id);
    const visible = new Set(seen.map((row) => row.id));
    const wanted = only === null ? null : new Set(seen.filter((row) => (only === 'mine' ? Boolean(who) && row.owner === who.id : row.id === only)).map((row) => row.id));
    const shown = posts.data
        .map((post) => ({ ...post, items: post.items.filter((item) => (wanted ? wanted.has(item.search) : item.search == null || visible.has(item.search))) }))
        .filter((post) => post.items.length);
    const cache = who || agent ? 'private, no-store' : day ? 'public, s-maxage=300, stale-while-revalidate=3600' : 'public, s-maxage=60, stale-while-revalidate=600';
    if (day) return Response.json({ ok: true, day, posts: shown }, { headers: { 'cache-control': cache } });
    if (only !== null) return Response.json({ ok: true, only, posts: shown }, { headers: { 'cache-control': cache } });

    const emails = who?.admin ? await emailsFor(db, seen) : new Map();
    const body = {
        ok: true,
        posts: shown,
        days: keys.map((key) => ({ day: key, loaded: open.includes(key) })),
        searches: seen.map((row) => ({
            id: row.id, query: row.query, size: row.size, length: row.length, max_price: row.max_price, notes: row.notes, bucket: row.bucket, updated_at: row.updated_at,
            open: !row.owner, mine: Boolean(who) && row.owner === who.id, owner: emails.get(row.owner) ?? null, paused: row.paused, weekly: row.weekly,
        })),
        me: who ? { id: who.id, admin: who.admin, owner: who.owner, primary: who.primary, limit: SEARCHES_PER_USER } : null,
    };
    return Response.json(body, { headers: { 'cache-control': cache } });
}

function clean(body, known) {
    const report = Array.isArray(body.hunted);
    if (!Array.isArray(body.items) || (!body.items.length && !report)) return { error: 'items must be a list with at least one entry, or send hunted with an empty list' };
    if (body.items.length > MAX_ITEMS) return { error: `at most ${MAX_ITEMS} items per post` };

    const items = [];
    let dropped = 0;
    for (const [at, raw] of body.items.entries()) {
        const url = link(raw?.url);
        if (!url) return { error: `items[${at}].url must be an http or https link` };
        if (!market(url)) {
            dropped += 1; // not a marketplace
            continue;
        }
        const wantsImage = raw.image !== undefined && raw.image !== null && raw.image !== '';
        const image = wantsImage ? link(raw.image, ['https:']) : null;
        if (wantsImage && (!image || image.length > MAX_IMAGE)) return { error: `items[${at}].image must be an https link under ${MAX_IMAGE} characters` };
        const search = raw.search ?? null;
        if (search !== null && !known.has(search)) return { error: `items[${at}].search must be the id of a search from GET /api/dogshop?searches=1` };
        const price = dollars(raw.price);
        const was = dollars(raw.was);
        if (price === undefined || was === undefined) return { error: `items[${at}].price and was must be dollar amounts as numbers` };
        items.push({ title: text(raw.title, 300) || url, url, image, note: text(raw.note, 1000) || null, search, price, was, size: text(raw.size, MAX_SIZE) || null, length: text(raw.length, MAX_LENGTH) || null, market: market(url) });
    }
    if (!items.length && !report) return { error: 'none of the items link to eBay, Poshmark, Grailed, Etsy, Depop or Facebook' };
    return { row: { title: text(body.title, 200) || null, note: text(body.note, 4000) || null, items }, dropped };
}

function version(rows) {
    return digest(rows.map((row) => `${row.id}:${row.updated_at}`).join(',')).toString('hex').slice(0, 12);
}

async function coverage(db, body, agent) {
    if (!Array.isArray(body.hunted)) return { missed: null, stale: null };
    const live = await activeSearches(db);
    if (live.error) return { missed: null, stale: null };
    const hunted = new Set(body.hunted);
    const wanted = huntable(live.data);
    const missed = wanted.filter((row) => !hunted.has(row.id)).map((row) => row.id);
    if (missed.length) await alert(db, 'dogshop-missed', `${agent} run skipped searches ${missed.join(', ')}`);
    return { missed, stale: body.version !== version(wanted) };
}

function smaller(url) {
    const at = new URL(url);
    if (under(at.hostname, ['ebayimg.com'])) at.pathname = at.pathname.replace(/\/s-l\d+\./, '/s-l500.');
    if (under(at.hostname, ['di2ponv0v5otw.cloudfront.net'])) at.pathname = at.pathname.replace(/\/[a-z]_([0-9a-f]+\.\w+)$/, '/m_$1');
    if (under(at.hostname, ['grailed.com'])) at.searchParams.set('w', '500');
    if (under(at.hostname, ['etsystatic.com'])) at.pathname = at.pathname.replace(/\/il_(?:fullxfull|\d+xN|\d+x\d+)\./, '/il_570xN.');
    return at.href;
}

async function pull(url, grab) {
    try {
        const response = await grab(url, { redirect: 'error', signal: AbortSignal.timeout(PHOTO_WAIT) });
        const type = (response.headers.get('content-type') || '').split(';')[0].trim();
        if (!response.ok || !PHOTO_TYPES[type]) return null;
        const bytes = new Uint8Array(await response.arrayBuffer());
        return bytes.length && bytes.length <= MAX_PHOTO ? { bytes, type } : null;
    } catch {
        return null;
    }
}

async function copyPhoto(db, url, grab, base) {
    if (!under(new URL(url).hostname, PHOTO_HOSTS)) return null;
    const small = smaller(url);
    const photo = await pull(small, grab) ?? (small === url ? null : await pull(url, grab));
    if (!photo) return null;
    try {
        const path = `${new Date().toISOString().slice(0, 10)}/${digest(url).toString('hex').slice(0, 32)}.${PHOTO_TYPES[photo.type]}`;
        const saved = await db.storage.from('dogshop').upload(path, photo.bytes, { contentType: photo.type, upsert: true, cacheControl: '31536000' });
        return saved.error ? null : `${base}/storage/v1/object/public/dogshop/${path}`;
    } catch {
        return null;
    }
}

export async function copyPhotos(db, items, { grab = fetch, base = process.env.SUPABASE_URL, budget = PHOTO_BUDGET } = {}) {
    const waiting = items.filter((item) => item.image && !(base && item.image.startsWith(`${base}/storage/v1/object/public/dogshop/`)));
    if (!base) return waiting.length;
    const stop = Date.now() + budget;
    let left = 0;
    async function lane() {
        while (waiting.length) {
            const item = waiting.shift();
            const copy = Date.now() < stop ? await copyPhoto(db, item.image, grab, base) : null;
            if (copy) item.image = copy;
            else left += 1;
        }
    }
    await Promise.all(Array.from({ length: PHOTO_LANES }, lane));
    return left;
}

async function read(request, db) {
    const body = await readJson(request, MAX_BODY);
    if (!body) return { error: 'body must be a JSON object under 200 KB' };
    const searches = await db.from('dogshop_searches').select('id').limit(SEARCHES_PAGE * 10);
    if (searches.error) return { error: 'could not save, try again', status: 500 };
    const { row, error, dropped } = clean(body, new Set(searches.data.map((entry) => entry.id)));
    return { body, row, error, dropped };
}

export async function prunePhotos(db, { keep = PHOTO_KEEP_DAYS, now = Date.now(), dry = false, base = process.env.SUPABASE_URL } = {}) {
    const cutoff = new Date(now - keep * 86400000).toISOString().slice(0, 10);
    const top = await db.storage.from('dogshop').list('', { limit: PHOTO_PAGE });
    if (top.error) return null;
    const old = top.data.map((entry) => entry.name).filter((name) => /^\d{4}-\d\d-\d\d$/.test(name) && name < cutoff);
    let files = 0;
    for (const folder of old) {
        for (;;) {
            const inside = await db.storage.from('dogshop').list(folder, { limit: PHOTO_PAGE });
            if (inside.error || !inside.data.length) break;
            files += inside.data.length;
            if (dry) break;
            const gone = await db.storage.from('dogshop').remove(inside.data.map((entry) => `${folder}/${entry.name}`));
            if (gone.error || inside.data.length < PHOTO_PAGE) break;
        }
    }
    let cleared = 0;
    if (!dry && old.length && base) {
        const stale = new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/storage/v1/object/public/dogshop/(\\d{4}-\\d\\d-\\d\\d)/`);
        const posts = await db.from('dogshop_posts').select('id, items').order('created_at', { ascending: false }).limit(PAGE);
        for (const post of posts.data ?? []) {
            let changed = 0;
            const items = post.items.map((item) => {
                const folder = item.image?.match(stale)?.[1];
                if (!folder || folder >= cutoff) return item;
                changed += 1;
                return { ...item, image: null };
            });
            if (!changed) continue;
            const saved = await db.from('dogshop_posts').update({ items }).eq('id', post.id);
            if (!saved.error) cleared += changed;
        }
    }
    return { cutoff, folders: old.length, files, cleared, dry };
}

export async function prune(request, db, env = process.env) {
    const agent = allowed(request, env.DOGSHOP_TOKEN, env);
    const who = agent ? null : await viewer(request, db, env);
    if (!agent && !who?.owner) return fail('forbidden', 403);
    if (!agent && request.method !== 'GET' && !sameOrigin(request)) return fail('forbidden', 403);
    const report = await prunePhotos(db, { dry: request.method === 'GET' });
    if (!report) return fail('could not read storage, try again', 500);
    return Response.json({ ok: true, ...report }, { headers: { 'cache-control': 'no-store' } });
}

async function photograph(db, row, photos) {
    const hotlinked = await copyPhotos(db, row.items, photos);
    return { items: row.items.length, photos: { missing: row.items.filter((item) => !item.image).length, hotlinked } };
}

export async function saveDogshop(request, db, token = process.env.DOGSHOP_TOKEN, photos = {}) {
    const agent = agentOf(request, process.env, token);
    if (!agent) return fail('forbidden', 403);

    const { body, row, error, status, dropped } = await read(request, db);
    if (error) return fail(error, status);
    row.items = row.items.map((item) => ({ ...item, by: agent }));

    const report = await photograph(db, row, photos);
    const saved = await db.from('dogshop_posts').insert(row).select('id').single();
    if (saved.error) return fail('could not save, try again', 500);
    if (matches(request, process.env.DOGSHOP_TOKEN_NEXT)) await db.from('alerts').upsert({ key: SEEN.next, sent_at: new Date().toISOString() });
    const checked = await coverage(db, body, agent);
    try {
        await prunePhotos(db, { base: photos.base ?? process.env.SUPABASE_URL });
    } catch {} // best effort
    return Response.json({ ok: true, id: saved.data.id, ...report, dropped, ...checked });
}

export async function replaceDogshop(request, db, token = process.env.DOGSHOP_TOKEN, photos = {}) {
    const agent = agentOf(request, process.env, token);
    if (!agent) return fail('forbidden', 403);

    const { body, row, error, status, dropped } = await read(request, db);
    if (!body) return fail(error, status);
    if (!Number.isSafeInteger(body.id) || body.id < 1) return fail('id must be the number of an existing post');
    if (error) return fail(error, status);

    const found = await db.from('dogshop_posts').select('id, items').eq('id', body.id);
    if (found.error) return fail('could not save, try again', 500);
    if (!found.data.length) return fail('no post with that id', 404);
    const before = new Map(found.data[0].items.map((item) => [item.url, item.by]));
    row.items = row.items.map((item) => (!before.has(item.url) ? { ...item, by: agent } : before.get(item.url) ? { ...item, by: before.get(item.url) } : item)); // keep who found it
    const report = await photograph(db, row, photos);
    const saved = await db.from('dogshop_posts').update(row).eq('id', body.id);
    if (saved.error) return fail('could not save, try again', 500);
    return Response.json({ ok: true, id: body.id, ...report, dropped, ...await coverage(db, body, agent) });
}

export async function patchPhotos(request, db, token = process.env.DOGSHOP_TOKEN, photos = {}) {
    if (!allowed(request, token)) return fail('forbidden', 403);

    const body = await readJson(request, MAX_BODY);
    if (!body || !Number.isSafeInteger(body.id) || body.id < 1) return fail('send the post id and images as {"listing url": "photo url"}');
    const wanted = body.images && typeof body.images === 'object' && !Array.isArray(body.images) ? Object.entries(body.images) : [];
    if (!wanted.length) return fail('images must be an object of {"listing url": "photo url"}');
    const fresh = new Map();
    for (const [url, raw] of wanted) {
        const image = link(raw, ['https:']);
        if (!image || image.length > MAX_IMAGE) return fail(`the photo for ${String(url).slice(0, 120)} must be an https link under ${MAX_IMAGE} characters`);
        fresh.set(url, image);
    }

    const found = await db.from('dogshop_posts').select('id, items').eq('id', body.id);
    if (found.error) return fail('could not save, try again', 500);
    if (!found.data.length) return fail('no post with that id', 404);
    const items = found.data[0].items.map((item) => (fresh.has(item.url) ? { ...item, image: fresh.get(item.url) } : item));
    const set = items.filter((item) => fresh.has(item.url)).length;
    if (!set) return fail('none of those listing urls are in that post', 404);
    const report = await photograph(db, { items }, photos);
    const saved = await db.from('dogshop_posts').update({ items }).eq('id', body.id);
    if (saved.error) return fail('could not save, try again', 500);
    return Response.json({ ok: true, id: body.id, set, ...report });
}

export async function saveRequest(request, db, env = process.env, send = fetch) {
    if (!sameOrigin(request)) return fail('forbidden', 403);

    const body = await readJson(request, 4000);
    if (!body) return fail('Could not read that. Try again.');
    if (body.company_url) return Response.json({ ok: true }); // honeypot

    const words = String(body.text ?? '').replace(CONTROL, '').trim();
    if (!words) return fail('Type a request first.');
    if (words.length > MAX_REQUEST) return fail(`Keep it under ${MAX_REQUEST} characters.`);

    const hash = ipHash(request);
    const all = await db.from('dogshop_requests').select('id', { count: 'exact', head: true }).gte('created_at', dayAgo());
    const own = hash ? await countSince(db, 'dogshop_requests', 'ip_hash', hash) : 0;
    if (all.error || own === null) return fail('Could not send that. Try again.', 500);
    if (own >= REQUESTS_PER_IP || all.count >= REQUESTS_DAILY) {
        await alert(db, `dogshop-requests-${hash ?? 'all'}`, `dogshop requests hit a cap (connection ${hash?.slice(0, 8) ?? 'unknown'}, ${all.count} in the last day).`);
        return fail('That is a lot of requests for one day. Try again tomorrow.', 429);
    }

    const saved = await db.from('dogshop_requests').insert({ text: words, ip_hash: hash });
    if (saved.error) return fail('Could not send that. Try again.', 500);
    if (all.count < ANNOUNCE_DAILY) await tell(`Someone asked for: ${tame(words)}`, env, send);
    return Response.json({ ok: true });
}

export async function dropRequest(request, db, env = process.env) {
    const agent = allowed(request, env.DOGSHOP_TOKEN, env);
    const who = agent ? null : await viewer(request, db, env);
    if (!agent && !who?.admin) return fail('forbidden', 403);
    if (!agent && !sameOrigin(request)) return fail('forbidden', 403);

    const id = Number(new URL(request.url).searchParams.get('id'));
    if (!Number.isSafeInteger(id) || id < 1) return fail('send the id of a request');
    const found = await db.from('dogshop_requests').select('id').eq('id', id);
    if (found.error) return fail('could not delete, try again', 500);
    if (!found.data.length) return fail('no request with that id', 404);
    const gone = await db.from('dogshop_requests').delete().eq('id', id);
    if (gone.error) return fail('could not delete, try again', 500);
    return Response.json({ ok: true, id });
}

export async function listRequests(request, db, token = process.env.DOGSHOP_TOKEN, env = process.env) {
    if (!allowed(request, token) && !(await viewer(request, db, env))?.admin) return fail('forbidden', 403);

    const after = Math.max(0, Number.parseInt(new URL(request.url).searchParams.get('after'), 10) || 0);
    const found = await db.from('dogshop_requests').select('id, text, created_at').gte('id', after + 1).order('id', { ascending: true }).limit(REQUESTS_PAGE);
    if (found.error) return fail('could not load, try again', 500);
    const requests = found.data.map((row) => ({ id: row.id, text: row.text, created_at: row.created_at }));
    return Response.json({ ok: true, requests }, { headers: { 'cache-control': 'no-store' } });
}

function cleanSearch(body) {
    const query = String(body.query ?? '').replace(/\s+/g, ' ').replace(CONTROL, '').trim();
    if (!query) return { error: 'Say what to look for.' };
    if (query.length > MAX_QUERY) return { error: `Keep the item under ${MAX_QUERY} characters.` };
    const size = String(body.size ?? '').replace(/\s+/g, ' ').replace(CONTROL, '').trim();
    if (size.length > MAX_SIZE) return { error: `Keep the size under ${MAX_SIZE} characters.` };
    const length = String(body.length ?? '').replace(/\s+/g, ' ').replace(CONTROL, '').trim();
    if (length.length > MAX_LENGTH) return { error: `Keep the length or inseam under ${MAX_LENGTH} characters.` };
    const cap = dollars(body.max_price);
    if (cap === undefined || cap === 0) return { error: 'Max price must be a dollar amount, or left empty.' };
    const notes = String(body.notes ?? '').replace(CONTROL, '').trim();
    if (notes.length > MAX_NOTES) return { error: `Keep the notes under ${MAX_NOTES} characters.` };
    return { row: { query, size: size || null, length: length || null, max_price: cap, notes: notes || null } };
}

export async function listSearches(request, db, env = process.env, now = new Date()) {
    if (!allowed(request, env.DOGSHOP_TOKEN, env)) return fail('forbidden', 403);

    const [found, users] = await Promise.all([activeSearches(db), db.from('dogshop_users').select('user_id, email, admin')]);
    if (found.error || users.error) return fail('could not load, try again', 500);
    const list = owners(env);
    const people = new Map(users.data.map((row) => [row.user_id, list.includes(row.email) ? 'owner' : row.admin ? 'admin' : 'friend']));
    const wanted = huntable(found.data, now);
    const searches = wanted.map(({ paused, weekly, ...row }) => ({ ...row, by: row.owner ? people.get(row.owner) ?? 'friend' : null }));
    const held = found.data.filter((row) => row.paused).map((row) => row.id);
    const weekly = found.data.filter((row) => row.weekly && !row.paused).map((row) => row.id);
    return Response.json({ ok: true, version: version(wanted), searches, paused: held, weekly, weekly_due: weeklyDue(now) }, { headers: { 'cache-control': 'no-store' } });
}

export async function pending(request, db, env = process.env) {
    const agent = agentOf(request, env);
    if (!agent) return fail('forbidden', 403);
    const params = new URL(request.url).searchParams;
    const since = (name) => Math.max(0, Number.parseInt(params.get(name), 10) || 0);
    const [notes, requests] = await Promise.all([
        db.from('dogshop_notes').select('id', { count: 'exact', head: true }).gte('id', since('notes') + 1),
        db.from('dogshop_requests').select('id', { count: 'exact', head: true }).gte('id', since('requests') + 1),
    ]);
    if (notes.error || requests.error) return fail('could not load, try again', 500);
    if (SEEN[agent]) await db.from('alerts').upsert({ key: SEEN[agent], sent_at: new Date().toISOString() });
    return Response.json({ ok: true, notes: notes.count, requests: requests.count }, { headers: { 'cache-control': 'no-store' } });
}

function tame(words) {
    return String(words).replace(/https?:\/\/\S+/gi, '[link]').replace(/@/g, '@\u200b').replace(/[`*_~|]/g, '').replace(/\s+/g, ' ');
}

async function tell(content, env, send) {
    if (!env.DOGSHOP_WEBHOOK) return false;
    try {
        const response = await send(env.DOGSHOP_WEBHOOK, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: content.slice(0, 1800), flags: 4, allowed_mentions: { parse: [] } }) });
        return response.ok;
    } catch {
        return false;
    }
}

async function announce(db, who, row, env, send, verb = 'added') {
    if (!env.DOGSHOP_WEBHOOK || who.primary) return false;
    const today = await db.from('dogshop_searches').select('id', { count: 'exact', head: true }).gte('created_at', dayAgo()).not('owner', 'is', null);
    if (today.error || today.count > ANNOUNCE_DAILY) return false; // flood
    const facts = [];
    if (row.size) facts.push(`size ${row.size}`);
    if (row.length) facts.push(`${BOTTOMS.test(row.query) ? 'inseam' : 'length'} ${row.length}`);
    if (row.max_price != null) facts.push(`under $${row.max_price}`);
    const first = (who.name || who.email).split(/[\s@]/)[0];
    return tell(`${tame(first)} ${verb} a search: ${tame(row.query)}${facts.length ? ` (${tame(facts.join(', '))})` : ''}`, env, send);
}

export async function saveSearch(request, db, env = process.env, send = fetch) {
    const muse = allowed(request, env.DOGSHOP_TOKEN, env);
    const who = muse ? null : await viewer(request, db, env);
    if (!muse && !who) return fail('Sign in first.', 401);
    if (!muse && !sameOrigin(request)) return fail('forbidden', 403);

    const body = await readJson(request, 8000);
    if (!body) return fail('Could not read that. Try again.');
    const { row, error } = cleanSearch(body);
    if (error) return fail(error);

    if (muse || (who.admin && body.open === true)) {
        row.owner = null;
        row.bucket = BUCKETS.includes(body.bucket) ? body.bucket : null;
    } else {
        row.owner = who.id;
    }
    if (row.owner && !who.admin) {
        const [own, all] = await Promise.all([
            db.from('dogshop_searches').select('id', { count: 'exact', head: true }).eq('active', true).eq('owner', who.id),
            db.from('dogshop_searches').select('id', { count: 'exact', head: true }).eq('active', true).not('owner', 'is', null),
        ]);
        if (own.error || all.error) return fail('Could not save that. Try again.', 500);
        if (own.count >= SEARCHES_PER_USER) return fail(`You have ${SEARCHES_PER_USER} searches, which is the limit. Delete one to add another.`, 429);
        if (all.count >= SEARCHES_ALL) {
            await alert(db, 'dogshop-searches-full', `dogshop has ${all.count} user searches, the ceiling. New ones are being refused.`);
            return fail('The hunt is full right now. Try again in a few days.', 429);
        }
    }

    const saved = await db.from('dogshop_searches').insert(row).select('id').single();
    if (saved.error) return fail('Could not save that. Try again.', 500);
    if (who) await announce(db, who, row, env, send);
    return Response.json({ ok: true, id: saved.data.id });
}

async function ownSearch(request, db, env, id, agents = []) {
    const agent = agentOf(request, env);
    const muse = agents.includes(agent);
    const who = muse ? null : await viewer(request, db, env);
    if (!muse && !who) return { error: fail('Sign in first.', 401) };
    if (!muse && !sameOrigin(request)) return { error: fail('forbidden', 403) };
    if (!Number.isSafeInteger(id) || id < 1) return { error: fail('That search does not exist.', 404) };
    const found = await db.from('dogshop_searches').select('id, owner').eq('id', id).eq('active', true);
    if (found.error) return { error: fail('Could not save that. Try again.', 500) };
    const search = found.data[0];
    const may = search && (muse ? agent === 'claude' || !search.owner : who.admin || search.owner === who.id);
    if (!may) return { error: fail('That search does not exist.', 404) };
    return { search, who };
}

export async function editSearch(request, db, env = process.env, send = fetch) {
    const body = await readJson(request, 8000);
    const { search, who, error } = await ownSearch(request, db, env, body?.id, ['muse', 'duet', 'claude']);
    if (error) return error;
    const { row, error: problem } = cleanSearch(body);
    if (problem) return fail(problem);
    if (!search.owner && body.bucket !== undefined) row.bucket = BUCKETS.includes(body.bucket) ? body.bucket : null;

    const saved = await db.from('dogshop_searches').update({ ...row, updated_at: new Date().toISOString() }).eq('id', search.id);
    if (saved.error) return fail('Could not save that. Try again.', 500);
    if (who && search.owner === who.id) await announce(db, who, row, env, send, 'changed');
    return Response.json({ ok: true, id: search.id });
}

async function markSearch(request, db, env, prefix, field) {
    const body = await readJson(request);
    const { search, error } = await ownSearch(request, db, env, body?.id, ['claude']);
    if (error) return error;
    if (typeof body[field] !== 'boolean') return fail(`send ${field} true or false`);

    const key = `${prefix}${search.id}`;
    const saved = body[field] ? await db.from('alerts').upsert({ key, sent_at: new Date().toISOString() }) : await db.from('alerts').delete().eq('key', key);
    if (saved.error) return fail('Could not save that. Try again.', 500);
    return Response.json({ ok: true, id: search.id, [field]: body[field] });
}

export function pauseSearch(request, db, env = process.env) {
    return markSearch(request, db, env, PAUSE_KEY, 'paused');
}

export function weeklySearch(request, db, env = process.env) {
    return markSearch(request, db, env, WEEKLY_KEY, 'weekly');
}

export async function dropSearch(request, db, env = process.env) {
    const id = Number(new URL(request.url).searchParams.get('id'));
    const { search, error } = await ownSearch(request, db, env, id, ['claude']);
    if (error) return error;

    const saved = await db.from('dogshop_searches').update({ active: false, updated_at: new Date().toISOString() }).eq('id', search.id);
    if (saved.error) return fail('Could not delete that. Try again.', 500);
    return Response.json({ ok: true, id: search.id });
}

async function noteWriter(request, db, env) {
    const agent = agentOf(request, env);
    if (agent) return { agent: true, author: agent };
    const who = await viewer(request, db, env);
    if (!who?.admin) return null;
    return { id: who.id, owner: who.owner, author: who.primary ? 'owner' : 'admin', name: who.primary ? null : (who.name || who.email).split(/[\s@]/)[0] };
}

function threadFor(value, writer, fallback) {
    if (value === undefined || value === null || value === '') return fallback;
    if (value === 'board') return 'board';
    if (writer.agent) return isUuid(value) ? value : undefined;
    if (value === 'me') return writer.id;
    return isUuid(value) && (writer.owner || value === writer.id) ? value : undefined; // bad
}

export async function listNotes(request, db, env = process.env) {
    const writer = await noteWriter(request, db, env);
    if (!writer) return fail('forbidden', 403);

    const params = new URL(request.url).searchParams;
    const thread = threadFor(params.get('thread'), writer, writer.agent ? null : 'board');
    if (thread === undefined) return fail('forbidden', 403);
    const given = params.get('after');
    const after = Math.max(0, Number.parseInt(given, 10) || 0);
    let query = db.from('dogshop_notes').select('id, author, name, thread, text, created_at').gte('id', after + 1);
    if (thread) query = query.eq('thread', thread);
    const found = await query.order('id', { ascending: given !== null }).limit(NOTES_PAGE);
    if (found.error) return fail('could not load, try again', 500);
    const rows = given === null ? found.data.reverse() : found.data; // newest page
    const notes = rows.map((row) => ({ id: row.id, author: row.author, name: row.name ?? null, thread: row.thread, text: row.text, created_at: row.created_at }));
    const seen = await db.from('alerts').select('key, sent_at').in('key', Object.values(SEEN));
    const last = (agent) => seen.data?.find((row) => row.key === SEEN[agent])?.sent_at ?? null;
    return Response.json({ ok: true, notes, muse_seen: last('muse'), duet_seen: last('duet'), muse_next: last('next') }, { headers: { 'cache-control': 'no-store' } });
}

export async function saveNote(request, db, env = process.env) {
    const writer = await noteWriter(request, db, env);
    if (!writer) return fail('forbidden', 403);
    if (!writer.agent && !sameOrigin(request)) return fail('forbidden', 403);

    const body = await readJson(request, MAX_NOTE * 2);
    if (!body) return fail(`body must be a JSON object under ${MAX_NOTE * 2} characters`);
    const author = writer.author;
    const thread = threadFor(body.thread, writer, 'board');
    if (thread === undefined) return fail('thread must be board or the thread value from a note you read');
    const words = String(body.text ?? '').replace(CONTROL, '').trim();
    if (!words) return fail('text is empty');
    if (words.length > MAX_NOTE) return fail(`keep text under ${MAX_NOTE} characters`);

    const saved = await db.from('dogshop_notes').insert({ author, name: writer.name ?? null, thread, text: words }).select('id').single();
    if (saved.error?.code === '23514') return fail(`notes from ${author} are not switched on yet`, 409); // author check
    if (saved.error) return fail('could not save, try again', 500);
    return Response.json({ ok: true, id: saved.data.id, thread });
}

async function accounts(db, env) {
    const users = await db.from('dogshop_users').select('user_id, email, name, admin').order('first_seen', { ascending: true }).limit(USERS_PAGE);
    if (users.error) return null;
    const list = owners(env);
    return users.data.map((row) => ({ id: row.user_id, email: row.email, name: row.name ?? null, owner: list.includes(row.email), admin: list.includes(row.email) || row.admin }));
}

export async function listUsers(request, db, env = process.env) {
    const who = await viewer(request, db, env);
    if (!who?.admin) return fail('forbidden', 403);

    const users = await accounts(db, env);
    if (!users) return fail('could not load, try again', 500);
    return Response.json({ ok: true, users }, { headers: { 'cache-control': 'no-store' } });
}

export async function overview(request, db, env = process.env) {
    const who = await viewer(request, db, env);
    if (!who?.admin) return fail('forbidden', 403);

    const [searches, posts, requests] = await Promise.all([
        activeSearches(db),
        db.from('dogshop_posts').select('items, created_at').order('created_at', { ascending: false }).limit(PAGE),
        db.from('dogshop_requests').select('id, text, created_at').order('id', { ascending: false }).limit(REQUESTS_PAGE),
    ]);
    const users = await accounts(db, env);
    if (!users || searches.error || posts.error || requests.error) return fail('could not load, try again', 500);

    const finds = new Map();
    for (const post of posts.data) {
        for (const item of post.items) {
            const seen = finds.get(item.search) ?? { count: 0, last: post.created_at };
            seen.count += 1;
            finds.set(item.search, seen);
        }
    }
    const emails = new Map(users.map((user) => [user.id, user.email]));
    const rows = searches.data.map((row) => ({
        id: row.id, query: row.query, size: row.size, length: row.length, max_price: row.max_price, notes: row.notes, updated_at: row.updated_at,
        open: !row.owner, mine: row.owner === who.id, owner: emails.get(row.owner) ?? null, paused: row.paused, weekly: row.weekly, finds: finds.get(row.id)?.count ?? 0, last_find: finds.get(row.id)?.last ?? null,
    }));
    const body = { ok: true, me: { id: who.id, owner: who.owner }, users, searches: rows, requests: requests.data, unsorted: finds.get(null)?.count ?? 0 };
    return Response.json(body, { headers: { 'cache-control': 'no-store' } });
}

export async function dropFind(request, db, env = process.env) {
    const who = await viewer(request, db, env);
    if (!who?.admin) return fail('forbidden', 403);
    if (!sameOrigin(request)) return fail('forbidden', 403);

    const params = new URL(request.url).searchParams;
    const id = Number(params.get('post'));
    const url = params.get('url');
    if (!Number.isSafeInteger(id) || id < 1 || !url) return fail('send the post and the url of the find');
    const found = await db.from('dogshop_posts').select('id, items').eq('id', id);
    if (found.error) return fail('could not remove, try again', 500);
    if (!found.data.length) return fail('no post with that id', 404);
    const items = found.data[0].items.filter((item) => item.url !== url);
    if (items.length === found.data[0].items.length) return fail('that find is not in the post', 404);
    const saved = await db.from('dogshop_posts').update({ items }).eq('id', id);
    if (saved.error) return fail('could not remove, try again', 500);
    return Response.json({ ok: true, id, items: items.length });
}

export async function setAdmin(request, db, env = process.env) {
    const who = await viewer(request, db, env);
    if (!who?.owner) return fail('forbidden', 403);
    if (!sameOrigin(request)) return fail('forbidden', 403);

    const body = await readJson(request);
    if (!body || !isUuid(body.id) || typeof body.admin !== 'boolean') return fail('send an account id and admin true or false');
    const found = await db.from('dogshop_users').select('user_id').eq('user_id', body.id);
    if (found.error) return fail('could not save, try again', 500);
    if (!found.data.length) return fail('no such account', 404);
    const saved = await db.from('dogshop_users').update({ admin: body.admin }).eq('user_id', body.id);
    if (saved.error) return fail('could not save, try again', 500);
    return Response.json({ ok: true, id: body.id, admin: body.admin });
}

export async function moveSearch(request, db, env = process.env, send = fetch) {
    const who = await viewer(request, db, env);
    if (!who) return fail('Sign in first.', 401);
    if (!sameOrigin(request)) return fail('forbidden', 403);

    const body = await readJson(request);
    const all = body?.id === 'all';
    if (!body || !['take', 'copy', 'release'].includes(body.move) || !(all || (Number.isSafeInteger(body.id) && body.id > 0))) return fail('send move (take, copy or release) and a search id');
    if (!who.admin && (body.move !== 'copy' || all)) return fail('forbidden', 403);
    if (all && body.move === 'release') return fail('release one search at a time');
    const found = await activeSearches(db);
    if (found.error) return fail('could not save, try again', 500);
    const picked = found.data.filter((row) => (all ? !row.owner : row.id === body.id && (who.admin || !row.owner)));
    if (!picked.length) return fail('That search does not exist.', 404);
    if (!who.admin && found.data.filter((row) => row.owner === who.id).length >= SEARCHES_PER_USER) return fail(`You have ${SEARCHES_PER_USER} searches, which is the limit. Delete one to save another.`, 429);

    const now = new Date().toISOString();
    let done = 0;
    for (const row of picked) {
        let saved;
        if (body.move === 'copy') {
            if (found.data.some((mine) => mine.owner === who.id && mine.query === row.query)) continue; // already has it
            saved = await db.from('dogshop_searches').insert({ owner: who.id, query: row.query, size: row.size, length: row.length, max_price: row.max_price, notes: row.notes });
            if (!saved.error && !who.admin) await announce(db, who, row, env, send, 'saved');
        } else {
            saved = await db.from('dogshop_searches').update({ owner: body.move === 'take' ? who.id : null, bucket: null, updated_at: now }).eq('id', row.id);
        }
        if (saved.error) return fail('could not save, try again', 500);
        done += 1;
    }
    return Response.json({ ok: true, move: body.move, done });
}

export async function handoff(request, db, env = process.env) {
    const next = (env.DOGSHOP_TOKEN_NEXT || '').trim();
    if (!matches(request, env.DOGSHOP_TOKEN)) return fail('forbidden', 403);
    if (!next) return fail('nothing to collect', 404);
    const key = `dogshop-muse-handoff-${digest(next).toString('hex').slice(0, 12)}`;
    const used = await db.from('alerts').select('key').eq('key', key);
    if (used.error) return fail('could not check, try again', 500);
    const taken = used.data.length > 0 || Boolean((await db.from('alerts').insert({ key, sent_at: new Date().toISOString() })).error); // one use
    await alert(db, taken ? 'dogshop-handoff-refused' : 'dogshop-handoff', taken ? 'dogshop: a second pickup of the new muse token was refused' : 'dogshop: muse collected its new token', env);
    if (taken) return fail('already collected', 409);
    return Response.json({ ok: true, token: next }, { headers: { 'cache-control': 'no-store' } });
}

export async function handleDogshop(request, db) {
    const params = new URL(request.url).searchParams;
    if (params.has('pending')) return request.method === 'GET' ? pending(request, db) : fail('get only', 405);
    if (params.has('handoff')) return request.method === 'POST' ? handoff(request, db) : fail('post only', 405);
    if (params.has('pause')) return request.method === 'PUT' ? pauseSearch(request, db) : fail('put only', 405);
    if (params.has('weekly')) return request.method === 'PUT' ? weeklySearch(request, db) : fail('put only', 405);
    if (params.has('notes')) {
        if (request.method === 'GET') return listNotes(request, db);
        if (request.method === 'POST') return saveNote(request, db);
        return fail('get or post only', 405);
    }
    if (params.has('prune')) return ['GET', 'POST'].includes(request.method) ? prune(request, db) : fail('get or post only', 405);
    if (params.has('admin')) {
        if (request.method === 'GET') return overview(request, db);
        if (request.method === 'POST') return moveSearch(request, db);
        return fail('get or post only', 405);
    }
    if (params.has('post')) return request.method === 'DELETE' ? dropFind(request, db) : fail('delete only', 405);
    if (params.has('users')) {
        if (request.method === 'GET') return listUsers(request, db);
        if (request.method === 'PUT') return setAdmin(request, db);
        return fail('get or put only', 405);
    }
    if (params.has('requests')) {
        if (request.method === 'GET') return listRequests(request, db);
        if (request.method === 'POST') return saveRequest(request, db);
        if (request.method === 'DELETE') return dropRequest(request, db);
        return fail('get, post or delete only', 405);
    }
    if (params.has('searches')) {
        if (request.method === 'GET') return listSearches(request, db);
        if (request.method === 'POST') return saveSearch(request, db);
        if (request.method === 'PUT') return editSearch(request, db);
        if (request.method === 'DELETE') return dropSearch(request, db);
        return fail('get, post, put or delete only', 405);
    }
    if (request.method === 'GET') return listDogshop(request, db);
    if (request.method === 'POST') return saveDogshop(request, db);
    if (request.method === 'PUT') return replaceDogshop(request, db);
    if (request.method === 'PATCH') return patchPhotos(request, db);
    return fail('get, post, put or patch only', 405);
}
