import { createHash } from 'node:crypto';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isUuid(value) {
    return typeof value === 'string' && UUID.test(value);
}

export function fail(message, status = 400) {
    return Response.json({ ok: false, error: message }, { status });
}

export function sameOrigin(request) {
    const origin = request.headers.get('origin');
    if (!origin) return true;
    const host = request.headers.get('x-forwarded-host') || request.headers.get('host');
    try {
        return new URL(origin).host === host;
    } catch {
        return false;
    }
}

export async function readJson(request, limit = 4000) {
    try {
        const text = await request.text();
        if (text.length > limit) return null;
        const body = JSON.parse(text);
        return body && typeof body === 'object' && !Array.isArray(body) ? body : null;
    } catch {
        return null;
    }
}

export async function userFrom(db, request) {
    const token = (request.headers.get('authorization') || '').replace(/^Bearer /, '');
    if (!token) return null;
    const { data, error } = await db.auth.getUser(token);
    if (error) return null;
    return data?.user ?? null;
}

export function dayAgo() {
    return new Date(Date.now() - 86400000).toISOString();
}

export function ipHash(request, secret = process.env.IP_SALT) {
    const ip = (request.headers.get('x-real-ip') || request.headers.get('x-forwarded-for') || '').split(',')[0].trim();
    if (!ip) return null;
    return createHash('sha256').update(`${secret || ''}:${ip}`).digest('hex').slice(0, 32);
}

export async function countSince(db, table, column, value) {
    const { count, error } = await db.from(table).select('id', { count: 'exact', head: true }).eq(column, value).gte('created_at', dayAgo());
    return error ? null : count;
}

export async function alert(db, key, text, env = process.env) {
    if (!env.ALERT_WEBHOOK) return false;
    const hourAgo = new Date(Date.now() - 3600000).toISOString();
    const recent = await db.from('alerts').select('key').eq('key', key).gte('sent_at', hourAgo);
    if (recent.error || recent.data.length) return false; // once an hour
    await db.from('alerts').upsert({ key, sent_at: new Date().toISOString() });
    try {
        const response = await fetch(env.ALERT_WEBHOOK, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ content: `dogshop: ${text}`.slice(0, 1900) }),
        });
        return response.ok;
    } catch {
        return false;
    }
}
