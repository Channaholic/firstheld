import { describe, expect, it } from 'vitest';
import { concat, utf8 } from '../src/core/bytes';
import { inspectPdf } from '../src/core/pdf/signatures';
import { makeSignedPdf } from './helpers/signedPdf';

describe('PDF signature inspection', () => {
  it('reports an intact signature with signer details and "trust not evaluated"', async () => {
    const pdf = await makeSignedPdf({ cn: 'Erika Mustermann' });
    const r = await inspectPdf(pdf);
    expect(r.isPdf).toBe(true);
    expect(r.trust).toBe('not-evaluated');
    expect(r.signatures).toHaveLength(1);
    const s = r.signatures[0]!;
    expect(s.error).toBeUndefined();
    expect(s.integrity).toBe('intact');
    expect(s.coversWholeFile).toBe(true);
    expect(s.subFilter).toBe('ETSI.CAdES.detached');
    expect(s.digestAlgorithm).toBe('SHA-256');
    expect(s.signer?.commonName).toBe('Erika Mustermann');
    expect(s.signer?.selfSigned).toBe(true);
    expect(s.signer?.claimsQualified).toBe(false);
    expect(s.claimedSigningTime).toBe('2026-12-07T11:00:00.000Z');
    expect(s.reason).toBe('Approval');
    expect(r.modifiedAfterLastSignature).toBe(false);
    expect(r.summary).toMatchObject({ signatureCount: 1, allIntact: true });
  });

  it('detects modification of signed bytes', async () => {
    const pdf = await makeSignedPdf();
    const i = new TextDecoder().decode(pdf).indexOf('/MediaBox [0 0 200 200]');
    pdf[i + 15] = '3'.charCodeAt(0); // 200 -> 300
    const r = await inspectPdf(pdf);
    expect(r.signatures[0]!.integrity).toBe('broken');
    expect(r.summary.allIntact).toBe(false);
  });

  it('flags content appended after signing (incremental update) without breaking the signature', async () => {
    const pdf = await makeSignedPdf();
    const appended = concat(pdf, utf8('6 0 obj\n<< /Evil true >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n'));
    const r = await inspectPdf(appended);
    expect(r.signatures[0]!.integrity).toBe('intact');
    expect(r.signatures[0]!.coversWholeFile).toBe(false);
    expect(r.modifiedAfterLastSignature).toBe(true);
  });

  it('surfaces a QcStatement as a claim', async () => {
    const r = await inspectPdf(await makeSignedPdf({ qualifiedClaim: true }));
    expect(r.signatures[0]!.signer?.claimsQualified).toBe(true);
  });

  it('marks legacy sha1 SubFilter as unsupported', async () => {
    const r = await inspectPdf(await makeSignedPdf({ subFilter: 'adbe.pkcs7.sha1' }));
    expect(r.signatures[0]!.integrity).toBe('unsupported');
  });

  it('handles unsigned PDFs and non-PDFs', async () => {
    expect((await inspectPdf(utf8('%PDF-1.4\n1 0 obj << >> endobj\n%%EOF'))).signatures).toHaveLength(0);
    expect((await inspectPdf(utf8('hello world'))).isPdf).toBe(false);
  });
});
