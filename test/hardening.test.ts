import { afterEach, describe, expect, it } from "bun:test";

import { emailAllowed, readConfig } from "../src/config";
import worker from "../src/index";
import type { Env } from "../src/limits";
import { handleOAuthRequest } from "../src/oauth";
import { seal, unseal } from "../src/seal";
import { encodeBase64Url, encodeSession, type Session } from "../src/session";
import { cachedProduct, cacheProduct, type Product } from "../src/yazio/service";

const ME = "me@example.com";
const SECRET = "a-long-random-test-secret-that-is-only-used-here";
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";

const realFetch = globalThis.fetch;
const yazioCalls: string[] = [];

/** Yazio answers every grant and /user; record what reached it. */
function stubYazio() {
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(new Request(input).url).pathname;
    const form = init?.body instanceof URLSearchParams ? init.body : null;
    yazioCalls.push(form ? `${path} ${form.get("grant_type")}` : path);
    const body = path.endsWith("/oauth/token")
      ? { access_token: "yazio-access", refresh_token: "yazio-refresh", expires_in: 172_800 }
      : { country: "fr", sex: "male", timezone_offset: 60 };
    return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
  }) as typeof fetch;
}

afterEach(() => {
  globalThis.fetch = realFetch;
  yazioCalls.length = 0;
});

function authorize(env: Env, email: string) {
  const url = new URL("https://connector.test/authorize");
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: email,
    redirect_uri: CALLBACK,
    state: "s",
  }).toString();
  return handleOAuthRequest(new Request(url), env);
}

function token(env: Env, form: Record<string, string>) {
  return handleOAuthRequest(
    new Request("https://connector.test/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form),
    }),
    env,
  );
}

function codeFor(email: string): string {
  return encodeBase64Url({ email, redirectUri: CALLBACK, exp: Math.floor(Date.now() / 1000) + 60 });
}

describe("readConfig", () => {
  it("is closed when nothing is configured", () => {
    const config = readConfig({});
    expect(config.allowedEmails?.size).toBe(0);
    expect(emailAllowed(config, ME)).toBe(false);
    expect(config.tokenSecret).toBeUndefined();
    expect(config.readOnly).toBe(false);
  });

  it("matches listed emails whatever their case and spacing", () => {
    const config = readConfig({ ALLOWED_EMAILS: " Me@Example.com , other@example.com ," });
    expect(emailAllowed(config, "me@example.COM")).toBe(true);
    expect(emailAllowed(config, "other@example.com")).toBe(true);
    expect(emailAllowed(config, "stranger@example.com")).toBe(false);
  });

  it("lets anyone in with *", () => {
    expect(emailAllowed(readConfig({ ALLOWED_EMAILS: "*" }), "stranger@example.com")).toBe(true);
  });

  it("reads READ_ONLY loosely and TOKEN_SECRET trimmed", () => {
    expect(readConfig({ READ_ONLY: "TRUE" }).readOnly).toBe(true);
    expect(readConfig({ READ_ONLY: "1" }).readOnly).toBe(true);
    expect(readConfig({ READ_ONLY: "no" }).readOnly).toBe(false);
    expect(readConfig({ TOKEN_SECRET: "   " }).tokenSecret).toBeUndefined();
  });
});

describe("seal", () => {
  it("passes values through untouched without a secret", async () => {
    expect(await seal("plain", undefined, "access")).toBe("plain");
    expect(await unseal("plain", undefined, "access")).toBe("plain");
  });

  it("round-trips, and hides the value, with a secret", async () => {
    const sealed = await seal("yazio-session", SECRET, "access");
    expect(sealed.startsWith("v1.")).toBe(true);
    expect(sealed).not.toContain("yazio-session");
    expect(await unseal(sealed, SECRET, "access")).toBe("yazio-session");
  });

  it("refuses another secret, a tampered token, the wrong purpose, or a plain one", async () => {
    const sealed = await seal("yazio-session", SECRET, "access");
    const flipped = sealed.slice(0, -2) + (sealed.endsWith("A") ? "B" : "A") + sealed.slice(-1);

    expect(await unseal(sealed, "another-secret", "access")).toBeNull();
    expect(await unseal(flipped, SECRET, "access")).toBeNull();
    expect(await unseal(sealed, SECRET, "refresh")).toBeNull();
    expect(await unseal("eyJwbGFpbiI6dHJ1ZX0", SECRET, "access")).toBeNull();
    expect(await unseal("v1.", SECRET, "access")).toBeNull();
  });
});

describe("ALLOWED_EMAILS at /authorize", () => {
  it("refuses everyone when it is not set, and says how to fix it", async () => {
    const response = await authorize({}, ME);
    expect(response!.status).toBe(403);
    expect(await response!.text()).toContain("ALLOWED_EMAILS");
  });

  it("refuses an email that is not listed", async () => {
    const response = await authorize({ ALLOWED_EMAILS: ME }, "stranger@example.com");
    expect(response!.status).toBe(403);
  });

  it("issues a code to a listed email", async () => {
    const response = await authorize({ ALLOWED_EMAILS: ME.toUpperCase() }, ME);
    expect(response!.status).toBe(302);
    expect(response!.headers.get("location")).toStartWith(`${CALLBACK}?code=`);
  });
});

describe("ALLOWED_EMAILS at /token", () => {
  it("never sends an unlisted password to Yazio, even with a forged code", async () => {
    stubYazio();
    const stranger = "stranger@example.com";
    const response = await token(
      { ALLOWED_EMAILS: ME },
      {
        grant_type: "authorization_code",
        code: codeFor(stranger),
        redirect_uri: CALLBACK,
        client_id: stranger,
        client_secret: "guess",
      },
    );

    expect(response!.status).toBe(401);
    expect(yazioCalls).toEqual([]);
  });

  it("signs a listed email in", async () => {
    stubYazio();
    const response = await token(
      { ALLOWED_EMAILS: ME },
      {
        grant_type: "authorization_code",
        code: codeFor(ME),
        redirect_uri: CALLBACK,
        client_id: ME,
        client_secret: "right",
      },
    );

    expect(response!.status).toBe(200);
    expect(yazioCalls).toEqual(["/v20/oauth/token password", "/v20/user"]);
  });

  it("checks the email on a renewal that brings credentials", async () => {
    stubYazio();
    const response = await token(
      { ALLOWED_EMAILS: ME },
      {
        grant_type: "refresh_token",
        refresh_token: encodeBase64Url({ refreshToken: "r", country: "FR", sex: "male" }),
        client_id: "stranger@example.com",
        client_secret: "guess",
      },
    );

    expect(response!.status).toBe(401);
    expect(yazioCalls).toEqual([]);
  });

  it("refuses a renewal without credentials when tokens are not sealed", async () => {
    stubYazio();
    const response = await token(
      { ALLOWED_EMAILS: ME },
      {
        grant_type: "refresh_token",
        refresh_token: encodeBase64Url({ refreshToken: "r", country: "FR", sex: "male" }),
      },
    );

    expect(await response!.json()).toMatchObject({ error: "invalid_grant" });
    expect(yazioCalls).toEqual([]);
  });

  it("accepts a renewal without credentials when its refresh token is sealed", async () => {
    stubYazio();
    const env: Env = { ALLOWED_EMAILS: ME, TOKEN_SECRET: SECRET };
    const sealed = await seal(
      encodeBase64Url({ refreshToken: "r", country: "FR", sex: "male" }),
      SECRET,
      "refresh",
    );

    const response = await token(env, { grant_type: "refresh_token", refresh_token: sealed });

    expect(response!.status).toBe(200);
    expect(yazioCalls).toEqual(["/v20/oauth/token refresh_token"]);
  });

  it("refuses an unsealed refresh token once TOKEN_SECRET is set", async () => {
    stubYazio();
    const response = await token(
      { ALLOWED_EMAILS: ME, TOKEN_SECRET: SECRET },
      {
        grant_type: "refresh_token",
        refresh_token: encodeBase64Url({ refreshToken: "r", country: "FR", sex: "male" }),
      },
    );

    expect(await response!.json()).toMatchObject({ error: "invalid_grant" });
    expect(yazioCalls).toEqual([]);
  });
});

describe("the MCP endpoint", () => {
  const session: Session = {
    accessToken: "yazio-access",
    refreshToken: "yazio-refresh",
    expiresAt: Date.now() + 3_600_000,
    country: "FR",
    sex: "male",
  };

  async function rpc(env: Env, bearer: string, method: string, params: unknown, id?: string) {
    const headers: Record<string, string> = {
      authorization: `Bearer ${bearer}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    };
    if (id) headers["mcp-session-id"] = id;
    return worker.fetch(
      new Request("https://connector.test/", {
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      }),
      env,
    );
  }

  async function toolNames(env: Env, bearer: string): Promise<string[]> {
    const opened = await rpc(env, bearer, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    const listed = await rpc(
      env,
      bearer,
      "tools/list",
      {},
      opened.headers.get("mcp-session-id") ?? undefined,
    );
    const body = await listed.text();
    return [...body.matchAll(/"name":"([a-z_]+)"/g)].map((match) => match[1]);
  }

  it("refuses a plain token once TOKEN_SECRET is set", async () => {
    const response = await rpc({ TOKEN_SECRET: SECRET }, encodeSession(session), "tools/list", {});
    expect(response.status).toBe(401);
  });

  it("accepts a token sealed with its secret", async () => {
    const sealed = await seal(encodeSession(session), SECRET, "access");
    const names = await toolNames({ TOKEN_SECRET: SECRET }, sealed);
    expect(names).toContain("list_food_log");
  });

  it("offers every tool by default", async () => {
    const names = await toolNames({}, encodeSession(session));
    expect(names).toContain("log_food");
    expect(names).toHaveLength(15);
  });

  it("offers only the reading tools with READ_ONLY", async () => {
    const names = await toolNames({ READ_ONLY: "true" }, encodeSession(session));
    expect(names.sort()).toEqual(
      [
        "get_daily_summary",
        "get_goals",
        "get_nutrient_history",
        "get_product",
        "get_recent_products",
        "list_exercises",
        "list_food_log",
        "list_my_products",
        "search_products",
      ].sort(),
    );
  });
});

describe("the shared product cache", () => {
  const product = (id: string, isPrivate: boolean): Product => ({
    id,
    name: "Test",
    producer: null,
    baseUnit: "g",
    isVerified: false,
    isPrivate,
    per100: { kcal: 100, carb: 10, fat: 1, protein: 5 },
    servings: [],
  });

  it("keeps catalogue products", () => {
    cacheProduct(product("11111111-1111-4111-8111-111111111111", false));
    expect(cachedProduct("11111111-1111-4111-8111-111111111111")).not.toBeNull();
  });

  it("never keeps a private product, which another user could then read", () => {
    cacheProduct(product("22222222-2222-4222-8222-222222222222", true));
    expect(cachedProduct("22222222-2222-4222-8222-222222222222")).toBeNull();
  });
});
