# Netflix Douban Ratings

一个 Chrome/Edge Manifest V3 扩展原型：在 Netflix 页面上识别当前可见影片，显示豆瓣风格评分，并在 popup 里给出当前页面排行榜。

## 当前版本能做什么

- 在 Netflix 卡片上叠加评分 badge。
- 识别当前页面、分类行、搜索结果里可见的影片。
- Popup 展示当前页评分排行榜，支持按分类筛选和最低分过滤。
- 内置豆瓣评分库：打包了 400+ 部热门 Netflix 影视的豆瓣评分，按中英文标题离线匹配。
- 支持配置自己的评分解析后端；配置后端后会优先走后端，本地评分库作为兜底。
- 配置后端时本地缓存评分结果，减少重复请求。
- 未匹配到的影片显示为待匹配，不会生成随机假分。
- 自带一组非官方风格化扩展图标，避免和 Netflix 官方应用混淆。

## 安装测试

1. 打开 Chrome 或 Edge 的扩展管理页。
2. 开启「开发者模式」。
3. 选择「加载已解压的扩展程序」。
4. 选择这个目录：

   `/Users/dily/Documents/Codex/2026-06-12/netflix-netflix/outputs/netflix-douban-ratings-extension`

5. 打开 Netflix 页面，等待几秒后看卡片左上角 badge。
6. 点击浏览器扩展图标，可以看到当前页面排行榜。

## 内置豆瓣评分库

默认不需要你自己搭后端。扩展把一份全量豆瓣评分数据集（约 12.3 万部、有有效评分的电影与剧集）打包在 `data/douban-ratings.json` 里，service worker 启动后异步加载并在本地完成匹配：

1. 用 Netflix 页面识别到的标题做归一化（去掉「季 / Season N」等噪音）。
2. 在评分库里按中文名、英文名、原文名和常见别名查找对应条目。
3. 同名多条时用年份辅助挑选，命中后直接取豆瓣评分与评价人数。

### 数据来源与重建

- 数据来自公开数据集 [`qundao/data-douban-movies`](https://huggingface.co/datasets/qundao/data-douban-movies)（豆瓣电影/剧集快照），并合并了仓库内手工补充的英文 Netflix 标题别名。
- 重新生成数据：下载数据集 parquet 后运行

```bash
pip install pyarrow
python3 scripts/build-douban-dataset.py \
  --parquet /path/to/douban.parquet \
  --out data/douban-ratings.json
```

> 说明：早期版本依赖豆瓣的匿名搜索接口实时取分，该接口已被豆瓣关闭（对任何标题都只返回空结果），所以改为内置评分库。库内分数是数据集快照（约 2025-08），可能与豆瓣实时分有小幅出入；少数未收录或仅有非英文别名的影片卡片会显示 `豆瓣 ?`。需要更全或更新的数据时，可以重建 JSON，或配置自己的后端。

## 可选后端接口约定

扩展会向你配置的后端发送 POST 请求：

```json
{
  "items": [
    {
      "key": "netflix:81280792",
      "title": "Stranger Things",
      "titleId": "81280792",
      "year": "",
      "category": "Trending Now",
      "url": "https://www.netflix.com/watch/81280792"
    }
  ]
}
```

后端返回：

```json
{
  "items": [
    {
      "key": "netflix:81280792",
      "score": 8.9,
      "votes": 420000,
      "matchedTitle": "怪奇物语",
      "url": "https://movie.douban.com/subject/26302614/",
      "confidence": 0.93,
      "source": "backend"
    }
  ]
}
```

关键字段：

- `key`：必须原样返回，用于把评分贴回对应 Netflix 卡片。
- `score`：0 到 10 的评分。
- `votes`：评价人数。
- `matchedTitle`：实际匹配到的豆瓣标题。
- `confidence`：0 到 1，低于 0.58 会被视为弱匹配。
- `source`：建议填 `backend`。

## 本地后端示例

这个目录里有一个最小示例：

```bash
node resolver-server.example.mjs
```

然后在扩展 popup 里把后端接口填成：

```text
http://localhost:8787/resolve
```

这个示例只返回少量硬编码数据。正常使用时可以先不启用它，直接用内置豆瓣评分库。

如果后端部署到线上域名，需要把该域名加入 `manifest.json` 的 `host_permissions`。当前默认只放行 Netflix、本机 `localhost` 和 `127.0.0.1`（内置评分库是离线数据，无需任何外部域名权限）。

## 数据策略建议

第一阶段不要追求 Netflix 全量片库。更稳的路线是：

1. 先识别用户当前页面可见内容。
2. 后端用 `英文名 + 年份 + 类型` 做候选搜索。
3. 能拿到 IMDb/TMDb ID 时优先用 ID 辅助匹配。
4. 保存人工确认过的 Netflix title id 到豆瓣 subject id 映射。
5. 基于用户本地浏览缓存做「当前页排行榜」「分类页排行榜」「我的 Netflix 高分榜」。

全量排行榜需要持续维护 Netflix 地区片库、下架状态和分类映射，技术和合规成本都明显更高，适合放到后续版本。

## 合规边界

这个原型没有抓取 Netflix 全量数据。它只读取用户浏览器里已经展示的 Netflix 页面标题，然后用内置豆瓣评分库按标题离线匹配评分，不向第三方发起请求。后续更稳的生产形态仍建议走自己的后端缓存和人工纠错流程。
