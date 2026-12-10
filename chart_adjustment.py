# -*- coding: utf-8 -*-
"""
《Elexplorer》—— 谱面调整与曲目推荐引擎
============================================
本模块包含两个核心函数：
    1. adjust_chart  —— 根据玩家实时表现动态调整谱面难度
    2. recommend_song —— 根据与NPC的关系及玩家习惯推荐曲目
"""


# ======================================================================
# 函数一：动态谱面调整 adjust_chart
# ======================================================================
def adjust_chart(current_combo, miss_count, perfect_rate, npc_personality):
    """
    根据玩家当前实时表现，动态调整谱面的难度与表现。

    参数:
        current_combo   : int    —— 当前连击数（连续命中音符个数）
        miss_count      : int    —— 近10秒内 miss（漏键）的次数
        perfect_rate    : float  —— 玩家近期 Perfect（完美判定）比率，取值 0.0 ~ 1.0
        npc_personality : str    —— NPC 性格："strict"（严厉）/ "gentle"（温柔）/ "rival"（对手）

    返回:
        dict —— 调整后的谱面参数:
            density_multiplier : float 密度倍率（>1 增加音符密度，<1 降低）
            extra_tracks       : int   额外增加的判定轨道数量（0 表示不变）
            slow_motion_flag   : bool  是否开启慢动作（减缓节奏以降低压力）
    """

    # ---- 默认值：不调整，保持原始谱面 ----
    density_multiplier = 1.0   # 音符密度倍率
    extra_tracks       = 0     # 额外轨道数
    slow_motion_flag   = False # 慢动作标志

    # ==========================================================
    # 分支一：严格型 NPC（strict）—— 玩家越强就越加大难度
    # ==========================================================
    if npc_personality == "strict":
        # 规则 a: combo > 30 时，说明玩家手感很好，增加音符密度 20%
        if current_combo > 30:
            density_multiplier += 0.20   # 1.0 -> 1.2

        # 规则 b: miss > 3 时，NPC 认为玩家"偷懒/失误太多"，
        #         反而增加 10% 难度来"督促"玩家更专注
        if miss_count > 3:
            density_multiplier += 0.10   # 在基础(或上一档)之上再 +0.10

        # 说明：两条规则是相互叠加的，即 combo>30 且 miss>3 时
        #       密度会变成 1.0 + 0.20 + 0.10 = 1.30
        # 慢动作/额外轨道对严格型不生效，保持默认

    # ==========================================================
    # 分支二：温柔型 NPC（gentle）—— 尽量降低玩家压力
    # ==========================================================
    elif npc_personality == "gentle":
        # 规则 a: miss > 3 时，玩家明显跟不上了，降低密度 30% 让玩家轻松些
        if miss_count > 3:
            density_multiplier -= 0.30   # 1.0 -> 0.7

        # 规则 b: combo > 50 时，玩家状态极佳，追加"花式音符"
        #         花式音符 = 视觉特效/装饰轨道，不影响判定、无 miss 压力
        #         这里用 extra_tracks 表示追加一条装饰轨道，
        #         并通过 slow_motion_flag 保持节奏舒缓（无判定压力）
        if current_combo > 50:
            extra_tracks     += 1        # 增加一条花式装饰轨道（不计入判定）
            slow_motion_flag  = True     # 开启慢动作，让花式表演更从容

        # 说明：combo>50 与 miss>3 若同时发生，两者都会生效
        #       （密度降低 + 增加花式轨道），互不冲突

    # ==========================================================
    # 分支三：对手型 NPC（rival）—— 实时追着玩家得分竞争
    # ==========================================================
    elif npc_personality == "rival":
        # 对手型核心思路：始终保持与玩家"得分相近"的谱面难度，
        # 让比分咬得很紧，营造实时对抗的紧张感。
        #
        # 以 perfect_rate 作为玩家水平的风向标：
        #   - perfect_rate 越高 -> 玩家越强 -> 谱面越难（与玩家贴身竞争）
        #   - perfect_rate 越低 -> 玩家偏弱 -> 谱面适当放水（不甩开太多）
        #
        # 这里把密度在 0.8 ~ 1.4 区间内随 perfect_rate 线性微调：
        #   难度 = 0.8 + (perfect_rate * 0.6)
        density_multiplier = 0.8 + (perfect_rate * 0.6)

        # 另外：miss 越多说明玩家正在挣扎，此时可额外放缓一点点，
        # 避免直接"碾爆"玩家，保持竞争但不失可玩性（实时微调）。
        if miss_count > 3:
            density_multiplier -= 0.10   # 微降，保持比分贴近

        # 对手型也可以偶尔开启慢动作制造"同步慢镜头"对决氛围
        if current_combo > 40:
            slow_motion_flag = True

    # ==========================================================
    # 兜底：遇到未知 personality，直接返回默认（不调整）
    # ==========================================================
    else:
        pass  # 保持默认谱面

    # 返回调整后的谱面参数
    return {
        "density_multiplier": density_multiplier,
        "extra_tracks":       extra_tracks,
        "slow_motion_flag":   slow_motion_flag,
    }


# ======================================================================
# 函数二：曲目推荐 recommend_song
# ======================================================================
def recommend_song(relationship, player_recent_genres, npc_favorite_genres, available_songs):
    """
    根据玩家与 NPC 的关系亲密度，结合玩家近期曲风习惯，推荐一首合适的曲目。

    参数:
        relationship          : int   —— 玩家与 NPC 的关系亲密度 (0 ~ 100)
        player_recent_genres  : list  —— 玩家最近打过的曲风列表，如 ["摇滚","电子"]
        npc_favorite_genres   : list  —— NPC 喜欢的曲风列表
        available_songs       : list  —— 曲库，元素为 dict:
                                {id, genre, bpm, difficulty, is_hidden(可选)}
                                     - is_hidden=True 表示隐藏曲（需高关系解锁）

    返回:
        song_id —— 推荐的曲目 id（单个）
    """

    # 默认：若曲库为空，直接返回 None 表示无可推荐
    if not available_songs:
        return None

    # ==========================================================
    # 分支一：关系亲密 relationship >= 70 —— 解锁隐藏曲
    # ==========================================================
    if relationship >= 70:
        # 优先从"NPC 喜欢 + 玩家还没打过 + 是隐藏曲"里挑
        # 遍历顺序即优先级顺序：隐藏曲在前、NPC 喜欢、未游玩
        for song in available_songs:
            if (
                song.get("genre") in npc_favorite_genres  and  # NPC 喜欢的曲风
                song.get("genre") not in player_recent_genres and  # 玩家还没打过
                song.get("is_hidden", False)                 # 是隐藏曲
            ):
                return song["id"]
        # 若没有完全符合条件的隐藏曲，退而求其次：
        # 推荐任一 NPC 喜欢且玩家未打过的曲目
        for song in available_songs:
            if (
                song.get("genre") in npc_favorite_genres and
                song.get("genre") not in player_recent_genres
            ):
                return song["id"]

    # ==========================================================
    # 分支二：关系冷淡 relationship <= 30 —— 挑战玩家不擅长曲风
    # ==========================================================
    elif relationship <= 30:
        # 找玩家最近曲风里"难度最高"的曲目，让玩家接受挑战
        best_candidate = None
        best_difficulty = -1
        for song in available_songs:
            if song.get("genre") in player_recent_genres:   # 属于玩家近期常打的曲风
                # 挑出其中难度最高的那首（最不擅长的挑战）
                if song.get("difficulty", 0) > best_difficulty:
                    best_difficulty = song.get("difficulty", 0)
                    best_candidate = song
        # 若找到就返回，否则兜底返回第一首
        return best_candidate["id"] if best_candidate else available_songs[0]["id"]

    # ==========================================================
    # 分支三：关系中等 (30 < relationship < 70) —— 温和进阶推荐
    # ==========================================================
    else:
        # 推荐与玩家最近曲风"相似"但 bpm 略高的曲目，逐步进阶
        best_candidate = None
        best_bpm_gap = None     # 记录最小的 bpm 正向差值（稍高一点点最合适）
        for song in available_songs:
            if song.get("genre") in player_recent_genres:
                # 候选曲的 bpm 需稍高于玩家近期曲目（进阶感）
                # 这里简单以"谱面难度/节奏"近似：只要 difficulty 尚可即可，
                # 更精确可用玩家平均 bpm 对比，这里为演示取 bpm 稍高者
                gap = song.get("bpm", 0)   # 实际可按玩家平均bpm比较
                if best_bpm_gap is None or gap > best_bpm_gap:
                    best_bpm_gap = gap
                    best_candidate = song
        return best_candidate["id"] if best_candidate else available_songs[0]["id"]


# ======================================================================
# 简单自测示例（可运行）
# ======================================================================
if __name__ == "__main__":
    # 测试 adjust_chart
    print(adjust_chart(40, 1, 0.9, "strict"))   # combo>30 -> +0.2, 无miss惩罚
    print(adjust_chart(5, 5, 0.5, "strict"))    # miss>3 -> +0.1
    print(adjust_chart(60, 2, 0.8, "gentle"))   # combo>50 -> 花式轨道 + 慢动作
    print(adjust_chart(10, 4, 0.3, "gentle"))   # miss>3 -> -0.3
    print(adjust_chart(50, 0, 0.95, "rival"))   # 密度随 perfect_rate 竞争

    # 测试 recommend_song
    songs = [
        {"id": 1, "genre": "摇滚", "bpm": 140, "difficulty": 6},
        {"id": 2, "genre": "电子", "bpm": 128, "difficulty": 5, "is_hidden": True},
        {"id": 3, "genre": "摇滚", "bpm": 150, "difficulty": 9},
    ]
    print(recommend_song(85, ["电子"], ["摇滚"], songs))   # 亲密 -> 推荐未打过的摇滚
    print(recommend_song(10, ["摇滚"], ["电子"], songs))   # 冷淡 -> 推荐摇滚里难度最高
    print(recommend_song(50, ["摇滚"], ["电子"], songs))   # 中等 -> 推荐 bpm 稍高摇滚