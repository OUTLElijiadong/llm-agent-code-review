<template>
  <div class="monaco-diff-wrapper" :style="{ height }">
    <div v-if="!fallback" ref="diffContainer" class="monaco-diff-surface" />
    <div v-else class="diff-fallback">
      <div class="diff-pane">
        <div class="diff-pane-head">{{ originalLabel }}</div>
        <pre class="diff-code">{{ original }}</pre>
      </div>
      <div class="diff-pane">
        <div class="diff-pane-head">{{ modifiedLabel }}</div>
        <pre class="diff-code">{{ modified }}</pre>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type * as Monaco from 'monaco-editor'
import { ensurePrismMonacoThemes, PRISM_DARK_THEME, PRISM_LIGHT_THEME } from './prismMonacoTheme'
import { useTheme } from '@/composables/useTheme'

const props = withDefaults(defineProps<{
  original: string
  modified: string
  language?: string
  height?: string
  originalLabel?: string
  modifiedLabel?: string
}>(), {
  language: 'plaintext',
  height: '440px',
  originalLabel: '历史版本',
  modifiedLabel: '当前内容',
})

const diffContainer = ref<HTMLElement | null>(null)
const fallback = ref(false)
const { resolvedTheme } = useTheme()
let monacoRef: typeof Monaco | null = null
let diffEditor: Monaco.editor.IStandaloneDiffEditor | null = null
let origModel: Monaco.editor.ITextModel | null = null
let modModel: Monaco.editor.ITextModel | null = null
let disposed = false

function activeTheme() {
  return resolvedTheme.value === 'dark' ? PRISM_DARK_THEME : PRISM_LIGHT_THEME
}

async function mountDiff() {
  if (!diffContainer.value) return
  try {
    const monaco = await import('monaco-editor')
    if (disposed || !diffContainer.value) return
    monacoRef = monaco
    ensurePrismMonacoThemes(monaco)
    diffEditor = monaco.editor.createDiffEditor(diffContainer.value, {
      readOnly: true,
      automaticLayout: true,
      renderSideBySide: true,
      enableSplitViewResizing: true,
      scrollBeyondLastLine: false,
      fontFamily: '"JetBrains Mono", "SF Mono", Consolas, Menlo, monospace',
      fontSize: 13,
      lineHeight: 22,
      theme: activeTheme(),
    })
    origModel = monaco.editor.createModel(props.original, props.language)
    modModel = monaco.editor.createModel(props.modified, props.language)
    diffEditor.setModel({ original: origModel, modified: modModel })
  } catch {
    fallback.value = true
  }
}

watch([() => props.original, () => props.modified], ([orig, mod]) => {
  if (origModel && origModel.getValue() !== orig) origModel.setValue(orig)
  if (modModel && modModel.getValue() !== mod) modModel.setValue(mod)
})

watch(() => props.language, (lang) => {
  if (origModel && monacoRef) monacoRef.editor.setModelLanguage(origModel, lang)
  if (modModel && monacoRef) monacoRef.editor.setModelLanguage(modModel, lang)
})

watch(resolvedTheme, () => {
  if (diffEditor && monacoRef) monacoRef.editor.setTheme(activeTheme())
})

onMounted(() => { void mountDiff() })
onBeforeUnmount(() => {
  disposed = true
  diffEditor?.dispose()
  origModel?.dispose()
  modModel?.dispose()
  diffEditor = null
  origModel = null
  modModel = null
})
</script>

<style scoped lang="scss">
.monaco-diff-wrapper {
  width: 100%;
  border: 1px solid var(--el-border-color-light);
  border-radius: 8px;
  overflow: hidden;
  background: var(--el-bg-color);
}
.monaco-diff-surface { width: 100%; height: 100%; }
.diff-fallback {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  height: 100%;
  overflow: auto;
}
.diff-pane { border-right: 1px solid var(--el-border-color-light); display: flex; flex-direction: column; min-width: 0; }
.diff-pane:last-child { border-right: 0; }
.diff-pane-head {
  padding: 6px 12px;
  font-size: 12px;
  font-weight: 600;
  color: var(--el-text-color-secondary);
  background: var(--el-fill-color-light);
  border-bottom: 1px solid var(--el-border-color-light);
}
.diff-code {
  margin: 0;
  padding: 12px;
  font-family: var(--font-mono);
  font-size: 12.5px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-all;
}
</style>
