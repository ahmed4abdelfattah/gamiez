import { createRemoteJWKSet, jwtVerify } from "npm:jose@6.1.3";
const project = "village-gamez";
const keys = createRemoteJWKSet(
  new URL(
    "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com",
  ),
);
const root = "https://village-gamez-default-rtdb.firebaseio.com";
// One registration per verified game. Keep room limits in step with gamiez_bind.
const seatLimits = new Map<string,number>([
  ["trivia",12], ["gold",6], ["moon",6], ["liarsbar",8], ["atrash",10], ["kelma",8],
  ["khalia",21], ["aila",20], ["huroof",10], ["domino",4], ["muamara",16],
  ["village",24], ["marsad",16], ["phase10",8], ["phase20",8], ["eqlib7",18], ["dmaghna-wahda",20],
]);
const env = (k: string) => {
  const v = Deno.env.get(k);
  if (!v) throw Error("configuration");
  return v;
};
const origins = [
  "https://gamiez.vercel.app",
  "https://gamiez-w6q8.vercel.app",
  "https://ahmed4abdelfattah.github.io",
];
async function request(url: string, options: RequestInit = {}) {
  const res = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw Error("upstream");
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}
function rpc(fn: string, data: object) {
  const secret = env("SUPABASE_SERVICE_ROLE_KEY");
  return request(env("SUPABASE_URL") + "/rest/v1/rpc/gamiez_" + fn, {
    method: "POST",
    headers: {
      apikey: secret,
      Authorization: "Bearer " + secret,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(data),
  });
}

// A dedicated, non-admin custom-provider identity can write only the new projection.
// The same absolute counters can be delivered any number of times.
async function drain() {
  const [rows, rooms] = await Promise.all([
    rpc("pending", {}),
    rpc("open", {}),
  ]);
  if (!rows.length && !rooms.length) return;
  const auth = await request(
    "https://securetoken.googleapis.com/v1/token?key=" +
      env("FIREBASE_WEB_KEY"),
    {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: env("WRITER_REFRESH_TOKEN"),
      }),
    },
  );
  if (auth.user_id !== env("WRITER_UID")) throw Error("configuration");
  const jobs = [
    ...rooms.map(({ instance }: { instance: string }) => async () => {
      const [code, created] = instance.split("-");
      if (!/^\d{4,6}$/.test(code)) throw Error("instance");
      const url = root + "/rooms/" + code + "/meta/createdAt.json?auth=" +
        encodeURIComponent(auth.id_token);
      // Only successful reads can establish deletion. Treat 401/timeout as unknown.
      if (
        String(await request(url)) !== created &&
        String(await request(url)) !== created
      ) {
        await rpc("close", { instance_key: instance });
      }
    }),
    ...rows.map(
      (row: { title?: string; uid: string; name: string; played: number; wins: number }) =>
      async () => {
        const { uid, name, played, wins } = row;
        const title = row.title ?? "gold";
        if (!seatLimits.has(title)) throw Error("title");
        const url = root + "/verifiedLeaderboard/" + title + "/" +
          encodeURIComponent(uid) +
          ".json?auth=" + encodeURIComponent(auth.id_token);
        const res = await fetch(url, {
          method: "PUT",
          body: JSON.stringify({ name, wins, played }),
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) {
          const saved = await request(url);
          if (!saved || saved.played < played) throw Error("sync");
        }
        await rpc("ack", { player: uid, version: played, title_key: title });
      },
    ),
  ];
  let failed = false;
  // A bad row must not prevent other seats from receiving their result.
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (jobs.length) {
      const job = jobs.shift();
      try {
        await job();
      } catch {
        failed = true;
      }
    }
  }));
  if (failed) throw Error("retry");
}
export async function handle(req: Request) {
  const origin = req.headers.get("origin") || "";
  const headers = {
    "Access-Control-Allow-Origin": origins.includes(origin)
      ? origin
      : origins[0],
    "Access-Control-Allow-Headers":
      "apikey,authorization,content-type,x-firebase,x-client-info",
    "Access-Control-Allow-Methods": "POST,OPTIONS",
    "Cache-Control": "no-store",
    "Vary": "Origin",
  };
  const reply = (status: number, data: object) =>
    Response.json(data, { status, headers });
  if (req.method === "OPTIONS") return new Response(null, { headers });
  if (req.method !== "POST") return reply(405, { error: "method" });
  try {
    if (req.headers.has("x-retry")) {
      if (req.headers.get("x-retry") !== env("GAMIEZ_RETRY_SECRET")) {
        return reply(403, { error: "access" });
      }
      await drain();
      return reply(200, { ok: true });
    }
    const { op, code, rev, version, instance, selection } = await req.json();
    if (
      !["join", "leave", "start", "again", "ready", "close", "moderate", "kick", "offline"].includes(op) ||
      typeof code !== "string" || !/^\d{4,6}$/.test(code)
    ) return reply(400, { error: "input" });
    const token = req.headers.get("x-firebase") || "";
    const { payload } = await jwtVerify(token, keys, {
      issuer: "https://securetoken.google.com/" + project,
      algorithms: ["RS256"],
      audience: project,
      requiredClaims: ["exp", "iat", "sub", "auth_time"],
    });
    const provider = (payload.firebase as { sign_in_provider: string })
      ?.sign_in_provider;
    const uid = payload.sub;
    if (
      !uid || !/^[A-Za-z0-9_-]{1,128}$/.test(uid) ||
      !["anonymous", "google.com"].includes(provider)
    ) return reply(403, { error: "access" });
    const authorization = req.headers.get("authorization") || "";
    const user = await request(env("SUPABASE_URL") + "/auth/v1/user", {
      headers: {
        Authorization: authorization,
        apikey: env("SUPABASE_ANON_KEY"),
      },
    });
    // Supabase Auth has verified this exact bearer, including its signature.
    const claims = JSON.parse(
      atob(
        authorization.split(".")[1].replaceAll("-", "+").replaceAll("_", "/"),
      ),
    );
    if (!user.is_anonymous || claims.sub !== user.id || !claims.session_id) {
      return reply(403, { error: "session" });
    }
    const read = (path: string) =>
      request(
        root + "/rooms/" + code + "/" + path + ".json?auth=" +
          encodeURIComponent(token),
      );
    const [meta, player] = await Promise.all([
      read("meta"),
      read("players/" + uid),
    ]);
    if (op === "close") {
      if (!Number.isSafeInteger(instance)) {
        return reply(400, { error: "instance" });
      }
      if (
        meta?.createdAt !== instance &&
        (await read("meta"))?.createdAt !== instance
      ) {
        await rpc("close", { instance_key: code + "-" + instance });
      }
      return reply(200, { ok: true });
    }
    if (
      !player || !seatLimits.has(meta?.gameType) ||
      meta.settings?.engine !== "postgres-v1" ||
      !Number.isSafeInteger(meta.createdAt)
    ) return reply(403, { error: "room" });
    if (instance !== meta.createdAt) return reply(409, { error: "instance" });
    if (op === "moderate" && (["gold","moon","liarsbar"].includes(meta.gameType) || uid !== meta.hostSessionId)) return reply(403, {error:"host"});
    let roster = null, pro = false, options = null;
    if (op === "offline") {
      const target = selection?.target;
      if (uid !== meta.hostSessionId || !Number.isSafeInteger(rev) ||
          typeof target !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(target) || target === uid ||
          typeof selection.confirm !== "boolean") return reply(403, {error:"host"});
      // Re-read presence on both legs. Never trust a client timestamp or seat number.
      if (player.isConnected !== true || !Number.isSafeInteger(player.lastSeen) ||
          Date.now() - player.lastSeen > 15000) return reply(409, {error:"host_offline"});
      const other = await read("players/" + target);
      // onDisconnect stamps lastSeen even if the socket only dropped briefly.
      if (!Number.isSafeInteger(other?.lastSeen) || other.lastSeen <= 0 ||
          Date.now() - other.lastSeen < (selection.confirm ? 45000 : 30000)) {
        return reply(200, {status:"online"});
      }
      const status = await rpc("offline", {
        instance_key: code + "-" + instance, title_key: meta.gameType, session_key: claims.session_id,
        account_key: user.id, firebase_uid: uid, target_uid: target, expected: rev,
        confirm_skip: selection.confirm,
      });
      return reply(200, {status});
    }
    if (op === "kick") {
      const target = selection?.target;
      if (!["eqlib7","phase10","phase20"].includes(meta.gameType) ||
          uid !== meta.hostSessionId || !Number.isSafeInteger(rev) ||
          typeof target !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(target) || target === uid)
        return reply(403, {error:"host"});
      options = {target};
    }
    if (op === "start" || op === "again" || op === "ready") {
      if (
        (op !== "ready" && meta.hostSessionId !== uid) ||
        !Number.isSafeInteger(rev)
      ) {
        return reply(403, { error: "host" });
      }
      const snapshot = async () => {
        const raw = await read("publicState");
        const lobby = raw?._gzJson ? JSON.parse(raw._gzJson) : raw;
        if (
          !Array.isArray(lobby?.players) || !Array.isArray(lobby.seats) ||
          lobby.players.length > seatLimits.get(meta.gameType)! ||
          lobby.seats.length !== lobby.players.length ||
          !Number.isSafeInteger(lobby.rev)
        ) {
          throw Error("lobby");
        }
        const seats = lobby.players.map((p: { bot: boolean }, i: number) => {
          const key = lobby.seats[i];
          if (p.bot === true) return null;
          if (typeof key !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(key)) {
            throw Error("roster");
          }
          return key;
        });
        const settings = meta.gameType === "moon" ? lobby.seconds :
          meta.gameType === "gold" ? null : lobby.options;
        if (meta.gameType === "moon" && ![20,25,30].includes(settings)) throw Error("seconds");
        return { seats, pro: lobby.pro === true, version: lobby.rev, settings };
      };
      const first = await snapshot();
      roster = first.seats;
      pro = first.pro;
      options = first.settings;
      if (op !== "again") {
        if (
          first.version !== version ||
          JSON.stringify(selection) !== JSON.stringify([roster, options ?? pro]) ||
          !roster.includes(uid) || first.seats[0] !== meta.hostSessionId
        ) {
          return reply(409, { error: "changed" });
        }
        if (op === "start") {
          const humans = await Promise.all(
            roster.filter(Boolean).map((id: string) => read("players/" + id)),
          );
          if (humans.some((p) => !p?.isConnected)) {
            return reply(409, { error: "waiting" });
          }
          const [last, latest] = await Promise.all([snapshot(), read("meta")]);
          if (
            JSON.stringify(first) !== JSON.stringify(last) ||
            latest?.gameType !== meta.gameType || latest?.createdAt !== instance || latest.hostSessionId !== uid
          ) {
            return reply(409, { error: "changed" });
          }
        }
      }
    }
    const room = await rpc("bind", {
      instance_key: code + "-" + meta.createdAt,
      session_key: claims.session_id,
      account_key: user.id,
      firebase_uid: uid,
      nickname: String(player.name || "لاعب").slice(0, 18),
      until_at: new Date(payload.exp! * 1000).toISOString(),
      operation: op,
      roster,
      pro,
      expected: rev ?? 0,
      lobby_version: version ?? 0,
      title_key: meta.gameType,
      options,
    });
    return reply(200, { room });
  } catch {
    // Never return tokens, Firebase URLs or raw database errors.
    return reply(503, { error: "unavailable" });
  }
}
if (import.meta.main) Deno.serve(handle);
