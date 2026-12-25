import { enabled, getToken, getUser, init, signIn, signOut } from './account.js';

const GATED = document.body.dataset.gate === '1';
const HOME = '/';
const GUEST = 'dogshop-guest';


const NEXT = 'The next hunt picks it up, at 8:20 AM or 3:00 PM Central.';
const BOTTOMS = /pant|jean|chino|trouser|cord|short|jogger|denim|khaki/i;
const MARKET_HOSTS = /(^|\.)(ebay|poshmark|grailed|etsy|depop|facebook)\.com$/;

const $ = (id) => document.getElementById(id);
const notice = $('notice');
const racks = $('racks');
const ask = $('ask');
const editor = $('editor');
const edit = $('edit');

let feed = { posts: [], days: [], searches: [], me: null };
let focus = null; // search id or mine
let picked = new Map(); // focus to posts
const failed = new Set();
let allDays = false;
const SIDE_DAYS = 7;
let editing = null;

function make(tag, text, className) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
}

function money(amount) {
    return `$${Number.isInteger(amount) ? amount : amount.toFixed(2)}`;
}

function count(amount, word) {
    return `${amount} ${word}${amount === 1 ? '' : word.endsWith('ch') ? 'es' : 's'}`;
}

function measure(search) {
    return BOTTOMS.test(search?.query ?? '') ? 'inseam' : 'length';
}

function dayKey(stamp) {
    return new Date(stamp).toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
}

function dayName(key) {
    const [year, month, day] = key.split('-').map(Number);
    return new Date(year, month - 1, day).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
}

function outside(href, text) {
    const anchor = make('a', text);
    anchor.href = href;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    return anchor;
}

function button(text, className, press) {
    const node = make('button', text, className);
    node.type = 'button';
    node.addEventListener('click', press);
    return node;
}

function prose(text, className) {
    const node = make('p', '', className);
    for (const part of text.split(/(https?:\/\/[^\s)]+)/)) {
        const address = /^https?:\/\//.test(part) ? part.replace(/[.,;]+$/, '') : null;
        try {
            const host = address ? new URL(address).hostname : '';
            if (address && MARKET_HOSTS.test(host)) node.append(outside(address, host.replace(/^www\./, '')), part.slice(address.length));
            else node.append(part);
        } catch {
            node.append(part);
        }
    }
    return node;
}

function card(item, search) {
    const row = make('li', '', 'find');
    const anchor = outside(item.url, '');
    const shot = make('span', '', 'shot');
    shot.dataset.market = item.market ?? '';
    if (item.image) {
        const photo = make('img');
        photo.src = item.image;
        photo.alt = '';
        photo.loading = 'lazy';
        photo.referrerPolicy = 'no-referrer';
        photo.onerror = () => { photo.remove(); shot.classList.add('bare'); };
        shot.append(photo);
    } else {
        shot.classList.add('bare');
    }
    if (item.price != null) shot.append(make('span', money(item.price), 'price'));
    anchor.append(shot, make('span', item.title, 'name'));
    row.append(anchor);

    const facts = make('p', '', 'facts');
    if (item.size) facts.append(make('span', item.size));
    if (item.length) facts.append(make('span', `${item.length} ${measure(search)}`));
    if (item.market) facts.append(make('span', item.market));
    if (item.was != null && item.price != null && item.was > item.price) facts.append(make('span', money(item.was), 'was'));
    if (facts.childNodes.length) row.append(facts);
    if (item.note) row.append(prose(item.note, 'why'));
    if (feed.me?.admin) row.append(button('Remove', 'quiet', (event) => removeFind(event.currentTarget, item)));
    return row;
}

async function removeFind(press, item) {
    if (press.textContent !== 'Confirm remove') { press.textContent = 'Confirm remove'; return; } // second press
    const body = await send('DELETE', `/api/dogshop?post=${item.post}&url=${encodeURIComponent(item.url)}`);
    if (!body.ok) { press.textContent = body.error || 'Could not remove'; return; }
    for (const post of [...feed.posts, ...[...picked.values()].flat()]) if (post.id === item.post) post.items = post.items.filter((entry) => entry.url !== item.url);
    press.closest('.find').remove();
}

function rank(search) {
    if (!search) return 3;
    if (search.mine) return 0;
    return search.open ? 1 : 2;
}

function theirs(search) {
    return Boolean(search) && !search.open && !search.mine;
}

function fill(section, groups) {
    const other = groups.filter((group) => theirs(group.search));
    section.append(...groups.filter((group) => !theirs(group.search)).map(rack));
    if (!other.length) return;
    const box = make('details', '', 'others');
    const finds = other.reduce((sum, group) => sum + group.items.size, 0);
    box.append(make('summary', `Other people's searches, ${count(finds, 'find')}`), ...other.map(rack));
    section.append(box);
}

function days(posts = feed.posts) {
    const known = new Map(feed.searches.map((search) => [search.id, search]));
    const found = new Map();
    for (const post of posts) {
        const key = dayKey(post.created_at);
        if (!found.has(key)) found.set(key, new Map());
        const groups = found.get(key);
        for (const item of post.items) {
            const search = known.get(item.search) ?? null;
            const id = search?.id ?? 0;
            if (!groups.has(id)) groups.set(id, { search, items: new Map() });
            if (!groups.get(id).items.has(item.url)) groups.get(id).items.set(item.url, { ...item, post: post.id }); // newest wins
        }
    }
    return [...found].map(([key, groups]) => ({
        key,
        groups: [...groups.values()].sort((a, b) => rank(a.search) - rank(b.search) || (a.search?.id ?? 0) - (b.search?.id ?? 0)),
    }));
}

function specs(search) {
    const list = make('ul', '', 'specs');
    if (search.paused) list.append(make('li', 'Paused', 'held'));
    if (search.weekly && !search.paused) list.append(make('li', 'Weekly, Sundays', 'held'));
    if (search.mine) list.append(make('li', 'Yours', 'mine'));
    if (search.owner && !search.mine) list.append(make('li', search.owner));
    if (search.size) list.append(make('li', `Size ${search.size}`));
    if (search.length) list.append(make('li', `${measure(search) === 'inseam' ? 'Inseam' : 'Length'} ${search.length}`));
    if (search.max_price != null) list.append(make('li', `Under ${money(search.max_price)}`));
    return list;
}

function canEdit(search) {
    return Boolean(search) && (search.mine || Boolean(feed.me?.admin));
}

function actions(search) {
    const tools = [];
    if (canEdit(search)) {
        tools.push(button('Edit', 'quiet', () => openEditor(search)));
        tools.push(button(search.paused ? 'Resume' : 'Pause', 'quiet', () => pause(search)));
        tools.push(button(search.weekly ? 'Hunt daily' : 'Hunt weekly', 'quiet', () => cadence(search)));
    }
    if (search.open && !feed.searches.some((other) => other.mine && other.query === search.query)) tools.push(button('Save to mine', 'quiet', () => save(search)));
    return tools;
}

function rack({ search, items }) {
    const section = make('div', '', 'rack');
    section.dataset.search = search ? String(search.id) : 'none';
    section.dataset.mine = search?.mine ? '1' : '';

    const head = make('div', '', 'rack-head');
    head.append(make('h3', search ? search.query : 'Unsorted finds'));
    if (search) head.append(...actions(search));
    section.append(head);
    if (search) {
        const list = specs(search);
        if (list.childNodes.length) section.append(list);
    }
    const grid = make('ul', '', 'grid');
    grid.append(...[...items.values()].map((item) => card(item, search)));
    section.append(grid);
    return section;
}

function shows(node) {
    if (focus === null) return true;
    if (focus === 'mine') return node.dataset.mine === '1';
    return node.dataset.search === String(focus);
}

function title(groups) {
    const finds = groups.reduce((sum, group) => sum + group.items.size, 0);
    return `${count(finds, 'find')} in ${count(groups.length, 'search')}`;
}

function day({ key, groups }) {
    const section = make('section', '', 'day');
    section.id = `day-${key}`;
    const head = make('div', '', 'day-head');
    head.append(make('h2', dayName(key)), make('span', title(groups)));
    section.append(head);
    fill(section, groups);
    section.groups = groups;
    return section;
}

function later(key) {
    const older = make('details', '', 'day');
    older.id = `day-${key}`;
    const summary = make('summary', `${dayName(key)} `);
    const state = make('span', 'open to load');
    summary.append(state);
    older.append(summary);
    older.groups = null;
    older.addEventListener('toggle', async () => {
        if (!older.open || older.groups) return;
        state.textContent = 'loading...';
        const body = await send('GET', `/api/dogshop?day=${key}${getToken() ? '&me=1' : ''}`);
        if (!body.ok) {
            state.textContent = 'could not load, close and open again';
            return;
        }
        older.groups = days(body.posts)[0]?.groups ?? [];
        state.textContent = title(older.groups);
        fill(older, older.groups);
        applyFilter();
    });
    return older;
}

function applyFilter() {
    let shown = 0;
    for (const section of racks.children) {
        let any = !section.groups; // not loaded yet
        for (const node of section.querySelectorAll('.rack')) {
            node.hidden = !shows(node);
            if (!node.hidden) any = true;
        }
        for (const box of section.querySelectorAll('details.others')) {
            const visible = [...box.querySelectorAll('.rack')].some((node) => !node.hidden);
            box.hidden = !visible;
            if (visible && focus !== null) box.open = true;
        }
        section.hidden = !any;
        if (any && section.groups) shown += 1;
    }
    const waiting = focus !== null && !picked.has(focus); // older days pending
    notice.hidden = shown > 0 && !waiting;
    if (waiting) notice.textContent = failed.has(focus) ? 'Could not load the older days. These are the last few days only.' : 'Loading the older days...';
    else if (focus !== null) notice.textContent = 'No finds here in about the last month. Check back after the next hunt.';
    else notice.textContent = !racks.children.length ? 'Nothing posted yet.' : 'Nothing in the last few days. Open an older day below.';
    drawSide();
}

async function reach(key) {
    if (key === null || picked.has(key)) return;
    failed.delete(key);
    const body = await send('GET', `/api/dogshop?only=${key}${getToken() ? '&me=1' : ''}`);
    if (body.ok && body.posts) picked.set(key, body.posts);
    else failed.add(key);
    if (focus !== key) return; // moved on
    if (picked.has(key)) draw();
    else applyFilter();
}

function choose(next) {
    focus = next;
    draw();
    racks.scrollIntoView({ block: 'start' });
    reach(next);
}

function jump(key) {
    if (!$(`day-${key}`) && focus !== null) { focus = null; draw(); } // none that day
    const section = $(`day-${key}`);
    if (!section) return;
    if (section.tagName === 'DETAILS') section.open = true;
    section.scrollIntoView({ block: 'start' });
}

function short(day) {
    const [year, month, date] = day.split('-').map(Number);
    return new Date(year, month - 1, date).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
}

function entry(label, note, current, press) {
    const item = make('li');
    const node = button(label, '', press);
    node.setAttribute('aria-current', String(current));
    if (note) node.append(make('span', note, 'dim'));
    item.append(node);
    return item;
}

function searchGroups() {
    const views = [[null, 'All searches', '']];
    if (feed.searches.some((search) => search.mine)) views.push(['mine', 'Your searches', '']);
    const sorted = [...feed.searches].sort((a, b) => rank(a) - rank(b) || a.id - b.id);
    const label = (search) => [search.id, search.query, search.paused ? 'paused' : search.weekly ? 'weekly' : search.mine ? 'yours' : ''];
    return {
        views,
        ours: sorted.filter((search) => !theirs(search)).map(label),
        others: sorted.filter(theirs).map(label),
    };
}

function options(rows) {
    return rows.map(([id, label, note]) => {
        const option = make('option', note ? `${label} (${note})` : label);
        option.value = id === null ? '' : String(id);
        option.selected = focus === id;
        return option;
    });
}

function drawSide() {
    const keys = feed.days.map((entry) => entry.day);
    $('side').hidden = !keys.length;
    $('pick').hidden = !keys.length;
    const listed = allDays ? keys : keys.slice(0, SIDE_DAYS);
    const days = listed.map((key) => entry(short(key), '', false, () => jump(key)));
    if (keys.length > SIDE_DAYS) days.push(entry(allDays ? 'Fewer days' : `Older days (${keys.length - SIDE_DAYS})`, '', false, () => { allDays = !allDays; drawSide(); }));
    $('day-list').replaceChildren(...days);

    const { views, ours, others } = searchGroups();
    const row = ([id, label, note]) => entry(label, note, focus === id, () => choose(id));
    $('view-list').replaceChildren(...views.map(row));
    $('search-list').replaceChildren(...ours.map(row));
    $('others-title').hidden = !others.length;
    $('others-list').replaceChildren(...others.map(row));

    const pickSearch = $('pick-search');
    const group = (text, rows) => {
        const box = make('optgroup');
        box.label = text;
        box.append(...options(rows));
        return box;
    };
    pickSearch.replaceChildren(...options(views), ...(ours.length ? [group('Searches', ours)] : []), ...(others.length ? [group("Other people's searches", others)] : []));
    const pickDay = $('pick-day');
    const first = make('option', 'Jump to a day');
    first.value = '';
    pickDay.replaceChildren(first, ...keys.map((key) => {
        const option = make('option', short(key));
        option.value = key;
        return option;
    }));
}

function drawLog() {
    const noted = feed.posts.filter((post) => post.note);
    const half = (stamp) => (new Date(stamp).getHours() < 12 ? 'morning' : 'afternoon');
    $('log').hidden = !noted.length;
    $('log-list').replaceChildren(...noted.flatMap((post) => [make('dt', `${dayName(dayKey(post.created_at))}, ${half(post.created_at)}`), make('dd', post.note)]));
}

function mineRow(search) {
    const item = make('li');
    item.append(make('span', search.paused ? `${search.query} (paused)` : search.weekly ? `${search.query} (weekly)` : search.query));
    item.append(button('Show', 'quiet', () => choose(search.id)), button('Edit', 'quiet', () => openEditor(search)), button(search.paused ? 'Resume' : 'Pause', 'quiet', () => pause(search)), button(search.weekly ? 'Daily' : 'Weekly', 'quiet', () => cadence(search)));
    return item;
}

function drawCard() {
    const user = getUser();
    const mine = feed.searches.filter((search) => search.mine);
    $('out').hidden = Boolean(user);
    $('out-pitch').hidden = !enabled;
    $('in').hidden = !user;
    $('used').textContent = feed.me?.admin ? 'Only you and the site admins see these.' : `${mine.length} of ${feed.me?.limit ?? 5} used. Only you and the site admins see these.`;
    $('mine-list').replaceChildren(...mine.map(mineRow));
}

function draw() {
    if (focus !== null && focus !== 'mine' && !feed.searches.some((search) => search.id === focus)) focus = null;
    const whole = focus !== null && picked.has(focus); // every day
    const loaded = days(whole ? picked.get(focus) : feed.posts);
    const have = new Set(loaded.map((entry) => entry.key));
    racks.replaceChildren(...loaded.map(day), ...(whole ? [] : feed.days.filter((entry) => !have.has(entry.day) && !entry.loaded).map((entry) => later(entry.day))));
    drawLog();
    drawCard();
    applyFilter();
}

function signed(extra = {}) {
    const token = getToken();
    return token ? { ...extra, authorization: `Bearer ${token}` } : extra;
}

async function send(method, path, body) {
    try {
        const response = await fetch(path, { method, headers: signed(body ? { 'content-type': 'application/json' } : {}), body: body ? JSON.stringify(body) : undefined });
        return await response.json();
    } catch {
        return { ok: false, error: 'Could not reach the site. Check your connection and try again.' };
    }
}

async function load() {
    const body = await send('GET', getToken() ? '/api/dogshop?me=1' : '/api/dogshop');
    if (!body.ok || !body.posts) {
        notice.hidden = false;
        notice.textContent = 'Could not load. Refresh to try again.';
        return;
    }
    feed = { posts: body.posts, days: body.days ?? [], searches: body.searches ?? [], me: body.me ?? null };
    picked = new Map();
    draw();
    reach(focus);
}

function openEditor(search) {
    editing = search ?? null;
    edit.reset();
    $('edit-title').textContent = search ? 'Edit search' : 'New search';
    $('edit-hint').textContent = search || feed.me?.primary ? 'The next hunt picks this up, at 8:20 AM or 3:00 PM Central.' : 'The next hunt picks this up, at 8:20 AM or 3:00 PM Central. A new search is announced in our Discord with your first name, the item, size and price.';
    $('edit-note').textContent = '';
    edit.elements.query.value = search?.query ?? '';
    edit.elements.size.value = search?.size ?? '';
    $('edit-length').value = search?.length ?? '';
    edit.elements.max_price.value = search?.max_price ?? '';
    edit.elements.notes.value = search?.notes ?? '';
    $('edit-open-row').hidden = !feed.me?.admin || Boolean(search);
    $('edit-delete').hidden = !search;
    $('edit-delete').textContent = 'Delete search';
    editor.showModal();
}

async function finish(result, done) {
    if (!result.ok) {
        $('edit-note').textContent = result.error || 'Could not save that. Try again.';
        return;
    }
    editor.close();
    await load();
    notice.hidden = false;
    notice.textContent = done;
}

async function pause(search) {
    const body = await send('PUT', '/api/dogshop?pause=1', { id: search.id, paused: !search.paused });
    if (!body.ok) {
        notice.hidden = false;
        notice.textContent = body.error || 'Could not change that. Try again.';
        return;
    }
    await load();
    notice.hidden = false;
    notice.textContent = body.paused ? `Paused. The hunt skips "${search.query}" until you resume it.` : `Resumed. ${NEXT}`;
}

async function cadence(search) {
    const body = await send('PUT', '/api/dogshop?weekly=1', { id: search.id, weekly: !search.weekly });
    if (!body.ok) {
        notice.hidden = false;
        notice.textContent = body.error || 'Could not change that. Try again.';
        return;
    }
    await load();
    notice.hidden = false;
    notice.textContent = body.weekly ? `"${search.query}" is now hunted once a week, on Sunday mornings.` : `"${search.query}" is hunted twice a day again.`;
}

async function save(search) {
    if (!getUser()) {
        if (enabled) signIn(`${location.origin}${HOME}`);
        return;
    }
    const body = await send('POST', '/api/dogshop?admin=1', { move: 'copy', id: search.id });
    if (!body.ok) {
        notice.hidden = false;
        notice.textContent = body.error || 'Could not save that. Try again.';
        return;
    }
    await load();
    notice.hidden = false;
    notice.textContent = body.done ? 'Saved to your searches. Use Edit to set your own size and price.' : 'That one is already in your searches.';
}

edit.addEventListener('submit', async (event) => {
    event.preventDefault();
    const fields = edit.elements;
    const body = { query: fields.query.value, size: fields.size.value, length: $('edit-length').value, max_price: fields.max_price.value, notes: fields.notes.value };
    if (!editing && fields.open.checked) body.open = true;
    if (editing) body.id = editing.id;
    $('edit-note').textContent = 'Saving...';
    await finish(await send(editing ? 'PUT' : 'POST', '/api/dogshop?searches=1', body), `Saved. ${NEXT}`);
});

$('edit-cancel').addEventListener('click', () => editor.close());
$('edit-delete').addEventListener('click', async () => {
    const press = $('edit-delete');
    if (press.textContent !== 'Confirm delete') { press.textContent = 'Confirm delete'; return; } // second press
    await finish(await send('DELETE', `/api/dogshop?searches=1&id=${editing.id}`), 'Deleted. Its finds are gone from the page.');
});

$('pick-search').addEventListener('change', (event) => {
    const value = event.target.value;
    choose(value === '' ? null : value === 'mine' ? 'mine' : Number(value));
});
$('pick-day').addEventListener('change', (event) => {
    if (event.target.value) jump(event.target.value);
    event.target.value = '';
});
$('new-search').addEventListener('click', () => openEditor());
$('sign-in').addEventListener('click', () => signIn(`${location.origin}${HOME}`));
$('sign-out').addEventListener('click', async () => { await signOut(); await load(); });

ask.addEventListener('submit', async (event) => {
    event.preventDefault();
    const press = ask.querySelector('button');
    const note = $('ask-note');
    press.disabled = true;
    note.textContent = 'Sending...';
    const body = await send('POST', '/api/dogshop?requests=1', { text: ask.elements.text.value, company_url: ask.elements.company_url.value });
    if (body.ok) ask.reset();
    note.textContent = body.ok ? 'Sent. It joins the next hunt.' : body.error || 'Could not send that. Try again.';
    press.disabled = false;
});

function guest() {
    try { return sessionStorage.getItem(GUEST) === '1'; } catch { return false; }
}

async function start() {
    if (GATED) { $('gate').hidden = true; $('app').hidden = false; }
    await load();
    const asked = new URLSearchParams(location.search);
    const wanted = feed.searches.find((search) => String(search.id) === asked.get('edit'));
    if (wanted && (wanted.mine || feed.me?.admin)) openEditor(wanted);
    else if (asked.has('new') && getUser()) openEditor();
}

await init().catch(() => null);
if (GATED && enabled && !getUser() && !guest()) {
    $('app').hidden = true;
    $('gate').hidden = false;
    $('gate-in').addEventListener('click', () => signIn(`${location.origin}${HOME}`));
    $('gate-guest').addEventListener('click', () => {
        try { sessionStorage.setItem(GUEST, '1'); } catch {}
        start();
    });
} else {
    await start();
}
