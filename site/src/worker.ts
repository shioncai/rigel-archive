// The Worker's entry point: the Astro site, plus the scheduled jobs and the processing container.
import { handle } from '@astrojs/cloudflare/handler';
import { isAdminPath, route } from './lib/hosts';
import { asScope, countRequest, type Scope } from './lib/quota';
import { onSchedule } from './lib/schedule';

export { ContainerProxy } from '@cloudflare/containers'; // carries the container's calls to site.internal
export { Processor } from './processor';
export { Quota } from './quota';

/** Whose use of the plan a request is (lib/quota): the admin's own pages, or a visitor's. */
function scopeOf(request: Request, env: Env): Scope {
  const url = new URL(request.url);
  return isAdminPath(url.pathname) && !('notFound' in route(url, { public: env.PUBLIC_HOST ?? '', admin: env.ADMIN_HOST ?? '' })) ? 'site' : 'public';
}

export default {
  fetch(request, env, ctx) {
    const scope = scopeOf(request, env);
    return asScope(scope, () => {
      countRequest(scope);
      return handle(request, env, ctx);
    });
  },
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(asScope('site', () => onSchedule(controller.cron, env)));
  },
} satisfies ExportedHandler<Env>;
