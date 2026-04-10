# Agent Loop 详解

## 什么是 Agent Loop？

Agent Loop（智能体循环）是一种让大语言模型（LLM）能够**自主执行多步任务**的核心机制。它的基本思想是：

> 模型不是一次性给出完整答案，而是**先思考 → 调用工具 → 根据结果继续思考 → 再次调用工具**，直到任务完成。

这种模式使得 LLM 从一个被动的"问答机器"变成了一个主动的"行动者"。

---

## 代码流程图

```mermaid
flowchart TD
    subgraph 主循环 ["Agent Loop 主循环"]
        A[用户输入问题] --> B[创建 LoopState 状态]
        B --> C[调用 run_one_turn]
        C --> D{模型响应类型?}
        D -->|tool_use| E[执行工具调用]
        D -->|其他 stop_reason| F[结束, 返回结果]
        E --> G[收集工具执行结果]
        G --> H[将结果作为用户消息追加]
        H --> C
    end

    subgraph 单次交互 ["单次 Turn 执行"]
        I[发送消息给 Claude] --> J[获取模型响应]
        J --> K[提取响应内容]
    end

    subgraph 工具执行 ["工具执行流程"]
        L[解析 ToolUseBlock] --> M[提取 command 命令]
        M --> N[调用 run_bash 执行]
        N --> O[危险命令检查]
        O --> P{是否危险?}
        P -->|是| Q[拒绝执行]
        P -->|否| R[执行命令 120s超时]
        R --> S[返回结果]
    end

    C --> I
```

---

## 核心组件

### 1. LoopState（循环状态）

```typescript
interface LoopState {
    messages: MessageParam[];      // 对话历史
    turn_count: number;             // 当前轮次
    transition_reason: string | null; // 状态转换原因
}
```

### 2. 工具定义

目前只定义了一个 `bash` 工具：

```typescript
const TOOLS = [
    {
        name: "bash",
        description: "Run a shell command in the current workspace.",
        input_schema: {
            type: "object",
            properties: { command: { type: "string" } },
            required: ["command"],
        },
    },
];
```

---

## 详细执行流程

### run_one_turn 函数

每次循环调用此函数，返回 `true` 表示继续循环，`false` 表示结束：

```mermaid
sequenceDiagram
    participant U as User
    participant A as Agent
    participant LLM as Claude API
    participant T as Tools

    U->>A: 用户输入
    A->>LLM: 发送消息列表
    LLM-->>A: 返回响应

    alt tool_use
        A->>T: execute_tool_calls
        T-->>A: 工具执行结果
        A->>A: 将结果加入 messages
        A->>A: turn_count++
        A-->>A: return true (继续循环)
    else 其他 stop_reason
        A-->>A: return false (结束)
    end
```

### run_bash 危险命令检查

```mermaid
flowchart LR
    A[接收命令] --> B{检查危险命令?}
    B -->|rm -rf /, sudo, shutdown...| C[拒绝执行]
    B -->|正常命令| D[执行命令 120s超时]
    D --> E[返回输出结果]
    C --> F[返回错误信息]
```

---

## 代码关键点

### 1. 消息历史管理

```typescript
// 助手消息追加到历史
state.messages.push({ role: "assistant", content: response.content });

// 工具结果作为用户消息追加（关键！）
state.messages.push({ role: "user", content: results });
```

### 2. 循环终止条件

当 `response.stop_reason !== "tool_use"` 时，说明模型不需要再调用工具，循环结束。

### 3. 安全检查

```typescript
const dangerous = ["rm -rf /", "sudo", "shutdown", "reboot", "> /dev/"];
if (dangerful.some((item) => command.includes(item))) {
    return "Error: Dangerous command blocked";
}
```

---

## 与传统模式的对比

| 特性 | 传统 LLM | Agent Loop |
|------|---------|------------|
| 交互方式 | 单次问答 | 多轮循环 |
| 能力 | 仅文本生成 | 可执行操作 |
| 状态 | 无状态 | 维护上下文 |
| 适用场景 | 问答、写作 | 代码执行、自动化 |

---

## 总结

Agent Loop 是让 LLM 具备"行动能力"的关键机制。通过：
1. **维护对话历史** 让模型记住上下文
2. **工具调用** 让模型能执行实际操作
3. **循环机制** 让模型能持续迭代直到任务完成

本代码实现了一个简洁但完整的 Agent Loop，通过 `while (await run_one_turn(state))` 持续运行，直到模型不再调用工具。
