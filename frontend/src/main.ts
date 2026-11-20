import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import router from './router'
// 浏览器默认样式基线：必须最先引入，业务样式才能覆盖
import './styles/reset.css'
import './assets/client.css'

const app = createApp(App)
app.use(createPinia())
app.use(router)
app.mount('#app')
