<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { ElMessage } from 'element-plus'
import { Download, Monitor, Iphone, CopyDocument, ArrowRight } from '@element-plus/icons-vue'

interface ReleaseManifest {
  product: string
  version: string
  platform: string
  arch: string
  minimum_system_version: string
  download_url: string
  sha256: string
  size: number
  channel: string
  notarized: boolean
  published_at: string
}

const fallback: ReleaseManifest = {
  product: 'Prism',
  version: '0.27.42',
  platform: 'macos',
  arch: 'arm64',
  minimum_system_version: '11.0',
  download_url: '/downloads/Prism-0.27.42-macOS-arm64.dmg',
  sha256: '',
  size: 0,
  channel: 'direct-download',
  notarized: false,
  published_at: '',
}

const manifest = ref<ReleaseManifest>(fallback)
const loading = ref(true)
const copied = ref(false)
const copiedQuarantine = ref(false)
const copiedShasum = ref(false)
const isMac = /mac/i.test(navigator.platform || navigator.userAgent)
const quarantineCommand = 'xattr -dr com.apple.quarantine /Applications/Prism.app'
const shasumCommand = computed(() => `shasum -a 256 ~/Downloads/Prism-${manifest.value.version}-macOS-${manifest.value.arch}.dmg`)

const sizeText = computed(() => {
  if (!manifest.value.size) return '约 4 MB'
  return `${(manifest.value.size / 1024 / 1024).toFixed(1)} MB`
})
const archText = computed(() => manifest.value.arch === 'arm64' ? 'Apple Silicon (M1/M2/M3/M4)' : manifest.value.arch)
const publishedText = computed(() => {
  if (!manifest.value.published_at) return '最新构建'
  const date = new Date(manifest.value.published_at)
  return Number.isNaN(date.getTime()) ? '最新构建' : date.toLocaleDateString('zh-CN')
})

async function loadManifest(): Promise<void> {
  try {
    const response = await fetch('/downloads/latest-macos.json', { cache: 'no-store' })
    if (response.ok) manifest.value = { ...fallback, ...(await response.json() as ReleaseManifest) }
  } catch {
    // 静态清单不可用时保留内置版本，不阻塞下载。
  } finally {
    loading.value = false
  }
}

async function copySha(): Promise<void> {
  if (!manifest.value.sha256) return
  try {
    await navigator.clipboard.writeText(manifest.value.sha256)
    copied.value = true
    ElMessage.closeAll()
    ElMessage.success('SHA-256 已复制')
    window.setTimeout(() => { copied.value = false }, 1600)
  } catch {
    ElMessage.warning('浏览器未允许剪贴板，请手动选择校验值')
  }
}

async function copyQuarantineCmd(): Promise<void> {
  try {
    await navigator.clipboard.writeText(quarantineCommand)
    copiedQuarantine.value = true
    ElMessage.closeAll()
    ElMessage.success('终端解除隔离命令已复制')
    window.setTimeout(() => { copiedQuarantine.value = false }, 1600)
  } catch {
    ElMessage.warning('浏览器未允许剪贴板，请手动复制命令')
  }
}

async function copyShasumCmd(): Promise<void> {
  try {
    await navigator.clipboard.writeText(shasumCommand.value)
    copiedShasum.value = true
    ElMessage.closeAll()
    ElMessage.success('校验命令已复制')
    window.setTimeout(() => { copiedShasum.value = false }, 1600)
  } catch {
    ElMessage.warning('浏览器未允许剪贴板，请手动复制命令')
  }
}

onMounted(loadManifest)
</script>

<template>
  <div class="download-page">
    <header class="nav">
      <RouterLink class="brand" to="/login">
        <span class="brand-mark" aria-hidden="true"></span>
        <span class="brand-name">Prism · 棱镜</span>
      </RouterLink>
      <nav class="nav-links">
        <RouterLink to="/login">网页版</RouterLink>
        <a href="#install">安装说明</a>
        <a class="nav-cta" :href="manifest.download_url" download>下载 macOS 版</a>
      </nav>
    </header>

    <main>
      <section class="hero">
        <div class="hero-copy">
          <p class="eyebrow">PRISM FOR MACOS</p>
          <h1>把代码审查<br><em>常驻在菜单栏</em></h1>
          <p class="lead">
            原生 macOS 客户端，登录后直接打开本机项目。源码、差异、审查报告和管理小菱在同一窗口，
            关闭窗口不退出；重大审批、微信告警和巡检结果通过系统通知即时到达。
          </p>
          <div class="hero-actions">
            <a class="download-button" :class="{ 'is-mac': isMac }" :href="manifest.download_url" download>
              <el-icon><Download /></el-icon>
              <span>下载 {{ manifest.version }} · {{ sizeText }}</span>
            </a>
            <RouterLink class="web-button" to="/login">
              直接使用网页版
              <el-icon><ArrowRight /></el-icon>
            </RouterLink>
          </div>
          <p class="meta">
            {{ archText }} · macOS {{ manifest.minimum_system_version }}+ · {{ publishedText }}
            <span class="dot">·</span>
            未上架 App Store
          </p>
        </div>

        <div class="hero-visual" aria-hidden="true">
          <div class="orb orb-a"></div>
          <div class="orb orb-b"></div>
          <div class="window">
            <div class="window-bar"><span></span><span></span><span></span></div>
            <div class="window-body">
              <div class="mock-sidebar">
                <i></i><i></i><i></i><i></i>
              </div>
              <div class="mock-main">
                <div class="mock-title"></div>
                <div class="mock-row"></div>
                <div class="mock-row short"></div>
                <div class="mock-card">
                  <span class="pulse"></span>
                  <div>
                    <b>重大审批已到达</b>
                    <small>生产数据删除 · 待最高管理员确认</small>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <div class="tray-chip">
            <span class="tray-dot"></span>
            Prism 正在菜单栏运行
          </div>
        </div>
      </section>

      <section class="trust-strip">
        <div><b>原生通知</b><span>审批不依赖浏览器标签页</span></div>
        <div><b>本地工作区</b><span>源码与报告留在本机，按需上传</span></div>
        <div><b>本机签名</b><span>可校验 SHA-256，不上架 App Store</span></div>
      </section>

      <section id="install" class="install">
        <div class="section-head">
          <p class="eyebrow">INSTALL IN 3 STEPS</p>
          <h2>安装到「应用程序」</h2>
          <p>当前为本机/内部分发包。若 macOS 提示未验证开发者，请在 Finder 中右键应用选择「打开」。</p>
        </div>
        <ol class="steps">
          <li>
            <span class="step-index">01</span>
            <h3>下载 DMG</h3>
            <p>点击上方下载按钮，得到 <code>Prism-{{ manifest.version }}-macOS-{{ manifest.arch }}.dmg</code>。</p>
          </li>
          <li>
            <span class="step-index">02</span>
            <h3>拖入应用程序</h3>
            <p>双击挂载镜像，把 Prism 拖到 Applications 文件夹，等待复制完成。</p>
          </li>
          <li>
            <span class="step-index">03</span>
            <h3>首次打开</h3>
            <p>在启动台打开 Prism。首次如提示未验证开发者，右键应用选「打开」或在终端运行：</p>
            <div class="quarantine-cmd">
              <code>{{ quarantineCommand }}</code>
              <button type="button" @click="copyQuarantineCmd">{{ copiedQuarantine ? '已复制' : '复制' }}</button>
            </div>
          </li>
        </ol>
      </section>

      <section class="verify">
        <div>
          <p class="eyebrow">INTEGRITY</p>
          <h2>校验下载文件</h2>
          <p>在终端执行下面的命令，输出应与页面显示的 SHA-256 完全一致。</p>
          <div class="verify-cmd-box">
            <pre><code>{{ shasumCommand }}</code></pre>
            <button type="button" class="verify-cmd-copy" @click="copyShasumCmd">{{ copiedShasum ? '已复制' : '复制' }}</button>
          </div>
        </div>
        <div class="sha-card">
          <div class="sha-head">
            <span>SHA-256</span>
            <button type="button" :disabled="!manifest.sha256" @click="copySha">
              <el-icon><CopyDocument /></el-icon>{{ copied ? '已复制' : '复制' }}
            </button>
          </div>
          <code>{{ manifest.sha256 || '构建后写入 latest-macos.json' }}</code>
          <div class="sha-meta">
            <span>{{ sizeText }}</span>
            <span>{{ manifest.channel === 'direct-download' ? '网页直链分发' : manifest.channel }}</span>
            <span>{{ loading ? '读取清单…' : '清单已同步' }}</span>
          </div>
        </div>
      </section>

      <section class="platforms">
        <div class="platform">
          <el-icon><Monitor /></el-icon>
          <div><h3>macOS 原生客户端</h3><p>菜单栏常驻、审批通知、设备记忆与自动更新。</p></div>
        </div>
        <div class="platform">
          <el-icon><Iphone /></el-icon>
          <div><h3>其他平台</h3><p>Windows/Linux 暂用网页版；iOS/Android 可添加到主屏幕。</p></div>
        </div>
      </section>
    </main>

    <footer>
      <span>© 2026 Prism · 棱镜智能代码审查</span>
      <RouterLink to="/login">返回登录</RouterLink>
    </footer>
  </div>
</template>

<style scoped lang="scss">
.download-page {
  min-height: 100vh;
  color: #151827;
  background:
    radial-gradient(900px 520px at 85% -10%, rgba(91, 88, 232, 0.18), transparent 60%),
    radial-gradient(700px 480px at 8% 20%, rgba(37, 165, 196, 0.14), transparent 58%),
    #f7f8fc;
}
.nav {
  display: flex;
  align-items: center;
  justify-content: space-between;
  max-width: 1180px;
  margin: 0 auto;
  padding: 26px 24px;
}
.brand { display: inline-flex; align-items: center; gap: 10px; color: inherit; text-decoration: none; font-weight: 700; letter-spacing: -0.02em; }
.brand-mark {
  width: 30px; height: 30px; border-radius: 9px;
  background: conic-gradient(from 210deg, #5b58e8, #25a5c4, #4fb87a, #9f7aea, #5b58e8);
  box-shadow: inset 0 0 0 1px rgba(255,255,255,.25);
}
.nav-links { display: flex; align-items: center; gap: 22px; font-size: 13px; }
.nav-links a { color: #4b5268; text-decoration: none; }
.nav-links a:hover { color: #151827; }
.nav-cta { padding: 9px 15px; border-radius: 9px; color: #fff !important; background: #151827; }
.hero {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(380px, 520px);
  gap: 52px;
  align-items: center;
  max-width: 1180px;
  margin: 0 auto;
  padding: 52px 24px 62px;
}
.eyebrow { margin: 0 0 12px; font: 600 11px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: .18em; color: #5b58e8; }
h1 { margin: 0; font-size: clamp(38px, 5.4vw, 68px); line-height: 1.02; letter-spacing: -.055em; font-weight: 750; }
h1 em { font-style: normal; color: #5b58e8; }
.lead { max-width: 560px; margin: 22px 0 28px; color: #5b6278; font-size: 15px; line-height: 1.8; }
.hero-actions { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; }
.download-button {
  display: inline-flex; align-items: center; gap: 9px; padding: 14px 20px; border-radius: 11px;
  color: #fff; background: linear-gradient(135deg, #151827, #2c3150); text-decoration: none;
  font-weight: 650; font-size: 14px; box-shadow: 0 14px 32px rgba(21,24,39,.18);
}
.download-button.is-mac { background: linear-gradient(135deg, #5b58e8, #25a5c4); }
.web-button { display: inline-flex; align-items: center; gap: 6px; padding: 13px 16px; color: #333a50; text-decoration: none; font-size: 14px; border: 1px solid rgba(21,24,39,.12); border-radius: 11px; background: rgba(255,255,255,.7); }
.meta { margin: 16px 0 0; color: #7b8298; font-size: 12px; }
.dot { margin: 0 6px; }
.hero-visual { position: relative; min-height: 380px; }
.orb { position: absolute; border-radius: 999px; filter: blur(2px); opacity: .8; }
.orb-a { inset: 12% 8% 24% 22%; background: linear-gradient(140deg, rgba(91,88,232,.34), rgba(37,165,196,.18)); }
.orb-b { width: 170px; height: 170px; right: 4%; bottom: 4%; background: rgba(79,184,122,.18); }
.window {
  position: relative; z-index: 2; margin: 24px 12px; border-radius: 16px; overflow: hidden;
  background: #fff; box-shadow: 0 30px 70px rgba(28,32,58,.18), 0 0 0 1px rgba(21,24,39,.06);
  transform: rotate(-1.2deg);
}
.window-bar { display: flex; gap: 7px; padding: 13px 14px; background: #f2f3f8; }
.window-bar span { width: 10px; height: 10px; border-radius: 999px; background: #d6d9e4; }
.window-body { display: grid; grid-template-columns: 58px 1fr; min-height: 270px; }
.mock-sidebar { display: flex; flex-direction: column; gap: 10px; padding: 16px 12px; background: #fbfbfe; border-right: 1px solid #eef0f6; }
.mock-sidebar i { height: 8px; border-radius: 4px; background: #e6e9f2; }
.mock-main { padding: 22px; }
.mock-title { width: 46%; height: 12px; border-radius: 5px; background: #252a45; }
.mock-row { width: 92%; height: 8px; margin-top: 14px; border-radius: 4px; background: #e9ebf3; }
.mock-row.short { width: 66%; }
.mock-card {
  display: flex; align-items: center; gap: 11px; margin-top: 22px; padding: 13px;
  border: 1px solid #e6e4ff; border-radius: 11px; background: #f7f6ff;
}
.mock-card b { display: block; font-size: 12px; }
.mock-card small { display: block; margin-top: 3px; color: #747b92; font-size: 10px; }
.pulse { width: 9px; height: 9px; border-radius: 999px; background: #5b58e8; box-shadow: 0 0 0 6px rgba(91,88,232,.14); }
.tray-chip {
  position: absolute; z-index: 3; right: 12px; top: 6px; display: flex; align-items: center; gap: 8px;
  max-width: calc(100% - 24px); padding: 9px 13px; border-radius: 999px; background: #151827; color: #fff; font-size: 11px;
  box-shadow: 0 12px 30px rgba(21,24,39,.22);
}
.tray-dot { width: 6px; height: 6px; border-radius: 999px; background: #4fb87a; }
.trust-strip {
  display: grid; grid-template-columns: repeat(3, 1fr); gap: 1px; max-width: 1180px; margin: 0 auto;
  padding: 0 24px 72px;
}
.trust-strip div { padding: 20px 22px; background: rgba(255,255,255,.66); border: 1px solid rgba(21,24,39,.07); }
.trust-strip div:first-child { border-radius: 14px 0 0 14px; }
.trust-strip div:last-child { border-radius: 0 14px 14px 0; }
.trust-strip b { display: block; font-size: 13px; }
.trust-strip span { display: block; margin-top: 6px; color: #747b92; font-size: 12px; }
.install, .verify, .platforms { max-width: 1180px; margin: 0 auto; padding: 0 24px 72px; }
.section-head { max-width: 680px; margin-bottom: 30px; }
.section-head h2, .verify h2 { margin: 0 0 10px; font-size: 30px; letter-spacing: -.03em; }
.section-head p:not(.eyebrow), .verify p { margin: 0; color: #677089; line-height: 1.8; font-size: 14px; }
.steps { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; margin: 0; padding: 0; list-style: none; }
.steps li { padding: 24px; border-radius: 16px; background: #fff; border: 1px solid rgba(21,24,39,.07); box-shadow: 0 12px 30px rgba(28,32,58,.04); }
.step-index { font: 600 11px/1 ui-monospace, monospace; color: #5b58e8; }
.steps h3 { margin: 14px 0 8px; font-size: 16px; }
.steps p { margin: 0; color: #6b7288; font-size: 13px; line-height: 1.75; }
code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.steps code { padding: 1px 4px; border-radius: 4px; background: #f2f3f8; font-size: 11px; }
.download-page {
  overflow-x: hidden;
  max-width: 100%;
  box-sizing: border-box;
}
.download-page section,
.download-page main,
.verify > div,
.sha-card {
  min-width: 0;
  box-sizing: border-box;
}
.download-page > main,
.verify > div,
.sha-card {
  max-width: 100%;
}
.nav,
.hero,
.trust-strip,
.install,
.verify,
.platforms,
footer {
  max-width: min(1180px, 100%);
  box-sizing: border-box;
}
.verify { display: grid; grid-template-columns: .9fr 1.1fr; gap: 36px; align-items: center; }
.verify-cmd-box {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 18px 0 0;
  padding: 10px 12px;
  border-radius: 10px;
  background: #151827;
  max-width: 100%;
  box-sizing: border-box;
}
.verify-cmd-box pre { margin: 0; padding: 0; flex: 1; min-width: 0; overflow-x: auto; background: transparent; color: #c9cdf7; font-size: 11px; }
.verify-cmd-box code { white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-all; }
.verify-cmd-copy {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 36px;
  border: 1px solid rgba(165, 180, 252, 0.35);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.08);
  color: #e0e7ff;
  font-size: 12px;
  padding: 6px 12px;
  cursor: pointer;
}
.sha-card { padding: 22px; border-radius: 16px; background: #fff; border: 1px solid rgba(21,24,39,.08); box-shadow: 0 18px 46px rgba(28,32,58,.07); }
.sha-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; font: 600 11px/1 ui-monospace, monospace; letter-spacing: .12em; color: #7b8298; }
.sha-head button { display: inline-flex; align-items: center; justify-content: center; gap: 5px; min-height: 36px; padding: 6px 10px; border: 0; border-radius: 8px; background: transparent; color: #5b58e8; font-size: 12px; cursor: pointer; }
.sha-card > code { display: block; max-width: 100%; overflow-wrap: anywhere; padding: 13px; border-radius: 9px; background: #f6f7fb; color: #2b3150; font-size: 11px; line-height: 1.7; word-break: break-all; box-sizing: border-box; }
.sha-meta { display: flex; flex-wrap: wrap; gap: 14px; margin-top: 14px; color: #858ca2; font-size: 11px; }
.platforms { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
.platform { display: flex; gap: 16px; padding: 24px; border-radius: 16px; background: rgba(255,255,255,.72); border: 1px solid rgba(21,24,39,.07); }
.platform .el-icon { font-size: 22px; color: #5b58e8; }
.platform h3 { margin: 0 0 6px; font-size: 15px; }
.platform p { margin: 0; color: #6b7288; font-size: 13px; line-height: 1.7; }
footer { display: flex; align-items: center; justify-content: space-between; max-width: 1180px; margin: 0 auto; padding: 24px; border-top: 1px solid rgba(21,24,39,.08); color: #858ca2; font-size: 12px; }
footer a { color: #5b58e8; text-decoration: none; }
@media (max-width: 900px) {
  .hero { grid-template-columns: 1fr; gap: 26px; padding-top: 26px; }
  .hero-visual { min-height: 300px; }
  .trust-strip, .steps, .verify, .platforms { grid-template-columns: 1fr; }
  .trust-strip div:first-child, .trust-strip div:last-child { border-radius: 14px; }
  .nav-links a:not(.nav-cta) { display: none; }
  .brand,
  .nav-cta,
  footer a {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
  }
  .sha-head button,
  .install .quarantine-cmd button,
  .verify-cmd-copy {
    min-height: 44px;
    min-width: 60px;
    padding: 8px 14px;
  }
}
.quarantine-cmd {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  margin-top: 8px; padding: 6px 8px; border-radius: 8px; background: #f2f3f8;
}
.quarantine-cmd code { font-size: 10.5px; background: transparent; padding: 0; overflow-wrap: anywhere; }
.quarantine-cmd button {
  flex: none; display: inline-flex; align-items: center; justify-content: center; min-height: 36px; border: 1px solid rgba(91, 88, 232, .24); border-radius: 6px;
  background: #fff; color: #5b58e8; font-size: 12px; padding: 6px 12px; cursor: pointer;
}
</style>

<style lang="scss">
html.dark .download-page {
  color: var(--color-text-primary);
  background: radial-gradient(900px 520px at 85% -10%, rgba(91, 88, 232, 0.16), transparent 60%), #0f1219;
}
html.dark .download-page :is(.nav-links a:hover, h1, h2, h3, .trust-strip b, .mock-card b) { color: var(--color-text-primary); }
html.dark .download-page :is(.window, .steps li, .sha-card, .platform, .trust-strip div, .web-button) {
  background: var(--color-bg-card); border-color: var(--color-border-light); color: var(--color-text-primary);
}
html.dark .download-page :is(.window-bar, .mock-sidebar, .mock-card, .steps code, .sha-card > code, .quarantine-cmd) {
  background: var(--gray-100); border-color: var(--color-border-light); color: var(--color-text-regular);
}
html.dark .download-page .quarantine-cmd button { background: var(--color-bg-card); border-color: var(--color-border-base); color: var(--el-color-primary); }
html.dark .download-page :is(.lead, .section-head p:not(.eyebrow), .verify p, .steps p, .platform p, .meta) { color: var(--color-text-secondary); }
</style>
