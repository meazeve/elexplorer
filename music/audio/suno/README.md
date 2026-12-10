# Suno v6 游戏歌曲音频

将 Suno v6 导出的 MP3 放入本目录，并按下列文件名保存，打歌关会自动尝试播放。缺少文件或浏览器无法播放时，游戏回退到 WebAudio 合成节拍。

| 文件名 | 曲目 | 用途 |
|---|---|---|
| `BT_THEME_把世界唱回来.mp3` | 把世界唱回来 | 四岛终局主题 |
| `BT_LUXI_误差之外.mp3` | 误差之外 | 律析角色曲 / A 岛 |
| `BT_ALIU_把安静踩碎.mp3` | 把安静踩碎 | 阿琉角色曲 / B 岛 |
| `BT_LINGYUE_潮汐替我记得.mp3` | 潮汐替我记得 | 聆月角色曲 / C 岛 |

曲目提示词和歌词见 `../../suno_v6_tracks.md`。音频成品尚待在 Suno v6 生成并导出。若使用不同扩展名或文件名，请同步修改 `adventure/rhythm_stage.js` 中 `RHYTHM_TRACKS` 对应条目的 `audioUrl`。
