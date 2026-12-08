# 全球金融风险雷达（重建中）

每日更新的宏观风险简报。这是重建中的新版，尚未替换现有网站。

- 首页主读数：美国金融研究办公室（OFR）金融压力指数原值。不提供概率、仓位或买卖建议。
- 工程：Node 24，零依赖，静态页面。
- 依据：[保留清单](docs/keep-list.md)。

```
npm run build   # 取数并生成 site/data/radar-data.json
npm run check   # 数据契约校验
npm test        # 测试
npm run serve   # 本地预览
```

本站内容用于风险观察与证据整理，不构成投资建议。
