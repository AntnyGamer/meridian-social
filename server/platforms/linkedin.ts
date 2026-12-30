import fs from 'node:fs';
import type { AppConfig } from '../config.js';
import { classifyHttpFailure, safeFetch } from './http.js';
import {
  composeCaptionWithHashtags,
  PlatformError,
  type AnalyticsItem,
  type DecryptedAccount,
  type OAuthCallbackResult,
  type OAuthStartParams,
  type PlatformAdapter,
  type PublishInput,
  type PublishResult,
} from './types.js';

function liHeaders(config: AppConfig, accessToken: string, contentType?: string): Record<string, string> {
  const h: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    'LinkedIn-Version': config.platforms.linkedinApiVersion,
    'X-Restli-Protocol-Version': '2.0.0',
  };
  if (contentType) h['Content-Type'] = contentType;
  return h;
}

export const linkedinAdapter: PlatformAdapter = {
  capabilities: {
    id: 'linkedin',
    name: 'LinkedIn',
    supportTier: 'dev_mode_free',
    tierLabel: 'Free · Personal Instant / Org Gated',
    authMode: 'oauth2',
    maxTextLength: 3000,
    maxImages: 20,
    maxVideoSizeMb: 200,
    supportsTextOnly: true,
    supportsImages: true,
    supportsCarousel: true,
    supportsVideo: false,
    supportsLink: true,
    supportsTitle: false,
    supportsAnalytics: true,
    supportsTokenRefresh: false,
    tokenLifespanNote: 'Self-serve personal tokens expire after 60 days with no programmatic refresh token. Scheduler warns you 10 days before expiry.',
    apiCostNote: '$0 — Free LinkedIn REST Posts API.',
    approvalNote: 'Personal profile ("Share on LinkedIn"): instant self-serve approval. Organization pages: requires Community Management API approval (set LINKEDIN_ORG_ENABLED=true).',
    rateLimitNote: '~150 requests/member/day (personal), stricter in Community Management dev tier.',
    verificationStatus: 'mock_tested',
  },

  isConfigured: (cfg) => Boolean(cfg.platforms.linkedinClientId && cfg.platforms.linkedinClientSecret),
  missingConfigKeys: (cfg) => [
    ...(!cfg.platforms.linkedinClientId ? ['LINKEDIN_CLIENT_ID'] : []),
    ...(!cfg.platforms.linkedinClientSecret ? ['LINKEDIN_CLIENT_SECRET'] : []),
  ],

  getAuthorizationUrl(config: AppConfig, params: OAuthStartParams): string {
    const scopes = ['openid', 'profile', 'email', 'w_member_social'];
    if (params.accountType === 'organization' && config.platforms.linkedinOrgEnabled) {
      scopes.push('w_organization_social', 'r_organization_social', 'rw_organization_admin');
    }
    const u = new URL('https://www.linkedin.com/oauth/v2/authorization');
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('client_id', config.platforms.linkedinClientId);
    u.searchParams.set('redirect_uri', params.redirectUri);
    u.searchParams.set('state', params.state);
    u.searchParams.set('scope', scopes.join(' '));
    return u.toString();
  },

  async exchangeOAuthCode(config, { code, redirectUri, accountType }): Promise<OAuthCallbackResult> {
    const tokRes = await safeFetch('https://www.linkedin.com/oauth/v2/accessToken', {
      method: 'POST',
      platformName: 'LinkedIn OAuth',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        client_id: config.platforms.linkedinClientId,
        client_secret: config.platforms.linkedinClientSecret,
      }).toString(),
    });
    if (!tokRes.ok) throw classifyHttpFailure('LinkedIn OAuth', tokRes);
    const tok = tokRes.json as Record<string, unknown>;
    const accessToken = String(tok.access_token || '');
    const expiresIn = Number(tok.expires_in || 60 * 86400);
    const expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();

    const accounts: OAuthCallbackResult['accounts'] = [];

    if (accountType === 'organization' && config.platforms.linkedinOrgEnabled) {
      const aclRes = await safeFetch(
        'https://api.linkedin.com/rest/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED',
        { platformName: 'LinkedIn Organizations', headers: liHeaders(config, accessToken) }
      );
      if (!aclRes.ok) {
        throw classifyHttpFailure(
          'LinkedIn Organizations',
          aclRes,
          'Organization page access requires LinkedIn Community Management API approval.'
        );
      }
      const elements = ((aclRes.json as Record<string, unknown>)?.elements || []) as Array<Record<string, unknown>>;
      for (const el of elements) {
        const orgUrn = String(el.organization || '');
        const orgId = orgUrn.split(':').pop() || orgUrn;
        let orgName = `LinkedIn Organization ${orgId}`;
        try {
          const infoRes = await safeFetch(
            `https://api.linkedin.com/rest/organizations/${encodeURIComponent(orgId)}`,
            { platformName: 'LinkedIn Org Info', headers: liHeaders(config, accessToken) }
          );
          if (infoRes.ok && infoRes.json && typeof infoRes.json === 'object') {
            const j = infoRes.json as Record<string, unknown>;
            if (typeof j.localizedName === 'string') orgName = j.localizedName;
          }
        } catch {
          // fallback name
        }
        accounts.push({
          accountType: 'organization',
          externalId: orgId,
          handle: orgUrn,
          displayName: orgName,
          accessToken,
          refreshToken: typeof tok.refresh_token === 'string' ? tok.refresh_token : null,
          tokenExpiresAt: expiresAt,
          scopes: String(tok.scope || ''),
          metadata: { authorUrn: `urn:li:organization:${orgId}` },
        });
      }
      if (accounts.length === 0) {
        throw new PlatformError({
          kind: 'validation',
          code: 'no_linkedin_orgs',
          message: 'No approved LinkedIn organization pages found where you are an Administrator.',
          actionableHint: 'Verify your role as Super/Content Admin on the LinkedIn Company Page.',
        });
      }
      return { accounts };
    }

    // Personal profile via OpenID Connect userinfo
    const meRes = await safeFetch('https://api.linkedin.com/v2/userinfo', {
      platformName: 'LinkedIn Profile',
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!meRes.ok) throw classifyHttpFailure('LinkedIn Profile', meRes);
    const me = meRes.json as Record<string, unknown>;
    const sub = String(me.sub || '');
    return {
      accounts: [
        {
          accountType: 'personal',
          externalId: sub,
          handle: String(me.email || me.name || sub),
          displayName: String(me.name || 'LinkedIn Profile'),
          avatarUrl: typeof me.picture === 'string' ? me.picture : undefined,
          accessToken,
          refreshToken: typeof tok.refresh_token === 'string' ? tok.refresh_token : null,
          tokenExpiresAt: expiresAt,
          scopes: String(tok.scope || 'openid profile email w_member_social'),
          metadata: { authorUrn: `urn:li:person:${sub}` },
        },
      ],
    };
  },

  validateDraft({ caption, media }) {
    const errors: string[] = [];
    if (!caption.trim() && media.length === 0) errors.push('LinkedIn requires text or media.');
    if (caption.length > 3000) errors.push(`LinkedIn commentary limit is 3,000 characters (currently ${caption.length}).`);
    if (media.some((m) => m.kind === 'video')) {
      errors.push('LinkedIn video upload is not yet implemented in this build; attach image(s), a PDF document, or a link.');
    }
    const imgs = media.filter((m) => m.kind === 'image');
    const docs = media.filter((m) => m.kind === 'document');
    if (imgs.length > 20) errors.push('LinkedIn supports up to 20 images per post.');
    if (docs.length > 1) errors.push('LinkedIn supports at most 1 PDF document per post.');
    if (imgs.length > 0 && docs.length > 0) errors.push('LinkedIn does not allow mixing images and a PDF document in the same post.');
    return errors;
  },

  async publish(config: AppConfig, account: DecryptedAccount, input: PublishInput): Promise<PublishResult> {
    const author =
      account.accountType === 'organization'
        ? `urn:li:organization:${account.externalId}`
        : `urn:li:person:${account.externalId}`;
    const commentary = composeCaptionWithHashtags(input.caption, input.hashtags).slice(0, 3000);
    const visibility = input.options.visibility === 'CONNECTIONS' ? 'CONNECTIONS' : 'PUBLIC';

    const images = input.media
      .map((m, i) => ({ asset: m, filePath: input.mediaFilePaths[i] }))
      .filter((x) => x.asset.kind === 'image');
    const docs = input.media
      .map((m, i) => ({ asset: m, filePath: input.mediaFilePaths[i] }))
      .filter((x) => x.asset.kind === 'document');

    let content: Record<string, unknown> | undefined;

    if (images.length > 0) {
      const uploadedUrns: string[] = [];
      for (const img of images) {
        const initRes = await safeFetch('https://api.linkedin.com/rest/images?action=initializeUpload', {
          method: 'POST',
          platformName: 'LinkedIn Image Init',
          headers: liHeaders(config, account.accessToken, 'application/json'),
          body: JSON.stringify({ initializeUploadRequest: { owner: author } }),
        });
        if (!initRes.ok) throw classifyHttpFailure('LinkedIn Image Init', initRes);
        const val = ((initRes.json as Record<string, unknown>)?.value || {}) as Record<string, unknown>;
        const uploadUrl = String(val.uploadUrl || '');
        const imageUrn = String(val.image || '');
        const buf = fs.readFileSync(img.filePath);
        const putRes = await safeFetch(uploadUrl, {
          method: 'PUT',
          platformName: 'LinkedIn Image Upload',
          // Do NOT send LinkedIn Bearer token to presigned S3/Azure upload URLs!
          headers: { 'Content-Type': img.asset.mime_type },
          body: buf,
          timeoutMs: 60_000,
        });
        if (!putRes.ok) throw classifyHttpFailure('LinkedIn Image Upload', putRes);
        uploadedUrns.push(imageUrn);
      }

      if (uploadedUrns.length === 1) {
        content = {
          media: {
            id: uploadedUrns[0],
            altText: (images[0].asset.alt_text || input.title || '').slice(0, 300),
          },
        };
      } else {
        content = {
          multiImage: {
            images: uploadedUrns.map((id, i) => ({
              id,
              altText: (images[i].asset.alt_text || '').slice(0, 300),
            })),
          },
        };
      }
    } else if (docs.length === 1) {
      const doc = docs[0];
      const initRes = await safeFetch('https://api.linkedin.com/rest/documents?action=initializeUpload', {
        method: 'POST',
        platformName: 'LinkedIn Document Init',
        headers: liHeaders(config, account.accessToken, 'application/json'),
        body: JSON.stringify({ initializeUploadRequest: { owner: author } }),
      });
      if (!initRes.ok) throw classifyHttpFailure('LinkedIn Document Init', initRes);
      const val = ((initRes.json as Record<string, unknown>)?.value || {}) as Record<string, unknown>;
      const putRes = await safeFetch(String(val.uploadUrl || ''), {
        method: 'PUT',
        platformName: 'LinkedIn Document Upload',
        // Do NOT send LinkedIn Bearer token to presigned S3/Azure upload URLs!
        headers: { 'Content-Type': doc.asset.mime_type },
        body: fs.readFileSync(doc.filePath),
        timeoutMs: 90_000,
      });
      if (!putRes.ok) throw classifyHttpFailure('LinkedIn Document Upload', putRes);
      content = {
        media: {
          id: String(val.document || ''),
          title: (input.title || doc.asset.filename_orig).slice(0, 200),
        },
      };
    } else if (input.link) {
      content = {
        article: {
          source: input.link,
          title: (input.title || input.link).slice(0, 200),
          description: commentary.slice(0, 250),
        },
      };
    }

    const payload: Record<string, unknown> = {
      author,
      commentary,
      visibility,
      distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
      lifecycleState: 'PUBLISHED',
      isReshareDisabledByAuthor: false,
    };
    if (content) payload.content = content;

    input.markFinalPublishStarted();
    const res = await safeFetch('https://api.linkedin.com/rest/posts', {
      method: 'POST',
      platformName: 'LinkedIn Posts',
      headers: liHeaders(config, account.accessToken, 'application/json'),
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      throw classifyHttpFailure(
        'LinkedIn Posts',
        res,
        account.accountType === 'organization'
          ? 'Verify your app has approved Community Management API access for this organization.'
          : 'LinkedIn personal tokens expire after 60 days — reconnect in Accounts if expired.'
      );
    }
    const postUrn = res.headers.get('x-restli-id') || String((res.json as Record<string, unknown> | null)?.id || '');
    return {
      remotePostId: postUrn,
      remotePostUrl: postUrn ? `https://www.linkedin.com/feed/update/${encodeURIComponent(postUrn)}/` : 'https://www.linkedin.com/feed/',
    };
  },

  async fetchAnalytics(config: AppConfig, account: DecryptedAccount): Promise<AnalyticsItem[]> {
    // Organization page analytics require Community Management API approval; personal profiles do not expose analytics via free API.
    if (account.accountType !== 'organization') return [];
    const orgUrn = `urn:li:organization:${account.externalId}`;
    const today = new Date().toISOString().slice(0, 10);
    const items: AnalyticsItem[] = [];

    const fRes = await safeFetch(
      `https://api.linkedin.com/rest/networkSizes/${encodeURIComponent(orgUrn)}?edgeType=COMPANY_FOLLOWED_BY_MEMBER`,
      { platformName: 'LinkedIn Org Followers', headers: liHeaders(config, account.accessToken) }
    );
    let followers: number | null = null;
    if (fRes.ok && fRes.json && typeof fRes.json === 'object') {
      followers = Number((fRes.json as Record<string, unknown>).firstDegreeSize ?? 0);
    }

    const statsRes = await safeFetch(
      `https://api.linkedin.com/rest/organizationalEntityShareStatistics?q=organizationalEntity&organizationalEntity=${encodeURIComponent(orgUrn)}`,
      { platformName: 'LinkedIn Org Analytics', headers: liHeaders(config, account.accessToken) }
    );
    if (statsRes.ok && statsRes.json && typeof statsRes.json === 'object') {
      const elements = ((statsRes.json as Record<string, unknown>).elements || []) as Array<Record<string, unknown>>;
      const total = ((elements[0]?.totalShareStatistics) || {}) as Record<string, unknown>;
      items.push({
        remotePostId: '__account__',
        metricDate: today,
        publishedAtUtc: null,
        impressions: Number(total.impressionCount || 0),
        reach: Number(total.uniqueImpressionsCount || 0),
        views: Number(total.impressionCount || 0),
        likes: Number(total.likeCount || 0),
        comments: Number(total.commentCount || 0),
        shares: Number(total.shareCount || 0),
        saves: 0,
        clicks: Number(total.clickCount || 0),
        followers,
      });
    }
    return items;
  },
};
