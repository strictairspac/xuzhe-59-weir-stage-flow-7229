<script setup lang="ts">
import { ref } from 'vue'
import type { Role } from './core/types'
import { meta, roles, navItems } from './core/workspace'
import { useWorkspace, workspace } from './store'

const app = useWorkspace()
const error = ref('')
function updateRole(event: Event) {
  error.value = workspace.role((event.target as HTMLSelectElement).value as Role)
}
</script>

<template>
  <div class="shell">
    <header class="masthead">
      <RouterLink class="brand" to="/"><span class="brand-mark" aria-hidden="true">{{ meta.brand.slice(0, 1) }}</span>{{ meta.brand }}</RouterLink>
      <nav aria-label="业务模块"><RouterLink v-for="item in navItems" :key="item.path" :to="item.path" :data-testid="item.testid">{{ item.label }}</RouterLink></nav>
      <label class="switch-role">演示身份<select :value="app.state.role" @change="updateRole">
        <option v-for="item in roles" :key="item.value" :value="item.value">{{ item.label }}</option>
      </select></label>
    </header>
    <p v-if="error" class="feedback" role="alert">{{ error }}</p>
    <RouterView />
  </div>
</template>
