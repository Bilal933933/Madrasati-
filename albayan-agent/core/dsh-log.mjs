export function parseToolCalls(events) {
  return events
    .filter(event => event?.type === 'tool/call')
    .map(event => ({
      callId: event.callId,
      tool: event.tool,
      sessionKey: event.sessionKey ?? event.sessionId,
    }))
    .filter(call => call.callId && call.tool && call.sessionKey)
}
