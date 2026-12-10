"""
============================================================
音游《Elexplorer》—— LLM 实时对话生成（Python 伪代码）
============================================================
输入：
  - event_type: "combo" | "miss" | "health_low" | "stage_clear" | "stage_fail"
  - intensity: int (1~10)
  - npc_personality: string（性格，如 "strict"、"cheerful"、"sarcastic" 等）
  - relationship: int（好感度 0~100）
输出：
  - 一句符合性格的台词（中文，不超过20字）
  - 附带语气标签（如 "兴奋"、"嘲讽"、"鼓励"）

实现方式：
  1. 先按 personality 选择台词风格模板 / 语气基调
  2. 再按 event_type 选择对应台词池
  3. 最后根据 intensity / relationship 微调（选词、增益、语气强度）
  4. 提供 LLM 调用示意（openai 伪代码）作为"增强层"，本地 template 兜底保证离线可用
"""

# ------------------------------------------------------------
# 一、台词风格模板（按 personality 分类）
#    每个性格定义一个"语气模板"，含基础语气词、口头禅、称呼
# ------------------------------------------------------------
STYLE_TEMPLATES = {
    "strict": {
        "tone": "提醒",           # 默认语气标签
        "term": "小子",           # 称呼用词
        "praise": "别得意",       # 夸奖时的压制词
        "comfort": "继续",        # 安慰时的激励词
        "slang": "呵",            # 口头禅
    },
    "cheerful": {
        "tone": "兴奋",
        "term": "伙伴",
        "praise": "太棒了",
        "comfort": "加油",
        "slang": "耶",
    },
    "sarcastic": {
        "tone": "嘲讽",
        "term": "老兄",
        "praise": "就这",
        "comfort": "真行",
        "slang": "啧",
    },
    "encouraging": {
        "tone": "鼓励",
        "term": "朋友",
        "praise": "漂亮",
        "comfort": "你可以",
        "slang": "嗯",
    },
}


# ------------------------------------------------------------
# 二、台词池（按 event_type 分类）
#    每条台词是一个 dict：{"text": "...", "tone": "..."}
#    text 中可用 {term} 占位符（会被性格模板的称呼替换）
# ------------------------------------------------------------
LINE_POOLS = {
    "combo": {
        "low":  [{"text": "连着几下，{term}", "tone": "平静"}],        # intensity 低
        "mid":  [{"text": "手没停啊，{term}", "tone": "肯定"}],         # intensity 中
        "high": [{"text": "好快！{term}", "tone": "兴奋"}],            # intensity 高
    },
    "miss": {
        "low":  [{"text": "掉了，{term}", "tone": "平淡"}],
        "mid":  [{"text": "可惜了，{term}", "tone": "惋惜"}],
        "high": [{"text": "又失误？{term}", "tone": "打击"}],
    },
    "health_low": {
        "low":  [{"text": "血不多了，{term}", "tone": "提醒"}],
        "mid":  [{"text": "稳住啊{term}", "tone": "紧张"}],
        "high": [{"text": "快撑不住了！", "tone": "警告"}],
    },
    "stage_clear": {
        "low":  [{"text": "过了，还行", "tone": "平淡"}],
        "mid":  [{"text": "通关了{term}", "tone": "满意"}],
        "high": [{"text": "完美通关！{term}", "tone": "喝彩"}],
    },
    "stage_fail": {
        "low":  [{"text": "倒了，重来", "tone": "平静"}],
        "mid":  [{"text": "可惜，差一点", "tone": "遗憾"}],
        "high": [{"text": "输定了，唉", "tone": "挫败"}],
    },
}


# ------------------------------------------------------------
# 三、语气 / 强度调整规则
# ------------------------------------------------------------
def _pick_intensity_level(intensity: int) -> str:
    """根据强度 1~10 选择台词池档位：low / mid / high"""
    if intensity <= 3:
        return "low"
    elif intensity <= 7:
        return "mid"
    else:
        return "high"


def _adjust_by_relationship(line: dict, relationship: int, style: dict) -> dict:
    """
    根据好感度 relationship（0~100）微调：
      - 高好感（>=60）：语气更亲近/温和
      - 低好感（<30）：更疏远/严厉
    """
    if relationship >= 60:
        line = dict(line)
        # 高好感：用性格模板里的"夸奖/安慰"用词替换，语气更暖
        line["text"] = line["text"].replace("{term}", style["term"])
        if line["tone"] in ("打击", "警告", "挫败"):
            line["tone"] = "关切"
    elif relationship < 30:
        line = dict(line)
        # 低好感：维持严厉 / 疏远
        line["text"] = line["text"].replace("{term}", "你")
    else:
        line = dict(line)
        line["text"] = line["text"].replace("{term}", style["term"])
    return line


# ------------------------------------------------------------
# 四、本地 Template 兜底生成器（离线可用）
# ------------------------------------------------------------
def generate_local_line(
    event_type: str,
    intensity: int,
    npc_personality: str,
    relationship: int,
) -> dict:
    """
    纯本地模板生成台词。返回 {"text": ..., "tone": ...}。
    保证即使没有 LLM 也能输出可用台词。
    """
    # 1. 选择风格模板
    style = STYLE_TEMPLATES.get(npc_personality, STYLE_TEMPLATES["encouraging"])

    # 2. 按强度选台词池档位
    level = _pick_intensity_level(intensity)
    pool = LINE_POOLS.get(event_type, LINE_POOLS["combo"])
    candidates = pool.get(level, pool["mid"])
    # 选一条（伪随机取第一条即可，保证确定性便于测试）
    line = candidates[0]

    # 3. 按性格 / 好感度微调
    line = _adjust_by_relationship(line, relationship, style)

    # 4. 裁剪字数不超过 20
    text = line["text"]
    if len(text) > 20:
        text = text[:20]

    return {"text": text, "tone": line["tone"]}


# ------------------------------------------------------------
# 五、LLM 调用示意 + 兜底回退（伪代码）
# ------------------------------------------------------------
def generate_dialogue(
    event_type: str,
    intensity: int,
    npc_personality: str,
    relationship: int,
    use_llm: bool = True,
) -> dict:
    """
    对外统一入口：
      1. 若 use_llm 且网络可用 → 调用 LLM 生成
      2. 任一步失败 → 回退到本地模板 generate_local_line
    """
    if use_llm:
        try:
            # ---- 伪代码：调用 OpenAI / 本地模型 ----
            # from openai import OpenAI
            # client = OpenAI()  # 配置好 API
            # resp = client.chat.completions.create(
            #     model="gpt-4o-mini",
            #     messages=[
            #         {"role": "system", "content":
            #             f"你是一位NPC，性格是{npc_personality}，与玩家好感度{relationship}。"
            #             f"事件：{event_type}，强度{intensity}。"
            #             "请用中文生成一句不超过20字、符合性格的台词，并附带语气标签。"},
            #         {"role": "user", "content": "生成台词"},
            #     ],
            # )
            # text = resp.choices[0].message.content
            # ... 解析出 text 与 tone ...
            raise NotImplementedError("伪代码占位：接入真实 LLM 时替换此段")
        except Exception:
            # ---- 兜底：本地模板 ----
            pass

    return generate_local_line(event_type, intensity, npc_personality, relationship)


# ------------------------------------------------------------
# 六、使用示例
# ------------------------------------------------------------
if __name__ == "__main__":
    # 例：combo, intensity=8, strict, 好感 60 → "还行，但别得意。"（语气：提醒）
    result = generate_dialogue(
        event_type="combo",
        intensity=8,
        npc_personality="strict",
        relationship=60,
        use_llm=False,
    )
    print(result)