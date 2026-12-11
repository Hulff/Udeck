import argparse
import collections
import json
import time
import unicodedata
from urllib.request import Request, urlopen

from common import (
    KEY_FIELD,
    TASKS,
    build_eval_payload,
    expected_server_context,
    load_task,
    read_jsonl,
    validate_server_context,
)

ap = argparse.ArgumentParser()
ap.add_argument("--url", default="http://127.0.0.1:8080")
ap.add_argument("--test", required=True)
ap.add_argument("--fewshot", action="store_true")
ap.add_argument("--empty-think", action="store_true", help="explicitly disable thinking (already the album_intent default)")
ap.add_argument("--no-grammar", action="store_true")
ap.add_argument("--show", action="store_true", help="print mismatches")
ap.add_argument("--tasks", nargs="*", default=TASKS)
a = ap.parse_args()


def request_json(url, payload=None, *, timeout=30):
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    headers = {"Content-Type": "application/json"} if data is not None else {}
    req = Request(url, data=data, headers=headers)
    with urlopen(req, timeout=timeout) as response:
        return json.loads(response.read().decode("utf-8"))

def deacc(s): return "".join(c for c in unicodedata.normalize("NFD", s) if unicodedata.category(c) != "Mn")
def nstr(v): return None if v is None else deacc(v).casefold().strip()

def norm(task, o):
    o = json.loads(json.dumps(o))
    if task == "parse_query": return {k: nstr(v) for k, v in o.items()}
    o.pop("confidence", None)
    if task == "duplicate_verdict": o.pop("reason", None)
    if task == "chat_router":
        o.pop("clarification", None); o["query"] = nstr(o["query"])
    if task == "album_intent":
        s = o["slots"]
        for k in ("track", "album", "artist"): s[k] = nstr(s[k])
        if s.get("tracks"): s["tracks"] = [{"artist": nstr(x["artist"]), "title": nstr(x["title"])} for x in s["tracks"]]
        o["clarification"] = bool(o.get("clarification"))   # compara so se perguntou ou nao
    return o

cfg = {t: load_task(t) for t in a.tasks}
try:
    actual_server_context = validate_server_context(
        request_json(f"{a.url.rstrip('/')}/props", timeout=5),
        expected_server_context(),
    )
except (ValueError, OSError) as exc:
    raise SystemExit(str(exc)) from exc
print(f"Verified llama-server context: {actual_server_context} tokens.")
if a.empty_think:
    print("NOTE: --empty-think explicitly disables thinking; album_intent already uses this in production.")
st = collections.defaultdict(lambda: {"n": 0, "key": 0, "exact": 0, "bad": 0, "lat": []})
for r in read_jsonl(a.test):
    t = r["task"]
    if t not in cfg: continue
    c = cfg[t]
    body = build_eval_payload(
        t,
        c,
        r["input"],
        fewshot=a.fewshot,
        empty_think=a.empty_think,
        no_grammar=a.no_grammar,
    )
    t0 = time.perf_counter()
    out = request_json(f"{a.url}/v1/chat/completions", body, timeout=120)
    s = st[t]; s["n"] += 1; s["lat"].append((time.perf_counter() - t0) * 1000)
    try:
        pred = json.loads(out["choices"][0]["message"]["content"])
        s["key"] += pred.get(KEY_FIELD[t]) == r["label"].get(KEY_FIELD[t])
        ok = norm(t, pred) == norm(t, r["label"]); s["exact"] += ok
        if a.show and not ok:
            print(f"ERR [{t}] {r['input']}\n  esperado: {json.dumps(r['label'], ensure_ascii=False)}\n  obtido  : {json.dumps(pred, ensure_ascii=False)}")
    except (json.JSONDecodeError, KeyError, TypeError, ValueError):
        s["bad"] += 1
        if a.show: print(f"BAD [{t}] {r['input']}\n  saida: {str(out)[:300]}")

print(f"{'task':18} {'n':>4} {'key_acc':>8} {'exact':>7} {'bad':>4} {'p50ms':>7} {'p95ms':>7}")
allk = alle = alln = 0; alllat = []
for t, s in st.items():
    lat = sorted(s["lat"]); n = s["n"]
    print(f"{t:18} {n:>4} {s['key']/n:>8.1%} {s['exact']/n:>7.1%} {s['bad']:>4} {lat[n//2]:>7.0f} {lat[int(.95*(n-1))]:>7.0f}")
    allk += s["key"]; alle += s["exact"]; alln += n; alllat += lat
alllat.sort()
if alln: print(f"{'ALL':18} {alln:>4} {allk/alln:>8.1%} {alle/alln:>7.1%}      {alllat[alln//2]:>7.0f} {alllat[int(.95*(alln-1))]:>7.0f}")
