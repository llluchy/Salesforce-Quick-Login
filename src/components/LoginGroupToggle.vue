<template>
  <div class="login-group">
    <label>
      <span>
        {{ t('loginGroup.title') }}
        <small>{{ t('loginGroup.hint') }}</small>
      </span>
      <input type="checkbox" role="switch" :aria-label="t('loginGroup.title')"
        :checked="enabled" :disabled="busy" @change="save" />
    </label>
    <small v-if="failed" role="alert">{{ t('loginGroup.error') }}</small>
  </div>
</template>

<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { LOGIN_GROUP_PREF } from '../utils/loginTabGroup.js'

const { t } = useI18n()
const enabled = ref(false)
const busy = ref(true)
const failed = ref(false)
const storage = globalThis.chrome?.storage?.local

function onChange(changes) {
  if (changes[LOGIN_GROUP_PREF]) enabled.value = changes[LOGIN_GROUP_PREF].newValue === true
}

onMounted(async () => {
  try {
    storage?.onChanged?.addListener(onChange)
    const prefs = await storage.get(LOGIN_GROUP_PREF)
    enabled.value = prefs[LOGIN_GROUP_PREF] === true
    busy.value = false
  } catch {
    failed.value = true
  }
})
onBeforeUnmount(() => storage?.onChanged?.removeListener(onChange))

async function save(event) {
  const next = event.target.checked
  busy.value = true
  failed.value = false
  try {
    await storage.set({ [LOGIN_GROUP_PREF]: next })
    enabled.value = next
  } catch {
    event.target.checked = enabled.value
    failed.value = true
  } finally {
    busy.value = false
  }
}
</script>

<style scoped>
.login-group {
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid #dce9f6;
}
label {
  display: flex;
  align-items: center;
  gap: 10px;
  justify-content: space-between;
  color: #0d47a1;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
small {
  display: block;
  margin-top: 2px;
  font-size: 11px;
  font-weight: 400;
  line-height: 1.4;
  color: #5c7a9b;
}
[role="alert"] { color: #c62828; }
input {
  appearance: none;
  flex: none;
  width: 40px;
  height: 22px;
  margin: 0;
  border-radius: 11px;
  background: #cfd8dc;
  cursor: pointer;
}
input::before {
  content: '';
  display: block;
  width: 18px;
  height: 18px;
  margin: 2px;
  border-radius: 50%;
  background: white;
  transition: transform 0.15s ease;
}
input:checked { background: #1976d2; }
input:checked::before { transform: translateX(18px); }
input:disabled { opacity: 0.55; }
</style>
