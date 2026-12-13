import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { AgentConfig, AgentId, AgentInfo } from '../../shared/chat-types.js';

const labels: Record<AgentId, string> = { codex: 'Codex', claude: 'Claude Code', agy: 'Antigravity' };
export function isAgentId(value: unknown): value is AgentId { return value === 'codex' || value === 'claude' || value === 'agy'; }

/** Only executable/model/effort are part of the renderer contract, including for legacy files. */
function agentConfig(value: AgentConfig): AgentConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Agent 设置无效');
  const config: AgentConfig = {};
  for (const key of ['executablePath', 'model', 'effort'] as const) {
    const text = value[key];
    if (text !== undefined && (typeof text !== 'string' || text.length > 1000 || /[\x00\r\n]/.test(text))) throw new Error('Agent 设置字段无效');
    if (text?.trim()) config[key] = text.trim();
  }
  return config;
}

export function createProviderSettings(root: string) {
  const file = path.join(root, 'agents.json');
  let configurations: Partial<Record<AgentId, AgentConfig>> = {};
  let readError: string | undefined;
  if (fs.existsSync(file)) {
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw new Error('invalid configuration');
      for (const [id, value] of Object.entries(saved)) {
        if (isAgentId(id)) configurations[id] = agentConfig(value as AgentConfig);
      }
    } catch {
      // A damaged optional chat configuration must not prevent opening the library.
      configurations = {};
      readError = '无法读取本机 Agent 设置，请备份并修复 agents.json 后重启。';
    }
  }
  const executable = (candidate: string): boolean => {
    try { fs.accessSync(candidate, fs.constants.X_OK); return fs.statSync(candidate).isFile(); } catch { return false; }
  };
  const detect = (id: AgentId, configured?: string): string | null => {
    if (configured) return executable(configured) ? configured : null;
    const dirs = [path.join(os.homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', ...(process.env.PATH ?? '').split(path.delimiter)];
    return dirs.map(dir => path.resolve(dir, id)).find(executable) ?? null;
  };
  const list = (): AgentInfo[] => (Object.keys(labels) as AgentId[]).map(id => {
    const config = { ...configurations[id] }, executablePath = readError ? null : detect(id, config.executablePath);
    const unavailableReason = readError ?? (id === 'agy'
      ? 'Antigravity 接入暂缓：当前 CLI 的工具限制尚未通过验证，请选择 Codex 或 Claude Code。' : undefined);
    return { id, label: labels[id], available: executablePath !== null && !unavailableReason, executablePath, config, images: true, unavailableReason,
      detail: id === 'agy' ? '图片通过 agy 的受控 view_file 工具读取，确认读取成功后显示回答。' : '使用本机 Agent 的登录与模型配置。' };
  });
  return {
    list,
    get(id: AgentId) { return list().find(provider => provider.id === id)!; },
    configure(id: AgentId, value: AgentConfig) {
      if (readError) throw new Error(readError);
      if (!isAgentId(id)) throw new Error('Agent 设置无效');
      const config = agentConfig(value);
      if (config.executablePath && (!path.isAbsolute(config.executablePath) || !executable(config.executablePath))) throw new Error('请选择可执行的 Agent 绝对路径');
      const next = { ...configurations, [id]: config };
      const temporary = `${file}.tmp`;
      try {
        fs.mkdirSync(root, { recursive: true });
        fs.writeFileSync(temporary, JSON.stringify(next, null, 2), { mode: 0o600 });
        fs.renameSync(temporary, file);
      } catch {
        throw new Error('无法保存本机 Agent 设置，请检查目录权限和可用空间。原设置未更改。');
      }
      configurations = next;
      return list();
    },
  };
}
