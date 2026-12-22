/**
 * Regressão de segurança — SheetJS (`xlsx`) e os CVEs já corrigidos
 * (item 1.1 do plano de segurança; achado A1 do scan de 2026-12-20)
 *
 * CONTEXTO / EVIDÊNCIA (não alterar a dependência sem reler isto):
 * - O scan (OSV) apontou `xlsx@0.20.3` para GHSA-4r6h-8v6p-xvw6
 *   (Prototype Pollution, CVE-2023-30533) e GHSA-5pgg-2g8v-p4x9
 *   (ReDoS, CVE-2024-22363). É um ARTEFATO do OSV: as entradas npm desses
 *   GHSAs têm "introduced: 0" e NENHUMA versão corrigida, porque a SheetJS
 *   nunca publicou as correções no npm — elas saíram só no CDN oficial.
 * - Este repo NÃO usa o pacote npm: `package.json` depende do tarball
 *   oficial `https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz` e o
 *   `package-lock.json` o fixa com hash de integridade sha512.
 * - O CHANGELOG dentro do próprio tarball 0.20.3 prova as correções:
 *   v0.19.3 — 'Fixed "Prototype Pollution" vulnerability (CVE-2023-30533)'
 *             (correção em `sheet_insert_comments`: validar o endereço do
 *              comentário antes de indexar a planilha);
 *   v0.20.2 — 'Reworked parsing methods to avoid slow regexes
 *              (CVE-2024-22363)' (ex.: `fuzzynum` trocou /\((.*)\)/ por
 *              /\(([^()]*)\)/).
 * - 0.20.3 é a versão mais recente no cdn.sheetjs.com (0.20.4/0.21.0 = 404).
 *
 * OBJETIVO DESTA SUÍTE: travar esse estado. Se alguém trocar a dependência
 * por uma versão vulnerável (ex.: o `xlsx@0.18.5` do npm), estes testes
 * quebram:
 * - CVE-2023-30533: numa planilha XLSX artesanal, um comentário de célula
 *   com `ref="__proto__"` fazia a 0.18.5 executar
 *   `Object.prototype.c = []` + `push(comentário)` dentro de
 *   `sheet_insert_comments` (a célula "encontrada" era o próprio
 *   `Object.prototype`). Provado fora do repo contra `xlsx@0.18.5`:
 *   `({}).c` retornou o array com o comentário do atacante; na 0.20.3,
 *   `({}).c === undefined`.
 * - CVE-2024-22363: um campo CSV com 100.000 "(" + um dígito (sem ")")
 *   levava a 0.18.5 a ~6,5–18,9 s no regex quadrático de `fuzzynum`
 *   (medições locais, conforme o ambiente); na 0.20.3 o mesmo payload
 *   leva ~5 ms.
 *
 * O caminho de parsing exercitado é o real do app:
 * `parseOrdersExcelFile` (src/app/utils/importOrdersExcel.ts), usado por
 * `ImportOrdersDialog`. Única exceção documentada: o payload ReDoS também
 * é lido com as opções padrão do SheetJS (`XLSX.read` sem `raw:true`),
 * porque é nesse caminho padrão que `fuzzynum` roda — o app lê CSV com
 * `raw:true`, que mantém as células como string e não chama `fuzzynum`.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import * as XLSX from 'xlsx';
import { parseOrdersExcelFile } from '../../../src/app/utils/importOrdersExcel';

// ─────────────────────────────────────────────────────────────────────────────
// Mini-escritor ZIP (entradas "stored", sem dependências) para montar
// arquivos .xlsx artesanais que o gerador do SheetJS não produz
// (ex.: comments1.xml com ref adulterado).
// ─────────────────────────────────────────────────────────────────────────────

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(files: Record<string, string>): ArrayBuffer {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;

  for (const [name, content] of Object.entries(files)) {
    const nameBytes = encoder.encode(name);
    const data = encoder.encode(content);
    const crc = crc32(data);

    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(8, 0, true); // método 0 = stored
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, nameBytes.length, true);
    chunks.push(new Uint8Array(local.buffer), nameBytes, data);

    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 20, true);
    entry.setUint16(6, 20, true);
    entry.setUint32(16, crc, true);
    entry.setUint32(20, data.length, true);
    entry.setUint32(24, data.length, true);
    entry.setUint16(28, nameBytes.length, true);
    entry.setUint32(42, offset, true);
    central.push(new Uint8Array(entry.buffer), nameBytes);

    offset += 30 + nameBytes.length + data.length;
  }

  const centralSize = central.reduce((acc, c) => acc + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, central.length / 2, true);
  end.setUint16(10, central.length / 2, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  chunks.push(...central, new Uint8Array(end.buffer));

  const total = chunks.reduce((acc, c) => acc + c.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  return out.buffer;
}

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

function craftedWorkbookWithComments(): ArrayBuffer {
  return buildZip({
    '[Content_Types].xml':
      XML_HEAD +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '<Override PartName="/xl/comments1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.comments+xml"/></Types>',
    '_rels/.rels':
      XML_HEAD +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml':
      XML_HEAD +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<sheets><sheet name="Pedidos" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':
      XML_HEAD +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml':
      XML_HEAD +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
      '<row r="1">' +
      '<c r="A1" t="inlineStr"><is><t>Cliente</t></is></c>' +
      '<c r="B1" t="inlineStr"><is><t>Produto</t></is></c>' +
      '<c r="C1" t="inlineStr"><is><t>Quantidade</t></is></c>' +
      '<c r="D1" t="inlineStr"><is><t>Valor Total (R$)</t></is></c>' +
      '</row>' +
      '<row r="2">' +
      '<c r="A2" t="inlineStr"><is><t>Ana Silva</t></is></c>' +
      '<c r="B2" t="inlineStr"><is><t>Convites</t></is></c>' +
      '<c r="C2"><v>2</v></c>' +
      '<c r="D2"><v>150.5</v></c>' +
      '</row>' +
      '</sheetData></worksheet>',
    'xl/worksheets/_rels/sheet1.xml.rels':
      XML_HEAD +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="../comments1.xml"/></Relationships>',
    'xl/comments1.xml':
      XML_HEAD +
      '<comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<authors><author>Attacker</author></authors><commentList>' +
      '<comment ref="__proto__" authorId="0"><text><t>polluted-comment</t></text></comment>' +
      '<comment ref="A1" authorId="0"><text><t>comentario legitimo</t></text></comment>' +
      '</commentList></comments>',
  });
}

describe('SheetJS (xlsx) — regressão dos CVEs 2023-30533 e 2024-22363', () => {
  it('mantém a dependência no tarball oficial do CDN fixado em 0.20.3', () => {
    const pkg = JSON.parse(
      readFileSync(new URL('../../../package.json', import.meta.url), 'utf-8'),
    );
    expect(pkg.dependencies.xlsx).toBe(
      'https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz',
    );
    expect(XLSX.version).toBe('0.20.3');

    // O lockfile precisa resolver exatamente esse tarball, com o hash de
    // integridade do fornecedor — trocar `resolved`/`integrity` mantendo
    // uma versão que se declara 0.20.3 também quebra este teste.
    const lock = JSON.parse(
      readFileSync(new URL('../../../package-lock.json', import.meta.url), 'utf-8'),
    );
    expect(lock.packages['node_modules/xlsx']).toMatchObject({
      version: '0.20.3',
      resolved: 'https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz',
      integrity:
        'sha512-oLDq3jw7AcLqKWH2AhCpVTZl8mf6X2YReP+Neh0SJUzV/BdZYjth94tG5toiMB1PPrYtxOCfaoUCkvtuH+3AJA==',
    });
  });

  it('paridade: importa planilha no formato do modelo oficial com os valores esperados', async () => {
    // Mesmas colunas e valores das linhas de exemplo de
    // buildOrderImportTemplateWorkbook (aba "Pedidos").
    const sample = [
      {
        'Cliente *': 'Mariana Souza Silva',
        'Telefone': '(11) 98765-4321',
        'Email': 'mariana.silva@email.com',
        'Produto *': 'Agenda 2027 Personalizada Floral',
        'Quantidade *': 2,
        'Valor Total (R$) *': 180.0,
        'Data de Entrega': '25/11/2026',
        'Status do Pedido': 'Pendente',
        'Status do Pagamento': 'Parcial',
        'Valor Pago (R$)': 90.0,
        'Forma de Pagamento': 'Pix',
        'Observações': 'Nome na capa: Mari Silva.',
        'Tags': 'Agenda, Natal, Luxo',
      },
      {
        'Cliente *': 'Lucas Fernandes Costa',
        'Telefone': '(21) 97123-4567',
        'Email': 'lucas.costa@email.com',
        'Produto *': 'Caixas Milk Lembrancinha Batizado',
        'Quantidade *': 20,
        'Valor Total (R$) *': 240.0,
        'Data de Entrega': '15/12/2026',
        'Status do Pedido': 'Em Produção',
        'Status do Pagamento': 'Pago',
        'Valor Pago (R$)': 240.0,
        'Forma de Pagamento': 'Cartão de Crédito',
        'Observações': 'Fita de cetim branca.',
        'Tags': 'Batizado, Lembrancinha',
      },
    ];

    const ws = XLSX.utils.json_to_sheet(sample);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Pedidos');
    const buffer = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;

    const parsed = await parseOrdersExcelFile(buffer);

    expect(parsed.totalRows).toBe(2);
    expect(parsed.validRows).toHaveLength(2);
    expect(parsed.invalidRows).toHaveLength(0);
    expect(parsed.validRows[0]).toMatchObject({
      customerName: 'Mariana Souza Silva',
      customerPhone: '(11) 98765-4321',
      productName: 'Agenda 2027 Personalizada Floral',
      quantity: 2,
      price: 180,
      paidAmount: 90,
      remainingAmount: 90,
      deliveryDate: '2026-11-25',
      status: 'pending',
      paymentStatus: 'partial',
      paymentMethod: 'pix',
    });
    expect(parsed.validRows[0].tags?.map((t) => t.name)).toEqual(['Agenda', 'Natal', 'Luxo']);
    expect(parsed.validRows[1]).toMatchObject({
      customerName: 'Lucas Fernandes Costa',
      productName: 'Caixas Milk Lembrancinha Batizado',
      quantity: 20,
      price: 240,
      paidAmount: 240,
      remainingAmount: 0,
      deliveryDate: '2026-12-15',
      status: 'in-progress',
      paymentStatus: 'paid',
      paymentMethod: 'credit',
    });
  });

  it('CVE-2023-30533: comentário com ref="__proto__" NÃO polui Object.prototype', async () => {
    delete (Object.prototype as any).c;
    try {
      const parsed = await parseOrdersExcelFile(craftedWorkbookWithComments());

      // A planilha continua importável e com os dados certos…
      expect(parsed.totalRows).toBe(1);
      expect(parsed.validRows).toHaveLength(1);
      expect(parsed.validRows[0]).toMatchObject({
        customerName: 'Ana Silva',
        productName: 'Convites',
        quantity: 2,
        price: 150.5,
      });

      // …e o protótipo global permanece limpo (na 0.18.5, `({}).c`
      // retornava o array com os comentários do atacante).
      expect(({} as any).c).toBeUndefined();
      expect((Object.prototype as any).c).toBeUndefined();
    } finally {
      // Se uma regressão futura poluir, não contamina o restante da suíte.
      delete (Object.prototype as any).c;
    }
  });

  it(
    'CVE-2024-22363: campo CSV patológico de parênteses abre em tempo limitado (sem ReDoS)',
    async () => {
      // fuzzynum (caminho padrão de leitura CSV do SheetJS) testava o
      // campo contra /\((.*)\)/: 100 mil "(" sem ")" = varredura quadrática.
      const payload = 'Cliente,Produto\n' + '('.repeat(100_000) + '1,Convites\n';

      const start = Date.now();
      const wb = XLSX.read(payload, { type: 'string', cellDates: true });
      const ws = wb.Sheets[wb.SheetNames[0]];
      const rows = XLSX.utils.sheet_to_json(ws, { defval: '', raw: true }) as Record<string, any>[];
      const elapsed = Date.now() - start;

      expect(rows).toHaveLength(1);
      expect(rows[0]['Produto']).toBe('Convites');
      // 0.20.3: ~5 ms. 0.18.5: ~6,5–18,9 s (medido). Limite folgado p/ CI,
      // mas abaixo do tempo da versão vulnerável.
      expect(elapsed).toBeLessThan(3_000);

      // O mesmo payload pelo caminho real do app (CSV com raw:true)
      // também conclui rápido e produz a linha esperada.
      const appStart = Date.now();
      const parsed = await parseOrdersExcelFile(
        new File([payload], 'pedidos.csv', { type: 'text/csv' }),
      );
      expect(Date.now() - appStart).toBeLessThan(3_000);
      expect(parsed.totalRows).toBe(1);
      // A linha cai em inválidas porque a revisão rejeita nome de cliente
      // com 100 mil caracteres — o que importa aqui é o parsing concluir.
      expect(parsed.allRows[0].productName).toBe('Convites');
    },
    20_000,
  );
});
