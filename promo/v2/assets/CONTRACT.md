# 素材约定（各子代理共用，按此命名）
- A0.jpg            开场提示词对应成图（从 A1–A8 中挑出的那张的拷贝），A0.txt 存原样提示词
- A1..A8_p.jpg      竖 3:4 海报；A1..A8_l.jpg 横 16:9 海报（A1咖啡 A2香水 A3护肤 A4中秋月饼 A5运动鞋 A6茶饮 A7珠宝 A8新能源车）
- V1.mp4 + frames/v1/%04d.jpg   A0 首帧生视频，60fps 抽帧
- clips/C1..Cn.mp4  另外生成的 4–6 段视频（V2 的原料）
- V2/NN/cover.jpg + V2/NN/%03d.jpg   ≥24 条批量混剪成片的封面与 2 秒片段帧（9:16）
- U1..U6.png        界面截图 4080×2580（U1工作台墨主题 U1p宣主题，U2生图 U3生视频 U4剪辑 U5专家团 U6获客看板）
- T1.json           专家团对话节选 [{expert, color, text}]
- L1.json           评论 [{name, avatarChar, text, intent:bool, score}]
- mark.svg          风车矢量
- README.md         每个素材的提示词 / 模型 / 任务 id
grsai Key 只从 /tmp/claude-0/-root-projects/82ae139e-eb5f-45d5-99af-abf17df754b2/scratchpad/grsai.key 读取，绝不写进任何项目文件、日志、README 或 zip。
