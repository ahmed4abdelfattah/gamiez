"use strict";
/* Code names — static client. Server-authoritative: all game actions are
   PostgreSQL RPCs; this client only renders RLS-filtered reads and sends
   intents with the current room revision. */
const $ = (id) => document.getElementById(id);
const cfg = window.MARSAD_CONFIG || {};
const configured = cfg.SUPABASE_URL && !cfg.SUPABASE_URL.includes("YOUR-PROJECT")
  && cfg.SUPABASE_ANON_KEY && !cfg.SUPABASE_ANON_KEY.includes("YOUR-");
const sb = configured && window.supabase
  ? window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY) : null;

const TEAM_AR = { red: "الأحمر", blue: "الأزرق" };
const COLOR_AR = { red: "نجمة حمراء 🔴", blue: "نجمة زرقاء 🔵", neutral: "غبار ☁️", beacon: "منارة ⭐", eclipse: "كسوف 🌑" };
const ERR_AR = {
  AUTH: "لازم تسجيل الدخول أولاً.", NAME: "الاسم لازم يكون من حرفين إلى ١٨ حرفاً.",
  LIMIT: "وصلت لحد إنشاء الغرف، جرّب بعد شوية.", MISSING: "الكود غير موجود، تأكد منه.",
  STARTED: "اللعبة بدأت بالفعل والمقاعد مقفولة.", FULL: "الغرفة ممتلئة (١٦ لاعباً).",
  TAKEN: "هذا المقعد أو الاسم مأخوذ، اختر غيره.", SEATS: "كل فريق يحتاج مرشداً ومراقباً على الأقل.",
  ROLE: "هذا الإجراء ليس من دورك.", MEMBER: "أنت لست عضواً في هذه الغرفة.",
  STALE: "تغيّرت حالة اللعبة، تم التحديث — جرّب تاني.", CLUE: "تلميح غير صالح: كلمة عربية واحدة لا تشبه كلمات اللوحة، ورقم من -١ إلى ٩.",
  CARD: "هذه الكلمة مكشوفة بالفعل.", FIRST: "لازم تخمين واحد على الأقل قبل إنهاء الدور.",
  BANK: "بنك الكلمات غير مكتمل في قاعدة البيانات.",
};
let me = null;            // auth user id
let room = null;          // rooms row
let players = [];         // room_players rows
let votes = [];           // room_votes rows (teammates only, via RLS)
let keycard = null;       // guides only
let clockOffsetMs = 0;    // server - client
let channel = null, pollTimer = null, tickTimer = null, expireSentFor = -1;
let selected = null;      // my suggested card index

function toast(msg) {
  const t = $("toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(t._h); t._h = setTimeout(() => { t.hidden = true; }, 4200);
}
function show(screen) {
  for (const s of ["home", "lobby", "game", "preview"])
    $("screen-" + s).hidden = s !== screen;
}
const myPlayer = () => players.find((p) => p.user_id === me) || null;
const serverNow = () => Date.now() + clockOffsetMs;

/* ---------- auth & connection ---------- */
async function ensureAuth() {
  if (!sb) throw new Error("NO_CONFIG");
  const { data: { session } } = await sb.auth.getSession();
  if (session?.user) { me = session.user.id; return; }
  const { data, error } = await sb.auth.signInAnonymously();
  if (error) throw error;
  me = data.user.id;
}
async function syncClock() {
  if (!sb) return;
  const t0 = Date.now();
  const { data, error } = await sb.rpc("server_clock");
  if (!error && data) clockOffsetMs = new Date(data).getTime() - (t0 + Date.now()) / 2;
}

/* ---------- RPC helper ---------- */
async function rpc(name, args) {
  const { data, error } = await sb.rpc(name, args);
  if (error) {
    const code = Object.keys(ERR_AR).find((k) => (error.message || "").includes(k));
    toast(code ? ERR_AR[code] : "حدث خطأ: " + (error.message || "غير معروف"));
    if (code === "STALE" || code === "ROLE" || code === "CARD") await refresh();
    throw error;
  }
  return data;
}
const rev = () => room.revision;

/* ---------- data ---------- */
async function refresh() {
  if (!sb || !room) return;
  const id = room.id;
  const [r, p, v] = await Promise.all([
    sb.from("rooms").select("*").eq("id", id).maybeSingle(),
    sb.from("room_players").select("*").eq("room_id", id).order("joined_at"),
    sb.from("room_votes").select("*").eq("room_id", id),
  ]);
  if (!r.data) { leaveToHome("الغرفة لم تعد موجودة."); return; }
  room = r.data; players = p.data || []; votes = v.data || [];
  const mine = myPlayer();
  if (mine?.role === "spymaster" && room.status !== "lobby") {
    const { data } = await sb.from("room_secrets").select("keycard").eq("room_id", id).maybeSingle();
    keycard = data?.keycard || null;
  } else keycard = null;
  render();
}
function subscribe() {
  unsubscribe();
  if (!sb || !room) return;
  const id = room.id;
  channel = sb.channel("marsad-" + id)
    .on("postgres_changes", { event: "*", schema: "public", table: "rooms", filter: "id=eq." + id }, () => refresh())
    .on("postgres_changes", { event: "*", schema: "public", table: "room_players", filter: "room_id=eq." + id }, () => refresh())
    .on("postgres_changes", { event: "*", schema: "public", table: "room_votes", filter: "room_id=eq." + id }, () => refresh())
    .subscribe((status) => {
      const el = $("connState"); el.hidden = false;
      el.textContent = status === "SUBSCRIBED" ? "🟢 متصل" : "🟡 إعادة اتصال…";
    });
  pollTimer = setInterval(() => { if (!document.hidden) refresh(); }, 4000); // polling fallback
}
function unsubscribe() {
  if (channel) { sb?.removeChannel(channel); channel = null; }
  clearInterval(pollTimer); pollTimer = null;
}
async function enterRoom(id) {
  room = { id };
  localStorage.setItem("marsad_room_id", id);
  await syncClock(); await refresh(); subscribe();
}
function leaveToHome(msg) {
  unsubscribe(); room = null; players = []; votes = []; keycard = null; selected = null;
  localStorage.removeItem("marsad_room_id");
  show("home"); if (msg) toast(msg);
}

/* ---------- render ---------- */
function render() {
  if (!room) return;
  if (room.status === "lobby") { show("lobby"); renderLobby(); }
  else { show("game"); renderGame(); }
}
function playerRow(p) {
  const div = document.createElement("div");
  div.className = "player" + (p.user_id === me ? " me" : "");
  div.innerHTML = `<span></span><span class="role">${p.is_host ? "👑 مضيف · " : ""}${p.role === "spymaster" ? "🔭 مرشد" : "👀 مراقب"}</span>`;
  div.firstChild.textContent = p.nickname;
  return div;
}
function renderLobby() {
  $("lobbyCode").textContent = room.code;
  for (const team of ["red", "blue"]) {
    const box = $("roster-" + team); box.innerHTML = "";
    players.filter((p) => p.team === team).forEach((p) => box.appendChild(playerRow(p)));
    if (!box.children.length) box.innerHTML = '<p class="hint">لا لاعبين بعد</p>';
  }
  const mine = myPlayer();
  const seatsOk = ["red", "blue"].every((t) =>
    players.some((p) => p.team === t && p.role === "spymaster") &&
    players.some((p) => p.team === t && p.role === "operative"));
  $("btnStart").hidden = !mine?.is_host;
  $("btnStart").disabled = !seatsOk;
  $("btnStart").textContent = seatsOk ? "ابدأ اللعبة" : "ابدأ اللعبة (كل فريق يحتاج مرشداً ومراقباً)";
}
function clueNumberAr(n) { return n === -1 ? "∞" : String(n); }
function renderGame() {
  const mine = myPlayer();
  const clue = room.current_clue;
  $("redRemaining").textContent = room.red_remaining;
  $("blueRemaining").textContent = room.blue_remaining;
  $("gameCode").textContent = room.code;

  // banner
  let banner = "";
  if (room.status === "finished") banner = `🏆 فاز الفريق ${TEAM_AR[room.winner]}!`;
  else if (room.phase === "giving_clue") banner = `دور مرشد الفريق ${TEAM_AR[room.current_turn]} لإعطاء التلميح 🔭`;
  else if (room.phase === "guessing") banner = `مراقبو الفريق ${TEAM_AR[room.current_turn]} يخمّنون 👀`;
  else if (room.phase === "dispute") banner = `⚖️ اعتراض على التلميح — مرشد الفريق ${TEAM_AR[room.current_turn]} يقرر`;
  $("phaseBanner").textContent = banner;

  // clue bar
  const showClue = clue && room.status === "playing";
  $("clueBar").hidden = !showClue;
  if (showClue) {
    const left = clue.left == null ? "محاولات غير محدودة" : `باقي ${clue.left} محاولة`;
    $("clueBar").innerHTML = `التلميح: <strong></strong> <span class="num">${clueNumberAr(clue.number)}</span> <small>(${left})</small>`;
    $("clueBar").querySelector("strong").textContent = clue.word;
  }

  // board + votes (only current clue's suggestions)
  const myVote = votes.find((v) => v.user_id === me && clue && v.clue_id === clue.id);
  selected = myVote ? myVote.card_index : selected;
  const board = $("board"); board.innerHTML = "";
  const canSuggest = room.phase === "guessing" && mine?.role === "operative" && mine.team === room.current_turn;
  (room.board || []).forEach((card) => {
    const b = document.createElement("button");
    b.className = "card"; b.type = "button";
    const key = keycard?.[card.index];
    if (card.revealed) b.classList.add("revealed", card.color);
    else if (key) b.classList.add("key-" + key);
    if (selected === card.index && !card.revealed) b.classList.add("suggested");
    const cardVotes = clue ? votes.filter((v) => v.card_index === card.index && v.clue_id === clue.id) : [];
    const names = cardVotes.map((v) => players.find((p) => p.user_id === v.user_id)?.nickname).filter(Boolean);
    b.innerHTML = `${names.length ? `<span class="votes">👉 ${names.map(escapeHtml).join("، ")}</span>` : ""}<span></span>`;
    b.lastChild.textContent = card.word;
    b.disabled = !canSuggest || card.revealed;
    b.onclick = () => suggest(card.index);
    board.appendChild(b);
  });

  // panels
  const isGuideTurn = room.phase === "giving_clue" && mine?.role === "spymaster" && mine.team === room.current_turn;
  $("clueForm").hidden = !isGuideTurn;
  $("guessPanel").hidden = !canSuggest;
  if (canSuggest) {
    $("guessHint").textContent = "اضغط كلمة لاقتراحها على فريقك، ثم أكّد الكشف.";
    $("btnConfirmGuess").disabled = selected == null;
    $("btnEndTurn").hidden = !(clue && clue.guesses >= 1);
  }
  const canChallenge = room.phase === "guessing" && mine?.role === "spymaster"
    && mine.team !== room.current_turn && clue && clue.guesses === 0 && !clue.challenged;
  const resolving = room.phase === "dispute" && mine?.role === "spymaster" && mine.team === room.current_turn;
  $("challengePanel").hidden = !(canChallenge || room.phase === "dispute");
  $("btnChallenge").hidden = !canChallenge;
  $("resolveBtns").hidden = !resolving;
  $("challengeText").textContent = room.phase === "dispute"
    ? (resolving ? "اعترض مرشد الخصم على تلميحك: اسحبه (ينتهي دورك) أو ثبّته (يكمل التخمين). عدم الرد ينهي الدور."
      : "جارٍ النقاش حول التلميح… المؤقت متوقف.")
    : "لو التلميح مخالف (مشتق من كلمة على اللوحة مثلاً) يمكنك الاعتراض مرة واحدة قبل أول تخمين.";

  $("finishedPanel").hidden = room.status !== "finished";
  if (room.status === "finished") {
    $("winnerText").textContent = `🏆 فاز الفريق ${TEAM_AR[room.winner]}!`;
    $("btnReset").hidden = !mine?.is_host;
    $("resetHint").textContent = mine?.is_host ? "" : "المضيف يقدر يبدأ لعبة جديدة.";
  }

  // log (newest first from server)
  const log = $("log"); log.innerHTML = "";
  (room.log || []).forEach((e) => {
    const li = document.createElement("li"); li.textContent = logText(e); log.appendChild(li);
  });
  tick();
}
function escapeHtml(s) { const d = document.createElement("div"); d.textContent = s; return d.innerHTML; }
function logText(e) {
  const t = TEAM_AR[e.team] || "";
  switch (e.kind) {
    case "start": return `بدأت اللعبة — الفريق ${t} يبدأ.`;
    case "clue": return `🔭 مرشد ${t}: «${e.word}» (${clueNumberAr(e.number)})`;
    case "guess": return `👀 ${t} كشف «${e.word}» — ${COLOR_AR[e.color] || e.color}${e.bonus ? " + نقطة كوكبة ✨" : ""}`;
    case "pass": return `⏭️ الفريق ${t} أنهى دوره.`;
    case "challenge": return `⚖️ مرشد ${t} اعترض على التلميح.`;
    case "withdraw": return `↩️ الفريق ${t} سحب التلميح.`;
    case "uphold": return `✔️ الفريق ${t} ثبّت التلميح.`;
    case "timeout": return `⏰ انتهى وقت الفريق ${t}.`;
    default: return e.kind;
  }
}

/* ---------- timer ---------- */
function tick() {
  const el = $("timer");
  if (!room || room.status !== "playing" || !room.turn_ends_at) { el.textContent = "--"; return; }
  const remain = Math.ceil((new Date(room.turn_ends_at).getTime() - serverNow()) / 1000);
  el.textContent = remain > 0 ? `${Math.floor(remain / 60)}:${String(remain % 60).padStart(2, "0")}` : "0:00";
  el.classList.toggle("low", remain <= 10);
  if (remain <= 0 && expireSentFor !== room.revision) {
    expireSentFor = room.revision;
    rpc("expire_turn", { p_room_id: room.id, p_revision: rev() })
      .then(refresh).catch(() => refresh());
  }
}
tickTimer = setInterval(tick, 500);

/* ---------- actions ---------- */
async function suggest(index) {
  selected = index; renderGame();
  try { await rpc("vote_card", { p_room_id: room.id, p_card_index: index, p_revision: rev() }); await refresh(); }
  catch { /* toast shown; refresh already attempted on stale */ }
}
function nickname() {
  const n = $("nickname").value.trim();
  localStorage.setItem("marsad_nickname", n);
  return n;
}
async function copyInvite() {
  const url = `${location.origin}${location.pathname}?room=${room.code}`;
  try { await navigator.clipboard.writeText(url); toast("تم نسخ رابط الدعوة 📋"); }
  catch { toast("رابط الدعوة: " + url); }
}

$("btnCreate").onclick = async () => {
  try { await ensureAuth(); const id = await rpc("create_room", { p_nickname: nickname() }); await enterRoom(id); }
  catch (e) { if (!configured) toast("الأونلاين غير مفعّل بعد — جرّب «استكشف اللوحة»."); }
};
$("btnJoin").onclick = async () => {
  const code = $("joinCode").value.trim().toUpperCase();
  if (code.length !== 4) return toast("الكود ٤ حروف.");
  try { await ensureAuth(); const id = await rpc("join_room", { p_code: code, p_nickname: nickname() }); await enterRoom(id); }
  catch (e) { if (!configured) toast("الأونلاين غير مفعّل بعد — جرّب «استكشف اللوحة»."); }
};
document.querySelectorAll("[data-seat]").forEach((b) => {
  b.onclick = async () => {
    const [team, role] = b.dataset.seat.split(":");
    try { await rpc("choose_seat", { p_room_id: room.id, p_team: team, p_role: role }); await refresh(); } catch {}
  };
});
$("btnStart").onclick = async () => { try { await rpc("start_game", { p_room_id: room.id }); await refresh(); } catch {} };
$("btnLeave").onclick = async () => {
  try { await rpc("leave_lobby", { p_room_id: room.id }); } catch {}
  leaveToHome("غادرت الغرفة.");
};
$("btnCopyInvite").onclick = copyInvite;
$("btnCopyInvite2").onclick = copyInvite;
$("clueForm").onsubmit = async (ev) => {
  ev.preventDefault();
  const word = $("clueWord").value.trim();
  const number = parseInt($("clueNumber").value, 10);
  try {
    await rpc("submit_clue", { p_room_id: room.id, p_word: word, p_number: number, p_revision: rev() });
    $("clueWord").value = ""; selected = null; await refresh();
  } catch {}
};
$("btnConfirmGuess").onclick = async () => {
  if (selected == null) return;
  try { await rpc("guess_card", { p_room_id: room.id, p_card_index: selected, p_revision: rev() }); selected = null; await refresh(); } catch {}
};
$("btnEndTurn").onclick = async () => { try { await rpc("end_turn", { p_room_id: room.id, p_revision: rev() }); selected = null; await refresh(); } catch {} };
$("btnChallenge").onclick = async () => { try { await rpc("challenge_clue", { p_room_id: room.id, p_revision: rev() }); await refresh(); } catch {} };
$("btnWithdraw").onclick = async () => { try { await rpc("resolve_challenge", { p_room_id: room.id, p_accept: true, p_revision: rev() }); await refresh(); } catch {} };
$("btnUphold").onclick = async () => { try { await rpc("resolve_challenge", { p_room_id: room.id, p_accept: false, p_revision: rev() }); await refresh(); } catch {} };
$("btnReset").onclick = async () => { try { await rpc("reset_room", { p_room_id: room.id, p_revision: rev() }); selected = null; await refresh(); } catch {} };

/* ---------- preview ---------- */
const PREVIEW_WORDS = ["قمر","شمس","نجم","كوكب","مذنب","مجرة","فجر","سحاب","مطر","برق","جبل","بحر","نهر","صحراء","جزيرة","غابة","وردة","نخلة","سفينة","صاروخ","قلعة","منارة","خريطة","بوصلة","تلسكوب"];
$("btnPreview").onclick = () => {
  const board = $("previewBoard"); board.innerHTML = "";
  PREVIEW_WORDS.forEach((w) => {
    const b = document.createElement("button");
    b.className = "card"; b.type = "button"; b.textContent = w;
    b.onclick = () => {
      board.querySelectorAll(".suggested").forEach((x) => x.classList.remove("suggested"));
      b.classList.add("suggested");
    };
    board.appendChild(b);
  });
  show("preview");
};
$("btnPreviewBack").onclick = () => show("home");

/* ---------- boot ---------- */
(function boot() {
  document.getElementById("gameLoading").hidden = true;
  const sel = $("clueNumber");
  sel.innerHTML = `<option value="-1">∞ غير محدود</option><option value="0">٠ غير محدود</option>` +
    Array.from({ length: 9 }, (_, i) => `<option value="${i + 1}"${i === 1 ? " selected" : ""}>${i + 1}</option>`).join("");
  $("nickname").value = localStorage.getItem("marsad_nickname") || "";
  const codeParam = new URLSearchParams(location.search).get("room");
  if (codeParam) $("joinCode").value = codeParam.toUpperCase().slice(0, 4);
  if (!configured) { $("setupNotice").hidden = false; return; }
  // restore seat after refresh with the same guest session
  const savedRoom = localStorage.getItem("marsad_room_id");
  if (savedRoom) {
    ensureAuth().then(() => enterRoom(savedRoom)).catch(() => leaveToHome());
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden && room) { syncClock(); refresh(); } });
})();
