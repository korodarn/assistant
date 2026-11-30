import { loadConfig } from './config.ts';

const config = loadConfig();

function buildCorsHeaders(origin: string): HeadersInit {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

const server = Bun.serve({
  hostname: config.host,
  port: config.port,
  fetch(req) {
    const url = new URL(req.url);
    const corsHeaders = buildCorsHeaders(config.corsOrigin);

    if (req.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    if (req.method === 'GET' && url.pathname === '/health') {
      return Response.json(
        {
          status: 'ok',
          service: 'server',
        },
        { headers: corsHeaders },
      );
    }

    return Response.json(
      { error: 'Not Found', path: url.pathname },
      { status: 404, headers: corsHeaders },
    );
  },
});

console.log(`Server listening on http://${server.hostname}:${server.port}`);
