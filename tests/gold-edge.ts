// Deno test --allow-env tests/gold-edge.ts. All external services mocked.
import { exportJWK, generateKeyPair, SignJWT } from "npm:jose@6.1.3";
import { handle } from "../supabase/functions/gamiez/index.ts";
const assert = (ok: boolean) => {
  if (!ok) throw Error("failed assertion");
};
const { publicKey, privateKey } = await generateKeyPair("RS256");
const key = { ...await exportJWK(publicKey), kid: "test", alg: "RS256" };
for (
  const k of [
    "SUPABASE_SERVICE_ROLE_KEY",
    "SUPABASE_URL",
    "SUPABASE_ANON_KEY",
    "WRITER_UID",
    "WRITER_REFRESH_TOKEN",
    "FIREBASE_WEB_KEY",
    "GAMIEZ_RETRY_SECRET",
  ]
) Deno.env.set(k, "test");
const bearer = "Bearer mock." +
  btoa(JSON.stringify({ sub: "viewer", session_id: "seat" })) + ".sig";
const project = "village-gamez";
const sign = (provider: string, uid = "alice", aud = project) =>
  new SignJWT({
    firebase: { sign_in_provider: provider },
    auth_time: Math.floor(Date.now() / 1000),
  })
    .setProtectedHeader({ alg: "RS256", kid: "test" }).setIssuer(
      "https://securetoken.google.com/" + project,
    )
    .setAudience(aud).setSubject(uid).setIssuedAt().setExpirationTime("1h")
    .sign(privateKey);
let version = 1, shifted = false, missing = false, closed = false;
let audit = false, unavailable = false;
let bound: Record<string, unknown> = {}, acked = false, ready = false;
globalThis.fetch = async (input, opts) => {
  const url = String(input);
  if (url.includes("/jwk/")) return Response.json({ keys: [key] });
  if (url.includes("/auth/v1/user")) {
    return Response.json({ id: "viewer", is_anonymous: true });
  }
  if (url.includes("meta.json")) {
    if (missing) return Response.json(null);
    return Response.json({
      hostSessionId: "alice",
      createdAt: 100,
      gameType: "gold",
      settings: { engine: "postgres-v1" },
    });
  }
  if (url.includes("/players/")) {
    return Response.json({ name: "Alice", isConnected: true });
  }
  if (url.includes("publicState")) {
    return Response.json({
      _gzJson: JSON.stringify({
        rev: shifted ? version++ : version,
        players: [{ bot: false }, { bot: false }],
        seats: ["alice", "bob"],
      }),
    });
  }
  if (url.includes("gamiez_bind")) {
    bound = JSON.parse(String(opts?.body));
    return Response.json("room");
  }
  if (url.includes("gamiez_open")) {
    return Response.json(audit ? [{ instance: "123456-100" }] : []);
  }
  if (url.includes("createdAt.json")) {
    return Response.json(null, { status: unavailable ? 503 : 200 });
  }
  if (url.includes("gamiez_close")) {
    closed = true;
    return Response.json(null);
  }
  if (url.includes("gamiez_pending")) {
    return Response.json([{ uid: "alice", played: 3, wins: 1, name: "Ali" }]);
  }
  if (url.includes("securetoken.googleapis.com/v1/token")) {
    return Response.json({ user_id: "test", id_token: "signed" });
  }
  if (url.includes("/verifiedLeaderboard/")) {
    return Response.json({}, { status: ready ? 200 : 503 });
  }
  if (url.includes("gamiez_ack")) {
    acked = true;
    return new Response(null, { status: 204 });
  }
  throw Error("unexpected service");
};
const call = (token: string, op = "join") =>
  handle(
    new Request("https://example.org", {
      method: "POST",
      headers: { authorization: bearer, "x-firebase": token },
      body: JSON.stringify({
        op,
        code: "123456",
        uid: "fake",
        rev: 0,
        roster: [],
        version: 1,
        instance: 100,
        selection: [["alice", "bob"], false],
      }),
    }),
  );
for (const provider of ["anonymous", "google.com"]) {
  Deno.test(
    provider + " derives uid from signed Firebase session",
    async () => {
      assert((await call(await sign(provider))).ok);
      assert(bound.firebase_uid === "alice" && bound.session_key === "seat");
    },
  );
}
Deno.test("wrong project, unsigned or unsupported identity rejected", async () => {
  for (
    const jwt of [
      await sign("password"),
      await sign("anonymous", "alice", "elsewhere"),
      "bad",
    ]
  ) {
    assert(!(await call(jwt)).ok);
  }
});
Deno.test("only Firebase host can start, ignores client roster", async () => {
  assert(!(await call(await sign("anonymous", "bob"), "start")).ok);
  assert((await call(await sign("anonymous"), "start")).ok);
  assert(JSON.stringify(bound.roster) === '["alice","bob"]');
});
Deno.test("delivery fails closed, retry acknowledges a durable write", async () => {
  const retry = () =>
    handle(
      new Request("https://example.org", {
        method: "POST",
        headers: { "x-retry": "test" },
      }),
    );
  assert(!(await retry()).ok && !acked);
  ready = true;
  assert((await retry()).ok && acked);
});

Deno.test("changing lobby between reads prevents start", async () => {
  shifted = true;
  assert((await call(await sign("anonymous"), "start")).status === 409);
  shifted = false;
  version = 1;
});
Deno.test("cannot close a live room, two missing reads confirm deletion", async () => {
  const jwt = await sign("anonymous");
  assert((await call(jwt, "close")).ok && !closed);
  missing = true;
  assert((await call(jwt, "close")).ok && closed);
  missing = false;
});

Deno.test("server reconciliation distinguishes Firebase outage and deleted room without clients", async () => {
  const run = () =>
    handle(
      new Request("https://example.org", {
        method: "POST",
        headers: { "x-retry": "test" },
      }),
    );
  closed = false;
  audit = true;
  unavailable = true;
  ready = true;
  assert(!(await run()).ok && !closed);
  unavailable = false;
  assert((await run()).ok && closed);
});
Deno.test("a player cannot submit or deliver official results", async () => {
  const token = await sign("anonymous");
  assert(!(await call(token, "flush")).ok);
  assert(!(await call(token, "result")).ok);
  assert(
    (await handle(
      new Request("https://example.org", {
        method: "POST",
        headers: { "x-retry": "wrong" },
      }),
    )).status === 403,
  );
});
