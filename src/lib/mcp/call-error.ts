// A remote MCP call that Orbit stopped or could not finish. Its message is only the fixed card text from
// mcpCallText, never a remote error, so the stream, the saved reply and the model can show it as it is.
export class McpCallError extends Error {
  constructor(text: string) {
    super(text);
    this.name = "McpCallError";
  }
}
