import path from 'path';
import { defineConfig, loadEnv, Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

function devApiPlugin(env: Record<string, string>): Plugin {
  // Make AI provider credentials from .env visible to the SSR-loaded API handlers,
  // which read process.env at call time.
  for (const key of ['GROQ_API_KEY', 'GROQ_MODEL', 'GEMINI_API_KEY', 'GEMINI_MODEL', 'AI_PROVIDER', 'API_KEY', 'GITHUB_TOKEN']) {
    if (env[key] && !process.env[key]) process.env[key] = env[key];
  }
  return {
    name: 'dev-api-server',
    configureServer(server) {
      // Delegate to the real serverless handler so dev matches production exactly
      // (both the AI insight and the AI description-draft action).
      server.middlewares.use('/api/insight', async (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end(JSON.stringify({ error: 'Method not allowed' }));
          return;
        }

        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', async () => {
          try {
            const { default: handler } = await server.ssrLoadModule('./api/insight.ts');
            const resWrapper = {
              status(code: number) {
                res.statusCode = code;
                return this;
              },
              json(data: any) {
                res.setHeader('Content-Type', 'application/json');
                res.end(JSON.stringify(data));
                return this;
              }
            };
            const parsedBody = body ? JSON.parse(body) : {};
            const reqWrapper = Object.assign(req, { body: parsedBody });
            return await handler(reqWrapper, resWrapper);
          } catch (e: any) {
            console.error('Dev insight error:', e);
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ error: e?.message || 'Server error' }));
          }
        });
      });

      server.middlewares.use('/api/xp-event', async (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end(JSON.stringify({ error: 'Method not allowed' }));
          return;
        }

        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', async () => {
          try {
            const hasAdminCreds = Boolean(
              env.FIREBASE_SERVICE_ACCOUNT ||
              process.env.FIREBASE_SERVICE_ACCOUNT ||
              (env.FIREBASE_PRIVATE_KEY && env.FIREBASE_CLIENT_EMAIL) ||
              (process.env.FIREBASE_PRIVATE_KEY && process.env.FIREBASE_CLIENT_EMAIL)
            );

            if (hasAdminCreds) {
              if (env.FIREBASE_SERVICE_ACCOUNT && !process.env.FIREBASE_SERVICE_ACCOUNT) {
                process.env.FIREBASE_SERVICE_ACCOUNT = env.FIREBASE_SERVICE_ACCOUNT;
              }
              if (env.FIREBASE_PRIVATE_KEY && !process.env.FIREBASE_PRIVATE_KEY) {
                process.env.FIREBASE_PRIVATE_KEY = env.FIREBASE_PRIVATE_KEY;
              }
              if (env.FIREBASE_CLIENT_EMAIL && !process.env.FIREBASE_CLIENT_EMAIL) {
                process.env.FIREBASE_CLIENT_EMAIL = env.FIREBASE_CLIENT_EMAIL;
              }
              if (env.VITE_FIREBASE_PROJECT_ID && !process.env.VITE_FIREBASE_PROJECT_ID) {
                process.env.VITE_FIREBASE_PROJECT_ID = env.VITE_FIREBASE_PROJECT_ID;
              }

              const { default: xpEventHandler } = await server.ssrLoadModule('./api/xp-event.ts');

              const resWrapper = {
                status(code: number) {
                  res.statusCode = code;
                  return this;
                },
                json(data: any) {
                  res.setHeader('Content-Type', 'application/json');
                  res.end(JSON.stringify(data));
                  return this;
                }
              };

              const parsedBody = body ? JSON.parse(body) : {};
              const reqWrapper = Object.assign(req, { body: parsedBody });
              return await xpEventHandler(reqWrapper, resWrapper);
            }

            res.statusCode = 503;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({
              error: 'Firebase Admin is not configured in local environment. XP event logged without local award.',
              awarded: 0
            }));
          } catch (e: any) {
            console.error('Dev XP Event Error:', e);
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ error: e.message || 'Server error' }));
          }
        });
      });

      server.middlewares.use('/api/project-availability', async (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end(JSON.stringify({ error: 'Method not allowed' }));
          return;
        }

        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', async () => {
          try {
            const hasAdminCreds = Boolean(
              env.FIREBASE_SERVICE_ACCOUNT ||
              process.env.FIREBASE_SERVICE_ACCOUNT ||
              (env.FIREBASE_PRIVATE_KEY && env.FIREBASE_CLIENT_EMAIL) ||
              (process.env.FIREBASE_PRIVATE_KEY && process.env.FIREBASE_CLIENT_EMAIL)
            );

            if (hasAdminCreds) {
              const { default: handler } = await server.ssrLoadModule('./api/_lib/projectAvailabilityHandler.ts');
              const resWrapper = {
                status(code: number) {
                  res.statusCode = code;
                  return this;
                },
                json(data: any) {
                  res.setHeader('Content-Type', 'application/json');
                  res.end(JSON.stringify(data));
                  return this;
                }
              };

              const parsedBody = body ? JSON.parse(body) : {};
              const reqWrapper = Object.assign(req, { body: parsedBody });
              return await handler(reqWrapper, resWrapper);
            }

            // Fallback for dev without admin credentials
            const parsedBody = body ? JSON.parse(body) : {};
            const cleanSlug = (parsedBody.title || 'project')
              .toLowerCase()
              .trim()
              .replace(/[^a-z0-9\s-]/g, '')
              .replace(/\s+/g, '-')
              .replace(/-+/g, '-');

            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({
              available: true,
              titleTaken: false,
              slug: `${cleanSlug}-${Date.now().toString().slice(-4)}`
            }));
          } catch (e: any) {
            console.error('Dev project-availability error:', e);
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ error: e.message || 'Server error' }));
          }
        });
      });

      server.middlewares.use('/api/quest-check', async (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end(JSON.stringify({ error: 'Method not allowed' }));
          return;
        }

        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', async () => {
          try {
            if (env.GITHUB_TOKEN && !process.env.GITHUB_TOKEN) {
              process.env.GITHUB_TOKEN = env.GITHUB_TOKEN;
            }
            const hasAdminCreds = Boolean(
              env.FIREBASE_SERVICE_ACCOUNT ||
              process.env.FIREBASE_SERVICE_ACCOUNT ||
              (env.FIREBASE_PRIVATE_KEY && env.FIREBASE_CLIENT_EMAIL) ||
              (process.env.FIREBASE_PRIVATE_KEY && process.env.FIREBASE_CLIENT_EMAIL)
            );

            if (hasAdminCreds) {
              const { default: questCheckHandler } = await server.ssrLoadModule('./api/quest-check.ts');
              const resWrapper = {
                status(code: number) {
                  res.statusCode = code;
                  return this;
                },
                json(data: any) {
                  res.setHeader('Content-Type', 'application/json');
                  res.end(JSON.stringify(data));
                  return this;
                }
              };

              const parsedBody = body ? JSON.parse(body) : {};
              const reqWrapper = Object.assign(req, { body: parsedBody });
              return await questCheckHandler(reqWrapper, resWrapper);
            }

            res.statusCode = 503;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({
              success: false,
              error: 'Firebase Admin credentials are not configured in local .env.'
            }));
          } catch (e: any) {
            console.error('Dev quest-check error:', e);
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ success: false, error: e.message || 'Server error' }));
          }
        });
      });
    }
  };
}

export default defineConfig(({ mode }) => {
    const env = loadEnv(mode, '.', '');
    return {
      server: {
        port: 3000,
        host: '0.0.0.0',
      },
      plugins: [
        react(),
        tailwindcss(),
        devApiPlugin(env)
      ],
      resolve: {
        alias: {
          '@': path.resolve(__dirname, '.'),
        }
      },
      optimizeDeps: {
        include: ['firebase/app', 'firebase/auth', 'firebase/firestore']
      },
      build: {
        rollupOptions: {
          output: {
            manualChunks(id) {
              if (id.includes('node_modules')) {
                // Check icons before generic react check
                if (id.includes('lucide-react')) {
                  return 'vendor-icons';
                }
                // Framer Motion isn't forced into one chunk: the small `m` core goes with
                // the app, and the animation engine (utils/motionFeatures) loads lazily.
                // Firebase Firestore
                if (id.includes('@firebase/firestore') || id.includes('firebase/firestore')) {
                  return 'vendor-firebase-firestore';
                }
                // Firebase Auth
                if (id.includes('@firebase/auth') || id.includes('firebase/auth')) {
                  return 'vendor-firebase-auth';
                }
                // Firebase Core & Utilities
                if (id.includes('firebase') || id.includes('@firebase')) {
                  return 'vendor-firebase-core';
                }
                // React core and routing
                if (
                  id.includes('react') ||
                  id.includes('react-dom') ||
                  id.includes('react-router') ||
                  id.includes('scheduler')
                ) {
                  return 'vendor-react';
                }
              }
            }
          }
        }
      }
    };
});
