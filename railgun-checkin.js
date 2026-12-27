/*
 * Railgun 自动签到（Quantumult X / Surge / Loon / Stash 通用）
 *
 * Cookie 不要写进仓库。两种填法，二选一：
 * 1) 脚本参数 argument 里填 cookie=koa:sess=...; koa:sess.sig=...
 * 2) 用持久化存储键 railgun_cookie 写入整串 Cookie
 * 可选参数 ua=... 自定义 User-Agent，不填用内置值。
 *
 * Quantumult X（[task_local]）：
 * 0 20 * * * https://raw.githubusercontent.com/saltwest/checkin/main/railgun-checkin.js, tag=Railgun签到, argument=cookie=你的Cookie, enabled=true
 *
 * Surge（[Script]）：
 * Railgun签到 = type=cron,cronexp="0 20 * * *",timeout=60,script-path=https://raw.githubusercontent.com/saltwest/checkin/main/railgun-checkin.js,argument="cookie=你的Cookie"
 *
 * Loon（[Script]）：
 * cron "0 20 * * *" script-path=https://raw.githubusercontent.com/saltwest/checkin/main/railgun-checkin.js, tag=Railgun签到, argument=cookie=你的Cookie
 */

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0'

const parseArgument = () => {
  const out = {}
  const raw = typeof $argument !== 'undefined' ? String($argument || '') : ''
  // cookie 值里含分号，约定 cookie= 放在最后，取到字符串结尾
  const cookieMatch = raw.match(/(?:^|&)cookie=([\s\S]+)$/)
  if (cookieMatch) out.cookie = cookieMatch[1].trim()
  const uaMatch = raw.match(/(?:^|&)ua=([^&]+)/)
  if (uaMatch) out.ua = decodeURIComponent(uaMatch[1]).trim()
  return out
}

const args = parseArgument()
const COOKIE =
  args.cookie ||
  (typeof $persistentStore !== 'undefined' ? $persistentStore.read('railgun_cookie') : '') ||
  ''
const UA = args.ua || DEFAULT_UA

const notify = (title, subtitle, body) => {
  if (typeof $notify !== 'undefined') $notify(title, subtitle, body)
  else if (typeof $notification !== 'undefined') $notification.post(title, subtitle, body)
  console.log(`${title} ${subtitle} ${body}`)
}

const request = (options) =>
  new Promise((resolve, reject) => {
    if (typeof $task !== 'undefined') {
      // Quantumult X
      $task
        .fetch({
          url: options.url,
          method: options.method,
          headers: options.headers,
          body: options.body,
        })
        .then((res) => resolve({ status: res.statusCode, body: res.body }))
        .catch(reject)
    } else if (typeof $httpClient !== 'undefined') {
      // Surge / Loon / Stash
      const method = options.method.toLowerCase()
      $httpClient[method](options, (error, response, data) => {
        if (error) reject(new Error(String(error)))
        else resolve({ status: response.status || response.statusCode, body: data })
      })
    } else {
      reject(new Error('不支持的运行环境'))
    }
  })

const headers = {
  Cookie: COOKIE,
  'User-Agent': UA,
  'Content-Type': 'application/json',
  Origin: 'https://railgun.info',
  Referer: 'https://railgun.info/console',
}

const main = async () => {
  if (!COOKIE.includes('koa:sess=')) {
    notify('Railgun签到', '未配置 Cookie', '请在脚本参数 argument 里填 cookie=koa:sess=...; koa:sess.sig=...')
    return
  }
  const res = await request({
    url: 'https://railgun.info/api/user/checkin',
    method: 'POST',
    headers,
    body: JSON.stringify({ token: 'railgun.info' }),
  })
  const action = JSON.parse(res.body || '{}')
  const already = action.code === 1 || /repeats|already/i.test(String(action.message || ''))

  let pointsText = ''
  try {
    const pointsRes = await request({
      url: 'https://railgun.info/api/user/points',
      method: 'GET',
      headers,
    })
    const points = JSON.parse(pointsRes.body || '{}')
    if (points.code === 0) {
      pointsText = `当前积分 ${points.points} 点，连续签到 ${points.streak} 天`
      if (action.code !== 0 && !already && points.checkedIn) {
        notify('Railgun签到', '今日已签到', pointsText)
        return
      }
    }
  } catch (e) {
    pointsText = `积分查询失败：${e.message}`
  }

  if (action.code === 0) {
    notify('Railgun签到', `签到成功${action.points ? `，+${action.points} 分` : ''}`, pointsText)
  } else if (already) {
    notify('Railgun签到', '今日已签到', pointsText)
  } else {
    notify('Railgun签到', '签到失败', `${action.message || '未知错误'} (code=${action.code}) ${pointsText}`)
  }
}

main()
  .catch((e) => notify('Railgun签到', '执行异常', String(e && e.message ? e.message : e)))
  .finally(() => {
    if (typeof $done !== 'undefined') $done()
  })
