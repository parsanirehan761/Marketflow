import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  scryptSync,
  timingSafeEqual
} from "node:crypto";

const cookieNames = {
  customer: "mf_customer_session",
  admin: "mf_admin_session",
  seller: "mf_seller_session",
  delivery: "mf_delivery_session"
};
const sessionDurations = {
  customer: 7 * 24 * 60 * 60,
  admin: 30 * 60,
  seller: 8 * 60 * 60,
  delivery: 8 * 60 * 60
};
const scryptCost = 16_384;
const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const dummyPasswordHash = hashPassword("not-a-valid-marketflow-account-password");

export class AuthError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function normalizeEmail(value) {
  if (typeof value !== "string") throw new AuthError(400, "INVALID_EMAIL", "Enter a valid email address.");
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new AuthError(400, "INVALID_EMAIL", "Enter a valid email address.");
  }
  return email;
}

export function hashPassword(password) {
  if (typeof password !== "string" || password.length < 12 || password.length > 128) {
    throw new AuthError(400, "INVALID_PASSWORD", "Password must be 12–128 characters long.");
  }
  const salt = randomBytes(16);
  const derived = scryptSync(password, salt, 64, { N: scryptCost, r: 8, p: 1 });
  return `scrypt$${scryptCost}$8$1$${salt.toString("hex")}$${derived.toString("hex")}`;
}

export function verifyPassword(password, encoded) {
  if (typeof password !== "string" || password.length > 128) return false;
  const hasEncodedHash = typeof encoded === "string";
  const [algorithm, costText, blockText, parallelText, saltHex, expectedHex] =
    (hasEncodedHash ? encoded : dummyPasswordHash).split("$");
  if (algorithm !== "scrypt" || costText !== String(scryptCost) || blockText !== "8" || parallelText !== "1") return false;
  if (!/^[a-f0-9]{32}$/.test(saltHex ?? "") || !/^[a-f0-9]{128}$/.test(expectedHex ?? "")) return false;
  const expected = Buffer.from(expectedHex, "hex");
  const actual = scryptSync(password, Buffer.from(saltHex, "hex"), expected.length, { N: scryptCost, r: 8, p: 1 });
  return hasEncodedHash && timingSafeEqual(actual, expected);
}

function decodeBase32(encoded) {
  let bits = "";
  for (const char of encoded.toUpperCase().replace(/=+$/, "")) {
    const value = alphabet.indexOf(char);
    if (value < 0) throw new Error("Invalid base32 secret.");
    bits += value.toString(2).padStart(5, "0");
  }
  const bytes = [];
  for (let index = 0; index + 8 <= bits.length; index += 8) {
    bytes.push(Number.parseInt(bits.slice(index, index + 8), 2));
  }
  return Buffer.from(bytes);
}

function encodeBase32(bytes) {
  let bits = "";
  for (const byte of bytes) bits += byte.toString(2).padStart(8, "0");
  let encoded = "";
  for (let index = 0; index < bits.length; index += 5) {
    encoded += alphabet[Number.parseInt(bits.slice(index, index + 5).padEnd(5, "0"), 2)];
  }
  return encoded;
}

export function createTotpSecret() {
  return encodeBase32(randomBytes(20));
}

export function createTotpCode(secret, time = Date.now()) {
  const counter = BigInt(Math.floor(time / 30_000));
  const counterBytes = Buffer.alloc(8);
  counterBytes.writeBigUInt64BE(counter);
  const digest = createHmac("sha1", decodeBase32(secret)).update(counterBytes).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary = digest.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 1_000_000).padStart(6, "0");
}

export function verifyTotp(secret, submitted, time = Date.now()) {
  if (typeof submitted !== "string" || !/^\d{6}$/.test(submitted)) return false;
  const candidate = Buffer.from(submitted);
  for (const offset of [-30_000, 0, 30_000]) {
    const expected = Buffer.from(createTotpCode(secret, time + offset));
    if (timingSafeEqual(candidate, expected)) return true;
  }
  return false;
}

function encryptionKey(encoded = process.env.ADMIN_MFA_ENCRYPTION_KEY) {
  if (typeof encoded !== "string" || !encoded) {
    throw new Error("ADMIN_MFA_ENCRYPTION_KEY must be configured to use admin MFA.");
  }
  const key = Buffer.from(encoded, "base64");
  if (key.length !== 32 || key.toString("base64").replace(/=+$/, "") !== encoded.replace(/=+$/, "")) {
    throw new Error("ADMIN_MFA_ENCRYPTION_KEY must be a base64-encoded 32-byte key.");
  }
  return key;
}

export function encryptTotpSecret(secret, encodedKey) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(encodedKey), iv);
  const encrypted = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return `v1.${iv.toString("base64url")}.${cipher.getAuthTag().toString("base64url")}.${encrypted.toString("base64url")}`;
}

export function decryptTotpSecret(value, encodedKey) {
  const [version, ivText, tagText, encryptedText] = String(value).split(".");
  if (version !== "v1" || !ivText || !tagText || !encryptedText) throw new Error("Invalid encrypted MFA secret.");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(encodedKey), Buffer.from(ivText, "base64url"));
  decipher.setAuthTag(Buffer.from(tagText, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(encryptedText, "base64url")),
    decipher.final()
  ]).toString("utf8");
}

export function totpProvisioningUri(secret, email) {
  const label = encodeURIComponent(`MarketFlow:${email}`);
  const query = new URLSearchParams({
    secret,
    issuer: "MarketFlow",
    algorithm: "SHA1",
    digits: "6",
    period: "30"
  });
  return `otpauth://totp/${label}?${query}`;
}

function cookieValue(request, audience) {
  const cookieHeader = request.headers.cookie ?? "";
  const name = cookieNames[audience];
  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(separator + 1).trim());
    } catch {
      return null;
    }
  }
  return null;
}

export function sessionCookie(token, audience, production = process.env.NODE_ENV === "production") {
  const age = sessionDurations[audience];
  return `${cookieNames[audience]}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/api/v1/${audience}; Max-Age=${age}${production ? "; Secure" : ""}`;
}

export function clearSessionCookie(audience, production = process.env.NODE_ENV === "production") {
  return `${cookieNames[audience]}=; HttpOnly; SameSite=Lax; Path=/api/v1/${audience}; Max-Age=0${production ? "; Secure" : ""}`;
}

export function createSession(db, user, audience) {
  const token = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const expiresAt = new Date(Date.now() + sessionDurations[audience] * 1000).toISOString();
  db.prepare("INSERT INTO sessions (token_hash, user_id, audience, expires_at) VALUES (?, ?, ?, ?)")
    .run(tokenHash, user.id, audience, expiresAt);
  return { token, cookie: sessionCookie(token, audience) };
}

export function requireSession(db, request, audience) {
  const token = cookieValue(request, audience);
  if (!token || token.length > 128) throw new AuthError(401, "AUTHENTICATION_REQUIRED", "Sign in to access this resource.");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const user = db.prepare(`
    SELECT u.id, u.email, u.display_name AS displayName, u.audience, u.status
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.audience = ? AND s.expires_at > ?
  `).get(tokenHash, audience, new Date().toISOString());
  if (!user || user.audience !== audience || user.status !== "ACTIVE") {
    throw new AuthError(401, "AUTHENTICATION_REQUIRED", "Sign in to access this resource.");
  }
  return user;
}

export function revokeSession(db, request, audience) {
  const token = cookieValue(request, audience);
  if (token && token.length <= 128) {
    const tokenHash = createHash("sha256").update(token).digest("hex");
    db.prepare("DELETE FROM sessions WHERE token_hash = ? AND audience = ?").run(tokenHash, audience);
  }
}

export function accountIdentifier(audience, email) {
  return createHash("sha256").update(`${audience}:${email}`).digest("hex");
}

export function recordFailedLogin(db, identifierHash) {
  const now = Date.now();
  const row = db.prepare("SELECT failures, window_started_at AS windowStartedAt FROM login_failures WHERE identifier_hash = ?")
    .get(identifierHash);
  const windowIsCurrent = row && now - Date.parse(row.windowStartedAt) < 15 * 60 * 1000;
  const failures = windowIsCurrent ? row.failures + 1 : 1;
  const startedAt = windowIsCurrent ? row.windowStartedAt : new Date(now).toISOString();
  const lockedUntil = failures >= 5 ? new Date(now + 15 * 60 * 1000).toISOString() : null;
  db.prepare(`
    INSERT INTO login_failures (identifier_hash, failures, window_started_at, locked_until)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(identifier_hash) DO UPDATE SET
      failures = excluded.failures,
      window_started_at = excluded.window_started_at,
      locked_until = excluded.locked_until
  `).run(identifierHash, failures, startedAt, lockedUntil);
  return failures >= 5;
}

export function isLoginLocked(db, identifierHash) {
  const row = db.prepare("SELECT locked_until AS lockedUntil FROM login_failures WHERE identifier_hash = ?")
    .get(identifierHash);
  return Boolean(row?.lockedUntil && Date.parse(row.lockedUntil) > Date.now());
}

export function clearLoginFailures(db, identifierHash) {
  db.prepare("DELETE FROM login_failures WHERE identifier_hash = ?").run(identifierHash);
}

export function publicUser(user) {
  return { id: user.id, displayName: user.displayName, email: user.email, audience: user.audience };
}

export function makeUserId() {
  return randomUUID();
}
