// ========== 工具函数：敏感信息脱敏 ==========
const mask = (str, startLen = 4, endLen = 4) => {
  if (!str || typeof str !== 'string') return '***'
  if (str.length <= startLen + endLen) return '*'.repeat(str.length)
  return str.slice(0, startLen) + '****' + str.slice(-endLen)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ========== Railgun 签到协议 ==========
// 签到站点：https://railgun.info/console 。
// 2026-12-27 核对 Railgun 控制台前端：签到按钮在控制台首页，直接
// POST /api/user/checkin，请求体 { token: "railgun.info" }，
// 没有 challenge / nonce / proof，也没有人机验证步骤。
// 积分 GET /api/user/points，兑换 POST /api/user/exchange（JSON）。
const RAILGUN_DOMAIN = 'railgun.info'

// ========== 判定辅助：服务端是否「看起来成功、实际降级」 ==========
// 协议变更时服务端未必直接报错，可能返回 code:0 但只给 Base 保底分，
// 或返回 code:1 假装已签到。因此不能只看 code，必须交叉核对得分与流水。
const BEIJING_OFFSET_MS = 8 * 3600 * 1000

const beijingDate = (input) => {
  if (input == null) return null
  const ms = typeof input === 'number' ? (input < 1e12 ? input * 1000 : input) : new Date(input).getTime()
  if (!Number.isFinite(ms)) return null
  return new Date(ms + BEIJING_OFFSET_MS).toISOString().slice(0, 10)
}

const todayBeijing = () => beijingDate(Date.now())

// 从积分流水里判断今天是否真有记录：true / false / null(结构无法解析)
const hasRecordToday = (list) => {
  if (!Array.isArray(list) || list.length === 0) return null
  const today = todayBeijing()
  const dates = list
    .slice(0, 8)
    .map((it) => beijingDate(it?.time ?? it?.createdAt ?? it?.created_at ?? it?.date))
    .filter(Boolean)
  if (!dates.length) return null
  return dates.includes(today)
}

// ========== 请求头构造 ==========
// Railgun 目前不要求 UA，不固定写死；以后有要求再加。
const buildHeaders = (domain) => ({
  accept: '*/*',
  'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
  origin: `https://${domain}`,
  referer: `https://${domain}/console`,
  'sec-fetch-dest': 'empty',
  'sec-fetch-mode': 'cors',
  'sec-fetch-site': 'same-origin',
})

// ========== Cookie 结构诊断 ==========
// Railgun 会话是 koa:sess 这一对。
const REQUIRED_COOKIE_FIELDS = [
  { label: 'koa:sess', variants: ['koa:sess', 'koa.sess'] },
  { label: 'koa:sess.sig', variants: ['koa:sess.sig', 'koa.sess.sig'] },
]

const OPTIONAL_COOKIE_FIELDS = []

const parseCookieNames = (cookie) =>
  String(cookie || '')
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const eq = part.indexOf('=')
      if (eq === -1) return `(缺少name)${part.slice(0, 4)}…`
      return part.slice(0, eq).trim()
    })

const diagnoseCookie = (cookie) => {
  const raw = String(cookie || '')
  const names = parseCookieNames(raw)
  const named = names.filter((n) => !n.startsWith('(缺少name)'))
  const has = (group) => group.variants.some((v) => named.includes(v))
  return {
    names,
    named,
    hasAssign: raw.includes('='),
    missing: REQUIRED_COOKIE_FIELDS.filter((g) => !has(g)).map((g) => g.label),
    optionalMissing: OPTIONAL_COOKIE_FIELDS.filter((g) => !has(g)).map((g) => g.label),
  }
}

// ========== 多账号环境变量收集 ==========
const MAX_ACCOUNT_SLOTS = 20

const splitEnvLines = (value) =>
  String(value ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^["']|["']$/g, '').trim())
    .filter(Boolean)

const collectAccounts = () => {
  const accounts = []
  const seen = new Map()

  for (let slot = 1; slot <= MAX_ACCOUNT_SLOTS; slot++) {
    const envName = slot === 1 ? 'RAILGUN' : `RAILGUN${slot}`
    const cookies = splitEnvLines(process.env[envName])
    if (!cookies.length) continue

    cookies.forEach((cookie, i) => {
      if (seen.has(cookie)) {
        console.log(
          `⚠️  ${envName} 中第 ${i + 1} 条 Cookie 与 ${seen.get(cookie)} 中的记录重复，已自动跳过`
        )
        return
      }
      seen.set(cookie, envName)
      accounts.push({ envName, cookie })
    })
  }

  return accounts
}

// ========== Railgun 签到 ==========
const doCheckin = async (domain, headers) => {
  const res = await fetch(`https://${domain}/api/user/checkin`, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ token: domain }),
  })
  if (!res.ok) throw new Error(`签到接口HTTP错误: ${res.status} ${res.statusText}`)
  return res.json()
}

// 签到返回非 0 时，Railgun 前端会再查积分流水确认是否已签到，这里照做。
const fetchPoints = async (domain, headers) => {
  const res = await fetch(`https://${domain}/api/user/points`, { method: 'GET', headers })
  if (!res.ok) throw new Error(`积分接口HTTP错误: ${res.status}`)
  const data = await res.json()
  if (data?.code !== 0) throw new Error(`获取积分失败: ${data?.message || '未知错误'}`)
  return data
}

// ========== Railgun 签到核心逻辑 ==========
const railgun = async () => {
  const notice = []
  const pointsSummary = []
  let successCount = 0
  let failCount = 0
  let criticalAnomalies = 0
  console.log('========== Railgun 签到任务开始 ==========')

  const accounts = collectAccounts()
  if (!accounts.length) {
    console.log('⚠️  未配置 RAILGUN / RAILGUN2 / RAILGUN3… 任一环境变量，跳过签到任务')
    return notice
  }

  const sources = [...new Set(accounts.map((a) => a.envName))]
  console.log(`📋 共检测到 ${accounts.length} 个账号`)
  console.log(`📋 环境变量来源: ${sources.join('、')}`)

  for (const [index, account] of accounts.entries()) {
    const accountNo = index + 1
    const tag = `账号 ${accountNo}|${account.envName}`
    const anomalies = []
    console.log(`\n[${tag}] ---------- 开始处理 ----------`)
    console.log(`[${tag}] Cookie: ${mask(account.cookie)}`)

    const diag = diagnoseCookie(account.cookie)
    console.log(`[${tag}] Cookie 字段(${diag.named.length}): ${diag.named.join('、') || '无'}`)
    if (!diag.hasAssign) {
      console.log(
        `[${tag}] ⚠️ Cookie 不含 "name=value" 结构，可能只粘贴了值；请从 DevTools → Network → 该请求的 Cookie 请求头整行复制`
      )
    }
    if (diag.missing.length) {
      console.log(
        `[${tag}] ⚠️ 缺少必需字段: ${diag.missing.join('、')}——实测缺任意一项都会返回 code=-2，请重新完整复制 Cookie`
      )
    } else if (diag.optionalMissing.length) {
      console.log(`[${tag}] ℹ️ 未包含可选项: ${diag.optionalMissing.join('、')}（不影响鉴权）`)
    }

    try {
      // 固定签 Railgun。旧的 DOMAIN Secret 不再使用。
      const domain = RAILGUN_DOMAIN
      if (process.env.DOMAIN && process.env.DOMAIN !== RAILGUN_DOMAIN) {
        console.log(`[${tag}] ℹ️ 已忽略 DOMAIN=${process.env.DOMAIN}，固定签到 ${RAILGUN_DOMAIN}`)
      }
      const headers = { ...buildHeaders(domain), cookie: account.cookie }

      console.log(`[${tag}] 目标域名: ${domain}`)

      // 1. 带挑战签到
      console.log(`[${tag}] 正在执行签到请求...`)
      const action = await doCheckin(domain, headers)
      console.log(`[${tag}] 签到接口响应码: ${action?.code ?? '无'}`)

      let alreadyCheckedIn =
        action?.code === 1 || /repeats|already/i.test(String(action?.message || ''))
      if (action?.code !== 0 && !alreadyCheckedIn) {
        try {
          const pointsCheck = await fetchPoints(domain, headers)
          if (pointsCheck?.checkedIn) alreadyCheckedIn = true
        } catch { /* 查不到就按原错误抛出 */ }
      }
      if (action?.code === 4 && action?.reason === 'device-mismatch') {
        throw new Error(
          `设备校验不通过（device-mismatch）：当前会话与登录设备不一致。` +
            `loginDevice=${action?.loginDevice || '?'} currentDevice=${action?.currentDevice || '?'}。` +
            `请用同一浏览器重新登录并同步更新 Cookie`
        )
      }
      if (action?.code !== 0 && !alreadyCheckedIn) {
        throw new Error(
          `${action?.message || '签到失败'} (code=${action.code}${action?.reason ? ', reason=' + action.reason : ''})`
        )
      }
      let gained = null
      if (alreadyCheckedIn) {
        console.log(`[${tag}] 今日已签到过，继续查询剩余天数与积分...`)
      } else {
        gained = Number(action?.points)
        console.log(
          `[${tag}] 本次获得积分: ${Number.isFinite(gained) ? gained + ' 分' : '未返回'} | 服务端消息: ${action?.message || ''}`
        )
      }

      // 2. 账号状态
      console.log(`[${tag}] 正在获取账号状态...`)
      const statusRes = await fetch(`https://${domain}/api/user/status`, { method: 'GET', headers })
      if (!statusRes.ok) throw new Error(`状态接口HTTP错误: ${statusRes.status} ${statusRes.statusText}`)
      const status = await statusRes.json()
      console.log(`[${tag}] 状态接口响应码: ${status?.code ?? '无'}`)
      if (status?.code !== 0) {
        throw new Error(`登录状态异常: ${status?.message || '未知错误'} (code=${status.code})`)
      }
      const leftDays = Number(status?.data?.leftDays)
      const accountEmail = status?.data?.email || status?.email || `账号${accountNo}`

      // 3. 积分 + 加成构成
      let currentPoints = null
      let pointsHistory = []
      let streakDays = null
      try {
        console.log(`[${tag}] 正在获取积分...`)
        const pointsData = await fetchPoints(domain, headers)
        currentPoints = Number(pointsData?.points) || 0
        const streak = pointsData?.streak ?? 0
        const history = pointsData?.history || pointsData?.list || []
        pointsHistory = Array.isArray(history) ? history : []
        streakDays = streak
        console.log(`[${tag}] 💰 当前积分: ${currentPoints} 点 | 连续签到: ${streak} 天`)
        pointsSummary.push(`账号${accountNo}(${account.envName}): ${currentPoints} 点 / 连续 ${streak} 天`)
        if (!alreadyCheckedIn && Number(streak) === 0) {
          anomalies.push({ level: 'warning', text: '签到成功但连续天数为 0，连续签到将无法累计' })
          console.log(`[${tag}] 🚨 连续天数异常: 签到成功却 streak=0`)
        }
        if (alreadyCheckedIn) {
          const recorded = pointsData?.checkedIn ?? hasRecordToday(history)
          if (recorded === false) {
            anomalies.push({ level: 'critical', text: '返回「今日已签到」但积分流水中没有今天的记录' })
            console.log(`[${tag}] 🚨 状态矛盾: 响应称今日已签到，但流水无今日记录`)
          } else if (recorded === null) {
            console.log(`[${tag}] ℹ️ 积分流水结构无法解析，跳过今日记录校验`)
          } else {
            console.log(`[${tag}] ✅ 已签到状态校验通过: 流水含今日记录`)
          }
        }
      } catch (pointsErr) {
        console.warn(`[${tag}] ⚠️ 积分查询失败: ${pointsErr.message}`)
        pointsSummary.push(`账号${accountNo}(${account.envName}): 查询失败`)
      }

      // 5. 自动兑换
      const autoExchange = String(process.env.AUTO_EXCHANGE || 'false').toLowerCase() === 'true'
       console.log(`[${autoExchange}]`)
      const exchangeThreshold = Number(process.env.EXCHANGE_THRESHOLD || 500)
      if (autoExchange && currentPoints != null && currentPoints >= exchangeThreshold) {
        try {
          console.log(`[${tag}] 积分 ${currentPoints} ≥ ${exchangeThreshold}，自动兑换 100 天...`)
          const exRes = await fetch(`https://${domain}/api/user/exchange`, {
            method: 'POST',
            headers: { ...headers, 'content-type': 'application/json' },
            body: JSON.stringify({ planType: 'plan500' }),
          })
          if (!exRes.ok) throw new Error(`兑换接口HTTP错误: ${exRes.status}`)
          const ex = await exRes.json()
          if (ex?.code !== 0) throw new Error(`${ex?.message || '兑换失败'} (code=${ex?.code})`)
          const remain = Number(ex?.points) || 0
          console.log(`[${tag}] ✅ 自动兑换成功，剩余积分: ${remain}`)
          notice.push(
            `【账号${accountNo}】自动兑换成功`,
            `兑换结果: ${ex?.message || '消耗500积分兑换100天'}`,
            `剩余积分: ${remain}`
          )
        } catch (exErr) {
          console.error(`[${tag}] ⚠️ 自动兑换异常（不影响签到结果）: ${exErr.message}`)
          notice.push(`【账号${accountNo}】自动兑换失败`, `错误: ${exErr.message}`)
        }
      } else if (autoExchange) {
        console.log(
          `[${tag}] 积分 ${currentPoints ?? '未知'} 未达到 ${exchangeThreshold}，本次不兑换`
        )
      } else {
        console.log(`[${tag}] 自动兑换已关闭`)
      }

      console.log(`[${tag}] ✅ ${alreadyCheckedIn ? '今日已签到过' : '签到成功'}`)
      console.log(`[${tag}] 返回消息: ${action?.message || ''}`)
      console.log(`[${tag}] 剩余天数: ${leftDays} 天`)
      console.log(`[${tag}] 当前积分: ${currentPoints != null ? currentPoints + ' 点' : '查询失败'}`)

      if (anomalies.length) {
        console.log(`[${tag}] ⚠️ 检出 ${anomalies.length} 项异常:`)
        anomalies.forEach((item) => console.log(`[${tag}]    · [${item.level}] ${item.text}`))
        criticalAnomalies += anomalies.filter((a) => a.level === 'critical').length
      }

      const today = todayBeijing()
      const todayPositive = pointsHistory.filter((it) => {
        const change = Number(it?.change)
        const business = String(it?.business || '')
        return (
          beijingDate(it?.time ?? it?.createdAt ?? it?.date) === today &&
          change > 0 &&
          !/exchange|refund/i.test(business)
        )
      })
      const todayPositiveSum = todayPositive.reduce((sum, it) => sum + Number(it.change), 0)
      const historyLines = pointsHistory.slice(0, 10).map((it) => {
        const date = beijingDate(it?.time ?? it?.createdAt ?? it?.date) || '未知日期'
        const change = Number(it?.change)
        const changeText = Number.isFinite(change) ? (change > 0 ? `+${change}` : `${change}`) : '?'
        return `${date}\t${changeText}\t${it?.business || ''}`
      })
      const latest = pointsHistory[0]
      const latestText = latest
        ? `最近一笔积分变动: ${Number(latest.change) > 0 ? '+' : ''}${latest.change}（${beijingDate(latest.time ?? latest.createdAt ?? latest.date) || '未知日期'}）`
        : '最近一笔积分变动: 无'
      const exchangeOptions = [
        { points: 100, days: 10 },
        { points: 200, days: 30 },
        { points: 500, days: 100 },
      ].map(({ points, days }) =>
        currentPoints != null && currentPoints >= points
          ? `✅ ${points}分→${days}天 (可兑换)`
          : `❌ ${points}分→${days}天 (差${currentPoints != null ? points - currentPoints : '?'}分)`
      )
      const summaryLines = [
        `👤 ${accountEmail}`,
        '',
        `🟢 ${alreadyCheckedIn ? '今日已签到' : '签到成功'}`,
        `本次获得积分: ${alreadyCheckedIn ? '0 分（今日已签到）' : Number.isFinite(gained) ? '+' + gained + ' 分' : '未返回'}`,
        `当前积分: ${currentPoints != null ? currentPoints : '查询失败'}`,
        `可用积分: ${currentPoints != null ? currentPoints + ' 点' : '查询失败'}`,
        `今日正变动小计: +${todayPositiveSum} 分（流水前10条中 ${todayPositive.length} 笔）`,
        '',
        '📅 近期积分流水',
        ...(historyLines.length ? historyLines : ['暂无流水']),
        ...(pointsHistory.length > 10 ? [`… 共 ${pointsHistory.length} 笔`] : []),
        '',
        latestText,
        `连续签到: ${streakDays != null ? streakDays + ' 天' : '未知'}`,
        `剩余天数: ${leftDays} 天`,
        '',
        `签到结果: ${action?.message || (alreadyCheckedIn ? '今日已签到' : '签到成功')}`,
        '',
        '🎁 兑换选项:',
        ...exchangeOptions,
      ]
      if (anomalies.length) {
        summaryLines.push(`⚠️ 异常提示: ${anomalies.map((a) => a.text).join('；')}`)
      }
      notice.push(...summaryLines)
      successCount++
    } catch (error) {
      console.error(`[${tag}] ❌ 签到失败`)
      console.error(`[${tag}] 错误详情: ${error.message}`)

      notice.push(
        `🔴 【账号${accountNo}】签到失败`,
        `错误: ${error.message}`,
        `仓库地址: <${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}>`
      )
      failCount++
    }
  }

  console.log('\n========== 各账号当前积分 ==========')
  if (pointsSummary.length) {
    pointsSummary.forEach((line) => console.log(`📊 ${line}`))
  } else {
    console.log('📊 无账号积分数据')
  }
  console.log('===================================')
  console.log('\n========== 签到任务处理完成 ==========')
  console.log(`📊 统计结果：成功 ${successCount} 个 | 失败 ${failCount} 个`)
  if (criticalAnomalies > 0) {
    console.error(`🚨 共检出 ${criticalAnomalies} 项严重异常，本次任务标记为失败`)
    process.exitCode = 1
  }
  return notice
}


// PushPlus markdown 上色，其他渠道保留 emoji 圆点
const colorizeForPushPlus = (lines) =>
  lines
    .map((line) => {
      if (line.startsWith('🟢')) return `<font color="green"><b>${line}</b></font>`
      if (line.startsWith('🔴')) return `<font color="red"><b>${line}</b></font>`
      return line
    })
    .join('<br>')

// ========== 通知推送模块 ==========
const notify = async (notice) => {
  console.log('\n========== 通知推送模块开始 ==========')
  if (!process.env.NOTIFY) {
    console.log('⚠️  未配置 NOTIFY 环境变量，跳过推送通知')
    return
  }
  if (!notice || notice.length === 0) {
    console.log('⚠️  无通知内容，跳过推送')
    return
  }
  const options = String(process.env.NOTIFY).split('\n').filter(Boolean)
  console.log(`📋 共配置 ${options.length} 个通知渠道`)
  for (const [idx, option] of options.entries()) {
    const channelNo = idx + 1
    let channelType = '默认(pushplus)'
    try {
      if (option.startsWith('console:')) {
        channelType = '控制台输出'
        console.log(`\n[通知 ${channelNo}] 正在推送至 ${channelType}`)
        console.log('———————— 通知内容 ————————')
        notice.forEach((line) => console.log(line))
        console.log('————————————————————————')
        console.log(`[通知 ${channelNo}] ✅ 控制台输出完成`)
      } else if (option.startsWith('wxpusher:')) {
        channelType = 'WxPusher'
        console.log(`\n[通知 ${channelNo}] 正在推送至 ${channelType}`)
        const parts = option.split(':')
        const appToken = parts[1]
        const uids = parts.slice(2)
        console.log(`[通知 ${channelNo}] appToken: ${mask(appToken)}`)
        console.log(`[通知 ${channelNo}] 推送UID数量: ${uids.length}`)
        const res = await fetch(`https://wxpusher.zjiecode.com/api/send/message`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            appToken: appToken,
            summary: notice[0],
            content: notice.join('<br>'),
            contentType: 3,
            uids: uids,
          }),
        })
        const result = await res.json()
        console.log(`[通知 ${channelNo}] 接口完整响应: ${JSON.stringify(result)}`)
        if (result.code !== 1000) throw new Error(`${result.msg} (code=${result.code})`)
        console.log(`[通知 ${channelNo}] ✅ WxPusher 推送成功`)
      } else if (option.startsWith('pushplus:')) {
        channelType = 'PushPlus'
        console.log(`\n[通知 ${channelNo}] 正在推送至 ${channelType}`)
        const token = option.split(':')[1]
        console.log(`[通知 ${channelNo}] Token: ${mask(token)}`)
        const res = await fetch(`https://www.pushplus.plus/send`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            token: token,
            title: notice[0],
            content: colorizeForPushPlus(notice),
            template: 'markdown',
          }),
        })
        const result = await res.json()
        console.log(`[通知 ${channelNo}] 接口完整响应: ${JSON.stringify(result)}`)
        if (result.code !== 200) throw new Error(`${result.msg} (code=${result.code})`)
        console.log(`[通知 ${channelNo}] ✅ PushPlus 推送成功`)
      } else if (option.startsWith('bark:')) {
        channelType = 'Bark'
        console.log(`\n[通知 ${channelNo}] 正在推送至 ${channelType}`)
        const barkKey = option.split(':')[1]
        console.log(`[通知 ${channelNo}] Bark密钥: ${mask(barkKey)}`)
        const res = await fetch(`https://api.day.app/${barkKey}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            title: notice[0],
            body: notice.slice(1).join('\n'),
          }),
        })
        const result = await res.json()
        console.log(`[通知 ${channelNo}] 接口完整响应: ${JSON.stringify(result)}`)
        if (result.code !== 200) throw new Error(`${result.message} (code=${result.code})`)
        console.log(`[通知 ${channelNo}] ✅ Bark 推送成功`)
      } else if (option.startsWith('qyweixin:')) {
        channelType = '企业微信Webhook'
        console.log(`\n[通知 ${channelNo}] 正在推送至 ${channelType}`)
        const qyToken = option.split(':')[1]
        console.log(`[通知 ${channelNo}] Webhook Key: ${mask(qyToken)}`)
        const qyweixinNotifyRebotUrl =
          'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=' + qyToken
        const res = await fetch(qyweixinNotifyRebotUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            msgtype: 'markdown',
            markdown: { content: notice.join('<br>') },
          }),
        })
        const result = await res.json()
        console.log(`[通知 ${channelNo}] 接口完整响应: ${JSON.stringify(result)}`)
        if (result.errcode !== 0) throw new Error(`${result.errmsg} (errcode=${result.errcode})`)
        console.log(`[通知 ${channelNo}] ✅ 企业微信推送成功`)
      } else {
        channelType = '默认PushPlus(兼容旧格式)'
        console.log(`\n[通知 ${channelNo}] 未识别渠道前缀，使用 ${channelType}`)
        console.log(`[通知 ${channelNo}] Token: ${mask(option)}`)
        const res = await fetch(`https://www.pushplus.plus/send`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            token: option,
            title: notice[0],
            content: colorizeForPushPlus(notice),
            template: 'markdown',
          }),
        })
        const result = await res.json()
        console.log(`[通知 ${channelNo}] 接口完整响应: ${JSON.stringify(result)}`)
        if (result.code !== 200) throw new Error(`${result.msg} (code=${result.code})`)
        console.log(`[通知 ${channelNo}] ✅ PushPlus 推送成功`)
      }
    } catch (error) {
      console.error(`[通知 ${channelNo}] ❌ ${channelType} 推送失败`)
      console.error(`[通知 ${channelNo}] 错误详情: ${error.message}`)
    }
  }
  console.log('\n========== 通知推送模块结束 ==========')
}

// ========== 主入口 ==========
const main = async () => {
  const notice = await railgun()
  await notify(notice)
  console.log('\n🎉 全部任务执行完毕')
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main().catch((err) => {
    console.error('❌ 全局未捕获错误:', err)
    process.exit(1)
  })
}

export { doCheckin, fetchPoints, diagnoseCookie, collectAccounts, RAILGUN_DOMAIN }
