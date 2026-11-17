import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { NotifyPayload } from "@reply-guy/producers";
import { type Fetch, sendPush } from "./index.ts";

// Web Push against a fake browser that holds real keys: the request is decrypted here, as a browser
// would (RFC 8291), independently of the library that encrypted it.

const subtle = globalThis.crypto.subtle;
const b64u = (bytes: ArrayBuffer | Uint8Array) =>
  Buffer.from(
    bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes),
  ).toString("base64url");
const unb64u = (s: string) => new Uint8Array(Buffer.from(s, "base64url"));

async function browser() {
  const keys = await subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  );
  const publicKey = new Uint8Array(
    await subtle.exportKey("raw", keys.publicKey),
  );
  const auth = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return { keys, publicKey, auth };
}

async function vapid() {
  const pair = await subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const jwk = await subtle.exportKey("jwk", pair.privateKey);
  return {
    pair,
    keys: {
      publicKey: b64u(await subtle.exportKey("raw", pair.publicKey)),
      privateKey: jwk.d as string,
      subject: "https://reply-guy.example",
    },
  };
}

async function hmac(key: Uint8Array, data: Uint8Array) {
  const k = await subtle.importKey(
    "raw",
    key,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(await subtle.sign("HMAC", k, data));
}
const cat = (...parts: Uint8Array[]) => new Uint8Array(Buffer.concat(parts));
const text = (s: string) => new TextEncoder().encode(s);

/** RFC 8291 §3.4 and RFC 8188, as the receiving browser. */
async function decrypt(
  body: Uint8Array,
  b: Awaited<ReturnType<typeof browser>>,
) {
  const salt = body.slice(0, 16);
  const idlen = body[20] as number;
  const serverPublic = body.slice(21, 21 + idlen);
  const record = body.slice(21 + idlen);
  const serverKey = await subtle.importKey(
    "raw",
    serverPublic,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const ecdh = new Uint8Array(
    await subtle.deriveBits(
      { name: "ECDH", public: serverKey },
      b.keys.privateKey,
      256,
    ),
  );
  const prkKey = await hmac(b.auth, ecdh);
  const ikm = (
    await hmac(
      prkKey,
      cat(
        text("WebPush: info\0"),
        b.publicKey,
        serverPublic,
        new Uint8Array([1]),
      ),
    )
  ).slice(0, 32);
  const prk = await hmac(salt, ikm);
  const cek = (
    await hmac(
      prk,
      cat(text("Content-Encoding: aes128gcm\0"), new Uint8Array([1])),
    )
  ).slice(0, 16);
  const nonce = (
    await hmac(prk, cat(text("Content-Encoding: nonce\0"), new Uint8Array([1])))
  ).slice(0, 12);
  const key = await subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]);
  const plain = new Uint8Array(
    await subtle.decrypt({ name: "AES-GCM", iv: nonce }, key, record),
  );
  const end = plain.lastIndexOf(2);
  return JSON.parse(new TextDecoder().decode(plain.slice(0, end)));
}

const message = {
  title: "3 new posts",
  body: "2 to reply, 1 filtered · @alice: shipping a renderer",
  url: "/inbox",
  tag: "reply-guy-inbox",
};

describe("sendPush", () => {
  it("sends what only the browser can read, with VAPID and a 4-hour life", async () => {
    const b = await browser();
    const v = await vapid();
    const sent: {
      url: string;
      headers: Record<string, string>;
      body: Uint8Array;
    }[] = [];
    const fetch: Fetch = async (url, init) => {
      sent.push({ url, headers: init.headers, body: init.body });
      return { status: 201, text: async () => "" };
    };
    const payload: NotifyPayload = {
      subscriptions: [
        {
          endpoint: "https://push.example.net/s/abc",
          keys: { p256dh: b64u(b.publicKey), auth: b64u(b.auth) },
        },
      ],
      message,
    };
    const result = await sendPush(payload, { vapid: v.keys, fetch });
    assert.deepEqual(result, { delivered: 1, gone: [], failed: [] });
    const [req] = sent;
    assert.equal(req?.url, "https://push.example.net/s/abc");
    assert.deepEqual(
      [
        req?.headers.ttl,
        req?.headers.topic,
        req?.headers.urgency,
        req?.headers["content-encoding"],
      ],
      ["14400", "inbox", "normal", "aes128gcm"],
    );
    assert.equal(req?.body.byteLength, 4096, "padded to the full record");
    assert.deepEqual(await decrypt(req?.body as Uint8Array, b), message);

    // The VAPID token is ours, for the push service's origin.
    const m = /^vapid t=([^,]+), k=(.+)$/.exec(
      req?.headers.authorization ?? "",
    );
    assert.equal(m?.[2], v.keys.publicKey);
    const [h, p, sig] = (m?.[1] ?? "").split(".");
    assert.ok(
      await subtle.verify(
        { name: "ECDSA", hash: "SHA-256" },
        v.pair.publicKey,
        unb64u(sig as string),
        text(`${h}.${p}`),
      ),
    );
    assert.equal(
      JSON.parse(Buffer.from(p as string, "base64url").toString()).aud,
      "https://push.example.net",
    );
  });

  it("reports subscriptions that are gone, and failures by origin only", async () => {
    const b = await browser();
    const v = await vapid();
    const keys = { p256dh: b64u(b.publicKey), auth: b64u(b.auth) };
    const status: Record<string, number> = {
      "https://a.example/gone": 410,
      "https://b.example/missing": 404,
      "https://c.example/secret-id": 500,
      "https://d.example/ok": 201,
    };
    const fetch: Fetch = async (url) => ({
      status: status[url] ?? 0,
      text: async () => "",
    });
    const result = await sendPush(
      {
        subscriptions: Object.keys(status).map((endpoint) => ({
          endpoint,
          keys,
        })),
        message,
      },
      { vapid: v.keys, fetch },
    );
    assert.deepEqual(result, {
      delivered: 1,
      gone: ["https://a.example/gone", "https://b.example/missing"],
      failed: ["https://c.example (500)"],
    });
  });
});
