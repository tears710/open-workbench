/* ============================================================
 * 工作台问答 ask.html —— 七类范围检索 + 本机 AI 归纳 + 引用回跳
 * 交互与渲染在 assets/components/ask.js（同一组件亦用于桌宠浮层），本页只负责挂载。
 * ?assistant=pet 进入小橙模式（人设 / 记忆 / 已启用技能，回答只在本机生成）。
 * ============================================================ */
(function () {
  'use strict';
  const S = window.SA;
  if (!S) return;

  function petChrome() {
    document.title = '小橙 · 个人助手';
    const h2 = document.getElementById('title');
    if (h2) h2.textContent = '小橙';
    const lead = document.querySelector('.wrap .lead b');
    if (lead) lead.textContent = '小橙';
    const tip = document.getElementById('tip-ask-lead');
    if (tip) {
      tip.textContent = '小橙是你的本地个人助手：回答会参考你为它单独维护的人设、分层记忆与已启用的工作台技能，'
        + '全程只由本机 QoderCLI 生成，不回落云端。对话摘要会写进当天记忆（可在「小橙设置」中关闭）；'
        + '人设与技能调整只生成待批提案，必须由你确认后才生效。附件只暂存本机 24 小时。'
        + '勾选「知识库」时查询词会发送到已配置来源（钉钉 / 百炼为云通道）。';
    }
  }

  function start() {
    const root = document.getElementById('askRoot');
    if (!root) return;
    if (!S.ask) {
      root.innerHTML = '<div class="card pad">问答组件未加载：assets/components/ask.js 加载失败。</div>';
      return;
    }
    const params = new URLSearchParams(location.search);
    const pet = params.get('assistant') === 'pet';
    if (pet) petChrome();
    S.ask.mount(root, { mode: 'page', profile: pet ? 'pet' : 'generic' });
    const q = params.get('q');
    const input = root.querySelector('[data-el="input"]');
    if (q && input && !input.value) {
      input.value = q.slice(0, 1000);
      input.dispatchEvent(new Event('input'));
    }
  }

  S.boot(start);
})();
