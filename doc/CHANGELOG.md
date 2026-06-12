# 更新日志

本文件记录 Netflix Douban Ratings 扩展的版本变更。

## [0.3.0] - 2026-06-12

### 新增
- 内置豆瓣评分库升级为全量第三方数据：基于公开数据集 [`qundao/data-douban-movies`](https://huggingface.co/datasets/qundao/data-douban-movies)（豆瓣电影/剧集快照），筛选出有有效评分的 **122,991** 部影视（电影约 8.2 万、剧集约 4.1 万），含豆瓣评分、评价人数、年份、中英文/原文别名与豆瓣链接。
- 新增构建脚本 `scripts/build-douban-dataset.py`：读取 parquet → 清洗别名（去除方向控制符、按「/」拆分、生成去「第 X 季 / Season N」变体）→ 合并仓库手工补充库 → 输出紧凑 JSON。

### 变更
- 数据格式由 `data/douban-ratings.js`（`importScripts` 同步加载）改为 `data/douban-ratings.json`（service worker 内 `fetch` 异步加载 + 懒建索引），避免大体积数据阻塞 worker 启动。
- 手工库改为「补缺 + 补别名」策略：第三方已收录的影片保留其真实评分，仅把手写库多出来的英文 Netflix 标题等别名并入（本次补充别名 289 条、新增 8 条），显著提升英文界面下的命中率（如 The Glory、Squid Game、Money Heist、The Witcher 等此前因数据集缺英文名而漏匹配的剧集）。
- `background.js`：`resolveWithBuiltin` / `getBuiltinIndex` 改为异步；加载失败不缓存空索引，下次调用可重试。

### 移除
- 删除手工维护的 `data/douban-ratings.js`（409 条）及其 `importScripts` 引用，统一由全量 JSON 提供。

### 说明
- 评分库为数据集快照（约 2025-08），可能与豆瓣实时分有小幅出入；极少数标题（如 Alice in Borderland）暂未收录或仅有非英文别名，卡片会显示 `豆瓣 ?`。重建数据可运行 `python3 scripts/build-douban-dataset.py`（需 `pyarrow` 与 parquet 源文件）。

## [0.2.0] - 2026-06-12

### 修复
- 修复卡片不再显示豆瓣评分的问题。根因是早期版本依赖豆瓣匿名搜索接口（`movie.douban.com/j/subject_suggest`）实时取分，该接口已被豆瓣关闭，对任何标题都只返回空结果，导致整条「搜索 → 取条目 ID → 查评分」链路断裂，每部影片都落到「豆瓣 ?」。

### 新增
- 内置豆瓣评分库：在 `data/douban-ratings.js` 中打包 400+ 部热门 Netflix 影视的豆瓣评分、评价人数与中英文别名，完全离线匹配。
- background 新增 `resolveWithBuiltin`：按归一化标题（去除「季 / Season N」等噪音）和别名查找，同名多条时用年份辅助挑选。

### 变更
- 调整评分解析顺序：未配置后端时直接走内置评分库（本地查询、不读写缓存，更新数据集即时生效）；配置后端时后端优先，失败回退内置评分库。
- 移除已失效的豆瓣实时抓取代码与相关函数，避免每次发起必然失败的网络请求与延时。
- `manifest.json` 移除 `movie.douban.com` / `m.douban.com` 的 host 权限（内置评分库为离线数据，无需外部域名）。
- popup 文案由「使用内置豆瓣解析器」改为「使用内置豆瓣评分库」，并将 `builtin` 来源计入豆瓣统计。

### 说明
- 评分库为整理时的快照，可能与豆瓣实时分有小幅出入；未收录的影片仍显示 `豆瓣 ?`，可按需补充数据集或配置自建后端。

## [0.1.2]

- 内置豆瓣实时解析、当前页排行榜、本地缓存等早期原型功能。
