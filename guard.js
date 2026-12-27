// Railgun 协议一致性检查
// GLaDOS 签到已关闭，本仓库改签 railgun.info。原 guard 检查 GLaDOS 的
// challenge/proof 协议，在 Railgun 上必然误报，现改为只确认 Railgun
// 控制台仍可达、签到端点仍在前端代码中。--soft 时只告警不失败。
const soft = process.argv.includes('--soft')
const DOMAIN = 'railgun.info'

const main = async () => {
  console.log(`=== Railgun 协议一致性检查 (${DOMAIN}) ===`)
  const res = await fetch(`https://${DOMAIN}/console`, {
    headers: { 'user-agent': 'Mozilla/5.0' },
  })
  if (!res.ok) throw new Error(`控制台 HTTP ${res.status}`)
  const html = await res.text()
  const scripts = [...html.matchAll(/\/static\/js\/[^"]+\.js/g)].map((m) => m[0])
  let found = false
  for (const path of [...new Set(scripts)]) {
    const js = await (await fetch(`https://${DOMAIN}${path}`, {
      headers: { 'user-agent': 'Mozilla/5.0' },
    })).text()
    if (js.includes('/user/checkin') || js.includes('checkin')) { found = true; break }
  }
  if (!found) throw new Error('前端代码中未找到签到端点，协议可能已变化')
  console.log('✅ Railgun 控制台可达，签到端点仍在')
}

main().catch((err) => {
  console.error(`[CRITICAL] ${err.message}`)
  if (!soft) process.exit(1)
})
