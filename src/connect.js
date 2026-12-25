import { getToken, getUser, init, signIn } from './account.js';


const $ = (id) => document.getElementById(id);
const notice = $('notice');
const asked = Object.fromEntries(new URLSearchParams(location.search));

function say(text) {
    notice.hidden = !text;
    notice.textContent = text;
}

async function start() {
    const found = await fetch(`/api/dogshop?oauth=client&${new URLSearchParams(asked)}`).then((response) => response.json()).catch(() => null);
    if (!found?.ok) {
        say(found?.error || 'Could not reach the site. Go back to Claude and try again.');
        return;
    }
    $('lede').textContent = `${found.name} is asking to work on the dogshop hunt.`;
    $('deny').hidden = false;
    $('deny').addEventListener('click', () => location.assign(found.deny));
    if (!getUser()) {
        say('Sign in as the owner of this page to continue.');
        $('sign-in').hidden = false;
        return;
    }
    $('ask').hidden = false;
    $('allow').hidden = false;
    say('');
}

$('sign-in').addEventListener('click', () => signIn(location.href));

$('allow').addEventListener('click', async () => {
    $('allow').disabled = true;
    say('Connecting...');
    const response = await fetch('/api/dogshop?oauth=approve', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${getToken()}` }, body: JSON.stringify(asked) }).catch(() => null);
    const body = await response?.json().catch(() => null);
    if (body?.ok) {
        location.assign(body.redirect);
        return;
    }
    $('allow').disabled = false;
    say(body?.error || 'Could not connect. Try again.');
});

await init().catch(() => null);
await start();
