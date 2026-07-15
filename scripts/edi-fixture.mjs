// Build a well-formed ANSI X12 interchange and print `{"edi":"..."}` JSON.
// Usage:
//   node edi-fixture.mjs 204 <controlNumber> <reference>
//   node edi-fixture.mjs 214 <controlNumber> <reference> <statusCode>
// The ISA header is a fixed 106-byte segment (element sep at byte 3, terminator
// at byte 105) — exactly what the parser (packages/domain/src/edi.ts) discovers.

const EL = '*';
const SG = '~';
const SUB = ':';

const pad = (s, n) => s.slice(0, n).padEnd(n, ' ');

function isa(cn9) {
  return [
    'ISA', '00', pad('', 10), '00', pad('', 10),
    'ZZ', pad('SHIPPER', 15), 'ZZ', pad('RELAYGRID', 15),
    '260715', '0000', 'U', '00401', cn9, '0', 'P', SUB,
  ].join(EL);
}

function interchange(stId, cn, dataSegments) {
  const cn9 = cn.padStart(9, '0');
  const gs = ['GS', 'SM', 'SHIPPER', 'RELAYGRID', '20260715', '0000', cn, 'X', '004010'].join(EL);
  const st = ['ST', stId, cn.padStart(4, '0')].join(EL);
  const body = dataSegments.map((s) => s.join(EL));
  const se = ['SE', String(body.length + 2), cn.padStart(4, '0')].join(EL);
  const ge = ['GE', '1', cn].join(EL);
  const iea = ['IEA', '1', cn9].join(EL);
  return [isa(cn9), gs, st, ...body, se, ge, iea].map((s) => s + SG).join('');
}

const [, , kind, cn = '100', reference = 'REF-EDI-1', statusCode = 'CD'] = process.argv;

let edi;
if (kind === '204') {
  edi = interchange('204', cn, [
    ['B2', '', 'SCAC1', '', 'SHIPX'],
    ['L11', reference, 'CN'],
    ['N7', '', 'T', '', '', '', '', '', '', '', '', 'TV'],
    ['AT8', 'G', 'L', '40000'],
    ['L1', '', '', '', '1800.00'],
    ['S5', '1', 'LD'],
    ['N4', 'Chicago', 'IL'],
    ['G62', '10', '20260716', '1', '0800'],
    ['S5', '2', 'UL'],
    ['N4', 'Dallas', 'TX'],
    ['G62', '10', '20260718', '1', '1600'],
  ]);
} else if (kind === '214') {
  edi = interchange('214', cn, [
    ['B10', reference, '', 'SCAC1'],
    ['AT7', statusCode, '', '', '', '20260716', '0900'],
    ['MS1', 'Chicago', 'IL'],
  ]);
} else {
  console.error('unknown transaction set; use 204 or 214');
  process.exit(1);
}

process.stdout.write(JSON.stringify({ edi }));
