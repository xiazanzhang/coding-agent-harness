# Agent Loop 详解

## 什么是 Agent Loop？

**Agent Loop**（智能体循环）是 AI Agent 实现自主完成任务的核心机制。它是一个持续的思考-行动-观察循环，直到任务完成或达到终止条件才退出。

## 代码架构解析

### 1. 状态管理 (LoopState)

```typescript
interface LoopState {
    messages: MessageParam[];
    turn_count: number;
    transition_reason: string | null;
}
```

### 2. 核心组件

| 组件 | 作用 |
|------|------|
| client | Anthropic API 客户端 |
| SYSTEM | 系统提示词 |
| TOOLS | 工具列表 (bash) |
| run_one_turn() | 执行单轮对话 |
| agent_loop() | 主循环 |

### 3. 执行流程

用户输入 Query -> 初始化 LoopState -> 调用 Claude API -> 分析响应

如果 stop_reason == tool_use: 执行工具 -> 加入消息历史 -> 继续循环
否则: 结束循环，输出结果

### 4. 循环终止条件

- response.stop_reason !== tool_use
- results.length === 0
- 用户输入 q/exit/空行

## 总结

Agent Loop 是一个自我改进的对话循环：思考 -> 行动 -> 观察 -> 迭代
