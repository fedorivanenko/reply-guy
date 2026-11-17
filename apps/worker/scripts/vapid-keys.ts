// Makes a Web Push (VAPID) key pair for one deployment. Locally (default) it adds them to .dev.vars,
// if they are not there yet, and prints only the public key. With --print it prints both, for
// `wrangler secret put` on the deployed worker; each deployment should have its own pair.

import { webcrypto } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const subtle = webcrypto.subtle as unknown as SubtleCrypto;
const pair = (await subtle.generateKey(
  { name: "ECDSA", namedCurve: "P-256" },
  true,
  ["sign", "verify"],
)) as CryptoKeyPair;
const raw = new Uint8Array(
  (await subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer,
);
const publicKey = Buffer.from(raw).toString("base64url");
const privateKey = (
  (await subtle.exportKey("jwk", pair.privateKey)) as { d?: string }
).d as string;

if (process.argv.includes("--print")) {
  console.log(`VAPID_PUBLIC_KEY=${publicKey}`);
  console.log(`VAPID_PRIVATE_KEY=${privateKey}`);
} else {
  const file = join(dirname(fileURLToPath(import.meta.url)), "../.dev.vars");
  const vars = existsSync(file) ? readFileSync(file, "utf8") : "";
  if (/^VAPID_PRIVATE_KEY=/m.test(vars)) {
    console.log(".dev.vars already has VAPID keys; nothing changed.");
  } else {
    const sep = vars === "" || vars.endsWith("\n") ? "" : "\n";
    appendFileSync(
      file,
      `${sep}VAPID_PUBLIC_KEY=${publicKey}\nVAPID_PRIVATE_KEY=${privateKey}\n`,
    );
    console.log(
      `Added a VAPID key pair to .dev.vars (public key ${publicKey}).`,
    );
  }
}
