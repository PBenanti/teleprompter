// Esportazione di uno script in Word (.docx): Garamond 12, A4, testo giustificato.
import { loadScript } from './importers.js';

const esc = s => s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');

function runs(node, fmt = {}) {
  let out = '';
  for (const c of node.childNodes) {
    if (c.nodeType === 3) {
      if (!c.nodeValue) continue;
      const pr = (fmt.b ? '<w:b/>' : '') + (fmt.i ? '<w:i/>' : '') + (fmt.u ? '<w:u w:val="single"/>' : '') + (fmt.m ? '<w:highlight w:val="yellow"/>' : '');
      out += `<w:r>${pr ? `<w:rPr>${pr}</w:rPr>` : ''}<w:t xml:space="preserve">${esc(c.nodeValue)}</w:t></w:r>`;
    } else if (c.nodeType === 1) {
      const t = c.tagName;
      if (t === 'BR') out += '<w:r><w:br/></w:r>';
      else out += runs(c, { ...fmt, b: fmt.b || t === 'STRONG', i: fmt.i || t === 'EM', u: fmt.u || t === 'U', m: fmt.m || t === 'MARK' });
    }
  }
  return out;
}

const para = (style, inner, extra = '') => `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}${extra}</w:pPr>${inner}</w:p>`;
const textRun = s => `<w:r><w:t xml:space="preserve">${esc(s)}</w:t></w:r>`;

function body(html, title) {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  let out = para('Title', textRun(title));
  for (const b of doc.body.children) {
    const t = b.tagName;
    if (/^H[1-3]$/.test(t)) out += para('Heading' + t[1], runs(b));
    else if (t === 'UL' || t === 'OL') {
      [...b.children].forEach((li, i) => {
        out += para('', textRun(t === 'OL' ? `${i + 1}.\t` : '•\t') + runs(li), '<w:ind w:left="454" w:hanging="454"/><w:jc w:val="left"/>');
      });
    } else out += para('', runs(b));
  }
  return out;
}

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const font = '<w:rFonts w:ascii="Garamond" w:hAnsi="Garamond" w:cs="Garamond" w:eastAsia="Garamond"/>';
const heading = (id, name, size, lvl) => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>` +
  `<w:pPr><w:keepNext/><w:spacing w:before="${lvl < 0 ? 0 : 320}" w:after="${lvl < 0 ? 360 : 140}"/><w:jc w:val="${lvl < 0 ? 'center' : 'left'}"/>${lvl >= 0 ? `<w:outlineLvl w:val="${lvl}"/>` : ''}</w:pPr>` +
  `<w:rPr><w:b/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr></w:style>`;

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles ${NS}>` +
  `<w:docDefaults><w:rPrDefault><w:rPr>${font}<w:sz w:val="24"/><w:szCs w:val="24"/><w:lang w:val="it-IT"/></w:rPr></w:rPrDefault>` +
  '<w:pPrDefault><w:pPr><w:spacing w:after="140" w:line="300" w:lineRule="auto"/><w:jc w:val="both"/></w:pPr></w:pPrDefault></w:docDefaults>' +
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>' +
  heading('Title', 'Title', 36, -1) + heading('Heading1', 'heading 1', 32, 0) + heading('Heading2', 'heading 2', 28, 1) + heading('Heading3', 'heading 3', 26, 2) +
  '</w:styles>';

export async function toDocx(script) {
  await loadScript('../vendor/jszip.min.js');
  const zip = new window.JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/_rels/document.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>');
  zip.file('word/styles.xml', STYLES);
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${NS}><w:body>${body(script.html, script.title || '')}` +
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1417" w:right="1417" w:bottom="1417" w:left="1417" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>');
  return zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', compression: 'DEFLATE' });
}
