# Pomodoro
A pomodoro tool to help you to focus on your work.

Open the top-left menu and select **Customize** to set the work, short-break,
and long-break durations in minutes, and choose how many work cycles happen
before a long break. Settings are saved in your browser and apply to upcoming
intervals; an interval already in progress keeps its current duration. Defaults
are 25 minutes for work, 5 minutes for a short break, 15 minutes for a long
break, and 4 work cycles before a long break.

The timer plays a short tone when a work or break interval ends. Start the timer
once to enable audio in browsers that require a user interaction before playing
sound.

## iPhone background notifications

The site includes the OneSignal Web SDK, its service worker, and an iOS
installable-app manifest. To receive push notifications on iPhone, publish the
site at `https://maripaf.github.io/pomodoro/`, then add it to the Home Screen
from Safari and open the installed app. Tap OneSignal's notification bell and
allow notifications. iOS/iPadOS 16.4 or later is required.

GitHub Pages serves only static files, so background timer alerts also need the
Cloudflare Worker in `cloudflare/`. The Worker uses a D1 database to track
running sessions and a once-per-minute Cron Trigger to send due notifications
through OneSignal.

### Deploy the notification backend

1. In OneSignal, copy the app's **REST API Key**. Keep it secret; do not put it
   in this repository or in the browser code.
2. Install Node.js, then authenticate Wrangler with `npx wrangler login`.
3. Create the D1 database:

   ```sh
   npx wrangler d1 create pomodoro-timers --config cloudflare/wrangler.toml
   ```

4. Copy the database ID from Wrangler's output into `database_id` in
   `cloudflare/wrangler.toml`, replacing `REPLACE_WITH_D1_DATABASE_ID`.
5. Create the table and set the REST API key as a Cloudflare secret:

   ```sh
   npx wrangler d1 execute pomodoro-timers --remote --file=cloudflare/schema.sql --config cloudflare/wrangler.toml
   npx wrangler secret put ONESIGNAL_REST_API_KEY --config cloudflare/wrangler.toml
   ```

6. Deploy the Worker:

   ```sh
   npx wrangler deploy --config cloudflare/wrangler.toml
   ```

7. Copy the deployed `workers.dev` URL into `push_backend_url` in
   `pomodoro.js`, replacing `https://pomodoro-push.YOUR_SUBDOMAIN.workers.dev`.
   Commit and push that change to publish the updated site on GitHub Pages.

The OneSignal SDK and service worker use the app ID configured in `index.html`.
In the OneSignal dashboard, configure the Web platform for the origin
`https://maripaf.github.io`. The project-page path is included in the worker
path configured by the page.

On iPhone, use **Share → Add to Home Screen**, open the new Home Screen app,
then tap the notification bell to subscribe. Background notifications are
scheduled only while the app is hidden and the timer is running. The Worker
checks once a minute, so an alert may arrive up to about a minute after the
session ends.
