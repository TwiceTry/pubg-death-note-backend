/// <reference types="@dcloudio/types" />

declare module '*.vue' {
  import type { DefineComponent } from 'vue';
  const component: DefineComponent<{}, {}, any>;
  export default component;
}

interface ImportMetaEnv {
  /** 后端基地址（小程序必填，H5 不填则用 location.origin） */
  readonly VITE_API_BASE?: string;
  /** 通路模式：http | cloud | http-then-cloud | cloud-then-http */
  readonly VITE_TRANSPORT?: string;
  /** 云函数名，默认 api-proxy */
  readonly VITE_CLOUD_FUNCTION?: string;
  /** 云开发环境 id（小程序云函数需要） */
  readonly VITE_CLOUD_ENV?: string;
  /** 默认时区，默认 Asia/Shanghai */
  readonly VITE_DEFAULT_TZ?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

/** uni-app 编译期注入的平台标识（h5 / mp-toutiao / mp-weixin …） */
declare const process: {
  env: {
    UNI_PLATFORM: string;
    NODE_ENV: string;
  };
};

/** 抖音小程序全局对象（只有 MP-TOUTIAO 编译产物里存在） */
declare const tt: any;
/** 微信小程序全局对象 */
declare const wx: any;
