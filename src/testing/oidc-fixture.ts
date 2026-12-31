/** Local provider stand-ins for the real Worker. The authorization "code"
 * carries a signed test ID token and expected challenge. No network access. */
import {
  base64url,
  jwtVerify,
  exportJWK,
  exportPKCS8,
  generateKeyPair,
  SignJWT,
  type JWTPayload,
} from 'jose';

import { type Request, Response } from 'miniflare';

const tenant = '11111111-2222-3333-4444-555555555555';
const issuers = {
  google: 'https://accounts.google.com',
  apple: 'https://appleid.apple.com',
  microsoft: 'https://login.microsoftonline.com/' + tenant + '/v2.0',
};

export async function oidcFixture() {
  const signing = await generateKeyPair('RS256');
  const apple = await generateKeyPair('ES256', { extractable: true });
  const publicKey = await exportJWK(signing.publicKey);

  const vars = {
    GOOGLE_CLIENT_ID: 'google-client',
    GOOGLE_CLIENT_SECRET: 'google-secret',
    MICROSOFT_CLIENT_ID: 'microsoft-client',
    MICROSOFT_CLIENT_SECRET: 'microsoft-secret',
    APPLE_CLIENT_ID: 'apple-client',
    APPLE_KEY_ID: 'key-id',
    APPLE_TEAM_ID: 'team-id',
    APPLE_PRIVATE_KEY: await exportPKCS8(apple.privateKey),
  };
  // Never replace globalThis.fetch in the Worker. workerd must validate the
  // request options and handle redirects before we see a subrequest here.
  let followedRedirects = 0;
  async function outboundService(request: Request) {
    const url = request.url;
    if (url === 'https://redirect.example/') {
      followedRedirects++;
      return new Response(null, { status: 400 });
    }
    if (url === 'https://github.com/login/oauth/access_token') {
      const { code } = (await request.json()) as { code: string };
      const m = /^user-(\d+)$/.exec(code);
      return Response.json(
        m ? { access_token: 'gh-' + m[1] } : { error: 'bad_verification_code' },
      );
    }
    if (url === 'https://api.github.com/user') {
      const m = /^Bearer gh-(\d+)$/.exec(
        request.headers.get('authorization') ?? '',
      );
      if (!m) return new Response('{}', { status: 401 });
      const id = Number(m[1]);
      if (id === 9999)
        return Response.redirect('https://redirect.example/', 307);
      return Response.json({ id, login: 'user' + id, name: 'User ' + id });
    }
    if (
      [
        'https://www.googleapis.com/oauth2/v3/certs',
        'https://appleid.apple.com/auth/keys',
        'https://login.microsoftonline.com/common/discovery/v2.0/keys',
      ].includes(url)
    ) {
      return Response.json({
        keys: [
          {
            ...publicKey,
            kid: 'test',
            issuer: 'https://login.microsoftonline.com/{tenantid}/v2.0',
          },
          {
            ...publicKey,
            kid: 'restricted',
            issuer:
              'https://login.microsoftonline.com/00000000-0000-0000-0000-000000000000/v2.0',
          },
        ],
      });
    }
    const provider = {
      'https://oauth2.googleapis.com/token': 'google',
      'https://appleid.apple.com/auth/token': 'apple',
      'https://login.microsoftonline.com/common/oauth2/v2.0/token': 'microsoft',
    }[url];
    if (!provider) throw new Error('unexpected upstream');
    const p = new URLSearchParams(await request.text());
    if (p.get('code') === 'redirect')
      return Response.redirect('https://redirect.example/', 307);
    const { challenge, token } = JSON.parse(p.get('code')!);
    if (
      request.method !== 'POST' ||
      p.get('grant_type') !== 'authorization_code' ||
      p.get('client_id') !== provider + '-client' ||
      p.get('redirect_uri') !== 'http://worker.test/callback/' + provider
    )
      throw new Error('bad exchange');
    if (provider === 'apple') {
      const { protectedHeader } = await jwtVerify(
        p.get('client_secret')!,
        apple.publicKey,
        {
          algorithms: ['ES256'],
          issuer: 'team-id',
          subject: 'apple-client',
          audience: 'https://appleid.apple.com',
          requiredClaims: ['exp', 'iat'],
        },
      );
      if (protectedHeader.kid !== 'key-id') throw new Error('bad Apple key');
    } else {
      const actual = base64url.encode(
        new Uint8Array(
          await crypto.subtle.digest(
            'SHA-256',
            new TextEncoder().encode(p.get('code_verifier')!),
          ),
        ),
      );
      if (
        challenge !== actual ||
        p.get('client_secret') !== provider + '-secret'
      )
        throw new Error('bad PKCE or secret');
    }
    return Response.json({ id_token: token });
  }
  async function code(url: URL, override: JWTPayload = {}, kid = 'test') {
    const q = url.searchParams;
    const provider = q.get('client_id')!.split('-')[0] as keyof typeof issuers;
    const now = Math.floor(Date.now() / 1000);
    const token = await new SignJWT({
      sub: '42',
      iss: issuers[provider],
      aud: provider + '-client',
      nonce: q.get('nonce'),
      exp: now + 300,
      iat: now,
      ...(provider === 'microsoft' ? { tid: tenant } : {}),
      ...(provider === 'apple' ? {} : { name: 'Test User' }),
      ...override,
    })
      .setProtectedHeader({ alg: 'RS256', kid })
      .sign(signing.privateKey);
    return JSON.stringify({ token, challenge: q.get('code_challenge') });
  }
  return {
    vars,
    outboundService,
    code,
    get followedRedirects() {
      return followedRedirects;
    },
  };
}
