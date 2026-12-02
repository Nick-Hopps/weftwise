# 示意图包装语改为「按实物本来的样子画」

日期：2026-12-02　分支：`feat/figure-realistic-wrapper`　plan：`docs/plans/2026-12-02-figure-realistic-wrapper.md`

## 目的

Nick 定的目标是「在接近实物的前提下保证生成图像的精准度」。位图方案上线后，真实 vault 里新生成的 `diagram` 图（指板、五线谱、坐标图）都是黑白线稿；实测里原包装语画分子、细胞时有时上色有时不上，风格不稳定。这次改生图提示词里固定包装语的三句（首句、末句，第二句去掉一个词），让有实物的对象按实物的样子画，同时不降低核查通过率。

## 原因

`checked-figure.ts` 的 `DIAGRAM_WRAPPER` 每张 `diagram` 图都带：

- 首句 `Draw one clean, flat, technical diagram for a textbook.`
- 末句 `White background, dark lines, no title, no caption, no watermark.`

另外两层在往同一方向压：图位默认 `style: diagram`；skill 要求规格里不写绘图风格和装饰性颜色。规格不带颜色，包装语又要求深色线，结果多数是线稿（原包装语下偶尔也会上色，见第二轮）。

## 决定（Nick，2026-12-02）

1. 先做小实测，再扩大实测，方向选 `real`。
2. 开分支只改包装语。规格写法规则不动，下面「样本」一节继续攒。

## 改动

`DIAGRAM_WRAPPER` 首尾两句换成：

- 首句：`Draw one clean technical diagram for a textbook, showing the object the way it really looks. Accuracy matters more than style.`
- 末句：`White background. Give the object its natural colours and simple, flat shading so it is recognisable as the real thing; keep marks, lines and text crisp and high-contrast against it. No title, no caption, no watermark.`

第二句去掉「decoration」（Nick 看过完整提示词后的意见，2026-12-02）：

- 原：`Do not add any element, label or decoration that the specification does not list.`
- 现：`Do not add any element or label that the specification does not list.`

它和末句「按实物本色、带明暗」相互拉扯。前两轮实测用的提示词都带着 `decoration`，去掉后的最终文字见第三轮。

其余两句（元素在格内、引号文字逐字写）不动。`ILLUSTRATION_WRAPPER`、核查提问、重画次数、入库裁边与缩小都不动。

## 约束

- 白底必须保留：入库前按白底裁留白（`toStoredImage` → `fitDiagramForStorage`）。
- 不改 skill，不登记哈希，不抬版本门。

## 成功标准

- `buildFigurePrompt` 的 `diagram` 提示词含新首尾句，不含 `dark lines`、`flat, technical diagram` 与 `decoration`；`illustration` 提示词不变。
- 全量测试、lint、类型检查通过。

## 实测记录

生图 `ingest:image`（gpt-image-2.6-flare），核查 `ingest:image-check`（gpt-6.2-sol）。规格由我按现行写法规则手写，不是写作模型的产出。

### 第一轮：三种包装语，每格 2 张，只生成一次、核查一次

`color` 的末句是「用少量平涂色区分不同种类的元素，同类同色」。

| 规格 | base（原文字） | color | real |
|---|---|---|---|
| 吉他指板（5 弦 3 品） | 0/2 | 0/2 | 0/2 |
| 五线谱（1 个符头） | 2/2 | 2/2 | 2/2 |
| 钢琴键盘（标 C） | 2/2 | 2/2 | 2/2 |
| 水分子 | 2/2 | 2/2 | 2/2 |
| 核与像（抽象坐标图） | 1/2 | 0/2 | 2/2 |
| 合计 | 7/10 | 6/10 | 8/10 |

- 30 张图逐张人工核对，核查的判定都成立，通过的 21 张里没有错图。

- `color` 不采用：「用颜色区分元素」让模型给核、像所在的半条轴单独上色，核查据此判「没有标整条轴」。要求用色区分，模型会自己发明颜色的含义。
- `real` 在没有实物的图上（五线谱、坐标图）仍画线稿。

### 第二轮：base 对 real，每格 3 次完整流程（重画至多 3 张 + 入库裁边缩到 640）

| 规格 | base 通过 | base 张数 | real 通过 | real 张数 |
|---|---|---|---|---|
| guitar1（5 弦 3 品，只标一条弦） | 0/3 | 9 | 0/3 | 9 |
| guitar3（C 和弦 3 个点，6 条弦全标） | 2/3 | 8 | 2/3 | 7 |
| staff3（E、G、B 三个符头） | 2/3 | 7 | 3/3 | 5 |
| piano7（7 个白键全标音名） | 3/3 | 3 | 3/3 | 3 |
| water | 3/3 | 3 | 3/3 | 3 |
| cell（动物细胞，3 条引线标签） | 3/3 | 3 | 3/3 | 3 |
| circuit（电池、开关、灯泡串联） | 0/3 | 9 | 1/3 | 7 |
| kernel（抽象坐标图） | 3/3 | 3 | 3/3 | 3 |
| 合计 | 16/24 | 45 | 18/24 | 40 |

- 通过的 34 张逐张人工核对，没有错图被放行。
- 18 对 16 在这个样本量下不显著，结论只是 `real` 没有更差。
- 原文字自己并不稳定：水分子 3 张里 2 张上了红色，细胞 3 张里 2 张上了彩色。`real` 的 3 张之间风格一致。
- 入库后的图长边 640。`real` 的吉他图里黑色圆点压在深色木纹上，对比度低于线稿，仍能看清。
- 失败集中在两份规格：guitar1 多数把指板画成 7 条横线；circuit 是我写了「闭合的回路」，模型按惯例画断开的开关。circuit 的原因明确在规格；guitar1 在第三轮同一份规格过了 2/3，每格 3 次不足以把它定为稳定的规格问题。

### 第三轮：最终文字（去掉「decoration」后），分支代码原样运行

同样 8 份规格、每份 3 次完整流程。脚本不替换任何文字，启动时核对实际发出的提示词不含 `decoration` 与 `dark lines`。

| 规格 | 第二轮 real | 张数 | 第三轮 final | 张数 |
|---|---|---|---|---|
| guitar1 | 0/3 | 9 | 2/3 | 7 |
| guitar3 | 2/3 | 7 | 2/3 | 7 |
| staff3 | 3/3 | 5 | 3/3 | 4 |
| piano7 | 3/3 | 3 | 3/3 | 3 |
| water | 3/3 | 3 | 3/3 | 3 |
| cell | 3/3 | 3 | 3/3 | 3 |
| circuit | 1/3 | 7 | 2/3 | 5 |
| kernel | 3/3 | 3 | 3/3 | 3 |
| 合计 | 18/24 | 40 | 21/24 | 35 |

- 通过的 21 张逐张人工核对，没有错图被放行；guitar1 通过的 2 张单独放大核对过（6 条弦，标签与圆点都在第 5 条上）。
- 24 次的最后一张图里没有看到多出来的边框、底纹、阴影或点缀图案；与第二轮 real 的画面没有可见的系统性差别。
- 21 对 18 的差距不能归因于去掉这个词：差的 3 次全在 guitar1 与 circuit 上，每格只有 3 次，这两格在各轮之间本来就摆动。结论只是去掉后没有变差。反过来，guitar1 从 0/3 到 2/3 也说明前两轮的「全败」同样可能含噪声。
- 第三轮没有重跑原文字，16/24（第二轮）与 21/24（第三轮）不是同批对照。
- 3 次失败：guitar1 一次、guitar3 一次，都把指板画成 7 条弦；circuit 一次，开关画成断开。
- 入库处理：第二、三轮 `real` 与最终文字通过的 39 张图，四角亮度都在 252 以上，白底判定全部成立。其中 5 张没有被裁（4 张细胞、1 张电路），原因是内容连同引线标签本来就占满画布，裁掉省不到 5%；它们照常缩到 640×427。
- 实物类的图常画到画布左右边缘（吉他琴颈出血），裁留白后图贴边；标签没有被裁掉。

## 已知不解决

- skill 与 `image.generate` 工具说明里仍把 `diagram` 叫作「precise line diagram」，`figure-slot.ts` 的注释仍称「线条示意图」，`figure-trim.ts`、`checked-figure.ts::toStoredImage`、`scripts/repair-figure-whitespace.ts` 的注释与 `src/server/wiki/CLAUDE.md` 对 640 的说明仍称「线稿」。新包装语首句是「按物体真实的样子画」，与 `illustration` 的「shows what something looks like」更接近了，写作模型会不会因此把该用 `illustration` 的图留在 `diagram`（并被缩到 640），没有数据。写作模型只凭这句话在 `diagram` 与 `illustration` 之间选，改它要动四份 skill 并登记哈希，这次不做。
- 「缩到 640」的依据是线稿的笔画粗细（见 `2026-12-02-figure-trim-whitespace.md` 第二轮）。带质感的图（第二轮 18 张、第三轮 21 张）缩小后我看过都清楚，没有做更细的量化。核查看的是 1024 的图，阅读页按 320 CSS 像素宽显示，核查通过不等于阅读尺寸下清楚。
- 留白裁剪的盲区（比背景只浅 20 以内的元素不算内容）在新文字下更可能碰到：浅色物体贴着画面边缘时可能被多裁一点。这轮没有遇到。
- 裁留白要求四角都接近白色（每通道 ≥ 235）。模型若把底画成米色或纸色，或实物压到某个角，图就不裁、只缩到 640，内容会显得小。39 张里没有遇到，但新文字比旧文字更可能触发。修复脚本 `vault:repair-figure-whitespace` 用同一判定区分示意图与插画，这类图会被它当成插画跳过；入库时已经缩过，实际无害。
- `docs/specs/2026-12-01-figure-slots.md` 里列的 diagram 包装语「定稿」全文是旧文字，历史文档不改。
- `real` 对电路画的是实物电池、拨杆开关和灯泡，不是电路符号。页面讲的是符号时，要规格自己写明用符号；现行规则没有覆盖。
- 去掉「decoration」后，第三轮 24 次里没有看到多出来的装饰，但样本只有 8 份规格。核查只对规格逐条判定，多出来的装饰只有碰到「恰有 N 个」这类计数才会被拒。
- 样本只有两门乐器、一个分子、一个细胞、一个电路和一张坐标图，规格是手写的。

## 规格写法样本（继续攒，本次不动规则）

| 类别 | 例子 | 结果 |
|---|---|---|
| 精确几何量 | 「恰有两支等长的箭头」「斜率为 −1」（真实 vault，`eigenvalues-and-eigenvectors`） | 各画 3 张全被拒，量出来偏 13–25% |
| 同类图不写精确量 | 「一支指向左上方，一支指向右上方，两支不共线」（真实 vault，`linear-transformations`） | 2 个图位都一次通过 |
| 一组平行线只标其中一条 | 第一轮吉他（品格标「1」「2」「3」）；guitar1（品格标「1品」…，并注明「倒数第 2 条」） | 第一轮 6 张全败（三种包装语各 2）；guitar1 第二轮 0/6（原文字与 real 各 3），第三轮最终文字 2/3。对照：全标的 guitar3 第二轮 4/6，第三轮 2/3。只标一条明显更差，但不是必败 |
| 与讲解无关的状态 | 电路「闭合」 | 第二轮 1/6 通过，第三轮 2/3 通过，累计 9 次里败 6 次，全是开关画成断开 |
| 实物画法还是符号画法 | 电路 | `real` 下默认画实物 |

## 评审处置（2026-12-02，干净上下文子代理，只给 spec、plan 与 diff）

结论：无 Critical；4 条 Important，逐条对照代码与实测数据核实，均属实，已全部处理。

| # | 意见 | 处置 |
|---|---|---|
| I1 | 「清一色黑白线稿」与本文自己的数据矛盾：原文字下水分子、细胞各有 2/3 上了色 | 采纳。目的、原因、代码注释、CHANGELOG 改为「多是线稿、偶尔上色、风格不稳定」 |
| I2 | 第三轮 guitar1 过了 2/3，「12 次全败」「失败都出在规格」没有更新；电路只算了第二轮 | 采纳。样本表按轮次重写（并注明第一轮吉他规格的文字与 guitar1 不同），归因降级为「集中在两份规格，guitar1 不足以定论」 |
| I3 | 「21/24 对 16/24」不是同批对照；第一轮通过的图是否核对过没写 | 采纳。spec、CHANGELOG、模块文档写明非同批；补上第一轮 30 张逐张核对过 |
| I4 | 测试只断言了五个片段，删掉 `simple, flat shading`、`No title…`、`Accuracy matters…` 都不会红 | 采纳。首句、末句改为整句断言。变异检查：分别删掉这三处，测试各红一次，还原后变绿 |

Minor：
- M1（illustration 用例标题过时）已改；M2（`decoration` 断言范围）改为只看包装语部分；M3（「只改首尾两句」）已改；M4（注释清单漏项、措辞不准）已补进「已知不解决」；M5（「18 张」未含第三轮）已改；M6（注释丢了 illustration 的出处）已补回。
- M7（旧 spec 仍列旧包装语为定稿）、M8（diagram 与 illustration 分工变模糊）、M9（修复脚本靠白底四角判定）不改代码，写进了「已知不解决」。
- 评审担心「底不够白导致完全不裁」：对 39 张通过的图量了四角亮度，全部 ≥ 252，没有遇到；没被裁的 5 张是内容本来就占满画布。结论与风险都已写进上文。
