# 《节拍叙事者》Qwen3 TTS Flash 中文口播方案

> 版本：v1.0｜用途：剧情旁白、角色对话、事件反馈的批量中文合成
>
> 本方案只提供本地可执行的音色与文案规范，不调用外部服务。Qwen3 TTS Flash 的具体音色 ID、字段名和可接受范围可能随部署端变化；合成前请以项目已配置的音色列表为准。文中的 `voice` 是可替换的逻辑音色名，`style` / `instruct` 是对声音表现的约束，不把舞台音效写进台词。

## 1. 总体声音方向

《节拍叙事者》的声音设计围绕“秩序、即兴、聆听”三种灵魂面展开。四路声音要能在没有头像和字幕时被区分：主角旁白负责空间与节奏，律析负责精确的切口，阿琉负责外放的动能，聆月负责留白和回声。

- **主角旁白**：中性、清晰、带一点远景感；负责把静默区、浮空岛和节拍器塔串起来。情绪随剧情升高，但不要抢角色的戏。
- **律析**：冷静、低至中音区、咬字紧；短句，句尾收住。毒舌是校对式的锋利，不是大声训斥；触及演出事故时才出现很短的气息松动。
- **阿琉**：明亮、偏快、动态幅度大；像街角现场的领拍者。开心时有笑意和动作感，触及“他走了/鼓还在响”时突然收窄、降速、降低音量。
- **聆月**：轻、近、慢；字与字之间保留空气。用“梦、风、风铃、潮汐、听”作意象，给感觉，不替玩家直接报答案。她可以有气声，但不能虚到听不清辅音。

### 批量合成的通用原则

1. 一条 JSONL 只放一个完整意图，建议 8–45 个汉字；长段落按自然停顿拆成多条。
2. 台词中的 `……` 可保留为停顿标记；若后端不解释标点，则在 `instruct` 中明确“在省略号处停顿”。
3. 不把 `[笑]`、`<pause>` 等未知标签混入 `text`。需要表演时写进 `instruct`，避免服务端把标签读出来。
4. 同一角色同一场景尽量固定 `voice`，只调整 `style`、`speed` 与 `instruct`，保持角色连续性。
5. 口播速度是相对值，推荐以 `1.0` 为项目基准；若部署端使用百分比或字符串，做一层映射即可。

## 2. 角色参数建议

### 2.1 主角旁白

| 项目 | 建议 |
|---|---|
| `voice` | `narrator_cn`（逻辑名；优先选择清晰、温暖、中性偏低的中文音色） |
| `style` | `cinematic_narration` / 电影感叙事、克制、清晰 |
| `instruct` | `中文旁白。中性偏低音区，吐字清晰，平静而有画面感；句间留出自然呼吸，关键意象轻微加重；不要表演成新闻播报。` |
| 语速 | `0.92–1.00`；世界观说明 `0.90–0.94`，行动转场 `1.00–1.06`，终章 `0.86–0.94` |
| 音高/情绪 | 中性；悬念用更短停顿，不用夸张惊叫 |
| 句式 | 18–35 字；环境句先景后情，避免连续四句都用相同节奏 |

### 2.2 律析

| 项目 | 建议 |
|---|---|
| `voice` | `luxi_cn`（逻辑名；优先清冷、女中音、辅音清楚的中文音色） |
| `style` | `precise_tsundere` / 冷静校订、轻微傲娇、克制锋利 |
| `instruct` | `中文角色对白。冷静、精确、短句，像在校对节拍；音量中等，句尾收紧，带极轻的嫌弃和外冷内热。不要喊叫，不要夸张卖萌。遇到“听不出差别”时降低音量并留半拍停顿。` |
| 语速 | `0.88–0.98`；判定/吐槽 `0.96–1.02`，身世与信任线 `0.78–0.88` |
| 停顿 | 省略号后约 300–500ms；“……这次误差可以接受”中间留半拍 |
| 口头标记 | 可用“别踩线、误差、杂音、校对、谱、还书”；称呼随关系为“你/小读者/你”，不要乱用“搭档” |

### 2.3 阿琉

| 项目 | 建议 |
|---|---|
| `voice` | `aliu_cn`（逻辑名；优先明亮、年轻、能做大动态的中文音色） |
| `style` | `energetic_street_band` / 街头现场、热烈、即兴 |
| `instruct` | `中文角色对白。明亮外放，像街角舞台上的搭档，语气有弹性和笑意；动作感强，重读“搭档”和节拍词。情绪突然转沉时立刻收小音量、放慢、去掉笑意，但保持真诚。不要持续尖叫。` |
| 语速 | `1.04–1.16`；招呼/鼓励 `1.10–1.16`，讲心结 `0.82–0.92` |
| 停顿 | 热场停顿短；“后来他走了。鼓还在响。”两句之间留 450–650ms |
| 口头标记 | 高频使用“搭档、再来、这拍、听见了”；鼓励要向前推，不要变成训话 |

### 2.4 聆月

| 项目 | 建议 |
|---|---|
| `voice` | `lingyue_cn`（逻辑名；优先柔和、近讲、气息细但辅音清晰的中文音色） |
| `style` | `poetic_whisper` / 诗性近讲、安静、带回声感 |
| `instruct` | `中文角色对白。轻声近讲，慢而清楚，句间留白；像在听风铃和潮汐后说话。语气诗化但不要朗诵腔，不直接给出谜题答案；关键词轻轻落下。` |
| 语速 | `0.76–0.90`；线索 `0.80–0.86`，安慰 `0.88–0.94` |
| 停顿 | 句间 350–700ms；省略号可到 600ms；不要每个字都拉长 |
| 口头标记 | 使用“听、风、梦、回到原处、潮汐”；避免报出 `[2,1,3]` 等数字线索 |

## 3. 事件强度与混音建议

- **普通对白**：峰值保持在统一对白基准；旁白略宽、角色略近。四个角色之间主要靠音色和语速区分，不靠极端音量。
- **节拍命中/连击**：律析只增加一点清晰度和短促肯定；阿琉增加笑意和速度；聆月只增加温度；旁白保持稳定。
- **Miss/失败**：不使用爆音。律析是“精确的刺”，阿琉是“把你拉回来”，聆月是“让你再听一次”。
- **终章**：旁白速度下降，角色台词保留各自核心异常的松动：律析允许误差，阿琉允许安静，聆月终于输出自己的声音。
- **后期处理建议**：对白统一响度后再做轻微空间差异；律析偏干、阿琉略带现场短混响、聆月极轻长尾、旁白宽而浅。空间效果应在本地后期完成，不写入 TTS 台词。

## 4. 可批量合成 JSONL 字段模板

下面是一行一个任务的推荐结构。`id`、`scene`、`speaker`、`text` 是项目侧必备字段；`voice`、`style`、`instruct`、`speed` 可映射到具体 Qwen3 TTS Flash 适配器。若部署端只接受 `model / input / voice / instruct`，将 `text` 映射为 `input`，其余元数据保留在任务外层或旁车文件。

```json
{"id":"a_arrive_001","scene":"home_arrive","speaker":"narrator","voice":"narrator_cn","style":"cinematic_narration","instruct":"中文旁白。中性偏低音区，平静、有画面感；自然呼吸，关键意象轻微加重，不要新闻播报腔。","speed":0.94,"text":"这里的时间被人按下了暂停。只有一只节拍器还在走。","format":"wav","sample_rate":24000,"output":"audio/home/a_arrive_001.wav","metadata":{"take":1,"priority":"main","subtitle":"这里的时间被人按下了暂停。只有一只节拍器还在走。"}}
```

### 字段说明

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | 全局唯一；建议 `场景_触发_序号` |
| `scene` | string | 场景或锚点，例如 `home_arrive`、`anc_b_desk` |
| `speaker` | enum | `narrator`、`luxi`、`aliu`、`lingyue` |
| `voice` | string | 项目音色逻辑名；部署时映射为实际 voice ID |
| `style` | string | 风格档名，便于统一切换和复用 |
| `instruct` | string | 本条表演指令；只描述声音和停顿，不写剧情事实 |
| `speed` | number | 相对速度，`1.0` 为项目基准 |
| `text` | string | 要合成的纯中文台词；避免未知控制标签 |
| `format` | string | 推荐 `wav` 作为母版；实际以适配器支持为准 |
| `sample_rate` | number | 推荐 `24000`；全项目保持一致 |
| `output` | string | 本地输出相对路径 |
| `metadata` | object | 字幕、take、优先级、分支条件等业务信息 |

### 批处理约定

- 先按 `speaker + voice + style` 分组，再逐行合成，减少音色切换造成的漂移。
- 失败只重试当前 `id`；不要覆盖已验收的 WAV，输出可加 `_take2`。
- `text`、字幕和剧情脚本共用同一份台词源，避免 TTS 文案与屏幕字幕不一致。
- 对关键剧情保留 `take: 1/2/3`，先听清晰度和情绪，再选定母版。
- 不在 JSONL 中写 API Key、网络地址或外部服务配置；合成器通过本地环境配置加载。

## 5. 12 条关键剧情口播示例

以下示例覆盖开场、三座角色岛、失败反馈、关系转折与终局。可直接作为 JSONL 的 12 行任务内容；`output` 路径仅是建议的本地相对路径。

```jsonl
{"id":"intro_001","scene":"opening_stage","speaker":"narrator","voice":"narrator_cn","style":"cinematic_narration","instruct":"中文旁白。低声、克制、带远景感；在“声音”前留短停顿，像世界刚刚醒来。","speed":0.90,"text":"世界没有一下子安静。它只是先忘了，声音该落在哪里。","format":"wav","sample_rate":24000,"output":"audio/intro/intro_001.wav","metadata":{"priority":"main"}}
{"id":"a_arrive_001","scene":"home_arrive","speaker":"narrator","voice":"narrator_cn","style":"cinematic_narration","instruct":"中文旁白。平静清晰，书架和节拍器是画面焦点；句间留自然呼吸。","speed":0.94,"text":"这里的时间被人按下了暂停。只有一只节拍器还在走。","format":"wav","sample_rate":24000,"output":"audio/home/a_arrive_001.wav","metadata":{"priority":"main"}}
{"id":"a_meet_001","scene":"anc_a_metronome","speaker":"luxi","voice":"luxi_cn","style":"precise_tsundere","instruct":"中文角色对白。冷静、短促，像校对错误；“别踩线”要清楚有力，后半句放松一点，省略号处停半拍。不要喊叫。","speed":0.96,"text":"别踩线。……算了，你踩了我也听得见。","format":"wav","sample_rate":24000,"output":"audio/home/a_meet_001.wav","metadata":{"priority":"main"}}
{"id":"a_pass_001","scene":"anc_a_desk","speaker":"luxi","voice":"luxi_cn","style":"precise_tsundere","instruct":"中文角色对白。声音很轻，冷淡里藏着认可；“误差可以接受”要逐字清楚，句尾收住。","speed":0.84,"text":"……这次误差可以接受。","format":"wav","sample_rate":24000,"output":"audio/home/a_pass_001.wav","metadata":{"priority":"main"}}
{"id":"a_miss_001","scene":"a_metronome_lock_miss","speaker":"luxi","voice":"luxi_cn","style":"precise_tsundere","instruct":"中文角色对白。轻微嫌弃，短而准，不伤人；“杂音”重读，结尾像把谱页合上。","speed":0.99,"text":"又错过了。节拍不会等你，杂音倒是很准时。","format":"wav","sample_rate":24000,"output":"audio/home/a_miss_001.wav","metadata":{"priority":"feedback"}}
{"id":"b_arrive_001","scene":"anc_b_arrive","speaker":"aliu","voice":"aliu_cn","style":"energetic_street_band","instruct":"中文角色对白。明亮外放，带笑和动作感；“搭档”和“打拍”重读，像从舞台边翻下来招呼人。","speed":1.12,"text":"嘿！搭档！你也听见了吧？这地方的风能打拍！","format":"wav","sample_rate":24000,"output":"audio/mid/b_arrive_001.wav","metadata":{"priority":"main"}}
{"id":"b_warmup_fail_001","scene":"b_warmup_gate","speaker":"aliu","voice":"aliu_cn","style":"energetic_street_band","instruct":"中文角色对白。先笑一下，再把“再来”说得有推动力；不要责备，像把搭档重新拉回拍子。","speed":1.08,"text":"手抖？没事，再来！下一拍找回来，搭档。","format":"wav","sample_rate":24000,"output":"audio/mid/b_warmup_fail_001.wav","metadata":{"priority":"feedback"}}
{"id":"b_stage_clear_001","scene":"anc_b_stage_clear","speaker":"aliu","voice":"aliu_cn","style":"energetic_street_band","instruct":"中文角色对白。前半句兴奋，提到“他走了”后突然收小音量、放慢并去掉笑意；最后留一小段沉默。","speed":0.88,"text":"你打得比他还准。……那他是不是，白走了。","format":"wav","sample_rate":24000,"output":"audio/mid/b_stage_clear_001.wav","metadata":{"priority":"main"}}
{"id":"c_arrive_001","scene":"anc_c_arrive","speaker":"narrator","voice":"narrator_cn","style":"cinematic_narration","instruct":"中文旁白。更近、更轻，给炉火和风铃留空间；“安静”轻读，不制造神秘腔。","speed":0.90,"text":"这里最安静，所以最适合听。","format":"wav","sample_rate":24000,"output":"audio/high/c_arrive_001.wav","metadata":{"priority":"main"}}
{"id":"c_clue_001","scene":"anc_c_bar","speaker":"lingyue","voice":"lingyue_cn","style":"poetic_whisper","instruct":"中文角色对白。轻声近讲，省略号后留半拍；“先扬、塌下去、回到原处”像描述潮汐，不直接解释答案。","speed":0.82,"text":"你身上有三段声音。……先扬，然后塌下去，最后回到原处。记住这个感觉。","format":"wav","sample_rate":24000,"output":"audio/high/c_clue_001.wav","metadata":{"priority":"main"}}
{"id":"c_retry_001","scene":"c_vinyl_order_fail","speaker":"lingyue","voice":"lingyue_cn","style":"poetic_whisper","instruct":"中文角色对白。温柔、几乎没有责备；“再听一次”短而清楚，尾音自然落下。","speed":0.86,"text":"没关系。唱针只是迷了一小会儿。再听一次。","format":"wav","sample_rate":24000,"output":"audio/high/c_retry_001.wav","metadata":{"priority":"feedback"}}
{"id":"ending_001","scene":"finale_stage","speaker":"narrator","voice":"narrator_cn","style":"cinematic_narration","instruct":"中文旁白。情绪升高但保持克制，像三种声音重新找到同一张谱；最后一句放慢并留长尾。","speed":0.88,"text":"节拍没有替她们决定答案。它只是把三个人的声音，重新放回了同一首歌里。","format":"wav","sample_rate":24000,"output":"audio/ending/ending_001.wav","metadata":{"priority":"main"}}
```

## 6. 验收清单

- 四种声音在只听 3 秒的情况下可辨认。
- 律析的“冷”来自节奏、咬字和句尾，不靠刺耳音量。
- 阿琉在热闹与突然安静之间有明显转折，但不破音。
- 聆月的气声不遮挡声母；谜题线索听得清，却没有直接说出数字答案。
- 主角旁白能承接场景，不与角色台词争夺情绪峰值。
- 12 条关键台词均能独立合成、独立重试，并有对应字幕文本和本地输出路径。
- 最终母版统一采样率、响度和文件命名；失败重试不覆盖已验收文件。
