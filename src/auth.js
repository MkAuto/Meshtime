import { scrypt, randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { get, run, all, now } from './db.js';
import { verifyWebAuthn, COSE_ALGS, NO_EXPIRY } from './lib.js';

export { NO_EXPIRY };

const scryptAsync = promisify(scrypt);
const DAY_MS = 86400000;
const SALT_BYTES = 16;
const KEY_BYTES = 64;

const isoIn = ms => new Date(Date.now() + ms).toISOString();
const sha256 = value => createHash('sha256').update(value).digest('hex');

/** A 256-bit random id, URL-safe. Used for session ids, invite links and feed links. */
export const token = () => randomBytes(32).toString('base64url');

// ---- passwords: stored as "saltHex:hashHex" ----

export async function hashPassword(password) {
  const salt = randomBytes(SALT_BYTES);
  const hash = await scryptAsync(password, salt, KEY_BYTES);
  return salt.toString('hex') + ':' + hash.toString('hex');
}

export async function verifyPassword(password, stored) {
  const [saltHex, hashHex] = stored.split(':');
  const candidate = await scryptAsync(password, Buffer.from(saltHex, 'hex'), KEY_BYTES);
  return timingSafeEqual(Buffer.from(hashHex, 'hex'), candidate);
}

// Checked against when the name is unknown, so a wrong name costs the same time as a wrong password.
export const DUMMY_HASH = await hashPassword('dummy');

// ---- sessions: the cookie holds a random id, the DB stores only its sha256 ----

export const SESSION_SECONDS = 30 * 86400;

export function createSession(userId) {
  const sessionId = token();
  run('DELETE FROM sessions WHERE expires_at < ?', now()); // cheap cleanup, no cron needed
  run('INSERT INTO sessions(id_hash, user_id, expires_at) VALUES (?,?,?)',
    sha256(sessionId), userId, isoIn(SESSION_SECONDS * 1000));
  return sessionId;
}

/**
 * The logged-in user row for a session cookie, or undefined if it is missing, unknown or expired.
 * pending_invites (group invites waiting for an answer) rides along so every page's nav can show it, and
 * member_invites (app_settings: may members create invite links) and groups_enabled (app_settings: are groups
 * turned on) so routes and pages read them without a query.
 */
export const userFromSession = sessionId => sessionId
  ? get(`SELECT u.*, (SELECT COUNT(*) FROM group_invites i WHERE i.user_id = u.id) AS pending_invites,
                (SELECT member_invites FROM app_settings) AS member_invites,
                (SELECT groups_enabled FROM app_settings) AS groups_enabled
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.id_hash = ? AND s.expires_at > ?`, sha256(sessionId), now())
  : undefined;

/** Who a session belonged to, expired or not, so a timeout can be logged against a name. */
export const sessionOwner = sessionId => get(`SELECT u.name FROM sessions s
  JOIN users u ON u.id = s.user_id WHERE s.id_hash = ?`, sha256(sessionId))?.name;

export const deleteSession = sessionId => run('DELETE FROM sessions WHERE id_hash = ?', sha256(sessionId));
export const deleteUserSessions = userId => run('DELETE FROM sessions WHERE user_id = ?', userId);

// ---- AI access tokens (Settings → AI access): like a session, only their sha256 is stored ----

/** Every token starts with this, so a leaked one is recognisable as Meshtime's (secret scanners, logs). */
export const API_TOKEN_PREFIX = 'mt_';

/** A new token for `userId`; returns it, the only time it is ever readable. */
export function createApiToken(userId, label) {
  const apiToken = API_TOKEN_PREFIX + token();
  run('INSERT INTO api_tokens(user_id, label, token_hash, created_at) VALUES (?,?,?,?)',
    userId, label, sha256(apiToken), now());
  return apiToken;
}

/** The member a token acts as (with is_admin), or undefined. Notes when it was last used. */
export function userFromApiToken(apiToken) {
  if (!apiToken?.startsWith(API_TOKEN_PREFIX)) {
    return undefined;
  }
  const row = get(`SELECT u.*, t.id AS token_id FROM api_tokens t JOIN users u ON u.id = t.user_id
                   WHERE t.token_hash = ?`, sha256(apiToken));
  if (row) {
    run('UPDATE api_tokens SET last_used_at = ? WHERE id = ?', now(), row.token_id);
  }
  return row;
}

export const apiTokens = userId => all(`SELECT id, label, created_at, last_used_at FROM api_tokens
  WHERE user_id = ? ORDER BY id`, userId);

/** Turns off one of `userId`'s tokens; false when it is not theirs (or already gone). */
export const deleteApiToken = (userId, tokenId) =>
  run('DELETE FROM api_tokens WHERE id = ? AND user_id = ?', tokenId, userId).changes === 1;

export const deleteUserApiTokens = userId => run('DELETE FROM api_tokens WHERE user_id = ?', userId);

// ---- invites: a link that creates an account, resets one user's password when userId is given, or brings
// someone into a group when groupId is (a group link) ----

/**
 * A new link, valid 7 days unless `expiresAt` (an ISO timestamp) says otherwise. `multiUse`: a group link anyone
 * can follow until then, instead of once.
 */
export function createInvite({ createdBy = null, isAdmin = 0, userId = null, groupId = null, multiUse = 0,
  expiresAt = isoIn(7 * DAY_MS) } = {}) {
  const inviteToken = token();
  run(`INSERT INTO invites(token, created_by, is_admin, user_id, group_id, multi_use, expires_at)
       VALUES (?,?,?,?,?,?,?)`, inviteToken, createdBy, isAdmin, userId, groupId, multiUse ? 1 : 0, expiresAt);
  return inviteToken;
}

/**
 * The invite row plus the target user's name, only while it is unused and unexpired. A group link also has its
 * group's name, and `can_create`: whether it may still make an account (its creator is an admin, or new-account
 * links are allowed for members right now).
 */
export const getInvite = inviteToken => get(`
  SELECT i.*, u.name AS user_name, g.name AS group_name,
    (c.is_admin = 1 OR (SELECT member_invites FROM app_settings) = 1) AS can_create FROM invites i
  LEFT JOIN users u ON u.id = i.user_id
  LEFT JOIN users c ON c.id = i.created_by
  LEFT JOIN member_groups g ON g.id = i.group_id
  WHERE i.token = ? AND i.used_at IS NULL AND i.expires_at > ?`, inviteToken, now());

/**
 * Marks an invite used. Returns false if it was already used (or has expired), so two racing requests cannot both
 * win. A link anyone can follow (multi_use) is only checked, never used up.
 */
export const consumeInvite = inviteToken =>
  run(`UPDATE invites SET used_at = CASE WHEN multi_use = 1 THEN NULL ELSE ? END
       WHERE token = ? AND used_at IS NULL AND expires_at > ?`, now(), inviteToken, now()).changes === 1;

/**
 * Unused, unexpired account and reset links: everyone's (Administration), or only those `createdBy` made (their
 * Settings). Group links are listed on Groups instead (groupLinks).
 */
export const openInvites = (createdBy = null) => all(`
  SELECT i.token, i.is_admin, i.created_by, u.name AS user_name, c.name AS creator FROM invites i
  LEFT JOIN users u ON u.id = i.user_id
  LEFT JOIN users c ON c.id = i.created_by
  WHERE i.group_id IS NULL AND i.used_at IS NULL AND i.expires_at > ? AND (? IS NULL OR i.created_by = ?)
  ORDER BY i.expires_at`, now(), createdBy, createdBy);

/** A group's links still open, with who made each: only those `createdBy` made, or every one for null. */
export const groupLinks = (groupId, createdBy = null) => all(`
  SELECT i.token, i.multi_use, i.expires_at, i.created_by, c.name AS creator FROM invites i
  LEFT JOIN users c ON c.id = i.created_by
  WHERE i.group_id = ? AND (? IS NULL OR i.created_by = ?) AND i.used_at IS NULL AND i.expires_at > ?
  ORDER BY i.expires_at`, groupId, createdBy, createdBy, now());

// ---- passkeys ----
// The crypto lives in lib.js (verifyWebAuthn); this is only the database around it.

const CHALLENGE_MS = 5 * 60000;
const fromBase64url = value => Buffer.from(value, 'base64url');

/** A fresh single-use challenge. ponytail: bounded by request-rate x 5 min; per-IP gate if flooded. */
export function createChallenge() {
  const challenge = token();
  run('DELETE FROM challenges WHERE expires_at < ?', now()); // cheap cleanup, no cron needed
  run('INSERT INTO challenges(challenge, expires_at) VALUES (?,?)', challenge, isoIn(CHALLENGE_MS));
  return challenge;
}

/** Spends a challenge. False if it is unknown, expired or already used, so no assertion replays. */
export const consumeChallenge = challenge =>
  run('DELETE FROM challenges WHERE challenge = ? AND expires_at > ?', challenge, now()).changes === 1;

export const userCredentials = userId =>
  all('SELECT id, label, created_at FROM credentials WHERE user_id = ? ORDER BY created_at', userId);

// The WHERE clause is the permission check: `user`'s own passkey, or anyone's if `user` is an admin.
export const deleteCredential = (id, user) =>
  run('DELETE FROM credentials WHERE id = ? AND (user_id = ? OR ? = 1)', id, user.id, user.is_admin ? 1 : 0);

export const deleteUserCredentials = userId => run('DELETE FROM credentials WHERE user_id = ?', userId);

/** Stores a new passkey after checking the registration is genuine. False if it is not. */
export function addCredential({ userId, id, publicKey, alg, label, clientDataJSON, authenticatorData, challenge }) {
  // An authenticator whose key the browser could not export is useless: it could never log in.
  if (!id || !publicKey || !COSE_ALGS.includes(alg)) {
    return false;
  }
  const ok = verifyWebAuthn({
    clientDataJSON: fromBase64url(clientDataJSON),
    authenticatorData: fromBase64url(authenticatorData),
    type: 'webauthn.create',
    challenge,
  });
  if (!ok) {
    return false;
  }
  run('INSERT INTO credentials(id, user_id, public_key, alg, label, created_at) VALUES (?,?,?,?,?,?)',
    id, userId, publicKey, alg, label, now());
  return true;
}

/** The user a login assertion proves, or undefined if the passkey is unknown or the signature is bad. */
export function credentialUser({ id, clientDataJSON, authenticatorData, signature, challenge }) {
  const credential = get('SELECT * FROM credentials WHERE id = ?', id);
  if (!credential) {
    return undefined;
  }
  const ok = verifyWebAuthn({
    clientDataJSON: fromBase64url(clientDataJSON),
    authenticatorData: fromBase64url(authenticatorData),
    signature: fromBase64url(signature),
    publicKey: fromBase64url(credential.public_key),
    alg: credential.alg,
    type: 'webauthn.get',
    challenge,
  });
  return ok ? get('SELECT * FROM users WHERE id = ?', credential.user_id) : undefined;
}

/** The member a passkey id belongs to, for the log line of a failed passkey login. */
export const credentialOwner = id => get(`SELECT u.name FROM credentials c
  JOIN users u ON u.id = c.user_id WHERE c.id = ?`, id)?.name;

// ---- rate limits: login failures, and account creation by invite link ----
// Keyed per client address and per account, so one stranger's failures cannot lock everyone out.
// A much higher global cap stays as a backstop against a distributed flood.
// Account creation uses the same window and limits (no account key: the name is new), in counters of its own, so
// a sign-up flood never blocks a member's login, nor login failures someone's sign-up.
// ponytail: in-memory, resets on restart; persist in the DB if that ever matters.
const WINDOW_MS = 15 * 60000;
const LIMITS = { ip: 20, account: 10, all: 500 };
const attempts = new Map(); // 'ip:1.2.3.4' | 'account:alice' | 'all' | 'signup:ip:1.2.3.4' | 'signup:all' -> [timestamps]

const recent = key => (attempts.get(key) || []).filter(at => at > Date.now() - WINDOW_MS);
const keysFor = (ip, account, prefix = '') => [
  ['ip', prefix + 'ip:' + ip],
  ...(account ? [['account', prefix + 'account:' + account.toLowerCase()]] : []),
  ['all', prefix + 'all'],
];
const allowed = keys => keys.every(([kind, key]) => recent(key).length < LIMITS[kind]);

function record(keys) {
  for (const [, key] of keys) {
    attempts.set(key, [...recent(key), Date.now()]);
  }
  // Drop keys whose attempts have all aged out, so the map does not grow forever.
  for (const [key, at] of attempts) {
    if (!at.some(t => t > Date.now() - WINDOW_MS)) {
      attempts.delete(key);
    }
  }
}

/** `account` is the submitted name, or the credential id for a passkey login. */
export const loginAllowed = (ip, account = '') => allowed(keysFor(ip, account));
export const loginFailed = (ip, account = '') => record(keysFor(ip, account));

/** Account creation by invite link: every attempt that gets as far as hashing the password counts. */
export const signupAllowed = ip => allowed(keysFor(ip, '', 'signup:'));
export const signupAttempted = ip => record(keysFor(ip, '', 'signup:'));
