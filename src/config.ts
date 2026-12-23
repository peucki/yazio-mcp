/**
 * Deployment settings, all read from Worker secrets.
 *
 * Secrets rather than `vars`: `wrangler deploy` rewrites plain variables from
 * `wrangler.jsonc` on every deploy, so a value set in the dashboard would vanish
 * on the next push. Secrets survive deploys. Set them with
 * `wrangler secret put NAME` or in the dashboard under Settings → Variables and
 * Secrets.
 *
 *   ALLOWED_EMAILS  Comma-separated Yazio emails that may sign in, or `*` for
 *                   anyone. Unset means nobody: an unconfigured Worker is closed,
 *                   not an open login proxy.
 *   TOKEN_SECRET    Encrypts and authenticates every token this Worker issues.
 *                   Without it tokens are plain base64 and anyone can mint one.
 *   READ_ONLY       `true` hides every tool that writes to the diary.
 */

import type { Env } from "./limits";

export interface Config {
  /** `null` lets anyone in (`*`). An empty set lets nobody in. */
  allowedEmails: ReadonlySet<string> | null;
  tokenSecret?: string;
  readOnly: boolean;
}

export function readConfig(env: Env): Config {
  const emails = env.ALLOWED_EMAILS?.trim() ?? "";
  const secret = env.TOKEN_SECRET?.trim();

  return {
    allowedEmails:
      emails === "*"
        ? null
        : new Set(
            emails
              .split(",")
              .map((email) => email.trim().toLowerCase())
              .filter(Boolean),
          ),
    tokenSecret: secret || undefined,
    readOnly: /^(1|true|yes)$/i.test(env.READ_ONLY?.trim() ?? ""),
  };
}

export function emailAllowed(config: Config, email: string): boolean {
  return config.allowedEmails === null || config.allowedEmails.has(email.trim().toLowerCase());
}

/** Why an email was turned away, in words the person setting up can act on. */
export function refusalReason(config: Config, email: string): string {
  return config.allowedEmails?.size === 0
    ? "This connector has no ALLOWED_EMAILS configured, so it accepts nobody. Whoever runs " +
        "the Worker has to set that secret to their Yazio email."
    : `${email} is not on this connector's ALLOWED_EMAILS list.`;
}
