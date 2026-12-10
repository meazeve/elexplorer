import json,io,sys
sys.stdout=io.TextIOWrapper(sys.stdout.buffer,encoding="utf-8")
A=json.load(open("models/scenes/layout/interaction_anchors.json",encoding="utf-8"))
for a in A["anchors"]:
    if not a["id"].startswith("anc_d_"): continue
    b=a.get("binds") or {}
    rh=b.get("rhythm") or {}
    print(json.dumps({"id":a["id"],"kind":a["kind"],"wp":a.get("world_pos"),"r":a.get("radius"),"tier":a.get("tier"),
      "script":b.get("script") or b.get("script_first") or b.get("after_script"),
      "rhythm":{k:rh.get(k) for k in ("engine","bpm","duration_s","approach_s","pass_acc")} if rh else None,
      "requires":b.get("requires"),"readout":bool(b.get("readout")),
      "flag_solve":b.get("flags_on_solve"),"flag_pass":b.get("flags_on_pass"),
      "box3":(b.get("box_three") or {}).get("min") and [b["box_three"]["min"],b["box_three"]["max"]],
      "trig":b.get("trigger_id")},ensure_ascii=True))
