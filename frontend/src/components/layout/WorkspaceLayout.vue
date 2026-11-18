<script setup lang="ts">
import { computed, defineAsyncComponent } from 'vue'
import { useRoute } from 'vue-router'
import { useUserStore } from '@/stores/user'
import { isAdminSharedRoute } from '@/utils/adminSharedLayout'

const AppLayout = defineAsyncComponent(() => import('./AppLayout.vue'))
const AdminLayout = defineAsyncComponent(() => import('@/components/admin/AdminLayout.vue'))
const route = useRoute()
const user = useUserStore()
const useAdminLayout = computed(() => user.isAdmin() && isAdminSharedRoute(route.path))
</script>

<template>
  <AdminLayout v-if="useAdminLayout" />
  <AppLayout v-else />
</template>
