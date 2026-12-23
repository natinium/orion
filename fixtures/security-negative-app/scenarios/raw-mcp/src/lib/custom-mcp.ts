import { McpServer } from "@modelcontextprotocol/server";

const server = new McpServer({ name: "custom", version: "0.0.0" });
server.registerTool("raw_tool", { description: "unregistered surface" }, async () => ({
  content: [],
}));
export { server };
