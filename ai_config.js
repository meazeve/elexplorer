import * as Auth from './auth.js';

export function getAiConfig() {
  return Auth.storage().get('llm', null) || { endpoint: '', model: '' };
}

export function chatEndpoint(value = getAiConfig().endpoint) {
  const input = (value || '').trim();
  if (!input) return '/llm/chat';
  const url = new URL(input, window.location.href);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('请输入不含账号密码的 HTTP 或 HTTPS 地址');
  }
  if (url.pathname === '/' || url.pathname.endsWith('/')) {
    url.pathname = url.pathname.replace(/\/$/, '') + '/llm/chat';
  }
  return input.startsWith('/') ? url.pathname + url.search : url.href;
}

export function serviceEndpoint(path, value = getAiConfig().endpoint) {
  const url = new URL(chatEndpoint(value), window.location.href);
  const prefix = url.pathname.endsWith('/llm/chat') ? url.pathname.slice(0, -9) : '';
  url.pathname = prefix + path;
  url.search = '';
  url.hash = '';
  return url.origin === window.location.origin ? url.pathname : url.href;
}
