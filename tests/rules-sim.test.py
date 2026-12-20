#!/usr/bin/env python3
"""Rules simulation for database.rules.json (guest-widened, local only).

Implements the RTDB rules subset used by this file: .read/.write cascade
(grant if any ancestor grants), .validate (all applicable must pass),
$wildcards, data/newData/root snapshots, auth.token claims, now.
Simulates the older Google-only policy separately from verified rankings.
Run: python3 tests/rules-sim.test.py
"""
import copy, json, pathlib, re, sys

HERE = pathlib.Path(__file__).resolve().parent
VARIANT_TEXT = (HERE.parent / "database.rules.json").read_text()
VARIANT = json.loads(VARIANT_TEXT)["rules"]
# Keep the original guest-widening audit scoped to the legacy branches.
legacy = {key: value for key, value in VARIANT.items() if key != 'verifiedLeaderboard'}
legacy_text = json.dumps(legacy)
google_only = legacy_text.replace(
    "(auth != null && (auth.token.firebase.sign_in_provider === 'google.com' || auth.token.firebase.sign_in_provider === 'anonymous'))",
    "(auth != null && auth.token.firebase.sign_in_provider === 'google.com')")

NOW = 1_800_000_000_000

class Snap:
    def __init__(self, root, path):
        self._root, self._path = root, path  # path: tuple of keys
    def _val(self):
        cur = self._root
        for k in self._path:
            if not isinstance(cur, dict) or k not in cur:
                return None
            cur = cur[k]
        return cur
    def exists(self): return self._val() is not None
    def val(self): return self._val()
    def child(self, name): return Snap(self._root, self._path + (str(name),))
    def parent(self): return Snap(self._root, self._path[:-1])
    def hasChildren(self, names):
        v = self._val()
        return isinstance(v, dict) and all(n in v for n in names)
    def isString(self): return isinstance(self._val(), str)
    def isNumber(self): return isinstance(self._val(), (int, float)) and not isinstance(self._val(), bool)
    def isBoolean(self): return isinstance(self._val(), bool)

class Auth:
    def __init__(self, uid, provider, email=None, verified=False):
        self.uid = uid
        self.token = _Obj({
            "email": email, "email_verified": verified,
            "firebase": _Obj({"sign_in_provider": provider}),
        })

class _Obj:
    def __init__(self, d): self.__dict__.update(d)

def eval_expr(expr, auth, data, new_data, root, variables):
    if isinstance(expr, bool):
        return expr
    py = expr
    py = py.replace("===", "==").replace("!==", "!=")
    py = re.sub(r"\btrue\b", "True", py)
    py = re.sub(r"\bfalse\b", "False", py)
    py = re.sub(r"\bnull\b", "None", py)
    py = py.replace("&&", " and ").replace("||", " or ")
    py = re.sub(r"!(?!=)", " not ", py)
    # JS string .length on .val() results and literals
    py = py.replace(".length", ".__len__()")  # JS string length
    py = re.sub(r"\$([A-Za-z]+)", r"var_\1", py)  # $wildcards -> identifiers
    env = {"auth": auth, "data": data, "newData": new_data, "root": root, "now": NOW}
    env.update({"var_" + k[1:]: v for k, v in variables.items()})
    try:
        return bool(eval(py, {"__builtins__": {}}, env))
    except Exception:
        return False  # rules errors deny, like RTDB

def rule_nodes(rules, path):
    """Yield (node, variables) from root to the target, following wildcards."""
    node, variables = rules, {}
    yield node, dict(variables)
    for seg in path:
        if not isinstance(node, dict):
            return
        if seg in node:
            node = node[seg]
        else:
            wild = [k for k in node if k.startswith("$")]
            if not wild:
                return
            # prefer a named wildcard over $other
            wild.sort(key=lambda k: k == "$other")
            variables[wild[0]] = seg
            node = node[wild[0]]
        yield node, dict(variables)

def set_path(tree, path, value):
    tree = copy.deepcopy(tree)
    cur = tree
    for seg in path[:-1]:
        cur = cur.setdefault(seg, {})
    if value is None:
        cur.pop(path[-1], None)
    else:
        cur[path[-1]] = copy.deepcopy(value)
    return tree

def can(rules, tree, auth, op, path, value=None):
    path = tuple(path)
    new_tree = set_path(tree, path, value) if op == "write" else tree
    granted = False
    for depth, (node, variables) in enumerate(rule_nodes(rules, path)):
        if not isinstance(node, dict):
            continue
        sub = path[:depth]
        expr = node.get("." + op)
        if expr is not None and eval_expr(
            expr, auth, Snap(tree, sub), Snap(new_tree, sub), Snap(tree, ()), variables
        ):
            granted = True
    if not granted or op == "read":
        return granted
    # .validate: every applicable validate at/under the write path must pass
    # (deletes skip validation in RTDB).
    if value is None:
        return True
    def check_validates(node, variables, sub):
        if not isinstance(node, dict):
            return True
        expr = node.get(".validate")
        if expr is not None and not eval_expr(
            expr, auth, Snap(tree, sub), Snap(new_tree, sub), Snap(tree, ()), variables
        ):
            return False
        val = Snap(new_tree, sub).val()
        if isinstance(val, dict):
            for k in val:
                child_node, child_vars = None, dict(variables)
                if k in node:
                    child_node = node[k]
                else:
                    wild = [w for w in node if w.startswith("$")]
                    if wild:
                        wild.sort(key=lambda w: w == "$other")
                        child_vars[wild[0]] = k
                        child_node = node[wild[0]]
                if child_node is not None and not check_validates(child_node, child_vars, sub + (k,)):
                    return False
        return True
    # validates on ancestors of the write path also apply in RTDB
    for depth, (node, variables) in enumerate(rule_nodes(rules, path)):
        sub = path[:depth]
        if depth < len(path):
            if isinstance(node, dict) and node.get(".validate") is not None:
                if not eval_expr(node[".validate"], auth, Snap(tree, sub),
                                 Snap(new_tree, sub), Snap(tree, ()), variables):
                    return False
        else:
            if not check_validates(node, variables, sub):
                return False
    return True

# ── fixture ──
HOST_G, GUEST, GUEST2, OTHER_G = "google-host", "guest-1", "guest-2", "google-other"
META = {"roomCode": "AB12", "gameType": "eqlib7", "phase": "lobby", "round": 0,
        "hostSessionId": HOST_G, "createdAt": NOW - 1000, "updatedAt": NOW - 1000}
PLAYER = {"name": "لاعب", "isHost": False, "isConnected": True,
          "lastSeen": NOW - 1000, "score": 0, "status": "ready", "turnOrder": 1}
TREE = {"rooms": {"AB12": {
            "meta": META,
            "players": {HOST_G: dict(PLAYER, isHost=True, turnOrder=0), GUEST: dict(PLAYER)},
            "publicState": {"ready": True},
            "privateState": {HOST_G: {"role": "x"}, GUEST: {"role": "y"}},
            "actions": {"a1": {"actionId": "a1", "type": "hello", "playerSessionId": GUEST,
                               "round": 0, "phase": "lobby", "timestamp": NOW - 500}},
            "hostState": {"version": 1, "updatedAt": NOW - 1000, "snapshot": "{}"},
        }},
        "users": {HOST_G: {"profile": {"name": "مضيف", "updatedAt": NOW - 1000}}},
        "leaderboard": {"overall": {HOST_G: {"name": "مضيف", "wins": 3, "played": 5}}},
        "adminLog": {}}

anon = Auth(GUEST, "anonymous")
anon_host_tree = copy.deepcopy(TREE)
anon_host_tree["rooms"]["AB12"]["meta"] = dict(META, hostSessionId=GUEST)
anon2 = Auth(GUEST2, "anonymous")
google = Auth(HOST_G, "google.com", "host@example.com", True)
google_other = Auth(OTHER_G, "google.com", "other@example.com", True)
admin = Auth("admin-uid", "google.com", "gamiez02@gmail.com", True)
email_pw = Auth("email-uid", "password", "e@example.com", True)

passed = 0
def check(name, actual, expected):
    global passed
    assert actual == expected, f"FAIL {name}: got {actual}, want {expected}"
    passed += 1
    print(f"  ✓ {name} -> {'allow' if expected else 'deny'}")

R = VARIANT
print("anonymous guest in a room (player paths)")
check("guest reads meta", can(R, TREE, anon, "read", ["rooms", "AB12", "meta"]), True)
check("guest reads players", can(R, TREE, anon, "read", ["rooms", "AB12", "players"]), True)
check("guest reads publicState", can(R, TREE, anon, "read", ["rooms", "AB12", "publicState"]), True)
check("guest writes own player record", can(R, TREE, anon, "write",
      ["rooms", "AB12", "players", GUEST], dict(PLAYER, name="ضيف")), True)
check("guest heartbeat lastSeen", can(R, TREE, anon, "write",
      ["rooms", "AB12", "players", GUEST, "lastSeen"], NOW), True)
check("guest presence isConnected", can(R, TREE, anon, "write",
      ["rooms", "AB12", "players", GUEST, "isConnected"], True), True)
check("guest submits own action", can(R, TREE, anon, "write",
      ["rooms", "AB12", "actions", "a2"],
      {"actionId": "a2", "type": "move", "playerSessionId": GUEST, "round": 0,
       "phase": "lobby", "timestamp": NOW}), True)
check("guest reads own privateState", can(R, TREE, anon, "read",
      ["rooms", "AB12", "privateState", GUEST]), True)
check("guest creates new room meta (host=self)", can(R, TREE, anon, "write",
      ["rooms", "ZZ99", "meta"], dict(META, roomCode="ZZ99", hostSessionId=GUEST)), True)

print("anonymous guest as host")
check("guest host writes publicState", can(R, anon_host_tree, anon, "write",
      ["rooms", "AB12", "publicState"], {"ready": False}), True)
check("guest host writes hostState", can(R, anon_host_tree, anon, "write",
      ["rooms", "AB12", "hostState"],
      {"version": 2, "updatedAt": NOW, "snapshot": "{}"}), True)
check("guest host writes timer", can(R, anon_host_tree, anon, "write",
      ["rooms", "AB12", "timer"],
      {"phaseId": "lobby", "startedAt": NOW, "durationMs": 0, "endsAt": 0,
       "pausedRemainingMs": 0, "status": "idle"}), True)
check("guest host writes another player's privateState", can(R, anon_host_tree, anon, "write",
      ["rooms", "AB12", "privateState", HOST_G], {"role": "z"}), True)
check("guest host reads actions", can(R, anon_host_tree, anon, "read",
      ["rooms", "AB12", "actions"]), True)

print("anonymous guest protections preserved")
check("guest cannot read other's privateState", can(R, TREE, anon, "read",
      ["rooms", "AB12", "privateState", HOST_G]), False)
check("guest non-host cannot write publicState", can(R, TREE, anon, "write",
      ["rooms", "AB12", "publicState"], {"hacked": True}), False)
check("guest cannot write another player record", can(R, TREE, anon, "write",
      ["rooms", "AB12", "players", HOST_G], dict(PLAYER, score=99)), False)
check("guest cannot forge action as another player", can(R, TREE, anon, "write",
      ["rooms", "AB12", "actions", "a3"],
      {"actionId": "a3", "type": "move", "playerSessionId": HOST_G, "round": 0,
       "phase": "lobby", "timestamp": NOW}), False)
check("guest cannot list all rooms", can(R, TREE, anon, "read", ["rooms"]), False)
check("guest player shape validation still applies", can(R, TREE, anon, "write",
      ["rooms", "AB12", "players", GUEST], {"name": "x"}), False)

print("anonymous guest: own stats / leaderboard allowed, others + admin denied")
check("guest writes own users/{uid}", can(R, TREE, anon, "write",
      ["users", GUEST], {"totals": {"played": 1, "wins": 1}}), True)
check("guest writes own users profile", can(R, TREE, anon, "write",
      ["users", GUEST, "profile"], {"name": "ضيف", "provider": "anonymous", "updatedAt": NOW}), True)
check("profile with deviceId uuid allowed", can(R, TREE, anon, "write",
      ["users", GUEST, "profile"],
      {"name": "ضيف", "provider": "anonymous", "updatedAt": NOW,
       "deviceId": "123e4567-e89b-42d3-a456-426614174000"}), True)
check("profile with oversized deviceId denied", can(R, TREE, anon, "write",
      ["users", GUEST, "profile"],
      {"name": "ضيف", "provider": "anonymous", "updatedAt": NOW,
       "deviceId": "x" * 200}), False)
check("guest cannot write another's users/{uid}", can(R, TREE, anon, "write",
      ["users", HOST_G, "totals"], {"played": 0, "wins": 0}), False)
check("guest reads users/{uid} (same as google)", can(R, TREE, anon, "read", ["users", HOST_G]), True)
check("guest writes own leaderboard entry", can(R, TREE, anon, "write",
      ["leaderboard", "overall", GUEST], {"name": "ضيف", "wins": 1, "played": 1}), True)
check("guest writes own per-game leaderboard entry", can(R, TREE, anon, "write",
      ["leaderboard", "eqlib7", GUEST], {"name": "ضيف", "wins": 1, "played": 1}), True)
check("guest cannot write another's leaderboard entry", can(R, TREE, anon, "write",
      ["leaderboard", "overall", HOST_G], {"name": "x", "wins": 9, "played": 9}), False)
check("guest reads leaderboard", can(R, TREE, anon, "read",
      ["leaderboard", "overall"]), True)
check("guest cannot write adminLog", can(R, TREE, anon, "write",
      ["adminLog", "e1"], {"action": "x", "target": "y", "at": NOW}), False)
check("guest cannot read adminLog", can(R, TREE, anon, "read", ["adminLog"]), False)


print("guest: gold/moon rooms + host failover takeover")
check("guest Phase 20 ranking", can(R, TREE, anon, "write",
      ["leaderboard", "phase20", GUEST], {"name": "ضيف", "wins": 1, "played": 1}), True)
for gt in ["gold", "moon", "phase10", "phase20", "village", "marsad"]:
    check(f"guest creates {gt} room meta", can(R, TREE, anon, "write",
          ["rooms", "ZZ98", "meta"], dict(META, roomCode="ZZ98", gameType=gt, hostSessionId=GUEST)), True)
stale = copy.deepcopy(TREE)
stale["rooms"]["AB12"]["players"][HOST_G] = dict(PLAYER, isHost=True, isConnected=False, lastSeen=NOW - 60000)
check("guest takes over hostSessionId (old host disconnected)", can(R, stale, anon, "write",
      ["rooms", "AB12", "meta", "hostSessionId"], GUEST), True)
check("guest cannot take over from connected fresh host", can(R, TREE, anon, "write",
      ["rooms", "AB12", "meta", "hostSessionId"], GUEST), False)
check("guest2 cannot take over as someone else", can(R, stale, anon2, "write",
      ["rooms", "AB12", "meta", "hostSessionId"], GUEST), False)

print("google player unchanged")
check("google reads meta", can(R, TREE, google, "read", ["rooms", "AB12", "meta"]), True)
check("google host writes publicState", can(R, TREE, google, "write",
      ["rooms", "AB12", "publicState"], {"ready": False}), True)
check("google writes own users/{uid}", can(R, TREE, google, "write",
      ["users", HOST_G, "totals"], {"played": 6, "wins": 4}), True)
check("google writes own leaderboard entry", can(R, TREE, google, "write",
      ["leaderboard", "overall", HOST_G], {"name": "مضيف", "wins": 4, "played": 6}), True)
check("google reads leaderboard", can(R, TREE, google, "read", ["leaderboard", "overall"]), True)
check("google cannot write another's users/{uid}", can(R, TREE, google_other, "write",
      ["users", HOST_G, "totals"], {"played": 0, "wins": 0}), False)
check("google cannot read other's privateState", can(R, TREE, google_other, "read",
      ["rooms", "AB12", "privateState", GUEST]), False)
check("google non-admin cannot read all rooms", can(R, TREE, google, "read", ["rooms"]), False)

print("admin unchanged")
check("admin reads all rooms", can(R, TREE, admin, "read", ["rooms"]), True)
check("admin reads all users", can(R, TREE, admin, "read", ["users"]), True)
check("admin writes adminLog", can(R, TREE, admin, "write",
      ["adminLog", "e1"], {"action": "ban", "target": GUEST, "at": NOW}), True)
check("admin reads leaderboard root", can(R, TREE, admin, "read", ["leaderboard"]), True)

print("unauthenticated + other providers denied")
for label, who in [("unauthenticated", None), ("email/password", email_pw)]:
    check(f"{label} cannot read meta", can(R, TREE, who, "read", ["rooms", "AB12", "meta"]), False)
    check(f"{label} cannot write player", can(R, TREE, who, "write",
          ["rooms", "AB12", "players", "x"], dict(PLAYER)), False)
    check(f"{label} cannot read leaderboard", can(R, TREE, who, "read",
          ["leaderboard", "overall"]), False)
    check(f"{label} cannot read users", can(R, TREE, who, "read", ["users", HOST_G]), False)

print("Google-only simulation and guest scope")
pub = json.loads(google_only)
check("Google-only: guest cannot read meta", can(pub, TREE, anon, "read", ["rooms", "AB12", "meta"]), False)
check("Google-only: google still reads meta", can(pub, TREE, google, "read", ["rooms", "AB12", "meta"]), True)
assert "anonymous" not in google_only
assert legacy_text.count("anonymous") == 22
assert legacy_text.count("google.com") == 30
assert legacy["adminLog"] == pub["adminLog"]
for key in (".read", ".write"):
    assert legacy["rooms"][key] == pub["rooms"][key]
passed += 1

print("Verified standings are read-only for players")
for title in VARIANT["verifiedLeaderboard"]:
    path = ["verifiedLeaderboard", title]
    for who, label in [(anon, "guest"), (google, "Google")]:
        check(f"{label} reads {title}", can(R, TREE, who, "read", path), True)
        check(f"{label} cannot forge {title}", can(R, TREE, who, "write", path + [who.uid],
              {"name": "ضيف", "played": 1, "wins": 1}), False)
    check(f"unauthenticated cannot read {title}", can(R, TREE, None, "read", path), False)

print(f"\nALL {passed} RULES CHECKS PASSED")
