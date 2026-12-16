<template>
  <div v-if="visible" :class="{ 'modal-overlay': notice }">
    <section class="ops-card" :role="notice ? 'dialog' : 'region'">
      <template v-if="p">
        <strong v-if="p.preview">{{ t('ops.preview') }}</strong>
        <p v-if="copy.announcement">{{ render(copy.announcement) }}</p>
        <template v-if="p.needsAgreement">
          <h2>{{ t('userAgreement.title') }} · {{ config.agreement }}</h2>
          <p>{{ copy.agreement }}</p>
          <button :disabled="busy || !copy.agreement" @click="respond('agreement',locale)">{{ t('userAgreement.agree') }}</button>
          <button class="alt" @click="signOut">{{ t('userAgreement.disagree') }}</button>
        </template>
        <template v-else>
          <p v-if="p.paid">{{ t('payment.statusPaid') }}</p>
          <template v-if="survey">
            <h2>{{ render(copy.title) || t('ops.survey') }}</h2>
            <p>{{ render(copy.survey) || t('ops.date',{date:start,days:config.days}) }}</p>
            <p>{{ t('payment.priceOnce') }}</p>
            <button v-for="choice in ['continue','deactivate']" :key="choice"
              :class="{alt:p.choice !== choice}" :aria-pressed="p.choice === choice"
              :disabled="busy" @click="respond('survey',choice)">
              {{ t('paymentReminder.'+choice) }}
            </button>
          </template>
          <template v-if="gate && ['frozen','expired','cleared','new'].includes(p.state)">
            <h2>{{ render(copy[p.state]) || t('ops.'+p.state,{ date:deadline }) }}</h2>
            <p v-if="p.state==='frozen'">{{ t('ops.remaining',{ hours:Math.ceil((Date.parse(p.deadline)-Date.parse(p.now))/3600000) }) }}</p>
            <p v-if="p.canPay">{{ t('payment.priceOnce') }}</p>
          </template>
          <button v-if="p.canPay" :disabled="busy" @click="run(openCheckout)">{{ t('payment.payCta') }}</button>
          <button v-if="p.canPay || gate" class="alt" :disabled="busy" @click="run(refreshPaidStatus)">{{ t('payment.refreshStatus') }}</button>
          <details v-if="placement==='account' && copy.agreement">
            <summary>{{ t('userAgreement.title') }} · {{ config.agreement }}</summary>
            <p>{{ copy.agreement }}</p>
          </details>
        </template>
        <a v-if="gate || survey" :href="'mailto:'+config.contact">{{ config.contact }}</a>
      </template>
      <button v-else :disabled="busy" @click="run(refreshPaidStatus)">{{ t('ops.retry') }}</button>
      <p v-if="message" role="status">{{ message }}</p>
      <button v-if="notice" class="alt" @click="dismiss">{{ t('common.cancel') }}</button>
    </section>
  </div>
</template>
<script setup>
import { ref, computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { usePaymentGate } from '../composables/usePaymentGate.js'
import { useAuth } from '../composables/useAuth'
import { getSupabase } from '../composables/useSupabase'
const props = defineProps({ placement: String })
const gate = props.placement === 'gate'
const notice = props.placement === 'notice'
const { locale, t } = useI18n()
const { signOut } = useAuth()
const { policy:p, refreshPaymentGate, refreshPaidStatus, openCheckout } = usePaymentGate()
const config = computed(()=>p.value?.config)
const copy = computed(()=>config.value?.messages?.[locale.value] || {})
const survey = computed(()=>['survey','scheduled'].includes(p.value?.state))
const date = value => value ? new Date(value).toLocaleString(locale.value,{timeZoneName:'short'}) : ''
const start = computed(()=>date(p.value?.start || config.value?.planned))
const deadline = computed(()=>date(p.value?.deadline))
function render(text) {
  return text?.replaceAll('{date}',start.value).replaceAll('{deadline}',deadline.value)
    .replaceAll('{days}',String(config.value.days)).replaceAll('{contact}',config.value.contact)
}
const dismissed = ref('')
const key = computed(()=>{
  const s=p.value
  if (!s) return ''
  const days=Math.ceil((Date.parse(s.start || config.value.planned)-Date.parse(s.now))/86400000)
  const due=survey.value && config.value.reminders.includes(days)
  if (!(survey.value && (!s.choice || due)) && !copy.value.announcement && !s.preview) return ''
  return ['sfql-notice',s.uid,s.revision,due?days:'general',s.preview].join('-')
})
const visible = computed(()=> {
  if (gate) return true
  if (!p.value) return false
  if (!notice) return p.value.state!=='free' || !!copy.value.agreement || !!copy.value.announcement
  return !!key.value && key.value!==dismissed.value && !localStorage.getItem(key.value)
})
function dismiss(){
  dismissed.value=key.value
  if (key.value) localStorage.setItem(key.value,'1')
}
const busy=ref(false), message=ref('')
async function run(fn){
  if (busy.value) return
  busy.value=true
  message.value=''
  try {
    const result=await fn()
    if (result===false) message.value=t('payment.stillUnpaid')
  } catch { message.value=t('ops.retry') }
  finally { busy.value=false }
}
function respond(kind,answer){
  run(async()=>{
    if (p.value.preview) return dismiss()
    const {error}=await getSupabase().rpc('sfql_respond',{kind,answer,revision:p.value.revision})
    if (error) throw error
    if (notice) dismiss()
    await refreshPaymentGate({force:true})
    message.value=t('ops.saved')
  })
}
</script>
<style scoped>
.ops-card { background:white;color:#1b3657;padding:18px;border:1px solid #d6e2ef;border-radius:14px;max-width:390px;max-height:80vh;overflow:auto;margin:10px auto;line-height:1.6;overflow-wrap:anywhere }
.modal-overlay { position:fixed;inset:0;z-index:2000;background:#162f5266;display:grid;place-items:center }
.modal-overlay .ops-card { margin:16px;box-shadow:0 8px 36px #15294e30 }
h2 {font-size:16px;margin:0 0 12px}
p {white-space:pre-line;margin:8px 0}
button {display:block;background:#175baf;color:white;border:0;padding:9px;border-radius:8px;margin:8px 0;width:100%;cursor:pointer}
.alt {color:#17528e;background:#edf5ff}
button:disabled {opacity:.6}
a {display:block;color:#145ba8}
</style>
