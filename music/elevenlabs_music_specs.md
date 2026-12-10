# 《节拍叙事者》ElevenLabs Music v2 / v2.5 配乐规格

> 用途：为原型与后续游戏制作提供可复制的器乐生成提示词、循环参数和分层导出建议。所有曲目均为纯器乐 BGM，不含人声、歌词、口白或可辨识的既有作品旋律。
>
> 设定依据：失声世界与寂静潮汐、节拍旅人、三枚灵魂乐符、三位少女分别代表的秩序/即兴/聆听，以及初始乐台终局。角色倾向：律析 BPM 150–175、未来电子；阿琉 BPM 120–160、流行摇滚；聆月 BPM 70–120、民谣氛围。

## 生成与循环约定

- 在 ElevenLabs Music v2 或 v2.5 中选择 instrumental / no vocals（若界面提供相应开关），并将 prompt 中的禁用要求一并保留。优先生成完整音乐片段，再挑选节拍稳定、尾部可自然回到开头的版本。
- 所有时长均按指定 BPM 的完整小节计算，目标时长是循环段长度，不含额外淡入淡出。把循环边界放在小节线，首尾避免突兀的镲片、长混响或独立音效；如需修边，在 DAW 中以小节边界裁切并做极短交叉淡化。
- 单次生成未必严格服从 BPM、时长或无缝循环要求。提示词同时描述节拍、速度感和结构；生成后需听检实际速度、拍号、调性及接缝，必要时用 DAW 对齐网格、拉伸音频或重生成。保留原始生成文件，不把模型输出标注为真正分轨。
- 本规格里的 stems 指制作规划：若工具未提供真实分轨导出，应在 DAW 中以独立合成/重录/替代音源重建建议层，或将整段音频作为 stereo mix 使用；不要把同一混音复制多份冒充分轨。
- 命名格式：`BT_<组别>_<曲目短名>_<BPM>_<调式>_<版本>_<层名>.<格式>`。组别：`THEME`、`LUXI`、`ALIU`、`LINGYUE`、`FINALE`；版本如 `v01`，层名如 `MIX`、`DRUMS`、`BASS`、`HARMONY`、`MELODY`、`FX`。交付建议 WAV 48 kHz / 24-bit；试听稿可用 MP3。统一保存 BPM、调式、拍号、循环起止小节和源生成参数到项目元数据。

## A. 主题器乐循环

### BT_THEME_初始残响

- **叙事用途**：主菜单、章节地图、节拍旅人独行；以仍未熄灭的《初始之音》残响建立全作音乐母题。
- **BPM / 拍号**：96 BPM，4/4。
- **调式 / 和声**：D Dorian（D 多利亚调式），温暖但悬而未决；循环和声可围绕 Dm(add9) – G6 – Cmaj7 – G6，避免明确终止式。
- **循环时长**：16 小节，约 40 秒；另做 8 小节短版约 20 秒。
- **ElevenLabs prompt**：

```text
Instrumental video game soundtrack loop for a story about a world losing the emotion inside sound. 96 BPM, 4/4, D Dorian, exactly 16 bars, seamless loop with a stable pulse and no dramatic ending. Intimate felt piano plays a small original four-note motif, joined by delicate glassy bell harmonics, warm low synth pad, faint analog tape texture and a restrained heartbeat-like muted percussion pulse. Leave generous space and a little unresolved wonder, like the last fragment of an ancient song carried by a lone traveler. Cinematic, elegant, quietly hopeful, not sentimental, moderate dynamics, clean mix. No vocals, no choir, no spoken words, no lyrics, no sound effects, no recognizable existing melody, no huge trailer drums, no abrupt intro or outro. Make the final bar harmonically and rhythmically return naturally to bar one.
```

- **层 / stems 建议**：`MELODY` felt piano 四音动机；`HARMONY` 玻璃泛音与柔和铺底；`BASS` 低频合成器/心跳低音；`DRUMS` 轻柔脉冲；`FX` 磁带质感与极轻空间纹理。游戏中可先静音旋律层，随剧情收集乐符逐层加入。
- **文件命名**：`BT_THEME_初始残响_096_D-Dorian_v01_MIX.wav`；规划分层示例：`BT_THEME_初始残响_096_D-Dorian_v01_MELODY.wav`。

## B. 三角色场景循环

### BT_LUXI_规整的空白

- **叙事用途**：失声图书馆、律析日常对话、谱面准备；严谨节拍下留出她害怕失控的脆弱空间。
- **BPM / 拍号**：160 BPM，4/4。
- **调式 / 和声**：E Aeolian（E 自然小调），冷静克制；Em(add9) – Cmaj7 – Am7 – B7sus4，避免过度阴暗或纯粹机械。
- **循环时长**：32 小节，约 48 秒；可另导出 16 小节约 24 秒版本。
- **ElevenLabs prompt**：

```text
Instrumental futuristic electronic game BGM, 160 BPM, 4/4, E Aeolian, exactly 32 bars and designed as a seamless scene loop. Precise clockwork pulse, crisp restrained electronic kick and rim clicks, tight sequenced arpeggio, cool glassy synth plucks and a measured low bass pattern. Add a very subtle lyrical upper-register motif that suggests warmth carefully hidden beneath strict order, like a former conductor cataloguing silence in a lost-sound library. Sophisticated synth-pop sound design, controlled dynamics, clear rhythmic subdivisions, emotionally guarded but humane. Keep the arrangement steady and playable for dialogue; no drops, no fills that disrupt the loop, no big climax. No vocals, choir, speech, lyrics, sound effects, guitar solo or recognizable existing melody. End so bar 32 flows directly into bar 1.
```

- **层 / stems 建议**：`DRUMS` 紧凑电子鼓与 rim；`BASS` 单音序列低音；`HARMONY` 冷色 pad / 和弦；`MELODY` 短促 arpeggio 与少量温柔高音动机；`FX` 极轻钟表脉冲纹理（不要真实滴答音效，以免干扰谱面）。对话时可降低 melody 与 FX。
- **文件命名**：`BT_LUXI_规整的空白_160_E-Aeolian_v01_MIX.wav`；分层后缀依上述 `DRUMS/BASS/HARMONY/MELODY/FX`。

### BT_ALIU_街角即兴

- **叙事用途**：街头演奏、阿琉与旅人结伴、轻快打歌；明亮有弹性，同时保留被误解后的短暂迟疑。
- **BPM / 拍号**：144 BPM，4/4。
- **调式 / 和声**：G Mixolydian（G Mixolydian），开朗自由；G – D – F – C，加入开放五度与轻微切分。
- **循环时长**：32 小节，约 53.3 秒；另导出 16 小节约 26.7 秒版本。
- **ElevenLabs prompt**：

```text
Instrumental upbeat street-performance game soundtrack loop, 144 BPM, 4/4, G Mixolydian, exactly 32 bars, seamless loop. Energetic but not aggressive indie pop-rock groove with bright palm-muted electric guitar, buoyant bass, handclaps, punchy live-style drums and a playful compact synth hook. Syncopated accents feel spontaneous while the main beat stays very clear for a rhythm game. Add a brief softer chord color in the middle that hints at the fear of being called noise, then return naturally to joyful forward motion. Warm, youthful, friendly, slightly scrappy street-corner energy, polished game-ready mix. No vocals, no chants, no spoken words, no lyrics, no crowd sounds, no sound effects, no guitar shredding, no recognizable existing melody, no abrupt fills at the loop point. Bar 32 must connect smoothly to bar 1.
```

- **层 / stems 建议**：`DRUMS` 原声感鼓组与拍手；`BASS` 弹性电贝斯；`HARMONY` 节奏吉他和弦；`MELODY` 简短合成器/电吉他 hook；`FX` 少量合成器上行纹理。需要对话时保留鼓、贝斯、轻和弦，降低 hook。
- **文件命名**：`BT_ALIU_街角即兴_144_G-Mixolydian_v01_MIX.wav`；短版在版本前加 `_16bar`，如 `..._16bar_v01_MIX.wav`。

### BT_LINGYUE_回声酒馆

- **叙事用途**：回声酒馆、聆月对话、夜间探索；让沉静与共情成立，但避免将她的柔软写成绝望。
- **BPM / 拍号**：84 BPM，6/8。
- **调式 / 和声**：A Aeolian（A 自然小调），偶尔借用 C 大调色彩；Am(add9) – Fmaj7 – C – G/B，尾端留悬念。
- **循环时长**：16 小节 6/8，约 68.6 秒（每小节 6 个八分音符）；另做 8 小节约 34.3 秒短版。
- **ElevenLabs prompt**：

```text
Instrumental intimate ambient-folk game soundtrack loop, 84 BPM in a gentle 6/8 feel, A Aeolian with soft C-major colors, exactly 16 bars of 6/8 and a seamless loop. Sparse felt piano and delicate plucked acoustic strings move like a slow tide; add a few distant wind-chime-like tonal notes and a warm, very quiet sustained pad. The melody should be minimal, tender and spacious, with pauses that feel like listening rather than sadness. Suggest an echo tavern after closing and someone who understands too many sorrows but still offers comfort. Soft dynamics, organic detail, no percussion beyond a faint brushed pulse, no dramatic swell. No vocals, no choir, no speech, no lyrics, no environmental sound effects, no recognizable existing melody. Keep the final phrase unresolved and connect bar 16 naturally back to bar 1.
```

- **层 / stems 建议**：`MELODY` 稀疏钢琴；`HARMONY` 拨弦/原声弦乐；`PAD` 暖长音；`FX` 风铃式音高点缀（音符化，不用真实环境音）；`PULSE` 极轻刷奏或低音脉冲。聆月台词密集时优先保留 `PAD/PULSE`。
- **文件命名**：`BT_LINGYUE_回声酒馆_084_A-Aeolian_6-8_v01_MIX.wav`；分层使用 `_MELODY`、`_HARMONY`、`_PAD`、`_FX`、`_PULSE`。

## C. 终局 BGM

### BT_FINALE_初始乐台_灵魂归合

- **叙事用途**：初始乐台重奏三枚灵魂乐符、揭示三位少女同源、共鸣线真结局；从独奏残响逐步汇合为完整之音。
- **BPM / 拍号**：120 BPM，4/4；保持稳定拍点，避免终局情绪冲高时影响最终谱面判定。
- **调式 / 和声**：D Dorian 起始，逐渐显出 F 大调 / D minor 的共同色彩；Dm(add9) – Bbmaj7 – F – C(add4)，最终落在 Dm(add9)/F 的开放和弦，以便游戏尾声或后续循环接续。
- **循环时长**：64 小节，约 128 秒；另制作可独立播片的 96 小节约 192 秒非循环版，非循环版允许最后和弦完整收束。
- **ElevenLabs prompt**：

```text
Instrumental cinematic finale soundtrack for an original rhythm narrative game, 120 BPM, 4/4, beginning in D Dorian and gradually revealing a luminous F-major / D-minor shared color, exactly 64 bars for a seamless game loop. Begin with the intimate four-note felt-piano motif of a forgotten original song, then let three distinct instrumental colors join and become one: precise glassy electronic pulse, joyful restrained electric-guitar rhythm, and tender plucked acoustic strings. Build emotional unity through counterpoint and added harmony rather than louder drums. A wide warm string-synth layer may bloom in the final third, but preserve a steady playable beat and leave space for dialogue and the final reveal that three independent girls share one soul. Hopeful, earned, bittersweet, compassionate, not triumphant bombast. Resolve to an open Dm(add9)/F color that loops gently back to the opening. No vocals, choir, spoken words, lyrics, sound effects, huge trailer percussion, or recognizable existing melody. No sudden stop; smooth bar-to-bar loop.
```

- **层 / stems 建议**：`PULSE` 律析式电子脉冲；`GUITAR` 阿琉式节奏吉他；`PLUCKS` 聆月式拨弦；`PIANO` 主题四音动机；`HARMONY` 汇合和弦与弦乐合成铺底；`BASS` 稳定根音；`DRUMS` 克制鼓组；`FX` 稀少的高频泛音。若无法获得真实 stems，按这份编配清单在 DAW 重建，优先确保各层可单独淡入淡出。可做剧情自适应：起始仅 `PIANO + PULSE`，乐符逐枚加入 `GUITAR`、`PLUCKS`，真结局开启完整 `HARMONY`。
- **文件命名**：循环版 `BT_FINALE_初始乐台灵魂归合_120_D-Dorian-F-Major_v01_MIX.wav`；分层示例 `BT_FINALE_初始乐台灵魂归合_120_D-Dorian-F-Major_v01_PIANO.wav`；非循环版在曲名后加 `_CINEMATIC_192s`。

## 游戏集成与交付检查

1. 同一场景内只切换音乐层或在小节线切换曲目；角色对话触发时降低主旋律与高频点缀，避免掩盖文字和提示音。
2. 律析、阿琉、聆月三首场景循环使用不同音色，但可在各自旋律中埋入主题四音动机的变奏；终局把三种音色并置，形成可听见的灵魂归合。
3. 按实际输出核验 BPM、拍号、调式、循环点、首尾相位感、峰值与响度；处理后从循环点连续播放至少三轮，检查接缝与节奏漂移。
4. 交付包保存最终 mix、真实可用的分层素材（若有）、DAW 工程、生成 prompt 与版本记录。来源记录注明 ElevenLabs Music 版本、生成日期、选定候选编号及后期编辑；不要声称单一立体声成品包含可分离 stems。
