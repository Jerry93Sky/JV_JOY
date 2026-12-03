import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import JSZip from 'jszip'
import { readExcel } from '../../src/prisma/import-excel'

test('legacy Excel importer reads workbook relationships, strings and numeric cells', async () => {
  const zip = new JSZip()
  zip.file('xl/workbook.xml', '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Прайс-Line" r:id="rId1"/></sheets></workbook>')
  zip.file('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>')
  zip.file('xl/sharedStrings.xml', '<sst><si><r><t>Профиль </t></r><r><t>JV</t></r></si></sst>')
  zip.file('xl/worksheets/sheet1.xml', '<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="C1"><v>25.75</v></c></row></sheetData></worksheet>')
  const folder = await mkdtemp(join(tmpdir(), 'jv-excel-reader-'))
  const file = join(folder, 'synthetic.xlsx')
  try {
    await writeFile(file, await zip.generateAsync({ type: 'nodebuffer' }))
    const result = await readExcel(file)
    assert.deepEqual(result.sharedStrings, ['Профиль JV'])
    assert.deepEqual(result.sheets, [{ name: 'Прайс-Line', rows: [['Профиль JV', '25.75']] }])
  } finally {
    await rm(file, { force: true })
  }
})
