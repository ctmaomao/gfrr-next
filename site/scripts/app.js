// 首页入口：读每日生成的静态数据文件，渲染各块。页面不直接访问任何外部数据源。
import { renderOfr } from './ofr-view.js';

async function load(path) {
  const response = await fetch(path, { cache: 'no-cache', signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw new Error(`读取失败 ${response.status}`);
  return response.json();
}

async function main() {
  let radarData = null;
  try {
    radarData = await load('data/radar-data.json');
  } catch (error) {
    console.error('读取首页数据失败', error);
    document.body.classList.replace('data-loading', 'data-failed');
    return;
  }
  renderOfr(radarData);
  document.body.classList.remove('data-loading');
  let timer = null;
  window.addEventListener('resize', () => {
    clearTimeout(timer);
    timer = setTimeout(() => renderOfr(radarData), 150);
  });
}

main();
