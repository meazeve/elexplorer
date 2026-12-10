"""核对 Lux3D 全部任务与积分消耗，输出可读摘要。"""
import json
import subprocess
import sys

CLI = r"C:/Users/pyz86/.workbuddy/skills/lux3d-cn/lux3d_client.py"

out = subprocess.run(
    [sys.executable, "-u", CLI, "list"],
    capture_output=True, text=True, encoding="utf-8", errors="replace",
)
txt = (out.stdout or "").strip()
try:
    d = json.loads(txt)
except Exception:
    print("解析失败:", txt[:400], out.stderr[:400])
    raise SystemExit(1)

items = d.get("items", [])
succ = [t for t in items if t.get("status") == 3]
fail = [t for t in items if t.get("status") == 4]
run = [t for t in items if t.get("status") == 1]
cred = sum(t.get("consumedCredits") or 0 for t in items)

print(f"总任务 {len(items)}｜成功 {len(succ)}｜失败 {len(fail)}｜进行中 {len(run)}")
print(f"累计消耗积分 {cred}")
print("--- 失败明细（0 积分不浪费） ---")
for t in fail:
    print(f"  taskId={t['taskId']}  type={t['taskType']}  积分={t.get('consumedCredits')}")
print("--- 成功明细 ---")
for t in succ:
    print(f"  taskId={t['taskId']}  type={t['taskType']}  积分={t.get('consumedCredits')}")

json.dump(d, open("tools/tasks.json", "w", encoding="utf-8"), ensure_ascii=False, indent=2)
print("已写入 tools/tasks.json")
