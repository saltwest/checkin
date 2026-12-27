# Checkin

GitHub Actions 实现 **Railgun** 自动签到（https://railgun.info/console）。

> 固定签到 `railgun.info`，不使用 `DOMAIN` Secret。

## 使用说明

需要配置的 Secret：

1. 登录 https://railgun.info/console（签到按钮在控制台首页，积分页是 `/console/points`）
2. 按 F12 → Network → 刷新 → 点任一站点请求 → Request Headers，整行复制 `Cookie`
   - Railgun 会话必需字段：`koa:sess` + `koa:sess.sig`
   - 建议整行复制、全部带上
3. 把 Cookie 填入 Secret `RAILGUN`
4. 把同一浏览器的 User-Agent 填入 Secret `RAILGUN_UA`
   （浏览器控制台执行 `navigator.userAgent` 获取；UA 与登录浏览器不一致可能返回「没有权限」）
5. 启用 Actions，每天北京时间 **20:00** 计划签到（`.github/workflows/run.yml` 的 cron，
   GitHub 调度可能延迟）。也可以在 Actions 页手动 Run workflow 立即签一次。

## 多账号

- 除 `RAILGUN` 外，可继续新增 `RAILGUN2`、`RAILGUN3` … 直到 `RAILGUN20`，
  每个 Secret 独立存放一个账号的 Cookie；单个变量内也支持换行分隔多个 Cookie
- 同一 Cookie 重复出现会自动跳过并告警，避免重复签到
- UA：`RAILGUN_UA` 通用（按行对应，只写一行则共用）；
  `RAILGUN_UA2` / `RAILGUN2_UA` 等可给指定账号单独配 UA

## 自动兑换

满 500 积分自动兑换 100 天（`plan500`），默认关闭：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `AUTO_EXCHANGE` | false | 填 `true` 才开启自动兑换 |
| `EXCHANGE_THRESHOLD` | 500 | 兑换触发阈值，积分 ≥ 该值时自动兑换 |

## 推送通知

配置 Secret `NOTIFY`，支持多行多个渠道：

- WxPusher：`wxpusher:{token}:{uid}`
- PushPlus：`pushplus:{token}`
- Bark：`bark:{key}`
- 企业微信：`qyweixin:{key}`
- Console：`console:log`（只打日志，调试用）

## 说明

- 签到接口：`POST /api/user/checkin`，请求体 `{"token":"railgun.info"}`，
  与 Railgun 控制台前端一致（2026-12-27 核对），无 challenge、无人机验证
- 签到返回非 0 时会再查 `/api/user/points` 的 `checkedIn`，
  已签到按成功处理
- Cookie 和接口输出包含账号敏感信息，不要公开；日志只打印 Cookie 字段名，不打印值
- 本地调试：`npm test` 跑离线测试；`RAILGUN='koa:sess=...; koa:sess.sig=...' npm run main`

## Quantumult X / Surge / Loon 脚本签到

仓库里的 `railgun-checkin.js` 可在 Quantumult X、Surge、Loon、Stash 里定时执行。
Cookie 通过脚本参数传入，不要写进仓库：

Quantumult X，在 `[task_local]` 加一行：

```
0 20 * * * https://raw.githubusercontent.com/saltwest/checkin/main/railgun-checkin.js, tag=Railgun签到, argument=cookie=你的Cookie, enabled=true
```

Surge，在 `[Script]` 加一行：

```
Railgun签到 = type=cron,cronexp="0 20 * * *",timeout=60,script-path=https://raw.githubusercontent.com/saltwest/checkin/main/railgun-checkin.js,argument="cookie=你的Cookie"
```

Loon，在 `[Script]` 加一行：

```
cron "0 20 * * *" script-path=https://raw.githubusercontent.com/saltwest/checkin/main/railgun-checkin.js, tag=Railgun签到, argument=cookie=你的Cookie
```

时间是手机本地时间，每天 20:00。手机脚本需要 App 在后台运行且网络正常，
可靠性不如 GitHub Actions，建议二选一，避免重复签到提示。
