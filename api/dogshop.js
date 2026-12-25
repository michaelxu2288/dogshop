import { createClient } from '@supabase/supabase-js';
import { handleConnect, isConnect } from '../server/connect.js';
import { handleDogshop } from '../server/dogshop.js';

let admin;

export default {
    async fetch(request) {
        if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) {
            return Response.json({ ok: false, error: 'off right now' }, { status: 503 });
        }
        admin ??= createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
        if (isConnect(request)) return handleConnect(request, admin); // claude connector
        return handleDogshop(request, admin);
    },
};
