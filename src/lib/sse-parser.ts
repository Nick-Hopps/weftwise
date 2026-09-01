/**
 * 客户端 SSE 帧解析（`event: X\ndata: {json}\n\n` 协议，/api/query 与
 * /api/explain-cards 共用）。从 chat-interface 抽出的单一实现。
 */
export interface SSEEvent {
  event: string;
  data: unknown;
}

export function createSSEParser() {
  let buffer = '';
  return {
    push(chunk: string, onEvent: (ev: SSEEvent) => void) {
      buffer += chunk;
      let boundary: number;
      // Events are separated by a blank line (\n\n).
      while ((boundary = buffer.indexOf('\n\n')) !== -1) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        let eventName = '';
        let dataLine = '';
        for (const line of frame.split('\n')) {
          if (line.startsWith('event: ')) eventName = line.slice(7).trim();
          else if (line.startsWith('data: ')) dataLine = line.slice(6);
        }
        if (!dataLine) continue;
        try {
          const data = JSON.parse(dataLine);
          onEvent({ event: eventName, data });
        } catch {
          /* malformed JSON — drop this frame */
        }
      }
    },
    reset() {
      buffer = '';
    },
  };
}
