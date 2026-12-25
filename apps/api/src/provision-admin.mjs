import { randomUUID } from "node:crypto";
import {
  createTotpSecret,
  encryptTotpSecret,
  hashPassword,
  normalizeEmail,
  totpProvisioningUri
} from "./auth.mjs";
import { createDatabase } from "./database.mjs";

function readHidden(prompt) {
  return new Promise((resolve, reject) => {
    const input = process.stdin;
    if (!input.isTTY || typeof input.setRawMode !== "function") {
      reject(new Error("Admin provisioning must run in an interactive terminal."));
      return;
    }
    let value = "";
    const finish = result => {
      input.removeListener("data", onData);
      input.setRawMode(false);
      process.stdout.write("\n");
      resolve(result);
    };
    const onData = chunk => {
      for (const character of chunk.toString("utf8")) {
        if (character === "\u0003") {
          input.removeListener("data", onData);
          input.setRawMode(false);
          process.stdout.write("\n");
          reject(new Error("Admin provisioning cancelled."));
          return;
        }
        if (character === "\r" || character === "\n") {
          finish(value);
          return;
        }
        if (character === "\u007f" || character === "\b") {
          value = value.slice(0, -1);
        } else if (character >= " " && character <= "~") {
          value += character;
        }
      }
    };
    process.stdout.write(prompt);
    input.setRawMode(true);
    input.resume();
    input.on("data", onData);
  });
}

async function main() {
  const email = normalizeEmail(process.argv[2]);
  const displayName = process.argv[3]?.trim();
  if (!displayName || displayName.length > 100) {
    throw new Error("Usage: node apps/api/src/provision-admin.mjs <email> <display-name>");
  }
  const password = await readHidden("Admin password (12-128 characters): ");
  const confirmation = await readHidden("Confirm password: ");
  if (password !== confirmation) throw new Error("Passwords do not match.");
  const passwordHash = hashPassword(password);
  const mfaSecret = createTotpSecret();
  const encryptedSecret = encryptTotpSecret(mfaSecret);
  const db = createDatabase();
  try {
    const id = randomUUID();
    db.prepare(`
      INSERT INTO users (id, email, display_name, password_hash, audience, status, mfa_secret)
      VALUES (?, ?, ?, ?, 'admin', 'ACTIVE', ?)
    `).run(id, email, displayName, passwordHash, encryptedSecret);
    db.prepare(`
      INSERT INTO auth_audit_events (id, user_id, audience, event_type)
      VALUES (?, ?, 'admin', 'ADMIN_PROVISIONED')
    `).run(randomUUID(), id);
    console.log(`Provisioned administrator ${email}.`);
    console.log("Add this account to an authenticator now; the secret is displayed only once:");
    console.log(`TOTP secret: ${mfaSecret}`);
    console.log(`Setup URI: ${totpProvisioningUri(mfaSecret, email)}`);
  } finally {
    db.close();
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
