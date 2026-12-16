// ============================================
// 数据存储层（Supabase 为唯一真相源）
// ============================================
// 设计要点：
// 1. 付费制下每次从云端拉取；不回落 chrome.storage.local
// 2. 敏感字段客户端加密后写入 Supabase（密钥来自 useAuth.cryptoKey）
// 3. 本会话明文仅写入 chrome.storage.session，供工具页使用
// 4. EditModal / EnvCard 不感知加密，加解密在 save/load 内部完成
// ============================================

import { STORAGE_KEY, STORAGE_KEY_GROUPS } from '../utils/constants'
import { clearLocalAccountSecrets } from '../utils/localAccountSecrets.js'
import { getSupabase } from './useSupabase'
import { useAuth } from './useAuth'
import {
  encryptEnv, decryptEnv,
  encryptGroup, decryptGroup
} from '../utils/crypto'
import { t } from '../i18n'
import {
  TrashGoneError,
  listRecoverableTrash,
  purgeExpiredTrash,
  restoreTrashedEnvironment,
  softDeletePatch
} from '../utils/envTrash'
import { loadPaymentGateSnapshot } from '../utils/paymentGateApi.js'
import { allowStorageAccess } from '../utils/storageGate.js'
import {
  cipherMeta,
  decryptDiag,
  errMsg,
  errType,
  idSuffix
} from '../utils/decryptDiag.js'
import { decryptFailedMessage } from '../utils/decryptToast.js'
import { canWriteWithKey, verifyCloudKey } from '../utils/cloudKeyGate.js'

async function assertStoragePaymentAllowed({ forWrite = false, backup = false, force } = {}) {
  try {
    // 读：默认复用短 TTL 门闩缓存，避免 loadEnvironments + loadGroups 各 force 一次。
    // 写：默认 force，避免提醒阶段 OFF 缓存过期前误写。
    // App 侧栏 visibility / onAuthed 仍会 force 刷新总开关。
    const shouldForce = force === true || (forWrite && force !== false)
    const snapshot = await loadPaymentGateSnapshot({
      force: shouldForce,
      skipSideEffects: true
    })
    if (backup && !forWrite && snapshot.policy?.state === 'frozen') return { ok: true, snapshot }
    const gate = allowStorageAccess(snapshot, { forWrite })
    if (!gate.ok) {
      return { ok: false, error: t('toolsHub.needPayment'), snapshot }
    }
    return { ok: true, snapshot, degraded: gate.degraded }
  } catch {
    // 读门闩抛错：写操作 fail-closed；读仍放行给 RLS（线上可能尚未收紧 payment RLS）
    if (forWrite) {
      return { ok: false, error: t('toolsHub.needPayment'), snapshot: null }
    }
  }
  return { ok: true, snapshot: null }
}

const isChromeExt = typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local
const isChromeSession = typeof chrome !== 'undefined' && chrome.storage && chrome.storage.session

const TAG = '[Supabase/Storage]'
const log = (action, detail) => {
}
const logError = (action, err) => console.error(`${TAG} ✗ ${action}`, err)
const logWarn = (action, detail) => console.warn(`${TAG} ⚠ ${action}`, detail)

// 仅用于清掉旧版本地业务镜像
async function cacheRemove(key) {
  if (!isChromeExt) {
    try { localStorage.removeItem(key) } catch (e) {}
    return
  }
  try {
    await chrome.storage.local.remove(key)
  } catch (e) {
    logWarn('cacheRemove 失败', { key, error: e.message })
  }
}

async function syncEnvsToSession(envs) {
  if (!isChromeSession) return
  try {
    await chrome.storage.session.set({ sf_environments: envs })
    log('已同步 environments 到 session storage', { count: envs?.length || 0 })
  } catch (e) {
    logWarn('同步 environments 到 session 失败', e.message)
  }
}

async function readSessionEnvs() {
  if (!isChromeSession) return []
  try {
    const r = await chrome.storage.session.get('sf_environments')
    return Array.isArray(r.sf_environments) ? r.sf_environments : []
  } catch {
    return []
  }
}

/** 付费制：业务数据不以 chrome.storage.local 为真相源，成功拉云后清掉旧本地密文镜像。 */
async function clearLocalBusinessMirror() {
  await cacheRemove(STORAGE_KEY)
  await cacheRemove(STORAGE_KEY_GROUPS)
}

// ============================================
// 当前 cryptoKey 获取（来自 useAuth）
// 使用 getCryptoKeyRaw() 避免 readonly Proxy 导致 Web Crypto API 拒绝
// ============================================
function getCryptoKey() {
  const { getCryptoKeyRaw } = useAuth()
  return getCryptoKeyRaw ? getCryptoKeyRaw() : null
}

// ============================================
// 当前 userId 获取（来自 useAuth）
// 用于 RLS 策略 auth.uid() = user_id
// ============================================
function getUserId() {
  const { currentUser } = useAuth()
  return currentUser.value?.id || null
}

// ============================================
// 主 API
// ============================================
export function useStorage() {
  // ----------------------------------------
  // 环境列表
  // ----------------------------------------

  /**
   * 加载所有环境（解密后）
   * 付费制：只信云端。不回落 chrome.storage.local。
   * 仅把解密结果写入 session，供本机打开的工具页使用。
   * @param {{ detailed?: boolean }} [opts] detailed=true 时返回 { data, source, error }
   *   source: 'remote' | 'empty'
   */
  const loadEnvironments = async (opts = {}) => {
    log('loadEnvironments')
    const detailed = !!opts.detailed
    const wrap = (data, source, error = null) =>
      detailed ? { data, source, error, count: data.length } : data

    const userId = getUserId()
    decryptDiag('load_envs_start', { userIdSuffix: idSuffix(userId) })

    const pay = await assertStoragePaymentAllowed({ backup: opts.backup })
    decryptDiag('load_envs_payment_gate', {
      userIdSuffix: idSuffix(userId),
      ok: pay.ok,
      degraded: !!pay.degraded,
      switchEnabled: pay.snapshot?.switchEnabled ?? null,
      isPaid: pay.snapshot?.isPaid ?? null,
      allow: pay.snapshot?.access?.allow ?? null,
      reason: pay.snapshot?.access?.reason ?? null,
      fetchFailed: pay.snapshot?.fetchFailed ?? null,
      blockedError: pay.ok ? null : 'needPayment'
    })
    if (!pay.ok) {
      await syncEnvsToSession([])
      return wrap([], 'empty', pay.error)
    }

    const supabase = getSupabase()
    const key = getCryptoKey()

    if (!supabase) {
      decryptDiag('load_envs_no_supabase', { userIdSuffix: idSuffix(userId) })
      await syncEnvsToSession([])
      return wrap([], 'empty', t('storage.supabaseNotInit'))
    }
    if (!key) {
      decryptDiag('load_envs_no_key', { userIdSuffix: idSuffix(userId) })
      await syncEnvsToSession([])
      return wrap([], 'empty', t('storage.keyNotDerived'))
    }

    try {
      try {
        await purgeExpiredTrash(supabase)
      } catch (purgeErr) {
        logWarn('清理过期回收环境失败', purgeErr.message)
      }

      const { data, error } = await supabase
        .from('environments')
        .select('*')
        .eq('is_deleted', false)
        .order('sort_order', { ascending: true })

      if (error) {
        decryptDiag('load_envs_query_fail', {
          userIdSuffix: idSuffix(userId),
          errMsg: error.message,
          errCode: error.code || null
        })
        throw new Error(t('storage.queryFailed', { msg: error.message }))
      }

      const { decryptEnv } = await import('../utils/crypto')

      const rawRows = data || []
      decryptDiag('load_envs_rows', {
        userIdSuffix: idSuffix(userId),
        rowCount: rawRows.length,
        sample: rawRows.slice(0, 5).map((row) => ({
          envIdSuffix: idSuffix(row.id),
          username: cipherMeta(row.username),
          password: cipherMeta(row.password),
          custom_url: cipherMeta(row.custom_url),
          totp_secret: cipherMeta(row.totp_secret),
          passkeys: cipherMeta(row.passkeys)
        }))
      })
      const envs = []
      const failedIds = []
      for (const row of rawRows) {
        try {
          const env = await decryptEnv(row, key)
          envs.push(env)
        } catch (decryptErr) {
          failedIds.push(row.id)
          logError(`环境解密失败，跳过: ${row.id}`, decryptErr.message)
          decryptDiag('load_envs_row_fail', {
            envIdSuffix: idSuffix(row.id),
            errType: errType(decryptErr),
            errMsg: errMsg(decryptErr)
          })
        }
      }

      if (failedIds.length > 0) {
        console.warn('[Storage] 部分环境解密失败', {
          failed: failedIds.length,
          ok: envs.length,
          total: rawRows.length
        })
      }

      log('读取成功', { count: envs.length, total: rawRows.length, ids: envs.map(e => e.id) })
      decryptDiag('load_envs_summary', {
        userIdSuffix: idSuffix(userId),
        total: rawRows.length,
        ok: envs.length,
        failed: failedIds.length,
        failedIdSuffixes: failedIds.slice(0, 8).map((id) => idSuffix(id))
      })

      // 有远端行但全部解不开：密钥错误或数据损坏，不回落本地
      if (rawRows.length > 0 && envs.length === 0 && failedIds.length === rawRows.length) {
        decryptDiag('load_envs_all_decrypt_failed', {
          userIdSuffix: idSuffix(userId),
          total: rawRows.length
        })
        await syncEnvsToSession([])
        return wrap([], 'empty', decryptFailedMessage(t))
      }

      await clearLocalBusinessMirror()
      await syncEnvsToSession(envs)
      return wrap(envs, 'remote')
    } catch (e) {
      logError('从 Supabase 读取失败', e)
      console.error('[Storage] loadEnvironments 异常', e)
      decryptDiag('load_envs_error', {
        userIdSuffix: idSuffix(userId),
        errType: errType(e),
        errMsg: errMsg(e)
      })
      await syncEnvsToSession([])
      return wrap([], 'empty', e.message || String(e))
    }
  }

  /**
   * 保存环境列表（upsert 增量更新）
   * 流程：
   * 1. 用当前密钥抽检云端密文（空库放行）；解不开则中止，禁止错钥盖写
   * 2. 对传入的 envs 数组逐个加密并 upsert
   * 3. 只更新本会话 session 镜像（不写 chrome.storage.local）
   * 删除操作通过 deleteEnvironment() 单独触发，避免本地数据不同步时误删
   */
  const saveEnvironments = async (envs) => {
    log('saveEnvironments', { count: envs?.length || 0 })
    const pay = await assertStoragePaymentAllowed({ forWrite: true })
    if (!pay.ok) return { success: false, error: pay.error }
    const supabase = getSupabase()
    const userKey = getCryptoKey()

    if (!supabase) return { success: false, error: t('storage.supabaseNotInit') }
    if (!userKey) return { success: false, error: t('storage.keyNotDerivedUnlock') }

    const cloudCheck = await verifyCloudKey(supabase, userKey)
    if (!canWriteWithKey(cloudCheck)) {
      decryptDiag('save_envs_cloud_key_blocked', {
        userIdSuffix: idSuffix(getUserId()),
        reason: cloudCheck?.reason || null
      })
      if (cloudCheck?.reason === 'decrypt_failed') {
        return { success: false, error: t('storage.cloudKeyMismatchWrite') }
      }
      return {
        success: false,
        error: t('storage.cloudKeyVerifyFailedWrite', {
          msg: cloudCheck?.error || cloudCheck?.reason || ''
        })
      }
    }

    const envList = Array.isArray(envs) ? envs : []

    const rowsToUpsert = []
    for (let i = 0; i < envList.length; i++) {
      const env = envList[i]
      // 单条保存（如编辑单个环境）时不更新排序，避免将 sortOrder 重置为 0
      if (envList.length > 1) {
        env.sortOrder = i
      }
      env.updatedAt = Date.now()
      if (!env.createdAt) env.createdAt = Date.now()

      const encrypted = await encryptEnv(env, userKey, getUserId())
      rowsToUpsert.push(encrypted)
    }

    // 2. 批量 upsert
    if (rowsToUpsert.length > 0) {
      const { data: upserted, error: upsertErr } = await supabase
        .from('environments')
        .upsert(rowsToUpsert, { onConflict: 'id' })
        .select('id, created_at, updated_at')
      if (upsertErr) {
        logError('upsert 失败', upsertErr)
        return { success: false, error: t('storage.writeFailed', { msg: upsertErr.message }) }
      }

      if (upserted && upserted.length === envList.length) {
        for (let i = 0; i < envList.length; i++) {
          if (upserted[i].created_at) envList[i].createdAt = new Date(upserted[i].created_at).getTime()
          if (upserted[i].updated_at) envList[i].updatedAt = new Date(upserted[i].updated_at).getTime()
        }
      }
    }

    // 3. 只更新本会话镜像（不写 chrome.storage.local）
    const existing = await readSessionEnvs()
    const merged = Array.isArray(existing) ? [...existing] : []
    for (const env of envList) {
      const idx = merged.findIndex(e => e.id === env.id)
      if (idx !== -1) {
        merged[idx] = env
      } else {
        merged.push(env)
      }
    }
    await syncEnvsToSession(merged)
    log('保存成功', { count: envList.length })
    return { success: true }
  }

  /**
   * 删除单个环境（伪删除：仅标记 is_deleted=true 和 deleted_at=now()）
   */
  const deleteEnvironment = async (id) => {
    log('deleteEnvironment (soft)', { id })
    const supabase = getSupabase()
    if (!supabase) return { success: false, error: t('storage.supabaseNotInit') }

    const { error } = await supabase
      .from('environments')
      .update(softDeletePatch())
      .eq('id', id)
    if (error) {
      logError('伪删除失败', error)
      return { success: false, error: error.message }
    }
    const existing = await readSessionEnvs()
    await syncEnvsToSession(existing.filter((e) => e.id !== id))
    return { success: true }
  }

  /**
   * 回收处：只读 Supabase。不写入 chrome.storage.local / sync。
   * 超过七天的行会在这次读取时物理删除。
   */
  const loadTrashedEnvironments = async () => {
    log('loadTrashedEnvironments')
    const supabase = getSupabase()
    const key = getCryptoKey()
    if (!supabase) return { success: false, error: t('storage.supabaseNotInit'), items: [] }
    if (!key) return { success: false, error: t('storage.keyNotDerived'), items: [] }

    try {
      try {
        await purgeExpiredTrash(supabase)
      } catch (purgeErr) {
        logWarn('清理过期回收环境失败', purgeErr.message)
      }
      const items = await listRecoverableTrash(supabase, {
        decrypt: async (row) => {
          try {
            return await decryptEnv(row, key)
          } catch (decryptErr) {
            logError(`回收环境解密失败，跳过: ${row.id}`, decryptErr.message)
            return null
          }
        }
      })
      return { success: true, items }
    } catch (e) {
      logError('读取回收处失败', e)
      return { success: false, error: e.message || String(e), items: [] }
    }
  }

  /**
   * 放回原分组。只清除删除标记，别名、账号、密码、验证器、分组仍留在原行。
   * 不把回收数据写入 chrome.storage.local / sync；活跃列表随后由 loadEnvironments 从 Supabase 刷新。
   */
  const restoreEnvironment = async (id) => {
    log('restoreEnvironment', { id })
    const supabase = getSupabase()
    const key = getCryptoKey()
    if (!supabase) return { success: false, error: t('storage.supabaseNotInit') }
    if (!key) return { success: false, error: t('storage.keyNotDerivedUnlock') }

    try {
      const env = await restoreTrashedEnvironment(supabase, {
        id,
        decrypt: (row) => decryptEnv(row, key)
      })
      return { success: true, env }
    } catch (e) {
      if (e instanceof TrashGoneError || e.code === 'NOT_FOUND') {
        return { success: false, error: t('trash.gone') }
      }
      logError('放回环境失败', e)
      return { success: false, error: e.message || String(e) }
    }
  }

  // ----------------------------------------
  // 分组列表
  // ----------------------------------------

  /**
   * @param {{ detailed?: boolean }} [opts] detailed=true 时返回 { data, source, error }
   */
  const loadGroups = async (opts = {}) => {
    log('loadGroups')
    const detailed = !!opts.detailed
    const wrap = (data, source, error = null) =>
      detailed ? { data, source, error, count: data.length } : data

    const pay = await assertStoragePaymentAllowed({ backup: opts.backup })
    if (!pay.ok) {
      return wrap([], 'empty', pay.error)
    }

    const supabase = getSupabase()
    const key = getCryptoKey()

    if (!supabase) {
      return wrap([], 'empty', t('storage.supabaseNotInit'))
    }
    if (!key) {
      return wrap([], 'empty', t('storage.keyNotDerived'))
    }

    try {
      const { data, error } = await supabase
        .from('groups')
        .select('*')
        .order('sort_order', { ascending: true })
      if (error) throw new Error(t('storage.queryFailed', { msg: error.message }))

      const rawRows = data || []
      const groups = []
      for (const row of rawRows) {
        try {
          groups.push(decryptGroup(row))
        } catch (decryptErr) {
          logError(`分组解密失败，跳过: ${row?.id}`, decryptErr.message || decryptErr)
        }
      }
      log('读取成功', { count: groups.length, ids: groups.map(g => g.id) })
      await clearLocalBusinessMirror()
      return wrap(groups, 'remote')
    } catch (e) {
      logError('从 Supabase 读取分组失败', e)
      console.error('[Storage] loadGroups 失败详情:', e)
      return wrap([], 'empty', e.message || String(e))
    }
  }

  const saveGroups = async (groups) => {
    log('saveGroups', { count: groups?.length || 0 })
    const pay = await assertStoragePaymentAllowed({ forWrite: true })
    if (!pay.ok) return { success: false, error: pay.error }
    const supabase = getSupabase()
    if (!supabase) return { success: false, error: t('storage.supabaseNotInit') }

    const groupList = Array.isArray(groups) ? groups : []

    // 1. 加密（分组无敏感字段，仅格式转换）+ upsert
    const rowsToUpsert = []
    for (let i = 0; i < groupList.length; i++) {
      const g = groupList[i]
      g.sortOrder = i
      g.updatedAt = Date.now()
      if (!g.createdAt) g.createdAt = Date.now()
      const encrypted = encryptGroup(g, getUserId())
      rowsToUpsert.push(encrypted)
    }

    if (rowsToUpsert.length > 0) {
      const { data: upserted, error: upsertErr } = await supabase
        .from('groups')
        .upsert(rowsToUpsert, { onConflict: 'id' })
        .select('id, created_at, updated_at')
      if (upsertErr) {
        logError('upsert 分组失败', upsertErr)
        return { success: false, error: upsertErr.message }
      }
      if (upserted && upserted.length === groupList.length) {
        for (let i = 0; i < groupList.length; i++) {
          if (upserted[i].created_at) groupList[i].createdAt = new Date(upserted[i].created_at).getTime()
          if (upserted[i].updated_at) groupList[i].updatedAt = new Date(upserted[i].updated_at).getTime()
        }
      }
    }

    log('保存分组成功', { count: groupList.length })
    return { success: true }
  }

  const deleteGroup = async (id) => {
    log('deleteGroup', { id })
    const supabase = getSupabase()
    if (!supabase) return { success: false, error: t('storage.supabaseNotInit') }

    const { error } = await supabase
      .from('groups')
      .delete()
      .eq('id', id)
    if (error) return { success: false, error: error.message }
    return { success: true }
  }

  // ----------------------------------------
  // Passkey 凭证（统一存储在 environments.passkeys 中）
  // ----------------------------------------

  /**
   * 加载所有 Passkey 凭证（从 environments.passkeys 聚合）
   */
  const loadPasskeyCredentials = async () => {
    log('loadPasskeyCredentials')
    try {
      const envs = await loadEnvironments()
      const creds = []
      for (const env of envs) {
        for (const pk of (env.passkeys || [])) {
          if (pk.credentialId && pk.privateKeyJwk) {
            creds.push({
              credentialId: pk.credentialId,
              rpId: pk.rpId,
              privateKeyJwk: pk.privateKeyJwk,
              publicKeyJwk: pk.publicKeyJwk,
              userId: pk.userId,
              userName: pk.userName,
              userDisplayName: pk.userDisplayName,
              envId: env.id,
              signCount: pk.signCount || 0,
              createdAt: pk.createdAt || Date.now()
            })
          }
        }
      }
      log('读取 Passkey 凭证成功', { count: creds.length })
      return creds
    } catch (e) {
      logError('读取 Passkey 凭证失败', e)
      return []
    }
  }

  /**
   * 保存单个 Passkey 凭证到对应环境的 passkeys 数组
   */
  const savePasskeyCredential = async (cred) => {
    log('savePasskeyCredential', { credentialId: cred?.credentialId, envId: cred?.envId })
    if (!cred?.envId) return { success: false, error: t('storage.missingEnvId') }

    try {
      const envs = await loadEnvironments()
      const idx = envs.findIndex(e => e.id === cred.envId)
      if (idx === -1) return { success: false, error: t('storage.envNotFound') }

      const env = envs[idx]
      env.passkeys = env.passkeys || []
      const pkIdx = env.passkeys.findIndex(pk => pk.credentialId === cred.credentialId)
      const pk = {
        credentialId: cred.credentialId,
        rpId: cred.rpId,
        privateKeyJwk: cred.privateKeyJwk,
        publicKeyJwk: cred.publicKeyJwk || null,
        userId: cred.userId || '',
        userName: cred.userName,
        userDisplayName: cred.userDisplayName,
        signCount: cred.signCount || 0,
        createdAt: cred.createdAt || Date.now()
      }
      if (pkIdx !== -1) {
        env.passkeys[pkIdx] = pk
      } else {
        env.passkeys.push(pk)
      }

      const result = await saveEnvironments(envs)
      log('保存 Passkey 凭证成功')
      return result
    } catch (e) {
      logError('保存 Passkey 凭证失败', e)
      return { success: false, error: e.message }
    }
  }

  /**
   * 按 credentialId 查询单个 Passkey 凭证
   */
  const getPasskeyCredentialById = async (credentialId) => {
    log('getPasskeyCredentialById', { credentialId })
    try {
      const envs = await loadEnvironments()
      for (const env of envs) {
        const pk = (env.passkeys || []).find(p => p.credentialId === credentialId)
        if (pk) {
          return {
            credentialId: pk.credentialId,
            rpId: pk.rpId,
            privateKeyJwk: pk.privateKeyJwk,
            publicKeyJwk: pk.publicKeyJwk,
            userId: pk.userId,
            userName: pk.userName,
            userDisplayName: pk.userDisplayName,
            envId: env.id,
            signCount: pk.signCount || 0,
            createdAt: pk.createdAt || Date.now()
          }
        }
      }
      return null
    } catch (e) {
      logError('查询 Passkey 凭证失败', e)
      return null
    }
  }

  /**
   * 按 rpId 过滤 Passkey 凭证
   */
  const getPasskeyCredentialsByRpId = async (rpId) => {
    log('getPasskeyCredentialsByRpId', { rpId })
    try {
      const envs = await loadEnvironments()
      const creds = []
      for (const env of envs) {
        for (const pk of (env.passkeys || [])) {
          if (pk.rpId === rpId && pk.credentialId && pk.privateKeyJwk) {
            creds.push({
              credentialId: pk.credentialId,
              rpId: pk.rpId,
              privateKeyJwk: pk.privateKeyJwk,
              publicKeyJwk: pk.publicKeyJwk,
              userId: pk.userId,
              userName: pk.userName,
              userDisplayName: pk.userDisplayName,
              envId: env.id,
              signCount: pk.signCount || 0,
              createdAt: pk.createdAt || Date.now()
            })
          }
        }
      }
      return creds
    } catch (e) {
      logError('按 rpId 查询 Passkey 凭证失败', e)
      return []
    }
  }

  /**
   * 更新 Passkey 凭证的 signCount（防重放）
   */
  const updatePasskeySignCount = async (credentialId, newSignCount) => {
    try {
      const envs = await loadEnvironments()
      let found = false
      for (const env of envs) {
        const pk = (env.passkeys || []).find(p => p.credentialId === credentialId)
        if (pk) {
          pk.signCount = newSignCount
          found = true
          break
        }
      }
      if (!found) {
        logWarn('更新 signCount 失败', '未找到 credentialId: ' + credentialId)
        return { success: false, error: t('storage.credNotFound') }
      }
      await saveEnvironments(envs)
      return { success: true }
    } catch (e) {
      logWarn('更新 signCount 失败', e.message)
      return { success: false, error: e.message }
    }
  }

  /**
   * 清空本机环境机密（登出时调用）。
   * 不删除云端环境，也不碰已经打开的 Salesforce 网站。
   */
  const clearCache = async () => {
    await clearLocalAccountSecrets()
    log('本地缓存已清空')
  }

  return {
    // 环境
    loadEnvironments,
    saveEnvironments,
    deleteEnvironment,
    loadTrashedEnvironments,
    restoreEnvironment,
    // 分组
    loadGroups,
    saveGroups,
    deleteGroup,
    // Passkey 凭证
    loadPasskeyCredentials,
    savePasskeyCredential,
    getPasskeyCredentialById,
    getPasskeyCredentialsByRpId,
    updatePasskeySignCount,
    // 缓存
    clearCache
  }
}
