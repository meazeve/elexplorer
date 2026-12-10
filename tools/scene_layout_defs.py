"""4 座岛的场景布局定义（纯数据，无 bpy 依赖，可被普通 python 导入/导出）。

坐标约定
  - 单位：米。岛顶面 y=0（与 adventure/world.js 的 home 岛一致：radius 7.5）。
  - 岛心为原点；+Y 为"南/玩家来向"（相机与玩家从 +Y 看向 -Y），-Y 为"北/纵深"。
  - 组件的 pos=[x, y] 为水平坐标（岛面高度由基岩决定，组件底面贴 y=0）。
  - yaw 单位度，绕竖直轴，0 = 正面朝 +Y。

文件用途
  1) `python tools/scene_layout.py dump` 之外的普通脚本可读它生成
     models/scenes/layout/<island>.json（交付物）。
  2) Blender 脚本 tools/scene_layout.py 直接 import 本模块搭场景。

placeholder 规则
  只有 models/scene_components/<id>.glb 存在时才用真 3D 资产；否则用程序化
  占位几何（box/cyl），并在 JSON 与报告里标 "placeholder": true。
"""

# 调色板（与全项目风格锚一致）
STONE = (0.106, 0.137, 0.251)      # #1b2340 靛蓝石
STONE_DARK = (0.060, 0.078, 0.150)
CYAN = (0.435, 0.902, 1.000)       # #6fe6ff 辉光青
BRASS = (0.690, 0.550, 0.340)
WOOD = (0.350, 0.230, 0.150)
WOOD_LIGHT = (0.480, 0.330, 0.210)
MARBLE = (0.620, 0.640, 0.700)

# 基岩：优先用真资产 s1/s2/s3；否则退回既有 island_platform.glb
BASE_ROCK_FALLBACK = "models/island/island_platform.glb"
BASE_TOP_RADIUS = 7.5            # 岛顶平盘半径（world.js home 岛）

ISLANDS = {
    # ================================================================ A 学者岛
    "island_a_library": {
        "title": "A 学者岛 · 失声图书馆",
        "concept": "assets/concept/11_library_of_lost_sound.png",
        "base": {"id": "s2_island_mid", "variant_ids": ["s2_island_mid", "s1_island_tall"],
                 "fallback": BASE_ROCK_FALLBACK, "top_radius": 7.90,
                 "target_height": 8.10},
        "camera": {"azimuth": 34, "elev": 21, "lens": 46},
        "staff_path": {"width": 5.6, "y_from": 6.6, "y_to": -1.4, "z": 0.03},
        "props": [
            # 图书馆中枢：巨型黄铜节拍器，R3 移到东南侧 (3.6,3.8)，让出中轴出口与 anc_a_metronome
            {"id": "a2_giant_metronome", "pos": [3.6, 3.8], "yaw": 0, "height": 5.4,
             "placeholder": {"shape": "box", "size": [1.5, 1.5, 5.4], "color": BRASS},
             "note": "图书馆中枢：梯形黄铜节拍器本体（R3 移出中轴，占位为立箱）"},
            # 哥特书架回廊：R3 起只保留左侧 1 个真书架（消除重复发光梯子）；右/后改矮件占位
            {"id": "a1_bookshelf_corridor", "pos": [-2.9, -2.6], "yaw": 6, "height": 4.2,
             "placeholder": {"shape": "box", "size": [1.2, 3.2, 4.2], "color": WOOD},
             "note": "左侧书架回廊模块（唯一保留的真件，含烘焙梯子）"},
            {"id": "a1_bookshelf_low#2", "pos": [2.9, -2.6], "yaw": -6, "height": 1.5,
             "placeholder": {"shape": "box", "size": [1.2, 2.4, 1.5], "color": WOOD},
             "note": "右侧低矮书架占位（无发光横档，避免重复梯子）"},
            {"id": "a1_bookshelf_low#3", "pos": [-2.6, -5.6], "yaw": 10, "height": 1.5,
             "placeholder": {"shape": "box", "size": [1.1, 2.0, 1.5], "color": WOOD},
             "note": "左后低矮书架占位（无发光横档，避免重复梯子）"},
            # 悬浮发光乐谱：环绕节拍器上部（#1 抬高到 3.0，避免吞锚点 anc_a_sheet_1）
            {"id": "a3_score_sheet", "pos": [-1.9, -0.2], "yaw": 18, "height": 1.2,
             "z_offset": 3.0,
             "placeholder": {"shape": "box", "size": [1.2, 0.06, 1.2], "color": CYAN,
                             "emission": CYAN},
             "note": "悬浮乐谱 1（自发光，R3 抬高消除 P1）"},
            {"id": "a3_score_sheet#2", "pos": [1.85, -0.6], "yaw": -22, "height": 1.0,
             "z_offset": 3.3,
             "placeholder": {"shape": "box", "size": [1.0, 0.06, 1.0], "color": CYAN,
                             "emission": CYAN},
             "note": "悬浮乐谱 2（自发光）"},
            {"id": "a3_score_sheet#3", "pos": [0.3, -3.9], "yaw": 6, "height": 0.9,
             "z_offset": 4.0,
             "placeholder": {"shape": "box", "size": [0.9, 0.06, 0.9], "color": CYAN,
                             "emission": CYAN},
             "note": "悬浮乐谱 3（自发光）"},
            # 读者书桌 + 烛台
            {"id": "a4_reading_desk", "pos": [3.6, 1.4], "yaw": -28, "height": 1.0,
             "placeholder": {"shape": "box", "size": [1.6, 0.9, 1.0], "color": WOOD_LIGHT},
             "note": "读者书桌（占位为矮箱）"},
        ],
    },
    # ================================================================ B 市井岛
    "island_b_street": {
        "title": "B 市井岛 · 街角舞台",
        "concept": "assets/concept/12_street_corner_stage.png",
        "base": {"id": "s3_island_flat", "variant_ids": ["s3_island_flat", "s2_island_mid", "s1_island_tall"],
                 "fallback": BASE_ROCK_FALLBACK, "top_radius": 7.90,
                 "target_height": 6.65},
        "camera": {"azimuth": 30, "elev": 18, "lens": 44},
        "staff_path": {"width": 6.4, "y_from": 6.8, "y_to": -0.6, "z": 0.03},
        "props": [
            # 木质街角舞台（真资产：3.0→5.4m 宽，含台阶）
            # R3 移到岛南侧 (0,3.45)：5.4m 进深舞台在原位同时吞出口 (0,-1.15) 与 3 个玩法锚点；
            # 移到 +Y 后锚点落在舞台南侧空地，出口清空，鼓/打碟台因不在新台面而落地
            {"id": "b1_wooden_stage", "pos": [0.0, 3.45], "yaw": 0, "height": 3.4,
             "allow_overlap": True,
             "placeholder": {"shape": "box", "size": [5.4, 4.0, 0.65], "color": WOOD},
             "note": "木质街角舞台（真资产，含台阶；台面高度由射线实测）"},
            # 架子鼓：站在舞台台面上
            {"id": "b2_drum_kit", "pos": [-1.5, 2.85], "yaw": 24, "height": 1.7,
             "on": "b1_wooden_stage", "allow_overlap": True,
             "placeholder": {"shape": "box", "size": [1.8, 1.6, 1.7], "color": WOOD_LIGHT},
             "note": "架子鼓组（占位，R3 随舞台 +5.45m 回到台面）"},
            # 打碟台：站在舞台台面上
            {"id": "b4_dj_console", "pos": [1.7, 3.85], "yaw": -26, "height": 1.1,
             "on": "b1_wooden_stage", "allow_overlap": True,
             "placeholder": {"shape": "box", "size": [2.0, 1.0, 1.1], "color": STONE_DARK},
             "note": "互动打碟台（占位，R3 随舞台 +5.45m 回到台面）"},
            # 涂鸦音符砖墙：北侧背景墙（含灯泡串）
            {"id": "b3_graffiti_wall", "pos": [0.0, -6.0], "yaw": 0, "height": 3.6,
             "placeholder": {"shape": "box", "size": [7.4, 0.5, 3.6], "color": STONE},
             "note": "涂鸦音符砖墙（北侧背景，占位为薄墙）"},
            # 灯泡串：墙上两排小发光球（复用 b3 语义，单独占位）
            {"id": "b3_bulbs", "pos": [0.0, -5.7], "yaw": 0, "height": 0.16,
             "z_offset": 2.9, "allow_overlap": True,
             "placeholder": {"shape": "box", "size": [6.6, 0.16, 0.16], "color": CYAN,
                             "emission": CYAN},
             "note": "墙上灯泡串（自发光条）"},
        ],
    },
    # ================================================================ C 休整岛
    "island_c_tavern": {
        "title": "C 休整岛 · 回声酒馆",
        "concept": "assets/concept/13_echo_tavern.png",
        "base": {"id": "s2_island_mid", "variant_ids": ["s2_island_mid", "s1_island_tall"],
                 "fallback": BASE_ROCK_FALLBACK, "top_radius": 7.90,
                 "target_height": 7.30},
        "camera": {"azimuth": 26, "elev": 19, "lens": 44},
        "staff_path": {"width": 4.6, "y_from": 6.4, "y_to": 0.2, "z": 0.03},
        "props": [
            # 木质吧台（真资产：2.4→4.2m 宽，L 形含酒架，进深同宽）
            # R3 北移到 (0,2.5)：原 (0,-3) 4.1m 进深同时吞 anc_c_bar(-1.7) 与 anc_c_wall(-4.8)
            {"id": "c1_bar_counter", "pos": [0.0, 2.5], "yaw": 0, "height": 3.6,
             "placeholder": {"shape": "box", "size": [4.2, 1.1, 1.15], "color": WOOD},
             "note": "木质吧台 + 酒架（真资产，L 形，进深约 4.1m）"},
            # 黑胶墙（真资产）：R3 移到 (-3.0,-4.5)，让 anc_c_wall(0,-4.8) 站到墙外侧
            # 原 (0,-5.9) 会吞掉 anc_c_wall；按 X 轴移到西侧后仍在岛缘（半径 8.09 < 8.25）
            {"id": "c3_vinyl_wall", "pos": [-3.0, -4.5], "yaw": 0, "height": 4.2,
             "allow_overlap": True,
             "placeholder": {"shape": "box", "size": [4.6, 0.5, 3.0], "color": STONE},
             "note": "黑胶唱片装饰墙（真资产，靠吧台后方）"},
            # 黑胶唱片机：吧台左前方
            {"id": "c2_record_player", "pos": [-3.4, -1.0], "yaw": 22, "height": 1.25,
             "placeholder": {"shape": "box", "size": [1.2, 1.0, 1.25], "color": BRASS},
             "note": "复古黑胶唱片机"},
            # 酒馆餐椅 ×3 + 两张小圆桌
            {"id": "c4_tavern_chair", "pos": [-2.6, 1.6], "yaw": 32, "height": 1.0,
             "placeholder": {"shape": "box", "size": [0.55, 0.55, 1.0], "color": WOOD_LIGHT},
             "note": "餐椅 1"},
            {"id": "c4_tavern_chair#2", "pos": [-1.1, 5.3], "yaw": -18, "height": 1.0,
             "placeholder": {"shape": "box", "size": [0.55, 0.55, 1.0], "color": WOOD_LIGHT},
             "note": "餐椅 2（R3 南移到吧台外，避免与吧台穿模）"},
            {"id": "c4_tavern_chair#3", "pos": [2.6, 1.5], "yaw": -40, "height": 1.0,
             "placeholder": {"shape": "box", "size": [0.55, 0.55, 1.0], "color": WOOD_LIGHT},
             "note": "餐椅 3"},
            {"id": "c_table_a", "pos": [-1.85, 5.2], "yaw": 0, "height": 0.75,
             "placeholder": {"shape": "cyl", "size": [0.55, 0.55, 0.75], "color": WOOD},
             "note": "小圆桌（占位为圆柱，R3 南移出吧台）"},
            {"id": "c_table_b", "pos": [2.0, 5.2], "yaw": 0, "height": 0.75,
             "placeholder": {"shape": "cyl", "size": [0.55, 0.55, 0.75], "color": WOOD},
             "note": "小圆桌（占位为圆柱，R3 南移出吧台）"},
            # 吧台暖光吊灯
            {"id": "c_lamp", "pos": [0.0, -3.2], "yaw": 0, "height": 0.3,
             "z_offset": 3.2, "allow_overlap": True,
             "placeholder": {"shape": "cyl", "size": [0.5, 0.5, 0.3], "color": CYAN,
                             "emission": CYAN},
             "note": "吧台吊灯（自发光）"},
        ],
    },
    # ================================================================ D 终局岛
    "island_d_ruins": {
        "title": "D 终局岛 · 遗迹乐台",
        "concept": "assets/concept/10_world_ruins_stage.png",
        "base": {"id": "s1_island_tall", "variant_ids": ["s1_island_tall"],
                 "fallback": BASE_ROCK_FALLBACK, "top_radius": 7.90,
                 "target_height": 9.5},
        "camera": {"azimuth": 36, "elev": 22, "lens": 42},
        "staff_path": {"width": 6.0, "y_from": 6.8, "y_to": -0.8, "z": 0.03},
        "props": [
            # 大理石环形乐台（真资产：3.0→8.0m 宽，含立柱回廊，高约 3.6m）
            # R3：8m 环台同轴会同时吞出口(0,-1.35)、到达点(0,6.5) 与 4 个锚点，无法纯平移避开。
            # 终版用 spec.footprint=3.6 把环台缩到 3.6m 并移到 (2.9,-1.2)：
            # x 方向须同时避开出口(0)、anc_d_piano(0.4) 与 anc_d_tower(5.4)，3.6m 是可行的最小-最大交集。
            {"id": "d1_marble_ring_stage", "pos": [2.9, -1.2], "footprint": 3.6, "yaw": 0, "height": 3.6,
             "allow_overlap": True,
             "placeholder": {"shape": "cyl", "size": [3.6, 3.6, 3.6], "color": MARBLE},
             "note": "环形乐台 + 立柱回廊（R3 缩至 3.6m 并东移，离开中轴）"},
            # 竖琴状巨型拱门：R3 北移到 (0,-6.8)，让 anc_d_arch(0,-5.1) 脱出（半径 8.05 < 8.25 不越界）
            {"id": "d2_harp_arch", "pos": [0.0, -6.8], "yaw": 0, "height": 6.4,
             "placeholder": {"shape": "box", "size": [7.0, 0.6, 6.4], "color": BRASS},
             "note": "竖琴拱门（占位为高薄板，两侧柱 + 顶部弧）"},
            # 节拍器能量塔：R3 南移到 (5.4,-3.6)，让 anc_d_tower(5.4,-2.0) 脱出
            {"id": "d3_metronome_tower", "pos": [5.4, -3.6], "yaw": -30, "height": 5.6,
             "placeholder": {"shape": "box", "size": [1.0, 1.0, 5.6], "color": BRASS},
             "note": "节拍器能量塔"},
            # 终局三角钢琴：R3 随环台东移到 (2.9,-1.4)（仍坐在环台面上），让开中轴出口
            {"id": "d4_grand_piano", "pos": [2.9, -1.4], "yaw": 14, "height": 2.2,
             "on": "d1_marble_ring_stage", "allow_overlap": True,
             "placeholder": {"shape": "box", "size": [2.2, 1.6, 1.4], "color": STONE_DARK},
             "note": "终局三角钢琴（真资产，2.2m，坐在乐台上）"},
            # 乐台中心辉光（乐章核心）
            {"id": "d_core_glow", "pos": [0.0, -1.2], "yaw": 0, "height": 0.6,
             "z_offset": 3.8, "allow_overlap": True,
             "placeholder": {"shape": "cyl", "size": [1.6, 1.6, 0.6], "color": CYAN,
                             "emission": CYAN},
             "note": "乐台上方辉光盘（自发光）"},
        ],
    },
}

# 真 3D 组件清单（来自 docs/scene_components_plan.md 第 1 节）：到货就替换占位
COMPONENT_IDS = [
    "s1_island_tall", "s2_island_mid", "s3_island_flat", "s4_staff_path",
    "a1_bookshelf_corridor", "a2_giant_metronome", "a3_score_sheet", "a4_reading_desk",
    "b1_wooden_stage", "b2_drum_kit", "b3_graffiti_wall", "b4_dj_console",
    "c1_bar_counter", "c2_record_player", "c3_vinyl_wall", "c4_tavern_chair",
    "d1_marble_ring_stage", "d2_harp_arch", "d3_metronome_tower", "d4_grand_piano",
]

# 缩放规则：(模式, 目标尺寸) —— footprint = 水平最大边，height = 竖直高度，
# length = 沿物体最长轴（长条模块用，如 s4 光路模块）、width = 指定按 X 轴宽度归一的墙。
# 扁平/宽体件必须按 footprint，否则按高度归一会被压成薄片（乐台、墙、吧台、书桌）。
FIT_RULES = {
    "s4_staff_path": ("length", 6.0),
    "a1_bookshelf_corridor": ("height", 4.2),
    "a2_giant_metronome": ("height", 5.4),
    "a3_score_sheet": ("footprint", 0.9),
    "a4_reading_desk": ("footprint", 1.7),
    "b1_wooden_stage": ("footprint", 5.4),
    "b2_drum_kit": ("footprint", 1.9),
    "b3_graffiti_wall": ("width", 7.4),
    "b4_dj_console": ("footprint", 2.0),
    "c1_bar_counter": ("footprint", 4.2),
    "c2_record_player": ("footprint", 1.2),
    "c3_vinyl_wall": ("width", 4.6),
    "c4_tavern_chair": ("height", 1.05),
    "d1_marble_ring_stage": ("footprint", 8.0),
    "d2_harp_arch": ("height", 6.4),
    "d3_metronome_tower": ("height", 5.6),
    "d4_grand_piano": ("footprint", 2.2),
}
