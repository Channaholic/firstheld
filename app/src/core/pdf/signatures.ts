/**
 * Client-side inspection of existing PDF signatures (PAdES / CMS), using PKI.js.
 *
 * WHAT THIS CHECKS
 *   - the CMS signature is mathematically valid over the bytes covered by /ByteRange
 *     (incl. the messageDigest attribute) — "integrity";
 *   - whether bytes were appended after the last signature (incremental updates);
 *   - signer certificate subject/issuer/validity, self-signed?, QcStatement present?;
 *   - document timestamps (ETSI.RFC3161): TSA signature + message imprint.
 *
 * WHAT THIS DOES NOT CHECK (and the UI must say so)
 *   - certificate chain trust against the EU Trusted Lists / Adobe AATL (not fetchable from a
 *     browser: no CORS) — trust is reported as "not evaluated";
 *   - revocation (OCSP/CRL), long-term validation, signature policies;
 *   - i.e. this is NOT an eIDAS (ETSI EN 319 102-1) qualified-signature validation.
 *   The signing time inside the CMS is the signer's own claim unless backed by a timestamp token.
 */
import * as asn1js from 'asn1js';
import * as pkijs from 'pkijs';
import { type Bytes, bytes, concat, fromHex } from '../bytes';

export type Integrity = 'intact' | 'broken' | 'unsupported' | 'error';

export interface CertInfo {
  subject: string;
  commonName: string;
  issuer: string;
  issuerCommonName: string;
  serialNumber: string;
  notBefore: string;
  notAfter: string;
  selfSigned: boolean;
  /** Certificate carries an ETSI QcCompliance statement. Claim only — trust not evaluated. */
  claimsQualified: boolean;
}

export interface PdfSignatureInfo {
  index: number;
  kind: 'signature' | 'document-timestamp';
  subFilter: string;
  byteRange: [number, number, number, number];
  coversWholeFile: boolean;
  integrity: Integrity;
  digestAlgorithm?: string;
  signer?: CertInfo;
  /** signingTime attribute or /M entry: asserted by the signer's clock, not trusted */
  claimedSigningTime?: string;
  /** genTime of an RFC 3161 document timestamp (asserted by the TSA; TSA trust not evaluated) */
  timestampTime?: string;
  hasEmbeddedTimestamp: boolean;
  name?: string;
  reason?: string;
  location?: string;
  error?: string;
}

export interface PdfInspection {
  isPdf: boolean;
  signatures: PdfSignatureInfo[];
  modifiedAfterLastSignature: boolean;
  trust: 'not-evaluated';
  summary: PdfSummary;
}

/** Compact form stored (encrypted) in anchor metadata. */
export interface PdfSummary {
  signatureCount: number;
  allIntact: boolean;
  modifiedAfterLastSignature: boolean;
  signers: { cn: string; issuer: string; integrity: Integrity; kind: PdfSignatureInfo['kind']; time?: string }[];
  checkedAt: number;
}

const OID = {
  data: '1.2.840.113549.1.7.1',
  signedData: '1.2.840.113549.1.7.2',
  signingTime: '1.2.840.113549.1.9.5',
  signatureTimeStampToken: '1.2.840.113549.1.9.16.2.14',
  tstInfo: '1.2.840.113549.1.9.16.1.4',
} as const;

const DIGESTS: Record<string, string> = {
  '1.3.14.3.2.26': 'SHA-1',
  '2.16.840.1.101.3.4.2.1': 'SHA-256',
  '2.16.840.1.101.3.4.2.2': 'SHA-384',
  '2.16.840.1.101.3.4.2.3': 'SHA-512',
};

const RDN_NAMES: Record<string, string> = {
  '2.5.4.3': 'CN',
  '2.5.4.4': 'SN',
  '2.5.4.42': 'GN',
  '2.5.4.5': 'SERIALNUMBER',
  '2.5.4.6': 'C',
  '2.5.4.7': 'L',
  '2.5.4.8': 'ST',
  '2.5.4.10': 'O',
  '2.5.4.11': 'OU',
  '2.5.4.97': 'organizationIdentifier',
  '1.2.840.113549.1.9.1': 'E',
};

// DER of OID 0.4.0.1862.1.1 (id-etsi-qcs-QcCompliance)
const QC_COMPLIANCE_DER = new Uint8Array([0x06, 0x06, 0x04, 0x00, 0x8e, 0x46, 0x01, 0x01]);

const latin1 = new TextDecoder('latin1');

export function isPdf(data: Uint8Array): boolean {
  const head = latin1.decode(data.subarray(0, 1024));
  return head.includes('%PDF-');
}

export async function inspectPdf(input: Uint8Array): Promise<PdfInspection> {
  const data = bytes(input);
  const empty: PdfInspection = {
    isPdf: false,
    signatures: [],
    modifiedAfterLastSignature: false,
    trust: 'not-evaluated',
    summary: summarize([], false),
  };
  if (!isPdf(data)) return empty;

  const text = latin1.decode(data); // 1 byte -> 1 UTF-16 unit, so indices == byte offsets
  const re = /\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/g;
  const seen = new Set<string>();
  const signatures: PdfSignatureInfo[] = [];
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const br = [m[1], m[2], m[3], m[4]].map(Number) as [number, number, number, number];
    const key = br.join(',');
    if (seen.has(key)) continue;
    seen.add(key);
    signatures.push(await inspectOne(data, text, m.index, br, signatures.length));
  }

  let modifiedAfterLastSignature = false;
  if (signatures.length) {
    const lastEnd = Math.max(...signatures.map((s) => s.byteRange[2] + s.byteRange[3]));
    modifiedAfterLastSignature = text.slice(lastEnd).trim().length > 0;
  }
  return {
    isPdf: true,
    signatures,
    modifiedAfterLastSignature,
    trust: 'not-evaluated',
    summary: summarize(signatures, modifiedAfterLastSignature),
  };
}

function summarize(sigs: PdfSignatureInfo[], modified: boolean): PdfSummary {
  const clip = (s: string) => (s.length > 64 ? `${s.slice(0, 61)}...` : s);
  return {
    signatureCount: sigs.length,
    allIntact: sigs.length > 0 && sigs.every((s) => s.integrity === 'intact'),
    modifiedAfterLastSignature: modified,
    signers: sigs.slice(0, 4).map((s) => ({
      cn: clip(s.signer?.commonName ?? s.name ?? 'unknown'),
      issuer: clip(s.signer?.issuerCommonName ?? 'unknown'),
      integrity: s.integrity,
      kind: s.kind,
      ...(s.timestampTime || s.claimedSigningTime ? { time: s.timestampTime ?? s.claimedSigningTime } : {}),
    })),
    checkedAt: Date.now(),
  };
}

async function inspectOne(data: Bytes, text: string, pos: number, br: [number, number, number, number], index: number): Promise<PdfSignatureInfo> {
  const [a, b, c, d] = br;
  const dict = signatureDictText(text, pos, a + b, c);
  const subFilter = (/\/SubFilter\s*\/([^\s/<>[\]()]+)/.exec(dict)?.[1] ?? 'unknown').trim();
  const kind: PdfSignatureInfo['kind'] = subFilter === 'ETSI.RFC3161' || /\/Type\s*\/DocTimeStamp/.test(dict) ? 'document-timestamp' : 'signature';

  const info: PdfSignatureInfo = {
    index,
    kind,
    subFilter,
    byteRange: br,
    coversWholeFile: c + d === data.length || text.slice(c + d).trim().length === 0,
    integrity: 'error',
    hasEmbeddedTimestamp: false,
    ...optional('name', pdfString(dict, 'Name')),
    ...optional('reason', pdfString(dict, 'Reason')),
    ...optional('location', pdfString(dict, 'Location')),
    ...optional('claimedSigningTime', pdfDate(pdfString(dict, 'M'))),
  };

  if (a !== 0 || b <= 0 || c < a + b || c + d > data.length) {
    return { ...info, integrity: 'error', error: 'Malformed /ByteRange' };
  }
  if (subFilter === 'adbe.pkcs7.sha1' || subFilter === 'adbe.x509.rsa_sha1') {
    return { ...info, integrity: 'unsupported', error: `Legacy SubFilter ${subFilter} is not verified` };
  }

  try {
    const hex = text.slice(a + b, c).replace(/[<>\s]/g, '');
    const der = stripTrailingZeros(fromHex(hex));
    const signedBytes = concat(data.subarray(a, a + b), data.subarray(c, c + d));
    const asn = asn1js.fromBER(der);
    if (asn.offset === -1) throw new Error('Signature value is not valid DER');
    const ci = new pkijs.ContentInfo({ schema: asn.result });
    if (ci.contentType !== OID.signedData) throw new Error('Signature is not CMS SignedData');
    const sd = new pkijs.SignedData({ schema: ci.content });
    const signerInfo = sd.signerInfos[0];
    if (!signerInfo) throw new Error('No SignerInfo');

    info.digestAlgorithm = DIGESTS[signerInfo.digestAlgorithm.algorithmId] ?? signerInfo.digestAlgorithm.algorithmId;
    const st = signerInfo.signedAttrs?.attributes.find((x) => x.type === OID.signingTime);
    const stDate = st?.values[0] as { toDate?: () => Date } | undefined;
    if (stDate?.toDate) info.claimedSigningTime = stDate.toDate().toISOString();
    info.hasEmbeddedTimestamp = !!signerInfo.unsignedAttrs?.attributes.some((x) => x.type === OID.signatureTimeStampToken);

    if (kind === 'document-timestamp') {
      await verifyDocTimestamp(sd, signedBytes, info);
    } else {
      const res = await verifySafe(sd, { signer: 0, data: signedBytes.buffer, checkChain: false, extendedMode: true });
      info.integrity = res.signatureVerified ? 'intact' : 'broken';
      if (!res.signatureVerified && res.message) info.error = res.message;
      if (res.signerCertificate) info.signer = certInfo(res.signerCertificate);
    }
  } catch (e) {
    info.integrity = 'error';
    info.error = e instanceof Error ? e.message : String(e);
  }
  return info;
}

async function verifyDocTimestamp(sd: pkijs.SignedData, signedBytes: Bytes, info: PdfSignatureInfo) {
  const res = await verifySafe(sd, { signer: 0, checkChain: false, extendedMode: true });
  if (res.signerCertificate) info.signer = certInfo(res.signerCertificate);
  const eContent = sd.encapContentInfo.eContent;
  if (!eContent || sd.encapContentInfo.eContentType !== OID.tstInfo) throw new Error('Not an RFC 3161 token');
  const tst = new pkijs.TSTInfo({ schema: asn1js.fromBER(eContent.getValue()).result });
  info.timestampTime = tst.genTime.toISOString();
  const algo = DIGESTS[tst.messageImprint.hashAlgorithm.algorithmId];
  if (!algo) {
    info.integrity = 'unsupported';
    return;
  }
  const digest = new Uint8Array(await crypto.subtle.digest(algo, signedBytes));
  const imprint = new Uint8Array(tst.messageImprint.hashedMessage.valueBlock.valueHexView);
  const imprintOk = digest.length === imprint.length && digest.every((x, i) => x === imprint[i]);
  info.digestAlgorithm = algo;
  info.integrity = res.signatureVerified && imprintOk ? 'intact' : 'broken';
}

async function verifySafe(sd: pkijs.SignedData, params: pkijs.SignedDataVerifyParams & { extendedMode: true }) {
  try {
    return await sd.verify(params);
  } catch (e) {
    if (e instanceof pkijs.SignedDataVerifyError) return e;
    throw e;
  }
}

function certInfo(cert: pkijs.Certificate): CertInfo {
  const fmt = (n: pkijs.RelativeDistinguishedNames) =>
    n.typesAndValues.map((tv) => `${RDN_NAMES[tv.type] ?? tv.type}=${String(tv.value.valueBlock.value)}`).join(', ');
  const cn = (n: pkijs.RelativeDistinguishedNames) => String(n.typesAndValues.find((tv) => tv.type === '2.5.4.3')?.value.valueBlock.value ?? fmt(n));
  const qc = cert.extensions?.find((e) => e.extnID === '1.3.6.1.5.5.7.1.3');
  const qcBytes = qc ? new Uint8Array(qc.extnValue.valueBlock.valueHexView) : undefined;
  return {
    subject: fmt(cert.subject),
    commonName: cn(cert.subject),
    issuer: fmt(cert.issuer),
    issuerCommonName: cn(cert.issuer),
    serialNumber: Array.from(cert.serialNumber.valueBlock.valueHexView, (x) => x.toString(16).padStart(2, '0')).join(''),
    notBefore: cert.notBefore.value.toISOString(),
    notAfter: cert.notAfter.value.toISOString(),
    selfSigned: cert.subject.isEqual(cert.issuer),
    claimsQualified: !!qcBytes && indexOf(qcBytes, QC_COMPLIANCE_DER) >= 0,
  };
}

// ----------------------------------------------------------------- PDF helpers

function signatureDictText(text: string, pos: number, contentsStart: number, contentsEnd: number): string {
  const start = Math.max(text.lastIndexOf(' obj', pos), text.lastIndexOf('<<', pos - 2048 > 0 ? pos : pos), 0);
  let end = text.indexOf('endobj', pos);
  if (end < 0) end = Math.min(text.length, pos + 4096);
  if (contentsStart >= start && contentsEnd <= end) {
    return text.slice(start, contentsStart) + text.slice(contentsEnd, end);
  }
  return text.slice(start, Math.min(end, pos + 4096));
}

function pdfString(dict: string, key: string): string | undefined {
  const lit = new RegExp(`/${key}\\s*\\(((?:\\\\.|[^\\\\)])*)\\)`).exec(dict);
  if (lit) return lit[1]!.replace(/\\([()\\])/g, '$1');
  const hex = new RegExp(`/${key}\\s*<([0-9A-Fa-f\\s]*)>`).exec(dict);
  if (!hex) return undefined;
  const raw = fromHex(hex[1]!.replace(/\s/g, ''));
  if (raw[0] === 0xfe && raw[1] === 0xff) return new TextDecoder('utf-16be').decode(raw.subarray(2));
  return latin1.decode(raw);
}

/** PDF date "D:YYYYMMDDHHmmSS+HH'mm'" -> ISO string (best effort). */
function pdfDate(s?: string): string | undefined {
  const m = s && /D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?([Z+-])?(\d{2})?'?(\d{2})?/.exec(s);
  if (!m) return undefined;
  const [, y, mo = '01', d = '01', h = '00', mi = '00', se = '00', z, oh, om] = m;
  const tz = !z || z === 'Z' ? 'Z' : `${z}${oh ?? '00'}:${om ?? '00'}`;
  const date = new Date(`${y}-${mo}-${d}T${h}:${mi}:${se}${tz}`);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

function stripTrailingZeros(b: Bytes): Bytes {
  let end = b.length;
  while (end > 0 && b[end - 1] === 0) end--;
  // keep possible trailing zero bytes that belong to the DER structure: fromBER ignores extra bytes,
  // so give it a little slack.
  return b.subarray(0, Math.min(b.length, end + 2));
}

function indexOf(hay: Uint8Array, needle: Uint8Array): number {
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

function optional<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
  return (value === undefined ? {} : { [key]: value }) as { [P in K]?: V };
}

/** Human-readable statement for the UI. */
export function describeIntegrity(s: PdfSignatureInfo): string {
  switch (s.integrity) {
    case 'intact':
      return s.coversWholeFile
        ? 'Unchanged since signing (cryptographic check passed)'
        : 'Signed part unchanged, but content was added after this signature';
    case 'broken':
      return 'Signature does not match the document: modified or corrupted';
    case 'unsupported':
      return 'Signature format not supported by this checker';
    default:
      return `Could not be checked${s.error ? `: ${s.error}` : ''}`;
  }
}
