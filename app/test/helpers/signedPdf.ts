/**
 * Builds a minimal PDF carrying a real detached CMS (PAdES-style) signature, signed with a
 * freshly generated self-signed P-256 certificate. Used to test the inspector end-to-end
 * without binary fixtures.
 */
import * as asn1js from 'asn1js';
import * as pkijs from 'pkijs';
import { concat, toHex, utf8 } from '../../src/core/bytes';

const CONTENTS_HEX_LEN = 2 * 8192;
const BR_PLACEHOLDER = '/ByteRange [0 ********** ********** **********]';

export async function makeSignedPdf(opts: { cn?: string; subFilter?: string; qualifiedClaim?: boolean } = {}) {
  const cn = opts.cn ?? 'Erika Mustermann';
  const subFilter = opts.subFilter ?? 'ETSI.CAdES.detached';
  const head =
    '%PDF-1.7\n' +
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] /SigFlags 3 >> >>\nendobj\n' +
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n' +
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Annots [4 0 R] >>\nendobj\n' +
    '4 0 obj\n<< /Type /Annot /Subtype /Widget /FT /Sig /Rect [0 0 0 0] /V 5 0 R /T (Sig1) /P 3 0 R >>\nendobj\n' +
    `5 0 obj\n<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /${subFilter} /Name (${cn}) /Reason (Approval) /M (D:20261207120000+01'00') ${BR_PLACEHOLDER} /Contents <`;
  const tail = `> >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n`;
  let text = head + '0'.repeat(CONTENTS_HEX_LEN) + tail;

  const contentsStart = head.length - 1; // index of '<'
  const contentsEnd = head.length + CONTENTS_HEX_LEN + 1; // index after '>'
  const br = `/ByteRange [0 ${contentsStart} ${contentsEnd} ${text.length - contentsEnd}]`.padEnd(BR_PLACEHOLDER.length, ' ');
  text = text.replace(BR_PLACEHOLDER, br);
  const pdf = utf8(text);

  const signed = concat(pdf.subarray(0, contentsStart), pdf.subarray(contentsEnd));
  const der = await signDetached(signed, cn, opts.qualifiedClaim ?? false);
  const hex = toHex(der, false);
  if (hex.length > CONTENTS_HEX_LEN) throw new Error('signature too large for placeholder');
  pdf.set(utf8(hex), contentsStart + 1);
  return pdf;
}

async function signDetached(data: Uint8Array, cn: string, qualifiedClaim: boolean): Promise<Uint8Array> {
  const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const cert = new pkijs.Certificate();
  cert.version = 2;
  cert.serialNumber = new asn1js.Integer({ value: 4242 });
  const name = () => [
    new pkijs.AttributeTypeAndValue({ type: '2.5.4.6', value: new asn1js.PrintableString({ value: 'DE' }) }),
    new pkijs.AttributeTypeAndValue({ type: '2.5.4.3', value: new asn1js.Utf8String({ value: cn }) }),
  ];
  cert.issuer.typesAndValues.push(...name());
  cert.subject.typesAndValues.push(...name());
  cert.notBefore.value = new Date('2026-01-01T00:00:00Z');
  cert.notAfter.value = new Date('2028-01-01T00:00:00Z');
  if (qualifiedClaim) {
    // QCStatements ::= SEQUENCE OF SEQUENCE { statementId OID 0.4.0.1862.1.1 }
    const qc = new asn1js.Sequence({
      value: [new asn1js.Sequence({ value: [new asn1js.ObjectIdentifier({ value: '0.4.0.1862.1.1' })] })],
    });
    cert.extensions = [new pkijs.Extension({ extnID: '1.3.6.1.5.5.7.1.3', critical: false, extnValue: qc.toBER(false) })];
  }
  await cert.subjectPublicKeyInfo.importKey(keys.publicKey);
  await cert.sign(keys.privateKey, 'SHA-256');

  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(data));
  const sd = new pkijs.SignedData({
    version: 1,
    encapContentInfo: new pkijs.EncapsulatedContentInfo({ eContentType: '1.2.840.113549.1.7.1' }),
    signerInfos: [
      new pkijs.SignerInfo({
        version: 1,
        sid: new pkijs.IssuerAndSerialNumber({ issuer: cert.issuer, serialNumber: cert.serialNumber }),
        signedAttrs: new pkijs.SignedAndUnsignedAttributes({
          type: 0,
          attributes: [
            new pkijs.Attribute({
              type: '1.2.840.113549.1.9.3',
              values: [new asn1js.ObjectIdentifier({ value: '1.2.840.113549.1.7.1' })],
            }),
            new pkijs.Attribute({
              type: '1.2.840.113549.1.9.5',
              values: [new asn1js.UTCTime({ valueDate: new Date('2026-12-07T11:00:00Z') })],
            }),
            new pkijs.Attribute({ type: '1.2.840.113549.1.9.4', values: [new asn1js.OctetString({ valueHex: digest })] }),
          ],
        }),
      }),
    ],
    certificates: [cert],
  });
  await sd.sign(keys.privateKey, 0, 'SHA-256', new Uint8Array(data));
  const ci = new pkijs.ContentInfo({ contentType: '1.2.840.113549.1.7.2', content: sd.toSchema(true) });
  return new Uint8Array(ci.toSchema().toBER(false));
}
