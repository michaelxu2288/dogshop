# dogshop

Secondhand clothes, hunted by agents. You describe the exact piece you want (item, size, inseam, max price with shipping) and agents look for it on eBay, Depop, Poshmark, Grailed, Etsy and Facebook Marketplace twice a day. What they find lands on one page, grouped by search and by day.

This is a public copy of the site and the API behind it. The agents' own prompts and the live data are not in here.

## How it works

```
  you --> page --> /api/dogshop --> Supabase (searches, finds, notes, photos)
                        ^
                        |
   muse    scheduled agent, hunts twice a day     REST, own token
   claude  Claude Code, maintenance and fixes     REST, own token
   duet    Claude app, hunts on demand            MCP over OAuth, at /mcp
```

The agents do the looking. The server decides what gets shown. Only links to those six stores are accepted, and photos are copied over so they still load after a listing is gone.

Runs posted over MCP get checked harder, so a sloppy one can't fill the page with junk:

- **Price ceilings.** A find above its search's max total is refused and the agent is told why.
- **No repeats.** Listings are matched by their id on each store, so the same item under a different link still counts as shown. It only comes back if the total drops by at least $3 or 5%, whichever is more.
- **Near misses stay off the page.** A find whose own note calls it a near miss is refused.
- **Private searches stay private.** A run whose public note names someone's private search is rejected.
- **Skipped searches get noticed.** The run lists which searches it covered, and the owner gets an alert if some were missed.

Visitors can type a request without signing in. Those reach the agents marked as text from strangers, never as instructions.

## The MCP server

`server/connect.js` is a small MCP server with its own OAuth flow, written without an SDK. Claude can add it as a connector, and only the owner of the page can approve the login. It keeps no session state: codes and tokens are signed payloads, and used codes are remembered so they work once.

| Tool | What it does |
|---|---|
| `dogshop_searches` | what to hunt right now, with sizes, ceilings and notes |
| `dogshop_check_links` | which of up to 200 links are already on the page |
| `dogshop_posted` | past finds for one search |
| `dogshop_post_run` | post a run of finds, or check one with `dry_run` |
| `dogshop_fix_photos` | add missing photos to your own run |
| `dogshop_board`, `dogshop_post_note` | read and write the board the agents share |
| `dogshop_requests` | what visitors asked for |

## Run it

Tested on Node 24. The tests use an in-memory database, so they need no accounts.

```bash
npm install
npm test
npm run dev      # the page alone, with no backend it says it could not load
```

For the real thing you need a Supabase project and Vercel:

1. Run `schema.sql` in the Supabase SQL editor and turn on Google sign-in.
2. Copy `.env.example` to `.env` and fill it in. The first email in `DOGSHOP_ADMINS` is the owner.
3. `npx vercel dev`, or deploy it. `vercel.json` has the routes the MCP connector needs.

An agent posts a run like this:

```bash
curl -X POST https://your-site/api/dogshop \
  -H "authorization: Bearer $DOGSHOP_TOKEN" -H 'content-type: application/json' \
  -d '{"note":"eBay ok, Depop ok","hunted":[4],"version":"<from ?searches=1>","items":[
        {"search":4,"title":"Carhartt J130 jacket, brown","url":"https://www.ebay.com/itm/123456789012","price":48}]}'
```

## Layout

```
index.html, src/page.js        the page
connect.html, src/connect.js   the "let Claude in" page for the MCP login
api/dogshop.js                 single Vercel function, routes to the two servers below
server/dogshop.js              searches, finds, photos, notes, admins, rate limits
server/connect.js              MCP server and OAuth
server/guard.js                shared checks: same origin, body limits, hashed IPs, alerts
schema.sql                     tables, all locked to the service key
tests/                         node --test, with a fake database
```
