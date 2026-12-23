// 只把完成且无原生工具的单轮回答交给应用。用量可能先于最后一个控制事件到达。
type Event = Record<string, unknown>;
interface Callbacks {
  delta: (text: unknown) => void;
  rememberUsage: (usage: unknown) => void;
  complete: (usage: unknown) => void;
  invalid: () => never;
  failure: (detail: unknown) => never;
}

function fields(value: unknown): Event {
  return value !== null && typeof value === 'object' ? value as Event : {};
}

function empty(value: unknown) {
  return Array.isArray(value) && value.length === 0;
}

function response(content: unknown, invalid: () => never) {
  if (!Array.isArray(content)) return invalid();
  return content.map(block => {
    const { type, text } = fields(block);
    if (type === 'thinking' || type === 'redacted_thinking') return '';
    if (type !== 'text' || typeof text !== 'string') return invalid();
    return text;
  }).join('');
}

// Pi 在 message_end 后还可能重试或压缩。agent_settled 才是整个请求的终点。
export function piTurn({ delta, rememberUsage, complete, invalid, failure }: Callbacks) {
  let phase = 'session';
  let answer = '';
  return (event: Event) => {
    const message = fields(event.message);
    if (event.type === 'session' && phase === 'session') phase = 'start';
    else if (event.type === 'agent_start' && phase === 'start') phase = 'turn';
    else if (event.type === 'turn_start' && phase === 'turn') phase = 'input';
    else if (event.type === 'message_start' && phase === 'input') {
      if (message.role === 'assistant') phase = 'answer';
      else if (message.role !== 'system' && message.role !== 'user') invalid();
    } else if (event.type === 'message_end' && phase === 'input') {
      if (message.role !== 'system' && message.role !== 'user') invalid();
    } else if (event.type === 'message_update' && phase === 'answer') {
      rememberUsage(event.usage);
      const update = fields(event.assistantMessageEvent);
      if (update.type === 'text_delta') delta(update.delta);
      else if (!['text_start', 'text_end', 'thinking_start', 'thinking_delta', 'thinking_end'].includes(String(update.type))) invalid();
    } else if (event.type === 'message_end' && phase === 'answer' && message.role === 'assistant') {
      complete(message.usage);
      if (message.stopReason !== 'stop') failure(message.errorMessage);
      answer = response(message.content, invalid);
      phase = 'turnEnd';
    } else if (event.type === 'turn_end' && phase === 'turnEnd') {
      if (!empty(event.toolResults) || message.role !== 'assistant' || message.stopReason !== 'stop'
        || response(message.content, invalid) !== answer) invalid();
      phase = 'agentEnd';
    } else if (event.type === 'agent_end' && phase === 'agentEnd' && event.willRetry === false) {
      phase = 'settle';
    } else if (event.type === 'agent_settled' && phase === 'settle' && event.aborted === false) {
      phase = 'done';
      return answer;
    } else invalid();
  };
}

export function qwenTurn({ delta, rememberUsage, complete, invalid, failure }: Callbacks) {
  let session: string | undefined;
  let id: string | undefined;
  let answer: string | undefined;
  let stopped = false;
  let thinkingSeen = false;
  let textStarted = false;
  return (event: Event) => {
    if (event.type === 'system' && event.subtype === 'init' && !session) {
      if (!empty(event.tools) || !empty(event.mcp_servers) || event.permission_mode !== 'default'
        || typeof event.session_id !== 'string' || !event.session_id) return invalid();
      session = event.session_id;
      return;
    }
    if (!session || session !== event.session_id || event.parent_tool_use_id) invalid();
    if (event.type === 'result') {
      complete(event.usage);
      if (event.is_error !== false || event.subtype !== 'success' || event.terminal_reason !== 'completed') failure(event.result);
      if (!stopped || event.num_turns !== 1
        || answer === undefined || event.result !== answer || !empty(event.permission_denials)) invalid();
      return answer;
    }
    if (stopped) invalid();
    if (event.type === 'assistant') {
      const message = fields(event.message);
      if (!id || message.role !== 'assistant' || answer !== undefined) invalid();
      // Qwen Code 0.31 把纯思考和正文拆为两条 assistant，正文使用新 UUID。
      // 只在同一轮出现纯思考快照并开启正文块后才接受第二个 ID。
      if (thinkingSeen) {
        if (!textStarted || typeof message.id !== 'string' || !message.id || message.id !== event.uuid) invalid();
      } else if (id !== message.id) invalid();
      rememberUsage(message.usage);
      if (message.stop_reason != null && message.stop_reason !== 'end_turn') invalid();
      const text = response(message.content, invalid);
      if (!thinkingSeen && !textStarted && message.stop_reason == null && Array.isArray(message.content)
        && message.content.length > 0 && message.content.every(block => fields(block).type === 'thinking')) {
        thinkingSeen = true;
        return;
      }
      if (!text) invalid();
      answer = text;
      return;
    }
    if (event.type !== 'stream_event') invalid();
    const part = fields(event.event);
    if (part.type === 'message_start') {
      const message = fields(part.message);
      if (id || message.role !== 'assistant' || typeof message.id !== 'string' || !message.id) return invalid();
      id = message.id;
    } else if (part.type === 'message_stop') {
      if (answer === undefined) invalid();
      stopped = true;
    } else if (part.type !== 'goal_state') {
      if (!id || answer !== undefined) invalid();
      if (part.type === 'content_block_delta') {
        const change = fields(part.delta);
        if (change.type === 'text_delta') delta(change.text);
        else if (change.type !== 'thinking_delta' && change.type !== 'signature_delta') invalid();
      } else if (part.type === 'content_block_start') {
        const type = fields(part.content_block).type;
        if (type === 'text') textStarted = true;
        else if (type !== 'thinking' || thinkingSeen || textStarted) invalid();
      } else if (part.type !== 'content_block_stop') invalid();
    }
  };
}

export function openCodeTurn({ delta, complete, invalid, failure }: Callbacks) {
  let session: string | undefined;
  let id: string | undefined;
  let answer = '';
  return (event: Event) => {
    if (event.type === 'error') failure(fields(fields(event.error).data).message);
    const part = fields(event.part);
    if (event.type === 'step_start' && part.type === 'step-start' && !session) {
      if (typeof event.sessionID !== 'string' || !event.sessionID || part.sessionID !== event.sessionID
        || typeof part.messageID !== 'string' || !part.messageID) return invalid();
      session = event.sessionID;
      id = part.messageID;
      return;
    }
    if (!session || session !== event.sessionID || session !== part.sessionID || id !== part.messageID) invalid();
    if (event.type === 'text' && part.type === 'text' && typeof part.text === 'string') {
      answer += part.text;
      delta(part.text);
    } else if (event.type === 'step_finish' && part.type === 'step-finish') {
      complete(part.tokens);
      if (part.reason !== 'stop') invalid();
      return answer;
    } else if (event.type !== 'reasoning' || part.type !== 'reasoning') invalid();
  };
}
