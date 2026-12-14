import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DEFAULT_DATE_FORMAT, DAY_PARTS, SLOTS, DEFAULT_BUSY_MINUTES, DEFAULT_SYNC_DAYS } from './lib.js';

const dbPath = process.env.DB_PATH || './data/app.db';
/** Where everything persistent lives: the DB and meshtime.log. A volume in Docker. */
export const DATA_DIR = dirname(dbPath);
mkdirSync(DATA_DIR, { recursive: true });

export const db = new DatabaseSync(dbPath, { timeout: 5000 });

const sqlList = values => values.map(value => `'${value}'`).join(',');

// Schema. CREATE IF NOT EXISTS, so this runs on every start and is a no-op once created.
// All timestamps are ISO strings (see now() below); all dates are 'YYYY-MM-DD'.
db.exec(`
PRAGMA journal_mode=WAL;
PRAGMA synchronous=NORMAL;
PRAGMA foreign_keys=ON;

-- members. feed_token is the credential in the ICS feed URLs; color indexes the .cN palette.
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  feed_token TEXT NOT NULL UNIQUE,
  is_admin INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  color INTEGER NOT NULL DEFAULT 0,
  week_start INTEGER NOT NULL DEFAULT 0, -- first day of the week in the calendar grid, 0 = Sunday
  date_format TEXT NOT NULL DEFAULT '${DEFAULT_DATE_FORMAT}', -- a DATE_FORMATS key in src/lib.js
  birthday TEXT, -- 'YYYY-MM-DD', NULL = not given
  show_birthdays INTEGER NOT NULL DEFAULT 1, -- 0 hides everyone's birthdays from this member's calendar
  hide_free_border INTEGER NOT NULL DEFAULT 0, -- 1 drops the colored outline on my own free days
  hide_own_initials INTEGER NOT NULL DEFAULT 0, -- 1 leaves my own initials out of the calendar cells
  -- 1: the first and last weeks show the days of the months around (like Google Calendar), 0: blank cells
  continuous_calendar INTEGER NOT NULL DEFAULT 1,
  is_private INTEGER NOT NULL DEFAULT 1, -- unused: was public / private accounts; now only people sharing a group see me
  -- the group the calendar opens on; NULL = everyone I can see. Ignored while I am not in that group.
  default_group_id INTEGER REFERENCES member_groups(id) ON DELETE SET NULL,
  default_custom INTEGER NOT NULL DEFAULT 0, -- 1: it opens on the Custom view instead (default_group_id is NULL)
  -- Calendar Integration rules (src/sync.js): minutes of events that make a slot busy (BUSY_CHOICES in src/lib.js),
  busy_minutes INTEGER NOT NULL DEFAULT ${DEFAULT_BUSY_MINUTES},
  busy_slots TEXT NOT NULL DEFAULT '', -- always busy, "<weekday><slot>" space-separated, 0 = Sunday: '1am 1pm'
  ignore_words TEXT NOT NULL DEFAULT '', -- comma-separated: events whose title contains one are left out
  sync_days INTEGER NOT NULL DEFAULT ${DEFAULT_SYNC_DAYS}, -- days from today it fills (SYNC_DAYS_CHOICES)
  -- the language the app is shown in (LANGUAGES in src/lib.js); NULL = the browser's (pickLanguage)
  language TEXT);

-- single-use links. user_id set => password reset for that user, otherwise a new-account invite.
CREATE TABLE IF NOT EXISTS invites(
  token TEXT PRIMARY KEY,
  created_by INTEGER,
  is_admin INTEGER NOT NULL DEFAULT 0,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  -- a group link (Groups → Invite link): whoever opens it joins this group, logging in or, while new-account links
  -- are allowed (Administration → Options, or its creator is an admin), making an account
  group_id INTEGER REFERENCES member_groups(id) ON DELETE CASCADE,
  -- a group link anyone can follow until it expires (or is turned off), instead of once: used_at stays NULL
  multi_use INTEGER NOT NULL DEFAULT 0);

-- login sessions. id_hash is the sha256 of the cookie value, never the value itself.
CREATE TABLE IF NOT EXISTS sessions(
  id_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL);

-- "I am free that day". One row per user per day; its absence means nothing was said.
-- part: free all day, or only the morning (am) / afternoon (pm) / evening (eve). DAY_PARTS in src/lib.js.
-- part2: a second slot that same day (always after part in DAY_PARTS order), NULL when there is one.
CREATE TABLE IF NOT EXISTS free_days(
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  part TEXT NOT NULL DEFAULT 'all' CHECK(part IN (${sqlList(DAY_PARTS)})),
  part2 TEXT CHECK(part2 IN (${sqlList(SLOTS)})),
  PRIMARY KEY(user_id, date));

-- groups of members: sharing one is what lets a private member's free days be seen.
-- Not called "groups": GROUPS is an SQL keyword (window frames). created_by goes NULL when that account
-- is removed; admins in the group can still manage it.
CREATE TABLE IF NOT EXISTS member_groups(
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  color INTEGER NOT NULL DEFAULT 0); -- a .cN palette index like users.color, picked at random on creation

CREATE TABLE IF NOT EXISTS group_members(
  group_id INTEGER NOT NULL REFERENCES member_groups(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at TEXT NOT NULL,
  PRIMARY KEY(group_id, user_id));

-- pending invitations to join a group: the invited member accepts (becomes a group_members row) or declines.
-- The primary key keeps it to one pending invite per person per group.
CREATE TABLE IF NOT EXISTS group_invites(
  group_id INTEGER NOT NULL REFERENCES member_groups(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  invited_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY(group_id, user_id));

-- the people a member ticked for the calendar's Custom view (calendarGroup in src/routes.js). The member
-- is always in it too, without a row: the list is for the others.
CREATE TABLE IF NOT EXISTS custom_view_members(
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  member_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY(user_id, member_id));

-- polls on dates (the winner becomes an event) or on activities (the winner gets a date poll of its own).
-- chosen is set once the winner is acted on: the date that became an event, or the activity a date poll was made for.
CREATE TABLE IF NOT EXISTS polls(
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  created_by INTEGER NOT NULL REFERENCES users(id),
  chosen TEXT,
  closed_at TEXT,
  created_at TEXT NOT NULL,
  is_private INTEGER NOT NULL DEFAULT 0,
  deadline TEXT, -- the last day it takes answers, 'YYYY-MM-DD'; it closes the day after. NULL = until closed
  kind TEXT NOT NULL DEFAULT 'date' CHECK(kind IN ('date','activity')),
  open_choices INTEGER NOT NULL DEFAULT 0, -- 1: everyone it is for may add choices, not only its creator
  -- a date poll made from an activity poll: that one. UNIQUE (index below), so it gets only one.
  from_poll_id INTEGER REFERENCES polls(id) ON DELETE SET NULL);
-- SQLite cannot put UNIQUE on an ALTER-added column, so the one-date-poll-per-activity-poll rule is an index.
CREATE UNIQUE INDEX IF NOT EXISTS polls_from_poll ON polls(from_poll_id);

-- the groups a private poll is shared with (none for a public poll). Groups its creator is in.
CREATE TABLE IF NOT EXISTS poll_groups(
  poll_id INTEGER NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
  group_id INTEGER NOT NULL REFERENCES member_groups(id) ON DELETE CASCADE,
  PRIMARY KEY(poll_id, group_id));

-- what a poll asks about: a date ('YYYY-MM-DD') in a date poll, an activity's name in an activity poll.
CREATE TABLE IF NOT EXISTS poll_choices(
  poll_id INTEGER NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
  choice TEXT NOT NULL,
  PRIMARY KEY(poll_id, choice));

CREATE TABLE IF NOT EXISTS poll_votes(
  poll_id INTEGER NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
  choice TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  answer TEXT NOT NULL CHECK(answer IN ('yes','maybe','no')),
  PRIMARY KEY(poll_id, choice, user_id));

-- group events. poll_id is UNIQUE, so confirming a poll twice cannot create two events.
-- date..end_date is inclusive (equal for a one-day event). No start_time means all day. Times are 'HH:MM'.
CREATE TABLE IF NOT EXISTS events(
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  date TEXT NOT NULL,
  end_date TEXT,
  start_time TEXT,
  end_time TEXT,
  color INTEGER, -- bar color, a .cN palette index like users.color; NULL = the default event look
  created_by INTEGER NOT NULL REFERENCES users(id),
  poll_id INTEGER UNIQUE REFERENCES polls(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  -- 0: public, 1: private
  is_private INTEGER NOT NULL DEFAULT 0,
  location TEXT, -- where, as typed; NULL = not given
  rrule TEXT); -- how it comes back, an RFC 5545 RRULE (src/lib.js, "repeating events"); NULL = it does not

-- the groups a private event is shared with (none for a public event). Groups its creator is in.
CREATE TABLE IF NOT EXISTS event_groups(
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  group_id INTEGER NOT NULL REFERENCES member_groups(id) ON DELETE CASCADE,
  PRIMARY KEY(event_id, group_id));

-- the times of a repeating event changed or skipped on their own, by the date its rule gives them (on_date).
-- changes: JSON of the fields that time has its own (title, date, end_date, start_time, end_time, location,
-- color; a null value is one emptied); NULL = skipped. Who sees it stays the event's.
CREATE TABLE IF NOT EXISTS event_changes(
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  on_date TEXT NOT NULL,
  changes TEXT,
  PRIMARY KEY(event_id, on_date));

-- passkeys. public_key is SPKI DER (base64url), exactly as the browser's getPublicKey() gave it.
CREATE TABLE IF NOT EXISTS credentials(
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key TEXT NOT NULL,
  alg INTEGER NOT NULL,
  label TEXT NOT NULL,
  created_at TEXT NOT NULL);

-- app-wide options set in Administration → Options. One row; each default lives in its column.
CREATE TABLE IF NOT EXISTS app_settings(
  id INTEGER PRIMARY KEY CHECK(id = 1),
  member_invites INTEGER NOT NULL DEFAULT 0, -- 1: every member can create invite links in Settings
  groups_enabled INTEGER NOT NULL DEFAULT 1); -- 0: no groups, everyone and everything seen as public (GROUPS_OFF in routes.js)
INSERT OR IGNORE INTO app_settings(id) VALUES (1);

-- the message banner set in Administration → Banner (src/banner.js). One row; an empty message is no banner.
-- starts_at / ends_at: local wall-clock times in TIME_ZONE, "YYYY-MM-DDTHH:MM" (a datetime-local input's value).
CREATE TABLE IF NOT EXISTS banner(
  id INTEGER PRIMARY KEY CHECK(id = 1),
  message TEXT NOT NULL DEFAULT '',
  tone TEXT NOT NULL DEFAULT 'info' CHECK(tone IN ('info', 'good', 'warning')),
  show_on_login INTEGER NOT NULL DEFAULT 0, -- 1: also on the login page, so anyone with the link reads it
  dismissible INTEGER NOT NULL DEFAULT 0, -- 1: a × hides it in that browser until the banner is saved again
  starts_at TEXT,
  ends_at TEXT,
  updated_at TEXT);
INSERT OR IGNORE INTO banner(id) VALUES (1);

-- outstanding WebAuthn challenges. Single-use and short-lived, so a captured login cannot be replayed.
CREATE TABLE IF NOT EXISTS challenges(
  challenge TEXT PRIMARY KEY,
  expires_at TEXT NOT NULL);

-- Calendar Integration: a member's own calendars, read every hour to fill their free days (src/sync.js).
-- url is the calendar's secret iCal address: as private as feed_token. last_error: why the last read failed.
CREATE TABLE IF NOT EXISTS calendar_links(
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  count_free INTEGER NOT NULL DEFAULT 0, -- 1: events shown as Free in that calendar (TRANSP) count as busy too
  last_synced_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL);

-- days a member set by hand on the calendar: the sync never changes them.
CREATE TABLE IF NOT EXISTS manual_days(
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  PRIMARY KEY(user_id, date));

-- AI access (Settings → AI access): a member's tokens for the API and /mcp (src/api.js), each acting as them.
-- Only the sha256 is kept: the token is shown once, when it is made. label: what they called it.
CREATE TABLE IF NOT EXISTS api_tokens(
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  last_used_at TEXT);
`);

/**
 * While groups are on nothing is public: every event and poll is shared with groups its creator picked, or with
 * none (only its creator sees it, when they are in no group). One made public, before this rule or while groups
 * were off, goes to all its creator's groups, so the people who saw it still do. Run whenever an admin turns
 * groups on.
 */
export function shareWithCreatorGroups() {
  for (const [table, shares, column] of [['events', 'event_groups', 'event_id'], ['polls', 'poll_groups', 'poll_id']]) {
    db.exec(`INSERT OR IGNORE INTO ${shares}(${column}, group_id)
               SELECT t.id, m.group_id FROM ${table} t JOIN group_members m ON m.user_id = t.created_by
               WHERE t.is_private = 0;
             UPDATE ${table} SET is_private = 1 WHERE is_private = 0`);
  }
}

// ---- query helpers. Always pass values as parameters, never interpolate them into the SQL. ----

/** All matching rows. */
export const all = (sql, ...params) => db.prepare(sql).all(...params);
/** The first matching row, or undefined. */
export const get = (sql, ...params) => db.prepare(sql).get(...params);
/** Writes; returns { changes, lastInsertRowid }. */
export const run = (sql, ...params) => db.prepare(sql).run(...params);

export const now = () => new Date().toISOString();

/** Runs fn in a transaction: commits its return value, rolls back if it throws. */
export function tx(fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
