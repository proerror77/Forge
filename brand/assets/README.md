# CI Assets

这个目录用于存放 ManDoNothing / Operation Forge 的品牌资产源文件。

## 当前资产

```text
brand/assets/
├── logo-primary.svg   # ManDoNothing 黑色主 logo；白底 / paper 背景使用
├── logo-inverted.svg  # 深色背景使用；由 primary 反白生成
├── logo-icon.svg      # icon / favicon / 小尺寸标记的当前占位版本
├── logo-primary-1024.png # deck、PDF、预览图可直接引用的高分辨率 PNG
└── README.md
```

说明：当前 `logo-primary.svg` 是 SVG 容器内嵌 PNG 图像，可作为对外材料的主 logo 使用；后续如需印刷、超大尺寸展示或精细动画，建议补一版纯 vector SVG。

---

建议文件结构：

```text
brand/assets/
├── logo-primary.svg
├── logo-inverted.svg
├── logo-icon.svg
├── favicon-16.png
├── favicon-32.png
├── app-icon-192.png
├── app-icon-512.png
└── ci-reference.png
```

当前 CI 规则见：

- `brand/ci-system.md`
- `brand/ci-config.json`
- `brand/ci-tokens.css`

资产使用原则：

- `ManDoNothing` 用作公司 / 顾问品牌抬头。
- `Operation Forge` 用作产品化服务名。
- 客户入口材料优先使用完整 logo；页脚、favicon、UI 组件可使用 icon。
- 合同正文不强行视觉化，封面和页脚统一品牌即可。
