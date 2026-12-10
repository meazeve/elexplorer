# 场景背景音乐（ElevenLabs Music 器乐循环）

将 ElevenLabs Music v2 / v2.5 导出的器乐循环放入本目录，文件名如下。游戏在**进入对应岛屿**时自动循环播放，打歌时自动压低背景音量，离岛停止；文件缺失或无法解码时静默跳过，不影响玩法。

| 文件名 | 场景 | 曲目 | BPM |
|---|---|---|---|
| `BT_THEME_初始残响.mp3` | 主菜单 / 章节地图 | 初始残响 | 96 |
| `BT_LUXI_规整的空白.mp3` | A 学者岛 · 失声图书馆 | 规整的空白 | 160 |
| `BT_ALIU_街角即兴.mp3` | B 市井岛 · 街角舞台 | 街角即兴 | 144 |
| `BT_LINGYUE_回声酒馆.mp3` | C 休整岛 · 回声酒馆 | 回声酒馆 | 84 |
| `BT_FINALE_初始乐台灵魂归合.mp3` | D 终局岛 · 遗迹乐台 | 初始乐台 · 灵魂归合 | 120 |

- 生成提示词、调式、循环长度与分层建议见 [music/elevenlabs_music_specs.md](../../elevenlabs_music_specs.md)。
- 规格原文建议交付 WAV 48kHz；网页端为加载速度统一用 MP3 命名。若要改用 WAV，请同步修改 `adventure/bgm_tracks.js` 中 `BGM_TRACKS` 的 `file` 字段。
- 循环点必须落在小节线；导出前连续听三轮以上确认接缝无爆音。
- 音量与静音复用游戏设置里的 `bn_bgm_vol` / `bn_bgm_mute`，无需单独配置。
