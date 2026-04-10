import { exec } from "child_process";
import { promisify } from "util";
import * as readline from "readline";
import Anthropic from "@anthropic-ai/sdk";
import { config as loadEnv } from "dotenv";
import { ContentBlock, MessageParam, ToolUseBlock } from "@anthropic-ai/sdk/resources";

// 从 .env 文件加载环境变量
loadEnv({ override: true });

// 如果设置了 ANTHROPIC_BASE_URL，则删除 ANTHROPIC_AUTH_TOKEN
if (process.env["ANTHROPIC_BASE_URL"]) {
    delete process.env["ANTHROPIC_AUTH_TOKEN"];
}

// 创建 Anthropic 客户端，可配置自定义 base URL
const client = new Anthropic({
    baseURL: process.env["ANTHROPIC_BASE_URL"],
});

// 默认模型 ID，可通过环境变量 MODEL_ID 覆盖
const MODEL = process.env["MODEL_ID"] || "MiniMax-M2.7";

// 系统提示词，定义 agent 的角色和行为
const SYSTEM = `你是一个编程助手，位于 ${process.cwd()}。使用 bash 来检查和更改工作区。先行动，然后清晰地报告。`;

// 定义 agent 可使用的工具列表，目前只有一个 bash 工具
const TOOLS = [
    {
        name: "bash",
        description: "Run a shell command in the current workspace.",
        input_schema: {
            type: "object" as const,
            properties: {
                command: { type: "string" as const },
            },
            required: ["command" as const],
        },
    },
];

// 将 exec 转换为 Promise 形式以支持 async/await
const execAsync = promisify(exec);

// 循环状态接口，用于追踪 agent 对话状态
interface LoopState {
    messages: MessageParam[];      // 对话历史消息列表
    turn_count: number;             // 当前循环轮次计数
    transition_reason: string | null; // 状态转换原因
}

// 从响应内容中提取纯文本部分
function extract_text(content: string | ContentBlock[]): string {
    if (!Array.isArray(content)) {
        return "";
    }
    const texts: string[] = [];
    for (const block of content) {
        if (block.type === "text") {
            texts.push((block as { text: string }).text);
        }
    }
    return texts.join("\n").trim();
}

// 执行 bash 命令，带危险命令检查和超时控制
async function run_bash(command: string): Promise<string> {
    // 危险命令黑名单，直接拒绝执行
    const dangerous = ["rm -rf /", "sudo", "shutdown", "reboot", "> /dev/"];
    if (dangerous.some((item) => command.includes(item))) {
        return "Error: Dangerous command blocked";
    }
    try {
        const { stdout, stderr } = await execAsync(command, {
            cwd: process.cwd(),
            timeout: 120000,  // 120 秒超时
        });
        const output = (stdout + stderr).trim();
        return output.slice(0, 50000) || "(no output)";
    } catch (e: unknown) {
        if (e instanceof Error && "code" in e && (e as { code: string }).code === "ETIMEDOUT") {
            return "Error: Timeout (120s)";
        }
        return `Error: ${e instanceof Error ? e.message : String(e)}`;
    }
}

// 执行工具调用，将工具使用块转换为工具结果
async function execute_tool_calls(
    response_content: ContentBlock[]
): Promise<{ type: "tool_result"; tool_use_id: string; content: string }[]> {
    const results: { type: "tool_result"; tool_use_id: string; content: string }[] = [];
    for (const block of response_content) {
        if (block.type !== "tool_use") {
            continue;
        }
        const toolBlock = block as ToolUseBlock;
        const command = (toolBlock.input as { command?: string })?.command || "";
        // 打印带颜色的命令提示符
        console.log(`$ ${command}`);
        const output = await run_bash(command);
        console.log(output.slice(0, 200));
        results.push({
            type: "tool_result",
            tool_use_id: toolBlock.id,
            content: output,
        });
    }
    return results;
}

// 执行一轮对话：发送消息给模型，根据响应决定是否执行工具
async function run_one_turn(state: LoopState): Promise<boolean> {
    const response = await client.messages.create({
        model: MODEL,
        system: SYSTEM,
        messages: state.messages,
        tools: TOOLS,
        max_tokens: 8000,
    });

    // 将助手回复加入消息历史
    state.messages.push({
        role: "assistant",
        content: response.content,
    });

    // 如果不是因为工具使用而停止，则本轮结束
    if (response.stop_reason !== "tool_use") {
        state.transition_reason = null;
        return false;
    }

    // 执行工具调用并收集结果
    const results = await execute_tool_calls(response.content);
    if (!results || results.length === 0) {
        state.transition_reason = null;
        return false;
    }

    // 将工具结果作为用户消息追加到历史
    state.messages.push({
        role: "user",
        content: results,
    });
    state.turn_count += 1;
    state.transition_reason = "tool_result";
    return true;
}

// 主循环：持续执行直到模型不再调用工具
async function agent_loop(state: LoopState): Promise<void> {
    while (await run_one_turn(state)) {
    }
}

// 主入口：交互式命令行界面
async function main(): Promise<void> {
    const history: MessageParam[] = [];
    const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout,
    });

    // 封装 readline.question 为 Promise 形式
    const ask = (): Promise<string> =>
        new Promise((resolve) => {
            rl.question("s01 >> ", (answer: string) => {
                resolve(answer);
            });
        });

    // 主循环：读取用户输入、处理、输出结果
    while (true) {
        let query: string;
        try {
            query = await ask();
        } catch (e) {
            break;
        }

        // 输入 q、exit 或空行时退出
        if (query.trim().toLowerCase() === "q" || query.trim().toLowerCase() === "exit" || query.trim() === "") {
            break;
        }

        // 将用户消息加入历史并启动 agent 循环
        history.push({ role: "user", content: query });
        const state: LoopState = {
            messages: history,
            turn_count: 1,
            transition_reason: null,
        };

        await agent_loop(state);

        // 打印最终回复
        const lastMessage = history[history.length - 1];
        if (typeof lastMessage.content === "string") {
            console.log(lastMessage.content);
        } else {
            const final_text = extract_text(lastMessage.content as ContentBlock[]);
            if (final_text) {
                console.log(final_text);
            }
        }
        console.log();
    }

    rl.close();
}

main().catch(console.error);
