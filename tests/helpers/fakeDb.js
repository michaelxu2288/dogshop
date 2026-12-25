import { randomUUID } from 'node:crypto';

const DEFAULTS = {
    alerts: () => ({ sent_at: new Date().toISOString() }),
    dogshop_posts: () => ({ id: randomUUID(), created_at: new Date().toISOString() }),
    dogshop_requests: () => ({ created_at: new Date().toISOString() }),
    dogshop_users: () => ({ admin: false, name: null }),
    dogshop_notes: () => ({ thread: 'board', created_at: new Date().toISOString() }),
    dogshop_searches: () => ({ owner: null, size: null, length: null, max_price: null, notes: null, bucket: null, active: true, created_at: new Date().toISOString(), updated_at: new Date().toISOString() }),
};

export function fakeDb({ tokens = {}, users = {} } = {}) {
    const tables = { alerts: [], dogshop_posts: [], dogshop_requests: [], dogshop_searches: [], dogshop_notes: [], dogshop_users: [] };
    const uploads = [];
    const failing = new Set();
    let serial = 0;

    function run(state) {
        if (failing.has(`${state.action}:${state.table}`)) return { data: null, count: null, error: { message: 'forced' } };
        const rows = tables[state.table];
        const match = (row) => state.filters.every((filter) => filter(row));

        if (state.action === 'insert') {
            const row = { ...DEFAULTS[state.table](), ...state.payload };
            if (['dogshop_requests', 'dogshop_searches', 'dogshop_notes'].includes(state.table)) row.id = ++serial;
            rows.push(row);
            return { data: state.single ? row : [row], error: null };
        }
        if (state.action === 'upsert') {
            const existing = rows.find((row) => (state.table === 'alerts' ? row.key === state.payload.key : row.id === state.payload.id));
            if (existing) Object.assign(existing, state.payload);
            else rows.push({ ...DEFAULTS[state.table](), ...state.payload });
            return { data: null, error: null };
        }
        if (state.action === 'delete') {
            tables[state.table] = rows.filter((row) => !match(row));
            return { data: null, error: null };
        }
        if (state.action === 'update') {
            for (const row of rows.filter(match)) Object.assign(row, state.payload);
            return { data: null, error: null };
        }

        let found = rows.filter(match);
        const total = found.length;
        if (state.order) {
            const { column, ascending } = state.order;
            found = [...found].sort((a, b) => (a[column] < b[column] ? -1 : a[column] > b[column] ? 1 : 0) * (ascending ? 1 : -1));
        }
        found = found.slice(state.from, state.to + 1);
        return { data: state.head ? null : found, count: state.count ? total : null, error: null };
    }

    function from(table) {
        const state = { table, action: 'select', filters: [], payload: null, head: false, count: false, order: null, from: 0, to: Infinity, single: false };
        const api = {
            select(_columns, options = {}) { state.head = Boolean(options.head); state.count = Boolean(options.count); return api; },
            insert(payload) { state.action = 'insert'; state.payload = payload; return api; },
            upsert(payload) { state.action = 'upsert'; state.payload = payload; return api; },
            update(payload) { state.action = 'update'; state.payload = payload; return api; },
            delete() { state.action = 'delete'; return api; },
            eq(column, value) { state.filters.push((row) => row[column] === value); return api; },
            in(column, values) { state.filters.push((row) => values.includes(row[column])); return api; },
            gte(column, value) { state.filters.push((row) => row[column] >= value); return api; },
            is(column, value) { state.filters.push((row) => (row[column] ?? null) === value); return api; },
            not(column, _operator, value) { state.filters.push((row) => (row[column] ?? null) !== value); return api; },
            order(column, { ascending = true } = {}) { state.order = { column, ascending }; return api; },
            range(start, end) { state.from = start; state.to = end; return api; },
            limit(size) { state.to = state.from + size - 1; return api; },
            single() { state.single = true; return api; },
            then(resolve, reject) { return Promise.resolve().then(() => run(state)).then(resolve, reject); },
        };
        return api;
    }

    return {
        tables,
        uploads,
        from,
        storage: {
            from(bucket) {
                return {
                    async upload(path, bytes, options = {}) {
                        if (failing.has('upload:storage')) return { data: null, error: { message: 'forced' } };
                        uploads.push({ bucket, path, size: bytes.length, options });
                        return { data: { path }, error: null };
                    },
                    async list(prefix = '') {
                        const mine = uploads.filter((u) => u.bucket === bucket);
                        if (!prefix) return { data: [...new Set(mine.map((u) => u.path.split('/')[0]))].map((name) => ({ name, id: null })), error: null };
                        return { data: mine.filter((u) => u.path.startsWith(`${prefix}/`)).map((u) => ({ name: u.path.slice(prefix.length + 1), id: u.path })), error: null };
                    },
                    async remove(paths) {
                        for (const path of paths) { const at = uploads.findIndex((u) => u.path === path); if (at >= 0) uploads.splice(at, 1); }
                        return { data: paths.map((path) => ({ name: path })), error: null };
                    },
                };
            },
        },
        fail(action, table) { failing.add(`${action}:${table}`); },
        auth: {
            async getUser(token) {
                const user = tokens[token];
                return user ? { data: { user }, error: null } : { data: { user: null }, error: { message: 'bad token' } };
            },
            admin: {
                async getUserById(id) {
                    return { data: { user: users[id] ?? null }, error: null };
                },
                async listUsers({ page = 1, perPage = 50 } = {}) {
                    if (failing.has('listUsers:auth')) return { data: { users: [] }, error: { message: 'forced' } };
                    const list = Object.values(users);
                    return { data: { users: list.slice((page - 1) * perPage, page * perPage) }, error: null };
                },
            },
        },
    };
}

const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

export function post(path, body, headers = {}) {
    return new Request(`https://dogshop.example${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', host: 'dogshop.example', origin: 'https://dogshop.example', 'user-agent': BROWSER, ...headers },
        body: typeof body === 'string' ? body : JSON.stringify(body),
    });
}

export function get(path, headers = {}) {
    return new Request(`https://dogshop.example${path}`, { headers: { host: 'dogshop.example', ...headers } });
}
