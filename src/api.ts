import { isTauriRuntime, tauriApi, type CleanerApi } from './api/tauri';

export { isTauriRuntime, type CleanerApi };

let devMockPromise: Promise<CleanerApi> | null = null;

function getDevMock(): Promise<CleanerApi> {
  if (!devMockPromise) {
    devMockPromise = import('./api/mock').then((m) => m.mockApi);
  }
  return devMockPromise;
}

// 正式生产包（import.meta.env.DEV === false）中 Vite 会彻底裁剪掉 devMock 分支，实现零演示数据打包体积
export const api: CleanerApi =
  import.meta.env.DEV && !isTauriRuntime()
    ? (new Proxy(tauriApi, {
        get(_target, prop: keyof CleanerApi) {
          return (...args: unknown[]) =>
            getDevMock().then((m) => (m[prop] as (...a: unknown[]) => unknown)(...args));
        },
      }) as CleanerApi)
    : tauriApi;
