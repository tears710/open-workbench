// Open Workbench · 我的学习（人工维护）
// 对应 FY27 OKR KR2「读书 3 本」：AI Agent 架构 / 工业软件·数字孪生 / 技术管理。
// 阅读节点为工作台按方向整理的阅读路径，不是原书目录；书目可按需要直接替换。
// file 指向本机随包 PDF（assets/books/，不入库，由 npm run learn:books 下载）；删除该字段则只能手动导入。
window.__SA_LEARN__ = {
  "version": 1,
  "updatedAt": "2026-11-10",
  "goal": {
    "period": "FY27",
    "title": "读书 3 本",
    "kr": "KR2",
    "source": "OKR · O5 / KR2",
    "note": "AI Agent 架构 · 工业软件 / 数字孪生 · 技术管理；题材由 SA 小组 TL 与同学共同商定",
    "href": "okr.html"
  },
  "books": [
    {
      "id": "agent-arch",
      "no": "01",
      "dir": "AI Agent 架构",
      "tone": "blue",
      "mark": "A",
      "title": "Agentic Design Patterns",
      "cn": "智能体设计模式",
      "sub": "A Hands-On Guide to Building Intelligent Systems",
      "author": "Antonio Gulli",
      "pub": "Springer · 2025 · 作者免费教育版",
      "link": "https://github.com/evoiz/Agentic-Design-Patterns",
      "file": "assets/books/agentic-design-patterns.pdf",
      "why": "对齐 Agentic AI 主线。21 章把提示链、路由、反思、工具调用、多 Agent 与护栏讲成可复用的工程结构，适合把「数字员工」从演示讲到可交付架构。",
      "nodes": [
        { "t": "提示链与任务分解", "d": "把复杂任务拆成可验证的串行步骤" },
        { "t": "路由与并行化", "d": "按意图分流、并发执行与结果汇聚" },
        { "t": "反思与自我修正", "d": "生成—评审—重写的闭环与停止条件" },
        { "t": "工具调用与 MCP", "d": "外部能力接入、参数校验与失败回退" },
        { "t": "规划与多 Agent", "d": "计划生成、角色分工与协作协议" },
        { "t": "记忆与 RAG", "d": "短期上下文、长期记忆与检索增强" },
        { "t": "异常处理与人工介入", "d": "失败分类、降级路径与 HITL 闸门" },
        { "t": "护栏、评估与生产落地", "d": "安全边界、离线评测、成本延迟与治理" }
      ]
    },
    {
      "id": "digital-twin",
      "no": "02",
      "dir": "工业软件 / 数字孪生",
      "tone": "green",
      "mark": "孪",
      "title": "Digital Twins in Industry",
      "cn": "工业数字孪生",
      "sub": "Printed Edition of the Special Issue in Applied Sciences",
      "author": "A.Y.C. Nee · S.K. Ong（编）",
      "pub": "MDPI · 2021 · CC BY-NC-ND",
      "link": "https://doi.org/10.3390/books978-3-0365-1799-5",
      "file": "assets/books/digital-twins-in-industry.pdf",
      "why": "用工业界的真实论文补齐孪生的建模、仿真与闭环语言：从变异管理、棕地工厂到数字线程，看清孪生与 PLM / MES / IIoT 的边界。",
      "nodes": [
        { "t": "孪生框架与变异管理", "d": "参考架构、成熟度与工业落地挑战" },
        { "t": "孪生与 IoT 标准", "d": "资产模型、通信协议与标准版图" },
        { "t": "制造过程孪生", "d": "发动机缸体加工等工序级建模与验证" },
        { "t": "棕地工厂稳态孪生", "d": "半自动生成既有产线的稳态模型" },
        { "t": "人因与安全监测", "d": "工效学、安全管理与运行期反馈" },
        { "t": "数字线程与全生命周期", "d": "从设计、制造到运维的数据贯通" },
        { "t": "可持续性与系统评价", "d": "孪生系统的可持续性要求与评估方法" }
      ]
    },
    {
      "id": "tech-leadership",
      "no": "03",
      "dir": "技术管理",
      "tone": "amber",
      "mark": "M",
      "title": "The Startup CTO’s Handbook",
      "cn": "创业公司 CTO 手册",
      "sub": "Essential Skills and Best Practices for High Performing Engineering Teams",
      "author": "Zach Goldberg",
      "pub": "WorldChangers Media · 2023 · 官网免费阅读",
      "link": "https://ctohb.com",
      "file": "assets/books/startup-cto-handbook.pdf",
      "why": "从个人贡献者到技术负责人，难点是角色切换。借这本书校准招聘、反馈、授权与工程节奏，也用于带教与团队能力共建。",
      "nodes": [
        { "t": "管理基本功", "d": "从亲手做事转向通过团队拿结果" },
        { "t": "招聘与面试", "d": "画像、面试设计与录用决策" },
        { "t": "Onboarding 与绩效", "d": "新人落地、反馈与绩效管理" },
        { "t": "团队构成与领导职责", "d": "角色搭配、授权边界与 CTO 类型" },
        { "t": "技术文化与技术债", "d": "文化取舍、技术债口径与偿还节奏" },
        { "t": "路线图与工程流程", "d": "规划、交付节奏与研发效能" },
        { "t": "架构、DevOps 与安全", "d": "技术选型、发布、值班与合规" },
        { "t": "用结果衡量成功", "d": "指标体系与阶段性复盘" }
      ]
    }
  ]
};
