import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import router from './router'
import { useTermsStore } from './stores/terms'
import { getAdminToken } from './api/admin'
// 浏览器默认样式基线：必须最先引入，业务样式才能覆盖
import './styles/reset.css'
import './assets/client.css'

const app = createApp(App)
app.use(createPinia())
app.use(router)

/**
 * 领域术语表（任务名 / 环节名 / 档位名 / 任务状态）在挂载前先拉一次。
 *
 * 不等它也能渲染（store 里内置了兜底文案），这里 `void` 掉就是「不阻塞首屏」：
 * 拉到后用版本号判断要不要覆盖，界面自己会重渲染。
 */
{
  // 没有 Token 时不发请求（UX-01：未配置 Token 时会白打一次 401）
  if (getAdminToken()) {
    const terms = useTermsStore()
    void terms.load()
  }
}

app.mount('#app')
