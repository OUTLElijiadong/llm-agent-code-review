---
标题: 原生客户端「删除项目」404 的发现与 4.10.61 修复
类型: 修复验收
状态: 2026-12-20
更新日期: 2026-12-20
观察时间: 2026-12-20 22:45–23:00 Asia/Taipei
来源: 真实点击（自建 E2E 项目）+ 后端日志 + 代码
置信度: 高
---
# 原生客户端「删除项目」404 → 4.10.61

## 发现（真实点击，自建项目）

按用户授权做真实提交类测试：新建自建项目 **E2E-真实点击-20261220-2245**（id 180）→ 上传 `e2e_prism_demo_20261220.js`（版本 1）→ 发起审查 → 任务 **#257** success（1/1 文件，2 问题，84 分，14.5s）→ 报告/问题中心均出现（问题中心 115→117 条）→ 删除该项目。

删除确认页输入完整项目名 → 确认删除后提示「内容不存在或已移除。请先重新读取项目。」但 DB 里 project 180 仍 active。

后端日志：
```
POST /api/projects/180/confirmed-deletion HTTP/1.1" 404 Not Found
```

- 原生 Rust `clients/tauri/src-tauri/src/desktop_library.rs` 的 `DeleteProject` 调 `POST /api/projects/{id}/confirmed-deletion` + `{"expected_name":...}`，然后 GET 项目期望 404。
- 后端只有 `DELETE /api/projects/{id}`（web 端用），没有 `confirmed-deletion` 路由 → 404。
- 这是原生独有的提交类 bug（之前只做了只读页面巡检，没触发到）。

## 修复

- `backend/app/api/v1/projects.py`：新增 `POST /{project_id}/confirmed-deletion`（`require_permission(PROJECT_DELETE)`）：读项目详情核对 `project_name == expected_name`（不一致 → 409 ConflictError）；一致 → `project_service.delete_project` 软删除 + `audit_service.log("project_delete")`；之后 GET 项目 404，符合 Rust 侧预期。
- `backend/app/schemas/project.py`：新增 `ProjectConfirmedDeletionIn(expected_name: str, 1..100)`。
- `backend/tests/unit/api/test_project_confirmed_deletion_api.py`：3 个断言场景（错误名 409+未删 / 正确名 200+deleted / 无权限 403+未删）→ 2 passed。
- VERSION 4.10.61；无客户端改动；未动 121 指纹钉住文件。

## 部署与复测

（部署完成后补。）

## 部署与复测（2026-12-20 23:00 CST）

- 4.10.61 发布：`发布完成 2026-12-20T14:58:09Z`（DEPLOYED_AT_UTC 14:57:40Z，sha e2325192…），备份 `code_review_20261220T144803Z_e2325192f1ca.sql.gz`，隔离恢复 188 表 / 128_butler_council，ops-check EXIT=0 ok，readyz 4.10.61，cr_backend ~245.7MiB/768MiB，executors active。
- 复测：云端项目列表 → E2E 项目 → 删除项目 → 输入全名 → 确认删除 → **直接回到 云端项目列表，E2E 不再出现**；`POST /api/projects/180/confirmed-deletion` → **200**；DB project 180 `status=deleted`（14:58:32）。
- 删除后：审查报告中心 22→21 条（E2E 报告消失）、问题中心 117→115 条（e2e 两条消失）、云端审查任务无 E2E。
- 另新建第二个自建项目 **E2E-编辑测试-20261220-2300**（id 181）→ 编辑项目资料（改描述）→ 保存 → 详情显示新描述 → 走同一删除流程 → 列表消失（status deleted）。
- 两个自建项目 180/181 均已删；未动任何原有数据（既有项目/报告/问题计数回到原样）。
