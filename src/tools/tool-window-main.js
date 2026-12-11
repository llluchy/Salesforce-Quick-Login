import { createApp } from 'vue'
import ToolWindowShell from './_shared/ToolWindowShell.vue'
import SoqlApp from './soql/SoqlApp.vue'
import ObjectDetailApp from './soql/ObjectDetailApp.vue'
import ApexLogApp from './apex-log/ApexLogApp.vue'
import { getToolWindowDef } from './_shared/toolWindows.js'
import { applyToolThemeVars } from './_shared/toolThemes.js'
import { i18n, resolveLocale } from '../i18n'
import { loadPaymentGateSnapshot } from '../utils/paymentGateApi.js'
import { planPaymentToolGate } from '../utils/paymentAccess.js'
import {
  hasValidToolsDayTicket,
  issueToolsDayTicket,
  readToolsDeviceWarn
} from '../utils/toolsDayTicket.js'
import '../assets/styles.css'
import './_shared/toolThemes.css'

const params = new URLSearchParams(location.search)
const toolId = params.get('tool') || 'apex-log'
const def = getToolWindowDef(toolId)

async function bootstrap() {
  await resolveLocale()
  const t = i18n.global.t

  // 窗口底色 / CSS 变量与工具主题对齐，便于全局直接 var(--accent)
  const theme = applyToolThemeVars(toolId)
  document.body.style.backgroundColor = theme.page
  document.documentElement.dataset.toolTheme = theme.id

  // 工具窗：优先认小工具当日票；无票再走云检。票在则不因网络失败整页挡死。
  const showBlocked = (statusText) => {
    document.title = t('payment.toolBlockedTitle')
    createApp(ToolWindowShell, {
      toolId,
      title: t('payment.toolBlockedTitle'),
      subtitle: '',
      statusText
    })
      .use(i18n)
      .mount('#app')
  }
  try {
    const ticketOk = await hasValidToolsDayTicket()
    if (!ticketOk) {
      let snapshot = await loadPaymentGateSnapshot({ force: true, skipSideEffects: true })
      let gate = planPaymentToolGate(snapshot.access)
      // 瞬时 fail-closed：再 force 一次（内部会刷 token / 粘性已放行）
      if (gate === 'blocked' || snapshot.fetchFailed) {
        snapshot = await loadPaymentGateSnapshot({ force: true, skipSideEffects: true })
        gate = planPaymentToolGate(snapshot.access)
      }
      if (gate !== 'proceed') {
        // 竞态：云检间隙可能刚签发
        if (!(await hasValidToolsDayTicket())) {
          showBlocked(
            gate === 'need-login' ? t('payment.toolNeedLogin')
              : gate === 'need-payment' ? t('payment.toolNeedPayment')
                : t('toolsHub.blocked')
          )
          return
        }
      } else {
        const uid =
          snapshot.cacheUserId && snapshot.cacheUserId !== '__anon__'
            ? snapshot.cacheUserId
            : null
        if (uid) await issueToolsDayTicket({ userId: uid, reason: 'tool_window_gate' })
      }
    }
    if (await readToolsDeviceWarn()) {
      try {
        console.info('[SFQL]', t('toolsHub.deviceWarn'))
      } catch { /* ignore */ }
    }
  } catch {
    if (!(await hasValidToolsDayTicket())) {
      showBlocked(t('toolsHub.blocked'))
      return
    }
  }

  if (toolId === 'soql') {
    document.title = t('tools.titleSoqlCreator')
    createApp(SoqlApp).use(i18n).mount('#app')
  } else if (toolId === 'object-detail') {
    document.title = t('tools.titleObjectDetail')
    createApp(ObjectDetailApp).use(i18n).mount('#app')
  } else if (toolId === 'apex-log') {
    document.title = t('tools.titleApexLogViewer')
    createApp(ApexLogApp).use(i18n).mount('#app')
  } else {
    document.title = t('tools.unknownTool')
    createApp(ToolWindowShell, {
      toolId,
      title: t('tools.unknownTool'),
      subtitle: toolId,
      statusText: t('tools.unrecognizedToolId')
    })
      .use(i18n)
      .mount('#app')
  }

  console.info('[ToolWindow]', toolId, def?.page)
}

bootstrap()
