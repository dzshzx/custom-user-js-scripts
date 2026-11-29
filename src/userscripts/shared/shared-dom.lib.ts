// 各用户脚本挂载路径共用的轻量 DOM 辅助函数。

// 每个文档仅安装一次 <style> 节点。相同 id 再次调用时直接忽略，
// 并返回空操作移除函数，确保只有首个安装方持有该节点。
function ensureStyle(
  documentObject: Document,
  id: string,
  cssText: string,
  parent: Element = documentObject.head ?? documentObject.documentElement,
): () => void {
  if (documentObject.getElementById(id)) return () => {};
  const style = documentObject.createElement('style');
  style.id = id;
  style.textContent = cssText;
  parent.append(style);
  return () => style.remove();
}

export { ensureStyle };
