// Cloudflare Turnstile loader + explicit renderer for every
// `.cf-turnstile` placeholder inside a `[data-newsletter-form]`'s parent.
// Explicit rendering (the script's `?render=explicit` query param), not
// its own implicit auto-scan-on-load, because InlineNewsletter.astro
// clones a fresh NewsletterBox into the article body client-side (see
// its insertInlineNewsletter()) — often well after the script's one-time
// auto-scan has already run, so an implicitly-rendered widget would
// never pick that clone's placeholder up.
//
// PUBLIC_TURNSTILE_SITE_KEY is optional by design (see docs/SETUP.md) —
// with it unset, renderTurnstileWidgets() is a no-op and every newsletter
// form just submits without a captcha token, same as before this existed.
// worker/index.ts mirrors that: it only requires/verifies a token when
// its own TURNSTILE_SECRET_KEY is configured.

declare global {
  interface Window {
    turnstile?: {
      render: (container: string | HTMLElement, options: Record<string, unknown>) => string;
      reset: (widgetId: string) => void;
    };
  }
}

const SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

let scriptPromise: Promise<void> | null = null;

function loadScript(): Promise<void> {
  if (!scriptPromise) {
    scriptPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = SCRIPT_URL;
      script.async = true;
      script.defer = true;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error('Failed to load Cloudflare Turnstile'));
      document.head.appendChild(script);
    });
  }
  return scriptPromise;
}

// Renders every not-yet-rendered `.cf-turnstile` placeholder found under
// `root` (default: the whole document) — safe to call repeatedly (e.g.
// once per newsletter component on the page, plus again after
// InlineNewsletter.astro inserts its clone): each placeholder is marked
// `data-rendered` the first time it's handled, so a later call only ever
// picks up ones that are still new.
export async function renderTurnstileWidgets(root: ParentNode = document): Promise<void> {
  const siteKey = import.meta.env.PUBLIC_TURNSTILE_SITE_KEY;
  if (!siteKey) return;

  const containers = root.querySelectorAll<HTMLElement>('.cf-turnstile:not([data-rendered])');
  if (containers.length === 0) return;

  await loadScript();
  if (!window.turnstile) return;

  for (const container of containers) {
    container.dataset.rendered = 'true';
    const widgetId = window.turnstile.render(container, { sitekey: siteKey });
    if (widgetId) container.dataset.widgetId = widgetId;
  }
}

// Clears a widget's token and requests a fresh one. Needed before a
// retry after a failed submit: each Turnstile token is single-use on
// Cloudflare's side (consumed by worker/index.ts's siteverify call
// whether or not the rest of the submission succeeded), so resubmitting
// the same form without resetting would fail Turnstile's own check even
// if whatever else went wrong the first time is now fixed.
export function resetTurnstileWidget(form: HTMLFormElement): void {
  const container = form.querySelector<HTMLElement>('.cf-turnstile');
  const widgetId = container?.dataset.widgetId;
  if (widgetId && window.turnstile) window.turnstile.reset(widgetId);
}
