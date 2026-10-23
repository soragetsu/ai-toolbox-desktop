# AI 办公室素材许可证清单

本目录素材均可随应用商用分发。新增任何素材前必须先在这里登记。

## 1. Kenney Furniture Kit

- 作者：Kenney（Kenney Vleugels, www.kenney.nl）
- 来源：https://kenney.nl/assets/furniture-kit
- 许可证：**CC0 1.0 Universal（公共领域）**，原文见 `kenney-furniture-kit/License.txt`
- 商用：允许；署名：不要求（此处自愿署名）；修改/再分发：允许
- 下载日期：2026-10-24
- 改动：由 `apps/desktop/scripts/office-sprites.py` 从官方 Isometric 渲染图裁掉透明边、记录原点与包围盒（`studio-sprites.json`），未改像素内容
- 用到的文件（每个含 NE/NW/SE/SW 四个视角）：`benchCushion`�`bookcaseClosedWide`�`bookcaseOpen`�`books`�`cabinetTelevision`�`cardboardBoxClosed`�`chairCushion`�`chairDesk`�`chairModernCushion`�`coatRackStanding`�`computerKeyboard`�`computerScreen`�`desk`�`deskCorner`�`kitchenBar`�`kitchenCabinet`�`kitchenCoffeeMachine`�`kitchenFridgeLarge`�`kitchenMicrowave`�`kitchenSink`�`lampRoundFloor`�`lampSquareTable`�`laptop`�`loungeChair`�`loungeDesignSofa`�`loungeSofa`�`plantSmall1`�`plantSmall2`�`plantSmall3`�`pottedPlant`�`radio`�`rugDoormat`�`rugRectangle`�`rugRound`�`rugRounded`�`sideTable`�`speaker`�`stoolBar`�`table`�`tableCoffee`�`trashcan`

## 2. Kenney Nature Kit

- 作者：Kenney（www.kenney.nl）
- 来源：https://kenney.nl/assets/nature-kit
- 许可证：**CC0 1.0 Universal**，原文见 `kenney-nature-kit/License.txt`
- 商用：允许；署名：不要求；修改/再分发：允许
- 下载日期：2026-10-24
- 改动：同上，仅裁透明边（只用 SE 视角）
- 用到的文件：`crop_carrot`�`crop_pumpkin`�`crop_turnip`�`crops_cornStageD`�`flower_purpleA`�`flower_redA`�`flower_yellowA`�`grass`�`grass_large`�`log_stack`�`mushroom_red`�`plant_bushDetailed`�`plant_bushLarge`�`plant_bush`�`rock_largeA`�`rock_smallA`�`stump_round`�`tree_default`�`tree_detailed`�`tree_fat`�`tree_oak`�`tree_pineRoundA`�`tree_pineTallA`�`tree_simple`

## 3. 原创 / 代码绘制（无第三方素材）

- **员工角色「小屏仔」**：`components/office/studio/buddy.ts` 用 Canvas 代码绘制的原创体素小人（方块身体 + 屏幕脸 + 配饰）。不是 Anthropic / Claude 的任何素材或形象，也没有参照受版权保护的角色。**角色定稿待用户确认。**
- **代码几何占位**：墙体、地板、玻璃隔断、白板、小黑板、成果墙相框、木牌、远处楼群、马路、路灯、光照与天空均为 `components/office/studio/render.ts` 中的代码几何，无图片素材。
