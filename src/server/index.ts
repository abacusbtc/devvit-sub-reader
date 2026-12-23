import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { createServer, getServerPort, reddit } from '@devvit/web/server';
import type { UiResponse } from '@devvit/web/shared';

const app = new Hono();

// Moderator menu action: open a form asking for a thread to probe.
app.post('/internal/menu/probe-form', (c) =>
  c.json<UiResponse>(
    {
      showForm: {
        name: 'probeForm',
        form: {
          title: 'Thread read probe',
          description: 'Paste a Reddit post URL or ID. Reports only counts; no comment text is stored or shown.',
          acceptLabel: 'Probe',
          fields: [
            { type: 'string', name: 'postId', label: 'Post URL or ID', required: true },
          ],
        },
      },
    },
    200
  )
);

// Parses t3_<id>, a bare id, or a reddit.com/.../comments/<id>/ URL.
function parsePostId(input: string): `t3_${string}` | undefined {
  const m = input.match(/comments\/([a-z0-9]+)/i) ?? input.match(/^(?:t3_)?([a-z0-9]+)$/i);
  return m ? `t3_${m[1]}` as const : undefined;
}

// Form submission: read the post and its comments, report counts only.
app.post('/internal/form/probe-submit', async (c) => {
  const { postId: raw } = await c.req.json<{ postId?: string }>();
  const postId = parsePostId(String(raw ?? '').trim());
  if (!postId) return c.json<UiResponse>({ showToast: 'Not a Reddit post URL or ID' }, 400);

  try {
    const post = await reddit.getPostById(postId);
    // The thread listing returns top-level comments only; replies need one request per parent.
    const topLevel = await reddit.getComments({ postId, limit: 1000, pageSize: 100 }).all();
    const comments = [...topLevel];
    const queue = topLevel.map((c) => c.id);
    while (queue.length) {
      const parent = queue.shift()!;
      const replies = await reddit
        .getComments({ postId, commentId: parent as `t1_${string}`, limit: 1000, pageSize: 100 })
        .all();
      comments.push(...replies);
      queue.push(...replies.map((r) => r.id));
    }
    const result = {
      postId,
      subreddit: post.subredditName,
      commentsReadable: comments.length,
      topLevel: topLevel.length,
      platformCount: post.numberOfComments,
      collapsed: comments.filter((x) => x.collapsedBecauseCrowdControl).length,
    };
    console.log('probe-result', JSON.stringify(result));
    return c.json<UiResponse>(
      { showToast: `r/${result.subreddit}: ${result.commentsReadable} read, ${result.topLevel} top-level, platform says ${result.platformCount}, ${result.collapsed} collapsed` },
      200
    );
  } catch (error) {
    console.error('probe-error', postId, String(error));
    return c.json<UiResponse>({ showToast: `Probe failed: ${String(error).slice(0, 120)}` }, 400);
  }
});

// Collects a post and every comment in its tree (replies need one request per parent).
// A failed reply request is recorded in `failed` and skipped, so one bad parent does not lose the whole thread.
async function fetchThread(postId: `t3_${string}`) {
  const post = await reddit.getPostById(postId);
  const topLevel = await reddit.getComments({ postId, limit: 1000, pageSize: 100 }).all();
  const comments = [...topLevel];
  const failed: string[] = [];
  const queue = topLevel.map((c) => c.id);
  while (queue.length) {
    const parent = queue.shift()!;
    try {
      const replies = await reddit
        .getComments({ postId, commentId: parent as `t1_${string}`, limit: 1000, pageSize: 100 })
        .all();
      comments.push(...replies);
      queue.push(...replies.map((r) => r.id));
    } catch (error) {
      failed.push(parent);
      console.error('reply-error', parent, String(error).slice(0, 200));
    }
  }
  return { post, comments, failed };
}

// Moderator menu action: open a form asking for a thread to export as text.
app.post('/internal/menu/export-form', (c) =>
  c.json<UiResponse>(
    {
      showForm: {
        name: 'exportForm',
        form: {
          title: 'Export thread text',
          description:
            'Writes the post and every comment (body, permalink, date, parent) to the app log as JSON lines. Usernames are not written. Run `devvit logs <subreddit>` to read them.',
          acceptLabel: 'Export',
          fields: [{ type: 'string', name: 'postId', label: 'Post URL or ID', required: true }],
        },
      },
    },
    200
  )
);

// Form submission: write the post and each comment to the app log as JSON lines.
app.post('/internal/form/export-submit', async (c) => {
  const { postId: raw } = await c.req.json<{ postId?: string }>();
  const postId = parsePostId(String(raw ?? '').trim());
  if (!postId) return c.json<UiResponse>({ showToast: 'Not a Reddit post URL or ID' }, 400);

  try {
    const { post, comments } = await fetchThread(postId);
    console.log('thread-export', JSON.stringify({
      kind: 'post',
      id: post.id,
      subreddit: post.subredditName,
      title: post.title,
      body: post.body,
      permalink: post.permalink,
      createdAt: post.createdAt,
      comments: comments.length,
    }));
    for (const c of comments) {
      console.log('thread-export', JSON.stringify({
        kind: 'comment',
        id: c.id,
        parentId: c.parentId,
        permalink: c.permalink,
        createdAt: c.createdAt,
        body: c.body,
      }));
    }
    return c.json<UiResponse>({ showToast: `Exported post + ${comments.length} comments to the log` }, 200);
  } catch (error) {
    console.error('export-error', postId, String(error));
    return c.json<UiResponse>({ showToast: `Export failed: ${String(error).slice(0, 120)}` }, 400);
  }
});

// Scheduled harvest: search all of Reddit for each query, export matching threads to the log.
// CONFIGURE ME: the subreddits to sweep. Newest posts in each are checked against the keyword list.
const SUBREDDITS = [
  'AskReddit',
  'todayilearned',
];
// CONFIGURE ME: the keywords to harvest. Matching is case-insensitive against post title + body;
// search runs across all of Reddit. The scheduler endpoint also accepts its own list per run.
const DEFAULT_QUERIES = [
  'example keyword one',
  'example keyword two',
];
app.post('/internal/scheduler/harvest', async (c) => {
  const body: { queries?: string[]; postsPerQuery?: number } = await c.req.json().catch(() => ({}));
  const queries = body.queries ?? DEFAULT_QUERIES;
  const postsPerQuery = body.postsPerQuery ?? 5;
  const seen = new Set<string>();
  // Every line carries the run time, so repeated scheduled runs can be told apart in the log.
  const run = new Date().toISOString();
  // Fetches one thread and logs it; a failure here skips only this post.
  const harvestPost = async (id: string, tag: { source?: string; query: string }) => {
    try {
      const { post, comments, failed } = await fetchThread(id as `t3_${string}`);
      const base = { ...tag, run };
      console.log('harvest', JSON.stringify({
        kind: 'post', ...base, id: post.id, subreddit: post.subredditName, title: post.title,
        body: post.body, permalink: post.permalink, createdAt: post.createdAt,
        comments: comments.length, platformComments: post.numberOfComments, failedReplyParents: failed.length,
      }));
      for (const cm of comments) {
        console.log('harvest', JSON.stringify({
          kind: 'comment', ...base, id: cm.id, postId: post.id, parentId: cm.parentId,
          permalink: cm.permalink, createdAt: cm.createdAt, body: cm.body,
        }));
      }
    } catch (error) {
      console.error('harvest-post-error', id, String(error).slice(0, 200));
    }
  };
  // Subreddit sweep: newest posts in each community, kept only if they mention a query term.
  for (const sub of SUBREDDITS) {
    try {
      const posts = await reddit.getNewPosts({ subredditName: sub, limit: 25 }).all();
      for (const found of posts) {
        const text = `${found.title} ${found.body ?? ''}`.toLowerCase();
        const hit = queries.find((q) => text.includes(q.toLowerCase()));
        if (!hit || seen.has(found.id)) continue;
        seen.add(found.id);
        await harvestPost(found.id, { source: `r/${sub}`, query: hit });
      }
    } catch (error) {
      console.error('harvest-sub-error', sub, String(error).slice(0, 200));
    }
  }
  for (const query of queries) {
    try {
      const posts = await reddit
        .searchPosts({ query, sort: 'new', timeframe: 'year', limit: postsPerQuery })
        .all();
      for (const found of posts) {
        if (seen.has(found.id)) continue;
        seen.add(found.id);
        await harvestPost(found.id, { query });
      }
    } catch (error) {
      console.error('harvest-error', query, String(error).slice(0, 200));
    }
  }
  return c.json({ ok: true, run, posts: seen.size });
});

serve({
  fetch: app.fetch,
  createServer,
  port: getServerPort(),
});
