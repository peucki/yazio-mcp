/**
 * Optional encryption for the tokens this Worker issues.
 *
 * The access and refresh tokens carry the Yazio session itself. Plain base64 means
 * anyone who sees one can read the Yazio tokens inside, and anyone can mint one
 * the Worker accepts. With `TOKEN_SECRET` set, both are AES-256-GCM sealed: their
 * content stays private and only tokens this Worker issued get through.
 *
 * The purpose ("access" or "refresh") is bound as associated data, so a refresh
 * token cannot be presented as an access token or the other way round.
 *
 * Without a secret, `seal` and `unseal` pass the value through unchanged, which
 * is the upstream behaviour.
 */

import { bytesToBase64Url, fromBase64Url } from "./session";

const PREFIX = "v1.";
const IV_BYTES = 12;

type TokenPurpose = "access" | "refresh";

const encoder = new TextEncoder();
const keys = new Map<string, Promise<CryptoKey>>();

function keyFor(secret: string): Promise<CryptoKey> {
  let key = keys.get(secret);
  if (!key) {
    key = crypto.subtle
      .digest("SHA-256", encoder.encode(secret))
      .then((raw) => crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]));
    keys.set(secret, key);
  }
  return key;
}

export async function seal(
  value: string,
  secret: string | undefined,
  purpose: TokenPurpose,
): Promise<string> {
  if (!secret) return value;

  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(purpose) },
    await keyFor(secret),
    encoder.encode(value),
  );

  const sealed = new Uint8Array(IV_BYTES + cipher.byteLength);
  sealed.set(iv);
  sealed.set(new Uint8Array(cipher), IV_BYTES);
  return PREFIX + bytesToBase64Url(sealed);
}

/** The sealed value, or `null` if it was not sealed by this secret for this purpose. */
export async function unseal(
  token: string,
  secret: string | undefined,
  purpose: TokenPurpose,
): Promise<string | null> {
  if (!secret) return token;
  if (!token.startsWith(PREFIX)) return null;

  try {
    const bytes = fromBase64Url(token.slice(PREFIX.length));
    if (bytes.length <= IV_BYTES) return null;

    const plain = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: bytes.slice(0, IV_BYTES),
        additionalData: encoder.encode(purpose),
      },
      await keyFor(secret),
      bytes.slice(IV_BYTES),
    );
    return new TextDecoder().decode(plain);
  } catch {
    return null;
  }
}
