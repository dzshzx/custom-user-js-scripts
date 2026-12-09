export const REQUIRED_METADATA_FIELDS = ['@name', '@namespace', '@version', '@description', '@match'];

export function extractMetadataBlockText(content) {
  const match = content.match(/\/\/ ==UserScript==\n[\s\S]*?\/\/ ==\/UserScript==/);
  return match ? match[0] : null;
}

export function parseMetadataBlock(content) {
  const match = content.match(/\/\/ ==UserScript==\n([\s\S]*?)\/\/ ==\/UserScript==/);
  if (!match) return null;

  const metadata = new Map();
  for (const line of match[1].split('\n')) {
    const fieldMatch = line.match(/^\s*\/\/\s+(@\S+)(?:\s+(.*))?$/);
    if (!fieldMatch) continue;

    const field = fieldMatch[1];
    const value = (fieldMatch[2] || '').trim();
    const values = metadata.get(field) || [];
    values.push(value);
    metadata.set(field, values);
  }

  return metadata;
}

export function firstMetadataValue(metadata, field) {
  return metadata.get(field)?.[0] || '';
}

// 构建阶段（入口文件）与检查阶段（每个元信息文件及生成的对应产物）共用同一套元信息规则，
// 确保两阶段拒绝相同的错误。
export function missingRequiredFields(metadata) {
  return REQUIRED_METADATA_FIELDS.filter((field) => !metadata.has(field)).map((field) => `missing ${field}`);
}

// expectedPath 为安装 URL 必须提供的仓库路径，例如 dist/<id>.user.js。
export function installUrlIssues(metadata, expectedPath) {
  const download = firstMetadataValue(metadata, '@downloadURL');
  const update = firstMetadataValue(metadata, '@updateURL');
  if (!download || !update) {
    return [`missing @downloadURL/@updateURL (must point both at their own raw path, ending with /${expectedPath})`];
  }
  const issues = [];
  if (download !== update) issues.push('@downloadURL and @updateURL differ');
  // 脚本管理器按这个地址检查更新：只认 master 分支上该脚本自己的 raw 路径，快进推送 master 即对外发布。
  const masterRaw = /^https:\/\/raw\.githubusercontent\.com\/[^/]+\/[^/]+\/master\//;
  if (!masterRaw.test(download) || !download.endsWith(`/master/${expectedPath}`)) {
    issues.push(`@downloadURL must be https://raw.githubusercontent.com/<owner>/<repo>/master/${expectedPath}`);
  }
  return issues;
}

export function installIdentity(metadata) {
  const namespace = firstMetadataValue(metadata, '@namespace');
  const name = firstMetadataValue(metadata, '@name');
  return namespace && name ? `${namespace} :: ${name}` : '';
}
