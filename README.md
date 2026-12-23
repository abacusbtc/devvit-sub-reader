# devvit-sub-reader

A small, read-only Reddit research reader built on [Devvit](https://developers.reddit.com) (Reddit's official developer platform). It runs *inside* Reddit with sanctioned API access, so it is not blocked by the 403s and bot challenges that stop ordinary scrapers and plain HTTP clients.

## What it does

1. **Scheduled sweep** — a cron task (every 30 minutes, configurable in `devvit.json`) that:
   - checks the newest posts of each subreddit in its list and keeps those mentioning one of its keywords, and
   - runs a Reddit search per keyword,
   then logs every matching post and its full comment tree to the app log as JSON lines tagged with a run timestamp.
2. **Thread read probe** — a moderator menu item on the subreddit the app is installed on: paste any public post URL or ID and it reports how many comments are readable (top-level, total, and how many are collapsed), without storing any text.
3. **Export thread text** — a moderator menu item that writes one post and every comment in its tree (body, permalink, date, parent) to the app log as JSON lines.

The comment tree is walked parent-by-parent, because the platform's thread listing returns top-level comments only. A failed reply request is recorded and skipped rather than losing the whole thread.

## Privacy and rules of use

- Strictly **read-only**, over **public posts only**.
- **Usernames are not logged** — exports contain post/comment bodies, permalinks and timestamps only.
- You are responsible for complying with Reddit's [Developer Terms](https://www.reddit.com/wiki/devterms) and the platform rules of the communities you read. Collection of user content (especially health-related discussions) deserves particular care; deduplicate by post/comment ID plus run timestamp before using any counts or excerpts.

## Setup

1. Install the CLI and log in:
   ```sh
   npm install -g devvit
   devvit login
   ```
2. Install dependencies and build:
   ```sh
   npm install
   npm run build
   ```
3. **Rename the app**: `name` in `devvit.json` must be globally unique across all Devvit apps — pick your own before uploading.
4. Upload and install on a subreddit you moderate:
   ```sh
   npm run deploy
   devvit install <your-subreddit>
   ```

## Configure it

Edit `src/server/index.ts`:

- `SUBREDDITS` — the communities whose newest posts are swept.
- `DEFAULT_QUERIES` — the keywords harvested (case-insensitive match against title + body, plus a Reddit search per keyword).

Then `npm run deploy` again (and `devvit install <subreddit>` if the app version changed).

## Reading the output

```sh
devvit logs <your-subreddit>
```

Lines tagged `harvest` / `thread-export` are JSON; every line carries the `run` timestamp, so repeated scheduled runs can be told apart. Deduplicate by ID + run before counting anything.

## Triggering a sweep manually

POST to the scheduler endpoint (e.g. from the app's web view or `devvit` tooling):

```json
{ "queries": ["your", "keywords"], "postsPerQuery": 5 }
```

Both fields are optional; omitted `queries` falls back to `DEFAULT_QUERIES`.

## Development

```sh
npm run test:types   # tsc --noEmit
npm run build        # vite build (bundles to dist/)
devvit playtest      # live test on your dev subreddit
```
