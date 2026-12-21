"use strict";
/* Code names — static client. Server-authoritative: all game actions are
   PostgreSQL RPCs; this client only renders RLS-filtered reads and sends
   intents with the current room revision. */
const $ = (id) => document.getElementById(id);
const cfg = window.MARSAD_CONFIG || {};
const configured = cfg.SUPABASE_URL && !cfg.SUPABASE_URL.includes("YOUR-PROJECT")
  && cfg.SUPABASE_ANON_KEY && !cfg.SUPABASE_ANON_KEY.includes("YOUR-");
const TEAM_AR = { red: "الأحمر", blue: "الأزرق" };
const COLOR_AR = { red: "نجمة حمراء 🔴", blue: "نجمة زرقاء 🔵", neutral: "غبار ☁️", beacon: "منارة ⭐", eclipse: "كسوف 🌑" };
let me = null;            // auth user id
let room = null;          // rooms row
let players = [];         // room_players rows
let votes = [];           // room_votes rows (teammates only, via RLS)
let keycard = null;       // guides only
let clockOffsetMs = 0;    // server - client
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

/* Firebase owns only the lobby roster and presence. The confirmed seat
   choices are bound to the match before anyone can see the key. */
let bridge, connection;
const lobbyPlayer = (name, team) => ({ name, team, role: "operative" });
const lobby = {
  gameType: "marsad", gameIcon: "🔭", gameTitle: "المرصد", maxPlayers: 16,
  createInitialState(uid, name) {
    return { order: [uid], players: { [uid]: lobbyPlayer(name, "red") } };
  },
  handleAction(s, a, ctx) {
    const player = s.players[a.id];
    if (a.type === "hello") {
      if (player) return true;
      if (s.order.length >= 16) return false;
      const red = s.order.filter(id => s.players[id].team === "red").length;
      s.players[a.id] = lobbyPlayer(String(a.name || "لاعب").slice(0,18), red*2 > s.order.length ? "blue" : "red");
      s.order.push(a.id);
      return true;
    }
    if (!player) return false;
    if (a.type === "leave" || a.type === "removeOffline") {
      const id = a.type === "leave" ? a.id : a.uid;
      if (id === ctx.hostSid || !s.players[id] ||
          (a.type === "removeOffline" && (a.id !== ctx.hostSid || ctx.isOnline(id)))) return false;
      s.order = s.order.filter(x => x !== id);
      delete s.players[id];
      return true;
    }
    if (a.type !== "seat" || !["red","blue"].includes(a.team) || !["operative","spymaster"].includes(a.role)) return false;
    if (a.role === "spymaster" && Object.values(s.players).some(p => p.team === a.team && p.role === a.role)) return false;
    Object.assign(player, {team:a.team,role:a.role});
    return true;
  },
  buildBundle(s, ctx) {
    const playersPatch = Object.fromEntries(s.order.map((id,i) => [id, {
      name:s.players[id].name, isHost:id===ctx.hostSid, turnOrder:i, status:"ready"
    }]));
    return {metaPatch:{round:0},playersPatch,publicState:{players:s.players},privateStates:{},
      timer:ctx.buildTimer({phaseId:"lobby",durationMs:0,status:"idle"})};
  },
  onSnapshot(snap) {
    const pub=snap.publicState;
    me=snap.sid;
    players=pub.seats.map((id,i)=>({...pub.players[id],nickname:pub.players[id].name,user_id:id,
      is_host:id===me?snap.isHost:id===snap.meta.hostSessionId,ready:pub.ready[i],online:snap.players[id]?.isConnected!==false}));
    room={status:"lobby",code:snap.roomCode};
    keycard=null;votes=[];selected=null;
    render();
  },
  onLeft(){
    me=room=keycard=selected=null;
    players=[];votes=[];
    $("board").replaceChildren();
    show("home");
  }
};
function showMatch(v,snap,ids) {
  me=snap.sid;
  if(room?.now!==v.now)clockOffsetMs=v.now-Date.now();
  players=v.players.map((p,i)=>({...p,nickname:p.name,user_id:ids[i],is_host:ids[i]===me?snap.isHost:ids[i]===snap.meta.hostSessionId}));
  votes=v.votes.map(p=>({...p,user_id:ids[p.seat]}));
  keycard=v.keycard||null;
  room={...v,code:snap.roomCode,phase:v.stage,status:v.phase==="over"?"finished":"playing",
    turn_ends_at:v.deadline,winner:v.won};
  selected=null;
  render();
}
function connect(){
  if(!connection)connection=openBridge().catch(error=>{
    bridge=connection=null;
    throw error;
  });
  return connection;
}
async function openBridge(){
  if (!configured || !window.supabase || !navigator.onLine) throw Error("offline");
  const {verifiedSeats}=await import("./verified-lobby.mjs");
  bridge=verifiedSeats(lobby,{
    options:(s,ids)=>ids.map(id=>[s.players[id].team,s.players[id].role]),
    commands:["clue","vote","guess","pass","challenge","withdraw","uphold"],
    lobbyActions:["hello","seat","leave","removeOffline"],render:showMatch,notice:toast
  });
  await bridge.init();
  document.querySelector("header.topbar").hidden=true;
  await bridge.tryAutoRejoin();
}
function render() {
  if (!room) return;
  if (room.status === "lobby") { show("lobby"); renderLobby(); }
  else { show("game"); renderGame(); }
}
function playerRow(p) {
  const div = document.createElement("div");
  div.className = "player" + (p.user_id === me ? " me" : "");
  div.innerHTML = `<span></span><span class="role">${p.is_host ? "👑 مضيف · " : ""}${p.role === "spymaster" ? "🔭 مرشد" : "👀 مراقب"}</span>`;
  div.firstChild.textContent = p.nickname+(document.body.classList.contains('gz-unknown-presence')?"":p.online?(p.ready?" ✓":""):" · غير متصل");
  if(!p.online && myPlayer()?.is_host && !p.is_host){
    const remove=document.createElement("button");
    remove.className="btn small";remove.textContent="شيل الكرسي";
    remove.onclick=()=>send("removeOffline",{uid:p.user_id});
    div.append(remove);
  }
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
  $("btnReady").hidden=!!mine?.is_host;
  $("btnReady").textContent=mine?.ready?"جاهز ✓ · جدّد التأكيد":"أنا جاهز";
  for(const b of document.querySelectorAll("[data-seat]")){
    const [team,role]=b.dataset.seat.split(":");
    b.disabled=role==="spymaster"&&players.some(p=>p.team===team&&p.role===role);
  }
  $("btnStart").disabled = !seatsOk || players.some(p=>!p.ready || !p.online);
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
}
setInterval(tick, 500);

/* ---------- actions ---------- */
const send=(type,fields={})=>bridge.send({type,...fields},{dedupeScope:"unique"});
function suggest(index){ return send("vote",{index}); }
async function enter(join){
  const playerName=$("nickname").value.trim();
  const roomCode=$("joinCode").value.trim();
  if(playerName.length<2)return toast("اكتب اسمك بحرفين على الأقل");
  if(join&&!/^\d{4}$/.test(roomCode))return toast("كود القعدة ٤ أرقام");
  try{
    await connect();
    if(room)return;
    localStorage.setItem("marsad_nickname",playerName);
    if(join)await bridge.joinRoom({playerName,roomCode});
    else await bridge.createRoom({playerName});
  }catch{toast("تعذّر فتح القعدة. راجع الاتصال والكود وحاول تاني.");}
}
async function copyInvite() {
  const url = location.origin+location.pathname+"?room="+room.code;
  try { await navigator.clipboard.writeText(url); toast("تم نسخ رابط الدعوة 📋"); }
  catch { toast("رابط الدعوة: " + url); }
}
$("btnCreate").onclick=()=>enter(false);
$("btnJoin").onclick=()=>enter(true);
for(const b of document.querySelectorAll("[data-seat]")){
  b.onclick=()=>{
    const [team,role]=b.dataset.seat.split(":");
    send("seat",{team,role});
  };
}
$("btnReady").onclick=()=>send("ready");
$("btnStart").onclick=()=>send("start");
$("btnLeave").onclick=async()=>{
  if(!myPlayer()?.is_host)await send("leave");
  await bridge.leaveRoom();
};
$("btnCopyInvite").onclick = copyInvite;
$("btnCopyInvite2").onclick = copyInvite;
// Mirror the SQL normalization for immediate feedback. SQL decides legality.
function validClue(word) {
  const fold = w => w.replace(/[ًٌٍَُِّْٰٕٓٔـ]/g,"").replace(/[أإآٱ]/g,"ا")
    .replace(/ة/g,"ه").replace(/[ىئ]/g,"ي").replace(/ؤ/g,"و");
  const stem = w => {
    const x=w.replace(/^(وال|بال|كال|فال|لل|ال)/,"");
    if(x.length>=3)w=x;
    const y=w.replace(/(ون|ين|ات|ان|ها|هم|كم|نا|ه|ي)$/,"");
    return y.length>=3?y:w;
  };
  const a=fold(word);
  return word.length<=40 && /^[ء-غف-ي]{2,24}$/.test(a) && room.board.every(card=>{
    if(card.revealed)return true;
    const b=fold(card.word);
    return !(a.includes(b)||b.includes(a)||stem(a).includes(stem(b))||stem(b).includes(stem(a)));
  });
}
$("clueForm").onsubmit=async ev=>{
  ev.preventDefault();
  const word=$("clueWord").value.trim(),number=Number($("clueNumber").value);
  if(!validClue(word))return toast("اكتب كلمة عربية واحدة، ما تشبهش أي كلمة لسه مقفولة.");
  const before=room.current_clue;
  await send("clue",{word,number});
  if(room?.current_clue!==before)$("clueWord").value="";
};
$("btnConfirmGuess").onclick=()=>selected!=null&&send("guess",{index:selected});
$("btnEndTurn").onclick=()=>send("pass");
$("btnChallenge").onclick=()=>send("challenge");
$("btnWithdraw").onclick=()=>send("withdraw");
$("btnUphold").onclick=()=>send("uphold");
$("btnReset").onclick=()=>send("again");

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
  if(navigator.onLine)connect().catch(()=>{toast("تعذّر الاتصال بالقعدة. تقدر تستكشف اللوحة وتحاول تاني.");});
})();
