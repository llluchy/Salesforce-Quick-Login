<!--
  TEMPORARY: tools day ticket debug panel beside PanelTools.
  临时诊断区：日后拆除本组件、App 挂载点、toolsDayTicketDebug.js 及各路径打点。
-->
<template>
  <section
    class="tools-day-debug"
    data-temp-tools-day-ticket-debug="1"
    :aria-label="t('toolsDayTicketDebug.ariaLabel')"
  >
    <header class="tools-day-debug-head">
      <span class="tools-day-debug-badge">{{ t('toolsDayTicketDebug.tempBadge') }}</span>
      <span class="tools-day-debug-title">{{ t('toolsDayTicketDebug.title') }}</span>
      <button
        type="button"
        class="tools-day-debug-refresh"
        :disabled="loading"
        @click="refresh"
      >
        {{ t('toolsDayTicketDebug.refresh') }}
      </button>
    </header>

    <dl class="tools-day-debug-meta">
      <div>
        <dt>{{ t('toolsDayTicketDebug.validLabel') }}</dt>
        <dd :class="ticketValid ? 'ok' : 'bad'">
          {{ ticketValid ? t('toolsDayTicketDebug.validYes') : t('toolsDayTicketDebug.validNo') }}
        </dd>
      </div>
      <div>
        <dt>{{ t('toolsDayTicketDebug.expiresLabel') }}</dt>
        <dd>{{ expiresText }}</dd>
      </div>
      <div>
        <dt>{{ t('toolsDayTicketDebug.ticketDateLabel') }}</dt>
        <dd>{{ ticketDateText }}</dd>
      </div>
      <div>
        <dt>{{ t('toolsDayTicketDebug.deviceWarnLabel') }}</dt>
        <dd :class="deviceWarn ? 'warn' : ''">
          {{ deviceWarn ? t('toolsDayTicketDebug.deviceWarnOn') : t('toolsDayTicketDebug.deviceWarnOff') }}
        </dd>
      </div>
      <div class="tools-day-debug-span">
        <dt>{{ t('toolsDayTicketDebug.lastIssueLabel') }}</dt>
        <dd>{{ lastIssueText }}</dd>
      </div>
      <div class="tools-day-debug-span">
        <dt>{{ t('toolsDayTicketDebug.lastRevokeLabel') }}</dt>
        <dd>{{ lastRevokeText }}</dd>
      </div>
      <div class="tools-day-debug-span">
        <dt>{{ t('toolsDayTicketDebug.lastAssertLabel') }}</dt>
        <dd>{{ lastAssertText }}</dd>
      </div>
    </dl>

    <p class="tools-day-debug-log-label">{{ t('toolsDayTicketDebug.eventLogLabel') }}</p>
    <div ref="logEl" class="tools-day-debug-log" role="log" aria-live="polite">
      <p v-if="!events.length" class="tools-day-debug-empty">{{ t('toolsDayTicketDebug.eventLogEmpty') }}</p>
      <div v-for="(ev, idx) in events" :key="`${ev.at}-${idx}`" class="tools-day-debug-line" :data-type="ev.type">
        <span class="tools-day-debug-time">{{ formatTime(ev.at) }}</span>
        <span class="tools-day-debug-msg">{{ ev.message }}</span>
        <span v-if="ev.detail" class="tools-day-debug-detail">{{ ev.detail }}</span>
      </div>
    </div>
  </section>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { localCalendarDate } from '../utils/dayUnlockKey.js'
import {
  hasValidToolsDayTicket,
  readToolsDayTicket,
  readToolsDeviceWarn,
  TOOLS_DAY_TICKET_KEY,
  TOOLS_DEVICE_WARN_KEY
} from '../utils/toolsDayTicket.js'
import {
  readToolsDayTicketDebug,
  toolsDayTicketExpiryMs,
  TOOLS_DAY_TICKET_DEBUG_KEY
} from '../utils/toolsDayTicketDebug.js'

const { t, locale } = useI18n()

const loading = ref(false)
const ticketValid = ref(false)
const ticket = ref(null)
const deviceWarn = ref(false)
const debug = ref({
  events: [],
  lastIssue: null,
  lastRevoke: null,
  lastAssert: null,
  lastDeviceWarn: null
})
const logEl = ref(null)

const events = computed(() => debug.value?.events || [])

const ticketDateText = computed(() => {
  const d = ticket.value?.date
  return typeof d === 'string' && d ? d : t('toolsDayTicketDebug.none')
})

const expiresText = computed(() => {
  const date = ticket.value?.date || localCalendarDate()
  const ms = toolsDayTicketExpiryMs(date)
  try {
    return new Date(ms).toLocaleString(locale.value || undefined)
  } catch {
    return new Date(ms).toISOString()
  }
})

function formatTime(at) {
  if (typeof at !== 'number') return ''
  try {
    return new Date(at).toLocaleTimeString(locale.value || undefined, {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    })
  } catch {
    return String(at)
  }
}

function formatStamp(row) {
  if (!row || typeof row.at !== 'number') return t('toolsDayTicketDebug.none')
  const when = formatTime(row.at)
  const reason = row.reason || (row.ok === true ? 'allow' : row.ok === false ? 'deny' : '')
  const via = row.via ? ` via=${row.via}` : ''
  return reason ? `${when} · ${reason}${via}` : when
}

const lastIssueText = computed(() => formatStamp(debug.value?.lastIssue))
const lastRevokeText = computed(() => formatStamp(debug.value?.lastRevoke))
const lastAssertText = computed(() => formatStamp(debug.value?.lastAssert))

async function refresh() {
  loading.value = true
  try {
    ticket.value = await readToolsDayTicket()
    ticketValid.value = await hasValidToolsDayTicket()
    deviceWarn.value = (await readToolsDeviceWarn()) === true
    debug.value = await readToolsDayTicketDebug()
  } finally {
    loading.value = false
  }
}

async function scrollLogToEnd() {
  await nextTick()
  const el = logEl.value
  if (el) el.scrollTop = el.scrollHeight
}

watch(events, () => {
  scrollLogToEnd()
})

function onStorageChanged(changes, area) {
  if (area !== 'local') return
  if (
    changes?.[TOOLS_DAY_TICKET_KEY] ||
    changes?.[TOOLS_DEVICE_WARN_KEY] ||
    changes?.[TOOLS_DAY_TICKET_DEBUG_KEY]
  ) {
    void refresh()
  }
}

onMounted(() => {
  void refresh()
  try {
    chrome?.storage?.onChanged?.addListener?.(onStorageChanged)
  } catch {
    /* ignore */
  }
})

onBeforeUnmount(() => {
  try {
    chrome?.storage?.onChanged?.removeListener?.(onStorageChanged)
  } catch {
    /* ignore */
  }
})
</script>

<style scoped>
.tools-day-debug {
  margin: 0 8px 8px;
  padding: 8px;
  border: 1px dashed #c62828;
  border-radius: 6px;
  background: #fff8e1;
  color: #3e2723;
  font-size: 11px;
  line-height: 1.35;
}

.tools-day-debug-head {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 6px;
}

.tools-day-debug-badge {
  flex: 0 0 auto;
  padding: 1px 5px;
  border-radius: 3px;
  background: #c62828;
  color: #fff;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.02em;
}

.tools-day-debug-title {
  flex: 1 1 auto;
  font-weight: 600;
  color: #bf360c;
}

.tools-day-debug-refresh {
  flex: 0 0 auto;
  padding: 2px 8px;
  border: 1px solid #ef6c00;
  border-radius: 4px;
  background: #fff3e0;
  color: #e65100;
  font-size: 10px;
  cursor: pointer;
}

.tools-day-debug-refresh:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.tools-day-debug-meta {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px 8px;
  margin: 0 0 6px;
}

.tools-day-debug-meta > div {
  min-width: 0;
}

.tools-day-debug-span {
  grid-column: 1 / -1;
}

.tools-day-debug-meta dt {
  margin: 0;
  color: #795548;
  font-size: 10px;
}

.tools-day-debug-meta dd {
  margin: 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  word-break: break-all;
}

.tools-day-debug-meta dd.ok {
  color: #2e7d32;
  font-weight: 600;
}

.tools-day-debug-meta dd.bad {
  color: #c62828;
  font-weight: 600;
}

.tools-day-debug-meta dd.warn {
  color: #ef6c00;
  font-weight: 600;
}

.tools-day-debug-log-label {
  margin: 0 0 4px;
  color: #795548;
  font-size: 10px;
}

.tools-day-debug-log {
  max-height: 120px;
  overflow: auto;
  padding: 4px 6px;
  border-radius: 4px;
  background: #212121;
  color: #e0e0e0;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 10px;
}

.tools-day-debug-empty {
  margin: 0;
  color: #9e9e9e;
}

.tools-day-debug-line {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 1px 0;
}

.tools-day-debug-time {
  color: #90caf9;
}

.tools-day-debug-msg {
  color: #fff59d;
}

.tools-day-debug-detail {
  color: #b0bec5;
}

.tools-day-debug-line[data-type='deny'] .tools-day-debug-msg,
.tools-day-debug-line[data-type='revoke'] .tools-day-debug-msg {
  color: #ef9a9a;
}

.tools-day-debug-line[data-type='allow'] .tools-day-debug-msg,
.tools-day-debug-line[data-type='issue'] .tools-day-debug-msg {
  color: #a5d6a7;
}

.tools-day-debug-line[data-type='device_warn'] .tools-day-debug-msg {
  color: #ffcc80;
}
</style>
