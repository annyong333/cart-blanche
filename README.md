# Cart Blanche

A phone-first home bar cart manager: track what's in the cart, see which cocktails you can make (IBA official specs plus bar classics), and keep a shared shopping list.

Live at https://cart-blanche-chi.vercel.app/ (private: needs the passcode or the setup link). Every push to `main` deploys automatically.

## How it's put together

- `index.html` is the app. It was first written as a Claude artifact and still calls `window.claude.use('db')` and `window.claude.use('sample')`.
- `appkit.js` supplies those outside Claude: the database goes through `api/db.js` to Upstash Redis (namespace `cb`), and label reading goes through `api/jobs.js` to a queue that the PC worker in `../../appkit/worker` runs with Claude Code.
- `api/_kit.js` checks the passcode (`APP_TOKEN` on Vercel) on every request.
- `sw.js` only exists to remove the caching service worker an older version installed.

The shared toolkit lives in `C:\Users\billr\Claude Projects\appkit`; copy `template/` changes into each app.
