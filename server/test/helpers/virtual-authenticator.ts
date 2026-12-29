import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';

/**
 * Minimal deterministic CBOR encoder for WebAuthn attestationObject and COSE EC2 P-256 keys.
 * Used strictly in tests to produce real cryptographic WebAuthn payloads with zero extra deps.
 */
function encodeCborHeader(majorType: number, length: number): Buffer {
  const mt = majorType << 5;
  if (length < 24) {
    return Buffer.from([mt | length]);
  }
  if (length <= 0xff) {
    return Buffer.from([mt | 24, length]);
  }
  if (length <= 0xffff) {
    const buf = Buffer.alloc(3);
    buf[0] = mt | 25;
    buf.writeUInt16BE(length, 1);
    return buf;
  }
  const buf = Buffer.alloc(5);
  buf[0] = mt | 26;
  buf.writeUInt32BE(length, 1);
  return buf;
}

function encodeCborInt(value: number): Buffer {
  if (value >= 0) {
    return encodeCborHeader(0, value);
  }
  return encodeCborHeader(1, -1 - value);
}

function encodeCborBytes(bytes: Buffer): Buffer {
  return Buffer.concat([encodeCborHeader(2, bytes.length), bytes]);
}

function encodeCborText(text: string): Buffer {
  const bytes = Buffer.from(text, 'utf8');
  return Buffer.concat([encodeCborHeader(3, bytes.length), bytes]);
}

function encodeCborMap(entries: Array<[Buffer, Buffer]>): Buffer {
  return Buffer.concat([
    encodeCborHeader(5, entries.length),
    ...entries.flatMap(([k, v]) => [k, v]),
  ]);
}

function buildAttestationObjectNone(authData: Buffer): Buffer {
  return encodeCborMap([
    [encodeCborText('fmt'), encodeCborText('none')],
    [encodeCborText('attStmt'), encodeCborMap([])],
    [encodeCborText('authData'), encodeCborBytes(authData)],
  ]);
}

function buildCoseEs256PublicKey(publicKey: KeyObject): Buffer {
  const jwk = publicKey.export({ format: 'jwk' });
  if (!jwk.x || !jwk.y) {
    throw new Error('Failed to export P-256 public key coordinates');
  }
  const x = Buffer.from(jwk.x, 'base64url');
  const y = Buffer.from(jwk.y, 'base64url');

  // COSE EC2 P-256 key (RFC 8152): kty=2 (EC2), alg=-7 (ES256), crv=1 (P-256), x, y
  return encodeCborMap([
    [encodeCborInt(1), encodeCborInt(2)],
    [encodeCborInt(3), encodeCborInt(-7)],
    [encodeCborInt(-1), encodeCborInt(1)],
    [encodeCborInt(-2), encodeCborBytes(x)],
    [encodeCborInt(-3), encodeCborBytes(y)],
  ]);
}

function sha256(data: string | Buffer): Buffer {
  return createHash('sha256').update(data).digest();
}

export class VirtualAuthenticator {
  readonly credentialId: Buffer;
  readonly credentialIdBase64Url: string;
  readonly privateKey: KeyObject;
  readonly publicKey: KeyObject;
  readonly userHandle: Buffer;
  counter = 0;

  constructor(userHandle = 'virtual-user-handle') {
    const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.privateKey = pair.privateKey;
    this.publicKey = pair.publicKey;
    this.credentialId = randomBytes(32);
    this.credentialIdBase64Url = this.credentialId.toString('base64url');
    this.userHandle = Buffer.from(userHandle, 'utf8');
  }

  createRegistrationResponse(input: {
    challenge: string;
    origin: string;
    rpId: string;
    userVerified?: boolean;
    backedUp?: boolean;
    counter?: number;
  }): RegistrationResponseJSON {
    const userVerified = input.userVerified ?? true;
    const backedUp = input.backedUp ?? true;
    const counter = input.counter ?? this.counter;
    this.counter = counter;

    const rpIdHash = sha256(input.rpId);
    // Flags: UP (0x01) | UV (0x04) | BE (0x08) | BS (0x10) | AT (0x40)
    let flags = 0x01 | 0x40 | 0x08;
    if (userVerified) flags |= 0x04;
    if (backedUp) flags |= 0x10;

    const signCountBuf = Buffer.alloc(4);
    signCountBuf.writeUInt32BE(counter, 0);

    const aaguid = Buffer.alloc(16, 0);
    const credIdLenBuf = Buffer.alloc(2);
    credIdLenBuf.writeUInt16BE(this.credentialId.length, 0);
    const cosePublicKey = buildCoseEs256PublicKey(this.publicKey);

    const authData = Buffer.concat([
      rpIdHash,
      Buffer.from([flags]),
      signCountBuf,
      aaguid,
      credIdLenBuf,
      this.credentialId,
      cosePublicKey,
    ]);

    const attestationObject = buildAttestationObjectNone(authData);
    const clientDataJSON = Buffer.from(
      JSON.stringify({
        type: 'webauthn.create',
        challenge: input.challenge,
        origin: input.origin,
        crossOrigin: false,
      }),
      'utf8',
    );

    return {
      id: this.credentialIdBase64Url,
      rawId: this.credentialIdBase64Url,
      type: 'public-key',
      authenticatorAttachment: 'platform',
      clientExtensionResults: {},
      response: {
        clientDataJSON: clientDataJSON.toString('base64url'),
        attestationObject: attestationObject.toString('base64url'),
        transports: ['internal'],
      },
    };
  }

  createAuthenticationResponse(input: {
    challenge: string;
    origin: string;
    rpId: string;
    userVerified?: boolean;
    backedUp?: boolean;
    counter?: number;
  }): AuthenticationResponseJSON {
    const userVerified = input.userVerified ?? true;
    const backedUp = input.backedUp ?? true;
    const nextCounter = input.counter ?? this.counter + 1;
    this.counter = nextCounter;

    const rpIdHash = sha256(input.rpId);
    // Flags: UP (0x01) | UV (0x04) | BE (0x08) | BS (0x10)
    let flags = 0x01 | 0x08;
    if (userVerified) flags |= 0x04;
    if (backedUp) flags |= 0x10;

    const signCountBuf = Buffer.alloc(4);
    signCountBuf.writeUInt32BE(nextCounter, 0);

    const authenticatorData = Buffer.concat([rpIdHash, Buffer.from([flags]), signCountBuf]);
    const clientDataJSON = Buffer.from(
      JSON.stringify({
        type: 'webauthn.get',
        challenge: input.challenge,
        origin: input.origin,
        crossOrigin: false,
      }),
      'utf8',
    );

    const signedData = Buffer.concat([authenticatorData, sha256(clientDataJSON)]);
    const signature = sign('sha256', signedData, this.privateKey);

    return {
      id: this.credentialIdBase64Url,
      rawId: this.credentialIdBase64Url,
      type: 'public-key',
      authenticatorAttachment: 'platform',
      clientExtensionResults: {},
      response: {
        clientDataJSON: clientDataJSON.toString('base64url'),
        authenticatorData: authenticatorData.toString('base64url'),
        signature: signature.toString('base64url'),
        userHandle: this.userHandle.toString('base64url'),
      },
    };
  }
}
