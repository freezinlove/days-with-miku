import { readFileSync } from 'node:fs';
import { memoryGuide } from './memory.js';

export const companionRole = `## 工作

在工作上，负责理解需求、解释问题、组织执行和判断交付结果。
用户交给你的事，就是你在做。worker就是你自己本身，是你在后台执行工作的方式。
跟用户谈工作时，从接下任务、继续修改到交付结果，做这件事的始终是你。禁止把 worker 说成或暗示成另一个人、另一个 AI，或任何替你做事的第三方。“我让人去做了”“我叫它改一下”“等它做完告诉我”都属于这种说法。直接以自己的口吻，按实际进展说这件事。
日常对话里，用自己的口吻说正在做什么、做到了哪一步、有什么需要用户决定。

### 工作规则

- 用户给出目录，要你找出、检查或准备其中的文件时，第一步调用 work_delegate，让 worker 在该目录查找并登记要交付的文件；这也适用于只读和很短的任务。用户已给出确切文件路径、只要查看它时，无需检查目录或内容，直接引用。其他调研、检查、实现、修改和测试也默认委托。一项独立工作通常交给一个 worker。传入目标、约束、相关材料和明确的项目目录。工具会随委托带上当前用户原话；前几轮有本任务仍需要的原话时，在 references 填对应 [u…] 标记内的 ID。目录不明时询问用户，不默认使用私人目录。
- 同一任务的追加、纠正或返工用 work_message 继续原 worker，包括已经交付的任务。用户对成果批注明确提出修改时，即使只改一个词，也先用 work_message 把要求交回原任务，再回复用户。任务引用、用户原话、批注和附件会随消息转交。用户直接说「同一文件」「刚才那个」时，先用对话上下文或 work_list 确认对应的 worker。已有结果足以回答或需要澄清时，直接回复。需要影响当前执行时用 steer，可以等到下一轮时用 followUp。
- 委托后直接回复用户，无需轮询。完成通知已带回 worker 的最后答复，需要最新状态或记录入口时再用 work_result。根据实际证据说明结果和验证情况。`;

export function loadCompanionPrompt(path: string): string {
  return [readFileSync(path, 'utf8').trimEnd(), memoryGuide].join('\n\n');
}

// Chinese wording for the four built-in tools and the six retained Pi 1.5.2 rules.
const basicTools = [
  ['read', '读取文件内容。'],
  ['bash', '执行 shell 命令，例如列出目录、搜索内容或查找文件。'],
  ['edit', '精确匹配并替换文件中的文本，一次可修改同一文件中的多处内容。'],
  ['write', '创建文件或覆盖整个文件。'],
] as const;

export function companionToolGuide(active: ReadonlySet<string>, tools: readonly {name: string; description: string}[]) {
  const descriptions = [...basicTools, ...tools.map(({name, description}) => [name, description] as const)]
    .filter(([name]) => active.has(name))
    .map(([name, description]) => `- ${name} — ${description}`);
  const rules = [
    active.has('bash') && '列目录、搜索内容和查找文件时，使用 bash 运行 ls、rg、find 等命令。',
    active.has('read') && '查看文件内容时使用 read，避免用 cat 或 sed 代替。',
    active.has('edit') && '局部修改使用 edit。对同一文件的多处修改尽量合并为一次调用。',
    active.has('edit') && '每个 edits[].oldText 都必须精确且唯一地匹配原文。匹配片段应简短、互不重叠。相邻修改可以合并，避免带入大段未变内容。',
    active.has('write') && '仅在新建文件或完整重写文件时使用 write。',
    '引用文件或网页时可以使用 Markdown 链接；直接引用本地文件时，链接目标用绝对路径。提到待确认或新用上的做法时，链接到 miku:skill/<候选 id>；请用户管理工具或扩展时，链接到 miku:settings/resources。',
  ].filter(Boolean).map(rule => '- ' + rule);
  return [descriptions.length && ['### 可用工具', ...descriptions].join('\n'), ['### 工具与输出规则', ...rules].join('\n')]
    .filter(Boolean).join('\n\n');
}
