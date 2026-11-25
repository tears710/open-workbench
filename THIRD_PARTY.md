# 第三方组件与许可

本仓库自身以 [ISC](LICENSE) 许可发布。以下第三方文件随仓库分发，遵循各自许可，原文见对应目录。

| 组件 | 位置 | 版本 | 许可 | 说明 |
| --- | --- | --- | --- | --- |
| three.js | `assets/vendor/three/` | 随仓库冻结（源码头部为 2010-2022） | MIT（见 `assets/vendor/three/LICENSE`） | 3D / 关系星图渲染 |
| PDF.js | `assets/vendor/pdfjs/` | 随仓库冻结（Mozilla Foundation, 2023） | Apache-2.0 | 本地 PDF 预览 |
| GSAP | `assets/vendor/gsap.min.js` | 3.15.0 | [GreenSock Standard License](https://gsap.com/standard-license) | 入场/过渡动画 |

说明：

- **GSAP 不是 OSI 许可**：Standard License 允许在网站/应用中免费使用与随应用分发，但禁止用于与 GreenSock 产品竞争的
  产品，也不允许单独再分发插件源码。若你的使用场景不满足该许可，请自行移除 `assets/vendor/gsap.min.js` 及引用
  （动画会退化为无动画，功能不受影响），或购买对应商业许可。
- three.js、PDF.js 的许可允许再分发；请保留文件头与 LICENSE。
- 其余代码、样式、图标为本项目原创或已获授权；客户材料、个人数据不随仓库分发。
