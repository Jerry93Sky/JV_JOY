import { createRequire } from 'node:module'

const requireBackend = createRequire(new URL('../../apps/backend/package.json', import.meta.url))
const JSZip = requireBackend('jszip')
const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')

export async function makePriceWorkbook(rows) {
  const zip = new JSZip()
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>')
  zip.file('xl/workbook.xml', '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Прайс" sheetId="1" r:id="r1"/></sheets></workbook>')
  zip.file('xl/_rels/workbook.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>')
  const sheetRows = [['Артикул', 'Закупочная цена', 'Единица', 'Валюта'], ...rows].map((row, i) => {
    const n = i + 1
    const cells = row.map((value, j) => {
      const cell = String.fromCharCode(65 + j) + n
      return typeof value === 'object'
        ? `<c r="${cell}"><f>1+2</f><v>3</v></c>`
        : `<c r="${cell}" t="inlineStr"><is><t>${escape(value)}</t></is></c>`
    })
    return `<row r="${n}">${cells.join('')}</row>`
  })
  zip.file('xl/worksheets/sheet1.xml', '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
    sheetRows.join('') + '</sheetData></worksheet>')
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}
