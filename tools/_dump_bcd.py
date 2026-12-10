import json,io,sys
sys.stdout=io.TextIOWrapper(sys.stdout.buffer,encoding="utf-8")
A=json.load(open("models/scenes/layout/interaction_anchors.json",encoding="utf-8"))
W=json.load(open("models/scenes/layout/anchor_wiring.json",encoding="utf-8"))
wmap={}
for isl in W["islands"]:
    for e in isl["anchors"]:
        wmap[e["anchor_id"]]=e
for a in A["anchors"]:
    if a["id"].startswith("anc_a_"): continue
    b=a.get("binds") or {}
    w=wmap.get(a["id"],{})
    out={
      "id":a["id"],"kind":a["kind"],"wp":a.get("world_pos"),"r":a.get("radius"),"tier":a.get("tier"),
      "script":b.get("script") or b.get("script_first") or b.get("script_after"),
      "puzzle":b.get("puzzle"),"params":b.get("params"),"rhythm":({k:b["rhythm"][k] for k in ("bpm","duration_s","approach_s","pass_acc")} if b.get("rhythm") else None),
      "requires":b.get("requires"),"gates":b.get("gates"),"unlocks":b.get("unlocks"),
      "flag_solve":b.get("flags_on_solve"),"flag_pass":b.get("flags_on_pass"),"flag_read":b.get("flags_on_read"),
      "pickup":b.get("pickup"),"options":[o["id"] for o in b.get("options",[])] if b.get("options") else None,
      "trig":b.get("trigger_id"),"box3":(b.get("box_three") or {}).get("min") and [b["box_three"]["min"],b["box_three"]["max"]],
      "wiring_status":w.get("status"),"wiring_events":(w.get("wiring") or {}).get("events"),
    }
    print(json.dumps(out,ensure_ascii=True))
