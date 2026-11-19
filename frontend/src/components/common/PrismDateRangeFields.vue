<script setup lang="ts">
const start = defineModel<string>('start', { required: true })
const end = defineModel<string>('end', { required: true })
</script>

<template>
  <fieldset class="date-range-fields">
    <legend>日期范围</legend>
    <label>
      <span>开始日期</span>
      <input v-model="start" type="date" aria-label="开始日期" :max="end || undefined" />
    </label>
    <label>
      <span>结束日期</span>
      <input v-model="end" type="date" aria-label="结束日期" :min="start || undefined" />
    </label>
  </fieldset>
</template>

<style scoped>
.date-range-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px 12px;
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}

legend {
  margin-bottom: 6px;
  padding: 0;
  font-weight: 500;
}

label {
  display: grid;
  gap: 4px;
  min-width: 0;
  color: var(--el-text-color-secondary);
}

input {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  min-height: 40px;
  padding: 6px 8px;
  border: 1px solid var(--el-border-color);
  border-radius: 6px;
  background: var(--el-fill-color-blank);
  color: var(--el-text-color-primary);
  font: inherit;
}

input:focus-visible {
  outline: 2px solid var(--el-color-primary);
  outline-offset: 2px;
}

@media (max-width: 420px) {
  .date-range-fields { grid-template-columns: minmax(0, 1fr); }
}
</style>
