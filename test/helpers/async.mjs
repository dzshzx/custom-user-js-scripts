// 将 resolve/reject 暴露出来的 Promise，供测试手动控制异步完成时机。
export function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// 让挂起的定时器与微任务执行；ms > 0 时等待对应毫秒数。
export const flush = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
