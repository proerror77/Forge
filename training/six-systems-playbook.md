# 教材说明书：六个系统操作手册

> 这份文件给你自己用，也是培训时的参考材料。
> 每个系统：原理 → 怎么建 → 示例 → 常见问题

---

## 系统 1：Harness（约束系统）

### 原理

AI 不会自动知道你的边界。你必须把规则写进系统，
让 AI 每次工作前都能读到。规则不写进系统，就等于没有规则。

CREAO 的做法：把所有规则写进 CLAUDE.md，
放进 repo，AI 每次启动都会读。
Linter 规则让 AI 生成的代码必须通过检查，不通过就不能提交。

### 怎么建

**步骤 1：写 CLAUDE.md**

在 repo 根目录创建 CLAUDE.md，内容包含：

```markdown
# Project Rules

## 项目背景
[项目是做什么的，一段话]

## 技术栈
- 语言：Java 17
- 框架：Spring Boot 3.x
- 数据库：PostgreSQL 14
- 消息队列：Kafka

## 架构约束
- 每个微服务只能访问自己的数据库，不能直接访问其他服务的 DB
- 服务间通信只能通过 REST API 或 Kafka，不能直接调用
- 所有外部 API 调用必须有 timeout 和 retry 机制

## 禁止修改的模块
- /src/auth/** — 认证模块，任何修改需要 Security Lead 审批
- /src/payment/** — 支付模块，任何修改需要 CTO 审批
- /src/core/policy/** — 保险核心逻辑，任何修改需要业务负责人确认

## 代码规范
- 所有新方法必须有单元测试，覆盖率不低于 80%
- 所有 public API 必须有 Javadoc
- 不允许硬编码配置，必须用环境变量或配置文件

## 数据安全
- 不允许在日志里打印客户 PII（姓名、身份证、手机号）
- 不允许在 prompt 里包含生产数据库连接串
- 不允许把客户数据发给外部 AI 模型
```

**步骤 2：配置 Linter**

Java 项目示例（Checkstyle）：

```xml
<!-- checkstyle.xml -->
<module name="Checker">
  <module name="TreeWalker">
    <!-- 方法长度不超过 50 行 -->
    <module name="MethodLength">
      <property name="max" value="50"/>
    </module>
    <!-- 禁止 System.out.println -->
    <module name="Regexp">
      <property name="format" value="System\.out\.println"/>
      <property name="illegalPattern" value="true"/>
      <property name="message" value="Use logger instead of System.out.println"/>
    </module>
  </module>
</module>
```

**步骤 3：建立 AI 使用边界文档**

```markdown
# AI 使用边界

## 绿灯（直接用，无需审批）
- 写单元测试
- 生成 boilerplate 代码
- 重构现有代码（非禁止模块）
- 写 API 文档
- 生成 PR description

## 黄灯（需要 TL review 后才能 merge）
- 修改现有业务逻辑
- 新增 API endpoint
- 修改数据库 schema
- 修改配置文件

## 红灯（禁止 AI 直接修改，必须人工）
- /src/auth/** 认证模块
- /src/payment/** 支付模块
- 生产环境配置
- 数据库迁移脚本
```

### 常见问题

**Q：客户说"我们的规则太多，写不完"**
A：先写最重要的 5-10 条。规则是迭代的，不需要一次写完。
   重点是：禁止修改的模块、数据安全规则、最重要的架构约束。

**Q：工程师不遵守 CLAUDE.md 里的规则怎么办**
A：CLAUDE.md 是给 AI 看的，不是给人看的。
   给人看的规则要写进 Linter，让系统强制执行。

---

## 系统 2：Context System（上下文系统）

### 原理

AI 写代码的质量，取决于它能读到多少上下文。
上下文越完整，AI 越能写出符合你系统的代码。

CREAO 的做法：把所有 design doc、ADR、spec 放进 repo，
让 AI 在写代码时能直接读到。
"The agent sees the whole monorepo. Context carries across conversations."

### 怎么建

**步骤 1：Design Doc 模板**

```markdown
# Design Doc: [功能名称]

## 背景
[为什么要做这个功能，解决什么问题]

## 目标
[这个功能要达到什么效果，成功标准是什么]

## 不在范围内
[明确说明不做什么，防止 AI 过度实现]

## 技术方案
[选择了什么方案，为什么，有哪些备选方案被排除了]

## 数据模型
[新增或修改的数据结构]

## API 设计
[新增或修改的 API]

## 依赖
[依赖哪些其他服务或模块]

## 风险
[可能的风险和缓解措施]

## 测试策略
[怎么验证这个功能是正确的]
```

**步骤 2：ADR 模板（架构决策记录）**

```markdown
# ADR-[编号]: [决策标题]

## 状态
[提议中 / 已接受 / 已废弃 / 已替代]

## 背景
[为什么需要做这个决策]

## 决策
[我们决定做什么]

## 理由
[为什么选择这个方案]

## 后果
[这个决策带来什么影响，包括正面和负面]

## 备选方案
[考虑过哪些其他方案，为什么没选]
```

**步骤 3：README 改善清单**

检查每个 repo 的 README 是否包含：
```
□ 这个服务是做什么的（一段话）
□ 怎么在本地运行
□ 依赖哪些其他服务
□ 主要的 API 端点
□ 数据库 schema 说明
□ 部署方式
□ 常见问题
```

### 常见问题

**Q：客户说"我们没有写 design doc 的习惯"**
A：不需要每个功能都写完整的 design doc。
   先从"新功能必须写"开始，存量代码慢慢补。
   重点是：禁止修改的模块要有文档，核心业务逻辑要有文档。

**Q：ADR 要写多少**
A：先把已经做过的重要架构决策补写 3-5 个，
   然后从现在开始，每次做重要决策就写一个。

---

## 系统 3：Review Pipeline（审查流水线）

### 原理

每天部署 8 次，没有人工 reviewer 能逐行看完所有 PR。
AI review 在量上把关，人工在质上把关。

CREAO 的做法：每个 PR 触发三路并行 AI review，
"These are review gates, not suggestions."
人工只看战略风险，不逐行看。

### 怎么建

**步骤 1：GitHub Actions 三路 Review**

```yaml
# .github/workflows/ai-review.yml
name: AI Code Review

on:
  pull_request:
    types: [opened, synchronize]

jobs:
  quality-review:
    name: Code Quality Review
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: AI Quality Review
        # 使用 Claude API 或 GitHub Copilot Code Review
        # 检查：逻辑错误、性能问题、可维护性
        # 输出：review comments 到 PR

  security-review:
    name: Security Review
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Semgrep Security Scan
        uses: semgrep/semgrep-action@v1
      - name: AI Security Analysis
        # 对 Semgrep 结果做 AI 分析，过滤误报，生成可读报告

  dependency-review:
    name: Dependency Review
    runs-on: ubuntu-latest
    steps:
      - uses: actions/dependency-review-action@v4
      - name: AI Dependency Analysis
        # 分析依赖变更，检查供应链风险和 License 问题
```

**步骤 2：PR Template**

```markdown
<!-- .github/pull_request_template.md -->
## 变更说明
[这个 PR 做了什么]

## 关联 Issue / Ticket
[Linear / Jira ticket 链接]

## AI 使用声明
- [ ] 这个 PR 包含 AI 生成的代码
- [ ] AI 生成的代码已经逐行 review
- [ ] 没有把敏感数据发给外部 AI 模型
- [ ] 所有 AI 生成的测试已经手动验证

## 测试
- [ ] 单元测试通过
- [ ] 集成测试通过
- [ ] 手动测试完成

## 风险评估
[这个变更有什么风险，怎么缓解]
```

**步骤 3：Branch Protection 配置**

在 GitHub Settings → Branches → Branch protection rules：
```
✅ Require pull request reviews before merging
   Required approving reviews: 1
✅ Require review from Code Owners
✅ Require status checks to pass before merging
   Required checks:
   - quality-review
   - security-review
   - dependency-review
   - unit-tests
   - lint
✅ Require branches to be up to date before merging
✅ Do not allow bypassing the above settings
```

**步骤 4：CODEOWNERS**

```
# .github/CODEOWNERS
# 默认：所有变更需要 TL review
*                    @team-lead

# 认证模块：需要 Security Lead
/src/auth/**         @security-lead @team-lead

# 支付模块：需要 CTO
/src/payment/**      @cto @team-lead

# 核心保险逻辑：需要业务负责人
/src/core/policy/**  @business-owner @team-lead

# CI/CD 配置：需要 DevOps
/.github/**          @devops-lead
/Dockerfile          @devops-lead
```

### 人工 Review 指南

告诉工程师：你不需要逐行看 AI 生成的代码。
你需要看的是：

```
1. 战略风险
   - 这个变更的方向对吗？
   - 有没有违反架构原则？
   - 有没有引入不该有的依赖？

2. AI 常见错误
   - 有没有幻觉 API（调用了不存在的方法）？
   - 有没有不存在的配置项？
   - 有没有错误的业务逻辑假设？

3. 安全边界
   - 有没有越权访问？
   - 有没有暴露不该暴露的数据？
```

### 常见问题

**Q：客户说"三路 review 太慢了"**
A：三路是并行的，不是串行的。总时间 = 最慢的那路，通常 2-3 分钟。
   比人工逐行 review 快得多。

**Q：AI review 误报太多怎么办**
A：第一周会有误报，这是正常的。
   把误报的规则加进白名单，两周后误报率会大幅下降。

---

## 系统 4：CI/CD Harness（交付流水线）

### 原理

流程必须是确定性的。AI 要能预测每一步的结果，
出了问题要能推理是哪个环节出的问题。

CREAO 的做法：六阶段强制 pipeline，
"No phase is optional. No manual overrides.
The pipeline is deterministic, so agents can predict outcomes
and reason about failures."

### 怎么建

**六阶段 Pipeline 设计（GitHub Actions）**

```yaml
# .github/workflows/ci-cd.yml
name: CI/CD Pipeline

on:
  push:
    branches: [main]
  pull_request:
    branches: [main]

jobs:
  # 阶段 1：Verify CI
  verify:
    name: "Stage 1: Verify CI"
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Type Check
        run: mvn compile  # 或 tsc --noEmit
      - name: Lint
        run: mvn checkstyle:check
      - name: Unit Tests
        run: mvn test
      - name: Build Check
        run: mvn package -DskipTests

  # 阶段 2：Build and Deploy Dev
  deploy-dev:
    name: "Stage 2: Build and Deploy Dev"
    needs: verify
    if: github.ref == 'refs/heads/main'
    steps:
      - name: Build Docker Image
        run: docker build -t app:${{ github.sha }} .
      - name: Deploy to Dev
        run: ./scripts/deploy.sh dev ${{ github.sha }}

  # 阶段 3：Test Dev
  test-dev:
    name: "Stage 3: Test Dev"
    needs: deploy-dev
    steps:
      - name: Integration Tests
        run: mvn verify -Pintegration-tests
      - name: E2E Tests
        run: npx playwright test
      - name: Environment Parity Check
        run: ./scripts/check-parity.sh dev

  # 阶段 4：Deploy Prod（Feature Flag 默认关闭）
  deploy-prod:
    name: "Stage 4: Deploy Prod"
    needs: test-dev
    steps:
      - name: Deploy to Prod
        run: ./scripts/deploy.sh prod ${{ github.sha }}
      # Feature flag 在这里是关闭的，功能不对用户可见

  # 阶段 5：Test Prod
  test-prod:
    name: "Stage 5: Test Prod"
    needs: deploy-prod
    steps:
      - name: Smoke Tests
        run: ./scripts/smoke-test.sh prod
      - name: Health Check
        run: ./scripts/health-check.sh prod

  # 阶段 6：Release（开启 Feature Flag）
  release:
    name: "Stage 6: Release"
    needs: test-prod
    steps:
      - name: Enable Feature Flag (Team Only)
        run: ./scripts/feature-flag.sh enable --percentage 0 --team internal
      # 后续灰度由人工控制
```

### 关键原则

```
1. 每阶段强制：不能跳过任何阶段
2. 无法手动覆盖：没有 "skip CI" 选项
3. 失败必须修复：不能带着失败的 check merge
4. 确定性：同样的代码，每次跑出同样的结果
```

### 常见问题

**Q：客户说"我们现在 CI 跑一次要 30 分钟，这样太慢了"**
A：先把现有 CI 优化到 10 分钟以内，再加新的阶段。
   优化方向：并行化测试、缓存依赖、只跑受影响的测试。

**Q：客户说"我们有时候需要紧急上线，不能等 CI"**
A：这是最危险的情况。紧急上线的代码往往是最容易出问题的。
   正确做法：建立紧急通道，但紧急通道也要有最低限度的检查，
   而且每次使用都要记录和复盘。

---

## 系统 5：Observability System（可观测系统）

### 原理

AI 要能诊断问题，前提是它能读懂日志。
结构化日志 = AI 可查询的日志。

CREAO 的做法：
"Every piece of infrastructure exposes structured, queryable signals.
If AI can't read the logs, it can't diagnose the problem."

### 怎么建

**步骤 1：结构化日志规范**

```java
// 错误的日志（AI 无法解析）
logger.error("Payment failed for user " + userId + ": " + e.getMessage());

// 正确的日志（结构化，AI 可查询）
logger.error("Payment processing failed",
    Map.of(
        "event", "payment.failed",
        "user_id", userId,
        "order_id", orderId,
        "error_code", e.getCode(),
        "error_message", e.getMessage(),
        "trace_id", MDC.get("traceId"),
        "service", "payment-service",
        "timestamp", Instant.now().toString()
    )
);
```

**必须包含的字段：**
```
event       事件名称（用点分隔，如 payment.failed）
service     服务名称
trace_id    链路追踪 ID
user_id     用户 ID（如果有）
error_code  错误码（如果是错误）
timestamp   时间戳（ISO 8601）
```

**步骤 2：监控告警设计**

```yaml
# 关键指标和告警阈值示例
alerts:
  - name: high_error_rate
    metric: error_rate
    threshold: 1%  # 错误率超过 1% 告警
    window: 5m
    severity: critical
    notify: [on-call, slack-engineering]

  - name: high_latency
    metric: p99_latency
    threshold: 2000ms  # P99 延迟超过 2 秒告警
    window: 5m
    severity: warning
    notify: [slack-engineering]

  - name: service_down
    metric: health_check
    threshold: 0  # 健康检查失败
    window: 1m
    severity: critical
    notify: [on-call, slack-engineering, pagerduty]
```

**步骤 3：自动 Triage 规则**

```
错误聚类规则：
  - 相同 error_code 的错误归为一类
  - 相同 stack trace 的错误归为一类
  - 5 分钟内相同模式的错误合并

严重性评分（9 个维度）：
  1. 影响用户数
  2. 错误频率
  3. 是否影响核心功能（支付、认证）
  4. 是否有数据丢失风险
  5. 是否影响 SLA
  6. 是否是新出现的错误（vs 已知问题）
  7. 是否在业务高峰期
  8. 是否有自动恢复机制
  9. 是否影响多个服务

Ticket 模板：
  标题：[服务名] [错误类型] - 影响 [N] 用户
  严重性：[P1/P2/P3/P4]
  
  ## 错误摘要
  [错误描述]
  
  ## 影响范围
  - 受影响用户数：[N]
  - 受影响端点：[列表]
  - 开始时间：[时间]
  
  ## 样本日志
  [3-5 条代表性日志]
  
  ## 建议排查路径
  1. [第一步]
  2. [第二步]
  3. [第三步]
```

### 常见问题

**Q：客户说"我们已经有 ELK / Datadog 了"**
A：工具不是问题，规范是问题。
   有工具但日志不结构化，AI 还是读不懂。
   我们做的是：在现有工具上建立规范，让日志对 AI 可查询。

**Q：自动 triage 准确率不高怎么办**
A：第一个月准确率 60-70% 是正常的。
   每次工程师修正了 triage 的判断，就是在训练规则。
   两个月后准确率通常能到 85% 以上。

---

## 系统 5 延伸：半自动 Issue 处理流程

> 这是实施阶段最重要的一课。
> 先教这个，再教其他系统。
> 因为工程师能立刻看到效果，接受度最高。

### 为什么是半自动，不是全自动

全自动（AI 自己读 issue、自己写代码、自己提 PR）对企业来说太激进：
- 工程师不信任 AI 的判断
- 出了问题没有人负责
- 保险行业的合规要求不允许无人审批的代码变更

半自动的原则：
```
AI 做准备工作（诊断、分析、生成代码）
人做决策（要不要修、怎么修、要不要 merge）
```

### 三个阶段

```
阶段 1：AI 自动诊断（无需人工触发）
  ↓ 每天定时运行，或有新 issue 时触发
  扫描 open issues → 分析根因 → 评分严重性 → 生成诊断包

阶段 2：人工决策（必须人工）
  ↓ 工程师看诊断包，决定要不要处理
  同意 AI 分析 → 输入 /fix 触发阶段 3
  不同意 → 自己处理或推迟

阶段 3：AI 生成代码（人工触发，AI 执行）
  ↓ 工程师触发后 AI 才开始写代码
  AI 写代码 + 写测试 → 自动提 PR → 三路 AI review → 人工最终 review → merge
```

### 怎么建：Daily Triage Workflow

**步骤 1：GitHub Actions 定时任务**

```yaml
# .github/workflows/daily-triage.yml
name: Daily Issue Triage

on:
  schedule:
    - cron: '0 1 * * 1-5'   # 每天早上 9 点（UTC+8）
  workflow_dispatch:          # 也可以手动触发

jobs:
  triage:
    runs-on: ubuntu-latest
    steps:
      - name: Fetch Open Issues
        uses: actions/github-script@v7
        with:
          script: |
            const issues = await github.rest.issues.listForRepo({
              owner: context.repo.owner,
              repo: context.repo.repo,
              state: 'open',
              labels: 'bug',
              per_page: 20
            });
            core.setOutput('issues', JSON.stringify(issues.data));

      - name: AI Triage Analysis
        env:
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
        run: |
          # 对每个 issue 调用 Claude API
          # 输出：严重性评分、根因分析、建议修复方向
          python scripts/triage.py

      - name: Post Analysis to Issues
        # 在每个 issue 上加 comment，内容是 AI 的分析
        uses: actions/github-script@v7

      - name: Send Daily Summary to Slack
        # 发送今日工作清单到 Slack
        uses: slackapi/slack-github-action@v1
```

**步骤 2：triage.py 核心逻辑**

```python
import anthropic
import json

def analyze_issue(issue_title, issue_body, related_code=None):
    client = anthropic.Anthropic()

    prompt = f"""
你是一个资深工程师，正在分析一个 bug report。

Issue 标题：{issue_title}
Issue 描述：{issue_body}
相关代码：{related_code or '未提供'}

请分析：
1. 严重性（P1/P2/P3/P4）和理由
2. 可能的根因（1-3 个候选）
3. 建议的修复方向（不是具体代码，是方向）
4. 需要修改哪些文件/模块
5. 预估修复复杂度（S/M/L）

用 JSON 格式回答。
"""

    response = client.messages.create(
        model="claude-opus-4-7",
        max_tokens=1024,
        messages=[{"role": "user", "content": prompt}]
    )

    return json.loads(response.content[0].text)
```

**步骤 3：工程师触发命令**

在 issue comment 里输入命令，触发 AI 行动：

```
/fix                    → AI 按诊断方向写代码，提 PR
/fix direction="..."    → AI 按指定方向写代码
/analyze                → 重新分析这个 issue
/defer                  → 标记为推迟，加 label
/wontfix reason="..."   → 标记为不修复
```

用 GitHub Actions 监听 issue comment 事件：

```yaml
# .github/workflows/issue-commands.yml
name: Issue Commands

on:
  issue_comment:
    types: [created]

jobs:
  handle-command:
    if: startsWith(github.event.comment.body, '/')
    runs-on: ubuntu-latest
    steps:
      - name: Parse Command
        id: parse
        run: |
          COMMENT="${{ github.event.comment.body }}"
          if [[ "$COMMENT" == /fix* ]]; then
            echo "command=fix" >> $GITHUB_OUTPUT
          elif [[ "$COMMENT" == /analyze* ]]; then
            echo "command=analyze" >> $GITHUB_OUTPUT
          fi

      - name: Execute Fix
        if: steps.parse.outputs.command == 'fix'
        env:
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
        run: |
          # 1. 读取 issue 内容和 AI 的诊断
          # 2. 调用 Claude API 生成修复代码
          # 3. 创建新分支
          # 4. 提交代码
          # 5. 创建 PR（标注 AI-generated）
          python scripts/auto-fix.py \
            --issue ${{ github.event.issue.number }} \
            --repo ${{ github.repository }}
```

### 工程师的日常工作流变化

**之前（没有半自动）：**
```
早上来了 → 看 issue 列表 → 自己判断优先级 → 自己分析根因 → 自己写代码
时间：分析 1-2 小时 + 写代码 2-4 小时
```

**之后（有半自动）：**
```
早上来了 → 收到 Slack 消息（AI 已分析好的工作清单）
→ 看 5 分钟，决定今天处理哪个
→ 在 issue 里输入 /fix
→ 等 AI 提 PR（通常 5-10 分钟）
→ Review PR（重点看战略风险，不逐行看）
→ Merge

时间：决策 5 分钟 + review 15-30 分钟
```

### 培训模块：教工程师用半自动流程

**这是你在月 2 实施阶段要教的第一件事，不是最后一件事。**

原因：
- 工程师能立刻看到效果（今天就能用）
- 不需要改架构，只需要配 GitHub Actions
- 建立信任：工程师看到 AI 的分析准不准，开始信任 AI

**培训步骤（2 小时工作坊）：**

```
第 1 部分（30 分钟）：演示
  - 你现场演示整个流程
  - 选一个真实的 open issue
  - 让 AI 分析，展示分析结果
  - 输入 /fix，等 PR 出来
  - 一起 review PR

第 2 部分（30 分钟）：动手练习
  - 每个工程师选一个 issue
  - 自己触发 /analyze
  - 评估 AI 的分析是否准确
  - 讨论：哪里准、哪里不准、为什么

第 3 部分（30 分钟）：规则制定
  - 一起讨论：什么情况下用 /fix，什么情况下自己写
  - 制定团队规范（写进 CLAUDE.md）
  - 讨论：AI 分析不准时怎么办

第 4 部分（30 分钟）：Q&A + 下一步
  - 解答疑问
  - 说明接下来两周的目标
  - 指定一个 champion 负责收集反馈
```

**培训后的两周目标：**
```
第 1 周：
  - 所有工程师至少用一次 /analyze
  - 记录 AI 分析的准确率
  - 收集反馈

第 2 周：
  - 至少 3 个 issue 用 /fix 处理
  - 复盘：哪些 PR 被 merge，哪些被拒绝，为什么
  - 调整 triage 规则
```

### 常见问题

**Q：工程师说"AI 分析不准，我不信任"**
A：这是正常的。第一周准确率 60-70%。
   关键是：让工程师参与修正 AI 的分析，
   每次修正都是在改善规则。
   两周后准确率会明显提升。

**Q：工程师说"这样我的工作不就没了吗"**
A：不是。你的工作从"分析问题 + 写代码"变成"判断 AI 的分析是否正确 + 决定要不要修"。
   判断力和决策力比写代码更值钱。
   而且你现在一天能处理 5 个 issue，之前只能处理 1 个。

**Q：保险行业的合规要求怎么处理**
A：所有 AI 生成的代码都必须经过人工 review 才能 merge。
   PR 上有明确标注"AI-generated"。
   审计日志里有完整记录：谁触发了 /fix、AI 生成了什么、谁 review 了、谁 merge 了。
   这套记录比纯人工写代码的记录更完整。

---

### 原理

AI 写的代码可能有问题。Feature flag 让你可以在不回滚代码的情况下，
立刻关掉有问题的功能。

CREAO 的做法：
"Bad features die the same day they ship.
New features go live the same day they're conceived."

### 怎么建

**步骤 1：Feature Flag 使用规范**

```
什么情况必须用 Feature Flag：
  ✅ 所有新功能（无论大小）
  ✅ 修改现有功能的行为
  ✅ 影响用户界面的变更
  ✅ 影响核心业务流程的变更

什么情况可以不用：
  ✅ Bug 修复（不改变功能行为）
  ✅ 性能优化（不改变功能行为）
  ✅ 代码重构（不改变功能行为）
  ✅ 文档更新

命名规范：
  格式：[服务].[功能].[版本]
  示例：payment.new-checkout-flow.v2
        user.profile-redesign.v1
        insurance.ai-underwriting.beta
```

**步骤 2：发布流程**

```
阶段 1：内部测试（0% 用户）
  开启对象：内部团队账号
  观察时间：1-2 天
  通过标准：无错误，功能符合预期

阶段 2：小范围灰度（10% 用户）
  观察时间：1-2 天
  通过标准：错误率 < 0.1%，关键指标无下降

阶段 3：扩大灰度（50% 用户）
  观察时间：1-2 天
  通过标准：同上

阶段 4：全量发布（100% 用户）
  观察时间：持续监控
  清理时间：全量发布后 2 周，删除 flag 代码
```

**步骤 3：Kill Switch 操作手册**

```
触发条件（满足任一即触发）：
  - 错误率超过 1%
  - P99 延迟超过正常值 2 倍
  - 核心业务指标下降超过 5%
  - 收到用户投诉超过 [N] 条

操作步骤：
  1. 在 Feature Flag 管理界面找到对应 flag
  2. 将 flag 状态改为 disabled（所有用户）
  3. 确认错误率恢复正常（通常 1-2 分钟）
  4. 在 Slack #incidents 频道通知团队
  5. 创建 post-mortem ticket

授权：
  - 任何工程师都可以触发 kill switch（不需要审批）
  - 触发后必须在 1 小时内通知 TL 和 CTO

复盘：
  - 24 小时内完成 post-mortem
  - 找到根因
  - 修复后重新走发布流程
```

### 常见问题

**Q：客户说"我们的代码里到处都是 if flag 判断，很乱"**
A：这是正常的。Feature flag 代码是临时的，
   全量发布后 2 周内必须清理掉。
   建立清理机制：每个 flag 有过期时间，过期自动提醒清理。

**Q：客户说"我们用的是 [某个工具]，不是 Statsig"**
A：工具不重要，规范重要。
   LaunchDarkly、Unleash、自建都可以。
   我们建立的是使用规范和发布流程，不是绑定某个工具。
