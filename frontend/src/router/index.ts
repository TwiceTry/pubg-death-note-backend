import { createRouter, createWebHistory } from 'vue-router'

const router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      path: '/',
      redirect: '/n/',
    },
    {
      path: '/n/:nickname?',
      name: 'client',
      component: () => import('@/views/client/ClientLayout.vue'),
      children: [
        {
          path: '',
          name: 'deathnote',
          component: () => import('@/views/client/DeathNoteView.vue'),
        },
        {
          path: 'victim',
          name: 'victim',
          component: () => import('@/views/client/VictimQueryView.vue'),
        },
        {
          path: 'sniping',
          name: 'sniping',
          component: () => import('@/views/client/SnipingView.vue'),
        },
        {
          path: 'sniping/:suspect',
          name: 'sniping-suspect',
          component: () => import('@/views/client/SnipingSuspectView.vue'),
        },
      ],
    },
    {
      path: '/admin',
      name: 'admin',
      component: () => import('@/views/admin/AdminLayout.vue'),
      children: [
        {
          path: '',
          redirect: '/admin/tasks',
        },
        {
          path: 'tasks',
          name: 'admin-tasks',
          component: () => import('@/views/admin/TaskListView.vue'),
        },
        {
          path: 'sync',
          name: 'admin-sync',
          component: () => import('@/views/admin/DataSyncView.vue'),
        },
        {
          path: 'deathnote',
          name: 'admin-deathnote',
          component: () => import('@/views/admin/DeathNoteManageView.vue'),
        },
      ],
    },
  ],
})

export default router
