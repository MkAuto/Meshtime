# Meshtime

A small self-hosted web app for a group of friends:

- **Calendar**: click a day to say you're free (hold it on a phone, or double-click it, for just the morning, afternoon or evening). Everyone's free days are overlaid, and the group can add events: all day or with times, over one day or several, in a color of their choice, with a location (linked to Google Maps). An event can repeat as in Google Calendar: daily, weekly, every 2 weeks, monthly (on the day, or on the second Tuesday), yearly, every weekday, or on a custom rule (every 1 to 99 days, weeks, months or years, on the weekdays you pick), for good, until a date or a number of times. Editing or deleting one asks whether it is for this event, this and following events, or all events; a monthly one on the 31st skips the months without one, as calendar apps do. Times follow your device's 12 h / 24 h clock.
- **Groups**: create one and invite members: anyone you already see from a list, anyone else with a group link: single use for 7 days, or, from the group's owner or an admin, for anyone until a date or until turned off. Following it joins the group (it makes an account only while new-account links are allowed, or when an admin made it). Turning new-account links off for members deletes the group links members made; while groups are off, no group link works. Members see the free days and events of the people they share a group with, and nobody else's: events and polls are shared with the groups you pick (in one group, it is picked for you; in none, your events are yours alone and polls wait until you join one), a poll names only the voters you could see on the calendar and counts the others, and the calendar can show one group at a time (*Make default* opens it there). A private event takes up its groups' members: wherever it is not shown (another group, or another group's view) they are free only around it, by each member's Calendar Integration [Rules](#calendar-integration) (busy threshold, ignored words; a start time with no end takes its whole morning, afternoon or evening). An admin can turn groups off: everyone and everything is then shown to everyone, and nothing is lost when they are turned back on (what was made meanwhile goes to its creator's groups).
- **Polls**: propose a few dates, or a few activities, and everyone answers yes / maybe / no; *Let everyone add choices* lets the others propose more while it is open. In a date poll your answers start from your free days (dashed until you save): *yes* when you are free all day, *maybe* for part of it, *no* when you set the day to nothing or your Calendar Integration found it taken; a day nothing is known about stays unanswered. A poll can have a deadline, its last day for answers (set when creating it, changed or removed by its creator or an admin): it closes the day after. **Polls (2)** in the menu counts the open polls still waiting for your answers, marked *to answer* in the list. When everyone has answered (or the creator closes it), the best date is shown with an **Add to calendar** button, and the best activity with **Plan dates for…**: a new date poll for it, which closes the activity poll.
- **Birthdays**: give yours in Profile and it shows every year on the calendar of everyone in your groups (everyone's while groups are off; each member can hide them in Settings).
- **Passkeys**: add one in Profile and log in with a fingerprint, face or device PIN instead of a password.
- **Calendar feeds**: each member gets private ICS links to subscribe from Google Calendar, Apple Calendar or Outlook. No OAuth, no API keys.
- **Calendar Integration**: connect the secret iCal link of your own Google, Outlook or iCloud calendar and your free days fill themselves in ([below](#calendar-integration)).
- **English and French**: the language icon at the end of the menu (top right when logged out) switches it. Until you pick one, the app follows your browser's language ([below](#languages)).

Two npm dependencies: [`mustache`](https://github.com/janl/mustache.js) for the HTML templates in `src/templates/`, and [`node-ical`](https://github.com/jens-maus/node-ical) to read the calendars connected in Calendar Integration, repeating events included. Everything else is Node built-ins (`node:http`, `node:sqlite`, `node:crypto`), passkeys included.

## Run locally

```sh
node --version   # >= 24
npm install      # once, and again after pulling a change to package.json
npm start        # http://localhost:3000, database in ./data/app.db
```

On first start the console prints a one-time **admin invite link**. Open it, pick a name and password. Then go to **Administration → Create invite link** to invite friends (links last 7 days, single use). The Administration page is only shown to admins: members, invite links, *Options* (groups on / off, members may create invite links) and the logs to download. Profile holds your name, birthday, color, password and passkeys; Settings holds display preferences (*Customisation*), Calendar Integration, calendar feeds, and invite links while an admin allows members to create them.

```sh
npm test         # date and event validation, poll ranking, ICS output, passkey verification, Calendar Integration, groups, logs, page rendering, translations
```

## Deploy with Docker + HTTPS

Requires a domain pointing at the server and ports 80/443 open. Caddy obtains the TLS certificate automatically.

```sh
echo "DOMAIN=cal.example.com" > .env
docker compose up -d --build
docker compose logs app     # shows the first admin invite link
```

The SQLite database lives in the `data` volume, next to `meshtime.log` and `errors.log` (both downloadable from Administration). Back the database up with:

```sh
docker compose exec app node -e "new (require('node:sqlite').DatabaseSync)('/data/app.db').exec(\"VACUUM INTO '/data/backup.db'\")"
docker compose cp app:/data/backup.db ./backup.db
```

Environment variables: `BASE_URL` (public https URL, required behind a proxy), `DB_PATH`, `PORT`, `NODE_ENV=production` (sets the `Secure` cookie flag), `TZ` (the server's time zone, default `UTC`: which date is today, the zone Calendar Integration reads event times in, and the one the logs are written in).

## Subscribing to the feeds

Settings → *Calendar feeds* lists one events feed per group you are in (the events created by that group's members, with a *Copy* button; each group's panel on the **Groups** page shows its own too), and the **Birthdays** feed (your own and your groups' members' birthdays from their Profile, repeating every year). While groups are off, a single **All events** feed takes the place of the group feeds. A repeating event goes out as one event with its repeat rule (and its location), so your calendar app repeats it too; the times you removed go out as exceptions, and the ones you changed on their own as changed times of that event.

| App | How | Refresh |
|---|---|---|
| Google Calendar (web) | Other calendars → **+** → *From URL* → paste the https link | every 12–24 h, cannot be forced |
| Apple Calendar | click the *webcal* link, or File → *New Calendar Subscription* | pick the interval when subscribing |
| Outlook (web) | Add calendar → *Subscribe from web* → paste the https link | every few hours |

Anyone with the link can read the feed. **Rotate all feed links** in Settings invalidates every one of your feed links at once (you then re-subscribe). A group's feed also stops working when you leave that group.

## Calendar Integration

Settings → *Calendar Integration* takes the secret iCal link of your own calendars (Google: Settings → your calendar → *Integrate calendar* → *Secret address in iCal format*; Outlook: *Publish a calendar* → ICS). Several can be connected. Every hour the server reads them and sets each of the next 30 days (*Fill ahead* in Rules), today included, to the parts no event takes up: morning 6:00–12:00, afternoon 12:00–18:00, evening 18:00–midnight. A part is taken once events cover at least 2 hours of it, added up: 10:00–13:00 leaves the afternoon and evening free, two 1-hour meetings take the morning. A day with no event is free all day, and events shown as *free* in your calendar are ignored. Invitations you decline are not in Google's feed at all, so they never take a part. Days you click on the calendar yourself (and the ones already marked when you connect your first calendar) are never changed, until you pick **Automatic** in that day's menu (hold or double-click it): the calendar decides it again from the next sync, at once for a day inside the filled days. The menu highlights Automatic on the days the calendar decides. Removing your last calendar clears the days it filled in.

Once a calendar is connected, **Rules** (one set per member, for all their calendars) change how the days are worked out; saving them syncs again at once:

- **Fill ahead**: how many days from today the calendar fills: 1, 2 or 3 weeks, or 1, 1.5 or 2 months (30, 45 or 60 days). 1 month by default. Shortening it lets go of the days past it: they are no longer free unless set by hand.
- **A timeframe is busy from**: how much of a part events must fill before it is taken, from *Any event* to *Whole slot (6h)*. 2h by default.
- **Ignore events whose title contains**: comma-separated words, any case, matched anywhere in the title (`gym` also leaves out "Gymnastics"). Outlook links published as *Availability only* have no titles, so this does nothing for them.
- **Always busy**: a weekday × morning / afternoon / evening grid, for work hours a work calendar does not show (it holds meetings, not "at work"). For a day off, click the day on the calendar: days set by hand win.

## AI access

Settings → **AI access** lets an AI assistant (Claude, ChatGPT…) set your free days for you, so a message like *"I'm free Dec 11, 16 and 20–23"* lands on the calendar, and tell you when your friends are free (*"when can the ski group get together in December?"*). Name a token, create it, and give it to the assistant: it is shown once (only its hash is stored). Each token acts as you and can do nothing else with your account; **Turn off** cuts it off at once. It sees other people's free days exactly as your calendar does: only people you share a group with, only free around private events of groups you are not in, and it cannot change them. A password reset turns off every token.

Days set this way count as set by hand: Calendar Integration never overwrites them. An admin's tokens can also name another member, to set their days for them; nobody else's can.

**MCP** (`/mcp`, Streamable HTTP, token in an `Authorization: Bearer` header) gives the assistant five tools:

- `list_people`: who you see, and your groups with who is in each.
- `who_is_free`: day by day, who is free and which parts, for everyone you see, one of your groups or the people you name, and `together`, the parts of the day all of them are free at once (the calendar's green days).
- `list_free_days`, `set_free_days` (whole days, or one or two of morning / afternoon / evening) and `clear_free_days`: your own days, or, for admins, those of the member named in `member`.

- Claude Code: Settings shows the command, `claude mcp add --transport http meshtime https://<your domain>/mcp --header "Authorization: Bearer mt_…"`.
- Clients that only start local servers (Claude Desktop's config file): bridge with `npx mcp-remote https://<your domain>/mcp --header "Authorization: Bearer mt_…"`.
- claude.ai and ChatGPT *connectors* need an OAuth login, which Meshtime does not offer yet.

**Plain JSON**, for scripts or anything without MCP (same header):

| Request | Does |
|---|---|
| `GET /api/me` | who the token acts as, today's date, the time zone |
| `GET /api/free-days?from=2026-12-01&to=2026-12-31[&member=…]` | free days in a range (default: the next 60 days, at most a year) |
| `PUT /api/free-days` `{"dates": ["2026-12-11"], "parts": ["all"], "member": "…"}` | sets those days to those parts (`["am", "eve"]`…); `"parts": []` clears them |
| `GET /api/people` | who you see, and your groups |
| `GET /api/who-is-free?from=…&to=…[&group=…\|&people=Ana&people=Bob]` | who is free day by day, and when together |

Every change is in `meshtime.log`, with the token's owner and the days.

## Languages

The language icon at the end of the menu (top right of the login page) lists every language in its own name. A pick is saved on your account, and in a cookie so the login page keeps it after you log out. Until you pick one, pages follow your browser's language, and English when it speaks none of ours. A new account starts in the language its invite page was shown in.

Month and weekday names come from Node's `Intl`, in each language's locale (`29 Sep 2026`, `29 sept. 2026`); the date format picked in *Customisation* keeps its order in every language. Calendar feeds are read by your calendar app, not your browser, so they use the language saved on your account (English if you never picked one). The logs stay in English.

### Adding a language

1. Copy `src/locales/en.json` to `src/locales/<code>.json` (`es.json`) and translate every value. Keep the keys, and keep each `{{name}}` placeholder as it is; a few texts hold a link or `<b>`, keep those tags too.
2. Add one line to `LANGUAGES` in `src/lib.js`: its code, its name in itself, and the `Intl` locale for its month and weekday names, e.g. `{ code: 'es', name: 'Español', intl: 'es' }`.
3. `npm test`: it fails on a missing or extra key, or a placeholder that does not match English's.

A text missing from a language falls back to English, so a page never shows a raw key.

## Forgot password

An admin opens **Administration** → Members → *create reset-password link* and sends it to the member. Using it logs out every device and removes the member's passkeys, so anything an intruder left on the account stops working; passkeys are re-added in Profile.

## Removing a member

**Administration** → Members → *remove*. Their sessions, passkeys, votes, free days and feed links stop working at once. Events and polls they created are deleted (handing them to the admin would show them to a wider audience). A group they created passes to its longest-standing remaining member, and a group left empty is deleted.

## Security notes

- Passwords hashed with scrypt; sessions are random 256-bit ids stored hashed; cookies are `HttpOnly`, `SameSite=Lax`, `Secure` in production.
- Passkeys (WebAuthn) are verified in-process against the credential's stored public key: origin, relying-party id and user-presence are all checked, and every challenge is single-use so a captured login cannot be replayed. No attestation is requested or trusted.
- Passkeys are bound to `BASE_URL`. Reaching the app on a LAN IP or a different hostname offers password login only — that origin check is the spec's anti-phishing guarantee and is deliberately strict.
- Every POST must come from the app's own origin (CSRF), bodies are capped at 16 KB, all SQL is parameterized, all output is HTML-escaped.
- Strict `Content-Security-Policy`, `X-Content-Type-Options`, `Referrer-Policy`; HSTS is set by Caddy.
- Login is rate-limited per client address (20 failures per 15 minutes) and per account (10), with a global backstop of 500. Creating an account by invite link has the same limits per client address (20 per 15 minutes) and overall (500), counted apart from login failures. Apart from the login and invite pages, the feed links are the only unauthenticated routes.
- AI access tokens (`mt_` + 256 random bits) are stored as sha256, act as one member, and reach only `/mcp` and `/api/` (free days: their own to change, others' read through the calendar's own visibility rules, `src/audience.js`). Those routes read no cookie, so another site cannot borrow a logged-in browser, and a request with another site's `Origin` is refused.
- Calendar Integration fetches only https links on public addresses: a link or redirect to a loopback, private (LAN), link-local or other reserved address is refused, checked on the address actually connected to, and a redirect must stay on https (5 at most).
- The container runs as the unprivileged `node` user.
