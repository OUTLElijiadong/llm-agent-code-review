<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue"
import { RouterLink, useRouter } from "vue-router"

import { Hide, View } from "@element-plus/icons-vue"
import type { FormInstance, FormRules } from "element-plus"
import PrismLoginAmbience from "@/components/auth/PrismLoginAmbience.vue"
import { useUserStore } from "@/stores/user"
import { getRoleHomePath } from "@/utils/roleHome"
import { ElMessage } from "element-plus/es/components/message/index"

const router = useRouter()
const userStore = useUserStore()

const ambience = ref<InstanceType<typeof PrismLoginAmbience>>()

function followPointer(event: PointerEvent): void {
  ambience.value?.followPointer(event)
}

function resetPointer(): void {
  ambience.value?.resetPointer()
}

const formRef = ref<FormInstance>()
const loading = ref(false)
const capsLockOn = ref(false)
const showPassword = ref(false)
const authenticated = computed(() => !!userStore.token)
const expiredSessionHint = computed(() => router.currentRoute.value.query?.reason === 'expired' ? '登录会话已过期，重新登录后将自动回到刚才的页面。' : '')
const loginError = ref("")
const loginStatus = ref("")

function updateCapsLock(event: KeyboardEvent | MouseEvent): void {
  if (typeof event.getModifierState === 'function') {
    capsLockOn.value = event.getModifierState('CapsLock')
  }
}

watch(() => userStore.token, (token, previous) => {
  if (!token && previous) {
    loginError.value = "登录状态已失效，请重新登录。"
    loginStatus.value = "请重新登录。"
  }
})

const cooldownStorageKey = "prism:login-cooldown-until"
const cooldownUntil = ref(0)
const currentTime = ref(Date.now())
const cooldownRemaining = computed(() => Math.max(0, Math.ceil((cooldownUntil.value - currentTime.value) / 1000)))
const statusText = computed(() => cooldownRemaining.value > 0
  ? `登录冷却中，还需等待 ${cooldownRemaining.value} 秒。冷却期间提交正确密码也会被拒绝。`
  : loginStatus.value)
let cooldownTimer: ReturnType<typeof setInterval> | undefined

function stopCooldownTimer(): void {
  if (cooldownTimer !== undefined) clearInterval(cooldownTimer)
  cooldownTimer = undefined
}

function refreshCooldown(): void {
  currentTime.value = Date.now()
  if (cooldownRemaining.value === 0 && cooldownUntil.value > 0) {
    cooldownUntil.value = 0
    stopCooldownTimer()
    try { sessionStorage.removeItem(cooldownStorageKey) } catch { /* 存储不可用不影响服务端限流。 */ }
    loginError.value = ""
    loginStatus.value = "等待时间已结束，可以重新登录。"
  }
}

function startCooldown(until: number): void {
  stopCooldownTimer()
  cooldownUntil.value = until
  refreshCooldown()
  if (cooldownRemaining.value > 0) {
    try { sessionStorage.setItem(cooldownStorageKey, String(until)) } catch { /* 仅保存等待截止时间。 */ }
    cooldownTimer = setInterval(refreshCooldown, 1000)
  }
}

function onGlobalKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape") {
    ElMessage.closeAll()
    formRef.value?.clearValidate()
    if (loginError.value) loginError.value = ""
    if (loginStatus.value) loginStatus.value = ""
  }
}

onMounted(() => {
  window.addEventListener("keydown", onGlobalKeydown)
  try {
    const until = Number(sessionStorage.getItem(cooldownStorageKey))
    if (Number.isSafeInteger(until) && until > 0) startCooldown(until)
  } catch { /* 浏览器禁用存储时仍显示本次响应的倒计时。 */ }
})
onBeforeUnmount(() => {
  window.removeEventListener("keydown", onGlobalKeydown)
  stopCooldownTimer()
})

const form = reactive({
  username: "",
  password: "",
})

const rules: FormRules = {
  username: [
    { required: true, message: "请输入账号", trigger: "blur" },
    { min: 3, max: 32, message: "账号长度在 3 到 32 个字符", trigger: "blur" },
  ],
  password: [
    { required: true, message: "请输入密码", trigger: "blur" },
    { min: 6, max: 64, message: "密码长度最多 64 个字符", trigger: "blur" },
  ],
}

function postLoginDestination(): string {
  const fallback = getRoleHomePath(userStore.profile?.role)
  const redirect = router.currentRoute.value.query.redirect
  if (typeof redirect !== "string" || !redirect.startsWith("/") || redirect.startsWith("//")
    || Array.from(redirect).some(char => char === "\\" || char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) return fallback
  try {
    const target = router.resolve(redirect)
    if (!target.matched.length || target.name === "NotFound" || target.meta.public
      || target.path === "/login" || target.path === "/register" || target.path === "/") return fallback
    // The normal router guard still checks the current role and workspace on navigation.
    return target.fullPath
  } catch {
    return fallback
  }
}

async function navigateAfterLogin(destination: string): Promise<void> {
  const home = getRoleHomePath(userStore.profile?.role)
  const navigate = async (path: string): Promise<void> => {
    const failure = await router.replace(path)
    if (failure && authenticated.value && router.currentRoute.value.path === "/login") {
      loginError.value = "已登录，但页面暂时无法打开，请重新进入。"
      loginStatus.value = "账号已登录。"
    }
  }
  try {
    await navigate(destination)
    return
  } catch {
    if (!authenticated.value) return
    if (destination !== home) {
      try {
        await navigate(home)
        return
      } catch { /* Show a retry that does not submit credentials again. */ }
    }
  }
  if (!authenticated.value) return
  loginError.value = "已登录，但页面暂时无法打开，请重新进入。"
  loginStatus.value = "账号已登录。"
}

/**
 * 校验登录表单并进入目标页面
 * @returns Promise<void>
 */
async function handleLogin(): Promise<void> {
  refreshCooldown()
  if (!formRef.value || loading.value || cooldownRemaining.value > 0) return
  loading.value = true
  loginError.value = ""
  loginStatus.value = "正在校验登录信息…"
  try {
    if (authenticated.value) {
      loginStatus.value = "正在进入工作台…"
      await navigateAfterLogin(getRoleHomePath(userStore.profile?.role))
      return
    }
    const valid = await formRef.value.validate().catch(() => false)
    if (!valid) {
      loginStatus.value = "请检查账号与密码的填写提示。"
      return
    }
    loginStatus.value = "正在验证账号，请稍候…"
    await userStore.login({ username: form.username, password: form.password })
    if (!authenticated.value) {
      loginError.value = "登录状态已失效，请重新登录。"
      loginStatus.value = "请重新登录。"
      return
    }
    loginStatus.value = "登录成功，正在进入工作台…"
    ElMessage.success("登录成功")
    await navigateAfterLogin(postLoginDestination())
  } catch (error: unknown) {
    const failure = error as { code?: unknown; message?: unknown; retry_after_seconds?: unknown } | null
    loginError.value = typeof failure?.message === "string" && failure.message.trim()
      ? failure.message
      : "登录失败，请检查网络连接后重试。"
    loginStatus.value = "登录未完成，请查看错误提示。"
    const seconds = failure?.retry_after_seconds
    if (typeof seconds === "number" && Number.isSafeInteger(seconds) && seconds > 0) {
      const until = Date.now() + seconds * 1000
      if (Number.isSafeInteger(until)) {
        if (failure?.code !== 50301) {
          loginError.value = "当前登录入口暂时受限，请等待倒计时结束后再试。"
        }
        startCooldown(until)
      }
    }
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <div class="login-page" @pointermove.passive="followPointer" @pointerleave="resetPointer">
    <PrismLoginAmbience ref="ambience" />
    <main class="form-wrap">
      <section class="form-card" aria-label="登录">
        <div class="auth-brand">
          <span class="prism-mark on-light" aria-hidden="true"></span>
          <div>
            <p class="auth-brand-name font-display">Prism · 棱镜</p>
            <p class="auth-functions">代码审查 · 安全治理 · 智能体协作</p>
          </div>
        </div>
        <h1 class="form-title font-display">登录</h1>
        <p v-if="expiredSessionHint" class="expired-hint" role="status">{{ expiredSessionHint }}</p>
        <p class="form-sub">
          没有账号？<RouterLink class="link" to="/register">注册</RouterLink>
        </p>

        <el-form
          ref="formRef"
          :model="form"
          :rules="rules"
          :disabled="loading || authenticated"
          :aria-busy="loading"
          novalidate
          label-position="top"
          class="prism-form"
          @submit.prevent="handleLogin"
        >
          <el-form-item prop="username" label="账号">
            <el-input
              v-model="form.username"
              size="large"
              placeholder="请输入账号"
              autocomplete="username"
              required
              aria-required="true"
            />
          </el-form-item>
          <el-form-item prop="password" label="密码">
            <el-input
              v-model="form.password"
              :type="showPassword ? 'text' : 'password'"
              size="large"
              placeholder="请输入密码"
              autocomplete="current-password"
              required
              aria-required="true"
              @keydown="updateCapsLock"
              @keyup="updateCapsLock"
            >
              <template #suffix>
                <button
                  type="button"
                  class="password-toggle-btn"
                  :aria-label="showPassword ? '隐藏密码' : '显示密码'"
                  :aria-pressed="showPassword"
                  @click="showPassword = !showPassword"
                >
                  <el-icon><Hide v-if="showPassword" /><View v-else /></el-icon>
                </button>
              </template>
            </el-input>
            <p v-if="capsLockOn" class="caps-tip" role="status">当前已开启大写锁定（Caps Lock）</p>
          </el-form-item>

          <div class="login-action-slot">
            <button
              type="submit"
              class="btn-login font-display"
              :disabled="loading || cooldownRemaining > 0"
              :aria-busy="loading"
            >
              <span>{{ cooldownRemaining > 0 ? `等待 ${cooldownRemaining} 秒` : loading ? "正在登录…" : authenticated ? "重新进入" : loginError ? "重新登录" : "进入棱镜" }}</span>
              <span v-if="loading" class="login-dots" aria-hidden="true"><span></span><span></span><span></span></span>
            </button>
          </div>
        </el-form>

        <p class="login-status" role="status" aria-live="polite" aria-atomic="true">{{ statusText }}</p>
        <div v-if="loginError" class="login-error" role="alert">{{ loginError }}</div>
        <p class="client-download-entry"><RouterLink to="/download">下载 macOS 原生客户端 ↓</RouterLink></p>
      </section>
    </main>
  </div>
</template>

<style scoped lang="scss">
.login-page {
  position: relative;
  isolation: isolate;
  display: grid;
  place-items: center;
  min-height: 100vh;
  min-height: 100dvh;
  padding: 36px 20px;
  background: #ffffff;
}

.form-wrap {
  position: relative;
  z-index: 1;
  width: min(100%, 408px);
}

.form-card {
  padding: 36px 32px;
  border: 1px solid rgba(224, 227, 234, 0.72);
  border-radius: 18px;
  background: rgba(255, 255, 255, 0.96);
  box-shadow:
    0 1px 2px rgba(22, 26, 36, 0.03),
    0 16px 40px -16px rgba(37, 42, 55, 0.07);
}

.auth-brand {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 26px;
}

.auth-brand-name {
  margin: 0;
  color: var(--color-text-primary, #161a24);
  font-size: clamp(22px, 4.5vw, 26px);
  font-weight: 600;
  line-height: 1.15;
  letter-spacing: -0.01em;
}

.auth-functions {
  margin: 4px 0 0;
  color: var(--color-text-regular, #606266);
  font-size: 12px;
  line-height: 1.5;
}

.form-title {
  margin: 0;
  color: var(--color-text-primary, #161a24);
  font-size: 20px;
  font-weight: 600;
}

.form-sub {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 6px 0 24px;
  color: var(--color-text-regular, #606266);
  font-size: 13.5px;
}

.link {
  color: var(--el-color-primary, #514be2);
  font-weight: 500;
  text-decoration: none;
}

.link:hover { text-decoration: underline; }

.link:focus-visible,
.btn-login:focus-visible {
  outline: 3px solid var(--brand-400, #8e88f5);
  outline-offset: 3px;
}

.prism-form {
  :deep(.el-form-item) { margin-bottom: 18px; }

  :deep(.el-form-item__error) {
    position: static;
    margin-top: 6px;
    padding-top: 0;
    line-height: 1.4;
  }

  :deep(.el-form-item__label) {
    padding-bottom: 6px;
    color: var(--color-text-regular, #4b5563);
    font-size: 13px;
    font-weight: 500;
    line-height: 1.4;
  }

  :deep(.el-input__wrapper) {
    height: 44px;
    padding: 4px 12px;
    border-radius: 10px;
    background: #ffffff;
    box-shadow: 0 0 0 1px var(--surface-border, #e0e3ea) inset;
  }

  :deep(.el-input__wrapper:hover) {
    box-shadow: 0 0 0 1px var(--surface-border-strong, #c8cdd6) inset;
  }

  :deep(.el-input__wrapper.is-focus) {
    box-shadow: 0 0 0 1px var(--brand-400, #8e88f5) inset, 0 0 0 3px rgba(91, 88, 232, 0.12);
  }
}

.login-action-slot { margin-top: 14px; }

.btn-login {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  width: 100%;
  min-height: 46px;
  border: 0;
  border-radius: 10px;
  background: var(--gray-900, #161a24);
  color: #fff;
  font-size: 15px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 140ms ease;
}

.btn-login:hover:not(:disabled) { background: var(--brand-600, #4a46d4); }
.btn-login:disabled { cursor: not-allowed; opacity: 0.65; }

.login-dots {
  display: inline-flex;
  gap: 4px;

  span {
    width: 4px;
    height: 4px;
    border-radius: 50%;
    background: currentColor;
    animation: loginPulse 1s ease-in-out infinite;
  }

  span:nth-child(2) { animation-delay: 120ms; }
  span:nth-child(3) { animation-delay: 240ms; }
}

@keyframes loginPulse {
  50% { opacity: 0.4; transform: translateY(-2px); }
}

.login-status {
  margin: 12px 0 0;
  color: var(--color-text-regular, #606266);
  font-size: 13px;
  line-height: 1.5;
}

.login-status:empty { display: none; }

.login-error {
  margin-top: 10px;
  padding: 10px 12px;
  border: 1px solid #f0c4cc;
  border-radius: 8px;
  background: #fff4f5;
  color: #a62b43;
  font-size: 13px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.client-download-entry {
  margin: 14px 0 0;
  text-align: center;
  font-size: 12px;
}

.client-download-entry a {
  color: var(--primary, #5b58e8);
  text-decoration: none;
}

.client-download-entry a:hover {
  text-decoration: underline;
}

@media (max-width: 640px) {
  .login-page { padding: 20px 16px; }
  .form-card { padding: 24px 20px; border-radius: 14px; }
  .prism-form :deep(.el-input__wrapper) { min-height: 44px; height: auto; }
  .prism-form :deep(.el-input__inner) { min-height: 40px; }
  .link,
  .client-download-entry a {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
    padding: 0 6px;
  }
}

.password-toggle-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--color-text-secondary, #6b7280);
  cursor: pointer;
}

.password-toggle-btn:hover {
  color: var(--color-text-primary, #161a24);
  background: rgba(91, 88, 232, 0.08);
}

.password-toggle-btn:focus-visible {
  outline: 2px solid var(--brand-400, #8e88f5);
  outline-offset: 2px;
}

@media (prefers-reduced-motion: reduce) {
  .login-dots span,
  .btn-login { animation: none !important; transition: none !important; }
}
.expired-hint {
  margin: 0 0 10px;
  padding: 8px 10px;
  border-radius: 8px;
  background: rgba(245, 158, 11, 0.14);
  color: #92400e;
  font-size: 12px;
  line-height: 1.45;
}
.caps-tip {
  margin: 4px 0 0;
  color: #b45309;
  font-size: 11.5px;
}
</style>

<style lang="scss">
html.dark .login-page {
  background: var(--app-bg, #0f1219);

  .form-card {
    border-color: var(--surface-border, rgba(42, 47, 63, 0.92));
    background: var(--surface-1, rgba(26, 30, 43, 0.96));
    box-shadow: var(--panel-shadow, 0 18px 46px rgba(0, 0, 0, 0.45));
  }

  .auth-brand-name,
  .form-title {
    color: #eef0f4;
  }

  .auth-functions,
  .form-sub,
  .login-status {
    color: #a1a7b8;
  }

  .link,
  .client-download-entry a,
  .password-toggle-btn {
    color: #a5b4fc;
  }

  .prism-form .el-form-item__label {
    color: #cbd5e1;
  }

  .prism-form .el-input__wrapper {
    background: #161a24;
    box-shadow: 0 0 0 1px rgba(148, 163, 184, 0.24) inset;
  }

  .prism-form .el-input__inner {
    color: #f1f5f9;
  }

  .btn-login {
    background: #6366f1;
    color: #ffffff;
  }

  .btn-login:hover:not(:disabled) {
    background: #818cf8;
  }

  .expired-hint {
    color: #fcd34d;
  }

  .caps-tip {
    color: #fbbf24;
  }

  .login-error {
    background: rgba(220, 73, 97, 0.14);
    border-color: rgba(220, 73, 97, 0.35);
    color: #fda4af;
  }
}
</style>
