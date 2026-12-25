import { createClient } from '@supabase/supabase-js';

const URL = import.meta.env.VITE_SUPABASE_URL;
const ANON = import.meta.env.VITE_SUPABASE_ANON_KEY;

export const enabled = Boolean(URL && ANON);

const supabase = enabled ? createClient(URL, ANON) : null;

let session = null;

export function getUser() {
    return session?.user ?? null;
}

export function getToken() {
    return session?.access_token ?? null;
}

export async function init() {
    if (!enabled) return null;
    const { data } = await supabase.auth.getSession();
    session = data.session;
    supabase.auth.onAuthStateChange((_event, next) => {
        session = next;
    });
    return session;
}

export async function signIn(back = location.origin) {
    if (!enabled) return;
    await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo: back },
    });
}

export async function signOut() {
    if (!enabled) return;
    await supabase.auth.signOut();
    session = null;
}
