# DSH 官方插件市场提交清单

## 已完成 / 可在仓库内核对

- [x] `engines.dsh` 声明（`>=0.2.1-rc.2 <0.3.0`）
- [x] bundle patch + Host/Client 导出
- [x] 运行时 `Config` schema（DSH 插件设置表单）
- [x] 中英文 `meta.title` / `meta.description`
- [x] 512×512 图标（置于包内）
- [x] 中英文市场说明（`docs/MARKETPLACE.*.md`）
- [x] 路径/数据/费用/限制说明
- [x] 无 runtime `dependencies`；依赖在构建时打包
- [x] 测试覆盖 `Config` 默认值

## 提交前仍需外部动作

- [ ] B 站企业主体完成 DeepSeek Harness 开放平台企业认证；
- [ ] 确认 `@bilibili` npm scope 归属企业账号并完成 dist-tag 权限验证；
- [ ] 发布 npm 包（市场按 npm 版本自动触发升级审核）；
- [x] 提供 2 张 1280×720 展示图（`docs/marketplace/screenshots/01-home.png`、`02-weekly.png`），提交前可再补充；
- [ ] 确认企业公开主页、插件分类与联系邮箱；
- [ ] 安全审核前确认 Skill 安装策略（随包/固定版本/校验）和外部链接白名单。
- [ ] npm 发布与市场联系人/审核提交。

## 可选 P1

- [ ] 对话内原生卡片：预检、预览、提交确认、数据反馈；
- [ ] 当前工作区自动识别 Toy 包，减少手填宿主路径；
- [ ] 长任务进度 / pending 状态 / 发布恢复；
- [ ] DSH Go 原生 `dshGo` 视图与手机端适配；
- [ ] 发布模板 / 制作台入口。
