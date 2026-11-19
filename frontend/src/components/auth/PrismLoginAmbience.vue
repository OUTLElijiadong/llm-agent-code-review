<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue"

interface ParticleSpec {
  id: number
  top: string
  left: string
  length: string
  thickness: string
  angle: string
  color: string
  opacity: number
  duration: string
  delay: string
  depth: number
}

const preferredMotionQuery = "(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)"

const ambienceRef = ref<HTMLDivElement>()
const isBackgrounded = ref(false)
const canAnimate = ref(false)

/**
 * 24 颗外围渐散短粒子（避开中央 32%~68% 表单安全区）
 * 采用低饱和棱镜光谱色，从中心向外围渐散排布
 */
const particles: ParticleSpec[] = [
  // 左上象限
  { id: 1, top: "12%", left: "10%", length: "14px", thickness: "2.5px", angle: "-36deg", color: "var(--dim-style, #6B7CFF)", opacity: 0.48, duration: "7.4s", delay: "-1.1s", depth: 0.9 },
  { id: 2, top: "18%", left: "22%", length: "11px", thickness: "2px", angle: "-28deg", color: "var(--brand-400, #6F69EE)", opacity: 0.56, duration: "6.8s", delay: "-3.4s", depth: 1.1 },
  { id: 3, top: "27%", left: "14%", length: "16px", thickness: "2.5px", angle: "-42deg", color: "var(--dim-naming, #4B9BFF)", opacity: 0.44, duration: "8.2s", delay: "-2.2s", depth: 0.8 },
  { id: 4, top: "8%", left: "28%", length: "10px", thickness: "2px", angle: "-18deg", color: "var(--dim-security, #B85AC4)", opacity: 0.38, duration: "9.0s", delay: "-5.0s", depth: 0.7 },
  { id: 5, top: "34%", left: "24%", length: "9px", thickness: "2px", angle: "-32deg", color: "var(--brand-500, #5B58E8)", opacity: 0.52, duration: "7.1s", delay: "-4.1s", depth: 1.2 },
  { id: 6, top: "22%", left: "6%", length: "12px", thickness: "2px", angle: "-48deg", color: "var(--dim-comment, #2BBFB9)", opacity: 0.34, duration: "8.6s", delay: "-6.3s", depth: 0.6 },

  // 右上象限
  { id: 7, top: "11%", left: "74%", length: "12px", thickness: "2px", angle: "24deg", color: "var(--dim-naming, #4B9BFF)", opacity: 0.46, duration: "7.8s", delay: "-2.7s", depth: 0.85 },
  { id: 8, top: "19%", left: "86%", length: "15px", thickness: "2.5px", angle: "38deg", color: "var(--dim-comment, #2BBFB9)", opacity: 0.42, duration: "8.4s", delay: "-1.5s", depth: 0.75 },
  { id: 9, top: "26%", left: "77%", length: "10px", thickness: "2px", angle: "30deg", color: "var(--brand-400, #6F69EE)", opacity: 0.54, duration: "6.9s", delay: "-4.8s", depth: 1.15 },
  { id: 10, top: "14%", left: "92%", length: "11px", thickness: "2px", angle: "45deg", color: "var(--dim-maintain, #4FB87A)", opacity: 0.32, duration: "9.2s", delay: "-3.9s", depth: 0.6 },
  { id: 11, top: "35%", left: "83%", length: "13px", thickness: "2.5px", angle: "22deg", color: "var(--dim-style, #6B7CFF)", opacity: 0.48, duration: "7.5s", delay: "-5.6s", depth: 0.95 },
  { id: 12, top: "31%", left: "93%", length: "9px", thickness: "2px", angle: "34deg", color: "var(--dim-perf, #D4A53A)", opacity: 0.35, duration: "8.8s", delay: "-0.8s", depth: 0.65 },

  // 左下象限
  { id: 13, top: "64%", left: "18%", length: "12px", thickness: "2px", angle: "32deg", color: "var(--dim-security, #B85AC4)", opacity: 0.46, duration: "7.6s", delay: "-2.9s", depth: 1.05 },
  { id: 14, top: "73%", left: "11%", length: "15px", thickness: "2.5px", angle: "40deg", color: "var(--brand-500, #5B58E8)", opacity: 0.42, duration: "8.3s", delay: "-6.1s", depth: 0.8 },
  { id: 15, top: "82%", left: "24%", length: "10px", thickness: "2px", angle: "25deg", color: "var(--dim-bug, #E25C73)", opacity: 0.38, duration: "7.2s", delay: "-1.7s", depth: 0.9 },
  { id: 16, top: "54%", left: "9%", length: "13px", thickness: "2px", angle: "16deg", color: "var(--dim-style, #6B7CFF)", opacity: 0.40, duration: "8.7s", delay: "-4.4s", depth: 0.7 },
  { id: 17, top: "89%", left: "14%", length: "11px", thickness: "2px", angle: "36deg", color: "var(--dim-except, #E08648)", opacity: 0.33, duration: "9.4s", delay: "-3.2s", depth: 0.6 },
  { id: 18, top: "68%", left: "26%", length: "9px", thickness: "2px", angle: "20deg", color: "var(--brand-300, #8E88F5)", opacity: 0.50, duration: "6.7s", delay: "-5.3s", depth: 1.2 },

  // 右下象限
  { id: 19, top: "62%", left: "78%", length: "11px", thickness: "2px", angle: "-28deg", color: "var(--brand-500, #5B58E8)", opacity: 0.52, duration: "7.0s", delay: "-1.9s", depth: 1.1 },
  { id: 20, top: "71%", left: "87%", length: "14px", thickness: "2.5px", angle: "-38deg", color: "var(--dim-comment, #2BBFB9)", opacity: 0.44, duration: "8.1s", delay: "-4.6s", depth: 0.85 },
  { id: 21, top: "81%", left: "75%", length: "12px", thickness: "2px", angle: "-22deg", color: "var(--dim-perf, #D4A53A)", opacity: 0.40, duration: "7.9s", delay: "-6.8s", depth: 0.95 },
  { id: 22, top: "53%", left: "89%", length: "10px", thickness: "2px", angle: "-15deg", color: "var(--dim-maintain, #4FB87A)", opacity: 0.36, duration: "8.5s", delay: "-2.4s", depth: 0.75 },
  { id: 23, top: "87%", left: "86%", length: "13px", thickness: "2px", angle: "-44deg", color: "var(--dim-security, #B85AC4)", opacity: 0.34, duration: "9.1s", delay: "-5.8s", depth: 0.65 },
  { id: 24, top: "76%", left: "69%", length: "9px", thickness: "2px", angle: "-26deg", color: "var(--dim-naming, #4B9BFF)", opacity: 0.48, duration: "7.3s", delay: "-3.6s", depth: 1.0 },
]

let mediaQueryList: MediaQueryList | null = null

function syncMotionCapability(): void {
  canAnimate.value = Boolean(window.matchMedia?.(preferredMotionQuery).matches) && !isBackgrounded.value
  if (!canAnimate.value) {
    resetPointer()
  }
}

function handleVisibilityChange(): void {
  isBackgrounded.value = typeof document !== "undefined" && document.visibilityState === "hidden"
  syncMotionCapability()
}

function followPointer(event: PointerEvent): void {
  const layer = ambienceRef.value
  if (!layer || event.pointerType !== "mouse" || isBackgrounded.value) return
  if (!window.matchMedia?.(preferredMotionQuery).matches) return
  const area = (event.currentTarget as HTMLElement | null) ?? layer.parentElement
  if (!area) return
  const bounds = area.getBoundingClientRect()
  if (!bounds.width || !bounds.height) return
  const offsetX = ((event.clientX - bounds.left) / bounds.width) * 100 - 50
  const offsetY = ((event.clientY - bounds.top) / bounds.height) * 100 - 50
  layer.style.setProperty("--login-light-x", `${offsetX}px`)
  layer.style.setProperty("--login-light-y", `${offsetY}px`)
}

function resetPointer(): void {
  ambienceRef.value?.style.removeProperty("--login-light-x")
  ambienceRef.value?.style.removeProperty("--login-light-y")
}

onMounted(() => {
  if (typeof window !== "undefined" && window.matchMedia) {
    mediaQueryList = window.matchMedia(preferredMotionQuery)
    mediaQueryList.addEventListener?.("change", syncMotionCapability)
  }
  if (typeof document !== "undefined") {
    isBackgrounded.value = document.visibilityState === "hidden"
    document.addEventListener("visibilitychange", handleVisibilityChange)
  }
  syncMotionCapability()
})

onBeforeUnmount(() => {
  mediaQueryList?.removeEventListener?.("change", syncMotionCapability)
  if (typeof document !== "undefined") {
    document.removeEventListener("visibilitychange", handleVisibilityChange)
  }
})

defineExpose({
  followPointer,
  resetPointer,
})
</script>

<template>
  <div
    ref="ambienceRef"
    class="login-ambience"
    :class="{ 'is-paused': isBackgrounded }"
    aria-hidden="true"
  >
    <span class="login-ambience-glow"></span>
    <div class="login-particles">
      <i
        v-for="item in particles"
        :key="item.id"
        class="login-particle"
        :style="{
          '--p-top': item.top,
          '--p-left': item.left,
          '--p-len': item.length,
          '--p-thick': item.thickness,
          '--p-angle': item.angle,
          '--p-color': item.color,
          '--p-opacity': String(item.opacity),
          '--p-dur': item.duration,
          '--p-delay': item.delay,
          '--p-depth': String(item.depth),
        }"
      ></i>
    </div>
  </div>
</template>

<style scoped lang="scss">
.login-ambience {
  position: absolute;
  inset: 0;
  z-index: -1;
  overflow: hidden;
  pointer-events: none;
  /* 中央表单安全区柔化遮罩：保证中心留白纯净，粒子只在外围渐散浮现 */
  mask-image: radial-gradient(
    ellipse 280px 240px at 50% 50%,
    rgba(0, 0, 0, 0.08) 0%,
    rgba(0, 0, 0, 0.45) 58%,
    #000 88%
  );
  -webkit-mask-image: radial-gradient(
    ellipse 280px 240px at 50% 50%,
    rgba(0, 0, 0, 0.08) 0%,
    rgba(0, 0, 0, 0.45) 58%,
    #000 88%
  );
}

.login-ambience > span {
  position: absolute;
  inset: -80px;
  pointer-events: none;
  background:
    radial-gradient(ellipse 38% 34% at 24% 28%, color-mix(in srgb, var(--brand-500, #5b58e8) 11%, transparent), transparent 72%),
    radial-gradient(ellipse 36% 32% at 76% 70%, color-mix(in srgb, var(--dim-comment, #2bbfb9) 10%, transparent), transparent 70%),
    radial-gradient(ellipse 30% 28% at 74% 26%, color-mix(in srgb, var(--dim-security, #b85ac4) 8%, transparent), transparent 68%);
}

.login-particles {
  display: none;
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.login-particle {
  position: absolute;
  top: var(--p-top);
  left: var(--p-left);
  width: var(--p-len, 12px);
  height: var(--p-thick, 2px);
  border-radius: 999px;
  background: linear-gradient(
    90deg,
    transparent 0%,
    color-mix(in srgb, var(--p-color, var(--brand-500, #5b58e8)) 68%, transparent) 52%,
    color-mix(in srgb, var(--p-color, var(--brand-500, #5b58e8)) 22%, transparent) 100%
  );
  opacity: var(--p-opacity, 0.44);
  rotate: var(--p-angle, -24deg);
  pointer-events: none;
}

@media (hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference) {
  .login-ambience > span {
    translate: var(--login-light-x, 0px) var(--login-light-y, 0px);
    transition: translate 620ms cubic-bezier(0.2, 0.65, 0.3, 1);
    animation: breathe-login-light 10s ease-in-out infinite;
  }

  .login-particles {
    display: block;
    translate: calc(var(--login-light-x, 0px) * 0.42) calc(var(--login-light-y, 0px) * 0.42);
    transition: translate 780ms cubic-bezier(0.2, 0.65, 0.3, 1);
  }

  .login-particle {
    animation: float-login-particle var(--p-dur, 7.6s) ease-in-out infinite;
    animation-delay: var(--p-delay, 0s);
  }
}

.login-ambience.is-paused > span,
.login-ambience.is-paused .login-particle {
  animation-play-state: paused !important;
  transition: none !important;
}

@media (max-width: 768px), (hover: none), (pointer: coarse), (prefers-reduced-motion: reduce) {
  .login-ambience > span {
    animation: none !important;
    translate: none !important;
    transition: none !important;
  }

  .login-particles {
    display: none !important;
  }

  .login-particle {
    animation: none !important;
  }
}

@keyframes breathe-login-light {
  0%, 100% {
    transform: scale(0.98);
    opacity: 0.64;
  }
  50% {
    transform: scale(1.06);
    opacity: 0.96;
  }
}

@keyframes float-login-particle {
  0%, 100% {
    transform: translate3d(0, 3px, 0) scale(0.96);
    opacity: calc(var(--p-opacity, 0.44) * 0.65);
  }
  50% {
    transform: translate3d(4px, -7px, 0) scale(1.04);
    opacity: var(--p-opacity, 0.44);
  }
}
</style>
