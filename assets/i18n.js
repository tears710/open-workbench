/* Open Workbench · 界面语言词典（壳与导航）
 *
 * 仅覆盖「壳」：产品域名、页面标题、导航与命令面板的少量标签。
 * 页面正文仍是中文，属路线图「多语言（en-US）」的第一步；缺词一律回落中文原文，
 * 因此新增页面/域名不需要同步改词典，只在需要英文时补 key。
 * 浏览器内经 <script> 暴露为 window.OW_I18N；Node 测试可直接 require 读取。
 */
(function (root) {
  'use strict';
  var DICT = {
    locales: ['zh-CN', 'en-US'],
    'en-US': {
      modules: {
        cockpit: 'Cockpit',
        customer: 'Customer Operations',
        comm: 'Communication',
        work: 'Reporting & Review',
        knowledge: 'Knowledge',
        goal: 'Goals & Strategy',
        agent: 'Digital Workforce',
        system: 'System'
      },
      pages: {
        index: 'Cockpit',
        todo: 'To-dos',
        lifecycle: 'Customer Lifecycle',
        presales: 'Presales Studio',
        leads: 'Lead Radar',
        ainews: 'AI Signals',
        msgcenter: 'Message Hub',
        dingtalk: 'DingTalk',
        wechat: 'WeChat',
        'reply-workflow': 'Reply Workflow',
        workflow: 'Workflow Blueprint',
        report: 'Reports',
        team: 'Team',
        ask: 'Workbench Q&A',
        kb: 'Knowledge Base',
        ontology: 'Ontology',
        cases: 'Case Library',
        industry: 'AI × Industrial Software',
        qwc: 'Qwen Office',
        intel: 'Case Index',
        pet: 'Xiaocheng',
        okr: 'OKRs',
        strategy: 'Strategy',
        learn: 'Learning',
        dispatch: 'Agent Dispatch',
        agents: 'Digital Workforce',
        agentloop: 'AgentLoop',
        env: 'Environments',
        datasource: 'Data Sources',
        arch: 'Data Flow',
        health: 'System Health',
        logs: 'Audit Logs',
        setup: 'Setup Guide',
        profile: 'Profile',
        settings: 'Settings',
        access: 'Access & Devices'
      },
      ui: {
        workGroups: 'Work domains',
        ungrouped: 'Uncategorized',
        inDomain: 'in-domain navigation',
        shelf: 'library switch',
        palette: 'Search pages, customers, entries, repos'
      }
    }
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = DICT;
  else root.OW_I18N = DICT;
})(typeof window !== 'undefined' ? window : globalThis);
