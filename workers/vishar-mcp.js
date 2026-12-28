import { handleMcpRequest } from './lib/mcp-server.js';
import { handlePluginMcpRequest } from './lib/mcp-plugin-server.js';
import { createImagePreviewer } from './lib/mcp-image-preview.js';
import { imageCodecs } from './lib/mcp-image-codecs.js';

const imagePreviewer = createImagePreviewer(imageCodecs);

export default {
  async fetch(request, env) {
    if (env?.MCP_PLUGIN_TOOLS_ENABLED === 'true') return handlePluginMcpRequest(request, env, undefined, { imagePreviewer });
    return handleMcpRequest(request, env);
  },
};
