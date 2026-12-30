import type { RouteContext } from '../httpUtil.js';
import { HttpError, readJsonBody, requireAuth, requireWorkspace, sendJson } from '../httpUtil.js';
import { generateId } from '../crypto.js';
import { logActivity } from '../notify.js';
import { localIsoToUtc, utcToLocalParts, formatLocalIso, isValidTimeZone } from '../timezone.js';
import { recomputeParentPostStatus } from '../scheduler.js';
import { composeCaptionWithHashtags } from '../platforms/types.js';
import { getAdapter } from '../platforms/registry.js';
import type { MediaAssetRecord } from '../media.js';
import type { RecurrenceFrequency } from '../recurrence.js';

interface TargetPayload {
  accountId?: string | null;
  platform: string;
  accountType?: string;
  captionOverride?: string | null;
  titleOverride?: string | null;
  hashtagsOverride?: string[] | null;
  linkOverride?: string | null;
  mediaIdsOverride?: string[] | null;
  platformOptions?: Record<string, unknown>;
}

interface PostBody {
  workspaceId?: string;
  title?: string;
  baseContent?: string;
  baseLink?: string;
  hashtags?: string[];
  mediaIds?: string[];
  mode?: 'draft' | 'schedule' | 'publish_now';
  scheduledLocalIso?: string;
  scheduledTimezone?: string;
  templateId?: string | null;
  targets?: TargetPayload[];
}

function hydratePost(ctx: RouteContext, p: Record<string, unknown>): Record<string, unknown> {
  const targets = ctx.db.all<Record<string, unknown>>(
    `SELECT t.*, a.display_name AS account_name, a.handle AS account_handle, a.status AS account_status
     FROM post_targets t
     LEFT JOIN social_accounts a ON a.id = t.account_id
     WHERE t.post_id = ?
     ORDER BY t.platform, t.created_at`,
    String(p.id)
  );
  return {
    id: p.id,
    workspaceId: p.workspace_id,
    title: p.title,
    baseContent: p.base_content,
    baseLink: p.base_link,
    hashtags: JSON.parse(String(p.hashtags_json || '[]')),
    mediaIds: JSON.parse(String(p.media_ids_json || '[]')),
    status: p.status,
    scheduledAtUtc: p.scheduled_at_utc,
    scheduledTimezone: p.scheduled_timezone,
    scheduledLocalIso: p.scheduled_local_iso,
    recurrenceRuleId: p.recurrence_rule_id,
    templateId: p.template_id,
    createdAt: p.created_at,
    updatedAt: p.updated_at,
    targets: targets.map((t) => ({
      id: t.id,
      postId: t.post_id,
      accountId: t.account_id,
      accountName: t.account_name,
      accountHandle: t.account_handle,
      accountStatus: t.account_status,
      platform: t.platform,
      accountType: t.account_type,
      captionOverride: t.caption_override,
      titleOverride: t.title_override,
      hashtagsOverride: t.hashtags_override_json ? JSON.parse(String(t.hashtags_override_json)) : null,
      linkOverride: t.link_override,
      mediaIdsOverride: t.media_ids_override_json ? JSON.parse(String(t.media_ids_override_json)) : null,
      platformOptions: JSON.parse(String(t.platform_options_json || '{}')),
      status: t.status,
      scheduledAtUtc: t.scheduled_at_utc,
      attempts: t.attempts,
      maxAttempts: t.max_attempts,
      nextRetryAtUtc: t.next_retry_at_utc,
      remotePostId: t.remote_post_id,
      remotePostUrl: t.remote_post_url,
      estimatedCostMillicents: t.estimated_cost_millicents,
      lastErrorCode: t.last_error_code,
      lastErrorMessage: t.last_error_message,
      lastErrorAction: t.last_error_action,
      publishedAtUtc: t.published_at_utc,
    })),
  };
}

function validateTargets(
  ctx: RouteContext,
  workspaceId: string,
  base: { title: string; content: string; link: string; hashtags: string[]; mediaIds: string[] },
  targets: TargetPayload[],
  mode: string
): Array<{ platform: string; warnings: string[]; estimatedCostMillicents: number }> {
  const results: Array<{ platform: string; warnings: string[]; estimatedCostMillicents: number }> = [];
  for (const tgt of targets) {
    const adapter = getAdapter(tgt.platform);
    if (!adapter) throw new HttpError(400, `Unsupported platform: ${tgt.platform}`);
    if (mode !== 'draft' && tgt.platform === 'reddit' && !ctx.config.platforms.redditClientId) {
      throw new HttpError(400, 'Reddit automatic publishing is unavailable without approved legacy/enterprise API credentials.');
    }
    const title = tgt.titleOverride ?? base.title;
    const rawCaption = tgt.captionOverride ?? base.content;
    const tags = tgt.hashtagsOverride ?? base.hashtags;
    const captionWithTags = composeCaptionWithHashtags(rawCaption, tags);
    const link = tgt.linkOverride ?? base.link;
    const mediaIds = tgt.mediaIdsOverride ?? base.mediaIds;
    const media: MediaAssetRecord[] = mediaIds
      .map((id) => ctx.db.get<MediaAssetRecord>('SELECT * FROM media_assets WHERE id = ? AND workspace_id = ?', id, workspaceId))
      .filter((x): x is MediaAssetRecord => Boolean(x));

    const errs = adapter.validateDraft
      ? adapter.validateDraft({
          title,
          caption: captionWithTags,
          link,
          media,
          options: tgt.platformOptions || {},
          config: ctx.config,
        })
      : [];

    // Hard block validation errors when scheduling/publishing (allow incomplete drafts!)
    if (mode !== 'draft' && errs.length > 0) {
      throw new HttpError(400, `${adapter.capabilities.name}: ${errs.join(' ')}`);
    }

    const est = adapter.estimateCostMillicents ? adapter.estimateCostMillicents({ caption: captionWithTags, link, config: ctx.config }) : 0;
    results.push({ platform: tgt.platform, warnings: errs, estimatedCostMillicents: est });
  }
  return results;
}

export async function handlePostsRoutes(ctx: RouteContext): Promise<boolean> {
  const { pathname, method, db, config, res } = ctx;

  // --- TEMPLATES ---
  if (pathname === '/api/templates' && method === 'GET') {
    requireAuth(ctx);
    const wsId = ctx.url.searchParams.get('workspaceId');
    const ws = requireWorkspace(db, wsId);
    const rows = db.all<Record<string, unknown>>(
      'SELECT * FROM post_templates WHERE workspace_id = ? ORDER BY updated_at DESC',
      ws.id
    );
    sendJson(res, 200, {
      templates: rows.map((r) => ({
        id: r.id,
        workspaceId: r.workspace_id,
        name: r.name,
        description: r.description,
        baseTitle: r.base_title,
        baseContent: r.base_content,
        baseLink: r.base_link,
        hashtags: JSON.parse(String(r.hashtags_json || '[]')),
        mediaIds: JSON.parse(String(r.media_ids_json || '[]')),
        platformOverrides: JSON.parse(String(r.platform_overrides_json || '{}')),
        targetPlatforms: JSON.parse(String(r.target_platforms_json || '[]')),
        updatedAt: r.updated_at,
      })),
    });
    return true;
  }

  if (pathname === '/api/templates' && method === 'POST') {
    const user = requireAuth(ctx);
    const body = await readJsonBody<{
      workspaceId?: string;
      name?: string;
      description?: string;
      baseTitle?: string;
      baseContent?: string;
      baseLink?: string;
      hashtags?: string[];
      mediaIds?: string[];
      platformOverrides?: Record<string, unknown>;
      targetPlatforms?: string[];
    }>(ctx.req);
    const ws = requireWorkspace(db, body.workspaceId);
    if (!body.name?.trim()) throw new HttpError(400, 'Template name is required.');
    const id = generateId('tpl');
    const now = new Date().toISOString();
    db.run(
      `INSERT INTO post_templates
       (id, workspace_id, name, description, base_title, base_content, base_link, hashtags_json, media_ids_json, platform_overrides_json, target_platforms_json, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      ws.id,
      body.name.trim().slice(0, 120),
      (body.description || '').slice(0, 500),
      (body.baseTitle || '').slice(0, 300),
      body.baseContent || '',
      body.baseLink || '',
      JSON.stringify(body.hashtags || []),
      JSON.stringify(body.mediaIds || []),
      JSON.stringify(body.platformOverrides || {}),
      JSON.stringify(body.targetPlatforms || []),
      user.id,
      now,
      now
    );
    sendJson(res, 201, { id });
    return true;
  }

  const tplMatch = /^\/api\/templates\/([^/]+)$/.exec(pathname);
  if (tplMatch && method === 'DELETE') {
    requireAuth(ctx);
    const r = db.run('DELETE FROM post_templates WHERE id = ?', tplMatch[1]);
    if (Number(r.changes) === 0) throw new HttpError(404, 'Template not found.');
    sendJson(res, 200, { ok: true });
    return true;
  }

  // --- RECURRENCE RULES ---
  if (pathname === '/api/recurrences' && method === 'GET') {
    requireAuth(ctx);
    const ws = requireWorkspace(db, ctx.url.searchParams.get('workspaceId'));
    const rows = db.all<Record<string, unknown>>(
      'SELECT * FROM recurrence_rules WHERE workspace_id = ? ORDER BY created_at DESC',
      ws.id
    );
    sendJson(res, 200, {
      recurrences: rows.map((r) => ({
        id: r.id,
        workspaceId: r.workspace_id,
        name: r.name,
        frequency: r.frequency,
        intervalVal: r.interval_val,
        weekdays: JSON.parse(String(r.weekdays_json || '[]')),
        dayOfMonth: r.day_of_month,
        timeOfDay: r.time_of_day,
        timezone: r.timezone,
        startsOn: r.starts_on,
        endsOn: r.ends_on,
        maxOccurrences: r.max_occurrences,
        generatedCount: r.generated_count,
        active: Boolean(r.active),
        lastGeneratedFor: r.last_generated_for,
        templatePayload: JSON.parse(String(r.template_payload_json || '{}')),
      })),
    });
    return true;
  }

  if (pathname === '/api/recurrences' && method === 'POST') {
    const user = requireAuth(ctx);
    const body = await readJsonBody<{
      workspaceId?: string;
      name?: string;
      frequency?: RecurrenceFrequency;
      intervalVal?: number;
      weekdays?: number[];
      dayOfMonth?: number | null;
      timeOfDay?: string;
      timezone?: string;
      startsOn?: string;
      endsOn?: string | null;
      maxOccurrences?: number | null;
      templatePayload?: Record<string, unknown>;
    }>(ctx.req);
    const ws = requireWorkspace(db, body.workspaceId);
    const tz = body.timezone && isValidTimeZone(body.timezone) ? body.timezone : ws.timezone;
    if (!body.name?.trim()) throw new HttpError(400, 'Series name is required.');
    if (!['daily', 'weekly', 'monthly', 'custom_days'].includes(body.frequency || '')) {
      throw new HttpError(400, 'Invalid recurrence frequency.');
    }
    if (!/^\d{2}:\d{2}$/.test(body.timeOfDay || '')) {
      throw new HttpError(400, 'timeOfDay must be HH:MM.');
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(body.startsOn || '')) {
      throw new HttpError(400, 'startsOn must be YYYY-MM-DD.');
    }

    const templatePayload = (body.templatePayload || {}) as {
      title?: string;
      baseContent?: string;
      baseLink?: string;
      hashtags?: string[];
      mediaIds?: string[];
      targets?: TargetPayload[];
    };
    const recTargets = Array.isArray(templatePayload.targets) ? templatePayload.targets : [];
    if (recTargets.length === 0) {
      throw new HttpError(400, 'Select at least one target platform for the recurring series.');
    }
    validateTargets(
      ctx,
      ws.id,
      {
        title: templatePayload.title || body.name.trim(),
        content: templatePayload.baseContent || '',
        link: templatePayload.baseLink || '',
        hashtags: Array.isArray(templatePayload.hashtags) ? templatePayload.hashtags : [],
        mediaIds: Array.isArray(templatePayload.mediaIds) ? templatePayload.mediaIds : [],
      },
      recTargets,
      'schedule'
    );

    const id = generateId('rec');
    const now = new Date().toISOString();
    db.run(
      `INSERT INTO recurrence_rules
       (id, workspace_id, name, frequency, interval_val, weekdays_json, day_of_month, time_of_day, timezone, starts_on, ends_on, max_occurrences, generated_count, active, template_payload_json, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?, ?, ?)`,
      id,
      ws.id,
      body.name.trim().slice(0, 120),
      body.frequency!,
      Math.max(1, Math.min(365, body.intervalVal || 1)),
      JSON.stringify(body.weekdays || []),
      body.dayOfMonth ?? null,
      body.timeOfDay!,
      tz,
      body.startsOn!,
      body.endsOn || null,
      body.maxOccurrences ?? null,
      JSON.stringify(body.templatePayload || {}),
      user.id,
      now,
      now
    );

    const generated = ctx.scheduler.materializeRecurrences();
    logActivity(db, {
      workspaceId: ws.id,
      userId: user.id,
      action: 'recurrence.created',
      entityType: 'recurrence_rule',
      entityId: id,
      summary: `Created recurring series "${body.name.trim()}" (${generated} upcoming posts queued).`,
    });
    sendJson(res, 201, { id, generatedPosts: generated });
    return true;
  }

  const recMatch = /^\/api\/recurrences\/([^/]+)$/.exec(pathname);
  if (recMatch) {
    requireAuth(ctx);
    const id = recMatch[1];
    if (method === 'PATCH') {
      const body = await readJsonBody<{ active?: boolean }>(ctx.req);
      const r = db.run('UPDATE recurrence_rules SET active = ?, updated_at = ? WHERE id = ?', body.active ? 1 : 0, new Date().toISOString(), id);
      if (Number(r.changes) === 0) throw new HttpError(404, 'Recurrence series not found.');
      sendJson(res, 200, { ok: true });
      return true;
    }
    if (method === 'DELETE') {
      const r = db.run('DELETE FROM recurrence_rules WHERE id = ?', id);
      if (Number(r.changes) === 0) throw new HttpError(404, 'Recurrence series not found.');
      sendJson(res, 200, { ok: true });
      return true;
    }
  }

  // --- POSTS ---
  if (pathname === '/api/posts' && method === 'GET') {
    requireAuth(ctx);
    const ws = requireWorkspace(db, ctx.url.searchParams.get('workspaceId'));
    const startUtc = ctx.url.searchParams.get('startUtc');
    const endUtc = ctx.url.searchParams.get('endUtc');
    const status = ctx.url.searchParams.get('status');

    const conds = ['workspace_id = ?'];
    const params: string[] = [ws.id];
    if (startUtc && endUtc) {
      conds.push('scheduled_at_utc >= ? AND scheduled_at_utc <= ?');
      params.push(startUtc, endUtc);
    }
    if (status && status !== 'all') {
      conds.push('status = ?');
      params.push(status);
    }
    const limitClause = startUtc && endUtc ? '' : 'LIMIT 2000';
    const rows = db.all<Record<string, unknown>>(
      `SELECT * FROM posts WHERE ${conds.join(' AND ')} ORDER BY COALESCE(scheduled_at_utc, updated_at) DESC ${limitClause}`,
      ...params
    );
    sendJson(res, 200, { posts: rows.map((r) => hydratePost(ctx, r)) });
    return true;
  }

  if (pathname === '/api/posts' && method === 'POST') {
    const user = requireAuth(ctx);
    const body = await readJsonBody<PostBody>(ctx.req);
    const ws = requireWorkspace(db, body.workspaceId);
    const mode = body.mode || 'draft';
    const targets = Array.isArray(body.targets) ? body.targets : [];

    if (mode !== 'draft' && targets.length === 0) {
      throw new HttpError(400, 'Select at least one target platform before scheduling or publishing.');
    }

    const tz = body.scheduledTimezone && isValidTimeZone(body.scheduledTimezone)
      ? body.scheduledTimezone
      : ws.timezone;

    let scheduledUtc: string | null = null;
    let scheduledLocalIso: string | null = null;
    let dstNote: string | undefined;

    if (mode === 'publish_now') {
      const now = new Date();
      scheduledUtc = now.toISOString();
      scheduledLocalIso = formatLocalIso(utcToLocalParts(now, tz));
    } else if (body.scheduledLocalIso) {
      const conv = localIsoToUtc(body.scheduledLocalIso, tz);
      scheduledUtc = conv.utcDate.toISOString();
      scheduledLocalIso = body.scheduledLocalIso.slice(0, 16);
      dstNote = conv.dstNote;
    } else if (mode === 'schedule') {
      throw new HttpError(400, 'Please pick a scheduled date and time.');
    }

    const baseContent = body.baseContent || '';
    const baseTitle = body.title || '';
    const baseLink = body.baseLink || '';
    const hashtags = Array.isArray(body.hashtags) ? body.hashtags.map((h) => String(h).trim()).filter(Boolean) : [];
    const mediaIds = Array.isArray(body.mediaIds) ? body.mediaIds.map(String) : [];

    const checks = validateTargets(ctx, ws.id, { title: baseTitle, content: baseContent, link: baseLink, hashtags, mediaIds }, targets, mode);

    const postId = generateId('pst');
    const now = new Date().toISOString();
    const initialPostStatus = mode === 'draft' ? 'draft' : 'scheduled';

    db.transaction(() => {
      db.run(
        `INSERT INTO posts
         (id, workspace_id, title, base_content, base_link, hashtags_json, media_ids_json, status, scheduled_at_utc, scheduled_timezone, scheduled_local_iso, template_id, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        postId,
        ws.id,
        baseTitle.slice(0, 300),
        baseContent,
        baseLink.slice(0, 2000),
        JSON.stringify(hashtags),
        JSON.stringify(mediaIds),
        initialPostStatus,
        scheduledUtc,
        tz,
        scheduledLocalIso,
        body.templateId ?? null,
        user.id,
        now,
        now
      );

      for (let i = 0; i < targets.length; i++) {
        const tgt = targets[i];
        const est = checks[i]?.estimatedCostMillicents ?? 0;
        const tgtStatus = mode === 'draft' ? 'draft' : 'scheduled';
        if (mode !== 'draft' && tgt.platform === 'reddit' && !ctx.config.platforms.redditClientId) {
          throw new HttpError(400, 'Reddit automatic publishing is unavailable without approved legacy/enterprise API credentials.');
        }
        // Validate account belongs to THIS workspace (no cross-workspace hijacking!)
        let accountId: string | null = null;
        if (tgt.accountId) {
          const acc = db.get<{ id: string }>(
            'SELECT id FROM social_accounts WHERE id = ? AND workspace_id = ? AND platform = ?',
            tgt.accountId,
            ws.id,
            tgt.platform
          );
          if (!acc) throw new HttpError(400, `Account not found in this workspace for ${tgt.platform}.`);
          accountId = acc.id;
        }
        db.run(
          `INSERT INTO post_targets
           (id, post_id, workspace_id, account_id, platform, account_type, caption_override, title_override, hashtags_override_json, link_override, media_ids_override_json, platform_options_json, idempotency_key, status, scheduled_at_utc, max_attempts, estimated_cost_millicents, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          generateId('tgt'),
          postId,
          ws.id,
          accountId,
          tgt.platform,
          tgt.accountType || 'default',
          tgt.captionOverride ?? null,
          tgt.titleOverride ?? null,
          tgt.hashtagsOverride ? JSON.stringify(tgt.hashtagsOverride) : null,
          tgt.linkOverride ?? null,
          tgt.mediaIdsOverride ? JSON.stringify(tgt.mediaIdsOverride) : null,
          JSON.stringify(tgt.platformOptions || {}),
          `${postId}:${tgt.platform}:${accountId || 'manual'}:${i}`,
          tgtStatus,
          scheduledUtc,
          config.maxRetryAttempts,
          est,
          now,
          now
        );
      }
      recomputeParentPostStatus(db, postId);
    });

    logActivity(db, {
      workspaceId: ws.id,
      userId: user.id,
      action: mode === 'draft' ? 'post.draft_created' : 'post.scheduled',
      entityType: 'post',
      entityId: postId,
      summary: `${mode === 'draft' ? 'Saved draft' : mode === 'publish_now' ? 'Queued immediate publish' : 'Scheduled post'} "${(baseTitle || baseContent.slice(0, 60) || 'Untitled').trim()}" (${targets.map((t) => t.platform).join(', ')})`,
    });

    if (mode === 'publish_now') {
      // Trigger scheduler tick immediately in background
      void ctx.scheduler.tick();
    }

    const row = db.get<Record<string, unknown>>('SELECT * FROM posts WHERE id = ?', postId)!;
    sendJson(res, 201, { post: hydratePost(ctx, row), dstNote });
    return true;
  }

  // POST /api/posts/bulk (Bulk CSV/JSON scheduling)
  if (pathname === '/api/posts/bulk' && method === 'POST') {
    const user = requireAuth(ctx);
    const body = await readJsonBody<{
      workspaceId?: string;
      timezone?: string;
      items?: Array<{
        title?: string;
        content?: string;
        link?: string;
        hashtags?: string[];
        scheduledLocalIso?: string;
        platforms?: string[];
        subreddit?: string;
        flairText?: string;
      }>;
    }>(ctx.req);
    const ws = requireWorkspace(db, body.workspaceId);
    const tz = body.timezone && isValidTimeZone(body.timezone) ? body.timezone : ws.timezone;
    const items = Array.isArray(body.items) ? body.items : [];
    if (items.length === 0) throw new HttpError(400, 'No items provided for bulk scheduling.');
    if (items.length > 500) throw new HttpError(400, 'Batch size limit is 500 items per import (unlimited total posts).');

    const createdIds: string[] = [];
    const errors: Array<{ row: number; message: string }> = [];
    const accounts = db.all<{ id: string; platform: string; account_type: string }>(
      'SELECT id, platform, account_type FROM social_accounts WHERE workspace_id = ?',
      ws.id
    );

    const now = new Date().toISOString();
    items.forEach((item, idx) => {
      try {
        if (!item.scheduledLocalIso) throw new Error('Missing scheduledLocalIso.');
        const conv = localIsoToUtc(item.scheduledLocalIso, tz);
        const platforms = (item.platforms || []).map((p) => p.trim().toLowerCase()).filter((p) => Boolean(getAdapter(p)));
        if (platforms.length === 0) throw new Error('No valid platforms specified.');
        const postId = generateId('pst');
        db.transaction(() => {
          db.run(
            `INSERT INTO posts
             (id, workspace_id, title, base_content, base_link, hashtags_json, media_ids_json, status, scheduled_at_utc, scheduled_timezone, scheduled_local_iso, created_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, '[]', 'scheduled', ?, ?, ?, ?, ?, ?)`,
            postId,
            ws.id,
            (item.title || '').slice(0, 300),
            item.content || '',
            item.link || '',
            JSON.stringify(item.hashtags || []),
            conv.utcDate.toISOString(),
            tz,
            item.scheduledLocalIso!.slice(0, 16),
            user.id,
            now,
            now
          );
          for (const plat of platforms) {
            const acc = accounts.find((a) => a.platform === plat);
            if (!acc && plat === 'reddit' && !config.platforms.redditClientId) {
              throw new Error('Reddit requires approved legacy/enterprise API credentials.');
            }
            const adapter = getAdapter(plat)!;
            const opts: Record<string, unknown> = {};
            if (plat === 'reddit' && item.subreddit) {
              opts.subreddit = item.subreddit;
              if (item.flairText) opts.flairText = item.flairText;
              opts.postType = item.link ? 'link' : 'self';
            }
            const rowErrs = adapter.validateDraft
              ? adapter.validateDraft({
                  title: item.title || '',
                  caption: composeCaptionWithHashtags(item.content || '', item.hashtags || []),
                  link: item.link || '',
                  media: [],
                  options: opts,
                  config,
                })
              : [];
            if (rowErrs.length > 0) {
              throw new Error(`${adapter.capabilities.name}: ${rowErrs.join(' ')}`);
            }
            db.run(
              `INSERT INTO post_targets
               (id, post_id, workspace_id, account_id, platform, account_type, platform_options_json, idempotency_key, status, scheduled_at_utc, max_attempts, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', ?, ?, ?, ?)`,
              generateId('tgt'),
              postId,
              ws.id,
              acc?.id ?? null,
              plat,
              acc?.account_type ?? 'default',
              JSON.stringify(opts),
              `${postId}:${plat}:bulk:${idx}`,
              conv.utcDate.toISOString(),
              config.maxRetryAttempts,
              now,
              now
            );
          }
        });
        createdIds.push(postId);
      } catch (err) {
        errors.push({ row: idx + 1, message: err instanceof Error ? err.message : 'Invalid row' });
      }
    });

    logActivity(db, {
      workspaceId: ws.id,
      userId: user.id,
      action: 'post.bulk_imported',
      entityType: 'post',
      summary: `Bulk scheduled ${createdIds.length} post(s) (${errors.length} skipped).`,
    });
    sendJson(res, 200, { createdCount: createdIds.length, createdIds, errors });
    return true;
  }

  // Post item routes: /api/posts/:id[/action]
  const m = /^\/api\/posts\/([^/]+)(?:\/([a-z-]+))?$/.exec(pathname);
  if (!m) return false;
  const [, postId, sub] = m;
  const user = requireAuth(ctx);
  const existing = db.get<Record<string, unknown>>('SELECT * FROM posts WHERE id = ?', postId);
  if (!existing) throw new HttpError(404, 'Post not found.');

  if (!sub && method === 'GET') {
    sendJson(res, 200, { post: hydratePost(ctx, existing) });
    return true;
  }

  if (!sub && method === 'PATCH') {
    const body = await readJsonBody<PostBody>(ctx.req);
    const now = new Date().toISOString();
    const tz = body.scheduledTimezone && isValidTimeZone(body.scheduledTimezone)
      ? body.scheduledTimezone
      : String(existing.scheduled_timezone || 'America/New_York');
    const mode = body.mode;

    let scheduledUtc = existing.scheduled_at_utc as string | null;
    let scheduledLocalIso = existing.scheduled_local_iso as string | null;
    let dstNote: string | undefined;

    if (mode === 'publish_now') {
      const nowDate = new Date();
      scheduledUtc = nowDate.toISOString();
      scheduledLocalIso = formatLocalIso(utcToLocalParts(nowDate, tz));
    } else if (body.scheduledLocalIso) {
      const conv = localIsoToUtc(body.scheduledLocalIso, tz);
      scheduledUtc = conv.utcDate.toISOString();
      scheduledLocalIso = body.scheduledLocalIso.slice(0, 16);
      dstNote = conv.dstNote;
    }

    const baseTitle = body.title !== undefined ? body.title.slice(0, 300) : String(existing.title);
    const baseContent = body.baseContent !== undefined ? body.baseContent : String(existing.base_content);
    const baseLink = body.baseLink !== undefined ? body.baseLink.slice(0, 2000) : String(existing.base_link);
    const hashtags = body.hashtags !== undefined ? body.hashtags : JSON.parse(String(existing.hashtags_json || '[]'));
    const mediaIds = body.mediaIds !== undefined ? body.mediaIds : JSON.parse(String(existing.media_ids_json || '[]'));

    let patchChecks: Array<{ platform: string; warnings: string[]; estimatedCostMillicents: number }> = [];
    if (Array.isArray(body.targets)) {
      patchChecks = validateTargets(
        ctx,
        String(existing.workspace_id),
        { title: baseTitle, content: baseContent, link: baseLink, hashtags, mediaIds },
        body.targets,
        mode || (existing.status === 'draft' ? 'draft' : 'schedule')
      );
    }

    db.transaction(() => {
      db.run(
        `UPDATE posts SET title=?, base_content=?, base_link=?, hashtags_json=?, media_ids_json=?,
         scheduled_at_utc=?, scheduled_timezone=?, scheduled_local_iso=?, updated_at=? WHERE id=?`,
        baseTitle,
        baseContent,
        baseLink,
        JSON.stringify(hashtags),
        JSON.stringify(mediaIds),
        scheduledUtc,
        tz,
        scheduledLocalIso,
        now,
        postId
      );

      if (Array.isArray(body.targets)) {
        // Keep already-published and in-flight targets intact; replace editable targets cleanly.
        db.run(`DELETE FROM post_targets WHERE post_id = ? AND status NOT IN ('published', 'publishing', 'leased')`, postId);
        const effMode = mode || (existing.status === 'draft' ? 'draft' : 'schedule');
        for (let i = 0; i < body.targets.length; i++) {
          const tgt = body.targets[i];
          const lockedTarget = db.get<{ id: string }>(
            `SELECT id FROM post_targets
             WHERE post_id = ? AND platform = ? AND COALESCE(account_id, '') = COALESCE(?, '')
               AND status IN ('published', 'publishing', 'leased')`,
            postId,
            tgt.platform,
            tgt.accountId ?? null
          );
          if (lockedTarget) continue;
          let accountId: string | null = null;
          if (tgt.accountId) {
            const acc = db.get<{ id: string }>(
              'SELECT id FROM social_accounts WHERE id = ? AND workspace_id = ? AND platform = ?',
              tgt.accountId,
              String(existing.workspace_id),
              tgt.platform
            );
            if (!acc) throw new HttpError(400, `Account not found in workspace for ${tgt.platform}.`);
            accountId = acc.id;
          }
          const st = effMode === 'draft' ? 'draft' : 'scheduled';
          const est = patchChecks[i]?.estimatedCostMillicents ?? 0;
          db.run(
            `INSERT INTO post_targets
             (id, post_id, workspace_id, account_id, platform, account_type, caption_override, title_override, hashtags_override_json, link_override, media_ids_override_json, platform_options_json, idempotency_key, status, scheduled_at_utc, max_attempts, estimated_cost_millicents, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            generateId('tgt'),
            postId,
            String(existing.workspace_id),
            accountId,
            tgt.platform,
            tgt.accountType || 'default',
            tgt.captionOverride ?? null,
            tgt.titleOverride ?? null,
            tgt.hashtagsOverride ? JSON.stringify(tgt.hashtagsOverride) : null,
            tgt.linkOverride ?? null,
            tgt.mediaIdsOverride ? JSON.stringify(tgt.mediaIdsOverride) : null,
            JSON.stringify(tgt.platformOptions || {}),
            `${postId}:${tgt.platform}:${accountId || 'manual'}:${Date.now()}:${i}`,
            st,
            scheduledUtc,
            config.maxRetryAttempts,
            est,
            now,
            now
          );
        }
      } else if (scheduledUtc) {
        db.run(
          `UPDATE post_targets SET scheduled_at_utc = ?,
           status = CASE WHEN ? IN ('schedule', 'publish_now') AND status = 'draft' THEN 'scheduled' ELSE status END,
           updated_at = ?
           WHERE post_id = ? AND status IN ('scheduled', 'draft')`,
          scheduledUtc,
          mode || '',
          now,
          postId
        );
      }
      recomputeParentPostStatus(db, postId);
    });

    if (mode === 'publish_now') void ctx.scheduler.tick();
    const updated = db.get<Record<string, unknown>>('SELECT * FROM posts WHERE id = ?', postId)!;
    sendJson(res, 200, { post: hydratePost(ctx, updated), dstNote });
    return true;
  }

  // Drag-and-drop reschedule endpoint: POST /api/posts/:id/reschedule
  if (sub === 'reschedule' && method === 'POST') {
    const editableCount = db.get<{ c: number }>(
      `SELECT COUNT(*) AS c FROM post_targets WHERE post_id = ? AND status IN ('draft','scheduled')`,
      postId
    )?.c ?? 0;
    const totalCount = db.get<{ c: number }>('SELECT COUNT(*) AS c FROM post_targets WHERE post_id = ?', postId)?.c ?? 0;
    if (totalCount > 0 && editableCount === 0) {
      throw new HttpError(400, 'Cannot reschedule a published, active, or failed post. Open it to edit or retry.');
    }
    const body = await readJsonBody<{ scheduledLocalIso?: string; scheduledTimezone?: string }>(ctx.req);
    if (!body.scheduledLocalIso) throw new HttpError(400, 'scheduledLocalIso is required.');
    const tz = body.scheduledTimezone && isValidTimeZone(body.scheduledTimezone)
      ? body.scheduledTimezone
      : String(existing.scheduled_timezone || 'America/New_York');
    const conv = localIsoToUtc(body.scheduledLocalIso, tz);
    const now = new Date().toISOString();
    db.transaction(() => {
      db.run(
        `UPDATE posts SET scheduled_at_utc=?, scheduled_timezone=?, scheduled_local_iso=?, updated_at=? WHERE id=?`,
        conv.utcDate.toISOString(),
        tz,
        body.scheduledLocalIso!.slice(0, 16),
        now,
        postId
      );
      db.run(
        `UPDATE post_targets SET scheduled_at_utc=?, next_retry_at_utc=NULL,
         status=CASE WHEN status='draft' THEN 'scheduled' ELSE status END, updated_at=?
         WHERE post_id=? AND status IN ('draft','scheduled')`,
        conv.utcDate.toISOString(),
        now,
        postId
      );
      recomputeParentPostStatus(db, postId);
    });
    logActivity(db, {
      workspaceId: String(existing.workspace_id),
      userId: user.id,
      action: 'post.rescheduled',
      entityType: 'post',
      entityId: postId,
      summary: `Rescheduled post to ${body.scheduledLocalIso.slice(0, 16)} (${tz})`,
    });
    const updated = db.get<Record<string, unknown>>('SELECT * FROM posts WHERE id = ?', postId)!;
    sendJson(res, 200, { post: hydratePost(ctx, updated), dstNote: conv.dstNote });
    return true;
  }

  // Duplicate post into draft
  if (sub === 'duplicate' && method === 'POST') {
    const newId = generateId('pst');
    const now = new Date().toISOString();
    db.transaction(() => {
      db.run(
        `INSERT INTO posts
         (id, workspace_id, title, base_content, base_link, hashtags_json, media_ids_json, status, scheduled_at_utc, scheduled_timezone, scheduled_local_iso, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', NULL, ?, NULL, ?, ?, ?)`,
        newId,
        String(existing.workspace_id),
        existing.title ? `${existing.title} (Copy)` : '',
        String(existing.base_content),
        String(existing.base_link),
        String(existing.hashtags_json),
        String(existing.media_ids_json),
        String(existing.scheduled_timezone),
        user.id,
        now,
        now
      );
      const oldTargets = db.all<Record<string, unknown>>('SELECT * FROM post_targets WHERE post_id = ?', postId);
      oldTargets.forEach((t, i) => {
        db.run(
          `INSERT INTO post_targets
           (id, post_id, workspace_id, account_id, platform, account_type, caption_override, title_override, hashtags_override_json, link_override, media_ids_override_json, platform_options_json, idempotency_key, status, max_attempts, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?)`,
          generateId('tgt'),
          newId,
          String(existing.workspace_id),
          t.account_id as string | null,
          String(t.platform),
          String(t.account_type),
          t.caption_override as string | null,
          t.title_override as string | null,
          t.hashtags_override_json as string | null,
          t.link_override as string | null,
          t.media_ids_override_json as string | null,
          String(t.platform_options_json || '{}'),
          `${newId}:${t.platform}:dup:${i}`,
          config.maxRetryAttempts,
          now,
          now
        );
      });
    });
    const created = db.get<Record<string, unknown>>('SELECT * FROM posts WHERE id = ?', newId)!;
    sendJson(res, 201, { post: hydratePost(ctx, created) });
    return true;
  }

  if (!sub && method === 'DELETE') {
    db.run('DELETE FROM posts WHERE id = ?', postId);
    logActivity(db, {
      workspaceId: String(existing.workspace_id),
      userId: user.id,
      action: 'post.deleted',
      entityType: 'post',
      entityId: postId,
      summary: `Deleted post "${String(existing.title || '').slice(0, 60)}"`,
    });
    sendJson(res, 200, { ok: true });
    return true;
  }

  return false;
}
