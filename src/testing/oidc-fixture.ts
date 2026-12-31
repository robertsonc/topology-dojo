/** Local provider stand-ins for the real Worker. The authorization "code"
 * carries a signed test ID token and expected challenge. No network access. */
import {
  exportJWK,
  exportPKCS8,
  generateKeyPair,
  SignJWT,
  type JWTPayload,
} from 'jose';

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
  const appleKey = await exportJWK(apple.publicKey);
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
  const shim = `
    import {base64url, importJWK,jwtVerify} from 'jose';
    globalThis.fetch = async (input,init) => {
      const url=String(input);
      if (['https://www.googleapis.com/oauth2/v3/certs','https://appleid.apple.com/auth/keys','https://login.microsoftonline.com/common/discovery/v2.0/keys'].includes(url)){
        const key=${JSON.stringify(publicKey)};
        return Response.json({keys:[
          {...key,kid:'test',issuer:'https://login.microsoftonline.com/{tenantid}/v2.0'},
          {...key,kid:'restricted',issuer:'https://login.microsoftonline.com/00000000-0000-0000-0000-000000000000/v2.0'},
        ]});
      }
      const provider = {
        'https://oauth2.googleapis.com/token':'google',
        'https://appleid.apple.com/auth/token':'apple',
        'https://login.microsoftonline.com/common/oauth2/v2.0/token':'microsoft',
      }[url];
      if(!provider) throw new Error('unexpected upstream');
      const p=new URLSearchParams(init.body);
      const {challenge,token}=JSON.parse(p.get('code'));
      if(init.method!=='POST' || p.get('grant_type')!=='authorization_code' ||
        p.get('client_id')!==provider+'-client' || p.get('redirect_uri')!=='http://worker.test/callback/'+provider)
        throw new Error('bad exchange');
      if(provider==='apple'){
        const {protectedHeader}=await jwtVerify(p.get('client_secret'),await importJWK(${JSON.stringify(appleKey)},'ES256'),{
          algorithms:['ES256'],issuer:'team-id',subject:'apple-client',audience:'https://appleid.apple.com', requiredClaims:['exp','iat']
        });
        if(protectedHeader.kid!=='key-id') throw new Error('bad Apple key');
      }else{
        const actual=base64url.encode(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(p.get('code_verifier')))));
        if(challenge!==actual || p.get('client_secret')!==provider+'-secret') throw new Error('bad PKCE or secret');
      }
      return Response.json({id_token:token});
    };
  `;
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
  return { vars, shim, code };
}
